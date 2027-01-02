// 주보 스펙 → 그 주 예배 순서 (설계 3.7.6 ①, 7.1 ④⑨). scripts/build-weekly-service.js를 Registry 도구로 올렸다.
//
// 왜 도구로: 스크립트는 CLI를 **매번 새 bun 프로세스로** 70~110번 불렀고, 중간에 실패하면 반쯤 만든 예배가
// 남았다. 클라우드에서는 CLI가 없으므로 같은 일을 MCP 도구 하나로 해야 한다. 이제
//   ① Base를 읽어 **메모리에서** 최종 예배(슬라이드 목록)를 다 조립하고
//   ② 스냅샷(Base) + 새 예배 + 슬라이드를 **한 트랜잭션**으로 쓴다 — 실패하면 아무것도 남지 않는다.
// dry_run은 ①까지만 하고 바뀔 내용과 "손대지 않음" 목록을 돌려준다(쓰기 없음).
//
// 해석(주보 PDF 읽기)은 호출자(LLM)가 하고, 이 도구는 조립만 결정적으로 한다(설계 §0 — 내부 파서 없음).
// 슬라이드는 인덱스가 아니라 **순서 제목 텍스트 + 몇 번째인지**로 찾으므로 Base가 조금 바뀌어도 버틴다.
// 블록(찬송 가사·교독문·성경 본문·광고)은 요소 종류가 아니라 **위치**로 잡는다 — 순서 슬라이드 바로 뒤에
// 이어지는 슬라이드들. 순서 제목 이름("교 독 문", "말씀선포" …)은 이 교회 Base의 것이다.
//
// 찬송은 악보 PPT를 쓰지 않는다(2026-09). 찬송가 DB에서 가사 슬라이드를 만들고 Base의 찬송 가사
// 디자인과 배경(영상)을 그대로 입힌다.
//
// part: 1 | 2를 주면 2027 순서(1부·2부를 따로 — weekly-part.js). 안 주면 아래 통합 순서 그대로다.
//
// 런타임 중립: DB 어댑터·저장소 어댑터만 쓴다(광고 이미지는 이미 올린 url로 받는다).
import { register, execute } from "./registry.js";
import { assetKey } from "../lib/uploads.js";
import { slidesOf, parseTracks, writeService, assertServiceDate, servicePayload } from "./service.tools.js";
import { templateSlides } from "./template.tools.js";
import { takeSnapshot } from "./snapshot.tools.js";
import { isSection, titleOf, setText, captionEls, biggestText, kdate, hymnLabel, toolParams, BASE_BROKEN } from "./weekly-helpers.js";
import { planPart, slotsOf, emptySlots, libraryGaps, findExisting, partReason, partTitle } from "./weekly-part.js";
import { validate } from "../lib/validate.js";

const REQUIRED = ["묵도", "교독문", "신앙고백", "헌금봉헌", "교회소식", "성경봉독", "말씀선포", "축도"];

