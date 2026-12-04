// 클라우드판 런타임 전용 도구 — 설치판에도 같은 이름이 있지만 하는 일이 런타임마다 다른 것.
// 교회 DO가 runtime.loadRuntimeTools()로 싣는다(설치판은 core/tools/local-tools.js).
import { register } from "../../core/tools/registry.js";
// 글꼴 목록 — 설치판은 실행파일에 심은 자산을 읽는다(core/tools/font.tools.js). 클라우드는 같은 매니페스트를
// 번들에 JSON으로 담는다(글꼴 파일은 /fonts/ 정적 자산).
import FONTS from "../../data/fonts/fonts.json" with { type: "json" };
import { ROLES } from "../../core/tools/access.js";
import { readMcpLog } from "./mcp-guard.js";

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

// ── 내려받기 링크(설계 3.7.5) — .lyra 패키지나 미디어 파일 하나를 셸(curl)로 받을 수 있는 15분짜리 서명 주소 ──────
const LINK_TTL = 15 * 60;
register({
  name: "get_download_link",
  title: "내려받기 링크 만들기",
  access: "read",
  description: "예배 하나를 .lyra 패키지로(service_id), 또는 미디어 파일 하나를(url: /uploads/<sha256>.<ext>) 내려받을 15분짜리 주소를 돌려준다. " +
    "셸에서 curl -fL -o <파일> '<url>' 로 받는다. 패키지는 링크를 만든 사람의 권한으로 내려받을 때 다시 만든다(그 사이 바뀐 내용이 들어간다). " +
    "include_assets=false면 첨부 없이 참조만 담는다(가볍다). 결과에 파일 내용은 들어 있지 않다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string", description: ".lyra로 받을 예배" },
      include_assets: { type: "boolean", default: true, description: "패키지에 이미지·영상을 함께 담을지" },
      url: { type: "string", description: "받을 미디어 주소(/uploads/<sha256>.<ext>) — service_id 대신" },
    },
  },
  handler: async ({ service_id, include_assets = true, url }, ctx) => {
    const sign = ctx.cloud?.signDownload;
    if (!sign) throw Object.assign(new Error("내려받기 링크가 설정되지 않았습니다(LYRA_UPLOAD_SECRET이 필요합니다 — cloud/README.md)"), { code: "NOT_CONFIGURED" });
    if (!!service_id === !!url) throw Object.assign(new Error("service_id와 url 중 하나만 주세요"), { code: "INVALID_INPUT" });
    const exp = Math.floor(Date.now() / 1000) + LINK_TTL;
    const o = ctx.cloud.publicOrigin || "";
    const out = (path, extra) => ({ ...extra, url: o + path, expires_at: new Date(exp * 1000).toISOString(), curl: `curl -fL -o '${extra.filename}' '${o + path}'` });
    if (service_id) {
      const svc = ctx.db.get("SELECT id, title, date, worship_part FROM services WHERE id = ?", String(service_id));
      if (!svc) throw Object.assign(new Error(`없는 예배입니다: ${service_id}`), { code: "NOT_FOUND" });
      if (!ctx.cloud.identity) throw Object.assign(new Error("신원 정보가 없어 링크를 만들 수 없습니다"), { code: "FORBIDDEN" });
      const safe = (x) => String(x || "").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "_").slice(0, 80);
      const filename = `${svc.date}_${safe(svc.worship_part)}_${safe(svc.title)}${include_assets ? "" : "_참조만"}.lyra`;
      const path = await sign({ kind: "package", service_id: svc.id, include_assets: include_assets !== false, who: ctx.cloud.identity, exp });
      // 옮겨 온 파일의 CRC32가 아직이면 받을 때 409(MEDIA_PENDING)가 난다 — 지금 검사를 깨워 둔다.
      await ctx.cloud.kickMediaScan?.(100).catch?.(() => {});
      return out(path, { kind: "package", filename });
    }
    const m = /^\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/.exec(String(url).split(/[?#]/)[0]);
    if (!m) throw Object.assign(new Error("클라우드 미디어 주소(/uploads/<sha256>.<ext>)가 아닙니다"), { code: "INVALID_INPUT" });
    const head = await ctx.storage.head(`uploads/${m[1]}`);
    if (!head) throw Object.assign(new Error(`파일이 없습니다: ${url}`), { code: "NOT_FOUND" });
    const name = ctx.db.get("SELECT name FROM media WHERE key = ?", m[1])?.name || m[1];
    const path = await sign({ kind: "media", name: m[1], filename: name, exp });
    return out(path, { kind: "media", filename: name, bytes: head.size });
  },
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
