// 2027 주일예배 — 1부·2부를 **따로** 조립한다(build_weekly_service의 part: 1 | 2). 쓰기 없음: 슬라이드 목록과 보고만 만든다.
//
// 예전 통합 순서(weekly.tools.js plan)는 "Base를 그대로 두고 바뀐 것만 고친다"라서, Base나 지난주 것에 남은 곡·찬양대 가사·
// 숨긴 장이 그대로 따라왔다. 여기서는 거꾸로 — **남길 것만 고른다**(허용 목록):
//   표지(첫 장) · 순서 제목 장 · 신앙고백 본문 · 새가족(늘 숨김) · 찬양대의 빈 초록 장 · 마지막 그림(축도 뒤 한 장).
// 나머지(찬양 그림·가사·지난 광고·숨긴 다른 순서)는 모두 버린다 → 실제 예배를 그대로 복제해 Base로 써도 지난 곡이 새지 않는다.
// 순서가 아래 표와 다르면 아무것도 만들지 않고 두 순서를 나란히 알려 준다.
//
// 찬송·주제찬양은 PPT 라이브러리의 장 그림(클라우드)이고, 라이브러리에 없을 때만 예전처럼 가사 장을 만든다.
// 주보에 없는 것(찬양 곡 · 찬양대 가사)은 **자리만 비우고** 보고(missing · slots)에 적는다 — 슬라이드에는 아무 글도 쓰지 않는다.
// 런타임 중립: DB 어댑터만 쓴다.
import { templateSlides } from "./template.tools.js";
import { findHymnItem, findSongItems, versePages, pageSlides } from "../lib/library-pages.js";
import { titleOf, setText, captionEls, biggestText, kdate, hymnLabel, toolParams, BASE_BROKEN } from "./weekly-helpers.js";

export const PART_ORDER = {
  1: ["입례찬양", "신앙고백", "찬양", "기도", "교회소식", "새가족", "성경봉독", "봉헌기도", "말씀선포", "찬양", "합심기도", "축도"],
  2: ["회개기도", "묵도", "찬송", "교독문", "신앙고백", "찬송", "기도", "헌금봉헌", "헌금기도", "교회소식", "새가족", "성경봉독", "찬양",
    "기도", "말씀선포", "기도", "성도의교제", "주제찬송", "축도"],
};
const KNOWN = new Set([...PART_ORDER[1], ...PART_ORDER[2]]);
const GREEN = { type: "color", value: "#00c800" };   // 찬양대 가사(크로마키) 바탕

// 라이브러리에 없는 찬송의 가사 장 — 2027 Base에는 본뜰 가사 장이 없어 디자인을 여기 둔다(영상 없이 검정 = 그림 장과 같은 바탕).
const LYRICS_STYLE = {
  type: "hymn", field: "lyrics", x: 0.1, y: 0.11, w: 0.8, h: 0.78, size: 5, align: "center", weight: 700, color: "#e2e2e2",
  line_height: 1.7, font: "Gowun Dodum", shadow: true, shadow_color: "#000000",
};
const LYRICS_BG = { type: "color", value: "#000000" };

export const partTitle = (date, part) => `${date} 주일 ${part}부예배`;
// 스냅샷 이유에 날짜·부·새 예배 id를 남긴다 → 나중에 제목·날짜를 바꿔도 "이미 만든 예배"를 알아본다.
const reasonHead = (date, part) => `build_weekly_service ${date} ${part}부 `;
export const partReason = (date, part, serviceId) => reasonHead(date, part) + serviceId;

// "찬송 6장" → "찬송". 순서 제목이 아니면 null.
function labelOf(slide) {
  const t = titleOf(slide);
  return t && /^찬송(\d+장)?$/.test(t) ? "찬송" : t;
}
const has = (slide, type) => (slide.elements || []).some((e) => e.type === type);
const isBlank = (slide) => !(slide.elements || []).length && slide.background?.type === "color";
const squash = (s) => String(s || "").normalize("NFC").replace(/[^\p{L}\p{N}]/gu, "");

