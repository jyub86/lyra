#!/usr/bin/env bun
// 앱 안 확인창(client/shared/dialog.js)을 실제 편집기 · 발표 화면으로 확인한다(헤드리스 크롬, 합성 데이터만).
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write   (멤버: cloud/migrate/migrate.js members … --file cloud/test/dev-members.json)
//   bun run cloud/test/e2e-dialogs.js [http://127.0.0.1:8787] [크롬 경로] [--shots=<폴더>]
//
// 2026-12-06 오너 보고 "웹 기본 확인이라 중간에 프레젠테이션이 꺼진다". 보는 것:
//   · 원인 재현(대조군): ▶ 발표로 연 발표 창을 F로 전체 화면 → 편집기에서 브라우저 기본 confirm() → 발표 창이 전체 화면에서 빠진다
//   · 앱 안 확인창이 떠 있는 동안 발표 창은 전체 화면 그대로 · 휴대폰 리모컨(present_goto)·발표 창 키(→)로 계속 넘어가고 타이머도 돈다
//   · 장 하나 ✕ → 빨간 [지우기] · 첫 포커스 [취소] · Esc = 취소 · [지우기] = 지움 / 여러 장(Delete 키) → Enter는 취소(위험 동작) · [N장 지우기]
//   · 예배 지우기 · 새 예배(입력칸 셋 · 비우면 막음) · 멤버 빼기 · 기본 대화상자는 한 번도 안 뜬다
//   · 휴대폰 390 · 아이패드 820 · 데스크톱 1440 화면 사진 + 단추 44px(손가락) · 상자가 화면 안
// 배포판에는 절대 돌리지 않는다 — 주소가 localhost가 아니면 바로 멈춘다.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { wireDialogs } from "./_dialog-hook.js";

const BASE = (process.argv.find((a) => a.startsWith("http")) || "http://127.0.0.1:8787").replace(/\/+$/, "");
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("http") && !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("로컬 주소에만 돌립니다"); process.exit(2); }
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-dialogs-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || SP;
mkdirSync(SHOTS, { recursive: true });
const PORT = Number(process.env.E2E_CDP_PORT || 9341);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const H = { "content-type": "application/json", "x-lyra-dev-user": "admin@example.org" };
const api = async (tool, args = {}) => (await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: H, body: JSON.stringify(args) })).json();
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(100); } return false; };

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${SP}/profile`, "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break; } catch { await sleep(250); } }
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
const browser = connect(ver.webSocketDebuggerUrl);
await browser.ready;
const created = [];
browser.on((m) => { if (m.method === "Target.targetCreated" && m.params.targetInfo.type === "page") created.push(m.params.targetInfo); });
await browser.send("Target.setDiscoverTargets", { discover: true });

// 페이지 하나 다루기(이미 있는 대상이면 targetId로)
async function attach(targetId, d, { url } = {}) {
  const c = connect(`ws://127.0.0.1:${PORT}/devtools/page/${targetId}`);
  await c.ready;
  if (d) {
    await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
    if (d.touch) {
      await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
    }
  }
  await c.send("Runtime.enable"); await c.send("Page.enable");
  const errors = [], dialogs = [], dlg = { accept: false, manual: true }, native = [];
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") native.push({ text: m.params.message, at: Date.now() });   // 대조군에서만 뜬다
  });
  await wireDialogs(c, dialogs, dlg);   // 앱 안 창을 모은다(대답은 시험이 직접 누른다 — manual)
  if (url) await c.send("Page.navigate", { url });
  const ev = async (expr, ms = 0) => {
    const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, ms);
    if (r.timeout) return "⏳";
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error");
    return r.result?.result?.value;
  };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  const tapAt = async (x, y) => { await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); };
  const clickAt = async (x, y, modifiers = 0) => {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1, modifiers });
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1, modifiers });
  };
  const center = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const press = async (sel, nth = 0, modifiers = 0) => { const p = await center(sel, nth); if (!p) throw new Error(`없음: ${sel}`); if (d?.touch) await tapAt(p.x, p.y); else await clickAt(p.x, p.y, modifiers); await sleep(300); };
  const KEYS = { Enter: [13, "\r"], Escape: [27], Delete: [46], ArrowRight: [39], f: [70, "f"], Tab: [9] };
  const key = async (k) => {
    const [vk, text] = KEYS[k];
    const b = { key: k, code: k === "f" ? "KeyF" : k, windowsVirtualKeyCode: vk };
    await c.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...b, ...(text ? { text } : {}) }, 3000);
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", ...b }, 3000);
    await sleep(120);
  };
  return { c, ev, shot, tapAt, clickAt, center, press, key, errors, dialogs, dlg, native, close: () => c.close() };
}
const openDialog = (P) => P.ev(`(() => { const d = document.querySelector('dialog.lyra-dialog[open]'); if (!d) return null; const a = document.activeElement;
  const b = d.querySelector('.ld-box').getBoundingClientRect(); const btns = [...d.querySelectorAll('.ld-btn')].map((x) => Math.round(x.getBoundingClientRect().height));
  return { title: d.querySelector('.ld-title')?.textContent || '', message: d.querySelector('.ld-msg')?.textContent || '', kind: d.dataset.kind, role: d.getAttribute('role'),
    danger: d.classList.contains('danger'), focus: d.contains(a) ? (a.dataset.act || (a.classList.contains('ld-input') ? 'input' : a.tagName)) : 'outside',
    ok: d.querySelector('[data-act="ok"]')?.textContent || '', okDanger: !!d.querySelector('[data-act="ok"].ld-danger'),
    box: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)], vw: innerWidth, vh: innerHeight, btns, inputs: d.querySelectorAll('.ld-input').length }; })()`);
