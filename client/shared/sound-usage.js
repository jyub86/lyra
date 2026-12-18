// 이 예배에서 소리가 나는 곳 — 편집기 "사운드" 탭과 순서·타일 썸네일의 스피커 표시가 같이 쓴다.
// 순수 함수(DOM 없음) — tests/sound-usage.test.js가 그대로 부른다.
//
// 소리 두 가지:
//   ① 사운드 트랙(services.tracks) — 시작~끝 슬라이드 구간. 규칙은 발표 화면(presenter.js trackWindow)과 같다:
//      시작 슬라이드가 없거나 지워졌으면 구간 없음, 끝이 없거나 지워졌으면 예배 끝까지, 끝이 시작보다 앞이면 아무 장도 없다.
//      파일(url)이 없는 트랙은 발표가 건너뛰므로 표시하지 않는다. 숨긴 장도 구간 안이면 센다(번호로 가면 보일 수 있다 — 사운드 탭엔 "숨김").
//   ② 소리를 켠 영상 — 영상 요소(muted가 아니면 발표에서 소리가 난다 · layer-renderer `!!e.muted`)
//      또는 배경 영상(muted: false일 때만 소리 · layer-renderer `bg.muted !== false`).

// 트랙이 걸친 자리 { start, end }(0부터) — 없으면 null.
export function trackWindow(t, slides) {
  const start = slides.findIndex((x) => x.id === t?.start_slide_id);
  if (start < 0) return null;
  const e = t.end_slide_id ? slides.findIndex((x) => x.id === t.end_slide_id) : slides.length - 1;
  return { start, end: e < 0 ? slides.length - 1 : e };
}

// 이 장의 영상 중 소리가 나는 것 — [{ kind: "element"|"background", url }]
export function soundVideos(slide) {
  const out = [];
  const bg = slide?.background;
  if (bg?.type === "video" && bg.url && bg.muted === false) out.push({ kind: "background", url: bg.url });
  for (const e of slide?.elements || []) {
    if (e?.type === "video" && e.url && !e.muted) out.push({ kind: "element", url: e.url });
  }
  return out;
}

// 장 id → { tracks: [트랙], videos: [영상] } — 소리가 나는 장만 담는다.
export function slideSoundMap(slides, tracks) {
  const map = new Map();
  const at = (id) => { let v = map.get(id); if (!v) { v = { tracks: [], videos: [] }; map.set(id, v); } return v; };
  for (const t of tracks || []) {
    if (!t?.url) continue;   // 파일 없는 트랙 — 발표(syncTracks)도 건너뛴다
    const w = trackWindow(t, slides);
    if (!w) continue;
    for (let i = w.start; i <= w.end; i++) at(slides[i].id).tracks.push(t);
  }
  for (const s of slides) {
    const v = soundVideos(s);
    if (v.length) at(s.id).videos.push(...v);
  }
  return map;
}

// 장 번호 범위 글자 — "3–12장" · "5장"
export function rangeText(w) {
  if (!w) return "구간 없음";
  return w.start === w.end ? `${w.start + 1}장` : `${w.start + 1}–${w.end + 1}장`;
}

// 썸네일 스피커의 풍선 도움말 — 트랙 이름 · 영상 소리
export function soundTitle(info) {
  if (!info) return "";
  const parts = [];
  for (const t of info.tracks) parts.push(`사운드 트랙 “${t.name || "이름 없음"}”`);
  if (info.videos.length) parts.push("소리 켠 영상");
  return parts.join(" · ") + " — 발표에서 소리가 납니다";
}
