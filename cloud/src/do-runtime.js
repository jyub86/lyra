// Durable Object 런타임 — core/runtime/index.js의 세 인터페이스(db · storage · events)를 클라우드에 꽂는다.
//   db       ctx.storage.sql (동기 sql.exec · transactionSync) — 설치판 bun:sqlite와 같은 모양
//   storage  R2 바인딩 — "uploads/<이름>" 키는 R2 "media/<이름>"(내용 주소)로 옮겨 적는다
//   events   core/runtime/events.js 그대로(의존성 없음) — 구독자가 WebSocket 방이 된다
// 도구 코드는 이 차이를 모른다(설치판과 같은 Registry·도구가 그대로 돈다).
import { mediaContentType } from "./media.js";

// 위치 바인딩만(DO sql.exec 규칙 — 설치판 어댑터도 같은 규칙으로 미리 막는다).
function checkParams(params) {
  for (const p of params) {
    if (p && typeof p === "object" && !ArrayBuffer.isView(p) && !(p instanceof ArrayBuffer)) {
      throw new Error("DB: 이름 붙은 파라미터(객체)는 쓰지 않습니다 — 위치(?) 바인딩만 쓰세요");
    }
  }
  return params.map((p) => (typeof p === "boolean" ? (p ? 1 : 0) : p === undefined ? null : p));
}

// DO는 BLOB을 ArrayBuffer로 준다 — bun:sqlite처럼 Uint8Array로 맞춘다.
function normRow(row) {
  if (!row) return row;
  for (const k in row) if (row[k] instanceof ArrayBuffer) row[k] = new Uint8Array(row[k]);
  return row;
}

// stats: 이번 요청에서 읽고 쓴 행 수(무료 플랜 하루 한도 계산·측정용). 호출 쪽이 비우고 읽는다.
export function createDoDb(storage) {
  const sql = storage.sql;
  const stats = { rowsRead: 0, rowsWritten: 0 };
  const exec = (q, params) => {
    const c = sql.exec(q, ...checkParams(params));
    return c;
  };
  const tally = (c) => { stats.rowsRead += c.rowsRead; stats.rowsWritten += c.rowsWritten; };
  const stmt = (q) => ({
    get: (...p) => {
      const c = exec(q, p);
      const r = c.next();
      tally(c);
      return r.done ? null : normRow(r.value);
    },
    all: (...p) => {
      const c = exec(q, p);
      const rows = c.toArray();
      tally(c);
      return rows.map(normRow);
    },
    run: (...p) => {
      const c = exec(q, p);
      c.toArray();   // 끝까지 실행(RETURNING 없는 쓰기도 커서를 비워야 changes()가 맞다)
      tally(c);
      const r = sql.exec("SELECT changes() AS changes, last_insert_rowid() AS id").one();
      return { changes: r.changes, lastInsertRowid: r.id };
    },
  });
  let depth = 0;
  return {
    kind: "do-sqlite",
    stats,
    query: stmt,
    get: (q, ...p) => stmt(q).get(...p),
    all: (q, ...p) => stmt(q).all(...p),
    run: (q, ...p) => stmt(q).run(...p),
    // DO는 트랜잭션 문(BEGIN/SAVEPOINT)을 막고 transactionSync만 허용한다. 안에서 다시 부르면 바깥에 합친다
    // (도구는 중첩 실패를 잡아 계속 가지 않는다 — 바깥까지 함께 롤백. 설치판과 결과가 같다).
    transaction: (fn) => (...a) => {
      if (depth > 0) return fn(...a);
      depth++;
      try { return storage.transactionSync(() => fn(...a)); }
      finally { depth--; }
    },
    // 여러 문장 DDL — 마이그레이션 전용.
    exec: (q) => { const c = sql.exec(q); c.toArray(); tally(c); },
    close: () => {},
  };
}

