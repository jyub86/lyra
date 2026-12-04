#!/usr/bin/env bun
// 공개 보기 링크(/v/<토큰>)를 로컬 wrangler dev에서 처음부터 끝까지. 합성 데이터만.
//   bun run cloud/test/e2e-view.js        (wrangler dev를 스스로 띄운다 — 포트 8789, 임시 저장 폴더, 하루 한도를 작게)
//
// 로컬에서는 Access가 없으므로(개발 우회) "다른 경로는 로그인이 필요하다"·경로 정규화(/v/_/../../api)는 스테이징에서 curl로 본다(docs/cloud-cutover.md).
// 여기서는 Worker·DO·R2가 실제로 하는 일 — 토큰 판단, 숨긴 장, 미디어 허용 목록, 취소·만료·한도, 역할, 헤더 — 를 본다.
import { mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8789);
const BASE = `http://127.0.0.1:${PORT}`;
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const PER_LINK = 25;
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b) => hex(await crypto.subtle.digest("SHA-256", b));
const rand = (n, seed) => { const b = new Uint8Array(n); let x = seed >>> 0; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; b[i] = x >>> 24; } return b; };
const png = (seed) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...rand(2000, seed)]);
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-view-"));
const persist = join(work, "wrangler-state");

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function upload(who, filename, bytes) {
  const c = await api(who, "create_upload", { filename, bytes: bytes.length, sha256: await sha(bytes) });
  if (c.body.already) return c.body.url;
  const r = await fetch(new URL(c.body.urls[0], BASE), { method: "PUT", headers: { "content-type": c.body.content_type }, body: bytes });
  if (!r.ok) throw new Error(`PUT ${r.status}`);
  return (await api(who, "finish_upload", { upload_id: c.body.upload_id })).body.url;
}
// 로그인 정보 없이(개발 우회 헤더도 없이) — 보는 사람과 같은 요청
const anon = (path, init = {}) => fetch(BASE + path, { redirect: "manual", ...init });

let wr = null;
async function start() {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", "LYRA_READONLY:0",
    "--var", `LYRA_VIEW_DAILY_LIMIT:${PER_LINK}`, "--var", "LYRA_VIEW_DAILY_TOTAL:1000"];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token" } })).ok) return; } catch {}
    await Bun.sleep(500);
  }
  throw new Error("wrangler dev가 뜨지 않았습니다");
}
async function stop() {
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  Bun.spawnSync(["pkill", "-f", `persist-to ${persist}`]);
}

