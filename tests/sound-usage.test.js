// 사운드 탭 · 썸네일 스피커(2026-12-18 오너 요청 — "사운드 트랙을 예배 메뉴에서 떼어 오른쪽 탭으로, 어느 슬라이드에서 쓰는지도,
// 썸네일에 조그맣게라도 표시"). 규칙은 client/shared/sound-usage.js 하나 — 트랙 구간은 발표 화면(presenter.js trackWindow)과 같아야 한다.
import { test, expect, describe } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// client/ 파일은 임베드 자산으로도 실려 있어 같은 경로를 모듈로 부르면 Bun이 named export를 잃는다 → 임시 사본
const tmp = mkdtempSync(join(tmpdir(), "lyra-sound-usage-"));
copyFileSync(join(here, "../client/shared/sound-usage.js"), join(tmp, "sound-usage.js"));
const { trackWindow, soundVideos, slideSoundMap, rangeText, soundTitle } = await import(join(tmp, "sound-usage.js"));

const S = (id, extra = {}) => ({ id, elements: [], background: null, ...extra });
const slides = ["a", "b", "c", "d", "e"].map((id) => S(id));

describe("사운드 트랙 구간", () => {
  test("시작~끝 · 끝이 없으면 예배 끝까지 · 끝이 지워졌어도 끝까지 · 시작이 없으면 구간 없음", () => {
    expect(trackWindow({ start_slide_id: "b", end_slide_id: "d" }, slides)).toEqual({ start: 1, end: 3 });
    expect(trackWindow({ start_slide_id: "c" }, slides)).toEqual({ start: 2, end: 4 });
    expect(trackWindow({ start_slide_id: "c", end_slide_id: "gone" }, slides)).toEqual({ start: 2, end: 4 });
    expect(trackWindow({ start_slide_id: "gone" }, slides)).toBeNull();
    expect(trackWindow({}, slides)).toBeNull();
  });
  test("발표 화면의 trackWindow와 같은 규칙(소스 비교)", () => {
    const pres = readFileSync(join(here, "../client/presenter/presenter.js"), "utf8");
    const body = (src) => src.slice(src.indexOf("function trackWindow("), src.indexOf("}\n", src.indexOf("function trackWindow(")))
      .replace(/\?\./g, ".").replace(/\s+/g, " ");
    expect(body(readFileSync(join(here, "../client/shared/sound-usage.js"), "utf8"))).toBe(body(pres));
  });
  test("장 번호 글자", () => {
    expect(rangeText({ start: 2, end: 11 })).toBe("3–12장");
    expect(rangeText({ start: 4, end: 4 })).toBe("5장");
    expect(rangeText(null)).toBe("구간 없음");
  });
});

describe("소리 켠 영상", () => {
  test("영상 요소는 muted가 아니면 소리 · 배경 영상은 muted:false일 때만 · 주소 없는 것은 뺀다", () => {
    expect(soundVideos(S("x", { elements: [{ type: "video", url: "/u/1.mp4", muted: false }] }))).toEqual([{ kind: "element", url: "/u/1.mp4" }]);
    expect(soundVideos(S("x", { elements: [{ type: "video", url: "/u/1.mp4" }] }))).toHaveLength(1);   // 렌더러: muted = !!e.muted
    expect(soundVideos(S("x", { elements: [{ type: "video", url: "/u/1.mp4", muted: true }] }))).toEqual([]);
    expect(soundVideos(S("x", { elements: [{ type: "video", url: "", muted: false }] }))).toEqual([]);
    expect(soundVideos(S("x", { background: { type: "video", url: "/u/bg.mp4" } }))).toEqual([]);   // 렌더러: bg.muted !== false
    expect(soundVideos(S("x", { background: { type: "video", url: "/u/bg.mp4", muted: true } }))).toEqual([]);
    expect(soundVideos(S("x", { background: { type: "video", url: "/u/bg.mp4", muted: false } }))).toEqual([{ kind: "background", url: "/u/bg.mp4" }]);
    expect(soundVideos(S("x", { elements: [{ type: "image", url: "/u/p.webp" }] }))).toEqual([]);
  });
});

