#!/usr/bin/env bun
// 기록 탭(바꾼 기록 · 되돌리기 — 2026-12-18 오너 결정 C안) — 로컬 wrangler dev + 헤드리스 크롬. 합성 데이터만(example.org).
//   bun run cloud/test/e2e-history.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8800 · CDP 9350 · 임시 저장 폴더)
//
// 보는 것(데스크톱 1440 · 아이패드 820 · 휴대폰 390):
//   · 오른쪽 패널 탭 [속성 | 사운드 | 기록] — 편집자에게만(검토자에게는 탭 없음 · 서버도 403)
//   · 날짜 머리 · 묶음 줄(같은 사람·같은 장·5분 안 → "3번 고침 · 묶음", 처음 글 → 마지막 글) · AI 배지 · 주보 자동화 · 지운 장
//   · 거르기(전체 / 이 장만 / 사람 / AI·자동화) · 줄을 누르면 그 장(휴대폰은 편집 화면) · 손가락 기기 44px · 패널 안
//   · 슬라이드 속성의 "마지막 수정 … · 이 장 기록 ›"
//   · 이 때로 되돌리기(앱 안 창 — 전/뒤/지금) → 되돌림 줄 · 창이 떠 있는 사이 남이 고치면 거절(분명한 알림)
//   · 되살리기(지운 장 → 원래 자리) · 스냅샷 목록 → 새 예배로 되살리기(지금 예배는 그대로)
//   · 이 예배를 발표 중이면 되돌리기 전에 위험 확인(빨간 단추 · 첫 포커스 [취소])
//   · 발표 화면(출력)에 기록이 없다 · 기본 대화상자 없음 · 페이지 오류 없음
// 배포판에는 절대 돌리지 않는다(localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs, answerDialog } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8800);
const CDP = Number(process.env.E2E_CDP_PORT || 9350);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-history-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(SHOTS, { recursive: true });
const persist = join(work, "wrangler-state");
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(100); } return false; };

const hdr = (who) => (who === BOT ? { "x-lyra-dev-bot": BOT } : { "x-lyra-dev-user": who });
async function call(tool, args = {}, who = AD) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, ...hdr(who) }, body: JSON.stringify(args) });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, rows: { read: Number(res.headers.get("x-lyra-rows-read")), written: Number(res.headers.get("x-lyra-rows-written")) } };
}
async function api(tool, args = {}, who = AD) {
  const r = await call(tool, args, who);
  if (r.status !== 200) throw new Error(`${tool} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
let rpcId = 0;
async function mcpTool(who, name, args) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...hdr(who),
    "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": name };
  const body = { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args, _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "claude-ai", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } };
  const res = await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  return res.status;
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
async function openPage(d, url, who = ED) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Network.enable");
  await c.send("Network.setExtraHTTPHeaders", { headers: hdr(who) });
  await c.send("Runtime.enable"); await c.send("Page.enable");
  const errors = [], dialogs = [], dlg = { accept: true, manual: true }, native = [];
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Page.javascriptDialogOpening") { native.push(m.params.message); c.send("Page.handleJavaScriptDialog", { accept: false }); }
  });
  await wireDialogs(c, dialogs, dlg);
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (name) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); const f = join(SHOTS, name); await Bun.write(f, Buffer.from(r.result.data, "base64")); console.log(`   📷 ${f}`); return f; };
  const tapAt = async (x, y) => {
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const clickAt = async (x, y) => {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  const press = async (sel) => {
    await ev(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "nearest" })`);
    const b = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!b) throw new Error(`없음: ${sel}`);
    if (d.touch) await tapAt(b.x, b.y); else await clickAt(b.x, b.y);
    await sleep(250);
  };
  const openDialog = () => ev(`(() => { const d = document.querySelector('dialog.lyra-dialog[open]'); if (!d) return null; return { title: d.querySelector('.ld-title')?.textContent || '', msg: d.querySelector('.ld-msg')?.textContent || '', danger: d.classList.contains('danger'), focus: document.activeElement?.dataset?.act || document.activeElement?.textContent || null }; })()`);
  const answer = (accept) => ev(answerDialog(accept));
  return { c, ev, shot, press, errors, dialogs, dlg, native, openDialog, answer, close: () => browser.send("Target.closeTarget", { targetId }) };
}

