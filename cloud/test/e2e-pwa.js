#!/usr/bin/env bun
// PWA(앱으로 설치) — 로컬 wrangler dev + 헤드리스 크롬. 합성 데이터만.
//   bun run cloud/test/e2e-pwa.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8801 · CDP 9351 · 임시 저장 폴더)
//
// 보는 것:
//   · 매니페스트(이름·아이콘 4·maskable·standalone·범위) — 크롬 설치 조건 오류 없음(Page.getInstallabilityErrors) · 아이폰 머리 태그
//   · 서비스 워커 /sw.js(범위 "/") — 껍데기만 캐시(/api · /uploads · /v 는 캐시에 없다)
//   · whoami를 붙잡아 둬도 설치 기회(beforeinstallprompt)는 막힌다(머리의 인라인 스크립트) → 메뉴 = 브라우저의 진짜 설치 창 · 메뉴 닫힘(aria-expanded)
//   · 계정 메뉴 "앱으로 설치"(저절로 뜨는 설치 창 없음) → 앱 안 안내창 · 기본 대화상자 없음 · 이미 앱(standalone)이면 숨김
//   · 홈 화면 앱 흉내(display-mode standalone + 안전 영역 47/34px): 데스크톱 · 아이패드 820 · 휴대폰 390 — 상단바·아래 탭이 안전 영역 밖
//   · 발표 화면: 서비스 워커 아래서도 그대로 · 아무것도 더 그리지 않는다(매니페스트·토스트 없음) · 연결이 끊겨도 넘기기 · 새로 고침도 끊긴 채 껍데기
//   · 새 버전(sw.js가 바뀜): 편집기에 토스트 한 번(새 설치를 본 페이지만 — 새로 연 편집기는 다시 안 띄움) · 발표 창은 새로 고치지 않고 토스트도 없다 · 새 서비스 워커는 기다린다
//   · 공개 보기 링크(/v/)는 그대로 열리고 캐시에 안 들어간다 · 설치판 HTML에는 매니페스트가 없다
// 배포판에는 절대 돌리지 않는다(localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8801);
const CDP = Number(process.env.E2E_CDP_PORT || 9351);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org";
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-pwa-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(SHOTS, { recursive: true });
const persist = join(work, "wrangler-state");
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { try { if (await fn()) return true; } catch {} await sleep(150); } return false; };

async function api(tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", "x-lyra-dev-user": AD }, body: JSON.stringify(args) });
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`${tool} ${res.status} ${JSON.stringify(body)}`);
  return body;
}

