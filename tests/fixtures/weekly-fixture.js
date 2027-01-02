// 주보 조립(build_weekly_service) 시험용 **합성** 데이터 — 실제 예배·찬송·성경·주보 내용은 하나도 없다.
// 진짜 Base와 같은 **모양**만 흉내 낸다: 순서 슬라이드(큰 글씨 가운데정렬) + 그 뒤에 이어지는 내용 블록,
// 찬송 가사 블록의 영상 배경, 텍스트·이미지 광고, 찬양대 크로마키 가사, 설교 인용 성구, 새가족.
// DB 어댑터(query/run/transaction)만 쓴다 — 테스트 DB에도, 임시 데이터 폴더의 새 DB에도 같은 함수로 넣는다.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const BASE_ID = "01J0SYNTHETICBASE000000000";

const at = (x, y, w, h) => ({ x, y, w, h });
const big = (text) => ({ type: "text", text, size: 9, align: "center", weight: 800, ...at(0.1, 0.3, 0.8, 0.2) });
const cap = (text, i = 0) => ({ type: "text", text, size: 3, align: "center", weight: 600, ...at(0.1, 0.55 + i * 0.08, 0.8, 0.07) });
const sec = (title, caps = []) => ({ elements: [big(title), ...caps.map(cap)] });
const VIDEO = { type: "video", url: "/uploads/synthetic-loop.mp4", loop: true, muted: true, overlay_dim: 0.3 };
const hymnLyrics = (n, v) => ({
  type: "hymn", field: "lyrics", size: 4.2, align: "center", weight: 700, color: "#f0f0f0", shadow: true, line_height: 1.4,
  ...at(0.06, 0.2, 0.88, 0.6), params: { number: n, verse_no: v }, content: { number: n, title: `합성 찬송 ${n}`, label: `${v}절`, lines: [`합성 가사 ${n}-${v}`] },
});

// Base 예배 — 순서 이름은 실제 Base와 같은 어휘(도구가 이 이름으로 찾는다). 사람 이름·가사는 전부 합성.
export function baseSlides() {
  return [
    { elements: [big("주일오전예배"), cap("합성 교회")] },
    sec("묵 도"),
    sec("찬송 1장", ["경배와 찬양", "\"합성 곡 하나\""]),
    { background: VIDEO, elements: [hymnLyrics(1, 1)] },
    { background: VIDEO, elements: [hymnLyrics(1, 2)] },
    sec("교 독 문", ["교독문", "1. 합성 교독"]),
    { elements: [{ type: "reading", field: "body", size: 3, ...at(0.1, 0.2, 0.8, 0.6), params: { number: 1 }, content: { number: 1, title: "합성 교독", segments: [{ role: "leader", text: "합성 인도" }] } }] },
    sec("신앙고백"),
    sec("찬송 2장", ["찬송", "\"합성 곡 둘\""]),
    { background: VIDEO, elements: [hymnLyrics(2, 1)] },
    sec("기 도", ["합성 기도자 가"]),
    sec("기 도", ["합성 기도자 나"]),
    sec("성경봉독", ["합성서 1:1-2\n(신약 1쪽)"]),
    { elements: [{ type: "bible", field: "text", size: 3.2, ...at(0.08, 0.26, 0.84, 0.56), params: { book: "합", chapter: 1, verse_start: 1, verse_end: 1 }, content: { ref: "합성서 1:1", verses: [{ verse: 1, text: "합성 본문" }] } }] },
    sec("찬 양", ["합성 찬양대 가", "\"합성 찬양 가\""]),
    { background: { type: "color", value: "#00ff00" }, elements: [{ type: "text", text: "지난주 크로마키 가사", size: 4, align: "left", ...at(0.05, 0.75, 0.9, 0.2) }] },
    sec("찬 양", ["합성 찬양대 나", "\"합성 찬양 나\""]),
    sec("말씀선포", ["\"합성 설교\"", "합성서 1:1\n합성 설교자", "2030年 1月 1日"]),
    { elements: [{ type: "bible", field: "text", size: 3, ...at(0.1, 0.2, 0.8, 0.6), params: { book: "합", chapter: 2, verse_start: 1, verse_end: 1 }, content: { ref: "합성서 2:1", verses: [{ verse: 1, text: "인용" }] } }] },
    sec("헌금봉헌", ["합성 헌금 가"]),
    sec("헌금봉헌", ["합성 헌금 나"]),
    sec("교회소식"),
    { background: { type: "color", value: "#202020" }, elements: [{ type: "text", text: "지난주 광고", size: 3.2, align: "left", font: "Noto Sans KR", ...at(0.08, 0.2, 0.84, 0.6) }] },
    { elements: [{ type: "image", url: "/uploads/synthetic-old-ad.png", fit: "contain", ...at(0.05, 0.1, 0.9, 0.85) }] },
    sec("새가족"),
    { elements: [big("축 도")], hidden: 1 },
  ];
}

