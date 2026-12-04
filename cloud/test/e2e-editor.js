#!/usr/bin/env bun
// 클라우드 편집기의 브라우저 쪽 경로(설계 3.5)를 헤드리스 크롬으로 실제로 돌린다 — 2단계 ②.
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write   (+ migrate.js members — e2e-write.js 머리말 참고)
//   bun run cloud/test/e2e-editor.js [크롬 경로]
// 확인: 설치판 전용 메뉴 숨김 · H.264 영상 올리기(코덱 검사·대표 프레임) · HEVC 거절 · PDF 가져오기(pdf.js → WebP)
//       · 주보 성구 추출(브라우저) · PPTX 안내 · PDF/이미지/.lyra 내보내기(편집기 버튼) · 대표 프레임 없는 옛 영상 채우기
//       · .lyra 다시 가져오기. 필요: 구글 크롬(H.264 디코딩), ffmpeg(시험 영상 만들기 — libx265가 없으면 HEVC 확인은 건너뛴다).
// 합성 데이터만 쓴다. 로컬 주소에만 돈다.
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, rmSync, mkdirSync, mkdtempSync, statSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = process.argv[2] || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-editor-"));
const BASE = "http://127.0.0.1:8787";
const DL = join(SP, "downloads");
mkdirSync(DL, { recursive: true }); mkdirSync(join(SP, "media"), { recursive: true });
const ff = (...a) => Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", ...a]).exitCode === 0;
if (!ff("-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(SP, "media/h264.mp4"))
  || !ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", join(SP, "media/h264-moovlast.mp4"))) {
  console.error("ffmpeg(libx264)이 필요합니다"); process.exit(2);
}
const HEVC = ff("-f", "lavfi", "-i", "testsrc=size=640x360:rate=25:duration=2", "-c:v", "libx265", "-tag:v", "hvc1", join(SP, "media/hevc.mp4"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push(!!ok); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const ED = { "x-lyra-dev-user": "admin@example.org" };
async function api(tool, args = {}) {
  const r = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...ED }, body: JSON.stringify(args) });
  return r.json();
}

const chrome = spawn(CHROME,
  ["--headless=new", "--remote-debugging-port=9334", `--user-data-dir=${SP}/profile`, "--no-first-run", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch("http://127.0.0.1:9334/json/version")).json(); break; } catch { await sleep(250); } }

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
const browser = connect(ver.webSocketDebuggerUrl);
await browser.ready;
await browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL, eventsEnabled: true });

