#!/usr/bin/env bun
// 여러 장을 한 번에 바꾸는 동작(숨기기 · 지우기 · 순서 · 여러 장 한 번에 고치기 · 서식 복사 · 배경)을 실제 편집기로 재고 확인한다.
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write     (+ migrate.js members — e2e-write.js 머리말 참고)
//   bun run cloud/test/e2e-bulk.js [--latency=100] [--sizes=10,50] [--only=hide,delete] [--json=<파일>] [크롬 경로]
//
// 화면 셋을 띄운다: 편집기 A(고치는 사람) · 편집기 B(같은 예배를 보는 다른 사람) · 발표 화면 P(같은 예배를 발표 중).
// A에서 N장을 골라 동작을 한 번 하고 잰다:
//   · 도구 호출 수(A · 모든 화면) — B·P가 "changed"를 받고 다시 읽는 것까지
//   · Durable Object 행 읽기·쓰기(응답 머리 x-lyra-rows-read / x-lyra-rows-written의 합 — 무료 플랜 하루 한도: 읽기 500만 · 쓰기 10만)
//   · A 화면에 보일 때까지 · A의 저장이 끝날 때까지 · B 화면에 보일 때까지 · 모든 화면이 조용해질 때까지
// 그리고 결과가 맞는지(서버 상태 · 실행 취소 한 번 → 원래대로) 본다.
// --latency=<ms>: 크롬 네트워크 지연 흉내(A·B·P 모두, 요청마다 왕복 지연). 운영(한국 → Cloudflare)에 가깝게 보려면 80~150.
// 합성 데이터만 쓴다. 로컬 주소에만 돈다.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AUTO_ANSWER } from "./_dialog-hook.js";

const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || "").split("=")[1] || d;
const BASE = "http://127.0.0.1:8787";
const CHROME = process.argv.slice(2).find((a) => a.startsWith("/")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const LATENCY = Number(arg("latency", "0"));
const SIZES = arg("sizes", "10,50").split(",").map(Number);
const ONLY = arg("only", "") ? new Set(arg("only", "").split(",")) : null;
const JSON_OUT = arg("json", "");
const PORT = 9335;
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-bulk-"));
const TOTAL = 185;   // 실제 예배 크기(2026-12-05 실측 — 185장 · get_service 약 70KB)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const ADMIN = { "x-lyra-dev-user": "admin@example.org" };
async function api(tool, args = {}, who = ADMIN) {
  const r = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...who }, body: JSON.stringify(args) });
  const body = await r.json();
  if (!r.ok) throw new Error(`${tool}: ${body.error}`);
  return body;
}

// ── 합성 예배(185장 · 장마다 띠 도형 + 가사 글자 + 작은 제목 — 실제 덱과 비슷한 크기) ──────────────────────
function syntheticService(title) {
  const slides = [];
  for (let i = 0; i < TOTAL; i++) {
    slides.push({
      background: i % 3 ? null : { type: "gradient", from: "#1a1a2e", to: "#16213e", angle: 135 },
      transition: "fade",
      hidden: 0,
      elements: [
        { type: "shape", shape: "rect", x: 0, y: 0.78, w: 1, h: 0.14, fill: "#223344", stroke: "#ffffff", stroke_width: 0, radius: 0 },
        { type: "text", bind: "lyrics", text: `합성 가사 ${i + 1}장 첫 줄 — 주님의 이름을 높이며\n둘째 줄 — 온 땅이 함께 노래하네\n셋째 줄 ${i}`,
          x: 0.08, y: 0.3, w: 0.84, h: 0.4, size: 4.2, color: "#ffffff", align: "center", valign: "middle", weight: 700, line_height: 1.4,
          font: "Noto Sans KR", shadow: true, shadow_color: "#000000" },
        { type: "text", text: `찬양 ${1 + (i % 12)}`, x: 0.04, y: 0.04, w: 0.4, h: 0.08, size: 2, color: "#cccccc", align: "left", weight: 500 },
      ],
    });
  }
  return { format: "worship-service/v2", title, date: "2030-04-07", worship_part: "1부", theme_id: "dark-blue", slides };
}

