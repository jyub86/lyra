// 멤버·서비스 주체 → 역할 (설계 3.6 · 3.7.3) + 편집기 "멤버 관리"(관리자)가 쓰는 표 작업.
// Worker는 Access JWT에서 **누구인지**만 뽑는다(email 또는 서비스 토큰 Client ID). 역할은 여기서 정한다.
// 표에 없으면 거절(403, "멤버로 등록되지 않았습니다") — Access를 통과했다고 Lyra 멤버인 것은 아니다.
//
// 사람이 Lyra에 들어오려면 두 곳에 있어야 한다: ① Cloudflare Access 멤버 정책(로그인 · /uploads 미디어는 Access만 본다)
// ② 이 members 표(역할). 멤버 관리 화면은 ②를 고치고, ①은 access-sync.js(스위치 — 켜져 있으면 Worker가 정책을 같이 고친다)
// 또는 사람이 따로 맞춘다. 바꾼 것은 모두 members_log에 남는다(누가·무엇을·언제).
import { ROLES } from "../../core/tools/access.js";

// 이 표들은 클라우드 DO에만 있다(설치판에는 로그인이 없다). schema.sql과 같은 규칙: IF NOT EXISTS.
// 새 열(added_by · last_seen_at)은 예전 DO에는 없다 → migrateMembers가 비파괴로 더한다.
export const MEMBERS_SQL = `
CREATE TABLE IF NOT EXISTS members (
  email      TEXT PRIMARY KEY,   -- Access 이메일(소문자)
  role       TEXT NOT NULL,      -- reviewer | editor | admin (automation은 서비스 토큰용)
  name       TEXT,               -- 표시 이름(선택)
  created_at TEXT NOT NULL,
  added_by   TEXT,               -- 더한 사람(이메일 · migrate)
  last_seen_at TEXT              -- 마지막 접속(하루 한 번만 적는다)
);
CREATE TABLE IF NOT EXISTS service_principals (
  client_id   TEXT PRIMARY KEY,  -- Access 서비스 토큰 Client ID(JWT common_name)
  name        TEXT NOT NULL,     -- 'bot:weekly-bulletin'
  role        TEXT NOT NULL,     -- 'automation'
  owner_email TEXT,
  expires_on  TEXT,              -- YYYY-MM-DD(지나면 거절)
  created_at  TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS members_log (
  at     TEXT NOT NULL,          -- ISO 시각
  actor  TEXT,                   -- 바꾼 사람(이메일 · bot:<이름> · migrate)
  action TEXT NOT NULL,          -- add | role | remove | import | access | remove_principal(서비스 토큰 등록 빼기)
  email  TEXT,                   -- 대상 멤버(remove_principal이면 서비스 토큰 이름)
  before TEXT,                   -- 바뀌기 전 역할
  after  TEXT,                   -- 바뀐 뒤 역할
  note   TEXT                    -- Access 반영 결과 등(짧게)
);
`;

// 사람 멤버가 가질 수 있는 역할(화면·도구). automation은 주보 봇 같은 서비스 토큰 몫이다.
export const MEMBER_ROLES = ["reviewer", "editor", "admin"];
// 멤버 관리 도구 이름(members.tools.js) — 교회 DO가 이 도구들의 "changed"를 편집기에 돌리지 않는다(예배 내용이 아니다).
export const MEMBER_TOOL_NAMES = new Set(["list_members", "add_member", "set_member_role", "remove_member", "remove_service_principal", "access_sync_status", "sync_access_members"]);
// 빼면 매주 일이 멈추는 서비스 토큰 — 이름을 그대로 다시 적어야(confirm) 뺀다(주보 자동화가 토요일에 조용히 멈추지 않게).
export const PROTECTED_PRINCIPALS = ["bot:weekly-bulletin"];
// Cloudflare Access 무료 플랜 좌석(로그인한 사람마다 한 자리). 멤버 수가 이만큼이면 더 받지 않는다.
export const SEAT_LIMIT = 50;
const LOG_KEEP = 1000;   // 멤버 변경은 드물다 — 1,000줄을 넘으면 오래된 것부터 지운다(가끔만)

function ensureColumn(db, table, col, decl) {
  const cols = db.all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
}

// DO가 깰 때 한 번(church.js init). 표 만들기 + 새 열 — 몇 번 불러도 같다.
export function migrateMembers(db) {
  db.exec(MEMBERS_SQL);
  ensureColumn(db, "members", "added_by", "TEXT");
  ensureColumn(db, "members", "last_seen_at", "TEXT");
  ensureColumn(db, "service_principals", "last_seen_at", "TEXT");
}

