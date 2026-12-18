// MCP 준비(설계 7.1 ①②③⑤⑥⑦⑧) — 도구 access 메타데이터, actor·역할 검사, mcp-core(목록·호출·자르기),
// 읽기 전용 모드, 새 도구(whoami·get_service_outline·get_slides), 결과에 서버 경로를 넣지 않기.
// 모든 데이터는 합성(가짜) — 실제 예배·가사는 쓰지 않는다.
import { test, expect, describe } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setup, rejects } from "./_setup.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { db, rt, reg } = await setup();
const access = await import("../core/tools/access.js");
const core = await import("../core/mcp-core.js");
const { setRuntime } = await import("../core/runtime/index.js");

// 잠깐 런타임을 바꿔 끼우고 반드시 되돌린다(테스트 파일끼리 런타임을 공유한다).
async function withRuntime(patch, fn) {
  setRuntime({ ...rt, ...patch, db: rt.db });
  try { return await fn(); } finally { setRuntime(rt); }
}
const user = (role, id = "kim@example.org") => ({ kind: "user", id, role, via: "http", client: null });
const call = (actor, name, args = {}) => reg.execute(name, args, reg.makeCtx({ actor }));

// ── 설계 3.7.4 표(이 브랜치 기준). 원격 MCP에 무엇을 내놓는지의 계약이다 ───────────────
const REMOTE_READ = [
  "get_bible_passage", "get_hymn", "get_presentation_state", "get_reading", "get_service", "get_service_outline",
  "get_slides", "get_song", "get_song_text", "get_template", "list_backgrounds", "list_bible_books", "list_element_keys",
  "list_services", "list_songs", "list_templates", "list_tracks", "parse_bible_refs", "search_bible", "search_hymn",
  "search_reading", "search_song", "whoami",
];
// 자동화 이상만 읽는 것 — 스냅샷(자동 스냅샷은 기록이라 편집자·관리자만, 봇은 Base 비교용으로 그 밖의 것만 · 2026-12-18)
const REMOTE_READ_AUTOMATION = ["get_service_snapshots"];
const REMOTE_ADD = [
  "add_announcement_slide", "add_bible_ref_slides", "add_bible_slides", "add_element_to_slides", "add_hymn_slides",
  "add_image_slides", "add_praise_slides", "add_reading_slides", "add_slide", "add_song_slides", "add_track", "apply_template",
  "build_weekly_service", "create_service", "duplicate_service", "import_service", "save_background", "save_template",
];
const REMOTE_CHANGE = [
  "copy_slide_style", "remove_background", "remove_elements", "remove_slide", "remove_track", "reorder_slides",
  "save_song", "set_service_theme", "set_service_transition", "set_slide_background", "set_slide_elements",
  "set_slide_hidden", "set_video_background", "update_elements", "update_service", "update_slide", "update_template",
  "update_track", "upgrade_template_params",
];
const ADMIN = ["delete_service", "delete_song", "delete_template", "reset_templates"];
const sorted = (a) => [...a].sort();
const names = (tools) => tools.map((t) => t.name);

