// 런타임 어댑터(DB · 파일 저장소 · 이벤트 버스)와 "로컬 전용" 경계.
import { test, expect, describe } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setup, rejects } from "./_setup.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { db, rt, reg } = await setup();

describe("DB 어댑터 (bun:sqlite)", () => {
  test("query/get/all/run — get은 없으면 null, run은 changes", () => {
    db.run("CREATE TABLE IF NOT EXISTS t_a (id INTEGER PRIMARY KEY, v TEXT)");
    db.run("DELETE FROM t_a");
    const r = db.run("INSERT INTO t_a (v) VALUES (?)", "x");
    expect(r.changes).toBe(1);
    expect(typeof Number(r.lastInsertRowid)).toBe("number");
    expect(db.get("SELECT v FROM t_a WHERE v = ?", "x")).toEqual({ v: "x" });
    expect(db.get("SELECT v FROM t_a WHERE v = ?", "none")).toBeNull();
    expect(db.query("SELECT v FROM t_a").all()).toEqual([{ v: "x" }]);
    expect(db.run("UPDATE t_a SET v = ? WHERE v = ?", "y", "nope").changes).toBe(0);
  });

  test("transaction(fn) — 던지면 전부 롤백, 안쪽 호출은 바깥과 함께 롤백", () => {
    db.run("CREATE TABLE IF NOT EXISTS t_b (v TEXT)");
    db.run("DELETE FROM t_b");
    const inner = db.transaction(() => db.run("INSERT INTO t_b VALUES ('inner')"));
    const outer = db.transaction(() => { db.run("INSERT INTO t_b VALUES ('outer')"); inner(); throw new Error("boom"); });
    expect(() => outer()).toThrow("boom");
    expect(db.all("SELECT * FROM t_b")).toEqual([]);
    db.transaction((a) => db.run("INSERT INTO t_b VALUES (?)", a))("ok");
    expect(db.all("SELECT * FROM t_b")).toEqual([{ v: "ok" }]);
  });

  test("이름 붙은 파라미터(객체)는 거부 — DO sql.exec는 위치 바인딩만 받는다", () => {
    expect(() => db.get("SELECT ?", { $a: 1 })).toThrow(/위치/);
    expect(db.get("SELECT ? AS b", new Uint8Array([1, 2])).b).toBeInstanceOf(Uint8Array);   // BLOB은 통과
  });

  test("마이그레이션은 여러 번 돌려도 같다 + rev 컬럼이 있다", async () => {
    const { migrate } = await import("../core/db/index.js");
    migrate(db); migrate(db);
    const cols = (t) => db.all(`PRAGMA table_info(${t})`).map((c) => c.name);
    expect(cols("slides")).toEqual(expect.arrayContaining(["rev", "updated_at", "updated_by"]));
    expect(cols("services")).toEqual(expect.arrayContaining(["rev", "updated_by"]));
  });
});

