// Service tools — 예배(순서 전체) 생성/조회/수정/복사/삭제/공유 (design §8-2).
// A Service is one worship order (flat slide list) and the unit that is shared.
import { register } from "./registry.js";
import { ulid } from "../lib/ulid.js";
import { nowIso, parseSlide, writeServiceRow } from "./_helpers.js";
import { actorLabel, actorKey } from "./access.js";
import { isValidDay, kstDay } from "../lib/media-retention.js";

/** 예배 날짜는 진짜 있는 날짜만(2026-13-01 · 2026-02-30 거절) — 보관 계산·정렬이 이 글자를 날짜로 읽는다 */
export function assertServiceDate(date) {
  if (!isValidDay(date)) throw Object.assign(new Error(`날짜는 실제 있는 YYYY-MM-DD여야 합니다: ${JSON.stringify(date)}`), { code: "INVALID_INPUT" });
}

/**
 * 가져오기·복제·스냅샷 되살리기의 날짜 — 없는 날짜(2027-02-30 등)여도 **막지 않고** 오늘(KST)로 바꿔 넣고 알린다
 * (예전에 들어간 예배도 되살릴 수 있어야 한다). 날짜가 비었으면 예전처럼 오늘.
 */
export function importableDate(date) {
  if (isValidDay(date)) return { date };
  const today = kstDay(Date.now());
  if (date == null || date === "") return { date: today };
  return { date: today, date_replaced: { from: String(date), to: today, reason: "없는 날짜라 오늘 날짜로 바꿨습니다 — 예배 정보에서 고쳐 주세요" } };
}

// 예배 정보 쓰기의 기준 버전(services.rev). 주면 그 버전일 때만 고친다(아니면 CONFLICT).
const BASE_REV = { type: "integer", description: "내가 본 이 예배의 rev(낙관적 잠금). 다르면 CONFLICT — 생략하면 검사 안 함" };
import { saveUpload, assetKey } from "../lib/uploads.js";
import { collectAssetUrls, remapAssets, remapTracks } from "../lib/asset-refs.js";

const SHARE_FORMAT = "worship-service/v2";
const baseName = (u) => String(u || "").split("/").pop();

export function slidesOf(db, serviceId) {
  return db.query("SELECT * FROM slides WHERE service_id = ? ORDER BY position").all(serviceId).map(parseSlide);
}

// 내보내는 JSON의 문자열을 NFC로 맞춘다. macOS 파일명·OCR에서 들어온 NFD(자모 분리)가
// 공유 파일로 새어 나가면 받는 쪽에서 검색·비교가 어긋난다. 첨부 base64는 손대지 않는다
// (거대한 문자열이고 정규화 대상도 아니다).
function toNfc(v) {
  if (typeof v === "string") return v.normalize("NFC");
  if (Array.isArray(v)) return v.map(toNfc);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = k === "data_base64" ? val : toNfc(val);
    return out;
  }
  return v;
}

export function parseTracks(raw) {
  if (!raw) return [];
  try { const t = JSON.parse(raw); return Array.isArray(t) ? t : []; } catch { return []; }
}

// 트랙의 구간은 슬라이드 id로 저장되지만, 내보내기/복사에선 id가 새로 생기므로
// 순번(index)으로 옮겨 담는다. index=null → 처음/끝.
function tracksToPortable(tracks, slides) {
  const pos = new Map(slides.map((s, i) => [s.id, i]));
  return tracks.map(({ id, start_slide_id, end_slide_id, ...rest }) => ({
    ...rest,
    start: pos.has(start_slide_id) ? pos.get(start_slide_id) : null,
    end: pos.has(end_slide_id) ? pos.get(end_slide_id) : null,
  }));
}
// 반대 방향: 순번 → 새로 만들어진 슬라이드 id.
function tracksFromPortable(tracks, newSlideIds) {
  const at = (i) => (Number.isInteger(i) && i >= 0 && i < newSlideIds.length ? newSlideIds[i] : null);
  return (tracks || []).map((t) => ({
    id: ulid(),
    name: t.name || "사운드",
    url: t.url,
    start_slide_id: at(t.start) ?? newSlideIds[0] ?? null,
    end_slide_id: at(t.end),
    loop: t.loop !== false,
    volume: t.volume == null ? 0.8 : t.volume,
    fade_in: t.fade_in == null ? 0.15 : t.fade_in,
    ...(t.play_start != null ? { play_start: t.play_start } : {}),
    ...(t.play_end != null ? { play_end: t.play_end } : {}),
  })).filter((t) => t.url);
}

