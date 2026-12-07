#!/usr/bin/env bun
// 여러 발표 세션(v4.39)을 로컬 wrangler dev에서 처음부터 끝까지. 합성 데이터만.
//   bun run cloud/test/e2e-sessions.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8794 · CDP 9344 · 임시 저장 폴더 · LYRA_PRESENT_IDLE_MS 15초)
//
// 2026-12-07 오너 요청 "현재는 한 번에 하나의 세션밖에 사용할 수 없습니다. 여러 세션을 사용할 수 있도록 변경해 주세요." 보는 것:
//   · 예전 발표 주소(/presenter/ — 방송실 PC 즐겨찾기)는 기본 세션을 그대로 따른다
//   · 편집기 ▶ 발표 → 세션 고르기(앱 안 창) → ＋ 새 세션(이름) → 진짜 링크로 새 발표 창 → 두 세션이 서로 다른 예배를 따로 넘긴다
//     (도구 · 발표 창 키 · 소켓: 그 세션의 발표 화면·따라가는 편집기에만 간다) · 세션 이름은 창 제목·안내 줄에만(출력에 없음)
//   · 3세션 동시에 넘길 때 넘기기 한 번 = 행 쓰기 1 · 요청 시간
//   · 남이 넘기는 세션 → "이어받기" 확인 · 휴대폰 리모컨이 세션을 골라 그 세션만 넘긴다 · 아이패드·휴대폰 화면 사진
//   · ⋯ 이름 바꾸기 → 발표 창 제목이 바뀐다 · 세션 끝내기(위험 확인) → 발표 창은 그 화면 그대로 혼자 넘긴다 · 편집기는 기본 세션으로
//   · 발표 화면 없이 쉬는 세션은 저절로 끝난다(시험은 15초) · 원격 MCP get_presentation_state(session · sessions) · 발표 조작 도구는 MCP에 없다
//   · 검토자(방송실 PC 토큰)는 세션 발표 화면을 따라가기만(조작은 예전처럼 FORBIDDEN) · wrangler dev를 다시 켜도 세션이 남는다
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8794);
const CDP = Number(process.env.E2E_CDP_PORT || 9344);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org";
const IDLE_MS = 15000;
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(100); } return false; };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-sessions-"));
const persist = join(work, "wrangler-state");
const shots = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(shots, { recursive: true });
const measured = {};

async function api(who, tool, args = {}) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  const ms = performance.now() - t0;
  return { status: res.status, body: await res.json().catch(() => ({})), w: Number(res.headers.get("x-lyra-rows-written") ?? NaN), r: Number(res.headers.get("x-lyra-rows-read") ?? NaN), ms };
}
const ok = async (who, tool, args) => { const r = await api(who, tool, args); if (r.status !== 200) throw new Error(`${tool} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
let rpcId = 0;
async function rpc(who, method, params = {}) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(who),
    "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) };
  const body = { jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "lyra-e2e-sessions", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } };
  const text = await (await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) })).text();
  return text.startsWith("event:") || text.startsWith("data:") ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : JSON.parse(text);
}
// Bun WebSocket(서비스 토큰·검토자 머리를 실을 수 있다) — 받은 메시지를 모은다.
function sock(who, query) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws?${query}`, { headers: as(who) });
    const msgs = [];
    ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
    ws.onopen = () => resolve({ ws, msgs, send: (o) => ws.send(JSON.stringify(o)) });
    ws.onerror = () => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("ws timeout")), 5000);
  });
}

let wr = null, chrome = null;
async function start({ idle = IDLE_MS } = {}) {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", "LYRA_READONLY:0", ...(idle ? ["--var", `LYRA_PRESENT_IDLE_MS:${idle}`] : [])];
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

// ── 헤드리스 크롬(CDP) ────────────────────────────────────────────────────────
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}, ms = 0) => new Promise((r) => {
    const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params }));
    if (ms) setTimeout(() => { if (wait.has(i)) { wait.delete(i); r({ timeout: true }); } }, ms);
  });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