// 순서 제목 장마다 { label, slide, body[] }. 맨 앞(표지 · 예배 전 찬양)은 label null.
function groupsOf(slides) {
  const out = [{ label: null, slide: null, body: [] }];
  for (const s of slides) {
    const label = labelOf(s);
    if (label) out.push({ label, slide: s, body: [] });
    else out[out.length - 1].body.push(s);
  }
  return out;
}

// 사람이 지은 제목 — "주일 1부예배" · "주일예배 1부" · "1부 예배". 같은 날 다른 모임(어린이부 1부예배 등)은 아니다.
function isPartService(title, part) {
  const t = String(title).normalize("NFC").replace(/\s+/g, "");
  return new RegExp(`(^|\\D)${part}부`).test(t.replace(/^\d{4}-\d{2}-\d{2}/, "")) && t.includes("예배")
    && !/base|어린이|유아|유치|영아|아동|학생|청소년|중고등|청년|새벽|수요|금요/i.test(t);
}

/** 그 날짜·그 부의 예배가 이미 있나 — 이 도구가 만든 것(스냅샷 이유)이나 사람이 만든 것(날짜 + 제목 "N부예배"). Base는 빼고. */
export function findExisting(db, date, part, baseId) {
  const head = reasonHead(date, part);
  for (const r of db.query("SELECT reason FROM service_snapshots WHERE instr(reason, ?) = 1 ORDER BY rowid DESC").all(head)) {
    const row = db.query("SELECT id, title, date FROM services WHERE id = ?").get(r.reason.slice(head.length));
    if (row) return { ...row, by_tool: true };
  }
  return db.query("SELECT id, title, date FROM services WHERE date = ? ORDER BY created_at, id").all(date)
    .find((s) => s.id !== baseId && isPartService(s.title, part)) ?? null;
}

/**
 * 곡·가사를 넣을 자리 — 슬라이드 id로 가리킨다(앞자리에 곡을 먼저 넣어 번호가 밀려도 맞다).
 * 넣는 법: 그때의 순서에서 before_slide_id가 몇 번째인지 보고 그 번호를 position으로 준다(position_now = 지금 번호).
 */
export function slotsOf(slides, part) {
  const shown = slides.filter((s) => !s.hidden);
  const marks = shown.map((s, i) => ({ i, label: labelOf(s) })).filter((m) => KNOWN.has(m.label));
  const at = (id) => slides.findIndex((s) => s.id === id);
  const slot = (key, label, from, to, filled) => {
    if (from < 0 || to <= from || to >= shown.length) return { key, label, filled: null, after_slide_id: null, before_slide_id: null, position_now: null };
    const before = shown[to];
    return { key, label, filled, after_slide_id: shown[to - 1].id, before_slide_id: before.id, position_now: at(before.id) };
  };
  // 순서 제목 name의 nth번째 ~ 그다음 순서 제목 사이
  const between = (key, label, name, nth = 0) => {
    const k = marks.indexOf(marks.filter((m) => m.label === name)[nth]);
    const from = marks[k]?.i ?? -1, to = k >= 0 ? marks[k + 1]?.i ?? -1 : -1;
    return slot(key, label, from, to, to - from > 1);
  };
  if (part === 1) {
    return [between("praise_entrance", "입례찬양 곡", "입례찬양"), between("praise_main", "찬양 곡(신앙고백 다음)", "찬양", 0),
      between("praise_response", "찬양 곡(말씀 다음)", "찬양", 1)];
  }
  const first = marks[0]?.label === "회개기도" ? marks[0].i : -1;
  const choir = marks.findIndex((m) => m.label === "찬양");
  const from = marks[choir]?.i ?? -1, end = choir >= 0 ? marks[choir + 1]?.i ?? -1 : -1;
  const body = from >= 0 && end > from ? shown.slice(from + 1, end) : [];
  const lastBlank = body.findLastIndex(isBlank);
  return [
    slot("praise_pre", "예배 전 찬양 곡", first > 0 ? 0 : -1, first, first > 1),
    slot("choir_lyrics", "찬양대 가사", from, lastBlank > 0 ? from + 1 + lastBlank : end, body.some((s) => !isBlank(s))),
  ];
}
const SLOT_KIND = { choir_lyrics: "lyrics" };
export const emptySlots = (slots) => slots.filter((s) => !s.filled).map((s) => ({
  key: s.key, label: s.filled === null ? `${s.label} — 넣을 자리를 찾지 못했습니다(순서 제목이 바뀐 예배)` : s.label, kind: SLOT_KIND[s.key] || "song",
}));

