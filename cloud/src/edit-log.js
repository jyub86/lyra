// 바꾼 기록(edit_log) · 장의 예전 판(slide_versions) · 자동 스냅샷 — 클라우드 교회 DO 전용(2026-12-18 오너 결정 "C안").
//
// · edit_log: **성공한 쓰기 호출 한 번 = 한 줄**(편집기 HTTP · 원격 MCP · 주보 자동화). 같은 요청 안에서 쓴다.
//   글(요약)은 쓸 때 한 번 만든다(edit-summary.js — 순수 함수). 색인 하나(service_id, id) — 행 쓰기 2/호출.
//   여러 장을 한 번에 숨기면 한 줄(장 id는 MAX_IDS개까지 + 장 수).
// · slide_versions: 장의 내용이 바뀌거나(rev가 오를 때) 지워지기 **직전의 행**을 같은 문장 안에서(트리거 — INSERT … SELECT와 같다,
//   JavaScript로 풀지 않는다) 옮겨 둔다. 키 (slide_id, rev) · WITHOUT ROWID(색인 따로 없음) → 행 쓰기 1/바뀐 장.
//   ⚠️ rev 자체는 트리거로 올리지 않는다(같은 UPDATE 문 — _helpers.js). 이 트리거는 "예전 판 남기기"라는 새 일만 한다.
//   예배를 통째로 지울 때(연쇄 삭제)는 남기지 않는다 — 예배가 이미 없어서 되살릴 곳이 없다(지우기 전 스냅샷이 대신한다).
// · 자동 스냅샷: 예배마다 하루(KST) 첫 고침 전에 한 번 + 한 동작이 장을 BIG_DELETE장 이상 지우기 전에. 자동(reason "auto-…")은 예배마다 14개 — 주보 Base 등 다른 스냅샷 30개와 따로 센다(snapshot.tools.js).
// · 90일 지난 줄·판은 하루 한 번 정리한다(mcp_log와 같은 보관 기간).
// 설치판에는 없다(설치판은 읽기 전용 — CLAUDE.md v4.27). migrate.js sync · rollback.js도 옮기지 않는다(앱 표 목록에 없다).
import { summarizeEdit, editKind } from "./edit-summary.js";
import { takeSnapshot } from "../../core/tools/snapshot.tools.js";
import { actorKey } from "../../core/tools/access.js";

export const KEEP_DAYS = 90;
export const MAX_IDS = 100;       // 한 줄에 남기는 장 id 수(나머지는 수만)
export const BIG_DELETE = 10;     // 한 동작이 이만큼 이상 지우면 지우기 전에 예배 스냅샷
export const PAGE = 100;          // 기록 한 쪽

export const EDIT_LOG_SQL = `
CREATE TABLE IF NOT EXISTS edit_log (
  id          INTEGER PRIMARY KEY,  -- 넣은 순서(= 시각 순)
  at          TEXT NOT NULL,        -- ISO 시각
  service_id  TEXT NOT NULL,
  actor       TEXT,                 -- 이메일 · bot:<이름> (actorKey)
  client      TEXT,                 -- MCP 클라이언트 이름(claude-ai …) — AI 줄에만
  kind        TEXT NOT NULL,        -- person | ai | auto
  tool        TEXT NOT NULL,
  cat         TEXT,                 -- 묶기 종류(edit-summary.js)
  summary     TEXT NOT NULL,        -- "글자 고침"
  detail      TEXT,                 -- 한 줄 설명(≤120자)
  quote       TEXT,                 -- JSON [예전 글, 새 글](각 ≤40자) — 묶을 때 처음 → 마지막
  slide_ids   TEXT,                 -- JSON [id…] (MAX_IDS개까지)
  slide_count INTEGER NOT NULL DEFAULT 0,
  revs        TEXT                  -- JSON {id: 그 장이 받은 rev} — 지운 장은 null
);
CREATE INDEX IF NOT EXISTS idx_edit_log_service ON edit_log(service_id, id);
CREATE TABLE IF NOT EXISTS slide_versions (
  slide_id    TEXT NOT NULL,
  rev         INTEGER NOT NULL,     -- 이 판의 rev(그때의 slides.rev)
  service_id  TEXT NOT NULL,
  position    INTEGER,              -- 그때 자리(지운 장 되살리기)
  background  TEXT,
  elements    TEXT,
  transition  TEXT,
  hidden      INTEGER,
  made_at     TEXT,                 -- 이 판을 만든 때 · 사람(그때의 updated_at · updated_by)
  made_by     TEXT,
  replaced_at TEXT NOT NULL,        -- 바뀌거나 지워진 때(정리 기준)
  deleted     INTEGER NOT NULL DEFAULT 0,
  prev_id     TEXT,                 -- 지울 때 바로 앞 · 뒤 장(되살릴 때 그 옆으로) — 예전 DO엔 migrateEditLog가 더한다
  next_id     TEXT,
  PRIMARY KEY (slide_id, rev)
) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS slide_versions_on_update BEFORE UPDATE ON slides
  WHEN old.rev IS NOT new.rev
  BEGIN
    INSERT OR REPLACE INTO slide_versions (slide_id, rev, service_id, position, background, elements, transition, hidden, made_at, made_by, replaced_at, deleted)
    VALUES (old.id, old.rev, old.service_id, old.position, old.background, old.elements, old.transition, old.hidden, old.updated_at, old.updated_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0);
  END;
`;

