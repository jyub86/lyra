// Lyra 클라우드 Worker — 라우팅과 신원 확인만 한다(설계 2 · 3.1 · 3.7.2 나안).
//
//   정적 자산(편집기·발표·테마·글꼴)  → Static Assets가 Worker 없이 바로 준다(wrangler.jsonc).
//   /api/* · /ws · /mcp               → Access JWT 확인 → 교회 Durable Object로 **본문을 읽지 않고** 넘긴다.
//   /uploads/<sha256>.<ext>           → Access JWT 확인 → R2 media/<sha256>.<ext> (Range · 불변 캐시)
//   /uploads/posters/<sha256>.jpg     → R2 posters/<sha256>.jpg (영상 대표 프레임 — 브라우저가 업로드 때 만든다)
//   /api/upload-relay                 → 서명된 올리기 주소 → 본문을 그대로 R2에(uploads.js — R2 API 토큰이 없을 때·로컬)
//   /api/download                     → 서명된 내려받기 링크(get_download_link) → 미디어 파일
//                                       (이 둘은 서명이 곧 인증이다 — Access JWT를 보지 않는다. Access를 우회해 curl로
//                                        쓰려면 이 경로에 Bypass 앱이 필요하다: cloud/README.md)
//   /v/<토큰> · /v/<토큰>/data · /v/<토큰>/m/<sha256>.<ext> · /v/<토큰>/p/<영상 sha256>.jpg(대표 프레임)
//                                     → 공개 보기 링크(로그인 없음 — 이 경로만 Access Bypass). 토큰의 sha256을 DO에 물어
//                                       판단한다(view-links.js). 화면 파일은 /v/_/ 정적 자산(Worker를 거치지 않는다).
//   /_migrate/*                       → 이전 도구 전용(LYRA_MIGRATE_TOKEN이 있을 때만 열린다)
//
// 내보내기(PDF·이미지·.lyra)는 클라우드에 없다(오너 결정 2026-12-04 — 설치판에서만. Browser Run 바인딩도 뺐다).
//
// 무료 플랜(Worker CPU 요청당 10ms)에 맞춰 가볍게: JSON-RPC·도구 목록·결과 직렬화는 전부 DO가 한다.
// Worker가 하는 일은 JWT 서명 확인(WebCrypto, 키는 모듈 메모리에 캐시) + 헤더 정리 + 전달뿐이다.
import { AccessError, devIdentity, verifyAccessJwt } from "./access.js";
import { mediaContentType } from "./media.js";
import { verifyRelay, verifyDownload } from "./uploads.js";
import { TOKEN_RE, hashToken } from "./view-links.js";

export { Church } from "./church.js";

// Worker가 DO에 붙이는 내부 헤더. 밖에서 같은 이름으로 들어온 값은 **반드시 지운다**
// (DO는 바인딩으로만 닿으므로 Worker가 붙인 값만 믿는다).
const INTERNAL = ["x-lyra-actor", "x-lyra-migrate", "x-lyra-request-id", "x-lyra-internal", "x-lyra-view", "x-lyra-auth-exp"];
// DO에 넘길 필요가 없는 비밀(토큰·쿠키) — 로그·DO로 새지 않게 뺀다.
const SECRETS = ["cf-access-jwt-assertion", "cookie", "authorization", "cf-access-client-id", "cf-access-client-secret", "x-lyra-migrate-token", "x-lyra-dev-user", "x-lyra-dev-bot", "x-lyra-dev-exp"];

const MEDIA_NAME = /^[0-9a-f]{64}\.[a-z0-9]{1,10}$/;
const POSTER_NAME = /^posters\/[0-9a-f]{64}\.jpg$/;

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
const jsonRes = json;

