// 설치판 전용 성구 도구 — 서버 경로의 주보 PDF에서 빨강 성구를 뽑는다(pdf.js Node 폴리필).
// 설치판 런타임(core/tools/local-tools.js)만 싣는다. 클라우드에서는 브라우저의 pdf.js로 옮긴다(설계 3.5).
import { register } from "./registry.js";

register({
  name: "extract_bible_refs_from_pdf",
  title: "주보 PDF에서 성구 뽑기",
  access: "local",
  read: true,
  description: "PDF(서버 경로)에서 빨강으로 표기된 성구를 추출해 참조 배열로 반환한다(슬라이드 생성 없이 조회만). 주 본문(제목의 요6:1-15 등)을 문맥으로 절만 있는 참조도 해석. 브라우저 업로드는 POST /api/bible-refs/extract.",
  local: true,   // 서버 파일 경로를 읽는다 + pdf.js(Node 폴리필) — 로컬 전용
  input_schema: {
    type: "object",
    properties: { path: { type: "string", description: "서버의 PDF 파일 경로" } },
    required: ["path"],
  },
  handler: async ({ path }) => {
    const { readFileSync } = await import("node:fs");
    const { extractRefsFromPdf } = await import("../lib/pdf-refs.js");
    return extractRefsFromPdf(readFileSync(path));
  },
});
