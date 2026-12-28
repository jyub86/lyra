// 올린 파일(영상·음원·이미지)의 보관 규칙 — **한 곳**(원본은 core/lib · 편집기는 gen-assets가 만드는 사본 client/shared/media-retention.js). 편집기 "올린 파일" 창 · 사운드 탭 · 영상 속성의 "보관" 글자와
// (나중에 둘) 자동 정리 작업이 같은 함수를 부른다. 그래서 화면에 보이는 남은 날과 실제로 지우는 날이 어긋날 수 없다.
//
// 지금(2026-12-28) 클라우드에는 자동 정리 작업이 없다 → RETENTION_DAYS가 비어 있다 = 어떤 종류도 저절로 지워지지 않는다.
// 화면은 "자동 삭제 없음". 정리 작업을 켤 때 여기에 { video: 28, audio: 28 }처럼 넣는다(그 PR이 이 표를 바꾼다).
//
// "마지막으로 쓴 날"(lastUsedDay) = 아래 중 가장 늦은 날(KST 날짜 YYYY-MM-DD):
//   · 올린 날(uploaded_at)
//   · media.last_used_on — 올리기 · "올린 파일에서 고르기" · 예배에 새로 들어간 것을 색인이 본 날(첫 색인은 그 예배의 날짜)
//   · 지금 그 파일을 쓰는 예배들의 날짜 중 가장 늦은 날(다가오는 예배에 든 파일은 그 예배가 지나기 전엔 지워지지 않는다)
// 지우는 날(delete_on) = 마지막으로 쓴 날 + 보관 일수. 남은 날 = delete_on − 오늘. **남은 날 ≤ 0이면 지울 차례**(isDue).
// 순수 함수(런타임 중립) — 브라우저·Worker·bun 시험이 그대로 부른다.

/** 종류별 보관 일수. 없는 종류 = 저절로 지우지 않는다. */
export const RETENTION_DAYS = Object.freeze({});

const DAY = 86400000;
const KST = 9 * 3600000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Date | ms | ISO 문자열 → KST 날짜 "YYYY-MM-DD" (못 읽으면 null) */
export function kstDay(t) {
  if (t == null || t === "") return null;
  if (typeof t === "string" && DAY_RE.test(t)) return t;
  const ms = typeof t === "number" ? t : t instanceof Date ? t.getTime() : Date.parse(t);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + KST).toISOString().slice(0, 10);
}

const dayNum = (d) => Math.round(Date.parse(d + "T00:00:00Z") / DAY);
const numDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);

/** row = { uploaded_at, last_used_on }, serviceDates = 그 파일을 쓰는 예배 날짜들 */
export function lastUsedDay(row, serviceDates = []) {
  let d = later(kstDay(row?.uploaded_at), kstDay(row?.last_used_on));
  for (const s of serviceDates || []) if (typeof s === "string" && DAY_RE.test(s)) d = later(d, s);
  return d;
}

/**
 * @param {{kind:string, uploaded_at?:string, last_used_on?:string, pinned?:number}} row
 * @param {{ today?: string|number|Date, serviceDates?: string[], policy?: Record<string, number> }} [o]
 * @returns {{ auto_delete:false, last_used:string|null } | { auto_delete:true, last_used:string, days:number, delete_on:string, days_left:number }}
 */
export function retentionOf(row, { today = Date.now(), serviceDates = [], policy = RETENTION_DAYS } = {}) {
  const last = lastUsedDay(row, serviceDates);
  const days = policy?.[row?.kind];
  if (!Number.isInteger(days) || days <= 0 || row?.pinned) return { auto_delete: false, last_used: last };
  const base = last || kstDay(today);
  const deleteOn = numDay(dayNum(base) + days);
  return { auto_delete: true, last_used: base, days, delete_on: deleteOn, days_left: dayNum(deleteOn) - dayNum(kstDay(today)) };
}

/** 정리 작업이 오늘 지울 차례인가(같은 함수 — 화면의 "남은 날"과 같은 계산) */
export function isDue(row, o) {
  const r = retentionOf(row, o);
  return r.auto_delete && r.days_left <= 0;
}

/** 화면 글자(짧게) — "자동 삭제 없음" · "12일 뒤 삭제" · "오늘 삭제" */
export function retentionText(r) {
  if (!r || !r.auto_delete) return "자동 삭제 없음";
  if (r.days_left <= 0) return "오늘 삭제";
  return `${r.days_left}일 뒤 삭제`;
}

/** 풍선 도움말(길게) */
export function retentionTitle(r) {
  if (!r || !r.auto_delete) return "이 파일은 저절로 지워지지 않습니다" + (r?.last_used ? ` · 마지막으로 쓴 날 ${r.last_used}` : "");
  return `마지막으로 쓴 날 ${r.last_used}부터 ${r.days}일 보관 — ${r.delete_on}에 지워집니다(그 전에 다시 쓰면 늘어납니다)`;
}
