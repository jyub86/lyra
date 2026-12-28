// 올린 영상·음원 자동 정리(오너 결정 2026-12-28 — 마지막으로 쓴 날 + 28일 · 이미지는 지우지 않는다).
// 규칙(언제 지울 차례인가)은 core/lib/media-retention.js 하나 — 편집기 "올린 파일" 창의 남은 날과 같은 함수(retentionOf).
//
// 스위치 LYRA_MEDIA_CLEANUP(교회 DO env):
//   off(기본 — 비었거나 모르는 값도) = 정리 작업 없음 · 화면도 "자동 삭제 없음"(policy = {})
//   report = 하루 한 번 "지울 차례인 것"을 계산해 기록만(media_cleanup_log) — 아무것도 지우지 않는다
//   delete = 실제로 지운다(아래 안전장치를 모두 지난 것만, 한 번에 LYRA_MEDIA_CLEANUP_MAX개 — 기본 10)
// 처음 켠 날(report든 delete든)을 do_meta media_retention_since에 남긴다 → 켜기 전 파일은 모두 그날부터 28일(한꺼번에 만료되지 않게).
//
// 안전장치(delete):
//   ① 발표 화면이 하나라도 붙어 있으면 건너뛴다(1시간 뒤 다시) — 예배 중에 파일을 지우지 않는다
//   ② 쓰는 곳 색인을 끝까지 맞춘다(refreshUsage) — 못 끝내면 이번엔 지우지 않는다
//   ③ 지우기 바로 앞에 색인을 믿지 않고 DB 전체(장 배경·요소 · 예배 트랙·테마 · 설정(저장한 배경 등) · 템플릿)에서 그 주소를 다시 찾아
//      같은 규칙으로 다시 계산한다(쓰는 예배의 날짜 · Base · 저장한 배경) — 지울 차례가 아니면 건너뛴다.
//      이 확인 자체가 실패하면(오류) **이번 실행을 멈춘다**(그 뒤 파일도 지우지 않는다)
//   ④ 한 번에 MAX개까지(오래된 것부터) — 나머지는 다음 날
//   ⑤ 지우지 않는 것: 이미지 · PPT 라이브러리·고정 · 저장한 배경 · 디자인 템플릿 · Base 예배가 쓰는 파일(keepReason)
// 지운 파일: R2 media/<key>(+ 대표 프레임 posters/<sha>.jpg)를 지우고 media 행은 남긴다(status deleted · deleted_at · delete_on) —
// 편집기가 그 자리에 "4주 동안 쓰지 않아 지워졌습니다"를 보이고, 같은 파일을 다시 올리면 행이 되살아난다.
// 발표 화면은 아무것도 그리지 않는다(없는 영상·음원 = 이전 배경을 그대로 · 소리 없음 — v4.42 규칙).
import { RETENTION_DAYS, DELETABLE_KINDS, canAutoDelete, retentionOf, kstDay } from "../../core/lib/media-retention.js";

const KINDS_SQL = DELETABLE_KINDS.map((k) => `'${k}'`).join(",");   // 허용 목록(영상·음원)만 — "이미지 말고 전부"가 아니다
import { refreshUsage, sharedRefs, keepReason } from "./media-library.js";

export const CLEANUP_SQL = `
CREATE TABLE IF NOT EXISTS media_cleanup_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  run_at  TEXT NOT NULL,
  mode    TEXT NOT NULL,          -- report | delete
  outcome TEXT NOT NULL,          -- done | reported | skipped-live | skipped-index | aborted-recheck | error
  due     INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  bytes   INTEGER NOT NULL DEFAULT 0,
  detail  TEXT                    -- JSON: [{key, name, kind, bytes, delete_on, action}] (DO 안에만 — 저장소·로그엔 이름을 남기지 않는다)
);`;

export const MODES = ["off", "report", "delete"];
export const DEFAULT_MAX = 10;
const LOG_KEEP = 200;
const RUN_HOUR_KST = 3;            // 새벽 3시(KST)쯤 — 예배·준비 시간을 피한다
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

