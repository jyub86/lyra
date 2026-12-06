#!/usr/bin/env bun
// 맥 PPT 라이브러리 옮기기 도구(cloud/migrate/library-migrate.js)를 로컬 wrangler dev에 처음부터 끝까지. 합성 파일만.
//   bun run cloud/test/e2e-library-migrate.js   (wrangler dev를 스스로 띄운다 — 포트 8792 · 임시 폴더)
//
// 합성 라이브러리(LibreOffice가 합성 PDF로 만든 진짜 .pptx·.ppt + 손으로 짠 PDF) + 합성 설치판 DB(찬양 가사·찬송가 본문)로:
//   미리 보기(--dry-run)는 클라우드에 아무것도 쓰지 않는다 · 검토자·봇 설정은 시작하지 않는다(종료코드 5) ·
//   하루 예산에서 멈춤 → 다음 실행이 이어 한다 → 세 번째는 할 일 없음 · 상태 파일을 잃어도 원본 sha256으로 "이미 있음"(행 쓰기 0) ·
//   **서버가 알려 준 행 쓰기 = 도구의 추정(rowsFor)** · 장 그림 1920px WebP · 검색 글자 출처(ppt · lyrics · hymn · pdf) ·
//   분류 · 같은 내용 파일 한 항목 · 옮긴 항목을 예배에 넣기 · 원본 폴더·설치판 DB는 그대로(잠금 파일 없음) · 작업 그림은 지운다
// 배포판·스테이징에는 돌리지 않는다(스스로 띄운 localhost만).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { makeInstalledDb, makePdf } from "./_synthetic-files.js";
import { rowsFor } from "../migrate/library-migrate.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8792);
const BASE = `http://127.0.0.1:${PORT}`;
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-libmig-"));
const persist = join(work, "wrangler-state");
const lib = join(work, "library");          // 합성 "맥 라이브러리 폴더"
const dbPath = join(work, "installed", "worship.db");
const state = join(work, "migrate-state");
const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})), w: Number(res.headers.get("x-lyra-rows-written") ?? NaN) };
}
function config(name, headers) {
  const p = join(work, `${name}.json`);
  writeFileSync(p, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `${BASE}/mcp`, headers } } }));
  return p;
}
async function migrate(args) {
  const p = Bun.spawn(["bun", "run", "cloud/migrate/library-migrate.js", "--db", dbPath, "--state", state, "--jobs", "1", ...args],
    { cwd: REPO, env: { ...process.env, LYRA_CLOUD_CONFIG: "" }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out: out + err };
}
const readState = () => JSON.parse(readFileSync(join(state, "library-migrate-state.json"), "utf8"));
function snapshot(dir) {   // 원본 폴더: 경로 · 크기 · 수정 시각 · 내용
  const out = [];
  const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else { const st = statSync(p); out.push(`${relative(dir, p)}|${st.size}|${st.mtimeMs}|${sha(readFileSync(p))}`); } } };
  walk(dir);
  return out.sort().join("\n");
}

let wr = null;
async function start() {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", "LYRA_READONLY:0"];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token" } })).ok) return; } catch {}
    await Bun.sleep(500);
  }
  throw new Error("wrangler dev가 뜨지 않았습니다");
}
async function stop() {
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  Bun.spawnSync(["pkill", "-f", `persist-to ${persist}`]);
}

// LibreOffice로 합성 PDF → 진짜 .pptx/.ppt (PDF 가져오기 필터 — 쪽마다 한 장, 글자는 글상자로)
const SOFFICE = ["/opt/homebrew/bin/soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice", "/usr/bin/soffice"].find(existsSync);
async function office(texts, ext, out) {
  const tmp = join(work, "make", ext);
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "src.pdf"), makePdf(texts));
  const p = Bun.spawn([SOFFICE, `-env:UserInstallation=file://${join(work, "make", "profile")}`, "--headless", "--infilter=impress_pdf_import",
    "--convert-to", ext, "--outdir", tmp, join(tmp, "src.pdf")], { stdout: "ignore", stderr: "ignore" });
  await p.exited;
  copyFileSync(join(tmp, `src.${ext}`), out);
}

