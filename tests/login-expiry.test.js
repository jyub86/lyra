// 클라우드 로그인이 끝나기 전에 알리기(2026-12-08 오너 결정: Access 세션 24시간은 그대로, 알리기만).
// 규칙·문장 = client/shared/login-expiry.js(순수), whoami.auth_expires_at, Worker가 끝나는 때를 사람의 /api에만 싣는지,
// 편집기 소스 가드(다시 로그인 = 로그아웃 확인을 거친다 · 기본 대화상자 없음 · 발표 화면엔 없음).
// 실제 화면(데스크톱·아이패드·휴대폰·세션 고르기 창·끝난 뒤 넘기기)은 cloud/test/e2e-login-expiry.js.
import { test, expect, describe, mock } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setup } from "./_setup.js";

const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "lyra-login-"));
for (const f of ["login-expiry.js", "account.js", "api.js"]) copyFileSync(join(here, "../client/shared", f), join(tmp, f));
const L = await import(join(tmp, "login-expiry.js"));
const { logoutQuestion } = await import(join(tmp, "account.js"));
const api = await import(join(tmp, "api.js"));
const read = (p) => readFileSync(join(here, "..", p), "utf8");
const H = 3600 * 1000;

describe("언제 알리나(loginStage · bannerStage)", () => {
  const now = new Date(2026, 11, 13, 9, 0).getTime();
  test("6시간보다 많이 남으면 아무것도 · 6시간 안 = soon · 1시간 안 = last · 지나면 expired · 모르면 none", () => {
    expect(L.loginStage(now + 7 * H, now)).toBe("none");
    expect(L.loginStage(now + 6 * H + 1000, now)).toBe("none");
    expect(L.loginStage(now + 6 * H, now)).toBe("soon");
    expect(L.loginStage(now + 2 * H, now)).toBe("soon");
    expect(L.loginStage(now + H, now)).toBe("last");
    expect(L.loginStage(now + 1, now)).toBe("last");
    expect(L.loginStage(now, now)).toBe("expired");
    expect(L.loginStage(null, now)).toBe("none");
    expect(L.loginStage(NaN, now)).toBe("none");
  });
  test("✕로 닫으면 다음 단계에서 한 번 더, 마지막을 닫으면 끝날 때까지 없음 · 끝나면 늘 보인다", () => {
    expect(L.bannerStage("soon", "none")).toBe("soon");
    expect(L.bannerStage("soon", "soon")).toBe("none");
    expect(L.bannerStage("last", "soon")).toBe("last");
    expect(L.bannerStage("last", "last")).toBe("none");
    expect(L.bannerStage("expired", "last")).toBe("expired");
    expect(L.bannerStage("none", "none")).toBe("none");
  });
  test("끝나는 때 = 받은 때 + auth_expires_in(서버 시계) · 사람만", () => {
    expect(L.loginDeadline({ kind: "user", auth_expires_in: 3600 }, 1000)).toBe(1000 + 3600 * 1000);
    expect(L.loginDeadline({ kind: "user", auth_expires_at: "2026-12-13T01:00:00.000Z" })).toBe(Date.parse("2026-12-13T01:00:00.000Z"));
    expect(L.loginDeadline({ kind: "bot", auth_expires_in: 3600 })).toBeNull();
    expect(L.loginDeadline({ kind: "user" })).toBeNull();
    expect(L.loginDeadline({ local: true, kind: "local" })).toBeNull();
  });
});