// 찬송 901~906 · 교독문 901~904 · "합성서"(약칭 "합") 1~3장 — 모두 지어낸 글자.
export function insertContent(db) {
  db.transaction(() => {
    for (let n = 901; n <= 906; n++) {
      db.run("INSERT OR REPLACE INTO hymns (number, title) VALUES (?, ?)", n, `합성 찬송 ${n}`);
      db.run("DELETE FROM hymn_verses WHERE hymn_number = ?", n);
      const verses = 2 + (n % 3);
      for (let v = 1; v <= verses; v++) {
        const lines = Array.from({ length: 4 + (v % 2) * 2 }, (_, i) => `합성 가사 ${n}-${v}-${i + 1}`);
        db.run("INSERT INTO hymn_verses (hymn_number, verse_no, label, text) VALUES (?, ?, ?, ?)", n, v, `${v}절`, lines.join("\n"));
      }
      if (n % 2) db.run("INSERT INTO hymn_verses (hymn_number, verse_no, label, text) VALUES (?, 0, '후렴', ?)", n, `합성 후렴 ${n}-1\n합성 후렴 ${n}-2`);
    }
    for (let n = 901; n <= 904; n++) {
      db.run("INSERT OR REPLACE INTO responsive_readings (number, title) VALUES (?, ?)", n, `합성 교독 ${n}`);
      db.run("DELETE FROM reading_segments WHERE reading_number = ?", n);
      const roles = ["leader", "congregation", "leader", "congregation", "leader", "congregation", "unison"];
      roles.slice(0, 4 + (n % 4)).forEach((role, i) =>
        db.run("INSERT INTO reading_segments (reading_number, position, role, text) VALUES (?, ?, ?, ?)", n, i, role, `합성 교독 ${n}-${i + 1}`));
    }
    db.run("INSERT OR REPLACE INTO bible_books (book_order, name, short_name, testament, chapter_count) VALUES (90, '합성서', '합', 'new', 3)");
    db.run("DELETE FROM bible_verses WHERE book_order = 90");
    for (let c = 1; c <= 3; c++) {
      for (let v = 1; v <= 30; v++) {
        db.run("INSERT INTO bible_verses (book_order, chapter, verse, text) VALUES (90, ?, ?, ?)", c, v,
          `합성 본문 ${c}:${v} ` + "가나다라마바사 ".repeat(1 + ((c * v) % 6)));
      }
    }
  })();
}

export function insertBase(db, id = BASE_ID) {
  const ts = "2030-01-01T00:00:00.000Z";
  db.transaction(() => {
    db.run("DELETE FROM services WHERE id = ?", id);
    db.run(
      "INSERT INTO services (id, title, date, worship_part, theme_id, theme_overrides, transition, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, "합성 Base", "2030-01-01", "1부", "black", JSON.stringify({ accent: "#ffcc00" }), "fade", ts, ts,
    );
    baseSlides().forEach((s, i) => db.run(
      "INSERT INTO slides (id, service_id, position, background, elements, transition, hidden) VALUES (?, ?, ?, ?, ?, ?, ?)",
      `${id.slice(0, 20)}S${String(i).padStart(5, "0")}`, id, i, s.background ? JSON.stringify(s.background) : null,
      JSON.stringify(s.elements), "fade", s.hidden ? 1 : 0,
    ));
  })();
  return id;
}

