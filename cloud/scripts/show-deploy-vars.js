// 배포 직전에 그 설정 파일이 실을 자동 정리 스위치를 찍는다 — `bun run deploy`가 wrangler deploy 앞에서 부른다.
//   bun run scripts/show-deploy-vars.js [.wrangler.deploy.jsonc]
// 파일이 없으면 멈춘다(배포 설정은 deploy-config.js가 만든다).
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupLine } from "./deploy-vars.js";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv[2] || ".wrangler.deploy.jsonc";
const path = join(HERE, file);
if (!existsSync(path)) { console.error(`${file}이 없습니다 — 먼저 bun run scripts/deploy-config.js <주소>`); process.exit(2); }
const src = readFileSync(path, "utf8").split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
const cfg = JSON.parse(src);
console.log(`${file} → ${cfg.name} · ${cfg.vars?.LYRA_HOSTNAME ?? "(주소 없음)"}`);
console.log(cleanupLine(cfg.vars));
