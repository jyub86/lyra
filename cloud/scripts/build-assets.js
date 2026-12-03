// 정적 자산을 cloud/public/ 에 모은다(Workers Static Assets). "빌드 없음" 원칙 그대로 — 파일을 복사만 한다.
// 설치판 서버의 URL 배치(scripts/gen-assets.js의 TREES)와 똑같이 둔다:
//   client/shared → /shared · client/editor → /editor · client/presenter → /presenter · client/export → /export
//   themes → /themes · data/fonts → /fonts · 편집기 index.html → /index.html (설치판의 "/" = 편집기)
// public/은 생성물이라 git에 두지 않는다(.gitignore).
import { cpSync, rmSync, mkdirSync, copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "..", "public");

// client/shared/element-match.js(core/lib의 사본)를 먼저 맞춘다 — 설치판과 같은 생성 스크립트.
const gen = Bun.spawnSync(["bun", "run", join(ROOT, "scripts/gen-assets.js")], { cwd: ROOT, stdout: "ignore", stderr: "inherit" });
if (gen.exitCode !== 0) throw new Error("scripts/gen-assets.js 실패");

const TREES = [
  ["client/shared", "shared"], ["client/editor", "editor"], ["client/presenter", "presenter"], ["client/export", "export"],
  ["themes", "themes"], ["data/fonts", "fonts"],
];
const SKIP = /(^|\/)(\.|README\.md$)|\.map$|\.DS_Store$/;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let files = 0, bytes = 0, biggest = 0;
for (const [src, dst] of TREES) {
  const from = join(ROOT, src);
  if (!existsSync(from)) throw new Error(`없음: ${src}`);
  cpSync(from, join(OUT, dst), { recursive: true, filter: (p) => !SKIP.test(p.slice(from.length)) });
}
copyFileSync(join(ROOT, "client/editor/index.html"), join(OUT, "index.html"));
const walk = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    const s = statSync(p);
    if (s.isDirectory()) walk(p);
    else { files++; bytes += s.size; biggest = Math.max(biggest, s.size); }
  }
};
walk(OUT);
// Static Assets 한도: 파일당 25MiB, 무료 플랜 20,000개.
if (biggest > 25 * 1024 * 1024) throw new Error("25MiB가 넘는 자산이 있습니다");
console.log(`public/: ${files}개 · ${(bytes / 1024 / 1024).toFixed(1)}MB (가장 큰 파일 ${(biggest / 1024).toFixed(0)}KB)`);