let browser;
const created = [];
async function attach(targetId, d, { url, who } = {}) {
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  if (d) {
    await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
    if (d.touch) {
      await c.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
    }
  }
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  if (who) await c.send("Network.setExtraHTTPHeaders", { headers: as(who) });
  const errors = [], dialogs = [], dlg = { accept: false, manual: true }, native = [];
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") native.push(m.params.message);
  });
  await wireDialogs(c, dialogs, dlg);
  if (url) await c.send("Page.navigate", { url });
  const ev = async (expr, ms = 15000) => {
    const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, ms);
    if (r.timeout) return "⏳";
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error");
    return r.result?.result?.value;
  };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  // 입력은 앞 창에만 제대로 간다(헤드리스 크롬은 뒤에 있는 창의 터치를 붙잡고 기다린다) → 누르기 전에 그 창을 앞으로.
  const front = () => browser.send("Target.activateTarget", { targetId }, 3000);
  const touch = async (x, y) => { await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }, 3000); await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, 3000); };
  const tapAt = async (x, y) => { await front(); await touch(x, y); };
  // 두 번 탭: 편집기는 400ms 안의 두 번째 탭만 센다 — 앞으로 가져오기는 한 번만(탭마다 하면 기계가 바쁠 때 400ms를 넘겼다)
  const doubleTapAt = async (x, y) => { await front(); await touch(x, y); await sleep(80); await touch(x, y); };
  const clickAt = async (x, y, clickCount = 1) => {
    await front();
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (let i = 1; i <= clickCount; i++) {
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: i });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: i });
    }
  };
  const center = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, h: b.height, w: b.width }; })()`);
  const press = async (sel, nth = 0) => { const p = await center(sel, nth); if (!p) throw new Error(`없음: ${sel}`); if (d?.touch) await tapAt(p.x, p.y); else await clickAt(p.x, p.y); await sleep(300); };
  const KEYS = { Enter: [13, "\r"], Escape: [27], ArrowRight: [39] };
  const key = async (k) => {
    await front();
    const [vk, text] = KEYS[k];
    const b = { key: k, code: k, windowsVirtualKeyCode: vk };
    await c.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...b, ...(text ? { text } : {}) }, 3000);
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", ...b }, 3000);
    await sleep(150);
  };
  const type = async (text) => { await c.send("Input.insertText", { text }); await sleep(100); };
  return { c, ev, shot, tapAt, doubleTapAt, clickAt, center, press, key, type, errors, dialogs, native, targetId, close: () => c.close() };
}
// own: 새 브라우저 문맥(다른 기기 — localStorage·쿠키를 같이 쓰지 않는다)
async function openPage(d, url, { own = false, ...opts } = {}) {
  const browserContextId = own ? (await browser.send("Target.createBrowserContext", { disposeOnDetach: false })).result.browserContextId : undefined;
  const { targetId } = (await browser.send("Target.createTarget", { url: "about:blank", ...(browserContextId ? { browserContextId } : { newWindow: true }) })).result;
  return attach(targetId, d, { url, ...opts });
}
const shows = (P) => P.ev(`(document.getElementById('deck')?.innerText || '').trim()`, 2000);
const openSheet = (P) => P.ev(`(() => { const d = document.querySelector('dialog.lyra-dialog[open]'); if (!d) return null;
  const rows = [...d.querySelectorAll('.ps-row')].map((r) => ({ name: r.querySelector('.ps-name')?.textContent, current: r.classList.contains('current'), live: r.classList.contains('live'),
    sub: r.querySelector('.ps-sub')?.textContent, open: r.querySelector('.ps-open')?.tagName, href: r.querySelector('.ps-open')?.getAttribute('href') || null }));
  const box = d.querySelector('.ld-box').getBoundingClientRect();
  const btnH = [...d.querySelectorAll('.ps-row .ld-btn, .ps-new .ld-btn')].map((b) => Math.round(b.getBoundingClientRect().height));
  return { title: d.querySelector('.ld-title')?.textContent, kind: d.dataset.kind, rows, hasNew: !!d.querySelector('.ps-new-name'), focus: document.activeElement?.className || '',
    box: [box.left, box.top, box.right, box.bottom].map(Math.round), vw: innerWidth, vh: innerHeight, docW: document.documentElement.scrollWidth, minBtn: Math.min(...btnH) }; })()`);
const anyDialog = (P) => P.ev(`(() => { const d = document.querySelector('dialog.lyra-dialog[open]'); if (!d) return null;
  return { title: d.querySelector('.ld-title')?.textContent || '', message: d.querySelector('.ld-msg')?.textContent || '', kind: d.dataset.kind, danger: d.classList.contains('danger'),
    ok: d.querySelector('[data-act="ok"]')?.textContent || '', okHref: d.querySelector('[data-act="ok"]')?.getAttribute('href') || null }; })()`);
const pickService = (P, S) => P.ev(`(async () => { const sel = document.getElementById('service-select'); for (let i = 0; i < 80 && !sel.querySelector('option[value="${S}"]'); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 1200)); sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change'));
  for (let i = 0; i < 60 && !document.querySelector('#slide-list .slide-row'); i++) await new Promise(r => setTimeout(r, 100)); await new Promise(r => setTimeout(r, 500)); return sel.value; })()`);
const rowIdx = (P, name) => P.ev(`[...document.querySelectorAll('dialog.lyra-dialog[open] .ps-row')].findIndex((r) => r.querySelector('.ps-name')?.textContent === ${JSON.stringify(name)})`);
const badge = (P) => P.ev(`(() => { const b = document.getElementById('presenting-now'); return { hidden: b.hidden, text: b.textContent }; })()`);

let pages = [];
try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능 · 저절로 끝내기 15초) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");

  const mk = async (title, prefix, n, hue) => {
    const S = (await ok(AD, "create_service", { title, date: "2030-12-22", worship_part: "1부" })).service_id;
    for (let i = 0; i < n; i++) await ok(AD, "add_slide", { service_id: S, background: { type: "color", value: `hsl(${hue},40%,22%)` },
      elements: [{ type: "text", text: `${prefix} ${i + 1}`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff" }] });
    return S;
  };
  const A = await mk("합성 본당 예배", "본당", 10, 220);
  const B = await mk("합성 교육관 예배", "교육관", 8, 140);
  const C = await mk("합성 청년부 예배", "청년", 6, 20);

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;
  browser.on((m) => { if (m.method === "Target.targetCreated" && m.params.targetInfo.type === "page") created.push(m.params.targetInfo); });
  await browser.send("Target.setDiscoverTargets", { discover: true });

  // ══ 1. 예전 발표 주소 = 기본 세션(방송실 PC 즐겨찾기) ═══════════════════════════
  console.log("\n— 예전 발표 주소(/presenter/) = 기본 세션");
  await ok(AD, "present_start", { service_id: A });
  const P0 = await openPage({ w: 1280, h: 720, dpr: 1 }, `${BASE}/presenter/`, { who: RV });   // 방송실 PC = 검토자 토큰
  pages.push(P0);
  check("예전 주소 /presenter/(검토자 토큰) → 기본 세션의 예배 1장", await waitFor(async () => /^본당 1$/.test(await shows(P0)), 10000), await shows(P0));
  check("창 제목에 세션 이름(기본) · 화면 출력에는 없음", /발표 · 기본/.test(await P0.ev("document.title")) && !/기본/.test(await shows(P0)), await P0.ev("document.title"));

  // ══ 2. 편집기 ▶ 발표 → 세션 고르기 → ＋ 새 세션 ═══════════════════════════════
  console.log("\n— 데스크톱 편집기: ▶ 발표 → 세션 고르기 → 새 세션 “교육관”");
  const D = { w: 1440, h: 900, dpr: 1 };
  const E = await openPage(D, `${BASE}/editor/`);
  pages.push(E);
  await sleep(2500);
  await pickService(E, B);
  await E.press("#open-presenter");
  await waitFor(async () => !!(await openSheet(E)), 4000);
  const sh = await openSheet(E);
  // 기본 세션은 다른 예배(본당)를 발표 중 → [▶ 발표 창 열기]는 바로 가지 않고 먼저 묻는 단추("발표를 이 예배로 바꿀까요?")
  check("▶ 발표 → 앱 안 창(세션 고르기) · 기본 세션 = ● 발표 중 · 이 기기 · 첫 포커스 = 그 세션 [▶ 발표 창 열기](다른 예배라 먼저 묻는 단추)",
    sh && sh.kind === "sheet" && sh.rows.length === 1 && sh.rows[0].name === "기본" && sh.rows[0].live && sh.rows[0].current && sh.rows[0].open === "BUTTON" && /ps-open/.test(sh.focus) && sh.hasNew,
    JSON.stringify(sh && { rows: sh.rows, focus: sh.focus }));
  check("기본 세션 줄: 다른 예배(합성 본당)를 1번째 장에서 발표 중", /합성 본당 예배 · 1번째 장/.test(sh?.rows[0]?.sub || ""), sh?.rows[0]?.sub);
  await E.shot(join(shots, "desktop-session-picker.png"));
  await E.press("dialog.lyra-dialog[open] .ps-new-name");
  await E.type("교육관");
  const n0 = created.length;
  await E.press("dialog.lyra-dialog[open] .ps-new-open");
  await waitFor(async () => created.length > n0, 5000);
  const p1Info = created[created.length - 1];
  check("＋ 새 세션 [▶ 새 세션으로 발표] → 새 발표 창(사용자 동작으로 연 링크 — 팝업 차단 없음)", !!p1Info && p1Info.openerId === E.targetId, `opener=${p1Info?.openerId === E.targetId ? "편집기" : p1Info?.openerId}`);
  const P1 = await attach(p1Info.targetId, { w: 1280, h: 720, dpr: 1 });
  pages.push(P1);
  check("새 세션 발표 창 → 교육관 예배 1장", await waitFor(async () => /^교육관 1$/.test(await shows(P1)), 10000), await shows(P1));
  const p1url = await P1.ev("location.search");
  const SID = new URLSearchParams(p1url).get("s");
  check("주소에서 start·name을 지우고 세션(?s=)만 남긴다(새로 고쳐도 같은 세션 · 1장으로 안 돌아간다)", !!SID && !/start=|name=/.test(p1url), p1url);
  check("발표 창 제목 = “교육관” · 출력에는 세션 이름 없음", /발표 · 교육관/.test(await P1.ev("document.title")) && !/교육관 ·/.test(await shows(P1)), await P1.ev("document.title"));
  check("기본 세션 발표 화면은 그대로(본당 1)", /^본당 1$/.test(await shows(P0)), await shows(P0));
  await waitFor(async () => /교육관 1\/8/.test((await badge(E)).text), 8000);
  const bE = await badge(E);
  check("편집기가 새 세션을 따라간다 · 상단바 “● 교육관 1/8”", !bE.hidden && /● 교육관 1\/8/.test(bE.text), JSON.stringify(bE));
  check("편집기 기기에 기억(localStorage lyra.presentSession)", await E.ev(`localStorage.getItem('lyra.presentSession')`) === SID);

  // ══ 3. 두 세션이 따로 넘긴다 ═══════════════════════════════════════════════════
  console.log("\n— 두 세션 따로 넘기기 · 소켓은 그 세션에만");
  const fMain = await sock(ED, "role=editor");
  const fEdu = await sock(ED, `role=editor&s=${SID}`);
  await sleep(400);
  const sessionsMsg = fMain.msgs.find((m) => m.type === "sessions");
  check("편집기 소켓: 세션 목록(sessions)을 받는다 · 둘 다 발표 중", sessionsMsg?.list?.length === 2 && sessionsMsg.list.every((x) => x.live), JSON.stringify(sessionsMsg?.list?.map((x) => [x.name, x.live])));
  fMain.msgs.length = 0; fEdu.msgs.length = 0;
  const g1 = await api(ED, "present_goto", { session: SID, page_index: 3 });
  await waitFor(async () => /^교육관 4$/.test(await shows(P1)), 4000);
  check("교육관 세션 4장 → 교육관 발표 창만 넘어간다", /^교육관 4$/.test(await shows(P1)) && /^본당 1$/.test(await shows(P0)), `${await shows(P1)} / ${await shows(P0)}`);
  const g2 = await api(ED, "present_goto", { page_index: 2 });   // 세션 없음 = 기본 세션(예전 호출)
  await waitFor(async () => /^본당 3$/.test(await shows(P0)), 4000);
  check("세션 없는 예전 호출 = 기본 세션 3장 → 본당 발표 창만", /^본당 3$/.test(await shows(P0)) && /^교육관 4$/.test(await shows(P1)), `${await shows(P0)} / ${await shows(P1)}`);
  await sleep(300);
  check("소켓: 기본 세션을 따르는 편집기는 기본 세션 소식만 · 교육관을 따르는 편집기는 교육관 소식만",
    fMain.msgs.filter((m) => m.type === "present").every((m) => m.session === "main") && fEdu.msgs.filter((m) => m.type === "present").every((m) => m.session === SID)
    && fMain.msgs.some((m) => m.type === "present" && m.index === 2) && fEdu.msgs.some((m) => m.type === "present" && m.index === 3),
    JSON.stringify({ main: fMain.msgs.filter((m) => m.type === "present").map((m) => [m.session, m.index]), edu: fEdu.msgs.filter((m) => m.type === "present").map((m) => [m.session, m.index]) }));
  await browser.send("Target.activateTarget", { targetId: P1.targetId });
  await P1.key("ArrowRight");
  await waitFor(async () => (await ok(AD, "get_presentation_state", { session: SID })).index === 4, 4000);
  check("교육관 발표 창 → 키 → 교육관 세션만 5장(기본 세션 3장 그대로)", (await ok(AD, "get_presentation_state", { session: SID })).index === 4 && (await ok(AD, "get_presentation_state", {})).index === 2);
  check("넘기기 한 번 = 행 쓰기 1(세션 행 하나)", g1.w === 1 && g2.w === 1, `w=${g1.w},${g2.w} · r=${g1.r},${g2.r}`);
  await waitFor(async () => /교육관 5\/8/.test((await badge(E)).text), 3000);
  check("편집기 상단바도 따라간다(● 교육관 5/8)", /● 교육관 5\/8/.test((await badge(E)).text), (await badge(E)).text);

  // 세 번째 세션(발표 창) + 3세션 넘기기 측정
  const P2 = await openPage({ w: 1280, h: 720, dpr: 1 }, `${BASE}/presenter/?s=yth-e2e-0001&start=${C}&name=${encodeURIComponent("청년부")}`);
  pages.push(P2);
  await waitFor(async () => /^청년 1$/.test(await shows(P2)), 10000);
  const runs = { main: [], [SID]: [], "yth-e2e-0001": [] };
  for (let i = 0; i < 6; i++) {
    for (const [sid, n] of [["main", 10], [SID, 8], ["yth-e2e-0001", 6]]) {
      const r = await api(ED, "present_goto", { session: sid, page_index: i % n });
      runs[sid].push(r);
    }
  }
  await sleep(500);
  const all = Object.values(runs).flat();
  const ws = all.map((r) => r.w), ms = all.map((r) => r.ms).sort((a, b) => a - b);
  measured.advance3 = { calls: all.length, rows_written: [...new Set(ws)], rows_read_max: Math.max(...all.map((r) => r.r)), ms_median: Math.round(ms[ms.length >> 1]), ms_max: Math.round(ms[ms.length - 1]) };
  check("세 세션(본당·교육관·청년부)을 번갈아 18번 넘김 → 모두 200 · 넘기기마다 행 쓰기 1",
    all.every((r) => r.status === 200) && ws.every((w) => w === 1), JSON.stringify(measured.advance3));
  check("…세 발표 창이 각자 자기 세션 마지막 장", /^본당 6$/.test(await shows(P0)) && /^교육관 6$/.test(await shows(P1)) && /^청년 6$/.test(await shows(P2)),
    `${await shows(P0)} / ${await shows(P1)} / ${await shows(P2)}`);

  // ══ 4. 이어받기(남이 넘기는 세션) ══════════════════════════════════════════════
  console.log("\n— 이어받기");
  await ok(ED, "present_goto", { session: SID, page_index: 1 });   // 편집자가 넘긴다 → driver = editor
  await E.press("#open-presenter");
  await waitFor(async () => !!(await openSheet(E)), 4000);
  const sh2 = await openSheet(E);
  const eduRow = sh2.rows.find((r) => r.name === "교육관");
  check("세션 목록: 기본·교육관·청년부(발표 중 셋) · 교육관 줄에 마지막으로 넘긴 사람(editor)", sh2.rows.map((r) => r.name).join() === "기본,교육관,청년부" && sh2.rows.every((r) => r.live) && /editor/.test(eduRow?.sub || ""),
    JSON.stringify(sh2.rows.map((r) => [r.name, r.sub])));
  check("남이 넘기는 세션의 [▶ 발표 창 열기]는 바로 가는 링크가 아니라 먼저 묻는 단추", eduRow?.open === "BUTTON", eduRow?.open);
  await E.press("dialog.lyra-dialog[open] .ps-row .ps-open", await rowIdx(E, "교육관"));
  await waitFor(async () => /이어받기/.test((await anyDialog(E))?.ok || ""), 3000);
  const tk = await anyDialog(E);
  check("“editor님이 “교육관” 세션을 넘기고 있습니다” · [이어받기] = 진짜 링크(그 세션 주소)", /editor님이 “교육관” 세션을 넘기고 있습니다/.test(tk?.title) && tk?.ok === "이어받기" && new RegExp(`s=${SID}`).test(tk?.okHref || ""), JSON.stringify(tk));
  await E.shot(join(shots, "desktop-takeover.png"));
  const n1 = created.length;
  await E.press('dialog.lyra-dialog[open] [data-act="ok"]');
  await waitFor(async () => created.length > n1, 5000);
  const P1b = await attach(created[created.length - 1].targetId, { w: 1280, h: 720, dpr: 1 });
  pages.push(P1b);
  await waitFor(async () => /^교육관 2$/.test(await shows(P1b)), 8000);
  const afterTk = await ok(AD, "get_presentation_state", { session: SID });
  check("이어받기 → 같은 예배라 위치 그대로(교육관 2) · 마지막으로 넘긴 사람 = 나(admin) · 다른 창은 그대로", /^교육관 2$/.test(await shows(P1b)) && afterTk.index === 1 && /admin/.test(afterTk.driver?.who || "") && /^교육관 2$/.test(await shows(P1)),
    JSON.stringify({ idx: afterTk.index, driver: afterTk.driver?.who }));
  await P1b.close(); await browser.send("Target.closeTarget", { targetId: P1b.targetId });

  // ══ 5. 휴대폰 리모컨: 세션을 골라 그 세션만 넘긴다 ═════════════════════════════
  console.log("\n— 휴대폰 리모컨 · 아이패드");
  const PH = { w: 390, h: 844, dpr: 3, touch: true };
  const M = await openPage(PH, `${BASE}/editor/`, { who: ED, own: true });
  pages.push(M);
  await sleep(3000);
  await pickService(M, B);
  await M.press("#open-presenter");
  await waitFor(async () => !!(await openSheet(M)), 4000);
  const msh = await openSheet(M);
  check("휴대폰: 세션 고르기 창이 화면 안 · 옆으로 안 넘친다 · 단추 44px", msh && msh.box[0] >= 0 && msh.box[2] <= msh.vw && msh.box[3] <= msh.vh && msh.docW <= msh.vw && msh.minBtn >= 44,
    JSON.stringify(msh && { box: msh.box, vw: msh.vw, minBtn: msh.minBtn }));
  await M.shot(join(shots, "phone-session-picker.png"));
  await M.press("dialog.lyra-dialog[open] .ps-row .ps-follow", await rowIdx(M, "교육관"));
  // 교육관은 admin이 마지막으로 넘겼다 → 리모컨으로 잡기 전에 "이어받기"를 묻는다(링크 없는 확인)
  await waitFor(async () => /이어받기/.test((await anyDialog(M))?.ok || ""), 3000);
  const mq = await anyDialog(M);
  check("📱 리모컨(교육관) → 남(admin)이 넘기던 세션이라 먼저 “이어받기” 확인", /admin님이 “교육관” 세션을 넘기고 있습니다/.test(mq?.title || "") && !mq?.okHref, JSON.stringify(mq && { title: mq.title, href: mq.okHref }));
  await M.shot(join(shots, "phone-takeover.png"));
  await M.press('dialog.lyra-dialog[open] [data-act="ok"]');
  await sleep(500);
  check("…이어받기 → 이 기기가 교육관을 따라간다(기기에 기억)", await M.ev(`localStorage.getItem('lyra.presentSession')`) === SID);
  await M.press('#mobile-tabs button[data-pane="list"]');
  const r6 = await M.center(".slide-row", 5);
  await M.doubleTapAt(r6.x - 20, r6.y);
  let tapRetry = false;
  if (!(await waitFor(async () => /^교육관 6$/.test(await shows(P1)), 4000))) {
    tapRetry = !(await anyDialog(M));   // 확인창이 떠 있으면 다시 탭하지 않는다(그건 앱 쪽 문제 — 아래 확인이 잡는다)
    // 기계가 바빠 두 탭 사이가 400ms를 넘겼으면(시험 도구 쪽 지연) 한 번 더 — 앱이 두 번 넘기지는 않는다(같은 장)
    if (tapRetry) { await M.doubleTapAt(r6.x - 20, r6.y); await waitFor(async () => /^교육관 6$/.test(await shows(P1)), 4000); }
  }
  check("휴대폰 순서에서 6번째 장 두 번 탭 → 교육관 발표 창만 6장(본당·청년부 그대로)", /^교육관 6$/.test(await shows(P1)) && /^본당 6$/.test(await shows(P0)) && /^청년 6$/.test(await shows(P2)),
    `${await shows(P1)} / ${await shows(P0)} / ${await shows(P2)}${tapRetry ? " (두 번 탭을 한 번 더 — 시험 도구 지연)" : ""}`);
  await M.shot(join(shots, "phone-remote-list.png"));
  const mb = await badge(M);
  check("휴대폰 상단바 “● 교육관 6/8”", /● 교육관 6\/8/.test(mb.text), mb.text);

  const IP = { w: 820, h: 1180, dpr: 2, touch: true };
  const T = await openPage(IP, `${BASE}/editor/`, { who: ED, own: true });
  pages.push(T);
  await sleep(3000);
  await pickService(T, A);
  await T.press("#open-presenter");
  await waitFor(async () => !!(await openSheet(T)), 4000);
  const tsh = await openSheet(T);
  check("아이패드: 세션 고르기 창이 화면 안 · 단추 44px · 세 세션", tsh && tsh.box[2] <= tsh.vw && tsh.box[3] <= tsh.vh && tsh.minBtn >= 44 && tsh.rows.length === 3, JSON.stringify(tsh && { box: tsh.box, minBtn: tsh.minBtn }));
  await T.shot(join(shots, "ipad-session-picker.png"));
  await T.key("Escape");

  // ══ 6. ⋯ 이름 바꾸기 · 세션 끝내기 ══════════════════════════════════════════════
  console.log("\n— ⋯ 이름 바꾸기 · 끝내기");
  await E.ev(`document.querySelector('dialog.lyra-dialog[open]') && document.querySelector('dialog.lyra-dialog[open] [data-act="cancel"]')?.click(), true`);
  await sleep(300);
  await E.press("#open-presenter");
  await waitFor(async () => !!(await openSheet(E)), 4000);
  await E.press("dialog.lyra-dialog[open] .ps-row .ps-more", await rowIdx(E, "교육관"));
  await waitFor(async () => (await anyDialog(E))?.kind === "choose", 3000);
  await E.ev(`[...document.querySelectorAll('dialog.lyra-dialog[open] .ld-btn')].find((b) => b.textContent === '이름 바꾸기').click(), true`);
  await waitFor(async () => (await anyDialog(E))?.kind === "prompt", 3000);
  await E.ev(`(() => { const i = document.querySelector('dialog.lyra-dialog[open] .ld-input'); i.value = '교육관 2층'; i.dispatchEvent(new Event('input')); return true; })()`);
  await E.press('dialog.lyra-dialog[open] [data-act="ok"]');
  check("이름 바꾸기 → 발표 창 제목이 바로 바뀐다(“교육관 2층”)", await waitFor(async () => /발표 · 교육관 2층/.test(await P1.ev("document.title")), 4000), await P1.ev("document.title"));
  await waitFor(async () => /교육관 2층/.test((await badge(E)).text), 3000);
  check("편집기 상단바도 새 이름", /● 교육관 2층/.test((await badge(E)).text), (await badge(E)).text);

  await E.press("#open-presenter");
  await waitFor(async () => !!(await openSheet(E)), 4000);
  await E.press("dialog.lyra-dialog[open] .ps-row .ps-more", await rowIdx(E, "교육관 2층"));
  await waitFor(async () => (await anyDialog(E))?.kind === "choose", 3000);
  await E.ev(`[...document.querySelectorAll('dialog.lyra-dialog[open] .ld-btn')].find((b) => b.textContent === '세션 끝내기').click(), true`);
  await waitFor(async () => (await anyDialog(E))?.kind === "confirm", 3000);
  const endQ = await anyDialog(E);
  check("세션 끝내기 = 위험 확인(빨간 단추) · 발표 화면은 그대로 혼자 넘긴다고 알린다", endQ?.danger && endQ.ok === "세션 끝내기" && /혼자 넘깁니다/.test(endQ.message), JSON.stringify(endQ));
  await E.shot(join(shots, "desktop-end-session.png"));
  await E.press('dialog.lyra-dialog[open] [data-act="ok"]');
  await waitFor(async () => /끝난 세션/.test(await P1.ev("document.title")), 4000);
  check("끝낸 세션의 발표 창: 화면 그대로(교육관 6) · 제목에 “끝난 세션”", /^교육관 6$/.test(await shows(P1)) && /끝난 세션/.test(await P1.ev("document.title")), await P1.ev("document.title"));
  await browser.send("Target.activateTarget", { targetId: P1.targetId });
  await P1.key("ArrowRight");
  check("…혼자 넘긴다(→ 교육관 7) · 서버에는 없다(NOT_FOUND)", await waitFor(async () => /^교육관 7$/.test(await shows(P1)), 3000) && (await api(AD, "get_presentation_state", { session: SID })).status === 404);
  check("편집기는 기본 세션으로 돌아간다(기억도)", await waitFor(async () => (await E.ev(`localStorage.getItem('lyra.presentSession')`)) === "main", 4000));
  check("휴대폰 리모컨도 기본 세션으로(끝난 세션을 넘기지 않는다)", await waitFor(async () => (await M.ev(`localStorage.getItem('lyra.presentSession')`)) === "main", 4000));

  // ══ 7. 원격 MCP · 검토자 ═════════════════════════════════════════════════════
  console.log("\n— 원격 MCP · 검토자(방송실 PC)");
  const tl = await rpc(ED, "tools/list");
  const names = new Set((tl.result?.tools || []).map((t) => t.name));
  check("원격 MCP: get_presentation_state 있음 · 발표 조작(present_*)은 없음", names.has("get_presentation_state") && ![...names].some((n) => n.startsWith("present_")), [...names].filter((n) => /present/.test(n)).join());
  const mc = await rpc(ED, "tools/call", { name: "get_presentation_state", arguments: { sessions: true } });
  const mj = JSON.parse(mc.result?.content?.[0]?.text || "{}");
  check("MCP get_presentation_state(sessions:true) → 기본 + 청년부 · 예전처럼 인자 없으면 기본 세션", mj.session === "main" && mj.sessions?.map((x) => x.name).join() === "기본,청년부", JSON.stringify(mj.sessions?.map((x) => [x.name, x.index])));
  const mc2 = await rpc(RV, "tools/call", { name: "get_presentation_state", arguments: { session: "yth-e2e-0001" } });
  check("MCP(검토자) get_presentation_state(session) → 그 세션", JSON.parse(mc2.result?.content?.[0]?.text || "{}").name === "청년부");
  const rvGo = await api(RV, "present_goto", { session: "yth-e2e-0001", page_index: 1 });
  check("검토자 토큰의 세션 넘기기는 예전처럼 FORBIDDEN", rvGo.status === 403 && rvGo.body.code === "FORBIDDEN", `${rvGo.status} ${rvGo.body.code}`);
  const rvP = await sock(RV, "role=presenter&s=yth-e2e-0001");
  await sleep(300);
  const rvInit = rvP.msgs.find((m) => m.type === "present");
  check("검토자 발표 화면 소켓(?s=청년부)은 그 세션을 따라간다", rvInit?.session === "yth-e2e-0001" && rvInit?.index === 5, JSON.stringify(rvInit && { s: rvInit.session, i: rvInit.index }));
  rvP.ws.close();

  // ══ 8. 저절로 끝나기(발표 화면 없이 쉬는 세션) ══════════════════════════════════
  console.log("\n— 저절로 끝나기(15초)");
  await ok(ED, "present_start", { service_id: A, session: "idle-e2e-01", name: "쉬는 세션" });
  const fIdle = await sock(ED, "role=editor&s=idle-e2e-01");
  await sleep(IDLE_MS + 1500);
  const list = await ok(ED, "get_presentation_state", { sessions: true });
  await sleep(300);
  check("발표 화면 없이 15초 쉰 세션은 목록을 볼 때 끝난다 · 발표 화면이 붙은 세션(기본·청년부)은 그대로",
    list.sessions.map((x) => x.name).join() === "기본,청년부", JSON.stringify(list.sessions.map((x) => x.name)));
  check("…그 세션을 따르던 편집기에 “end”(idle)", fIdle.msgs.some((m) => m.type === "present" && m.action === "end" && m.reason === "idle"), JSON.stringify(fIdle.msgs.filter((m) => m.type === "present").map((m) => m.action)));
  fIdle.ws.close(); fMain.ws.close(); fEdu.ws.close();

  // ══ 9. 오류 · 기본 대화상자 ═══════════════════════════════════════════════════
  for (const [label, P] of [["편집기(데스크톱)", E], ["편집기(휴대폰)", M], ["편집기(아이패드)", T], ["발표 창(기본)", P0], ["발표 창(교육관)", P1], ["발표 창(청년부)", P2]]) {
    check(`${label}: 기본 대화상자 없음 · 페이지 오류 없음`, P.native.length === 0 && P.errors.length === 0, JSON.stringify(P.errors.slice(0, 2)));
  }

  // ══ 10. wrangler dev를 다시 켜도 세션이 남는다(DO SQLite — Hibernation과 같은 이유) ═════════
  console.log("\n— 다시 켜기");
  const before = await ok(AD, "get_presentation_state", { session: "yth-e2e-0001" });
  for (const P of pages) { try { P.close(); } catch {} }
  chrome.kill(); chrome = null;
  await stopWrangler();
  await start({ idle: 0 });   // 다시 켤 때는 기본 12시간(발표 창을 다 닫았으니 15초면 다시 켜는 사이에 끝난다)
  const after = await ok(AD, "get_presentation_state", { session: "yth-e2e-0001", sessions: true });
  check("다시 켠 뒤에도 청년부 세션 그대로(예배·장·epoch·seq)", after.service_id === C && after.index === before.index && after.epoch === before.epoch && after.seq === before.seq && after.sessions.length === 2,
    JSON.stringify({ idx: after.index, seq: after.seq, n: after.sessions.length }));
} catch (e) {
  console.error(e);
  check("예외 없이 끝까지", false, e.message);
} finally {
  for (const P of pages) { try { P.close(); } catch {} }
  chrome?.kill();
  await stopWrangler();
}

console.log(`\n측정: ${JSON.stringify(measured)}`);
console.log(`화면 사진: ${shots}`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
