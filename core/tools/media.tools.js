// Media tools (design §8-2). Video background + media upload + PDF/image import.
//
// 런타임 중립(업로드·배경 지정·배경 라이브러리) — ctx.db / ctx.storage만 쓴다. 클라우드(DO)에도 실린다.
// ffmpeg·LibreOffice가 필요한 도구(import_pdf·make_loop_video·get_video_poster·probe_video)는
// media-local.tools.js(설치판 전용 모듈)에 있다 — 이 파일에는 네이티브 모듈 import가 **문자열로도** 없어야
// 클라우드 번들(wrangler/esbuild)이 그것들을 끌어오지 않는다(tests/runtime.test.js).
import { register } from "./registry.js";
import { saveUpload } from "../lib/uploads.js";
import { touchService, writeSlide } from "./_helpers.js";
import { ulid } from "../lib/ulid.js";


register({
  name: "upload_media",
  title: "미디어 올리기(base64)",
  access: "add",
  remote: false,  // 원격 MCP에서는 업로드 링크(create_upload)로 바뀐다(설계 3.7.5)
  description: "미디어 파일(영상/이미지)을 base64로 받아 저장하고 url을 반환한다. 브라우저 업로드는 POST /api/upload(멀티파트)를 쓴다.",
  input_schema: {
    type: "object",
    properties: {
      filename: { type: "string", description: "원본 파일명(확장자 포함)" },
      data_base64: { type: "string", description: "파일 내용 base64" },
    },
    required: ["filename", "data_base64"],
  },
  handler: async ({ filename, data_base64 }, { storage }) => {
    const bytes = Buffer.from(data_base64, "base64");
    return saveUpload(storage, filename, bytes);
  },
});

register({
  name: "set_video_background",
  title: "영상 배경 깔기",
  access: "change",
  description: "슬라이드 배경을 영상으로 설정한다(자동재생·음소거·반복 기본). 영상 위에 content 텍스트가 올라간다. " +
    "slide_ids로 여러 장에 같은 영상을 한 번에 깔 수 있고, 연속된 슬라이드가 같은 영상이면 발표 중 되감지 않고 이어서 재생된다.",
  input_schema: {
    type: "object",
    properties: {
      slide_id: { type: "string" },
      slide_ids: { type: "array", items: { type: "string" }, description: "여러 슬라이드에 같은 영상 배경 적용" },
      url: { type: "string", description: "영상 URL (예: /uploads/xxx.mp4)" },
      loop: { type: "boolean", default: true },
      muted: { type: "boolean", default: true },
      overlay_dim: { type: "number", default: 0.4, description: "가독성용 어둡게(0~1)" },
      playback_rate: { type: "number" },
    },
    required: ["url"],
  },
  handler: ({ slide_id, slide_ids, url, loop, muted, overlay_dim, playback_rate }, { db, actor }) => {
    const background = { type: "video", url, loop, muted, overlay_dim };
    if (playback_rate) background.playback_rate = playback_rate;
    const ids = [...new Set([...(slide_ids || []), ...(slide_id ? [slide_id] : [])])];
    if (!ids.length) throw new Error("slide_id 또는 slide_ids가 필요합니다");
    const services = new Set();
    const revs = {};
    const tx = db.transaction(() => {
      for (const id of ids) {
        const r = writeSlide(db, id, { background: JSON.stringify(background) }, { actor });
        if (!r) throw new Error(`unknown slide: ${id}`);
        revs[id] = r.rev;
        services.add(r.service_id);
      }
      for (const sid of services) touchService(db, sid);
    });
    tx();
    return { ok: true, background, count: ids.length, revs };
  },
});
// ---- 배경 라이브러리 ----
// 자주 쓰는 배경(주로 가사 뒤에 까는 루프 영상)을 이름 붙여 저장해 두고 매주 다시 쓴다.
// 예배가 아니라 앱 전체에 속한다(settings 한 줄에 JSON 배열).
const BG_KEY = "backgrounds";
function readBackgrounds(db) {
  const row = db.query("SELECT value FROM settings WHERE key = ?").get(BG_KEY);
  try { return JSON.parse(row?.value || "[]"); } catch { return []; }
}
function writeBackgrounds(db, list) {
  db.query("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(BG_KEY, JSON.stringify(list));
}

register({
  name: "list_backgrounds",
  title: "저장한 배경 목록",
  access: "read",
  description: "저장해 둔 배경 목록을 반환한다(가사 뒤에 까는 루프 영상 등 자주 쓰는 배경).",
  input_schema: { type: "object", properties: {} },
  handler: (_args, { db }) => ({ backgrounds: readBackgrounds(db) }),
});

register({
  name: "save_background",
  title: "배경 저장",
  access: "add",
  description: "배경을 이름 붙여 라이브러리에 저장한다. 같은 이름이 있으면 덮어쓴다. " +
    "여기 저장한 배경은 편집기 배경 고르기에서 여러 슬라이드에 한 번에 적용할 수 있다.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "표시 이름 (예: 잔잔한 물결 루프)" },
      background: { type: "object", description: "배경 객체(video/image/color/gradient)" },
    },
    required: ["name", "background"],
  },
  handler: ({ name, background }, { db }) => {
    const list = readBackgrounds(db);
    const existing = list.find((b) => b.name === name);
    if (existing) { existing.background = background; }
    else list.push({ id: ulid(), name, background });
    writeBackgrounds(db, list);
    return { ok: true, backgrounds: list };
  },
});

register({
  name: "remove_background",
  title: "저장한 배경 삭제",
  access: "change",
  description: "배경 라이브러리에서 항목을 제거한다(업로드된 영상 파일 자체는 남는다).",
  input_schema: {
    type: "object",
    properties: { background_id: { type: "string" } },
    required: ["background_id"],
  },
  handler: ({ background_id }, { db }) => {
    const list = readBackgrounds(db);
    const next = list.filter((b) => b.id !== background_id);
    if (next.length === list.length) throw new Error(`unknown background: ${background_id}`);
    writeBackgrounds(db, next);
    return { ok: true };
  },
});
