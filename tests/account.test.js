// 클라우드 편집기 계정 메뉴 · 로그아웃(2026-12-05 오너 보고: "로그인한 뒤 로그아웃할 방법이 없다").
// 로그인은 Cloudflare Access(이메일 코드)가 한다 — 로그아웃 = Access 로그아웃 주소 두 곳(이 앱 · 팀 도메인)을 이어 쿠키를 모두 지우고 로그인 화면으로.
// 실제 화면(휴대폰·아이패드·데스크톱 · 저장 기다리기 · 같은 브라우저 발표 화면 경고)은 cloud/test/e2e-account.js(wrangler dev · 헤드리스 크롬).
import { test, expect, describe } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setup } from "./_setup.js";

const here = dirname(fileURLToPath(import.meta.url));
// client/ 파일은 임베드 자산으로도 실려 있어(gen-assets) 같은 경로를 모듈로 부르면 Bun이 named export를 잃는다 → 임시 사본(live-sync와 같은 방식)
const tmp = mkdtempSync(join(tmpdir(), "lyra-account-"));
copyFileSync(join(here, "../client/shared/account.js"), join(tmp, "account.js"));
const { logoutUrl, accountBadge, logoutQuestion, ROLE_KO } = await import(join(tmp, "account.js"));

const read = (p) => readFileSync(join(here, "..", p), "utf8");
const ORIGIN = "https://lyra.example.org";
const TEAM = "https://example-team.cloudflareaccess.com";

// returnTo를 한 겹씩 벗긴다.
const unwrap = (u) => { const x = new URL(u); return { at: `${x.origin}${x.pathname}`, next: x.searchParams.get("returnTo"), params: [...x.searchParams.keys()] }; };

describe("로그아웃 주소(client/shared/account.js)", () => {
  test("이 앱 → 팀 도메인 → /editor/ 순서로 잇는다(두 곳의 로그인 쿠키를 모두 지우고 로그인 화면으로)", () => {
    const u = logoutUrl(ORIGIN, TEAM);
    const a = unwrap(u);
    expect(a.at).toBe(`${ORIGIN}/cdn-cgi/access/logout`);
    expect(a.params).toEqual(["returnTo"]);
    const b = unwrap(a.next);
    expect(b.at).toBe(`${TEAM}/cdn-cgi/access/logout`);
    expect(b.params).toEqual(["returnTo"]);
    expect(b.next).toBe(`${ORIGIN}/editor/`);
    // 안쪽 주소는 통째로 인코딩돼 있다 — 바깥 주소의 쿼리로 새지 않는다
    expect(u).toBe(`${ORIGIN}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(`${TEAM}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(`${ORIGIN}/editor/`)}`)}`);
  });

  test("팀 주소 끝의 /는 떼고, 모르거나 이상한 값이면 이 앱의 로그아웃만(→ /editor/)", () => {
    expect(unwrap(unwrap(logoutUrl(ORIGIN, `${TEAM}/`)).next).at).toBe(`${TEAM}/cdn-cgi/access/logout`);
    for (const bad of [null, undefined, "", "http://x.cloudflareaccess.com", "https://x.cloudflareaccess.com/evil?a=1", "javascript:alert(1)", 42]) {
      const a = unwrap(logoutUrl(ORIGIN, bad));
      expect(a.at).toBe(`${ORIGIN}/cdn-cgi/access/logout`);
      expect(a.next).toBe(`${ORIGIN}/editor/`);
    }
  });

  test("동그라미 글자 · 역할 이름", () => {
    expect(accountBadge({ kind: "user", id: "kim@example.org" })).toBe("K");
    expect(accountBadge({ kind: "user", id: "  " })).toBe("?");
    expect(accountBadge({ kind: "bot", id: "bot:staging-tester" })).toBe("🤖");
    expect(ROLE_KO).toEqual({ admin: "관리자", editor: "편집자", reviewer: "검토자", automation: "자동화" });
  });
});