// ── 크롬(CDP) ────────────────────────────────────────────────────────────────────────────
// 화면 셋이 한 크롬 안의 창이라 가려진 창(B·P)의 타이머가 1초 단위로 몰린다(실제로는 각자 다른 컴퓨터의 앞 화면이다) →
// 배경 창 늦추기를 끈다. 안 끄면 B 화면 시각이 0.5~1.3초로 들쭉날쭉했다.
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${SP}/profile`, "--no-first-run",
  "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
  "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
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

// 모든 화면의 도구 호출을 한 장부에 적는다(누가 · 무엇을 · 언제 시작·끝 · 행 읽기·쓰기).
const ledger = [];
const frames = [];   // 받은 WebSocket "changed"
async function openTab(name, url, headers = null) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  // 창마다 따로(newWindow) + 초점 흉내 — 다른 사람의 편집기·발표 화면은 각자 앞에 떠 있는 창이다(뒤 탭처럼 타이머가 느려지지 않게).
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId, newWindow: true })).result.targetId;
  const c = connect(`ws://127.0.0.1:${PORT}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await c.send("Runtime.enable");
  await c.send("Page.enable");
  await c.send("Network.enable");
  if (headers) await c.send("Network.setExtraHTTPHeaders", { headers });
  if (LATENCY) await c.send("Network.emulateNetworkConditions", { offline: false, latency: LATENCY, downloadThroughput: -1, uploadThroughput: -1 });
  const reqs = new Map();
  const errors = [];
  c.on((m) => {
    const p = m.params;
    if (m.method === "Runtime.exceptionThrown") errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text);
    if (m.method === "Network.requestWillBeSent") {
      const u = p.request.url.match(/\/api\/tools\/([A-Za-z0-9_]+)/);
      if (u) { const row = { tab: name, tool: u[1], start: performance.now(), end: null, r: 0, w: 0, status: 0 }; reqs.set(p.requestId, row); ledger.push(row); }
    } else if (m.method === "Network.responseReceived") {
      const row = reqs.get(p.requestId);
      if (row) { const h = p.response.headers; row.status = p.response.status; row.r = Number(h["x-lyra-rows-read"] || 0); row.w = Number(h["x-lyra-rows-written"] || 0); }
    } else if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") {
      const row = reqs.get(p.requestId);
      if (row) { row.end = performance.now(); reqs.delete(p.requestId); }
    } else if (m.method === "Network.webSocketFrameReceived") {
      try { const f = JSON.parse(p.response.payloadData); if (f.type === "changed") frames.push({ tab: name, tool: f.tool, at: performance.now() }); } catch {}
    }
  });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  await c.send("Page.navigate", { url });
  return { name, ev, send: c.send, errors, inflight: () => reqs.size };
}

const quiet = async (ms = 1500, max = 90000) => {
  const t0 = performance.now();
  for (;;) {
    const busy = ledger.some((x) => x.end == null);
    const last = Math.max(0, ...ledger.map((x) => x.end ?? performance.now()), ...frames.map((f) => f.at));
    if (!busy && performance.now() - last >= ms) return true;
    if (performance.now() - t0 > max) return false;
    await sleep(50);
  }
};
// 편집기를 새로 열고(예배 목록을 새로 받게) 그 예배를 고른다. 확인창은 늘 "예".
async function pickService(T, id) {
  await T.send("Page.navigate", { url: `${BASE}/editor/` });
  // 떠나는 페이지에서 가던 요청은 CDP가 끝났다는 소식을 안 줄 때가 있다 → 끝난 것으로 친다(안 그러면 영영 "바쁨")
  for (const x of ledger) if (x.tab === T.name && x.end == null) x.end = performance.now();
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    const has = await T.ev(`!!document.querySelector('#service-select option[value="${id}"]')`).catch(() => false);
    if (has) break;
  }
  return T.ev(`(async () => { ${AUTO_ANSWER};   // 앱 안 확인창은 늘 [확인](cloud/test/_dialog-hook.js)
    const sel = document.getElementById('service-select'); sel.value = ${JSON.stringify(id)}; sel.dispatchEvent(new Event('change'));
    for (let i = 0; i < 200 && !(document.querySelectorAll('.slide-row').length === ${TOTAL} && document.getElementById('order-count').textContent === '${TOTAL}장'); i++) await new Promise(r => setTimeout(r, 50));
    return document.querySelectorAll('.slide-row').length; })()`);
}

