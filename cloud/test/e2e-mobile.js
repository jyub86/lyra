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
// v4.33(손가락 기기 후속, 기기마다 따로 만든 합성 예배에서):
//   · 순서 ✕는 확인창 뒤에만 지운다(취소하면 그대로) · 손가락 안내문(⌘·드래그 대신 ▲▼·☑ 선택·두 번 탭)
//   · ☑ 선택(여러 장 고르기): 탭 = 고르기/빼기 · 같은 장 두 번 탭은 발표로 안 감 · 아래 단추줄(숨기기·다시 보이기·삭제(확인)·전체·완료)
//     · 완료하면 고른 장이 남아 속성(배경)이 그 장들에만 간다 · 타일 보기에서도 · 데스크톱에는 ☑ 선택 단추가 없다
//   · ⚙예배의 긴 "다른 기기 접속" 주소가 메뉴 안에서 줄바꿈된다(가로 스크롤 없음) · 색 견본 테두리(어두운 색도 보이게)
// v4.41: (?) 사용법 풍선(목록을 내려 둔 채로도 보인다 · 다시 탭/바깥/Esc로 닫힘) · 휴대폰 리스트 썸네일 45%↑ · 타일 머리 한 줄 · 휴대폰 타일 보기엔 아래 탭 없음 ·
//        접속자 표시는 사람마다 한 번(같은 사람 창 셋 → 이름표 하나, 풍선 도움말에 "창 3개")
// v4.34: 아이패드 속성 서랍이 상단바 아래에서 시작한다(열린 동안 ＋추가·⚙예배·⚙속성·▶발표가 맨 위) · ✕ 닫기 · ⚙ 속성 다시 탭 · 바깥 탭으로 닫힌다
// 를 휴대폰(390·360) · 아이패드(세로 820 · 가로 1180) · 데스크톱에서 본다. 사파리(WebKit)는 이 시험에 없다 — PR에 Playwright WebKit 결과를 붙인다.
// 배포판에는 절대 돌리지 않는다 — 주소가 localhost가 아니면 바로 멈춘다.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { wireDialogs } from "./_dialog-hook.js";

const BASE = (process.argv.find((a) => a.startsWith("http")) || "http://127.0.0.1:8787").replace(/\/+$/, "");
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("http")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("로컬 주소에만 돌립니다"); process.exit(2); }
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-mobile-"));
const PORT = Number(process.env.E2E_CDP_PORT || 9337);   // 다른 작업이 같은 CDP 포트를 쓰면 비켜 간다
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
  const errors = [], dialogs = [], dlg = { accept: true };   // 앱 안 확인창: 받은 문장을 모으고 dlg.accept로 확인/취소
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
  });
  await wireDialogs(c, dialogs, dlg, { text: true });   // 앱 안 확인창(client/shared/dialog.js)의 문장을 모으고 dlg.accept로 대답한다
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  // 손가락 탭(touchStart → touchEnd) — 마우스 클릭이 아니다
  const tapAt = async (x, y) => {
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const hover = (x, y) => c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const clickAt = async (x, y, clickCount = 1) => {
    for (let n = 1; n <= clickCount; n++) {
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: n });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: n });
    }
  };
  // 요소 가운데(필요하면 그 요소가 보이게 스크롤한 뒤)
  const center = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: "nearest", inline: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  const press = async (sel, nth = 0) => { const p = await center(sel, nth); if (!p) throw new Error(`없음: ${sel}`); if (d.touch) await tapAt(p.x, p.y); else await clickAt(p.x, p.y); await sleep(350); };
  return { ev, shot, press, tapAt, clickAt, hover, center, errors, dialogs, dlg, close: async () => { c.close(); await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId }); } };
}

