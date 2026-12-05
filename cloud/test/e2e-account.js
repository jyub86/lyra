#!/usr/bin/env bun
// 클라우드 편집기 계정 메뉴 · 로그아웃을 헤드리스 크롬으로 확인한다(휴대폰·아이패드는 터치 흉내). 합성 데이터만.
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write -- --var ACCESS_TEAM_DOMAIN:example-team.cloudflareaccess.com
//   LYRA_MIGRATE_TOKEN=dev-migrate-token bun run cloud/migrate/migrate.js members --url http://127.0.0.1:8787 --state <작업 폴더> --file cloud/test/dev-members.json
//   bun run cloud/test/e2e-account.js [http://127.0.0.1:8787] [크롬 경로] [--shots=<폴더>]
//
// 2026-12-05 오너 보고 "로그인한 뒤 로그아웃할 방법이 없다". 보는 것:
//   · 상단바 계정 동그라미가 화면 안 · 손가락 기기 44px · 휴대폰은 1줄(▶ 발표 옆) · 상단바가 옆으로 넘치지 않는다
//   · 누르면 이메일·역할(관리자·편집자)·로그아웃이 화면 안에 맨 위로 보인다 · 바깥을 누르면 닫힌다
//   · 로그아웃 = Access 주소(이 앱 → 팀 도메인 → /editor/). 실제 Access는 없으니 /cdn-cgi/access/logout 요청을 붙잡아 주소만 본다
//   · 캔버스에서 고치던 글자는 로그아웃 전에 저장된다 · 서버로 가는 중인 저장은 끝날 때까지 기다린다 ·
//     8초 안에 안 끝나면 "저장되지 않은 변경 1건"을 알리고, 취소하면 그대로 남는다
//   · 같은 브라우저에 발표 화면이 열려 있으면 경고 · 다른 기기(다른 브라우저 문맥)의 발표 화면은 로그아웃 뒤에도 그대로 따라간다
//   · 발표 화면·공개 보기 링크에는 계정 메뉴·로그아웃이 없다
// 배포판에는 절대 돌리지 않는다 — 주소가 localhost가 아니면 바로 멈춘다.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = (process.argv.find((a) => a.startsWith("http")) || "http://127.0.0.1:8787").replace(/\/+$/, "");
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("http") && !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("로컬 주소에만 돌립니다"); process.exit(2); }
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-account-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || SP;
mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.E2E_CDP_PORT || 9338);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const H = { "content-type": "application/json", "x-lyra-dev-user": "admin@example.org" };
const api = async (tool, args = {}) => (await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: H, body: JSON.stringify(args) })).json();

const DEVICES = [
  { name: "휴대폰 390×844", tag: "phone390", w: 390, h: 844, dpr: 3, touch: true, phone: true },
  { name: "휴대폰 360×800", tag: "phone360", w: 360, h: 800, dpr: 3, touch: true, phone: true },
  { name: "아이패드 세로 820×1180", tag: "ipad820", w: 820, h: 1180, dpr: 2, touch: true },
  { name: "아이패드 가로 1180×820", tag: "ipad1180", w: 1180, h: 820, dpr: 2, touch: true },
  { name: "데스크톱 1440×900", tag: "desktop", w: 1440, h: 900, dpr: 1, touch: false },
];

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${SP}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; } catch { await sleep(250); } }
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
const browser = connect(ver.webSocketDebuggerUrl);
await browser.ready;

