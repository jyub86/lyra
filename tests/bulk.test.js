// 여러 장 한 번에 — 도구 한 번(한 트랜잭션 · 알림 한 번) · 바뀐 장만 알리고 받기 · 낙관적 편집기의 실행 취소 기록.
// (2026-12-05 첫 실사용 날: 클라우드에서 여러 장을 숨기면 장마다 요청·알림·예배 전체 다시 읽기가 일어나 느렸다)
import { test, expect, describe } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setup, rejects } from "./_setup.js";
import { createChangeLog, changedMessage, MAX_CHANGED } from "../core/lib/changes.js";
import { patchElements, copyStyleElements } from "../core/lib/element-match.js";

// client/ 파일은 실행파일에 "파일 자산"으로도 심겨 있어 같은 프로세스에서 모듈로 부르면 named export를 잃는다
// (undo.test.js와 같은 제약) → 임시 사본을 불러온다.
const here = dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "lyra-bulk-"));
copyFileSync(join(here, "../client/editor/history.js"), join(tmp, "history.js"));
copyFileSync(join(here, "../client/shared/live-sync.js"), join(tmp, "live-sync.js"));
const { createHistory } = await import(join(tmp, "history.js"));
const { mergeChange, planSync, applyPartial } = await import(join(tmp, "live-sync.js"));

const { as, db, rt } = await setup();
const A = as("tab:A");

async function fresh(n = 6, title = "zz bulk") {
  const { service_id } = await A("create_service", { title, date: "2030-04-01", worship_part: "1부" });
  const ids = [];
  for (let i = 0; i < n; i++) {
    ids.push((await A("add_slide", { service_id, elements: [
      { type: "shape", shape: "rect", fill: "#223344", x: 0, y: 0.8, w: 1, h: 0.2 },
      { type: "text", text: `가사 ${i}`, bind: "lyrics", color: "#ffffff", html: "<b>굳은 글</b>" },
    ] })).slide_id);
  }
  const rows = () => db.all("SELECT id, position, rev, hidden FROM slides WHERE service_id = ? ORDER BY position", service_id);
  return { service_id, ids, rows };
}
// 이 블록 안에서 나온 "changed" 알림
async function events(fn) {
  const seen = [];
  const off = rt.events.subscribe("changed", (p) => seen.push(p));
  try { await fn(); } finally { off(); }
  return seen;
}

describe("set_slide_hidden — 여러 장", () => {
  test("한 번에 숨기고 revs를 돌려준다 · 알림 한 번(바뀐 장과 rev)", async () => {
    const { service_id, ids, rows } = await fresh();
    let r;
    const seen = await events(async () => { r = await A("set_slide_hidden", { slide_ids: ids.slice(0, 4), hidden: true, base_revs: Object.fromEntries(ids.slice(0, 4).map((id) => [id, 1])) }); });
    expect(r).toEqual({ ok: true, hidden: true, count: 4, revs: Object.fromEntries(ids.slice(0, 4).map((id) => [id, 2])) });
    expect(rows().map((x) => x.hidden)).toEqual([1, 1, 1, 1, 0, 0]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tool: "set_slide_hidden", service_id, slides: r.revs });
    expect(seen[0].full).toBeUndefined();
  });

  test("base_revs가 하나라도 낡으면 아무것도 안 바꾸고, 어긋난 장을 **모두** 알려 준다", async () => {
    const { ids, rows } = await fresh();
    await as("tab:B")("set_slide_elements", { slide_id: ids[1], elements: [], base_rev: 1 });   // 남이 먼저 고침 → rev 2
    await as("tab:B")("set_slide_elements", { slide_id: ids[3], elements: [], base_rev: 1 });
    const before = rows();
    const seen = await events(async () => {
      const e = await rejects(A("set_slide_hidden", { slide_ids: ids, hidden: true, base_revs: Object.fromEntries(ids.map((id) => [id, 1])) }));
      expect(e.code).toBe("CONFLICT");
      expect(e.conflict.conflicts.map((c) => c.id).sort()).toEqual([ids[1], ids[3]].sort());
      expect(e.conflict.conflicts.every((c) => c.base_rev === 1 && c.rev === 2)).toBe(true);
      expect(e.message).toContain("2장");
    });
    expect(rows()).toEqual(before);   // 원자적
    expect(seen).toHaveLength(0);     // 실패는 알리지 않는다
  });

  test("예전 호출(slide_id 하나)은 결과 모양 그대로 · 없는 장은 조용히 ok", async () => {
    const { ids } = await fresh(2);
    expect(await A("set_slide_hidden", { slide_id: ids[0], hidden: true })).toEqual({ ok: true, hidden: true, rev: 2 });
    expect(await A("set_slide_hidden", { slide_id: "없는-장", hidden: true })).toEqual({ ok: true, hidden: true, rev: null });
    expect((await rejects(A("set_slide_hidden", { slide_ids: [ids[1], "없는-장"], hidden: true }))).message).toContain("unknown slide");
  });
});

