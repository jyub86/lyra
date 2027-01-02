#!/usr/bin/env bun
// 2단계 ③ 원격 MCP 쓰기를 로컬 wrangler dev에서 한 번에 확인한다(설계 3.7 · 7.1 "2단계 완료 기준").
//   cd cloud && LYRA_DEV_STATE=<빈 폴더> bun run dev:write
//   bun run cloud/test/e2e-mcp.js [http://127.0.0.1:8787]
// 이 스크립트가 직접: 합성 데이터(tests/fixtures/weekly-fixture.js — Base 예배·찬송·교독문·성경)를 이전 도구로 싣고,
// 멤버(test/dev-members.json)를 넣고, 같은 스펙으로 설치판 dry_run(in-process)과 원격 MCP 결과를 비교한다.
// 배포판에는 절대 돌리지 않는다 — 주소가 localhost가 아니면 바로 멈춘다. 실데이터 없음.
import { mkdtempSync, readFileSync, writeFileSync, cpSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const BASE = (process.argv.find((a) => a.startsWith("http")) || "http://127.0.0.1:8787").replace(/\/+$/, "");
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(BASE)) { console.error("로컬 주소에만 돌립니다"); process.exit(2); }
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });
const ED = "editor@example.org", AD = "admin@example.org", RV = "reviewer@example.org", BOT = "dev-bot-client.access";
const ms = (t0) => Math.round(performance.now() - t0);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (b) => hex(await crypto.subtle.digest("SHA-256", b));

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

// 2026-07-28판(무상태) 요청 — 클라이언트 이름이 요청마다 실린다(mcp_log의 client).
let rpcId = 0;
async function rpc(who, method, params = {}) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(who),
    "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}) };
  const body = { jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "lyra-e2e", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } };
  const res = await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  const data = text.startsWith("event:") || text.startsWith("data:")
    ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : (() => { try { return JSON.parse(text); } catch { return { raw: text }; } })();
  return { status: res.status, data };
}
async function tool(who, name, args = {}) {
  const r = await rpc(who, "tools/call", { name, arguments: args });
  const text = r.data?.result?.content?.[0]?.text ?? "";
  const isError = !!r.data?.result?.isError;
  let value = null;
  if (!isError) try { value = JSON.parse(text); } catch {}
  return { isError, text, value };
}
const names = async (who) => ((await rpc(who, "tools/list")).data?.result?.tools ?? []).map((t) => t.name);

