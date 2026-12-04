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
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k, dflt = null) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : dflt; };
const staging = args.includes("--staging");
const VALUED = new Set(["--name", "--bucket", "--out"]);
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
const cfg = {
  ...base,
  ...(name ? { name } : {}),
  workers_dev: false,
  preview_urls: false,
  routes: [{ pattern: host, custom_domain: true }],
  ...(bucket ? { r2_buckets: base.r2_buckets.map((b) => (b.binding === "MEDIA" ? { ...b, bucket_name: bucket } : b)) } : {}),
  vars: { ...base.vars, LYRA_HOSTNAME: host, ...(writable ? { LYRA_READONLY: "0" } : {}) },
};
writeFileSync(join(HERE, out), "// 자동 생성(scripts/deploy-config.js) — git에 넣지 않는다\n" + JSON.stringify(cfg, null, 2) + "\n");
console.log(`${out} 작성: ${cfg.name} · ${host} · 버킷 ${cfg.r2_buckets[0].bucket_name} (읽기 전용 ${cfg.vars.LYRA_READONLY === "1" ? "켬" : "끔"})`);
