// 이전 도구(cloud/migrate/migrate.js)가 부르는 DO 쪽 끝점 — Worker가 LYRA_MIGRATE_TOKEN을 확인한 뒤에만 닿는다.
//
//   GET  /_migrate/status                → 표마다 열 이름·행 수 + 멤버 수
//   POST /_migrate/rows                  → { table, columns, rows:[[…]] } 한 트랜잭션으로 넣기(멱등: 덮어쓰기)
//   POST /_migrate/members               → { members:[{email,role,name?}], service_principals:[…] }
//   GET  /_migrate/dump?table=&after=&limit=  → rowid 순서로 행(검증용 · 되돌리기 cloud/migrate/rollback.js)
//   POST /_migrate/prune                 → { table, keys:[…] } 원본에서 지워진 행을 지운다(옮기는 날 다시 맞추기 — migrate.js sync).
//                                          앱 표만(PRUNABLE) · templates는 custom만 · settings·콘텐츠 표는 거절.
//                                          클라우드가 쓰기 가능(LYRA_READONLY=0)이면 거절한다 — 클라우드에서 고친 것을 지우지 않게.
//
// 하루 행 쓰기 한도(무료 10만)를 지키려면 **실제로 몇 행을 썼는지** 알아야 한다 → 응답마다
// sql.exec 커서의 rowsWritten 합계를 돌려준다(인덱스·FTS 내부 표까지 SQLite가 센 값).
// 한 번에 넣는 양은 이전 도구가 정한다(작게 — DO CPU 한도가 무료 플랜에서 10ms일 수 있다, 설계 8.1).
import { json } from "../../adapters/http-tools.js";
import { upsertMembers, countMembers } from "./members.js";

// 옮길 수 있는 표와 충돌 기준(기본 키). FTS는 rowid로 덮어쓴다.
// library_index(맥 폴더 색인)는 옮기지 않는다(설계 3.5).
export const TABLES = {
  services: { pk: ["id"] }, slides: { pk: ["id"] }, templates: { pk: ["id"] }, custom_themes: { pk: ["id"] },
  settings: { pk: ["key"] }, service_snapshots: { pk: ["id"] },
  hymns: { pk: ["number"] }, hymn_verses: { pk: ["id"] }, hymns_fts: { fts: true },
  songs: { pk: ["id"] }, song_pages: { pk: ["id"] }, songs_fts: { fts: true },
  responsive_readings: { pk: ["number"] }, reading_segments: { pk: ["id"] }, readings_fts: { fts: true },
  bible_books: { pk: ["book_order"] }, bible_aliases: { pk: ["alias"] }, bible_verses: { pk: ["id"] }, bible_fts: { fts: true },
};

// 다시 맞추기(sync)에서 지울 수 있는 표 — 원본(설치판)에서 지운 예배·장·템플릿·스냅샷·찬양.
// settings(클라우드에만 있는 mcp_max_role 등)·성경/찬송/교독문(설치판에서 안 바뀐다)은 지우지 않는다.
export const PRUNABLE = {
  services: "id", slides: "id", templates: "id", custom_themes: "id", service_snapshots: "id",
  songs: "id", song_pages: "id", songs_fts: "rowid",
};
const MAX_PRUNE = 500;

// DO는 문장 하나에 바인딩 100개까지 받는다(D1과 같은 한도로 보고 맞춘다).
const MAX_PARAMS = 100;
const IDENT = /^[a-z_][a-z0-9_]*$/;

function columnsOf(db, table) {
  return db.all(`PRAGMA table_info(${table})`).map((c) => c.name);
}

