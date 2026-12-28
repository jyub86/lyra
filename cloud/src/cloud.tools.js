// 클라우드판 런타임 전용 도구 — 설치판에도 같은 이름이 있지만 하는 일이 런타임마다 다른 것.
// 교회 DO가 runtime.loadRuntimeTools()로 싣는다(설치판은 core/tools/local-tools.js).
import { register } from "../../core/tools/registry.js";
// 글꼴 목록 — 설치판은 실행파일에 심은 자산을 읽는다(core/tools/font.tools.js). 클라우드는 같은 매니페스트를
// 번들에 JSON으로 담는다(글꼴 파일은 /fonts/ 정적 자산).
import FONTS from "../../data/fonts/fonts.json" with { type: "json" };
import { ROLES } from "../../core/tools/access.js";
import { readMcpLog } from "./mcp-guard.js";
// 멤버 관리(관리자 · 원격 MCP 비노출) — 편집기 "👥 멤버 관리"
import "./members.tools.js";
// PPT 라이브러리(찾기·넣기는 원격 MCP에도 · 올리기·고치기·지우기는 편집자 이상 편집기만) — 편집기 "＋추가 → 📚 PPT 라이브러리"
import "./library.tools.js";
// 바꾼 기록 · 되돌리기(편집자·관리자만 · 원격 MCP 비노출) — 편집기 오른쪽 패널 "기록" 탭
import "./history.tools.js";
import "./media-library.tools.js";   // 올린 파일 보관함(편집자·관리자 · 원격 MCP 비노출)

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
      crc32: { type: "integer", description: "CRC32(선택 — 기록만 한다)" },
      duration: { type: "number", description: "영상·오디오 길이(초, 선택)" },
      width: { type: "integer" }, height: { type: "integer" },
      codec: { type: "string", description: "영상 코덱(예: avc1.64001f, 선택)" },
      poster_for: { type: "string", description: "대표 프레임일 때: 영상 주소(/uploads/<sha256>.<ext>)" },
    },
    required: ["filename", "bytes", "sha256"],
  },
  handler: async (args, ctx) => absolutize(await uploadsOf(ctx).create(args, ctx.actor), ctx),
});

// 셸(curl)에 줄 주소는 절대 주소여야 한다 — relay 주소는 같은 호스트의 경로라 요청이 들어온 주소를 앞에 붙인다.
function absolutize(r, ctx) {
  const o = ctx.cloud?.publicOrigin;
  if (!o || !r) return r;
  const abs = (u) => (typeof u === "string" && u.startsWith("/") ? o + u : u);
  if (Array.isArray(r.urls)) r.urls = r.urls.map(abs);
  if (r.curl && r.urls?.[0]) r.curl = r.curl.replace("<urls[0]>", r.urls[0]);
  return r;
}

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