describe("도구 access 메타데이터", () => {
  test("모든 도구에 access·title이 있고, read·local은 access에서 나온다", () => {
    const all = reg.list();
    expect(all.length).toBeGreaterThan(80);
    for (const t of all) {
      expect({ name: t.name, ok: access.ACCESS.includes(t.access) }).toEqual({ name: t.name, ok: true });
      expect({ name: t.name, title: typeof t.title === "string" && t.title.length > 0 }).toEqual({ name: t.name, title: true });
      if (t.access === "read") expect({ name: t.name, read: t.read }).toEqual({ name: t.name, read: true });
      if (["add", "change", "admin"].includes(t.access)) expect({ name: t.name, read: t.read }).toEqual({ name: t.name, read: false });
      if (t.access === "local") expect({ name: t.name, local: t.local }).toEqual({ name: t.name, local: true });
    }
  });

  test("list_element_keys는 읽기 도구다(예전엔 쓰기로 표시돼 'changed'를 냈다)", async () => {
    expect(reg.get("list_element_keys").access).toBe("read");
    expect(reg.get("list_element_keys").read).toBe(true);
    const { service_id } = await call(null, "create_service", { title: "zz keys", date: "2030-03-01", worship_part: "1부" });
    await call(null, "add_slide", { service_id, elements: [{ type: "text", text: "가" }] });
    const seen = [];
    const off = rt.events.subscribe("changed", (p) => seen.push(p.tool));
    await call(null, "list_element_keys", { service_id });
    off();
    expect(seen).toEqual([]);
  });

  test("서버 경로를 받는 도구·네이티브 도우미 도구는 access local", () => {
    for (const n of ["import_pdf", "import_service_package", "extract_bible_refs_from_pdf", "set_library_dir",
      "search_library", "index_library", "make_loop_video", "export_review_pdf", "export_slide_images", "apply_update"]) {
      expect({ n, access: reg.get(n).access }).toEqual({ n, access: "local" });
    }
  });

  test("register는 access·title이 없거나 read가 access와 어긋나면 거부한다", () => {
    const h = () => ({});
    expect(() => reg.register({ name: "zz_no_access", title: "x", handler: h })).toThrow(/access/);
    expect(() => reg.register({ name: "zz_bad_access", title: "x", access: "write", handler: h })).toThrow(/access/);
    expect(() => reg.register({ name: "zz_no_title", access: "read", handler: h })).toThrow(/title/);
    expect(() => reg.register({ name: "zz_read_mismatch", title: "x", access: "add", read: true, handler: h })).toThrow(/read/);
  });

  test("annotations는 access에서 자동으로 만든다", () => {
    const ann = (n) => access.annotationsFor(reg.get(n));
    expect(ann("get_service")).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false, title: "예배 전체 보기(슬라이드 포함)" });
    expect(ann("create_service")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(ann("remove_slide")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false });
    expect(ann("set_slide_background")).toMatchObject({ destructiveHint: true, idempotentHint: true });   // set_* 는 멱등
    expect(ann("delete_service")).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(ann("present_goto")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(ann("check_update")).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });
});

