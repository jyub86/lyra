#!/usr/bin/env bun
// 주보 스펙 하나 → 그 주일의 1부·2부 예배를 클라우드에 만들고, 빠진 것을 **파일로** 적는다(2027 순서).
//
//   bun run scripts/weekly-services.js build <spec.json> [--dry-run] [--part 1|2] [--any-date]
//   bun run scripts/weekly-services.js start                 # 보고 파일을 "실행 중"으로(cron이 맨 먼저)
//   bun run scripts/weekly-services.js finish                # cron 마지막 — 아직 안 끝났으면 저장된 스펙으로 마저 만든다
//   bun run scripts/weekly-services.js fail "<이유>"          # cron이 미리 실패했을 때
//
// 보고(작업 창을 열지 않아도 읽는 곳):
//   data/bulletins/latest-report.json · latest-report.md   ← 늘 이번 실행 것
//   data/bulletins/<날짜>/report.json · report.md          ← 날짜별 사본 (--dry-run은 dry-run-report.* 만 쓴다)
//   읽는 쪽은 date가 이번 주일이고 status가 ok | partial일 때만 쓸 것(running · failed = 아직/실패).
//
// 해석(주보 읽기)은 Claude가 spec.json으로 끝내고, Lyra에 쓰는 일은 전부 이 스크립트가 한다. 두 번 돌려도 예배는 하나씩이다
// (도구 build_weekly_service가 그 날짜·그 부의 예배가 있으면 만들지 않는다) → 시간 초과 뒤 다시 불러도 안전하다.
//
// 설정 ~/.config/lyra/weekly.json (LYRA_WEEKLY_CONFIG) — 해마다 한 칸. 없는 해면 만들지 않고 크게 실패한다:
//   { "2027": { "bases": { "1": "<1부 Base id>", "2": "<2부 Base id>" }, "theme_praise": { "title": "<곡 이름>", "pages": 12 },
//               "covers": [ 기간마다 표지 영상 · 마지막 그림 — scripts/weekly-cover.js ] } }
//
// 종료코드: 0 둘 다 됨 · 7 하나만 됨 · 2 사용법/설정/스펙 · 3 인증 · 4 연결 · 6 도구 오류
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { client, target, uploadFile } from "./lyra-remote.js";
import { resolveCover, reportCover } from "./weekly-cover.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const reportDir = () => process.env.LYRA_LOG_DIR || join(ROOT, "data/bulletins");
const configPath = () => process.env.LYRA_WEEKLY_CONFIG || join(homedir(), ".config/lyra/weekly.json");
const CALL_TIMEOUT = Number(process.env.LYRA_CALL_TIMEOUT_MS) || 60_000;

export class Stop extends Error { constructor(exit, msg) { super(msg); this.exit = exit; } }

// 다가오는 주일(KST). 주일 당일이면 그날.
export function comingSunday(now = Date.now()) {
  const d = new Date(now + 9 * 3600_000);
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  return d.toISOString().slice(0, 10);
}
const kst = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

export function loadWeeklyConfig(date, path = configPath()) {
  if (!existsSync(path)) throw new Stop(2, `설정 파일이 없습니다: ${path} (docs/weekly-bulletin-2027.md 참고)`);
  let all;
  try { all = JSON.parse(readFileSync(path, "utf8")); } catch (e) { throw new Stop(2, `설정 파일을 읽지 못했습니다(${path}): ${e.message}`); }
  const c = all[date.slice(0, 4)];
  if (!c?.bases?.["1"] || !c?.bases?.["2"]) throw new Stop(2, `${path}에 ${date.slice(0, 4)}년의 bases(1부·2부 Base 예배 id)가 없습니다`);
  return c;
}

export function readSpec(path) {
  let spec;
  try { spec = JSON.parse(readFileSync(path, "utf8")); } catch (e) { throw new Stop(2, `스펙을 읽지 못했습니다(${path}): ${e.message}`); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(spec?.date || "")) throw new Stop(2, `스펙의 date가 YYYY-MM-DD가 아닙니다: ${spec?.date}`);
  return spec;
}

// ── 보고 ────────────────────────────────────────────────────────────────────────
function save(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);   // 읽는 쪽이 반쯤 쓴 파일을 보지 않게
}
const readJson = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; } };

export const HOW_TO_FILL = "곡·가사를 넣을 때마다 get_service_outline으로 지금 순서를 다시 읽고, slots의 before_slide_id가 있는 번호(0부터)를 " +
  "position으로 준다(add_library_slides 등). 그러면 그 장 바로 앞에 들어간다. position_now는 만든 직후의 번호라 다른 곡을 넣으면 밀린다.";

