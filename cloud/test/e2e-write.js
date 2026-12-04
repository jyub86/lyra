#!/usr/bin/env bun
// 2단계 ② 쓰기 경로(편집기 업로드·가져오기·내보내기)를 로컬 wrangler dev에서 한 번에 확인한다.
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write       # 읽기 전용 끔 + relay 업로드 + 내보내기 우회
//   bun run cloud/migrate/migrate.js members --url http://127.0.0.1:8787 --state <작업 폴더> --file cloud/test/dev-members.json
//   bun run cloud/test/e2e-write.js [http://127.0.0.1:8787] [--big]
// 합성 데이터만 쓴다(실데이터 없음). --big이면 100MiB 멀티파트까지(조각 2개).
// 배포판에는 절대 돌리지 않는다 — 주소가 localhost가 아니면 바로 멈춘다.
import { unzipSync } from "fflate";
import * as zlib from "node:zlib";

const BASE = (process.argv.find((a) => a.startsWith("http")) || "http://127.0.0.1:8787").replace(/\/+$/, "");
const BIG = process.argv.includes("--big");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("로컬 주소에만 돌립니다"); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const ED = "editor@example.org";
async function api(who, tool, args = {}, extra = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who), ...extra }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b) => hex(await crypto.subtle.digest("SHA-256", b));
const rand = (n, seed) => { const b = new Uint8Array(n); let x = seed >>> 0; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; b[i] = x >>> 24; } return b; };
const ms = (t0) => `${Math.round(performance.now() - t0)}ms`;
const RUN = Date.now() % 1e9;   // 실행마다 다른 내용 — 다시 돌려도 "처음 올리기"를 시험한다

// 편집기(client/shared/cloud-media.js)와 같은 순서: create → PUT(들) → finish
async function upload(who, filename, bytes, extra = {}, { crc = true } = {}) {
  const c = await api(who, "create_upload", { filename, bytes: bytes.length, sha256: await sha(bytes), ...(crc ? { crc32: zlib.crc32(bytes) } : {}), ...extra });
  if (c.status !== 200) return { create: c };
  if (c.body.already) return { create: c, url: c.body.url, already: true };
  const parts = [];
  for (let i = 0; i < c.body.urls.length; i++) {
    const part = c.body.multipart ? bytes.subarray(i * c.body.part_size, (i + 1) * c.body.part_size) : bytes;
    const r = await fetch(new URL(c.body.urls[i], BASE), { method: "PUT", headers: c.body.multipart ? {} : { "content-type": c.body.content_type }, body: part });
    if (!r.ok) return { create: c, put: r.status, putBody: await r.text() };
    if (c.body.multipart) parts.push({ part: i + 1, etag: r.headers.get("etag") });
  }
  const f = await api(who, "finish_upload", { upload_id: c.body.upload_id, ...(parts.length ? { parts } : {}) });
  return { create: c, finish: f, url: f.body.url };
}

// ── 0. 쓰기 모드 ────────────────────────────────────────────────────────────────
const who = await api(ED, "whoami");
check("whoami(편집자) = 쓰기 가능·클라우드", who.body.readonly === false && who.body.local === false && who.body.role === "editor", JSON.stringify({ readonly: who.body.readonly }));
const svc = await api(ED, "create_service", { title: "합성 예배", date: "2030-02-03", worship_part: "1부" });
check("create_service", svc.status === 200 && svc.body.service_id, String(svc.status));
const S = svc.body.service_id;

// ── 1. 한 번에 올리기(relay) · 같은 파일은 한 번만 · R2가 sha256 확인 ──────────────────
const img = rand(200_000, RUN + 1);
let t0 = performance.now();
const u1 = await upload(ED, "합성-배경.png", img);
check("업로드(단일 PUT) → finish → /uploads/<sha256>.png", u1.url === `/uploads/${await sha(img)}.png` && u1.finish?.body.verified === "sha256", `${u1.finish?.body.verified} · ${ms(t0)}`);
const g1 = await fetch(BASE + u1.url, { headers: as(ED) });
const g1b = new Uint8Array(await g1.arrayBuffer());
check("올린 파일을 그대로 서빙(immutable)", g1.ok && g1b.length === img.length && (await sha(g1b)) === (await sha(img)) && /immutable/.test(g1.headers.get("cache-control")), g1.headers.get("content-type"));
const u1b = await upload(ED, "다른이름.png", img);
check("같은 내용 다시 → already(올리지 않음)", u1b.already === true && u1b.url === u1.url);
const rg = await fetch(BASE + u1.url, { headers: { ...as(ED), range: "bytes=10-19" } });
check("Range 206", rg.status === 206 && (await rg.arrayBuffer()).byteLength === 10, rg.headers.get("content-range"));

