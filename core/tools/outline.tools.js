// 예배를 나눠서 읽는 도구 — get_service_outline · get_slides (설계 3.7.4, 7.1 ⑤).
//
// 왜: get_service는 예배 하나를 통째로(실측 185장 = 142KB) 돌려준다. LLM 도구 결과 한도
// (claude.ai 약 15만 자, Claude Code 5만 자에서 파일로 빠짐)에 걸린다. 그래서
//   ① 먼저 outline으로 장 목록(장마다 한 줄)을 보고 → ② 필요한 장만 get_slides로 원본을 읽는다.
// get_service는 그대로 둔다(편집기·CLI가 쓴다). MCP 어댑터는 10만 자가 넘는 결과를 잘라
// "outline·get_slides를 쓰라"고 안내한다(core/mcp-core.js).
//
// 런타임 중립: DB 어댑터만 쓴다.
import { register } from "./registry.js";
import { parseSlide } from "./_helpers.js";

const PREVIEW = 60;     // 글자 미리보기 길이(설계: 60자)
const TITLE = 40;       // 장 제목 길이
const MAX_SLIDES = 100; // get_slides 한 번에 돌려주는 최대 장수(약 770B/장 → 10만 자 아래)

const oneLine = (s) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// 요소 하나가 화면에 그리는 글자(대략). 콘텐츠 요소(성경·찬송·교독문)는 가져온 스냅샷에서 꺼낸다.
function elementText(e) {
  if (!e) return "";
  if (e.type === "text") return oneLine(e.text ?? e.html);
  const c = e.content;
  if (!c) return "";
  const f = e.field || "all";
  if (e.type === "bible") {
    const body = (c.verses || []).map((v) => v.text).join(" ");
    return oneLine(f === "ref" ? c.ref : f === "text" ? body : `${c.ref ?? ""} ${body}`);
  }
  if (e.type === "hymn") {
    const lyrics = (c.lines || []).join(" ");
    if (f === "title") return oneLine(c.number ? `${c.number}장 ${c.title ?? ""}` : c.title);
    if (f === "label") return oneLine(c.label);
    return oneLine(f === "lyrics" ? lyrics : `${c.title ?? ""} ${lyrics}`);
  }
  if (e.type === "reading") {
    const segs = c.segments || [];
    const body = segs.map((s) => s.text).join(" ");
    if (f === "leader" || f === "congregation" || f === "unison") return oneLine(segs.filter((s) => s.role === f).map((s) => s.text).join(" "));
    return oneLine(f === "title" ? c.title : f === "body" ? body : `${c.title ?? ""} ${body}`);
  }
  return "";
}

// 장 한 줄 요약. title = 가장 큰 글자(size)로 그린 요소의 글자 — 순서 구분 장이면 그 순서 이름이다.
// (판단은 하지 않는다: "가장 큰 글자"라는 결정적 규칙만. 어떤 순서인지 해석은 호출자가 한다)
export function outlineRow(s) {
  const els = s.elements || [];
  const texts = els.map((e) => ({ e, t: elementText(e) })).filter((x) => x.t);
  let top = null;
  for (const x of texts) if (!top || (x.e.size || 0) > (top.e.size || 0)) top = x;
  return {
    position: s.position,
    id: s.id,
    rev: s.rev ?? null,
    hidden: !!s.hidden,
    title: top ? clip(top.t, TITLE) : null,
    kinds: [...new Set(els.map((e) => e.type))],
    text: clip(texts.map((x) => x.t).join(" / "), PREVIEW),
    background: s.background?.type ?? null,
  };
}

function serviceRow(db, service_id) {
  const svc = db.query("SELECT * FROM services WHERE id = ?").get(service_id);
  if (!svc) throw new Error(`unknown service: ${service_id}`);
  return svc;
}

register({
  name: "get_service_outline",
  title: "예배 장 목록(요약)",
  access: "read",
  description: "예배 하나를 장마다 한 줄로 요약해 돌려준다: id·순번·rev·숨김·제목(가장 큰 글자)·요소 종류·글자 미리보기(60자)·배경 종류. " +
    "get_service보다 훨씬 작다(수십 KB 이하). 예배를 고치기 전에 먼저 이걸로 그라운딩하고, 원본이 필요한 장만 get_slides로 읽는다.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string", description: "대상 Service ID" } },
    required: ["service_id"],
  },
  handler: ({ service_id }, { db }) => {
    const svc = serviceRow(db, service_id);
    const rows = db.query("SELECT * FROM slides WHERE service_id = ? ORDER BY position").all(service_id).map(parseSlide);
    let tracks = 0;
    try { tracks = (JSON.parse(svc.tracks || "[]") || []).length; } catch {}
    return {
      service_id: svc.id, title: svc.title, date: svc.date, worship_part: svc.worship_part,
      rev: svc.rev ?? null, theme_id: svc.theme_id, transition: svc.transition || "none",
      total: rows.length, hidden: rows.filter((r) => r.hidden).length, tracks,
      slides: rows.map(outlineRow),
    };
  },
});

register({
  name: "get_slides",
  title: "슬라이드 원본 나눠 읽기",
  access: "read",
  description: "예배의 슬라이드 원본(배경·요소 전체 JSON)을 나눠서 돌려준다. slide_ids를 주면 그 장들만(예배 순서대로 · 없는 id는 missing), " +
    `아니면 offset부터 limit장(기본 30, 최대 ${MAX_SLIDES}). 다음 쪽이 있으면 next_offset을 준다. 장 목록은 get_service_outline으로 먼저 본다.`,
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string", description: "대상 Service ID" },
      slide_ids: { type: "array", items: { type: "string" }, description: `이 장들만(최대 ${MAX_SLIDES}개). 주면 offset·limit는 무시` },
      offset: { type: "integer", default: 0, description: "0부터 시작하는 순번" },
      limit: { type: "integer", default: 30, description: `가져올 장수(최대 ${MAX_SLIDES})` },
    },
    required: ["service_id"],
  },
  handler: ({ service_id, slide_ids, offset = 0, limit = 30 }, { db }) => {
    serviceRow(db, service_id);
    if (slide_ids?.length) {
      if (slide_ids.length > MAX_SLIDES) throw new Error(`slide_ids는 한 번에 ${MAX_SLIDES}개까지입니다`);
      // 그 장들만 하나씩 읽는다(행 읽기 = 장수). 예배 전체를 훑으면 185장 예배에서 한 장을 받아도 행 읽기 185다 —
      // 편집기·발표 화면이 "changed" 알림을 받을 때마다 바뀐 장만 이걸로 받는다(core/lib/changes.js).
      const q = db.query("SELECT * FROM slides WHERE id = ?");
      const slides = [...new Set(slide_ids)].map((id) => q.get(id)).filter((r) => r && r.service_id === service_id)
        .sort((a, b) => a.position - b.position).map(parseSlide);
      const found = new Set(slides.map((s) => s.id));
      return { service_id, slides, missing: slide_ids.filter((id) => !found.has(id)) };
    }
    const all = db.query("SELECT * FROM slides WHERE service_id = ? ORDER BY position").all(service_id);
    const from = Math.max(0, offset | 0);
    const n = Math.min(MAX_SLIDES, Math.max(1, limit | 0));
    const slides = all.slice(from, from + n).map(parseSlide);
    const next = from + n < all.length ? from + n : null;
    return { service_id, total: all.length, offset: from, limit: n, next_offset: next, slides };
  },
});