/** 이미 만든 예배를 다시 물었을 때 — 라이브러리 그림 대신 가사 장이 들어 있는 찬송 */
export function libraryGaps(slides) {
  const seen = new Map();
  for (const s of slides) for (const e of s.elements || []) {
    if (e.type === "hymn" && !s.hidden && e.params?.number) seen.set(e.params.number, { number: e.params.number, title: e.content?.title ?? null, used: "lyrics" });
  }
  return [...seen.values()];
}

// ── 조립 ────────────────────────────────────────────────────────────────────────
/** @param media { video, closing } 이 기간의 표지 영상 · 마지막 그림(저장소에 있는 것만 — 없으면 Base의 것) */
export function planPart(db, base, spec, part, media = {}) {
  const groups = groupsOf(base.slides);
  const dropped = [];
  const missing = [], not_in_library = [], warnings = [], edits = [], checks = [];
  const miss = (key, label, kind = "bulletin") => missing.push({ key, label, kind });

  // ① 순서 확인 — 숨긴 순서는 새가족만 살린다(실제 예배를 복제한 Base에는 안 쓰는 순서가 숨어 있다)
  const live = groups.slice(1).filter((g) => {
    if (!g.slide.hidden || g.label === "새가족") return true;
    dropped.push(g.slide, ...g.body);
    return false;
  });
  const got = live.map((g) => g.label).filter((l) => KNOWN.has(l));
  const want = PART_ORDER[part];
  if (got.join("|") !== want.join("|")) {
    throw new Error(`Base(${base.service.id})의 순서가 ${part}부 순서와 다릅니다 — 필요: ${want.join(" · ")} / Base: ${got.join(" · ") || "(없음)"} — ${BASE_BROKEN}`);
  }
  const cover = groups[0].body.find((s) => !s.hidden);
  if (!cover || cover !== groups[0].body[0]) throw new Error(`Base(${base.service.id})의 첫 장이 표지가 아닙니다 — ${BASE_BROKEN}`);
  if (cover.background?.type !== "video") warnings.push("Base의 표지가 영상이 아닙니다 — 첫 장이 표지가 맞는지 확인해 주세요");

  const out = [], fromBase = [], order = [];
  const row = (label) => { const r = { label, slides: 0 }; order.push(r); return r; };
  let cur = null;
  const keep = (slide, patch = {}) => {
    out.push({ background: slide.background ?? null, elements: slide.elements || [], transition: slide.transition, hidden: 0, ...patch });
    fromBase.push(slide.id); cur.slides++;
  };
  const add = (slides) => { for (const s of slides) { out.push({ ...s, hidden: 0 }); fromBase.push(null); cur.slides++; } };
  const title = (g, mutate) => {
    const elements = structuredClone(g.slide.elements || []);
    if (mutate) mutate(elements);
    keep(g.slide, { elements });
  };
  const texts = (els, big) => els.filter((e) => e.type === "text" && e !== big);
  // 값이 있으면 바꾸고, 없으면 그 글자를 **지운다** — 지난주 이름·곡 제목이 남지 않게. 빠진 것은 보고에만.
  const put = (els, el, value, where, key, label) => {
    if (value) { setText(el, value, where); edits.push(`${where}: ${String(value).split("\n")[0]}`); return; }
    if (el) els.splice(els.indexOf(el), 1);
    miss(key, label);
  };

  // ② 찬송 그림(없으면 가사)
  const hymnTitleCheck = (h, where) => {
    const known = db.query("SELECT title FROM hymns WHERE number = ?").get(h.number)?.title;
    if (!known || !h.title) return;
    const a = squash(known), b = squash(h.title);
    if (a.includes(b) || b.includes(a)) return;
    const verses = db.query("SELECT text FROM hymn_verses WHERE hymn_number = ?").all(h.number).map((v) => squash(v.text));
    if (!verses.some((t) => t.includes(b))) checks.push(`${where}: ${h.number}장의 제목은 "${known}"인데 주보에서 읽은 제목은 "${h.title}"입니다 — 번호를 확인해 주세요`);
  };
  const hymnSlides = (h, where, key) => {
    if (!h?.number) { miss(key, `${where} ${h?.title ? `"${h.title}" — 새찬송가 번호가 없어 장을 넣지 못했습니다` : "— 주보에서 읽지 못했습니다"}`); return []; }
    hymnTitleCheck(h, where);
    const verses = h.verses?.length ? h.verses : null;
    const item = findHymnItem(db, h.number);
    if (item) {
      const count = db.query("SELECT COUNT(*) AS n FROM hymn_verses WHERE hymn_number = ? AND verse_no > 0").get(h.number).n;
      const p = versePages(item.urls.length, count, verses);
      if (p.check) checks.push(`${where} ${h.number}장: ${p.check}`);
      return pageSlides(p.pages.map((n) => item.urls[n - 1]));
    }
    let made = [];
    try { made = templateSlides(db, "builtin-hymn", toolParams("add_hymn_slides", { number: h.number, ...(verses ? { verse_nos: verses } : {}) })); }
    catch { /* 찬송가 DB에도 없는 번호·절 — 아래에서 빈자리로 알린다 */ }
    made = made.flatMap((s) => {
      const ly = (s.elements || []).find((e) => e.type === "hymn" && e.field === "lyrics") || (s.elements || []).find((e) => e.type === "hymn");
      return ly ? [{ background: LYRICS_BG, elements: [{ ...LYRICS_STYLE, params: ly.params, content: ly.content }] }] : [];
    });
    not_in_library.push({ where, number: h.number, title: h.title ?? null, used: made.length ? "lyrics" : "none" });
    if (!made.length) miss(key, `${where} ${h.number}장 — 라이브러리에도 찬송가 본문에도 없습니다`);
    return made;
  };
  const hymnSection = (g, h, n) => {
    title(g, (els) => {
      const big = biggestText(els, "찬송");
      setText(big, h ? hymnLabel(h) : "찬송", "찬송");
      const caps = texts(els, big);
      put(els, caps[caps.length - 1], h?.title && `"${h.title}"`, hymnLabel(h || {}), `hymn${n}_title`, `찬송 ${n} 제목`);
    });
    add(hymnSlides(h, `찬송 ${n}`, `hymn${n}`));
  };

  // ③ 순서마다
  const own = part === 1 ? spec.part1?.scripture : null;
  const moved = own && ["book", "chapter", "verse_start", "verse_end"].some((k) => own[k] !== undefined);
  // 1부 본문이 다르면 2부의 글(장절 표기 · 쪽수)을 물려받지 않는다 — 제목 장과 본문이 어긋난다
  const sc = { ...spec.scripture, ...(moved ? { ref_text: undefined, page_text: undefined } : null), ...own };
  const hasText = !!(sc.book && sc.chapter && sc.verse_start && sc.verse_end);
  if (!sc.ref_text && hasText) sc.ref_text = refOf(db, sc);
  const sermon = { ...spec.sermon, ...(part === 1 ? spec.part1?.sermon : null) };
  const pk = `part${part}`;
  const nth = {};
  let announcements = [];

  cur = row("표지");
  keep(cover, media.video ? { background: { type: "video", url: media.video, fit: "cover", loop: true, muted: true, overlay_dim: 0 }, elements: [] } : {});
  dropped.push(...groups[0].body.slice(1));
  for (const g of live) {
    const n = (nth[g.label] = (nth[g.label] ?? -1) + 1);
    cur = row(g.label);
    let used = [];   // body에서 살린 장 — 나머지는 버린다
    if (g.label === "찬양" && part === 1) {
      const sub = spec.part1?.praise?.[n];
      if (!sub) checks.push(`찬양(${n + 1}번째) 부제를 주보에서 읽지 못해 Base의 글 그대로입니다 — 맞는지 확인해 주세요`);
      title(g, sub && ((els) => { const c = captionEls(els); put(els, c[c.length - 1], sub, "찬양"); }));
    } else if (g.label === "기도" && n === 0) {
      title(g, (els) => put(els, captionEls(els)[0], spec.prayer?.[pk], `기도 ${part}부`, "prayer", "기도 맡은 분"));
    } else if (g.label === "헌금봉헌") {
      title(g, (els) => put(els, captionEls(els)[0], spec.offering?.[pk], "헌금봉헌", "offering", "헌금봉헌 맡은 분"));
    } else if (g.label === "찬송") {
      hymnSection(g, spec[`hymn${n + 1}`], n + 1);
    } else if (g.label === "교독문") {
      const r = spec.reading;
      title(g, (els) => { const c = captionEls(els); put(els, c[c.length - 1], r?.number && [`${r.number}.`, r.title].filter(Boolean).join(" "), "교독문", "reading", "교독문"); });
      if (r?.number && !r.title) miss("reading_title", "교독문 제목(번호만 넣었습니다)");
      if (r?.number) add(readingSlides(db, r.number));
    } else if (g.label === "신앙고백") {
      title(g);
      used = g.body.filter((s) => !s.hidden && s.background?.type !== "video" && (s.elements || []).every((e) => e.type === "text" || e.type === "shape")
        && has(s, "text") && !(s.elements || []).some((e) => e.bind === "lyrics"));
      if (!used.length) throw new Error(`Base(${base.service.id})의 신앙고백 뒤에 본문 장이 없습니다 — ${BASE_BROKEN}`);
      for (const s of used) keep(s);
    } else if (g.label === "교회소식") {
      title(g);
      const made = announcementSlides(g.body, spec.announcements || []);
      announcements = made.names;
      if (!announcements.length) miss("announcements", "교회소식 — 주보에서 읽은 광고가 없습니다");
      add(made.slides);
    } else if (g.label === "새가족") {
      // 명단은 주보에 없다 — 지금처럼 숨긴 채로 둔다(2부 전에 사람이 채우고 보이게 한다)
      keep(g.slide, { hidden: 1 });
      for (const s of g.body) keep(s, { hidden: 1 });
      used = g.body;
    } else if (g.label === "성경봉독") {
      title(g, (els) => put(els, captionEls(els)[0], [sc.ref_text, sc.page_text].filter(Boolean).join("\n"), "성경봉독", "scripture", "성경봉독 본문"));
      if (sc.ref_text && !sc.page_text) miss("scripture_page", "성경봉독 쪽수");
      if (hasText) add(bibleSlides(templateSlides(db, "builtin-bible", toolParams("add_bible_slides", {
        book: sc.book, chapter: sc.chapter, verse_start: sc.verse_start, verse_end: sc.verse_end, layout: sc.layout || "one-per-verse",
      }))));
      else if (sc.ref_text) miss("scripture_text", "성경 본문 장 — 장·절을 읽지 못했습니다");
    } else if (g.label === "찬양") {   // 2부 찬양대
      const c = spec.choir?.part2;
      title(g, (els) => {
        const caps = captionEls(els);
        if (caps.length < 2) throw new Error(`'찬양'(찬양대) 슬라이드에 찬양대·곡 제목 글자가 없습니다 — ${BASE_BROKEN}`);
        put(els, caps[0], c?.team, "찬양대", "choir_team", "찬양대 이름");
        put(els, caps[caps.length - 1], c?.song && `"${c.song}"`, "찬양대 곡", "choir_song", "찬양대 곡 제목");
      });
      used = g.body.filter((s) => !s.hidden && isBlank(s));
      for (const s of used) keep(s);
      for (let i = used.length; i < 2; i++) add([{ background: used[0]?.background ?? GREEN, elements: [] }]);
    } else if (g.label === "말씀선포") {
      title(g, (els) => {
        const rest = texts(els, biggestText(els, "말씀선포"));
        setText(rest[2], kdate(spec.date), "말씀선포");
        put(els, rest[1], [sc.ref_text, sermon.preacher].filter(Boolean).join("\n"), "말씀선포", "sermon_lines", "말씀 본문·설교자");
        if (!sermon.preacher && sc.ref_text) miss("preacher", "설교자");
        put(els, rest[0], sermon.title && `"${sermon.title}"`, "말씀선포", "sermon_title", "말씀 제목");
      });
    } else if (g.label === "주제찬송") {
      const h = spec.theme_hymn;
      const head = h?.number ? `${h.number}장${h.verses?.length ? ` ${h.verses.join(",")}절` : ""} ` : "";
      title(g, (els) => {
        const c = captionEls(els);
        put(els, c[c.length - 1], h && (head || h.title) && `${head}${h.title ? `“${h.title}”` : ""}`.trim(), "주제찬송", "theme_hymn_title", "주제찬송 제목");
      });
      add(hymnSlides(h, "주제찬송", "theme_hymn"));
    } else {
      title(g);
      if (!KNOWN.has(g.label)) warnings.push(`Base에 모르는 순서가 있어 제목만 넣었습니다: ${g.label}`);
      if (sermon.preacher) {
        // 이름이 적힌 순서(봉헌기도 · 축도 · 말씀 앞뒤 기도 등)는 Base 글 그대로다 — 설교자와 다르면 물어본다
        const who = captionEls(g.slide.elements)[0]?.text?.trim();
        if (who && (g.label === "봉헌기도" || g.label === "축도" || /(목사|전도사|강도사|장로|권사|집사)/.test(who)) && squash(who) !== squash(sermon.preacher)) checks.push(`${g.label}: Base의 "${who}" 그대로입니다(설교자는 "${sermon.preacher}") — 맞는지 확인해 주세요`);
      }
      if (g.label === "회개기도") add(themePraise());
      if (g.label === "축도") {
        const closing = g.body.filter((s) => !s.hidden);
        if (!closing.length) throw new Error(`Base(${base.service.id})의 축도 뒤에 마지막 그림이 없습니다 — ${BASE_BROKEN}`);
        if (closing.length > 1) warnings.push(`Base의 축도 뒤에 장이 ${closing.length}개라 맨 끝 한 장만 넣었습니다`);
        used = [closing[closing.length - 1]];
        cur = row("마지막 그림");
        keep(used[0], media.closing ? { background: { type: "color", value: "#000000" }, elements: [{ type: "image", x: 0, y: 0, w: 1, h: 1, fit: "contain", url: media.closing }] } : {});
      }
    }
    dropped.push(...g.body.filter((s) => !used.includes(s)));
  }

  // 본문이 주보에 적힌 끝까지 들어갔나 — 도구는 한 장(章) 안에서만 읽는다
  function bibleSlides(made) {
    const last = Math.max(0, ...made.flatMap((s) => (s.elements || []).flatMap((e) => (e.type === "bible" ? (e.content?.verses || []).map((v) => v.verse) : []))));
    if (last < sc.verse_end) checks.push(`성경 본문: ${sc.chapter}장 ${last}절까지만 들어갔습니다(${sc.verse_end}절까지 요청) — 나머지를 더해 주세요`);
    else if (/:\s*\d+\s*[-~–]\s*\d+\s*:/.test(sc.ref_text || "")) checks.push(`성경 본문: 주보는 "${sc.ref_text}"인데 ${sc.chapter}장 ${last}절까지만 들어갔습니다 — 다음 장을 더해 주세요`);
    return made;
  }

  // 회개기도 다음 주제찬양(한 해 내내 같은 곡) — 라이브러리 항목의 모든 장
  function themePraise() {
    const want = spec.theme_praise;
    if (!want?.title) { miss("theme_praise", "회개기도 다음 주제찬양 — 곡 이름을 받지 못했습니다", "song"); return []; }
    const hits = findSongItems(db, want.title);
    if (hits.length !== 1) {
      not_in_library.push({ where: "주제찬양", number: null, title: want.title, used: "none" });
      miss("theme_praise", `회개기도 다음 주제찬양 "${want.title}" — 라이브러리에서 ${hits.length ? `${hits.length}개가 걸려 고르지 못했습니다` : "찾지 못했습니다"}`, "song");
      return [];
    }
    if (want.pages && hits[0].urls.length !== want.pages) checks.push(`주제찬양 "${want.title}": ${want.pages}장이어야 하는데 라이브러리에는 ${hits[0].urls.length}장입니다`);
    return pageSlides(hits[0].urls);
  }

  return { slides: out, fromBase, order, edits, announcements, missing, not_in_library, checks, warnings, removed: dropped.length };
}

