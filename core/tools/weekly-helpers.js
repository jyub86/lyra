// 주보 조립(weekly.tools.js 통합 순서 · weekly-part.js 1부/2부)이 같이 쓰는 작은 도우미 — 순서 슬라이드 알아보기 · 글자 바꾸기.
// 런타임 중립. (weekly.tools.js에서 그대로 옮겼다 — 동작은 tests/weekly-regression.js가 지킨다)
import { get } from "./registry.js";
import { validate } from "../lib/validate.js";

// 순서(구분) 슬라이드 = 큰 글씨(size ≥ 7) 가운데정렬 텍스트가 있는 장. 가사·본문·광고 등 내용 슬라이드는
// 최대 5 수준이라 확실히 갈린다. 요소 '종류'가 아니라 이 기준이라 악보 이미지 → 가사 같은 구성 변화에도 버틴다.
export const SECTION_MIN_SIZE = 7;
export function sectionTitleEl(slide) {
  return (slide.elements || []).find(
    (e) => e.type === "text" && e.text && e.align === "center" && (e.size || 0) >= SECTION_MIN_SIZE
  );
}
export const isSection = (slide) => !!sectionTitleEl(slide);
export function titleOf(slide) {
  const el = sectionTitleEl(slide);
  return el ? el.text.replace(/\s+/g, "") : null;
}
// 텍스트 교체 시 html(부분 서식)은 지운다 — 렌더러가 html을 우선하기 때문
export function setText(el, next, where) {
  if (!el) throw new Error(`'${where}' 슬라이드에서 바꿀 글자 요소를 찾지 못했습니다 — Base 구조가 바뀌었는지 확인하세요.`);
  el.text = next;
  delete el.html;
}
// 슬라이드 안에서 '작은 글씨' 텍스트(=캡션/부제) 요소들
export function captionEls(elements) {
  const t = (elements || []).filter((e) => e.type === "text");
  const max = Math.max(...t.map((e) => e.size || 0));
  return t.filter((e) => (e.size || 0) < max);
}
export function biggestText(elements, where) {
  const t = (elements || []).filter((e) => e.type === "text");
  if (!t.length) throw new Error(`'${where}' 슬라이드에 글자 요소가 없습니다 — Base 구조가 바뀌었는지 확인하세요.`);
  return t.reduce((a, b) => ((b.size || 0) > (a.size || 0) ? b : a));
}
export function kdate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${y}年 ${m}月 ${d}日`;
}
// 순서 슬라이드 제목: 새찬송가면 "찬송 NN장", 번호 없는 곡이면 주보처럼 "찬송"
export const hymnLabel = (h) => (h.number ? `찬송 ${h.number}장` : "찬송");
export const BASE_BROKEN = "Base 구조가 바뀌었는지 확인하세요(get_service_snapshots로 최근 스냅샷과 비교).";

// 콘텐츠 도구(add_*_slides)가 apply_template에 넘기는 것과 **같은** params — 기본값까지 그 도구의 스키마에서 채운다.
export function toolParams(name, args) {
  const { value } = validate(get(name).input_schema, { service_id: "-", ...args });
  const { service_id, ...params } = value;
  return params;
}