const metaGet = (db, k) => db.get("SELECT v FROM do_meta WHERE k = ?", k)?.v ?? null;
const metaSet = (db, k, v) => db.run("INSERT INTO do_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);

export function migrateCleanup(db) { db.exec(CLEANUP_SQL); }

/**
 * 화면·정리 작업이 같이 쓰는 문맥 — 꺼져 있으면 policy = {}(아무것도 지우지 않는다고 말한다).
 * 켜져 있으면 처음 켠 날(since)을 남긴다(한 번만 — 읽기 도구가 불러도 1행 쓰기 한 번).
 */
export function retentionContext(db, mode, _now = new Date()) {
  if (mode === "off") return { mode, policy: {}, since: metaGet(db, "media_retention_since") };
  let since = metaGet(db, "media_retention_since");
  // 처음 켠 날은 진짜 시계로(시험용 시계 LYRA_MEDIA_CLEANUP_CLOCK_DAYS는 "오늘"만 옮긴다 — 켠 날까지 옮기면 시험이 아무것도 못 지운다)
  if (!since) { since = kstDay(Date.now()); metaSet(db, "media_retention_since", since); }
  return { mode, policy: RETENTION_DAYS, since };
}

/** PPT 라이브러리 항목이 가리키는 파일인가 — 종류와 상관없이 지우지 않는다(핀이 빠졌어도).
 *  장 그림은 pages[].key · 표지는 cover — 둘 다 /uploads 없는 키("<sha256>.webp"). 원본 PDF·PPT는 저장하지 않는다(source_sha256 · source_name만). */
export function libraryRef(db, key) {
  return !!db.get("SELECT 1 FROM library_items WHERE cover = ? OR instr(pages, ?) > 0 LIMIT 1", key, `"${key}"`);
}

/** 지울 차례(due)와 곧 지울 것(soon — 7일 안) — 영상·음원만, 행 순서 = 지우는 날이 이른 것부터 */
export function planCleanup(db, rc, now = new Date()) {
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
  const due = [], soon = [];
  let kept = 0;
  for (const r of rows) {
    const svc = dates.get(r.key) || [];
    const keep = keepReason(shared.byKey.get(r.key), svc.map((s) => s.id), shared) || (r.pin_reason ? "PPT 라이브러리" : null);
    const ret = retentionOf(r, { today, serviceDates: svc.map((s) => s.date), policy: rc.policy, since: rc.since, keep });
    if (!ret.auto_delete) { kept++; continue; }
    if (ret.days_left <= 7 && libraryRef(db, r.key)) { kept++; continue; }   // 차례·곧 지울 것만 본다(몇 개 — 라이브러리 표를 다 훑지 않게)
    const item = { key: r.key, kind: r.kind, name: r.name ?? null, bytes: r.bytes ?? 0, poster_key: r.poster_key ?? null,
      last_used: ret.last_used, delete_on: ret.delete_on, days_left: ret.days_left, services: svc.length };
    if (ret.days_left <= 0) due.push(item); else if (ret.days_left <= 7) soon.push(item);
  }
  const order = (a, b) => a.delete_on.localeCompare(b.delete_on) || a.key.localeCompare(b.key);
  return { today, due: due.sort(order), soon: soon.sort(order), kept };
}

/**
 * 지우기 바로 앞의 다시 확인 — **색인(media_usage)을 믿지 않고** DB를 직접 훑어 그 파일 주소가 든 곳을 찾고, 같은 규칙으로 다시 계산한다.
 *   · 그 주소를 쓰는 예배(장 배경·요소 · 트랙·테마)의 날짜 → 마지막으로 쓴 날에 넣는다(다가오는 예배면 지울 차례가 아니게 된다)
 *   · 설정(저장한 배경 등)·템플릿에 있으면 지우지 않는다 · Base 예배가 쓰면 지우지 않는다
 * 오류는 그대로 던진다(부르는 쪽이 이번 실행을 멈춘다).
 * @returns {{ due:boolean, why?:string, services:string[] }}
 */
export function recheckDue(db, key, rc, shared, now = new Date()) {
  const k = `/uploads/${key}`;
  const row = db.get("SELECT key, kind, uploaded_at, last_used_on, pinned, pin_reason, status FROM media WHERE key = ?", key);
  if (!row || row.status !== "active") return { due: false, why: "not-active", services: [] };
  if (!canAutoDelete(row.kind)) return { due: false, why: "종류(영상·음원만 지운다)", services: [] };
  if (row.pinned || row.pin_reason) return { due: false, why: row.pin_reason === "library" ? "PPT 라이브러리" : "고정", services: [] };
  if (libraryRef(db, key)) return { due: false, why: "PPT 라이브러리", services: [] };
  if (db.get("SELECT 1 FROM settings WHERE instr(value, ?) > 0 LIMIT 1", k)) return { due: false, why: "설정(저장한 배경 등)", services: [] };
  if (db.get("SELECT 1 FROM templates WHERE instr(spec, ?) > 0 LIMIT 1", k)) return { due: false, why: "디자인 템플릿", services: [] };
  const ids = db.all("SELECT DISTINCT service_id AS id FROM slides WHERE instr(background, ?) > 0 OR instr(elements, ?) > 0 " +
    "UNION SELECT id FROM services WHERE instr(coalesce(tracks, ''), ?) > 0 OR instr(coalesce(theme_overrides, ''), ?) > 0", k, k, k, k).map((r) => r.id);
  for (const id of ids) if (shared.baseIds?.has(id)) return { due: false, why: "Base 예배", services: ids };
  const dates = ids.length ? db.all(`SELECT date FROM services WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids).map((r) => r.date) : [];
  const ret = retentionOf(row, { today: kstDay(now), serviceDates: dates, policy: rc.policy, since: rc.since });
  return ret.auto_delete && ret.days_left <= 0 ? { due: true, services: ids } : { due: false, why: "not-due", services: ids };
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
export async function runCleanup({ db, bucket, mode, max = DEFAULT_MAX, live = false, now = () => new Date(), refreshPasses = 2, indexTries = INDEX_TRIES }) {
  if (mode !== "report" && mode !== "delete") return { outcome: "off" };
  const t = now();
  const at = t.toISOString();
  if (live) {
    log(db, { run_at: at, mode, outcome: "skipped-live" });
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
  const rc = retentionContext(db, mode, t);
  const plan = planCleanup(db, rc, t);
  const pick = plan.due.slice(0, max);
  if (mode === "report") {
    const detail = plan.due.map(({ key, name, kind, bytes, delete_on }) => ({ key, name, kind, bytes, delete_on, action: "would-delete" }));
    log(db, { run_at: at, mode, outcome: "reported", due: plan.due.length, bytes: plan.due.reduce((n, d) => n + (d.bytes || 0), 0), detail });
    return { outcome: "reported", due: plan.due.length, items: plan.due };
  }
  const detail = [];
  let deleted = 0, bytes = 0, outcome = "done";
  const shared = sharedRefs(db);
  for (const d of pick) {
    let chk;
    try { chk = recheckDue(db, d.key, rc, shared, t); }   // ③
    catch (e) { outcome = "aborted-recheck"; detail.push({ key: d.key, action: "recheck-failed", error: String(e?.message || e).slice(0, 200) }); break; }
    if (!chk.due) {
      // 색인과 DB가 어긋났다(또는 그 사이 바뀌었다) — 지우지 않고, 그 예배들을 다시 색인하게 표시
      for (const id of chk.services) db.run("UPDATE media_usage_state SET dirty = 1 WHERE service_id = ? AND dirty = 0", id);
      detail.push({ key: d.key, name: d.name, action: "kept", why: chk.why });
      continue;
    }
    // 다시 확인과 같은 동기 구간에서(await 없이) 상태를 먼저 바꾼다 — R2를 기다리는 동안 들어온 use_media는 NOT_FOUND를 받고,
    // 고르기 창·보관 글자도 지워진 것으로 본다. 그 사이(이 요청 앞의 await에서) 누가 골라 되살렸으면 행이 바뀌었다 — 다시 읽어 확인.
    const row = db.get("SELECT status, last_used_on FROM media WHERE key = ?", d.key);
    if (!row || row.status !== "active" || (row.last_used_on && row.last_used_on > d.last_used)) { detail.push({ key: d.key, action: "kept-changed" }); continue; }
    db.run("UPDATE media SET status = 'deleted', deleted_at = ?, delete_on = ? WHERE key = ? AND status = 'active'", at, d.delete_on, d.key);
    try {
      await bucket.delete(`media/${d.key}`);
    } catch (e) {
      // 파일을 못 지웠으면 되돌린다(파일은 그대로 있다)
      db.run("UPDATE media SET status = 'active', deleted_at = NULL, delete_on = NULL WHERE key = ? AND deleted_at = ?", d.key, at);
      outcome = "error"; detail.push({ key: d.key, action: "r2-failed", error: String(e?.message || e).slice(0, 200) }); break;
    }
    // 대표 프레임(보기 링크 /v/<토큰>/p/가 서빙) — 못 지워도 파일은 이미 지워졌으니 행은 deleted 그대로, 기록만(다음 날 다시 지우지 않는다 — 작은 그림 하나)
    let posterLeft = false;
    if (d.poster_key) { try { await bucket.delete(d.poster_key); } catch { posterLeft = true; } }
    deleted++; bytes += d.bytes || 0;
    detail.push({ key: d.key, name: d.name, kind: d.kind, bytes: d.bytes, delete_on: d.delete_on, action: "deleted", ...(posterLeft ? { poster_left: true } : {}) });
  }
  log(db, { run_at: at, mode, outcome, due: plan.due.length, deleted, bytes, detail });
  return { outcome, due: plan.due.length, deleted, bytes, items: detail };
}

/** 다음 실행 시각(ms) — 다음 새벽 3시(KST). 오늘 이미 돌았으면 내일. */
export function nextRunAt(db, nowMs = Date.now()) {
  const kst = new Date(nowMs + 9 * 3600_000);
  const todayRun = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), RUN_HOUR_KST) - 9 * 3600_000;
  const ranToday = metaGet(db, "media_cleanup_day") === kstDay(nowMs);
  return !ranToday && nowMs < todayRun ? todayRun : todayRun + 86400_000;
}
export function dueNow(db, nowMs = Date.now()) {
  const kst = new Date(nowMs + 9 * 3600_000);
  return kst.getUTCHours() >= RUN_HOUR_KST && metaGet(db, "media_cleanup_day") !== kstDay(nowMs);
}
export function markRan(db, nowMs = Date.now()) { metaSet(db, "media_cleanup_day", kstDay(nowMs)); }

/** 편집기·관리자 보고(도구 media_cleanup_report) — 지금 계산한 지울 차례 + 최근 실행 */
export function cleanupReport(db, mode, max, now = new Date()) {
  const rc = retentionContext(db, mode, now);
  const plan = planCleanup(db, rc, now);
  const pub = (d) => ({ key: d.key, url: `/uploads/${d.key}`, kind: d.kind, name: d.name, bytes: d.bytes, last_used: d.last_used, delete_on: d.delete_on, days_left: d.days_left });
  const runs = db.all("SELECT run_at, mode, outcome, due, deleted, bytes FROM media_cleanup_log ORDER BY id DESC LIMIT 10");
  return {
    mode, max, since: rc.since, policy: rc.policy, today: plan.today,
    due: plan.due.map(pub), due_bytes: plan.due.reduce((n, d) => n + (d.bytes || 0), 0),
    soon: plan.soon.map(pub), kept: plan.kept, runs,
    next_run: mode === "off" ? null : new Date(nextRunAt(db, now.getTime())).toISOString(),
  };
}
