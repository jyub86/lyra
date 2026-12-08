#!/usr/bin/env bun
// 페이드 전환이 검정을 지나지 않는지 — 프레임을 떠서 본다(2026-12-08, 크로마키 방송 보고). 합성 데이터만.
//   PLAYWRIGHT_CORE=<playwright-core 1.58.2의 index.mjs> bun run tests/e2e-fade.js [--only=chromium|webkit] [--base=http://…]
//   (--base가 없으면 설치판 서버를 임시 데이터 폴더로 스스로 띄운다 — 포트 8796. 클라우드 wrangler dev 주소를 줘도 된다)
//
// 어떻게 보나:
//   ① 멈춘 프레임: 전환이 시작되는 순간 document.getAnimations()로 그 전환(CSSTransition)을 멈추고 0~끝을 고르게 옮겨 가며 찍는다.
//      → 모든 픽셀이 "이전 장과 새 장 사이"(채널마다 min−여유 ~ max+여유)여야 한다 = 두 장의 섞임뿐, 검정·빈 화면 없음.
//   ② 실제 시간: 멈추지 않고 키를 누른 뒤 1.2초 동안 계속 찍어 같은 검사(늦게 뜨는 배경 영상 · 정리 순서까지).
//   ③ 연타: 전환 중에 4번 더 넘긴다 → 어느 프레임에도 거의 검은 픽셀이 없고, 끝나면 장 하나만 불투명하게 남는다.
//   경우: 같은 크로마 단색 · 다른 단색 · 그림 배경 · 배경 영상(다른 영상) · 같은 배경 영상 이어 쓰기 · 영상 → 단색 ·
//        첫 장면이 늦은 영상(응답을 1.2초 늦춤) · 밀기(slide) 전환.
//   기기: 크로미움·WebKit 1280×720, WebKit 아이패드 820×1180 · 아이폰 390×844.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { decodePng, outOfMix, darkerThanBoth, darkShare, meanLum, ff } from "./_frames.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, v] = a.slice(2).split("="); return [k, v ?? "1"]; }));
const PORT = Number(process.env.E2E_PORT || 8796);
let BASE = argv.base || `http://127.0.0.1:${PORT}`;
const pw = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-fade-"));
// 스테이징처럼 Access 뒤에 있으면 서비스 토큰 머리를 JSON으로(값은 찍지 않는다): E2E_HEADERS='{"cf-access-client-id":…}'
const EXTRA = process.env.E2E_HEADERS ? JSON.parse(process.env.E2E_HEADERS) : {};
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 합성 미디어(ffmpeg) ----
const box = (c) => `drawbox=x=120:y=90:w=420:h=260:color=${c}:t=fill,drawbox=x=760:y=380:w=380:h=240:color=white@0.6:t=fill`;
const media = {
  imgA: ff(["-f", "lavfi", "-i", "color=c=0xd08030:s=1280x720:d=1", "-vf", box("0x204060"), "-frames:v", "1"], join(work, "a.png")),
  imgB: ff(["-f", "lavfi", "-i", "color=c=0x3a78c8:s=1280x720:d=1", "-vf", box("0xf0e060"), "-frames:v", "1"], join(work, "b.png")),
  v1: ff(["-f", "lavfi", "-i", "color=c=0x7a3fa0:s=1280x720:r=30:d=4", "-vf", box("0xffd000"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v1.mp4")),
  v2: ff(["-f", "lavfi", "-i", "color=c=0x2f9a8a:s=1280x720:r=30:d=4", "-vf", box("0xe04040"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v2.mp4")),
  v3: ff(["-f", "lavfi", "-i", "color=c=0xc06090:s=1280x720:r=30:d=4", "-vf", box("0x40e0a0"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v3-slow.mp4")),
  v4: ff(["-f", "lavfi", "-i", "color=c=0x9a7a20:s=1280x720:r=30:d=4", "-vf", box("0x20a0e0"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v4-slow.mp4")),
  gif: ff(["-f", "lavfi", "-i", "color=c=0xb04080:s=640x360:r=5:d=1", "-vf", "drawbox=x=60:y=45:w=210:h=130:color=0x40e0e0:t=fill"], join(work, "g.gif")),
  v5: ff(["-f", "lavfi", "-i", "color=c=0x406020:s=1280x720:r=30:d=4", "-vf", box("0xe0a0e0"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v5-never.mp4")),
};

let server = null;
async function api(tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...EXTRA }, body: JSON.stringify(args) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${tool} ${res.status} ${JSON.stringify(body)}`);
  return body;
}
async function startServer() {
  spawnSync("bun", ["run", "scripts/gen-assets.js"], { cwd: REPO, stdio: "ignore" });
  server = spawn("bun", ["run", "server/index.js"], { cwd: REPO, stdio: "ignore",
    env: { ...process.env, PORT: String(PORT), LYRA_DATA: join(work, "data"), LYRA_OPEN: "0" } });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/api/tools/list_services`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).ok) return; } catch {} await sleep(150); }
  throw new Error("server did not start");
}

const GREEN = "#00b140", BLUE = "#0047bb";
const T = (text) => [{ type: "text", x: 0.1, y: 0.62, w: 0.8, h: 0.25, text, size: 7, color: "#ffffff", align: "center", weight: 800 }];
// 위쪽 글씨 — 다음 장(아래쪽 글씨)의 배경이 늦을 때 "이전 장의 글씨가 남아 겹쳐 보이는지"를 픽셀로 보려고 자리를 나눈다.
const TOP = (text) => [{ type: "text", x: 0.1, y: 0.08, w: 0.8, h: 0.25, text, size: 7, color: "#ffffff", align: "center", weight: 800 }];
const TOP_BAND = { y0: 0.08, y1: 0.33, x0: 0.15, x1: 0.85 };
async function build() {
  const up = async (path, name) => (await api("upload_media", { filename: name, data_base64: readFileSync(path).toString("base64") })).url;
  const u = { imgA: await up(media.imgA, "a.png"), imgB: await up(media.imgB, "b.png"), v1: await up(media.v1, "v1.mp4"),
    v2: await up(media.v2, "v2.mp4"), v3: await up(media.v3, "v3-slow.mp4"), v4: await up(media.v4, "v4-slow.mp4"), v5: await up(media.v5, "v5-never.mp4"), gif: await up(media.gif, "g.gif") };
  const svc = await api("create_service", { title: "페이드 시험(합성)", date: "2026-12-13", worship_part: "1부" });
  const sid = svc.service_id || svc.id;
  const vid = (url) => ({ type: "video", url, loop: true, muted: true });
  const plan = [
    ["chroma-1", { type: "color", value: GREEN }, "가나다 하나"],
    ["chroma-2", { type: "color", value: GREEN }, "라마바 둘"],                 // 같은 크로마 단색
    ["blue", { type: "color", value: BLUE }, "사아자 셋"],                      // 다른 단색
    ["image-a", { type: "image", url: u.imgA }, "그림 넷"],
    ["image-b", { type: "image", url: u.imgB }, "그림 다섯"],
    ["video-1", vid(u.v1), "영상 여섯"],
    ["video-1b", vid(u.v1), "같은 영상 일곱"],                                  // 같은 배경 영상 이어 쓰기
    ["video-2", vid(u.v2), "다른 영상 여덟"],
    ["chroma-3", { type: "color", value: GREEN }, "단색 아홉"],                 // 영상 → 단색
    ["video-slow", vid(u.v3), "늦은 영상 열"],                                  // 첫 장면이 늦다
    ["chroma-4", { type: "color", value: GREEN }, "단색 열하나"],
    ["chroma-5", { type: "color", value: GREEN }, "단색 열둘"],
    ["blue-2", { type: "color", value: BLUE }, "단색 열셋"],
    ["chroma-6", { type: "color", value: GREEN }, "단색 열넷"],
    ["blue-3", { type: "color", value: BLUE }, "단색 열다섯"],
    ["chroma-7", { type: "color", value: GREEN }, "단색 열여섯"],
    // 늦거나 끝내 안 오는 배경 영상(리뷰 2026-12-08): 이전 장(위쪽 글씨)의 배경이 남고 그 글씨는 사라져야 한다
    ["top-1", { type: "color", value: GREEN }, "윗 글씨 하나", TOP],          // 16
    ["slow-2", vid(u.v4), "늦은 영상 아래"],                                    // 17 첫 장면 2.5초 늦음
    ["slow-2b", vid(u.v4), "같은 늦은 영상"],                                   // 18 아직 늦는 중에 같은 영상으로
    ["top-2", { type: "color", value: GREEN }, "윗 글씨 둘", TOP],             // 19
    ["v404", vid("/uploads/01ZZZZZZZZZZZZZZZZZZZZZZZZ.mp4"), "없는 영상"],     // 20 404
    ["top-3", { type: "color", value: GREEN }, "윗 글씨 셋", TOP],             // 21
    ["never", vid(u.v5), "응답 없는 영상"],                                     // 22 응답이 오지 않는다
    ["top-4", { type: "color", value: GREEN }, "윗 글씨 넷", TOP],             // 23
    // GIF 배경(isLiveBackground) — 영상이 아니라 들어 올리지 않고 bg-pending 길(받을 때까지 이전 배경)이어야 한다
    ["gif-slow", { type: "image", url: u.gif }, "늦은 GIF"],                   // 24 2.5초 늦음
    ["top-5", { type: "color", value: GREEN }, "윗 글씨 다섯", TOP],           // 25
    ["gif404", { type: "image", url: "/uploads/01ZZZZZZZZZZZZZZZZZZZZZZZY.gif" }, "없는 GIF"],   // 26 404
  ];
  for (const [, background, text, at] of plan) await api("add_slide", { service_id: sid, background, elements: (at || T)(text) });
  await api("set_service_transition", { service_id: sid, transition: "fade" });
  return { sid, plan: plan.map((p) => p[0]) };
}

// 전환이 시작되면(새 스테이지가 deck에 붙는 순간) 그 전환을 멈춰 둔다.
const HOOK = () => {
  window.__fade = null;
  const deck = document.getElementById("deck");
  const mo = new MutationObserver(() => {
    // 스테이지 자체 또는 그 안의 배경·글씨 층(예전 방식)에 걸린 전환
    const anims = document.getAnimations().filter((a) => a.effect?.target?.closest?.("#deck .slide-layers")
      && ["opacity", "transform"].includes(a.transitionProperty));
    if (!anims.length) return;
    anims.forEach((a) => a.pause());
    // 새 장의 배경이 아직인 채 시작했는가(새 영상 층을 새 장 바로 아래로 꺼냈거나 · 그림이 아직이라 bg-pending) — 그러면 이전 배경을 지키는 길이다
    const top = document.getElementById("deck").lastElementChild, prev = top?.previousElementSibling;
    window.__pendingStart = !!top?.classList.contains("bg-pending")
      || (!!prev?.classList.contains("layer-bg") && [...prev.querySelectorAll("video")].some((v) => v.readyState < 2 || v.classList.contains("bg-fade")));
    window.__fade = anims; mo.disconnect();
  });
  mo.observe(deck, { childList: true });
};

async function runDevice(browserType, label, viewport, ctxOpts, sid, plan) {
  const browser = await browserType.launch(browserType.name() === "chromium" ? { executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--autoplay-policy=no-user-gesture-required"] } : {});
  const ctx = await browser.newContext({ viewport, ...ctxOpts, extraHTTPHeaders: EXTRA,
    ...(argv.video ? { recordVideo: { dir: argv.video, size: viewport } } : {}) });
  const page = await ctx.newPage();
  // 늦은 영상: 올린 파일 주소(/uploads/<ULID>.mp4 · 클라우드 <sha256>.mp4 — 원래 파일 이름은 주소에 없다)로 고른다.
  // (예전엔 "v3-slow"라는 이름으로 찾아서 아무것도 늦추지 않았다 — 리뷰 2026-12-08)
  const svcNow = await api("get_service", { service_id: sid });
  const urlAt = (i) => svcNow.slides[i]?.background?.url || "";
  const URL_V3 = urlAt(9), URL_V4 = urlAt(17), URL_NEVER = urlAt(22), URL_GIF = urlAt(24);
  await page.route(/\/uploads\/.*\.gif/, async (route) => {
    // 처음 보는 GIF: 그 장으로 넘긴 뒤 2.5초까지 아무 요청도(이웃 미리 받기 포함) 끝나지 않는다
    if (URL_GIF && route.request().url().includes(URL_GIF)) while (Date.now() < gifOpenAt) await sleep(50);
    route.continue().catch(() => {});
  });
  let slowUrl = null, gifOpenAt = Infinity;
  const held = [];
  await page.route(/\/uploads\/.*\.mp4/, async (route) => {
    const u = route.request().url();
    if (URL_NEVER && u.includes(URL_NEVER)) { held.push(route); return; }        // 응답하지 않는다
    if (URL_V4 && u.includes(URL_V4)) await sleep(2500);                           // 처음 보는 큰 영상(2.5초)
    else if (slowUrl && u.includes(slowUrl)) await sleep(1200);
    route.continue().catch(() => {});
  });
  // 만든 <video>를 모두 기억한다 — 떼어 낸 채 재생 중인 것이 남는지 · 같은 영상이 이어질 때 새로 만들지 않는지
  await page.addInitScript(() => {
    const orig = Document.prototype.createElement;
    window.__vids = [];
    Document.prototype.createElement = function (t, o) { const e = orig.call(this, t, o); if (String(t).toLowerCase() === "video") window.__vids.push(e); return e; };
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/presenter/?start=${sid}`);
  await page.waitForFunction(() => document.querySelector("#deck .slide-layers .el"), null, { timeout: 15000 });
  await sleep(800);
  const deckBox = await page.locator("#deck").boundingBox();
  // 안내 줄(#hint)은 처음 몇 초 뒤 스스로 사라지며 화면 위에 겹친다 → 시험에서는 감춘다(전환과 상관없는 변화).
  await page.addStyleTag({ content: "#hint { display: none !important; }" });
  // WebKit 스크린샷이 가끔 멈춘다(시험 도구) → 짧게 기다리고 한 번 더.
  const shot = async () => {
    for (let k = 0; ; k++) {
      try { return decodePng(await page.screenshot({ clip: deckBox, animations: "allow", timeout: 8000 })); }
      catch (e) { if (k >= 2) throw e; }
    }
  };
  const stageCount = () => page.evaluate(() => document.querySelectorAll("#deck > .slide-layers").length);
  const idx = () => page.evaluate(() => document.querySelector("#deck > .slide-layers:last-child")?.textContent || "");
  const strips = [];

  async function rest() { await page.waitForFunction(() => document.querySelectorAll("#deck > .slide-layers").length === 1, null, { timeout: 8000 }).catch(() => {}); await sleep(500); return shot(); }

  // ① 멈춘 프레임
  async function frozen(name, opts = {}) {
    const A = await rest();
    await page.evaluate(HOOK);
    await page.keyboard.press("ArrowRight");
    const got = await page.waitForFunction(() => window.__fade, null, { timeout: 6000 }).then(() => true, () => false);
    const frames = [];
    if (got) {
      const dur = await page.evaluate(() => window.__fade[0].effect.getTiming().duration);
      for (let k = 0; k <= 10; k++) {
        await page.evaluate((t) => window.__fade.forEach((a) => { a.currentTime = t; }), dur * k / 10);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        frames.push(await shot());
      }
      await page.evaluate(() => window.__fade.forEach((a) => a.play()));
    }
    const pendingStart = got && await page.evaluate(() => window.__pendingStart);
    const B = await rest();
    // 새 배경 영상이 전환 동안 아직 오지 않았으면(스테이징처럼 먼 저장소) 전환의 끝은 "이전 배경 + 새 글씨"다 — 그 끝 프레임(E)도 끝점으로 본다.
    // 이때는 옛 글씨(아래 장)·새 글씨(위 장)가 따로 사라지고 떠올라 겹친 글자 픽셀이 배경 쪽으로 묽어진다 → 바닥 영상 이어 쓰기와 같은 판정(검정만 엄격히).
    const E = frames[frames.length - 1] || B;
    const held = pendingStart || outOfMix(E, B, B) > 0.01;
    const worst = Math.max(0, ...frames.map((f) => Math.min(outOfMix(f, A, B), outOfMix(f, A, E))));
    const darker = Math.max(0, ...frames.map((f) => Math.min(darkerThanBoth(f, A, B), darkerThanBoth(f, A, E))));
    const lums = frames.map(meanLum);
    if (process.env.E2E_DEBUG) console.log(`  ${label} ${name} 프레임 ${frames.length}`);
    // 바닥 영상을 이어 쓸 때는 옛 글씨와 새 글씨가 반투명으로 겹쳐 글자 가장자리가 두 장보다 조금 밝을 수 있다(검정 쪽이 아니다).
    // 바닥 영상을 이어 쓸 때(두 스테이지가 투명 — 글씨만): 옛 글씨와 새 글씨가 같은 자리에 반투명으로 겹친 픽셀은 배경색 쪽으로
    // 조금 묽어진다(두 장보다 어두울 수 있다). 검정이 아니라 배경(크로마) 쪽이므로 검은 픽셀만 따로 본다.
    const black = Math.max(0, ...frames.map((f) => darkShare(f))) - Math.max(darkShare(A), darkShare(B));
    const loose = opts.textOverlap || held;
    const pass = loose ? black < 0.001 && darker < 0.02 : darker < 0.001 && worst < 0.003;
    check(`${label} · ${name} · 멈춘 프레임 11장이 두 장의 섞임뿐${opts.textOverlap ? "(겹친 글자 픽셀은 배경 쪽으로)" : ""}`, got && pass,
      `${got ? "" : "전환을 못 잡음 · "}두 장보다 어두운 픽셀 ${(darker * 100).toFixed(2)}% · 섞임 밖 ${(worst * 100).toFixed(2)}%${held ? ` · 새 배경이 늦어 이전 배경을 지킴(검은 픽셀 ${(black * 100).toFixed(2)}%)` : ""} · 밝기 ${meanLum(A)}→[${lums.join(",")}]→${meanLum(B)}`);
    strips.push({ name, frames: [A, ...frames, B] });
  }
  // ② 실제 시간. prevBg = 새 장의 배경이 늦는 동안 이전 장의 배경색이 남고(그 위 이전 글씨는 사라진다) 새 글씨만 얹힌다 —
  //   그 자리(이전 글씨가 있던 곳)는 두 끝 장의 섞임이 아니라 이전 배경색이어도 된다.
  async function realtime(name, ms = 1200, prevBg = null) {
    const A = await rest();
    await page.keyboard.press("ArrowRight");
    const frames = [], t0 = Date.now();
    while (Date.now() - t0 < ms) frames.push(await shot());
    const B = await rest();
    // 이전 글씨가 이전 배경색으로 사라지는 중(A ↔ 이전 배경) · 새 글씨가 이전 배경 위로 떠오르는 중(이전 배경 ↔ B)도 섞임이다.
    const between = (v, a, b) => v >= Math.min(a, b) - 24 && v <= Math.max(a, b) + 24;
    const okPx = prevBg && ((f, i) => [0, 1, 2].every((k) => between(f.px[i + k], A.px[i + k], prevBg[k]))
      || [0, 1, 2].every((k) => between(f.px[i + k], prevBg[k], B.px[i + k])));
    const worst = Math.max(0, ...frames.map((f) => outOfMix(f, A, B, 14, okPx)));
    const darker = Math.max(0, ...frames.map((f) => darkerThanBoth(f, A, B, 14, okPx)));
    check(`${label} · ${name} · 실제 시간 ${frames.length}장이 두 장의 섞임뿐`, darker < 0.001 && worst < 0.003,
      `두 장보다 어두운 픽셀 ${(darker * 100).toFixed(2)}% · 섞임 밖 ${(worst * 100).toFixed(2)}% · 밝기 ${meanLum(A)}→[${frames.map(meanLum).join(",")}]→${meanLum(B)}`);
  }

  // 0 → 1 같은 크로마 단색, 1 → 2 다른 단색, 2 → 3 단색→그림, 3 → 4 그림→그림, 4 → 5 그림→영상, 5 → 6 같은 영상, 6 → 7 다른 영상, 7 → 8 영상→단색
  await frozen("같은 크로마 단색(글씨만 바뀜)");
  await frozen("크로마 단색 → 다른 단색");
  await frozen("단색 → 그림 배경");
  await frozen("그림 → 그림");
  await frozen("그림 → 배경 영상");
  await frozen("같은 배경 영상 이어 쓰기", { textOverlap: true });
  await frozen("배경 영상 → 다른 영상");
  await frozen("배경 영상 → 크로마 단색");
  // 8 → 9 첫 장면이 늦은 영상(실제 시간 — 영상이 뜨기 전까지도 검정이 없어야)
  slowUrl = URL_V3;
  await realtime("첫 장면이 1.2초 늦은 배경 영상(이전 배경이 남고 이전 글씨는 사라짐)", 2200, [0x00, 0xb1, 0x40]);
  slowUrl = null;
  await realtime("늦은 영상 → 크로마 단색");
  // ③ 연타: 10 → 15까지 전환 중에 계속 넘긴다
  {
    const base = darkShare(await rest());   // 쉬는 화면에도 있는 것(작은 화면의 반 픽셀 가장자리 등)은 빼고 본다
    const frames = [];
    let busy = true;
    const grab = (async () => { while (busy) frames.push(await shot()); })();
    for (let k = 0; k < 5; k++) { await page.keyboard.press("ArrowRight"); await sleep(70); }
    await sleep(900); busy = false; await grab;
    const dark = Math.max(...frames.map((f) => darkShare(f))) - base;
    const n = await stageCount();
    const last = await idx();
    const op = await page.evaluate(() => getComputedStyle(document.querySelector("#deck > .slide-layers")).opacity);
    check(`${label} · 전환 중 연타 5번 — 검은 픽셀 없음 · 끝나면 장 하나만 불투명`, dark < 0.002 && n === 1 && op === "1" && last.includes("열여섯"),
      `프레임 ${frames.length} · 검은 픽셀 최대 ${(dark * 100).toFixed(2)}% · 남은 스테이지 ${n} · opacity ${op} · "${last}"`);
  }
  // ④ 밀기 전환(검정이 보이면 안 된다 — 둘 다 불투명) : 15 → 14 → 13 거꾸로
  await page.evaluate((sid) => fetch("/api/tools/set_service_transition", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ service_id: sid, transition: "slide" }) }), sid);
  await page.waitForFunction(() => true); await sleep(600);
  {
    const base = darkShare(await rest());
    await page.keyboard.press("ArrowLeft");
    const frames = [], t0 = Date.now();
    while (Date.now() - t0 < 900) frames.push(await shot());
    const dark = Math.max(...frames.map((f) => darkShare(f))) - base;
    check(`${label} · 밀기(slide) 전환 — 검은 픽셀 없음`, dark < 0.002, `프레임 ${frames.length} · 최대 ${(dark * 100).toFixed(2)}%`);
  }
  const setTransition = (t) => page.evaluate(([sid, t]) => fetch("/api/tools/set_service_transition", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ service_id: sid, transition: t }) }), [sid, t]).then(() => sleep(600));
  await setTransition("fade");

  // ⑤ 늦거나 끝내 안 오는 배경 영상(리뷰 2026-12-08) — 실제 시간으로 찍는다.
  //   · 검은 픽셀이 늘지 않는다(영상이 장면을 낼 때까지 · 오류면 계속 이전 장의 배경)
  //   · 전환 시간(+150ms)이 지나면 이전 장의 글씨(위쪽)가 남지 않는다 — 그 자리는 이전 장의 배경색(초록)뿐
  const bandOff = (f) => {
    let n = 0, off = 0;
    for (let y = Math.floor(f.h * TOP_BAND.y0); y < f.h * TOP_BAND.y1; y += 2) for (let x = Math.floor(f.w * TOP_BAND.x0); x < f.w * TOP_BAND.x1; x += 2) {
      const i = (y * f.w + x) * 3; n++;
      if (Math.abs(f.px[i] - 0x00) > 24 || Math.abs(f.px[i + 1] - 0xb1) > 24 || Math.abs(f.px[i + 2] - 0x40) > 24) off++;
    }
    return off / n;
  };
  const goto = async (i) => {
    // 발표 창 키로(번호 + Enter) — 서버로 보내면 스테이징 WebKit은 Access 머리가 소켓에 안 실려 알림을 못 받고 한 장씩 어긋났다
    for (const ch of String(i + 1)) await page.keyboard.press(ch);
    await page.keyboard.press("Enter");
    await page.waitForFunction((i) => document.querySelector("#deck > .slide-layers:last-child")?.textContent.includes(i), [null, "윗 글씨 하나", null, "윗 글씨 둘", null, "윗 글씨 셋", null, "윗 글씨 넷"][i - 16] || "", { timeout: 8000 }).catch(() => {});
  };
  async function pendingCase(name, key, ms, { bandUntil = ms, then = null } = {}) {
    const A = await rest();
    const base = darkShare(A);
    const t0 = Date.now(), frames = [];
    await page.keyboard.press(key);
    let thenDone = !then;
    while (Date.now() - t0 < ms) {
      if (!thenDone && Date.now() - t0 >= then.at) { await then.fn(); thenDone = true; }
      frames.push({ t: Date.now() - t0, f: await shot() });
    }
    if (process.env.E2E_DEBUG) console.log("  DOM", await page.evaluate(() => [...document.getElementById("deck").children].map((n) => `${n.className}[${n.textContent.slice(0, 12)}] op=${n.style.opacity} els=${n.querySelector?.(":scope > .layer-elements")?.style.opacity ?? "-"}`).join(" | ")));
    const dark = Math.max(...frames.map(({ f }) => darkShare(f))) - base;
    // 새 영상이 첫 장면을 못 내면 makeStageDecoded가 400ms까지 기다린 뒤 전환(360ms)을 시작한다 → 1초부터 본다.
    const late = frames.filter(({ t }) => t >= 1000 && t <= bandUntil);
    const band = late.length ? Math.max(...late.map(({ f }) => bandOff(f))) : (bandUntil ? 1 : 0);
    check(`${label} · ${name} — ${frames.length}프레임 검은 픽셀 없음 · 전환 뒤 이전 장의 글씨가 남지 않음(이전 배경만)`, dark < 0.002 && band < 0.01,
      `검은 픽셀 최대 ${(dark * 100).toFixed(2)}% · 이전 글씨 자리의 다른 색 ${(band * 100).toFixed(2)}%(${late.length}프레임) · 밝기 [${frames.filter((_, k) => k % 3 === 0).map(({ f }) => meanLum(f)).join(",")}]`);
  }
  await goto(16);
  // 16 → 17(첫 장면 2.5초 늦음) → 0.9초 뒤 18(같은 영상, 아직 늦는 중)
  await pendingCase("첫 장면이 2.5초 늦은 영상 → 늦는 중에 같은 영상으로 넘김", "ArrowRight", 3800,
    { bandUntil: 2300, then: { at: 900, fn: () => page.keyboard.press("ArrowRight") } });
  {
    // WebKit은 영상을 범위 요청 여러 번으로 받는다 — 시험의 늦추기(2.5초)가 요청마다 걸려 재생이 더 늦게 시작한다 → 8초까지 기다려 본다.
    let v;
    for (let i = 0; i < 16; i++) {
      await sleep(500);
      v = await page.evaluate((u) => {
      const mine = window.__vids.filter((x) => (x.currentSrc || x.src || "").includes(u) && !x.dataset.prebuffer);
      const live = [...document.querySelectorAll("#deck video")].filter((x) => (x.currentSrc || x.src || "").includes(u));
      return { made: mine.length, live: live.length, t: live[0]?.currentTime || 0, paused: live[0]?.paused };
      }, URL_V4);
      if (v.t > 0.3) break;
    }
    check(`${label} · 늦는 중에 같은 배경 영상이 이어지면 <video> 하나 — 새로 만들지 않고 되감기지 않음`, v.made === 1 && v.live === 1 && v.t > 0.3 && !v.paused, JSON.stringify(v));
  }
  await page.keyboard.press("ArrowRight"); await sleep(800);   // 18 → 19
  await pendingCase("없는 배경 영상(404) — 페이드", "ArrowRight", 2600);                   // 19 → 20
  await pendingCase("404 장 → 단색", "ArrowRight", 1200, { bandUntil: 0 });             // 20 → 21
  await pendingCase("응답이 오지 않는 배경 영상 — 페이드", "ArrowRight", 2600);            // 21 → 22
  await pendingCase("응답 없는 장 → 단색", "ArrowRight", 1200, { bandUntil: 0 });        // 22 → 23
  await setTransition("slide");
  await pendingCase("응답이 오지 않는 배경 영상 — 밀기(slide)", "ArrowLeft", 2600);        // 23 → 22
  await page.keyboard.press("ArrowLeft"); await sleep(900);                              // 22 → 21
  await pendingCase("없는 배경 영상(404) — 밀기(slide)", "ArrowLeft", 2600);               // 21 → 20
  await setTransition("fade");
  // GIF 배경 — 영상처럼 들어 올리면 아래(이전 배경)를 바로 치워 검정이 됐다(재확인 2026-12-08)
  await goto(23); await sleep(900);
  await pendingCase("첫 장면이 2.5초 늦은 GIF — 페이드", "ArrowRight", 3200,             // 23 → 24
    { bandUntil: 2300, then: { at: 0, fn: () => { gifOpenAt = Date.now() + 2500; } } });
  await page.keyboard.press("ArrowRight"); await sleep(900);                              // 24 → 25
  await pendingCase("없는 GIF(404) — 페이드", "ArrowRight", 2600);                         // 25 → 26

  // ⑥ 떼어 낸 채 재생 중인 영상이 남지 않는다(버린 스테이지의 영상을 놓는다 — 리뷰 2026-12-08): 영상 장 사이를 빠르게 40번 오간다
  {
    await page.keyboard.press("7"); await page.keyboard.press("Enter");   // 7장(키로 — 위 goto와 같은 이유)
    await sleep(800);
    for (let k = 0; k < 40; k++) { await page.keyboard.press(k % 4 < 2 ? "ArrowRight" : "ArrowLeft"); await sleep(45); }
    await sleep(1500);
    const v = await page.evaluate(() => ({ made: window.__vids.length,
      stray: window.__vids.filter((x) => !x.isConnected && !x.paused && x.getAttribute("src")).length,
      inDeck: document.querySelectorAll("#deck video").length }));
    check(`${label} · 영상 장 사이를 40번 오간 뒤 떼어 낸 채 재생 중인 영상 0개`, v.stray === 0 && v.inDeck <= 2, JSON.stringify(v));
  }
  for (const r of held) await r.abort().catch(() => {});
  check(`${label} · 페이지 오류 없음`, !errors.length, errors.join(" | "));
  await ctx.close();
  await browser.close();
  return strips;
}

// 띠 그림(PPM → PNG, ffmpeg) — 보고용. 장마다 작게 줄여 가로로 잇는다.
function writeStrip(strips, out) {
  const rows = strips.map((s) => s.frames);
  const cols = Math.max(...rows.map((r) => r.length)), cw = 160, chh = 90;
  const W = cols * cw, H = rows.length * chh, img = Buffer.alloc(W * H * 3, 0x20);
  rows.forEach((r, ri) => r.forEach((f, ci) => {
    for (let y = 0; y < chh; y++) for (let x = 0; x < cw; x++) {
      const sx = Math.floor(x * f.w / cw), sy = Math.floor(y * f.h / chh), si = (sy * f.w + sx) * 3, di = ((ri * chh + y) * W + ci * cw + x) * 3;
      img[di] = f.px[si]; img[di + 1] = f.px[si + 1]; img[di + 2] = f.px[si + 2];
    }
  }));
  const ppm = join(work, "strip.ppm");
  writeFileSync(ppm, Buffer.concat([Buffer.from(`P6\n${W} ${H}\n255\n`), img]));
  ff(["-i", ppm], out);
}

try {
  if (!argv.base) await startServer();
  const { sid, plan } = argv.sid ? { sid: argv.sid, plan: [] } : await build();
  const devices = [
    ["chromium", "크로미움 1280", { width: 1280, height: 720 }, {}],
    ["webkit", "WebKit 1280", { width: 1280, height: 720 }, {}],
    ["webkit", "WebKit 아이패드 820", { width: 820, height: 1180 }, { isMobile: false, hasTouch: true, deviceScaleFactor: 1 }],
    ["webkit", "WebKit 아이폰 390", { width: 390, height: 844 }, { hasTouch: true, deviceScaleFactor: 2 }],
    ["chromium", "크로미움 아이폰 390", { width: 390, height: 844 }, { hasTouch: true, deviceScaleFactor: 2 }],
  ].filter((d) => (!argv.only || d[0] === argv.only) && (!argv.device || d[1] === argv.device || d[1].includes(argv.device)));
  for (const [bt, label, vp, opts] of devices) {
    // 장마다 처음부터 — 같은 예배를 1장으로
    await api("present_start", { service_id: sid, page_index: 0 }).catch(() => {});
    await api("present_goto", { service_id: sid, page_index: 0 }).catch(() => {});
    if (devices.length > 1) {
      // 기기마다 따로 띄운 프로세스에서(WebKit을 한 프로세스에서 두 번 띄우면 두 번째 스크린샷이 멈추곤 했다 — 시험 도구 문제)
      const child = Bun.spawn(["bun", "run", fileURLToPath(import.meta.url), `--base=${BASE}`, `--sid=${sid}`, `--device=${label}`,
        ...(argv.strip ? [`--strip=${argv.strip}`] : []), ...(argv.video ? [`--video=${argv.video}`] : [])], { stdout: "pipe", stderr: "inherit", env: process.env });
      const out = await new Response(child.stdout).text();
      await child.exited;
      for (const line of out.split("\n")) {
        if (/^(✅|❌) /.test(line)) { console.log(line); results.push({ ok: line.startsWith("✅") }); }
        else if (line.startsWith("  띠 그림")) console.log(line);
      }
      if (child.exitCode && !out.includes("❌")) check(`${label} · 실행`, false, `종료 코드 ${child.exitCode}`);
      continue;
    }
    const strips = await runDevice(pw[bt], label, vp, opts, sid, plan);
    if (argv.strip && label === "크로미움 1280") { writeStrip(strips, argv.strip); console.log(`  띠 그림: ${argv.strip}`); }
  }
} catch (e) {
  console.error(e); check("실행", false, String(e?.message || e));
} finally {
  server?.kill();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 통과`);
process.exit(failed ? 1 : 0);