export class NotMember extends Error {
  constructor(message) { super(message); this.code = "NOT_MEMBER"; this.status = 403; }
}

const fail = (code, message) => Object.assign(new Error(message), { code });

// 마지막 접속은 **하루 한 번만** 적는다(요청마다 적으면 무료 플랜 하루 행 쓰기 10만을 갉아먹는다) — 멤버당 하루 행 쓰기 1.
// 실패해도 요청은 그대로(기록 때문에 로그인이 깨지면 안 된다).
function touch(db, table, keyCol, key, last, now) {
  if (last && last.slice(0, 10) === now.slice(0, 10)) return;
  try { db.run(`UPDATE ${table} SET last_seen_at = ? WHERE ${keyCol} = ?`, now, key); } catch {}
}

// identity = { kind: "user"|"bot", id } (Worker가 붙인 x-lyra-actor) → actor { kind, id, role, via, client }
export function resolveActor(db, identity, { via = null, today = null, now = new Date().toISOString() } = {}) {
  today ??= now.slice(0, 10);
  if (!identity || !identity.id) throw new NotMember("신원 정보가 없습니다");
  if (identity.kind === "user") {
    const row = db.get("SELECT email, role, last_seen_at FROM members WHERE email = ?", String(identity.id).toLowerCase());
    if (!row || !ROLES.includes(row.role)) throw new NotMember(`멤버로 등록되지 않았습니다: ${identity.id}`);
    touch(db, "members", "email", row.email, row.last_seen_at, now);
    return { kind: "user", id: row.email, role: row.role, via, client: null };
  }
  if (identity.kind === "bot") {
    const row = db.get("SELECT client_id, name, role, expires_on, last_seen_at FROM service_principals WHERE client_id = ?", String(identity.id));
    if (!row || !ROLES.includes(row.role)) throw new NotMember("등록되지 않은 서비스 토큰입니다");
    if (row.expires_on && row.expires_on < today) throw new NotMember(`서비스 토큰 등록이 만료됐습니다(${row.expires_on})`);
    touch(db, "service_principals", "client_id", row.client_id, row.last_seen_at, now);
    return { kind: "bot", id: row.name, role: row.role, via, client: null, expires_on: row.expires_on ?? null };
  }
  throw new NotMember("알 수 없는 신원 종류입니다");
}

// ── 감사 기록(members_log) ─────────────────────────────────────────────────────────
export function logMemberChange(db, { actor = null, action, email = null, before = null, after = null, note = null }, now = new Date().toISOString()) {
  const r = db.run("INSERT INTO members_log (at, actor, action, email, before, after, note) VALUES (?,?,?,?,?,?,?)",
    now, actor, action, email, before, after, note == null ? null : String(note).slice(0, 300));
  // 가끔(100줄마다) 오래된 줄 정리 — 행 쓰기를 아끼려고 매번 하지 않는다.
  if (r.lastInsertRowid % 100 === 0) {
    try { db.run("DELETE FROM members_log WHERE rowid <= ?", r.lastInsertRowid - LOG_KEEP); } catch {}
  }
  return r.lastInsertRowid;
}
// 같은 변경 줄에 Access 반영 결과를 덧붙인다(한 변경 = 한 줄로 읽히게).
export function noteMemberLog(db, logId, note) {
  if (!logId) return;
  try { db.run("UPDATE members_log SET note = ? WHERE rowid = ?", String(note).slice(0, 300), logId); } catch {}
}
export function readMemberLog(db, { limit = 30 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 30, 1), 200);
  return db.all("SELECT rowid AS id, at, actor, action, email, before, after, note FROM members_log ORDER BY rowid DESC LIMIT ?", n);
}

// ── 멤버 표 읽기·고치기(편집기 멤버 관리 — 도구는 members.tools.js) ──────────────────────
// 흔한 글자만 받는다(따옴표·$ 등은 거절) — 화면이 보여 주는 셸 명령(cf …)에 그대로 들어가므로.
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
export function normEmail(s) {
  const e = String(s ?? "").trim().toLowerCase();
  if (!e || e.length > 254 || !EMAIL_RE.test(e)) throw fail("INVALID_INPUT", `이메일 주소가 올바르지 않습니다: ${String(s ?? "").slice(0, 80)}`);
  return e;
}
function checkRole(role) {
  if (!MEMBER_ROLES.includes(role)) throw fail("INVALID_INPUT", `역할은 ${MEMBER_ROLES.join(" · ")} 중 하나입니다(자동화 역할은 서비스 토큰용)`);
}
const actorName = (actor) => (actor && typeof actor === "object" ? actor.id ?? null : actor ?? null);
const isSelf = (actor, email) => actor?.kind === "user" && String(actor.id || "").toLowerCase() === email;
const adminCount = (db) => db.get("SELECT COUNT(*) AS c FROM members WHERE role = 'admin'").c;