// ── 조립(쓰기 없음) ─────────────────────────────────────────────────────────────
// base = { service, slides(파싱된 행) }. 반환: 최종 슬라이드 목록과 보고 내용.
function plan(db, base, spec) {
  const slides = base.slides;
  const titles = new Set(slides.map(titleOf).filter(Boolean));
  const missing = REQUIRED.filter((r) => !titles.has(r.replace(/\s+/g, "")));
  if (missing.length) throw new Error(`Base(${base.service.id})에 순서 슬라이드가 없습니다: ${missing.join(", ")} — ${BASE_BROKEN}`);

  const find = (label, nth = 0) => {
    const key = label.replace(/\s+/g, "");
    const hit = slides.filter((s) => titleOf(s) === key)[nth];
    if (!hit) throw new Error(`Base에서 '${label}' ${nth + 1}번째 슬라이드를 못 찾음 — ${BASE_BROKEN}`);
    return hit;
  };
  // 찬송 슬라이드는 제목이 "찬송 NN장"이라 매주 달라진다 → 접두사로 찾는다("주제찬송"은 안 걸린다).
  const findByPrefix = (prefix, nth = 0) => {
    const key = prefix.replace(/\s+/g, "");
    const hit = slides.filter((s) => (titleOf(s) || "").startsWith(key))[nth];
    if (!hit) throw new Error(`Base에서 '${prefix}' ${nth + 1}번째를 못 찾음 — ${BASE_BROKEN}`);
    return hit;
  };
  // 순서 슬라이드 바로 뒤에 이어지는 내용 슬라이드들(다음 순서 슬라이드 전까지).
  const blockAfter = (anchor) => {
    const i = slides.findIndex((s) => s.id === anchor.id);
    const out = [];
    for (let j = i + 1; j < slides.length && !isSection(slides[j]); j++) out.push(slides[j]);
    return out;
  };

  // Base 슬라이드의 사본(내용만). 고친 장은 elements만 바뀐다.
  const work = new Map(slides.map((s) => [s.id, {
    background: s.background ?? null, elements: s.elements || [], transition: s.transition, hidden: s.hidden ? 1 : 0,
  }]));
  const edits = [];
  const edit = (slide, desc, mutate) => {
    const els = structuredClone(slide.elements || []);
    mutate(els);
    work.get(slide.id).elements = els;
    edits.push(desc);
  };

  // ── 텍스트만 바뀌는 순서 슬라이드 ──
  const hymnSlides = [findByPrefix("찬송", 0), findByPrefix("찬송", 1)];
  for (const [i, h] of [spec.hymn1, spec.hymn2].entries()) {
    edit(hymnSlides[i], `${hymnLabel(h)} "${h.title}"`, (els) => {
      const big = biggestText(els, hymnLabel(h));
      setText(big, hymnLabel(h), hymnLabel(h));
      const caps = els.filter((e) => e.type === "text" && e !== big);
      setText(caps[caps.length - 1], `"${h.title}"`, hymnLabel(h));   // 마지막 = 곡 제목
    });
  }
  edit(find("교 독 문"), `교독문 ${spec.reading.number}. ${spec.reading.title}`, (els) => {
    const caps = captionEls(els);
    setText(caps[caps.length - 1], `${spec.reading.number}. ${spec.reading.title}`, "교독문");
  });
  if (spec.prayer) {
    edit(find("기 도", 0), `기도 1부 ${spec.prayer.part1}`, (els) => setText(captionEls(els)[0], spec.prayer.part1, "기도"));
    edit(find("기 도", 1), `기도 2부 ${spec.prayer.part2}`, (els) => setText(captionEls(els)[0], spec.prayer.part2, "기도"));
  }
  if (spec.offering) {
    edit(find("헌금봉헌", 0), `헌금봉헌 1부 ${spec.offering.part1}`, (els) => setText(captionEls(els)[0], spec.offering.part1, "헌금봉헌"));
    edit(find("헌금봉헌", 1), `헌금봉헌 2부 ${spec.offering.part2}`, (els) => setText(captionEls(els)[0], spec.offering.part2, "헌금봉헌"));
  }
  const sc = spec.scripture;
  edit(find("성경봉독"), `성경봉독 ${sc.ref_text}`, (els) => setText(captionEls(els)[0], `${sc.ref_text}\n${sc.page_text}`, "성경봉독"));
  if (spec.choir) {
    for (const [i, c] of [spec.choir.part1, spec.choir.part2].entries()) {
      if (!c) continue;
      edit(find("찬 양", i), `찬양 ${i + 1}부 ${c.team} "${c.song}"`, (els) => {
        const caps = captionEls(els);
        setText(caps[0], c.team, "찬양");
        setText(caps[caps.length - 1], `"${c.song}"`, "찬양");
      });
    }
  }
  edit(find("말씀선포"), `말씀선포 "${spec.sermon.title}"`, (els) => {
    const big = biggestText(els, "말씀선포");
    const rest = els.filter((e) => e.type === "text" && e !== big);
    setText(rest[0], `"${spec.sermon.title}"`, "말씀선포");                        // 설교 제목
    setText(rest[1], `${sc.ref_text}\n${spec.sermon.preacher}`, "말씀선포");       // 본문 + 설교자
    setText(rest[2], kdate(spec.date), "말씀선포");                                // 2026年 8月 2日
  });

  // ── 광고(교회소식) 재구성 ── '교회소식' 순서 슬라이드 바로 뒤 블록을 갈아 끼운다.
  // 이미지 전용 광고에는 text 요소가 없으므로 요소 구성이 아니라 위치로 찾는다.
  const annSlides = blockAfter(find("교회소식"));
  const anns = [];
  const announcements = [];
  if (spec.announcements?.length) {
    const tmplText = annSlides.find((s) => (s.elements || []).some((e) => e.type === "text"));
    const tmplImage = annSlides.find((s) => (s.elements || []).some((e) => e.type === "image"));
    if (!tmplText && !tmplImage) throw new Error("Base에서 광고 슬라이드 서식을 찾지 못했습니다('교회소식' 뒤가 비어 있음).");
    for (const a of spec.announcements) {
      // 이미지가 있는 광고는 이미지용 서식을, 없으면 텍스트용 서식을 본뜬다
      const src = a.image ? tmplImage || tmplText : tmplText || tmplImage;
      const els = structuredClone(src.elements);
      const txt = els.find((e) => e.type === "text");
      if (a.text && txt) setText(txt, a.text, "광고");
      else if (!a.text && txt) els.splice(els.indexOf(txt), 1);
      const img = els.find((e) => e.type === "image");
      if (a.image) {
        if (img) img.url = a.image;
        else els.push({ type: "image", x: 0.06, y: 0.15, w: 0.88, h: 0.82, fit: "contain", url: a.image });
      } else if (img) els.splice(els.indexOf(img), 1);
      anns.push({ background: null, elements: els });   // 새로 만든 장 = 배경 없음(예전 add_slide와 같다)
      announcements.push((a.text || "(이미지)").split("\n")[0].slice(0, 40));
    }
  }

  // ── 매주 새로 만드는 블록: 찬송 가사 · 교독문 · 성경봉독 ──
  const drop = new Set(annSlides.map((s) => s.id));
  const blocks = {};
  const todo = [];
  // Base의 찬송 가사 디자인(글꼴·크기·그림자 등)과 그 장의 배경(영상)을 본떠 새 슬라이드에 입힌다.
  // add_hymn_slides 기본형은 '제목+가사' 2요소에 단색 배경이라 그대로 두면 Base와 안 맞는다.
  let hymnStyle = null, hymnBg = null;
  for (const s of slides) {
    const el = (s.elements || []).find((e) => e.type === "hymn" && e.field === "lyrics");
    if (el) { const { params, content, html, text, ...style } = el; hymnStyle = style; hymnBg = s.background ?? null; break; }
  }
  for (const [key, h] of [["hymn1", spec.hymn1], ["hymn2", spec.hymn2]]) {
    if (!h.number) {   // 번호 없는 곡(복음성가 등)은 찬송가 DB에 없어 자동 생성 불가
      blocks[key] = [];
      todo.push(`${hymnLabel(h)} "${h.title}" — 새찬송가 번호가 아니라 가사 슬라이드를 만들지 못했습니다(수동 입력 필요)`);
      continue;
    }
    let made = templateSlides(db, "builtin-hymn", toolParams("add_hymn_slides", { number: h.number }));
    if (hymnStyle) {
      made = made.map((sl) => {
        const ly = (sl.elements || []).find((e) => e.type === "hymn" && e.field === "lyrics");
        if (!ly) return sl;
        return { ...sl, elements: [{ ...hymnStyle, params: ly.params, content: ly.content }], ...(hymnBg ? { background: hymnBg } : {}) };
      });
    }
    blocks[key] = made;
  }
  blocks.reading = templateSlides(db, "builtin-reading", toolParams("add_reading_slides", { number: spec.reading.number }));
  blocks.bible = templateSlides(db, "builtin-bible", toolParams("add_bible_slides", {
    book: sc.book, chapter: sc.chapter, verse_start: sc.verse_start, verse_end: sc.verse_end, layout: sc.layout || "one-per-verse",
  }));

  // Base에서 딸려온 옛 블록(찬송 가사·교독문·성경 본문) 삭제
  for (const anchor of [hymnSlides[0], find("교 독 문"), hymnSlides[1], find("성경봉독")]) {
    for (const s of blockAfter(anchor)) drop.add(s.id);
  }

  // ── 순서: Base 순서를 따라가되 지운 장은 빼고 새 블록을 끼운다 ──
  const insertAfter = new Map([
    [hymnSlides[0].id, blocks.hymn1],
    [find("교 독 문").id, blocks.reading],
    [hymnSlides[1].id, blocks.hymn2],
    [find("성경봉독").id, blocks.bible],
    [find("교회소식").id, anns],
  ]);
  const out = [];        // 최종 슬라이드(내용)
  const fromBase = [];   // 같은 자리의 Base 슬라이드 id(새로 만든 장은 null) — 사운드 트랙 구간 옮기기용
  for (const s of slides) {
    if (drop.has(s.id)) continue;
    out.push(work.get(s.id)); fromBase.push(s.id);
    for (const n of insertAfter.get(s.id) || []) { out.push(n); fromBase.push(null); }
  }

  // ── 주보로는 알 수 없어 손대지 않은 것 ── Base에 실제로 남아 있는 것만 보고한다.
  if (spec.choir && blockAfter(find("찬 양", 0)).length) {
    todo.push(`찬양대 가사 (${spec.choir.part1?.song ?? "1부"} / ${spec.choir.part2?.song ?? "2부"}) — 크로마키 가사 슬라이드는 지난주 곡 그대로`);
  }
  if (slides.some((s) => titleOf(s) === "새가족")) todo.push("새가족 명단 — 주보에 없음");
  if (blockAfter(find("말씀선포")).some((s) => (s.elements || []).some((e) => e.type === "bible"))) {
    todo.push("설교 인용 성구 — 지난주 설교 것 그대로");
  }

  return {
    slides: out, fromBase, edits, announcements, todo,
    blocks: {
      hymn1: blocks.hymn1.length, hymn2: blocks.hymn2.length, reading: blocks.reading.length,
      bible: blocks.bible.length, announcements: anns.length,
    },
    hymn_design: hymnStyle ? { applied: blocks.hymn1.length + blocks.hymn2.length, background: hymnBg?.type ?? null } : null,
    removed: drop.size,
  };
}