describe("파일 저장소 (node:fs)", () => {
  const st = rt.storage;
  test("put/get/head/delete", async () => {
    await st.put("uploads/a.txt", "hello world");
    expect((await st.head("uploads/a.txt")).size).toBe(11);
    expect(await (await st.get("uploads/a.txt")).text()).toBe("hello world");
    expect(await st.get("uploads/none.txt")).toBeNull();
    expect(await st.head("uploads/none.txt")).toBeNull();
    await st.delete("uploads/a.txt");
    expect(await st.head("uploads/a.txt")).toBeNull();
  });

  test("범위 읽기 {offset,length} · {suffix} · 범위 밖은 RANGE", async () => {
    await st.put("uploads/r.bin", new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
    const a = await st.get("uploads/r.bin", { range: { offset: 2, length: 3 } });
    expect(a.range).toEqual({ offset: 2, length: 3 });
    expect([...(await a.bytes())]).toEqual([2, 3, 4]);
    const b = await st.get("uploads/r.bin", { range: { suffix: 4 } });
    expect([...(await b.bytes())]).toEqual([6, 7, 8, 9]);
    const c = await st.get("uploads/r.bin", { range: { offset: 8 } });
    expect([...(await c.bytes())]).toEqual([8, 9]);
    const e = await rejects(st.get("uploads/r.bin", { range: { offset: 10 } }));
    expect(e.code).toBe("RANGE");
  });

  test("경로 이탈·절대경로 키는 거부", async () => {
    for (const k of ["../x", "uploads/../../x", "/etc/passwd", "uploads//x", "a\\b"]) {
      expect(() => st.localPath(k)).toThrow();
      await rejects(st.put(k, "x"));
    }
  });

  test("list — prefix · 정렬 · 쪽 나누기(cursor)", async () => {
    for (const n of ["l/1", "l/2", "l/3", "l2/x"]) await st.put(n, n);
    const all = await st.list({ prefix: "l/" });
    expect(all.objects.map((o) => o.key)).toEqual(["l/1", "l/2", "l/3"]);
    const p1 = await st.list({ prefix: "l/", limit: 2 });
    expect(p1.truncated).toBe(true);
    const p2 = await st.list({ prefix: "l/", limit: 2, cursor: p1.cursor });
    expect([...p1.objects, ...p2.objects].map((o) => o.key)).toEqual(["l/1", "l/2", "l/3"]);
    expect(p2.truncated).toBe(false);
  });
});

describe("이벤트 버스", () => {
  test("publish/subscribe/unsubscribe, 구독자 오류가 발행을 깨지 않는다", () => {
    const got = [];
    const off = rt.events.subscribe("t", (p) => got.push(p));
    const offBad = rt.events.subscribe("t", () => { throw new Error("bad"); });
    const err = console.error; console.error = () => {};
    rt.events.publish("t", 1);
    console.error = err;
    off(); offBad();
    rt.events.publish("t", 2);
    expect(got).toEqual([1]);
  });

  test("쓰기 도구는 changed를, present_*는 present를 발행한다", async () => {
    const seen = [];
    const off1 = rt.events.subscribe("changed", (p) => seen.push(["changed", p.tool, p.origin]));
    const off2 = rt.events.subscribe("present", (p) => seen.push(["present", p.action, p.origin, p.nonce]));
    const { service_id } = await reg.execute("create_service", { title: "e", date: "2030-01-01", worship_part: "1부" }, reg.makeCtx({ origin: "o1" }));
    await reg.execute("present_goto", { service_id, page_index: 0, nonce: 7 }, reg.makeCtx({ origin: "o2" }));
    off1(); off2();
    expect(seen).toEqual([["changed", "create_service", "o1"], ["present", "goto", "o2", 7]]);
  });
});

describe("로컬 전용 경계", () => {
  // 런타임 중립 도구 모듈의 **최상단 import**에는 Bun·Node·네이티브 도우미가 없어야 한다
  // (네이티브는 local 도구의 핸들러 안에서 동적 import). 클라우드에서도 그대로 실린다.
  const PORTABLE = ["service", "slide", "content", "bible-ref", "search", "present", "media", "track", "template", "song", "package", "outline", "whoami", "snapshot", "weekly"];
  const FORBIDDEN = /^(node:|bun:|bun$)|\/(paths|ffmpeg|pdf-import|pdf-refs|poppler|webp|chrome|slide-export|render-cache|ppt-extract)\.js$|assets\.generated|\/db\/index\.js$/;
  const staticImports = (file) => [...readFileSync(file, "utf8").matchAll(/^import\s[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]);

  test("런타임 중립 도구 모듈은 금지된 모듈을 최상단에서 import하지 않는다", () => {
    for (const m of PORTABLE) {
      const bad = staticImports(join(ROOT, `core/tools/${m}.tools.js`)).filter((s) => FORBIDDEN.test(s));
      expect({ module: m, bad }).toEqual({ module: m, bad: [] });
    }
  });

  // 클라우드 번들(wrangler/esbuild)은 **동적 import 문자열까지** 따라가 담는다 — 핸들러 안의 import("node:fs")도
  // 번들에 들어가고, 못 찾으면 빌드가 깨진다. 그래서 Registry가 싣는 런타임 중립 모듈부터 닿는 모든 모듈을
  // (정적·동적 import 모두) 따라가며 금지된 모듈이 없는지 본다. 설치판 전용 모듈은 local-tools.js가 싣는다.
  test("Registry에서 닿는 모듈 전체(정적·동적 import)에 Bun·Node·네이티브 모듈이 없다", () => {
    const seen = new Set(), bad = [];
    const specs = (file) => [...readFileSync(file, "utf8").matchAll(/(?:^import\s[^;]*?from\s+|import\(\s*)"([^"]+)"/gms)].map((m) => m[1]);
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const s of specs(file)) {
        if (FORBIDDEN.test(s) || /local(-tools|\.tools)\.js$|-local\.tools\.js$/.test(s)) bad.push(`${file.slice(ROOT.length + 1)} → ${s}`);
        else if (s.startsWith(".")) walk(join(dirname(file), s));
      }
    };
    walk(join(ROOT, "core/tools/registry.js"));
    walk(join(ROOT, "core/mcp-core.js"));
    walk(join(ROOT, "adapters/http-tools.js"));
    expect(bad).toEqual([]);
    expect(seen.size).toBeGreaterThan(20);
  });

  test("Registry와 도우미도 런타임 인터페이스만 본다", () => {
    for (const f of ["core/tools/registry.js", "core/tools/_helpers.js", "core/tools/access.js", "core/mcp-core.js", "core/lib/uploads.js", "core/runtime/index.js", "core/runtime/events.js", "core/db/migrate.js"]) {
      const bad = staticImports(join(ROOT, f)).filter((s) => FORBIDDEN.test(s));
      expect({ f, bad }).toEqual({ f, bad: [] });
    }
  });

  test("도구 코드 안에 PRAGMA·BEGIN/COMMIT 문이 없다", () => {
    const dir = join(ROOT, "core/tools");
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), "utf8");
      expect({ f, hit: /["'`]\s*(PRAGMA|BEGIN|COMMIT|SAVEPOINT|ROLLBACK)\b/i.test(src) }).toEqual({ f, hit: false });
    }
  });

  test("로컬 전용 도구는 local 런타임이 아니면 LOCAL_ONLY로 거절", async () => {
    expect(reg.get("make_loop_video").local).toBe(true);
    expect(reg.get("import_pdf").local).toBe(true);
    expect(reg.get("set_slide_elements").local).toBe(false);
    const e = await rejects(reg.execute("probe_video", { url: "/uploads/x.mp4" }, reg.makeCtx({ local: false })));
    expect(e.code).toBe("LOCAL_ONLY");
  });
});

describe("MCP 어댑터 (전송 무관)", () => {
  // 클라우드에서는 같은 서버 객체를 Streamable HTTP에 붙인다 — 여기서는 메모리 전송으로 같은 경로를 시험한다.
  const connect = async () => {
    const { buildMcpServer } = await import("../adapters/mcp.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = await buildMcpServer({ actor: "mcp:test" });
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };

  test("Registry 스키마로 목록을 만들고 같은 실행 경로로 부른다(updated_by = actor)", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.length).toBe(reg.list().length);
    const res = await client.callTool({ name: "create_service", arguments: { title: "mcp", date: "2030-01-01", worship_part: "1부" } });
    const { service_id } = JSON.parse(res.content[0].text);
    expect(db.get("SELECT updated_by FROM services WHERE id = ?", service_id).updated_by).toBe("mcp:test");
  });

  test("로컬 런타임이 아니면 로컬 전용 도구는 목록에서 빠지고 부를 수도 없다", async () => {
    const { setRuntime } = await import("../core/runtime/index.js");
    setRuntime({ ...rt, local: false, db: rt.db });
    try {
      const client = await connect();
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names).not.toContain("make_loop_video");
      expect(names).toContain("set_slide_elements");
      const r = await client.callTool({ name: "make_loop_video", arguments: { url: "/uploads/x.mp4" } });
      expect(r.isError).toBe(true);
    } finally {
      setRuntime(rt);
    }
  });
});
