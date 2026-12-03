// 시험용 — Durable Object의 ctx.storage(sql.exec · transactionSync)를 bun:sqlite로 흉내 낸다.
// 실제 DO 검증은 wrangler dev(test/e2e-local.js)가 하고, 여기서는 어댑터·이전 도구의 논리만 빠르게 본다.
// rowsWritten은 changes()로 근사한다(실제 DO는 인덱스 쓰기까지 센다).
import { Database } from "bun:sqlite";

export function fakeDoStorage(path = ":memory:") {
  const raw = new Database(path, { create: true });
  raw.exec("PRAGMA foreign_keys = ON");
  let inTx = false;
  const cursor = (rows, written = 0) => {
    let i = 0;
    return {
      toArray: () => rows, one: () => { if (rows.length !== 1) throw new Error("one(): 행이 하나가 아닙니다"); return rows[0]; },
      next: () => (i < rows.length ? { done: false, value: rows[i++] } : { done: true }),
      rowsRead: rows.length, rowsWritten: written,
    };
  };
  const multi = (q) => q.trim().replace(/;\s*$/, "").split(";").filter((s) => s.replace(/--[^\n]*/g, "").trim()).length > 1;
  return {
    raw,
    sql: {
      exec(q, ...p) {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(q)) throw new Error("DO: 트랜잭션 문은 sql.exec로 쓸 수 없습니다");
        if (!p.length && multi(q)) { raw.exec(q); return cursor([]); }
        const st = raw.query(q);
        if (st.columnNames.length) return cursor(st.all(...p));
        const r = st.run(...p);
        // workerd 실측: FTS 가상 표 쓰기는 행당 1로 센다(내부 표는 따로 안 센다) — 같게 맞춘다.
        const fts = /^\s*INSERT\b[^(]*\b\w+_fts\b/i.test(q);
        return cursor([], fts ? (q.match(/\(\?/g) || []).length : r.changes);
      },
    },
    transactionSync(fn) {
      if (inTx) throw new Error("fake: 중첩 transactionSync");
      inTx = true;
      raw.exec("BEGIN");
      try { const r = fn(); raw.exec("COMMIT"); return r; }
      catch (e) { raw.exec("ROLLBACK"); throw e; }
      finally { inTx = false; }
    },
  };
}
