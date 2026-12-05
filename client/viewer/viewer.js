// 공개 보기 화면(/v/<토큰>) — 로그인 없이 예배 하나를 **보기만** 한다.
//   · 기본 = 전체 장 목록(위에서 아래로, 16:9 · 장 번호 · 순서 제목). 장을 누르면(또는 Enter) 한 장씩 크게 보고,
//     닫으면(☰ · Esc · 뒤로 가기 · 아래로 밀기) 목록의 보던 자리로 돌아온다(한 장씩 보다가 넘겼으면 그 장으로).
//   · 그리는 건 편집기·발표 화면과 같은 layer-renderer(보이는 그대로).
//   · 데이터는 /v/<토큰>/data 한 번(숨긴 장을 보여 줄지는 링크가 정한다 — 서버가 이미 골랐다. 보여 주면 hidden: true가 붙는다).
//     파일은 /v/<토큰>/m/<sha256>.<ext>(그 링크가 보여 주는 장의 파일만 열린다), 영상의 대표 프레임은 /v/<토큰>/p/<sha256>.jpg.
//   · 무료 플랜 요청 한도: 목록은 화면 가까이 온 장만 그린다(그때 그 장의 파일을 받는다). 멀어진 장은 지운다(메모리 — 큰 그림 170장을
//     다 들고 있으면 휴대폰이 버티지 못한다). 다시 와도 브라우저 캐시(1시간)라 요청이 다시 가지 않는다.
//     영상은 목록에서 틀지 않는다 — 대표 프레임(없으면 자리표시)만 그리고, 한 장씩 보기에서 재생한다.
//   · 편집·발표 조작·WebSocket·도구 호출이 없다. 쓰기 경로 자체가 없다.
//   · 나중에 "발표 중인 장 따라가기"를 붙이려면 goTo(index)를 부르는 출처만 하나 더하면 된다(예: /v/<토큰>/live를 주기적으로 묻기).
import { renderSlideWithLayers, bgKey, isLiveBackground, waitVideoReady } from "/v/_/layer-renderer.js";
import { mergeTheme } from "/v/_/api.js";

const TOKEN = location.pathname.split("/")[2] || "";
const BASE = `/v/${TOKEN}`;
const $ = (id) => document.getElementById(id);
const deck = $("deck");
const list = $("list");
const TRANSPARENT_BG = { type: "color", value: "transparent" };
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;

const state = {
  service: null, theme: null, sig: "", closed: false,
  cards: [],                       // 목록의 .card(장 순서대로)
  open: false, pushed: false,      // 한 장씩 보기 · 그걸 열며 history에 한 칸 넣었나
  listY: null, openedAt: -1,       // 열 때의 목록 위치 · 연 장(그대로 닫으면 그 위치로 되돌린다)
  index: 0, stage: null, bgLayer: null, bgKey: null,
};
const slides = () => state.service?.slides || [];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
const clampIdx = (i) => clamp(Number(i) || 0, 0, Math.max(0, slides().length - 1));
const elx = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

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
  svc.posterSet = new Set(Array.isArray(svc.posters) ? svc.posters : []);
  return svc;
}
// 영상 주소 → 대표 프레임 주소(서버가 있다고 알려 준 것만 — 없는 것을 물어 요청을 버리지 않는다)
function posterOf(url) {
  const sha = /\/m\/([0-9a-f]{64})\.[a-z0-9]{1,10}$/.exec(url || "")?.[1];
  return sha && state.service?.posterSet?.has(sha) ? `${BASE}/p/${sha}.jpg` : null;
}

async function fetchService() {
  const res = await fetch(`${BASE}/data`, { cache: "no-store", credentials: "omit" });
  const text = await res.text();
  let body = {};
  try { body = JSON.parse(text); } catch {}
  if (!res.ok) { const e = new Error(body.error || `HTTP ${res.status}`); e.code = body.code; e.status = res.status; throw e; }
  return { svc: localize(body), text };
}

