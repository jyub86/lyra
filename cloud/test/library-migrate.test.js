// cloud/migrate/library-migrate.js — 맥의 옛 PPT 라이브러리 → 클라우드 라이브러리 옮기기(합성 파일만).
// 계획(폴더 훑기 · 같은 파일 · 제목/분류 · 장 수 · 검색 글자) · 변환(poppler·cwebp — 없으면 건너뜀) ·
// 실제 옮기기는 **따로 띄운 CLI**를 가짜 클라우드(Bun.serve)에 대고 돌린다: 하루 예산에서 멈추기 · 이어 하기 · 실패 기록 ·
// 상태 파일을 잃어도 같은 원본은 건너뜀 · 역할 확인 · 원본 폴더·DB를 건드리지 않음.
// (CLI를 따로 띄우는 이유: 도구가 설치판 모듈을 싣기 전에 LYRA_DATA를 작업 폴더로 돌린다 — 같은 프로세스면 다른 시험의 data 경로가 바뀐다.)
import { test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { makePdf, makePptx, makeInstalledDb } from "./_synthetic-files.js";
import {
  parseArgs, readInstalledDb, scanFolder, planFiles, textOf, titleOf, categoryOf, hymnNumberOf, rowsFor, estimate, report, convertFile,
} from "../migrate/library-migrate.js";
import { extractText } from "../../core/lib/ppt-extract.js";
import { findPoppler } from "../../core/lib/poppler.js";
import { findCwebp } from "../../core/lib/webp.js";

const CLI = resolve(import.meta.dir, "../migrate/library-migrate.js");
const hasConv = !!(findPoppler("pdftoppm") && findCwebp());
let T, LIB, PDFS, DB, SONG_PPT;
const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const tree = (d) => readdirSync(d, { recursive: true }).map(String).sort();

beforeAll(() => {
  T = mkdtempSync(join(tmpdir(), "lyra-libmig-"));
  LIB = join(T, "library");
  for (const d of ["찬송가", "찬양", "기타"]) mkdirSync(join(LIB, d), { recursive: true });
  writeFileSync(join(LIB, "찬송가", "새찬송가 509장 합성.pdf"), makePdf(["Synthetic hymn 1", "Synthetic hymn 2"]));
  const pptx = makePptx(["합성 가사 첫째 장 빛나는 노래", "합성 가사 둘째 장", "합성 가사 셋째 장"]);
  writeFileSync(join(LIB, "찬양", "PPT 합성 노래 16_9 (WIDE).pptx"), pptx);
  writeFileSync(join(LIB, "찬양", "합성 노래 복사본.pptx"), pptx);   // 같은 내용 → 한 항목
  SONG_PPT = join(LIB, "찬양", "합성 그림 노래".normalize("NFD") + ".ppt");   // macOS처럼 자모 분리된 이름
  writeFileSync(SONG_PPT, crypto.getRandomValues(new Uint8Array(2048)));
  writeFileSync(join(LIB, "기타", ".숨김.pptx"), pptx);
  writeFileSync(join(LIB, "기타", "~$잠금.pptx"), pptx);
  writeFileSync(join(LIB, "기타", "메모.txt"), "x");
  DB = join(T, "worship.db");
  makeInstalledDb(DB, {
    libraryDir: LIB,
    songs: [{ title: "합성 그림 노래", source: SONG_PPT, pages: ["합성 그림 가사 하나", "합성 그림 가사 둘", "합성 그림 가사 셋", "합성 그림 가사 넷"] }],
    hymns: [{ number: 509, title: "합성 찬송", verses: ["합성 찬송 첫 절 가사", "합성 찬송 둘째 절 가사"] }],
  });
  PDFS = join(T, "pdfs");
  mkdirSync(PDFS);
  writeFileSync(join(PDFS, "A 합성.pdf"), makePdf(["Synthetic A one", "Synthetic A two"]));
  writeFileSync(join(PDFS, "B 합성.pdf"), makePdf(["Synthetic B one", "Synthetic B two", "Synthetic B three"]));
  writeFileSync(join(PDFS, "C 깨진.pdf"), new TextEncoder().encode("%PDF-1.4 broken"));
});
afterAll(() => rmSync(T, { recursive: true, force: true }));

test("인자: --db · --state(저장소 밖) 필수 · 숫자", () => {
  expect(() => parseArgs(["--state", "/tmp/x"])).toThrow(/--db/);
  expect(() => parseArgs(["--db", "x"])).toThrow(/--state/);
  expect(() => parseArgs(["--db", "x", "--state", resolve(import.meta.dir, "tmp-state")])).toThrow(/저장소 밖/);
  const o = parseArgs(["--db", "x", "--state", "/tmp/lyra-x", "--dry-run", "--max-rows", "500", "--jobs", "9", "--limit", "3", "--sample", "0"]);
  expect([o.dryRun, o.maxRows, o.jobs, o.limit, o.sample]).toEqual([true, 500, 6, 3, 0]);
});

test("설치판 DB는 사본으로 읽는다 — library_dir · 찬양 가사(경로·이름) · 찬송가", () => {
  const before = sha(readFileSync(DB)), mtime = statSync(DB).mtimeMs;
  const src = readInstalledDb(DB, join(T, "state-db"));
  expect(src.libraryDir).toBe(LIB);
  expect(src.songs.get("path:" + SONG_PPT.normalize("NFC")).pages).toBe(4);
  expect(src.songs.get("name:" + "합성 그림 노래.ppt").text).toContain("합성 그림 가사 넷");
  expect(src.hymns.get(509).title).toBe("합성 찬송");
  expect(sha(readFileSync(DB))).toBe(before);
  expect(statSync(DB).mtimeMs).toBe(mtime);
  expect(existsSync(join(T, "state-db", "source-db", "worship.db"))).toBe(true);
});

test("폴더 훑기: 지원 형식만 · 숨김/잠금 빼기 · 이름 NFC", () => {
  const files = scanFolder(LIB);
  expect(files.map((f) => f.ext).sort()).toEqual([".pdf", ".ppt", ".pptx", ".pptx"]);
  expect(files.every((f) => f.rel === f.rel.normalize("NFC"))).toBe(true);
  expect(files.some((f) => f.name === "합성 그림 노래.ppt")).toBe(true);
  expect(() => scanFolder(join(T, "없음"))).toThrow(/폴더가 없습니다/);
});

test("제목 · 분류 · 찬송가 번호", () => {
  expect(titleOf("PPT 합성 노래 16_9 (WIDE).pptx")).toBe("합성 노래");
  expect(categoryOf("찬송가/새찬송가 509장.pdf")).toBe("찬송가");
  expect(categoryOf("찬양/x.pptx")).toBe("찬양");
  expect(categoryOf("기타/x.pptx")).toBe("기타");
  expect(hymnNumberOf("찬송가/새찬송가 509장 합성.pdf")).toBe(509);
  expect(hymnNumberOf("찬송가/023 만입이 내게 있으면.ppt")).toBe(23);
  expect(hymnNumberOf("찬양/3장 노래.pptx")).toBe(null);   // 찬송가 경로가 아니면 번호로 보지 않는다
  expect(hymnNumberOf("찬송가/700장.pptx")).toBe(null);
});

test("계획: 같은 파일 한 항목 · 장 수 · 검색 글자 출처 · sha 캐시", async () => {
  const src = readInstalledDb(DB, join(T, "state-plan"));
  const cache = {};
  const items = await planFiles(scanFolder(LIB), src, { shaCache: cache, extractText });
  const by = (n) => items.find((i) => i.name.startsWith(n));
  const dup = items.filter((i) => i.dupOf);
  expect(dup.length).toBe(1);
  const pptx = items.find((i) => i.ext === ".pptx" && !i.dupOf);
  expect([pptx.pages, pptx.pagesKnown, pptx.title, pptx.category, pptx.texts[0].source]).toEqual([3, true, pptx.name.startsWith("PPT") ? "합성 노래" : "합성 노래 복사본", "찬양", "ppt"]);
  const song = by("합성 그림 노래");
  expect([song.pagesKnown, song.songPages, song.texts[0].source]).toEqual([false, 4, "lyrics"]);
  const hymn = by("새찬송가");
  expect(hymn.hymn).toBe(509);
  expect(hymn.texts.map((t) => t.source)).toContain("hymn");
  expect(textOf(hymn).text).toContain("509장 합성 찬송");
  expect(textOf({ texts: [] }, "  Synthetic   words from the PDF layer  ")).toEqual({ text: "Synthetic words from the PDF layer", text_source: "pdf" });
  expect(textOf({ texts: [] }, "short")).toEqual({ text: "", text_source: "none" });
  expect(Object.keys(cache).length).toBe(4);
  // 캐시가 맞으면 다시 읽지 않는다(크기·수정 시각이 같을 때)
  const again = await planFiles(scanFolder(LIB), src, { shaCache: cache, extractText });
  expect(again.map((i) => i.sha)).toEqual(items.map((i) => i.sha));
});

test.skipIf(!findPoppler("pdfinfo"))("추정: 행 = 항목당 5 + 그림(장 + 표지)마다 2 · 보고서에 파일 이름이 없다", async () => {
  expect(rowsFor(30)).toBe(67);          // 스테이징 실측 30장 + 표지 = 67
  expect(rowsFor(2, false)).toBe(9);     // 표지 없는 2장 = 9(실측)
  const src = readInstalledDb(DB, join(T, "state-est"));
  const items = await planFiles(scanFolder(LIB), src, { extractText });
  const e = estimate(items, { pageBytes: 100_000, pptRatio: 1.25 });
  expect([e.files, e.items, e.duplicates]).toEqual([4, 3, 1]);
  expect(e.pagesKnown).toBe(5);          // pptx 3 + pdf 2
  expect(e.pagesEst).toBe(5);            // .ppt: 가사 4장 × 1.25
  expect(e.rowsWritten).toBe(rowsFor(3) + rowsFor(2) + rowsFor(5));
  expect(e.text).toEqual({ ppt: 1, pdf: 1, lyrics: 1, hymn: 0, later: 0 });   // 찬송가 PDF는 자기 글자가 먼저(찬송가 본문도 뒤에 붙는다)
  const r = report(e, { sampled: 0 });
  expect(r).toContain("항목 3개");
  for (const i of items) expect(r.includes(i.title) || r.includes(i.name)).toBe(false);
});

test.skipIf(!hasConv)("변환: PDF → 1920 WebP 장 + 480 표지 + PDF 글자", async () => {
  const src = readInstalledDb(DB, join(T, "state-conv"));
  const items = await planFiles(scanFolder(PDFS), src, { extractText });
  const a = items.find((i) => i.name.startsWith("A"));
  const work = join(T, "work-a");
  const c = await convertFile({ ...a, texts: [] }, { pdftoppm: findPoppler("pdftoppm"), pdftotext: findPoppler("pdftotext"), cwebp: findCwebp() }, work, join(T, "lo"));
  expect(c.pages.length).toBe(2);
  expect(c.pages.every((p) => p.width === 1920 && p.height === 1080 && p.bytes > 0 && /^[0-9a-f]{64}$/.test(p.sha))).toBe(true);
  const webp = readFileSync(c.cover.path);
  expect(new TextDecoder().decode(webp.subarray(0, 4))).toBe("RIFF");
  expect(c.cover.bytes).toBeLessThan(c.pages[0].bytes);
  expect(c.pdfText).toContain("Synthetic A one");
  const bad = items.find((i) => i.name.startsWith("C"));
  await expect(convertFile(bad, { pdftoppm: findPoppler("pdftoppm"), cwebp: findCwebp() }, join(T, "work-c"), join(T, "lo"))).rejects.toThrow(/pdftoppm|쪽/);
});

// ── 가짜 클라우드에 대고 CLI ──
function fakeCloud(role = "editor") {
  const r2 = new Map(), items = new Map(), calls = [];
  const server = Bun.serve({ port: 0, async fetch(req) {
    const url = new URL(req.url);
    if (req.headers.get("x-test-auth") !== "ok") return new Response("login", { status: 302, headers: { location: "/login" } });
    if (req.method === "PUT" && url.pathname.startsWith("/put/")) {
      const key = url.pathname.slice(5), body = new Uint8Array(await req.arrayBuffer());
      if (sha(body) !== key.split(".")[0]) return new Response("sha", { status: 400 });
      r2.set(key, body.length); calls.push("PUT");
      return new Response("ok");
    }
    const name = url.pathname.replace("/api/tools/", "");
    const args = await req.json();
    calls.push(name);
    const json = (body, rows = 0, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-lyra-rows-written": String(rows), "x-lyra-rows-read": "1" } });
    if (name === "whoami") return json({ role, kind: "user", readonly: false });
    if (!["editor", "admin"].includes(role)) return json({ error: "역할", code: "FORBIDDEN" }, 0, 403);
    if (name === "prepare_library_upload") {
      if (args.source_sha256) return json({ existing: items.get(args.source_sha256) ?? null, pages: [] });
      return json({ mode: "relay", pages: args.pages.map((p) => { const key = `${p.sha256}.${p.ext}`; return r2.has(key) ? { key, already: true } : { key, already: false, put_url: `${url.origin}/put/${key}`, content_type: "image/webp" }; }) });
    }
    if (name === "create_library_item") {
      for (const p of [...args.pages, { key: args.cover }]) if (!r2.has(p.key)) return json({ error: `R2에 없음 ${p.key}`, code: "INVALID_INPUT" }, 0, 400);
      if (items.has(args.source_sha256)) return json({ already: true, item: items.get(args.source_sha256) });
      const item = { id: `L${items.size + 1}`, title: args.title, page_count: args.pages.length, text_source: args.text_source, text: args.text, category: args.category };
      items.set(args.source_sha256, item);
      return json({ already: false, item }, rowsFor(args.pages.length, !!args.cover));
    }
    return json({ error: "unknown" }, 0, 404);
  } });
  return { server, r2, items, calls, stop: () => server.stop(true) };
}
// 비동기로 띄운다 — spawnSync는 이 프로세스의 가짜 클라우드(Bun.serve)까지 멈춰 세운다.
async function cli(args, cfgPath) {
  const p = Bun.spawn(["bun", "run", CLI, ...args, ...(cfgPath ? ["--config", cfgPath] : [])], { stdout: "pipe", stderr: "pipe", env: { ...process.env, LYRA_CLOUD_CONFIG: "" } });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out + err };
}
const writeCfg = (port, file) => { writeFileSync(file, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { "x-test-auth": "ok" } } } })); return file; };

