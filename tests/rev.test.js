// 버전 번호(rev) — 비파괴 마이그레이션, base_rev 충돌, 위치 이동은 버전 변경이 아님, HTTP 409.
import { test, expect, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { setup, rejects } from "./_setup.js";

const { dir, as } = await setup();
const A = as("tab:A"), B = as("tab:B"), CLI = as("cli");

async function fresh(n = 3) {
  const { service_id } = await A("create_service", { title: "zz rev", date: "2030-02-01", worship_part: "1부" });
  const ids = [];
  for (let i = 0; i < n; i++) ids.push((await A("add_slide", { service_id, elements: [{ type: "text", text: `s${i}` }] })).slide_id);
  return { service_id, ids };
}
const slideOf = async (sid, id) => (await A("get_service", { service_id: sid })).slides.find((s) => s.id === id);

describe("마이그레이션 (비파괴·멱등)", () => {
  test("rev 컬럼 없는 옛 DB → 컬럼 추가, 데이터 보존, rev=1, 두 번 열어도 같다", async () => {
    const path = join(dir, "old.db");
    const raw = new Database(path, { create: true });
    // v4.6 시절 표 모양(rev·updated_by 없음)
    raw.exec(`CREATE TABLE services (id TEXT PRIMARY KEY, title TEXT NOT NULL, date TEXT NOT NULL, worship_part TEXT NOT NULL,
      theme_id TEXT NOT NULL DEFAULT 'dark-blue', theme_overrides TEXT, transition TEXT DEFAULT 'none', tracks TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE slides (id TEXT PRIMARY KEY, service_id TEXT NOT NULL REFERENCES services(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, background TEXT, elements TEXT NOT NULL DEFAULT '[]', transition TEXT DEFAULT 'fade',
      hidden INTEGER NOT NULL DEFAULT 0);
      INSERT INTO services VALUES ('S1','옛 예배','2026-01-01','1부','black',NULL,'fade',NULL,'t','t');
      INSERT INTO slides VALUES ('X1','S1',0,NULL,'[{"type":"text","text":"보존"}]','fade',1);`);
    raw.close();
    const { openBunDb } = await import("../core/db/index.js");
    for (let i = 0; i < 2; i++) {
      const db = openBunDb(path);
      const s = db.get("SELECT * FROM slides WHERE id = 'X1'");
      expect(s).toMatchObject({ rev: 1, hidden: 1, elements: '[{"type":"text","text":"보존"}]', updated_by: null });
      expect(db.get("SELECT rev, title FROM services WHERE id = 'S1'")).toEqual({ rev: 1, title: "옛 예배" });
      db.close();
    }
  });
});

describe("슬라이드 rev", () => {
  test("쓰기마다 +1, updated_by = 쓴 쪽, 결과에 새 rev", async () => {
    const { service_id, ids } = await fresh();
    expect((await slideOf(service_id, ids[0])).rev).toBe(1);
    const r = await A("set_slide_elements", { slide_id: ids[0], elements: [{ type: "text", text: "a" }], base_rev: 1 });
    expect(r.rev).toBe(2);
    const r2 = await B("set_slide_hidden", { slide_id: ids[0], hidden: true, base_rev: 2 });
    expect(r2.rev).toBe(3);
    expect(await slideOf(service_id, ids[0])).toMatchObject({ rev: 3, updated_by: "tab:B", hidden: 1 });
  });

  test("낡은 base_rev → CONFLICT, 내용은 그대로", async () => {
    const { service_id, ids } = await fresh();
    await B("set_slide_elements", { slide_id: ids[1], elements: [{ type: "text", text: "B가 먼저" }], base_rev: 1 });
    const e = await rejects(A("set_slide_elements", { slide_id: ids[1], elements: [{ type: "text", text: "A" }], base_rev: 1 }));
    expect(e.code).toBe("CONFLICT");
    expect(e.conflict).toMatchObject({ entity: "slide", id: ids[1], base_rev: 1, rev: 2, updated_by: "tab:B" });
    expect((await slideOf(service_id, ids[1])).elements[0].text).toBe("B가 먼저");
    for (const [tool, args] of [
      ["update_slide", { fields: { transition: "none" } }],
      ["set_slide_hidden", { hidden: true }],
      ["remove_slide", {}],
      ["set_slide_background", { background: { type: "color", value: "#000" } }],
    ]) {
      const err = await rejects(A(tool, { slide_id: ids[1], base_rev: 1, ...args }));
      expect({ tool, code: err.code }).toEqual({ tool, code: "CONFLICT" });
    }
    expect((await slideOf(service_id, ids[1])).rev).toBe(2);   // 아무것도 안 바뀜
  });

  test("base_rev 없이 쓰면 예전처럼 검사 없이 쓴다(CLI·스크립트 호환)", async () => {
    const { service_id, ids } = await fresh();
    await B("set_slide_elements", { slide_id: ids[0], elements: [] });
    const r = await CLI("set_slide_elements", { slide_id: ids[0], elements: [{ type: "text", text: "cli" }] });
    expect(r.rev).toBe(3);
    expect((await slideOf(service_id, ids[0])).updated_by).toBe("cli");
    // 없는 슬라이드: base_rev 없으면 예전처럼 조용히 ok, 있으면 CONFLICT(그 사이 지워짐)
    expect(await CLI("set_slide_elements", { slide_id: "NOPE", elements: [] })).toEqual({ ok: true, rev: null });
    const e = await rejects(CLI("set_slide_elements", { slide_id: "NOPE", elements: [], base_rev: 1 }));
    expect(e.conflict).toMatchObject({ missing: true });
  });

  test("여러 장 배경: base_revs가 하나라도 낡으면 아무것도 안 바꾼다", async () => {
    const { service_id, ids } = await fresh();
    await B("set_slide_hidden", { slide_id: ids[2], hidden: true });          // ids[2] → rev 2
    const e = await rejects(A("set_slide_background", { slide_ids: ids, background: { type: "color", value: "#111" }, base_revs: { [ids[0]]: 1, [ids[1]]: 1, [ids[2]]: 1 } }));
    expect(e.code).toBe("CONFLICT");
    const svc = await A("get_service", { service_id });
    expect(svc.slides.every((s) => s.background == null)).toBe(true);
    const ok = await A("set_slide_background", { slide_ids: ids, background: { type: "color", value: "#111" }, base_revs: { [ids[0]]: 1, [ids[1]]: 1, [ids[2]]: 2 } });
    expect(ok.revs).toEqual({ [ids[0]]: 2, [ids[1]]: 2, [ids[2]]: 3 });
  });

  test("위치만 밀리는 것(앞에 장 추가·삭제·순서 바꾸기)은 rev를 올리지 않는다", async () => {
    const { service_id, ids } = await fresh();
    await A("add_slide", { service_id, position: 0 });
    await A("remove_slide", { slide_id: ids[0] });
    await A("reorder_slides", { service_id, ordered_slide_ids: (await A("get_service", { service_id })).slides.map((s) => s.id).reverse() });
    const svc = await A("get_service", { service_id });
    expect(svc.slides.filter((s) => ids.includes(s.id)).map((s) => s.rev)).toEqual([1, 1]);
  });

  test("일괄 도구(update_elements 등)도 rev를 올리고 revs를 돌려준다", async () => {
    const { service_id, ids } = await fresh();
    await A("add_element_to_slides", { service_id, element: { type: "shape", shape: "rect", fill: "#000" } });
    const r = await B("update_elements", { service_id, key: "type:shape:1", patch: { fill: "#fff" } });
    expect(Object.values(r.revs)).toEqual([3, 3, 3]);
    const svc = await A("get_service", { service_id });
    expect(svc.slides.every((s) => s.updated_by === "tab:B")).toBe(true);
    const c = await A("copy_slide_style", { source_slide_id: ids[0], target_slide_ids: [ids[1]] });
    expect(c.revs[ids[1]]).toBe(4);
  });

  test("reorder_slides strict: 그 사이 장이 더해졌으면 CONFLICT, strict 없이는 예전 동작", async () => {
    const { service_id, ids } = await fresh();
    await B("add_slide", { service_id });
    const e = await rejects(A("reorder_slides", { service_id, ordered_slide_ids: [...ids].reverse(), strict: true }));
    expect(e.code).toBe("CONFLICT");
    expect(e.conflict.added.length).toBe(1);
    expect((await A("reorder_slides", { service_id, ordered_slide_ids: [...ids].reverse() })).ok).toBe(true);
  });
});

describe("예배 rev", () => {
  test("예배 정보 쓰기는 services.rev를 올리고, 낡은 base_rev는 CONFLICT", async () => {
    const { service_id, ids } = await fresh(1);
    const r1 = await A("set_service_theme", { service_id, theme_id: "black", base_rev: 1 });
    expect(r1.rev).toBe(2);
    expect((await B("set_service_transition", { service_id, transition: "fade", base_rev: 2 })).rev).toBe(3);
    const e = await rejects(A("update_service", { service_id, fields: { title: "x" }, base_rev: 2 }));
    expect(e.conflict).toMatchObject({ entity: "service", rev: 3, updated_by: "tab:B" });
    // 트랙도 예배 정보 → rev +1. 슬라이드 내용 쓰기는 예배 rev를 올리지 않는다.
    await A("add_track", { service_id, url: "/uploads/a.mp3" });
    await A("set_slide_elements", { slide_id: ids[0], elements: [] });
    expect((await A("get_service", { service_id })).rev).toBe(4);
  });
});

describe("HTTP 어댑터", () => {
  test("CONFLICT → 409 + code·conflict, 쓴 탭 id가 updated_by", async () => {
    const { handleApi } = await import("../adapters/http.js");
    const { service_id, ids } = await fresh(1);
    const post = (name, body, client) => handleApi(new Request(`http://x/api/tools/${name}`, {
      method: "POST", headers: { "content-type": "application/json", "x-lyra-client": client }, body: JSON.stringify(body),
    }), new URL(`http://x/api/tools/${name}`));
    const ok = await post("set_slide_elements", { slide_id: ids[0], elements: [], base_rev: 1 }, "T1");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, rev: 2 });
    const bad = await post("set_slide_elements", { slide_id: ids[0], elements: [], base_rev: 1 }, "T2");
    expect(bad.status).toBe(409);
    expect(await bad.json()).toMatchObject({ code: "CONFLICT", conflict: { rev: 2, updated_by: "tab:T1" } });
  });
});