register({
  name: "list_services",
  title: "예배 목록",
  access: "read",
  description: "저장된 예배 순서(Service) 목록을 최신순으로 반환한다.",
  input_schema: { type: "object", properties: {} },
  handler: (_args, { db }) =>
    db.query("SELECT * FROM services ORDER BY date DESC, created_at DESC").all(),
});

register({
  name: "get_service",
  title: "예배 전체 보기(슬라이드 포함)",
  access: "read",
  description: "예배 순서 하나를 슬라이드 목록(평면, 순서대로)까지 포함해 반환한다.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string", description: "대상 Service ID" } },
    required: ["service_id"],
  },
  handler: ({ service_id }, { db }) => {
    const service = db.query("SELECT * FROM services WHERE id = ?").get(service_id);
    if (!service) throw new Error(`unknown service: ${service_id}`);
    return {
      ...service,
      theme_overrides: service.theme_overrides ? JSON.parse(service.theme_overrides) : null,
      tracks: parseTracks(service.tracks),
      slides: slidesOf(db, service_id),
    };
  },
});

register({
  name: "create_service",
  title: "예배 만들기",
  access: "add",
  description: "새 예배 순서를 만든다. 제목/날짜/예배부(1부·2부·연합)와 선택적 테마를 받는다.",
  input_schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      date: { type: "string", description: "YYYY-MM-DD" },
      worship_part: { type: "string", description: "예: 1부 / 2부 / 연합" },
      theme_id: { type: "string", default: "dark-blue" },
    },
    required: ["title", "date", "worship_part"],
  },
  handler: ({ title, date, worship_part, theme_id }, { db, actor }) => {
    assertServiceDate(date);
    const id = ulid();
    const ts = nowIso();
    db.query(
      `INSERT INTO services (id, title, date, worship_part, theme_id, created_at, updated_at, updated_by, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, title, date, worship_part, theme_id, ts, ts, actorLabel(actor), actorKey(actor));
    return { service_id: id };
  },
});

register({
  name: "update_service",
  title: "예배 정보 고치기",
  access: "change",
  description: "예배 순서의 필드(title/date/worship_part/theme_id)를 수정한다.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" }, fields: { type: "object" }, base_rev: BASE_REV },
    required: ["service_id", "fields"],
  },
  handler: ({ service_id, fields, base_rev }, { db, actor }) => {
    const allowed = ["title", "date", "worship_part", "theme_id", "transition"];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (keys.length === 0) throw new Error("no updatable fields provided");
    if (keys.includes("date")) assertServiceDate(fields.date);
    const cols = Object.fromEntries(keys.map((k) => [k, fields[k]]));
    return { ok: true, rev: writeServiceRowOrIgnore(db, service_id, cols, base_rev, actor) };
  },
});

register({
  name: "set_service_theme",
  title: "예배 테마 바꾸기",
  access: "change",
  description: "예배 순서의 테마와 커스텀 색을 설정한다. overrides={background?, accent?}로 배경/메인색을 덮어쓴다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      theme_id: { type: "string" },
      overrides: { description: "{ background?, accent? } 객체 — 생략 시 유지, null이면 초기화" },
      base_rev: BASE_REV,
    },
    required: ["service_id"],
  },
  handler: ({ service_id, theme_id, overrides, base_rev }, { db, actor }) => {
    const cols = {};
    if (theme_id !== undefined) cols.theme_id = theme_id;
    if (overrides !== undefined) cols.theme_overrides = overrides == null ? null : JSON.stringify(overrides);
    if (!Object.keys(cols).length) throw new Error("theme_id 또는 overrides 필요");
    return { ok: true, rev: writeServiceRowOrIgnore(db, service_id, cols, base_rev, actor) };
  },
});

register({
  name: "set_service_transition",
  title: "예배 전환 효과 바꾸기",
  access: "change",
  description: "발표 전환 효과를 설정한다: none(없음) | fade | slide.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      transition: { type: "string", enum: ["none", "fade", "slide"] },
      base_rev: BASE_REV,
    },
    required: ["service_id", "transition"],
  },
  handler: ({ service_id, transition, base_rev }, { db, actor }) => {
    return { ok: true, rev: writeServiceRowOrIgnore(db, service_id, { transition }, base_rev, actor) };
  },
});

// 예전 도구들은 없는 예배를 조용히 무시했다(UPDATE 0행) — base_rev 없이 부르면 그 동작을 지킨다.
function writeServiceRowOrIgnore(db, id, cols, baseRev, actor) {
  if (baseRev == null && !db.query("SELECT id FROM services WHERE id = ?").get(id)) return null;
  return writeServiceRow(db, id, cols, { baseRev, actor }).rev;
}

// Shared insert path for duplicate/import/build_weekly_service: write a service row + its slides.
// meta.tracks 는 portable 형태(구간이 슬라이드 순번) — 새 슬라이드 id로 옮겨 저장한다.
export function writeService(db, meta, slides, actor = null) {
  const id = ulid();
  const ts = nowIso();
  const by = actorLabel(actor);
  const newSlideIds = [];
  const tx = db.transaction(() => {
    db.query(
      `INSERT INTO services (id, title, date, worship_part, theme_id, created_at, updated_at, updated_by, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, meta.title, meta.date, meta.worship_part, meta.theme_id || "dark-blue", ts, ts, by, actorKey(actor));
    if (meta.theme_overrides != null) {
      // import은 객체, duplicate는 DB 문자열을 넘긴다 — 둘 다 이중 인코딩 없이 저장.
      const ov = typeof meta.theme_overrides === "string" ? meta.theme_overrides : JSON.stringify(meta.theme_overrides);
      db.query("UPDATE services SET theme_overrides = ? WHERE id = ?").run(ov, id);
    }
    if (meta.transition != null) db.query("UPDATE services SET transition = ? WHERE id = ?").run(meta.transition, id);
    const insert = db.query(
      `INSERT INTO slides (id, service_id, position, background, elements, transition, hidden, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    slides.forEach((s, i) => {
      const sid = ulid();
      newSlideIds.push(sid);
      insert.run(
        sid, id, i,
        s.background ? JSON.stringify(s.background) : null,
        JSON.stringify(s.elements ?? []),
        s.transition ?? "fade",
        s.hidden ? 1 : 0,
        ts, by
      );
    });
    const tracks = tracksFromPortable(meta.tracks, newSlideIds);
    if (tracks.length) db.query("UPDATE services SET tracks = ? WHERE id = ?").run(JSON.stringify(tracks), id);
  });
  tx();
  return id;
}

register({
  name: "duplicate_service",
  title: "예배 복제",
  access: "add",
  description: "예배 순서 전체(슬라이드 포함)를 복사해 새 예배를 만든다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      title: { type: "string", description: "새 제목(생략 시 원본+' (사본)')" },
    },
    required: ["service_id"],
  },
  handler: ({ service_id, title }, { db, actor }) => {
    const src = db.query("SELECT * FROM services WHERE id = ?").get(service_id);
    if (!src) throw new Error(`unknown service: ${service_id}`);
    const slides = slidesOf(db, service_id);
    const d = importableDate(src.date);
    const meta = { ...src, date: d.date, title: title || `${src.title} (사본)`, tracks: tracksToPortable(parseTracks(src.tracks), slides) };
    const newId = writeService(db, meta, slides, actor);
    return d.date_replaced ? { service_id: newId, date_replaced: d.date_replaced } : { service_id: newId };
  },
});

register({
  name: "delete_service",
  title: "예배 삭제",
  access: "admin",
  description: "예배 순서를 삭제한다(슬라이드 연쇄 삭제).",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" } },
    required: ["service_id"],
  },
  handler: ({ service_id }, { db }) => {
    db.query("DELETE FROM services WHERE id = ?").run(service_id);
    return { ok: true };
  },
});

// ===== 공유 (export/import) — 한 예배 순서 전체가 공유 단위 =====

// 예배 → worship-service/v2(첨부 없이 · 크기 모름 bytes null) — **동기, 저장소를 부르지 않는다**.
// 클라우드 기록의 자동 스냅샷(하루 첫 고침 전 · 많이 지우기 전)이 쓴다: 첨부마다 R2 HEAD를 기다리면
// 그날 첫 저장이 첨부 수만큼 늦어졌다(리뷰 PR #33). export_service는 이 위에 크기·첨부를 채운다.
export function servicePayload(db, service_id) {
  const s = db.query("SELECT * FROM services WHERE id = ?").get(service_id);
  if (!s) throw new Error(`unknown service: ${service_id}`);
  const full = slidesOf(db, service_id);
  const slides = full.map(({ background, elements, transition, hidden }) =>
    ({ background, elements, transition, hidden }));
  // 사운드 트랙은 구간을 슬라이드 순번으로 바꿔 내보낸다(가져온 쪽에서 새 id에 다시 연결).
  const tracks = tracksToPortable(parseTracks(s.tracks), full);
  return toNfc({
    format: SHARE_FORMAT,
    title: s.title, date: s.date, worship_part: s.worship_part, theme_id: s.theme_id,
    theme_overrides: s.theme_overrides ? JSON.parse(s.theme_overrides) : null,
    transition: s.transition || "none",
    slides, tracks, assets: [], asset_refs: collectAssetUrls(slides, tracks).map((url) => ({ url, bytes: null })),
  });
}

register({
  name: "export_service",
  title: "예배 JSON으로 내보내기",
  access: "read",
  remote: false,  // 원격 MCP에서는 첨부 base64 대신 다운로드 링크(설계 3.7.5)
  description: "예배 순서 전체를 공유용 JSON(worship-service/v2)으로 내보낸다. 슬라이드·테마 커스텀·전환과 " +
    "첨부 이미지(assets, base64)까지 포함해 다른 머신에서도 그대로 재현된다. assets=false면 이미지 제외(가벼움).",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      assets: { type: "boolean", default: true, description: "첨부 이미지 파일을 함께 내보낼지" },
    },
    required: ["service_id"],
  },
  handler: async ({ service_id, assets = true }, { db, storage }) => {
    const payload = servicePayload(db, service_id);
    // 참조된 첨부 파일 목록 — assets=false 여도 항상 알려준다. 배경 영상은 수십~수백 MB가
    // 되기도 해서(base64는 1.33배로 커진다) 넣을지 말지 부르는 쪽이 판단할 수 있어야 한다.
    for (const ref of payload.asset_refs) {
      const head = await storage.head(assetKey(ref.url));
      ref.bytes = head ? head.size : null;
    }
    // base64로 번들 (다른 머신에서도 이미지·영상·음악 유지). 같은 파일은 한 번만.
    if (assets) {
      for (const { url } of payload.asset_refs) {
        const obj = await storage.get(assetKey(url));
        if (obj) payload.assets.push({ url, data_base64: Buffer.from(await obj.arrayBuffer()).toString("base64") });
      }
    }
    return payload;
  },
});

register({
  name: "import_service",
  title: "예배 JSON 가져오기",
  access: "add",
  description: "공유용 JSON(worship-service/v2)을 받아 새 예배 순서로 가져온다. get_service_snapshots의 payload를 넘기면 " +
    "그 시점의 예배가 새 예배로 되살아난다. 첨부(assets base64)가 든 예배 파일은 설치판에서만 받는다 — 클라우드에는 " +
    ".lyra·예배 파일 가져오기가 없고, 이미 올라간 /uploads 주소를 그대로 쓴다.",
  input_schema: {
    type: "object",
    properties: {
      payload: { type: "object", description: "worship-service/v2 객체" },
      title: { type: "string", description: "가져올 제목(생략 시 payload 제목 사용)" },
    },
    required: ["payload"],
  },
  handler: async ({ payload, title }, { db, storage, actor, local }) => {
    if (!payload || payload.format !== SHARE_FORMAT) {
      throw new Error(`unsupported format: ${payload?.format} (expected ${SHARE_FORMAT})`);
    }
    // 클라우드에는 예배 파일(.lyra·예전 JSON) 가져오기가 없다(오너 결정 2026-12-05) — 첨부를 품은 페이로드는 거절한다.
    // 첨부 없는 페이로드(스냅샷 되살리기 등)는 그대로 받는다. 설치판은 예전처럼 첨부를 복원한다(USB로 옮긴 .lyra).
    if (!local && (payload.assets || []).some((a) => a?.data_base64)) {
      throw Object.assign(new Error("클라우드에서는 첨부가 든 예배 파일(.lyra·예전 JSON)을 가져오지 않습니다 — 설치판에서 가져오세요. " +
        "첨부 없는 예배 JSON(예: get_service_snapshots의 payload)은 가져올 수 있습니다."), { code: "INVALID_INPUT" });
    }
    // 번들된 이미지 복원 → uploads에 저장하고 url을 새 경로로 매핑
    const map = {};
    for (const a of payload.assets || []) {
      if (!a?.url || !a?.data_base64) continue;
      const { url } = await saveUpload(storage, baseName(a.url), Buffer.from(a.data_base64, "base64"));
      map[a.url] = url;
    }
    const slidesIn = Array.isArray(payload.slides) ? payload.slides : [];
    const slides = Object.keys(map).length ? slidesIn.map((s) => remapAssets(s, map)) : slidesIn;
    const d = importableDate(payload.date);
    const meta = {
      title: title || payload.title || "가져온 예배",
      date: d.date,
      worship_part: payload.worship_part || "1부",
      theme_id: payload.theme_id || "dark-blue",
      theme_overrides: payload.theme_overrides || null,
      transition: payload.transition || null,
      tracks: remapTracks(payload.tracks, map),
    };
    const id = writeService(db, meta, slides, actor);
    return d.date_replaced ? { service_id: id, date_replaced: d.date_replaced } : { service_id: id };
  },
});
