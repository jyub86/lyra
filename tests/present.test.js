// 발표 세션 분리(설계 3.4)와 접속자 표시(설계 3.3).
//   · 발표할 예배는 present_start(▶ 발표)로만 바뀐다. 편집기에서 예배를 여는 것은 발표에 영향이 없다.
//   · 세션에는 누가·언제 시작했는지가 남는다. 같은 예배로 다시 시작하면 위치를 지킨다.
//   · 저장소(ctx.present)를 꽂으면 상태가 거기 남는다 — 클라우드 DO가 Hibernation 뒤에도 epoch를 잇는 방법.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { setup } from "./_setup.js";
import { readPresence, presenceList } from "../core/lib/presence.js";
import { createMemoryPresentStore, MAX_SESSIONS } from "../core/tools/present.tools.js";

const { reg } = await setup();
// 세션마다 따로 두는 저장소(설치판과 같은 것). presenters = 세션마다 붙은 발표 화면 수(시험이 정한다).
const store = (presenters = {}) => {
  const s = createMemoryPresentStore();
  s.setPresenterCounter((id) => presenters[id] ?? 0);
  return s;
};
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
    const read = await reg.execute("get_presentation_state", {}, reg.makeCtx({ present: { load: st.load, save: st.save, list: st.list } }));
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
    // ▶ 발표는 세션 시작 주소로 연다(presenterUrl — 기본 세션이면 예전 주소 /presenter/?start=<예배>)
    expect(src).toMatch(/function presenterUrl\(id, sid = DEFAULT_SESSION/);
    expect(src).toMatch(/q\.set\("start", id\)/);
    const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
    expect(pres).toMatch(/present_start/);
    expect(pres).toMatch(/history\.replaceState/);   // 새로 고쳐도 세션을 다시 시작하지 않게
  });
});