const HYMN = { type: "object", properties: { number: { type: "integer", description: "새찬송가 번호(복음성가 등은 생략)" }, title: { type: "string" } } };
const PAIR = { type: "object", properties: { part1: { type: "string" }, part2: { type: "string" } } };
const SCRIPTURE = {
  book: { type: "string" }, chapter: { type: "integer" }, verse_start: { type: "integer" }, verse_end: { type: "integer" },
  ref_text: { type: "string", description: "예: 요한복음 6:41-59" }, page_text: { type: "string", description: "예: (신약 154쪽)" },
  layout: { type: "string", enum: ["auto", "one-per-verse", "all-in-one"], description: "생략 시 one-per-verse" },
};
const SERMON = { title: { type: "string" }, preacher: { type: "string" } };
const CHOIR = { type: "object", properties: { team: { type: "string" }, song: { type: "string" } } };

// 통합 순서(part 없음)에서만 꼭 있어야 하는 것 — 부마다 만들 때는 주보에 없는 칸을 빼고 부르면 missing으로 알린다.
const need = (...required) => ({ type: "object", properties: {}, required });
const WHOLE_SPEC = { type: "object", properties: { spec: { type: "object", required: ["hymn1", "hymn2", "reading", "scripture", "sermon"], properties: {
  hymn1: need("title"), hymn2: need("title"), reading: need("number", "title"), scripture: need("ref_text", "page_text"), sermon: need("title", "preacher"),
} } } };