describe("actor · 역할 검사 (execute 한 곳)", () => {
  test("역할 표: 검토자는 읽기만, 자동화·편집자는 추가·수정, 관리 도구는 관리자만", () => {
    const can = access.roleAllows;
    expect([can("reviewer", "read"), can("reviewer", "add"), can("reviewer", "change")]).toEqual([true, false, false]);
    expect([can("automation", "add"), can("automation", "change"), can("automation", "admin")]).toEqual([true, true, false]);
    expect([can("editor", "change"), can("editor", "admin"), can("editor", "local")]).toEqual([true, false, false]);
    expect([can("admin", "admin"), can("admin", "local"), can(null, "read"), can("guest", "read")]).toEqual([true, true, false, false]);
    expect([access.capRole("admin"), access.capRole("reviewer"), access.capRole("admin", "admin")]).toEqual(["editor", "reviewer", "admin"]);
  });

  test("검토자는 쓰기가 FORBIDDEN, 편집자는 관리 도구가 FORBIDDEN — 데이터는 그대로", async () => {
    const before = db.get("SELECT COUNT(*) AS n FROM services").n;
    const e1 = await rejects(call(user("reviewer"), "create_service", { title: "x", date: "2030-01-01", worship_part: "1부" }));
    expect(e1.code).toBe("FORBIDDEN");
    expect(db.get("SELECT COUNT(*) AS n FROM services").n).toBe(before);
    const { service_id } = await call(user("editor"), "create_service", { title: "zz 편집자", date: "2030-01-01", worship_part: "1부" });
    const e2 = await rejects(call(user("editor"), "delete_service", { service_id }));
    expect(e2.code).toBe("FORBIDDEN");
    expect(db.get("SELECT id FROM services WHERE id = ?", service_id)).not.toBeNull();
    expect((await call(user("reviewer"), "get_service", { service_id })).title).toBe("zz 편집자");
    await call(null, "delete_service", { service_id });   // 설치판 actor = 관리자
  });

  test("actor가 없으면 로컬 런타임에선 설치판(관리자), 클라우드에선 익명 — 아무것도 못 부른다", async () => {
    expect(reg.makeCtx().actor).toMatchObject({ kind: "local", role: "admin" });
    await withRuntime({ local: false }, async () => {
      expect(reg.makeCtx().actor).toMatchObject({ kind: "anonymous", role: null });
      const e = await rejects(reg.execute("list_services", {}, reg.makeCtx()));
      expect(e.code).toBe("FORBIDDEN");
    });
  });

  test("updated_by: 설치판은 예전 글자 그대로, 원격 MCP 사용자는 '이메일 (클라이언트)'", async () => {
    const { service_id } = await call("tab:T1", "create_service", { title: "zz by", date: "2030-01-02", worship_part: "1부" });
    expect(db.get("SELECT updated_by FROM services WHERE id = ?", service_id).updated_by).toBe("tab:T1");
    const { slide_id } = await call(access.localActor("cli", "cli"), "add_slide", { service_id, elements: [] });
    expect(db.get("SELECT updated_by FROM slides WHERE id = ?", slide_id).updated_by).toBe("cli");
    const a = core.mcpActor({ kind: "user", id: "kim@example.org", role: "admin", client: "claude-ai" });
    expect(a).toEqual({ kind: "user", id: "kim@example.org", role: "editor", via: "mcp", client: "claude-ai" });
    await call(a, "set_slide_hidden", { slide_id, hidden: true });
    expect(db.get("SELECT updated_by FROM slides WHERE id = ?", slide_id).updated_by).toBe("kim@example.org (claude-ai)");
    await call({ kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp", client: null }, "set_slide_hidden", { slide_id, hidden: false });
    expect(db.get("SELECT updated_by FROM slides WHERE id = ?", slide_id).updated_by).toBe("bot:weekly-bulletin (MCP)");
    await call(null, "delete_service", { service_id });
  });
});

describe("자동화 역할 — 자기가 만든 예배에서만 장을 지운다 (설계 3.7.3)", () => {
  const bot = { kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp", client: "claude-code" };
  const otherBot = { kind: "bot", id: "bot:other", role: "automation", via: "mcp", client: null };

  test("created_by = 주체(경로·클라이언트 없이) — create_service · duplicate_service · import_service", async () => {
    const { service_id } = await call(bot, "create_service", { title: "zz 봇", date: "2030-02-01", worship_part: "1부" });
    expect(db.get("SELECT created_by, updated_by FROM services WHERE id = ?", service_id))
      .toEqual({ created_by: "bot:weekly-bulletin", updated_by: "bot:weekly-bulletin (claude-code)" });
    const dup = await call(user("editor"), "duplicate_service", { service_id });
    expect(db.get("SELECT created_by FROM services WHERE id = ?", dup.service_id).created_by).toBe("kim@example.org");
    const { service_id: local } = await call("tab:T9", "create_service", { title: "zz 탭", date: "2030-02-01", worship_part: "1부" });
    expect(db.get("SELECT created_by FROM services WHERE id = ?", local).created_by).toBe("tab:T9");
    for (const id of [service_id, dup.service_id, local]) await call(null, "delete_service", { service_id: id });
  });

  test("봇: 자기 예배는 지우고, 남의 예배(사람·다른 봇·예전 행)는 FORBIDDEN — 편집자는 그대로", async () => {
    const own = (await call(bot, "create_service", { title: "zz 봇 것", date: "2030-02-02", worship_part: "1부" })).service_id;
    const theirs = (await call(user("editor"), "create_service", { title: "zz 사람 것", date: "2030-02-02", worship_part: "1부" })).service_id;
    const s1 = (await call(bot, "add_slide", { service_id: own, elements: [] })).slide_id;
    const s2 = (await call(bot, "add_slide", { service_id: theirs, elements: [] })).slide_id;   // 추가는 된다
    expect(await call(bot, "remove_slide", { slide_id: s1 })).toEqual({ ok: true });
    const e = await rejects(call(bot, "remove_slide", { slide_id: s2 }));
    expect(e.code).toBe("FORBIDDEN");
    expect(e.message).toContain("자기가 만든 예배");
    expect(db.get("SELECT id FROM slides WHERE id = ?", s2)).not.toBeNull();
    expect((await rejects(call(otherBot, "remove_slide", { slide_id: s2 }))).code).toBe("FORBIDDEN");
    // created_by가 없는 예배(예전·이전한 행)도 봇에게는 남의 것
    db.run("UPDATE services SET created_by = NULL WHERE id = ?", own);
    const s3 = (await call(bot, "add_slide", { service_id: own, elements: [] })).slide_id;
    expect((await rejects(call(bot, "remove_slide", { slide_id: s3 }))).code).toBe("FORBIDDEN");
    // 편집자·설치판은 어디서나
    expect(await call(user("editor", "lee@example.org"), "remove_slide", { slide_id: s2 })).toEqual({ ok: true });
    expect(await call(null, "remove_slide", { slide_id: s3 })).toEqual({ ok: true });
    for (const id of [own, theirs]) await call(null, "delete_service", { service_id: id });
  });
});

describe("whoami — 서비스 토큰 만료 알림 (설계 3.7.8)", () => {
  const soon = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
  test("30일 안이면 warning, 멀면 날짜만, 사람은 아무것도", async () => {
    const near = await call({ kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp", client: null, expires_on: soon(10) }, "whoami");
    expect(near).toMatchObject({ expires_on: soon(10), expires_in_days: 10 });
    expect(near.warning).toContain("10일 뒤");
    const far = await call({ kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp", client: null, expires_on: soon(200) }, "whoami");
    expect(far.expires_in_days).toBe(200);
    expect(far.warning).toBeUndefined();
    const me = await call(user("editor"), "whoami");
    expect(me.expires_on).toBeUndefined();
    expect(core.mcpActor({ kind: "bot", id: "b", role: "automation", expires_on: "2099-01-01" }).expires_on).toBe("2099-01-01");
  });
});

describe("mcp-core listTools (역할별 스냅샷)", () => {
  const remote = (role) => core.listTools({ role, surface: "remote" });

  test("이름순 고정 + title·annotations", () => {
    for (const role of access.ROLES) {
      const tools = remote(role);
      expect(names(tools)).toEqual(sorted(names(tools)));
      for (const t of tools) {
        expect(t.title).toBeTruthy();
        expect(t.annotations.title).toBe(t.title);
        expect(typeof t.annotations.readOnlyHint).toBe("boolean");
        expect(t.inputSchema.type).toBe("object");
      }
    }
  });

  test("원격: 검토자 = 읽기 23 · 자동화·편집자 = +스냅샷 1 +쓰기 37 · 관리자 = +관리 4", () => {
    const AUTO = [...REMOTE_READ, ...REMOTE_READ_AUTOMATION, ...REMOTE_ADD, ...REMOTE_CHANGE];
    expect(names(remote("reviewer"))).toEqual(sorted(REMOTE_READ));
    expect(names(remote("automation"))).toEqual(sorted(AUTO));
    expect(names(remote("editor"))).toEqual(sorted(AUTO));
    expect(names(remote("admin"))).toEqual(sorted([...AUTO, ...ADMIN]));
    expect([REMOTE_READ.length, REMOTE_ADD.length + REMOTE_CHANGE.length]).toEqual([23, 37]);
    // 역할 상한(기본 편집자)을 씌우면 관리자도 관리 도구가 안 보인다
    expect(names(remote(core.mcpActor({ kind: "user", id: "a", role: "admin" }).role))).not.toContain("delete_service");
  });

  test("원격에는 발표 조작·base64·설치판 전용 도구가 없다", () => {
    const n = names(remote("admin"));
    for (const x of ["present_start", "present_goto", "present_set_service", "present_blackout", "present_reload", "set_service_slides",
      "restore_slides", "upload_media", "export_service", "export_service_package", "import_pdf", "make_loop_video", "list_fonts", "content_status"]) {
      expect({ x, listed: n.includes(x) }).toEqual({ x, listed: false });
    }
  });

  test("설치판 stdio: 설치판 actor(관리자)에게 지금 쓸 수 있는 도구 전부", () => {
    const n = names(core.listTools({ role: "admin", surface: "stdio" }));
    expect(n).toEqual(sorted(reg.list().map((t) => t.name)));
  });

  test("snapshot: 역할별 이름 · title · 힌트", () => {
    // 한 줄 = 도구 하나: "이름 · title · 힌트" (읽기=readOnly, 파괴=destructive, 멱등=idempotent, 외부=openWorld)
    const flags = (a) => [a.readOnlyHint && "읽기", !a.readOnlyHint && a.destructiveHint && "파괴",
      !a.readOnlyHint && a.idempotentHint && "멱등", a.openWorldHint && "외부"].filter(Boolean).join(",");
    const compact = (tools) => tools.map(({ name, title, annotations }) => `${name} · ${title} · ${flags(annotations) || "추가"}`);
    expect({
      reviewer: compact(remote("reviewer")),
      editor: compact(remote("editor")),
      admin: compact(remote("admin")),
      stdio: compact(core.listTools({ role: "admin", surface: "stdio" })),
    }).toMatchSnapshot();
  });
});

describe("결과 자르기 (10만 자)", () => {
  test("cutText: 한도 이하는 그대로, 넘으면 전체 길이 ≤ 한도 + 나눠 읽는 방법 안내", () => {
    expect(core.cutText("abc")).toBe("abc");
    const long = "가".repeat(150_000);
    const out = core.cutText(long);
    expect(out.length).toBeLessThanOrEqual(core.MAX_RESULT_CHARS);
    expect(out).toContain("[잘림]");
    expect(out).toContain("150,000자");
    expect(out).toContain("get_service_outline");
    expect(out).toContain("get_slides");
    // 서로게이트 쌍을 반으로 자르지 않는다
    for (const max of [300, 301]) {
      const emoji = core.cutText("😀".repeat(400), max);
      expect(emoji.length).toBeLessThanOrEqual(max);
      expect(emoji).toContain("[잘림]");
      expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji)).toBe(false);
    }
    const emoji = core.cutText("😀".repeat(80), 51);
    expect(emoji.length).toBeLessThanOrEqual(51);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji)).toBe(false);
  });

  test("큰 예배: get_service는 잘리고, outline·get_slides는 한도 안", async () => {
    const { service_id } = await call(null, "create_service", { title: "zz 큰 예배", date: "2030-04-01", worship_part: "1부" });
    const body = "합성 본문 ".repeat(60);   // 장마다 약 360자 × 요소 3개
    const slides = Array.from({ length: 160 }, (_, i) => ({
      background: { type: i % 2 ? "video" : "color", url: "/uploads/x.mp4", value: "#000000" },
      elements: [
        { type: "text", text: `순서 ${i}`, size: 8, x: 0, y: 0, w: 1, h: 0.2 },
        { type: "text", text: body, size: 3, x: 0, y: 0.3, w: 1, h: 0.3 },
        { type: "text", text: body, size: 2, x: 0, y: 0.7, w: 1, h: 0.3 },
      ],
    }));
    await call(null, "set_service_slides", { service_id, slides });
    const ctx = reg.makeCtx({ actor: access.localActor("mcp", "mcp") });

    const full = await core.callTool("get_service", { service_id }, ctx);
    expect(full.isError).toBeUndefined();
    expect(full.content[0].text.length).toBeLessThanOrEqual(core.MAX_RESULT_CHARS);
    expect(full.content[0].text).toContain("[잘림]");

    const outline = await core.callTool("get_service_outline", { service_id }, ctx);
    const o = JSON.parse(outline.content[0].text);
    expect(outline.content[0].text.length).toBeLessThan(50_000);
    expect(o.total).toBe(160);
    expect(o.slides[3]).toMatchObject({ position: 3, title: "순서 3", kinds: ["text"], background: "video", hidden: false });
    expect(o.slides[3].text.length).toBeLessThanOrEqual(60);

    let offset = 0, seen = 0;
    while (offset != null) {
      const r = await core.callTool("get_slides", { service_id, offset, limit: 50 }, ctx);
      expect(r.content[0].text.length).toBeLessThanOrEqual(core.MAX_RESULT_CHARS);
      expect(r.content[0].text).not.toContain("[잘림]");
      const page = JSON.parse(r.content[0].text);
      seen += page.slides.length;
      offset = page.next_offset;
    }
    expect(seen).toBe(160);
    await call(null, "delete_service", { service_id });
  });
});

describe("새 도구", () => {
  test("whoami — 설치판 / 원격 MCP 사용자 / 읽기 전용 표시", async () => {
    expect(await call(access.localActor("cli", "cli"), "whoami")).toEqual({
      kind: "local", id: "cli", role: "admin", via: "cli", client: null, updated_by: "cli", readonly: false, local: true,
    });
    const me = await call(core.mcpActor({ kind: "user", id: "kim@example.org", role: "reviewer", client: "claude-code" }), "whoami");
    expect(me).toMatchObject({ kind: "user", role: "reviewer", via: "mcp", updated_by: "kim@example.org (claude-code)" });
    await withRuntime({ readonly: true }, async () => expect((await call(null, "whoami")).readonly).toBe(true));
  });

  test("get_service_outline — 콘텐츠 요소 글자·숨김·배경 종류", async () => {
    const { service_id } = await call(null, "create_service", { title: "zz 개요", date: "2030-04-02", worship_part: "2부" });
    await call(null, "add_slide", { service_id, elements: [{ type: "text", text: "찬 송", size: 9 }, { type: "text", text: "  작은\n글씨 ", size: 2 }] });
    const { slide_id } = await call(null, "add_slide", {
      service_id, background: { type: "image", url: "/uploads/a.png" },
      elements: [{ type: "hymn", field: "lyrics", size: 4, content: { number: 999, title: "합성 곡", lines: ["첫 줄", "둘째 줄"] } },
        { type: "hymn", field: "title", size: 2, content: { number: 999, title: "합성 곡" } }],
    });
    await call(null, "set_slide_hidden", { slide_id, hidden: true });
    const o = await call(null, "get_service_outline", { service_id });
    expect(o).toMatchObject({ title: "zz 개요", worship_part: "2부", total: 2, hidden: 1 });
    expect(o.slides[0]).toMatchObject({ position: 0, title: "찬 송", text: "찬 송 / 작은 글씨", kinds: ["text"], background: null });
    expect(o.slides[1]).toMatchObject({ id: slide_id, hidden: true, title: "첫 줄 둘째 줄", text: "첫 줄 둘째 줄 / 999장 합성 곡", kinds: ["hymn"], background: "image" });
    expect((await rejects(call(null, "get_service_outline", { service_id: "nope" }))).message).toContain("unknown service");
    await call(null, "delete_service", { service_id });
  });

  test("get_slides — slide_ids는 예배 순서대로 + 없는 id는 missing, 쪽 나누기", async () => {
    const { service_id } = await call(null, "create_service", { title: "zz 쪽", date: "2030-04-03", worship_part: "1부" });
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await call(null, "add_slide", { service_id, elements: [{ type: "text", text: `s${i}` }] })).slide_id);
    const r = await call(null, "get_slides", { service_id, slide_ids: [ids[3], "missing-id", ids[1]] });
    expect(r.slides.map((s) => s.elements[0].text)).toEqual(["s1", "s3"]);
    expect(r.missing).toEqual(["missing-id"]);
    expect(r.slides[0].elements).toBeArray();   // 원본 JSON이 풀려 있다
    const p = await call(null, "get_slides", { service_id, offset: 3, limit: 10 });
    expect(p).toMatchObject({ total: 5, offset: 3, next_offset: null });
    expect(p.slides.map((s) => s.position)).toEqual([3, 4]);
    expect((await call(null, "get_slides", { service_id, limit: 2 })).next_offset).toBe(2);
    expect((await call(null, "get_slides", { service_id, limit: 1000 })).limit).toBe(100);
    await call(null, "delete_service", { service_id });
  });
});

describe("읽기 전용 (LYRA_READONLY)", () => {
  test("execute: 쓰기 도구는 READONLY, 읽기·발표 넘기기는 된다", async () => {
    const { service_id } = await call(null, "create_service", { title: "zz ro", date: "2030-05-01", worship_part: "1부" });
    await withRuntime({ readonly: true }, async () => {
      for (const [n, a] of [["create_service", { title: "x", date: "2030-01-01", worship_part: "1부" }],
        ["update_service", { service_id, fields: { title: "바뀜" } }], ["delete_service", { service_id }],
        ["upload_media", { filename: "a.txt", data_base64: "YQ==" }], ["import_pdf", { service_id, path: "/nope.pdf" }]]) {
        const e = await rejects(call(null, n, a));
        expect({ n, code: e.code }).toEqual({ n, code: "READONLY" });
      }
      expect((await call(null, "get_service", { service_id })).title).toBe("zz ro");
      expect((await call(null, "present_goto", { service_id, page_index: 0 })).ok ?? true).toBeTruthy();
      // 목록도 부를 수 있는 것만 보여 준다
      const n = names(core.listTools({ role: "admin", surface: "stdio" }));
      expect(n).toContain("get_service");
      expect(n).toContain("present_goto");
      expect(n).not.toContain("create_service");
    });
    await call(null, "delete_service", { service_id });
  });

  test("환경변수 해석: 1·true는 켬, 0·false·빈 값은 끔", async () => {
    const { readonlyFromEnv } = await import("../core/runtime/local.js");
    expect(["1", "true", "yes", "on"].map(readonlyFromEnv)).toEqual([true, true, true, true]);
    expect(["0", "false", "", undefined, "off", " no "].map(readonlyFromEnv)).toEqual([false, false, false, false, false, false]);
  });

  test("HTTP 멀티파트 특례(업로드·가져오기)도 읽기 전용을 지킨다", async () => {
    const { handleApi } = await import("../adapters/http.js");
    await withRuntime({ readonly: true }, async () => {
      for (const p of ["/api/upload", "/api/import?service_id=x", "/api/import-service"]) {
        const url = new URL(`http://localhost${p}`);
        const res = await handleApi(new Request(url, { method: "POST", body: new FormData() }), url);
        expect({ p, status: res.status }).toEqual({ p, status: 403 });
      }
      const url = new URL("http://localhost/api/tools/create_service");
      const res = await handleApi(new Request(url, { method: "POST", body: JSON.stringify({ title: "x", date: "2030-01-01", worship_part: "1부" }) }), url);
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("READONLY");
    });
  });

  test("CLI 실제 실행: LYRA_READONLY=1이면 쓰기는 종료코드 2, 읽기는 정상", () => {
    const data = mkdtempSync(join(tmpdir(), "lyra-ro-"));
    const run = (env, ...a) => Bun.spawnSync(["bun", "run", join(ROOT, "adapters/cli.js"), "call", ...a],
      { env: { ...process.env, LYRA_DATA: data, LYRA_OPEN: "0", ...env }, cwd: ROOT });
    const w = run({ LYRA_READONLY: "1" }, "create_service", "--json", JSON.stringify({ title: "x", date: "2030-01-01", worship_part: "1부" }));
    expect(w.exitCode).toBe(2);
    expect(w.stderr.toString()).toContain("읽기 전용");
    const r = run({ LYRA_READONLY: "1" }, "list_services");
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString())).toEqual([]);
    const who = JSON.parse(run({ LYRA_READONLY: "1" }, "whoami").stdout.toString());
    expect(who).toMatchObject({ kind: "local", id: "cli", via: "cli", readonly: true });
  });
});

