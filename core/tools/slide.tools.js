// Slide tools (v4) — a slide is { background, elements:[] }. Elements are
// text / shape / image / bible / hymn / reading (content elements). The editor
// replaces the whole elements array (set_slide_elements); per-element edits are
// done client-side. Slides belong directly to a Service in flat order.
import { register } from "./registry.js";
import { ulid } from "../lib/ulid.js";
import {
  nextPosition, makeRoom, closeGap, parseSlide, touchService, serviceIdForSlide,
  nowIso, writeSlide, conflictError, slideCols, REV_SET, revStamp,
} from "./_helpers.js";

// 쓰기 도구 공통 입력: 자기가 본 버전. 주면 그 버전일 때만 쓰고, 아니면 CONFLICT.
const BASE_REV = { type: "integer", description: "내가 본 이 슬라이드의 rev(낙관적 잠금). 지금 rev와 다르면 CONFLICT — 생략하면 검사 안 함" };
const BASE_REVS = { type: "object", description: "여러 장일 때 { slide_id: rev } — 하나라도 다르면 아무것도 안 바꾸고 CONFLICT(어긋난 장을 모두 알려 준다)" };
const SLIDE_IDS = (what) => ({ type: "array", items: { type: "string" }, maxItems: 1000, description: `여러 장을 한 번에(한 트랜잭션 · 알림 한 번) ${what}` });

// slide_id · slide_ids → 겹치지 않는 id 목록(순서 유지). 둘 다 없으면 오류.
function targetIds(slide_id, slide_ids) {
  const ids = [...new Set([...(slide_ids || []), ...(slide_id ? [slide_id] : [])])];
  if (!ids.length) throw Object.assign(new Error("slide_id 또는 slide_ids가 필요합니다"), { code: "INVALID_INPUT" });
  if (ids.length > 1000) throw Object.assign(new Error("한 번에 1,000장까지입니다"), { code: "INVALID_INPUT" });
  return ids;
}
import { matchKeys, keyLabel, patchElements } from "../lib/element-match.js";
import { actorLabel, assertOwnsService } from "./access.js";
import { imageSlide } from "../lib/image-slide.js";

