#!/usr/bin/env bun
// 발표 중 재생 조작(재생 구간 2단계 · 2026-12-20) — 편집기 실시간 플레이바로 발표 화면의 영상·사운드 트랙을 옮기고·멈추고·튼다. 합성 데이터만.
//   PLAYWRIGHT_CORE=<playwright-core 1.58.2의 index.mjs> bun run tests/e2e-livemedia.js [--shots=<폴더>] [--cloud] [--base=<주소>]
//   기본 = 설치판 서버를 임시 데이터 폴더로 스스로 띄운다(포트 8803 — E2E_PORT).
//   --cloud = 클라우드(wrangler dev, 개발용 로그인 우회 · 쓰기 가능)를 스스로 띄운다(포트 8804) — 교회 DO의 소켓 길(present_media · media-state 전하기).
//   --base=<주소> = 이미 떠 있는 서버(스테이징) — 머리는 LYRA_E2E_HEADERS(JSON)로. 그 서버에 합성 예배를 만들고 끝에 지운다(권한이 되면).
// 보는 것:
//   같은 브라우저(편집기 + 발표 창 둘): 끌어/눌러 옮기기 → 발표 창 currentTime · 둘째 창도 따라감 · ⏸/▶ · 구간 안으로 맞춤(앞·뒤) ·
//     트랙: 옮기기·멈춤 → 같은 구간 다음 장에서도 멈춘 채 · ▶ 다시 · 영상·트랙 없는 장이면 플레이바가 사라짐
//   다른 기기(다른 브라우저 문맥 — BroadcastChannel 없음): 편집기 → 서버 → 발표 창 · 발표 창 위치 → 서버 → 편집기
//   발표 출력에 새 요소 없음(조작 전후 요소 목록이 같다) · 지연(같은 PC · 다른 기기) · 휴대폰 390 · 아이패드 820(손가락) · WebKit(있으면)
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, ...v] = a.slice(2).split("="); return [k, v.length ? v.join("=") : "1"]; }));
const CLOUD = !!argv.cloud;
const PORT = Number(process.env.E2E_PORT || (CLOUD ? 8804 : 8803));
const BASE = argv.base || `http://127.0.0.1:${PORT}`;
const HEADERS = process.env.LYRA_E2E_HEADERS ? JSON.parse(process.env.LYRA_E2E_HEADERS) : {};
const pw = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-livemedia-"));
const SHOTS = argv.shots || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 6000) => { const t = Date.now() + ms; while (Date.now() < t) { try { if (await fn()) return true; } catch {} await sleep(40); } return false; };
const ff = (args, out) => { const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args, out]); if (r.status !== 0) throw new Error("ffmpeg " + r.stderr); return out; };
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

