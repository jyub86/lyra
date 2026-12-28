#!/usr/bin/env bun
// 올린 영상·음원 자동 정리(오너 결정 2026-12-28 — 마지막으로 쓴 뒤 4주) — 로컬 wrangler dev + 헤드리스 크롬. 합성 데이터만(ffmpeg).
//   bun run cloud/test/e2e-cleanup.js [크롬 경로] [--shots=<폴더>]
//   (wrangler dev를 스스로 띄운다 — 포트 8803 · CDP 9353 · 임시 저장 폴더 · LYRA_MEDIA_CLEANUP=delete · 시험 시계 +40일)
//
// 보는 것:
//   · 꺼진 기록(report) = 아무것도 안 지운다 · 발표 화면이 붙어 있으면 건너뛴다
//   · 지우는 것 = 지난 예배에서만 쓴 영상·음원 · 지우지 않는 것 = 다가오는 예배 · 저장한 배경 · 디자인 템플릿 · Base 예배 · 이미지
//   · 지운 파일 = /uploads 404 · list_media urls → status deleted · 목록에서 빠짐
//   · 편집기(데스크톱 · 휴대폰 390): 장 속성 “4주 동안 쓰지 않아 지워졌습니다” · 사운드 탭 트랙 보관 줄 · 올린 파일 창 안내
//   · 발표 화면: 지운 배경 영상 장으로 넘겨도 검정·안내·글자 겹침 없이 이전 배경 그대로(크로마키)
//   · 기본 대화상자 없음 · 페이지 오류 없음
// 배포판에는 절대 돌리지 않는다(localhost만).
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { wireDialogs } from "./_dialog-hook.js";
import { decodePng } from "../../tests/_frames.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8803);
const CDP = Number(process.env.E2E_CDP_PORT || 9353);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv.slice(2).find((a) => !a.startsWith("--")) || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org";
const TOKEN = "dev-migrate-token";
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-cleanup-"));
const SHOTS = process.argv.find((a) => a.startsWith("--shots="))?.slice(8) || join(work, "shots");
mkdirSync(SHOTS, { recursive: true });
const persist = join(work, "wrangler-state");
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now() + ms; while (Date.now() < t) { if (await fn().catch(() => false)) return true; await sleep(100); } return false; };
const as = (who) => ({ "x-lyra-dev-user": who });
const DELETED = readFileSync(join(REPO, "core/lib/media-retention.js"), "utf8").match(/DELETED_TEXT = "([^"]+)"/)[1];