let wr = null, chrome = null, browser = null;
async function start() {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", "LYRA_READONLY:0"];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token" } })).ok) return; } catch {}
    await Bun.sleep(500);
  }
  throw new Error("wrangler dev가 뜨지 않았습니다");
}
async function stopWrangler() {
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  Bun.spawnSync(["pkill", "-f", `persist-to ${persist}`]);
  Bun.spawnSync(["pkill", "-9", "-f", `workerd serve.*127.0.0.1:${PORT}`]);
  wr = null;
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
const contexts = new Map();
async function openPage(d, url, { ctxKey = d.tag, standalone = false, insets = null, holdWhoami = false } = {}) {
  // ctxKey "default" = 기본 프로필(설치 조건 확인 — 시크릿 같은 새 문맥은 크롬이 "in-incognito"로 설치를 막는다)
  if (ctxKey !== "default" && !contexts.has(ctxKey)) contexts.set(ctxKey, (await browser.send("Target.createBrowserContext", {})).result.browserContextId);
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", ...(ctxKey === "default" ? {} : { browserContextId: contexts.get(ctxKey) }) })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  const features = [];
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    features.push({ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" });
  }
  if (features.length) await c.send("Emulation.setEmulatedMedia", { features });
  let insetOk = null;
  if (insets) insetOk = !(await c.send("Emulation.setSafeAreaInsetsOverride", { insets })).error;
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  const errors = [], dialogs = [], dlg = { accept: true }, reqs = [];
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") dialogs.push({ native: true, text: m.params.message });
    if (m.method === "Network.requestWillBeSent") reqs.push(m.params.request.url);
  });
  await wireDialogs(c, dialogs, dlg);
  dlg.manual = true;
  // whoami를 붙잡아 둔다(느린 연결 흉내 — 편집기는 whoami 뒤에야 applyCloudUi → initPwa) · release()로 놓는다
  const held = [];
  let holding = holdWhoami;
  if (holdWhoami) {
    c.on((m) => {
      if (m.method !== "Fetch.requestPaused") return;
      if (holding) held.push(m.params.requestId);
      else c.send("Fetch.continueRequest", { requestId: m.params.requestId });
    });
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/tools/whoami*", requestStage: "Request" }] });
  }
  const release = async () => { holding = false; for (const id of held.splice(0)) await c.send("Fetch.continueRequest", { requestId: id }); await c.send("Fetch.disable", {}); };
  // 설치한 앱 흉내: 헤드리스 크롬은 display-mode를 흉내 내지 못한다(setEmulatedMedia가 받지 않음) → 페이지의 matchMedia·navigator.standalone만 바꾼다.
  // 화면 배치(안전 영역)는 CDP의 진짜 env(safe-area-inset-*) 흉내로 본다.
  // 크롬이 주는 설치 기회(beforeinstallprompt)를 엿본다 — 앱이 저절로 띄우지 않고 메뉴를 누를 때만 prompt()를 부르는지
  // 모든 리스너가 돈 뒤(setTimeout 0)의 defaultPrevented와, 그때 whoami가 편집기에 반영됐는지(계정 단추 글자)를 남긴다
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener('beforeinstallprompt', (e) => { window.__bip = true; const p = e.prompt.bind(e);
    setTimeout(() => { window.__bipPrevented = e.defaultPrevented; window.__bipBeforeWhoami = !document.getElementById('account-btn')?.textContent; }, 0);
    e.prompt = () => { window.__bipPrompted = (window.__bipPrompted || 0) + 1; return p(); }; }, true)` });
  if (standalone) await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const mm = window.matchMedia.bind(window);
    window.matchMedia = (q) => /display-mode:\\s*standalone/.test(q) ? mm('all') : /display-mode/.test(q) ? mm('not all') : mm(q);
    try { Object.defineProperty(navigator, 'standalone', { get: () => true }); } catch {} })()` });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (name) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); const f = join(SHOTS, name); await Bun.write(f, Buffer.from(r.result.data, "base64")); console.log(`   📷 ${f}`); };
  const press = async (sel) => {
    const b = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!b) throw new Error(`없음: ${sel}`);
    if (d.touch) {
      await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x, y: b.y }] });
      await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: b.x, y: b.y });
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: b.x, y: b.y, button: "left", clickCount: 1 });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.x, y: b.y, button: "left", clickCount: 1 });
    }
    await sleep(250);
  };
  const key = async (k, code = k) => {
    await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: k === "ArrowRight" ? 39 : 0 });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: k === "ArrowRight" ? 39 : 0 });
  };
  return { c, ev, shot, press, key, errors, dialogs, dlg, reqs, insetOk, targetId, release, held, close: () => browser.send("Target.closeTarget", { targetId }) };
}