// latest = 이번 실행 것(늘 같은 자리), dated = 날짜별 사본. 만든 예배가 없는 실행(시작 표시·연결 실패)은 날짜별 사본을 덮지 않는다 —
// 거기엔 앞 실행이 만든 예배의 "확인할 것"이 들어 있다(carry가 읽는다).
export function writeReport(report, { dryRun = false, latest = true, dated = true, dir = reportDir() } = {}) {
  report.updated_at = kst(Date.now()) + " KST";   // 화면에 찍는 것도 같은 값을 쓴다(build가 report를 그대로 돌려준다)
  const r = report;
  const json = JSON.stringify(r, null, 2) + "\n", md = toMarkdown(r);
  const name = dryRun ? "dry-run-report" : "report";
  const targets = [...(dated ? [join(dir, r.date, name)] : []), ...(latest && !dryRun ? [join(dir, "latest-report")] : [])];
  for (const t of targets) { save(`${t}.json`, json); save(`${t}.md`, md); }
  return targets.map((t) => `${t}.md`);
}

const STATUS_KO = { running: "실행 중", ok: "1부·2부 모두 준비됨", partial: "한 부만 준비됨", failed: "실패", "dry-run": "미리 보기(만들지 않음)" };
const PART_KO = { created: "새로 만듦", exists: "이미 있어 그대로 둠", planned: "미리 보기", failed: "만들지 못함" };
export function toMarkdown(r) {
  const out = [`# ${r.date} 주일예배 자동 준비 — ${STATUS_KO[r.status] || r.status}`, "", `고친 때: ${r.updated_at || ""}`];
  if (r.error) out.push("", `**오류:** ${r.error}`);
  const list = (head, items) => { if (items?.length) out.push("", `### ${head}`, ...items.map((x) => `- ${x}`)); };
  for (const p of r.parts || []) {
    out.push("", `## ${p.part}부 — ${PART_KO[p.status] || p.status}`);
    if (p.service_id) out.push("", `${p.title} · ${p.total}장 · 예배 id \`${p.service_id}\``);
    else if (p.total) out.push("", `${p.title} · ${p.total}장`);
    if (p.error) out.push("", `**오류:** ${p.error}`);
    if (p.existing) out.push("", `이미 있는 예배: ${p.existing.title} (\`${p.existing.service_id}\`) — 실제로 돌리면 새로 만들지 않습니다.`);
    if (p.cover) out.push("", `${r.status === "dry-run" ? "" : "만들 때 쓴 "}표지 영상: ${p.cover.video} · 마지막 그림: ${p.cover.closing}`);
    list("아직 빈 것", (p.missing || []).map((m) => m.label));
    list("라이브러리에 없는 찬송·찬양", (p.not_in_library || []).map((h) =>
      `${h.where ? `${h.where} ` : ""}${h.number ? `${h.number}장 ` : ""}${h.title ? `"${h.title}"` : ""} — ${h.used === "lyrics" ? "가사 장으로 대신 넣음" : "넣지 못함"}`));
    list("확인해 주세요", p.checks);
    list("알림", p.warnings);
    if (p.order) out.push("", `순서: ${p.order.map((o) => `${o.label}${o.slides > 1 ? `(${o.slides})` : ""}`).join(" · ")}`);
  }
  list("주보를 읽으며 남긴 메모", r.notes);
  return out.join("\n") + "\n";
}

// 이미 있는 예배를 다시 물으면 도구는 지금 장에서 알 수 있는 것만 준다 → 같은 예배를 만든 앞 보고의 나머지(확인할 것 등)를 잇는다.
function carry(now, before, plan) {
  if (now.status !== "exists") return now;
  // 앞 보고가 없으면(만든 뒤 답을 못 받았거나 도중에 죽었다) 이번 미리 보기가 같은 스펙의 같은 내용을 안다
  if (before?.service_id !== now.service_id) before = now.by_tool && plan?.status === "planned" ? { ...plan, service_id: now.service_id, status: "exists" } : null;
  if (!before) return now;
  const slotKeys = new Set((now.slots || []).map((s) => s.key));
  return {
    ...now,
    status: before.status === "created" ? "created" : now.status,
    missing: [...(before.missing || []).filter((m) => !slotKeys.has(m.key)), ...(now.missing || [])],
    not_in_library: before.not_in_library ?? now.not_in_library,
    checks: before.checks, warnings: before.warnings, order: before.order, ...(before.cover ? { cover: before.cover } : {}),
  };
}

// ── 만들기 ──────────────────────────────────────────────────────────────────────
// 파일을 올릴 때는 크기만큼 더 기다린다(초당 100KB로 잡는다)
const timedFetch = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(Math.round(CALL_TIMEOUT + (init.body?.byteLength ?? 0) / 100)) });
const connect = () => client({ fetchImpl: timedFetch });

// 연결이 끊기거나 늦으면 한 번 더 — 앞 호출이 실제로는 성공했어도 도구가 "이미 있음"으로 답한다.
async function callTwice(c, args) {
  try { return await c.call("build_weekly_service", args); }
  catch (e) { if (e.exit !== 4) throw e; return await c.call("build_weekly_service", args); }
}

