// 교회 DO의 DB 어댑터(sql.exec 위)와 멤버·역할 — bun:sqlite로 DO storage를 흉내 낸다(_fake-do.js).
// 실제 workerd 위의 동작은 test/e2e-local.js(wrangler dev)가 확인한다.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb, createR2Storage, createPresentStore, DO_SQL } from "../src/do-runtime.js";
import { MEMBERS_SQL, resolveActor, upsertMembers, NotMember } from "../src/members.js";
import { migrate } from "../../core/db/migrate.js";

const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
const fresh = () => { const st = fakeDoStorage(); const db = createDoDb(st); migrate(db, SCHEMA); db.exec(MEMBERS_SQL); return { st, db }; };

describe("DO DB 어댑터", () => {
  test("get은 없으면 null · run은 changes/lastInsertRowid · 위치 바인딩만", () => {
    const { db } = fresh();
    expect(db.get("SELECT * FROM services WHERE id = ?", "x")).toBeNull();
    const r = db.run("INSERT INTO settings (key, value) VALUES (?, ?)", "k", "v");
    expect(r.changes).toBe(1);
    expect(db.run("UPDATE settings SET value = ? WHERE key = ?", "w", "none").changes).toBe(0);
    expect(() => db.get("SELECT ?", { $a: 1 })).toThrow(/위치/);
    expect(db.query("SELECT value FROM settings").all()).toEqual([{ value: "v" }]);
  });

  test("transaction: 던지면 전부 롤백 · 안쪽은 바깥에 합쳐진다(BEGIN 없이 transactionSync만)", () => {
    const { db } = fresh();
    const inner = db.transaction(() => db.run("INSERT INTO settings VALUES ('a','1')"));
    expect(() => db.transaction(() => { inner(); db.run("INSERT INTO settings VALUES ('b','2')"); throw new Error("boom"); })()).toThrow("boom");
    expect(db.all("SELECT * FROM settings")).toEqual([]);
    db.transaction(() => { inner(); })();
    expect(db.all("SELECT key FROM settings")).toEqual([{ key: "a" }]);
  });

  test("마이그레이션은 여러 번 돌려도 같다(rev 컬럼까지)", () => {
    const { db } = fresh();
    migrate(db, SCHEMA); migrate(db, SCHEMA);
    expect(db.all("PRAGMA table_info(slides)").map((c) => c.name)).toEqual(expect.arrayContaining(["rev", "updated_by"]));
  });
});

describe("멤버·역할", () => {
  test("이메일은 소문자로 · 표에 없으면 NOT_MEMBER · 서비스 주체는 이름이 actor id", () => {
    const { db } = fresh();
    upsertMembers(db, { members: [{ email: "Kim@Example.org", role: "editor" }], service_principals: [{ client_id: "c1", name: "bot:weekly-bulletin", role: "automation", expires_on: "2099-01-01" }] });
    expect(resolveActor(db, { kind: "user", id: "KIM@example.org" }, { via: "mcp" })).toEqual({ kind: "user", id: "kim@example.org", role: "editor", via: "mcp", client: null });
    expect(resolveActor(db, { kind: "bot", id: "c1" }).id).toBe("bot:weekly-bulletin");
    expect(() => resolveActor(db, { kind: "user", id: "lee@example.org" })).toThrow(NotMember);
    expect(() => resolveActor(db, { kind: "bot", id: "nope" })).toThrow(NotMember);
    expect(() => resolveActor(db, null)).toThrow(NotMember);
  });

  test("만료된 서비스 주체는 거절 · 잘못된 역할은 등록 거부", () => {
    const { db } = fresh();
    upsertMembers(db, { service_principals: [{ client_id: "old", name: "bot:x", role: "automation", expires_on: "2020-01-01" }] });
    expect(() => resolveActor(db, { kind: "bot", id: "old" }, { today: "2026-12-03" })).toThrow(/만료/);
    expect(() => upsertMembers(db, { members: [{ email: "a@b.c", role: "owner" }] })).toThrow();
    expect(db.get("SELECT COUNT(*) AS c FROM members").c).toBe(0);   // 한 트랜잭션 — 전부 롤백
  });

  test("다시 넣으면 역할만 바뀐다(덮어쓰기)", () => {
    const { db } = fresh();
    upsertMembers(db, { members: [{ email: "a@b.c", role: "reviewer" }] });
    upsertMembers(db, { members: [{ email: "a@b.c", role: "admin" }] });
    expect(resolveActor(db, { kind: "user", id: "a@b.c" }).role).toBe("admin");
  });
});