// 브라우저 문맥 = 기기 하나(쿠키·저장소를 나누지 않는다). 같은 문맥에 창을 더 열면 "같은 브라우저의 다른 탭"이다.
async function newContext() { return (await browser.send("Target.createBrowserContext", {})).result.browserContextId; }
async function openPage(d, url, { ctxId, user } = {}) {
  const ownCtx = !ctxId;
  ctxId ||= await newContext();
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${PORT}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  if (user) await c.send("Network.setExtraHTTPHeaders", { headers: { "x-lyra-dev-user": user } });
  // 로그아웃 주소(Access — 로컬에는 없다)와 저장 요청을 붙잡는다. 저장은 hold(ms)만큼 늦춰 "가는 중인 저장"을 만든다.
  const net = { logout: [], writes: [], hold: 0 };
  await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/cdn-cgi/access/logout*", requestStage: "Request" }, { urlPattern: "*/api/tools/set_slide_elements*", requestStage: "Request" }] });
  const errors = [], dialogs = [], dlg = { accept: true };   // 확인창: 받은 문장을 모으고 dlg.accept로 확인/취소
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") { dialogs.push({ text: m.params.message, at: Date.now() }); c.send("Page.handleJavaScriptDialog", { accept: dlg.accept }); }
    if (m.method === "Fetch.requestPaused") {
      const { requestId, request } = m.params;
      if (request.url.includes("/cdn-cgi/access/logout")) {
        net.logout.push({ url: request.url, at: Date.now() });
        c.send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: [{ name: "content-type", value: "text/html; charset=utf-8" }], body: Buffer.from("<!doctype html><title>logged out (stub)</title><p>stub").toString("base64") });
      } else {
        const w = { at: Date.now(), sent: null };
        net.writes.push(w);
        setTimeout(() => { w.sent = Date.now(); c.send("Fetch.continueRequest", { requestId }); }, net.hold);
      }
    }
  });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  const tapAt = async (x, y) => {
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const clickAt = async (x, y, clickCount = 1) => {
    for (let n = 1; n <= clickCount; n++) {
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: n });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: n });
    }
  };
  const center = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const press = async (sel, nth = 0) => { const p = await center(sel, nth); if (!p) throw new Error(`없음: ${sel}`); if (d.touch) await tapAt(p.x, p.y); else await clickAt(p.x, p.y); await sleep(350); };
  const insertText = (text) => c.send("Input.insertText", { text });
  return { ev, shot, press, tapAt, clickAt, center, insertText, errors, dialogs, dlg, net, ctxId,
    close: async () => { c.close(); if (ownCtx) await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId }); else await browser.send("Target.closeTarget", { targetId }); } };
}
const waitFor = async (fn, ms = 10000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(150); } return false; };
const pickService = (P, S) => P.ev(`(async () => { const sel = document.getElementById('service-select'); sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 1500)); return sel.value; })()`);
const presenterShows = (Pr) => Pr.ev(`(document.getElementById('deck')?.innerText || '').trim()`);