describe("로그아웃 확인 문장", () => {
  test("아무것도 안 사라지면 한 번만 묻는다", () => {
    const q = logoutQuestion({});
    expect(q.warn).toBe(false);
    expect(q.text.split("\n")[0]).toBe("로그아웃할까요?");
    expect(q.text).toContain("로그인 화면으로 갑니다");
    expect(q.text).not.toContain("⚠️");
  });
  test("저장이 서버에 닿지 않았으면 몇 건이 사라지는지 알린다", () => {
    const q = logoutQuestion({ unsaved: 2 });
    expect(q.warn).toBe(true);
    expect(q.text.split("\n")[0]).toBe("그래도 로그아웃할까요?");
    expect(q.text).toContain("저장되지 않은 변경이 2건");
  });
  test("템플릿 초안 · 같은 브라우저의 발표 화면", () => {
    expect(logoutQuestion({ template: true }).text).toContain("템플릿에 저장");
    const p = logoutQuestion({ presenterHere: 1, presentLive: true });
    expect(p.warn).toBe(true);
    expect(p.text).toContain("이 브라우저에 발표 화면이 열려 있습니다");
    expect(p.text).toContain("예배가 끝난 뒤 로그아웃하세요");
    expect(p.text).not.toContain("다른 기기에서 켜 둔 발표 화면");
  });
  test("앱 안 확인창용 제목·본문 — 합치면 예전 한 덩어리 문장과 같다", () => {
    for (const s of [{}, { unsaved: 1 }, { presenterHere: 1, presentLive: true }, { template: true, presentLive: true }]) {
      const q = logoutQuestion(s);
      expect(q.title).toBe(q.text.split("\n")[0]);
      expect(q.text).toBe(`${q.title}\n\n${q.message}`);
      expect(q.message).not.toContain(q.title);
    }
  });
  test("발표 화면이 다른 기기에만 있으면 그대로 이어진다고 알린다(경고 아님)", () => {
    const q = logoutQuestion({ presenterHere: 0, presentLive: true });
    expect(q.warn).toBe(false);
    expect(q.text).toContain("다른 기기에서 켜 둔 발표 화면은 그대로 이어집니다");
  });
});

describe("whoami — 클라우드면 Access 팀 주소(로그아웃이 쓴다)", async () => {
  const { reg } = await setup();
  const call = (ctx) => reg.execute("whoami", {}, reg.makeCtx(ctx));
  test("설치판에는 없다 · 클라우드 문맥(ctx.cloud.accessTeam)이면 access_team", async () => {
    expect(await call({})).not.toHaveProperty("access_team");
    const me = await call({ actor: { kind: "user", id: "kim@example.org", role: "editor", via: "http", client: null }, cloud: { accessTeam: TEAM } });
    expect(me).toMatchObject({ kind: "user", id: "kim@example.org", role: "editor", access_team: TEAM });
    expect(await call({ cloud: { accessTeam: null } })).not.toHaveProperty("access_team");
  });
  test("교회 DO가 ACCESS_TEAM_DOMAIN을 팀 주소로 맞춰 넘긴다", () => {
    const church = read("cloud/src/church.js");
    expect(church).toMatch(/accessTeam:\s*teamOrigin\(this\.env\.ACCESS_TEAM_DOMAIN\)\s*\|\|\s*null/);
  });
});

