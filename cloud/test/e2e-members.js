#!/usr/bin/env bun
// 멤버 관리(편집기 "👥 멤버 관리" · 도구 · Access 맞추기)를 로컬 wrangler dev에서 처음부터 끝까지. 합성 데이터만.
//   bun run cloud/test/e2e-members.js [크롬 경로]     (wrangler dev를 스스로 두 번 띄운다 — 포트 8790, 임시 저장 폴더)
//
//   ① Access 수동(스위치 꺼짐 — 운영의 지금 상태): 역할별 HTTP(관리자만) · 원격 MCP 목록/호출에 없음 · 더하기·역할·빼기 + 붙여 넣을 명령 ·
//      마지막 관리자 · 자기 자신 · 뺀 사람 다음 요청 403 · 마지막 접속 · "changed"를 돌리지 않음 · 편집기 화면(관리자만 버튼, 헤드리스 크롬) ·
//      서비스 토큰 등록 빼기(화면 확인창 · 주보 봇은 이름 확인 · 뺀 토큰 다음 요청 403 · 기록)
//   ② Access 자동(스위치 켬 — 가짜 Cloudflare API를 이 프로세스가 띄운다): 더하기·빼기가 정책에도 · 이메일이 아닌 규칙·오너 유지 ·
//      Access와 비교 · 맞추기 · API 실패 때 Lyra 변경은 남고 할 일 안내 · 편집기 화면
// 진짜 Access·토큰은 쓰지 않는다(스테이징도 스위치 꺼짐 — 자동 맞추기는 오너가 토큰을 승인한 뒤).
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createFakePolicyApi, FAKE_ACCOUNT, FAKE_POLICY, FAKE_TOKEN } from "./_fake-cf-access.js";
import { AUTO_ANSWER } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const CHROME = process.argv[2] || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.E2E_PORT || 8790);
const BASE = `http://127.0.0.1:${PORT}`;
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access", OPS = "dev-ops-admin.access";
const TMP = "dev-synth-temp.access";   // 지울 시험용 서비스 토큰(합성) — 「check:synth-temp」(편집자)
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-members-"));
const persist = join(work, "wrangler-state");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
let rpcId = 0;
async function rpc(who, method, params = {}) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(who),
    "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) };
  const body = { jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "lyra-e2e", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } };
  const text = await (await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) })).text();
  return text.startsWith("event:") || text.startsWith("data:") ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : JSON.parse(text);
}

// ── 가짜 Cloudflare API(②) ────────────────────────────────────────────────────
const fake = createFakePolicyApi();
const cf = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => fake.handle(req) });
const CF_API = `http://127.0.0.1:${cf.port}/client/v4`;

let wr = null;
async function start(extraVars = []) {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token", "--var", "LYRA_READONLY:0",
    ...extraVars.flatMap((v) => ["--var", v])];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token" } })).ok) return; } catch {}
    await sleep(500);
  }
  throw new Error("wrangler dev가 뜨지 않았습니다");
}
async function stop() {
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  Bun.spawnSync(["pkill", "-f", `persist-to ${persist}`]);
  wr = null;
  await sleep(500);
}

// ── 헤드리스 크롬(e2e-editor.js와 같은 CDP 도우미 — 줄임) ───────────────────────────
let chrome = null, browser = null;
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, close: () => ws.close() };
}
async function startChrome() {
  chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9336", `--user-data-dir=${work}/profile`, "--no-first-run", "--window-size=1280,900", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch("http://127.0.0.1:9336/json/version")).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;
}
// 새 브라우저 문맥 + 개발 우회 사용자 헤더(이 사람으로 편집기를 연다)
async function editorAs(who) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:9336/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send("Network.enable");
  await c.send("Network.setExtraHTTPHeaders", { headers: as(who) });
  await c.send("Runtime.enable");
  await c.send("Page.enable");
  await c.send("Page.navigate", { url: `${BASE}/editor/` });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  for (let i = 0; i < 40; i++) { if (await ev(`document.body.classList.contains('cloud')`).catch(() => false)) break; await sleep(250); }
  await ev(AUTO_ANSWER);   // 앱 안 확인창을 모으고 [확인]을 누른다(cloud/test/_dialog-hook.js)
  return { ev, shot, close: c.close };
}
const btnHidden = (T) => T.ev(`document.getElementById('members-btn').hidden`);