async function tab(url) {
  const t = await (await fetch(`http://127.0.0.1:9334/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await c.send("Runtime.enable");
  const errors = [];
  c.on((m) => { if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text); });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (file) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(file, Buffer.from(r.result.data, "base64")); };
  const setFile = async (selector, path) => {
    const doc = await c.send("DOM.getDocument", {});
    const q = await c.send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector });
    await c.send("DOM.setFileInputFiles", { nodeId: q.result.nodeId, files: [path] });
  };
  return { ev, shot, setFile, send: c.send, errors, close: c.close };
}
const waitDownload = async (re, ms = 60000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const f = readdirSync(DL).find((n) => re.test(n) && !n.endsWith(".crdownload"));
    if (f) { await sleep(300); return join(DL, f); }
    await sleep(250);
  }
  return null;
};
// 편집기는 처음에(그리고 새로 고칠 때마다) 가장 최근 날짜(또는 발표 중인) 예배를 연다 — 다른 시험이 남긴 예배가 있어도
// 이 시험의 예배로 고정한다.
const pickService = (T, id) => T.ev(`(async () => { const sel = document.getElementById('service-select'); sel.value = ${JSON.stringify(id)}; sel.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 1500)); return sel.value; })()`);
const waitIdle = (T, ms = 60000) => T.ev(`(async () => { const t0 = Date.now(); await new Promise(r => setTimeout(r, 300)); while (!document.getElementById('busy').hidden && Date.now() - t0 < ${ms}) await new Promise(r => setTimeout(r, 200)); return document.getElementById('busy').hidden; })()`);
const b64 = (p) => readFileSync(p).toString("base64");

try {
  const S = (await api("create_service", { title: "합성 클라우드 편집", date: "2030-03-01", worship_part: "1부" })).service_id;
  await api("add_slide", { service_id: S, elements: [{ type: "text", text: "합성 첫 장", x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 6 }] });
  const T = await tab(`${BASE}/editor/?service=${S}`);
  await sleep(3000);
  await T.ev(`window.__dialogs = []; window.alert = (m) => window.__dialogs.push(String(m)); window.confirm = (m) => (window.__dialogs.push(String(m)), true); true`);
  await pickService(T, S);
  const ui = await T.ev(`({ cloud: document.body.classList.contains('cloud'), lib: document.getElementById('library-btn').hidden, diag: document.getElementById('diag-btn').hidden, ver: document.getElementById('app-version').textContent, net: document.getElementById('net-addrs').textContent, sub: document.querySelector('#import-ppt .mi-sub').textContent })`);
  check("클라우드 편집기: 설치판 전용 메뉴 숨김 · 접속 주소 = 이 주소", ui.cloud && ui.lib && ui.diag && ui.ver === "Lyra 클라우드" && ui.net === BASE, JSON.stringify(ui));

  // ① 영상 올리기(H.264) — 코덱 검사 · 대표 프레임 · 메타
  const up = await T.ev(`(async () => { const { uploadFile } = await import('/shared/api.js');
    const b = Uint8Array.from(atob(${JSON.stringify(b64(join(SP, "media/h264-moovlast.mp4")))}), c => c.charCodeAt(0));
    const steps = new Set();
    try { return { ...(await uploadFile(new File([b], 'loop.mp4', { type: 'video/mp4' }), { onProgress: (p) => steps.add(p.phase) })), steps: [...steps] }; } catch (e) { return { error: e.message }; } })()`);
  check("H.264 영상 올리기(moov가 끝) → /uploads/<sha>.mp4 + 대표 프레임", /^\/uploads\/[0-9a-f]{64}\.mp4$/.test(up.url) && /^\/uploads\/posters\/[0-9a-f]{64}\.jpg$/.test(up.poster || ""), JSON.stringify({ steps: up.steps, error: up.error }));
  const pimg = await T.ev(`(async () => { const i = new Image(); i.src = ${JSON.stringify(up.poster || "")}; await i.decode().catch(() => {}); return [i.naturalWidth, i.naturalHeight]; })()`);
  check("대표 프레임 = 실제 JPEG(가운데 프레임)", pimg[0] === 640 && pimg[1] === 360, pimg.join("×"));

  // ② HEVC는 거절(이유와 함께)
  if (HEVC) {
  const hv = await T.ev(`(async () => { const { uploadFile } = await import('/shared/api.js');
    const b = Uint8Array.from(atob(${JSON.stringify(b64(join(SP, "media/hevc.mp4")))}), c => c.charCodeAt(0));
    try { await uploadFile(new File([b], 'hevc.mp4', { type: 'video/mp4' })); return 'uploaded'; } catch (e) { return e.message; } })()`);
  check("HEVC 영상은 올리기 전에 거절", /H\.265/.test(hv), hv.slice(0, 60));
  } else console.log("–  HEVC 확인 건너뜀(ffmpeg에 libx265 없음)");

  // ③ PDF 가져오기(파일 선택 → pdf.js → WebP → R2 → add_image_slides)
  const before = (await api("get_service", { service_id: S })).slides.length;
  await T.setFile("#import-ppt-file", join(REPO, "tests/fixtures/bulletin-refs.pdf"));
  await waitIdle(T);
  const after = (await api("get_service", { service_id: S })).slides;
  const last = after[after.length - 1]?.elements?.[0];
  const dims = await T.ev(`(async () => { const i = new Image(); i.src = ${JSON.stringify(last?.url || "")}; await i.decode().catch(() => {}); return [i.naturalWidth, i.naturalHeight]; })()`);
  const ct = (await fetch(BASE + (last?.url || "/x"), { headers: ED })).headers.get("content-type");
  check("PDF 가져오기 → 이미지 슬라이드(WebP 2560px)", after.length === before + 1 && /\.webp$/.test(last?.url) && dims[0] === 2560 && ct === "image/webp", `${before}→${after.length}장 · ${dims.join("×")} · ${ct}`);
  await T.shot(join(SP, "editor-import.png"));

  // ④ 주보 성구 추출(브라우저 pdf.js · 설치판과 같은 규칙)
  await T.ev(`document.getElementById('bibleref-btn').click(), true`);
  await sleep(300);
  await T.setFile("#bibleref-pdf-file", join(REPO, "tests/fixtures/bulletin-refs.pdf"));
  const refs = await T.ev(`(async () => { for (let i = 0; i < 100; i++) { const v = document.getElementById('bibleref-input').value; if (v) return v; await new Promise(r => setTimeout(r, 100)); } return document.getElementById('bibleref-status').textContent; })()`);
  check("주보 PDF 성구 추출(브라우저)", refs === "요 6:2, 신 18:15, 요 6:10-11", refs);
  await T.ev(`document.getElementById('bibleref-modal').hidden = true, true`);

  // ⑤ PPTX는 이유와 함께 안내
  await Bun.write(join(SP, "media/deck.pptx"), "not really a pptx");
  await T.setFile("#import-ppt-file", join(SP, "media/deck.pptx"));
  await sleep(500);
  const dlg = await T.ev(`window.__dialogs.slice(-1)[0] || ''`);
  check("PPTX → PDF로 저장해 가져오라는 안내(클라우드에 LibreOffice 없음)", /LibreOffice/.test(dlg) && /PDF/.test(dlg), dlg.split("\n")[0]);

  // ⑥ 대표 프레임 없는 영상(1단계에서 옮긴 것처럼) → PDF 내보내기 전에 편집기가 만든다
  // 실행마다 다른 영상(메타데이터만 다르게) — 두 번째 실행에서도 "대표 프레임 없음"부터 시작한다
  Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", "-i", join(SP, "media/h264.mp4"), "-c", "copy", "-metadata", `comment=run-${Date.now()}`, join(SP, "media/old.mp4")]);
  const vbytes = readFileSync(join(SP, "media/old.mp4"));
  const vsha = new Bun.CryptoHasher("sha256").update(vbytes).digest("hex");
  const c = await api("create_upload", { filename: "old.mp4", bytes: vbytes.length, sha256: vsha });
  if (!c.already) { await fetch(new URL(c.urls[0], BASE), { method: "PUT", headers: { "content-type": c.content_type }, body: vbytes }); await api("finish_upload", { upload_id: c.upload_id }); }
  const oldUrl = `/uploads/${vsha}.mp4`;
  await api("add_slide", { service_id: S, background: { type: "video", url: oldUrl, loop: true, muted: true }, elements: [{ type: "text", text: "영상 위 합성 가사", x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 5, color: "#ffffff" }] });
  const noPoster = await fetch(`${BASE}/api/tools/get_video_poster`, { method: "POST", headers: { "content-type": "application/json", ...ED }, body: JSON.stringify({ url: oldUrl }) });
  await T.ev(`location.reload(), true`); await sleep(3000);
  await T.ev(`window.__dialogs = []; window.alert = (m) => window.__dialogs.push(String(m)); window.confirm = (m) => (window.__dialogs.push(String(m)), true); true`);
  await pickService(T, S);
  await T.ev(`document.getElementById('export-btn').click(), true`); await sleep(300);
  let t0 = Date.now();
  await T.ev(`document.getElementById('export-pdf-btn').click(), true`);
  const pdfPath = await waitDownload(/\.pdf$/);
  const nSlides = (await api("get_service", { service_id: S })).slides.length;
  const poster = await api("get_video_poster", { url: oldUrl });
  let pages = 0;
  if (pdfPath) { const { getDocument } = await import(join(REPO, "node_modules/pdfjs-dist/legacy/build/pdf.mjs")); pages = (await getDocument({ data: new Uint8Array(readFileSync(pdfPath)), isEvalSupported: false }).promise).numPages; }
  check("PDF 내보내기(편집기 버튼) · 대표 프레임 없던 영상은 그 자리에서 만들어 올림", pdfPath && pages === nSlides && noPoster.status !== 200 && /posters/.test(poster.url || ""), `${pages}/${nSlides}쪽 · ${pdfPath ? (statSync(pdfPath).size / 1024).toFixed(0) + "KB" : "-"} · ${Date.now() - t0}ms`);

  // ⑦ 이미지 내보내기(서버 PDF → pdf.js → WebP zip)
  await sleep(10500);   // Browser Run: 10초에 1번(무료) — 로컬도 같은 규칙을 흉내 낼 수 있어 비켜 간다
  await T.ev(`document.getElementById('export-btn').click(), true`); await sleep(300);
  t0 = Date.now();
  await T.ev(`document.getElementById('export-img-btn').click(), true`);
  const zipPath = await waitDownload(/이미지\.zip$/);
  let imgs = [];
  if (zipPath) imgs = Object.entries(unzipSync(new Uint8Array(readFileSync(zipPath))));
  const webp = imgs.filter(([n, b]) => /\.webp$/.test(n) && String.fromCharCode(...b.subarray(8, 12)) === "WEBP");
  check("이미지 내보내기 → zip(장마다 WebP)", zipPath && webp.length === nSlides, `${webp.length}/${nSlides}장 · ${imgs.map(([n]) => n).join(",")} · ${Date.now() - t0}ms`);
  if (webp[3]) await Bun.write(join(SP, "export-004.webp"), webp[3][1]);

  // ⑧ .lyra 내보내기 → 다시 가져오기
  await T.ev(`document.getElementById('export-btn').click(), true`); await sleep(300);
  await T.ev(`document.getElementById('export-pkg-btn').click(), true`);
  const lyraPath = await waitDownload(/\.lyra$/);
  const entries = lyraPath ? Object.keys(unzipSync(new Uint8Array(readFileSync(lyraPath)))) : [];
  check(".lyra 내보내기(편집기 버튼)", lyraPath && entries.includes("service.json") && entries.filter((n) => n.startsWith("assets/")).length === 2, `${entries.length}개 항목`);
  const svcsBefore = (await api("list_services")).length;
  await T.setFile("#import-file", lyraPath);
  await waitIdle(T);
  const svcs = await api("list_services");
  const imported = svcs.find((s) => !s.id || s.id !== S) && svcs.length === svcsBefore + 1 ? svcs.filter((s) => s.title === "합성 클라우드 편집").find((s) => s.id !== S) : null;
  const imp = imported ? await api("get_service", { service_id: imported.id }) : null;
  const orig = await api("get_service", { service_id: S });
  check(".lyra 가져오기(브라우저가 풀고 첨부는 이미 있으면 건너뜀) → 같은 슬라이드", imp && imp.slides.length === orig.slides.length && JSON.stringify(imp.slides.map((s) => s.elements[0]?.url ?? s.background?.url ?? null)) === JSON.stringify(orig.slides.map((s) => s.elements[0]?.url ?? s.background?.url ?? null)),
    `${svcsBefore}→${svcs.length}개 예배 · 안내: ${await T.ev(`document.getElementById('add-msg')?.textContent || ''`)}`);

  check("페이지 오류 없음", T.errors.length === 0, T.errors.slice(0, 3).join(" | "));
  await T.shot(join(SP, "editor-final.png"));
  T.close();
} catch (e) {
  console.error(e);
  results.push(false);
} finally { chrome.kill(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} 통과 · 내려받은 파일·화면: ${SP}`);
process.exit(results.every(Boolean) ? 0 : 1);
