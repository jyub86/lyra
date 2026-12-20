// Presentation-control tools (design §8-2). "지금 발표 화면에 무엇이 나가나" — **세션마다** 하나씩.
// Writers publish on the event bus; the WebSocket adapter relays to presenter clients. Tools stay
// transport-agnostic.
//
// ★ 발표 세션(설계 3.4): 발표는 **▶ 발표로 명시적으로 시작하는 세션**이다. present_start 한 곳에서만 발표할 예배가 바뀐다.
//   편집기에서 예배를 열거나 바꾸는 것은 발표 화면에 아무 영향이 없다. 세션에는 누가·언제 시작했는지가 남는다.
//
// ★ 여러 세션(v4.39 — 2026-12-07 오너 요청 "한 번에 하나의 세션밖에 사용할 수 없습니다"):
//   세션 = 이름이 있는 발표 자리(예: 기본·교육관). 세션마다 예배·장·블랙아웃·seq·epoch·누가 시작했나·마지막 조작이 따로 있다.
//   · 기본 세션(id "main")은 늘 있다 — 세션을 모르는 예전 호출(인자 없음)·예전 발표 주소(/presenter/)·방송실 PC 즐겨찾기가 이걸 따른다.
//     그래서 배포해도 아무것도 깨지지 않는다(예전 상태가 그대로 기본 세션이다).
//   · 다른 세션은 present_start(session = 새 id, name)가 만든다. id는 편집기가 미리 정한다 — 발표 창 주소(/presenter/?s=<id>)를
//     **진짜 링크**로 열어야 해서(팝업 차단·사파리) 서버에 먼저 물어볼 수 없다.
//   · 끝내기(present_session_end) · 이름 바꾸기(present_session_rename). 발표 화면이 붙어 있지 않은 채 12시간 넘게 조작이 없으면
//     저절로 끝난다(기본 세션은 비워진다 — 이름·epoch는 남는다). 끝낸 세션의 발표 화면은 그 화면 그대로 혼자 넘긴다.
//   · driver = 마지막으로 넘긴 사람·탭(소프트 표시 — 잠그지 않는다. 끊긴 잠금이 예배 직전 발목을 잡는다). 편집기가 "이어받기"를 묻는 데 쓴다.
//
// 발표 화면은 **로컬 우선**으로 움직인다(키를 누르면 먼저 화면을 넘기고 서버에 알린다).
// 그래서 상태에 순서 번호를 붙여 내보낸다(세션마다):
//   seq    = 상태가 바뀔 때마다 +1. 발표 화면은 이미 본 것보다 낮은 seq를 버린다(늦게 온 에코).
//   epoch  = 서버가 상태를 잃을 때마다 새로 정해지는 값. 바뀌면 발표 화면이 자기 위치를 되돌려 준다.
//   origin = 이 명령을 보낸 탭(x-lyra-client). 보낸 탭은 이미 넘겼으므로 에코로 다시 움직이지 않는다.
//   nonce  = 보낸 쪽이 붙인 요청 번호(그대로 돌려준다 — 디버깅·추적용).
//
// 상태 저장소(ctx.present = { load(id), save(st), list(), remove(id), presenters(id) }):
//   설치판은 프로세스 메모리(서버를 다시 켜면 epoch가 바뀐다 — 예전과 같다).
//   클라우드 DO는 SQLite에 둔다 — DO는 WebSocket을 쥔 채 메모리에서 내려갈 수 있어(Hibernation) 모듈 변수가
//   사라지면 epoch가 바뀐 것처럼 보이고, 그 순간 온 휴대폰 리모컨 명령을 발표 화면이 "재시작"으로 보고
//   자기 위치로 덮어쓴다. 저장해 두면 epoch가 이어진다(넘길 때마다 행 1개 — 일요일 수백 행).
//   presenters(id) = 그 세션에 붙은 발표 화면 수(런타임의 WebSocket 방이 센다) — live 표시·저절로 끝내기에 쓴다.
import { register } from "./registry.js";
import { actorLabel, actorKey } from "./access.js";
import { ulid } from "../lib/ulid.js";

