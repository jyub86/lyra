// 바꾼 기록 한 줄의 글(요약) — 순수 함수(DB·시각·난수 없음). 쓸 때 한 번 만들어 edit_log에 남긴다(cloud/src/edit-log.js).
//   summarizeEdit({ tool, title, args, result, before, after }) → { cat, summary, detail, quote }
//     tool   도구 이름 · title = 그 도구의 한국어 이름(모르는 도구는 이것을 그대로 쓴다)
//     before 쓰기 **전** 장들(id → 행 — elements는 배열로 풀어 둔 것). 지운 장의 제목·고친 장의 예전 요소를 여기서 본다.
//     slides 이번 호출이 건드린 장 수(쓴 뒤에 센다)
//   cat     묶기에 쓰는 종류(같은 사람 · 같은 장 · 같은 cat · 5분 안 = 한 줄로 — 편집기가 그릴 때 묶는다)
//   summary 짧은 제목("글자 고침") · detail 한 줄 설명(≤120자) · quote [예전 글, 새 글](각 ≤40자 — 묶을 때 처음 예전 → 마지막 새 글)
// 오너 결정(2026-12-18): 바뀐 글은 앞뒤 40자까지 따다 보여도 된다.
import { outlineRow } from "../../core/tools/outline.tools.js";

export const QUOTE = 40;
export const DETAIL = 120;

const oneLine = (s) => String(s ?? "").replace(/<br\s*\/?>/gi, " ").replace(/<\/(div|p)>/gi, " ").replace(/<[^>]*>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim();
export const clip = (s, n) => { const t = String(s ?? ""); return t.length > n ? t.slice(0, n - 1) + "…" : t; };

// 요소 필드 → 무엇이 바뀌었나
const POS = new Set(["x", "y", "w", "h", "rotation", "rotate"]);
const TEXT = new Set(["text", "html"]);
const RANGE = new Set(["play_start", "play_end"]);   // 영상의 재생 구간(v4.46) — 색·글꼴이 아니다
const STYLE_NAMES = { color: "색", font: "글꼴", size: "글자 크기", weight: "굵기", align: "정렬", valign: "정렬", line_height: "줄 간격",
  opacity: "투명도", fill: "채우기 색", stroke: "테두리", stroke_width: "테두리", radius: "모서리", url: "그림", shadow: "그림자",
  italic: "기울임", underline: "밑줄", letter_spacing: "자간", verse_no_color: "절 번호 색", fit: "맞춤", effect: "효과" };
const ELEMENT_NAMES = { text: "글상자", shape: "도형", image: "그림", video: "영상", bible: "성경", hymn: "찬송", reading: "교독문" };

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const textOf = (e) => (e && e.type === "text" ? oneLine(e.html ?? e.text) : "");

// 예전 요소 배열과 새 배열을 견준다 → { text:[old,new]|null, move, style:Set, content, added:[type], removed:[type] }
export function diffElements(oldEls = [], newEls = []) {
  const out = { text: null, move: false, range: false, style: new Set(), content: false, added: [], removed: [] };
  const n = Math.min(oldEls.length, newEls.length);
  // 개수가 다르면 앞에서부터 짝지은 뒤 남는 것을 더함·지움으로 본다(요소에 id가 없다 — 편집기는 순서를 지킨다).
  for (let i = 0; i < n; i++) {
    const a = oldEls[i] || {}, b = newEls[i] || {};
    if (a.type !== b.type) { out.removed.push(a.type); out.added.push(b.type); continue; }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (same(a[k], b[k])) continue;
      if (TEXT.has(k)) {
        const ta = textOf(a), tb = textOf(b);
        if (ta !== tb && !out.text) out.text = [ta, tb];
        else if (ta === tb && !out.text) { /* 같은 글을 다른 모양으로(굵게·줄바꿈) — 서식으로 본다 */ out.style.add("서식"); }
      } else if (POS.has(k)) out.move = true;
      else if (RANGE.has(k)) out.range = true;
      else if (k === "content" || k === "params" || k === "field" || k === "bind") out.content = true;
      else out.style.add(STYLE_NAMES[k] || "서식");
    }
  }
  for (let i = n; i < oldEls.length; i++) out.removed.push(oldEls[i]?.type);
  for (let i = n; i < newEls.length; i++) out.added.push(newEls[i]?.type);
  return out;
}

