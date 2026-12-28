#!/usr/bin/env bun
// 올린 파일 보관함(2026-12-28 오너 요청) — 로컬 wrangler dev + 헤드리스 크롬. 합성 데이터만(ffmpeg로 만든 소리·영상·그림).
//   bun run cloud/test/e2e-media.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8802 · CDP 9352 · 임시 저장 폴더)
//
// 보는 것(데스크톱 1440 · 아이패드 820 · 휴대폰 390):
//   · ⚙예배 → 올린 파일… = 보기만(고르기 단추 없음) · 줄마다 이름·종류·크기·올린 날·쓰는 곳·“자동 삭제 없음”
//   · ▶ 미리 듣기 = 누를 때만 · 한 번에 하나 · 창을 닫으면 멈춘다 · 편집기 캔버스는 그대로 음소거
//   · 고르기 = 같은 주소(새로 올리지 않음): 사운드 트랙 · 영상 요소 · 배경(배경 창) · 배경(속성 칸) · 이미지 도구 · 이미지 바꾸기
//   · 이미 쓰는 자리의 “보관: 자동 삭제 없음”(사운드 탭 트랙 · 영상 속성)
//   · 창 안 “새로 올리기”로 같은 파일을 다시 올리면 저장된 것을 그대로(음원 수 그대로)
//   · 손가락 기기 44px · 창이 화면 안 · 옆으로 넘치지 않음 · 아이패드: 서랍에서 연 창을 눌러도 서랍이 안 닫힌다
//   · 검토자·자동화 봇 = 403 · 검토자 편집기엔 단추 없음 · 공개 보기 링크로는 목록을 못 본다 · 기본 대화상자 없음
// 배포판에는 절대 돌리지 않는다(localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs } from "./_dialog-hook.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8802);
const CDP = Number(process.env.E2E_CDP_PORT || 9352);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-media-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(SHOTS, { recursive: true });
const persist = join(work, "wrangler-state");
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn().catch(() => false)) return true; await sleep(100); } return false; };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });

