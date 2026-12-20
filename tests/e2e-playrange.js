#!/usr/bin/env bun
// 재생 구간(play_start · play_end) — 영상 요소·사운드 트랙을 파일 중간부터 / 여기까지 튼다(2026-12-20 핫픽스). 합성 데이터만.
//   PLAYWRIGHT_CORE=<playwright-core 1.58.2의 index.mjs> bun run tests/e2e-playrange.js [--shots=<폴더>]
//   설치판 서버를 임시 데이터 폴더로 스스로 띄운다(포트 8801 — E2E_PORT로 바꿀 수 있다).
// 보는 것:
//   도구: update_track·add_track·list_tracks·update_elements·get_slides가 필드를 넘긴다 · null = 지움 · 예전 트랙엔 필드 없음
//   발표: 영상 구간 시작에서 시작 · 끝에서 멈춤(마지막 장면) · 반복이면 구간 안에서 돈다 · 구간 없는 영상은 0초부터(예전 그대로)
//         트랙: 구간 시작부터 · 끝 지점에서 멈춤 · 같은 구간 안 다음 장에서 다시 틀지 않음 · 구간을 나갔다 오면 다시 시작부터
//         발표 화면에 플레이바·새 요소 없음
//   편집기(데스크톱 1440 · 아이패드 820 · 휴대폰 390): 영상 요소 속성과 사운드 탭에 플레이바 · 손잡이 끌기 → 저장 · 버튼 44px(손가락 기기)
//   리뷰 손보기: 파일을 바꾸면 구간을 지운다(편집기·update_track) · 시작이 파일 길이보다 길면 구간을 버리고 예전처럼(seek 되풀이 없음)
//         미리보기는 고른 것을 풀거나·사운드 탭·요소 지우기·속성 탭으로 가면 멈춘다 · 키보드 ←/→ 뒤에도 손잡이에 포커스(요소가 안 움직인다)
//         끝 뒤에서 "현재 위치를 시작으로" = 끝을 지운다(0.2초 구간이 아님)
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => { const [k, v] = a.slice(2).split("="); return [k, v ?? "1"]; }));
const PORT = Number(process.env.E2E_PORT || 8801);
const BASE = `http://127.0.0.1:${PORT}`;
const pw = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-range-"));
const SHOTS = argv.shots || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ff = (args, out) => { const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args, out]); if (r.status !== 0) throw new Error("ffmpeg " + r.stderr); return out; };

const media = {
  v: ff(["-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v.mp4")),
  a: ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=10", "-c:a", "libmp3lame", "-b:a", "64k"], join(work, "a.mp3")),
  v2: ff(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, "v2.mp4")),
};

let server = null;
async function api(tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args) });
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

const VID = (url, extra) => ({ type: "video", x: 0.2, y: 0.15, w: 0.6, h: 0.6, url, fit: "contain", loop: false, muted: true, ...extra });
const TXT = (t) => ({ type: "text", x: 0.1, y: 0.8, w: 0.8, h: 0.15, text: t, size: 4, color: "#fff", align: "center" });