export function listMembers(db) {
  return db.all("SELECT email, role, name, created_at, added_by, last_seen_at FROM members ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, email");
}
// 서비스 토큰(주보 봇 · 방송실 PC)은 화면에서 보고 **빼기만** 한다(removePrincipal) — 더하거나 바꾸는 일은 토큰을 만드는 사람(Access)과
// migrate.js members가 한다. Client ID는 비밀값은 아니지만 화면에 낼 이유가 없어 빼 둔다(그래서 빼기도 이름으로 고른다).
export function listPrincipals(db) {
  return db.all("SELECT name, role, owner_email, expires_on, created_at, last_seen_at FROM service_principals ORDER BY name");
}

// 멤버 더하기. 이미 있으면 CONFLICT(역할을 바꾸려면 setMemberRole). 무료 좌석(50) 넘게는 받지 않는다.
export function addMember(db, { email, role, name = null }, actor, { now = new Date().toISOString(), seatLimit = SEAT_LIMIT } = {}) {
  const e = normEmail(email);
  checkRole(role);
  const nm = name == null || String(name).trim() === "" ? null : String(name).trim().slice(0, 60);
  let logId;
  db.transaction(() => {
    const had = db.get("SELECT role FROM members WHERE email = ?", e);
    if (had) throw fail("CONFLICT", `이미 멤버입니다(${e} · ${had.role}) — 역할을 바꾸려면 역할 칸을 고르세요`);
    const n = db.get("SELECT COUNT(*) AS c FROM members").c;
    if (n >= seatLimit) throw fail("FORBIDDEN", `멤버가 ${n}명입니다 — Cloudflare Access 무료 플랜은 ${seatLimit}자리까지라 더 받지 않습니다(안 쓰는 멤버를 먼저 빼세요)`);
    db.run("INSERT INTO members (email, role, name, created_at, added_by) VALUES (?,?,?,?,?)", e, role, nm, now, actorName(actor));
    logId = logMemberChange(db, { actor: actorName(actor), action: "add", email: e, after: role }, now);
  })();
  return { member: db.get("SELECT email, role, name, created_at, added_by, last_seen_at FROM members WHERE email = ?", e), log_id: logId };
}

// 역할 바꾸기. 자기 역할은 못 바꾼다(관리자가 자기를 낮추면 이 화면을 바로 잃는다 — 다른 관리자에게 부탁한다).
// 마지막 관리자는 낮출 수 없다.
export function setMemberRole(db, { email, role }, actor, { now = new Date().toISOString() } = {}) {
  const e = normEmail(email);
  checkRole(role);
  let before, logId = null;
  db.transaction(() => {
    const row = db.get("SELECT role FROM members WHERE email = ?", e);
    if (!row) throw fail("NOT_FOUND", `멤버가 아닙니다: ${e}`);
    before = row.role;
    if (before === role) return;
    if (isSelf(actor, e)) throw fail("FORBIDDEN", "자기 역할은 바꿀 수 없습니다 — 다른 관리자에게 부탁하세요");
    if (before === "admin" && adminCount(db) <= 1) throw fail("FORBIDDEN", "마지막 관리자는 낮출 수 없습니다 — 다른 사람을 먼저 관리자로 올리세요");
    db.run("UPDATE members SET role = ? WHERE email = ?", role, e);
    logId = logMemberChange(db, { actor: actorName(actor), action: "role", email: e, before, after: role }, now);
  })();
  return { email: e, before, role, changed: before !== role, log_id: logId };
}

// 멤버 빼기. 자기 자신 · 마지막 관리자는 뺄 수 없다.
export function removeMember(db, { email }, actor, { now = new Date().toISOString() } = {}) {
  const e = normEmail(email);
  let before, logId;
  db.transaction(() => {
    const row = db.get("SELECT role FROM members WHERE email = ?", e);
    if (!row) throw fail("NOT_FOUND", `멤버가 아닙니다: ${e}`);
    before = row.role;
    if (isSelf(actor, e)) throw fail("FORBIDDEN", "자기 자신은 뺄 수 없습니다 — 다른 관리자에게 부탁하세요");
    if (before === "admin" && adminCount(db) <= 1) throw fail("FORBIDDEN", "마지막 관리자는 뺄 수 없습니다 — 다른 사람을 먼저 관리자로 올리세요");
    db.run("DELETE FROM members WHERE email = ?", e);
    logId = logMemberChange(db, { actor: actorName(actor), action: "remove", email: e, before }, now);
  })();
  return { email: e, before, removed: true, log_id: logId };
}

