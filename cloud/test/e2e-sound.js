#!/usr/bin/env bun
// 사운드 탭 · 썸네일 스피커(2026-12-18 오너 요청) — 로컬 wrangler dev + 헤드리스 크롬. 합성 데이터만.
//   bun run cloud/test/e2e-sound.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8799 · CDP 9349 · 임시 저장 폴더)
//
// 보는 것(데스크톱 1440 · 아이패드 820 · 휴대폰 390):
//   · ⚙예배 메뉴엔 창 대신 "사운드…"(타일 보기에서도 탭으로 간다) · 오른쪽 패널 머리 = [속성 | 사운드 N] · ←/→로 탭 옮기기
//   · 장 번호를 누른 뒤(포커스가 단추에 남은 채) 남이 트랙을 더해도 목록이 따라온다(리뷰 1)
//   · 끝이 시작보다 앞인 트랙 = "구간 없음 — 끝이 시작보다 앞" · 숨긴 장 번호엔 "숨김"
//   · 아이패드 폭: 스피커는 썸네일 대신 줄의 종류 글자 앞(52px 썸네일은 발표중 배지·이름표가 덮는다) · 손가락 기기 44px
//   · 사운드 탭: 트랙마다 이름·재생 장(“3장 – 8장”)·시작/끝·반복·볼륨·시작 페이드 · 소리 켠 영상 묶음(영상 요소 · 배경 영상)
//   · 장 번호를 누르면 그 장이 골라진다(휴대폰은 편집 화면으로)
//   · 썸네일 스피커: 트랙 구간 · 소리 켠 영상인 장에만, 리스트·타일 둘 다 — 타일 단추(편집·숨기기·지우기)와 겹치지 않는다
//   · 트랙 이름 고치기 · 구간 바꾸기가 저장되고 썸네일 표시가 따라온다 · 빼기는 앱 안 확인창
//   · 발표 화면(출력)에는 스피커가 없다 · 기본 대화상자 없음
// 배포판에는 절대 돌리지 않는다(localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8799);
const CDP = Number(process.env.E2E_CDP_PORT || 9349);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org";
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-sound-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
const BEFORE = process.argv.includes("--before");   // 예전 코드(main)에서 비교 사진만 찍는다 — 확인은 건너뛴다
mkdirSync(SHOTS, { recursive: true });
const persist = join(work, "wrangler-state");
const results = [];
const check = (name, ok, detail = "") => { if (BEFORE) return; results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn()) return true; await sleep(100); } return false; };

