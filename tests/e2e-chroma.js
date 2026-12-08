#!/usr/bin/env bun
// 크로마키 출력 — 발표 화면에 지금 장(전환 중이면 두 장)에 없는 색·안내가 나오지 않는지(2026-12-08 오너 결정). 합성 데이터만.
//   PLAYWRIGHT_CORE=<playwright-core 1.58.2의 index.mjs> bun run tests/e2e-chroma.js [--only=chromium|webkit] [--device=…] [--base=http://…]
//   (--base가 없으면 설치판 서버를 임시 데이터 폴더로 스스로 띄운다 — 포트 8797. 클라우드 wrangler dev 주소를 줘도 된다)
//
// 보는 것(기기마다 — 4:3 1024×768 · 16:10 1280×800 · F11(창 = 모니터) 1280×720, 크로미움·WebKit):
//   ① 레터박스: 쉬는 화면에서 deck 밖 여백이 지금 장의 바탕색(단색) · 예배 바탕색(그림·영상 — 기본 테마 그라데이션의 가운데)
//   ② 넘길 때 여백도 장과 함께: 멈춘 프레임 11장(장의 opacity 전환 + #screen background-color 전환을 같이 멈춤) 전체 화면이 두 장의 섞임뿐
//   ③ 새로 고침 · 같은 세션 다시 열기(주소 이동) · ?start=같은 예배: 첫 그림부터 장이 그려질 때까지 모든 프레임에 검정이 없고 지난 장(또는 그 바탕색)뿐
//   ④ 다시 연결(WebSocket을 끊음 → 1초 뒤 다시 붙음): 화면이 그대로
//   ⑤ 같은 세션이 다른 예배로 바뀜: 두 장의 섞임뿐
//   ⑥ 겹침: 창이면 안내 줄이 보이고(움직이면), 전체 화면(F · 크로미움)·F11(창 = 모니터 크기)이면 안내 줄·안내문·소리 켜기 단추가 그려지지 않는다
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { decodePng, outOfMix, darkerThanBoth, darkShare, meanLum, ff } from "./_frames.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, v] = a.slice(2).split("="); return [k, v ?? "1"]; }));
const PORT = Number(process.env.E2E_PORT || 8797);
const BASE = argv.base || `http://127.0.0.1:${PORT}`;
const pw = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-chroma-"));
const EXTRA = process.env.E2E_HEADERS ? JSON.parse(process.env.E2E_HEADERS) : {};
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${(x * 100).toFixed(2)}%`;

const media = {
  imgA: ff(["-f", "lavfi", "-i", "color=c=0xd08030:s=1280x720:d=1", "-vf", "drawbox=x=120:y=90:w=420:h=260:color=0x204060:t=fill", "-frames:v", "1"], join(work, "a.png")),
  v1: ff(["-f", "lavfi", "-i", "color=c=0x7a3fa0:s=1280x720:r=30:d=4", "-vf", "drawbox=x=120:y=90:w=420:h=260:color=0xffd000:t=fill", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v1.mp4")),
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

const GREEN = [0, 177, 64], BLUE = [0, 71, 187];
const MID = [24, 30, 54];   // 기본 테마(dark-blue) 그라데이션 #1a1a2e → #16213e의 가운데 = 그림·영상 장의 여백
const T = (text) => [{ type: "text", x: 0.1, y: 0.62, w: 0.8, h: 0.25, text, size: 7, color: "#ffffff", align: "center", weight: 800 }];
async function build() {
  const up = async (path, name) => (await api("upload_media", { filename: name, data_base64: readFileSync(path).toString("base64") })).url;
  const u = { imgA: await up(media.imgA, "a.png"), v1: await up(media.v1, "v1.mp4") };
  const mk = async (title, plan) => {
    const svc = await api("create_service", { title, date: "2026-12-13", worship_part: "1부" });
    const sid = svc.service_id || svc.id;
    for (const [background, text] of plan) await api("add_slide", { service_id: sid, background, elements: T(text) });
    await api("set_service_transition", { service_id: sid, transition: "fade" });
    return sid;
  };
  const sid = await mk("크로마 시험(합성)", [
    [{ type: "color", value: "#00b140" }, "초록 하나"],
    [{ type: "color", value: "#0047bb" }, "파랑 둘"],
    [{ type: "image", url: u.imgA }, "그림 셋"],
    [{ type: "video", url: u.v1, loop: true, muted: true }, "영상 넷"],
    [{ type: "color", value: "#00b140" }, "초록 다섯"],
  ]);
  const sid2 = await mk("크로마 시험 2(합성)", [[{ type: "color", value: "#0047bb" }, "다른 예배"]]);
  return { sid, sid2 };
}

// 전환이 시작되면(새 스테이지가 deck에 붙는 순간) 장의 opacity 전환과 화면 바탕(#screen background-color) 전환을 같이 멈춘다.
const HOOK = () => {
  window.__fade = null;
  const mo = new MutationObserver(() => {
    const anims = document.getAnimations().filter((a) => (a.effect?.target?.closest?.("#deck .slide-layers") && a.transitionProperty === "opacity")
      || (a.effect?.target?.id === "screen" && a.transitionProperty === "background-color"));
    if (!anims.some((a) => a.transitionProperty === "opacity")) return;
    anims.forEach((a) => a.pause());
    // 새 장의 배경이 아직인 채 시작했는가(새 영상 층을 새 장 바로 아래로 꺼냈거나 · 그림이 아직이라 bg-pending) — 그러면 이전 배경을 지키는 길이다
    const top = document.getElementById("deck").lastElementChild, prev = top?.previousElementSibling;
    window.__pendingStart = !!top?.classList.contains("bg-pending")
      || (!!prev?.classList.contains("layer-bg") && [...prev.querySelectorAll("video")].some((v) => v.readyState < 2 || v.classList.contains("bg-fade")));
    window.__fade = anims; mo.disconnect();
  });
  mo.observe(document.getElementById("deck"), { childList: true });
};

// 여백(deck 밖)의 평균색과, 기대 색에서 채널 12 넘게 벗어난 픽셀 비율.
function barStats(f, deck, expect) {
  let n = 0, off = 0; const sum = [0, 0, 0];
  for (let y = 0; y < f.h; y += 2) for (let x = 0; x < f.w; x += 2) {
    if (x >= deck.x - 2 && x <= deck.x + deck.width + 2 && y >= deck.y - 2 && y <= deck.y + deck.height + 2) continue;
    const i = (y * f.w + x) * 3; n++;
    for (let k = 0; k < 3; k++) sum[k] += f.px[i + k];
    if ([0, 1, 2].some((k) => Math.abs(f.px[i + k] - expect[k]) > 12)) off++;
  }
  return { n, mean: sum.map((v) => Math.round(v / Math.max(1, n))), off: n ? off / n : 1 };
}

// 기기마다 새 발표 세션을 연다 → 끝나면 닫는다(세션은 8개까지 — 스테이징에 남기면 다음 시험이 새 세션을 못 연다).
let openedSession = null;
async function runDevice(browserType, label, viewport, screen, sid, sid2) {
  const chromium = browserType.name() === "chromium";
  const browser = await browserType.launch(chromium ? { executablePath: process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--autoplay-policy=no-user-gesture-required"] } : {});
  const ctx = await browser.newContext({ viewport, screen, extraHTTPHeaders: EXTRA });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // WebSocket을 시험이 끊을 수 있게 가운데에 선다(메시지는 그대로 오간다).
  // 다시 열 때 서버가 느린 경우(교회 와이파이 · 클라우드 왕복): 발표 상태·예배 읽기를 700ms 늦춘다 → 그동안 무엇이 보이는지 잡힌다.
  let slowApi = false;
  await page.route(/\/api\/tools\/(get_presentation_state|get_service|present_start)\b/, async (route) => { if (slowApi) await sleep(700); route.continue(); });
  // E2E_SLOWV=<ms>: 배경 영상 요청을 늦춘다(스테이징처럼 영상이 늦게 오는 경우를 로컬에서 — 이전 배경을 지키는 길을 탄다)
  if (process.env.E2E_SLOWV) await page.route(/\.mp4/, async (route) => { await sleep(Number(process.env.E2E_SLOWV)); route.continue(); });
  const wsAuthGap = !chromium && Object.keys(EXTRA).length > 0;
  const sockets = [];
  await page.routeWebSocket(/\/ws/, (ws) => { ws.connectToServer(); sockets.push(ws); });
  const session = `chroma${Math.random().toString(36).slice(2, 8)}`;
  openedSession = session;
  const f11 = viewport.width === screen.width && viewport.height === screen.height;
  await page.goto(`${BASE}/presenter/?s=${session}&start=${sid}`);
  await page.waitForFunction(() => document.querySelector("#deck .slide-layers .el"), null, { timeout: 15000 });
  await sleep(600);
  const deckBox = await page.locator("#deck").boundingBox();
  const shot = async () => {
    for (let k = 0; ; k++) {
      try { return decodePng(await page.screenshot({ animations: "allow", timeout: 8000 })); }
      catch (e) { if (k >= 2) throw e; await sleep(100); }
    }
  };
  const hidingHint = async () => page.addStyleTag({ content: "#hint { display: none !important; }" }).catch(() => {});
  const text = () => page.evaluate(() => document.querySelector("#deck > .slide-layers:last-child")?.textContent || "");
  async function rest() {
    await page.waitForFunction(() => document.querySelectorAll("#deck > .slide-layers").length === 1, null, { timeout: 8000 }).catch(() => {});
    await sleep(500); return shot();
  }

  // ⑥-a 겹침(창): 안내 줄이 보인다 / F11: 처음부터 그리지 않는다
  {
    await page.mouse.move(viewport.width / 2, viewport.height / 2); await page.mouse.move(viewport.width / 2 + 20, viewport.height / 2);
    await sleep(450);
    const st = await page.evaluate(() => ({ full: document.documentElement.classList.contains("out-full"), hint: getComputedStyle(document.getElementById("hint")).display,
      op: getComputedStyle(document.getElementById("hint")).opacity }));
    if (f11) check(`${label} · F11(창 = 모니터 크기) — 출력 화면으로 알아보고 안내 줄을 그리지 않는다(마우스를 움직여도)`, st.full && st.hint === "none", JSON.stringify(st));
    else check(`${label} · 창으로 띄운 발표 화면 — 마우스를 움직이면 안내 줄이 보인다`, !st.full && st.hint !== "none" && Number(st.op) > 0.5, JSON.stringify(st));
  }
  await hidingHint();

  // ① 레터박스(쉬는 화면) — 0 초록 · 1 파랑 · 2 그림 · 3 영상 · 4 초록
  const expect = [GREEN, BLUE, MID, MID, GREEN];
  const names = ["초록 단색", "파랑 단색", "그림 배경(→ 예배 바탕색)", "배경 영상(→ 예배 바탕색)", "초록 단색"];
  const hasBars = deckBox.width < viewport.width - 4 || deckBox.height < viewport.height - 4;
  const restShots = [];
  for (let i = 0; i < 5; i++) {
    const A = await rest();
    restShots.push(A);
    if (hasBars) {
      const b = barStats(A, deckBox, expect[i]);
      check(`${label} · 여백 = ${names[i]}`, b.off < 0.002 && darkShare(A) < 0.002, `여백 평균 rgb(${b.mean}) · 어긋남 ${pct(b.off)} · 검은 픽셀 ${pct(darkShare(A))}`);
    }
    if (i < 4) {
      // ② 넘기기 — 멈춘 프레임 11장(전체 화면)
      await page.evaluate(HOOK);
      await page.keyboard.press("ArrowRight");
      const got = await page.waitForFunction(() => window.__fade, null, { timeout: 6000 }).then(() => true, () => false);
      const frames = [];
      let bgPaused = false;
      if (got) {
        bgPaused = await page.evaluate(() => window.__fade.some((a) => a.transitionProperty === "background-color"));
        const dur = await page.evaluate(() => Math.max(...window.__fade.map((a) => a.effect.getTiming().duration)));
        for (let k = 0; k <= 10; k++) {
          await page.evaluate((t) => window.__fade.forEach((a) => { a.currentTime = t; }), dur * k / 10);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          frames.push(await shot());
        }
        await page.evaluate(() => window.__fade.forEach((a) => a.play()));
      }
      const pendingStart = got && await page.evaluate(() => window.__pendingStart);
      const B = await rest();
      // 새 배경(영상)이 전환 동안 아직 오지 않았으면 전환의 끝 = "이전 배경 + 새 글씨"(이전 배경을 지킨다) — 그 끝 프레임(E)도 끝점으로 본다.
      // 그러면 E 자체에 검정이 없어야 한다(아래 darkShare). 영상이 제때 오면 E = B라 예전과 같다.
      const E = frames[frames.length - 1] || B;
      const held = pendingStart || outOfMix(E, B, B) > 0.01;   // 전환이 끝났는데 아직 새 배경이 아니다 = 이전 배경을 지키는 중
      // 그때는 옛 글씨(아래 장 안)와 새 글씨(위 장)가 따로 사라지고 떠올라, 두 글씨가 겹친 픽셀이 잠깐 배경 쪽으로 묽어진다(검정 아님) →
      // 글씨 띠(T(): 장 높이의 0.62~0.87)만 섞임 판정에서 빼고, 검정은 화면 전체에서 따로 본다(heldDark).
      const textBand = held ? (f, i) => { const y = Math.floor(i / 3 / f.w), x = (i / 3) % f.w;
        return x >= deckBox.x && x <= deckBox.x + deckBox.width && y >= deckBox.y + deckBox.height * 0.6 && y <= deckBox.y + deckBox.height * 0.89; } : null;
      const worst = Math.max(0, ...frames.map((f) => Math.min(outOfMix(f, A, B, 14, textBand), outOfMix(f, A, E, 14, textBand))));
      const darker = Math.max(0, ...frames.map((f) => Math.min(darkerThanBoth(f, A, B, 14, textBand), darkerThanBoth(f, A, E, 14, textBand))));
      const heldDark = Math.max(0, ...frames.map((f) => darkShare(f) - darkShare(A)));
      const endDark = Math.max(heldDark, darkShare(E) - darkShare(A));
      const barsChange = hasBars && expect[i].some((v, k) => v !== expect[i + 1][k]);
      check(`${label} · ${names[i]} → ${names[i + 1]} · 멈춘 프레임 11장(전체 화면 · 여백 포함)이 두 장의 섞임뿐${barsChange ? " · 여백도 함께 바뀜" : ""}`,
        got && darker < 0.001 && worst < 0.003 && endDark < 0.002 && (!barsChange || bgPaused),
        `${got ? "" : "전환을 못 잡음 · "}두 장보다 어두운 ${pct(darker)} · 섞임 밖 ${pct(worst)} · 검은 픽셀 늘어남 ${pct(endDark)}${held ? " · 새 배경이 늦어 이전 배경을 지킴(글씨 띠는 겹침 묽어짐 허용)" : ""} · 여백 전환 ${bgPaused} · 밝기 ${meanLum(A)}→[${frames.map(meanLum).join(",")}]→${meanLum(B)}`);
    }
  }
  // 지금 4번(초록 다섯). 하나 앞(영상)으로 갔다가 다시 초록으로 — 실제 시간에도 여백이 검정으로 튀지 않는지
  {
    const frames = []; let busy = true;
    const grab = (async () => { while (busy) frames.push(await shot()); })();
    await page.keyboard.press("ArrowLeft"); await sleep(900); await page.keyboard.press("ArrowRight"); await sleep(900);
    busy = false; await grab;
    const dark = Math.max(...frames.map((f) => darkShare(f)));
    check(`${label} · 실제 시간 초록 ↔ 영상 왕복 ${frames.length}프레임 — 검은 픽셀 없음`, dark < 0.002, `최대 ${pct(dark)}`);
  }

  // ③ 새로 고침 · 같은 세션 다시 열기 · ?start=같은 예배 — 첫 그림부터 지난 장(글씨 빼고 바탕) 또는 그 장 그대로
  async function reopen(name, how, slideIdx) {
    const A = await rest();
    const bgOnly = expect[slideIdx];
    const frames = []; let busy = true;
    const grab = (async () => { while (busy) { try { frames.push(decodePng(await page.screenshot({ animations: "allow", timeout: 3000 }))); } catch { await sleep(20); } } })();
    slowApi = true;
    const kNav = frames.length;   // 주소가 바뀐(commit) 순간까지 찍은 장 수
    await how();
    const kCommit = frames.length;
    await page.waitForFunction(() => document.querySelector("#deck .slide-layers .el"), null, { timeout: 15000 });
    await sleep(700);
    busy = false; await grab;
    slowApi = false;
    await hidingHint();
    const B = await rest();
    // 허용: 그 장 그대로(A·B 섞임) 또는 그 장의 바탕색(글씨가 아직 없는 순간 — 단색 장)
    // Playwright WebKit은 주소가 바뀌는 순간(첫 그림 전) 화면을 찍으면 아직 그리지 않은 면을 **완전한 검정(0,0,0)**으로 준다 — 페이지 색과 무관
    // (<html>에 색을 직접 칠해도, CSS 기본값을 다른 색으로 바꿔도 그 한 장은 0이었다 · 실제 사파리는 첫 그림까지 이전 화면을 둔다).
    // 그래서 WebKit에서만 주소가 바뀐 직후의 "(거의) 완전한 0" 한 장은 세지 않는다(예전 코드의 검정은 ~1초 동안 여러 장이라 그대로 걸린다).
    const allZero = (f) => { let n = 0, lit = 0; for (let i = 0; i < f.px.length; i += 3 * 97) { n++; if (f.px[i] + f.px[i + 1] + f.px[i + 2] > 6) lit++; } return lit / n < 0.005; };
    let skipped = 0;
    if (!chromium) {
      // 그 빈 캡처는 주소가 바뀌는 순간(how()가 commit으로 끝나는 즈음)에 찍힌다 — 실제 네트워크(스테이징)에선 commit이 늦어 몇 장 뒤다.
      const k = frames.findIndex(allZero);
      if (k >= Math.max(0, kNav - 1) && k <= kCommit + 2 && !allZero(frames[k + 1] || frames[k]) && !allZero(frames[k - 1] || frames[k + 1])) { frames.splice(k, 1); skipped = 1; }
    }
    let worst = 0, black = 0;
    for (const f of frames) {
      black = Math.max(black, darkShare(f) - darkShare(A));
      let bad = 0, n = 0;
      for (let y = 1; y < f.h - 1; y += 3) for (let x = 1; x < f.w - 1; x += 3) {
        // 창으로 띄운 화면은 새로 연 뒤 안내 줄(#hint — 운영자용, 아래 가운데)이 처음 몇 초 보인다 → 그 띠는 뺀다(출력 화면이면 안 그린다 — ⑥).
        if (!f11 && y > f.h - 56 && Math.abs(x - f.w / 2) < 360) continue;
        const i = (y * f.w + x) * 3; n++;
        const inAB = [0, 1, 2].every((k) => f.px[i + k] >= Math.min(A.px[i + k], B.px[i + k]) - 14 && f.px[i + k] <= Math.max(A.px[i + k], B.px[i + k]) + 14);
        const isBg = [0, 1, 2].every((k) => Math.abs(f.px[i + k] - bgOnly[k]) <= 14);
        if (!inAB && !isBg) bad++;
      }
      worst = Math.max(worst, bad / n);
    }
    check(`${label} · ${name} — ${frames.length}프레임 모두 그 장 또는 그 장의 바탕색(검정 없음)`, frames.length > 1 && black < 0.002 && worst < 0.003,
      `검은 픽셀 늘어남 ${pct(black)} · 다른 색 ${pct(worst)}${skipped ? " · WebKit 첫 그림 전 빈 캡처 1장 뺌" : ""} · 밝기 [${frames.map(meanLum).join(",")}]`);
  }
  await reopen("새로 고침(초록 장)", () => page.reload({ waitUntil: "commit" }), 4);
  await reopen("같은 세션 주소로 다시 열기(초록 장)", () => page.goto(`${BASE}/presenter/?s=${session}`, { waitUntil: "commit" }), 4);
  // 파랑 장에서 ?start=같은 예배(▶ 발표를 다시 누름 — 같은 예배면 위치를 지킨다)
  // 발표 창 키로(번호 + Enter = 그 장 · 발표 창 → 서버는 HTTP) — 스테이징 WebKit은 Access 머리가 소켓에 안 실려 서버 알림을 못 받는다
  await page.keyboard.press("2"); await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#deck > .slide-layers:last-child")?.textContent.includes("파랑"), null, { timeout: 8000 });
  await reopen("▶ 발표 다시(?start=같은 예배, 파랑 장)", () => page.goto(`${BASE}/presenter/?s=${session}&start=${sid}`, { waitUntil: "commit" }), 1);

  // ④ 다시 연결 — 화면이 그대로
  {
    const A = await rest();
    const before = sockets.length;
    const frames = []; let busy = true;
    const grab = (async () => { while (busy) frames.push(await shot()); })();
    for (const ws of sockets) await ws.close().catch(() => {});
    await page.waitForFunction((n) => true, before).catch(() => {});
    const t0 = Date.now();
    while (sockets.length <= before && Date.now() - t0 < 6000) await sleep(100);
    await sleep(600);
    busy = false; await grab;
    const worst = Math.max(0, ...frames.map((f) => outOfMix(f, A, A)));
    check(`${label} · WebSocket 끊김 → 다시 연결 — ${frames.length}프레임 내내 화면 그대로`, sockets.length > before && worst < 0.003,
      `다시 붙음 ${sockets.length > before} · 달라진 픽셀 ${pct(worst)}`);
    // 다시 붙은 뒤에도 따라간다(서버 알림 = 소켓). Access 뒤(스테이징)의 WebKit은 시험의 서비스 토큰 머리가 소켓에 실리지 않아
    // 서버 알림을 못 받는다(시험 도구 한계 — 크로미움은 실린다 · 사람 로그인은 쿠키라 상관없다) → 그 경우는 건너뛴다고 적는다.
  }
  if (wsAuthGap) console.log(`⏭ ${label} · 다시 연결 뒤 서버 넘기기 따라가기 · 같은 세션이 다른 예배로 바뀜 — 건너뜀(Access 뒤 WebKit: 서비스 토큰 머리가 소켓에 안 실림)`);
  else {
    await api("present_goto", { session, service_id: sid, page_index: 0 });
    const follows = await page.waitForFunction(() => document.querySelector("#deck > .slide-layers:last-child")?.textContent.includes("초록 하나"), null, { timeout: 8000 }).then(() => true, () => false);
    check(`${label} · 다시 연결 뒤에도 서버 넘기기를 따라간다`, follows);
  }

  // ⑤ 같은 세션이 다른 예배로(다른 편집기에서 ▶ 발표) — 두 장의 섞임뿐
  if (!wsAuthGap) {
    const A = await rest();
    const frames = []; let busy = true;
    const grab = (async () => { while (busy) frames.push(await shot()); })();
    await api("present_start", { session, service_id: sid2 });
    await page.waitForFunction(() => document.querySelector("#deck > .slide-layers:last-child")?.textContent.includes("다른 예배"), null, { timeout: 8000 }).catch(() => {});
    await sleep(500);
    busy = false; await grab;
    const B = await rest();
    const worst = Math.max(0, ...frames.map((f) => outOfMix(f, A, B)));
    const darker = Math.max(0, ...frames.map((f) => darkerThanBoth(f, A, B)));
    check(`${label} · 같은 세션이 다른 예배로 바뀜 — ${frames.length}프레임이 두 장의 섞임뿐`, (await text()).includes("다른 예배") && darker < 0.001 && worst < 0.003,
      `두 장보다 어두운 ${pct(darker)} · 섞임 밖 ${pct(worst)}`);
  }

  // ⑥-b 전체 화면(F) — 크로미움만(헤드리스 WebKit은 요소 전체 화면이 안 된다)
  if (chromium && !f11) {
    await page.evaluate(() => document.querySelectorAll("style").forEach((s) => s.textContent.includes("#hint") && s.remove()));
    // Playwright가 띄운 크롬은 요소 전체 화면 요청을 늘 거절한다("not granted" — 포커스 흉내·영구 프로필로도). 그래서 여기서는
    // 브라우저가 전체 화면이 되었을 때와 같은 상태(fullscreenElement + fullscreenchange)를 만들어 화면 쪽 규칙을 본다.
    // 진짜 전체 화면(F 키)은 cloud/test/e2e-dialogs.js(CDP로 직접 띄운 크롬)에서 같은 확인을 한다.
    await page.evaluate(() => {
      Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => document.documentElement });
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    await page.mouse.move(100, 100); await page.mouse.move(140, 120); await sleep(300);
    const st = await page.evaluate(() => {
      const b = document.createElement("button"); b.className = "sound-unlock"; b.textContent = "🔊"; document.body.appendChild(b);
      const n = document.getElementById("notice"); n.hidden = false; n.textContent = "시험";
      const r = { fs: !!document.fullscreenElement, full: document.documentElement.classList.contains("out-full"),
        hint: getComputedStyle(document.getElementById("hint")).display, sound: getComputedStyle(b).display, notice: getComputedStyle(n).display };
      b.remove(); n.hidden = true; n.textContent = "";
      return r;
    });
    check(`${label} · 전체 화면(흉내) — 안내 줄 · 안내문 · 소리 켜기 단추를 그리지 않는다(마우스를 움직여도)`,
      st.fs && st.full && st.hint === "none" && st.sound === "none" && st.notice === "none", JSON.stringify(st));
    await page.evaluate(() => { delete document.fullscreenElement; document.dispatchEvent(new Event("fullscreenchange")); });
    await page.waitForFunction(() => !document.fullscreenElement && !document.documentElement.classList.contains("out-full"), null, { timeout: 3000 }).then(
      () => check(`${label} · 전체 화면을 나오면 창 표시로 돌아온다`, true), () => check(`${label} · 전체 화면을 나오면 창 표시로 돌아온다`, false));
  }
  check(`${label} · 페이지 오류 없음`, !errors.length, errors.join(" | "));
  await ctx.close();
  await browser.close();
}

try {
  if (!argv.base) await startServer();
  const { sid, sid2 } = argv.sid ? { sid: argv.sid, sid2: argv.sid2 } : await build();
  const big = { width: 1920, height: 1200 };
  const devices = [
    ["chromium", "크로미움 4:3 1024×768", { width: 1024, height: 768 }, big],
    ["chromium", "크로미움 16:10 1280×800", { width: 1280, height: 800 }, big],
    ["chromium", "크로미움 F11 1280×720", { width: 1280, height: 720 }, { width: 1280, height: 720 }],
    ["webkit", "WebKit 4:3 1024×768", { width: 1024, height: 768 }, big],
    ["webkit", "WebKit 16:10 1280×800", { width: 1280, height: 800 }, big],
    ["webkit", "WebKit F11 1440×900", { width: 1440, height: 900 }, { width: 1440, height: 900 }],
  ].filter((d) => (!argv.only || d[0] === argv.only) && (!argv.device || d[1] === argv.device || d[1].includes(argv.device)));
  for (const [bt, label, vp, scr] of devices) {
    if (devices.length > 1) {
      // 기기마다 따로 띄운 프로세스에서(WebKit을 한 프로세스에서 두 번 띄우면 두 번째 스크린샷이 멈추곤 했다 — 시험 도구 문제)
      const child = Bun.spawn(["bun", "run", fileURLToPath(import.meta.url), `--base=${BASE}`, `--sid=${sid}`, `--sid2=${sid2}`, `--device=${label}`],
        { stdout: "pipe", stderr: "inherit", env: process.env });
      const out = await new Response(child.stdout).text();
      await child.exited;
      for (const line of out.split("\n")) { if (/^(✅|❌) /.test(line)) { console.log(line); results.push({ ok: line.startsWith("✅") }); } else if (line.startsWith("⏭")) console.log(line); }
      if (child.exitCode && !out.includes("❌")) check(`${label} · 실행`, false, `종료 코드 ${child.exitCode}`);
      continue;
    }
    await runDevice(pw[bt], label, vp, scr, sid, sid2);
  }
} catch (e) {
  console.error(e); check("실행", false, String(e?.message || e));
} finally {
  if (openedSession) await api("present_session_end", { session: openedSession }).catch(() => {});
  server?.kill();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 통과`);
process.exit(failed ? 1 : 0);
