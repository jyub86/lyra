// 클라우드와 설치판의 공존(설계 7장 2단계) — 옮기는 날 설치판을 읽기 전용으로 돌리고, "클라우드에서 이번 주 예배 받기"로
// 비상 발표용 사본을 둔다. 가짜 클라우드(Bun.serve)를 띄워 실제 HTTP로 시험한다. 데이터는 전부 합성.
import { test, expect, describe, afterAll } from "bun:test";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setup, rejects } from "./_setup.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { rt, reg, dir } = await setup();
const { setRuntime } = await import("../core/runtime/index.js");
const { readonlyState } = await import("../core/runtime/local.js");
const { pickDate, todayKst } = await import("../core/tools/cloud-pull.tools.js");
const core = await import("../core/mcp-core.js");

async function withRuntime(patch, fn) {
  setRuntime({ ...rt, ...patch, db: rt.db });
  try { return await fn(); } finally { setRuntime(rt); }
}
const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

describe("읽기 전용 표시(data/READONLY)", () => {
  test("파일이 있으면 켬 · JSON이면 클라우드 주소 · 환경변수를 명시하면 그쪽이 이긴다", () => {
    const d = mkdtempSync(join(tmpdir(), "lyra-ro-"));
    expect(readonlyState({ env: undefined, dir: d })).toEqual({ on: false, source: null });
    writeFileSync(join(d, "READONLY"), "");
    expect(readonlyState({ env: undefined, dir: d })).toMatchObject({ on: true, source: "file", cloud_url: null });
    writeFileSync(join(d, "READONLY"), JSON.stringify({ cloud_url: "https://lyra.example.org", since: "2030-01-05" }));
    expect(readonlyState({ env: "", dir: d })).toMatchObject({ on: true, source: "file", cloud_url: "https://lyra.example.org", since: "2030-01-05" });
    expect(readonlyState({ env: "0", dir: d })).toEqual({ on: false, source: "env" });   // 되돌리기 시험용
    expect(readonlyState({ env: "1", dir: mkdtempSync(join(tmpdir(), "lyra-ro-")) })).toEqual({ on: true, source: "env" });
  });

  test("scripts/lyra-readonly.js on → status → off (실제 실행, 임시 데이터 폴더)", () => {
    const d = mkdtempSync(join(tmpdir(), "lyra-ro-"));
    const run = (...a) => Bun.spawnSync(["bun", "run", join(ROOT, "scripts/lyra-readonly.js"), ...a], { env: { ...process.env, LYRA_DATA: d, LYRA_READONLY: "" } });
    const on = run("on", "--cloud-url", "https://lyra.example.org", "--note", "옮기는 날");
    expect(on.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(join(d, "READONLY"), "utf8"))).toMatchObject({ cloud_url: "https://lyra.example.org", note: "옮기는 날" });
    expect(run("status").stdout.toString()).toContain("읽기 전용");
    expect(run("on", "--cloud-url", "not a url").exitCode).toBe(2);
    expect(run("off").exitCode).toBe(0);
    expect(existsSync(join(d, "READONLY"))).toBe(false);
    expect(run("status").stdout.toString()).toContain("편집 가능");
  });

  test("whoami가 이유(클라우드 주소)를 알려 준다 · 편집기 안내가 그걸 쓴다", async () => {
    const info = { source: "file", cloud_url: "https://lyra.example.org", since: null, note: null };
    await withRuntime({ readonly: true, readonly_info: info }, async () => {
      const w = await reg.execute("whoami", {}, reg.makeCtx());
      expect(w).toMatchObject({ readonly: true, readonly_reason: info });
    });
    expect((await reg.execute("whoami", {}, reg.makeCtx())).readonly_reason).toBeUndefined();
    const ed = readFileSync(join(ROOT, "client/editor/editor.js"), "utf8");
    expect(ed).toContain("readonly_reason?.cloud_url");
  });
});

describe("이번 주 고르기", () => {
  const list = [{ date: "2030-01-06" }, { date: "2030-01-13" }, { date: "2030-01-13" }, { date: "2030-01-20" }];
  test("오늘 이후 가장 가까운 날 → 없으면 가장 최근 · 날짜를 주면 그 날", () => {
    expect(pickDate(list, { today: "2030-01-10" })).toBe("2030-01-13");
    expect(pickDate(list, { today: "2030-01-13" })).toBe("2030-01-13");   // 주일 아침에 받으면 그날
    expect(pickDate(list, { today: "2030-02-01" })).toBe("2030-01-20");
    expect(pickDate(list, { date: "2030-01-06", today: "2030-02-01" })).toBe("2030-01-06");
    expect(pickDate(list, { date: "2031-01-01" })).toBeNull();
    expect(pickDate([], {})).toBeNull();
  });
  test("한국 시간: UTC 토요일 15시 = 한국 일요일 0시", () => {
    expect(todayKst(Date.parse("2030-01-05T14:59:00Z"))).toBe("2030-01-05");
    expect(todayKst(Date.parse("2030-01-05T15:00:00Z"))).toBe("2030-01-06");
  });
});