// ── 발표 상태 저장소 (present.tools.js의 ctx.present) ─────────────────────────────────
// DO는 WebSocket을 쥔 채 메모리에서 내려갈 수 있다(Hibernation). 발표 상태를 모듈 변수에만 두면 그때 epoch가
// 바뀌어, 발표 화면이 "서버가 재시작됐다"고 보고 방금 온 휴대폰 리모컨 명령을 자기 위치로 덮어쓴다.
// → SQLite에 둔다. **세션마다 한 행**(v4.39 — 여러 발표 세션): 넘길 때마다 그 세션 행만 고친다(행 쓰기 1 — 일요일 수백 행).
//   기본 세션(main)은 예전 행 'current'를 그대로 쓴다 — 배포해도 옮길 것이 없고, 되돌려도 예전 코드가 같은 행을 읽는다.
//   다른 세션은 's:<id>'.
export const DO_SQL = `
CREATE TABLE IF NOT EXISTS present_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS do_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

const presentKey = (id) => (id === "main" ? "current" : `s:${id}`);
const parse = (v) => { try { return JSON.parse(v); } catch { return null; } };

// presenters(id) = 그 세션에 붙은 발표 화면 수(교회 DO가 WebSocket 태그로 센다).
export function createPresentStore(db, { presenters, idleMs } = {}) {
  return {
    idleMs,
    load(id = "main") {
      const r = db.get("SELECT v FROM present_state WHERE k = ?", presentKey(id));
      const st = r ? parse(r.v) : null;
      return st ? { ...st, session: id } : null;
    },
    save(st) {
      const id = st.session || "main";
      db.run("INSERT INTO present_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", presentKey(id), JSON.stringify({ ...st, session: id }));
    },
    list() {
      return db.all("SELECT k, v FROM present_state WHERE k = 'current' OR k LIKE 's:%'")
        .map((r) => { const st = parse(r.v); return st ? { ...st, session: r.k === "current" ? "main" : r.k.slice(2) } : null; })
        .filter(Boolean);
    },
    remove(id) {
      if (id === "main") return;   // 기본 세션은 비우기만 한다(present.tools.js)
      db.run("DELETE FROM present_state WHERE k = ?", presentKey(id));
    },
    presenters: (id) => (presenters ? presenters(id) : 0),
  };
}

// ── R2 저장소 ────────────────────────────────────────────────────────────────────
// 앱 키 "uploads/<이름>" ↔ R2 "media/<이름>". 그 밖(exports/…, render-cache/…)은 그대로.
const toR2 = (key) => (key.startsWith("uploads/") ? `media/${key.slice(8)}` : key);
const fromR2 = (key) => (key.startsWith("media/") ? `uploads/${key.slice(6)}` : key);

function checkKey(key) {
  const k = String(key ?? "");
  if (!k || k.startsWith("/") || k.includes("\\") || k.split("/").some((s) => s === ".." || s === "")) {
    throw new Error(`storage: 허용되지 않는 키입니다: ${JSON.stringify(key)}`);
  }
  return k;
}

// onPut(key, {size, name}) — uploads/ 아래에 쓸 때마다 부른다(교회 DO가 media 표에 등록한다).
export function createR2Storage(bucket, { onPut } = {}) {
  return {
    kind: "r2",
    // 이름 = sha256(core/lib/uploads.js saveUpload가 본다). 같은 파일은 한 번만 저장된다.
    contentAddressed: true,
    async put(key, data, { contentType, sha256, name } = {}) {
      const k = checkKey(key);
      const obj = await bucket.put(toR2(k), data, {
        httpMetadata: { contentType: contentType || mediaContentType(k) },
        ...(sha256 ? { sha256 } : {}),   // R2가 받은 내용의 sha256을 확인한다
      });
      if (onPut && k.startsWith("uploads/")) await onPut(k.slice(8), { size: obj.size, name: name ?? null, verified: sha256 ? "sha256" : null });
      return { key: k, size: obj.size };
    },
    async get(key, { range } = {}) {
      const k = checkKey(key);
      const obj = await bucket.get(toR2(k), range ? { range } : undefined);
      if (!obj) return null;
      let r;
      if (obj.range) {
        const offset = obj.range.suffix != null ? obj.size - obj.range.suffix : (obj.range.offset ?? 0);
        const length = obj.range.suffix != null ? obj.range.suffix : (obj.range.length ?? obj.size - offset);
        r = { offset, length };
      }
      return {
        key: k, size: obj.size, uploaded: obj.uploaded,
        contentType: obj.httpMetadata?.contentType || mediaContentType(k),
        ...(r && range ? { range: r } : {}),
        body: obj.body,
        arrayBuffer: () => obj.arrayBuffer(),
        bytes: async () => new Uint8Array(await obj.arrayBuffer()),
        text: () => obj.text(),
      };
    },
    async head(key) {
      const k = checkKey(key);
      const h = await bucket.head(toR2(k));
      if (!h) return null;
      return { key: k, size: h.size, uploaded: h.uploaded, contentType: h.httpMetadata?.contentType || mediaContentType(k) };
    },
    async delete(keys) {
      const list = (Array.isArray(keys) ? keys : [keys]).map((k) => toR2(checkKey(k)));
      if (list.length) await bucket.delete(list);
    },
    async list({ prefix = "", limit = 1000, cursor } = {}) {
      const r = await bucket.list({ prefix: toR2(prefix || ""), limit, cursor });
      return {
        objects: r.objects.map((o) => ({ key: fromR2(o.key), size: o.size, uploaded: o.uploaded })),
        truncated: r.truncated,
        ...(r.truncated ? { cursor: r.cursor } : {}),
      };
    },
    // localPath 없음 — 네이티브 도우미는 클라우드에 없다(그런 도구는 local이라 실리지 않는다).
  };
}
