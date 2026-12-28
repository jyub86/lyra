// 발표 중 실시간 플레이바(재생 구간 2단계 · 2026-12-20) — 편집기·휴대폰 리모컨 전용. **발표 출력에는 아무것도 없다**(크로마키).
//   [⏸] ♪ 배경음악   ───────●──────────   0:42.1 / 3:15.0
// 따라가는 발표 세션의 발표 화면이 알려 온 재생 위치(media-state)를 그린다 — 이 편집기의 추측이 아니다.
// 알림 사이(재생 중 1초 · 멈춤 4.5초)는 마지막 알림 + 지난 시간으로 이어 그린다(재생 중일 때만, 구간 끝에서 멈춘다).
// 누르거나 끌어 놓으면 그 자리로(seek) · ▶/⏸ = 재생/멈춤 → send(op, key, t)가 present_media로(같은 브라우저 발표 창엔 바로) 보낸다.
// 보낸 값은 발표 화면의 다음 알림이 같아질 때까지(또는 1.5초) 그대로 보여 준다(끌어 놓은 손잡이가 예전 자리로 튀지 않게).
// 끄는 동안에는 보내지 않는다 — 놓을 때 한 번(발표 화면이 끄는 동안 이리저리 뛰지 않게). 키보드 ←/→도 누르는 동안은 손잡이만,
// 300ms 쉬거나 키를 떼거나 떠날 때 한 번.
import { fmtTime } from "/shared/media-range.js";

const FRESH_MS = 10000;    // 이보다 오래 소식이 없으면 그 발표 화면은 재생할 것이 없거나 닫힌 것으로 본다(멈춤 중 심장 박동 4.5초 × 2 + 여유)
const PENDING_MS = 1500;
const KEY_IDLE_MS = 300;
const KEY_STEP = 5, KEY_STEP_BIG = 15;
const ICON = { track: "♪ ", video: "", bg: "" };   // 영상 앞에는 ▶를 달지 않는다(재생 단추로 읽힌다)

