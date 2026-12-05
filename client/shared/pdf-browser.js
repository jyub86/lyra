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
 * each(blob, p, n, info) — info = { width, height, text?(text: true일 때 그 쪽 글자 층), cover?(cover: 너비 — 첫 쪽만, 작은 그림) }
 *   PPT 라이브러리(cloud-library.js)가 검색용 글자와 목록용 작은 그림을 같은 그리기에서 얻는다.
 * @returns {Promise<Blob[]>} (each를 주면 빈 배열)
 */
export async function pdfToImages(bytes, { width = 2560, type = "image/webp", quality = 0.9, onPage, each, text = false, cover = 0 } = {}) {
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
      const info = { width: canvas.width, height: canvas.height };
      if (cover && p === 1) info.cover = await shrink(canvas, cover, type, quality);
      if (text) info.text = pageText((await page.getTextContent()).items);
      canvas.width = canvas.height = 0;   // 큰 캔버스 메모리를 바로 돌려준다(장이 많을 때)
      page.cleanup();
      if (each) await each(blob, p, doc.numPages, info);
      else out.push(blob);
    }
  } finally {
    await task.destroy();
  }
  return out;
}

// 쪽의 글자 층 → 줄글. 띄어쓰기를 글자로 넣지 않고 **자리만 띄우는** PDF가 많다(크롬·일부 PowerPoint 내보내기) —
// 그대로 이으면 "고요한새벽에" 처럼 붙어 버려 낱말로 못 찾는다. 같은 줄에서 앞 글자 끝과 다음 글자 사이가 글자 높이의
// 15%를 넘으면 띄어 쓰고, 줄(y)이 바뀌면 줄을 바꾼다. 유니코드 대응이 없는 띄어쓰기 글리프는 제어 문자(\u0001 등)로
// 나온다(크롬이 만든 PDF — 2026-12-05 실측) → 띄어쓰기로 바꾼다.
const CTRL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
export function pageText(items) {
  let out = "", last = null;
  for (const it of items) {
    if (typeof it.str !== "string") continue;
    const str = it.str.replace(CTRL, " ");
    const t = it.transform || [1, 0, 0, 1, 0, 0];
    const x = t[4], y = t[5], h = Math.abs(it.height || t[3] || 10) || 10;
    if (last && str) {
      if (Math.abs(y - last.y) > h * 0.5) { if (!out.endsWith("\n")) out += "\n"; }
      else if (x - last.end > h * 0.15 && !/\s$/.test(out) && !/^\s/.test(str)) out += " ";
    }
    out += str;
    if (it.hasEOL) out += "\n";
    if (str) last = { y, end: x + (it.width || 0) };
  }
  return out.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// 그린 캔버스를 작게(목록용 미리보기). WebP를 못 하면 JPEG.
export async function shrink(source, maxWidth, type = "image/webp", quality = 0.85) {
  const sw = source.width, sh = source.height;
  const scale = Math.min(1, maxWidth / sw);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw * scale));
  c.height = Math.max(1, Math.round(sh * scale));
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(source, 0, 0, c.width, c.height);
  let blob = await new Promise((res) => c.toBlob(res, type, quality));
  if (!blob || blob.type !== type) blob = await new Promise((res) => c.toBlob(res, "image/jpeg", quality));
  c.width = c.height = 0;
  return blob;
}

export const extFor = (blob) => (blob.type === "image/webp" ? ".webp" : blob.type === "image/jpeg" ? ".jpg" : ".png");