const themes = new Map();
async function loadTheme(svc) {
  const id = /^[a-z0-9-]{1,40}$/.test(svc.theme_id || "") ? svc.theme_id : "dark-blue";
  if (!themes.has(id)) themes.set(id, await fetch(`/v/_/themes/${id}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return mergeTheme(themes.get(id), svc.theme_overrides);
}

// ── 장 이름 · 순서 제목(바로 가기 · 목록 머리) — 결정적 규칙만 ─────────────────────────────────────
const oneLine = (s) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const clip = (s, n = 40) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
function textOf(e) {
  if (!e) return "";
  if (e.type === "text") return oneLine(e.text ?? e.html);
  const c = e.content;
  if (!c) return "";
  if (e.type === "bible") return oneLine(e.field === "text" ? (c.verses || []).map((v) => v.text).join(" ") : c.ref);
  if (e.type === "hymn") return oneLine(c.number ? `${c.number}장 ${c.title ?? ""}` : c.title);
  if (e.type === "reading") return oneLine(c.title);
  return "";
}
// 장 이름 = 가장 큰 글자로 그린 요소의 글자(get_service_outline의 title과 같은 규칙)
function labelOf(s) {
  let top = null;
  for (const e of s.elements || []) {
    const t = textOf(e);
    if (t && (!top || (e.size || 0) > (top.e.size || 0))) top = { e, t };
  }
  if (top) return clip(top.t);
  if ((s.elements || []).some((e) => e?.type === "image") || s.background?.type === "image") return "그림";
  return "빈 장";
}
// 순서 구분 장 = 템플릿의 label·title 칸(bind)이 있는 장(기본 "순서 구분"·"타이틀"과 교회 디자인의 구분 장).
function sectionOf(s) {
  for (const e of s.elements || []) {
    if (e?.type === "text" && (e.bind === "label" || e.bind === "title")) {
      const t = oneLine(e.text ?? e.html);
      if (t) return clip(t, 30);
    }
  }
  return null;
}
const hasVideo = (s) => s.background?.type === "video" || (s.elements || []).some((e) => e?.type === "video");

// ── 목록(기본 화면) ─────────────────────────────────────────────────────────
// 목록에서는 영상을 틀지 않는다: 영상 배경 → 대표 프레임(없으면 어두운 자리표시), 영상 요소 → 대표 프레임 그림(없으면 상자).
function listSlide(s) {
  let out = s;
  const bg = s.background ?? state.theme?.background ?? null;
  if (bg?.type === "video") {
    const p = posterOf(bg.url);
    out = { ...out, background: p
      ? { type: "image", url: p, fit: bg.fit || "cover", overlay_dim: bg.overlay_dim }
      : { type: "gradient", from: "#1f2933", to: "#0b0e14", angle: 135, overlay_dim: bg.overlay_dim } };
  }
  if ((s.elements || []).some((e) => e?.type === "video")) {
    out = { ...out, elements: s.elements.map((e) => {
      if (e?.type !== "video") return e;
      const p = posterOf(e.url);
      return p ? { type: "image", url: p, x: e.x, y: e.y, w: e.w, h: e.h, fit: e.fit || "contain", opacity: e.opacity }
        : { type: "shape", shape: "rect", x: e.x, y: e.y, w: e.w, h: e.h, fill: "#0b0e14", stroke: "#556", stroke_width: 1 };
    }) };
  }
  return out;
}

function paint(frame) {
  if (frame._painted || state.closed) return;
  const s = slides()[Number(frame.parentElement?.dataset.i)];
  if (!s) return;
  const stage = document.createElement("div");
  renderSlideWithLayers(stage, listSlide(s), state.theme, { live: false });
  for (const img of stage.querySelectorAll("img")) { img.decoding = "async"; img.draggable = false; img.alt = ""; }
  frame.prepend(stage);
  frame._painted = true;
}
function unpaint(frame) {
  if (!frame._painted) return;
  frame.querySelector(":scope > .slide-layers")?.remove();
  frame._painted = false;
}
// 가까이(위아래 한 화면) 오면 그리고, 멀어지면(2.5화면) 지운다 — 들고 있는 큰 그림 수를 휴대폰에서도 20장 안팎으로.
const near = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) paint(e.target); }, { rootMargin: "100% 0px" });
const far = new IntersectionObserver((ents) => { for (const e of ents) if (!e.isIntersecting) unpaint(e.target); }, { rootMargin: "250% 0px" });

function buildList() {
  near.disconnect(); far.disconnect();
  list.replaceChildren();
  state.cards = [];
  let lastSec = null;
  slides().forEach((s, i) => {
    const sec = sectionOf(s);
    if (sec && sec !== lastSec) {
      const h = elx("h2", "sec");
      h.append(elx("span", "sec-t", sec), elx("span", "sec-no", `${i + 1}장`));
      list.append(h);
    }
    if (sec) lastSec = sec;
    const card = elx("figure", "card" + (s.hidden ? " is-hidden" : ""));
    card.dataset.i = String(i);
    const frame = elx("div", "frame");
    frame.tabIndex = 0;
    frame.setAttribute("role", "button");
    frame.setAttribute("aria-label", `${i + 1}장 크게 보기 — ${labelOf(s)}${s.hidden ? " (숨긴 장)" : ""}`);
    frame.append(elx("span", "no", String(i + 1)));
    if (s.hidden) frame.append(elx("span", "tag hid", "숨김"));
    if (hasVideo(s)) frame.append(elx("span", "tag vid", "▶ 영상"));
    card.append(frame);
    list.append(card);
    state.cards.push(card);
    near.observe(frame);
    far.observe(frame);
  });
}

// 목록에서 지금 맨 위에 보이는 장(위 막대 아래 첫 장)
function visibleIndex() {
  const topH = $("top").getBoundingClientRect().bottom;
  for (const c of state.cards) if (c.getBoundingClientRect().bottom > topH + 24) return Number(c.dataset.i);
  return 0;
}
function flash(card) {
  if (!card) return;
  card.classList.remove("flash");
  void card.offsetWidth;
  card.classList.add("flash");
  setTimeout(() => card.classList.remove("flash"), 1500);
}
// 장으로 바로 — 부드럽게 굴리지 않는다(지나가는 장마다 파일을 받게 되어 요청을 버린다).
function scrollToCard(i, { center = false } = {}) {
  const card = state.cards[i];
  if (!card) return;
  const head = card.previousElementSibling?.classList.contains("sec") ? card.previousElementSibling : null;
  (center || !head ? card : head).scrollIntoView({ block: center ? "center" : "start", behavior: "auto" });
  flash(card);
}

list.addEventListener("click", (e) => {
  const f = e.target.closest?.(".frame");
  if (f) openSingle(Number(f.parentElement.dataset.i));
});

function setTopHeight() { document.documentElement.style.setProperty("--top-h", `${Math.ceil($("top").getBoundingClientRect().height)}px`); }
addEventListener("resize", setTopHeight);

// ⊞ 작게 보기(한눈에 더 많이) — 보는 사람 기기에만 기억한다.
function setDense(on, keep = true) {
  const at = keep && state.cards.length ? visibleIndex() : null;
  document.body.classList.toggle("dense", on);
  const b = $("size-btn");
  b.setAttribute("aria-pressed", on ? "true" : "false");
  b.textContent = on ? "▭" : "⊞";
  b.title = on ? "크게 보기(읽기 좋게)" : "작게 보기(한눈에 더 많이)";
  try { localStorage.setItem("lyra-view-dense", on ? "1" : "0"); } catch {}
  if (at != null) requestAnimationFrame(() => state.cards[at]?.scrollIntoView({ block: "start", behavior: "auto" }));
}
$("size-btn").onclick = () => setDense(!document.body.classList.contains("dense"));
$("play-btn").onclick = () => openSingle(visibleIndex());

// ── 바로 가기(순서 · 장 번호) ───────────────────────────────────────────────────
function openJump() {
  const ol = $("jump-list");
  ol.replaceChildren();
  const cur = state.open ? state.index : visibleIndex();
  const secs = [];
  let last = null;
  slides().forEach((s, i) => { const t = sectionOf(s); if (t && t !== last) secs.push({ i, title: t }); if (t) last = t; });
  // 순서 구분 장이 둘 이상이면 순서만, 아니면 모든 장
  const rows = secs.length >= 2 ? secs.map((r) => ({ ...r, sec: true })) : slides().map((s, i) => ({ i, title: labelOf(s) }));
  let curLi = null;
  for (const r of rows) {
    const li = elx("li", r.sec ? "is-sec" : "");
    const b = elx("button");
    b.type = "button";
    b.append(elx("span", "j-no", `${r.i + 1}장`), elx("span", "j-t", r.title));
    if (slides()[r.i]?.hidden) b.append(elx("span", "j-hid", "숨김"));
    b.onclick = () => jumpTo(r.i);
    li.append(b);
    ol.append(li);
    if (r.i <= cur) curLi = li;
  }
  curLi?.classList.add("is-cur");
  const no = $("jump-no");
  no.max = String(slides().length);
  no.value = "";
  $("jump").hidden = false;
  curLi?.scrollIntoView({ block: "center" });
  (curLi?.querySelector("button") || $("jump-close")).focus({ preventScroll: true });
}
function closeJump() { $("jump").hidden = true; }
function jumpTo(i) {
  closeJump();
  if (state.open) goTo(i);
  else scrollToCard(clampIdx(i));
}
$("jump-btn").onclick = openJump;
$("jump-close").onclick = closeJump;
$("jump").addEventListener("pointerdown", (e) => { if (e.target === $("jump")) closeJump(); });
const goNumber = () => { const n = Number($("jump-no").value); if (Number.isInteger(n) && n >= 1) jumpTo(n - 1); };
$("jump-go").onclick = goNumber;
$("jump-no").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); goNumber(); } });

// ── 한 장씩 보기(발표 화면과 같은 방식: 같은 영상 배경이면 살려 두고 글씨만 바꾼다) ─────────────────────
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
  const list_ = slides();
  state.index = clampIdx(state.index);
  updateBar();
  const slide = list_[state.index];
  const seq = ++renderSeq;
  if (!slide) { deck.replaceChildren(); dropLiveBg(); state.stage = null; return; }
  const key = liveKey(slide);
  const reuse = !!key && key === state.bgKey && !!state.bgLayer?.isConnected;
  const stage = makeStage(slide, reuse);
  const imgs = [...stage.querySelectorAll("img")].filter((i) => i.getAttribute("src"));
  await Promise.race([Promise.all(imgs.map((i) => (i.decode ? i.decode().catch(() => {}) : null))), new Promise((r) => setTimeout(r, 300))]);
  await waitVideoReady(stage, 400);
  if (seq !== renderSeq || !state.open) return;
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

const hashIndex = () => {
  const p = Number(new URLSearchParams(location.hash.slice(1)).get("p"));
  return Number.isInteger(p) && p >= 1 ? clampIdx(p - 1) : null;
};
const setHash = () => history.replaceState(history.state, "", `#p=${state.index + 1}`);

function openSingle(i, { push = true, fromLink = false } = {}) {
  if (state.closed || !slides().length) return;
  if (state.open) { goTo(i); return; }
  closeJump();
  state.open = true;
  state.index = clampIdx(i);
  state.openedAt = state.index;
  state.listY = fromLink ? null : window.scrollY;   // 링크(#p=)로 바로 열었으면 닫을 때 그 장으로
  state.stage = null;
  document.documentElement.classList.add("lock");
  $("single").hidden = false;
  if (push) { history.pushState({ lyraView: "single" }, "", `#p=${state.index + 1}`); state.pushed = true; }
  else { state.pushed = history.state?.lyraView === "single"; setHash(); }
  render();
}
function closeSingle() {
  if (!state.open) return;
  state.open = false;
  state.pushed = false;
  ++renderSeq;                         // 그리는 중이던 것은 버린다
  deck.replaceChildren(); dropLiveBg(); state.stage = null;   // 영상을 멈춘다
  $("single").hidden = true;
  document.documentElement.classList.remove("lock");
  const i = state.index;
  if (i === state.openedAt && state.listY != null) { window.scrollTo(0, state.listY); flash(state.cards[i]); }
  else scrollToCard(i, { center: true });
  state.cards[i]?.querySelector(".frame")?.focus({ preventScroll: true });
}
// ☰ · Esc · 아래로 밀기: 열 때 history에 한 칸 넣었으면 뒤로 가기로 닫는다(휴대폰 뒤로 가기와 같은 길).
function requestClose() {
  if (state.pushed && history.state?.lyraView === "single") history.back();
  else { history.replaceState(null, "", location.pathname + location.search); closeSingle(); }
}
// 목록 위치는 이 화면이 정한다(닫을 때 보던 자리 · 넘겼으면 마지막 본 장). 브라우저가 뒤로 가기에서 열 때의 위치로
// 되돌리면 그 장을 짚어 준 것이 덮인다(휴대폰에서 실제로 그랬다). 목록은 데이터를 받은 뒤에 그려서 새로 고침 복원도 쓸모가 없다.
try { history.scrollRestoration = "manual"; } catch {}
addEventListener("popstate", () => {
  const p = hashIndex();
  if (p == null) closeSingle();
  else if (!state.open) openSingle(p, { push: false });
  else goTo(p);
});

function goTo(i) {
  if (state.closed || !state.open) return;
  const next = clampIdx(i);
  if (next === state.index && state.stage) { showBar(); return; }
  state.index = next;
  setHash();
  render();
}
const go = (d) => goTo(state.index + d);

// 아래 막대(장 번호) — 잠시 뒤 숨고, 만지면 다시
let barTimer = null;
function updateBar() {
  const n = slides().length;
  $("count").textContent = n ? `${state.index + 1} / ${n}` : "0 / 0";
  $("prev").disabled = state.index <= 0;
  $("next").disabled = state.index >= n - 1;
  $("hid-badge").hidden = !slides()[state.index]?.hidden;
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
if (!document.fullscreenEnabled) $("full").hidden = true;   // 아이폰 사파리 등 — 문서 전체 화면이 없다

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (!$("jump").hidden) { if (k === "Escape") { e.preventDefault(); closeJump(); } return; }
  if (state.open) {
    if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(k)) { e.preventDefault(); go(1); }
    else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(k)) { e.preventDefault(); go(-1); }
    else if (k === "Home") { e.preventDefault(); goTo(0); }
    else if (k === "End") { e.preventDefault(); goTo(slides().length - 1); }
    else if (k === "Escape") { e.preventDefault(); requestClose(); }
    else if (k === "f" || k === "F") toggleFull();
    showBar();
    return;
  }
  // 목록: 스크롤은 브라우저 그대로. Enter(또는 고른 장에서 Space) = 그 장을 크게.
  if (e.target.closest?.("button, input, a")) return;
  // 고른(포커스) 장이 화면에 있으면 그 장, 굴려서 멀어졌으면 지금 맨 위에 보이는 장
  let f = e.target.closest?.(".frame");
  if (f) { const r = f.getBoundingClientRect(); if (r.bottom < $("top").getBoundingClientRect().bottom || r.top > innerHeight) f = null; }
  if (k === "Enter" || (k === " " && f)) { e.preventDefault(); openSingle(f ? Number(f.parentElement.dataset.i) : visibleIndex()); }
});

