#!/usr/bin/env bun
// 맥의 옛 PPT 라이브러리 → 클라우드 PPT 라이브러리(오너의 맥에서 돌린다).
//
//   bun run cloud/migrate/library-migrate.js --dry-run --db <설치판 worship.db> --state <작업 폴더> [--sample 8]
//   bun run cloud/migrate/library-migrate.js           --db <설치판 worship.db> --state <작업 폴더> [--config <클라우드 설정>]
//                                                      [--max-rows 60000] [--limit N] [--jobs 2]
//
// 무엇을 하나:
//   ① 설치판 DB를 **사본으로** 읽는다(원본·라이브러리 폴더는 읽기만). library_dir(설정) · 찬양 가사(songs — OCR) · 찬송가 본문(hymns).
//   ② 폴더를 훑어 .pptx/.ppt/.odp/.pdf를 찾고 sha256을 구한다. 내용이 같은 파일은 한 항목(서버도 source_sha256 유일).
//   ③ 파일마다(설치판 변환기): LibreOffice(PDF로 — 원본을 작업 폴더에 복사해서 변환한다: 원본 옆에 잠금 파일이 생기지 않게)
//      → pdftoppm(너비 1920 PNG) → cwebp(품질 85 WebP) + 표지(480). 편집기 올리기(cloud-library.js)와 같은 크기·품질.
//   ④ 검색 글자: PPT 안 글자(20자 이상이면) → 찬양 가사 데이터(같은 원본 파일로 OCR한 것) → 찬송가 본문(파일 이름의 "NNN장") →
//      변환한 PDF의 글자(pdftotext) 순으로 있는 것을 쓴다(옛 라이브러리는 가사가 그림인 PPT가 대부분이다).
//   ⑤ 클라우드 /api/tools(편집기와 같은 길 — 편집자 이상): prepare_library_upload(source_sha256 → 이미 있으면 건너뜀)
//      → 25장씩 주소 → PUT(4개씩) → create_library_item(R2 확인 + 핀, 한 트랜잭션).
//
// 이어 하기: 작업 폴더의 library-migrate-state.json(파일마다 결과 · 날마다 쓴 행 수 · sha 캐시). 죽었다 다시 돌려도 된다 —
//   끝난 항목은 건너뛰고, 반쯤 올린 항목은 이미 있는 그림(already)을 건너뛰고, 같은 원본 항목은 서버가 already로 돌려준다.
// 하루 예산: 무료 플랜 DO 행 쓰기 하루 100,000(UTC). 이 도구가 그날 쓴 행(응답 머리 x-lyra-rows-written) + 다음 항목 추정이
//   --max-rows(기본 60,000 — 평소 쓰기 몫을 남긴다)를 넘으면 멈추고 "내일 다시"라고 말한다.
// 인증: 클라우드 설정 파일(core/lib/cloud-config.js — headers 또는 headersHelper, 값은 찍지 않는다). 주보 봇(automation)은
//   라이브러리에 더할 수 없다 → whoami가 editor·admin이 아니면 시작하지 않는다(cloud/README.md "맥 라이브러리 옮기기").
// 작업 폴더는 저장소 밖이어야 한다(실제 파일 이름·변환 그림이 잠깐 들어간다 — 저작권 자료). 변환 그림은 항목마다 지운다.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";
import { cleanTitle } from "../../core/db/seed/import-songs.js";