export const DEFAULT_SESSION = "main";
export const DEFAULT_SESSION_NAME = "기본";
export const IDLE_MS = 12 * 60 * 60 * 1000;   // 발표 화면 없이 조작이 없으면 이만큼 뒤 저절로 끝난다
export const MAX_SESSIONS = 8;                 // 한 교회에 동시에 열린 세션(기본 포함)
export const NAME_MAX = 30;
const SID_RE = /^[A-Za-z0-9_-]{4,40}$/;        // "main" 또는 편집기가 만든 id(ULID·UUID 모양)

// 설치판(프로세스 메모리) 기본 세션의 epoch는 서버가 켜진 뒤 처음 쓸 때 정한다(켤 때마다 새 값).
// 모듈을 읽을 때 만들면 안 된다 — 클라우드 교회 DO(church.js)가 이 모듈을 바로 불러오는데, Workers는 전역 범위에서
// 난수를 막는다("Disallowed operation called within global scope" — wrangler dev가 뜨지 않았다).

export const validSessionId = (id) => typeof id === "string" && SID_RE.test(id);

export function cleanSessionName(name) {
  if (name == null) return null;
  const s = String(name).normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
  return s || null;
}

export function freshPresentState(epoch = ulid(), session = DEFAULT_SESSION, name = null) {
  return {
    session,
    name: name || (session === DEFAULT_SESSION ? DEFAULT_SESSION_NAME : "새 세션"),
    service_id: null, index: 0, blackout: false, seq: 0, epoch,
    session_id: null,           // 이 세션에서 지금 예배를 시작한 회차 id(예전 필드 — 다른 예배로 바꾸면 새 값)
    started_by: null, started_at: null,
    last_at: null,              // 마지막 조작(시작·넘기기·블랙아웃) — 저절로 끝내기 기준
    driver: null,               // { who, tab, at } 마지막으로 넘긴 사람·탭(소프트 표시)
    created_at: null,
  };
}

// 프로세스 메모리 저장소(설치판 기본값). presenters는 WebSocket 어댑터가 꽂는다.
export function createMemoryPresentStore({ bootEpoch = null } = {}) {
  const map = new Map();
  let counter = () => 0;
  let epoch = bootEpoch;
  return {
    get bootEpoch() { return (epoch ??= ulid()); },
    load: (id) => (map.has(id) ? JSON.parse(JSON.stringify(map.get(id))) : null),
    save: (st) => { map.set(st.session, JSON.parse(JSON.stringify(st))); },
    list: () => [...map.values()].map((v) => JSON.parse(JSON.stringify(v))),
    remove: (id) => { map.delete(id); },
    presenters: (id) => counter(id),
    setPresenterCounter: (fn) => { counter = typeof fn === "function" ? fn : () => 0; },
  };
}
export const memoryPresentStore = createMemoryPresentStore();

const storeOf = (ctx) => ctx?.present ?? memoryPresentStore;
const now = () => new Date().toISOString();
const presentersOf = (ctx, id) => { try { return Number(storeOf(ctx).presenters?.(id)) || 0; } catch { return 0; } };

function normalize(raw, id) {
  const st = { ...freshPresentState(raw.epoch, id, raw.name), ...raw, session: id };
  if (!st.name) st.name = id === DEFAULT_SESSION ? DEFAULT_SESSION_NAME : "새 세션";
  if (!st.last_at) st.last_at = st.started_at ?? null;   // 예전 상태(v4.38까지)엔 last_at이 없다
  return st;
}

const fail = (code, message) => Object.assign(new Error(message), { code });

function sessionArg(session) {
  if (session == null || session === "") return DEFAULT_SESSION;
  if (!validSessionId(session)) throw fail("INVALID_INPUT", `발표 세션 id 모양이 아닙니다: ${JSON.stringify(session)}`);
  return session;
}

// 한 세션 읽기. 기본 세션은 늘 있다(저장소가 비어 있으면 새로 만들어 저장 — epoch가 이때 정해진다). 다른 세션이 없으면 null.
export function loadSession(ctx, id = DEFAULT_SESSION) {
  const store = storeOf(ctx);
  const raw = store.load(id);
  if (raw) return normalize(raw, id);
  if (id !== DEFAULT_SESSION) return null;
  const st = freshPresentState(store.bootEpoch ?? ulid());
  st.created_at = now();
  store.save(st);
  return st;
}

// 예전 이름(설치판 WebSocket 어댑터·외부 스크립트) — 기본 세션.
export function loadPresentState(ctx) { return loadSession(ctx, DEFAULT_SESSION); }

