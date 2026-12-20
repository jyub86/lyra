// 영상·음원의 "파일 안 재생 구간" — play_start · play_end(초).
// 영상 요소(elements[].type === "video")와 사운드 트랙(services.tracks[])이 같은 필드를 쓴다.
//   · 없으면(예전 예배) 아무것도 하지 않는다 — 예전 재생 그대로.
//   · 시작 = 처음 재생할 때 그 지점부터. 끝 = 그 지점에서 파일 끝처럼 멈춘다(영상은 마지막 장면을 그대로 둔다).
//   · 반복이면 끝(또는 파일 끝)에서 시작 지점으로 돌아간다.
// 발표 화면·편집 미리보기가 같이 쓴다(화면에 아무것도 그리지 않는다 — 크로마키 출력).

export function playRange(o) {
  const s = Number(o?.play_start), e = Number(o?.play_end);
  const start = Number.isFinite(s) && s > 0 ? s : 0;
  const end = Number.isFinite(e) && e > start ? e : null;
  return { start, end };
}

export function hasPlayRange(o) {
  const r = playRange(o);
  return r.start > 0 || r.end != null;
}

// media(<video>/<audio>)에 구간을 건다. 다시 불러도 된다(설정만 바뀐다).
// opts.loop = 구간 안에서 반복 · opts.onFinish = 반복 없이 끝에 닿았을 때
export function applyPlayRange(media, cfg, opts = {}) {
  if (!media) return;
  if (!hasPlayRange(cfg)) {   // 구간이 없어졌으면 예전 그대로(반복은 브라우저에 맡긴다)
    if (media._range) { media._range = null; media.loop = !!opts.loop; }
    return;
  }
  const r = playRange(cfg);
  media._range = { ...r, loop: !!opts.loop, onFinish: opts.onFinish || null };
  media.loop = false;   // 파일 끝에서 0초로 돌아가지 않게 — 시작 지점으로는 직접 돌린다
  fitToDuration(media);
  if (media._rangeBound) return;
  media._rangeBound = true;

  const toStart = () => { try { media.currentTime = media._range?.start || 0; } catch {} };
  const atEnd = () => {
    const g = media._range;
    if (!g) return;
    if (g.loop) { toStart(); media.play?.().catch(() => {}); return; }
    media.pause();
    g.onFinish?.(media);
  };
  const check = () => {
    const g = media._range;
    if (!g || g.end == null || media.paused) return;
    if (media.currentTime >= g.end - 0.02) atEnd();
  };
  const first = () => {
    fitToDuration(media);
    if (media._rangeStarted || !media._range) return;
    media._rangeStarted = true;
    const g = media._range;
    if (media.currentTime < g.start - 0.05 || (g.end != null && media.currentTime >= g.end)) toStart();
  };
  if (media.readyState >= 1) first();
  else media.addEventListener("loadedmetadata", first, { once: true });
  // timeupdate는 4번/초쯤이라 끝이 0.25초까지 넘친다 → 재생 중에만 짧은 주기로 본다
  let timer = null;
  media.addEventListener("playing", () => { clearInterval(timer); timer = setInterval(check, 40); });
  media.addEventListener("pause", () => { clearInterval(timer); timer = null; });
  media.addEventListener("emptied", () => { clearInterval(timer); timer = null; });
  media.addEventListener("durationchange", () => fitToDuration(media));
  media.addEventListener("timeupdate", check);
  media.addEventListener("ended", () => { if (media._range) atEnd(); });
}

// 파일 길이를 알면 구간을 맞춘다. 시작이 파일 끝(또는 그 뒤)이면 구간을 버리고 예전처럼 튼다 —
// 매주 같은 요소에 더 짧은 새 파일을 올렸을 때 Chromium이 1초에 12번씩 seek·ended를 되풀이하던 것.
// 끝이 파일 길이 이상이면 "파일 끝"으로 본다.
function fitToDuration(media) {
  const g = media._range, d = media.duration;
  if (!g || !Number.isFinite(d) || d <= 0) return;
  if (g.start >= d - 0.1) { media._range = null; media.loop = g.loop; return; }
  if (g.end != null && g.end >= d) g.end = null;
}

// 처음부터 다시(발표 화면의 사운드 트랙이 구간에 들어올 때)
export function seekToRangeStart(media) {
  const g = media?._range;
  if (!g) return;
  try { media.currentTime = g.start; } catch {}
}

export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "–:––";
  const t = Math.round(sec * 10) / 10;   // 먼저 반올림한다(9.96초가 "0:010.0"이 되지 않게)
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}
