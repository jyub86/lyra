// 멤버 관리(cloud/src/members.js · members.tools.js · access-sync.js) — 합성 데이터만.
// 실제 Worker·DO 위의 동작(편집기 화면·역할별 HTTP·가짜 Access API를 부르는 DO)은 test/e2e-members.js(wrangler dev)와 스테이징이 본다.
import { test, expect, describe } from "bun:test";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb } from "../src/do-runtime.js";
import {
  MEMBERS_SQL, migrateMembers, resolveActor, upsertMembers, addMember, setMemberRole, removeMember, removePrincipal, listMembers, listPrincipals,
  readMemberLog, normEmail, SEAT_LIMIT, PROTECTED_PRINCIPALS,
} from "../src/members.js";
import { accessSyncConfig, createAccessSync, manualPlan, parseKeep } from "../src/access-sync.js";
import { createFakePolicyApi, fakeEnv, FAKE_TOKEN } from "./_fake-cf-access.js";

const fresh = () => { const st = fakeDoStorage(); const db = createDoDb(st); migrateMembers(db); return { st, db }; };
const admin = { kind: "user", id: "admin@example.org", role: "admin" };
const seed = (db, extra = []) => upsertMembers(db, { members: [{ email: "admin@example.org", role: "admin" }, { email: "ed@example.org", role: "editor" }, ...extra] });

describe("표 · 마지막 접속", () => {
  test("예전 DO(새 열 없는 members)에 비파괴로 열을 더한다 — 두 번 불러도 같다", () => {
    const st = fakeDoStorage();
    st.raw.exec("CREATE TABLE members (email TEXT PRIMARY KEY, role TEXT NOT NULL, name TEXT, created_at TEXT NOT NULL)");
    st.raw.exec("CREATE TABLE service_principals (client_id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, owner_email TEXT, expires_on TEXT, created_at TEXT NOT NULL)");
    st.raw.exec("INSERT INTO members VALUES ('old@example.org','admin',NULL,'2026-12-01T00:00:00Z')");
    const db = createDoDb(st);
    migrateMembers(db);
    migrateMembers(db);
    expect(listMembers(db)).toEqual([{ email: "old@example.org", role: "admin", name: null, created_at: "2026-12-01T00:00:00Z", added_by: null, last_seen_at: null }]);
    expect(db.all("PRAGMA table_info(service_principals)").map((c) => c.name)).toContain("last_seen_at");
    expect(db.all("SELECT name FROM sqlite_master WHERE name = 'members_log'").length).toBe(1);
  });

  test("마지막 접속은 하루에 한 번만 적는다(멤버당 하루 행 쓰기 1) — 봇도", () => {
    const { db } = fresh();
    upsertMembers(db, { members: [{ email: "kim@example.org", role: "editor" }], service_principals: [{ client_id: "c1", name: "bot:x", role: "automation" }] });
    const w = () => db.stats.rowsWritten;
    let before = w();
    resolveActor(db, { kind: "user", id: "Kim@example.org" }, { now: "2026-12-05T01:00:00.000Z" });
    expect(w() - before).toBe(1);
    before = w();
    for (let i = 0; i < 5; i++) resolveActor(db, { kind: "user", id: "kim@example.org" }, { now: "2026-12-05T09:00:00.000Z" });
    expect(w() - before).toBe(0);
    resolveActor(db, { kind: "user", id: "kim@example.org" }, { now: "2026-12-06T00:00:01.000Z" });
    expect(listMembers(db)[0].last_seen_at).toBe("2026-12-06T00:00:01.000Z");
    resolveActor(db, { kind: "bot", id: "c1" }, { now: "2026-12-06T00:00:01.000Z" });
    expect(listPrincipals(db)[0].last_seen_at).toBe("2026-12-06T00:00:01.000Z");
    expect(Object.keys(listPrincipals(db)[0])).not.toContain("client_id");   // 화면에 Client ID를 내지 않는다
  });

  test("예전 시험이 쓰던 MEMBERS_SQL만으로도 표가 맞다(새 열 포함)", () => {
    const db = createDoDb(fakeDoStorage());
    db.exec(MEMBERS_SQL);
    upsertMembers(db, { members: [{ email: "a@example.org", role: "admin" }] });
    expect(listMembers(db)[0].added_by).toBe("migrate");
  });
});

