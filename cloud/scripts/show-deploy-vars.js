// 배포 직전에 그 설정 파일이 실을 자동 정리 스위치를 찍는다 — `bun run deploy`가 wrangler deploy 앞에서 부른다.
//   bun run scripts/show-deploy-vars.js [.wrangler.deploy.jsonc] [--deployed]
// deploy-config.js가 운영 스위치가 바뀌는 설정을 만들면 파일 첫머리에 "// 자동 정리 스위치 바뀜: 전 → 후"를 남긴다 → 여기서 크게 찍고,
// 배포가 성공하면(--deployed) 그 줄을 지운다(다음 비교의 기준 = 배포된 값).
// 파일이 없으면 멈춘다(배포 설정은 deploy-config.js가 만든다).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanupLine, CHANGE_RE } from "./deploy-vars.js";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv.slice(2).find((a) => !a.startsWith("--")) || ".wrangler.deploy.jsonc";
const deployed = process.argv.includes("--deployed");   // bun run deploy가 wrangler deploy 성공 뒤 부른다 — 바뀜 줄을 지운다(이제 배포된 값이 기준)
const path = join(HERE, file);
if (!existsSync(path)) { console.error(`${file}이 없습니다 — 먼저 bun run scripts/deploy-config.js <주소>`); process.exit(2); }
const raw = readFileSync(path, "utf8");
const src = raw.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
const cfg = JSON.parse(src);
console.log(`${file} → ${cfg.name} · ${cfg.vars?.LYRA_HOSTNAME ?? "(주소 없음)"}`);
console.log(cleanupLine(cfg.vars));
const ch = raw.match(CHANGE_RE);
if (deployed) {
  if (ch) { writeFileSync(path, raw.replace(CHANGE_RE, "").replace(/\n\n/, "\n")); console.log(`배포됨 — 운영 자동 정리 스위치: ${ch[1]}`); }
} else if (ch) console.log(`\n⚠⚠ 이번 배포로 운영 자동 정리 스위치가 바뀝니다: ${ch[1]}\n`);