// 4주치 합성 스펙 — 서로 다른 갈래를 탄다(광고 0·1·3개, 이미지 광고, 번호 없는 찬송, 찬양대 한쪽만, 배치 방식).
// imageDir: 광고 이미지(가짜 PNG 바이트)를 둘 폴더. 실제 실행에서 래퍼가 이 파일을 올린다.
export function weeklySpecs(imageDir) {
  mkdirSync(imageDir, { recursive: true });
  const img = (name) => { const p = join(imageDir, name); writeFileSync(p, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])); return p; };
  const common = (date) => ({
    date,
    reading: { number: 901, title: "합성 교독 901" },
    scripture: { book: "합", chapter: 1, verse_start: 3, verse_end: 7, ref_text: "합성서 1:3-7", page_text: "(신약 1쪽)" },
    sermon: { title: "합성 설교 제목", preacher: "합성 설교자" },
  });
  return [
    { ...common("2030-02-03"),
      hymn1: { number: 901, title: "합성 찬송 901" }, hymn2: { number: 902, title: "합성 찬송 902" },
      prayer: { part1: "합성 기도 1", part2: "합성 기도 2" }, offering: { part1: "합성 헌금 1", part2: "합성 헌금 2" },
      choir: { part1: { team: "합성 찬양대 1", song: "합성 찬양 1" }, part2: { team: "합성 찬양대 2", song: "합성 찬양 2" } },
      announcements: [{ text: "합성 광고 하나\n둘째 줄" }, { image: img("ad-a.png") }] },
    { ...common("2030-02-10"),
      hymn1: { number: 903, title: "합성 찬송 903" }, hymn2: { title: "번호 없는 합성 곡" },
      reading: { number: 902, title: "합성 교독 902" },
      announcements: [{ text: "그림과 글 함께", image: img("ad-b.png") }] },
    { ...common("2030-02-17"),
      hymn1: { number: 904, title: "합성 찬송 904" }, hymn2: { number: 905, title: "합성 찬송 905" },
      scripture: { book: "합성서", chapter: 2, verse_start: 1, verse_end: 12, ref_text: "합성서 2:1-12", page_text: "(신약 2쪽)", layout: "auto" },
      prayer: { part1: "합성 기도 3", part2: "합성 기도 4" },
      announcements: [] },
    { ...common("2030-02-24"),
      hymn1: { number: 906, title: "합성 찬송 906" }, hymn2: { number: 901, title: "합성 찬송 901" },
      reading: { number: 904, title: "합성 교독 904" },
      scripture: { book: "합", chapter: 3, verse_start: 2, verse_end: 9, ref_text: "합성서 3:2-9", page_text: "(신약 3쪽)", layout: "all-in-one" },
      offering: { part1: "합성 헌금 3", part2: "합성 헌금 4" },
      choir: { part1: { team: "합성 찬양대 3", song: "합성 찬양 3" } },
      announcements: [{ text: "광고 가" }, { text: "광고 나" }, { text: "광고 다" }] },
  ];
}

