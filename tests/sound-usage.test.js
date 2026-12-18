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
    const t1 = { id: "t1", name: "전주", start_slide_id: "b", end_slide_id: "c" };
    const t2 = { id: "t2", name: "후주", start_slide_id: "c" };
    const map = slideSoundMap(arr, [t1, t2, { id: "t3", start_slide_id: "gone" }]);
    expect([...map.keys()]).toEqual(["b", "c", "d", "e", "a"]);
    expect(map.get("c").tracks.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(map.get("a").videos).toHaveLength(1);
    expect(soundTitle(map.get("c"))).toBe("사운드 트랙 “전주” · 사운드 트랙 “후주” — 발표에서 소리가 납니다");
    expect(soundTitle(map.get("a"))).toBe("소리 켠 영상 — 발표에서 소리가 납니다");
  });
});

describe("편집기 소스 가드", () => {
  const html = readFileSync(join(here, "../client/editor/index.html"), "utf8");
  const js = readFileSync(join(here, "../client/editor/editor.js"), "utf8");
  test("⚙예배 메뉴에 사운드 트랙 항목·창이 없다 — 오른쪽 패널 탭으로 옮겼다", () => {
    expect(html).not.toMatch(/id="sound-btn"|id="sound-modal"/);
    expect(html).toMatch(/<div class="panel-head">\s*<div class="panel-tabs" role="tablist"[\s\S]*?id="ptab-props"[\s\S]*?id="ptab-sound"/);
    expect(html).toMatch(/id="sound-pane"[^>]*role="tabpanel"[^>]*hidden/);
    expect(html).toMatch(/id="props-pane" class="pane"/);
  });
  test("썸네일 스피커는 리스트·타일 둘 다(buildThumb에 소리 정보를 넘긴다)", () => {
    expect(js.match(/buildThumb\(s, sound\.get\(s\.id\)\)/g)).toHaveLength(2);
    expect(js).toMatch(/"sound-thumb"/);
  });
  test("발표 화면·보기 링크에는 스피커 표시가 없다(크로마키 출력)", () => {
    for (const f of ["../client/presenter/presenter.js", "../client/viewer/viewer.js"]) {
      let src = ""; try { src = readFileSync(join(here, f), "utf8"); } catch { continue; }
      expect(src).not.toMatch(/sound-thumb|sound-usage/);
    }
  });
});
