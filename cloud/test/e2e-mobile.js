#!/usr/bin/env bun
// 휴대폰·아이패드에서 편집기를 손가락으로 쓰는 길을 헤드리스 크롬(터치 흉내)으로 확인한다. 합성 데이터만.
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write   (+ migrate.js members — e2e-write.js 머리말 참고)
//   bun run cloud/test/e2e-mobile.js [http://127.0.0.1:8787] [크롬 경로]
//
// 2026-12-05 "휴대폰에서 예배 탭이 안 눌린다": ⚙예배를 누르면 메뉴는 열렸는데(hidden=false) 상단바가 가로 스크롤 상자
// (overflow-x:auto)라 안쪽의 position:absolute 메뉴를 자기 높이로 잘라 화면에 아무것도 안 보였다. 이 시험은
//   · 상단바·페이지가 옆으로 넘치지 않고 상단바 단추가 모두 화면 안에 있다
//   · ⚙예배·＋추가를 탭하면 메뉴가 실제로 보이고(그 자리의 맨 위 요소가 메뉴 항목) 항목을 탭하면 창이 열린다
//   · 순서에서 두 번 탭 → 발표 · ▶ 다음 → 📺 발표로 보내기(휴대폰 리모컨처럼) · 상단바 "발표중" 표시가 보인다
//   · 속성 패널이 화면 안에 열린다 · 손가락 기기의 단추가 40px 이상
//   · 데스크톱(1440, 마우스)은 예전 배치 그대로(3열 · 메뉴는 단추 아래 absolute)
// 를 휴대폰(390·360) · 아이패드(세로 820 · 가로 1180) · 데스크톱에서 본다. 사파리(WebKit)는 이 시험에 없다 — PR에 Playwright WebKit 결과를 붙인다.
// 배포판에는 절대 돌리지 않는다 — 주소가 localhost가 아니면 바로 멈춘다.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = (process.argv.find((a) => a.startsWith("http")) || "http://127.0.0.1:8787").replace(/\/+$/, "");
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("http")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("로컬 주소에만 돌립니다"); process.exit(2); }
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-mobile-"));
const PORT = 9337;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const H = { "content-type": "application/json", "x-lyra-dev-user": "admin@example.org" };
const api = async (tool, args = {}) => (await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: H, body: JSON.stringify(args) })).json();

const DEVICES = [
  { name: "휴대폰 390×844", w: 390, h: 844, dpr: 3, touch: true, phone: true },
  { name: "휴대폰 360×800", w: 360, h: 800, dpr: 3, touch: true, phone: true },
  { name: "아이패드 세로 820×1180", w: 820, h: 1180, dpr: 2, touch: true },
  { name: "아이패드 가로 1180×820", w: 1180, h: 820, dpr: 2, touch: true },
  { name: "데스크톱 1440×900", w: 1440, h: 900, dpr: 1, touch: false },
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
// 기기마다 새 브라우저 문맥(저장소를 나누지 않는다) + 화면 크기·터치 흉내
async function openPage(d, url) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${PORT}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Runtime.enable"); await c.send("Page.enable");
  const errors = [];
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") c.send("Page.handleJavaScriptDialog", { accept: true });
  });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  // 손가락 탭(touchStart → touchEnd) — 마우스 클릭이 아니다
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
  // 요소 가운데(필요하면 그 요소가 보이게 스크롤한 뒤)
  const center = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const press = async (sel, nth = 0) => { const p = await center(sel, nth); if (!p) throw new Error(`없음: ${sel}`); if (d.touch) await tapAt(p.x, p.y); else await clickAt(p.x, p.y); await sleep(350); };
  return { ev, shot, press, tapAt, clickAt, center, errors, close: async () => { c.close(); await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId }); } };
}

