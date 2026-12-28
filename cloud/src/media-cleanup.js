// 올린 영상·음원 자동 정리(오너 결정 2026-12-28 — 마지막으로 쓴 날 + 28일 · 이미지는 지우지 않는다).
// 규칙(언제 지울 차례인가)은 core/lib/media-retention.js 하나 — 편집기 "올린 파일" 창의 남은 날과 같은 함수(retentionOf).
//
// 스위치 LYRA_MEDIA_CLEANUP(교회 DO env):
//   off(기본 — 비었거나 모르는 값도) = 정리 작업 없음 · 화면도 "자동 삭제 없음"(policy = {})
//   report = 하루 한 번 "켜면 지울 것"을 계산해 기록만(media_cleanup_log) — 아무것도 지우지 않는다.
//            **화면은 꺼짐과 같다**("자동 삭제 없음" — 지우지 않는 것을 지운다고 말하지 않는다). 보고의 날짜는 "오늘 delete로 켜면"으로 계산한다.
//   delete = 실제로 지운다(아래 안전장치를 모두 지난 것만, 한 번에 LYRA_MEDIA_CLEANUP_MAX개 — 기본 10). 화면에 남은 날이 보인다.
// delete를 처음 본 날을 do_meta media_retention_since에 남긴다 → 켜기 전 파일은 모두 그날부터 28일(한꺼번에 만료되지 않게 ·
// 켠 뒤 28일 동안은 아무것도 지워지지 않고, 그동안 화면에 남은 날이 보인다).
//
// 안전장치(delete):
//   ① 발표 화면이 하나라도 붙어 있으면 건너뛴다(1시간 뒤 다시) — 예배 중에 파일을 지우지 않는다
//   ② 쓰는 곳 색인을 끝까지 맞춘다(refreshUsage) — 못 끝내면 이번엔 지우지 않는다
//   ③ 지우기 바로 앞에 색인을 믿지 않고 DB 전체(장 배경·요소 · 예배 트랙·테마 · 설정(저장한 배경 등) · 템플릿 · PPT 라이브러리)에서 그 주소를 다시 찾아
//      같은 규칙으로 다시 계산한다(쓰는 예배의 날짜 · Base · 저장한 배경) — 지울 차례가 아니면 건너뛴다.
//      **이번에 지울 파일 모두를 먼저 확인하고**, 하나라도 확인이 실패하면(오류) 아무것도 지우지 않는다.
//      확인 → 상태 바꾸기(deleted)는 await 없이 한 번에 — 그 뒤로 들어온 고르기(use_media)는 NOT_FOUND를 받는다(고르기가 끼어들 틈이 없다).
//      R2 지우기는 그다음(기다리는 동안 같은 파일을 다시 올려 되살렸으면 그 파일은 건너뛴다).
//   ④ 한 번에 MAX개까지(오래된 것부터) — 나머지는 다음 날
//   ⑤ 지우지 않는 것: 이미지 · PPT 라이브러리·고정 · 저장한 배경 · 디자인 템플릿 · Base 예배가 쓰는 파일(keepReason)
// 지운 파일: R2 media/<key>(+ 대표 프레임 posters/<sha>.jpg)를 지우고 media 행은 남긴다(status deleted · deleted_at · delete_on) —
// 편집기가 그 자리에 "4주 동안 쓰지 않아 지워졌습니다"를 보이고, 같은 파일을 다시 올리면 행이 되살아난다.
// 발표 화면은 아무것도 그리지 않는다(없는 영상·음원 = 이전 배경을 그대로 · 소리 없음 — v4.42 규칙).
import { RETENTION_DAYS, DELETABLE_KINDS, canAutoDelete, retentionOf, lastUsedDay, kstDay } from "../../core/lib/media-retention.js";

const KINDS_SQL = DELETABLE_KINDS.map((k) => `'${k}'`).join(",");   // 허용 목록(영상·음원)만 — "이미지 말고 전부"가 아니다
import { refreshUsage, sharedRefs, keepReason, baseServiceIds } from "./media-library.js";

