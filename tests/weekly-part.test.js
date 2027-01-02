// 2027 순서 — build_weekly_service(part: 1 | 2). 합성 데이터만. 라이브러리 표는 클라우드와 같은 SQL로 시험 DB에 만든다.
import { test, expect, describe, beforeEach, afterAll } from "bun:test";
import { setup, rejects } from "./_setup.js";
import { LIBRARY_SQL } from "../cloud/src/library.js";
import { versePages } from "../core/lib/library-pages.js";
import { PART_ORDER } from "../core/tools/weekly-part.js";
import { PART_BASE, THEME_TITLE, insertContent, insertPartBase, insertLibraryItem, partBaseSlides, partSpec } from "./fixtures/weekly-fixture.js";

const { db, reg, rt } = await setup();
insertContent(db);
await rt.storage.put("uploads/synthetic-table.png", new Uint8Array([1]));
const BOT = { kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp" };
const call = (name, args = {}, actor = null) => reg.execute(name, args, reg.makeCtx({ actor }));
const build = (part, spec = partSpec(), more = {}) => call("build_weekly_service", { spec, part, base_service_id: PART_BASE[part], ...more }, BOT);
const slidesOf = async (id) => (await call("get_service", { service_id: id })).slides;
const totals = () => ["services", "slides", "service_snapshots"].map((t) => db.get(`SELECT COUNT(*) AS n FROM ${t}`).n);

const big = (s) => s.elements.find((e) => e.type === "text" && e.align === "center" && e.size >= 7)?.text.replace(/\s+/g, "") ?? null;
// 한 장을 짧게: 순서 제목 · 그림 이름 · 가사 · 빈 장
const brief = (s) => (s.hidden ? "숨김 " : "") + (big(s) ?? (s.elements.length === 0 ? (s.background?.type === "video" ? "표지영상" : "빈장")
  : s.elements.map((e) => (e.type === "image" ? e.url.replace("/uploads/", "").replace(/\.\w+$/, "") : e.type === "text" ? e.text.split("\n")[0] : e.type === "shape" ? null : e.type)).filter(Boolean).join("+")));
const capsOf = (slides, title, nth = 0) => slides.filter((s) => big(s) === title)[nth].elements.filter((e) => e.type === "text").slice(1).map((e) => e.text);

beforeEach(() => {
  db.run("DELETE FROM services"); db.run("DELETE FROM service_snapshots");
  db.exec("DROP TABLE IF EXISTS library_items"); db.exec(LIBRARY_SQL);
  insertLibraryItem(db, "901장", "찬송가", 2, "h901");
  insertLibraryItem(db, "904장", "찬송가", 3, "h904");       // 904장은 3절 → 절마다 한 장
  insertLibraryItem(db, `합성 첫 줄 (${THEME_TITLE})`, "찬양", 12, "theme");
  insertLibraryItem(db, `${THEME_TITLE} 다른 편곡 모음`, "찬양", 3, "other");   // 제목에 들어 있어도 그 곡이 아니다
  insertPartBase(db, 1); insertPartBase(db, 2);
});
afterAll(() => { db.exec("DROP TABLE IF EXISTS library_items"); db.run("DELETE FROM services"); db.run("DELETE FROM service_snapshots"); });

const ann = ["합성 광고 하나", "합성 광고 둘", "synthetic-table"];
const people = ["숨김 새가족", "숨김 합성 새가족 이름"];

describe("순서와 내용", () => {
  test("1부: 정한 순서 그대로 — 지난 곡·숨긴 옛 순서는 하나도 안 따라온다", async () => {
    const r = await build(1);
    expect(r).toMatchObject({ part: 1, status: "created", title: "2030-03-03 주일 1부예배", date: "2030-03-03" });
    const s = await slidesOf(r.service_id);
    expect(s.map(brief)).toEqual(["표지영상", "입례찬양", "신앙고백", "합성 고백 1", "합성 고백 2", "찬양", "기도", "교회소식", ...ann, ...people,
      "성경봉독", "bible+bible", "bible+bible", "봉헌기도", "말씀선포", "찬양", "합심기도", "축도", "synthetic-closing"]);
    expect(JSON.stringify(s)).not.toMatch(/지난|stale/);
    expect(capsOf(s, "기도")).toEqual(["합성 기도 일"]);
    expect(capsOf(s, "입례찬양")).toEqual(["다 같 이", "합성 부제 입례"]);
    expect([capsOf(s, "찬양", 0)[1], capsOf(s, "찬양", 1)[1]]).toEqual(["합성 새 부제 가", "합성 새 부제 나"]);
    expect(capsOf(s, "말씀선포")).toEqual(["\"합성 설교 제목\"", "합성서 1:3-4\n합성 설교자", "2030年 3月 3日"]);
    const svc = await call("get_service", { service_id: r.service_id });
    expect(svc).toMatchObject({ worship_part: "1부", theme_id: "black", transition: "none", created_by: "bot:weekly-bulletin" });
    expect(r.missing.map((m) => m.key)).toEqual(["praise_entrance", "praise_main", "praise_response"]);
    expect([r.not_in_library, r.checks, r.warnings]).toEqual([[], [], []]);
    expect(r.order.map((o) => o.label)).toEqual(["표지", ...PART_ORDER[1], "마지막 그림"]);
  });

  test("2부: 찬송·주제찬양은 라이브러리 그림, 없는 찬송만 가사(보고에 적는다)", async () => {
    const r = await build(2);
    const s = await slidesOf(r.service_id);
    const names = s.map(brief);
    const theme = Array.from({ length: 12 }, (_, i) => `lib-theme-${i + 1}`);
    const at = (x) => names.indexOf(x);
    expect(names.slice(0, 17)).toEqual(["표지영상", "회개기도", ...theme, "묵도", "찬송901장", "lib-h901-1"]);
    expect(names.slice(at("교독문") + 1, at("신앙고백")).every((x) => x.startsWith("reading"))).toBe(true);
    const lyrics = s.slice(at("찬송902장") + 1, at("기도"));
    expect(lyrics.length).toBeGreaterThan(1);
    expect(lyrics.every((x) => x.elements.length === 1 && x.elements[0].type === "hymn" && x.elements[0].field === "lyrics" && x.background.value === "#000000")).toBe(true);
    expect(r.not_in_library).toEqual([{ where: "찬송 2", number: 902, title: "합성 찬송 902", used: "lyrics" }]);
    expect(names.slice(at("기도"))).toEqual(["기도", "헌금봉헌", "헌금기도", "교회소식", ...ann, ...people, "성경봉독", "bible+bible", "bible+bible",
      "찬양", "빈장", "빈장", "기도", "말씀선포", "기도", "성도의교제", "주제찬송", "lib-h904-1", "축도", "synthetic-closing"]);
    expect(JSON.stringify(s)).not.toMatch(/지난|stale/);
    expect(s.filter((x) => x.hidden).length).toBe(2);
    expect([capsOf(s, "기도"), capsOf(s, "헌금봉헌"), capsOf(s, "찬양")]).toEqual([["합성 기도 이"], ["합성 봉헌 이"], ["합성 찬양대", "\"합성 새 찬양\""]]);
    expect(capsOf(s, "주제찬송")[1]).toBe("904장 1절 “합성 찬송 904”");
    expect(s[at("찬양") + 1].background).toEqual({ type: "color", value: "#00c800" });
    // 라이브러리 장 = add_library_slides와 같은 모양
    expect({ background: s[2].background, elements: s[2].elements }).toEqual({ background: { type: "color", value: "#000000" },
      elements: [{ type: "image", x: 0, y: 0, w: 1, h: 1, fit: "contain", url: "/uploads/lib-theme-1.webp" }] });
    expect(r.missing.map((m) => m.key)).toEqual(["praise_pre", "choir_lyrics"]);
  });

  test("찬송 제목의 0 채움(6장 = 06장 = 006장), 다른 분류는 안 본다", async () => {
    db.run("INSERT OR REPLACE INTO hymns (number, title) VALUES (7, '합성 일곱')");
    insertLibraryItem(db, "007장", "찬송가", 2, "h7"); insertLibraryItem(db, "902장", "기타", 2, "wrong");
    const s = await slidesOf((await build(2, { ...partSpec(), hymn1: { number: 7, title: "합성 일곱" } })).service_id);
    expect(s.map(brief)).toContain("lib-h7-2");
    expect(JSON.stringify(s)).not.toContain("lib-wrong");
    db.run("DELETE FROM hymns WHERE number = 7");
  });

  test("설치판처럼 라이브러리 표가 없으면 찬송은 가사, 주제찬양은 빈자리로 알린다", async () => {
    db.exec("DROP TABLE library_items");
    const r = await build(2, partSpec(), { dry_run: true });
    expect(r.not_in_library.map((x) => [x.where, x.used])).toEqual([["주제찬양", "none"], ["찬송 1", "lyrics"], ["찬송 2", "lyrics"], ["주제찬송", "lyrics"]]);
    expect(r.missing.map((m) => m.key)).toContain("theme_praise");
  });

  test("같은 이름의 주제찬양이 둘이면 고르지 않고 알린다 · 장 수가 다르면 확인 요청", async () => {
    const odd = await build(2, { ...partSpec(), theme_praise: { title: THEME_TITLE, pages: 11 } }, { dry_run: true });
    expect(odd.checks.join()).toContain("11장이어야");
    insertLibraryItem(db, THEME_TITLE, "찬양", 4, "twin");
    const r = await build(2, partSpec(), { dry_run: true });
    expect(r.missing.find((m) => m.key === "theme_praise").label).toContain("2개");
    expect(r.order.find((o) => o.label === "회개기도").slides).toBe(1);
  });

  test("절 → 장", () => {
    expect(versePages(3, 3, [1])).toEqual({ pages: [1], check: null });
    expect(versePages(6, 3, [2])).toMatchObject({ pages: [3, 4], check: expect.stringContaining("확인") });
    expect(versePages(5, 3, [1])).toMatchObject({ pages: [1, 2, 3, 4, 5], check: expect.stringContaining("모두") });
    expect(versePages(3, 3, [4]).pages).toEqual([1, 2, 3]);
    expect(versePages(3, 3, [])).toEqual({ pages: [1, 2, 3], check: null });
    expect(versePages(2, 0, [1]).pages).toEqual([1, 2]);
  });

  test("주보에 없는 항목: 옛 글을 지우고 보고에만 적는다", async () => {
    const spec = { date: "2030-03-03", scripture: partSpec().scripture, sermon: partSpec().sermon };
    const two = await build(2, spec), one = await build(1, spec);
    for (const r of [one, two]) {
      const text = JSON.stringify(await slidesOf(r.service_id));
      expect(text).not.toMatch(/지난|stale|TODO|미정|없음/);
    }
    const s = await slidesOf(two.service_id);
    expect([capsOf(s, "기도"), capsOf(s, "헌금봉헌"), capsOf(s, "찬양"), capsOf(s, "찬송"), capsOf(s, "교독문"), capsOf(s, "주제찬송")])
      .toEqual([[], [], [], ["다 같 이"], ["인도자와 회중"], ["다 같 이"]]);
    expect(two.missing.map((m) => m.key).sort()).toEqual(["announcements", "choir_lyrics", "choir_song", "choir_team", "hymn1", "hymn1_title", "hymn2", "hymn2_title",
      "offering", "praise_pre", "prayer", "reading", "theme_hymn", "theme_hymn_title", "theme_praise"]);
    expect(one.missing.map((m) => m.key)).toContain("prayer");
  });

  test("없는 찬송 번호 · 번호 없는 곡은 빈자리로 알린다, 번호와 제목이 안 맞으면 확인 요청", async () => {
    const r = await build(2, { ...partSpec(), hymn1: { number: 999, title: "없는 곡" }, hymn2: { title: "번호 없는 곡" }, theme_hymn: { number: 904, title: "전혀 다른 제목" } }, { dry_run: true });
    expect(r.missing.map((m) => m.key)).toEqual(expect.arrayContaining(["hymn1", "hymn2"]));
    expect(r.not_in_library).toEqual([{ where: "찬송 1", number: 999, title: "없는 곡", used: "none" }]);
    expect(r.checks.join()).toContain("번호를 확인");
  });

  test("1부만 다른 성경·말씀(part1)은 1부에만 · 설교자가 다르면 봉헌기도·축도 확인 요청", async () => {
    const spec = { ...partSpec(), part1: { praise: ["가", "나"], scripture: { ...partSpec().scripture, chapter: 2, ref_text: "합성서 2:3-4" }, sermon: { title: "일부 설교", preacher: "다른 설교자" } } };
    const one = await build(1, spec), two = await build(2, spec);
    expect(capsOf(await slidesOf(one.service_id), "말씀선포").slice(0, 2)).toEqual(["\"일부 설교\"", "합성서 2:3-4\n다른 설교자"]);
    expect(capsOf(await slidesOf(two.service_id), "말씀선포")[1]).toBe("합성서 1:3-4\n합성 설교자");
    expect(one.checks.length).toBe(2);
    expect(two.checks).toEqual([]);
  });

  test("주보에 안 적힌 제목·쪽수·설교자가 있어도 만들어지고 빠진 것은 보고에", async () => {
    const { ref_text, page_text, ...sc } = partSpec().scripture;
    const spec = { ...partSpec(), hymn1: { number: 901 }, reading: { number: 901 }, scripture: sc, sermon: { preacher: "손님 설교자" } };
    const one = await build(1, spec), two = await build(2, spec), s = await slidesOf(two.service_id);
    expect(one.missing.map((m) => m.key)).toEqual(expect.arrayContaining(["sermon_title", "scripture_page"]));
    expect(two.missing.map((m) => m.key)).toEqual(expect.arrayContaining(["sermon_title", "scripture_page", "hymn1_title", "reading_title"]));
    expect(capsOf(s, "말씀선포")[0]).toBe("합성서 1:3-4\n손님 설교자");
    expect([capsOf(s, "성경봉독"), capsOf(s, "교독문")[1]]).toEqual([["합성서 1:3-4"], "901."]);
    db.run("DELETE FROM services WHERE date = '2030-03-03'");
    const bare = [await build(1, { date: "2030-03-03" }), await build(2, { date: "2030-03-03" })];
    for (const r of bare) {
      expect(JSON.stringify(await slidesOf(r.service_id))).not.toMatch(/지난|stale|undefined|null장|NaN/);
      expect(r.missing.map((m) => m.key)).toEqual(expect.arrayContaining(["scripture", "sermon_title", "sermon_lines"]));
    }
  });

  test("본문이 다음 장으로 넘어가거나 끝 절이 없으면 확인 요청 · 1부 본문만 다르면 2부 표기를 물려받지 않는다", async () => {
    const sc = partSpec().scripture, go = (x) => build(2, { ...partSpec(), scripture: { ...sc, ...x } }, { dry_run: true });
    expect((await go({})).checks).toEqual([]);
    expect((await go({ verse_end: 99 })).checks.join()).toContain("절까지만");
    expect((await go({ ref_text: "합성서 1:3-2:4" })).checks.join()).toContain("다음 장을");
    const one = await build(1, { ...partSpec(), part1: { praise: ["가", "나"], scripture: { chapter: 2 } } });
    expect(capsOf(await slidesOf(one.service_id), "성경봉독")).toEqual(["합성서 2:3-4"]);
  });

  test("1부 찬양 부제를 못 읽으면 확인 요청 · 찬양대 빈 장은 적어도 둘", async () => {
    expect((await build(1, { ...partSpec(), part1: undefined }, { dry_run: true })).checks.filter((c) => c.includes("부제")).length).toBe(2);
    insertPartBase(db, 2, { slides: partBaseSlides(2).filter((s) => !(s.background?.value === "#00c800" && !s.elements.length)) });
    const s = await slidesOf((await build(2)).service_id);
    expect(s.filter((x) => !x.elements.length && x.background?.type === "color").length).toBe(2);
  });

  test("교독문 마지막 '다같이' 장이 비지 않는다(인도자/회중 두 칸 템플릿)", async () => {
    const before = db.get("SELECT spec FROM templates WHERE id = 'builtin-reading'").spec;
    const el = (field, y) => ({ type: "reading", field, x: 0.13, y, w: 0.74, h: 0.34, size: 4, color: field === "leader" ? "#efe6a1" : "#f2f2f2" });
    db.run("UPDATE templates SET spec = ? WHERE id = 'builtin-reading'", JSON.stringify({ background: null, elements: [el("leader", 0.14), el("congregation", 0.52)] }));
    try {
      const spec = { ...partSpec(), reading: { number: 903, title: "합성 교독 903" } };   // 마지막 단락 = unison
      const s = (await slidesOf((await build(2, spec)).service_id)).filter((x) => x.elements.some((e) => e.type === "reading"));
      const last = s[s.length - 1];
      expect(last.elements.map((e) => [e.field, e.y, +e.h.toFixed(2)])).toEqual([["unison", 0.14, 0.72]]);
      expect(s[0].elements.map((e) => e.field)).toEqual(["leader", "congregation"]);
    } finally { db.run("UPDATE templates SET spec = ? WHERE id = 'builtin-reading'", before); }
  });
});

describe("다시 돌리기 · 안전", () => {
  test("같은 날짜·같은 부는 하나만 — 사람이 고친 예배를 건드리지 않고 지금 빈자리를 알려 준다", async () => {
    const a = await build(1);
    const at = a.slots[0];
    await call("add_image_slides", { service_id: a.service_id, urls: ["/uploads/synthetic-table.png"], position: at.position_now });
    const before = [totals(), JSON.stringify(await slidesOf(a.service_id))];
    const b = await build(1, { ...partSpec(), prayer: { part1: "바뀐 이름" } });
    expect(b).toMatchObject({ status: "exists", service_id: a.service_id });
    expect([totals(), JSON.stringify(await slidesOf(a.service_id))]).toEqual(before);
    expect(b.missing.map((m) => m.key)).toEqual(["praise_main", "praise_response"]);
    // 다른 부는 따로 만들어진다
    expect((await build(2)).status).toBe("created");
  });

  test("제목·날짜를 바꿔도 알아보고, 지우면 다시 만든다 · 사람이 만든 예배도 알아본다", async () => {
    const a = await build(2);
    await call("update_service", { service_id: a.service_id, fields: { title: "이름 바꿈", date: "2030-03-04" } });
    expect(await build(2)).toMatchObject({ status: "exists", service_id: a.service_id, title: "이름 바꿈", not_in_library: [{ number: 902, used: "lyrics" }] });
    await call("delete_service", { service_id: a.service_id });
    const h = await call("create_service", { title: "3월 3일 주일 2부 예배", date: "2030-03-03", worship_part: "2부" });
    const r = await build(2);
    expect(r).toMatchObject({ status: "exists", service_id: h.service_id });
    expect(r.slots.every((s) => s.filled === null)).toBe(true);
    expect((await build(1)).status).toBe("created");
    expect((await build(2, partSpec("2030-03-10"))).status).toBe("created");
  });

  test("dry_run은 아무것도 안 쓰고, 이미 있어도 계획을 보여 준다", async () => {
    const before = totals();
    const d = await build(1, partSpec(), { dry_run: true });
    expect(totals()).toEqual(before);
    expect(d).toMatchObject({ status: "planned", service_id: null, existing: null });
    const r = await build(1);
    expect(r.total).toBe(d.total);
    expect(await build(1, partSpec(), { dry_run: true })).toMatchObject({ status: "planned", total: d.total, existing: { service_id: r.service_id } });
  });

  test("이미지 확인을 기다리는 사이 다른 실행이 만들면 하나만 남는다", async () => {
    const [a, b] = await Promise.all([build(1), build(1)]);
    expect([a.status, b.status].sort()).toEqual(["created", "exists"]);
    expect(a.service_id).toBe(b.service_id);
  });

  test("쓰다 실패하면 예배도 스냅샷도 안 남는다", async () => {
    const before = totals();
    db.run("CREATE TEMP TRIGGER zz_part BEFORE INSERT ON service_snapshots BEGIN SELECT RAISE(ABORT, 'zz part'); END");
    try { expect((await rejects(build(1))).message).toContain("zz part"); } finally { db.run("DROP TRIGGER zz_part"); }
    expect(totals()).toEqual(before);
  });

  test("slots: 앞자리에 곡을 먼저 넣어도 before_slide_id 바로 앞에 들어간다", async () => {
    const r = await build(1);
    for (const slot of r.slots) {
      const now = (await slidesOf(r.service_id)).findIndex((s) => s.id === slot.before_slide_id);
      await call("add_image_slides", { service_id: r.service_id, urls: ["/uploads/synthetic-table.png", "/uploads/synthetic-table.png"], position: now });
    }
    const names = (await slidesOf(r.service_id)).map((s) => brief(s));
    for (const [title, next] of [["입례찬양", "신앙고백"], ["찬양", "기도"]]) {
      expect(names.slice(names.indexOf(title), names.indexOf(title) + 4)).toEqual([title, "synthetic-table", "synthetic-table", next]);
    }
    expect((await build(1)).missing).toEqual([]);
    const two = await build(2);
    const s2 = await slidesOf(two.service_id);
    const lyr = two.slots.find((s) => s.key === "choir_lyrics");
    expect(s2.find((s) => s.id === lyr.before_slide_id).elements).toEqual([]);   // 마지막 빈 초록 장 앞
    expect(big(s2[lyr.position_now + 1])).toBe("기도");
    expect(two.slots.find((s) => s.key === "praise_pre")).toMatchObject({ position_now: 1, filled: false });
  });

  test("Base가 정한 순서와 다르면 아무것도 안 만들고 두 순서를 보여 준다", async () => {
    const cases = {
      "순서와 다릅니다": [partBaseSlides(1).filter((s) => big(s) !== "합심기도"), partBaseSlides(2)],
      "표지가 아닙니다": [partBaseSlides(1).slice(1)],
      "마지막 그림이 없습니다": [partBaseSlides(1).slice(0, -1)],
      "본문 장이 없습니다": [partBaseSlides(1).filter((s) => !JSON.stringify(s).includes("합성 고백"))],
    };
    for (const [why, bases] of Object.entries(cases)) for (const slides of bases) {
      insertPartBase(db, 1, { slides });
      const before = totals();
      expect((await rejects(build(1))).message).toContain(why);
      expect(totals()).toEqual(before);
    }
    expect((await rejects(build(1, partSpec(), { base_service_id: undefined }))).message).toContain("1부 Base");
  });

  test("Base 제목에 Base가 없으면 알린다 · 버린 곡에 걸린 소리는 안 따라온다", async () => {
    insertPartBase(db, 1, { title: "합성 일부", tracks: (sid) => [
      { id: "a", name: "지난 곡 소리", url: "/uploads/a.mp3", start_slide_id: sid(2), end_slide_id: sid(3) },
      { id: "b", name: "표지 소리", url: "/uploads/b.mp3", start_slide_id: sid(0), end_slide_id: sid(0) }] });
    const r = await build(1);
    expect(r.warnings.join()).toContain("표지 영상이 자동 정리에서");
    expect((await call("get_service", { service_id: r.service_id })).tracks.map((t) => t.name)).toEqual(["표지 소리"]);
  });

  test("소리의 끝 장이 버려지면 남은 앞 장에서 끝낸다(예배 끝까지 나지 않게) · 알린다", async () => {
    insertPartBase(db, 1, { tracks: (sid) => [{ id: "a", name: "합성 소리", url: "/uploads/a.mp3", start_slide_id: sid(0), end_slide_id: sid(3) }] });   // 표지 ~ 지난 곡
    const r = await build(1), svc = await call("get_service", { service_id: r.service_id });
    expect([svc.tracks[0].start_slide_id, svc.tracks[0].end_slide_id]).toEqual([svc.slides[0].id, svc.slides[1].id]);
    expect(r.checks.join()).toContain("합성 소리");
  });

  describe("기간 표지", () => {
    const cover = { video: "/uploads/period-cover.mp4", closing: "/uploads/period-still.png" };
    beforeEach(async () => { for (const u of Object.values(cover)) await rt.storage.put(u.slice(1), new Uint8Array([1])); });

    test("첫 장은 그 영상만(전체 화면 · 반복 · 음소거 · 어둡게 0 · 요소 없음), 마지막 장은 그 그림 — 두 부 모두", async () => {
      for (const part of [1, 2]) {
        // Base 표지 위에 글자가 있어도 기간 표지에는 따라오지 않는다
        insertPartBase(db, part, { slides: partBaseSlides(part).map((x, i) => (i ? x : { ...x, elements: [{ type: "text", x: 0.1, y: 0.1, w: 0.5, h: 0.1, size: 3, text: "합성 표지 글" }] })) });
        const r = await build(part, partSpec(), { cover }), s = await slidesOf(r.service_id);
        expect(s[0]).toMatchObject({ background: { type: "video", url: cover.video, fit: "cover", loop: true, muted: true, overlay_dim: 0 }, elements: [], hidden: 0 });
        expect(s.at(-1).elements).toEqual([{ type: "image", x: 0, y: 0, w: 1, h: 1, fit: "contain", url: cover.closing }]);
        expect([r.cover, JSON.stringify(s).includes("synthetic-cover")]).toEqual([{ video: true, closing: true }, false]);
        // Base는 그대로
        expect((await slidesOf(PART_BASE[part]))[0].background.url).toBe("/uploads/synthetic-cover.mp4");
      }
    });

    test("저장소에 없거나 · 주소가 이상하거나 · 저장소가 실패하거나 · 하나만 주면 그것만 Base의 것", async () => {
      const head = rt.storage.head;
      const cases = [[{ ...cover, video: "/uploads/gone.mp4" }, [false, true]], [{ video: cover.closing, closing: cover.video }, [false, false]],
        [{ video: "https://example.org/a.mp4" }, [false, false]], [{ video: cover.video }, [true, false]], [{}, [false, false]]];
      for (const [c, want] of cases) {
        const r = await build(1, partSpec(), { cover: c }), s = await slidesOf(r.service_id);
        expect([r.status, r.cover.video, r.cover.closing]).toEqual(["created", ...want]);
        expect([s[0].background.url === cover.video, s.at(-1).elements[0].url === cover.closing]).toEqual(want);
        await call("delete_service", { service_id: r.service_id });
      }
      rt.storage.head = async (k) => { if (k.includes("period")) throw new Error("합성 저장소 오류"); return head.call(rt.storage, k); };
      try { expect(await build(1, partSpec(), { cover })).toMatchObject({ status: "created", cover: { video: false, closing: false } }); } finally { rt.storage.head = head; }
    });

    test("이미 있는 예배의 표지는 바꾸지 않고, 정한 것과 같은지만 알려 준다", async () => {
      const first = await build(1, partSpec(), { cover });
      expect((await build(1, partSpec(), { cover })).cover).toEqual({ video: true, closing: true });
      const s = await slidesOf(first.service_id);
      await call("set_slide_background", { slide_id: s[0].id, background: { type: "color", value: "#123456" } });
      const again = await build(1, partSpec(), { cover });
      expect(again).toMatchObject({ status: "exists", service_id: first.service_id, cover: { video: false, closing: true } });
      expect((await slidesOf(first.service_id))[0].background).toEqual({ type: "color", value: "#123456" });
    });
  });

  test("사람이 지은 제목: 어순이 달라도 알아보고, 다른 모임의 1부는 아니다", async () => {
    const other = (await call("create_service", { title: "어린이부 1부예배", date: "2030-03-03", worship_part: "1부" })).service_id;
    const mine = (await call("create_service", { title: "주일예배 1부", date: "2030-03-03", worship_part: "1부" })).service_id;
    expect(await build(1)).toMatchObject({ status: "exists", service_id: mine, by_tool: false });
    await call("delete_service", { service_id: mine });
    const r = await build(1);
    expect([r.status, r.service_id === other]).toEqual(["created", false]);
    expect((await build(1)).by_tool).toBe(true);
  });

  test("part 없이 부르면 예전처럼 hymn1·hymn2·reading이 필요하다 · 검토자는 못 부른다", async () => {
    const spec = { date: "2030-03-03", scripture: partSpec().scripture, sermon: partSpec().sermon };
    const bad = await rejects(call("build_weekly_service", { spec, base_service_id: PART_BASE[1] }));
    expect([bad.code, bad.message.includes("$.spec.hymn1: required")]).toEqual(["INVALID_INPUT", true]);
    const noTitle = { ...partSpec(), sermon: { preacher: "합성" } };
    expect((await rejects(call("build_weekly_service", { spec: noTitle, base_service_id: PART_BASE[1] }))).message).toContain("$.spec.sermon.title: required");
    expect((await rejects(call("build_weekly_service", { spec, part: 1, base_service_id: PART_BASE[1] }, { kind: "user", id: "r@example.org", role: "reviewer" }))).code).toBe("FORBIDDEN");
  });
});
