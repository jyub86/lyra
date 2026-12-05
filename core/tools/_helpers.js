// Shared helpers for tool handlers: timestamps, position management,
// slide row (de)serialization. Position strategy is a simple dense integer
// sequence (0,1,2,...) rewritten on reorder — fine for local single-writer use.

import { actorLabel } from "./access.js";

export function nowIso() {
  return new Date().toISOString();
}

// Next append position within a parent scope.
export function nextPosition(db, table, fkCol, fkVal) {
  const row = db.query(`SELECT COALESCE(MAX(position), -1) AS m FROM ${table} WHERE ${fkCol} = ?`).get(fkVal);
  return row.m + 1;
}

// Insert at an explicit position by shifting later rows down by `count` (여러 장을 한 자리에 넣을 때 한 번만 민다).
export function makeRoom(db, table, fkCol, fkVal, position, count = 1) {
  db.query(`UPDATE ${table} SET position = position + ? WHERE ${fkCol} = ? AND position >= ?`).run(count, fkVal, position);
}

// Close the gap left by a removed row so positions stay dense.
export function closeGap(db, table, fkCol, fkVal, position) {
  db.query(`UPDATE ${table} SET position = position - 1 WHERE ${fkCol} = ? AND position > ?`).run(fkVal, position);
}

// Rewrite positions to match an explicit ordered id list (reorder_*).
export function applyOrder(db, table, ids) {
  const stmt = db.query(`UPDATE ${table} SET position = ? WHERE id = ?`);
  const tx = db.transaction((list) => {
    list.forEach((id, i) => stmt.run(i, id));
  });
  tx(ids);
}

// JSON columns on slides: background / elements (v4). rev·updated_by·updated_at은 그대로 실린다.
export function parseSlide(row) {
  if (!row) return null;
  return {
    ...row,
    background: row.background ? JSON.parse(row.background) : null,
    elements: row.elements ? JSON.parse(row.elements) : [],
  };
}

export function touchService(db, serviceId) {
  if (serviceId) db.query("UPDATE services SET updated_at = ? WHERE id = ?").run(nowIso(), serviceId);
}

// Owning service for a slide — used to bump updated_at.
export function serviceIdForSlide(db, slideId) {
  return db.query("SELECT service_id FROM slides WHERE id = ?").get(slideId)?.service_id;
}

// ===== 버전 번호(rev) — 낙관적 잠금 =====
// slides.rev  = 그 슬라이드 **내용**(background·elements·transition·hidden)의 버전.
// services.rev = 예배 **정보**(제목·날짜·테마·전환·트랙)의 버전.
// 쓰기마다 +1 하고 누가(updated_by)·언제(updated_at) 썼는지 남긴다. 쓰는 쪽이 base_rev(자기가
// 본 버전)를 주면 그 버전일 때만 쓰고, 아니면 CONFLICT — 남의 변경을 조용히 덮어쓰지 않는다.
// rev는 같은 UPDATE 문 안에서 올린다(트리거를 쓰면 행 쓰기가 두 번 일어난다 — DO 과금 단위).

export const REV_SET = "rev = rev + 1, updated_at = ?, updated_by = ?";
// actor는 ctx.actor(객체)든 예전 문자열이든 받는다 — updated_by에는 actorLabel로 글자만 남긴다.
export const revStamp = (actor) => [nowIso(), actorLabel(actor)];

// 낡은 버전으로 쓰려 할 때 던지는 오류. HTTP는 409, CLI는 종료코드 3.
export function conflictError(entity, id, baseRev, cur, extra = {}) {
  const now = cur ? `지금 ${cur.rev}` : "이미 삭제됨";
  const e = new Error(`다른 곳에서 먼저 고쳤습니다 (${entity} ${id}: 기준 버전 ${baseRev ?? "-"}, ${now})`);
  e.code = "CONFLICT";
  e.conflict = {
    entity, id, base_rev: baseRev ?? null,
    rev: cur?.rev ?? null, updated_by: cur?.updated_by ?? null, updated_at: cur?.updated_at ?? null,
    missing: !cur, ...extra,
  };
  return e;
}

// 슬라이드 한 장의 내용 컬럼을 쓴다. cols = { elements?, background?, transition?, hidden? } (이미 직렬화된 값).
// baseRev를 주면 그 버전일 때만 쓰고 아니면 CONFLICT. 성공하면 { rev, service_id }.
// 슬라이드가 없으면: baseRev가 있으면 CONFLICT(그 사이 지워짐), 없으면 null(예전 동작 — 조용히 무시).
export function writeSlide(db, id, cols, { baseRev, actor } = {}) {
  const keys = Object.keys(cols);
  if (!keys.length) throw new Error("writeSlide: 바꿀 컬럼이 없습니다");
  const guard = baseRev != null ? " AND rev = ?" : "";
  const row = db.query(
    `UPDATE slides SET ${keys.map((k) => `${k} = ?`).join(", ")}, ${REV_SET} WHERE id = ?${guard} RETURNING rev, service_id`
  ).get(...keys.map((k) => cols[k]), ...revStamp(actor), id, ...(baseRev != null ? [baseRev] : []));
  if (row) return row;
  const cur = db.query("SELECT rev, updated_by, updated_at FROM slides WHERE id = ?").get(id);
  if (!cur && baseRev == null) return null;
  throw conflictError("slide", id, baseRev, cur);
}

// 예배 정보 컬럼을 쓴다(services.rev +1). baseRev 규칙은 writeSlide와 같다. 예배가 없으면 오류.
export function writeServiceRow(db, id, cols, { baseRev, actor } = {}) {
  const keys = Object.keys(cols);
  const guard = baseRev != null ? " AND rev = ?" : "";
  const sets = [...keys.map((k) => `${k} = ?`), REV_SET].join(", ");
  const row = db.query(`UPDATE services SET ${sets} WHERE id = ?${guard} RETURNING rev`)
    .get(...keys.map((k) => cols[k]), ...revStamp(actor), id, ...(baseRev != null ? [baseRev] : []));
  if (row) return row;
  const cur = db.query("SELECT rev, updated_by, updated_at FROM services WHERE id = ?").get(id);
  if (!cur) throw new Error(`unknown service: ${id}`);
  throw conflictError("service", id, baseRev, cur);
}

// 슬라이드 행(JSON 문자열 포함) → 내용 컬럼(직렬화된 값). 실행 취소·복원에서 쓴다.
export function slideCols(s) {
  return {
    background: s.background == null ? null : JSON.stringify(s.background),
    elements: JSON.stringify(s.elements ?? []),
    transition: s.transition ?? "fade",
    hidden: s.hidden ? 1 : 0,
  };
}