try {
  if (!SOFFICE) throw new Error("LibreOffice(soffice)가 없습니다 — 이 시험은 진짜 .pptx/.ppt 변환을 본다");
  // ── 합성 라이브러리 + 설치판 DB ──
  for (const d of ["찬송가", "찬양", "기타"]) mkdirSync(join(lib, d), { recursive: true });
  const P = {
    plain: join(lib, "기타", "plain notes.pdf"),
    copy: join(lib, "기타", "copy of plain.pdf"),
    hymn: join(lib, "찬송가", "509장 합성 찬송.pdf"),
    pptx: join(lib, "찬양", "합성 새벽 노래 (WIDE).pptx"),
    ppt: join(lib, "찬양", "합성 저녁 노래.ppt"),
  };
  writeFileSync(P.plain, makePdf(["Synthetic picnic notice page", "Second page with a schedule"]));   // 한 줄이 쪽 밖으로 나가면 pdftotext가 자른다
  copyFileSync(P.plain, P.copy);
  writeFileSync(P.hymn, makePdf(["509", "509 b"]));    // 글자가 거의 없는 PDF(가사가 그림인 찬송가처럼) → 찬송가 본문으로
  await office(["Synthetic dawn lyrics line one", "Synthetic dawn lyrics line two", "Synthetic dawn lyrics line three"], "pptx", P.pptx);
  await office(["e1", "e2"], "ppt", P.ppt);           // .ppt는 글자를 꺼내지 않는다 → 찬양 가사 데이터(OCR)로
  writeFileSync(join(lib, ".hidden.pdf"), makePdf(["hidden"]));
  writeFileSync(join(lib, "찬양", "~$합성 새벽 노래 (WIDE).pptx"), "lock");
  writeFileSync(join(lib, "readme.txt"), "not a slide");
  mkdirSync(dirname(dbPath), { recursive: true });
  makeInstalledDb(dbPath, {
    libraryDir: lib,
    songs: [{ title: "합성 저녁 노래", source: P.ppt, pages: ["고요한 저녁 합성 가사 첫 장", "저물녘 노을 합성 가사 둘째 장"] }],
    hymns: [{ number: 509, title: "합성 찬송 제목", verses: ["은혜로운 합성 찬송 본문 첫 절", "합성 찬송 본문 둘째 절"] }],
  });
  const libBefore = snapshot(lib), dbBefore = sha(readFileSync(dbPath));
  const cfg = { ed: config("editor", as(ED)), rv: config("reviewer", as(RV)), bot: config("bot", as(BOT)) };

  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "members-state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");
  const count = async () => (await api(RV, "search_library", { limit: 50 })).body.items?.length ?? -1;

  // ── 미리 보기 ──
  const dry = await migrate(["--dry-run", "--sample", "2", "--json"]);
  const est = JSON.parse(dry.out.trim().split("\n").filter((l) => l.startsWith("{")).pop() || "{}");
  check("미리 보기: 파일 5개(숨김·잠금·txt 빼고) · 같은 내용 1개 → 항목 4개", dry.code === 0 && est.files === 5 && est.duplicates === 1 && est.items === 4, `code ${dry.code} · ${est.files}/${est.items}`);
  check("미리 보기: 검색 글자 계획 = PPT·PDF 안 글자 2 · 찬양 가사 1 · 찬송가 본문 1(그 PDF는 글자가 거의 없다)",
    est.text?.ppt + est.text?.pdf === 2 && est.text?.lyrics === 1 && est.text?.hymn === 1, JSON.stringify(est.text));
  check("미리 보기: 표본 2개를 실제로 변환해 크기를 쟀다 · 보고에 파일 이름이 없다",
    est.sample?.converted === 2 && !/합성|plain|509장/.test(dry.out.split("\n").filter((l) => !l.startsWith("{") && !l.includes("dry-run.json")).join("\n")), JSON.stringify(est.sample));
  check("미리 보기는 클라우드에 아무것도 쓰지 않는다", (await count()) === 0);
  check("미리 보기 뒤 작업 그림이 남지 않는다", !existsSync(join(state, "work")) || readdirSync(join(state, "work")).length === 0);

  // ── 역할 ──
  for (const [c, label] of [[cfg.rv, "검토자"], [cfg.bot, "주보 봇(자동화)"]]) {
    const r = await migrate(["--config", c]);
    check(`${label} 설정은 시작하지 않는다(종료코드 5)`, r.code === 5 && /편집자·관리자/.test(r.out), `code ${r.code}`);
  }
  check("거절된 실행도 아무것도 쓰지 않는다", (await count()) === 0);

  // ── 하루 예산에서 멈춤 → 이어 하기 ──
  // 순서(이름순): 기타/copy of plain(2장 · 11행) → 찬송가/509장(2장 · 11행) → 찬양/…pptx(3장 · 13행) → 찬양/….ppt
  const r1 = await migrate(["--config", cfg.ed, "--max-rows", "25"]);
  const s1 = readState();
  const done1 = Object.values(s1.files).filter((f) => f.status === "done");
  const today = Object.keys(s1.days)[0];
  check("예산 25행: 두 항목 뒤 멈추고 '내일 다시' (종료코드 0)", r1.code === 0 && done1.length === 2 && /오늘 예산/.test(r1.out), `code ${r1.code} · done ${done1.length}`);
  check("서버가 알려 준 행 쓰기 = 추정(rowsFor) — 항목마다", done1.every((f) => f.rows === rowsFor(f.pages)), done1.map((f) => `${f.pages}장 ${f.rows}행/추정 ${rowsFor(f.pages)}`).join(" · "));
  check("오늘 쓴 행 기록 ≤ 예산", s1.days[today] <= 25 && s1.days[today] === done1.reduce((n, f) => n + f.rows, 0), `${s1.days[today]}`);
  const r2 = await migrate(["--config", cfg.ed, "--max-rows", "1000"]);
  const s2 = readState();
  const done2 = Object.values(s2.files).filter((f) => f.status === "done");
  check("다음 실행이 남은 두 항목만 옮긴다", r2.code === 0 && done2.length === 4 && /4개 중 2개를 옮깁니다/.test(r2.out) && /새 항목 2/.test(r2.out), r2.out.split("\n").find((l) => l.startsWith("끝")));
  // LibreOffice가 합성 .ppt의 두 장을 똑같은 그림으로 그린다 → 서버는 그림을 한 번만 둔다(media 행 하나) → 추정은 상한이다(빈 장이 많은 실제 PPT도 그렇다)
  const pptRec = done2.find((f) => f.rel.endsWith(".ppt"));
  check("모든 항목: 서버 행 쓰기 = 추정(같은 그림이 겹친 .ppt만 그보다 적다 — 추정은 상한)",
    done2.filter((f) => f !== pptRec).every((f) => f.rows === rowsFor(f.pages)) && pptRec?.rows === rowsFor(1) && pptRec.rows <= rowsFor(pptRec.pages),
    done2.map((f) => `${f.pages}장:${f.rows}행`).join(" "));
  const r3 = await migrate(["--config", cfg.ed]);
  check("세 번째 실행은 할 일이 없다", r3.code === 0 && /4개 중 0개를 옮깁니다/.test(r3.out) && /이번 행 쓰기 0/.test(r3.out));
  rmSync(join(state, "library-migrate-state.json"));
  const r4 = await migrate(["--config", cfg.ed]);
  check("상태 파일을 잃어도 원본 sha256으로 '이미 있음' — 변환·행 쓰기 없이", r4.code === 0 && /이미 있음 4/.test(r4.out) && /이번 행 쓰기 0/.test(r4.out) && /새 항목 0/.test(r4.out),
    r4.out.split("\n").find((l) => l.startsWith("끝")));
  check("서버의 항목 = 4개(같은 내용 파일은 하나)", (await count()) === 4);

  // ── 옮긴 항목 ──
  const all = (await api(RV, "search_library", { limit: 50 })).body.items;
  const by = (t) => all.find((i) => i.title.includes(t));
  const items = { plain: by("copy of plain"), hymn: by("509"), pptx: by("새벽"), ppt: by("저녁") };
  check("제목 = 파일 이름 정리(확장자 · (WIDE) 뗌)", items.pptx?.title === "합성 새벽 노래" && items.ppt?.title === "합성 저녁 노래", all.map((i) => i.title).join(" | "));
  check("분류: 찬송가 · 찬양 · 기타", items.hymn?.category === "찬송가" && items.pptx?.category === "찬양" && items.ppt?.category === "찬양" && items.plain?.category === "기타");
  check("장 수: pdf 2 · 찬송 2 · pptx 3 · ppt 2", [items.plain, items.hymn, items.pptx, items.ppt].map((i) => i?.page_count).join() === "2,2,3,2");
  check("검색 글자 출처: pdf · hymn · ppt · lyrics", [items.plain, items.hymn, items.pptx, items.ppt].map((i) => i?.text_source).join() === "pdf,hymn,ppt,lyrics");
  const find = async (q) => (await api(RV, "search_library", { query: q })).body.items?.map((i) => i.id) ?? [];
  check("찾기: 찬양 가사(OCR 데이터) '고요한 저녁'", JSON.stringify(await find("고요한 저녁")) === JSON.stringify([items.ppt.id]));
  check("찾기: 찬송가 본문 '은혜로운'", JSON.stringify(await find("은혜로운")) === JSON.stringify([items.hymn.id]));
  check("찾기: PPT 안 글자 'dawn lyrics'", JSON.stringify(await find("dawn lyrics")) === JSON.stringify([items.pptx.id]));
  check("찾기: PDF 글자 'picnic'", JSON.stringify(await find("picnic")) === JSON.stringify([items.plain.id]));
  const full = (await api(RV, "get_library_item", { item_id: items.pptx.id })).body.item;
  check("장 그림 = 1920px WebP(편집기 올리기와 같은 크기) · 원본 이름 · 원본 sha256", full.pages.every((p) => p.width === 1920 && p.height === 1080 && /\.webp$/.test(p.key)) &&
    full.source_name === "합성 새벽 노래 (WIDE).pptx" && full.source_sha256 === sha(readFileSync(P.pptx)), JSON.stringify(full.pages.map((p) => [p.width, p.height, p.bytes])));
  const img = await fetch(`${BASE}${full.pages[0].url}`, { headers: as(RV) });
  const head = new Uint8Array(await img.arrayBuffer()).subarray(0, 12);
  check("장 그림이 열린다(RIFF…WEBP)", img.status === 200 && new TextDecoder().decode(head.subarray(0, 4)) === "RIFF" && new TextDecoder().decode(head.subarray(8, 12)) === "WEBP");
  const cover = await fetch(`${BASE}${items.pptx.cover_url}`, { headers: as(RV) });
  check("표지(480)가 열린다", cover.status === 200);

  // ── 예배에 넣기 ──
  const svc = (await api(ED, "create_service", { title: "합성 옮기기 시험", date: "2026-12-13", worship_part: "1부" })).body;
  const ins = await api(ED, "add_library_slides", { service_id: svc.service_id, item_id: items.ppt.id });
  const got = (await api(ED, "get_service", { service_id: svc.service_id })).body;
  const urls = got.slides?.map((s) => s.elements?.find((e) => e.type === "image")?.url);
  check("옮긴 항목을 예배에 넣는다(같은 주소 · 2장)", ins.status === 200 && ins.body.slide_ids?.length === 2 && urls.join() === (await api(RV, "get_library_item", { item_id: items.ppt.id })).body.item.pages.map((p) => p.url).join(), `${ins.status}`);

  // ── 원본은 그대로 ──
  check("원본 폴더 그대로(파일·크기·시각·내용 — LibreOffice 잠금 파일 없음)", snapshot(lib) === libBefore);
  check("설치판 DB 그대로", sha(readFileSync(dbPath)) === dbBefore && !existsSync(dbPath + "-wal"));
  check("작업 그림이 남지 않는다 · 잠금 풀림", (!existsSync(join(state, "work")) || readdirSync(join(state, "work")).length === 0) && !existsSync(join(state, "library-migrate.lock")));
} catch (e) {
  console.error(e);
  check("예외 없이 끝까지", false, e.message);
} finally {
  await stop();
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과 · 임시 폴더: ${work}`);
if (!bad.length) rmSync(work, { recursive: true, force: true });
process.exit(bad.length ? 1 : 0);