try {
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await start();
  const mem = Bun.spawnSync(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"],
    { cwd: REPO, env: { ...process.env, LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD }, stdout: "pipe", stderr: "pipe" });
  check("wrangler dev(쓰기 가능) + 멤버", mem.exitCode === 0, mem.exitCode ? mem.stderr.toString().slice(-200) : "");

  // ── 합성 예배: 보이는 장 2(이미지 A · 글자) + 숨긴 장(이미지 H) · 다른 예배(이미지 C) ─────────────────
  const A = png(1), H = png(2), C = png(3);
  const [uA, uH, uC] = [await upload(ED, "합성A.png", A), await upload(ED, "합성H.png", H), await upload(ED, "합성C.png", C)];
  const S = (await api(ED, "create_service", { title: "합성 보기 예배", date: "2030-03-03", worship_part: "1부" })).body.service_id;
  const img = (url) => [{ type: "image", url, x: 0, y: 0, w: 1, h: 1 }];
  const s1 = (await api(ED, "add_slide", { service_id: S, elements: img(uA) })).body.slide_id;
  await api(ED, "add_slide", { service_id: S, elements: [{ type: "text", text: "합성 가사 한 줄", x: 0.1, y: 0.4, w: 0.8, h: 0.2, size: 5 }] });
  const s3 = (await api(ED, "add_slide", { service_id: S, elements: img(uH) })).body.slide_id;
  await api(ED, "update_slide", { slide_id: s3, fields: { hidden: true } });
  const T = (await api(ED, "create_service", { title: "합성 다른 예배", date: "2030-03-10", worship_part: "1부" })).body.service_id;
  await api(ED, "add_slide", { service_id: T, elements: img(uC) });
  check("합성 예배·첨부 준비", S && T && s1 && s3 && /^\/uploads\/[0-9a-f]{64}\.png$/.test(uA));

  // ── 역할: 편집자·관리자만 ───────────────────────────────────────────────────────
  const rv = await api(RV, "create_view_link", { service_id: S });
  check("검토자는 못 만든다(403 FORBIDDEN)", rv.status === 403 && rv.body.code === "FORBIDDEN", `${rv.status} ${rv.body.code}`);
  const bot = await api(BOT, "create_view_link", { service_id: S });
  check("자동화 봇도 못 만든다(403)", bot.status === 403 && bot.body.code === "FORBIDDEN", `${bot.status} ${bot.body.code}`);
  check("검토자는 목록도 못 본다", (await api(RV, "list_view_links", {})).status === 403);
  const mk = await api(ED, "create_view_link", { service_id: S });
  const url = mk.body.url || "";
  const token = url.split("/v/")[1] || "";
  check("편집자가 만든다 → 같은 호스트의 /v/<43자>", mk.status === 200 && url.startsWith(`${BASE}/v/`) && /^[A-Za-z0-9_-]{43}$/.test(token), `${mk.status} · 만료 ${mk.body.expires_at}`);
  // 시험 예배는 먼 날짜(2030) — 기본 만료는 예배일 + 14일이지만 오늘 + 365일을 넘지 않는다
  const capKst = new Date(Date.parse(`${new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)}T23:59:59+09:00`) + 365 * 86400_000).toISOString();
  check("기본 만료 = 예배일 + 14일, 최대 오늘 + 365일(KST 그날 끝)", mk.body.expires_at === capKst, mk.body.expires_at);
  const adm = await api(AD, "create_view_link", { service_id: T });
  check("관리자도 만든다", adm.status === 200);
  const list = await api(ED, "list_view_links", { service_id: S });
  check("목록에 토큰·해시가 없다(끝 4자만)", list.status === 200 && list.body.links.length === 1 && !JSON.stringify(list.body).includes(token) &&
    list.body.links[0].hint === token.slice(-4) && list.body.links[0].created_by === ED, JSON.stringify(list.body.limits));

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
  check("/data = 그 예배의 보이는 장만(숨긴 장 빠짐)", d.status === 200 && data.title === "합성 보기 예배" && data.slides?.length === 2 && !data.slides.some((s) => s.id === s3), `${data.slides?.length}장`);
  const raw = JSON.stringify(data);
  check("/data에 편집자 이메일·rev·updated_by·트랙이 없다", !raw.includes("example.org") && !/"rev"|updated_by|"tracks"/.test(raw));
  check("/data noindex · 캐시 안 함", /noindex/.test(d.headers.get("x-robots-tag")) && d.headers.get("cache-control") === "no-store");
  const nameA = uA.slice("/uploads/".length), nameH = uH.slice("/uploads/".length), nameC = uC.slice("/uploads/".length);
  const mA = await anon(`/v/${token}/m/${nameA}`);
  const bA = new Uint8Array(await mA.arrayBuffer());
  check("/m/<그 예배 파일> = 원본(sha256)", mA.status === 200 && (await sha(bA)) === (await sha(A)) && /private/.test(mA.headers.get("cache-control")), mA.headers.get("cache-control"));
  const rg = await anon(`/v/${token}/m/${nameA}`, { headers: { range: "bytes=0-7" } });
  check("/m Range(영상 넘기기)", rg.status === 206 && (await rg.arrayBuffer()).byteLength === 8, String(rg.status));
  check("숨긴 장의 파일은 404", (await anon(`/v/${token}/m/${nameH}`)).status === 404);
  check("다른 예배의 파일은 404", (await anon(`/v/${token}/m/${nameC}`)).status === 404);
  const adminLinkToken = adm.body.url.split("/v/")[1];
  check("다른 링크로는 그 예배 파일만(C는 됨, A는 404)", (await anon(`/v/${adminLinkToken}/m/${nameC}`)).status === 200 && (await anon(`/v/${adminLinkToken}/m/${nameA}`)).status === 404);

  // ── 이상한 요청 ───────────────────────────────────────────────────────────────
  const weird = [
    [`/v/${token}/data/x`, 404], [`/v/${token}/m/${nameA}/x`, 404], [`/v/${token}/m/%2e%2e%2fworship.db`, 404], [`/v/${token}/m/..%2F..%2Fapi%2Ftools`, 404],
    [`/v/${token}/m/${nameA.toUpperCase()}`, 404], [`/v/${token.slice(0, 42)}`, 404], [`/v/${token}x/data`, 404], [`/v/${"A".repeat(43)}/data`, 404],
    ["/v/", 404],
  ];
  for (const [p, want] of weird) {
    const r = await anon(p);
    const label = p.replace(token, "<t>").replace(token.slice(0, 42), "<t 42자>").replace(nameA.toUpperCase(), "<A 대문자>").replace(nameA, "<A>");
    check(`${label} → ${want}`, r.status === want, String(r.status));
  }
  check("POST /v/<t>/data → 405", (await anon(`/v/${token}/data`, { method: "POST" })).status === 405);
  check("밖에서 /_view/data(DO 내부 경로)는 없다", (await anon("/_view/data", { method: "POST", headers: { "x-lyra-view": "1", "content-type": "application/json" }, body: JSON.stringify({ h: "0".repeat(64) }) })).status === 404);

  // ── 내용이 바뀌면 바로 ──────────────────────────────────────────────────────────
  await api(ED, "update_slide", { slide_id: s1, fields: { hidden: true } });
  const d2 = await (await anon(`/v/${token}/data`)).json();
  check("장을 숨기면 다음 요청부터 빠진다(그 장의 파일도 404)", d2.slides?.length === 1 && (await anon(`/v/${token}/m/${nameA}`)).status === 404, `${d2.slides?.length}장`);
  await api(ED, "update_slide", { slide_id: s1, fields: { hidden: false } });

  // ── 취소 ──────────────────────────────────────────────────────────────────────
  const linkId = mk.body.id;
  check("검토자는 취소 못 한다", (await api(RV, "revoke_view_link", { link_id: linkId })).status === 403);
  const rvk = await api(ED, "revoke_view_link", { link_id: linkId });
  const after = await anon(`/v/${token}/data`);
  const afterBody = await after.json().catch(() => ({}));
  check("취소 → 바로 410 REVOKED(data·파일)", rvk.status === 200 && after.status === 410 && afterBody.code === "REVOKED" && (await anon(`/v/${token}/m/${nameA}`)).status === 410, `${after.status} ${afterBody.code}`);
  const page2 = await anon(`/v/${token}`);
  check("취소한 링크도 화면 껍데기는 열린다(이유는 화면이 /data의 410으로 보여 준다)", page2.status === 200 && /viewer\.js/.test(await page2.text()), String(page2.status));
  check("취소한 링크는 되살릴 수 없다", (await api(ED, "update_view_link", { link_id: linkId, expires_on: "2030-12-31" })).status === 400);

  // ── 만료(시각까지) ─────────────────────────────────────────────────────────────
  const soon = new Date(Date.now() + 8000);
  soon.setMilliseconds(0);
  const ex = await api(ED, "create_view_link", { service_id: S, expires_on: soon.toISOString().replace(".000Z", "Z") });
  const exTok = ex.body.url?.split("/v/")[1];
  check("만료를 시각으로(예배 끝나는 시각까지)", ex.status === 200 && (await anon(`/v/${exTok}/data`)).status === 200, ex.body.expires_at);
  await Bun.sleep(Math.max(0, soon.getTime() - Date.now()) + 1500);
  const exr = await anon(`/v/${exTok}/data`);
  const exb = await exr.json().catch(() => ({}));
  check("만료 시각이 지나면 410 EXPIRED", exr.status === 410 && exb.code === "EXPIRED", `${exr.status} ${exb.code}`);
  check("만료된 링크는 목록에 expired", (await api(ED, "list_view_links", { service_id: S })).body.links.some((l) => l.id === ex.body.id && l.state === "expired"));

  // ── 하루 한도(링크마다 — 이 시험은 작게 25) ──────────────────────────────────────────
  const lim = await api(ED, "create_view_link", { service_id: S });
  const limTok = lim.body.url.split("/v/")[1];
  let okN = 0, first429 = null;
  for (let i = 0; i < PER_LINK + 3; i++) {
    const r = await anon(i % 2 ? `/v/${limTok}/data` : `/v/${limTok}/m/${nameA}`);
    if (r.status === 200) okN++;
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
  check("편집기에 보기 링크 창이 있다", ed.ok && edHtml.includes('id="viewlink-modal"') && edHtml.includes('id="viewlink-btn"'));
} catch (e) {
  check("예외 없이 끝", false, e.stack || e.message);
} finally {
  await stop();
}
const fail = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