// 장절 표기를 안 준 때 — "요한복음 3:16-18"
function refOf(db, { book, chapter, verse_start: a, verse_end: b }) {
  const name = db.query("SELECT name FROM bible_books WHERE name = ? OR short_name = ?").get(book, book)?.name ?? book;
  return `${name} ${chapter}:${a}${b !== a ? `-${b}` : ""}`;
}

// 교독문 — 마지막 "다같이" 한 단락만 있는 장은 인도자/회중 요소만으로는 빈 화면이 된다 → 그 장은 요소 하나를 "다같이"로.
function readingSlides(db, number) {
  return templateSlides(db, "builtin-reading", toolParams("add_reading_slides", { number })).map((s) => {
    const body = (s.elements || []).filter((e) => e.type === "reading" && e.field !== "title");
    const roles = new Set(body.flatMap((e) => (e.content?.segments || []).map((x) => x.role)));
    const split = body.length && body.every((e) => ["leader", "congregation", "unison"].includes(e.field));
    if (!split || [...roles].every((r) => body.some((e) => e.field === r))) return s;
    const src = body.find((e) => e.field === "congregation") || body[0];
    const only = roles.size === 1;   // "다같이"만 있는 장 — 두 칸을 합친 자리에 하나만
    const top = Math.min(...body.map((e) => e.y)), bottom = Math.max(...body.map((e) => e.y + e.h));
    if (!only) return s;
    return { ...s, elements: [...s.elements.filter((e) => !body.includes(e)), { ...src, field: "unison", y: top, h: bottom - top }] };
  });
}

