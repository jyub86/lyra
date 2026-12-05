// members.test.js의 도우미 — **따로 뜬 프로세스**에서 클라우드 도구(cloud.tools.js → members.tools.js)를 실은 Registry로
// 멤버 관리 도구의 역할·노출 규칙과 Access 맞추기(가짜 API)를 본다. bun test는 파일끼리 모듈을 함께 쓰므로 같은 프로세스에서
// 클라우드 도구를 실으면 설치판 시험(tests/mcp.test.js의 목록 수 등)에 섞인다 → 여기서만 싣고 결과를 JSON 한 줄로 내보낸다. 합성 데이터만.
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb, DO_SQL } from "../src/do-runtime.js";
import { migrateMembers, upsertMembers, MEMBER_TOOL_NAMES } from "../src/members.js";
import { createAccessSync } from "../src/access-sync.js";
import { createFakePolicyApi, fakeEnv } from "./_fake-cf-access.js";

const { setRuntime } = await import("../../core/runtime/index.js");
const { createEventBus } = await import("../../core/runtime/events.js");
const { migrate } = await import("../../core/db/migrate.js");
const reg = await import("../../core/tools/registry.js");
const { listTools, callTool, mcpActor } = await import("../../core/mcp-core.js");

const db = createDoDb(fakeDoStorage());
const events = createEventBus();
setRuntime({ name: "members-probe", local: false, readonly: false, db, storage: { kind: "none" }, events, loadRuntimeTools: () => import("../src/cloud.tools.js") });
migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
db.exec(DO_SQL);
migrateMembers(db);
await reg.loadTools();
upsertMembers(db, {
  members: [{ email: "admin@example.org", role: "admin" }, { email: "editor@example.org", role: "editor" }, { email: "reviewer@example.org", role: "reviewer" }],
  service_principals: [{ client_id: "bot.access", name: "bot:weekly-bulletin", role: "automation", expires_on: "2099-12-31" }],
});

const api = createFakePolicyApi();
const sync = createAccessSync({ env: fakeEnv({ LYRA_ACCESS_KEEP: "owner@example.org" }), fetchImpl: api.fetchImpl });
const manual = createAccessSync({ env: {} });
const NAMES = [...MEMBER_TOOL_NAMES];
const actorOf = (role, id = `${role}@example.org`) => ({ kind: role === "automation" ? "bot" : "user", id: role === "automation" ? "bot:weekly-bulletin" : id, role, via: "http" });
const ctx = (role, { access = manual, readonly = false, id } = {}) => reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly,
  actor: actorOf(role, id), cloud: { access } });
const run = (name, args, c) => reg.execute(name, args, c).then((r) => ({ ok: true, r }), (e) => ({ ok: false, code: e.code, msg: e.message }));

const out = { names: NAMES, listed_remote: {}, listed_http: {}, calls: {} };
let changed = 0;
events.subscribe("changed", (i) => { if (MEMBER_TOOL_NAMES.has(i?.tool)) changed++; });

// ① 노출: 원격 MCP 목록에는 어떤 역할에도 없다 · 편집기(HTTP = registry 직접)에서는 관리자만
for (const role of ["reviewer", "automation", "editor", "admin"]) {
  out.listed_remote[role] = listTools({ role, surface: "remote", local: false, readonly: false }).map((t) => t.name).filter((n) => MEMBER_TOOL_NAMES.has(n));
  out.listed_http[role] = NAMES.filter((n) => !reg.refusal(reg.get(n), { local: false, readonly: false, actor: { role } }));
  out.calls[role] = {
    list: (await run("list_members", {}, ctx(role))).code ?? "ok",
    add: (await run("add_member", { email: `x-${role}@example.org`, role: "editor" }, ctx(role))).code ?? "ok",
  };
}
// 원격 MCP: 관리자도 MCP로는 편집자(상한) — 멤버 도구는 "모르는 도구"
const viaMcp = await callTool("list_members", {}, reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly: false,
  actor: mcpActor({ kind: "user", id: "admin@example.org", role: "admin" }, { maxRole: "admin" }), cloud: { access: manual } }), { surface: "remote" });
out.mcp_admin = { isError: !!viaMcp.isError, text: viaMcp.content?.[0]?.text?.slice(0, 60) };

// ② 관리자(Access 수동): 더하기 → 결과에 붙여 넣을 명령 · 역할 바꾸기 · 빼기 · 안전장치
const A = ctx("admin");
const add = await run("add_member", { email: "  New.Person@Example.org ", role: "reviewer" }, A);
out.add_manual = { ok: add.ok, email: add.r?.member?.email, added_by: add.r?.member?.added_by, mode: add.r?.access?.mode,
  cmd_has: add.r?.access?.commands?.includes('"new.person@example.org"'), todo: add.r?.access?.todo };
out.dup = (await run("add_member", { email: "new.person@example.org", role: "editor" }, A)).code;
out.bad_role = (await run("add_member", { email: "z@example.org", role: "automation" }, A)).code;
out.bad_email = (await run("add_member", { email: "not an email", role: "editor" }, A)).code;
out.role = (await run("set_member_role", { email: "new.person@example.org", role: "editor" }, A)).r?.role;
out.self_role = (await run("set_member_role", { email: "admin@example.org", role: "editor" }, A)).code;
out.self_remove = (await run("remove_member", { email: "admin@example.org" }, A)).code;
// 마지막 관리자: 다른 관리자(봇 관리자 = 사람 아님)가 사람 관리자 하나뿐인 상태에서 낮추기·빼기
const botAdmin = reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly: false, actor: { kind: "bot", id: "bot:ops", role: "admin", via: "http" }, cloud: { access: manual } });
out.last_admin_demote = (await run("set_member_role", { email: "admin@example.org", role: "editor" }, botAdmin)).code;
out.last_admin_remove = (await run("remove_member", { email: "admin@example.org" }, botAdmin)).code;
const rm = await run("remove_member", { email: "new.person@example.org" }, A);
out.remove_manual = { ok: rm.ok, mode: rm.r?.access?.mode, todo: rm.r?.access?.todo };
out.missing = (await run("remove_member", { email: "nobody@example.org" }, A)).code;

