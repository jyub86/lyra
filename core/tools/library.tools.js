// PPT 라이브러리 — 지정 폴더(재귀)에서 파일명+내용으로 검색해 가져오기 (design v4.2).
// 폴더를 한 번 색인(library_index 캐시, mtime 증분)하고 부분 문자열로 검색.
// 결과 가져오기는 기존 import_pdf(service_id, path) 재사용.
import { register } from "./registry.js";
import { readdirSync, statSync, existsSync } from "node:fs";
import { join, relative, basename, extname } from "node:path";
import { extractText, SUPPORTED_EXT } from "../lib/ppt-extract.js";
import { prerenderPath, RENDER_WIDTH } from "../lib/pdf-import.js";
import { isCached } from "../lib/render-cache.js";
import { nowIso } from "./_helpers.js";

const RENDERABLE = new Set([".pptx", ".ppt", ".odp", ".pdf"]); // 미리 변환 대상(이미지 제외)

function getSetting(db, key) {
  return db.query("SELECT value FROM settings WHERE key = ?").get(key)?.value ?? null;
}
function setSetting(db, key, value) {
  db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}

// Recursively collect supported files under `dir` (skips dotfiles/dirs).
function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (SUPPORTED_EXT.has(extname(e.name).toLowerCase())) out.push(full);
  }
  return out;
}

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "get_library_dir",
  title: "PPT 라이브러리 폴더 보기",
  access: "local",
  read: true,
  description: "지정된 PPT 라이브러리 폴더 경로와 색인된 파일 수를 반환한다.",
  input_schema: { type: "object", properties: {} },
  handler: (_a, { db }) => ({
    library_dir: getSetting(db, "library_dir"),
    indexed: db.query("SELECT COUNT(*) n FROM library_index").get().n,
  }),
});

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "set_library_dir",
  title: "PPT 라이브러리 폴더 지정",
  access: "local",
  description: "PPT 라이브러리 폴더(서버 절대경로)를 설정한다. 이후 index_library로 색인한다.",
  input_schema: {
    type: "object",
    properties: { path: { type: "string", description: "폴더 절대경로" } },
    required: ["path"],
  },
  handler: ({ path }, { db }) => {
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`폴더가 없습니다: ${path}`);
    setSetting(db, "library_dir", path);
    return { ok: true, library_dir: path };
  },
});

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "index_library",
  title: "PPT 라이브러리 색인",
  access: "local",
  description: "라이브러리 폴더를 재귀 탐색해 PPT/PDF를 색인한다(파일명+내용). 변경된 파일만 다시 추출한다.",
  input_schema: {
    type: "object",
    properties: { refresh: { type: "boolean", default: false, description: "true면 강제 재색인" } },
  },
  handler: ({ refresh }, { db }) => {
    const dir = getSetting(db, "library_dir");
    if (!dir) throw new Error("라이브러리 폴더가 설정되지 않았습니다 (set_library_dir).");
    if (!existsSync(dir)) throw new Error(`라이브러리 폴더가 없습니다: ${dir}`);

    // Always walk; extract new/changed files (or all, if refresh forces re-extract).
    const files = walk(dir);
    const seen = new Set(files);
    const prior = new Map(db.query("SELECT path, mtime FROM library_index").all().map((r) => [r.path, r.mtime]));
    const up = db.query(
      `INSERT INTO library_index (path,name,relpath,ext,size,mtime,pages,text,indexed_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(path) DO UPDATE SET name=excluded.name,relpath=excluded.relpath,ext=excluded.ext,
         size=excluded.size,mtime=excluded.mtime,pages=excluded.pages,text=excluded.text,indexed_at=excluded.indexed_at`
    );
    let added = 0, updated = 0, skipped = 0;
    const ts = nowIso();
    for (const f of files) {
      const st = statSync(f);
      const mtime = Math.floor(st.mtimeMs);
      const had = prior.has(f);
      if (!refresh && had && prior.get(f) === mtime) { skipped++; continue; }
      const { text, pages } = extractText(f);
      // macOS 파일명은 NFD(분해형)이라 NFC로 정규화해 저장(검색어와 형태 일치).
      // path는 파일 접근용이라 원형 유지.
      up.run(f, basename(f).normalize("NFC"), relative(dir, f).normalize("NFC"),
        extname(f).toLowerCase(), st.size, mtime, pages, (text || "").normalize("NFC"), ts);
      had ? updated++ : added++;
    }
    // remove entries for files that disappeared
    let removed = 0;
    for (const p of prior.keys()) if (!seen.has(p)) { db.query("DELETE FROM library_index WHERE path = ?").run(p); removed++; }
    return { files: files.length, added, updated, removed, skipped };
  },
});

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "search_library",
  title: "PPT 라이브러리 검색",
  access: "local",
  read: true,
  description: "색인된 라이브러리에서 파일명·내용을 부분 문자열로 검색한다. 결과에 매치 스니펫 포함.",
  input_schema: {
    type: "object",
    properties: { query: { type: "string" }, limit: { type: "integer", default: 40 } },
    required: ["query"],
  },
  handler: ({ query, limit }, { db }) => {
    // 띄어쓰기로 나눈 각 단어를 모두 포함(AND). 각 단어는 파일명 또는 내용 어디든.
    // NFC 정규화(저장된 이름/내용과 형태 일치 — 한글 파일명 NFD 문제 해결).
    const terms = String(query || "").normalize("NFC").trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return { results: [] };
    const esc = (t) => `%${t.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
    const clause = terms.map(() => "(name LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\')").join(" AND ");
    const args = terms.flatMap((t) => [esc(t), esc(t)]);
    const rows = db.query(
      `SELECT path,name,relpath,ext,pages,text FROM library_index WHERE ${clause} ORDER BY name LIMIT ?`
    ).all(...args, limit);

    const lterms = terms.map((t) => t.toLowerCase());
    const results = rows.map((r) => {
      const lname = r.name.toLowerCase(), ltext = (r.text || "").toLowerCase();
      const inName = lterms.every((t) => lname.includes(t));
      let snippet = "";
      if (!inName && r.text) {
        // 내용에서 처음 걸린 단어 주변을 스니펫으로
        let best = -1, blen = 0;
        for (const t of lterms) { const i = ltext.indexOf(t); if (i >= 0 && (best < 0 || i < best)) { best = i; blen = t.length; } }
        if (best >= 0) { const s = Math.max(0, best - 30); snippet = (s > 0 ? "…" : "") + r.text.slice(s, best + blen + 40).trim() + "…"; }
      }
      // cached=true면 미리 변환돼 있어 가져오기가 즉시(변환 없음).
      const cached = RENDERABLE.has(r.ext) ? isCached(r.path, RENDER_WIDTH) : true;
      return { path: r.path, name: r.name, relpath: r.relpath, ext: r.ext, pages: r.pages, matched_in: inName ? "name" : "content", snippet, cached };
    });
    return { results };
  },
});

// 색인된 파일 중 dir(폴더) 아래에 있는 것만. dir 없으면 전체. path 접두 매칭.
function filesUnder(db, dir) {
  const rows = db.query("SELECT path, relpath, name, ext, pages FROM library_index ORDER BY relpath").all();
  const d = dir ? String(dir).replace(/[/\\]+$/, "") : null;
  return rows.filter((r) => !d || r.path === d || r.path.startsWith(d + "/"));
}

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "list_library_files",
  title: "PPT 라이브러리 파일 목록",
  access: "local",
  read: true,
  description: "색인된 라이브러리에서 (선택한 폴더 dir 아래의) 변환 대상 PPT/PDF 목록과 캐시 여부를 반환한다. 미리 변환할 폴더 확인용.",
  input_schema: {
    type: "object",
    properties: { dir: { type: "string", description: "폴더 경로(라이브러리 하위 절대경로). 생략 시 전체." } },
  },
  handler: ({ dir }, { db }) => {
    const files = filesUnder(db, dir)
      .filter((r) => RENDERABLE.has(r.ext))
      .map((r) => ({ path: r.path, relpath: r.relpath, name: r.name, ext: r.ext, pages: r.pages, cached: isCached(r.path, RENDER_WIDTH) }));
    return { files, total: files.length, cached: files.filter((f) => f.cached).length };
  },
});

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "prerender_library",
  title: "PPT 라이브러리 미리 굽기",
  access: "local",
  description: "라이브러리 PPT/PDF를 미리 이미지로 변환해 캐시한다 → 이후 가져오기가 즉시. dir(폴더) 지정 시 그 폴더 아래 전체, paths(파일 경로 배열) 지정 시 그 파일만, 둘 다 없으면 색인된 전체(오래 걸릴 수 있음). 이미 캐시된 신선한 파일은 건너뛴다.",
  input_schema: {
    type: "object",
    properties: {
      dir: { type: "string", description: "미리 변환할 폴더 경로(라이브러리 하위). 그 아래 PPT/PDF 전체 대상." },
      paths: { type: "array", items: { type: "string" }, description: "미리 변환할 파일 경로 배열" },
      force: { type: "boolean", default: false, description: "true면 이미 캐시돼 있어도 다시 변환" },
    },
  },
  handler: async ({ dir, paths, force }, { db }) => {
    let targets = paths?.length
      ? paths
      : filesUnder(db, dir).filter((r) => RENDERABLE.has(r.ext)).map((r) => r.path);
    targets = targets.filter((p) => RENDERABLE.has(extname(p).toLowerCase()) && existsSync(p));
    let rendered = 0, skipped = 0, pages = 0;
    const failed = [];
    for (const p of targets) {
      try {
        const r = await prerenderPath(p, force);
        pages += r.pages || 0;
        r.skipped ? skipped++ : rendered++;
      } catch (e) { failed.push({ path: p, error: e.message }); }
    }
    return { total: targets.length, rendered, skipped, pages, failed };
  },
});
