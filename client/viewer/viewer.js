// 공개 보기 화면(/v/<토큰>) — 로그인 없이 예배 하나를 **보기만** 한다.
//   · 그리는 건 편집기·발표 화면과 같은 layer-renderer(보이는 그대로).
//   · 데이터는 /v/<토큰>/data 한 곳(숨긴 장은 서버가 이미 뺐다), 파일은 /v/<토큰>/m/<sha256>.<ext>(그 예배 파일만 열린다).
//   · 편집·발표 조작·WebSocket·도구 호출이 없다. 쓰기 경로 자체가 없다.
//   · 보는 사람이 각자 넘긴다(오너 결정). 나중에 "발표 중인 장 따라가기"를 붙이려면 goTo(index)를 부르는 출처만 하나 더하면
//     된다(예: /v/<토큰>/live를 주기적으로 묻기) — 화면 쪽은 지금 구조 그대로 쓴다.
//   · 파일은 지금 장과 다음 두 장만 미리 받는다(무료 플랜 요청 한도 — 예배 전체를 한꺼번에 받지 않는다).
import { renderSlideWithLayers, bgKey, isLiveBackground, waitVideoReady } from "/v/_/layer-renderer.js";
import { mergeTheme } from "/v/_/api.js";

const TOKEN = location.pathname.split("/")[2] || "";
const BASE = `/v/${TOKEN}`;
const $ = (id) => document.getElementById(id);
const deck = $("deck");
const TRANSPARENT_BG = { type: "color", value: "transparent" };

const state = { service: null, theme: null, index: 0, stage: null, bgLayer: null, bgKey: null, closed: false };
const slides = () => state.service?.slides || [];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

const MESSAGES = {
  REVOKED: "이 링크는 취소됐습니다.\n예배를 준비한 분께 새 링크를 받아 주세요.",
  EXPIRED: "이 링크는 볼 수 있는 기간이 끝났습니다.",
  NOT_FOUND: "링크를 찾을 수 없습니다.\n주소를 다시 확인해 주세요.",
  RATE_LIMITED: "지금은 사용량이 많아 잠시 열 수 없습니다.\n조금 뒤에 다시 열어 주세요.",
};
function showMessage(code, fallback) {
  const m = $("msg");
  m.textContent = MESSAGES[code] || fallback || "예배를 불러오지 못했습니다.\n잠시 뒤 다시 열어 주세요.";
  m.hidden = false;
}

// 저장소 주소(/uploads/<sha256>.<ext>) → 이 링크로 받는 주소. 서버가 허락하는 파일과 같은 자리(배경·요소 url)만 바꾼다.
const MEDIA = /^\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/;
const mapUrl = (u) => { const m = typeof u === "string" ? MEDIA.exec(u) : null; return m ? `${BASE}/m/${m[1]}` : u; };
function localize(svc) {
  svc.slides = (svc.slides || []).map((s) => ({
    ...s,
    background: s.background?.url ? { ...s.background, url: mapUrl(s.background.url) } : s.background,
    elements: (s.elements || []).map((e) => (e?.url ? { ...e, url: mapUrl(e.url) } : e)),
  }));
  return svc;
}

