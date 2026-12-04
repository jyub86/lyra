// 클라우드 편집기의 PDF 처리(설계 3.5) — 서버에 pdf.js·poppler가 없으므로 브라우저가 한다.
//   · PDF → 이미지 슬라이드: 페이지를 캔버스에 그려 WebP로(설치판 pdftoppm + cwebp와 같은 너비 2560 · 품질 90)
//   · 주보 성구 추출: 설치판과 **같은 규칙**(core/lib/pdf-refs-core.js의 사본 — gen-assets가 만든다)
//   · 이미지 내보내기: Browser Run이 구운 PDF를 장마다 WebP로 쪼갠다(설치판 pdftoppm 경로 대신)
// pdf.js는 /vendor/pdfjs/ 에서 처음 쓸 때만 내려받는다(cloud/scripts/build-assets.js가 node_modules에서 복사).
import { extractRuns, refsFromRuns } from "/shared/pdf-refs-core.js";

const BASE = "/vendor/pdfjs/";
const DOC_OPTS = {
  cMapUrl: `${BASE}cmaps/`, cMapPacked: true,          // 한글 CID 글꼴
  standardFontDataUrl: `${BASE}standard_fonts/`,
  wasmUrl: `${BASE}wasm/`,                              // JPX·JBIG2 이미지
};
let libP = null;
export function pdfjs() {
  libP ??= import(`${BASE}pdf.min.mjs`).then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = `${BASE}pdf.worker.min.mjs`;
    return lib;
  });
  return libP;
}

/** 주보 PDF 바이트 → { text, refs, global } (설치판 extractRefsFromPdf와 같은 결과 — poppler 대신 위치 정렬 텍스트) */
export async function extractRefsInBrowser(bytes) {
  const lib = await pdfjs();
  return refsFromRuns(await extractRuns(lib, bytes, DOC_OPTS), null);
}

/**
 * PDF 페이지를 이미지로. onPage(i, n)로 진행률. 장마다 결과를 넘겨 메모리에 다 들지 않게 할 수도 있다(each).
 * @returns {Promise<Blob[]>} (each를 주면 빈 배열)
 */
export async function pdfToImages(bytes, { width = 2560, type = "image/webp", quality = 0.9, onPage, each } = {}) {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, ...DOC_OPTS });
  const doc = await task.promise;
  const out = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      onPage?.(p, doc.numPages);
      const page = await doc.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: width / base.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await page.render({ canvas, viewport }).promise;
      let blob = await new Promise((res) => canvas.toBlob(res, type, quality));
      // WebP 인코딩을 못 하는 브라우저(예전 사파리)는 PNG를 돌려준다 — 이름(확장자)을 맞춰야 한다.
      if (!blob) blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      canvas.width = canvas.height = 0;   // 큰 캔버스 메모리를 바로 돌려준다(장이 많을 때)
      page.cleanup();
      if (each) await each(blob, p, doc.numPages);
      else out.push(blob);
    }
  } finally {
    await task.destroy();
  }
  return out;
}

export const extFor = (blob) => (blob.type === "image/webp" ? ".webp" : blob.type === "image/jpeg" ? ".jpg" : ".png");