// presentIndex() = 이 편집기가 아는 발표 위치 — 알림의 장(index)이 다르면 영상 줄은 그리지 않는다(넘기는 사이의 옛 장 영상).
// onUpdate() = 그릴 때마다(200ms 틱 · 알림 · 보낸 명령) — 편집기 캔버스 미리보기가 snapshot()을 따라가게(아래 followPreview).
export function createLiveMedia({ root, send, canDrive = () => true, onLayout = () => {}, presentIndex = () => null, onUpdate = () => {} }) {
  const tabs = new Map();    // 발표 창 탭 id → { items, index, at, seq }
  let primary = null;        // 그릴 발표 창(처음 본 창을 계속 — 창이 둘이면 둘이 번갈아 그려 흔들리지 않게)
  let live = false;
  let sig = "";
  const rows = new Map();    // key → { row, play, track, fill, head, range, time, item }
  const pending = new Map(); // key → { t?, paused?, until }
  let tick = null;
  let shown = 0;             // 그린 줄 수(높이가 바뀌면 onLayout)

  root.classList.add("live-media");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "발표 중 재생");
  root.hidden = true;

  function current() {
    const now = Date.now();
    for (const [tab, s] of tabs) if (now - s.at > FRESH_MS) { tabs.delete(tab); if (primary === tab) primary = null; }
    if (!primary || !tabs.has(primary)) primary = tabs.keys().next().value ?? null;
    const s = primary ? tabs.get(primary) : null;
    if (!s) return null;
    // 발표 위치와 다른 장의 알림이면(편집기의 발표 소식과 발표 창의 알림이 엇갈린 0.x초) 영상 줄은 빼고 트랙만
    const pi = presentIndex();
    if (pi == null || s.index == null || s.index === pi) return s;
    return { ...s, items: s.items.filter((x) => x.kind === "track") };
  }

  // 화면에 보일 위치·재생 상태(보낸 값이 아직 안 돌아왔으면 그 값)
  function view(it, at) {
    const p = pending.get(it.key);
    const now = Date.now();
    const hi = it.end ?? it.d ?? Infinity;
    let paused = it.paused, t = it.t ?? 0;
    if (!paused) t = Math.min(hi, t + (now - at) / 1000);
    if (p && now < p.until) {
      if (p.paused != null) paused = p.paused;
      if (p.t != null) t = p.t + (paused ? 0 : Math.max(0, (now - p.sent) / 1000));
    }
    return { t: Math.min(t, it.d ?? t), paused };
  }

  function onState(m) {
    if (!m || !Array.isArray(m.items) || !m.tab) return;
    const old = tabs.get(m.tab);
    if (old && m.seq && old.seq && m.seq <= old.seq) return;   // 같은 알림이 BroadcastChannel과 서버로 두 번 — 늦은 것은 버린다
    tabs.set(m.tab, { items: m.items, index: m.index, at: Date.now(), seq: m.seq || 0 });
    if (m.tab === (primary ?? m.tab)) {
      // 발표 화면이 보낸 값을 따라잡았으면 기다리던 값을 푼다
      for (const it of m.items) {
        const p = pending.get(it.key);
        if (!p) continue;
        const tOk = p.t == null || (it.t != null && Math.abs(it.t - p.t) < 0.8);
        const pOk = p.paused == null || it.paused === p.paused;
        if (tOk && pOk && Date.now() - p.sent > 60) pending.delete(it.key);
      }
    }
    render();
  }

  function setLive(on) { live = !!on; render(); }
  function reset() { tabs.clear(); primary = null; pending.clear(); render(); }

  function build(items) {
    rows.clear();
    root.replaceChildren();
    for (const it of items) {
      const row = document.createElement("div");
      row.className = "lm-row";
      row.dataset.key = it.key;
      const play = document.createElement("button");
      play.type = "button"; play.className = "lm-play";
      const label = document.createElement("span");
      label.className = "lm-label";
      label.textContent = `${ICON[it.kind] ?? ""}${it.label || "재생"}`;
      label.title = it.kind === "track" ? "사운드 트랙 — 발표 화면에서 재생 중" : "지금 장의 영상 — 발표 화면에서 재생 중";
      const track = document.createElement("div");
      track.className = "lm-track";
      track.tabIndex = 0;
      track.setAttribute("role", "slider");
      track.setAttribute("aria-label", `${it.label || "재생"} 위치`);
      const range = document.createElement("div"); range.className = "lm-range";
      const fill = document.createElement("div"); fill.className = "lm-fill";
      const head = document.createElement("div"); head.className = "lm-head";
      track.append(range, fill, head);
      const time = document.createElement("span");
      time.className = "lm-time";
      row.append(play, label, track, time);
      root.append(row);
      const r = { row, play, track, fill, head, range, time, item: it, drag: null };
      rows.set(it.key, r);
      wire(r);
    }
  }

  const bounds = (it) => ({ lo: it.start || 0, hi: Math.min(it.end ?? Infinity, it.d ?? Infinity) });
  const clampT = (it, t) => { const { lo, hi } = bounds(it); return Math.max(lo, Math.min(t, Number.isFinite(hi) ? hi - 0.05 : t)); };

  function command(r, op, t) {
    const it = r.item;
    if (!canDrive()) return;
    const now = Date.now();
    const prev = pending.get(it.key);
    const p = { sent: now, until: now + PENDING_MS, t: prev?.t ?? null, paused: prev?.paused ?? null };
    if (op === "seek") { t = clampT(it, t); p.t = t; p.sent = now; }
    if (op === "pause") { p.paused = true; p.t = view(it, cur().at).t; }
    if (op === "play") { p.paused = false; }
    pending.set(it.key, p);
    send(op, it.key, op === "seek" ? Math.round(t * 100) / 100 : undefined);
    paint();
  }
  const cur = () => current() || { at: Date.now() };

  function wire(r) {
    r.play.onclick = () => {
      const v = view(r.item, cur().at);
      command(r, v.paused ? "play" : "pause");
    };
    const timeAt = (ev) => {
      const rect = r.track.getBoundingClientRect();
      const d = r.item.d || 0;
      return Math.max(0, Math.min(1, (ev.clientX - rect.left) / (rect.width || 1))) * d;
    };
    r.track.addEventListener("pointerdown", (ev) => {
      if (!r.item.d || ev.button > 0 || !canDrive()) return;
      ev.preventDefault();
      r.track.setPointerCapture?.(ev.pointerId);
      r.row.classList.add("lm-drag");
      r.drag = clampT(r.item, timeAt(ev));
      paint();
      const move = (e2) => { r.drag = clampT(r.item, timeAt(e2)); paint(); };
      const end = (e2) => {
        r.track.removeEventListener("pointermove", move);
        r.track.removeEventListener("pointerup", end);
        r.track.removeEventListener("pointercancel", end);
        r.row.classList.remove("lm-drag");
        const t = r.drag;
        r.drag = null;
        if (e2.type === "pointerup" && t != null) command(r, "seek", t);
        else paint();
      };
      r.track.addEventListener("pointermove", move);
      r.track.addEventListener("pointerup", end);
      r.track.addEventListener("pointercancel", end);
    });
    // 키보드: 누르는 동안(자동 반복 포함)은 손잡이만 옮기고, 300ms 쉬거나 키를 떼거나 떠날 때 한 번 보낸다 —
    // 길게 누르면 초당 30번 seek가 가서 출력 영상이 덜컥거리며 훑던 것(리뷰 ④, 편집기 playbar.js와 같은 규칙).
    let keyTimer = null;
    const flushKey = () => {
      clearTimeout(keyTimer); keyTimer = null;
      const t = r.drag;
      if (t == null) return;
      r.drag = null;
      command(r, "seek", t);
    };
    r.track.addEventListener("keyup", (ev) => { if (keyTimer && /^Arrow|^Home$|^End$/.test(ev.key)) flushKey(); });
    r.track.addEventListener("blur", () => { if (keyTimer) flushKey(); });
    r.track.addEventListener("keydown", (ev) => {
      if (!r.item.d || !canDrive()) return;
      const { lo, hi } = bounds(r.item);
      const now = r.drag ?? view(r.item, cur().at).t;
      const step = ev.shiftKey ? KEY_STEP_BIG : KEY_STEP;
      let t = null;
      if (ev.key === "ArrowRight" || ev.key === "ArrowUp") t = now + step;
      else if (ev.key === "ArrowLeft" || ev.key === "ArrowDown") t = now - step;
      else if (ev.key === "Home") t = lo;
      else if (ev.key === "End") t = Number.isFinite(hi) ? hi : now;
      else if (ev.key === " " || ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); r.play.click(); return; }
      if (t == null) return;
      ev.preventDefault(); ev.stopPropagation();   // 편집기 단축키(←/→ 장 이동 등)로 새지 않게
      r.drag = clampT(r.item, t);
      paint();
      clearTimeout(keyTimer);
      keyTimer = setTimeout(flushKey, KEY_IDLE_MS);
    });
  }

  const pct = (it, t) => (it.d ? Math.max(0, Math.min(100, (t / it.d) * 100)) : 0);
  function paint() {
    const s = current();
    if (!s) return;
    const drive = canDrive();
    for (const it of s.items) {
      const r = rows.get(it.key);
      if (!r) continue;
      r.item = it;
      const v = view(it, s.at);
      const t = r.drag ?? v.t;
      const known = !!it.d;
      if (r.play._paused !== v.paused) {   // 상태가 바뀔 때만(200ms 틱마다 다시 쓰지 않는다)
        r.play._paused = v.paused;
        r.play.textContent = v.paused ? "▶" : "⏸";
        r.play.setAttribute("aria-label", v.paused ? "발표 화면에서 재생" : "발표 화면에서 멈춤");
      }
      r.play.title = drive ? (v.paused ? "발표 화면에서 재생" : "발표 화면에서 멈춤") : "검토자는 볼 수만 있습니다";
      r.play.disabled = !drive;
      r.time.textContent = known ? `${fmtTime(t)} / ${fmtTime(it.d)}` : "불러오는 중…";
      const lo = it.start || 0, hi = it.end ?? it.d ?? 0;
      r.range.style.left = pct(it, lo) + "%";
      r.range.style.width = Math.max(0, pct(it, hi) - pct(it, lo)) + "%";
      r.fill.style.left = pct(it, lo) + "%";
      r.fill.style.width = Math.max(0, pct(it, t) - pct(it, lo)) + "%";
      r.head.style.left = pct(it, t) + "%";
      r.row.classList.toggle("lm-paused", v.paused);
      r.row.classList.toggle("lm-ranged", lo > 0 || it.end != null);
      r.track.toggleAttribute("aria-disabled", !known || !drive);
      r.track.setAttribute("aria-valuemin", String(lo));
      r.track.setAttribute("aria-valuemax", String(hi));
      r.track.setAttribute("aria-valuenow", String(Math.round(t * 10) / 10));
      r.track.setAttribute("aria-valuetext", known ? `${fmtTime(t)} / ${fmtTime(it.d)}${v.paused ? " · 멈춤" : ""}` : "불러오는 중");
    }
    onUpdate();
  }

  // 지금 발표 화면의 재생 상태(보낸 값이 아직 안 돌아왔으면 그 값) — 편집기 캔버스 미리보기가 따라간다. 발표 중이 아니거나 소식이 없으면 [].
  function snapshot() {
    const s = live ? current() : null;
    if (!s) return [];
    return s.items.map((it) => ({ key: it.key, kind: it.kind, ...view(it, s.at), start: it.start || 0, end: it.end ?? null, d: it.d ?? null }));
  }

  function render() {
    const s = live ? current() : null;
    const items = s?.items || [];
    const show = items.length > 0;
    const nsig = items.map((x) => `${x.key}|${x.label}|${x.kind}`).join("\n");
    if (nsig !== sig) {
      // 대상이 바뀔 때만 다시 만든다(끄는 중·포커스를 지킨다)
      const focusKey = root.contains(document.activeElement) ? document.activeElement.closest(".lm-row")?.dataset.key : null;
      const wasPlay = document.activeElement?.classList?.contains("lm-play");
      sig = nsig;
      build(items);
      if (focusKey && rows.get(focusKey)) (wasPlay ? rows.get(focusKey).play : rows.get(focusKey).track).focus();
    }
    const n = show ? items.length : 0;
    if (root.hidden === show || n !== shown) { shown = n; root.hidden = !show; onLayout(); }   // 줄 수가 바뀌어도 높이가 바뀐다(서랍 시작)
    if (show) paint(); else onUpdate();
    if (show && !tick) tick = setInterval(() => { if (!current()) render(); else paint(); }, 200);
    else if (!show && tick) { clearInterval(tick); tick = null; }
  }

  return { onState, setLive, reset, render, snapshot };
}