// 발표 화면이 붙어 있지 않은 채 오래 쉬었나(기본 세션은 비워 두기만 한다).
function expired(ctx, st, t) {
  if (!st.service_id && st.session === DEFAULT_SESSION) return false;   // 이미 비어 있는 기본 세션
  const last = Date.parse(st.last_at || st.started_at || st.created_at || "");
  const idle = Number(storeOf(ctx).idleMs) || IDLE_MS;
  if (!Number.isFinite(last) || t - last < idle) return false;
  return presentersOf(ctx, st.session) === 0;
}

// 끝내기: 기본 세션은 비우고(이름·epoch·seq는 남긴다 — 붙어 있던 발표 화면이 "재시작"으로 오해하지 않게), 다른 세션은 지운다.
function endSession(ctx, st, reason) {
  const store = storeOf(ctx);
  if (st.session === DEFAULT_SESSION) {
    const idle = { ...st, service_id: null, index: 0, blackout: false, session_id: null, started_by: null, started_at: null, driver: null, last_at: now() };
    idle.seq += 1;
    store.save(idle);
    ctx.events?.publish("present", { action: "end", reason, ...publicState(idle), origin: ctx?.origin ?? null, nonce: null });
    return idle;
  }
  store.remove(st.session);
  ctx.events?.publish("present", { action: "end", reason, session: st.session, name: st.name, service_id: null, origin: ctx?.origin ?? null, nonce: null });
  return null;
}

// 열린 세션 목록(기본 세션 먼저, 그다음 만든 순). 오래 쉰 세션은 여기서 끝낸다(알람 없이 — 행 쓰기·CPU를 아끼려고).
export function listSessions(ctx) {
  const store = storeOf(ctx);
  loadSession(ctx, DEFAULT_SESSION);   // 기본 세션이 늘 목록에 있게
  const t = Date.now();
  const out = [];
  for (const raw of store.list?.() ?? []) {
    if (!raw?.session) continue;
    let st = normalize(raw, raw.session);
    if (expired(ctx, st, t)) {
      st = endSession(ctx, st, "idle");
      if (!st) continue;
    }
    out.push(st);
  }
  out.sort((a, b) => (a.session === DEFAULT_SESSION ? -1 : b.session === DEFAULT_SESSION ? 1 : String(a.created_at || "").localeCompare(String(b.created_at || "")) || a.session.localeCompare(b.session)));
  return out;
}

// 한 세션 읽기 + 오래 쉬었으면 여기서 끝낸다(목록을 안 봐도 같은 결과 — 다음 주일에 켠 발표 창이 지난주 예배를 따라가지 않게).
function loadActive(ctx, id) {
  const st = loadSession(ctx, id);
  if (!st || !expired(ctx, st, Date.now())) return st;
  return endSession(ctx, st, "idle");   // 기본 세션 = 비운 상태, 다른 세션 = null
}

// 목록에 싣는 한 줄(편집기 ▶ 발표 고르기·접속자에게 돌리는 "sessions" 알림).
export function sessionSummary(ctx, st) {
  return {
    session: st.session, name: st.name, default: st.session === DEFAULT_SESSION,
    service_id: st.service_id, index: st.index, blackout: st.blackout,
    live: presentersOf(ctx, st.session) > 0, presenters: presentersOf(ctx, st.session),
    started_by: st.started_by, started_at: st.started_at, last_at: st.last_at, driver: st.driver ?? null,
  };
}

// 밖으로 내보내는 모양 — 저장소에만 두는 필드(last_nonce · 예전 recent_cmds)는 뺀다.
export function publicState(st) {
  if (!st) return st;
  const { recent_cmds, last_nonce, ...rest } = st;
  return rest;
}