// 서비스 토큰 등록 빼기(이름으로 — 화면에 Client ID가 없다). 그 토큰으로 오는 다음 요청부터 Lyra가 거절한다.
// Cloudflare Access의 서비스 토큰 자체는 그대로다(그건 Access에서 지운다 — 이 함수는 Cloudflare를 부르지 않는다).
// · 이름이 둘 이상이면 고르지 못하니 거절(CONFLICT) · 봇이 자기 자신은 못 뺀다 · PROTECTED_PRINCIPALS는 confirm에 이름을 그대로 적어야 뺀다.
export function removePrincipal(db, { name, confirm = null }, actor, { now = new Date().toISOString() } = {}) {
  const n = String(name ?? "").trim();
  if (!n || n.length > 100) throw fail("INVALID_INPUT", "서비스 토큰 이름을 적으세요");
  let row, logId;
  db.transaction(() => {
    const rows = db.all("SELECT client_id, role FROM service_principals WHERE name = ?", n);
    if (!rows.length) throw fail("NOT_FOUND", `등록된 서비스 토큰이 아닙니다: ${n}`);
    if (rows.length > 1) throw fail("CONFLICT", `같은 이름의 서비스 토큰이 ${rows.length}개입니다(${n}) — 화면에서는 고를 수 없습니다. migrate.js members로 정리하세요`);
    row = rows[0];
    if (actor?.kind === "bot" && actor.id === n) throw fail("FORBIDDEN", "자기 자신(이 서비스 토큰)은 뺄 수 없습니다");
    if (PROTECTED_PRINCIPALS.includes(n) && String(confirm ?? "").trim() !== n) {
      throw fail("FORBIDDEN", `${n}은(는) 주보 자동화가 쓰는 토큰이라 확인 없이 빼지 않습니다 — 정말 빼려면 confirm에 이름(${n})을 그대로 적으세요`);
    }
    db.run("DELETE FROM service_principals WHERE client_id = ?", row.client_id);
    logId = logMemberChange(db, { actor: actorName(actor), action: "remove_principal", email: n, before: row.role, note: "서비스 토큰 — Access 토큰은 따로 지운다" }, now);
  })();
  return { name: n, before: row.role, removed: true, log_id: logId };
}

// 이전 도구·관리 작업이 멤버를 넣는다(덮어쓰기 — migrate.js members). 역할 이름을 확인한다. 바뀐 멤버는 기록에 남긴다(actor = migrate).
export function upsertMembers(db, { members = [], service_principals = [] } = {}, now = new Date().toISOString()) {
  let m = 0, s = 0;
  db.transaction(() => {
    for (const x of members) {
      const email = String(x.email || "").trim().toLowerCase();
      if (!email || !ROLES.includes(x.role)) throw new Error(`잘못된 멤버: ${JSON.stringify({ email, role: x.role })}`);
      const had = db.get("SELECT role FROM members WHERE email = ?", email);
      db.run("INSERT INTO members (email, role, name, created_at, added_by) VALUES (?,?,?,?,'migrate') " +
        "ON CONFLICT(email) DO UPDATE SET role = excluded.role, name = excluded.name", email, x.role, x.name ?? null, now);
      if (!had || had.role !== x.role) logMemberChange(db, { actor: "migrate", action: "import", email, before: had?.role ?? null, after: x.role }, now);
      m++;
    }
    for (const x of service_principals) {
      if (!x.client_id || !x.name || !ROLES.includes(x.role)) throw new Error(`잘못된 서비스 주체: ${x.name ?? "?"}`);
      db.run("INSERT INTO service_principals (client_id, name, role, owner_email, expires_on, created_at) VALUES (?,?,?,?,?,?) " +
        "ON CONFLICT(client_id) DO UPDATE SET name = excluded.name, role = excluded.role, owner_email = excluded.owner_email, expires_on = excluded.expires_on",
        String(x.client_id), x.name, x.role, x.owner_email ?? null, x.expires_on ?? null, now);
      s++;
    }
  })();
  return { members: m, service_principals: s };
}

export function countMembers(db) {
  return {
    members: db.get("SELECT COUNT(*) AS c FROM members").c,
    service_principals: db.get("SELECT COUNT(*) AS c FROM service_principals").c,
  };
}