describe("결과에 서버 절대경로를 넣지 않는다", () => {
  test("export_service_package는 저장소 키만, CLI는 그 키의 실제 경로를 path로 붙인다", async () => {
    const { service_id } = await call(null, "create_service", { title: "zz pkg", date: "2030-06-01", worship_part: "1부" });
    const res = await call(null, "export_service_package", { service_id, include_assets: false });
    expect(res.key).toStartWith("exports/");
    expect(res.path).toBeUndefined();
    const text = JSON.stringify(res);
    expect(text.includes(rt.storage.localPath("exports"))).toBe(false);
    expect(text.includes(tmpdir())).toBe(false);
    await call(null, "delete_service", { service_id });

    const data = mkdtempSync(join(tmpdir(), "lyra-cli-path-"));
    const cli = (...a) => Bun.spawnSync(["bun", "run", join(ROOT, "adapters/cli.js"), "call", ...a],
      { env: { ...process.env, LYRA_DATA: data, LYRA_OPEN: "0" }, cwd: ROOT });
    const s = JSON.parse(cli("create_service", "--json", JSON.stringify({ title: "zz", date: "2030-06-02", worship_part: "1부" })).stdout.toString());
    const out = JSON.parse(cli("export_service_package", "--json", JSON.stringify({ service_id: s.service_id, include_assets: false })).stdout.toString());
    expect(out.path).toBe(join(data, out.key));
    expect(await Bun.file(out.path).exists()).toBe(true);
  });
});