const countBy = (types) => {
  const m = new Map();
  for (const t of types) m.set(ELEMENT_NAMES[t] || "요소", (m.get(ELEMENT_NAMES[t] || "요소") || 0) + 1);
  return [...m].map(([k, v]) => (v > 1 ? `${k} ${v}개` : k)).join(" · ");
};

// 요소 비교 → 줄 글. 아무것도 안 바뀌었으면 "그대로 저장".
export function describeElements(oldEls, newEls) {
  const d = diffElements(oldEls, newEls);
  const parts = [], cats = [], details = [];
  let quote = null;
  if (d.text) {
    parts.push("글자 고침"); cats.push("text");
    quote = [clip(d.text[0], QUOTE), clip(d.text[1], QUOTE)];
    details.push(`“${quote[0]}” → “${quote[1]}”`);
  }
  if (d.content) { parts.push("본문 바꿈"); cats.push("content"); }
  if (d.move) { parts.push("위치·크기 바꿈"); cats.push("move"); }
  if (d.range) { parts.push("재생 구간 바꿈"); cats.push("range"); }
  if (d.style.size) {
    parts.push("색·글꼴 바꿈"); cats.push("style");
    details.push([...d.style].join(" · "));
  }
  if (d.added.length) { parts.push("요소 더함"); cats.push("add-el"); details.push(`더함: ${countBy(d.added)}`); }
  if (d.removed.length) { parts.push("요소 지움"); cats.push("rm-el"); details.push(`지움: ${countBy(d.removed)}`); }
  if (!parts.length) return { cat: "same", summary: "그대로 저장", detail: "", quote: null };
  return { cat: cats.join("+"), summary: parts.join(" · "), detail: clip(details.join(" · "), DETAIL), quote };
}

const titleOf = (s) => (s ? outlineRow(s).title : null);
const n장 = (n) => (n > 1 ? ` ${n}장` : "");
const bgName = (bg) => (!bg ? "테마 기본" : bg.type === "video" ? "영상" : bg.type === "image" ? "그림" : bg.type === "gradient" ? "그라데이션" : bg.type === "color" ? "단색" : bg.type || "");
const PATCH_NAMES = { ...STYLE_NAMES, x: "위치", y: "위치", w: "크기", h: "크기", text: "글자", html: "글자", play_start: "재생 구간", play_end: "재생 구간" };

// 지운 장들의 제목 한 줄: “제목” 외 n장
function namedSlides(rows, n = rows.length) {
  const first = rows.map(titleOf).find(Boolean);
  if (!first) return n > 1 ? `${n}장` : "";
  return `“${clip(first, QUOTE)}”${n > 1 ? ` 외 ${n - 1}장` : ""}`;
}

