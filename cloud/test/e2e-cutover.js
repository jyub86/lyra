#!/usr/bin/env bun
// 옮기는 날과 되돌리기를 로컬 wrangler dev에서 처음부터 끝까지(설계 7장 2단계 "공존" · 10 되돌리기). 합성 데이터만.
//   bun run cloud/test/e2e-cutover.js          (wrangler dev를 스스로 두 번 띄운다 — 포트 8788, 임시 저장 폴더)
//
//   ① 클라우드 = 읽기 전용(옮기기 전 미리보기) · 합성 설치판 데이터를 이전 도구로 싣는다
//   ② 그 뒤에도 설치판에서 편집(새 예배·첨부·장 고침·예배 삭제) → migrate.js sync(미리 보기 → 실제) → verify 일치
//   ③ 설치판 읽기 전용 표시(scripts/lyra-readonly.js) → 설치판 쓰기 거절
//   ④ 클라우드 = 쓰기 가능(옮긴 뒤) → sync는 거절 · 클라우드에서 편집(새 예배·첨부 올리기·장 고침·장 지움)
//   ⑤ 읽기 전용 설치판이 "이번 주 예배 받기"(pull_cloud_service, 실제 HTTP) → 사본·첨부 sha256
//   ⑥ rollback.js → 새 데이터 폴더 → 설치판 서버를 그 폴더로 띄워 클라우드와 예배마다 슬라이드·첨부를 대조
import { mkdtempSync, readFileSync, writeFileSync, existsSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLOUD = join(REPO, "cloud");
const PORT = Number(process.env.E2E_PORT || 8788);
const BASE = `http://127.0.0.1:${PORT}`;
const AD = "admin@example.org", ED = "editor@example.org", RV = "reviewer@example.org";
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const work = mkdtempSync(join(tmpdir(), "lyra-e2e-cutover-"));
const persist = join(work, "wrangler-state");
const inst = join(work, "installed");          // 설치판 데이터 폴더(합성)
const menv = { LYRA_MIGRATE_TOKEN: "dev-migrate-token", LYRA_DEV_USER: AD, LYRA_READONLY: "" };

function run(cmd, env = {}) {
  const p = Bun.spawnSync(cmd, { cwd: REPO, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const cli = (data, tool, args = {}, env = {}) => {
  const r = run(["bun", "run", "adapters/cli.js", "call", tool, "--json", JSON.stringify(args)], { LYRA_DATA: data, LYRA_READONLY: "", ...env });
  let value = null; try { value = JSON.parse(r.out); } catch {}
  return { ...r, value };
};
async function api(base, who, tool, args = {}) {
  const res = await fetch(`${base}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", "x-lyra-dev-user": who }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

let wr = null;
async function startCloud({ writable }) {
  const args = ["node_modules/.bin/wrangler", "dev", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", persist,
    "--var", "LYRA_DEV_AUTH_BYPASS:1", "--var", `LYRA_DEV_USER:${AD}`, "--var", "LYRA_MIGRATE_TOKEN:dev-migrate-token",
    "--var", "LYRA_UPLOAD_SECRET:dev-upload-secret", "--var", `LYRA_READONLY:${writable ? "0" : "1"}`];
  wr = Bun.spawn(args, { cwd: CLOUD, stdout: "ignore", stderr: "ignore" });
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${BASE}/_migrate/status`, { headers: { "x-lyra-migrate-token": "dev-migrate-token", "x-lyra-dev-user": AD } });
      if (r.ok && (await r.json()).readonly === !writable) return;
    } catch {}
    await Bun.sleep(500);
  }
  throw new Error("wrangler dev가 뜨지 않았습니다");
}
async function stopCloud() {
  if (!wr) return;
  wr.kill("SIGTERM");
  await wr.exited;
  run(["pkill", "-f", `persist-to ${persist}`]);
  for (let i = 0; i < 40; i++) { try { await fetch(BASE); } catch { break; } await Bun.sleep(250); }
  wr = null;
}

try {
  // ── ① 합성 설치판 + 지울 예배 하나 → 클라우드(읽기 전용)에 싣는다 ───────────────────────
  const { buildSyntheticDataDir } = await import("../../tests/fixtures/weekly-fixture.js");
  await buildSyntheticDataDir(inst);
  const doomed = cli(inst, "create_service", { title: "합성 지울 예배", date: "2030-02-02", worship_part: "1부" }).value?.service_id;
  cli(inst, "add_slide", { service_id: doomed, elements: [{ type: "text", text: "지울 장", x: 0, y: 0, w: 1, h: 1 }] });
  Bun.spawnSync(["bun", "run", "scripts/build-assets.js"], { cwd: CLOUD });
  await startCloud({ writable: false });
  check("클라우드(wrangler dev) 읽기 전용으로 시작", true);
  const mig = run(["bun", "run", "cloud/migrate/migrate.js", "run", "--db", join(inst, "worship.db"), "--uploads", join(inst, "uploads"), "--url", BASE, "--state", join(work, "state")], menv);
  check("이전 도구로 합성 데이터 싣기(1단계)", mig.code === 0, mig.code ? (mig.err || mig.out).slice(-300) : "");
  const mem = run(["bun", "run", "cloud/migrate/migrate.js", "members", "--url", BASE, "--state", join(work, "state"), "--file", "cloud/test/dev-members.json"], menv);
  check("멤버 넣기", mem.code === 0);

  // ── ② 설치판에서 계속 편집 → 옮기는 날 다시 맞추기 ─────────────────────────────────────
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new TextEncoder().encode("synthetic-after-migration")]);
  const up = cli(inst, "upload_media", { filename: "새 광고.png", data_base64: Buffer.from(png).toString("base64") }).value;
  const fresh = cli(inst, "create_service", { title: "합성 새 예배(설치판)", date: "2999-01-09", worship_part: "1부" }).value?.service_id;
  cli(inst, "add_slide", { service_id: fresh, elements: [{ type: "image", url: up?.url, x: 0, y: 0, w: 1, h: 1 }] });
  const services0 = cli(inst, "list_services").value;
  const { BASE_ID } = await import("../../tests/fixtures/weekly-fixture.js");
  const base = services0.find((s) => s.id === BASE_ID);
  const baseSlides = cli(inst, "get_service", { service_id: base.id }).value.slides;
  cli(inst, "set_slide_elements", { slide_id: baseSlides[0].id, elements: [{ type: "text", text: "설치판에서 고친 장", x: 0, y: 0, w: 1, h: 1 }] });
  cli(inst, "delete_service", { service_id: doomed });
  check("설치판에서 편집(첨부 올리기·새 예배·장 고침·예배 삭제)", !!up?.url && !!fresh && !!doomed, up?.url);

  const syncArgs = ["bun", "run", "cloud/migrate/migrate.js", "sync", "--db", join(inst, "worship.db"), "--uploads", join(inst, "uploads"), "--url", BASE, "--state", join(work, "state")];
  const dry = run([...syncArgs, "--dry-run"], menv);
  const dryRep = existsSync(join(work, "state", "sync-report-dry.json")) ? JSON.parse(readFileSync(join(work, "state", "sync-report-dry.json"), "utf8")) : null;
  const t = (rep, name) => rep?.tables.find((x) => x.table === name) ?? {};
  check("sync 미리 보기: 바뀐 것만 · 지울 것", dry.code === 0 && t(dryRep, "services").changed === 2 && t(dryRep, "services").pruned === 1   // 새 예배 + 장을 고친 Base(rev) · 지운 예배
    && t(dryRep, "slides").changed === 2 && t(dryRep, "slides").pruned === 1,
    JSON.stringify(dryRep?.tables.filter((x) => x.changed || x.pruned).map((x) => `${x.table}:+${x.changed}/-${x.pruned}`)));
  const sync = run(syncArgs, menv);
  check("sync 실제 실행", sync.code === 0, sync.code ? (sync.err || sync.out).slice(-300) : sync.out.split("\n").find((l) => l.includes("다시 맞춤")));
  const ver = run(["bun", "run", "cloud/migrate/migrate.js", "verify", "--db", join(inst, "worship.db"), "--uploads", join(inst, "uploads"), "--url", BASE, "--state", join(work, "state")], menv);
  const vrep = JSON.parse(readFileSync(join(work, "state", "verify-report.json"), "utf8"));
  check("verify: 설치판 = 클라우드", ver.code === 0 && vrep.ok && vrep.tables.slides.cloud_only === 0, `예배 ${vrep.services.matched}/${vrep.services.total} · 미디어 ${vrep.media.ok}/${vrep.media.expected}`);
  const again = run([...syncArgs, "--dry-run"], menv);
  const againRep = JSON.parse(readFileSync(join(work, "state", "sync-report-dry.json"), "utf8"));
  check("다시 미리 보기 = 0행", again.code === 0 && againRep.tables.every((x) => !x.changed && !x.pruned));

  // ── ③ 설치판 읽기 전용 ─────────────────────────────────────────────────────────────
  const ro = run(["bun", "run", "scripts/lyra-readonly.js", "on", "--cloud-url", BASE], { LYRA_DATA: inst, LYRA_READONLY: "" });
  const denied = cli(inst, "create_service", { title: "x", date: "2030-01-01", worship_part: "1부" });
  const who = cli(inst, "whoami").value;
  check("설치판 읽기 전용 표시 → 쓰기 거절(종료코드 2) · whoami에 클라우드 주소", ro.code === 0 && denied.code === 2 && who?.readonly_reason?.cloud_url === BASE);

  // ── ④ 클라우드를 쓰기 가능으로(옮긴 뒤) ────────────────────────────────────────────────
  await stopCloud();
  await startCloud({ writable: true });
  const refused = run(syncArgs, menv);
  check("클라우드가 쓰기 가능이면 sync 거절", refused.code !== 0 && /쓰기 가능/.test(refused.err + refused.out));
  const img = new TextEncoder().encode("synthetic-cloud-made-image");
  const cup = await api(BASE, ED, "upload_media", { filename: "cloud.webp", data_base64: Buffer.from(img).toString("base64") });
  // "이번 주" = 오늘(한국 시간) 이후 가장 가까운 날 → 오늘 날짜로 만든다(합성 Base는 더 뒤 날짜).
  const { todayKst } = await import("../../core/tools/cloud-pull.tools.js");
  const csvc = await api(BASE, ED, "create_service", { title: "합성 클라우드 예배", date: todayKst(), worship_part: "1부" });
  const cid = csvc.body.service_id;
  await api(BASE, ED, "add_slide", { service_id: cid, elements: [{ type: "text", text: "클라우드에서 만든 장", x: 0, y: 0, w: 1, h: 1 }] });
  await api(BASE, ED, "add_slide", { service_id: cid, elements: [{ type: "image", url: cup.body.url, x: 0, y: 0, w: 1, h: 1 }] });
  const cb = (await api(BASE, RV, "get_service", { service_id: base.id })).body.slides;
  await api(BASE, ED, "set_slide_elements", { slide_id: cb[1].id, elements: [{ type: "text", text: "클라우드에서 고친 장", x: 0, y: 0, w: 1, h: 1 }] });
  await api(BASE, AD, "remove_slide", { slide_id: cb[2].id });
  check("클라우드에서 편집(첨부·새 예배·장 고침·장 지움)", cup.status === 200 && /^\/uploads\/[0-9a-f]{64}\.webp$/.test(cup.body.url ?? "") && !!cid, cup.body.url);

  // ── ⑤ 읽기 전용 설치판이 이번 주 예배 받기 ──────────────────────────────────────────────
  const cfg = join(work, "cloud.json");
  writeFileSync(cfg, JSON.stringify({ mcpServers: { lyra: { type: "http", url: `${BASE}/mcp`, headers: { "x-lyra-dev-user": RV } } } }));
  const pulled = cli(inst, "pull_cloud_service", {}, { LYRA_CLOUD_CONFIG: cfg });
  const ps = pulled.value?.services?.[0];
  const mirror = ps ? cli(inst, "get_service", { service_id: ps.local_id }).value : null;
  const mirrorFile = mirror?.slides?.[1]?.elements?.[0]?.url;
  const mirrorBytes = mirrorFile && existsSync(join(inst, mirrorFile.slice(1))) ? readFileSync(join(inst, mirrorFile.slice(1))) : null;
  check("읽기 전용 설치판: 클라우드에서 이번 주 예배 받기", pulled.code === 0 && ps?.cloud_id === cid && mirror?.slides?.length === 2 && mirrorBytes && sha(mirrorBytes) === mirrorFile.slice(9, 73),
    ps ? `${ps.title} · ${ps.slides}장 · 첨부 새로 ${ps.files.downloaded}` : (pulled.err || pulled.out).slice(-200));
  const pulled2 = cli(inst, "pull_cloud_service", {}, { LYRA_CLOUD_CONFIG: cfg });
  check("다시 받으면 예전 사본을 바꾼다", pulled2.code === 0 && pulled2.value.services[0].replaced?.deleted === ps?.local_id && pulled2.value.services[0].files.downloaded === 0);

  // ── ⑥ 되돌리기 → 설치판 서버로 띄워 대조 ───────────────────────────────────────────────
  const out = join(work, "rolled-back");
  const rb = run(["bun", "run", "cloud/migrate/rollback.js", "--url", BASE, "--out", out, "--base-data", inst], menv);
  const rrep = existsSync(join(out, "rollback-report.json")) ? JSON.parse(readFileSync(join(out, "rollback-report.json"), "utf8")) : null;
  check("rollback.js", rb.code === 0 && rrep?.ok, rrep ? `예배 ${rrep.services.total} · 첨부 복사 ${rrep.media.copied} · 받음 ${rrep.media.downloaded} · ${rrep.seconds}초` : (rb.err || rb.out).slice(-300));
  const lport = PORT + 100;
  const srv = Bun.spawn(["bun", "run", "server/index.js"], { cwd: REPO, env: { ...process.env, LYRA_DATA: out, PORT: String(lport), LYRA_OPEN: "0", LYRA_READONLY: "" }, stdout: "ignore", stderr: "ignore" });
  const LOCAL = `http://127.0.0.1:${lport}`;
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${LOCAL}/api/tools/whoami`, { method: "POST", body: "{}" })).ok) break; } catch {} await Bun.sleep(250); }
    const lw = (await api(LOCAL, "x", "whoami")).body;
    check("되돌린 폴더로 설치판 서버 시작 · 편집 가능", lw.readonly === false);
    const cl = (await api(BASE, RV, "list_services")).body, ll = (await api(LOCAL, "x", "list_services")).body;
    const strip = (s) => ({ title: s.title, date: s.date, worship_part: s.worship_part, theme_id: s.theme_id, tracks: s.tracks,
      slides: s.slides.map(({ id, position, background, elements, transition, hidden, rev }) => ({ id, position, background, elements, transition, hidden, rev })) });
    let same = 0, files = 0, filesOk = 0;
    for (const s of cl) {
      const a = (await api(BASE, RV, "get_service", { service_id: s.id })).body;
      const b = (await api(LOCAL, "x", "get_service", { service_id: s.id })).body;
      if (JSON.stringify(strip(a)) === JSON.stringify(strip(b))) same++;
      for (const m of JSON.stringify(b.slides).matchAll(/\/uploads\/([0-9a-f]{64})\.[a-z0-9]+/g)) {
        files++;
        const res = await fetch(`${LOCAL}${m[0]}`);
        if (res.ok && sha(new Uint8Array(await res.arrayBuffer())) === m[1]) filesOk++;
      }
    }
    check("예배마다 슬라이드가 클라우드와 같다", cl.length === ll.length && same === cl.length, `${same}/${cl.length}`);
    check("첨부를 설치판 서버가 내준다(sha256 = 이름)", files > 0 && files === filesOk, `${filesOk}/${files}`);
    const ls = (await api(LOCAL, "x", "get_service", { service_id: cid })).body;
    check("클라우드에서 만든·고친 것이 설치판에 있다", ls.slides?.length === 2 && JSON.stringify((await api(LOCAL, "x", "get_service", { service_id: base.id })).body.slides).includes("클라우드에서 고친 장"));
  } finally { srv.kill(); await srv.exited; }
} catch (e) {
  check("예외 없이 끝남", false, e.stack?.split("\n").slice(0, 3).join(" "));
} finally {
  await stopCloud();
}

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과 · 작업 폴더 ${work}`);
process.exit(bad.length ? 1 : 0);