describe("문장", () => {
  const now = new Date(2026, 11, 13, 7, 30).getTime();
  test("시각은 오늘/내일 + 오전/오후", () => {
    expect(L.clockText(new Date(2026, 11, 13, 10, 12).getTime(), now)).toBe("오늘 오전 10:12");
    expect(L.clockText(new Date(2026, 11, 13, 15, 5).getTime(), now)).toBe("오늘 오후 3:05");
    expect(L.clockText(new Date(2026, 11, 13, 12, 0).getTime(), now)).toBe("오늘 오후 12:00");
    expect(L.clockText(new Date(2026, 11, 14, 0, 7).getTime(), now)).toBe("내일 오전 12:07");
    expect(L.clockText(new Date(2026, 11, 20, 9, 0).getTime(), now)).toBe("12월 20일 오전 9:00");
  });
  test("곧 끝남 · 끝남 · 다시 로그인 안내(이메일 코드)", () => {
    const d = new Date(2026, 11, 13, 10, 12).getTime();
    expect(L.loginText("soon", d, now)).toBe("로그인이 오늘 오전 10:12에 끝납니다. 예배 중에 끝나면 넘기기가 멈출 수 있어요.");
    expect(L.loginText("last", d, now)).toBe(L.loginText("soon", d, now));
    expect(L.loginText("expired", d, d + 60000)).toMatch(/^로그인이 오늘 오전 10:12에 끝났습니다\. .*다시 로그인하세요\.$/);
    expect(L.loginText("none", d, now)).toBe("");
    // 끝나는 때를 모르는데 서버가 끝났다고 했다 — 시각 없이("1월 1일 오전 9:00" 같은 0시각이 아니다)
    expect(L.loginText("expired", null)).toBe("로그인이 끝났습니다. 넘기기·저장이 서버에 닿지 않습니다 — 다시 로그인하세요.");
    expect(L.loginText("expired", 0)).not.toMatch(/1월 1일/);
    expect(L.loginText("soon", null)).toBe("");
    expect(L.RELOGIN_HINT).toMatch(/이메일로 받은 코드/);
    expect(L.RELOGIN_HINT).toMatch(/24시간/);
  });
  test("다시 로그인 확인창 — 로그아웃과 같은 경고(발표 창·저장 안 된 변경)를 그대로 묻고 제목·본문만 다르다", () => {
    const q = logoutQuestion({ relogin: true });
    expect(q.title).toBe("다시 로그인할까요?");
    expect(q.message).toMatch(/이메일로 받은 코드를 넣으면 그때부터 24시간/);
    const w = logoutQuestion({ relogin: true, presenterHere: 1 });
    expect(w.warn).toBe(true);
    expect(w.title).toBe("그래도 지금 다시 로그인할까요?");
    expect(w.message).toContain("이 브라우저에 발표 화면이 열려 있습니다");
    expect(logoutQuestion({}).title).toBe("로그아웃할까요?");   // 예전 그대로
  });
  test("다른 기기에서 발표 중이면 다시 로그인은 위험 확인([취소]에 포커스) — 이 기기의 넘기기가 코드를 넣을 때까지 멈춘다", () => {
    const q = logoutQuestion({ relogin: true, presentLive: true });
    expect(q.warn).toBe(true);
    expect(q.title).toBe("그래도 지금 다시 로그인할까요?");
    expect(q.message).toContain("이 기기의 넘기기는 이메일 코드를 넣을 때까지 멈춥니다");
    expect(q.message).toContain("다른 기기에서 켜 둔 발표 화면은 그대로 이어집니다");
    // 로그아웃은 예전 그대로(발표가 이어진다는 한 줄만, 위험 아님)
    const o = logoutQuestion({ presentLive: true });
    expect(o.warn).toBe(false);
    expect(o.message).not.toContain("넘기기는 이메일 코드");
  });
  test("같은 브라우저 발표 창 + 다시 로그인 = 코드를 넣으면 그 창도 이어진다(“새로 고치면 로그인 화면” 아님)", () => {
    const q = logoutQuestion({ relogin: true, presenterHere: 1, presentLive: true });
    expect(q.message).toContain("그 창도 새 로그인으로 이어집니다");
    expect(q.message).not.toContain("새로 고치면 로그인 화면");
    expect(q.message).not.toContain("이 기기의 넘기기는");   // 같은 브라우저 창 경고 하나로 충분
    expect(logoutQuestion({ presenterHere: 1 }).message).toContain("새로 고치면 로그인 화면이 됩니다");   // 로그아웃은 예전 그대로
  });
});

