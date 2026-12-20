// 발표 화면. WebSocket으로 편집/도구의 present_* 명령을 따라가고, 로컬 키보드로도
// 조작한다. 렌더링은 편집과 동일한 layer-renderer 사용.
// 슬라이드 전환은 service.transition(none|fade|slide)을 따른다.
//
// ★ 키보드는 **로컬 우선**: 키를 누르면 화면을 먼저 넘기고, 그다음 서버에 알린다(present_goto).
//   서버가 느리거나 꺼져 있어도(예배 중 와이파이 끊김·서버 종료) 넘기기는 멈추지 않는다.
//   서버가 되돌려 보내는 에코는 seq(상태 순서 번호)·origin(보낸 탭)으로 걸러 **두 번 움직이지 않는다**.
//   휴대폰 리모컨(같은 와이파이의 편집기)은 예전처럼 서버를 거쳐 이 화면을 움직인다.
//
// ★ 발표 세션(v4.39): 이 창은 주소의 ?s=<세션>을 따른다(없으면 기본 세션 — 예전 주소·방송실 PC 즐겨찾기 그대로).
//   다른 세션의 넘기기·블랙아웃은 이 창에 오지 않는다(서버가 세션마다 나눠 보낸다). 세션 이름은 **창 제목과 안내 줄에만**
//   보인다(운영자가 보는 곳) — 화면 출력(슬라이드)에는 나오지 않는다.
//   누가 세션을 끝내면 이 창은 지금 화면을 그대로 두고 혼자 넘긴다(리모컨·편집기 "발표중"이 더는 닿지 않는다).
import { callTool, loadServiceTheme, wsUrl, CLIENT_ID } from "/shared/api.js";
import { renderSlideWithLayers, bgKey, isLiveBackground, waitVideoReady } from "/shared/layer-renderer.js";
import { mergeChange, planSync, applyPartial } from "/shared/live-sync.js";
import { applyPlayRange, hasPlayRange, seekToRangeStart } from "/shared/media-range.js";

const deck = document.getElementById("deck");
const black = document.getElementById("black");
const hint = document.getElementById("hint");
const notice = document.getElementById("notice");

// ---- 발표 세션 ----
const DEFAULT_SESSION = "main";
const SID_RE = /^[A-Za-z0-9_-]{4,40}$/;
const qs = new URLSearchParams(location.search);
const SESSION = SID_RE.test(qs.get("s") || "") ? qs.get("s") : DEFAULT_SESSION;
const session = { name: null, ended: false, missing: false };
const KEYS_HINT = "← → 이동 · 숫자+Enter 로 해당 슬라이드로 · B 블랙아웃 · F 전체화면";
// 세션 이름은 창 제목(작업 표시줄·탭)과 안내 줄(처음 몇 초·마우스를 움직일 때)에만 — 슬라이드 위에는 그리지 않는다.
function showSessionName() {
  const name = session.name || (SESSION === DEFAULT_SESSION ? "기본" : "세션");
  const tag = session.ended ? " (끝난 세션 — 이 창만 넘김)" : "";
  document.title = `Lyra — 발표 · ${name}${tag}`;
  hint.textContent = `${name}${tag} · ${KEYS_HINT}`;
}
// 발표할 것이 없을 때만 화면 가운데 안내(세션이 없을 때) — 발표 중에는 절대 띄우지 않는다.
function showNotice(text) {
  if (!notice) return;
  notice.textContent = text || "";
  notice.hidden = !text || !!state.service;
}

const state = {
  service: null, theme: null, index: 0, blackout: false, stage: null,
  bgLayer: null, bgKey: null,   // 슬라이드를 넘겨도 살려두는 배경(영상·GIF) 레이어
};

