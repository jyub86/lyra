// 클라우드 Lyra를 앱으로(PWA) — 편집기에서만 쓴다. 발표 화면(출력)·공개 보기 링크는 이 파일을 싣지 않는다(크로마키 — 아무것도 더 그리지 않는다).
//
// · 매니페스트·아이콘·서비스 워커(/sw.js)는 **클라우드 빌드만** 싣는다(cloud/scripts/build-assets.js가 편집기 HTML 머리에 넣는다).
//   설치판(bun run dev · 윈도우 방송실 PC)에는 <link rel="manifest">가 없어서 여기서 아무것도 하지 않는다.
// · 설치 권유 창을 저절로 띄우지 않는다 — beforeinstallprompt는 build-assets가 편집기 머리에 넣은 인라인 스크립트가 **가장 먼저** 막고 window.__lyraBip에 둔다
//   (이 모듈·whoami를 기다리면 늦다). 여기서는 그걸 이어받는다. 계정 메뉴의 "앱으로 설치" 하나 — 누르면 크롬·엣지는 브라우저의 설치 창,
//   그 밖(아이폰·아이패드 사파리 · 맥 사파리 · 설치 창을 아직 못 받은 크롬)은 앱 안 안내창(브라우저 기본 alert 아님 — dialog.js).
// · 새 버전: 서비스 워커는 기다린다(skipWaiting 없음) → 앱을 다 닫고 다시 열 때 바뀐다. 열린 화면을 새로 고치거나 끊지 않는다.
//   이 페이지가 새 버전 설치(updatefound → installed)를 직접 본 때만 편집기에 토스트 한 번 — 열 때 기다리는 워커가 있다는 것만으로는 알리지 않는다. 발표 창에는 아무것도 없다.
import { ui } from "/shared/dialog.js";

const SW_URL = "/sw.js";
const UPDATE_EVERY_MS = 60 * 60 * 1000;   // 열어 둔 편집기도 한 시간에 한 번 새 버전을 확인(정적 파일 — Worker CPU 0)

let deferred = null;     // 크롬·엣지가 준 beforeinstallprompt(설치 창을 나중에 띄울 수 있다)
let wired = false;
let opts = {};

/** 이 화면이 PWA 머리(매니페스트)를 가진 빌드인가 — 클라우드 빌드만. */
export function pwaEnabled(doc = globalThis.document) {
  return !!doc?.querySelector?.('link[rel="manifest"]');
}

/** 이미 설치한 앱(독립 창)으로 열려 있나. */
export function isStandalone(win = globalThis) {
  try {
    if (win.navigator?.standalone === true) return true;   // iOS 홈 화면 앱
    // fullscreen은 넣지 않는다 — F11 전체 화면 탭도 그렇게 잡힌다(설치한 앱이 아니다).
    return ["standalone", "minimal-ui", "window-controls-overlay"].some((m) => win.matchMedia?.(`(display-mode: ${m})`).matches);
  } catch { return false; }
}