try {
  await startServer();
  const up = async (path, name) => (await api("upload_media", { filename: name, data_base64: readFileSync(path).toString("base64") })).url;
  const vurl = await up(media.v, "v.mp4"), aurl = await up(media.a, "a.mp3"), v2url = await up(media.v2, "v2.mp4");
  const svc = await api("create_service", { title: "재생 구간 시험(합성)", date: "2026-12-20", worship_part: "1부" });
  const sid = svc.service_id || svc.id;
  const ids = [];
  const add = async (els) => ids.push((await api("add_slide", { service_id: sid, elements: els, background: { type: "color", value: "#00b140" } })).slide_id);
  await add([VID(vurl, { play_start: 3, play_end: 5 }), TXT("구간 3–5초 · 반복 없음")]);   // 0
  await add([VID(vurl, { play_start: 3, play_end: 5, loop: true }), TXT("구간 3–5초 · 반복")]);   // 1
  await add([VID(vurl), TXT("구간 없음(예전)")]);   // 2
  await add([TXT("트랙 시작 장")]);   // 3
  await add([TXT("트랙 둘째 장")]);   // 4
  await add([TXT("트랙 밖")]);   // 5
  await add([VID(v2url, { play_start: 30, play_end: 40, loop: true }), TXT("시작이 파일(2초)보다 뒤")]);   // 6
  await api("set_service_transition", { service_id: sid, transition: "none" });

  // ---- 도구 ----
  const tr = await api("add_track", { service_id: sid, url: aurl, name: "합성 사인파", start_slide_id: ids[3], end_slide_id: ids[4], loop: false, play_start: 4, play_end: 6 });
  check("add_track이 play_start·play_end를 남긴다", tr.track.play_start === 4 && tr.track.play_end === 6);
  const old = await api("add_track", { service_id: sid, url: aurl, name: "예전 트랙", start_slide_id: ids[5], end_slide_id: ids[5] });
  check("구간을 안 주면 필드가 없다(예전 모양)", !("play_start" in old.track) && !("play_end" in old.track));
  await api("update_track", { service_id: sid, track_id: old.track_id, fields: { play_start: 2, play_end: 3 } });
  let lt = (await api("list_tracks", { service_id: sid })).tracks.find((t) => t.id === old.track_id);
  check("update_track · list_tracks", lt.play_start === 2 && lt.play_end === 3);
  await api("update_track", { service_id: sid, track_id: old.track_id, fields: { play_start: null, play_end: null } });
  lt = (await api("list_tracks", { service_id: sid })).tracks.find((t) => t.id === old.track_id);
  check("null이면 필드를 지운다", !("play_start" in lt) && !("play_end" in lt));
  await api("update_track", { service_id: sid, track_id: old.track_id, fields: { play_start: 2, play_end: 3 } });
  await api("update_track", { service_id: sid, track_id: old.track_id, fields: { url: aurl + "?new" } });
  lt = (await api("list_tracks", { service_id: sid })).tracks.find((t) => t.id === old.track_id);
  check("update_track: 파일(url)을 바꾸면 구간을 지운다", !("play_start" in lt) && !("play_end" in lt), JSON.stringify(lt));
  await api("update_track", { service_id: sid, track_id: old.track_id, fields: { url: aurl, play_start: 1 } });
  lt = (await api("list_tracks", { service_id: sid })).tracks.find((t) => t.id === old.track_id);
  check("update_track: 파일과 구간을 같이 주면 준 구간을 쓴다", lt.play_start === 1 && lt.url === aurl);
  await api("remove_track", { service_id: sid, track_id: old.track_id });
  const gs = await api("get_slides", { service_id: sid, slide_ids: [ids[0]] });
  check("get_slides가 영상 요소의 구간을 돌려준다", gs.slides[0].elements[0].play_start === 3 && gs.slides[0].elements[0].play_end === 5);

  const browser = await pw.chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });

  // ---- 발표 화면 ----
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const P = await ctx.newPage();
    await P.goto(`${BASE}/presenter/?start=${sid}`);
    await P.waitForSelector("#deck video.el-video", { timeout: 10000 });
    const vt = () => P.evaluate(() => { const v = [...document.querySelectorAll("#deck video.el-video")].pop(); return v ? { t: v.currentTime, paused: v.paused } : null; });
    await sleep(900);
    let s = await vt();
    check("영상: 구간 시작(3초)부터", s && s.t >= 2.9 && s.t < 4.5, JSON.stringify(s));
    await sleep(2600);
    s = await vt();
    check("영상: 끝(5초)에서 멈추고 그 장면을 둔다", s && s.paused && s.t >= 4.9 && s.t <= 5.25, JSON.stringify(s));
    const noBar = await P.evaluate(() => !document.querySelector(".playbar, .pb-track, .pb-time, button.pb-play"));
    check("발표 화면에 플레이바·시간 표시 없음", noBar);
    const go = (i) => api("present_goto", { page_index: i });
    await go(1); await sleep(800);
    await sleep(2800);
    s = await vt();
    check("영상(반복): 구간 안에서 돈다", s && !s.paused && s.t >= 2.9 && s.t <= 5.25, JSON.stringify(s));
    await go(2); await sleep(700);
    s = await vt();
    check("구간 없는 영상은 처음부터(예전 그대로)", s && s.t < 1.5, JSON.stringify(s));
    const at = () => P.evaluate(() => { const a = document.querySelector("audio[data-track-id]"); return a ? { t: a.currentTime, paused: a.paused } : null; });
    await go(3); await sleep(800);
    let a = await at();
    check("트랙: 구간 시작(4초)부터", a && !a.paused && a.t >= 3.9 && a.t < 5.5, JSON.stringify(a));
    await sleep(2200);
    a = await at();
    check("트랙: 끝 지점(6초)에서 멈춤", a && a.paused && a.t >= 5.9 && a.t <= 6.3, JSON.stringify(a));
    await go(4); await sleep(600);
    a = await at();
    check("트랙: 다 튼 뒤 같은 구간의 다음 장에서 다시 틀지 않는다", a && a.paused, JSON.stringify(a));
    await go(5); await sleep(700); await go(3); await sleep(800);
    a = await at();
    check("트랙: 구간을 나갔다 오면 다시 시작 지점부터", a && !a.paused && a.t >= 3.9 && a.t < 5.5, JSON.stringify(a));
    // 시작(30초)이 파일 길이(2초)보다 뒤 → 구간을 버리고 예전처럼(반복) — seek를 되풀이하지 않는다
    await go(6); await sleep(500);
    const loopy = await P.evaluate(async () => {
      const v = [...document.querySelectorAll("#deck video.el-video")].pop();
      if (!v) return null;
      let seeks = 0; v.addEventListener("seeking", () => seeks++);
      await new Promise((r) => setTimeout(r, 2500));
      return { seeks, paused: v.paused, loop: v.loop, t: v.currentTime, d: v.duration };
    });
    check("영상: 시작이 파일보다 길면 구간 무시 · seek 되풀이 없음", loopy && loopy.seeks <= 2 && !loopy.paused && loopy.loop, JSON.stringify(loopy));
    await go(0);
    await ctx.close();
  }

  // ---- 편집기 ----
  const devices = [
    { name: "desktop", vp: { width: 1440, height: 900 }, touch: false },
    { name: "ipad", vp: { width: 820, height: 1180 }, touch: true },
    { name: "phone", vp: { width: 390, height: 844 }, touch: true },
  ];
  for (const d of devices) {
    const ctx = await browser.newContext({ viewport: d.vp, hasTouch: d.touch, isMobile: d.name === "phone", deviceScaleFactor: 2 });
    const E = await ctx.newPage();
    let dialogs = 0;
    E.on("dialog", (dg) => { dialogs++; dg.dismiss().catch(() => {}); });
    await E.goto(`${BASE}/editor/`);
    await E.waitForSelector("#preview .layer-elements", { timeout: 15000 });
    await E.waitForFunction((id) => document.getElementById("service-select")?.value === id, sid, { timeout: 10000 }).catch(() => {});
    await sleep(800);
    // 첫 장(영상)에서 영상 요소 고르기 — 캔버스 가운데
    if (d.name === "phone") await E.click('#mobile-tabs button[data-pane="canvas"]');
    const box = await E.locator("#preview").boundingBox();
    const cx = box.x + box.width * 0.5, cy = box.y + box.height * 0.45;
    if (d.touch) await E.touchscreen.tap(cx, cy); else await E.mouse.click(cx, cy);
    await sleep(500);
    if (d.name === "phone") await E.click('#mobile-tabs button[data-pane="props"]');
    else if (d.name === "ipad") { if (!(await E.evaluate(() => document.body.classList.contains("props-open")))) await E.click("#props-toggle"); }
    await sleep(400);
    const bar = E.locator("#props-pane .playbar").first();
    const vis = await bar.isVisible().catch(() => false);
    check(`[${d.name}] 영상 요소 속성에 플레이바`, vis);
    if (!vis) { await ctx.close(); continue; }
    await bar.scrollIntoViewIfNeeded();
    await E.waitForFunction(() => !document.querySelector("#props-pane .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
    const info = await bar.locator(".pb-info").textContent();
    check(`[${d.name}] 저장된 구간이 보인다`, /0:03\.0 – 0:05\.0/.test(info), info);
    if (d.touch) {
      const sz = await bar.locator(".pb-acts button").first().boundingBox();
      const tk = await bar.locator(".pb-track").boundingBox();
      check(`[${d.name}] 손가락 기기: 단추·막대 44px`, sz.height >= 43.5 && tk.height >= 43.5, `${sz.height} / ${tk.height}`);
    }
    if (SHOTS) await E.screenshot({ path: join(SHOTS, `${d.name}-video.png`) });
    if (d.name === "desktop") {
      // 끝 손잡이를 8초 자리로 끈다 → 저장
      const tk = await bar.locator(".pb-track").boundingBox();
      const he = await bar.locator(".pb-he").boundingBox();
      await E.mouse.move(he.x + he.width / 2, he.y + he.height / 2);
      await E.mouse.down();
      await E.mouse.move(tk.x + tk.width * 0.8, tk.y + tk.height / 2, { steps: 6 });
      await E.mouse.up();
      await sleep(1200);
      const el0 = (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements[0];
      check("[desktop] 끝 손잡이 끌기 → 저장", Math.abs(el0.play_end - 8) < 0.3 && el0.play_start === 3, JSON.stringify([el0.play_start, el0.play_end]));
      // 재생 위치를 1초로 → "현재 위치를 시작으로"
      await E.mouse.click(tk.x + tk.width * 0.1, tk.y + tk.height / 2);
      await sleep(300);
      await bar.locator("button", { hasText: "현재 위치를 시작으로" }).click();
      await sleep(1200);
      const el1 = (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements[0];
      check("[desktop] 현재 위치를 시작으로 → 저장", Math.abs(el1.play_start - 1) < 0.3, String(el1.play_start));
      await E.locator("#props-pane .playbar button", { hasText: "구간 초기화" }).click();
      await sleep(1200);
      const el2 = (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements[0];
      check("[desktop] 구간 초기화 → 필드 없음", !("play_start" in el2) && !("play_end" in el2));
      await api("update_elements", { slide_ids: [ids[0]], key: "type:video:1", patch: { play_start: 3, play_end: 5 } });
      const el3 = (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements[0];
      check("update_elements로도 구간을 바꾼다", el3.play_start === 3 && el3.play_end === 5);
      const vel = async () => (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements[0];
      await E.waitForFunction(() => /0:03\.0 – 0:05\.0/.test(document.querySelector("#props-pane .pb-info")?.textContent || ""), null, { timeout: 5000 }).catch(() => {});
      // 키보드: 끝 손잡이에 ← → — 저장한 뒤에도 포커스가 손잡이에 남고 캔버스의 요소는 그대로
      await E.locator("#props-pane .pb-he").focus();
      for (let i = 0; i < 4; i++) { await E.keyboard.press("ArrowRight"); await sleep(60); }
      await sleep(1200);
      let kv = await vel();
      const focus1 = await E.evaluate(() => document.activeElement?.dataset?.fkey || document.activeElement?.tagName);
      check("[desktop] 키보드 → 4번 = 한 번에 저장(5→7초) · 포커스는 손잡이에", kv.play_end === 7 && focus1 === "pb-video:end", `${kv.play_end} · ${focus1}`);
      for (let i = 0; i < 2; i++) { await E.keyboard.press("ArrowRight"); await sleep(60); }
      await sleep(1200);
      kv = await vel();
      const focus2 = await E.evaluate(() => document.activeElement?.dataset?.fkey || document.activeElement?.tagName);
      check("[desktop] 저장 뒤 화살표도 손잡이로(요소 위치 그대로)", kv.play_end === 8 && kv.x === 0.2 && kv.y === 0.15 && focus2 === "pb-video:end", `${kv.play_end} · x ${kv.x} · ${focus2}`);
      // 끝(8초) 뒤 9초에서 "현재 위치를 시작으로" → 시작 9 · 끝은 지움(파일 끝까지)
      await E.mouse.click(tk.x + tk.width * 0.9, tk.y + tk.height / 2);
      await sleep(300);
      await bar.locator("button", { hasText: "현재 위치를 시작으로" }).click();
      await sleep(1200);
      kv = await vel();
      check("[desktop] 끝 뒤에서 현재 위치를 시작으로 → 끝을 지운다(0.2초 구간 아님)", Math.abs(kv.play_start - 9) < 0.3 && !("play_end" in kv), JSON.stringify([kv.play_start, kv.play_end]));
      await api("update_elements", { slide_ids: [ids[0]], key: "type:video:1", patch: { play_start: 3, play_end: 5 } });
      await sleep(1000);

      // 미리보기는 안 보이게 되면 멈춘다
      const pick = async () => { await E.mouse.click(cx, cy); await sleep(500); };
      const unpick = async () => { await E.mouse.click(box.x + box.width * 0.05, box.y + box.height * 0.06); await sleep(500); };   // 빈 캔버스 = 선택 풀기
      const playPv = async () => {
        await E.evaluate(() => { window.__pv = document.querySelector("#props-pane video.pb-video"); });
        await E.locator("#props-pane .pb-play").click();
        await sleep(500);
        return E.evaluate(() => !!window.__pv && !window.__pv.paused);
      };
      const pvPaused = () => E.evaluate(() => !!window.__pv && window.__pv.paused);
      check("[desktop] 영상 미리보기 ▶ 재생", await playPv());
      await unpick();
      const unpicked = await E.evaluate(() => document.getElementById("el-props").hidden);
      check("[desktop] 고른 요소를 풀면 영상 미리보기가 멈춘다", unpicked && await pvPaused());
      await pick();
      await playPv();
      await E.click("#ptab-sound"); await sleep(400);
      check("[desktop] 사운드 탭으로 가면 영상 미리보기가 멈춘다", await pvPaused());
      // 트랙 미리듣기 → 속성 탭으로 가면 멈춘다
      await E.evaluate(() => { window.__pa = null; });
      const sbar0 = E.locator("#sound-list .playbar").first();
      await E.waitForFunction(() => !document.querySelector("#sound-list .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
      await sbar0.locator(".pb-play").click(); await sleep(500);
      const aPlaying = await E.evaluate(() => { const b = document.querySelector("#sound-list .pb-play"); return b?.textContent === "⏸"; });
      await E.click("#ptab-props"); await sleep(400);
      const aStopped = await E.evaluate(() => !document.querySelector("#sound-list .pb-play") || document.querySelector("#sound-list .pb-play").textContent === "▶");
      check("[desktop] 트랙 미리듣기 → 속성 탭으로 가면 멈춘다", aPlaying && aStopped, `${aPlaying} ${aStopped}`);
      await pick();
      await playPv();
      const before = (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements;
      await E.keyboard.press("Delete"); await sleep(800);
      const gone = (await api("get_slides", { service_id: sid, slide_ids: [ids[0]] })).slides[0].elements.length === before.length - 1;
      check("[desktop] 영상 요소를 지우면 미리보기가 멈춘다", gone && await pvPaused(), String(gone));
      await api("set_slide_elements", { slide_id: ids[0], elements: before });
      await sleep(1000);
      // 다른 파일(URL)로 바꾸면 예전 구간을 지운다
      await pick();
      const urlIn = E.locator("#props-pane input[placeholder^='https://']");
      await urlIn.fill(v2url); await urlIn.press("Enter"); await urlIn.blur();
      await sleep(1200);
      kv = await vel();
      check("[desktop] 영상 URL을 바꾸면 재생 구간을 지운다", kv.url === v2url && !("play_start" in kv) && !("play_end" in kv), JSON.stringify(kv));
      await api("set_slide_elements", { slide_id: ids[0], elements: before });
      await sleep(1000);
      await E.click("#ptab-props").catch(() => {});
    }
    // 사운드 탭
    await E.click("#ptab-sound");
    await sleep(500);
    const sbar = E.locator("#sound-list .playbar").first();
    await E.waitForFunction(() => !document.querySelector("#sound-list .playbar")?.classList.contains("pb-loading"), null, { timeout: 8000 }).catch(() => {});
    const sinfo = await sbar.locator(".pb-info").textContent().catch(() => "");
    check(`[${d.name}] 사운드 탭 트랙에 플레이바 · 구간 4–6초`, /0:04\.0 – 0:06\.0/.test(sinfo), sinfo);
    if (SHOTS) { await sbar.scrollIntoViewIfNeeded(); await E.screenshot({ path: join(SHOTS, `${d.name}-sound.png`) }); }
    if (d.name === "phone") {
      // 손가락으로 시작 손잡이를 끈다(포인터 이벤트 = 터치)
      const tk = await sbar.locator(".pb-track").boundingBox();
      const hs = await sbar.locator(".pb-hs").boundingBox();
      const cdp = await ctx.newCDPSession(E);
      const pt = (x, y) => [{ x, y, id: 1 }];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pt(hs.x + hs.width / 2, hs.y + hs.height / 2) });
      for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pt(hs.x + hs.width / 2 + ((tk.x + tk.width * 0.2) - (hs.x + hs.width / 2)) * i / 6, hs.y + hs.height / 2) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(1500);
      const t = (await api("list_tracks", { service_id: sid })).tracks[0];
      check("[phone] 손가락으로 시작 손잡이 끌기 → 저장", Math.abs(t.play_start - 2) < 0.4 && t.play_end === 6, JSON.stringify([t.play_start, t.play_end]));
      await api("update_track", { service_id: sid, track_id: t.id, fields: { play_start: 4 } });
    }
    check(`[${d.name}] 기본 대화상자 없음`, dialogs === 0);
    await ctx.close();
  }
  await browser.close();
} catch (e) {
  check("시험 도중 오류", false, e.stack || e.message);
} finally {
  server?.kill();
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과`);
process.exit(bad.length ? 1 : 0);
