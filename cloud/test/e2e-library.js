#!/usr/bin/env bun
// PPT 라이브러리(클라우드)를 로컬 wrangler dev에서 처음부터 끝까지. 합성 데이터만(합성 PNG · 크롬이 그린 합성 PDF).
//   bun run cloud/test/e2e-library.js [크롬 경로]   (wrangler dev를 스스로 띄운다 — 포트 8791 · CDP 9339 · 임시 저장 폴더)
//
// 보는 것:
//   · 도구 길(셸·옮기기 도구와 같은 길): prepare_library_upload(행 쓰기 0) → relay PUT → create_library_item — 행 쓰기를 잰다 ·
//     같은 원본 두 번 = already · workerd SQLite의 trigram(3글자 이상)·instr(1~2글자)·NFD·50바이트 넘는 검색어 · 역할(검토자·봇) ·
//     add_library_slides(그 자리에 · 고른 장만 · 행 쓰기) · 원격 MCP 목록(찾기·보기·넣기만) · 보기 링크는 넣은 장의 그림만 열어 준다
//   · 편집기(헤드리스 크롬 — 데스크톱 1440 · 아이패드 820 · 휴대폰 390, 손가락 기기는 터치 흉내):
//     합성 PDF 올리기(브라우저 pdf.js → WebP 장 그림 + 글자 층 + 작은 표지) · 같은 PDF 다시 = "이미 있다" · 찾기 · 장 고르기 → 넣기 ·
//     범위 넣기 · 이름 고치기 · 지우기(확인창) · 검토자는 보기만 · 봇은 넣기만 · 손가락 기기 44px · 휴대폰은 화면 전체 · 화면 사진
// 배포판·스테이징에는 돌리지 않는다(스스로 띄운 localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8791);
const CDP = Number(process.env.E2E_CDP_PORT || 9339);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b) => hex(await crypto.subtle.digest("SHA-256", b));
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-library-"));
const persist = join(work, "wrangler-state");
const shots = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(shots, { recursive: true });
const measured = {};   // 행 쓰기·읽기 실측(무료 플랜 계산용) — 끝에 JSON으로 찍는다

