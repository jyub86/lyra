// 배포용 wrangler 설정을 만든다 — 주소(커스텀 도메인)는 공개 저장소에 두지 않는다.
//   bun run scripts/deploy-config.js <주소>      예: lyra.example.org
// → cloud/.wrangler.deploy.jsonc (git에 안 들어감). wrangler.jsonc에 아래만 더한다:
//   routes: [{ pattern: <주소>, custom_domain: true }]   (DNS 레코드·인증서를 Cloudflare가 만든다)
//   vars.LYRA_HOSTNAME = <주소>                         (원격 MCP의 Host·Origin 검사)
// 배포: npx wrangler deploy --config .wrangler.deploy.jsonc
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const host = String(process.argv[2] || process.env.LYRA_HOSTNAME || "").trim().toLowerCase();
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
  console.error("사용법: bun run scripts/deploy-config.js <주소>   (예: lyra.example.org — https:// 없이)");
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

const base = JSON.parse(stripJsonc(readFileSync(join(HERE, "wrangler.jsonc"), "utf8")));
const cfg = {
  ...base,
  workers_dev: false,
  preview_urls: false,
  routes: [{ pattern: host, custom_domain: true }],
  vars: { ...base.vars, LYRA_HOSTNAME: host },
};
writeFileSync(join(HERE, ".wrangler.deploy.jsonc"), "// 자동 생성(scripts/deploy-config.js) — git에 넣지 않는다\n" + JSON.stringify(cfg, null, 2) + "\n");
console.log(`.wrangler.deploy.jsonc 작성: ${host} (읽기 전용 ${cfg.vars.LYRA_READONLY === "1" ? "켬" : "끔"})`);