// ---- 화면 바탕(레터박스) · 시작할 때의 바탕 (2026-12-08 크로마키) ----
// 원칙: 출력에는 지금 장(전환 중이면 두 장)에 없는 색이 나오지 않는다. 검정은 블랙아웃(B)뿐.
//  · 화면 바탕(--backdrop) = 지금 장의 바탕색 → 출력이 16:9가 아니면 생기는 위아래·옆 여백이 그 색이다.
//    단색 = 그 색 · 그라데이션 = 가운데 색(두 끝의 평균 — 직선 그라데이션의 한가운데 그대로) ·
//    **그림·영상 = 예배의 바탕색**(예배 테마/예배별 바탕의 단색 또는 그라데이션 가운데 — 그것도 그림·영상이면 검정).
//    그림 가장자리 색을 뽑아 쓰는 것보다 예측할 수 있고(운영자가 테마에서 정한다) 넘길 때마다 계산할 것이 없다.
//  · 넘길 때 여백은 장과 같은 시간·곡선으로 바뀐다(fade·slide = DUR, none = 바로) — 장의 섞임과 같은 비율로 섞인다(둘 다 sRGB).
//  · 넘길 때마다 이 세션의 마지막 바탕을 이 브라우저에 적어 둔다 → 다시 열기·새로 고침 때 backdrop.js가 첫 그림부터 그 색을 깔고,
//    아래 placeholder가 그 장의 배경(단색·그라데이션·그림)만 먼저 그린다. 첫 장이 그려지면 그 위에 얹힌다(깜박임 없음).
const screenEl = document.getElementById("screen");
const BACKDROP_KEY = `lyra.presenter.backdrop.${SESSION}`;
let colorCtx;
// CSS 색 → [r,g,b] (못 읽거나 완전 투명이면 null). 캔버스 fillStyle이 이름·hsl 등도 #rrggbb/rgba로 바꿔 준다.
function rgbOf(c) {
  if (typeof c !== "string" || !c.trim() || c.trim() === "transparent") return null;
  try { colorCtx ??= document.createElement("canvas").getContext("2d"); } catch { return null; }
  if (!colorCtx) return null;
  colorCtx.fillStyle = "#010203"; colorCtx.fillStyle = c;
  const v = String(colorCtx.fillStyle);
  if (v === "#010203" && !/^#010203$/i.test(c.trim())) return null;   // 읽지 못한 색 — 그대로 남는다
  let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
  if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (!m || (m[4] != null && Number(m[4]) === 0)) return null;
  return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
}
const hex = (rgb) => "#" + rgb.map((n) => n.toString(16).padStart(2, "0")).join("");
function flatColor(bg) {
  if (!bg) return null;
  if (bg.type === "color") { const c = rgbOf(bg.value); return c && hex(c); }
  if (bg.type === "gradient") {
    const a = rgbOf(bg.from), b = rgbOf(bg.to);
    return a && b ? hex(a.map((v, i) => Math.round((v + b[i]) / 2))) : hex(a || b || [0, 0, 0]);
  }
  return null;   // 그림·영상 — 아래 backdropFor가 예배 바탕색으로
}
// 이 장일 때 화면 바탕(여백)의 색.
function backdropFor(slide) {
  const own = flatColor(slide?.background ?? state.theme?.background ?? null);
  return own || flatColor(state.theme?.background) || "#000000";
}
let backdropNow = null;
function setBackdrop(slide, ms = 0) {
  const color = backdropFor(slide);
  // 같은 색이어도 transition은 맞춰 둔다(진행 중이던 바뀜이 새 시간으로 이어지게) — 값이 같으면 브라우저는 아무것도 안 한다.
  screenEl.style.transition = ms > 0 ? `background-color ${ms}ms ease` : "none";
  if (color !== backdropNow) { document.documentElement.style.setProperty("--backdrop", color); backdropNow = color; }
  // 다음에 열 때 첫 그림부터 쓸 기록(예배 id · 바탕색 · 미리 그릴 수 있는 배경). 영상은 미리 그리지 않는다(색만).
  const bg = slide?.background ?? state.theme?.background ?? null;
  const keep = bg && ["color", "gradient", "image"].includes(bg.type) && !isLiveBackground(bg) ? bg : null;
  try { localStorage.setItem(BACKDROP_KEY, JSON.stringify({ svc: state.service?.id || null, color, bg: keep })); } catch { /* 저장소 없음 — 다음엔 검정에서 시작 */ }
}

// 출력 화면인가(크로마키·방송 출력) — 전체 화면(F) · 브라우저 전체 화면(F11) · 창이 모니터와 같은 크기(키오스크).
// 그러면 html.out-full → 안내 줄·안내문·소리 켜기 단추를 그리지 않는다(presenter.css). 창으로 띄운 발표 화면에는 그대로.
const fsQuery = window.matchMedia?.("(display-mode: fullscreen)");
function isOutputFull() {
  if (document.fullscreenElement || document.webkitFullscreenElement) return true;
  if (fsQuery?.matches) return true;
  return Math.abs(innerWidth - screen.width) <= 1 && Math.abs(innerHeight - screen.height) <= 1;
}
function syncOutputFull() { document.documentElement.classList.toggle("out-full", isOutputFull()); }
for (const ev of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(ev, syncOutputFull);
window.addEventListener("resize", syncOutputFull);
fsQuery?.addEventListener?.("change", syncOutputFull);
syncOutputFull();

const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
function flatSlides() { return state.service?.slides || []; }

async function loadService(serviceId) {
  let id = serviceId;
  if (!id) { const services = await callTool("list_services"); id = services[0]?.id; }
  if (!id) return;
  // 마지막으로 발표하던 예배가 지워졌을 수도 있다 → 최신 예배로 대체(빈 화면 방지).
  let svc = await callTool("get_service", { service_id: id }).catch(() => null);
  if (!svc) {
    const services = await callTool("list_services").catch(() => []);
    if (!services[0]?.id) return;
    svc = await callTool("get_service", { service_id: services[0].id });
  }
  state.service = svc;
  state.theme = await loadServiceTheme(state.service);
  warmUp(svc);
}

// ---- 미리 받아 두기 ----
// 넘기기가 로컬 우선이 되면서 서버가 잠깐 꺼져도(예배 중) 화면은 계속 넘어간다. 그때 **아직 안 본
// 슬라이드의 이미지**가 비지 않도록, 예배를 불러오면 이미지를 미리 받아 둔다. /uploads는 이름이
// 바뀌지 않는 파일이라 서버가 오래 캐시하라고 알려 준다 → 브라우저 캐시에서 그대로 나온다.
// 글꼴도 그 예배가 쓰는 것만 미리 불러 둔다. 영상은 받지 않는다(크고, 재생 중인 배경은 이미 받고 있다).
// (오프라인 발표 준비 — OPFS 저장·검증 — 는 3단계에서 따로 한다)
const warmed = new Set();
function warmUp(service) {
  const urls = new Set(), fonts = new Set();
  if (service?.theme_overrides?.font) fonts.add(service.theme_overrides.font);
  for (const s of service?.slides || []) {
    if (s.background?.type === "image" && s.background.url) urls.add(s.background.url);
    for (const e of s.elements || []) {
      if (e.type === "image" && e.url) urls.add(e.url);
      if (e.font) fonts.add(e.font);
    }
  }
  const list = [...urls].filter((u) => !warmed.has(u));
  let i = 0;
  const next = () => {                       // 4개씩 차례로(로컬 서버·와이파이를 한꺼번에 막지 않게)
    const u = list[i++];
    if (!u) return;
    warmed.add(u);
    const img = new Image();
    img.onload = img.onerror = next;
    img.src = u;
  };
  for (let k = 0; k < 4; k++) next();
  for (const f of fonts) document.fonts?.load(`32px '${f}'`, "가A1").catch(() => {});
}

// ---- 여러 슬라이드에 걸친 배경 영상/GIF ----
// 가사 슬라이드 뒤에 루프 영상을 까는 구성에서는, 슬라이드를 넘길 때마다 <video>를 새로
// 만들면 루프가 처음으로 되감기고 검게 깜박인다. 그래서 배경이 같은 동안에는 그 배경
// 레이어를 deck 바닥에 남겨두고 글씨(스테이지)만 갈아끼운다 — 사운드 트랙과 같은 발상.
// (배경이 바뀌는 순간에는 평소대로 스테이지 안에서 그려 전환 효과를 그대로 태운다)
const TRANSPARENT_BG = { type: "color", value: "transparent" };

function liveKey(slide) {
  const bg = slide?.background ?? state.theme?.background ?? null;
  return isLiveBackground(bg) ? bgKey(bg) : null;
}

// 치우는 노드 안의 영상을 놓는다(재생을 멈추고 받던 것을 끊는다). 떼어 낸 <video>도 놓지 않으면 계속 재생·디코드한다
// (리뷰 실측: 300번 넘긴 뒤 떼어 낸 채 재생 중인 영상 3개 — 아이패드의 동시 재생 한도 · 오래된 PC).
function releaseMedia(node) {
  if (!node?.querySelectorAll) return;
  for (const v of node.querySelectorAll("video")) {
    try { v.pause(); v.removeAttribute("src"); v.load(); } catch { /* 무시 */ }
  }
}
function discard(node) { if (!node) return; node.remove(); releaseMedia(node); }

function dropLiveBg() {
  discard(state.bgLayer);
  state.bgLayer = null;
  state.bgKey = null;
}

// 방금 붙인 스테이지의 배경 레이어를 deck 바닥으로 옮긴다. 위치·크기가 같아 화면상 변화는
// 없고(옮기는 것이라 영상은 계속 재생), 이후 슬라이드는 그 위에 글씨만 얹는다.
function hoistLiveBg(stage, key) {
  const bg = stage.querySelector(":scope > .layer-bg");
  if (!bg) return;
  deck.insertBefore(bg, deck.firstChild);
  stage.classList.add("on-live-bg");
  state.bgLayer = bg;
  state.bgKey = key;
}

// 새 배경 영상이 아직 첫 장면을 못 냈을 때(처음 보는 큰 영상 · 느린 와이파이 · 404 · 이 PC가 못 푸는 코덱):
// 그 배경 층을 **바로** 꺼내 새 장 바로 아래에 둔다(바닥이 아니라 — 그 아래엔 이전 장의 배경이 그대로 남는다).
// 영상은 장면이 오기 전까지 투명(.bg-fade)이라 이전 장의 배경이 비치고, 장면이 오면 영상이 스스로 페이드인(260ms)으로 덮는다.
// 끝내 못 내면(오류·응답 없음) 이전 배경이 그대로 남는다 — 검정이 되지 않는다. 다음 장이 같은 영상이면 이 층을 그대로 이어 쓴다
// (꺼내 두었으니 <video>를 새로 만들지 않고 되감기지도 않는다).
function liftLiveBg(stage, key) {
  const bg = stage.querySelector(":scope > .layer-bg");
  if (!bg) return false;
  deck.insertBefore(bg, stage);
  stage.classList.add("on-live-bg");
  state.bgLayer = bg;
  state.bgKey = key;
  // 장면이 오면 그 아래(이전 장들 · 지난 배경)를 치운다 — 오지 않으면 그대로 둔다(다음 장이 치운다).
  liveSettled(bg).then((ok) => { if (ok && bg.isConnected && state.bgLayer === bg) clearUnder(bg); });
  return true;
}

function makeStage(slide, onLiveBg) {
  const el = document.createElement("div");
  el.className = "slide-layers" + (onLiveBg ? " on-live-bg" : "");
  el.dataset.slideId = slide.id ?? "";   // 재생 조작(mediaTargets)이 이 스테이지가 어느 장인지 안다 — 넘기는 사이 옛 장의 영상을 새 장 이름으로 부르지 않게
  // 배경이 이미 바닥에서 재생 중이면 스테이지는 투명하게 그린다(아래 영상이 비쳐 보이도록).
  const s = onLiveBg ? { ...slide, background: TRANSPARENT_BG } : slide;
  renderSlideWithLayers(el, s, state.theme, { live: true });   // 발표: 영상 요소 소리 재생
  // 배경 영상 장: 영상이 장면을 내기 전(또는 끝내 못 내면)에 보이는 스테이지 바탕을 검정 대신 화면 바탕과 같은 색으로.
  const bg = slide.background ?? state.theme?.background ?? null;
  if (!onLiveBg && bg?.type === "video") { el.classList.add("video-base"); el.style.setProperty("--stage-base", backdropFor(slide)); }
  return el;
}

// 새 스테이지를 만들되, 이미지가 디코드될 때까지 기다린다. 교체 전에 디코드해두면
// 화면을 바꿀 때 이미지가 아직 안 그려져 생기는 검정 깜박임이 없다.
async function makeStageDecoded(slide, onLiveBg) {
  const el = makeStage(slide, onLiveBg);
  const imgs = [...el.querySelectorAll("img")].filter((i) => i.getAttribute("src"));
  // 배경 그림은 <img>가 아니라 CSS background-image라 위에서 안 잡힌다 → 같은 주소를 따로 디코드해 둔다.
  // (안 하면 크로스페이드가 그림 없는 검은 바탕에서 시작할 수 있다 — 크로마키에 검정이 샌다)
  const bg = slide.background ?? state.theme?.background ?? null;
  if (!onLiveBg && bg?.type === "image" && bg.url) {
    const im = new Image();
    im.src = bg.url;
    imgs.push(im);
    el._bgImg = im;   // 300ms 안에 못 받았으면 bgSettled가 "아직"으로 본다 → 받을 때까지 스테이지 바탕을 비운다(검정 대신 아래 장·화면 바탕)
  }
  // 최대 300ms만 기다림(느리거나 깨진 이미지에 무한정 매달리지 않게).
  await Promise.race([
    Promise.all(imgs.map((i) => (i.decode ? i.decode().catch(() => {}) : Promise.resolve()))),
    new Promise((r) => setTimeout(r, 300)),
  ]);
  // 배경 영상의 첫 프레임도 기다린다. 이게 없으면 화면을 바꾼 뒤에야 영상이 뜨기 시작해
  // 검은 순간이 스쳐 "깜박"인다. 400ms를 넘기면 그냥 진행하고 페이드인이 마무리한다
  // (예배 중에는 늦게 넘어가는 것이 깜박임보다 나쁘다).
  await waitVideoReady(el, 400);
  return el;
}

// Replace the deck contents (no animation). 새 슬라이드 이미지를 디코드한 뒤 맨 위에 얹고, 그 아래 것은
// 새 장이 다 그려진 뒤에 치운다 → 이전 슬라이드가 그때까지 남아 있어 깜박임이 없다.
// 그리기 순번 — renderNow와 transitionTo가 **같이** 쓴다. 디코드를 기다리는 사이 더 최신 그리기(키 연타 · 다른 전환 ·
// 고친 내용 다시 그리기)가 시작되면 옛것은 그리지 않는다. (예전엔 둘이 따로 세어, 늦게 끝난 renderNow가 더 새 전환 위에 옛 장을 얹을 수 있었다)
let drawSeq = 0;
async function renderNow() {
  const my = ++drawSeq;                          // 진행 중이던 전환은 취소(이게 최신 위치를 그린다)
  const slides = flatSlides();
  state.index = clamp(state.index, 0, Math.max(0, slides.length - 1));
  black.hidden = !state.blackout;
  syncTracks();                                  // 현재 위치에 맞는 사운드 트랙 재생/정지
  const slide = slides[state.index];
  if (!slide) { for (const n of [...deck.children]) discard(n); state.bgLayer = null; state.bgKey = null; state.stage = null; return; }
  // 화면에 아직 아무 장도 없으면(처음 열 때 — 지난번 기록이 없는 브라우저) 이 장을 그리기 전에 바탕색부터 깐다.
  if (!deck.children.length) setBackdrop(slide);
  const key = liveKey(slide);
  const reuse = !!key && key === state.bgKey && !!state.bgLayer?.isConnected;
  const stage = await makeStageDecoded(slide, reuse);
  if (my !== drawSeq) { releaseMedia(stage); return; }   // 그 사이 더 최신 그리기가 시작됨 → 버림(만든 영상도 놓는다)
  if (reuse) {
    // 바닥 배경을 이어 쓴다 → 그 위의 스테이지는 치우고(투명한 새 장이 바닥 영상 위에 바로 보이도록) 얹는다.
    // 바닥 배경이 아직 장면을 못 냈으면 그 아래(이전 배경)는 남긴다.
    clearBetween(state.bgLayer, null);
    deck.appendChild(stage);
    state.stage = stage;
    reportMediaSoon(0);   // 이제 새 장의 영상이 맨 위 — 편집기 플레이바에 곧바로
    setBackdrop(slide);
    prepareSoon();
    return;
  }
  // 새 장을 맨 위에 얹는다. 배경(영상의 첫 장면 · 그림)이 아직이면 아래(이전 장의 배경 · 처음이면 화면 바탕)가 비치게 둔다 —
  // 이전 장의 글씨는 감춘다(두 장의 가사가 겹쳐 보이지 않게). 예전엔 아래를 먼저 치워 새 장의 검은 바탕(#000)이 보였다.
  const pending = !bgSettled(stage);
  deck.appendChild(stage);
  state.stage = stage;
  reportMediaSoon(0);
  setBackdrop(slide);
  if (!pending) { clearBelow(stage, false); if (key) hoistLiveBg(stage, key); prepareSoon(); return; }
  hideTextBelow(stage, 0);
  // 들어 올리기는 영상만(장면이 오면 영상이 스스로 페이드인) — GIF·그림은 아래 bg-pending 길(받을 때까지 이전 배경).
  if (key && bgVideos(stage).length && liftLiveBg(stage, key)) { clearBetween(state.bgLayer, stage); prepareSoon(); return; }
  stage.classList.add("bg-pending");
  const ok = await stageSettled(stage);
  if (!ok || !stage.isConnected || state.stage !== stage) return;   // 그림이 끝내 안 오면 이전 배경을 그대로 둔다(다음 장이 치운다)
  stage.classList.remove("bg-pending");
  clearBelow(stage, false);
  prepareSoon();
}

// ---- 배경 준비 확인 ----
// 스테이지 바탕은 검정(#000 — slide.css)이고 배경 영상은 첫 장면이 오기 전까지 아무것도 그리지 않는다(.bg-fade로 감춘 채),
// 처음 보는 큰 배경 그림도 makeStageDecoded가 300ms만 기다린다. 그 상태로 화면에 내면 검정이 보인다 → 준비됐는지 보고,
// 아니면 준비될 때까지 아래 장(의 배경)을 남겨 둔다 — **시간 제한 없이**: 오류(404 · 못 푸는 코덱)나 끝내 응답이 없으면 계속 남긴다.
const bgVideos = (el) => [...el.querySelectorAll(el.classList?.contains("layer-bg") ? "video" : ":scope > .layer-bg video")];
// 아직 못 받았거나 **받다 실패한**(404 · 깨진 파일 — complete인데 크기 0) 배경 그림 = 아직. 실패를 "다 됐다"로 보면 아래(이전 배경)를 치워
// 스테이지의 검은 바탕이 드러났다(재확인 2026-12-08 — GIF 404). 크기 없는 SVG는 실패로 치지 않는다.
const bgImgBroken = (img) => img.complete && img.naturalWidth === 0 && !/\.svg(\?|#|$)/i.test(img.src);
const bgImgPending = (stage) => !!stage._bgImg && (!stage._bgImg.complete || bgImgBroken(stage._bgImg));
const videoReady = (v) => v.readyState >= 2 && !v.classList.contains("bg-fade");
function bgSettled(stage) {
  return !bgImgPending(stage) && bgVideos(stage).every(videoReady);
}
// 영상이 첫 장면을 냈다(true) · 오류(false). 오지 않으면 끝나지 않는다 — 기다리는 쪽은 아무것도 치우지 않은 채 남는다.
function videoSettled(v) {
  if (videoReady(v)) return Promise.resolve(true);
  return new Promise((r) => {
    if (v.error) return r(false);
    const done = (ok) => () => { v.removeEventListener("loadeddata", onOk); v.removeEventListener("error", onErr); r(ok); };
    const onOk = done(true), onErr = done(false);
    v.addEventListener("loadeddata", onOk, { once: true });
    v.addEventListener("error", onErr, { once: true });
  }).then((ok) => (ok ? sleep(300).then(() => true) : false));   // 영상 자체의 페이드인(.bg-video 260ms)이 끝날 때까지 조금 더
}
function liveSettled(layer) {
  return Promise.all(bgVideos(layer).map(videoSettled)).then((r) => r.every(Boolean));
}
function stageSettled(stage) {
  const img = bgImgPending(stage) ? stage._bgImg : null;
  const imgOk = img ? (bgImgBroken(img) ? Promise.resolve(false) : new Promise((r) => {
    img.addEventListener("load", () => r(true), { once: true });
    img.addEventListener("error", () => r(false), { once: true });
  }).then((ok) => (ok && img.decode ? img.decode().then(() => true, () => true) : ok))) : Promise.resolve(true);
  return Promise.all([imgOk, ...bgVideos(stage).map(videoSettled)]).then((r) => r.every(Boolean));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 바닥 배경 층이 아직 장면을 못 냈는가(그러면 그 아래 이전 배경을 남겨야 한다).
const livePending = () => !!state.bgLayer?.isConnected && !bgVideos(state.bgLayer).every(videoReady);

// `top` 아래에 깔린 것(지난 스테이지 · 지난 바닥 배경)을 치운다. top이 불투명하게 다 덮은 뒤에만 부른다.
// keepLive = 바닥 배경을 이어 쓰는 중(top이 투명 스테이지) → 바닥 배경은 남기고, 그것이 아직 장면을 못 냈으면 그 아래(이전 배경)도 남긴다.
function clearBelow(top, keepLive) {
  if (keepLive && state.bgLayer?.isConnected) {
    clearBetween(state.bgLayer, top);
    if (!livePending()) clearUnder(state.bgLayer);
    return;
  }
  for (const n of [...deck.children]) {
    if (n === top) break;
    if (n === state.bgLayer) dropLiveBg(); else discard(n);
  }
}
// a와 b 사이(둘 다 빼고)의 노드를 치운다. b가 null이면 a 위 전부.
function clearBetween(a, b) {
  let n = a?.nextSibling;
  while (n && n !== b) { const next = n.nextSibling; discard(n); n = next; }
}
// a 아래(먼저 붙은 것) 전부를 치운다.
function clearUnder(a) {
  for (const n of [...deck.children]) { if (n === a) break; discard(n); }
}
// top 아래 장들의 글씨를 감춘다(배경만 남긴다) — 새 장의 배경이 아직이라 아래 장이 비치는 동안 두 장의 가사가 겹쳐 보이지 않게.
function hideTextBelow(top, ms) {
  for (const n of [...deck.children]) {
    if (n === top) break;
    const els = n.querySelector?.(":scope > .layer-elements");
    if (!els) continue;
    // 사라진 뒤에는 visibility도 hidden — 오래 남는 아래 장(새 배경 영상이 끝내 오지 않을 때)의 글씨가 화면 읽기·글자 선택에 잡히지 않게
    els.style.transition = ms ? `opacity ${ms}ms ease, visibility 0s linear ${ms}ms` : "none";
    els.style.opacity = "0";
    els.style.visibility = "hidden";
  }
}

// 지금 화면에 보이는 맨 위 스테이지가 바닥 배경 위의 투명 스테이지인가 — 그럴 때만 새 장도 바닥 배경을 이어 쓸 수 있다.
// (전환 중에 맨 위가 불투명한 다른 장이면, 투명한 새 장은 바닥 영상이 아니라 그 장 위에 얹히게 된다)
function canReuseLive(key) {
  return !!key && key === state.bgKey && !!state.bgLayer?.isConnected && !!state.stage?.classList.contains("on-live-bg");
}

// ---- 전환(service.transition: none | fade | slide) ----
// fade = **진짜 크로스페이드**(2026-12-08): 이전 장은 그대로 다 그려진 채 아래에 남고, 새 장이 통째로(배경+글씨) 0→1로 그 위에 겹친다.
// 어느 순간이든 화면 = 이전 장과 새 장의 섞임뿐이다 → 크로마키에 검정이 새지 않는다.
// 예전엔 새 스테이지를 불투명(1)으로 얹고 그 **안의** 배경·글씨만 0에서 올렸는데, 스테이지 자체의 검은 바탕(#000)이
// 첫 프레임부터 이전 장을 다 가려 "검정으로 꺼졌다가 새 장이 떠오르는" 디졸브가 되었다(오너 보고 2026-12-08).
// 바닥 배경(영상·GIF)을 이어 쓰는 동안은 두 스테이지 모두 투명 → 옛 글씨↓ 새 글씨↑ 교차, 배경 영상은 계속 재생.
// 새 장의 배경이 아직이면(영상 첫 장면 · 큰 그림): 이전 장의 배경은 남기고 글씨만 같이 사라진다 — 배경이 오면 그때 덮는다(위 renderNow와 같은 규칙).
// slide(밀기)인데 새 장의 배경이 아직이면 크로스페이드로 넘긴다(빈 배경이 밀려 들어오면 검정이다).
const DUR = 360;
async function transitionTo(newIndex) {
  const slides = flatSlides();
  const idx = clamp(newIndex, 0, Math.max(0, slides.length - 1));
  let transition = state.service?.transition || "none";
  const dir = idx >= state.index ? 1 : -1;
  const slide = slides[idx];
  state.index = idx;
  black.hidden = !state.blackout;
  syncTracks();                                     // 구간이 바뀌면 트랙 시작/정지
  if (!slide) { renderNow(); return; }
  if (transition === "none" || !state.stage?.isConnected) { renderNow(); return; }

  // 배경이 이전 슬라이드와 같은 영상/GIF면 그 배경은 건드리지 않는다 → 글씨만 바뀐다.
  const my = ++drawSeq;
  const key = liveKey(slide);
  const reuse = canReuseLive(key);
  const incoming = await makeStageDecoded(slide, reuse);   // 이미지 디코드·영상 첫 장면 후 애니메이션 시작(깜박임 방지)
  if (my !== drawSeq) { releaseMedia(incoming); return; }   // 그 사이 더 최신 이동/렌더가 시작됨 → 그쪽이 그린다
  // 디코드하는 동안 바닥 배경이 바뀌었으면(드묾) 투명 스테이지가 어긋난다 → 그냥 새로 그린다.
  if (reuse !== canReuseLive(key)) { releaseMedia(incoming); renderNow(); return; }
  const outgoing = state.stage;                     // 기다린 뒤에 잡는다 — 연타 중이면 직전 전환의 결과가 나간다
  state.stage = incoming;
  reportMediaSoon(0);
  const pending = !reuse && !bgSettled(incoming);
  if (pending) transition = "fade";
  let lifted = false;
  const ease = `opacity ${DUR}ms ease`;

  if (transition === "fade") {
    incoming.style.transition = "none";
    incoming.style.opacity = "0";
    deck.appendChild(incoming);                     // incoming = 위(나중 DOM). 아래 장은 끝날 때까지 그대로(불투명)
    if (pending) {
      // 새 배경이 아직 — 영상이면 그 층을 바로 새 장 아래로 꺼내고(장면이 오면 스스로 페이드인), 그림이면 스테이지 바탕을 비운다.
      // 둘 다 아래 장의 배경이 비치고, 아래 장들의 글씨는 새 글씨가 떠오르는 동안 같이 사라진다.
      lifted = !!key && bgVideos(incoming).length > 0 && liftLiveBg(incoming, key);   // GIF는 bg-pending 길
      if (!lifted) incoming.classList.add("bg-pending");
      hideTextBelow(incoming, DUR);
    }
    void incoming.offsetWidth;                      // reflow — 0에서 시작하게
    incoming.style.transition = ease;
    incoming.style.opacity = "1";
    setBackdrop(slide, DUR);                        // 여백도 같은 시간·곡선으로 새 장의 바탕색으로
    // 바닥 배경을 이어 쓰면 이전 장도 투명 스테이지(글씨만) → 옛 글씨는 같이 사라져야 한다.
    // (지금 값에서 시작하므로 연타로 반쯤 떠오르던 장도 자연스럽게 내려간다)
    if (reuse) { outgoing.style.transition = ease; outgoing.style.opacity = "0"; }
  } else { // slide: 나란히 밀기(둘 다 불투명이고 새 배경이 준비됐을 때만 — 위에서 걸렀다)
    incoming.style.transition = "none";
    deck.appendChild(incoming);   // incoming = 위(나중 DOM)
    incoming.style.transform = `translateX(${dir > 0 ? 100 : -100}%)`;
    void incoming.offsetWidth; // reflow
    const slideEase = `transform ${DUR}ms ease`;
    incoming.style.transition = slideEase;
    outgoing.style.transition = slideEase;
    incoming.style.transform = "translateX(0)";
    outgoing.style.transform = `translateX(${dir > 0 ? -100 : 100}%)`;
    setBackdrop(slide, DUR);
    // 배경 영상 구간을 벗어나는 중이면 옛 배경도 같이 밀어낸다(혼자 서 있지 않도록).
    // 이어 쓰는 중이면 배경은 그대로 두고 글씨만 밀린다.
    if (!reuse && state.bgLayer) {
      state.bgLayer.style.transition = slideEase;
      state.bgLayer.style.transform = `translateX(${dir > 0 ? -100 : 100}%)`;
    }
  }

  // 정리는 전환이 **실제로 끝난 뒤**에(브라우저가 바쁘거나 창이 가려져 늦게 끝나도 아래 장을 먼저 치우지 않게).
  // 연타로 이 장이 다음 전환의 "나가는 장"이 되어 전환이 바뀌면(취소) 정리는 그 다음 전환이 한다.
  const anim = incoming.getAnimations?.().find((a) => a.transitionProperty === (transition === "fade" ? "opacity" : "transform"));
  const ended = anim
    ? await Promise.race([anim.finished.then(() => true, () => false), sleep(DUR + 5000).then(() => true)])
    : await sleep(DUR + 40).then(() => true);
  if (!ended || !incoming.isConnected) return;     // 다음 전환이 이어받았거나 renderNow가 화면을 갈았다
  incoming.style.transition = incoming.style.transform = incoming.style.opacity = "";
  if (lifted) {
    // 꺼낸 배경 층 위·새 장 아래에 낀 것(연타로 쌓인 글씨 장)만 치운다. 층 아래(이전 배경)는 장면이 오면 liftLiveBg가 치운다.
    if (state.bgLayer?.nextSibling !== incoming && state.bgLayer?.isConnected) clearBetween(state.bgLayer, incoming);
    if (state.stage === incoming) prepareSoon();
    return;
  }
  if (pending) {
    const ok = await stageSettled(incoming);
    if (!ok || !incoming.isConnected || state.stage !== incoming) return;   // 그림이 끝내 안 오면 이전 배경을 그대로 둔다
    incoming.classList.remove("bg-pending");
  }
  // 새 장이 다 덮었다 → 아래(이전 장·연타로 쌓인 장·벗어난 바닥 배경)를 치운다.
  clearBelow(incoming, reuse);
  if (state.stage !== incoming) return;             // 그 사이 다른 전환이 시작됨 → 배경은 그쪽이 관리
  if (!reuse && key) hoistLiveBg(incoming, key);    // 새 배경이 영상/GIF면 다음 슬라이드를 위해 살려둔다
  prepareSoon();
}

// ---- 이웃 장 미리 준비(2026-12-07) ----
// 넘길 때마다 새 장의 그림을 디코드하느라 20~30ms가 들고(makeStageDecoded), 새 배경 영상의 첫 장은 R2에서 첫 조각을 받느라
// 400ms 한도까지 기다렸다(waitVideoReady). 그래서 그린 뒤에 **다음·이전 보이는 장**의 그림을 미리 디코드해 두고,
// 다음 장의 배경 영상이 지금과 다르면 숨긴 무음 <video preload=auto>로 미리 받아 둔다. 이웃 둘만 — 오래된 PC의 메모리를 생각해서.
// (이웃이 바뀌면 지난 것은 놓는다. 디코드한 Image는 Map에서 빠지면 브라우저가 정리한다.)
const keepDecoded = new Map();   // url → Image(디코드 해 둔 것)
const keepVideo = new Map();     // url → 숨긴 <video>(다음 장 배경 영상 미리 받기)
function neighbourSlides(idx) {
  const out = [], sl = flatSlides();
  for (const d of [1, -1]) {
    let j = idx + d;
    while (j >= 0 && j < sl.length && sl[j]?.hidden) j += d;   // 숨긴 장은 발표에서 건너뛴다
    if (sl[j]) out.push({ slide: sl[j], next: d === 1 });
  }
  return out;
}
let prepareTimer = null;
function prepareSoon() {
  clearTimeout(prepareTimer);
  prepareTimer = setTimeout(() => prepareAround(state.index), 30);   // 방금 그린 장이 먼저 화면에 나가게 한 박자 뒤에
}
let prebufferGen = 0;
function prepareAround(idx) {
  // 부를 때마다 세대를 올린다 — 기다리던 예전 미리 받기는 받을 영상이 없는 이번 판단 뒤에도 그만둬야 한다
  // (예전엔 받을 영상이 있을 때만 올려서, 이웃이 아닌 영상을 늦게 받기 시작할 수 있었다).
  const gen = ++prebufferGen;
  const imgs = new Set(), vids = new Set();
  for (const { slide, next } of neighbourSlides(idx)) {
    const bg = slide.background ?? state.theme?.background ?? null;
    if (bg?.type === "image" && bg.url) imgs.add(bg.url);
    if (next && bg?.type === "video" && bg.url && liveKey(slide) !== state.bgKey) vids.add(bg.url);
    for (const e of slide.elements || []) if (e.type === "image" && e.url) imgs.add(e.url);
  }
  for (const u of imgs) {
    if (keepDecoded.has(u)) continue;
    const im = new Image();
    im.decoding = "async";
    im.src = u;
    im.decode?.().catch(() => {});
    keepDecoded.set(u, im);
  }
  for (const u of [...keepDecoded.keys()]) if (!imgs.has(u)) keepDecoded.delete(u);
  // 이웃이 바뀌어 안 쓸 영상은 바로 놓는다. 새로 받는 것은 지금 장의 배경 영상이 충분히 받아진 뒤에(아래).
  for (const [u, v] of [...keepVideo]) if (!vids.has(u)) { v.removeAttribute("src"); v.load?.(); v.remove(); keepVideo.delete(u); }
  if (navigator.connection?.saveData) return;   // 데이터 절약 모드 — 영상은 미리 받지 않는다
  const todo = [...vids].filter((u) => !keepVideo.has(u));
  if (todo.length) afterCurrentVideoSettles(gen, () => prebufferVideos(todo));
}
// 다음 장 배경 영상을 미리 받는 것이 **지금 재생 중인 배경 영상**의 첫 버퍼링과 다투지 않게 — 그 영상이 끊김 없이 재생할 만큼
// 받아졌다(canplaythrough · readyState 4)고 알려 주거나 PREBUFFER_WAIT_MS가 지난 뒤에 시작한다(교회 와이파이·오래된 PC·수백 MB 루프).
// 그 사이 장을 또 넘겼으면 그만둔다(새 이웃으로 다시 판단).
const PREBUFFER_WAIT_MS = 3000;
function afterCurrentVideoSettles(gen, fn) {
  const go = () => { if (gen === prebufferGen) fn(); };
  // 지금 장의 배경 영상 — 바닥 배경 층(이어 쓰는 영상) 것, 없으면 맨 위(나중 DOM) 스테이지 쪽. DOM 첫 번째는 치우기 전의 이전 장일 수 있다.
  const live = state.bgLayer?.isConnected ? bgVideos(state.bgLayer)[0] : null;
  const cur = live || [...document.querySelectorAll("#deck video")].filter((v) => !v.dataset.prebuffer).pop();
  if (!cur || cur.readyState >= 4) return go();
  const t = setTimeout(go, PREBUFFER_WAIT_MS);
  cur.addEventListener("canplaythrough", () => { clearTimeout(t); go(); }, { once: true });
}
function prebufferVideos(urls) {
  for (const u of urls) {
    if (keepVideo.has(u)) continue;
    const v = document.createElement("video");
    v.preload = "auto"; v.muted = true; v.playsInline = true;
    v.setAttribute("aria-hidden", "true");
    v.dataset.prebuffer = "1";
    // display:none이면 받지 않는 브라우저가 있다 — 1px·투명으로 둔다(nosleep 영상과 같은 방법).
    v.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
    v.src = u;
    document.body.appendChild(v);
    keepVideo.set(u, v);
  }
}

// ---- 사운드 트랙 (여러 슬라이드 구간에 걸쳐 재생) ----
// 트랙은 예배(Service)에 속하고 시작~끝 슬라이드 구간을 가진다. <audio> 요소를 슬라이드
// 렌더와 별개로 살려두기 때문에 슬라이드를 넘겨도 소리가 끊기지 않는다. 구간이 겹치면
// 여러 트랙이 동시에 난다. 편집 화면은 소리를 내지 않는다(발표 전용).
const players = new Map();   // track id → { audio, url }

// 시작 슬라이드가 지워졌거나 지정되지 않았으면 구간 없음(null) → 재생하지 않는다.
// 끝이 없으면(또는 지워졌으면) 예배 끝까지.
function trackWindow(t, slides) {
  const start = slides.findIndex((x) => x.id === t.start_slide_id);
  if (start < 0) return null;
  const e = t.end_slide_id ? slides.findIndex((x) => x.id === t.end_slide_id) : slides.length - 1;
  return { start, end: e < 0 ? slides.length - 1 : e };
}

// 볼륨을 부드럽게 올리고 내린다(딱 끊기면 예배 중에 티가 크다).
// 화면이 가려진 탭에서는 타이머가 크게 늦춰지므로(브라우저 절전) 페이드 없이 즉시 적용해
// "구간을 벗어났는데 계속 재생" 같은 상태가 남지 않게 한다.
function fadeTo(audio, target, ms, done) {
  clearInterval(audio._fade);
  if (ms <= 0 || document.visibilityState === "hidden") { audio.volume = target; done?.(); return; }
  const from = audio.volume;
  const steps = Math.max(1, Math.round(ms / 40));
  let i = 0;
  audio._fade = setInterval(() => {
    i += 1;
    audio.volume = Math.max(0, Math.min(1, from + (target - from) * (i / steps)));
    if (i >= steps) { clearInterval(audio._fade); audio._fade = null; done?.(); }
  }, 40);
}

// 브라우저 자동재생 차단 시 안내 버튼(클릭=사용자 제스처 → 재생 시작)
let soundBtn = null;
function askForSound() {
  if (soundBtn) { soundBtn.hidden = false; return; }
  soundBtn = document.createElement("button");
  soundBtn.id = "sound-unlock";
  soundBtn.className = "sound-unlock";
  soundBtn.textContent = "🔊 소리 켜기";
  soundBtn.onclick = () => { soundBtn.hidden = true; syncTracks(); };
  document.body.appendChild(soundBtn);
}

function syncTracks() {
  const slides = flatSlides();
  const tracks = state.service?.tracks || [];
  const alive = new Set();
  for (const t of tracks) {
    if (!t?.url) continue;
    alive.add(t.id);
    let p = players.get(t.id);
    if (!p || p.url !== t.url) {
      p?.audio.remove();
      p?.audio.pause();
      const audio = new Audio(t.url);
      audio.preload = "auto";
      audio.dataset.trackId = t.id;
      audio.hidden = true;
      document.body.appendChild(audio);   // DOM에 두면 상태 확인·디버깅이 쉽다(화면엔 안 보임)
      p = { audio, url: t.url };
      players.set(t.id, p);
    }
    p.audio.loop = t.loop !== false;
    // 파일 안 재생 구간(play_start · play_end) — 없으면 예전 그대로. 구간 끝(반복 없음)에 닿으면 이 구간 동안은 다시 틀지 않는다.
    const ranged = hasPlayRange(t);
    applyPlayRange(p.audio, t, { loop: t.loop !== false, onFinish: () => { p.finished = true; } });
    const vol = t.volume == null ? 0.8 : Number(t.volume);
    const win = trackWindow(t, slides);
    const active = !!win && state.index >= win.start && state.index <= win.end;
    p.vol = vol;
    if (!active) { p.finished = false; p.userPaused = false; }
    if (active && p.audio.paused && p.userPaused) {
      // 편집기 플레이바에서 멈췄다(present_media) — 이 구간 동안은 저절로 다시 틀지 않는다(▶을 누를 때까지)
    } else if (active && p.audio.paused && ranged && p.finished) {
      // 구간 끝까지 다 틀었다 — 마지막 장까지 조용히(파일 끝처럼)
    } else if (active && p.audio.paused) {
      if (ranged) seekToRangeStart(p.audio);
      // 시작은 기본적으로 "바로 들리게"(0.15초 = 귀에는 즉시, 팝 노이즈만 방지).
      // 잔잔하게 스며들게 하고 싶은 트랙은 fade_in을 크게 주면 된다.
      const fadeIn = Math.max(0, (t.fade_in == null ? 0.15 : Number(t.fade_in))) * 1000;
      p.audio.volume = fadeIn > 0 ? 0 : vol;
      p.audio.play().then(() => fadeTo(p.audio, vol, fadeIn)).catch(askForSound);   // 자동재생 차단 대비
    } else if (active) {
      if (Math.abs(p.audio.volume - vol) > 0.01) fadeTo(p.audio, vol, 200);      // 볼륨 변경 반영
    } else if (!p.audio.paused) {
      fadeTo(p.audio, 0, 400, () => { p.audio.pause(); p.audio.currentTime = 0; seekToRangeStart(p.audio); });
    }
  }
  for (const [id, p] of players) {   // 목록에서 빠진(삭제된) 트랙 정리
    if (alive.has(id)) continue;
    p.audio.pause();
    p.audio.remove();
    players.delete(id);
  }
  reportMediaSoon(0);   // 장이 바뀌었다 — 트랙부터 알린다(새 장의 영상은 스테이지를 바꾼 뒤 renderNow·transitionTo가 다시 알린다)
}

// ---- 발표 중 재생 조작 · 재생 위치 알리기 (재생 구간 2단계 · 2026-12-20) ----
// 편집기(·휴대폰 리모컨)의 실시간 플레이바 → present_media(서버 → 소켓 "media-cmd") 또는 같은 브라우저면 BroadcastChannel "media"로
// 지금 장의 영상·소리 켠 배경 영상·재생 중인 사운드 트랙을 옮기고(seek)·멈추고·튼다. 위치는 그 대상의 재생 구간 안으로 맞춘다.
// 이 창은 지금 재생 위치를 알린다(media-state — 실제로 재생 중일 때만 1초에 한 번, 멈춤·끝남·블랙아웃이면 바뀔 때 + 4.5초에 한 번,
// 대상이 없어지면 빈 목록 한 번. 같은 브라우저엔 BroadcastChannel로도).
// ★ 출력(크로마키)에는 아무것도 그리지 않는다 — 요소를 만들지 않고 이미 있는 <video>·<audio>만 만진다.
let presWs = null;      // connectWs가 채운다
let presBc = null;      // "lyra-present"(아래에서 연다)
// 편집기 탭(origin)마다 적용한 가장 큰 nonce — 같은 명령이 BroadcastChannel과 서버로 두 번 와도, 늦게 온 예전 명령(소켓이 늦어
// 같은 nonce로 HTTP를 다시 보낸 뒤 그 사이 새 명령이 먼저 적용된 경우)도 버린다. nonce는 편집기 페이지에서 늘기만 한다.
const mediaNonce = new Map();
function mediaTargets() {
  const out = [];
  const slides = flatSlides();
  const slide = slides[state.index];
  // 영상은 맨 위 스테이지가 지금 장일 때만 — 넘기는 사이(그림 디코드·영상 첫 장면을 기다리는 0.x초)엔 아직 옛 장의 스테이지다.
  // 그때 옛 영상을 새 장 이름(v:<새 장>)으로 알리거나 seek하면 나가는(페이드 중인) 장의 영상이 출력에서 튄다.
  if (slide && state.stage?.isConnected && state.stage.dataset.slideId === slide.id) {
    [...state.stage.querySelectorAll("video.el-video")].forEach((v, i) =>
      out.push({ key: `v:${slide.id}:${i}`, kind: "video", label: i ? `영상 ${i + 1}` : "영상", el: v }));
    // 바닥 배경 층은 그 층이 이 장의 배경일 때만 — 배경이 다른 장으로 넘기는 페이드 동안 나가는 배경이 남아 있다(다시 보기 2번).
    const bgs = [...state.stage.querySelectorAll("video.bg-video"), ...(state.bgLayer?.isConnected && state.bgKey === liveKey(slide) ? state.bgLayer.querySelectorAll("video.bg-video") : [])];
    const bgv = bgs.find((v) => !v.muted && v.isConnected);   // 소리 켠 배경 영상만(조용히 도는 배경 루프는 조작할 일이 없다)
    if (bgv) out.push({ key: `bg:${bgv.getAttribute("src") || ""}`, kind: "bg", label: "배경 영상", el: bgv });
  }
  for (const t of state.service?.tracks || []) {
    const p = players.get(t.id);
    const win = p && trackWindow(t, slides);
    if (!win || state.index < win.start || state.index > win.end) continue;
    out.push({ key: `t:${t.id}`, kind: "track", label: t.name || "사운드 트랙", el: p.audio, p });
  }
  return out;
}
const fin = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
function mediaItem(x) {
  const v = x.el, g = v._range;
  return { key: x.key, kind: x.kind, label: x.label, t: fin(v.currentTime), d: fin(v.duration), paused: v.paused,
    start: g ? fin(g.start) : 0, end: g?.end != null ? fin(g.end) : null };
}
function onMediaCmd(m) {
  if ((m.session || DEFAULT_SESSION) !== SESSION || session.ended) return;
  if (typeof m.origin === "string" && Number.isInteger(m.nonce)) {
    if (m.nonce <= (mediaNonce.get(m.origin) ?? -1)) return;
    mediaNonce.delete(m.origin); mediaNonce.set(m.origin, m.nonce);
    if (mediaNonce.size > 32) mediaNonce.delete(mediaNonce.keys().next().value);   // 오래 안 쓴 탭부터
  }
  const list = mediaTargets();
  const tg = m.key ? list.find((x) => x.key === m.key) : (list.find((x) => !x.el.paused) || list[0]);
  if (!tg) return;
  const v = tg.el, g = v._range;
  const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
  const lo = g?.start || 0, hi = Math.min(g?.end ?? d, d);
  if (m.op === "seek") {
    const t = Math.max(lo, Math.min(Number(m.t), hi - 0.05));
    if (!Number.isFinite(t)) return;
    try { v.currentTime = t; } catch {}
    // 멈춰 있던 트랙(⏸ · 구간을 다 틀어 조용해진 것)을 옮겨 두기만 했으면 ▶을 누를 때까지 그 자리에 멈춰 둔다 —
    // 안 그러면 다음 장에서 syncTracks가 "멈춘 트랙"으로 보고 구간 처음부터 저절로 튼다(예배 중 예상 못 한 소리).
    if (tg.p) { tg.p.finished = false; if (v.paused) tg.p.userPaused = true; }
  } else if (m.op === "pause") {
    if (tg.p) tg.p.userPaused = true;
    v.pause();
  } else if (m.op === "play") {
    if (tg.p) { tg.p.userPaused = false; tg.p.finished = false; clearInterval(v._fade); v._fade = null; v.volume = tg.p.vol ?? 0.8; }
    if (v.currentTime >= hi - 0.06 || v.ended) { try { v.currentTime = lo; } catch {} }   // 끝에 닿아 멈춘 것 → 구간 처음부터
    v.play?.().catch(() => {});   // 막히면(소리 켠 영상 · 사용자 동작 없음) 멈춘 채로 알린다 — 출력에 안내를 띄우지 않는다
  }
  reportMediaSoon(0);
}
let mediaSeq = 0, mediaTimer = null, mediaLastAt = 0, mediaLastEmpty = true;
const mediaHooked = new WeakSet();
let mediaDue = 0;
function reportMediaSoon(delay = 0) {
  const due = Date.now() + Math.max(delay, 150 - (Date.now() - mediaLastAt));
  if (mediaTimer && mediaDue <= due) return;   // 이미 그보다 일찍 알릴 참
  clearTimeout(mediaTimer);
  mediaDue = due;
  mediaTimer = setTimeout(reportMedia, due - Date.now());
}
function reportMedia() {
  mediaTimer = null;
  if (session.ended || session.missing) return;
  const list = mediaTargets();
  for (const x of list) {
    if (mediaHooked.has(x.el)) continue;
    mediaHooked.add(x.el);
    for (const ev of ["play", "pause", "seeked", "loadedmetadata", "ended"]) x.el.addEventListener(ev, () => reportMediaSoon(0));
  }
  if (!list.length && mediaLastEmpty) return;   // 재생할 것이 없으면 조용히(한 번 "없음"을 알린 뒤)
  mediaLastEmpty = !list.length;
  mediaLastAt = Date.now();
  const msg = { type: "media-state", session: SESSION, tab: CLIENT_ID, seq: ++mediaSeq, service_id: state.service?.id ?? null, index: state.index, items: list.map(mediaItem) };
  try { presBc?.postMessage(msg); } catch {}
  if (presWs?.readyState === 1) { try { presWs.send(JSON.stringify(msg)); } catch {} }
}
// 1초에 한 번은 실제로 재생 중일 때만(편집기가 알림 사이를 이어 그린다). 멈춤·끝남·블랙아웃은 바뀔 때(이벤트) + 4.5초 심장 박동 —
// 방송실 PC 발표 창을 영상 장에 멈춰 둔 채 켜 둬도 소켓 메시지(무료 플랜 DO 요청)가 쌓이지 않게. 편집기는 10초 소식이 없으면 바를 내린다.
const MEDIA_BEAT_MS = 4500;
setInterval(() => {
  const list = mediaTargets();
  if (!list.length) { if (!mediaLastEmpty) reportMediaSoon(0); return; }
  const playing = !state.blackout && list.some((x) => !x.el.paused);
  if (playing || Date.now() - mediaLastAt >= MEDIA_BEAT_MS) reportMediaSoon(0);
}, 1000);

// ---- WebSocket follow ----
// content edits arrive rapidly (element drags commit on mouseup); coalesce them
// 알림에 실린 바뀐 장만 다시 받는다(client/shared/live-sync.js — 편집기와 같은 규칙). 예전엔 알림마다 예배 전체를
// 다시 읽었다(185장 = 행 읽기 185) — 다른 예배를 고쳐도(주보 봇이 다음 주 예배를 만들 때도), 50장을 숨기면 50번.
//   · 다른 예배만 바뀜 → 아무것도 안 한다 · 내용만 바뀐 장 → 그 장만 받는다(지금 장이 아니면 다시 그리지도 않는다 —
//     넘기는 중인 전환을 끊지 않게) · 순서 바뀜·장 추가·모름 → 예전처럼 전체를 다시 읽는다.
let changedTimer = null, pendingChange = null;
function onContentChanged(msg) {
  pendingChange = mergeChange(pendingChange, msg);
  clearTimeout(changedTimer);
  changedTimer = setTimeout(async () => {
    const pending = pendingChange;
    pendingChange = null;
    if (!state.service?.id) return;
    const plan = planSync(pending, state.service.id, flatSlides());
    if (plan.kind === "none") return;
    if (plan.kind === "partial") {
      const svc = state.service;
      const curId = flatSlides()[state.index]?.id;
      const changed = await applyPartial(svc, plan, callTool).catch(() => null);
      if (changed && state.service === svc) {
        warmUp(svc);
        if (plan.removed.length || plan.order || changed.includes(curId)) renderNow();   // 자리가 밀렸으면 지금 자리를 다시 그린다(예전과 같다)
        return;
      }
    }
    await loadService(state.service.id); // re-fetch fresh content
    renderNow();                          // re-render current slide (no index change/anim)
  }, 150);
}

// ---- 서버와 맞추기 (로컬 우선) ----
// seq   = 서버 발표 상태의 순서 번호. 이미 본 것 이하는 버린다(늦게 도착한 에코).
// epoch = 서버가 켜질 때마다 바뀐다. 바뀌면 서버가 재시작된 것 → 서버는 발표 위치를 잊었으므로
//         이 화면의 위치를 되돌려 준다(그래야 휴대폰 리모컨·편집기 "발표중" 표시가 다시 맞는다).
const sync = { epoch: null, seq: 0, inflight: 0, held: null, nonce: 0 };

// 내 명령을 서버에 알린다. 화면은 이미 넘어갔으므로 실패해도(서버 꺼짐) 아무것도 되돌리지 않는다.
function tellServer(tool, args) {
  if (session.ended) return Promise.resolve();   // 끝난 세션 — 이 창만 넘긴다(되살리지 않는다)
  sync.inflight++;
  return callTool(tool, { ...args, session: SESSION, nonce: ++sync.nonce })
    .then((r) => noteSeq(r))
    .catch((e) => {
      // 그 사이 세션이 끝났다(다른 기기에서 끝내기) → 이 창만 넘긴다. 오프라인이면 다시 연결될 때 위치를 되돌려 준다(아래 onPresent).
      if (e?.code === "NOT_FOUND") endedHere();
    })
    .finally(settle);
}
// 내 명령(키 · 같은 브라우저 편집기가 바로 알려 준 명령) 하나가 끝났다. 그동안 남(휴대폰 리모컨 등)의 명령이 왔으면 지금 판단한다:
// 내 명령보다 나중에 처리된 것(seq가 더 큼)만 따른다. 따를 것이 없고 서버가 마지막으로 알려 준 상태가 이 화면과 다르면 서버를 따른다.
function settle(serverSays = null) {
  sync.inflight = Math.max(0, sync.inflight - 1);
  if (sync.inflight) return;
  if (sync.held) {
    const h = sync.held; sync.held = null;
    if (h.epoch === sync.epoch && h.seq > sync.seq) { sync.seq = h.seq; applyPresent(h); return; }
  }
  if (serverSays && disagrees(serverSays)) applyPresent(serverSays);
}
function disagrees(st) {
  if (st.service_id && st.service_id !== state.service?.id) return true;
  if (typeof st.index === "number" && st.index !== state.index) return true;
  return typeof st.blackout === "boolean" && st.blackout !== state.blackout;
}

// ---- 같은 브라우저의 편집기가 넘길 때(2026-12-07) ----
// 편집기(같은 컴퓨터·같은 브라우저 프로필)가 발표 넘기기를 서버에 보내면서 BroadcastChannel "lyra-present"로도 알린다.
// 이 창이 **같은 세션·같은 예배**를 보여 주고 있으면 서버를 기다리지 않고 바로 넘긴다(클라우드 왕복 약 110ms를 건너뛴다).
// 그 명령은 내 키 넘기기처럼 "가는 중"으로 센다: 서버가 돌려보낸 같은 명령(origin·nonce)은 에코 — seq만 맞추고 다시 그리지 않는다.
// 그 사이 온 남의 명령은 잡아 두었다가(sync.held) 더 나중 것만 따른다. 마지막 에코가 이 화면과 다르면(서버가 다르게 처리) 서버를 따른다.
// BC_WAIT_MS 안에 에코가 없으면(편집기의 요청이 실패) 기다리기를 그만두고 서버 상태를 한 번 읽어 맞춘다.
// 다른 세션·다른 예배·끝난 세션이면 무시한다. 다른 브라우저·프로필이거나 BroadcastChannel이 없으면 이 길은 없다 — 예전처럼 서버 소식으로만.
const BC_WAIT_MS = 4000;
const bcPending = new Map();   // "origin:nonce" → 타이머
const echoSeen = [];           // 최근 서버 소식의 "origin:nonce" — 알림보다 에코가 먼저 왔으면(거의 없다) 알림을 무시한다
function onEditorGoto(m) {
  if (m?.type !== "goto" || (m.session || DEFAULT_SESSION) !== SESSION || session.ended || session.missing) return;
  if (!state.service || m.service_id !== state.service.id) return;
  if (!Number.isInteger(m.index) || m.index < 0 || m.index >= flatSlides().length) return;
  if (typeof m.origin !== "string" || !Number.isInteger(m.nonce)) return;
  const key = `${m.origin}:${m.nonce}`;
  if (bcPending.has(key) || echoSeen.includes(key)) return;
  sync.inflight++;
  bcPending.set(key, setTimeout(() => { if (bcPending.delete(key)) { settle(); resyncFromServer(); } }, BC_WAIT_MS));
  if (m.index !== state.index || state.blackout) {
    state.blackout = false;                // present_goto는 블랙아웃을 푼다(서버와 같은 규칙)
    if (m.index !== state.index) transitionTo(m.index); else black.hidden = true;
  }
}
// 서버가 돌려보낸 명령이 편집기가 바로 알려 준 그 명령인가 — 맞으면 처리하고 true.
function bcEcho(msg) {
  if (msg.origin == null || msg.nonce == null) return false;
  const key = `${msg.origin}:${msg.nonce}`;
  if (!bcPending.has(key)) { echoSeen.push(key); if (echoSeen.length > 16) echoSeen.shift(); return false; }
  clearTimeout(bcPending.get(key)); bcPending.delete(key);
  const fresh = typeof msg.seq === "number" && msg.seq > sync.seq && (!msg.epoch || msg.epoch === sync.epoch);
  if (fresh) sync.seq = msg.seq;
  settle(fresh ? msg : null);
  return true;
}
// 편집기가 바로 알려 준 명령을 서버가 거절했다(역할이 낮아짐 · 세션이 끝남 · 잘못된 값) → 에코는 오지 않는다.
// 4초(BC_WAIT_MS)를 기다리지 않고 바로 그만두고 서버 상태로 돌아간다 — 그동안 잡아 둔 남(휴대폰 리모컨)의 명령도 곧바로 따른다.
function onEditorCancel(m) {
  if (typeof m?.origin !== "string" || !Number.isInteger(m.nonce)) return;
  const key = `${m.origin}:${m.nonce}`;
  if (!bcPending.has(key)) return;
  clearTimeout(bcPending.get(key)); bcPending.delete(key);
  settle();
  resyncFromServer();
}
function resyncFromServer() {
  if (sync.inflight || session.ended) return;
  callTool("get_presentation_state", { session: SESSION }).then((st) => {
    if (sync.inflight || !st || typeof st.seq !== "number") return;
    if (st.epoch && st.epoch !== sync.epoch) return;   // 재시작은 WebSocket 쪽 규칙(onPresent)이 맡는다
    if (st.seq <= sync.seq) { if (disagrees(st)) applyPresent(st); return; }
    sync.seq = st.seq;
    applyPresent(st);
  }).catch(() => {});
}
try {
  presBc = new BroadcastChannel("lyra-present");
  presBc.onmessage = (e) => {
    const t = e.data?.type;
    if (t === "goto-cancel") onEditorCancel(e.data);
    else if (t === "media") onMediaCmd(e.data);   // 같은 브라우저 편집기의 재생 조작(서버로도 온다 — 한 번만)
    else if (t === "goto") onEditorGoto(e.data);
  };
} catch { /* BroadcastChannel이 없는 브라우저 — 서버 소식으로만 넘긴다(예전과 같다) */ }
function noteSeq(st) {
  if (!st || typeof st.seq !== "number") return;
  if (st.epoch && st.epoch !== sync.epoch) { sync.epoch = st.epoch; sync.seq = 0; }
  if (st.seq > sync.seq) sync.seq = st.seq;
}

// 이 화면을 먼저 움직이고 서버에 알린다.
function moveLocal(i) {
  if (!flatSlides().length) return;
  if (i !== state.index || state.blackout) {
    state.blackout = false;                // present_goto는 블랙아웃을 푼다(서버와 같은 규칙)
    if (i !== state.index) transitionTo(i); else black.hidden = true;
  }
  tellServer("present_goto", { service_id: state.service?.id, page_index: i });
}

// 서버가 알려 준 발표 상태를 화면에 반영한다(남이 보낸 명령).
async function applyPresent(msg) {
  let reloaded = false;
  if (msg.service_id && msg.service_id !== state.service?.id) { await loadService(msg.service_id); reloaded = true; }
  else if (msg.action === "reload") { await loadService(state.service?.id); reloaded = true; }
  if (typeof msg.blackout === "boolean") state.blackout = msg.blackout;
  const idxChanged = typeof msg.index === "number" && msg.index !== state.index;
  if (idxChanged && !reloaded) transitionTo(msg.index);
  else if (reloaded) { if (typeof msg.index === "number") state.index = msg.index; renderNow(); }
  else black.hidden = !state.blackout;     // 위치는 그대로 — 다시 그리지 않는다(전환 중 깜박임 방지)
}

// 끝난 세션: 화면은 그대로, 키로 혼자 넘긴다. 같은 세션이 다시 시작되면(되살리기) 다시 따라간다.
function endedHere() {
  session.ended = true;
  showSessionName();
  hint.classList.remove("fade");
  setTimeout(() => hint.classList.add("fade"), 6000);
}

// 서버가 이 세션을 모른다(서버 재시작 · 발표 화면 없이 오래 쉬어 닫힘). 이 화면이 원본이면 되살린다(이름·위치 그대로).
function restoreSession() {
  if (!state.service) { session.missing = true; showNotice("이 발표 세션은 끝났습니다 — 편집기에서 ▶ 발표로 세션을 다시 고르세요."); return; }
  callTool("present_goto", { session: SESSION, restore: true, name: session.name || undefined, service_id: state.service.id,
    page_index: state.index, blackout: state.blackout, nonce: ++sync.nonce })
    .then((r) => { session.missing = false; noteSeq(r); })
    .catch(() => {});   // 검토자(방송실 PC 토큰)는 되살릴 수 없다 — 이 화면은 그대로 혼자 넘긴다
}

function onPresent(msg) {
  if ((msg.session || DEFAULT_SESSION) !== SESSION) return;   // 다른 세션 소식(서버가 나눠 보내지만 한 번 더 거른다)
  if (msg.name && msg.name !== session.name) { session.name = msg.name; showSessionName(); }
  if (msg.action === "end") {
    // 기본 세션은 비워지기만 한다(같은 id로 다시 시작될 수 있다) — 둘 다 이 화면은 그대로 둔다.
    if (typeof msg.seq === "number") sync.seq = Math.max(sync.seq, msg.seq);
    endedHere();
    return;
  }
  if (msg.action === "missing") { if (!session.ended) restoreSession(); return; }
  if (msg.action === "rename") { if (typeof msg.seq === "number" && msg.seq > sync.seq) sync.seq = msg.seq; return; }
  if (session.ended || session.missing) {
    // 끝났던 세션이 다시 살아났다(다른 발표 창이 되살렸거나 같은 세션을 다시 시작) → 다시 따라간다.
    session.ended = false; session.missing = false;
    showSessionName(); showNotice("");
    sync.epoch = msg.epoch ?? sync.epoch;
    sync.seq = typeof msg.seq === "number" ? msg.seq : sync.seq;
    sync.held = null;
    if (msg.service_id) applyPresent(msg);
    return;
  }
  if (msg.epoch && msg.epoch !== sync.epoch) {
    const restarted = sync.epoch != null;
    sync.epoch = msg.epoch;
    sync.seq = typeof msg.seq === "number" ? msg.seq : 0;
    sync.held = null;
    if (restarted && state.service) {
      // 서버가 다시 켜졌다 → 서버는 위치를 잊었다. 이 화면이 원본이므로 위치를 되돌려 준다(세션이 없으면 되살린다).
      tellServer("present_goto", { service_id: state.service.id, page_index: state.index, blackout: state.blackout, restore: true, name: session.name || undefined });
      return;
    }
    if (!restarted) return;                // 첫 연결의 따라잡기 메시지 — init에서 이미 맞췄다
  }
  if (typeof msg.seq === "number") {
    if (bcEcho(msg)) return;               // 같은 브라우저 편집기가 바로 알려 준 명령의 에코 — 이미 넘겼다
    if (msg.seq <= sync.seq) return;       // 이미 반영한 상태(또는 늦게 온 에코) → 두 번 움직이지 않는다
    if (msg.origin === CLIENT_ID) { sync.seq = msg.seq; return; }   // 내 명령의 에코 — 화면은 이미 넘어갔다
    if (sync.inflight) { sync.held = msg; return; }                 // 내 명령이 가는 중 — 끝나고 판단
    sync.seq = msg.seq;
  }
  applyPresent(msg);
}

// 같은 브라우저의 편집기가 로그아웃하기 전에 묻는다("여기 발표 화면 열려 있나?"). 로그아웃은 이 브라우저 전체의 로그인 쿠키를
// 지워 이 창도 서버와 끊긴다(넘기기는 로컬 우선이라 계속되지만 고친 내용·리모컨·아직 안 받은 영상이 안 온다) → 편집기가 미리 알리고 묻는다.
// 발표 화면에는 로그아웃 단추를 두지 않는다 — 예배 중에 잘못 눌러 로그인이 풀리면 안 된다.
try {
  const bc = new BroadcastChannel("lyra-presenter");
  bc.onmessage = (e) => { if (e.data?.type === "who") bc.postMessage({ type: "here", ask: e.data.ask, tab: CLIENT_ID }); };
} catch { /* BroadcastChannel이 없는 브라우저 — 편집기는 0으로 본다 */ }

function connectWs() {
  const ws = new WebSocket(wsUrl(`/ws?role=presenter${SESSION === DEFAULT_SESSION ? "" : `&s=${encodeURIComponent(SESSION)}`}`));
  presWs = ws;
  ws.onopen = () => { mediaLastEmpty = true; reportMediaSoon(0); };   // 다시 붙으면 지금 재생 위치를 바로 알린다
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === "changed") { onContentChanged(msg); return; } // live edit reflection
    if (msg.type === "media-cmd") { onMediaCmd(msg); return; }      // 편집기 플레이바의 재생 조작(present_media)
    if (msg.type === "present") onPresent(msg);
  };
  ws.onclose = () => setTimeout(connectWs, 1000); // auto-reconnect
}

// ---- local keyboard (로컬 우선 — 먼저 넘기고 서버에 알린다) ----
function go(delta) {
  const slides = flatSlides();
  let i = state.index + delta;
  while (i >= 0 && i < slides.length && slides[i]?.hidden) i += delta;   // 숨긴 슬라이드 건너뛰기
  if (i < 0 || i >= slides.length) return;                              // 그 방향에 보이는 슬라이드 없음
  if (i !== state.index) moveLocal(i);
}
// ---- 슬라이드 번호 입력 → 점프 (별도 UI 없이: 숫자 타이핑 후 Enter, PowerPoint식) ----
let gotoBuf = "", gotoTimer = null;
function clearGoto() { clearTimeout(gotoTimer); gotoBuf = ""; }
function bufDigit(d) {
  gotoBuf = (gotoBuf + d).slice(0, 4);
  clearTimeout(gotoTimer); gotoTimer = setTimeout(clearGoto, 3000);   // 3초 입력 없으면 취소
}
function commitGoto() {
  if (!gotoBuf) return;
  const n = parseInt(gotoBuf, 10);
  clearGoto();
  if (!Number.isFinite(n)) return;
  const i = clamp(n - 1, 0, Math.max(0, flatSlides().length - 1));   // 1-based 번호 → index
  moveLocal(i);
}

// 소리 켜기 단추는 출력 화면(전체 화면·F11)에서는 그리지 않는다 → 아무 키·클릭(사용자 동작)으로도 소리를 켠다.
// 아이패드·휴대폰 사파리는 pointerdown을 사용자 동작으로 치지 않아 소리 재생이 막힐 수 있다 → pointerup·click에서도.
for (const ev of ["keydown", "pointerdown", "pointerup", "click"]) {
  document.addEventListener(ev, () => { if (soundBtn && !soundBtn.hidden) { soundBtn.hidden = true; syncTracks(); } }, true);
}

document.addEventListener("keydown", (e) => {
  // 번호 입력(화면 표시 없음)
  if (/^[0-9]$/.test(e.key)) { e.preventDefault(); bufDigit(e.key); return; }
  if (e.key === "Enter") { e.preventDefault(); commitGoto(); return; }
  if (e.key === "Backspace") { e.preventDefault(); gotoBuf = gotoBuf.slice(0, -1); return; }
  if (e.key === "Escape") { clearGoto(); return; }
  // 이동/제어
  if (["ArrowRight", "PageDown", " "].includes(e.key)) { e.preventDefault(); clearGoto(); go(1); }
  else if (["ArrowLeft", "PageUp"].includes(e.key)) { e.preventDefault(); clearGoto(); go(-1); }
  else if (e.key.toLowerCase() === "b") {
    // 블랙아웃도 로컬 우선
    state.blackout = !state.blackout;
    black.hidden = !state.blackout;
    tellServer("present_blackout", { on: state.blackout });
  }
  else if (e.key.toLowerCase() === "f") { document.documentElement.requestFullscreen?.()?.catch?.(() => {}); }   // 거절(포커스 없음 등)은 조용히
});

setTimeout(() => hint.classList.add("fade"), 3500);
document.addEventListener("mousemove", () => { hint.classList.remove("fade"); setTimeout(() => hint.classList.add("fade"), 2500); });

// ---- 화면 꺼짐·잠금 방지 ----
// 예배 중 발표 화면이 절전으로 꺼지면 안 된다. 표준은 Screen Wake Lock API인데
// **보안 컨텍스트(https 또는 localhost)에서만** 쓸 수 있다. 같은 네트워크의 다른 기기가
// http://192.168.x.x 로 접속하면 못 쓰므로, 그때는 1.5KB짜리 무음 영상을 반복 재생해
// 절전을 막는다(널리 쓰이는 방법 — 재생 중인 영상이 있으면 화면을 끄지 않는다).
let wakeLock = null;
let noSleepVideo = null;

function startNoSleepVideo() {
  if (!noSleepVideo) {
    const v = document.createElement("video");
    v.src = "/presenter/nosleep.mp4";
    v.muted = true; v.loop = true; v.playsInline = true;
    v.setAttribute("aria-hidden", "true");
    // 눈에 띄지 않게. display:none이면 브라우저가 재생을 멈춰 효과가 없다.
    v.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.appendChild(v);
    noSleepVideo = v;
  }
  noSleepVideo.play?.().catch(() => {});   // 자동재생이 막히면 첫 조작 때 다시 시도한다
}

async function keepAwake() {
  if (navigator.wakeLock && window.isSecureContext) {
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      // 탭이 가려지면 브라우저가 자동 해제한다 → 다시 보일 때 재요청해야 계속 유지된다.
      wakeLock.addEventListener?.("release", () => { wakeLock = null; });
      return;
    } catch { /* 거부되면 아래 폴백 */ }
  }
  startNoSleepVideo();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") keepAwake();
});
// 자동재생이 막혀 폴백이 못 돌았을 때를 대비 — 첫 조작에서 한 번 더.
// 아이패드·휴대폰 사파리는 pointerdown을 사용자 동작으로 치지 않아 소리 재생이 막힐 수 있다 → pointerup·click에서도.
for (const ev of ["keydown", "pointerdown", "pointerup", "click"]) {
  document.addEventListener(ev, () => { if (!wakeLock) keepAwake(); }, { once: true });
}

