// CPU 추정 — Worker와 교회 DO가 요청 하나에 쓰는 CPU를 **V8(Node)** 에서 잰다.
//   node cloud/test/cpu-bench.mjs <worship.db 사본(쓰기 가능한 임시 사본)>
// 왜 Node인가: `wrangler dev`(workerd 로컬)는 요청별 CPU 시간을 알려 주지 않는다. Workers도 V8이라 같은 JS
// 경로(JWT 확인·JSON-RPC·도구·직렬화)를 V8에서 재면 가장 가까운 추정이 된다. DO의 sql.exec는 node:sqlite로
// 흉내 낸다(같은 SQLite C 코드). 배포 뒤 Workers Logs의 CPU 값으로 확정한다(설계 7.1 1단계 완료 기준).
// 출력은 숫자만(실데이터 없음).
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

const DB = process.argv[2];
if (!DB) { console.error("사용법: node cloud/test/cpu-bench.mjs <worship.db 임시 사본>"); process.exit(2); }

// ── DO ctx.storage 흉내(node:sqlite) ───────────────────────────────────────────
function fakeStorage(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  const cursor = (rows) => {
    let i = 0;
    return { toArray: () => rows, next: () => (i < rows.length ? { done: false, value: rows[i++] } : { done: true }), one: () => rows[0], rowsRead: 0, rowsWritten: 0 };
  };
  const multi = (q) => q.trim().replace(/;\s*$/, "").split(";").filter((s) => s.replace(/--[^\n]*\n/g, "").trim()).length > 1;
  return {
    sql: {
      exec(q, ...p) {
        if (!p.length && multi(q)) { db.exec(q); return cursor([]); }
        const st = db.prepare(q);
        return cursor(st.columns().length ? st.all(...p) : (st.run(...p), []));
      },
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
  };
}

const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
async function measure(label, fn, n = 30) {
  for (let i = 0; i < 3; i++) await fn();   // JIT 예열(실서비스의 따뜻한 격리 공간)
  const t0 = cpu();
  for (let i = 0; i < n; i++) await fn();
  const ms = (cpu() - t0) / n;
  console.log(`${label.padEnd(46)} ${ms.toFixed(2).padStart(7)} ms/요청`);
  return ms;
}

// ── 교회 DO 준비(church.js init과 같은 순서) ──────────────────────────────────────
const { setRuntime } = await import("../../core/runtime/index.js");
const { createEventBus } = await import("../../core/runtime/events.js");
const { migrate } = await import("../../core/db/migrate.js");
const reg = await import("../../core/tools/registry.js");
const { seedBuiltins } = await import("../../core/templates/builtins.js");
const { mcpActor } = await import("../../core/mcp-core.js");
const { handleToolRoute } = await import("../../adapters/http-tools.js");
const { createDoDb } = await import("../src/do-runtime.js");
const { MEMBERS_SQL, resolveActor, upsertMembers } = await import("../src/members.js");
const { createChurchMcp } = await import("../src/mcp.js");

const storage = fakeStorage(DB);
const db = createDoDb(storage);
const events = createEventBus();
setRuntime({ name: "bench", local: false, readonly: true, db, storage: { kind: "none" }, events, loadRuntimeTools: () => import("../src/cloud.tools.js") });
migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
db.exec(MEMBERS_SQL);
await reg.loadTools();
seedBuiltins(db, reg.get);
upsertMembers(db, { members: [{ email: "bench@example.org", role: "editor" }] });
const ctx = (actor) => reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly: true, actor });
const mcp = createChurchMcp({ makeCtx: ctx, readonly: true });

const services = db.all("SELECT s.id, COUNT(*) AS n FROM services s JOIN slides x ON x.service_id = s.id GROUP BY s.id ORDER BY n DESC");
const big = services[0];
console.log(`(예배 ${services.length}개 · 가장 큰 예배 ${big.n}장)\n`);

const actorOf = () => resolveActor(db, { kind: "user", id: "bench@example.org" }, { via: "mcp" });
let id = 0;
const rpc = (method, params) => mcp.fetch(new Request("http://localhost/mcp", {
  method: "POST",
  headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
  body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
}), mcpActor(actorOf())).then((r) => r.text());
const api = (tool, args) => handleToolRoute(new Request(`http://localhost/api/tools/${tool}`, { method: "POST", body: JSON.stringify(args) }),
  new URL(`http://localhost/api/tools/${tool}`), () => ctx(resolveActor(db, { kind: "user", id: "bench@example.org" }, { via: "http" }))).then((r) => r.text());

