// 플레이바 — 영상 요소·사운드 트랙의 파일 안 재생 구간(play_start · play_end)을 정한다. 편집기 전용(발표 출력엔 없다).
//   [▶] 0:12.3 / 3:45.0   ───[■■■■■●■■■]───   (시작 손잡이 · 재생 위치 · 끝 손잡이)
//   [현재 위치를 시작으로] [현재 위치를 끝으로] [구간 초기화]
// 마우스·손가락 모두 포인터 이벤트로. 손잡이는 키보드(←/→ 0.5초 · Shift 5초)도 — 키는 바만 다시 그리고 잠깐 멈추거나(KEY_COMMIT_MS)
// 손잡이를 떠날 때 한 번 저장한다. 저장하면 패널이 다시 그려지므로 부르는 쪽이 fkey(손잡이의 data-fkey)로 포커스를 되돌린다.
// media(<audio>/<video>)는 부르는 쪽이 만들어 넘긴다 — 패널을 다시 그려도 같은 요소를 다시 붙이면 미리듣기가 끊기지 않는다.
import { playRange, fmtTime } from "/shared/media-range.js";

const MIN_GAP = 0.2;   // 시작과 끝 사이 최소 간격(초)
const KEY_COMMIT_MS = 400;

// ranged:false = 구간 없이 ▶/⏸ + 위치 막대만(배경 영상 미리 듣기 — 배경엔 재생 구간이 없다)
export function createPlayBar({ media, range, onChange, onPlay, label = "재생 구간", fkey = null, ranged = true }) {
  let { start, end } = ranged ? playRange(range) : { start: 0, end: null };   // end null = 파일 끝
  const root = document.createElement("div");
  root.className = "playbar";
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", label);

  const top = document.createElement("div");
  top.className = "pb-top";
  const play = document.createElement("button");
  play.type = "button"; play.className = "mini pb-play";
  const time = document.createElement("span");
  time.className = "pb-time";
  top.append(play, time);

  const track = document.createElement("div");
  track.className = "pb-track";
  const sel = document.createElement("div"); sel.className = "pb-sel";
  const head = document.createElement("div"); head.className = "pb-head";
  const hS = handle("pb-h pb-hs", "구간 시작");
  const hE = handle("pb-h pb-he", "구간 끝");
  if (fkey) { hS.dataset.fkey = `${fkey}:start`; hE.dataset.fkey = `${fkey}:end`; }
  track.append(sel, head, hS, hE);

  const acts = document.createElement("div");
  acts.className = "pb-acts";
  // 지금 위치가 끝 뒤면 끝을 지운다(파일 끝까지) · 시작 앞이면 시작을 지운다(처음부터) — 0.2초짜리 구간이 되지 않게
  const bS = btn("현재 위치를 시작으로", () => { const c = cur(); setRange(c, end != null && c >= end - MIN_GAP ? null : end, "start"); });
  const bE = btn("현재 위치를 끝으로", () => { const c = cur(); setRange(c <= start + MIN_GAP ? 0 : start, c, "end"); });
  const bR = btn("구간 초기화", () => setRange(0, null, true));
  bR.classList.add("pb-reset");
  const info = document.createElement("span");
  info.className = "pb-info muted";
  acts.append(bS, bE, bR, info);
  root.append(top, track, acts);
  if (!ranged) { root.classList.add("pb-plain"); sel.hidden = hS.hidden = hE.hidden = acts.hidden = true; }

  function handle(cls, name) {
    const h = document.createElement("div");
    h.className = cls; h.tabIndex = 0;
    h.setAttribute("role", "slider"); h.setAttribute("aria-label", name);
    return h;
  }
  function btn(text, fn) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "mini"; b.textContent = text; b.onclick = fn;
    return b;
  }

  const dur = () => (Number.isFinite(media.duration) && media.duration > 0 ? media.duration : 0);
  const cur = () => media.currentTime || 0;
  const endOr = () => (end == null ? dur() : end);
  const pct = (t) => (dur() ? Math.max(0, Math.min(100, (t / dur()) * 100)) : 0);

  function draw() {
    const d = dur();
    root.classList.toggle("pb-loading", !d);
    if (play._paused !== media.paused) {   // 상태가 바뀔 때만(timeupdate마다 글자·이름을 다시 쓰지 않는다 — 화면 읽기·깜빡임)
      play._paused = media.paused;
      play.textContent = media.paused ? "▶" : "⏸";
      play.setAttribute("aria-label", media.paused ? "미리 재생" : "멈춤");
    }
    time.textContent = d ? `${fmtTime(cur())} / ${fmtTime(d)}` : "불러오는 중…";
    const e = endOr();
    sel.style.left = pct(start) + "%";
    sel.style.width = Math.max(0, pct(e) - pct(start)) + "%";
    hS.style.left = pct(start) + "%";
    hE.style.left = pct(e) + "%";
    head.style.left = pct(cur()) + "%";
    hS.setAttribute("aria-valuetext", fmtTime(start)); hE.setAttribute("aria-valuetext", fmtTime(e));
    const whole = start <= 0 && end == null;
    info.textContent = whole ? "처음부터 끝까지" : `${fmtTime(start)} – ${end == null ? "파일 끝" : fmtTime(end)}`;
    bR.disabled = whole;
    for (const b of [bS, bE, hS, hE]) b.toggleAttribute("aria-disabled", !d);
    bS.disabled = bE.disabled = !d;
  }

  // 저장값으로 바꾼다. 끝이 파일 끝과 거의 같으면 "파일 끝"(null)으로 둔다.
  function setRange(s, e, commit) {
    const d = dur();
    s = Math.max(0, Math.round((s || 0) * 10) / 10);
    if (e != null) e = Math.round(e * 10) / 10;
    if (e != null && d && e >= d - 0.05) e = null;
    if (e != null && e < s + MIN_GAP) {   // 순서가 뒤집히면 다른 쪽을 밀어 낸다
      if (commit === "start") e = Math.min(d || Infinity, s + MIN_GAP);
      else s = Math.max(0, e - MIN_GAP);
    }
    start = s; end = e;
    draw();
    if (commit) { clearTimeout(keyT); keyT = null; onChange?.({ play_start: start > 0 ? start : null, play_end: end }); }
  }
  let keyT = null;   // 키로 옮긴 뒤 아직 저장 안 한 것
  const flushKeys = () => { if (keyT) setRange(start, end, true); };

  play.onclick = () => {
    if (media.paused) {
      if (cur() < start || cur() >= endOr() - 0.05) media.currentTime = start;
      onPlay?.(media);
      media.play().catch(() => {});
    } else media.pause();
  };

  // 끌기 — 손잡이는 구간, 나머지 자리는 재생 위치
  const timeAt = (ev) => {
    const r = track.getBoundingClientRect();
    return Math.max(0, Math.min(1, (ev.clientX - r.left) / (r.width || 1))) * dur();
  };
  track.addEventListener("pointerdown", (ev) => {
    if (!dur() || ev.button > 0) return;
    ev.preventDefault();
    const which = !ranged ? "seek" : ev.target === hS ? "start" : ev.target === hE ? "end" : "seek";
    track.setPointerCapture?.(ev.pointerId);
    root.classList.add("pb-drag");
    const move = (e2) => {
      const t = timeAt(e2);
      if (which === "seek") { media.currentTime = t; draw(); return; }
      if (which === "start") { start = Math.min(t, endOr() - MIN_GAP); start = Math.max(0, start); }
      else { end = Math.max(t, start + MIN_GAP); }
      media.currentTime = which === "start" ? start : end;   // 끄는 자리의 장면·소리를 바로 보이게
      draw();
    };
    move(ev);
    const up = () => {
      track.removeEventListener("pointermove", move);
      track.removeEventListener("pointerup", up);
      track.removeEventListener("pointercancel", up);
      root.classList.remove("pb-drag");
      if (which !== "seek") setRange(start, end, which);
    };
    track.addEventListener("pointermove", move);
    track.addEventListener("pointerup", up);
    track.addEventListener("pointercancel", up);
  });
  for (const [h, which] of [[hS, "start"], [hE, "end"]]) {
    h.addEventListener("keydown", (ev) => {
      if (!dur() || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
      ev.preventDefault(); ev.stopPropagation();
      const step = ev.shiftKey ? 5 : 0.5;
      const base = which === "start" ? start : endOr();
      const t = ev.key === "Home" ? 0 : ev.key === "End" ? dur() : base + (ev.key === "ArrowRight" ? step : -step);
      if (which === "start") setRange(Math.min(t, endOr() - MIN_GAP), end, false);
      else setRange(start, Math.max(t, start + MIN_GAP), false);
      media.currentTime = which === "start" ? start : endOr();
      clearTimeout(keyT); keyT = setTimeout(flushKeys, KEY_COMMIT_MS);
    });
    h.addEventListener("blur", flushKeys);
  }

  // 미리 재생은 구간 끝에서 멈춘다(구간 밖을 끌어 찾는 건 자유)
  const onTime = () => {
    if (!media.paused && end != null && media.currentTime >= end && media._pbFrom != null && media._pbFrom < end) media.pause();
    draw();
  };
  const onPlayEv = () => { media._pbFrom = cur(); draw(); };
  for (const [ev, fn] of [["timeupdate", onTime], ["play", onPlayEv], ["pause", draw], ["loadedmetadata", draw], ["durationchange", draw], ["seeked", draw]]) {
    media.addEventListener(ev, fn);
  }
  // 패널을 다시 그리면 예전 바는 버려진다 — 그 바의 듣기를 떼어 같은 media에 바가 쌓이지 않게
  const prev = media._pbDetach; media._pbDetach = () => {
    for (const [ev, fn] of [["timeupdate", onTime], ["play", onPlayEv], ["pause", draw], ["loadedmetadata", draw], ["durationchange", draw], ["seeked", draw]]) media.removeEventListener(ev, fn);
  };
  prev?.();
  if (media.preload === "none" || !media.preload) media.preload = "metadata";
  draw();
  return root;
}
