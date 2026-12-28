// 편집 UI 컨트롤러. 예배(순서) > 슬라이드 평면 구조. 모든 동작은 Tool 호출.
import { callTool as rawCallTool, loadServiceTheme, uploadFile, BUILTIN_THEMES, CLIENT_ID, onConflict, onAuthLost, onToolOk, wsUrl, runtimeInfo, isCloud } from "/shared/api.js";
import { createHistory } from "./history.js";
import { renderSlideWithLayers, renderElements } from "/shared/layer-renderer.js";
// core/lib/element-match.js 를 그대로 받는다(서버가 이 경로로 내려준다) — 서식 복사와
// 일괄 수정이 반드시 같은 규칙으로 요소를 짝지어야 한다.
import { matchKeys, keyLabel, patchElements, copyStyleElements } from "/shared/element-match.js";
// 남이 바꾼 것 반영 — 알림에 실린 바뀐 장만 다시 받는다(발표 화면과 같은 규칙).
import { mergeChange, planSync, applyPartial } from "/shared/live-sync.js";
import { isValidDay } from "/shared/media-retention.js";
// 계정 메뉴(클라우드) — 로그아웃 주소·확인 문장(순수 함수, 시험 tests/account.test.js)
import { ROLE_KO, logoutUrl, accountBadge, logoutQuestion } from "/shared/account.js";
import { loginDeadline, loginStage, bannerStage, loginText, isAuthLost, RELOGIN_HINT } from "/shared/login-expiry.js";
// 앱 안 확인창·알림·입력창·토스트 — 브라우저 기본 confirm/alert/prompt는 쓰지 않는다(tests/dialog.test.js가 지킨다).
// 크롬·엣지는 기본 대화상자를 띄우면 ▶ 발표로 연 발표 창의 전체 화면을 꺼 버린다(예배 중 프로젝터에 창틀이 나온다).
import { ui, isDialogOpen } from "/shared/dialog.js";
import { initPwa } from "/shared/pwa.js";
import { peerLabel, groupByPerson, personTitle, peopleBySlide } from "/shared/presence-view.js";
// 어디서 소리가 나나(사운드 트랙 구간 · 소리 켠 영상) — 사운드 탭과 썸네일 스피커 표시가 같이 쓴다(시험 tests/sound-usage.test.js)
import { trackWindow, slideSoundMap, soundVideos, rangeText, soundTitle } from "/shared/sound-usage.js";
import { createPlayBar } from "./playbar.js";
import { createLiveMedia } from "./live-media.js";
// 올린 파일 창(클라우드 · 편집자·관리자) — 이미 올린 영상·음원·이미지를 골라 다시 쓴다(같은 주소 — 새로 올리지 않는다)
import { createMediaLibrary } from "./media-library.js";

const $ = (id) => document.getElementById(id);

// 실행 취소 기록 — 이 탭(tab:<CLIENT_ID>)이 바꾼 슬라이드만, rev로 지킨다(history.js).
// 서버는 이 탭이 쓴 행에 updated_by = "tab:<CLIENT_ID>"를 남긴다(HTTP 어댑터의 actor).
const undoLog = createHistory(`tab:${CLIENT_ID}`);
// 모든 도구 호출은 여기를 지난다 — 지우기·순서 바꾸기는 서버 기록으로 누가 했는지 알 수 없어
// 실행 취소 기록에 미리 알려 둔다.
function callTool(name, args) {
  undoLog.noteCall(name, args);
  return rawCallTool(name, args).catch((e) => {
    // 읽기 전용(설치판 LYRA_READONLY · 클라우드 미리보기) — 바꾼 내용이 저장되지 않았다는 건 분명히 알린다.
    if (e.code === "READONLY") readonlyNotice();
    throw e;
  });
}
let readonlyShownAt = 0;
function readonlyNotice() {
  if (Date.now() - readonlyShownAt < 4000) return;   // 연달아 거절돼도 한 번만
  readonlyShownAt = Date.now();
  // 설치판이 읽기 전용(data/READONLY)이 된 이유(클라우드 주소)는 whoami가 안다 — 먼저 거절이 와도 그걸 기다려 같은 문장을 띄운다.
  runtimeInfo().then((w) => {
    const url = w?.readonly_reason?.cloud_url;
    notice(url
      ? `👀 이 설치판은 읽기 전용입니다 — 편집은 클라우드(${url})에서 하세요. 비상 발표용 사본은 ⚙예배 → ☁ 클라우드에서 받기.`
      : "👀 읽기 전용입니다 — 여기서 바꾼 내용은 저장되지 않습니다.");
  });
}
// 슬라이드 id → 지금 편집기가 들고 있는 rev(낡은 버전으로 덮어쓰지 않도록 base_rev로 보낸다).
const slideById = (id) => slides().find((s) => s.id === id);
// ☑ 선택(손가락 기기에서 여러 장 고르기) 중인가 — 탭 = ⌘ 클릭. setSelectMode가 바꾼다.
let selectMode = false;
const revOf = (id) => slideById(id)?.rev;
const revsOf = (ids) => Object.fromEntries(ids.map((id) => [id, revOf(id)]).filter(([, r]) => r != null));

// ===== 내 쓰기 — 화면을 먼저 바꾸고(낙관적), 서버에는 한 줄로 보낸다 =====
// 예전엔 동작마다 ① 장마다 도구를 따로 부르고(50장 숨기기 = 요청 50번 · 알림 50번) ② 끝나면 예배 전체를 다시
// 읽었다(get_service — 185장 예배 = 행 읽기 185 · 약 70KB). 다른 편집기·발표 화면도 알림마다 전체를 다시 읽었다.
// 이제는 화면을 먼저 바꾸고, 여러 장은 도구 한 번(한 트랜잭션 · 알림 한 번)으로 보내고, 결과의 revs로 rev만 맞춘다.
//
// 보내는 일은 **한 줄로 세운다**(writeChain) — 두 번째 동작의 base_rev는 첫 번째가 받은 새 rev여야 자기 자신과
// 충돌하지 않는다. 줄에 있는 동안(myWrites)은 남의 변경 반영을 미룬다(실행 취소 기준이 어긋나지 않게).
let writeChain = Promise.resolve();
let myWrites = 0;
function queueWrite(fn) {
  // 줄이 비어 있으면 **지금 바로** 보낸다(첫 await까지 동기로 돈다) — 부르는 쪽은 그다음에 화면을 그린다.
  // 185장 목록을 다시 그리는 데 20~30ms라, 그리고 나서 보내면 남의 화면에 그만큼 늦게 뜬다(실측).
  const idle = myWrites === 0;
  myWrites++;
  const job = (idle ? fn() : writeChain.then(fn)).finally(() => {
    myWrites--;
    if (!myWrites && remotePending) onRemoteChange();   // 미뤄 둔 남의 변경을 이제 반영
  });
  writeChain = job.catch(() => {});
  return job;
}
// 화면을 먼저 바꾼 동작 하나를 보낸다. 실패하면 서버 내용으로 되돌린다(충돌은 handleConflict가 안내하고 다시 불러온다).
function sendWrite(label, fn) {
  return queueWrite(async () => {
    try { await fn(); }
    catch (e) {
      if (e.code === "CONFLICT") { await conflictReloading; return; }
      if (e.code !== "READONLY") toast(`${label} 실패: ${e.message}`);
      await reloadLatest();
    }
  });
}
// 보내기 직전의 모습(실행 취소 기록용) — 화면은 그 뒤 다음 동작으로 또 바뀔 수 있다.
function snapshotSlides(ids) {
  const m = new Map();
  for (const id of ids) { const s = slideById(id); if (s) m.set(id, { ...s, elements: structuredClone(s.elements || []), background: s.background ? structuredClone(s.background) : null }); }
  return m;
}
// 서버가 받아 준 뒤: 결과의 revs로 내 사본의 rev를 맞추고 실행 취소에 기록한다.
// 한 동작은 한 장을 한 번 쓴다 → 새 rev가 보낸 rev + 1이 아니면 그 사이 남도 그 장을 고친 것이다(base_rev 없이 쓰는
// 일괄 도구 — update_elements·copy_slide_style) → 그 장만 다시 받는다(get_slides).
async function settleWrite(revs, sent) {
  const view = new Map();
  const stale = [];
  for (const [id, rev] of Object.entries(revs || {})) {
    const s = slideById(id), b = sent.get(id);
    if (!s || !b) continue;
    if (b.rev != null && rev !== b.rev + 1) { stale.push(id); continue; }
    s.rev = rev;
    view.set(id, { ...b, rev });
  }
  if (stale.length) {
    const r = await rawCallTool("get_slides", { service_id: state.serviceId, slide_ids: stale });
    const by = new Map((r.slides || []).map((x) => [x.id, x]));
    state.service.slides = slides().map((s) => by.get(s.id) ?? s);
    for (const [id, s] of by) view.set(id, s);
    if (r.missing?.length) { await reloadLatest(); return; }
    render();
  }
  undoLog.observe(slides().map((s) => view.get(s.id) ?? s), new Set(Object.keys(revs || {})));
  updateUndoButtons();
}
// 지운 장·고른 장이 사라졌으면 선택을 고친다(refresh·reloadLatest와 같은 규칙).
function fixSelection(fallbackIndex = 0) {
  const list = slides();
  const exist = new Set(list.map((s) => s.id));
  state.selectedSet = new Set([...state.selectedSet].filter((id) => exist.has(id)));
  if (!exist.has(state.selected)) state.selected = list[Math.min(fallbackIndex, list.length - 1)]?.id || null;
  // ☑ 선택 중에 비어 있는 건 사람이 다 뺀 것이다 — 보고 있던 장을 몰래 고른 것으로 되돌리지 않는다
  if (state.selected && !state.selectedSet.size && !selectMode) state.selectedSet.add(state.selected);
  if (state.anchor && !exist.has(state.anchor)) state.anchor = state.selected;
}

const state = {
  services: [],
  serviceId: null,
  service: null,        // get_service (flat slides[])
  theme: null,
  selected: null,       // primary slide id (preview/inspector)
  selectedSet: new Set(), // multi-selection
  anchor: null,         // range-select anchor (shift+click)
  mode: "list",         // "list" | "tiles"
  editEl: null,         // primary selected element index (design panel/resize)
  editElSet: new Set(), // selected element indices (drag-marquee multi-select)
  inlineEdit: null,     // 캔버스에서 인라인 편집 중인 텍스트 요소 index (null=아님)
  // 요소 일괄 편집: 켜면 지금 고른 요소에 가한 변경이 다른 장의 "같은 요소"에도 간다.
  // scope=null이면 선택을 따른다(여러 장 선택 → 그 장들만). batchScope() 참고.
  batchEl: { on: false, onFor: null, scope: null, scopeFor: null },
  templates: [],        // design templates (cached)
  editingTemplate: null, // { id, name, kind, draft } while editing a template's design
  styleSource: null,    // 서식 복사기: 서식을 가져올 원본 슬라이드 id
  fonts: [],            // self-host 웹폰트 목록 (list_fonts)
  backgrounds: [],      // 저장해 둔 배경 라이브러리 (list_backgrounds)
};

// 글꼴 <select>를 "테마 기본" + 용도 그룹(optgroup)으로 채운다. current=현재 family.
function fillFontSelect(sel, current) {
  sel.replaceChildren();
  const base = document.createElement("option"); base.value = ""; base.textContent = "테마 기본"; sel.appendChild(base);
  const groups = {};
  for (const f of state.fonts) (groups[f.group] ??= []).push(f);
  for (const [g, list] of Object.entries(groups)) {
    const og = document.createElement("optgroup"); og.label = g;
    for (const f of list) { const o = document.createElement("option"); o.value = f.family; o.textContent = f.label; og.appendChild(o); }
    sel.appendChild(og);
  }
  sel.value = current ?? "";
}

// 잠깐 뜨는 알림(복사/붙여넣기 등 피드백) — 막지 않는다.
function toast(text) { ui.toast(text); }
// 올린 파일 창 — 미리 듣기는 편집기의 "한 번에 하나" 규칙을 따른다(pbStartPreview가 다른 미리 듣기를 멈춘다)
const mlib = createMediaLibrary({
  callTool: (name, args) => callTool(name, args), ui, uploadFile,
  claim: (m) => pbStartPreview(m, null),
  toast: (text, kind) => (kind === "error" ? ui.toast(text, { kind: "error" }) : ui.toast(text)),
  isAdmin: () => state.role === "admin" && !state.readonly,
});
// 올린 파일에서 고르기 — 클라우드의 편집자·관리자만(서버도 같은 규칙: list_media·use_media min_role editor). 설치판·검토자는 단추가 없다.
function canMedia() { return !!state.cloud && ["editor", "admin"].includes(state.role) && !state.readonly; }
// "올린 파일에서 고르기" 단추 하나(설치판·검토자는 만들지 않는다)
function mediaPickButton(label, kinds, onPick) {
  if (!canMedia()) return null;
  const b = elx("button", "mini media-pick-btn", label);
  b.type = "button";
  b.onclick = () => mlib.open({ kinds, onPick });
  return b;
}
// 실패 알림 — 예전엔 브라우저 알림창이었다. 6초 + ✕로 읽을 시간을 주되 아무것도 막지 않는다.
function failed(what, e) { ui.toast(`${what}: ${e?.message || e}`, { kind: "error" }); }

function setSingleSelection(id) {
  state.selected = id;
  state.anchor = id;
  state.selectedSet = new Set(id ? [id] : []);
  state.editEl = null;
  state.editElSet = new Set();
  state.editingTemplate = null;
}

const slides = () => state.service?.slides || [];

// ===== 발표 위치 추적 (리스트·타일에 현재 발표 중인 슬라이드 표시) =====
// 발표 화면과 같은 WebSocket present 이벤트를 따라가며, 현재 편집 중인 예배가
// 발표 중인 예배와 같을 때만 해당 슬라이드에 .presenting 표시를 붙인다.
// live=false(발표 화면이 모두 닫힘)이면 어떤 슬라이드도 발표 중이 아니다.
//
// ★ 발표 세션이 여럿일 수 있다(v4.39 — 예: 기본·교육관). 이 기기는 그중 **하나를 따라간다**(present.session — 기기에 기억).
//   따라가는 세션의 장에만 "발표중" 표시가 붙고, 📺 발표로 보내기·두 번 탭(휴대폰 리모컨)도 그 세션만 넘긴다.
//   서버는 따라가는 세션의 넘기기만 이 편집기에 보내고({type:"follow"}로 바꾼다), 세션 목록은 생기고·끝나고·이름·예배가 바뀔 때 돌린다.
const DEFAULT_SESSION = "main";
const SESSION_KEY = "lyra.presentSession";
const SID_RE = /^[A-Za-z0-9_-]{4,40}$/;
function savedSession() {
  try { const v = localStorage.getItem(SESSION_KEY); return v && SID_RE.test(v) ? v : DEFAULT_SESSION; } catch { return DEFAULT_SESSION; }
}
const present = { session: savedSession(), name: null, service_id: null, index: 0, live: false, started_by: null, started_at: null, driver: null };
let presentSessions = [];       // 열린 발표 세션 목록(서버가 "sessions"로 돌린다)
let pendingNewSession = null;   // { sid, at } 방금 연 새 세션 — 발표 창이 present_start 하기 전의 "없음"은 무시한다
const multiSessions = () => presentSessions.length > 1 || present.session !== DEFAULT_SESSION;
const sessionRow = (sid) => presentSessions.find((x) => x.session === sid) || null;
// 이 기기가 따라갈 세션을 바꾼다(기기에 기억). 서버에 알려 그 세션의 넘기기만 받는다.
function followSession(sid, { remember = true } = {}) {
  if (!SID_RE.test(sid || "")) sid = DEFAULT_SESSION;
  const changed = sid !== present.session;
  present.session = sid;
  if (remember) { try { localStorage.setItem(SESSION_KEY, sid); } catch {} }
  const row = sessionRow(sid);
  if (changed || row) Object.assign(present, {
    name: row?.name ?? null, service_id: row?.service_id ?? null, index: row?.index ?? 0, live: !!row?.live,
    started_by: row?.started_by ?? null, started_at: row?.started_at ?? null, driver: row?.driver ?? null,
  });
  if (presenceWs?.readyState === 1) presenceWs.send(JSON.stringify({ type: "follow", session: sid }));
  if (changed) liveMedia?.reset();   // 다른 세션의 재생 위치를 그리지 않게
  updatePresentingMarker();
}
// 따라가던 세션이 끝났다 → 기본 세션으로(기본 세션은 늘 있다).
function sessionGone(sid) {
  if (sid !== present.session || sid === DEFAULT_SESSION) return;
  const name = present.name || "그";
  followSession(DEFAULT_SESSION);
  toast(`발표 세션 “${name}”이(가) 끝났습니다 — 이제 기본 세션을 따라갑니다`);
}
function onSessions(list) {
  presentSessions = Array.isArray(list) ? list : [];
  const mine = sessionRow(present.session);
  if (mine) {
    // 목록은 넘기기 알림과 같은 순서로 온다(같은 DO가 차례로 보낸다) — 따라가는 세션 값도 맞춰 둔다.
    Object.assign(present, { name: mine.name, driver: mine.driver ?? null, service_id: mine.service_id ?? null, index: mine.index ?? 0,
      live: !!mine.live, started_by: mine.started_by ?? null, started_at: mine.started_at ?? null });
    if (pendingNewSession?.sid === present.session) pendingNewSession = null;
  } else if (present.session !== DEFAULT_SESSION && !(pendingNewSession?.sid === present.session && Date.now() - pendingNewSession.at < 20000)) {
    sessionGone(present.session);
  }
  updatePresentingMarker();
}
function presentingSlideId() {
  if (!present.live || !state.service || present.service_id !== state.serviceId) return null;
  return slides()[present.index]?.id ?? null;
}
// 리스트/타일을 다시 그리지 않고 .presenting 클래스만 갱신(발표 넘어갈 때마다 호출).
function updatePresentingMarker() {
  liveMedia?.setLive(present.live);
  const id = presentingSlideId();
  for (const n of document.querySelectorAll(".slide-row.presenting, .tile.presenting")) n.classList.remove("presenting");
  if (id != null) {
    for (const n of document.querySelectorAll(`.slide-row[data-id="${id}"], .tile[data-id="${id}"]`)) n.classList.add("presenting");
  }
  updatePresentingBadge(id);
}
// 상단바 표시 — 목록이 안 보이는 화면(휴대폰의 편집·속성 탭)에서도 무엇이 나가는지 알 수 있게.
function updatePresentingBadge(id) {
  const btn = $("presenting-now");
  if (!btn) return;
  if (!present.live) { btn.hidden = true; return; }
  updatePresentingBadgeText(btn, id);
  // 누가·언제 발표를 시작했나(발표 세션) — 마우스를 올리면 보인다.
  if (present.started_by || present.started_at) {
    const at = present.started_at ? new Date(present.started_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" }) : "";
    btn.title += ` · 시작: ${[peerLabel(present.started_by), at].filter(Boolean).join(" ")}`;
  }
}
function updatePresentingBadgeText(btn, id) {
  btn.hidden = false;
  const otherService = present.service_id && present.service_id !== state.serviceId;
  btn.classList.toggle("other", !!otherService);
  // 세션이 여럿이면 "발표중" 대신 따라가는 세션 이름을 단다(어느 화면 이야기인지 — 예: ● 교육관 3/40).
  const label = multiSessions() ? (present.name || "세션") : "발표중";
  const where = multiSessions() ? ` · 세션: ${present.name || present.session}` : "";
  if (otherService) {
    // 발표 중이지만 지금 편집 중인 예배가 아니다 → 누르면 그 예배로 전환.
    btn.textContent = `● ${label} · 다른 예배`;
    btn.title = `발표 중인 예배로 전환${where}`;
  } else if (id != null) {
    btn.textContent = `● ${label} ${slides().findIndex((s) => s.id === id) + 1}/${slides().length}`;
    btn.title = `발표 중인 슬라이드로 이동${where}`;
  } else {
    // 같은 예배인데 그 자리가 없다(그 슬라이드를 지웠거나 순서가 줄었을 때).
    btn.textContent = `● ${label}`;
    btn.title = `발표 중${where}`;
  }
  // 따라가지 않는 다른 세션도 발표 중이면 알려 둔다(마우스를 올리면).
  const others = presentSessions.filter((x) => x.live && x.session !== present.session);
  if (others.length) btn.title += ` · 다른 세션 발표 중: ${others.map((x) => x.name).join(", ")}`;
}
// 상단바 표시 클릭 → 발표 중인 슬라이드(또는 예배)로 이동.
async function goToPresenting() {
  if (!present.live) return;
  if (present.service_id && present.service_id !== state.serviceId) {
    const sel = $("service-select");
    if ([...sel.options].some((o) => o.value === present.service_id)) {
      sel.value = present.service_id;
      await selectService(present.service_id);
    }
    return;
  }
  const id = presentingSlideId();
  if (id == null) return;
  setSingleSelection(id);
  if (document.body.dataset.pane) setPane("list");   // 휴대폰: 순서 화면으로 넘어가 보여준다
  render();
  revealSlide(id);
}
function connectPresentWs() {
  // 따라가는 세션을 주소에 싣는다(다시 붙을 때도) — 서버가 그 세션의 넘기기만 보낸다.
  // client = 이 탭 id — 소켓으로 넘긴 명령의 에코를 이 탭 것으로 알아보게(HTTP의 x-lyra-client와 같다).
  const ws = new WebSocket(wsUrl(`/ws?role=editor&s=${encodeURIComponent(present.session)}&client=${encodeURIComponent(CLIENT_ID)}`));
  presenceWs = ws;
  wsToolNames = new Set();   // 이 연결이 "hello"로 알려 줄 때까지는 HTTP로 넘긴다
  ws.onopen = () => syncPresence(true);
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    // 다른 사람/다른 기기(또는 CLI·MCP)가 내용을 바꿈 → 새로고침 없이 반영.
    // 내가 만든 변경(origin === 내 탭)은 이미 화면에 반영돼 있으니 무시.
    if (m.type === "changed") { historyChanged(m.service_id); if (m.origin !== CLIENT_ID) onRemoteChange(m); return; }
    if (m.type === "hello") {
      if (presenceWs === ws) wsToolNames = new Set(Array.isArray(m.ws_tools) ? m.ws_tools : []);
      if (login.stage === "expired") recheckLogin({ minGap: 10000 });   // 새 소켓이 붙었다 = 로그인이 살아 있을 수 있다 → 띠를 다시 본다
      return;
    }
    if (m.type === "tool-result") { settleWsCall(m); return; }
    if (m.type === "presence") { onPresence(m.list); return; }
    if (m.type === "sessions") { onSessions(m.list); return; }
    if (m.type === "media-state") { onMediaState(m); return; }
    if (m.type !== "present") return;
    if ((m.session || DEFAULT_SESSION) !== present.session) return;   // 따라가기를 바꾸는 사이에 온 예전 세션 소식
    if (m.action === "missing") {
      // 없는 세션 — 방금 연 새 세션이면 발표 창이 만들 때까지 기다린다. 아니면 기본 세션으로.
      if (pendingNewSession?.sid === m.session && Date.now() - pendingNewSession.at < 20000) return;
      sessionGone(m.session);
      return;
    }
    if (m.name) present.name = m.name;
    if (m.action === "end") { present.live = false; present.service_id = m.service_id ?? null; updatePresentingMarker(); return; }
    if ("service_id" in m) present.service_id = m.service_id;
    if (typeof m.index === "number") present.index = m.index;
    if ("live" in m) present.live = !!m.live;
    if ("started_by" in m) present.started_by = m.started_by;
    if ("started_at" in m) present.started_at = m.started_at;
    if ("driver" in m) present.driver = m.driver;
    updatePresentingMarker();
  };
  ws.onclose = () => {
    if (presenceWs === ws) { presenceWs = null; sentPresence = ""; wsToolNames = new Set(); onPresence([]); }
    failWsCalls(ws);   // 답을 기다리던 소켓 넘기기 → 곧바로 HTTP로
    setTimeout(connectPresentWs, 1000);   // 자동 재연결
  };
}

// ===== 접속자 표시 (설계 3.3) =====
// 같은 예배를 보는 다른 편집기, 그 사람이 고른 슬라이드, "✎ 편집 중"을 보여 준다. **소프트 표시**일 뿐
// 잠그지 않는다(끊긴 잠금이 예배 직전 발목을 잡는다) — 덮어쓰기는 rev(base_rev)가 막는다.
// 보내는 것: 지금 예배·고른 슬라이드·편집 중 여부·기기 이름. 1.5초마다 비교해 **바뀌었을 때만** 보낸다.
// 누구인지는 서버가 붙인다(클라우드 = 로그인 이메일, 설치판 = 로그인이 없어 기기 이름으로 보인다).
let presenceWs = null;
let sentPresence = "";
let peers = [];   // 나(이 탭)를 뺀 접속자
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android 폰" : "Android 태블릿";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Macintosh/.test(ua)) return "Mac";
  return "다른 화면";
}
const DEVICE = deviceName();
function myPresence() {
  return {
    type: "presence", tab: CLIENT_ID, service_id: state.serviceId || null,
    slide_id: state.editingTemplate ? null : state.selected || null,
    editing: !!(state.inlineEdit != null || draggingEls > 0 || (isTypingTarget() && state.selected)),
    device: DEVICE,
  };
}
function syncPresence(force = false) {
  if (!presenceWs || presenceWs.readyState !== 1) return;
  const m = JSON.stringify(myPresence());
  if (!force && m === sentPresence) return;
  sentPresence = m;
  try { presenceWs.send(m); } catch {}
}
// 이름 글자(peerLabel)와 사람마다 묶기(groupByPerson)는 client/shared/presence-view.js — 서버는 창마다 한 줄을 보낸다.
function onPresence(list) {
  peers = (Array.isArray(list) ? list : []).filter((p) => p.tab !== CLIENT_ID);
  updatePeerMarkers();
}
// 리스트·타일 썸네일에 이름표, 상단바에 같은 예배를 보는 사람, 캔버스 위에 "편집 중" 안내.
// **사람마다 한 번** — 서버 목록은 창(탭)마다 한 줄이라, 한 사람이 기기·탭 셋을 열면 같은 이름이 세 번 나왔다.
// 창 수는 풍선 도움말·읽기 이름에만("jyub86 · 창 3개").
function updatePeerMarkers() {
  const here = peers.filter((p) => p.service_id && p.service_id === state.serviceId);
  const people = groupByPerson(here);
  const box = $("presence");
  if (box) {
    box.replaceChildren();
    box.hidden = !people.length;
    for (const g of people.slice(0, 4)) {
      const chip = elx("span", "peer-chip" + (g.editing ? " editing" : ""), g.label);
      const nums = g.slide_ids.map((id) => slides().findIndex((s) => s.id === id)).filter((i) => i >= 0).map((i) => `${i + 1}번`);
      const t = `${personTitle(g)} — ${g.editing ? "편집 중" : "보는 중"}${nums.length ? ` (${nums.join(", ")} 슬라이드)` : ""}`;
      chip.title = t;
      chip.setAttribute("aria-label", t);
      box.appendChild(chip);
    }
    if (people.length > 4) box.appendChild(elx("span", "peer-chip more", `+${people.length - 4}`));
    const elsewhere = groupByPerson(peers.filter((p) => !(p.service_id && p.service_id === state.serviceId))).length;
    box.title = `이 예배를 함께 보는 사람 ${people.length}명${elsewhere > 0 ? ` · 다른 예배 ${elsewhere}명` : ""}`;
  }
  for (const n of document.querySelectorAll(".peer-mark")) n.remove();
  for (const [id, ps] of peopleBySlide(here)) {
    const editing = ps.some((g) => g.editing);
    const text = (editing ? "✎ " : "") + ps.map((g) => g.label).join(", ");
    const title = ps.map((g) => `${personTitle(g)}${g.editing ? " — 편집 중" : ""}`).join(", ");
    for (const n of document.querySelectorAll(`.slide-row[data-id="${id}"] .thumb, .tile[data-id="${id}"] .thumb`)) {
      const mark = elx("span", "peer-mark" + (editing ? " editing" : ""), text);
      mark.title = title;
      mark.setAttribute("aria-label", title);
      n.appendChild(mark);
    }
  }
  const note = $("peer-note");
  if (note) {
    const ed = groupByPerson(here.filter((p) => p.editing && p.slide_id && p.slide_id === state.selected && !state.editingTemplate));
    note.hidden = !ed.length;
    note.textContent = ed.length ? `✎ ${ed.map((g) => g.label).join(", ")} 님이 이 슬라이드를 고치는 중입니다 — 같은 곳을 고치면 나중에 저장한 쪽이 거절될 수 있어요` : "";
  }
}
setInterval(() => syncPresence(), 1500);

// ===== 다른 곳의 변경을 반영 (둘이서 동시 편집) =====
// 지금 내가 뭔가 붙잡고 있는 중인지 — 이 동안 화면을 다시 그리면 작업이 날아간다.
let draggingEls = 0;   // 요소 드래그·리사이즈 진행 중(마우스 누르고 있는 동안)
function localEditBusy() {
  return !!state.editingTemplate         // 저장 안 한 템플릿 초안
    || myWrites > 0                      // 내 쓰기가 서버에 가는 중(화면을 먼저 바꿔 둔 상태)
    || state.inlineEdit != null          // 캔버스에서 글자 입력 중
    || draggingEls > 0                   // 요소를 끌고 있음
    || dragId != null                    // 리스트에서 슬라이드 순서 옮기는 중
    || isTypingTarget();                 // 패널 입력칸에 타이핑 중(포커스를 뺏지 않도록)
}

// 알림에는 바뀐 장(id → rev)·지운 장·순서 바뀜이 실려 온다(core/lib/changes.js) → 모아 두었다가(live-sync.js)
//   · 다른 예배만 바뀌었으면 아무것도 안 하고 · 내용만 바뀐 장은 그 장만 받고(get_slides) · 지운 장은 목록에서 빼고
//   · 순서가 바뀌었거나 장이 생겼거나 무엇이 바뀌었는지 모르면 예전처럼 예배 전체를 다시 읽는다.
let remoteTimer = null, remotePending = null;
function onRemoteChange(m) {
  if (m !== undefined) remotePending = mergeChange(remotePending, m);
  if (!remotePending) return;
  clearTimeout(remoteTimer);
  // 요소 드래그는 mouseup마다 저장돼 알림이 몰아친다 → 잠깐 모았다가 한 번만 반영(발표 화면과 같은 150ms —
  // 예전엔 알림마다 예배 전체를 다시 읽어서 250ms를 모았다. 이제는 바뀐 장만 받으니 짧게 둔다).
  remoteTimer = setTimeout(applyRemoteChange, 150);
}
async function applyRemoteChange() {
  if (!remotePending || !state.serviceId) return;
  if (localEditBusy()) { remoteTimer = setTimeout(applyRemoteChange, 600); return; }  // 손 뗄 때까지 미룸
  const pending = remotePending;
  remotePending = null;
  const plan = planSync(pending, state.serviceId, slides());
  if (plan.kind === "none") return;
  if (plan.kind === "partial" && await applyRemotePartial(plan)) { toast("다른 곳의 변경을 반영했습니다"); return; }
  if (await reloadLatest()) toast("다른 곳의 변경을 반영했습니다");
}
// 바뀐 장만 받아 자리에서 바꾼다. 못 하면 false(부르는 쪽이 전체를 다시 읽는다).
async function applyRemotePartial(plan) {
  const svc = state.service;
  const selBefore = serviceSlide();
  const idx = slides().findIndex((s) => s.id === state.selected);
  let changed;
  try { changed = await applyPartial(svc, plan, rawCallTool); } catch { return false; }
  if (!changed || state.service !== svc) return false;
  fixSelection(Math.max(0, idx));
  // 고르고 있던 장이 바뀌어 요소 개수가 달라졌으면 인덱스로 잡아 둔 요소 선택은 엉뚱한 걸 가리킨다 → 해제.
  const selNow = serviceSlide();
  if (selNow !== selBefore && (selNow?.elements?.length ?? 0) !== (selBefore?.elements?.length ?? 0)) { state.editEl = null; state.editElSet = new Set(); }
  undoLog.rebase(slides(), [...changed, ...plan.removed], !!plan.order);
  updateUndoButtons();
  render();
  return true;
}

// 서버의 최신 내용으로 다시 그린다(남의 변경 반영·충돌 뒤·실행 취소 뒤). 내 실행 취소 기록은
// 지우지 않고 **기준만 옮긴다** — 남의 변경은 기록되지 않고, 내 기록은 rev가 지켜 준다
// (남이 그 뒤에 고친 슬라이드는 되돌리기를 서버가 거절한다).
async function reloadLatest() {
  const scroller = document.querySelector("aside.col.order");
  const scrollTop = scroller?.scrollTop ?? 0;
  const beforeCount = els().length;
  let svc;
  try {
    svc = await rawCallTool("get_service", { service_id: state.serviceId });
  } catch {
    await loadServices();   // 이 예배가 지워졌을 수 있다 → 목록부터 다시
    toast("예배 목록이 바뀌어 다시 불러왔습니다");
    return false;
  }
  state.service = svc;
  state.theme = await loadServiceTheme(svc);
  syncThemeControls();
  // 사라진 슬라이드는 선택에서 제거
  const exist = new Set(slides().map((s) => s.id));
  state.selectedSet = new Set([...state.selectedSet].filter((id) => exist.has(id)));
  if (!exist.has(state.selected)) state.selected = slides()[0]?.id || null;
  if (state.selected && !state.selectedSet.size && !selectMode) state.selectedSet.add(state.selected);
  // 요소 개수가 달라졌으면 인덱스로 잡아둔 요소 선택은 엉뚱한 걸 가리키게 된다 → 해제.
  if (els().length !== beforeCount) { state.editEl = null; state.editElSet = new Set(); }
  undoLog.rebase(slides());
  updateUndoButtons();
  render();
  if (scroller) scroller.scrollTop = scrollTop;
  return true;
}

// ===== 충돌 안내 =====
// 낡은 버전으로 쓰려다 서버가 거절함(409) → 최신 내용을 다시 불러오고 몇 초 보이는 안내를 띄운다.
// (토스트는 1.4초라 놓치기 쉽다 — 내 변경이 저장되지 않았다는 건 분명히 알려야 한다)
let noticeT = null;
function notice(text) {
  let n = document.getElementById("notice");
  if (!n) {
    n = document.createElement("div");
    n.id = "notice";
    n.className = "notice";
    n.setAttribute("role", "alert");
    const msgEl = document.createElement("span");
    const close = document.createElement("button");
    close.type = "button"; close.textContent = "✕"; close.title = "닫기";
    close.onclick = () => n.classList.remove("show");
    n.append(msgEl, close);
    document.body.appendChild(n);
  }
  n.firstChild.textContent = text;
  n.classList.add("show");
  clearTimeout(noticeT);
  noticeT = setTimeout(() => n.classList.remove("show"), 6000);
}
let conflictReloading = null;
function handleConflict(err) {
  // 여러 장을 한 번에 바꾸다 거절되면 서버가 어긋난 장을 모두 알려 준다(conflict.conflicts) — 몇 번째 장인지 보여 준다.
  const list = err.conflict?.conflicts || [];
  const nos = list.map((c) => slides().findIndex((s) => s.id === c.id) + 1).filter((n) => n > 0).sort((a, b) => a - b);
  const where = nos.length ? ` (${nos.slice(0, 8).join("·")}번${nos.length > 8 ? ` 외 ${nos.length - 8}장` : ""})` : "";
  notice(err.tool === "restore_slides"
    ? "↩︎ 되돌릴 수 없습니다 — 그 사이 다른 곳에서 이 슬라이드를 고쳤어요. 최신 내용을 불러왔습니다."
    : list.length > 1
      ? `⚠️ 다른 곳에서 먼저 고친 슬라이드가 ${list.length}장 있어${where} 방금 변경은 하나도 저장하지 않았습니다. 최신 내용을 불러왔어요.`
      : `⚠️ 다른 곳에서 먼저 고쳐서${where} 방금 변경은 저장하지 않았습니다. 최신 내용을 불러왔어요.`);
  // 같은 순간 여러 건이 거절돼도 한 번만 다시 불러온다.
  conflictReloading ??= reloadLatest().finally(() => { conflictReloading = null; });
}
onConflict(handleConflict);
// 충돌은 위에서 이미 안내했다 — 각 호출부가 따로 잡지 않은 거절이 콘솔 오류로 남지 않게.
window.addEventListener("unhandledrejection", (e) => { if (e.reason?.handled) e.preventDefault(); });

function slideLabel(s) {
  for (const e of s.elements || []) {
    if (e.type === "text" && e.text) return e.text.split("\n")[0];
    if (e.type === "bible") return e.content?.ref || "성경 본문";
    if (e.type === "hymn") return e.content?.title || "찬송가";
    if (e.type === "reading") return e.content?.title || "교독문";
  }
  return (s.elements || [])[0] ? (s.elements[0].type) : "빈 화면";
}
const KIND_LABEL = { bible: "성경", hymn: "찬송", reading: "교독", text: "텍스트", shape: "도형", image: "이미지" };
function slideKind(s) {
  const els = s.elements || [];
  const content = els.find((e) => ["bible", "hymn", "reading"].includes(e.type));
  if (content) return KIND_LABEL[content.type];
  if (!els.length) return "빈";
  return KIND_LABEL[els[0].type] || els[0].type;
}

function elx(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
// 선 아이콘(client/shared/icons.svg — Lucide에서 골라 묶은 것, 로컬). 색·굵기는 CSS .ic가 정한다.
function ico(name) { return `<svg class="ic" aria-hidden="true"><use href="/shared/icons.svg#i-${name}"/></svg>`; }
// 단추를 아이콘만으로 — 글자는 aria-label·title(툴팁)로 남긴다
function icoBtn(cls, icon, label) {
  const b = elx("button", cls);
  b.type = "button"; b.innerHTML = ico(icon); b.title = label; b.setAttribute("aria-label", label);
  return b;
}

// A mini live preview of a slide (shared by list rows and tiles).
// Video backgrounds are swapped for a placeholder to avoid many <video> elements.
function thumbSlide(s) {
  let out = s;
  // 영상 배경/요소는 썸네일에서 <video> 대신 플레이스홀더로(여러 개 동시 재생 방지)
  if (s.background?.type === "video") {
    out = { ...out, background: { type: "gradient", from: "#1f2933", to: "#0b0e14", angle: 135 } };
  }
  if ((s.elements || []).some((e) => e.type === "video")) {
    out = { ...out, elements: (out.elements || []).map((e) =>
      e.type === "video" ? { type: "shape", shape: "rect", x: e.x, y: e.y, w: e.w, h: e.h, fill: "#0b0e14", stroke: "#556", stroke_width: 1 } : e) };
  }
  return out;
}
function buildThumb(s, sound) {
  const t = elx("div", "thumb");
  const stage = elx("div", "slide-layers");
  t.appendChild(stage);
  renderSlideWithLayers(stage, thumbSlide(s), state.theme);
  // 소리가 나는 장(사운드 트랙 구간 · 소리 켠 영상) — 썸네일 오른쪽 위 작은 스피커. 편집기에만(발표·보기 링크엔 없다).
  if (sound) t.appendChild(speakerMark("sound-thumb", sound));
  return t;
}
// 플레이바(재생 구간)가 쓰는 미리보기 media — 패널을 다시 그려도 같은 요소를 다시 붙인다(미리듣기가 끊기지 않게).
const pbMedia = new Map();   // "audio:<트랙 id>" | "video:<url>" → <audio>/<video>
function pbMediaFor(kind, key, url) {
  const k = `${kind}:${key}`;
  let m = pbMedia.get(k);
  if (m && m._pbUrl !== url) { pbRelease(k); m = null; }
  if (!m) {
    m = kind === "audio" ? new Audio() : document.createElement("video");
    m.preload = "metadata"; m.playsInline = true; m._pbUrl = url;
    if (kind === "video") m.className = "pb-video";
    else if (kind === "bgv" || kind === "sbgv") m.className = "pb-bgvideo";   // 소리 켠 배경 영상 미리 듣기(속성 · 사운드 탭)
    m.src = url;
    pbMedia.set(k, m);
  }
  return m;
}
// 다른 미리보기를 멈추고 이것을 "지금 미리듣기"로(사운드 탭 떠나기·예배 바꾸기에서 stopTrackPreview가 멈춘다)
function pbStartPreview(m, trackId) {
  for (const x of pbMedia.values()) if (x !== m) x.pause();
  if (previewAudio && previewAudio !== m) previewAudio.pause();
  previewAudio = m;
  if (trackId) m.dataset.trackId = trackId; else delete m.dataset.trackId;
}
// 미리보기를 놓는다 — 멈추고 파일을 풀어 준다(숨은 패널에서 소리가 계속 나지 않게 · 아이패드 미디어 요소가 쌓이지 않게)
function pbRelease(k) {
  const m = pbMedia.get(k);
  if (!m) return;
  pbMedia.delete(k);
  m._pbDetach?.();
  m.pause();
  if (previewAudio === m) previewAudio = null;
  try { m.removeAttribute("src"); m.load(); } catch {}
  m.remove();
}
// keep = 지금 화면에 다시 붙인 미리보기 키(그것만 남긴다). kind를 주면 그 종류만 본다.
function pbReleaseExcept(keep = [], kind = null) {
  for (const k of [...pbMedia.keys()]) {
    if (keep.includes(k)) continue;
    if (kind && !k.startsWith(kind + ":")) continue;
    pbRelease(k);
  }
}
// 패널 다시 그리기 동안 플레이바 손잡이의 포커스를 지킨다(키보드로 옮긴 뒤 저장하면 패널이 다시 그려진다 —
// 포커스가 BODY로 빠지면 다음 화살표가 캔버스의 요소를 옮겼다)
function pbFocusKey(box) {
  const a = document.activeElement;
  return a && box?.contains(a) && a.classList.contains("pb-h") ? a.dataset.fkey || null : null;
}
function pbRefocus(box, fk) {
  if (fk) box?.querySelector(`[data-fkey="${CSS.escape(fk)}"]`)?.focus({ preventScroll: true });
}
function setPlayRangeFields(o, v) {
  for (const k of ["play_start", "play_end"]) { if (v[k] == null) delete o[k]; else o[k] = v[k]; }
}
let previewAudio = null;   // 사운드 탭의 미리듣기(위에 둔다 — render·setPane이 시작할 때 이미 stopTrackPreview를 부를 수 있다)
// 스피커 표시 하나. 아이콘은 미리 만든 노드를 복제한다(장마다 innerHTML로 SVG를 파싱하면 190장 예배에서 고르기가 5~10ms 느려졌다).
let speakerIcon = null;
function speakerMark(cls, sound) {
  if (!speakerIcon) {
    const tpl = document.createElement("template");
    tpl.innerHTML = ico("volume-2");
    speakerIcon = tpl.content.firstElementChild;
  }
  const m = elx("span", cls);
  m.appendChild(speakerIcon.cloneNode(true));
  m.title = soundTitle(sound);
  m.setAttribute("role", "img");
  m.setAttribute("aria-label", m.title);
  return m;
}

// Compute the new id order when the dragged item (and, if it's part of a
// multi-selection, the whole selected group) is dropped before `targetId`.
// The group keeps its relative order. Returns null if dropping into the group.
function groupOrderFor(targetId) {
  const ids = slides().map((s) => s.id);
  const group = (state.selectedSet.has(dragId) && state.selectedSet.size > 1)
    ? ids.filter((id) => state.selectedSet.has(id))
    : [dragId];
  if (group.includes(targetId)) return null;
  const set = new Set(group);
  const rest = ids.filter((id) => !set.has(id));
  const at = rest.indexOf(targetId);
  return [...rest.slice(0, at), ...group, ...rest.slice(at)];
}

// Shared HTML5 drag-to-reorder for any element carrying dataset.id (rows & tiles).
// Multi-selection aware: dragging a selected row moves the whole selection.
let dragId = null;
function wireDrag(el) {
  el.addEventListener("dragstart", (e) => { dragId = el.dataset.id; e.dataTransfer.effectAllowed = "move"; });
  el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("drag-over"); });
  el.addEventListener("dragleave", () => el.classList.remove("drag-over"));
  el.addEventListener("drop", async (e) => {
    e.preventDefault();
    el.classList.remove("drag-over");
    if (!dragId) return;
    const newIds = groupOrderFor(el.dataset.id);
    dragId = null;
    if (!newIds) return;
    reorderTo(newIds);
  });
}

// 순서 바꾸기 — 목록을 먼저 바꿔 그리고 서버에 보낸다(예배 전체를 다시 읽지 않는다).
// strict: 그 사이 누가 장을 더하거나 지웠으면 낡은 목록으로 순서를 덮어쓰지 않는다(CONFLICT → 최신으로 다시 그림).
function reorderTo(newIds, revealId = null) {
  const by = new Map(slides().map((s) => [s.id, s]));
  const ids = newIds.filter((id) => by.has(id));
  for (const id of by.keys()) if (!ids.includes(id)) ids.push(id);   // 줄을 기다리는 사이 바뀐 장(드묾) — 뒤에 그대로
  if (ids.every((id, i) => slides()[i]?.id === id)) return Promise.resolve();
  state.service.slides = ids.map((id) => by.get(id));
  const job = sendWrite("순서 바꾸기", async () => {
    await callTool("reorder_slides", { service_id: state.serviceId, ordered_slide_ids: slides().map((s) => s.id), strict: true });
    undoLog.observe(slides(), new Set());
    updateUndoButtons();
  });
  render();
  if (revealId) revealSlide(revealId);
  return job;
}

// ===== 좁은 화면(휴대폰·아이패드 세로) =====
// 3열 고정 레이아웃은 좌우 패널만 600px이라 좁은 화면에선 캔버스가 안 들어간다.
// CSS가 레이아웃을 바꾸고, 여기서는 "지금 어느 화면인지"와 서랍 여닫기만 관리한다.
function setPane(pane) {
  document.body.dataset.pane = pane;
  for (const b of document.querySelectorAll("#mobile-tabs button")) b.classList.toggle("active", b.dataset.pane === pane);
  // 속성은 서랍으로 띄운다(휴대폰에선 화면 전체를 덮음)
  document.body.classList.toggle("props-open", pane === "props");
  if (pane !== "props") stopTrackPreview();   // 휴대폰: 속성(사운드 탭) 화면을 떠나면 미리듣기도 멈춘다
  if (pane === "canvas") renderPreview();   // 숨어 있던 캔버스는 크기가 0이었으므로 다시 그린다
}
function togglePropsDrawer(open) {
  const on = open ?? !document.body.classList.contains("props-open");
  if (on) syncTopbarHeight();   // 열기 직전에 한 번 더 — 상단바가 움직였는데 크기는 그대로면 ResizeObserver가 모른다
  document.body.classList.toggle("props-open", on);
  $("props-toggle")?.setAttribute("aria-expanded", String(on));
  if (!on) stopTrackPreview();   // 아이패드 서랍을 닫으면 미리듣기도 멈춘다(■ 단추가 안 보이게 된다)
}
// 속성 서랍(768~1200px)은 상단바 바로 아래에서 시작한다(CSS --topbar-h). 상단바 높이는 손가락 기기(44px 단추)·
// 줄바꿈 등으로 달라지므로 고정값 대신 잰다. 예전엔 top: 0이라 서랍이 상단바 오른쪽(⚙속성·▶발표)을 덮었다.
// 로그인 안내 띠(#login-banner)가 상단바 아래에 떠 있으면 서랍은 그 띠 아래에서 시작한다(띠를 덮지 않게).
function syncTopbarHeight() {
  const bar = document.querySelector(".topbar");
  if (!bar) return;
  const band = document.getElementById("login-banner");
  const lm = document.getElementById("live-media");   // 발표 중 실시간 플레이바도 상단바 아래 흐름 안에 있다
  const below = lm && !lm.hidden ? lm : band && !band.hidden ? band : bar;
  document.documentElement.style.setProperty("--topbar-h", `${Math.max(0, Math.round(below.getBoundingClientRect().bottom))}px`);
}
// 순서 목록 사용법(?) — 긴 안내문을 늘 펼쳐 두지 않고 눌렀을 때만 **순서 머리 바로 아래 풍선**으로 띄운다.
// 예전엔 목록 맨 위(#slide-list 안)에 펼쳤는데, 목록을 내려 둔 채(휴대폰은 "순서" 탭을 열면 고른 장으로 스크롤한다)
// 누르면 안내문이 스크롤 위쪽 화면 밖에 열려 "눌러도 아무 반응이 없다"(2026-12-07 오너 보고). 머리는 sticky라 풍선은 늘 보인다.
// 닫기: ? 다시 · 바깥 누르기 · Esc.
function setListHelp(on) {
  const b = $("list-help"), hint = $("list-hint");
  if (!b || !hint) return;
  hint.hidden = !on;
  b.setAttribute("aria-expanded", String(on));
}
function wireListHelp() {
  const b = $("list-help");
  if (!b || !$("list-hint")) return;
  b.onclick = (e) => { e.stopPropagation(); setListHelp($("list-hint").hidden); };
  document.addEventListener("pointerdown", (e) => {
    if ($("list-hint").hidden || e.target.closest?.("#list-help, #list-hint")) return;
    setListHelp(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("list-hint").hidden) { setListHelp(false); b.focus(); }
  });
}
function wireResponsive() {
  // 터치 기기면 순서 바꾸기 ▲▼를 띄운다(HTML5 드래그는 터치에서 동작하지 않음).
  if (matchMedia("(hover: none)").matches || navigator.maxTouchPoints > 0) document.body.classList.add("touch");
  $("props-toggle").onclick = () => togglePropsDrawer();
  $("props-close").onclick = () => togglePropsDrawer(false);
  syncTopbarHeight();
  // border-box를 본다 — 기본(content-box)이면 여백(padding)만 바뀔 때(손가락 기기 상단바) 알려 주지 않는다
  if (window.ResizeObserver) new ResizeObserver(syncTopbarHeight).observe(document.querySelector(".topbar"), { box: "border-box" });
  addEventListener("resize", syncTopbarHeight);
  $("presenting-now").onclick = goToPresenting;
  wireSelectMode();
  for (const b of document.querySelectorAll("#mobile-tabs button")) b.onclick = () => setPane(b.dataset.pane);
  // 휴대폰 폭에서만 탭 화면을 쓴다. 넓어지면 3열로 돌아가므로 서랍도 닫는다.
  const narrow = matchMedia("(max-width: 767px)");
  const sync = () => {
    if (narrow.matches) setPane(document.body.dataset.pane || "canvas");
    else { delete document.body.dataset.pane; togglePropsDrawer(false); }
  };
  narrow.addEventListener("change", sync);
  sync();
}
// 슬라이드 한 칸 위/아래로 (터치에서 드래그 대신)
async function moveSlide(id, delta) {
  const ids = slides().map((s) => s.id);
  const i = ids.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return;
  ids.splice(j, 0, ids.splice(i, 1)[0]);
  await reorderTo(ids, id);
}

// List-row click with multi-select (plain / ⌘·Ctrl toggle / Shift range).
function onRowClick(s, e) {
  state.editEl = null;
  state.editElSet = new Set();
  state.editingTemplate = null;
  const ids = slides().map((x) => x.id);
  if (e.shiftKey && state.anchor && ids.includes(state.anchor)) {
    const a = ids.indexOf(state.anchor), b = ids.indexOf(s.id);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    state.selectedSet = new Set(ids.slice(lo, hi + 1));
    state.selected = s.id;
  } else if (e.metaKey || e.ctrlKey || selectMode) {   // ☑ 선택(손가락 기기) 중이면 탭 = ⌘ 클릭
    if (state.selectedSet.has(s.id)) state.selectedSet.delete(s.id);
    else state.selectedSet.add(s.id);
    state.selected = s.id;
    state.anchor = s.id;
  } else {
    setSingleSelection(s.id);
  }
  render();
}

// ---------- service / theme ----------
async function loadServices(selectId) {
  state.services = await callTool("list_services");
  const sel = $("service-select");
  sel.innerHTML = "";
  for (const s of state.services) {
    const o = document.createElement("option");
    o.value = s.id;
    o.textContent = `${s.date} ${s.worship_part} · ${s.title}`;
    sel.appendChild(o);
  }
  // 초기 로드(명시적 선택 없음)에선 이 기기가 따라가는 세션에서 발표 중인 예배를 우선 선택 → 진행 중 발표를 끊지 않고 동기화.
  let target = selectId;
  if (!target) {
    const ps = await callTool("get_presentation_state", { session: present.session, sessions: true })
      .catch(() => callTool("get_presentation_state", { sessions: true })).catch(() => ({}));   // 따라가던 세션이 끝났으면 기본 세션
    if (ps?.sessions) onSessions(ps.sessions);
    target = (ps?.service_id && state.services.some((s) => s.id === ps.service_id)) ? ps.service_id : state.services[0]?.id;
  }
  if (target) { sel.value = target; await selectService(target); }
  else { state.service = null; render(); }
}

async function selectService(id) {
  stopTrackPreview();
  pbReleaseExcept();   // 앞 예배의 미리보기 요소를 모두 놓는다(쌓이지 않게)   // 다른 예배로 — 앞 예배의 미리듣기가 ■ 단추 없이 남지 않게
  state.serviceId = id;
  state.service = await callTool("get_service", { service_id: id });
  state.theme = await loadServiceTheme(state.service);
  syncThemeControls();
  setSingleSelection(slides()[0]?.id || null);
  undoLog.reset(slides());   // 새 예배 → 실행취소 기록 초기화(현재 상태를 기준으로)
  updateUndoButtons();
  render();
  if (histVisible()) loadHistory();   // 기록 탭을 연 채 예배를 바꾸면 그 예배의 기록으로
  // ★ 예배를 열거나 바꾸는 것은 발표 화면에 아무 영향이 없다(설계 3.4 발표 세션 분리).
  //   예전엔 여기서 present_set_service를 불러, 여러 곳에서 편집하면 발표 화면이 엉뚱한 예배로 넘어갔다.
  //   발표할 예배는 ▶ 발표(present_start)로만 바뀐다 — 링크만 이 예배로 맞춰 둔다.
  $("open-presenter").href = presenterUrl(id, present.session);
  syncPresence();
}

// ▶ 발표 = 발표 세션 시작. 발표 화면이 /presenter/?s=<세션>&start=<예배>로 열리며 present_start를 부른다.
// 기본 세션이면 예전 주소 그대로(/presenter/?start=…). 새 세션은 name까지(발표 창이 그 이름으로 만든다).
function presenterUrl(id, sid = DEFAULT_SESSION, name = null) {
  const q = new URLSearchParams();
  if (sid && sid !== DEFAULT_SESSION) q.set("s", sid);
  if (id) q.set("start", id);
  if (name) q.set("name", name);
  const qs = q.toString();
  return `/presenter/${qs ? `?${qs}` : ""}`;
}
function serviceName(id) {
  const s = state.services.find((x) => x.id === id);
  return s ? `${s.date} ${s.worship_part} · ${s.title}` : "다른 예배";
}
// 다른 예배가 지금 그 세션의 발표 화면에 나가고 있으면 먼저 묻는다(예배 중 실수로 바꾸지 않게).
const switchingPresentation = (p = present) => !!(p.live && p.service_id && p.service_id !== state.serviceId);
function switchQuestion(href, p = present) {
  const where = multiSessions() ? `“${p.name || "기본"}” 세션의 ` : "";
  const by = p.driver?.who ? ` (${peerLabel(p.driver.who)} · ${agoText(p.driver.at)})` : "";
  return {
    title: "발표를 이 예배로 바꿀까요?",
    message: `지금 ${where}발표 화면에는 다른 예배(${serviceName(p.service_id)})가 나가고 있습니다${by}.\n` +
      "바꾸면 발표 화면이 바로 이 예배의 첫 장으로 넘어갑니다.",
    confirmText: "이 예배로 발표", cancelText: "그대로 두기", danger: true, href,
  };
}
async function confirmSwitchPresentation() {
  if (!switchingPresentation()) return true;
  return ui.confirm(switchQuestion());
}
function agoText(at) {
  const t = Date.parse(at || "");
  if (!Number.isFinite(t)) return "";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  return m < 1 ? "방금" : m < 60 ? `${m}분 전` : m < 24 * 60 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
}
// 다른 사람이 그 세션을 넘기고 있나(소프트 표시 — 잠그지 않는다). 로그인이 있는 클라우드에서만 사람을 가린다
// (설치판은 탭마다 이름이 달라 같은 사람도 남으로 보인다). 같은 사람의 다른 기기(같은 이메일)는 남이 아니다.
function drivenByOther(row) {
  if (!row?.live || !row.driver?.who || !state.cloud || !account?.id) return false;
  return row.driver.who.replace(/ \(.*\)$/, "") !== account.id;
}
function takeoverQuestion(row, href) {
  const who = peerLabel(row.driver?.who) || "다른 사람";
  return {
    title: `${who}님이 “${row.name}” 세션을 넘기고 있습니다`,
    message: `마지막 조작 ${agoText(row.driver?.at)} · ${row.service_id ? serviceName(row.service_id) : "예배 없음"} ${row.index + 1}번째 장.\n` +
      "이어받으면 이 기기에서도 이 세션을 넘깁니다(두 사람이 같이 넘기면 화면이 섞입니다 — 먼저 말씀하세요).",
    confirmText: "이어받기", cancelText: "그만두기", href,
  };
}

// ▶ 발표 → 어느 세션으로 발표할지 고른다(이 기기가 마지막에 고른 세션이 맨 먼저 · 첫 포커스 — Enter면 바로 연다).
// 세션마다: ▶ 발표 창 열기(진짜 링크 — 팝업 차단·사파리) · 📱 리모컨(창 없이 이 기기에서 넘기기) · ⋯(이름 바꾸기·끝내기).
// 맨 아래 ＋ 새 세션(이름 — 예: 교육관). ⌘/Ctrl·가운데 단추로 누르면 묻지 않고 마지막 세션으로 바로 연다.
function wirePresentButton() {
  const a = $("open-presenter");
  a.onclick = (e) => {
    a.href = presenterUrl(state.serviceId, present.session);
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) return;   // 묻지 않고 마지막 세션으로(새 탭)
    e.preventDefault();
    openSessionPicker();
  };
}

const canDrive = () => !state.role || ["automation", "editor", "admin"].includes(state.role);
// 같은 브라우저 발표 창에 바로 알려도 되나 — 역할을 **안 뒤에만**(whoami 전에는 검토자인지 모른다). 검토자는 절대 보내지 않는다.
let whoKnown = false;
const canDriveKnown = () => whoKnown && (state.cloud ? ["automation", "editor", "admin"].includes(state.role) : canDrive());
async function openSessionPicker() {
  try {
    const r = await callTool("get_presentation_state", { session: DEFAULT_SESSION, sessions: true });
    if (r?.sessions) onSessions(r.sessions);
  } catch { /* 목록을 못 받아도 아는 것으로 */ }
  if (!presentSessions.length) presentSessions = [{ session: DEFAULT_SESSION, name: "기본", default: true, live: false, service_id: null, index: 0 }];
  const choice = await ui.sheet({
    title: "어느 발표 세션으로 발표할까요?",
    message: `발표할 예배: ${serviceName(state.serviceId)}\n세션마다 발표 화면·넘기기가 따로입니다(예: 기본 · 교육관). 이 기기는 고른 세션을 기억합니다.`,
    wide: true,
    build: buildSessionSheet,
    onSubmit: () => { const a = document.activeElement?.closest?.(".ps-new")?.querySelector(".ps-new-open"); a?.click(); },
  });
  if (!choice) return;
  const row = sessionRow(choice.sid) || { session: choice.sid, name: choice.name || "새 세션" };
  if (choice.act === "opened") {
    // 따라가기는 링크를 누른 그 순간 이미 바꿨다(openedNow) — 여기는 창이 닫힌 뒤(뒤 탭이면 늦을 수 있다)
    toast(`“${choice.name || row.name}” 세션으로 발표 창을 열었습니다 — 이 기기도 이 세션을 따라갑니다`);
  } else if (choice.act === "confirm") {
    // 다른 예배가 나가는 중이거나 다른 사람이 넘기는 중 → 확인 단추가 진짜 링크(그 단추를 누른 동작으로 새 창)
    const href = presenterUrl(state.serviceId, choice.sid);
    const switching = switchingPresentation(row);
    const q = switching ? switchQuestion(href, row) : takeoverQuestion(row, href);
    if (await ui.confirm({ ...q, onOpen: () => openedNow(choice.sid) })) {
      toast(switching ? `“${row.name}” 세션에서 이 예배를 발표합니다` : `“${row.name}” 세션을 이어받았습니다`);
    }
  } else if (choice.act === "follow") {
    if (drivenByOther(row) && !(await ui.confirm({ ...takeoverQuestion(row), href: undefined }))) return;
    followSession(choice.sid);
    toast(`이제 이 기기는 “${row.name}” 세션을 넘깁니다(📺 발표로 보내기 · 두 번 탭)`);
  } else if (choice.act === "more") {
    await sessionMore(row);
  } else if (choice.act === "relogin") {
    relogin();
  }
}

// 발표 창 링크를 누른 그 순간 — 이 기기가 그 세션을 따라가게 한다. 창이 닫히기(done)를 기다리면 안 된다:
// 새 발표 창이 앞으로 오면 이 탭은 뒤로 가고 크롬이 뒤 탭 타이머를 몇 초씩 늦춰(e2e 실측) 그동안 편집기·리모컨이 예전 세션을 넘긴다.
function openedNow(sid, created = false) {
  if (created) pendingNewSession = { sid, at: Date.now() };
  followSession(sid);
}

function buildSessionSheet(done) {
  const list = elx("div", "ps-list");
  const reviewer = !canDrive();
  // 로그인이 곧(6시간 안) 끝나거나 끝났으면 맨 위에 한 줄 — 발표를 시작·이어받는 바로 그때 보이게(닫은 띠와 상관없이).
  const lw = loginWarningBox(() => done({ act: "relogin" }));
  const head = lw ? [lw] : [];
  for (const row of presentSessions) {
    const item = elx("div", "ps-row" + (row.session === present.session ? " current" : "") + (row.live ? " live" : ""));
    const main = elx("div", "ps-main");
    const head = elx("div", "ps-head");
    head.append(elx("span", "ps-dot", row.live ? "●" : "○"), elx("span", "ps-name", row.name || "세션"));
    if (row.session === present.session) head.append(elx("span", "ps-tag", "이 기기"));
    main.append(head);
    const bits = [row.live ? `발표 화면 ${row.presenters || 1}개` : "발표 화면 없음"];
    if (row.service_id) bits.push(`${serviceName(row.service_id)} · ${row.index + 1}번째 장${row.blackout ? " · 검은 화면" : ""}`);
    if (row.driver?.who) bits.push(`${peerLabel(row.driver.who)} ${agoText(row.driver.at)}`);
    main.append(elx("div", "ps-sub", bits.join(" · ")));
    const acts = elx("div", "ps-acts");
    const needAsk = !reviewer && (switchingPresentation(row) || drivenByOther(row));
    let open;
    if (needAsk) {
      open = elx("button", "ld-btn ld-primary ps-open", "▶ 발표 창 열기");
      open.type = "button";
      open.onclick = () => done({ act: "confirm", sid: row.session });
    } else {
      open = elx("a", "ld-btn ld-primary ps-open", reviewer ? "▶ 발표 창(따라가기)" : "▶ 발표 창 열기");
      // 검토자(방송실 PC 토큰)는 시작할 수 없다 → 그 세션을 따라가기만 하는 창
      open.href = reviewer ? presenterUrl(null, row.session) : presenterUrl(state.serviceId, row.session);
      open.target = "_blank"; open.rel = "noopener";
      open.onclick = () => { openedNow(row.session); setTimeout(() => done({ act: "opened", sid: row.session, name: row.name }), 0); };
    }
    open.title = row.live && row.service_id === state.serviceId ? "같은 예배면 지금 위치 그대로 창을 하나 더 엽니다" : "이 세션에서 이 예배를 발표합니다";
    if (row.session === present.session) open.dataset.autofocus = "";
    acts.append(open);
    const follow = elx("button", "ld-btn ps-follow");
    follow.innerHTML = `${ico("smartphone")}<span>리모컨</span>`;
    follow.type = "button";
    follow.title = "발표 창은 열지 않고, 이 기기의 📺 발표로 보내기·두 번 탭이 이 세션을 넘깁니다";
    follow.onclick = () => done({ act: "follow", sid: row.session });
    acts.append(follow);
    if (!reviewer) {
      const more = elx("button", "ld-btn ps-more", "⋯");
      more.type = "button"; more.title = "이름 바꾸기 · 세션 끝내기"; more.setAttribute("aria-label", `${row.name} 세션: 이름 바꾸기 · 끝내기`);
      more.onclick = () => done({ act: "more", sid: row.session });
      acts.append(more);
    }
    item.append(main, acts);
    list.append(item);
  }
  if (reviewer) return [...head, list];
  // ＋ 새 세션 — id를 여기서 정해 링크 주소에 싣는다(발표 창이 그 id로 만든다 — 서버에 먼저 묻지 않아야 진짜 링크로 열 수 있다).
  const box = elx("div", "ps-new");
  if (presentSessions.length >= 8) {
    box.append(elx("p", "ps-sub", "발표 세션은 8개까지 열 수 있습니다 — 쓰지 않는 세션을 ⋯ → 끝내기로 닫으세요."));
    return [...head, list, box];
  }
  const sid = (crypto.randomUUID?.() || `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
  const taken = new Set(presentSessions.map((x) => x.name));
  let n = 2; while (taken.has(`세션 ${n}`)) n++;
  const lab = elx("label", "ps-new-label", "＋ 새 세션");
  const inp = elx("input", "ld-input ps-new-name");
  inp.type = "text"; inp.maxLength = 30; inp.placeholder = `이름(예: 교육관) — 비우면 “세션 ${n}”`; inp.autocomplete = "off";
  inp.setAttribute("aria-label", "새 세션 이름");
  const go = elx("a", "ld-btn ps-new-open", "▶ 새 세션으로 발표");
  go.target = "_blank"; go.rel = "noopener";
  const nameOf = () => inp.value.trim().replace(/\s+/g, " ").slice(0, 30) || `세션 ${n}`;
  const sync = () => { go.href = presenterUrl(state.serviceId, sid, nameOf()); };
  inp.addEventListener("input", sync);
  sync();
  go.onclick = () => { sync(); openedNow(sid, true); setTimeout(() => done({ act: "opened", sid, name: nameOf(), created: true }), 0); };
  lab.append(inp);
  box.append(lab, go);
  return [...head, list, box];
}

async function sessionMore(row) {
  const pick = await ui.choose({
    title: `“${row.name}” 세션`,
    message: row.live ? `발표 화면 ${row.presenters || 1}개가 이 세션을 따라가고 있습니다.` : "이 세션을 따라가는 발표 화면이 없습니다.",
    choices: [{ value: "rename", text: "이름 바꾸기" }, { value: "end", text: row.default ? "비우기" : "세션 끝내기" }],
  });
  if (pick === "rename") {
    const name = await ui.prompt({ title: "세션 이름 바꾸기", label: "새 이름", value: row.name, maxLength: 30, confirmText: "바꾸기",
      hint: "발표 창의 제목과 안내 줄에 보입니다(화면 출력에는 나오지 않습니다)." });
    if (name == null) return;
    try { await callTool("present_session_rename", { session: row.session, name }); toast("세션 이름을 바꿨습니다"); }
    catch (e) { failed("이름을 바꾸지 못했습니다", e); }
  } else if (pick === "end") {
    const ok = await ui.confirm({
      title: row.default ? "기본 세션을 비울까요?" : `“${row.name}” 세션을 끝낼까요?`,
      message: (row.live ? `이 세션의 발표 화면 ${row.presenters || 1}개는 지금 화면을 그대로 두고 혼자 넘깁니다(리모컨·편집기는 더 이상 닿지 않습니다).\n` : "") +
        (row.default ? "기본 세션은 없어지지 않고 비워집니다(예전 발표 주소·즐겨찾기는 계속 이 세션을 따라갑니다)." : "다시 쓰려면 ▶ 발표에서 새 세션을 여세요."),
      confirmText: row.default ? "비우기" : "세션 끝내기", danger: true,
    });
    if (!ok) return;
    try { await callTool("present_session_end", { session: row.session }); toast(row.default ? "기본 세션을 비웠습니다" : "세션을 끝냈습니다"); }
    catch (e) { failed("세션을 끝내지 못했습니다", e); }
  }
}

// ===== 실행취소 / 다시실행 (⌘/Ctrl+Z · ⌘/Ctrl+Shift+Z) =====
// **이 편집기가 바꾼 슬라이드만** 되돌린다(history.js). 예전처럼 예배 전체를 덮어쓰지 않는다.
// 되돌릴 슬라이드를 그 뒤 다른 곳에서 고쳤으면 서버(restore_slides)가 거절한다 → 안내만 하고
// 아무것도 바꾸지 않는다(남의 작업을 지우지 않는다).
function updateUndoButtons() {
  const u = $("undo-btn"), r = $("redo-btn");
  if (u) u.disabled = !undoLog.canUndo();
  if (r) r.disabled = !undoLog.canRedo();
}
let undoBusy = false;
async function undoRedo(dir) {
  if (undoBusy) return;
  undoBusy = true;
  await writeChain;   // 아직 서버에 가는 중인 내 동작이 기록된 뒤에(방금 한 동작을 되돌릴 수 있게)
  const plan = dir < 0 ? undoLog.undoPlan() : undoLog.redoPlan();
  if (!plan) { undoBusy = false; toast(dir < 0 ? "더 되돌릴 게 없어요" : "다시 실행할 게 없어요"); return; }
  try {
    const r = await rawCallTool("restore_slides", { service_id: state.serviceId, ...plan });
    if (dir < 0) undoLog.undone(r.revs); else undoLog.redone(r.revs);
    await reloadLatest();
    toast(dir < 0 ? "실행 취소" : "다시 실행");
  } catch (e) {
    if (e.code === "CONFLICT") { if (dir < 0) undoLog.dropUndo(); else undoLog.dropRedo(); }   // 안내·다시 불러오기는 handleConflict
    else toast((dir < 0 ? "실행 취소" : "다시 실행") + " 실패: " + e.message);
  } finally {
    undoBusy = false;
    updateUndoButtons();
  }
}
const undo = () => undoRedo(-1);
const redo = () => undoRedo(1);

// reflect the service's theme/color/transition into the topbar controls
function syncThemeControls() {
  const s = state.service;
  if (!s) return;
  $("theme-select").value = s.theme_id;
  $("bg-color").value = state.theme?.background?.value || "#1a1a2e";
  $("accent-color").value = state.theme?.colors?.accent || "#7aa2f7";
  $("font-select").value = s.theme_overrides?.font || "";
  $("transition-select").value = s.transition || "none";
}

async function refresh() {
  state.service = await callTool("get_service", { service_id: state.serviceId });
  const exist = new Set(slides().map((s) => s.id));
  state.selectedSet = new Set([...state.selectedSet].filter((id) => exist.has(id)));
  if (!exist.has(state.selected)) state.selected = slides()[0]?.id || null;
  if (state.selected && state.selectedSet.size === 0 && !selectMode) state.selectedSet.add(state.selected);
  undoLog.observe(slides());   // 내 동작으로 바뀐 슬라이드를 실행취소 기록에(남의 변경은 빠진다)
  updateUndoButtons();
  render();
}

async function reloadTheme() {
  state.service = await callTool("get_service", { service_id: state.serviceId });
  state.theme = await loadServiceTheme(state.service);
  syncThemeControls();
  render();
}

function initThemeSelect() {
  const sel = $("theme-select");
  for (const t of BUILTIN_THEMES) {
    const o = document.createElement("option");
    o.value = t.id; o.textContent = t.name; sel.appendChild(o);
  }
  // 예배 정보 쓰기는 지금 들고 있는 예배 rev를 base_rev로 보낸다(다른 곳에서 먼저 바꿨으면 CONFLICT).
  sel.onchange = async () => {
    await callTool("set_service_theme", { service_id: state.serviceId, theme_id: sel.value, base_rev: state.service?.rev });
    await reloadTheme();
  };
  // custom colors: background (테마 기본 배경) + accent (메인)
  const setOverride = async (patch) => {
    const cur = state.service?.theme_overrides || {};
    await callTool("set_service_theme", { service_id: state.serviceId, overrides: { ...cur, ...patch }, base_rev: state.service?.rev });
    await reloadTheme();
  };
  $("bg-color").onchange = (e) => setOverride({ background: { type: "color", value: e.target.value } });
  $("accent-color").onchange = (e) => setOverride({ accent: e.target.value });
  $("font-select").onchange = (e) => setOverride({ font: e.target.value || undefined });
  $("theme-reset").onclick = async () => {
    await callTool("set_service_theme", { service_id: state.serviceId, overrides: null, base_rev: state.service?.rev });
    await reloadTheme();
  };
  $("transition-select").onchange = async (e) => {
    const r = await callTool("set_service_transition", { service_id: state.serviceId, transition: e.target.value, base_rev: state.service?.rev });
    state.service.transition = e.target.value;
    if (r?.rev != null) state.service.rev = r.rev;   // 다시 읽지 않으므로 rev를 직접 맞춘다(다음 쓰기가 자기 자신과 충돌하지 않게)
    try { await callTool("present_reload", { service_id: state.serviceId }); } catch {}   // 이 예배를 띄운 세션 모두
  };
}

// ---------- render ----------
function render() {
  $("edit-view").hidden = state.mode !== "list";
  $("tiles-view").hidden = state.mode !== "tiles";
  // 휴대폰: 타일 보기에선 아래 탭(순서·편집·속성)을 감춘다 — 탭은 리스트 보기의 화면을 고르는 것이라 타일에선 눌러도 아무 일이 없었다.
  // 나가는 길은 상단바 [리스트|타일]. CSS가 휴대폰 폭에서만 이 표시를 본다.
  document.body.classList.toggle("mode-tiles", state.mode === "tiles");
  $("view-list").classList.toggle("active", state.mode === "list");
  $("view-tiles").classList.toggle("active", state.mode === "tiles");
  $("order-count").textContent = state.service ? `${slides().length}장` : "";
  const editing = !!state.editingTemplate;
  $("tpl-edit-bar").hidden = !editing;
  $("canvas-bar").hidden = editing;
  if (editing) $("tpl-edit-name").textContent = state.editingTemplate.name;
  if (state.mode === "tiles") { renderTiles(); stopTrackPreview(); }   // 타일에선 오른쪽 패널(사운드 탭)이 안 보인다 — 미리듣기도 멈춘다
  else { renderList(); renderPreview(); renderInspector(); renderDesignPanel(); renderTemplatePanel(); }
  renderSoundList();                             // 사운드 탭(내용이 바뀌었을 때만 다시 그린다) + 탭의 수
  if (histVisible()) renderHistory({ keepScroll: true });   // 기록 탭(고른 장 표시 · 장 번호가 따라온다 — 보던 자리 그대로)
  updatePresentingBadge(presentingSlideId());   // 예배를 바꿔도 상단바 표시가 따라오게
  updatePeerMarkers();                           // 다시 그린 목록에 접속자 이름표를 다시 붙인다
  syncPresence();                                // 고른 슬라이드가 바뀌었으면 알린다(같으면 안 보낸다)
}

// The slide the canvas/design editor is operating on: the template draft while
// editing a template, otherwise the selected service slide.
function selectedSlide() {
  if (state.editingTemplate) return state.editingTemplate.draft;
  return slides().find((s) => s.id === state.selected) || null;
}
// The actual selected service slide (ignores any template draft).
function serviceSlide() {
  return slides().find((s) => s.id === state.selected) || null;
}

function renderList() {
  const root = $("slide-list");
  root.innerHTML = "";
  if (!state.service) { root.innerHTML = '<p class="muted" style="padding:12px">예배 순서가 없습니다. “+ 새 예배”로 시작하세요.</p>'; return; }
  $("list-hint").textContent = listHint();   // 글은 (?) 풍선(wireListHelp)에 — 목록 안에 두면 스크롤 위로 사라진다
  const pid = presentingSlideId();
  const sound = slideSoundMap(slides(), tracks());
  slides().forEach((s, i) => {
    const sel = state.selectedSet.has(s.id);
    const row = elx("div", "slide-row" + (sel ? " sel" : "") + (s.id === state.selected ? " primary" : "") + (s.id === pid ? " presenting" : "") + (s.hidden ? " hidden" : "") + (s.id === state.styleSource ? " style-src" : ""));
    row.draggable = true;
    row.dataset.id = s.id;
    const meta = elx("div", "row-meta");
    // 아이패드 폭(768~1200px)의 52px 썸네일엔 스피커 자리가 없다(왼쪽 위 "● 발표중" · 아래 접속자 이름표가 덮는다) →
    // 그 폭에서만 CSS가 썸네일 스피커 대신 이 줄(종류 글자 앞)의 스피커를 보인다.
    const snd = sound.get(s.id);
    if (snd) meta.append(speakerMark("sound-meta", snd));
    meta.append(elx("span", "badge", slideKind(s)), elx("span", "label", slideLabel(s)));
    const hide = icoBtn("hide" + (s.hidden ? " on" : ""), s.hidden ? "eye-off" : "eye", s.hidden ? "발표에 다시 보이기" : "발표에서 숨기기");
    hide.onclick = (e) => { e.stopPropagation(); toggleHidden(s.id); };
    const del = icoBtn("del danger", "x", "이 슬라이드 지우기(확인 후)");
    del.onclick = (e) => { e.stopPropagation(); confirmRemove(s.id); };
    // 터치 기기용 순서 이동(▲▼). CSS가 body.touch일 때만 보여준다.
    const movers = elx("div", "movers");
    const mv = (label, delta, title) => {
      const b = icoBtn(null, label, title);
      b.onclick = (e) => { e.stopPropagation(); moveSlide(s.id, delta); };
      return b;
    };
    movers.append(mv("chevron-up", -1, "위로"), mv("chevron-down", 1, "아래로"));
    // 버튼 4개를 한 묶음으로. 터치에선 CSS가 이걸 2×2로 접는다 — 한 줄로 늘어놓으면
    // 좁은 화면에서 제목이 21px밖에 못 받는다(아이패드 실측).
    const acts = elx("div", "row-acts");
    acts.append(movers, hide, del);
    row.append(elx("span", "pick", sel ? "☑" : "☐"), elx("span", "num", String(i + 1)), buildThumb(s, sound.get(s.id)), meta, acts);
    row.onclick = (e) => onRowClick(s, e);
    // 더블클릭/두 번 탭 → 발표로 보내기. 휴대폰·아이패드의 "순서" 탭에는 캔버스 하단의
    // 📺 버튼이 안 보여서 목록에서 바로 띄울 방법이 없었다(타일 뷰는 원래 더블클릭 지원).
    row.ondblclick = () => { if (!selectMode) presentIndex(i); };
    wireDoubleTap(row, () => presentIndex(i), { key: s.id });
    wireDrag(row);
    root.appendChild(row);
  });
  renderSelectBar();
}

// 터치 기기의 "두 번 탭" → fn(). 아이패드는 네이티브 dblclick이 안 오거나 늦게 오는 경우가
// 있어 직접 감지한다. 터치 포인터에서만 동작하므로 마우스(데스크톱) 경로는 dblclick 그대로.
// 버튼(숨기기·삭제·순서이동) 위에서 시작한 탭은 무시한다 — 그 버튼의 동작이 우선.
// 두 번 탭 → 발표. 상태를 **요소 바깥(모듈 스코프)** 에 둔다.
// 첫 탭은 onRowClick → render()로 목록을 통째로 다시 그린다 → 두 번째 탭은 방금 만들어진
// **새 요소**에 떨어진다. 그래서 노드 클로저에 lastAt을 두면 값이 항상 0이라 영영 안 먹었다
// (데스크톱은 dblclick이 브라우저 기본 이벤트고 위치·시간으로 판정해서 멀쩡했다).
// key는 슬라이드 id — 다시 그려도 같은 슬라이드면 같은 키다.
let lastTap = { key: null, at: 0 };
function wireDoubleTap(node, fn, { ms = 400, key = null } = {}) {
  node.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "touch") return;
    if (selectMode || e.target.closest("button")) { lastTap = { key: null, at: 0 }; return; }
    const k = key ?? node;
    if (lastTap.key === k && e.timeStamp - lastTap.at < ms) {
      lastTap = { key: null, at: 0 };
      e.preventDefault();
      fn();
    } else {
      lastTap = { key: k, at: e.timeStamp };
    }
  });
}

// ===== 손가락 기기: 여러 장 고르기(☑ 선택) · 지우기 확인 =====
// 데스크톱은 ⌘/Ctrl·Shift 클릭으로 여러 장을 고르지만 휴대폰·아이패드에는 그 키가 없어서 숨기기·삭제·여러 장 함께 고치기를
// 한 장씩만 할 수 있었다. ☑ 선택을 누르면 탭 = 고르기/빼기(⌘ 클릭과 같은 길 — onRowClick), 두 번 탭해도 발표로 보내지 않는다.
// 고른 채로 편집·속성에서 요소를 고치면 v4.19 일괄 수정이 고른 장 모두에 적용한다(여러 장을 골라 두면 기본으로 켜진다).
// 숨기기·삭제는 예전 함수(toggleHidden·deleteSelected)를 그대로 부른다 — 여러 장을 보내는 방법은 거기서 정한다.
function isTouchUi() { return document.body.classList.contains("touch"); }
function setSelectMode(on) {
  selectMode = !!on;
  document.body.classList.toggle("select-mode", selectMode);
  // 들어갈 때: 지금 보고 있던 한 장은 고른 것으로 치지 않는다 — 모르는 사이 그 장까지 숨기거나 지우지 않게(이미 여러 장을 골라 뒀으면 그대로).
  if (selectMode && state.selectedSet.size === 1) state.selectedSet = new Set();
  // 나올 때: 하나도 안 골랐으면 보고 있던 한 장으로 돌아간다.
  if (!selectMode && !pickedIds().length && state.selected) state.selectedSet = new Set([state.selected]);
  render();
}
function pickedIds() {
  const exist = new Set(slides().map((s) => s.id));
  return [...state.selectedSet].filter((id) => exist.has(id));
}
function listHint() {
  if (!isTouchUi()) return "드래그로 이동 · ⌘/Ctrl·Shift 클릭으로 여러 개 선택해 함께 이동 · Page↑/↓로 슬라이드 이동 · 더블클릭(두 번 탭)하면 발표로";
  if (selectMode) return "탭해서 고르기·빼기 · 아래 단추로 숨기기·삭제 · 고른 채로 편집·속성에서 고치면 고른 장 모두에 적용됩니다";
  return "▲▼로 순서 이동 · ☑ 선택으로 여러 장 골라 숨기기·삭제·함께 고치기 · 두 번 탭하면 그 장을 발표";
}
const TILES_HINT_DESKTOP = "클릭·⌘/Ctrl·Shift로 선택 · 드래그로 순서 변경(여럿 함께) · 더블클릭하면 발표로 보냄";
function renderSelectBar() {
  for (const b of document.querySelectorAll(".select-toggle")) { b.classList.toggle("on", selectMode); b.innerHTML = `${ico("square-check")}<span>${selectMode ? "고르는 중" : "선택"}</span>`; }
  const th = $("tiles-hint");
  if (th) th.textContent = !isTouchUi() ? TILES_HINT_DESKTOP
    : selectMode ? "탭해서 고르기·빼기 · 아래 단추로 숨기기·삭제" : "탭으로 고르기 · ☑ 선택으로 여러 장 · 두 번 탭하면 발표로 · 순서 바꾸기는 리스트의 ▲▼";
  const bar = $("select-bar");
  if (!bar) return;
  bar.hidden = !selectMode || !state.service;
  if (bar.hidden) return;
  // 보이는 쪽(리스트의 순서 칸 / 타일) 아래에 붙인다 — 둘 다 스크롤 상자라 sticky로 아래에 붙어 있다.
  const host = state.mode === "tiles" ? $("tiles-view") : document.querySelector(".col.order");
  if (host && bar.parentElement !== host) host.appendChild(bar);
  const ids = pickedIds(), total = slides().length;
  const allHidden = ids.length > 0 && ids.every((id) => slideById(id)?.hidden);
  $("select-count").textContent = ids.length ? `${ids.length}장 고름` : "탭해서 고르세요";
  $("select-all").textContent = ids.length === total && total ? "모두 빼기" : "전체";
  $("select-hide").textContent = allHidden ? "다시 보이기" : "숨기기";
  $("select-hide").disabled = $("select-del").disabled = !ids.length;
}
function wireSelectMode() {
  for (const b of document.querySelectorAll(".select-toggle")) b.onclick = () => setSelectMode(!selectMode);
  $("select-done").onclick = () => setSelectMode(false);   // 고른 것은 남긴다 — 그대로 편집·속성에서 여러 장을 함께 고친다
  $("select-all").onclick = () => {
    const all = slides().map((s) => s.id);
    if (all.length && all.every((id) => state.selectedSet.has(id))) state.selectedSet = new Set();
    else { state.selectedSet = new Set(all); if (!state.selected) state.selected = all[0] || null; }
    render();
  };
  // 여러 장 동작은 #17의 id 목록 입구(setHidden · removeSlides) — 도구 한 번 · 화면 먼저.
  $("select-hide").onclick = () => {
    const ids = pickedIds();
    if (!ids.length) return;
    const hide = !ids.every((id) => slideById(id)?.hidden);
    setHidden(ids, hide);
    toast(hide ? `${ids.length}개 숨김(발표에서 건너뜀)` : `${ids.length}개 다시 보임`);
  };
  $("select-del").onclick = async () => {
    const ids = pickedIds();
    if (!ids.length) return;
    if (!(await (ids.length === 1 ? askRemove(ids[0]) : askRemoveMany(ids.length)))) return;
    state.anchor = null;
    const job = removeSlides(ids);
    setSelectMode(false);   // 지운 자리의 다음 장 하나만 고른 채로 끝낸다
    return job;
  };
}
// 순서·타일의 ✕ — 한 번 탭으로 바로 지워지던 것을 확인 후에만. 손가락 기기에선 ▲▼ 바로 옆이라 잘못 누르기 쉬웠다.
async function askRemove(id) {
  const i = slides().findIndex((s) => s.id === id);
  if (i < 0) return false;
  const label = String(slideLabel(slides()[i]) || "").slice(0, 40);
  return ui.confirm({
    title: `${i + 1}번 슬라이드${label ? ` “${label}”` : ""}을(를) 지울까요?`,
    message: "이 장 1개를 지웁니다. 지운 뒤에도 실행 취소(↶)로 되살릴 수 있습니다.",
    confirmText: "지우기", danger: true,
  });
}
// 여러 장 지우기 확인(☑ 선택 · Delete 키 · 🗑) — 같은 문장
function askRemoveMany(n) {
  return ui.confirm({
    title: `${n}개 슬라이드를 지울까요?`,
    message: `이 장 ${n}개를 지웁니다. 지운 뒤에도 실행 취소(↶)로 되살릴 수 있습니다.`,
    confirmText: `${n}장 지우기`, danger: true,
  });
}
async function confirmRemove(id) { return (await askRemove(id)) ? removeSlide(id) : undefined; }

function renderPreview() {
  const slide = selectedSlide();
  const prev = $("preview");
  if (!slide) { prev.replaceChildren(); delete prev.dataset.slideId; $("slide-pos").textContent = "—"; return; }
  renderSlideWithLayers(prev, slide, state.theme);
  prev.dataset.slideId = slide.id;   // 캔버스가 지금 그린 장(타일 보기에선 renderPreview를 안 불러 예전 장이 남는다 — followPreview가 본다)
  followPreview();   // 발표 중인 장이면 새로 그린 영상도 발표 화면 위치로
  renderEditLayer();
  const idx = slides().findIndex((s) => s.id === slide.id);
  const n = state.selectedSet.size;
  $("slide-pos").textContent = n > 1 ? `${n}개 선택됨${isTouchUi() ? "" : " · 드래그로 함께 이동"}` : `${idx + 1} / ${slides().length}`;
}

function navSlide(delta) {
  const idx = slides().findIndex((s) => s.id === state.selected);
  const next = slides()[idx + delta];
  if (!next) return;
  setSingleSelection(next.id);   // 이동하면 멀티셀렉은 풀고 그 슬라이드만 선택
  render();
  revealSlide(next.id);
}

// 순서 목록에서 해당 슬라이드 행이 보이도록 스크롤
function revealSlide(id) {
  document.querySelector(`.slide-row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
}

// ===== free-element canvas editing (Google-Slides-like) =====
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const els = () => selectedSlide()?.elements || [];

// ---- snapping to canvas edges/center (0, 0.5, 1) with visual guides ----
const SNAP_TARGETS = [0, 0.5, 1];
const SNAP_TOL = 0.012;
let activeGuides = { v: null, h: null }; // fractions where guide lines show

// Snap a moving box: try aligning its left/center/right (x-axis) and
// top/middle/bottom (y-axis) to targets. Returns adjusted {x,y} + records guides.
function snapMove(x, y, w, h) {
  activeGuides = { v: null, h: null };
  const axis = (start, size) => {
    let best = null;
    for (const [lineOffset, key] of [[0, "s"], [size / 2, "c"], [size, "e"]]) {
      for (const t of SNAP_TARGETS) {
        const d = Math.abs(start + lineOffset - t);
        if (d < SNAP_TOL && (!best || d < best.d)) best = { d, newStart: t - lineOffset, guide: t };
      }
    }
    return best;
  };
  const bx = axis(x, w), by = axis(y, h);
  if (bx) { x = bx.newStart; activeGuides.v = bx.guide; }
  if (by) { y = by.newStart; activeGuides.h = by.guide; }
  return { x, y };
}

// Snap a single dragged edge value to targets (for resize).
function snapEdge(v) {
  for (const t of SNAP_TARGETS) if (Math.abs(v - t) < SNAP_TOL) return t;
  return v;
}

function renderGuides() {
  const layer = $("preview")?.querySelector(":scope > .edit-layer");
  if (!layer) return;
  layer.querySelectorAll(".guide-v, .guide-h").forEach((n) => n.remove());
  if (activeGuides.v != null) { const g = elx("div", "guide-v"); g.style.left = activeGuides.v * 100 + "%"; layer.appendChild(g); }
  if (activeGuides.h != null) { const g = elx("div", "guide-h"); g.style.top = activeGuides.h * 100 + "%"; layer.appendChild(g); }
}
function clearGuides() { activeGuides = { v: null, h: null }; renderGuides(); }

// Interactive handle layer over #preview: select / move / resize elements.
function renderEditLayer() {
  const pv = $("preview");
  if (!pv) return;
  let layer = pv.querySelector(":scope > .edit-layer");
  if (state.mode !== "list" || !selectedSlide()) { layer?.remove(); return; }
  if (!layer) {
    layer = elx("div", "edit-layer");
    // 빈 곳에서 드래그 → 마퀴 멀티선택(클릭만 하면 선택 해제)
    layer.addEventListener("mousedown", (e) => { if (e.target === layer) startMarquee(e); });
    // 더블클릭 → '내용' 입력 포커스. selectEl이 매번 .eh 노드를 교체하므로 리스너는
    // (교체되지 않는) 레이어에 위임한다. 요소 인덱스는 capture 단계 mousedown으로 추적
    // (요소의 stopPropagation 이전에 실행). 트리거는 브라우저 네이티브 dblclick(정확한 임계값).
    layer._dblIndex = -1;
    layer.addEventListener("mousedown", (e) => {
      const eh = e.target.closest(".eh");
      layer._dblIndex = eh ? Number(eh.dataset.elIndex) : -1;
    }, true);
    // 텍스트·성경/찬송/교독 본문은 캔버스에서 바로 인라인 편집(전체/일부 글꼴·색), 그 외는 패널.
    let openedAt = 0;
    const openInline = (idx) => {
      if (idx < 0 || performance.now() - openedAt < 500) return;   // dblclick·터치 감지 중복 방지
      openedAt = performance.now();
      const t = els()[idx]?.type;
      if (["text", "bible", "hymn", "reading"].includes(t)) startInlineEdit(idx);
      else focusElementContent(idx);
    };
    layer.addEventListener("dblclick", (e) => { e.preventDefault(); openInline(layer._dblIndex); });
    // 아이패드: 네이티브 dblclick이 오지 않거나 늦는 경우가 있어 두 번 탭을 직접 감지한다.
    // 터치 포인터에서만 동작하므로 마우스(데스크톱) 경로는 그대로다.
    let lastTapAt = 0, lastTapIdx = -1;
    layer.addEventListener("pointerup", (e) => {
      if (e.pointerType !== "touch") return;
      const eh = e.target.closest(".eh");
      const idx = eh ? Number(eh.dataset.elIndex) : -1;
      if (idx >= 0 && idx === lastTapIdx && e.timeStamp - lastTapAt < 400) {
        lastTapAt = 0; lastTapIdx = -1;
        openInline(idx);
      } else { lastTapAt = e.timeStamp; lastTapIdx = idx; }
    });
    pv.appendChild(layer);
  }
  layer.replaceChildren();
  els().forEach((el, i) => {
    const h = elx("div", "eh" + (state.editElSet.has(i) ? " sel" : ""));
    h.dataset.elIndex = i;
    h.style.left = (el.x ?? 0.4) * 100 + "%";
    h.style.top = (el.y ?? 0.4) * 100 + "%";
    h.style.width = (el.w ?? 0.2) * 100 + "%";
    h.style.height = (el.h ?? 0.12) * 100 + "%";
    h.addEventListener("mousedown", (e) => startMove(e, i));
    // 리사이즈 핸들은 단일 선택일 때만(다중은 이동만)
    if (i === state.editEl && state.editElSet.size === 1) {
      for (const pos of ["nw", "ne", "sw", "se"]) {
        const k = elx("div", "handle " + pos);
        k.addEventListener("mousedown", (e) => startResize(e, i, pos));
        h.appendChild(k);
      }
    }
    layer.appendChild(h);
  });
}

// 캔버스 빈 곳에서 드래그해 사각형 안(겹치는) 요소들을 다중 선택.
function startMarquee(e) {
  if (e.button !== 0) return;
  const pv = $("preview");
  const layer = pv.querySelector(":scope > .edit-layer");
  const rect = pv.getBoundingClientRect();
  const x0 = clamp01((e.clientX - rect.left) / rect.width);
  const y0 = clamp01((e.clientY - rect.top) / rect.height);
  const box = elx("div", "marquee");
  layer.appendChild(box);
  let moved = false, x1 = x0, y1 = y0;
  const draw = () => {
    box.style.left = Math.min(x0, x1) * 100 + "%";
    box.style.top = Math.min(y0, y1) * 100 + "%";
    box.style.width = Math.abs(x1 - x0) * 100 + "%";
    box.style.height = Math.abs(y1 - y0) * 100 + "%";
  };
  draw();
  const mv = (ev) => {
    moved = true;
    x1 = clamp01((ev.clientX - rect.left) / rect.width);
    y1 = clamp01((ev.clientY - rect.top) / rect.height);
    draw();
  };
  const up = () => {
    document.removeEventListener("mousemove", mv);
    document.removeEventListener("mouseup", up);
    box.remove();
    if (!moved) { selectEl(null); return; }   // 클릭만 → 선택 해제
    const mx0 = Math.min(x0, x1), my0 = Math.min(y0, y1), mx1 = Math.max(x0, x1), my1 = Math.max(y0, y1);
    const hit = [];
    els().forEach((el, i) => {
      const ex0 = el.x ?? 0.4, ey0 = el.y ?? 0.4, ex1 = ex0 + (el.w ?? 0.2), ey1 = ey0 + (el.h ?? 0.12);
      if (ex0 < mx1 && ex1 > mx0 && ey0 < my1 && ey1 > my0) hit.push(i); // AABB 겹침
    });
    selectEls(hit);
  };
  document.addEventListener("mousemove", mv);
  document.addEventListener("mouseup", up);
}

// Lightweight repaint during drag (no background rebuild → no video reload).
function repaintEls() {
  const ov = $("preview")?.querySelector(":scope > .layer-elements");
  if (ov) renderElements(ov, els());
  followPreview();
  renderEditLayer();
}

function selectEl(i) {
  state.editEl = i;
  state.editElSet = i == null ? new Set() : new Set([i]);
  renderEditLayer();
  renderDesignPanel();
}

// 여러 요소를 한 번에 선택(마퀴). 첫 요소를 primary(디자인 패널)로.
function selectEls(indices) {
  state.editElSet = new Set(indices);
  state.editEl = indices.length ? indices[0] : null;
  renderEditLayer();
  renderDesignPanel();
}

// 요소를 선택하고 디자인 패널의 '내용' 입력으로 포커스를 옮긴다(더블클릭 시).
// 텍스트 요소면 '내용' textarea, 콘텐츠 요소는 첫 편집 입력에 포커스한다.
function focusElementContent(i) {
  selectEl(i);                                     // 선택 + 디자인 탭 + 패널 렌더
  const body = $("el-props");
  const input = body?.querySelector('[data-field="text"]') || body?.querySelector("textarea, input[type='text'], input:not([type])");
  if (input) {
    input.focus();
    if (input.setSelectionRange) input.setSelectionRange(input.value.length, input.value.length); // 커서 끝으로
  }
}

// 입력 중(텍스트 필드·contentEditable)인지 — 전역 단축키(Del/방향키/복사 등)가
// 편집을 가로채지 않도록 가드에 사용.
function isTypingTarget() {
  const a = document.activeElement;
  if (!a) return false;
  return a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable;
}

// 모달(추가·템플릿·사운드·성구·라이브러리)이 열려 있는지 — 전역 단축키 가드용.
function anyModalOpen() {
  return isDialogOpen() || !!document.querySelector(".modal-overlay:not([hidden])");
}

// ----- 인라인 편집용 플로팅 서식 바 (드래그로 글자 선택 → 색/굵기 적용) -----
// 색 도구가 캔버스 위에 떠서, 선택을 유지한 채 부분 색상을 적용한다(패널로 가면 선택이 풀림).
// 스와치=최근 쓴 색 6종(부족하면 기본색으로 채움). 버튼은 mousedown 기본동작을 막아
// 편집 포커스를 뺏지 않는다 → 색이 확실히 적용됨.
const FMT_DEFAULT_COLORS = ["#ffffff", "#ffd43b", "#ff6b6b", "#4dabf7", "#69db7c", "#000000"];
function fmtSwatchColors() {
  const out = [...recentColors()];                    // 최근 색 우선
  for (const c of FMT_DEFAULT_COLORS) { if (out.length >= 6) break; if (!out.includes(c.toLowerCase())) out.push(c); }
  return out.slice(0, 6);
}
let fmtBar = null, fmtNode = null, fmtRange = null;
function getFmtBar() {
  if (fmtBar && fmtBar.isConnected) return fmtBar;
  const bar = elx("div", "inline-fmt"); bar.hidden = true;
  bar.appendChild(elx("div", "fmt-swatches"));        // 최근 색(보여줄 때마다 채움)
  // 커스텀 색(네이티브 피커). 피커는 포커스를 가져가지만 저장된 선택을 복원해 적용한다(preventDefault 안 함=피커 열림).
  const custom = document.createElement("input");
  custom.type = "color"; custom.className = "fmt-color"; custom.value = "#ffcc00"; custom.title = "커스텀 색";
  custom.addEventListener("input", () => applyColor(custom.value));
  bar.appendChild(custom);
  const keepFocus = (b) => { b.onmousedown = (e) => e.preventDefault(); return b; };  // 편집 포커스 유지
  const mk = (label, title, fn) => { const b = keepFocus(elx("button", "fmt-btn", label)); b.title = title; b.onclick = () => applyFmt(fn); return b; };
  bar.append(mk("B", "굵게", () => document.execCommand("bold")));
  // 글꼴 선택(선택 영역에 적용). 첫 옵션은 안내용.
  const fontSel = document.createElement("select"); fontSel.className = "fmt-font"; fontSel.title = "선택 글자 글꼴";
  const ph = document.createElement("option"); ph.value = ""; ph.textContent = "글꼴"; fontSel.appendChild(ph);
  fillFontSelect(fontSel, "");
  fontSel.querySelectorAll("option").forEach((o) => { if (o.value === "" && o.textContent !== "글꼴") o.remove(); }); // "테마 기본" 중복 제거
  fontSel.addEventListener("change", () => { if (fontSel.value) applyFmt(() => document.execCommand("fontName", false, fontSel.value)); fontSel.value = ""; });
  bar.append(fontSel, mk("✕", "서식 지움", () => document.execCommand("removeFormat")));
  document.body.appendChild(bar);
  fmtBar = bar; return bar;
}
// 최근 색 스와치를 다시 그린다(바를 띄울 때마다). 최근에 쓴 색이 앞으로 온다.
function renderFmtSwatches() {
  const sws = fmtBar?.querySelector(".fmt-swatches");
  if (!sws) return;
  sws.replaceChildren();
  for (const c of fmtSwatchColors()) {
    const sw = elx("button", "fmt-sw"); sw.style.background = c; sw.title = c;
    sw.onmousedown = (e) => e.preventDefault();       // 포커스 유지(색 확실히 적용)
    sw.onclick = () => applyColor(c);
    sws.appendChild(sw);
  }
}
function applyColor(hex) {
  applyFmt(() => document.execCommand("foreColor", false, hex));
  pushRecentColor(hex);                                // 방금 쓴 색을 최근 목록 맨 앞으로
}
function hideFmtBar() { if (fmtBar) fmtBar.hidden = true; }
function fmtBarHasFocus() { return !!(fmtBar && fmtBar.contains(document.activeElement)); }
// 저장해둔 선택영역을 복원한 뒤 서식 적용 → el에 라이브 저장(커밋은 blur).
function applyFmt(fn) {
  if (fmtNode == null || state.inlineEdit == null) return;
  fmtNode.focus();
  if (fmtRange) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(fmtRange); }
  fn();
  const s2 = window.getSelection();
  if (s2.rangeCount && !s2.getRangeAt(0).collapsed) fmtRange = s2.getRangeAt(0).cloneRange();  // 적용 후 갱신
  const el = els()[state.inlineEdit];
  if (el) { el.html = fmtNode.innerHTML; el.text = fmtNode.innerText; }
}
// 편집 대상 = 렌더된 텍스트의 내부 블록(.el-text-inner).
function inlineNode(i) {
  const box = $("preview")?.querySelectorAll(":scope > .layer-elements > .el")[i];
  return box ? (box.querySelector(".el-text-inner") || box) : null;
}
// 인라인 편집 중, 노드 안에서 드래그 선택하면 서식 바를 선택 위에 띄운다.
// IME(한글) 조합 중인지 — 조합 글자는 선택 상태로 잡히는 경우가 있어(특히 iOS),
// 그대로 두면 글자마다 서식 바가 떴다 사라지며 조합을 방해한다.
let imeComposing = false;
document.addEventListener("compositionstart", () => { imeComposing = true; }, true);
document.addEventListener("compositionend", () => { imeComposing = false; }, true);

document.addEventListener("selectionchange", () => {
  if (state.inlineEdit == null) { hideFmtBar(); return; }
  if (imeComposing) return;                           // 조합 중엔 건드리지 않는다
  if (fmtBarHasFocus()) return;                       // 바(커스텀 색 피커) 조작 중엔 유지
  const node = inlineNode(state.inlineEdit);
  const sel = window.getSelection();
  if (!node || !sel.rangeCount) { hideFmtBar(); return; }
  const range = sel.getRangeAt(0);
  if (range.collapsed || !node.contains(range.commonAncestorContainer)) { hideFmtBar(); return; }
  fmtNode = node; fmtRange = range.cloneRange();
  const bar = getFmtBar();
  renderFmtSwatches();                                 // 최근 색으로 갱신
  const r = range.getBoundingClientRect();
  bar.hidden = false;
  bar.style.left = (r.left + r.width / 2) + "px";
  bar.style.top = (r.top - 8) + "px";
});

// 캔버스에서 텍스트 요소를 바로 인라인 편집(더블클릭·텍스트 추가 시). 렌더된 노드를
// contentEditable로 만들어 그 자리에서 입력 → blur/Esc에 저장. 편집 중엔 edit-layer를
// 통과시켜(pointer-events:none) 커서·선택이 노드에 닿게 한다.
const INLINE_TYPES = new Set(["text", "bible", "hymn", "reading"]);
function startInlineEdit(i, opts = {}) {
  const el = els()[i];
  if (!el || !INLINE_TYPES.has(el.type)) { focusElementContent(i); return; }
  selectEl(i);                                       // 선택 + 디자인 탭 + 패널
  state.inlineEdit = i;
  const pv = $("preview");
  const layer = pv.querySelector(":scope > .edit-layer");
  if (layer) layer.style.pointerEvents = "none";     // 렌더 노드가 클릭/커서를 받도록
  const box = pv.querySelectorAll(":scope > .layer-elements > .el")[i];
  const node = box ? (box.querySelector(".el-text-inner") || box) : null;
  if (!node) { state.inlineEdit = null; if (layer) layer.style.pointerEvents = ""; return; }
  box.classList.add("inline-editing");
  node.contentEditable = "true";
  node.spellcheck = false;
  // 텍스트: el.html/el.text로 편집 원본을 채운다. 콘텐츠(성경/찬송/교독): 이미 렌더된
  // 본문(구조 또는 el.html)을 그대로 편집 대상으로 삼는다(내용을 지우지 않음).
  if (el.type === "text") { if (el.html) node.innerHTML = el.html; else node.textContent = el.text ?? ""; }
  node.focus();
  const sel = window.getSelection(), range = document.createRange();
  range.selectNodeContents(node);
  if (!opts.selectAll) range.collapse(false);        // 기본: 커서 끝 / 새 요소: 전체 선택
  sel.removeAllRanges(); sel.addRange(range);
  let dirty = false;
  // 라이브(리페인트 X: 포커스 유지). innerText는 레이아웃을 강제하므로 타이핑 중엔 읽지 않고
  // 마무리(finish)에서 한 번만 읽는다 — 빠르게 칠 때 글자가 밀리지 않게.
  const onInput = () => { dirty = true; el.html = node.innerHTML; };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); node.blur(); return; }
    e.stopPropagation();                             // 전역 단축키로 새지 않게(Del 등)
  };
  const finish = (ev) => {
    // 서식 바(커스텀 색 피커 등)로 포커스가 옮겨간 blur면 편집을 끝내지 않는다.
    if (ev && fmtBar && (fmtBar.contains(ev.relatedTarget) || fmtBarHasFocus())) return;
    node.removeEventListener("input", onInput);
    node.removeEventListener("keydown", onKey);
    node.removeEventListener("blur", finish);
    node.contentEditable = "false";
    box.classList.remove("inline-editing");
    state.inlineEdit = null;
    hideFmtBar(); fmtNode = null;                     // 플로팅 서식 바 닫기
    if (layer) layer.style.pointerEvents = "";       // edit-layer는 refresh에도 재사용되므로 꼭 복구
    // 콘텐츠 요소는 실제로 편집했을 때만 el.html 저장(무편집 시 구조 렌더 유지).
    if (el.type === "text" || dirty) { el.html = node.innerHTML; el.text = node.innerText; }
    commitEls();                                     // 저장 + refresh(정식 렌더로 복귀)
  };
  node.addEventListener("input", onInput);
  node.addEventListener("keydown", onKey);
  node.addEventListener("blur", finish);
}

function startMove(e, i) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  // 선택 밖의 요소를 누르면 단일 선택으로, 이미 선택된 그룹이면 그룹을 함께 이동.
  if (!state.editElSet.has(i)) selectEl(i);
  const rect = $("preview").getBoundingClientRect();
  const group = [...state.editElSet];
  const single = group.length <= 1;
  const orig = group.map((gi) => ({ i: gi, x: els()[gi].x ?? 0.4, y: els()[gi].y ?? 0.4 }));
  const sx = e.clientX, sy = e.clientY;
  let moved = false;
  const mv = (ev) => {
    moved = true;
    const dx = (ev.clientX - sx) / rect.width, dy = (ev.clientY - sy) / rect.height;
    if (single) {
      const el = els()[i];
      let x = clamp01((orig[0]?.x ?? 0.4) + dx), y = clamp01((orig[0]?.y ?? 0.4) + dy);
      ({ x, y } = snapMove(x, y, el.w ?? 0.2, el.h ?? 0.12)); // snap only single
      el.x = x; el.y = y;
    } else {
      for (const o of orig) { const el = els()[o.i]; el.x = clamp01(o.x + dx); el.y = clamp01(o.y + dy); }
    }
    repaintEls(); renderGuides();
  };
  // 움직였을 때만 저장. 단순 클릭/더블클릭에서 commit→비동기 refresh가
  // 디자인 패널을 다시 그려 '내용' 입력 포커스를 뺏는 것을 막는다.
  const up = () => { draggingEls--; document.removeEventListener("mousemove", mv); document.removeEventListener("mouseup", up); clearGuides(); if (moved) commitEls(["x", "y", "w", "h"]); };
  draggingEls++;   // 끄는 동안엔 남의 변경 반영을 미룬다(작업이 날아가지 않게)
  document.addEventListener("mousemove", mv);
  document.addEventListener("mouseup", up);
}

function startResize(e, i, pos) {
  e.preventDefault(); e.stopPropagation();
  const rect = $("preview").getBoundingClientRect();
  const el = els()[i];
  const sx = e.clientX, sy = e.clientY;
  const o = { x: el.x ?? 0.4, y: el.y ?? 0.4, w: el.w ?? 0.2, h: el.h ?? 0.12 };
  const mv = (ev) => {
    const dx = (ev.clientX - sx) / rect.width, dy = (ev.clientY - sy) / rect.height;
    activeGuides = { v: null, h: null };
    if (pos.includes("e")) { const r = snapEdge(o.x + o.w + dx); el.w = Math.max(0.03, r - o.x); if (r !== o.x + o.w + dx) activeGuides.v = r; }
    if (pos.includes("s")) { const b = snapEdge(o.y + o.h + dy); el.h = Math.max(0.03, b - o.y); if (b !== o.y + o.h + dy) activeGuides.h = b; }
    if (pos.includes("w")) { const l = snapEdge(o.x + dx); el.x = l; el.w = Math.max(0.03, o.x + o.w - l); if (l !== o.x + dx) activeGuides.v = l; }
    if (pos.includes("n")) { const t = snapEdge(o.y + dy); el.y = t; el.h = Math.max(0.03, o.y + o.h - t); if (t !== o.y + dy) activeGuides.h = t; }
    repaintEls(); renderGuides();
  };
  const up = () => { draggingEls--; document.removeEventListener("mousemove", mv); document.removeEventListener("mouseup", up); clearGuides(); commitEls(["x", "y", "w", "h"]); };
  draggingEls++;
  document.addEventListener("mousemove", mv);
  document.addEventListener("mouseup", up);
}

// fields = 이번에 바뀐 필드 이름들. 일괄 편집이 켜져 있으면 **그 필드만** 다른 장의
// 같은 요소에 전파한다. 요소를 통째로 복사하면 안 된다 — 가사처럼 장마다 내용이 다른
// 요소까지 같은 글로 덮어써 버린다.
//
// 저장은 **한 줄로 세운다**(writeChain — 모든 내 쓰기가 같은 줄). 끌기·입력이 빨라 저장 요청이 겹치면 두 번째가 첫 번째와 같은
// base_rev를 들고 가서 자기 자신과 충돌한다. 줄을 세우면 두 번째는 첫 번째가 받은 새 rev를 쓴다.
// base_rev = 이 슬라이드 객체가 마지막으로 서버와 맞았던 버전 → 그 사이 남이 고쳤으면 CONFLICT.
//
// 예배 전체를 다시 읽지 않는다 — 화면은 이미 바뀌어 있고(repaintEls), 여러 장에 함께 적용할 것도 서버와 같은 함수
// (patchElements)로 내 사본에 먼저 적용해 그린 뒤 보낸다. 결과의 rev만 맞춘다(settleWrite).
function commitEls(fields = null) {
  if (state.editingTemplate) { repaintEls(); return Promise.resolve(); } // draft: local only
  const slide = selectedSlide();
  if (!slide) return Promise.resolve();
  const prop = fields?.length ? planPropagation(fields) : null;   // 지금 고른 요소·값 기준(줄을 기다리는 동안 바뀌지 않게)
  const job = sendWrite("저장", async () => {
    if (!slideById(slide.id)) return;   // 기다리는 사이 지워졌다
    const sent = snapshotSlides([slide.id, ...(prop?.hit || [])]);
    const r = await callTool("set_slide_elements", { slide_id: slide.id, elements: slide.elements || [], base_rev: slide.rev });
    const revs = r?.rev != null ? { [slide.id]: r.rev } : {};
    if (prop?.hit.length) {
      try {
        const p = await callTool("update_elements", { slide_ids: prop.hit, key: prop.key, patch: prop.patch });
        Object.assign(revs, p.revs || {});
        if (p.changed) toast(`${p.changed}장에 함께 적용 · ${keyLabel(prop.key)}`);
      } catch (e) {
        if (e.code === "CONFLICT") throw e;
        toast("일괄 적용 실패: " + e.message);
        await settleWrite(revs, sent);
        await reloadLatest();   // 먼저 그려 둔 다른 장을 서버 내용으로 되돌린다
        return;
      }
    }
    await settleWrite(revs, sent);
  });
  render();   // 요청을 먼저 보내고 그린다(queueWrite)
  return job;
}

// 지금 고른 요소의 짝짓기 키 (없으면 null)
function currentElKey() {
  const slide = selectedSlide();
  if (!slide || state.editEl == null) return null;
  return matchKeys(slide.elements || [])[state.editEl] ?? null;
}

// 지금 고른 슬라이드들의 서명. 선택이 바뀌면 값이 달라진다 → 아래에서 "사용자가 고른 범위"를
// 언제 버려야 하는지 판단하는 데 쓴다.
function selectionSig() { return [...state.selectedSet].sort().join(","); }

// 실제로 적용될 범위.
// **기본은 선택을 따른다** — 여러 장을 골라 뒀으면 "선택한 장만", 아니면 "이 예배 전체".
// 여러 장 고르는 행위 자체가 "이 장들에 하겠다"는 뜻이므로 그게 기본이어야 한다.
// 사용자가 드롭다운으로 직접 고른 값은 **그 선택 상태에서만** 유지한다(scopeFor) —
// 선택이 바뀌면 다시 기본으로 돌아간다. 안 그러면 예전 선택에 맞춰 고른 범위가
// 새 선택에 눌러앉아 엉뚱한 장을 건드린다.
function batchScope() {
  if (state.batchEl.scope && state.batchEl.scopeFor === selectionSig()) return state.batchEl.scope;
  return state.selectedSet.size > 1 ? "selected" : "service";
}
function setBatchScope(v) {
  state.batchEl.scope = v;
  state.batchEl.scopeFor = selectionSig();
}

// 켜져 있는가. **여러 장을 골라 뒀으면 기본으로 켜진다** — 배경(set_slide_background)이 이미
// 멀티셀렉만으로 전체에 적용되는데 요소만 체크박스를 요구하면 일관성이 없고, 사용자는
// "골라 놨으니 당연히 이 장들에 적용되겠지"로 읽는다(실제로 그렇게 기대했다).
// 한 장만 선택했을 때는 끈다 — 그 상태의 범위는 "예배 전체"라, 켜져 있으면 한 장을
// 만졌는데 44장이 조용히 바뀐다.
// 사용자가 직접 끄거나 켠 값은 그 선택 상태에서만 유지한다(scope와 같은 규칙).
function batchOn() {
  if (state.batchEl.onFor === selectionSig()) return state.batchEl.on;
  return state.selectedSet.size > 1;
}
function setBatchOn(v) {
  state.batchEl.on = v;
  state.batchEl.onFor = selectionSig();
}

// 범위 안의 슬라이드들. 범위는 **엄격히** 지킨다 — "선택한 장만"인데 선택이 1장으로
// 줄었다면 대상 0장(아무 일도 안 일어남)이 맞다. 조용히 "예배 전체"로 되돌리면
// 의도와 정반대로 번진다.
function batchPool(scope = batchScope()) {
  return scope === "selected"
    ? slides().filter((s) => state.selectedSet.has(s.id))
    : slides();
}

// 일괄 편집 대상 슬라이드 id들 — 현재 장은 이미 저장했으므로 뺀다.
function batchTargetIds() {
  const cur = selectedSlide()?.id;
  return batchPool().map((s) => s.id).filter((id) => id !== cur);
}

// 이 키를 가진 장이 몇 장인지(현재 장 포함) — 패널에 "N장에 있음"으로 보여준다.
function keyCount(key, scope = batchScope()) {
  return batchPool(scope).filter((s) => matchKeys(s.elements || []).includes(key)).length;
}

// 일괄 편집: 바뀐 필드만 다른 장의 같은 요소에 — 서버(update_elements)와 같은 함수로 내 사본에 먼저 적용한다.
// → { key, patch, hit: 실제로 짝이 있어 바뀐 장 } | null. 짝 없는 장은 보내지도 않는다.
function planPropagation(fields) {
  if (!batchOn() || state.editingTemplate) return null;
  const key = currentElKey();
  const el = els()[state.editEl];
  if (!key || !el) return null;
  const ids = batchTargetIds();
  if (!ids.length) return null;
  const patch = {};
  for (const f of fields) patch[f] = el[f] === undefined ? null : structuredClone(el[f]);
  const hit = [];
  for (const id of ids) {
    const s = slideById(id);
    if (!s) continue;
    const { elements, hits } = patchElements(s.elements || [], key, patch);
    if (hits) { s.elements = elements; hit.push(id); }
  }
  return { key, patch, hit };
}

const ADD_DEFAULTS = {
  text: () => ({ type: "text", x: 0.34, y: 0.42, w: 0.32, h: 0.12, text: "텍스트", size: 4, color: "#ffffff", align: "center", weight: 600 }),
  rect: () => ({ type: "shape", shape: "rect", x: 0.4, y: 0.4, w: 0.2, h: 0.16, fill: "#7aa2f7", stroke: "#ffffff", stroke_width: 0, radius: 6 }),
  ellipse: () => ({ type: "shape", shape: "ellipse", x: 0.4, y: 0.4, w: 0.18, h: 0.18, fill: "#7aa2f7", stroke: "#ffffff", stroke_width: 0 }),
  line: () => ({ type: "shape", shape: "line", x: 0.3, y: 0.5, w: 0.4, h: 0.02, stroke: "#ffffff", stroke_width: 3 }),
  // content elements: added empty → user fills params in the design panel + 다시 가져오기
  bible: () => ({ type: "bible", x: 0.1, y: 0.25, w: 0.8, h: 0.5, size: 3.2, align: "center", weight: 600, line_height: 1.5, show_numbers: "auto", params: {}, content: null }),
  hymn: () => ({ type: "hymn", x: 0.1, y: 0.25, w: 0.8, h: 0.5, size: 3.2, align: "center", weight: 600, params: {}, content: null }),
  reading: () => ({ type: "reading", x: 0.08, y: 0.2, w: 0.84, h: 0.6, size: 2.9, align: "center", weight: 600, params: {}, content: null }),
  image: () => ({ type: "image", x: 0.35, y: 0.32, w: 0.3, h: 0.3, fit: "contain" }),
  // 영상 요소: 로컬 업로드/URL. muted:false = 발표에서 소리 재생.
  video: () => ({ type: "video", x: 0.25, y: 0.2, w: 0.5, h: 0.5, url: "", fit: "contain", loop: true, muted: false }),
};

async function addElement(kind, extra) {
  const slide = selectedSlide();
  if (!slide) { msg("add-msg", "슬라이드를 먼저 선택하세요.", true); return; }
  const el = { ...ADD_DEFAULTS[kind](), ...extra };
  slide.elements = [...(slide.elements || []), el];
  state.editEl = slide.elements.length - 1;
  await commitEls();
  selectEl(state.editEl);
  if (kind === "text") startInlineEdit(state.editEl, { selectAll: true }); // 추가하자마자 캔버스에서 입력
}

function deleteEl(i) {
  const slide = selectedSlide();
  if (!slide || i == null) return;
  slide.elements = (slide.elements || []).filter((_, j) => j !== i);
  state.editEl = null;
  state.editElSet = new Set();
  pbReleaseExcept([], "video");   // 지운 영상의 미리보기가 숨은 채 계속 나지 않게
  commitEls();
}

// 선택된 요소들(단일·다중)을 한 번에 삭제.
function deleteSelectedEls() {
  const slide = selectedSlide();
  if (!slide || !state.editElSet.size) return;
  const rm = state.editElSet;
  slide.elements = (slide.elements || []).filter((_, j) => !rm.has(j));
  state.editEl = null;
  state.editElSet = new Set();
  pbReleaseExcept([], "video");   // 지운 영상의 미리보기가 숨은 채 계속 나지 않게
  commitEls();
}

function moveElZ(i, toFront) {
  const slide = selectedSlide();
  const arr = slide?.elements;
  if (!arr || i == null) return;
  const [el] = arr.splice(i, 1);
  if (toFront) { arr.push(el); state.editEl = arr.length - 1; }
  else { arr.unshift(el); state.editEl = 0; }
  commitEls();
}

// ----- 디자인 패널 (선택한 요소 속성) -----
const CONTENT_PARAMS = {
  bible: [["책(이름/약칭)", "book", "text"], ["장", "chapter", "int"], ["시작 절", "verse_start", "int"], ["끝 절", "verse_end", "int"]],
  hymn: [["찬송가 번호", "number", "int"]],   // 절/후렴은 hymnVerseField 선택으로
  reading: [["교독문 번호", "number", "int"]],
};
// 표시 항목 — 콘텐츠 요소가 어느 부분을 보여줄지 (분리 배치용)
const FIELD_OPTIONS = {
  bible: [["all", "전체"], ["ref", "구절(요 3:16)"], ["text", "본문만"]],
  hymn: [["all", "전체"], ["title", "제목/장"], ["label", "절"], ["lyrics", "가사만"]],
  reading: [["all", "전체(인도자+회중)"], ["title", "제목"], ["body", "본문(인도자+회중)"], ["leader", "인도자만"], ["congregation", "회중만"], ["unison", "다같이만"]],
};
// 형식(format): 단일 줄 필드의 표시 문자열 (기본값 + 사용 가능 토큰)
const FMT_DEFAULT = {
  hymn: { title: "{number}장 {title}", label: "{label}" },
  bible: { ref: "{ref}" },
  reading: { title: "{number}번 {title}" },
};
const FMT_TOKENS = {
  hymn: { title: "{number}, {title}", label: "{label}" },
  bible: { ref: "{ref}" },
  reading: { title: "{number}, {title}" },
};

// ---- 색 팔레트: 이 예배에 쓰인 색 + 최근 쓴 색(localStorage) ----
const isHex = (c) => typeof c === "string" && /^#[0-9a-fA-F]{3,8}$/.test(c);
function serviceColors() {
  const set = new Set();
  const add = (c) => { if (isHex(c)) set.add(c.toLowerCase()); };
  for (const s of slides()) {
    if (s.background?.type === "color") add(s.background.value);
    if (s.background?.type === "gradient") { add(s.background.from); add(s.background.to); }
    for (const e of s.elements || []) { add(e.color); add(e.fill); add(e.stroke); }
  }
  return [...set];
}
function recentColors() { try { return JSON.parse(localStorage.getItem("lyra.recentColors") || "[]"); } catch { return []; } }
function pushRecentColor(hex) {
  if (!isHex(hex)) return;
  hex = hex.toLowerCase();
  const list = [hex, ...recentColors().filter((c) => c !== hex)].slice(0, 12);
  localStorage.setItem("lyra.recentColors", JSON.stringify(list));
}
// 스와치 묶음(최근 → 이 예배). onPick(hex) 호출. 없으면 null.
function colorSwatches(current, onPick) {
  const wrap = elx("div", "swatches");
  const seen = new Set();
  const addSw = (hex, group) => {
    if (!isHex(hex) || seen.has(hex.toLowerCase())) return;
    seen.add(hex.toLowerCase());
    const b = document.createElement("button");
    b.type = "button"; b.className = "swatch" + (hex.toLowerCase() === (current || "").toLowerCase() ? " cur" : "");
    b.style.background = hex; b.title = `${group}: ${hex}`;
    b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onPick(hex); };
    wrap.appendChild(b);
  };
  recentColors().forEach((c) => addSw(c, "최근"));
  serviceColors().forEach((c) => addSw(c, "이 예배"));
  return wrap.children.length ? wrap : null;
}

// 찬송가 제목·가사로 검색 → 결과 클릭 시 onPick(number, title). 번호를 몰라도 찾도록.
function hymnSearchField(placeholder, onPick) {
  const wrap = elx("div", "hymn-search");
  const input = document.createElement("input");
  input.type = "search"; input.placeholder = placeholder || "찬송가 제목·가사로 검색 (예: 만복, 주 예수)";
  const results = elx("div", "hymn-search-results"); results.hidden = true;
  let timer = null;
  const doSearch = async () => {
    const q = input.value.trim();
    if (!q) { results.hidden = true; results.replaceChildren(); return; }
    try {
      const { results: hits } = await callTool("search_hymn", { query: q, limit: 12 });
      results.replaceChildren();
      if (!hits.length) { results.append(elx("div", "hymn-hit-empty", "결과 없음")); results.hidden = false; return; }
      for (const h of hits) {
        const row = elx("button", "hymn-hit"); row.type = "button";
        row.append(elx("span", "hh-no", `${h.number}장`), elx("span", "hh-title", h.title));
        row.onmousedown = (e) => e.preventDefault();   // 클릭해도 입력 포커스 유지
        row.onclick = () => { results.hidden = true; onPick(h.number, h.title); };
        results.appendChild(row);
      }
      results.hidden = false;
    } catch (e) { results.replaceChildren(elx("div", "hymn-hit-empty", e.message)); results.hidden = false; }
  };
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(doSearch, 200); });
  input.addEventListener("focus", () => { if (results.children.length) results.hidden = false; });
  input.addEventListener("blur", () => setTimeout(() => { results.hidden = true; }, 150));
  wrap.append(input, results);
  return wrap;
}

// 이 찬송 요소가 가리키는 절 (0=후렴, null=미지정). 예전에 만든 슬라이드는 params에
// verse_no가 없으므로 이미 가져온 라벨("후렴"/"2절")에서 추정한다.
function hymnVerseNo(el) {
  const v = el.params?.verse_no;
  if (v != null) return v;
  const label = el.content?.label || "";
  if (label.includes("후렴")) return 0;
  const m = /^(\d+)\s*절/.exec(label);
  return m ? Number(m[1]) : null;
}

// 찬송가 요소의 "절 / 후렴" 선택 (params.verse_no, 0=후렴). 번호를 알면 실제 절 목록으로
// 채우고, 후렴이 있는 찬송이면 "후렴"을 옵션으로 넣는다(후렴만 있는 슬라이드를 만들 수 있게).
function hymnVerseField(el, target) {
  const wrap = elx("label", null, "절 / 후렴");
  const sel = document.createElement("select");
  const cur = hymnVerseNo(el);
  const fill = (opts) => {
    sel.replaceChildren();
    for (const [v, t] of opts) { const o = document.createElement("option"); o.value = String(v); o.textContent = t; sel.appendChild(o); }
    sel.value = cur == null ? "" : String(cur);
    if (sel.selectedIndex < 0) sel.value = "";
  };
  // 목록을 가져오기 전에도 현재 값은 보이게 (깜박임 방지)
  fill([["", "1절 (기본)"], ...(cur != null ? [[cur, cur === 0 ? "후렴" : `${cur}절`]] : [])]);
  sel.onchange = () => {
    const params = { ...(el.params || {}) };
    if (sel.value === "") delete params.verse_no; else params.verse_no = Number(sel.value);
    el.params = params;
    fetchContentElement(state.editEl);
  };
  wrap.appendChild(sel); target.appendChild(wrap);
  const number = el.params?.number;
  if (!number) return;
  callTool("get_hymn", { number }).then((h) => {
    if (!sel.isConnected) return;
    const opts = [["", "1절 (기본)"], ...(h.verses || []).map((v) => [v.verse_no, v.label || `${v.verse_no}절`])];
    if (h.refrain?.length) opts.push([0, "후렴"]);
    fill(opts);
  }).catch(() => {});
}

// ---- 디자인 패널 접이식 그룹 (열림/닫힘은 localStorage에 기억) ----
// 패널은 편집할 때마다 다시 그려지므로, 열림 상태를 저장해 두지 않으면 매번 초기화된다.
function groupOpenMap() {
  try { return JSON.parse(localStorage.getItem("lyra.panelGroups") || "{}"); } catch { return {}; }
}
function isGroupOpen(key, def) { const m = groupOpenMap(); return typeof m[key] === "boolean" ? m[key] : def; }
function setGroupOpen(key, open) {
  const m = groupOpenMap(); m[key] = open;
  localStorage.setItem("lyra.panelGroups", JSON.stringify(m));
}
// 정적 HTML의 <details class="pgroup" data-gkey="…">도 같은 방식으로 기억.
function wireStaticGroups() {
  for (const d of document.querySelectorAll("details.pgroup[data-gkey]")) {
    d.open = isGroupOpen(d.dataset.gkey, d.open);
    d.addEventListener("toggle", () => setGroupOpen(d.dataset.gkey, d.open));
  }
}

// "여러 장에 함께" — 고른 요소와 같은 역할의 요소가 다른 장에도 있을 때 뜬다.
// 켜면 이후의 이동·크기·색·글꼴 변경이 그 장들에 함께 간다.
// **글자(text)는 자동 전파에서 뺀다** — 가사 상자를 옮기려고 켜 둔 채 가사를 고치면
// 12장이 전부 같은 가사가 된다. 글자는 아래 별도 버튼으로만, 확인을 받고 보낸다.
function renderBatchEl(body) {
  if (state.editingTemplate) return;
  const key = currentElKey();
  if (!key) return;
  // 보일지 말지는 **예배 전체 기준**으로 정한다. 범위 기준으로 정하면 "선택한 장만"으로
  // 둔 채 한 장만 클릭했을 때 패널이 통째로 사라져, 왜 안 번지는지 알 수 없게 된다.
  if (keyCount(key, "service") <= 1) return;   // 이 장에만 있는 요소 → 보여줄 이유가 없다
  const n = keyCount(key);                      // 지금 범위에서 실제 대상 장수

  const on = batchOn();
  const box = elx("div", "batch-el" + (on ? " on" : ""));
  box.append(elx("div", "batch-title", `🔗 ${keyLabel(key)} · ${n}장에 있음`));

  const toggle = elx("label", "batch-toggle");
  const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = on;
  cb.onchange = () => { setBatchOn(cb.checked); renderDesignPanel(); };
  toggle.append(cb, elx("span", null, "바꾸는 값을 이 장들에 함께 적용"));
  box.appendChild(toggle);

  // 대상 범위 — 선택이 1장으로 줄어도 **계속 보여준다**. 감추면 "선택한 장만"인 채로
  // 왜 아무 일도 안 일어나는지 알 수 없다(그렇다고 전체로 되돌리는 건 더 위험하다).
  const sel = document.createElement("select");
  for (const [v, t] of [["service", `이 예배 전체 (${keyCount(key, "service")}장)`],
    ["selected", `선택한 장만 (${keyCount(key, "selected")}장)`]]) {
    const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o);
  }
  sel.value = batchScope();
  sel.onchange = () => { setBatchScope(sel.value); renderDesignPanel(); };
  const wrap = elx("label", "batch-scope", "대상"); wrap.appendChild(sel);
  box.appendChild(wrap);

  const row = elx("div", "batch-acts");
  const el = els()[state.editEl];
  // 글자 맞추기: 캡션("다 같 이")처럼 여러 장에 같은 문구를 쓸 때. 가사에는 쓰면 안 되므로 확인을 받는다.
  if (el?.type === "text" && (el.text ?? "").trim()) {
    const b = elx("button", "mini", "글자도 똑같이");
    b.title = "이 요소의 글자를 나머지 장에도 그대로 넣는다 (가사처럼 장마다 달라야 하는 글에는 쓰지 마세요)";
    b.onclick = async () => {
      const ids = batchTargetIds();
      const preview = (el.text || "").slice(0, 20);
      // 세는 단위는 **이 요소가 실제로 있는 장**(n)이어야 한다. 대상 id 수(= 나머지 전부)를
      // 쓰면 "85장을 바꿉니다"라고 겁을 주고 실제로는 24장만 바뀐다(실측으로 걸림).
      if (!(await ui.confirm({
        title: `${n}장의 글자를 모두 바꿀까요?`,
        message: `이 요소가 있는 ${n}장의 "${keyLabel(key)}" 글자를 모두\n“${preview}”\n로 바꿉니다. 장마다 다르던 글은 사라집니다(실행 취소로 되돌릴 수 있습니다).`,
        confirmText: `${n}장 바꾸기`, danger: true,
      }))) return;
      const patch = { text: el.text, html: el.html ?? null };
      const hit = ids.filter((id) => { const s = slideById(id); const r = s && patchElements(s.elements || [], key, patch); if (r?.hits) s.elements = r.elements; return !!r?.hits; });
      sendWrite("글자 맞추기", async () => {
        const sent = snapshotSlides(hit);
        const r = hit.length ? await callTool("update_elements", { slide_ids: hit, key, patch }) : { changed: 0, revs: {} };
        await settleWrite(r.revs, sent);
        toast(`${r.changed}장의 글자를 맞췄습니다`);
      });
      render();
    };
    row.appendChild(b);
  }
  const del = elx("button", "mini danger", `${n}장에서 삭제`);
  del.title = "이 요소를 같은 역할끼리 찾아 한 번에 지운다";
  del.onclick = async () => {
    if (!(await ui.confirm({
      title: `"${keyLabel(key)}" 요소를 ${n}장에서 지울까요?`,
      message: `같은 역할의 요소를 ${n}장에서 한 번에 지웁니다. 실행 취소(↶)로 되살릴 수 있습니다.`,
      confirmText: `${n}장에서 지우기`, danger: true,
    }))) return;
    const ids = [...batchTargetIds(), selectedSlide().id];
    // 서버(remove_elements)와 같은 규칙으로 먼저 지워 그린다 — 짝짓기 키가 같은 요소.
    const hit = ids.filter((id) => {
      const s = slideById(id);
      if (!s) return false;
      const keys = matchKeys(s.elements || []);
      const next = (s.elements || []).filter((_, i) => keys[i] !== key);
      if (next.length === (s.elements || []).length) return false;
      s.elements = next;
      return true;
    });
    state.editEl = null; state.editElSet = new Set();
    sendWrite("요소 지우기", async () => {
      const sent = snapshotSlides(hit);
      const r = hit.length ? await callTool("remove_elements", { slide_ids: hit, key }) : { changed: 0, revs: {} };
      await settleWrite(r.revs, sent);
      toast(`${r.changed}장에서 지웠습니다`);
    });
    render();
  };
  row.appendChild(del);
  box.appendChild(row);
  body.appendChild(box);
}

function renderDesignPanel() {
  const empty = $("el-empty"), body = $("el-props");
  // 편집할 때마다 commitEls→refresh→render로 이 패널을 다시 그리는데, 그때 스크롤이
  // 맨 위로 튀지 않도록 스크롤 컨테이너(.col.panel)의 위치를 보존한다.
  const panel = body.closest(".col");
  const savedScroll = panel ? panel.scrollTop : 0;
  const restoreScroll = () => { if (panel) panel.scrollTop = savedScroll; };
  // 영상 미리보기 = 지금 고른 영상 요소(같은 파일)만 이어서 튼다. 고른 것이 없거나·다른 요소·다른 장이면 놓는다.
  const focusKey = pbFocusKey(body);
  { const cur = state.editElSet.size <= 1 && state.editEl != null ? els()[state.editEl] : null;
    pbReleaseExcept(cur?.type === "video" && cur.url ? [`video:${cur.url}`] : [], "video"); }
  // 다중 선택: 개별 속성 대신 요약 + 일괄 동작
  if (state.editElSet.size > 1) {
    empty.hidden = true; body.hidden = false;
    body.replaceChildren();
    body.appendChild(elx("div", "section-title", `${state.editElSet.size}개 요소 선택됨`));
    body.appendChild(elx("p", "hint muted", isTouchUi() ? "끌어서 함께 이동 · 아래 단추로 함께 삭제" : "드래그로 함께 이동 · 방향키 미세이동 · Del 삭제 · ⌘/Ctrl+C·V 복사/붙여넣기"));
    const del = elx("button", "mini danger", "선택 요소 삭제"); del.onclick = () => deleteSelectedEls();
    body.appendChild(del);
    restoreScroll();
    return;
  }
  const el = state.editEl != null ? els()[state.editEl] : null;
  if (!el) { empty.hidden = false; body.hidden = true; return; }
  empty.hidden = true; body.hidden = false;
  body.replaceChildren();

  renderBatchEl(body);   // 맨 위: 여러 장에 함께 적용

  // 아래 입력들은 모두 "현재 그룹"(target)에 담긴다. group()을 부르면 그 다음 입력부터
  // 새 접이식 그룹으로 들어간다. group을 한 번도 안 부르면 예전처럼 평평하게 쌓인다.
  let target = body;
  const group = (key, label, defOpen = true) => {
    const d = elx("details", "pgroup");
    d.open = isGroupOpen(key, defOpen);
    d.addEventListener("toggle", () => setGroupOpen(key, d.open));
    const inner = elx("div", "pgroup-body");
    d.append(elx("summary", null, label), inner);
    body.appendChild(d);
    target = inner;
  };

  // field that edits el[field]; live on input, persist on change
  const field = (label, type, fieldName, opts = {}) => {
    const wrap = elx("label", null, label);
    let input;
    if (type === "textarea") { input = document.createElement("textarea"); input.rows = 2; input.value = el[fieldName] ?? ""; }
    else if (type === "check") { input = document.createElement("input"); input.type = "checkbox"; input.checked = el[fieldName] !== false; }
    else if (type === "select") {
      input = document.createElement("select");
      for (const [v, t] of opts.options) { const o = document.createElement("option"); o.value = v; o.textContent = t; input.appendChild(o); }
      input.value = el[fieldName] ?? opts.options[0][0];
    } else {
      input = document.createElement("input"); input.type = type;
      if (type === "range") { input.min = opts.min; input.max = opts.max; input.step = opts.step; }
      input.value = el[fieldName] ?? opts.def ?? "";
    }
    const apply = (commit) => {
      el[fieldName] = type === "check" ? input.checked : (type === "range" || opts.num ? Number(input.value) : input.value);
      repaintEls();
      if (commit) { commitEls([fieldName]); if (type === "color") pushRecentColor(el[fieldName]); }
    };
    input.addEventListener("input", () => apply(false));
    input.addEventListener("change", () => apply(true));
    input.dataset.field = fieldName;   // 더블클릭 → 해당 입력 포커스용
    wrap.appendChild(input);
    // 색 입력엔 팔레트 스와치(이 예배 색 + 최근 색)를 붙여 빠르게 재사용
    if (type === "color") {
      const sw = colorSwatches(el[fieldName], (hex) => { input.value = hex; apply(true); renderDesignPanel(); });
      if (sw) wrap.appendChild(sw);
    }
    target.appendChild(wrap);
  };

  // 글자 크기: 슬라이더 + 숫자(정확값). 여러 슬라이드에 동일 값 적용 가능.
  const sizeRow = (min, max, def = 4) => {
    const wrap = elx("label", null, "글자 크기 (숫자)");
    const row = elx("div", "size-row");
    const range = document.createElement("input"); range.type = "range"; range.min = min; range.max = max; range.step = 0.1;
    const num = document.createElement("input"); num.type = "number"; num.min = min; num.max = max; num.step = 0.1;
    range.value = num.value = el.size ?? def;
    const apply = (v, commit) => { el.size = Number(v); range.value = num.value = el.size; repaintEls(); if (commit) commitEls(["size"]); };
    range.addEventListener("input", () => apply(range.value, false));
    range.addEventListener("change", () => apply(range.value, true));
    num.addEventListener("input", () => apply(num.value, false));
    num.addEventListener("change", () => apply(num.value, true));
    row.append(range, num); wrap.appendChild(row); target.appendChild(wrap);
  };

  // 슬라이더 + 숫자 조합으로 임의 숫자 필드 편집(줄 간격 등).
  const numRow = (label, fieldName, { min, max, step, def }) => {
    const wrap = elx("label", null, label);
    const row = elx("div", "size-row");
    const range = document.createElement("input"); range.type = "range"; range.min = min; range.max = max; range.step = step;
    const num = document.createElement("input"); num.type = "number"; num.min = min; num.max = max; num.step = step;
    range.value = num.value = el[fieldName] ?? def;
    const apply = (v, commit) => { el[fieldName] = Number(v); range.value = num.value = el[fieldName]; repaintEls(); if (commit) commitEls([fieldName]); };
    range.addEventListener("input", () => apply(range.value, false));
    range.addEventListener("change", () => apply(range.value, true));
    num.addEventListener("input", () => apply(num.value, false));
    num.addEventListener("change", () => apply(num.value, true));
    row.append(range, num); wrap.appendChild(row); target.appendChild(wrap);
  };

  // 글꼴: 용도 그룹(optgroup) select. 값=family("" → 테마 기본 상속).
  const fontField = () => {
    const wrap = elx("label", null, "글꼴");
    const sel = document.createElement("select");
    fillFontSelect(sel, el.font || "");
    sel.addEventListener("change", () => { el.font = sel.value; repaintEls(); commitEls(["font"]); });
    wrap.appendChild(sel); target.appendChild(wrap);
  };

  // 리치 텍스트 '내용' 편집기: 일부만 선택해 색/굵기 적용(부분 색상). el.html에 저장, el.text=평문.
  // 표시는 패널 기본 스타일로 통일한다(.rt-editor CSS) — 슬라이드 서식(검은 글씨 등)을
  // 그대로 그리면 어두운 패널에서 안 보이기 때문. 서식 자체는 el.html에 그대로 유지된다.
  const richTextField = () => {
    // <label>로 감싸면 안쪽 아무 데나 클릭해도 첫 폼 컨트롤(색 입력)이 눌려 색 선택 창이
    // 잠깐 떴다 사라진다 → 캡션은 그냥 div로.
    const wrap = elx("div", "rt-field");
    wrap.appendChild(elx("div", "rt-label", "내용"));
    const ed = document.createElement("div");
    ed.className = "rt-editor"; ed.contentEditable = "true"; ed.dataset.field = "text";
    // 높이는 사용자가 아래 모서리를 끌어 조절(resize) → 다시 그려도 유지되게 기억한다.
    const savedH = Number(localStorage.getItem("lyra.rtEditorHeight")) || 0;
    if (savedH) ed.style.height = savedH + "px";
    const saveH = () => {
      if (!ed.isConnected) return;
      const h = Math.round(ed.getBoundingClientRect().height);
      if (h && h !== Number(localStorage.getItem("lyra.rtEditorHeight"))) localStorage.setItem("lyra.rtEditorHeight", String(h));
    };
    new ResizeObserver(saveH).observe(ed);
    ed.addEventListener("mouseup", saveH);   // 크기 조절 드래그가 끝나는 시점(RO 백업)
    if (el.html) ed.innerHTML = el.html; else ed.textContent = el.text ?? "";
    const save = (commit) => { el.html = ed.innerHTML; el.text = ed.innerText; repaintEls(); if (commit) commitEls(); };
    // 선택영역 추적: 색 입력(네이티브 피커) 상호작용으로 선택이 풀려도 복원해 적용.
    let range = null;
    const track = () => { const s = window.getSelection(); if (s.rangeCount && ed.contains(s.anchorNode)) range = s.getRangeAt(0).cloneRange(); };
    ed.addEventListener("keyup", track);
    ed.addEventListener("mouseup", track);
    // 타이핑 중엔 미리보기 갱신을 미룬다. 글자마다 repaintEls()를 돌리면 슬라이드의 모든
    // 요소 노드를 새로 만들고(배경 <img>까지 재생성) innerText가 레이아웃을 강제한다.
    // 아이패드/사파리처럼 CPU가 약한 기기에서 이 비용이 그대로 입력 지연으로 나타난다.
    // 모델(el.html)은 즉시 반영하므로 저장은 언제 끊겨도 안전.
    let liveT = null, composing = false;
    const liveSave = () => {
      el.html = ed.innerHTML;                 // innerText는 레이아웃을 강제하므로 여기선 안 읽는다
      clearTimeout(liveT);
      liveT = setTimeout(function tick() {    // 조합 중이면 끝날 때까지 기다렸다 그린다
        if (!ed.isConnected) return;
        if (composing) { liveT = setTimeout(tick, 250); return; }
        save(false);
      }, 250);
    };
    // 한글 조합 중(IME)에는 DOM을 건드리지 않는다 — 조합이 깨져 글자가 씹힌다.
    // iOS 사파리는 compositionstart/end가 빠지기도 해서 inputType으로도 판별한다.
    ed.addEventListener("compositionstart", () => { composing = true; });
    ed.addEventListener("compositionend", () => { composing = false; });
    ed.addEventListener("input", (e) => {
      track();
      if (e.inputType && e.inputType.startsWith("insertComposition")) composing = true;
      liveSave();
    });
    ed.addEventListener("blur", () => { clearTimeout(liveT); save(true); });
    const apply = (fn) => {
      ed.focus();
      if (range) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(range); }
      fn(); track(); save(false);
    };
    // 서식 툴바
    const bar = elx("div", "rt-bar");
    const color = document.createElement("input"); color.type = "color"; color.value = "#ffcc00"; color.title = "선택한 글자 색";
    color.addEventListener("input", () => apply(() => document.execCommand("foreColor", false, color.value)));
    const btn = (label, fn) => { const b = elx("button", "mini", label); b.onmousedown = (e) => e.preventDefault(); b.onclick = () => apply(fn); return b; };
    bar.append(color,
      btn("선택 색", () => document.execCommand("foreColor", false, color.value)),
      btn("굵게", () => document.execCommand("bold")),
      btn("서식 지움", () => document.execCommand("removeFormat")));
    const hint = elx("p", "hint muted", "여기서는 읽기 쉽게 한 가지 색·글꼴로 보여줍니다. 실제 색·글꼴은 캔버스에서 확인하세요.");
    wrap.append(ed, bar, hint); target.appendChild(wrap);
  };

  // 텍스트 효과(그림자·외곽선) — 텍스트·성경/가사 공통. 영상 위 가독성용.
  const effectFields = () => {
    { const wrap = elx("label", null, "그림자");
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = !!el.shadow;
      cb.onchange = () => { el.shadow = cb.checked; repaintEls(); commitEls(["shadow"]); renderDesignPanel(); };
      wrap.appendChild(cb); target.appendChild(wrap); }
    if (el.shadow) {
      field("그림자 색", "color", "shadow_color", { def: "#000000" });
      numRow("그림자 번짐", "shadow_blur", { min: 0, max: 0.4, step: 0.02, def: 0.12 });
    }
    numRow("외곽선 두께(px)", "outline_width", { min: 0, max: 8, step: 0.5, def: 0 });
    field("외곽선 색", "color", "outline_color", { def: "#000000" });
  };

  if (el.type === "text") {
    group("text-content", "내용");
    richTextField();
    group("text-type", "글자");
    sizeRow(1.5, 12);
    fontField();
    field("색(전체 기본)", "color", "color", { def: "#ffffff" });
    field("굵기", "select", "weight", { options: [["400", "보통"], ["600", "중간"], ["700", "굵게"], ["800", "더 굵게"]] });
    field("정렬(가로)", "select", "align", { options: [["center", "가운데"], ["left", "왼쪽"], ["right", "오른쪽"]] });
    field("정렬(세로)", "select", "valign", { options: [["middle", "가운데"], ["top", "위"], ["bottom", "아래"]] });
    numRow("줄 간격 (숫자)", "line_height", { min: 1, max: 2.6, step: 0.05, def: 1.3 });
    group("effects", "효과 · 투명도", false);
    effectFields();
  } else if (el.type === "shape") {
    group("shape-style", "도형");
    if (el.shape !== "line") {
      field("채움색", "color", "fill", { def: "#7aa2f7" });
      field("테두리색", "color", "stroke", { def: "#ffffff" });
      field("테두리 두께", "range", "stroke_width", { min: 0, max: 12, step: 1, num: true });
      if (el.shape === "rect") field("모서리", "range", "radius", { min: 0, max: 40, step: 1, num: true });
    } else {
      field("선 색", "color", "stroke", { def: "#ffffff" });
      field("선 두께", "range", "stroke_width", { min: 1, max: 14, step: 1, num: true });
    }
    group("effects", "효과 · 투명도", false);
  } else if (el.type === "image") {
    group("image-style", "이미지");
    target.appendChild(elx("p", "muted", "이미지는 캔버스에서 드래그·크기조절하세요."));
    const sid = selectedSlide()?.id, idx = state.editEl;
    const pick = mediaPickButton("올린 이미지로 바꾸기", ["image"], (got) => {
      const cur = selectedSlide()?.id === sid && state.editEl === idx ? els()[idx] : null;
      if (!cur || cur.type !== "image") return;
      cur.url = got.url; repaintEls(); commitEls(["url"]);
    });
    if (pick) target.appendChild(pick);
    group("effects", "효과 · 투명도", false);
  } else if (el.type === "video") {
    group("video-style", "영상");
    // URL 직접 입력
    { const wrap = elx("label", null, "영상 URL");
      const input = document.createElement("input"); input.type = "text"; input.value = el.url || "";
      input.placeholder = "https://…  또는 아래에서 파일 선택";
      // 파일이 바뀌면 예전 파일에 맞춘 재생 구간은 지운다(매주 Base를 복제해 새 영상을 올릴 때 지난주 구간이 남지 않게)
      const newMedia = (url) => { if (url !== el.url) { delete el.play_start; delete el.play_end; } el.url = url; };
      input.onchange = () => { newMedia(input.value); repaintEls(); commitEls(["url", "play_start", "play_end"]); };
      wrap.appendChild(input); target.appendChild(wrap);
      // 로컬 파일 업로드
      const file = document.createElement("input"); file.type = "file"; file.accept = "video/*";
      file.onchange = async () => {
        if (!file.files[0]) return;
        msg("add-msg", "영상 업로드 중…");
        try { const { url } = await uploadFile(file.files[0]); newMedia(url); input.value = url; repaintEls(); commitEls(["url", "play_start", "play_end"]); msg("add-msg", "업로드 완료"); }
        catch (e) { msg("add-msg", e.message, true); }
      };
      target.appendChild(file);
      const sid = selectedSlide()?.id, idx = state.editEl;
      const pick = mediaPickButton("올린 영상에서 고르기", ["video"], (got) => {
        const cur = selectedSlide()?.id === sid && state.editEl === idx ? els()[idx] : null;
        if (!cur || cur.type !== "video") return;   // 그사이 다른 요소·장을 골랐다
        if (got.url !== cur.url) { delete cur.play_start; delete cur.play_end; }   // 파일이 바뀌면 예전 구간은 지운다(URL·올리기와 같다)
        cur.url = got.url; repaintEls(); commitEls(["url", "play_start", "play_end"]);
        msg("add-msg", `“${got.label}” 다시 씀`);
      });
      if (pick) target.appendChild(pick);
      if (canMedia() && el.url) { const k = elx("div", "media-keep-inline"); k.dataset.keepUrl = el.url; k.hidden = true; target.appendChild(k); mlib.fillKeep(target); }
    }
    field("반복 재생", "check", "loop");
    // 재생 구간(중간부터 · 여기까지) — 발표 화면이 이 구간만 튼다(반복이면 구간 안에서)
    if (el.url) {
      target.appendChild(elx("div", "pb-label", "재생 구간"));
      const m = pbMediaFor("video", el.url, el.url);
      const wrap = elx("div", "pb-wrap");
      wrap.appendChild(m);
      wrap.appendChild(createPlayBar({
        media: m, range: el, label: "영상 재생 구간", fkey: "pb-video",
        onPlay: (x) => pbStartPreview(x, null),
        onChange: (v) => { setPlayRangeFields(el, v); repaintEls(); commitEls(["play_start", "play_end"]); },
      }));
      target.appendChild(wrap);
    }
    // 소리: 체크 = 소리 켜짐(= muted:false). 소리는 발표 화면에서만 재생됨.
    { const wrap = elx("label", null, "소리 (발표 화면에서)");
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = !el.muted;
      cb.onchange = () => { el.muted = !cb.checked; repaintEls(); commitEls(["muted"]); };
      wrap.appendChild(cb); target.appendChild(wrap);
    }
    field("채움", "select", "fit", { options: [["contain", "전체 보이기"], ["cover", "꽉 채우기"]] });
    target.appendChild(elx("p", "hint muted", "캔버스 미리보기는 음소거입니다. 재생 구간의 ▶는 이 기기에서 소리와 함께 틀어 봅니다(발표 화면과 무관)."));
    group("effects", "효과 · 투명도", false);
  } else if (["bible", "hymn", "reading"].includes(el.type)) {
    const fkey = el.field ?? "all";
    // ── 내용: 어떤 본문을 가져올지(params) ──
    group("ce-source", "내용 가져오기");
    // 찬송가: 번호를 몰라도 제목·가사로 검색해 선택(→ 번호 채우고 본문 가져오기)
    if (el.type === "hymn") {
      const search = hymnSearchField("찬송가 제목·가사로 검색", (num) => {
        el.params = { ...(el.params || {}), number: num };
        fetchContentElement(state.editEl);   // 본문 가져오기 + 재렌더(번호 입력 갱신)
      });
      target.appendChild(search);
    }
    for (const [label, name, ptype] of CONTENT_PARAMS[el.type]) {
      const wrap = elx("label", null, label);
      const input = document.createElement("input");
      input.type = ptype === "int" ? "number" : "text";
      input.value = el.params?.[name] ?? "";
      input.onchange = () => { el.params = { ...(el.params || {}), [name]: ptype === "int" ? Number(input.value) : input.value }; };
      wrap.appendChild(input); target.appendChild(wrap);
    }
    if (el.type === "hymn") hymnVerseField(el, target);   // 절 / 후렴 선택
    { const refetch = elx("button", "mini accent", "다시 가져오기"); refetch.onclick = () => fetchContentElement(state.editEl);
      target.appendChild(refetch); }
    // ── 표시: 이 요소가 본문의 어느 부분을 어떤 형식으로 보여줄지 ──
    group("ce-display", "표시 항목");
    { // 표시 항목(field): 바꾸면 즉시 반영 + 패널 갱신(절 번호 표시 노출 여부)
      const wrap = elx("label", null, "표시 항목");
      const sel = document.createElement("select");
      for (const [v, t] of FIELD_OPTIONS[el.type]) { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o); }
      sel.value = el.field ?? "all";
      sel.onchange = () => { el.field = sel.value; repaintEls(); commitEls(); renderDesignPanel(); };
      wrap.appendChild(sel); target.appendChild(wrap);
    }
    { // 형식(format): 단일 줄 필드(제목/구절)의 표시 문자열
      const fmtDef = FMT_DEFAULT[el.type]?.[fkey];
      if (fmtDef != null) {
        const wrap = elx("label", null, "형식");
        const input = document.createElement("input");
        input.type = "text"; input.value = el.format ?? fmtDef; input.placeholder = fmtDef;
        input.oninput = () => { el.format = input.value; repaintEls(); };
        input.onchange = () => { el.format = input.value; commitEls(); };
        wrap.appendChild(input); target.appendChild(wrap);
        target.appendChild(elx("p", "hint muted", `토큰: ${FMT_TOKENS[el.type][fkey]}`));
      }
    }
    if (el.type === "bible" && fkey !== "ref") {
      // 예전 슬라이드는 true/false로 저장돼 있다 → select 값으로 맞춰 보여준다.
      if (el.show_numbers === true) el.show_numbers = "always";
      else if (el.show_numbers === false) el.show_numbers = "never";
      field("절 번호", "select", "show_numbers", {
        options: [["auto", "여러 절일 때만"], ["always", "항상"], ["never", "표시 안 함"]],
      });
      // 본문 색을 주면 절 번호까지 같은 색이 되어 절 경계가 안 보인다 → 번호만 따로 지정.
      if (el.show_numbers !== "never") {
        field("절 번호 색", "color", "verse_no_color", { def: "#e0af68" });
      }
    }
    // ── 글자 ──
    group("ce-type", "글자");
    target.appendChild(elx("p", "hint muted", "본문을 더블클릭하면 전체·일부 글자의 글꼴·색을 바꿀 수 있어요(선택 후 떠오르는 서식 바)."));
    sizeRow(1.5, 10, 3.2);
    fontField();
    field("색(전체)", "color", "color", { def: "#ffffff" });
    field("정렬(가로)", "select", "align", { options: [["center", "가운데"], ["left", "왼쪽"], ["right", "오른쪽"]] });
    field("정렬(세로)", "select", "valign", { options: [["middle", "가운데"], ["top", "위"], ["bottom", "아래"]] });
    numRow("줄 간격 (숫자)", "line_height", { min: 1, max: 2.6, step: 0.05, def: 1.5 });
    field("굵기", "select", "weight", { options: [["400", "보통"], ["600", "중간"], ["700", "굵게"], ["800", "더 굵게"]] });
    // 교독문 인도자/회중 스타일 (전체·본문 = 인도자·회중이 함께 있을 때)
    if (el.type === "reading" && (fkey === "all" || fkey === "body")) {
      group("ce-role", "역할 스타일", false);
      field("역할 표시(인도자/회중)", "check", "show_tags");
      field("인도자 색", "color", "leader_color", { def: "#7aa2f7" });
      field("회중 색", "color", "congregation_color", { def: "#e0af68" });
    }
    group("effects", "효과 · 투명도", false);
    effectFields();   // 성경/찬송/교독문도 그림자·외곽선(영상 위 가독성)
  }

  // 투명도 — 모든 요소 공통(0=완전 투명, 1=불투명). 영상·이미지·도형·텍스트 모두 적용.
  numRow("투명도 (0~1)", "opacity", { min: 0, max: 1, step: 0.05, def: 1 });

  const actions = elx("div", "el-actions");
  const front = elx("button", "mini", "맨 앞으로"); front.onclick = () => moveElZ(state.editEl, true);
  const back = elx("button", "mini", "맨 뒤로"); back.onclick = () => moveElZ(state.editEl, false);
  const del = elx("button", "mini danger", "삭제"); del.onclick = () => deleteSelectedEls();
  actions.append(front, back, del);
  body.appendChild(actions);
  restoreScroll();   // 편집 후 재렌더에도 스크롤 위치 유지
  pbRefocus(body, focusKey);
}

// re-fetch a content element's snapshot from its params via read tools
async function fetchContentElement(i) {
  const el = els()[i];
  if (!el) return;
  const p = el.params || {};
  try {
    if (el.type === "bible") {
      const r = await callTool("get_bible_passage", { book: p.book, chapter: p.chapter, verse_start: p.verse_start, verse_end: p.verse_end });
      const ref = `${r.short_name || r.book_name} ${p.chapter}:${p.verse_start}${p.verse_end > p.verse_start ? "-" + p.verse_end : ""}`;
      el.content = { ref, verses: r.verses };
    } else if (el.type === "hymn") {
      const h = await callTool("get_hymn", { number: p.number });
      // 예전 슬라이드(verse_no 없음)는 현재 라벨에서 절/후렴을 추정해 그대로 유지한다.
      if (p.verse_no == null) {
        const guess = hymnVerseNo(el);
        if (guess != null) { p.verse_no = guess; el.params = { ...p }; }
      }
      // verse_no=0 → 후렴(별도 저장). 없으면 지정 절, 그것도 없으면 첫 절.
      if (p.verse_no === 0 && !h.refrain?.length) {
        // 후렴 없는 찬송으로 바꾼 경우: 막히지 않게 1절로 되돌린다.
        delete p.verse_no; el.params = { ...p };
        toast(`${h.number}장 “${h.title}”에는 후렴이 없어 1절을 가져왔습니다`);
      }
      if (p.verse_no === 0) {
        el.content = { number: h.number, title: h.title, label: "후렴", lines: h.refrain };
      } else {
        const v = (h.verses || []).find((x) => x.verse_no === (p.verse_no || 1)) || h.verses?.[0];
        el.content = { number: h.number, title: h.title, label: v?.label, lines: v?.lines || [] };
      }
      // 한 슬라이드의 찬송 요소들(제목/절/가사)은 같은 찬송·같은 절을 가리키므로 함께 갱신.
      for (const other of els()) {
        if (other === el || other.type !== "hymn") continue;
        other.params = { ...el.params };
        other.content = structuredClone(el.content);
        delete other.html; delete other.text;
      }
    } else if (el.type === "reading") {
      const rd = await callTool("get_reading", { number: p.number });
      el.content = { number: rd.number, title: rd.title, segments: rd.segments };
    }
    delete el.html; delete el.text;   // 다시 가져오면 인라인 편집 오버라이드를 버리고 구조 렌더로 복귀
    repaintEls();
    await commitEls();
    renderDesignPanel();              // 절 목록·번호 입력 갱신(템플릿 초안 편집 중에도)
  } catch (e) { failed("가져오기 실패", e); }
}

// ===== 디자인 템플릿 =====
function slideDesign(slide) {
  return { background: slide.background, elements: slide.elements };
}

async function loadTemplates() {
  state.templates = await callTool("list_templates").catch(() => []);
  // 자가복구: 템플릿이 0개면 아무것도 추가할 수 없으므로 기본 종류를 다시 시드한다.
  if (!state.templates?.length) {
    await callTool("reset_templates").catch(() => {});
    state.templates = await callTool("list_templates").catch(() => []);
  }
  renderTemplatePanel();
  renderAddTypeSelect();
  renderAddMenu();
}

// ＋추가 메뉴의 "슬라이드 추가" 항목 = 템플릿 목록(기본 종류 먼저, 내 템플릿은 구분선 뒤).
// 템플릿 목록. 기본 종류(성경·찬송…)와 내가 만든 디자인은 성격이 전혀 다른데 예전엔
// 구분선 하나로만 나뉘어 "타이틀"과 "크로마키 가사"가 같은 층위로 보였다 → 라벨로 나눈다.
function renderAddMenu() {
  const box = $("menu-add-templates");
  if (!box) return;
  box.replaceChildren();
  let lastKind = null;
  for (const t of state.templates || []) {
    if (t.kind !== lastKind) {
      box.appendChild(elx("div", "menu-label", t.kind === "builtin" ? "기본 종류" : "내 디자인"));
    }
    lastKind = t.kind;
    const b = elx("button", "menu-item", t.name);
    b.onclick = () => openAddSlide(t.id);
    box.appendChild(b);
  }
}

function openTemplates() {
  if (!state.serviceId) { toast("예배 순서를 먼저 선택하세요"); return; }
  msg("tpl-msg", "");
  renderTemplatePanel();
  $("tpl-modal").hidden = false;
}
function closeTemplates() { $("tpl-modal").hidden = true; }

// management list: save current slide's design into a template, rename, reset/delete
function renderTemplatePanel() {
  const list = $("tpl-list");
  if (!list) return;
  list.replaceChildren();
  if (!state.templates?.length) { list.appendChild(elx("p", "muted", "템플릿이 없습니다.")); return; }
  let lastKind = null;
  for (const t of state.templates) {
    if (t.kind !== lastKind) { list.appendChild(elx("div", "tpl-group", t.kind === "builtin" ? "기본 종류" : "내 템플릿")); lastKind = t.kind; }
    const row = elx("div", "tpl-row");
    const name = elx("span", "tpl-name", t.name);
    name.title = "클릭하면 디자인 편집";
    name.onclick = () => editTemplate(t.id);
    const acts = elx("div", "tpl-acts");
    const edit = elx("button", "mini"); edit.innerHTML = `${ico("pencil")}<span>편집</span>`; edit.title = "디자인 불러와서 편집"; edit.onclick = () => editTemplate(t.id);
    const stamp = elx("button", "mini", "이 디자인"); stamp.title = "현재 선택 슬라이드의 디자인을 이 템플릿에 저장"; stamp.onclick = () => updateTemplate(t.id);
    const ren = elx("button", "mini", "이름"); ren.onclick = () => renameTemplate(t.id, t.name);
    const last = elx("button", "mini" + (t.kind === "builtin" ? "" : " danger"), t.kind === "builtin" ? "초기화" : "삭제");
    last.onclick = () => (t.kind === "builtin" ? resetTemplate(t.id) : deleteTemplate(t.id));
    acts.append(edit, stamp, ren, last);
    row.append(name, acts);
    // 입력칸이 없는 커스텀 템플릿 = 내용이 굳어 있어 "가사만 넣어 여러 장" 이 안 된다.
    // 한 번 눌러 입력칸을 만들 수 있게 안내한다(디자인은 유지, 굳은 내용만 지워짐).
    const params = Object.keys(t.params_schema?.properties || {});
    if (t.kind === "custom") {
      if (params.length) {
        row.append(elx("p", "tpl-note muted", `입력: ${params.map((k) => PARAM_LABELS[k] || k).join(" · ")}`));
      } else if (hasFillable(t)) {
        const note = elx("p", "tpl-note muted", "내용이 굳어 있어 추가하면 저장 당시 내용 그대로 한 장만 들어갑니다.");
        const up = elx("button", "mini accent", "⚡ 입력칸 만들기");
        up.title = "디자인은 그대로 두고 가사 입력칸을 만듭니다. 저장 당시 내용은 지워집니다.";
        up.onclick = () => upgradeTemplate(t.id, t.name);
        note.appendChild(up);
        row.append(note);
      }
    }
    list.appendChild(row);
  }
}

// 내용을 채울 수 있는 요소(가사 등 bind 텍스트 · 성경/찬송/교독 콘텐츠 요소)가 있는지.
function hasFillable(t) {
  return (t?.spec?.elements || []).some((e) =>
    ["bible", "hymn", "reading"].includes(e.type) || (e.type === "text" && e.bind));
}

async function upgradeTemplate(id, name) {
  if (!(await ui.confirm({
    title: `“${name}”에 입력칸을 만들까요?`,
    message: "디자인(위치·글꼴·크기·배경)은 그대로 남고, 저장 당시의 내용(지난 가사 등)은 지워집니다.\n" +
      "이후엔 추가할 때 가사를 넣으면 같은 디자인으로 여러 장이 생성됩니다.",
    confirmText: "입력칸 만들기",
  }))) return;
  try {
    const r = await callTool("upgrade_template_params", { template_id: id });
    await loadTemplates();
    renderTemplatePanel();
    msg("tpl-msg", `“${name}” 입력칸 생성: ${r.params.map((k) => PARAM_LABELS[k] || k).join(" · ")}`);
  } catch (e) { msg("tpl-msg", e.message, true); }
}

async function saveCurrentAsTemplate() {
  const slide = serviceSlide();
  if (!slide) { msg("tpl-msg", "슬라이드를 먼저 선택하세요.", true); return; }
  const name = (await ui.prompt({ title: "디자인 템플릿으로 저장", label: "새 디자인 템플릿 이름", value: slideLabel(slide) || "새 템플릿", confirmText: "저장" }))?.trim();
  if (!name) return;
  const r = await callTool("save_template", { name, slide: slideDesign(slide) });
  const params = Object.keys(r?.params_schema?.properties || {});
  await loadTemplates();
  renderTemplatePanel();
  msg("tpl-msg", params.length
    ? `“${name}” 저장됨 · 추가할 때 ${params.map((k) => PARAM_LABELS[k] || k).join(" · ")}를 입력하면 같은 디자인으로 생성됩니다`
    : `“${name}” 저장됨`);
}
async function updateTemplate(id) {
  const slide = serviceSlide();
  if (!slide) { msg("tpl-msg", "디자인 소스 슬라이드를 선택하세요.", true); return; }
  const t = state.templates.find((x) => x.id === id);
  const what = t?.kind === "builtin" ? "이 종류의 디자인(배경·요소 배치/스타일)" : "이 템플릿";
  if (!(await ui.confirm({
    title: `${what}을 덮어쓸까요?`,
    message: `지금 고른 슬라이드의 디자인으로 ${what}을 저장합니다. 예전 디자인은 되돌릴 수 없습니다.`,
    confirmText: "덮어쓰기", danger: true,
  }))) return;
  await callTool("update_template", { template_id: id, slide: slideDesign(slide) });
  msg("tpl-msg", "디자인 저장됨");
  await loadTemplates();
}
async function renameTemplate(id, cur) {
  const name = (await ui.prompt({ title: "템플릿 이름 바꾸기", label: "새 이름", value: cur, confirmText: "바꾸기" }))?.trim();
  if (!name || name === cur) return;
  await callTool("update_template", { template_id: id, name });
  await loadTemplates();
}
async function resetTemplate(id) {
  if (!(await ui.confirm({
    title: "이 종류의 디자인을 초기화할까요?",
    message: "처음 디자인으로 돌아갑니다. 고쳐 둔 배경·요소 배치는 되돌릴 수 없습니다.",
    confirmText: "초기화", danger: true,
  }))) return;
  await callTool("update_template", { template_id: id, reset: true });
  msg("tpl-msg", "초기화됨");
  await loadTemplates();
}
async function deleteTemplate(id) {
  const t = state.templates.find((x) => x.id === id);
  if (!(await ui.confirm({
    title: `템플릿${t?.name ? ` “${t.name}”` : ""}을(를) 지울까요?`,
    message: "템플릿만 지웁니다. 이미 예배에 넣은 장은 그대로 남습니다. 지운 템플릿은 되살릴 수 없습니다.",
    confirmText: "지우기", danger: true,
  }))) return;
  await callTool("delete_template", { template_id: id });
  await loadTemplates();
}

// ----- 템플릿 디자인 불러와서 편집 -----
// sample content so built-in content elements / bound text show how the design looks
const SAMPLE_CONTENT = {
  bible: { ref: "요 3:16", verses: [{ verse: 16, text: "하나님이 세상을 이처럼 사랑하사 독생자를 주셨으니" }] },
  hymn: { number: 1, title: "찬송 제목", label: "1절", lines: ["가사 첫째 줄", "가사 둘째 줄"] },
  reading: { number: 1, title: "교독문", segments: [{ role: "leader", text: "인도자 본문" }, { role: "congregation", text: "회중 본문" }] },
};
const SAMPLE_BIND = { title: "제목", subtitle: "부제", label: "순서 구분", lyrics: "가사 첫째 줄\n가사 둘째 줄", items: "광고 항목 1\n광고 항목 2" };

// build an editable draft slide from a template. custom = its design as-is;
// built-in = element layout with sample content/text filled (bind kept).
function draftFromTemplate(tpl) {
  const spec = tpl.spec || {};
  const elements = (spec.elements || []).map((e) => {
    const c = structuredClone(e);
    if (tpl.kind === "builtin") {
      if (SAMPLE_CONTENT[e.type]) c.content = structuredClone(SAMPLE_CONTENT[e.type]);
      else if (e.type === "text" && e.bind) c.text = SAMPLE_BIND[e.bind] ?? e.text ?? "";
    }
    return c;
  });
  return { background: spec.background ?? null, elements };
}

async function editTemplate(id) {
  const tpl = await callTool("get_template", { template_id: id });
  state.editingTemplate = { id, name: tpl.name, kind: tpl.kind, draft: draftFromTemplate(tpl) };
  state.editEl = null;
  state.editElSet = new Set();
  state.mode = "list";
  closeTemplates();          // 템플릿 모달을 닫고 캔버스에서 디자인 편집
  render();
}
async function saveTemplateEdit() {
  const et = state.editingTemplate;
  if (!et) return;
  await callTool("update_template", { template_id: et.id, slide: et.draft });
  state.editingTemplate = null;
  await loadTemplates();
  render();
  msg("tpl-msg", "템플릿에 저장됨");
}
function cancelTemplateEdit() {
  state.editingTemplate = null;
  render();
}


// ---------- tiles ----------
// 타일 → 이 슬라이드의 편집 화면(리스트 뷰 + 캔버스)으로 바로 이동.
function editSlideFromTile(id) {
  setSingleSelection(id);
  state.mode = "list";
  if (document.body.dataset.pane) setPane("canvas");   // 휴대폰: "편집" = 그 장의 편집 화면으로(예전엔 순서·속성 중 있던 화면에 남았다)
  render();
  document.querySelector(`.slide-row[data-id="${id}"]`)?.scrollIntoView({ block: "center" });
}

function renderTiles() {
  const grid = $("tile-grid");
  grid.innerHTML = "";
  const pid = presentingSlideId();
  const sound = slideSoundMap(slides(), tracks());
  slides().forEach((s, i) => {
    const sel = state.selectedSet.has(s.id);
    const tile = elx("div", "tile" + (sel ? " sel" : "") + (s.id === state.selected ? " primary" : "") + (s.id === pid ? " presenting" : "") + (s.hidden ? " hidden" : ""));
    tile.draggable = true;
    tile.dataset.id = s.id;
    const cap = elx("div", "cap");
    cap.innerHTML = `<span class="pick">${sel ? "☑" : "☐"}</span><span class="num">${i + 1}</span><span class="badge">${slideKind(s)}</span><span class="label">${slideLabel(s)}</span><span class="cap-acts"><button class="edit-tile" title="이 슬라이드 편집 화면으로 이동" aria-label="편집">${ico("pencil")}<span class="lbl">편집</span></button><button class="hide${s.hidden ? " on" : ""}" title="${s.hidden ? "발표에 다시 보이기" : "발표에서 숨기기"}" aria-label="${s.hidden ? "발표에 다시 보이기" : "발표에서 숨기기"}">${ico(s.hidden ? "eye-off" : "eye")}</button><button class="del danger" title="이 슬라이드 지우기(확인 후)" aria-label="이 슬라이드 지우기(확인 후)">${ico("x")}</button></span>`;
    cap.querySelector(".edit-tile").onclick = (e) => { e.stopPropagation(); editSlideFromTile(s.id); };
    cap.querySelector(".hide").onclick = (e) => { e.stopPropagation(); toggleHidden(s.id); };
    cap.querySelector(".del").onclick = (e) => { e.stopPropagation(); confirmRemove(s.id); };
    tile.append(buildThumb(s, sound.get(s.id)), cap);
    tile.onclick = (e) => onRowClick(s, e);   // same multi-select model as the list
    tile.ondblclick = () => { if (!selectMode) presentIndex(i); };
    wireDoubleTap(tile, () => presentIndex(i), { key: s.id });   // 터치: 타일도 두 번 탭으로 발표
    wireDrag(tile);
    grid.appendChild(tile);
  });
  renderSelectBar();
}

// ---------- add slide (unified: pick any template + schema-driven params) ----------
const PARAM_LABELS = {
  title: "제목", subtitle: "부제", label: "구분 제목",
  book: "책 (이름/약칭)", chapter: "장", verse_start: "시작 절", verse_end: "끝 절", layout: "분할",
  number: "번호", verse_nos: "절 (예: 1,3)", lines_per_slide: "슬라이드당 줄 수",
  segments_per_slide: "슬라이드당 문장 수", sections: "가사 (한 줄씩)", lyrics: "가사 (한 줄씩)",
  items: "광고 항목 (한 줄씩)",
};
// 필드 아래 안내 문구 (페이지당 개수 조절이 무엇인지 명확히)
const PARAM_HINTS = {
  segments_per_slide: "한 슬라이드에 담을 인도자/회중 문장 수. 숫자를 키우면 슬라이드가 줄고, 줄이면 많아져요.",
  lines_per_slide: "한 슬라이드에 담을 가사 줄 수. 숫자를 키우면 슬라이드가 줄어요.",
};

// ＋추가 메뉴에서 종류를 고르면 → 입력이 필요한 종류만 작은 대화상자를 띄우고,
// 입력이 없는 종류(빈 화면·내 템플릿)는 곧바로 선택 아래에 추가한다.
function openAddSlide(templateId) {
  if (!state.serviceId) { toast("예배 순서를 먼저 선택하거나 만들어 주세요"); return; }
  const tpl = (state.templates || []).find((t) => t.id === templateId);
  if (!tpl) return;
  $("add-type").value = templateId;
  renderAddFields();
  msg("add-msg", "");
  if (!Object.keys(tpl.params_schema?.properties || {}).length) { addSlide("after"); return; }
  $("add-modal-title").textContent = `${tpl.name} 추가`;
  $("add-modal").hidden = false;
  $("add-fields").querySelector("input, textarea, select")?.focus();
}
function closeAddSlide() { $("add-modal").hidden = true; }

// populate the type/template dropdown (기본 종류 + 내 템플릿) from state.templates
function renderAddTypeSelect() {
  const sel = $("add-type");
  const cur = sel.value;
  sel.innerHTML = "";
  const gB = document.createElement("optgroup"); gB.label = "기본 종류";
  const gC = document.createElement("optgroup"); gC.label = "내 템플릿";
  for (const t of state.templates) {
    const o = document.createElement("option"); o.value = t.id; o.textContent = t.name;
    (t.kind === "builtin" ? gB : gC).appendChild(o);
  }
  sel.appendChild(gB);
  if (gC.children.length) sel.appendChild(gC);
  if (cur && state.templates.some((t) => t.id === cur)) sel.value = cur;
  renderAddFields();
}

// build the input form from the selected template's params_schema
function renderAddFields() {
  const tpl = state.templates.find((t) => t.id === $("add-type").value);
  const wrap = $("add-fields");
  wrap.innerHTML = "";
  const props = tpl?.params_schema?.properties || {};
  // 찬송가 템플릿: 번호를 몰라도 제목·가사로 검색해 번호 자동 입력
  const isHymn = tpl?.id === "builtin-hymn";
  for (const [key, def] of Object.entries(props)) {
    if (isHymn && key === "number") {
      const search = hymnSearchField("찬송가 제목·가사로 검색 (번호 몰라도 OK)", (num) => {
        const numInput = wrap.querySelector('[data-key="number"]');
        if (numInput) numInput.value = num;
      });
      wrap.appendChild(search);
    }
    wrap.appendChild(elx("label", null, PARAM_LABELS[key] || key));
    let input;
    if (def.enum) {
      input = document.createElement("select");
      for (const v of def.enum) { const o = document.createElement("option"); o.value = o.textContent = v; input.appendChild(o); }
      if (def.default != null) input.value = def.default;
    } else if (key === "lyrics" || key === "sections" || key === "items" || def.type === "array") {
      input = document.createElement("textarea");
      input.rows = (key === "lyrics" || key === "sections") ? 5 : 3;
      input.placeholder = (key === "lyrics" || key === "sections") ? "가사 한 줄씩" : key === "items" ? "항목 한 줄씩" : "쉼표로 구분";
    } else {
      input = document.createElement("input");
      input.type = (def.type === "integer" || def.type === "number") ? "number" : "text";
      if (def.default != null) input.value = def.default;
    }
    input.dataset.key = key;
    input.dataset.dtype = def.type || "string";
    wrap.appendChild(input);
    if (PARAM_HINTS[key]) wrap.appendChild(elx("p", "hint muted", PARAM_HINTS[key]));
  }
  renderAddStyleFields(tpl, wrap);
}

// 추가할 때 이번 것만 서식(글꼴·크기·색·정렬)을 바꿀 수 있는 접이식 그룹.
// 템플릿 자체는 건드리지 않는다 — 곡마다 다르게 하고 싶을 때. 비워두면 템플릿 기본값.
// 위치·크기는 여기서 숫자로 넣기보다 캔버스에서 끌어 맞추고 "서식 퍼뜨리기"가 낫다.
const STYLE_ROWS = [
  ["size", "글자 크기", "number"],
  ["color", "글자 색", "color"],
  ["align", "정렬(가로)", "select", [["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"]]],
  ["valign", "정렬(세로)", "select", [["middle", "가운데"], ["top", "위"], ["bottom", "아래"]]],
  ["weight", "굵기", "select", [["400", "보통"], ["600", "중간"], ["700", "굵게"], ["800", "매우 굵게"]]],
  ["line_height", "줄 간격", "number"],
];

// 이 템플릿에서 서식을 덮어쓸 "본문 요소"(가사·성경 본문 등). 서버의 styleTargets와 같은 규칙.
function bodyElementOf(tpl) {
  const els = tpl?.spec?.elements || [];
  const body = els.filter((e) =>
    (["bible", "hymn", "reading"].includes(e.type) && (!e.field || ["all", "text", "body", "lyrics"].includes(e.field))) ||
    (e.type === "text" && ["lyrics", "items"].includes(e.bind)));
  if (body.length) return body[0];
  return els.find((e) => e.type === "text" && e.bind) || null;
}

function renderAddStyleFields(tpl, wrap) {
  const body = bodyElementOf(tpl);
  if (!body) return;
  const d = elx("details", "pgroup add-style");
  d.open = isGroupOpen("add-style", false);
  d.addEventListener("toggle", () => setGroupOpen("add-style", d.open));
  d.appendChild(elx("summary", null, "디자인 (이번에 추가하는 것만)"));
  const inner = elx("div", "pgroup-body");
  inner.appendChild(elx("p", "hint muted",
    "비워두면 템플릿 기본값을 씁니다. 템플릿 자체는 바뀌지 않아요 — 이 곡만 다르게 할 때 쓰세요."));
  for (const [key, label, type, options] of STYLE_ROWS) {
    inner.appendChild(elx("label", null, label));
    let input;
    if (type === "select") {
      input = document.createElement("select");
      const blank = document.createElement("option");
      blank.value = ""; blank.textContent = `템플릿 기본 (${optLabel(options, body[key])})`;
      input.appendChild(blank);
      for (const [v, t] of options) { const o = document.createElement("option"); o.value = v; o.textContent = t; input.appendChild(o); }
    } else if (type === "color") {
      // 색은 "안 바꿈"을 표현할 수 없으니 체크박스로 사용 여부를 함께 둔다.
      const row = elx("div", "size-row");
      const use = document.createElement("input"); use.type = "checkbox";
      input = document.createElement("input"); input.type = "color";
      input.value = body.color || "#ffffff";
      input.disabled = true;
      use.onchange = () => { input.disabled = !use.checked; };
      use.title = "체크하면 이 색으로 바꿉니다";
      row.append(use, input);
      input.dataset.styleKey = key;
      input.dataset.styleUse = "checkbox";
      inner.appendChild(row);
      continue;
    } else {
      input = document.createElement("input"); input.type = "number";
      input.step = key === "line_height" ? 0.1 : 0.1;
      input.placeholder = body[key] != null ? `템플릿 기본 ${body[key]}` : "템플릿 기본";
    }
    input.dataset.styleKey = key;
    inner.appendChild(input);
  }
  // 글꼴은 목록이 커서 마지막에
  inner.appendChild(elx("label", null, "글꼴"));
  const fsel = document.createElement("select");
  fillFontSelect(fsel, "");
  fsel.options[0].textContent = body.font ? `템플릿 기본 (${body.font})` : "템플릿 기본";
  fsel.dataset.styleKey = "font";
  inner.appendChild(fsel);
  d.appendChild(inner);
  wrap.appendChild(d);
}

function optLabel(options, value) {
  const hit = (options || []).find(([v]) => String(v) === String(value));
  return hit ? hit[1] : (value ?? "기본");
}

// 추가 모달의 디자인 그룹에서 값이 채워진 것만 모아 style 객체로.
function collectStyle() {
  const style = {};
  for (const input of $("add-fields").querySelectorAll("[data-style-key]")) {
    const key = input.dataset.styleKey;
    if (input.dataset.styleUse === "checkbox") {
      const cb = input.previousElementSibling;
      if (cb?.checked && input.value) style[key] = input.value;
      continue;
    }
    const v = String(input.value).trim();
    if (v === "") continue;
    style[key] = (input.type === "number" || key === "weight") ? Number(v) : v;
  }
  return Object.keys(style).length ? style : undefined;
}

function collectParams(tpl) {
  const params = {};
  for (const [key, def] of Object.entries(tpl?.params_schema?.properties || {})) {
    const input = $("add-fields").querySelector(`[data-key="${key}"]`);
    if (!input) continue;
    const v = input.value.trim();
    if (key === "sections") {
      const lines = v.split("\n").map((s) => s.trim()).filter(Boolean);
      if (lines.length) params.sections = [{ label: "", lines }];
    } else if (key === "items") {
      params.items = v.split("\n").map((s) => s.trim()).filter(Boolean);
    } else if (def.type === "array") {
      if (v) params[key] = v.split(",").map((x) => Number(x.trim())).filter((x) => !Number.isNaN(x));
    } else if (v === "") {
      // skip empty optional field
    } else if (def.type === "integer" || def.type === "number") {
      params[key] = Number(v);
    } else {
      params[key] = v;
    }
  }
  return params;
}

// where: "end"(순서 끝) | "after"(선택 슬라이드 바로 다음)
async function addSlide(where = "end") {
  const templateId = $("add-type").value;
  if (!state.serviceId) return msg("add-msg", "예배 순서가 없습니다.", true);
  const tpl = state.templates.find((t) => t.id === templateId);
  if (!tpl) return msg("add-msg", "추가할 종류/템플릿을 선택하세요.", true);
  let position; // undefined → 끝에 추가
  if (where === "after") {
    const idx = slides().findIndex((s) => s.id === state.selected);
    if (idx >= 0) position = idx + 1;
  }
  try {
    const res = await callTool("apply_template", {
      template_id: templateId, service_id: state.serviceId,
      params: collectParams(tpl), position, style: collectStyle(),
    });
    await refresh();
    // 마지막 장을 고른다 — 연달아 추가할 때 다음 것이 방금 넣은 것들 **뒤에** 붙는다
    // (첫 장을 고르면 다음 추가분이 방금 넣은 장들 사이에 끼어든다). 라이브러리 가져오기와 같은 규칙.
    const last = res?.slide_ids?.at(-1);
    if (last) { setSingleSelection(last); render(); }
    closeAddSlide();
    toast(`“${tpl.name}” ${res?.slide_ids?.length || 1}장 추가됨`);
  } catch (e) { msg("add-msg", e.message, true); }
}

// ----- 슬라이드 복사 / 붙여넣기 (리스트·타일 멀티셀렉) -----
// 마지막 복사 종류("slide" | "element") — 붙여넣기가 이걸로 라우팅(슬라이드 이동 후에도 유지)
let lastCopyKind = null;
let slideClipboard = [];
function copySelectedSlides() {
  const sel = slides().filter((s) => state.selectedSet.has(s.id));
  if (!sel.length) return;
  slideClipboard = sel.map((s) => ({
    elements: structuredClone(s.elements || []),
    background: s.background ? structuredClone(s.background) : null,
    transition: s.transition || "fade",
  }));
  lastCopyKind = "slide";
  toast(`${sel.length}개 슬라이드 복사됨 · ⌘/Ctrl+V로 붙여넣기`);
}
async function pasteSlides() {
  if (!slideClipboard.length || !state.serviceId) return;
  // 붙여넣기 위치: 선택한 슬라이드 중 마지막 다음(없으면 순서 끝).
  const idxs = slides().map((s, i) => (state.selectedSet.has(s.id) ? i : -1)).filter((i) => i >= 0);
  let pos = idxs.length ? Math.max(...idxs) + 1 : undefined;
  const newIds = [];
  for (const c of slideClipboard) {
    const res = await callTool("add_slide", { service_id: state.serviceId, elements: c.elements, background: c.background, transition: c.transition, position: pos });
    newIds.push(res.slide_id);
    if (pos != null) pos += 1;
  }
  await refresh();
  state.selectedSet = new Set(newIds);
  state.selected = newIds[newIds.length - 1];
  state.anchor = state.selected;
  render();
  toast(`${newIds.length}개 붙여넣음`);
}

// ----- 요소 복사 / 붙여넣기 (디자인 탭에서 요소 선택 후) -----
let elementClipboard = [];
function copyElement() {
  const sel = [...state.editElSet].map((i) => els()[i]).filter(Boolean);
  if (!sel.length) return;
  elementClipboard = sel.map((el) => structuredClone(el));
  lastCopyKind = "element";
  toast(`요소 ${sel.length}개 복사됨 · ⌘/Ctrl+V로 붙여넣기`);
}
async function pasteElement() {
  if (!elementClipboard.length) return;
  const slide = selectedSlide();
  if (!slide) return;
  const base = (slide.elements || []).length;
  const copies = elementClipboard.map((el) => {
    const c = structuredClone(el);
    c.x = clamp01((c.x ?? 0.4) + 0.03);   // 살짝 옮겨 겹치지 않게
    c.y = clamp01((c.y ?? 0.4) + 0.03);
    return c;
  });
  slide.elements = [...(slide.elements || []), ...copies];
  await commitEls();
  selectEls(copies.map((_, k) => base + k));
  toast(`요소 ${copies.length}개 붙여넣음`);
}

// ---------- inspector (우측 패널 = 슬라이드 속성) ----------
function renderInspector() {
  const slide = selectedSlide();
  const empty = $("inspect-empty"), body = $("inspect-body");
  if (!slide) { empty.hidden = false; body.hidden = true; return; }
  empty.hidden = true; body.hidden = false;
  renderLastEdit(slide);
  $("insp-bg-type").value = slide.background?.type || "theme";
  renderBgFields(slide.background);
  // 여러 장을 골라 뒀으면 배경은 그 전체에 함께 적용된다(가사 여러 장 = 같은 배경 영상).
  const n = state.editingTemplate ? 1 : state.selectedSet.size;
  const multi = $("insp-bg-multi");
  if (multi) { multi.hidden = n <= 1; multi.textContent = `선택한 ${n}장에 함께 적용됩니다`; }
  const save = $("insp-save");
  if (save) save.textContent = n > 1 ? `${n}장에 배경 적용` : "배경 저장";
  const pick = $("bg-pick-btn");
  if (pick) pick.hidden = !!state.editingTemplate;   // 템플릿 초안엔 예배 배경 목록이 없다
  renderStyleCopy(n);
  // 발표에서 숨기기 — 순서 목록의 ◉/⊘ 버튼과 같은 동작(템플릿 초안엔 해당 없음)
  const hide = $("insp-hidden");
  const row = hide?.closest(".insp-hide-row");
  if (row) row.hidden = !!state.editingTemplate;
  if (hide) { hide.checked = !!slide.hidden; hide.onchange = () => toggleHidden(slide.id); }
  renderMissing(slide);
}

// 이 장이 쓰는 파일 중 지워진 것(영상·음원 자동 정리 — 4주) — 편집기에만 알린다. 발표 화면은 아무것도 그리지 않는다(없는 배경 = 이전 배경 그대로).
const KIND_NAME = { video: "영상", audio: "음원", image: "이미지" };
async function renderMissing(slide) {
  const box = $("insp-missing");
  if (!box) return;
  if (!canMedia() || state.editingTemplate) { box.hidden = true; return; }
  const urls = [slide.background?.url, ...(slide.elements || []).map((e) => e?.url)].filter(Boolean);
  if (!urls.length) { box.hidden = true; return; }
  let gone = [];
  try { gone = await mlib.deletedAmong(urls); } catch { box.hidden = true; return; }
  if (selectedSlide()?.id !== slide.id) return;   // 그사이 다른 장
  if (!gone.length) { box.hidden = true; return; }
  const kinds = {};
  for (const g of gone) kinds[g.kind] = (kinds[g.kind] || 0) + 1;
  const what = Object.entries(kinds).map(([k, n]) => `${KIND_NAME[k] || "파일"} ${n}개`).join(" · ");
  box.textContent = `이 장의 ${what}: 4주 동안 쓰지 않아 지워졌습니다 — 다시 쓰려면 새로 올려 주세요(발표 화면엔 아무것도 나오지 않습니다).`;
  box.hidden = false;
}

const BG_FIELDS = {
  theme: [],
  color: [["value", "색 (#hex)", "color:#1a1a2e"]],
  gradient: [["from", "시작색", "color:#1a1a2e"], ["to", "끝색", "color:#16213e"], ["angle", "각도", "number:135"]],
  image: [["url", "이미지 URL", "text"], ["overlay_dim", "어둡게(0~1)", "number:0.35"]],
  video: [["url", "영상 URL", "text"], ["loop", "반복", "check:1"], ["muted", "음소거", "check:1"], ["overlay_dim", "어둡게(0~1)", "number:0.4"]],
};

function renderBgFields(bg) {
  const type = $("insp-bg-type").value;
  const wrap = $("insp-bg-fields");
  wrap.innerHTML = "";
  // 라이브 미리보기(저장 X) — 드래그 중 즉시 반영
  const preview = () => { const s = selectedSlide(); if (s) { s.background = buildBackground(); renderPreview(); } };
  for (const [key, label, kind] of BG_FIELDS[type] || []) {
    const l = document.createElement("label"); l.textContent = label; wrap.appendChild(l);
    let input;
    if (kind.startsWith("check")) { input = document.createElement("input"); input.type = "checkbox"; input.checked = bg ? bg[key] !== false : kind.endsWith("1"); }
    else if (kind.startsWith("color")) { input = document.createElement("input"); input.type = "color"; input.value = bg?.[key] || kind.split(":")[1]; }
    else { input = document.createElement("input"); input.type = kind.startsWith("number") ? "number" : "text"; input.value = bg?.[key] ?? (kind.includes(":") ? kind.split(":")[1] : ""); }
    input.id = "bg-" + key;
    if (input.type !== "text") input.addEventListener("input", preview);   // 색/숫자/체크: 라이브 미리보기
    input.addEventListener("change", () => saveInspector());               // 확정 시 즉시 저장·적용
    wrap.appendChild(input);
    // 색 입력엔 팔레트 스와치(이 예배 색 + 최근 색)
    if (kind.startsWith("color")) {
      const sw = colorSwatches(bg?.[key], (hex) => { input.value = hex; preview(); saveInspector(); });
      if (sw) wrap.appendChild(sw);
    }
  }
  renderBgListen(type === "video" ? bg : null);
  if (type === "image" || type === "video") {
    const file = document.createElement("input");
    file.type = "file"; file.accept = type === "video" ? "video/*" : "image/*";
    file.onchange = async () => {
      if (!file.files[0]) return;
      msg("insp-msg", "업로드 중…");
      try { const { url } = await uploadFile(file.files[0]); $("bg-url").value = url; msg("insp-msg", "업로드 완료"); await saveInspector(); }
      catch (e) { msg("insp-msg", e.message, true); }
    };
    wrap.appendChild(file);
    const slideId = selectedSlide()?.id;
    const pick = mediaPickButton(type === "video" ? "올린 영상에서 고르기" : "올린 이미지에서 고르기", [type], async (got) => {
      if (selectedSlide()?.id !== slideId || !$("bg-url")) return;   // 그사이 다른 장을 골랐다
      $("bg-url").value = got.url; msg("insp-msg", `“${got.label}” 다시 씀`); await saveInspector();
    });
    if (pick) wrap.appendChild(pick);
    const url = bg?.url;
    if (canMedia() && url && /^\/uploads\//.test(url)) {
      const keep = elx("div", "media-keep-inline");
      keep.dataset.keepUrl = url; keep.hidden = true;
      wrap.appendChild(keep);
      mlib.fillKeep(wrap);
    }
  }
}

// 소리 켠 배경 영상 미리 듣기(2026-12-21 오너 결정) — 캔버스는 늘 음소거라 배경 소리를 들어 볼 곳이 여기(와 사운드 탭)뿐이다.
// 영상 요소의 플레이바와 같은 규칙: 한 번에 하나(pbStartPreview) · 누를 때만 · 장을 바꾸거나 탭을 떠나거나 발표로 가면 멈춘다. 구간은 없다(▶/⏸ + 위치).
let bgListenSlide = null;
function renderBgListen(bg) {
  const slide = selectedSlide();
  const url = bg?.type === "video" && bg.url && bg.muted === false && !state.editingTemplate ? bg.url : null;
  pbReleaseExcept(url ? [`bgv:${url}`] : [], "bgv");
  if (slide?.id !== bgListenSlide) {   // 다른 장으로 — 같은 배경이라도 듣던 것은 멈춘다
    bgListenSlide = slide?.id ?? null;
    for (const [k, m] of pbMedia) if (k.startsWith("bgv:")) m.pause();
  }
  if (!url) return;
  const wrap = $("insp-bg-fields");
  wrap.appendChild(elx("div", "pb-label", "미리 듣기"));
  const m = pbMediaFor("bgv", url, url);
  const box = elx("div", "pb-wrap bg-listen");
  box.appendChild(m);
  box.appendChild(createPlayBar({ media: m, ranged: false, label: "배경 영상 미리 듣기", onPlay: (x) => pbStartPreview(x, null) }));
  wrap.appendChild(box);
  wrap.appendChild(elx("p", "hint muted", "캔버스는 음소거입니다. ▶는 이 기기에서 소리와 함께 틀어 봅니다(발표 화면과 무관)."));
}

function buildBackground() {
  const type = $("insp-bg-type").value;
  const g = (k) => $("bg-" + k);
  if (type === "theme") return null;
  if (type === "color") return { type, value: g("value").value };
  if (type === "gradient") return { type, from: g("from").value, to: g("to").value, angle: +g("angle").value };
  if (type === "image") return { type, url: g("url").value, fit: "cover", overlay_dim: +g("overlay_dim").value };
  if (type === "video") return { type, url: g("url").value, loop: g("loop").checked, muted: g("muted").checked, overlay_dim: +g("overlay_dim").value };
  return null;
}

async function saveInspector() {
  const slide = selectedSlide();
  if (!slide) return;
  try {
    const bg = buildBackground();
    if (bg?.type === "color") pushRecentColor(bg.value);
    else if (bg?.type === "gradient") { pushRecentColor(bg.from); pushRecentColor(bg.to); }
    if (state.editingTemplate) {
      slide.background = bg;
      renderPreview();
    } else {
      // 여러 장을 선택해 뒀으면 그 전체에 같은 배경(= 가사 여러 장에 같은 배경 영상).
      const ids = bgTargetIds();
      await setBackgrounds(ids, bg);
      msg("insp-msg", ids.length > 1 ? `${ids.length}장에 배경 적용됨` : "배경 적용됨");
      return;
    }
    msg("insp-msg", "배경 적용됨");
  } catch (e) { msg("insp-msg", e.message, true); }
}

// ---------- 서식 복사기 ----------
// 가사 한 장을 캔버스에서 원하는 대로 꾸민 뒤(위치·글꼴·크기), 나머지 장에 같은 서식을 입힌다.
// 내용은 그대로 두고 서식만 복사되므로 장마다 다시 만질 필요가 없다.
// "복사 → 붙이기" 2단계인 이유: 대상을 ⌘클릭으로 고르면 그 순간 현재 슬라이드가 바뀌어서,
// 한 단계로 하면 원본이 마지막에 클릭한 대상으로 슬쩍 바뀌어 버린다.
function styleSourceId() {
  const id = state.styleSource;
  return id && slides().some((s) => s.id === id) ? id : null;
}

function renderStyleCopy() {
  const box = document.querySelector(".insp-style-copy");
  const btn = $("style-copy-btn"), hint = $("style-copy-hint");
  if (!box || !btn) return;
  if (state.editingTemplate) { box.hidden = true; return; }
  box.hidden = false;
  const src = styleSourceId();
  const total = slides().length;
  if (!src) {
    btn.textContent = "이 서식 복사";
    btn.disabled = total <= 1 || !state.selected;
    hint.textContent = total > 1
      ? "이 슬라이드처럼 꾸민 뒤 눌러 두고, 대상 슬라이드를 골라 붙여넣으세요."
      : "서식을 옮길 다른 슬라이드가 없습니다.";
    return;
  }
  const srcNo = slides().findIndex((s) => s.id === src) + 1;
  const targets = [...state.selectedSet].filter((id) => id !== src);
  btn.disabled = false;
  if (targets.length) {
    btn.textContent = `${targets.length}장에 서식 붙이기`;
    hint.textContent = `원본 ${srcNo}번 · 선택한 ${targets.length}장의 같은 요소에 글꼴·크기·색·정렬·위치가 복사됩니다.`;
  } else {
    btn.textContent = "나머지 전체에 붙이기";
    hint.textContent = `원본 ${srcNo}번 · 대상을 골라두면 그 장들만. 지금 누르면 나머지 ${total - 1}장에 적용됩니다.`;
  }
  const cancel = elx("button", "mini style-src-cancel", "복사 취소");
  cancel.onclick = () => { state.styleSource = null; render(); };
  hint.appendChild(cancel);
}

async function copyStyleToOthers() {
  const src = styleSourceId();
  // 1단계: 원본 지정
  if (!src) {
    if (!state.selected) return;
    state.styleSource = state.selected;
    render();
    toast("서식 복사됨 · 대상 슬라이드를 고르고 “붙이기”를 누르세요");
    return;
  }
  // 2단계: 붙이기
  const picked = [...state.selectedSet].filter((id) => id !== src);
  const targets = picked.length ? picked : slides().map((s) => s.id).filter((id) => id !== src);
  if (!targets.length) { toast("붙일 다른 슬라이드가 없습니다"); return; }
  if (!picked.length && !(await ui.confirm({
    title: `나머지 ${targets.length}장 전체에 이 서식을 붙일까요?`,
    message: "내용은 그대로, 같은 역할의 요소만 글꼴·크기·색·정렬·위치가 바뀝니다. 실행 취소(↶)로 되돌릴 수 있습니다.",
    confirmText: `${targets.length}장에 붙이기`,
  }))) return;
  // 서버(copy_slide_style)와 같은 함수로 먼저 입혀 그린다 — 짝이 하나도 없는 장은 서버도 쓰지 않는다.
  const srcEls = structuredClone(slideById(src)?.elements || []);
  for (const id of targets) {
    const t = slideById(id);
    if (!t) continue;
    const r = copyStyleElements(srcEls, t.elements || []);
    if (r.hits) t.elements = r.elements;
  }
  const job = sendWrite("서식 붙이기", async () => {
    const sent = snapshotSlides(targets);
    const r = await callTool("copy_slide_style", { source_slide_id: src, target_slide_ids: targets });
    await settleWrite(r.revs, sent);
    toast(r.elements ? `${r.slides}장에 서식 적용됨 (요소 ${r.elements}개)` : `짝이 맞는 요소가 없어 바뀐 게 없습니다`);
  });
  render();
  await job;
}

// 배경을 적용할 슬라이드들 — 멀티셀렉이면 선택 전체, 아니면 현재 한 장.
function bgTargetIds() {
  const sel = [...state.selectedSet];
  return sel.length > 1 ? sel : [state.selected].filter(Boolean);
}

// 배경을 여러 슬라이드에 한 번에 적용(배경 고르기 모달·라이브러리에서 사용).
async function applyBackgroundTo(ids, bg) {
  if (!ids.length) { toast("슬라이드를 먼저 선택하세요"); return; }
  await setBackgrounds(ids, bg);
  toast(ids.length > 1 ? `${ids.length}장에 배경 적용됨` : "배경 적용됨");
}
// 배경 바꾸기 — 먼저 그리고, 여러 장이면 도구 한 번(한 트랜잭션 · 하나라도 남이 먼저 고쳤으면 아무것도 안 바뀜).
function setBackgrounds(ids, bg) {
  const targets = ids.filter((id) => slideById(id));
  if (!targets.length) return Promise.resolve();
  for (const id of targets) slideById(id).background = bg ? structuredClone(bg) : null;
  const job = sendWrite("배경 적용", async () => {
    const sent = snapshotSlides(targets);
    const r = await callTool("set_slide_background", { slide_ids: targets, background: bg, base_revs: revsOf(targets) });
    await settleWrite(r.revs, sent);
  });
  render();
  return job;
}

// ---------- mutations ----------
// 지우기·숨기기는 **여러 장이어도 도구 한 번**(slide_ids + base_revs — 한 트랜잭션 · 알림 한 번). 예전엔 장마다
// 따로 불러 50장 숨기기 = 요청 50번 · 알림 50번(다른 화면마다 예배 전체를 50번 다시 읽음)이었고, 50장 지우기는
// 한 장 지울 때마다 뒤의 장 자리를 다시 써서 행 쓰기가 1만 4천이었다.
function removeSlide(id) { return removeSlides([id]); }
function removeSlides(ids) {
  const targets = ids.filter((id) => slideById(id));
  if (!targets.length) return Promise.resolve();
  const firstIdx = slides().findIndex((s) => targets.includes(s.id));
  const base_revs = revsOf(targets);
  const gone = new Set(targets);
  state.service.slides = slides().filter((s) => !gone.has(s.id));
  if (gone.has(state.styleSource)) state.styleSource = null;
  fixSelection(Math.max(0, firstIdx));   // 지운 자리의 다음 장을 고른다
  const job = sendWrite("삭제", async () => {
    await callTool("remove_slide", { slide_ids: targets, base_revs });
    undoLog.observe(slides(), new Set());   // 지운 장은 callTool이 알려 둔 것(noteCall)으로 기록된다
    updateUndoButtons();
  });
  render();
  return job;
}
// 여러 장 동작의 입구 — 모두 **id 목록**을 받고, 화면을 먼저 바꾼 뒤 도구를 한 번 부른다(실패하면 최신으로 되돌림).
//   setHidden(ids, hidden) · removeSlides(ids) · setBackgrounds(ids, bg) · reorderTo(newIds) · 같은 요소 고치기는 commitEls(fields).
//   선택(state.selectedSet)을 어떻게 만들든(⌘/Shift 클릭 · 터치 선택 모드) 이 함수들에 id만 넘기면 된다.
// 발표에서 숨김/보임 — 이미 그런 장은 안 보낸다. 돌려주는 약속은 서버가 받아 준 뒤 끝난다.
function setHidden(ids, hidden) {
  const next = !!hidden;
  const targets = ids.filter((sid) => { const s = slideById(sid); return s && !!s.hidden !== next; });
  for (const sid of targets) slideById(sid).hidden = next ? 1 : 0;
  const job = !targets.length ? Promise.resolve() : sendWrite(next ? "숨기기" : "보이기", async () => {
    const sent = snapshotSlides(targets);
    const r = await callTool("set_slide_hidden", { slide_ids: targets, hidden: next, base_revs: revsOf(targets) });
    await settleWrite(r.revs, sent);
  });
  render();   // 요청을 먼저 보내고 그린다(queueWrite)
  return job;
}
// 목록의 ◉ — 그 장의 반대로. 멀티셀렉이면 선택 전체에 적용.
function toggleHidden(id) {
  const targetIds = state.selectedSet.has(id) && state.selectedSet.size > 1 ? [...state.selectedSet] : [id];
  const cur = slideById(id);
  if (!cur) return Promise.resolve();
  const next = !cur.hidden;
  const job = setHidden(targetIds, next);
  toast(next ? `${targetIds.length}개 숨김(발표에서 건너뜀)` : `${targetIds.length}개 다시 보임`);
  return job;
}
async function deleteSelected() {
  const ids = [...state.selectedSet];
  if (!ids.length) return;
  if (ids.length > 1 && !(await askRemoveMany(ids.length))) return;
  state.anchor = null;
  await removeSlides(ids);
}
// 예배 정보 입력창(새로 만들기·고치기 공용) — 예전엔 브라우저 입력창을 세 번 띄웠다.
function serviceFields({ title, date, worship_part }) {
  return [
    { name: "title", label: "예배 제목", value: title, maxLength: 120 },
    { name: "date", label: "날짜", type: "date", value: date,
      validate: (v) => (isValidDay(v.trim()) ? "" : "실제 있는 날짜를 YYYY-MM-DD 모양으로 넣으세요(예: 2030-12-22).") },
    { name: "worship_part", label: "예배부", value: worship_part, placeholder: "1부 · 2부 · 연합", required: false, maxLength: 40 },
  ];
}
async function newService() {
  const v = await ui.form({ title: "새 예배 만들기", confirmText: "만들기",
    fields: serviceFields({ title: "주일 예배", date: new Date().toISOString().slice(0, 10), worship_part: "1부" }) });
  if (!v) return;
  const { service_id } = await callTool("create_service", { title: v.title.trim(), date: v.date.trim(), worship_part: v.worship_part.trim() || "1부" });
  await loadServices(service_id);
}

// 현재 예배 정보(이름·날짜·부) 수정 — 새로 만들지 않고 기존 것을 고친다.
async function editService() {
  const s = state.service;
  if (!s) return;
  const v = await ui.form({ title: "예배 정보 고치기", confirmText: "저장", fields: serviceFields(s) });
  if (!v) return;
  const fields = { title: v.title.trim(), date: v.date.trim(), worship_part: v.worship_part.trim() };
  await callTool("update_service", { service_id: state.serviceId, fields, base_rev: state.service?.rev });
  await loadServices(state.serviceId);
  toast("예배 정보 수정됨");
}

// 현재 예배 순서 삭제(슬라이드 전부 함께). 되돌릴 수 없어 확인 후 진행.
async function deleteService() {
  const s = state.service;
  if (!s) return;
  if (!(await ui.confirm({
    title: `예배 “${s.title}”을(를) 지울까요?`,
    message: `${s.date} ${s.worship_part || ""} · 슬라이드 ${(s.slides || []).length}장이 모두 함께 지워집니다. 실행 취소로도 되살릴 수 없습니다.`,
    confirmText: "예배 지우기", danger: true,
  }))) return;
  await callTool("delete_service", { service_id: state.serviceId });
  state.serviceId = null;
  state.service = null;
  await loadServices();   // 남은 예배 선택(없으면 빈 화면)
  toast("예배 순서 삭제됨");
}

// 가져오기·복제·되살리기에서 없는 날짜(예: 2027-02-30)를 오늘로 바꿨을 때 알리는 글
const dateReplacedText = (d) => `예배 날짜 ${d.from}는 없는 날짜라 ${d.to}로 바꿨습니다 — 예배 정보에서 고쳐 주세요`;
// 다른 이름으로 저장 — 현재 예배 전체(슬라이드·테마 포함)를 복제해 새 예배로.
async function duplicateService() {
  const s = state.service;
  if (!s) return;
  const title = await ui.prompt({ title: "다른 이름으로 저장", message: "이 예배 전체(슬라이드·테마)를 새 예배로 복제합니다.",
    label: "새 제목", value: `${s.title} (사본)`, confirmText: "저장", maxLength: 120 });
  if (title == null) return;
  const { service_id, date_replaced } = await callTool("duplicate_service", { service_id: state.serviceId, title: title || undefined });
  await loadServices(service_id);
  toast(date_replaced ? `다른 이름으로 저장됨 — ${dateReplacedText(date_replaced)}` : "다른 이름으로 저장됨");
}
// ---- 발표 넘기기를 빠르게(2026-12-07) ----
// ① 같은 브라우저(같은 컴퓨터·같은 프로필)의 발표 창에는 BroadcastChannel로 **바로** 알린다 — 발표 창이 서버를 기다리지 않고 넘기고,
//    서버가 돌려보내는 같은 명령(origin·nonce)은 이미 넘긴 것으로 본다(presenter.js). 서버에도 그대로 보낸다(원본은 서버).
//    넘길 수 있는 사람(canDrive)만 · 같은 예배를 이어 넘길 때만(예배를 바꾸는 present_start는 서버를 거친다).
// ② 서버에는 HTTP 요청 대신 **이미 열린 WebSocket**으로 보낸다(서버가 "hello"로 알려 준 연결에서만 — 설치판·예전 서버는 HTTP).
//    소켓이 없거나·다시 붙는 중이거나·답이 늦으면(WS_CALL_MS) HTTP로 다시 보낸다 — 같은 nonce라 서버가 두 번 적용하지 않는다.
const presentBc = (() => { try { return new BroadcastChannel("lyra-present"); } catch { return null; } })();
// 같은 브라우저 발표 창의 재생 위치(media-state)도 이 채널로 바로 온다(서버로도 온다 — seq로 한 번만).
// 이 브라우저에 그 세션의 발표 창이 있는지 = 최근(10초) 같은 브라우저 직통으로 위치 알림을 받았는지.
// 직통 명령을 보냈다는 것만으로는 받는 창이 있는지 모른다(휴대폰 리모컨 · 발표 창이 다른 PC인 편집기).
let bcPresenterAt = 0;
const BC_PRESENTER_MS = 10000;
if (presentBc) presentBc.onmessage = (e) => {
  if (e.data?.type !== "media-state") return;
  if ((e.data.session || DEFAULT_SESSION) === present.session) bcPresenterAt = Date.now();
  onMediaState(e.data);
};

// ---- 발표 중 실시간 플레이바(재생 구간 2단계 · 2026-12-20) ----
// 따라가는 세션의 발표 화면이 영상·사운드 트랙을 틀고 있으면 상단바 아래에 위치·길이·▶/⏸·끌어 옮기기(client/editor/live-media.js).
// 조작 = present_media — 같은 브라우저 발표 창엔 BroadcastChannel로 바로, 서버로는 소켓(없으면 HTTP) — 다른 기기의 발표 화면까지.
// 발표 화면이 같은 명령을 두 번 받아도(origin·nonce) 한 번만 적용한다. 검토자는 볼 수만 있다(서버도 FORBIDDEN).
var liveMedia = null;
function onMediaState(m) {
  if ((m.session || DEFAULT_SESSION) !== present.session) return;
  // 세션이 다른 예배로 바뀌는 순간의 옛 알림은 버린다(배경 키는 주소뿐이라 같은 배경이면 캔버스를 움직일 수 있었다)
  if (m.service_id && present.service_id && m.service_id !== present.service_id) return;
  liveMedia?.onState(m);
}
async function sendMediaCmd(op, key, t) {
  const nonce = ++presentNonce;
  const args = { session: present.session, op, key, ...(op === "seek" ? { t } : {}), nonce };
  let posted = false;
  if (presentBc && canDriveKnown()) { try { presentBc.postMessage({ type: "media", ...args, origin: CLIENT_ID }); posted = true; } catch {} }
  try { await sendPresent("present_media", args); }
  catch (e) {
    // 같은 브라우저 발표 창은 이미 옮겼다(재생 위치는 서버 상태가 아니라 되돌릴 기준이 없다) → 다른 기기와 갈렸다고 알린다
    const split = posted && Date.now() - bcPresenterAt < BC_PRESENTER_MS ? "이 컴퓨터의 발표 창만 바뀌었습니다 — 다른 기기의 발표 화면은 그대로입니다." : "";
    if (login.deadline != null && isAuthLost(e, login.deadline)) {
      loginAdvanceFailed();
      if (split) ui.toast(`${split} 위쪽 띠의 [다시 로그인]을 누르세요.`, { kind: "error" });
      return;
    }
    if (e.code === "NOT_FOUND") { sessionGone(present.session); return; }
    ui.toast(split ? `${split} (${e.message})` : `발표 화면에 보내지 못했습니다 — ${e.message}`, { kind: "error" });
  }
}
function initLiveMedia() {
  const root = $("live-media");
  if (!root || liveMedia) return;
  liveMedia = createLiveMedia({ root, send: sendMediaCmd, canDrive: () => canDrive(), onLayout: syncTopbarHeight,
    presentIndex: () => (present.live ? present.index : null), onUpdate: followPreview });
  liveMedia.setLive(present.live);
}
// ---- 캔버스 미리보기가 발표 화면을 따라간다(2026-12-21 오너 요청) ----
// 편집기가 지금 발표 중인 그 장(같은 예배·같은 장)을 보여 주면, 가운데 캔버스(휴대폰·아이패드 편집 화면도 같은 #preview)의
// 영상 요소·소리 켠 배경 영상이 발표 화면이 알린 위치·재생/멈춤을 따른다 — 이 편집기에서 옮겼든, 다른 편집기·리모컨·present_media든.
// 새 서버 요청 없음: 이미 받는 media-state(liveMedia.snapshot())만 쓴다. 0.5초(DRIFT_S) 넘게 어긋날 때만 옮긴다(흔들림 없게).
// 다른 장을 보거나 발표가 끝나면 손을 뗀다(멈춰 두었으면 다시 튼다 — 평소처럼 저절로 반복 재생).
// 오른쪽 패널의 플레이바 미리보기(.pb-video — #preview 밖)는 건드리지 않는다. 캔버스는 늘 음소거(편집기는 소리를 내지 않는다).
var DRIFT_S = 0.5;
var FOLLOW_SETTLE_MS = 2000;   // 따라가려고 옮긴 뒤 재생이 다시 시작되고 이만큼은 또 옮기지 않는다(느린 망에서 정지 화면만 바뀌던 것)
function followPreview() {
  const prev = $("preview");
  if (!prev) return;
  const vids = [...prev.querySelectorAll(":scope > .layer-elements video.el-video, :scope > .layer-bg video.bg-video")];
  const slide = selectedSlide();
  // 캔버스가 바로 그 장을 그리고 있을 때만(리스트 보기) — 타일 보기에선 숨은 #preview에 예전 장이 남아 있다
  const shows = slide && state.mode === "list" && prev.dataset.slideId === slide.id;
  const items = shows && presentingSlideId() === slide.id ? (liveMedia?.snapshot() || []) : [];
  let n = 0;
  for (const v of vids) {
    v.muted = true;   // 소리 켠 배경 영상도 캔버스에서는 소리 없이(소리는 발표 화면에서만)
    const key = v.classList.contains("bg-video") ? `bg:${v.getAttribute("src") || ""}` : `v:${slide?.id}:${n++}`;
    const it = items.find((x) => x.key === key);
    if (!it) { unfollowVideo(v); continue; }
    followVideo(v, it);
  }
}
// 발표 화면이 아직 예전 데이터를 틀고 있는가(발표 중 구간·주소를 고친 직후 — 발표 화면이 다시 그릴 때까지 0.5~2초).
// 그때 옛 위치로 옮기면 캔버스 자신의 구간이 곧바로 되돌려 두 위치를 오갔다 → 알림이 캔버스와 같아질 때까지 기다린다.
function staleReport(v, it) {
  const g = v._range;
  const start = g ? g.start : 0, end = g?.end ?? null;
  if (Math.abs((it.start || 0) - start) > 0.05) return true;
  if ((it.end == null) !== (end == null) || (end != null && Math.abs(it.end - end) > 0.05)) return true;
  // 주소를 바꿨으면 길이가 다르다(같은 길이면 옮겨도 오가지 않는다)
  if (it.d != null && Number.isFinite(v.duration) && v.duration > 0 && Math.abs(it.d - v.duration) > 0.25) return true;
  return false;
}
function followVideo(v, it) {
  if (!v._liveFollow) {
    v._liveFollow = true;
    v.dataset.liveFollow = "1";
    // 새로 그린 영상(요소를 고치면 다시 만든다)은 위치를 알게 되는 대로 바로 맞춘다 — 다음 틱(200ms)까지 0초에서 돌지 않게
    if (v.readyState < 1) v.addEventListener("loadedmetadata", () => followPreview(), { once: true });
  }
  if (it.paused && !v.paused) v.pause();
  const play = () => { if (!it.paused && v.paused) v.play?.().catch(() => {}); };
  if (v.readyState < 1 || v.seeking || it.t == null) { if (v.readyState >= 1) play(); return; }
  if (staleReport(v, it)) { play(); return; }
  const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : (it.d || Infinity);
  const g = v._range;
  const lo = g ? g.start : 0;
  const hi = Math.min(g?.end ?? d, d);
  const t = Math.max(lo, Math.min(it.t, hi - 0.05));
  // 재생 중 알림 사이를 이어 그린 값이 구간 끝에 걸려 있으면(반복이 처음으로 돌아가는 틈) 옮기지 않는다 — 다음 알림이 정답을 준다
  const atEdge = !it.paused && it.t >= hi - 0.06;
  // 옮긴 뒤 아직 받는 중이거나(재생이 다시 안 됨) 재생된 지 2초가 안 됐으면, 재생 중에는 다시 옮기지 않는다 — 멈춤은 바로 맞춘다
  // 단, 발표 화면 쪽이 뛰었으면(누가 옮김 — 옮긴 때부터 흐른 시간으로 짐작한 자리와 1초 넘게 다름) 바로 따른다
  const h = v._followHold;
  const jumped = h && Math.abs(it.t - (h.t + (Date.now() - h.at) / 1000)) > 1;
  const settling = !it.paused && h && !jumped && (h.until == null || Date.now() < h.until);
  if (!atEdge && !settling && Math.abs(v.currentTime - t) > DRIFT_S) {
    try { v.currentTime = t; } catch {}
    // 받아진 때(seeked인데 이어 틀 만큼 있음 · canplay · playing) 부터 2초 — 버퍼링 중에 다시 쫓아가지 않는다
    const hold = v._followHold = { until: null, t, at: Date.now() };
    const settle = () => {
      if (v._followHold !== hold || hold.until != null || v.seeking || v.readyState < 3) return;
      hold.until = Date.now() + FOLLOW_SETTLE_MS;
      for (const ev of ["seeked", "canplay", "playing"]) v.removeEventListener(ev, settle);
    };
    for (const ev of ["seeked", "canplay", "playing"]) v.addEventListener(ev, settle);
    setTimeout(() => { if (v._followHold === hold && hold.until == null) hold.until = Date.now(); }, 8000);   // 영영 안 받아지면 풀기
  }
  play();
}
function unfollowVideo(v) {
  if (!v._liveFollow) return;
  v._liveFollow = false;
  v._followHold = null;
  delete v.dataset.liveFollow;
  // 평소 미리보기 = 저절로 재생. 반복 없는 구간이 끝나 멈춘 것은 그대로(그건 ended가 아니라 pause라 따로 본다)
  const g = v._range;
  if (g?.end != null && !g.loop && v.currentTime >= g.end - 0.05) return;
  if (v.paused && !v.ended) v.play?.().catch(() => {});
}
const WS_CALL_MS = 1500;
let presentNonce = 0, wsCallSeq = 0, wsToolNames = new Set();
const wsCalls = new Map();   // id → { ws, done(m), timer }
function wsTool(name, args) {
  const ws = presenceWs;
  if (!ws || ws.readyState !== 1 || !wsToolNames.has(name)) return null;
  return new Promise((resolve, reject) => {
    const id = ++wsCallSeq;
    const fallback = () => reject(Object.assign(new Error("소켓 응답 없음"), { code: "WS_FALLBACK" }));
    const timer = setTimeout(() => { wsCalls.delete(id); fallback(); }, WS_CALL_MS);
    wsCalls.set(id, { ws, timer, fallback, done: (m) => m.ok ? resolve(m.result) : reject(Object.assign(new Error(m.error || `${name} 실패`), { code: m.code })) });
    try { ws.send(JSON.stringify({ type: "tool", id, name, args })); }
    catch { clearTimeout(timer); wsCalls.delete(id); fallback(); }
  });
}
function settleWsCall(m) {
  const c = wsCalls.get(m.id);
  if (!c) return;
  clearTimeout(c.timer); wsCalls.delete(m.id);
  c.done(m);
}
function failWsCalls(ws) {
  for (const [id, c] of wsCalls) if (c.ws === ws) { clearTimeout(c.timer); wsCalls.delete(id); c.fallback(); }
}
// 소켓으로 보내고, 못 보내거나 답이 늦으면 HTTP로(같은 인자·같은 nonce). 서버가 거절한 것(FORBIDDEN·NOT_FOUND 등)은 다시 보내지 않는다.
// AUTH_EXPIRED = 소켓을 연 로그인(Access)이 만료됐다 → 이 소켓으로는 더 보내지 않고 HTTP로(HTTP는 Access를 다시 거친다).
async function sendPresent(name, args) {
  const viaWs = wsTool(name, args);
  let wsExpired = false;
  if (viaWs) {
    try { return await viaWs; }
    catch (e) {
      if (e.code === "AUTH_EXPIRED") { wsToolNames = new Set(); wsExpired = true; }
      else if (e.code !== "WS_FALLBACK") throw e;
    }
  }
  try { return await callTool(name, args); }
  catch (e) {
    // 소켓이 "로그인 만료"라 했고 HTTP도 닿지 않았다(Access가 로그인 화면으로 돌림) = 로그인이 끝났다 — 조용히 실패하지 않고 띠로 알린다.
    if (wsExpired && (e.code === "NETWORK" || e.code === "AUTH_LOST")) { e.code = "AUTH_LOST"; loginLost(e); }
    throw e;
  }
}
// 서버가 보고 거절한 오류인가(4xx · 소켓의 거절 답) — 연결 실패(fetch가 던짐 · 소켓 응답 없음)와 가른다.
function serverRefused(e) {
  if (typeof e?.status === "number") return e.status >= 400 && e.status < 500 && e.status !== 401;   // 401 = 로그인 끝남(isAuthLost와 같게)
  return typeof e?.code === "string" && !["WS_FALLBACK", "AUTH_EXPIRED", "AUTH_LOST", "NETWORK", "ERROR"].includes(e.code);
}
// 휴대폰 잠금을 풀거나 노트북이 깨어나면, 죽은 소켓이 한동안 "열림"으로 남는다(iOS 사파리 · 잠든 노트북) —
// 그 소켓으로 넘기면 WS_CALL_MS(1.5초)를 기다린 뒤에야 HTTP로 간다. 숨어 있던 시간이 RESUME_RECONNECT_MS를 넘었으면
// 소켓 넘기기를 끄고(HTTP로) 새로 붙는다 — 새 연결의 "hello"가 오면 다시 소켓으로.
const RESUME_RECONNECT_MS = 5000;
let hiddenAt = document.visibilityState === "hidden" ? Date.now() : null;
function reconnectPresentWs() {
  const old = presenceWs;
  wsToolNames = new Set();
  if (!old) return;   // 이미 끊겨 다시 붙는 중
  presenceWs = null; sentPresence = "";
  old.onclose = null; old.onmessage = null;
  failWsCalls(old);
  try { old.close(); } catch {}
  connectPresentWs();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
  const away = hiddenAt == null ? 0 : Date.now() - hiddenAt;
  hiddenAt = null;
  if (away >= RESUME_RECONNECT_MS) reconnectPresentWs();
});
window.addEventListener("pageshow", (e) => { if (e.persisted) reconnectPresentWs(); });   // 뒤로·앞으로 캐시에서 돌아옴
window.addEventListener("online", () => reconnectPresentWs());
async function presentIndex(i) {
  stopTrackPreview();   // 발표로 넘길 때 편집기 미리보기 소리가 같은 스피커로 섞이지 않게
  // 이 기기가 따라가는 세션(휴대폰 리모컨 · 📺 발표로 보내기 · 두 번 탭)만 넘긴다.
  // 그 세션의 발표 화면이 다른 예배를 보여 주고 있으면 확인을 받은 뒤 이 예배로 새로 시작(present_start).
  if (present.session !== DEFAULT_SESSION && presentSessions.length && !sessionRow(present.session)) sessionGone(present.session);
  if (!(await confirmSwitchPresentation())) return;
  const switching = present.service_id !== state.serviceId;
  const nonce = ++presentNonce;
  const args = { session: present.session, service_id: state.serviceId, page_index: i, nonce };
  let posted = false;
  if (presentBc && !switching && canDriveKnown()) {
    try { presentBc.postMessage({ type: "goto", session: present.session, service_id: state.serviceId, index: i, origin: CLIENT_ID, nonce }); posted = true; } catch {}
  }
  try {
    if (switching) await callTool("present_start", args);
    else await sendPresent("present_goto", args);
    msg("add-msg", multiSessions() ? `발표 화면(${present.name || "세션"})으로 전송` : "발표 화면으로 전송");
  } catch (e) {
    // 서버가 거절했다 → 바로 넘긴 발표 창에 "취소"를 알린다(4초 기다리지 않고 서버 상태로 돌아간다).
    // 연결 실패(오프라인 · 서버 꺼짐)는 취소하지 않는다 — 그때는 발표 창이 넘긴 자리에 있는 편이 맞다.
    if (posted && serverRefused(e)) { try { presentBc.postMessage({ type: "goto-cancel", origin: CLIENT_ID, nonce }); } catch {} }
    if (e.code === "NOT_FOUND") { sessionGone(present.session); msg("add-msg", "그 발표 세션은 끝났습니다 — 기본 세션을 따라갑니다. 다시 보내 주세요.", true); return; }
    // 로그인이 끝나 닿지 않았다 — 보이는 알림으로(#add-msg는 ＋추가 창 안이라 안 보인다). 다른 오류(FORBIDDEN 등)는 그대로.
    if (login.deadline != null && isAuthLost(e, login.deadline)) { loginAdvanceFailed(); return; }
    msg("add-msg", e.message, true);
  }
}
// 끝난 뒤 넘기기 실패 알림 — 연타해도 한 번만(5초).
let loginFailToastAt = 0;
function loginAdvanceFailed() {
  const now = Date.now();
  if (now - loginFailToastAt < 5000) return;
  loginFailToastAt = now;
  ui.toast("로그인이 끝나 넘기지 못했습니다 — 위쪽 띠의 [다시 로그인]을 누르세요.", { kind: "error" });
}
function presentHere() {
  const i = slides().findIndex((s) => s.id === state.selected);
  if (i >= 0) presentIndex(i);
}

// ---------- export / import ----------
const MB = 1048576;
// 첨부를 base64로 넣으면 1.33배로 커진다. 배경 영상은 수십 MB가 예사라 이 선을 넘으면 물어본다.
const ASSET_WARN_BYTES = 40 * MB;

// 예배를 .lyra 패키지로 내보낸다. 서버가 zip을 굽고 스트리밍으로 내려주므로
// 브라우저가 수백 MB를 메모리에 들지 않는다(예전 base64 JSON 방식의 실패 원인).
// 첨부가 크면 "참조만" 내보낼지 물어본다 — 받는 쪽에 같은 파일이 있으면 그걸 재사용한다.
async function exportService() {
  closeExport();
  if (!state.serviceId) { toast("예배를 먼저 선택하세요"); return; }
  const refs = (await callTool("export_service", { service_id: state.serviceId, assets: false })).asset_refs || [];
  const bytes = refs.reduce((n, r) => n + (r.bytes || 0), 0);
  let include = refs.length > 0;
  if (bytes > ASSET_WARN_BYTES) {
    const mb = (bytes / MB).toFixed(0);
    // 예전 confirm은 [취소]가 "참조만 담기"였다 — 그만두는 길이 없었다. 이제 셋 중에서 고른다.
    const pick = await ui.choose({
      title: "첨부 파일도 담을까요?",
      message: `첨부 파일(배경 영상·이미지·음악)이 ${refs.length}개, 합계 ${mb}MB입니다.\n` +
        `· 첨부까지 담기: 약 ${mb}MB — 처음 옮기거나 다른 교회에 줄 때\n` +
        "· 참조만 담기: 수십 KB — 받는 쪽에 같은 파일이 이미 있을 때",
      choices: [{ value: "refs", text: "참조만 담기" }, { value: "all", text: "첨부까지 담기", primary: true }],
    });
    if (!pick) return;
    include = pick === "all";
  }
  showBusy("패키지 만드는 중…", include ? `첨부 ${refs.length}개 포함` : "참조만");
  try {
    const res = await fetch("/api/export/package", {
      method: "POST",
      headers: { "content-type": "application/json", "x-lyra-client": CLIENT_ID },
      body: JSON.stringify({ service_id: state.serviceId, include_assets: include }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "내보내기 실패");
    const name = decodeURIComponent((res.headers.get("content-disposition") || "").split("filename*=UTF-8''")[1] || "service.lyra");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(include ? `패키지 내보냄 · 첨부 ${refs.length}개 포함` : `패키지 내보냄 · 참조만(첨부 ${refs.length}개 제외)`);
  } catch (e) { toast(e.message); }
  finally { hideBusy(); }
}
// 슬라이드를 이미지(WebP)로 내보내기 → zip 다운로드.
// 렌더는 서버가 헤드리스 크롬으로 /export 화면을 굽는다 → 발표 화면과 같은 그림이 나온다.
// 여러 장을 골라둔 상태면 그 장들만, 아니면 전장(발표에서 숨긴 장은 제외).
// ---------- 📤 내보내기 모달 ----------
// 대상(전체/선택한 장·숨긴 장 포함)을 고른 뒤 형식을 누른다. 예전엔 "여러 장 골라두면
// 자동으로 그 장만"이라 눌러보기 전엔 무엇이 나올지 알 수 없었다 → 여기서 명시적으로 고른다.
function openExport() {
  // 클라우드에는 내보내기가 없다(메뉴도 감춘다 — 오너 결정: PDF·이미지·.lyra는 설치판에서만). 보여 줄 때는 보기 링크.
  if (state.cloud) { toast("클라우드에서는 내보내기를 하지 않습니다 — 🔗 보기 링크를 쓰세요"); return; }
  if (!state.serviceId) { toast("예배를 먼저 선택하세요"); return; }
  const all = slides();
  const picked = [...state.selectedSet].filter((id) => all.some((s) => s.id === id));
  const hiddenCount = all.filter((s) => s.hidden).length;

  $("ex-all-label").textContent = `전체 ${all.length - hiddenCount}장`;
  $("ex-sel-label").textContent = `선택한 ${picked.length}장`;
  $("ex-hidden-label").textContent = `숨긴 장 포함 (${hiddenCount}장)`;

  // 고른 장이 없으면 "선택한 장"을 못 고르게 한다(누르면 빈 결과가 나올 뿐).
  const selRadio = document.querySelector('input[name="ex-scope"][value="sel"]');
  selRadio.disabled = !picked.length;
  $("ex-sel-wrap").classList.toggle("off", !picked.length);
  if (!picked.length) document.querySelector('input[name="ex-scope"][value="all"]').checked = true;
  // 숨긴 장이 없으면 체크박스도 의미 없다.
  $("ex-hidden-wrap").hidden = !hiddenCount;

  updateExportNote();
  $("export-modal").hidden = false;
}
function closeExport() { $("export-modal").hidden = true; }

function exportScope() {
  return document.querySelector('input[name="ex-scope"]:checked')?.value || "all";
}

// 대상 설명문 — 지금 누르면 몇 장이 나오는지 말로 알려준다.
function updateExportNote() {
  const note = $("ex-note");
  if (!note) return;
  const { total } = exportTarget();
  note.textContent = exportScope() === "sel"
    ? `고른 ${total}장이 그대로 나갑니다(숨긴 장이라도).`
    : `${total}장이 나갑니다.`;
}

// 내보내기 대상 → 툴 인자. 선택 모드면 고른 그대로(숨김 무관), 전체 모드면 체크박스에 따른다.
function exportTarget() {
  const all = slides();
  const picked = [...state.selectedSet].filter((id) => all.some((s) => s.id === id));
  const withHidden = !!$("export-hidden")?.checked;
  if (exportScope() === "sel" && picked.length) {
    return { slide_ids: picked, include_hidden: true, total: picked.length };
  }
  return {
    slide_ids: undefined,
    include_hidden: withHidden,
    total: all.filter((s) => withHidden || !s.hidden).length,
  };
}

async function exportImages() {
  closeExport();
  if (!state.serviceId) { toast("예배를 먼저 선택하세요"); return; }
  const { slide_ids, include_hidden, total } = exportTarget();
  showBusy("이미지로 내보내는 중…", `${total}장 · 크롬으로 렌더 중`);
  try {
    const res = await fetch("/api/export/images", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service_id: state.serviceId, slide_ids, include_hidden }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "내보내기 실패");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.service?.date || "예배"}-이미지.zip`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`이미지 ${res.headers.get("x-lyra-count") || total}장 내보냄`);
  } catch (e) {
    toast("내보내기 실패: " + e.message);
  } finally { hideBusy(); }
}

// 슬라이드를 PDF 한 파일로 내보내기 → 그대로 카톡·메일로 보내 리뷰받는다.
// 이미지 내보내기와 같은 크롬 렌더를 쓰되 분할하지 않으므로 poppler가 없어도 된다.
// 각 장에 번호가 찍혀 리뷰어가 "12번 오타"처럼 지목할 수 있다.
async function exportPdf() {
  closeExport();
  if (!state.serviceId) { toast("예배를 먼저 선택하세요"); return; }
  const { slide_ids, include_hidden, total } = exportTarget();
  showBusy("PDF로 내보내는 중…", `${total}장 · 크롬으로 렌더 중`);
  try {
    const res = await fetch("/api/export/pdf", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service_id: state.serviceId, slide_ids, include_hidden }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "내보내기 실패");
    const name = decodeURIComponent((res.headers.get("content-disposition") || "").split("filename*=UTF-8''")[1] || "review.pdf");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`PDF ${res.headers.get("x-lyra-pages") || total}쪽 내보냄`);
  } catch (e) {
    toast("내보내기 실패: " + e.message);
  } finally { hideBusy(); }
}

// 예배 파일(.lyra 패키지 · 예전 JSON) 가져오기 — 설치판 전용. 클라우드에는 없다(오너 결정 2026-12-05 — 메뉴도 감춘다).
// 방송실 PC 같은 설치판은 USB로 옮긴 .lyra를 여기로 받는다.
async function importService(file) {
  if (await isCloud()) { toast("클라우드에서는 예배 파일(.lyra)을 가져오지 않습니다 — 설치판에서 하세요"); return; }
  // 파일을 멀티파트로 그대로 전송(큰 파일도 클라이언트에서 파싱/재직렬화하지 않음).
  const mb = (file.size / 1048576).toFixed(0);
  showBusy("예배 순서 가져오는 중…", `${file.name} · ${mb}MB`);
  try {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/import-service", { method: "POST", body: fd });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "가져오기 실패");
    await loadServices(body.service_id);
    hideBusy();
    // 첨부가 어떻게 처리됐는지 알려준다 — "참조만" 패키지를 받았을 때 무엇이 빠졌는지 알아야 한다.
    const miss = (body.missing || []).length;
    const parts = [];
    if (body.restored) parts.push(`첨부 ${body.restored}개 복원`);
    if (body.reused) parts.push(`${body.reused}개는 이미 있어 재사용`);
    msg("add-msg", parts.length ? `가져오기 완료 · ${parts.join(" · ")}` : "가져오기 완료");
    if (miss) {
      await ui.alert({ title: `가져왔지만 첨부 ${miss}개가 없습니다`,
        message: `"참조만" 패키지를 받았고 이 PC에 그 파일이 없을 때 생깁니다.\n` +
          "보낸 쪽에서 첨부까지 담아 다시 내보내거나, 해당 배경을 직접 지정해 주세요." });
    }
  } catch (e) { hideBusy(); failed("가져오기 실패", e); }
}

// ---- busy overlay: spinner + message + live elapsed time ----
let busyTimer = null;
let busyBase = "";
function showBusy(message, sub = "") {
  $("busy-msg").textContent = message;
  busyBase = sub;
  const t0 = performance.now();
  const tick = () => { $("busy-sub").textContent = `${busyBase}${busyBase ? " · " : ""}${((performance.now() - t0) / 1000).toFixed(1)}초 경과`; };
  tick();
  clearInterval(busyTimer); busyTimer = setInterval(tick, 200);
  $("busy").hidden = false;
}
function hideBusy() { clearInterval(busyTimer); busyTimer = null; $("busy").hidden = true; }
// 진행 중 설명만 바꾼다(경과 시간은 그대로 흐른다) — 클라우드의 쪽마다·파일마다 진행률.
function setBusySub(text) { busyBase = text; }
const pct = (r) => `${Math.round(Math.max(0, Math.min(1, r)) * 100)}%`;
function uploadProgress(label) {
  return ({ phase, ratio }) => setBusySub(`${label} · ${phase === "hash" ? "확인" : phase === "poster" ? "대표 프레임" : "올리는 중"} ${pct(ratio)}`);
}

// PPT/PDF/이미지 → 이미지 슬라이드로 현재 예배에 추가
async function importSlidesFile(file) {
  if (!state.serviceId) return;
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  const isOffice = ["pptx", "ppt", "odp", "key"].includes(ext);
  const cloud = await isCloud();
  if (cloud && isOffice) {
    // 클라우드에는 LibreOffice가 없다(설계 3.5) — 설치판이나 PDF로.
    await ui.alert({ title: "PowerPoint 파일은 PDF로 바꿔서 가져오세요",
      message: "클라우드에는 변환 프로그램(LibreOffice)이 없어 PowerPoint 파일을 바로 가져올 수 없습니다.\n" +
        "PowerPoint에서 [파일 → 다른 이름으로 저장 → PDF]로 저장한 뒤 그 PDF를 가져오세요.\n" +
        "(설치판 Lyra에서는 PPT를 그대로 가져올 수 있습니다.)" });
    return;
  }
  const label = isOffice ? "PowerPoint 변환 중…" : ext === "pdf" ? "PDF 변환 중…" : "이미지 가져오는 중…";
  const sub = isOffice ? `${file.name} · LibreOffice로 변환(첫 실행은 몇 초 걸려요)` : file.name;
  showBusy(label, sub);
  try {
    // 현재 선택한 슬라이드 바로 아래로 가져오기(선택 없으면 맨 끝).
    const idx = slides().findIndex((s) => s.id === state.selected);
    let body;
    if (cloud) {
      body = await importSlidesFileCloud(file, ext, idx >= 0 ? idx + 1 : undefined);
    } else {
      const fd = new FormData();
      fd.append("file", file);
      const posQ = idx >= 0 ? `&position=${idx + 1}` : "";
      const res = await fetch(`/api/import?service_id=${state.serviceId}${posQ}`, { method: "POST", body: fd });
      body = await res.json();
      if (!res.ok) throw new Error(body.error || "가져오기 실패");
    }
    await refresh();
    // 여러 파일을 이어서 가져올 때 순서가 유지되도록 마지막 가져온 슬라이드를 선택
    if (body.slide_ids?.length) { setSingleSelection(body.slide_ids[body.slide_ids.length - 1]); render(); }
    clearInterval(busyTimer); busyTimer = null;
    $("busy-msg").textContent = `${body.slide_ids.length}장 가져왔어요 ✓`;
    $("busy-sub").textContent = "";
    $("busy").querySelector(".spinner").style.display = "none";
    setTimeout(() => { $("busy").querySelector(".spinner").style.display = ""; hideBusy(); }, 900);
  } catch (e) {
    hideBusy();
    failed("슬라이드 가져오기 실패", e);
  }
}

// 클라우드: PDF는 브라우저 pdf.js가 쪽마다 WebP로 그려(설치판 pdftoppm + cwebp와 같은 너비·품질) R2에 바로 올리고,
// 이미지는 그대로 올린 뒤 add_image_slides로 한 번에 넣는다(설치판 import_pdf와 같은 슬라이드 모양).
async function importSlidesFileCloud(file, ext, position) {
  const urls = [];
  if (ext === "pdf") {
    const { pdfToImages, extFor } = await import("/shared/pdf-browser.js");
    const stem = file.name.replace(/\.[^.]+$/, "");
    await pdfToImages(await file.arrayBuffer(), {
      onPage: (p, n) => setBusySub(`${file.name} · ${p}/${n}쪽 그리는 중`),
      each: async (blob, p, n) => {
        const page = new File([blob], `${stem}-${String(p).padStart(3, "0")}${extFor(blob)}`, { type: blob.type });
        urls.push((await uploadFile(page, { onProgress: uploadProgress(`${p}/${n}쪽`) })).url);
      },
    });
  } else {
    urls.push((await uploadFile(file, { onProgress: uploadProgress(file.name) })).url);
  }
  return callTool("add_image_slides", { service_id: state.serviceId, urls, position });
}

// ---- 사운드 트랙 모달 (여러 슬라이드 구간에 걸쳐 재생되는 배경 음악) ----
// 트랙은 예배에 속하고 구간(시작~끝 슬라이드)을 가진다. 실제 재생은 발표 화면에서만.
const tracks = () => state.service?.tracks || [];

// 미리보기(사운드 탭 트랙 · 속성의 영상)를 모두 멈춘다 — 한 번에 하나만 소리 나고, 안 보이는 곳에선 아무것도 안 난다
function stopTrackPreview() {
  for (const m of pbMedia.values()) m.pause();
  previewAudio?.pause();
  previewAudio = null;
}

// 오른쪽 패널 탭 [속성 | 사운드]. 사운드는 예전 ⚙예배 → "사운드 트랙…" 창이었다(2026-12-18 오너 요청 — 탭으로 떼고, 어느 장에서 나는지 보이게).
let panelTab = "props";
function setPanelTab(tab, { filter = null } = {}) {
  const prevTab = panelTab;
  panelTab = tab === "sound" ? "sound" : tab === "history" && canHistory() ? "history" : "props";
  for (const b of document.querySelectorAll(".panel-tab")) {
    const on = b.dataset.ptab === panelTab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;   // 탭 줄 = Tab 한 번(고른 탭), 그 안에선 ←/→(wirePanelTabs)
  }
  $("props-pane").hidden = panelTab !== "props";
  $("sound-pane").hidden = panelTab !== "sound";
  $("history-pane").hidden = panelTab !== "history";
  if (panelTab === "history") { if (filter) setHistFilter(filter); else loadHistory(); }
  if (panelTab !== prevTab || panelTab !== "sound") stopTrackPreview();   // 탭을 떠나면 미리듣기·영상 미리보기도 멈춘다(예전 창 닫기와 같다)
  if (panelTab === "sound") renderSoundList(true);
}

// ===== 🩺 상태 점검 (콘텐츠 등록 · 외부 프로그램) =====
// 옮겨 간 PC에서 "성경은 되는데 찬송가만 안 나온다" 같은 일이 생겨도 알 방법이 없었다 —
// 콘텐츠 자동 등록은 시작할 때 한 번뿐이고 실패는 검은 창에만 찍히는데, 그 창을 읽는
// 사용자는 없다. 그래서 **무엇이 왜 안 됐는지**와 [지금 등록]을 한 화면에 둔다.
const DIAG_UNIT = { "bible.json": "절", "hymns.json": "곡", "readings.json": "편", "songs.json": "곡" };
const DIAG_NOTE = {
  "no-file": "원본 파일이 없습니다 — 아래 폴더에 넣고 [지금 등록]",
  pending: "원본은 있는데 아직 등록되지 않았습니다 — [지금 등록]",
  failed: "원본을 읽지 못했습니다",
  "no-table": "DB에 표가 없습니다",
};
// 외부 프로그램은 **없어도 되는 것**이라 경고색을 쓰지 않는다 — 대신 없으면 뭘 못 하는지 적는다.
const DIAG_EXTERNALS = {
  chrome: ["크롬", "PDF·이미지로 내보내기"],
  libreoffice: ["LibreOffice", "PPT(.pptx/.ppt/.odp) 가져오기"],
  pdftoppm: ["poppler", "PDF 가져오기 · 이미지 내보내기 가속"],
  pdftotext: ["poppler (pdftotext)", "PPT 라이브러리 PDF 내용 검색"],
  cwebp: ["cwebp", "내보낸 이미지 WebP 변환 (없으면 PNG)"],
  ffmpeg: ["ffmpeg", "배경 영상 루프 굽기 · 내보내기용 대표 프레임"],
};

function diagRow(mark, name, note, bad) {
  const row = elx("div", "diag-row" + (bad ? " bad" : ""));
  row.append(elx("span", "dg-mark", mark), elx("span", "dg-name", name), elx("span", "dg-note", note || ""));
  return row;
}

function diagContentRow(c) {
  const unit = DIAG_UNIT[c.file] || "개";
  if (c.state === "ok") return diagRow("✅", c.label, `${c.rows.toLocaleString()}${unit} 등록됨 · ${c.file}`);
  if (c.optional && c.state === "no-file") return diagRow("–", c.label, `없어도 됩니다 · ${c.file}`);
  const hard = c.state === "failed" || c.state === "no-table";
  const why = DIAG_NOTE[c.state] || c.state;
  return diagRow(hard ? "❌" : "⚠️", c.label, `${why}${c.error ? ` (${c.error})` : ""} · ${c.file}`, true);
}

async function renderDiag() {
  const content = $("diag-content"), env = $("diag-env");
  content.replaceChildren(elx("div", "muted", "확인 중…"));
  env.replaceChildren();
  try {
    const r = await callTool("check_environment");
    $("diag-where").textContent = `원본 폴더: ${r.content.source_dir}`;
    $("diag-platform").textContent = `${r.platform} · Bun ${r.bun}`;
    content.replaceChildren(...r.content.items.map(diagContentRow));
    env.replaceChildren(...Object.entries(DIAG_EXTERNALS).map(([key, [name, use]]) =>
      diagRow(r.externals[key] ? "✅" : "–", name, r.externals[key] ? use : `없음 — ${use} 못 함`)));
    for (const [name, ok] of Object.entries(r.deps)) {
      if (!ok) env.append(diagRow("❌", name, "모듈 없음 — Lyra 폴더에서 bun install", true));
    }
  } catch (e) {
    content.replaceChildren(elx("div", "muted", e.message));
  }
}

async function openDiag() { $("diag-modal").hidden = false; msg("diag-status", ""); await renderDiag(); }
function closeDiag() { $("diag-modal").hidden = true; }

// 파일을 나중에 넣은 경우 — 다시 켜지 않고 등록한다. 실패하면 이유를 그 자리에 보여준다.
async function registerContentNow() {
  msg("diag-status", "등록 중…");
  try {
    const { items } = await callTool("register_content");
    const added = items.filter((i) => i.imported);
    const failed = items.filter((i) => i.state === "failed");
    if (failed.length) msg("diag-status", `${failed.map((f) => f.label).join("·")} 등록 실패`, true);
    else msg("diag-status", added.length ? `${added.map((a) => a.label).join("·")} 등록 완료` : "새로 등록할 것이 없습니다");
    await renderDiag();
  } catch (e) { msg("diag-status", e.message, true); }
}

// ===== 찬양 가사 검색 (기존 PPT 모음에서 추출한 가사) =====
// 곡을 고르면 **가사를 복사**해 준다 — 슬라이드는 만들지 않는다. 사용자가 이미 만들어 둔
// 디자인 템플릿(＋추가)으로 넣는 게 낫기 때문. 복사 형식은 "빈 줄 = 장 구분"이라
// apply_template이 원본 PPT의 넘김을 그대로 재현한다.
// 가사는 OCR 산출물이라 오탈자가 있을 수 있어 conf가 낮은 곡엔 표시를 준다.
let songTimer = null;

function openSongs() {
  if (!state.serviceId) { toast("예배 순서를 먼저 선택하세요"); return; }
  $("song-modal").hidden = false;
  $("song-preview").hidden = true;
  fillSongTemplates();
  songPicked = null;
  msg("song-status", "");
  $("song-query").focus();
  searchSongs();
}
async function closeSongs() {
  if (!(await confirmSongDiscard())) return;
  markSongDirty(false);
  $("song-modal").hidden = true;
}

async function searchSongs() {
  const q = $("song-query").value.trim();
  const list = $("song-list");
  try {
    const r = q
      ? await callTool("search_song", { query: q, limit: 60 })
      : await callTool("list_songs", { limit: 60 });
    const songs = r.results || r.songs || [];
    list.replaceChildren();
    if (!songs.length) {
      list.appendChild(elx("p", "muted", q ? "일치하는 곡이 없습니다." : "추출된 찬양 가사가 없습니다. scripts/extract-song-lyrics.js 로 먼저 추출하세요."));
      msg("song-status", "");
      return;
    }
    msg("song-status", q ? `${songs.length}곡` : `전체 ${r.total ?? songs.length}곡`);
    for (const s of songs) {
      const row = elx("div", "lib-row song-row");
      const name = elx("span", "lib-name", s.title);
      const meta = elx("span", "muted song-meta", `${s.pages}장`);
      if (s.conf != null && s.conf < 0.4) {
        const w = elx("span", "song-warn", "검토");
        w.title = "OCR 신뢰도가 낮습니다 — 가사에 오탈자가 있을 수 있어요";
        meta.appendChild(w);
      }
      row.append(name, meta);
      row.onclick = () => pickSong(s, row);
      list.appendChild(row);
    }
  } catch (e) { msg("song-status", e.message, true); }
}

// 가사를 "빈 줄 = 장 구분" 형식의 텍스트로. 이대로 붙여넣으면 원본 넘김이 재현된다.
function songText(lyrics) {
  return (lyrics || []).map((page) => page.join("\n")).join("\n\n");
}

// 클립보드 복사. 아이패드 등에서 http로 접속하면 navigator.clipboard를 못 쓰므로
// (보안 컨텍스트가 아님) 선택 후 execCommand로 넘어간다. 그것도 막히면 직접 고르도록 남긴다.
async function copyText(text, srcEl) {
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 아래 폴백 */ }
  try {
    const ta = srcEl || Object.assign(document.createElement("textarea"), { value: text });
    if (!srcEl) { ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); }
    ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    if (!srcEl) ta.remove();
    return ok;
  } catch { return false; }
}

async function pickSong(song, row) {
  if (!(await confirmSongDiscard())) return;
  for (const r of document.querySelectorAll("#song-list .song-row.sel")) r.classList.remove("sel");
  row?.classList.add("sel");
  try {
    const full = await callTool("get_song_text", { song_id: song.id });
    showSongEditor({ id: full.id, title: full.title, text: full.text });
    const ok = await copyText(full.text, $("song-lyrics"));
    msg("song-status", ok
      ? `“${full.title}” 가사 복사됨 · ＋추가에서 템플릿을 고르고 붙여넣으세요`
      : "복사가 막혔습니다 — 아래 칸에서 직접 선택해 복사하세요");
  } catch (e) { msg("song-status", e.message, true); }
}

// 가사를 담을 수 있는 템플릿(bind:lyrics를 가진 것)만 고를 수 있게 채운다.
// 마지막에 쓴 디자인을 기억해 둔다 — 매주 같은 걸 쓰기 때문.
function fillSongTemplates() {
  const sel = $("song-template");
  if (!sel) return;
  const usable = state.templates.filter((t) =>
    (t.spec?.elements || []).some((e) => e.type === "text" && e.bind === "lyrics"));
  sel.replaceChildren();
  for (const t of usable) {
    const o = document.createElement("option");
    o.value = t.id;
    o.textContent = t.kind === "builtin" ? t.name : `${t.name} (내 템플릿)`;
    sel.appendChild(o);
  }
  if (!usable.length) {
    const o = document.createElement("option");
    o.value = "builtin-praise"; o.textContent = "찬양(가사)";
    sel.appendChild(o);
  }
  const last = localStorage.getItem("lyra.songTemplate");
  if (last && [...sel.options].some((o) => o.value === last)) sel.value = last;
}

// 편집 칸에 있는 가사 그대로 슬라이드를 만든다(저장하지 않은 수정·새 곡도 그대로 반영).
// 빈 줄이 장 구분이라 apply_template이 원본 넘김을 그대로 재현한다.
async function addSongToService() {
  const lyrics = $("song-lyrics").value;
  if (!lyrics.trim()) { msg("song-status", "가사가 비어 있습니다", true); return; }
  if (!state.serviceId) { msg("song-status", "예배를 먼저 선택하세요", true); return; }
  const templateId = $("song-template").value || "builtin-praise";
  localStorage.setItem("lyra.songTemplate", templateId);
  const idx = slides().findIndex((s) => s.id === state.selected);
  try {
    const r = await callTool("apply_template", {
      template_id: templateId,
      service_id: state.serviceId,
      params: { lyrics },
      position: idx >= 0 ? idx + 1 : undefined,
    });
    await refresh();
    // **마지막** 장으로 옮긴다 — 다음 곡은 이 뒤에 붙으므로 모달을 닫았다 열지 않고
    // 연달아 여러 곡을 넣을 수 있다. 첫 장으로 가면 다음 곡이 방금 넣은 곡들 사이에 끼어든다.
    const last = r.slide_ids?.at(-1);
    if (last) { setSingleSelection(last); render(); }
    const name = $("song-title").value.trim() || "가사";
    msg("song-status", `“${name}” ${r.slide_ids?.length || 0}장 추가됨`);
    toast(`${r.slide_ids?.length || 0}장 추가됨`);
  } catch (e) { msg("song-status", e.message, true); }
}

// 오른쪽 편집 칸을 채운다. id가 없으면 새 곡.
function showSongEditor({ id, title, text }) {
  songPicked = { id: id ?? null, title: title || "", text: text || "" };
  $("song-preview").hidden = false;
  $("song-title").value = songPicked.title;
  $("song-lyrics").value = songPicked.text;
  $("song-delete").hidden = !id;
  markSongDirty(false);
  updateSongMeta();
}

// 가사 칸의 현재 내용으로 "N장 · 장당 M줄" 표시를 갱신한다(빈 줄 = 장 구분).
function updateSongMeta() {
  const pages = $("song-lyrics").value.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)
    .map((b) => b.split("\n").filter((l) => l.trim())).filter((b) => b.length);
  if (!pages.length) { $("song-preview-meta").textContent = ""; return; }
  const per = pages.map((p) => p.length);
  const lo = Math.min(...per), hi = Math.max(...per);
  $("song-preview-meta").textContent = `${pages.length}장 · 장당 ${lo === hi ? lo : `${lo}~${hi}`}줄`;
}

function markSongDirty(on) {
  songDirty = on;
  $("song-dirty").hidden = !on;
}

// 저장하지 않은 편집이 있으면 물어본다(다른 곡 선택·모달 닫기 전에).
async function confirmSongDiscard() {
  if (!songDirty) return true;
  return ui.confirm({ title: "고친 가사를 버릴까요?", message: "저장하지 않은 가사 수정이 있습니다. 버리면 되살릴 수 없습니다.",
    confirmText: "버리기", cancelText: "계속 고치기", danger: true });
}

async function saveSong() {
  const title = $("song-title").value.trim();
  const lyrics = $("song-lyrics").value;
  if (!title) { msg("song-status", "제목을 입력하세요", true); return; }
  try {
    const r = await callTool("save_song", { song_id: songPicked?.id ?? undefined, title, lyrics });
    songPicked = { id: r.song_id, title: r.title, text: lyrics };
    $("song-delete").hidden = false;   // 새 곡이었다면 이제 지울 수 있다
    markSongDirty(false);
    await searchSongs();
    // 저장한 곡을 목록에서 다시 선택 표시
    for (const row of document.querySelectorAll("#song-list .song-row"))
      if (row.querySelector(".lib-name")?.textContent === r.title) row.classList.add("sel");
    msg("song-status", `“${r.title}” 저장됨 · ${r.pages}장 ${r.lines}줄`);
  } catch (e) { msg("song-status", e.message, true); }
}

async function deleteSong() {
  if (!songPicked?.id) return;
  if (!(await ui.confirm({ title: `“${songPicked.title}”을(를) 목록에서 지울까요?`,
    message: "가사 목록에서만 지웁니다. 원본 PPT 파일과 이미 넣은 장은 그대로 남습니다.", confirmText: "지우기", danger: true }))) return;
  try {
    await callTool("delete_song", { song_id: songPicked.id });
    songPicked = null;
    markSongDirty(false);
    $("song-preview").hidden = true;
    await searchSongs();
    msg("song-status", "삭제됨");
  } catch (e) { msg("song-status", e.message, true); }
}

let songPicked = null;
let songDirty = false;

// ===== 배경 고르기 (여러 슬라이드에 같은 배경 영상/이미지) =====
// 가사만 띄우는 구성에서는 배경 루프 영상을 여러 장에 똑같이 깔아야 한다. 여기서 고른
// 배경은 선택한 슬라이드 전체에 한 번에 적용되고, 자주 쓰는 배경은 이름 붙여 저장해 둔다.
async function loadBackgrounds() {
  try { state.backgrounds = (await callTool("list_backgrounds")).backgrounds || []; }
  catch { state.backgrounds = []; }
}

function openBgPicker() {
  if (!state.serviceId) { toast("예배 순서를 먼저 선택하세요"); return; }
  $("bg-modal").hidden = false;
  msg("bg-status", "");
  renderBgPicker();
}
function closeBgPicker() { $("bg-modal").hidden = true; }

// 이 예배에서 실제로 쓰이고 있는 배경들(중복 제거) — 한 장에 깔아 본 뒤 나머지에 퍼뜨릴 때.
function backgroundsInUse() {
  const seen = new Map();
  for (const s of slides()) {
    if (!s.background) continue;
    const k = JSON.stringify(s.background);
    const cur = seen.get(k);
    if (cur) cur.count += 1;
    else seen.set(k, { background: s.background, count: 1 });
  }
  return [...seen.values()].sort((a, b) => b.count - a.count);
}

// 배경 미리보기 카드. 영상은 첫 프레임만(#t=0.1) 보여준다 — 여러 개를 동시에 재생하지 않는다.
function bgThumb(bg) {
  const t = elx("div", "bg-thumb");
  if (!bg) { t.classList.add("bg-none"); t.textContent = "테마 기본"; return t; }
  if (bg.type === "video") {
    const v = document.createElement("video");
    v.src = (bg.url || "") + "#t=0.1";
    v.muted = true; v.playsInline = true; v.preload = "metadata";
    t.appendChild(v);
    t.appendChild(elx("span", "bg-tag", "영상"));
  } else if (bg.type === "image") {
    t.style.backgroundImage = `url("${bg.url}")`;
    t.style.backgroundSize = "cover";
    t.style.backgroundPosition = "center";
    if (/\.gif(\?|#|$)/i.test(bg.url || "")) t.appendChild(elx("span", "bg-tag", "GIF"));
  } else if (bg.type === "gradient") {
    t.style.background = `linear-gradient(${bg.angle ?? 135}deg, ${bg.from}, ${bg.to})`;
  } else {
    t.style.background = bg.value || "#000";
  }
  return t;
}

function bgCard(bg, label, actions) {
  const card = elx("div", "bg-card");
  card.appendChild(bgThumb(bg));
  card.appendChild(elx("div", "bg-name", label));
  card.title = "선택한 슬라이드에 이 배경 적용";
  card.onclick = async () => {
    try { await applyBackgroundTo(bgTargetIds(), bg); renderBgPicker(); }
    catch (e) { msg("bg-status", e.message, true); }
  };
  const acts = [...(actions || [])];
  // 영상 배경은 "루프로 만들기"를 붙인다 — 이음새가 안 맞아 반복할 때 툭 튀는 영상을 고친다.
  if (bg?.type === "video" && bg.url) acts.unshift([[ico("repeat"), "루프로"], "", () => (state.cloud ? makeLoopBackground(bg) : askLoopMode(bg, card))]);
  if (acts.length) {
    const row = elx("div", "bg-acts");
    for (const [text, cls, fn] of acts) {
      const b = elx("button", "mini " + (cls || ""));
      if (Array.isArray(text)) { b.innerHTML = text[0]; b.append(elx("span", null, text[1])); } else b.textContent = text;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
      row.appendChild(b);
    }
    card.appendChild(row);
  }
  return card;
}

// 루프 방식 선택 — 카드 안에서 바로 고른다(둘의 결과가 꽤 다르므로 설명을 붙인다).
function askLoopMode(bg, card) {
  const old = card.querySelector(".bg-acts");
  const box = elx("div", "bg-loop-ask");
  box.appendChild(elx("div", "muted", "어떻게 이을까요?"));
  const pick = (text, title, mode) => {
    const b = elx("button", "mini", text);
    b.title = title;
    b.onclick = (e) => { e.stopPropagation(); makeLoopBackground(bg, mode); };
    return b;
  };
  box.append(
    pick("디졸브", "끝과 시작을 겹쳐 서서히 넘긴다. 길이가 조금 짧아진다. 물·구름·보케처럼 방향성 없는 배경에 자연스럽다(권장).", "crossfade"),
    pick("왕복", "정방향으로 갔다가 거꾸로 돌아온다. 이음새는 완벽하지만 되돌아가는 게 티 날 수 있다. 길이 2배.", "pingpong"),
  );
  const cancel = elx("button", "mini", "취소");
  cancel.onclick = (e) => { e.stopPropagation(); box.replaceWith(old); };
  box.appendChild(cancel);
  old.replaceWith(box);
}

// 루프 영상을 굽고(서버 ffmpeg) → 라이브러리에 저장 + 선택한 슬라이드에 바로 적용.
async function makeLoopBackground(bg, mode) {
  if (state.cloud) {
    // 루프 굽기는 ffmpeg이 필요하다 — 클라우드 서버에는 없다(설계 3.5 "나. 설치판에서 굽기").
    await ui.alert({ title: "루프 영상 굽기는 설치판에서만 됩니다",
      message: "영상 변환 프로그램(ffmpeg)이 필요합니다. 설치판에서 ‘루프로’로 구운 영상을 여기에 올리면 됩니다.\n" +
        "구운 결과는 H.264 MP4라 클라우드에서 그대로 받습니다." });
    return;
  }
  const label = mode === "pingpong" ? "왕복" : "디졸브";
  showBusy(`루프 영상 만드는 중 (${label})…`, "영상 길이에 따라 몇 초~1분 정도 걸립니다");
  try {
    const r = await callTool("make_loop_video", { url: bg.url, mode });
    const looped = { ...bg, url: r.url, loop: true, muted: true };
    const name = `${r.filename.replace(/\.mp4$/i, "")} (${label})`;
    await callTool("save_background", { name, background: looped });
    await loadBackgrounds();
    const ids = bgTargetIds();
    if (ids.length) await applyBackgroundTo(ids, looped);
    renderBgPicker();
    msg("bg-status", `루프 완성 · ${r.source_seconds}초 → ${r.result_seconds}초 (저장한 배경에 추가됨)`);
  } catch (e) {
    msg("bg-status", e.message, true);
  } finally { hideBusy(); }
}

function renderBgPicker() {
  const n = bgTargetIds().length;
  $("bg-target-count").textContent = n > 1 ? `선택한 ${n}장` : "선택한 슬라이드 1장";

  const saved = $("bg-saved");
  saved.replaceChildren();
  if (!state.backgrounds.length) {
    saved.appendChild(elx("p", "muted", "아직 저장한 배경이 없습니다. 아래 “이 예배에서 쓰는 배경”에서 ‘저장’을 누르거나, ＋로 영상을 올리세요."));
  }
  for (const item of state.backgrounds) {
    saved.appendChild(bgCard(item.background, item.name, [
      ["삭제", "danger", async () => {
        if (!(await ui.confirm({ title: `저장한 배경 “${item.name}”을(를) 지울까요?`,
          message: "저장한 배경 목록에서만 지웁니다. 이미 그 배경을 쓰는 장은 그대로입니다.", confirmText: "지우기", danger: true }))) return;
        await callTool("remove_background", { background_id: item.id });
        await loadBackgrounds();
        renderBgPicker();
      }],
    ]));
  }

  const inuse = $("bg-inuse");
  inuse.replaceChildren();
  inuse.appendChild(bgCard(null, "테마 기본 (배경 없음)"));
  for (const { background, count } of backgroundsInUse()) {
    inuse.appendChild(bgCard(background, `${bgLabel(background)} · ${count}장`, [
      [[ico("star"), "저장"], "", async () => {
        const name = (await ui.prompt({ title: "배경 저장", label: "배경 이름", hint: "예: 잔잔한 물결 루프", value: bgLabel(background), confirmText: "저장", maxLength: 80 }))?.trim();
        if (!name) return;
        await callTool("save_background", { name, background });
        await loadBackgrounds();
        renderBgPicker();
        toast("배경 저장됨");
      }],
    ]));
  }
}

function bgLabel(bg) {
  if (!bg) return "테마 기본";
  if (bg.type === "video" || bg.type === "image") {
    return decodeURIComponent(String(bg.url || "").split("/").pop() || bg.type);
  }
  if (bg.type === "gradient") return "그라데이션";
  return bg.value || "색";
}

// 올린 파일에서 고른 영상·이미지를 선택한 슬라이드에 배경으로 깐다(올리기와 같은 기본값).
async function pickBackground(got) {
  const bg = got.kind === "video"
    ? { type: "video", url: got.url, loop: true, muted: true, overlay_dim: 0.4 }
    : { type: "image", url: got.url, fit: "cover", overlay_dim: 0.35 };
  try {
    await applyBackgroundTo(bgTargetIds(), bg);
    msg("bg-status", `“${got.label}” 적용(올린 파일 다시 씀)`);
    if (!$("bg-modal").hidden) renderBgPicker();
  } catch (e) { msg("bg-status", e.message, true); }
}

// 영상/이미지를 올려 바로 선택한 슬라이드에 배경으로 깐다.
async function uploadBackground(file) {
  if (!file) return;
  const isVideo = /^video\//.test(file.type);
  msg("bg-status", "업로드 중…");
  try {
    const { url } = await uploadFile(file, {
      onProgress: ({ phase, ratio }) => msg("bg-status", `${phase === "hash" ? "확인" : phase === "poster" ? "대표 프레임" : "업로드"} ${pct(ratio)}`),
    });
    const bg = isVideo
      ? { type: "video", url, loop: true, muted: true, overlay_dim: 0.4 }
      : { type: "image", url, fit: "cover", overlay_dim: 0.35 };
    await applyBackgroundTo(bgTargetIds(), bg);
    msg("bg-status", "적용 완료");
    renderBgPicker();
  } catch (e) { msg("bg-status", e.message, true); }
}

// 슬라이드 선택 <select> — 값=슬라이드 id. blankLabel이 있으면 "" 옵션을 맨 앞에.
function slideSelect(value, blankLabel, onPick) {
  const sel = document.createElement("select");
  if (blankLabel) { const o = document.createElement("option"); o.value = ""; o.textContent = blankLabel; sel.appendChild(o); }
  slides().forEach((s, i) => {
    const o = document.createElement("option");
    o.value = s.id;
    const label = slideLabel(s) || "";
    o.textContent = `${i + 1}. ${label.length > 22 ? label.slice(0, 22) + "…" : label}`;
    sel.appendChild(o);
  });
  sel.value = value || "";
  if (sel.selectedIndex < 0) sel.selectedIndex = 0;   // 지워진 슬라이드를 가리키던 경우
  sel.onchange = () => onPick(sel.value || null);
  return sel;
}

// ⚙예배 → 사운드… — 사운드 탭은 오른쪽 패널(리스트 보기) 안에 있어 타일 보기에선 닿을 길이 없었다(예전 창은 어디서나 열렸다).
// 리스트로 돌리고 탭을 연다: 아이패드(768~1200px)는 서랍을 열고, 휴대폰은 "속성" 화면으로.
function openSoundTab() {
  if (state.mode !== "list") { state.mode = "list"; render(); }
  setPanelTab("sound");
  if (matchMedia("(max-width: 767px)").matches) setPane("props");
  else if (matchMedia("(max-width: 1200px)").matches) togglePropsDrawer(true);
  $("ptab-sound").focus({ preventScroll: true });
}

// ⚙예배 → 기록… — 사운드…와 같은 길(편집자·관리자만 — 메뉴 항목도 canHistory일 때만 보인다)
function openHistoryTab() {
  if (!canHistory()) return;
  if (state.mode !== "list") { state.mode = "list"; render(); }
  setPanelTab("history");
  if (matchMedia("(max-width: 767px)").matches) setPane("props");
  else if (matchMedia("(max-width: 1200px)").matches) togglePropsDrawer(true);
  $("ptab-history").focus({ preventScroll: true });
}

// 탭 줄 키보드: ←/→/Home/End로 옮기며 바로 고른다(WAI-ARIA 탭 — 자동 선택). 다음에 붙을 탭(기록 등)도 .panel-tab이면 그대로 따라온다.
function wirePanelTabs() {
  const strip = document.querySelector(".panel-tabs");
  if (!strip) return;
  for (const b of strip.querySelectorAll(".panel-tab")) b.onclick = () => setPanelTab(b.dataset.ptab);
  strip.addEventListener("keydown", (e) => {
    const tabs = [...strip.querySelectorAll(".panel-tab")].filter((b) => !b.hidden);
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation();   // 편집기 ←/→(장 넘기기)로 새지 않게
    const b = tabs[(to + tabs.length) % tabs.length];
    b.focus();
    setPanelTab(b.dataset.ptab);
  });
}

// ===== 기록 탭 — 바꾼 기록 · 되돌리기(2026-12-18 오너 결정 C안 · 클라우드 편집자·관리자만) =====
// 서버: cloud/src/edit-log.js(쓰기 호출마다 한 줄 · 장의 예전 판 · 자동 스냅샷) · history.tools.js(읽기·되돌리기).
// 묶기는 여기서 그릴 때만 한다(같은 사람 · 같은 장 · 같은 종류 · 5분 안 — 서버 줄은 그대로). 발표 화면·보기 링크에는 없다.
const HIST_GROUP_MS = 5 * 60_000;
const hist = { filter: "all", slideId: null, entries: [], next: null, loading: false, service: null, seq: 0, loadSeq: 0, reloadT: null };
const canHistory = () => !!state.cloud && ["editor", "admin"].includes(state.role);
const histVisible = () => panelTab === "history" && !$("history-pane").hidden;
const presentingThisService = () => presentSessions.some((x) => x.live && x.service_id === state.serviceId);

// 누가 — 이메일 앞부분(전체는 풍선 도움말) · AI(원격 MCP) · 주보 자동화
const CLIENT_NAMES = { "claude-ai": "Claude", "claude-code": "Claude Code", "claude": "Claude" };
function histWho(actor, kind, client) {
  const id = String(actor || "");
  if (id === "bot:weekly-bulletin") return { name: "주보 자동화", full: id, kind: "auto" };
  if (id.startsWith("bot:")) return { name: `자동화 (${id.slice(4)})`, full: id, kind: "auto" };
  return { name: id ? id.split("@")[0] : "알 수 없음", full: id + (client ? ` · ${client}` : ""), kind, client: client ? (CLIENT_NAMES[client] || client) : null };
}
// slides.updated_by 글자("kim@example.org (claude-ai)" · "bot:weekly-bulletin (…)" · "kim@example.org") → 이름
function whoFromLabel(label) {
  const m = /^(.*?)\s*\(([^)]*)\)$/.exec(String(label || ""));
  const id = m ? m[1] : String(label || "");
  return histWho(id, id.startsWith("bot:") ? "auto" : m ? "ai" : "person", m && !id.startsWith("bot:") ? m[2] : null);
}
const hhmm = (d) => d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
function dayKey(d) { return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function dayLabel(d) {
  const today = new Date(), y = new Date(Date.now() - 86400_000);
  const base = d.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" }).replace(/\s*\((.)\)$/, " ($1)");
  if (dayKey(d) === dayKey(today)) return `오늘 · ${base}`;
  if (dayKey(d) === dayKey(y)) return `어제 · ${base}`;
  return base;
}
function whenText(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return dayKey(d) === dayKey(new Date()) ? hhmm(d) : `${d.toLocaleDateString("ko-KR", { month: "long", day: "numeric" })} ${hhmm(d)}`;
}
// 장 id들 → 지금 번호("4번" · "4-7번" · "4번 외 2장" · "지운 장")
function histSlideLabel(ids, count) {
  const pos = new Map(slides().map((s, i) => [s.id, i + 1]));
  const nums = ids.map((id) => pos.get(id)).filter(Boolean).sort((a, b) => a - b);
  if (!ids.length) return count ? { text: `${count}장` } : null;
  if (!nums.length) return { text: "지운 장", gone: true };
  const run = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  const more = Math.max(count, ids.length) - nums.length;
  let text = nums.length === 1 ? `${nums[0]}번` : run ? `${nums[0]}-${nums[nums.length - 1]}번` : `${nums[0]}번 외 ${nums.length - 1}장`;
  if (more > 0 && nums.length) text += ` (+${more})`;
  return { text };
}

// 그릴 때 묶기: 같은 사람 · 같은 한 장 · 같은 종류 · 앞 줄과 5분 안
function groupHistory(entries) {
  const out = [];
  for (const e of entries) {
    const g = out[out.length - 1];
    const one = e.slide_ids?.length === 1 && e.slide_count === 1 ? e.slide_ids[0] : null;
    if (g && one && g.slide === one && g.actor === e.actor && g.cat === e.cat && e.cat !== "restore" && e.cat !== "delete"
        && Date.parse(g.items[g.items.length - 1].at) - Date.parse(e.at) <= HIST_GROUP_MS) {
      g.items.push(e);
      continue;
    }
    out.push({ actor: e.actor, cat: e.cat, slide: one, items: [e] });
  }
  return out;
}

// refresh = 남의·내 고침 뒤 다시 읽기: 지금 줄을 비우지 않고(읽는 중… 없음) 첫 쪽만 새로 받아 앞에 붙인다 —
// "더 보기"로 늘린 쪽과 보던 자리는 그대로(예전엔 고칠 때마다 100줄로 줄고 맨 위로 튀었다 — 리뷰 PR #33).
async function loadHistory({ more = false, refresh = false } = {}) {
  if (!canHistory() || !state.serviceId) return;
  if (refresh && (hist.service !== state.serviceId || !hist.entries.length)) refresh = false;
  // "더 보기"·처음 읽기가 가는 중이면 다시 읽기는 미룬다 — 예전엔 다시 읽기가 seq를 올려 그 답을 버리고
  // loading이 풀리지 않아 단추가 "읽는 중…"에 멈췄다(리뷰 PR #33).
  if (refresh && hist.loading) { clearTimeout(hist.reloadT); hist.reloadT = setTimeout(() => loadHistory({ refresh: true }), 900); return; }
  const seq = ++hist.seq;
  if (!refresh) hist.loadSeq = seq;
  if (!refresh && (!more || hist.service !== state.serviceId)) { hist.entries = []; hist.next = null; hist.service = state.serviceId; }
  if (!refresh) { hist.loading = true; renderHistory(); }
  try {
    const args = { service_id: state.serviceId };
    if (hist.filter === "slide" && hist.slideId) args.slide_id = hist.slideId;
    if (hist.filter === "person" || hist.filter === "machine") args.kind = hist.filter;
    if (more && hist.next) args.before_id = hist.next;
    const r = await callTool("list_edit_log", args);
    if (seq !== hist.seq) {
      // 버린 다시 읽기(그 사이 "더 보기"가 나갔다) — 새 줄을 놓치지 않게 한 번 더
      if (refresh) historyChanged(hist.service);
      return;
    }
    if (refresh) {
      const fresh = r.entries;
      const oldest = fresh.length ? fresh[fresh.length - 1].id : Infinity;
      const kept = hist.entries.filter((e) => e.id < oldest);
      // 새 쪽이 예전 줄과 겹치거나(사이가 비지 않음) 새 쪽이 끝까지 읽혔으면 이어 붙인다. 사이에 100줄 넘게 쌓였으면 새 쪽만.
      const joined = !r.next_before || (kept.length && hist.entries.some((e) => e.id >= oldest));
      hist.entries = joined ? [...fresh, ...kept] : fresh;
      hist.next = joined ? (kept.length ? hist.next : r.next_before) : r.next_before;
      renderHistory({ keepScroll: true });
      return;
    }
    hist.entries = more ? [...hist.entries, ...r.entries] : r.entries;
    hist.next = r.next_before;
  } catch (e) {
    if (seq === hist.seq && !refresh) failed("기록을 읽지 못했습니다", e);
  } finally {
    // 버린 답이라도 마지막 읽기(다시 읽기 말고)면 loading을 푼다 — 단추가 "읽는 중…"에 남지 않게
    if (!refresh && seq === hist.loadSeq) { hist.loading = false; renderHistory(); }
  }
}
// 이 예배가 바뀌었다(남의 알림 · 내 쓰기) → 기록 탭이 보이면 잠시 뒤 첫 쪽을 다시 읽어 앞에 붙인다(보던 자리 유지)
function historyChanged(serviceId) {
  if (!canHistory() || !histVisible()) return;
  if (serviceId && serviceId !== state.serviceId) return;
  clearTimeout(hist.reloadT);
  hist.reloadT = setTimeout(() => loadHistory({ refresh: true }), 900);
}

// 기록 목록을 다시 그려도 보던 줄이 화면의 같은 높이에 남게 — 스크롤하는 상자(패널 · 휴대폰 속성 화면)를 찾아
// 맨 위에 보이던 줄(묶음의 가장 오래된 줄 id — 새 줄이 묶음에 붙어도 그대로)을 기억했다가 되돌린다. 맨 위를 보던 중이면 새 줄이 보이게 맨 위.
function scrollBox(el) {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement;
}
function histAnchor(list) {
  const box = scrollBox(list);
  if (!box || box.scrollTop < 4) return null;
  const top = box === document.scrollingElement ? 0 : box.getBoundingClientRect().top;
  for (const row of list.querySelectorAll(".hist-row")) {
    const r = row.getBoundingClientRect();
    if (r.bottom > top + 1) return { box, key: row.dataset.anchor, off: r.top - top, scrollTop: box.scrollTop };
  }
  return { box, key: null, scrollTop: box.scrollTop };
}
function restoreHistAnchor(list, a) {
  if (!a) return;
  const row = a.key && list.querySelector(`.hist-row[data-anchor="${CSS.escape(a.key)}"]`);
  if (!row) { a.box.scrollTop = a.scrollTop; return; }
  const top = a.box === document.scrollingElement ? 0 : a.box.getBoundingClientRect().top;
  a.box.scrollTop += row.getBoundingClientRect().top - top - a.off;
}

function setHistFilter(f) {
  hist.filter = f;
  if (f === "slide") hist.slideId = state.selected;
  for (const b of document.querySelectorAll(".hist-chip")) {
    const on = b.dataset.hf === f;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  }
  loadHistory();
}
// 슬라이드 속성의 "이 장 기록 ›" — 기록 탭을 그 장만으로
function openSlideHistory() {
  if (!state.selected) return;
  setPanelTab("history", { filter: "slide" });
}

function renderHistory({ keepScroll = false } = {}) {
  const list = $("hist-list");
  if (!list) return;
  const anchor = keepScroll ? histAnchor(list) : null;
  const sel = state.selected;
  const chip = $("hist-chip-slide");
  if (chip) {
    const n = slides().findIndex((s) => s.id === sel) + 1;
    chip.textContent = n ? `${n}번 장만` : "이 장만";
    chip.disabled = !sel;
  }
  if (hist.filter === "slide" && sel && hist.slideId !== sel && histVisible()) { hist.slideId = sel; loadHistory(); return; }
  list.replaceChildren();
  $("hist-snaps").hidden = !!state.readonly;
  if (!state.serviceId) { list.appendChild(elx("p", "muted hist-empty", "예배 순서를 먼저 선택하세요.")); $("hist-more").hidden = true; return; }
  if (!hist.entries.length) {
    list.appendChild(elx("p", "muted hist-empty", hist.loading ? "읽는 중…" : "아직 기록이 없습니다. 이 예배를 고치면 여기에 남습니다."));
    $("hist-more").hidden = true;
    return;
  }
  let day = null;
  for (const g of groupHistory(hist.entries)) {
    const top = g.items[0], first = g.items[g.items.length - 1];
    const d = new Date(top.at);
    if (dayKey(d) !== day) { day = dayKey(d); list.appendChild(elx("div", "hist-day", dayLabel(d))); }
    list.appendChild(histRow(g, top, first));
  }
  const more = $("hist-more");
  more.hidden = !hist.next;
  more.disabled = hist.loading;
  more.textContent = hist.loading ? "읽는 중…" : "더 보기";
  restoreHistAnchor(list, anchor);
}

function histRow(g, top, first) {
  const ids = top.slide_ids || [];
  const row = elx("div", "hist-row" + (state.selected && ids.includes(state.selected) ? " cur" : ""));
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  row.dataset.id = String(top.id);
  row.dataset.anchor = String(first.id);   // 묶음의 가장 오래된 줄 — 새 줄이 이 묶음에 붙어도 바뀌지 않는다(다시 그릴 때 보던 자리)
  const w = histWho(top.actor, top.kind, top.client);
  const head = elx("div", "hr-top");
  head.appendChild(elx("span", "hr-time", hhmm(new Date(top.at))));
  if (w.kind !== "person") head.appendChild(elx("span", `hr-badge ${w.kind}`, w.kind === "ai" ? "AI" : "자동"));
  const whoEl = elx("span", "hr-who");
  if (w.kind === "person") whoEl.appendChild(elx("span", "hr-av", (w.name[0] || "?")));
  whoEl.appendChild(document.createTextNode(w.name));
  whoEl.title = w.full;                     // 마우스를 올리면 전체 이메일
  whoEl.setAttribute("aria-label", w.full || w.name);
  head.appendChild(whoEl);
  if (w.client) head.appendChild(elx("span", "hr-client", `· ${w.client}`));
  const lab = histSlideLabel(ids, top.slide_count);
  if (lab) head.appendChild(elx("span", "hr-slides" + (lab.gone ? " gone" : ""), lab.text));
  const sum = elx("div", "hr-sum");
  sum.appendChild(elx("b", "", top.summary));
  if (g.items.length > 1) sum.appendChild(elx("span", "hr-n", `${g.items.length}번 고침 · 묶음`));
  row.append(head, sum);
  // 따온 글: 묶음이면 처음 예전 글 → 마지막 새 글
  const q0 = first.quote?.[0], q1 = top.quote?.[1];
  const detail = (q0 != null && q1 != null) ? `“${q0}” → “${q1}”` : top.detail;
  if (detail) row.appendChild(elx("div", "hr-detail", detail));
  // 길게 누르기(손가락 기기) = 전체 이메일 · 무엇을 했나를 알림으로
  let pressT = null;
  row.addEventListener("touchstart", () => { pressT = setTimeout(() => { pressT = null; ui.toast(`${w.full || w.name} · ${whenText(top.at)} · ${top.summary}`); }, 600); }, { passive: true });
  row.addEventListener("touchend", () => clearTimeout(pressT));
  row.addEventListener("touchmove", () => clearTimeout(pressT), { passive: true });
  const acts = histActions(g, top, first);
  if (acts) row.appendChild(acts);
  const go = () => {
    const there = ids.find((id) => slides().some((s) => s.id === id));
    if (there) jumpToSlide(there);   // 휴대폰은 그 장의 편집 화면으로(jumpToSlide)
  };
  row.onclick = (e) => { if (!e.target.closest("button")) go(); };
  row.onkeydown = (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === row) { e.preventDefault(); go(); } };
  return row;
}

// 줄의 단추: 이 때로 되돌리기(한 장) · 되살리기(지운 장)
function histActions(g, top, first) {
  if (state.readonly) return null;
  const box = elx("div", "hr-acts");
  const exist = new Set(slides().map((s) => s.id));
  const ids = top.slide_ids || [];
  if (top.cat === "delete") {
    const gone = ids.filter((id) => !exist.has(id));
    if (gone.length) {
      const b = elx("button", "mini", gone.length > 1 ? `되살리기 (${gone.length}장)` : "되살리기");
      b.type = "button";
      b.onclick = (e) => { e.stopPropagation(); undeleteFromHistory(top, gone); };
      box.appendChild(b);
    }
  } else {
    // 한 장 줄이거나, "이 장만"으로 보고 있으면 그 장
    const target = ids.length === 1 ? ids[0] : (hist.filter === "slide" && ids.includes(hist.slideId) ? hist.slideId : null);
    const revAfter = target ? top.revs?.[target] : null;
    if (target && exist.has(target) && Number.isInteger(revAfter)) {
      const b = elx("button", "mini", "이 때로 되돌리기…");
      b.type = "button";
      b.onclick = (e) => { e.stopPropagation(); restoreFromHistory(target, top, first); };
      box.appendChild(b);
    }
  }
  return box.childNodes.length ? box : null;
}

// 판 → 썸네일용 장 객체
const versionSlide = (v) => v && ({ id: `v-${v.slide_id}-${v.rev}`, background: v.background, elements: v.elements || [], hidden: v.hidden, transition: v.transition });

// 되돌린 장·예배 안에 정리 작업이 이미 지운 파일(deleted_media)이 있으면 알린다 — 기록·스냅샷은 "쓰는 곳"이 아니라 파일이 남아 있지 않을 수 있다
function deletedMediaText(list) {
  if (!list?.length) return "";
  const KO = { video: "영상", audio: "음원", image: "이미지" };
  const by = {};
  for (const m of list) by[KO[m.kind] || "파일"] = (by[KO[m.kind] || "파일"] || 0) + 1;
  const what = Object.entries(by).map(([k, n]) => `${k} ${n}개`).join(" · ");
  return `4주 동안 쓰지 않아 지워진 파일(${what})이 들어 있습니다 — 그 자리는 비어 보이고 발표 화면에도 나오지 않습니다. 다시 쓰려면 파일을 새로 올려 주세요.`;
}
async function noteDeletedMedia(r, title) {
  const msg = deletedMediaText(r?.deleted_media);
  if (msg) await ui.alert({ title, message: msg });
}

async function restoreFromHistory(slideId, top, first) {
  const n = slides().findIndex((s) => s.id === slideId) + 1;
  const cur = slides().find((s) => s.id === slideId);
  if (!cur) return;
  const baseRev = cur.rev;   // 창을 연 때 본 판 — 창이 떠 있는 사이 누가 고치면 서버가 거절한다(실행 취소와 같은 규칙)
  let after, before;
  try {
    const a = await callTool("get_slide_versions", { slide_id: slideId, rev: top.revs[slideId] });
    after = a.after;
    before = first === top ? a.before : (await callTool("get_slide_versions", { slide_id: slideId, rev: first.revs[slideId] })).before;
  } catch (e) { failed("예전 판을 읽지 못했습니다", e); return; }
  const w = histWho(top.actor, top.kind, top.client);
  const when = whenText(top.at);
  const pick = await ui.sheet({
    title: `${n}번 장을 되돌릴까요?`,
    message: `${when} · ${w.name} · ${top.summary}. 고른 모습으로 이 장의 내용(요소·배경·숨김)을 되돌립니다. 지금 모습도 기록에 남아 다시 되돌릴 수 있습니다.`,
    wide: true,
    build: (done) => {
      const cards = elx("div", "hv-cards");
      const card = (label, v, value, why) => {
        const c = elx("div", "hv-card");
        if (v) c.appendChild(buildThumb(versionSlide(v)));
        else c.appendChild(elx("div", "muted hv-note", "남은 판이 없습니다"));
        const cap = elx("div", "hv-cap");
        cap.appendChild(elx("b", "", label));
        if (v?.hidden) cap.appendChild(elx("span", "hv-hidden", "숨김"));
        if (v?.made_at) cap.appendChild(document.createTextNode(` · ${whenText(v.made_at)}`));
        c.appendChild(cap);
        // 판에는 숨김도 들어 있다 — 되돌리면 숨김도 바뀐다는 것을 눈에 띄게(예배 중 몰래 다시 보이지 않게 · 리뷰 PR #33)
        if (value && v && !why && !!v.hidden !== !!cur.hidden) {
          c.appendChild(elx("div", "hv-warn", v.hidden ? "⚠ 되돌리면 이 장이 숨겨집니다(발표에서 빠짐)" : "⚠ 되돌리면 숨긴 이 장이 다시 보입니다(발표에 나옴)"));
        }
        if (value) {
          const b = elx("button", "mini" + (value === "before" ? " accent" : ""), why || "이 모습으로 되돌리기");
          b.type = "button";
          b.disabled = !!why;
          if (value === "before" && !why) b.dataset.autofocus = "";
          b.onclick = () => done(value);
          c.appendChild(b);
        }
        return c;
      };
      const same = (v) => v && v.rev === baseRev;
      cards.append(
        card(first === top ? "이 고침 전" : "묶음 전", before, "before", !before ? "되돌릴 판 없음" : same(before) ? "지금과 같음" : null),
        card(first === top ? "이 고침 뒤" : "묶음 뒤", after, "after", !after ? "되돌릴 판 없음" : same(after) || after.current ? "지금과 같음" : null),
        card("지금", { ...cur, slide_id: cur.id, made_at: cur.updated_at }, null),
      );
      return cards;
    },
  });
  if (!pick) return;
  const v = pick === "before" ? before : after;
  const label = `${when} ${top.summary} — ${pick === "before" ? "고치기 전" : "고친 뒤"}으로`;
  await doRestore(async () => {
    const r = await callTool("restore_slide_version", { service_id: state.serviceId, slide_id: slideId, rev: v.rev, base_rev: baseRev, label });
    toast(`${n}번 장을 되돌렸습니다 — 기록에서 다시 되돌릴 수 있습니다`);
    await noteDeletedMedia(r, `${n}번 장을 되돌렸습니다 — 파일이 지워졌습니다`);
  });
}

async function undeleteFromHistory(top, gone) {
  const n = gone.length;
  await doRestore(async () => {
    const r = await callTool("undelete_slides", { service_id: state.serviceId, slide_ids: gone });
    toast(`${r.restored.length}장을 되살렸습니다${r.skipped?.length ? ` · ${r.skipped.length}장은 건너뜀` : ""}`);
    await noteDeletedMedia(r, `${r.restored.length}장을 되살렸습니다 — 파일이 지워졌습니다`);
  }, { ask: { title: `지운 장 ${n}장을 되살릴까요?`, message: `${whenText(top.at)}에 지운 ${top.detail || `${n}장`}을 원래 자리 가까이에 되살립니다.`, confirmText: "되살리기" } });
}

// 되돌리기 공통: 발표 중인 예배면 먼저 위험 확인(출력이 바뀐다) → 부르기 → 거절은 분명한 알림 → 최신으로
async function doRestore(fn, { ask = null } = {}) {
  if (presentingThisService()) {
    const ok = await ui.confirm({ title: "발표 중인 예배입니다", danger: true, confirmText: "그래도 되돌리기",
      message: "지금 발표 화면에 나가는 예배라, 되돌리면 출력 화면도 바로 바뀝니다. 계속할까요?" });
    if (!ok) return;
  } else if (ask && !(await ui.confirm(ask))) return;
  try {
    await fn();
  } catch (e) {
    await ui.alert({ title: e?.code === "CONFLICT" ? "되돌리지 못했습니다 — 그 사이 바뀌었습니다" : "되돌리지 못했습니다", message: e?.message || String(e) });
  }
  await refresh().catch(() => {});
  loadHistory({ refresh: true });   // 보던 줄·자리 그대로 새 줄만 앞에
}

// 예배 스냅샷(그때 모습 통째로) → 새 예배로 되살리기(지금 예배는 그대로)
const SNAP_REASON = (r) => (/^auto-daily/.test(r || "") ? "하루 첫 고침 전(자동)" : /^auto-before-delete/.test(r || "") ? "많이 지우기 전(자동)" : /^build_weekly_service/.test(r || "") ? "주보로 만들기 전" : r || "스냅샷");
async function openSnapshots() {
  if (!state.serviceId) return;
  let snaps;
  try { snaps = (await callTool("get_service_snapshots", { service_id: state.serviceId })).snapshots || []; }
  catch (e) { failed("스냅샷을 읽지 못했습니다", e); return; }
  const picked = await ui.sheet({
    title: "예배 스냅샷",
    message: "그때 예배를 통째로 떠 둔 것입니다(하루 첫 고침 전 · 10장 이상 지우기 전 · 주보 만들기 전 — 자동은 예배마다 최근 14개, 주보 만들기 전은 따로 30개). 되살리면 새 예배가 생기고 지금 예배는 그대로입니다.",
    wide: true,
    build: (done) => {
      const box = elx("div", "snap-list");
      if (!snaps.length) box.appendChild(elx("p", "muted", "아직 스냅샷이 없습니다."));
      for (const s of snaps) {
        const row = elx("div", "snap-row");
        const meta = elx("div", "snap-meta");
        meta.appendChild(elx("b", "", `${whenText(s.taken_at)} · ${SNAP_REASON(s.reason)}`));
        meta.appendChild(document.createTextNode(`${s.title || ""} · ${s.slides}장 · ${histWho(s.taken_by, "person").name}`));
        const b = elx("button", "mini", "새 예배로 되살리기");
        b.type = "button";
        b.onclick = () => done(s);
        row.append(meta, b);
        box.appendChild(row);
      }
      return box;
    },
  });
  if (!picked) return;
  const when = whenText(picked.taken_at);
  const ok = await ui.confirm({ title: "새 예배로 되살릴까요?", confirmText: "새 예배로 되살리기",
    message: `${when}의 “${picked.title || "예배"}”(${picked.slides}장)를 새 예배로 만듭니다. 지금 예배는 바뀌지 않습니다.` });
  if (!ok) return;
  let r;
  try { r = await callTool("restore_snapshot_as_service", { snapshot_id: picked.id, label: `${when} · ${SNAP_REASON(picked.reason)}` }); }
  catch (e) { await ui.alert({ title: "되살리지 못했습니다", message: e?.message || String(e) }); return; }
  const gone = [deletedMediaText(r.deleted_media), r.date_replaced ? dateReplacedText(r.date_replaced) : ""].filter(Boolean).join("\n\n");
  const open = await ui.confirm({ title: "새 예배를 만들었습니다", message: `“${r.title}” — 지금 열까요?${gone ? `\n\n${gone}` : ""}`, confirmText: "열기", cancelText: "그대로" });
  if (open) await loadServices(r.service_id);
  else await loadServices(state.serviceId);
}

// 슬라이드 속성의 "마지막 수정 … · 이 장 기록 ›"(slides.updated_at · updated_by — 따로 읽지 않는다)
function renderLastEdit(slide) {
  const box = $("insp-last");
  if (!box) return;
  const show = !!state.cloud && !state.editingTemplate && !!slide?.updated_at;
  box.hidden = !show;
  if (!show) return;
  const w = whoFromLabel(slide.updated_by);
  const t = $("insp-last-text");
  t.textContent = `마지막 수정 ${w.kind === "ai" ? "AI · " : ""}${w.name} · ${whenText(slide.updated_at)}`;
  t.title = w.full;
  $("insp-last-hist").hidden = !canHistory();
}

// 이 장으로 가기(사운드 탭의 장 번호) — 고르고 목록에서 보이게. 휴대폰은 그 장의 편집 화면으로.
function jumpToSlide(id) {
  if (!slides().some((s) => s.id === id)) return;
  setSingleSelection(id);
  state.mode = "list";
  if (document.body.dataset.pane) setPane("canvas");
  render();
  document.querySelector(`.slide-row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
}
// fkey = 다시 그린 뒤 포커스를 같은 단추로 돌려놓을 이름. 숨긴 장이면 작은 "숨김"을 붙인다
// (발표의 ←/→는 숨긴 장을 건너뛴다 — 그래도 번호로 가면 보일 수 있어 목록엔 남긴다).
function slideJump(i, fkey) {
  const s = slides()[i];
  const b = elx("button", "mini sd-jump", `${i + 1}장`);
  b.type = "button";
  b.dataset.fkey = fkey;
  b.title = `${i + 1}. ${slideLabel(s) || ""}${s.hidden ? " (숨김)" : ""} — 이 장으로 가기`;
  b.onclick = () => jumpToSlide(s.id);
  if (!s.hidden) return b;
  const w = elx("span", "sd-jumpwrap");
  w.append(b, elx("span", "sd-hidden", "숨김"));
  return w;
}

// 사운드 탭. 다시 그리면 이름 칸 포커스·볼륨 끌기가 끊기므로 **내용이 바뀌었을 때만** 다시 그린다
// (render()는 고르기·남의 변경마다 불린다). force = 탭을 열 때.
let soundSig = "";
function renderSoundList(force) {
  const list = $("sound-list");
  if (!list) return;
  const arr = slides();
  const items = tracks();
  const videoSlides = arr.map((s, i) => ({ s, i, v: soundVideos(s) })).filter((x) => x.v.length);
  // 탭 글자 옆 수 = 소리가 나는 것: 파일이 있는 트랙 + 소리 켠 영상이 있는 장(파일 없는 트랙은 발표가 건너뛴다)
  const n = items.filter((t) => t.url).length + videoSlides.length;
  $("ptab-sound-n").hidden = !n;
  $("ptab-sound-n").textContent = n ? String(n) : "";
  $("ptab-sound").setAttribute("aria-label", n ? `사운드 ${n}개` : "사운드");
  const sig = JSON.stringify([state.serviceId, items, arr.map((s) => [s.id, slideLabel(s), !!s.hidden]), videoSlides.map((x) => [x.i, x.v])]);
  if (!force && sig === soundSig) return;
  if (!force && $("sound-pane").hidden) { soundSig = ""; return; }   // 안 보이는 동안엔 수만 — 열 때 그린다
  // 이름·볼륨·고르기 칸을 만지는 중이면 미룬다 — 서명을 **남기지 않으므로** 칸을 떠날 때(focusout) 다시 그린다.
  // 단추(장 번호 · 미리듣기 · 삭제)에 포커스가 있을 땐 미루지 않는다: 예전엔 여기서 서명만 남기고 돌아가
  // 단추를 한 번 누른 뒤엔 남이 더한 트랙·바뀐 장 번호가 탭을 바꿀 때까지 안 보였다(리뷰 재현).
  const fe = document.activeElement;
  const typing = fe && $("sound-pane").contains(fe) && /^(INPUT|SELECT|TEXTAREA)$/.test(fe.tagName);
  if (!force && typing) return;
  soundSig = sig;
  const refocus = fe && $("sound-pane").contains(fe) ? fe.dataset.fkey : null;
  list.replaceChildren();
  $("sound-add").disabled = !state.serviceId;
  $("sound-pick").hidden = !canMedia();
  $("sound-pick").disabled = !state.serviceId;
  if (!state.serviceId) { list.appendChild(elx("p", "muted", "예배 순서를 먼저 선택하세요.")); $("sound-videos").hidden = true; return; }
  if (!items.length) {
    list.appendChild(elx("p", "muted", "아직 사운드 트랙이 없습니다. “＋ 음악 파일 추가”로 mp3·m4a·wav 파일을 올리세요."));
  }
  pbReleaseExcept(items.filter((t) => t.url).map((t) => `audio:${t.id}`), "audio");   // 지운 트랙의 미리듣기는 놓는다
  for (const t of items) {
    const row = elx("div", "sound-row");

    const head = elx("div", "sd-head");
    const name = document.createElement("input");
    name.type = "text"; name.className = "sd-name"; name.value = t.name || "";
    name.setAttribute("aria-label", "트랙 이름");
    name.dataset.fkey = `name:${t.id}`;
    name.onchange = () => saveTrack(t.id, { name: name.value });
    const del = elx("button", "mini danger sd-del", "삭제");
    del.dataset.fkey = `del:${t.id}`;
    del.onclick = () => removeTrack(t.id, t.name);
    head.append(name, del);

    // 쓰는 곳 — 장 번호를 누르면 그 장으로 간다
    const where = elx("div", "sd-where");
    const w = trackWindow(t, arr);
    if (!t.url) where.append(elx("span", "sd-warn", "음악 파일 없음 — 발표에서 재생 안 됨"));
    else if (!w) where.append(elx("span", "muted", "구간 없음 — 시작 슬라이드를 고르세요"));
    // 끝이 시작보다 앞(끝 고르기는 모든 장을 보여 주고, 순서를 바꿔도 뒤집힌다) — 발표는 이 트랙을 틀지 않는다.
    // trackWindow는 발표와 똑같이 두고(시험이 소스로 비교) 여기서만 가른다.
    else if (w.end < w.start) where.append(elx("span", "sd-warn", "구간 없음 — 끝이 시작보다 앞(발표에서 재생 안 됨)"));
    else {
      where.append(elx("span", "sd-lab", "재생"), slideJump(w.start, `jump:${t.id}:s`));
      if (w.end !== w.start) where.append(elx("span", "sd-dash", "–"), slideJump(w.end, `jump:${t.id}:e`));
      where.append(elx("span", "sd-span muted", `${w.end - w.start + 1}장`));
    }

    const range = elx("div", "sd-range");
    const ss = slideSelect(t.start_slide_id, null, (v) => saveTrack(t.id, { start_slide_id: v }));
    const es = slideSelect(t.end_slide_id, "예배 끝까지", (v) => saveTrack(t.id, { end_slide_id: v }));
    ss.dataset.fkey = `start:${t.id}`; ss.setAttribute("aria-label", "시작 슬라이드");
    es.dataset.fkey = `end:${t.id}`; es.setAttribute("aria-label", "끝 슬라이드");
    range.append(elx("span", "sd-lab", "시작"), ss, elx("span", "sd-lab", "끝"), es);
    const opts = elx("div", "sd-opts");
    { const lab = elx("label", "sd-check", "반복");
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = t.loop !== false; cb.dataset.fkey = `loop:${t.id}`;
      cb.onchange = () => saveTrack(t.id, { loop: cb.checked });
      lab.prepend(cb); opts.appendChild(lab); }
    { const lab = elx("label", "sd-vol", "볼륨");
      const r = document.createElement("input");
      r.dataset.fkey = `vol:${t.id}`;
      r.type = "range"; r.min = 0; r.max = 1; r.step = 0.05; r.value = t.volume == null ? 0.8 : t.volume;
      r.onchange = () => saveTrack(t.id, { volume: Number(r.value) });
      r.oninput = () => { if (previewAudio?.dataset.trackId === t.id) previewAudio.volume = Number(r.value); };
      lab.appendChild(r); opts.appendChild(lab); }
    // 시작 페이드: 0.15초면 귀에는 바로 들린다(임팩트 유지). 크게 주면 서서히 스며든다.
    { const lab = elx("label", "sd-fade", "시작 페이드");
      const n = document.createElement("input");
      n.type = "number"; n.min = 0; n.max = 10; n.step = 0.05; n.dataset.fkey = `fade:${t.id}`;
      n.value = t.fade_in == null ? 0.15 : t.fade_in;
      n.title = "0 = 바로 최대 음량 · 0.15 = 즉시 느낌(기본) · 1~3 = 서서히 커짐";
      n.onchange = () => saveTrack(t.id, { fade_in: Number(n.value) });
      lab.append(n, elx("span", "sd-unit", "초")); opts.appendChild(lab); }

    row.append(head, where, range, opts);
    // 보관(올린 파일 — 자동 삭제까지 남은 날). 클라우드 편집자·관리자만 · 한 번의 요청으로 채운다(mlib.fillKeep)
    if (t.url && canMedia()) { const k = elx("div", "media-keep-inline"); k.dataset.keepUrl = t.url; k.hidden = true; row.appendChild(k); }
    // 재생 구간 — 음악 파일의 어디부터 어디까지(▶ = 미리듣기). 발표는 시작 장에서 이 지점부터, 끝 지점이나 끝 장 중 먼저 오는 곳에서 멈춘다.
    if (t.url) {
      const m = pbMediaFor("audio", t.id, t.url);
      m.volume = t.volume == null ? 0.8 : t.volume;
      row.appendChild(createPlayBar({
        media: m, range: t, label: `“${t.name || "트랙"}” 재생 구간`, fkey: `pb:${t.id}`,
        onPlay: (x) => pbStartPreview(x, t.id),
        onChange: (v) => saveTrack(t.id, v),
      }));
    }
    list.appendChild(row);
  }

  if (canMedia()) mlib.fillKeep(list);
  // 소리 켠 영상(영상 요소 · 배경 영상) — 트랙과 따로, 장마다 한 줄
  const vbox = $("sound-videos");
  vbox.replaceChildren();
  vbox.hidden = !videoSlides.length;
  // 배경 영상 미리 듣기(▶) — 같은 주소는 한 번만(여러 장에 같은 배경이 흔하다)
  const bgUrls = [...new Set(videoSlides.flatMap((x) => x.v.filter((y) => y.kind === "background").map((y) => y.url)))];
  pbReleaseExcept(bgUrls.map((u) => `sbgv:${u}`), "sbgv");
  const listened = new Set();
  if (videoSlides.length) {
    vbox.appendChild(elx("div", "sd-group", "소리 켠 영상"));
    for (const { s, i, v } of videoSlides) {
      const row = elx("div", "sd-video");
      const kinds = [...new Set(v.map((x) => (x.kind === "background" ? "배경 영상" : "영상")))].join(" · ");
      row.append(slideJump(i, `vjump:${s.id}`), elx("span", "sd-vlabel", slideLabel(s) || ""), elx("span", "muted sd-vkind", kinds));
      const bgUrl = v.find((y) => y.kind === "background")?.url;
      if (bgUrl && !listened.has(bgUrl)) {
        listened.add(bgUrl);
        const m = pbMediaFor("sbgv", bgUrl, bgUrl);
        m.hidden = true;   // 사운드 탭에선 소리만(화면은 캔버스·속성에서) — 줄이 커지지 않게
        const box = elx("div", "pb-wrap sd-listen");
        box.append(m, createPlayBar({ media: m, ranged: false, label: `${i + 1}번 장 배경 영상 미리 듣기`, fkey: `sbgv:${s.id}`, onPlay: (x) => pbStartPreview(x, null) }));
        row.appendChild(box);
      }
      vbox.appendChild(row);
    }
  }
  // 다시 그리기 전에 단추에 있던 포커스를 같은 단추로(키보드 사용자가 자리를 잃지 않게)
  if (refocus) $("sound-pane").querySelector(`[data-fkey="${CSS.escape(refocus)}"]`)?.focus({ preventScroll: true });
}

async function saveTrack(track_id, fields) {
  try {
    await callTool("update_track", { service_id: state.serviceId, track_id, fields });
    await refresh();
    renderSoundList(true);
    msg("sound-status", "저장됨");
  } catch (e) { msg("sound-status", e.message, true); }
}

async function removeTrack(track_id, name) {
  if (!(await ui.confirm({ title: `“${name || "이 트랙"}”을 뺄까요?`, message: "이 예배의 사운드 트랙 목록에서 뺍니다. 올린 음악 파일은 지우지 않습니다.",
    confirmText: "빼기", danger: true }))) return;
  stopTrackPreview();
  await callTool("remove_track", { service_id: state.serviceId, track_id });
  await refresh();
  renderSoundList(true);
}

// 올린 음원에서 고르기 → 트랙 추가(같은 주소 — 새로 올리지 않는다). 기본 구간은 올리기와 같다.
async function addTrackFromLibrary(got) {
  if (!state.serviceId) return;
  try {
    await callTool("add_track", {
      service_id: state.serviceId, url: got.url,
      name: String(got.label || got.name || "트랙").replace(/\.[^.]+$/, ""),
      start_slide_id: state.selected || slides()[0]?.id,
    });
    await refresh();
    renderSoundList(true);
    msg("sound-status", "추가됨(올린 파일 다시 씀) — 시작·끝 슬라이드를 지정하세요");
  } catch (e) { msg("sound-status", e.message, true); }
}

// 음악 파일 업로드 → 트랙 추가(기본 구간: 선택한 슬라이드 ~ 예배 끝).
async function addTrackFile(file) {
  msg("sound-status", `${file.name} 업로드 중…`);
  try {
    const { url } = await uploadFile(file);
    const start = state.selected || slides()[0]?.id;
    await callTool("add_track", {
      service_id: state.serviceId, url,
      name: file.name.replace(/\.[^.]+$/, ""),
      start_slide_id: start,
    });
    await refresh();
    renderSoundList(true);
    msg("sound-status", "추가됨 — 시작·끝 슬라이드를 지정하세요");
  } catch (e) { msg("sound-status", e.message, true); }
}

// ---- 성구(성경 참조 → 본문 슬라이드) 모달 ----
let bibleRefTimer = null;
let bibleRefParsed = [];   // 마지막 미리보기에서 파싱된 참조

function openBibleRef() {
  if (!state.serviceId) { toast("예배 순서를 먼저 선택하세요"); return; }
  $("bibleref-modal").hidden = false;
  $("bibleref-msg").textContent = "";
  $("bibleref-status").textContent = "";
  previewBibleRefs();
  $("bibleref-input").focus();
}
function closeBibleRef() { $("bibleref-modal").hidden = true; }

// 입력 텍스트를 파싱해 참조 칩으로 미리보기(파싱만 — 빠름, DB 조회 없음).
async function previewBibleRefs() {
  const text = $("bibleref-input").value.trim();
  const box = $("bibleref-preview");
  if (!text) { bibleRefParsed = []; box.className = "bibleref-preview muted"; box.textContent = "해석된 참조가 여기에 표시됩니다."; return; }
  try {
    const { refs } = await callTool("parse_bible_refs", { text });
    bibleRefParsed = refs || [];
    box.className = "bibleref-preview";
    box.replaceChildren();
    if (!bibleRefParsed.length) { box.className = "bibleref-preview muted"; box.textContent = "해석된 참조가 없습니다. 예: 요 3:16-18, 롬 8:1"; return; }
    for (const r of bibleRefParsed) {
      const chip = elx("span", "bibleref-chip", r.ref);
      box.appendChild(chip);
    }
  } catch (e) { box.className = "bibleref-preview muted"; box.textContent = e.message; }
}

// 주보 PDF 업로드 → 빨강 성구 추출 → 입력창 채우고 미리보기.
async function extractBibleRefsFromPdf(file) {
  $("bibleref-status").textContent = "PDF에서 성구 추출 중…";
  try {
    let body;
    if (await isCloud()) {
      // 클라우드: 설치판과 같은 규칙(pdf-refs-core.js)을 브라우저의 pdf.js로 돌린다.
      const { extractRefsInBrowser } = await import("/shared/pdf-browser.js");
      body = await extractRefsInBrowser(await file.arrayBuffer());
    } else {
      const fd = new FormData(); fd.append("file", file);
      const res = await fetch("/api/bible-refs/extract", { method: "POST", body: fd });
      body = await res.json();
      if (!res.ok) throw new Error(body.error || "추출 실패");
    }
    $("bibleref-input").value = (body.refs || []).map((r) => r.ref).join(", ");
    await previewBibleRefs();
    const n = (body.refs || []).length;
    $("bibleref-status").textContent = n ? `${file.name} · 성구 ${n}개 추출됨 (검토 후 추가)` : `${file.name} · 빨강 성구를 찾지 못했어요`;
  } catch (e) { $("bibleref-status").textContent = "추출 실패: " + e.message; }
}

// 파싱된 참조 → 성경 본문 슬라이드 추가(선택한 순서 아래에).
async function addBibleRefSlides() {
  const text = $("bibleref-input").value.trim();
  if (!text) { $("bibleref-msg").textContent = "성경 참조를 입력하세요."; return; }
  const layout = $("bibleref-layout").value;
  const idx = slides().findIndex((s) => s.id === state.selected);
  const position = idx >= 0 ? idx + 1 : undefined;
  $("bibleref-add").disabled = true;
  $("bibleref-msg").className = "msg";
  $("bibleref-msg").textContent = "본문 조회·추가 중…";
  try {
    const res = await callTool("add_bible_ref_slides", { service_id: state.serviceId, text, layout, position });
    await refresh();
    if (res.slide_ids?.length) { setSingleSelection(res.slide_ids[res.slide_ids.length - 1]); render(); }
    const bad = res.unresolved || [];
    if (bad.length) {
      $("bibleref-msg").className = "msg err";
      $("bibleref-msg").textContent = `${res.slide_ids.length}장 추가 · 실패: ${bad.map((b) => b.ref).join(", ")}`;
    } else {
      toast(`성경 본문 ${res.slide_ids.length}장 추가됨`);
      closeBibleRef();
    }
  } catch (e) {
    $("bibleref-msg").className = "msg err";
    $("bibleref-msg").textContent = e.message;
  } finally {
    $("bibleref-add").disabled = false;
  }
}

// ---- PPT 라이브러리 검색 모달 ----
let libSearchTimer = null;
async function openLibrary() {
  $("library-modal").hidden = false;
  try {
    const { library_dir, indexed } = await callTool("get_library_dir");
    $("lib-dir").value = library_dir || "";
    $("lib-status").textContent = library_dir ? `색인 ${indexed}개` : "폴더를 지정하세요";
    if (library_dir && indexed === 0) await reindexLibrary();
    resetPrerenderUi(library_dir || "");
    renderLibResults([]);
    $("lib-query").focus();
  } catch (e) { $("lib-status").textContent = e.message; }
}
function closeLibrary() { prerenderCancel = true; $("library-modal").hidden = true; }

// ---- 폴더 미리 변환 (특정 폴더의 PPT를 미리 이미지로 변환해두기) ----
let prerenderUncached = [];   // 확인(scan)으로 찾은 미변환 파일 경로
let prerenderCancel = false;  // 진행 중 중지 플래그

function resetPrerenderUi(dir) {
  $("lib-pre-dir").value = dir || "";
  prerenderUncached = [];
  $("lib-pre-run").disabled = true;
  $("lib-pre-run").textContent = "⚡ 이 폴더 미리 변환";
  $("lib-pre-status").textContent = "";
  $("lib-pre-bar").hidden = true;
  $("lib-pre-cancel").hidden = true;
}

// 폴더 안의 변환 대상·미변환 수를 확인.
async function scanPrerenderDir() {
  const dir = $("lib-pre-dir").value.trim() || undefined;
  $("lib-pre-status").textContent = "확인 중…";
  try {
    const { files, total, cached } = await callTool("list_library_files", { dir });
    prerenderUncached = files.filter((f) => !f.cached).map((f) => f.path);
    const un = prerenderUncached.length;
    $("lib-pre-status").textContent = `PPT/PDF ${total}개 · 변환됨 ${cached} · 미변환 ${un}`;
    $("lib-pre-run").disabled = un === 0;
    $("lib-pre-run").textContent = un ? `⚡ 미변환 ${un}개 변환` : "⚡ 모두 변환됨";
  } catch (e) { $("lib-pre-status").textContent = e.message; }
}

// 미변환 파일들을 배치로 미리 변환하며 진행률 표시(중지 가능).
async function runPrerenderDir() {
  if (!prerenderUncached.length) return;
  const total = prerenderUncached.length;
  prerenderCancel = false;
  $("lib-pre-run").hidden = true;
  $("lib-pre-cancel").hidden = false;
  $("lib-pre-cancel").textContent = "중지";
  $("lib-pre-bar").hidden = false;
  const BATCH = 4;
  let done = 0, failed = 0;
  for (let i = 0; i < total && !prerenderCancel; i += BATCH) {
    const batch = prerenderUncached.slice(i, i + BATCH);
    try {
      const r = await callTool("prerender_library", { paths: batch });
      failed += (r.failed || []).length;
    } catch { failed += batch.length; }
    done = Math.min(i + BATCH, total);
    $("lib-pre-fill").style.width = Math.round((done / total) * 100) + "%";
    $("lib-pre-status").textContent = `변환 중… ${done}/${total}${failed ? ` (실패 ${failed})` : ""}`;
  }
  $("lib-pre-run").hidden = false;
  $("lib-pre-cancel").hidden = true;
  const stopped = prerenderCancel;
  $("lib-pre-status").textContent = stopped ? `중지됨 · ${done}/${total} 변환` : `완료 · ${done - failed}/${total} 변환${failed ? ` (실패 ${failed})` : ""}`;
  await scanPrerenderDir();       // 남은 미변환 수 갱신
  if ($("lib-query").value.trim()) await searchLibrary();  // 검색 결과 ⚡ 배지 갱신
}
function cancelPrerenderDir() { prerenderCancel = true; $("lib-pre-cancel").textContent = "중지 중…"; }

async function saveLibraryDir() {
  const path = $("lib-dir").value.trim();
  if (!path) return;
  try {
    await callTool("set_library_dir", { path });
    $("lib-status").textContent = "폴더 저장됨 · 색인 중…";
    await reindexLibrary();
  } catch (e) { $("lib-status").textContent = e.message; }
}

// 증분 색인(변경분만). 새 폴더면 전부 신규로 추출됨.
async function reindexLibrary() {
  showBusy("라이브러리 색인 중…", "새/변경된 PPT의 내용을 읽는 중이에요 (처음은 오래 걸릴 수 있어요)");
  try {
    const r = await callTool("index_library", {});
    $("lib-status").textContent = `색인 ${r.files}개 (신규 ${r.added}, 갱신 ${r.updated})`;
  } catch (e) { $("lib-status").textContent = e.message; }
  finally { hideBusy(); }
}

let libResults = [];   // 마지막 검색 결과(미리 변환 대상)

async function searchLibrary() {
  const q = $("lib-query").value.trim();
  if (!q) { libResults = []; renderLibResults([]); return; }
  try {
    const { results } = await callTool("search_library", { query: q });
    libResults = results;
    renderLibResults(results);
  } catch (e) { $("lib-results").innerHTML = `<div class="lib-empty">${e.message}</div>`; }
}

const RENDERABLE_EXT = new Set([".pptx", ".ppt", ".odp", ".pdf"]);

function renderLibResults(results) {
  const root = $("lib-results");
  root.replaceChildren();
  // 미리 변환 버튼: 렌더 대상 중 아직 캐시 안 된 게 있으면 활성화
  const prBtn = $("lib-prerender");
  const pending = results.filter((r) => RENDERABLE_EXT.has(r.ext) && !r.cached).length;
  if (prBtn) { prBtn.disabled = pending === 0; prBtn.textContent = pending ? `⚡ 미리 변환 (${pending})` : "⚡ 모두 변환됨"; }
  if (!results.length) { root.innerHTML = '<div class="lib-empty">검색어를 입력하세요. 제목과 슬라이드 내용에서 찾습니다.</div>'; return; }
  for (const r of results) {
    const row = elx("div", "lib-row");
    const info = elx("div", "info");
    const fname = elx("div", "fname", r.name);
    // 미리 변환돼 있으면 ⚡ 배지(가져오기 즉시)
    if (RENDERABLE_EXT.has(r.ext) && r.cached) fname.append(elx("span", "cached-badge", "⚡ 빠름"));
    info.append(fname);
    info.append(elx("div", "fmeta", `${r.relpath}${r.pages ? " · " + r.pages + "장" : ""}`));
    if (r.snippet) info.append(elx("div", "snip", r.snippet));
    const tag = elx("span", "mtag" + (r.matched_in === "content" ? " content" : ""), r.matched_in === "content" ? "내용" : "제목");
    const imp = elx("button", "mini accent", "가져오기");
    imp.onclick = () => importFromLibrary(r);
    row.append(info, tag, imp);
    root.appendChild(row);
  }
}

// 현재 검색 결과의 PPT/PDF를 미리 이미지로 변환(캐시) → 이후 가져오기가 즉시.
async function prerenderLibResults() {
  const paths = libResults.filter((r) => RENDERABLE_EXT.has(r.ext) && !r.cached).map((r) => r.path);
  if (!paths.length) return;
  const btn = $("lib-prerender");
  btn.disabled = true; btn.textContent = `⚡ 변환 중… (0/${paths.length})`;
  try {
    const res = await callTool("prerender_library", { paths });
    toast(`${res.rendered}개 미리 변환 완료 (${res.pages}장) — 이제 즉시 가져옵니다`);
    await searchLibrary();   // cached 플래그 갱신
  } catch (e) { toast("미리 변환 실패: " + e.message); btn.disabled = false; }
}

async function importFromLibrary(r) {
  if (!state.serviceId) return;
  const isOffice = [".pptx", ".ppt", ".odp"].includes(r.ext);
  showBusy(isOffice ? "PowerPoint 변환 중…" : "가져오는 중…", `${r.name}${isOffice ? " · LibreOffice로 변환" : ""}`);
  try {
    // 현재 선택한 슬라이드 바로 아래로 가져오기(선택 없으면 맨 끝) — 메뉴 임포트와 동일.
    const idx = slides().findIndex((s) => s.id === state.selected);
    const position = idx >= 0 ? idx + 1 : undefined;
    const { slide_ids } = await callTool("import_pdf", { service_id: state.serviceId, path: r.path, position });
    await refresh();
    // 이어서 가져올 때 순서가 유지되도록 마지막 가져온 슬라이드를 선택
    if (slide_ids?.length) { setSingleSelection(slide_ids[slide_ids.length - 1]); render(); }
    clearInterval(busyTimer); busyTimer = null;
    $("busy-msg").textContent = `${slide_ids.length}장 가져왔어요 ✓`;
    $("busy-sub").textContent = "";
    $("busy").querySelector(".spinner").style.display = "none";
    setTimeout(() => { $("busy").querySelector(".spinner").style.display = ""; hideBusy(); }, 900);
  } catch (e) { hideBusy(); failed("가져오기 실패", e); }
}

// ===== 📚 PPT 라이브러리(클라우드) =====
// 자주 쓰는 찬송가·찬양 PPT를 장마다 그림으로 둔 목록(서버 cloud/src/library.js). 찾기·보기 = 누구나, 예배에 넣기 = 자동화·편집자 이상,
// 올리기·고치기·지우기 = 편집자 이상 — 서버가 같은 규칙을 지키므로 화면은 단추를 감출 뿐이다. 그림은 복사하지 않고 같은 /uploads 주소를 쓴다.
const clib = { query: "", category: "", items: [], offset: 0, hasMore: false, item: null, picks: [], cats: [], seq: 0, timer: null };
const clibCanEdit = () => state.cloud && ["editor", "admin"].includes(state.role) && !state.readonly;
const clibCanInsert = () => state.cloud && ["automation", "editor", "admin"].includes(state.role) && !state.readonly;
const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

function clibShow(view) {
  for (const v of ["browse", "item", "upload"]) $(`clib-${v}`).hidden = v !== view;
  $("clib-back").hidden = view === "browse";
  $("clib-new").hidden = view !== "browse" || !clibCanEdit();
  $("clib-count").hidden = view !== "browse";
  if (view === "browse") $("clib-title").textContent = "PPT 라이브러리";
  if (view === "upload") $("clib-title").textContent = "＋ 라이브러리에 새 항목";
}
async function openCloudLibrary() {
  $("clib-modal").hidden = false;
  clibShow("browse");
  await clibSearch();
  if (!document.body.classList.contains("touch")) $("clib-query").focus();
}
function closeCloudLibrary() { $("clib-modal").hidden = true; }

async function clibSearch({ more = false } = {}) {
  const seq = ++clib.seq;
  if (!more) clib.offset = 0;
  const grid = $("clib-grid");
  if (!more && !clib.items.length) grid.replaceChildren(elx("div", "clib-empty", "불러오는 중…"));
  try {
    const r = await callTool("search_library", { query: clib.query, category: clib.category || undefined, limit: 30, offset: clib.offset, categories: !more });
    if (seq !== clib.seq) return;   // 그사이 다른 검색이 나갔다
    clib.items = more ? [...clib.items, ...r.items] : r.items;
    clib.hasMore = r.has_more;
    clib.offset = r.next_offset ?? clib.offset;
    if (r.categories) { clib.cats = r.categories; renderClibCats(); }
    renderClibGrid();
  } catch (e) {
    if (seq !== clib.seq) return;
    grid.replaceChildren(elx("div", "clib-empty", "목록을 못 불러왔습니다: " + e.message));
  }
}
function renderClibCats() {
  const box = $("clib-cats");
  const total = clib.cats.reduce((n, c) => n + c.count, 0);
  $("clib-count").textContent = `${total}개`;
  const chip = (value, label, n) => {
    const b = elx("button", "clib-chip" + (clib.category === value ? " on" : ""));
    b.type = "button";
    b.append(label);
    if (n != null) b.append(elx("span", "n", String(n)));
    b.setAttribute("aria-pressed", String(clib.category === value));
    b.onclick = () => { clib.category = clib.category === value ? "" : value; renderClibCats(); clibSearch(); };
    return b;
  };
  box.replaceChildren(chip("", "전체", total), ...clib.cats.map((c) => chip(c.category, c.category, c.count)));
  const dl = $("clib-cat-list");
  dl.replaceChildren(...clib.cats.map((c) => { const o = document.createElement("option"); o.value = c.category; return o; }));
}
function renderClibGrid() {
  const grid = $("clib-grid");
  grid.replaceChildren();
  if (!clib.items.length) {
    const none = clib.query || clib.category
      ? "찾는 항목이 없습니다. 다른 낱말로 찾아 보세요(띄어 쓴 낱말은 모두 들어 있어야 합니다)."
      : clibCanEdit() ? "아직 라이브러리가 비어 있습니다. 오른쪽 위 ＋ 새 항목으로 PDF나 이미지를 올리세요." : "아직 라이브러리가 비어 있습니다.";
    grid.append(elx("div", "clib-empty", none));
  }
  for (const it of clib.items) {
    const card = elx("button", "clib-card");
    card.type = "button";
    card.dataset.id = it.id;
    const img = document.createElement("img");
    img.className = "clib-cover"; img.loading = "lazy"; img.decoding = "async"; img.alt = "";
    if (it.cover_url) img.src = it.cover_url;
    card.append(img, elx("div", "t", it.title), elx("div", "m", `${it.category} · ${it.page_count}장`));
    if (it.snippet) card.append(elx("div", "s", it.snippet));
    card.title = it.title;
    card.onclick = () => openClibItem(it.id);
    grid.append(card);
  }
  $("clib-more").hidden = !clib.hasMore;
}

async function openClibItem(id) {
  try {
    const { item } = await callTool("get_library_item", { item_id: id });
    clib.item = item;
    clib.picks = [];
    clibShow("item");
    renderClibItem();
    $("clib-item").scrollTop = 0;
  } catch (e) { toast("열지 못했습니다: " + e.message); }
}
function renderClibItem() {
  const it = clib.item;
  $("clib-title").textContent = it.title;
  $("clib-title").title = it.title;
  const meta = $("clib-meta");
  meta.replaceChildren(elx("span", "", `${it.category} · ${it.page_count}장 · ${fmtBytes(it.bytes || 0)}`));
  for (const t of it.tags || []) meta.append(elx("span", "clib-tag", t));
  if (it.source_name) meta.append(elx("span", "", `원본: ${it.source_name}`));
  // 넣기(자동화·편집자 이상, 예배가 열려 있을 때)
  const canIns = clibCanInsert() && !!state.serviceId;
  $("clib-insert").classList.toggle("off", !canIns);
  $("clib-hint").hidden = !canIns;
  $("clib-from").max = $("clib-to").max = it.page_count;
  $("clib-from").value = 1; $("clib-to").value = it.page_count;
  updateClibWhere();
  // 장 그림(눌러서 고르기)
  const box = $("clib-pages");
  box.replaceChildren();
  for (const p of it.pages) {
    const b = elx("button", "clib-page");
    b.type = "button";
    b.dataset.n = p.n;
    const img = document.createElement("img");
    img.loading = "lazy"; img.decoding = "async"; img.alt = `${p.n}장`; img.src = p.url;
    b.append(img, elx("span", "no", String(p.n)));
    if (canIns) b.onclick = () => toggleClibPick(p.n);
    else b.disabled = true;
    box.append(b);
  }
  syncClibPicks();
  // 고치기 · 지우기(편집자 이상)
  const ed = $("clib-edit");
  ed.hidden = !clibCanEdit();
  ed.open = false;
  $("clib-ed-title").value = it.title;
  $("clib-ed-cat").value = it.category;
  $("clib-ed-tags").value = (it.tags || []).join(", ");
  $("clib-ed-text").value = it.text || "";
}
// 어디에 들어가나 — 지금 고른 장 다음(없으면 맨 끝). 넣기 바로 전에 다시 계산한다(그사이 남이 장을 더했을 수 있다).
function clibPosition() {
  const idx = slides().findIndex((s) => s.id === state.selected);
  return idx >= 0 ? idx + 1 : undefined;
}
function updateClibWhere() {
  const w = $("clib-where");
  if (!clibCanInsert()) { w.textContent = state.cloud && state.role === "reviewer" ? "검토자는 보기만 할 수 있습니다." : state.readonly ? "읽기 전용입니다 — 넣을 수 없습니다." : ""; return; }
  if (!state.serviceId) { w.textContent = "예배를 먼저 고르면 넣을 수 있습니다."; return; }
  const pos = clibPosition();
  w.textContent = pos ? `「${state.service?.title || "이 예배"}」의 ${pos}번째 장 다음에 넣습니다.` : `「${state.service?.title || "이 예배"}」 맨 끝에 넣습니다.`;
}
function toggleClibPick(n) {
  const i = clib.picks.indexOf(n);
  if (i >= 0) clib.picks.splice(i, 1); else clib.picks.push(n);
  clib.picks.sort((a, b) => a - b);
  syncClibPicks();
}
function syncClibPicks() {
  const picks = new Set(clib.picks);
  const from = Number($("clib-from").value), to = Number($("clib-to").value);
  for (const b of $("clib-pages").children) {
    const n = Number(b.dataset.n);
    b.classList.toggle("on", picks.has(n));
    b.classList.toggle("out", picks.size ? !picks.has(n) : (n < from || n > to));
    b.setAttribute("aria-pressed", String(picks.has(n)));
  }
  const k = clib.picks.length;
  $("clib-from").disabled = $("clib-to").disabled = k > 0;
  $("clib-clear").hidden = k === 0;
  const range = clibRange();
  $("clib-add").textContent = k ? `＋ 고른 ${k}장 넣기` : range ? `＋ ${range.to - range.from + 1}장 넣기` : "＋ 예배에 넣기";
  $("clib-add").disabled = !k && !range;
}
function clibRange() {
  const n = clib.item?.page_count || 0;
  const from = Number($("clib-from").value), to = Number($("clib-to").value);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > n || from > to) return null;
  return { from, to };
}
async function clibInsert() {
  if (!clib.item || !state.serviceId) return;
  const args = { service_id: state.serviceId, item_id: clib.item.id, position: clibPosition() };
  if (clib.picks.length) args.pages = [...clib.picks];
  else {
    const r = clibRange();
    if (!r) { toast(`장 범위를 확인하세요(1~${clib.item.page_count})`); return; }
    if (r.from !== 1 || r.to !== clib.item.page_count) Object.assign(args, r);
  }
  const btn = $("clib-add");
  btn.disabled = true;
  try {
    const res = await callTool("add_library_slides", args);
    await refresh();
    if (res.slide_ids?.length) { setSingleSelection(res.slide_ids[res.slide_ids.length - 1]); render(); }
    closeCloudLibrary();
    toast(`📚 「${res.title}」 ${res.slide_ids.length}장을 넣었습니다`);
  } catch (e) { failed("넣지 못했습니다", e); }
  finally { btn.disabled = false; }
}
async function clibSaveEdit(e) {
  e.preventDefault();
  const it = clib.item;
  if (!it) return;
  const btn = $("clib-ed-save");
  btn.disabled = true;
  try {
    const r = await callTool("update_library_item", {
      item_id: it.id, base_rev: it.rev,
      title: $("clib-ed-title").value, category: $("clib-ed-cat").value,
      tags: $("clib-ed-tags").value.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
      text: $("clib-ed-text").value,
    });
    clib.item = r.item;
    renderClibItem();
    toast(r.changed ? "저장했습니다" : "바뀐 것이 없습니다");
    clibSearch();   // 목록의 이름·분류 수
  } catch (err) {
    if (err.code === "CONFLICT") { await ui.alert({ title: "다른 사람이 먼저 고쳤습니다", message: "방금 고친 내용은 저장하지 않았습니다. 최신 내용으로 다시 엽니다." }); openClibItem(it.id); }
    else failed("저장하지 못했습니다", err);
  } finally { btn.disabled = false; }
}
async function clibDelete() {
  const it = clib.item;
  if (!it) return;
  if (!(await ui.confirm({ title: `「${it.title}」(${it.page_count}장)을 라이브러리에서 지울까요?`,
    message: "이미 예배에 넣은 장은 그대로 남습니다. 지운 항목은 되살릴 수 없습니다(다시 올리면 됩니다).",
    confirmText: "라이브러리에서 지우기", danger: true }))) return;
  try {
    await callTool("delete_library_item", { item_id: it.id, base_rev: it.rev });
    clib.item = null;
    clibShow("browse");
    toast(`「${it.title}」을 지웠습니다`);
    await clibSearch();
  } catch (err) {
    if (err.code === "CONFLICT") { await ui.alert({ title: "다른 사람이 먼저 고쳤습니다", message: "지우지 않았습니다. 최신 내용을 확인한 뒤 다시 지우세요." }); openClibItem(it.id); }
    else failed("지우지 못했습니다", err);
  }
}

// 새 항목 — 브라우저가 PDF를 장마다 그림으로 그려 R2에 바로 올리고(client/shared/cloud-library.js) 항목 하나를 만든다.
function openClibUpload() {
  clibShow("upload");
  $("clib-up-form").reset();
  if (clib.category) $("clib-up-cat").value = clib.category;
  const m = $("clib-up-msg"); m.textContent = ""; m.classList.remove("err");
}
async function clibPickedFiles() {
  const files = [...$("clib-file").files];
  const lib = await import("/shared/cloud-library.js");
  const why = files.length ? lib.checkFiles(files) : null;
  const m = $("clib-up-msg");
  m.textContent = why || (files.length ? `${files.length === 1 ? files[0].name : `${files.length}개 파일 (이름순 = 장 순서)`} · ${fmtBytes(files.reduce((n, f) => n + f.size, 0))}` : "");
  m.classList.toggle("err", !!why);
  if (!why && files.length && !$("clib-up-title").value.trim()) $("clib-up-title").value = lib.titleFromName(files[0].name);
}
async function clibUpload(e) {
  e.preventDefault();
  const files = [...$("clib-file").files];
  const lib = await import("/shared/cloud-library.js");
  const m = $("clib-up-msg");
  const why = lib.checkFiles(files);
  if (why) { m.textContent = why; m.classList.add("err"); return; }
  const title = $("clib-up-title").value.trim();
  if (!title) { $("clib-up-title").focus(); return; }
  showBusy("라이브러리에 올리는 중…", files[0].name);
  try {
    const r = await lib.addToLibrary(files, {
      title, category: $("clib-up-cat").value.trim() || "기타",
      tags: $("clib-up-tags").value.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
      text: $("clib-up-text").value,
    }, callTool, { onStep: (t) => setBusySub(t) });
    hideBusy();
    toast(r.already ? `이미 라이브러리에 있는 파일입니다 — 「${r.item.title}」` : `📚 「${r.item.title}」 ${r.item.page_count}장을 올렸습니다`);
    clibSearch();
    await openClibItem(r.item.id);
  } catch (err) {
    hideBusy();
    m.textContent = "올리지 못했습니다: " + err.message;
    m.classList.add("err");
  }
}

function msg(id, text, err) { const el = $(id); if (!el) return; el.textContent = text; el.className = "msg" + (err ? " err" : ""); }

// ---------- wire ----------
// ---- topbar dropdown menus / popovers ----
let openMenu = null;
function closeMenus() {
  if (!openMenu) return;
  openMenu.hidden = true;
  openMenu.parentElement?.querySelector(":scope > .menu-btn")?.setAttribute("aria-expanded", "false");
  openMenu = null;
}
function wireMenu(btnId, panelId, { closeOnItem = false } = {}) {
  const btn = $(btnId), panel = $(panelId);
  btn.onclick = (e) => {
    e.stopPropagation();
    const willOpen = panel.hidden;
    closeMenus();
    if (willOpen) {
      // 휴대폰에선 메뉴가 상단바 아래에 고정된 시트다(CSS) — 상단바가 두 줄이라 높이를 열 때 잰다. 넓은 화면은 이 값을 안 쓴다.
      const bar = btn.closest(".topbar");
      if (bar) panel.style.setProperty("--menu-top", `${Math.round(bar.getBoundingClientRect().bottom + 4)}px`);
      panel.hidden = false; openMenu = panel;
      btn.setAttribute("aria-expanded", "true");
    }
  };
  // 항목은 나중에 그려지기도 하므로(＋추가의 템플릿 목록) 위임으로 닫는다.
  if (closeOnItem) panel.addEventListener("click", (e) => { if (e.target.closest(".menu-item")) closeMenus(); });
}
// 바깥을 누르면 메뉴를 닫는다.
// **iOS(아이패드)에서 click만으로는 안 된다** — 사파리는 버튼·링크가 아닌 요소를 탭했을 때
// document까지 click을 올려보내지 않는다. 그래서 아이패드에선 캔버스를 눌러도 ⚙예배 메뉴가
// 닫히지 않고, 키보드가 없어 Esc도 못 쓴다(= 메뉴에 갇힌다). pointerdown은 항상 올라온다.
// 메뉴 버튼 자신은 panel.parentElement(.menu) 안이라 여기서 안 닫히고 → 토글이 그대로 동작한다.
function closeMenusOnOutside(e) {
  if (openMenu && !openMenu.parentElement.contains(e.target)) closeMenus();
}
document.addEventListener("click", closeMenusOnOutside);
document.addEventListener("pointerdown", closeMenusOnOutside);

// 화면 키보드가 입력칸을 가리지 않게(터치 기기) — 키보드가 다 올라온 뒤 그 칸이 보이는 영역 밖이면 가운데로 굴린다.
// 속성 서랍·모달은 스크롤 상자라 scrollIntoView가 그 안에서 움직인다. 캔버스 안 글자 편집은 건드리지 않는다(캔버스가 밀린다).
document.addEventListener("focusin", (e) => {
  if (!document.body.classList.contains("touch")) return;
  const el = e.target;
  if (!el.matches?.("input:not([type=checkbox]):not([type=radio]):not([type=color]):not([type=range]), textarea, [contenteditable=true]") || el.closest("#preview")) return;
  setTimeout(() => {
    if (document.activeElement !== el) return;
    const vv = window.visualViewport, r = el.getBoundingClientRect();
    const top = vv ? vv.offsetTop : 0, bottom = vv ? vv.offsetTop + vv.height : innerHeight;
    if (r.bottom > bottom - 8 || r.top < top) el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, 350);
});

// 속성 서랍(태블릿·좁은 화면)도 같은 문제 — 배경막이 없어서 바깥을 눌러도 안 닫혔다.
// 아래 탭으로 화면을 전환하는 휴대폰 모드(data-pane)에서는 탭 상태와 어긋나므로 제외한다.
document.addEventListener("pointerdown", (e) => {
  if (!document.body.classList.contains("props-open")) return;
  if (document.body.dataset.pane) return;
  // 서랍에서 연 창(올린 파일에서 고르기 등) 안을 누른 것은 바깥이 아니다 — 고르고 나면 서랍의 그 자리로 돌아온다
  if (e.target.closest(".modal-overlay") || isDialogOpen()) return;
  if (e.target.closest(".col.panel") || e.target.closest("#props-toggle")) return;
  togglePropsDrawer(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  closeMenus();
  // 열려 있는 모달도 Esc로 닫는다(추가·템플릿·성구·라이브러리).
  for (const [id, close] of [["media-modal", () => mlib.close()], ["add-modal", closeAddSlide], ["tpl-modal", closeTemplates],
    ["bibleref-modal", closeBibleRef], ["library-modal", closeLibrary], ["clib-modal", closeCloudLibrary],
    ["bg-modal", closeBgPicker], ["song-modal", closeSongs], ["export-modal", closeExport], ["viewlink-modal", closeViewLinks], ["members-modal", closeMembers],
    ["diag-modal", closeDiag]]) {
    if (!$(id)?.hidden) { close(); break; }
  }
});

// self-host 웹폰트 목록을 불러와 설정의 기본 글꼴 select를 채운다.
async function loadFonts() {
  try { state.fonts = (await callTool("list_fonts")).fonts || []; } catch { state.fonts = []; }
  fillFontSelect($("font-select"), state.service?.theme_overrides?.font || "");
  if (state.service) syncThemeControls();
}

// 설정 팝오버: 같은 네트워크 다른 기기에서 접속할 주소 목록.
async function loadNetwork() {
  const box = $("net-addrs");
  if (!box) return;
  try {
    const { addresses } = await callTool("list_network_addresses");
    if (!addresses?.length) { box.textContent = "네트워크 주소를 찾지 못했습니다."; return; }
    const port = location.port || "4321";
    box.replaceChildren();
    for (const ip of addresses) {
      const url = `http://${ip}:${port}`;
      const a = document.createElement("a");
      a.href = url; a.target = "_blank"; a.rel = "noopener"; a.textContent = url;
      box.appendChild(a);
    }
  } catch { box.textContent = "주소 확인 실패"; }
}

// 버전 표시 + 새 버전 확인. 배포판(단일 실행파일)에서만 의미가 있고,
// 개발 모드나 인터넷이 없으면 조용히 버전만 보여준다 — 예배 준비를 방해하면 안 된다.
async function loadVersion() {
  const label = $("app-version"), btn = $("update-btn");
  if (!label) return;
  try {
    const v = await callTool("get_version");
    label.textContent = `Lyra ${v.version}${v.compiled ? "" : " (개발)"}`;
    if (!v.compiled) return;
    const u = await callTool("check_update");
    if (!u.available) return;
    // 상단바에 띄운다 — 예전엔 ⚙예배 메뉴 맨 아래(스크롤 732px 지점)에만 있어서
    // "업데이트가 있다고 알려주지 않는다"는 보고가 왔다. 새 버전이 있을 때만 보인다.
    btn.hidden = false;
    btn.textContent = `⬆ 새 버전 ${u.latest}`;
    btn.title = `지금 ${u.current} → ${u.latest} 로 업데이트합니다`;
    btn.onclick = async () => {
      if (!(await ui.confirm({ title: `Lyra ${u.latest}(으)로 업데이트할까요?`,
        message: "예배·업로드 자료는 그대로 유지됩니다. 설치 후 Lyra를 다시 시작해야 합니다.", confirmText: "업데이트" }))) return;
      btn.disabled = true; btn.textContent = "내려받는 중…";
      try {
        const r = await callTool("apply_update");
        btn.textContent = r.updated ? "✓ 다시 시작하세요" : "이미 최신";
        if (r.updated) await ui.alert({ title: `${r.to} 설치 완료`, message: "Lyra를 닫았다가 다시 실행해 주세요." });
      } catch (e) {
        btn.disabled = false; btn.textContent = "업데이트 실패";
        failed("업데이트 실패", e);
      }
    };
  } catch { /* 버전 확인 실패는 무시 — 기능에 영향 없음 */ }
}

// 클라우드 편집기: 서버에 ffmpeg·LibreOffice·맥 폴더가 없다(설계 3.5). 그 기능은 설치판에 남기고 여기서는 감추거나
// 누르면 이유를 말한다. 휴대폰·다른 PC는 같은 주소로 들어온다(LAN 주소 목록이 필요 없다).
// ☁ 클라우드에서 이번 주 예배 받기(설치판 전용) — 클라우드 설정이 있거나 이 설치판이 읽기 전용일 때만 보인다.
// 받은 사본은 이 컴퓨터의 예배 목록에 들어가고, 같은 예배를 다시 받으면 예전 사본을 바꾼다(발표 중인 사본은 남긴다).
async function wireCloudPull(w) {
  const btn = $("cloud-pull-btn");
  if (!btn) return;
  let st = null;
  try { st = await callTool("cloud_mirror_status"); } catch { return; }
  if (!st.configured && !w?.readonly) return;
  btn.hidden = false;
  btn.onclick = async () => {
    if (!st.configured) {
      await ui.alert({ title: "클라우드 설정이 없습니다",
        message: `${st.error ? st.error + "\n" : ""}데이터 폴더에 cloud.json을 두면 받을 수 있습니다(설치 안내 참고).` });
      return;
    }
    let plan;
    showBusy("클라우드 확인 중…", st.origin);
    try { plan = await callTool("pull_cloud_service", { dry_run: true }); }
    catch (e) { hideBusy(); failed("클라우드에 연결하지 못했습니다", e); return; }
    hideBusy();
    const lines = plan.services.map((s) => `· ${s.date} ${s.worship_part || ""} ${s.title}`).join("\n");
    if (!(await ui.confirm({ title: "클라우드에서 이 예배를 받을까요?",
      message: `${lines}\n\n예전에 받은 사본은 새 사본으로 바뀝니다.`, confirmText: "받기" }))) return;
    showBusy("클라우드에서 받는 중…", "슬라이드 · 첨부 파일");
    try {
      const r = await callTool("pull_cloud_service", {});
      hideBusy();
      const f = r.services.reduce((a, s) => ({ d: a.d + s.files.downloaded, u: a.u + s.files.reused, b: a.b + s.files.bytes, m: a.m + s.files.missing.length }), { d: 0, u: 0, b: 0, m: 0 });
      const kept = r.services.filter((s) => s.replaced?.kept).length;
      await loadServices(r.services[0]?.local_id);
      notice(`☁ ${r.services.length}개 예배를 받았습니다 — 첨부 ${f.d}개 새로(${(f.b / 1048576).toFixed(1)}MB) · ${f.u}개는 이미 있음` +
        (f.m ? ` · ⚠️ 클라우드에도 없는 첨부 ${f.m}개` : "") + (kept ? ` · 발표 중인 예전 사본 ${kept}개는 남겼습니다` : ""));
    } catch (e) {
      hideBusy();
      failed("받지 못했습니다", e);
    }
  };
}

// ---------- 🔗 보기 링크(클라우드 · 편집자) ----------
// 로그인 없이 예배 하나를 보기만 하는 주소(/v/<토큰>). 토큰은 서버에 해시만 남아 만들 때 한 번만 보인다.
const ymdKst = (d) => new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
function defaultViewExpiry() {
  // 서버 기본값과 같은 규칙: 예배일 + 14일, 이미 지났으면 오늘 + 14일, 아무리 멀어도 오늘 + 365일까지
  const plus = (ymd, days) => ymdKst(new Date(Date.parse(`${ymd}T12:00:00+09:00`) + days * 86400_000));
  const today = ymdKst(new Date());
  const fromToday = plus(today, 14), cap = plus(today, 365);
  const d = state.service?.date;
  const fromService = /^\d{4}-\d{2}-\d{2}$/.test(d || "") ? plus(d, 14) : null;
  const at = fromService && fromService > fromToday ? fromService : fromToday;
  return at > cap ? cap : at;
}
async function openViewLinks() {
  if (!state.serviceId) { toast("예배를 먼저 선택하세요"); return; }
  $("viewlink-made").hidden = true;
  $("viewlink-url").value = "";
  $("viewlink-hidden").checked = true;   // 새 링크 기본 = 숨긴 장도 "숨김" 표시로 보인다(밖에 보낼 링크면 끈다)
  const exp = $("viewlink-exp");
  exp.value = defaultViewExpiry();
  exp.min = ymdKst(new Date());
  exp.max = ymdKst(new Date(Date.now() + 365 * 86400_000));
  $("viewlink-modal").hidden = false;
  await renderViewLinks();
}
function closeViewLinks() { $("viewlink-modal").hidden = true; }
const VL_STATE = { active: "열림", expired: "기간 끝", revoked: "취소됨" };
const fmtKst = (iso) => (iso ? new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "short", timeStyle: "short" }) : "");
async function renderViewLinks() {
  const box = $("viewlink-list");
  let links = [];
  try { links = (await callTool("list_view_links", { service_id: state.serviceId })).links || []; }
  catch (e) { box.innerHTML = ""; const p = document.createElement("p"); p.className = "muted ex-note"; p.textContent = "목록을 못 불러왔습니다: " + e.message; box.append(p); return; }
  box.replaceChildren();
  if (!links.length) { const p = document.createElement("p"); p.className = "muted ex-note"; p.textContent = "아직 링크가 없습니다."; box.append(p); return; }
  for (const l of links) {
    const row = document.createElement("div");
    row.className = "vl-row" + (l.state === "active" ? "" : " off");
    const info = document.createElement("div");
    const b = document.createElement("b"); b.textContent = `…${l.hint} · ${VL_STATE[l.state] || l.state}`;
    const meta = document.createElement("div"); meta.className = "vl-meta";
    meta.textContent = `${l.created_by || "?"} · ${fmtKst(l.created_at)} 만듦 · 요청 ${l.hits}회` + (l.revoked_at ? ` · ${fmtKst(l.revoked_at)} 취소` : "");
    info.append(b, meta);
    // 숨긴 장 포함 — 링크마다. 바꾸면 다음 요청부터(이미 열린 화면은 다시 확인할 때) 듣는다.
    const hid = document.createElement("label");
    hid.className = "vl-hid";
    hid.title = "숨긴 장(발표에서 건너뛰는 장)도 '숨김' 표시와 함께 보여 줍니다";
    const hidBox = document.createElement("input");
    hidBox.type = "checkbox"; hidBox.checked = !!l.include_hidden; hidBox.disabled = l.state === "revoked";
    hidBox.onchange = async () => {
      try { await callTool("update_view_link", { link_id: l.id, include_hidden: hidBox.checked }); toast(hidBox.checked ? "숨긴 장도 보여 줍니다" : "숨긴 장을 뺐습니다"); }
      catch (e) { toast(e.message); }
      renderViewLinks();
    };
    hid.append(hidBox, " 숨긴 장");
    const exp = document.createElement("input");
    exp.type = "date"; exp.value = ymdKst(new Date(l.expires_at)); exp.title = "만료일(그날 끝까지)"; exp.disabled = !!l.revoked_at;
    exp.onchange = async () => {
      try { await callTool("update_view_link", { link_id: l.id, expires_on: exp.value }); toast("만료일을 바꿨습니다"); }
      catch (e) { toast(e.message); }
      renderViewLinks();
    };
    const rv = document.createElement("button");
    rv.className = "mini danger"; rv.textContent = "취소"; rv.disabled = !!l.revoked_at;
    rv.onclick = async () => {
      if (!(await ui.confirm({ title: `보기 링크 …${l.hint}를 취소할까요?`,
        message: "이 주소로는 바로 더 볼 수 없습니다. 되살릴 수 없으니, 다시 보여 주려면 새 링크를 만드세요.", confirmText: "링크 취소", cancelText: "그대로 두기", danger: true }))) return;
      try { await callTool("revoke_view_link", { link_id: l.id }); toast("링크를 취소했습니다"); }
      catch (e) { toast(e.message); }
      renderViewLinks();
    };
    row.append(info, hid, exp, rv);
    box.append(row);
  }
}
async function createViewLink() {
  if (!state.serviceId) return;
  try {
    const r = await callTool("create_view_link", { service_id: state.serviceId, expires_on: $("viewlink-exp").value || undefined, include_hidden: $("viewlink-hidden").checked });
    $("viewlink-url").value = r.url || (location.origin + r.path);
    $("viewlink-made").hidden = false;
    $("viewlink-url").select();
    await renderViewLinks();
  } catch (e) { toast("링크를 만들지 못했습니다: " + e.message); }
}
async function copyViewLink() {
  const v = $("viewlink-url").value;
  if (!v) return;
  try { await navigator.clipboard.writeText(v); toast("주소를 복사했습니다"); }
  catch { $("viewlink-url").select(); document.execCommand?.("copy"); toast("주소를 복사했습니다"); }
}

// ---------- 👥 멤버 관리(클라우드 · 관리자) ----------
// Lyra 멤버 표(역할)를 고친다. Cloudflare Access 로그인 목록은 서버 스위치(LYRA_ACCESS_SYNC)가 켜져 있으면 같이 바뀌고,
// 꺼져 있으면 붙여 넣을 명령·대시보드 순서를 보여 준다. 막는 규칙(관리자만 · 마지막 관리자 · 자기 자신)은 서버가 정한다 —
// 여기서 버튼을 흐리게 하는 것은 안내일 뿐이다.
const MEM_ACTION = { add: "더함", role: "역할", remove: "뺌", import: "이전 도구", access: "Access 맞추기", remove_principal: "서비스 토큰 뺌" };
const mkEl = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" }) : "");
let memState = null;

async function openMembers() {
  $("mem-result").hidden = true;
  $("members-modal").hidden = false;
  await renderMembers();
  $("mem-email").focus();
}
function closeMembers() { $("members-modal").hidden = true; }

async function copyAndTell(text, done = "복사했습니다") {
  toast((await copyText(text)) ? done : "복사하지 못했습니다 — 직접 선택해 복사하세요");
}
// 사람이 Access에서 할 일(스위치가 꺼져 있거나 반영에 실패했을 때) — 명령은 멤버 전부를 담는다(update는 include를 통째로 바꾼다).
function manualAccessBlock(a, { open = false } = {}) {
  const box = mkEl("details");
  box.open = open;
  box.append(mkEl("summary", null, "Access에서 하는 법"));
  box.append(mkEl("div", "muted", "대시보드: " + (a.dashboard || "")));
  const ta = mkEl("textarea");
  ta.readOnly = true; ta.value = a.commands || ""; ta.title = "cf CLI 명령 — 정책 id·이름은 get 결과로 채우세요";
  const row = mkEl("div", "mem-acc-row");
  const cp = mkEl("button", "mini", "명령 복사"); cp.type = "button"; cp.onclick = () => copyAndTell(ta.value, "명령을 복사했습니다");
  const em = mkEl("button", "mini", "이메일 목록 복사"); em.type = "button"; em.onclick = () => copyAndTell((a.emails || []).join("\n"), "이메일 목록을 복사했습니다");
  row.append(cp, em);
  box.append(mkEl("div", "muted", "또는 cf CLI:"), ta, row, mkEl("div", "muted", a.note || ""));
  return box;
}

function renderAccessPanel(a) {
  const box = $("mem-access");
  box.replaceChildren();
  box.className = "mem-access " + (a.mode === "auto" ? "auto" : "manual");
  if (a.mode === "auto") {
    box.append(mkEl("div", "mem-acc-head", "✅ Access 로그인 목록 자동 맞추기 켜짐 — 멤버를 더하거나 빼면 Access 멤버 정책도 같이 바뀝니다(역할은 Lyra만 압니다)."));
    if (a.keep?.length) box.append(mkEl("div", "muted", `늘 남겨 두는 이메일: ${a.keep.join(", ")}`));
    const row = mkEl("div", "mem-acc-row");
    const chk = mkEl("button", "mini", "Access와 비교"); chk.type = "button"; chk.onclick = checkAccessDrift;
    row.append(chk);
    const drift = mkEl("div", "mem-drift"); drift.id = "mem-drift";
    box.append(row, drift);
    return;
  }
  box.append(mkEl("div", "mem-acc-head", "⚠️ Access 로그인 목록은 따로 맞춰야 합니다 — 여기서 더하거나 빼도 Cloudflare Access는 그대로입니다."));
  box.append(mkEl("div", "muted", "새 멤버는 Access에 더하기 전까지 로그인하지 못하고, 뺀 멤버는 Access에서 빼기 전까지 사진·영상 파일(/uploads)을 볼 수 있습니다."));
  if (a.switch && a.missing_settings?.length) box.append(mkEl("div", "muted", `자동 맞추기 스위치는 켜졌지만 설정이 빠졌습니다: ${a.missing_settings.join(", ")}`));
  box.append(manualAccessBlock(a));
}

async function checkAccessDrift() {
  const box = $("mem-drift");
  box.replaceChildren(mkEl("div", "muted", "Access 정책을 읽는 중…"));
  let r;
  try { r = await callTool("access_sync_status", {}); } catch (e) { box.replaceChildren(mkEl("div", "muted", "확인하지 못했습니다: " + e.message)); return; }
  box.replaceChildren();
  if (r.ok === false) { box.append(mkEl("div", "muted", "⚠️ " + r.error)); return; }
  box.append(mkEl("div", "muted", `정책 「${r.policy_name}」 · 이메일 ${r.emails_in_policy}개` + (r.other_rules?.length ? ` · 이메일이 아닌 규칙 ${r.other_rules.length}개(${r.other_rules.join(", ")} — 건드리지 않음)` : "")));
  if (!r.missing.length && !r.extra.length) { box.append(mkEl("div", null, "✅ 멤버 표와 Access 로그인 목록이 같습니다.")); return; }
  for (const e of r.missing) {
    const c = mkEl("div", "mem-chip");
    const b = mkEl("button", "mini", "Access에 더하기"); b.type = "button";
    b.onclick = () => fixAccess({ add: [e] }, { title: `${e}을(를) Access 로그인 목록에 더할까요?`, message: "더하면 이 이메일로 로그인 코드를 받을 수 있습니다.", confirmText: "더하기" });
    c.append(mkEl("span", null, `멤버인데 Access에 없음(로그인 못 함): ${e}`), b);
    box.append(c);
  }
  for (const e of r.extra) {
    const c = mkEl("div", "mem-chip");
    const b = mkEl("button", "mini danger", "Access에서 빼기"); b.type = "button";
    b.onclick = () => fixAccess({ remove: [e] }, { title: `${e}을(를) Access 로그인 목록에서 뺄까요?`,
      message: "멤버가 아니라 Lyra는 이미 거절하지만, 사진·영상 파일은 Access만 봅니다.", confirmText: "Access에서 빼기", danger: true });
    c.append(mkEl("span", null, `Access에만 있음(멤버 아님): ${e}`), b);
    box.append(c);
  }
}
async function fixAccess(args, question) {
  if (!(await ui.confirm(question))) return;
  try { await callTool("sync_access_members", args); toast("Access를 맞췄습니다"); }
  catch (e) { failed("Access를 맞추지 못했습니다", e); }
  await renderMembers();
  checkAccessDrift();
}

// 더하기·빼기 뒤 Access에서 할 일(또는 반영 결과)을 한 칸에 보여 준다.
function showMemberResult(title, access) {
  const box = $("mem-result");
  box.replaceChildren(mkEl("div", null, title));
  box.className = "mem-result";
  if (access?.mode === "auto" && access.ok) {
    box.classList.add("ok");
    const d = [...(access.added || []).map((e) => `+${e}`), ...(access.removed || []).map((e) => `−${e}`)].join(" ");
    box.append(mkEl("div", "muted", access.changed ? `Access 로그인 목록에도 반영했습니다(${d}).` : "Access 로그인 목록은 이미 맞습니다."));
    if (access.kept?.length) box.append(mkEl("div", "muted", `Access에 남겨 둠: ${access.kept.join(", ")}`));
  } else if (access?.mode === "auto" && access.ok === false) {
    box.classList.add("warn");
    box.append(mkEl("div", null, `⚠️ Access 반영 실패: ${access.error} — Lyra 멤버 표는 바뀌었습니다. 아래대로 Access를 따로 맞추세요.`));
    box.append(manualAccessBlock(access, { open: true }));
  } else if (access?.mode === "manual" && access.todo?.length) {
    box.classList.add("warn");
    box.append(mkEl("div", null, "Access에서 할 일: " + access.todo.join(" · ")));
    box.append(manualAccessBlock(access, { open: true }));
  } else if (access?.note) {
    box.append(mkEl("div", "muted", access.note));
  }
  box.hidden = false;
}

async function renderMembers() {
  const list = $("mem-list");
  let r;
  try { r = await callTool("list_members", { log_limit: 50 }); }
  catch (e) { list.replaceChildren(mkEl("p", "muted ex-note", "목록을 못 불러왔습니다: " + e.message)); return; }
  memState = r;
  $("mem-seats").textContent = `· 멤버 ${r.seats.used}명 / Access 무료 ${r.seats.limit}자리`;
  $("mem-seats").title = "Cloudflare Access 무료 플랜은 로그인한 사람마다 한 자리를 씁니다";
  $("mem-count").textContent = `(${r.members.length}명 · 관리자 ${r.admins}명)`;
  renderAccessPanel(r.access);
  const me = String(r.me || "").toLowerCase();
  list.replaceChildren();
  for (const m of r.members) {
    const row = mkEl("div", "mem-row");
    const who = mkEl("div", "mem-who", m.email);
    who.title = m.email;
    if (m.name) who.append(mkEl("span", "muted", ` · ${m.name}`));
    const self = m.email === me;
    if (self) who.append(mkEl("span", "mem-me", "나"));
    const lastAdmin = m.role === "admin" && r.admins <= 1;
    const sel = mkEl("select");
    for (const role of r.roles) { const o = mkEl("option", null, ROLE_KO[role] || role); o.value = role; sel.append(o); }
    if (!r.roles.includes(m.role)) { const o = mkEl("option", null, ROLE_KO[m.role] || m.role); o.value = m.role; sel.append(o); }
    sel.value = m.role;
    sel.disabled = self || lastAdmin;
    sel.title = self ? "자기 역할은 바꿀 수 없습니다 — 다른 관리자에게 부탁하세요" : lastAdmin ? "마지막 관리자는 낮출 수 없습니다" : "역할 바꾸기";
    sel.onchange = async () => {
      const to = sel.value;
      if (!(await ui.confirm({ title: "역할을 바꿀까요?", message: `${m.email}: ${ROLE_KO[m.role] || m.role} → ${ROLE_KO[to] || to}`, confirmText: "바꾸기" }))) { sel.value = m.role; return; }
      try {
        const x = await callTool("set_member_role", { email: m.email, role: to });
        showMemberResult(`${m.email}: ${ROLE_KO[x.before] || x.before} → ${ROLE_KO[x.role] || x.role}`, x.access);
      } catch (e) { failed("역할을 바꾸지 못했습니다", e); }
      renderMembers();
    };
    const rm = mkEl("button", "mini danger", "빼기");
    rm.type = "button";
    rm.disabled = self || lastAdmin;
    rm.title = self ? "자기 자신은 뺄 수 없습니다" : lastAdmin ? "마지막 관리자는 뺄 수 없습니다" : "멤버에서 빼기";
    rm.onclick = async () => {
      const manual = r.access.mode !== "auto";
      if (!(await ui.confirm({ title: `${m.email}을(를) 멤버에서 뺄까요?`,
        message: "다음 요청부터 Lyra가 거절합니다." + (manual ? "\nAccess 로그인 목록에서는 따로 빼야 합니다(다음 화면에 방법이 나옵니다)." : ""),
        confirmText: "멤버에서 빼기", danger: true }))) return;
      try {
        const x = await callTool("remove_member", { email: m.email });
        showMemberResult(`${m.email}을(를) 뺐습니다.`, x.access);
      } catch (e) { failed("빼지 못했습니다", e); }
      renderMembers();
    };
    const meta = mkEl("div", "mem-meta",
      `${m.added_by ? `${m.added_by} · ` : ""}${fmtDay(m.created_at)} 더함 · ` + (m.last_seen_at ? `마지막 접속 ${fmtDay(m.last_seen_at)}` : "아직 접속 안 함"));
    row.append(who, sel, rm, meta);
    list.append(row);
  }
  const sp = $("mem-sp");
  sp.replaceChildren();
  if (!r.service_principals.length) sp.append(mkEl("p", "muted ex-note", "없음"));
  const guarded = new Set(r.protected_principals || []);
  for (const t of r.service_principals) {
    const row = mkEl("div", "mem-row sp");
    const selfBot = t.name === r.me;   // 관리자 역할 봇이 화면을 쓸 때 — 자기 자신은 못 뺀다(서버도 같은 규칙)
    const rm = mkEl("button", "mini danger", "빼기");
    rm.type = "button";
    rm.disabled = selfBot;
    rm.title = selfBot ? "자기 자신은 뺄 수 없습니다" : guarded.has(t.name) ? "주보 자동화 토큰 — 이름을 다시 적어야 뺍니다" : "Lyra 등록 빼기(Access 토큰은 따로)";
    rm.onclick = () => removePrincipalUi(t, guarded.has(t.name));
    row.append(mkEl("div", "mem-who", t.name), mkEl("span", "muted", ROLE_KO[t.role] || t.role), rm,
      mkEl("div", "mem-meta", `${t.expires_on ? `등록 만료 ${t.expires_on} · ` : ""}` + (t.last_seen_at ? `마지막 접속 ${fmtDay(t.last_seen_at)}` : "아직 접속 안 함")));
    sp.append(row);
  }
  const log = $("mem-log");
  log.replaceChildren();
  if (!r.log.length) log.append(mkEl("div", null, "아직 기록이 없습니다."));
  for (const l of r.log) {
    const d = mkEl("div");
    const what = l.action === "role" ? `${ROLE_KO[l.before] || l.before} → ${ROLE_KO[l.after] || l.after}`
      : l.action === "add" || l.action === "import" ? (l.after ? `(${ROLE_KO[l.after] || l.after})` : "")
      : l.action === "remove_principal" && l.before ? `(${ROLE_KO[l.before] || l.before})` : "";
    d.append(`${fmtKst(l.at)} · ${l.actor || "?"} · ${MEM_ACTION[l.action] || l.action} `, mkEl("b", null, l.email || ""), ` ${what}`);
    if (l.note) d.append(mkEl("span", null, ` · ${l.note}`));
    log.append(d);
  }
}

// 서비스 토큰 등록 빼기 — Lyra만 거절하게 된다. Cloudflare Access의 토큰은 그대로라 Access에서 따로 지운다(이미 지웠으면 할 일 없음).
// 주보 봇(서버의 protected_principals)은 이름을 그대로 다시 적어야 뺀다 — 서버도 confirm으로 같은 확인을 한다.
async function removePrincipalUi(t, guarded) {
  const role = ROLE_KO[t.role] || t.role;
  const title = `서비스 토큰 「${t.name}」(${role})의 Lyra 등록을 뺄까요?`;
  const base = "이 토큰으로 오는 다음 요청부터 Lyra가 거절합니다. " +
    "Cloudflare Access의 서비스 토큰 자체는 그대로라, 아직 남아 있다면 Access에서 따로 지워야 합니다.";
  let confirmName = null;
  if (guarded) {
    // 이름을 그대로 적어야 [빼기]가 된다 — 틀리면 창 안에 바로 알려 준다(예전엔 alert 한 번 뒤 처음부터 다시).
    const typed = await ui.prompt({ title, danger: true,
      message: `⚠️ 「${t.name}」은(는) 토요일 주보 자동 만들기가 쓰는 토큰입니다. 빼면 주보 자동화가 멈춥니다.\n그래도 빼려면 이름을 그대로 적으세요: ${t.name}`,
      label: "토큰 이름", placeholder: t.name, value: "", confirmText: "등록 빼기",
      validate: (v) => (v.trim() === t.name ? "" : "이름이 맞지 않습니다. 위 이름을 그대로 적으세요.") });
    if (typed == null) return;
    confirmName = typed.trim();
  } else if (!(await ui.confirm({ title, message: base, confirmText: "등록 빼기", danger: true }))) return;
  try {
    const x = await callTool("remove_service_principal", { name: t.name, ...(confirmName ? { confirm: confirmName } : {}) });
    showMemberResult(`서비스 토큰 「${x.name}」(${ROLE_KO[x.before] || x.before})의 Lyra 등록을 뺐습니다.`, { note: x.note });
  } catch (e) { failed("빼지 못했습니다", e); }
  renderMembers();
}

async function submitAddMember(e) {
  e?.preventDefault();
  const email = $("mem-email").value.trim();
  const role = $("mem-role").value;
  if (!email) return;
  const btn = $("mem-add-btn");
  btn.disabled = true;
  try {
    const x = await callTool("add_member", { email, role });
    $("mem-email").value = "";
    showMemberResult(`${x.member.email}을(를) ${ROLE_KO[x.member.role] || x.member.role}(으)로 더했습니다.`, x.access);
    await renderMembers();
  } catch (err) { failed("더하지 못했습니다", err); }
  finally { btn.disabled = false; }
}

function applyCloudUi(w = {}) {
  state.cloud = true;
  state.role = w.role || null;
  state.readonly = !!w.readonly;
  document.body.classList.add("cloud");
  // 설치판 전용 + 클라우드에 없는 것(내보내기·.lyra 가져오기 — 오너 결정: 예배 파일은 설치판에서만).
  // "파일" 칸은 내보내기·가져오기·☁ 받기(설치판 전용)뿐이라 이름표까지 감춘다.
  for (const id of ["library-btn", "diag-btn", "export-btn", "import-btn", "menu-file-label"]) { const b = $(id); if (b) b.hidden = true; }
  // 보기 링크는 편집자·관리자만(서버도 같은 규칙 — create_view_link min_role editor). 읽기 전용(옮기기 전)이면 만들 수 없으니 감춘다.
  // 📚 PPT 라이브러리(클라우드 — R2에 둔 장 그림). 찾기·보기는 누구나라 늘 보인다(넣기·올리기는 안에서 역할로 가른다).
  const cl = $("clib-btn");
  if (cl) cl.hidden = false;
  const vl = $("viewlink-btn");
  if (vl) vl.hidden = !["editor", "admin"].includes(state.role) || !!w.readonly;
  // 멤버 관리는 관리자만(서버도 같은 규칙 — 도구 min_role admin · 원격 MCP에는 없다). 읽기 전용이면 고칠 수 없으니 감춘다.
  const mb = $("members-btn");
  if (mb) mb.hidden = state.role !== "admin" || !!w.readonly;
  // 기록 탭은 편집자·관리자만(서버도 같은 규칙 — 기록 도구 min_role editor · 원격 MCP에는 없다). 검토자·방송실 PC에는 탭이 없다.
  const ht = $("ptab-history");
  if (ht) ht.hidden = !canHistory();
  const ho = $("history-open");
  if (ho) ho.hidden = !canHistory();
  // 올린 파일(보기·고르기)은 편집자·관리자만(서버도 같은 규칙 — list_media·use_media min_role editor · 원격 MCP에는 없다)
  const mo = $("media-open");
  if (mo) mo.hidden = !canMedia();
  const bp = $("bg-lib-btn");
  if (bp) bp.hidden = !canMedia();
  if (!canHistory() && panelTab === "history") setPanelTab("props");
  const sub = $("import-ppt")?.querySelector(".mi-sub");
  if (sub) sub.textContent = "PDF · 이미지 (PPT는 PDF로 저장해서)";
  const net = $("net-addrs");
  if (net) {
    const a = document.createElement("a");
    a.href = location.origin; a.target = "_blank"; a.rel = "noopener"; a.textContent = location.origin;
    net.replaceChildren(a);
  }
  const v = $("app-version");
  if (v) v.textContent = "Lyra 클라우드";
  showAccount(w);
  // 앱으로 설치(PWA) — 매니페스트가 있는 클라우드 빌드에서만 돈다(설치판은 아무것도 안 한다). 계정 메뉴의 "앱으로 설치"를 누를 때만 설치 창.
  initPwa({ button: $("install-app"), presentersHere: () => presentersHere(), closeMenus });
}

// ===== 계정 · 로그아웃 (클라우드) =====
// 상단바 맨 오른쪽 동그라미(이메일 첫 글자) → 누가·어떤 역할로 로그인했나 + 로그아웃. 설치판은 로그인이 없어 감춘다.
// 로그아웃은 Access의 주소로 간다(client/shared/account.js — 이 앱과 팀 도메인 두 곳의 로그인 쿠키를 지우고 로그인 화면으로).
// 그 전에 ① 붙잡고 있는 입력을 저장하고 ② 서버로 가는 중인 저장을 기다리고 ③ 사라지거나 끊기는 것이 있으면 알린 뒤 묻는다.
let account = null;   // whoami — { kind, id, role, access_team }
let nudgeT = null;    // 방향키로 옮긴 요소 — 0.3초 뒤 저장(로그아웃 직전에는 바로)
function showAccount(w) {
  if (!w || !w.id || (w.kind !== "user" && w.kind !== "bot")) return;
  account = w;
  const btn = $("account-btn");
  btn.textContent = accountBadge(w);
  const role = ROLE_KO[w.role] || w.role || "";
  btn.title = `${w.id}${role ? ` · ${role}` : ""} — 계정 · 로그아웃`;
  btn.setAttribute("aria-label", `계정: ${w.id}${role ? ` (${role})` : ""}`);
  $("account-email").textContent = w.kind === "bot" ? `🤖 ${w.id}` : w.id;
  $("account-role").textContent = role || "역할 없음";
  // 서비스 토큰(봇)은 브라우저 로그인이 아니다 — 지울 쿠키가 없다(요청마다 토큰을 싣는다).
  const bot = w.kind === "bot";
  $("logout-btn").hidden = bot;
  if (bot) $("account-note").textContent = "서비스 토큰으로 접속했습니다 — 이 화면에서는 로그아웃할 것이 없습니다.";
  $("account-menu").hidden = false;
  wireMenu("account-btn", "menu-account");
  $("logout-btn").onclick = () => logout();
  watchLogin(w);
}
// "다시 로그인" = 로그아웃 확인(같은 브라우저 발표 창·저장 안 된 변경을 먼저 묻는다) → Access 로그아웃 → 로그인 화면(이메일 코드) → 새 24시간.
const relogin = () => logout({ relogin: true });

// ===== 로그인 끝나는 때 미리 알리기 (클라우드 · 사람만) =====
// whoami.auth_expires_in(Worker가 확인한 Access 토큰 exp)로 끝나는 때를 안다. 끝나기 6시간 전부터 위쪽 띠(✕로 닫으면 1시간 전에 한 번 더),
// 끝났으면 닫을 수 없는 띠. 규칙·문장 = client/shared/login-expiry.js. 발표 화면(출력)에는 아무것도 그리지 않는다.
// 다시 확인(whoami 한 번 — 다른 탭에서 다시 로그인했으면 쿠키가 새것이라 끝나는 때가 뒤로 간다 → 띠를 걷거나 낮춘다):
//   · 단계가 바뀔 때 · 띠가 보이는 동안 화면에 돌아오거나 창에 포커스가 올 때(1분에 한 번까지)
//   · 끝남 띠가 떠 있는 동안: 도구 호출이 성공했을 때 · 소켓 "hello"가 왔을 때(로그인이 살아 있다는 증거) · 2분마다
// 넘길 때마다 더 보내는 요청은 없다(성공 뒤 확인은 끝남 띠가 떠 있을 때만).
const login = { deadline: null, lost: false, lostAt: null, stage: "none", dismissed: "none", checkedStage: "none", timer: null, lastCheck: 0, checking: false, flashAt: 0, shown: "" };
const LOGIN_RECHECK_MS = 60000;
const LOGIN_EXPIRED_RECHECK_MS = 120000;
function watchLogin(w) {
  if (!w || w.kind !== "user") return;
  login.deadline = loginDeadline(w);
  if (login.deadline == null) return;
  login.dismissed = loadLoginDismissed(login.deadline);
  onAuthLost((e) => { if (!login.checking && isAuthLost(e, login.deadline)) loginLost(e); });
  onToolOk((name) => { if (name !== "whoami" && login.stage === "expired") recheckLogin({ minGap: 10000 }); });
  if (!login.timer) {
    login.timer = setInterval(() => {
      updateLogin();
      if (login.stage === "expired") recheckLogin({ minGap: LOGIN_EXPIRED_RECHECK_MS });
    }, 30000);
    const back = () => { updateLogin(); if (login.stage !== "none") recheckLogin({ minGap: LOGIN_RECHECK_MS }); };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") back(); });
    window.addEventListener("focus", back);
  }
  updateLogin();
}
// 시계로 단계를 다시 본다. 끝나는 때가 지나지 않았는데 loginLost가 끝남으로 둔 상태(서버가 로그인 끝남이라 했다)는 시계가 걷지 않는다 —
// 확인(whoami 성공)만 걷는다.
function updateLogin() {
  if (login.deadline == null) return;
  const stage = login.lost ? "expired" : loginStage(login.deadline);
  if (stage !== "none" && stage !== login.checkedStage) {
    login.checkedStage = stage;
    recheckLogin();   // 단계가 바뀔 때 한 번 — 다른 탭에서 다시 로그인했는지
  }
  login.stage = stage;
  renderLoginBanner();
}
async function recheckLogin({ minGap = 0 } = {}) {
  if (login.checking || Date.now() - login.lastCheck < minGap) return;
  login.checking = true;
  login.lastCheck = Date.now();
  try {
    const w = await rawCallTool("whoami");
    const d = loginDeadline(w);
    // 로그인이 살아 있다. 끝나는 때가 뒤로 갔거나(다시 로그인) 끝남이 잘못된 판정이었으면 그 끝나는 때로 다시 본다.
    if (d && (login.lost || d > login.deadline + 60000)) {
      const fresh = d > login.deadline + 60000;
      login.lost = false; login.lostAt = null;
      login.deadline = d;
      login.dismissed = fresh ? "none" : loadLoginDismissed(d);
      login.checkedStage = loginStage(d);   // 방금 확인했다 — 같은 단계에서 또 묻지 않게
      updateLogin();
    }
  } catch { /* 끝났으면 여기서 실패한다 — 띠가 이미 그걸 말한다(확인 중의 실패로는 띠를 흔들지 않는다) */ }
  finally { login.checking = false; }
}
// 넘기기·저장이 로그인 때문에 실패했다 — 같은 띠를 (닫았어도) 다시 보이고 잠깐 흔든다. 창을 띄우지 않는다(겹겹이 쌓이지 않게).
// 한 번의 실패가 두 길로 올 수 있어(api.js onAuthLost · sendPresent) 2초 안의 두 번째는 흔들지 않는다.
function loginLost() {
  if (!login.lost) login.lostAt = Date.now();
  login.lost = true;
  login.stage = "expired";
  login.checkedStage = "expired";
  const now = Date.now();
  const flash = now - login.flashAt > 2000;
  if (flash) login.flashAt = now;
  renderLoginBanner(flash);
}
// 띠에 적는 시각 — 서버가 끝났다고 했는데 아직 끝나는 때 전이면 "끝났습니다"는 그 실패 때를 적는다(미래 시각에 "끝났습니다"가 되지 않게).
function shownDeadline() {
  if (login.deadline == null) return null;   // 끝나는 때를 모른다 — 문장이 시각 없이 말한다
  return login.lost ? Math.min(login.deadline, login.lostAt ?? login.deadline) : login.deadline;
}
// ✕로 닫은 단계는 이 기기에 기억한다(같은 로그인 동안만 — 끝나는 때가 바뀌면 = 다시 로그인했으면 잊는다). 새로 고칠 때마다 다시 뜨지 않게.
const LOGIN_DISMISS_KEY = "lyra.loginNotice";
function loadLoginDismissed(deadline) {
  try {
    const v = JSON.parse(localStorage.getItem(LOGIN_DISMISS_KEY) || "null");
    return v && Math.abs(v.deadline - deadline) < 120000 && ["soon", "last"].includes(v.stage) ? v.stage : "none";
  } catch { return "none"; }
}
function saveLoginDismissed() {
  try { localStorage.setItem(LOGIN_DISMISS_KEY, JSON.stringify({ deadline: login.deadline, stage: login.dismissed })); } catch {}
}
function loginWarningBox(onRelogin) {
  if (login.deadline == null && !login.lost) return null;
  const stage = login.stage === "expired" ? "expired" : loginStage(login.deadline);
  if (stage === "none") return null;
  const box = elx("div", "login-warn" + (stage === "expired" ? " expired" : ""));
  box.setAttribute("role", "note");
  const txt = elx("div", "login-warn-text");
  txt.append(elx("strong", null, loginText(stage, shownDeadline())), elx("span", "login-warn-hint", RELOGIN_HINT));
  const b = elx("button", "ld-btn login-relogin", "다시 로그인");
  b.type = "button";
  b.onclick = onRelogin;
  box.append(txt, b);
  return box;
}
// 띠는 상단바 바로 아래 **흐름 안에** 둔다(body는 세로 flex) — 띠 높이만큼 목록·캔버스가 내려가서 아무 단추도 덮지 않는다
// (예전 고정 위치 띠는 아이패드의 순서 머리 ☑ 선택·캔버스 도구줄, 휴대폰의 목록 머리를 덮었다).
// 뜻(단계·문장)이 바뀔 때만 다시 그린다 — 30초마다 다시 그리면 화면 읽기가 매번 다시 읽고 [다시 로그인]·✕의 포커스가 빠진다.
// 끝남 = role alert(한 번 알린다), 곧 끝남 = role status(조용히).
function renderLoginBanner(flash = false) {
  let bar = $("login-banner");
  const show = bannerStage(login.stage, login.dismissed);
  if (show === "none") {
    if (bar && !bar.hidden) { bar.hidden = true; login.shown = ""; document.body.classList.remove("login-banner-on"); syncTopbarHeight(); }
    return;
  }
  const text = loginText(show, shownDeadline());
  const key = `${show}|${text}`;
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "login-banner";
    bar.className = "login-banner";
    bar.hidden = true;
    const top = document.querySelector(".topbar");
    if (top) top.after(bar); else document.body.prepend(bar);
  }
  if (key !== login.shown || bar.hidden) {
    const box = loginWarningBox(relogin);
    if (!box) return;
    const kids = [...box.childNodes];
    if (show !== "expired") {
      const x = elx("button", "login-x", "✕");
      x.type = "button"; x.title = "닫기"; x.setAttribute("aria-label", "로그인 안내 닫기");
      x.onclick = () => { login.dismissed = show; saveLoginDismissed(); renderLoginBanner(); };
      kids.push(x);
    }
    // 포커스가 띠 안에 있었으면 같은 자리 단추로 돌려준다(뜻이 바뀌어 다시 그릴 때)
    const had = bar.contains(document.activeElement) ? (document.activeElement.classList.contains("login-x") ? ".login-x" : ".login-relogin") : null;
    bar.setAttribute("role", show === "expired" ? "alert" : "status");
    bar.className = "login-banner" + (show === "expired" ? " expired" : "");
    bar.replaceChildren(...kids);
    bar.hidden = false;
    login.shown = key;
    document.body.classList.add("login-banner-on");
    syncTopbarHeight();
    if (had) bar.querySelector(had)?.focus();
  }
  if (flash) { bar.classList.remove("flash"); void bar.offsetWidth; bar.classList.add("flash"); }
}

// 서버로 가는 중인 내 저장(queueWrite)이 끝날 때까지 기다린다. 남은 수를 돌려준다(0 = 다 닿았다).
async function settleWrites(ms) {
  const until = Date.now() + ms;
  while (myWrites > 0 && Date.now() < until) {
    await Promise.race([writeChain, new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())))]);
  }
  return myWrites;
}
// 이 브라우저에 열린 발표 화면 수 — 발표 화면(presenter.js)이 BroadcastChannel로 대답한다(같은 브라우저·같은 주소만 닿는다).
// 로그아웃은 이 브라우저 전체의 로그인 쿠키를 지우므로, ▶ 발표로 연 창(같은 노트북의 프로젝터 화면)도 서버와 끊긴다.
function presentersHere(ms = 300) {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(0);
  return new Promise((resolve) => {
    const bc = new BroadcastChannel("lyra-presenter");
    const ask = `${CLIENT_ID}:${Date.now()}`;
    const tabs = new Set();
    bc.onmessage = (e) => { if (e.data?.type === "here" && e.data.ask === ask) tabs.add(e.data.tab); };
    bc.postMessage({ type: "who", ask });
    setTimeout(() => { bc.close(); resolve(tabs.size); }, ms);
  });
}
let loggingOut = false;
async function logout({ relogin = false } = {}) {
  if (loggingOut) return;
  loggingOut = true;
  closeMenus();
  try {
    // ① 붙잡고 있는 입력부터 저장 — 캔버스 글자 편집·속성 칸·서식 편집기는 포커스가 빠질 때(blur·change) 저장한다.
    const a = document.activeElement;
    if (a && a !== document.body && typeof a.blur === "function") a.blur();
    if (nudgeT) { clearTimeout(nudgeT); nudgeT = null; commitEls(); }
    // ② 화면을 먼저 바꿔 둔 저장(낙관적 쓰기)이 서버에 닿을 때까지(최대 8초). 발표 화면 확인은 그동안 같이 한다.
    if (myWrites > 0) toast("저장하는 중…");
    const [unsaved, presenterHere] = await Promise.all([settleWrites(8000), presentersHere()]);
    // ③ 사라지거나 끊기는 것이 있으면 알리고 묻는다(없어도 한 번은 묻는다 — 휴대폰에서 잘못 누르기 쉽다).
    const q = logoutQuestion({ unsaved, template: !!state.editingTemplate, presenterHere, presentLive: present.live || presentSessions.some((r) => r?.live), relogin });
    if (!(await ui.confirm({ title: q.title, message: q.message, confirmText: relogin ? "다시 로그인" : "로그아웃", danger: q.warn }))) return;
    location.assign(logoutUrl(location.origin, account?.access_team));
  } finally {
    loggingOut = false;
  }
}

function init() {
  initThemeSelect();
  wireListHelp();
  wireResponsive();      // 좁은 화면: 하단 탭 · 속성 서랍 · 터치용 ▲▼
  wireStaticGroups();   // 정적 접이식 그룹(슬라이드 배경)의 열림 상태 기억
  wireMenu("menu-add-btn", "menu-add", { closeOnItem: true });
  wireMenu("menu-service-btn", "menu-service", { closeOnItem: true });
  renderAddFields();
  $("service-select").onchange = (e) => selectService(e.target.value);
  $("new-service").onclick = newService;
  $("edit-service").onclick = editService;
  $("dup-service").onclick = duplicateService;
  $("del-service").onclick = deleteService;
  $("view-list").onclick = () => { state.mode = "list"; render(); };
  $("view-tiles").onclick = () => {
    state.mode = "tiles";
    // 휴대폰에서 "속성" 화면(서랍이 화면 전체)을 연 채 타일로 가면 서랍이 타일을 덮는데, 닫을 아래 탭은 감춰진다 → 순서 화면으로 둔다
    if (document.body.dataset.pane === "props") setPane("list");
    render();
  };
  // 슬라이드 추가 모달(＋추가 → 종류)
  $("add-type").onchange = renderAddFields;
  $("add-slide-btn").onclick = () => addSlide("end");
  $("add-after-btn").onclick = () => addSlide("after");
  $("add-close").onclick = closeAddSlide;
  $("add-modal").addEventListener("pointerdown", (e) => { if (e.target === $("add-modal")) closeAddSlide(); });
  $("add-modal").addEventListener("keydown", (e) => {   // Enter = 선택 아래에 추가 (찬송가 검색창은 제외)
    if (e.key !== "Enter" || e.target.tagName === "TEXTAREA" || e.target.closest(".hymn-search")) return;
    e.preventDefault(); addSlide("after");
  });
  // 디자인 템플릿 모달
  $("tpl-btn").onclick = openTemplates;
  $("tpl-close").onclick = closeTemplates;
  $("tpl-modal").addEventListener("pointerdown", (e) => { if (e.target === $("tpl-modal")) closeTemplates(); });

  // 드래그드롭: 이미지/PDF/PPT 파일을 현재 예배에 슬라이드로 가져오기
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $("drop-overlay").hidden = false; });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("drop-overlay").hidden = true; });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth = 0; $("drop-overlay").hidden = true;
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    if (!state.serviceId) { toast("먼저 예배를 선택하거나 만들어 주세요"); return; }
    const IMG_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
    const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v", "ogv", "ogg"]);
    for (const f of files) {
      const ext = (f.name.split(".").pop() || "").toLowerCase();
      if (IMG_EXT.has(ext)) {
        // 이미지: 새 슬라이드가 아니라 현재 슬라이드에 이미지 요소로 첨부
        if (!selectedSlide()) { toast("이미지를 붙일 슬라이드를 먼저 선택하세요"); continue; }
        try { const { url } = await uploadFile(f); await addElement("image", { url }); toast("이미지 첨부됨"); }
        catch (err) { toast("이미지 첨부 실패: " + err.message); }
      } else if (VIDEO_EXT.has(ext)) {
        // 영상: 현재 슬라이드에 영상 요소로 첨부(소리는 발표 화면에서 재생)
        if (!selectedSlide()) { toast("영상을 붙일 슬라이드를 먼저 선택하세요"); continue; }
        try { const { url } = await uploadFile(f); await addElement("video", { url }); toast("영상 첨부됨(발표 화면에서 소리 재생)"); }
        catch (err) { toast("영상 첨부 실패: " + err.message); }
      } else {
        await importSlidesFile(f);   // PDF/PPT → 슬라이드로 가져오기(선택 아래)
      }
    }
  });

  // 복사/붙여넣기 (⌘/Ctrl+C·V):
  //  - 요소가 선택돼 있으면 요소를, 아니면 슬라이드(리스트·타일 멀티셀렉)를 대상으로.
  document.addEventListener("keydown", (e) => {
    if (isTypingTarget()) return;   // 입력·인라인 편집 중엔 전역 단축키 무시
    // 창(모달·앱 안 확인창)이 열려 있으면 창 뒤의 장·요소를 건드리지 않는다(Delete·⌘Z·⌘C·⌘V·PageUp/Down) — Esc 닫기는 따로
    if (anyModalOpen()) return;
    // PageUp/PageDown = 이전/다음 슬라이드 (리스트 모드, 발표 화면과 같은 키)
    if ((e.key === "PageUp" || e.key === "PageDown") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (state.mode !== "list" || state.editingTemplate || anyModalOpen()) return;
      e.preventDefault();
      navSlide(e.key === "PageDown" ? 1 : -1);
      return;
    }
    // 요소 선택이 없을 때 Del/Backspace → 선택한 순서 삭제(멀티셀렉 한 번에).
    // (요소가 선택된 경우는 요소 삭제 핸들러가 처리)
    if (state.editEl == null && (e.key === "Delete" || e.key === "Backspace")) {
      if (state.selectedSet.size) { e.preventDefault(); deleteSelected(); }
      return;
    }
    if (!(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    // 실행취소/다시실행
    if (k === "z") { e.preventDefault(); (e.shiftKey ? redo() : undo()); return; }
    if (k === "y") { e.preventDefault(); redo(); return; }   // Windows 다시실행
    if (k !== "c" && k !== "v") return;
    e.preventDefault();
    if (k === "c") {
      // 복사: 요소가 선택돼 있으면 요소, 아니면 슬라이드
      if (state.editEl != null) copyElement(); else copySelectedSlides();
    } else {
      // 붙여넣기: 마지막에 복사한 종류로(다른 슬라이드로 이동해도 요소 붙여넣기 가능)
      if (lastCopyKind === "element") pasteElement(); else pasteSlides();
    }
  });
  $("undo-btn").onclick = undo;
  $("redo-btn").onclick = redo;
  $("prev-slide").onclick = () => navSlide(-1);
  $("next-slide").onclick = () => navSlide(1);
  $("del-slide").onclick = deleteSelected;
  $("present-here").onclick = presentHere;
  $("insp-bg-type").onchange = () => {
    renderBgFields(selectedSlide()?.background);
    const t = $("insp-bg-type").value;
    if (t === "theme" || t === "color" || t === "gradient") saveInspector();  // 즉시 적용(이미지/영상은 URL 지정 후)
  };
  $("insp-save").onclick = saveInspector;

  // element toolbar + design panel
  document.querySelectorAll(".canvas-tools [data-add]").forEach((b) => {
    // 이미지: 클라우드 편집자·관리자는 "올린 이미지에서 고르기" 창(안에 ＋새로 올리기) — 같은 그림을 두 번 올리지 않게. 그 밖은 바로 파일 고르기.
    b.onclick = () => (b.dataset.add !== "image" ? addElement(b.dataset.add)
      : canMedia() ? mlib.open({ kinds: ["image"], title: "이미지 넣기 — 올린 이미지에서 고르기 또는 새로 올리기", onPick: (got) => addElement("image", { url: got.url }) })
      : $("el-image-file").click());
  });
  $("el-image-file").onchange = async (e) => {
    if (!e.target.files[0]) return;
    try { const { url } = await uploadFile(e.target.files[0]); await addElement("image", { url }); }
    catch (err) { msg("add-msg", err.message, true); }
    e.target.value = "";
  };
  // keyboard: Delete removes selected element, arrows nudge
  document.addEventListener("keydown", (e) => {
    if (state.mode !== "list" || state.editEl == null) return;
    if (isTypingTarget()) return;   // 입력·인라인 편집 중엔 Del/방향키가 요소를 지우거나 옮기지 않게
    if (anyModalOpen()) return;     // 창 안에서 누른 ←/Backspace가 창 뒤의 요소를 옮기거나 지우지 않게(발표 중인 장도)
    const group = [...state.editElSet].map((gi) => els()[gi]).filter(Boolean);
    if (!group.length) return;
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); deleteSelectedEls(); }
    else if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      const d = 0.005;
      for (const el of group) {   // 선택된 요소들을 함께 nudge
        if (e.key === "ArrowLeft") el.x = clamp01((el.x ?? 0.4) - d);
        if (e.key === "ArrowRight") el.x = clamp01((el.x ?? 0.4) + d);
        if (e.key === "ArrowUp") el.y = clamp01((el.y ?? 0.4) - d);
        if (e.key === "ArrowDown") el.y = clamp01((el.y ?? 0.4) + d);
      }
      repaintEls();
      clearTimeout(nudgeT);
      nudgeT = setTimeout(() => { nudgeT = null; commitEls(); }, 300);
    }
  });

  $("export-btn").onclick = openExport;        // 메뉴 → 모달
  $("export-close").onclick = closeExport;
  $("export-modal").addEventListener("pointerdown", (e) => { if (e.target === $("export-modal")) closeExport(); });
  $("export-pdf-btn").onclick = exportPdf;
  $("export-img-btn").onclick = exportImages;
  $("export-pkg-btn").onclick = exportService;
  $("viewlink-btn").onclick = openViewLinks;
  $("sound-open").onclick = openSoundTab;
  $("history-open").onclick = openHistoryTab;
  $("viewlink-close").onclick = closeViewLinks;
  $("viewlink-create").onclick = createViewLink;
  $("viewlink-copy").onclick = copyViewLink;
  $("viewlink-modal").addEventListener("pointerdown", (e) => { if (e.target === $("viewlink-modal")) closeViewLinks(); });
  $("members-btn").onclick = openMembers;
  $("members-close").onclick = closeMembers;
  $("mem-add").addEventListener("submit", submitAddMember);
  $("members-modal").addEventListener("pointerdown", (e) => { if (e.target === $("members-modal")) closeMembers(); });
  // 대상이 바뀌면 "몇 장 나갑니다" 안내를 다시 계산한다.
  for (const el of document.querySelectorAll('input[name="ex-scope"], #export-hidden')) {
    el.addEventListener("change", updateExportNote);
  }
  $("import-btn").onclick = () => $("import-file").click();
  $("import-file").onchange = (e) => e.target.files[0] && importService(e.target.files[0]);
  $("import-ppt").onclick = () => $("import-ppt-file").click();
  $("import-ppt-file").onchange = (e) => { const f = e.target.files[0]; if (f) importSlidesFile(f); e.target.value = ""; };
  // 라이브러리 모달
  $("library-btn").onclick = openLibrary;
  $("library-close").onclick = closeLibrary;
  $("lib-save").onclick = saveLibraryDir;
  $("lib-reindex").onclick = () => reindexLibrary();
  $("lib-query").addEventListener("input", () => { clearTimeout(libSearchTimer); libSearchTimer = setTimeout(searchLibrary, 250); });
  $("lib-prerender").onclick = prerenderLibResults;
  $("lib-pre-scan").onclick = scanPrerenderDir;
  $("lib-pre-run").onclick = runPrerenderDir;
  $("lib-pre-cancel").onclick = cancelPrerenderDir;
  $("lib-pre-dir").addEventListener("keydown", (e) => { if (e.key === "Enter") scanPrerenderDir(); });
  $("library-modal").addEventListener("pointerdown", (e) => { if (e.target === $("library-modal")) closeLibrary(); });
  // 📚 PPT 라이브러리(클라우드)
  $("clib-btn").onclick = openCloudLibrary;
  $("clib-close").onclick = closeCloudLibrary;
  $("clib-back").onclick = () => { clibShow("browse"); renderClibGrid(); };
  $("clib-new").onclick = openClibUpload;
  $("clib-more").onclick = () => clibSearch({ more: true });
  $("clib-query").addEventListener("input", () => {
    clearTimeout(clib.timer);
    clib.timer = setTimeout(() => { clib.query = $("clib-query").value.trim(); clibSearch(); }, 250);
  });
  for (const id of ["clib-from", "clib-to"]) $(id).addEventListener("input", syncClibPicks);
  $("clib-clear").onclick = () => { clib.picks = []; syncClibPicks(); };
  $("clib-add").onclick = clibInsert;
  $("clib-edit-form").addEventListener("submit", clibSaveEdit);
  $("clib-delete").onclick = clibDelete;
  $("clib-file").addEventListener("change", clibPickedFiles);
  $("clib-up-form").addEventListener("submit", clibUpload);
  $("clib-modal").addEventListener("pointerdown", (e) => { if (e.target === $("clib-modal")) closeCloudLibrary(); });
  // 오른쪽 패널 탭 [속성 | 사운드] + 사운드 탭
  wirePanelTabs();
  // 칸(이름·볼륨·고르기)을 만지는 동안 미룬 다시 그리기 — 칸을 떠나면 한다(다음 틱: change → saveTrack이 먼저)
  $("sound-pane").addEventListener("focusout", () => setTimeout(() => renderSoundList(), 0));
  for (const b of document.querySelectorAll(".hist-chip")) b.onclick = () => setHistFilter(b.dataset.hf);
  $("hist-more").onclick = () => loadHistory({ more: true });
  $("hist-snaps").onclick = openSnapshots;
  $("insp-last-hist").onclick = openSlideHistory;
  $("sound-add").onclick = () => $("sound-file").click();
  $("sound-pick").onclick = () => mlib.open({ kinds: ["audio"], onPick: addTrackFromLibrary });
  $("bg-lib-btn").onclick = () => mlib.open({ kinds: ["video", "image"], onPick: pickBackground });
  $("media-open").onclick = () => { closeMenus(); mlib.open({ browse: true }); };
  $("sound-file").onchange = (e) => { const f = e.target.files[0]; if (f) addTrackFile(f); e.target.value = ""; };
  // 상태 점검 모달
  $("diag-btn").onclick = openDiag;
  $("diag-close").onclick = closeDiag;
  $("diag-refresh").onclick = renderDiag;
  $("diag-register").onclick = registerContentNow;
  $("diag-modal").addEventListener("pointerdown", (e) => { if (e.target === $("diag-modal")) closeDiag(); });
  // 찬양 가사 모달
  $("song-btn").onclick = openSongs;
  $("song-close").onclick = closeSongs;
  $("song-query").addEventListener("input", () => { clearTimeout(songTimer); songTimer = setTimeout(searchSongs, 200); });
  $("song-copy").onclick = async () => {
    const text = $("song-lyrics").value;   // 편집 중인 내용을 그대로 복사
    if (!text.trim()) return;
    const ok = await copyText(text, $("song-lyrics"));
    msg("song-status", ok ? "가사 복사됨 · ＋추가에서 템플릿을 고르고 붙여넣으세요"
      : "복사가 막혔습니다 — 아래 칸에서 직접 선택해 복사하세요");
  };
  $("song-new").onclick = async () => {
    if (!(await confirmSongDiscard())) return;
    for (const r of document.querySelectorAll("#song-list .song-row.sel")) r.classList.remove("sel");
    showSongEditor({ id: null, title: "", text: "" });
    msg("song-status", "새 곡 — 제목과 가사를 넣고 저장하세요");
    $("song-title").focus();
  };
  $("song-add").onclick = addSongToService;
  $("song-save").onclick = saveSong;
  $("song-delete").onclick = deleteSong;
  // 편집 중 표시 + 장/줄 수 실시간 갱신
  $("song-lyrics").addEventListener("input", () => { markSongDirty(true); updateSongMeta(); });
  $("song-title").addEventListener("input", () => markSongDirty(true));
  $("song-modal").addEventListener("pointerdown", async (e) => {
    if (e.target === $("song-modal") && await confirmSongDiscard()) closeSongs();
  });
  $("style-copy-btn").onclick = copyStyleToOthers;
  // 배경 고르기 모달 (여러 슬라이드에 같은 배경 영상)
  $("bg-pick-btn").onclick = openBgPicker;
  $("bg-close").onclick = closeBgPicker;
  $("bg-upload-btn").onclick = () => $("bg-file").click();
  $("bg-file").onchange = (e) => { const f = e.target.files[0]; if (f) uploadBackground(f); e.target.value = ""; };
  $("bg-modal").addEventListener("pointerdown", (e) => { if (e.target === $("bg-modal")) closeBgPicker(); });
  // 성구 모달
  $("bibleref-btn").onclick = openBibleRef;
  $("bibleref-close").onclick = closeBibleRef;
  $("bibleref-input").addEventListener("input", () => { clearTimeout(bibleRefTimer); bibleRefTimer = setTimeout(previewBibleRefs, 200); });
  $("bibleref-pdf-btn").onclick = () => $("bibleref-pdf-file").click();
  $("bibleref-pdf-file").onchange = (e) => { const f = e.target.files[0]; if (f) extractBibleRefsFromPdf(f); e.target.value = ""; };
  $("bibleref-add").onclick = addBibleRefSlides;
  $("bibleref-modal").addEventListener("pointerdown", (e) => { if (e.target === $("bibleref-modal")) closeBibleRef(); });
  $("tpl-save").onclick = saveCurrentAsTemplate;
  $("tpl-edit-save").onclick = saveTemplateEdit;
  $("tpl-edit-cancel").onclick = cancelTemplateEdit;
  loadServices();
  // 읽기 전용이면(클라우드 미리보기 등) 처음에 한 번 알린다. 클라우드면 설치판 전용 기능을 감춘다.
  runtimeInfo().then((w) => {
    whoKnown = !!w && !w.failed;   // whoami가 실패했으면(역할 모름) 같은 브라우저 직통을 쓰지 않는다 — 서버 길만
    if (w?.readonly) readonlyNotice();
    if (w && !w.local) applyCloudUi(w);
    else { loadNetwork(); loadVersion(); wireCloudPull(w); }
  });
  loadTemplates();
  loadFonts();
  loadBackgrounds();
  wirePresentButton();  // ▶ 발표 = 발표 세션 시작(다른 예배가 나가는 중이면 확인)
  initLiveMedia();      // 발표 중 실시간 플레이바(영상·사운드 트랙이 나갈 때만 보인다)
  connectPresentWs();   // 발표 위치를 따라가 리스트·타일에 "발표중" 표시 + 접속자 표시
}

init();
