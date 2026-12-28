// PPT 라이브러리(클라우드) — 자주 쓰는 찬송가·찬양 PPT를 장마다 그림으로 바꿔 두고 찾아서 예배에 넣는다.
//   설치판의 라이브러리는 맥 폴더(settings.library_dir)를 LibreOffice·poppler로 그때그때 굽는다. 클라우드에는 폴더도
//   변환기도 없으므로 **그림을 미리 만들어 R2에 둔다**: 편집기는 브라우저 pdf.js가 PDF를 쪽마다 WebP로 그리고(PPT는
//   PowerPoint에서 PDF로 저장해서 — 오너 결정), 맥의 옛 라이브러리는 cloud/migrate/library-migrate.js가 설치판 변환기로 옮긴다.
//
//   항목 하나 = library_items 한 행. 장 그림은 pages(JSON 배열 — [{key, bytes, width?, height?}])로 **같은 행에** 둔다.
//   장마다 행을 두면 옛 라이브러리 약 9천 장이 행 쓰기 9천(+색인)이 된다(무료 플랜 하루 10만). 장 그림 키는 일반 미디어와 같은
//   내용 주소(media/<sha256>.<ext> → /uploads/<sha256>.<ext>)라 예배에 넣으면 같은 그림을 그대로 쓴다(복사하지 않는다).
//
//   보호(핀): 라이브러리 그림은 media 표에서 pinned = 1, pin_reason = 'library'(설계 4.5) — 앞으로 생길 미디어 정리가
//   지우지 않는다. 항목을 지우면 다른 항목이 쓰지 않는 그림만 핀을 푼다(손으로 건 핀·다른 이유의 핀은 그대로).
//   **R2 파일은 지우지 않는다** — 그 그림을 이미 넣은 예배가 있을 수 있다(같은 주소를 쓴다). 정리는 미디어 정리(4단계)가 참조를 보고 한다.
//
//   검색: FTS5 trigram(3글자 이상 — 부분 문자열) + 1~2글자 낱말은 instr()(DO의 LIKE 패턴 50바이트 한도를 피한다).
//   한국어 낱말은 두 글자가 많다("은혜"·"주님") — trigram은 3글자 미만을 못 찾으므로 그 낱말만 instr로 거른다.
//   trigram을 못 만드는 SQLite면(옛 버전) 전부 instr로 찾는다(항목 수천 개 — 행 읽기 수천, 무료 한도 하루 500만).
// 런타임 중립: Registry·도구 모듈을 부르지 않는다(cloud/src/library.tools.js가 도구로 감싼다). 합성 데이터로 bun에서 시험한다.
import { ulid } from "../../core/lib/ulid.js";

export const LIBRARY_SQL = `
CREATE TABLE IF NOT EXISTS library_items (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT '기타',   -- 찬송가 · 찬양 · 기타 …(자유 — 화면은 있는 값을 칩으로 보여 준다)
  tags          TEXT NOT NULL DEFAULT '[]',     -- JSON 문자열 배열
  source_name   TEXT,                           -- 원래 파일 이름(PDF·PPT)
  source_sha256 TEXT,                           -- 원래 파일의 sha256 — 같은 파일을 두 번 올리지 않는다(옮기기 이어 하기)
  pages         TEXT NOT NULL,                  -- JSON [{key:"<sha256>.webp", bytes, width?, height?}] (순서대로)
  page_count    INTEGER NOT NULL,
  bytes         INTEGER NOT NULL DEFAULT 0,     -- 장 그림 합계
  cover         TEXT,                           -- 작은 미리보기 그림 키(없으면 첫 장)
  text          TEXT NOT NULL DEFAULT '',       -- 검색용 글자(PDF 글자 층 · 손으로 적은 가사 · 옮길 때 찾은 가사)
  text_source   TEXT,                           -- pdf | ppt | typed | lyrics | hymn | none
  created_by    TEXT,
  created_at    TEXT NOT NULL,
  updated_by    TEXT,
  updated_at    TEXT NOT NULL,
  rev           INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_source ON library_items(source_sha256) WHERE source_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_library_browse ON library_items(category, title);
`;
// trigram이 있으면 부분 문자열 검색을 색인으로(3글자 이상). 열: 제목 · 분류·태그·파일 이름 · 본문.
const FTS_SQL = "CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(title, meta, body, tokenize = 'trigram')";