// 다시 열기·새로 고침: 첫 장을 받아 그리기까지(서버 왕복 · 예배 읽기 · 그림 디코드) 이 세션에서 마지막으로 보여 준 장의 **배경만** 먼저 그린다.
// (바탕색은 backdrop.js가 첫 그림부터 깔았다.) 글씨는 그리지 않는다 — 그 사이 내용이 바뀌었을 수 있다. 첫 장이 그려지면 그 위에 얹히고 이건 치워진다.
function paintRemembered() {
  const v = window.__lyraBackdrop;
  if (!v?.bg || deck.children.length) return;
  try {
    const el = makeStage({ background: v.bg, elements: [] }, false);
    el.classList.add("bg-pending", "remembered");   // 그림이 아직이면 바탕(화면 바탕색)이 비친다
    deck.appendChild(el);
    backdropNow = v.color;
  } catch { /* 기록이 이상하면 바탕색만 */ }
}

async function init() {
  // ▶ 발표(편집기)는 /presenter/?s=<세션>&start=<예배 id>(&name=<새 세션 이름>)로 연다 = 그 세션에서 발표 시작(설계 3.4).
  // 편집기에서 예배를 열거나 바꾸는 것만으로는 발표가 바뀌지 않는다 — 바뀌는 곳은 여기(present_start)뿐이다.
  // 주소에서 start·name을 바로 지운다: 예배 중 이 창을 새로 고쳐도 다시 시작하지(1장으로 돌아가지) 않게. 세션(?s=)은 남긴다 —
  // 새로 고쳐도 같은 세션을 따라가야 한다(기본 세션이면 주소가 예전과 같은 /presenter/).
  const start = qs.get("start");
  const newName = qs.get("name");
  let started = false;
  paintRemembered();
  showSessionName();
  if (start) {
    history.replaceState(null, "", location.pathname + (SESSION === DEFAULT_SESSION ? "" : `?s=${encodeURIComponent(SESSION)}`));
    started = !!(await callTool("present_start", { session: SESSION, service_id: start, ...(newName ? { name: newName } : {}) }).catch(() => null));
  }
  let ps = await callTool("get_presentation_state", { session: SESSION }).catch((e) => (e?.code === "NOT_FOUND" ? { missing: true } : {}));
  if (ps.missing) session.missing = true;
  else noteSeq(ps);                        // 서버 epoch·seq — 이후 따라잡기·에코를 거르는 기준
  if (ps.name) session.name = ps.name;
  else if (newName) session.name = newName;
  showSessionName();
  // 시작을 서버에 알리지 못했어도(오프라인·권한) 고른 예배는 띄운다.
  const own = start && !started;
  state.index = own ? 0 : ps.index || 0;
  state.blackout = own ? false : !!ps.blackout;
  if (session.missing && !start) {
    // 없는 세션 주소(끝났거나 12시간 넘게 쉬어 닫힘) — 아무 예배나 띄우지 않는다. 같은 세션이 되살아나면 따라간다.
    showNotice("이 발표 세션은 끝났습니다 — 편집기에서 ▶ 발표로 세션을 다시 고르세요.");
    connectWs();
    keepAwake();
    return;
  }
  await loadService(own ? start : ps.service_id);
  renderNow();
  connectWs();
  keepAwake();   // 발표 중 화면이 꺼지거나 잠기지 않게
}
init();
