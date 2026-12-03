#!/usr/bin/env bun
// 주보 조립 회귀 — 도구로 옮기기 **전의 스크립트**(git에서 꺼낸다)와 build_weekly_service를 같은 스펙·같은 데이터로
// 돌려 비교한다(설계 7.1 ⑨). 셋을 본다:
//   ① 예전 스크립트(실제 실행) 출력 줄 = 새 도구 dry_run 출력 줄   ("✓ …" · "삭제 N장 · 최종 M장" · "손대지 않음")
//   ② 새 도구 dry_run 출력 줄 = 새 도구 실제 실행 출력 줄
//   ③ 예전 스크립트가 만든 예배 = 새 도구가 만든 예배 (예배 정보 + 슬라이드 하나하나, id·rev·시각·새 업로드 이름만 빼고)
//
//   bun run tests/weekly-regression.js <데이터폴더(사본)> <spec.json>… [--base <id>] [--legacy-ref <git ref>]
//
// ⚠️ 데이터 폴더는 반드시 **사본**을 준다. 스펙마다 그 사본을 임시 폴더 두 곳에 다시 복사해 쓰므로 사본도 바뀌지 않는다.
// 출력에는 **개수·줄 번호만** 찍는다 — 실데이터로 돌려도 가사·이름 같은 내용이 화면에 나오지 않는다.
// bun test(tests/weekly.test.js)는 합성 데이터로 같은 함수를 부른다.
import { cpSync, mkdtempSync, rmSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Database } from "bun:sqlite";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// 도구로 옮기기 직전의 스크립트(찬송 가사 영상 배경 863866f 포함) — 이 PR의 기준 커밋.
export const LEGACY_REF = "7732959b9a73fb1b8cf8dcc0550749f352b2d9e9";

// 예전 스크립트를 임시 폴더에 꺼낸다. CLI는 **지금 저장소의 것**을 부르게 경로만 바꾼다(비교 대상은 조립 로직이다).
// 백업 파일(data/base-backups)은 그 임시 폴더 안에 떨어진다.
function legacyScript(ref, dir) {
  const r = Bun.spawnSync(["git", "-C", ROOT, "show", `${ref}:scripts/build-weekly-service.js`]);
  if (r.exitCode !== 0) throw new Error(`git show ${ref} 실패 — 예전 스크립트를 꺼내려면 git 기록이 필요합니다: ${r.stderr}`);
  let src = r.stdout.toString();
  const patches = [
    ['const CLI = new URL("../adapters/cli.js", import.meta.url).pathname;', `const CLI = ${JSON.stringify(join(ROOT, "adapters/cli.js"))};`],
    ['const ROOT = new URL("..", import.meta.url).pathname;', `const ROOT = ${JSON.stringify(dir + "/")};`],
  ];
  for (const [a, b] of patches) {
    if (!src.includes(a)) throw new Error(`예전 스크립트에서 바꿀 줄을 못 찾음: ${a}`);
    src = src.replace(a, b);
  }
  const p = join(dir, "legacy-build-weekly-service.js");
  writeFileSync(p, src);
  return p;
}