describe("어디에 보이나(소스 가드)", () => {
  const html = read("client/editor/index.html");
  const js = read("client/editor/editor.js");
  const fnBody = (src, name) => { const at = src.indexOf(`function ${name}(`); if (at < 0) return ""; const open = src.slice(at).search(/\)\s*\{/); let i = src.indexOf("{", at + open) + 1, d = 1; const st = i; for (; i < src.length && d; i++) { if (src[i] === "{") d++; else if (src[i] === "}") d--; } return src.slice(st, i - 1); };

  test("편집기: 계정 메뉴는 처음엔 숨김 — 클라우드(applyCloudUi)에서만 보인다(설치판은 로그인이 없다)", () => {
    expect(html).toMatch(/<div id="account-menu" class="menu account-menu" hidden>/);
    expect(html).toMatch(/id="logout-btn"[^>]*>[^<]*로그아웃/);
    expect(fnBody(js, "applyCloudUi")).toMatch(/showAccount\(w\)/);
    expect((js.match(/showAccount\(/g) || []).length).toBe(2);   // 정의 + applyCloudUi 한 곳
    expect(fnBody(js, "showAccount")).toMatch(/\$\("account-menu"\)\.hidden = false/);
  });

  test("발표 화면·공개 보기 링크에는 로그아웃이 없다", () => {
    for (const p of ["client/presenter/index.html", "client/presenter/presenter.js", "client/viewer/index.html", "client/viewer/viewer.js"]) {
      const src = read(p);
      expect(src).not.toMatch(/account-menu|logout-btn|cdn-cgi\/access\/logout/);
      expect(src).not.toMatch(/>[^<]*로그아웃[^<]*</);   // 화면에 보이는 글자로도 없다
    }
    expect(read("client/viewer/viewer.js")).not.toMatch(/account\.js/);
  });

  test("로그아웃 순서: 입력 저장(blur·방향키 대기분) → 가는 중인 저장 기다리기 → 같은 브라우저 발표 화면 묻기 → 확인 → Access 주소", () => {
    const body = fnBody(js, "logout");
    const at = (re) => { const m = body.search(re); expect(m).toBeGreaterThanOrEqual(0); return m; };
    const blur = at(/\.blur\(\)/), nudge = at(/if \(nudgeT\)/), settle = at(/settleWrites\(/), here = at(/presentersHere\(\)/),
      ask = at(/ui\.confirm\(\{ title: q\.title, message: q\.message, confirmText: relogin \? "다시 로그인" : "로그아웃", danger: q\.warn \}\)/), go = at(/location\.assign\(logoutUrl\(location\.origin, account\?\.access_team\)\)/);
    expect(blur).toBeLessThan(settle);
    expect(nudge).toBeLessThan(settle);
    expect(settle).toBeLessThan(ask);
    expect(here).toBeLessThan(ask);
    expect(ask).toBeLessThan(go);
    expect(body).toMatch(/template:\s*!!state\.editingTemplate/);
    // 방향키로 옮긴 요소의 저장 대기(0.3초)를 로그아웃이 알 수 있게 — 예전 window.__nudgeT는 끝난 뒤에도 값이 남았다
    expect(js).not.toMatch(/__nudgeT/);
    expect(js).toMatch(/nudgeT = setTimeout\(\(\) => \{ nudgeT = null; commitEls\(\); \}, 300\)/);
  });

  test("발표 화면은 같은 브라우저 편집기의 물음(BroadcastChannel)에 대답한다", () => {
    const p = read("client/presenter/presenter.js");
    expect(p).toMatch(/new BroadcastChannel\("lyra-presenter"\)/);
    expect(p).toMatch(/type === "who"\) bc\.postMessage\(\{ type: "here", ask: e\.data\.ask, tab: CLIENT_ID \}\)/);
    expect(fnBody(js, "presentersHere")).toMatch(/new BroadcastChannel\("lyra-presenter"\)/);
  });

  test("휴대폰: 계정 동그라미는 1줄(▶ 발표 옆) — 2줄 메뉴처럼 늘리지 않는다 · 손가락 기기 44px", () => {
    const css = read("client/editor/editor.css").replace(/\/\*[\s\S]*?\*\//g, "");
    const phone = css.slice(css.indexOf("@media (max-width: 767px)"));
    expect(phone).toMatch(/\.topbar \.account-menu\s*\{\s*order:\s*3;\s*flex:\s*0 0 auto;\s*\}/);
    const coarse = css.slice(css.indexOf("@media (pointer: coarse) {"));
    expect(coarse).toMatch(/\.topbar \.account-btn\s*\{\s*width:\s*44px;\s*height:\s*44px;/);
  });
});