describe("callTool — 로그인 화면으로 돌려진 응답(api.js)", () => {
  const realFetch = globalThis.fetch;
  const stub = (fn) => { globalThis.fetch = fn; };
  const resp = (body, { status = 200, type = "application/json", redirected = false } = {}) => {
    const r = new Response(body, { status, headers: { "content-type": type } });
    Object.defineProperty(r, "redirected", { value: redirected });
    return r;
  };
  async function fails(p) { try { await p; } catch (e) { return e; } throw new Error("던지지 않았다"); }
  test("따라간 응답(redirected) = AUTH_LOST · 예전엔 빈 {}로 성공했다", async () => {
    const lost = [];
    api.onAuthLost((e) => lost.push(e.code));
    stub(async () => resp("<html>Sign in</html>", { type: "text/html", redirected: true }));
    const e = await fails(api.callTool("present_goto", { page_index: 1 }));
    expect(e.code).toBe("AUTH_LOST");
    expect(e.tool).toBe("present_goto");
    expect(lost).toEqual(["AUTH_LOST"]);
    globalThis.fetch = realFetch;
  });
  test("JSON이 아닌 200(로그인 화면 HTML) = AUTH_LOST · 연결 실패 = NETWORK", async () => {
    stub(async () => resp("<html>login</html>", { type: "text/html; charset=utf-8" }));
    expect((await fails(api.callTool("whoami"))).code).toBe("AUTH_LOST");
    stub(async () => { throw new TypeError("Failed to fetch"); });
    const n = await fails(api.callTool("whoami"));
    expect(n.code).toBe("NETWORK");
    expect(n.name).toBe("TypeError");
    globalThis.fetch = realFetch;
  });
  test("서버의 JSON 거절(4xx)은 예전처럼 그 code · 성공은 onToolOk로 알린다(끝남 띠 다시 확인용)", async () => {
    const ok = [];
    api.onToolOk((name) => ok.push(name));
    stub(async () => resp(JSON.stringify({ error: "권한 없음", code: "FORBIDDEN" }), { status: 403 }));
    const e = await fails(api.callTool("present_goto"));
    expect([e.code, e.status]).toEqual(["FORBIDDEN", 403]);
    expect(ok).toEqual([]);
    stub(async () => resp(JSON.stringify({ ok: true })));
    expect(await api.callTool("present_goto")).toEqual({ ok: true });
    expect(ok).toEqual(["present_goto"]);
    globalThis.fetch = realFetch;
  });
});

describe("실패가 로그인 탓인가(isAuthLost)", () => {
  const d = 1_000_000;
  test("소켓 AUTH_EXPIRED · 로그인 화면으로 돌려짐(AUTH_LOST) · 401은 언제나", () => {
    for (const code of ["AUTH_EXPIRED", "AUTH_LOST"]) expect(L.isAuthLost({ code }, null, 0)).toBe(true);
    expect(L.isAuthLost({ status: 401 }, null, 0)).toBe(true);
  });
  test("연결 실패는 끝나는 때가 지났을 때만(오프라인을 로그인 탓으로 오해하지 않게)", () => {
    const net = Object.assign(new TypeError("Failed to fetch"), { code: "NETWORK" });
    expect(L.isAuthLost(net, d, d - 1)).toBe(false);
    expect(L.isAuthLost(net, d, d)).toBe(true);
    expect(L.isAuthLost(net, null, d)).toBe(false);
    expect(L.isAuthLost({ code: "CONFLICT", status: 409 }, d, d + 1)).toBe(false);
    expect(L.isAuthLost(null, d, d)).toBe(false);
  });
});

describe("whoami.auth_expires_at — 사람만", async () => {
  const { reg } = await setup();
  const call = (ctx) => reg.execute("whoami", {}, reg.makeCtx(ctx));
  const exp = Math.floor(Date.now() / 1000) + 5 * 3600;
  test("사람 + 클라우드 문맥(ctx.cloud.authExp) → auth_expires_at(ISO)·auth_expires_in(초)", async () => {
    const w = await call({ actor: { kind: "user", id: "kim@example.org", role: "editor", via: "http" }, cloud: { authExp: exp } });
    expect(w.auth_expires_at).toBe(new Date(exp * 1000).toISOString());
    expect(Math.abs(w.auth_expires_in - 5 * 3600)).toBeLessThanOrEqual(2);
  });
  test("서비스 토큰은 없다(등록 만료 expires_on 알림은 그대로) · 설치판·exp 모름도 없다", async () => {
    const bot = await call({ actor: { kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "http", expires_on: "2099-01-01" }, cloud: { authExp: exp } });
    expect(bot).not.toHaveProperty("auth_expires_at");
    expect(bot.expires_on).toBe("2099-01-01");
    expect(await call({})).not.toHaveProperty("auth_expires_at");
    expect(await call({ actor: { kind: "user", id: "kim@example.org", role: "editor" }, cloud: { authExp: null } })).not.toHaveProperty("auth_expires_at");
  });
});