// 속성 서랍 바깥 — 순서 칸 머리의 "순서" 글자(단추가 아니라 눌러도 아무 일 없다 · 장 선택도 안 바뀐다)
async function closeDrawer(P) { const q = await P.center(".col.order .col-head > span"); await P.tapAt(q.x, q.y); await sleep(400); }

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
    // 고르기·지우기 시험용 예배(기기마다 새로 — 지워도 위 시험의 42장이 그대로)
    const T = (await api("create_service", { title: "합성 고르기 시험", date: "2030-12-13", worship_part: "1부" })).service_id;
    for (let i = 0; i < 12; i++) await api("add_slide", { service_id: T, elements: [{ type: "text", text: `고르기 ${i + 1}`, x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 5, align: "center" }] });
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
      ["#menu-service-btn", "#menu-service", "#tpl-btn", "#tpl-modal", "#tpl-close"],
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

    // ── v4.41 (2026-12-07 오너 보고) ──
    // (?) 순서 목록 사용법: 목록을 내려 둔 채 눌러도 풍선이 순서 머리 바로 아래 화면 안에 뜬다(예전엔 목록 맨 위 — 스크롤 밖에 열려 "반응 없음")
    const helpState = () => P.ev(`(() => { const h = document.getElementById('list-hint'), b = h.getBoundingClientRect(); const top = b.width ? document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) : null;
      return { open: !h.hidden, l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), bt: Math.round(b.bottom), vw: innerWidth, vh: innerHeight, onTop: !!top && h.contains(top), text: h.textContent.length,
        aria: document.getElementById('list-help').getAttribute('aria-expanded'), docW: document.documentElement.scrollWidth - innerWidth }; })()`);
    await P.ev(`document.querySelector('.col.order').scrollTop = 900`);
    await P.press("#list-help");
    const h1 = await helpState();
    check("(?) 탭 → 목록을 내려 둔 채로도 안내 풍선이 화면 안·맨 위에 보인다", h1.open && h1.onTop && h1.text > 10 && h1.l >= 0 && h1.r <= h1.vw && h1.t >= 0 && h1.bt <= h1.vh && h1.docW <= 0 && h1.aria === "true", JSON.stringify(h1));
    await P.shot(join(SP, `${tag}-help.png`));
    await P.press("#list-help");
    check("(?) 다시 탭 → 닫힌다", !(await helpState()).open);
    await P.press("#list-help");
    await P.press(".col.order .col-head > span");   // 순서 머리의 "순서" 글자 = 바깥(누를 것이 없는 자리)
    check("(?) 풍선 바깥을 누르면 닫힌다", !(await helpState()).open);
    await P.press("#list-help");
    await P.ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    check("(?) Esc → 닫히고 포커스가 (?)로", await P.ev(`document.getElementById('list-hint').hidden && document.activeElement?.id === 'list-help'`));
    await P.ev(`document.querySelector('.col.order').scrollTop = 0`);

    // 휴대폰 리스트: 썸네일이 줄의 큰 몫(예전 52px = 15%) · ▲▼◉✕ 44px · 옆으로 안 넘친다
    if (d.phone) {
      const th = await P.ev(`(() => { const row = document.querySelector('.slide-row'), t = row.querySelector('.thumb').getBoundingClientRect(), r = row.getBoundingClientRect();
        const btns = [...row.querySelectorAll('.row-acts button')].map((b) => b.getBoundingClientRect()).map((b) => Math.min(Math.round(b.width), Math.round(b.height)));
        return { ratio: +(t.width / r.width).toFixed(2), w: Math.round(t.width), minBtn: Math.min(...btns), label: getComputedStyle(row.querySelector('.label')).display !== 'none', docW: document.documentElement.scrollWidth - innerWidth }; })()`);
      check("휴대폰 리스트 썸네일이 줄 너비의 45% 이상 · 단추 44px · 제목 보임 · 가로 넘침 없음", th.ratio >= 0.45 && th.minBtn >= 44 && th.label && th.docW <= 0, JSON.stringify(th));
    }

    // 접속자 표시: 같은 사람이 창 셋을 열어도 한 번만(창 수는 풍선 도움말·읽기 이름에만)
    {
      const outline = await api("get_service_outline", { service_id: S });
      const sid = outline.slides.map((x) => x.id);
      const wsBase = BASE.replace(/^http/, "ws") + "/ws";
      const fake = [["admin@example.org", "e2eA1", sid[1], "iPhone"], ["admin@example.org", "e2eA2", sid[1], "iPad"], ["admin@example.org", "e2eA3", sid[1], "Mac"], ["editor@example.org", "e2eB1", sid[3], "Windows PC"]]
        .map(([who, tab, slide, device]) => { const w = new WebSocket(wsBase, { headers: { "x-lyra-dev-user": who } }); w.onopen = () => w.send(JSON.stringify({ type: "presence", tab, service_id: S, slide_id: slide, editing: false, device })); return w; });
      await sleep(1500);
      const pr = await P.ev(`(() => { const marks = [...document.querySelectorAll('.slide-row[data-id=${JSON.stringify(sid[1])}] .peer-mark')].map((m) => ({ text: m.textContent, title: m.title, aria: m.getAttribute('aria-label') }));
        const box = document.getElementById('presence'); const shown = box && getComputedStyle(box).display !== 'none' && !box.hidden;
        const chips = [...document.querySelectorAll('#presence .peer-chip')].map((c) => ({ text: c.textContent, aria: c.getAttribute('aria-label') }));
        return { marks, shown, chips }; })()`);
      fake.forEach((w) => w.close());
      check("같은 사람 창 셋 → 슬라이드 이름표에 한 번(풍선·읽기 이름에 '창 3개')", pr.marks.length === 1 && pr.marks[0].text === "admin" && /admin · 창 3개/.test(pr.marks[0].title) && /창 3개/.test(pr.marks[0].aria), JSON.stringify(pr.marks));
      if (pr.shown) check("상단바 접속자도 사람마다 한 번(admin 1 · editor 1)", pr.chips.filter((c) => c.text === "admin").length === 1 && pr.chips.length === 2 && pr.chips.some((c) => /admin · 창 3개/.test(c.aria)), JSON.stringify(pr.chips));
      await sleep(500);
    }

    // 타일 보기: 머리가 한 줄(종류 글자가 세 줄로 접히지 않는다) · 손가락 기기 단추 44px·✕ 보임 · 휴대폰은 아래 탭을 감춘다
    await P.press("#view-tiles"); await sleep(400);
    const tv = await P.ev(`(() => { const caps = [...document.querySelectorAll('.tile .cap')].slice(0, 6);
      const lines = (e) => e && getComputedStyle(e).display !== 'none' ? Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight === 'normal' ? 16 : getComputedStyle(e).lineHeight)) : 0;
      const badgeMax = Math.max(0, ...caps.map((c) => { const b = c.querySelector('.badge'); return b && getComputedStyle(b).display !== 'none' ? Math.round(b.getBoundingClientRect().height) : 0; }));
      const labelMax = Math.max(...caps.map((c) => Math.round(c.querySelector('.label').getBoundingClientRect().height)));
      const labelMinW = Math.min(...caps.map((c) => Math.round(c.querySelector('.label').getBoundingClientRect().width)));
      const tile = document.querySelector('.tile').getBoundingClientRect();
      const btns = [...document.querySelector('.tile .cap').querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), in: r.left >= tile.left - 0.5 && r.right <= tile.right + 0.5, op: getComputedStyle(b).opacity }; });
      const tabs = getComputedStyle(document.getElementById('mobile-tabs')).display, tvb = document.getElementById('tiles-view').getBoundingClientRect();
      return { badgeMax, labelMax, labelMinW, btns, tabs, tvBottom: Math.round(tvb.bottom), vh: innerHeight, docW: document.documentElement.scrollWidth - innerWidth }; })()`);
    check("타일 머리: 종류·제목이 한 줄(22px 이하) · 제목 자리 60px 이상 · 가로 넘침 없음", tv.badgeMax <= 22 && tv.labelMax <= 22 && tv.labelMinW >= 60 && tv.docW <= 0, JSON.stringify({ b: tv.badgeMax, l: tv.labelMax, w: tv.labelMinW, docW: tv.docW }));
    if (d.touch) check("손가락 기기 타일 단추(편집·숨기기·✕) 44px · 타일 안 · ✕ 보임", tv.btns.length === 3 && tv.btns.every((b) => b.w >= 44 && b.h >= 44 && b.in) && tv.btns[2].op === "1", JSON.stringify(tv.btns));
    // ✕가 숨기기(눈)를 덮지 않는다(2026-12-13 오너 보고) — 마우스는 타일에 올려 ✕를 띄운 뒤, 두 단추 가운데를 눌렀을 때 맞는 단추인지
    { const t0 = await P.center(".tile", 0); if (!d.touch) { await P.hover(t0.x, t0.y); await sleep(200); }
      const hd = await P.ev(`(() => { const cap = document.querySelector('.tile .cap'); const R = (s) => cap.querySelector(s).getBoundingClientRect();
        const h = R('.hide'), x = R('.del'), e = R('.edit-tile'); const hit = (r) => document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)?.closest('button')?.className || '';
        const ov = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return { ovHide: Math.round(ov(h, x)), ovEdit: Math.round(ov(e, x)), hitHide: hit(h), hitDel: hit(x), hitEdit: hit(e), gap: Math.round(x.left - h.right), delOp: getComputedStyle(cap.querySelector('.del')).opacity }; })()`);
      check(`타일 ✕가 숨기기·편집을 덮지 않는다${d.touch ? " · 숨기기와 12px 이상 떨어짐" : "(올렸을 때)"}`, hd.ovHide === 0 && hd.ovEdit === 0 && /\bhide\b/.test(hd.hitHide) && /\bdel\b/.test(hd.hitDel) && /edit-tile/.test(hd.hitEdit) && hd.delOp === "1" && (!d.touch || hd.gap >= 12), JSON.stringify(hd)); }
    if (d.phone) {
      check("휴대폰 타일 보기: 아래 탭(순서·편집·속성) 감춤 · 타일이 화면 끝까지", tv.tabs === "none" && tv.tvBottom >= tv.vh - 1, JSON.stringify({ tabs: tv.tabs, bottom: tv.tvBottom, vh: tv.vh }));
      const before = await P.ev(`document.querySelector('.tile.primary')?.dataset.id`);
      await P.press(".tile", 4);
      const after = await P.ev(`({ id: document.querySelector('.tile.primary')?.dataset.id, want: document.querySelectorAll('.tile')[4].dataset.id, tiles: !document.getElementById('tiles-view').hidden })`);
      check("타일 탭 → 그 장을 고른다(예전처럼 타일 보기에 머문다)", after.id === after.want && after.id !== before && after.tiles, JSON.stringify(after));
      await P.press(".tile", 2);   // 다음 시험(▶ 다음 → 4장)은 3번째 장에서 시작한다
    }
    await P.shot(join(SP, `${tag}-tiles.png`));
    await P.press("#view-list"); await sleep(300);
    if (d.phone) check("리스트로 돌아오면 아래 탭이 다시 보인다", await P.ev(`getComputedStyle(document.getElementById('mobile-tabs')).display === 'grid'`));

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
    if (d.phone) {
      const ph = await P.ev(`({ top: Math.round(document.querySelector('.col.panel').getBoundingClientRect().top), head: getComputedStyle(document.querySelector('.panel-close')).display })`);
      check("휴대폰: 속성 탭은 예전처럼 화면 전체(✕ 닫기 없음 — 닫기는 아래 탭)", ph.top === 0 && ph.head === "none", JSON.stringify(ph));
      await P.press('#mobile-tabs button[data-pane="canvas"]');
    } else if (d.touch) {
      // v4.34: 아이패드 속성 서랍은 상단바 **아래**에서 시작한다(예전엔 top: 0이라 ⚙속성·▶발표까지 덮어 바깥 탭으로만 닫혔다)
      const dr = await P.ev(`(() => {
        const bar = document.querySelector('.topbar').getBoundingClientRect(), pnl = document.querySelector('.col.panel').getBoundingClientRect();
        const top = (sel) => { const e = document.querySelector(sel), b = e.getBoundingClientRect(); const h = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!h && (h === e || e.contains(h)); };
        return { barBottom: Math.round(bar.bottom), panelTop: Math.round(pnl.top), toggle: top('#props-toggle'), present: top('#open-presenter'), service: top('#menu-service-btn'), add: top('#menu-add-btn'), close: top('#props-close'),
          closeH: Math.round(document.getElementById('props-close').getBoundingClientRect().height), aria: document.getElementById('props-toggle').getAttribute('aria-expanded') };
      })()`);
      check("속성 서랍이 상단바 아래에서 시작한다", dr.panelTop >= dr.barBottom - 1, `${dr.panelTop} ≥ ${dr.barBottom}`);
      check("서랍이 열린 동안 상단바 ＋추가·⚙예배·⚙속성·▶발표가 맨 위(누를 수 있다)", dr.toggle && dr.present && dr.service && dr.add, JSON.stringify(dr));
      check("서랍 머리에 ✕ 닫기가 보인다(40px 이상) · aria-expanded=true", dr.close && dr.closeH >= 40 && dr.aria === "true", JSON.stringify(dr));
      // 상단바 높이는 재서 넣는다(--topbar-h) — 상단바가 높아지면(줄바꿈·여백) 서랍도 따라 내려간다
      const dyn = await P.ev(`(async () => {
        const s = document.createElement('style'); s.textContent = '.topbar { padding-top: 40px !important; }'; document.head.appendChild(s);
        await new Promise((r) => setTimeout(r, 300));
        const r1 = { bar: Math.round(document.querySelector('.topbar').getBoundingClientRect().bottom), panel: Math.round(document.querySelector('.col.panel').getBoundingClientRect().top) };
        s.remove(); await new Promise((r) => setTimeout(r, 300));
        return { ...r1, back: Math.round(document.querySelector('.col.panel').getBoundingClientRect().top) };
      })()`);
      check("상단바가 높아지면 서랍 시작도 따라간다(되돌리면 다시 올라온다)", dyn.panel === dyn.bar && dyn.bar > dr.barBottom && dyn.back === dr.barBottom, JSON.stringify(dyn));
      await P.press("#props-close");
      check("✕ 닫기를 탭하면 닫힌다", !(await P.ev(`document.body.classList.contains('props-open')`)));
      await P.press("#props-toggle");
      check("⚙ 속성으로 다시 열린다", await P.ev(`document.body.classList.contains('props-open')`));
      await P.press("#props-toggle");
      check("⚙ 속성을 다시 탭하면 닫힌다 · aria-expanded=false", await P.ev(`!document.body.classList.contains('props-open') && document.getElementById('props-toggle').getAttribute('aria-expanded') === 'false'`));
      await P.press("#props-toggle");
      await closeDrawer(P);
      check("속성 서랍 바깥(순서 머리)을 탭하면 닫힌다", !(await P.ev(`document.body.classList.contains('props-open')`)));
    } else {
      check("데스크톱: 속성은 고정 칸 — ✕ 닫기가 없다(머리엔 [속성|사운드] 탭만)", await P.ev(`getComputedStyle(document.querySelector('.panel-close')).display === 'none' && getComputedStyle(document.querySelector('.col.panel')).position !== 'fixed'`));
    }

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

    // ── v4.33 손가락 기기 후속 ──
    // ⚙예배: 긴 접속 주소가 메뉴 안에서 줄바꿈(예전엔 상단바의 nowrap을 물려받아 메뉴가 옆으로 스크롤됐다) · 색 견본 테두리
    await P.press("#menu-service-btn");
    const menu = await P.ev(`(() => { const p = document.getElementById('menu-service'), net = document.getElementById('net-addrs'), a = net.querySelector('a') || net;
      a.textContent = 'https://lyra-very-long-church-hostname.example-church.org'; net.scrollIntoView({ block: 'nearest' });
      const pb = p.getBoundingClientRect(), ab = a.getBoundingClientRect();
      const top = document.elementFromPoint(ab.left + Math.min(20, ab.width / 2), ab.top + ab.height / 2);
      const rules = [...document.styleSheets].flatMap((ss) => { try { return [...ss.cssRules]; } catch { return []; } });
      const ring = rules.some((r) => /::-webkit-color-swatch(?!-)/.test(r.selectorText || '') && (r.style?.border || '').includes('rgba(255, 255, 255'));
      return { open: !p.hidden, onTop: !!top && net.contains(top), sw: p.scrollWidth, cw: p.clientWidth, aR: Math.round(ab.right), pR: Math.round(pb.right), ws: getComputedStyle(net).whiteSpace, ring }; })()`);
    check("⚙예배의 긴 '다른 기기 접속' 주소가 메뉴 안에서 줄바꿈(가로 스크롤 없음)", menu.open && menu.onTop && menu.cw > 0 && menu.sw <= menu.cw && menu.aR <= menu.pR && menu.ws !== "nowrap", JSON.stringify(menu));
    check("색 견본에 밝은 테두리(어두운 색도 보인다)", menu.ring);
    await P.shot(join(SP, `${tag}-menu-net.png`));
    await P.press("#menu-service-btn");

    const n = async () => (await api("get_service", { service_id: T })).slides.length;
    await P.ev(`(async () => { const sel = document.getElementById('service-select'); sel.value = ${JSON.stringify(T)}; sel.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 1500)); return sel.value; })()`);
    if (d.phone) await P.press('#mobile-tabs button[data-pane="list"]');
    const ui = await P.ev(`(() => { const b = document.querySelector('.col-head .select-toggle'); return { hint: document.querySelector('.list-hint')?.textContent || '', toggle: !!b && b.getClientRects().length > 0 }; })()`);
    if (d.touch) check("손가락 안내문(⌘·드래그 대신 ▲▼ · ☑ 선택 · 두 번 탭) · ☑ 선택 단추가 보인다", /☑ 선택/.test(ui.hint) && /▲▼/.test(ui.hint) && !/⌘|드래그/.test(ui.hint) && ui.toggle, JSON.stringify(ui));
    else check("데스크톱 안내문 그대로(⌘/Ctrl·Shift) · ☑ 선택 단추 없음", /⌘\/Ctrl/.test(ui.hint) && !ui.toggle, JSON.stringify(ui));

    // 순서 ✕ — 확인창 뒤에만(손가락 기기에선 ▲▼ 바로 옆이라 잘못 누르기 쉬웠다). 데스크톱은 행에 마우스를 올려야 ✕가 보인다.
    const tapDel = async (nth) => { const q = await P.center(".slide-row .row-acts .del", nth); if (!d.touch) { await P.hover(q.x, q.y); await sleep(100); await P.clickAt(q.x, q.y); } else await P.tapAt(q.x, q.y); await sleep(600); };
    P.dlg.accept = false; P.dialogs.length = 0;
    await tapDel(1);
    check("순서 ✕ → 확인창(몇 번 장인지) · 취소하면 안 지워짐", P.dialogs.length === 1 && /^2번 슬라이드/.test(P.dialogs[0]) && await n() === 12, (P.dialogs[0] || "확인창 없음").split("\n")[0]);
    P.dlg.accept = true;
    await tapDel(1);
    check("확인하면 그 장만 지워짐", await n() === 11 && !(await api("get_service", { service_id: T })).slides.some((x) => x.elements[0].text === "고르기 2"));

    if (d.touch) {
      // ☑ 선택 — 보던 장은 고른 것으로 치지 않는다(모르는 사이 그 장까지 숨기거나 지우지 않게)
      await P.press(".col-head .select-toggle");
      const s0 = await P.ev(`({ mode: document.body.classList.contains('select-mode'), sel: document.querySelectorAll('.slide-row.sel').length, acts: getComputedStyle(document.querySelector('.slide-row .row-acts')).display, bar: !document.getElementById('select-bar').hidden, count: document.getElementById('select-count').textContent })`);
      check("☑ 선택 → 고르는 중(0장에서 시작 · ▲▼◉✕ 감춤 · 아래 단추줄)", s0.mode && s0.sel === 0 && s0.acts === "none" && s0.bar, JSON.stringify(s0));
      for (const i of [1, 3, 5]) await P.press(".slide-row", i);
      const seq0 = (await api("get_presentation_state")).seq;
      const r7 = await P.center(".slide-row", 7);
      await P.tapAt(r7.x, r7.y); await sleep(120); await P.tapAt(r7.x, r7.y); await sleep(700);
      const s1 = await P.ev(`(() => { const b = document.getElementById('select-bar').getBoundingClientRect(); return { count: document.getElementById('select-count').textContent, nums: [...document.querySelectorAll('.slide-row.sel .num')].map((e) => e.textContent).join(','), barIn: b.top >= 0 && b.bottom <= innerHeight + 0.5, docW: document.documentElement.scrollWidth - innerWidth }; })()`);
      check("세 장 탭 → 3장 고름 · 같은 장 두 번 탭은 골랐다 빼기(발표로 안 감) · 단추줄이 화면 안", s1.count === "3장 고름" && s1.nums === "2,4,6" && s1.barIn && s1.docW <= 0 && (await api("get_presentation_state")).seq === seq0, JSON.stringify(s1));
      await P.shot(join(SP, `${tag}-select.png`));
      const hiddenNums = async () => (await api("get_service", { service_id: T })).slides.map((x, i) => (x.hidden ? i + 1 : 0)).filter(Boolean).join(",");
      await P.press("#select-hide"); await sleep(700);
      const hid = await hiddenNums(), lbl = await P.ev(`document.getElementById('select-hide').textContent`);
      check("숨기기 → 고른 3장만 숨김 · 단추가 '다시 보이기'로", hid === "2,4,6" && lbl === "다시 보이기", `${hid} · ${lbl}`);
      await P.press("#select-hide"); await sleep(700);
      check("다시 보이기 → 숨긴 장 없음", await hiddenNums() === "");
      // 완료 → 고른 장이 남는다 → 속성에서 배경을 바꾸면 그 장들에만(여러 장 함께 고치기)
      await P.press("#select-done");
      const s2 = await P.ev(`({ mode: document.body.classList.contains('select-mode'), sel: document.querySelectorAll('.slide-row.sel').length, pos: document.getElementById('slide-pos').textContent })`);
      check("완료 → 고른 3장 그대로 · 위치 글자 '3개 선택됨'(드래그 안내 없음)", !s2.mode && s2.sel === 3 && s2.pos === "3개 선택됨", JSON.stringify(s2));
      if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]'); else await P.press("#props-toggle");
      await P.ev(`(async () => { const t = document.getElementById('insp-bg-type'); t.value = 'color'; t.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 900)); })()`);
      const bgs = (await api("get_service", { service_id: T })).slides.map((x, i) => (x.background?.type === "color" ? i + 1 : 0)).filter(Boolean).join(",");
      check("고른 채로 속성 → 배경(색)이 고른 3장에만", bgs === "2,4,6", bgs);
      if (d.phone) await P.press('#mobile-tabs button[data-pane="list"]'); else await closeDrawer(P);
      // 다시 들어가면 고른 장 그대로 → 삭제(확인창 — 취소하면 그대로, 확인하면 그 3장만 · 고르기 끝)
      await P.press(".col-head .select-toggle");
      const keep = await P.ev(`document.querySelectorAll('.slide-row.sel').length`);
      P.dlg.accept = false; P.dialogs.length = 0;
      await P.press("#select-del"); await sleep(500);
      check("여러 장 골라 둔 채 다시 들어가면 그대로 · 삭제 → 확인창 · 취소하면 그대로", keep === 3 && P.dialogs.length === 1 && /3개 슬라이드/.test(P.dialogs[0]) && await n() === 11, `${keep} · ${(P.dialogs[0] || "").split("\n")[0]}`);
      P.dlg.accept = true;
      await P.press("#select-del"); await sleep(900);
      const left = (await api("get_service", { service_id: T })).slides.map((x) => x.elements[0].text);
      const modeAfter = await P.ev(`document.body.classList.contains('select-mode')`);
      check("확인 → 고른 3장만 지워짐 · 고르기 끝", left.length === 8 && !["고르기 3", "고르기 5", "고르기 7"].some((t) => left.includes(t)) && !modeAfter, `${left.length}장`);
      // 타일 보기에서도 같은 고르기
      await P.press("#view-tiles"); await sleep(400);
      await P.press("#tiles-view .select-toggle");
      await P.press(".tile", 0); await P.press(".tile", 2);
      const tl = await P.ev(`(() => { const bar = document.getElementById('select-bar'); return { inTiles: bar.parentElement.id === 'tiles-view', shown: !bar.hidden, count: document.getElementById('select-count').textContent, hint: document.getElementById('tiles-hint').textContent }; })()`);
      check("타일 보기에서도 ☑ 선택 · 탭 두 번 → 2장 고름", tl.inTiles && tl.shown && tl.count === "2장 고름" && !/⌘|드래그/.test(tl.hint), JSON.stringify(tl));
      await P.shot(join(SP, `${tag}-tiles-select.png`));
      await P.press("#select-done");
      await P.press("#view-list");
    }
    check("페이지 오류 없음", P.errors.length === 0, P.errors.slice(0, 3).join(" | "));
    await P.close();
    await api("delete_service", { service_id: T });
  }
  await api("delete_service", { service_id: S });
} catch (e) {
  console.error(e);
  results.push(false);
} finally { chrome.kill(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} 통과 · 화면: ${SP}`);
process.exit(results.every(Boolean) ? 0 : 1);