export function summarizeEdit({ tool, title = null, args = {}, result = {}, before = new Map(), slides = 0 } = {}) {
  const rows = [...before.values()];
  const R = (cat, summary, detail = "", quote = null) => ({ cat, summary, detail: clip(detail || "", DETAIL), quote });
  switch (tool) {
    case "set_slide_elements": {
      const old = before.get(args.slide_id);
      return old ? describeElements(old.elements, args.elements) : R("elements", "요소 고침");
    }
    case "update_slide": {
      const f = args.fields || {}, old = before.get(args.slide_id);
      if (f.elements && old) {
        const d = describeElements(old.elements, f.elements);
        if (Object.keys(f).length === 1) return d;
      }
      const parts = [];
      if (f.elements) parts.push("요소");
      if ("background" in f) parts.push("배경");
      if ("transition" in f) parts.push("전환");
      if ("hidden" in f) parts.push(f.hidden ? "숨김" : "보임");
      return R("slide", "장 고침", parts.join(" · "));
    }
    case "set_slide_hidden": {
      const n = args.slide_ids?.length || 1;
      return R(args.hidden ? "hide" : "show", (args.hidden ? "발표에서 숨김" : "다시 보이게") + n장(n), n === 1 ? namedSlides(rows) : "");
    }
    case "set_slide_background":
    case "set_video_background": {
      const n = args.slide_ids?.length || 1;
      const bg = tool === "set_video_background" ? { type: "video" } : args.background;
      return R("bg", "배경 바꿈" + n장(n), bgName(bg));
    }
    case "remove_slide": {
      const n = args.slide_ids?.length || 1;
      return R("delete", "장 지움" + n장(n), namedSlides(rows, n));
    }
    case "reorder_slides": return R("order", "순서 바꿈", result?.moved ? `${result.moved}장 자리 바뀜` : "");
    case "update_elements": {
      const keys = [...new Set(Object.keys(args.patch || {}).map((k) => PATCH_NAMES[k] || "서식"))];
      return R("batch", "같은 요소 함께 고침" + n장(result?.changed || slides), keys.join(" · "));
    }
    case "remove_elements": return R("batch", "같은 요소 함께 지움" + n장(result?.changed || slides));
    case "add_element_to_slides": return R("batch", "요소 더함" + n장(result?.changed || slides), ELEMENT_NAMES[args.element?.type] || "");
    case "copy_slide_style": return R("batch", "서식 복사" + n장(result?.slides || slides));
    case "restore_slides": return R("undo", "실행 취소·다시 실행" + n장(slides));
    case "set_service_slides": return R("batch", "장 전체 바꿈", `${(args.slides || []).length}장`);
    case "add_slide": return R("add", "장 더함");
    case "add_image_slides": return R("add", "장 더함" + n장(result?.slide_ids?.length || 0), "그림 장");
    case "apply_template": case "add_bible_slides": case "add_hymn_slides": case "add_reading_slides": case "add_praise_slides":
    case "add_song_slides": case "add_announcement_slide": case "add_bible_ref_slides": case "add_library_slides": {
      const n = result?.slide_ids?.length || slides;
      return R("add", "장 더함" + n장(n), tool === "apply_template" ? "" : title || "");
    }
    case "create_service": return R("service", "예배 만듦", clip(args.title || "", QUOTE));
    case "duplicate_service": return R("service", "예배 복제해 만듦");
    case "import_service": return R("service", "예배 가져와 만듦");
    case "build_weekly_service": return R("service", "주보로 이번 주 예배 만듦", "Base 예배를 본떠 만듦");
    case "delete_service": return R("service", "예배 지움");
    case "update_service": return R("service", "예배 정보 바꿈", Object.keys(args.fields || {}).map((k) => ({ title: "제목", date: "날짜", worship_part: "부", theme_id: "테마", transition: "전환" }[k] || k)).join(" · "));
    case "set_service_theme": return R("service", "테마 바꿈");
    case "set_service_transition": return R("service", "전환 효과 바꿈", { none: "없음", fade: "페이드", slide: "밀기" }[args.transition] || "");
    case "add_track": return R("track", "사운드 트랙 더함", clip(args.name || "", QUOTE));
    case "update_track": return R("track", "사운드 트랙 고침");
    case "remove_track": return R("track", "사운드 트랙 뺌");
    case "restore_slide_version": return R("restore", "이 때로 되돌림", args.label ? clip(args.label, DETAIL) : "");
    case "undelete_slides": return R("restore", "지운 장 되살림" + n장(slides));
    case "restore_snapshot_as_service": return R("service", "스냅샷에서 새 예배로 되살림", clip(args.label || "", DETAIL));
    default: return R(tool, title || tool);
  }
}

// 누가 했나 → 기록 줄의 종류: 사람 · AI(원격 MCP로 사람이) · 자동화(서비스 토큰 — 주보 자동화)
export function editKind(actor) {
  if (!actor || typeof actor !== "object") return "person";
  if (actor.kind === "bot") return "auto";
  if (actor.via === "mcp") return "ai";
  return "person";
}
