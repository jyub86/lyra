// 예배 스냅샷 — 손대기 전에 예배를 통째로(첨부 제외) 떠 두고, 필요하면 import_service로 되살린다.
// build_weekly_service가 Base를 복제하기 전에 뜬다(예전 data/base-backups/*.json 파일을 대신한다 — 설계 3.7.6).
// 표: service_snapshots (core/db/schema.sql). 예배마다 두 칸으로 따로 센다(2026-12-18 오너 결정):
//   자동(reason "auto-…" — 클라우드 기록의 하루 첫 고침 전 · 10장 이상 지우기 전) = 최근 SNAPSHOT_KEEP_AUTO개,
//   그 밖(build_weekly_service의 Base 등) = 최근 SNAPSHOT_KEEP개. 한 칸이 넘쳐도 다른 칸은 지우지 않는다 —
//   자동 스냅샷이 주보 Base 스냅샷을 밀어내지 못한다.
// 런타임 중립: DB 어댑터만 쓴다.
import { register } from "./registry.js";
import { ulid } from "../lib/ulid.js";
import { nowIso } from "./_helpers.js";
import { actorLabel, roleAtLeast } from "./access.js";

export const SNAPSHOT_KEEP = 30;
export const SNAPSHOT_KEEP_AUTO = 14;
export const AUTO_REASON = "auto-";
const AUTO_WHERE = "reason LIKE 'auto-%'";
const OTHER_WHERE = "(reason IS NULL OR reason NOT LIKE 'auto-%')";

// payload = export_service 결과(worship-service/v2). 호출하는 쪽의 트랜잭션 안에서 불러도 된다(동기).
export function takeSnapshot(db, serviceId, payload, { reason = null, actor = null } = {}) {
  const id = ulid();
  db.query(
    `INSERT INTO service_snapshots (id, service_id, title, slides, reason, taken_at, taken_by, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, serviceId, payload?.title ?? null, (payload?.slides || []).length, reason, nowIso(), actorLabel(actor), JSON.stringify(payload));
  // 오래된 것부터 지운다 — 넣은 순서(rowid)로, **방금 넣은 것과 같은 칸에서만**. ulid는 같은 밀리초 안에서 순서를 보장하지 않는다.
  const auto = typeof reason === "string" && reason.startsWith(AUTO_REASON);
  const pool = auto ? AUTO_WHERE : OTHER_WHERE;
  db.query(
    `DELETE FROM service_snapshots WHERE service_id = ? AND ${pool} AND rowid NOT IN
       (SELECT rowid FROM service_snapshots WHERE service_id = ? AND ${pool} ORDER BY rowid DESC LIMIT ?)`
  ).run(serviceId, serviceId, auto ? SNAPSHOT_KEEP_AUTO : SNAPSHOT_KEEP);
  return id;
}

register({
  name: "get_service_snapshots",
  title: "예배 스냅샷 보기",
  access: "read",
  // 자동 스냅샷(클라우드 기록)은 기록이다 → 편집자·관리자만(오너 결정 2026-12-18 "기록은 편집자·관리자만").
  // 자동화 봇은 주보 스킬이 Base가 바뀌었을 때 최근 Base 스냅샷과 비교하느라 이 도구를 원격 MCP로 부른다 →
  // 봇에게는 그 밖의 스냅샷(build_weekly_service의 Base 등)만 남긴다. 검토자(방송실 PC 토큰 포함)는 부를 수 없다.
  min_role: "automation",
  description: "예배 스냅샷(손대기 전에 떠 둔 사본) 목록을 최신순으로 돌려준다. build_weekly_service가 Base를 복제하기 전에 " +
    `하나씩 뜬다(예배마다 최근 ${SNAPSHOT_KEEP}개 — 클라우드 기록의 자동 스냅샷(reason "auto-…")은 따로 최근 ${SNAPSHOT_KEEP_AUTO}개). snapshot_id를 주면 그 스냅샷의 payload(worship-service/v2)까지 준다 — ` +
    "import_service(payload)에 그대로 넘기면 그 시점의 예배가 새 예배로 되살아난다. 자동 스냅샷은 편집자·관리자에게만 보인다(자동화 봇에겐 그 밖의 것만).",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string", description: "이 예배의 스냅샷만(생략=전체)" },
      snapshot_id: { type: "string", description: "이 스냅샷 하나를 payload까지" },
    },
  },
  handler: ({ service_id, snapshot_id }, { db, actor }) => {
    // 설치판(actor 없음 · 로컬 관리자)·편집자·관리자 = 전부, 자동화 봇 = 자동 스냅샷 빼고
    const all = !actor?.role || roleAtLeast(actor.role, "editor");
    const only = all ? "" : ` AND ${OTHER_WHERE}`;
    if (snapshot_id) {
      const r = db.query(`SELECT * FROM service_snapshots WHERE id = ?${only}`).get(snapshot_id);
      if (!r) throw new Error(`unknown snapshot: ${snapshot_id}`);
      return { ...r, payload: JSON.parse(r.payload) };
    }
    const cols = "id, service_id, title, slides, reason, taken_at, taken_by, length(payload) AS bytes";
    const rows = service_id
      ? db.query(`SELECT ${cols} FROM service_snapshots WHERE service_id = ?${only} ORDER BY rowid DESC`).all(service_id)
      : db.query(`SELECT ${cols} FROM service_snapshots WHERE 1 = 1${only} ORDER BY rowid DESC`).all();
    return { snapshots: rows };
  },
});