// ③ 목록 · 기록
const ls = await run("list_members", {}, A);
out.list = { me: ls.r?.me, members: ls.r?.members?.map((m) => `${m.email}:${m.role}`), sp: ls.r?.service_principals?.map((s) => `${s.name}:${s.role}`),
  sp_keys: Object.keys(ls.r?.service_principals?.[0] || {}).sort(), seats: ls.r?.seats, mode: ls.r?.access?.mode, protected: ls.r?.protected_principals,
  log: ls.r?.log?.map((l) => `${l.actor}|${l.action}|${l.email ?? ""}|${l.before ?? ""}>${l.after ?? ""}|${l.note ?? ""}`) };

// ③-2 서비스 토큰 등록 빼기(합성 시험용 토큰): 관리자만 · 주보 봇은 이름 확인 · 기록
upsertMembers(db, { service_principals: [{ client_id: "tmp.access", name: "check:synth-temp", role: "editor" }] });
const spDenied = {};
for (const role of ["reviewer", "automation", "editor"]) spDenied[role] = (await run("remove_service_principal", { name: "check:synth-temp" }, ctx(role))).code;
const spGuard = {
  none: (await run("remove_service_principal", { name: "bot:weekly-bulletin" }, A)).code,
  wrong: (await run("remove_service_principal", { name: "bot:weekly-bulletin", confirm: "네" }, A)).code,
};
const spOk = await run("remove_service_principal", { name: "check:synth-temp" }, A);
out.sp_remove = {
  denied: spDenied, guarded: spGuard, ok: { ok: spOk.ok, ...spOk.r },
  after: (await run("list_members", {}, A)).r?.service_principals?.map((s) => `${s.name}:${s.role}`),
  again: (await run("remove_service_principal", { name: "check:synth-temp" }, A)).code,
  log: (await run("list_members", {}, A)).r?.log?.map((l) => `${l.actor}|${l.action}|${l.email ?? ""}|${l.before ?? ""}>${l.after ?? ""}`)[0],
  readonly: (await run("remove_service_principal", { name: "bot:weekly-bulletin", confirm: "bot:weekly-bulletin" }, ctx("admin", { readonly: true }))).code,
};

// ④ Access 자동(가짜 API): 더하기 → 정책에도 · 빼기 → 정책에서도(오너·서비스 토큰 규칙 · 나머지 필드는 그대로)
const S = ctx("admin", { access: sync });
const a1 = await run("add_member", { email: "kim@example.org", role: "editor" }, S);
out.auto_add = { ok: a1.ok, access: a1.r?.access, policy: api.emails() };
const a2 = await run("remove_member", { email: "kim@example.org" }, S);
out.auto_remove = { ok: a2.ok, access: a2.r?.access, policy: api.emails(), service_token_kept: api.state.policy.include.some((r) => r.service_token), session: api.state.policy.session_duration };
// 오너(LYRA_ACCESS_KEEP)는 Lyra에서 빼도 Access에 남는다
await run("add_member", { email: "owner@example.org", role: "admin" }, S);
const a3 = await run("remove_member", { email: "owner@example.org" }, S);
out.auto_keep = { access: a3.r?.access, policy: api.emails() };
// 확인 · 맞추기
api.state.policy.include.push({ email: { email: "stranger@example.org" } });
await run("add_member", { email: "lee@example.org", role: "reviewer" }, ctx("admin", { access: manual }));   // Access 수동으로 더한 사람 = Access에 없음
const st = await run("access_sync_status", {}, S);
out.status = st.r;
out.sync_guard_member = (await run("sync_access_members", { remove: ["lee@example.org"] }, S)).code;
out.sync_guard_self = (await run("sync_access_members", { remove: ["admin@example.org"] }, S)).code;
out.sync_guard_nonmember_add = (await run("sync_access_members", { add: ["stranger@example.org"] }, S)).code;
const fix = await run("sync_access_members", { add: ["lee@example.org"], remove: ["stranger@example.org"] }, S);
out.sync_fix = { ok: fix.ok, added: fix.r?.added, removed: fix.r?.removed, policy: api.emails() };
// API 실패 → Lyra 변경은 남고 할 일을 돌려준다
api.state.failNextPut = 500;
const f = await run("add_member", { email: "park@example.org", role: "editor" }, S);
out.auto_fail = { ok: f.ok, member: f.r?.member?.email, access_ok: f.r?.access?.ok, error: f.r?.access?.error, has_cmd: !!f.r?.access?.commands };
// 읽기 전용(옮기기 전 상태): 목록은 되고 고치기는 READONLY
out.readonly = { list: (await run("list_members", {}, ctx("admin", { readonly: true }))).code ?? "ok", add: (await run("add_member", { email: "ro@example.org", role: "editor" }, ctx("admin", { readonly: true }))).code };
out.changed_events = changed;
out.token_in_log = JSON.stringify(db.all("SELECT * FROM members_log")).includes("fake-access-token");
console.log(JSON.stringify(out));