let presenter;
try {
  const S = (await api("create_service", { title: "합성 모바일 예배", date: "2030-12-06", worship_part: "1부" })).service_id;
  const titles = ["예배로 부름", "찬송 1장 만복의 근원 하나님 온 백성 찬송 드리고", "교독문 1편", "대표기도", "성경 봉독 요한복음 3장 16절", "말씀", "헌금", "광고: 다음 주일 성탄 축하 예배 안내", "축도"];
  // 장 수는 실제 주일 예배와 비슷하게(40장 남짓) — 9장일 때는 "4 / 9"가 들어가 360px에서 "4 / 42"가 잘리는 걸 못 봤다
  for (let i = 0; i < 42; i++) { const t = titles[i % titles.length]; await api("add_slide", { service_id: S, elements: [{ type: "text", text: t, x: 0.08, y: 0.35, w: 0.84, h: 0.3, size: 5, align: "center" }] }); }
  // 발표 화면(방송실 PC 역할) — 켜져 있어야 편집기에 "발표중"이 뜬다
  await api("present_start", { service_id: S, page_index: 0 });
  presenter = await openPage({ w: 1280, h: 720, dpr: 1 }, `${BASE}/presenter/`);
  await sleep(2000);

  for (const d of DEVICES) {
    console.log(`\n— ${d.name}`);
    await api("present_start", { service_id: S, page_index: 0 });
    const P = await openPage(d, `${BASE}/editor/`);
    await sleep(3000);
    await P.ev(`(async () => { const sel = document.getElementById('service-select'); sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 1500)); return sel.value; })()`);
    const tag = d.name.split(" ").pop();
    const env = await P.ev(`({ coarse: matchMedia('(pointer: coarse)').matches, touch: document.body.classList.contains('touch') })`);
    if (d.touch) check("터치 흉내(pointer: coarse · body.touch)", env.coarse && env.touch, JSON.stringify(env));

    const base = await P.ev(`(() => { const tb = document.querySelector('.topbar');
      const items = [...tb.querySelectorAll('button, a, select')].filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none').map((e) => { const b = e.getBoundingClientRect(); return { id: e.id || e.className, l: b.left, r: b.right }; });
      return { docW: document.documentElement.scrollWidth, winW: innerWidth, tbScroll: tb.scrollWidth, tbW: tb.clientWidth, off: items.filter((i) => i.l < 0 || i.r > innerWidth + 0.5).map((i) => i.id) }; })()`);
    check("페이지·상단바가 옆으로 넘치지 않고 상단바 단추가 모두 화면 안", base.docW <= base.winW && base.tbScroll <= base.tbW && base.off.length === 0, JSON.stringify(base));

    for (const [btn, panel, item, modal, close] of [
      ["#menu-service-btn", "#menu-service", "#sound-btn", "#sound-modal", "#sound-close"],
      ["#menu-add-btn", "#menu-add", "#bibleref-btn", "#bibleref-modal", "#bibleref-close"]]) {
      await P.press(btn);
      const st = await P.ev(`(() => { const p = document.querySelector(${JSON.stringify(panel)}); const it = document.querySelector(${JSON.stringify(item)});
        const b = it.getBoundingClientRect(), pb = p.getBoundingClientRect(); const t = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return { open: !p.hidden, itemOnTop: !!t?.closest(${JSON.stringify(item)}), panel: [pb.left, pb.top, pb.right, pb.bottom].map(Math.round), vw: innerWidth, vh: innerHeight, pos: getComputedStyle(p).position }; })()`);
      check(`${btn} 탭 → 메뉴가 화면에 보이고 항목이 맨 위`, st.open && st.itemOnTop && st.panel[0] >= 0 && st.panel[2] <= st.vw && st.panel[3] <= st.vh, JSON.stringify(st));
      if (!d.touch) check(`${btn} 데스크톱 메뉴 위치는 예전 그대로(absolute)`, st.pos === "absolute", st.pos);
      await P.shot(join(SP, `${tag}-${btn.slice(1)}.png`));
      await P.press(item);
      const opened = await P.ev(`!document.querySelector(${JSON.stringify(modal)}).hidden`);
      check(`메뉴 항목 ${item} 탭 → 창이 열린다`, opened);
      if (opened) await P.press(close);
    }

    if (d.phone) await P.press('#mobile-tabs button[data-pane="list"]');
    // 두 번 탭(400ms 안) — 첫 탭에 목록이 다시 그려지므로 두 번째 탭은 새 요소에 떨어진다(v4.18)
    const r = await P.center(".slide-row", 2);
    if (d.touch) { await P.tapAt(r.x - 20, r.y); await sleep(120); await P.tapAt(r.x - 20, r.y); }
    else await P.clickAt(r.x - 20, r.y, 2);
    await sleep(900);
    let ps = await api("get_presentation_state");
    check("순서에서 3번째 장 두 번 탭 → 발표 3장", ps.service_id === S && ps.index === 2, `index=${ps.index}`);
    const badge = await P.ev(`(() => { const b = document.getElementById('presenting-now'); const r = b.getBoundingClientRect(); return { hidden: b.hidden, text: b.textContent, inView: r.width > 0 && r.left >= 0 && r.right <= innerWidth + 0.5 }; })()`);
    check("상단바 '발표중' 표시가 화면 안에 보인다", !badge.hidden && badge.inView && /3\/42/.test(badge.text), JSON.stringify(badge));
    await P.shot(join(SP, `${tag}-list.png`));

    if (d.phone) await P.press('#mobile-tabs button[data-pane="canvas"]');
    await P.press("#next-slide");
    await P.press("#present-here");
    await sleep(700);
    ps = await api("get_presentation_state");
    check("▶ 다음 → 📺 발표로 보내기 → 발표 4장", ps.index === 3, `index=${ps.index}`);
    const bar = await P.ev(`(() => { const b = document.getElementById('canvas-bar').getBoundingClientRect(), p = document.getElementById('slide-pos'); return { bottom: Math.round(b.bottom), vh: innerHeight, posH: Math.round(p.getBoundingClientRect().height), clipped: p.scrollWidth > p.clientWidth, text: p.textContent }; })()`);
    check("아래 버튼줄이 화면 안 · 위치 글자(예: 4 / 42)가 한 줄로 다 보인다", bar.bottom <= bar.vh && bar.posH <= 24 && !bar.clipped, JSON.stringify(bar));
    await P.shot(join(SP, `${tag}-canvas.png`));

    if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]');
    else if (d.touch) await P.press("#props-toggle");
    const pr = await P.ev(`(() => { const p = document.querySelector('.col.panel').getBoundingClientRect(); return { l: Math.round(p.left), r: Math.round(p.right), vw: innerWidth }; })()`);
    check("속성 패널이 화면 안에 열린다", pr.l >= 0 && pr.r <= pr.vw + 1 && pr.r - pr.l > 200, JSON.stringify(pr));
    await P.shot(join(SP, `${tag}-props.png`));
    if (d.phone) await P.press('#mobile-tabs button[data-pane="canvas"]');
    else if (d.touch) await P.press("#props-toggle");

    if (d.touch) {
      const small = await P.ev(`[...document.querySelectorAll('.topbar button, .topbar a, .topbar select, .canvas-tools button, .canvas-bar button, .slide-row button, #mobile-tabs button')]
        .filter((e) => e.getClientRects().length && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden')
        .map((e) => { const b = e.getBoundingClientRect(); return { k: e.id || e.className || e.textContent, w: Math.round(b.width), h: Math.round(b.height) }; })
        .filter((b) => b.w > 0 && (b.w < 40 || b.h < 40))`);
      check("손가락 단추가 40px 이상(상단바·요소 도구·버튼줄·순서 ▲▼◉✕·아래 탭)", small.length === 0, small.slice(0, 8).map((s) => `${s.k}:${s.w}×${s.h}`).join(" "));
    } else {
      const lay = await P.ev(`({ cols: getComputedStyle(document.getElementById('edit-view')).gridTemplateColumns, tbH: Math.round(document.querySelector('.topbar').getBoundingClientRect().height), btnH: Math.round(document.getElementById('menu-service-btn').getBoundingClientRect().height) })`);
      check("데스크톱 배치 그대로(3열 280·1fr·320 · 상단바 단추 31px)", /^280px .* 320px$/.test(lay.cols) && lay.btnH < 34 && lay.tbH < 52, JSON.stringify(lay));
    }
    check("페이지 오류 없음", P.errors.length === 0, P.errors.slice(0, 3).join(" | "));
    await P.close();
  }
  await api("delete_service", { service_id: S });
} catch (e) {
  console.error(e);
  results.push(false);
} finally { chrome.kill(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} 통과 · 화면: ${SP}`);
process.exit(results.every(Boolean) ? 0 : 1);
