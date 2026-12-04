// 진입점 — adapters 조립 + 정적 파일 서빙 (design §3, §13).
// Bun.serve owns one port for static files, the HTTP tool API, and the
// presenter WebSocket. Tools themselves live in the registry; this only wires.
// 런타임(bun:sqlite + data/ 폴더 + 이벤트 버스)을 **가장 먼저** 꽂는다 — 아래 모듈들이 쓴다.
import { initLocalRuntime, readonlyState } from "../core/runtime/local.js";
import { existsSync, readSync, statSync } from "node:fs";
import { handleApi } from "../adapters/http.js";
import { websocket, wireWebSocketEvents } from "../adapters/ws.js";
import { closeDb } from "../core/db/index.js";
import { ASSETS } from "../core/assets.generated.js";
import { DATA_DIR, COMPILED } from "../core/lib/paths.js";
import { assetKey } from "../core/lib/uploads.js";

const runtime = initLocalRuntime();
wireWebSocketEvents(runtime.events);

const PORT = Number(process.env.PORT || 4321);

const INDEX_OF = {
  "/": "/editor/index.html", "/editor": "/editor/index.html", "/editor/": "/editor/index.html",
  "/presenter": "/presenter/index.html", "/presenter/": "/presenter/index.html",
  // 헤드리스 크롬이 이미지/PDF로 굽는 전용 화면
  "/export": "/export/index.html", "/export/": "/export/index.html",
};

// URL → 앱 자산의 디스크 경로.
// 앱 자산(편집기·발표·테마·폰트)은 ASSETS 표에서 찾는다. 개발 모드에선 디스크의 실제
// 경로가, 단일 실행파일에선 바이너리에 심긴 경로가 나온다 — 서버 코드는 한 갈래로 유지.
// 사용자 데이터(uploads·render-cache)는 여기가 아니라 **저장소 어댑터**로 내려준다(serveStored).
function resolveStatic(pathname) {
  return ASSETS.get(INDEX_OF[pathname] || pathname) || null;
}

// "bytes=…" → 저장소 range({offset,length}|{suffix}). 형식이 이상하면 null(전체를 준다).
// 범위가 파일 밖이면 { invalid: true } → 416.
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {   // bytes=-N (마지막 N바이트)
    const n = Math.min(parseInt(m[2], 10), size);
    return n > 0 ? { suffix: n } : { invalid: true };
  }
  const start = parseInt(m[1], 10);
  let end = m[2] ? parseInt(m[2], 10) : size - 1;
  if (end >= size) end = size - 1;
  if (start >= size || start > end) return { invalid: true };
  return { offset: start, length: end - start + 1 };
}

// Serve a stored file (uploads·render-cache) with HTTP Range support — required for <video>
// playback in Chrome (the media element requests `Range: bytes=…` and expects 206 Partial Content).
// 업로드 파일은 이름이 ULID라 **내용이 바뀌지 않는다** → 오래 캐시해도 안전하다. 발표 화면이
// 한 번 받아 둔 이미지는 서버가 잠깐 꺼져도 브라우저 캐시에서 그대로 나온다.
async function serveStored(key, req) {
  const head = await runtime.storage.head(key);
  if (!head) return null;
  const headers = {
    "Content-Type": head.contentType,
    "Accept-Ranges": "bytes",
    ...(key.startsWith("uploads/") ? { "Cache-Control": "private, max-age=31536000, immutable" } : {}),
  };
  const range = parseRange(req.headers.get("range"), head.size);
  if (range?.invalid) {
    return new Response("range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${head.size}` } });
  }
  if (range) {
    const obj = await runtime.storage.get(key, { range });
    const { offset, length } = obj.range;
    return new Response(obj.body, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${offset}-${offset + length - 1}/${head.size}`, "Content-Length": String(length) },
    });
  }
  const obj = await runtime.storage.get(key);
  return new Response(obj.body, { headers: { ...headers, "Content-Length": String(head.size) } });
}

// 앱 자산(편집기·발표·테마·폰트·nosleep.mp4) — 바이너리에 심긴 파일. 로컬 전용 경로라 Bun.file을
// 그대로 쓴다(클라우드에서는 Static Assets가 맡는다). Range도 그대로 지원한다.
function serveFile(path, req) {
  const f = Bun.file(path);
  const range = parseRange(req.headers.get("range"), f.size);
  if (range?.invalid) {
    return new Response("range not satisfiable", { status: 416, headers: { "Content-Range": `bytes */${f.size}` } });
  }
  if (range) {
    const start = range.suffix != null ? f.size - range.suffix : range.offset;
    const length = range.suffix != null ? range.suffix : range.length;
    return new Response(f.slice(start, start + length), {
      status: 206,
      headers: {
        "Content-Type": f.type || "application/octet-stream",
        "Content-Range": `bytes ${start}-${start + length - 1}/${f.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": String(length),
      },
    });
  }
  return new Response(f, { headers: { "Accept-Ranges": "bytes" } });
}