describe("Worker — 끝나는 때를 사람의 /api에만 · 개발용 흉내는 localhost 우회에서만", async () => {
  // church.js(DO)는 cloudflare:workers를 부른다 — bun에서는 없으니 빈 껍데기(여기서는 Worker의 라우팅만 본다).
  mock.module("cloudflare:workers", () => ({ DurableObject: class {} }));
  const { default: worker } = await import("../cloud/src/worker.js");
  const seen = [];
  const env = (extra = {}) => ({
    LYRA_DEV_AUTH_BYPASS: "1",
    CHURCH: { idFromName: () => "id", get: () => ({ fetch: async (req) => { seen.push(req); return new Response("{}", { headers: { "content-type": "application/json" } }); } }) },
    ...extra,
  });
  const go = (url, headers = {}, e = env()) => worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }), e, {});
  const future = String(Math.floor(Date.now() / 1000) + 3600);
  test("사람 /api → x-lyra-auth-exp · 서비스 토큰 /api → 없음 · /mcp → 없음", async () => {
    seen.length = 0;
    await go("http://127.0.0.1:8787/api/tools/whoami", { "x-lyra-dev-user": "kim@example.org", "x-lyra-dev-exp": future });
    await go("http://127.0.0.1:8787/api/tools/whoami", { "x-lyra-dev-bot": "bot-client-id", "x-lyra-dev-exp": future });
    await go("http://127.0.0.1:8787/mcp", { "x-lyra-dev-user": "kim@example.org", "x-lyra-dev-exp": future });
    expect(seen.map((r) => r.headers.get("x-lyra-auth-exp"))).toEqual([future, null, null]);
    expect(seen.every((r) => !r.headers.get("cookie") && !r.headers.get("x-lyra-dev-exp"))).toBe(true);
  });
  test("브라우저 시험은 쿠키 lyra-dev-exp로 · 지났으면 Access처럼 다른 출처 로그인 화면으로 302", async () => {
    seen.length = 0;
    await go("http://127.0.0.1:8787/api/tools/whoami", { "x-lyra-dev-user": "kim@example.org", cookie: `a=1; lyra-dev-exp=${future}` });
    expect(seen[0].headers.get("x-lyra-auth-exp")).toBe(future);
    const r = await go("http://127.0.0.1:8787/api/tools/present_goto", { "x-lyra-dev-user": "kim@example.org", cookie: `lyra-dev-exp=${Math.floor(Date.now() / 1000) - 5}` });
    expect(r.status).toBe(302);
    expect(new URL(r.headers.get("location")).origin).not.toBe("http://127.0.0.1:8787");
    expect(seen.length).toBe(1);   // DO에 닿지 않았다
  });
  test("배포(localhost가 아님) · 우회 꺼짐이면 흉내 머리·쿠키는 아무 뜻이 없다(Access JWT를 본다)", async () => {
    const past = { "x-lyra-dev-user": "kim@example.org", cookie: `lyra-dev-exp=${Math.floor(Date.now() / 1000) - 5}` };
    for (const [url, e] of [["https://lyra.example.org/api/tools/whoami", env()], ["http://127.0.0.1:8787/api/tools/whoami", env({ LYRA_DEV_AUTH_BYPASS: undefined })]]) {
      const r = await go(url, past, { ...e, ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com", ACCESS_AUD: "aud" });
      expect(r.status).toBe(401);   // JWT 없음 → 거절(302 흉내가 아니다)
    }
  });
});