function run(cmd, env = {}) {
  const p = Bun.spawnSync(cmd, { cwd: REPO, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

// ── 0. 합성 데이터 싣기(이전 도구 그대로) + 멤버 ────────────────────────────────────
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-mcp-"));
const { buildSyntheticDataDir, BASE_ID } = await import("../../tests/fixtures/weekly-fixture.js");
const { specs } = await buildSyntheticDataDir(join(work, "data"));
cpSync(join(work, "data"), join(work, "local"), { recursive: true });   // 설치판 dry_run용 사본(이전 도구와 섞이지 않게)
const menv = { LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD };
const mig = run(["bun", "run", "cloud/migrate/migrate.js", "run", "--db", join(work, "data", "worship.db"), "--uploads", join(work, "data", "uploads"),
  "--url", BASE, "--state", join(work, "state")], menv);
check("이전 도구로 합성 데이터 싣기", mig.code === 0, mig.code === 0 ? "" : (mig.err || mig.out).slice(-300));
const mem = run(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"], menv);
check("멤버 넣기", mem.code === 0, mem.code === 0 ? "" : (mem.err || mem.out).slice(-200));

// ── 1. 목록: 역할별 · 상한 · 비노출 ─────────────────────────────────────────────────
const ADMIN_TOOLS = ["delete_service", "delete_song", "delete_template", "reset_templates"];
const HIDDEN = ["set_mcp_max_role", "list_mcp_log", "get_video_poster", "present_goto", "upload_media", "export_service", "set_service_slides"];
const NEW = ["create_upload", "finish_upload", "cancel_upload", "get_download_link", "build_weekly_service"];
const lr = await names(RV), le = await names(ED), la = await names(AD), lb = await names(BOT);
check("검토자 목록 = 읽기만", lr.length > 0 && !lr.includes("add_slide") && !lr.includes("create_upload") && lr.includes("get_download_link"), `${lr.length}개`);
check("편집자 목록 = 읽기 + 쓰기 + 업로드·링크", NEW.every((n) => le.includes(n)) && le.includes("remove_slide"), `${le.length}개`);
check("관리자도 MCP로는 편집자 상한(관리 도구 없음)", JSON.stringify(la) === JSON.stringify(le) && ADMIN_TOOLS.every((n) => !la.includes(n)));
const VIEW_TOOLS = ["create_view_link", "list_view_links", "revoke_view_link", "update_view_link"];
check("보기 링크 도구는 편집자 이상만(검토자·봇 목록에 없음)", VIEW_TOOLS.every((n) => le.includes(n) && !lr.includes(n) && !lb.includes(n)));
check("봇(자동화) 목록 = 편집자에서 보기 링크만 뺀 같은 쓰기", JSON.stringify(lb) === JSON.stringify(le.filter((n) => !VIEW_TOOLS.includes(n))), `${lb.length}/${le.length}개`);
check("내보내기 도구는 원격 MCP에 없다", !le.some((n) => /^export_(slide_images|review_pdf|service_package)$/.test(n)));
check("비노출 도구(관리·발표·base64·로그)는 어느 목록에도 없다", HIDDEN.every((n) => !la.includes(n) && !lb.includes(n)));
const init = await (await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(ED), "mcp-protocol-version": "2025-06-18" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } }) })).text();
check("서버 안내문이 쓰기 흐름을 설명한다(읽기 전용 문구 아님)", init.includes("create_upload") && !init.includes("읽기 전용**입니다"));

// ── 2. LLM이 고친 내용이 열린 편집기에 바로 뜬다(changed 브로드캐스트) ───────────────────
const svcE = (await tool(ED, "create_service", { title: "e2e 편집자 예배", date: "2030-03-01", worship_part: "1부" })).value?.service_id;
const ws = new WebSocket(`${BASE.replace("http", "ws")}/ws?role=viewer`, { headers: as(ED) });
const msgs = [];
ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; setTimeout(rej, 5000); });
const t0 = performance.now();
const added = await tool(ED, "add_slide", { service_id: svcE, elements: [{ type: "text", x: 0.1, y: 0.1, w: 0.8, h: 0.2, text: "합성 글자" }] });
let changed = null;
for (let i = 0; i < 40 && !changed; i++) { changed = msgs.find((m) => m.type === "changed" && m.tool === "add_slide"); if (!changed) await Bun.sleep(50); }
check("MCP add_slide → 편집기 WebSocket에 changed", !added.isError && !!changed, changed ? `${ms(t0)}ms` : added.text.slice(0, 120));
ws.close();

// ── 3. 봇: 자기 예배만 지운다 ────────────────────────────────────────────────────────
const who = (await tool(BOT, "whoami")).value;
check("봇 whoami = automation · mcp · 만료일 표시(경고 없음)", who?.role === "automation" && who?.via === "mcp" && who?.expires_on === "2099-12-31" && !who?.warning,
  JSON.stringify({ role: who?.role, client: who?.client, expires_in_days: who?.expires_in_days }));
const svcB = (await tool(BOT, "create_service", { title: "e2e 봇 예배", date: "2030-03-02", worship_part: "1부" })).value?.service_id;
const sB = (await tool(BOT, "add_slide", { service_id: svcB, elements: [] })).value?.slide_id;
const sE = (await tool(BOT, "add_slide", { service_id: svcE, elements: [] })).value?.slide_id;
check("봇: 자기 예배의 장은 지운다", !(await tool(BOT, "remove_slide", { slide_id: sB })).isError);
const forb = await tool(BOT, "remove_slide", { slide_id: sE });
check("봇: 사람이 만든 예배의 장은 FORBIDDEN", forb.isError && forb.text.includes("FORBIDDEN") && forb.text.includes("자기가 만든 예배"));
check("편집자는 그 장을 지울 수 있다", !(await tool(ED, "remove_slide", { slide_id: sE })).isError);

