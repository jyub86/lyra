// 슬라이드끼리 "같은 역할"의 요소를 짝짓는 키.
// 여기 한 곳에만 둔다 — 서식 복사(copy_slide_style)와 일괄 편집(update_elements)이
// 같은 규칙으로 짝지어야 "복사는 됐는데 일괄 수정은 다른 걸 건드리는" 사고가 없다.
//
//   bind:<name>            가사·제목처럼 템플릿이 채우는 텍스트 (가장 확실한 신호)
//   content:<type>:<field> 성경 본문/참조, 찬송 가사, 교독문 역할별
//   type:<type>:<n>        나머지는 종류별 등장 순서 (도형 1번째, 이미지 1번째 …)
//
// 순서 기반(type:…)은 슬라이드마다 요소를 넣은 순서가 같아야 맞는다. 템플릿으로 만든
// 슬라이드는 순서가 같으므로 잘 맞고, 손으로 제각각 만든 장은 어긋날 수 있다 —
// 그래서 도구가 "몇 장에서 찾았는지"를 항상 돌려준다(짝이 없으면 안 건드린다).
export const CONTENT_TYPES = new Set(["bible", "hymn", "reading"]);

export function matchKeys(els) {
  const seen = {};
  return (els || []).map((e) => {
    if (e.type === "text" && e.bind) return `bind:${e.bind}`;
    if (CONTENT_TYPES.has(e.type)) return `content:${e.type}:${e.field || "all"}`;
    const n = (seen[e.type] = (seen[e.type] || 0) + 1);
    return `type:${e.type}:${n}`;
  });
}

const TYPE_LABEL = {
  text: "텍스트", shape: "도형", image: "이미지", video: "영상",
  bible: "성경", hymn: "찬송", reading: "교독문",
};
const FIELD_LABEL = {
  all: "전체", text: "본문", ref: "장절", lyrics: "가사", title: "제목",
  leader: "인도자", congregation: "회중", unison: "다같이",
};

// 사람이 읽는 이름. UI 목록과 CLI 출력에 같이 쓴다.
export function keyLabel(key) {
  const [kind, a, b] = key.split(":");
  if (kind === "bind") return `${a} (템플릿 칸)`;
  if (kind === "content") return `${TYPE_LABEL[a] || a} ${FIELD_LABEL[b] || b}`;
  return `${TYPE_LABEL[a] || a} ${b}번째`;
}

// ── 짝지은 요소에 적용하기 — 서버 도구와 편집기가 **같은 함수**를 쓴다 ─────────────────────────
// 편집기는 서버 답을 기다리지 않고 화면에 먼저 그린다(여러 장 한 번에 고치기·서식 복사). 서버가 돌려준
// rev가 "내가 본 rev + 1"이면 그 사이 아무도 안 고친 것이므로 서버 결과 = 이 함수의 결과다(다시 읽지 않는다).
// 규칙이 둘로 갈라지면 화면과 저장된 내용이 달라진다 — 그래서 여기 한 곳에만 둔다.

// 서식(디자인)으로 취급하는 필드 — 내용은 건드리지 않고 이것만 덮어쓴다(copy_slide_style · apply_template style).
export const STYLE_FIELDS = ["font", "size", "color", "align", "valign", "weight",
  "line_height", "x", "y", "w", "h", "opacity"];

// update_elements: key가 같은 요소에 patch의 필드만 덮어쓴다(값 null = 그 필드 삭제).
// → { elements, hits } — hits = 짝이 맞은 요소 수(0이면 그 장은 쓰지 않는다).
export function patchElements(els, key, patch) {
  const keys = matchKeys(els || []);
  let hits = 0;
  const elements = (els || []).map((e, i) => {
    if (keys[i] !== key) return e;
    hits++;
    const out = { ...e };
    for (const [k, v] of Object.entries(patch || {})) {
      if (v === null) delete out[k]; else out[k] = v;
    }
    // 내용 요소의 굳은 html은 렌더러가 우선하므로, 서식을 바꿨는데 화면이 안 변하는
    // 일이 없도록 떼어낸다(인라인 편집이 남긴 흔적 — v4.13과 같은 이유).
    if (out.html && !("html" in (patch || {}))) delete out.html;
    return out;
  });
  return { elements, hits };
}

// copy_slide_style: 원본의 "역할 → 서식"을 대상의 같은 역할 요소에 입힌다(짝 없는 요소는 그대로).
// fields = 복사할 서식 필드(생략 = STYLE_FIELDS 전부). → { elements, hits }
export function copyStyleElements(srcEls, tgtEls, fields = null) {
  const use = Array.isArray(fields) && fields.length ? STYLE_FIELDS.filter((f) => fields.includes(f)) : STYLE_FIELDS;
  const styleByKey = new Map();
  matchKeys(srcEls || []).forEach((key, i) => {
    const e = srcEls[i];
    const style = {};
    for (const f of use) if (e[f] !== undefined) style[f] = e[f];
    styleByKey.set(key, style);
  });
  const keys = matchKeys(tgtEls || []);
  let hits = 0;
  const elements = (tgtEls || []).map((e, i) => {
    const style = styleByKey.get(keys[i]);
    if (!style) return e;
    hits++;
    return { ...e, ...style };
  });
  return { elements, hits };
}
