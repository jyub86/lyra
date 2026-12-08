#!/usr/bin/env bun
// 클라우드 로그인이 끝나기 전에 알리기(2026-12-08) — 로컬 wrangler dev + 헤드리스 크롬. 합성 데이터만.
//   bun run cloud/test/e2e-login-expiry.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8798 · CDP 9348 · 임시 저장 폴더)
//
// 끝나는 때는 개발용 쿠키 lyra-dev-exp(초)로 흉내 낸다 — localhost + LYRA_DEV_AUTH_BYPASS에서만 읽고, 지나면 Worker가 진짜 Access처럼
// 다른 출처 로그인 화면으로 302를 준다(편집기 fetch는 CORS로 실패 · 소켓은 연 때의 끝나는 때를 기억해 AUTH_EXPIRED).
// 보는 것:
//   · whoami.auth_expires_at = 흉내 낸 exp(사람) · 서비스 토큰에는 없다
//   · 7시간 남음 = 아무것도 안 보인다 · 5시간 남음 = 상단바 아래 띠(시각·다시 로그인 · 화면 안 · 손가락 기기 44px) — 데스크톱·아이패드·휴대폰
//   · 띠는 상단바 다음 흐름 안 — 순서 머리((?) · ☑ 선택)·캔버스 도구줄·목록 첫 줄을 덮지 않는다 · 곧 끝남 = role status ·
//     다시 그려도(30초 점검) [다시 로그인]의 포커스를 잃지 않는다
//   · ✕로 닫으면 사라지고 새로 고쳐도 다시 안 뜬다 · **같은 로그인(끝나는 때 그대로)**에서 1시간 안이 되면 한 번 더(페이지 시계 + 서버 남은 시간을 함께 당긴다)
//   · ▶ 발표 세션 고르기 창 맨 위에 같은 안내 · 그 [다시 로그인] = 로그아웃 확인("다시 로그인할까요?") → Access 로그아웃 주소
//   · 같은 브라우저에 발표 창이 있으면 그 확인창이 경고한다
//   · 넘기는 중에 끝나면: 편집기(데스크톱)·휴대폰 리모컨의 넘기기 = 소켓 AUTH_EXPIRED → HTTP 실패 → 빨간 띠 하나 + **보이는** 토스트
//     "로그인이 끝나 넘기지 못했습니다" · 다시 넘겨도 띠는 하나, 기본 대화상자 없음 · 같은 브라우저 발표 창(출력)에는 아무것도 그리지 않는다
//   · 다른 탭에서 다시 로그인한 것처럼 쿠키를 새로 하면: 다음 넘기기가 서버에 닿고(성공) 빨간 띠가 걷힌다
//   · 다른 기기에서 발표 중이면 다시 로그인 확인은 위험 표시(첫 포커스 [취소]) + "이 기기의 넘기기는 … 멈춥니다"
// 배포판에는 절대 돌리지 않는다(localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8798);
const CDP = Number(process.env.E2E_CDP_PORT || 9348);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org";
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-login-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(SHOTS, { recursive: true });
const persist = join(work, "wrangler-state");
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(100); } return false; };
const nowS = () => Math.floor(Date.now() / 1000);