const rows = (P) => P.ev(`document.querySelectorAll('#slide-list .slide-row').length`);
const pickService = (P, S) => P.ev(`(async () => { const sel = document.getElementById('service-select'); for (let i = 0; i < 60 && !sel.querySelector('option[value="${S}"]'); i++) await new Promise(r => setTimeout(r, 100));
  sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change')); for (let i = 0; i < 60 && !document.querySelector('#slide-list .slide-row'); i++) await new Promise(r => setTimeout(r, 100)); await new Promise(r => setTimeout(r, 400)); return sel.value; })()`);
const presenterShows = (Pr) => Pr.ev(`(document.getElementById('deck')?.innerText || '').trim()`, 2000);

let pres, ed;
try {
  const who = await api("whoami");
  check("시험 서버(로컬 · 관리자)", who.role === "admin", `${who.id} · ${who.role}`);
  const mkService = async (title, n) => {
    const S = (await api("create_service", { title, date: "2030-12-22", worship_part: "1부" })).service_id;
    for (let i = 0; i < n; i++) await api("add_slide", { service_id: S, elements: [{ type: "text", text: `장 ${i + 1}`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 6, align: "center" }] });
    return S;
  };
  const S = await mkService("합성 확인창 시험 예배", 12);
  const S2 = await mkService("합성 지울 예배", 2);
  await api("add_member", { email: "remove-me@example.org", role: "reviewer" }).catch(() => null);

  // ───── 데스크톱 편집기 + ▶ 발표로 연 발표 창(같은 브라우저 = 방송실 PC) ─────
  console.log("\n— 데스크톱 편집기 + ▶ 발표로 연 발표 창");
  const D = { w: 1440, h: 900, dpr: 1 };
  const edId = (await browser.send("Target.createTarget", { url: "about:blank", newWindow: true })).result.targetId;
  ed = await attach(edId, D, { url: `${BASE}/editor/` });
  await sleep(2500);
  await pickService(ed, S);
  check("편집기에 12장", await rows(ed) === 12);
  const n0 = created.length;
  await ed.press("#open-presenter");   // v4.39: 먼저 발표 세션 고르기(앱 안 창) → 지금 세션의 [▶ 발표 창 열기](진짜 링크)
  await waitFor(async () => !!(await ed.ev(`!!document.querySelector('dialog.lyra-dialog[open] .ps-row.current .ps-open')`)), 4000);
  await ed.press("dialog.lyra-dialog[open] .ps-row.current .ps-open");
  await waitFor(async () => created.length > n0, 5000);
  const prInfo = created[created.length - 1];
  check("▶ 발표 → 새 창(편집기가 '원래 연 창'으로 남는다 — rel=noopener여도)", prInfo && prInfo.openerId === edId, `openerId=${prInfo?.openerId === edId ? "편집기" : prInfo?.openerId}`);
  pres = await attach(prInfo.targetId);
  await waitFor(async () => /장 1\b/.test(await presenterShows(pres)), 8000);
  await pres.ev(`(() => { window.__ticks = 0; setInterval(() => window.__ticks++, 50); window.__fs = []; document.addEventListener('fullscreenchange', () => window.__fs.push(!!document.fullscreenElement)); return true })()`);
  const enterFs = async () => { await browser.send("Target.activateTarget", { targetId: prInfo.targetId }); await pres.key("f"); await sleep(500); return pres.ev(`!!document.fullscreenElement`); };
  check("발표 창: F → 전체 화면", await enterFs() === true);
  // 크로마키 출력(2026-12-08): 전체 화면이면 안내 줄·안내문·소리 켜기 단추가 출력 위에 그려지지 않는다(마우스를 움직여도).
  {
    await pres.c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 200, y: 200 });
    await pres.c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 240, y: 220 });
    await sleep(200);
    const ov = await pres.ev(`(() => { const b = document.createElement("button"); b.className = "sound-unlock"; document.body.appendChild(b);
      const r = { full: document.documentElement.classList.contains("out-full"), hint: getComputedStyle(document.getElementById("hint")).display, sound: getComputedStyle(b).display };
      b.remove(); return r; })()`);
    check("발표 창 전체 화면: 안내 줄·소리 켜기 단추를 그리지 않는다(마우스를 움직여도 — 크로마키)", ov.full && ov.hint === "none" && ov.sound === "none", JSON.stringify(ov));
  }

  // 대조군 — 예전 방식(브라우저 기본 confirm)
  ed.c.send("Runtime.evaluate", { expression: `setTimeout(() => { window.__nativeR = confirm('대조군: 브라우저 기본 확인창') }, 0); 1` });
  await waitFor(async () => ed.native.length > 0, 3000);
  await sleep(300);
  const fsNative = await pres.ev(`!!document.fullscreenElement`, 2000);
  await ed.c.send("Page.handleJavaScriptDialog", { accept: false });
  await sleep(400);
  check("대조군: 편집기에서 브라우저 기본 confirm() → 발표 창이 전체 화면에서 빠진다(원인)", ed.native.length === 1 && fsNative === false && await pres.ev(`!!document.fullscreenElement`) === false,
    `확인창 중 전체 화면=${fsNative} · 닫은 뒤=${await pres.ev(`!!document.fullscreenElement`)}`);
  check("발표 창: 다시 F → 전체 화면", await enterFs() === true);
  await pres.ev(`window.__fs = [], true`);   // 여기부터 전체 화면 변화 기록을 새로

  // 앱 안 확인창 — 장 하나 ✕. 편집기 탭은 뒤에 둔 채로 누른다: 헤드리스에서는 ▶ 발표 창이 같은 창의 새 탭이라
  // 편집기 탭을 앞으로 가져오면 탭 전환 때문에 전체 화면이 풀린다(실제 방송실에서는 발표 탭을 둘째 화면으로 끌어 놓아 둘 다 보인다).
  await ed.c.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const nat0 = ed.native.length;
  await ed.press("#slide-list .slide-row .del", 1);   // 2번 장의 ✕
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  const d1 = await openDialog(ed);
  check("✕ → 앱 안 확인창(몇 번 장 · 빨간 [지우기] · 첫 포커스 [취소] · alertdialog)", d1 && /^2번 슬라이드 “장 2”/.test(d1.title) && d1.danger && d1.okDanger && d1.ok === "지우기" && d1.focus === "cancel" && d1.role === "alertdialog",
    JSON.stringify(d1 && { title: d1.title, ok: d1.ok, focus: d1.focus }));
  check("확인창 문장: 무엇이 일어나는지 · 되돌리기", /이 장 1개를 지웁니다/.test(d1?.message) && /실행 취소/.test(d1?.message), d1?.message);
  const t0 = await pres.ev(`window.__ticks`);
  const fsDuring = await pres.ev(`!!document.fullscreenElement`, 2000);
  await api("present_goto", { page_index: 2 });   // 휴대폰 리모컨처럼
  const remote = await waitFor(async () => /장 3\b/.test(await presenterShows(pres)), 4000);
  await browser.send("Target.activateTarget", { targetId: prInfo.targetId });
  await pres.key("ArrowRight");
  const keyed = await waitFor(async () => /장 4\b/.test(await presenterShows(pres)), 3000);
  await sleep(1000);
  const t1 = await pres.ev(`window.__ticks`);
  check("앱 안 확인창이 떠 있는 동안 발표 창은 전체 화면 그대로", fsDuring === true && await pres.ev(`!!document.fullscreenElement`) === true && (await pres.ev(`window.__fs`)).every(Boolean), JSON.stringify(await pres.ev(`window.__fs`)));
  check("…그 사이 휴대폰 리모컨(서버)으로 3장 · 발표 창 → 키로 4장 · 타이머도 돈다", remote && keyed && t1 - t0 >= 15, `ticks +${t1 - t0} · ${await presenterShows(pres)}`);
  check("…편집기 확인창은 그대로 떠 있다(창은 동작한 그 창의 것)", !!(await openDialog(ed)) && !(await pres.ev(`!!document.querySelector('dialog')`)));
  await ed.shot(join(SHOTS, "desktop-delete-one.png"));
  await ed.key("Escape");
  await sleep(300);
  check("Esc = 취소 → 안 지워짐(12장)", !(await openDialog(ed)) && await rows(ed) === 12);
  await ed.press("#slide-list .slide-row .del", 1);
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  await ed.press('dialog.lyra-dialog [data-act="ok"]');
  await waitFor(async () => (await rows(ed)) === 11, 4000);
  check("[지우기] → 11장(편집기·서버) · 발표 창은 여전히 전체 화면", await rows(ed) === 11 && (await api("get_service_outline", { service_id: S })).slides.length === 11 && await pres.ev(`!!document.fullscreenElement`) === true);
  check("발표 창: 기본 대화상자 없음 · 페이지 오류 없음", pres.native.length === 0 && pres.errors.length === 0, JSON.stringify(pres.errors.slice(0, 2)));
  pres.close(); pres = null;
  await browser.send("Target.closeTarget", { targetId: prInfo.targetId });
  await browser.send("Target.activateTarget", { targetId: edId });
  await ed.c.send("Emulation.setFocusEmulationEnabled", { enabled: false });

  // 여러 장 — ⌘ 클릭 3장 → Delete 키
  await ed.press("#slide-list .slide-row", 2); await ed.press("#slide-list .slide-row", 3, 4); await ed.press("#slide-list .slide-row", 4, 4);
  await ed.ev(`document.activeElement?.blur?.(), true`);
  await ed.key("Delete");
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  const d2 = await openDialog(ed);
  check("여러 장 Delete 키 → '3개 슬라이드를 지울까요?' · [3장 지우기]", d2 && /3개 슬라이드를 지울까요/.test(d2.title) && d2.ok === "3장 지우기" && /이 장 3개를 지웁니다/.test(d2.message), JSON.stringify(d2 && { title: d2.title, ok: d2.ok }));
  await ed.key("Enter");   // 위험 동작 — 첫 포커스가 [취소]라 Enter는 지우지 않는다
  await sleep(300);
  check("위험 동작에서 Enter = 취소(그대로 11장)", !(await openDialog(ed)) && await rows(ed) === 11);
  await ed.key("Delete");
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  await ed.press('dialog.lyra-dialog [data-act="ok"]');
  await waitFor(async () => (await rows(ed)) === 8, 4000);
  check("[3장 지우기] → 8장", await rows(ed) === 8);
  await ed.press("#undo-btn");
  await waitFor(async () => (await rows(ed)) === 11, 4000);
  check("실행 취소(↶)로 되살아난다(문장대로) → 11장", await rows(ed) === 11);

  // 예배 지우기 · 새 예배(입력칸)
  await ed.press("#menu-service-btn"); await ed.press("#new-service");
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  const d3 = await openDialog(ed);
  check("새 예배 → 입력창 하나에 칸 셋(제목·날짜·예배부) · role=dialog · 첫 칸에 포커스", d3 && d3.kind === "form" && d3.inputs === 3 && d3.role === "dialog" && d3.focus === "input", JSON.stringify(d3 && { kind: d3.kind, inputs: d3.inputs, focus: d3.focus }));
  await ed.shot(join(SHOTS, "desktop-new-service.png"));
  await ed.ev(`(() => { const i = document.querySelector('dialog.lyra-dialog .ld-input'); i.value = ''; i.dispatchEvent(new Event('input')); return true })()`);
  await ed.key("Enter");
  const err = await ed.ev(`document.querySelector('dialog.lyra-dialog .ld-err')?.textContent || ''`);
  check("제목을 비우고 Enter → 막고 그 칸 아래 오류", !!(await openDialog(ed)) && err === "입력하세요.", err);
  await ed.c.send("Input.insertText", { text: "합성 새 예배" });
  const nServices = (await api("list_services")).services?.length ?? (await api("list_services")).length;
  await ed.key("Enter");
  await sleep(1200);
  const list2 = await api("list_services"); const arr2 = list2.services || list2;
  check("다시 Enter → 새 예배가 생기고 편집기가 연다", arr2.length === nServices + 1 && arr2.some((s) => s.title === "합성 새 예배") && await ed.ev(`document.getElementById('service-select').selectedOptions[0]?.textContent || ''`).then((t) => /합성 새 예배/.test(t)));
  await pickService(ed, S2);
  await ed.press("#menu-service-btn"); await ed.press("#del-service");
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  const d4 = await openDialog(ed);
  check("예배 지우기 → 빨간 [예배 지우기] · 몇 장이 함께 지워지는지 · 되살릴 수 없음", d4 && d4.danger && d4.ok === "예배 지우기" && /슬라이드 2장이 모두 함께 지워집니다/.test(d4.message) && /되살릴 수 없습니다/.test(d4.message), d4?.message);
  await ed.press('dialog.lyra-dialog [data-act="ok"]');
  await sleep(1200);
  const list3 = await api("list_services"); const arr3 = list3.services || list3;
  check("[예배 지우기] → 예배가 없어진다", !arr3.some((s) => s.id === S2));

  // 멤버 빼기
  await ed.press("#menu-service-btn"); await ed.press("#members-btn");
  await waitFor(async () => ed.ev(`[...document.querySelectorAll('#members-modal .mem-row .mem-who')].some((e) => e.textContent.startsWith('remove-me@example.org'))`), 5000);
  await ed.ev(`[...document.querySelectorAll('#members-modal .mem-row')].find((r) => r.querySelector('.mem-who').textContent.startsWith('remove-me@example.org')).querySelector('button.danger').dataset.e2e = 'rm', true`);
  await ed.press(`#members-modal button[data-e2e="rm"]`);
  await waitFor(async () => !!(await openDialog(ed)), 3000);
  const d5 = await openDialog(ed);
  check("멤버 빼기 → 앱 안 확인창(멤버 관리 창 위) · 빨간 [멤버에서 빼기]", d5 && /remove-me@example\.org을\(를\) 멤버에서 뺄까요/.test(d5.title) && d5.okDanger && d5.ok === "멤버에서 빼기", d5?.title);
  await ed.shot(join(SHOTS, "desktop-member-remove.png"));
  await ed.press('dialog.lyra-dialog [data-act="ok"]');
  await sleep(1500);
  const mem = await api("list_members");
  check("[멤버에서 빼기] → 빠진다 · 멤버 관리 창은 열린 채", !(mem.members || []).some((m) => m.email === "remove-me@example.org") && await ed.ev(`!document.getElementById('members-modal').hidden`));
  await ed.key("Escape");
  check("편집기: 기본 대화상자는 대조군 한 번뿐 · 페이지 오류 없음", ed.native.length === nat0 && ed.errors.length === 0, JSON.stringify({ native: ed.native.length, errors: ed.errors.slice(0, 2) }));

  // ───── 휴대폰 · 아이패드: 화면 사진 + 손가락 크기 ─────
  for (const d of [{ name: "휴대폰 390×844", tag: "phone390", w: 390, h: 844, dpr: 3, touch: true, phone: true }, { name: "아이패드 세로 820×1180", tag: "ipad820", w: 820, h: 1180, dpr: 2, touch: true }]) {
    console.log(`\n— ${d.name}`);
    const ctx = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
    const tid = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctx })).result.targetId;
    const P = await attach(tid, d, { url: `${BASE}/editor/` });
    await sleep(2500);
    await pickService(P, S);
    if (d.phone) await P.ev(`(() => { const t = document.querySelector('#mobile-tabs [data-pane="list"]'); t?.click(); return !!t })()`);
    await sleep(300);
    await P.press("#slide-list .slide-row .del", 0);
    await waitFor(async () => !!(await openDialog(P)), 3000);
    const dd = await openDialog(P);
    const inView = dd && dd.box[0] >= 0 && dd.box[1] >= 0 && dd.box[2] <= dd.vw && dd.box[3] <= dd.vh;
    check(`${d.name}: ✕ → 확인창이 화면 안 · 단추 44px 이상`, inView && dd.btns.every((h) => h >= 44), JSON.stringify(dd && { box: dd.box, vw: dd.vw, vh: dd.vh, btns: dd.btns }));
    await P.shot(join(SHOTS, `${d.tag}-delete-one.png`));
    await P.press('dialog.lyra-dialog [data-act="cancel"]');
    check(`${d.name}: [취소] 탭 → 닫힘 · 그대로`, !(await openDialog(P)) && await rows(P) === 11);
    await P.press("#menu-service-btn"); await P.press("#new-service");
    await waitFor(async () => !!(await openDialog(P)), 3000);
    const df = await openDialog(P);
    const fz = await P.ev(`[...document.querySelectorAll('dialog.lyra-dialog .ld-input')].map((i) => [Math.round(i.getBoundingClientRect().height), getComputedStyle(i).fontSize])`);
    check(`${d.name}: 입력창(칸 셋) 화면 안 · 입력칸 44px · 글자 16px(사파리 확대 없음)`, df && df.box[3] <= df.vh && fz.every(([h, f]) => h >= 44 && f === "16px"), JSON.stringify({ box: df?.box, fz }));
    await P.shot(join(SHOTS, `${d.tag}-new-service.png`));
    await P.press('dialog.lyra-dialog [data-act="cancel"]');
    check(`${d.name}: 기본 대화상자 없음 · 페이지 오류 없음`, P.native.length === 0 && P.errors.length === 0, JSON.stringify(P.errors.slice(0, 2)));
    P.close();
    await browser.send("Target.disposeBrowserContext", { browserContextId: ctx });
  }
  await api("delete_service", { service_id: S });
  const n = (await api("list_services")); for (const s of (n.services || n)) if (s.title === "합성 새 예배") await api("delete_service", { service_id: s.id });
} catch (e) {
  check("시험 도중 오류", false, e.stack || e.message);
} finally {
  try { pres?.close(); ed?.close(); } catch {}
  chrome.kill();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과 · 화면 사진: ${SHOTS}`);
process.exit(pass === results.length ? 0 : 1);