describe("여러 발표 세션(v4.39)", () => {
  test("세션 둘이 서로 다른 예배를 따로 넘긴다 · 알림에 세션이 실린다 · seq·epoch는 세션마다", async () => {
    const st = store();
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present", (p) => seen.push([p.session, p.action, p.index]));
    const main = await run(st, "present_start", { service_id: "SVC_A" });
    const edu = await run(st, "present_start", { service_id: "SVC_B", session: "edu-0001", name: "  교육관  " });
    expect(edu).toMatchObject({ session: "edu-0001", name: "교육관", service_id: "SVC_B", index: 0 });
    expect(edu.epoch).not.toBe(main.epoch);
    await run(st, "present_goto", { page_index: 5 });                          // 세션 없음 = 기본 세션(예전 호출)
    await run(st, "present_goto", { page_index: 2, session: "edu-0001" });
    await run(st, "present_blackout", { on: true, session: "edu-0001" });
    off();
    const a = await run(st, "get_presentation_state", {});
    const b = await run(st, "get_presentation_state", { session: "edu-0001" });
    expect(a).toMatchObject({ session: "main", name: "기본", service_id: "SVC_A", index: 5, blackout: false });
    expect(b).toMatchObject({ session: "edu-0001", service_id: "SVC_B", index: 2, blackout: true });
    expect(seen).toEqual([["main", "start", 0], ["edu-0001", "start", 0], ["main", "goto", 5], ["edu-0001", "goto", 2], ["edu-0001", "blackout", 2]]);
    expect(b.seq).toBe(3);
    expect(a.seq).toBe(2);
  });

  test("목록(sessions: true): 기본 먼저 · 발표 화면 수(live) · 마지막으로 넘긴 사람 · 기본 세션은 늘 있다", async () => {
    const st = store({ "edu-0002": 1 });
    const empty = await run(st, "get_presentation_state", { sessions: true });
    expect(empty.sessions.map((x) => x.session)).toEqual(["main"]);
    expect(empty.sessions[0]).toMatchObject({ name: "기본", default: true, live: false, service_id: null });
    await run(st, "present_start", { service_id: "S2", session: "edu-0002", name: "교육관" }, { actor: { ...actor, id: "lee@example.org" } });
    await run(st, "present_start", { service_id: "S1" });
    const r = await run(st, "get_presentation_state", { sessions: true });
    expect(r.session).toBe("main");
    expect(r.sessions.map((x) => [x.session, x.name, x.service_id, x.live])).toEqual([["main", "기본", "S1", false], ["edu-0002", "교육관", "S2", true]]);
    expect(r.sessions[1].driver).toMatchObject({ who: "lee@example.org", tab: "tab1" });
    expect(r.sessions[1].presenters).toBe(1);
  });

  test("이름 바꾸기 · 끝내기(다른 세션은 지운다 · 기본 세션은 비운다) · 끝난 세션 조작은 NOT_FOUND · 되살리기(restore)", async () => {
    const st = store();
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present", (p) => seen.push([p.session, p.action, p.reason ?? null]));
    await run(st, "present_start", { service_id: "S1" });
    await run(st, "present_start", { service_id: "S2", session: "edu-0003" });
    expect((await run(st, "get_presentation_state", { session: "edu-0003" })).name).toBe("세션 2");   // 이름을 안 주면 "세션 N"
    expect((await run(st, "present_session_rename", { session: "edu-0003", name: "교육관" })).name).toBe("교육관");
    expect((await run(st, "present_session_rename", { name: "본당" })).name).toBe("본당");
    expect((await run(st, "present_session_rename", { name: "   " }).catch((e) => e)).code).toBe("INVALID_INPUT");
    expect(await run(st, "present_session_end", { session: "edu-0003" })).toMatchObject({ ended: true });
    expect((await run(st, "present_session_end", { session: "edu-0003" })).already).toBe(true);   // 두 번 눌러도 괜찮다
    expect((await run(st, "get_presentation_state", { session: "edu-0003" }).catch((e) => e)).code).toBe("NOT_FOUND");
    expect((await run(st, "present_goto", { session: "edu-0003", page_index: 1 }).catch((e) => e)).code).toBe("NOT_FOUND");
    expect((await run(st, "present_blackout", { session: "edu-0003", on: true }).catch((e) => e)).code).toBe("NOT_FOUND");
    // 발표 화면이 자기 세션을 되살린다(끝난 줄 모르고 넘기던 창 · 서버 재시작)
    const back = await run(st, "present_goto", { session: "edu-0003", page_index: 4, service_id: "S2", restore: true, name: "교육관" });
    expect(back).toMatchObject({ session: "edu-0003", name: "교육관", service_id: "S2", index: 4 });
    // 기본 세션 끝내기 = 비우기(이름·epoch는 남는다 — 붙어 있는 발표 화면이 "재시작"으로 읽지 않게)
    const before = await run(st, "get_presentation_state", {});
    await run(st, "present_session_end", {});
    const after = await run(st, "get_presentation_state", {});
    expect(after).toMatchObject({ session: "main", name: "본당", service_id: null, epoch: before.epoch });
    expect(after.seq).toBeGreaterThan(before.seq);
    off();
    expect(seen.filter((x) => x[1] === "end")).toEqual([["edu-0003", "end", "manual"], ["main", "end", "manual"]]);
    expect(seen.filter((x) => x[1] === "rename").map((x) => x[0])).toEqual(["edu-0003", "main"]);
  });

  test("발표 화면 없이 12시간 넘게 쉰 세션은 목록을 볼 때 저절로 끝난다(발표 화면이 붙어 있으면 그대로)", async () => {
    const counts = {};
    const st = store(counts);
    await run(st, "present_start", { service_id: "S1" });
    await run(st, "present_start", { service_id: "S2", session: "edu-0004", name: "교육관" });
    await run(st, "present_start", { service_id: "S3", session: "yth-0004", name: "청년부" });
    const old = new Date(Date.now() - 13 * 3600e3).toISOString();
    for (const id of ["main", "edu-0004", "yth-0004"]) { const s = st.load(id); s.last_at = old; st.save(s); }
    counts["yth-0004"] = 1;   // 청년부는 발표 화면이 붙어 있다
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present", (p) => seen.push([p.session, p.action, p.reason]));
    const r = await run(st, "get_presentation_state", { sessions: true });
    off();
    expect(r.sessions.map((x) => [x.session, x.service_id])).toEqual([["main", null], ["yth-0004", "S3"]]);
    expect(seen).toEqual([["main", "end", "idle"], ["edu-0004", "end", "idle"]]);
    // 예전 상태(last_at 없음 — 12-05부터 남아 있던 기본 세션)도 started_at으로 판단해 비운다
    const legacy = store();
    legacy.save({ session: "main", service_id: "OLD", index: 3, blackout: false, seq: 9, epoch: "E", session_id: "R", started_by: "bot:check", started_at: "2026-12-05T00:00:00Z" });
    const l = await run(legacy, "get_presentation_state", { sessions: true });
    expect(l).toMatchObject({ session: "main", service_id: null, epoch: "E", name: "기본" });
    // 목록을 안 봐도 같다: 그 세션을 바로 읽거나 넘기면 거기서 끝난다 · 오래 쉰 기본 세션에 ▶ 발표 = 첫 장부터 새로
    const direct = store();
    await run(direct, "present_start", { service_id: "S1" });
    await run(direct, "present_goto", { page_index: 7 });
    await run(direct, "present_start", { service_id: "S2", session: "edu-0006" });
    for (const id of ["main", "edu-0006"]) { const s = direct.load(id); s.last_at = old; direct.save(s); }
    expect((await run(direct, "get_presentation_state", { session: "edu-0006" }).catch((e) => e)).code).toBe("NOT_FOUND");
    const again = await run(direct, "present_start", { service_id: "S1" });
    expect(again).toMatchObject({ service_id: "S1", index: 0 });
    // 시험용으로 짧게(클라우드 LYRA_PRESENT_IDLE_MS)
    const quick = store();
    quick.idleMs = 50;
    await run(quick, "present_start", { service_id: "S", session: "tmp-0004" });
    await Bun.sleep(80);
    expect((await run(quick, "get_presentation_state", { sessions: true })).sessions.map((x) => x.session)).toEqual(["main"]);
  });

  test("세션 id 모양 · 8개까지 · 같은 예배 다시 시작은 조용히 넘긴 사람만 바꾼다 · present_reload는 그 예배의 세션 모두", async () => {
    const st = store();
    expect((await run(st, "present_start", { service_id: "S", session: "../x" }).catch((e) => e)).code).toBe("INVALID_INPUT");
    expect((await run(st, "get_presentation_state", { session: "a b" }).catch((e) => e)).code).toBe("INVALID_INPUT");
    for (let i = 1; i < MAX_SESSIONS; i++) await run(st, "present_start", { service_id: "S", session: `sess-${i}` });
    expect((await run(st, "present_start", { service_id: "S", session: "sess-over" }).catch((e) => e)).code).toBe("INVALID_INPUT");
    // 같은 예배로 다시 시작 = 알림 없음, driver만(이어받기)
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present", (p) => seen.push([p.session, p.action]));
    const t = await run(st, "present_start", { service_id: "S", session: "sess-1" }, { actor: { ...actor, id: "park@example.org" }, origin: "tab9" });
    expect(t.driver).toMatchObject({ who: "park@example.org", tab: "tab9" });
    expect(seen).toEqual([]);
    const rl = await run(st, "present_reload", { service_id: "S" });
    off();
    expect(rl.sessions.sort()).toEqual(Array.from({ length: MAX_SESSIONS - 1 }, (_, i) => `sess-${i + 1}`).sort());
    expect(seen.every(([, a]) => a === "reload")).toBe(true);
  });

  test("검토자(방송실 PC 토큰)는 세션마다 예전처럼 발표 조작을 못 한다 · 보기는 된다", async () => {
    const st = store();
    await run(st, "present_start", { service_id: "S", session: "edu-0005" });
    const rv = { actor: { ...actor, role: "reviewer" } };
    for (const [name, args] of [["present_goto", { page_index: 1, session: "edu-0005" }], ["present_session_end", { session: "edu-0005" }],
      ["present_session_rename", { session: "edu-0005", name: "x" }], ["present_start", { service_id: "S", session: "new-0005" }]]) {
      expect((await run(st, name, args, rv).catch((e) => e)).code).toBe("FORBIDDEN");
    }
    expect((await run(st, "get_presentation_state", { session: "edu-0005", sessions: true }, rv)).sessions.length).toBe(2);
  });

  test("present.tools.js는 모듈을 읽을 때 난수를 만들지 않는다(교회 DO가 바로 불러온다 — Workers 전역 범위 금지)", () => {
    const src = readFileSync(new URL("../core/tools/present.tools.js", import.meta.url), "utf8");
    expect(src).not.toMatch(/^(export )?(const|let) \w+ = (ulid|crypto\.|Math\.random)/m);
    expect(src).not.toMatch(/^export const \w+ = createMemoryPresentStore\(\{ bootEpoch: /m);
  });

  test("새 세션 도구는 원격 MCP에 없다(발표 조작은 MCP로 하지 않는다) · get_presentation_state는 있다", () => {
    const tools = Object.fromEntries(reg.list().map((t) => [t.name, t]));
    for (const n of ["present_session_end", "present_session_rename"]) {
      expect(tools[n]).toMatchObject({ access: "change", live: true, remote: false });
    }
    expect(tools.get_presentation_state.access).toBe("read");
    expect(tools.get_presentation_state.input_schema.properties.session).toBeTruthy();
  });

  test("발표 화면·편집기가 세션을 주소·소켓에 싣는다(소스 가드)", () => {
    const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
    expect(pres).toMatch(/qs\.get\("s"\)/);                 // /presenter/?s=<세션>
    expect(pres).toMatch(/&s=\$\{encodeURIComponent\(SESSION\)\}/);   // 발표 화면 소켓은 그 세션 방
    expect(pres).toMatch(/session: SESSION/);                // 넘기기는 그 세션으로
    const ed = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
    expect(ed).toMatch(/type: "follow", session/);           // 편집기 = 따라갈 세션
    expect(ed).toMatch(/ui\.sheet\(/);                       // ▶ 발표 = 세션 고르기(앱 안 창)
    expect(ed).toMatch(/lyra\.presentSession/);              // 기기에 기억
    const body = ed.slice(ed.indexOf("async function presentIndex"), ed.indexOf("\n}\n", ed.indexOf("async function presentIndex")));
    expect(body).toMatch(/session: present\.session/);       // 📺 발표로 보내기 · 두 번 탭 = 따라가는 세션만
  });

  test("발표 창 링크를 누른 그 순간 따라갈 세션을 바꾼다 — 창 닫힘(뒤 탭 타이머)을 기다리지 않는다(소스 가드)", () => {
    // e2e 실측: 새 발표 창이 앞으로 오면 편집기 탭의 setTimeout(…, 0)이 몇 초씩 늦어져 그동안 예전 세션을 따라갔다.
    const ed = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
    const sheet = ed.slice(ed.indexOf("function buildSessionSheet"), ed.indexOf("\n}\n", ed.indexOf("function buildSessionSheet")));
    const links = sheet.match(/\.onclick = \(\) => \{[^\n]*act: "opened"[^\n]*/g) || [];
    expect(links.length).toBe(2);                            // 기존 세션 [▶ 발표 창 열기] · [▶ 새 세션으로 발표]
    for (const l of links) {
      expect(l).toContain("openedNow(");
      expect(l.indexOf("openedNow(")).toBeLessThan(l.indexOf("setTimeout("));
    }
    expect(ed).toMatch(/onOpen: \(\) => openedNow\(choice\.sid\)/);   // 다른 예배·이어받기 확인의 링크 단추도
    const picker = ed.slice(ed.indexOf("async function openSessionPicker"), ed.indexOf("\nfunction openedNow"));
    const opened = picker.slice(picker.indexOf('choice.act === "opened"'), picker.indexOf('choice.act === "confirm"'));
    expect(opened).not.toContain("followSession(");          // 창이 닫힌 뒤(늦게) 따라가지 않는다
    const dlg = readFileSync(new URL("../client/shared/dialog.js", import.meta.url), "utf8");
    expect(dlg).toMatch(/c\.onOpen\?\.\(\)[^\n]*setTimeout\(\(\) => finish\(c\.value\), 0\)/);   // 링크 단추: onOpen 먼저, 닫기는 다음 차례
  });
});

describe("넘기기 빠르게(2026-12-07)", () => {
  test("같은 탭·같은 nonce의 넘기기는 한 번만 적용한다(소켓 답이 늦어 HTTP로 다시 보낸 경우) · 다른 탭·nonce 없음은 늘 적용", async () => {
    const st = store();
    await run(st, "present_start", { service_id: "S" });
    const seen = [];
    const off = reg.makeCtx().events.subscribe("present", (p) => seen.push(p));
    const a = await run(st, "present_goto", { page_index: 3, nonce: 5 });
    const b = await run(st, "present_goto", { page_index: 3, nonce: 5 });
    expect(b.duplicate).toBe(true);
    expect(b.seq).toBe(a.seq);
    await run(st, "present_goto", { page_index: 4 });                        // 남(휴대폰)이 넘김
    const late = await run(st, "present_goto", { page_index: 3, nonce: 5 });  // 늦게 온 같은 명령 → 되돌리지 않는다
    expect(late.duplicate).toBe(true);
    expect(late.index).toBe(4);
    const other = await run(st, "present_goto", { page_index: 3, nonce: 5 }, { origin: "tab2" });
    expect(other.duplicate).toBeUndefined();
    const bl1 = await run(st, "present_blackout", { on: true, nonce: 6 });
    const bl2 = await run(st, "present_blackout", { on: true, nonce: 6 });
    expect([bl1.blackout, bl2.duplicate]).toEqual([true, true]);
    const n1 = await run(st, "present_goto", { page_index: 1 });
    const n2 = await run(st, "present_goto", { page_index: 1 });
    expect(n2.seq).toBe(n1.seq + 1);                                          // nonce가 없으면(CLI·예전 스크립트) 늘 적용
    off();
    expect(seen.filter((p) => p.nonce === 5 && p.origin === "tab1").length).toBe(1);
    // 저장 전용 필드는 결과·알림·상태 읽기에 나가지 않는다
    expect(seen.some((p) => "recent_cmds" in p)).toBe(false);
    expect("recent_cmds" in a).toBe(false);
    expect("recent_cmds" in (await run(st, "get_presentation_state", {}))).toBe(false);
    expect(seen.some((p) => "last_nonce" in p)).toBe(false);
    expect("last_nonce" in a).toBe(false);
    expect("last_nonce" in (await run(st, "get_presentation_state", {}))).toBe(false);
  });

  test("늦은 사본은 그 사이 남의 명령이 몇 개 와도 거절한다(탭마다 가장 큰 nonce) · 같은 탭의 예전 명령도 · 탭 표는 16개까지", async () => {
    const st = store();
    await run(st, "present_start", { service_id: "S" });
    // 리뷰 재현: 휴대폰의 HTTP 사본이 2장으로 → 발표 창이 키로 8번(10장까지) → 휴대폰 소켓 사본이 늦게 도착
    const phone = await run(st, "present_goto", { page_index: 2, nonce: 7 }, { origin: "phone-tab-00000001" });
    expect(phone.index).toBe(2);
    let last;
    for (let n = 1; n <= 12; n++) last = await run(st, "present_goto", { page_index: 2 + n, nonce: n }, { origin: "presenter-tab-0001" });
    expect(last.index).toBe(14);
    const late = await run(st, "present_goto", { page_index: 2, nonce: 7 }, { origin: "phone-tab-00000001" });
    expect(late.duplicate).toBe(true);
    expect(late.index).toBe(14);
    expect(late.seq).toBe(last.seq);
    // 같은 탭의 더 오래된 명령(nonce 6)이 새 것(7) 뒤에 와도 되돌리지 않는다 · 더 새 것(8)은 적용
    expect((await run(st, "present_goto", { page_index: 1, nonce: 6 }, { origin: "phone-tab-00000001" })).duplicate).toBe(true);
    expect((await run(st, "present_goto", { page_index: 5, nonce: 8 }, { origin: "phone-tab-00000001" })).index).toBe(5);
    // 블랙아웃도 같은 표(같은 탭의 nonce는 넘기기·블랙아웃이 함께 는다)
    expect((await run(st, "present_blackout", { on: true, nonce: 8 }, { origin: "phone-tab-00000001" })).duplicate).toBe(true);
    // 탭이 많아도 행이 커지지 않는다 — 오래 안 쓴 탭부터 뺀다
    for (let t = 0; t < 30; t++) await run(st, "present_goto", { page_index: 1, nonce: 1 }, { origin: `tab-many-${String(t).padStart(4, "0")}` });
    expect(Object.keys(st.load("main").last_nonce).length).toBeLessThanOrEqual(16);
    expect("recent_cmds" in st.load("main")).toBe(false);
    // 이상한 탭 이름도 객체 속성을 건드리지 않는다
    await run(st, "present_goto", { page_index: 2, nonce: 1 }, { origin: "__proto__" });
    expect((await run(st, "present_goto", { page_index: 3, nonce: 1 }, { origin: "__proto__" })).duplicate).toBe(true);
  });

  test("nonce 표는 행위자 + 탭으로 센다 — 남이 내 탭 id로 큰 nonce를 보내도 내 넘기기를 막지 못한다", async () => {
    const st = store();
    await run(st, "present_start", { service_id: "S" });
    const lee = { actor: { ...actor, id: "lee@example.org" } };
    // 다른 편집자가 접속자 표시에서 본 내 탭 id로, 헛동작(블랙아웃 그대로) + 아주 큰 nonce
    await run(st, "present_blackout", { on: false, nonce: 2 ** 31 }, lee);
    const mine = await run(st, "present_goto", { page_index: 4, nonce: 1 });   // 같은 tab1, 나(kim)
    expect(mine.duplicate).toBeUndefined();
    expect(mine.index).toBe(4);
    // 같은 사람·같은 탭이면 여전히 두 번 적용 금지
    expect((await run(st, "present_goto", { page_index: 2, nonce: 1 })).duplicate).toBe(true);
    // 남도 자기 것만 막힌다
    expect((await run(st, "present_goto", { page_index: 6, nonce: 5 }, lee)).duplicate).toBe(true);
    expect(Object.keys(st.load("main").last_nonce).sort()).toEqual(["t:kim@example.org|tab1", "t:lee@example.org|tab1"]);
  });

  test("present_start도 nonce를 보고 남긴다 — 새 시작 뒤 같은 탭의 늦은 넘기기가 예전 예배로 되돌리지 못한다", async () => {
    const st = store();
    await run(st, "present_start", { service_id: "OLD", nonce: 1 });
    // nonce 2 = OLD의 넘기기(소켓 답이 늦음) → nonce 3 = 다른 예배로 새 시작 → nonce 2의 HTTP 사본이 늦게 도착
    const started = await run(st, "present_start", { service_id: "NEW", nonce: 3 });
    expect(started.service_id).toBe("NEW");
    const late = await run(st, "present_goto", { page_index: 5, service_id: "OLD", nonce: 2 });
    expect(late.duplicate).toBe(true);
    expect(late.service_id).toBe("NEW");
    expect(late.index).toBe(0);
    expect(late.seq).toBe(started.seq);
    // 늦게 온 예전 시작도 마찬가지 · 같은 시작의 사본도
    expect((await run(st, "present_start", { service_id: "OLD", nonce: 1 })).duplicate).toBe(true);
    expect((await run(st, "present_start", { service_id: "NEW", page_index: 3, nonce: 3 })).duplicate).toBe(true);
    expect(st.load("main").service_id).toBe("NEW");
    // 더 새 명령은 그대로 · nonce 없는 시작(예전 호출)도 그대로
    expect((await run(st, "present_goto", { page_index: 2, nonce: 4 })).index).toBe(2);
    expect((await run(st, "present_start", { service_id: "OLD" })).service_id).toBe("OLD");
    // 새 세션을 만드는 시작도 nonce를 남긴다
    await run(st, "present_start", { service_id: "S2", session: "edu-0003", nonce: 9 });
    expect((await run(st, "present_goto", { page_index: 1, session: "edu-0003", nonce: 8 })).duplicate).toBe(true);
  });

  test("리뷰 손보기: 거절되면 취소 알림 · 깨어나면 다시 붙기 · whoami 실패면 직통 없음 · 영상 미리 받기는 지금 영상 뒤 · 소켓 Origin·만료 · HTTP 탭 id(소스 가드)", () => {
    const ed = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
    const body = ed.slice(ed.indexOf("async function presentIndex"), ed.indexOf("\n}\n", ed.indexOf("async function presentIndex")));
    expect(body).toMatch(/posted && serverRefused\(e\)\) \{ try \{ presentBc\.postMessage\(\{ type: "goto-cancel", origin: CLIENT_ID, nonce \}\)/);
    const refused = ed.slice(ed.indexOf("function serverRefused"), ed.indexOf("\n}\n", ed.indexOf("function serverRefused")));
    expect(refused).toMatch(/e\.status >= 400 && e\.status < 500/);        // 연결 실패(status 없음)는 취소하지 않는다
    expect(refused).toMatch(/"WS_FALLBACK"/);
    expect(ed).toMatch(/document\.addEventListener\("visibilitychange"/);
    expect(ed).toMatch(/away >= RESUME_RECONNECT_MS\) reconnectPresentWs\(\)/);
    const rec = ed.slice(ed.indexOf("function reconnectPresentWs"), ed.indexOf("\n}\n", ed.indexOf("function reconnectPresentWs")));
    expect(rec).toMatch(/wsToolNames = new Set\(\)/);
    expect(ed).toMatch(/whoKnown = !!w && !w\.failed/);
    expect(ed).toMatch(/e\.code === "AUTH_EXPIRED"\) \{ wsToolNames = new Set\(\);/);
    const api = readFileSync(new URL("../client/shared/api.js", import.meta.url), "utf8");
    expect(api).toMatch(/catch\(\(\) => \(\{ local: true, failed: true \}\)\)/);
    const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
    expect(pres).toMatch(/t === "goto-cancel"\) onEditorCancel/);
    const cancel = pres.slice(pres.indexOf("function onEditorCancel"), pres.indexOf("\n}\n", pres.indexOf("function onEditorCancel")));
    expect(cancel).toMatch(/settle\(\);\s*resyncFromServer\(\)/);
    const prep = pres.slice(pres.indexOf("function prepareAround"), pres.indexOf("\n}\n", pres.indexOf("function prepareAround")));
    expect(prep).toMatch(/afterCurrentVideoSettles\(gen, \(\) => prebufferVideos/);
    expect(prep).toMatch(/^function prepareAround\(idx\) \{[\s\S]{0,400}?const gen = \+\+prebufferGen;/);   // 부를 때마다 세대를 올린다(받을 영상이 없어도)
    expect(prep).toMatch(/navigator\.connection\?\.saveData/);
    expect(prep).not.toMatch(/createElement\("video"\)/);                 // 영상은 바로 만들지 않는다
    const settles = pres.slice(pres.indexOf("function afterCurrentVideoSettles"), pres.indexOf("\n}\n", pres.indexOf("function afterCurrentVideoSettles")));
    expect(settles).toMatch(/readyState >= 4/);
    expect(settles).toMatch(/"canplaythrough"/);
    const worker = readFileSync(new URL("../cloud/src/worker.js", import.meta.url), "utf8");
    expect(worker).toMatch(/p === "\/ws" && !wsOriginOk\(request, url\)/);
    expect(worker).toMatch(/p\.startsWith\("\/api\/"\) && !apiSameSite\(request, url\)/);   // /api 쓰기도 같은 사이트만(헤더가 없으면 = 브라우저 아님 → 통과)
    const sameSite = worker.slice(worker.indexOf("function apiSameSite"), worker.indexOf("\n}\n", worker.indexOf("function apiSameSite")));
    expect(sameSite).toMatch(/!sfs \|\| sfs === "same-origin" \|\| sfs === "none"/);
    expect(worker).toMatch(/"x-lyra-auth-exp"\]/);                          // 밖에서 온 같은 이름 헤더는 지운다(INTERNAL)
    const church = readFileSync(new URL("../cloud/src/church.js", import.meta.url), "utf8");
    expect(church).toMatch(/const origin = TAB_RE\.test\(client\) \? client : null/);
    expect(church).toMatch(/att\.exp && Date\.now\(\) \/ 1000 > att\.exp\) return reply\(\{ ok: false, code: "AUTH_EXPIRED"/);
  });

  test("편집기: 같은 브라우저 직통은 역할을 안 뒤 · 넘길 수 있는 사람만 · 예배를 바꾸지 않을 때만 · 소켓 → HTTP 대체(소스 가드)", () => {
    const ed = readFileSync(new URL("../client/editor/editor.js", import.meta.url), "utf8");
    const body = ed.slice(ed.indexOf("async function presentIndex"), ed.indexOf("\n}\n", ed.indexOf("async function presentIndex")));
    expect(body).toMatch(/presentBc && !switching && canDriveKnown\(\)/);
    expect(body).toMatch(/sendPresent\("present_goto"/);
    expect(body).toMatch(/callTool\("present_start"/);           // 예배를 바꾸는 시작은 HTTP 그대로
    expect(ed).toMatch(/const canDriveKnown = \(\) => whoKnown && \(state\.cloud \? \["automation", "editor", "admin"\]\.includes\(state\.role\)/);
    const send = ed.slice(ed.indexOf("async function sendPresent"), ed.indexOf("\n}\n", ed.indexOf("async function sendPresent")));
    expect(send).toMatch(/e\.code !== "WS_FALLBACK"\) throw e/);   // 거절(FORBIDDEN 등)은 HTTP로 다시 보내지 않는다
    expect(send).toMatch(/return (await )?callTool\(name, args\)/);         // 같은 인자(같은 nonce)로
    expect(ed).toMatch(/wsToolNames\.has\(name\)/);               // 서버가 hello로 알려 준 연결에서만
  });

  test("발표 창: 직통은 같은 세션·같은 예배·범위 안·nonce가 있을 때만 · 에코는 다시 그리지 않는다(소스 가드)", () => {
    const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
    const on = pres.slice(pres.indexOf("function onEditorGoto"), pres.indexOf("\n}\n", pres.indexOf("function onEditorGoto")));
    expect(on).toMatch(/!== SESSION/);
    expect(on).toMatch(/m\.service_id !== state\.service\.id/);
    expect(on).toMatch(/m\.index >= flatSlides\(\)\.length/);
    expect(on).toMatch(/Number\.isInteger\(m\.nonce\)/);
    const onPresent = pres.slice(pres.indexOf("function onPresent"), pres.indexOf("\n}\n", pres.indexOf("function onPresent")));
    expect(onPresent.indexOf("bcEcho(msg)")).toBeLessThan(onPresent.indexOf("msg.seq <= sync.seq"));
    expect(pres).toMatch(/new BroadcastChannel\("lyra-present"\)/);
    // 미리 준비는 이웃 둘만(다음·이전 보이는 장)
    expect(pres).toMatch(/for \(const d of \[1, -1\]\)/);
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

describe("페이드 = 진짜 크로스페이드(크로마키에 검정이 새지 않게, 2026-12-08)", () => {
  const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../client/presenter/presenter.css", import.meta.url), "utf8");
  const fn = pres.slice(pres.indexOf("async function transitionTo"), pres.indexOf("\n}\n", pres.indexOf("async function transitionTo")));
  test("새 스테이지를 통째로 0→1 — 안쪽 배경·글씨만 올리지 않는다(스테이지의 검은 바탕이 먼저 다 가렸다)", () => {
    const fade = fn.slice(fn.indexOf('if (transition === "fade")'), fn.indexOf("} else {"));
    expect(fade).toMatch(/incoming\.style\.opacity = "0"/);
    expect(fade.indexOf('incoming.style.opacity = "0"')).toBeLessThan(fade.indexOf("deck.appendChild(incoming)"));
    expect(fade).toMatch(/incoming\.style\.opacity = "1"/);
    expect(fade).not.toMatch(/layer-bg|inBg|inEls/);   // 예전 방식(스테이지 불투명 + 안쪽만 페이드) 금지
  });
  test("아래 장은 전환이 실제로 끝난 뒤에 치운다 · 영상 첫 장면이 늦으면 스테이지 바탕을 비운다", () => {
    expect(fn).toMatch(/anim\.finished/);
    expect(fn.indexOf("anim.finished")).toBeLessThan(fn.indexOf("clearBelow(incoming"));
    expect(fn).toMatch(/bg-pending/);
    expect(css).toMatch(/\.slide-layers\.bg-pending \{ background: transparent; \}/);
    const rn = pres.slice(pres.indexOf("async function renderNow"), pres.indexOf("\n}\n", pres.indexOf("async function renderNow")));
    expect(rn.indexOf("deck.appendChild(stage)")).toBeLessThan(rn.indexOf("clearBelow(stage"));   // 얹은 뒤에 아래를 치운다
  });
  test("재확인 손보기 — 들어 올리기는 영상만(GIF는 bg-pending) · 미리 받기는 지금 장 영상 · 소리 켜기 pointerup·click", () => {
    expect(fn).toMatch(/lifted = !!key && bgVideos\(incoming\)\.length > 0 && liftLiveBg\(incoming, key\)/);
    const rn = pres.slice(pres.indexOf("async function renderNow"), pres.indexOf("\n}\n", pres.indexOf("async function renderNow")));
    expect(rn).toMatch(/key && bgVideos\(stage\)\.length && liftLiveBg\(stage, key\)/);
    const ac = pres.slice(pres.indexOf("function afterCurrentVideoSettles"), pres.indexOf("\n}\n", pres.indexOf("function afterCurrentVideoSettles")));
    expect(ac).toMatch(/state\.bgLayer/);
    expect(ac).not.toMatch(/\.find\(\(v\) => !v\.dataset\.prebuffer\)/);   // DOM 첫 영상(치우기 전 이전 장일 수 있다) 금지
    expect(pres).toMatch(/\["keydown", "pointerdown", "pointerup", "click"\]/);
  });
});

describe("크로마키 출력 — 시작 바탕 · 레터박스 · 겹침(2026-12-08)", () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const pres = read("../client/presenter/presenter.js");
  const css = read("../client/presenter/presenter.css");
  const html = read("../client/presenter/index.html");
  const head = html.slice(0, html.indexOf("</head>"));
  const early = head.slice(head.indexOf("<script>"), head.indexOf("</script>"));
  test("처음 그리기 전에 지난 바탕색을 깐다 — <head> 안에 직접 쓴 스크립트(외부 파일이면 WebKit이 그 전에 검정으로 한 번 그렸다) · 세션별 기록 · 다른 예배 ?start=면 안 쓴다", () => {
    expect(early.length).toBeGreaterThan(100);
    expect(head.indexOf("<script>")).toBeLessThan(head.indexOf('rel="stylesheet"'));
    expect(head).not.toMatch(/backdrop\.js/);
    expect(early).toMatch(/lyra\.presenter\.backdrop\./);
    expect(early).toMatch(/start === v\.svc/);
    expect(pres).toMatch(/lyra\.presenter\.backdrop\.\$\{SESSION\}/);
  });
  test("화면 바탕(여백)은 지금 장의 색 — 검정 고정 아님 · 넘길 때 장과 같은 시간으로", () => {
    expect(css).toMatch(/html, body \{[^}]*background: var\(--backdrop, #000\)/);
    expect(css).toMatch(/\.screen \{[^}]*background-color: var\(--backdrop, #000\)/);
    const fn = pres.slice(pres.indexOf("async function transitionTo"), pres.indexOf("\n}\n", pres.indexOf("async function transitionTo")));
    expect(fn.match(/setBackdrop\(slide, DUR\)/g)?.length).toBe(2);   // fade · slide
    const rn = pres.slice(pres.indexOf("async function renderNow"), pres.indexOf("\n}\n", pres.indexOf("async function renderNow")));
    expect(rn).toMatch(/setBackdrop\(slide\)/);
  });
  test("출력 화면(전체 화면 · F11 · 창 = 모니터)에는 안내 줄·안내문·소리 켜기 단추를 그리지 않는다 · 소리는 아무 키로", () => {
    expect(css).toMatch(/\.out-full \.hint, \.out-full \.notice, \.out-full \.sound-unlock \{ display: none !important; \}/);
    expect(pres).toMatch(/fullscreenchange/);
    expect(pres).toMatch(/screen\.width/);
    expect(early).toMatch(/out-full/);
    expect(pres).toMatch(/soundBtn && !soundBtn\.hidden\) \{ soundBtn\.hidden = true; syncTracks\(\)/);
    expect(pres).toMatch(/requestFullscreen\?\.\(\)\?\.catch/);   // 거절이 처리 안 된 오류로 남지 않게
  });
});

describe("늦거나 안 오는 배경 · 정리 · 그리기 순번(리뷰 2026-12-08)", () => {
  const pres = readFileSync(new URL("../client/presenter/presenter.js", import.meta.url), "utf8");
  const body = (name) => pres.slice(pres.indexOf(name), pres.indexOf("\n}\n", pres.indexOf(name)));
  test("renderNow와 transitionTo가 같은 그리기 순번(drawSeq)을 쓴다 — 늦게 끝난 renderNow가 더 새 전환 위에 옛 장을 얹지 않게", () => {
    expect(pres).not.toMatch(/\brenderSeq\b|\bnavSeq\b/);
    expect(body("async function renderNow")).toMatch(/const my = \+\+drawSeq/);
    expect(body("async function transitionTo")).toMatch(/const my = \+\+drawSeq/);
  });
  test("배경이 안 오면 시간 제한으로 검정을 드러내지 않는다 — 이전 배경을 남긴다 · 영상 층은 바로 꺼내 이어 쓴다", () => {
    expect(pres).not.toMatch(/VIDEO_SETTLE_MS|whenBgSettled/);
    expect(pres).toMatch(/function liftLiveBg/);
    expect(body("async function transitionTo")).toMatch(/hideTextBelow\(incoming, DUR\)/);   // 이전 글씨는 같이 사라진다
    expect(body("function hideTextBelow")).toMatch(/visibility = "hidden"/);   // 오래 남는 아래 장의 글씨는 화면 읽기에도 잡히지 않게
    expect(body("async function transitionTo")).toMatch(/if \(pending\) transition = "fade"/); // 빈 배경을 밀어 넣지 않는다
  });
  test("버리는 스테이지·배경 층의 영상을 놓는다(떼어 낸 채 재생하지 않게)", () => {
    expect(body("function releaseMedia")).toMatch(/pause\(\)[\s\S]*removeAttribute\("src"\)[\s\S]*load\(\)/);
    expect(body("function clearBelow")).toMatch(/discard\(n\)/);
    expect(body("function dropLiveBg")).toMatch(/discard\(state\.bgLayer\)/);
    expect(body("async function transitionTo")).toMatch(/releaseMedia\(incoming\)/);
  });
});