// ── 합성 그림(PNG) ────────────────────────────────────────────────────────────
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function png(seed, w = 480, h = 270) {
  const raw = new Uint8Array((w * 3 + 1) * h);
  const [r0, g0, b0] = [(seed * 67) % 256, (seed * 131 + 40) % 256, (seed * 29 + 90) % 256];
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const band = ((x >> 5) + (y >> 5) + seed) % 2 ? 40 : 0;
      raw[row + 1 + x * 3] = (r0 + (x * 120) / w + band) & 255;
      raw[row + 2 + x * 3] = (g0 + (y * 120) / h) & 255;
      raw[row + 3 + x * 3] = (b0 + band) & 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})), w: Number(res.headers.get("x-lyra-rows-written") ?? NaN), r: Number(res.headers.get("x-lyra-rows-read") ?? NaN) };
}
let rpcId = 0;
async function rpc(who, method, params = {}) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(who),
    "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) };
  const body = { jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "lyra-e2e-library", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } };
  const text = await (await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) })).text();
  return text.startsWith("event:") || text.startsWith("data:") ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : JSON.parse(text);
}
// 셸·옮기기 도구와 같은 길: 주소 받기 → PUT → 항목 만들기
async function libItem(who, meta, blobs) {
  const pages = await Promise.all(blobs.map(async (b) => ({ sha256: await sha(b), bytes: b.length, ext: "png", b })));
  const prep = await api(who, "prepare_library_upload", { pages: pages.map(({ b, ...p }) => p) });
  if (prep.status !== 200) return { prep };
  let puts = 0;
  for (const [i, p] of prep.body.pages.entries()) {
    if (p.already) continue;
    const r = await fetch(p.put_url, { method: "PUT", headers: { "content-type": p.content_type }, body: pages[i].b });
    if (!r.ok) throw new Error(`PUT ${r.status} ${await r.text()}`);
    puts++;
  }
  const made = await api(who, "create_library_item", { ...meta, pages: prep.body.pages.map((p) => ({ key: p.key, bytes: p.bytes })) });
  return { prep, puts, made };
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
async function stop() {
  chrome?.kill();
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  Bun.spawnSync(["pkill", "-f", `persist-to ${persist}`]);
}

// ── 헤드리스 크롬(CDP) ────────────────────────────────────────────────────────
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
const DEVICES = {
  desktop: { name: "데스크톱 1440×900", w: 1440, h: 900, dpr: 1, touch: false },
  ipad: { name: "아이패드 세로 820×1180", w: 820, h: 1180, dpr: 2, touch: true },
  phone: { name: "휴대폰 390×844", w: 390, h: 844, dpr: 3, touch: true, phone: true },
};
let browser = null;
async function openPage(d, url, who) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  if (who) await c.send("Network.setExtraHTTPHeaders", { headers: as(who) });
  const errors = [], dialogs = [], dlg = { accept: true };
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") { dialogs.push(m.params.message); c.send("Page.handleJavaScriptDialog", { accept: dlg.accept }); }
  });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (name) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(join(shots, name), Buffer.from(r.result.data, "base64")); };
  const tapAt = async (x, y) => {
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const clickAt = async (x, y) => { for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
  const box = (sel, nth = 0) => ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height, top: b.top, left: b.left, right: b.right, bottom: b.bottom }; })()`);
  const press = async (sel, nth = 0) => {
    // 스크롤 상자 안이면 먼저 보이게
    await ev(`document.querySelectorAll(${JSON.stringify(sel)})[${nth}]?.scrollIntoView({ block: "center" })`);
    await sleep(120);
    const p = await box(sel, nth);
    if (!p) throw new Error(`없음: ${sel}`);
    if (d.touch) await tapAt(p.x, p.y); else await clickAt(p.x, p.y);
    await sleep(350);
  };
  const setFile = async (selector, paths) => {
    const doc = await c.send("DOM.getDocument", {});
    const q = await c.send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector });
    await c.send("DOM.setFileInputFiles", { nodeId: q.result.nodeId, files: paths });
  };
  const close = async () => { c.close(); await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId }); };
  return { ev, shot, press, box, setFile, tapAt, errors, dialogs, dlg, send: c.send, close };
}
const waitFor = async (fn, ms = 15000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn().catch(() => false)) return true; await sleep(150); } return false; };
const pickService = (P, S) => P.ev(`(async () => { const sel = document.getElementById('service-select'); sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 1500)); return sel.value; })()`);
const cloudReady = (P) => waitFor(() => P.ev(`document.body.classList.contains('cloud') && !document.getElementById('clib-btn').hidden`));
async function openLib(P) {
  await P.press("#menu-add-btn");
  await P.press("#clib-btn");
  return waitFor(() => P.ev(`!document.getElementById('clib-modal').hidden && document.querySelectorAll('#clib-grid .clib-card').length > 0`));
}
const imgsLoaded = (P, sel) => waitFor(() => P.ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((i) => i.getBoundingClientRect().top < innerHeight).every((i) => i.complete && i.naturalWidth > 0)`), 8000);