describe("멤버 더하기 · 역할 · 빼기", () => {
  test("이메일은 소문자·앞뒤 공백 없이 · 흔한 글자만(셸 명령에 들어간다)", () => {
    expect(normEmail("  Kim.Lee+x@Example.ORG ")).toBe("kim.lee+x@example.org");
    for (const bad of ["", "kim", "kim@", "@example.org", "kim@example", "k'm@example.org", "k$m@example.org", "a b@example.org", "x@-example.org", `${"a".repeat(250)}@example.org`]) {
      expect(() => normEmail(bad)).toThrow();
    }
  });

  test("더하기: 역할은 관리자·편집자·검토자만 · 중복은 CONFLICT · 기록에 누가·언제", () => {
    const { db } = fresh();
    seed(db);
    const r = addMember(db, { email: "New@example.org", role: "reviewer", name: " 새 사람 " }, admin, { now: "2026-12-05T02:00:00.000Z" });
    expect(r.member).toMatchObject({ email: "new@example.org", role: "reviewer", name: "새 사람", added_by: "admin@example.org", created_at: "2026-12-05T02:00:00.000Z" });
    expect(() => addMember(db, { email: "new@example.org", role: "editor" }, admin)).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(() => addMember(db, { email: "bot@example.org", role: "automation" }, admin)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    const log = readMemberLog(db)[0];
    expect(log).toMatchObject({ actor: "admin@example.org", action: "add", email: "new@example.org", after: "reviewer", at: "2026-12-05T02:00:00.000Z" });
  });

  test("무료 좌석(50)을 넘게는 받지 않는다", () => {
    const { db } = fresh();
    seed(db, Array.from({ length: SEAT_LIMIT - 2 }, (_, i) => ({ email: `m${i}@example.org`, role: "reviewer" })));
    expect(() => addMember(db, { email: "one-more@example.org", role: "reviewer" }, admin)).toThrow(/50자리/);
    expect(listMembers(db).length).toBe(SEAT_LIMIT);
  });

  test("자기 자신은 빼거나 역할을 바꿀 수 없다 · 마지막 관리자는 낮추거나 뺄 수 없다 · 관리자가 둘이면 된다", () => {
    const { db } = fresh();
    seed(db);
    expect(() => removeMember(db, { email: "ADMIN@example.org" }, admin)).toThrow(/자기 자신/);
    expect(() => setMemberRole(db, { email: "admin@example.org", role: "editor" }, admin)).toThrow(/자기 역할/);
    const otherAdmin = { kind: "bot", id: "bot:ops", role: "admin" };   // 사람 관리자 하나 + 관리자 역할 봇
    expect(() => setMemberRole(db, { email: "admin@example.org", role: "reviewer" }, otherAdmin)).toThrow(/마지막 관리자/);
    expect(() => removeMember(db, { email: "admin@example.org" }, otherAdmin)).toThrow(/마지막 관리자/);
    // 편집자를 관리자로 올리면 이제 원래 관리자를 낮출 수 있다
    expect(setMemberRole(db, { email: "ed@example.org", role: "admin" }, admin)).toMatchObject({ before: "editor", role: "admin", changed: true });
    expect(setMemberRole(db, { email: "admin@example.org", role: "editor" }, { kind: "user", id: "ed@example.org", role: "admin" }).role).toBe("editor");
    expect(() => removeMember(db, { email: "ed@example.org" }, otherAdmin)).toThrow(/마지막 관리자/);
    expect(removeMember(db, { email: "admin@example.org" }, { kind: "user", id: "ed@example.org", role: "admin" }).removed).toBe(true);
    expect(() => removeMember(db, { email: "admin@example.org" }, admin)).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    // 같은 역할로 바꾸기 = 아무 일 없음(기록도 없음)
    const n = readMemberLog(db).length;
    expect(setMemberRole(db, { email: "ed@example.org", role: "admin" }, otherAdmin).changed).toBe(false);
    expect(readMemberLog(db).length).toBe(n);
  });

  test("빼면 다음 요청부터 거절된다", () => {
    const { db } = fresh();
    seed(db);
    expect(resolveActor(db, { kind: "user", id: "ed@example.org" }).role).toBe("editor");
    removeMember(db, { email: "ed@example.org" }, admin);
    expect(() => resolveActor(db, { kind: "user", id: "ed@example.org" })).toThrow(/멤버로 등록되지 않았습니다/);
  });

  test("migrate.js members도 바뀐 멤버만 기록에 남긴다", () => {
    const { db } = fresh();
    seed(db);
    seed(db);   // 같은 내용 두 번 = 새 기록 없음
    upsertMembers(db, { members: [{ email: "ed@example.org", role: "reviewer" }] });
    expect(readMemberLog(db).map((l) => `${l.actor}:${l.action}:${l.email}:${l.before ?? ""}>${l.after}`)).toEqual([
      "migrate:import:ed@example.org:editor>reviewer", "migrate:import:ed@example.org:>editor", "migrate:import:admin@example.org:>admin",
    ]);
  });
});

describe("서비스 토큰 등록 빼기", () => {
  const sps = [
    { client_id: "bot.access", name: "bot:weekly-bulletin", role: "automation", expires_on: "2099-12-31" },
    { client_id: "pc.access", name: "broadcast-pc", role: "reviewer" },
    { client_id: "tmp.access", name: "check:synth-temp", role: "editor" },
  ];
  const withSps = () => { const f = fresh(); seed(f.db); upsertMembers(f.db, { service_principals: sps }); return f; };

  test("이름으로 뺀다 → 그 토큰의 다음 요청부터 거절 · 다른 토큰은 그대로 · 기록에 누가·무엇을(Client ID 없이)", () => {
    const { db } = withSps();
    expect(resolveActor(db, { kind: "bot", id: "tmp.access" }).role).toBe("editor");
    const r = removePrincipal(db, { name: " check:synth-temp " }, admin, { now: "2026-12-07T01:00:00.000Z" });
    expect(r).toMatchObject({ name: "check:synth-temp", before: "editor", removed: true });
    expect(() => resolveActor(db, { kind: "bot", id: "tmp.access" })).toThrow(/등록되지 않은 서비스 토큰/);
    expect(listPrincipals(db).map((x) => `${x.name}:${x.role}`)).toEqual(["bot:weekly-bulletin:automation", "broadcast-pc:reviewer"]);
    expect(resolveActor(db, { kind: "bot", id: "bot.access" }).role).toBe("automation");
    const log = readMemberLog(db)[0];
    expect(log).toMatchObject({ actor: "admin@example.org", action: "remove_principal", email: "check:synth-temp", before: "editor", after: null, at: "2026-12-07T01:00:00.000Z" });
    expect(JSON.stringify(readMemberLog(db))).not.toContain(".access");
    expect(listMembers(db).length).toBe(2);   // 사람 멤버는 건드리지 않는다
  });

  test("없는 이름 = NOT_FOUND · 빈 이름 = INVALID_INPUT · 같은 이름 둘 = CONFLICT(아무것도 안 지운다)", () => {
    const { db } = withSps();
    expect(() => removePrincipal(db, { name: "nobody" }, admin)).toThrow(expect.objectContaining({ code: "NOT_FOUND" }));
    expect(() => removePrincipal(db, { name: "  " }, admin)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    upsertMembers(db, { service_principals: [{ client_id: "pc2.access", name: "broadcast-pc", role: "reviewer" }] });
    expect(() => removePrincipal(db, { name: "broadcast-pc" }, admin)).toThrow(expect.objectContaining({ code: "CONFLICT" }));
    expect(db.get("SELECT COUNT(*) AS c FROM service_principals WHERE name = 'broadcast-pc'").c).toBe(2);
  });

  test("주보 봇은 이름을 그대로 다시 적어야 뺀다 · 봇은 자기 자신을 못 뺀다", () => {
    const { db } = withSps();
    expect(PROTECTED_PRINCIPALS).toContain("bot:weekly-bulletin");
    const n = readMemberLog(db).length;
    for (const confirm of [undefined, null, "", "yes", "bot:weekly"]) {
      expect(() => removePrincipal(db, { name: "bot:weekly-bulletin", confirm }, admin)).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    }
    expect(readMemberLog(db).length).toBe(n);   // 거절은 기록·삭제 없음
    expect(resolveActor(db, { kind: "bot", id: "bot.access" }).role).toBe("automation");
    const opsBot = { kind: "bot", id: "check:synth-temp", role: "admin" };
    expect(() => removePrincipal(db, { name: "check:synth-temp" }, opsBot)).toThrow(/자기 자신/);
    expect(removePrincipal(db, { name: "bot:weekly-bulletin", confirm: "bot:weekly-bulletin" }, admin).removed).toBe(true);
    expect(() => resolveActor(db, { kind: "bot", id: "bot.access" })).toThrow(/등록되지 않은/);
  });
});

describe("Access 맞추기(access-sync.js — 가짜 API)", () => {
  test("스위치: 꺼져 있으면 manual · 켰는데 설정이 빠지면 그 이름만(값은 내보내지 않는다)", () => {
    expect(accessSyncConfig({}).auto).toBe(false);
    const half = accessSyncConfig({ LYRA_ACCESS_SYNC: "1", CF_ACCOUNT_ID: "nothex", CF_ACCESS_SYNC_TOKEN: "t" });
    expect(half).toMatchObject({ switch: true, auto: false, missing_settings: ["CF_ACCOUNT_ID", "CF_ACCESS_POLICY_ID"] });
    expect(accessSyncConfig(fakeEnv()).auto).toBe(true);
    expect(accessSyncConfig(fakeEnv({ LYRA_ACCESS_SYNC: "0" })).auto).toBe(false);
    expect(parseKeep(" Owner@example.org, ,x ")).toEqual(["owner@example.org"]);
  });

  test("수동 안내: 멤버 전부 + 남길 이메일로 update 명령 · 할 일", () => {
    const cfg = accessSyncConfig({ CF_ACCESS_POLICY_ID: "11111111-2222-4333-8444-555555555555", LYRA_ACCESS_KEEP: "owner@example.org" });
    const p = manualPlan(["b@example.org", "a@example.org"], cfg, { add: ["b@example.org"], remove: ["gone@example.org", "owner@example.org"] });
    expect(p.emails).toEqual(["a@example.org", "b@example.org", "owner@example.org"]);
    expect(p.todo).toEqual(["Access에 더하기: b@example.org", "Access에서 빼기: gone@example.org"]);
    expect(p.commands).toContain("cf zero-trust access policies update 11111111-2222-4333-8444-555555555555 --body '");
    const body = JSON.parse(p.commands.split("--body '")[1].slice(0, -1));
    expect(body.include).toEqual(p.emails.map((e) => ({ email: { email: e } })));
    expect(manualPlan([], accessSyncConfig({})).commands).toContain("<정책 id>");
  });

  test("이번 변경만 반영 — 다시 읽고 · 이메일이 아닌 규칙·나머지 필드는 그대로 · 읽기 전용 필드는 보내지 않는다 · 쓴 뒤 확인", async () => {
    const api = createFakePolicyApi();
    const s = createAccessSync({ env: fakeEnv(), fetchImpl: api.fetchImpl });
    api.state.policy.session_duration = "12h";
    api.state.policy.exclude = [{ email: { email: "blocked@example.org" } }];
    const r = await s.change({ add: ["New@example.org"], remove: ["admin@example.org"], protect: ["owner@example.org"] });
    expect(r).toMatchObject({ changed: true, added: ["new@example.org"], removed: ["admin@example.org"] });
    expect(api.emails()).toEqual(["new@example.org", "owner@example.org"]);
    expect(api.state.policy.include.some((x) => x.service_token?.token_id === "st-1")).toBe(true);
    expect(api.state.policy.session_duration).toBe("12h");
    expect(api.state.policy.exclude).toEqual([{ email: { email: "blocked@example.org" } }]);
    expect(api.state.calls.map((c) => c.split(" ")[0])).toEqual(["GET", "PUT", "GET"]);
    expect([...api.state.seenAuth]).toEqual([`Bearer ${FAKE_TOKEN}`]);
    // 이미 맞으면 쓰지 않는다
    api.state.calls.length = 0;
    expect((await s.change({ add: ["new@example.org"] })).changed).toBe(false);
    expect(api.state.calls).toEqual([expect.stringMatching(/^GET /)]);
  });

  test("부르는 사람·LYRA_ACCESS_KEEP은 빼지 않는다 · allow가 아닌 정책·쓰기 확인 실패·권한 오류는 이유와 함께 멈춘다(토큰은 오류에 없다)", async () => {
    const api = createFakePolicyApi();
    const s = createAccessSync({ env: fakeEnv({ LYRA_ACCESS_KEEP: "owner@example.org" }), fetchImpl: api.fetchImpl });
    const r = await s.change({ remove: ["owner@example.org", "admin@example.org"], protect: ["admin@example.org"] });
    expect(r).toMatchObject({ changed: false, kept: ["owner@example.org", "admin@example.org"] });
    expect(api.emails()).toEqual(["admin@example.org", "owner@example.org"]);

    api.state.policy.decision = "bypass";
    await expect(s.change({ add: ["x@example.org"] })).rejects.toThrow(/allow가 아닙니다/);
    api.state.policy.decision = "allow";

    api.state.tamperAfterPut = true;
    await expect(s.change({ add: ["y@example.org"] })).rejects.toThrow(/다시 읽은 결과가 기대와 다릅니다/);
    api.state.tamperAfterPut = false;

    const bad = createAccessSync({ env: fakeEnv({ CF_ACCESS_SYNC_TOKEN: "wrong-token" }), fetchImpl: api.fetchImpl });
    const e = await bad.change({ add: ["z@example.org"] }).catch((x) => x);
    expect(e.code).toBe("ACCESS_SYNC_FAILED");
    expect(e.message).toMatch(/403.*토큰 권한/);
    expect(e.message).not.toContain("wrong-token");

    const off = createAccessSync({ env: {} });
    await expect(off.change({ add: ["a@example.org"] })).rejects.toThrow(/꺼져/);
  });

  test("같은 DO 안의 동시 변경은 한 줄로 세운다(읽고-고치고-쓰기 경합 없음)", async () => {
    const api = createFakePolicyApi();
    // 느린 API: 요청마다 잠깐 기다린다 — 줄을 세우지 않으면 두 번째 PUT이 첫 번째를 덮어쓴다
    const slow = (i, n) => new Promise((r) => setTimeout(r, 5)).then(() => api.fetchImpl(i, n));
    const s = createAccessSync({ env: fakeEnv(), fetchImpl: slow });
    await Promise.all(["a", "b", "c", "d"].map((x) => s.change({ add: [`${x}@example.org`] })));
    expect(api.emails()).toEqual(["a@example.org", "admin@example.org", "b@example.org", "c@example.org", "d@example.org", "owner@example.org"]);
  });

  test("확인: 멤버인데 Access에 없음 · Access에만 있음 · 남길 이메일 · 이메일이 아닌 규칙 종류", async () => {
    const api = createFakePolicyApi();
    api.state.policy.include.push({ email: { email: "stranger@example.org" } }, { group: { id: "g1" } });
    const s = createAccessSync({ env: fakeEnv({ LYRA_ACCESS_KEEP: "owner@example.org" }), fetchImpl: api.fetchImpl });
    expect(await s.status(["admin@example.org", "ed@example.org"])).toEqual({
      policy_name: "Lyra 멤버(합성)", emails_in_policy: 3, missing: ["ed@example.org"], extra: ["stranger@example.org"],
      kept: ["owner@example.org"], other_rules: ["service_token", "group"],
    });
    expect(api.state.calls.every((c) => c.startsWith("GET"))).toBe(true);
  });
});

describe("도구(Registry · 역할 · 노출) — 따로 뜬 프로세스", () => {
  const p = Bun.spawnSync(["bun", new URL("./_members-probe.js", import.meta.url).pathname], { stderr: "pipe" });
  const out = p.exitCode === 0 ? JSON.parse(p.stdout.toString().trim().split("\n").pop()) : null;
  test("probe가 돈다", () => { if (!out) console.error(p.stderr.toString()); expect(out).not.toBeNull(); });

  test("원격 MCP 목록에는 어떤 역할에도 없다 · 편집기(HTTP)에서는 관리자만 · 관리자도 MCP로는 모르는 도구", () => {
    for (const role of ["reviewer", "automation", "editor", "admin"]) expect(out.listed_remote[role]).toEqual([]);
    expect(out.listed_http).toEqual({ reviewer: [], automation: [], editor: [], admin: out.names });
    for (const role of ["reviewer", "automation", "editor"]) expect(out.calls[role]).toEqual({ list: "FORBIDDEN", add: "FORBIDDEN" });
    expect(out.calls.admin).toEqual({ list: "ok", add: "ok" });
    expect(out.mcp_admin).toEqual({ isError: true, text: "unknown tool: list_members" });
  });

  test("관리자(Access 수동): 더하기·바꾸기·빼기 + 붙여 넣을 명령 · 안전장치 · 기록", () => {
    expect(out.add_manual).toMatchObject({ ok: true, email: "new.person@example.org", added_by: "admin@example.org", mode: "manual", cmd_has: true,
      todo: ["Access에 더하기: new.person@example.org"] });
    expect([out.dup, out.bad_role, out.bad_email, out.missing]).toEqual(["CONFLICT", "INVALID_INPUT", "INVALID_INPUT", "NOT_FOUND"]);
    expect(out.role).toBe("editor");
    expect([out.self_role, out.self_remove, out.last_admin_demote, out.last_admin_remove]).toEqual(["FORBIDDEN", "FORBIDDEN", "FORBIDDEN", "FORBIDDEN"]);
    expect(out.remove_manual).toMatchObject({ ok: true, mode: "manual", todo: ["Access에서 빼기: new.person@example.org"] });
    expect(out.list.me).toBe("admin@example.org");
    expect(out.list.sp).toEqual(["bot:weekly-bulletin:automation"]);
    expect(out.list.sp_keys).not.toContain("client_id");
    expect(out.list.seats).toEqual({ used: 4, limit: 50 });
    expect(out.list.protected).toEqual(["bot:weekly-bulletin"]);
    expect(out.list.log.slice(0, 3)).toEqual([
      "admin@example.org|remove|new.person@example.org|editor>|Access: 따로 맞춰야 함(자동 꺼짐)",
      "admin@example.org|role|new.person@example.org|reviewer>editor|",
      "admin@example.org|add|new.person@example.org|>reviewer|Access: 따로 맞춰야 함(자동 꺼짐)",
    ]);
  });

  test("Access 자동(가짜 API): 더하기·빼기가 정책에도 · 오너는 남김 · 확인·맞추기 · 실패해도 Lyra 변경은 남고 할 일을 준다", () => {
    expect(out.auto_add.access).toMatchObject({ mode: "auto", ok: true, changed: true, added: ["kim@example.org"] });
    expect(out.auto_add.policy).toContain("kim@example.org");
    expect(out.auto_remove.access.removed).toEqual(["kim@example.org"]);
    expect(out.auto_remove).toMatchObject({ service_token_kept: true, session: "24h", policy: ["admin@example.org", "owner@example.org"] });
    expect(out.auto_keep.access).toMatchObject({ changed: false, kept: ["owner@example.org"] });
    expect(out.auto_keep.policy).toContain("owner@example.org");
    expect(out.status).toMatchObject({ mode: "auto", ok: true, extra: ["stranger@example.org"], other_rules: ["service_token"] });
    expect(out.status.missing).toContain("lee@example.org");
    expect([out.sync_guard_member, out.sync_guard_nonmember_add]).toEqual(["INVALID_INPUT", "INVALID_INPUT"]);
    expect(out.sync_fix).toMatchObject({ ok: true, added: ["lee@example.org"], removed: ["stranger@example.org"] });
    expect(out.sync_fix.policy).not.toContain("stranger@example.org");
    expect(out.auto_fail).toMatchObject({ ok: true, member: "park@example.org", access_ok: false, has_cmd: true });
    expect(out.auto_fail.error).toMatch(/PUT 500/);
  });

  test("서비스 토큰 빼기: 관리자만(HTTP) · 원격 MCP에 없음 · 주보 봇은 이름 확인 · 기록 · 읽기 전용 거절", () => {
    expect(out.names).toContain("remove_service_principal");
    expect(out.sp_remove.denied).toEqual({ reviewer: "FORBIDDEN", automation: "FORBIDDEN", editor: "FORBIDDEN" });
    expect(out.sp_remove.guarded).toEqual({ none: "FORBIDDEN", wrong: "FORBIDDEN" });
    expect(out.sp_remove.ok).toMatchObject({ ok: true, name: "check:synth-temp", before: "editor", removed: true });
    expect(out.sp_remove.ok.note).toMatch(/Access의 서비스 토큰은/);
    expect(out.sp_remove.after).toEqual(["bot:weekly-bulletin:automation"]);
    expect(out.sp_remove.again).toBe("NOT_FOUND");
    expect(out.sp_remove.log).toBe("admin@example.org|remove_principal|check:synth-temp|editor>");
    expect(out.sp_remove.readonly).toBe("READONLY");
  });

  test("읽기 전용이면 목록만 · 기록에 토큰 없음", () => {
    expect(out.readonly).toEqual({ list: "ok", add: "READONLY" });
    expect(out.token_in_log).toBe(false);
  });
});
