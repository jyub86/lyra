// 클라우드판 런타임 전용 도구 — 설치판에도 같은 이름이 있지만 하는 일이 런타임마다 다른 것.
// 교회 DO가 runtime.loadRuntimeTools()로 싣는다(설치판은 core/tools/local-tools.js).
import { register } from "../../core/tools/registry.js";
// 글꼴 목록 — 설치판은 실행파일에 심은 자산을 읽는다(core/tools/font.tools.js). 클라우드는 같은 매니페스트를
// 번들에 JSON으로 담는다(글꼴 파일은 /fonts/ 정적 자산).
import FONTS from "../../data/fonts/fonts.json" with { type: "json" };

// 설치판 content_status는 원본 폴더(data/source/*.json)까지 본다. 클라우드는 **DB가 원본**이라
// 표의 행 수만 본다(원본 파일 칸은 비운다). 0행이면 아직 이전 도구로 옮기지 않은 것.
const CONTENT = [
  { file: "bible.json", table: "bible_verses", label: "성경" },
  { file: "hymns.json", table: "hymns", label: "찬송가" },
  { file: "readings.json", table: "responsive_readings", label: "교독문" },
  { file: "songs.json", table: "songs", label: "찬양 가사", optional: true },
];

function countRows(db, table) {
  try { return db.get(`SELECT COUNT(*) AS c FROM ${table}`).c; } catch { return null; }
}

register({
  name: "content_status",
  title: "콘텐츠 등록 상태 보기",
  access: "read",
  description: "성경·찬송가·교독문·찬양 가사가 DB에 몇 개 등록돼 있는지 반환한다. 클라우드는 DB가 원본이라 원본 파일(data/source) 항목은 비어 있다. " +
    "state: ok(등록됨) · empty(아직 옮기지 않음) · no-table(표 없음).",
  input_schema: { type: "object", properties: {} },
  handler: (_args, { db }) => ({
    source_dir: null,
    cloud: true,
    items: CONTENT.map((c) => {
      const rows = countRows(db, c.table);
      return {
        file: c.file, label: c.label, table: c.table, optional: !!c.optional,
        rows: rows ?? 0, file_exists: false, file_bytes: 0,
        state: rows === null ? "no-table" : rows > 0 ? "ok" : "empty",
      };
    }),
  }),
});

register({
  name: "list_fonts",
  title: "글꼴 목록",
  access: "read",
  description: "사용 가능한 self-host 웹폰트 목록을 반환한다. 각 항목의 family를 요소 font 또는 서비스 기본 글꼴로 지정한다.",
  input_schema: { type: "object", properties: {} },
  handler: () => ({ fonts: Array.isArray(FONTS) ? FONTS : [] }),
});

// ── 미디어 업로드(설계 3.5 · 3.7.5) — 바이트는 R2로 바로 간다. 편집기·셸(Claude Code) 공용 ──────────────
const uploadsOf = (ctx) => {
  const u = ctx.cloud?.uploads;
  if (!u) throw Object.assign(new Error("업로드를 쓸 수 없는 런타임입니다"), { code: "NOT_CONFIGURED" });
  return u;
};