const DESK = { tag: "desktop-1440", name: "데스크톱 1440×900", w: 1440, h: 900, dpr: 1, touch: false };
const IPAD = { tag: "ipad-820", name: "아이패드 세로 820×1180", w: 820, h: 1180, dpr: 2, touch: true };
const PHONE = { tag: "phone-390", name: "휴대폰 390×844", w: 390, h: 844, dpr: 3, touch: true, phone: true };
const swReady = (P) => P.ev(`navigator.serviceWorker.ready.then((r) => !!r.active && r.scope)`);
const cacheKeys = (P) => P.ev(`(async () => { const out = []; for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) out.push(k + ' ' + new URL(r.url).pathname); } return out; })()`);
const visibleOk = (P) => P.ev(`(() => { const t = document.querySelector('.topbar').getBoundingClientRect(); return { top: Math.round(t.top), left: Math.round(t.left) }; })()`);

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  if (mem.exitCode) throw new Error("멤버 등록 실패 " + mem.stderr.toString().slice(-200));

  const S = (await api("create_service", { title: "합성 PWA 예배", date: "2030-12-22", worship_part: "1부" })).service_id;
  for (let i = 0; i < 6; i++) {
    await api("add_slide", { service_id: S, background: { type: "color", value: `hsl(${i * 50},45%,26%)` },
      elements: [{ type: "text", text: `합성 ${i + 1}장`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff" }] });
  }
  const EDITOR = `${BASE}/editor/?service=${S}`;

  // ── 정적 파일 ─────────────────────────────────────────────────────────────
  const man = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
  check("매니페스트: 이름 Lyra · standalone · 범위 / · 시작 /editor/ · 색", man.name === "Lyra" && man.short_name === "Lyra" && man.display === "standalone" && man.scope === "/" && man.start_url === "/editor/" && man.theme_color === "#0b0b0d");
  const iconOk = [];
  for (const ic of man.icons) { const r = await fetch(BASE + ic.src); iconOk.push(r.ok && /image\/png/.test(r.headers.get("content-type") || "")); }
  check("아이콘 4개(192·512 · maskable 192·512) 모두 받힌다", man.icons.length === 4 && iconOk.every(Boolean) && man.icons.filter((i) => i.purpose === "maskable").length === 2);
  check("apple-touch-icon 받힌다", (await fetch(`${BASE}/pwa/icons/apple-touch-icon.png`)).ok);
  const swRes = await fetch(`${BASE}/sw.js`);
  const swText = await swRes.text();
  check("sw.js: 빌드 번호 · 기다림(skipWaiting·claim 없음)", swRes.ok && /const BUILD = "[0-9a-f]{16}"/.test(swText) && !/skipWaiting\(|clients\.claim\(/.test(swText));
  const edHtml = await (await fetch(`${BASE}/editor/`)).text();
  check("편집기 머리: 매니페스트(use-credentials) · 아이폰 태그 · viewport-fit=cover",
    /rel="manifest" href="\/manifest.webmanifest" crossorigin="use-credentials"/.test(edHtml) && /apple-mobile-web-app-capable" content="yes"/.test(edHtml) && /apple-touch-icon/.test(edHtml) && /viewport-fit=cover/.test(edHtml));
  const prHtml = await (await fetch(`${BASE}/presenter/`)).text();
  check("발표 화면 HTML = 원본 그대로(매니페스트·아이폰 태그 없음)", prHtml === readFileSync(join(REPO, "client/presenter/index.html"), "utf8"));
  check("설치판 편집기 HTML에는 매니페스트가 없다(클라우드 빌드만)", !/rel="manifest"/.test(readFileSync(join(REPO, "client/editor/index.html"), "utf8")));

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  // ── 느린 whoami: 크롬은 매니페스트를 받자마자 설치 기회를 준다 — 편집기 모듈·whoami를 기다리지 않고 머리의 인라인 스크립트가 먼저 막는다 ──
  console.log(`\n── 느린 whoami(설치 권유를 가장 먼저 막는가)`);
  {
    const W = await openPage(DESK, EDITOR, { ctxKey: "default", holdWhoami: true });
    const got = await waitFor(() => W.ev(`window.__bipPrevented !== undefined`), 12000);
    const st = await W.ev(`({ prevented: window.__bipPrevented, beforeWhoami: window.__bipBeforeWhoami, kept: !!window.__lyraBip, held: true })`);
    st.held = W.held.length;
    if (!got) check("크롬이 설치 기회(beforeinstallprompt)를 줬다", false, "12초 안에 안 옴 — 이 크롬은 헤드리스에서 설치 기회를 주지 않는다");
    else {
      check("whoami가 오기 전에 설치 기회가 왔다(늦게 잡으면 막지 못하던 경우)", st.beforeWhoami === true && st.held >= 1, JSON.stringify(st));
      check("그래도 막았다: defaultPrevented === true · window.__lyraBip에 보관", st.prevented === true && st.kept, JSON.stringify(st));
    }
    await W.release();
    await waitFor(() => W.ev(`document.querySelectorAll('.slide-row').length === 6`), 15000);
    await waitFor(() => W.ev(`!!document.getElementById('account-btn')?.textContent && !document.getElementById('install-app').hidden`), 8000);
    await W.press("#account-btn");
    const before = W.dialogs.length;
    await W.press("#install-app");
    await waitFor(() => W.ev(`(window.__bipPrompted || 0) > 0 || !!document.querySelector('dialog.lyra-dialog[open]')`), 5000);
    const prompted = await W.ev(`window.__bipPrompted || 0`);
    const inApp = await W.ev(`!!document.querySelector('dialog.lyra-dialog[open]')`);
    if (got) check("메뉴 “앱으로 설치” = 브라우저의 진짜 설치 창(prompt) — 안내문이 아니다", prompted === 1 && !inApp, JSON.stringify({ prompted, inApp }));
    check("메뉴를 누르면 메뉴가 닫히고 aria-expanded=false(편집기 closeMenus)", await W.ev(`document.getElementById('menu-account').hidden && document.getElementById('account-btn').getAttribute('aria-expanded') === 'false'`));
    if (inApp) await W.ev(`document.querySelector('dialog.lyra-dialog[open] [data-act="ok"]')?.click()`);
    check("기본 대화상자 없음", W.dialogs.length === before && !W.dialogs.some((d) => d.native));
    await W.close();
  }

  // ── 데스크톱 브라우저 탭 ───────────────────────────────────────────────────
  console.log(`\n── ${DESK.name} (브라우저 탭)`);
  const E = await openPage(DESK, EDITOR, { ctxKey: "default" });
  await waitFor(() => E.ev(`document.querySelectorAll('.slide-row').length === 6`), 15000);
  const scope = await swReady(E);
  check("서비스 워커 등록 · 범위 /", scope === `${BASE}/`, scope);
  await E.c.send("Page.reload", {});
  await waitFor(() => E.ev(`document.querySelectorAll('.slide-row').length === 6`), 15000);
  check("새로 고친 뒤 이 화면을 서비스 워커가 맡는다", await waitFor(() => E.ev(`!!navigator.serviceWorker.controller`)));
  const inst = await E.c.send("Page.getInstallabilityErrors", {});
  const ierr = inst.result?.installabilityErrors || [];
  check("크롬 설치 조건: 오류 없음", ierr.length === 0, JSON.stringify(ierr.map((e) => e.errorId)));
  const am = await E.c.send("Page.getAppManifest", {});
  check("크롬이 읽은 매니페스트: 오류 없음", am.result && (am.result.errors || []).length === 0 && /manifest\.webmanifest$/.test(am.result.url), JSON.stringify(am.result?.errors || am.error));
  // 데이터를 한 번 읽게 한다(캐시에 들어가면 안 된다)
  await E.ev(`fetch('/api/tools/whoami', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => r.status)`);
  await sleep(500);
  const keys = await cacheKeys(E);
  check("캐시 = 껍데기만(편집기·공용 파일 있음 · /api /uploads /ws /mcp 없음)",
    keys.some((k) => / \/editor\/editor\.js$/.test(k)) && keys.some((k) => / \/shared\/api\.js$/.test(k)) && !keys.some((k) => / \/(api|uploads|ws|mcp|v|cdn-cgi)(\/|$)/.test(k)), `${keys.length}개`);
  check("캐시 이름 = lyra-shell-<빌드>", keys.every((k) => /^lyra-shell-[0-9a-f]{16} /.test(k)));

  // 계정 메뉴 → 앱으로 설치
  await E.press("#account-btn");
  const btnVis = await E.ev(`!!document.getElementById('install-app')?.getClientRects().length`);
  check("계정 메뉴에 “앱으로 설치”", btnVis);
  await E.shot("desktop-account-menu.png");
  const before = E.dialogs.length;
  const bip = await E.ev(`window.__bip === true`);
  check("크롬이 설치 기회를 줬지만 앱은 저절로 띄우지 않았다", !(await E.ev(`window.__bipPrompted || 0`)), bip ? "beforeinstallprompt 받음" : "받지 않음(안내창 길)");
  await E.press("#install-app");
  await waitFor(() => E.ev(`!!document.querySelector('dialog.lyra-dialog[open]')`) , 3000);
  const opened = await E.ev(`(() => { const d = document.querySelector('dialog.lyra-dialog[open]'); return d ? d.querySelector('.ld-title')?.textContent : null; })()`);
  // 헤드리스는 beforeinstallprompt를 주기도 한다 — 그러면 브라우저의 설치 창(크롬 UI)이고 앱 안 창은 없다
  const gotPrompt = (await E.ev(`window.__bipPrompted || 0`)) === 1;
  check("누르면 앱 안 안내창(또는 브라우저 설치 창) — 저절로 뜬 창은 없었다", !!opened || gotPrompt || E.dialogs.length > before, opened || "브라우저 설치 창");
  await E.shot("desktop-install-help.png");
  await E.ev(`document.querySelector('dialog.lyra-dialog[open] [data-act="ok"]')?.click()`);
  check("기본 대화상자(alert·confirm·prompt) 없음", !E.dialogs.some((d) => d.native));

  // ── 발표 화면(같은 브라우저) — 서비스 워커 아래서도 그대로, 아무것도 더하지 않는다 ─────────────
  console.log(`\n── 발표 화면`);
  const P = await openPage(DESK, `${BASE}/presenter/?start=${S}`, { ctxKey: "default" });
  await waitFor(() => P.ev(`!!document.querySelector('#deck .stage, #deck .slide-layers')`), 15000);
  await sleep(800);
  check("발표 화면도 서비스 워커가 맡는다(같은 범위)", await waitFor(() => P.ev(`!!navigator.serviceWorker.controller`)));
  await P.ev(`window.__marker = 'kept'`);
  const extras = await P.ev(`({ manifest: !!document.querySelector('link[rel=manifest]'), toast: !!document.getElementById('toast'), dialog: !!document.querySelector('dialog'), install: !!document.getElementById('install-app') })`);
  check("발표 화면에 PWA 흔적 없음(매니페스트·토스트·창·설치 단추)", !extras.manifest && !extras.toast && !extras.dialog && !extras.install, JSON.stringify(extras));
  const txt = () => P.ev(`[...document.querySelectorAll('#deck .el-content, #deck [class*=el]')].map((e) => e.textContent).join(' ')`);
  const t0 = await txt();
  // 연결이 끊겨도 넘기기(로컬 우선) — 예전과 같다
  await P.c.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await P.key("ArrowRight");
  const moved = await waitFor(async () => /합성 2장/.test(await txt()), 4000);
  check("연결이 끊긴 채 → 키로 다음 장(그대로 넘어간다)", /합성 1장/.test(t0) && moved);
  await P.shot("presenter-offline.png");
  // 끊긴 채 새로 고침 = 껍데기는 서비스 워커 사본(예전엔 브라우저 오류 화면)
  await P.c.send("Page.reload", {});
  await sleep(2500);
  const shellTitle = await P.ev(`document.title`).catch(() => "");
  check("끊긴 채 새로 고쳐도 발표 화면 껍데기가 뜬다(서비스 워커 사본)", /Lyra/.test(shellTitle), shellTitle);
  await P.c.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  P.errors.length = 0;   // 끊긴 채 띄운 껍데기는 데이터를 못 받아 오류를 낸다(예상) — 다시 연결한 뒤부터 센다
  await P.c.send("Page.reload", {});
  await waitFor(() => P.ev(`!!document.querySelector('#deck .stage, #deck .slide-layers')`), 15000);
  await sleep(800);
  await P.ev(`window.__marker = 'kept'`);

  // ── 새 버전 배포 흉내: public/sw.js의 빌드 번호를 바꾼다 ─────────────────────
  console.log(`\n── 새 버전`);
  const swPath = join(CLOUD, "public/sw.js");
  const oldSw = readFileSync(swPath, "utf8");
  writeFileSync(swPath, oldSw.replace(/const BUILD = "([0-9a-f]{16})"/, 'const BUILD = "e2e0000000000001"'));
  await sleep(1500);   // wrangler dev가 자산을 다시 읽는다
  await E.ev(`navigator.serviceWorker.getRegistration().then((r) => r.update()).catch(() => {})`);
  const toastSeen = await waitFor(() => E.ev(`/새 버전/.test(document.getElementById('toast')?.textContent || '') && document.getElementById('toast').classList.contains('show')`), 10000);
  check("편집기: 새 버전 토스트(새로 고치지 않는다)", toastSeen, await E.ev(`document.getElementById('toast')?.textContent || ''`));
  await E.shot("desktop-update-toast.png");
  const waiting = await E.ev(`navigator.serviceWorker.getRegistration().then((r) => ({ waiting: !!r.waiting, active: r.active?.scriptURL }))`);
  check("새 서비스 워커는 기다린다(열린 창을 넘겨받지 않는다)", waiting.waiting === true, JSON.stringify(waiting));
  await sleep(1000);
  check("발표 창: 새로 고쳐지지 않았고 토스트도 없다", (await P.ev(`window.__marker`)) === "kept" && !(await P.ev(`!!document.getElementById('toast')`)));
  // 새 워커가 기다리는 동안 편집기를 하나 더 연다 — 열 때 waiting만 보고 또 알리지 않는다(예전: 열 때마다 토스트)
  const E2 = await openPage(DESK, EDITOR, { ctxKey: "default" });
  await waitFor(() => E2.ev(`document.querySelectorAll('.slide-row').length === 6`), 15000);
  const w2 = await E2.ev(`navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)`);
  await sleep(2500);
  const t2 = await E2.ev(`document.getElementById('toast')?.textContent || ''`);
  check("새로 연 편집기: 기다리는 워커가 있어도 토스트를 다시 띄우지 않는다", w2 && !/새 버전/.test(t2), JSON.stringify({ waiting: w2, toast: t2 }));
  await E2.close();
  writeFileSync(swPath, oldSw);
  check("발표 창 · 편집기 스크립트 오류 없음", P.errors.length === 0 && E.errors.length === 0, [...P.errors, ...E.errors].slice(0, 2).join(" | "));
  await P.close();
  await E.close();

  // ── 공개 보기 링크 ─────────────────────────────────────────────────────────
  const vl = await api("create_view_link", { service_id: S });
  const V = await openPage(DESK, vl.url, { ctxKey: "default" });
  const vOk = await waitFor(() => V.ev(`document.querySelectorAll('.vw-card, .card, [data-index]').length > 0 || /합성 PWA 예배/.test(document.body.innerText)`), 15000);
  check("공개 보기 링크는 그대로 열린다", vOk);
  check("보기 링크 화면에는 매니페스트가 없다(설치 권유 대상 아님)", !(await V.ev(`!!document.querySelector('link[rel=manifest]')`)));
  check("보기 링크 파일은 캐시에 없다", !(await cacheKeys(V)).some((k) => / \/v\//.test(k)));
  await V.close();

  // ── 홈 화면 앱 흉내: standalone + 안전 영역 ───────────────────────────────
  for (const d of [DESK, IPAD, PHONE]) {
    console.log(`\n── ${d.name} (설치한 앱 흉내)`);
    const insets = d === DESK ? null : d.phone ? { top: 47, bottom: 34, left: 0, right: 0 } : { top: 24, bottom: 20, left: 0, right: 0 };
    const A = await openPage(d, EDITOR, { ctxKey: d.tag + "-app", standalone: true, insets });
    await waitFor(() => A.ev(`document.querySelectorAll('.slide-row').length === 6`), 15000);
    await sleep(900);
    if (insets) check("안전 영역 흉내 적용(CDP)", A.insetOk, "Emulation.setSafeAreaInsetsOverride");
    check("standalone으로 보인다", await A.ev(`matchMedia('(display-mode: standalone)').matches`));
    check("이미 앱이면 “앱으로 설치”를 감춘다", await A.ev(`document.getElementById('install-app').hidden === true`));
    const tb = await visibleOk(A);
    if (insets) check(`상단바가 상태 막대(${insets.top}px) 아래에서 시작`, tb.top >= insets.top, JSON.stringify(tb));
    if (d.phone) {
      const mt = await A.ev(`(() => { const t = document.getElementById('mobile-tabs'); const r = t.getBoundingClientRect(); const b = t.querySelector('button').getBoundingClientRect(); return { bottom: Math.round(r.bottom), btnBottom: Math.round(b.bottom), h: innerHeight }; })()`);
      check("휴대폰 아래 탭 단추가 홈 인디케이터(34px) 위", mt.btnBottom <= mt.h - 34, JSON.stringify(mt));
      await A.press('#mobile-tabs button[data-pane="props"]');
      await sleep(400);
      const ph = await A.ev(`(() => { const h = document.querySelector('.col.panel .panel-head, .col.panel .panel-tabs'); return h ? Math.round(h.getBoundingClientRect().top) : null; })()`);
      check("휴대폰 속성 화면 머리가 상태 막대 아래", ph != null && ph >= 47, String(ph));
      await A.shot(`${d.tag}-app-props.png`);
      await A.press('#mobile-tabs button[data-pane="list"]');
      await sleep(300);
    }
    if (d === IPAD) {
      await A.press("#props-toggle");
      await sleep(400);
      const dr = await A.ev(`(() => { const p = document.querySelector('.col.panel').getBoundingClientRect(); return { top: Math.round(p.top), bottom: Math.round(p.bottom), pb: getComputedStyle(document.querySelector('.col.panel')).paddingBottom, h: innerHeight }; })()`);
      check("아이패드 속성 서랍: 상단바 아래 · 아래 여백에 홈 인디케이터 몫", dr.top >= 24 && parseFloat(dr.pb) >= 32, JSON.stringify(dr));
      await A.shot(`${d.tag}-app-drawer.png`);
      await A.press("#props-close");
      await sleep(300);
    }
    await A.shot(`${d.tag}-app.png`);
    check("스크립트 오류 없음", A.errors.length === 0, A.errors.slice(0, 2).join(" | "));
    await A.close();
  }
} catch (e) {
  console.error(e);
  results.push(false);
} finally {
  try { browser?.close(); } catch {}
  chrome?.kill();
  await stopWrangler();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과 · 화면 사진 ${SHOTS}`);
process.exit(pass === results.length ? 0 : 1);