// 같은 명령을 두 번 적용하지 않는다(편집기가 소켓으로 보낸 넘기기의 답이 늦어 HTTP로 다시 보낼 때 — 같은 탭·같은 nonce).
// 탭(origin)마다 "적용한 가장 큰 nonce"를 세션 행에 같이 둔다(행 쓰기가 늘지 않는다). 그 수 이하면 거절 — 같은 명령의 늦은 사본도,
// 같은 탭의 더 새 명령보다 늦게 도착한 예전 명령도 화면을 되돌리지 못한다. 그 사이에 남의 명령이 몇 개 오든 상관없다
// (예전: 세션 전체 최근 8개 — 발표 창 키 연타 8번이면 잊어서 늦은 사본이 다시 적용됐다).
// 탭 id는 페이지마다 새로 만들고(api.js CLIENT_ID) nonce는 그 페이지에서 1부터 늘기만 한다. 표는 탭 LAST_NONCE_TABS개까지 — 오래 안 쓴 탭부터 뺀다.
// origin·nonce가 없는 호출(CLI·예전 스크립트)은 늘 적용.
const LAST_NONCE_TABS = 16;
// 키 = 행위자 + 탭. 탭 id는 다른 멤버에게도 보인다(접속자 표시·origin·driver.tab) — 탭 id만으로 세면 남이 그 id에 아주 큰 nonce를
// 한 번 보내(블랙아웃 그대로 같은 헛동작이라도) 그 탭의 다음 넘기기를 모두 조용히 duplicate로 만들 수 있었다.
// 행위자는 서버가 확인한 신원(actorKey — 이메일·봇 이름, 클라이언트 꼬리 없이)이라 남이 흉내 낼 수 없다.
const tabKey = (ctx) => `t:${actorKey(ctx.actor) ?? ""}|${ctx.origin}`;   // 앞에 붙여 "__proto__" 같은 이름이 객체 속성을 건드리지 않게
const hasCmdId = (ctx, nonce) => typeof ctx?.origin === "string" && ctx.origin !== "" && Number.isInteger(nonce);
function seenBefore(st, ctx, nonce) {
  if (!hasCmdId(ctx, nonce)) return false;
  const last = st.last_nonce?.[tabKey(ctx)];
  return Array.isArray(last) && nonce <= last[0];
}
function noteCmd(st, ctx, nonce) {
  delete st.recent_cmds;   // 예전 행
  if (!hasCmdId(ctx, nonce)) return;
  const map = { ...(st.last_nonce && typeof st.last_nonce === "object" ? st.last_nonce : {}) };
  map[tabKey(ctx)] = [nonce, Date.now()];
  const tabs = Object.keys(map);
  if (tabs.length > LAST_NONCE_TABS) {
    tabs.sort((a, b) => (map[a][1] ?? 0) - (map[b][1] ?? 0));
    for (const t of tabs.slice(0, tabs.length - LAST_NONCE_TABS)) delete map[t];
  }
  st.last_nonce = map;
}

function emit(ctx, st, action, nonce) {
  st.seq += 1;
  storeOf(ctx).save(st);
  const pub = publicState(st);
  ctx.events.publish("present", { action, ...pub, origin: ctx?.origin ?? null, nonce: nonce ?? null });
  return { ok: true, ...pub, live: presentersOf(ctx, st.session) > 0 };
}

// 새 회차: 다른 예배로 바꾸거나(첫 장부터), 처음 시작할 때.
function startRun(st, service_id, ctx) {
  st.service_id = service_id;
  st.index = 0;
  st.blackout = false;
  st.session_id = ulid();
  st.started_by = actorLabel(ctx?.actor) ?? null;
  st.started_at = now();
}

// 마지막으로 넘긴 사람·탭 — 편집기의 "이어받기" 물음에 쓴다.
function touch(st, ctx) {
  const t = now();
  st.last_at = t;
  const who = actorLabel(ctx?.actor) ?? null;
  st.driver = { who, tab: ctx?.origin ?? null, at: t };
}

// 없는 세션 만들기(present_start · 발표 화면의 되살리기).
function createSession(ctx, id, name) {
  // 기본 세션은 저장소에 아직 없어도 늘 하나로 센다.
  const others = (storeOf(ctx).list?.() ?? []).filter((s) => s?.session && s.session !== id && s.session !== DEFAULT_SESSION).length;
  if (others + 1 >= MAX_SESSIONS) throw fail("INVALID_INPUT", `발표 세션은 ${MAX_SESSIONS}개까지 열 수 있습니다 — 쓰지 않는 세션을 끝내세요`);
  const st = freshPresentState(ulid(), id, cleanSessionName(name) || defaultName(ctx));
  st.created_at = now();
  return st;
}
function defaultName(ctx) {
  const names = new Set((storeOf(ctx).list?.() ?? []).map((s) => s?.name));
  for (let n = 2; ; n++) if (!names.has(`세션 ${n}`)) return `세션 ${n}`;
}

