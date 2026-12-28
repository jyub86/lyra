// 배포용 wrangler 설정을 만든다 — 주소(커스텀 도메인)는 공개 저장소에 두지 않는다.
//   bun run scripts/deploy-config.js <주소>      예: lyra.example.org
// → cloud/.wrangler.deploy.jsonc (git에 안 들어감). wrangler.jsonc에 아래만 더한다:
//   routes: [{ pattern: <주소>, custom_domain: true }]   (DNS 레코드·인증서를 Cloudflare가 만든다)
//   vars.LYRA_HOSTNAME = <주소>                         (원격 MCP의 Host·Origin 검사)
// 배포: npx wrangler deploy --config .wrangler.deploy.jsonc
//
// 스테이징(운영과 섞이지 않는 별도 Worker·DO·버킷 — 합성 데이터로 쓰기 경로를 배포 환경에서 확인할 때):
//   bun run scripts/deploy-config.js <스테이징 주소> --staging
//   = --name lyra-staging --bucket lyra-staging-media --writable --out .wrangler.staging.jsonc
// Worker 이름이 다르면 DO 이름공간도 따로 생긴다(같은 클래스 이름이어도 운영 DO와 저장소를 나누지 않는다).
//
// 자동 정리 스위치(v4.51 — LYRA_MEDIA_CLEANUP off|report|delete · LYRA_MEDIA_CLEANUP_MAX): wrangler.jsonc에는 두지 않고(기본 꺼짐) **이 파일이 만든 설정에 둔다**.
//   --media-cleanup <off|report|delete> [--media-cleanup-max <n>]. 환경변수 LYRA_MEDIA_CLEANUP · LYRA_MEDIA_CLEANUP_MAX는 **--staging일 때만** 받는다
//   (운영은 경고만 찍고 무시 — 셸에 남은 값이 지난번 운영 값을 덮지 않게). 운영 스위치가 바뀌면(어느 쪽이든) 전 → 후를 크게 찍고 파일 첫머리에 남겨 배포 직전에도 찍는다.
//   둘 다 없으면 **지난번에 만든 같은 설정 파일의 값을 이어받는다**(매번 새로 써도 스위치가 조용히 꺼지지 않게). 처음이면 꺼짐(변수 없음).
//   만들 때와 `bun run deploy`가 배포 직전에 그 값을 찍는다(scripts/show-deploy-vars.js). 대시보드 변수로 넣지 말 것 — keep_vars가 없어 다음 배포가 덮는다.
//   시험 시계(LYRA_MEDIA_CLEANUP_TEST_CLOCK · _CLOCK_DAYS)는 운영 설정으로 이어받지 않는다(--staging이면 이어받는다 — 주소로도 막힌다: church.js cleanupClock).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { cleanupLine, switchSummary } from "./deploy-vars.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k, dflt = null) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : dflt; };
const staging = args.includes("--staging");
const VALUED = new Set(["--name", "--bucket", "--out", "--media-cleanup", "--media-cleanup-max"]);
const host = String(args.find((a, i) => !a.startsWith("--") && !VALUED.has(args[i - 1])) || process.env.LYRA_HOSTNAME || "").trim().toLowerCase();
const name = opt("--name", staging ? "lyra-staging" : null);
const bucket = opt("--bucket", staging ? "lyra-staging-media" : null);
const writable = staging || args.includes("--writable");
const out = opt("--out", staging ? ".wrangler.staging.jsonc" : ".wrangler.deploy.jsonc");
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
  console.error("사용법: bun run scripts/deploy-config.js <주소> [--staging | --name <Worker> --bucket <R2> --writable --out <파일>]");
  process.exit(2);
}

