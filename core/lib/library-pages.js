// PPT 라이브러리(클라우드 표 library_items)에서 찬송·찬양의 장 그림 주소를 찾는다 — 주보 조립(weekly-part.js)이 쓴다.
// 라이브러리는 클라우드에만 있다(설치판 DB엔 표가 없다) → 표가 없으면 "없음"으로 답하고, 부르는 쪽이 가사로 대신한다.
// 런타임 중립: DB 어댑터만 쓴다. 예배에 넣는 모양은 add_library_slides와 같은 imageSlide(같은 주소 — 복사 없음).
import { imageSlide } from "./image-slide.js";

export const HYMN_CATEGORY = "찬송가";

export function hasLibrary(db) {
  return !!db.query("SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = 'library_items'").get();
}

function urlsOf(row) {
  let pages = [];
  try { pages = JSON.parse(row.pages); } catch { /* 깨진 행 = 장 없음 */ }
  return (Array.isArray(pages) ? pages : []).filter((p) => p?.key).map((p) => `/uploads/${p.key}`);
}
const item = (row) => ({ id: row.id, title: row.title, urls: urlsOf(row) });

// 찬송가 N장 — 제목이 "6장" · "06장" · "006장"(운영은 세 자리로 채워 둔다). 없거나 장이 비었으면 null.
export function findHymnItem(db, number) {
  if (!Number.isInteger(number) || number < 1 || !hasLibrary(db)) return null;
  const names = [1, 2, 3].map((w) => `${String(number).padStart(w, "0")}장`);
  const rows = db.query("SELECT id, title, pages FROM library_items WHERE category = ? AND title IN (?, ?, ?) ORDER BY title, id").all(HYMN_CATEGORY, ...names);
  return rows.map(item).find((r) => r.urls.length) ?? null;
}

// 제목으로 찾는 찬양 — 제목이 같거나 괄호 안 이름이 같은 것("첫 줄 (곡 이름)"). 본문 글자는 보지 않는다(다른 곡이 걸린다).
export function findSongItems(db, title) {
  const want = String(title || "").normalize("NFC").trim();
  if (!want || !hasLibrary(db)) return [];
  return db.query("SELECT id, title, pages FROM library_items WHERE category <> ? AND (title = ? OR instr(title, ?) > 0) ORDER BY title, id LIMIT 20")
    .all(HYMN_CATEGORY, want, `(${want})`).map(item).filter((r) => r.urls.length);
}

// 주보에 적힌 절 → 그 절의 장들. 장 수가 절 수로 나누어떨어질 때만 고른다(1:1이 아니면 사람이 보라고 check).
// 못 정하면 전부 넣는다 — 빠뜨리는 것보다 남는 것이 예배 중에 낫다.
export function versePages(pageCount, verseCount, verses) {
  const all = Array.from({ length: pageCount }, (_, i) => i + 1);
  const want = [...new Set((verses || []).filter((v) => Number.isInteger(v)))].sort((a, b) => a - b);
  if (!want.length) return { pages: all, check: null };
  const per = verseCount > 0 && pageCount % verseCount === 0 ? pageCount / verseCount : 0;
  if (!per || want.some((v) => v < 1 || v > verseCount)) {
    return { pages: all, check: `${want.join("·")}절이 어느 장인지 정하지 못해 ${pageCount}장을 모두 넣었습니다` };
  }
  const pages = want.flatMap((v) => all.slice((v - 1) * per, v * per));
  return { pages, check: per > 1 ? `${want.join("·")}절을 ${pages.join("·")}번째 장으로 계산했습니다(절마다 ${per}장) — 맞는지 확인해 주세요` : null };
}

export const pageSlides = (urls) => urls.map((url) => imageSlide(url));
