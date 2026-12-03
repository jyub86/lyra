// 실행 취소 재설계 — 이 편집기가 바꾼 슬라이드만, rev가 그대로일 때만 되돌린다.
// 서버 도구(restore_slides)와 편집기 기록 모듈(client/editor/history.js)을 실제 도구 호출로 함께 시험한다.
import { test, expect, describe } from "bun:test";
import { copyFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setup, rejects } from "./_setup.js";

// client/editor/history.js는 실행파일에 "파일 자산"으로도 심긴다(core/assets.generated.js).
// 같은 프로세스에서 그 파일을 모듈로 다시 import하면 Bun이 자산으로 캐시한 것을 돌려줘
// named export가 사라진다(CLAUDE.md v4.20의 element-match와 같은 제약). 그래서 임시 사본을 불러온다.
const histCopy = join(mkdtempSync(join(tmpdir(), "lyra-hist-")), "history.js");
copyFileSync(join(dirname(fileURLToPath(import.meta.url)), "../client/editor/history.js"), histCopy);
const { createHistory } = await import(histCopy);

const { as } = await setup();

// 편집기 한 탭을 흉내 낸다: 도구 호출 → refresh(get_service) → 기록. 실행 취소는 restore_slides.
function editor(actor, service_id) {
  const call = as(actor);
  const h = createHistory(actor);
  const load = async () => (await call("get_service", { service_id })).slides;
  const ed = {
    h,
    async open() { h.reset(await load()); },
    async act(name, args) { h.noteCall(name, args); const r = await call(name, args); h.observe(await load()); return r; },
    async remote() { h.rebase(await load()); },   // 남의 변경 알림을 받고 다시 불러옴
    async undo() {
      const plan = h.undoPlan();
      try { const r = await call("restore_slides", { service_id, ...plan }); h.undone(r.revs); await ed.remote(); return "ok"; }
      catch (e) { if (e.code !== "CONFLICT") throw e; h.dropUndo(); await ed.remote(); return "refused"; }
    },
    async redo() {
      const plan = h.redoPlan();
      try { const r = await call("restore_slides", { service_id, ...plan }); h.redone(r.revs); await ed.remote(); return "ok"; }
      catch (e) { if (e.code !== "CONFLICT") throw e; h.dropRedo(); await ed.remote(); return "refused"; }
    },
  };
  return ed;
}

async function fresh(n = 3) {
  const A = as("tab:setup");
  const { service_id } = await A("create_service", { title: "zz undo", date: "2030-03-01", worship_part: "1부" });
  const ids = [];
  for (let i = 0; i < n; i++) ids.push((await A("add_slide", { service_id, elements: [{ type: "text", text: `s${i}` }] })).slide_id);
  const texts = async () => (await A("get_service", { service_id })).slides.map((s) => s.elements[0]?.text ?? "∅");
  return { service_id, ids, texts };
}
const T = (text) => [{ type: "text", text }];

