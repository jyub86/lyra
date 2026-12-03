#!/usr/bin/env bun
// 주보 스펙(JSON) → 그 주 예배 순서. 사람이 쓰는 **얇은 래퍼**다 — 조립은 Registry 도구
// build_weekly_service(core/tools/weekly.tools.js)가 한다(설계 3.7.6). 같은 도구를 MCP·CLI로도 부를 수 있다.
//
//   bun run scripts/build-weekly-service.js spec.json [--base <service_id>] [--dry-run] [--json]
//
// 예전에는 이 스크립트가 CLI를 70~110번 새 프로세스로 불렀고, 중간에 실패하면 반쯤 만든 예배가 남았다.
// 이제 도구가 메모리에서 다 조립한 뒤 Base 스냅샷 + 새 예배를 한 트랜잭션으로 쓴다.
// Base 백업도 data/base-backups/*.json 파일 대신 service_snapshots 표에 남는다(get_service_snapshots).
//
// 이 래퍼가 하는 일은 둘뿐: ① 스펙의 광고 image가 이 컴퓨터의 파일 경로면 upload_media로 먼저 올려 url로 바꾸고
// ② 도구 결과를 예전 출력 형식으로 찍는다. 설치판 런타임(data/)을 그대로 쓴다(LYRA_DATA로 바꿀 수 있다).
// 설치판이 은퇴할 때 함께 은퇴한다.

import "../core/runtime/local.js";
import { existsSync } from "node:fs";
import { loadTools, execute, makeCtx } from "../core/tools/registry.js";
import { localActor } from "../core/tools/access.js";

const BASE_DEFAULT = "01M1REMSR89K6JX6FV001EEA90"; // "2026-09-06 주일오전예배_Base"

const args = process.argv.slice(2);
const specPath = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--base");
if (!specPath) die("사용법: build-weekly-service.js <spec.json> [--base <service_id>] [--dry-run] [--json]");
const BASE = valueOf("--base") || BASE_DEFAULT;
const DRY = args.includes("--dry-run");
const JSON_OUT = args.includes("--json");

const spec = JSON.parse(await Bun.file(specPath).text());
for (const k of ["date", "hymn1", "hymn2", "reading", "scripture", "sermon"]) {
  if (!spec[k]) die(`스펙에 '${k}' 없음`);
}
const hymnLabel = (h) => (h.number ? `찬송 ${h.number}장` : "찬송");

await loadTools();
const ctx = makeCtx({ actor: localActor("cli", "cli") });

// ① 광고 이미지: 로컬 파일 경로 → 저장소에 올리고 url로. dry-run은 아무것도 쓰지 않으므로 올리지 않는다.
const localImages = new Set();
for (const a of spec.announcements || []) {
  if (!a.image || a.image.startsWith("/uploads/")) continue;
  if (!existsSync(a.image)) die(`광고 이미지 파일이 없습니다: ${a.image}`);
  if (DRY) { localImages.add(a.image); continue; }
  const bytes = await Bun.file(a.image).arrayBuffer();
  const up = await execute("upload_media", { filename: `ann-${spec.date}.png`, data_base64: Buffer.from(bytes).toString("base64") }, ctx);
  a.image = up.url;
}

let r;
try {
  r = await execute("build_weekly_service", { spec, base_service_id: BASE, dry_run: DRY }, ctx);
} catch (e) {
  die(e.message);
}

if (JSON_OUT) {
  process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  process.exit(0);
}

// ② 예전 출력 형식
const snap = r.snapshot_id ? `스냅샷 → ${r.snapshot_id} (get_service_snapshots)` : "dry-run이라 스냅샷 없음";
console.log(`Base 점검 OK (${r.base.slides}장) · ${snap}`);
console.log(DRY ? `[dry-run] "${r.title}" — 아무것도 쓰지 않았습니다` : `예배 생성: ${r.title}  (${r.service_id})`);
r.edits.forEach((e) => console.log("  ✓", e));
r.announcements.forEach((a) => console.log("  ✓ 광고:", a));
for (const [key, h] of [["hymn1", spec.hymn1], ["hymn2", spec.hymn2]]) {
  if (!h.number) console.log(`  · ${hymnLabel(h)} "${h.title}" — 번호 없음, 가사 생성 건너뜀`);
  else console.log(`  ✓ ${hymnLabel(h)} 가사 ${r.blocks[key]}장`);
}
if (r.hymn_design?.applied) {
  console.log(`  ✓ 찬송 가사 ${r.hymn_design.applied}장에 Base 디자인 적용${r.hymn_design.background === "video" ? " (영상 배경 포함)" : ""}`);
}
console.log(`  ✓ 교독문 ${spec.reading.number}번 ${r.blocks.reading}장`);
console.log(`  ✓ 성경봉독 ${spec.scripture.ref_text} ${r.blocks.bible}장`);
console.log(`\n삭제 ${r.removed}장 · 최종 ${r.total}장`);

const warnings = r.warnings.filter((w) => ![...localImages].some((p) => w.includes(p)));
if (localImages.size) warnings.unshift(`광고 이미지 ${localImages.size}개는 실제 실행 때 올립니다`);
if (warnings.length) {
  console.log(`\n주의:`);
  warnings.forEach((w) => console.log("  ·", w));
}
if (r.todo.length) {
  console.log(`\n손대지 않음 — 확인 필요:`);
  r.todo.forEach((t) => console.log("  ·", t));
}
if (!DRY) console.log(`\n편집기: http://localhost:4321/editor/  (예배 선택: ${r.title})`);

function valueOf(flag) { const i = args.indexOf(flag); return i > -1 ? args[i + 1] : null; }
function die(msg) { console.error("에러:", msg); process.exit(1); }
