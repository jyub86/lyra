// Cloudflare Access JWT 확인 (설계 3.6 · 3.7.3).
// Access가 앞에서 로그인을 끝내고 요청에 `Cf-Access-Jwt-Assertion`을 붙인다. Worker는 그 서명과
// aud·iss·exp를 확인해 **누구인지(주체)** 만 뽑는다. 역할은 교회 DO의 members / service_principals 표가 정한다.
//
// 무료 플랜 CPU(요청당 10ms)를 위해:
//   · WebCrypto(RS256)만 쓴다 — 외부 라이브러리 없음.
//   · JWKS와 가져온 CryptoKey를 **모듈 메모리**에 캐시한다(격리 공간이 살아 있는 동안 재사용).
//     네트워크 대기(fetch)는 CPU 시간에 잡히지 않는다.
//   · 모르는 kid가 오면(키 교체) 한 번 다시 가져온다 — 단, 30초에 한 번까지만.

const JWKS_TTL_MS = 60 * 60 * 1000;     // 1시간 — Access 키는 몇 주 단위로 바뀐다
const REFETCH_GAP_MS = 30 * 1000;
const LEEWAY_S = 60;                     // 시계 오차 허용

const cache = { url: null, at: 0, keys: new Map(), lastFetch: 0 };

const b64urlBytes = (s) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
};
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

export class AccessError extends Error {
  constructor(message, status = 403) { super(message); this.status = status; }
}

// "https://<팀>.cloudflareaccess.com" 형태로 맞춘다(끝의 / 제거, 스킴이 없으면 붙인다).
export function teamOrigin(teamDomain) {
  const t = String(teamDomain || "").trim().replace(/\/+$/, "");
  if (!t) return "";
  return /^https?:\/\//.test(t) ? t : `https://${t}`;
}

async function loadKeys(team, fetchImpl, now, force = false) {
  const url = `${team}/cdn-cgi/access/certs`;
  const fresh = cache.url === url && now - cache.at < JWKS_TTL_MS;
  if (fresh && !force) return cache.keys;
  if (force && now - cache.lastFetch < REFETCH_GAP_MS) return cache.keys;
  cache.lastFetch = now;
  const res = await fetchImpl(url, { cf: { cacheTtl: 300 } });
  if (!res.ok) throw new AccessError(`Access 인증서를 가져오지 못했습니다 (${res.status})`, 503);
  const { keys = [] } = await res.json();
  const map = new Map();
  for (const jwk of keys) {
    if (jwk.kty !== "RSA" || !jwk.kid) continue;
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    map.set(jwk.kid, key);
  }
  Object.assign(cache, { url, at: now, keys: map });
  return map;
}

// 테스트용: 캐시 비우기.
export function _resetAccessCache() { Object.assign(cache, { url: null, at: 0, keys: new Map(), lastFetch: 0 }); }

// token = Cf-Access-Jwt-Assertion 값. teamDomain = ACCESS_TEAM_DOMAIN, auds = ACCESS_AUD(쉼표로 여러 개 —
// 편집기 앱과 /mcp 앱은 AUD가 다르다).
// 반환: { kind: "user", id: 이메일 } | { kind: "bot", id: 서비스 토큰 Client ID }, claims
export async function verifyAccessJwt(token, { teamDomain, auds, fetchImpl = fetch, now = Date.now() } = {}) {
  const team = teamOrigin(teamDomain);
  const audList = String(auds || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!team || !audList.length) throw new AccessError("Access 설정(ACCESS_TEAM_DOMAIN·ACCESS_AUD)이 없습니다", 500);
  if (!token) throw new AccessError("로그인 정보가 없습니다(Cloudflare Access)", 401);

  const parts = String(token).split(".");
  if (parts.length !== 3) throw new AccessError("잘못된 Access 토큰입니다", 401);
  let header, claims;
  try { header = b64urlJson(parts[0]); claims = b64urlJson(parts[1]); }
  catch { throw new AccessError("잘못된 Access 토큰입니다", 401); }
  if (header.alg !== "RS256" || !header.kid) throw new AccessError("지원하지 않는 Access 토큰입니다", 401);

  let keys = await loadKeys(team, fetchImpl, now);
  if (!keys.has(header.kid)) keys = await loadKeys(team, fetchImpl, now, true);
  const key = keys.get(header.kid);
  if (!key) throw new AccessError("Access 토큰의 서명 키를 모릅니다", 401);

  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new AccessError("Access 토큰 서명이 맞지 않습니다", 401);

  const t = Math.floor(now / 1000);
  if (claims.iss !== team) throw new AccessError("Access 토큰 발급자(iss)가 다릅니다", 401);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => audList.includes(a))) throw new AccessError("이 앱용 Access 토큰이 아닙니다(aud)", 401);
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < t) throw new AccessError("Access 토큰이 만료됐습니다", 401);
  if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > t) throw new AccessError("Access 토큰이 아직 유효하지 않습니다", 401);

  return { identity: identityOf(claims), claims };
}

// 사람 = email, 서비스 토큰 = common_name(Client ID, sub는 빈 문자열).
export function identityOf(claims) {
  if (claims.email) return { kind: "user", id: String(claims.email).trim().toLowerCase() };
  if (claims.common_name) return { kind: "bot", id: String(claims.common_name) };
  throw new AccessError("Access 토큰에 사용자(email)도 서비스 토큰(common_name)도 없습니다", 403);
}

const LOCALHOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

// ── 개발용 인증 우회 ───────────────────────────────────────────────────────────────
// `wrangler dev`(로컬)에서만 쓴다. 두 조건이 **모두** 맞아야 열린다:
//   ① LYRA_DEV_AUTH_BYPASS="1" — wrangler.jsonc에 없다. `wrangler dev --var LYRA_DEV_AUTH_BYPASS:1`로만 켠다.
//   ② 요청 호스트가 localhost/127.0.0.1 — 배포된 Worker는 커스텀 도메인으로만 라우팅되므로 성립하지 않는다.
// 신원: x-lyra-dev-user(이메일) 또는 x-lyra-dev-bot(서비스 토큰 Client ID) 헤더, 없으면 LYRA_DEV_USER.
export function devIdentity(request, env) {
  if (env.LYRA_DEV_AUTH_BYPASS !== "1") return null;
  const host = new URL(request.url).hostname;
  if (!LOCALHOSTS.has(host)) return null;
  const bot = request.headers.get("x-lyra-dev-bot");
  if (bot) return { kind: "bot", id: bot };
  const user = request.headers.get("x-lyra-dev-user") || env.LYRA_DEV_USER;
  if (!user) throw new AccessError("개발용 우회: x-lyra-dev-user 헤더나 LYRA_DEV_USER가 없습니다", 401);
  return { kind: "user", id: String(user).trim().toLowerCase() };
}