// 터치·마우스: 옆으로 밀면 넘기고, 아래로 밀면 목록으로. 화면 오른쪽 2/3를 누르면 다음 · 왼쪽 1/3은 이전.
let touch = null;
$("screen").addEventListener("pointerdown", (e) => { touch = { x: e.clientX, y: e.clientY, t: Date.now() }; });
$("screen").addEventListener("pointercancel", () => { touch = null; });
$("screen").addEventListener("pointerup", (e) => {
  if (!touch) return;
  const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
  const quick = Date.now() - touch.t < 600;
  touch = null;
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { go(dx < 0 ? 1 : -1); return; }
  if (dy > 70 && dy > Math.abs(dx) * 1.3) { requestClose(); return; }
  if (quick && Math.abs(dx) < 10 && Math.abs(dy) < 10) go(e.clientX < window.innerWidth / 3 ? -1 : 1);
});
$("prev").onclick = (e) => { e.stopPropagation(); go(-1); };
$("next").onclick = (e) => { e.stopPropagation(); go(1); };
$("full").onclick = (e) => { e.stopPropagation(); toggleFull(); };
$("back").onclick = (e) => { e.stopPropagation(); requestClose(); };
for (const id of ["prev", "next", "full", "back"]) $(id).addEventListener("pointerdown", (e) => e.stopPropagation());
$("single").addEventListener("pointermove", showBar);
// 한 장씩 보기 뒤에서 목록이 굴러가지 않게(휠)
$("single").addEventListener("wheel", (e) => e.preventDefault(), { passive: false });

