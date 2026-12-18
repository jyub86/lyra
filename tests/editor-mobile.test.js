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

// v4.33 손가락 기기 후속 — ✕ 확인 · ☑ 선택(여러 장 고르기) · 색 견본 · 메뉴 줄바꿈
// fnBody(이름) = 그 함수의 본문(매개변수의 { … } = {}는 건너뛴다 — 첫 ") {"부터)
const html = readFileSync(new URL("../client/editor/index.html", import.meta.url), "utf8");
const fnBody = (name) => { const at = js.indexOf(`function ${name}(`); if (at < 0) return ""; const open = js.slice(at).search(/\)\s*\{/); let i = js.indexOf("{", at + open) + 1, depth = 1; const st = i; for (; i < js.length && depth; i++) { if (js[i] === "{") depth++; else if (js[i] === "}") depth--; } return js.slice(st, i - 1); };
describe("편집기 손가락 기기 후속(v4.33)", () => {
  test("순서·타일의 ✕는 확인창 뒤에만 지운다(바로 removeSlide를 부르지 않는다)", () => {
    expect(js).not.toMatch(/"✕"[^\n]*onclick[^\n]*removeSlide\(/);
    expect(js).not.toMatch(/del\.onclick\s*=\s*\([^)]*\)\s*=>\s*\{?\s*[^}]*removeSlide\(/);
    expect(fnBody("askRemove")).toMatch(/ui\.confirm\(/);   // 앱 안 확인창(client/shared/dialog.js) — 브라우저 confirm()은 발표 창 전체 화면을 끈다
    expect(fnBody("askRemove")).toMatch(/danger: true/);
    expect(fnBody("confirmRemove")).toMatch(/\(await askRemove\(id\)\)\s*\?\s*removeSlide\(id\)/);
    expect((js.match(/confirmRemove\(s\.id\)/g) || []).length).toBeGreaterThanOrEqual(2);   // 리스트 ✕ · 타일 ✕
  });

  test("☑ 선택: 탭 = ⌘ 클릭 · 두 번 탭(발표)은 고르는 중에 안 한다 · 단추줄은 #17의 id 목록 입구를 쓴다", () => {
    expect(fnBody("onRowClick")).toMatch(/e\.metaKey \|\| e\.ctrlKey \|\| selectMode/);
    expect(fnBody("wireDoubleTap")).toMatch(/if \(selectMode \|\|/);
    expect(html).toMatch(/id="select-bar"[^>]*hidden/);
    for (const id of ["select-all", "select-hide", "select-del", "select-done"]) expect(html).toContain(`id="${id}"`);
    const wire = fnBody("wireSelectMode");
    expect(wire).toMatch(/setHidden\(ids, hide\)/);
    expect(wire).toMatch(/removeSlides\(ids\)/);
    expect(wire).toMatch(/await \(ids\.length === 1 \? askRemove\(ids\[0\]\) : askRemoveMany\(ids\.length\)\)/);   // 지우기 전 확인(앱 안 창)
  });

  test("☑ 선택 중 비어 있는 선택에 보던 장을 몰래 되돌리지 않는다(남의 변경·다시 읽기 때도)", () => {
    const restores = js.match(/if \(state\.selected && (!state\.selectedSet\.size|state\.selectedSet\.size === 0)[^)]*\) state\.selectedSet\.add\(state\.selected\)/g) || [];
    expect(restores.length).toBeGreaterThanOrEqual(3);
    for (const r of restores) expect(r).toContain("!selectMode");
    // selectMode는 그걸 읽는 함수들보다 먼저 선언한다(시작할 때 TDZ로 죽지 않게)
    expect(js.indexOf("let selectMode")).toBeLessThan(js.indexOf("function fixSelection("));
  });

  test("☑ 선택 단추·고른 표시는 손가락 기기에서만(데스크톱 마우스는 예전 그대로)", () => {
    expect(noComments).toMatch(/(^|\n)\.select-toggle\s*\{[^}]*display:\s*none/);
    expect(noComments).toMatch(/body\.touch \.select-toggle\s*\{[^}]*display:\s*inline-flex/);
    expect(noComments).toMatch(/body\.select-mode \.slide-row \.row-acts[^{]*\{[^}]*display:\s*none/);
  });

  test("색 견본에 밝은 테두리 + 어두운 바깥선(어두운 배경에 어두운 색도 보이게)", () => {
    expect(noComments).toMatch(/::-webkit-color-swatch\s*\{[^}]*border:\s*1px solid rgba\(255,\s*255,\s*255/);
    expect(noComments).toMatch(/\.swatch\s*\{[^}]*box-shadow:\s*inset/);
  });

  test("메뉴 안 글자는 줄바꿈한다 — 상단바의 nowrap을 물려받아 긴 접속 주소가 메뉴를 옆으로 늘이지 않게", () => {
    expect(noComments).toMatch(/\.menu-panel\s*\{\s*white-space:\s*normal/);
    expect(noComments).toMatch(/\.net-addrs a\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

// v4.34 — 아이패드 속성 서랍(768~1200px)이 top: 0이라 열면 상단바 오른쪽(＋추가·⚙예배·⚙속성·▶발표)을 덮었고,
// 닫으려고 ⚙속성을 다시 누를 수도 없었다(바깥 탭만 됐다 — 아무도 모른다).
describe("아이패드 속성 서랍(v4.34)", () => {
  // `.col.panel { … }` 규칙 본문(그 미디어 쿼리 안)
  const panelRule = (body) => (body.match(/\.col\.panel\s*\{([^}]*)\}/) || [])[1] || "";
  test("서랍은 상단바 아래(--topbar-h)에서 시작한다 — top: 0으로 상단바를 덮지 않는다", () => {
    const tablet = panelRule(mediaBody("@media (max-width: 1200px)"));
    expect(tablet).toMatch(/position:\s*fixed/);
    expect(tablet).toMatch(/top:\s*var\(--topbar-h/);
    expect(tablet).not.toMatch(/top:\s*0\s*[;}]/);
  });
  test("--topbar-h는 상단바를 재서 넣는다(ResizeObserver · 화면 크기 · 열 때마다)", () => {
    const sync = fnBody("syncTopbarHeight");
    expect(sync).toMatch(/querySelector\("\.topbar"\)/);
    expect(sync).toMatch(/setProperty\("--topbar-h"/);
    expect(sync).toMatch(/getBoundingClientRect\(\)\.bottom/);
    const wire = fnBody("wireResponsive");
    expect(wire).toMatch(/new ResizeObserver\(syncTopbarHeight\)\.observe\([^)]*\), \{ box: "border-box" \}\)/);
    expect(wire).toMatch(/addEventListener\("resize", syncTopbarHeight\)/);
    expect(fnBody("togglePropsDrawer")).toMatch(/if \(on\) syncTopbarHeight\(\)/);
  });
  test("패널 머리(탭 [속성|사운드]) 맨 위(sticky) · ✕ 닫기는 서랍에서만 — 데스크톱 고정 칸·휴대폰 탭 화면에서는 감춘다", () => {
    expect(html).toMatch(/<aside class="col panel">\s*(<!--[\s\S]*?-->\s*)?<div class="panel-head">[\s\S]*?<button id="props-close"/);
    expect(fnBody("wireResponsive")).toMatch(/\$\("props-close"\)\.onclick = \(\) => togglePropsDrawer\(false\)/);
    const tablet = mediaBody("@media (max-width: 1200px)");
    expect(tablet).toMatch(/\.panel-head\s*\{[^}]*display:\s*flex[^}]*position:\s*sticky/);
    expect(tablet).toMatch(/\.panel-close\s*\{[^}]*display:\s*inline-flex/);
    expect(noComments).toMatch(/\.panel-close\s*\{\s*display:\s*none|,\s*\.panel-close\s*\{\s*display:\s*none/);
    expect(mediaBody("@media (max-width: 767px)")).toMatch(/\.panel-close\s*\{\s*display:\s*none/);
  });
  test("⚙ 속성을 다시 누르면 닫힌다(바깥 탭 닫기가 ⚙ 속성은 빼 둔다) · aria-expanded", () => {
    expect(js).toMatch(/e\.target\.closest\("#props-toggle"\)\) return;\s*togglePropsDrawer\(false\)/);
    expect(fnBody("togglePropsDrawer")).toMatch(/setAttribute\("aria-expanded", String\(on\)\)/);
    expect(html).toMatch(/id="props-toggle"[^>]*aria-expanded="false"/);
  });
  test("휴대폰(≤767px)은 예전처럼 속성 탭 = 화면 전체(top: 0)", () => {
    expect(panelRule(mediaBody("@media (max-width: 767px)"))).toMatch(/top:\s*0/);
  });
});

describe("v4.41 휴대폰 손보기(2026-12-07)", () => {
  test("타일 보기에선 휴대폰 아래 탭을 감춘다(눌러도 아무 일이 없었다) — 나가는 길은 상단바 리스트|타일", () => {
    expect(js).toMatch(/classList\.toggle\("mode-tiles", state\.mode === "tiles"\)/);
    const phone = noComments.slice(noComments.lastIndexOf("@media (max-width: 767px)"));
    expect(phone).toMatch(/body\.mode-tiles \.mobile-tabs\s*\{\s*display:\s*none/);
    // 속성(화면 전체 서랍)을 연 채 타일로 가면 닫을 탭이 없다 → 순서 화면으로
    expect(js).toMatch(/dataset\.pane === "props"\) setPane\("list"\)/);
  });

  test("(?) 사용법은 목록 안이 아니라 순서 머리 아래 풍선 — 목록을 내려 둔 채 누르면 화면 밖에 열렸다", () => {
    const html = readFileSync(new URL("../client/editor/index.html", import.meta.url), "utf8");
    const head = html.slice(html.indexOf('<div class="col-head">'), html.indexOf('<div id="slide-list"'));
    expect(head).toMatch(/id="list-hint"/);
    expect(js).not.toMatch(/root\.appendChild\(hint\)/);
    expect(noComments).toMatch(/\.list-hint\s*\{[^}]*position:\s*absolute/);
    expect(js).toMatch(/e\.key === "Escape" && !\$\("list-hint"\)\.hidden/);
  });

  test("타일 머리: 종류 글자는 접지 않고, 손가락 기기에선 단추를 둘째 줄로(제목이 두 글자로 잘리고 ✕가 칸 밖으로 밀렸다)", () => {
    expect(noComments).toMatch(/\.tile \.cap \.badge, \.slide-row \.badge\s*\{\s*white-space:\s*nowrap/);
    expect(noComments).toMatch(/body\.touch \.tile \.cap \.cap-acts\s*\{[^}]*flex:\s*0 0 100%/);
    expect(js).toMatch(/<span class="cap-acts"><button class="edit-tile"/);
  });

  test("타일 머리의 ✕가 숨기기(눈)를 덮지 않는다(2026-12-13) — 데스크톱은 단추 묶음 왼쪽 바깥에 뜨고, 손가락 기기는 숨기기와 더 띄운다", () => {
    // 예전: ✕ = 머리 오른쪽 끝(right: 6px) = 맨 끝 단추인 숨기기 바로 위 → 올리면 숨기기를 누를 수 없었다
    const del = noComments.match(/body:not\(\.touch\) \.tile \.cap \.del\s*\{([^}]*)\}/)?.[1] || "";
    expect(del).toMatch(/position:\s*absolute/);
    expect(del).toMatch(/right:\s*calc\(100% \+/);   // 기준 = .cap-acts의 왼쪽 바깥
    expect(noComments).toMatch(/\.tile \.cap \.cap-acts\s*\{[^}]*position:\s*relative/);
    expect(noComments).not.toMatch(/body:not\(\.touch\) \.tile \.cap\s*\{\s*position:\s*relative/);
    // 손가락 기기: ✕는 숨기기와 떨어져 있고 테두리만(리스트의 ✕와 같은 모양)
    expect(noComments).toMatch(/body\.touch \.tile \.cap \.del\s*\{[^}]*margin-left:\s*10px/);
    // DOM 순서 그대로: 편집 · 숨기기 · 지우기
    expect(js).toMatch(/<button class="edit-tile"[\s\S]*?<button class="hide[\s\S]*?<button class="del danger"/);
  });
});