// ── 가짜 클라우드: /api/tools/list_services · export_service · /uploads/<sha>.<ext> (Access 헤더가 없으면 302) ──
const img = new TextEncoder().encode("synthetic-image-bytes");
const vid = new TextEncoder().encode("synthetic-video-bytes-0123456789");
const IMG = `/uploads/${sha(img)}.webp`, VID = `/uploads/${sha(vid)}.mp4`, GONE = `/uploads/${"0".repeat(64)}.png`;
const cloud = { tamper: false, hits: { media: 0 } };
const services = [
  { id: "C-old", title: "지난 예배", date: "2020-01-05", worship_part: "1부" },
  { id: "C-1", title: "합성 예배 1부", date: "2999-01-03", worship_part: "1부" },
  { id: "C-2", title: "합성 예배 2부", date: "2999-01-03", worship_part: "2부" },
];
const payload = (s) => ({
  format: "worship-service/v2", title: s.title, date: s.date, worship_part: s.worship_part, theme_id: "dark-blue",
  theme_overrides: null, transition: "fade", tracks: [], assets: [],
  slides: [
    { background: { type: "video", url: VID, loop: true }, elements: [{ type: "text", text: "가사", x: 0, y: 0, w: 1, h: 1 }], transition: null, hidden: 0 },
    { background: null, elements: [{ type: "image", url: IMG, x: 0, y: 0, w: 1, h: 1 }], transition: null, hidden: 0 },
    { background: null, elements: [{ type: "image", url: GONE, x: 0, y: 0, w: 1, h: 1 }], transition: null, hidden: 1 },
  ],
  asset_refs: [{ url: VID, bytes: vid.length }, { url: IMG, bytes: img.length }, { url: GONE, bytes: null }],
});
const server = Bun.serve({
  port: 0, hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url);
    if (req.headers.get("cf-access-client-id") !== "test-id") return new Response(null, { status: 302, headers: { location: "https://login.example/" } });
    if (u.pathname === "/api/tools/list_services") return Response.json(services);
    if (u.pathname === "/api/tools/export_service") {
      const { service_id, assets } = await req.json();
      if (assets !== false) return Response.json({ error: "assets:false여야 한다" }, { status: 400 });
      const s = services.find((x) => x.id === service_id);
      return s ? Response.json(payload(s)) : Response.json({ error: "unknown" }, { status: 500 });
    }
    if (u.pathname === IMG || u.pathname === VID) {
      cloud.hits.media++;
      if (cloud.tamper && u.pathname === IMG) return new Response("tampered");
      return new Response(u.pathname === IMG ? img : vid);
    }
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const cfgDir = mkdtempSync(join(tmpdir(), "lyra-cloudcfg-"));
const config = join(cfgDir, "cloud.json");
writeFileSync(config, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `http://127.0.0.1:${server.port}/mcp`, headers: { "CF-Access-Client-Id": "test-id", "CF-Access-Client-Secret": "x" } } } }));
const helperConfig = join(cfgDir, "helper.json");
writeFileSync(helperConfig, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `http://127.0.0.1:${server.port}/mcp`, headersHelper: `printf '%s' '{"CF-Access-Client-Id":"test-id"}'` } } }));
const noAuth = join(cfgDir, "noauth.json");
writeFileSync(noAuth, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `http://127.0.0.1:${server.port}/mcp` } } }));

const pull = (args = {}, cfg = config) => reg.execute("pull_cloud_service", args, reg.makeCtx({ cloudPull: { config: cfg } }));
const count = (id) => rt.db.get("SELECT COUNT(*) AS c FROM slides WHERE service_id = ?", id).c;