describe("진짜 Access JWT(서명) → Worker → whoami.auth_expires_at = 토큰 exp", async () => {
  // 스테이징에서는 사람 로그인(이메일 코드)을 하지 않는다(오너 결정) — 사람 쪽은 여기서 서명한 시험 JWT로, 운영 배포 뒤 스모크에서 실제 로그인으로 본다.
  const { default: worker } = await import("../cloud/src/worker.js");
  const { _resetAccessCache } = await import("../cloud/src/access.js");
  const { reg } = await setup();
  const TEAM = "https://example-team.cloudflareaccess.com", AUD = "test-aud";
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1", alg: "RS256" };
  const b64 = (x) => Buffer.from(typeof x === "string" ? x : JSON.stringify(x)).toString("base64url");
  async function sign(claims) {
    const head = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64(claims)}`;
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(head));
    return `${head}.${Buffer.from(sig).toString("base64url")}`;
  }
  const seen = [];
  const env = { ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com", ACCESS_AUD: AUD,
    CHURCH: { idFromName: () => "id", get: () => ({ fetch: async (req) => { seen.push(req); return new Response("{}", { headers: { "content-type": "application/json" } }); } }) } };
  const realFetch = globalThis.fetch;
  test("사람 토큰: DO로 가는 x-lyra-auth-exp = exp → whoami가 같은 시각 · 서비스 토큰: 안 실림", async () => {
    _resetAccessCache();
    globalThis.fetch = async (url) => (String(url) === `${TEAM}/cdn-cgi/access/certs` ? new Response(JSON.stringify({ keys: [jwk] })) : realFetch(url));
    try {
      const now = Math.floor(Date.now() / 1000), exp = now + 23 * 3600 + 17;
      const person = await sign({ iss: TEAM, aud: [AUD], email: "Kim@Example.org", exp, iat: now - 3600 });
      const bot = await sign({ iss: TEAM, aud: [AUD], common_name: "bot-client.access", sub: "", exp, iat: now });
      seen.length = 0;
      for (const t of [person, bot]) {
        const r = await worker.fetch(new Request("https://lyra.example.org/api/tools/whoami", { method: "POST", headers: { "content-type": "application/json", "cf-access-jwt-assertion": t }, body: "{}" }), env, {});
        expect(r.status).toBe(200);
      }
      expect(seen[0].headers.get("x-lyra-auth-exp")).toBe(String(exp));
      expect(seen[1].headers.get("x-lyra-auth-exp")).toBeNull();
      expect(seen[0].headers.get("cf-access-jwt-assertion")).toBeNull();   // 토큰 자체는 DO로 안 간다
      // DO(church.js)는 그 머리를 ctx.cloud.authExp로 → whoami
      const w = await reg.execute("whoami", {}, reg.makeCtx({ actor: { kind: "user", id: JSON.parse(seen[0].headers.get("x-lyra-actor")).id, role: "editor", via: "http" },
        cloud: { authExp: Number(seen[0].headers.get("x-lyra-auth-exp")) } }));
      expect(w.id).toBe("kim@example.org");
      expect(w.auth_expires_at).toBe(new Date(exp * 1000).toISOString());
      expect(w.auth_expires_in).toBeGreaterThan(23 * 3600);
      expect(w.auth_expires_in).toBeLessThanOrEqual(24 * 3600);
    } finally { globalThis.fetch = realFetch; _resetAccessCache(); }
  });
  test("church.js: /api의 x-lyra-auth-exp를 ctx.cloud.authExp로 넘긴다(소스)", () => {
    const church = read("cloud/src/church.js");
    expect(church).toMatch(/const exp = Number\(request\.headers\.get\("x-lyra-auth-exp"\)\);\s*return this\.ctx_\(actor, origin, \{ publicOrigin: url\.origin, identity, authExp:/);
  });
});

describe("편집기 소스 가드", () => {
  const js = read("client/editor/editor.js");
  test("다시 로그인 = logout({ relogin: true }) — 같은 확인(발표 창·저장 기다리기)을 거친다", () => {
    expect(js).toMatch(/const relogin = \(\) => logout\(\{ relogin: true \}\)/);
    expect(js).toMatch(/b\.onclick = onRelogin/);
    expect(js).toMatch(/choice\.act === "relogin"\) \{\s*relogin\(\);/);
  });
  test("세션 고르기 창 맨 위에 같은 안내 · 사람의 계정에서만 지켜본다(watchLogin은 showAccount에서)", () => {
    expect(js).toMatch(/const lw = loginWarningBox\(\(\) => done\(\{ act: "relogin" \}\)\)/);
    expect(js).toMatch(/watchLogin\(w\);/);
    expect(js).toMatch(/if \(!w \|\| w\.kind !== "user"\) return;/);
  });
  test("넘기기가 소켓 AUTH_EXPIRED 뒤 HTTP도 실패하면 띠로 알린다 · 연결 실패로 발표 창 넘김을 취소하지 않는다", () => {
    expect(js).toMatch(/if \(wsExpired && \(e\.code === "NETWORK" \|\| e\.code === "AUTH_LOST"\)\) \{ e\.code = "AUTH_LOST"; loginLost\(e\); \}/);
    expect(js).toMatch(/\["WS_FALLBACK", "AUTH_EXPIRED", "AUTH_LOST", "NETWORK", "ERROR"\]/);
  });
  test("끝난 뒤 넘기기 실패는 보이는 알림(토스트) — 숨은 #add-msg가 아니다 · 로그인 탓일 때만", () => {
    const body = js.slice(js.indexOf("async function presentIndex"), js.indexOf("function presentHere"));
    expect(body).toMatch(/isAuthLost\(e, login\.deadline\)\) \{ loginAdvanceFailed\(\); return; \}/);
    expect(body).not.toMatch(/msg\("add-msg", "로그인이 끝나/);
    expect(js).toMatch(/ui\.toast\("로그인이 끝나 넘기지 못했습니다[^"]*", \{ kind: "error" \}\)/);
  });
  test("끝남 띠는 다시 확인한다 — 성공한 호출 · 소켓 hello · 화면 복귀/포커스(1분) · 2분마다 → whoami가 살아 있으면 걷는다", () => {
    expect(js).toMatch(/onToolOk\(\(name\) => \{ if \(name !== "whoami" && login\.stage === "expired"\) recheckLogin/);
    expect(js).toMatch(/if \(login\.stage === "expired"\) recheckLogin\(\{ minGap: 10000 \}\);\s*\/\/ 새 소켓/);
    expect(js).toMatch(/window\.addEventListener\("focus", back\)/);
    expect(js).toMatch(/recheckLogin\(\{ minGap: LOGIN_EXPIRED_RECHECK_MS \}\)/);
    expect(js).toMatch(/if \(d && \(login\.lost \|\| d > login\.deadline \+ 60000\)\)/);
  });
  test("띠는 뜻이 바뀔 때만 다시 그린다(30초마다 alert 다시 읽기·포커스 잃기 없음) · 곧 끝남 = status, 끝남 = alert", () => {
    const body = js.slice(js.indexOf("function renderLoginBanner"), js.indexOf("// 서버로 가는 중인 내 저장"));
    expect(body).toMatch(/if \(key !== login\.shown \|\| bar\.hidden\)/);
    expect(body).toMatch(/setAttribute\("role", show === "expired" \? "alert" : "status"\)/);
  });
  test("띠는 상단바 다음 흐름 안(고정 위치 아님) — 목록 머리·캔버스 도구줄을 덮지 않는다 · 서랍은 띠 아래에서", () => {
    expect(js).toMatch(/top\.after\(bar\)/);
    const css = read("client/editor/editor.css");
    const rule = css.slice(css.indexOf(".login-banner {"), css.indexOf(".login-banner[hidden]"));
    expect(rule).not.toMatch(/position:\s*fixed/);
    expect(rule).toMatch(/flex: none/);
    // 발표 중 실시간 플레이바(#live-media)가 떠 있으면 서랍은 그 아래에서(재생 구간 2단계)
    expect(js).toMatch(/const below = lm && !lm\.hidden \? lm : band && !band\.hidden \? band : bar;/);
  });
  test("끝나는 때를 몰라도(whoami 실패) 서버가 끝났다 하면 시각 없는 빨간 띠 · 휴대폰은 둘째 줄(안내)을 숨긴다", () => {
    expect(js).toMatch(/if \(login\.deadline == null && !login\.lost\) return null;/);
    expect(js).toMatch(/if \(login\.deadline == null\) return null;\s*\/\/ 끝나는 때를 모른다/);
    const css = read("client/editor/editor.css");
    const phone = css.slice(css.lastIndexOf("@media screen and (max-width: 767px)"));
    expect(phone).toMatch(/\.login-banner \.login-warn-hint \{ display: none; \}/);
  });
  test("401은 서버 거절로 치지 않는다(isAuthLost와 같게 — 발표 창 직통을 취소하지 않는다)", () => {
    expect(js).toMatch(/e\.status >= 400 && e\.status < 500 && e\.status !== 401/);
  });
  test("발표 화면·공개 보기 링크에는 로그인 안내가 없다(크로마키 출력)", () => {
    for (const p of ["client/presenter/presenter.js", "client/presenter/index.html", "client/viewer/viewer.js"]) {
      expect(read(p)).not.toMatch(/login-expiry|login-banner|auth_expires/);
    }
  });
});