// 조건이 참이 될 때까지 바깥에서 계속 물어 걸린 시간(t0부터)을 돌려준다 — 화면에 보였나.
async function watchFrom(T, cond, t0, max = 90000) {
  for (;;) {
    if (await T.ev(`!!(${cond})`).catch(() => false)) return performance.now() - t0;
    if (performance.now() - t0 > max) return null;
    await sleep(5);
  }
}
const rowsSel = (ids) => `[${ids.map((x) => JSON.stringify(x)).join(",")}]`;
// A에서 행 고르기: 첫 행 클릭 → 마지막 행 Shift 클릭(편집기 onRowClick과 같은 길)
const selectRange = (T, first, last) => T.ev(`(() => { const r = (id) => document.querySelector('.slide-row[data-id="' + id + '"]');
  r(${JSON.stringify(first)}).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  if (${JSON.stringify(last)} !== ${JSON.stringify(first)}) r(${JSON.stringify(last)}).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  return document.querySelectorAll('.slide-row.sel').length; })()`);

// ── 시나리오 ───────────────────────────────────────────────────────────────────────────
// 각 시나리오: prepare(ids) → select(ids, n) → trigger(js) · cond(js, 화면에 보였나) · verify(서버 상태)
const RGB = { fill: "rgb(18, 52, 86)", bg: "rgb(52, 86, 120)", red: "rgb(255, 0, 0)" };
const countThumbs = (prop, rgb) => `[...document.querySelectorAll('.slide-row')].filter(r => [...r.querySelectorAll('.thumb *')].some(n => (n.style.${prop} || '').includes('${rgb}'))).length`;
const SCENARIOS = {
  hide: {
    label: "숨기기",
    select: (ids, n) => [ids[20], ids[20 + n - 1]],
    trigger: (ids) => `document.querySelector('.slide-row[data-id="${ids[20]}"] .hide').click()`,
    cond: (ids, n) => `document.querySelectorAll('.slide-row.hidden').length === ${n}`,
    verify: (svc, ids, n) => svc.slides.filter((s) => s.hidden).length === n && svc.slides.slice(20, 20 + n).every((s) => s.hidden),
  },
  edit: {
    label: "여러 장 한 번에 고치기(띠 색)",
    select: (ids, n) => [ids[20], ids[20 + n - 1]],
    // 첫 장의 띠 도형을 눌러 고른 뒤(마우스를 떼면 움직이지 않았으므로 저장 없음) 채움색을 바꾼다.
    before: (T, ids, n) => T.ev(`(async () => {
      const eh = document.querySelector('#preview .eh[data-el-index="0"]');
      eh.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      for (let i = 0; i < 50 && !document.querySelector('input[data-field="fill"]'); i++) await new Promise(r => setTimeout(r, 20));
      return !!document.querySelector('input[data-field="fill"]'); })()`),
    trigger: () => `(() => { const i = document.querySelector('input[data-field="fill"]'); i.value = '#123456'; i.dispatchEvent(new Event('change')); })()`,
    cond: (ids, n) => `${countThumbs("background", RGB.fill)} === ${n}`,
    verify: (svc, ids, n) => svc.slides.filter((s) => s.elements[0].fill === "#123456").length === n,
  },
  style: {
    label: "서식 복사",
    // 원본(20번째 장)의 가사 색을 바꿔 두고(시험 준비 — 재지 않는다) 그 서식을 다음 N장에 붙인다.
    prepare: async (S, ids) => {
      const s = (await api("get_slides", { service_id: S, slide_ids: [ids[20]] })).slides[0];
      s.elements[1].color = "#ff0000";
      await api("set_slide_elements", { slide_id: ids[20], elements: s.elements });
    },
    select: (ids, n) => [ids[21], ids[21 + n - 1]],
    // 원본을 먼저 고르고 "복사"(1단계)를 누른 뒤 대상을 고른다(편집기 순서 그대로).
    preselect: (T, ids) => T.ev(`(async () => { document.querySelector('.slide-row[data-id="${ids[20]}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      document.getElementById('style-copy-btn').click(); await new Promise(r => setTimeout(r, 50)); return true; })()`),
    trigger: () => `document.getElementById('style-copy-btn').click()`,
    cond: (ids, n) => `${countThumbs("color", RGB.red)} === ${n + 1}`,
    verify: (svc, ids, n) => svc.slides.filter((s) => s.elements[1].color === "#ff0000").length === n + 1,
  },
  background: {
    label: "배경 바꾸기",
    select: (ids, n) => [ids[20], ids[20 + n - 1]],
    before: (T) => T.ev(`(() => { const t = document.getElementById('insp-bg-type'); t.value = 'color'; t.dispatchEvent(new Event('change')); return !!document.getElementById('bg-value'); })()`),
    trigger: () => `(() => { const i = document.getElementById('bg-value'); i.value = '#345678'; i.dispatchEvent(new Event('change')); })()`,
    cond: (ids, n) => `${countThumbs("background", RGB.bg)} === ${n}`,
    verify: (svc, ids, n) => svc.slides.filter((s) => s.background?.value === "#345678").length === n,
    undos: 2,   // 준비(배경 종류 → 색)도 편집기에서 바로 저장되는 한 동작이다 → 두 번 되돌려야 원래대로
  },
  reorder: {
    label: "순서 옮기기(묶음 끌기)",
    select: (ids, n) => [ids[20], ids[20 + n - 1]],
    trigger: (ids) => `(() => { const dt = new DataTransfer(); const r = (id) => document.querySelector('.slide-row[data-id="' + id + '"]');
      r(${JSON.stringify(ids[20])}).dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      r(${JSON.stringify(ids[5])}).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); })()`,
    cond: (ids) => `document.querySelectorAll('.slide-row')[5]?.dataset.id === ${JSON.stringify(ids[20])}`,
    verify: (svc, ids, n) => svc.slides.map((s) => s.id).join() === [...ids.slice(0, 5), ...ids.slice(20, 20 + n), ...ids.slice(5, 20), ...ids.slice(20 + n)].join(),
  },
  delete: {
    label: "지우기",
    select: (ids, n) => [ids[20], ids[20 + n - 1]],
    trigger: () => `document.getElementById('del-slide').click()`,
    cond: (ids, n) => `document.querySelectorAll('.slide-row').length === ${TOTAL - n}`,
    verify: (svc, ids, n) => svc.slides.length === TOTAL - n && !svc.slides.some((s) => ids.slice(20, 20 + n).includes(s.id)),
  },
};
// 한 장만 고치기(요소 하나 끌기·색 바꾸기 — 가장 흔한 동작)도 같은 길로 잰다.
const RUNS = [{ key: "edit", n: 1, label: "한 장 고치기(띠 색)" }];
for (const key of Object.keys(SCENARIOS)) for (const n of SIZES) RUNS.push({ key, n });