describe("remove_slide — 여러 장", () => {
  test("한 번에 지우고 자리를 한 번만 메운다(빈틈 없음) · 알림 한 번(removed)", async () => {
    const { service_id, ids, rows } = await fresh(8);
    let r;
    const gone = [ids[1], ids[4], ids[5]];
    const seen = await events(async () => { r = await A("remove_slide", { slide_ids: gone, base_revs: Object.fromEntries(gone.map((id) => [id, 1])) }); });
    expect(r).toEqual({ ok: true, removed: gone });
    expect(rows().map((x) => x.id)).toEqual(ids.filter((id) => !gone.includes(id)));
    expect(rows().map((x) => x.position)).toEqual([0, 1, 2, 3, 4]);
    expect(rows().every((x) => x.rev === 1)).toBe(true);   // 자리만 밀린 장은 rev를 올리지 않는다
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ service_id, removed: gone, slides: {} });
  });

  test("낡은 base_revs → 아무것도 안 지운다(어긋난 장 전부) · 이미 지워진 장은 건너뛴다", async () => {
    const { ids, rows } = await fresh(5);
    await as("tab:B")("set_slide_hidden", { slide_id: ids[2], hidden: true });   // rev 2
    const e = await rejects(A("remove_slide", { slide_ids: [ids[0], ids[2]], base_revs: { [ids[0]]: 1, [ids[2]]: 1 } }));
    expect(e.code).toBe("CONFLICT");
    expect(e.conflict.conflicts.map((c) => c.id)).toEqual([ids[2]]);
    expect(rows()).toHaveLength(5);
    await A("remove_slide", { slide_id: ids[4] });
    expect(await A("remove_slide", { slide_ids: [ids[3], ids[4]], base_revs: { [ids[3]]: 1, [ids[4]]: 1 } })).toEqual({ ok: true, removed: [ids[3]] });
    expect(rows().map((x) => x.position)).toEqual([0, 1, 2]);
  });

  test("자동화 역할: 남의 예배는 여러 장이어도 FORBIDDEN(하나도 안 지운다) · 자기 예배는 된다", async () => {
    const bot = { kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp", client: null };
    const B = as(bot);
    const { ids, rows } = await fresh(3);
    const e = await rejects(B("remove_slide", { slide_ids: ids }));
    expect(e.code).toBe("FORBIDDEN");
    expect(rows()).toHaveLength(3);
    const { service_id } = await B("create_service", { title: "zz 봇", date: "2030-04-02", worship_part: "1부" });
    const own = [(await B("add_slide", { service_id, elements: [] })).slide_id, (await B("add_slide", { service_id, elements: [] })).slide_id];
    expect((await B("remove_slide", { slide_ids: own })).removed).toEqual(own);
  });
});

