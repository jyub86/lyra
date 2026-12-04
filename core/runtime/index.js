// 런타임 — 도구(Tool Registry)가 기대는 바깥 세계 세 가지를 한 곳에서 받는다.
//
//   db       동기 SQL            (지금: bun:sqlite · 나중: Durable Object ctx.storage.sql)
//   storage  파일 저장소(비동기)  (지금: data/ 아래 node:fs · 나중: R2)
//   events   발행/구독 버스       (지금: 프로세스 안 · 나중: DO 안의 WebSocket 방)
//
// 도구와 Registry는 **이 인터페이스만** 쓴다. bun:sqlite·node:fs·EventEmitter를 직접 부르지
// 않는다. 그래서 클라우드(Durable Object) 런타임을 더할 때 도구 코드를 고치지 않고
// setRuntime()에 다른 구현을 꽂으면 된다. 설치판(Bun)은 core/runtime/local.js가 꽂는다.
//
// ── DB 어댑터 (Db) ─────────────────────────────────────────────────────────────
//   db.query(sql)            → Stmt { get(...p) → row|null, all(...p) → row[], run(...p) → { changes, lastInsertRowid } }
//   db.get(sql, ...p) / db.all(sql, ...p) / db.run(sql, ...p)   위의 한 줄짜리
//   db.transaction(fn)       → (...args) => fn(...args)를 한 트랜잭션으로. 안에서 다시 부르면 바깥에 합쳐진다.
//   db.exec(sql)             여러 문장 DDL — **마이그레이션 전용**(도구에서 쓰지 않는다)
//   규칙(Durable Object에 그대로 맞추기 위해):
//     · 바인딩은 위치(?)만. 이름 붙은 파라미터($name, 객체) 금지 — DO sql.exec는 위치 바인딩만 받는다.
//     · 도구 안에서 PRAGMA·BEGIN/COMMIT/SAVEPOINT 금지 — DO는 sql.exec로 트랜잭션 문을 막고
//       transactionSync(fn)만 허용한다. 트랜잭션은 반드시 db.transaction(fn)으로.
//     · 동기 API. DO의 sql.exec / transactionSync도 동기라 도구 코드를 그대로 옮길 수 있다.
//
// ── 파일 저장소 (Storage) ── 키는 "uploads/…", "exports/…", "render-cache/…", "source/…" ──
//   put(key, data, { contentType }?)  → { key, size }        data = Uint8Array|ArrayBuffer|Blob|string|ReadableStream
//   get(key, { range }?)              → null | { key, size, contentType, range?, body, arrayBuffer(), bytes(), text() }
//                                        range = { offset, length? } | { suffix }   (R2와 같은 모양)
//   head(key)                         → null | { key, size, uploaded: Date, contentType }
//   delete(key | key[])               → void
//   list({ prefix, limit, cursor }?)  → { objects: [{ key, size, uploaded }], truncated, cursor? }
//   localPath(key)                    → 실제 파일 경로 — **로컬 전용**(ffmpeg·LibreOffice 등 네이티브
//                                        도우미가 쓴다). 클라우드 구현에는 없다(undefined).
//
// ── 이벤트 버스 (Events) ────────────────────────────────────────────────────────
//   publish(topic, payload)      동기·발사 후 잊기. 구독자가 던져도 발행한 쪽(이미 커밋된 쓰기)은 실패하지 않는다.
//   subscribe(topic, fn)         → unsubscribe()
//   주제: "changed"(내용 바뀜 → 편집기·발표 새로고침), "present"(발표 상태)
//
// ── present (선택) ──────────────────────────────────────────────────────────────
//   발표 상태 저장소 { load() → state|null, save(state) } (present.tools.js). 없으면 프로세스 메모리
//   (설치판 — 서버를 다시 켜면 epoch가 바뀐다). 클라우드 DO는 SQLite 표에 둔다(Hibernation 뒤에도 이어지게).
//
// ── readonly 플래그 ─────────────────────────────────────────────────────────────
//   runtime.readonly === true 면 registry.execute()가 읽기(read)·발표(live) 외 도구를 READONLY로 거절한다.
//   설치판은 LYRA_READONLY 환경변수로 켠다(core/runtime/local.js).
//
// ── local 플래그 ────────────────────────────────────────────────────────────────
//   runtime.local === true 일 때만 "로컬 전용" 도구(ffmpeg·LibreOffice·poppler·크롬·폴더 경로·
//   자동 업데이트)를 싣는다. 도구 정의의 `local: true`가 그 표시다(registry.js 참고).

let current = null;

export function setRuntime(rt) {
  // db는 게터일 수 있다(처음 쓸 때 연다) — 여기서 읽어 버리면 DB 파일이 미리 생긴다.
  if (!rt || !("db" in rt) || !rt.storage || !rt.events) throw new Error("setRuntime: db, storage, events가 모두 필요합니다");
  current = rt;
  return rt;
}

export function hasRuntime() {
  return current != null;
}

export function getRuntime() {
  if (!current) {
    throw new Error("Lyra 런타임이 아직 준비되지 않았습니다 — 진입점에서 core/runtime/local.js를 먼저 불러오세요");
  }
  return current;
}
