// Lyra 서비스 워커(클라우드 · PWA) — cloud/scripts/build-assets.js가 public/sw.js로 복사하며 빌드 번호를 넣는다.
//
// 하는 일은 하나: **앱 껍데기(정적 파일)만** 네트워크 먼저 → 연결이 끊겼을 때만 마지막으로 받은 사본.
//   ⚠ 문제가 생겨 서비스 워커를 끄려면 cloud/pwa/sw-killswitch.js(저장소에만 — 서빙하지 않는다)를 이 자리에 낸다 — docs/cloud-cutover.md 6-2절.
//   · 데이터(/api · /ws · /mcp · /uploads · /_migrate)와 공개 보기 링크(/v/) · Access(/cdn-cgi/)는 손대지 않는다 —
//     가로채지 않고(가능한 브라우저는 서비스 워커를 거치지도 않는다 — 정적 경로 규칙) 캐시에도 넣지 않는다.
//   · 로그인(Access) 화면 · 돌려보내기(302) · 오류 응답은 캐시에 넣지 않는다 — 200 · 같은 출처 · 돌려지지 않은 응답만.
//     페이지 이동이 Access로 돌려지면(opaqueredirect) 그대로 브라우저에 넘겨 로그인 화면으로 간다.
//   · 사본: 페이지 이동은 fetch가 실패하면, 하위 파일은 브라우저가 오프라인(navigator.onLine === false)일 때만.
//   · 새 버전은 기다린다(skipWaiting · clients.claim 없음) — 발표 중인 창을 새로 고치거나 끊지 않는다. 앱을 다 닫고 다시 열 때 바뀐다.
//     네트워크 먼저라 새로 고치기만 해도 새 파일을 받는다.
//   · 오프라인 발표 준비(3단계 — 아직 없다)가 생기면 이 파일을 늘린다(서비스 워커를 둘 두지 않는다 — 범위 "/"를 두고 다툰다).
const BUILD = "__LYRA_BUILD__";
const CACHE = `lyra-shell-${BUILD}`;
const PREFIX = "lyra-shell-";

// 서비스 워커를 거치지 않는 경로(가로채지 않음 · 캐시 없음).
const BYPASS = ["/api/", "/ws", "/mcp", "/uploads/", "/_migrate/", "/v/", "/cdn-cgi/", "/vendor/", "/sw.js"];
// 껍데기로 다루는 경로(네트워크 먼저 · 끊겼을 때만 사본).
const SHELL = ["/editor/", "/presenter/", "/shared/", "/themes/", "/fonts/", "/pwa/"];

function bypassed(pathname) {
  return BYPASS.some((p) => (p.endsWith("/")
    ? pathname.startsWith(p) || pathname === p.slice(0, -1)
    : pathname === p || pathname.startsWith(p + "/")));
}
function isShell(pathname) {
  if (bypassed(pathname)) return false;
  return pathname === "/" || pathname === "/index.html" || SHELL.some((p) => pathname.startsWith(p));
}
/** 캐시에 넣어도 되는 응답인가 — 로그인 화면·돌려보내기·오류·다른 출처는 안 된다. */
function cacheable(req, res, origin) {
  if (!res || res.status !== 200 || res.type !== "basic" || res.redirected) return false;
  try { if (new URL(res.url).origin !== origin) return false; } catch { return false; }
  if (/no-store/i.test(res.headers.get("cache-control") || "")) return false;
  const ct = res.headers.get("content-type") || "";
  // 페이지(편집기·발표 화면)는 HTML이어야 하고, 그 밖의 파일이 HTML이면(로그인 화면이 섞여 온 것) 넣지 않는다.
  if (req.mode === "navigate") return /text\/html/i.test(ct);
  return !/text\/html/i.test(ct);
}

if (typeof self !== "undefined" && typeof self.addEventListener === "function" && typeof self.registration !== "undefined") {
  self.addEventListener("install", (e) => {
    // 정적 경로 규칙(크롬 123+): 데이터·보기 링크는 서비스 워커를 깨우지도 않는다. 지원하지 않으면 아래 fetch에서 그냥 지나간다.
    if (typeof e.addRoutes === "function" && typeof URLPattern === "function") {
      const pat = (pathname) => ({ condition: { urlPattern: new URLPattern({ pathname }) }, source: "network" });
      const rules = BYPASS.filter((p) => p !== "/sw.js").flatMap((p) => (p.endsWith("/") ? [pat(`${p}*`)] : [pat(p), pat(`${p}/*`)]));
      e.waitUntil(Promise.resolve().then(() => e.addRoutes(rules)).catch(() => {}));
    }
  });

  self.addEventListener("activate", (e) => {
    // 예전 빌드의 껍데기 사본만 지운다(다른 이름의 캐시는 건드리지 않는다).
    e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))));
  });

  self.addEventListener("fetch", (e) => {
    const req = e.request;
    if (req.method !== "GET" || req.headers.has("range")) return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin || !isShell(url.pathname)) return;   // 그대로 네트워크(브라우저가 처리)
    e.respondWith(networkFirst(e, req, url));
  });
}

/** 캐시에 넣는 열쇠 — 페이지는 주소 꼬리(?s= · ?service= · ?start=)를 뗀 경로 하나(세션·예배마다 항목이 늘지 않게), 파일은 주소 그대로. */
function cacheKey(req, url) {
  return req.mode === "navigate" ? new Request(url.origin + url.pathname) : req;
}
/** 사본을 줘도 되는 실패인가 — 페이지 이동은 fetch가 실패하면(돌려보내기는 실패가 아니다 — 위에서 그대로 넘긴다),
 *  하위 파일은 **브라우저가 오프라인이라고 할 때만**(로그인이 끝나 다른 출처로 돌려져 생긴 실패에 옛 사본을 섞지 않는다). */
function offlineFallbackOk(req, onLine) {
  return req.mode === "navigate" || onLine === false;
}

async function networkFirst(e, req, url) {
  try {
    const res = await fetch(req);
    if (cacheable(req, res, self.location.origin)) {
      const copy = res.clone();
      // 저장은 이 요청이 끝나도 마저 하도록 waitUntil 안에서(워커가 먼저 멈추면 끊긴다).
      e.waitUntil(caches.open(CACHE).then((c) => c.put(cacheKey(req, url), copy)).catch(() => {}));
    }
    return res;   // 돌려보내기(Access 로그인)도 그대로 — 브라우저가 따라간다
  } catch (err) {
    if (!offlineFallbackOk(req, self.navigator?.onLine)) throw err;
    // 마지막 사본(페이지는 꼬리 없는 경로로 넣었다 — 같은 화면 파일이다).
    const hit = await caches.match(cacheKey(req, url), { cacheName: CACHE })
      || await caches.match(req, { cacheName: CACHE, ignoreSearch: true });
    if (hit) return hit;
    throw err;
  }
}