describe("stdio MCP (SDK 1.x, 메모리 전송)", () => {
  const connect = async (opts) => {
    const { buildMcpServer } = await import("../adapters/mcp.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = await buildMcpServer(opts);
    const client = new Client({ name: "zz-client", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };

  test("tools/list는 이름순 + title·annotations, updated_by는 'mcp'", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(names(tools)).toEqual(sorted(names(tools)));
    expect(tools.length).toBe(reg.list().length);
    const gs = tools.find((t) => t.name === "get_service");
    expect(gs.title).toBe("예배 전체 보기(슬라이드 포함)");
    expect(gs.annotations).toMatchObject({ readOnlyHint: true });
    const res = await client.callTool({ name: "create_service", arguments: { title: "zz stdio", date: "2030-07-01", worship_part: "1부" } });
    const { service_id } = JSON.parse(res.content[0].text);
    expect(db.get("SELECT updated_by FROM services WHERE id = ?", service_id).updated_by).toBe("mcp");
    const me = JSON.parse((await client.callTool({ name: "whoami", arguments: {} })).content[0].text);
    expect(me).toMatchObject({ kind: "local", via: "mcp", client: "zz-client", updated_by: "mcp" });
    await call(null, "delete_service", { service_id });
  });

  test("원격 표면 + 역할 상한: 목록·호출 모두 같은 규칙", async () => {
    const client = await connect({ surface: "remote", actor: core.mcpActor({ kind: "user", id: "kim@example.org", role: "admin" }) });
    const n = names((await client.listTools()).tools);
    expect(n).toEqual(sorted([...REMOTE_READ, ...REMOTE_READ_AUTOMATION, ...REMOTE_ADD, ...REMOTE_CHANGE]));
    const p = await client.callTool({ name: "present_goto", arguments: { page_index: 0 } });
    expect(p.isError).toBe(true);
    expect(p.content[0].text).toContain("unknown tool");
    const { service_id } = JSON.parse((await client.callTool({ name: "create_service",
      arguments: { title: "zz remote", date: "2030-07-02", worship_part: "1부" } })).content[0].text);
    expect(db.get("SELECT updated_by FROM services WHERE id = ?", service_id).updated_by).toBe("kim@example.org (zz-client)");
    const d = await client.callTool({ name: "delete_service", arguments: { service_id } });
    expect(d.isError).toBe(true);
    expect(d.content[0].text).toContain("FORBIDDEN");
    expect(db.get("SELECT id FROM services WHERE id = ?", service_id)).not.toBeNull();
    await call(null, "delete_service", { service_id });
  });
});