async function call(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function api(tool, args = {}, who = ED) {
  const r = await call(who, tool, args);
  if (r.status !== 200) throw new Error(`${tool} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const cleanup = async (body = {}) => (await fetch(`${BASE}/_migrate/media-cleanup`, { method: "POST", headers: { "content-type": "application/json", "x-lyra-migrate-token": TOKEN }, body: JSON.stringify(body) })).json();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function upload(path) {
  const bytes = new Uint8Array(readFileSync(path));
  const filename = path.split("/").pop();
  const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  const c = await api("create_upload", { filename, bytes: bytes.length, sha256: sha });
  if (c.already) return c.url;
  const r = await fetch(new URL(c.urls[0], BASE), { method: "PUT", headers: { "content-type": c.content_type }, body: bytes });
  if (!r.ok) throw new Error("PUT " + r.status);
  return (await api("finish_upload", { upload_id: c.upload_id })).url;
}

// 합성 파일 — 주파수·색을 달리해 내용(sha256)이 모두 다르게
const ff = (args, out) => { const r = Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", ...args, out]); if (r.exitCode) throw new Error("ffmpeg " + r.stderr); return out; };
const aud = (hz, name) => ff(["-f", "lavfi", "-i", `sine=frequency=${hz}:duration=2`, "-c:a", "aac", "-b:a", "48k"], join(work, name));
const vid = (color, name) => ff(["-f", "lavfi", "-i", `color=c=${color}:s=320x180:r=15:d=2`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart"], join(work, name));
const F = {
  oldVid: vid("0x2040c0", "합성 지난 배경.mp4"),
  oldAud: aud(330, "합성 지난 전주.m4a"),
  upVid: vid("0x20a040", "합성 다음 주 영상.mp4"),
  bgVid: vid("0xa02060", "합성 저장 배경.mp4"),
  tplVid: vid("0x606020", "합성 템플릿 배경.mp4"),
  baseAud: aud(550, "합성 Base 전주.m4a"),
  img: ff(["-f", "lavfi", "-i", "testsrc=size=320x180:duration=1", "-frames:v", "1"], join(work, "합성 그림.png")),
};

let wr = null, chrome = null, browser = null;
async function start() {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", `LYRA_MIGRATE_TOKEN:${TOKEN}`,
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", "LYRA_READONLY:0",
    "--var", "LYRA_MEDIA_CLEANUP:delete", "--var", "LYRA_MEDIA_CLEANUP_CLOCK_DAYS:40"];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": TOKEN } })).ok) return; } catch {}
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
async function openPage(d, url, who = ED, { manual = false } = {}) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: d.w, height: d.h, deviceScaleFactor: 1, mobile: !!d.touch });
  if (d.touch) {
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await c.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
  }
  await c.send("Runtime.enable"); await c.send("Page.enable"); await c.send("Network.enable");
  await c.send("Network.setExtraHTTPHeaders", { headers: as(who) });
  const errors = [], dialogs = [], dlg = { accept: true, manual };
  c.on((m) => { if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text); });
  await wireDialogs(c, dialogs, dlg, { text: true });
  await c.send("Page.navigate", { url });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const png = async () => decodePng(Buffer.from((await c.send("Page.captureScreenshot", { format: "png" })).result.data, "base64"));
  const shot = async (name) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); const f = join(SHOTS, name); await Bun.write(f, Buffer.from(r.result.data, "base64")); console.log(`   📷 ${f}`); };
  return { c, ev, png, shot, errors, dialogs, close: () => browser.send("Target.closeTarget", { targetId }) };
}
const kstDay = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
const plusDays = (n) => kstDay(Date.now() + n * 86400_000);

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: TOKEN, LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  if (mem.exitCode) throw new Error("멤버 등록 실패 " + mem.stderr.toString().slice(-200));
  const U = {};
  for (const [k, p] of Object.entries(F)) U[k] = await upload(p);

  // 지난 예배(3일 전): 1장 = 빨간 단색 · 2장 = 지난 배경 영상(곧 지운다) · 트랙 = 지난 전주 · 그림
  const RED = "#c8281e";
  const past = (await api("create_service", { title: "합성 지난 예배", date: plusDays(-3), worship_part: "1부" })).service_id;
  const txt = (t) => ({ type: "text", text: t, x: 0.1, y: 0.72, w: 0.8, h: 0.16, size: 5, align: "center", color: "#ffffff" });
  const s1 = (await api("add_slide", { service_id: past, background: { type: "color", value: RED }, elements: [txt("합성 첫 장")] })).slide_id;
  const s2 = (await api("add_slide", { service_id: past, background: { type: "video", url: U.oldVid, loop: true, muted: true, overlay_dim: 0 }, elements: [txt("합성 둘째 장")] })).slide_id;
  await api("add_slide", { service_id: past, elements: [{ type: "image", url: U.img, x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] });
  // 4장 = 빨간 단색 위 영상 요소(지울 영상) — 지운 뒤 발표 출력에 검정 상자가 남지 않아야 한다
  const s4 = (await api("add_slide", { service_id: past, background: { type: "color", value: RED }, elements: [{ type: "video", url: U.oldVid, x: 0.25, y: 0.2, w: 0.5, h: 0.5, muted: true }, txt("합성 넷째 장")] })).slide_id;
  await api("add_track", { service_id: past, url: U.oldAud, name: "합성 지난 전주" });
  // 다가오는 예배(시험 시계 기준 5일 뒤) · Base 예배 · 저장한 배경 · 디자인 템플릿
  const up = (await api("create_service", { title: "합성 다음 예배", date: plusDays(45), worship_part: "1부" })).service_id;
  await api("add_slide", { service_id: up, elements: [{ type: "video", url: U.upVid, x: 0.1, y: 0.1, w: 0.5, h: 0.5 }] });
  const base = (await api("create_service", { title: "합성 예배 Base", date: plusDays(-30), worship_part: "1부" })).service_id;
  await api("add_track", { service_id: base, url: U.baseAud, name: "합성 Base 전주" });
  await api("save_background", { name: "합성 물결", background: { type: "video", url: U.bgVid } });
  await api("save_template", { name: "합성 가사 디자인", slide: { background: { type: "video", url: U.tplVid }, elements: [] } });

  const status = async () => Object.fromEntries((await api("list_media", { urls: Object.values(U) })).items.map((it) => [Object.keys(U).find((k) => U[k] === it.url), it]));
  const files = Object.keys(U);

  // ① 기록만(report) — 아무것도 안 지운다(지우기 켜짐 환경이라 처음 켠 날은 목록을 처음 열 때 남는다)
  await status();
  const rep = await cleanup({ report: true });
  let st = await status();
  check("기록만: 차례 2개(지난 배경 영상 · 지난 전주)인데 아무것도 안 지운다", rep.mode === "report" && rep.outcome === "reported" && rep.due === 2 && files.every((k) => st[k]?.status === "active"), JSON.stringify({ outcome: rep.outcome, due: rep.due }));
  const report = await api("media_cleanup_report", {}, AD);
  check("보고 도구: 모드 delete · 차례 2 · 크기 합 · 다음 실행 새벽 3시", report.mode === "delete" && report.due.length === 2 && report.due_bytes > 0 && /T18:00:00/.test(report.next_run || ""), JSON.stringify({ due: report.due.length, next: report.next_run }));
  const botRep = await call("reviewer@example.org", "media_cleanup_report");
  check("보고 도구: 검토자 403", botRep.status === 403, String(botRep.status));
  const edRep = await call(ED, "media_cleanup_report");
  check("보고 도구: 편집자도 403(관리자만)", edRep.status === 403, String(edRep.status));

  // ② 화면 — 지우기 전: 올린 파일 창 안내 · 속성에 지움 표시 없음
  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  // ③ 발표 화면이 붙어 있으면 건너뛴다 — 그 발표 화면은 뒤의 크로마키 확인에 그대로 쓴다
  const D = { w: 1280, h: 720 };
  const P = await openPage(D, `${BASE}/presenter/?start=${past}`);
  await waitFor(() => P.ev(`!!document.querySelector('.slide-layers') && !location.search.includes('start=')`), 15000);
  await sleep(1200);
  const live = await cleanup();
  st = await status();
  check("발표 화면이 열려 있으면 건너뛴다(아무것도 안 지움)", live.outcome === "skipped-live" && files.every((k) => st[k]?.status === "active"), live.outcome);

  // 1장에 둔 채로 발표 화면을 잠깐 닫고 지운다(발표 중엔 안 지우므로) → 다시 열어 2장으로
  await P.close();
  await sleep(1500);
  const del = await cleanup();
  st = await status();
  check("지우기: 2개 지움(지난 배경 영상 · 지난 전주)", del.outcome === "done" && del.deleted === 2 && st.oldVid.status === "deleted" && st.oldAud.status === "deleted", JSON.stringify({ outcome: del.outcome, deleted: del.deleted }));
  check("지우지 않음: 다가오는 예배 · 저장한 배경 · 디자인 템플릿 · Base 예배 · 이미지", ["upVid", "bgVid", "tplVid", "baseAud", "img"].every((k) => st[k].status === "active"),
    ["upVid", "bgVid", "tplVid", "baseAud", "img"].map((k) => `${k}:${st[k].status}`).join(" "));
  const keeps = Object.fromEntries(["bgVid", "tplVid", "baseAud", "upVid"].map((k) => [k, st[k].retention?.keep || (st[k].retention?.delete_on ?? "")]));
  check("보관 표시: 저장한 배경 · 디자인 템플릿 · Base 예배 · 다가오는 예배 = 그 예배 + 28일", keeps.bgVid === "저장한 배경" && keeps.tplVid === "디자인 템플릿" && keeps.baseAud === "Base 예배" && keeps.upVid === plusDays(45 + 28), JSON.stringify(keeps));
  const http = await Promise.all([U.oldVid, U.oldAud, U.upVid].map((u) => fetch(BASE + u, { headers: as(ED) }).then((r) => r.status)));
  check("지운 파일은 /uploads 404 · 남은 파일은 200", http[0] === 404 && http[1] === 404 && http[2] === 200, http.join(","));
  const browse = await api("list_media", { kind: "video" });
  check("올린 파일 목록에서 빠진다", !browse.items.some((it) => it.url === U.oldVid) && browse.items.some((it) => it.url === U.upVid));
  const again = await cleanup();
  check("두 번째 실행은 지울 것 없음", again.outcome === "done" && (again.deleted || 0) === 0, JSON.stringify({ outcome: again.outcome, deleted: again.deleted }));

  // ④ 발표 화면(크로마키): 1장(빨강) → 지운 배경 영상 2장 — 검정·안내 없이 이전 배경 그대로 + 새 글씨
  {
    const P2 = await openPage(D, `${BASE}/presenter/?start=${past}`);
    await waitFor(() => P2.ev(`!!document.querySelector('.slide-layers') && !location.search.includes('start=')`), 15000);
    await api("present_goto", { service_id: past, page_index: 0 });
    await sleep(1500);
    const before = await P2.png();
    await api("present_goto", { service_id: past, page_index: 1 });
    let darkest = 255, minRed = 255;
    const t0 = Date.now();
    while (Date.now() - t0 < 2500) {   // 넘긴 뒤 2.5초 동안 여러 번 — 어느 프레임도 검정이 아니다
      const f = await P2.png();
      for (const [x, y] of [[40, 40], [f.w - 40, 40], [f.w / 2, f.h * 0.3], [40, f.h / 2]]) {
        const i = (Math.round(y) * f.w + Math.round(x)) * 3;
        const lum = 0.2126 * f.px[i] + 0.7152 * f.px[i + 1] + 0.0722 * f.px[i + 2];
        darkest = Math.min(darkest, lum); minRed = Math.min(minRed, f.px[i]);
      }
      await sleep(120);
    }
    const i0 = (40 * before.w + 40) * 3;
    check("발표: 넘기기 전 1장 = 빨강", before.px[i0] > 170 && before.px[i0 + 1] < 80, `${before.px[i0]},${before.px[i0 + 1]},${before.px[i0 + 2]}`);
    check("발표: 지운 배경 영상 장으로 넘겨도 검정 없음 — 이전 배경(빨강) 그대로", minRed > 150 && darkest > 40, `가장 어두운 ${Math.round(darkest)} · 가장 약한 빨강 ${minRed}`);
    const dom = await P2.ev(`(() => {
      const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
      const texts = [...document.querySelectorAll('.slide-layers')].filter(vis).map((s) => s.innerText.trim()).filter(Boolean);
      const notes = [...document.querySelectorAll('.notice, .toast, #toast, [role=alert], [role=status], .hint, .presenter-msg')].filter(vis).map((e) => e.textContent.trim()).filter(Boolean);
      return { texts, notes, deleted: document.body.innerText.includes('지워') };
    })()`);
    check("발표: 글씨는 새 장 것만(이전 장 글씨 겹침 없음) · 안내·알림 없음", dom.texts.join("|").includes("합성 둘째 장") && !dom.texts.join("|").includes("합성 첫 장") && !dom.notes.length && !dom.deleted, JSON.stringify(dom));
    await P2.shot("presenter-deleted-bg.png");
    // 4장: 빨간 바탕 위 지운 영상 요소 — 상자째 감춘다(검정 상자 없음)
    await api("present_goto", { service_id: past, page_index: 3 });
    await waitFor(() => P2.ev(`[...document.querySelectorAll('.slide-layers')].some((s) => s.innerText.includes('합성 넷째 장'))`), 6000);
    let worst = 255;
    for (let k = 0; k < 10; k++) {
      await sleep(150);
      const f = await P2.png();
      const i = (Math.round(f.h * 0.45) * f.w + Math.round(f.w / 2)) * 3;   // 영상 상자 한가운데
      worst = Math.min(worst, f.px[i]);
    }
    const vstate = await P2.ev(`(() => { const v = [...document.querySelectorAll('.el-video')].pop(); return v ? { missing: v.classList.contains('el-missing'), vis: getComputedStyle(v).visibility } : null; })()`);
    check("발표: 지운 영상 요소는 감춤 — 그 자리가 검정이 아니라 바탕(빨강)", worst > 150 && vstate?.missing && vstate.vis === "hidden", JSON.stringify({ worst, vstate }));
    await P2.shot("presenter-deleted-element.png");
    check("발표: 기본 대화상자·페이지 오류 없음", !P2.dialogs.length && !P2.errors.length, JSON.stringify({ d: P2.dialogs, e: P2.errors }));
    await P2.close();
  }

  // ⑤ 편집기: 데스크톱 · 휴대폰 390 — 장 속성 알림 · 사운드 탭 트랙 · 올린 파일 창 안내
  const DEVICES = [{ tag: "desktop", w: 1440, h: 900 }, { tag: "ipad-820", w: 820, h: 1180, touch: true }, { tag: "phone-390", w: 390, h: 844, touch: true }];
  for (const d of DEVICES) {
    const E = await openPage(d, `${BASE}/editor/?service=${past}`);
    await waitFor(() => E.ev(`document.body.classList.contains('cloud') && !document.getElementById('media-open').hidden && document.querySelectorAll('.slide-row').length === 4`), 15000);
    await E.ev(`document.querySelector('.slide-row[data-id="${s2}"]')?.click()`);
    const openProps = () => E.ev(`(() => { const t = document.querySelector('button[data-pane="props"]'); if (t && getComputedStyle(t).display !== 'none' && t.offsetParent) { t.click(); return 'tab'; }
      const g = document.getElementById('props-toggle'); if (g && g.offsetParent && g.getAttribute('aria-expanded') !== 'true') { g.click(); return 'drawer'; } return 'fixed'; })()`);
    if (d.touch) await openProps();
    const okMissing = await waitFor(() => E.ev(`(() => { const b = document.getElementById('insp-missing'); return b && !b.hidden && b.textContent.includes('지워졌습니다'); })()`), 8000);
    await waitFor(() => E.ev(`document.getElementById('insp-missing').getBoundingClientRect().right <= innerWidth + 1`), 3000);   // 휴대폰 속성 화면이 미끄러져 들어오는 동안
    const miss = await E.ev(`(() => { const b = document.getElementById('insp-missing'); const r = b.getBoundingClientRect(); return { text: b.textContent, w: r.width, right: r.right, vw: innerWidth }; })()`);
    check(`${d.tag}: 지운 배경 영상 장 → 속성에 “4주 동안 쓰지 않아 지워졌습니다”(화면 안)`, okMissing && /영상 1개/.test(miss.text) && miss.right <= miss.vw + 1, JSON.stringify(miss));
    const bgKeep = await waitFor(() => E.ev(`[...document.querySelectorAll('.media-keep-inline.gone')].some((e) => !e.hidden && e.textContent.includes(${JSON.stringify(DELETED)}))`), 6000);
    check(`${d.tag}: 배경 영상 칸 아래 보관 줄 = 지워짐`, bgKeep);
    await E.shot(`editor-${d.tag}-missing.png`);
    // 첫 장(단색)은 알림 없음
    // 4장(영상 요소)도 알림
    await E.ev(`document.querySelector('.slide-row[data-id="${s4}"]')?.click()`);
    if (d.touch) await openProps();
    const el4 = await waitFor(() => E.ev(`(() => { const b = document.getElementById('insp-missing'); return b && !b.hidden && /영상 1개/.test(b.textContent); })()`), 6000);
    check(`${d.tag}: 지운 영상 요소가 든 장 → 속성 알림`, el4);
    await E.ev(`document.querySelector('.slide-row[data-id="${s1}"]')?.click()`);
    if (d.touch) await openProps();
    await sleep(800);
    check(`${d.tag}: 지운 파일이 없는 장엔 알림 없음`, await E.ev(`document.getElementById('insp-missing').hidden`));
    // 사운드 탭 — 지운 트랙
    await E.ev(`document.getElementById('ptab-sound')?.click()`);
    const tr = await waitFor(() => E.ev(`[...document.querySelectorAll('#sound-pane .media-keep-inline')].some((e) => !e.hidden && e.classList.contains('gone') && e.textContent.includes(${JSON.stringify(DELETED)}))`), 6000);
    check(`${d.tag}: 사운드 탭 지운 트랙 = “${DELETED}”`, tr);
    await E.ev(`document.getElementById('ptab-props')?.click()`);
    // 올린 파일 창 — 규칙 안내(지우기 켜짐)
    await E.ev(`document.getElementById('media-open').click()`);
    const rule = await waitFor(() => E.ev(`(() => { const n = document.getElementById('media-rule'); return n && !n.hidden && n.textContent.includes('4주'); })()`), 6000);
    const ruleBox = await E.ev(`(() => { const n = document.getElementById('media-rule'); const r = n.getBoundingClientRect(); return { right: r.right, vw: innerWidth, text: n.textContent.slice(0, 40) }; })()`);
    check(`${d.tag}: 올린 파일 창에 “4주가 지나면 저절로 지워집니다” 안내(화면 안)`, rule && ruleBox.right <= ruleBox.vw + 1, JSON.stringify(ruleBox));
    const rows = await E.ev(`[...document.querySelectorAll('#media-list .media-row, #media-list [data-url]')].map((r) => r.textContent)`);
    check(`${d.tag}: 올린 파일 창에 지운 파일 없음`, !rows.some((t) => t.includes("합성 지난 배경") || t.includes("합성 지난 전주")), String(rows.length));
    await E.shot(`editor-${d.tag}-library.png`);
    check(`${d.tag}: 편집자에겐 자동 정리 미리 보기 단추가 없다`, !(await E.ev(`!!document.querySelector('#media-rule .media-rule-btn')`)));
    check(`${d.tag}: 기본 대화상자·페이지 오류 없음`, !E.dialogs.length && !E.errors.length, JSON.stringify({ d: E.dialogs, e: E.errors }));
    await E.close();
    // 관리자: 올린 파일 창 → [지울 목록 보기…] → 앱 안 창(지우는 날 순) — 화면 안 · 기본 대화상자 없음
    const A = await openPage(d, `${BASE}/editor/?service=${past}`, AD, { manual: true });
    await waitFor(() => A.ev(`document.body.classList.contains('cloud') && !document.getElementById('media-open').hidden`), 15000);
    await A.ev(`document.getElementById('media-open').click()`);
    const btn = await waitFor(() => A.ev(`!!document.querySelector('#media-rule .media-rule-btn')`), 6000);
    if (btn) await A.ev(`document.querySelector('#media-rule .media-rule-btn').click()`);
    const sheet = await waitFor(() => A.ev(`!!document.querySelector('dialog.lyra-dialog[open] .media-report-row')`), 6000);
    const box = sheet ? await A.ev(`(() => { const d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect(); const rows = [...d.querySelectorAll('.media-report-row')].map((x) => x.textContent);
      const b = [...d.querySelectorAll('button')].map((x) => x.getBoundingClientRect().height); return { right: r.right, left: r.left, vw: innerWidth, rows, minBtn: Math.min(...b), text: d.textContent.slice(0, 200) }; })()`) : null;
    check(`${d.tag}: 관리자 지울 목록 = 앱 안 창 · 화면 안 · 지우지 않는 것은 목록에 없음`, sheet && box.left >= -1 && box.right <= box.vw + 1 && box.rows.some((t) => t.includes("합성 다음 주 영상")) &&
      !box.rows.some((t) => /저장 배경|템플릿 배경|Base 전주|그림/.test(t)) && (!d.touch || box.minBtn >= 43), JSON.stringify(box && { ...box, rows: box.rows.length }));
    await A.shot(`editor-${d.tag}-admin-report.png`);
    check(`${d.tag}: 관리자 창 — 앱 안 창 하나뿐 · 페이지 오류 없음`, A.dialogs.length <= 1 && !A.errors.length, JSON.stringify({ d: A.dialogs.map((x) => x.title), e: A.errors }));
    await A.close();
  }

  // ⑥ 기록·스냅샷 속 주소는 쓰는 곳이 아니다(4주가 90일로 늘지 않는다) — 지운 뒤 되살리면 "파일이 지워졌습니다"
  {
    await api("remove_slide", { service_id: past, slide_id: s2 });   // 지운 배경 영상이 든 장 — 기록에만 남는다
    const un = await api("undelete_slides", { service_id: past, slide_ids: [s2] });
    check("되살리기(도구): deleted_media = 지운 배경 영상 하나", un.ok && un.deleted_media?.length === 1 && un.deleted_media[0].url === U.oldVid && un.deleted_media[0].kind === "video", JSON.stringify(un.deleted_media));
    await api("remove_slide", { service_id: past, slide_id: s2 });
    const E = await openPage({ tag: "desktop", w: 1440, h: 900 }, `${BASE}/editor/?service=${past}`);
    await waitFor(() => E.ev(`document.body.classList.contains('cloud') && !document.getElementById('ptab-history').hidden`), 15000);
    await E.ev(`document.getElementById('ptab-history').click()`);
    const has = await waitFor(() => E.ev(`[...document.querySelectorAll('#history-pane button')].some((b) => /^되살리기/.test(b.textContent))`), 8000);
    if (has) await E.ev(`[...document.querySelectorAll('#history-pane button')].find((b) => /^되살리기/.test(b.textContent)).click()`);
    const told = await waitFor(async () => E.dialogs.some((t) => /파일이 지워졌습니다/.test(t) && /영상 1개/.test(t) && /새로 올려/.test(t)), 8000);
    check("되살리기(편집기): 알림창 “… 파일이 지워졌습니다 — 영상 1개 · 새로 올려 주세요”", has && told, JSON.stringify(E.dialogs.map((t) => String(t).slice(0, 120))));
    await E.shot("editor-desktop-undelete-gone.png");
    check("되살리기(편집기): 페이지 오류 없음", !E.errors.length, JSON.stringify(E.errors));
    await E.close();
  }
  // ⑦ (리뷰 9 — 맨 끝: 발표 상태를 바꾸므로) 404가 오지 않는(느린 망·오프라인) 지운 영상 요소도 감춘 채 — 요청을 붙잡아 둔다 · 대조: 받아지는 영상 요소는 늦지 않게 보인다
  {
    // 1장에서 연다(넷째 장을 열면서 요청이 먼저 나가지 않게) → 요청을 붙잡게 한 뒤 넷째 장으로
    const i4 = (await api("get_service", { service_id: past })).slides.findIndex((x) => x.id === s4);
    await api("present_goto", { service_id: past, page_index: 0 });
    const P3 = await openPage(D, `${BASE}/presenter/?start=${past}`);
    await waitFor(() => P3.ev(`!!document.querySelector('.slide-layers') && !location.search.includes('start=') && document.body.innerText.includes('합성 첫 장')`), 15000);
    await P3.c.send("Fetch.enable", { patterns: [{ urlPattern: `*${U.oldVid.split("/").pop()}*` }] });   // 붙잡고 답하지 않는다
    let held = 0;
    P3.c.on((m) => { if (m.method === "Fetch.requestPaused") held++; });
    await api("present_goto", { service_id: past, page_index: i4 });
    await waitFor(() => P3.ev(`[...document.querySelectorAll('.slide-layers')].some((s) => s.innerText.includes('합성 넷째 장'))`), 6000);
    let worst = 255;
    for (let k = 0; k < 12; k++) {
      await sleep(150);
      const f = await P3.png();
      worst = Math.min(worst, f.px[(Math.round(f.h * 0.45) * f.w + Math.round(f.w / 2)) * 3]);
    }
    const st = await P3.ev(`(() => { const v = [...document.querySelectorAll('.el-video')].pop(); return v ? { pending: v.classList.contains('el-pending'), missing: v.classList.contains('el-missing'), vis: getComputedStyle(v).visibility, rs: v.readyState } : null; })()`);
    check("발표: 응답이 오지 않는 지운 영상 요소도 감춤(검정 상자 없음 — 바탕 빨강)", held > 0 && worst > 150 && st?.pending && !st.missing && st.vis === "hidden", JSON.stringify({ held, worst, st }));
    // 대조: 받아지는 영상 요소 — 넘긴 직후(발표 화면이 첫 장면을 기다린 뒤 붙인다) 바로 보인다
    const ok2 = (await api("create_service", { title: "합성 발표 대조", date: plusDays(-2), worship_part: "1부" })).service_id;
    await api("add_slide", { service_id: ok2, background: { type: "color", value: RED }, elements: [{ type: "video", url: U.upVid, x: 0.25, y: 0.2, w: 0.5, h: 0.5, muted: true }, txt("합성 대조 장")] });
    await api("present_goto", { service_id: ok2, page_index: 0 });
    await waitFor(() => P3.ev(`[...document.querySelectorAll('.slide-layers')].some((s) => s.innerText.includes('합성 대조 장'))`), 6000);
    const shown = await P3.ev(`(() => { const v = [...document.querySelectorAll('.el-video')].pop(); return v ? { pending: v.classList.contains('el-pending'), vis: getComputedStyle(v).visibility, rs: v.readyState } : null; })()`);
    check("발표: 받아지는 영상 요소는 장이 바뀐 그때 이미 보인다(늦게 뜨지 않음)", shown && !shown.pending && shown.vis === "visible" && shown.rs >= 2, JSON.stringify(shown));
    await api("delete_service", { service_id: ok2 }).catch(() => {});
    await P3.close();
  }

} catch (e) {
  console.error(e);
  results.push(false);
} finally {
  try { browser?.close(); } catch {}
  chrome?.kill("SIGKILL");
  await stopWrangler();
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} 통과 · 사진 ${SHOTS}`);
process.exit(ok === results.length && results.length ? 0 : 1);