const nonceProp = { type: "integer", description: "보낸 쪽 요청 번호(에코에 그대로 실린다)" };
const sessionProp = { type: "string", description: "발표 세션 id. 생략하면 기본 세션(예전 동작 — 세션이 하나뿐이던 때와 같다)" };

register({
  name: "get_presentation_state",
  title: "발표 상태 보기",
  access: "read",
  description: "발표 상태를 반환한다: 발표 중인 예배(service_id)·슬라이드 인덱스·블랙아웃·세션 이름·누가·언제 시작했나·마지막 조작 + seq·epoch. " +
    "발표 세션이 여럿일 수 있다(예: 기본·교육관) — session을 주면 그 세션, 생략하면 기본 세션. sessions: true면 열려 있는 세션 목록" +
    "(세션마다 이름·예배·장·발표 화면이 붙어 있나(live)·마지막으로 넘긴 사람)도 함께 준다. 없는(끝난) 세션이면 NOT_FOUND.",
  input_schema: {
    type: "object",
    properties: {
      session: sessionProp,
      sessions: { type: "boolean", description: "true면 열려 있는 발표 세션 목록(sessions[])도 함께" },
    },
  },
  handler: ({ session, sessions } = {}, ctx) => {
    const id = sessionArg(session);
    const list = sessions ? listSessions(ctx) : null;   // 먼저 — 오래 쉰 세션을 끝낸 뒤에 읽는다
    const st = loadActive(ctx, id);
    if (!st) throw fail("NOT_FOUND", `그 발표 세션은 없습니다(끝났거나 12시간 넘게 쉬어 닫혔습니다): ${id}`);
    return { ...publicState(st), live: presentersOf(ctx, id) > 0, ...(list ? { sessions: list.map((s) => sessionSummary(ctx, s)) } : {}) };
  },
});

register({
  name: "present_start",
  title: "발표 시작",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 세션을 시작한다(▶ 발표). 그 세션의 발표 화면이 이 예배를 띄운다. 이미 같은 예배를 발표 중이면 위치를 그대로 둔다 " +
    "(발표 창을 하나 더 열어도 1장으로 돌아가지 않는다). 다른 예배면 그 예배의 첫 장(page_index를 주면 그 장)부터 새로 시작. " +
    "session을 생략하면 기본 세션. 없는 session id를 주면 그 id로 새 세션을 만든다(name = 세션 이름, 예: 교육관). " +
    "편집기에서 예배를 열거나 바꾸는 것은 발표에 영향을 주지 않는다 — 발표할 예배를 바꾸는 곳은 여기뿐이다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      page_index: { type: "integer", description: "시작할 장(0-base). 생략하면 새 시작은 첫 장, 같은 예배면 지금 위치" },
      session: sessionProp,
      name: { type: "string", description: `새 세션을 만들 때 이름(${NAME_MAX}자까지). 이미 있는 세션의 이름은 바꾸지 않는다(present_session_rename)` },
      nonce: nonceProp,
    },
    required: ["service_id"],
  },
  handler: ({ service_id, page_index, session, name, nonce }, ctx) => {
    const id = sessionArg(session);
    let st = loadActive(ctx, id);   // 오래 쉰 세션은 끝내고 새로(지난주 위치에서 이어 가지 않게)
    const created = !st;
    if (!st) st = createSession(ctx, id, name);
    // 같은 탭의 더 새 명령 뒤에 늦게 온 예전 시작은 버린다(넘기기와 같은 규칙). 거꾸로 시작이 nonce를 남기므로
    // 시작 전에 보낸 같은 탭의 present_goto가 늦게 와도 예전 예배로 되돌리지 못한다.
    if (!created && seenBefore(st, ctx, nonce)) return { ok: true, ...publicState(st), live: presentersOf(ctx, id) > 0, duplicate: true };
    const same = !created && st.service_id === service_id && !!st.session_id;
    if (!same) startRun(st, service_id, ctx);
    touch(st, ctx);
    noteCmd(st, ctx, nonce);
    if (page_index != null) { st.index = page_index; st.blackout = false; }
    else if (same) {
      // 같은 예배 · 위치 지정 없음 → 화면은 그대로(알림도 없다). 누가 이어받았는지만 남긴다.
      storeOf(ctx).save(st);
      return { ok: true, ...publicState(st), live: presentersOf(ctx, id) > 0 };
    }
    return emit(ctx, st, same ? "goto" : "start", nonce);
  },
});

