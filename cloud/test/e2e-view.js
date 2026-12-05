#!/usr/bin/env bun
// 공개 보기 링크(/v/<토큰>)를 로컬 wrangler dev에서 처음부터 끝까지. 합성 데이터만.
//   bun run cloud/test/e2e-view.js [크롬 경로]   (wrangler dev를 스스로 띄운다 — 포트 8789, 임시 저장 폴더, 하루 한도를 작게)
//
// 로컬에서는 Access가 없으므로(개발 우회) "다른 경로는 로그인이 필요하다"·경로 정규화(/v/_/../../api)는 스테이징에서 curl로 본다(docs/cloud-cutover.md).
// 여기서는 Worker·DO·R2가 실제로 하는 일 — 토큰 판단, 숨긴 장(링크마다 포함/빼기), 미디어·대표 프레임 허용 목록, 취소·만료·한도, 역할, 헤더 —
// 과 보기 화면(헤드리스 크롬: 휴대폰·아이패드·PC 크기) — 전체 장 목록 · 숨김 표시 · 영상은 목록에서 안 틀고 대표 프레임 · 한 장씩 보기 열기/닫기(보던 자리) ·
// 키보드·뒤로 가기·#p= 주소 · 170장 예배의 요청 수(가까운 장만 받는다) — 를 본다. 화면 사진은 끝에 찍힌 폴더에 남는다.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8789);
const CDP = Number(process.env.E2E_CDP_PORT || 9338);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = process.argv[2] || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const PER_LINK = 400;      // 링크 하루 한도(시험용 — 170장 목록을 끝까지 내려도 넘지 않게. 한도 시험은 이 수를 넘겨 본다)
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b) => hex(await crypto.subtle.digest("SHA-256", b));
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-view-"));
const persist = join(work, "wrangler-state");
const shots = join(work, "shots");
mkdirSync(shots, { recursive: true });

// ── 합성 그림(PNG) — 진짜로 그려지는 작은 그림(시드마다 다른 색 → 다른 sha256) ───────────────────────
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function png(seed, w = 320, h = 180) {
  const raw = new Uint8Array((w * 3 + 1) * h);
  const [r0, g0, b0] = [(seed * 67) % 256, (seed * 131 + 40) % 256, (seed * 29 + 90) % 256];
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) {
      const band = ((x >> 5) + (y >> 5) + seed) % 2 ? 40 : 0;
      raw[row + 1 + x * 3] = (r0 + (x * 120) / w + band) & 255;
      raw[row + 2 + x * 3] = (g0 + (y * 120) / h) & 255;
      raw[row + 3 + x * 3] = (b0 + band) & 255;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w); dv.setUint32(4, h); ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// 합성 영상(H.264)과 대표 프레임(JPEG) — ffmpeg가 있으면 진짜로, 없으면 이름만 맞춘 바이트(화면 확인은 대표 프레임까지만 의미)
function media() {
  const mp4 = join(work, "loop.mp4"), jpg = join(work, "poster.jpg");
  const ff = (...a) => Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", ...a]).exitCode === 0;
  const ok = ff("-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4)
    && ff("-ss", "1", "-i", mp4, "-frames:v", "1", "-q:v", "4", jpg);
  if (ok) return { real: true, video: new Uint8Array(readFileSync(mp4)), poster: new Uint8Array(readFileSync(jpg)) };
  return { real: false, video: new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, ...png(901)]), poster: png(902) };
}

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function upload(who, filename, bytes, extra = {}) {
  const c = await api(who, "create_upload", { filename, bytes: bytes.length, sha256: await sha(bytes), ...extra });
  if (c.body.already) return c.body.url;
  if (!c.body.urls) throw new Error(`create_upload ${c.status} ${JSON.stringify(c.body)}`);
  const r = await fetch(new URL(c.body.urls[0], BASE), { method: "PUT", headers: { "content-type": c.body.content_type }, body: bytes });
  if (!r.ok) throw new Error(`PUT ${r.status}`);
  return (await api(who, "finish_upload", { upload_id: c.body.upload_id })).body.url;
}
// 로그인 정보 없이(개발 우회 헤더도 없이) — 보는 사람과 같은 요청
const anon = (path, init = {}) => fetch(BASE + path, { redirect: "manual", ...init });
const tokenOf = (r) => (r.body.url || "").split("/v/")[1] || "";

let wr = null, chrome = null;
async function start() {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", "LYRA_READONLY:0",
    "--var", `LYRA_VIEW_DAILY_LIMIT:${PER_LINK}`, "--var", "LYRA_VIEW_DAILY_TOTAL:20000"];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token" } })).ok) return; } catch {}
    await Bun.sleep(500);
  }
  throw new Error("wrangler dev가 뜨지 않았습니다");
}
async function stop() {
  chrome?.kill();
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  Bun.spawnSync(["pkill", "-f", `persist-to ${persist}`]);
}

