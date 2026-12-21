// 발표 중 재생 조작(v4.48) — 서버 쪽 작은 규칙과 발표 화면 소스 가드.
//   · present_media 입력 검사(op · t · key · 끝난 세션) · 역할(검토자 FORBIDDEN) · 행 쓰기 없이 이벤트 하나
//   · readMediaState(발표 화면 → 편집기 알림 다듬기) · mediaStateLimiter(소켓마다 초당 8개)
//   · 발표 출력에 요소를 만들지 않는다 · 넘기는 사이 옛 장 영상을 새 장 이름으로 부르지 않는다 · 재생 중일 때만 1초 알림
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { setup } from "./_setup.js";
import { createMemoryPresentStore, readMediaState, mediaStateLimiter, MEDIA_STATE_PER_SEC } from "../core/tools/present.tools.js";

const { reg } = await setup();
const actor = { kind: "user", id: "kim@example.org", role: "editor", via: "http", client: null };
const run = (st, name, args, extra = {}) => reg.execute(name, args, reg.makeCtx({ present: st, actor, origin: "tab1", ...extra }));
const code = async (p) => { try { await p; return "OK"; } catch (e) { return e.code; } };

describe("present_media", () => {
  test("입력 검사 · 이벤트 하나 · 끝난 세션은 NOT_FOUND", async () => {
    const st = createMemoryPresentStore();
    await run(st, "present_start", { service_id: "SVC_A" });
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present-media", (m) => seen.push(m));
    expect(await code(run(st, "present_media", { op: "jump" }))).toBe("INVALID_INPUT");
    expect(await code(run(st, "present_media", { op: "seek" }))).toBe("INVALID_INPUT");          // t 없음
    expect(await code(run(st, "present_media", { op: "seek", t: -1 }))).toBe("INVALID_INPUT");
    expect(await code(run(st, "present_media", { op: "pause", key: "x".repeat(301) }))).toBe("INVALID_INPUT");
    expect(seen.length).toBe(0);
    const r = await run(st, "present_media", { op: "seek", t: 12.345, key: "t:T1", nonce: 7 });
    expect(r).toMatchObject({ ok: true, op: "seek", t: 12.35, key: "t:T1", origin: "tab1", nonce: 7 });
    expect(seen).toEqual([{ session: "main", op: "seek", t: 12.35, key: "t:T1", origin: "tab1", nonce: 7 }]);
    expect(await code(run(st, "present_media", { op: "play", session: "nope-1234" }))).toBe("NOT_FOUND");
    off();
  });
  test("검토자는 FORBIDDEN · 원격 MCP에 없다", async () => {
    const st = createMemoryPresentStore();
    await run(st, "present_start", { service_id: "SVC_A" });
    expect(await code(run(st, "present_media", { op: "pause" }, { actor: { ...actor, role: "reviewer" } }))).toBe("FORBIDDEN");
    expect(reg.get("present_media").remote).toBe(false);
    expect(reg.get("present_media").live).toBe(true);
  });
});

describe("readMediaState", () => {
  const ok = { type: "media-state", tab: "tab-abcdef12", seq: 3, service_id: "S1", index: 2,
    items: [{ key: "t:T1", kind: "track", label: "배경음악", t: 1.234, d: 60, paused: false, start: 0, end: null, extra: "버림" }] };
  test("모양을 고정한다(모르는 필드 버림 · 수 반올림)", () => {
    const m = readMediaState(JSON.stringify(ok));
    expect(m).toEqual({ type: "media-state", tab: "tab-abcdef12", seq: 3, service_id: "S1", index: 2,
      items: [{ key: "t:T1", kind: "track", label: "배경음악", t: 1.23, d: 60, paused: false, start: 0, end: null }] });
  });
  test("잘못된 것은 null · 이상한 값은 다듬는다", () => {
    expect(readMediaState("{")).toBeNull();
    expect(readMediaState(JSON.stringify({ ...ok, type: "presence" }))).toBeNull();
    expect(readMediaState(JSON.stringify({ ...ok, items: Array(9).fill(ok.items[0]) }))).toBeNull();   // 9개 이상
    expect(readMediaState(JSON.stringify({ ...ok, items: [{ key: "k".repeat(301) }] }))).toBeNull();
    expect(readMediaState(JSON.stringify({ ...ok, pad: "x".repeat(4000) }))).toBeNull();              // 4,000자 넘음
    const m = readMediaState(JSON.stringify({ ...ok, tab: "<b>", seq: "9", index: 1.5,
      items: [{ key: "v:A:0", kind: "evil", label: "가".repeat(80), t: "NaN", d: null, paused: 1 }] }));
    expect(m.tab).toBeNull();
    expect(m.seq).toBe(0);
    expect(m.index).toBeNull();
    expect(m.items[0]).toMatchObject({ kind: "video", t: null, d: null, paused: true });
    expect(m.items[0].label.length).toBe(60);
  });
});

test("mediaStateLimiter: 소켓마다 1초에 8개", () => {
  const lim = mediaStateLimiter();
  const a = {}, b = {};
  let n = 0;
  for (let i = 0; i < 20; i++) if (lim(a, 1000 + i)) n++;
  expect(n).toBe(MEDIA_STATE_PER_SEC);
  expect(lim(b, 1010)).toBe(true);           // 다른 소켓은 따로
  expect(lim(a, 2000)).toBe(true);           // 1초 지나면 다시
});