// 지울 때 남기는 트리거 — 바로 앞·뒤 장 id도 같이(색인 idx_slides_service로 두 번 찾기 = 행 읽기 +2/지운 장).
// 여러 장을 한 번에 지우면 앞서 지운 장은 이미 없다 → 앞 장이 "남은 장 중 가장 가까운 앞"이 될 수 있다(undelete가 묶음으로 이어 붙인다).
export const DELETE_TRIGGER_SQL = `CREATE TRIGGER IF NOT EXISTS slide_versions_on_delete BEFORE DELETE ON slides
  WHEN EXISTS (SELECT 1 FROM services WHERE id = old.service_id)
  BEGIN
    INSERT OR REPLACE INTO slide_versions (slide_id, rev, service_id, position, background, elements, transition, hidden, made_at, made_by, replaced_at, deleted, prev_id, next_id)
    VALUES (old.id, old.rev, old.service_id, old.position, old.background, old.elements, old.transition, old.hidden, old.updated_at, old.updated_by, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 1,
      (SELECT id FROM slides WHERE service_id = old.service_id AND position < old.position ORDER BY position DESC LIMIT 1),
      (SELECT id FROM slides WHERE service_id = old.service_id AND position > old.position ORDER BY position LIMIT 1));
  END;`;

// 표·트리거 만들기 + 예전 DO(이 열이 없던 첫 판 — 스테이징)에 prev_id·next_id 열을 비파괴로 더하고 지우기 트리거를 새 것으로.
// 트리거 이름은 그대로 둔다 — Worker를 예전 판으로 되돌려도 예전 코드의 "CREATE TRIGGER IF NOT EXISTS"는 이 새 트리거를 그대로 둔다(열도 남아 있다).
export function migrateEditLog(db) {
  db.exec(EDIT_LOG_SQL);
  const cols = new Set(db.all("PRAGMA table_info(slide_versions)").map((c) => c.name));
  for (const c of ["prev_id", "next_id"]) if (!cols.has(c)) db.exec(`ALTER TABLE slide_versions ADD COLUMN ${c} TEXT`);
  const trig = db.get("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'slide_versions_on_delete'");
  if (trig && !String(trig.sql).includes("prev_id")) db.exec("DROP TRIGGER slide_versions_on_delete");
  db.exec(DELETE_TRIGGER_SQL);
}

export const HISTORY_TABLES = ["edit_log", "slide_versions"];

// 예배를 새로 만드는 도구 — 기록은 새 예배 아래에, 스냅샷은 뜨지 않는다(뜰 예배가 아직 없다).
const NEW_SERVICE = new Set(["create_service", "duplicate_service", "import_service", "build_weekly_service", "restore_snapshot_as_service"]);
// 장 내용(예전 요소)을 견줘야 하는 도구 — 쓰기 전 행을 읽는다(elements까지)
const NEEDS_OLD = new Set(["set_slide_elements", "update_slide", "remove_slide", "set_slide_hidden"]);