{ // 측정 전에 응답이 진짜인지 확인(빈 오류 응답을 재면 안 된다)
  const t = await rpc("tools/call", { name: "get_service", arguments: { service_id: big.id } });
  const ok = t.includes('"result"') && !t.includes('"isError":true');
  console.log(`확인: get_service MCP 응답 ${t.length}자 · ${ok ? "정상" : "오류: " + t.slice(0, 200)}`);
  if (!ok) process.exit(1);
}
console.log("── 교회 DO (요청 하나: 멤버 확인 + JSON-RPC + 도구 + 직렬화) ──");
const R = {};
R.list = await measure("MCP tools/list (26개)", () => rpc("tools/list", {}));
R.whoami = await measure("MCP whoami", () => rpc("tools/call", { name: "whoami", arguments: {} }));
R.outline = await measure(`MCP get_service_outline (${big.n}장)`, () => rpc("tools/call", { name: "get_service_outline", arguments: { service_id: big.id } }));
R.slides = await measure("MCP get_slides (100장)", () => rpc("tools/call", { name: "get_slides", arguments: { service_id: big.id, offset: 0, limit: 100 } }));
R.service = await measure(`MCP get_service (${big.n}장 → 10만 자에서 자름)`, () => rpc("tools/call", { name: "get_service", arguments: { service_id: big.id } }));
R.search = await measure("MCP search_bible(\"사랑\", 20)", () => rpc("tools/call", { name: "search_bible", arguments: { query: "사랑", limit: 20 } }));
R.passage = await measure("MCP get_bible_passage(요3:16-18)", () => rpc("tools/call", { name: "get_bible_passage", arguments: { book: "요", chapter: 3, verse_start: 16, verse_end: 18 } }));
R.httpSvc = await measure(`편집기 HTTP get_service (${big.n}장, 자르지 않음)`, () => api("get_service", { service_id: big.id }));
R.httpList = await measure("편집기 HTTP list_services", () => api("list_services", {}));

// 이전 도구의 묶음 하나(쓰기) — 기본 400행. 같은 행을 덮어쓰므로 데이터는 그대로다.
const { handleMigrate } = await import("../src/migrate-do.js");
const slideCols = db.all("PRAGMA table_info(slides)").map((c) => c.name);
const slideRows = db.all("SELECT * FROM slides ORDER BY rowid LIMIT 400").map((r) => slideCols.map((c) => r[c]));
const verseRows = db.all("SELECT id, book_order, chapter, verse, text FROM bible_verses ORDER BY id LIMIT 400").map((r) => [r.id, r.book_order, r.chapter, r.verse, r.text]);
const ftsRows = db.all("SELECT rowid, text, book_order, chapter, verse FROM bible_fts ORDER BY rowid LIMIT 400").map((r) => [r.rowid, r.text, r.book_order, r.chapter, r.verse]);
const mig = (table, columns, rows) => handleMigrate(new Request("http://localhost/_migrate/rows", { method: "POST", body: JSON.stringify({ table, columns, rows }) }), new URL("http://localhost/_migrate/rows"), db).then((r) => r.text());
console.log("\n── 이전 도구 묶음(DO 쓰기, 400행) ──");
R.migSlides = await measure("slides 400행 upsert", () => mig("slides", slideCols, slideRows), 10);
R.migVerses = await measure("bible_verses 400행 upsert", () => mig("bible_verses", ["id", "book_order", "chapter", "verse", "text"], verseRows), 10);
R.migFts = await measure("bible_fts 400행 (FTS 다시 색인)", () => mig("bible_fts", ["rowid", "text", "book_order", "chapter", "verse"], ftsRows), 10);
R.migFts100 = await measure("bible_fts 100행", () => mig("bible_fts", ["rowid", "text", "book_order", "chapter", "verse"], ftsRows.slice(0, 100)), 10);

// ── Worker: Access JWT 확인(키 캐시된 상태) + 헤더 정리 ─────────────────────────────
console.log("\n── Worker (요청 하나: JWT 서명 확인 + 내부 헤더 교체) ──");
const { verifyAccessJwt, _resetAccessCache } = await import("../src/access.js");
const subtle = webcrypto.subtle;
const kp = await subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwk = await subtle.exportKey("jwk", kp.publicKey);
const team = "https://bench.cloudflareaccess.com";
const b64u = (b) => Buffer.from(b).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const head = b64u(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
const body = b64u(JSON.stringify({ aud: ["aud-editor", "aud-mcp"], email: "bench@example.org", exp: now + 3600, iat: now, nbf: now, iss: team, type: "app", identity_nonce: "x", sub: "s", country: "KR" }));
const sig = b64u(await subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(`${head}.${body}`)));
const token = `${head}.${body}.${sig}`;
const fakeFetch = async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "RS256" }] }));
_resetAccessCache();
R.jwt = await measure("verifyAccessJwt (JWKS·키 캐시됨)", () => verifyAccessJwt(token, { teamDomain: team, auds: "aud-mcp", fetchImpl: fakeFetch }), 200);
R.headers = await measure("헤더 정리 + 새 Request(본문 스트림 유지)", async () => {
  const req = new Request("https://lyra.example.org/mcp", { method: "POST", headers: { "cf-access-jwt-assertion": token, cookie: "x", "content-type": "application/json" }, body: "{}" });
  const h = new Headers(req.headers);
  for (const k of ["x-lyra-actor", "cf-access-jwt-assertion", "cookie", "authorization"]) h.delete(k);
  h.set("x-lyra-actor", JSON.stringify({ kind: "user", id: "bench@example.org" }));
  return new Request(req, { headers: h });
}, 200);
_resetAccessCache();
const t0 = cpu(); await verifyAccessJwt(token, { teamDomain: team, auds: "aud-mcp", fetchImpl: fakeFetch }); const cold = cpu() - t0;
console.log(`${"verifyAccessJwt (첫 요청: JWKS 읽고 키 가져오기)".padEnd(46)} ${cold.toFixed(2).padStart(7)} ms/요청`);
console.log("\n" + JSON.stringify(Object.fromEntries(Object.entries(R).map(([k, v]) => [k, +v.toFixed(2)]))));