describe("클라우드에서 이번 주 예배 받기(pull_cloud_service)", () => {
  test("읽기 전용 설치판에서도 된다 · 같은 날 예배를 모두 · 첨부는 sha256 확인 · 주소 그대로", async () => {
    await withRuntime({ readonly: true }, async () => {
      const dry = await pull({ dry_run: true });
      expect(dry.services.map((s) => s.cloud_id)).toEqual(["C-1", "C-2"]);
      const before = rt.db.get("SELECT COUNT(*) AS c FROM services").c;
      const r = await pull();
      expect(r.services.map((s) => [s.cloud_id, s.slides])).toEqual([["C-1", 3], ["C-2", 3]]);
      expect(r.services[0].files).toMatchObject({ downloaded: 2, reused: 0, missing: [GONE] });
      expect(r.services[1].files).toMatchObject({ downloaded: 0, reused: 2 });   // 같은 첨부는 한 번만
      expect(rt.db.get("SELECT COUNT(*) AS c FROM services").c).toBe(before + 2);
      const local = r.services[0].local_id;
      expect(count(local)).toBe(3);
      const els = rt.db.get("SELECT elements FROM slides WHERE service_id = ? AND position = 1", local).elements;
      expect(els).toContain(IMG);                                                // 주소를 바꾸지 않는다
      expect(readFileSync(join(dir, "uploads", IMG.slice(9)))).toEqual(Buffer.from(img));
      // 편집은 여전히 안 된다
      expect((await rejects(reg.execute("create_service", { title: "x", date: "2030-01-01", worship_part: "1부" }, reg.makeCtx()))).code).toBe("READONLY");
      // 목록: 읽기 전용에서도 보인다 · 원격 MCP에는 없다
      expect(core.listTools({ role: "admin", surface: "stdio" }).map((t) => t.name)).toContain("pull_cloud_service");
      expect(core.listTools({ role: "admin", surface: "remote" }).map((t) => t.name)).not.toContain("pull_cloud_service");
    });
  });

  test("다시 받으면 예전 사본을 바꾼다 · 발표 중인 사본은 남긴다 · 상태 보기", async () => {
    await withRuntime({ readonly: true }, async () => {
      const first = (await reg.execute("cloud_mirror_status", {}, reg.makeCtx())).mirrors;
      const old1 = first.find((m) => m.cloud_id === "C-1").local_id;
      const old2 = first.find((m) => m.cloud_id === "C-2").local_id;
      await reg.execute("present_start", { service_id: old2 }, reg.makeCtx());   // 발표 넘기기는 읽기 전용에서도 된다
      const hits = cloud.hits.media;
      const r = await pull();
      expect(cloud.hits.media).toBe(hits);                                       // 첨부는 이미 있다 → 받지 않는다
      expect(r.services[0].replaced).toEqual({ deleted: old1 });
      expect(r.services[1].replaced).toMatchObject({ kept: old2 });
      expect(rt.db.get("SELECT 1 AS x FROM services WHERE id = ?", old1)).toBeNull();
      expect(count(old1)).toBe(0);
      expect(rt.db.get("SELECT 1 AS x FROM services WHERE id = ?", old2)).not.toBeNull();
      process.env.LYRA_CLOUD_CONFIG = config;
      try {
        const st = await reg.execute("cloud_mirror_status", {}, reg.makeCtx());
        expect(st).toMatchObject({ configured: true, origin: `http://127.0.0.1:${server.port}`, readonly: true });
        expect(JSON.stringify(st)).not.toContain("test-id");                    // 토큰 값은 보이지 않는다
        expect(st.mirrors.map((m) => [m.cloud_id, m.present_locally])).toEqual([["C-1", true], ["C-2", true]]);
      } finally { delete process.env.LYRA_CLOUD_CONFIG; }
    });
  });

  test("날짜·id로 고르기 · headersHelper · 거절(토큰 없음·바뀐 바이트·없는 예배·설정 없음)", async () => {
    const byDate = await pull({ date: "2020-01-05", dry_run: true });
    expect(byDate.services.map((s) => s.cloud_id)).toEqual(["C-old"]);
    expect((await pull({ service_id: "C-2", dry_run: true }, helperConfig)).services.map((s) => s.cloud_id)).toEqual(["C-2"]);
    expect((await rejects(pull({ dry_run: true }, noAuth))).code).toBe("CLOUD_AUTH");
    expect((await rejects(pull({ service_id: "nope" }))).code).toBe("NOT_FOUND");
    expect((await rejects(pull({}, join(cfgDir, "missing.json")))).code).toBe("NOT_CONFIGURED");
    // 바뀐 바이트 → 예배를 만들지 않는다
    rt.db.run("DELETE FROM settings WHERE key = 'cloud_mirrors'");
    Bun.spawnSync(["rm", "-f", join(dir, "uploads", IMG.slice(9))]);
    const n = rt.db.get("SELECT COUNT(*) AS c FROM services").c;
    cloud.tamper = true;
    try { expect((await rejects(pull({ service_id: "C-1" }))).code).toBe("CLOUD_ERROR"); }
    finally { cloud.tamper = false; }
    expect(rt.db.get("SELECT COUNT(*) AS c FROM services").c).toBe(n);
    expect(existsSync(join(dir, "uploads", IMG.slice(9)))).toBe(false);
  });
});

describe("도구 싣기 경합(loadTools)", () => {
  test("막 켠 서버에 요청이 한꺼번에 와도 모두 다 실린 Registry를 본다(예전: 두 번째부터 unknown tool)", () => {
    const d = mkdtempSync(join(tmpdir(), "lyra-load-"));
    const script = join(d, "race.js");
    writeFileSync(script, `
      import { initLocalRuntime } from ${JSON.stringify(join(ROOT, "core/runtime/local.js"))};
      import { loadTools, get } from ${JSON.stringify(join(ROOT, "core/tools/registry.js"))};
      initLocalRuntime();
      const seen = await Promise.all([1, 2, 3, 4].map(() => loadTools().then(() => ["whoami", "list_templates", "pull_cloud_service"].every((n) => !!get(n)))));
      console.log(JSON.stringify(seen));`);
    const p = Bun.spawnSync(["bun", "run", script], { cwd: ROOT, env: { ...process.env, LYRA_DATA: d, LYRA_READONLY: "" } });
    expect(p.stdout.toString().trim()).toBe("[true,true,true,true]");
  });
});
