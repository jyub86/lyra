// 발표 세션 분리(설계 3.4)와 접속자 표시(설계 3.3).
//   · 발표할 예배는 present_start(▶ 발표)로만 바뀐다. 편집기에서 예배를 여는 것은 발표에 영향이 없다.
//   · 세션에는 누가·언제 시작했는지가 남는다. 같은 예배로 다시 시작하면 위치를 지킨다.
//   · 저장소(ctx.present)를 꽂으면 상태가 거기 남는다 — 클라우드 DO가 Hibernation 뒤에도 epoch를 잇는 방법.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { setup } from "./_setup.js";
import { readPresence, presenceList } from "../core/lib/presence.js";

const { reg } = await setup();
const store = () => { let v = null; return { load: () => v, save: (s) => { v = JSON.parse(JSON.stringify(s)); }, peek: () => v }; };
const actor = { kind: "user", id: "kim@example.org", role: "editor", via: "http", client: null };
const run = (st, name, args, extra = {}) => reg.execute(name, args, reg.makeCtx({ present: st, actor, origin: "tab1", ...extra }));

describe("발표 세션", () => {
  test("present_start: 새 세션 = 첫 장 · 누가·언제 · 같은 예배로 다시 시작하면 위치 유지", async () => {
    const st = store();
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present", (p) => seen.push(p.action));
    const a = await run(st, "present_start", { service_id: "SVC_A" });
    expect(a).toMatchObject({ service_id: "SVC_A", index: 0, blackout: false, started_by: "kim@example.org" });
    expect(a.session_id).toBeTruthy();
    expect(a.started_at).toMatch(/^\d{4}-\d\d-\d\dT/);
    await run(st, "present_goto", { page_index: 7 });
    const again = await run(st, "present_start", { service_id: "SVC_A" });   // 발표 창을 하나 더 열어도
    expect(again.index).toBe(7);
    expect(again.session_id).toBe(a.session_id);
    const b = await run(st, "present_start", { service_id: "SVC_B" }, { actor: { ...actor, id: "lee@example.org" } });
    expect(b).toMatchObject({ service_id: "SVC_B", index: 0, started_by: "lee@example.org" });
    expect(b.session_id).not.toBe(a.session_id);
    const c = await run(st, "present_start", { service_id: "SVC_B", page_index: 3 });
    expect(c.index).toBe(3);
    off();
    // 같은 예배·위치 지정 없는 다시 시작은 알림도 없다(발표 화면이 깜박이지 않게)
    expect(seen).toEqual(["start", "goto", "start", "goto"]);
  });

  test("seq는 늘고 epoch는 저장소에 남는다(DO가 메모리에서 내려갔다 올라와도 같다)", async () => {
    const st = store();
    const a = await run(st, "present_start", { service_id: "S" });
    const b = await run(st, "present_goto", { page_index: 1 });
    expect(b.seq).toBe(a.seq + 1);
    expect(b.epoch).toBe(a.epoch);
    // 새 객체(= 메모리에서 내려갔다 다시 만든 DO)가 같은 저장소를 읽는다
    const read = await reg.execute("get_presentation_state", {}, reg.makeCtx({ present: { load: st.load, save: st.save } }));
    expect(read).toMatchObject({ epoch: a.epoch, seq: b.seq, index: 1, service_id: "S" });
  });

  test("present_goto에 다른 예배를 주면 새 세션(편집기는 먼저 확인을 받는다) · present_set_service는 예전 이름", async () => {
    const st = store();
    const a = await run(st, "present_start", { service_id: "S1" });
    const g = await run(st, "present_goto", { service_id: "S2", page_index: 4 });
    expect(g).toMatchObject({ service_id: "S2", index: 4 });
    expect(g.session_id).not.toBe(a.session_id);
    const same = await run(st, "present_set_service", { service_id: "S2" });
    expect(same.index).toBe(4);                // 같은 예배면 위치 유지
    const other = await run(st, "present_set_service", { service_id: "S3" });
    expect(other).toMatchObject({ service_id: "S3", index: 0 });
  });

  test("발표 도구는 읽기 전용 모드에서도 된다(비상 발표 노드) · 검토자는 못 한다", async () => {
    const st = store();
    expect((await run(st, "present_start", { service_id: "S" }, { readonly: true })).ok).toBe(true);
    const e = await run(st, "present_start", { service_id: "S" }, { actor: { ...actor, role: "reviewer" } }).catch((x) => x);
    expect(e.code).toBe("FORBIDDEN");
  });

  test("편집기는 예배를 열 때 발표를 바꾸지 않는다(present_set_service 호출 제거)", () => {
    const src = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/callTool\(\s*["']present_set_service/);
    const body = src.slice(src.indexOf("async function selectService"), src.indexOf("\n}\n", src.indexOf("async function selectService")));
    expect(body).not.toMatch(/callTool\(\s*["']present_/);
    // ▶ 발표는 세션 시작 주소로 연다
    expect(src).toMatch(/\/presenter\/\?start=/);
    const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
    expect(pres).toMatch(/present_start/);
    expect(pres).toMatch(/history\.replaceState/);   // 새로 고쳐도 세션을 다시 시작하지 않게
  });
});

describe("접속자 표시", () => {
  test("readPresence: 모양이 맞는 것만 받는다", () => {
    const ok = readPresence(JSON.stringify({ type: "presence", tab: "t-1", service_id: "01ABC", slide_id: "01DEF", editing: true, device: "iPad<script>" }));
    expect(ok).toEqual({ tab: "t-1", service_id: "01ABC", slide_id: "01DEF", editing: true, device: "iPadscript" });
    expect(readPresence(JSON.stringify({ type: "presence", tab: "bad tab!" }))).toBeNull();
    expect(readPresence(JSON.stringify({ type: "other", tab: "t" }))).toBeNull();
    expect(readPresence("not json")).toBeNull();
    expect(readPresence("x".repeat(2000))).toBeNull();
    expect(readPresence(JSON.stringify({ type: "presence", tab: "t", service_id: "../x", editing: "yes" })))
      .toEqual({ tab: "t", service_id: null, slide_id: null, editing: false, device: null });
  });

  test("presenceList: 같은 탭은 최근 것만 · 탭 순 · who는 서버가 붙인 값", () => {
    const list = presenceList([
      { tab: "b", who: "lee@example.org", service_id: "S", slide_id: "X", editing: false, at: "2026-12-04T01:00:00Z" },
      { tab: "a", who: null, device: "iPhone", service_id: "S", slide_id: null, at: "2026-12-04T01:00:00Z" },
      { tab: "b", who: "lee@example.org", service_id: "S", slide_id: "Y", editing: true, at: "2026-12-04T01:00:05Z" },
      null,
    ]);
    expect(list.map((p) => [p.tab, p.slide_id, p.editing])).toEqual([["a", null, false], ["b", "Y", true]]);
    expect(list[1].who).toBe("lee@example.org");
  });
});
