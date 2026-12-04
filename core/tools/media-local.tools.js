// 설치판 전용 미디어 도구 — LibreOffice·poppler·cwebp·ffmpeg + 서버 파일 경로(로컬 전용 경계).
// 설치판 런타임(core/runtime/local.js → core/tools/local-tools.js)만 이 모듈을 싣는다. 클라우드 번들에는 없다.
// 네이티브 모듈은 **핸들러 안에서** 문자열 그대로 동적 import한다(bun build --compile이 실행파일에 담는다).
import { register } from "./registry.js";
import { assetKey } from "../lib/uploads.js";
import { insertSlides } from "./slide.tools.js";
import { ulid } from "../lib/ulid.js";

// 로컬 전용: "/uploads/xxx.mp4"(서버 URL) 또는 절대 경로 → 실제 파일 경로. 경로 이탈(..)은 차단.
async function resolveVideoPath(storage, pathOrUrl) {
  const { existsSync } = await import("node:fs");
  const s = String(pathOrUrl || "");
  if (!s) throw new Error("path 또는 url이 필요합니다");
  if (s.startsWith("/uploads/") || s.startsWith("/render-cache/")) {
    const key = assetKey(s);
    if (!key) throw new Error("허용되지 않은 경로입니다");
    if (!(await storage.head(key))) throw new Error(`파일이 없습니다: ${s}`);
    return storage.localPath(key);
  }
  if (!existsSync(s)) throw new Error(`파일이 없습니다: ${s}`);
  return s;
}
const baseName = (p) => String(p || "").split(/[\\/]/).pop();
const stripExt = (n) => { const i = n.lastIndexOf("."); return i > 0 ? n.slice(0, i) : n; };

register({
  name: "import_pdf",
  title: "PPT·PDF·이미지 가져오기",
  access: "local",
  local: true,   // LibreOffice·poppler·cwebp + 서버 파일 경로
  description: "PPT(.pptx/.ppt/.odp)·PDF·이미지 파일(서버 경로)을 페이지별 이미지 슬라이드로 예배 순서에 추가한다. 라이브러리 검색 결과 가져오기에도 사용. 브라우저 업로드는 POST /api/import.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      path: { type: "string", description: "서버의 PDF/이미지 파일 경로" },
      position: { type: "integer", description: "삽입 시작 위치(생략 시 맨 끝)" },
    },
    required: ["service_id", "path"],
  },
  handler: async ({ service_id, path, position }, ctx) => {
    if (!ctx.db.query("SELECT id FROM services WHERE id = ?").get(service_id)) throw new Error(`unknown service: ${service_id}`);
    // 렌더 캐시 사용 — 미리 변환(prerender)해둔 자주 쓰는 PPT는 변환 없이 즉시 삽입.
    const { fileToSlidesFromPath } = await import("../lib/pdf-import.js");
    const slides = await fileToSlidesFromPath(ctx.storage, path);
    // 페이지별 add_slide를 반복하지 않고 한 트랜잭션으로 일괄 삽입(이벤트도 import_pdf 1회만).
    const slide_ids = insertSlides(ctx.db, service_id, slides, position, ctx.actor);
    return { slide_ids };
  },
});