test("미리 보기(--dry-run): 아무것도 보내지 않고 숫자만 · 파일별 계획은 작업 폴더에", async () => {
  const st = join(T, "state-dry");
  const r = await cli(["--dry-run", "--db", DB, "--state", st, "--sample", "0"]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("항목 3개");
  expect(r.out).toContain("DO 행 쓰기");
  expect(r.out).not.toContain("합성 노래");
  const plan = JSON.parse(readFileSync(join(st, "dry-run.json"), "utf8"));
  expect(plan.items.length).toBe(4);
}, 60_000);

test.skipIf(!hasConv)("옮기기: 하루 예산에서 멈춤 → 이어 하기 → 실패 기록 → 다시 돌려도 그대로 · 원본 폴더·DB 그대로", async () => {
  const cloud = fakeCloud("editor");
  try {
    const cfg = writeCfg(cloud.server.port, join(T, "cfg.json"));
    const st = join(T, "state-run");
    const before = tree(PDFS), dbSha = sha(readFileSync(DB));
    // A(2장) = 11행. 예산 20이면 B(3장 = 13행)는 오늘 못 한다.
    let r = await cli(["--db", DB, "--dir", PDFS, "--state", st, "--max-rows", "20", "--jobs", "1"], cfg);
    expect(r.code).toBe(0);
    expect(r.out).toContain("오늘 예산");
    expect(cloud.items.size).toBe(1);
    let state = JSON.parse(readFileSync(join(st, "library-migrate-state.json"), "utf8"));
    expect(Object.values(state.days)[0]).toBe(rowsFor(2));
    // 예산을 늘려 이어 한다 — A는 건너뛰고 B는 끝, C(깨진 PDF)는 실패로 기록하고 계속
    r = await cli(["--db", DB, "--dir", PDFS, "--state", st, "--max-rows", "1000", "--jobs", "2"], cfg);
    expect(r.code).toBe(0);
    expect(cloud.items.size).toBe(2);
    state = JSON.parse(readFileSync(join(st, "library-migrate-state.json"), "utf8"));
    const st3 = Object.values(state.files).map((f) => f.status).sort();
    expect(st3).toEqual(["done", "done", "failed"]);
    expect(Object.values(state.days)[0]).toBe(rowsFor(2) + rowsFor(3));
    const b = [...cloud.items.values()].find((i) => i.page_count === 3);
    expect([b.title, b.category, b.text_source]).toEqual(["B 합성", "기타", "pdf"]);
    expect(b.text).toContain("Synthetic B three");
    // 다시: 끝난 항목은 클라우드에 묻지도 않는다(실패한 C만 다시 해 본다)
    const n = cloud.calls.length;
    r = await cli(["--db", DB, "--dir", PDFS, "--state", st], cfg);
    expect(cloud.calls.slice(n).filter((c) => c !== "whoami")).toEqual(["prepare_library_upload"]);
    // 상태 파일을 잃어도: 같은 원본은 서버가 existing → 다시 그리지도 올리지도 않는다
    rmSync(join(st, "library-migrate-state.json"));
    const m = cloud.calls.length;
    r = await cli(["--db", DB, "--dir", PDFS, "--state", st], cfg);
    expect(r.out).toContain("이미 있음 2");
    expect(cloud.calls.slice(m).filter((c) => c === "PUT" || c === "create_library_item").length).toBe(0);
    expect(tree(PDFS)).toEqual(before);          // 원본 폴더에 아무것도 생기지 않았다
    expect(sha(readFileSync(DB))).toBe(dbSha);   // 설치판 DB 그대로
    expect(existsSync(join(st, "work")) ? readdirSync(join(st, "work")).length : 0).toBe(0);   // 변환 그림은 지웠다
  } finally { cloud.stop(); }
}, 120_000);

test("옮기기: 편집자·관리자가 아니면 시작하지 않는다(종료코드 5) · 인증 실패", async () => {
  const cloud = fakeCloud("automation");
  try {
    const r = await cli(["--db", DB, "--dir", PDFS, "--state", join(T, "state-role")], writeCfg(cloud.server.port, join(T, "cfg-bot.json")));
    expect(r.code).toBe(hasConv ? 5 : 2);
    if (hasConv) expect(r.out).toContain("편집자·관리자");
    expect(cloud.calls.filter((c) => c !== "whoami").length).toBe(0);
    const bad = join(T, "cfg-bad.json");
    writeFileSync(bad, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `http://127.0.0.1:${cloud.server.port}/mcp`, headers: {} } } }));
    const r2 = await cli(["--db", DB, "--dir", PDFS, "--state", join(T, "state-auth")], bad);
    expect(r2.code).toBe(hasConv ? 3 : 2);
    if (hasConv) expect(r2.out).toContain("인증 실패");
  } finally { cloud.stop(); }
}, 60_000);