export const PAGE_WIDTH = 1920;
export const PAGE_QUALITY = 85;
export const COVER_WIDTH = 480;
export const MAX_PAGES = 300;              // 서버 LIMITS.pages
export const DEFAULT_MAX_ROWS = 60_000;    // 하루(UTC) 이 도구가 쓸 DO 행 상한
export const DEFAULT_PAGE_BYTES = 150_000; // 표본이 없을 때 장당 WebP 가정
export const EXTS = new Set([".pptx", ".ppt", ".odp", ".pdf"]);
const OFFICE = new Set([".pptx", ".ppt", ".odp"]);
const BATCH = 25;
const MIN_TEXT = 20;
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// 행 쓰기 추정(로컬·스테이징 실측): 항목 한 행 + 검색 색인 ≈ 5, 그림마다 media 행(+색인) 2. 30장 + 표지 = 67(실측 67).
export const rowsFor = (pages, cover = true) => 2 * (pages + (cover ? 1 : 0)) + 5;
const nfc = (s) => String(s ?? "").normalize("NFC");
const todayUtc = (d = new Date()) => d.toISOString().slice(0, 10);
const fmtInt = (n) => Math.round(n).toLocaleString("en-US");
const fmtBytes = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}MB` : `${Math.round(n / 1e3)}KB`;

// ── 인자 ───────────────────────────────────────────────────────────────────────
export function parseArgs(argv) {
  const o = { dryRun: false, db: null, dir: null, state: null, config: null, maxRows: DEFAULT_MAX_ROWS, limit: Infinity, jobs: 2, sample: 8, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === "--dry-run") o.dryRun = true;
    else if (a === "--db") o.db = v();
    else if (a === "--dir") o.dir = v();
    else if (a === "--state") o.state = v();
    else if (a === "--config") o.config = v();
    else if (a === "--max-rows") o.maxRows = Number(v());
    else if (a === "--limit") o.limit = Number(v());
    else if (a === "--jobs") o.jobs = Math.max(1, Math.min(6, Number(v()) || 1));
    else if (a === "--sample") o.sample = Math.max(0, Number(v()) || 0);
    else if (a === "--json") o.json = true;
    else throw new Error(`모르는 인자: ${a}`);
  }
  if (!o.db) throw new Error("--db <설치판 worship.db>가 필요합니다(읽기만 — 사본을 연다)");
  if (!o.state) throw new Error("--state <작업 폴더>가 필요합니다(저장소 밖)");
  const abs = resolve(o.state);
  if (abs === REPO || abs.startsWith(REPO + sep)) throw new Error(`작업 폴더는 저장소 밖이어야 합니다(실제 파일 이름·그림이 들어간다): ${abs}`);
  o.state = abs;
  if (!(o.maxRows > 0)) throw new Error("--max-rows는 양수여야 합니다");
  return o;
}

// ── ① 설치판 DB(사본) ─────────────────────────────────────────────────────────
// 원본은 열지 않는다 — WAL 파일까지 작업 폴더로 복사해 그 사본을 읽기 전용으로 연다(설치판이 켜져 있어도 원본을 건드리지 않는다).
export function readInstalledDb(dbPath, workDir) {
  if (!existsSync(dbPath)) throw new Error(`설치판 DB가 없습니다: ${dbPath}`);
  const dir = join(workDir, "source-db");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const copy = join(dir, "worship.db");
  copyFileSync(dbPath, copy);
  for (const s of ["-wal", "-shm"]) if (existsSync(dbPath + s)) copyFileSync(dbPath + s, copy + s);
  const db = new Database(copy);   // 사본 — WAL을 합치려면 쓰기 열기가 필요하다(원본은 그대로)
  try {
    const has = (t) => !!db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const libraryDir = has("settings") ? db.query("SELECT value FROM settings WHERE key = 'library_dir'").get()?.value ?? null : null;
    const songs = new Map();       // NFC 전체 경로 · NFC 파일 이름 → {title, pages, text}
    if (has("songs") && has("song_pages")) {
      const pages = db.query("SELECT song_id, text FROM song_pages ORDER BY song_id, page_no").all();
      const bySong = new Map();
      for (const p of pages) { if (!bySong.has(p.song_id)) bySong.set(p.song_id, []); bySong.get(p.song_id).push(p.text); }
      for (const s of db.query("SELECT id, title, source, pages FROM songs WHERE source IS NOT NULL").all()) {
        const v = { title: nfc(s.title), pages: s.pages, text: nfc((bySong.get(s.id) || []).join("\n")) };
        songs.set("path:" + nfc(s.source), v);
        const name = "name:" + nfc(basename(s.source));
        if (!songs.has(name)) songs.set(name, v); else songs.set(name, null);   // 이름이 겹치면 이름으로는 맞추지 않는다
      }
    }
    const hymns = new Map();       // 번호 → {title, text}
    if (has("hymns") && has("hymn_verses")) {
      const verses = db.query("SELECT hymn_number, text FROM hymn_verses ORDER BY hymn_number, verse_no").all();
      const byNo = new Map();
      for (const v of verses) { if (!byNo.has(v.hymn_number)) byNo.set(v.hymn_number, []); byNo.get(v.hymn_number).push(v.text); }
      for (const h of db.query("SELECT number, title FROM hymns").all()) hymns.set(h.number, { title: nfc(h.title), text: nfc((byNo.get(h.number) || []).join("\n")) });
    }
    return { libraryDir, songs, hymns };
  } finally { db.close(); }
}

// ── ② 폴더 훑기 · 계획 ────────────────────────────────────────────────────────
export function scanFolder(dir) {
  if (!dir || !existsSync(dir)) throw new Error(`라이브러리 폴더가 없습니다: ${dir ?? "(설정 library_dir 없음 — --dir로 주세요)"}`);
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name.startsWith("~$")) continue;   // 숨김 · Office 잠금 파일
      const p = join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile()) continue;
      const ext = extname(e.name).toLowerCase();
      if (!EXTS.has(ext)) continue;
      const st = statSync(p);
      out.push({ path: p, rel: nfc(relative(dir, p)), name: nfc(e.name), ext, size: st.size, mtime: Math.round(st.mtimeMs) });
    }
  };
  walk(dir);
  return out.sort((a, b) => a.rel.localeCompare(b.rel, "ko"));
}

export const titleOf = (name) => cleanTitle(nfc(name).replace(/\.[^.]+$/, "")).slice(0, 200);
export function categoryOf(rel) {
  const s = nfc(rel).toLowerCase();
  if (s.includes("찬송")) return "찬송가";
  if (s.includes("찬양") || s.includes("ccm") || s.includes("복음성가")) return "찬양";
  return "기타";
}
// 찬송가 번호: 경로에 "찬송"이 있을 때만 — 파일 이름의 "509장" 또는 맨 앞 숫자(1~645).
export function hymnNumberOf(rel) {
  const s = nfc(rel);
  if (!s.includes("찬송")) return null;
  const name = basename(s);
  const m = name.match(/(\d{1,3})\s*장/) || name.match(/^\s*(\d{1,3})(?!\d)/);
  const n = m ? Number(m[1]) : null;
  return n >= 1 && n <= 645 ? n : null;
}

async function sha256File(path) {
  const h = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(path).stream().getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; h.update(value); }
  return h.digest("hex");
}

// 파일 → 계획(제목 · 분류 · 장 수(알면) · 검색 글자 후보). extractText = core/lib/ppt-extract.js(.pptx/.odp는 순수 JS, .pdf는 poppler).
export async function planFiles(files, src, { shaCache = {}, extractText } = {}) {
  const items = [], bySha = new Map();
  for (const f of files) {
    const c = shaCache[f.path];
    const sha = c && c.size === f.size && c.mtime === f.mtime ? c.sha : await sha256File(f.path);
    shaCache[f.path] = { size: f.size, mtime: f.mtime, sha };
    const it = { ...f, sha, title: titleOf(f.name), category: categoryOf(f.rel), pages: null, pagesKnown: false, texts: [] };
    if (bySha.has(sha)) { it.dupOf = bySha.get(sha).rel; items.push(it); continue; }
    bySha.set(sha, it);
    let ex = { text: "", pages: null };
    if (f.ext !== ".ppt" && extractText) { try { ex = extractText(f.path); } catch {} }
    if (ex.pages) { it.pages = ex.pages; it.pagesKnown = true; }
    const own = nfc(ex.text).replace(/\s+/g, " ").trim();
    if (own.length >= MIN_TEXT) it.texts.push({ source: f.ext === ".pdf" ? "pdf" : "ppt", text: own });
    const song = src.songs.get("path:" + nfc(f.path)) ?? src.songs.get("name:" + f.name) ?? null;
    if (song?.text) {
      it.texts.push({ source: "lyrics", text: song.text });
      if (!it.pagesKnown) it.songPages = song.pages;   // .ppt 장 수 추정(가사 장 수 — 표지·빈 장은 빠져 있다)
    }
    const hn = hymnNumberOf(f.rel);
    const hymn = hn ? src.hymns.get(hn) : null;
    if (hymn?.text) { it.hymn = hn; it.texts.push({ source: "hymn", text: `${hn}장 ${hymn.title}\n${hymn.text}` }); }
    items.push(it);
  }
  return items;
}
export function textOf(it, pdfText = "") {
  const texts = [...it.texts];
  const t = nfc(pdfText).replace(/\s+/g, " ").trim();
  if (!texts.length && t.length >= MIN_TEXT) texts.push({ source: "pdf", text: t });
  return { text: texts.map((x) => x.text).join("\n\n").slice(0, 20_000), text_source: texts[0]?.source ?? "none" };
}

// ── ③ 변환(설치판 도구) ───────────────────────────────────────────────────────
async function run(cmd, { env, timeout = 180_000, stdout = false } = {}) {
  const p = Bun.spawn(cmd, { stdout: stdout ? "pipe" : "ignore", stderr: "pipe", env: { ...process.env, ...(env || {}) } });
  const timer = setTimeout(() => p.kill(9), timeout);
  const [out, err, code] = await Promise.all([stdout ? new Response(p.stdout).text() : "", new Response(p.stderr).text(), p.exited]);
  clearTimeout(timer);
  return { code, out, err };
}
const pngSize = (path) => { const b = readFileSync(path).subarray(16, 24); return { width: b.readUInt32BE(0), height: b.readUInt32BE(4) }; };

export async function loadTools(dataDir) {
  // 설치판 모듈은 DATA_DIR을 import 때 정한다 → 작업 폴더로 돌려(LibreOffice 글꼴 설정 파일 등) 설치판 data/를 건드리지 않는다.
  process.env.LYRA_DATA = dataDir;
  const { findSoffice, koreanFontconfig } = await import("../../core/lib/pdf-import.js");
  const { findPoppler } = await import("../../core/lib/poppler.js");
  const { findCwebp } = await import("../../core/lib/webp.js");
  const { extractText } = await import("../../core/lib/ppt-extract.js");
  return { soffice: findSoffice(), fontconfig: koreanFontconfig(), pdftoppm: findPoppler("pdftoppm"), pdftotext: findPoppler("pdftotext"), cwebp: findCwebp(), extractText };
}
export function missingTools(t, items) {
  const miss = [];
  if (items.some((i) => OFFICE.has(i.ext)) && !t.soffice) miss.push("LibreOffice(soffice)");
  if (!t.pdftoppm) miss.push("poppler(pdftoppm)");
  if (!t.cwebp) miss.push("cwebp(webp)");
  return miss;
}

// 파일 하나 → { pages:[{path, bytes, sha, width, height}], cover, pdfText, ms }. work = 그 항목만의 빈 폴더(끝나면 호출자가 지운다).
export async function convertFile(it, tools, work, profile) {
  const t0 = performance.now();
  mkdirSync(work, { recursive: true });
  let pdf;
  if (OFFICE.has(it.ext)) {
    const copy = join(work, `src${it.ext}`);
    copyFileSync(it.path, copy);   // 원본 옆에 LibreOffice 잠금 파일(.~lock…#)이 생기지 않게 사본을 변환한다
    mkdirSync(profile, { recursive: true });
    const r = await run([tools.soffice, `-env:UserInstallation=file://${profile}`, "--headless", "--norestore", "--convert-to", "pdf", "--outdir", work, copy],
      { env: tools.fontconfig ? { FONTCONFIG_FILE: tools.fontconfig } : {} });
    pdf = join(work, "src.pdf");
    if (r.code !== 0 || !existsSync(pdf)) throw new Error(`LibreOffice 변환 실패${r.err ? ": " + r.err.trim().slice(0, 160) : ""}`);
  } else {
    pdf = join(work, "src.pdf");
    copyFileSync(it.path, pdf);
  }
  const r2 = await run([tools.pdftoppm, "-png", "-scale-to-x", String(PAGE_WIDTH), "-scale-to-y", "-1", pdf, join(work, "page")]);
  if (r2.code !== 0) throw new Error(`pdftoppm 실패${r2.err ? ": " + r2.err.trim().slice(0, 160) : ""}`);
  const pngs = readdirSync(work).filter((f) => /^page-\d+\.png$/.test(f)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (!pngs.length) throw new Error("쪽이 없습니다");
  if (pngs.length > MAX_PAGES) throw new Error(`${pngs.length}장 — 한 항목은 ${MAX_PAGES}장까지입니다(파일을 나눠 주세요)`);
  const webp = async (src, out, extra = []) => {
    const r = await run([tools.cwebp, "-quiet", "-q", String(PAGE_QUALITY), ...extra, src, "-o", out]);
    if (r.code !== 0 || !existsSync(out)) throw new Error(`cwebp 실패${r.err ? ": " + r.err.trim().slice(0, 160) : ""}`);
    const bytes = readFileSync(out);
    return { path: out, bytes: bytes.length, sha: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
  };
  const pages = [];
  for (let i = 0; i < pngs.length; i++) {
    const png = join(work, pngs[i]);
    const { width, height } = pngSize(png);
    pages.push({ ...(await webp(png, join(work, `p${i + 1}.webp`))), width, height });
  }
  const cover = await webp(join(work, pngs[0]), join(work, "cover.webp"), ["-resize", String(COVER_WIDTH), "0"]);
  let pdfText = "";
  if (tools.pdftotext && !it.texts.length) pdfText = (await run([tools.pdftotext, "-enc", "UTF-8", pdf, "-"], { stdout: true })).out;
  return { pages, cover, pdfText, ms: Math.round(performance.now() - t0) };
}

// ── ⑤ 클라우드 ────────────────────────────────────────────────────────────────
export function makeClient({ origin, headers }, { fetchImpl = fetch } = {}) {
  async function call(name, args = {}) {
    let last;
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
      try {
        res = await fetchImpl(`${origin}/api/tools/${name}`, { method: "POST", redirect: "manual", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(args) });
      } catch (e) { last = Object.assign(new Error(`클라우드에 연결하지 못했습니다: ${e.message}`), { code: "NETWORK" }); await Bun.sleep(1000 * 2 ** attempt); continue; }
      const text = await res.text();
      let body = null; try { body = JSON.parse(text); } catch {}
      const rw = Number(res.headers.get("x-lyra-rows-written") ?? 0) || 0, rr = Number(res.headers.get("x-lyra-rows-read") ?? 0) || 0;
      if (res.ok) return { body, rw, rr };
      if (!body) {   // Access가 막았다(로그인 화면 302 · 401/403 HTML)
        if (res.status >= 500 || res.status === 429) { last = new Error(`HTTP ${res.status}`); await Bun.sleep(1000 * 2 ** attempt); continue; }
        throw Object.assign(new Error(`인증 실패(HTTP ${res.status}) — 설정의 토큰이 만료됐거나 이 주소에 들어갈 수 없습니다`), { code: "AUTH", exit: 3 });
      }
      if (res.status >= 500 && !body.code) { last = new Error(body.error || `HTTP ${res.status}`); await Bun.sleep(1000 * 2 ** attempt); continue; }
      throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { code: body.code || `HTTP_${res.status}`, rw });
    }
    throw last;
  }
  const putHeaders = (u) => (new URL(u).origin === origin ? headers : {});   // relay(같은 주소)면 Access를 지나게, R2 주소면 비밀을 보내지 않는다
  async function put(url, path, contentType) {
    const body = readFileSync(path);   // 작은 그림 — 메모리로(파일 스트림을 body로 주면 wrangler dev에서 멈춘 적이 있다)
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetchImpl(url, { method: "PUT", redirect: "manual", headers: { ...putHeaders(url), "content-type": contentType }, body });
        await res.arrayBuffer();
        if (res.ok) return;
        if (attempt >= 3 || (res.status < 500 && res.status !== 429)) throw new Error(`올리기 실패 HTTP ${res.status}`);
      } catch (e) { if (attempt >= 3) throw e; }
      await Bun.sleep(1000 * 2 ** attempt);
    }
  }
  return { call, put, origin };
}