const kstDay = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const parseJson = (s, d = null) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };

// 인자에서 이 호출이 건드릴 장 id들(쓰기 전에 읽어 둘 것)
function argSlideIds(args) {
  const ids = [];
  if (typeof args.slide_id === "string") ids.push(args.slide_id);
  for (const k of ["slide_ids", "target_slide_ids"]) if (Array.isArray(args[k])) ids.push(...args[k].filter((x) => typeof x === "string"));
  if (Array.isArray(args.ops)) for (const o of args.ops) { const id = o?.op === "insert" ? o?.slide?.id : o?.slide_id; if (typeof id === "string") ids.push(id); }
  return [...new Set(ids)].slice(0, MAX_IDS);
}

// 한 동작이 지우는 장 수(쓰기 전 추정) — BIG_DELETE 이상이면 스냅샷
function deleteCount(db, tool, args, before) {
  if (tool === "remove_slide") return args.slide_ids?.length ? before.size : (before.size ? 1 : 0);
  if (tool === "restore_slides") return (args.ops || []).filter((o) => o?.op === "delete").length;
  if (tool === "delete_service" || tool === "set_service_slides") {
    const n = db.get("SELECT COUNT(*) AS n FROM slides WHERE service_id = ?", args.service_id)?.n || 0;
    if (tool === "delete_service") return n;
    const keep = new Set((args.slides || []).map((s) => s?.id).filter(Boolean));
    const ids = db.all("SELECT id FROM slides WHERE service_id = ?", args.service_id);
    return ids.filter((r) => !keep.has(r.id)).length;
  }
  return 0;
}

