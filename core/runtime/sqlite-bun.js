// DB 어댑터 — bun:sqlite 구현 (설치판). 인터페이스는 core/runtime/index.js 참고.
// Durable Object 구현은 같은 모양을 ctx.storage.sql.exec / transactionSync 위에 만든다:
//   query(sql).get  → sql.exec(sql, ...p).toArray()[0] ?? null
//   run             → exec 후 SELECT changes(), last_insert_rowid()
//   transaction(fn) → (...a) => depth ? fn(...a) : storage.transactionSync(() => fn(...a))

// 위치 바인딩만 허용한다(DO와 같은 규칙). 객체를 넘기면 bun은 이름 바인딩으로 받아 주지만
// DO에선 깨지므로 여기서 미리 막는다. Uint8Array(BLOB)·null·숫자·문자열은 그대로 통과.
function checkParams(params) {
  for (const p of params) {
    if (p && typeof p === "object" && !ArrayBuffer.isView(p) && !(p instanceof ArrayBuffer)) {
      throw new Error("DB: 이름 붙은 파라미터(객체)는 쓰지 않습니다 — 위치(?) 바인딩만 쓰세요");
    }
  }
  return params;
}

export function wrapBunDatabase(raw) {
  const stmt = (sql) => {
    const st = raw.query(sql);   // bun이 SQL 문자열별로 컴파일 결과를 캐시한다
    return {
      get: (...p) => st.get(...checkParams(p)) ?? null,
      all: (...p) => st.all(...checkParams(p)),
      run: (...p) => {
        const r = st.run(...checkParams(p));
        return { changes: r.changes, lastInsertRowid: r.lastInsertRowid };
      },
    };
  };
  return {
    kind: "bun-sqlite",
    query: stmt,
    get: (sql, ...p) => stmt(sql).get(...p),
    all: (sql, ...p) => stmt(sql).all(...p),
    run: (sql, ...p) => stmt(sql).run(...p),
    // bun의 transaction은 안에서 다시 부르면 SAVEPOINT로 중첩된다. 도구는 중첩 실패를
    // 잡아서 계속 가는 코드를 쓰지 않으므로(바깥까지 함께 롤백) DO의 평탄화와 결과가 같다.
    transaction: (fn) => raw.transaction(fn),
    exec: (sql) => { raw.exec(sql); },
    close: () => raw.close(),
  };
}
