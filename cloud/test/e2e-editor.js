#!/usr/bin/env bun
// 클라우드 편집기의 브라우저 쪽 경로(설계 3.5)를 헤드리스 크롬으로 실제로 돌린다 — 2단계 ②.
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write   (+ migrate.js members — e2e-write.js 머리말 참고)
//   bun run cloud/test/e2e-editor.js [크롬 경로]
// 확인: 설치판 전용 메뉴 숨김 · H.264 영상 올리기(코덱 검사·대표 프레임) · HEVC 거절 · PDF 가져오기(pdf.js → WebP)
//       · 주보 성구 추출(브라우저) · PPTX 안내 · 내보내기·.lyra 가져오기 메뉴 없음(클라우드) · 보기 링크(편집기에서 만들기 → 새 브라우저 문맥에서
//       로그인 없이 보기 · 넘기기 · 취소) · 검토자에게는 보기 링크 버튼이 없다.
//       필요: 구글 크롬(H.264 디코딩), ffmpeg(시험 영상 만들기 — libx265가 없으면 HEVC 확인은 건너뛴다).
// 합성 데이터만 쓴다. 로컬 주소에만 돈다.
import { spawn } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = process.argv[2] || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const SP = mkdtempSync(join(tmpdir(), "lyra-e2e-editor-"));
// 다른 작업이 8787·9334를 쓰고 있으면 E2E_PORT · E2E_CDP_PORT로 비켜 간다(wrangler dev --port도 같이)
const BASE = `http://127.0.0.1:${process.env.E2E_PORT || 8787}`;
const CDP = process.env.E2E_CDP_PORT || 9334;
mkdirSync(join(SP, "media"), { recursive: true });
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
  ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${SP}/profile`, "--no-first-run", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
const browser = connect(ver.webSocketDebuggerUrl);
await browser.ready;

async function tab(url) {
  const t = await (await fetch(`http://127.0.0.1:${CDP}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
  return attach(t.webSocketDebuggerUrl);
}
// 새 브라우저 문맥(쿠키·저장소를 나누지 않는 "처음 보는 사람") + 처음부터 붙일 헤더(개발 우회 사용자 바꾸기)
async function freshTab(url, headers = null) {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const T = await attach(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  if (headers) { await T.send("Network.enable"); await T.send("Network.setExtraHTTPHeaders", { headers }); }
  await T.send("Page.enable");
  await T.send("Page.navigate", { url });
  return T;
}
async function attach(wsUrl) {
  const c = connect(wsUrl);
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

  // ⑥ 내보내기(2026-12-04)·.lyra 가져오기(2026-12-05)는 클라우드에 없다 — 메뉴 자체가 숨는다("파일" 이름표까지) ·
  //    보기 링크 버튼은 편집자 이상에게
  const ui2 = await T.ev(`({ exp: document.getElementById('export-btn').hidden, imp: document.getElementById('import-btn').hidden, file: document.getElementById('menu-file-label').hidden, vl: document.getElementById('viewlink-btn').hidden })`);
  check("내보내기·.lyra 가져오기 메뉴 없음(\"파일\" 칸째) · 보기 링크 버튼 있음(관리자)", ui2.exp === true && ui2.imp === true && ui2.file === true && ui2.vl === false, JSON.stringify(ui2));

  // ⑦ 보기 링크: 편집기에서 만들기(숨긴 장 하나 두고) → 새 브라우저 문맥에서 로그인 없이 보기
  for (const t of ["합성 둘째 장", "합성 셋째 장"]) await api("add_slide", { service_id: S, elements: [{ type: "text", text: t, x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 6 }] });
  const all = (await api("get_service", { service_id: S })).slides;
  await api("update_slide", { slide_id: all[0].id, fields: { hidden: true } });
  await T.ev(`location.reload(), true`); await sleep(3000);
  await T.ev(`window.__dialogs = []; window.alert = (m) => window.__dialogs.push(String(m)); window.confirm = (m) => (window.__dialogs.push(String(m)), true); true`);
  await pickService(T, S);
  await T.ev(`document.getElementById('viewlink-btn').click(), true`); await sleep(800);
  const exp0 = await T.ev(`document.getElementById('viewlink-exp').value`);
  await T.ev(`document.getElementById('viewlink-create').click(), true`);
  const link = await T.ev(`(async () => { for (let i = 0; i < 50; i++) { const v = document.getElementById('viewlink-url').value; if (v) return v; await new Promise(r => setTimeout(r, 100)); } return ''; })()`);
  const ymd = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);
  const capYmd = ymd(Date.parse(`${ymd(Date.now())}T12:00:00+09:00`) + 365 * 86400_000);   // 시험 예배는 2030 — 기본 만료는 오늘 + 365일로 깎인다
  check("편집기 → 보기 링크 만들기(기본 만료 = 예배일 + 14일, 최대 오늘 + 365일)", new RegExp(`^${BASE.replace(/\./g, "\\.")}/v/[A-Za-z0-9_-]{43}$`).test(link) && exp0 === capYmd, `만료 ${exp0} · ${await T.ev(`document.querySelector('.toast')?.textContent || ''`)}`);
  const rows = await T.ev(`document.querySelectorAll('#viewlink-list .vl-row').length`);
  await T.shot(join(SP, "editor-viewlink.png"));
  const hidDefault = await T.ev(`document.getElementById('viewlink-hidden').checked`);
  const V = await freshTab(link);
  await sleep(2500);
  const want = all.length;   // 새 링크 기본 = 숨긴 장 포함(숨김 표시)
  const v1 = await V.ev(`({ cards: document.querySelectorAll('#list .card').length, hid: document.querySelectorAll('#list .card.is-hidden .tag.hid').length,
    single: document.getElementById('single').hidden, title: document.getElementById('title').textContent, msg: document.getElementById('msg').hidden,
    robots: document.querySelector('meta[name=robots]')?.content, urls: performance.getEntriesByType('resource').map(e => new URL(e.name).pathname) })`);
  const onlyView = v1.urls.every((u) => u.startsWith("/v/"));
  check("새 문맥(로그인 없음)에서 열림 · 전체 장 목록 · 숨긴 장도 '숨김' 표시로(새 링크 기본 = 포함)", hidDefault === true && v1.cards === want && v1.hid === 1 && v1.single === true && v1.title === "합성 클라우드 편집" && v1.msg === true && /noindex/.test(v1.robots || ""), `${v1.cards}장 · 숨김 ${v1.hid}`);
  check("보기 화면이 부른 주소는 전부 /v/…(도구·WebSocket·/uploads 없음)", onlyView && v1.urls.some((u) => /\/v\/[^/]{43}\/data$/.test(u)), v1.urls.filter((u) => !u.startsWith("/v/")).join(",") || `${v1.urls.length}개`);
  const at = await V.ev(`(() => { const r = document.querySelector('#list .card[data-i="1"] .frame').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  for (const type of ["mousePressed", "mouseReleased"]) await V.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
  await sleep(700);
  const c1 = await V.ev(`({ open: !document.getElementById('single').hidden, count: document.getElementById('count').textContent })`);
  await V.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await V.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await sleep(600);
  const c2 = await V.ev(`document.getElementById('count').textContent`);
  for (const type of ["mousePressed", "mouseReleased"]) await V.send("Input.dispatchMouseEvent", { type, x: 100, y: 400, button: "left", clickCount: 1 });
  await sleep(600);
  const c3 = await V.ev(`document.getElementById('count').textContent`);
  check("목록에서 장을 누르면 크게 · 키보드로 다음 · 화면 왼쪽 탭으로 이전", c1.open && c1.count === `2 / ${want}` && c2 === `3 / ${want}` && c3 === `2 / ${want}`, `${c1.count} → ${c2} → ${c3}`);
  await V.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await sleep(500);
  const img = await V.ev(`(async () => { const i = [...document.querySelectorAll('#list img')].find(x => x.src.includes('/m/')); if (!i) return null; await i.decode().catch(() => {}); return [new URL(i.src).pathname.replace(/[^/]{43}/, '<t>'), i.naturalWidth]; })()`);
  check("Esc로 목록 · 이미지는 /v/<t>/m/<sha256> 로 받아 그린다", (await V.ev(`document.getElementById('single').hidden`)) && (!img || (/^\/v\/<t>\/m\/[0-9a-f]{64}\.webp$/.test(img[0]) && img[1] > 0)), img ? img.join(" · ") : "(이미지 없음)");
  await V.shot(join(SP, "viewer.png"));

  //    편집기 목록 행의 "숨긴 장" 칸을 끄면 → 보는 화면이 다시 확인할 때 숨긴 장이 빠진다
  await T.ev(`document.querySelector('#viewlink-list .vl-row .vl-hid input').click(), true`);
  await sleep(1200);
  const offRow = await T.ev(`document.querySelector('#viewlink-list .vl-row .vl-hid input').checked`);
  await V.ev(`document.dispatchEvent(new Event('visibilitychange')), true`);
  await sleep(1500);
  const v2 = await V.ev(`({ cards: document.querySelectorAll('#list .card').length, hid: document.querySelectorAll('#list .card.is-hidden').length })`);
  check("편집기에서 '숨긴 장' 끄기 → 보는 화면에서 숨긴 장이 빠진다", offRow === false && v2.cards === want - 1 && v2.hid === 0, `${v2.cards}장 · 숨김 ${v2.hid}`);
  check("보기 화면 오류 없음", V.errors.length === 0, V.errors.slice(0, 3).join(" | "));

  // ⑧ 편집기에서 취소 → 보는 화면이 다시 확인할 때 닫힌다
  await T.ev(`document.querySelector('#viewlink-list .vl-row button.danger').click(), true`);
  await sleep(1200);
  const st = await T.ev(`document.querySelector('#viewlink-list .vl-row b')?.textContent || ''`);
  await V.ev(`document.dispatchEvent(new Event('visibilitychange')), true`);
  await sleep(1200);
  const closed = await V.ev(`({ msg: document.getElementById('msg').hidden ? '' : document.getElementById('msg').textContent, cards: document.querySelectorAll('#list .card').length, deck: document.getElementById('deck').children.length })`);
  check("편집기에서 취소 → 목록 '취소됨' · 보던 화면도 닫힘", rows >= 1 && /취소됨/.test(st) && /취소/.test(closed.msg) && closed.cards === 0 && closed.deck === 0, `${st} · ${closed.msg.split("\n")[0]}`);
  V.close();

  // ⑨ 검토자에게는 보기 링크 버튼이 없다(서버도 FORBIDDEN — e2e-view.js)
  const R = await freshTab(`${BASE}/editor/?service=${S}`, { "x-lyra-dev-user": "reviewer@example.org" });
  await sleep(3500);
  const r1 = await R.ev(`({ role: (document.body.classList.contains('cloud')), vl: document.getElementById('viewlink-btn').hidden, exp: document.getElementById('export-btn').hidden, imp: document.getElementById('import-btn').hidden })`);
  check("검토자: 보기 링크·내보내기·가져오기 버튼 없음", r1.role && r1.vl === true && r1.exp === true && r1.imp === true, JSON.stringify(r1));
  R.close();
  await api("update_slide", { slide_id: all[0].id, fields: { hidden: false } });

  check("페이지 오류 없음", T.errors.length === 0, T.errors.slice(0, 3).join(" | "));
  await T.shot(join(SP, "editor-final.png"));
  T.close();
} catch (e) {
  console.error(e);
  results.push(false);
} finally { chrome.kill(); }
console.log(`\n${results.filter(Boolean).length}/${results.length} 통과 · 화면: ${SP}`);
process.exit(results.every(Boolean) ? 0 : 1);
