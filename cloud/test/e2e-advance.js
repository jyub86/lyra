#!/usr/bin/env bun
// 발표 넘기기를 빠르게(2026-12-07) — 로컬 wrangler dev에서 처음부터 끝까지. 합성 데이터만.
//   bun run cloud/test/e2e-advance.js [크롬 경로]
//   (wrangler dev를 스스로 띄운다 — 포트 8795 · CDP 9345 · 임시 저장 폴더)
//
// 보는 것:
//   ① 같은 브라우저 직통(BroadcastChannel "lyra-present"): 편집기가 넘기면 같은 브라우저의 발표 창이 서버를 기다리지 않고 넘긴다.
//      에코 규칙 — 빠른 두 번 · 서버 답이 다르면 서버를 따름 · 다른 세션/예배/범위 밖은 무시 · 에코가 없으면 4초 뒤 서버 상태로 ·
//      그 사이 남의 명령은 잡아 두기 · 한 번 넘길 때 한 번만 그린다 · 검토자 편집기는 보내지 않는다.
//   ② 이웃 장 미리 준비: 다음·이전 장 그림을 미리 받고, 다음 장 배경 영상이 다르면 숨긴 <video>로 미리 받는다(이웃만).
//   ③ 소켓 넘기기: hello(ws_tools) · present_goto/blackout만 · 검토자 FORBIDDEN · 역할을 빼면 다음 메시지부터 거절 ·
//      소켓이 답하지 않으면 HTTP로(같은 nonce — 두 번 적용하지 않는다) · 소켓을 보내지 못하면 HTTP · 원격 MCP에는 발표 조작 없음.
//   ④ 리뷰 손보기: 늦은 사본은 그 사이 다른 탭 명령이 몇 개든 거절(탭마다 가장 큰 nonce) · HTTP 탭 id 모양 검사 · /ws Origin ·
//      소켓 로그인 만료 → AUTH_EXPIRED · 서버가 거절하면 goto-cancel → 발표 창이 곧바로 서버 상태로 · 5초 넘게 숨었다 돌아오면 새 소켓.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8795);
const CDP = Number(process.env.E2E_CDP_PORT || 9345);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", TMP = "temp-editor@example.org";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(50); } return false; };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-advance-"));
const persist = join(work, "wrangler-state");

async function api(who, tool, args = {}, headers = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who), ...headers }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})), w: Number(res.headers.get("x-lyra-rows-written") ?? NaN), r: Number(res.headers.get("x-lyra-rows-read") ?? NaN) };
}
const ok = async (who, tool, args, headers) => { const r = await api(who, tool, args, headers); if (r.status !== 200) throw new Error(`${tool} ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const state = (session) => ok(AD, "get_presentation_state", session ? { session } : {});
let rpcId = 0;
async function rpc(who, method, params = {}) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(who),
    "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) };
  const body = { jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "lyra-e2e-advance", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } };
  const text = await (await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) })).text();
  return text.startsWith("event:") || text.startsWith("data:") ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : JSON.parse(text);
}
// Bun WebSocket(개발용 신원 머리를 실을 수 있다). call = 소켓 도구 부르기(답을 기다린다).
function sock(who, query, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws?${query}`, { headers: { ...as(who), ...headers } });
    const msgs = [];
    let id = 0;
    const call = (name, args, ms = 4000) => new Promise((res) => {
      const my = ++id;
      const t0 = performance.now();
      const t = setTimeout(() => res({ timeout: true }), ms);
      const h = (e) => { const m = JSON.parse(e.data); if (m.type === "tool-result" && m.id === my) { clearTimeout(t); ws.removeEventListener("message", h); res({ ...m, ms: performance.now() - t0 }); } };
      ws.addEventListener("message", h);
      ws.send(JSON.stringify({ type: "tool", id: my, name, args }));
    });
    ws.addEventListener("message", (e) => msgs.push(JSON.parse(e.data)));
    ws.onopen = () => resolve({ ws, msgs, call, close: () => ws.close() });
    ws.onerror = () => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("ws timeout")), 5000);
  });
}

let wr = null, chrome = null;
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
// 시험 손잡이(페이지 스크립트보다 먼저): 소켓 도구 메시지를 보내지 않거나(__dropToolSend) 답을 버린다(__dropToolResult).
const HOOK = `(() => {
  const send = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) { if (window.__dropToolSend && String(d).includes('"type":"tool"')) return; return send.call(this, d); };
  const desc = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
  Object.defineProperty(WebSocket.prototype, "onmessage", { configurable: true, get() { return desc.get.call(this); },
    set(fn) { desc.set.call(this, fn && ((e) => { if (window.__dropToolResult && String(e.data).includes('"tool-result"')) return; return fn.call(this, e); })); } });
})();`;
// 발표 창이 그린 장(.slide-layers가 #deck에 붙을 때마다)을 센다 — "한 번 넘길 때 한 번만 그린다".
const PAINTS = `(() => { window.__paints = []; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes)
  if (n.classList?.contains('slide-layers')) window.__paints.push({ text: n.innerText.trim(), t: performance.now() }); })
  .observe(document.getElementById('deck'), { childList: true }); return true; })()`;