export const CLEANUP_SQL = `
CREATE TABLE IF NOT EXISTS media_cleanup_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  run_at  TEXT NOT NULL,
  mode    TEXT NOT NULL,          -- report | delete
  outcome TEXT NOT NULL,          -- done | reported | skipped-live | skipped-index | aborted-recheck | cap-reached | error
  due     INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  bytes   INTEGER NOT NULL DEFAULT 0,
  detail  TEXT                    -- JSON: [{key, name, kind, bytes, delete_on, action}] (DO 안에만 — 저장소·로그엔 이름을 남기지 않는다)
);`;

export const MODES = ["off", "report", "delete"];
export const DEFAULT_MAX = 10;
const LOG_KEEP = 200;
const RUN_HOUR_KST = 3;            // 새벽 3시(KST)쯤 — 예배·준비 시간을 피한다
const RUN_END_KST = 6;             // 6시까지 못 돌면(발표 중 · 색인) 그날은 건너뛴다 — 낮에 다른 알람(미디어 표 채우기)이 깨워도 돌지 않는다
const RETRY_MS = 3600_000;         // 발표 중이면 1시간 뒤
const INDEX_RETRY_MS = 60_000;     // 색인이 남았으면 1분 뒤 이어 센다
const INDEX_TRIES = 60;            // 그래도 안 끝나면(한 시간) 그날은 건너뛴다

export function cleanupMode(env) {
  const m = String(env?.LYRA_MEDIA_CLEANUP ?? "").trim().toLowerCase();
  return MODES.includes(m) ? m : "off";
}
export function cleanupMax(env) {
  const n = Number(env?.LYRA_MEDIA_CLEANUP_MAX);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100) : DEFAULT_MAX;
}

/** 시험 시계(LYRA_MEDIA_CLEANUP_CLOCK_DAYS)를 들어도 되는 곳인가 — 변수가 아니라 **주소**로 가른다(운영에 어떤 변수가 복사돼도 운영 주소면 거짓).
 *  개발 = 개발 우회 + 주소 없음/localhost · 스테이징 = 스테이징 스위치 + 주소 첫 이름에 "staging". */
export function testClockAllowed(env) {
  const host = String(env?.LYRA_HOSTNAME ?? "").trim().toLowerCase();
  if (env?.LYRA_DEV_AUTH_BYPASS === "1" && (host === "" || host === "localhost" || host === "127.0.0.1")) return true;
  if (env?.LYRA_MEDIA_CLEANUP_TEST_CLOCK === "1" && /^[a-z0-9-]*staging[a-z0-9-]*\./.test(host)) return true;
  return false;
}

