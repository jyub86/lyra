// 정적 자산을 cloud/public/ 에 모은다(Workers Static Assets). "빌드 없음" 원칙 그대로 — 파일을 복사만 한다.
// 설치판 서버의 URL 배치(scripts/gen-assets.js의 TREES)와 똑같이 둔다:
//   client/shared → /shared · client/editor → /editor · client/presenter → /presenter
//   themes → /themes · data/fonts → /fonts · 편집기 index.html → /index.html (설치판의 "/" = 편집기)
// 클라우드에는 내보내기가 없어 client/export(/export 굽는 화면)는 싣지 않는다.
// 공개 보기 링크 화면은 /v/_/ 아래에 **따로** 모은다 — Access가 /v/*만 Bypass로 열어 두므로 그 화면이 쓰는 파일
// (렌더러·CSS·테마·글꼴)도 전부 /v/_/ 안에 있어야 로그인 없이 받는다. 나머지 경로는 그대로 Access 뒤에 있다.
// public/은 생성물이라 git에 두지 않는다(.gitignore).
import { cpSync, rmSync, mkdirSync, copyFileSync, existsSync, readdirSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { createHash } from "node:crypto";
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
// ===== PWA(앱으로 설치) — 클라우드 빌드만. 설치판(client/를 그대로 서빙)에는 매니페스트·서비스 워커가 없다. =====
// · 아이콘·매니페스트(cloud/pwa/) → /pwa/icons/… · /manifest.webmanifest
// · 서비스 워커(cloud/pwa/sw.js) → /sw.js(범위 "/") — public/ 전체 + sw.js 원본의 해시를 빌드 번호로 넣는다. 무엇이든 바뀌면 새 서비스 워커 → 편집기에 "새 버전" 토스트. 끄기용 sw-killswitch.js는 내지 않는다(docs/cloud-cutover.md 6-2).
// · 편집기 HTML(/editor/ · /)의 머리에 매니페스트·아이폰 홈 화면 앱 태그를 넣고, viewport에 viewport-fit=cover(노치·홈 인디케이터 — editor.css가 safe-area로 비킨다).
//   발표 화면(/presenter/)·보기 링크(/v/_/)는 건드리지 않는다(출력 화면에 아무것도 더하지 않는다 · 보기 링크는 설치 권유 대상이 아니다).
const PWA = join(HERE, "..", "pwa");
cpSync(join(PWA, "icons"), join(OUT, "pwa/icons"), { recursive: true });
copyFileSync(join(PWA, "manifest.webmanifest"), join(OUT, "manifest.webmanifest"));
const PWA_HEAD = [
  "<!-- PWA(앱으로 설치) — 클라우드 빌드만(cloud/scripts/build-assets.js가 넣는다). 매니페스트는 Access 로그인 쿠키를 실어 받는다(use-credentials). -->",
  '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />',
  '<meta name="theme-color" content="#0b0b0d" />',
  '<meta name="mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-title" content="Lyra" />',
  '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
  '<link rel="apple-touch-icon" href="/pwa/icons/apple-touch-icon.png" />',
].map((l) => "  " + l).join("\n");
// 브라우저가 저절로 띄우는 설치 권유(안드로이드 미니 막대 · 엣지 주소창 풍선)를 **가장 먼저** 막는다 — 크롬은 매니페스트를 받자마자 beforeinstallprompt를 쏘는데
// 편집기 모듈·whoami를 기다리면 늦는다(리뷰 실측: whoami 2.5초 늦으면 defaultPrevented false). 이벤트는 window.__lyraBip에 두고 client/shared/pwa.js가 이어받는다.
const BIP_SCRIPT = '  <script>addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__lyraBip=e;});</script>';
const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1" />';
for (const f of ["editor/index.html", "index.html"]) {
  const p = join(OUT, f);
  const html = readFileSync(p, "utf8");
  if (!html.includes(VIEWPORT) || !html.includes("</head>")) throw new Error(`PWA 머리를 넣을 자리가 없습니다: ${f}`);
  writeFileSync(p, html
    .replace(VIEWPORT, '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />\n' + BIP_SCRIPT)
    .replace("</head>", PWA_HEAD + "\n</head>"));
}
{
  const h = createHash("sha256");
  const all = [];
  const list = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) list(p); else all.push(p); } };
  list(OUT);
  for (const p of all) { h.update(relative(OUT, p)); h.update("\0"); h.update(readFileSync(p)); }
  const sw = readFileSync(join(PWA, "sw.js"), "utf8");
  h.update("\0sw.js\0"); h.update(sw);   // 서비스 워커 원본도 — sw.js만 고쳐도 캐시 이름(빌드 번호)이 바뀐다
  const build = h.digest("hex").slice(0, 16);
  if (!sw.includes("__LYRA_BUILD__")) throw new Error("sw.js에 빌드 번호 자리가 없습니다");
  writeFileSync(join(OUT, "sw.js"), sw.replace("__LYRA_BUILD__", build));
}
// 서비스 워커·매니페스트는 늘 서버에 확인한다(예전 사본이 새 버전을 가리지 않게).
writeFileSync(join(OUT, "_headers"), readFileSync(join(OUT, "_headers"), "utf8")
  + "/sw.js\n  Cache-Control: no-cache\n"
  + "/manifest.webmanifest\n  Cache-Control: no-cache\n  Content-Type: application/manifest+json; charset=utf-8\n");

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