// 교회소식 — Base의 글 광고·그림 광고 장을 본뜬다. 글과 그림이 같이 있으면 **두 장**(글 → 그림): 그림 서식엔 글자 칸이 없다.
function announcementSlides(samples, list) {
  const visible = samples.filter((s) => !s.hidden);
  const textOf = visible.find((s) => has(s, "text") && !has(s, "image")) || visible.find((s) => has(s, "text"));
  const imageOf = visible.find((s) => has(s, "image"));
  const slides = [], names = [];
  const shapes = (src) => structuredClone((src?.elements || []).filter((e) => e.type !== "text" && e.type !== "image"));
  for (const a of list) {
    if (a.text) {
      if (!textOf) throw new Error(`Base의 교회소식 뒤에 본뜰 글 광고 장이 없습니다 — ${BASE_BROKEN}`);
      const el = structuredClone(textOf.elements.find((e) => e.type === "text"));
      setText(el, a.text, "광고");
      slides.push({ background: null, elements: [...shapes(textOf), el] });
    }
    if (a.image) {
      const src = imageOf?.elements.find((e) => e.type === "image");
      const el = src ? { ...structuredClone(src), url: a.image } : { type: "image", x: 0.06, y: 0.09, w: 0.88, h: 0.82, fit: "contain", url: a.image };
      slides.push({ background: null, elements: [...shapes(imageOf || textOf), el] });
    }
    if (a.text || a.image) names.push((a.text || "(이미지)").split("\n")[0].slice(0, 40));
  }
  return { slides, names };
}