// Reusable insert used by add_slide AND apply_template / content tools.
// `slide` = { background?, elements?, transition?, hidden? }. actor = 누가 만들었나(updated_by).
// 새 슬라이드의 rev는 1. (실행 취소가 지운 슬라이드를 되살릴 때만 opts.id/opts.rev로 이어 붙인다)
export function insertSlide(db, serviceId, slide, position, actor = null, opts = {}) {
  const id = opts.id || ulid();
  let pos = position;
  if (pos === undefined || pos === null) pos = nextPosition(db, "slides", "service_id", serviceId);
  else if (!opts.roomMade) makeRoom(db, "slides", "service_id", serviceId, pos);
  db.query(
    `INSERT INTO slides (id, service_id, position, background, elements, transition, hidden, rev, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id, serviceId, pos,
    slide.background ? JSON.stringify(slide.background) : null,
    JSON.stringify(slide.elements ?? []),
    slide.transition ?? "fade",
    slide.hidden ? 1 : 0,
    opts.rev ?? 1, nowIso(), actorLabel(actor)
  );
  return id;
}

// 여러 장을 한 자리에 — 뒤의 장을 **한 번만** 민다. 장마다 밀면 185장 예배 가운데에 찬송 10장을 넣을 때
// 뒤의 85장 자리를 10번 다시 쓴다(position은 색인 열이라 행 쓰기 = 85 × 10 × 2 = 1,700). position 없으면 맨 끝.
export function insertSlidesAt(db, serviceId, slides, position, actor = null) {
  if (position === undefined || position === null) return slides.map((s) => insertSlide(db, serviceId, s, null, actor));
  makeRoom(db, "slides", "service_id", serviceId, position, slides.length);
  return slides.map((s, i) => insertSlide(db, serviceId, s, position + i, actor, { roomMade: true }));
}

export function insertSlides(db, serviceId, slides, startPosition, actor = null) {
  let ids = [];
  const tx = db.transaction(() => {
    ids = insertSlidesAt(db, serviceId, slides, startPosition, actor);
    touchService(db, serviceId);
  });
  tx();
  return ids;
}

// 여러 장 쓰기의 기준 버전 검사 — 하나라도 다르면 아무것도 쓰기 전에 CONFLICT.
// 어긋난 장을 **모두** e.conflict.conflicts에 담는다(편집기·MCP가 어느 장이 그 사이 바뀌었는지 알 수 있게).
// e.conflict의 나머지 필드는 첫 장 것이다(한 장짜리 CONFLICT와 같은 모양).
// skipMissing: 이미 없는 장은 문제 삼지 않는다(지우기 — 이미 지워졌으면 목적을 이룬 것이다).
function checkBaseRevs(db, baseRevs, { skipMissing = false } = {}) {
  if (!baseRevs) return;
  const q = db.query("SELECT rev, updated_by, updated_at FROM slides WHERE id = ?");
  const conflicts = [];
  for (const [id, rev] of Object.entries(baseRevs)) {
    const cur = q.get(id);
    if (!cur && skipMissing) continue;
    if (!cur || cur.rev !== rev) {
      conflicts.push({ id, base_rev: rev ?? null, rev: cur?.rev ?? null, updated_by: cur?.updated_by ?? null, updated_at: cur?.updated_at ?? null, missing: !cur });
    }
  }
  if (!conflicts.length) return;
  const f = conflicts[0];
  const e = conflictError("slide", f.id, f.base_rev, f.missing ? null : f, { conflicts });
  if (conflicts.length > 1) e.message = `다른 곳에서 먼저 고친 슬라이드가 ${conflicts.length}장 있어 아무것도 바꾸지 않았습니다 (예: slide ${f.id}: 기준 버전 ${f.base_rev ?? "-"}, ${f.missing ? "이미 삭제됨" : `지금 ${f.rev}`})`;
  throw e;
}

// 예배의 순서(position)를 ids 순서로 — **자리가 바뀌는 장만** 쓴다. position은 색인 열이라 한 장 쓰기 = 행 쓰기 2
// (표 + 색인)다. 예전엔 185장을 모두 다시 써서 묶음 하나를 옮겨도 371행이었다.
// current = 지금 자리(Map id → position). 이 예배에 없는 id도 예전처럼 쓴다(strict가 아닌 호출의 예전 동작 그대로).
// (current를 이미 읽었으면 넘겨서 같은 예배를 두 번 읽지 않는다 — 읽기도 행 수만큼 센다)
function writeOrder(db, serviceId, ids, current = null) {
  current ??= new Map(db.query("SELECT id, position FROM slides WHERE service_id = ?").all(serviceId).map((r) => [r.id, r.position]));
  const upd = db.query("UPDATE slides SET position = ? WHERE id = ?");
  let moved = 0;
  ids.forEach((id, i) => { if (current.get(id) !== i) { upd.run(i, id); moved++; } });
  return moved;
}

register({
  name: "add_slide",
  title: "슬라이드 추가",
  access: "add",
  description: "예배 순서에 슬라이드 하나를 추가한다. elements(요소 배열)/background/transition은 선택. position 생략 시 맨 끝.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      elements: { type: "array", description: "요소 배열 (text/shape/image/bible/hymn/reading)" },
      background: { type: "object", nullable: true, description: "null이면 테마 기본 배경" },
      transition: { type: "string", default: "fade" },
      position: { type: "integer" },
    },
    required: ["service_id"],
  },
  handler: ({ service_id, elements, background, transition, position }, { db, actor }) => {
    if (!db.query("SELECT id FROM services WHERE id = ?").get(service_id)) throw new Error(`unknown service: ${service_id}`);
    let id;
    const tx = db.transaction(() => {
      id = insertSlide(db, service_id, { elements: elements ?? [], background, transition }, position, actor);
      touchService(db, service_id);
    });
    tx();
    return { slide_id: id, rev: 1 };
  },
});

register({
  name: "update_slide",
  title: "슬라이드 고치기",
  access: "change",
  description: "슬라이드 필드를 수정한다. fields에 elements/background/transition/hidden 일부. " +
    "base_rev를 주면 그 버전일 때만 고친다(아니면 CONFLICT).",
  input_schema: {
    type: "object",
    properties: { slide_id: { type: "string" }, fields: { type: "object" }, base_rev: BASE_REV },
    required: ["slide_id", "fields"],
  },
  changes: true,
  handler: ({ slide_id, fields, base_rev }, { db, actor, changes }) => {
    const jsonCols = new Set(["elements", "background"]);
    const allowed = ["elements", "background", "transition", "hidden"];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (keys.length === 0) throw new Error("no updatable fields provided");
    const cols = {};
    for (const k of keys) cols[k] = jsonCols.has(k) ? (fields[k] == null ? null : JSON.stringify(fields[k])) : fields[k];
    const r = writeSlide(db, slide_id, cols, { baseRev: base_rev, actor });
    touchService(db, r?.service_id);
    if (r) changes.slides(r.service_id, { [slide_id]: r.rev });
    return { ok: true, rev: r?.rev ?? null };
  },
});

register({
  name: "set_service_slides",
  title: "예배 슬라이드 통째로 바꾸기",
  access: "change",
  remote: false,  // 예배 슬라이드 통째 교체 — LLM에 내놓지 않는다(설계 3.7.4)
  description: "예배의 슬라이드 전체를 주어진 배열로 교체한다(id·순서·hidden 보존). " +
    "⚠️ 그 사이 다른 곳에서 바꾼 것까지 통째로 덮어쓴다 — 편집기 실행 취소는 더 이상 이걸 쓰지 않는다" +
    "(restore_slides 참고). 남아 있던 id는 rev를 이어 올린다(낡은 base_rev가 우연히 맞지 않게).",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" }, slides: { type: "array" } },
    required: ["service_id", "slides"],
  },
  handler: ({ service_id, slides }, { db, actor }) => {
    if (!db.query("SELECT id FROM services WHERE id = ?").get(service_id)) throw new Error(`unknown service: ${service_id}`);
    const tx = db.transaction(() => {
      const prev = new Map(db.query("SELECT id, rev FROM slides WHERE service_id = ?").all(service_id).map((r) => [r.id, r.rev]));
      db.query("DELETE FROM slides WHERE service_id = ?").run(service_id);
      const ins = db.query(
        "INSERT INTO slides (id, service_id, position, background, elements, transition, hidden, rev, updated_at, updated_by) VALUES (?,?,?,?,?,?,?,?,?,?)"
      );
      const ts = nowIso();
      slides.forEach((s, i) => ins.run(
        s.id || ulid(), service_id, i,
        s.background ? JSON.stringify(s.background) : null,
        JSON.stringify(s.elements ?? []),
        s.transition ?? "fade",
        s.hidden ? 1 : 0,
        (prev.get(s.id) ?? 0) + 1, ts, actorLabel(actor)
      ));
      touchService(db, service_id);
    });
    tx();
    return { ok: true, count: slides.length };
  },
});

register({
  name: "set_slide_hidden",
  title: "슬라이드 숨기기·보이기",
  access: "change",
  description: "슬라이드를 발표에서 숨김/보임 설정한다. 숨긴 슬라이드는 발표 이동 시 건너뛰지만 편집기엔 남는다. " +
    "slide_ids로 여러 장을 한 번에(한 트랜잭션) 바꿀 수 있다 — base_revs가 하나라도 낡으면 아무것도 안 바꾸고 CONFLICT(어긋난 장 전부를 알려 준다).",
  input_schema: {
    type: "object",
    properties: {
      slide_id: { type: "string", description: "대상 슬라이드 하나" },
      slide_ids: SLIDE_IDS("숨기기·보이기"),
      hidden: { type: "boolean" },
      base_rev: BASE_REV,
      base_revs: BASE_REVS,
    },
    required: ["hidden"],
  },
  changes: true,
  handler: ({ slide_id, slide_ids, hidden, base_rev, base_revs }, { db, actor, changes }) => {
    const ids = targetIds(slide_id, slide_ids);
    const one = !slide_ids?.length;   // 예전 호출(slide_id 하나) — 결과 모양·없는 장 처리 그대로
    const revs = {};
    const byService = new Map();
    const tx = db.transaction(() => {
      checkBaseRevs(db, base_revs);
      for (const id of ids) {
        const r = writeSlide(db, id, { hidden: hidden ? 1 : 0 }, { baseRev: one ? base_rev : undefined, actor });
        if (!r) { if (one) return; throw new Error(`unknown slide: ${id}`); }
        revs[id] = r.rev;
        if (!byService.has(r.service_id)) byService.set(r.service_id, {});
        byService.get(r.service_id)[id] = r.rev;
      }
      for (const [sid, rv] of byService) { touchService(db, sid); changes.slides(sid, rv); }
    });
    tx();
    if (one) return { ok: true, hidden: !!hidden, rev: revs[ids[0]] ?? null };
    return { ok: true, hidden: !!hidden, count: ids.length, revs };
  },
});

register({
  name: "set_slide_elements",
  title: "슬라이드 요소 전체 바꾸기",
  access: "change",
  description: "슬라이드의 요소 배열 전체를 설정한다. base_rev를 주면 그 버전일 때만 쓴다" +
    "(다른 곳에서 먼저 고쳤으면 CONFLICT — 남의 변경을 통째로 덮어쓰지 않게).",
  input_schema: {
    type: "object",
    properties: { slide_id: { type: "string" }, elements: { type: "array" }, base_rev: BASE_REV },
    required: ["slide_id", "elements"],
  },
  changes: true,
  handler: ({ slide_id, elements, base_rev }, { db, actor, changes }) => {
    const r = writeSlide(db, slide_id, { elements: JSON.stringify(elements) }, { baseRev: base_rev, actor });
    touchService(db, r?.service_id);
    if (r) changes.slides(r.service_id, { [slide_id]: r.rev });
    return { ok: true, rev: r?.rev ?? null };
  },
});

register({
  name: "set_slide_background",
  title: "슬라이드 배경 바꾸기",
  access: "change",
  description: "슬라이드 배경을 설정한다. null이면 테마 기본. slide_ids로 여러 장에 같은 배경을 한 번에 " +
    "적용할 수 있다(가사 슬라이드 여러 장에 같은 배경 영상을 까는 용도). 발표 화면은 연속된 슬라이드의 " +
    "배경 영상/GIF가 같으면 되감지 않고 이어서 재생한다.",
  input_schema: {
    type: "object",
    properties: {
      slide_id: { type: "string", description: "대상 슬라이드 하나" },
      slide_ids: { type: "array", items: { type: "string" }, description: "여러 슬라이드에 같은 배경 적용" },
      background: { type: "object", nullable: true, description: "배경 객체(color/gradient/image/video). 생략·null이면 테마 기본" },
      base_rev: BASE_REV,
      base_revs: BASE_REVS,
    },
  },
  changes: true,
  handler: ({ slide_id, slide_ids, background, base_rev, base_revs }, { db, actor, changes }) => {
    const ids = targetIds(slide_id, slide_ids);
    const value = background == null ? null : JSON.stringify(background);
    const revs = {};
    const byService = new Map();
    const tx = db.transaction(() => {
      checkBaseRevs(db, base_revs);
      for (const id of ids) {
        const r = writeSlide(db, id, { background: value }, { baseRev: ids.length === 1 ? base_rev : undefined, actor });
        if (!r) throw new Error(`unknown slide: ${id}`);
        revs[id] = r.rev;
        if (!byService.has(r.service_id)) byService.set(r.service_id, {});
        byService.get(r.service_id)[id] = r.rev;
      }
      for (const [sid, rv] of byService) { touchService(db, sid); changes.slides(sid, rv); }
    });
    tx();
    return { ok: true, count: ids.length, revs };
  },
});

register({
  name: "reorder_slides",
  title: "슬라이드 순서 바꾸기",
  access: "change",
  description: "예배 순서 내 슬라이드 순서를 명시한 ID 배열대로 재배열한다. strict=true면 배열이 지금 이 예배의 " +
    "슬라이드 전체와 정확히 같은 집합일 때만 바꾼다(그 사이 누가 장을 더하거나 지웠으면 CONFLICT).",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      ordered_slide_ids: { type: "array", items: { type: "string" } },
      strict: { type: "boolean", default: false, description: "지금 슬라이드 집합과 다르면 CONFLICT(편집기가 쓴다)" },
    },
    required: ["service_id", "ordered_slide_ids"],
  },
  changes: true,
  handler: ({ service_id, ordered_slide_ids, strict }, { db, changes }) => {
    let moved = 0, full = null;
    const tx = db.transaction(() => {
      const rows = db.query("SELECT id, position FROM slides WHERE service_id = ?").all(service_id);
      if (strict) checkSameSet(db, service_id, ordered_slide_ids, rows.map((r) => r.id));
      moved = writeOrder(db, service_id, ordered_slide_ids, new Map(rows.map((r) => [r.id, r.position])));   // 자리가 바뀌는 장만 쓴다
      // 받는 쪽이 다시 읽지 않고 자기 목록을 다시 세우게 새 순서를 알린다 — 준 목록이 이 예배 전체일 때만(아니면 순서를 모른다)
      if (rows.length === ordered_slide_ids.length && new Set(ordered_slide_ids).size === rows.length) full = ordered_slide_ids;
      touchService(db, service_id);
    });
    tx();
    changes.order(service_id, full);
    return { ok: true, moved };
  },
});

register({
  name: "remove_slide",
  title: "슬라이드 삭제",
  access: "change",
  description: "슬라이드를 삭제하고 뒤 슬라이드들의 순서를 메운다. base_rev를 주면 그 버전일 때만 지운다" +
    "(그 사이 남이 고친 슬라이드를 모르고 지우지 않게). slide_ids로 여러 장을 한 번에(한 트랜잭션) 지울 수 있다 — " +
    "base_revs가 하나라도 낡으면 아무것도 안 지우고 CONFLICT(이미 지워진 장은 건너뛴다). " +
    "자동화 역할(주보 봇)은 자기가 만든 예배에서만 지울 수 있다.",
  input_schema: {
    type: "object",
    properties: {
      slide_id: { type: "string" },
      slide_ids: SLIDE_IDS("지우기"),
      base_rev: BASE_REV,
      base_revs: BASE_REVS,
    },
  },
  changes: true,
  handler: ({ slide_id, slide_ids, base_rev, base_revs }, { db, actor, changes }) => {
    const ids = targetIds(slide_id, slide_ids);
    const one = !slide_ids?.length;
    const q = db.query("SELECT id, service_id, position, rev, updated_by, updated_at FROM slides WHERE id = ?");
    const rows = ids.map((id) => q.get(id)).filter(Boolean);
    if (!rows.length) return one ? { ok: true } : { ok: true, removed: [] };   // 이미 없다 — 목적을 이뤘다(예전 동작)
    const services = [...new Set(rows.map((r) => r.service_id))];
    for (const sid of services) assertOwnsService(db, actor, sid);
    if (one && base_rev != null && rows[0].rev !== base_rev) throw conflictError("slide", rows[0].id, base_rev, rows[0]);
    const tx = db.transaction(() => {
      if (!one) checkBaseRevs(db, base_revs, { skipMissing: true });
      const del = db.query("DELETE FROM slides WHERE id = ?");
      for (const r of rows) del.run(r.id);
      if (one) closeGap(db, "slides", "service_id", rows[0].service_id, rows[0].position);
      // 여러 장: 한 장씩 메우면 뒤의 장을 지운 수만큼 다시 쓴다(50장 = 행 쓰기 1만 4천). 다 지운 뒤 한 번만 메운다 —
      // 자리가 바뀌는 장만 쓴다.
      else for (const sid of services) {
        const rest = db.query("SELECT id, position FROM slides WHERE service_id = ? ORDER BY position").all(sid);
        writeOrder(db, sid, rest.map((r) => r.id), new Map(rest.map((r) => [r.id, r.position])));
      }
      for (const sid of services) {
        touchService(db, sid);
        changes.removed(sid, rows.filter((r) => r.service_id === sid).map((r) => r.id));
      }
    });
    tx();
    return one ? { ok: true } : { ok: true, removed: rows.map((r) => r.id) };
  },
});

// ---------- 여러 슬라이드의 "같은 요소"를 한 번에 ----------
// 로고를 30장에 넣거나, 44장에 깔린 띠 도형 색을 바꾸거나, 가사 상자를 12장에서 함께
// 올리는 일. 예전엔 장마다 반복하거나 copy_slide_style로 "한 장 꾸미고 퍼뜨리기"만
// 가능했다(그마저 서식 12개 필드뿐 — 도형 fill·이미지 url·글자 내용은 못 바꿨다).
//
// 짝짓기는 copy_slide_style과 **같은 규칙**(core/lib/element-match.js).
// 짝이 없는 슬라이드는 건드리지 않고, 몇 장에서 찾았는지를 항상 돌려준다.

// slide_ids 또는 service_id로 대상 슬라이드를 모은다(순서대로).
function collectSlides(db, { slide_ids, service_id, include_hidden = true }) {
  let rows;
  if (slide_ids?.length) {
    const q = db.query("SELECT * FROM slides WHERE id = ?");
    rows = slide_ids.map((id) => q.get(id)).filter(Boolean);
  } else if (service_id) {
    rows = db.query("SELECT * FROM slides WHERE service_id = ? ORDER BY position").all(service_id);
  } else {
    throw new Error("slide_ids 또는 service_id 중 하나는 필요합니다");
  }
  if (!include_hidden) rows = rows.filter((r) => !r.hidden);
  if (!rows.length) throw new Error("대상 슬라이드가 없습니다");
  return rows.map(parseSlide);
}

register({
  name: "list_element_keys",
  title: "여러 장에 걸친 요소 목록",
  access: "read",
  description: "여러 슬라이드에 걸쳐 있는 '같은 역할의 요소'를 훑어 목록으로 돌려준다. " +
    "각 항목의 key를 update_elements·remove_elements에 그대로 넘기면 그 요소만 한 번에 고칠 수 있다. " +
    "어떤 요소가 몇 장에 있는지 먼저 확인할 때 쓴다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string", description: "예배 전체를 훑는다" },
      slide_ids: { type: "array", items: { type: "string" }, description: "이 슬라이드들만(생략=예배 전체)" },
    },
  },
  handler: ({ service_id, slide_ids }, { db }) => {
    const slides = collectSlides(db, { slide_ids, service_id });
    const map = new Map();
    for (const s of slides) {
      const els = s.elements || [];
      matchKeys(els).forEach((key, i) => {
        const e = els[i];
        if (!map.has(key)) {
          map.set(key, { key, label: keyLabel(key), type: e.type, count: 0, slide_ids: [], sample: "" });
        }
        const row = map.get(key);
        row.count++;
        row.slide_ids.push(s.id);
        if (!row.sample) row.sample = String(e.text ?? e.url ?? e.fill ?? "").slice(0, 40);
      });
    }
    const keys = [...map.values()].sort((a, b) => b.count - a.count);
    return { slides: slides.length, keys };
  },
});

register({
  name: "update_elements",
  title: "여러 장의 같은 요소 고치기",
  access: "change",
  description: "여러 슬라이드에서 같은 역할의 요소를 찾아 한 번에 고친다(key는 list_element_keys로 확인). " +
    "patch에 준 필드만 덮어쓰고 나머지는 그대로 둔다 — 위치(x,y,w,h)·색(color,fill,stroke)·글꼴·크기·" +
    "이미지 url 등 요소의 아무 필드나 된다. 값이 null이면 그 필드를 지운다. " +
    "주의: text를 patch하면 장마다 다르던 글(가사 등)이 모두 같은 글로 덮인다.",
  input_schema: {
    type: "object",
    properties: {
      slide_ids: { type: "array", items: { type: "string" }, description: "대상 슬라이드(생략 시 service_id 전체)" },
      service_id: { type: "string", description: "예배 전체를 대상으로" },
      key: { type: "string", description: "list_element_keys가 준 key (예: bind:title, type:shape:1)" },
      patch: { type: "object", description: "덮어쓸 필드들 (예: {\"fill\":\"#123456\",\"y\":0.62})" },
    },
    required: ["key", "patch"],
  },
  changes: true,
  handler: ({ slide_ids, service_id, key, patch }, { db, actor, changes }) => {
    if (!patch || typeof patch !== "object" || !Object.keys(patch).length) {
      throw new Error("patch에 바꿀 필드를 하나 이상 주세요");
    }
    const slides = collectSlides(db, { slide_ids, service_id });
    const upd = db.query(`UPDATE slides SET elements = ?, ${REV_SET} WHERE id = ? RETURNING rev`);
    const revs = {};
    const byService = new Map();
    let changed = 0, matched = 0;
    const tx = db.transaction(() => {
      for (const s of slides) {
        // 적용 규칙은 편집기와 같은 함수(element-match.js) — 편집기가 화면에 먼저 그린 것과 같아야 한다.
        const { elements, hits } = patchElements(s.elements, key, patch);
        if (!hits) continue;
        matched += hits;
        revs[s.id] = upd.get(JSON.stringify(elements), ...revStamp(actor), s.id).rev;
        if (!byService.has(s.service_id)) byService.set(s.service_id, {});
        byService.get(s.service_id)[s.id] = revs[s.id];
        changed++;
      }
      for (const [sid, rv] of byService) { touchService(db, sid); changes.slides(sid, rv); }
    });
    tx();
    return { key, slides: slides.length, changed, matched, skipped: slides.length - changed, revs };
  },
});

register({
  name: "remove_elements",
  title: "여러 장의 같은 요소 지우기",
  access: "change",
  description: "여러 슬라이드에서 같은 역할의 요소를 한 번에 지운다(key는 list_element_keys로 확인). " +
    "짝이 없는 슬라이드는 건드리지 않는다.",
  input_schema: {
    type: "object",
    properties: {
      slide_ids: { type: "array", items: { type: "string" } },
      service_id: { type: "string" },
      key: { type: "string", description: "지울 요소의 key" },
    },
    required: ["key"],
  },
  changes: true,
  handler: ({ slide_ids, service_id, key }, { db, actor, changes }) => {
    const slides = collectSlides(db, { slide_ids, service_id });
    const upd = db.query(`UPDATE slides SET elements = ?, ${REV_SET} WHERE id = ? RETURNING rev`);
    const revs = {};
    const byService = new Map();
    let changed = 0, removed = 0;
    const tx = db.transaction(() => {
      for (const s of slides) {
        const els = s.elements || [];
        const keys = matchKeys(els);
        const next = els.filter((_, i) => keys[i] !== key);
        if (next.length === els.length) continue;
        removed += els.length - next.length;
        revs[s.id] = upd.get(JSON.stringify(next), ...revStamp(actor), s.id).rev;
        if (!byService.has(s.service_id)) byService.set(s.service_id, {});
        byService.get(s.service_id)[s.id] = revs[s.id];
        changed++;
      }
      for (const [sid, rv] of byService) { touchService(db, sid); changes.slides(sid, rv); }
    });
    tx();
    return { key, slides: slides.length, changed, removed, revs };
  },
});

// "이미 같은 게 있나" — 같은 도구를 두 번 돌렸을 때 로고가 두 개 겹치는 걸 막는다.
// matchKeys로 판정하면 안 된다: 이미지가 있는 장에 이미지를 더하면 type:image:2가 되어
// 기존 type:image:1과 안 겹치므로 **항상 통과**한다(실측으로 걸렸다).
// 정체성은 bind 이름 → type+url → type+text 순으로 본다.
function alreadyHas(els, el) {
  return (els || []).some((e) => {
    if (el.bind) return e.bind === el.bind;
    if (e.type !== el.type) return false;
    if (el.url) return e.url === el.url;
    if (el.text) return e.text === el.text;
    return false;
  });
}

register({
  name: "add_element_to_slides",
  title: "여러 장에 요소 추가",
  access: "add",
  description: "같은 요소(로고 이미지·문구 등)를 여러 슬라이드에 한 번에 추가한다. " +
    "element는 add_slide의 요소와 같은 모양 {type,x,y,w,h,...}. 같은 것이 이미 있는 슬라이드는 " +
    "건너뛴다(bind 이름 / 같은 종류+url / 같은 종류+글자로 판정) → 두 번 돌려도 겹치지 않는다. " +
    "skip_existing=false면 그래도 추가한다.",
  input_schema: {
    type: "object",
    properties: {
      slide_ids: { type: "array", items: { type: "string" } },
      service_id: { type: "string" },
      element: { type: "object", description: "추가할 요소 (예: {\"type\":\"image\",\"url\":\"/uploads/logo.png\",\"x\":0.86,\"y\":0.04,\"w\":0.1,\"h\":0.1})" },
      skip_existing: { type: "boolean", default: true, description: "같은 역할의 요소가 이미 있으면 건너뛴다" },
    },
    required: ["element"],
  },
  changes: true,
  handler: ({ slide_ids, service_id, element, skip_existing }, { db, actor, changes }) => {
    if (!element || typeof element !== "object" || !element.type) {
      throw new Error("element에 type이 필요합니다");
    }
    const skip = skip_existing !== false;
    const slides = collectSlides(db, { slide_ids, service_id });
    const upd = db.query(`UPDATE slides SET elements = ?, ${REV_SET} WHERE id = ? RETURNING rev`);
    const revs = {};
    const byService = new Map();
    let changed = 0;
    const tx = db.transaction(() => {
      for (const s of slides) {
        const els = s.elements || [];
        if (skip && alreadyHas(els, element)) continue;
        revs[s.id] = upd.get(JSON.stringify([...els, { ...element }]), ...revStamp(actor), s.id).rev;
        if (!byService.has(s.service_id)) byService.set(s.service_id, {});
        byService.get(s.service_id)[s.id] = revs[s.id];
        changed++;
      }
      for (const [sid, rv] of byService) { touchService(db, sid); changes.slides(sid, rv); }
    });
    tx();
    return { slides: slides.length, changed, skipped: slides.length - changed, revs };
  },
});

// ---------- 순서·실행 취소 (rev 기반) ----------

// 편집기가 본 순서가 지금 이 예배의 슬라이드 집합과 같은가 — 그 사이 누가 장을 더하거나 지웠으면
// 낡은 목록으로 순서를 덮어쓰지 않는다(빠진 장이 같은 position을 나눠 갖게 된다).
function checkSameSet(db, serviceId, ids, now = null) {
  now ??= db.query("SELECT id FROM slides WHERE service_id = ?").all(serviceId).map((r) => r.id);
  const want = new Set(ids), have = new Set(now);
  const added = now.filter((id) => !want.has(id));
  const removed = ids.filter((id) => !have.has(id));
  if (added.length || removed.length || want.size !== ids.length) {
    const e = new Error(`다른 곳에서 슬라이드를 더하거나 지웠습니다 (예배 ${serviceId}: +${added.length} −${removed.length})`);
    e.code = "CONFLICT";
    e.conflict = { entity: "order", id: serviceId, added, removed };
    throw e;
  }
}

register({
  name: "restore_slides",
  title: "슬라이드 되돌리기(실행 취소)",
  access: "change",
  remote: false,  // 편집기 실행 취소 전용 프로토콜
  description: "실행 취소/다시 실행용 — **이 편집기가 바꾼 슬라이드만** 되돌린다(예배 전체를 덮어쓰지 않는다). " +
    "ops = [{op:'update', slide_id, base_rev, slide:{elements,background,transition,hidden}} | " +
    "{op:'delete', slide_id, base_rev} | {op:'insert', slide:{id,elements,background,transition,hidden}, position, prev_rev}], " +
    "order = {expect:[지금 순서 id…], ids:[바꿀 순서 id…]}(순서만 바꾼 작업을 되돌릴 때). " +
    "base_rev는 그 편집기가 남긴 버전 — 하나라도 지금과 다르면(남이 그 뒤에 고쳤으면) **아무것도 바꾸지 않고** CONFLICT.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      ops: {
        type: "array",
        items: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["update", "delete", "insert"] },
            slide_id: { type: "string" },
            base_rev: { type: "integer" },
            slide: { type: "object" },
            position: { type: "integer" },
            prev_rev: { type: "integer", description: "insert: 지워지기 전 rev(이어서 올린다)" },
          },
          required: ["op"],
        },
      },
      order: { type: "object", description: "{ expect: [ids], ids: [ids] }" },
    },
    required: ["service_id", "ops"],
  },
  changes: true,
  handler: ({ service_id, ops, order }, { db, actor, changes }) => {
    if (!db.query("SELECT id FROM services WHERE id = ?").get(service_id)) throw new Error(`unknown service: ${service_id}`);
    const revs = {};
    const tx = db.transaction(() => {
      // 1) 검사 먼저 — 하나라도 어긋나면 아무것도 바꾸지 않는다(일부만 되돌아간 어중간한 상태 금지).
      const q = db.query("SELECT id, service_id, rev, updated_by, updated_at FROM slides WHERE id = ?");
      const conflicts = [];
      for (const o of ops) {
        const id = o.op === "insert" ? o.slide?.id : o.slide_id;
        if (!id) throw new Error("restore_slides: slide_id(insert는 slide.id)가 필요합니다");
        const cur = q.get(id);
        if (o.op === "insert") {
          if (cur) conflicts.push({ id, base_rev: null, rev: cur.rev, exists: true, updated_by: cur.updated_by });
        } else if (o.base_rev == null) {
          throw new Error(`restore_slides: ${o.op}에는 base_rev가 필요합니다 (${id})`);
        } else if (!cur || cur.service_id !== service_id || cur.rev !== o.base_rev) {
          conflicts.push({ id, base_rev: o.base_rev, rev: cur?.rev ?? null, missing: !cur, updated_by: cur?.updated_by ?? null });
        }
      }
      if (order) {
        const now = db.query("SELECT id FROM slides WHERE service_id = ? ORDER BY position").all(service_id).map((r) => r.id);
        if (now.join(",") !== (order.expect || []).join(",")) conflicts.push({ id: service_id, order: true });
      }
      if (conflicts.length) {
        const e = new Error(`되돌릴 수 없습니다 — ${conflicts.length}곳이 그 사이 다른 곳에서 바뀌었습니다`);
        e.code = "CONFLICT";
        e.conflict = { entity: "slides", id: service_id, conflicts };
        throw e;
      }
      // 2) 적용: 지우기 → 되살리기(원래 자리 오름차순) → 내용 되돌리기 → 순서.
      // 자리는 마지막에 **한 번만** 맞춘다(지울 때마다·되살릴 때마다 뒤의 장을 밀면 50장 되돌리기 = 행 쓰기 1만 넘게).
      // 최종 순서는 예전(한 장씩 메우고 밀던 것)과 같다: 지운 뒤의 순서에 되살릴 장을 자리 오름차순으로 끼운다.
      const dels = ops.filter((x) => x.op === "delete");
      const ins = ops.filter((x) => x.op === "insert").sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9));
      const rows = (dels.length || ins.length) ? db.query("SELECT id, position FROM slides WHERE service_id = ? ORDER BY position").all(service_id) : [];
      const gone = new Set(dels.map((o) => o.slide_id));
      const list = rows.map((r) => r.id).filter((id) => !gone.has(id));
      for (const o of ins) list.splice(Math.max(0, Math.min(o.position ?? list.length, list.length)), 0, o.slide.id);
      const at = new Map(list.map((id, i) => [id, i]));
      const del = db.query("DELETE FROM slides WHERE id = ?");
      for (const o of dels) { del.run(o.slide_id); revs[o.slide_id] = null; }
      for (const o of ins) {
        const rev = (o.prev_rev ?? 0) + 1;
        insertSlide(db, service_id, o.slide, at.get(o.slide.id), actor, { id: o.slide.id, rev, roomMade: true });
        revs[o.slide.id] = rev;
      }
      for (const o of ops.filter((x) => x.op === "update")) {
        revs[o.slide_id] = writeSlide(db, o.slide_id, slideCols(o.slide || {}), { baseRev: o.base_rev, actor }).rev;
      }
      if (rows.length) {
        const current = new Map(rows.filter((r) => !gone.has(r.id)).map((r) => [r.id, r.position]));
        for (const o of ins) current.set(o.slide.id, at.get(o.slide.id));
        writeOrder(db, service_id, list, current);   // 자리가 바뀌는 장만
      }
      if (order) writeOrder(db, service_id, order.ids);   // 자리가 바뀌는 장만
      touchService(db, service_id);
    });
    tx();
    // 되살린 장(insert)은 받는 쪽이 자리를 모른다 → 그 예배를 다시 읽게. 아니면 바뀐 장·지운 장만.
    if (ops.some((o) => o.op === "insert")) changes.full(service_id);
    else {
      changes.slides(service_id, Object.fromEntries(Object.entries(revs).filter(([, r]) => r != null)));
      changes.removed(service_id, ops.filter((o) => o.op === "delete").map((o) => o.slide_id));
      if (order) changes.order(service_id, order.ids);
    }
    return { ok: true, revs, order_applied: !!order };
  },
});

// 이미 올린 이미지들 → 이미지 슬라이드(장마다 한 장). 클라우드 편집기의 PDF·이미지 가져오기가 쓴다
// (브라우저가 pdf.js로 페이지를 그려 올린 뒤 이 도구로 한 번에 넣는다 — 설치판 /api/import와 같은 모양).
register({
  name: "add_image_slides",
  title: "이미지 슬라이드 추가",
  access: "add",
  description: "이미 올린 이미지 url들을 순서대로 이미지 슬라이드(검은 배경 + 꽉 찬 이미지)로 추가한다. " +
    "PDF·악보 스캔을 장마다 넣을 때 쓴다. 한 트랜잭션으로 넣고 알림은 한 번.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      urls: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 300, description: "/uploads/… 이미지 주소(순서대로)" },
      position: { type: "integer", description: "삽입 시작 위치(생략 시 맨 끝)" },
    },
    required: ["service_id", "urls"],
  },
  handler: ({ service_id, urls, position }, { db, actor }) => {
    if (!db.query("SELECT id FROM services WHERE id = ?").get(service_id)) throw new Error(`unknown service: ${service_id}`);
    const bad = urls.find((u) => !/^\/uploads\/[^/?#]+$/.test(String(u)));
    if (bad) throw Object.assign(new Error(`이미지 주소는 /uploads/… 여야 합니다: ${bad}`), { code: "INVALID_INPUT" });
    return { slide_ids: insertSlides(db, service_id, urls.map(imageSlide), position, actor) };
  },
});