async function api(tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", "x-lyra-dev-user": AD }, body: JSON.stringify(args) });
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) throw new Error(`${tool} ${res.status} ${JSON.stringify(body)}`);
  return body;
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
async function openPage(d, url) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: d.dpr, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Runtime.enable"); await c.send("Page.enable");
  const errors = [], dialogs = [], dlg = { accept: true };
  c.on((m) => { if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text); });
  await wireDialogs(c, dialogs, dlg, { text: true });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (name) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); const f = join(SHOTS, name); await Bun.write(f, Buffer.from(r.result.data, "base64")); console.log(`   📷 ${f}`); };
  const tapAt = async (x, y) => {
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const clickAt = async (x, y) => {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  };
  // 그 요소 가운데를 손가락/마우스로 누른다(맨 위에 있어야 눌린다)
  const press = async (sel) => {
    await ev(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "nearest" })`);
    const b = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!b) throw new Error(`없음: ${sel}`);
    if (d.touch) await tapAt(b.x, b.y); else await clickAt(b.x, b.y);
    await sleep(250);
  };
  return { c, ev, shot, press, errors, dialogs, dlg, close: () => browser.send("Target.closeTarget", { targetId }) };
}

const DEVICES = [
  { tag: "desktop-1440", name: "데스크톱 1440×900", w: 1440, h: 900, dpr: 1, touch: false },
  { tag: "ipad-820", name: "아이패드 세로 820×1180", w: 820, h: 1180, dpr: 2, touch: true },
  { tag: "phone-390", name: "휴대폰 390×844", w: 390, h: 844, dpr: 3, touch: true, phone: true },
];
const pre = BEFORE ? "before-" : "after-";

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  if (mem.exitCode) throw new Error("멤버 등록 실패 " + mem.stderr.toString().slice(-200));

  // 합성 예배 12장: 3~8장 = 트랙 "합성 전주곡", 7장~끝 = 트랙 "합성 후주곡", 2장 = 소리 켠 영상 요소, 11장 = 소리 켠 배경 영상, 10장 = 음소거 영상(표시 없음)
  const S = (await api("create_service", { title: "합성 사운드 예배", date: "2030-12-22", worship_part: "1부" })).service_id;
  const ids = [];
  for (let i = 0; i < 12; i++) {
    const elements = [{ type: "text", text: `합성 ${i + 1}장`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff" }];
    let background = { type: "color", value: `hsl(${i * 30},40%,24%)` };
    if (i === 1) elements.push({ type: "video", url: "/uploads/synthetic-a.mp4", x: 0.6, y: 0.6, w: 0.3, h: 0.3, loop: true, muted: false });
    if (i === 9) elements.push({ type: "video", url: "/uploads/synthetic-b.mp4", x: 0.6, y: 0.6, w: 0.3, h: 0.3, loop: true, muted: true });
    if (i === 10) background = { type: "video", url: "/uploads/synthetic-bg.mp4", loop: true, muted: false };
    ids.push((await api("add_slide", { service_id: S, background, elements })).slide_id);
  }
  await api("set_slide_hidden", { slide_id: ids[6], hidden: true });   // 7장 숨김 — 사운드 탭의 "숨김" 표시
  await api("add_track", { service_id: S, url: "/uploads/synthetic-prelude.mp3", name: "합성 전주곡", start_slide_id: ids[2], end_slide_id: ids[7] });
  await api("add_track", { service_id: S, url: "/uploads/synthetic-postlude.mp3", name: "합성 후주곡", start_slide_id: ids[6] });
  const EDITOR = `${BASE}/editor/?service=${S}`;

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  for (const d of DEVICES) {
    console.log(`\n── ${d.name}`);
    const P = await openPage(d, EDITOR);
    await waitFor(() => P.ev(`document.querySelectorAll('.slide-row').length === 12`), 15000);
    await sleep(600);

    // ⚙예배 메뉴
    await P.press("#menu-service-btn");
    await P.shot(`${pre}${d.tag}-service-menu.png`);
    check("⚙예배 메뉴: 예전 창 없음 · “사운드…” 항목(탭으로 간다)", await P.ev(`!document.getElementById('sound-btn') && !document.getElementById('sound-modal') && !!document.getElementById('sound-open')?.getClientRects().length`));
    await P.ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(200);

    // 리스트 썸네일
    if (d.phone) { await P.press('#mobile-tabs button[data-pane="list"]'); }
    await P.ev(`document.querySelector('.slide-row[data-id="${ids[1]}"]')?.scrollIntoView({ block: "start" })`);
    await sleep(200);
    await P.shot(`${pre}${d.tag}-list.png`);
    const IPAD = !d.phone && d.w <= 1200;   // 768~1200px: 스피커는 줄의 종류 글자 앞(.sound-meta)
    const vis = (sel) => `[...document.querySelectorAll('.slide-row')].filter((r) => [...r.querySelectorAll('${sel}')].some((m) => m.getClientRects().length)).map((r) => r.dataset.id)`;
    const marked = await P.ev(vis(IPAD ? ".row-meta .sound-meta" : ".thumb .sound-thumb"));
    if (IPAD) check("아이패드 폭: 썸네일 스피커는 숨기고 줄에만", (await P.ev(vis(".thumb .sound-thumb"))).length === 0);
    check("리스트: 소리 나는 장에만 스피커(2장 영상 · 3~12장 트랙 · 1장 없음)", marked && marked.length === 11 && !marked.includes(ids[0]), `${marked?.length}장`);
    const tip = await P.ev(`document.querySelector('.slide-row[data-id="${ids[6]}"] .sound-thumb')?.title`);
    check("스피커 풍선 = 트랙 이름(겹치면 둘 다)", /합성 전주곡/.test(tip || "") && /합성 후주곡/.test(tip || ""), tip);
    const tip2 = await P.ev(`document.querySelector('.slide-row[data-id="${ids[1]}"] .sound-thumb')?.title`);
    check("영상 장 스피커 풍선 = 소리 켠 영상", /소리 켠 영상/.test(tip2 || ""), tip2);
    if (IPAD) {
      // 발표중 배지(왼쪽 위)·접속자 이름표(아래)가 52px 썸네일을 덮어도 스피커·제목이 보인다
      await P.ev(`(() => { const r = document.querySelector('.slide-row[data-id="${ids[2]}"]'); r.classList.add('presenting'); const p = document.createElement('span'); p.className = 'peer-mark'; p.textContent = '합성 편집자'; r.querySelector('.thumb').appendChild(p); })()`);
      const fit = await P.ev(`(() => { const r = document.querySelector('.slide-row[data-id="${ids[2]}"]'); const m = r.querySelector('.sound-meta').getBoundingClientRect(), t = r.querySelector('.thumb').getBoundingClientRect(), l = r.querySelector('.label').getBoundingClientRect(), b = r.querySelector('.badge').getBoundingClientRect();
        const apart = (a, c) => a.right <= c.left || a.left >= c.right || a.bottom <= c.top || a.top >= c.bottom;
        return { outThumb: apart(m, t), offLabel: apart(m, l), offBadge: apart(m, b), w: Math.round(m.width), labelW: Math.round(l.width) }; })()`);
      await P.ev(`document.querySelector('.slide-row[data-id="${ids[2]}"]').scrollIntoView({ block: "center" })`);
      await P.shot(`${pre}${d.tag}-list-presenting.png`);
      check("아이패드: 발표중·이름표가 있어도 스피커는 썸네일 밖 · 종류·제목과 안 겹침", fit.outThumb && fit.offLabel && fit.offBadge && fit.w <= 24 && fit.labelW >= 80, JSON.stringify(fit));
      await P.ev(`(() => { const r = document.querySelector('.slide-row[data-id="${ids[2]}"]'); r.classList.remove('presenting'); r.querySelector('.peer-mark')?.remove(); })()`);
    } else {
      const fit = await P.ev(`(() => { const m = document.querySelector('.slide-row[data-id="${ids[2]}"] .sound-thumb'), t = m?.closest('.thumb'); if (!m) return null; const a = m.getBoundingClientRect(), b = t.getBoundingClientRect(); return { inside: a.left >= b.left && a.right <= b.right + 0.5 && a.top >= b.top && a.bottom <= b.bottom + 0.5, w: Math.round(a.width) }; })()`);
      check("리스트 스피커는 썸네일 안(작게)", fit?.inside && fit.w <= 24, JSON.stringify(fit));
    }

    if (BEFORE) {   // 예전: ⚙예배 → 사운드 트랙… 창
      await P.press("#menu-service-btn");
      await P.press("#sound-btn");
      await sleep(500);
      await P.shot(`${pre}${d.tag}-sound-modal.png`);
      await P.press("#sound-close");
      if (d.phone) await P.press('#mobile-tabs button[data-pane="list"]');
      await P.press("#view-tiles");
      await sleep(600);
      await P.shot(`${pre}${d.tag}-tiles.png`);
      await P.close();
      continue;
    }
    // 사운드 탭
    if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]');
    else if (d.touch) await P.press("#props-toggle");
    await P.press("#ptab-sound");
    await waitFor(() => P.ev(`!document.getElementById('sound-pane').hidden && document.querySelectorAll('#sound-list .sound-row').length === 2`));
    await P.shot(`${pre}${d.tag}-sound-tab.png`);
    const tab = await P.ev(`({ n: document.getElementById('ptab-sound-n').textContent, props: document.getElementById('props-pane').hidden,
      rows: [...document.querySelectorAll('#sound-list .sound-row')].map((r) => ({ name: r.querySelector('.sd-name').value, where: r.querySelector('.sd-where').innerText.replace(/\\s+/g, ' ') })),
      videos: [...document.querySelectorAll('#sound-videos .sd-video')].map((r) => r.innerText.replace(/\\s+/g, ' ')) })`);
    const aria = await P.ev(`document.getElementById('ptab-sound').getAttribute('aria-label')`);
    check("탭 수 = 트랙 2 + 소리 켠 영상 장 2 = 4 · 읽는 이름 “사운드 4개” · 속성은 숨김", tab.n === "4" && aria === "사운드 4개" && tab.props, JSON.stringify([tab.n, aria]));
    check("트랙마다 재생 장: 전주곡 3–8장(6장) · 후주곡 7장(숨김)–12장(6장)",
      /3장 – 8장 6장/.test(tab.rows[0]?.where) && /7장 숨김 – 12장 6장/.test(tab.rows[1]?.where), JSON.stringify(tab.rows));
    check("소리 켠 영상 묶음: 2장(영상) · 11장(배경 영상) — 음소거 영상(10장)은 없다",
      tab.videos.length === 2 && /^2장/.test(tab.videos[0]) && /영상/.test(tab.videos[0]) && /^11장/.test(tab.videos[1]) && /배경 영상/.test(tab.videos[1]), JSON.stringify(tab.videos));
    const inside = await P.ev(`(() => { const p = document.querySelector('.col.panel').getBoundingClientRect(); const bad = [...document.querySelectorAll('#sound-pane button, #sound-pane input, #sound-pane select')].filter((e) => e.getClientRects().length && e.type !== 'file').filter((e) => { const r = e.getBoundingClientRect(); return r.left < p.left - 0.5 || r.right > p.right + 0.5; }).map((e) => e.className || e.tagName); return { bad, docW: document.documentElement.scrollWidth, vw: innerWidth }; })()`);
    check("사운드 탭의 단추·입력칸이 패널 안 · 페이지가 옆으로 넘치지 않는다", inside.bad.length === 0 && inside.docW <= inside.vw, JSON.stringify(inside));
    if (d.touch) {
      const small = await P.ev(`[...document.querySelectorAll('#sound-pane button, .panel-tab, #sound-pane select, #sound-pane input:not([type=file]):not([type=checkbox]), #sound-pane .sd-check')]
        .filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { c: (e.className || e.tagName) + "", h: Math.round(r.height), w: Math.round(r.width) }; })
        .filter((x) => x.h < 44 || (/sd-jump|panel-tab|danger|sd-check/.test(x.c) && x.w < 44))`);
      const cb = await P.ev(`Math.round(document.querySelector('#sound-pane input[type=checkbox]').getBoundingClientRect().width)`);
      check("손가락 기기: 탭·장 번호·삭제·이름·고르기·반복 44px(체크 상자 24px)", small.length === 0 && cb >= 24, JSON.stringify({ small, cb }));
    }

    // 장 번호 → 그 장으로
    const lastJump = `#sound-list .sound-row:nth-child(2) [data-fkey$=":e"]`;
    await P.press(lastJump);
    await sleep(300);
    const sel = await P.ev(`({ sel: document.querySelector('.slide-row.primary')?.dataset.id, pane: document.body.dataset.pane || null, fk: document.activeElement?.dataset?.fkey || null })`);
    check(`장 번호(12장)를 누르면 그 장이 골라진다${d.phone ? " · 휴대폰은 편집 화면으로" : ""}`, sel.sel === ids[11] && (!d.phone || sel.pane === "canvas"), JSON.stringify(sel));
    // 리뷰 1: 단추에 포커스가 남은 채 남이 트랙을 더한다 → 목록이 따라온다(예전: 탭을 바꿀 때까지 2줄 그대로)
    const extra = (await api("add_track", { service_id: S, url: "/uploads/synthetic-extra.mp3", name: "합성 남이 더한 곡", start_slide_id: ids[3], end_slide_id: ids[4] })).track_id;
    const follow = await waitFor(() => P.ev(`document.querySelectorAll('#sound-list .sound-row').length === 3 && document.getElementById('ptab-sound-n').textContent === "5"`));
    const fk2 = await P.ev(`document.activeElement?.dataset?.fkey || null`);
    check("장 번호를 누른 뒤 남이 트랙을 더해도 사운드 탭이 따라온다(3줄 · 수 5)" + (sel.fk ? " · 포커스는 같은 단추" : ""), follow && (!sel.fk || fk2 === sel.fk), JSON.stringify({ before: sel.fk, after: fk2 }));
    await api("remove_track", { service_id: S, track_id: extra });
    await waitFor(() => P.ev(`document.querySelectorAll('#sound-list .sound-row').length === 2`));

    if (d.tag === "desktop-1440") {
      // 이름 고치기 · 구간 바꾸기 → 저장 + 썸네일 따라옴
      await P.ev(`(() => { const i = document.querySelector('#sound-list .sound-row .sd-name'); i.value = '합성 전주곡 A'; i.dispatchEvent(new Event('change')); })()`);
      await waitFor(async () => (await api("list_tracks", { service_id: S })).tracks?.[0]?.name === "합성 전주곡 A" || (await api("get_service", { service_id: S })).tracks?.[0]?.name === "합성 전주곡 A");
      const svc = await api("get_service", { service_id: S });
      check("트랙 이름 고치기 저장", svc.tracks[0].name === "합성 전주곡 A");
      await P.ev(`(() => { const s = document.querySelectorAll('#sound-list .sound-row')[1].querySelectorAll('.sd-range select')[1]; s.value = ${JSON.stringify(ids[8])}; s.dispatchEvent(new Event('change')); })()`);
      await waitFor(() => P.ev(`/7장 – 9장/.test(document.querySelectorAll('#sound-list .sd-where')[1]?.innerText.replace(/\\s+/g, ' '))`));
      const after = await P.ev(`[...document.querySelectorAll('.slide-row')].filter((r) => r.querySelector('.sound-thumb')).length`);
      check("후주곡 끝을 9장으로 → 재생 7–9장 · 썸네일 스피커 = 2 · 3~9 · 11장(배경 영상) = 9장", after === 9, `${after}장`);
      // 빼기 = 앱 안 확인창(취소)
      P.dlg.accept = false;
      await P.press("#sound-list .sound-row:nth-child(2) .danger");
      await sleep(400);
      check("트랙 빼기는 앱 안 확인창(취소하면 그대로)", P.dialogs.some((x) => /후주곡/.test(x.text || x)) && (await api("get_service", { service_id: S })).tracks.length === 2, JSON.stringify(P.dialogs.slice(-1)));
      P.dlg.accept = true;
      // 끝이 시작보다 앞(전주곡 3장 → 끝 2장) — 음수 장 수 대신 안내 · 썸네일 표시도 없다
      await api("update_track", { service_id: S, track_id: svc.tracks[0].id, fields: { end_slide_id: ids[1] } });
      const backOk = await waitFor(() => P.ev(`/구간 없음 — 끝이 시작보다 앞\\(발표에서 재생 안 됨\\)/.test(document.querySelector('#sound-list .sd-where')?.innerText || "")`));
      const backTxt = await P.ev(`document.querySelector('#sound-list .sd-where')?.innerText`);
      check("끝이 시작보다 앞인 트랙 = “구간 없음 — 끝이 시작보다 앞” (음수 장 수 없음)", backOk && !/-\d+장/.test(backTxt || ""), backTxt);
      await api("update_track", { service_id: S, track_id: svc.tracks[0].id, fields: { end_slide_id: ids[7] } });
      // 탭 줄 키보드: [사운드]에서 ← = [속성]
      await P.ev(`document.getElementById('ptab-sound').focus()`);
      await P.c.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
      await P.c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
      await sleep(200);
      const kb = await P.ev(`({ props: !document.getElementById('props-pane').hidden, focus: document.activeElement?.id, ti: [...document.querySelectorAll('.panel-tab')].map((b) => b.tabIndex), sel: document.querySelector('.slide-row.primary')?.dataset.id })`);
      check("탭 줄 ←: [속성]으로 · 포커스 따라감 · 고른 탭만 tabIndex 0 · 장은 안 넘어감", kb.props && kb.focus === "ptab-props" && kb.ti[0] === 0 && kb.ti.slice(1).every((t) => t === -1) && kb.sel === ids[11], JSON.stringify(kb));
      await P.press("#ptab-sound");
      // 탭 바꾸기 = 속성으로 돌아오기
      await P.press("#ptab-props");
      check("[속성] 탭으로 돌아온다", await P.ev(`!document.getElementById('props-pane').hidden && document.getElementById('sound-pane').hidden`));
      // 되돌려 둔다(다른 기기 사진이 같게)
      await api("update_track", { service_id: S, track_id: svc.tracks[1].id, fields: { end_slide_id: null } });
      await api("update_track", { service_id: S, track_id: svc.tracks[0].id, fields: { name: "합성 전주곡" } });
    } else if (d.phone) {
      await P.press('#mobile-tabs button[data-pane="props"]');
      check("휴대폰: 속성 탭을 다시 열면 사운드 탭이 그대로", await P.ev(`!document.getElementById('sound-pane').hidden`));
      await P.press("#ptab-props");
      await P.press('#mobile-tabs button[data-pane="list"]');
    } else {
      await P.press("#ptab-props");
      await P.ev(`document.body.classList.remove('props-open')`);
    }

    // 타일 보기
    await P.press("#view-tiles");
    await waitFor(() => P.ev(`document.querySelectorAll('.tile').length === 12`));
    await sleep(300);
    await P.shot(`${pre}${d.tag}-tiles.png`);
    const tiles = await P.ev(`(() => {
      const marked = [...document.querySelectorAll('.tile')].filter((t) => t.querySelector('.thumb .sound-thumb')).length;
      const overlap = [...document.querySelectorAll('.tile .sound-thumb')].some((m) => { const a = m.getBoundingClientRect(); return [...m.closest('.tile').querySelectorAll('.cap button')].filter((b) => b.getClientRects().length).some((b) => { const r = b.getBoundingClientRect(); return !(r.right <= a.left || r.left >= a.right || r.bottom <= a.top || r.top >= a.bottom); }); });
      return { marked, overlap };
    })()`);
    check("타일: 소리 나는 11장에 스피커 · 편집·숨기기·지우기 단추와 겹치지 않는다", tiles.marked === 11 && !tiles.overlap, JSON.stringify(tiles));
    // 타일 보기에서 ⚙예배 → 사운드… = 리스트로 돌아와 사운드 탭(아이패드는 서랍, 휴대폰은 속성 화면)
    await P.press("#menu-service-btn");
    await P.press("#sound-open");
    await sleep(400);
    const via = await P.ev(`({ list: !document.getElementById('edit-view').hidden, sound: !document.getElementById('sound-pane').hidden,
      shown: (() => { const r = document.getElementById('sound-pane').getBoundingClientRect(); return r.width > 100 && r.left < innerWidth && r.right > 0; })(),
      open: document.body.classList.contains('props-open'), pane: document.body.dataset.pane || null })`);
    check("타일에서 ⚙예배 → 사운드… = 리스트 + 사운드 탭이 보인다" + (d.phone ? "(휴대폰 속성 화면)" : d.touch ? "(아이패드 서랍)" : ""),
      via.list && via.sound && via.shown && (!d.touch || via.open) && (!d.phone || via.pane === "props"), JSON.stringify(via));
    if (d.phone) await P.press('#mobile-tabs button[data-pane="list"]');
    else if (d.touch) await P.press("#props-close");

    check("페이지 오류 없음", P.errors.length === 0, P.errors.join(" | ").slice(0, 300));
    await P.close();
  }

  // 발표 화면(출력)에는 스피커가 없다
  if (!BEFORE) {
    const out = await openPage(DEVICES[0], `${BASE}/presenter/?start=${S}`);
    await sleep(2500);
    const any = await out.ev(`!!document.querySelector('.sound-thumb, .sound-mark')`);
    check("발표 화면(출력)에 스피커 표시가 없다", !any);
    await out.close();
  }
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