/**
 * @param partial true면 한 부의 계획이 실패해도 나머지를 만든다(cron의 마지막 시도). 기본은 하나라도 틀리면 아무것도 만들지 않는다 —
 *   스펙을 고쳐 다시 돌릴 수 있는데 틀린 채로 한쪽이 먼저 만들어지면 그쪽은 고쳐지지 않는다.
 */
export async function build({ spec, specDir = ".", config, c, dryRun = false, parts = [1, 2], partial = false, unverified = null, latest = true, dir = reportDir() }) {
  const { notes, ...clean } = structuredClone(spec);
  clean.theme_praise ??= config.theme_praise;
  const report = { date: spec.date, status: "failed", started_at: kst(Date.now()) + " KST", how_to_fill: HOW_TO_FILL, parts: [],
    notes: (Array.isArray(notes) ? notes : notes ? [notes] : []).map(String) };
  const finish = (error) => {
    if (error) report.error = error.message;
    const done = report.parts.filter((p) => p.status === "created" || p.status === "exists").length;
    report.status = dryRun ? (error || report.parts.some((p) => p.status === "failed") ? "failed" : "dry-run") : done === 2 ? "ok" : done ? "partial" : "failed";
    report.files = writeReport(report, { dryRun, latest, dated: dryRun || report.parts.length > 0, dir });
    return report;
  };
  const before = readJson(join(dir, spec.date, "report.json"));
  try {
    const local = [];
    for (const a of clean.announcements || []) {
      if (!a.image || a.image.startsWith("/uploads/")) continue;
      const file = isAbsolute(a.image) ? a.image : [resolve(specDir, a.image), resolve(ROOT, a.image)].find(existsSync) ?? resolve(specDir, a.image);
      if (!existsSync(file) && partial) {   // 마지막 시도 — 그림 하나 때문에 예배 둘을 다 못 만들지는 않는다
        report.notes.push(`광고 그림을 찾지 못해 넣지 않았습니다: ${a.image}`);
        delete a.image;
        continue;
      }
      if (!existsSync(file)) throw new Stop(2, `광고 이미지가 없습니다: ${a.image}`);
      if (dryRun) local.push(a.image);   // 미리 보기는 올리지 않는다
      else a.image = (await uploadFile(c, file)).url;
    }
    // 표지는 미리 보기에서만 계획과 함께 묻는다 — 실제 실행은 계획이 맞고 새로 만들 예배가 있을 때 올린다
    const coverOf = (upload) => resolveCover(c, config.covers, spec.date, { dir: dirname(configPath()), upload });
    let cover = dryRun ? await coverOf(false) : null;
    const args = (part) => ({ spec: clean, part, base_service_id: config.bases[String(part)], ...(cover?.args ? { cover: cover.args } : {}) });
    const plans = [];
    for (const part of parts) {
      try {
        const plan = await callTwice(c, { ...args(part), dry_run: true });
        // 예전 Worker는 모르는 인자 part를 무시하고 **통합 순서**를 만든다 → 여기서 멈춘다
        if (plan?.part !== part) throw new Stop(6, "클라우드 Lyra가 아직 예전 버전이라 1부·2부를 따로 만들 수 없습니다 — 배포가 필요합니다");
        // 파일이 이 컴퓨터에 있는 것은 확인했다 — 도구의 "저장소에 없습니다"는 여기선 문제가 아니다
        if (local.length) plan.warnings = [...(plan.warnings || []).filter((w) => !local.some((f) => w.includes(`저장소에 없습니다: ${f} `))), `광고 이미지 ${local.length}개는 실제로 돌릴 때 올립니다`];
        plans.push(dryRun ? reportCover(plan, cover, plan) : plan);
      } catch (e) {
        if (e instanceof Stop || e.exit === 3 || e.exit === 4) throw e;
        plans.push({ part, status: "failed", error: e.message, exit: e.exit ?? 6 });
      }
    }
    if (dryRun) { report.parts = plans; return finish(); }
    const hold = !partial && plans.some((p) => p.status === "failed");
    cover = await coverOf(!hold && plans.some((p) => !p.existing));
    for (const plan of plans) {
      if (hold && plan.status !== "failed" && !plan.existing) {
        report.parts.push({ part: plan.part, status: "failed", error: "다른 부의 스펙이 틀려 아직 만들지 않았습니다 — 고쳐서 다시 돌리면 함께 만듭니다" });
        continue;
      }
      // 계획이 실패한 부도 한 번 부른다: 이미 만들어 둔 예배면 도구가 스펙을 보지 않고 "이미 있음"으로 답하고, 아니면 같은 오류가 난다
      try {
        const old = before?.parts?.find((p) => p.part === plan.part);
        const { cover: used, ...now } = await callTwice(c, args(plan.part)), p = carry(now, old, plan);
        // 표지 이야기는 만든 때의 보고에 한 번 — 그 보고가 없으면(만든 뒤 끊겼다) 지금 들어 있는 것을 보고 적는다
        const tell = now.status === "created" || (now.by_tool && old?.service_id !== now.service_id);
        report.parts.push(tell ? reportCover(p, cover, { status: now.status, cover: used }) : p);
      }
      catch (e) { report.parts.push({ part: plan.part, status: "failed", error: e.message, exit: e.exit ?? 6 }); }
    }
    if (unverified) for (const p of report.parts) if (p.service_id && !(p.checks || []).includes(unverified)) p.checks = [unverified, ...(p.checks || [])];
    // 한 부만 돌렸으면 다른 부의 앞 결과를 남긴다
    report.parts.push(...(before?.parts || []).filter((p) => !parts.includes(p.part)));
    report.parts.sort((a, b) => a.part - b.part);
    return finish();
  } catch (e) {
    report.exit = e.exit ?? 1;
    return finish(e);
  }
}

