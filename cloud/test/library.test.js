// PPT 라이브러리(cloud/src/library.js · library.tools.js · uploads.js prepareDirect) — 합성 데이터만.
// 실제 Worker·DO(workerd의 SQLite trigram)·R2·편집기 화면은 test/e2e-library.js(wrangler dev + 헤드리스 크롬)가 본다.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL, createR2Storage } from "../src/do-runtime.js";
import { migrate } from "../../core/db/migrate.js";
import { UPLOAD_SQL, createUploads, verifyRelay, DIRECT_MAX } from "../src/uploads.js";
import {
  migrateLibrary, hasFts, searchLibrary, createLibraryItem, updateLibraryItem, deleteLibraryItem, getItemRow, pickPages,
  listCategories, libraryMediaKeys, libraryStats, queryTerms, normTags, normText, _resetLibraryState, LIMITS,
} from "../src/library.js";

const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));

async function fresh() {
  const db = createDoDb(fakeDoStorage());
  migrate(db, SCHEMA);
  db.exec(DO_SQL);
  db.exec(UPLOAD_SQL);
  migrateLibrary(db);
  const bucket = fakeR2();
  const storage = createR2Storage(bucket);
  return { db, bucket, storage };
}
// 합성 장 그림 n장을 R2에 두고 [{key, bytes}]를 돌려준다(seed마다 다른 내용)
async function putPages(bucket, seed, n = 2, ext = "webp") {
  const out = [];
  for (let i = 0; i < n; i++) {
    const bytes = new TextEncoder().encode(`합성 그림 ${seed}-${i}`);
    const s = await sha(bytes);
    await bucket.put(`media/${s}.${ext}`, bytes, { sha256: s });
    out.push({ key: `${s}.${ext}`, bytes: bytes.length });
  }
  return out;
}
const opts = { actorKey: "editor@example.org" };