// 광고 이미지는 저장소에 있어야 한다 — 실제 실행은 거절, dry_run은 경고만.
async function checkImages(spec, storage, dry_run) {
  const warnings = [];
  for (const [i, a] of (spec.announcements || []).entries()) {
    if (!a.image) continue;
    const key = assetKey(a.image);
    if (key && await storage.head(key)) continue;
    const msg = `광고 ${i + 1}의 이미지가 저장소에 없습니다: ${a.image} — upload_media로 먼저 올리고 그 url을 넣으세요`;
    if (!dry_run) throw new Error(msg);
    warnings.push(msg);
  }
  return warnings;
}

function movedTracks(svc, fromBase) {
  const posOf = new Map(fromBase.map((id, i) => [id, i]).filter(([id]) => id));
  return parseTracks(svc.tracks).map(({ id, start_slide_id, end_slide_id, ...rest }) => ({
    ...rest, start: posOf.get(start_slide_id) ?? null, end: posOf.get(end_slide_id) ?? null,
  }));
}

// 2027 순서 — 한 부의 예배 하나(weekly-part.js). 이미 있으면 만들지 않는다: 토요일 자동 실행이 두 번 돌아도 예배는 하나.
// 끝 장이 버려진 트랙은 그 앞에 남은 마지막 장에서 끝낸다 — 끝이 비면 "예배 끝까지"라 소리가 예배 내내 난다.
function keptTracks(svc, baseSlides, p) {
  const raw = parseTracks(svc.tracks), idx = new Map(baseSlides.map((s, i) => [s.id, i]));
  return movedTracks(svc, p.fromBase).flatMap((t, i) => {
    if (t.start == null) return [];
    const endId = raw[i].end_slide_id;
    if (!endId || t.end != null) return [t];
    if (!idx.has(endId)) return [];   // 끝 장이 Base에도 없다 — 발표에서도 안 나던 트랙
    const end = p.fromBase.findLastIndex((id) => id && idx.get(id) <= idx.get(endId));
    p.checks.push(`소리 "${t.name || "이름 없음"}": Base에서 끝나던 장이 새 예배에 없어 ${end + 1}번째 장에서 끝나게 했습니다 — 확인해 주세요`);
    return [{ ...t, end }];
  });
}