/** 어느 안내를 보일지 — 순수 함수(시험한다). ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints. */
export function installKind(ua = "", touchPoints = 0) {
  const ios = /iPhone|iPod/.test(ua) ? "iphone"
    : (/iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) ? "ipad" : null;   // 아이패드 사파리는 맥처럼 자기를 밝힌다
  if (ios) return ios;
  if (/Edg\//.test(ua)) return "edge";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Chrome\/|Chromium\//.test(ua)) return "chrome";
  if (/Safari\//.test(ua) && /Macintosh/.test(ua)) return "mac-safari";
  return "other";
}

/** 설치 방법 안내 문장(앱 안 안내창용). */
export function installSteps(kind) {
  switch (kind) {
    case "iphone":
    case "ipad":
      return {
        title: kind === "iphone" ? "아이폰에 Lyra 앱 추가" : "아이패드에 Lyra 앱 추가",
        message: "① 사파리 아래(아이패드는 위)의 공유 단추(네모에서 화살표가 나온 모양)를 누릅니다.\n"
          + "② \"홈 화면에 추가\"를 고르고 [추가]를 누릅니다.\n"
          + "③ 홈 화면의 Lyra 아이콘으로 엽니다.\n"
          + "· 앱은 사파리와 로그인이 따로라, 처음 열 때 한 번은 이메일 코드로 로그인합니다.\n"
          + "· 앱에서 ▶ 발표를 누르면 발표 창이 사파리에서 열릴 수 있습니다 — 그때는 사파리에서도 따로 로그인합니다.\n"
          + "· 사파리가 아닌 브라우저(크롬 등)에서는 공유 메뉴에 이 항목이 없을 수 있습니다 — 사파리로 여세요.",
      };
    case "mac-safari":
      return {
        title: "맥에 Lyra 앱 추가(사파리)",
        message: "사파리 메뉴 막대에서 파일 → \"Dock에 추가…\"를 고르고 [추가]를 누릅니다.\n"
          + "Dock의 Lyra 아이콘으로 엽니다. 처음 한 번은 이메일 코드로 다시 로그인합니다.",
      };
    case "firefox":
      return {
        title: "이 브라우저는 앱 설치를 지원하지 않습니다",
        message: "파이어폭스는 웹앱 설치가 없습니다. 크롬이나 엣지(맥은 사파리)로 Lyra를 열어 설치하세요.",
      };
    case "edge":
      return {
        title: "엣지에서 Lyra 설치",
        message: "주소창 오른쪽의 앱 설치 아이콘(＋가 붙은 네모)을 누르거나, 메뉴(⋯) → 앱 → \"Lyra 설치\"를 고릅니다.\n"
          + "아이콘이 안 보이면 이 화면을 한 번 새로 고친 뒤 다시 해 보세요.",
      };
    default:
      return {
        title: "크롬에서 Lyra 설치",
        message: "주소창 오른쪽의 설치 아이콘(모니터에 아래 화살표)을 누르거나, 메뉴(⋮) → 전송, 저장, 공유 → \"페이지를 앱으로 설치…\"(또는 \"Lyra 설치\")를 고릅니다.\n"
          + "아이콘이 안 보이면 이 화면을 한 번 새로 고친 뒤 다시 해 보세요.",
      };
  }
}

function onBip(e) {
  e.preventDefault();   // 브라우저가 저절로 띄우는 설치 막대를 막는다(오너 결정: 설치 권유 팝업 없음) — 메뉴에서 누를 때만
  deferred = e;
  showButton();
}
// 모듈을 실을 때 바로 단다(머리의 인라인 스크립트가 없는 빌드에도 whoami를 기다리지 않게). 매니페스트가 없는 설치판에선 아무것도 안 한다.
if (typeof window !== "undefined" && pwaEnabled()) {
  if (window.__lyraBip) deferred = window.__lyraBip;   // 머리의 인라인 스크립트가 먼저 잡아 둔 것
  window.addEventListener("beforeinstallprompt", onBip);
}

/** 편집기가 클라우드임을 안 뒤(applyCloudUi) 부른다. button = "앱으로 설치" 메뉴 항목, presentersHere = 같은 브라우저 발표 창 수(Promise),
 *  closeMenus = 편집기의 메뉴 닫기(aria-expanded까지 맞춘다). */
export function initPwa({ button = null, presentersHere = null, closeMenus = null } = {}) {
  if (wired || !pwaEnabled() || !("serviceWorker" in navigator)) return false;
  wired = true;
  opts = { button, presentersHere, closeMenus };
  if (!deferred && window.__lyraBip) deferred = window.__lyraBip;
  registerSw();
  window.addEventListener("appinstalled", () => {
    deferred = null;
    showButton();
    ui.toast("Lyra 앱을 설치했습니다");
  });
  if (button) button.onclick = () => install();
  showButton();
  return true;
}

function showButton() {
  const b = opts.button;
  if (b) b.hidden = isStandalone();   // 이미 앱으로 열었으면 감춘다
}

async function install() {
  const b = opts.button;
  if (opts.closeMenus) opts.closeMenus();
  else b?.closest?.(".menu-panel")?.setAttribute?.("hidden", "");
  if (deferred) {
    // 브라우저의 설치 창은 이 창에 붙는 대화상자다 — 같은 브라우저에 발표 창이 있으면 먼저 알린다(전체 화면이 풀릴까 조심).
    const n = opts.presentersHere ? await opts.presentersHere().catch(() => 0) : 0;
    if (n > 0) {
      const go = await ui.confirm({
        title: "발표 창이 열려 있습니다",
        message: "브라우저의 설치 창이 뜨면 발표 창의 전체 화면이 풀릴 수 있습니다. 예배 중이면 발표가 끝난 뒤에 설치하세요.",
        confirmText: "지금 설치", cancelText: "나중에",
      });
      if (!go) return;
    }
    const e = deferred;
    deferred = null;   // 한 번 쓴 것은 다시 못 쓴다
    if (window.__lyraBip === e) window.__lyraBip = null;
    try {
      await e.prompt();
      await e.userChoice;
    } catch { /* 사용자가 닫음 등 */ }
    showButton();
    return;
  }
  const s = installSteps(installKind(navigator.userAgent, navigator.maxTouchPoints || 0));
  await ui.alert({ title: s.title, message: s.message, confirmText: "알겠습니다" });
}

async function registerSw() {
  let reg;
  try {
    // updateViaCache: none — sw.js는 늘 서버에 확인한다(HTTP 캐시가 새 버전을 가리지 않게).
    reg = await navigator.serviceWorker.register(SW_URL, { scope: "/", updateViaCache: "none" });
  } catch { return; }   // 로그인이 끝나 sw.js가 로그인 화면으로 돌려지는 등 — 앱은 그대로 쓴다
  const hadController = !!navigator.serviceWorker.controller;
  const notify = () => {
    if (!hadController) return;   // 처음 설치한 것은 "새 버전"이 아니다
    if (notify.done) return;
    notify.done = true;
    // 화면 파일은 네트워크 먼저라 새로 고치면 이미 새것이다. 서비스 워커(오프라인 사본)만 Lyra 창을 모두 닫았다 열 때 바뀐다.
    ui.toast("Lyra 새 버전이 나왔습니다 — 이 화면은 새로 고치면 적용되고, 나머지는 Lyra 창(발표 창·앱 포함)을 모두 닫았다 다시 열 때 바뀝니다. 발표 창은 그대로 둡니다.", { ms: 9000 });
  };
  // 열 때 이미 기다리는 워커(reg.waiting)가 있다는 것만으로는 알리지 않는다 — 다른 Lyra 창이 열려 있으면 계속 기다리므로 열 때마다 뜬다.
  // 이 페이지가 새 버전 설치를 직접 본 때만(updatefound → installed) 한 번.
  reg.addEventListener("updatefound", () => {
    const w = reg.installing;
    w?.addEventListener("statechange", () => { if (w.state === "installed") notify(); });
  });
  let last = Date.now();
  const check = () => {
    if (document.visibilityState !== "visible" || Date.now() - last < UPDATE_EVERY_MS) return;
    last = Date.now();
    reg.update().catch(() => {});
  };
  document.addEventListener("visibilitychange", check);
  setInterval(check, UPDATE_EVERY_MS);
}
