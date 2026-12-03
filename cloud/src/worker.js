// Lyra 클라우드 Worker — 라우팅과 신원 확인만 한다(설계 2 · 3.1 · 3.7.2 나안).
//
//   정적 자산(편집기·발표·테마·글꼴)  → Static Assets가 Worker 없이 바로 준다(wrangler.jsonc).
//   /api/* · /ws · /mcp               → Access JWT 확인 → 교회 Durable Object로 **본문을 읽지 않고** 넘긴다.
//   /uploads/<sha256>.<ext>           → Access JWT 확인 → R2 media/<sha256>.<ext> (Range · 불변 캐시)
//   /_migrate/*                       → 이전 도구 전용(LYRA_MIGRATE_TOKEN이 있을 때만 열린다)
//
// 무료 플랜(Worker CPU 요청당 10ms)에 맞춰 가볍게: JSON-RPC·도구 목록·결과 직렬화는 전부 DO가 한다.
// Worker가 하는 일은 JWT 서명 확인(WebCrypto, 키는 모듈 메모리에 캐시) + 헤더 정리 + 전달뿐이다.
import { AccessError, devIdentity, verifyAccessJwt } from "./access.js";
import { mediaContentType } from "./media.js";

export { Church } from "./church.js";

// Worker가 DO에 붙이는 내부 헤더. 밖에서 같은 이름으로 들어온 값은 **반드시 지운다**
// (DO는 바인딩으로만 닿으므로 Worker가 붙인 값만 믿는다).
const INTERNAL = ["x-lyra-actor", "x-lyra-migrate", "x-lyra-request-id"];
// DO에 넘길 필요가 없는 비밀(토큰·쿠키) — 로그·DO로 새지 않게 뺀다.
const SECRETS = ["cf-access-jwt-assertion", "cookie", "authorization", "cf-access-client-id", "cf-access-client-secret", "x-lyra-migrate-token", "x-lyra-dev-user", "x-lyra-dev-bot"];

const MEDIA_NAME = /^[0-9a-f]{64}\.[a-z0-9]{1,10}$/;

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

async function authenticate(request, env) {
  const dev = devIdentity(request, env);
  if (dev) return dev;
  const { identity } = await verifyAccessJwt(request.headers.get("cf-access-jwt-assertion"), {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    auds: env.ACCESS_AUD,
  });
  return identity;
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
async function serveMedia(request, env, name) {
  if (!MEDIA_NAME.test(name)) return new Response("not found", { status: 404 });
  const key = `media/${name}`;
  const headers = new Headers({
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    const routed = p.startsWith("/api/") || p === "/ws" || p === "/mcp" || p.startsWith("/uploads/") || p.startsWith("/_migrate/");
    if (!routed) return new Response("not found", { status: 404 });

    let identity;
    try {
      identity = await authenticate(request, env);
    } catch (e) {
      const status = e instanceof AccessError ? e.status : 500;
      return json({ error: e.message, code: status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN" }, status);
    }

    if (p.startsWith("/uploads/")) return serveMedia(request, env, p.slice("/uploads/".length));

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

    return forward(request, env, identity);
  },
};
