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
// 런타임 중립: DB 어댑터·저장소 어댑터만 쓴다(광고 이미지는 이미 올린 url로 받는다).
import { register, execute, get } from "./registry.js";
import { validate } from "../lib/validate.js";
import { assetKey } from "../lib/uploads.js";
import { slidesOf, parseTracks, writeService, assertServiceDate } from "./service.tools.js";
import { templateSlides } from "./template.tools.js";
import { takeSnapshot } from "./snapshot.tools.js";

// 순서(구분) 슬라이드 = 큰 글씨(size ≥ 7) 가운데정렬 텍스트가 있는 장. 가사·본문·광고 등 내용 슬라이드는
// 최대 5 수준이라 확실히 갈린다. 요소 '종류'가 아니라 이 기준이라 악보 이미지 → 가사 같은 구성 변화에도 버틴다.
const SECTION_MIN_SIZE = 7;
const REQUIRED = ["묵도", "교독문", "신앙고백", "헌금봉헌", "교회소식", "성경봉독", "말씀선포", "축도"];

function sectionTitleEl(slide) {
  return (slide.elements || []).find(
    (e) => e.type === "text" && e.text && e.align === "center" && (e.size || 0) >= SECTION_MIN_SIZE
  );
}
const isSection = (slide) => !!sectionTitleEl(slide);
function titleOf(slide) {
  const el = sectionTitleEl(slide);
  return el ? el.text.replace(/\s+/g, "") : null;
}
// 텍스트 교체 시 html(부분 서식)은 지운다 — 렌더러가 html을 우선하기 때문
function setText(el, next, where) {
  if (!el) throw new Error(`'${where}' 슬라이드에서 바꿀 글자 요소를 찾지 못했습니다 — Base 구조가 바뀌었는지 확인하세요.`);
  el.text = next;
  delete el.html;
}
// 슬라이드 안에서 '작은 글씨' 텍스트(=캡션/부제) 요소들
function captionEls(elements) {
  const t = (elements || []).filter((e) => e.type === "text");
  const max = Math.max(...t.map((e) => e.size || 0));
  return t.filter((e) => (e.size || 0) < max);
}
function biggestText(elements, where) {
  const t = (elements || []).filter((e) => e.type === "text");
  if (!t.length) throw new Error(`'${where}' 슬라이드에 글자 요소가 없습니다 — Base 구조가 바뀌었는지 확인하세요.`);
  return t.reduce((a, b) => ((b.size || 0) > (a.size || 0) ? b : a));
}
function kdate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${y}年 ${m}月 ${d}日`;
}
// 순서 슬라이드 제목: 새찬송가면 "찬송 NN장", 번호 없는 곡이면 주보처럼 "찬송"
const hymnLabel = (h) => (h.number ? `찬송 ${h.number}장` : "찬송");
const BASE_BROKEN = "Base 구조가 바뀌었는지 확인하세요(get_service_snapshots로 최근 스냅샷과 비교).";

// 콘텐츠 도구(add_*_slides)가 apply_template에 넘기는 것과 **같은** params — 기본값까지 그 도구의 스키마에서 채운다.
function toolParams(name, args) {
  const { value } = validate(get(name).input_schema, { service_id: "-", ...args });
  const { service_id, ...params } = value;
  return params;
}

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

const HYMN = { type: "object", properties: { number: { type: "integer", description: "새찬송가 번호(복음성가 등은 생략)" }, title: { type: "string" } }, required: ["title"] };
const PAIR = { type: "object", properties: { part1: { type: "string" }, part2: { type: "string" } } };
const CHOIR = { type: "object", properties: { team: { type: "string" }, song: { type: "string" } } };

register({
  name: "build_weekly_service",
  title: "주보로 이번 주 예배 만들기",
  access: "add",
  description: "주보에서 읽은 스펙으로 그 주 예배 순서를 만든다. Base 예배를 본떠 순서 슬라이드의 글자(찬송·교독문·기도·헌금·" +
    "성경봉독·찬양·말씀)를 바꾸고, 광고(교회소식)를 다시 짜고, 찬송 가사·교독문·성경 본문 슬라이드를 새로 만들어 " +
    "Base 디자인을 입힌다. Base 스냅샷과 새 예배를 **한 번에** 쓴다(중간에 실패하면 아무것도 남지 않는다). " +
    "dry_run=true면 쓰지 않고 바뀔 내용·장수·'손대지 않음' 목록만 돌려준다 — 먼저 dry_run으로 확인할 것. " +
    "광고 image는 이미 올린 url(/uploads/…)이다(설치판은 upload_media로 먼저 올린다). " +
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
          reading: { type: "object", properties: { number: { type: "integer" }, title: { type: "string" } }, required: ["number", "title"] },
          prayer: PAIR,
          offering: PAIR,
          scripture: {
            type: "object",
            properties: {
              book: { type: "string" }, chapter: { type: "integer" }, verse_start: { type: "integer" }, verse_end: { type: "integer" },
              ref_text: { type: "string", description: "예: 요한복음 6:41-59" }, page_text: { type: "string", description: "예: (신약 154쪽)" },
              layout: { type: "string", enum: ["auto", "one-per-verse", "all-in-one"], description: "생략 시 one-per-verse" },
            },
            required: ["book", "chapter", "verse_start", "verse_end", "ref_text", "page_text"],
          },
          choir: { type: "object", properties: { part1: CHOIR, part2: CHOIR } },
          sermon: { type: "object", properties: { title: { type: "string" }, preacher: { type: "string" } }, required: ["title", "preacher"] },
          announcements: {
            type: "array",
            description: "교회소식 번호 순서 그대로. { text } / { image } / { text, image }",
            items: { type: "object", properties: { text: { type: "string" }, image: { type: "string", description: "이미 올린 url(/uploads/…)" } } },
          },
        },
        required: ["date", "hymn1", "hymn2", "reading", "scripture", "sermon"],
      },
      base_service_id: { type: "string", description: "본뜰 Base 예배 id. 생략하면 설정 weekly_base_service_id" },
      title: { type: "string", description: "새 예배 제목(생략 시 '<날짜> 주일오전예배')" },
      worship_part: { type: "string", default: "1부" },
      dry_run: { type: "boolean", default: false, description: "true면 쓰지 않고 계획만 돌려준다" },
    },
    required: ["spec"],
  },
  handler: async ({ spec, base_service_id, title, worship_part, dry_run }, ctx) => {
    const { db, storage, actor } = ctx;
    assertServiceDate(spec?.date);
    const baseId = base_service_id || db.query("SELECT value FROM settings WHERE key = 'weekly_base_service_id'").get()?.value;
    if (!baseId) throw new Error("base_service_id가 필요합니다(또는 설정 weekly_base_service_id)");
    const svc = db.query("SELECT * FROM services WHERE id = ?").get(baseId);
    if (!svc) throw new Error(`unknown service: ${baseId}`);
    const base = { service: svc, slides: slidesOf(db, baseId) };
    const name = title || `${spec.date} 주일오전예배`;

    const p = plan(db, base, spec);

    // 광고 이미지는 저장소에 있어야 한다(로컬 경로를 그대로 넣으면 발표 화면에서 깨진다).
    const warnings = [];
    for (const [i, a] of (spec.announcements || []).entries()) {
      if (!a.image) continue;
      const key = assetKey(a.image);
      if (key && await storage.head(key)) continue;
      const msg = `광고 ${i + 1}의 이미지가 저장소에 없습니다: ${a.image} — upload_media로 먼저 올리고 그 url을 넣으세요`;
      if (!dry_run) throw new Error(msg);
      warnings.push(msg);
    }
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
    const posOf = new Map(p.fromBase.map((id, i) => [id, i]).filter(([id]) => id));
    const tracks = parseTracks(svc.tracks).map(({ id, start_slide_id, end_slide_id, ...rest }) => ({
      ...rest, start: posOf.get(start_slide_id) ?? null, end: posOf.get(end_slide_id) ?? null,
    }));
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
