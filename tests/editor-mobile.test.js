// 휴대폰·아이패드 편집기 — 소스를 지키는 가드(실제 화면 시험은 cloud/test/e2e-mobile.js, 헤드리스 크롬 터치 흉내).
// 2026-12-05 "휴대폰에서 예배 탭이 안 눌린다": 휴대폰 상단바가 가로 스크롤 상자(overflow-x:auto)였고, 스크롤 상자는 안쪽의
// position:absolute 메뉴(⚙예배·＋추가)를 자기 높이로 잘라 버린다 → 눌러도 메뉴가 열린 채 화면에 0px였다.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../client/editor/editor.css", import.meta.url), "utf8");
const js = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
// `.topbar { … }` 규칙 본문들(미디어 쿼리 안 포함)
const topbarRules = [...noComments.matchAll(/(^|[\s}])\.topbar\s*\{([^}]*)\}/g)].map((m) => m[2]);
// 휴대폰 미디어 쿼리 본문(중첩 1단)
function mediaBody(query) {
  const at = noComments.indexOf(query);
  if (at < 0) return "";
  let i = noComments.indexOf("{", at) + 1, depth = 1;
  const start = i;
  for (; i < noComments.length && depth; i++) { if (noComments[i] === "{") depth++; else if (noComments[i] === "}") depth--; }
  return noComments.slice(start, i - 1);
}

describe("편집기 상단바(휴대폰·아이패드)", () => {
  test("상단바는 스크롤 상자가 아니다 — 메뉴를 자르지 않게", () => {
    expect(topbarRules.length).toBeGreaterThan(0);
    for (const body of topbarRules) expect(body).not.toMatch(/overflow(-x|-y)?\s*:\s*(auto|scroll|hidden|clip)/);
  });

  test("휴대폰: 상단바는 두 줄로 접고, 메뉴는 화면에 고정한 시트(상단바 아래 높이는 열 때 잰다)", () => {
    const phone = mediaBody("@media (max-width: 767px)");
    expect(phone).toMatch(/\.topbar\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(phone).toMatch(/\.menu-panel[^{]*\{[^}]*position:\s*fixed[^}]*top:\s*var\(--menu-top/);
    expect(js).toMatch(/setProperty\("--menu-top"/);
  });

  test("손가락 기기 크기 조정은 pointer:coarse 안에서만 — 데스크톱(마우스) 배치는 그대로", () => {
    const coarse = mediaBody("@media (pointer: coarse)");
    expect(coarse).toMatch(/\.topbar button[^{]*\{[^}]*min-height:\s*44px/);
    expect(coarse).toMatch(/row-acts button\s*\{[^}]*width:\s*40px/);
    // 사파리는 16px보다 작은 입력칸을 누르면 화면을 확대한다
    expect(coarse).toMatch(/textarea\s*\{\s*font-size:\s*16px/);
    // 기본(데스크톱) 상단바 단추 크기 규칙은 바뀌지 않았다
    expect(noComments).toMatch(/\.layout\s*\{\s*flex:\s*1;\s*display:\s*grid;\s*grid-template-columns:\s*280px 1fr 320px;/);
  });

  test("화면 높이는 100dvh(대체값 100vh) — 휴대폰 사파리에서 아래 버튼줄이 주소창 뒤로 숨지 않게", () => {
    expect(noComments).toMatch(/height:\s*100vh;\s*height:\s*100dvh;/);
  });
});