// ── 2. relay 위조·크기 틀림 · 역할 ───────────────────────────────────────────────
const c2 = await api(ED, "create_upload", { filename: "x.mp3", bytes: 100, sha256: "a".repeat(64) });
const bad = new URL(c2.body.urls[0], BASE); bad.searchParams.set("sig", "0".repeat(64));
check("relay 서명 위조 → 403", (await fetch(bad, { method: "PUT", body: new Uint8Array(100) })).status === 403);
const wrong = await fetch(new URL(c2.body.urls[0], BASE), { method: "PUT", headers: { "content-type": "audio/mpeg" }, body: new Uint8Array(99) });
check("relay 크기 다름 → 400", wrong.status === 400, String(wrong.status));
const shaBad = await fetch(new URL(c2.body.urls[0], BASE), { method: "PUT", headers: { "content-type": "audio/mpeg" }, body: new Uint8Array(100) });
check("relay sha256 다름 → R2가 거절", shaBad.status >= 400, String(shaBad.status));
await api(ED, "cancel_upload", { upload_id: c2.body.upload_id });
const rv = await api("reviewer@example.org", "create_upload", { filename: "x.png", bytes: 1, sha256: "a".repeat(64) });
check("검토자는 올리기 불가(FORBIDDEN)", rv.status === 403 && rv.body.code === "FORBIDDEN", `${rv.status} ${rv.body.code}`);
const ex = await api(ED, "create_upload", { filename: "x.exe", bytes: 1, sha256: "a".repeat(64) });
check("형식 거절(.exe)", ex.status === 400 && ex.body.code === "INVALID_INPUT");

// ── 3. 영상 + 대표 프레임 ───────────────────────────────────────────────────────
const vid = rand(300_000, RUN + 2);
const uv = await upload(ED, "합성-루프.mp4", vid, { duration: 8.5, width: 1920, height: 1080, codec: "h264" }, { crc: false });   // CRC는 알람이 채우게
const jpg = rand(20_000, RUN + 3);
const up = await upload(ED, "poster.jpg", jpg, { poster_for: uv.url });
const shaV = (await sha(vid));
check("대표 프레임 → /uploads/posters/<영상 sha>.jpg", up.url === `/uploads/posters/${shaV}.jpg`, up.url);
const gp = await api(ED, "get_video_poster", { url: uv.url });
check("get_video_poster = 올린 대표 프레임", gp.body.url === up.url, gp.body.url);
const gpi = await fetch(BASE + up.url, { headers: as(ED) });
check("대표 프레임 서빙(image/jpeg)", gpi.ok && gpi.headers.get("content-type") === "image/jpeg");

// ── 4. 이미지 슬라이드 · 배경 ────────────────────────────────────────────────────
const ai = await api(ED, "add_image_slides", { service_id: S, urls: [u1.url, u1.url] });
check("add_image_slides(2장)", ai.status === 200 && ai.body.slide_ids?.length === 2);
const as1 = await api(ED, "add_slide", { service_id: S, background: { type: "video", url: uv.url, loop: true, muted: true }, elements: [{ type: "text", text: "합성 가사", x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 5 }] });
check("영상 배경 슬라이드", as1.status === 200);

// ── 5. .lyra 스트리밍(첨부 CRC가 없으면 알람이 채울 때까지 409) ─────────────────────────
async function pkg(include = true) {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(`${BASE}/api/export/package`, { method: "POST", headers: { "content-type": "application/json", ...as(ED) }, body: JSON.stringify({ service_id: S, include_assets: include }) });
    if (r.status !== 409) return { r, waited: i };
    await Bun.sleep(500);
  }
  return { r: null, waited: 40 };
}
t0 = performance.now();
const { r: pr, waited } = await pkg(true);
const zip = new Uint8Array(await pr.arrayBuffer());
check(".lyra 내려받기(content-length = 실제 길이)", pr.ok && Number(pr.headers.get("content-length")) === zip.length, `${zip.length}B · 409 ${waited}번 · ${ms(t0)} · 첨부 ${pr.headers.get("x-lyra-assets")}`);
let files = {};
try { files = unzipSync(zip); } catch (e) { check("zip 풀기", false, e.message); }
const sj = files["service.json"] ? JSON.parse(new TextDecoder().decode(files["service.json"])) : {};
check(".lyra = service.json + 첨부(R2 키 이름) · 내용 같음",
  sj.format === "worship-service/v2" && sj.slides?.length === 3 &&
  (await sha(files[`assets/${shaV}.mp4`] || new Uint8Array())) === shaV &&
  (await sha(files[`assets/${u1.url.slice(9)}`] || new Uint8Array())) === u1.url.slice(9, 73),
  Object.keys(files).join(", ").replace(/[0-9a-f]{64}/g, "<sha>"));