register({
  name: "present_goto",
  title: "발표 장 이동",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면을 특정 슬라이드로 이동한다. page_index는 서비스 전체 슬라이드의 0-base 순번. " +
    "blackout을 주면 그 상태로 맞추고(생략 시 해제), 발표 화면이 서버 재시작 뒤 자기 위치를 되돌려줄 때 쓴다. " +
    "service_id가 그 세션에서 발표 중인 예배와 다르면 그 예배로 새로 시작한다(편집기는 먼저 확인을 받는다). " +
    "session을 생략하면 기본 세션. 없는(끝난) 세션이면 NOT_FOUND — 발표 화면이 자기 세션을 되살릴 때만 restore: true(+ name).",
  input_schema: {
    type: "object",
    properties: {
      page_index: { type: "integer", description: "전체 슬라이드 기준 0-base 인덱스" },
      service_id: { type: "string", description: "발표할 서비스(생략 시 현재 유지)" },
      blackout: { type: "boolean", description: "블랙아웃 상태(생략 시 해제)" },
      session: sessionProp,
      restore: { type: "boolean", description: "세션이 없으면 이 id로 되살린다(발표 화면이 서버 재시작·저절로 끝남 뒤 자기 위치를 돌려줄 때)" },
      name: { type: "string", description: "restore로 되살릴 때의 세션 이름" },
      nonce: nonceProp,
    },
    required: ["page_index"],
  },
  handler: ({ page_index, service_id, blackout, session, restore, name, nonce }, ctx) => {
    const id = sessionArg(session);
    let st = loadActive(ctx, id);
    if (!st) {
      if (!restore) throw fail("NOT_FOUND", `그 발표 세션은 끝났습니다: ${id} — ▶ 발표에서 세션을 다시 고르세요`);
      st = createSession(ctx, id, name);
    }
    if (seenBefore(st, ctx, nonce)) return { ok: true, ...publicState(st), live: presentersOf(ctx, id) > 0, duplicate: true };
    if (service_id && (service_id !== st.service_id || !st.session_id)) startRun(st, service_id, ctx);
    st.index = page_index;
    st.blackout = blackout === true;
    touch(st, ctx);
    noteCmd(st, ctx, nonce);
    return emit(ctx, st, "goto", nonce);
  },
});

register({
  name: "present_set_service",
  title: "발표할 예배 바꾸기(예전 이름)",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "present_start의 예전 이름(스크립트 호환용) — 기본 세션(또는 session)에서 발표를 시작한다. 같은 예배면 위치를 유지하고, " +
    "다르면 그 예배의 첫 장부터. 편집기는 더 이상 예배를 열 때 이 도구를 부르지 않는다.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" }, session: sessionProp },
    required: ["service_id"],
  },
  handler: ({ service_id, session }, ctx) => {
    const id = sessionArg(session);
    let st = loadSession(ctx, id);
    if (!st) throw fail("NOT_FOUND", `그 발표 세션은 없습니다: ${id}`);
    if (service_id === st.service_id && st.session_id) return { ok: true, ...publicState(st) };
    startRun(st, service_id, ctx);
    touch(st, ctx);
    return emit(ctx, st, "start");
  },
});

register({
  name: "present_blackout",
  title: "발표 화면 끄기·켜기",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면을 검은 화면으로 전환/해제한다. session을 생략하면 기본 세션.",
  input_schema: {
    type: "object",
    properties: { on: { type: "boolean", default: true }, session: sessionProp, nonce: nonceProp },
    required: ["on"],
  },
  handler: ({ on, session, nonce }, ctx) => {
    const id = sessionArg(session);
    const st = loadActive(ctx, id);
    if (!st) throw fail("NOT_FOUND", `그 발표 세션은 끝났습니다: ${id}`);
    if (seenBefore(st, ctx, nonce)) return { ok: true, ...publicState(st), live: presentersOf(ctx, id) > 0, duplicate: true };
    st.blackout = !!on;
    touch(st, ctx);
    noteCmd(st, ctx, nonce);
    return emit(ctx, st, "blackout", nonce);
  },
});

