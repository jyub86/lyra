// 올린 파일(영상·음원·이미지)의 보관 규칙 — **한 곳**(원본은 core/lib · 편집기는 gen-assets가 만드는 사본 client/shared/media-retention.js). 편집기 "올린 파일" 창 · 사운드 탭 · 영상 속성의 "보관" 글자와
// (나중에 둘) 자동 정리 작업이 같은 함수를 부른다. 그래서 화면에 보이는 남은 날과 실제로 지우는 날이 어긋날 수 없다.
//
// 오너 결정(2026-12-28): **영상·음원 = 마지막으로 쓴 날 + 28일 뒤 자동 삭제 · 이미지는 지우지 않는다**(RETENTION_DAYS).
// 단 정리 작업은 스위치(cloud/src/media-cleanup.js — LYRA_MEDIA_CLEANUP off|report|delete, 기본 off)로 켠다 — 꺼져 있으면
// 서버가 policy = {}를 넘겨 화면도 "자동 삭제 없음"(지우지 않는 것을 지운다고 말하지 않는다).
//
// 절대 지우지 않는 것(keep — 서버가 이유를 넘긴다): 고정(pinned — PPT 라이브러리 그림 등) · 저장한 배경 · 디자인 템플릿 · 주보 Base 예배가 쓰는 파일.
//
// "마지막으로 쓴 날"(lastUsedDay) = 아래 중 가장 늦은 날(KST 날짜 YYYY-MM-DD):
//   · 올린 날(uploaded_at)
//   · media.last_used_on — 올리기 · "올린 파일에서 고르기" · 예배에 새로 들어간 것을 색인이 본 날(첫 색인은 그 예배의 날짜)
//   · 지금 그 파일을 쓰는 예배들의 날짜 중 가장 늦은 날(다가오는 예배에 든 파일은 그 예배가 지나기 전엔 지워지지 않는다)
//   · since — 정리 작업을 처음 켠 날(do_meta). 켜기 전 파일이 한꺼번에 만료되지 않게 모두 그날부터 다시 센다.
// 지우는 날(delete_on) = 마지막으로 쓴 날 + 보관 일수. 남은 날 = delete_on − 오늘. **남은 날 ≤ 0이면 지울 차례**(isDue).
// 순수 함수(런타임 중립) — 브라우저·Worker·bun 시험이 그대로 부른다.

/** 저절로 지울 수 있는 종류 — **허용 목록**(오너 결정 2026-12-28: "PPT 추가를 위해 업로드된 PDF와 같은 이미지들은 삭제되면 안 된다").
 *  영상·음원만. 이미지 · 그 밖(other — PDF 등) · 모르는 종류는 정책 표에 무엇이 들어 있어도 지우지 않는다. 정리 작업도 같은 목록을 쓴다. */
export const DELETABLE_KINDS = Object.freeze(["video", "audio"]);
export const canAutoDelete = (kind) => DELETABLE_KINDS.includes(kind);

/** 종류별 보관 일수(허용 목록 안의 종류만 뜻이 있다). 없는 종류 = 저절로 지우지 않는다. */
export const RETENTION_DAYS = Object.freeze({ video: 28, audio: 28 });

const DAY = 86400000;
const KST = 9 * 3600000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 그 파일을 쓰는 예배 중 날짜를 못 읽는 것(2027-02-30 등)이 있으면 지우지 않는다 — 계획·다시 확인·화면이 같은 이유 */
export const UNREADABLE_DATE = "날짜를 읽을 수 없는 예배";

/** 진짜 있는 날짜인가("YYYY-MM-DD" — 2026-13-01 · 2026-02-30은 아니다). 예배 날짜를 받을 때(create/update_service)와 계산에서 같이 쓴다. */
export function isValidDay(d) {
  if (typeof d !== "string" || !DAY_RE.test(d)) return false;
  const ms = Date.parse(d + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d;
}

/** Date | ms | ISO 문자열 → KST 날짜 "YYYY-MM-DD" (못 읽으면 null — 없는 날짜도 null: 계산에서 버린다 = 그 날짜로는 지울 차례가 되지 않는다) */
export function kstDay(t) {
  if (t == null || t === "") return null;
  if (typeof t === "string" && DAY_RE.test(t)) return isValidDay(t) ? t : null;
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
  for (const s of serviceDates || []) if (isValidDay(s)) d = later(d, s);   // 없는 날짜(2026-13-01)는 날짜 계산에선 버리고, retentionOf가 그 파일을 지키게 한다(UNREADABLE_DATE)
  return d;
}

/**
 * @param {{kind:string, uploaded_at?:string, last_used_on?:string, pinned?:number}} row
 * @param {{ today?: string|number|Date, serviceDates?: string[], policy?: Record<string, number>, since?: string|null, keep?: string|null }} [o]
 *   keep = 지우지 않는 이유("저장한 배경" 등 — 서버가 준다) · since = 정리 작업을 처음 켠 날
 * @returns {{ auto_delete:false, last_used:string|null, keep?:string } | { auto_delete:true, last_used:string, days:number, delete_on:string, days_left:number }}
 */
export function retentionOf(row, { today = Date.now(), serviceDates = [], policy = RETENTION_DAYS, since = null, keep = null } = {}) {
  const last = lastUsedDay(row, serviceDates);
  if (!canAutoDelete(row?.kind)) return { auto_delete: false, last_used: last };   // 이미지·PDF 등 — 무엇이 와도 지우지 않는다
  const days = policy?.[row?.kind];
  if (!Number.isInteger(days) || days <= 0) return { auto_delete: false, last_used: last };
  const why = (row?.pinned ? (keep || "고정") : keep) ||
    ((serviceDates || []).some((s) => !isValidDay(s)) ? UNREADABLE_DATE : null);   // 쓰는 예배 날짜를 못 읽으면 지키는 쪽(다가오는 예배일 수 있다)
  if (why) return { auto_delete: false, last_used: last, keep: why };
  const base = later(last || kstDay(today), kstDay(since));
  if (!base || !kstDay(today)) return { auto_delete: false, last_used: last };   // 날짜를 하나도 못 읽었다 — 지울 근거가 없다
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
  if (r?.keep) return `자동 삭제 없음(${r.keep})`;
  if (!r || !r.auto_delete) return "자동 삭제 없음";
  if (r.days_left <= 0) return "오늘 삭제";
  return `${r.days_left}일 뒤 삭제`;
}

/** 풍선 도움말(길게) */
export function retentionTitle(r) {
  if (r?.keep) return (r.keep === "고정" ? "고정된 파일이라" : `${r.keep}에서 쓰는 파일이라`) + " 저절로 지우지 않습니다" +
    (r.keep === UNREADABLE_DATE ? "(예배 날짜를 고치면 다시 셉니다)" : "") + (r.last_used ? ` · 마지막으로 쓴 날 ${r.last_used}` : "");
  if (!r || !r.auto_delete) return "이 파일은 저절로 지워지지 않습니다" + (r?.last_used ? ` · 마지막으로 쓴 날 ${r.last_used}` : "");
  return `마지막으로 쓴 날 ${r.last_used}부터 ${r.days}일 보관 — ${r.delete_on}에 지워집니다(그 전에 다시 쓰면 늘어납니다)`;
}

/** 지워진 파일 자리의 글자(편집기 — 발표 화면엔 아무것도 그리지 않는다) */
export const DELETED_TEXT = "4주 동안 쓰지 않아 지워졌습니다";
export const DELETED_TITLE = "마지막으로 쓴 뒤 4주가 지나 저장소에서 정리됐습니다 — 다시 쓰려면 파일을 새로 올려 주세요";