// ── 4. 주보: 광고 이미지 업로드(create_upload → PUT → finish_upload) + build_weekly_service ─────
const spec = JSON.parse(readFileSync(specs[0], "utf8"));   // 광고 2개(글 · 그림)
const imgPath = spec.announcements.find((a) => a.image).image;
const img = new Uint8Array(await Bun.file(imgPath).arrayBuffer());
const up = await tool(BOT, "create_upload", { filename: "ad.png", bytes: img.length, sha256: await sha(img) });
let adUrl = up.value?.url;
if (!up.isError && !up.value.already) {
  check("create_upload 주소는 절대 주소(셸 curl용)", up.value.urls[0].startsWith(BASE + "/api/upload-relay?") && up.value.curl.includes(up.value.urls[0]));
  // 셸처럼 — Access 헤더도 개발용 신원도 없이 서명 주소만으로 올린다.
  const put = await fetch(up.value.urls[0], { method: "PUT", headers: { "content-type": up.value.content_type }, body: img });
  const fin = await tool(BOT, "finish_upload", { upload_id: up.value.upload_id });
  check("PUT(서명만) → finish_upload", put.ok && !fin.isError, `${put.status} ${fin.value?.url ?? fin.text.slice(0, 100)}`);
  adUrl = fin.value?.url;
} else check("create_upload", !up.isError, up.isError ? up.text.slice(0, 120) : "이미 있음");
const cloudSpec = structuredClone(spec);
for (const a of cloudSpec.announcements) if (a.image) a.image = adUrl;

const local = run(["bun", "run", "scripts/build-weekly-service.js", specs[0], "--base", BASE_ID, "--dry-run", "--json"], { LYRA_DATA: join(work, "local") });
const ld = local.code === 0 ? JSON.parse(local.out) : null;
check("설치판 dry_run(같은 스펙)", !!ld, ld ? `${ld.total}장` : local.err.slice(-200));
let t1 = performance.now();
const cd = (await tool(BOT, "build_weekly_service", { spec: cloudSpec, base_service_id: BASE_ID, dry_run: true })).value;
const dryMs = ms(t1);
const pick = (r) => r && JSON.stringify({ total: r.total, blocks: r.blocks, edits: r.edits, todo: r.todo, removed: r.removed, ann: r.announcements?.length });
check("원격 dry_run = 설치판 dry_run(장수·블록·고친 글자·손대지 않음)", !!cd && pick(cd) === pick(ld), cd ? `${cd.total}장 · ${dryMs}ms` : "실패");
t1 = performance.now();
const built = await tool(BOT, "build_weekly_service", { spec: cloudSpec, base_service_id: BASE_ID });
const buildMs = ms(t1);
const sid = built.value?.service_id;
const outline = sid ? (await tool(BOT, "get_service_outline", { service_id: sid })).value : null;
check("원격 실제 실행: 새 예배 + 장수 = dry_run", !!sid && outline?.slides?.length === cd?.total && built.value.total === cd.total,
  sid ? `${outline?.slides?.length}장 · ${buildMs}ms` : built.text.slice(0, 160));
const svcRow = sid ? (await api(AD, "get_service", { service_id: sid })).body : null;
check("봇이 만든 예배(created_by) · 장마다 updated_by = 봇 (lyra-e2e)", svcRow?.created_by === "bot:weekly-bulletin"
  && svcRow.slides.every((s) => s.updated_by === "bot:weekly-bulletin (lyra-e2e)"));
check("광고 이미지가 새 예배에 들어갔다", JSON.stringify(svcRow?.slides ?? []).includes(adUrl));

