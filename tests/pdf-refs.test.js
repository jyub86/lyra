// 주보 성구 추출 — 설치판(Node pdf.js + poppler)과 클라우드 편집기(브라우저 pdf.js, poppler 없음)가
// 같은 핵심(core/lib/pdf-refs-core.js)을 쓰는지, 그리고 결과가 같은지.
// 픽스처 tests/fixtures/bulletin-refs.pdf = 합성 본문(빨강 참조 3개) · 글꼴 Noto Sans KR(OFL) 부분 내장.
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractRefsFromPdf } from "../core/lib/pdf-refs.js";
import { extractRuns, refsFromRuns, isRed } from "../core/lib/pdf-refs-core.js";

const ROOT = join(import.meta.dir, "..");
const pdf = readFileSync(join(import.meta.dir, "fixtures/bulletin-refs.pdf"));
const EXPECTED = ["요 6:2", "신 18:15", "요 6:10-11"];

test("설치판: 빨강 참조 3개 · 절만 있는 참조는 주 본문(요6)으로 · 교차 참조 뒤 검정 문장이 문맥을 되돌린다", async () => {
  const r = await extractRefsFromPdf(pdf);
  expect(r.global).toEqual({ book: "요", chapter: 6 });
  expect(r.refs.map((x) => x.ref)).toEqual(EXPECTED);
  expect(r.text).toBe("2절 신18:15 10-11절");
});

test("poppler 없이(브라우저와 같은 조건) 위치로 세운 텍스트만으로도 같은 결과", async () => {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const r = refsFromRuns(await extractRuns(lib, pdf), null);
  expect(r.global).toEqual({ book: "요", chapter: 6 });
  expect(r.refs.map((x) => x.ref)).toEqual(EXPECTED);
});

test("isRed 기준(r>200, g<100, b<100)", () => {
  expect([isRed("#e00000"), isRed("#ff6363"), isRed("#c80000"), isRed("000000"), isRed("bad")]).toEqual([true, true, false, false, false]);
});

test("client/shared 사본 = core 원본(자동 생성 머리말만 다르다)", () => {
  for (const name of ["pdf-refs-core.js", "bible-ref.js", "element-match.js"]) {
    const core = readFileSync(join(ROOT, "core/lib", name), "utf8");
    const copy = readFileSync(join(ROOT, "client/shared", name), "utf8");
    expect(copy.endsWith(core)).toBe(true);
    expect(copy.slice(0, copy.length - core.length)).toContain("자동 생성");
  }
});