register({
  name: "create_upload",
  title: "파일 올리기 시작",
  access: "add",
  description: "이미지·영상·오디오 파일을 올릴 주소를 받는다. 같은 내용(sha256)이 이미 있으면 already=true와 url을 바로 돌려준다. " +
    "아니면 urls에 PUT으로 올린 뒤(멀티파트면 조각마다 — 응답의 ETag를 모은다) finish_upload를 부른다. " +
    "셸에서는 sha256sum·wc -c로 값을 구하고 curl -X PUT --data-binary @파일 로 올린다. 주소는 15분 동안 유효하다. " +
    "영상은 H.264(MP4)여야 발표 PC에서 안전하게 재생된다(편집기는 올리기 전에 확인한다). poster_for를 주면 그 영상의 대표 프레임(JPEG)을 올린다.",
  input_schema: {
    type: "object",
    properties: {
      filename: { type: "string", description: "원래 파일명(확장자로 종류를 정한다)" },
      bytes: { type: "integer", description: "파일 크기(바이트)" },
      sha256: { type: "string", description: "파일 내용의 sha256(64자리 16진수)" },
      crc32: { type: "integer", description: "CRC32(선택 — .lyra 내보내기에 쓴다. 없으면 서버가 나중에 계산)" },
      duration: { type: "number", description: "영상·오디오 길이(초, 선택)" },
      width: { type: "integer" }, height: { type: "integer" },
      codec: { type: "string", description: "영상 코덱(예: avc1.64001f, 선택)" },
      poster_for: { type: "string", description: "대표 프레임일 때: 영상 주소(/uploads/<sha256>.<ext>)" },
    },
    required: ["filename", "bytes", "sha256"],
  },
  handler: (args, ctx) => uploadsOf(ctx).create(args, ctx.actor),
});

register({
  name: "finish_upload",
  title: "파일 올리기 마치기",
  access: "add",
  description: "create_upload로 받은 주소에 다 올린 뒤 부른다. 크기(와 가능하면 sha256)를 확인하고 미디어 목록에 등록한 뒤 " +
    "슬라이드에 쓸 url(/uploads/<sha256>.<ext>)을 돌려준다. 멀티파트면 parts=[{part, etag}]가 필요하다.",
  input_schema: {
    type: "object",
    properties: {
      upload_id: { type: "string" },
      parts: { type: "array", items: { type: "object", properties: { part: { type: "integer" }, etag: { type: "string" } }, required: ["part", "etag"] } },
    },
    required: ["upload_id"],
  },
  handler: (args, ctx) => uploadsOf(ctx).finish(args, ctx.actor),
});

register({
  name: "cancel_upload",
  title: "파일 올리기 취소",
  access: "add",
  description: "끝내지 않은 업로드를 취소한다(멀티파트 조각도 지운다).",
  input_schema: { type: "object", properties: { upload_id: { type: "string" } }, required: ["upload_id"] },
  handler: (args, ctx) => uploadsOf(ctx).cancel(args, ctx.actor),
});

// 설치판 get_video_poster는 ffmpeg으로 대표 프레임을 뽑는다(로컬 전용). 클라우드는 업로드 때 브라우저가 만든
// posters/<sha256>.jpg를 돌려준다(없으면 오류 → 내보내기 화면은 <video> 첫 프레임으로 그린다).
register({
  name: "get_video_poster",
  title: "영상 대표 프레임",
  access: "read",
  remote: false,   // 설계 3.7.4 비노출 — 내보내기 화면(HTTP)만 쓴다
  description: "배경 영상의 대표 프레임(정지 이미지) 주소를 돌려준다. 클라우드는 업로드 때 만든 JPEG(/uploads/posters/<sha256>.jpg)를 쓴다. " +
    "seconds(지점 지정)는 클라우드에서는 무시한다.",
  input_schema: { type: "object", properties: { url: { type: "string" }, seconds: { type: "number" } }, required: ["url"] },
  handler: async ({ url }, { db, storage }) => {
    const m = /^\/uploads\/([0-9a-f]{64})\.[a-z0-9]{1,10}$/.exec(String(url || "").split(/[?#]/)[0]);
    if (!m) throw Object.assign(new Error("클라우드 미디어 주소가 아닙니다"), { code: "INVALID_INPUT" });
    // LIKE는 DO에서 패턴 50바이트까지라(설계 3.2) 앞 64자를 직접 비교한다.
    const row = db.get("SELECT poster_key FROM media WHERE substr(key, 1, 64) = ? AND poster_key IS NOT NULL", m[1]);
    if (row?.poster_key) return { url: `/uploads/${row.poster_key}`, cached: true };
    throw Object.assign(new Error("대표 프레임이 없습니다(이 영상은 대표 프레임 없이 올라갔습니다)"), { code: "NOT_FOUND" });
  },
});