register({
  name: "present_reload",
  title: "발표 화면 새로 고침",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면에 콘텐츠 새로고침을 지시한다(편집 후 반영). 발표할 예배는 바꾸지 않는다. " +
    "session을 주면 그 세션만, service_id를 주면 그 예배를 띄운 세션 모두, 둘 다 없으면 기본 세션.",
  input_schema: {
    type: "object",
    properties: { session: sessionProp, service_id: { type: "string", description: "이 예배를 발표 중인 세션 모두" } },
  },
  handler: ({ session, service_id } = {}, ctx) => {
    if (service_id && !session) {
      const hit = listSessions(ctx).filter((s) => s.service_id === service_id);
      for (const st of hit) emit(ctx, st, "reload");
      return { ok: true, sessions: hit.map((s) => s.session) };
    }
    const id = sessionArg(session);
    const st = loadSession(ctx, id);
    if (!st) throw fail("NOT_FOUND", `그 발표 세션은 끝났습니다: ${id}`);
    return emit(ctx, st, "reload");
  },
});

register({
  name: "present_session_rename",
  title: "발표 세션 이름 바꾸기",
  access: "change",
  live: true,     // 발표 상태만 바꾼다(예배 내용 아님) — "changed" 없음
  remote: false,  // 발표 조작은 MCP에 내놓지 않는다(오너 규칙)
  description: `발표 세션의 이름을 바꾼다(예: 기본 → 본당). ${NAME_MAX}자까지. 발표 화면의 창 제목·안내에 보인다(화면 출력에는 나오지 않는다).`,
  input_schema: {
    type: "object",
    properties: { session: sessionProp, name: { type: "string" } },
    required: ["name"],
  },
  handler: ({ session, name }, ctx) => {
    const id = sessionArg(session);
    const st = loadSession(ctx, id);
    if (!st) throw fail("NOT_FOUND", `그 발표 세션은 없습니다: ${id}`);
    const n = cleanSessionName(name);
    if (!n) throw fail("INVALID_INPUT", "세션 이름을 적으세요");
    st.name = n;
    return emit(ctx, st, "rename");
  },
});

register({
  name: "present_session_end",
  title: "발표 세션 끝내기",
  access: "change",
  live: true,     // 발표 상태만 바꾼다 — "changed" 없음
  remote: false,  // 발표 조작은 MCP에 내놓지 않는다(오너 규칙)
  description: "발표 세션을 끝낸다. 그 세션에 붙은 발표 화면은 지금 화면을 그대로 두고 혼자 넘긴다(리모컨·편집기는 더 이상 닿지 않는다). " +
    "기본 세션은 지우지 않고 비운다(이름은 남는다). 발표 화면이 붙어 있지 않은 세션은 12시간 넘게 조작이 없으면 저절로 끝난다.",
  input_schema: { type: "object", properties: { session: sessionProp } },
  handler: ({ session } = {}, ctx) => {
    const id = sessionArg(session);
    const st = loadSession(ctx, id);
    if (!st) return { ok: true, session: id, ended: true, already: true };
    endSession(ctx, st, "manual");
    return { ok: true, session: id, ended: true };
  },
});