const metaGet = (db, k) => db.get("SELECT v FROM do_meta WHERE k = ?", k)?.v ?? null;
const metaSet = (db, k, v) => db.run("INSERT INTO do_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);

export function migrateCleanup(db) { db.exec(CLEANUP_SQL); }

const DAY_MS = 86400_000;
const prevDay = (day) => new Date(Date.parse(day + "T00:00:00Z") - DAY_MS).toISOString().slice(0, 10);

/**
 * delete를 **이어서** 보고 있는가 — 마지막으로 delete를 본 날(media_retention_seen)이 오늘이나 어제면 이어서다.
 * 아니면(처음 · 끄고(off·report) 있었음 · Worker를 예전 것으로 되돌렸음 · 배포가 스위치를 빼먹었음) 28일 바닥(since)을 오늘로 다시 세운다
 * → 끄고 다시 켜면 무엇 때문에 꺼졌든 켠 뒤 28일 동안 아무것도 지우지 않는다(그동안 화면에 남은 날이 보인다).
 * 날짜는 진짜 시계(시험 시계 LYRA_MEDIA_CLEANUP_CLOCK_DAYS는 "오늘"만 옮긴다). 행 쓰기는 하루 한 번(seen) + 다시 세울 때 한 번(since).
 * delete 알람은 날마다 새벽에 이것을 부른다(발표 창이 열려 건너뛰는 날도 — alarm()) — 그래서 켜 둔 동안 seen이 끊기지 않는다.
 */
export function noteDeleteSeen(db, nowMs = Date.now()) {
  const today = kstDay(nowMs);
  let since = metaGet(db, "media_retention_since");
  const seen = metaGet(db, "media_retention_seen");
  if (!since || !seen || seen < prevDay(today)) { since = today; metaSet(db, "media_retention_since", since); }
  if (seen !== today) metaSet(db, "media_retention_seen", today);
  return since;
}

/** 지금 delete로 켜면 쓸 바닥 — 이어서 켜 둔 상태가 아니면 오늘(쓰기 없음 · report 보고용). 오늘 = 보고의 시계(now — 시험 시계면 그 날) */
function hypotheticalSince(db, now) {
  const since = metaGet(db, "media_retention_since");
  const seen = metaGet(db, "media_retention_seen");
  return since && seen && seen >= prevDay(kstDay(Date.now())) ? since : kstDay(now);
}

/**
 * 화면·정리 작업이 같이 쓰는 문맥 — 꺼져 있으면 policy = {}(아무것도 지우지 않는다고 말한다).
 * delete면 noteDeleteSeen(바닥을 이어 가거나 오늘로 다시 세운다).
 */
export function retentionContext(db, mode, _now = new Date(), { plan = false } = {}) {
  if (mode === "delete") return { mode, policy: RETENTION_DAYS, since: noteDeleteSeen(db) };
  // off · report — 화면은 "자동 삭제 없음"(policy {}). 보고(plan)만 "오늘 delete로 켜면"으로 계산한다(쓰기 없음 — 지금 켜면 바닥이 오늘로 다시 서므로 since = 오늘).
  if (mode === "report" && plan) { const since = hypotheticalSince(db, _now); return { mode, policy: RETENTION_DAYS, since, hypothetical: true }; }
  return { mode, policy: {}, since: metaGet(db, "media_retention_since") };
}


/** PPT 라이브러리 항목이 가리키는 파일인가 — 종류와 상관없이 지우지 않는다(핀이 빠졌어도).
 *  장 그림은 pages[].key · 표지는 cover — 둘 다 /uploads 없는 키("<sha256>.webp"). 원본 PDF·PPT는 저장하지 않는다(source_sha256 · source_name만). */
export function libraryRef(db, key) {
  return !!db.get("SELECT 1 FROM library_items WHERE cover = ? OR instr(pages, ?) > 0 LIMIT 1", key, `"${key}"`);
}

/** 여러 파일 중 PPT 라이브러리가 가리키는 것(Set) — 한 번에. 장 그림은 거의 다 webp라, 후보의 확장자(mp4·mp3 …)가 든 항목만 SQLite instr로 먼저 거른다
 *  (파일마다 library_items를 다 훑으면 운영 모양 스테이징에서 요청당 DO CPU가 30ms를 넘었다). */
export function libraryRefsAmong(db, keys) {
  const out = new Set();
  if (!keys.length) return out;
  const want = new Set(keys);
  for (const r of db.all("SELECT cover FROM library_items WHERE cover IN (SELECT value FROM json_each(?))", JSON.stringify(keys))) out.add(r.cover);
  const exts = [...new Set(keys.map((k) => k.slice(k.lastIndexOf("."))))];
  for (let i = 0; i < exts.length; i += 50) {
    const part = exts.slice(i, i + 50);
    const rows = db.all(`SELECT pages FROM library_items WHERE ${part.map(() => "instr(pages, ?) > 0").join(" OR ")}`, ...part.map((e) => `${e}"`));
    for (const r of rows) for (const m of r.pages.matchAll(/"([0-9a-f]{64}\.[a-z0-9]{1,10})"/g)) if (want.has(m[1])) out.add(m[1]);
  }
  return out;
}

/** 여러 파일을 쓰는 예배(Map key → service id 배열) — 장·트랙·테마를 **한 번** 훑는다(파일 주소를 SQL에서 거르고 맞은 행만 JS로 가른다).
 *  다시 확인용 — 색인을 믿지 않는다. 라이브러리 확인(libraryRefsAmong)도 한 번에 — 파일마다 훑으면 운영 모양 스테이징에서 지우기 실행이 DO CPU 30ms를 넘었다. */
export function serviceRefsAmong(db, keys) {
  const out = new Map(keys.map((k) => [k, new Set()]));
  const hit = (id, text) => { if (!text) return; for (const k of keys) if (text.includes(`/uploads/${k}`)) out.get(k).add(id); };
  for (let i = 0; i < keys.length; i += 24) {   // DO SQLite는 문장 하나에 바인딩 100개까지 — 24개 × 칸 둘
    const part = keys.slice(i, i + 24).map((k) => `/uploads/${k}`);
    const cond = (col) => part.map(() => `instr(${col}, ?) > 0`).join(" OR ");
    for (const r of db.all(`SELECT service_id, background, elements FROM slides WHERE ${cond("background")} OR ${cond("elements")}`, ...part, ...part)) {
      hit(r.service_id, r.background); hit(r.service_id, r.elements);
    }
    for (const r of db.all(`SELECT id, tracks, theme_overrides FROM services WHERE ${cond("coalesce(tracks, '')")} OR ${cond("coalesce(theme_overrides, '')")}`, ...part, ...part)) {
      hit(r.id, r.tracks); hit(r.id, r.theme_overrides);
    }
  }
  return new Map([...out].map(([k, v]) => [k, [...v]]));
}

/** 지울 차례(due)와 곧 지울 것(soon — 7일 안) — 영상·음원만, 행 순서 = 지우는 날이 이른 것부터 */
export function planCleanup(db, rc, now = new Date()) {
  if (!rc?.policy || !Object.keys(rc.policy).length) return { today: kstDay(now), due: [], soon: [], all: [], kept: 0 };
  const today = kstDay(now);
  const shared = sharedRefs(db);
  const rows = db.all("SELECT key, kind, name, bytes, uploaded_at, last_used_on, pinned, pin_reason, poster_key FROM media " +
    `WHERE status = 'active' AND kind IN (${KINDS_SQL})`);
  const dates = new Map();   // key → [{id, date}]
  for (const r of db.all("SELECT DISTINCT u.key, s.id, s.date FROM media_usage u JOIN services s ON s.id = u.service_id JOIN media m ON m.key = u.key " +
    `WHERE m.status = 'active' AND m.kind IN (${KINDS_SQL})`)) {
    if (!dates.has(r.key)) dates.set(r.key, []);
    dates.get(r.key).push(r);
  }
  const due = [], soon = [], all = [];
  let kept = 0;
  const lib = libraryRefsAmong(db, rows.map((r) => r.key));
  for (const r of rows) {
    const svc = dates.get(r.key) || [];
    const keep = keepReason(shared.byKey.get(r.key), svc.map((s) => s.id), shared) || (r.pin_reason ? "PPT 라이브러리" : null);
    const ret = retentionOf(r, { today, serviceDates: svc.map((s) => s.date), policy: rc.policy, since: rc.since, keep });
    if (!ret.auto_delete) { kept++; continue; }
    if (lib.has(r.key)) { kept++; continue; }   // PPT 라이브러리 — 종류와 상관없이(핀이 빠졌어도)
    const item = { key: r.key, kind: r.kind, name: r.name ?? null, bytes: r.bytes ?? 0, poster_key: r.poster_key ?? null,
      last_used: ret.last_used, used: lastUsedDay(r, svc.map((s) => s.date)), delete_on: ret.delete_on, days_left: ret.days_left, services: svc.length };
    all.push(item);
    if (ret.days_left <= 0) due.push(item); else if (ret.days_left <= 7) soon.push(item);
  }
  // 지우는 날이 이른 것부터 — 같은 날이면 정말로 마지막으로 쓴 날(켠 날 바닥 전)이 이른 것부터
  const order = (a, b) => a.delete_on.localeCompare(b.delete_on) || String(a.used).localeCompare(String(b.used)) || a.key.localeCompare(b.key);
  return { today, due: due.sort(order), soon: soon.sort(order), all: all.sort(order), kept };
}

/**
 * 지우기 바로 앞의 다시 확인 — **색인(media_usage)을 믿지 않고** DB를 직접 훑어 그 파일 주소가 든 곳을 찾고, 같은 규칙으로 다시 계산한다.
 *   · 그 주소를 쓰는 예배(장 배경·요소 · 트랙·테마)의 날짜 → 마지막으로 쓴 날에 넣는다(다가오는 예배면 지울 차례가 아니게 된다)
 *   · 설정(저장한 배경 등)·템플릿에 있으면 지우지 않는다 · Base 예배가 쓰면 지우지 않는다
 * 오류는 그대로 던진다(부르는 쪽이 이번 실행을 멈춘다).
 * @returns {{ due:boolean, why?:string, services:string[] }}
 */
export function recheckDue(db, key, rc, _shared = null, now = new Date()) {
  const k = `/uploads/${key}`;
  const row = db.get("SELECT key, kind, uploaded_at, last_used_on, pinned, pin_reason, status FROM media WHERE key = ?", key);
  if (!row || row.status !== "active") return { due: false, why: "not-active", services: [] };
  if (!canAutoDelete(row.kind)) return { due: false, why: "종류(영상·음원만 지운다)", services: [] };
  if (row.pinned || row.pin_reason) return { due: false, why: row.pin_reason === "library" ? "PPT 라이브러리" : "고정", services: [] };
  if (_shared?.lib ? _shared.lib.has(key) : libraryRef(db, key)) return { due: false, why: "PPT 라이브러리", services: [] };
  if (db.get("SELECT 1 FROM settings WHERE instr(value, ?) > 0 LIMIT 1", k)) return { due: false, why: "설정(저장한 배경 등)", services: [] };
  if (db.get("SELECT 1 FROM templates WHERE instr(spec, ?) > 0 LIMIT 1", k)) return { due: false, why: "디자인 템플릿", services: [] };
  const ids = _shared?.refs?.get(key) ?? db.all("SELECT DISTINCT service_id AS id FROM slides WHERE instr(background, ?) > 0 OR instr(elements, ?) > 0 " +
    "UNION SELECT id FROM services WHERE instr(coalesce(tracks, ''), ?) > 0 OR instr(coalesce(theme_overrides, ''), ?) > 0", k, k, k, k).map((r) => r.id);
  if (ids.length) {
    const base = _shared?.baseIds ?? baseServiceIds(db);   // 새로 읽는다(그 사이 제목을 "Base"로 바꿨거나 설정을 바꿨을 수 있다)
    for (const id of ids) if (base.has(id)) return { due: false, why: "Base 예배", services: ids };
  }
  const dates = ids.length ? db.all(`SELECT date FROM services WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids).map((r) => r.date) : [];
  const ret = retentionOf(row, { today: kstDay(now), serviceDates: dates, policy: rc.policy, since: rc.since });
  return ret.auto_delete && ret.days_left <= 0 ? { due: true, services: ids } : { due: false, why: ret.keep || "not-due", services: ids };
}

function log(db, row) {
  db.run("INSERT INTO media_cleanup_log (run_at, mode, outcome, due, deleted, bytes, detail) VALUES (?,?,?,?,?,?,?)",
    row.run_at, row.mode, row.outcome, row.due || 0, row.deleted || 0, row.bytes || 0, row.detail ? JSON.stringify(row.detail).slice(0, 60000) : null);
  db.run("DELETE FROM media_cleanup_log WHERE id <= (SELECT id FROM media_cleanup_log ORDER BY id DESC LIMIT 1 OFFSET ?)", LOG_KEEP);
}

/**
 * 하루 한 번(알람). live = 발표 화면이 붙어 있는가. 돌려주는 retryMs가 있으면 그만큼 뒤 다시.
 * @returns {{ outcome:string, due?:number, deleted?:number, bytes?:number, items?:object[], retryMs?:number }}
 */
export async function runCleanup({ db, bucket, mode, max = DEFAULT_MAX, live = false, now = () => new Date(), refreshPasses = 1, indexTries = INDEX_TRIES }) {
  if (mode !== "report" && mode !== "delete") return { outcome: "off" };
  const t = now();
  const at = t.toISOString();
  if (live) {
    // 한 시간마다 다시 보지만 기록은 그날 한 번만(기록 200줄이 발표 창 하나로 차지 않게)
    const day = kstDay(t);
    if (metaGet(db, "media_cleanup_live_day") !== day) { metaSet(db, "media_cleanup_live_day", day); log(db, { run_at: at, mode, outcome: "skipped-live" }); }
    return { outcome: "skipped-live", retryMs: RETRY_MS };
  }
  // ② 색인 끝까지(새 표시 · 지워진 예배) — 알람 한 번에 장 BUDGET개 × refreshPasses만(DO CPU를 짧게) · 남으면 1분 뒤 이어 센다(기록 없이).
  //   아무도 "올린 파일" 창을 열지 않아도 어제 영상을 넣은 예배가 dirty인 채 남지 않는다 — 끝날 때까지 판단하지 않는다.
  let pending = 1;
  for (let i = 0; i < refreshPasses && pending > 0; i++) pending = refreshUsage(db, { now }).pending;
  if (pending > 0) {
    const n = Number(metaGet(db, "media_cleanup_index_tries") || 0) + 1;
    metaSet(db, "media_cleanup_index_tries", String(n));
    if (n < indexTries) return { outcome: "index-pending", retryMs: INDEX_RETRY_MS };
    metaSet(db, "media_cleanup_index_tries", "0");
    log(db, { run_at: at, mode, outcome: "skipped-index" });
    return { outcome: "skipped-index" };   // 그날은 건너뛴다(내일 새벽 다시)
  }
  metaSet(db, "media_cleanup_index_tries", "0");
  const rc = retentionContext(db, mode, t, { plan: true });
  const plan = planCleanup(db, rc, t);
  if (mode === "report") {
    // 기록 = 지울 차례인 것(처음 켠 날이 있을 때) 또는 "오늘 켜면" 먼저 지울 것 50개
    const detail = (plan.due.length ? plan.due : plan.all.slice(0, 50)).map(({ key, name, kind, bytes, delete_on }) => ({ key, name, kind, bytes, delete_on, action: "would-delete" }));
    log(db, { run_at: at, mode, outcome: "reported", due: plan.due.length, bytes: plan.due.reduce((n, d) => n + (d.bytes || 0), 0), detail });
    return { outcome: "reported", due: plan.due.length, items: plan.due, since: rc.since, hypothetical: !!rc.hypothetical,
      upcoming: plan.all.length, upcoming_bytes: plan.all.reduce((n, d) => n + (d.bytes || 0), 0), first_delete_on: plan.all[0]?.delete_on ?? null };
  }
  // ④ 상한은 **하루(KST, 진짜 시계)** 누적 — 알람이 다시 돌거나(지운 뒤 markRan 전에 끊김) 수동 경로(/_migrate/media-cleanup)를 여러 번 불러도 그날 max개까지
  const night = kstDay(Date.now());
  const done0 = nightCount(db, night);
  const room = Math.max(0, max - done0);
  if (!room && plan.due.length) {
    log(db, { run_at: at, mode, outcome: "cap-reached", due: plan.due.length });
    return { outcome: "cap-reached", due: plan.due.length, deleted: 0, bytes: 0, items: [] };
  }
  const pick = plan.due.slice(0, room);
  const detail = [];
  // ③ 이번에 지울 파일을 **모두** 먼저 다시 확인한다(await 없음). 하나라도 오류면 아무것도 지우지 않는다.
  const go = [];
  try {
    // 같은 동기 구간에서 한 번에 새로 읽는다(Base · 쓰는 예배) — 이 뒤 상태를 바꿀 때까지 await 없음
    const keys = pick.map((d) => d.key);
    const fresh = { baseIds: baseServiceIds(db), refs: serviceRefsAmong(db, keys), lib: libraryRefsAmong(db, keys) };
    for (const d of pick) {
      const chk = recheckDue(db, d.key, rc, fresh, t);
      if (chk.due) { go.push(d); continue; }
      // 색인과 DB가 어긋났다(또는 그 사이 바뀌었다) — 지우지 않고, 그 예배들을 다시 색인하게 표시
      for (const id of chk.services) db.run("UPDATE media_usage_state SET dirty = 1 WHERE service_id = ? AND dirty = 0", id);
      detail.push({ key: d.key, name: d.name, action: "kept", why: chk.why });
    }
  } catch (e) {
    detail.push({ action: "recheck-failed", error: String(e?.message || e).slice(0, 200) });
    log(db, { run_at: at, mode, outcome: "aborted-recheck", due: plan.due.length, detail });
    return { outcome: "aborted-recheck", due: plan.due.length, deleted: 0, bytes: 0, items: detail };
  }
  // 확인과 같은 동기 구간에서 상태를 먼저 바꾼다 — 이 뒤로 들어온 use_media는 NOT_FOUND, 고르기 창·보관 글자도 지워진 것으로 본다.
  for (const d of go) db.run("UPDATE media SET status = 'deleted', deleted_at = ?, delete_on = ? WHERE key = ? AND status = 'active'", at, d.delete_on, d.key);
  setNightCount(db, night, done0 + go.length);   // 같은 동기 구간 — 이 뒤에 끊겨도 그날 상한에 들어간다(되돌린 것은 아래에서 뺀다)
  let deleted = 0, bytes = 0, outcome = "done";
  for (let i = 0; i < go.length; i++) {
    const d = go[i];
    // R2를 기다리는 동안 같은 파일을 다시 올려 되살렸으면(finish_upload가 active로) 건너뛴다
    if (db.get("SELECT 1 FROM media WHERE key = ? AND status = 'deleted' AND deleted_at = ?", d.key, at) == null) { detail.push({ key: d.key, action: "kept-revived" }); continue; }
    try {
      await bucket.delete(`media/${d.key}`);
    } catch (e) {
      // 파일을 못 지웠으면 이것과 남은 것을 되돌린다(파일은 그대로 있다) — 멈춘다
      for (const r of go.slice(i)) db.run("UPDATE media SET status = 'active', deleted_at = NULL, delete_on = NULL WHERE key = ? AND status = 'deleted' AND deleted_at = ?", r.key, at);
      setNightCount(db, night, Math.max(0, nightCount(db, night) - (go.length - i)));
      outcome = "error"; detail.push({ key: d.key, action: "r2-failed", error: String(e?.message || e).slice(0, 200) }); break;
    }
    // 지우는 사이 같은 파일을 다시 올렸으면(create_upload의 "이미 있음"이 지우기 직전의 R2를 봤다 · 새로 올린 것을 지우기가 덮었다)
    // 행은 active인데 파일이 없을 수 있다 — R2를 다시 보고 없으면 지워진 것으로 되돌린다(편집기가 "새로 올려 주세요"를 보인다)
    if (db.get("SELECT 1 FROM media WHERE key = ? AND status = 'active'", d.key)) {
      let still = null;
      try { still = await bucket.head(`media/${d.key}`); } catch {}
      if (!still) {
        db.run("UPDATE media SET status = 'deleted', deleted_at = ?, delete_on = ? WHERE key = ? AND status = 'active'", at, d.delete_on, d.key);
        detail.push({ key: d.key, action: "revived-lost" });
      } else detail.push({ key: d.key, action: "revived-kept" });
      continue;
    }
    // 대표 프레임(보기 링크 /v/<토큰>/p/가 서빙) — 못 지워도 파일은 이미 지워졌으니 행은 deleted 그대로, 기록만(작은 그림 하나)
    let posterLeft = false;
    if (d.poster_key) {
      try { await bucket.delete(d.poster_key); db.run("UPDATE media SET poster_key = NULL WHERE key = ? AND status = 'deleted'", d.key); }
      catch { posterLeft = true; }
    }
    deleted++; bytes += d.bytes || 0;
    detail.push({ key: d.key, name: d.name, kind: d.kind, bytes: d.bytes, delete_on: d.delete_on, action: "deleted", ...(posterLeft ? { poster_left: true } : {}) });
  }
  log(db, { run_at: at, mode, outcome, due: plan.due.length, deleted, bytes, detail });
  return { outcome, due: plan.due.length, deleted, bytes, items: detail };
}

// 그날 지운(지우기로 바꾼) 수 — 한 줄("YYYY-MM-DD:n")만 둔다(날이 바뀌면 덮어쓴다)
function nightCount(db, day) {
  const v = metaGet(db, "media_cleanup_count");
  const [d, n] = String(v || "").split(":");
  return d === day ? Number(n) || 0 : 0;
}
function setNightCount(db, day, n) { metaSet(db, "media_cleanup_count", `${day}:${n}`); }

/** 다음 실행 시각(ms) — 새벽 3시(KST). 오늘 아직 안 돌았고 3~6시 사이면 지금(1분 뒤), 아니면 다음 3시. */
export function nextRunAt(db, nowMs = Date.now()) {
  const kst = new Date(nowMs + 9 * 3600_000);
  const todayRun = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), RUN_HOUR_KST) - 9 * 3600_000;
  if (dueNow(db, nowMs)) return nowMs + 60_000;
  return nowMs < todayRun ? todayRun : todayRun + 86400_000;
}
export function dueNow(db, nowMs = Date.now()) {
  const kst = new Date(nowMs + 9 * 3600_000);
  const h = kst.getUTCHours();
  return h >= RUN_HOUR_KST && h < RUN_END_KST && metaGet(db, "media_cleanup_day") !== kstDay(nowMs);
}
export function markRan(db, nowMs = Date.now()) { metaSet(db, "media_cleanup_day", kstDay(nowMs)); }

/** 편집기·관리자 보고(도구 media_cleanup_report) — 지금 계산한 지울 차례 + 최근 실행 */
export function cleanupReport(db, mode, max, now = new Date()) {
  const rc = retentionContext(db, mode, now, { plan: true });
  const plan = planCleanup(db, rc, now);
  const pub = (d) => ({ key: d.key, url: `/uploads/${d.key}`, kind: d.kind, name: d.name, bytes: d.bytes, last_used: d.last_used, delete_on: d.delete_on, days_left: d.days_left });
  const runs = db.all("SELECT run_at, mode, outcome, due, deleted, bytes FROM media_cleanup_log ORDER BY id DESC LIMIT 10");
  return {
    mode, max, since: rc.since, hypothetical: !!rc.hypothetical, policy: rc.policy, today: plan.today,
    due: plan.due.map(pub), due_bytes: plan.due.reduce((n, d) => n + (d.bytes || 0), 0),
    soon: plan.soon.map(pub), kept: plan.kept, runs,
    // 지울 수 있는 것 전부(지우는 날 순) — 앞의 100개만 · 수·크기는 전부
    upcoming: plan.all.slice(0, 100).map(pub), upcoming_count: plan.all.length, upcoming_bytes: plan.all.reduce((n, d) => n + (d.bytes || 0), 0),
    next_run: mode === "off" ? null : new Date(nextRunAt(db, now.getTime())).toISOString(),
  };
}
