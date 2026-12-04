// 멤버·서비스 주체 → 역할 (설계 3.6 · 3.7.3).
// Worker는 Access JWT에서 **누구인지**만 뽑는다(email 또는 서비스 토큰 Client ID). 역할은 여기서 정한다.
// 표에 없으면 거절(403, "멤버로 등록되지 않았습니다") — Access를 통과했다고 Lyra 멤버인 것은 아니다.
import { ROLES } from "../../core/tools/access.js";

// 이 표들은 클라우드 DO에만 있다(설치판에는 로그인이 없다). schema.sql과 같은 규칙: IF NOT EXISTS.
export const MEMBERS_SQL = `
CREATE TABLE IF NOT EXISTS members (
  email      TEXT PRIMARY KEY,   -- Access 이메일(소문자)
  role       TEXT NOT NULL,      -- reviewer | automation | editor | admin
  name       TEXT,               -- 표시 이름(선택)
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS service_principals (
  client_id   TEXT PRIMARY KEY,  -- Access 서비스 토큰 Client ID(JWT common_name)
  name        TEXT NOT NULL,     -- 'bot:weekly-bulletin'
  role        TEXT NOT NULL,     -- 'automation'
  owner_email TEXT,
  expires_on  TEXT,              -- YYYY-MM-DD(지나면 거절)
  created_at  TEXT NOT NULL
);
`;

export class NotMember extends Error {
  constructor(message) { super(message); this.code = "NOT_MEMBER"; this.status = 403; }
}

// identity = { kind: "user"|"bot", id } (Worker가 붙인 x-lyra-actor) → actor { kind, id, role, via, client }
export function resolveActor(db, identity, { via = null, today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!identity || !identity.id) throw new NotMember("신원 정보가 없습니다");
  if (identity.kind === "user") {
    const row = db.get("SELECT email, role FROM members WHERE email = ?", String(identity.id).toLowerCase());
    if (!row || !ROLES.includes(row.role)) throw new NotMember(`멤버로 등록되지 않았습니다: ${identity.id}`);
    return { kind: "user", id: row.email, role: row.role, via, client: null };
  }
  if (identity.kind === "bot") {
    const row = db.get("SELECT client_id, name, role, expires_on FROM service_principals WHERE client_id = ?", String(identity.id));
    if (!row || !ROLES.includes(row.role)) throw new NotMember("등록되지 않은 서비스 토큰입니다");
    if (row.expires_on && row.expires_on < today) throw new NotMember(`서비스 토큰 등록이 만료됐습니다(${row.expires_on})`);
    return { kind: "bot", id: row.name, role: row.role, via, client: null, expires_on: row.expires_on ?? null };
  }
  throw new NotMember("알 수 없는 신원 종류입니다");
}

// 이전 도구·관리 작업이 멤버를 넣는다(덮어쓰기). 역할 이름을 확인한다.
export function upsertMembers(db, { members = [], service_principals = [] } = {}, now = new Date().toISOString()) {
  let m = 0, s = 0;
  db.transaction(() => {
    for (const x of members) {
      const email = String(x.email || "").trim().toLowerCase();
      if (!email || !ROLES.includes(x.role)) throw new Error(`잘못된 멤버: ${JSON.stringify({ email, role: x.role })}`);
      db.run("INSERT INTO members (email, role, name, created_at) VALUES (?,?,?,?) " +
        "ON CONFLICT(email) DO UPDATE SET role = excluded.role, name = excluded.name", email, x.role, x.name ?? null, now);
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