// 치명적 오류로 끝날 때, 더블클릭으로 연 터미널 창이 **읽기도 전에 닫히는 것**을 막는다.
// (Finder에서 실행파일을 더블클릭하면 `… ; exit;` 로 돌아서, 프로세스가 죽는 순간 창이 사라진다.
//  사용자는 "열었는데 아무 일도 안 일어난다"로만 받아들인다 — 실기에서 실제로 겪었다.)
function dieVisibly(message, hint) {
  console.error(`\n❌ ${message}`);
  if (hint) console.error(`   ${hint}`);
  if (process.stdin.isTTY) {
    console.error("\n   이 창을 닫으려면 Enter 를 누르세요.");
    try { readSync(0, Buffer.alloc(1)); } catch {}
  }
  process.exit(1);
}

// 포트가 이미 쓰이고 있으면 **다음 번호로 비켜간다**.
// 예전엔 EADDRINUSE 로 그냥 죽었는데, 4321을 쓰는 다른 프로그램이 있거나 Lyra를 두 번 열면
// 창이 번쩍 닫히고 끝이라 원인을 알 수 없었다. 포트는 시작 로그와 브라우저 자동 열기에
// 그대로 반영되므로 번호가 바뀌어도 쓰는 데 지장이 없다.
function serveOnFreePort(options, firstPort, tries = 20) {
  for (let i = 0; i < tries; i++) {
    try {
      return Bun.serve({ ...options, port: firstPort + i });
    } catch (e) {
      if (e?.code !== "EADDRINUSE") throw e;
      if (i === 0) console.log(`  · 포트 ${firstPort} 이(가) 사용 중 → 다른 번호를 찾는 중…`);
    }
  }
  dieVisibly(
    `포트 ${firstPort}~${firstPort + tries - 1} 이 모두 사용 중이라 시작할 수 없습니다.`,
    "Lyra가 이미 실행 중인지 확인하거나, 다른 포트로 실행하세요 (예: PORT=5000).",
  );
}

const server = serveOnFreePort({
  idleTimeout: 120,
  // 큰 예배 내보내기(JSON에 이미지 base64 포함, 수백 MB)도 가져올 수 있게 본문 한도 상향.
  // (기본 128MB) — 이미지 다수/고해상도 덱은 이를 쉽게 넘긴다.
  maxRequestBodySize: 2 * 1024 * 1024 * 1024, // 2GB
  async fetch(req, server) {
    const url = new URL(req.url);

    if (url.pathname === "/ws") {
      // 연결 역할을 소켓에 실어 발표 화면(presenter) 접속 수를 센다. 역할 미지정(구버전
      // 클라이언트 등)은 "viewer"로 취급 → 발표 화면으로 오인해 "발표중"이 켜지지 않게 한다.
      const role = url.searchParams.get("role") || "viewer";
      return server.upgrade(req, { data: { role } }) ? undefined : new Response("expected websocket", { status: 426 });
    }

    const api = await handleApi(req, url);
    if (api) return api;

    // 사용자 데이터(올린 파일·렌더 캐시) → 저장소 어댑터. 경로 이탈은 assetKey가 막는다.
    const key = assetKey(url.pathname);
    if (key) {
      const res = await serveStored(key, req).catch(() => null);
      return res || new Response("not found", { status: 404 });
    }

    const file = resolveStatic(url.pathname);
    if (file && existsSync(file) && statSync(file).isFile()) {
      return serveFile(file, req);
    }
    return new Response("not found", { status: 404 });
  },
  websocket,
}, PORT);