// 반환: { identity, exp } — exp = Access 토큰 만료(초). 소켓은 한 번 받은 뒤 오래 열려 있으므로 DO가 이걸 기억해
// 만료 뒤에는 소켓으로 오는 발표 넘기기를 받지 않는다(편집기가 HTTP로 — Access를 다시 거친다).
async function authenticate(request, env) {
  const dev = devIdentity(request, env);
  if (dev) {
    // 개발용 우회에서만(localhost + LYRA_DEV_AUTH_BYPASS): 시험이 로그인 끝나는 때를 흉내 낸다 — 머리 x-lyra-dev-exp 또는
    // 쿠키 lyra-dev-exp(= 초, 브라우저 시험이 document.cookie로 둔다). 배포된 Worker에서는 devIdentity가 null이라 닿지 않는다.
    const e = Number(request.headers.get("x-lyra-dev-exp") || devCookie(request, "lyra-dev-exp"));
    return { identity: dev, exp: Number.isFinite(e) && e > 0 ? e : null, dev: true };
  }
  const { identity, claims } = await verifyAccessJwt(request.headers.get("cf-access-jwt-assertion"), {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    auds: env.ACCESS_AUD,
  });
  return { identity, exp: typeof claims?.exp === "number" ? claims.exp : null };
}

function devCookie(request, name) {
  const m = (request.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

// 개발용 우회에서 흉내 낸 로그인이 끝났으면 Access처럼 로그인 화면(다른 출처)으로 보낸다 — 편집기 fetch는 따라가다 실패하고
// (CORS) 소켓 다시 붙기도 실패한다(진짜 Access가 만료된 쿠키에 하는 일). 시험 전용 — 배포에서는 dev가 늘 거짓이다.
function devExpired(dev, exp) {
  return dev && exp && Date.now() / 1000 > exp;
}

// /ws는 브라우저가 늘 Origin을 붙인다 — 이 앱의 주소가 아니면 거절한다(다른 사이트가 로그인한 편집자의 쿠키로 소켓을 열어
// 발표 화면을 움직이는 것 — cross-site WebSocket hijacking). Origin이 없는 것은 브라우저가 아니다(시험 도구·스크립트 — 쿠키가 없다).
function wsOriginOk(request, url) {
  const o = request.headers.get("origin");
  return !o || o === url.origin;
}

// /api 쓰기(POST 등)도 같은 사이트 확인 — 다른 사이트의 페이지가 로그인한 편집자의 쿠키로 /api/tools를 부르는 것(CSRF)을 막는다.
// 브라우저는 Origin과 Sec-Fetch-Site를 붙인다: Origin이 이 앱이 아니거나 Sec-Fetch-Site가 same-origin·none이 아니면 거절
// (same-site = 같은 도메인의 다른 호스트도 거절 — 편집기는 늘 같은 주소에서 부른다).
// 둘 다 없는 것은 브라우저가 아니다(서비스 토큰 — 원격 MCP 도구·주보 자동화·방송실 PC 스크립트·curl): 그대로 통과(쿠키를 싣지 않는다).
function apiSameSite(request, url) {
  if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return true;
  if (!wsOriginOk(request, url)) return false;
  const sfs = request.headers.get("sec-fetch-site");
  return !sfs || sfs === "same-origin" || sfs === "none";
}

// 상수 시간 비교(이전 도구 토큰).
async function sameSecret(a, b) {
  if (!a || !b) return false;
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

function churchStub(env) {
  const id = env.CHURCH.idFromName(env.LYRA_CHURCH || "main");
  // 처음 만들 때만 의미가 있다(한국 가까이). 이미 있으면 무시된다.
  return env.CHURCH.get(id, { locationHint: env.LYRA_LOCATION_HINT || "apac" });
}

// 들어온 요청을 그대로(본문 스트림 포함) DO로. 내부 헤더는 지우고 새로 붙인다.
function forward(request, env, identity, extra = {}) {
  const headers = new Headers(request.headers);
  for (const h of [...INTERNAL, ...SECRETS]) headers.delete(h);
  headers.set("x-lyra-actor", JSON.stringify(identity));
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return churchStub(env).fetch(new Request(request, { headers }));
}

// ── /uploads/<sha256>.<ext> → R2 ────────────────────────────────────────────────
// 내용 주소라 바뀌지 않는다 → private, immutable. <video>는 Range 요청을 보낸다(206).
async function serveMedia(request, env, name, extraHeaders = null) {
  let key;
  if (MEDIA_NAME.test(name)) key = `media/${name}`;
  else if (POSTER_NAME.test(name)) key = name;
  else return new Response("not found", { status: 404 });
  const headers = new Headers({
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    // 같은 출처에서 올린 파일(SVG 등)을 문서로 직접 열었을 때 스크립트가 돌지 않게 — <img>·<video>로 쓰는 데는 영향 없음.
    "content-security-policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; sandbox",
    ...(extraHeaders || {}),
  });
  if (request.method === "HEAD") {
    const head = await env.MEDIA.head(key);
    if (!head) return new Response(null, { status: 404 });
    head.writeHttpMetadata(headers);
    if (!headers.has("content-type")) headers.set("content-type", mediaContentType(name));
    headers.set("etag", head.httpEtag);
    headers.set("content-length", String(head.size));
    return new Response(null, { headers });
  }
  if (request.method !== "GET") return new Response("method not allowed", { status: 405 });

  let obj;
  try {
    obj = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  } catch (e) {
    // 파일 밖 범위 등 — 크기를 알려 준다.
    const head = await env.MEDIA.head(key);
    if (!head) return new Response("not found", { status: 404 });
    return new Response("range not satisfiable", { status: 416, headers: { "content-range": `bytes */${head.size}` } });
  }
  if (!obj) return new Response("not found", { status: 404 });
  obj.writeHttpMetadata(headers);
  if (!headers.has("content-type")) headers.set("content-type", mediaContentType(name));
  headers.set("etag", obj.httpEtag);
  if (!("body" in obj) || !obj.body) {
    // onlyIf(If-None-Match 등) 조건에 걸림
    return new Response(null, { status: request.headers.has("if-none-match") ? 304 : 412, headers });
  }
  if (obj.range && request.headers.has("range")) {
    const r = obj.range;
    const offset = "suffix" in r && r.suffix != null ? Math.max(0, obj.size - r.suffix) : (r.offset ?? 0);
    const length = "suffix" in r && r.suffix != null ? Math.min(r.suffix, obj.size) : Math.min(r.length ?? obj.size - offset, obj.size - offset);
    // R2는 파일 밖 범위를 받으면 전체를 돌려준다 — 요청한 시작점이 파일 밖이면 416으로 알린다.
    const asked = /^bytes=(\d+)-/.exec(request.headers.get("range") || "");
    if (offset >= obj.size || length <= 0 || (asked && Number(asked[1]) >= obj.size)) {
      try { await obj.body.cancel(); } catch {}
      return new Response("range not satisfiable", { status: 416, headers: { "content-range": `bytes */${obj.size}` } });
    }
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set("content-length", String(length));
    return new Response(obj.body, { status: 206, headers });
  }
  headers.set("content-length", String(obj.size));
  return new Response(obj.body, { headers });
}

// ── 이전 도구 전용: 미디어 올리기·확인(R2 직접) ────────────────────────────────────────
// sha256은 R2가 직접 확인한다(put의 sha256 옵션) — Worker가 28MB를 해시하면 CPU 10ms를 넘는다.
async function migrateMedia(request, env, url) {
  const m = url.pathname.match(/^\/_migrate\/media\/([^/]+)$/);
  if (m && request.method === "PUT") {
    const name = m[1];
    if (!MEDIA_NAME.test(name)) return json({ error: "이름은 <sha256>.<ext> 형식이어야 합니다" }, 400);
    const key = `media/${name}`;
    const size = Number(request.headers.get("content-length"));
    const existing = await env.MEDIA.head(key);
    if (existing && existing.size === size) return json({ name, size, already: true });
    const obj = await env.MEDIA.put(key, request.body, {
      sha256: name.slice(0, 64),
      httpMetadata: { contentType: request.headers.get("content-type") || mediaContentType(name) },
    });
    return json({ name, size: obj.size, already: false });
  }
  if (url.pathname === "/_migrate/media-verify" && request.method === "POST") {
    const { names = [] } = await request.json().catch(() => ({}));
    if (!Array.isArray(names) || names.length > 200) return json({ error: "names는 200개 이하 배열" }, 400);
    const out = [];
    for (const name of names) {
      if (!MEDIA_NAME.test(name)) { out.push({ name, ok: false, error: "bad name" }); continue; }
      const h = await env.MEDIA.head(`media/${name}`);
      const sha = h?.checksums?.sha256 ? [...new Uint8Array(h.checksums.sha256)].map((b) => b.toString(16).padStart(2, "0")).join("") : null;
      out.push({ name, exists: !!h, size: h?.size ?? null, sha256: sha, content_type: h?.httpMetadata?.contentType ?? null });
    }
    return json({ items: out });
  }
  return null;
}

// ── /api/upload-relay — 서명된 올리기 주소(uploads.js signRelay) ───────────────────────────────
// R2 API 토큰이 없거나(로컬 wrangler dev) 쓰지 않기로 한 배포에서 브라우저가 여기로 PUT한다. Worker는 본문을
// **읽지 않고** R2 바인딩에 그대로 흘린다(스트리밍 — CPU는 거의 안 쓴다). 단일 PUT은 R2가 sha256을 확인한다.
async function relayUpload(request, env, url) {
  if (request.method !== "PUT") return jsonRes({ error: "PUT만 됩니다" }, 405);
  const p = await verifyRelay(env.LYRA_UPLOAD_SECRET, url.searchParams.get("d"), url.searchParams.get("sig"));
  if (!p || p.t === "dl") return jsonRes({ error: "올리기 주소가 맞지 않거나 만료됐습니다(15분)", code: "EXPIRED" }, 403);
  const len = Number(request.headers.get("content-length"));
  if (!request.body || !Number.isInteger(len) || len !== p.size) {
    return jsonRes({ error: `크기가 다릅니다(content-length ${request.headers.get("content-length")} ≠ ${p.size})`, code: "INVALID_INPUT" }, 400);
  }
  try {
    if (p.mpu) {
      const part = await env.MEDIA.resumeMultipartUpload(p.key, p.mpu).uploadPart(p.part, request.body);
      return jsonRes({ part: part.partNumber, etag: part.etag }, 200, { etag: part.etag });
    }
    const obj = await env.MEDIA.put(p.key, request.body, {
      ...(p.sha ? { sha256: p.sha } : {}),
      httpMetadata: { contentType: p.ct || mediaContentType(p.key) },
    });
    return jsonRes({ size: obj.size, etag: obj.etag }, 200, { etag: obj.httpEtag });
  } catch (e) {
    return jsonRes({ error: `R2에 쓰지 못했습니다: ${e.message}`, code: "UPLOAD_FAILED" }, 502);
  }
}

// ── /api/download — get_download_link가 만든 서명 링크(15분): R2 media/<sha256>.<ext>를 첨부 파일로 ──────────
async function download(request, env, url) {
  if (request.method !== "GET") return jsonRes({ error: "GET만 됩니다" }, 405);
  const p = await verifyDownload(env.LYRA_UPLOAD_SECRET, url.searchParams.get("d"), url.searchParams.get("sig"));
  if (!p) return jsonRes({ error: "링크가 맞지 않거나 만료됐습니다(15분) — get_download_link로 새로 받으세요", code: "EXPIRED" }, 403);
  if (p.kind !== "media" || !MEDIA_NAME.test(p.name || "")) return jsonRes({ error: "잘못된 링크입니다" }, 400);
  const obj = await env.MEDIA.get(`media/${p.name}`);
  if (!obj) return jsonRes({ error: "파일이 없습니다" }, 404);
  const headers = new Headers({ "content-length": String(obj.size), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  obj.writeHttpMetadata(headers);
  if (!headers.has("content-type")) headers.set("content-type", mediaContentType(p.name));
  const fname = String(p.filename || p.name).replace(/["\\\r\n]/g, "_");
  headers.set("content-disposition", `attachment; filename="${p.name}"; filename*=UTF-8''${encodeURIComponent(fname)}`);
  return new Response(obj.body, { headers });
}

// ── /v/<토큰> — 공개 보기 링크(로그인 없음) ─────────────────────────────────────────────────────
// Access는 이 경로만 Bypass로 열어 둔다(경로 한정 Bypass 앱 — docs/cloud-cutover.md). 그래서 여기서 받는 요청은
// **아무것도 믿지 않는다**: 토큰 모양만 보고, 판단(있나·취소·만료·이 예배 파일인가·하루 사용량)은 DO가 토큰의 sha256으로 한다.
// 화면 파일(HTML 뼈대·JS·CSS·글꼴·테마)은 /v/_/ 정적 자산이다(Worker를 안 거쳐 요청 한도와 무관).
// /p/<영상 sha256>.jpg = 그 영상의 대표 프레임(R2 posters/…) — 목록 보기가 영상을 다 틀지 않고 이걸 그린다.
const VIEW = /^\/v\/([A-Za-z0-9_-]{43})(?:\/(data)|\/m\/([0-9a-f]{64}\.[a-z0-9]{1,10})|\/p\/([0-9a-f]{64})\.jpg)?\/?$/;
const VIEW_HEADERS = {
  "x-robots-tag": "noindex, nofollow, noarchive",
  "referrer-policy": "no-referrer",          // 주소의 토큰이 다른 사이트로 새지 않게
  "x-content-type-options": "nosniff",
};
const VIEW_PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
  "img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
// 이 격리 공간(isolate)이 막아 둔 토큰 — 하루 한도·취소된 링크를 매번 DO에 묻지 않는다(메모리만, 잠깐).
const viewBlocked = new Map();   // sha256 → { until, status, body }

function viewJson(body, status, extra = {}) {
  return json(body, status, { ...VIEW_HEADERS, "cache-control": "no-store", ...extra });
}

async function askView(env, url, path, body) {
  const res = await churchStub(env).fetch(new Request(new URL(path, url.origin), {
    method: "POST",
    headers: { "content-type": "application/json", "x-lyra-view": "1" },
    body: JSON.stringify(body),
  }));
  return res;
}

async function view(request, env, url) {
  if (request.method !== "GET" && request.method !== "HEAD") return viewJson({ error: "GET만 됩니다" }, 405);
  const m = VIEW.exec(url.pathname);
  if (!m || !TOKEN_RE.test(m[1])) return viewJson({ error: "not found" }, 404);
  const [, token, isData, mediaName, posterSha] = m;
  const name = mediaName || (posterSha ? `posters/${posterSha}.jpg` : undefined);
  const h = await hashToken(token);
  // ① 짧은 시간 몰아치는 요청(같은 링크 · Cloudflare 위치별 근사) — 바인딩이 없으면(로컬 등) 건너뛴다.
  if (env.VIEW_RATE) {
    const { success } = await env.VIEW_RATE.limit({ key: h.slice(0, 32) });
    if (!success) return viewJson({ error: "요청이 너무 많습니다 — 잠시 뒤 다시 열어 주세요", code: "RATE_LIMITED" }, 429, { "retry-after": "60" });
  }
  if (!isData && !name) {
    // 뼈대 HTML(정적) — 토큰 판단은 화면이 /data를 부를 때 한다(DO 요청을 아낀다). 취소된 링크도 껍데기는 주고 화면이 이유를 보여 준다.
    const page = await env.ASSETS.fetch(new Request(new URL("/v/_/", url.origin), { method: "GET" }));
    if (!page.ok) return viewJson({ error: "화면을 찾을 수 없습니다" }, 500);
    const headers = new Headers(page.headers);
    for (const [k, v] of Object.entries(VIEW_HEADERS)) headers.set(k, v);
    headers.set("content-security-policy", VIEW_PAGE_CSP);
    headers.set("cache-control", "no-store");
    headers.set("x-frame-options", "DENY");
    return new Response(request.method === "HEAD" ? null : page.body, { status: 200, headers });
  }

  // 취소·만료·한도로 막아 둔 토큰은 DO에 다시 묻지 않는다(화면 껍데기는 위에서 늘 준다 — 이유는 화면이 /data로 알아서 보여 준다).
  const blocked = viewBlocked.get(h);
  if (blocked && blocked.until > Date.now()) return viewJson(blocked.body, blocked.status, blocked.status === 429 ? { "retry-after": "600" } : {});
  if (blocked) viewBlocked.delete(h);

  const res = await askView(env, url, isData ? "/_view/data" : "/_view/media", isData ? { h } : { h, name });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "오류" }));
    // 취소·만료·없음은 1분, 하루 한도는 10분 동안 이 격리 공간에서 바로 거절한다.
    if (res.status === 410 || (res.status === 404 && !name) || res.status === 429) {
      if (viewBlocked.size > 1000) viewBlocked.clear();
      viewBlocked.set(h, { until: Date.now() + (res.status === 429 ? 600_000 : 60_000), status: res.status, body });
    }
    return viewJson(body, res.status, res.status === 429 ? { "retry-after": String(body.retry_after || 600) } : {});
  }
  if (isData) {
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(VIEW_HEADERS)) headers.set(k, v);
    headers.set("cache-control", "no-store");
    return new Response(request.method === "HEAD" ? null : res.body, { status: 200, headers });
  }
  // 파일: 이 예배가 쓰는 것으로 확인됨 → R2. 내용 주소라 바뀌지 않지만 링크가 취소될 수 있어 1시간만 둔다.
  return serveMedia(request, env, name, { ...VIEW_HEADERS, "cache-control": "private, max-age=3600" });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    // 공개 보기 링크 — 로그인 없음. 다른 경로와 섞이지 않게 가장 먼저 가른다(아래 인증을 거치지 않는 건 이것과 서명 링크뿐).
    if (p.startsWith("/v/")) return view(request, env, url);
    const routed = p.startsWith("/api/") || p === "/ws" || p === "/mcp" || p.startsWith("/uploads/") || p.startsWith("/_migrate/");
    if (!routed) return new Response("not found", { status: 404 });

    // 서명 링크 — 서명이 인증이다(Access를 지나지 않는 curl도 쓸 수 있게).
    if (p === "/api/upload-relay") return relayUpload(request, env, url);
    if (p === "/api/download") return download(request, env, url);

    if (p === "/ws" && !wsOriginOk(request, url)) return json({ error: "다른 사이트에서 연 연결은 받지 않습니다", code: "FORBIDDEN" }, 403);
    if (p.startsWith("/api/") && !apiSameSite(request, url)) return json({ error: "다른 사이트에서 보낸 요청은 받지 않습니다", code: "FORBIDDEN" }, 403);

    let identity, authExp = null, dev = false;
    try {
      ({ identity, exp: authExp, dev = false } = await authenticate(request, env));
    } catch (e) {
      const status = e instanceof AccessError ? e.status : 500;
      return json({ error: e.message, code: status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN" }, status);
    }

    if (devExpired(dev, authExp)) {
      return new Response(null, { status: 302, headers: { location: "https://dev-access.invalid/cdn-cgi/access/login", "cache-control": "no-store" } });
    }

    if (p.startsWith("/uploads/")) return serveMedia(request, env, p.slice("/uploads/".length));
    // 내부 경로는 밖에서 못 부른다(Worker가 DO에 직접 붙이는 것만).
    if (p.startsWith("/api/_")) return jsonRes({ error: "not found" }, 404);
    if (p.startsWith("/_migrate/")) {
      // 이전 도구 전용 — 비밀 토큰이 설정돼 있고 맞을 때만. 끝나면 `wrangler secret delete LYRA_MIGRATE_TOKEN`.
      if (!env.LYRA_MIGRATE_TOKEN) return new Response("not found", { status: 404 });
      if (!(await sameSecret(request.headers.get("x-lyra-migrate-token"), env.LYRA_MIGRATE_TOKEN))) {
        return json({ error: "이전 도구 토큰이 맞지 않습니다" }, 403);
      }
      const media = await migrateMedia(request, env, url);
      if (media) return media;
      return forward(request, env, identity, { "x-lyra-migrate": "1" });
    }

    // 로그인 끝나는 때(Access 토큰 exp — 로그인할 때 정해지고 새로 고쳐도 늘지 않는다):
    //   /ws  → 소켓이 기억한다(지나면 소켓 넘기기 = AUTH_EXPIRED)
    //   /api → 사람이면 whoami가 auth_expires_at으로 알려 준다(편집기가 끝나기 전에 미리 알린다). 서비스 토큰은 expires_on(등록 만료) 그대로.
    const sendExp = authExp && (p === "/ws" || (p.startsWith("/api/") && identity?.kind === "user"));
    return forward(request, env, identity, sendExp ? { "x-lyra-auth-exp": String(authExp) } : {});
  },
};