export const LIMITS = Object.freeze({
  pages: 300,          // 항목당 장 수(만들 때 R2 확인을 장마다 한 번 — DO 요청당 하위 요청 한도 안)
  title: 200, category: 30, tags: 20, tag: 30, source: 255,
  text: 20_000,        // 검색용 글자(글자 수)
  page_bytes: 20 * 1024 * 1024,
  query_terms: 8, term: 40,
});
export const PAGE_KEY = /^([0-9a-f]{64})\.(webp|png|jpg|jpeg)$/;
// 이 도구들의 "changed"는 편집기에 돌리지 않는다(예배 내용이 아니다 — church.js). add_library_slides는 예배를 바꾸므로 돌린다.
export const LIBRARY_TOOL_NAMES = new Set(["prepare_library_upload", "create_library_item", "update_library_item", "delete_library_item"]);
export const DEFAULT_CATEGORIES = ["찬송가", "찬양", "기타"];
export const TEXT_SOURCES = ["pdf", "ppt", "typed", "lyrics", "hymn", "none"];   // ppt = PPT 안의 글자(옮기기 도구)
const SHA = /^[0-9a-f]{64}$/;

const bad = (message, code = "INVALID_INPUT") => Object.assign(new Error(message), { code });
const nfc = (s) => String(s ?? "").normalize("NFC");
const clean = (s, max) => nfc(s).replace(/\s+/g, " ").trim().slice(0, max);
const nowIso = () => new Date().toISOString();

let ftsByDb = new WeakMap();
// DO가 깰 때 한 번(church.js init) — 표 + (되면) trigram 색인. 몇 번 불러도 같다.
export function migrateLibrary(db) {
  db.exec(LIBRARY_SQL);
  let fts = true;
  try { db.exec(FTS_SQL); } catch { fts = false; }
  ftsByDb.set(db, fts);
  return { fts };
}
export const hasFts = (db) => {
  if (!ftsByDb.has(db)) {
    try { ftsByDb.set(db, !!db.get("SELECT name FROM sqlite_master WHERE name = 'library_fts'")); } catch { ftsByDb.set(db, false); }
  }
  return ftsByDb.get(db);
};

