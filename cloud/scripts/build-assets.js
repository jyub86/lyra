// 정적 자산을 cloud/public/ 에 모은다(Workers Static Assets). "빌드 없음" 원칙 그대로 — 파일을 복사만 한다.
// 설치판 서버의 URL 배치(scripts/gen-assets.js의 TREES)와 똑같이 둔다:
//   client/shared → /shared · client/editor → /editor · client/presenter → /presenter
//   themes → /themes · data/fonts → /fonts · 편집기 index.html → /index.html (설치판의 "/" = 편집기)
// 클라우드에는 내보내기가 없어 client/export(/export 굽는 화면)는 싣지 않는다.
// 공개 보기 링크 화면은 /v/_/ 아래에 **따로** 모은다 — Access가 /v/*만 Bypass로 열어 두므로 그 화면이 쓰는 파일
// (렌더러·CSS·테마·글꼴)도 전부 /v/_/ 안에 있어야 로그인 없이 받는다. 나머지 경로는 그대로 Access 뒤에 있다.
// public/은 생성물이라 git에 두지 않는다(.gitignore).
import { cpSync, rmSync, mkdirSync, copyFileSync, existsSync, readdirSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const OUT = join(HERE, "..", "public");

// client/shared/element-match.js(core/lib의 사본)를 먼저 맞춘다 — 설치판과 같은 생성 스크립트.
const gen = Bun.spawnSync(["bun", "run", join(ROOT, "scripts/gen-assets.js")], { cwd: ROOT, stdout: "ignore", stderr: "inherit" });
if (gen.exitCode !== 0) throw new Error("scripts/gen-assets.js 실패");

const TREES = [
  ["client/shared", "shared"], ["client/editor", "editor"], ["client/presenter", "presenter"],
  ["themes", "themes"], ["data/fonts", "fonts"],
  // 공개 보기 링크 화면(/v/_/) — 보는 사람에게 필요한 것만
  ["client/viewer", "v/_"], ["themes", "v/_/themes"], ["data/fonts/files", "v/_/fonts/files"],
];
const VIEW_FILES = [
  ["client/shared/layer-renderer.js", "v/_/layer-renderer.js"],
  ["client/shared/media-range.js", "v/_/media-range.js"],   // layer-renderer가 ./media-range.js로 부른다
  ["client/shared/api.js", "v/_/api.js"],
  ["client/shared/styles/slide.css", "v/_/slide.css"],
  ["client/shared/favicon.svg", "v/_/favicon.svg"],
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
for (const [src, dst] of VIEW_FILES) copyFileSync(join(ROOT, src), join(OUT, dst));
// 글꼴 CSS는 /fonts/files/…(Access 뒤)를 가리킨다 → 보기 화면용 사본은 같은 폴더의 files/…로.
writeFileSync(join(OUT, "v/_/fonts/fonts.css"), readFileSync(join(ROOT, "data/fonts/fonts.css"), "utf8").replaceAll("url('/fonts/files/", "url('files/"));
// 정적 자산 헤더(Workers Static Assets의 _headers) — 보기 화면 파일도 검색에 안 잡히게.
writeFileSync(join(OUT, "_headers"), "/v/_/*\n  X-Robots-Tag: noindex, nofollow, noarchive\n  Referrer-Policy: no-referrer\n");

// 브라우저가 쓰는 라이브러리(설계 3.5 — 클라우드 서버에는 pdf.js·poppler가 없다): node_modules에서 그대로 복사.
//   /vendor/pdfjs/  PDF 가져오기·주보 성구 추출(client/shared/pdf-browser.js) — 처음 쓸 때만 내려받는다
// 버전은 루트 package.json이 정한다(설치판과 같은 pdf.js — 성구 추출 결과가 같아야 한다).
const NM = join(ROOT, "node_modules");
const VENDOR = [
  ["pdfjs-dist/build/pdf.min.mjs", "vendor/pdfjs/pdf.min.mjs"],
  ["pdfjs-dist/build/pdf.worker.min.mjs", "vendor/pdfjs/pdf.worker.min.mjs"],
  ["pdfjs-dist/cmaps", "vendor/pdfjs/cmaps"],
  ["pdfjs-dist/standard_fonts", "vendor/pdfjs/standard_fonts"],
  ["pdfjs-dist/wasm", "vendor/pdfjs/wasm"],
  ["pdfjs-dist/LICENSE", "vendor/pdfjs/LICENSE"],
];
for (const [src, dst] of VENDOR) {
  const from = join(NM, src);
  if (!existsSync(from)) throw new Error(`없음: node_modules/${src} — 저장소 루트에서 bun install`);
  mkdirSync(dirname(join(OUT, dst)), { recursive: true });
  cpSync(from, join(OUT, dst), { recursive: true });
}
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