async function run(cmd, env, cwd) {
  const p = Bun.spawn(cmd, { env: { ...process.env, LYRA_OPEN: "0", ...env }, cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

// 비교할 줄만: "✓ …"·"· …"(번호 없는 찬송·손대지 않음)·"삭제 N장 · 최종 M장". "주의:" 묶음(새 도구만의 경고)은 뺀다.
export function reportLines(out) {
  const keep = [];
  let skip = false;
  for (const line of out.split("\n")) {
    if (line === "주의:") { skip = true; continue; }
    if (!line.trim() || /^\S/.test(line)) skip = false;
    if (skip) continue;
    if (/^  [✓·] /.test(line) || /^삭제 \d+장 · 최종 \d+장$/.test(line)) keep.push(line);
  }
  return keep;
}
const createdId = (out) => out.match(/^예배 생성: .*\(([0-9A-Z]+)\)\s*$/m)?.[1] ?? null;

// 만들어진 예배를 비교 가능한 모양으로(id·rev·시각·누가 썼나 제외). 원본 사본에 없던 업로드 파일 이름은 가린다.
function serviceShape(dbPath, id, knownUploads) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const s = db.query("SELECT title, date, worship_part, theme_id, theme_overrides, transition, tracks FROM services WHERE id = ?").get(id);
    if (!s) return null;
    const mask = (v) => JSON.parse(JSON.stringify(v ?? null).replace(/\/uploads\/([^"?#]+)/g, (m, f) => (knownUploads.has(f) ? m : "/uploads/<new>")));
    const tracks = (JSON.parse(s.tracks || "[]") || []).map(({ id: _, start_slide_id, end_slide_id, ...t }) => t);
    const pos = new Map(db.query("SELECT id, position FROM slides WHERE service_id = ?").all(id).map((r) => [r.id, r.position]));
    const trackPos = (JSON.parse(s.tracks || "[]") || []).map((t) => [pos.get(t.start_slide_id) ?? null, pos.get(t.end_slide_id) ?? null]);
    const slides = db.query("SELECT background, elements, transition, hidden FROM slides WHERE service_id = ? ORDER BY position").all(id)
      .map((r) => mask({ background: JSON.parse(r.background || "null"), elements: JSON.parse(r.elements || "[]"), transition: r.transition, hidden: r.hidden }));
    return { info: { ...s, tracks: mask(tracks), trackPos, theme_overrides: s.theme_overrides }, slides };
  } finally {
    db.close();
  }
}

// 스펙 하나 비교. 결과에는 개수·위치만 담는다.
export async function compareOne({ dataDir, spec, base, legacyRef = LEGACY_REF }) {
  const work = mkdtempSync(join(tmpdir(), "lyra-weekly-"));
  try {
    const A = join(work, "legacy"), B = join(work, "tool");
    cpSync(dataDir, A, { recursive: true });
    cpSync(dataDir, B, { recursive: true });
    const knownUploads = new Set(existsSync(join(dataDir, "uploads")) ? readdirSync(join(dataDir, "uploads")) : []);
    const legacy = legacyScript(legacyRef, work);
    const wrapper = join(ROOT, "scripts/build-weekly-service.js");
    const baseArgs = base ? ["--base", base] : [];

    // 예전 스크립트(A)와 새 도구(B)는 서로 다른 사본이라 동시에 돌린다. B에서는 dry_run → 실제 실행 순서.
    const [old, [dry, neu]] = await Promise.all([
      run(["bun", "run", legacy, spec, ...baseArgs], { LYRA_DATA: A }, work),
      (async () => [await run(["bun", "run", wrapper, spec, ...baseArgs, "--dry-run"], { LYRA_DATA: B }, ROOT),
        await run(["bun", "run", wrapper, spec, ...baseArgs], { LYRA_DATA: B }, ROOT)])(),
    ]);
    const fail = [old, dry, neu].map((r, i) => (r.code ? `${["legacy", "dry_run", "tool"][i]} 종료코드 ${r.code}: ${r.err.trim().split("\n").pop()}` : null)).filter(Boolean);
    if (fail.length) return { spec, ok: false, error: fail.join(" / ") };

    const L = reportLines(old.out), D = reportLines(dry.out), N = reportLines(neu.out);
    const firstDiff = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) return i; return -1; };
    const sa = serviceShape(join(A, "worship.db"), createdId(old.out), knownUploads);
    const sb = serviceShape(join(B, "worship.db"), createdId(neu.out), knownUploads);
    const slideDiffs = [];
    const n = Math.max(sa?.slides.length ?? 0, sb?.slides.length ?? 0);
    for (let i = 0; i < n; i++) if (JSON.stringify(sa?.slides[i]) !== JSON.stringify(sb?.slides[i])) slideDiffs.push(i);
    const infoEqual = JSON.stringify(sa?.info) === JSON.stringify(sb?.info);
    const res = {
      spec,
      lines: { legacy: L.length, dry_run: D.length, tool: N.length, legacy_vs_dry: firstDiff(L, D), dry_vs_tool: firstDiff(D, N) },
      slides: { legacy: sa?.slides.length ?? null, tool: sb?.slides.length ?? null, differing: slideDiffs.length, first: slideDiffs[0] ?? -1 },
      service_info_equal: infoEqual,
    };
    res.ok = res.lines.legacy_vs_dry === -1 && res.lines.dry_vs_tool === -1 && !slideDiffs.length && infoEqual && sa != null;
    return res;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const val = (f) => { const i = argv.indexOf(f); return i > -1 ? argv[i + 1] : undefined; };
  const flagged = new Set([val("--base"), val("--legacy-ref")].filter(Boolean));
  const [dataDir, ...specs] = argv.filter((a) => !a.startsWith("--") && !flagged.has(a));
  if (!dataDir || !specs.length) {
    console.error("usage: bun run tests/weekly-regression.js <data-copy-dir> <spec.json>… [--base <id>] [--legacy-ref <ref>]");
    process.exit(1);
  }
  let bad = 0;
  for (const spec of specs) {
    const r = await compareOne({ dataDir, spec, base: val("--base"), legacyRef: val("--legacy-ref") || LEGACY_REF });
    if (!r.ok) bad++;
    console.log(JSON.stringify({ ...r, spec: spec.split("/").slice(-2).join("/") }));
  }
  console.log(bad ? `${bad}/${specs.length} 다름` : `${specs.length}/${specs.length} 같음`);
  process.exit(bad ? 1 : 0);
}