const summary = [];
try {
  const A = await openTab("A", "about:blank", ADMIN);
  const B = await openTab("B", "about:blank", { "x-lyra-dev-user": "editor@example.org" });
  let P = null;

  for (const run of RUNS) {
    if (ONLY && !ONLY.has(run.key)) continue;
    const sc = SCENARIOS[run.key];
    const n = run.n;
    const label = `${run.label || sc.label} ${n}장`;
    // 새 예배(매번 같은 상태에서 시작) → 세 화면이 그 예배를 보게 한다
    const S = (await api("import_service", { payload: syntheticService(`합성 ${label}`) })).service_id;
    const ids = (await api("get_service_outline", { service_id: S })).slides.map((s) => s.id);
    if (sc.prepare) await sc.prepare(S, ids, n);
    await api("present_start", { service_id: S, page_index: 0 });
    if (!P) { P = await openTab("P", `${BASE}/presenter/`, ADMIN); await sleep(2000); }
    const [ca, cb] = [await pickService(A, S), await pickService(B, S)];
    if (ca !== TOTAL || cb !== TOTAL) throw new Error(`예배 열기 실패 A ${ca} · B ${cb}`);
    if (sc.preselect && !(await sc.preselect(A, ids, n))) throw new Error(`${label}: 준비 실패`);
    const [first, last] = sc.select(ids, n);
    const selected = await selectRange(A, first, last);
    if (sc.before && !(await sc.before(A, ids, n))) throw new Error(`${label}: 준비 실패`);
    if (!(await quiet(1200))) throw new Error(`조용해지지 않음(준비) — 끝나지 않은 요청: ${ledger.filter((x) => x.end == null).map((x) => `${x.tab}:${x.tool} ${x.status}`).join(", ")}`);
    ledger.length = 0; frames.length = 0;
    const t0 = performance.now();
    await A.ev(`(() => { ${sc.trigger(ids, n)}; return true; })()`);
    const [aUi, bUi] = await Promise.all([watchFrom(A, sc.cond(ids, n), t0), watchFrom(B, sc.cond(ids, n), t0)]);
    const settled = await quiet(1500);
    const quietAt = Math.round(Math.max(...ledger.map((x) => x.end ?? 0), ...frames.map((f) => f.at), t0) - t0);
    const aCalls = ledger.filter((x) => x.tab === "A");
    const aDone = Math.round(Math.max(t0, ...aCalls.map((x) => x.end ?? 0)) - t0);
    const undoReady = await A.ev(`!document.getElementById('undo-btn').disabled`);
    const svc = await api("get_service", { service_id: S });
    const ok = sc.verify(svc, ids, n);
    const tools = {};
    for (const x of ledger) tools[`${x.tab}:${x.tool}`] = (tools[`${x.tab}:${x.tool}`] || 0) + 1;
    const row = {
      scenario: label, n, selected,
      a_calls: aCalls.length, all_calls: ledger.length,
      changed_frames: frames.length,
      rows_read: ledger.reduce((s, x) => s + x.r, 0), rows_written: ledger.reduce((s, x) => s + x.w, 0),
      a_ui_ms: aUi == null ? null : Math.round(aUi), a_saved_ms: aDone, b_ui_ms: bUi == null ? null : Math.round(bUi),
      all_quiet_ms: Math.round(Math.max(quietAt, aUi ?? 0, bUi ?? 0)),
      a_server_ms: Math.round(aCalls.reduce((s, x) => s + ((x.end ?? t0) - x.start), 0)),
      undo_ready: undoReady,
      errors: ledger.filter((x) => x.status >= 400).map((x) => `${x.tab}:${x.tool} ${x.status}`),
      tools,
    };
    summary.push(row);
    check(`${label}: 결과가 서버에 맞다 · A·B 화면 반영`, ok && settled && aUi != null && bUi != null && !row.errors.length,
      `A 호출 ${row.a_calls} · 전체 ${row.all_calls} · 행 읽기 ${row.rows_read} · 쓰기 ${row.rows_written} · A 화면 ${row.a_ui_ms}ms · A 저장 ${row.a_saved_ms}ms · B 화면 ${row.b_ui_ms}ms${row.errors.length ? ` · 오류 ${row.errors.join(",")}` : ""}`);
    console.log(`   ${Object.entries(tools).map(([k, v]) => `${k}×${v}`).join(" ")}`);

    // 실행 취소(⌘Z) 한 번 → 원래대로(이 탭이 바꾼 장만 — restore_slides). 지우기·순서·숨기기·고치기 모두.
    await quiet(800);
    for (let k = 0; k < (sc.undos || 1); k++) {
      await A.ev(`(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true })); return true; })()`);
      await quiet(1200);
    }
    const back = await api("get_service", { service_id: S });
    const orig = syntheticService("x").slides;
    const same = back.slides.length === TOTAL && back.slides.map((s) => s.id).join() === ids.join()
      && back.slides.every((s, i) => !s.hidden && JSON.stringify(s.background) === JSON.stringify(orig[i].background)
        && s.elements[0].fill === "#223344" && (run.key === "style" ? true : s.elements[1].color === "#ffffff"));
    const styleBack = run.key !== "style" || back.slides.filter((s) => s.elements[1].color === "#ff0000").length === 1;
    check(`${label}: 실행 취소 → 원래대로`, same && styleBack, undoReady ? "" : "실행 취소 버튼이 꺼져 있었다");
    await api("delete_service", { service_id: S });
    await quiet(800);
  }
  const errs = [A, B, P].filter(Boolean).flatMap((T) => T.errors.map((e) => `${T.name}: ${e}`));
  check("페이지 오류 없음", !errs.length, errs.slice(0, 3).join(" | "));
} catch (e) {
  check("실행", false, e.stack || e.message);
} finally {
  chrome.kill();
}

console.log(`\n지연 ${LATENCY}ms · 예배 ${TOTAL}장`);
console.log("| 동작 | A 호출 | 전체 호출 | changed 알림 | 행 읽기 | 행 쓰기 | A 화면 | A 저장 끝 | B 화면 | 모두 조용 | 실행 취소 |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|:-:|");
for (const r of summary) {
  console.log(`| ${r.scenario} | ${r.a_calls} | ${r.all_calls} | ${r.changed_frames} | ${r.rows_read.toLocaleString()} | ${r.rows_written.toLocaleString()} | ${r.a_ui_ms ?? "—"}ms | ${r.a_saved_ms}ms | ${r.b_ui_ms ?? "—"}ms | ${r.all_quiet_ms}ms | ${r.undo_ready ? "○" : "×"} |`);
}
if (JSON_OUT) await Bun.write(JSON_OUT, JSON.stringify({ latency: LATENCY, total: TOTAL, summary }, null, 2));
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과`);
process.exit(pass === results.length ? 0 : 1);
