// Access JWT 확인(cloud/src/access.js) — 키를 직접 만들어 서명한 토큰으로 시험한다(네트워크 없음).
import { test, expect, describe, beforeEach } from "bun:test";
import { verifyAccessJwt, identityOf, teamOrigin, devIdentity, _resetAccessCache } from "../src/access.js";

const TEAM = "https://example-team.cloudflareaccess.com";
const b64u = (b) => Buffer.from(b).toString("base64url");
const enc = (o) => b64u(JSON.stringify(o));

async function keyPair() {
  return crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
}
const A = await keyPair(), B = await keyPair();
const jwkOf = async (kp, kid) => ({ ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid, alg: "RS256" });
const KEYS = [await jwkOf(A, "kA")];

async function sign(claims, { kp = A, kid = "kA", alg = "RS256" } = {}) {
  const h = enc({ alg, kid, typ: "JWT" }), p = enc(claims);
  const s = b64u(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(`${h}.${p}`)));
  return `${h}.${p}.${s}`;
}
const now = Math.floor(Date.now() / 1000);
const base = { iss: TEAM, aud: ["aud-editor"], exp: now + 600, iat: now, nbf: now, email: "Kim@Example.org", type: "app" };
let fetches = 0;
const fetchKeys = (keys = KEYS) => async (url) => { fetches++; expect(url).toBe(`${TEAM}/cdn-cgi/access/certs`); return new Response(JSON.stringify({ keys })); };
const opts = (extra = {}) => ({ teamDomain: "example-team.cloudflareaccess.com", auds: "aud-mcp, aud-editor", fetchImpl: fetchKeys(), ...extra });

beforeEach(() => { _resetAccessCache(); fetches = 0; });

describe("verifyAccessJwt", () => {
  test("올바른 토큰 → 이메일(소문자), JWKS는 한 번만 가져와 캐시", async () => {
    const t = await sign(base);
    const r = await verifyAccessJwt(t, opts());
    expect(r.identity).toEqual({ kind: "user", id: "kim@example.org" });
    await verifyAccessJwt(t, opts());
    expect(fetches).toBe(1);
  });

  test("서비스 토큰 → common_name(Client ID)", async () => {
    const t = await sign({ ...base, email: undefined, sub: "", common_name: "abc.access" });
    expect((await verifyAccessJwt(t, opts())).identity).toEqual({ kind: "bot", id: "abc.access" });
  });

  test("aud가 설정 목록에 없으면 거절", async () => {
    const t = await sign({ ...base, aud: ["someone-else"] });
    await expect(verifyAccessJwt(t, opts())).rejects.toThrow(/aud/);
  });

  test("발급자(iss)가 다르면 거절", async () => {
    const t = await sign({ ...base, iss: "https://evil.cloudflareaccess.com" });
    await expect(verifyAccessJwt(t, opts())).rejects.toThrow(/iss/);
  });

  test("만료됐으면 거절(60초 여유)", async () => {
    await expect(verifyAccessJwt(await sign({ ...base, exp: now - 120 }), opts())).rejects.toThrow(/만료/);
    expect((await verifyAccessJwt(await sign({ ...base, exp: now - 30 }), opts())).identity.id).toBe("kim@example.org");
  });

  test("다른 키로 서명했으면 거절 · 본문을 바꾸면 거절", async () => {
    await expect(verifyAccessJwt(await sign(base, { kp: B }), opts())).rejects.toThrow(/서명/);
    const [h, , s] = (await sign(base)).split(".");
    await expect(verifyAccessJwt(`${h}.${enc({ ...base, email: "admin@example.org" })}.${s}`, opts())).rejects.toThrow(/서명/);
  });

  test("alg none·HS256은 거절", async () => {
    const t = `${enc({ alg: "none", kid: "kA" })}.${enc(base)}.`;
    await expect(verifyAccessJwt(t, opts())).rejects.toThrow(/지원하지 않는/);
    await expect(verifyAccessJwt(await sign(base, { alg: "HS256" }), opts())).rejects.toThrow(/지원하지 않는/);
  });

  test("모르는 kid → 키를 다시 가져온다(키 교체)", async () => {
    const both = [...KEYS, await jwkOf(B, "kB")];
    let n = 0;
    const f = async () => { n++; return new Response(JSON.stringify({ keys: n === 1 ? KEYS : both })); };
    await verifyAccessJwt(await sign(base), opts({ fetchImpl: f }));
    const r = await verifyAccessJwt(await sign(base, { kp: B, kid: "kB" }), opts({ fetchImpl: f, now: Date.now() + 31_000 }));
    expect(r.identity.id).toBe("kim@example.org");
    expect(n).toBe(2);
  });

  test("토큰이 없거나 설정이 없으면 거절", async () => {
    await expect(verifyAccessJwt(null, opts())).rejects.toThrow(/로그인/);
    await expect(verifyAccessJwt(await sign(base), opts({ auds: "" }))).rejects.toThrow(/설정/);
  });

  test("identityOf · teamOrigin", () => {
    expect(() => identityOf({ sub: "" })).toThrow();
    expect(teamOrigin("x.cloudflareaccess.com/")).toBe("https://x.cloudflareaccess.com");
  });
});

describe("개발용 인증 우회(devIdentity)", () => {
  const req = (url, h = {}) => new Request(url, { headers: h });
  test("LYRA_DEV_AUTH_BYPASS가 없으면 꺼짐", () => {
    expect(devIdentity(req("http://localhost:8787/api/x", { "x-lyra-dev-user": "a@b.c" }), {})).toBeNull();
  });
  test("켜져 있어도 localhost가 아니면 꺼짐(배포판에서 성립하지 않는다)", () => {
    expect(devIdentity(req("https://lyra.example.org/api/x", { "x-lyra-dev-user": "a@b.c" }), { LYRA_DEV_AUTH_BYPASS: "1" })).toBeNull();
  });
  test("localhost + 켜짐 → 헤더의 신원(사람·봇), 없으면 LYRA_DEV_USER", () => {
    const env = { LYRA_DEV_AUTH_BYPASS: "1", LYRA_DEV_USER: "Dev@Example.org" };
    expect(devIdentity(req("http://127.0.0.1:8787/mcp", { "x-lyra-dev-user": "R@example.org" }), env)).toEqual({ kind: "user", id: "r@example.org" });
    expect(devIdentity(req("http://127.0.0.1:8787/mcp", { "x-lyra-dev-bot": "c.access" }), env)).toEqual({ kind: "bot", id: "c.access" });
    expect(devIdentity(req("http://localhost/mcp"), env)).toEqual({ kind: "user", id: "dev@example.org" });
  });
});