function insertRows(db, table, columns, rows) {
  const meta = TABLES[table];
  if (!meta) throw Object.assign(new Error(`옮길 수 없는 표입니다: ${table}`), { status: 400 });
  if (!Array.isArray(columns) || !columns.length || !columns.every((c) => IDENT.test(c))) {
    throw Object.assign(new Error("columns가 잘못됐습니다"), { status: 400 });
  }
  const have = new Set(columnsOf(db, table));
  const cols = columns.map((c) => (c === "rowid" && meta.fts ? "rowid" : c));
  for (const c of cols) if (c !== "rowid" && !have.has(c)) throw Object.assign(new Error(`${table}에 ${c} 열이 없습니다`), { status: 400 });
  if (meta.fts && cols[0] !== "rowid") throw Object.assign(new Error("FTS 표는 첫 열이 rowid여야 합니다"), { status: 400 });
  if (!Array.isArray(rows) || rows.some((r) => !Array.isArray(r) || r.length !== cols.length)) {
    throw Object.assign(new Error("rows 모양이 columns와 맞지 않습니다"), { status: 400 });
  }
  const per = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
  const one = `(${cols.map(() => "?").join(",")})`;
  const head = meta.fts
    ? `INSERT OR REPLACE INTO ${table} (${cols.join(",")}) VALUES `
    : `INSERT INTO ${table} (${cols.join(",")}) VALUES `;
  const setCols = cols.filter((c) => !meta.pk?.includes(c));
  const tail = meta.fts ? ""
    : setCols.length
      ? ` ON CONFLICT(${meta.pk.join(",")}) DO UPDATE SET ${setCols.map((c) => `${c} = excluded.${c}`).join(", ")}`
      : ` ON CONFLICT(${meta.pk.join(",")}) DO NOTHING`;
  db.transaction(() => {
    for (let i = 0; i < rows.length; i += per) {
      const chunk = rows.slice(i, i + per);
      db.run(head + chunk.map(() => one).join(",") + tail, ...chunk.flat());
    }
  })();
  return rows.length;
}

function pruneRows(db, table, keys) {
  const pk = PRUNABLE[table];
  if (!pk) throw Object.assign(new Error(`지울 수 없는 표입니다: ${table}`), { status: 400 });
  if (!Array.isArray(keys) || keys.length > MAX_PRUNE || keys.some((k) => typeof k !== "string" && typeof k !== "number")) {
    throw Object.assign(new Error(`keys는 ${MAX_PRUNE}개 이하의 값 배열이어야 합니다`), { status: 400 });
  }
  // 기본 템플릿(builtin)은 클라우드가 스스로 시드한다 — 지우지 않는다.
  const guard = table === "templates" ? " AND kind = 'custom'" : "";
  let deleted = 0;
  db.transaction(() => {
    for (let i = 0; i < keys.length; i += MAX_PARAMS) {
      const chunk = keys.slice(i, i + MAX_PARAMS);
      // 예배를 지우면 그 장도 지운다(외래키 연쇄에 기대지 않는다 — 원본에서도 함께 지워졌다).
      if (table === "services") db.run(`DELETE FROM slides WHERE service_id IN (${chunk.map(() => "?").join(",")})`, ...chunk);
      deleted += db.query(`DELETE FROM ${table} WHERE ${pk} IN (${chunk.map(() => "?").join(",")})${guard}`).run(...chunk).changes ?? 0;
    }
  })();
  return deleted;
}

function status(db) {
  const tables = {};
  for (const t of Object.keys(TABLES)) {
    try { tables[t] = { columns: columnsOf(db, t), rows: db.get(`SELECT COUNT(*) AS c FROM ${t}`).c }; }
    catch (e) { tables[t] = { error: e.message }; }
  }
  return { tables, ...countMembers(db) };
}

export async function handleMigrate(request, url, db, { readonly = true } = {}) {
  const before = { r: db.stats.rowsRead, w: db.stats.rowsWritten };
  const measured = (body) => json({ ...body, rows_written: db.stats.rowsWritten - before.w, rows_read: db.stats.rowsRead - before.r });
  try {
    if (url.pathname === "/_migrate/status" && request.method === "GET") return measured({ ...status(db), readonly });
    if (url.pathname === "/_migrate/prune" && request.method === "POST") {
      if (!readonly) return json({ error: "클라우드가 쓰기 가능 상태입니다 — 다시 맞추기(지우기)는 읽기 전용일 때만 합니다", code: "WRITABLE" }, 409);
      const { table, keys } = await request.json();
      return measured({ table, deleted: pruneRows(db, table, keys) });
    }
    if (url.pathname === "/_migrate/rows" && request.method === "POST") {
      const { table, columns, rows } = await request.json();
      const n = insertRows(db, table, columns, rows);
      return measured({ table, inserted: n });
    }
    if (url.pathname === "/_migrate/members" && request.method === "POST") {
      return measured(upsertMembers(db, await request.json()));
    }
    if (url.pathname === "/_migrate/dump" && request.method === "GET") {
      const table = url.searchParams.get("table");
      if (!TABLES[table]) return json({ error: `모르는 표: ${table}` }, 400);
      const after = Number(url.searchParams.get("after") ?? 0);
      const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit") ?? 500)));
      const rows = db.all(`SELECT rowid AS __rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`, after, limit);
      return measured({ table, rows, next: rows.length === limit ? rows[rows.length - 1].__rowid : null });
    }
    return json({ error: "not found" }, 404);
  } catch (e) {
    return json({ error: e.message }, e.status || 500);
  }
}