// JSONC → JSON: 문자열 밖의 // 주석과 /* */ 주석, 끝 쉼표를 지운다.
export function stripJsonc(src) {
  let out = "", i = 0, inStr = false;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (inStr) { out += c; if (c === "\\") { out += n; i += 2; continue; } if (c === '"') inStr = false; i++; continue; }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { i = src.indexOf("*/", i + 2) + 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

if (!/^\.wrangler\.[a-z0-9-]+\.jsonc$/.test(out)) { console.error("--out은 .wrangler.<이름>.jsonc 형식(git 제외 규칙)"); process.exit(2); }

const base = JSON.parse(stripJsonc(readFileSync(join(HERE, "wrangler.jsonc"), "utf8")));

// 자동 정리 스위치 — 인자 > (스테이징만) 환경변수 > 지난번 파일
//   운영 설정은 셸 환경변수를 받지 않는다(스테이징 작업 중 export 해 둔 값이 운영으로 새지 않게) — report·delete로 바꾸려면 --media-cleanup 인자로만.
const prevSrc = (() => { try { return existsSync(join(HERE, out)) ? readFileSync(join(HERE, out), "utf8") : ""; } catch { return ""; } })();
const prevVars = (() => { try { return prevSrc ? JSON.parse(stripJsonc(prevSrc)).vars || {} : {}; } catch { return {}; } })();
// 아직 배포하지 않은 바뀜이 있으면(같은 파일을 다시 만든 경우) 그 "전" 값을 기준으로 둔다 — 배포 직전 경고가 사라지지 않게
const prevBaseline = (prevSrc.match(/^\/\/ 자동 정리 스위치 바뀜: (.+?) → /m) || [])[1] ?? switchSummary(prevVars);
const CLEANUP_KEYS = ["LYRA_MEDIA_CLEANUP", "LYRA_MEDIA_CLEANUP_MAX", ...(staging ? ["LYRA_MEDIA_CLEANUP_TEST_CLOCK", "LYRA_MEDIA_CLEANUP_CLOCK_DAYS"] : [])];
const cleanupVars = {};
const origin = {};
for (const k of CLEANUP_KEYS) if (prevVars[k] != null) { cleanupVars[k] = String(prevVars[k]); origin[k] = "지난번 설정에서 이어받음"; }
for (const [k, envK, flag] of [["LYRA_MEDIA_CLEANUP", "LYRA_MEDIA_CLEANUP", "--media-cleanup"], ["LYRA_MEDIA_CLEANUP_MAX", "LYRA_MEDIA_CLEANUP_MAX", "--media-cleanup-max"]]) {
  const arg = opt(flag);
  const env = process.env[envK];
  if (arg != null && arg !== "") { cleanupVars[k] = String(arg).trim(); origin[k] = "인자"; continue; }
  if (env == null || env === "") continue;
  if (staging) { cleanupVars[k] = String(env).trim(); origin[k] = "환경변수"; }
  else console.warn(`⚠ 환경변수 ${envK}=${JSON.stringify(env)}는 운영 설정에서 쓰지 않습니다 — 바꾸려면 ${flag} 인자로(스테이징은 --staging)`);
}
if (cleanupVars.LYRA_MEDIA_CLEANUP != null && !["off", "report", "delete"].includes(cleanupVars.LYRA_MEDIA_CLEANUP.toLowerCase())) {
  console.error(`LYRA_MEDIA_CLEANUP는 off·report·delete 중 하나입니다(받은 값: ${JSON.stringify(cleanupVars.LYRA_MEDIA_CLEANUP)})`); process.exit(2);
}
if (cleanupVars.LYRA_MEDIA_CLEANUP_MAX != null && !/^[1-9]\d{0,2}$/.test(cleanupVars.LYRA_MEDIA_CLEANUP_MAX)) {
  console.error(`LYRA_MEDIA_CLEANUP_MAX는 1~100의 정수입니다(받은 값: ${JSON.stringify(cleanupVars.LYRA_MEDIA_CLEANUP_MAX)})`); process.exit(2);
}
if (cleanupVars.LYRA_MEDIA_CLEANUP?.toLowerCase() === "off") { delete cleanupVars.LYRA_MEDIA_CLEANUP; delete cleanupVars.LYRA_MEDIA_CLEANUP_MAX; }
const nextSummary = switchSummary(cleanupVars);
const changed = !staging && prevBaseline !== nextSummary;
const cfg = {
  ...base,
  ...(name ? { name } : {}),
  workers_dev: false,
  preview_urls: false,
  routes: [{ pattern: host, custom_domain: true }],
  ...(bucket ? { r2_buckets: base.r2_buckets.map((b) => (b.binding === "MEDIA" ? { ...b, bucket_name: bucket } : b)) } : {}),
  vars: { ...base.vars, LYRA_HOSTNAME: host, ...(writable ? { LYRA_READONLY: "0" } : {}), ...cleanupVars },
};
const changeLine = changed ? `// 자동 정리 스위치 바뀜: ${prevBaseline} → ${nextSummary}\n` : "";
writeFileSync(join(HERE, out), "// 자동 생성(scripts/deploy-config.js) — git에 넣지 않는다\n" + changeLine + JSON.stringify(cfg, null, 2) + "\n");
console.log(`${out} 작성: ${cfg.name} · ${host} · 버킷 ${cfg.r2_buckets[0].bucket_name} (읽기 전용 ${cfg.vars.LYRA_READONLY === "1" ? "켬" : "끔"})`);
console.log(cleanupLine(cfg.vars) + (origin.LYRA_MEDIA_CLEANUP && cfg.vars.LYRA_MEDIA_CLEANUP ? ` — ${origin.LYRA_MEDIA_CLEANUP}` : ""));
if (changed) console.log(`\n⚠⚠ 운영 자동 정리 스위치가 바뀝니다: ${prevBaseline} → ${nextSummary}\n   (bun run deploy 직전에 한 번 더 찍습니다)\n`);