// ── 4-2. 2027 순서: 1부·2부를 따로(scripts/weekly-services.js 그대로 · 봇) ───────────────────────
{
  const { PART_BASE, partBaseSlides, partSpec, THEME_TITLE } = await import("../../tests/fixtures/weekly-fixture.js");
  const bases = {};
  for (const part of [1, 2]) {
    bases[part] = (await api(ED, "import_service", { title: `e2e ${part}부예배 Base`, payload: { format: "worship-service/v2", title: "x", date: "2030-01-01", worship_part: `${part}부`,
      theme_id: "black", transition: "none", slides: partBaseSlides(part), assets: [] } })).body.service_id;
  }
  const png = async (i) => { const b = new TextEncoder().encode(`합성 장 그림 ${i}`); return { b, sha256: await sha(b), bytes: b.length, ext: "webp" }; };
  const addItem = async (title, category, from, n) => {
    const list = await Promise.all(Array.from({ length: n }, (_, i) => png(`${from}-${i}`)));
    const prep = (await api(ED, "prepare_library_upload", { pages: list.map(({ b, ...p }) => p) })).body;
    await Promise.all(prep.pages.map((p, i) => (p.already ? null : fetch(new URL(p.put_url, BASE), { method: "PUT", headers: { "content-type": "image/webp", ...as(ED) }, body: list[i].b }))));
    return (await api(ED, "create_library_item", { title, category, pages: prep.pages.map((p) => ({ key: p.key, bytes: p.bytes })) })).status;
  };
  const items = await Promise.all([addItem("901장", "찬송가", "h901", 2), addItem("904장", "찬송가", "h904", 3), addItem(`합성 첫 줄 (${THEME_TITLE})`, "찬양", "theme", 12)]);
  check("2027: 합성 Base 둘 · 라이브러리 항목 셋", !!bases[1] && !!bases[2] && items.every((x) => x === 200), items.join(" "));
  const { build } = await import("../../scripts/weekly-services.js");
  const date = "2030-03-10", sp = partSpec(date);
  sp.announcements = [{ text: "합성 광고 글" }, { image: imgPath }];
  delete sp.choir;   // 찬양대가 안 적힌 주
  const botc = { call: async (name, args) => { const r = await tool(BOT, name, args); if (r.isError) throw new Error(r.text); return r.value; }, origin: BASE, putHeaders: () => as(BOT), fetchImpl: fetch };
  // 기간 표지: 합성 영상(있으면 ffmpeg으로 진짜 H.264) · 마지막 그림
  const coverMp4 = join(work, "synthetic-period.mp4"), coverPng = join(work, "synthetic-still.png");
  const ff = Bun.which("ffmpeg") && Bun.which("ffprobe");
  if (ff) Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=s=320x180:d=2:r=${10 + (Date.now() % 15)}`, "-pix_fmt", "yuv420p", "-metadata", `comment=${Date.now()}`, coverMp4]);
  else writeFileSync(coverMp4, `합성 영상 ${Date.now()}`);
  writeFileSync(coverPng, `합성 마지막 그림 ${Date.now()}`);
  const covers = [{ from: "2030-01-06", to: "2030-03-10", video: { file: coverMp4 }, still: { file: coverPng } }, { from: "2030-03-17", to: "2030-06-30", video: { file: join(work, "gone.mp4"), sha256: "0".repeat(64) } }];
  const go = (more) => build({ spec: sp, specDir: work, config: { bases, theme_praise: { title: THEME_TITLE, pages: 12 }, covers }, c: botc, dir: join(work, "reports"), ...more });
  const dry = await go({ dryRun: true });
  check("2027 dry-run: 두 부 계획 · 만든 예배 없음", dry.status === "dry-run" && dry.parts.every((p) => p.status === "planned" && !p.existing), dry.error || dry.parts.map((p) => p.error || `${p.part}부 ${p.total}장`).join(" · "));
  let t2 = performance.now();
  const one = await go();
  check("2027 실제: 1부·2부 예배 하나씩, 장수 = 미리 보기", one.status === "ok" && one.parts.every((p, i) => p.status === "created" && p.total === dry.parts[i].total), `${ms(t2)}ms · ${one.parts.map((p) => p.error || p.total).join("/")}장`);
  check("없는 찬송(902)은 가사로 · 찬양대 없음은 보고에", JSON.stringify(one.parts[1]?.not_in_library?.map((x) => [x.number, x.used])) === '[[902,"lyrics"]]' && one.parts[1].missing.some((m) => m.key === "choir_song"));
  const again = await go();
  const list2 = (await api(AD, "list_services", {})).body.filter((x) => x.date === date);
  check("다시 돌려도 그 날짜 예배는 둘", again.status === "ok" && list2.length === 2 && again.parts.every((p, i) => p.service_id === one.parts[i].service_id), `${list2.length}개`);
  const both = await Promise.all(one.parts.map((p) => api(AD, "get_service", { service_id: p.service_id })));
  check("지난 곡·가사·이름이 하나도 없다", both.every((b) => b.body.slides?.length && !/지난|stale/.test(JSON.stringify(b.body.slides))));
  check("보고 파일이 남는다", existsSync(join(work, "reports", "latest-report.md")) && readFileSync(join(work, "reports", "latest-report.md"), "utf8").includes("902장"));
  const bg = both.map((b) => b.body.slides[0]), end = both.map((b) => b.body.slides.at(-1));
  const coverSha = await sha(new Uint8Array(readFileSync(coverMp4))), stillSha = await sha(new Uint8Array(readFileSync(coverPng)));
  check("기간 표지: 미리 보기는 올리지 않고, 실제는 두 부 모두 그 영상(어둡게 0 · 요소 없음)과 그 그림", dry.parts.every((p) => p.cover.video.includes("실제로 돌릴 때")) &&
    bg.every((s) => s.background.url === `/uploads/${coverSha}.mp4` && s.background.overlay_dim === 0 && s.background.loop && s.background.muted && !s.elements.length) && end.every((s) => s.elements.length === 1 && s.elements[0].url === `/uploads/${stillSha}.png`));
  const served = await fetch(`${BASE}/uploads/${coverSha}.mp4`, { headers: as(BOT) });
  check("올린 영상이 그대로 내려온다", served.status === 200 && (await sha(new Uint8Array(await served.arrayBuffer()))) === coverSha);
  if (ff) check("대표 프레임도 올라간다", (await fetch(`${BASE}/uploads/posters/${coverSha}.jpg`, { headers: as(BOT) })).status === 200, one.parts[0].warnings.join());
  sp.date = "2030-03-17";
  const fb = await go({ parts: [1] });
  check("표지 파일도 클라우드에도 없으면 Base 표지로 만들고 알린다 · 마지막 그림이 안 정해진 것도", fb.parts[0]?.status === "created" && ["파일이 없습니다", "그림이 설정에 없어"].every((t) => fb.parts[0].checks.join().includes(t)), fb.error || fb.parts[0]?.error || "");
  if (process.env.E2E_KEEP_IDS) console.log("IDS", JSON.stringify({ bases, services: one.parts.map((p) => p.service_id) }));
}

// ── 5. 내려받기 링크(미디어만 — 예배 .lyra는 클라우드에 없다) · 보기 링크 ─────────────────────────
const svcLink = await tool(BOT, "get_download_link", { service_id: sid });
check("get_download_link(service)는 없다(.lyra 내보내기 없음)", svcLink.isError && /url/.test(svcLink.text), svcLink.text.slice(0, 80));
const ml = (await tool(BOT, "get_download_link", { url: adUrl })).value;
const mb = ml ? new Uint8Array(await (await fetch(ml.url)).arrayBuffer()) : null;
check("get_download_link(url) → 같은 바이트(서명만, Access 헤더 없이)", !!mb && (await sha(mb)) === (await sha(img)));
const tampered = ml ? ml.url.replace(/sig=([0-9a-f])/, (m, c) => `sig=${c === "0" ? "1" : "0"}`) : null;
check("서명을 바꾸면 403", tampered && (await fetch(tampered)).status === 403);
check("검토자도 미디어 링크는 받는다(읽기)", !(await tool(RV, "get_download_link", { url: adUrl })).isError);
const vlBot = await tool(BOT, "create_view_link", { service_id: sid });
check("봇은 MCP로 보기 링크를 못 만든다(FORBIDDEN)", vlBot.isError && /FORBIDDEN/.test(vlBot.text), vlBot.text.slice(0, 80));
// 새 링크 기본은 숨긴 장 포함(v4.32) — 이 확인은 "숨긴 장 뺀 수"라 빼기 링크로 만든다
const vlEd = (await tool(ED, "create_view_link", { service_id: sid, include_hidden: false })).value;
const vlData = vlEd?.url ? await fetch(`${vlEd.url}/data`) : null;
const visible = (outline?.slides || []).filter((x) => !x.hidden).length;
check("편집자는 MCP로 만든다 → 로그인 없이 /data(숨긴 장 뺀 수)", vlData?.status === 200 && (await vlData.json()).slides?.length === visible, vlEd?.url ? vlEd.url.replace(/[^/]{43}$/, "<토큰>") : "");
if (vlEd?.id) await tool(ED, "revoke_view_link", { link_id: vlEd.id });

// ── 6. mcp_log · 역할 상한 설정 ─────────────────────────────────────────────────────
const log = await api(AD, "list_mcp_log", { limit: 50 });
const mine = (log.body.entries || []).filter((e) => e.actor === "bot:weekly-bulletin");
check("mcp_log: 봇의 쓰기마다 1행(클라이언트 이름 포함), 거절도 남는다",
  mine.some((e) => e.tool === "build_weekly_service" && e.ok === 1 && e.client === "lyra-e2e") && mine.some((e) => e.tool === "remove_slide" && e.ok === 0)
  && !mine.some((e) => e.tool === "whoami" || e.tool === "get_service_outline"), `${mine.length}행`);
check("mcp_log는 관리자만(편집자 403)", (await api(ED, "list_mcp_log")).status === 403);
check("set_mcp_max_role은 원격 MCP로는 못 부른다", (await tool(AD, "set_mcp_max_role", { role: "admin" })).isError);
await api(AD, "set_mcp_max_role", { role: "reviewer" });
const capped = await names(ED);
check("상한을 reviewer로 내리면 편집자도 MCP는 읽기만", capped.length && !capped.includes("add_slide"), `${capped.length}개`);
await api(AD, "set_mcp_max_role", { role: "editor" });
check("상한을 되돌리면 다시 쓰기", (await names(ED)).includes("add_slide"));

// ── 7. 쓰기 속도 제한(분당 60) — 관리자 신원으로(앞의 시험과 섞이지 않게) ──────────────────
const svcA = (await tool(AD, "create_service", { title: "e2e 속도 제한", date: "2030-03-03", worship_part: "1부" })).value?.service_id;
const slA = (await tool(AD, "add_slide", { service_id: svcA, elements: [] })).value?.slide_id;
let firstRefusal = 0;
t1 = performance.now();
for (let i = 3; i <= 61 && !firstRefusal; i++) {
  const r = await tool(AD, "set_slide_hidden", { slide_id: slA, hidden: i % 2 === 0 });
  if (r.isError && r.text.includes("RATE_LIMITED")) firstRefusal = i;
}
check("61번째 쓰기는 RATE_LIMITED(앞의 60번은 통과)", firstRefusal === 61, `${firstRefusal || "거절 없음"} · ${ms(t1)}ms`);
check("제한 중에도 읽기는 된다", !(await tool(AD, "get_service_outline", { service_id: svcA })).isError);

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과 · build_weekly_service dry_run ${dryMs}ms · 실제 ${buildMs}ms (wrangler dev 벽시계)`);
process.exit(bad.length ? 1 : 0);