// ── 헤드리스 크롬(CDP) ────────────────────────────────────────────────────────
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl); let id = 0; const wait = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() };
}
const DEVICES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
  ipad: { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true },
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
};
let browser = null;
// 새 브라우저 문맥(쿠키·캐시를 나누지 않는 "처음 보는 사람")에서 연다. 요청은 Network 이벤트로 센다.
async function viewer(url, device = "desktop") {
  const ctxId = (await browser.send("Target.createBrowserContext", {})).result.browserContextId;
  const targetId = (await browser.send("Target.createTarget", { url: "about:blank", browserContextId: ctxId })).result.targetId;
  const c = connect(`ws://127.0.0.1:${CDP}/devtools/page/${targetId}`);
  await c.ready;
  const d = DEVICES[device];
  await c.send("Emulation.setDeviceMetricsOverride", d);
  if (d.mobile) await c.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await c.send("Runtime.enable");
  await c.send("Network.enable");
  await c.send("Page.enable");
  const errors = [], reqs = [];
  c.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === "Network.requestWillBeSent") reqs.push(new URL(m.params.request.url).pathname);
  });
  const ev = async (expr) => { const r = await c.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval error"); return r.result?.result?.value; };
  const shot = async (name) => { const r = await c.send("Page.captureScreenshot", { format: "png" }); await Bun.write(join(shots, name), Buffer.from(r.result.data, "base64")); };
  const key = async (k, code = k, vk = 0) => { for (const type of ["keyDown", "keyUp"]) await c.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk }); };
  const click = async (x, y) => { for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); };
  const tap = (x, y) => c.send("Input.synthesizeTapGesture", { x, y, duration: 40, tapCount: 1, gestureSourceType: "touch" });
  const close = async () => { c.close(); await browser.send("Target.disposeBrowserContext", { browserContextId: ctxId }); };
  await c.send("Page.navigate", { url });
  return { ev, shot, key, click, tap, close, errors, reqs, send: c.send };
}
// 화면이 데이터를 받고 목록을 그릴 때까지
const ready = async (V) => {
  for (let i = 0; i < 100; i++) {
    const n = await V.ev(`(() => { const m = document.getElementById('msg'); return document.querySelectorAll('#list .card').length || (m && !m.hidden ? -1 : 0); })()`).catch(() => 0);
    if (n) break;
    await sleep(100);
  }
  await sleep(600);
  return V.ev(`document.querySelectorAll('#list .card').length`);
};
const centerOf = (V, sel) => V.ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
// 통째로 보이나(맨 위 띠 아래 ~ 화면 아래) — 짚어 준 장이 반쯤 걸쳐 있으면 안 된다
const fullyInView = (V, i) => V.ev(`(() => { const r = document.querySelectorAll('#list .card')[${i}].getBoundingClientRect(); const top = document.getElementById('top').getBoundingClientRect().bottom; return r.top >= top - 1 && r.bottom <= innerHeight + 1; })()`);
const inView = (V, i) => V.ev(`(() => { const r = document.querySelectorAll('#list .card')[${i}].getBoundingClientRect(); const top = document.getElementById('top').getBoundingClientRect().bottom; return r.bottom > top && r.top < innerHeight; })()`);

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");

  // ── 합성 예배: 순서 구분 장 · 그림 장 A · 영상 배경 가사 장(대표 프레임) · 숨긴 장(그림 H + 영상 요소) · 다른 예배(그림 C) ─────────
  const A = png(1), H = png(2), C = png(3);
  const M = media();
  const [uA, uH, uC] = [await upload(ED, "합성A.png", A), await upload(ED, "합성H.png", H), await upload(ED, "합성C.png", C)];
  const uV = await upload(ED, "합성 배경.mp4", M.video, { codec: "avc1.64001e" });
  const uP = await upload(ED, "poster.jpg", M.poster, { poster_for: uV });
  const shaV = uV.slice("/uploads/".length, "/uploads/".length + 64);
  check("합성 영상 + 대표 프레임 올리기", /^\/uploads\/[0-9a-f]{64}\.mp4$/.test(uV) && uP === `/uploads/posters/${shaV}.jpg`, `${M.real ? "ffmpeg 영상" : "가짜 바이트"} · ${uP}`);
  const S = (await api(ED, "create_service", { title: "합성 보기 예배", date: "2030-03-03", worship_part: "1부" })).body.service_id;
  const img = (url) => [{ type: "image", url, x: 0, y: 0, w: 1, h: 1 }];
  const txt = (text, extra = {}) => ({ type: "text", text, x: 0.1, y: 0.38, w: 0.8, h: 0.24, size: 5, ...extra });
  const s0 = (await api(ED, "add_slide", { service_id: S, elements: [txt("예배로 부름", { bind: "label", size: 6 })] })).body.slide_id;
  const s1 = (await api(ED, "add_slide", { service_id: S, elements: img(uA) })).body.slide_id;
  const s2 = (await api(ED, "add_slide", { service_id: S, background: { type: "video", url: uV }, elements: [txt("합성 가사 한 줄\n둘째 줄")] })).body.slide_id;
  const s3 = (await api(ED, "add_slide", { service_id: S, elements: [...img(uH), { type: "video", url: uV, x: 0.55, y: 0.55, w: 0.4, h: 0.4 }, txt("숨긴 합성 장", { y: 0.1, h: 0.2 })] })).body.slide_id;
  await api(ED, "update_slide", { slide_id: s3, fields: { hidden: true } });
  const s4 = (await api(ED, "add_slide", { service_id: S, elements: [txt("말씀", { bind: "label", size: 6 })] })).body.slide_id;
  for (const t of ["합성 본문 첫째", "합성 본문 둘째", "합성 본문 셋째"]) await api(ED, "add_slide", { service_id: S, background: { type: "video", url: uV }, elements: [txt(t, { size: 4 })] });
  const T = (await api(ED, "create_service", { title: "합성 다른 예배", date: "2030-03-10", worship_part: "1부" })).body.service_id;
  await api(ED, "add_slide", { service_id: T, elements: img(uC) });
  const NS = 8;
  check("합성 예배·첨부 준비", S && T && s0 && s1 && s2 && s3 && s4 && /^\/uploads\/[0-9a-f]{64}\.png$/.test(uA));

  // ── 역할: 편집자·관리자만 ───────────────────────────────────────────────────────
  const rv = await api(RV, "create_view_link", { service_id: S });
  check("검토자는 못 만든다(403 FORBIDDEN)", rv.status === 403 && rv.body.code === "FORBIDDEN", `${rv.status} ${rv.body.code}`);
  const bot = await api(BOT, "create_view_link", { service_id: S });
  check("자동화 봇도 못 만든다(403)", bot.status === 403 && bot.body.code === "FORBIDDEN", `${bot.status} ${bot.body.code}`);
  check("검토자는 목록도 못 본다", (await api(RV, "list_view_links", {})).status === 403);
  const mk = await api(ED, "create_view_link", { service_id: S });
  const url = mk.body.url || "";
  const token = tokenOf(mk);
  check("편집자가 만든다 → 같은 호스트의 /v/<43자> · 숨긴 장 포함(새 링크 기본)", mk.status === 200 && url.startsWith(`${BASE}/v/`) && /^[A-Za-z0-9_-]{43}$/.test(token) && mk.body.include_hidden === true,
    `${mk.status} · 만료 ${mk.body.expires_at} · include_hidden ${mk.body.include_hidden}`);
  // 시험 예배는 먼 날짜(2030) — 기본 만료는 예배일 + 14일이지만 오늘 + 365일을 넘지 않는다
  const capKst = new Date(Date.parse(`${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)}T23:59:59+09:00`) + 365 * 86400_000).toISOString();
  check("기본 만료 = 예배일 + 14일, 최대 오늘 + 365일(KST 그날 끝)", mk.body.expires_at === capKst, mk.body.expires_at);
  const out = await api(ED, "create_view_link", { service_id: S, include_hidden: false });
  const outTok = tokenOf(out);
  check("밖에 보낼 링크: 숨긴 장 빼고 만들기(include_hidden:false)", out.status === 200 && out.body.include_hidden === false);
  check("include_hidden이 참/거짓이 아니면 거절(400)", (await api(ED, "create_view_link", { service_id: S, include_hidden: "no" })).status === 400);
  const adm = await api(AD, "create_view_link", { service_id: T });
  check("관리자도 만든다", adm.status === 200);
  const list = await api(ED, "list_view_links", { service_id: S });
  check("목록에 토큰·해시가 없다(끝 4자만) · 숨긴 장 포함 여부가 보인다", list.status === 200 && list.body.links.length === 2 && !JSON.stringify(list.body).includes(token) &&
    list.body.links.some((l) => l.hint === token.slice(-4) && l.created_by === ED && l.include_hidden === true) && list.body.links.some((l) => l.id === out.body.id && l.include_hidden === false),
    JSON.stringify(list.body.limits));

  // ── 로그인 없이 열기 ──────────────────────────────────────────────────────────
  const page = await anon(`/v/${token}`);
  const html = await page.text();
  check("/v/<토큰> = 보기 화면(로그인 없이 200)", page.status === 200 && /\/v\/_\/viewer\.js/.test(html), String(page.status));
  check("noindex(헤더 + meta) · no-referrer · CSP · 프레임 금지 · 캐시 안 함",
    /noindex/.test(page.headers.get("x-robots-tag")) && /noindex/.test(html) && page.headers.get("referrer-policy") === "no-referrer" &&
    /default-src 'self'/.test(page.headers.get("content-security-policy") || "") && page.headers.get("x-frame-options") === "DENY" && page.headers.get("cache-control") === "no-store");
  for (const f of ["/v/_/viewer.js", "/v/_/viewer.css", "/v/_/layer-renderer.js", "/v/_/api.js", "/v/_/themes/dark-blue.json", "/v/_/fonts/fonts.css"]) {
    const r = await anon(f);
    check(`정적 ${f}`, r.status === 200, String(r.status));
  }
  const d = await anon(`/v/${token}/data`);
  const data = await d.json().catch(() => ({}));
  const hidAt = data.slides?.findIndex((s) => s.id === s3);
  check("/data(포함 링크) = 모든 장 · 숨긴 장에 hidden 표시", d.status === 200 && data.title === "합성 보기 예배" && data.slides?.length === NS && data.include_hidden === true &&
    data.slides[hidAt]?.hidden === true && data.slides.filter((s) => s.hidden).length === 1, `${data.slides?.length}장 · 숨김 ${hidAt + 1}번째`);
  check("/data에 대표 프레임이 있는 영상 목록(posters)", Array.isArray(data.posters) && data.posters.length === 1 && data.posters[0] === shaV);
  const raw = JSON.stringify(data);
  check("/data에 편집자 이메일·rev·updated_by·트랙이 없다", !raw.includes("example.org") && !/"rev"|updated_by|"tracks"/.test(raw));
  check("/data noindex · 캐시 안 함", /noindex/.test(d.headers.get("x-robots-tag")) && d.headers.get("cache-control") === "no-store");
  const dOut = await (await anon(`/v/${outTok}/data`)).json();
  check("/data(빼는 링크) = 숨긴 장 빠짐 · hidden 표시 없음", dOut.slides?.length === NS - 1 && !dOut.slides.some((s) => s.id === s3 || s.hidden) && dOut.include_hidden === false, `${dOut.slides?.length}장`);
  const nameA = uA.slice("/uploads/".length), nameH = uH.slice("/uploads/".length), nameC = uC.slice("/uploads/".length), nameV = uV.slice("/uploads/".length);
  const mA = await anon(`/v/${token}/m/${nameA}`);
  const bA = new Uint8Array(await mA.arrayBuffer());
  check("/m/<그 예배 파일> = 원본(sha256)", mA.status === 200 && (await sha(bA)) === (await sha(A)) && /private/.test(mA.headers.get("cache-control")), mA.headers.get("cache-control"));
  const rg = await anon(`/v/${token}/m/${nameA}`, { headers: { range: "bytes=0-7" } });
  check("/m Range(영상 넘기기)", rg.status === 206 && (await rg.arrayBuffer()).byteLength === 8, String(rg.status));
  const pv = await anon(`/v/${token}/p/${shaV}.jpg`);
  const pvb = new Uint8Array(await pv.arrayBuffer());
  check("/p/<영상 sha256>.jpg = 대표 프레임(원본 그대로 · image/jpeg)", pv.status === 200 && (await sha(pvb)) === (await sha(M.poster)) && /image\/jpeg/.test(pv.headers.get("content-type") || ""), pv.headers.get("content-type"));
  check("숨긴 장의 파일: 포함 링크 200 · 빼는 링크 404", (await anon(`/v/${token}/m/${nameH}`)).status === 200 && (await anon(`/v/${outTok}/m/${nameH}`)).status === 404);
  check("다른 예배의 파일은 404(두 링크 모두)", (await anon(`/v/${token}/m/${nameC}`)).status === 404 && (await anon(`/v/${outTok}/m/${nameC}`)).status === 404);
  const shaA = nameA.slice(0, 64), shaC = nameC.slice(0, 64);
  check("대표 프레임 없는 파일·다른 예배 것은 /p/ 404", (await anon(`/v/${token}/p/${shaA}.jpg`)).status === 404 && (await anon(`/v/${token}/p/${shaC}.jpg`)).status === 404);
  const adminLinkToken = tokenOf(adm);
  check("다른 링크로는 그 예배 파일만(C는 됨, A·영상 대표 프레임은 404)", (await anon(`/v/${adminLinkToken}/m/${nameC}`)).status === 200 && (await anon(`/v/${adminLinkToken}/m/${nameA}`)).status === 404 &&
    (await anon(`/v/${adminLinkToken}/p/${shaV}.jpg`)).status === 404);

  // ── 이상한 요청 ───────────────────────────────────────────────────────────────
  const weird = [
    [`/v/${token}/data/x`, 404], [`/v/${token}/m/${nameA}/x`, 404], [`/v/${token}/m/%2e%2e%2fworship.db`, 404], [`/v/${token}/m/..%2F..%2Fapi%2Ftools`, 404],
    [`/v/${token}/m/${nameA.toUpperCase()}`, 404], [`/v/${token.slice(0, 42)}`, 404], [`/v/${token}x/data`, 404], [`/v/${"A".repeat(43)}/data`, 404],
    [`/v/${token}/p/${shaV}.png`, 404], [`/v/${token}/p/${shaV}`, 404], [`/v/${token}/m/posters/${shaV}.jpg`, 404], [`/v/${token}/p/..%2F${shaV}.jpg`, 404],
    ["/v/", 404],
  ];
  for (const [p, want] of weird) {
    const r = await anon(p);
    const label = p.replace(token, "<t>").replace(token.slice(0, 42), "<t 42자>").replace(nameA.toUpperCase(), "<A 대문자>").replace(nameA, "<A>").replaceAll(shaV, "<V>");
    check(`${label} → ${want}`, r.status === want, String(r.status));
  }
  check("POST /v/<t>/data → 405", (await anon(`/v/${token}/data`, { method: "POST" })).status === 405);
  check("밖에서 /_view/data(DO 내부 경로)는 없다", (await anon("/_view/data", { method: "POST", headers: { "x-lyra-view": "1", "content-type": "application/json" }, body: JSON.stringify({ h: "0".repeat(64) }) })).status === 404);

  // ── 내용이 바뀌면 바로 ──────────────────────────────────────────────────────────
  await api(ED, "update_slide", { slide_id: s1, fields: { hidden: true } });
  const d2 = await (await anon(`/v/${outTok}/data`)).json();
  const d2in = await (await anon(`/v/${token}/data`)).json();
  check("장을 숨기면 다음 요청부터: 빼는 링크는 빠지고(그 장의 파일도 404) · 포함 링크는 숨김 표시", d2.slides?.length === NS - 2 && (await anon(`/v/${outTok}/m/${nameA}`)).status === 404 &&
    d2in.slides?.find((s) => s.id === s1)?.hidden === true && (await anon(`/v/${token}/m/${nameA}`)).status === 200, `${d2.slides?.length}장`);
  await api(ED, "update_slide", { slide_id: s1, fields: { hidden: false } });

  // ── 숨긴 장 켜고 끄기(링크 고치기) ─────────────────────────────────────────────────
  check("검토자는 고치지 못한다", (await api(RV, "update_view_link", { link_id: out.body.id, include_hidden: true })).status === 403);
  const on = await api(ED, "update_view_link", { link_id: out.body.id, include_hidden: true });
  const dOn = await (await anon(`/v/${outTok}/data`)).json();
  check("update_view_link include_hidden:true → 바로 숨긴 장이 보이고 그 파일도 열린다(만료일 그대로)", on.status === 200 && on.body.include_hidden === true && on.body.expires_at === out.body.expires_at &&
    dOn.slides?.length === NS && (await anon(`/v/${outTok}/m/${nameH}`)).status === 200);
  await api(ED, "update_view_link", { link_id: out.body.id, include_hidden: false });
  check("다시 끄면 바로 빠진다", (await (await anon(`/v/${outTok}/data`)).json()).slides?.length === NS - 1 && (await anon(`/v/${outTok}/m/${nameH}`)).status === 404);
  check("바꿀 것이 없으면 거절(400)", (await api(ED, "update_view_link", { link_id: out.body.id })).status === 400);

  // ── 보기 화면(헤드리스 크롬) ──────────────────────────────────────────────────────
  chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${work}/profile`, "--no-first-run", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
  let ver; for (let i = 0; i < 40; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); break; } catch { await sleep(250); } }
  if (!ver) throw new Error(`크롬이 뜨지 않았습니다: ${CHROME}`);
  browser = connect(ver.webSocketDebuggerUrl);
  await browser.ready;

  for (const dev of ["phone", "ipad", "desktop"]) {
    const V = await viewer(url, dev);
    const n = await ready(V);
    const st = await V.ev(`({ cards: document.querySelectorAll('#list .card').length, hid: document.querySelectorAll('#list .card.is-hidden').length, hidTag: document.querySelector('#list .card.is-hidden .tag.hid')?.textContent,
      secs: [...document.querySelectorAll('#list .sec .sec-t')].map(x => x.textContent), cols: getComputedStyle(document.getElementById('list')).gridTemplateColumns.split(' ').length,
      single: document.getElementById('single').hidden, videos: document.querySelectorAll('#list video').length, posters: [...document.querySelectorAll('#list .layer-bg')].filter(b => b.style.backgroundImage.includes('/p/')).length,
      vidTag: document.querySelectorAll('#list .tag.vid').length, sub: document.getElementById('sub').textContent, title: document.getElementById('title').textContent,
      hscroll: document.documentElement.scrollWidth > innerWidth, robots: document.querySelector('meta[name=robots]')?.content })`);
    check(`[${dev}] 전체 장 목록 ${NS}장 · 숨긴 장 1(숨김 표시) · 순서 제목 · 가로 넘침 없음`, n === NS && st.cards === NS && st.hid === 1 && st.hidTag === "숨김" &&
      st.secs.join("|") === "예배로 부름|말씀" && st.single === true && !st.hscroll && /noindex/.test(st.robots || ""), `${st.cols}열 · ${st.sub}`);
    check(`[${dev}] 목록에서 영상은 틀지 않는다(<video> 0) · 대표 프레임으로 그린다 · ▶ 영상 표시`, st.videos === 0 && st.posters >= 1 && st.vidTag === 5, `대표 프레임 ${st.posters} · 표시 ${st.vidTag}`);
    await V.shot(`${dev}-list.png`);
    if (dev === "phone") check("[phone] 1열(읽을 수 있는 크기)", st.cols === 1);
    if (dev === "ipad") check("[ipad] 2열", st.cols === 2, `${st.cols}열`);
    if (dev === "desktop") check("[desktop] 3열 이상", st.cols >= 3, `${st.cols}열`);

    // 숨긴 장을 눌러 크게 → 숨김 표시 · 영상 요소는 여기서만
    const hidCard = `#list .card:nth-of-type(${hidAt + 1}) .frame`;
    const [hx, hy] = await V.ev(`(() => { const f = document.querySelectorAll('#list .card')[${hidAt}].querySelector('.frame'); f.scrollIntoView({ block: 'center' }); const r = f.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
    const y0 = await V.ev(`scrollY`);
    if (dev === "desktop") await V.click(hx, hy); else await V.tap(hx, hy);
    await sleep(900);
    const s1v = await V.ev(`({ open: !document.getElementById('single').hidden, count: document.getElementById('count').textContent, badge: !document.getElementById('hid-badge').hidden, hash: location.hash,
      vids: document.querySelectorAll('#deck video').length, lock: document.documentElement.classList.contains('lock') })`);
    check(`[${dev}] 장을 누르면 한 장씩 보기(그 장) · 숨긴 장 표시 · 영상은 여기서 재생 · #p=`, s1v.open && s1v.count === `${hidAt + 1} / ${NS}` && s1v.badge && s1v.vids === 1 && s1v.hash === `#p=${hidAt + 1}` && s1v.lock,
      `${s1v.count} · ${s1v.hash} · video ${s1v.vids}`);
    await V.shot(`${dev}-single-hidden.png`);
    // 그대로 닫으면(Esc) 보던 자리 그대로
    await V.key("Escape", "Escape", 27);
    await sleep(500);
    const back1 = await V.ev(`({ open: !document.getElementById('single').hidden, y: scrollY, hash: location.hash, vids: document.querySelectorAll('video').length })`);
    check(`[${dev}] Esc로 닫으면 목록의 보던 자리 그대로 · 영상 멈춤(없앰) · 주소에서 #p= 사라짐`, !back1.open && Math.abs(back1.y - y0) < 2 && back1.hash === "" && back1.vids === 0, `y ${y0} → ${back1.y}`);
    // 다시 열어 넘긴 뒤 ☰로 닫으면 넘긴 장이 보인다
    if (dev === "desktop") await V.click(hx, hy); else await V.tap(hx, hy);
    await sleep(700);
    await V.key("ArrowRight", "ArrowRight", 39); await sleep(300);
    await V.key("ArrowRight", "ArrowRight", 39); await sleep(500);
    const c2 = await V.ev(`document.getElementById('count').textContent`);
    if (dev === "desktop") await V.click(...(await centerOf(V, "#back"))); else await V.tap(...(await centerOf(V, "#back")));
    await sleep(700);
    const back2 = await V.ev(`({ open: !document.getElementById('single').hidden, hash: location.hash, flash: document.querySelectorAll('#list .card.flash').length })`);
    const seen = await fullyInView(V, hidAt + 2);
    check(`[${dev}] 넘긴 뒤 ☰로 닫으면 마지막 본 장이 목록에 통째로 보인다(짚어 줌)`, c2 === `${hidAt + 3} / ${NS}` && !back2.open && back2.hash === "" && seen && back2.flash === 1, `${c2} · 보임 ${seen}`);
    await V.shot(`${dev}-list-back.png`);
    check(`[${dev}] 보기 화면이 부른 주소는 전부 /v/…(도구·WebSocket·/uploads 없음) · 오류 없음`, V.reqs.every((u) => u.startsWith("/v/")) && V.errors.length === 0,
      V.errors.slice(0, 2).join(" | ") || V.reqs.filter((u) => !u.startsWith("/v/")).join(",") || `${V.reqs.length}개`);
    await V.close();
  }

  // 키보드 · 뒤로 가기 · #p= 주소 · 작게 보기(PC)
  {
    const V = await viewer(`${url}#p=3`, "desktop");
    await ready(V);
    const p3 = await V.ev(`({ open: !document.getElementById('single').hidden, count: document.getElementById('count').textContent })`);
    check("예전 주소 #p=3 → 그 장을 크게 연다", p3.open && p3.count === `3 / ${NS}`, p3.count);
    await V.click(...(await centerOf(V, "#back")));
    await sleep(600);
    check("#p=로 열린 장을 닫으면 목록의 그 장으로", !(await V.ev(`!document.getElementById('single').hidden`)) && (await inView(V, 2)));
    await V.ev(`scrollTo(0, 0), true`);
    // 닫은 뒤 포커스는 방금 본 장(3)에 남는다 — 화면에 보이면 Enter = 그 장
    await V.key("Enter", "Enter", 13);
    await sleep(600);
    const f1 = await V.ev(`({ open: !document.getElementById('single').hidden, count: document.getElementById('count').textContent })`);
    await V.ev(`history.back(), true`);
    await sleep(600);
    check("목록에서 Enter → 포커스가 있는(보이는) 장을 크게", f1.open && f1.count === `3 / ${NS}`, f1.count);
    await V.ev(`document.activeElement?.blur(), scrollTo(0, 0), true`);
    await V.key("Enter", "Enter", 13);
    await sleep(600);
    const e1 = await V.ev(`({ open: !document.getElementById('single').hidden, count: document.getElementById('count').textContent, hash: location.hash })`);
    await V.ev(`history.back(), true`);
    await sleep(600);
    const e2 = await V.ev(`({ open: !document.getElementById('single').hidden, hash: location.hash })`);
    check("포커스 없이 Enter → 맨 위 장을 크게 · 브라우저 뒤로 가기 → 목록으로", e1.open && e1.count === `1 / ${NS}` && e1.hash === "#p=1" && !e2.open && e2.hash === "", `${e1.count} → ${e2.open ? "열림" : "닫힘"}`);
    await V.click(...(await centerOf(V, "#jump-btn")));
    await sleep(300);
    const j = await V.ev(`({ open: !document.getElementById('jump').hidden, rows: [...document.querySelectorAll('#jump-list .j-t')].map(x => x.textContent) })`);
    await V.ev(`[...document.querySelectorAll('#jump-list button')].find(b => b.textContent.includes('말씀')).click(), true`);
    await sleep(400);
    check("바로 가기: 순서 제목 목록 → 누르면 그 순서로", j.open && j.rows.join("|") === "예배로 부름|말씀" && (await V.ev(`document.getElementById('jump').hidden`)) && (await inView(V, 4)), j.rows.join("|"));
    await V.ev(`document.getElementById('jump-btn').click(), document.getElementById('jump-no').value = '7', document.getElementById('jump-go').click(), true`);
    await sleep(400);
    check("바로 가기: 장 번호로", await inView(V, 6));
    await V.click(...(await centerOf(V, "#size-btn")));
    await sleep(400);
    const dense = await V.ev(`({ on: document.body.classList.contains('dense'), cols: getComputedStyle(document.getElementById('list')).gridTemplateColumns.split(' ').length, saved: localStorage.getItem('lyra-view-dense') })`);
    check("⊞ 작게 보기 → 열이 늘어난다 · 이 기기에 기억", dense.on && dense.cols >= 5 && dense.saved === "1", `${dense.cols}열`);
    await V.shot("desktop-dense.png");
    await V.close();
  }

  // 빼는 링크 화면: 숨긴 장이 없다
  {
    const V = await viewer(`${BASE}/v/${outTok}`, "phone");
    const n = await ready(V);
    const st = await V.ev(`({ hid: document.querySelectorAll('#list .card.is-hidden').length, sub: document.getElementById('sub').textContent })`);
    check("[phone] 빼는 링크 = 숨긴 장 없이 목록", n === NS - 1 && st.hid === 0 && !/숨긴/.test(st.sub), st.sub);
    await V.close();
  }

  // ── 170장 예배: 목록은 가까운 장만 받는다(요청 수) ────────────────────────────────────
  {
    const BIG = 170;
    const B = (await api(ED, "create_service", { title: "합성 170장", date: "2030-04-07", worship_part: "1부" })).body.service_id;
    const names = [];
    for (let i = 0; i < BIG; i++) {
      const u = await upload(ED, `big${i}.png`, png(1000 + i, 160, 90));
      names.push(u);
      const els = i % 10 === 0 ? [txt(`합성 순서 ${i / 10 + 1}`, { bind: "label", size: 6 })] : [...img(u), txt(`${i + 1}`, { y: 0.8, h: 0.15, size: 3 })];
      await api(ED, "add_slide", { service_id: B, elements: els, ...(i % 10 === 5 ? { background: { type: "video", url: uV } } : {}) });
    }
    const imgsTotal = BIG - BIG / 10;
    const bl = await api(ED, "create_view_link", { service_id: B });
    const V = await viewer(bl.body.url, "desktop");
    const n = await ready(V);
    const count = () => ({ data: V.reqs.filter((u) => u.endsWith("/data")).length, m: V.reqs.filter((u) => /\/m\//.test(u)).length, p: V.reqs.filter((u) => /\/p\//.test(u)).length,
      page: V.reqs.filter((u) => /^\/v\/[A-Za-z0-9_-]{43}\/?$/.test(u)).length });
    const first = count();
    check(`170장 목록: 처음 열 때 데이터 1번 + 가까운 장의 파일만`, n === BIG && first.data === 1 && first.m > 0 && first.m < 60, `화면 ${first.page} · data ${first.data} · 그림 ${first.m}/${imgsTotal} · 대표 프레임 ${first.p}`);
    // 끝까지 내리기(사람처럼 한 화면씩)
    for (let i = 0; i < 400; i++) {
      const atEnd = await V.ev(`(() => { scrollBy(0, innerHeight * 0.9); return innerHeight + scrollY >= document.documentElement.scrollHeight - 2; })()`);
      await sleep(60);
      if (atEnd) break;
    }
    await sleep(800);
    const all = count();
    const painted = await V.ev(`document.querySelectorAll('#list .frame > .slide-layers').length`);
    check("끝까지 내리면 그림마다 한 번씩(같은 영상 대표 프레임은 한 번) · 멀어진 장은 지운다(메모리)", all.m === imgsTotal && all.p === 1 && all.data === 1 && painted < BIG / 2,
      `그림 ${all.m}/${imgsTotal} · 대표 프레임 ${all.p} · 그려 둔 장 ${painted}/${BIG}`);
    await V.ev(`scrollTo(0, 0), true`);
    await sleep(800);
    const again = count();
    check("다시 위로 올라가도 새 요청이 없다(브라우저 캐시 — 다시 그리기만)", again.m === all.m && again.p === all.p, `그림 ${again.m}`);
    check("170장 목록 오류 없음", V.errors.length === 0, V.errors.slice(0, 2).join(" | "));
    await V.shot("desktop-170-top.png");
    console.log(`   170장 목록 요청: 화면 1 + data 1 + 그림 ${all.m} + 대표 프레임 ${all.p} = ${1 + 1 + all.m + all.p} (Worker) · DO = ${1 + all.m + all.p}`);
    await V.close();
  }

  // ── 취소 ──────────────────────────────────────────────────────────────────────
  const linkId = mk.body.id;
  const Vr = await viewer(url, "phone");
  await ready(Vr);
  check("검토자는 취소 못 한다", (await api(RV, "revoke_view_link", { link_id: linkId })).status === 403);
  const rvk = await api(ED, "revoke_view_link", { link_id: linkId });
  const after = await anon(`/v/${token}/data`);
  const afterBody = await after.json().catch(() => ({}));
  check("취소 → 바로 410 REVOKED(data·파일·대표 프레임)", rvk.status === 200 && after.status === 410 && afterBody.code === "REVOKED" && (await anon(`/v/${token}/m/${nameA}`)).status === 410 &&
    (await anon(`/v/${token}/p/${shaV}.jpg`)).status === 410, `${after.status} ${afterBody.code}`);
  await Vr.ev(`document.dispatchEvent(new Event('visibilitychange')), true`);
  await sleep(1200);
  const closedV = await Vr.ev(`({ msg: document.getElementById('msg').hidden ? '' : document.getElementById('msg').textContent, cards: document.querySelectorAll('#list .card').length })`);
  check("보던 화면도 다시 확인할 때 닫힌다(목록을 지우고 이유)", /취소/.test(closedV.msg) && closedV.cards === 0, closedV.msg.split("\n")[0]);
  await Vr.close();
  const page2 = await anon(`/v/${token}`);
  check("취소한 링크도 화면 껍데기는 열린다(이유는 화면이 /data의 410으로 보여 준다)", page2.status === 200 && /viewer\.js/.test(await page2.text()), String(page2.status));
  check("취소한 링크는 되살릴 수 없다", (await api(ED, "update_view_link", { link_id: linkId, expires_on: "2030-12-31" })).status === 400);

  // ── 만료(시각까지) ─────────────────────────────────────────────────────────────
  const soon = new Date(Date.now() + 8000);
  soon.setMilliseconds(0);
  const ex = await api(ED, "create_view_link", { service_id: S, expires_on: soon.toISOString().replace(".000Z", "Z") });
  const exTok = tokenOf(ex);
  check("만료를 시각으로(예배 끝나는 시각까지)", ex.status === 200 && (await anon(`/v/${exTok}/data`)).status === 200, ex.body.expires_at);
  await Bun.sleep(Math.max(0, soon.getTime() - Date.now()) + 1500);
  const exr = await anon(`/v/${exTok}/data`);
  const exb = await exr.json().catch(() => ({}));
  check("만료 시각이 지나면 410 EXPIRED", exr.status === 410 && exb.code === "EXPIRED", `${exr.status} ${exb.code}`);
  check("만료된 링크는 목록에 expired", (await api(ED, "list_view_links", { service_id: S })).body.links.some((l) => l.id === ex.body.id && l.state === "expired"));

  // ── 하루 한도(링크마다 — 이 시험은 PER_LINK) ──────────────────────────────────────────
  const lim = await api(ED, "create_view_link", { service_id: S });
  const limTok = tokenOf(lim);
  let okN = 0, first429 = null;
  for (let i = 0; i < PER_LINK + 3; i++) {
    const r = await anon(i % 2 ? `/v/${limTok}/data` : `/v/${limTok}/m/${nameA}`);
    if (r.status === 200) { okN++; await r.arrayBuffer(); }
    else if (!first429) first429 = { status: r.status, retry: r.headers.get("retry-after"), body: await r.json().catch(() => ({})) };
    else await r.arrayBuffer();
  }
  check(`링크 하루 한도 ${PER_LINK}회 → 429 + retry-after`, okN === PER_LINK && first429?.status === 429 && first429.body.code === "RATE_LIMITED" && Number(first429.retry) > 0,
    `${okN}회 통과 · ${first429?.status} · retry-after ${first429?.retry}`);
  check("다른 링크는 그대로", (await anon(`/v/${adminLinkToken}/data`)).status === 200);
  const counted = (await api(ED, "list_view_links", { service_id: S })).body.links.find((l) => l.id === lim.body.id);
  check("요청 수가 목록에 남는다(25번마다 저장)", counted?.hits >= 25, `hits ${counted?.hits}`);

  // ── 편집기 쪽 ─────────────────────────────────────────────────────────────────
  const ed = await fetch(`${BASE}/editor/`, { headers: as(ED) });
  const edHtml = await ed.text();
  check("편집기에 보기 링크 창이 있다(숨긴 장 포함 칸)", ed.ok && edHtml.includes('id="viewlink-modal"') && edHtml.includes('id="viewlink-btn"') && edHtml.includes('id="viewlink-hidden"'));
} catch (e) {
  check("예외 없이 끝", false, e.stack || e.message);
} finally {
  await stop();
}
const fail = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - fail}/${results.length} 통과 · 화면 사진: ${shots}`);
process.exit(fail ? 1 : 0);