// db = DO 어댑터. exportService(serviceId) → worship-service/v2(첨부 없이) — 스냅샷용.
// 교회 DO는 servicePayload(동기 · SQL만 — 첨부마다 R2 HEAD를 하지 않는다)를 준다 → 그날 첫 저장이 첨부 수만큼 늦지 않는다.
export function createEditLog({ db, exportService = null, now = () => Date.now() } = {}) {
  const snappedDay = new Map();   // 예배 → 오늘 스냅샷을 이미 떴나(KST 날짜) — 메모리(DO가 내려가면 표를 한 번 다시 본다)
  let prunedDay = null;
  const iso = () => new Date(now()).toISOString();

  async function snapshot(serviceId, reason, actor) {
    if (!exportService) return null;
    const payload = await exportService(serviceId);   // 교회 DO에선 동기(기다리는 틈이 없다 — 다른 요청이 끼지 않는다)
    if (!payload) return null;
    return takeSnapshot(db, serviceId, payload, { reason, actor });
  }

  // 오늘 이 예배를 처음 고치나 — 그렇다면 고치기 전에 스냅샷
  async function dailySnapshot(serviceId, actor) {
    const today = kstDay(now());
    if (snappedDay.get(serviceId) === today) return false;
    const last = db.get("SELECT taken_at FROM service_snapshots WHERE service_id = ? AND reason LIKE 'auto-daily%' ORDER BY rowid DESC LIMIT 1", serviceId);
    if (last && kstDay(Date.parse(last.taken_at)) === today) { snappedDay.set(serviceId, today); return false; }
    if (!db.get("SELECT id FROM services WHERE id = ?", serviceId)) return false;
    // 빈 예배(막 만든 예배의 첫 장 더하기)는 떠 둘 것이 없다 — 날을 표시하지 않고 장이 생긴 뒤 첫 고침에서 뜬다
    if (!db.get("SELECT 1 AS x FROM slides WHERE service_id = ? LIMIT 1", serviceId)) return false;
    // 기다리기 **전에** 표시한다 — 비동기 exportService(시험 등)를 기다리는 사이 같은 예배의 다른 첫 저장이 또 뜨지 않게
    snappedDay.set(serviceId, today);
    try { await snapshot(serviceId, `auto-daily ${today}`, actor); }
    catch (e) { snappedDay.delete(serviceId); throw e; }
    return true;
  }

  function prune() {
    const today = kstDay(now());
    if (prunedDay === today) return;
    prunedDay = today;
    const meta = db.get("SELECT v FROM do_meta WHERE k = 'edit_log_pruned'");
    if (meta?.v === today) return;
    const cutoff = new Date(now() - KEEP_DAYS * 86400_000).toISOString();
    db.run("DELETE FROM edit_log WHERE at < ?", cutoff);
    db.run("DELETE FROM slide_versions WHERE replaced_at < ?", cutoff);
    db.run("INSERT INTO do_meta (k, v) VALUES ('edit_log_pruned', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", today);
  }

  return {
    // 쓰기 전 — 건드릴 장을 읽어 두고(지울 장 제목 · 예전 요소), 필요하면 스냅샷. 실패해도 쓰기는 막지 않는다.
    async before(tool, args, ctx) {
      const token = { tool: tool.name, title: tool.title, args, actor: ctx.actor, before: new Map(), serviceId: null };
      try {
        const ids = argSlideIds(args);
        if (ids.length) {
          const cols = NEEDS_OLD.has(tool.name) ? "id, service_id, position, rev, elements" : "id, service_id, position, rev";
          const rows = db.all(`SELECT ${cols} FROM slides WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY position`, ...ids);
          for (const r of rows) token.before.set(r.id, { ...r, elements: r.elements ? parseJson(r.elements, []) : [] });
        }
        token.serviceId = typeof args.service_id === "string" && !NEW_SERVICE.has(tool.name) ? args.service_id
          : token.before.values().next().value?.service_id ?? null;
        if (token.serviceId && !NEW_SERVICE.has(tool.name)) {
          const took = await dailySnapshot(token.serviceId, ctx.actor);
          if (!took && deleteCount(db, tool.name, args, token.before) >= BIG_DELETE) {
            await snapshot(token.serviceId, `auto-before-delete ${tool.name}`, ctx.actor);
          }
        }
      } catch (e) { console.error("[edit_log before]", e?.message || e); }
      return token;
    },

    // 쓴 뒤 — 한 줄 남긴다. summary = changes 기록(core/lib/changes.js)의 요약(있으면).
    after(token, result, summary) {
      if (!token) return;
      const { tool, args, actor, before } = token;
      // 어느 예배 · 어느 장 · 받은 rev
      const revs = {};
      for (const [id, rev] of Object.entries(summary?.slides || {})) revs[id] = rev;
      for (const id of summary?.removed || []) revs[id] = null;
      for (const [id, rev] of Object.entries(result?.revs || {})) if (!(id in revs)) revs[id] = rev;
      for (const id of result?.slide_ids || []) if (!(id in revs)) revs[id] = 1;
      if (typeof result?.slide_id === "string" && !(result.slide_id in revs)) revs[result.slide_id] = result.rev ?? 1;
      if (tool === "remove_slide") for (const id of before.keys()) revs[id] = null;
      else for (const id of before.keys()) if (!(id in revs) && tool !== "copy_slide_style") revs[id] = undefined;
      if (tool === "copy_slide_style") delete revs[args.source_slide_id];
      // rev를 모르는 장(결과에 없는 도구)은 지금 rev를 한 번에 읽는다
      const unknown = Object.keys(revs).filter((id) => revs[id] === undefined).slice(0, MAX_IDS);
      if (unknown.length) {
        const got = new Map(db.all(`SELECT id, rev FROM slides WHERE id IN (${unknown.map(() => "?").join(",")})`, ...unknown).map((r) => [r.id, r.rev]));
        for (const id of unknown) revs[id] = got.has(id) ? got.get(id) : null;
      }
      const serviceId = (NEW_SERVICE.has(tool) ? result?.service_id : null) ?? token.serviceId ?? summary?.service_id ?? result?.service_id ?? null;
      if (!serviceId) return;   // 예배와 상관없는 쓰기(멤버·라이브러리·템플릿·올리기) — 기록하지 않는다
      const ids = Object.keys(revs);
      const count = summary?.full ? Math.max(ids.length, result?.slide_ids?.length || 0) : ids.length;
      const s = summarizeEdit({ tool, title: token.title, args, result, before, slides: count });
      if (s.cat === "same") return;   // 아무것도 안 바뀐 저장(같은 요소를 다시 보냄)
      const keep = ids.slice(0, MAX_IDS);
      db.run(`INSERT INTO edit_log (at, service_id, actor, client, kind, tool, cat, summary, detail, quote, slide_ids, slide_count, revs)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        iso(), serviceId, actorKey(actor), actor?.via === "mcp" ? (actor.client || "MCP") : null, editKind(actor), tool,
        s.cat, s.summary, s.detail || null, s.quote ? JSON.stringify(s.quote) : null,
        keep.length ? JSON.stringify(keep) : null, count,
        keep.length ? JSON.stringify(Object.fromEntries(keep.map((id) => [id, revs[id] ?? null]))) : null);
      try { prune(); } catch (e) { console.error("[edit_log prune]", e?.message || e); }
    },
  };
}

// ── 읽기(편집자·관리자만 — history.tools.js) ───────────────────────────────────────────
const rowOut = (r) => ({
  id: r.id, at: r.at, actor: r.actor, client: r.client, kind: r.kind, tool: r.tool, cat: r.cat,
  summary: r.summary, detail: r.detail, quote: parseJson(r.quote), slide_ids: parseJson(r.slide_ids, []),
  slide_count: r.slide_count, revs: parseJson(r.revs, {}),
});

// before_id = 이 id보다 오래된 것부터(더 보기). kind = person | machine(ai+auto). slide_id = 그 장이 들어간 줄만.
export function readEditLog(db, { service_id, slide_id = null, kind = null, before_id = null, limit = PAGE } = {}) {
  const n = Math.min(Math.max(Number(limit) || PAGE, 1), 200);
  const where = ["service_id = ?"], p = [service_id];
  if (before_id != null) { where.push("id < ?"); p.push(Number(before_id)); }
  if (kind === "person") where.push("kind = 'person'");
  else if (kind === "machine") where.push("kind IN ('ai','auto')");
  if (slide_id) { where.push("instr(slide_ids, ?) > 0"); p.push(`"${slide_id}"`); }
  const rows = db.all(`SELECT * FROM edit_log WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`, ...p, n + 1);
  const more = rows.length > n;
  const entries = rows.slice(0, n).map(rowOut);
  return { entries, next_before: more ? entries[entries.length - 1].id : null, keep_days: KEEP_DAYS };
}

const versionOut = (r) => r && ({
  slide_id: r.slide_id, rev: r.rev, service_id: r.service_id, position: r.position,
  background: parseJson(r.background), elements: parseJson(r.elements, []), transition: r.transition, hidden: !!r.hidden,
  made_at: r.made_at, made_by: r.made_by, replaced_at: r.replaced_at, deleted: !!r.deleted,
  prev_id: r.prev_id ?? null, next_id: r.next_id ?? null,
});

// 그 장의 rev 판(바뀌기 전에 남긴 것). 지금 장이 그 rev면 지금 행을 준다(current: true).
export function slideVersion(db, slideId, rev) {
  const cur = db.get("SELECT id AS slide_id, rev, service_id, position, background, elements, transition, hidden, updated_at AS made_at, updated_by AS made_by FROM slides WHERE id = ?", slideId);
  if (cur && cur.rev === rev) return { ...versionOut({ ...cur, replaced_at: null, deleted: 0 }), current: true };
  return versionOut(db.get("SELECT * FROM slide_versions WHERE slide_id = ? AND rev = ?", slideId, rev)) || null;
}
// rev보다 앞선 가장 최근 판 — "이 고침 전"
export function slideVersionBefore(db, slideId, rev) {
  return versionOut(db.get("SELECT * FROM slide_versions WHERE slide_id = ? AND rev < ? ORDER BY rev DESC LIMIT 1", slideId, rev)) || null;
}
// 지운 장의 마지막 판(지워질 때 남긴 것)
export function deletedVersion(db, slideId) {
  return versionOut(db.get("SELECT * FROM slide_versions WHERE slide_id = ? AND deleted = 1 ORDER BY rev DESC LIMIT 1", slideId)) || null;
}