// ── 머리 · 적용 ───────────────────────────────────────────────────────────────
async function apply(svc, text) {
  state.service = svc;
  state.theme = await loadTheme(svc);
  state.sig = text;
  const n = svc.slides.length;
  const hid = svc.slides.filter((s) => s.hidden).length;
  document.title = [svc.date, svc.worship_part, svc.title].filter(Boolean).join(" · ") || "예배 보기";
  $("title").textContent = svc.title || "예배";
  const sub = $("sub");
  sub.replaceChildren(document.createTextNode([svc.date, svc.worship_part, `${n}장`].filter(Boolean).join(" · ")));
  if (hid) sub.append(" · ", elx("span", "hid-note", `숨긴 장 ${hid}(흐리게 · 발표에서 건너뜀)`));
  setTopHeight();
  buildList();
}

// ── 다시 확인 — 돌아올 때와 10분마다. 고친 내용이 보이고, 취소·만료된 링크는 닫힌다 ──────────────────
function shutDown(code) {
  state.closed = true;
  ++renderSeq;
  deck.replaceChildren(); dropLiveBg();
  near.disconnect(); far.disconnect();
  list.replaceChildren();
  $("single").hidden = true;
  closeJump();
  document.documentElement.classList.remove("lock");
  showMessage(code);
}
async function recheck() {
  if (state.closed || !state.service) return;
  try {
    const { svc, text } = await fetchService();
    if (text === state.sig) return;   // 그대로면 아무것도 안 한다(목록을 다시 그리지 않는다)
    const curId = slides()[state.open ? state.index : visibleIndex()]?.id;
    await apply(svc, text);
    const at = slides().findIndex((s) => s.id === curId);
    if (state.open) {
      if (!slides().length) { requestClose(); return; }
      state.index = at >= 0 ? at : clampIdx(state.index);
      state.openedAt = -1;            // 내용이 바뀌었다 — 닫을 때 그 장으로 간다
      state.stage = null;
      setHash();
      render();
    } else if (at >= 0) state.cards[at]?.scrollIntoView({ block: "start", behavior: "auto" });
  } catch (e) {
    if (e.status === 410 || e.status === 404) shutDown(e.code);
  }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") recheck(); });
setInterval(recheck, 10 * 60 * 1000);

async function init() {
  let dense = false;
  try { dense = localStorage.getItem("lyra-view-dense") === "1"; } catch {}
  setDense(dense, false);
  if (!/^[A-Za-z0-9_-]{43}$/.test(TOKEN)) { showMessage("NOT_FOUND"); return; }
  try {
    const { svc, text } = await fetchService();
    await apply(svc, text);
    if (!svc.slides.length) { showMessage(null, "보여 줄 장이 없습니다."); return; }
    // 예전 주소(#p=<장>)는 그 장을 크게 연다 — 닫으면 목록의 그 장으로
    const p = hashIndex();
    if (p != null) openSingle(p, { push: false, fromLink: true });
  } catch (e) {
    showMessage(e.code);
  }
}

init();