describe("만들기", () => {
  test("표 만들기는 몇 번 해도 같다 · trigram 색인", async () => {
    const { db } = await fresh();
    expect(migrateLibrary(db).fts).toBe(true);
    expect(hasFts(db)).toBe(true);
    expect(libraryStats(db)).toEqual({ items: 0, pages: 0, bytes: 0, fts: true });
  });

  test("장 그림이 R2에 있어야 하고(크기까지) 만들면 핀을 건다 — 손으로 건 핀은 이유를 그대로", async () => {
    const { db, bucket, storage } = await fresh();
    const pages = await putPages(bucket, "a", 3);
    db.run("INSERT INTO media (key, kind, pinned, pinned_by, pin_reason) VALUES (?, 'image', 1, 'admin@example.org', 'manual')", pages[2].key);
    const r = await createLibraryItem(db, storage, { title: "  합성   찬양 하나 ", category: "찬양", tags: "새벽, 별 ,새벽", pages, text: "고요한   새벽\r\n\r\n\r\n별빛" }, opts);
    expect(r.already).toBe(false);
    expect(r.item).toMatchObject({ title: "합성 찬양 하나", category: "찬양", tags: ["새벽", "별"], page_count: 3, text: "고요한 새벽\n\n별빛", text_source: "typed", rev: 1, created_by: "editor@example.org" });
    expect(r.item.cover_url).toBe(`/uploads/${pages[0].key}`);
    expect(r.item.pages.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(r.item.bytes).toBe(pages.reduce((n, p) => n + p.bytes, 0));
    const media = db.all("SELECT key, pinned, pin_reason, pinned_by, bytes FROM media ORDER BY key");
    expect(media.length).toBe(3);
    expect(media.every((m) => m.pinned === 1)).toBe(true);
    expect(media.find((m) => m.key === pages[0].key)).toMatchObject({ pin_reason: "library", pinned_by: "editor@example.org", bytes: pages[0].bytes });
    expect(media.find((m) => m.key === pages[2].key)).toMatchObject({ pin_reason: "manual", pinned_by: "admin@example.org" });
  });

  test("거절: 제목 없음 · 잘못된 주소 · 올라가지 않은 그림 · 크기 다름 · 장 수 초과 · 원본 sha", async () => {
    const { db, bucket, storage } = await fresh();
    const pages = await putPages(bucket, "b", 1);
    const code = (p) => p.then(() => "ok", (e) => e.code);
    expect(await code(createLibraryItem(db, storage, { title: " ", pages }, opts))).toBe("INVALID_INPUT");
    expect(await code(createLibraryItem(db, storage, { title: "x", pages: [{ key: "../../etc.webp" }] }, opts))).toBe("INVALID_INPUT");
    expect(await code(createLibraryItem(db, storage, { title: "x", pages: [{ key: `${"0".repeat(64)}.mp4` }] }, opts))).toBe("INVALID_INPUT");
    expect(await code(createLibraryItem(db, storage, { title: "x", pages: [{ key: `${"0".repeat(64)}.webp` }] }, opts))).toBe("UPLOAD_FAILED");
    expect(await code(createLibraryItem(db, storage, { title: "x", pages: [{ ...pages[0], bytes: pages[0].bytes + 1 }] }, opts))).toBe("UPLOAD_FAILED");
    expect(await code(createLibraryItem(db, storage, { title: "x", pages: Array(LIMITS.pages + 1).fill(pages[0]) }, opts))).toBe("INVALID_INPUT");
    expect(await code(createLibraryItem(db, storage, { title: "x", pages, source_sha256: "xyz" }, opts))).toBe("INVALID_INPUT");
    expect(db.get("SELECT COUNT(*) AS n FROM library_items").n).toBe(0);
    expect(db.get("SELECT COUNT(*) AS n FROM media").n).toBe(0);   // 실패하면 핀도 없다
  });

  test("같은 원본 파일(source_sha256)은 두 번 만들지 않는다 · /uploads/ 주소도 받는다", async () => {
    const { db, bucket, storage } = await fresh();
    const pages = await putPages(bucket, "c", 2);
    const src = "c".repeat(64);
    const a = await createLibraryItem(db, storage, { title: "합성 원본", pages: pages.map((p) => ({ key: `/uploads/${p.key}` })), source_sha256: src, source_name: "/어딘가/합성 원본.pdf" }, opts);
    expect(a.item.source_name).toBe("합성 원본.pdf");
    expect(a.item.pages.map((p) => p.bytes)).toEqual(pages.map((p) => p.bytes));   // bytes가 없으면 R2 크기로
    const b = await createLibraryItem(db, storage, { title: "다른 제목", pages, source_sha256: src }, opts);
    expect(b).toMatchObject({ already: true, item: { id: a.item.id, title: "합성 원본" } });
    expect(db.get("SELECT COUNT(*) AS n FROM library_items").n).toBe(1);
  });
});

describe("찾기", () => {
  async function seeded() {
    const env = await fresh();
    const { db, bucket, storage } = env;
    const mk = async (seed, args) => (await createLibraryItem(db, storage, { ...args, pages: await putPages(bucket, seed, 2) }, opts)).item;
    env.items = {
      star: await mk("s", { title: "합성 새벽 별 노래", category: "찬양", tags: ["새벽"], text: "고요한 새벽에 별빛이 내린다\n합성 가사 둘째 줄" }),
      hymn: await mk("h", { title: "509장 합성 찬송", category: "찬송가", tags: ["새찬송가"], text: "" }),
      eng: await mk("e", { title: "Morning Light (synthetic)", category: "기타", text: "Hello Sunrise" }),
      long: await mk("l", { title: "합성 긴 제목 하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉 열 열하나 열둘", category: "찬양", text: "" }),
    };
    return env;
  }
  const ids = (r) => r.items.map((x) => x.id);

  test("한 글자 · 두 글자(instr) · 세 글자 이상(trigram) · 여러 낱말(AND) · 대소문자", async () => {
    const { db, items } = await seeded();
    expect(ids(searchLibrary(db, { query: "별" }))).toEqual([items.star.id]);
    expect(ids(searchLibrary(db, { query: "별빛이" }))).toEqual([items.star.id]);          // 본문(글자 층)
    expect(searchLibrary(db, { query: "별빛이" }).items[0]).toMatchObject({ matched_in: "text" });
    expect(searchLibrary(db, { query: "별빛이" }).items[0].snippet).toContain("별빛이");
    expect(ids(searchLibrary(db, { query: "509" }))).toEqual([items.hymn.id]);
    expect(ids(searchLibrary(db, { query: "50" }))).toEqual([items.hymn.id]);
    expect(ids(searchLibrary(db, { query: "새벽 노래" }))).toEqual([items.star.id]);
    expect(ids(searchLibrary(db, { query: "새벽 509" }))).toEqual([]);
    expect(ids(searchLibrary(db, { query: "MORNING sunrise" }))).toEqual([items.eng.id]);
    expect(ids(searchLibrary(db, { query: "새찬송가" }))).toEqual([items.hymn.id]);         // 태그
    expect(searchLibrary(db, { query: "합성" }).items.length).toBe(3);   // 영어 항목에는 "합성"이 없다
  });

  test("NFD(맥 파일 이름)로 찾아도 · 50바이트 넘는 검색어도(LIKE 한도 없음)", async () => {
    const { db, items } = await seeded();
    expect(ids(searchLibrary(db, { query: "별빛이".normalize("NFD") }))).toEqual([items.star.id]);
    const longQ = "긴 제목 하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉 열 열하나 열둘".replace(/ /g, "");
    expect(new TextEncoder().encode(longQ).length).toBeGreaterThan(50);
    expect(ids(searchLibrary(db, { query: "합성 긴 제목 하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉 열 열하나 열둘".split(" ").slice(0, 3).join(" ") }))).toEqual([items.long.id]);
    expect(queryTerms(" a  B a ")).toEqual(["a", "b"]);
  });

  test("분류 거르기 · 둘러보기(분류·이름순) · 쪽 넘기기 · 분류 수", async () => {
    const { db, items } = await seeded();
    expect(ids(searchLibrary(db, { category: "찬양" }))).toEqual([items.long.id, items.star.id]);
    expect(ids(searchLibrary(db, { query: "합성", category: "찬송가" }))).toEqual([items.hymn.id]);
    const p1 = searchLibrary(db, { limit: 3 });
    expect(p1.items.map((x) => x.category)).toEqual(["기타", "찬송가", "찬양"]);
    expect(p1).toMatchObject({ has_more: true, next_offset: 3 });
    const p2 = searchLibrary(db, { limit: 3, offset: 3 });
    expect(p2).toMatchObject({ has_more: false, next_offset: null });
    expect(p2.items.length).toBe(1);
    expect(listCategories(db)).toEqual([{ category: "찬송가", count: 1 }, { category: "찬양", count: 2 }, { category: "기타", count: 1 }]);
    expect(searchLibrary(db, { categories: true }).categories.length).toBe(3);
    // 결과에 장 목록·검색용 글자 전체는 싣지 않는다(목록이 가볍게)
    expect(p1.items[0].pages).toBeUndefined();
    expect(p1.items[0].text).toBeUndefined();
  });

  test("trigram이 없으면(옛 SQLite) 전부 instr로 — 결과는 같다", async () => {
    const { db, items } = await seeded();
    db.exec("DROP TABLE library_fts");
    _resetLibraryState();
    expect(hasFts(db)).toBe(false);
    expect(ids(searchLibrary(db, { query: "별빛이" }))).toEqual([items.star.id]);
    expect(ids(searchLibrary(db, { query: "509 합성" }))).toEqual([items.hymn.id]);
    _resetLibraryState();
  });
});

describe("고치기 · 지우기 · 장 고르기", () => {
  test("고치면 검색 색인도 바뀐다 · base_rev · 바꿀 게 없으면 판 그대로", async () => {
    const { db, bucket, storage } = await fresh();
    const { item } = await createLibraryItem(db, storage, { title: "합성 옛 제목", pages: await putPages(bucket, "u", 1) }, opts);
    const r = updateLibraryItem(db, { item_id: item.id, title: "합성 새 제목", category: "찬송가", tags: ["가을"], text: "새로 적은 가사", base_rev: 1 }, { actorKey: "kim@example.org" });
    expect(r.item).toMatchObject({ title: "합성 새 제목", category: "찬송가", tags: ["가을"], text_source: "typed", rev: 2, updated_by: "kim@example.org" });
    expect(searchLibrary(db, { query: "옛 제목" }).items.length).toBe(0);
    expect(searchLibrary(db, { query: "새로 적은" }).items.length).toBe(1);
    expect(searchLibrary(db, { query: "가을" }).items.length).toBe(1);
    expect(() => updateLibraryItem(db, { item_id: item.id, title: "늦음", base_rev: 1 })).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(updateLibraryItem(db, { item_id: item.id, title: "합성 새 제목" })).toMatchObject({ changed: false, item: { rev: 2 } });
    expect(() => updateLibraryItem(db, { item_id: item.id, title: "" })).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(() => updateLibraryItem(db, { item_id: "nope" })).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
  });

  test("지우면 다른 항목이 안 쓰는 그림만 'library' 핀을 푼다 — R2 파일은 그대로", async () => {
    const { db, bucket, storage } = await fresh();
    const shared = await putPages(bucket, "x", 1);
    const own = await putPages(bucket, "y", 2);
    const a = (await createLibraryItem(db, storage, { title: "합성 A", pages: [...shared, ...own] }, opts)).item;
    const b = (await createLibraryItem(db, storage, { title: "합성 B", pages: shared }, opts)).item;
    db.run("UPDATE media SET pin_reason = 'manual' WHERE key = ?", own[1].key);   // 그사이 누가 손으로 핀(이유 바뀜)
    expect(libraryMediaKeys(db).size).toBe(3);
    const r = deleteLibraryItem(db, { item_id: a.id });
    expect(r).toMatchObject({ deleted: true, unpinned: 1, kept_files: 3 });
    const pin = Object.fromEntries(db.all("SELECT key, pinned FROM media").map((m) => [m.key, m.pinned]));
    expect(pin[shared[0].key]).toBe(1);   // B가 쓴다
    expect(pin[own[0].key]).toBe(0);      // 이제 아무 항목도 안 쓴다
    expect(pin[own[1].key]).toBe(1);      // 손으로 건 핀
    expect(bucket.objects.size).toBe(3);  // 파일은 지우지 않는다
    expect(searchLibrary(db, { query: "합성" }).items.map((x) => x.id)).toEqual([b.id]);
    expect(() => getItemRow(db, a.id)).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(() => deleteLibraryItem(db, { item_id: b.id, base_rev: 9 })).toThrow(expect.objectContaining({ code: "CONFLICT" }));
  });

  test("장 고르기: 전부 · 범위 · 번호 목록 · 범위 밖", async () => {
    const { db, bucket, storage } = await fresh();
    const pages = await putPages(bucket, "p", 4);
    const { item } = await createLibraryItem(db, storage, { title: "합성 4장", pages }, opts);
    const row = getItemRow(db, item.id);
    expect(pickPages(row).map((p) => p.n)).toEqual([1, 2, 3, 4]);
    expect(pickPages(row, { from: 2, to: 3 }).map((p) => p.url)).toEqual([`/uploads/${pages[1].key}`, `/uploads/${pages[2].key}`]);
    expect(pickPages(row, { from: 3 }).map((p) => p.n)).toEqual([3, 4]);
    expect(pickPages(row, { pages: [4, 1, 1], from: 2 }).map((p) => p.n)).toEqual([4, 1, 1]);
    for (const bad of [{ from: 0 }, { to: 5 }, { from: 3, to: 2 }, { pages: [5] }, { pages: [1.5] }]) {
      expect(() => pickPages(row, bad)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    }
  });

  test("검색용 글자: 제어 문자(크롬 PDF의 띄어쓰기 글리프 \\u0001)는 띄어쓰기로 · 빈 줄은 하나까지", () => {
    expect(normText("고요한\u0001새벽에\u0001\u0001별빛이\n\n\n\n둘째\t줄")).toBe("고요한 새벽에 별빛이\n\n둘째 줄");
  });

  test("태그 다듬기", () => {
    expect(normTags(["  a ", "a", "#b", ""])).toEqual(["a", "#b"]);
    expect(normTags("가,나，다#라")).toEqual(["가", "나", "다", "라"]);
    expect(normTags(Array.from({ length: 40 }, (_, i) => `t${i}`)).length).toBe(LIMITS.tags);
  });
});

describe("올릴 주소(prepareDirect) — 세션 행 없이", () => {
  test("이미 있으면 already · 없으면 sha256이 실린 relay 주소 · 행을 쓰지 않는다", async () => {
    const { db, bucket } = await fresh();
    const uploads = createUploads({ db, bucket, env: { LYRA_UPLOAD_SECRET: "t-secret", LYRA_UPLOAD_MODE: "relay" } });
    const [have] = await putPages(bucket, "d", 1);
    const w0 = db.stats.rowsWritten;
    const r = await uploads.prepareDirect([
      { sha256: have.key.slice(0, 64), bytes: have.bytes, ext: "webp" },
      { sha256: "e".repeat(64), bytes: 1234, ext: ".PNG" },
    ]);
    expect(db.stats.rowsWritten).toBe(w0);
    expect(db.get("SELECT COUNT(*) AS n FROM upload_sessions").n).toBe(0);
    expect(r.mode).toBe("relay");
    expect(r.pages[0]).toMatchObject({ already: true, url: `/uploads/${have.key}` });
    expect(r.pages[1]).toMatchObject({ already: false, key: `${"e".repeat(64)}.png`, content_type: "image/png" });
    const u = new URL(r.pages[1].put_url, "https://x.example");
    const p = await verifyRelay("t-secret", u.searchParams.get("d"), u.searchParams.get("sig"));
    expect(p).toMatchObject({ key: `media/${"e".repeat(64)}.png`, size: 1234, sha: "e".repeat(64), ct: "image/png" });
    expect(p.mpu).toBeUndefined();
  });

  test("거절: 영상 · 20MB 넘는 그림 · 너무 많음 · 설정 없음", async () => {
    const { db, bucket } = await fresh();
    const uploads = createUploads({ db, bucket, env: { LYRA_UPLOAD_SECRET: "t" } });
    const code = (p) => p.then(() => "ok", (e) => e.code);
    expect(await code(uploads.prepareDirect([{ sha256: "a".repeat(64), bytes: 10, ext: "mp4" }]))).toBe("INVALID_INPUT");
    expect(await code(uploads.prepareDirect([{ sha256: "a".repeat(64), bytes: 21 * 1024 * 1024, ext: "webp" }]))).toBe("INVALID_INPUT");
    expect(await code(uploads.prepareDirect(Array(DIRECT_MAX + 1).fill({ sha256: "a".repeat(64), bytes: 10, ext: "webp" })))).toBe("INVALID_INPUT");
    expect(await code(createUploads({ db, bucket, env: {} }).prepareDirect([{ sha256: "a".repeat(64), bytes: 10, ext: "webp" }]))).toBe("NOT_CONFIGURED");
  });
});

// 도구(역할 · 원격 MCP 노출 · 예배에 넣기 · 읽기 전용)는 따로 뜬 프로세스에서 — 클라우드 도구를 이 프로세스에 실으면 설치판 시험과 섞인다.
describe("도구(따로 뜬 프로세스)", () => {
  const run = Bun.spawnSync(["bun", "run", new URL("./_library-probe.js", import.meta.url).pathname], { stdout: "pipe", stderr: "pipe" });
  const out = JSON.parse(String(run.stdout).trim().split("\n").pop() || "{}");

  test("주보 2부예배: 찬송·주제찬양을 라이브러리 그림으로, 다시 돌려도 하나", () => {
    expect(out.weekly).toEqual({ status: "created", again: "exists", same: true, page_uses: [2, 2, 1], not_in_library: [902, 904] });
  });

  test("역할: 찾기 = 검토자 이상 · 넣기 = 자동화 이상 · 올리기·고치기·지우기 = 편집자 이상", () => {
    expect(run.exitCode).toBe(0);
    expect(out.search).toEqual({ reviewer: "ok", automation: "ok", editor: "ok", admin: "ok" });
    expect(out.create).toEqual({ reviewer: "FORBIDDEN", automation: "FORBIDDEN", editor: "ok", admin: "ok" });
    expect(out.add.reviewer).toBe("FORBIDDEN");
    expect(out.update.automation).toBe("FORBIDDEN");
    expect(out.del.automation).toBe("FORBIDDEN");
    expect(out.prepare.automation).toBe("FORBIDDEN");
  });

  test("원격 MCP에는 찾기·보기·넣기만(올리기·고치기·지우기는 편집기만)", () => {
    expect(out.listed.reviewer).toEqual(["search_library", "get_library_item"]);
    for (const r of ["automation", "editor", "admin"]) expect(out.listed[r]).toEqual(["search_library", "get_library_item", "add_library_slides"]);
    expect(out.editor_http.length).toBe(7);
    expect(out.mcp.search.isError).toBe(false);
    expect(out.mcp.add.isError).toBe(false);
    expect(out.mcp.create).toMatchObject({ isError: true });
  });

  test("예배에 넣기: 고른 장만 · 그 자리에 · 같은 그림 주소 · 알림은 그 예배 하나", () => {
    expect(out.add.pages).toEqual([2, 3]);
    expect(out.add.order[0]).toBe("first");
    expect(out.add.order[3]).toBe("blank");
    expect(out.add.same_urls).toBe(true);
    expect(out.add.changed).toEqual([{ tool: "add_library_slides", service_id: true, full: true }]);
    expect(out.add.bad_range).toBe("INVALID_INPUT");
    expect(out.add.no_service).toBe("NOT_FOUND");
  });

  test("같은 원본은 한 번 · 고치기 판 · 올릴 주소 · 읽기 전용 · 지워도 넣은 장은 그대로", () => {
    expect(out.made.already).toBe(false);
    expect(out.again).toBe(true);
    expect(out.update.editor).toBe(2);
    expect(out.update.conflict).toBe("CONFLICT");
    expect(out.prepare).toMatchObject({ mode: "relay", already: [true, false], abs: true });
    expect(out.readonly).toEqual({ search: "ok", create: "READONLY", add: "READONLY" });
    expect(out.del).toMatchObject({ editor: true, gone: "NOT_FOUND", slides_kept: 3 });
  });
});