describe("restore_slides (서버)", () => {
  test("base_rev가 맞으면 되돌리고, 하나라도 낡으면 아무것도 안 바꾼다(원자적)", async () => {
    const { service_id, ids, texts } = await fresh();
    const X = as("tab:X");
    await X("set_slide_elements", { slide_id: ids[0], elements: T("x0"), base_rev: 1 });   // rev 2
    await X("set_slide_elements", { slide_id: ids[1], elements: T("x1"), base_rev: 1 });   // rev 2
    await as("tab:Y")("set_slide_elements", { slide_id: ids[1], elements: T("y1"), base_rev: 2 });   // rev 3 (남)
    const e = await rejects(X("restore_slides", { service_id, ops: [
      { op: "update", slide_id: ids[0], base_rev: 2, slide: { elements: T("s0") } },
      { op: "update", slide_id: ids[1], base_rev: 2, slide: { elements: T("s1") } },
    ] }));
    expect(e.code).toBe("CONFLICT");
    expect(e.conflict.conflicts).toEqual([expect.objectContaining({ id: ids[1], base_rev: 2, rev: 3, updated_by: "tab:Y" })]);
    expect(await texts()).toEqual(["x0", "y1", "s2"]);    // ids[0]도 그대로(일부만 되돌리지 않는다)
  });

  test("insert는 같은 id를 원래 자리에 rev를 이어서 되살린다, 이미 있으면 CONFLICT", async () => {
    const { service_id, ids, texts } = await fresh();
    const X = as("tab:X");
    await X("remove_slide", { slide_id: ids[1], base_rev: 1 });
    const r = await X("restore_slides", { service_id, ops: [{ op: "insert", slide: { id: ids[1], elements: T("s1") }, position: 1, prev_rev: 1 }] });
    expect(r.revs[ids[1]]).toBe(2);
    expect(await texts()).toEqual(["s0", "s1", "s2"]);
    const e = await rejects(X("restore_slides", { service_id, ops: [{ op: "insert", slide: { id: ids[1], elements: T("dup") }, position: 0 }] }));
    expect(e.conflict.conflicts[0]).toMatchObject({ id: ids[1], exists: true });
  });

  test("order: 지금 순서가 expect와 같을 때만", async () => {
    const { service_id, ids, texts } = await fresh();
    const X = as("tab:X");
    const e = await rejects(X("restore_slides", { service_id, ops: [], order: { expect: [ids[2], ids[1], ids[0]], ids: [...ids] } }));
    expect(e.conflict.conflicts[0]).toMatchObject({ order: true });
    await X("restore_slides", { service_id, ops: [], order: { expect: [...ids], ids: [ids[2], ids[0], ids[1]] } });
    expect(await texts()).toEqual(["s2", "s0", "s1"]);
  });
});