// ── 내려받기 링크(설계 3.7.5) — 미디어 파일 하나를 셸(curl)로 받을 수 있는 15분짜리 서명 주소 ──────
// 클라우드에는 내보내기가 없다(오너 결정 2026-12-04: PDF·이미지·.lyra는 설치판에서만) — 예배 .lyra 링크는 없앴다.
const LINK_TTL = 15 * 60;
register({
  name: "get_download_link",
  title: "미디어 내려받기 링크 만들기",
  access: "read",
  description: "미디어 파일 하나(url: /uploads/<sha256>.<ext>)를 내려받을 15분짜리 주소를 돌려준다. 셸에서 curl -fL -o <파일> '<url>' 로 받는다. " +
    "결과에 파일 내용은 들어 있지 않다. 예배를 파일(PDF·이미지·.lyra)로 내보내는 일은 클라우드에서 하지 않는다 — 보여 줄 때는 보기 링크(create_view_link)를 쓴다.",
  input_schema: {
    type: "object",
    properties: { url: { type: "string", description: "받을 미디어 주소(/uploads/<sha256>.<ext>)" } },
    required: ["url"],
  },
  handler: async ({ url }, ctx) => {
    const sign = ctx.cloud?.signDownload;
    if (!sign) throw Object.assign(new Error("내려받기 링크가 설정되지 않았습니다(LYRA_UPLOAD_SECRET이 필요합니다 — cloud/README.md)"), { code: "NOT_CONFIGURED" });
    const exp = Math.floor(Date.now() / 1000) + LINK_TTL;
    const o = ctx.cloud.publicOrigin || "";
    const m = /^\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/.exec(String(url).split(/[?#]/)[0]);
    if (!m) throw Object.assign(new Error("클라우드 미디어 주소(/uploads/<sha256>.<ext>)가 아닙니다"), { code: "INVALID_INPUT" });
    const head = await ctx.storage.head(`uploads/${m[1]}`);
    if (!head) throw Object.assign(new Error(`파일이 없습니다: ${url}`), { code: "NOT_FOUND" });
    const filename = ctx.db.get("SELECT name FROM media WHERE key = ?", m[1])?.name || m[1];
    const path = await sign({ kind: "media", name: m[1], filename, exp });
    return { kind: "media", filename, bytes: head.size, url: o + path, expires_at: new Date(exp * 1000).toISOString(), curl: `curl -fL -o '${filename}' '${o + path}'` };
  },
});

// ── 공개 보기 링크(/v/<토큰>) — 로그인 없이 예배 하나를 보기만(view-links.js) ─────────────────────────────
// 편집자·관리자만(min_role editor — 주보 봇·검토자는 못 만든다). 원격 MCP에도 같은 규칙으로 보인다.
const viewOf = (ctx) => {
  if (!ctx.cloud?.views) throw Object.assign(new Error("보기 링크는 클라우드에서만 씁니다"), { code: "NOT_CONFIGURED" });
  return ctx.cloud.views;
};
const EXPIRES_ON = { type: "string", description: "만료 — YYYY-MM-DD(그날 끝까지, 한국 시간) 또는 시간대가 있는 시각(예: 2026-12-06T13:00+09:00 = 예배가 끝나는 시각까지). " +
  "비우면 예배일 + 14일(이미 지난 예배면 오늘 + 14일). 최대 365일." };
const INCLUDE_HIDDEN = { type: "boolean", description: "숨긴 장(발표에서 건너뛰는 장)도 보여 줄지. true = \"숨김\" 표시와 함께 보인다(그 장의 사진·영상도). " +
  "false = 숨긴 장은 장도 파일도 빠진다 — 교회 밖 사람에게 보낼 링크라면 false." };

register({
  name: "create_view_link",
  title: "보기 링크 만들기",
  access: "change",
  min_role: "editor",
  description: "예배 하나를 로그인 없이 볼 수 있는 공개 주소(https://<호스트>/v/<토큰>)를 만든다. 보는 사람은 보기만 한다 — 전체 장을 한눈에(목록) 보고 " +
    "한 장씩 크게 넘겨 본다(편집·발표 조작 없음). 숨긴 장은 기본으로 \"숨김\" 표시와 함께 보인다(include_hidden:false면 빠진다). " +
    "**주소는 이 결과에서 한 번만 보인다**(서버에는 토큰의 해시만 남는다) — 잃어버리면 새로 만들고 예전 것은 취소한다. " +
    "주소를 아는 사람은 누구나 볼 수 있으니 필요한 사람에게만 보내라.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" }, expires_on: EXPIRES_ON, include_hidden: { ...INCLUDE_HIDDEN, default: true } },
    required: ["service_id"],
  },
  handler: async ({ service_id, expires_on, include_hidden }, ctx) =>
    viewOf(ctx).create({ service_id, expires_on, include_hidden, actor: ctx.actor, origin: ctx.cloud.publicOrigin }),
});