describe("장마다 소리", () => {
  test("트랙 구간 + 소리 켠 영상을 한 표로 · 겹친 트랙은 둘 다 · 소리 없는 장은 빠진다", () => {
    const arr = [...slides];
    arr[0] = S("a", { elements: [{ type: "video", url: "/u/v.mp4", muted: false }] });
    const t1 = { id: "t1", name: "전주", url: "/u/1.mp3", start_slide_id: "b", end_slide_id: "c" };
    const t2 = { id: "t2", name: "후주", url: "/u/2.mp3", start_slide_id: "c" };
    const map = slideSoundMap(arr, [t1, t2, { id: "t3", url: "/u/3.mp3", start_slide_id: "gone" }]);
    expect([...map.keys()]).toEqual(["b", "c", "d", "e", "a"]);
    expect(map.get("c").tracks.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(map.get("a").videos).toHaveLength(1);
    expect(soundTitle(map.get("c"))).toBe("사운드 트랙 “전주” · 사운드 트랙 “후주” — 발표에서 소리가 납니다");
    expect(soundTitle(map.get("a"))).toBe("소리 켠 영상 — 발표에서 소리가 납니다");
  });
  test("파일 없는 트랙(발표 syncTracks가 건너뛴다)·끝이 시작보다 앞인 트랙은 아무 장에도 표시하지 않는다", () => {
    expect(slideSoundMap(slides, [{ id: "t", url: "", start_slide_id: "b" }]).size).toBe(0);
    expect(slideSoundMap(slides, [{ id: "t", start_slide_id: "b" }]).size).toBe(0);
    const back = { id: "t", url: "/u/1.mp3", start_slide_id: "d", end_slide_id: "b" };
    expect(trackWindow(back, slides)).toEqual({ start: 3, end: 1 });   // 발표와 같은 규칙 — 거르는 건 쓰는 쪽
    expect(slideSoundMap(slides, [back]).size).toBe(0);
  });
});

describe("편집기 소스 가드", () => {
  const html = readFileSync(join(here, "../client/editor/index.html"), "utf8");
  const js = readFileSync(join(here, "../client/editor/editor.js"), "utf8");
  test("⚙예배 메뉴엔 창 대신 사운드 탭으로 가는 항목 하나(타일 보기에서도 닿게) — 오른쪽 패널 탭으로 옮겼다", () => {
    expect(html).not.toMatch(/id="sound-btn"|id="sound-modal"/);
    expect(html).toMatch(/id="sound-open" class="menu-item"/);
    const open = js.slice(js.indexOf("function openSoundTab("), js.indexOf("\n}\n", js.indexOf("function openSoundTab(")));
    expect(open).toMatch(/state\.mode = "list"/);
    expect(open).toMatch(/setPanelTab\("sound"\)/);
    expect(open).toMatch(/setPane\("props"\)/);
    expect(open).toMatch(/togglePropsDrawer\(true\)/);
    expect(html).toMatch(/<div class="panel-head">\s*<div class="panel-tabs" role="tablist"[\s\S]*?id="ptab-props"[\s\S]*?id="ptab-sound"/);
    expect(html).toMatch(/id="sound-pane"[^>]*role="tabpanel"[^>]*hidden/);
    expect(html).toMatch(/id="props-pane" class="pane"/);
  });
  test("썸네일 스피커는 리스트·타일 둘 다(buildThumb에 소리 정보를 넘긴다)", () => {
    expect(js.match(/buildThumb\(s, sound\.get\(s\.id\)\)/g)).toHaveLength(2);
    expect(js).toMatch(/"sound-thumb"/);
  });
  test("사운드 탭 다시 그리기: 칸(INPUT·SELECT)을 만질 때만 미루고, 미룰 땐 서명을 남기지 않는다 · 칸을 떠나면 다시 그린다", () => {
    const fn = js.slice(js.indexOf("function renderSoundList("), js.indexOf("list.replaceChildren();", js.indexOf("function renderSoundList(")));
    expect(fn).toMatch(/INPUT\|SELECT/);
    expect(fn.indexOf("if (!force && typing) return;")).toBeGreaterThan(0);
    expect(fn.indexOf("soundSig = sig;")).toBeGreaterThan(fn.indexOf("if (!force && typing) return;"));   // 예전엔 서명을 먼저 남겨 다시 안 그렸다
    expect(fn).not.toMatch(/list\.contains\(document\.activeElement\)/);
    expect(js).toMatch(/"sound-pane"\)\.addEventListener\("focusout"/);
  });
  test("끝이 시작보다 앞인 트랙은 음수 장 수 대신 안내", () => {
    expect(js).toMatch(/w\.end < w\.start\) where\.append\(elx\("span", "sd-warn", "구간 없음 — 끝이 시작보다 앞\(발표에서 재생 안 됨\)"\)\)/);
  });
  test("미리듣기는 예배 바꾸기·서랍 닫기·휴대폰 속성 화면 떠나기·타일 보기에서 멈춘다", () => {
    const body = (name) => js.slice(js.indexOf(`function ${name}(`), js.indexOf("\n}\n", js.indexOf(`function ${name}(`)));
    expect(body("selectService")).toMatch(/stopTrackPreview\(\)/);
    expect(body("togglePropsDrawer")).toMatch(/if \(!on\) stopTrackPreview\(\)/);
    expect(body("setPane")).toMatch(/if \(pane !== "props"\) stopTrackPreview\(\)/);
    expect(body("render")).toMatch(/renderTiles\(\); stopTrackPreview\(\);/);
  });
  test("탭 줄: ←/→ 옮기기 · 고른 탭만 tabIndex 0 · 수가 있으면 \"사운드 N개\"", () => {
    expect(js).toMatch(/b\.tabIndex = on \? 0 : -1/);
    expect(js).toMatch(/ArrowRight: i \+ 1, ArrowLeft: i - 1/);
    expect(js).toMatch(/`사운드 \$\{n\}개`/);
  });
  test("손가락 기기: 탭·사운드 탭 단추·칸 44px · 아이패드 폭은 썸네일 대신 줄에 스피커", () => {
    const css = readFileSync(join(here, "../client/editor/editor.css"), "utf8");
    const coarse = css.slice(css.lastIndexOf("@media (pointer: coarse)"));
    expect(coarse).toMatch(/\.col\.panel button\.panel-tab \{[^}]*min-height: 44px/);   // .col.panel button:not(.swatch)(40px)보다 무겁게
    expect(coarse).toMatch(/\.col\.panel \.sound-pane button \{ min-height: 44px/);
    expect(coarse).toMatch(/\.col\.panel \.sound-pane \.sd-jump, \.col\.panel \.sound-pane \.sd-del \{ min-width: 44px/);
    expect(coarse).toMatch(/\.sound-pane select \{ min-height: 44px/);
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1200px\) \{\s*\.slide-row \.sound-thumb \{ display: none; \}/);
    expect(js).toMatch(/speakerMark\("sound-meta", snd\)/);
  });
  test("발표 화면·보기 링크에는 스피커 표시가 없다(크로마키 출력)", () => {
    for (const f of ["../client/presenter/presenter.js", "../client/viewer/viewer.js"]) {
      let src = ""; try { src = readFileSync(join(here, f), "utf8"); } catch { continue; }
      expect(src).not.toMatch(/sound-thumb|sound-usage/);
    }
  });
});
