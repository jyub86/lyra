// 설치판 전용 도구 모듈 — 로컬 폴더·네이티브 도우미(ffmpeg·LibreOffice·poppler·크롬)·OS에 기댄다.
// **설치판 런타임만** 이 파일을 싣는다(core/runtime/local.js가 runtime.loadRuntimeTools로 넘긴다).
// Registry(registry.js)는 이 파일을 모른다 — 그래야 클라우드 번들(wrangler/esbuild)이 Registry를
// 담을 때 이 모듈들(bun:sqlite·node:fs·pdf.js·실행파일 자산)을 끌어오지 않는다.
// 문자열 그대로 import해야 bun build --compile이 실행파일에 담는다(변수 경로는 빠진다).
export async function loadLocalTools() {
  await Promise.all([
    import("./library.tools.js"),          // 맥/PC 폴더 경로 색인
    import("./export.tools.js"),           // 헤드리스 크롬
    import("./system.tools.js"),           // OS 네트워크 주소·외부 도구 점검·콘텐츠(원본 폴더)
    import("./update.tools.js"),           // 실행파일 교체
    import("./media-local.tools.js"),      // ffmpeg·LibreOffice(import_pdf·루프 영상·대표 프레임)
    import("./bible-ref-local.tools.js"),  // 서버 경로 PDF에서 성구 뽑기(pdf.js)
    import("./package-local.tools.js"),    // .lyra 만들기·서버 경로의 .lyra 가져오기(클라우드에는 내보내기가 없다)
    // 실행파일에 심은 글꼴 목록(assets.generated.js — bun 번들러 전용 import). 같은 파일(fonts.json)을
    // JSON으로도 import하면 Bun이 경로별로 한 번만 실어 "file" 쪽(경로 문자열)이 이긴다 → 클라우드판은 따로.
    import("./font.tools.js"),
    import("./cloud-pull.tools.js"),       // 클라우드에서 이번 주 예배 받기(읽기 전용 설치판의 비상 발표용)
  ]);
}