describe("발표 화면 소스 가드", () => {
  const src = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
  const block = src.slice(src.indexOf("// ---- 발표 중 재생 조작"), src.indexOf("// ---- WebSocket follow"));
  test("재생 조작 코드는 발표 출력에 요소를 만들지 않는다(크로마키)", () => {
    expect(block.length).toBeGreaterThan(1000);
    for (const bad of ["createElement", "appendChild", ".append(", ".prepend(", "insertAdjacent", "innerHTML", "replaceChildren", "askForSound"])
      expect(block.includes(bad)).toBe(false);
  });
  test("넘기는 사이엔 맨 위 스테이지가 지금 장일 때만 영상을 대상으로(리뷰 ①)", () => {
    expect(src).toMatch(/el\.dataset\.slideId = slide\.id/);
    expect(block).toMatch(/state\.stage\.dataset\.slideId === slide\.id/);
    // 스테이지를 바꾼 바로 뒤에 알린다(renderNow 두 곳 · transitionTo 한 곳)
    expect(src.match(/state\.stage = (stage|incoming);\n\s*reportMediaSoon\(0\)/g)?.length).toBe(3);
    // 바닥 배경 층은 그 층이 이 장의 배경일 때만(다시 보기 2번 — 페이드 중 나가는 소리 켠 배경)
    expect(block).toMatch(/state\.bgLayer\?\.isConnected && state\.bgKey === liveKey\(slide\)/);
  });
  test("1초 알림은 재생 중일 때만 · 멈춤은 심장 박동(리뷰 ②)", () => {
    expect(block).toMatch(/const playing = !state\.blackout && list\.some\(\(x\) => !x\.el\.paused\)/);
    expect(block).toMatch(/if \(playing \|\| Date\.now\(\) - mediaLastAt >= MEDIA_BEAT_MS\)/);
    const lm = readFileSync(new URL("../client/editor/live-media.js", import.meta.url), "utf8");
    expect(Number(lm.match(/const FRESH_MS = (\d+)/)[1])).toBeGreaterThanOrEqual(2 * Number(block.match(/MEDIA_BEAT_MS = (\d+)/)[1]));
  });
  test("멈춘 트랙을 옮기면 ▶까지 멈춰 둔다(③) · origin마다 가장 큰 nonce(⑥)", () => {
    expect(block).toMatch(/if \(v\.paused\) tg\.p\.userPaused = true/);
    expect(block).toMatch(/if \(m\.nonce <= \(mediaNonce\.get\(m\.origin\) \?\? -1\)\) return;/);
  });
});

test("편집기 플레이바: 키보드는 쉬었다가 한 번 보낸다(④) · 줄 수가 바뀌면 onLayout", () => {
  const lm = readFileSync(new URL("../client/editor/live-media.js", import.meta.url), "utf8");
  const kd = lm.slice(lm.indexOf('r.track.addEventListener("keydown"'), lm.indexOf("const pct ="));
  expect(kd).not.toMatch(/command\(r, "seek"/);
  expect(kd).toMatch(/keyTimer = setTimeout\(flushKey, KEY_IDLE_MS\)/);
  expect(lm).toMatch(/n !== shown/);
});

test("직통 실패 문장은 이 브라우저에 발표 창이 최근 있었을 때만(다시 보기 1번)", () => {
  const ed = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
  expect(ed).toMatch(/=== present\.session\) bcPresenterAt = Date\.now\(\)/);
  expect(ed).toMatch(/const split = posted && Date\.now\(\) - bcPresenterAt < BC_PRESENTER_MS \?/);
});

test("캔버스 따라가기 — 리뷰 손보기(PR #37): 옛 구간·주소 알림은 기다림 · 리스트 보기의 그 장만 · 옮긴 뒤 2초 · 구간 끝 그대로 · 다른 예배 알림 버림", () => {
  const ed = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
  const blk = ed.slice(ed.indexOf("function followPreview()"), ed.indexOf("const WS_CALL_MS"));
  expect(blk).toMatch(/state\.mode === "list" && prev\.dataset\.slideId === slide\.id/);
  expect(ed).toMatch(/prev\.dataset\.slideId = slide\.id/);
  expect(blk).toMatch(/if \(staleReport\(v, it\)\) \{ play\(\); return; \}/);
  expect(blk).toMatch(/Math\.abs\(it\.d - v\.duration\) > 0\.25/);
  expect(blk).toMatch(/const hi = Math\.min\(g\?\.end \?\? d, d\)/);
  expect(blk).toMatch(/FOLLOW_SETTLE_MS/);
  expect(blk).toMatch(/if \(g\?\.end != null && !g\.loop && v\.currentTime >= g\.end - 0\.05\) return;/);
  expect(ed).toMatch(/if \(m\.service_id && present\.service_id && m\.service_id !== present\.service_id\) return;/);
  // 캔버스는 늘 음소거 · 배경 소리는 미리 듣기(속성 · 사운드 탭)로만
  expect(blk).toMatch(/v\.muted = true;/);
  expect(ed).toMatch(/createPlayBar\(\{ media: m, ranged: false, label: "배경 영상 미리 듣기"/);
});