// 항목 하나 올리기 → { already, item, rows }
export async function uploadItem(client, it, conv, text) {
  let rows = 0;
  const all = [...conv.pages, conv.cover];
  for (let i = 0; i < all.length; i += BATCH) {
    const batch = all.slice(i, i + BATCH);
    const r = await client.call("prepare_library_upload", { pages: batch.map((p) => ({ sha256: p.sha, bytes: p.bytes, ext: "webp" })) });
    rows += r.rw;
    const byKey = new Map(r.body.pages.map((p) => [p.key, p]));
    const todo = batch.map((b) => ({ b, p: byKey.get(`${b.sha}.webp`) })).filter((x) => x.p && !x.p.already);
    let next = 0;
    const worker = async () => { while (next < todo.length) { const { b, p } = todo[next++]; await client.put(p.put_url, b.path, p.content_type || "image/webp"); } };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  const r = await client.call("create_library_item", {
    title: it.title, category: it.category, tags: [], ...text,
    source_name: it.name.slice(0, 255), source_sha256: it.sha,
    pages: conv.pages.map((p) => ({ key: `${p.sha}.webp`, bytes: p.bytes, width: p.width, height: p.height })),
    cover: `${conv.cover.sha}.webp`,
  });
  rows += r.rw;
  return { already: !!r.body.already, item: r.body.item, rows };
}

// ── 상태(이어 하기) ───────────────────────────────────────────────────────────
const STATE_FILE = "library-migrate-state.json";
export function loadState(dir) {
  const p = join(dir, STATE_FILE);
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : { version: 1, files: {}, sha_cache: {}, days: {} };
}
export function saveState(dir, state) {
  const p = join(dir, STATE_FILE);
  writeFileSync(p + ".tmp", JSON.stringify(state, null, 1));
  renameSync(p + ".tmp", p);
}
function lockState(dir) {
  const p = join(dir, "library-migrate.lock");
  if (existsSync(p)) {
    const pid = Number(readFileSync(p, "utf8"));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch {}
    if (alive && pid !== process.pid) throw new Error(`이미 다른 옮기기(pid ${pid})가 이 작업 폴더를 쓰고 있습니다`);
  }
  writeFileSync(p, String(process.pid));
  process.on("exit", () => { try { if (readFileSync(p, "utf8") === String(process.pid)) rmSync(p); } catch {} });
}

// ── 추정 ──────────────────────────────────────────────────────────────────────
export function estimate(items, { pageBytes = DEFAULT_PAGE_BYTES, coverBytes = 12_000, pptRatio = 1, pptAvg = null, avgPages = null, secPerFile = null, jobs = 2, maxRows = DEFAULT_MAX_ROWS } = {}) {
  const uniq = items.filter((i) => !i.dupOf);
  const known = uniq.filter((i) => i.pagesKnown);
  const avg = avgPages ?? (known.length ? known.reduce((s, i) => s + i.pages, 0) / known.length : 8);
  let pagesKnown = 0, pagesEst = 0, rows = 0;
  const bySource = { ppt: 0, pdf: 0, lyrics: 0, hymn: 0, later: 0 };
  for (const i of uniq) {
    const p = i.pagesKnown ? i.pages : Math.max(1, Math.round(i.songPages ? i.songPages * pptRatio : (pptAvg ?? avg)));
    if (i.pagesKnown) pagesKnown += p; else pagesEst += p;
    i.pagesPlanned = Math.min(p, MAX_PAGES);
    rows += rowsFor(i.pagesPlanned);
    const src = i.texts[0]?.source;
    bySource[src ?? "later"]++;
  }
  const pages = pagesKnown + pagesEst;
  const ext = {};
  for (const i of items) { ext[i.ext] ??= { files: 0, bytes: 0 }; ext[i.ext].files++; ext[i.ext].bytes += i.size; }
  return {
    files: items.length, items: uniq.length, duplicates: items.length - uniq.length, bytes: items.reduce((s, i) => s + i.size, 0), ext,
    pages, pagesKnown, pagesEst, avgPages: avg, pptRatio, pptAvg,
    pptWithLyrics: uniq.filter((i) => !i.pagesKnown && i.songPages).length, pptWithout: uniq.filter((i) => !i.pagesKnown && !i.songPages).length,
    r2Bytes: pages * pageBytes + uniq.length * coverBytes, pageBytes, coverBytes, puts: pages + uniq.length,
    rowsWritten: rows, rowsRead: uniq.length * 3 + Math.ceil((pages + uniq.length) / BATCH),
    days: Math.ceil(rows / maxRows), maxRows,
    hours: secPerFile ? (uniq.length * secPerFile) / jobs / 3600 : null, secPerFile, jobs,
    text: bySource,
  };
}

export function report(e, { sampled = 0, libraryDirSet = true } = {}) {
  const pct = (a, b) => `${Math.round((a / b) * 100)}%`;
  const L = [];
  L.push("PPT 라이브러리 옮기기 — 미리 보기(--dry-run: 클라우드에 아무것도 보내지 않았습니다)");
  L.push(`  폴더: ${libraryDirSet ? "설치판 설정(library_dir)" : "--dir"} · 파일 ${fmtInt(e.files)}개 · ${fmtBytes(e.bytes)} (` +
    Object.entries(e.ext).map(([k, v]) => `${k} ${fmtInt(v.files)}`).join(" · ") + ")");
  L.push(`  내용이 같은 파일 ${fmtInt(e.duplicates)}개 → 항목 ${fmtInt(e.items)}개`);
  L.push(`  장 수: 약 ${fmtInt(e.pages)}장 = 확실 ${fmtInt(e.pagesKnown)}(.pptx·.odp·.pdf) + 추정 ${fmtInt(e.pagesEst)}(.ppt ${fmtInt(e.pptWithLyrics)}개는 찬양 가사 장 수 × ${e.pptRatio.toFixed(2)}, ${fmtInt(e.pptWithout)}개는 ${(e.pptAvg ?? e.avgPages).toFixed(1)}장${e.pptAvg ? "(표본 평균)" : "(.pptx 평균)"})`);
  L.push(`  검색 글자: PPT 안 글자 ${fmtInt(e.text.ppt + e.text.pdf)} · 찬양 가사(OCR) ${fmtInt(e.text.lyrics)} · 찬송가 본문 ${fmtInt(e.text.hymn)} · 옮길 때 PDF 글자로(없으면 제목만) ${fmtInt(e.text.later)}`);
  L.push(`  표본 변환 ${sampled}개: 장당 WebP ${fmtBytes(e.pageBytes)}${sampled ? "" : "(가정)"} · 표지 ${fmtBytes(e.coverBytes)}${e.secPerFile ? ` · 파일당 ${e.secPerFile.toFixed(1)}초` : ""}`);
  L.push(`  R2: 약 ${fmtBytes(e.r2Bytes)} (무료 10GB의 ${pct(e.r2Bytes, 10e9)}) · PUT 약 ${fmtInt(e.puts)}번(무료 월 100만)`);
  L.push(`  DO 행 쓰기: 약 ${fmtInt(e.rowsWritten)} (항목당 5 + 그림마다 2) — 하루 ${fmtInt(e.maxRows)}로 나누면 ${e.days}일 (무료 하루 100,000)`);
  L.push(`  DO 행 읽기: 약 ${fmtInt(e.rowsRead)} (무료 하루 5,000,000)`);
  if (e.hours != null) L.push(`  변환·올리기 시간: 약 ${e.hours.toFixed(1)}시간(동시 ${e.jobs}개)`);
  return L.join("\n");
}

// ── 실행 ──────────────────────────────────────────────────────────────────────
async function pool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async (_, w) => { while (next < items.length) { const i = next++; await fn(items[i], w); } }));
}