// LAN 주소도 함께 안내 (같은 네트워크의 다른 기기에서 접속용).
import { networkInterfaces } from "node:os";
function lanAddresses() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === "IPv4" && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}
// 지난 업데이트가 남긴 헌 실행파일 정리 (교체는 다음 실행 때 마무리된다)
try { (await import("../core/tools/update.tools.js")).cleanupOldBinary(); } catch {}

// 사용자가 data/source/ 에 넣어 둔 성경·찬송·교독문을 첫 실행에 등록한다.
// (배포판엔 저작권 자료가 없으므로 "파일 넣고 다시 켜면 된다"가 성립해야 한다)
try {
  const { autoSeed } = await import("../core/db/seed/index.js");
  // 결과를 **항목마다** 찍는다. 예전엔 성공만 찍어서, 파일을 안 넣었을 때와 읽다가
  // 실패했을 때가 똑같이 "아무 말 없음"이 됐다 — 사용자는 왜 안 되는지 알 길이 없다.
  for (const r of autoSeed()) {
    if (r.imported) console.log(`  · 콘텐츠 등록: ${r.label} (${r.file}) ${JSON.stringify(r.imported)}`);
    else if (r.state === "failed") console.error(`  ⚠️  ${r.label} 등록 실패 (${r.file}): ${r.error}`);
    else if (r.state === "no-table") console.error(`  ⚠️  ${r.label}: ${r.error}`);
    else if (r.state === "no-file" && !r.optional) console.log(`  · ${r.label} 없음 — data/source/${r.file} 를 넣고 다시 켜세요`);
  }
} catch (e) {
  console.error("  ⚠️  콘텐츠 자동 등록 실패:", e.message);
}

console.log(`Lyra → http://localhost:${server.port}  (presenter: http://localhost:${server.port}/presenter)`);
for (const ip of lanAddresses()) console.log(`  · 다른 기기(같은 네트워크): http://${ip}:${server.port}`);
// 데이터가 어디에 쌓이는지 알려준다 — 배포판에서는 실행파일 옆이 아닐 수도 있다(쓰기 권한).
console.log(`  · 데이터 폴더: ${DATA_DIR}${COMPILED ? "" : "  (개발 모드)"}`);
// 읽기 전용(클라우드로 옮긴 뒤의 설치판) — 왜 저장이 안 되는지 시작 창에서도 보이게.
{
  const ro = readonlyState();
  if (ro.on) console.log(`  · 👀 읽기 전용(${ro.source === "env" ? "LYRA_READONLY" : "data/READONLY"}) — 편집은 ${ro.cloud_url || "클라우드"}에서. 되돌리기: scripts/lyra-readonly.js off`);
}

// 종료 시 DB를 깨끗이 닫는다(창 닫기/Ctrl+C/종료 신호). 진행 중인 -journal도 정리.
let closing = false;
function shutdown() {
  if (closing) return; closing = true;
  try { closeDb(); } catch {}
  process.exit(0);
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, shutdown);

// 서버가 켜진 뒤 기본 브라우저로 편집기를 연다.
// **배포판(단일 실행파일)은 기본으로 연다** — 더블클릭했는데 검은 창만 뜨고 아무 일도
// 안 일어나면 쓸 수가 없다(런처가 하던 일을 여기서 물려받는다).
// 개발 모드는 예전처럼 LYRA_OPEN=1 일 때만 — 서버를 자주 재시작하는데 매번 탭이 열리면 성가시다.
// LYRA_OPEN=0 으로 배포판에서도 끌 수 있다.
if (process.env.LYRA_OPEN ? process.env.LYRA_OPEN !== "0" : COMPILED) {
  const url = `http://localhost:${server.port}`;
  const cmd = process.platform === "darwin" ? ["open", url]
    : process.platform === "win32" ? ["cmd", "/c", "start", "", url]
      : ["xdg-open", url];
  try { Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" }); } catch {}
}
