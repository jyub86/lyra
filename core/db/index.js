// SQLite 연결 (설치판 = bun:sqlite) + 스키마 적용 (design §3, §4).
// 단일 로컬 DB 파일. bun:sqlite에는 FTS5가 들어 있다.
// getDb()는 **DB 어댑터**(core/runtime/index.js의 Db 인터페이스)를 돌려준다 — 도구는 bun:sqlite를
// 직접 보지 않는다. 클라우드에서는 같은 인터페이스를 Durable Object SQLite 위에 만든다.

import { Database } from "bun:sqlite";
import { dirname } from "node:path";
import { mkdirSync, readFileSync } from "node:fs";
import { dataPath } from "../lib/paths.js";
import { ASSETS } from "../assets.generated.js";
import { wrapBunDatabase } from "../runtime/sqlite-bun.js";
import { migrate as migrateSchema } from "./migrate.js";

export const DB_PATH = process.env.WORSHIP_DB || dataPath("worship.db");
// schema.sql은 앱의 일부다(사용자 데이터 아님) → 단일 실행파일에 심어 둔 것을 읽는다.
const SCHEMA_PATH = ASSETS.get("@schema.sql");

let _db = null;

// Applies schema.sql (idempotent — all CREATE ... IF NOT EXISTS) + column migrations.
// db = 어댑터. (런타임 중립 본체는 core/db/migrate.js — DO도 같은 걸 부른다)
export function migrate(db) {
  return migrateSchema(db, readFileSync(SCHEMA_PATH, "utf8"));
}

// bun:sqlite 파일을 열어 연결 설정(PRAGMA)을 하고 어댑터로 감싼다. 테스트가 임시 DB를 열 때도 쓴다.
export function openBunDb(path) {
  mkdirSync(dirname(path), { recursive: true });
  const raw = new Database(path, { create: true });
  // DELETE 저널 모드: WAL 사이드카(-wal/-shm)를 두지 않아 항상 단일 파일(worship.db)로 유지된다.
  // (WAL이었던 기존 DB는 여기서 자동으로 본 파일에 합쳐지고 사이드카가 삭제됨.)
  // busy_timeout: server + MCP 등 다중 프로세스의 짧은 쓰기 경합을 재시도로 흡수.
  // PRAGMA는 **연결 설정**이라 이 bun 전용 파일에만 둔다(도구·schema.sql에는 없다).
  raw.exec("PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  const db = wrapBunDatabase(raw);
  migrate(db);
  return db;
}

export function getDb() {
  if (_db) return _db;
  _db = openBunDb(DB_PATH);
  return _db;
}

export function closeDb() {
  if (_db) { _db.close(); _db = null; }
}

// `bun run core/db/index.js --reset` → drop the file-backed DB and re-create.
if (import.meta.main) {
  if (process.argv.includes("--reset")) {
    closeDb();
    const { rmSync } = await import("node:fs");
    for (const ext of ["", "-shm", "-wal"]) {
      try { rmSync(DB_PATH + ext); } catch {}
    }
    console.log("Reset DB:", DB_PATH);
  }
  getDb();
  // 기본 슬라이드 종류(builtin 템플릿)까지 시드해 리셋 직후에도 바로 추가할 수 있게 한다.
  await import("../runtime/local.js");
  const { loadTools } = await import("../tools/registry.js");
  await loadTools();
  console.log("Schema applied + builtins seeded:", DB_PATH);
}