async function call(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function api(tool, args = {}, who = ED) {
  const r = await call(who, tool, args);
  if (r.status !== 200) throw new Error(`${tool} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function upload(filename, bytes, extra = {}) {
  const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  const c = await api("create_upload", { filename, bytes: bytes.length, sha256: sha, ...extra });
  if (c.already) return c.url;
  const r = await fetch(new URL(c.urls[0], BASE), { method: "PUT", headers: { "content-type": c.content_type }, body: bytes });
  if (!r.ok) throw new Error("PUT " + r.status);
  return (await api("finish_upload", { upload_id: c.upload_id })).url;
}

// 합성 파일(ffmpeg) — 소리 3초 · H.264 영상 2초 · 그림 한 장
const ff = (args, out) => { const r = Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", ...args, out]); if (r.exitCode) throw new Error("ffmpeg " + r.stderr); return out; };
const F = {
  song: ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "aac", "-b:a", "64k"], join(work, "합성 전주곡.m4a")),
  tall: ff(["-f", "lavfi", "-i", "testsrc=size=180x320:rate=15:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "합성 세로 영상.mp4")),
  loop: ff(["-f", "lavfi", "-i", "testsrc=size=320x180:rate=15:duration=2", "-f", "lavfi", "-i", "sine=frequency=660:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "-movflags", "+faststart"], join(work, "합성 물결 루프.mp4")),
  logo: ff(["-f", "lavfi", "-i", "testsrc=size=640x360:duration=1", "-frames:v", "1"], join(work, "합성 로고.png")),
};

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
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable"); await c.send("DOM.enable");
  await c.send("Network.setExtraHTTPHeaders", { headers: as(who) });
  // 헤드리스 크롬은 사용자 동작 없이 소리 재생을 막을 수 있다 — 자동 재생 허용(실제 기기는 ▶ 누르기가 사용자 동작)
  await c.send("Emulation.setAutoDarkModeOverride", {}).catch(() => {});
  const errors = [], dialogs = [], dlg = { accept: true };
  c.on((m) => { if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text); });
  await wireDialogs(c, dialogs, dlg, { text: true });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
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
  const press = async (sel) => {
    await ev(`document.querySelector(${JSON.stringify(sel)})?.scrollIntoView({ block: "nearest" })`);
    const b = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); if (!r.width) return null; return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!b) throw new Error(`없음(또는 안 보임): ${sel}`);
    if (d.touch) await tapAt(b.x, b.y); else await clickAt(b.x, b.y);
    await sleep(250);
  };
  const setFile = async (sel, path) => {
    const doc = await c.send("DOM.getDocument", {});
    const q = await c.send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: sel });
    await c.send("DOM.setFileInputFiles", { nodeId: q.result.nodeId, files: [path] });
  };
  return { c, ev, shot, press, setFile, errors, dialogs, dlg, close: () => browser.send("Target.closeTarget", { targetId }) };
}

const DEVICES = [
  { tag: "desktop-1440", name: "데스크톱 1440×900", w: 1440, h: 900, dpr: 1, touch: false },
  { tag: "ipad-820", name: "아이패드 세로 820×1180", w: 820, h: 1180, dpr: 2, touch: true, ipad: true },
  { tag: "phone-390", name: "휴대폰 390×844", w: 390, h: 844, dpr: 3, touch: true, phone: true },
];

// 창 안 줄을 이름으로 — "고르기"·"▶"
const rowSel = (label) => `[...document.querySelectorAll('#media-list .media-row')].find((r) => r.querySelector('.media-name').textContent.includes(${JSON.stringify(label)}))`;
async function pressInRow(P, label, cls) {
  const id = `mr-${Math.random().toString(36).slice(2, 8)}`;
  const ok = await P.ev(`(() => { const r = ${rowSel(label)}; const b = r?.querySelector('${cls}'); if (!b) return false; b.id = '${id}'; return true; })()`);
  if (!ok) throw new Error(`줄 단추 없음: ${label} ${cls}`);
  await P.press(`#${id}`);
}
const modalOpen = (P) => P.ev(`!document.getElementById('media-modal').hidden && document.querySelectorAll('#media-list .media-row').length > 0`);

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  if (mem.exitCode) throw new Error("멤버 등록 실패 " + mem.stderr.toString().slice(-200));

  // 이미 올린 파일 셋(지난주에 쓴 것처럼) + 합성 예배
  const URL_SONG = await upload("합성 전주곡.m4a", readFileSync(F.song), { duration: 3 });
  const URL_LOOP = await upload("합성 물결 루프.mp4", readFileSync(F.loop), { duration: 2, width: 320, height: 180, codec: "avc1" });
  const URL_LOGO = await upload("합성 로고.png", readFileSync(F.logo), { width: 640, height: 360 });
  const OLD = (await api("create_service", { title: "합성 지난주 예배", date: "2030-12-15", worship_part: "1부" })).service_id;
  const o1 = (await api("add_slide", { service_id: OLD, background: { type: "video", url: URL_LOOP, loop: true, muted: true }, elements: [] })).slide_id;
  await api("add_track", { service_id: OLD, url: URL_SONG, name: "합성 지난주 전주", start_slide_id: o1 });

  // ── 서버 규칙(역할 · 공개 보기) ───────────────────────────────────────
  const counts0 = (await api("list_media", {})).counts;
  check("목록(편집자) = 영상 1 · 음원 1 · 이미지 1", counts0.video === 1 && counts0.audio === 1 && counts0.image === 1, JSON.stringify(counts0));
  const rv = await call(RV, "list_media", {}), rvUse = await call(RV, "use_media", { url: URL_SONG }), bot = await call(BOT, "list_media", {});
  check("검토자·자동화 봇은 목록·고르기 거절(403)", rv.status === 403 && rvUse.status === 403 && bot.status === 403, `${rv.status} ${rvUse.status} ${bot.status}`);
  const link = await api("create_view_link", { service_id: OLD });
  const tok = (link.url || "").split("/v/")[1] || "";
  const pub = await Promise.all([`/v/${tok}/api/tools/list_media`, `/v/${tok}/list_media`, `/v/${tok}/m/list_media`].map((p) => fetch(BASE + p, { method: "POST" }).then((r) => r.status)));
  const data = await (await fetch(`${BASE}/v/${tok}/data`)).text();
  check("공개 보기 링크로는 목록을 못 본다(경로 없음 · data에 목록 없음)", pub.every((s) => s >= 400) && !/uploaded_by|media_usage|"counts"/.test(data), pub.join(","));

  const S = (await api("create_service", { title: "합성 이번 주 예배", date: "2030-12-22", worship_part: "1부" })).service_id;
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await api("add_slide", { service_id: S, elements: [{ type: "text", text: `합성 ${i + 1}장`, x: 0.1, y: 0.35, w: 0.8, h: 0.3, size: 7, align: "center", color: "#ffffff" }] })).slide_id);
  const EDITOR = `${BASE}/editor/?service=${S}`;

  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  // 검토자 편집기 — 단추가 없다
  {
    const P = await openPage(DEVICES[0], EDITOR, RV);
    await waitFor(() => P.ev(`document.body.classList.contains('cloud') && document.querySelectorAll('.slide-row').length === 4`), 15000);
    await sleep(500);
    const r = await P.ev(`({ open: document.getElementById('media-open').hidden, sound: document.getElementById('sound-pick').hidden, bg: document.getElementById('bg-lib-btn').hidden })`);
    check("검토자 편집기: 올린 파일 메뉴·고르기 단추 없음", r.open && r.sound && r.bg, JSON.stringify(r));
    await P.close();
  }

  for (const d of DEVICES) {
    console.log(`\n── ${d.name}`);
    const P = await openPage(d, EDITOR);
    await waitFor(() => P.ev(`document.body.classList.contains('cloud') && !document.getElementById('media-open').hidden && document.querySelectorAll('.slide-row').length >= 4`), 15000);
    await sleep(500);

    // ── ⚙예배 → 올린 파일… (보기만) ──
    await P.press("#menu-service-btn");
    await P.press("#media-open");
    await waitFor(() => modalOpen(P));
    await sleep(400);
    await P.shot(`${d.tag}-media-browse.png`);
    const browse = await P.ev(`({ rows: [...document.querySelectorAll('#media-list .media-row')].map((r) => ({ name: r.querySelector('.media-name').textContent, meta: r.querySelector('.media-meta').textContent, uses: r.querySelector('.media-uses').textContent, keep: r.querySelector('.media-keep').textContent, play: !!r.querySelector('.media-play'), pick: !!r.querySelector('.media-pick') })),
      upload: document.getElementById('media-upload').hidden, count: document.getElementById('media-count').textContent, chips: [...document.querySelectorAll('#media-kinds .clib-chip')].map((b) => b.textContent) })`);
    const song = browse.rows.find((r) => r.name.includes("전주곡"));
    check("보기: 셋 다 · 고르기·새로 올리기 없음 · 종류 칩(전체·영상·음원·이미지)", browse.rows.length >= 3 && browse.rows.every((r) => !r.pick) && browse.upload && browse.chips.length === 4, JSON.stringify(browse.chips));
    check("줄 = 이름 · 종류·크기·올린 날·올린 사람 · 쓰는 곳 · “자동 삭제 없음”", song && /음원 · \d+KB · .*올림 · editor/.test(song.meta) && /합성 (지난주|이번 주) 예배\(12\/(15|22)\) 트랙/.test(song.uses) && browse.rows.every((r) => r.keep === "자동 삭제 없음"), JSON.stringify(song));
    check("▶ 미리 듣기는 음원·영상에만", browse.rows.filter((r) => r.play).length === 2 && !browse.rows.find((r) => r.name.includes("로고")).play);
    // 미리 듣기·보기: 한 번에 하나 · 캔버스는 음소거 그대로 · 창 위쪽 칸(#media-player)에서 재생 — 줄 높이는 그대로
    const rowH = () => P.ev(`[...document.querySelectorAll('#media-list .media-row')].map((r) => Math.round(r.getBoundingClientRect().height))`);
    const h0 = await rowH();
    await pressInRow(P, "전주곡", ".media-play");
    await waitFor(() => P.ev(`(() => { const a = document.querySelector('#media-player audio'); return a && !a.paused && a.currentTime > 0; })()`), 5000);
    const p1 = await P.ev(`({ a: !document.querySelector('#media-player audio')?.paused, name: document.getElementById('mp-name').textContent, stage: document.getElementById('mp-stage').hidden, bar: !!document.querySelector('#mp-bar .playbar .pb-track'), on: ${rowSel("전주곡")}.querySelector('.media-play').classList.contains('on') })`);
    const h1 = await rowH();
    await pressInRow(P, "물결", ".media-play");
    await waitFor(() => P.ev(`(() => { const v = document.querySelector('#media-player video'); return v && !v.paused && v.videoWidth > 0; })()`), 5000);
    const p2 = await P.ev(`({ audios: document.querySelectorAll('#media-modal audio').length, v: !document.querySelector('#media-player video')?.paused, name: document.getElementById('mp-name').textContent, songOn: ${rowSel("전주곡")}.querySelector('.media-play').classList.contains('on'), canvasMuted: [...document.querySelectorAll('#preview video')].every((x) => x.muted), fs: document.querySelector('#media-player video').disablePictureInPicture && !document.querySelector('#media-player video').controls })`);
    check("▶ = 누를 때만 · 창 위 미리 보기 칸(이름 · 플레이바) · 다른 줄을 누르면 앞의 것은 멈춘다(한 번에 하나) · 캔버스 영상은 음소거 · 기본 조작·PIP 없음",
      p1.a && /전주곡/.test(p1.name) && p1.stage && p1.bar && p1.on && p2.audios === 0 && p2.v && /물결/.test(p2.name) && !p2.songOn && p2.canvasMuted && p2.fs, JSON.stringify({ p1, p2 }));
    check("재생해도 줄 높이가 그대로", JSON.stringify(h0) === JSON.stringify(h1) && JSON.stringify(h0) === JSON.stringify(await rowH()), JSON.stringify({ h0, h1 }));
    // ▶ 단추 아이콘 노드가 재생 중 바뀌지 않는다(예전: timeupdate마다 svg를 갈아 끼워 깜빡였다)
    await P.ev(`(() => { const b = ${rowSel("물결")}.querySelector('.media-play'); window.__ic = b.querySelector('svg'); window.__icUse = b.querySelector('use'); window.__icMut = 0; window.__lbMut = 0;
      new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'childList') window.__icMut++; else if (m.attributeName === 'aria-label') window.__lbMut++; } }).observe(b, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] });
      const pb = document.querySelector('#mp-bar .pb-play'); window.__pbMut = 0; new MutationObserver((ms) => { window.__pbMut += ms.length; }).observe(pb, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] }); })()`);
    const t0 = await P.ev(`document.querySelector('#media-player video').currentTime`);
    await sleep(3000);   // 2초 영상이라 한 번 끝나고 — 끝(ended)에서 한 번 바뀌는 것만 허용
    const ic = await P.ev(`(() => { const b = ${rowSel("물결")}.querySelector('.media-play'); return { same: b.querySelector('svg') === window.__ic && b.querySelector('use') === window.__icUse, mut: window.__icMut, lb: window.__lbMut, pb: window.__pbMut, href: b.querySelector('use').getAttribute('href') }; })()`);
    check("재생 중 ▶ 단추의 아이콘 노드는 그대로(갈아 끼우지 않음) · 상태가 바뀔 때만 이름이 바뀐다 · 플레이바 ▶도 틱마다 다시 쓰지 않는다", ic.same && ic.mut === 0 && ic.lb <= 1 && ic.pb <= 3 && t0 >= 0, JSON.stringify(ic));
    // 영상 크기 — 창 너비의 대부분(휴대폰은 화면 너비) · 비율 그대로 · 화면 높이를 넘지 않는다
    await pressInRow(P, "물결", ".media-play");   // 끝났으면 다시 재생
    await sleep(300);
    const vs = await P.ev(`(() => { const v = document.querySelector('#media-player video'); const b = v.getBoundingClientRect(); const m = document.querySelector('#media-modal .modal').getBoundingClientRect();
      const r = v.videoWidth / v.videoHeight; const cw = Math.min(b.width, b.height * r), ch = Math.min(b.height, b.width / r);
      return { cw: Math.round(cw), ch: Math.round(ch), bw: Math.round(b.width), bh: Math.round(b.height), mw: Math.round(m.width), vw: innerWidth, vh: innerHeight, bottom: Math.round(b.bottom), ratio: +(cw / ch).toFixed(3), want: +r.toFixed(3) }; })()`);
    const wide = d.phone ? vs.cw >= vs.vw * 0.9 : vs.cw >= vs.mw * 0.6;
    check(`영상 미리 보기가 크다(${d.phone ? "화면 너비" : "창 너비의 60%↑"}) · 비율 그대로 · 화면 높이 안`, wide && Math.abs(vs.ratio - vs.want) < 0.02 && vs.bottom <= vs.vh && vs.bh <= vs.vh * 0.5 + 1, JSON.stringify(vs));
    await P.shot(`${d.tag}-media-preview.png`);
    // 닫기 = 목록으로 — 칸이 닫히고 줄엔 남은 글자 없음
    await P.press("#mp-close");
    await sleep(200);
    const shut = await P.ev(`({ hidden: document.getElementById('media-player').hidden, media: document.querySelectorAll('#media-modal audio, #media-modal video').length, leftover: [...document.querySelectorAll('#media-list .media-row')].some((r) => /\\d:\\d\\d \\//.test(r.textContent)), on: document.querySelectorAll('#media-list .media-play.on').length })`);
    check("✕ 닫기 = 칸 닫힘 · 미리 보기 요소 없음 · 줄에 “0:00 / –” 같은 남은 글자 없음 · ▶ 원래대로", shut.hidden && shut.media === 0 && !shut.leftover && shut.on === 0, JSON.stringify(shut));
    await pressInRow(P, "전주곡", ".media-play");
    await waitFor(() => P.ev(`!!document.querySelector('#media-player audio') && !document.querySelector('#media-player audio').paused`), 5000);
    // 찾기
    await P.ev(`(() => { const q = document.getElementById('media-query'); q.value = '지난주 전주'; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await waitFor(() => P.ev(`document.querySelectorAll('#media-list .media-row').length === 1`), 4000);
    check("찾기 = 트랙 이름(“지난주 전주”) → 음원 하나 · 찾기는 미리 듣기를 멈춘다(칸도 닫힘)", await P.ev(`document.querySelectorAll('#media-list .media-row').length === 1 && !!${rowSel("전주곡")} && ![...document.querySelectorAll('#media-modal audio, #media-modal video')].some((m) => !m.paused) && document.getElementById('media-player').hidden`));
    await P.press("#media-close");
    check("닫으면 소리가 멈춘다 · 창 안 미리 듣기 요소가 남지 않는다", await P.ev(`document.getElementById('media-modal').hidden && ![...document.querySelectorAll('audio, video')].some((m) => !m.paused && !m.muted) && !document.querySelector('#media-modal audio, #media-modal video') && document.getElementById('media-player').hidden`));

    // ── 사운드 탭: 올린 음원에서 고르기 → 트랙 ──
    if (d.phone) await P.press('#mobile-tabs button[data-pane="props"]');
    else if (d.touch) await P.press("#props-toggle");
    await P.press("#ptab-sound");
    const before = (await api("list_tracks", { service_id: S })).tracks.length;
    await P.press("#sound-pick");
    await waitFor(() => modalOpen(P));
    await sleep(300);
    const pk = await P.ev(`({ title: document.getElementById('media-title').textContent, rows: [...document.querySelectorAll('#media-list .media-row')].map((r) => r.querySelector('.media-name').textContent), chips: document.getElementById('media-kinds').hidden, upload: !document.getElementById('media-upload').hidden, accept: document.getElementById('media-file').accept })`);
    check("트랙 고르기 = 음원만(종류 칩 없음) · 새로 올리기(음원) 있음", pk.rows.length === 1 && /전주곡/.test(pk.rows[0]) && pk.chips && pk.upload && pk.accept === "audio/*", JSON.stringify(pk));
    await P.shot(`${d.tag}-media-pick-audio.png`);
    if (d.touch) {
      const small = await P.ev(`[...document.querySelectorAll('#media-modal button, #media-modal .media-upload, #media-query')].filter((e) => e.getClientRects().length).map((e) => { const r = e.getBoundingClientRect(); return { c: (e.id || e.className) + "", h: Math.round(r.height), w: Math.round(r.width) }; }).filter((x) => x.h < 44 || x.w < 44)`);
      check("손가락 기기: 창의 단추·찾기 칸 44px", small.length === 0, JSON.stringify(small));
    }
    // 고르기 창에서 듣는 동안에도 [고르기]가 보인다(칸 안) — 그리고 닫기
    await pressInRow(P, "전주곡", ".media-play");
    await waitFor(() => P.ev(`!document.getElementById('media-player').hidden`), 4000);
    const pr = await P.ev(`(() => { const b = document.getElementById('mp-pick'); const r = b.getBoundingClientRect(); return { shown: !b.hidden && r.width > 0, inView: r.top >= 0 && r.bottom <= innerHeight, h: Math.round(r.height), close: !document.getElementById('mp-close').hidden }; })()`);
    check("고르기 창: 듣는 중에도 칸 안 [고르기]가 화면 안 · [닫기] 있음", pr.shown && pr.inView && pr.close && (!d.touch || pr.h >= 44), JSON.stringify(pr));
    if (d.touch) await P.shot(`${d.tag}-media-pick-playing.png`);
    await P.press("#mp-close");
    const fit = await P.ev(`(() => { const m = document.querySelector('#media-modal .modal').getBoundingClientRect(); return { inside: m.left >= -0.5 && m.right <= innerWidth + 0.5 && m.top >= -0.5 && m.bottom <= innerHeight + 0.5, docW: document.documentElement.scrollWidth, vw: innerWidth, rowOver: [...document.querySelectorAll('#media-list .media-row')].some((r) => r.scrollWidth > r.clientWidth + 1) }; })()`);
    check("창이 화면 안 · 페이지·줄이 옆으로 넘치지 않는다", fit.inside && fit.docW <= fit.vw && !fit.rowOver, JSON.stringify(fit));
    await pressInRow(P, "전주곡", ".media-pick");
    await waitFor(async () => (await api("list_tracks", { service_id: S })).tracks.length === before + 1, 6000);
    const tr = (await api("list_tracks", { service_id: S })).tracks.at(-1);
    check("고른 음원 = 같은 주소로 트랙 추가(이름 = 파일 이름) · 창 닫힘", tr?.url === URL_SONG && /합성 전주곡/.test(tr?.name || "") && await P.ev(`document.getElementById('media-modal').hidden`), JSON.stringify(tr));
    if (d.ipad) check("아이패드: 서랍에서 연 창을 눌러도 서랍은 열린 채", await P.ev(`document.body.classList.contains('props-open')`));
    await waitFor(() => P.ev(`[...document.querySelectorAll('#sound-list .media-keep-inline')].some((k) => !k.hidden && k.textContent === '보관: 자동 삭제 없음')`), 5000);
    check("사운드 탭 트랙 = “보관: 자동 삭제 없음”", await P.ev(`[...document.querySelectorAll('#sound-list .media-keep-inline')].some((k) => !k.hidden && k.textContent === '보관: 자동 삭제 없음')`));
    await P.shot(`${d.tag}-sound-keep.png`);

    // 창 안 "새로 올리기"로 같은 파일 → 저장된 것을 그대로
    await P.press("#sound-pick");
    await waitFor(() => modalOpen(P));
    await P.setFile("#media-file", F.song);
    await waitFor(async () => (await api("list_tracks", { service_id: S })).tracks.length === before + 2, 10000);
    const tr2 = (await api("list_tracks", { service_id: S })).tracks.at(-1);
    const counts1 = (await api("list_media", {})).counts;
    check("같은 음원을 다시 올리면 새로 두지 않는다(같은 주소 · 음원 수 1 그대로)", tr2?.url === URL_SONG && counts1.audio === 1, JSON.stringify({ url: tr2?.url, counts1 }));
    await waitFor(() => P.ev(`/이미 올린 파일/.test(document.body.innerText)`), 3000);
    if (d.phone) await P.press('#mobile-tabs button[data-pane="canvas"]');
    else if (d.touch) await P.ev(`document.getElementById('props-close')?.click()`);

    if (d.tag === "desktop-1440") {
      // ── 영상 요소: 올린 영상에서 고르기 ──
      await P.ev(`document.querySelector('.slide-row[data-id="${ids[1]}"]')?.click()`);
      await sleep(400);
      await P.press('.canvas-tools [data-add="video"]');
      await sleep(600);
      await P.press("#ptab-props");
      const vbtn = await P.ev(`(() => { const b = [...document.querySelectorAll('#el-props .media-pick-btn')].find((x) => /올린 영상/.test(x.textContent)); if (!b) return false; b.id = 'vpick'; return true; })()`);
      check("영상 요소 속성에 “올린 영상에서 고르기”", vbtn);
      await P.press("#vpick");
      await waitFor(() => modalOpen(P));
      check("영상 고르기 = 영상만", await P.ev(`[...document.querySelectorAll('#media-list .media-row')].length === 1 && !!${rowSel("물결")}`));
      await pressInRow(P, "물결", ".media-pick");
      await waitFor(async () => ((await api("get_slides", { service_id: S, slide_ids: [ids[1]] })).slides[0].elements || []).some((e) => e.type === "video" && e.url === URL_LOOP), 6000);
      check("고른 영상 = 같은 주소의 영상 요소", ((await api("get_slides", { service_id: S, slide_ids: [ids[1]] })).slides[0].elements || []).some((e) => e.type === "video" && e.url === URL_LOOP));
      await waitFor(() => P.ev(`[...document.querySelectorAll('#el-props .media-keep-inline')].some((k) => !k.hidden && /자동 삭제 없음/.test(k.textContent))`), 5000);
      check("영상 속성 = “보관: 자동 삭제 없음”", await P.ev(`[...document.querySelectorAll('#el-props .media-keep-inline')].some((k) => !k.hidden && /자동 삭제 없음/.test(k.textContent))`));
      await P.shot(`${d.tag}-video-props.png`);

      // ── 이미지 도구 → 올린 이미지에서 고르기 ──
      await P.ev(`document.querySelector('.slide-row[data-id="${ids[2]}"]')?.click()`);
      await sleep(400);
      await P.press('.canvas-tools [data-add="image"]');
      await waitFor(() => modalOpen(P));
      const im = await P.ev(`({ title: document.getElementById('media-title').textContent, n: document.querySelectorAll('#media-list .media-row').length, up: !document.getElementById('media-upload').hidden, accept: document.getElementById('media-file').accept })`);
      check("이미지 도구 = 올린 이미지 창(+ 새로 올리기)", im.n === 1 && im.up && im.accept === "image/*" && /이미지 넣기/.test(im.title), JSON.stringify(im));
      await pressInRow(P, "로고", ".media-pick");
      await waitFor(async () => ((await api("get_slides", { service_id: S, slide_ids: [ids[2]] })).slides[0].elements || []).some((e) => e.type === "image" && e.url === URL_LOGO), 6000);
      check("고른 이미지 = 같은 주소의 이미지 요소", ((await api("get_slides", { service_id: S, slide_ids: [ids[2]] })).slides[0].elements || []).some((e) => e.type === "image" && e.url === URL_LOGO));
      const ib = await P.ev(`!![...document.querySelectorAll('#el-props .media-pick-btn')].find((x) => /올린 이미지로 바꾸기/.test(x.textContent))`);
      check("이미지 속성에 “올린 이미지로 바꾸기”", ib);

      // ── 배경 창: 올린 파일에서 고르기 ──
      await P.ev(`document.querySelector('.slide-row[data-id="${ids[3]}"]')?.click()`);
      await sleep(400);
      await P.press("#bg-pick-btn");
      await waitFor(() => P.ev(`!document.getElementById('bg-modal').hidden`));
      await P.press("#bg-lib-btn");
      await waitFor(() => modalOpen(P));
      const top = await P.ev(`(() => { const r = document.querySelector('#media-modal .media-row').getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!e?.closest('#media-modal'); })()`);
      check("배경 창 위에 뜬다(가려지지 않음) · 영상·이미지만", top && await P.ev(`document.querySelectorAll('#media-list .media-row').length === 2 && !${rowSel("전주곡")}`));
      await pressInRow(P, "물결", ".media-pick");
      await waitFor(async () => (await api("get_slides", { service_id: S, slide_ids: [ids[3]] })).slides[0].background?.url === URL_LOOP, 6000);
      const bg = (await api("get_slides", { service_id: S, slide_ids: [ids[3]] })).slides[0].background;
      check("배경 창에서 고른 영상 = 같은 주소의 배경(반복·음소거)", bg?.type === "video" && bg.url === URL_LOOP && bg.loop === true && bg.muted === true, JSON.stringify(bg));
      await P.press("#bg-close");

      // ── 속성 칸의 배경(이미지) ──
      await P.ev(`document.querySelector('.slide-row[data-id="${ids[0]}"]')?.click()`);
      await sleep(400);
      await P.ev(`(() => { const s = document.getElementById('insp-bg-type'); s.value = 'image'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(300);
      const ibg = await P.ev(`(() => { const b = [...document.querySelectorAll('.media-pick-btn')].find((x) => /올린 이미지에서 고르기/.test(x.textContent) && x.getClientRects().length); if (!b) return false; b.id = 'ibgpick'; return true; })()`);
      check("속성의 배경(이미지) 칸에 “올린 이미지에서 고르기”", ibg);
      await P.press("#ibgpick");
      await waitFor(() => modalOpen(P));
      await pressInRow(P, "로고", ".media-pick");
      await waitFor(async () => (await api("get_slides", { service_id: S, slide_ids: [ids[0]] })).slides[0].background?.url === URL_LOGO, 6000);
      check("속성 칸에서 고른 이미지 = 같은 주소의 배경", (await api("get_slides", { service_id: S, slide_ids: [ids[0]] })).slides[0].background?.url === URL_LOGO);
    }

    check("기본 대화상자 없음 · 페이지 오류 없음", P.dialogs.length === 0 && P.errors.length === 0, JSON.stringify({ d: P.dialogs, e: P.errors.slice(0, 3) }));
    await P.close();
  }

  // 큰 예배(장 700개 — 한 번에 세는 600장보다 많다): 창을 열면 스스로 이어 센 뒤 쓰는 곳에 그 예배가 나온다
  {
    const big = await api("import_service", { payload: { format: "worship-service/v2", title: "합성 큰 예배", date: "2030-12-29", worship_part: "1부",
      slides: Array.from({ length: 700 }, (_, i) => ({ background: i === 699 ? { type: "image", url: URL_LOGO } : null, elements: [{ type: "text", text: `합성 ${i + 1}`, x: 0.1, y: 0.4, w: 0.8, h: 0.2 }] })) } });
    const P = await openPage(DEVICES[0], EDITOR);
    await waitFor(() => P.ev(`!document.getElementById('media-open').hidden && document.querySelectorAll('.slide-row').length >= 4`), 15000);
    await sleep(500);
    await P.press("#menu-service-btn");
    await P.press("#media-open");
    const counted = await waitFor(() => P.ev(`(() => { const r = ${rowSel("로고")}; return !!r && /합성 큰 예배/.test(r.querySelector('.media-uses').textContent) && document.getElementById('media-status').textContent === ''; })()`), 15000);
    const st = await P.ev(`({ uses: ${rowSel("로고")}?.querySelector('.media-uses').textContent, status: document.getElementById('media-status').textContent })`);
    check("장 700개 예배: 창이 스스로 이어 세고 다시 그린다(다시 열 필요 없음)", big.service_id && counted, JSON.stringify(st));
    await P.close();
  }

  // 창이 열려 있을 때 누른 키는 창 뒤의 장·요소를 건드리지 않는다(리뷰 A-2) · 올리는 동안 창을 닫으면 다른 창 자리에 넣지 않는다(A-3)
  {
    const P = await openPage(DEVICES[0], EDITOR);
    await waitFor(() => P.ev(`!document.getElementById('media-open').hidden && document.querySelectorAll('.slide-row').length >= 4`), 15000);
    await sleep(500);
    const key = async (k, code, vk, modifiers = 0) => {
      await P.c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers });
      await P.c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
    };
    const KEYS = async () => {
      await key("ArrowLeft", "ArrowLeft", 37); await key("ArrowLeft", "ArrowLeft", 37); await key("ArrowUp", "ArrowUp", 38);
      await key("Backspace", "Backspace", 8); await key("Delete", "Delete", 46);
      await key("c", "KeyC", 67, 2); await key("v", "KeyV", 86, 2); await key("z", "KeyZ", 90, 2); await key("PageDown", "PageDown", 34);
    };
    const snap = async () => {
      const svc = await api("get_service", { service_id: S });
      return JSON.stringify({ n: svc.slides.length, els: svc.slides.map((x) => (x.elements || []).map((e) => [e.type, e.x, e.y])) });
    };
    const focusInModal = () => P.ev(`(() => { const b = document.querySelector('#media-list .media-play') || document.getElementById('media-close'); b.focus(); return document.activeElement === b; })()`);
    // 요소를 고른 채
    // 편집기가 처음 고르는 예배는 가장 가까운 날짜일 수 있다(큰 예배가 더 늦다) — 이 예배를 직접 고른다
    await P.ev(`(async () => { const sel = document.getElementById('service-select'); for (let i = 0; i < 80 && !sel.querySelector('option[value="${S}"]'); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 800)); if (sel.value !== ${JSON.stringify(S)}) { sel.value = ${JSON.stringify(S)}; sel.dispatchEvent(new Event('change')); } })()`);
    await waitFor(() => P.ev(`!!document.querySelector('.slide-row[data-id="${ids[3]}"]')`), 8000);
    await P.ev(`document.querySelector('.slide-row[data-id="${ids[3]}"]')?.click()`);
    await waitFor(() => P.ev(`document.querySelector('.slide-row.primary')?.dataset.id === ${JSON.stringify(ids[3])}`), 5000);
    await P.ev(`document.querySelector('.canvas-tools [data-add="rect"]').click()`);
    await waitFor(async () => (await api("get_slides", { service_id: S, slide_ids: [ids[3]] })).slides[0].elements.some((e) => e.type === "shape"), 6000);
    const rectX = async () => (await api("get_service", { service_id: S })).slides.flatMap((x) => x.elements || []).find((e) => e.type === "shape")?.x;
    const x0 = await rectX();
    await P.ev(`document.activeElement?.blur()`);
    await key("ArrowLeft", "ArrowLeft", 37);
    await sleep(900);
    const x1 = await rectX();
    check("(대조) 창이 없으면 ←가 고른 도형을 옮긴다", typeof x0 === "number" && x1 < x0, `${x0} → ${x1} · ${await P.ev(`JSON.stringify({ sel: document.querySelector('.slide-row.primary')?.dataset.id, want: ${JSON.stringify(ids[3])}, msg: document.getElementById('add-msg')?.textContent, tools: !!document.querySelector('.canvas-tools [data-add="rect"]')?.getClientRects().length, mode: document.body.className })`)}`);
    const before = await snap();
    await P.press("#menu-service-btn");
    await P.press("#media-open");
    await waitFor(() => modalOpen(P));
    const focused = await focusInModal();
    await KEYS();
    await sleep(1200);
    const after = await snap();
    check("요소를 고른 채 창 안에서 ←↑ · Backspace · Delete · ⌘C·⌘V·⌘Z · PageDown = 창 뒤 그대로", focused && after === before && await P.ev(`!document.getElementById('media-modal').hidden`));
    await key("Escape", "Escape", 27);
    await sleep(300);
    check("Esc는 여전히 창을 닫는다", await P.ev(`document.getElementById('media-modal').hidden`));
    // 장만 고른 채(요소 선택 없음) — 사운드 탭 "올린 음원"
    await P.ev(`document.querySelector('.slide-row[data-id="${ids[2]}"]')?.click()`);
    await sleep(400);
    await P.press("#ptab-sound");
    await P.press("#sound-pick");
    await waitFor(() => modalOpen(P));
    const focused2 = await focusInModal();
    const before2 = await snap();
    await KEYS();
    await sleep(1200);
    check("장만 고른 채 창 안에서 Backspace · Delete · ⌘Z · ⌘V = 장 그대로(지워지지 않음)", focused2 && (await snap()) === before2);
    await key("Escape", "Escape", 27);
    await sleep(300);

    // 올리는 동안 창을 닫고 다른 고르기 창을 열면 — 끝나도 새 창 자리에 넣지 않는다
    await P.press("#ptab-props");
    await P.ev(`document.querySelector('.slide-row[data-id="${ids[3]}"]')?.click()`);
    await sleep(400);
    const tracks0 = (await api("list_tracks", { service_id: S })).tracks.length;
    const imgs0 = ((await api("get_slides", { service_id: S, slide_ids: [ids[3]] })).slides[0].elements || []).filter((e) => e.type === "image").length;
    let paused = null;
    P.c.on((m) => { if (m.method === "Fetch.requestPaused") paused = m.params.requestId; });
    await P.c.send("Fetch.enable", { patterns: [{ urlPattern: "*/api/tools/create_upload*", requestStage: "Request" }] });
    await P.press('.canvas-tools [data-add="image"]');
    await waitFor(() => modalOpen(P));
    await P.setFile("#media-file", F.logo);
    await waitFor(async () => !!paused, 8000);
    await key("Escape", "Escape", 27);
    await sleep(300);
    await P.press("#ptab-sound");
    await P.press("#sound-pick");
    await waitFor(() => modalOpen(P));
    await P.c.send("Fetch.continueRequest", { requestId: paused });
    await P.c.send("Fetch.disable");
    const told = await waitFor(() => P.ev(`/창을 닫아 넣지 않았습니다/.test(document.body.innerText)`), 6000);
    await sleep(800);
    const tracks1 = (await api("list_tracks", { service_id: S })).tracks.length;
    const imgs1 = ((await api("get_slides", { service_id: S, slide_ids: [ids[3]] })).slides[0].elements || []).filter((e) => e.type === "image").length;
    check("올리는 동안 창을 닫고 음원 창을 열면: 그림 트랙이 생기지 않고 이미지도 안 들어간다 · 안내", !!paused && told && tracks1 === tracks0 && imgs1 === imgs0 && await P.ev(`!document.getElementById('media-modal').hidden`),
      JSON.stringify({ paused: !!paused, told, tracks0, tracks1, imgs0, imgs1 }));
    await key("Escape", "Escape", 27);
    // "+ 새로 올리기" = 진짜 단추(둥근 모서리·테두리·여백) — 데스크톱
    await P.press('.canvas-tools [data-add="image"]');
    await waitFor(() => modalOpen(P));
    const ub = await P.ev(`(() => { const b = document.getElementById('media-upload'); const s = getComputedStyle(b); return { tag: b.tagName, radius: parseFloat(s.borderTopLeftRadius), padL: parseFloat(s.paddingLeft), border: parseFloat(s.borderTopWidth), h: Math.round(b.getBoundingClientRect().height) }; })()`);
    check("“+ 새로 올리기” = 단추 모양(데스크톱 — 둥근 모서리 · 여백 · 테두리)", ub.tag === "BUTTON" && ub.radius >= 4 && ub.padL >= 6 && ub.border >= 1, JSON.stringify(ub));
    await P.shot("desktop-1440-upload-button.png");
    await key("Escape", "Escape", 27);
    check("기본 대화상자 없음 · 페이지 오류 없음(키·올리기 경합)", P.dialogs.length === 0 && P.errors.length === 0, JSON.stringify({ d: P.dialogs, e: P.errors.slice(0, 3) }));
    await P.close();
  }

  // 지운 파일은 고를 수 없다(목록에서도 빠진다) — 저장소에서 없어진 것처럼(로컬 R2 객체를 직접 지우는 길이 없어 도구로 확인)
  const gone = await call(ED, "use_media", { url: "/uploads/" + "f".repeat(64) + ".mp3" });
  check("없는 파일 고르기 = 404(NOT_FOUND)", gone.status === 404, String(gone.status));
  const counts2 = (await api("list_media", {})).counts;
  check("여러 곳에서 다시 써도 파일 수 그대로(영상 1 · 음원 1 · 이미지 1)", counts2.video === 1 && counts2.audio === 1 && counts2.image === 1, JSON.stringify(counts2));
  const uses = (await api("list_media", { urls: [URL_LOOP] })).items[0].uses;
  check("쓰는 곳 색인 = 두 예배(지난주 배경 · 이번 주 영상·배경)", uses.service_count === 2, JSON.stringify(uses.services.map((s) => [s.title, s.roles])));

  // 찾기 — 한 예배 제목에 파일 키가 100개 넘게 걸려도 500이 아니다(DO SQLite 바인딩 100개 한도 · 리뷰 A-1). workerd에서만 드러난다.
  // 세로 영상 — 비율 그대로(양옆 검정) · 화면 높이 안 · 세 기기
  {
    await upload("합성 세로 영상.mp4", readFileSync(F.tall), { duration: 2, width: 180, height: 320, codec: "avc1" });
    for (const d of DEVICES) {
      const P = await openPage(d, EDITOR);
      await waitFor(() => P.ev(`document.body.classList.contains('cloud') && !document.getElementById('media-open').hidden`), 15000);
      await sleep(400);
      await P.press("#menu-service-btn");
      await P.press("#media-open");
      await waitFor(() => P.ev(`!!${rowSel("세로 영상")}`), 6000);
      await pressInRow(P, "세로 영상", ".media-play");
      await waitFor(() => P.ev(`(() => { const v = document.querySelector('#media-player video'); return v && v.videoWidth > 0; })()`), 5000);
      await sleep(300);
      const vs = await P.ev(`(() => { const v = document.querySelector('#media-player video'); const b = v.getBoundingClientRect();
        const r = v.videoWidth / v.videoHeight; const cw = Math.min(b.width, b.height * r), ch = Math.min(b.height, b.width / r);
        return { cw: Math.round(cw), ch: Math.round(ch), bw: Math.round(b.width), bh: Math.round(b.height), vh: innerHeight, bottom: Math.round(b.bottom), ratio: +(cw / ch).toFixed(3), want: +r.toFixed(3) }; })()`);
      check(`${d.tag}: 세로 영상 = 비율 그대로 · 높이를 채우고(화면 높이의 절반 이하) · 화면 안`, Math.abs(vs.ratio - vs.want) < 0.02 && vs.ch >= vs.bh - 1 && vs.bh <= vs.vh * 0.5 + 1 && vs.bh >= vs.vh * 0.3 && vs.bottom <= vs.vh, JSON.stringify(vs));
      await P.shot(`${d.tag}-media-preview-portrait.png`);
      check(`${d.tag}: 세로 영상 — 페이지 오류·기본 대화상자 없음`, !P.errors.length && !P.dialogs.length, JSON.stringify({ e: P.errors, d: P.dialogs }));
      await P.close();
    }
  }

  {
    const many = [];
    for (let i = 0; i < 120; i++) many.push(await upload(`합성 장 그림 ${i}.webp`, crypto.getRandomValues(new Uint8Array(64 + i))));
    await api("import_service", { payload: { format: "worship-service/v2", title: "합성 주일오전예배 그림 많은", date: "2030-12-08", worship_part: "1부",
      slides: many.map((u) => ({ background: { type: "image", url: u }, elements: [] })) } });
    const r = await call(ED, "list_media", { query: "주일오전예배" });
    check("찾기: 예배 제목에 키 120개가 걸려도 200 · 40개씩 · 다음 쪽 있음", r.status === 200 && r.body.items?.length === 40 && r.body.next_offset === 40, `${r.status} ${r.body.items?.length} ${r.body.next_offset} ${r.body.error || ""}`);
    const r2 = await call(ED, "list_media", { query: "주일오전예배", offset: 80 });
    check("찾기: 마지막 쪽 = 나머지 40개", r2.status === 200 && r2.body.items?.length === 40 && r2.body.next_offset === null, `${r2.status} ${r2.body.items?.length}`);
    await api("save_background", { name: "합성 물결 저장 배경", background: { type: "video", url: URL_LOOP } });
    const r3 = await call(ED, "list_media", { query: "물결 저장" });
    check("찾기: 저장한 배경 이름으로도(json_each)", r3.status === 200 && r3.body.items.some((it) => it.url === URL_LOOP), `${r3.status} ${r3.body.error || ""}`);
  }
} catch (e) {
  console.error(e);
  results.push(false);
} finally {
  try { browser?.close(); } catch {}
  try { chrome?.kill("SIGKILL"); } catch {}
  await stopWrangler();
}
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} 통과 · 사진 ${SHOTS}`);
process.exit(pass === results.length ? 0 : 1);
