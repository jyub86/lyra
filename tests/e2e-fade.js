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
import { inflateSync } from "node:zlib";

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

// ---- 최소 PNG 해석(8비트 RGB/RGBA, 비월 없음 — 브라우저 스크린샷) ----
function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; if (d[8] !== 8 || d[12]) throw new Error("png form"); }
    else if (type === "IDAT") idat.push(d);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; if (!bpp) throw new Error(`png color type ${ct}`);
  const raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = 0;
      if (f === 1) v = a; else if (f === 2) v = b; else if (f === 3) v = (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[i] = (line[i] + v) & 255;
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) out[(y * w + x) * 3 + k] = line[x * bpp + k];
    prev = line;
  }
  return { w, h, px: out };
}
// 프레임의 픽셀이 두 끝 장 사이인가(채널마다). 넘는 픽셀 비율을 돌려준다. 성긴 표본(2px마다)으로 충분하다.
function outOfMix(f, A, B, tol = 14) {
  let bad = 0, n = 0;
  for (let y = 1; y < f.h - 1; y += 2) for (let x = 1; x < f.w - 1; x += 2) {
    const i = (y * f.w + x) * 3; n++;
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(A.px[i + k], B.px[i + k]) - tol, hi = Math.max(A.px[i + k], B.px[i + k]) + tol;
      if (f.px[i + k] < lo || f.px[i + k] > hi) { bad++; break; }
    }
  }
  return bad / n;
}
// 두 끝 장 모두보다 어두운 픽셀 비율 — 크로마키에 새는 것(검정 쪽으로 꺼짐)은 이것이다.
function darkerThanBoth(f, A, B, tol = 14) {
  let bad = 0, n = 0;
  const L = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
  for (let y = 1; y < f.h - 1; y += 2) for (let x = 1; x < f.w - 1; x += 2) {
    const i = (y * f.w + x) * 3; n++;
    if (L(f.px, i) < Math.min(L(A.px, i), L(B.px, i)) - tol) bad++;
  }
  return bad / n;
}
function darkShare(f, lim = 24) {
  let d = 0, n = 0;
  for (let i = 0; i < f.px.length; i += 6) { n++; if (0.2126 * f.px[i] + 0.7152 * f.px[i + 1] + 0.0722 * f.px[i + 2] < lim) d++; }
  return d / n;
}
const meanLum = (f) => { let s = 0, n = 0; for (let i = 0; i < f.px.length; i += 30) { s += 0.2126 * f.px[i] + 0.7152 * f.px[i + 1] + 0.0722 * f.px[i + 2]; n++; } return Math.round(s / n); };