register({
  name: "list_view_links",
  title: "보기 링크 목록",
  access: "read",
  min_role: "editor",
  description: "보기 링크 목록(만든 사람·만료·숨긴 장 포함 여부·취소·상태·요청 수). 주소(토큰)는 들어 있지 않다 — hint(끝 4자)로 구분한다. service_id를 주면 그 예배 것만.",
  input_schema: { type: "object", properties: { service_id: { type: "string" } } },
  handler: ({ service_id }, ctx) => ({ links: viewOf(ctx).list({ service_id }), limits: viewOf(ctx).limits }),
});

register({
  name: "update_view_link",
  title: "보기 링크 고치기(만료일 · 숨긴 장)",
  access: "change",
  min_role: "editor",
  description: "보기 링크의 만료(늘리거나 줄이기 — 날짜 또는 시각)나 숨긴 장 포함 여부를 바꾼다. 둘 중 하나 이상. 다음 요청부터 바로 듣는다. " +
    "취소한 링크는 되살리지 않는다.",
  input_schema: {
    type: "object",
    properties: { link_id: { type: "string" }, expires_on: EXPIRES_ON, include_hidden: INCLUDE_HIDDEN },
    required: ["link_id"],
  },
  handler: ({ link_id, expires_on, include_hidden }, ctx) => viewOf(ctx).update({ link_id, expires_on, include_hidden }),
});

register({
  name: "revoke_view_link",
  title: "보기 링크 취소",
  access: "change",
  min_role: "editor",
  description: "보기 링크를 취소한다. 다음 요청부터 바로 막힌다(이미 열려 있는 화면은 받아 둔 장까지만 보이고, 새 파일은 못 받으며 다시 확인할 때 닫힌다).",
  input_schema: { type: "object", properties: { link_id: { type: "string" } }, required: ["link_id"] },
  handler: ({ link_id }, ctx) => viewOf(ctx).revoke({ link_id, actor: ctx.actor }),
});

// ── MCP 관리(설계 3.7.3) — 편집기(관리자)에서만. 원격 MCP에는 내놓지 않는다 ───────────────────────────
register({
  name: "set_mcp_max_role",
  title: "MCP 역할 상한 바꾸기",
  access: "admin",
  remote: false,
  description: "원격 MCP로 접속한 사람의 역할 상한을 바꾼다(기본 editor). admin으로 올리면 관리 도구(예배 삭제 등)도 MCP에 보인다 — " +
    "LLM 실수 한 번이 예배 삭제로 이어질 수 있으니 필요할 때만. reviewer로 내리면 MCP는 읽기만 된다.",
  input_schema: { type: "object", properties: { role: { type: "string", enum: ROLES } }, required: ["role"] },
  handler: ({ role }, { db }) => {
    if (!ROLES.includes(role)) throw Object.assign(new Error(`역할은 ${ROLES.join("·")} 중 하나입니다`), { code: "INVALID_INPUT" });
    db.run("INSERT INTO settings (key, value) VALUES ('mcp_max_role', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", role);
    return { ok: true, mcp_max_role: role };
  },
});

register({
  name: "list_mcp_log",
  title: "MCP 쓰기 기록 보기",
  access: "read",
  remote: false,
  description: "원격 MCP로 들어온 쓰기 호출 기록(누가·언제·어떤 도구·성공 여부)을 최근 것부터 돌려준다. 인자·결과는 기록하지 않는다. 관리자만.",
  input_schema: { type: "object", properties: { limit: { type: "integer", default: 100 }, actor: { type: "string" } } },
  handler: (args, { db, actor }) => {
    if (actor?.role !== "admin") throw Object.assign(new Error("관리자만 볼 수 있습니다"), { code: "FORBIDDEN" });
    const max = db.get("SELECT value FROM settings WHERE key = 'mcp_max_role'")?.value || "editor";
    return { ...readMcpLog(db, args), mcp_max_role: max };
  },
});