// 임시 데이터 폴더 하나를 합성 데이터로 채운다(worship.db + uploads의 가짜 파일 + 스펙 4개).
export async function buildSyntheticDataDir(dir) {
  const { openBunDb } = await import("../../core/db/index.js");
  mkdirSync(join(dir, "uploads"), { recursive: true });
  const db = openBunDb(join(dir, "worship.db"));
  insertContent(db);
  insertBase(db);
  db.close?.();
  writeFileSync(join(dir, "uploads", "synthetic-loop.mp4"), new Uint8Array([0, 0, 0, 24]));
  writeFileSync(join(dir, "uploads", "synthetic-old-ad.png"), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  const specDir = join(dir, "..", `${dir.split("/").pop()}-specs`);
  const specs = weeklySpecs(join(specDir, "img"));
  const paths = specs.map((s, i) => { const p = join(specDir, `spec-${i + 1}.json`); writeFileSync(p, JSON.stringify(s, null, 2)); return p; });
  return { base: BASE_ID, specs: paths };
}

// ── 2027 순서(1부·2부 따로) ── 실제 예배를 그대로 복제한 Base를 흉내 낸다: 지난주 곡 그림·찬양대 가사·숨긴 옛 순서가 **일부러** 남아 있다.
// 새 예배에 "지난"이 든 글이나 stale 주소가 하나라도 나오면 새는 것이다.
export const PART_BASE = { 1: "01J0SYNTHETICPART1BASE0000", 2: "01J0SYNTHETICPART2BASE0000" };
const COLOR = { type: "color", value: "#262626" }, BLACK = { type: "color", value: "#000000" }, GREEN = { type: "color", value: "#00c800" };
const COVER = { type: "video", url: "/uploads/synthetic-cover.mp4", loop: true, muted: true, overlay_dim: 0 };
const pic = (name) => ({ background: BLACK, elements: [{ type: "image", x: 0, y: 0, w: 1, h: 1, fit: "contain", url: `/uploads/${name}.webp` }] });
const stale = (n) => pic(`stale-${n}`);
const psec = (title, caps = [], more = {}) => ({ background: COLOR, elements: [{ type: "shape", shape: "line", x: 0.28, y: 0.13, w: 0.44, h: 0.002, stroke: "#6f6f6f" }, big(title), ...caps.map(cap)], ...more });
const creed = (t) => ({ background: COLOR, elements: [{ type: "text", text: t, size: 5, align: "center", ...at(0.1, 0.18, 0.8, 0.65) }] });
const annText = { background: null, elements: [{ type: "shape", shape: "line", x: 0.06, y: 0.11, w: 0.87, h: 0.03 }, { type: "text", bind: "title", text: "지난 광고", html: "<b>지난 광고</b>", size: 3.5, align: "left", ...at(0.08, 0.17, 0.84, 0.66) }] };
const annImage = { background: null, elements: [{ type: "shape", shape: "line", x: 0.06, y: 0.11, w: 0.87, h: 0.03 }, { type: "image", url: "/uploads/stale-ad.png", fit: "contain", ...at(0.06, 0.09, 0.88, 0.82) }] };
const newcomers = [psec("새 가 족", ["합성 축하"], { hidden: 1 }), { ...creed("합성 새가족 이름"), hidden: 1 }];
const sermonSec = () => psec("말씀선포", ["\"지난 설교\"", "지난 본문\n지난 설교자", "2030年 1月 1日"]);
const bibleOld = { background: COLOR, elements: [{ type: "bible", field: "text", size: 4.3, ...at(0.1, 0.2, 0.8, 0.6), params: {}, content: { ref: "지난 본문", verses: [] } }] };

export function partBaseSlides(part) {
  if (part === 1) return [
    { background: COVER, elements: [] },
    psec("입례찬양", ["다 같 이", "합성 부제 입례"]), stale(1), stale(2),
    psec("신앙고백", ["다같이"]), creed("합성 고백 1"), creed("합성 고백 2"), stale(3),
    psec("찬 양", ["다 같 이", "합성 부제 가"]), stale(4), stale(5),
    psec("기 도", ["지난 기도자"]),
    psec("교회소식", ["인도자"]), annText, annImage,
    ...newcomers,
    psec("성경봉독", ["지난 본문"]), bibleOld,
    psec("봉헌기도", ["합성 설교자"]), psec("기 도", ["지난 기도자"], { hidden: 1 }),
    sermonSec(), psec("기 도", [], { hidden: 1 }),
    psec("찬 양", ["다 같 이", "합성 부제 나"]), stale(6),
    psec("합심기도", ["다 같 이"]), psec("축 도", ["합성 설교자"]), pic("synthetic-closing"),
  ];
  return [
    { background: COVER, elements: [] }, stale(1), stale(2),
    psec("회개기도", ["다 같 이"]), stale(3), psec("묵 도", ["다 같 이"]),
    psec("찬송 1장", ["다 같 이", "\"지난 곡 하나\""]), stale(4), { background: VIDEO, elements: [hymnLyrics(1, 1)], hidden: 1 },
    psec("교 독 문", ["인도자와 회중", "1. 지난 교독"]), creed("지난 교독 본문"),
    psec("신앙고백", ["다같이"]), creed("합성 고백 1"), creed("합성 고백 2"),
    psec("찬송 2장", ["다 같 이", "\"지난 곡 둘\""]), stale(5),
    psec("기 도", ["지난 기도자"]), psec("헌금봉헌", ["지난 봉헌자"]), psec("헌금기도", ["다 같 이"]),
    psec("교회소식", ["인도자"]), annText, annImage,
    ...newcomers,
    psec("성경봉독", ["지난 본문"]), bibleOld,
    psec("찬 양", ["지난 찬양대", "\"지난 찬양\""]), { background: GREEN, elements: [] },
    { background: GREEN, elements: [{ type: "text", bind: "lyrics", text: "지난 찬양대 가사", size: 5, align: "left", ...at(0.05, 0.75, 0.9, 0.2) }] },
    { background: GREEN, elements: [] },
    psec("기 도"), sermonSec(), psec("기 도"), psec("성도의 교제", ["합성 인사"]),
    psec("주제찬송", ["다 같 이", "9장 9절 “지난 주제찬송”"]), stale(6), { background: VIDEO, elements: [hymnLyrics(9, 9)], hidden: 1 },
    psec("축 도", ["합성 설교자"]), pic("synthetic-closing"),
  ];
}

export function insertPartBase(db, part, { id = PART_BASE[part], title = `합성 ${part}부예배 Base`, slides = partBaseSlides(part), tracks = null } = {}) {
  const ts = "2030-01-01T00:00:00.000Z", sid = (i) => `${id.slice(0, 20)}P${String(i).padStart(5, "0")}`;
  db.transaction(() => {
    db.run("DELETE FROM services WHERE id = ?", id);
    db.run("INSERT INTO services (id, title, date, worship_part, theme_id, theme_overrides, transition, tracks, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, title, "2030-01-01", `${part}부`, "black", JSON.stringify({ font: "Gowun Dodum" }), "none", tracks ? JSON.stringify(tracks(sid)) : null, ts, ts);
    slides.forEach((s, i) => db.run("INSERT INTO slides (id, service_id, position, background, elements, transition, hidden) VALUES (?, ?, ?, ?, ?, ?, ?)",
      sid(i), id, i, s.background ? JSON.stringify(s.background) : null, JSON.stringify(s.elements), "fade", s.hidden ? 1 : 0));
  })();
  return id;
}

// 합성 라이브러리 항목 — 진짜처럼 세 자리 제목. pages = 장 수(그림 주소는 lib-<이름>-<n>.webp)
export function insertLibraryItem(db, title, category, pages, key = title) {
  const list = Array.from({ length: pages }, (_, i) => ({ key: `lib-${key}-${i + 1}.webp`, bytes: 1 }));
  db.run("INSERT INTO library_items (id, title, category, pages, page_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    `lib-${key}`, title, category, JSON.stringify(list), pages, "2030-01-01", "2030-01-01");
}

export const THEME_TITLE = "합성 주제곡";
export const partSpec = (date = "2030-03-03") => ({
  date,
  hymn1: { number: 901, title: "합성 찬송 901" }, hymn2: { number: 902, title: "합성 찬송 902" },
  theme_hymn: { number: 904, title: "합성 찬송 904", verses: [1] },
  theme_praise: { title: THEME_TITLE, pages: 12 },
  reading: { number: 901, title: "합성 교독 901" },
  prayer: { part1: "합성 기도 일", part2: "합성 기도 이" }, offering: { part2: "합성 봉헌 이" },
  scripture: { book: "합", chapter: 1, verse_start: 3, verse_end: 4, ref_text: "합성서 1:3-4", page_text: "(신약 1쪽)" },
  choir: { part2: { team: "합성 찬양대", song: "합성 새 찬양" } },
  sermon: { title: "합성 설교 제목", preacher: "합성 설교자" },
  part1: { praise: ["합성 새 부제 가", "합성 새 부제 나"] },
  announcements: [{ text: "합성 광고 하나\n둘째 줄" }, { text: "합성 광고 둘", image: "/uploads/synthetic-table.png" }],
});