// 기간 표지 — 저장소에 있는 것만 쓴다. 없거나 못 읽으면 null(Base의 것을 그대로 쓰고 결과의 cover로 알린다). 표지 때문에 실패하지 않는다.
async function coverMedia(cover, storage) {
  const usable = async (url, ext) => {
    try { const key = ext.test(url || "") && assetKey(url); return key && await storage.head(key) ? url : null; } catch { return null; }
  };
  const [video, closing] = await Promise.all([usable(cover?.video, /\.mp4$/i), usable(cover?.closing, /\.(png|jpe?g|webp)$/i)]);
  return { video, closing };
}

async function buildPart({ spec, base_service_id, title, part, dry_run, cover }, { db, storage, actor }) {
  if (!base_service_id) throw new Error(`base_service_id가 필요합니다 — ${part}부 Base 예배의 id(통합 순서의 설정 weekly_base_service_id는 쓰지 않습니다)`);
  const { date } = spec;
  const report = (row, more) => {
    const slides = slidesOf(db, row.id), slots = slotsOf(slides, part);
    return { part, dry_run: !!dry_run, service_id: row.id, title: row.title, date: row.date, total: slides.length, slots, ...more(slides, slots) };
  };
  // by_tool: 이 도구가 만든 예배인가(사람이 만든 것이면 부르는 쪽이 이번 스펙의 확인할 것을 붙이지 않는다)
  const existsReport = (row) => report(row, (slides, slots) => ({ status: "exists", by_tool: !!row.by_tool, missing: emptySlots(slots), not_in_library: libraryGaps(slides),
    // 지금 들어 있는 것이 부른 쪽이 정한 것과 같은가(고치지는 않는다)
    ...(cover ? { cover: { video: !!cover.video && slides[0]?.background?.url === cover.video,
      closing: !!cover.closing && !!slides[slides.length - 1]?.elements?.some((e) => e.type === "image" && e.url === cover.closing) } } : {}) }));

  const found = findExisting(db, date, part, base_service_id);
  if (found && !dry_run) return existsReport(found);

  const svc = db.query("SELECT * FROM services WHERE id = ?").get(base_service_id);
  if (!svc) throw new Error(`unknown service: ${base_service_id}`);
  const baseSlides = slidesOf(db, base_service_id);
  const media = await coverMedia(cover, storage);
  const p = planPart(db, { service: svc, slides: baseSlides }, spec, part, media);
  const warnings = [...p.warnings, ...await checkImages(spec, storage, dry_run)];
  // 제목에 Base가 없으면 첫 실행 전까지 자동 정리(v4.51)가 표지 영상을 Base 것으로 알아보지 못한다
  if (!/base/i.test(svc.title)) warnings.push(`Base 예배 제목에 "Base"가 없습니다("${svc.title}") — 표지 영상이 자동 정리에서 지켜지게 제목에 Base를 넣어 주세요`);
  // 곡에 걸린 소리가 표지로 옮겨 오지 않게 — 시작 장이 남은 트랙만
  const tracks = keptTracks(svc, baseSlides, p);
  const meta = {
    title: title || partTitle(date, part), date, worship_part: `${part}부`, theme_id: svc.theme_id,
    theme_overrides: svc.theme_overrides, transition: svc.transition, tracks,
  };
  const plan = {
    base: { service_id: svc.id, title: svc.title }, order: p.order, edits: p.edits, announcements: p.announcements,
    not_in_library: p.not_in_library, checks: p.checks, warnings, removed: p.removed,
    cover: { video: !!media.video, closing: !!media.closing },
  };
  if (dry_run) {
    const slots = slotsOf(p.slides.map((s, i) => ({ ...s, id: `#${i}` })), part)
      .map(({ key, label, filled, position_now }) => ({ key, label, filled, position_now }));
    return { part, status: "planned", dry_run: true, service_id: null, title: meta.title, date, total: p.slides.length, slots,
      missing: [...p.missing, ...emptySlots(slots)], ...plan, existing: found ? { service_id: found.id, title: found.title } : null };
  }
  let made = null, snapshot_id = null, other = null;
  db.transaction(() => {
    // 이미지 확인을 기다리는 사이 다른 실행이 먼저 만들었을 수 있다 — 쓰기와 같은 트랜잭션에서 다시 본다
    other = findExisting(db, date, part, base_service_id);
    if (other) return;
    made = writeService(db, meta, p.slides, actor);
    snapshot_id = takeSnapshot(db, base_service_id, servicePayload(db, base_service_id), { reason: partReason(date, part, made), actor });
  })();
  if (other) return existsReport(other);
  return report({ id: made, title: meta.title, date }, (_s, slots) => ({
    status: "created", missing: [...p.missing, ...emptySlots(slots)], ...plan, snapshot_id,
  }));
}