const DESKTOP = { tag: "desktop-1440", name: "데스크톱 1440×900", w: 1440, h: 900, dpr: 1, touch: false };
const DEVICES = [
  { tag: "ipad-820", name: "아이패드 세로 820×1180", w: 820, h: 1180, dpr: 2, touch: true },
  { tag: "phone-390", name: "휴대폰 390×844", w: 390, h: 844, dpr: 3, touch: true, phone: true },
  DESKTOP,   // 되돌리기·되살리기·스냅샷(바꾸는 시험)은 데스크톱에서 — 마지막에
];
const txt = (t, extra = {}) => ({ type: "text", text: t, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff", ...extra });
const cost = [];

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  if (mem.exitCode) throw new Error("멤버 등록 실패 " + mem.stderr.toString().slice(-200));

  // ── 합성 예배 + 여러 사람의 고침 ─────────────────────────────────────────
  const S = (await api("create_service", { title: "합성 주일 예배", date: "2030-12-22", worship_part: "1부" }, AD)).service_id;
  const ids = [];
  for (let i = 0; i < 12; i++) ids.push((await api("add_slide", { service_id: S, background: { type: "color", value: `hsl(${220 + i * 3},35%,18%)` }, elements: [txt(`합성 가사 ${i + 1}째 줄`)] }, AD)).slide_id);
  // 편집자: 4번 장 글자를 세 번(5분 안 → 묶음) — 무료 플랜 비용도 잰다
  let rev = 1;
  for (const t of ["합성 가사 넷째 줄", "합성 가사 넷째 줄 고침", "합성 가사 넷째 줄 다시 고침"]) {
    const r = await call("set_slide_elements", { slide_id: ids[3], elements: [txt(t)], base_rev: rev }, ED);
    cost.push({ tool: "set_slide_elements", ...r.rows });
    rev = r.body.rev;
  }
  const bg = await call("set_slide_background", { slide_ids: ids.slice(4, 8), background: { type: "color", value: "#203040" } }, ED);
  cost.push({ tool: "set_slide_background(4장)", ...bg.rows });
  const mcpStatus = await mcpTool(ED, "set_slide_hidden", { slide_id: ids[10], hidden: true });   // AI(원격 MCP)
  await api("set_slide_hidden", { slide_id: ids[9], hidden: true }, BOT);                          // 주보 자동화(서비스 토큰)
  const del = await call("remove_slide", { slide_id: ids[8] }, ED);
  cost.push({ tool: "remove_slide", ...del.rows });
  check("원격 MCP 쓰기(AI 줄 만들기)", mcpStatus === 200, String(mcpStatus));
  const log = await api("list_edit_log", { service_id: S }, ED);
  check("서버: 고침마다 한 줄(편집자 3 + 배경 + AI + 자동화 + 지움 + 예배·장 만들기 13)", log.entries.length === 20, `${log.entries.length}줄 · ${log.entries.map((e) => e.tool).join(",")}`);
  const lr = await call("list_edit_log", { service_id: S }, ED);
  cost.push({ tool: "list_edit_log(19줄)", ...lr.rows });
  check("검토자·자동화 봇은 기록을 못 읽는다(403)", (await call("list_edit_log", { service_id: S }, RV)).status === 403 && (await call("list_edit_log", { service_id: S }, BOT)).status === 403);
  check("검토자는 되돌리기도 못 한다(403)", (await call("restore_slide_version", { service_id: S, slide_id: ids[3], rev: 1, base_rev: rev }, RV)).status === 403);
  const EDITOR = `${BASE}/editor/?service=${S}`;

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  const openHistory = async (P, d) => {
    if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]');
    else if (d.touch && !(await P.ev(`document.body.classList.contains('props-open')`))) await P.press("#props-toggle");
    await P.press("#ptab-history");
    await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length > 0`));
    await sleep(300);
  };

  for (const d of DEVICES) {
    console.log(`\n── ${d.name}`);
    const P = await openPage(d, EDITOR);
    await waitFor(() => P.ev(`document.querySelectorAll('.slide-row').length === 11`), 15000);
    await sleep(600);
    check("탭 = [속성 | 사운드 | 기록]", await P.ev(`[...document.querySelectorAll('.panel-tab')].filter((b) => !b.hidden).map((b) => b.textContent.trim().replace(/\\d+$/, '')).join('|') === '속성|사운드|기록'`));

    // 슬라이드 속성의 "마지막 수정 … · 이 장 기록 ›"(4번 장)
    await P.ev(`document.querySelector('.slide-row[data-id="${ids[3]}"]')?.click()`);
    if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]');
    else if (d.touch) await P.press("#props-toggle");
    await sleep(300);
    const last = await P.ev(`({ text: document.getElementById('insp-last-text')?.textContent, link: !document.getElementById('insp-last-hist').hidden, shown: !document.getElementById('insp-last').hidden })`);
    check("속성: 마지막 수정 editor · 시각 + 이 장 기록 ›", last.shown && /^마지막 수정 editor · /.test(last.text) && last.link, JSON.stringify(last));
    if (d.tag === "desktop-1440") await P.shot(`${d.tag}-slide-last-edit.png`);
    await P.press("#insp-last-hist");
    await waitFor(() => P.ev(`!document.getElementById('history-pane').hidden && document.querySelector('.hist-chip[data-hf="slide"]').classList.contains('active') && document.querySelectorAll('#hist-list .hist-row').length > 0`));
    await sleep(400);
    const only = await P.ev(`({ chip: document.getElementById('hist-chip-slide').textContent, rows: [...document.querySelectorAll('#hist-list .hist-row .hr-sum b')].map((b) => b.textContent) })`);
    check("이 장 기록 › = 기록 탭 · “4번 장만” · 그 장 줄만(묶음 1 + 더함 1)", only.chip === "4번 장만" && only.rows.join(",") === "글자 고침,장 더함", JSON.stringify(only));
    await P.press('.hist-chip[data-hf="all"]');
    await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length >= 8`));
    await sleep(300);
    const shotFile = await P.shot(`${d.tag}-history-tab.png`);

    const view = await P.ev(`(() => {
      const rows = [...document.querySelectorAll('#hist-list .hist-row')];
      const q = (r, s) => r.querySelector(s)?.textContent?.trim() || '';
      return {
        day: document.querySelector('.hist-day')?.textContent,
        rows: rows.map((r) => ({ sum: q(r, '.hr-sum b'), n: q(r, '.hr-n'), who: q(r, '.hr-who'), whoTitle: r.querySelector('.hr-who')?.title, badge: q(r, '.hr-badge'), client: q(r, '.hr-client'), slides: q(r, '.hr-slides'), gone: !!r.querySelector('.hr-slides.gone'), detail: q(r, '.hr-detail'), acts: [...r.querySelectorAll('.hr-acts button')].map((b) => b.textContent) })),
      };
    })()`);
    const g = view.rows.find((r) => r.n);
    check("날짜 머리 = 오늘 · …", /^오늘 · /.test(view.day || ""), view.day);
    check("묶음 줄: 글자 고침 · 3번 고침 · 묶음 · 4번 · 처음 글 → 마지막 글", g && g.sum === "글자 고침" && g.n === "3번 고침 · 묶음" && g.slides === "4번" && g.detail === "“합성 가사 4째 줄” → “합성 가사 넷째 줄 다시 고침”", JSON.stringify(g));
    check("사람 = 이메일 앞부분(전체는 풍선)", g?.who.endsWith("editor") && g?.whoTitle === ED, `${g?.who} / ${g?.whoTitle}`);
    const ai = view.rows.find((r) => r.badge === "AI");
    check("AI 줄: 배지 + 사람 + 클라이언트(Claude)", ai && /editor/.test(ai.who) && ai.client === "· Claude" && ai.sum === "발표에서 숨김", JSON.stringify(ai));
    const auto = view.rows.find((r) => r.badge === "자동");
    check("자동화 줄 = 주보 자동화", auto && auto.who === "주보 자동화", JSON.stringify(auto));
    const gone = view.rows.find((r) => r.sum === "장 지움");
    check("지운 장 줄: 지운 장 표시 · “제목” · 되살리기", gone && gone.gone && gone.slides === "지운 장" && /합성 가사 9째 줄/.test(gone.detail) && gone.acts.includes("되살리기"), JSON.stringify(gone));
    const bgRow = view.rows.find((r) => r.sum.startsWith("배경 바꿈"));
    check("여러 장 줄: 배경 바꿈 4장 · 5-8번", bgRow && bgRow.sum === "배경 바꿈 4장" && bgRow.slides === "5-8번", JSON.stringify(bgRow));
    check("고친 줄에 이 때로 되돌리기…", g?.acts.includes("이 때로 되돌리기…"));

    const inside = await P.ev(`(() => { const p = document.querySelector('.col.panel').getBoundingClientRect(); const bad = [...document.querySelectorAll('#history-pane button, #history-pane .hist-row')].filter((e) => e.getClientRects().length).filter((e) => { const r = e.getBoundingClientRect(); return r.left < p.left - 0.5 || r.right > p.right + 0.5; }).map((e) => e.className); return { bad, docW: document.documentElement.scrollWidth, vw: innerWidth }; })()`);
    check("기록 탭이 패널 안 · 페이지가 옆으로 넘치지 않는다", inside.bad.length === 0 && inside.docW <= inside.vw, JSON.stringify(inside));
    if (d.touch) {
      const small = await P.ev(`[...document.querySelectorAll('#history-pane .hist-row, #history-pane .hr-acts button, #hist-snaps')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h < 44)`);
      const chips = await P.ev(`[...document.querySelectorAll('.hist-chip, .panel-tab')].filter((e) => e.getClientRects().length).map((e) => Math.round(e.getBoundingClientRect().height)).filter((h) => h < 44)`);
      check("손가락 기기: 줄·단추·거르기·탭 44px 이상", small.length === 0 && chips.length === 0, JSON.stringify({ small, chips }));
    }

    // 거르기: AI·자동화
    await P.press('.hist-chip[data-hf="machine"]');
    await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length === 2`));
    check("AI·자동화만 = 2줄", await P.ev(`[...document.querySelectorAll('#hist-list .hr-badge')].map((b) => b.textContent).sort().join(',') === 'AI,자동'`));
    await P.press('.hist-chip[data-hf="person"]');
    await waitFor(() => P.ev(`!document.querySelector('#hist-list .hr-badge') && document.querySelectorAll('#hist-list .hist-row').length > 0`));
    check("사람만 = 배지 없는 줄", await P.ev(`!document.querySelector('#hist-list .hr-badge')`));
    await P.press('.hist-chip[data-hf="all"]');
    await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length >= 8`));

    // 줄을 누르면 그 장(5-8번 배경 줄 → 5번), 휴대폰은 편집 화면으로
    await P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].find((r) => /배경 바꿈/.test(r.textContent))?.scrollIntoView({ block: 'center' })`);
    const rowSel = `#hist-list .hist-row[data-id="${log.entries.find((e) => e.tool === "set_slide_background").id}"]`;
    await P.press(rowSel);
    await sleep(300);
    const sel = await P.ev(`({ sel: document.querySelector('.slide-row.primary')?.dataset.id, pane: document.body.dataset.pane || null, histOpen: !document.getElementById('history-pane').hidden })`);
    check(`줄을 누르면 그 장(5번)이 골라진다${d.phone ? " · 휴대폰은 편집 화면으로" : " · 기록은 열린 채"}`, sel.sel === ids[4] && (d.phone ? sel.pane === "canvas" : sel.histOpen), JSON.stringify(sel));

    // 되돌리기 창(바꾸지 않고 연 뒤 취소) — 휴대폰은 카드 한 줄씩 · 손가락 기기 단추 44px · 화면 안 ·
    // 숨김이 바뀌는 되돌리기는 알린다(AI가 숨긴 11번 장: "이 고침 전" = 다시 보임)
    if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]');
    else if (d.touch && !(await P.ev(`document.body.classList.contains('props-open')`))) await P.press("#props-toggle");
    if (await P.ev(`document.getElementById('history-pane').hidden`)) await P.press("#ptab-history");
    await waitFor(() => P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].some((r) => r.querySelector('.hr-badge')?.textContent === 'AI')`));
    const aiSel = `#hist-list .hist-row[data-id="${log.entries.find((e) => e.kind === "ai").id}"] .hr-acts button`;
    await P.press(aiSel);
    await waitFor(() => P.ev(`!!document.querySelector('dialog.lyra-dialog[open] .hv-cards')`));
    await sleep(500);
    const rd = await P.ev(`(() => {
      const d = document.querySelector('dialog.lyra-dialog[open]'), r = d.getBoundingClientRect();
      const cards = d.querySelector('.hv-cards');
      const btns = [...d.querySelectorAll('button')].filter((b) => b.getClientRects().length);
      return { cols: getComputedStyle(cards).gridTemplateColumns.split(' ').length,
        cardW: Math.round(d.querySelector('.hv-card').getBoundingClientRect().width),
        small: btns.map((b) => [b.textContent.trim(), Math.round(b.getBoundingClientRect().height)]).filter(([, h]) => h < 44),
        inView: r.left >= -0.5 && r.right <= innerWidth + 0.5, docW: document.documentElement.scrollWidth, vw: innerWidth,
        warn: [...d.querySelectorAll('.hv-warn')].map((w) => w.textContent), hiddenBadges: [...d.querySelectorAll('.hv-card')].map((c) => !!c.querySelector('.hv-hidden')),
        wrapped: [...d.querySelectorAll('.hv-card button')].some((b) => b.getBoundingClientRect().height > 60) };
    })()`);
    await P.shot(`${d.tag}-restore-dialog-hidden.png`);
    check(`되돌리기 창: ${d.phone ? "휴대폰은 카드 한 줄씩(1열)" : "카드 셋 나란히(3열)"} · 화면 안 · 단추 글자 안 접힘`, rd.cols === (d.phone ? 1 : 3) && rd.inView && rd.docW <= rd.vw && !rd.wrapped, JSON.stringify(rd));
    if (d.touch) check("손가락 기기: 되돌리기 창 단추 모두 44px 이상", rd.small.length === 0, JSON.stringify(rd.small));
    check("숨김이 바뀌는 되돌리기를 알린다: 이 고침 전 = “다시 보입니다” · 뒤·지금 카드 = 숨김 표시", rd.warn.length === 1 && /숨긴 이 장이 다시 보입니다/.test(rd.warn[0]) && rd.hiddenBadges.join() === "false,true,true", JSON.stringify({ warn: rd.warn, badges: rd.hiddenBadges }));
    await P.answer(false);
    await waitFor(() => P.ev(`!document.querySelector('dialog.lyra-dialog[open]')`));
    check("취소하면 그대로(11번 장 여전히 숨김)", (await api("get_slides", { service_id: S, slide_ids: [ids[10]] }, ED)).slides[0].hidden == true, JSON.stringify((await api("get_slides", { service_id: S, slide_ids: [ids[10]] }, ED)).slides[0].hidden));

    // 타일 보기에서 ⚙예배 → 기록… = 리스트로 돌아와 기록 탭(아이패드 서랍 · 휴대폰 속성 화면) — 사운드…와 같은 길
    if (d.phone) await P.press('#mobile-tabs button[data-pane="list"]');
    await P.press("#view-tiles");
    await waitFor(() => P.ev(`document.querySelectorAll('.tile').length > 0`));
    await P.press("#menu-service-btn");
    check("⚙예배 메뉴에 “기록…”(편집자)", await P.ev(`!!document.getElementById('history-open')?.getClientRects().length`));
    await P.press("#history-open");
    await sleep(500);
    const via = await P.ev(`({ list: !document.getElementById('edit-view').hidden, hist: !document.getElementById('history-pane').hidden,
      shown: (() => { const r = document.getElementById('history-pane').getBoundingClientRect(); return r.width > 100 && r.left < innerWidth && r.right > 0; })(),
      open: document.body.classList.contains('props-open'), pane: document.body.dataset.pane || null, focus: document.activeElement?.id, rows: document.querySelectorAll('#hist-list .hist-row').length })`);
    check("타일에서 ⚙예배 → 기록… = 리스트 + 기록 탭이 보인다" + (d.phone ? "(휴대폰 속성 화면)" : d.touch ? "(아이패드 서랍)" : ""),
      via.list && via.hist && via.shown && via.focus === "ptab-history" && via.rows > 0 && (!d.touch || via.open) && (!d.phone || via.pane === "props"), JSON.stringify(via));
    if (d.tag === "desktop-1440") await P.shot(`${d.tag}-history-from-tiles-menu.png`);

    if (d.tag === "desktop-1440") {
      // 탭 줄 키보드: [기록]에서 ← = [사운드] · → = [기록] · End = [기록] · Home = [속성] — 고른 탭만 tabIndex 0, 장은 안 넘어간다
      const key = async (k, code) => { await P.c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code }); await P.c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code }); await sleep(250); };
      const selBefore = await P.ev(`document.querySelector('.slide-row.primary')?.dataset.id`);
      await P.ev(`document.getElementById('ptab-history').focus()`);
      await key("ArrowLeft", 37);
      const k1 = await P.ev(`({ focus: document.activeElement?.id, sound: !document.getElementById('sound-pane').hidden, ti: [...document.querySelectorAll('.panel-tab')].map((b) => b.tabIndex).join() })`);
      await key("ArrowRight", 39);
      const k2 = await P.ev(`({ focus: document.activeElement?.id, hist: !document.getElementById('history-pane').hidden, ti: [...document.querySelectorAll('.panel-tab')].map((b) => b.tabIndex).join(), sel: document.querySelector('.slide-row.primary')?.dataset.id })`);
      await key("Home", 36);
      const k3 = await P.ev(`document.activeElement?.id`);
      await key("End", 35);
      const k4 = await P.ev(`document.activeElement?.id`);
      check("탭 줄 ←/→/Home/End: 기록↔사운드·속성 · 고른 탭만 tabIndex 0 · 장은 안 넘어감", k1.focus === "ptab-sound" && k1.sound && k1.ti === "-1,0,-1" && k2.focus === "ptab-history" && k2.hist && k2.ti === "-1,-1,0" && k2.sel === selBefore && k3 === "ptab-props" && k4 === "ptab-history", JSON.stringify({ k1, k2, k3, k4 }));
      check("기록 탭 읽는 이름(aria-label)", (await P.ev(`document.getElementById('ptab-history').getAttribute('aria-label')`)) === "기록 — 바꾼 기록 · 되돌리기");
    }

    if (d.tag === "desktop-1440") {
      // 4번 장을 고른 채 → 묶음 줄 강조
      await P.ev(`document.querySelector('.slide-row[data-id="${ids[3]}"]')?.click()`);
      await sleep(300);
      check("고른 장의 줄이 강조된다", await P.ev(`[...document.querySelectorAll('#hist-list .hist-row.cur')].some((r) => /3번 고침/.test(r.textContent))`));
      await P.shot(`${d.tag}-history-grouped-row.png`);

      // 이 때로 되돌리기 → 창(묶음 전 · 묶음 뒤 · 지금)
      await P.press(`#hist-list .hist-row.cur .hr-acts button`);
      await waitFor(() => P.ev(`!!document.querySelector('dialog.lyra-dialog[open] .hv-cards')`));
      await sleep(500);
      const dlg = await P.ev(`({ title: document.querySelector('dialog.lyra-dialog[open] .ld-title')?.textContent, caps: [...document.querySelectorAll('.hv-cap b')].map((b) => b.textContent), thumbs: document.querySelectorAll('.hv-card .thumb').length, btns: [...document.querySelectorAll('.hv-card button')].map((b) => [b.textContent, b.disabled]) })`);
      check("되돌리기 창: 묶음 전 · 묶음 뒤 · 지금(썸네일 3) · 뒤 = 지금과 같음", dlg.title === "4번 장을 되돌릴까요?" && dlg.caps.join("|") === "묶음 전|묶음 뒤|지금" && dlg.thumbs === 3 && dlg.btns[1][1] === true, JSON.stringify(dlg));
      await P.shot(`${d.tag}-restore-dialog.png`);
      // 창이 떠 있는 사이 관리자가 그 장을 고친다 → 거절
      const cur4 = (await api("get_slides", { service_id: S, slide_ids: [ids[3]] }, ED)).slides[0];
      await api("set_slide_elements", { slide_id: ids[3], elements: [txt("합성 가사 관리자가 고침")], base_rev: cur4.rev }, AD);
      await sleep(400);
      await P.ev(`document.querySelectorAll('.hv-card button')[0].click()`);
      await waitFor(() => P.ev(`/그 사이 바뀌었습니다/.test(document.querySelector('dialog.lyra-dialog[open] .ld-title')?.textContent || '')`));
      const refused = await P.openDialog();
      check("그 사이 남이 고치면 거절 — 누가 고쳤는지 · 아무것도 안 바뀜", /그 사이 admin님이 이 장을 고쳤습니다/.test(refused?.msg || "") && (await api("get_slides", { service_id: S, slide_ids: [ids[3]] }, ED)).slides[0].elements[0].text === "합성 가사 관리자가 고침", JSON.stringify(refused));
      await P.shot(`${d.tag}-restore-refused.png`);
      await P.answer(true);
      await sleep(800);

      // 다시: 이번엔 성공 — 4번 장 줄(관리자 줄)이 생겼다 → "이 장만"으로 묶음 줄 찾기
      await P.press('.hist-chip[data-hf="slide"]');
      await waitFor(() => P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].some((r) => /3번 고침/.test(r.textContent))`));
      await P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].find((r) => /3번 고침/.test(r.textContent)).querySelector('.hr-acts button').click()`);
      await waitFor(() => P.ev(`!!document.querySelector('dialog.lyra-dialog[open] .hv-cards')`));
      await sleep(300);
      await P.ev(`document.querySelectorAll('.hv-card button')[0].click()`);
      await waitFor(async () => (await api("get_slides", { service_id: S, slide_ids: [ids[3]] }, ED)).slides[0].elements[0].text === "합성 가사 4째 줄");
      check("묶음 전으로 되돌림 → 4번 장 = 처음 글", (await api("get_slides", { service_id: S, slide_ids: [ids[3]] }, ED)).slides[0].elements[0].text === "합성 가사 4째 줄");
      await waitFor(() => P.ev(`document.querySelector('#hist-list .hist-row .hr-sum b')?.textContent === '이 때로 되돌림'`));
      check("되돌림도 한 줄(맨 위) · 그 줄에서 다시 되돌릴 수 있다", await P.ev(`(() => { const r = document.querySelector('#hist-list .hist-row'); return r.querySelector('.hr-sum b').textContent === '이 때로 되돌림' && /이 때로 되돌리기/.test(r.querySelector('.hr-acts')?.textContent || ''); })()`));
      const follows = await waitFor(() => P.ev(`/합성 가사 4째 줄/.test(document.querySelector('.slide-row[data-id="${ids[3]}"]')?.textContent || '') && /합성 가사 4째 줄/.test(document.getElementById('preview')?.textContent || '')`));
      check("캔버스·목록도 따라온다", follows, await P.ev(`JSON.stringify({ row: document.querySelector('.slide-row[data-id="${ids[3]}"]')?.textContent?.slice(0, 60), canvas: document.getElementById('preview')?.textContent?.slice(0, 60) })`));

      // 되살리기(지운 9번 장 → 원래 자리)
      await P.press('.hist-chip[data-hf="all"]');
      await waitFor(() => P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].some((r) => /장 지움/.test(r.textContent))`));
      await P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].find((r) => /장 지움/.test(r.textContent)).querySelector('.hr-acts button').click()`);
      await waitFor(() => P.openDialog());
      const ask = await P.openDialog();
      check("되살리기 확인창(앱 안)", /지운 장 1장을 되살릴까요/.test(ask?.title || "") && !ask.danger, JSON.stringify(ask));
      await P.answer(true);
      await waitFor(async () => (await api("get_service", { service_id: S }, ED)).slides.length === 12);
      const back = (await api("get_service", { service_id: S }, ED)).slides;
      check("지운 장이 원래 자리(9번)로 · 같은 내용", back[8]?.id === ids[8] && back[8].elements[0].text === "합성 가사 9째 줄", back.map((s) => s.elements[0]?.text).join("/").slice(0, 120));

      // 스냅샷 목록 → 새 예배로 되살리기
      await P.press("#hist-snaps");
      await waitFor(() => P.ev(`!!document.querySelector('dialog.lyra-dialog[open] .snap-list')`));
      await sleep(300);
      const snaps = await P.ev(`[...document.querySelectorAll('.snap-row .snap-meta b')].map((b) => b.textContent)`);
      check("스냅샷 목록: 하루 첫 고침 전(자동)", snaps.some((t) => /하루 첫 고침 전\(자동\)/.test(t)), JSON.stringify(snaps));
      await P.shot(`${d.tag}-snapshot-list.png`);
      const before = (await api("list_services", {}, ED)).length;
      await P.ev(`document.querySelector('.snap-row button').click()`);
      await waitFor(async () => /새 예배로 되살릴까요/.test((await P.openDialog())?.title || ""));
      await P.answer(true);
      await waitFor(async () => /새 예배를 만들었습니다/.test((await P.openDialog())?.title || ""));
      await P.answer(false);   // 그대로(지금 예배에 남는다)
      await sleep(600);
      const svcs = await api("list_services", {}, ED);
      check("새 예배가 하나 생기고 지금 예배는 그대로(12장)", svcs.length === before + 1 && (await api("get_service", { service_id: S }, ED)).slides.length === 12, `${before} → ${svcs.length}`);
      check("새 예배 제목 = “… (되살림 …)”", svcs.some((s) => /\(되살림 /.test(s.title)));

      // 기록이 많을 때 남이 고치면: 줄을 비우지 않고(읽는 중… 없음) · "더 보기"로 늘린 줄 그대로 · 보던 자리 그대로 + 새 줄
      let r12 = (await api("get_slides", { service_id: S, slide_ids: [ids[11]] }, ED)).slides[0].rev;
      for (let i = 0; i < 130; i++) r12 = (await api("set_slide_elements", { slide_id: ids[11], elements: [txt(`합성 많은 고침 ${i}`)], base_rev: r12 }, i % 2 ? ED : AD)).rev;
      await sleep(1500);
      await P.press('.hist-chip[data-hf="person"]');
      await P.press('.hist-chip[data-hf="all"]');
      await waitFor(() => P.ev(`!document.getElementById('hist-more').hidden && !document.getElementById('hist-more').disabled`));
      await P.press("#hist-more");
      await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length > 100`));
      await sleep(300);
      const pre = await P.ev(`(() => {
        const list = document.getElementById('hist-list');
        let box = list.parentElement; while (box && !(['auto', 'scroll'].includes(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
        window.__hbox = box; box.scrollTop = 2400;
        const top = box.getBoundingClientRect().top;
        const row = [...list.querySelectorAll('.hist-row')].find((r) => r.getBoundingClientRect().bottom > top + 1);
        window.__hanchor = row; window.__hoff = row.getBoundingClientRect().top - top;
        window.__hmin = list.querySelectorAll('.hist-row').length; window.__hloading = false;
        window.__hmo = new MutationObserver(() => { window.__hmin = Math.min(window.__hmin, list.querySelectorAll('.hist-row').length); if (/읽는 중/.test(list.textContent)) window.__hloading = true; });
        window.__hmo.observe(list, { childList: true, subtree: true });
        return { rows: list.querySelectorAll('.hist-row').length, scrollTop: Math.round(box.scrollTop), key: row.dataset.anchor, text: row.querySelector('.hr-detail')?.textContent };
      })()`);
      await api("set_slide_elements", { slide_id: ids[11], elements: [txt("합성 남이 한 번 더 고침")], base_rev: r12 }, AD);
      await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length > ${pre.rows}`), 6000);
      await sleep(300);
      const post = await P.ev(`(() => {
        const list = document.getElementById('hist-list'), box = window.__hbox, top = box.getBoundingClientRect().top;
        const row = list.querySelector('.hist-row[data-anchor="${pre.key}"]');
        window.__hmo.disconnect();
        return { rows: list.querySelectorAll('.hist-row').length, min: window.__hmin, loading: window.__hloading, scrollTop: Math.round(box.scrollTop),
          drift: row ? Math.round(row.getBoundingClientRect().top - top - window.__hoff) : null,
          first: list.querySelector('.hist-row .hr-detail')?.textContent };
      })()`);
      check("남이 고친 뒤 기록: 줄을 비우지 않는다(읽는 중… 없음 · 줄 수가 줄지 않음)", !post.loading && post.min >= pre.rows, JSON.stringify({ pre, post }));
      check("“더 보기”로 늘린 줄 + 새 줄 하나 · 새 줄이 맨 위", post.rows === pre.rows + 1 && /합성 남이 한 번 더 고침/.test(post.first || ""), JSON.stringify({ pre: pre.rows, post: post.rows, first: post.first }));
      check("보던 자리 그대로(맨 위로 튀지 않음 · 보던 줄이 같은 높이)", post.scrollTop > 1000 && post.drift != null && Math.abs(post.drift) <= 2, JSON.stringify({ before: pre.scrollTop, after: post.scrollTop, drift: post.drift }));
      await P.shot(`${d.tag}-history-after-refresh.png`);

      // "더 보기"가 가는 중에 남이 고치면: 다시 읽기(900ms)가 그 답을 버려 단추가 "읽는 중…"에 멈추던 것(리뷰 PR #33 재검토)
      await P.press('.hist-chip[data-hf="person"]');
      await P.press('.hist-chip[data-hf="all"]');
      await waitFor(() => P.ev(`!document.getElementById('hist-more').hidden && !document.getElementById('hist-more').disabled && document.querySelectorAll('#hist-list .hist-row').length <= 100`));
      const rowsBefore = await P.ev(`document.querySelectorAll('#hist-list .hist-row').length`);
      const held = [];
      P.c.on((m) => {
        if (m.method !== "Fetch.requestPaused") return;
        if (/before_id/.test(m.params.request.postData || "")) held.push(m.params.requestId);
        else P.c.send("Fetch.continueRequest", { requestId: m.params.requestId });
      });
      await P.c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/tools/list_edit_log*", requestStage: "Request" }] });
      await P.press("#hist-more");
      await waitFor(() => held.length > 0, 5000);
      const stuckText = await P.ev(`document.getElementById('hist-more').textContent`);
      await api("set_slide_elements", { slide_id: ids[11], elements: [txt("합성 더 보기 중 남의 고침")], base_rev: (await api("get_slides", { service_id: S, slide_ids: [ids[11]] }, ED)).slides[0].rev }, AD);
      await sleep(2200);   // 다시 읽기(900ms)가 붙을 시간 — 예전엔 여기서 seq가 올라 "더 보기" 답이 버려졌다
      for (const requestId of held.splice(0)) await P.c.send("Fetch.continueRequest", { requestId });
      await waitFor(() => P.ev(`document.querySelectorAll('#hist-list .hist-row').length > ${rowsBefore}`), 6000).catch(() => {});
      await waitFor(() => P.ev(`/합성 더 보기 중 남의 고침/.test(document.querySelector('#hist-list .hist-row .hr-detail')?.textContent || '')`), 6000).catch(() => {});
      await P.c.send("Fetch.disable");
      const after = await P.ev(`(() => { const b = document.getElementById('hist-more'); return { rows: document.querySelectorAll('#hist-list .hist-row').length, text: b.textContent, disabled: b.disabled, hidden: b.hidden, first: document.querySelector('#hist-list .hist-row .hr-detail')?.textContent }; })()`);
      check("“더 보기”가 가는 중엔 “읽는 중…”", stuckText === "읽는 중…", stuckText);
      check("그 사이 남이 고쳐도 “더 보기” 답이 붙는다(예전 줄이 더해짐)", after.rows > rowsBefore + 1, JSON.stringify({ rowsBefore, after }));
      check("단추가 돌아온다(“읽는 중…” 아님 · 눌림 가능 또는 끝이라 숨김)", after.text !== "읽는 중…" && (after.hidden || !after.disabled), JSON.stringify(after));
      check("미룬 다시 읽기로 남의 새 줄이 맨 위", /합성 더 보기 중 남의 고침/.test(after.first || ""), after.first);

      // 발표 중인 예배면 위험 확인
      const PR = await openPage(DESKTOP, `${BASE}/presenter/?start=${S}`, AD);
      await waitFor(async () => (await api("get_presentation_state", { sessions: true }, ED)).sessions?.some((x) => x.live && x.service_id === S), 10000);
      await sleep(800);
      await P.press('.hist-chip[data-hf="all"]');
      await waitFor(() => P.ev(`document.querySelector('#hist-list .hist-row .hr-acts button') != null`));
      await P.ev(`[...document.querySelectorAll('#hist-list .hist-row')].find((r) => /이 때로 되돌리기/.test(r.textContent)).querySelector('.hr-acts button').click()`);
      await waitFor(() => P.ev(`!!document.querySelector('dialog.lyra-dialog[open] .hv-cards')`));
      const revBefore = (await api("get_slides", { service_id: S, slide_ids: [ids[3]] }, ED)).slides[0].rev;
      await P.ev(`[...document.querySelectorAll('.hv-card button')].find((b) => !b.disabled).click()`);
      await waitFor(async () => /발표 중인 예배입니다/.test((await P.openDialog())?.title || ""));
      const danger = await P.openDialog();
      check("발표 중이면 위험 확인(빨간 단추 · 첫 포커스 취소)", danger?.danger && danger.focus === "cancel", JSON.stringify(danger));
      await P.shot(`${d.tag}-restore-presenting-danger.png`);
      await P.answer(false);
      await sleep(600);
      check("취소하면 아무것도 안 바뀐다", (await api("get_slides", { service_id: S, slide_ids: [ids[3]] }, ED)).slides[0].rev === revBefore);
      check("발표 화면(출력)에 기록이 없다", await PR.ev(`!document.querySelector('.hist-row, #history-pane, .insp-last')`));
      await PR.close();
    }

    check("기본 대화상자 없음", P.native.length === 0, P.native.join(" | "));
    check("페이지 오류 없음", P.errors.length === 0, P.errors.join(" | ").slice(0, 300));
    await P.close();
  }

  // 검토자(방송실 PC와 같은 역할): 탭이 없다
  const R = await openPage(DESKTOP, EDITOR, RV);
  await waitFor(() => R.ev(`document.querySelectorAll('.slide-row').length > 0`), 15000);
  await sleep(800);
  check("검토자: 기록 탭이 없다 · 이 장 기록 › 없음 · ⚙예배 → 기록… 없음", await R.ev(`document.getElementById('ptab-history').hidden && document.getElementById('insp-last-hist').hidden && document.getElementById('history-open').hidden`));
  await R.close();

  console.log("\n무료 플랜 비용(요청마다 행 — x-lyra-rows-*):");
  for (const c of cost) console.log(`   ${c.tool}: 읽기 ${c.read} · 쓰기 ${c.written}`);
} catch (e) {
  console.error("💥", e?.stack || e);
  results.push(false);
} finally {
  try { browser?.close(); } catch {}
  chrome?.kill();
  await stopWrangler();
}
const fail = results.filter((x) => !x).length;
console.log(`\n${results.length - fail}/${results.length} 통과 · 사진: ${SHOTS}`);
process.exit(fail ? 1 : 0);