// ---- 합성 미디어(ffmpeg) ----
function ff(args, out) { const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args, out]); if (r.status) throw new Error(r.stderr.toString()); return out; }
const box = (c) => `drawbox=x=120:y=90:w=420:h=260:color=${c}:t=fill,drawbox=x=760:y=380:w=380:h=240:color=white@0.6:t=fill`;
const media = {
  imgA: ff(["-f", "lavfi", "-i", "color=c=0xd08030:s=1280x720:d=1", "-vf", box("0x204060"), "-frames:v", "1"], join(work, "a.png")),
  imgB: ff(["-f", "lavfi", "-i", "color=c=0x3a78c8:s=1280x720:d=1", "-vf", box("0xf0e060"), "-frames:v", "1"], join(work, "b.png")),
  v1: ff(["-f", "lavfi", "-i", "color=c=0x7a3fa0:s=1280x720:r=30:d=4", "-vf", box("0xffd000"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v1.mp4")),
  v2: ff(["-f", "lavfi", "-i", "color=c=0x2f9a8a:s=1280x720:r=30:d=4", "-vf", box("0xe04040"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v2.mp4")),
  v3: ff(["-f", "lavfi", "-i", "color=c=0xc06090:s=1280x720:r=30:d=4", "-vf", box("0x40e0a0"), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v3-slow.mp4")),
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
async function build() {
  const up = async (path, name) => (await api("upload_media", { filename: name, data_base64: readFileSync(path).toString("base64") })).url;
  const u = { imgA: await up(media.imgA, "a.png"), imgB: await up(media.imgB, "b.png"), v1: await up(media.v1, "v1.mp4"),
    v2: await up(media.v2, "v2.mp4"), v3: await up(media.v3, "v3-slow.mp4") };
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
  ];
  for (const [, background, text] of plan) await api("add_slide", { service_id: sid, background, elements: T(text) });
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
    window.__fade = anims; mo.disconnect();
  });
  mo.observe(deck, { childList: true });
};

async function runDevice(browserType, label, viewport, ctxOpts, sid, plan) {
  const browser = await browserType.launch(browserType.name() === "chromium" ? { executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--autoplay-policy=no-user-gesture-required"] } : {});
  const ctx = await browser.newContext({ viewport, ...ctxOpts, extraHTTPHeaders: EXTRA,
    ...(argv.video ? { recordVideo: { dir: argv.video, size: viewport } } : {}) });
  const page = await ctx.newPage();
  let slowUrl = null;
  // 늦은 영상: 응답을 1.2초 늦춘다(교회 와이파이에서 처음 보는 큰 영상).
  await page.route(/v3-slow|\/uploads\/.*\.mp4/, async (route) => {
    if (slowUrl && route.request().url().includes(slowUrl)) await sleep(1200);
    route.continue();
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
    const B = await rest();
    const worst = Math.max(0, ...frames.map((f) => outOfMix(f, A, B)));
    const darker = Math.max(0, ...frames.map((f) => darkerThanBoth(f, A, B)));
    const lums = frames.map(meanLum);
    if (process.env.E2E_DEBUG) console.log(`  ${label} ${name} 프레임 ${frames.length}`);
    // 바닥 영상을 이어 쓸 때는 옛 글씨와 새 글씨가 반투명으로 겹쳐 글자 가장자리가 두 장보다 조금 밝을 수 있다(검정 쪽이 아니다).
    // 바닥 영상을 이어 쓸 때(두 스테이지가 투명 — 글씨만): 옛 글씨와 새 글씨가 같은 자리에 반투명으로 겹친 픽셀은 배경색 쪽으로
    // 조금 묽어진다(두 장보다 어두울 수 있다). 검정이 아니라 배경(크로마) 쪽이므로 검은 픽셀만 따로 본다.
    const black = Math.max(0, ...frames.map((f) => darkShare(f))) - Math.max(darkShare(A), darkShare(B));
    const pass = opts.textOverlap ? black < 0.001 && darker < 0.02 : darker < 0.001 && worst < 0.003;
    check(`${label} · ${name} · 멈춘 프레임 11장이 두 장의 섞임뿐${opts.textOverlap ? "(겹친 글자 픽셀은 배경 쪽으로)" : ""}`, got && pass,
      `${got ? "" : "전환을 못 잡음 · "}두 장보다 어두운 픽셀 ${(darker * 100).toFixed(2)}% · 섞임 밖 ${(worst * 100).toFixed(2)}% · 밝기 ${meanLum(A)}→[${lums.join(",")}]→${meanLum(B)}`);
    strips.push({ name, frames: [A, ...frames, B] });
  }
  // ② 실제 시간
  async function realtime(name, ms = 1200) {
    const A = await rest();
    await page.keyboard.press("ArrowRight");
    const frames = [], t0 = Date.now();
    while (Date.now() - t0 < ms) frames.push(await shot());
    const B = await rest();
    const worst = Math.max(0, ...frames.map((f) => outOfMix(f, A, B)));
    const darker = Math.max(0, ...frames.map((f) => darkerThanBoth(f, A, B)));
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
  slowUrl = "v3-slow";
  await realtime("첫 장면이 1.2초 늦은 배경 영상", 2200);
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
  await page.evaluate((sid) => fetch("/api/tools/set_service_transition", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ service_id: sid, transition: "fade" }) }), sid);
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