describe("R2 저장소 어댑터", () => {
  // R2 바인딩 흉내 — 키만 확인한다.
  const objs = new Map();
  const bucket = {
    put: async (k, d) => { const b = new Uint8Array(await new Response(d).arrayBuffer()); objs.set(k, b); return { size: b.length }; },
    get: async (k, o) => { const b = objs.get(k); if (!b) return null; const r = o?.range; const s = r ? b.slice(r.offset, r.offset + (r.length ?? b.length)) : b;
      return { size: b.length, body: new Response(s).body, range: r ? { offset: r.offset, length: s.length } : undefined, arrayBuffer: async () => s.buffer, text: async () => new TextDecoder().decode(s), httpMetadata: {} }; },
    head: async (k) => (objs.has(k) ? { size: objs.get(k).length, httpMetadata: {} } : null),
    delete: async (ks) => ks.forEach((k) => objs.delete(k)),
    list: async ({ prefix }) => ({ objects: [...objs.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, size: objs.get(key).length })), truncated: false }),
  };
  test("uploads/<이름> ↔ R2 media/<이름>, 범위 읽기, 이탈 키 거부", async () => {
    const st = createR2Storage(bucket);
    await st.put("uploads/abc.png", new Uint8Array([1, 2, 3, 4, 5]));
    expect([...objs.keys()]).toEqual(["media/abc.png"]);
    expect((await st.head("uploads/abc.png")).size).toBe(5);
    const part = await st.get("uploads/abc.png", { range: { offset: 1, length: 2 } });
    expect(part.range).toEqual({ offset: 1, length: 2 });
    expect([...(await part.bytes())]).toEqual([2, 3]);
    expect((await st.list({ prefix: "uploads/" })).objects.map((o) => o.key)).toEqual(["uploads/abc.png"]);
    await expect(st.put("../x", "a")).rejects.toThrow();
    expect(st.localPath).toBeUndefined();   // 네이티브 도우미 없음
  });
});

describe("발표 상태 저장소(DO SQLite)", () => {
  test("저장하면 다른 객체(= Hibernation 뒤 새로 만든 DO)가 같은 값을 읽는다 · 한 행만 쓴다", () => {
    const st = fakeDoStorage();
    const db = createDoDb(st);
    db.exec(DO_SQL);
    const a = createPresentStore(db);
    expect(a.load()).toBeNull();
    a.save({ service_id: "S", index: 3, seq: 5, epoch: "E1" });
    a.save({ service_id: "S", index: 4, seq: 6, epoch: "E1" });
    const b = createPresentStore(createDoDb(st));
    expect(b.load()).toEqual({ service_id: "S", index: 4, seq: 6, epoch: "E1", session: "main" });
    expect(db.get("SELECT COUNT(*) AS c FROM present_state").c).toBe(1);
    // 기본 세션은 예전 행 'current' 그대로 — 배포·되돌리기에 옮길 것이 없다.
    expect(db.get("SELECT k FROM present_state").k).toBe("current");
  });

  test("세션마다 한 행 · 넘길 때마다 그 세션 행 하나만 쓴다 · 끝내면 그 행만 지운다(기본 세션은 남는다)", () => {
    const st = fakeDoStorage();
    const db = createDoDb(st);
    db.exec(DO_SQL);
    const counts = { main: 1, edu: 0 };
    const s = createPresentStore(db, { presenters: (id) => counts[id] ?? 0 });
    s.save({ session: "main", service_id: "A", index: 0, seq: 1 });
    s.save({ session: "edu1", service_id: "B", index: 2, seq: 1 });
    db.stats.rowsWritten = 0;
    s.save({ session: "edu1", service_id: "B", index: 3, seq: 2 });
    expect(db.stats.rowsWritten).toBe(1);   // 무료 플랜 하루 행 쓰기: 넘기기 한 번 = 1
    expect(s.load("edu1")).toMatchObject({ session: "edu1", index: 3 });
    expect(s.load("main")).toMatchObject({ session: "main", service_id: "A" });
    expect(s.load("none")).toBeNull();
    expect(s.list().map((x) => x.session).sort()).toEqual(["edu1", "main"]);
    expect(db.all("SELECT k FROM present_state ORDER BY k").map((r) => r.k)).toEqual(["current", "s:edu1"]);
    expect(s.presenters("main")).toBe(1);
    s.remove("edu1");
    s.remove("main");   // 기본 세션은 지우지 않는다
    expect(s.list().map((x) => x.session)).toEqual(["main"]);
  });
});
