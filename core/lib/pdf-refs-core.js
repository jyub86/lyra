// 주보·설교 개요 PDF에서 성경 참조 뽑기 — **런타임 중립 핵심**(Node·브라우저 공용).
// 설치판(core/lib/pdf-refs.js)은 Node의 pdf.js + poppler로, 클라우드 편집기(client/shared/pdf-browser.js)는
// 브라우저의 pdf.js로 같은 함수를 부른다(설계 3.5: 클라우드 서버에는 pdf.js·poppler가 없다).
// client/shared/pdf-refs-core.js 는 scripts/gen-assets.js가 만드는 사본이다 — 여기를 고칠 것.
//
// 규칙(예전 pdf_to_pptx 도구를 옮긴 것):
//   1) 페이지 오퍼레이터를 따라가며 채움색(빨강/아님)을 추적 → 읽기 순서의 색깔별 런 + 전체 텍스트
//   2) 전체 텍스트에서 주 본문(책·장)을 찾는다(제목 "요6:1-15" 등)
//   3) 빨강 런을 그 문맥으로 해석하되, 검정 한글 문장이 나오면 문맥을 주 본문으로 되돌린다
//      → 교차 참조(신18:15)가 뒤에 오는 절만 참조(2절, 26절…)를 끌고 가지 않는다.
import { parseParts, extractGlobalContext } from "./bible-ref.js";

// pdf.js의 "그리기 순서" 텍스트는 CJK 주보 레이아웃에서 뒤섞여 주 본문 감지를 망친다
// → 글자 위치(transform)로 줄을 묶어 위→아래, 왼→오른쪽으로 다시 세운다(poppler -layout 대용).
export async function layoutTextFromPage(page) {
  const content = await page.getTextContent();
  const items = content.items.filter((it) => it.str && it.transform);
  if (!items.length) return "";
  const lines = [];   // { y, parts:[{x, s}] }
  for (const it of items) {
    const x = it.transform[4], y = it.transform[5];
    const tol = Math.max(2, (it.height || 10) * 0.5);   // 같은 줄로 볼 y 오차
    let line = lines.find((l) => Math.abs(l.y - y) <= tol);
    if (!line) { line = { y, parts: [] }; lines.push(line); }
    line.parts.push({ x, s: it.str });
  }
  lines.sort((a, b) => b.y - a.y);                       // PDF 좌표는 아래가 0 → 큰 y가 위
  return lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(" ")).join("\n");
}

// 빨강 판정 — 예전 Python과 같은 기준(r>200, g<100, b<100).
export function isRed(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  if (!m) return false;
  return parseInt(m[1], 16) > 200 && parseInt(m[2], 16) < 100 && parseInt(m[3], 16) < 100;
}

/**
 * 한 번의 pdf.js 패스로 색깔별 런(읽기 순서, 같은 색 병합)과 전체 텍스트.
 * @param lib  pdf.js 모듈(getDocument·OPS)
 * @param docOptions getDocument에 더할 옵션(브라우저: cMapUrl·standardFontDataUrl 등)
 */
export async function extractRuns(lib, bytes, docOptions = {}) {
  const data = new Uint8Array(bytes);   // 사본 — getDocument가 버퍼를 detach하므로 원본 보존
  const task = lib.getDocument({ data, isEvalSupported: false, ...docOptions });
  const doc = await task.promise;
  const OPS = lib.OPS;
  const runs = [];   // { red, text }
  let allText = "";
  let layoutText = "";
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      layoutText += (await layoutTextFromPage(page)) + "\n";
      const ops = await page.getOperatorList();
      let fill = "#000000", curRed = null, buf = "";
      const flush = () => { if (buf) { runs.push({ red: curRed, text: buf }); buf = ""; } };
      for (let i = 0; i < ops.fnArray.length; i++) {
        const fn = ops.fnArray[i], a = ops.argsArray[i];
        if (fn === OPS.setFillRGBColor) { if (typeof a[0] === "string") fill = a[0]; }
        else if (fn === OPS.showText) {
          const s = (a[0] || []).map((g) => (g && typeof g === "object" && g.unicode != null) ? g.unicode : "").join("");
          if (!s) continue;
          const red = isRed(fill);
          if (curRed === null) curRed = red;
          if (red !== curRed) { flush(); curRed = red; }
          buf += s; allText += s;
        }
      }
      flush();
      runs.push({ red: false, text: "\n" }); allText += "\n"; // 페이지 경계(검정)
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return { runs, allText, layoutText };
}

/**
 * 런 → { text(빨강 원문), refs(구조화 참조), global(주 본문 책·장) }.
 * @param layout 읽기 순서 텍스트(poppler pdftotext -layout). 없으면 위치로 세운 pdf.js 텍스트를 쓴다.
 */
export function refsFromRuns({ runs, allText, layoutText }, layout = null) {
  // 괄호 제거: 제목 "불편한 진실(요6:41-59, 228장)"이 pdf.js에선 글자가 뒤섞여
  // "불편한 진실 요 ( 6:41-59"로 나온다. 괄호를 지워야 "요"와 "6:41"이 붙어 주 본문이 잡힌다.
  // 그리기 순서 텍스트(allText)는 최후의 수단 — 이걸로 문맥을 잡으면 엉뚱한 책이 잡힌다.
  const forContext = (t) => (t || "").replace(/[()（）\[\]]/g, " ");
  const global = extractGlobalContext(layout || forContext(layoutText) || forContext(allText));
  const refs = [];
  const ctx = { book: global.book, chapter: global.chapter };
  for (const run of runs) {
    if (run.red) {
      parseParts(run.text.split(/[,;]/), ctx, refs); // 빨강 참조 파싱(문맥 유지)
    } else if (/[가-힣]/.test(run.text)) {
      ctx.book = global.book; ctx.chapter = global.chapter; // 검정 한글 → 문맥을 주 본문으로 리셋
    }
  }
  const text = runs.filter((r) => r.red).map((r) => r.text).join(" ").replace(/\s+/g, " ").trim();
  return { text, refs, global };
}