const exitOf = (r) => (r.status === "ok" || r.status === "dry-run" ? 0 : r.status === "partial" ? 7 : r.exit ?? r.parts?.find((p) => p.exit)?.exit ?? 6);

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = (k) => rest.includes(k);
  const date = comingSunday();
  const skeleton = (status, error) => ({ date, status, started_at: kst(Date.now()) + " KST", ...(error ? { error } : {}), how_to_fill: HOW_TO_FILL, parts: [] });
  if (cmd === "start") { writeReport(skeleton("running"), { dated: false }); return 0; }
  if (cmd === "fail") { writeReport(skeleton("failed", rest.join(" ") || "이유를 모릅니다 — cron.log를 확인하세요"), { dated: false }); return 0; }
  if (cmd !== "build" && cmd !== "finish") throw new Stop(2, "사용법: weekly-services.js build <spec.json> [--dry-run] [--part 1|2] [--any-date] | start | finish [--claude-exit N] | fail <이유>");

  const done = (r) => {
    console.log(toMarkdown(r));
    console.log(`보고 파일: ${r.files?.join(" · ") ?? ""}`);
    return exitOf(r);
  };
  if (cmd === "finish") {
    const claudeExit = flag("--claude-exit") ? Number(rest[rest.indexOf("--claude-exit") + 1]) : 0;
    const latest = readJson(join(reportDir(), "latest-report.json"));
    if (latest?.date === date && latest.status === "ok") { console.log(`이미 끝남: ${date}`); return 0; }
    const path = join(reportDir(), date, "spec.json");
    try {
      if (!existsSync(path)) throw new Stop(2, `이번 주일(${date}) 주보를 읽은 스펙이 없습니다 — 주보가 아직 안 올라왔거나 읽지 못했습니다. cron.log를 확인하세요`);
      const spec = readSpec(path);
      if (spec.date !== date) throw new Stop(2, `스펙의 날짜(${spec.date})가 이번 주일(${date})이 아닙니다`);
      return done(await build({ spec, specDir: dirname(path), config: loadWeeklyConfig(date), c: connect(), partial: true,
        unverified: claudeExit ? `주보를 읽던 Claude가 도중에 멈춰(종료코드 ${claudeExit}) 마지막 확인을 못 한 스펙으로 만들었습니다 — 이름·번호·장절을 주보와 맞춰 봐 주세요` : null }));
    } catch (e) { writeReport(skeleton("failed", e.message), { dated: false }); throw e; }
  }
  const path = rest.find((a, i) => !a.startsWith("--") && rest[i - 1] !== "--part");
  if (!path) throw new Stop(2, "spec.json 경로를 주세요");
  if (target() !== "cloud") throw new Stop(2, "1부·2부 예배는 클라우드에만 만듭니다 — 대상(~/.config/lyra/target)이 local입니다");
  const spec = readSpec(path);
  const dryRun = flag("--dry-run");
  if (spec.date !== date && !(dryRun || flag("--any-date"))) throw new Stop(2, `스펙의 날짜(${spec.date})가 이번 주일(${date})이 아닙니다 — 지난 주보인지 확인하세요(일부러면 --any-date)`);
  const only = flag("--part") ? Number(rest[rest.indexOf("--part") + 1]) : null;
  if (only !== null && only !== 1 && only !== 2) throw new Stop(2, "--part는 1 또는 2입니다");
  return done(await build({ spec, specDir: dirname(resolve(path)), config: loadWeeklyConfig(spec.date), c: connect(), dryRun, latest: spec.date === date, parts: only ? [only] : [1, 2] }));
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(`❌ ${e.message}`);
    process.exit(e.exit ?? 1);
  });
}