// ---- 루프용 영상 만들기 ----
// 이음새가 안 맞는 영상(끝 프레임 ≠ 첫 프레임)은 반복할 때마다 툭 튄다. 발표 중에 손보는
// 게 아니라 미리 한 번 구워서 파일로 만든다 → 발표 때는 그냥 loop, 런타임 비용 0.
// 출력은 항상 H.264/무음이라 코덱 호환(H.265 등) 문제도 같이 해결된다.
register({
  name: "make_loop_video",
  title: "루프 영상 굽기",
  access: "local",
  local: true,   // ffmpeg
  description: "영상을 매끄럽게 반복되는(루프용) 영상으로 변환해 새 파일로 저장하고 url을 반환한다. " +
    "mode=crossfade(기본, 끝과 시작을 디졸브로 겹침 · 물·구름 같은 배경에 자연스러움) 또는 " +
    "pingpong(정방향+역방향 · 이음새 완전 일치, 길이 2배). 출력은 H.264 무음이라 어느 PC에서도 재생된다. " +
    "ffmpeg이 필요하다(없으면 설치 안내).",
  input_schema: {
    type: "object",
    properties: {
      url: { type: "string", description: "업로드된 영상 URL (예: /uploads/xxx.mp4) 또는 서버의 파일 절대경로" },
      mode: { type: "string", enum: ["crossfade", "pingpong"], default: "crossfade" },
      seconds: { type: "number", default: 1.5, description: "crossfade일 때 겹칠 시간(초). 영상 길이의 1/3로 제한됨" },
    },
    required: ["url"],
  },
  handler: async ({ url, mode, seconds }, { storage }) => {
    const { makeLoopVideo } = await import("../lib/ffmpeg.js");
    const inPath = await resolveVideoPath(storage, url);
    const outKey = `uploads/${ulid()}.mp4`;
    const out = storage.localPath(outKey);
    const { mkdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    mkdirSync(dirname(out), { recursive: true });
    const info = await makeLoopVideo(inPath, out, { mode: mode || "crossfade", seconds });
    const name = stripExt(baseName(String(url)));
    return {
      url: `/${outKey}`,
      filename: `${name}-loop.mp4`,
      mode: info.mode,
      source_seconds: +info.source.duration.toFixed(2),
      result_seconds: +info.result.duration.toFixed(2),
      source_codec: info.source.codec,
    };
  },
});

// 배경 영상 → 정지 이미지(대표 프레임). 이미지 내보내기가 <video> 대신 이걸 그린다.
// 결과는 render-cache에 캐시(키 = 경로+mtime+시각) → 같은 예배를 여러 번 내보내도 한 번만 뽑는다.
register({
  name: "get_video_poster",
  title: "영상 대표 프레임",
  access: "local",
  read: true,
  local: true,   // ffmpeg
  description: "영상의 대표 프레임을 정지 이미지로 뽑아 url을 반환한다(기본=중간 지점, seconds로 지정 가능). " +
    "이미지로 내보낼 때 배경 영상을 그리는 데 쓴다. 결과는 캐시된다. ffmpeg이 필요하다.",
  input_schema: {
    type: "object",
    properties: {
      url: { type: "string", description: "/uploads/… URL 또는 서버 파일 절대경로" },
      seconds: { type: "number", description: "뽑을 지점(초). 생략하면 영상 중간" },
    },
    required: ["url"],
  },
  handler: async ({ url, seconds }, { storage }) => {
    const { extractFrame } = await import("../lib/ffmpeg.js");
    const { keyFor } = await import("../lib/render-cache.js");
    const { statSync, mkdirSync } = await import("node:fs");
    const { dirname } = await import("node:path");
    const inPath = await resolveVideoPath(storage, url);
    const mtime = Math.floor(statSync(inPath).mtimeMs);
    const t = Number.isFinite(Number(seconds)) ? Number(seconds) : -1;
    const outKey = `render-cache/poster-${keyFor(inPath, mtime, `poster${t}`)}.jpg`;
    if (await storage.head(outKey)) return { url: `/${outKey}`, cached: true };
    const out = storage.localPath(outKey);
    mkdirSync(dirname(out), { recursive: true });
    const r = await extractFrame(inPath, out, t < 0 ? undefined : t);
    return { url: `/${outKey}`, cached: false, seconds: +r.seconds.toFixed(2) };
  },
});

register({
  name: "probe_video",
  title: "영상 정보 보기",
  access: "local",
  read: true,
  local: true,   // ffprobe
  description: "영상 파일의 길이·해상도·코덱을 반환한다(루프 변환·코덱 호환 확인용). ffmpeg(ffprobe)이 필요하다.",
  input_schema: {
    type: "object",
    properties: { url: { type: "string", description: "/uploads/… URL 또는 서버 파일 절대경로" } },
    required: ["url"],
  },
  handler: async ({ url }, { storage }) => {
    const { probeVideo, ffmpegAvailable } = await import("../lib/ffmpeg.js");
    const info = await probeVideo(await resolveVideoPath(storage, url));
    return { ...info, duration: +info.duration.toFixed(2), ffmpeg: ffmpegAvailable() };
  },
});
