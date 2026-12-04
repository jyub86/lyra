// 스키마 적용 + 비파괴 마이그레이션 — 런타임 중립(어댑터 db만 쓴다).
// schema.sql은 전부 CREATE … IF NOT EXISTS라 몇 번 돌려도 같다. 예전 DB에 없는 컬럼만
// ALTER로 더한다(데이터는 건드리지 않는다). Durable Object에서도 같은 함수를 부른다.

// 표에 컬럼이 없으면 더한다. PRAGMA table_info는 마이그레이션에서만 쓴다(도구 코드에서는 금지).
function ensureColumn(db, table, col, decl) {
  const cols = db.all(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${decl}`);
}

export function migrate(db, schemaSql) {
  db.exec(schemaSql); // 여러 문장 — exec만 전부 실행한다
  // v4.1: additive columns on services (kept for DBs created before v4.1)
  ensureColumn(db, "services", "theme_overrides", "TEXT");
  ensureColumn(db, "services", "transition", "TEXT DEFAULT 'none'");
  // v4.5: 슬라이드 숨기기(발표에서 건너뜀)
  ensureColumn(db, "slides", "hidden", "INTEGER NOT NULL DEFAULT 0");
  // v4.6: 사운드 트랙(여러 슬라이드 구간에 걸쳐 재생되는 배경 음악 목록)
  ensureColumn(db, "services", "tracks", "TEXT");
  // v4.21: 버전 번호(낙관적 잠금) — 쓰기마다 rev+1, 낡은 base_rev로 쓰면 CONFLICT.
  // 기존 행은 1에서 시작한다(DEFAULT). 몇 번 돌려도 같다.
  ensureColumn(db, "slides", "rev", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "slides", "updated_at", "TEXT");
  ensureColumn(db, "slides", "updated_by", "TEXT");
  ensureColumn(db, "services", "rev", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "services", "updated_by", "TEXT");
  // v4.26: 누가 만든 예배인가(actorKey) — 자동화 역할(토요일 주보 봇)은 자기가 만든 예배에서만 장을 지운다(설계 3.7.3).
  // 예전 행·이전한 행은 NULL(= 봇이 만든 것이 아니다).
  ensureColumn(db, "services", "created_by", "TEXT");
  return db;
}