describe("편집기 실행 취소 (history.js + 실제 도구)", () => {
  test("내가 바꾼 슬라이드만 되돌린다 — 다른 탭이 바꾼 슬라이드는 그대로", async () => {
    const { service_id, ids, texts } = await fresh();
    const A = editor("tab:A", service_id), B = editor("tab:B", service_id);
    await A.open(); await B.open();
    await A.act("set_slide_elements", { slide_id: ids[0], elements: T("A0"), base_rev: 1 });
    await B.act("set_slide_elements", { slide_id: ids[1], elements: T("B1"), base_rev: 1 });
    await A.remote();
    expect(await texts()).toEqual(["A0", "B1", "s2"]);
    expect(await A.undo()).toBe("ok");
    expect(await texts()).toEqual(["s0", "B1", "s2"]);    // 예전엔 예배 전체 교체로 B1도 사라졌다
    expect(await A.redo()).toBe("ok");
    expect(await texts()).toEqual(["A0", "B1", "s2"]);
  });

  test("내가 바꾼 슬라이드를 남이 그 뒤에 고쳤으면 거절 — 아무것도 안 바뀐다", async () => {
    const { service_id, ids, texts } = await fresh();
    const A = editor("tab:A", service_id), B = editor("tab:B", service_id);
    await A.open(); await B.open();
    await A.act("set_slide_elements", { slide_id: ids[0], elements: T("A0"), base_rev: 1 });
    await B.remote();
    await B.act("set_slide_elements", { slide_id: ids[0], elements: T("B0"), base_rev: 2 });
    await A.remote();
    expect(await A.undo()).toBe("refused");
    expect(await texts()).toEqual(["B0", "s1", "s2"]);
    expect(A.h.canUndo()).toBe(false);
  });

  test("여러 단계: 같은 슬라이드를 두 번 고친 뒤 두 번 되돌리기(버전 번호 바꿔 적기)", async () => {
    const { service_id, ids, texts } = await fresh();
    const A = editor("tab:A", service_id);
    await A.open();
    await A.act("set_slide_elements", { slide_id: ids[0], elements: T("a1"), base_rev: 1 });
    await A.act("set_slide_elements", { slide_id: ids[0], elements: T("a2"), base_rev: 2 });
    expect(await A.undo()).toBe("ok");
    expect(await texts()).toEqual(["a1", "s1", "s2"]);
    expect(await A.undo()).toBe("ok");
    expect(await texts()).toEqual(["s0", "s1", "s2"]);
    expect(await A.redo()).toBe("ok");
    expect(await A.redo()).toBe("ok");
    expect(await texts()).toEqual(["a2", "s1", "s2"]);
  });

  test("두 번 고친 사이에 남이 끼어들었으면 이전 단계는 거절(남의 변경을 지우지 않는다)", async () => {
    const { service_id, ids, texts } = await fresh();
    const A = editor("tab:A", service_id), B = editor("tab:B", service_id);
    await A.open();
    await A.act("set_slide_elements", { slide_id: ids[0], elements: T("a1"), base_rev: 1 });      // rev 2
    await B.open();
    await B.act("set_slide_elements", { slide_id: ids[0], elements: T("b"), base_rev: 2 });        // rev 3 (남)
    await A.remote();
    await A.act("set_slide_elements", { slide_id: ids[0], elements: T("a2+b"), base_rev: 3 });     // rev 4
    expect(await A.undo()).toBe("ok");                       // a2 → b 로 (남의 b는 남는다)
    expect(await texts()).toEqual(["b", "s1", "s2"]);
    expect(await A.undo()).toBe("refused");                  // a1 이전으로 가면 b가 지워진다 → 거절
    expect(await texts()).toEqual(["b", "s1", "s2"]);
  });

  test("추가·삭제·순서 바꾸기도 내 것만 되돌린다", async () => {
    const { service_id, ids, texts } = await fresh();
    const A = editor("tab:A", service_id), B = editor("tab:B", service_id);
    await A.open(); await B.open();
    // 추가
    const { slide_id: n } = await A.act("add_slide", { service_id, elements: T("new"), position: 1 });
    await B.act("add_slide", { service_id, elements: T("B-new") });
    await A.remote();
    expect(await A.undo()).toBe("ok");
    expect(await texts()).toEqual(["s0", "s1", "s2", "B-new"]);
    expect(await A.redo()).toBe("ok");
    expect(await texts()).toEqual(["s0", "new", "s1", "s2", "B-new"]);
    // 삭제
    await A.act("remove_slide", { slide_id: ids[2], base_rev: 1 });
    expect(await texts()).toEqual(["s0", "new", "s1", "B-new"]);
    expect(await A.undo()).toBe("ok");
    expect(await texts()).toEqual(["s0", "new", "s1", "s2", "B-new"]);
    // 순서 바꾸기 (남이 그 뒤에 장을 더하면 거절)
    const order = (await as("tab:A")("get_service", { service_id })).slides.map((s) => s.id);
    await A.act("reorder_slides", { service_id, ordered_slide_ids: [...order].reverse(), strict: true });
    expect(await texts()).toEqual(["B-new", "s2", "s1", "new", "s0"]);
    expect(await A.undo()).toBe("ok");
    expect(await texts()).toEqual(["s0", "new", "s1", "s2", "B-new"]);
    expect(await A.redo()).toBe("ok");
    await B.remote();
    await B.act("add_slide", { service_id, elements: T("B2") });
    await A.remote();
    expect(await A.undo()).toBe("refused");
    expect(n).toBeTruthy();
  });

  test("CLI·MCP·다른 탭이 바꾼 것은 내 기록에 들어오지 않는다(updated_by로 구분)", async () => {
    const { service_id, ids } = await fresh();
    const A = editor("tab:A", service_id);
    await A.open();
    await as("cli")("set_slide_elements", { slide_id: ids[0], elements: T("cli") });
    // 내 동작 직후 refresh가 남의 변경까지 같이 읽어도 그건 기록하지 않는다
    const entry = (A.h.noteCall("set_slide_hidden", {}), await as("tab:A")("set_slide_hidden", { slide_id: ids[1], hidden: true }),
      A.h.observe((await as("tab:A")("get_service", { service_id })).slides));
    expect(entry.slides.map((c) => c.id)).toEqual([ids[1]]);
  });
});