const loadMembers = (file) => Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", file],
  { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  // ════ ① Access 수동(스위치 꺼짐) ════
  await start();
  const opsFile = join(work, "ops.json");
  await Bun.write(opsFile, JSON.stringify({ service_principals: [{ client_id: OPS, name: "bot:ops-admin", role: "admin", expires_on: "2099-12-31" },
    { client_id: TMP, name: "check:synth-temp", role: "editor" }] }));
  const m1 = loadMembers("cloud/test/dev-members.json"), m2 = loadMembers(opsFile);
  check("wrangler dev(쓰기 가능 · Access 수동) + 합성 멤버", m1.exitCode === 0 && m2.exitCode === 0, (m1.stderr + m2.stderr).toString().slice(-200));

  for (const [label, who] of [["검토자", RV], ["편집자", ED], ["자동화 봇", BOT]]) {
    const l = await api(who, "list_members"), a = await api(who, "add_member", { email: "x@example.org", role: "editor" });
    check(`${label}는 목록도 더하기도 못 한다(403 FORBIDDEN)`, l.status === 403 && l.body.code === "FORBIDDEN" && a.status === 403 && a.body.code === "FORBIDDEN", `${l.status}/${a.status}`);
  }
  const mcpNames = async (who) => ((await rpc(who, "tools/list")).result?.tools ?? []).map((t) => t.name);
  const memberTools = ["list_members", "add_member", "set_member_role", "remove_member", "remove_service_principal", "access_sync_status", "sync_access_members"];
  const leaked = [];
  for (const who of [AD, ED, RV, BOT]) leaked.push(...(await mcpNames(who)).filter((n) => memberTools.includes(n)));
  const mcpCall = await rpc(AD, "tools/call", { name: "list_members", arguments: {} });
  check("원격 MCP: 어떤 역할의 목록에도 없고 관리자가 불러도 모르는 도구", leaked.length === 0 && mcpCall.result?.isError && /unknown tool/.test(mcpCall.result?.content?.[0]?.text || ""),
    leaked.join(",") || mcpCall.result?.content?.[0]?.text?.slice(0, 50));

  const ls0 = await api(AD, "list_members");
  check("관리자 목록: 멤버 3 · 서비스 토큰(Client ID 없음) · 좌석 · 수동 안내", ls0.status === 200 && ls0.body.members.length === 3 && ls0.body.service_principals.length === 3
    && !JSON.stringify(ls0.body.service_principals).includes(".access") && ls0.body.seats.limit === 50 && ls0.body.access.mode === "manual" && /policies update/.test(ls0.body.access.commands),
    `${ls0.status} ${ls0.body.access?.mode}`);

  // 마지막 접속: 편집자가 한 번 들어오면 그날 날짜가 적힌다
  await api(ED, "whoami");
  const seen = (await api(AD, "list_members")).body.members.find((m) => m.email === ED);
  check("마지막 접속(하루 단위)이 적힌다", seen?.last_seen_at?.slice(0, 10) === new Date().toISOString().slice(0, 10), seen?.last_seen_at);

  // "changed"를 편집기에 돌리지 않는다(예배 내용이 아니다)
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?role=viewer`, { headers: as(ED) });
  const got = [];
  ws.onmessage = (e) => got.push(JSON.parse(e.data).type);
  await new Promise((r) => (ws.onopen = r));
  const add = await api(AD, "add_member", { email: " Kim.Synth@Example.org ", role: "reviewer" });
  await sleep(800);
  check("더하기: 소문자로 · 더한 사람 · Access는 따로(할 일 + 멤버 전부를 담은 명령)", add.status === 200 && add.body.member.email === "kim.synth@example.org" && add.body.member.added_by === AD
    && add.body.access.mode === "manual" && add.body.access.todo[0] === "Access에 더하기: kim.synth@example.org" && add.body.access.commands.includes('"kim.synth@example.org"'),
    JSON.stringify(add.body.access?.todo));
  check("멤버 변경은 편집기에 changed를 보내지 않는다", !got.includes("changed"), got.join(","));
  const okEdit = await api(ED, "create_service", { title: "합성 변경 신호", date: "2030-04-01", worship_part: "1부" });
  await sleep(800);
  check("(대조) 예배 변경은 changed를 보낸다", okEdit.status === 200 && got.includes("changed"));
  ws.close();

  const kimWho = await api("kim.synth@example.org", "whoami");
  check("더한 사람은 바로 들어온다(검토자)", kimWho.status === 200 && kimWho.body.role === "reviewer", `${kimWho.status} ${kimWho.body.role}`);
  check("중복 = 409 CONFLICT · 자동화 역할 = 400", (await api(AD, "add_member", { email: "kim.synth@example.org", role: "editor" })).status === 409
    && (await api(AD, "add_member", { email: "z@example.org", role: "automation" })).status === 400);
  const role = await api(AD, "set_member_role", { email: "kim.synth@example.org", role: "editor" });
  check("역할 바꾸기 → 다음 요청부터 그 역할", role.status === 200 && role.body.before === "reviewer" && (await api("kim.synth@example.org", "whoami")).body.role === "editor");
  const selfRm = await api(AD, "remove_member", { email: AD }), selfRole = await api(AD, "set_member_role", { email: AD, role: "editor" });
  check("관리자가 자기 자신을 빼거나 낮추기 = 403", selfRm.status === 403 && /자기 자신/.test(selfRm.body.error) && selfRole.status === 403 && /자기 역할/.test(selfRole.body.error));
  const lastD = await api(OPS, "set_member_role", { email: AD, role: "editor" }), lastR = await api(OPS, "remove_member", { email: AD });
  check("마지막 관리자는 (다른 관리자 주체라도) 낮추거나 뺄 수 없다", lastD.status === 403 && /마지막 관리자/.test(lastD.body.error) && lastR.status === 403 && /마지막 관리자/.test(lastR.body.error));
  const rm = await api(AD, "remove_member", { email: "kim.synth@example.org" });
  const after = await api("kim.synth@example.org", "whoami");
  check("빼기 → 할 일(Access에서 빼기) · 그 사람 다음 요청 403 NOT_MEMBER", rm.status === 200 && rm.body.access.todo[0] === "Access에서 빼기: kim.synth@example.org"
    && after.status === 403 && after.body.code === "NOT_MEMBER", `${after.status} ${after.body.code}`);
  const log = (await api(AD, "list_members")).body.log.map((l) => `${l.actor}|${l.action}|${l.email}|${l.before ?? ""}>${l.after ?? ""}`);
  check("기록: 더함 · 역할 · 뺌(누가·무엇을) + 이전 도구", log.slice(0, 3).join(" / ") === `${AD}|remove|kim.synth@example.org|editor> / ${AD}|role|kim.synth@example.org|reviewer>editor / ${AD}|add|kim.synth@example.org|>reviewer`
    && log.some((l) => l.startsWith("migrate|import|")), log.slice(0, 3).join(" / "));

  // 편집기 화면 — 관리자만 버튼 · 모달에서 더하기 · 수동 안내
  await startChrome();
  const TA = await editorAs(AD), TE = await editorAs(ED), TR = await editorAs(RV);
  check("편집기: 관리자에게만 👥 멤버 관리 버튼(편집자·검토자에게는 없다)", (await btnHidden(TA)) === false && (await btnHidden(TE)) === true && (await btnHidden(TR)) === true);
  await TA.ev(`document.getElementById('members-btn').click(); new Promise(r => setTimeout(r, 1200))`);
  const ui1 = await TA.ev(`({ rows: document.querySelectorAll('#mem-list .mem-row').length, me: !!document.querySelector('#mem-list .mem-me'),
    selfLocked: [...document.querySelectorAll('#mem-list .mem-row')].find(r => r.querySelector('.mem-me'))?.querySelector('button').disabled,
    sp: document.querySelectorAll('#mem-sp .mem-row').length, manual: document.getElementById('mem-access').className, seats: document.getElementById('mem-seats').textContent })`);
  check("화면: 멤버 행 · 나 표시(빼기 잠김) · 서비스 토큰 · Access 수동 안내 · 좌석", ui1.rows === 3 && ui1.me && ui1.selfLocked && ui1.sp === 3 && /manual/.test(ui1.manual) && /50자리/.test(ui1.seats), JSON.stringify(ui1));
  await TA.ev(`(async () => { document.getElementById('mem-email').value = 'park.synth@example.org'; document.getElementById('mem-role').value = 'editor';
    document.getElementById('mem-add').requestSubmit(); await new Promise(r => setTimeout(r, 1500)); return true; })()`);
  const ui2 = await TA.ev(`({ rows: [...document.querySelectorAll('#mem-list .mem-who')].map(e => e.textContent), result: document.getElementById('mem-result').textContent,
    cmd: document.querySelector('#mem-result textarea')?.value || '' })`);
  check("화면에서 더하기 → 목록에 · 'Access에서 할 일' + 멤버 전부를 담은 명령", ui2.rows.some((t) => t.startsWith("park.synth@example.org")) && /Access에서 할 일: Access에 더하기: park\.synth@example\.org/.test(ui2.result)
    && ui2.cmd.includes("park.synth@example.org") && ui2.cmd.includes(AD), ui2.result.slice(0, 80));
  await TA.shot(join(work, "members-manual.png"));
  const panelEd = await api(ED, "list_members");
  check("(서버) 편집자가 화면 없이 불러도 403", panelEd.status === 403);

  // 서비스 토큰 등록 빼기 — 서버 규칙(관리자만 · 주보 봇은 이름 확인) → 화면(확인창) → 뺀 토큰은 다음 요청 403
  const tmpWho = await api(TMP, "whoami");
  const spEd = await api(ED, "remove_service_principal", { name: "check:synth-temp" });
  const spGuard = await api(AD, "remove_service_principal", { name: "bot:weekly-bulletin" });
  check("서비스 토큰 빼기: 편집자 403 · 주보 봇은 이름 확인 없이 403 · (빼기 전) 시험 토큰은 들어온다", spEd.status === 403 && spGuard.status === 403
    && /confirm에 이름/.test(spGuard.body.error) && tmpWho.status === 200 && tmpWho.body.role === "editor", `${spEd.status}/${spGuard.status}/${tmpWho.status}`);
  const ws2 = new WebSocket(`ws://127.0.0.1:${PORT}/ws?role=viewer`, { headers: as(ED) });
  const got2 = [];
  ws2.onmessage = (e) => got2.push(JSON.parse(e.data).type);
  await new Promise((r) => (ws2.onopen = r));
  // 주보 봇: 이름 입력창에서 취소 → 그대로 · 시험 토큰: 확인창 → 빠진다
  const ui4 = await TA.ev(`(async () => {
    window.__dlgValue = null;   // 이름 입력창은 취소
    const rowOf = (n) => [...document.querySelectorAll('#mem-sp .mem-row')].find(r => r.querySelector('.mem-who').textContent === n);
    rowOf('bot:weekly-bulletin').querySelector('button').click();
    await new Promise(r => setTimeout(r, 800));
    const keptBot = !!rowOf('bot:weekly-bulletin');
    const promptInfo = window.__dialogInfo.find((d) => d.kind === 'form') || {};
    window.__dlgValue = undefined;
    const before = window.__dialogs.length;
    rowOf('check:synth-temp').querySelector('button').click();
    await new Promise(r => setTimeout(r, 1500));
    return { keptBot, prompt: promptInfo.text || '', promptDanger: !!promptInfo.danger, confirm: window.__dialogs.slice(before).join(' | '),
      sp: [...document.querySelectorAll('#mem-sp .mem-who')].map(e => e.textContent), result: document.getElementById('mem-result').textContent,
      log: document.querySelector('#mem-log div')?.textContent || '' };
  })()`);
  await sleep(500);
  ws2.close();
  check("화면: 주보 봇 빼기는 이름 입력을 요구(앱 안 입력창 · 빨간 단추 · 취소하면 그대로)", ui4.keptBot && ui4.promptDanger && /주보 자동/.test(ui4.prompt) && /bot:weekly-bulletin/.test(ui4.prompt), ui4.prompt.slice(0, 60));
  check("화면: 시험 토큰 빼기 → 한국어 확인창(Access 토큰은 따로) → 목록에서 빠지고 결과·기록", /Lyra 등록을 뺄까요/.test(ui4.confirm) && /Access/.test(ui4.confirm)
    && ui4.sp.join(",") === "bot:ops-admin,bot:weekly-bulletin" && /Lyra 등록을 뺐습니다/.test(ui4.result) && /서비스 토큰 뺌 check:synth-temp \(편집자\)/.test(ui4.log),
    JSON.stringify({ sp: ui4.sp, log: ui4.log.slice(0, 90) }));
  const tmpAfter = await api(TMP, "whoami"), botAfter = await api(BOT, "whoami");
  check("뺀 토큰은 다음 요청 403 NOT_MEMBER · 주보 봇은 그대로 · changed를 보내지 않는다", tmpAfter.status === 403 && tmpAfter.body.code === "NOT_MEMBER"
    && botAfter.status === 200 && botAfter.body.role === "automation" && !got2.includes("changed"), `${tmpAfter.status} ${tmpAfter.body.code} / ${botAfter.status} / ${got2.join(",")}`);
  await TA.shot(join(work, "members-sp-removed.png"));
  for (const T of [TA, TE, TR]) T.close();
  await stop();

  // ════ ② Access 자동(스위치 켬 · 가짜 API) ════
  await start(["LYRA_ACCESS_SYNC:1", `CF_ACCOUNT_ID:${FAKE_ACCOUNT}`, `CF_ACCESS_POLICY_ID:${FAKE_POLICY}`, `CF_ACCESS_SYNC_TOKEN:${FAKE_TOKEN}`,
    `LYRA_CF_API:${CF_API}`, "LYRA_ACCESS_KEEP:owner@example.org"]);
  const st0 = await api(AD, "access_sync_status");
  check("자동: Access와 비교(가짜 정책 — 오너·관리자·서비스 토큰 규칙)", st0.body.mode === "auto" && st0.body.ok && st0.body.kept[0] === "owner@example.org" && st0.body.other_rules[0] === "service_token"
    && st0.body.missing.includes(ED) && st0.body.missing.includes("park.synth@example.org"), JSON.stringify({ missing: st0.body.missing, extra: st0.body.extra }));
  const a2 = await api(AD, "add_member", { email: "lee.synth@example.org", role: "editor" });
  check("자동: 더하기 → 정책에도(이번 변경만)", a2.status === 200 && a2.body.access.ok && a2.body.access.added[0] === "lee.synth@example.org"
    && fake.emails().join(",") === "admin@example.org,lee.synth@example.org,owner@example.org", fake.emails().join(","));
  const r2 = await api(AD, "remove_member", { email: "lee.synth@example.org" });
  check("자동: 빼기 → 정책에서도 · 서비스 토큰 규칙·세션 시간 그대로", r2.body.access.ok && r2.body.access.removed[0] === "lee.synth@example.org"
    && fake.emails().join(",") === "admin@example.org,owner@example.org" && fake.state.policy.include.some((x) => x.service_token) && fake.state.policy.session_duration === "24h");
  const fix = await api(AD, "sync_access_members", { add: [ED, RV, "park.synth@example.org"] });
  const guard = await api(AD, "sync_access_members", { remove: ["owner@example.org"] });
  check("자동: 맞추기(고른 것만) · 오너 빼기는 거절", fix.status === 200 && fix.body.added.length === 3 && guard.status >= 400, `${fix.status} ${guard.status} ${guard.body.error?.slice(0, 40)}`);
  fake.state.failNextPut = 500;
  const f = await api(AD, "add_member", { email: "choi.synth@example.org", role: "reviewer" });
  check("자동: API 실패 → Lyra 멤버는 더해지고 '반영 실패' + 따로 할 명령", f.status === 200 && f.body.access.ok === false && /PUT 500/.test(f.body.access.error) && /policies update/.test(f.body.access.commands));
  const flog = (await api(AD, "list_members")).body.log[0];
  check("기록에 Access 결과가 같이 남는다(토큰 없음)", /Access: 실패/.test(flog.note) && !JSON.stringify((await api(AD, "list_members")).body).includes(FAKE_TOKEN), flog.note);
  check("API에 간 요청은 모두 같은 토큰(Bearer)", [...fake.state.seenAuth].length === 1);

  const TA2 = await editorAs(AD);
  await TA2.ev(`document.getElementById('members-btn').click(); new Promise(r => setTimeout(r, 1200))`);
  await TA2.ev(`(async () => { [...document.querySelectorAll('#mem-access button')].find(b => b.textContent.includes('비교')).click(); await new Promise(r => setTimeout(r, 1500)); return true; })()`);
  const ui3 = await TA2.ev(`({ cls: document.getElementById('mem-access').className, text: document.getElementById('mem-drift').textContent })`);
  check("화면(자동): 켜짐 표시 · Access와 비교 → 차이(choi.synth = 멤버인데 Access에 없음)", /auto/.test(ui3.cls) && /choi\.synth@example\.org/.test(ui3.text), ui3.text.slice(0, 100));
  await TA2.shot(join(work, "members-auto.png"));
  TA2.close();
  console.log(`스크린샷: ${work}/members-manual.png · members-auto.png`);
} catch (e) {
  check("예외 없이 끝", false, e.stack || String(e));
} finally {
  await stop();
  try { chrome?.kill("SIGTERM"); } catch {}
  cf.stop(true);
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과`);
process.exit(pass === results.length ? 0 : 1);