async function api(tool, args = {}, headers = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", "x-lyra-dev-user": AD, ...headers }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})), w: Number(res.headers.get("x-lyra-rows-written") ?? NaN) };
}
const ok = async (tool, args, headers) => { const r = await api(tool, args, headers); if (r.status !== 200) throw new Error(`${tool} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };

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

const DEVICES = [
  { name: "데스크톱 1440×900", tag: "desktop", w: 1440, h: 900, dpr: 1 },
  { name: "아이패드 세로 820×1180", tag: "ipad820", w: 820, h: 1180, dpr: 2, touch: true },
  { name: "휴대폰 390×844", tag: "phone390", w: 390, h: 844, dpr: 3, touch: true, phone: true },
];

async function newContext() { return (await browser.send("Target.createBrowserContext", {})).result.browserContextId; }
// exp = 이 브라우저 문맥의 흉내 낸 로그인 끝(초) — 쿠키라 fetch와 소켓 손잡기 둘 다에 실린다.
async function setExp(ctxId, exp) {
  await browser.send("Storage.setCookies", { browserContextId: ctxId, cookies: [{ name: "lyra-dev-exp", value: String(exp), domain: "127.0.0.1", path: "/" }] });
}
async function openPage(d, url, ctxId) {
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  await c.send("Network.setExtraHTTPHeaders", { headers: { "x-lyra-dev-user": ED } });
  const net = { logout: [] };
  await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/cdn-cgi/access/logout*", requestStage: "Request" }] });
  const errors = [], native = [], dialogs = [], dlg = { accept: true };
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") { native.push(m.params.message); c.send("Page.handleJavaScriptDialog", { accept: false }); }
    if (m.method === "Fetch.requestPaused") {
      net.logout.push(m.params.request.url);
      c.send("Fetch.fulfillRequest", { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }], body: Buffer.from("<!doctype html><title>stub</title>").toString("base64") });
    }
  });
  await wireDialogs(c, dialogs, dlg);
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  const center = (sel) => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e || !e.getClientRects().length) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const press = async (sel) => {
    const p = await center(sel); if (!p) throw new Error(`없음: ${sel}`);
    await browser.send("Target.activateTarget", { targetId });
    if (d.touch) {
      await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] });
      await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 });
    }
    await sleep(350);
  };
  const reload = () => c.send("Page.reload", {});
  return { c, ev, shot, press, center, reload, errors, native, dialogs, dlg, net, targetId, close: () => browser.send("Target.closeTarget", { targetId }) };
}
const loaded = (P) => waitFor(() => P.ev(`!document.getElementById('account-menu')?.hidden && !!document.querySelector('#slide-list .slide-row')`), 15000);
const banner = (P) => P.ev(`(() => { const b = document.getElementById('login-banner'); if (!b || b.hidden) return null; const r = b.getBoundingClientRect();
  const btn = b.querySelector('.login-relogin'), x = b.querySelector('.login-x'), bar = document.querySelector('.topbar').getBoundingClientRect();
  const hit = btn && document.elementFromPoint(btn.getBoundingClientRect().x + 5, btn.getBoundingClientRect().y + 5);
  return { text: b.innerText, expired: b.classList.contains('expired'), left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: innerWidth, docW: document.documentElement.scrollWidth,
    btnH: btn ? Math.round(btn.getBoundingClientRect().height) : 0, xH: x ? Math.round(x.getBoundingClientRect().height) : 0, hasX: !!x, btnOnTop: !!hit && (hit === btn || btn.contains(hit)),
    belowBar: r.top >= bar.bottom - 1, count: document.querySelectorAll('#login-banner').length, role: b.getAttribute('role') }; })()`);
// 띠가 덮으면 안 되는 단추들 — 보이는 것마다 띠와 겹치지 않고, 그 가운데를 누르면 그 단추가 맞는다.
const covered = (P) => P.ev(`(() => { const b = document.getElementById('login-banner'); if (!b || b.hidden) return null; const br = b.getBoundingClientRect(); const bad = [];
  for (const sel of ['#list-help', '.col.order .select-toggle', '#canvas-bar', '#canvas-bar button', '#slide-list .slide-row', '#service-select', '#open-presenter']) {
    const e = document.querySelector(sel); if (!e || !e.getClientRects().length) continue; const r = e.getBoundingClientRect(); if (r.width === 0 || r.height === 0) continue;
    const overlap = r.left < br.right && r.right > br.left && r.top < br.bottom && r.bottom > br.top;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 12));
    if (hit && hit.closest('#toast')) { if (overlap) bad.push(sel); continue; }   // 잠깐 뜬 알림(토스트)이 가린 것은 띠 탓이 아니다
    if (overlap || !hit || !(hit === e || e.contains(hit))) bad.push(sel + (hit ? ' → ' + (hit.id || hit.className) : ''));
  } return bad; })()`);
// 보이는 토스트(오류) 글자 — 화면에 그려졌을 때만
const toastText = (P) => P.ev(`(() => { const t = document.getElementById('toast'); if (!t || !t.classList.contains('show') || !t.getClientRects().length) return '';
  const r = t.getBoundingClientRect(); if (r.width === 0 || r.bottom <= 0 || r.top >= innerHeight || getComputedStyle(t).visibility === 'hidden' || Number(getComputedStyle(t).opacity) === 0 && !t.classList.contains('show')) return ''; return t.innerText; })()`);

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");

  // ── whoami ─────────────────────────────────────────────────────────────────
  const exp = nowS() + 5 * 3600;
  const wu = await ok("whoami", {}, { "x-lyra-dev-user": ED, "x-lyra-dev-exp": String(exp) });
  check("whoami(사람) = auth_expires_at(흉내 낸 exp) · auth_expires_in", wu.auth_expires_at === new Date(exp * 1000).toISOString() && Math.abs(wu.auth_expires_in - 5 * 3600) <= 3, `${wu.auth_expires_at} · ${wu.auth_expires_in}`);
  const wb = await ok("whoami", {}, { "x-lyra-dev-bot": "dev-bot-client.access", "x-lyra-dev-exp": String(exp) });
  check("whoami(서비스 토큰) = auth_expires_at 없음 · 등록 만료(expires_on)는 그대로", wb.kind === "bot" && !("auth_expires_at" in wb) && wb.expires_on === "2099-12-31", JSON.stringify({ kind: wb.kind, exp: wb.auth_expires_at, on: wb.expires_on }));
  const wn = await ok("whoami", {}, { "x-lyra-dev-user": ED });
  check("끝나는 때를 모르면(흉내 안 함) 없다", !("auth_expires_at" in wn));

  // 합성 예배 6장
  const S = (await ok("create_service", { title: "합성 로그인 예배", date: "2030-12-22", worship_part: "1부" })).service_id;
  for (let i = 0; i < 6; i++) await ok("add_slide", { service_id: S, background: { type: "color", value: `hsl(${i * 50},40%,22%)` }, elements: [{ type: "text", text: `장 ${i + 1}`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff" }] });
  await ok("present_start", { service_id: S });
  const EDITOR = `${BASE}/editor/?service=${S}`;

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  // ── 기기마다: 창 안에서만 · 띠 모양 · 닫기 기억 · 세션 고르기 · 다시 로그인 ─────────────
  for (const d of DEVICES) {
    console.log(`\n— ${d.name}`);
    const ctxId = await newContext();
    await setExp(ctxId, nowS() + 7 * 3600);
    const P = await openPage(d, EDITOR, ctxId);
    check("편집기가 열린다", await loaded(P));
    await sleep(800);
    check("7시간 남음 → 안내 없음", (await banner(P)) === null);

    const exp5 = nowS() + 5 * 3600 + 120;
    await setExp(ctxId, exp5);
    await P.reload(); await loaded(P); await sleep(800);
    const b = await banner(P);
    // 기대 시각 = 쿠키의 exp(초). 페이지는 받은 때 + 남은 초로 계산해 1~2초 어긋날 수 있어 분 경계에서는 앞 분도 맞는 것으로 본다.
    const clocks = await P.ev(`[${exp5}, ${exp5 - 2}].map((t) => { const d = new Date(t * 1000); const h = d.getHours(); return (h < 12 ? '오전' : '오후') + ' ' + (h % 12 || 12) + ':' + String(d.getMinutes()).padStart(2, '0'); })`);
    const clock = { includes: (t) => clocks.some((c) => t.includes(c)) };
    const has = (t) => clock.includes(t);
    check(d.phone ? "5시간 남음 → 상단바 아래 띠: 끝나는 시각 · 예배 중 멈출 수 있음 · [다시 로그인] · 휴대폰은 둘째 줄(이메일 코드 안내) 숨김 — 띠가 낮다" : "5시간 남음 → 상단바 아래 띠: 끝나는 시각 · 예배 중 멈출 수 있음 · 이메일 코드 · [다시 로그인]", !!b && has(b.text) && /예배 중에 끝나면 넘기기가 멈출 수 있어요/.test(b.text) && (d.phone ? !/이메일로 받은 코드/.test(b.text) : /이메일로 받은 코드/.test(b.text)) && /다시 로그인/.test(b.text) && !b.expired,
      b ? b.text.replace(/\s+/g, " ").slice(0, 120) : "(없음)");
    check("띠가 화면 안 · 상단바를 덮지 않음 · 가로로 넘치지 않음 · 단추가 맨 위", !!b && b.left >= 0 && b.right <= b.vw && b.belowBar && b.docW <= b.vw && b.btnOnTop, b && JSON.stringify({ l: Math.round(b.left), r: Math.round(b.right), vw: b.vw, docW: b.docW }));
    if (d.touch) check("손가락 기기: [다시 로그인]·✕ 44px", b && b.btnH >= 44 && b.xH >= 44, b && `${b.btnH}/${b.xH}px`);
    const cov = await covered(P);
    check("띠가 순서 머리((?)·☑ 선택)·캔버스 도구줄·목록 첫 줄·상단바 단추를 덮지 않는다", Array.isArray(cov) && cov.length === 0, JSON.stringify(cov));
    check("곧 끝남 띠 = role status(30초마다 다시 읽지 않는다)", b?.role === "status", b?.role);
    const keep = await P.ev(`(() => { const btn = document.querySelector('#login-banner .login-relogin'); btn.focus();
      document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'));
      return new Promise((r) => setTimeout(() => r(document.activeElement === btn && btn.isConnected), 300)); })()`);
    check("다시 점검해도(화면 복귀·포커스) 띠를 다시 그리지 않아 [다시 로그인] 포커스가 그대로", keep === true);
    await P.shot(join(SHOTS, `login-soon-${d.tag}.png`));

    // ▶ 발표 → 세션 고르기 창 맨 위에 같은 안내
    await P.press("#open-presenter");
    await waitFor(() => P.ev(`!!document.querySelector('dialog.lyra-dialog[open] .login-warn')`), 4000);
    const pw = await P.ev(`(() => { const w = document.querySelector('dialog.lyra-dialog[open] .login-warn'); if (!w) return null; const r = w.getBoundingClientRect(); const first = w.parentElement.firstElementChild === w;
      return { text: w.innerText, first, inView: r.left >= 0 && r.right <= innerWidth, btnH: Math.round(w.querySelector('.login-relogin').getBoundingClientRect().height) }; })()`);
    check("세션 고르기 창 맨 위에 같은 안내 + [다시 로그인]", !!pw && pw.first && pw.inView && has(pw.text) && /다시 로그인/.test(pw.text), pw ? pw.text.replace(/\s+/g, " ").slice(0, 90) : "(없음)");
    if (d.touch) check("손가락 기기: 창 안 [다시 로그인] 44px", pw && pw.btnH >= 44, pw && `${pw.btnH}px`);
    await P.shot(join(SHOTS, `login-picker-${d.tag}.png`));
    // 창의 [다시 로그인] → 같은 로그아웃 확인 → 취소하면 아무 데도 안 간다
    P.dlg.accept = false; P.dialogs.length = 0;
    await P.press("dialog.lyra-dialog[open] .login-warn .login-relogin");
    await waitFor(async () => P.dialogs.length > 0, 4000);
    await sleep(400);
    check("창의 [다시 로그인] → 앱 안 확인 \"다시 로그인할까요?\"(이메일 코드 · 24시간) · 취소하면 그대로", P.dialogs[0]?.title === "다시 로그인할까요?" && /이메일로 받은 코드/.test(P.dialogs[0]?.message) && P.dialogs[0]?.ok === "다시 로그인" && P.net.logout.length === 0,
      P.dialogs[0] ? `${P.dialogs[0].title} / ${P.dialogs[0].ok}` : "(창 없음)");

    // ✕ 닫기 → 사라짐 · 새로 고쳐도 다시 안 뜸
    await P.press("#login-banner .login-x");
    check("✕ → 띠가 닫힌다", (await banner(P)) === null);
    await P.reload(); await loaded(P); await sleep(800);
    check("닫은 뒤 새로 고쳐도 다시 안 뜬다(같은 로그인 동안 기억)", (await banner(P)) === null);
    // 같은 로그인에서 1시간 안 → 한 번 더. 시간이 4시간 10분 흐른 것처럼: 페이지 시계를 당기고(Date.now) 서버가 보는 남은 시간도 같이 줄인다(쿠키 exp를 그만큼 앞으로)
    // → whoami로 다시 알아도 끝나는 때는 그대로(= 같은 로그인 · ✕ 기억이 그대로 맞는다). 끝나는 때가 바뀌어 기억을 잊는 것과 갈라 본다.
    const SHIFT = 4 * 3600 + 10 * 60;
    const dl0 = await P.ev(`JSON.parse(localStorage.getItem('lyra.loginNotice') || 'null')`);
    await setExp(ctxId, exp5 - SHIFT);
    await P.ev(`(() => { const real = Date.now.bind(Date); Date.now = () => real() + ${SHIFT * 1000}; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await waitFor(async () => !!(await banner(P)), 4000); await sleep(1500);   // 단계가 바뀌어 whoami 다시 확인까지
    const b2 = await banner(P);
    const dl1 = await P.ev(`JSON.parse(localStorage.getItem('lyra.loginNotice') || 'null')`);
    check("같은 로그인(끝나는 때 그대로)에서 1시간 안이 되면 ✕로 닫았어도 한 번 더(마지막) — 시각도 같다", !!b2 && !b2.expired && b2.hasX && has(b2.text) && dl0?.stage === "soon" && dl1?.stage === "soon" && dl0.deadline === dl1.deadline,
      b2 ? `${b2.text.slice(0, 40)} · ${JSON.stringify(dl0)}` : "(없음)");
    // 띠의 [다시 로그인] → 확인 → Access 로그아웃 주소
    P.dlg.accept = true; P.dialogs.length = 0;
    await P.press("#login-banner .login-relogin");
    await waitFor(async () => P.net.logout.length > 0, 5000);
    check("띠의 [다시 로그인] → 확인 → Access 로그아웃 주소(→ 로그인 화면 · 새 24시간)", P.dialogs[0]?.title === "다시 로그인할까요?" && /\/cdn-cgi\/access\/logout\?returnTo=/.test(P.net.logout[0] || ""), P.net.logout[0] || "(안 감)");
    check("기본 대화상자 없음 · 페이지 오류 없음", P.native.length === 0 && P.errors.length === 0, JSON.stringify([...P.native, ...P.errors]).slice(0, 200));
    await P.close();
    await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId });
  }

  // ── 같은 브라우저에 발표 창 → 다시 로그인 확인이 경고 ─────────────────────────────
  console.log("\n— 같은 브라우저 발표 창 · 넘기는 중에 끝남");
  {
    const d = DEVICES[0];
    const ctxId = await newContext();
    const LEFT = 20;   // 초 — 이 안에 화면을 준비하고, 지나면 넘긴다(편집기 30초 점검 전에 넘겨 "넘기기 실패"로 띠가 바뀌는지 본다)
    const t0 = Date.now();
    await setExp(ctxId, nowS() + LEFT);
    const Pr = await openPage({ ...d, w: 960, h: 540 }, `${BASE}/presenter/`, ctxId);
    await waitFor(() => Pr.ev(`/장 1/.test(document.getElementById('deck')?.innerText || '')`), 10000);
    const P = await openPage(d, EDITOR, ctxId);
    await loaded(P); await sleep(1000);
    const b = await banner(P);
    check("끝나기 1시간 안 → 띠(마지막)", !!b && !b.expired);
    P.dlg.accept = false; P.dialogs.length = 0;
    await P.press("#login-banner .login-relogin");
    await waitFor(async () => P.dialogs.length > 0, 4000); await sleep(300);
    check("같은 브라우저에 발표 창이 있으면 다시 로그인 확인이 경고한다(위험 표시)", P.dialogs[0]?.title === "그래도 지금 다시 로그인할까요?" && /이 브라우저에 발표 화면이 열려 있습니다/.test(P.dialogs[0]?.message) && P.dialogs[0]?.danger, JSON.stringify(P.dialogs[0]).slice(0, 400));
    check("발표 창(출력)에는 로그인 안내가 없다", await Pr.ev(`!document.getElementById('login-banner') && !document.querySelector('.login-warn') && !/로그인/.test(document.body.innerText)`));

    // 시간이 지나 끝났다 → 편집기에서 넘기기(장 3을 골라 📺 발표로 보내기)
    const before = (await ok("get_presentation_state")).index;
    await sleep(Math.max(0, LEFT * 1000 - (Date.now() - t0) + 1500));
    const stillYellow = await banner(P);
    await P.ev(`(() => { const rows = document.querySelectorAll('#slide-list .slide-row'); rows[2].click(); return true; })()`);
    await sleep(300);
    await P.ev(`document.getElementById('present-here').click(), true`);
    await waitFor(async () => (await banner(P))?.expired, 8000);
    const be = await banner(P);
    let m = ""; await waitFor(async () => /로그인이 끝나 넘기지 못했습니다/.test(m = await toastText(P)), 3000);
    check("끝난 뒤 넘기기 → 소켓 AUTH_EXPIRED → HTTP 실패 → 빨간 띠(닫기 없음 · role alert) + 보이는 알림 \"로그인이 끝나 넘기지 못했습니다\"", stillYellow && !stillYellow.expired && be?.expired && !be.hasX && be.role === "alert" && /끝났습니다/.test(be.text) && /로그인이 끝나 넘기지 못했습니다/.test(m),
      `${stillYellow?.expired}→${be?.expired} · ${m}`);
    check("서버의 발표 위치는 그대로(넘기기가 닿지 않았다)", (await ok("get_presentation_state")).index === before);
    const prShows = await Pr.ev(`(document.getElementById('deck')?.innerText || '').trim()`);
    check("같은 브라우저 발표 창은 직통으로 장 3에 있다(서버 없이) · 그 위에 아무것도 없다", /장 3/.test(prShows) && await Pr.ev(`!document.getElementById('login-banner')`), prShows);
    await P.shot(join(SHOTS, "login-expired-desktop.png"));
    // 다시 넘겨도 띠는 하나 · 창 없음
    P.dialogs.length = 0;
    for (let i = 0; i < 3; i++) { await P.ev(`document.getElementById('present-here').click(), true`); await sleep(400); }
    const b3 = await banner(P);
    check("여러 번 넘겨도 띠는 하나 · 확인창·기본 대화상자 없음", b3?.count === 1 && P.dialogs.length === 0 && P.native.length === 0 && Pr.native.length === 0, JSON.stringify({ n: b3?.count, d: P.dialogs.length, native: P.native.length }));
    // 다른 탭에서 다시 로그인한 것처럼(이 브라우저의 쿠키가 새 24시간) → 다음 넘기기는 서버에 닿고 빨간 띠가 걷힌다(예전엔 끝까지 남아 또 로그아웃하게 했다)
    await setExp(ctxId, nowS() + 24 * 3600);
    await P.ev(`(() => { document.querySelectorAll('#slide-list .slide-row')[3].click(); return true; })()`); await sleep(300);
    await P.ev(`document.getElementById('present-here').click(), true`);
    const moved = await waitFor(async () => (await ok("get_presentation_state")).index === 3, 6000);
    const gone = await waitFor(async () => (await banner(P)) === null, 6000);
    check("다시 로그인된 뒤(쿠키 새로) 넘기기가 닿으면 빨간 띠가 걷힌다", moved && gone, JSON.stringify({ moved, gone, b: (await banner(P))?.text?.slice(0, 30) }));
    check("페이지 오류 없음", P.errors.length === 0 && Pr.errors.length === 0, JSON.stringify([...P.errors, ...Pr.errors]).slice(0, 200));
    await P.close(); await Pr.close();
    await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId });
  }

  // ── 휴대폰 리모컨: 넘기는 중에 끝남 ──────────────────────────────────────────
  {
    const d = DEVICES[2];
    const ctxId = await newContext();
    const LEFT = 16;
    await setExp(ctxId, nowS() + LEFT);
    const P = await openPage(d, EDITOR, ctxId);
    await loaded(P); await sleep(1000);
    const t0 = Date.now();
    // 리모컨(따라가기 — 기본 세션)로 2장으로 넘겨 둔다(끝나기 전엔 된다)
    await P.ev(`(() => { document.querySelectorAll('#slide-list .slide-row')[1].click(); return true; })()`); await sleep(300);
    await P.ev(`document.getElementById('present-here').click(), true`);
    await waitFor(async () => (await ok("get_presentation_state")).index === 1, 4000);
    check("휴대폰 리모컨: 끝나기 전 넘기기는 된다", (await ok("get_presentation_state")).index === 1);
    // 다른 기기(다른 브라우저 문맥)에서 발표 중 → 리모컨의 [다시 로그인]은 위험 확인(첫 포커스 [취소]) — 실수로 눌러 Enter여도 로그아웃되지 않게
    const otherCtx = await newContext();
    const Po = await openPage({ ...DEVICES[0], w: 960, h: 540 }, `${BASE}/presenter/`, otherCtx);
    const liveSeen = await waitFor(() => P.ev(`!document.getElementById('presenting-now').hidden`), 8000);
    P.dlg.accept = false; P.dialogs.length = 0;
    await P.press("#login-banner .login-relogin");
    await waitFor(async () => P.dialogs.length > 0, 4000); await sleep(300);
    const rq = P.dialogs[0];
    check("다른 기기에서 발표 중이면 다시 로그인 = 위험 확인(첫 포커스 [취소]) + \"이 기기의 넘기기는 … 멈춥니다\"", rq?.danger && rq?.focus === "cancel" && rq?.title === "그래도 지금 다시 로그인할까요?" && /이 기기의 넘기기는 이메일 코드를 넣을 때까지 멈춥니다/.test(rq?.message) && P.net.logout.length === 0,
      rq ? `${rq.title} · danger=${rq.danger} · focus=${rq.focus} · live=${liveSeen}` : "(창 없음)");
    P.dialogs.length = 0;   // 위에서 일부러 띄우고 취소한 확인창 — 아래 "창 없음"은 넘기기 실패 뒤만 본다
    await Po.close();
    await browser.send("Target.disposeBrowserContext", { browserContextId: otherCtx });
    await sleep(Math.max(0, LEFT * 1000 - (Date.now() - t0) + 2000));
    await P.ev(`(() => { document.querySelectorAll('#slide-list .slide-row')[4].click(); return true; })()`); await sleep(300);
    await P.ev(`document.getElementById('present-here').click(), true`);
    await waitFor(async () => (await banner(P))?.expired, 8000);
    const be = await banner(P);
    let pm = ""; await waitFor(async () => /로그인이 끝나 넘기지 못했습니다/.test(pm = await toastText(P)), 3000);
    check("휴대폰 리모컨: 끝난 뒤 넘기기 → 빨간 띠(화면 안 · 44px) + 보이는 알림 · 서버 위치 그대로", be?.expired && be.left >= 0 && be.right <= be.vw && be.btnH >= 44 && /넘기지 못했습니다/.test(pm) && (await ok("get_presentation_state")).index === 1, be && JSON.stringify({ l: be.left, r: be.right, h: be.btnH, pm }));
    const cov2 = await covered(P);
    check("휴대폰: 빨간 띠가 목록 머리·첫 줄을 덮지 않는다", Array.isArray(cov2) && cov2.length === 0, JSON.stringify(cov2));
    await P.shot(join(SHOTS, "login-expired-phone390.png"));
    check("기본 대화상자 없음 · 오류 없음", P.native.length === 0 && P.errors.length === 0 && P.dialogs.length === 0, JSON.stringify([...P.native, ...P.errors]).slice(0, 200));
    await P.close();
    await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId });
  }
} catch (e) {
  console.error(e);
  check("예외 없이 끝남", false, e.message);
} finally {
  try { browser?.close(); } catch {}
  chrome?.kill();
  await stopWrangler();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과 · 화면 사진: ${SHOTS}`);
process.exit(pass === results.length ? 0 : 1);
