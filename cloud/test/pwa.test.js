// PWA(앱으로 설치) — 서비스 워커 규칙 · 설치 안내 · 클라우드 빌드 산출물 · 소스 가드. 화면 흐름은 e2e-pwa.js.
import { test, expect, describe, beforeAll } from "bun:test";
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const read = (p) => readFileSync(join(REPO, p), "utf8");

// sw.js는 고전 스크립트(서비스 워커)라 export가 없다 — 함수만 꺼내 본다(self가 없으면 이벤트를 걸지 않는다).
const swSrc = read("cloud/pwa/sw.js");
const sw = new Function(`${swSrc}; return { bypassed, isShell, cacheable, cacheKey, offlineFallbackOk, BUILD };`)();
const ORIGIN = "https://lyra.example.org";
const res = ({ status = 200, type = "basic", redirected = false, url = `${ORIGIN}/editor/editor.js`, ct = "text/javascript", cc = "" } = {}) =>
  ({ status, type, redirected, url, headers: new Headers({ "content-type": ct, ...(cc ? { "cache-control": cc } : {}) }) });

describe("서비스 워커 규칙", () => {
  test("데이터·보기 링크·Access 경로는 가로채지 않는다", () => {
    for (const p of ["/api/tools/whoami", "/ws", "/ws/x", "/mcp", "/uploads/abc.webp", "/_migrate/status", "/v/abcdef", "/v/_/viewer.js", "/v", "/cdn-cgi/access/logout", "/vendor/pdfjs/pdf.min.mjs", "/sw.js"]) {
      expect(sw.isShell(p)).toBe(false);
    }
  });
  test("껍데기(편집기·발표 화면·공용 파일·테마·글꼴·아이콘)만", () => {
    for (const p of ["/", "/index.html", "/editor/", "/editor/editor.js", "/presenter/", "/presenter/presenter.js", "/shared/api.js", "/themes/dark-blue.json", "/fonts/fonts.css", "/pwa/icons/icon-192.png"]) {
      expect(sw.isShell(p)).toBe(true);
    }
    expect(sw.isShell("/vendor2/x")).toBe(false);
    expect(sw.isShell("/manifest.webmanifest")).toBe(false);
  });
  test("캐시에 넣는 응답: 200 · 같은 출처 · 돌려지지 않음 · 로그인 화면(HTML)이 섞이지 않음", () => {
    const sub = { mode: "cors" }, nav = { mode: "navigate" };
    expect(sw.cacheable(sub, res(), ORIGIN)).toBe(true);
    expect(sw.cacheable(nav, res({ url: `${ORIGIN}/editor/`, ct: "text/html; charset=utf-8" }), ORIGIN)).toBe(true);
    // Access로 돌려진 것(따라간 결과 · 돌려보내기 그대로) · 오류 · 다른 출처 · no-store · 파일 자리에 온 HTML
    expect(sw.cacheable(sub, res({ redirected: true }), ORIGIN)).toBe(false);
    expect(sw.cacheable(nav, res({ type: "opaqueredirect", status: 0, url: "" }), ORIGIN)).toBe(false);
    expect(sw.cacheable(sub, res({ status: 302 }), ORIGIN)).toBe(false);
    expect(sw.cacheable(sub, res({ status: 404 }), ORIGIN)).toBe(false);
    expect(sw.cacheable(sub, res({ url: "https://team.cloudflareaccess.com/cdn-cgi/access/login" }), ORIGIN)).toBe(false);
    expect(sw.cacheable(sub, res({ type: "cors" }), ORIGIN)).toBe(false);
    expect(sw.cacheable(sub, res({ cc: "private, no-store" }), ORIGIN)).toBe(false);
    expect(sw.cacheable(sub, res({ ct: "text/html" }), ORIGIN)).toBe(false);
    expect(sw.cacheable(nav, res({ url: `${ORIGIN}/editor/`, ct: "application/json" }), ORIGIN)).toBe(false);
  });
  test("사본: 페이지 이동은 fetch 실패면 · 하위 파일은 브라우저가 오프라인일 때만(로그인 만료로 돌려진 실패에 옛 사본을 섞지 않는다)", () => {
    const nav = { mode: "navigate" }, sub = { mode: "cors" };
    expect(sw.offlineFallbackOk(nav, true)).toBe(true);
    expect(sw.offlineFallbackOk(nav, false)).toBe(true);
    expect(sw.offlineFallbackOk(sub, false)).toBe(true);
    expect(sw.offlineFallbackOk(sub, true)).toBe(false);
    expect(sw.offlineFallbackOk(sub, undefined)).toBe(false);
  });
  test("캐시 열쇠: 페이지는 꼬리(?s= · ?service=) 없는 경로 하나 · 파일은 그대로 · 저장은 waitUntil 안에서", () => {
    const u = new URL(`${ORIGIN}/presenter/?s=abcd1234&start=X&name=Y`);
    expect(sw.cacheKey({ mode: "navigate" }, u).url).toBe(`${ORIGIN}/presenter/`);
    const r = { mode: "cors", url: `${ORIGIN}/shared/api.js?v=1` };
    expect(sw.cacheKey(r, new URL(r.url))).toBe(r);
    expect(swSrc).toMatch(/e\.waitUntil\(caches\.open\(CACHE\)\.then\(\(c\) => c\.put\(cacheKey\(req, url\), copy\)\)/);
  });
  test("새 버전은 기다린다 — 열린 창(발표 중)을 넘겨받거나 새로 고치지 않는다", () => {
    expect(swSrc).not.toMatch(/skipWaiting\s*\(/);
    expect(swSrc).not.toMatch(/clients\.claim\s*\(/);
    expect(swSrc).not.toMatch(/\.navigate\s*\(|location\.reload/);
    expect(sw.BUILD).toBe("__LYRA_BUILD__");   // 빌드가 채운다
    expect(swSrc).toMatch(/req\.method !== "GET" \|\| req\.headers\.has\("range"\)/);   // 영상 Range는 그대로 네트워크
  });
});

describe("설치 안내", () => {
  let pwa;
  beforeAll(async () => {
    // client/shared/pwa.js는 /shared/dialog.js를 절대 주소로 부른다 — 시험에서는 순수 함수만 쓰므로 그 줄만 바꿔 싣는다.
    const src = read("client/shared/pwa.js").replace('import { ui } from "/shared/dialog.js";', "const ui = {};");
    const dir = mkdtempSync(join(tmpdir(), "lyra-pwa-test-"));
    writeFileSync(join(dir, "pwa.js"), src);
    pwa = await import(join(dir, "pwa.js"));
  });
  const UA = {
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    ipadDesktop: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    firefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:133.0) Gecko/20100101 Firefox/133.0",
  };
  test("브라우저 가르기 — 아이패드 사파리는 맥처럼 자기를 밝힌다(터치 점으로 가른다)", () => {
    expect(pwa.installKind(UA.iphone, 5)).toBe("iphone");
    expect(pwa.installKind(UA.ipadDesktop, 5)).toBe("ipad");
    expect(pwa.installKind(UA.ipadDesktop, 0)).toBe("mac-safari");
    expect(pwa.installKind(UA.edge, 0)).toBe("edge");
    expect(pwa.installKind(UA.chrome, 0)).toBe("chrome");
    expect(pwa.installKind(UA.firefox, 0)).toBe("firefox");
  });
  test("안내 문장 — 아이폰·아이패드는 공유 → 홈 화면에 추가 · 로그인이 따로라는 것", () => {
    for (const k of ["iphone", "ipad"]) {
      const s = pwa.installSteps(k);
      expect(s.message).toMatch(/홈 화면에 추가/);
      expect(s.message).toMatch(/처음 열 때 한 번은 이메일 코드로 로그인/);
      expect(s.message).toMatch(/▶ 발표.*사파리에서 열릴 수/);   // 앱과 사파리는 로그인이 따로 — 발표 창은 사파리에서 따로 로그인
    }
    expect(pwa.installSteps("mac-safari").message).toMatch(/Dock에 추가/);
    expect(pwa.installSteps("chrome").message).toMatch(/설치/);
    expect(pwa.installSteps("edge").message).toMatch(/Lyra 설치/);
  });
  test("standalone 판정 · 매니페스트 없는 화면(설치판)에서는 꺼짐", () => {
    expect(pwa.isStandalone({ navigator: { standalone: true } })).toBe(true);
    expect(pwa.isStandalone({ navigator: {}, matchMedia: (q) => ({ matches: q.includes("standalone") }) })).toBe(true);
    expect(pwa.isStandalone({ navigator: {}, matchMedia: () => ({ matches: false }) })).toBe(false);
    // F11 전체 화면 탭은 설치한 앱이 아니다("앱으로 설치"를 숨기지 않는다)
    expect(pwa.isStandalone({ navigator: {}, matchMedia: (q) => ({ matches: q.includes("fullscreen") }) })).toBe(false);
    expect(pwa.pwaEnabled({ querySelector: () => null })).toBe(false);
    expect(pwa.pwaEnabled({ querySelector: () => ({}) })).toBe(true);
  });
});

describe("소스 가드", () => {
  test("발표 화면·보기 링크는 PWA 모듈을 싣지 않는다(출력에 아무것도 더하지 않는다)", () => {
    for (const p of ["client/presenter/presenter.js", "client/presenter/index.html", "client/viewer/viewer.js", "client/viewer/index.html"]) {
      expect(read(p)).not.toMatch(/pwa\.js|serviceWorker|rel="manifest"/);
    }
  });
  test("설치판 HTML에는 매니페스트가 없다(클라우드 빌드가 넣는다)", () => {
    expect(read("client/editor/index.html")).not.toMatch(/rel="manifest"|apple-mobile-web-app/);
  });
  test("설치 권유는 저절로 뜨지 않는다 · 기본 대화상자 없음", () => {
    const src = read("client/shared/pwa.js");
    expect(src).toMatch(/e\.preventDefault\(\)/);   // 브라우저가 저절로 띄우는 설치 막대를 막는다
    expect(src.match(/\.prompt\(\)/g)?.length).toBe(1);   // 메뉴를 누른 install() 안에서만
    expect(src).not.toMatch(/(^|[^.\w])(alert|confirm|prompt)\(/m);
    expect(read("client/editor/editor.js")).toMatch(/initPwa\(\{ button: \$\("install-app"\), presentersHere: \(\) => presentersHere\(\), closeMenus \}\)/);
    // 머리의 인라인 스크립트가 먼저 잡은 이벤트를 이어받는다 · 모듈을 실을 때 바로 리스너
    expect(src).toMatch(/window\.__lyraBip\) deferred = window\.__lyraBip/);
    expect(src).toMatch(/if \(typeof window !== "undefined" && pwaEnabled\(\)\) \{/);
  });
  test("새 버전 토스트는 이 페이지가 설치를 본 때만(열 때 waiting만으로는 안 알린다)", () => {
    const src = read("client/shared/pwa.js");
    expect(src).not.toMatch(/if \(reg\.waiting\) notify\(\)/);
    expect(src).toMatch(/w\.state === "installed"\) notify\(\)/);
    expect(src).toMatch(/Lyra 창\(발표 창·앱 포함\)을 모두 닫았다 다시 열 때/);
  });
  test("끄기용 서비스 워커(저장소에만) — 바로 활성 · 캐시 지움 · 등록 풀기 · 열린 창은 그대로", () => {
    const k = read("cloud/pwa/sw-killswitch.js");
    expect(k).toMatch(/self\.skipWaiting\(\)/);
    expect(k).toMatch(/k\.startsWith\("lyra-shell-"\)/);
    expect(k).toMatch(/self\.registration\.unregister\(\)/);
    const code = k.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(code).not.toMatch(/\.navigate\(|reload|clients\.claim|"fetch"/);
    expect(read("cloud/scripts/build-assets.js")).not.toMatch(/sw-killswitch\.js"/);   // 내지 않는다
    expect(read("docs/cloud-cutover.md")).toMatch(/### 6-2\. 서비스 워커/);
  });
  test("홈 화면 앱 안전 영역 — 위·옆은 body, 아래는 목록, 서랍·휴대폰 속성 화면", () => {
    const css = read("client/editor/editor.css");
    expect(css).toMatch(/body \{ padding: env\(safe-area-inset-top, 0px\) env\(safe-area-inset-right, 0px\) 0 env\(safe-area-inset-left, 0px\); \}/);
    expect(css).toMatch(/\.layout \{ padding-bottom: calc\(8px \+ env\(safe-area-inset-bottom/);
    expect(css).toMatch(/padding-top: calc\(12px \+ env\(safe-area-inset-top, 0px\)\)/);
  });
});

describe("클라우드 빌드 산출물(build-assets)", () => {
  beforeAll(() => {
    const r = Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD, stdout: "ignore", stderr: "pipe" });
    if (r.exitCode) throw new Error(r.stderr.toString());
  }, 120000);
  const pub = (p) => join(CLOUD, "public", p);
  test("매니페스트 · 아이콘(크기 맞음) · apple-touch-icon", () => {
    const m = JSON.parse(readFileSync(pub("manifest.webmanifest"), "utf8"));
    expect(m).toMatchObject({ name: "Lyra", short_name: "Lyra", display: "standalone", scope: "/", start_url: "/editor/", id: "/editor/", background_color: "#0b0b0d", theme_color: "#0b0b0d" });
    for (const ic of m.icons) {
      const png = readFileSync(pub(ic.src.slice(1)));
      const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
      expect(`${w}x${h}`).toBe(ic.sizes);
    }
    expect(m.icons.some((i) => i.purpose === "maskable" && i.sizes === "512x512")).toBe(true);
    expect(m.icons.some((i) => i.purpose === "any" && i.sizes === "192x192")).toBe(true);
    const a = readFileSync(pub("pwa/icons/apple-touch-icon.png"));
    expect([a.readUInt32BE(16), a.readUInt32BE(20)]).toEqual([180, 180]);
  });
  test("편집기 HTML 두 곳(/editor/ · /)에 머리 태그 · 발표 화면·보기 링크는 원본 그대로", () => {
    for (const f of ["editor/index.html", "index.html"]) {
      const h = readFileSync(pub(f), "utf8");
      expect(h).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />');
      expect(h).toContain('name="apple-mobile-web-app-capable" content="yes"');
      expect(h).toContain('name="apple-mobile-web-app-status-bar-style" content="black-translucent"');
      expect(h).toContain("viewport-fit=cover");
      // 설치 권유를 가장 먼저 막는 인라인 스크립트 — 매니페스트 링크보다 앞
      const bip = h.indexOf('<script>addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__lyraBip=e;});</script>');
      expect(bip).toBeGreaterThan(0);
      expect(bip).toBeLessThan(h.indexOf('rel="manifest"'));
    }
    expect(readFileSync(pub("presenter/index.html"), "utf8")).toBe(read("client/presenter/index.html"));
    expect(readFileSync(pub("v/_/index.html"), "utf8")).toBe(read("client/viewer/index.html"));
  });
  test("sw.js = 빌드 번호가 들어간 사본 · 늘 서버에 확인(_headers)", () => {
    const s = readFileSync(pub("sw.js"), "utf8");
    expect(s).toMatch(/const BUILD = "[0-9a-f]{16}";/);
    expect(s.replace(/const BUILD = "[0-9a-f]{16}";/, 'const BUILD = "__LYRA_BUILD__";')).toBe(swSrc);
    expect(existsSync(pub("sw-killswitch.js"))).toBe(false);
    expect(read("cloud/scripts/build-assets.js")).toMatch(/h\.update\(sw\);/);   // sw.js 원본도 빌드 번호에
    const h = readFileSync(pub("_headers"), "utf8");
    expect(h).toMatch(/\/sw\.js\n  Cache-Control: no-cache/);
    expect(h).toMatch(/\/manifest\.webmanifest\n  Cache-Control: no-cache\n  Content-Type: application\/manifest\+json/);
  });
  test("Worker가 먼저 받는 경로에 PWA 파일이 없다(정적 자산 — Worker CPU 0)", () => {
    const w = read("cloud/wrangler.jsonc");
    const rwf = JSON.parse(w.match(/"run_worker_first":\s*(\[[^\]]*\])/)[1]);
    for (const p of ["/sw.js", "/manifest.webmanifest", "/pwa/icons/icon-192.png"]) {
      expect(rwf.some((r) => !r.startsWith("!") && new RegExp("^" + r.replace(/\*/g, ".*") + "$").test(p))).toBe(false);
    }
    expect(existsSync(pub("pwa/icons/maskable-512.png"))).toBe(true);
  });
});