describe("순서·일괄 도구는 바뀐 것만 쓰고 알린다", () => {
  test("reorder_slides: 자리가 바뀐 장만 쓴다 · 알림은 order", async () => {
    const { service_id, ids, rows } = await fresh(6);
    const next = [ids[0], ids[1], ids[3], ids[2], ids[4], ids[5]];
    let r;
    const seen = await events(async () => { r = await A("reorder_slides", { service_id, ordered_slide_ids: next, strict: true }); });
    expect(r).toEqual({ ok: true, moved: 2 });
    expect(rows().map((x) => x.id)).toEqual(next);
    expect(seen[0]).toMatchObject({ service_id, order: next });   // 새 순서 전체 — 받는 쪽이 다시 읽지 않는다
    // strict 없이 일부만 주면 순서 전체를 모른다 → order: true(받는 쪽이 다시 읽는다)
    const seen2 = await events(() => A("reorder_slides", { service_id, ordered_slide_ids: [ids[5], ids[4]] }));
    expect(seen2[0].order).toBe(true);
  });

  test("장 여러 개를 가운데 넣어도 뒤의 장은 한 번만 민다(자리 빈틈 없음) · 되살리기도 자리 한 번에", async () => {
    const { service_id, ids, rows } = await fresh(6);
    const added = (await A("add_image_slides", { service_id, urls: ["/uploads/a.png", "/uploads/b.png", "/uploads/c.png"], position: 2 })).slide_ids;
    expect(added).toHaveLength(3);
    expect(rows().map((x) => x.position)).toEqual([...Array(6 + added.length).keys()]);
    expect(rows().map((x) => x.id)).toEqual([ids[0], ids[1], ...added, ...ids.slice(2)]);
    // 지운 뒤 되살리기(restore_slides insert 여러 장) → 원래 자리 · 빈틈 없음
    const before = rows().map((x) => x.id);
    const gone = [before[1], before[3], before[6]];
    const snap = Object.fromEntries((await A("get_slides", { service_id, slide_ids: gone })).slides.map((s) => [s.id, s]));
    await A("remove_slide", { slide_ids: gone });
    await A("restore_slides", { service_id, ops: gone.map((id) => ({ op: "insert", slide: { id, elements: snap[id].elements }, position: before.indexOf(id), prev_rev: 1 })) });
    expect(rows().map((x) => x.id)).toEqual(before);
    expect(rows().map((x) => x.position)).toEqual([...Array(before.length).keys()]);
  });

  test("update_elements·copy_slide_style 결과 = 편집기가 먼저 그리는 함수(patchElements·copyStyleElements)의 결과", async () => {
    const { service_id, ids } = await fresh(4);
    const get = async (id) => (await A("get_slides", { service_id, slide_ids: [id] })).slides[0];
    const before = await get(ids[1]);
    const patch = { fill: "#123456", y: 0.7 };
    const r = await A("update_elements", { slide_ids: ids.slice(1), key: "type:shape:1", patch });
    expect(r.revs).toEqual(Object.fromEntries(ids.slice(1).map((id) => [id, 2])));
    expect((await get(ids[1])).elements).toEqual(patchElements(before.elements, "type:shape:1", patch).elements);

    await A("set_slide_elements", { slide_id: ids[0], elements: [
      { type: "shape", shape: "rect", fill: "#000", x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
      { type: "text", text: "원본", bind: "lyrics", color: "#ff0000", size: 7, x: 0.2 },
    ] });
    const src = await get(ids[0]), tgt = await get(ids[2]);
    await A("copy_slide_style", { source_slide_id: ids[0], target_slide_ids: [ids[2]] });
    expect((await get(ids[2])).elements).toEqual(copyStyleElements(src.elements, tgt.elements).elements);
  });

  test("copy_slide_style: 짝이 하나도 없는 장은 쓰지 않는다(rev 그대로 · 알림에도 없음)", async () => {
    const { service_id, ids } = await fresh(2);
    const { slide_id: empty } = await A("add_slide", { service_id, elements: [{ type: "image", url: "/uploads/x.png" }] });
    let r;
    const seen = await events(async () => { r = await A("copy_slide_style", { source_slide_id: ids[0], target_slide_ids: [ids[1], empty] }); });
    expect(Object.keys(r.revs)).toEqual([ids[1]]);
    expect(db.get("SELECT rev FROM slides WHERE id = ?", empty).rev).toBe(1);
    expect(Object.keys(seen[0].slides)).toEqual([ids[1]]);
  });

  test("장을 더하는 도구처럼 changes를 약속하지 않은 도구는 목록 없이 알린다(받는 쪽이 전체를 다시 읽는다)", async () => {
    const { service_id } = await fresh(1);
    const seen = await events(() => A("add_slide", { service_id, elements: [] }));
    expect(seen[0].slides).toBeUndefined();
    expect(seen[0].service_id).toBeUndefined();
  });
});

describe("get_slides(slide_ids)", () => {
  test("고른 장만(자리 순) · 없는 장·다른 예배의 장은 missing · total 없음", async () => {
    const a = await fresh(3), b = await fresh(1, "zz other");
    const r = await A("get_slides", { service_id: a.service_id, slide_ids: [a.ids[2], "없는-장", a.ids[0], b.ids[0]] });
    expect(r.slides.map((s) => s.id)).toEqual([a.ids[0], a.ids[2]]);
    expect(r.missing.sort()).toEqual(["없는-장", b.ids[0]].sort());
    expect(r.total).toBeUndefined();
  });
});

describe("알림 모양(core/lib/changes.js)", () => {
  test("요약 규칙", () => {
    const c0 = createChangeLog();
    expect(c0.summary()).toEqual({ slides: {} });   // 아무것도 안 바뀜
    const c1 = createChangeLog();
    c1.slides("S", { a: 2 }); c1.removed("S", ["b"]); c1.slides("S", { b: 5 }); c1.removed("S", ["a"]);
    expect(c1.summary()).toEqual({ service_id: "S", slides: { b: 5 }, removed: ["a"] });
    const c2 = createChangeLog(); c2.slides("S", { a: 1 }); c2.order("S");
    expect(c2.summary()).toEqual({ service_id: "S", slides: { a: 1 }, order: true });
    const c2b = createChangeLog(); c2b.order("S", ["b", "a"]);
    expect(c2b.summary()).toEqual({ service_id: "S", slides: {}, order: ["b", "a"] });
    const c3 = createChangeLog(); c3.slides("S", { a: 1 }); c3.slides("T", { b: 1 });
    expect(c3.summary()).toEqual({});   // 예배 둘 → 모른다
    const c4 = createChangeLog(); c4.full("S");
    expect(c4.summary()).toEqual({ service_id: "S", full: true });
    const c5 = createChangeLog(); c5.slides("S", Object.fromEntries(Array.from({ length: MAX_CHANGED + 1 }, (_, i) => [`x${i}`, 2])));
    expect(c5.summary()).toEqual({ service_id: "S", full: true });   // 너무 많으면 목록 대신 full
  });
  test("WebSocket 메시지는 아는 필드만", () => {
    expect(changedMessage({ tool: "t", origin: "o", service_id: "S", slides: { a: 1 }, secret: 1 }))
      .toEqual({ type: "changed", tool: "t", origin: "o", service_id: "S", slides: { a: 1 } });
    expect(changedMessage({ tool: "t" })).toEqual({ type: "changed", tool: "t", origin: null });
  });
});

describe("받는 쪽(client/shared/live-sync.js)", () => {
  const local = [{ id: "a", rev: 1 }, { id: "b", rev: 3 }, { id: "c", rev: 1 }];
  const msg = (m) => ({ type: "changed", ...m });
  test("다른 예배만 바뀜 → 아무것도 · 이미 가진 rev → 아무것도 · 내용만 → 그 장만 · 지움 → 빼기", () => {
    expect(planSync(mergeChange(null, msg({ service_id: "T", slides: { x: 2 } })), "S", local)).toEqual({ kind: "none" });
    expect(planSync(mergeChange(null, msg({ service_id: "S", slides: { b: 3 } })), "S", local)).toEqual({ kind: "none" });
    expect(planSync(mergeChange(null, msg({ slides: {} })), "S", local)).toEqual({ kind: "none" });
    let p = mergeChange(null, msg({ service_id: "S", slides: { a: 2 } }));
    p = mergeChange(p, msg({ service_id: "S", slides: { c: 4 }, removed: ["b"] }));
    expect(planSync(p, "S", local)).toEqual({ kind: "partial", fetch: ["a", "c"], removed: ["b"] });
  });
  test("순서: 새 순서가 실려 오면 다시 읽지 않고 세운다 · 그 뒤 지운 장도 · 장 집합이 다르면 전체", async () => {
    let p = mergeChange(null, msg({ service_id: "S", slides: {}, order: ["c", "a", "b"] }));
    expect(planSync(p, "S", local)).toEqual({ kind: "partial", fetch: [], removed: [], order: ["c", "a", "b"] });
    p = mergeChange(p, msg({ service_id: "S", slides: {}, removed: ["a"] }));
    expect(planSync(p, "S", local)).toEqual({ kind: "partial", fetch: [], removed: ["a"], order: ["c", "b"] });
    expect(planSync(mergeChange(null, msg({ service_id: "S", slides: {}, order: ["a", "b"] })), "S", local).kind).toBe("full");
    expect(planSync(mergeChange(null, msg({ service_id: "S", slides: {}, order: ["a", "b", "c"] })), "S", local)).toEqual({ kind: "none" });
    const svc = { id: "S", slides: local.map((s) => ({ ...s })) };
    await applyPartial(svc, { fetch: [], removed: ["a"], order: ["c", "b"] }, () => { throw new Error("부르면 안 된다"); });
    expect(svc.slides.map((s) => s.id)).toEqual(["c", "b"]);
  });
  test("모르는 변경·순서 모양 모름·모르는 장·너무 많음 → 전체를 다시 읽는다", () => {
    expect(planSync(mergeChange(null, msg({ tool: "add_slide" })), "S", local).kind).toBe("full");
    expect(planSync(mergeChange(null, msg({ service_id: "S", slides: {}, order: true })), "S", local).kind).toBe("full");
    expect(planSync(mergeChange(null, msg({ service_id: "S", slides: { z: 1 } })), "S", local).kind).toBe("full");
    expect(planSync(mergeChange(null, msg({ service_id: "S", full: true })), "S", local).kind).toBe("full");
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`s${i}`, 2]));
    expect(planSync(mergeChange(null, msg({ service_id: "S", slides: many })), "S", Object.keys(many).map((id) => ({ id, rev: 1 }))).kind).toBe("full");
  });
  test("applyPartial: 그 장만 받아 자리에서 바꾸고, 지운 장은 빼고, 내가 더 새 버전이면 그대로 둔다", async () => {
    const { service_id, ids } = await fresh(4);
    const svc = await A("get_service", { service_id });
    await as("tab:B")("set_slide_hidden", { slide_ids: [ids[1], ids[2]], hidden: true });
    svc.slides[2].rev = 9;   // 내가 이미 더 새 버전을 썼다고 치자
    const calls = [];
    const call = (name, args) => { calls.push([name, args.slide_ids]); return A(name, args); };
    const changed = await applyPartial(svc, { fetch: [ids[1], ids[2]], removed: [ids[3]] }, call);
    expect(calls).toEqual([["get_slides", [ids[1], ids[2]]]]);
    expect(changed.sort()).toEqual([ids[1], ids[2]].sort());
    expect(svc.slides.map((s) => s.id)).toEqual([ids[0], ids[1], ids[2]]);
    expect(svc.slides[1]).toMatchObject({ hidden: 1, rev: 2 });
    expect(svc.slides[2]).toMatchObject({ hidden: 0, rev: 9 });
    // 받으려던 장이 그 사이 사라졌으면 null → 전체를 다시 읽게
    await A("remove_slide", { slide_id: ids[0] });
    expect(await applyPartial(svc, { fetch: [ids[0]], removed: [] }, call)).toBeNull();
  });
});