check("파일명 = 날짜_부_제목.lyra", /2030-02-03_1부_합성_예배\.lyra/.test(decodeURIComponent(pr.headers.get("content-disposition"))));
const { r: pr2 } = await pkg(false);
const z2 = unzipSync(new Uint8Array(await pr2.arrayBuffer()));
check("참조만 = service.json 하나 · asset_refs에 sha256", Object.keys(z2).length === 1 && JSON.parse(new TextDecoder().decode(z2["service.json"])).asset_refs.every((r) => /^[0-9a-f]{64}$/.test(r.sha256)), /_참조만/.test(decodeURIComponent(pr2.headers.get("content-disposition"))) ? "_참조만" : "?");

// ── 6. 가져오기(편집기와 같은 길: 첨부는 올리고 url_map으로) ───────────────────────────
const old = "/uploads/01OLDULIDNAME.mp4";
const payload = { ...sj, title: "가져온 합성", slides: sj.slides.map((s) => ({ ...s, background: s.background?.type === "video" ? { ...s.background, url: old } : s.background })) };
const re = await upload(ED, "01OLDULIDNAME.mp4", files[`assets/${shaV}.mp4`]);
const im = await api(ED, "import_service", { payload, url_map: { [old]: re.url } });
const got = await api(ED, "get_service", { service_id: im.body.service_id });
check("import_service + url_map(이미 있는 파일 → already)", re.already === true && got.body.slides?.[2]?.background?.url === uv.url, `${got.body.slides?.length}장`);

// ── 7. PDF 내보내기(Browser Run — wrangler dev는 이 컴퓨터의 크롬) ──────────────────────
t0 = performance.now();
const pdfRes = await fetch(`${BASE}/api/export/pdf`, { method: "POST", headers: { "content-type": "application/json", ...as(ED) }, body: JSON.stringify({ service_id: S }) });
const pdf = new Uint8Array(await pdfRes.arrayBuffer());
let pages = 0;
if (pdfRes.ok) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pages = (await getDocument({ data: pdf.slice(), isEvalSupported: false }).promise).numPages;
}
check("PDF 내보내기 = 슬라이드 수만큼 쪽", pdfRes.ok && pdfRes.headers.get("content-type") === "application/pdf" && pages === 3,
  `${pdfRes.status} · ${pages}쪽 · ${(pdf.length / 1024).toFixed(0)}KB · 전체 ${ms(t0)} · 브라우저 ${pdfRes.headers.get("x-lyra-browser-ms") || "?"}ms`);
if (!pdfRes.ok) console.log("   ", new TextDecoder().decode(pdf).slice(0, 300));

// ── 8. 내보내기 주체(Browser Run의 신원)는 토큰의 예배 하나만 ──────────────────────────
const noTok = await api("export-render", "get_service", { service_id: S });
check("내보내기 주체: 토큰 없으면 403", noTok.status === 403, String(noTok.status));
const fake = await api("export-render", "get_service", { service_id: S }, { "x-lyra-export-token": "f".repeat(48) });
check("내보내기 주체: 가짜 토큰 403", fake.status === 403);
const inner = await fetch(`${BASE}/api/_export/pdf-token`, { method: "POST", headers: { "content-type": "application/json", ...as(ED), "x-lyra-internal": "1" }, body: JSON.stringify({ service_id: S }) });
check("내부 경로(/api/_*)는 밖에서 못 부른다", inner.status === 404 || inner.status === 403, String(inner.status));

// ── 9. 큰 파일(멀티파트) ────────────────────────────────────────────────────────
if (BIG) {
  const big = rand(100 * 1024 * 1024, RUN + 9);
  t0 = performance.now();
  const ub = await upload(ED, "합성-큰영상.mp4", big);
  check("멀티파트(100MiB, 50MiB 조각) → finish", ub.create.body.multipart === true && ub.create.body.parts === 2 && ub.finish?.status === 200, `${ub.finish?.body.verified} · ${ms(t0)}`);
  const gb = await fetch(BASE + ub.url, { headers: as(ED) });
  const gbb = new Uint8Array(await gb.arrayBuffer());
  check("멀티파트 결과 = 원본(sha256)", (await sha(gbb)) === (await sha(big)), `${gbb.length}B`);
}

const fail = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