let other;
try {
  const who = await api("whoami");
  const TEAM = who.access_team || null;
  console.log(`whoami: ${who.id} · ${who.role} · access_team=${TEAM || "(없음 — 이 앱 로그아웃만 잇는다)"}`);
  // 기대하는 로그아웃 주소(client/shared/account.js와 같은 규칙)
  const expectLogout = (origin) => {
    const back = `${origin}/editor/`;
    const next = TEAM ? `${TEAM}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(back)}` : back;
    return `${origin}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(next)}`;
  };

  const S = (await api("create_service", { title: "합성 계정 시험 예배", date: "2030-12-20", worship_part: "1부" })).service_id;
  for (let i = 0; i < 12; i++) await api("add_slide", { service_id: S, elements: [{ type: "text", text: `장 ${i + 1}`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 6, align: "center" }] });
  const ids = (await api("get_service_outline", { service_id: S })).slides.map((s) => s.id);
  // 다른 기기(방송실 PC 역할)의 발표 화면 — 자기 브라우저 문맥(쿠키 따로)
  await api("present_start", { service_id: S, page_index: 0 });
  other = await openPage({ w: 1280, h: 720, dpr: 1 }, `${BASE}/presenter/`);
  await sleep(2500);
  check("다른 기기 발표 화면이 1장을 띄웠다", /장 1\b/.test(await presenterShows(other)), await presenterShows(other));
  check("발표 화면에는 계정 메뉴·로그아웃이 없다", await other.ev(`!document.getElementById('account-menu') && !document.getElementById('logout-btn') && !document.body.innerText.includes('로그아웃')`));

  for (const d of DEVICES) {
    console.log(`\n— ${d.name}`);
    const P = await openPage(d, `${BASE}/editor/`);
    await sleep(3000);
    await pickService(P, S);
    const geo = await P.ev(`(() => {
      const m = document.getElementById('account-menu'), b = document.getElementById('account-btn'), r = b.getBoundingClientRect();
      const pr = document.getElementById('open-presenter').getBoundingClientRect(), tb = document.querySelector('.topbar');
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { shown: !m.hidden && r.width > 0, text: b.textContent, w: Math.round(r.width), h: Math.round(r.height), l: r.left, r: r.right, vw: innerWidth,
        onTop: !!hit && (hit === b || b.contains(hit)), sameRowAsPresent: Math.abs((r.top + r.bottom) / 2 - (pr.top + pr.bottom) / 2) < 6, rightOfPresent: r.left >= pr.right - 1,
        docW: document.documentElement.scrollWidth, tbScroll: tb.scrollWidth, tbW: tb.clientWidth, label: b.getAttribute('aria-label') };
    })()`);
    check("상단바에 계정 동그라미(이메일 첫 글자)가 화면 안에 보인다", geo.shown && geo.text === "A" && geo.onTop && geo.l >= 0 && geo.r <= geo.vw + 0.5, JSON.stringify(geo));
    check("상단바·페이지가 옆으로 넘치지 않는다", geo.docW <= geo.vw && geo.tbScroll <= geo.tbW, JSON.stringify({ docW: geo.docW, tb: [geo.tbScroll, geo.tbW] }));
    if (d.touch) check("손가락 기기: 44×44px", geo.w >= 44 && geo.h >= 44, `${geo.w}×${geo.h}`);
    else check("데스크톱: 32px 동그라미 · ▶ 발표 오른쪽", geo.w === 32 && geo.h === 32 && geo.rightOfPresent, `${geo.w}×${geo.h}`);
    if (d.phone) check("휴대폰: 1줄 ▶ 발표 옆", geo.sameRowAsPresent && geo.rightOfPresent);
    check("읽는 이름(aria-label)에 이메일·역할", geo.label === "계정: admin@example.org (관리자)", geo.label);

    await P.press("#account-btn");
    const pan = await P.ev(`(() => {
      const p = document.getElementById('menu-account'), pb = p.getBoundingClientRect(), lb = document.getElementById('logout-btn'), r = lb.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { open: !p.hidden, email: document.getElementById('account-email').textContent, role: document.getElementById('account-role').textContent,
        logoutOnTop: !!hit && (hit === lb || lb.contains(hit)), logoutH: Math.round(r.height), box: [pb.left, pb.top, pb.right, pb.bottom].map(Math.round), vw: innerWidth, vh: innerHeight,
        aria: document.getElementById('account-btn').getAttribute('aria-expanded'), pos: getComputedStyle(p).position };
    })()`);
    check("누르면 이메일·역할·로그아웃이 화면 안 맨 위에 보인다", pan.open && pan.email === "admin@example.org" && pan.role === "관리자" && pan.logoutOnTop &&
      pan.box[0] >= 0 && pan.box[2] <= pan.vw + 0.5 && pan.box[3] <= pan.vh && pan.aria === "true", JSON.stringify(pan));
    if (d.touch) check("손가락 기기: 로그아웃 단추 44px", pan.logoutH >= 44, `${pan.logoutH}px`);
    if (d.phone) check("휴대폰: 메뉴는 상단바 아래 고정 시트(다른 메뉴와 같다)", pan.pos === "fixed" && pan.box[0] === 8 && pan.box[2] === pan.vw - 8, JSON.stringify(pan.box));
    await P.shot(join(SHOTS, `${d.tag}-account.png`));
    // 바깥(순서 칸 머리 / 휴대폰은 캔버스 아래 버튼줄 가운데 위치 글자)을 누르면 닫힌다
    const out = await P.center(d.phone ? ".brand, #slide-pos" : ".col.order .col-head > span");
    if (out) { if (d.touch) await P.tapAt(out.x, out.y); else await P.clickAt(out.x, out.y); await sleep(300); }
    check("바깥을 누르면 닫힌다 · aria-expanded=false", await P.ev(`document.getElementById('menu-account').hidden && document.getElementById('account-btn').getAttribute('aria-expanded') === 'false'`));

    // 로그아웃: 확인창(다른 기기 발표 화면은 이어진다는 안내) → Access 주소
    P.dialogs.length = 0; P.net.logout.length = 0; P.dlg.accept = false;
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.dialogs.length > 0, 3000);
    const q = P.dialogs[0]?.text || "";
    check("로그아웃 → 확인창(취소하면 그대로)", q.startsWith("로그아웃할까요?") && !q.includes("⚠️") && q.includes("다른 기기에서 켜 둔 발표 화면은 그대로 이어집니다"), JSON.stringify(q));
    await sleep(400);
    check("취소하면 로그아웃 주소로 가지 않는다", P.net.logout.length === 0 && await P.ev(`location.pathname === '/editor/'`));
    P.dialogs.length = 0; P.dlg.accept = true;
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.net.logout.length > 0, 5000);
    check("확인하면 Access 로그아웃 주소로 간다(이 앱 → 팀 도메인 → /editor/)", P.net.logout[0]?.url === expectLogout(BASE), P.net.logout[0]?.url || "(안 감)");
    check("페이지 오류 없음", P.errors.length === 0, P.errors.slice(0, 2).join(" | "));
    await P.close();
  }

  // ── 고치던 것을 저장하고 나간다(데스크톱) ────────────────────────────────────────────────────
  console.log("\n— 저장 기다리기(데스크톱)");
  const D = DEVICES.at(-1);
  {
    const P = await openPage(D, `${BASE}/editor/`);
    await sleep(3000);
    await pickService(P, S);
    // 2번째 장의 글자를 캔버스에서 바로 고치고(인라인 편집), 포커스를 둔 채 로그아웃 — 저장 요청은 1.5초 늦춘다
    await P.press(".slide-row", 1); await sleep(500);
    const el = await P.center("#preview .layer-elements .el");
    await P.clickAt(el.x, el.y, 2); await sleep(400);
    const editing = await P.ev(`!!document.querySelector('#preview [contenteditable="true"]')`);
    check("캔버스 글자 편집을 시작했다", editing);
    await P.ev(`(() => { const n = document.querySelector('#preview [contenteditable="true"]'); const r = document.createRange(); r.selectNodeContents(n); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
    await P.insertText("고친 둘째 장");
    P.net.hold = 1500; P.net.writes.length = 0; P.net.logout.length = 0; P.dialogs.length = 0; P.dlg.accept = true;
    const t0 = Date.now();
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.net.logout.length > 0, 8000);
    const w = P.net.writes[0];
    check("로그아웃 전에 고치던 글자를 저장했다(요청 1건)", P.net.writes.length === 1, `writes=${P.net.writes.length}`);
    check("늦어진 저장이 끝난 뒤에 확인창 → 로그아웃", w?.sent && P.dialogs[0]?.at >= w.sent && P.net.logout[0]?.at >= P.dialogs[0]?.at, JSON.stringify({ hold: w ? w.sent - w.at : null, dialogAfterWrite: P.dialogs[0] ? P.dialogs[0].at - (w?.sent ?? 0) : null, total: Date.now() - t0 }));
    check("확인창에 저장 경고가 없다(다 저장됨)", P.dialogs[0] && !P.dialogs[0].text.includes("저장되지 않은"), P.dialogs[0]?.text);
    const saved = (await api("get_slides", { service_id: S, slide_ids: [ids[1]] })).slides[0].elements[0];
    check("서버에 고친 글자가 남았다", /고친 둘째 장/.test(saved.text || saved.html || ""), JSON.stringify(saved.text));
    await P.close();
  }
  {
    // 저장이 8초 안에 안 끝나면(와이파이 끊김 등) 몇 건이 사라지는지 알리고 묻는다 — 취소하면 남는다
    const P = await openPage(D, `${BASE}/editor/`);
    await sleep(3000);
    await pickService(P, S);
    await P.press(".slide-row", 2); await sleep(500);
    const el = await P.center("#preview .layer-elements .el");
    await P.clickAt(el.x, el.y, 2); await sleep(400);
    await P.ev(`(() => { const n = document.querySelector('#preview [contenteditable="true"]'); const r = document.createRange(); r.selectNodeContents(n); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
    await P.insertText("느린 셋째 장");
    P.net.hold = 12000; P.net.writes.length = 0; P.net.logout.length = 0; P.dialogs.length = 0; P.dlg.accept = false;
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.dialogs.length > 0, 11000);
    const q = P.dialogs[0]?.text || "";
    check("8초 안에 저장이 안 끝나면 '저장되지 않은 변경 1건' 경고", q.startsWith("그래도 로그아웃할까요?") && q.includes("저장되지 않은 변경이 1건"), JSON.stringify(q));
    await sleep(300);
    check("취소하면 편집기에 그대로 남는다", P.net.logout.length === 0 && await P.ev(`location.pathname === '/editor/'`));
    await waitFor(async () => P.net.writes[0]?.sent, 6000); await sleep(800);
    const saved = (await api("get_slides", { service_id: S, slide_ids: [ids[2]] })).slides[0].elements[0];
    check("늦은 저장도 결국 서버에 닿는다", /느린 셋째 장/.test(saved.text || saved.html || ""), JSON.stringify(saved.text));
    await P.close();
  }

  // ── 같은 브라우저의 발표 화면 ─────────────────────────────────────────────────────────────
  console.log("\n— 같은 브라우저에 발표 화면(▶ 발표로 연 창)");
  {
    const P = await openPage(D, `${BASE}/editor/`);
    await sleep(3000);
    await pickService(P, S);
    const here = await openPage({ w: 1280, h: 720, dpr: 1 }, `${BASE}/presenter/`, { ctxId: P.ctxId });
    await sleep(2000);
    P.dialogs.length = 0; P.net.logout.length = 0; P.dlg.accept = false;
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.dialogs.length > 0, 3000);
    const q = P.dialogs[0]?.text || "";
    check("같은 브라우저에 발표 화면이 있으면 경고(예배가 끝난 뒤에)", q.startsWith("그래도 로그아웃할까요?") && q.includes("이 브라우저에 발표 화면이 열려 있습니다") && !q.includes("다른 기기에서 켜 둔"), JSON.stringify(q));
    await here.close();
    P.dialogs.length = 0;
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.dialogs.length > 0, 3000);
    check("그 창을 닫으면 경고가 사라진다", P.dialogs[0] && !P.dialogs[0].text.includes("⚠️"), P.dialogs[0]?.text);
    // 확인 → 로그아웃. 다른 기기의 발표 화면은 그대로 서버를 따라간다(Lyra 쪽에는 지울 세션이 없다)
    P.dialogs.length = 0; P.dlg.accept = true;
    const before = await api("get_presentation_state");
    await P.press("#account-btn"); await P.press("#logout-btn");
    await waitFor(async () => P.net.logout.length > 0, 5000);
    const after = await api("get_presentation_state");
    check("로그아웃해도 발표 세션은 그대로(예배·위치·세션)", after.service_id === before.service_id && after.index === before.index && after.session_id === before.session_id, JSON.stringify({ before: [before.index, before.session_id], after: [after.index, after.session_id] }));
    await api("present_goto", { service_id: S, page_index: 5 });
    await sleep(1500);
    check("로그아웃 뒤에도 다른 기기 발표 화면이 넘김을 따라간다(6장)", /장 6\b/.test(await presenterShows(other)), await presenterShows(other));
    await P.close();
  }

  // ── 편집자로 로그인 · 공개 보기 링크 ─────────────────────────────────────────────────────────
  {
    const P = await openPage(D, `${BASE}/editor/`, { user: "editor@example.org" });
    await sleep(3000);
    const r = await P.ev(`({ badge: document.getElementById('account-btn').textContent, role: document.getElementById('account-role').textContent, email: document.getElementById('account-email').textContent })`);
    check("편집자로 들어오면 E · 편집자", r.badge === "E" && r.role === "편집자" && r.email === "editor@example.org", JSON.stringify(r));
    await P.close();
    const link = await api("create_view_link", { service_id: S });
    const V = await openPage({ w: 390, h: 844, dpr: 3, touch: true }, link.url?.startsWith("http") ? link.url : `${BASE}${link.url || link.path}`);
    await sleep(2500);
    const vr = await V.ev(`({ path: location.pathname.replace(/[^/]{20,}/, '<토큰>'), slides: document.querySelectorAll('.slide-layers, .slide, [data-index]').length, menu: !!document.getElementById('account-menu'), logout: document.body.innerText.includes('로그아웃'), head: document.body.innerText.slice(0, 60) })`);
    check("공개 보기 링크 화면에는 계정 메뉴·로그아웃이 없다", /^\/v\//.test(vr.path) && vr.head.includes("합성 계정 시험 예배") && !vr.menu && !vr.logout, JSON.stringify(vr));
    await V.close();
    if (link.link_id || link.id) await api("revoke_view_link", { link_id: link.link_id || link.id });
  }
  await api("delete_service", { service_id: S });
} catch (e) {
  check("예외 없이 끝남", false, e.stack || e.message);
} finally {
  try { await other?.close(); } catch {}
  browser.close();
  chrome.kill();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과 · 화면 사진: ${SHOTS}`);
process.exit(pass === results.length ? 0 : 1);