// ---- 발표 중 재생 조작(재생 구간 2단계 · 2026-12-20) ----
// 편집기(·휴대폰 리모컨)의 실시간 플레이바가 그 세션의 발표 화면 모두에 "여기로 옮겨 · 멈춰 · 틀어"를 보낸다.
// 상태를 남기지 않는다(행 쓰기 0 — 세션 행 읽기 1). 발표 화면이 자기 <video>·<audio>에 바로 적용하고 위치를 알려 온다
// (그 알림은 도구가 아니라 소켓 메시지 "media-state" — 런타임이 메모리로만 전한다: church.js · adapters/ws.js).
// key = 발표 화면이 알려 준 대상("v:<장 id>:<n>" 영상 요소 · "bg:<주소>" 소리 켠 배경 영상 · "t:<트랙 id>" 사운드 트랙). 없으면 지금 재생 중인 첫 것.
// t = 옮길 위치(초) — 발표 화면이 그 대상의 재생 구간(play_start·play_end) 안으로 맞춘다.
export const MEDIA_OPS = ["seek", "pause", "play"];
register({
  name: "present_media",
  title: "발표 중 영상·음원 위치 옮기기·멈춤·재생",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 발표 조작은 원격 MCP에 내놓지 않는다(오너 규칙 — present_goto와 같다)
  description: "발표 중인 세션의 발표 화면 모두에서 지금 장의 영상(영상 요소·소리 켠 배경 영상) 또는 재생 중인 사운드 트랙을 " +
    "옮기거나(seek, t = 초) 멈추거나(pause) 다시 튼다(play). 위치는 그 영상·트랙의 재생 구간(play_start~play_end) 안으로 맞춰진다. " +
    "key는 발표 화면이 알린 대상(\"t:<트랙 id>\" · \"v:<장 id>:<번째>\" · \"bg:<주소>\") — 생략하면 지금 재생 중인 첫 대상. " +
    "발표 상태는 바꾸지 않는다(넘기기·블랙아웃 그대로). session을 생략하면 기본 세션.",
  input_schema: {
    type: "object",
    properties: {
      op: { type: "string", enum: MEDIA_OPS },
      t: { type: "number", minimum: 0, description: "seek일 때 옮길 위치(초)" },
      key: { type: "string", description: "대상(발표 화면이 알린 key). 생략하면 지금 재생 중인 첫 대상" },
      session: sessionProp,
      nonce: nonceProp,
    },
    required: ["op"],
  },
  handler: ({ op, t, key, session, nonce }, ctx) => {
    if (!MEDIA_OPS.includes(op)) throw fail("INVALID_INPUT", `op는 ${MEDIA_OPS.join("·")} 중 하나입니다`);
    if (op === "seek" && !(Number.isFinite(t) && t >= 0)) throw fail("INVALID_INPUT", "seek에는 t(0 이상의 초)가 필요합니다");
    if (key != null && (typeof key !== "string" || key.length > 300)) throw fail("INVALID_INPUT", "key가 올바르지 않습니다");
    const id = sessionArg(session);
    const st = loadSession(ctx, id);
    if (!st) throw fail("NOT_FOUND", `그 발표 세션은 끝났습니다: ${id}`);
    const cmd = { session: id, op, ...(op === "seek" ? { t: Math.round(t * 100) / 100 } : {}), key: key ?? null,
      origin: ctx?.origin ?? null, nonce: Number.isInteger(nonce) ? nonce : null };
    ctx.events?.publish("present-media", cmd);
    return { ok: true, ...cmd, presenters: presentersOf(ctx, id) };
  },
});

// 발표 화면 → 편집기 "media-state"(지금 재생 위치) 다듬기 — 런타임(church.js · ws.js)이 전하기 전에 모양을 고정한다.
// 모르는 필드는 버리고 수는 유한한 값만. 잘못되면 null(전하지 않는다).
const TAB_RE = /^[A-Za-z0-9-]{8,64}$/;
const num = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
const short = (v, n) => (typeof v === "string" ? v.slice(0, n) : null);
export function readMediaState(text) {
  if (typeof text !== "string" || text.length > 4000 || !text.includes('"media-state"')) return null;
  let m; try { m = JSON.parse(text); } catch { return null; }
  if (m?.type !== "media-state" || !Array.isArray(m.items) || m.items.length > 8) return null;
  const items = [];
  for (const x of m.items) {
    if (!x || typeof x.key !== "string" || x.key.length > 300) return null;
    items.push({ key: x.key, kind: ["video", "bg", "track"].includes(x.kind) ? x.kind : "video", label: short(x.label, 60),
      t: num(x.t), d: num(x.d), paused: !!x.paused, start: num(x.start), end: num(x.end) });
  }
  return { type: "media-state", tab: TAB_RE.test(m.tab || "") ? m.tab : null, seq: Number.isInteger(m.seq) ? m.seq : 0,
    service_id: short(m.service_id, 64), index: Number.isInteger(m.index) ? m.index : null, items };
}

// 발표 화면 하나가 보내는 media-state의 상한(초당) — 발표 화면은 재생 중 1초에 한 번(멈춤이면 4.5초) + 바뀔 때(최소 150ms 간격)만 보낸다. 넘치면 버린다.
export const MEDIA_STATE_PER_SEC = 8;
export function mediaStateLimiter() {
  const seen = new WeakMap();   // 소켓 → [창 시작, 개수]
  return (ws, nowMs = Date.now()) => {
    const w = seen.get(ws);
    if (!w || nowMs - w[0] >= 1000) { seen.set(ws, [nowMs, 1]); return true; }
    if (w[1] >= MEDIA_STATE_PER_SEC) return false;
    w[1]++;
    return true;
  };
}