async function openPage(d, url, { context, who } = {}) {
  const { targetId } = (await browser.send("Target.createTarget", { url: "about:blank", ...(context ? { browserContextId: context } : { newWindow: true }) })).result;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: 1, mobile: false });
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  if (who) await c.send("Network.setExtraHTTPHeaders", { headers: as(who) });
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK });
  const errors = [], native = [], requests = [], sockets = [];
  c.on((m) => {
    if (m.method === "Network.webSocketCreated") sockets.push(m.params.url);
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") native.push(m.params.message);
    if (m.method === "Network.requestWillBeSent") requests.push({ url: m.params.request.url, method: m.params.request.method, t: Date.now() });
  });
  await c.send("Page.navigate", { url });
  const ev = async (expr, ms = 15000) => {
    const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, ms);
    if (r.timeout) return "⏳";
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error");
    return r.result?.result?.value;
  };
  const front = () => browser.send("Target.activateTarget", { targetId }, 3000);
  const dblclick = async (sel, nth = 0) => {
    const p = await ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.x + 40, y: b.y + b.height / 2 }; })()`);
    if (!p) throw new Error(`없음: ${sel}[${nth}]`);
    await front();
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
    for (const n of [1, 2]) {
      await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: n });
      await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: n });
    }
  };
  return { c, ev, dblclick, errors, native, requests, sockets, targetId, close: () => c.close() };
}
const shows = (P) => P.ev(`(document.getElementById('deck')?.innerText || '').trim()`, 2000);
const paints = (P) => P.ev(`(window.__paints || []).map((p) => p.text)`);
const pickService = (P, S) => P.ev(`(async () => { const sel = document.getElementById('service-select'); for (let i = 0; i < 80 && !sel.querySelector('option[value="${S}"]'); i++) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 800)); sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change'));
  for (let i = 0; i < 60 && !document.querySelector('#slide-list .slide-row'); i++) await new Promise(r => setTimeout(r, 100)); await new Promise(r => setTimeout(r, 500)); return sel.value; })()`);
// 같은 브라우저 문맥의 다른 창에서 BroadcastChannel로 보낸다(편집기가 보내는 것과 같은 모양) / 받은 것을 모은다.
const bcPost = (T, m) => T.ev(`(() => { const b = new BroadcastChannel('lyra-present'); b.postMessage(${JSON.stringify(m)}); b.close(); return true; })()`);
const goto = (who, page_index, extra = {}, client = null) => api(who, "present_goto", { page_index, ...extra }, client ? { "x-lyra-client": client } : {});

let pages = [];
try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");

  // 합성 예배: 12장(글자) — 3·4장(0-base 2·3) = 같은 배경 영상, 7장(0-base 6) = 그림 요소.
  const VID = "/uploads/" + "a".repeat(64) + ".mp4";
  const IMG = "/shared/favicon.svg?e2e=predecode";
  const A = (await ok(AD, "create_service", { title: "합성 넘기기 예배", date: "2030-12-22", worship_part: "1부" })).service_id;
  for (let i = 0; i < 12; i++) {
    const bg = i === 2 || i === 3 ? { type: "video", url: VID, loop: true, muted: true } : { type: "color", value: `hsl(${i * 30},40%,22%)` };
    const elements = [{ type: "text", text: `장 ${i + 1}`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff" }];
    if (i === 6) elements.push({ type: "image", url: IMG, x: 0.4, y: 0.7, w: 0.2, h: 0.2 });
    await ok(AD, "add_slide", { service_id: A, background: bg, elements });
  }
  const B = (await ok(AD, "create_service", { title: "합성 다른 예배", date: "2030-12-29", worship_part: "1부" })).service_id;
  await ok(AD, "add_slide", { service_id: B, elements: [{ type: "text", text: "다른 1", x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7 }] });
  await ok(AD, "present_start", { service_id: A });

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  // ══ 3. 소켓 넘기기(서버) ═════════════════════════════════════════════════════
  console.log("\n— 소켓 넘기기(서버 규칙)");
  const sE = await sock(ED, "role=editor&client=sock-editor-0001");
  await sleep(300);
  const hello = sE.msgs.find((m) => m.type === "hello");
  // present_media(발표 중 재생 조작 — v4.48)도 소켓으로 부른다
  check("소켓을 받으면 hello — 소켓으로 부를 수 있는 도구 = present_goto · present_blackout · present_media", JSON.stringify(hello?.ws_tools) === JSON.stringify(["present_goto", "present_blackout", "present_media"]), JSON.stringify(hello));
  const before = await state();
  sE.msgs.length = 0;
  const r1 = await sE.call("present_goto", { page_index: 4, nonce: 1 });
  await sleep(200);
  const echo = sE.msgs.find((m) => m.type === "present" && m.index === 4);
  check("편집자 소켓 present_goto → ok · 장 5 · seq +1", r1.ok && r1.result?.index === 4 && (await state()).seq === before.seq + 1, JSON.stringify({ ok: r1.ok, ms: Math.round(r1.ms) }));
  check("…발표 소식의 origin = 그 소켓의 탭 id(client) · nonce 그대로 · 저장 전용 필드(last_nonce)는 밖에 안 나간다",
    echo?.origin === "sock-editor-0001" && echo?.nonce === 1 && !("last_nonce" in echo) && !("last_nonce" in r1.result), JSON.stringify(echo && { origin: echo.origin, nonce: echo.nonce }));
  const rb = await sE.call("present_blackout", { on: true, nonce: 2 });
  const rb2 = await sE.call("present_blackout", { on: false, nonce: 3 });
  check("present_blackout도 소켓으로", rb.ok && rb.result.blackout === true && rb2.ok && rb2.result.blackout === false);
  const rs = await sE.call("present_start", { service_id: B });
  const rn = await sE.call("list_services", {});
  check("다른 도구(present_start · list_services)는 소켓으로 안 된다(INVALID_INPUT)", !rs.ok && rs.code === "INVALID_INPUT" && !rn.ok && rn.code === "INVALID_INPUT" && (await state()).service_id === A, `${rs.code}/${rn.code}`);
  // 같은 명령 두 번(소켓 답이 늦어 HTTP로 다시 보낸 경우) — 한 번만 적용
  const s0 = (await state()).seq;
  const d1 = await sE.call("present_goto", { page_index: 6, nonce: 7 });
  const d2 = await goto(ED, 6, { nonce: 7 }, "sock-editor-0001");
  const d3 = await goto(ED, 6, { nonce: 7 }, "another-tab-0001");
  check("같은 탭·같은 nonce가 HTTP로 다시 오면 적용하지 않는다(duplicate · seq 그대로 · 행 쓰기 0) · 다른 탭은 적용",
    d1.ok && d2.body.duplicate === true && d2.w === 0 && !d3.body.duplicate && (await state()).seq === s0 + 2, JSON.stringify({ dup: d2.body.duplicate, w: d2.w, seq: (await state()).seq - s0 }));
  // 리뷰 재현(2026-12-07): 휴대폰의 HTTP 사본이 먼저 적용 → 다른 탭이 12번 넘김 → 같은 명령의 소켓 사본이 늦게 도착 → 되돌리지 않는다
  const LATE = "phone-late-tab-0001";
  await goto(ED, 2, { nonce: 7 }, LATE);
  for (let n = 1; n <= 12; n++) await goto(ED, (n % 10) + 1, { nonce: n }, "presenter-key-0001");
  const midSt = await state();
  const sL = await sock(ED, `role=editor&client=${LATE}`);
  await sleep(200);
  const late = await sL.call("present_goto", { page_index: 2, nonce: 7 });
  const older = await sL.call("present_goto", { page_index: 1, nonce: 6 });
  check("늦은 사본: 그 사이 다른 탭 명령 12개가 있어도 거절(duplicate · 장·seq 그대로) · 같은 탭의 더 오래된 명령도",
    late.ok && late.result.duplicate === true && older.result?.duplicate === true && (await state()).seq === midSt.seq && (await state()).index === midSt.index,
    JSON.stringify({ dup: late.result?.duplicate, idx: (await state()).index, want: midSt.index }));
  const newer = await sL.call("present_goto", { page_index: 6, nonce: 8 });
  check("…같은 탭의 더 새 명령(nonce 8)은 적용", newer.ok && !newer.result.duplicate && (await state()).index === 6);
  sL.close();
  // HTTP의 탭 id도 소켓과 같은 모양만 받는다(세션 행에 남는 값)
  const bad = await goto(ED, 6, { nonce: 1 }, "x");
  const badLong = await goto(ED, 6, { nonce: 1 }, "a".repeat(200));
  check("HTTP x-lyra-client가 탭 id 모양이 아니면 없는 것으로(driver.tab = null · 두 번째도 적용)",
    bad.status === 200 && bad.body.driver?.tab === null && badLong.status === 200 && !badLong.body.duplicate && badLong.body.driver?.tab === null,
    JSON.stringify([bad.body.driver?.tab, badLong.body.driver?.tab]));
  // 다른 사이트에서 연 소켓은 거절(Origin) · 같은 주소는 받는다
  const evil = await fetch(`${BASE}/ws?role=editor`, { headers: { ...as(ED), upgrade: "websocket", origin: "https://evil.example" } });
  let sameOk = false;
  try { const sO = await sock(ED, "role=editor&client=sock-origin-0001", { origin: BASE }); await sleep(200); sameOk = sO.msgs.some((m) => m.type === "hello"); sO.close(); } catch {}
  check("/ws: 다른 사이트 Origin → 403 · 같은 주소 Origin → hello", evil.status === 403 && sameOk, `${evil.status}/${sameOk}`);
  // /api 쓰기도 같은 사이트만 — 다른 사이트 Origin·Sec-Fetch-Site cross-site/same-site → 403, 같은 주소 → 200,
  // 헤더 없음(서비스 토큰 — MCP 도구·주보 자동화·방송실 PC 스크립트) → 200. GET은 그대로.
  const csrf1 = await api(ED, "get_presentation_state", {}, { origin: "https://evil.example" });
  const csrf2 = await api(ED, "get_presentation_state", {}, { "sec-fetch-site": "cross-site" });
  const csrf3 = await api(ED, "get_presentation_state", {}, { "sec-fetch-site": "same-site" });
  const same1 = await api(ED, "get_presentation_state", {}, { origin: BASE, "sec-fetch-site": "same-origin" });
  const bare = await api(ED, "get_presentation_state", {});
  const getOk = await fetch(`${BASE}/api/tools`, { headers: { ...as(ED), origin: "https://evil.example" } });
  check("/api POST: 다른 사이트 Origin·Sec-Fetch-Site(cross-site·same-site) → 403 · 같은 주소 → 200 · 헤더 없음(서비스 토큰) → 200 · GET은 그대로",
    csrf1.status === 403 && csrf2.status === 403 && csrf3.status === 403 && same1.status === 200 && bare.status === 200 && getOk.status !== 403,
    JSON.stringify([csrf1.status, csrf2.status, csrf3.status, same1.status, bare.status, getOk.status]));
  // nonce 표 = 행위자 + 탭: 남이 내 탭 id로 큰 nonce를 보내도 내 다음 넘기기는 막히지 않는다
  const VICTIM = "victim-tab-000001";
  await goto(AD, 3, { nonce: 2 ** 31 }, VICTIM);
  const vic = await goto(ED, 5, { nonce: 1 }, VICTIM);
  check("nonce 표는 행위자 + 탭: 남이 같은 탭 id로 큰 nonce를 보내도 내 넘기기는 적용", vic.status === 200 && !vic.body.duplicate && (await state()).index === 5,
    JSON.stringify({ dup: vic.body.duplicate, idx: (await state()).index }));
  // present_start도 nonce를 보고 남긴다 — 새 시작 뒤 같은 탭의 늦은 넘기기(예전 예배)가 되돌리지 못한다
  const STARTER = "start-tab-0000001";
  await api(ED, "present_start", { service_id: A, session: "nstart-0001", nonce: 1 }, { "x-lyra-client": STARTER });
  await api(ED, "present_start", { service_id: B, session: "nstart-0001", nonce: 3 }, { "x-lyra-client": STARTER });
  const lateGo = await api(ED, "present_goto", { page_index: 4, service_id: A, session: "nstart-0001", nonce: 2 }, { "x-lyra-client": STARTER });
  const nst = await state("nstart-0001");
  check("present_start nonce: 새 시작(nonce 3) 뒤 같은 탭의 늦은 넘기기(nonce 2 · 예전 예배) → duplicate · 행 쓰기 0 · 예배 그대로",
    lateGo.body.duplicate === true && lateGo.w === 0 && nst.service_id === B && nst.index === 0, JSON.stringify({ dup: lateGo.body.duplicate, w: lateGo.w, svc: nst.service_id === B, idx: nst.index }));
  await ok(AD, "present_session_end", { session: "nstart-0001" });
  // 소켓을 연 로그인이 만료되면 소켓 넘기기는 AUTH_EXPIRED(편집기가 HTTP로 — Access를 다시 거친다)
  const sX = await sock(ED, "role=editor&client=sock-expired-001", { "x-lyra-dev-exp": String(Math.floor(Date.now() / 1000) + 2) });
  await sleep(200);
  const x1 = await sX.call("present_goto", { page_index: 4, nonce: 1 });
  await sleep(2600);
  const x2 = await sX.call("present_goto", { page_index: 5, nonce: 2 });
  check("로그인 만료 전 ok → 만료 뒤 같은 소켓은 AUTH_EXPIRED(적용 안 함)", x1.ok && !x2.ok && x2.code === "AUTH_EXPIRED" && (await state()).index === 4, `${x1.ok}/${x2.code}`);
  sX.close();
  await goto(ED, 6);
  const sR = await sock(RV, "role=editor&client=sock-reviewer-01");
  await sleep(200);
  const rr = await sR.call("present_goto", { page_index: 1, nonce: 1 });
  check("검토자 소켓 present_goto → FORBIDDEN(HTTP와 같다)", !rr.ok && rr.code === "FORBIDDEN" && (await state()).index === 6, rr.code);
  sR.close();
  // 역할을 빼면 다음 소켓 메시지부터 거절(다시 붙기를 기다리지 않는다)
  await ok(AD, "add_member", { email: TMP, role: "editor" });
  const sT = await sock(TMP, "role=editor&client=sock-temp-00001");
  await sleep(200);
  const t1 = await sT.call("present_goto", { page_index: 2, nonce: 1 });
  await ok(AD, "set_member_role", { email: TMP, role: "reviewer" });
  const t2 = await sT.call("present_goto", { page_index: 3, nonce: 2 });
  await ok(AD, "remove_member", { email: TMP });
  const t3 = await sT.call("present_goto", { page_index: 3, nonce: 3 });
  check("임시 편집자: 소켓 넘기기 ok → 검토자로 낮추면 다음 메시지 FORBIDDEN → 빼면 FORBIDDEN(같은 소켓)",
    t1.ok && !t2.ok && t2.code === "FORBIDDEN" && !t3.ok && t3.code === "FORBIDDEN" && (await state()).index === 2, `${t1.ok}/${t2.code}/${t3.code}`);
  sT.close();
  const mcpTools = (await rpc(ED, "tools/list")).result?.tools?.map((t) => t.name) || [];
  check("원격 MCP에는 발표 조작 도구가 없다(present_goto · present_blackout)", mcpTools.length > 0 && !mcpTools.some((n) => /^present_(goto|blackout|start)$/.test(n)), `${mcpTools.length}개`);
  // 소켓 넘기기 시간(로컬 wrangler dev — 참고값)
  const wsMs = [];
  for (let i = 0; i < 10; i++) wsMs.push((await sE.call("present_goto", { page_index: i, nonce: 100 + i })).ms);
  wsMs.sort((a, b) => a - b);
  console.log(`   소켓 넘기기 답(로컬) 중앙 ${wsMs[5].toFixed(1)}ms`);
  sE.close();

  // ══ 1. 같은 브라우저 직통 ══════════════════════════════════════════════════════
  console.log("\n— 같은 브라우저: 편집기 → 발표 창 직통(BroadcastChannel)");
  await ok(AD, "present_goto", { page_index: 0 });
  const D = { w: 1440, h: 900 };
  const P = await openPage({ w: 1280, h: 720 }, `${BASE}/presenter/`);
  pages.push(P);
  await waitFor(async () => /^장 1$/.test(await shows(P)), 10000);
  await P.ev(PAINTS);
  const T = await openPage({ w: 400, h: 300 }, `${BASE}/presenter/nosleep.mp4`);   // 같은 문맥의 아무 창(직통을 흉내 내고 엿듣는다)
  pages.push(T);
  await sleep(500);
  await T.ev(`(() => { window.__heard = []; const b = new BroadcastChannel('lyra-present'); b.onmessage = (e) => window.__heard.push(e.data); return true; })()`);
  const E = await openPage(D, `${BASE}/editor/`);
  pages.push(E);
  await sleep(2000);
  await pickService(E, A);
  await sleep(800);
  const reqN = E.requests.length;
  await E.dblclick("#slide-list .slide-row", 4);
  check("편집기 두 번 클릭(5장) → 발표 창 5장", await waitFor(async () => /^장 5$/.test(await shows(P)), 4000), await shows(P));
  await sleep(1200);
  const heard = await T.ev("window.__heard");
  check("편집기가 같은 브라우저에 알린다 {session, service_id, index, origin, nonce}", heard.length === 1 && heard[0].session === "main" && heard[0].service_id === A && heard[0].index === 4 && !!heard[0].origin && Number.isInteger(heard[0].nonce), JSON.stringify(heard));
  const httpGoto = E.requests.slice(reqN).filter((r) => /present_goto/.test(r.url));
  check("편집기는 서버에 소켓으로 보낸다(HTTP present_goto 없음) · 서버도 5장", httpGoto.length === 0 && (await state()).index === 4, `http=${httpGoto.length}`);
  check("한 번 넘길 때 발표 창은 한 번만 그린다(에코로 다시 그리지 않는다)", JSON.stringify(await paints(P)) === JSON.stringify(["장 5"]), JSON.stringify(await paints(P)));

  // 빠른 두 번(편집기에서)
  await P.ev("window.__paints.length = 0, true");
  await E.dblclick("#slide-list .slide-row", 7);
  await E.dblclick("#slide-list .slide-row", 8);
  await waitFor(async () => /^장 9$/.test(await shows(P)) && (await state()).index === 8, 4000);
  await sleep(1000);
  const pp = await paints(P);
  check("빠른 두 번(8 → 9장) → 발표 창 9장 · 서버 9장 · 그린 횟수 ≤ 2 · 에코 뒤 더 그리지 않음", /^장 9$/.test(await shows(P)) && (await state()).index === 8 && pp.length <= 2 && pp[pp.length - 1] === "장 9", JSON.stringify(pp));

  // 에코 규칙(시험 창이 편집기처럼 보낸다 — origin·nonce를 정해서)
  console.log("\n— 에코 규칙");
  const X = "e2e-fake-editor-01";
  await P.ev("window.__paints.length = 0, true");
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 2, origin: X, nonce: 1 });
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 3, origin: X, nonce: 2 });
  await waitFor(async () => /^장 4$/.test(await shows(P)), 3000);
  await goto(ED, 2, { nonce: 1 }, X);
  await goto(ED, 3, { nonce: 2 }, X);
  await sleep(1000);
  const pq = await paints(P);
  check("빠른 두 번(직통 3 → 4장, 서버 에코 둘) → 4장 그대로 · 에코로 다시 그리지 않음", /^장 4$/.test(await shows(P)) && pq[pq.length - 1] === "장 4" && pq.length <= 2, JSON.stringify(pq));
  await P.ev("window.__paints.length = 0, true");
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 5, origin: X, nonce: 3 });
  await waitFor(async () => /^장 6$/.test(await shows(P)), 3000);
  await goto(ED, 7, { nonce: 3 }, X);   // 서버는 다르게 처리했다(같은 명령 — 다른 답)
  check("서버 답이 다르면(6장 직통 → 서버 8장) 서버를 따른다", await waitFor(async () => /^장 8$/.test(await shows(P)), 3000), await shows(P));
  await sleep(600);
  check("…그린 횟수 = 2(6장 · 8장)", JSON.stringify(await paints(P)) === JSON.stringify(["장 6", "장 8"]), JSON.stringify(await paints(P)));
  await P.ev("window.__paints.length = 0, true");
  await bcPost(T, { type: "goto", session: "other-1234", service_id: A, index: 1, origin: X, nonce: 4 });
  await bcPost(T, { type: "goto", session: "main", service_id: B, index: 0, origin: X, nonce: 5 });
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 99, origin: X, nonce: 6 });
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 1, origin: X });   // nonce 없음
  await sleep(800);
  check("다른 세션 · 다른 예배 · 범위 밖 · nonce 없는 알림은 무시(그리지 않음)", /^장 8$/.test(await shows(P)) && (await paints(P)).length === 0, `${await shows(P)} ${JSON.stringify(await paints(P))}`);
  // 그 사이 남(휴대폰 리모컨)의 명령: 내 직통이 끝나면 더 나중 것만 따른다
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 9, origin: X, nonce: 8 });
  await waitFor(async () => /^장 10$/.test(await shows(P)), 3000);
  await goto(ED, 1, {}, "phone-remote-0001");   // 남의 명령(먼저 처리)
  await goto(ED, 9, { nonce: 8 }, X);            // 직통 명령(나중 처리) → 최종 10장
  await sleep(800);
  check("직통 중 온 남의 명령(먼저 처리됨)은 잡아 두었다가 버린다 → 10장(서버와 같다)", /^장 10$/.test(await shows(P)) && (await state()).index === 9, await shows(P));
  // 에코가 오지 않으면(편집기 요청 실패) 4초 뒤 서버 상태로
  await P.ev("window.__paints.length = 0, true");
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 0, origin: X, nonce: 9 });
  await waitFor(async () => /^장 1$/.test(await shows(P)), 3000);
  const gave = await waitFor(async () => /^장 10$/.test(await shows(P)), 7000);
  check("에코가 없으면 4초 뒤 기다리기를 그만두고 서버 상태(10장)로 돌아간다", gave, JSON.stringify(await paints(P)));
  check("발표 창 · 편집기 예외 없음 · 기본 대화상자 없음", !P.errors.length && !E.errors.length && !P.native.length && !E.native.length, JSON.stringify([...P.errors, ...E.errors]).slice(0, 300));

  // ══ 2. 이웃 장 미리 준비 ══════════════════════════════════════════════════════
  console.log("\n— 이웃 장 미리 준비");
  const prebuf = () => P.ev(`[...document.querySelectorAll('video[data-prebuffer]')].map((v) => v.getAttribute('src'))`);
  await goto(ED, 1);
  await waitFor(async () => /^장 2$/.test(await shows(P)), 3000);
  check("2장: 다음 장(3장)의 배경 영상을 숨긴 무음 <video>로 미리 받는다", await waitFor(async () => JSON.stringify(await prebuf()) === JSON.stringify([VID]), 2000), JSON.stringify(await prebuf()));
  const pv = await P.ev(`(() => { const v = document.querySelector('video[data-prebuffer]'); return v && { muted: v.muted, preload: v.preload, w: v.getBoundingClientRect().width }; })()`);
  check("…muted · preload=auto · 1px", pv?.muted && pv.preload === "auto" && pv.w <= 1, JSON.stringify(pv));
  await goto(ED, 2);
  await waitFor(async () => /^장 3$/.test(await shows(P)), 3000);
  check("3장(그 영상이 배경): 다음 장도 같은 영상 → 미리 받던 <video>는 치운다", await waitFor(async () => (await prebuf()).length === 0, 2000), JSON.stringify(await prebuf()));
  await goto(ED, 5);
  await waitFor(async () => /^장 6$/.test(await shows(P)), 3000);
  const imgSeen = await waitFor(() => P.ev(`performance.getEntriesByType('resource').some((e) => e.name.includes(${JSON.stringify(IMG)}))`), 2000);
  check("6장: 다음 장(7장)의 그림을 미리 받는다(디코드)", imgSeen);
  await goto(ED, 10);
  await waitFor(async () => /^장 11$/.test(await shows(P)), 3000);
  check("멀리 가면 미리 받던 영상이 없다(이웃만 — 메모리)", (await prebuf()).length === 0);

  // ══ 3b. 편집기 소켓 → HTTP 대체 ════════════════════════════════════════════════
  console.log("\n— 편집기: 소켓이 답하지 않으면 HTTP로(두 번 적용하지 않는다)");
  let st0 = await state();
  let n0 = E.requests.length;
  await E.ev("window.__dropToolResult = true");
  await E.dblclick("#slide-list .slide-row", 3);
  await waitFor(async () => E.requests.slice(n0).some((r) => /present_goto/.test(r.url)), 4000);
  await sleep(500);
  let st1 = await state();
  check("소켓 답이 오지 않으면 1.5초 뒤 HTTP로 다시 보낸다 — 서버는 한 번만 적용(seq +1 · 4장)",
    E.requests.slice(n0).some((r) => /present_goto/.test(r.url)) && st1.index === 3 && st1.seq === st0.seq + 1, JSON.stringify({ idx: st1.index, dseq: st1.seq - st0.seq }));
  await E.ev("window.__dropToolResult = false; window.__dropToolSend = true");
  st0 = st1; n0 = E.requests.length;
  await E.dblclick("#slide-list .slide-row", 5);
  await waitFor(async () => (await state()).index === 5, 4000);
  st1 = await state();
  check("소켓 메시지가 닿지 않아도 HTTP로 넘어간다(6장 · seq +1)", st1.index === 5 && st1.seq === st0.seq + 1 && E.requests.slice(n0).some((r) => /present_goto/.test(r.url)), JSON.stringify({ idx: st1.index, dseq: st1.seq - st0.seq }));
  await E.ev("window.__dropToolSend = false");
  check("…발표 창도 6장(직통)", /^장 6$/.test(await shows(P)), await shows(P));

  // ══ 1c. 서버가 거절하면 편집기가 취소를 알린다 → 발표 창이 4초를 기다리지 않고 서버 상태로 ═══════════
  console.log("\n— 거절 → 취소 알림(goto-cancel)");
  await P.ev("window.__paints.length = 0, true");
  await bcPost(T, { type: "goto", session: "main", service_id: A, index: 0, origin: X, nonce: 50 });
  await waitFor(async () => /^장 1$/.test(await shows(P)), 3000);
  const tc = Date.now();
  await bcPost(T, { type: "goto-cancel", origin: X, nonce: 50 });
  const backFast = await waitFor(async () => /^장 6$/.test(await shows(P)), 3500);
  check("취소 알림 → 발표 창이 곧바로 서버 상태(6장)로(4초 기다리지 않음)", backFast && Date.now() - tc < 2000, `${Date.now() - tc}ms`);
  await ok(AD, "add_member", { email: TMP, role: "editor" });
  const ET = await openPage(D, `${BASE}/editor/`, { who: TMP });
  pages.push(ET);
  await sleep(2000);
  await pickService(ET, A);
  await sleep(800);
  await ok(AD, "set_member_role", { email: TMP, role: "reviewer" });   // 편집기는 아직 편집자인 줄 안다
  await T.ev("window.__heard.length = 0, true");
  await P.ev("window.__paints.length = 0, true");
  const stT = await state();
  await ET.dblclick("#slide-list .slide-row", 0);
  await waitFor(async () => (await T.ev("window.__heard")).some((m) => m.type === "goto-cancel"), 3000);
  const heardT = await T.ev("window.__heard");
  const settled = await waitFor(async () => /^장 6$/.test(await shows(P)), 3500);
  const pc = await P.ev(`(window.__paints || []).map((p) => [p.text, Math.round(p.t)])`);
  const away = pc.length === 2 ? pc[1][1] - pc[0][1] : -1;   // 발표 창이 1장을 그린 뒤 6장으로 돌아오기까지
  check("역할이 낮아진 편집기: 직통(goto) 뒤 서버 FORBIDDEN → 같은 nonce로 goto-cancel → 발표 창 6장으로(1.5초 안 — 예전 4초) · 서버 그대로",
    heardT.length === 2 && heardT[0].type === "goto" && heardT[1].type === "goto-cancel" && heardT[1].nonce === heardT[0].nonce && settled && away >= 0 && away < 1500 && (await state()).seq === stT.seq,
    JSON.stringify({ heard: heardT.map((m) => m.type), paints: pc.map((p) => p[0]), ms: away }));
  await ok(AD, "remove_member", { email: TMP });
  ET.close();

  // ══ 1d. 휴대폰 잠금 해제·노트북 깨어남 → 소켓 넘기기를 끄고 새로 붙는다 ═══════════════════════════
  console.log("\n— 깨어나면 다시 붙기");
  const sock0 = E.sockets.length;
  const vis = (v) => E.ev(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => ${JSON.stringify(v)} }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
  await vis("hidden"); await sleep(1000); await vis("visible");
  await sleep(500);
  check("잠깐(1초) 숨었다 돌아오면 다시 붙지 않는다", E.sockets.length === sock0, `${E.sockets.length - sock0}`);
  await vis("hidden"); await sleep(5300); await vis("visible");
  check("5초 넘게 숨었다 돌아오면 새 소켓", await waitFor(async () => E.sockets.length === sock0 + 1, 3000), `${E.sockets.length - sock0}`);
  await sleep(800);
  n0 = E.requests.length;
  await E.dblclick("#slide-list .slide-row", 7);
  await waitFor(async () => (await state()).index === 7, 3000);
  check("…새 소켓의 hello 뒤에는 다시 소켓으로 넘긴다(HTTP present_goto 없음 · 8장)", (await state()).index === 7 && !E.requests.slice(n0).some((r) => /present_goto/.test(r.url)));

  // ══ 1b. 검토자 편집기는 직통으로 보내지 않는다 ══════════════════════════════════════
  console.log("\n— 검토자 편집기(다른 브라우저 문맥)");
  const ctxR = (await browser.send("Target.createBrowserContext", { disposeOnDetach: false })).result.browserContextId;
  const TR = await openPage({ w: 400, h: 300 }, `${BASE}/presenter/nosleep.mp4`, { context: ctxR, who: RV });
  pages.push(TR);
  await sleep(500);
  await TR.ev(`(() => { window.__heard = []; const b = new BroadcastChannel('lyra-present'); b.onmessage = (e) => window.__heard.push(e.data); return true; })()`);
  const ER = await openPage(D, `${BASE}/editor/`, { context: ctxR, who: RV });
  pages.push(ER);
  await sleep(2000);
  await pickService(ER, A);
  await sleep(800);
  const stR = await state();
  await ER.dblclick("#slide-list .slide-row", 1);
  await sleep(2500);
  check("검토자 편집기 두 번 클릭 → 직통 알림 없음 · 서버도 그대로(FORBIDDEN)", (await TR.ev("window.__heard")).length === 0 && (await state()).index === stR.index && (await state()).seq === stR.seq,
    JSON.stringify({ heard: await TR.ev("window.__heard"), idx: (await state()).index }));
  // 다른 브라우저 문맥(다른 프로필 · 다른 기기)의 편집자 → 첫 문맥의 발표 창에는 직통이 닿지 않고 서버(소켓)로만 넘어간다
  const EO = await openPage(D, `${BASE}/editor/`, { context: ctxR, who: ED });
  pages.push(EO);
  await sleep(2000);
  await pickService(EO, A);
  await sleep(800);
  await T.ev("window.__heard.length = 0, true");
  await EO.dblclick("#slide-list .slide-row", 2);
  check("다른 프로필의 편집자가 넘기면 → 같은 프로필 창(TR)만 직통을 듣고, 첫 프로필(T)은 못 듣는다 · 발표 창은 서버로 3장",
    await waitFor(async () => /^장 3$/.test(await shows(P)), 4000) && (await T.ev("window.__heard")).length === 0 && (await TR.ev("window.__heard")).length === 1,
    JSON.stringify({ P: await shows(P), T: (await T.ev("window.__heard")).length, TR: (await TR.ev("window.__heard")).length }));
} catch (e) {
  console.error(e);
  check("예외 없이 끝까지", false, e.message);
} finally {
  for (const P of pages) { try { P.close(); } catch {} }
  chrome?.kill();
  await stopWrangler();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length ? 1 : 0);