async function fetchService() {
  const res = await fetch(`${BASE}/data`, { cache: "no-store", credentials: "omit" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(body.error || `HTTP ${res.status}`); e.code = body.code; e.status = res.status; throw e; }
  return localize(body);
}

const themes = new Map();
async function loadTheme(svc) {
  const id = /^[a-z0-9-]{1,40}$/.test(svc.theme_id || "") ? svc.theme_id : "dark-blue";
  if (!themes.has(id)) themes.set(id, await fetch(`/v/_/themes/${id}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return mergeTheme(themes.get(id), svc.theme_overrides);
}

// ── 그리기(발표 화면과 같은 방식: 같은 영상 배경이면 살려 두고 글씨만 바꾼다) ──────────────────────
function liveKey(slide) {
  const bg = slide?.background ?? state.theme?.background ?? null;
  return isLiveBackground(bg) ? bgKey(bg) : null;
}
function dropLiveBg() { state.bgLayer?.remove(); state.bgLayer = null; state.bgKey = null; }
function hoistLiveBg(stage, key) {
  const bg = stage.querySelector(":scope > .layer-bg");
  if (!bg) return;
  deck.insertBefore(bg, deck.firstChild);
  stage.classList.add("on-live-bg");
  state.bgLayer = bg; state.bgKey = key;
}
function makeStage(slide, onLiveBg) {
  const el = document.createElement("div");
  el.className = "slide-layers" + (onLiveBg ? " on-live-bg" : "");
  renderSlideWithLayers(el, onLiveBg ? { ...slide, background: TRANSPARENT_BG } : slide, state.theme, { live: false });
  return el;
}

let renderSeq = 0;
async function render() {
  const list = slides();
  state.index = clamp(state.index, 0, Math.max(0, list.length - 1));
  updateBar();
  const slide = list[state.index];
  const seq = ++renderSeq;
  if (!slide) { deck.replaceChildren(); dropLiveBg(); state.stage = null; return; }
  const key = liveKey(slide);
  const reuse = !!key && key === state.bgKey && !!state.bgLayer?.isConnected;
  const stage = makeStage(slide, reuse);
  const imgs = [...stage.querySelectorAll("img")].filter((i) => i.getAttribute("src"));
  await Promise.race([Promise.all(imgs.map((i) => (i.decode ? i.decode().catch(() => {}) : null))), new Promise((r) => setTimeout(r, 300))]);
  await waitVideoReady(stage, 400);
  if (seq !== renderSeq) return;
  if (!reuse) dropLiveBg();
  for (const n of [...deck.children]) if (n !== state.bgLayer) n.remove();
  deck.appendChild(stage);
  state.stage = stage;
  if (!reuse && key) hoistLiveBg(stage, key);
  preload(state.index + 1, 2);
}

// 다음 몇 장의 이미지만 미리(영상은 그 장에서 받는다).
const warmed = new Set();
function preload(from, n) {
  for (const s of slides().slice(from, from + n)) {
    for (const u of [s.background?.type === "image" ? s.background.url : null, ...(s.elements || []).filter((e) => e?.type === "image").map((e) => e.url)]) {
      if (!u || warmed.has(u) || !u.startsWith(BASE)) continue;
      warmed.add(u);
      const img = new Image(); img.decoding = "async"; img.src = u;
    }
  }
}

function goTo(i) {
  if (state.closed) return;
  const next = clamp(i, 0, Math.max(0, slides().length - 1));
  if (next === state.index && state.stage) return;
  state.index = next;
  render();
}
const go = (d) => goTo(state.index + d);

// ── 아래 막대(장 번호) — 잠시 뒤 숨고, 만지면 다시 ──────────────────────────────────────────────
let barTimer = null;
function updateBar() {
  const n = slides().length;
  $("count").textContent = n ? `${state.index + 1} / ${n}` : "0 / 0";
  $("prev").disabled = state.index <= 0;
  $("next").disabled = state.index >= n - 1;
  showBar();
}
function showBar() {
  $("bar").classList.remove("fade");
  clearTimeout(barTimer);
  barTimer = setTimeout(() => $("bar").classList.add("fade"), 2500);
}

function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(k)) { e.preventDefault(); go(1); }
  else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(k)) { e.preventDefault(); go(-1); }
  else if (k === "Home") goTo(0);
  else if (k === "End") goTo(slides().length - 1);
  else if (k === "f" || k === "F") toggleFull();
  showBar();
});

// 터치: 옆으로 밀면 넘기고, 화면 오른쪽 2/3를 누르면 다음 · 왼쪽 1/3은 이전.
let touch = null;
$("screen").addEventListener("pointerdown", (e) => { touch = { x: e.clientX, y: e.clientY, t: Date.now() }; });
$("screen").addEventListener("pointerup", (e) => {
  if (!touch) return;
  const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
  const quick = Date.now() - touch.t < 600;
  touch = null;
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { go(dx < 0 ? 1 : -1); return; }
  if (quick && Math.abs(dx) < 10 && Math.abs(dy) < 10) go(e.clientX < window.innerWidth / 3 ? -1 : 1);
});
$("prev").onclick = (e) => { e.stopPropagation(); go(-1); };
$("next").onclick = (e) => { e.stopPropagation(); go(1); };
$("full").onclick = (e) => { e.stopPropagation(); toggleFull(); };
for (const id of ["prev", "next", "full"]) $(id).addEventListener("pointerdown", (e) => e.stopPropagation());
document.addEventListener("pointermove", showBar);

// ── 다시 확인 — 돌아올 때와 10분마다. 고친 내용이 보이고, 취소·만료된 링크는 닫힌다 ──────────────────
async function recheck() {
  if (state.closed) return;
  try {
    const svc = await fetchService();
    const cur = slides()[state.index]?.id;
    state.service = svc;
    state.theme = await loadTheme(svc);
    const at = svc.slides.findIndex((s) => s.id === cur);
    if (at >= 0) state.index = at;
    render();
  } catch (e) {
    if (e.status === 410 || e.status === 404) { state.closed = true; deck.replaceChildren(); dropLiveBg(); showMessage(e.code); }
  }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") recheck(); });
setInterval(recheck, 10 * 60 * 1000);

async function init() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(TOKEN)) { showMessage("NOT_FOUND"); return; }
  try {
    const svc = await fetchService();
    state.service = svc;
    state.theme = await loadTheme(svc);
    document.title = [svc.date, svc.worship_part, svc.title].filter(Boolean).join(" · ") || "예배 보기";
    $("title").textContent = svc.title || "";
    if (!svc.slides.length) { showMessage(null, "보여 줄 장이 없습니다."); return; }
    const want = Number(new URLSearchParams(location.hash.slice(1)).get("p"));
    state.index = Number.isInteger(want) && want > 0 ? want - 1 : 0;
    render();
  } catch (e) {
    showMessage(e.code);
  }
}

init();