// 합성 PDF — 크롬이 그린다(한글 글자 층이 실제로 들어간 16:9 세 쪽)
async function makePdf(file, pages) {
  const P = await openPage(DEVICES.desktop, "about:blank");
  const html = "<!doctype html><meta charset=utf-8><style>@page{size:1280px 720px;margin:0}html,body{margin:0}" +
    "section{width:1280px;height:720px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;" +
    "font-family:'Apple SD Gothic Neo','Noto Sans KR',sans-serif;break-inside:avoid}section+section{break-before:page}" +
    "b{font-size:72px}p{font-size:44px;margin:18px 0 0}</style>" +
    pages.map(([t, l], i) => `<section style="background:hsl(${i * 80 + 200},45%,24%)"><b>${t}</b><p>${l}</p></section>`).join("");
  await P.send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(html) });
  await sleep(900);
  const r = await P.send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
  writeFileSync(file, Buffer.from(r.result.data, "base64"));
  await P.close();
}

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");

  // ══ 도구 길 ══════════════════════════════════════════════════════════════════
  const empty = await api(RV, "search_library", { categories: true });
  check("빈 라이브러리: 검토자도 찾을 수 있다 · 기본 분류 3개(0개)", empty.status === 200 && empty.body.items.length === 0 && empty.body.categories.map((c) => c.count).join() === "0,0,0");
  for (const [who, label] of [[RV, "검토자"], [BOT, "자동화 봇"]]) {
    const r = await api(who, "prepare_library_upload", { pages: [{ sha256: "a".repeat(64), bytes: 10, ext: "png" }] });
    check(`${label}는 올릴 주소를 못 받는다(403)`, r.status === 403 && r.body.code === "FORBIDDEN", `${r.status} ${r.body.code}`);
  }
  const A = [png(11), png(12), png(13), png(14)];
  const a = await libItem(ED, { title: "합성 새벽 별 노래", category: "찬양", tags: ["새벽", "합성"], text: "고요한 새벽에 별빛이 내린다\n합성 가사 둘째 줄", source_sha256: "1".repeat(64), source_name: "합성-새벽.pdf" }, A);
  measured.prepare_4 = { w: a.prep.w, r: a.prep.r };
  measured.create_4 = { w: a.made.w, r: a.made.r };
  check("주소 받기 = 행 쓰기 0 · relay 절대 주소 4개", a.prep.status === 200 && a.prep.w === 0 && a.prep.body.pages.every((p) => !p.already && p.put_url.startsWith(`${BASE}/api/upload-relay?`)), `w=${a.prep.w}`);
  check("편집자가 4장 항목을 만든다", a.made.status === 200 && a.made.body.item?.page_count === 4 && a.puts === 4, `${a.made.status} 행 쓰기 ${a.made.w} · 읽기 ${a.made.r}`);
  const itemA = a.made.body.item;
  const again = await libItem(ED, { title: "다른 이름", source_sha256: "1".repeat(64) }, A);
  check("같은 그림은 already · 같은 원본은 새로 만들지 않는다", again.prep.body.pages.every((p) => p.already) && again.puts === 0 && again.made.body.already === true && again.made.body.item.id === itemA.id, `행 쓰기 ${again.made.w}`);
  const src = await api(ED, "prepare_library_upload", { source_sha256: "1".repeat(64) });
  check("원본 sha256만 물으면 있는 항목을 알려 준다(그리기 전에)", src.status === 200 && src.body.existing?.id === itemA.id && src.w === 0);
  const B = [png(21), png(22)];
  const b = await libItem(ED, { title: "509장 합성 찬송", category: "찬송가", tags: ["새찬송가"], text: "은혜로운 합성 아침 찬송" }, B);
  check("두 번째 항목(찬송가 2장)", b.made.status === 200 && b.made.body.item?.page_count === 2, `${b.made.status} 행 쓰기 ${b.made.w} ${b.made.body.error || ""}`);
  measured.create_2 = { w: b.made.w, r: b.made.r };
  const itemB = b.made.body.item;
  const bigA = await libItem(ED, { title: "합성 큰 항목", category: "기타" }, Array.from({ length: 30 }, (_, i) => png(100 + i, 160, 90)));
  measured.create_30 = { w: bigA.made.w, r: bigA.made.r };
  check("30장 항목 — 행 쓰기 실측", bigA.made.status === 200 && bigA.made.body.item.page_count === 30, `행 쓰기 ${bigA.made.w} · 읽기 ${bigA.made.r}`);

  // 찾기(workerd SQLite) — trigram 3글자 이상, instr 1~2글자
  const ids = async (q, extra = {}) => { const r = await api(RV, "search_library", { query: q, ...extra }); measured[`search:${q}`] = r.r; return r.body.items?.map((x) => x.id) ?? r.body; };
  check("세 글자 이상(trigram) — 본문 '별빛이'", JSON.stringify(await ids("별빛이")) === JSON.stringify([itemA.id]));
  check("두 글자(instr) — '은혜'", JSON.stringify(await ids("은혜")) === JSON.stringify([itemB.id]));
  check("숫자 '509' · 태그 '새찬송가'", JSON.stringify(await ids("509")) === JSON.stringify([itemB.id]) && JSON.stringify(await ids("새찬송가")) === JSON.stringify([itemB.id]));
  check("여러 낱말 = 모두(AND)", JSON.stringify(await ids("새벽 노래")) === JSON.stringify([itemA.id]) && (await ids("새벽 509")).length === 0);
  check("NFD로 찾아도(맥 파일 이름)", JSON.stringify(await ids("별빛이".normalize("NFD"))) === JSON.stringify([itemA.id]));
  const longQ = "고요한 새벽에 별빛이 내린다 합성 가사 둘째";
  check("50바이트 넘는 검색어(LIKE 한도 없음)", new TextEncoder().encode(longQ).length > 50 && JSON.stringify(await ids(longQ)) === JSON.stringify([itemA.id]));
  check("분류 거르기", JSON.stringify(await ids("", { category: "찬송가" })) === JSON.stringify([itemB.id]));
  const browse = await api(RV, "search_library", { categories: true });
  check("둘러보기 = 분류·이름순 · 분류 수", browse.body.items.map((x) => x.category).join() === "기타,찬송가,찬양" &&
    browse.body.categories.find((c) => c.category === "찬양").count === 1, JSON.stringify(browse.body.categories));
  measured.search_browse_r = browse.r;

  // 예배에 넣기 — 봇(자동화)도 된다 · 검토자는 못 한다
  const S = (await api(ED, "create_service", { title: "합성 라이브러리 예배", date: "2030-04-07", worship_part: "1부" })).body.service_id;
  const txt = (t) => [{ type: "text", text: t, x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 6 }];
  const s0 = (await api(ED, "add_slide", { service_id: S, elements: txt("합성 첫 장") })).body.slide_id;
  const s1 = (await api(ED, "add_slide", { service_id: S, elements: txt("합성 둘째 장") })).body.slide_id;
  const add = await api(BOT, "add_library_slides", { service_id: S, item_id: itemA.id, from: 2, to: 3, position: 1 });
  measured.add_2 = { w: add.w, r: add.r };
  const order = (await api(ED, "get_service", { service_id: S })).body.slides;
  check("봇이 2~3장을 첫 장 다음에 넣는다(그림 주소 그대로)", add.status === 200 && add.body.slide_ids.length === 2 && order.map((x) => x.id).join() === [s0, ...add.body.slide_ids, s1].join() &&
    order[1].elements[0].url === `/uploads/${itemA.pages[1].key}` && order[2].elements[0].url === `/uploads/${itemA.pages[2].key}`, `행 쓰기 ${add.w}`);
  const all30 = await api(ED, "add_library_slides", { service_id: S, item_id: bigA.made.body.item.id });
  measured.add_30 = { w: all30.w, r: all30.r };
  check("30장 전부 맨 끝에 넣기 — 행 쓰기 실측", all30.status === 200 && all30.body.slide_ids.length === 30, `행 쓰기 ${all30.w}`);
  const rvAdd = await api(RV, "add_library_slides", { service_id: S, item_id: itemA.id });
  check("검토자는 넣지 못한다(403)", rvAdd.status === 403);
  const botUpd = await api(BOT, "update_library_item", { item_id: itemA.id, title: "봇" });
  const botDel = await api(BOT, "delete_library_item", { item_id: itemA.id });
  check("봇은 고치기·지우기를 못 한다(403)", botUpd.status === 403 && botDel.status === 403);

  // 원격 MCP — 찾기·보기·넣기만
  const names = async (who) => ((await rpc(who, "tools/list")).result?.tools ?? []).map((t) => t.name).filter((n) => /library/.test(n)).sort();
  const botNames = await names(BOT), rvNames = await names(RV);
  check("원격 MCP(봇): search_library · get_library_item · add_library_slides만", botNames.join() === "add_library_slides,get_library_item,search_library", botNames.join());
  check("원격 MCP(검토자): 찾기·보기만", rvNames.join() === "get_library_item,search_library", rvNames.join());
  const mcpSearch = await rpc(BOT, "tools/call", { name: "search_library", arguments: { query: "509" } });
  check("원격 MCP로 찾기", !mcpSearch.result?.isError && JSON.parse(mcpSearch.result.content[0].text).items[0].id === itemB.id);

  // 보기 링크 — 넣은 장의 그림만 연다(라이브러리에만 있는 그림은 404)
  const vl = await api(ED, "create_view_link", { service_id: S });
  const tok = (vl.body.url || "").split("/v/")[1];
  const shaOf = (k) => k.split(".")[0];
  const m = (k) => fetch(`${BASE}/v/${tok}/m/${shaOf(k)}.png`, { redirect: "manual" }).then((r) => r.status);
  const inPage = await m(itemA.pages[1].key), libOnly = await m(itemA.pages[0].key);
  check("보기 링크: 넣은 장 그림 200 · 라이브러리에만 있는 그림 404", inPage === 200 && libOnly === 404, `${inPage} / ${libOnly}`);
  check("로그인 없이 라이브러리 도구 = 막힘", (await fetch(`${BASE}/v/${tok}/data`)).ok && (await fetch(`${BASE}/v/${tok}/api/tools/search_library`, { method: "POST" })).status >= 400);

  // ══ 편집기 ════════════════════════════════════════════════════════════════════
  const ver = await (async () => {
    chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
    for (let i = 0; i < 40; i++) { try { return await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); } catch { await sleep(250); } }
  })();
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;
  const pdf = join(work, "synthetic-dawn-star.pdf");
  await makePdf(pdf, [["합성 새벽 별 노래", "1절 · 고요한 새벽에 별빛이 내린다"], ["합성 새벽 별 노래", "후렴 · 빛나는 합성 아침이 온다"], ["합성 새벽 별 노래", "2절 · 노래하는 별 사이로"]]);
  check("합성 PDF 3쪽(크롬이 그림)", readFileSync(pdf).length > 1000);

  // ── 데스크톱: 올리기 · 다시 올리기 · 찾기 · 장 골라 넣기 · 범위 넣기 ──
  const D = await openPage(DEVICES.desktop, `${BASE}/editor/?service=${S}`, ED);
  await cloudReady(D);
  await pickService(D, S);
  // 첫 장을 골라 둔다(넣을 자리 = 그 다음)
  await D.ev(`document.querySelectorAll('#slide-list .slide-row')[0]?.click()`);
  check("데스크톱: ＋추가 → 📚 PPT 라이브러리(목록 3개)", await openLib(D), String(await D.ev(`document.querySelectorAll('#clib-grid .clib-card').length`)));
  await imgsLoaded(D, "#clib-grid .clib-cover");
  await D.shot("desktop-1-grid.png");
  check("편집자에게 ＋ 새 항목이 보인다", await D.ev(`!document.getElementById('clib-new').hidden`));
  await D.press("#clib-new");
  await D.setFile("#clib-file", [pdf]);
  await waitFor(() => D.ev(`document.getElementById('clib-up-title').value !== ''`), 4000);
  const autoTitle = await D.ev(`document.getElementById('clib-up-title').value`);
  check("파일을 고르면 제목 칸이 채워진다", autoTitle === "synthetic-dawn-star", autoTitle);
  await D.ev(`(() => { document.getElementById('clib-up-title').value = '합성 새벽 별 노래(PDF)'; document.getElementById('clib-up-tags').value = '새벽, 합성'; return true; })()`);
  await D.shot("desktop-2-upload.png");
  await D.press("#clib-up-go");
  const upOk = await waitFor(() => D.ev(`document.getElementById('busy').hidden && !document.getElementById('clib-item').hidden && document.querySelectorAll('#clib-pages .clib-page').length === 3`), 60000);
  const upMsg = await D.ev(`document.getElementById('clib-up-msg').textContent`);
  check("PDF 올리기 → 3장 항목이 열린다", upOk, upMsg);
  const pdfItem = (await api(ED, "search_library", { query: "(PDF)" })).body.items[0];
  const pdfFull = pdfItem && (await api(ED, "get_library_item", { item_id: pdfItem.id })).body.item;
  check("PDF 글자 층이 검색용 글자로(text_source pdf · 띄어쓰기 · 쪽마다 줄)", pdfFull?.text_source === "pdf" && /고요한 새벽에 별빛이/.test(pdfFull?.text || "") && /빛나는 합성 아침/.test(pdfFull?.text || ""), (pdfFull?.text || "").slice(0, 60).replace(/\n/g, " / "));
  check("장 그림 = WebP 1920×1080 · 표지는 따로 작게", pdfFull?.pages.every((p) => /\.webp$/.test(p.key) && p.width === 1920 && p.height === 1080) && pdfFull.cover_url !== pdfFull.pages[0].url,
    `${pdfFull?.pages.map((p) => `${p.width}×${p.height}·${Math.round(p.bytes / 1024)}KB`).join(" ")}`);
  const coverBytes = pdfFull ? Number((await fetch(BASE + pdfFull.cover_url, { headers: as(ED) })).headers.get("content-length")) : 0;
  check("표지 그림 < 첫 장 그림", coverBytes > 0 && coverBytes < pdfFull.pages[0].bytes, `${Math.round(coverBytes / 1024)}KB`);
  check("PDF 글자로 찾힌다('별 사이로')", JSON.stringify(await ids("별 사이로")) === JSON.stringify([pdfItem?.id]));
  await imgsLoaded(D, "#clib-pages img");
  await D.shot("desktop-3-item.png");
  // 같은 PDF 다시 → 이미 있다
  await D.press("#clib-back");
  await D.press("#clib-new");
  await D.setFile("#clib-file", [pdf]);
  await sleep(400);
  const before = (await api(ED, "search_library", {})).body.items.length;
  await D.press("#clib-up-go");
  await waitFor(() => D.ev(`document.getElementById('busy').hidden && !document.getElementById('clib-item').hidden`), 30000);
  const toastTxt = await D.ev(`document.getElementById('toast')?.textContent || ''`);
  check("같은 PDF 다시 = '이미 라이브러리에 있는 파일' · 새 항목 없음", /이미 라이브러리에 있는/.test(toastTxt) && (await api(ED, "search_library", {})).body.items.length === before, toastTxt);
  // 찾기 → 열기 → 3장만 골라 넣기
  await D.press("#clib-back");
  await D.ev(`(() => { const q = document.getElementById('clib-query'); q.value = '빛나는 후렴'; q.dispatchEvent(new Event('input')); return true; })()`);
  await waitFor(() => D.ev(`document.querySelectorAll('#clib-grid .clib-card').length === 1`), 5000);
  check("찾기: '빛나는 후렴'(PDF 글자 층 — trigram + instr) → 1개", await D.ev(`document.querySelectorAll('#clib-grid .clib-card').length`) === 1);
  await D.shot("desktop-4-search.png");
  await D.press("#clib-grid .clib-card");
  await waitFor(() => D.ev(`!document.getElementById('clib-item').hidden`));
  await D.press("#clib-pages .clib-page", 2);
  const addLabel = await D.ev(`document.getElementById('clib-add').textContent`);
  check("장을 누르면 고른 장만('고른 1장 넣기')", /고른 1장/.test(addLabel), addLabel);
  await D.shot("desktop-5-pick.png");
  const n0 = (await api(ED, "get_service", { service_id: S })).body.slides.length;
  await D.press("#clib-add");
  await waitFor(() => D.ev(`document.getElementById('clib-modal').hidden`), 10000);
  const svc1 = (await api(ED, "get_service", { service_id: S })).body.slides;
  check("넣으면 창이 닫히고 첫 장 다음에 3쪽 그림 한 장", svc1.length === n0 + 1 && svc1[1].elements[0].url === pdfFull.pages[2].url, `${n0} → ${svc1.length}`);
  check("넣은 장이 골라져 있다", await D.ev(`document.querySelector('#slide-list .slide-row.primary .num')?.textContent`) === "2");
  await D.shot("desktop-6-inserted.png");
  // 범위 넣기 1~2장
  await openLib(D);
  await D.press("#clib-grid .clib-card");   // 둘러보기 첫 카드(검색어는 남아 있다)
  await waitFor(() => D.ev(`!document.getElementById('clib-item').hidden`));
  await D.ev(`(() => { const f = document.getElementById('clib-from'), t = document.getElementById('clib-to'); f.value = 1; t.value = 2; t.dispatchEvent(new Event('input')); return document.getElementById('clib-add').textContent; })()`);
  await D.press("#clib-add");
  await waitFor(() => D.ev(`document.getElementById('clib-modal').hidden`), 10000);
  const svc2 = (await api(ED, "get_service", { service_id: S })).body.slides;
  check("범위 1~2장 넣기 → 지금 장(2번) 다음에 두 장", svc2.length === svc1.length + 2 && svc2[2].elements[0].url === pdfFull.pages[0].url && svc2[3].elements[0].url === pdfFull.pages[1].url);
  check("데스크톱: 페이지 오류 없음", D.errors.length === 0, D.errors.join(" | ").slice(0, 200));
  await D.close();

  // ── 아이패드(손가락): 목록 · 항목 · 44px · 장 탭으로 고르기 ──
  const I = await openPage(DEVICES.ipad, `${BASE}/editor/?service=${S}`, ED);
  await cloudReady(I);
  await pickService(I, S);
  check("아이패드: 라이브러리 열림", await openLib(I));
  await imgsLoaded(I, "#clib-grid .clib-cover");
  const ig = await I.ev(`(() => { const m = document.querySelector('#clib-modal .modal').getBoundingClientRect(); const cols = getComputedStyle(document.getElementById('clib-grid')).gridTemplateColumns.split(' ').length;
    const chip = document.querySelector('.clib-chip').getBoundingClientRect().height; const close = document.getElementById('clib-close').getBoundingClientRect().height; return { w: Math.round(m.width), cols, chip, close }; })()`);
  check("아이패드: 창 너비 · 열 4개 이상 · 분류 칩 40px · 닫기 44px", ig.w <= 820 && ig.cols >= 4 && ig.chip >= 40 && ig.close >= 44, JSON.stringify(ig));
  await I.shot("ipad-1-grid.png");
  await I.press("#clib-grid .clib-card", 1);
  await waitFor(() => I.ev(`!document.getElementById('clib-item').hidden`));
  await imgsLoaded(I, "#clib-pages img");
  await I.press("#clib-pages .clib-page", 0);
  await I.press("#clib-pages .clib-page", 1);
  const ia = await I.ev(`({ label: document.getElementById('clib-add').textContent, h: document.getElementById('clib-add').getBoundingClientRect().height, on: document.querySelectorAll('#clib-pages .clib-page.on').length })`);
  check("아이패드: 장 두 개 탭 → '고른 2장' · 넣기 단추 44px", ia.on === 2 && /고른 2장/.test(ia.label) && ia.h >= 44, JSON.stringify(ia));
  await I.shot("ipad-2-item.png");
  check("아이패드: 페이지 오류 없음", I.errors.length === 0, I.errors.join(" | ").slice(0, 200));
  await I.close();

  // ── 휴대폰(손가락): 화면 전체 · 2열 · 이름 고치기 · 지우기 ──
  const P = await openPage(DEVICES.phone, `${BASE}/editor/?service=${S}`, ED);
  await cloudReady(P);
  await pickService(P, S);
  check("휴대폰: ＋추가 → 📚", await openLib(P));
  await imgsLoaded(P, "#clib-grid .clib-cover");
  const pg = await P.ev(`(() => { const m = document.querySelector('#clib-modal .modal').getBoundingClientRect(); const cols = getComputedStyle(document.getElementById('clib-grid')).gridTemplateColumns.split(' ').length;
    const sw = document.documentElement.scrollWidth; const head = [...document.querySelectorAll('#clib-modal .modal-head button:not([hidden])')].map((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.height)]; });
    return { w: Math.round(m.width), h: Math.round(m.height), cols, sw, head }; })()`);
  check("휴대폰: 화면 전체 · 2열 · 옆으로 넘치지 않음 · 머리 단추 44px 화면 안", pg.w === 390 && pg.h === 844 && pg.cols === 2 && pg.sw <= 390 && pg.head.every(([r, h]) => r <= 390 && h >= 44), JSON.stringify(pg));
  await P.shot("phone-1-grid.png");
  await P.press("#clib-grid .clib-card", 0);
  await waitFor(() => P.ev(`!document.getElementById('clib-item').hidden`));
  await imgsLoaded(P, "#clib-pages img");
  await P.shot("phone-2-item.png");
  const target = await P.ev(`document.getElementById('clib-title').textContent`);
  await P.press("#clib-edit > summary");
  await P.ev(`(() => { document.getElementById('clib-ed-title').value = ${JSON.stringify("합성 이름 고침")}; return true; })()`);
  await P.shot("phone-3-edit.png");
  await P.press("#clib-ed-save");
  await waitFor(() => P.ev(`document.getElementById('clib-title').textContent === '합성 이름 고침'`), 5000);
  check("휴대폰: 이름 고치기 저장", (await api(ED, "search_library", { query: "이름 고침" })).body.items.length === 1, `${target} → 합성 이름 고침`);
  check("휴대폰: 저장하면 고치기 칸이 접힌다", await P.ev(`!document.getElementById('clib-edit').open`));
  await P.press("#clib-edit > summary");
  P.dlg.accept = false;
  await P.press("#clib-delete");
  const stillThere = (await api(ED, "search_library", { query: "이름 고침" })).body.items.length === 1;
  P.dlg.accept = true;
  await P.press("#clib-delete");
  await waitFor(() => P.ev(`!document.getElementById('clib-browse').hidden`), 5000);
  const gone = (await api(ED, "search_library", { query: "이름 고침" })).body.items.length === 0;
  check("휴대폰: 지우기 — 취소하면 그대로 · 확인하면 사라진다(확인창 문장)", stillThere && gone && /이미 예배에 넣은 장은 그대로/.test(P.dialogs[0] || ""), (P.dialogs[0] || "").split("\n")[0]);
  await P.press("#clib-new");
  await P.shot("phone-4-upload.png");
  const upGeo = await P.ev(`(() => { const r = document.getElementById('clib-up-go').getBoundingClientRect(); const t = document.getElementById('clib-up-title').getBoundingClientRect(); return { btn: Math.round(r.height), title: Math.round(t.width), fs: getComputedStyle(document.getElementById('clib-up-title')).fontSize }; })()`);
  check("휴대폰: 올리기 칸 — 입력칸 16px(사파리 확대 방지) · 단추 44px", upGeo.fs === "16px" && upGeo.btn >= 44 && upGeo.title >= 300, JSON.stringify(upGeo));
  check("휴대폰: 페이지 오류 없음", P.errors.length === 0, P.errors.join(" | ").slice(0, 200));
  await P.close();

  // ── 검토자: 보기만 ──
  const R = await openPage(DEVICES.desktop, `${BASE}/editor/?service=${S}`, RV);
  await cloudReady(R);
  await pickService(R, S);
  check("검토자: 라이브러리를 열어 볼 수 있다", await openLib(R));
  check("검토자: ＋ 새 항목 없음", await R.ev(`document.getElementById('clib-new').hidden`));
  await R.press("#clib-grid .clib-card", 0);
  await waitFor(() => R.ev(`!document.getElementById('clib-item').hidden`));
  const rv = await R.ev(`({ off: document.getElementById('clib-insert').classList.contains('off'), addShown: getComputedStyle(document.getElementById('clib-add')).display !== 'none', edit: document.getElementById('clib-edit').hidden, where: document.getElementById('clib-where').textContent })`);
  check("검토자: 넣기·고치기 없음 · '보기만' 안내", rv.off && !rv.addShown && rv.edit && /검토자는 보기만/.test(rv.where), JSON.stringify(rv));
  await imgsLoaded(R, "#clib-pages img");
  await R.shot("reviewer-item.png");
  await R.close();

  // ── 봇(자동화): 넣기만 ──
  const Bt = await openPage(DEVICES.desktop, `${BASE}/editor/?service=${S}`, BOT);
  await cloudReady(Bt);
  await pickService(Bt, S);
  await openLib(Bt);
  await Bt.press("#clib-grid .clib-card", 0);
  await waitFor(() => Bt.ev(`!document.getElementById('clib-item').hidden`));
  const bt = await Bt.ev(`({ newHidden: document.getElementById('clib-new').hidden, off: document.getElementById('clib-insert').classList.contains('off'), edit: document.getElementById('clib-edit').hidden })`);
  check("봇: 넣기는 되고 올리기·고치기는 없다", bt.newHidden && !bt.off && bt.edit, JSON.stringify(bt));
  await Bt.close();
} catch (e) {
  console.error(e);
  check("예외 없이 끝까지", false, e.message);
} finally {
  await stop();
}
console.log("\n실측(행):", JSON.stringify(measured));
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과 · 화면 사진: ${shots}`);
process.exit(bad.length ? 1 : 0);