export async function main(argv = process.argv.slice(2), { log = console.log, fetchImpl = fetch, loadCloud = null } = {}) {
  const o = parseArgs(argv);
  mkdirSync(o.state, { recursive: true });
  const src = readInstalledDb(o.db, o.state);
  const dir = o.dir || src.libraryDir;
  const files = scanFolder(dir);
  const tools = await loadTools(join(o.state, "lyra-data"));
  const state = loadState(o.state);
  const items = await planFiles(files, src, { shaCache: state.sha_cache, extractText: tools.extractText });
  saveState(o.state, state);
  const uniq = items.filter((i) => !i.dupOf);

  if (o.dryRun) {
    // 표본 변환: 종류마다 고루(앞에서부터가 아니라 간격을 두고) — 실제 장당 크기 · .ppt 장 수 비율 · 파일당 시간.
    const miss = missingTools(tools, uniq);
    const sample = [];
    if (o.sample && !miss.length) {
      const groups = [uniq.filter((i) => i.ext === ".ppt" && i.songPages), uniq.filter((i) => i.ext === ".ppt" && !i.songPages), uniq.filter((i) => i.ext !== ".ppt")];
      const per = Math.ceil(o.sample / groups.filter((g) => g.length).length || 1);
      for (const g of groups) for (let k = 0; k < Math.min(per, g.length); k++) sample.push(g[Math.floor((k + 0.5) * g.length / Math.min(per, g.length))]);
    }
    let pageBytes = 0, pageN = 0, coverBytes = 0, ms = 0, ratioSum = 0, ratioN = 0, plainSum = 0, plainN = 0, failed = 0;
    const byExt = {};
    for (const [k, it] of sample.entries()) {
      const work = join(o.state, "work", `sample-${k}`);
      try {
        const c = await convertFile(it, tools, work, join(o.state, "lo-profile-0"));
        pageBytes += c.pages.reduce((s, p) => s + p.bytes, 0); pageN += c.pages.length; coverBytes += c.cover.bytes; ms += c.ms;
        const x = (byExt[it.ext] ??= { n: 0, pages: 0, sec: 0 });
        x.n++; x.pages += c.pages.length; x.sec += c.ms / 1000;
        if (it.ext === ".ppt" && it.songPages) { ratioSum += c.pages.length / it.songPages; ratioN++; }
        else if (it.ext === ".ppt") { plainSum += c.pages.length; plainN++; }
      } catch { failed++; }
      finally { rmSync(work, { recursive: true, force: true }); }
    }
    const ok = sample.length - failed;
    const e = estimate(items, {
      pageBytes: pageN ? pageBytes / pageN : DEFAULT_PAGE_BYTES, coverBytes: ok ? coverBytes / ok : 12_000,
      pptRatio: ratioN ? ratioSum / ratioN : 1, pptAvg: plainN ? plainSum / plainN : null,
      secPerFile: ok ? ms / ok / 1000 + 1 : null, jobs: o.jobs, maxRows: o.maxRows,
    });
    e.sample = { converted: ok, failed, byExt, ppt_with_lyrics: ratioN, ppt_without_lyrics: plainN };
    log(report(e, { sampled: ok, libraryDirSet: !o.dir }));
    if (miss.length) log(`  ⚠️ 변환 도구가 없습니다: ${miss.join(", ")} — 실제로 옮기려면 설치하세요(표본 변환도 건너뜀)`);
    if (failed) log(`  ⚠️ 표본 ${failed}개는 변환에 실패했습니다(실제로 옮길 때 그 파일은 건너뛰고 기록합니다)`);
    const out = join(o.state, "dry-run.json");
    writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), estimate: e, items: items.map((i) => ({ rel: i.rel, ext: i.ext, size: i.size, sha: i.sha, title: i.title, category: i.category, pages: i.pagesKnown ? i.pages : null, planned: i.pagesPlanned ?? null, text: i.texts.map((t) => t.source), dupOf: i.dupOf ?? null })) }, null, 1));
    log(`  파일별 계획(실제 이름 — 저장소에 넣지 마세요): ${out}`);
    if (o.json) log(JSON.stringify(e));
    return { estimate: e };
  }

  // ── 실제로 옮기기 ──
  const miss = missingTools(tools, uniq);
  if (miss.length) throw Object.assign(new Error(`변환 도구가 없습니다: ${miss.join(", ")}`), { exit: 2 });
  const { findCloudConfig, loadCloudConfig, cloudHeaders } = await import("../../core/lib/cloud-config.js");
  const cfg = loadCloud ? loadCloud(o.config) : loadCloudConfig(findCloudConfig({ explicit: o.config }));
  const client = makeClient({ origin: cfg.origin, headers: cloudHeaders(cfg) }, { fetchImpl });
  const who = (await client.call("whoami")).body;
  if (!["editor", "admin"].includes(who?.role)) throw Object.assign(new Error(`라이브러리에 더하려면 편집자·관리자여야 합니다 — 지금 ${who?.role ?? "?"}(${who?.kind ?? "?"}) (cloud/README.md "맥 라이브러리 옮기기")`), { exit: 5 });
  if (who.readonly) throw Object.assign(new Error("클라우드가 읽기 전용입니다"), { exit: 5 });
  lockState(o.state);

  const today = todayUtc();
  state.days[today] ??= 0;
  let reserved = 0, stopped = null;   // reserved = 지금 변환·올리는 중인 항목들이 쓸 것으로 잡아 둔 행
  const counts = { done: 0, already: 0, failed: 0, rows: 0, pages: 0 };
  const todo = uniq.filter((i) => !["done", "already"].includes(state.files[i.sha]?.status)).slice(0, o.limit);
  const avg = estimate(items).avgPages;
  log(`항목 ${fmtInt(uniq.length)}개 중 ${fmtInt(todo.length)}개를 옮깁니다(끝난 것 ${fmtInt(uniq.length - todo.length)}) · 오늘(UTC) 이미 쓴 행 ${fmtInt(state.days[today])} / ${fmtInt(o.maxRows)}`);
  const fits = (n) => state.days[today] + reserved + n <= o.maxRows;
  await pool(todo, o.jobs, async (it, w) => {
    if (stopped) return;
    const rec = (status, extra = {}) => { state.files[it.sha] = { status, rel: it.rel, at: new Date().toISOString(), ...extra }; saveState(o.state, state); };
    const n = () => counts.done + counts.already + counts.failed;
    let held = 0;
    const work = join(o.state, "work", it.sha);
    try {
      const first = await client.call("prepare_library_upload", { source_sha256: it.sha });   // 행 쓰기 0
      if (first.body.existing) { counts.already++; rec("already", { item_id: first.body.existing.id }); return; }
      const guess = rowsFor(Math.min(MAX_PAGES, it.pagesKnown ? it.pages : Math.round(it.songPages || avg)));
      if (!fits(guess)) { stopped ??= "budget"; return; }
      reserved += (held = guess);
      const conv = await convertFile(it, tools, work, join(o.state, `lo-profile-${w}`));
      const need = rowsFor(conv.pages.length);
      reserved -= held; held = 0;
      if (!fits(need)) { stopped ??= "budget"; return; }
      reserved += (held = need);
      const r = await uploadItem(client, it, conv, textOf(it, conv.pdfText));
      state.days[today] += r.rows; counts.rows += r.rows;
      if (r.already) { counts.already++; rec("already", { item_id: r.item.id }); }
      else { counts.done++; counts.pages += r.item.page_count; rec("done", { item_id: r.item.id, pages: r.item.page_count, rows: r.rows }); }
      log(`  ✓ ${n()}/${todo.length} · ${r.item.page_count}장 · 행 ${r.rows}${r.already ? " (이미 있음)" : ""}`);
    } catch (e) {
      if (e.rw) { state.days[today] += e.rw; counts.rows += e.rw; }
      if (["AUTH", "FORBIDDEN", "READONLY"].includes(e.code)) { stopped = e.message; return; }
      counts.failed++;
      rec("failed", { error: String(e.message).slice(0, 300) });
      log(`  ✗ ${n()}/${todo.length} 실패: ${String(e.message).slice(0, 160)}`);
    } finally {
      reserved -= held;
      rmSync(work, { recursive: true, force: true });
    }
  });
  saveState(o.state, state);
  log(`끝: 새 항목 ${fmtInt(counts.done)}(${fmtInt(counts.pages)}장) · 이미 있음 ${fmtInt(counts.already)} · 실패 ${fmtInt(counts.failed)} · 이번 행 쓰기 ${fmtInt(counts.rows)} · 오늘(UTC) ${fmtInt(state.days[today])}`);
  if (stopped === "budget") log(`⏸ 오늘 예산(${fmtInt(o.maxRows)}행)에 닿아 멈췄습니다 — 내일(UTC) 같은 명령으로 이어 하세요`);
  else if (stopped) log(`⏹ 멈춤: ${stopped}`);
  return { counts, stopped, state };
}

if (import.meta.main) {
  main().then((r) => process.exit(r?.stopped && r.stopped !== "budget" ? 3 : 0), (e) => { console.error(`오류: ${e.message}`); process.exit(e.exit || 1); });
}