describe("편집기 실행 취소 — 낙관적 쓰기(mineIds)", () => {
  test("mineIds로 내 장을 가린다(클라우드: updated_by = 이메일이라 탭을 가를 수 없다)", async () => {
    const { service_id, ids } = await fresh(3);
    const load = async () => (await A("get_service", { service_id })).slides;
    const h = createHistory("tab:ME");   // 서버가 남긴 updated_by(tab:A)와 다르다 — 예전엔 아무것도 기록되지 않았다
    h.reset(await load());
    const r = await A("set_slide_hidden", { slide_ids: [ids[0], ids[1]], hidden: true });
    await as("tab:B")("set_slide_hidden", { slide_id: ids[2], hidden: true });   // 같은 때 남의 변경
    expect(h.observe(await load(), new Set(Object.keys(r.revs))).slides.map((c) => c.id).sort()).toEqual([ids[0], ids[1]].sort());
    const plan = h.undoPlan();
    await A("restore_slides", { service_id, ...plan });
    expect((await load()).map((s) => s.hidden)).toEqual([0, 0, 1]);   // 남의 숨김은 그대로
  });

  test("화면을 먼저 바꾼 다음 동작이 앞 동작의 기준에 섞이지 않는다(두 동작 모두 되돌릴 수 있다)", async () => {
    const { service_id, ids } = await fresh(3);
    const load = async () => (await A("get_service", { service_id })).slides;
    const h = createHistory("tab:ME");
    const view = await load();
    h.reset(view);
    // 동작 1(숨기기 ids[0])을 보내는 사이에 동작 2(지우기 ids[2])가 화면에 먼저 반영됐다.
    view[0] = { ...view[0], hidden: 1 };
    const optimistic = view.filter((s) => s.id !== ids[2]);
    const r1 = await A("set_slide_hidden", { slide_ids: [ids[0]], hidden: true });
    optimistic[0] = { ...optimistic[0], rev: r1.revs[ids[0]] };
    expect(h.observe(optimistic, new Set([ids[0]])).slides).toHaveLength(1);
    // 동작 2가 서버에 간다
    h.noteCall("remove_slide", { slide_ids: [ids[2]] });
    await A("remove_slide", { slide_ids: [ids[2]] });
    const e2 = h.observe(await load(), new Set());
    expect(e2?.slides.map((c) => [c.id, c.after])).toEqual([[ids[2], null]]);
    // 둘 다 되돌린다(최근 것부터)
    let rr = await A("restore_slides", { service_id, ...h.undoPlan() }); h.undone(rr.revs);
    expect((await load()).map((s) => s.id)).toEqual(ids);
    rr = await A("restore_slides", { service_id, ...h.undoPlan() }); h.undone(rr.revs);
    expect((await load()).map((s) => s.hidden)).toEqual([0, 0, 0]);
  });

  test("rebase(slides, ids)는 그 장만 기준을 옮긴다", async () => {
    const { service_id, ids } = await fresh(2);
    const load = async () => (await A("get_service", { service_id })).slides;
    const h = createHistory("tab:ME");
    const base = await load();
    h.reset(base);
    await as("tab:B")("set_slide_hidden", { slide_id: ids[1], hidden: true });   // 남
    const now = await load();
    h.rebase(now, [ids[1]]);
    const r = await A("set_slide_hidden", { slide_ids: [ids[1]], hidden: false });
    expect(h.observe(await load(), new Set(Object.keys(r.revs)))?.slides.map((c) => [c.id, c.beforeRev, c.afterRev])).toEqual([[ids[1], 2, 3]]);
  });
});