register({
  name: "build_weekly_service",
  title: "주보로 이번 주 예배 만들기",
  access: "add",
  description: "주보에서 읽은 스펙으로 그 주 예배 순서를 만든다. Base 예배를 본떠 순서 슬라이드의 글자(찬송·교독문·기도·헌금·" +
    "성경봉독·찬양·말씀)를 바꾸고, 광고(교회소식)를 다시 짜고, 찬송 가사·교독문·성경 본문 슬라이드를 새로 만들어 " +
    "Base 디자인을 입힌다. Base 스냅샷과 새 예배를 **한 번에** 쓴다(중간에 실패하면 아무것도 남지 않는다). " +
    "dry_run=true면 쓰지 않고 바뀔 내용·장수·'손대지 않음' 목록만 돌려준다 — 먼저 dry_run으로 확인할 것. " +
    "광고 image는 이미 올린 url(/uploads/…)이다(설치판은 upload_media로 먼저 올린다). " +
    "part: 1 | 2를 주면 2027 순서로 **그 부 예배 하나**를 만든다(base_service_id = 그 부의 Base, 필수). 찬송·주제찬양은 PPT 라이브러리 " +
    "그림으로 넣고(없으면 가사), 주보에 없는 찬양 곡·찬양대 가사는 자리만 비워 결과의 missing·slots로 알려 준다. 그 날짜·그 부 예배가 " +
    "이미 있으면 만들지 않고 status:\"exists\"로 그 예배를 알려 준다(사람이 고친 것을 건드리지 않는다). " +
    "주보 해석은 호출자가 한다 — 이 도구는 조립만 한다. 같은 날짜 예배가 이미 있는지는 list_services로 먼저 확인.",
  input_schema: {
    type: "object",
    properties: {
      spec: {
        type: "object",
        description: "주보 스펙 (예: scripts/spec.example.json 모양)",
        properties: {
          date: { type: "string", description: "YYYY-MM-DD" },
          hymn1: HYMN,
          hymn2: HYMN,
          reading: { type: "object", properties: { number: { type: "integer" }, title: { type: "string" } } },
          prayer: PAIR,
          offering: PAIR,
          scripture: {
            type: "object",
            properties: SCRIPTURE,
            required: ["book", "chapter", "verse_start", "verse_end"],
          },
          choir: { type: "object", properties: { part1: CHOIR, part2: CHOIR } },
          sermon: { type: "object", properties: SERMON },
          theme_hymn: {
            type: "object", description: "(part 2) 주제찬송 — 주보 2부 찬양의 세 번째 줄 \"N장 M절 “제목”\"",
            properties: { number: { type: "integer" }, title: { type: "string" }, verses: { type: "array", items: { type: "integer" }, description: "적힌 절만(없으면 생략 = 전부)" } },
          },
          theme_praise: {
            type: "object", description: "(part 2) 회개기도 다음 주제찬양 — PPT 라이브러리 항목의 모든 장",
            properties: { title: { type: "string" }, pages: { type: "integer", description: "있어야 할 장 수(다르면 알린다)" } },
          },
          part1: {
            type: "object", description: "(part 1) 1부만 다른 것 — 성경·말씀이 2부와 같으면 생략. praise = 찬양 두 곳의 부제(주보에 적힌 글)",
            properties: {
              scripture: { type: "object", properties: SCRIPTURE }, sermon: { type: "object", properties: SERMON },
              praise: { type: "array", items: { type: "string" } },
            },
          },
          announcements: {
            type: "array",
            description: "교회소식 번호 순서 그대로. { text } / { image } / { text, image }",
            items: { type: "object", properties: { text: { type: "string" }, image: { type: "string", description: "이미 올린 url(/uploads/…)" } } },
          },
        },
        required: ["date"],
      },
      base_service_id: { type: "string", description: "본뜰 Base 예배 id. 생략하면 설정 weekly_base_service_id" },
      title: { type: "string", description: "새 예배 제목(생략 시 '<날짜> 주일오전예배')" },
      worship_part: { type: "string", default: "1부", description: "part를 주면 그 부로 정해진다" },
      part: { type: "integer", enum: [1, 2], description: "2027 순서 — 1부 또는 2부 예배 하나. 생략하면 예전 통합 순서" },
      cover: {
        type: "object", description: "(part) 이 기간의 표지 영상 · 마지막 그림 — 이미 올린 url. 없거나 저장소에 없으면 Base의 것을 그대로 쓴다(결과의 cover가 false)",
        properties: { video: { type: "string", description: "/uploads/….mp4 — 첫 장의 배경(전체 화면 · 반복 · 음소거 · 어둡게 없음 · 요소 없음)" },
          closing: { type: "string", description: "/uploads/….png 등 — 축도 뒤 마지막 장" } },
      },
      dry_run: { type: "boolean", default: false, description: "true면 쓰지 않고 계획만 돌려준다" },
    },
    required: ["spec"],
  },
  handler: async ({ spec, base_service_id, title, worship_part, part, dry_run, cover }, ctx) => {
    const { db, storage, actor } = ctx;
    assertServiceDate(spec?.date);
    if (part) return buildPart({ spec, base_service_id, title, part, dry_run, cover }, ctx);
    const { valid, errors } = validate(WHOLE_SPEC, { spec });
    if (!valid) throw Object.assign(new Error(`invalid input for build_weekly_service: ${errors.join("; ")}`), { code: "INVALID_INPUT", errors });
    const baseId = base_service_id || db.query("SELECT value FROM settings WHERE key = 'weekly_base_service_id'").get()?.value;
    if (!baseId) throw new Error("base_service_id가 필요합니다(또는 설정 weekly_base_service_id)");
    const svc = db.query("SELECT * FROM services WHERE id = ?").get(baseId);
    if (!svc) throw new Error(`unknown service: ${baseId}`);
    const base = { service: svc, slides: slidesOf(db, baseId) };
    const name = title || `${spec.date} 주일오전예배`;

    const p = plan(db, base, spec);

    // 광고 이미지는 저장소에 있어야 한다(로컬 경로를 그대로 넣으면 발표 화면에서 깨진다).
    const warnings = await checkImages(spec, storage, dry_run);
    const same = db.query("SELECT id FROM services WHERE title = ?").all(name).map((r) => r.id);
    if (same.length) warnings.push(`같은 제목의 예배가 이미 있습니다: ${same.join(", ")}`);

    const report = {
      dry_run: !!dry_run,
      service_id: null,
      title: name,
      date: spec.date,
      base: { service_id: baseId, title: svc.title, slides: base.slides.length },
      edits: p.edits,
      announcements: p.announcements,
      blocks: p.blocks,
      hymn_design: p.hymn_design,
      removed: p.removed,
      total: p.slides.length,
      todo: p.todo,
      warnings,
      snapshot_id: null,
    };
    if (dry_run) return report;

    // 사운드 트랙 구간: Base 슬라이드에 걸려 있던 것을 새 자리로. 그 장이 지워졌으면 처음/끝으로.
    const tracks = movedTracks(svc, p.fromBase);
    // 스냅샷 payload는 export_service(첨부 제외) — 비동기라 트랜잭션 **앞**에서 만든다(읽기만 한다).
    const payload = await execute("export_service", { service_id: baseId, assets: false }, ctx);
    const meta = {
      title: name, date: spec.date, worship_part, theme_id: svc.theme_id,
      theme_overrides: svc.theme_overrides, transition: svc.transition, tracks,
    };
    let service_id, snapshot_id;
    db.transaction(() => {
      snapshot_id = takeSnapshot(db, baseId, payload, { reason: `build_weekly_service ${spec.date}`, actor });
      service_id = writeService(db, meta, p.slides, actor);
    })();
    return { ...report, service_id, snapshot_id };
  },
});
