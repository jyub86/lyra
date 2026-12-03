// System tools (design §0 Tool-First) — 실행 환경 정보.
import { register } from "./registry.js";
import { networkInterfaces, platform, release } from "node:os";
import { findPoppler } from "../lib/poppler.js";
import { officeImportAvailable } from "../lib/pdf-import.js";
import { findCwebp } from "../lib/webp.js";
import { findChrome } from "../lib/chrome.js";
import { ffmpegAvailable } from "../lib/ffmpeg.js";
import { contentStatus, registerContent } from "../db/seed/index.js";

register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "list_network_addresses",
  title: "접속 주소 보기",
  access: "local",
  read: true,
  description: "이 서버 머신의 LAN IPv4 주소 목록을 반환한다. 같은 네트워크의 다른 기기에서 접속 주소를 만들 때 쓴다.",
  input_schema: { type: "object", properties: {} },
  handler: () => {
    const addresses = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const ni of list || []) {
        if (ni.family === "IPv4" && !ni.internal) addresses.push(ni.address);
      }
    }
    return { addresses };
  },
});

const CONTENT_HINT = {
  "no-file": "원본 파일 없음 → 파일을 넣고 [지금 등록]",
  pending: "원본은 있는데 아직 등록 전 → [지금 등록]",
  failed: "원본을 읽지 못함",
  "no-table": "DB 표가 없음",
};

// 옮겨 간 PC(특히 윈도우)에서 "왜 이 기능만 안 되지"를 한 번에 확인하기 위한 점검표.
// 설치가 덜 된 항목과 그때 못 쓰는 기능을 같이 알려준다.
register({
  local: true,   // 로컬 전용 모듈(registry.loadTools 참고)
  name: "check_environment",
  title: "설치 상태 점검(외부 도구·콘텐츠)",
  access: "local",
  read: true,
  description: "실행 환경 점검 — 필수 모듈(pdfjs-dist·fflate)·선택 외부 프로그램(LibreOffice·poppler·cwebp·ffmpeg) 탐지 결과 + 콘텐츠(성경·찬송가·교독문) 등록 상태를 반환한다. 다른 PC로 옮긴 뒤 기능이 안 될 때 원인 확인용.",
  input_schema: { type: "object", properties: {} },
  handler: async (_args, { db }) => {
    const mod = async (spec) => { try { await import(spec); return true; } catch { return false; } };
    const deps = {
      "pdfjs-dist": await mod("pdfjs-dist/legacy/build/pdf.mjs"),   // 성구 추출 · PDF 읽기
      fflate: await mod("fflate"),                                   // 라이브러리 PPT 내용 검색
    };
    const externals = {
      chrome: !!findChrome(),                      // 슬라이드 → 이미지 내보내기 렌더
      libreoffice: officeImportAvailable(),        // .pptx/.ppt/.odp 가져오기
      pdftoppm: !!findPoppler("pdftoppm"),         // PDF → 이미지 슬라이드 · 이미지 내보내기 가속
      pdftotext: !!findPoppler("pdftotext"),       // PDF 내용 검색(성구는 없어도 동작)
      cwebp: !!findCwebp(),                        // 이미지 WebP 변환(용량↓, 없으면 PNG)
      ffmpeg: ffmpegAvailable(),                    // 배경 영상 루프 변환(make_loop_video)
    };
    const missing = [];
    if (!deps["pdfjs-dist"]) missing.push("pdfjs-dist 없음 → 성구 추출 불가. Lyra 폴더에서 `bun install`");
    if (!deps.fflate) missing.push("fflate 없음 → 라이브러리 내용 검색 불가. `bun install`");
    if (!externals.libreoffice) missing.push("LibreOffice 없음 → PPT 가져오기 불가 (설치 파일로 설치)");
    if (!externals.pdftoppm) missing.push("poppler 없음 → PDF 가져오기 불가 · 이미지 내보내기가 장당 스크린샷으로 느려짐 (tools/ 폴더에 압축 해제)");
    if (!externals.chrome) missing.push("크롬 없음 → 이미지 내보내기 불가 (크롬·엣지 설치 또는 LYRA_CHROME 지정)");
    if (!externals.ffmpeg) missing.push("ffmpeg 없음 → 배경 영상 루프 변환 불가 (mac: brew install ffmpeg · Win: tools/ 폴더나 PATH에 ffmpeg.exe·ffprobe.exe)");
    // 콘텐츠(성경·찬송가·교독문)도 같은 점검표에 넣는다 — 옮겨 간 PC에서 "성경은 되는데
    // 찬송가만 안 나온다" 같은 증상이 실제로 나왔고, 원인이 외부 프로그램인지 원본 파일인지
    // 가리려면 둘을 한 번에 봐야 한다.
    const content = contentStatus(db);
    for (const c of content.items) {
      if (c.state === "ok" || (c.state === "no-file" && c.optional)) continue;
      missing.push(`${c.label} ${CONTENT_HINT[c.state]}${c.error ? `: ${c.error}` : ""} (${content.source_dir}/${c.file})`);
    }
    return {
      platform: `${platform()} ${release()}`,
      bun: Bun.version,
      cwd: process.cwd(),
      deps,
      externals,
      content,
      ok: missing.length === 0,
      missing,
    };
  },
});

// 등록 상태만 따로 — 편집기 상태 점검 창이 매번 부르는 가벼운 쪽.
register({
  name: "content_status",
  title: "콘텐츠 등록 상태 보기",
  // 읽기만 한다. 다만 이 설치판의 원본 폴더(data/source)를 보므로 설치판 전용 모듈에 있다(local) —
  // 클라우드에서는 DB가 원본이라 같은 이름의 도구가 표의 행 수만 보면 된다(list_fonts와 같은 처지).
  access: "read",
  local: true,
  description: "성경·찬송가·교독문·찬양 가사가 DB에 등록돼 있는지, 원본(data/source/*.json)이 있는지, 등록에 실패했다면 그 이유를 반환한다.",
  input_schema: { type: "object", properties: {} },
  handler: (_args, { db }) => contentStatus(db),
});

// 파일을 나중에 넣었을 때 **다시 켜지 않고** 등록한다. 자동 등록은 시작할 때 한 번뿐이라
// 그때 파일이 없었으면 영영 등록되지 않는데, 사용자는 그걸 알 수 없다.
register({
  name: "register_content",
  title: "콘텐츠 지금 등록(성경·찬송가·교독문)",
  // 관리: force=true면 성경·찬송가·교독문 표를 원본으로 통째로 다시 채운다 — 예배 편집이 아니라
  // 설치·관리 작업이다(설계 3.7.4의 관리 묶음 — 편집자·자동화 역할은 못 부른다). 원본 폴더를 읽으므로 local.
  access: "admin",
  local: true,
  description: "data/source/ 의 원본 파일을 지금 DB에 등록한다. 이미 등록된 것은 건너뛴다(force=true면 다시 읽는다). 실패하면 이유를 함께 반환한다.",
  input_schema: {
    type: "object",
    properties: {
      files: { type: "array", items: { type: "string" }, description: "bible.json / hymns.json / readings.json / songs.json 중 일부만 (비우면 전부)" },
      force: { type: "boolean", default: false, description: "이미 등록돼 있어도 원본을 다시 읽어 덮어쓴다" },
    },
  },
  handler: (args, { db }) => ({ items: registerContent(db, { files: args.files, force: args.force }) }),
});