const media = {
  v: ff(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v.mp4")),
  v2: ff(["-f", "lavfi", "-i", "testsrc=s=640x360:r=30:d=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v2.mp4")),
  a: ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=20", "-c:a", "libmp3lame", "-b:a", "64k"], join(work, "a.mp3")),
};

let server = null;
async function api(tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, ...HEADERS }, body: JSON.stringify(args) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`${tool} ${res.status} ${JSON.stringify(body)}`), { status: res.status, body });
  return body;
}
async function startServer() {
  if (argv.base) return;
  if (CLOUD) {
    spawnSync("bun", ["run", "scripts/build-assets.js"], { cwd: join(REPO, "cloud"), stdio: "ignore" });
    server = spawn("npx", ["wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", join(work, "wrangler"),
      "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", "LYRA_DEV_USER:admin@example.org", "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
      "--var", "LYRA_READONLY:0", "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret"], { cwd: join(REPO, "cloud"), stdio: "ignore", detached: true });
  } else {
    spawnSync("bun", ["run", "scripts/gen-assets.js"], { cwd: REPO, stdio: "ignore" });
    server = spawn("bun", ["run", "server/index.js"], { cwd: REPO, stdio: "ignore",
      env: { ...process.env, PORT: String(PORT), LYRA_DATA: join(work, "data"), LYRA_OPEN: "0" } });
  }
  if (CLOUD) {
    for (let i = 0; i < 300; i++) { try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token" } })).ok) break; } catch {} await sleep(200); }
    const mem = spawnSync("bun", ["run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
      { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: "admin@example.org" } });
    if (mem.status !== 0) throw new Error("members: " + mem.stderr);
  }
  for (let i = 0; i < 300; i++) { try { await api("list_services"); return; } catch {} await sleep(200); }
  throw new Error("server did not start");
}
function stopServer() {
  if (!server) return;
  if (CLOUD) { try { process.kill(-server.pid, "SIGTERM"); } catch {} spawnSync("pkill", ["-9", "-f", `workerd serve.*127.0.0.1:${PORT}`]); }
  else server.kill();
}

const VID = (url, extra) => ({ type: "video", x: 0.2, y: 0.1, w: 0.6, h: 0.6, url, fit: "contain", loop: true, muted: true, ...extra });
const TXT = (t) => ({ type: "text", x: 0.1, y: 0.8, w: 0.8, h: 0.15, text: t, size: 4, color: "#fff", align: "center" });

// 발표 출력의 요소 목록(조작 전후 비교) — 태그·id·클래스(안내 줄이 저절로 흐려지는 "fade"는 뺀다). #deck 안은 장 그림이라 따로.
const outputShape = (P) => P.evaluate(() => {
  const outside = [...document.querySelectorAll("body *")].filter((n) => !n.closest("#deck")).map((n) => `${n.tagName}#${n.id}.${[...n.classList].filter((c) => c !== "fade").sort().join(".")}${n.hidden ? "[h]" : ""}`);
  return { outside: outside.join("|"), deck: document.querySelectorAll("#deck *").length, cursor: getComputedStyle(document.body).cursor };
});
// 발표 창이 seek를 시작한 때(Date.now) — 영상·음원의 seeking은 거품이 없어 문서에서 잡기(capture)로 본다.
const armSeekLog = (P) => P.evaluate(() => { window.__seeks = []; if (!window.__seekHook) { window.__seekHook = 1; document.addEventListener("seeking", (e) => window.__seeks.push({ at: Date.now(), t: e.target.currentTime, tag: e.target.tagName }), true); } });
const seeks = (P) => P.evaluate(() => window.__seeks || []);
const vid = (P) => P.evaluate(() => { const v = document.querySelector("#deck video.el-video"); return v ? { t: v.currentTime, paused: v.paused } : null; });
const aud = (P) => P.evaluate(() => { const a = document.querySelector("audio[data-track-id]"); return a ? { t: a.currentTime, paused: a.paused } : null; });
// 편집기 가운데 캔버스(#preview)의 영상 요소 — 발표 중인 장이면 발표 화면을 따라간다(2026-12-21)
const pv = (E) => E.evaluate(() => { const v = document.querySelector("#preview > .layer-elements video.el-video"); return v ? { t: v.currentTime, paused: v.paused, follow: v.dataset.liveFollow === "1", muted: v.muted } : null; });
const pickSlide = (E, id) => E.evaluate((i) => document.querySelector(`#slide-list .slide-row[data-id="${i}"]`)?.click(), id);
const armPvSeeks = (E) => E.evaluate(() => { window.__pvs = []; if (!window.__pvHook) { window.__pvHook = 1; document.addEventListener("seeking", (e) => { if (e.target.closest?.("#preview")) window.__pvs.push(e.target.currentTime); else if (e.target.classList?.contains("pb-video")) (window.__pbs ||= []).push(e.target.currentTime); }, true); } });
const near = (a, b, tol) => a != null && b != null && Math.abs(a - b) < tol;
const editorUp = (E) => E.evaluate(() => { if (!window.__upHook) { window.__upHook = 1; window.__ups = []; document.addEventListener("pointerup", () => window.__ups.push(Date.now()), true); document.addEventListener("click", () => window.__ups.push(Date.now()), true); } window.__ups = []; });
const lastUp = (E) => E.evaluate(() => window.__ups?.[0] ?? null);
async function tapTrack(E, frac, { touch = false, row = 0 } = {}) {
  const box = await E.locator("#live-media .lm-track").nth(row).boundingBox();
  const x = box.x + box.width * frac, y = box.y + box.height / 2;
  if (touch) await E.touchscreen.tap(x, y); else await E.mouse.click(x, y);
}
async function dragTrack(E, from, to, row = 0) {
  const box = await E.locator("#live-media .lm-track").nth(row).boundingBox();
  const y = box.y + box.height / 2;
  await E.mouse.move(box.x + box.width * from, y);
  await E.mouse.down();
  for (let i = 1; i <= 6; i++) { await E.mouse.move(box.x + box.width * (from + (to - from) * i / 6), y); await sleep(30); }
  await E.mouse.up();
}
// 크로미움 문맥엔 머리를 CDP로만 싣는다(문맥 extraHTTPHeaders와 같이 쓰면 소켓 요청이 막혔다). WebKit 문맥은 extraHTTPHeaders.
const ctxHeaders = {};
// 스테이징(Access 뒤): 브라우저 WebSocket 요청엔 Playwright extraHTTPHeaders가 안 실린다 → 크로미움은 CDP로도 싣는다(WebKit은 못 한다 — 그 칸은 건너뛴다).
async function newPage(ctx) {
  const P = await ctx.newPage();
  if (Object.keys(HEADERS).length && ctx.browser()?.browserType().name() === "chromium") {
    const cdp = await ctx.newCDPSession(P);
    await cdp.send("Network.enable");
    await cdp.send("Network.setExtraHTTPHeaders", { headers: HEADERS });
  }
  return P;
}
async function openEditor(ctx, sid) {
  const E = await newPage(ctx);
  await E.goto(`${BASE}/editor/`);
  await E.waitForSelector("#service-select option", { state: "attached", timeout: 20000 });
  await sleep(1500);   // 편집기가 처음에 발표 중인 예배를 고른다 — 그 뒤에
  await E.selectOption("#service-select", sid).catch(() => {});
  await sleep(500);
  return E;
}

let sid = null;
const browsers = [];
try {
  await startServer();
  const up = async (path, name) => (await api("upload_media", { filename: name, data_base64: readFileSync(path).toString("base64") })).url;
  const vurl = await up(media.v, "lm-v.mp4"), aurl = await up(media.a, "lm-a.mp3"), v2url = await up(media.v2, "lm-v2.mp4");
  const svc = await api("create_service", { title: "실시간 플레이바 시험(합성)", date: "2026-12-20", worship_part: "1부" });
  sid = svc.service_id || svc.id;
  const ids = [];
  const add = async (els) => ids.push((await api("add_slide", { service_id: sid, elements: els, background: { type: "color", value: "#00b140" } })).slide_id);
  await add([VID(vurl, { play_start: 2, play_end: 8 }), TXT("영상 · 구간 2–8초 · 반복")]);   // 0
  await add([TXT("트랙 첫 장")]);   // 1
  await add([TXT("트랙 둘째 장")]);   // 2
  await add([TXT("재생할 것 없음")]);   // 3
  await add([VID(vurl), TXT("넘기기 경합 — 나가는 장(10초 영상)")]);   // 4
  await add([VID(v2url), TXT("넘기기 경합 — 들어오는 장(6초 영상 · 늦게 받음)")]);   // 5
  // 6 = 소리 켠 배경 영상(바닥 층으로 올라간다) · 7 = 단색 — 페이드로 넘기는 동안 나가는 배경은 조작 대상이 아니다(다시 보기 2번)
  ids.push((await api("add_slide", { service_id: sid, elements: [TXT("소리 켠 배경 영상")], background: { type: "video", url: vurl, fit: "cover", loop: true, muted: false } })).slide_id);
  await add([TXT("단색 — 배경 영상에서 넘어온 장")]);   // 7
  // 8 = 음소거 배경 영상(미리 듣기 단추가 없어야 한다)
  ids.push((await api("add_slide", { service_id: sid, elements: [TXT("음소거 배경 영상")], background: { type: "video", url: v2url, fit: "cover", loop: true, muted: true } })).slide_id);
  await api("set_service_transition", { service_id: sid, transition: "none" });
  const tr = await api("add_track", { service_id: sid, url: aurl, name: "합성 사인파", start_slide_id: ids[1], end_slide_id: ids[2], loop: false, play_start: 3, play_end: 15 });
  const TKEY = `t:${tr.track_id}`;
  const goto = (i) => api("present_goto", { page_index: i });

  // ---- 도구 ----
  {
    const bad = await api("present_media", { op: "jump" }).catch((e) => e);
    check("present_media: 모르는 op는 INVALID_INPUT", bad.status === 400 || bad.body?.code === "INVALID_INPUT", String(bad.status));
    const noT = await api("present_media", { op: "seek" }).catch((e) => e);
    check("present_media: seek에 t가 없으면 거절", noT.status === 400, String(noT.status));
    const miss = await api("present_media", { op: "pause", session: "nosuch-session" }).catch((e) => e);
    check("present_media: 없는 세션은 NOT_FOUND", miss.status === 404, String(miss.status));
  }

  // 스테이징이면 설치된 크롬(E2E_CHROME) — Playwright의 크로미움은 CDP 머리를 소켓 요청에 싣지 않았다(실측). 크롬은 싣는다.
  const CHROME = process.env.E2E_CHROME || (argv.base ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : null);
  const browser = await pw.chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), args: ["--autoplay-policy=no-user-gesture-required"] });
  browsers.push(browser);
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...ctxHeaders });
  const P1 = await newPage(ctxA);
  await P1.goto(`${BASE}/presenter/?start=${sid}`);
  await P1.waitForSelector("#deck video.el-video", { timeout: 15000 });
  const P2 = await newPage(ctxA);
  await P2.setViewportSize({ width: 1280, height: 720 });
  await P2.goto(`${BASE}/presenter/`);
  await P2.waitForSelector("#deck video.el-video", { timeout: 15000 });
  await goto(0);
  await sleep(1200);
  const shape0 = await outputShape(P1);
  const E = await openEditor(ctxA, sid);

  // ---- 같은 브라우저 ----
  const shown = await waitFor(() => E.evaluate(() => !document.getElementById("live-media").hidden && document.querySelectorAll("#live-media .lm-row").length === 1));
  check("편집기: 발표 화면의 영상이 돌면 상단바 아래 플레이바(한 줄)", shown);
  const label = await E.locator("#live-media .lm-label").first().textContent().catch(() => "");
  check("플레이바: 무엇인지(영상)·시간 표시", /영상/.test(label) && /\d:\d\d\.\d \/ 0:10\.0/.test(await E.locator("#live-media .lm-time").first().textContent()), label);
  if (SHOTS) await E.screenshot({ path: join(SHOTS, "desktop-1440.png") });

  const lat = { same: [], remote: [] };
  for (const frac of [0.5, 0.35, 0.65]) {
    await armSeekLog(P1); await armSeekLog(P2); await editorUp(E);
    await tapTrack(E, frac);
    const want = 10 * frac;
    const ok = await waitFor(async () => { const v = await vid(P1); return v && Math.abs(v.t - want) < 0.6; }, 3000);
    const s1 = await seeks(P1), u = await lastUp(E);
    if (s1.length && u) lat.same.push(s1[0].at - u);
    check(`같은 PC: 눌러 옮기기 ${want.toFixed(1)}초 → 발표 창`, ok, JSON.stringify(await vid(P1)));
  }
  check("둘째 발표 창도 따라간다", await waitFor(async () => { const v = await vid(P2); return v && Math.abs(v.t - 6.5) < 0.8; }, 3000), JSON.stringify(await vid(P2)));
  await dragTrack(E, 0.3, 0.55);
  check("끌어 놓기 → 놓은 자리(5.5초)로 한 번", await waitFor(async () => { const v = await vid(P1); return v && Math.abs(v.t - 5.5) < 0.6; }, 3000), JSON.stringify(await vid(P1)));
  // 구간 밖을 눌러도 구간 안으로
  await tapTrack(E, 0.05);
  check("구간 앞(0.5초)을 눌러도 시작(2초)으로", await waitFor(async () => { const v = await vid(P1); return v && v.t >= 1.95 && v.t < 2.7; }, 3000), JSON.stringify(await vid(P1)));
  await api("present_media", { op: "pause" });
  await api("present_media", { op: "seek", t: 9.7 });
  check("구간 뒤(9.7초) → 끝(8초) 바로 앞으로", await waitFor(async () => { const v = await vid(P1); return v && v.t > 7.8 && v.t < 8.01; }, 3000), JSON.stringify(await vid(P1)));
  await api("present_media", { op: "play" });
  await sleep(400);
  // ⏸ / ▶
  await E.locator("#live-media .lm-play").first().click();
  check("⏸ → 발표 창 멈춤(두 창 모두)", await waitFor(async () => (await vid(P1))?.paused && (await vid(P2))?.paused, 3000));
  check("편집기 단추가 ▶로(발표 화면의 알림을 따라)", await waitFor(() => E.evaluate(() => document.querySelector("#live-media .lm-play").textContent === "▶"), 3000));
  const t0 = (await vid(P1)).t; await sleep(1200);
  check("멈춘 동안 편집기 시간이 흐르지 않는다", await E.evaluate(() => document.querySelector("#live-media .lm-time").textContent).then((x) => x.startsWith(`0:0${Math.floor(t0)}`) || x.includes(String(Math.round(t0 * 10) / 10))), `${t0}`);
  await E.locator("#live-media .lm-play").first().click();
  check("▶ → 다시 재생", await waitFor(async () => !(await vid(P1))?.paused && !(await vid(P2))?.paused, 3000));
  // 키보드
  await E.locator("#live-media .lm-track").first().focus();
  const kb0 = (await vid(P1)).t;
  await E.keyboard.press("Home");
  check("키보드 Home → 구간 시작", await waitFor(async () => { const v = await vid(P1); return v && v.t < 2.8 && v.t >= 1.95; }, 3000), `${kb0} → ${JSON.stringify(await vid(P1))}`);
  const focusKept = await E.evaluate(() => document.activeElement?.classList.contains("lm-track"));
  check("키보드로 옮겨도 포커스가 플레이바에 남는다(편집기 장 이동으로 새지 않음)", focusKept);
  // 길게 누르기(자동 반복) — 누르는 동안은 손잡이만, 떼면 한 번(리뷰 ④ — 예전엔 키마다 seek가 가 출력 영상이 덜컥거렸다)
  await armSeekLog(P1);
  for (let i = 0; i < 8; i++) { await E.keyboard.down("ArrowRight"); await sleep(30); }
  await sleep(120);
  const heldSeeks = (await seeks(P1)).filter((x) => x.t > 7).length;
  await E.keyboard.up("ArrowRight");
  const sentOnce = await waitFor(async () => (await seeks(P1)).filter((x) => x.t > 7).length >= 1, 2000);
  await sleep(300);
  const after = (await seeks(P1)).filter((x) => x.t > 7).length;
  check("키보드 →를 길게 눌러도 누르는 동안은 안 보내고 뗄 때 한 번(끝 쪽으로)", heldSeeks === 0 && sentOnce && after === 1, `누르는 중 ${heldSeeks} · 뗀 뒤 ${after}`);

  // ---- 트랙 ----
  await goto(1);
  const trackRow = await waitFor(() => E.evaluate(() => [...document.querySelectorAll("#live-media .lm-label")].some((n) => n.textContent.includes("합성 사인파"))), 4000);
  check("트랙 구간에 들어가면 플레이바가 트랙으로", trackRow);
  if (SHOTS) await E.screenshot({ path: join(SHOTS, "desktop-track.png") });
  await armSeekLog(P1); await editorUp(E);
  await tapTrack(E, 0.5);   // 20초 파일 → 10초
  check("트랙: 눌러 옮기기(10초)", await waitFor(async () => { const a = await aud(P1); return a && Math.abs(a.t - 10) < 0.7; }, 3000), JSON.stringify(await aud(P1)));
  { const s = await seeks(P1), u = await lastUp(E); if (s.length && u) lat.same.push(s[0].at - u); }
  await api("present_media", { op: "seek", key: TKEY, t: 19 });
  check("트랙: 구간 끝(15초) 뒤로는 못 간다", await waitFor(async () => { const a = await aud(P1); return a && a.t <= 15.01 && a.t > 14.5; }, 3000), JSON.stringify(await aud(P1)));
  await api("present_media", { op: "seek", key: TKEY, t: 6 });
  // 구간 끝(15초)까지 다 틀어 멈춘 트랙을 옮기면 멈춘 채로 남는다(규칙) — 지연이 큰 서버(스테이징)에선 seek보다 끝이 먼저 온다 → 재생 중으로 맞춘 뒤 ⏸
  await api("present_media", { op: "play", key: TKEY });
  await waitFor(async () => { const a = await aud(P1); return a && !a.paused && a.t < 8; }, 3000);
  await waitFor(() => E.evaluate(() => document.querySelector("#live-media .lm-play")?.textContent === "⏸"), 3000);
  await E.locator("#live-media .lm-play").first().click();
  check("트랙: ⏸ → 멈춤", await waitFor(async () => (await aud(P1))?.paused, 3000));
  await goto(2); await sleep(900);
  check("트랙: 같은 구간 다음 장에서도 멈춘 채(저절로 다시 틀지 않음)", (await aud(P1))?.paused, JSON.stringify(await aud(P1)));
  await E.locator("#live-media .lm-play").first().click();
  check("트랙: ▶ → 이어서 재생", await waitFor(async () => { const a = await aud(P1); return a && !a.paused && a.t > 5.5; }, 3000), JSON.stringify(await aud(P1)));
  await goto(3);
  check("영상·트랙 없는 장 → 플레이바가 사라진다", await waitFor(() => E.evaluate(() => document.getElementById("live-media").hidden), 3000));
  await sleep(1000);   // 구간 밖으로 나가면 트랙은 0.4초에 걸쳐 줄이고 멈춘다(예전 그대로) — 그 뒤에 돌아온다
  await goto(1); await sleep(800);
  check("구간을 나갔다 오면 트랙은 예전처럼 다시 시작(멈춤이 풀림)", await waitFor(async () => { const a = await aud(P1); return a && !a.paused && a.t < 5; }, 3000), JSON.stringify(await aud(P1)));
  // 구간 끝까지 다 튼 트랙을 옮겨만 두면 ▶까지 그 자리에 멈춰 있다(리뷰 ③ — 예전엔 다음 장에서 구간 처음부터 저절로 소리가 났다)
  await api("present_media", { op: "seek", key: TKEY, t: 14.4 });
  check("트랙: 구간 끝(15초)까지 틀면 멈춘다", await waitFor(async () => { const a = await aud(P1); return a && a.paused && a.t > 14.8; }, 4000), JSON.stringify(await aud(P1)));
  await api("present_media", { op: "seek", key: TKEY, t: 8 });
  await sleep(400);
  await goto(2); await sleep(1200);
  { const a = await aud(P1); check("트랙: 다 튼 뒤 옮겨만 두면 다음 장에서도 그 자리(8초)에 멈춘 채", a && a.paused && Math.abs(a.t - 8) < 0.3, JSON.stringify(a)); }
  await api("present_media", { op: "play", key: TKEY });
  check("트랙: ▶ → 옮긴 자리부터", await waitFor(async () => { const a = await aud(P1); return a && !a.paused && a.t >= 8 && a.t < 10; }, 3000), JSON.stringify(await aud(P1)));

  // ---- 다른 기기(다른 브라우저 문맥 — BroadcastChannel이 닿지 않는다) ----
  await goto(0); await sleep(900);
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...ctxHeaders });
  const R = await openEditor(ctxB, sid);
  check("다른 기기 편집기: 발표 창 위치가 서버로 온다", await waitFor(() => R.evaluate(() => !document.getElementById("live-media").hidden), 5000));
  for (const frac of [0.4, 0.6, 0.45]) {
    await armSeekLog(P1); await editorUp(R);
    await tapTrack(R, frac);
    const want = 10 * frac;
    const ok = await waitFor(async () => { const v = await vid(P1); return v && Math.abs(v.t - want) < 0.6; }, 4000);
    const s1 = await seeks(P1), u = await lastUp(R);
    if (s1.length && u) lat.remote.push(s1[0].at - u);
    check(`다른 기기: 옮기기 ${want.toFixed(1)}초 → 서버 → 발표 창`, ok, JSON.stringify(await vid(P1)));
  }
  await R.locator("#live-media .lm-play").first().click();
  check("다른 기기: ⏸ → 발표 창 멈춤", await waitFor(async () => (await vid(P1))?.paused, 4000));
  check("다른 기기: 그 편집기도 발표 화면 알림으로 ▶", await waitFor(() => R.evaluate(() => document.querySelector("#live-media .lm-play").textContent === "▶"), 4000));
  check("같은 브라우저 편집기도 남(다른 기기)의 멈춤을 본다", await waitFor(() => E.evaluate(() => document.querySelector("#live-media .lm-play").textContent === "▶"), 4000));
  await R.locator("#live-media .lm-play").first().click();
  await waitFor(async () => !(await vid(P1))?.paused, 3000);

  // ---- 캔버스 미리보기가 발표 화면을 따라간다(2026-12-21 오너 요청) — 같은 장을 보고 있을 때만 ----
  {
    await goto(0);
    await waitFor(async () => !(await vid(P1))?.paused, 3000);
    await pickSlide(E, ids[0]); await pickSlide(R, ids[0]);
    await sleep(600);
    const syncOk = async (Ed, tol = 0.7) => { const [a, b] = await Promise.all([pv(Ed), vid(P1)]); return a?.follow && b && near(a.t, b.t, tol) && a.paused === b.paused; };
    check("미리보기: 발표 중인 장을 보면 캔버스 영상이 발표 화면 위치·재생을 따른다", await waitFor(() => syncOk(E), 4000), JSON.stringify([await pv(E), await vid(P1)]));
    check("미리보기: 캔버스 영상은 음소거 그대로", (await pv(E))?.muted === true);
    await tapTrack(E, 0.25);   // 2.5초(구간 2–8 안)
    check("미리보기: 이 편집기에서 옮기면 캔버스도 그 자리(2.5초)로", await waitFor(async () => { const a = await pv(E); return a && a.t >= 2.2 && a.t < 3.6; }, 2500), JSON.stringify(await pv(E)));
    // 흔들림 없음 — 같은 자리를 도는 동안(구간 끝 전 3초) 캔버스 영상을 옮기지 않는다
    await sleep(500); await armPvSeeks(E); await sleep(3000);
    const jitter = await E.evaluate(() => window.__pvs.length);
    check("미리보기: 어긋남이 0.5초 안이면 옮기지 않는다(3초 동안 seek 0)", jitter === 0, String(jitter));
    if (SHOTS) await E.screenshot({ path: join(SHOTS, "desktop-preview-follow.png") });
    await E.locator("#live-media .lm-play").first().click();
    check("미리보기: ⏸ → 캔버스 영상도 멈춤(같은 자리)", await waitFor(async () => { const [a, b] = await Promise.all([pv(E), vid(P1)]); return a?.paused && b?.paused && near(a.t, b.t, 0.6); }, 3000), JSON.stringify([await pv(E), await vid(P1)]));
    await tapTrack(R, 0.6);    // 다른 기기에서 멈춘 채 6초로
    check("미리보기: 다른 기기가 옮기면 이 편집기 캔버스도(멈춘 채 6초)", await waitFor(async () => { const a = await pv(E); return a && a.paused && near(a.t, 6, 0.6); }, 4000), JSON.stringify(await pv(E)));
    check("미리보기: 옮긴 다른 기기 편집기 캔버스도(6초)", await waitFor(async () => { const a = await pv(R); return a && a.paused && near(a.t, 6, 0.6); }, 4000), JSON.stringify(await pv(R)));
    await R.locator("#live-media .lm-play").first().click();
    check("미리보기: 다른 기기 ▶ → 캔버스도 다시 재생", await waitFor(async () => { const a = await pv(E); return a && !a.paused; }, 4000), JSON.stringify(await pv(E)));
    await api("present_media", { op: "seek", t: 3 });
    check("미리보기: present_media seek(3초)도 따른다", await waitFor(async () => { const a = await pv(E); return a && a.t >= 2.7 && a.t < 4.2; }, 4000), JSON.stringify(await pv(E)));
    // 어긋남 고치기 — 캔버스를 2.5초 밀어 두면 다음 틱에 발표 화면 자리로
    await E.evaluate(() => { const v = document.querySelector("#preview > .layer-elements video.el-video"); v.currentTime = Math.min(7.5, v.currentTime + 2.5); });
    check("미리보기: 0.5초 넘게 어긋나면 발표 화면 위치로 다시 맞춘다", await waitFor(() => syncOk(E, 0.6), 2500), JSON.stringify([await pv(E), await vid(P1)]));
    // 구간(2–8초)을 지킨다 — 구간 앞으로 밀어도 발표 화면 자리(구간 안)로
    await E.evaluate(() => { document.querySelector("#preview > .layer-elements video.el-video").currentTime = 0.2; });
    check("미리보기: 구간 앞(0.2초)으로 밀려도 구간 안 발표 위치로", await waitFor(async () => { const a = await pv(E); return a && a.t >= 1.95 && a.t <= 8.01 && (await syncOk(E, 0.7)); }, 2500), JSON.stringify(await pv(E)));
    // 플레이바 미리보기(오른쪽 속성 — #preview 밖)는 건드리지 않는다
    {
      const box = await E.locator("#preview").boundingBox();
      await E.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
      const bar = E.locator("#props-pane .playbar").first();
      const hasBar = await waitFor(() => bar.isVisible(), 3000);
      check("플레이바 미리보기: 영상 요소를 고르면 속성 플레이바", hasBar);
      if (hasBar) {
        await E.waitForFunction(() => !document.querySelector("#props-pane .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
        await E.locator("#props-pane .pb-play").click();
        await sleep(700);
        await E.evaluate(() => { window.__pbs = []; });
        const pb0 = await E.evaluate(() => { const v = document.querySelector("#props-pane video.pb-video"); return v ? { t: v.currentTime, paused: v.paused } : null; });
        await api("present_media", { op: "seek", t: 6.5 });
        await api("present_media", { op: "pause" });
        await sleep(1500);
        const pb1 = await E.evaluate(() => { const v = document.querySelector("#props-pane video.pb-video"); return v ? { t: v.currentTime, paused: v.paused } : null; });
        const pbs = await E.evaluate(() => window.__pbs.length);
        check("플레이바 미리보기: 발표 조작이 와도 그대로 재생(seek 0 · 멈추지 않음)", pb0 && !pb0.paused && pb1 && !pb1.paused && pbs === 0 && pb1.t > pb0.t, JSON.stringify({ pb0, pb1, pbs }));
        check("플레이바 미리보기 중에도 캔버스는 발표 화면을 따른다(멈춤 · 6.5초)", await waitFor(async () => { const a = await pv(E); return a && a.paused && near(a.t, 6.5, 0.6); }, 3000), JSON.stringify(await pv(E)));
        await E.locator("#props-pane .pb-play").click();   // 미리 재생 멈춤
        await E.keyboard.press("Escape");
      }
    }
    // 다른 장을 보면 따라가지 않는다 — 멈춘 발표와 상관없이 평소처럼 저절로 재생
    await pickSlide(E, ids[4]);
    await sleep(900);
    const other = await pv(E);
    check("미리보기: 발표 중이 아닌 장(다른 영상)은 따라가지 않고 평소처럼 재생", other && !other.follow && !other.paused, JSON.stringify(other));
    await pickSlide(E, ids[0]);
    check("미리보기: 발표 중인 장으로 돌아오면 다시 따른다(멈춤)", await waitFor(async () => { const a = await pv(E); return a?.follow && a.paused && near(a.t, 6.5, 0.6); }, 3000), JSON.stringify(await pv(E)));
    // 발표가 다른 장으로 가면(이 장은 이제 발표 중 아님) 손을 떼고 평소처럼 다시 튼다
    await goto(3);
    check("미리보기: 발표가 다른 장으로 넘어가면 손을 떼고 다시 재생", await waitFor(async () => { const a = await pv(E); return a && !a.follow && !a.paused; }, 3000), JSON.stringify(await pv(E)));
    await goto(0);
    await api("present_media", { op: "play" });
    await waitFor(async () => !(await vid(P1))?.paused, 3000);
    await sleep(600);
  }

  // ---- 리뷰 손보기(PR #37) ----
  // ① 발표 중 구간을 고쳤는데 발표 화면이 아직 다시 그리지 않았다(늦게 받음) — 캔버스가 옛 위치와 새 구간을 오가지 않는다
  {
    await goto(0);
    await api("present_media", { op: "play" });
    await pickSlide(E, ids[0]);
    await waitFor(async () => { const v = await vid(P1); return v && !v.paused && v.t > 4.5 && v.t < 7; }, 8000);
    const slow = async (route) => { await sleep(2000); await route.continue().catch(() => {}); };
    for (const P of [P1, P2]) { await P.route("**/api/tools/get_slides", slow); await P.route("**/api/tools/get_service", slow); }
    await armPvSeeks(E);
    await api("update_elements", { slide_ids: [ids[0]], key: "type:video:1", patch: { play_end: 4 } });
    await sleep(2600);
    const n1 = await E.evaluate(() => window.__pvs.length);
    check("구간 바꿈(발표 화면이 2초 늦게 다시 그림): 캔버스가 두 위치를 오가지 않는다(seek ≤ 4)", n1 <= 4, `${n1}번 · ${JSON.stringify(await E.evaluate(() => window.__pvs.map((x) => Math.round(x * 10) / 10)))}`);
    check("구간 바꿈: 발표 화면이 새 구간을 알리면 다시 따른다(2–4초 안)", await waitFor(async () => { const [a, b] = await Promise.all([pv(E), vid(P1)]); return a?.follow && b && a.t >= 1.9 && a.t <= 4.05 && near(a.t, b.t, 0.7); }, 5000), JSON.stringify([await pv(E), await vid(P1)]));
    await api("update_elements", { slide_ids: [ids[0]], key: "type:video:1", patch: { play_end: 8 } });
    await sleep(2600);
    for (const P of [P1, P2]) await P.unrouteAll({ behavior: "ignoreErrors" });
    await waitFor(async () => { const v = await vid(P1); return v && !v.paused; }, 4000);
  }
  // ③ 타일 보기: 숨은 캔버스(예전 장)는 발표 중인 장을 골라도 따라가지 않는다
  {
    await pickSlide(E, ids[4]);   // 캔버스 = 4번 장(10초 영상)
    await sleep(500);
    await E.click("#view-tiles");
    await E.waitForSelector(`#tiles-view .tile[data-id="${ids[0]}"]`, { timeout: 5000 });
    await E.click(`#tiles-view .tile[data-id="${ids[0]}"]`);
    await api("present_media", { op: "pause" });
    await sleep(1200);
    const hid = await pv(E);
    check("타일 보기: 숨은 캔버스(예전 장 영상)는 발표를 따라가지 않는다", hid && !hid.follow && !hid.paused, JSON.stringify(hid));
    await E.click("#view-list");
    check("리스트로 돌아오면 고른 장(발표 중)을 그리고 따른다(멈춤)", await waitFor(async () => { const a = await pv(E); return a?.follow && a.paused; }, 3000), JSON.stringify(await pv(E)));
    await api("present_media", { op: "play" });
    await waitFor(async () => !(await vid(P1))?.paused, 3000);
  }
  // ④ 캔버스 영상이 제때 못 따라오는 동안(느린 망 · 무거운 영상) 쫓아가며 계속 옮기지 않는다 — 옮긴 뒤 받아지고 2초는 기다린다.
  //    재현: 캔버스 영상을 아주 느리게(0.1배) — 예전엔 0.5초 어긋날 때마다(약 0.6초마다) 옮겼다.
  {
    await sleep(800);
    await E.evaluate(() => { const v = document.querySelector("#preview > .layer-elements video.el-video"); v.playbackRate = 0.1; });
    await armPvSeeks(E);
    await sleep(5000);
    const n4 = await E.evaluate(() => window.__pvs.length);
    check("느린 캔버스: 5초 동안 따라가기 seek ≤ 3(받아진 뒤 2초 기다림)", n4 >= 1 && n4 <= 3, String(n4));
    await E.evaluate(() => { const v = document.querySelector("#preview > .layer-elements video.el-video"); if (v) v.playbackRate = 1; });
    // 망을 늦춘 채로도 끝내 따라간다(CDP — 크로미움)
    const cdp = await E.context().newCDPSession(E).catch(() => null);
    if (cdp) {
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 250, downloadThroughput: 4e6 / 8, uploadThroughput: 4e6 / 8 });
      await api("present_media", { op: "seek", t: 6 });
      check("느린 망(4Mbps · 250ms): 캔버스가 발표 위치(6초 근처)로", await waitFor(async () => { const [a, b] = await Promise.all([pv(E), vid(P1)]); return a?.follow && b && near(a.t, b.t, 1.2); }, 8000), JSON.stringify([await pv(E), await vid(P1)]));
      await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await cdp.detach().catch(() => {});
    }
  }
  // ⑤ 손을 뗄 때 — 반복 없는 구간이 끝나 멈춘 영상은 다시 틀지 않는다(소스 가드는 tests/live-media.test.js)

  // ---- 소리 켠 배경 영상 미리 듣기(오너 결정 2026-12-21 — 캔버스는 늘 음소거) ----
  {
    const bgl = () => E.evaluate(() => { const v = document.querySelector("#props-pane .bg-listen video.pb-bgvideo"); return v ? { paused: v.paused, muted: v.muted, vol: v.volume, t: v.currentTime } : null; });
    const canvasBg = () => E.evaluate(() => { const v = document.querySelector("#preview > .layer-bg video.bg-video"); return v ? { muted: v.muted, paused: v.paused } : null; });
    await pickSlide(E, ids[8]); await sleep(400);
    check("미리 듣기: 음소거 배경 영상 장엔 단추가 없다", await E.evaluate(() => !document.querySelector("#props-pane .bg-listen")));
    await pickSlide(E, ids[0]); await sleep(400);
    check("미리 듣기: 배경 영상이 없는 장엔 단추가 없다", await E.evaluate(() => !document.querySelector("#props-pane .bg-listen")));
    await pickSlide(E, ids[6]);
    check("미리 듣기: 소리 켠 배경 영상 장엔 ▶ 미리 듣기(구간 손잡이 없음)", await waitFor(() => E.evaluate(() => { const b = document.querySelector("#props-pane .bg-listen .playbar"); return b && b.offsetParent && b.querySelector(".pb-hs").hidden && b.querySelector(".pb-acts").hidden; }), 3000));
    await E.waitForFunction(() => !document.querySelector("#props-pane .bg-listen .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
    await E.locator("#props-pane .bg-listen .pb-play").click();
    check("미리 듣기: ▶ → 미리보기가 소리와 함께 재생 · 캔버스는 음소거", await waitFor(async () => { const a = await bgl(), c = await canvasBg(); return a && !a.paused && !a.muted && a.vol > 0 && a.t > 0.2 && c?.muted; }, 4000), JSON.stringify([await bgl(), await canvasBg()]));
    // 끌어 옮기기(위치 막대)
    { const r = await E.locator("#props-pane .bg-listen .pb-track").boundingBox();
      await E.mouse.click(r.x + r.width * 0.7, r.y + r.height / 2);
      check("미리 듣기: 막대를 누르면 그 자리(7초)", await waitFor(async () => { const a = await bgl(); return a && a.t > 6.3 && a.t < 8.5; }, 2000), JSON.stringify(await bgl())); }
    await pickSlide(E, ids[7]); await sleep(300);
    const afterSwitch = await E.evaluate(() => [...document.querySelectorAll("video.pb-bgvideo")].some((v) => !v.paused));
    check("미리 듣기: 다른 장을 고르면 멈춘다", !afterSwitch);
    await pickSlide(E, ids[6]); await sleep(400);
    await E.locator("#props-pane .bg-listen .pb-play").click();
    await waitFor(async () => !(await bgl())?.paused, 3000);
    await E.click("#ptab-sound");
    check("미리 듣기: 탭을 바꾸면 멈춘다", await waitFor(() => E.evaluate(() => [...document.querySelectorAll("video.pb-bgvideo")].every((v) => v.paused)), 2000));
    // 사운드 탭 "소리 켠 영상" 줄 — 배경 영상(소리 켬)만 ▶
    const rows = await E.evaluate(() => document.querySelectorAll("#sound-videos .sd-listen").length);
    check("사운드 탭: 소리 켠 배경 영상 줄에 ▶ 미리 듣기 하나(음소거 배경은 없음)", rows === 1, String(rows));
    const sdl = () => E.evaluate(() => { const v = document.querySelector("#sound-videos .sd-listen video"); return v ? { paused: v.paused, muted: v.muted } : null; });
    await E.waitForFunction(() => !document.querySelector("#sound-videos .sd-listen .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
    await E.locator("#sound-videos .sd-listen .pb-play").click();
    check("사운드 탭: ▶ → 소리와 함께 재생", await waitFor(async () => { const a = await sdl(); return a && !a.paused && !a.muted; }, 3000), JSON.stringify(await sdl()));
    // 한 번에 하나 — 트랙 미리듣기를 틀면 배경 미리 듣기는 멈춘다(트랙 <audio>는 문서 밖이라 단추 글자로 본다)
    const trackOn = () => E.evaluate(() => document.querySelector("#sound-list .pb-play")?.textContent === "⏸");
    // 보이는 단추 중 ⏸ + 문서 안 미리보기 영상 중 재생 중(트랙 <audio>는 문서 밖 — 단추로 센다)
    const onCount = () => E.evaluate(() => [...document.querySelectorAll(".pb-play")].filter((b) => b.offsetParent && b.textContent === "⏸").length
      + [...document.querySelectorAll("video.pb-video, video.pb-bgvideo")].filter((v) => !v.paused && !v.closest(".sd-listen")).length);
    await E.waitForFunction(() => !document.querySelector("#sound-list .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
    await E.locator("#sound-list .pb-play").first().click();
    check("한 번에 하나: 트랙 ▶ → 배경 미리 듣기는 멈춤", await waitFor(async () => (await sdl())?.paused && (await trackOn()), 3000), JSON.stringify(await sdl()));
    await E.locator("#sound-videos .sd-listen .pb-play").click();
    check("한 번에 하나: 배경 ▶ → 트랙 미리듣기는 멈춤", await waitFor(async () => !(await sdl())?.paused && !(await trackOn()), 3000));
    check("한 번에 하나: 재생 중인 미리보기는 하나", (await onCount()) === 1, await E.evaluate(() => [...document.querySelectorAll(".pb-play")].filter((b) => b.textContent === "⏸").map((b) => b.closest(".playbar")?.getAttribute("aria-label") + "@" + (b.closest("[id]")?.id)).join(" · ")));
    if (SHOTS) await E.screenshot({ path: join(SHOTS, "desktop-bg-listen-sound-tab.png") });
    await E.click("#ptab-props");
    check("사운드 탭을 떠나면 배경 미리 듣기도 멈춘다", await waitFor(() => E.evaluate(() => [...document.querySelectorAll("video.pb-bgvideo")].every((v) => v.paused)), 2000));
    await pickSlide(E, ids[0]); await sleep(300);
  }

  // ---- 위치 알림 빈도(리뷰 ②) — 1초에 한 번은 재생 중일 때만, 멈추면 4.5초 심장 박동 ----
  {
    await E.evaluate(() => { window.__ms = []; window.__msbc = new BroadcastChannel("lyra-present"); window.__msbc.onmessage = (e) => { if (e.data?.type === "media-state") window.__ms.push(e.data.tab); }; });
    const perTab = async () => { const a = await E.evaluate(() => window.__ms); const m = {}; for (const t of a) m[t] = (m[t] || 0) + 1; return Math.max(0, ...Object.values(m)); };
    await sleep(3200);
    const playingN = await perTab();
    await api("present_media", { op: "pause" }); await sleep(800);
    await E.evaluate(() => { window.__ms = []; });
    await sleep(6000);
    const pausedN = await perTab();
    check("알림: 재생 중엔 1초에 한 번(3.2초에 ≥ 2)", playingN >= 2, String(playingN));
    check("알림: 멈추면 심장 박동만(6초에 1~2)", pausedN >= 1 && pausedN <= 2, String(pausedN));
    check("멈춘 채 7초가 지나도 편집기 플레이바는 남는다", await E.evaluate(() => !document.getElementById("live-media").hidden));
    await E.evaluate(() => window.__msbc.close());
    await api("present_media", { op: "play" });
    await waitFor(async () => !(await vid(P1))?.paused, 3000);
  }

  // ---- 같은 브라우저 직통은 됐는데 서버가 실패(리뷰 ⑤) — 설치판(HTTP 길)에서만: 클라우드 편집기는 소켓으로 보낸다 ----
  if (!CLOUD && !argv.base) {
    await E.route("**/api/tools/present_media", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "시험용 실패", code: "INTERNAL" }) }));
    await tapTrack(E, 0.3);
    check("서버 실패: 같은 PC 발표 창은 이미 옮겨졌다(직통)", await waitFor(async () => { const v = await vid(P1); return v && Math.abs(v.t - 3) < 0.6; }, 3000), JSON.stringify(await vid(P1)));
    const toast = await waitFor(() => E.evaluate(() => /다른 기기의 발표 화면은 그대로/.test(document.getElementById("toast")?.textContent || "")), 3000);
    check("서버 실패: 편집기에 '다른 기기의 발표 화면은 그대로' 알림(앱 안 토스트)", toast, await E.evaluate(() => document.getElementById("toast")?.textContent || ""));
    await E.unroute("**/api/tools/present_media");
    // 이 브라우저에 발표 창이 없는 편집기(다른 기기 R)는 직통을 보내도 받을 창이 없다 → "이 컴퓨터의 발표 창만" 문장을 쓰지 않는다(다시 보기 1번)
    await R.route("**/api/tools/present_media", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "시험용 실패", code: "INTERNAL" }) }));
    await editorUp(R);
    await tapTrack(R, 0.35);
    const rt = await waitFor(() => R.evaluate(() => /발표 화면에 보내지 못했습니다/.test(document.getElementById("toast")?.textContent || "")), 3000);
    const rtext = await R.evaluate(() => document.getElementById("toast")?.textContent || "");
    check("서버 실패(발표 창 없는 기기): 보통 실패 문장 — '이 컴퓨터의 발표 창만'이라 하지 않는다", rt && !/다른 기기의 발표 화면은 그대로|이 컴퓨터의 발표 창만/.test(rtext), rtext);
    await R.unroute("**/api/tools/present_media");
  }

  // ---- 넘기는 순간의 경합(리뷰 ①) — 들어오는 장의 영상을 늦게 받는 동안 seek가 와도 나가는 장의 영상은 그대로 ----
  {
    await api("set_service_transition", { service_id: sid, transition: "fade" });
    await goto(4);
    await waitFor(async () => { const v = await vid(P1); return v && !v.paused && v.t > 0.3; }, 5000);
    await sleep(600);
    const v2path = new URL(v2url, BASE).pathname;
    await P1.route(`**${v2path}*`, async (r) => { await sleep(1200); await r.continue().catch(() => {}); });
    await P1.evaluate(() => { window.__sk = []; document.addEventListener("seeking", (e) => window.__sk.push({ src: e.target.currentSrc || e.target.src || "", t: e.target.currentTime }), true); });
    await E.evaluate(() => { window.__bar = []; window.__barOn = 1; const f = () => { for (const r of document.querySelectorAll("#live-media .lm-row")) window.__bar.push(`${r.dataset.key}|${r.querySelector(".lm-time").textContent}`); if (window.__barOn) requestAnimationFrame(f); }; f(); });
    await goto(5);
    await sleep(250);
    await api("present_media", { op: "seek", key: `v:${ids[5]}:0`, t: 4.5 });   // 틈 안에서 — 새 장 이름으로
    await api("present_media", { op: "seek", t: 7.5 });                         // key 없이 — 지금 재생 중인 첫 대상
    await waitFor(() => E.evaluate((k) => window.__bar.some((x) => x.startsWith(k) && x.endsWith("/ 0:06.0")), `v:${ids[5]}:0|`), 6000);
    await sleep(300);
    await E.evaluate(() => { window.__barOn = 0; });
    const sk = await P1.evaluate(() => window.__sk);
    const oldSeeks = sk.filter((x) => x.src.includes("/uploads/") && !x.src.includes(v2path));   // 잠들기 방지 영상(nosleep.mp4) 반복은 빼고
    check("경합: 넘기는 사이의 seek가 나가는 장의 영상을 옮기지 않는다", oldSeeks.length === 0, JSON.stringify(oldSeeks));
    const bar = await E.evaluate(() => window.__bar);
    const wrong = bar.filter((x) => x.startsWith(`v:${ids[5]}:`) && x.endsWith("/ 0:10.0"));
    check("경합: 편집기 바가 새 장 이름 아래 옛 영상 길이(10초)를 그리지 않는다", wrong.length === 0, wrong.slice(0, 3).join(" · "));
    check("경합: 새 장 영상이 뜨면 그 길이(6초)로 그린다", bar.some((x) => x.startsWith(`v:${ids[5]}:0|`) && x.endsWith("/ 0:06.0")));
    await P1.unroute(`**${v2path}*`);
    await api("set_service_transition", { service_id: sid, transition: "none" });
    await goto(0);
    await waitFor(async () => { const v = await vid(P1); return v && !v.paused; }, 5000);
    await sleep(800);
  }

  // ---- 소리 켠 배경 영상 → 단색 장으로 페이드: 나가는 배경(바닥 층)은 조작 대상이 아니다(다시 보기 2번) ----
  {
    await api("set_service_transition", { service_id: sid, transition: "fade" });
    await goto(6);
    const bgOn = async () => P1.evaluate(() => { const v = [...document.querySelectorAll("video.bg-video")].find((x) => !x.muted && x.isConnected); return v ? { src: v.getAttribute("src"), t: v.currentTime, paused: v.paused } : null; });
    await waitFor(async () => { const b = await bgOn(); return b && !b.paused && b.t > 0.3; }, 6000);
    const b0 = await bgOn();
    const bgKeyStr = `bg:${b0?.src || ""}`;
    check("배경 영상 장: 편집기 바에 배경 영상 줄", await waitFor(() => E.evaluate((k) => [...document.querySelectorAll("#live-media .lm-row")].some((r) => r.dataset.key === k), bgKeyStr), 5000), bgKeyStr);
    // 캔버스의 배경 영상도 따른다(소리는 내지 않는다 — 소리 켠 배경이라도 캔버스는 음소거)
    {
      await pickSlide(E, ids[6]);
      await api("present_media", { op: "seek", key: bgKeyStr, t: 4 });
      const pbg = () => E.evaluate(() => { const v = document.querySelector("#preview > .layer-bg video.bg-video"); return v ? { t: v.currentTime, paused: v.paused, follow: v.dataset.liveFollow === "1", muted: v.muted } : null; });
      check("미리보기: 소리 켠 배경 영상도 캔버스가 발표 위치(4초)를 따른다 · 음소거", await waitFor(async () => { const a = await pbg(); return a?.follow && a.muted && a.t >= 3.6 && a.t < 5.5; }, 4000), JSON.stringify(await pbg()));
      await pickSlide(E, ids[0]);
      await sleep(300);
    }
    await P1.evaluate(() => { window.__bsk = []; document.addEventListener("seeking", (e) => { if (e.target.classList?.contains("bg-video")) window.__bsk.push(e.target.currentTime); }, true); });
    const t0 = Date.now();
    await goto(7);
    await sleep(Math.max(0, 100 - (Date.now() - t0)));
    await api("present_media", { op: "seek", key: bgKeyStr, t: 7 });
    const sentAt = Date.now() - t0;
    await sleep(500);
    await E.evaluate(() => { window.__bbar = []; window.__bbarOn = 1; const f = () => { for (const r of document.querySelectorAll("#live-media .lm-row")) window.__bbar.push(r.dataset.key); if (window.__bbarOn) requestAnimationFrame(f); }; f(); });
    await sleep(1200);
    await E.evaluate(() => { window.__bbarOn = 0; });
    const bsk = await P1.evaluate(() => window.__bsk);
    check(`배경 페이드: 넘긴 뒤 ${sentAt}ms의 seek가 나가는 배경 영상을 옮기지 않는다`, bsk.length === 0, JSON.stringify(bsk));
    const bbar = await E.evaluate(() => window.__bbar);
    check("배경 페이드: 넘기고 0.5초 뒤부터 편집기 바에 그 배경 줄이 없다", !bbar.some((k) => k.startsWith("bg:")), bbar.filter((k) => k.startsWith("bg:")).slice(0, 2).join(" · "));
    await api("set_service_transition", { service_id: sid, transition: "none" });
    await goto(0);
    await waitFor(async () => { const v = await vid(P1); return v && !v.paused; }, 5000);
    await sleep(800);
  }

  // ---- 클라우드: 검토자는 볼 수만 · 행 쓰기 0 ----
  if (CLOUD) {
    const rv = await fetch(`${BASE}/api/tools/present_media`, { method: "POST", headers: { "content-type": "application/json", origin: BASE, "x-lyra-dev-user": "reviewer@example.org" }, body: JSON.stringify({ op: "pause" }) });
    check("검토자: present_media FORBIDDEN(403)", rv.status === 403, String(rv.status));
    const ad = await fetch(`${BASE}/api/tools/present_media`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ op: "seek", t: 4 }) });
    check("present_media: 행 쓰기 0 · 읽기 ≤ 2", ad.ok && Number(ad.headers.get("x-lyra-rows-written")) === 0 && Number(ad.headers.get("x-lyra-rows-read")) <= 2,
      `w=${ad.headers.get("x-lyra-rows-written")} r=${ad.headers.get("x-lyra-rows-read")}`);
    const ctxR = await browser.newContext({ viewport: { width: 1440, height: 900 }, extraHTTPHeaders: { "x-lyra-dev-user": "reviewer@example.org" } });
    const V = await openEditor(ctxR, sid);
    check("검토자 편집기: 플레이바는 보이고 단추는 꺼짐", await waitFor(() => V.evaluate(() => !document.getElementById("live-media").hidden && document.querySelector("#live-media .lm-play").disabled), 6000));
    const before = (await vid(P1)).t;
    await tapTrack(V, 0.9); await sleep(800);
    check("검토자: 막대를 눌러도 발표 창은 그대로", Math.abs((await vid(P1)).t - before) > 0.3 && Math.abs((await vid(P1)).t - 9) > 0.5);
    await ctxR.close();
  }

  // ---- 발표 출력 ----
  const shape1 = await outputShape(P1);
  check("발표 출력에 새 요소 없음(조작 전후 요소 목록 같음 · 커서 그대로)", shape0.outside === shape1.outside && shape0.cursor === shape1.cursor, shape0.outside === shape1.outside ? "" : `${shape0.outside}\n≠\n${shape1.outside}`);
  const noUi = await P1.evaluate(() => !document.querySelector(".live-media, .lm-row, .lm-track, .playbar, #live-media") && !/\d:\d\d\.\d \//.test(document.body.innerText));
  check("발표 화면에 플레이바·시간 글자 없음", noUi);

  // ---- 휴대폰 390 · 아이패드 820(손가락) ----
  for (const dev of [{ name: "phone-390", w: 390, h: 844 }, { name: "ipad-820", w: 820, h: 1180 }]) {
    const ctx = await browser.newContext({ viewport: { width: dev.w, height: dev.h }, hasTouch: true, isMobile: dev.w < 500, ...ctxHeaders });
    const M = await openEditor(ctx, sid);
    const vis = await waitFor(() => M.evaluate(() => !document.getElementById("live-media").hidden), 5000);
    check(`${dev.name}: 플레이바가 보인다`, vis);
    const sz = await M.evaluate(() => {
      const b = document.querySelector("#live-media .lm-play").getBoundingClientRect(), t = document.querySelector("#live-media .lm-track").getBoundingClientRect();
      const lm = document.getElementById("live-media").getBoundingClientRect();
      return { bw: b.width, bh: b.height, th: t.height, tw: t.width, right: lm.right, vw: innerWidth };
    });
    check(`${dev.name}: 단추·막대 44px · 화면 안`, sz.bw >= 44 && sz.bh >= 44 && sz.th >= 44 && sz.tw > 150 && sz.right <= sz.vw + 0.5, JSON.stringify(sz));
    await tapTrack(M, 0.7, { touch: true });
    check(`${dev.name}: 탭으로 옮기기(7초)`, await waitFor(async () => { const v = await vid(P1); return v && Math.abs(v.t - 7) < 0.6; }, 4000), JSON.stringify(await vid(P1)));
    if (dev.w < 500) await M.click('#mobile-tabs button[data-pane="canvas"]').catch(() => {});
    check(`${dev.name}: 편집 화면 캔버스도 발표 화면 위치(7초 근처)를 따른다`, await waitFor(async () => { const [a, b] = await Promise.all([pv(M), vid(P1)]); return a?.follow && b && near(a.t, b.t, 0.7); }, 4000), JSON.stringify([await pv(M), await vid(P1)]));
    await M.locator("#live-media .lm-play").first().tap();
    check(`${dev.name}: 탭 ⏸`, await waitFor(async () => (await vid(P1))?.paused, 4000));
    check(`${dev.name}: 캔버스도 멈춤`, await waitFor(async () => (await pv(M))?.paused, 3000), JSON.stringify(await pv(M)));
    if (SHOTS) await M.screenshot({ path: join(SHOTS, `${dev.name}-preview.png`) });
    await M.locator("#live-media .lm-play").first().tap();
    await waitFor(async () => !(await vid(P1))?.paused, 3000);
    if (SHOTS) { await sleep(400); await M.screenshot({ path: join(SHOTS, `${dev.name}.png`) }); }
    // 소리 켠 배경 영상 미리 듣기 — 손가락으로(속성)
    await pickSlide(M, ids[6]);
    if (dev.w < 500) await M.click('#mobile-tabs button[data-pane="props"]').catch(() => {});
    else await M.click("#props-toggle").catch(() => {});
    const lb = M.locator("#props-pane .bg-listen .pb-play");
    if (await waitFor(() => lb.isVisible(), 4000)) {
      await M.waitForFunction(() => !document.querySelector("#props-pane .bg-listen .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
      const bsz = await lb.boundingBox();
      await lb.tap();
      const st = () => M.evaluate(() => { const v = document.querySelector("#props-pane .bg-listen video.pb-bgvideo"); return v ? { paused: v.paused, muted: v.muted } : null; });
      check(`${dev.name}: 배경 영상 미리 듣기 탭 ▶(44px · 소리 켬)`, bsz.height >= 44 && bsz.width >= 44 && await waitFor(async () => { const a = await st(); return a && !a.paused && !a.muted; }, 3000), JSON.stringify([bsz, await st()]));
      if (SHOTS) await M.screenshot({ path: join(SHOTS, `${dev.name}-bg-listen.png`) });
      await lb.tap();
      check(`${dev.name}: 탭 ⏸`, await waitFor(async () => (await st())?.paused, 2000));
    } else check(`${dev.name}: 배경 영상 미리 듣기 단추가 보인다`, false);
    await ctx.close();
  }

  // ---- WebKit(있으면) — 사파리 엔진 편집기(아이패드)가 크로미움 발표 창을, WebKit 발표 창이 같은 문맥 편집기를 ----
  let wk = null;
  try { wk = await pw.webkit.launch(); browsers.push(wk); } catch (e) { console.log(`⏭ WebKit 없음 — ${String(e.message).split("\n")[0]}`); }
  if (wk && Object.keys(HEADERS).length) console.log("⏭ WebKit — Access 뒤에선 소켓에 시험 토큰을 실을 수 없어 건너뜀(로컬에서 봄)");
  else if (wk) {
    const ctx = await wk.newContext({ viewport: { width: 820, height: 1180 }, hasTouch: true, ...ctxHeaders });
    const W = await openEditor(ctx, sid);
    check("WebKit 편집기: 플레이바", await waitFor(() => W.evaluate(() => !document.getElementById("live-media").hidden), 6000));
    await tapTrack(W, 0.3, { touch: true });
    check("WebKit 편집기 → 크로미움 발표 창(3초)", await waitFor(async () => { const v = await vid(P1); return v && Math.abs(v.t - 3) < 0.6; }, 4000), JSON.stringify(await vid(P1)));
    await pickSlide(W, ids[0]);
    check("WebKit 아이패드 820: 캔버스가 발표 화면 위치를 따른다 · 음소거", await waitFor(async () => { const [a, b] = await Promise.all([pv(W), vid(P1)]); return a?.follow && a.muted && b && near(a.t, b.t, 0.8); }, 5000), JSON.stringify([await pv(W), await vid(P1)]));
    await api("present_media", { op: "pause" });
    check("WebKit 아이패드 820: 캔버스도 멈춤", await waitFor(async () => (await pv(W))?.paused, 4000), JSON.stringify(await pv(W)));
    await api("present_media", { op: "play" });
    { const pctx = await wk.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, ...ctxHeaders });
      const WM = await openEditor(pctx, sid);
      await pickSlide(WM, ids[0]);
      await WM.click('#mobile-tabs button[data-pane="canvas"]').catch(() => {});
      await api("present_media", { op: "seek", t: 5 });
      check("WebKit 휴대폰 390: 편집 화면 캔버스가 발표 위치(5초 근처)를 따른다", await waitFor(async () => { const [a, b] = await Promise.all([pv(WM), vid(P1)]); return a?.follow && b && near(a.t, b.t, 0.8); }, 5000), JSON.stringify([await pv(WM), await vid(P1)]));
      await pctx.close(); }
    const WP = await ctx.newPage();
    await WP.goto(`${BASE}/presenter/`);
    await WP.waitForSelector("#deck video.el-video", { timeout: 15000 });
    await sleep(800);
    await tapTrack(W, 0.6, { touch: true });
    check("WebKit 발표 창도 따라간다(6초)", await waitFor(async () => { const v = await vid(WP); return v && Math.abs(v.t - 6) < 0.8; }, 4000), JSON.stringify(await vid(WP)));
    await ctx.close();
  }

  const fmt = (a) => (a.length ? `${Math.round(median(a))}ms (중앙값 · ${a.map((x) => Math.round(x)).join("/")})` : "–");
  console.log(`\n⏱ 옮기기 지연(편집기 손 뗌 → 발표 창 seeking): 같은 PC ${fmt(lat.same)} · 다른 기기 ${fmt(lat.remote)}`);
  check("같은 PC 지연 ≤ 150ms(중앙값)", median(lat.same) <= 150, fmt(lat.same));
} catch (e) {
  console.error(e);
  check("시험이 끝까지 돌았다", false, e.message);
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  if (sid) await api("delete_service", { service_id: sid }).catch((e) => console.log(`(합성 예배를 지우지 못함: ${e.message.slice(0, 80)})`));
  stopServer();
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 통과${bad.length ? ` — 실패: ${bad.map((r) => r.name).join(" · ")}` : ""}`);
  process.exit(bad.length ? 1 : 0);
}