// ── 입력 다듬기 ──────────────────────────────────────────────────────────────────
export function normTags(tags) {
  if (tags == null) return [];
  const list = Array.isArray(tags) ? tags : String(tags).split(/[,，#]/);
  const out = [];
  for (const t of list) {
    const v = clean(t, LIMITS.tag);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= LIMITS.tags) break;
  }
  return out;
}
export function normText(text) {
  // 줄 구분은 남기되(가사 미리보기) 같은 공백이 길게 이어지지 않게. 너무 길면 자른다(검색용이라 앞부분이면 충분하다).
  return nfc(text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/[ \t\f\v]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, LIMITS.text);
}
// "/uploads/<sha>.webp" 또는 "<sha>.webp" → "<sha>.webp"
export function pageKey(v) {
  const s = String(v ?? "").split(/[?#]/)[0].replace(/^\/uploads\//, "").toLowerCase();
  return PAGE_KEY.test(s) ? s : null;
}
function normPages(pages) {
  if (!Array.isArray(pages) || pages.length === 0) throw bad("pages가 비었습니다(장 그림이 한 장 이상 있어야 합니다)");
  if (pages.length > LIMITS.pages) throw bad(`한 항목은 ${LIMITS.pages}장까지입니다(${pages.length}장) — PDF를 나눠 올리세요`);
  return pages.map((p, i) => {
    const key = pageKey(typeof p === "string" ? p : p?.key ?? p?.url);
    if (!key) throw bad(`${i + 1}번째 장 그림 주소가 올바르지 않습니다(/uploads/<sha256>.webp|png|jpg)`);
    const out = { key };
    if (p && typeof p === "object") {
      if (p.bytes != null) {
        if (!Number.isInteger(p.bytes) || p.bytes <= 0 || p.bytes > LIMITS.page_bytes) throw bad(`${i + 1}번째 장 크기(bytes)가 올바르지 않습니다`);
        out.bytes = p.bytes;
      }
      if (Number.isInteger(p.width) && p.width > 0) out.width = p.width;
      if (Number.isInteger(p.height) && p.height > 0) out.height = p.height;
    }
    return out;
  });
}
const parseJson = (s, dflt) => { try { const v = JSON.parse(s); return v ?? dflt; } catch { return dflt; } };
const ftsMeta = (row) => [row.category, ...(parseJson(row.tags, [])), row.source_name || ""].join(" ");

// ── 보이는 모양 ────────────────────────────────────────────────────────────────
const mediaUrl = (key) => (key ? `/uploads/${key}` : null);
export function summaryOf(row) {
  return {
    id: row.id, title: row.title, category: row.category, tags: parseJson(row.tags, []),
    page_count: row.page_count, bytes: row.bytes, source_name: row.source_name ?? null,
    cover_url: mediaUrl(row.cover), text_source: row.text_source ?? null,
    created_by: row.created_by ?? null, created_at: row.created_at, updated_at: row.updated_at, rev: row.rev,
  };
}
export function itemOf(row) {
  const pages = parseJson(row.pages, []).map((p, i) => ({ n: i + 1, url: mediaUrl(p.key), key: p.key, bytes: p.bytes ?? null, width: p.width ?? null, height: p.height ?? null }));
  return { ...summaryOf(row), source_sha256: row.source_sha256 ?? null, text: row.text, updated_by: row.updated_by ?? null, pages };
}

// ── 검색 · 둘러보기 ─────────────────────────────────────────────────────────────
export function queryTerms(query) {
  const terms = [];
  for (const t of nfc(query).trim().split(/\s+/)) {
    const v = t.slice(0, LIMITS.term).toLowerCase();
    if (v && !terms.includes(v)) terms.push(v);
    if (terms.length >= LIMITS.query_terms) break;
  }
  return terms;
}
const chars = (s) => [...s].length;
const phrase = (t) => `"${t.replace(/"/g, '""')}"`;
const HAY = "lower(i.title || ' ' || i.category || ' ' || i.tags || ' ' || coalesce(i.source_name, '') || ' ' || i.text)";

function snippetOf(row, terms) {
  const title = row.title.toLowerCase();
  if (terms.every((t) => title.includes(t))) return { matched_in: "title", snippet: "" };
  const text = row.text || "";
  const lower = text.toLowerCase();
  let at = -1, len = 0;
  for (const t of terms) { const i = lower.indexOf(t); if (i >= 0 && (at < 0 || i < at)) { at = i; len = t.length; } }
  if (at < 0) return { matched_in: "meta", snippet: "" };
  const s = Math.max(0, at - 24);
  return { matched_in: "text", snippet: (s > 0 ? "…" : "") + text.slice(s, at + len + 36).replace(/\s+/g, " ").trim() + (at + len + 36 < text.length ? "…" : "") };
}

/**
 * @param {{query?:string, category?:string, limit?:number, offset?:number, categories?:boolean}} o
 * @returns {{items:object[], has_more:boolean, next_offset:number|null, categories?:{category:string,count:number}[]}}
 */
export function searchLibrary(db, { query = "", category = null, limit = 30, offset = 0, categories = false } = {}) {
  limit = Math.min(Math.max(1, Number(limit) || 30), 100);
  offset = Math.max(0, Number(offset) || 0);
  const terms = queryTerms(query);
  const fts = hasFts(db);
  const where = [], args = [];
  const long = fts ? terms.filter((t) => chars(t) >= 3) : [];
  const short = fts ? terms.filter((t) => chars(t) < 3) : terms;
  if (long.length) {
    where.push("i.rowid IN (SELECT rowid FROM library_fts WHERE library_fts MATCH ?)");
    args.push(long.map(phrase).join(" AND "));
  }
  for (const t of short) { where.push(`instr(${HAY}, ?) > 0`); args.push(t); }
  const cat = category ? clean(category, LIMITS.category) : null;
  if (cat) { where.push("i.category = ?"); args.push(cat); }
  // 제목에 첫 낱말이 들어 있는 항목을 먼저, 그다음 이름순. 검색어가 없으면 분류·이름순(색인).
  const order = terms.length ? "(instr(lower(i.title), ?) = 0), i.title, i.id" : (cat ? "i.title, i.id" : "i.category, i.title, i.id");
  const orderArgs = terms.length ? [terms[0]] : [];
  const rows = db.all(
    `SELECT i.id, i.title, i.category, i.tags, i.page_count, i.bytes, i.source_name, i.cover, i.text_source, i.created_by, i.created_at, i.updated_at, i.rev` +
    `${terms.length ? ", i.text" : ""} FROM library_items i${where.length ? " WHERE " + where.join(" AND ") : ""} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...args, ...orderArgs, limit + 1, offset);
  const has_more = rows.length > limit;
  const items = rows.slice(0, limit).map((r) => ({ ...summaryOf(r), ...(terms.length ? snippetOf(r, terms) : {}) }));
  const out = { items, has_more, next_offset: has_more ? offset + limit : null, ...(terms.length ? { terms } : {}) };
  if (categories) out.categories = listCategories(db);
  return out;
}

export function listCategories(db) {
  const rows = db.all("SELECT category, COUNT(*) AS count FROM library_items GROUP BY category");
  const have = new Map(rows.map((r) => [r.category, r.count]));
  // 기본 분류를 앞에(없어도 0으로 — 화면의 고르기 칸), 나머지는 이름순.
  const out = DEFAULT_CATEGORIES.map((c) => ({ category: c, count: have.get(c) ?? 0 }));
  for (const r of rows.sort((a, b) => a.category.localeCompare(b.category))) if (!DEFAULT_CATEGORIES.includes(r.category)) out.push(r);
  return out;
}

// 같은 원본 파일(sha256)로 만든 항목 — 편집기가 PDF를 그리기 전에 본다(이미 있으면 그리지도 올리지도 않는다).
export function findBySource(db, sha) {
  const s = String(sha ?? "").toLowerCase();
  if (!SHA.test(s)) throw bad("source_sha256은 64자리 16진수여야 합니다");
  return db.get("SELECT rowid AS rid, * FROM library_items WHERE source_sha256 = ?", s) || null;
}

export function getItemRow(db, id) {
  const row = db.get("SELECT rowid AS rid, * FROM library_items WHERE id = ?", String(id ?? ""));
  if (!row) throw bad(`라이브러리 항목이 없습니다: ${id}`, "NOT_FOUND");
  return row;
}

// ── 만들기 ─────────────────────────────────────────────────────────────────────
// storage.head(uploads/<key>)로 장 그림이 R2에 있는지(크기까지) 확인한 뒤 한 트랜잭션으로 넣고 핀을 건다.
export async function createLibraryItem(db, storage, args, { actorKey = null, now = nowIso } = {}) {
  const title = clean(args.title, LIMITS.title);
  if (!title) throw bad("제목이 필요합니다");
  const category = clean(args.category || "기타", LIMITS.category) || "기타";
  const tags = normTags(args.tags);
  const source_name = args.source_name ? clean(String(args.source_name).split(/[\\/]/).pop(), LIMITS.source) : null;
  const source_sha256 = args.source_sha256 ? String(args.source_sha256).toLowerCase() : null;
  if (source_sha256 && !SHA.test(source_sha256)) throw bad("source_sha256은 64자리 16진수여야 합니다");
  const text = normText(args.text || "");
  const text_source = args.text_source ? String(args.text_source) : (text ? "typed" : "none");
  if (!TEXT_SOURCES.includes(text_source)) throw bad(`text_source는 ${TEXT_SOURCES.join("·")} 중 하나입니다`);
  const pages = normPages(args.pages);
  const cover = args.cover ? pageKey(typeof args.cover === "string" ? args.cover : args.cover.key ?? args.cover.url) : null;
  if (args.cover && !cover) throw bad("cover 주소가 올바르지 않습니다(/uploads/<sha256>.webp|png|jpg)");

  // 같은 원본 파일이면 새로 만들지 않는다(옮기기 이어 하기 · 같은 PDF를 두 번 올림).
  if (source_sha256) {
    const had = db.get("SELECT rowid AS rid, * FROM library_items WHERE source_sha256 = ?", source_sha256);
    if (had) return { already: true, item: itemOf(had) };
  }

  // R2에 정말 있나(크기까지) — 장 그림은 prepare_library_upload 주소로 이미 올라가 있어야 한다.
  const keys = [...new Set([...pages.map((p) => p.key), ...(cover ? [cover] : [])])];
  const sizes = new Map();
  for (let i = 0; i < keys.length; i += 25) {
    const heads = await Promise.all(keys.slice(i, i + 25).map((k) => storage.head(`uploads/${k}`)));
    heads.forEach((h, j) => sizes.set(keys[i + j], h ? h.size : null));
  }
  const missing = keys.filter((k) => sizes.get(k) == null);
  if (missing.length) throw bad(`올라가지 않은 그림이 ${missing.length}개 있습니다(예: ${missing[0]}) — 다시 올려 주세요`, "UPLOAD_FAILED");
  for (const p of pages) {
    const size = sizes.get(p.key);
    if (p.bytes != null && p.bytes !== size) throw bad(`그림 크기가 다릅니다(${p.key}: ${size} ≠ ${p.bytes})`, "UPLOAD_FAILED");
    p.bytes = size;
  }
  const bytes = pages.reduce((n, p) => n + p.bytes, 0);
  const at = now();
  const id = ulid();
  const stem = (source_name || title).replace(/\.[A-Za-z0-9]{1,5}$/, "").slice(0, 80);
  let row, already = null;
  db.transaction(() => {
    // R2를 확인하는 사이 같은 파일이 들어왔을 수 있다(DO는 await 사이에 다른 요청을 받는다) — 다시 본다.
    if (source_sha256) {
      already = db.get("SELECT rowid AS rid, * FROM library_items WHERE source_sha256 = ?", source_sha256);
      if (already) return;
    }
    db.run("INSERT INTO library_items (id, title, category, tags, source_name, source_sha256, pages, page_count, bytes, cover, text, text_source, created_by, created_at, updated_by, updated_at, rev) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)",
      id, title, category, JSON.stringify(tags), source_name, source_sha256, JSON.stringify(pages), pages.length, bytes, cover || pages[0].key,
      text, text_source, actorKey, at, actorKey, at);
    row = db.get("SELECT rowid AS rid, * FROM library_items WHERE id = ?", id);
    if (hasFts(db)) db.run("INSERT INTO library_fts (rowid, title, meta, body) VALUES (?,?,?,?)", row.rid, title, ftsMeta(row), text);
    pinKeys(db, keys, { actorKey, at, sizes, names: new Map(pages.map((p, i) => [p.key, `${stem} ${i + 1}쪽`])) });
  })();
  if (already) return { already: true, item: itemOf(already) };
  return { already: false, item: itemOf(row) };
}

// 라이브러리 그림 = 핀(설계 4.5 pin_reason 'library'). 행이 없으면 만든다(media 표 = 미디어 정리가 보는 목록).
// 이미 다른 이유로 핀이 걸려 있으면(손으로 건 핀 등) 이유를 바꾸지 않는다.
function pinKeys(db, keys, { actorKey, at, sizes = new Map(), names = new Map() }) {
  for (const key of keys) {
    const ext = key.split(".").pop();
    db.run("INSERT INTO media (key, kind, name, bytes, verified, uploaded_at, uploaded_by, pinned, pinned_by, pin_reason) " +
      "VALUES (?, 'image', ?, ?, 'client', ?, ?, 1, ?, 'library') " +
      "ON CONFLICT(key) DO UPDATE SET pinned = 1, status = 'active', deleted_at = NULL, " +
      "pinned_by = CASE WHEN media.pinned = 1 THEN media.pinned_by ELSE excluded.pinned_by END, " +
      "pin_reason = CASE WHEN media.pinned = 1 THEN media.pin_reason ELSE 'library' END",
      key, names.get(key) ?? `library.${ext}`, sizes.get(key) ?? null, at, actorKey, actorKey);
  }
}

// ── 고치기 ─────────────────────────────────────────────────────────────────────
export function updateLibraryItem(db, args, { actorKey = null, now = nowIso } = {}) {
  const row = getItemRow(db, args.item_id);
  if (args.base_rev != null && Number(args.base_rev) !== row.rev) {
    throw Object.assign(bad(`다른 사람이 먼저 고쳤습니다(지금 판 ${row.rev}) — 다시 열어 확인하세요`, "CONFLICT"), { conflict: { item_id: row.id, rev: row.rev } });
  }
  const next = { title: row.title, category: row.category, tags: row.tags, text: row.text, text_source: row.text_source };
  let changed = false;
  if (args.title != null) { const v = clean(args.title, LIMITS.title); if (!v) throw bad("제목이 비었습니다"); if (v !== row.title) { next.title = v; changed = true; } }
  if (args.category != null) { const v = clean(args.category, LIMITS.category) || "기타"; if (v !== row.category) { next.category = v; changed = true; } }
  if (args.tags != null) { const v = JSON.stringify(normTags(args.tags)); if (v !== row.tags) { next.tags = v; changed = true; } }
  if (args.text != null) { const v = normText(args.text); if (v !== row.text) { next.text = v; next.text_source = v ? (args.text_source || "typed") : "none"; changed = true; } }
  if (!changed) return { changed: false, item: itemOf(row) };
  if (!TEXT_SOURCES.includes(next.text_source || "none")) throw bad(`text_source는 ${TEXT_SOURCES.join("·")} 중 하나입니다`);
  const at = now();
  db.transaction(() => {
    db.run("UPDATE library_items SET title = ?, category = ?, tags = ?, text = ?, text_source = ?, updated_by = ?, updated_at = ?, rev = rev + 1 WHERE id = ?",
      next.title, next.category, next.tags, next.text, next.text_source, actorKey, at, row.id);
    if (hasFts(db)) {
      db.run("DELETE FROM library_fts WHERE rowid = ?", row.rid);
      db.run("INSERT INTO library_fts (rowid, title, meta, body) VALUES (?,?,?,?)", row.rid, next.title, ftsMeta({ ...row, ...next }), next.text);
    }
  })();
  return { changed: true, item: itemOf(getItemRow(db, row.id)) };
}

// ── 지우기 ─────────────────────────────────────────────────────────────────────
// 목록에서만 뺀다. 그림 파일(R2)은 그대로 — 이미 예배에 넣은 장이 같은 주소를 쓴다. 다른 항목이 안 쓰는 그림은 'library' 핀만 푼다.
export function deleteLibraryItem(db, args) {
  const row = getItemRow(db, args.item_id);
  if (args.base_rev != null && Number(args.base_rev) !== row.rev) {
    throw Object.assign(bad(`다른 사람이 먼저 고쳤습니다(지금 판 ${row.rev}) — 다시 열어 확인하세요`, "CONFLICT"), { conflict: { item_id: row.id, rev: row.rev } });
  }
  const mine = new Set([...parseJson(row.pages, []).map((p) => p.key), row.cover].filter(Boolean));
  const others = new Set();
  for (const o of db.all("SELECT pages, cover FROM library_items WHERE id != ?", row.id)) {
    for (const p of parseJson(o.pages, [])) if (mine.has(p.key)) others.add(p.key);
    if (o.cover && mine.has(o.cover)) others.add(o.cover);
  }
  const free = [...mine].filter((k) => !others.has(k));
  let unpinned = 0;
  db.transaction(() => {
    if (hasFts(db)) db.run("DELETE FROM library_fts WHERE rowid = ?", row.rid);
    db.run("DELETE FROM library_items WHERE id = ?", row.id);
    for (const k of free) unpinned += db.run("UPDATE media SET pinned = 0, pinned_by = NULL, pin_reason = NULL WHERE key = ? AND pinned = 1 AND pin_reason = 'library'", k).changes;
  })();
  // 올린 파일 보관함의 쓰는 곳 색인은 라이브러리 그림을 세지 않는다 — 핀이 풀린 그림이 이제 목록에 나오므로 다음에 열 때 다시 센다(드문 일).
  if (unpinned) { try { db.run("UPDATE media_usage_state SET dirty = 1 WHERE dirty = 0"); } catch { /* 보관함 표가 없는 DO */ } }
  return { deleted: true, item_id: row.id, title: row.title, unpinned, kept_files: mine.size };
}

// ── 예배에 넣을 장 고르기 ──────────────────────────────────────────────────────────
// pages(1부터, 순서대로 — 같은 장 두 번도 된다) 또는 from~to(포함). 둘 다 없으면 전부.
export function pickPages(row, { pages = null, from = null, to = null } = {}) {
  const all = parseJson(row.pages, []);
  const n = all.length;
  let nums;
  if (Array.isArray(pages) && pages.length) {
    nums = pages.map(Number);
    const out = nums.find((x) => !Number.isInteger(x) || x < 1 || x > n);
    if (out !== undefined) throw bad(`없는 장입니다: ${out} (1~${n})`);
  } else {
    const a = from == null ? 1 : Number(from), b = to == null ? n : Number(to);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > n || a > b) throw bad(`장 범위가 올바르지 않습니다: ${from ?? 1}~${to ?? n} (1~${n})`);
    nums = Array.from({ length: b - a + 1 }, (_, i) => a + i);
  }
  if (nums.length > LIMITS.pages) throw bad(`한 번에 ${LIMITS.pages}장까지 넣을 수 있습니다`);
  return nums.map((x) => ({ n: x, url: mediaUrl(all[x - 1].key) }));
}

// 미디어 정리(4단계)가 쓸 목록 — 라이브러리가 쥐고 있는 그림 키 전부(핀과 별개로 참조로도 볼 수 있게).
export function libraryMediaKeys(db) {
  const keys = new Set();
  for (const r of db.all("SELECT pages, cover FROM library_items")) {
    for (const p of parseJson(r.pages, [])) keys.add(p.key);
    if (r.cover) keys.add(r.cover);
  }
  return keys;
}

export function libraryStats(db) {
  const r = db.get("SELECT COUNT(*) AS items, COALESCE(SUM(page_count), 0) AS pages, COALESCE(SUM(bytes), 0) AS bytes FROM library_items");
  return { items: r.items, pages: r.pages, bytes: r.bytes, fts: hasFts(db) };
}

// 시험용 — 모듈 상태(같은 db 객체의 FTS 여부 기억)를 비운다.
export function _resetLibraryState() { ftsByDb = new WeakMap(); }
