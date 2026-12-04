// 원격 MCP 쓰기 안전장치(설계 3.7.3 · 3.7.8) — 쓰기 속도 제한 · mcp_log · 내려받기 링크 서명. 합성 데이터만.
import { test, expect, describe } from "bun:test";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb } from "../src/do-runtime.js";
import { MCP_LOG_SQL, createRateLimiter, createMcpGuard, readMcpLog, WRITE_LIMIT, LOG_KEEP_DAYS } from "../src/mcp-guard.js";
import { signRelay, verifyRelay, signDownload, verifyDownload } from "../src/uploads.js";

const freshDb = () => { const db = createDoDb(fakeDoStorage()); db.exec(MCP_LOG_SQL); return db; };
const ok = { content: [{ type: "text", text: '{"ok":true}' }] };
const bad = { content: [{ type: "text", text: "error [CONFLICT]: 그 사이 다른 사람이 고쳤습니다" }], isError: true };

describe("쓰기 속도 제한", () => {
  test("주체마다 분당 60회 — 61번째는 거절, 1분이 지나면 다시", () => {
    let t = 1_000_000;
    const lim = createRateLimiter({ now: () => t });
    for (let i = 0; i < WRITE_LIMIT; i++) expect(lim.take("kim@example.org").ok).toBe(true);
    const r = lim.take("kim@example.org");
    expect(r).toEqual({ ok: false, retry_after: 60 });
    expect(lim.take("lee@example.org").ok).toBe(true);           // 다른 사람은 따로 센다
    t += 30_000;
    expect(lim.take("kim@example.org")).toEqual({ ok: false, retry_after: 30 });
    t += 30_001;
    expect(lim.take("kim@example.org").ok).toBe(true);            // 미끄러지는 창
  });
});

describe("mcp_log", () => {
  const bot = { kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp", client: "claude-code" };

  test("쓰기마다 1행 — 성공엔 service_id, 실패엔 이유, 인자·결과 본문은 남기지 않는다", () => {
    const db = freshDb();
    const g = createMcpGuard({ db });
    expect(g.before(bot, "add_slide")).toBeNull();
    g.after(bot, "add_slide", ok, 3.14159, { service_id: "S1", elements: [{ type: "text", text: "비밀스러운 광고 문구" }] });
    g.after(bot, "update_slide", bad, 1, { slide_id: "X" });
    const rows = db.all("SELECT actor, client, tool, ok, ms, note FROM mcp_log ORDER BY rowid");
    expect(rows).toEqual([
      { actor: "bot:weekly-bulletin", client: "claude-code", tool: "add_slide", ok: 1, ms: 3.1, note: "service_id=S1" },
      { actor: "bot:weekly-bulletin", client: "claude-code", tool: "update_slide", ok: 0, ms: 1, note: "[CONFLICT]: 그 사이 다른 사람이 고쳤습니다" },
    ]);
    expect(JSON.stringify(rows)).not.toContain("비밀스러운");
  });

  test("넘치면 MCP 오류 결과 + 첫 거절만 1행(거절이 로그를 채우지 않는다)", () => {
    const db = freshDb();
    let t = 5_000_000;
    const g = createMcpGuard({ db, limit: 3, now: () => t });
    for (let i = 0; i < 3; i++) { expect(g.before(bot, "add_slide")).toBeNull(); g.after(bot, "add_slide", ok, 1, {}); }
    const r1 = g.before(bot, "add_slide");
    const r2 = g.before(bot, "add_slide");
    expect(r1.isError).toBe(true);
    expect(r1.content[0].text).toMatch(/^error \[RATE_LIMITED\]: .*분당 3회.*60초 뒤/);
    expect(r2.isError).toBe(true);
    expect(db.all("SELECT tool, ok, note FROM mcp_log WHERE ok = 0")).toEqual([{ tool: "add_slide", ok: 0, note: "RATE_LIMITED (분당 3회)" }]);
    expect(db.get("SELECT COUNT(*) AS n FROM mcp_log").n).toBe(4);
  });

  test("오래된 줄은 쓰기 500번마다 정리한다(90일)", () => {
    const db = freshDb();
    let t = Date.parse("2031-01-01T00:00:00Z");
    db.run("INSERT INTO mcp_log (at, actor, tool, ok) VALUES (?,?,?,?)", "2030-01-01T00:00:00.000Z", "old", "add_slide", 1);
    const g = createMcpGuard({ db, limit: 10_000, now: () => t });
    for (let i = 0; i < 499; i++) g.after(bot, "add_slide", ok, 1, {});
    expect(db.get("SELECT COUNT(*) AS n FROM mcp_log WHERE actor = 'old'").n).toBe(1);
    g.after(bot, "add_slide", ok, 1, {});
    expect(db.get("SELECT COUNT(*) AS n FROM mcp_log WHERE actor = 'old'").n).toBe(0);
    expect(LOG_KEEP_DAYS).toBe(90);
  });

  test("readMcpLog: 최근 것부터, 주체로 거르기, 상한 500", () => {
    const db = freshDb();
    const g = createMcpGuard({ db });
    g.after(bot, "add_slide", ok, 1, {});
    g.after({ ...bot, id: "kim@example.org" }, "remove_slide", ok, 1, {});
    expect(readMcpLog(db).entries.map((e) => e.tool)).toEqual(["remove_slide", "add_slide"]);
    expect(readMcpLog(db, { actor: "bot:weekly-bulletin" }).entries.length).toBe(1);
    expect(readMcpLog(db, { limit: 9999 }).entries.length).toBe(2);
  });
});

describe("내려받기 링크 서명", () => {
  test("올리기 주소와 내려받기 링크는 서로 바꿔 쓸 수 없다 · 만료 · 변조", async () => {
    const exp = Math.floor(Date.now() / 1000) + 900;
    const dl = new URL(await signDownload("s3cret", { kind: "package", service_id: "S1", who: { kind: "user", id: "kim@example.org" }, exp }), "http://x");
    expect(dl.pathname).toBe("/api/download");
    const p = await verifyDownload("s3cret", dl.searchParams.get("d"), dl.searchParams.get("sig"));
    expect(p).toMatchObject({ t: "dl", kind: "package", service_id: "S1", who: { id: "kim@example.org" } });
    // 내려받기 서명을 올리기 경로에서 확인하면 payload는 나오지만 t:"dl"이라 Worker가 거절한다(worker.js relayUpload)
    expect((await verifyRelay("s3cret", dl.searchParams.get("d"), dl.searchParams.get("sig"))).t).toBe("dl");
    // 올리기 주소는 내려받기로 못 쓴다
    const up = new URL(await signRelay("s3cret", { key: "media/a.png", size: 1, exp }), "http://x");
    expect(await verifyDownload("s3cret", up.searchParams.get("d"), up.searchParams.get("sig"))).toBeNull();
    // 다른 비밀값 · 만료 · 변조
    expect(await verifyDownload("other", dl.searchParams.get("d"), dl.searchParams.get("sig"))).toBeNull();
    expect(await verifyDownload("s3cret", dl.searchParams.get("d"), dl.searchParams.get("sig"), (exp + 1) * 1000)).toBeNull();
    const d2 = dl.searchParams.get("d").slice(0, -2) + "AA";
    expect(await verifyDownload("s3cret", d2, dl.searchParams.get("sig"))).toBeNull();
  });
});
