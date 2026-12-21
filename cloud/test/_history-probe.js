// history.test.js의 도우미 — **따로 뜬 프로세스**에서 클라우드 도구(cloud.tools.js — 바꾼 기록 포함)를 실은 Registry로
// 기록 한 줄 · 예전 판 · 되돌리기 · 지운 장 되살리기 · 자동 스냅샷 · 역할 · 정리를 본다(합성 데이터만).
// bun test는 파일끼리 모듈을 함께 쓴다 — 같은 프로세스에서 클라우드 도구를 실으면 설치판 목록 수 시험과 섞인다.
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL, createR2Storage } from "../src/do-runtime.js";
import { EDIT_LOG_SQL, migrateEditLog, createEditLog, KEEP_DAYS } from "../src/edit-log.js";

const { setRuntime } = await import("../../core/runtime/index.js");
const { createEventBus } = await import("../../core/runtime/events.js");
const { migrate } = await import("../../core/db/migrate.js");
const reg = await import("../../core/tools/registry.js");
const { listTools, callTool, mcpActor } = await import("../../core/mcp-core.js");

const db = createDoDb(fakeDoStorage());
const events = createEventBus();
const storage = createR2Storage(fakeR2());
setRuntime({ name: "history-probe", local: false, readonly: false, db, storage, events, loadRuntimeTools: () => import("../src/cloud.tools.js") });
migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
db.exec(DO_SQL);
migrateEditLog(db);
migrateEditLog(db);   // 두 번 돌려도 같다(IF NOT EXISTS · 트리거는 이미 새 것)
await reg.loadTools();

let clock = Date.parse("2036-12-18T03:00:00Z");   // KST 낮 12시 — 실제 날짜와 멀리(takeSnapshot의 taken_at은 진짜 시계라 가짜 날과 겹치면 "오늘 이미 떴다"로 읽혔다 · 2026-12-21에 터졌다)
const now = () => clock;
const { servicePayload } = await import("../../core/tools/service.tools.js");
// 교회 DO와 같게: 스냅샷은 SQL만(R2 HEAD 없음) — 저장소 head를 세어 0인지 본다
let heads = 0;
const realHead = storage.head.bind(storage);
storage.head = (...a) => { heads++; return realHead(...a); };
const audit = createEditLog({ db, now, exportService: (sid) => servicePayload(db, sid) });
const changed = [];
events.subscribe("changed", (i) => changed.push(i.tool));
const who = (role, via = "http") => ({ kind: role === "automation" ? "bot" : "user", id: role === "automation" ? "bot:weekly-bulletin" : `${role}.kim@example.org`, role, via, client: via === "mcp" ? "claude-ai" : null });
const ctx = (role = "editor", via = "http") => reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: who(role, via), audit });
const run = (name, args, c = ctx()) => reg.execute(name, args, c);
const code = (p) => p.then(() => "ok", (e) => e.code || e.message);
const log = (sid) => db.all("SELECT * FROM edit_log WHERE service_id = ? ORDER BY id", sid);
const last = (sid) => { const r = log(sid).pop(); return r && { tool: r.tool, kind: r.kind, cat: r.cat, summary: r.summary, detail: r.detail, quote: JSON.parse(r.quote || "null"), ids: JSON.parse(r.slide_ids || "[]"), count: r.slide_count, revs: JSON.parse(r.revs || "{}"), actor: r.actor, client: r.client }; };
const txt = (t, x = 0.1, y = 0.1, extra = {}) => ({ type: "text", text: t, x, y, w: 0.5, h: 0.2, size: 4, color: "#ffffff", ...extra });
const out = {};

// ── 만들기 · 고치기 · 요약 ────────────────────────────────────────────────
const { service_id: S } = await run("create_service", { title: "합성 주일 예배", date: "2026-12-20", worship_part: "1부" });
out.create = last(S);
const ids = [];
for (let i = 0; i < 12; i++) ids.push((await run("add_slide", { service_id: S, elements: [txt(`합성 가사 ${i + 1}째 줄`)] })).slide_id);
out.add = last(S);
out.daily_snaps_after_adds = db.get("SELECT COUNT(*) AS n FROM service_snapshots WHERE service_id = ? AND reason LIKE 'auto-daily%'", S).n;

const A = ids[3];
await run("set_slide_elements", { slide_id: A, elements: [txt("합성 가사 넷째 줄 고침")], base_rev: 1 });
out.text = last(S);
await run("set_slide_elements", { slide_id: A, elements: [txt("합성 가사 넷째 줄 고침", 0.3, 0.4)], base_rev: 2 });
out.move = last(S);
await run("set_slide_elements", { slide_id: A, elements: [txt("합성 가사 넷째 줄 고침", 0.3, 0.4, { color: "#ffcc00", font: "Nanum Myeongjo" })], base_rev: 3 });
out.style = last(S);
await run("set_slide_elements", { slide_id: A, elements: [txt("합성 가사 넷째 줄 고침", 0.3, 0.4, { color: "#ffcc00", font: "Nanum Myeongjo" }), { type: "shape", shape: "rect", x: 0, y: 0, w: 1, h: 0.1 }], base_rev: 4 });
out.addel = last(S);
const rowsBefore = log(S).length;
await run("set_slide_elements", { slide_id: A, elements: [txt("합성 가사 넷째 줄 고침", 0.3, 0.4, { color: "#ffcc00", font: "Nanum Myeongjo" }), { type: "shape", shape: "rect", x: 0, y: 0, w: 1, h: 0.1 }], base_rev: 5 });
out.same_saved_row = log(S).length - rowsBefore;   // 아무것도 안 바뀐 저장은 줄을 남기지 않는다
out.versions_A = db.all("SELECT rev, deleted FROM slide_versions WHERE slide_id = ? ORDER BY rev", A).map((r) => r.rev);
out.rev_A = db.get("SELECT rev FROM slides WHERE id = ?", A).rev;

await run("set_slide_hidden", { slide_ids: [ids[5], ids[6]], hidden: true });
out.hide = last(S);
await run("add_announcement_slide", { service_id: S, items: ["합성 광고 하나"] });   // 안에서 apply_template을 다시 부른다 → 한 줄
out.nested = { rows: log(S).filter((r) => r.tool === "apply_template" || r.tool === "add_announcement_slide").map((r) => r.tool), last: last(S) };

// 원격 MCP(AI) · 자동화 봇
await callTool("set_slide_hidden", { slide_id: ids[7], hidden: true }, reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: mcpActor(who("editor", "mcp")), audit }), { surface: "remote" });
out.ai = last(S);
await run("set_slide_hidden", { slide_id: ids[8], hidden: true }, ctx("automation"));
out.auto = last(S);

// ── 읽기: 역할 · 원격 비노출 · "changed" 없음 ────────────────────────────
changed.length = 0;
out.read = {
  editor: await code(run("list_edit_log", { service_id: S })),
  admin: await code(run("list_edit_log", { service_id: S }, ctx("admin"))),
  reviewer: await code(run("list_edit_log", { service_id: S }, ctx("reviewer"))),
  automation: await code(run("list_edit_log", { service_id: S }, ctx("automation"))),
  reviewer_versions: await code(run("get_slide_versions", { slide_id: A, rev: 2 }, ctx("reviewer"))),
  reviewer_restore: await code(run("restore_slide_version", { service_id: S, slide_id: A, rev: 2, base_rev: 5 }, ctx("reviewer"))),
  reviewer_undelete: await code(run("undelete_slides", { service_id: S, slide_ids: [A] }, ctx("reviewer"))),
  reviewer_snapshot: await code(run("restore_snapshot_as_service", { snapshot_id: "x" }, ctx("reviewer"))),
  automation_restore: await code(run("restore_slide_version", { service_id: S, slide_id: A, rev: 2, base_rev: 5 }, ctx("automation"))),
};
const HIST = ["list_edit_log", "get_slide_versions", "restore_slide_version", "undelete_slides", "restore_snapshot_as_service"];
out.remote_listed = Object.fromEntries(["reviewer", "automation", "editor", "admin"].map((r) => [r, listTools({ role: r, surface: "remote", local: false, readonly: false }).map((t) => t.name).filter((n) => HIST.includes(n))]));
out.editor_listed = listTools({ role: "editor", surface: "stdio", local: false, readonly: false }).map((t) => t.name).filter((n) => HIST.includes(n));
out.reviewer_listed = listTools({ role: "reviewer", surface: "stdio", local: false, readonly: false }).map((t) => t.name).filter((n) => HIST.includes(n));
const page = await run("list_edit_log", { service_id: S, limit: 5 });
const page2 = await run("list_edit_log", { service_id: S, limit: 5, before_id: page.next_before });
out.paging = { n1: page.entries.length, n2: page2.entries.length, ordered: page.entries[0].id > page.entries[4].id && page2.entries[0].id < page.entries[4].id };
out.only_A = (await run("list_edit_log", { service_id: S, slide_id: A })).entries.map((e) => e.summary);
out.machine = (await run("list_edit_log", { service_id: S, kind: "machine" })).entries.map((e) => e.kind);
out.person_has_machine = (await run("list_edit_log", { service_id: S, kind: "person" })).entries.some((e) => e.kind !== "person");
out.read_changed = changed.length;

// ── 이 때로 되돌리기 ────────────────────────────────────────────────────
const vers = await run("get_slide_versions", { slide_id: A, rev: 2 });
out.versions = { after: vers.after.elements[0].text, before: vers.before.elements[0].text, cur: vers.current.rev };
out.conflict = await code(run("restore_slide_version", { service_id: S, slide_id: A, rev: 2, base_rev: 4 }));
out.conflict_msg = await run("restore_slide_version", { service_id: S, slide_id: A, rev: 2, base_rev: 4 }).catch((e) => e.message);
changed.length = 0;
const back = await run("restore_slide_version", { service_id: S, slide_id: A, rev: 1, base_rev: out.rev_A, label: "오후 12:00 · 이 고침 전" });
const nowA = db.get("SELECT rev, elements FROM slides WHERE id = ?", A);
out.restore = { rev: back.rev, text: JSON.parse(nowA.elements)[0].text, els: JSON.parse(nowA.elements).length, row: last(S), changed: [...changed] };
// 되돌리기도 되돌린다(되돌리기 전 판 = rev 5가 남았다)
const again = await run("restore_slide_version", { service_id: S, slide_id: A, rev: out.rev_A, base_rev: nowA.rev });
out.restore_undo = { rev: again.rev, els: JSON.parse(db.get("SELECT elements FROM slides WHERE id = ?", A).elements).length };
out.same_rev = await code(run("restore_slide_version", { service_id: S, slide_id: A, rev: again.rev, base_rev: again.rev }));

// ── 지우기 · 되살리기 ───────────────────────────────────────────────────
const before = db.all("SELECT id FROM slides WHERE service_id = ? ORDER BY position", S).map((r) => r.id);
await run("remove_slide", { slide_ids: [ids[1], ids[2]] });
out.del = last(S);
out.del_versions = db.all("SELECT slide_id, deleted, position FROM slide_versions WHERE deleted = 1 ORDER BY position").map((r) => [before.indexOf(r.slide_id), r.position]);
await run("add_slide", { service_id: S, elements: [txt("합성 새 장")], position: 0 });   // 그 사이 자리가 밀려도
const und = await run("undelete_slides", { service_id: S, slide_ids: [ids[1], ids[2]] });
const afterIds = db.all("SELECT id FROM slides WHERE service_id = ? ORDER BY position", S).map((r) => r.id);
out.undelete = { restored: und.restored.length, pos: [afterIds.indexOf(ids[1]), afterIds.indexOf(ids[2])], prev_pos: afterIds.indexOf(ids[0]),
  order_kept: afterIds.slice(1).join() === before.join(), text: JSON.parse(db.get("SELECT elements FROM slides WHERE id = ?", ids[1]).elements)[0].text, row: last(S) };
out.undelete_again = await code(run("undelete_slides", { service_id: S, slide_ids: [ids[1]] }));

// ── 되살리기 자리: 원래 이웃 옆으로(예전 번호가 아니라) ─────────────────────
{
  const mk = async (n, tag) => {
    const { service_id } = await run("create_service", { title: `합성 이웃 ${tag}`, date: "2026-12-27", worship_part: "1부" });
    const xs = [];
    for (let i = 0; i < n; i++) xs.push((await run("add_slide", { service_id, elements: [txt(`합성 ${tag}${i}`)] })).slide_id);
    return { sid: service_id, xs };
  };
  const order = (sid, xs) => db.all("SELECT id FROM slides WHERE service_id = ? ORDER BY position", sid).map((r) => { const k = xs.indexOf(r.id); return k >= 0 ? `s${k}` : "new"; }).join(" ");
  const N = {};
  // 1) 지운 뒤 위에 장이 셋 더해져도 → 예전 앞 장(s4) 뒤
  { const { sid, xs } = await mk(10, "a");
    await run("remove_slide", { slide_id: xs[5] });
    for (let i = 0; i < 3; i++) await run("add_slide", { service_id: sid, elements: [txt("합성 위에 더함")], position: 0 });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[5]] });
    N.added_above = order(sid, xs);
    N.prev_next = (({ prev_id, next_id }) => [xs.indexOf(prev_id), xs.indexOf(next_id)])(db.get("SELECT prev_id, next_id FROM slide_versions WHERE slide_id = ? AND deleted = 1", xs[5])); }
  // 2) 이웃도 지웠다: s5 지움 → s4 지움 → s5만 되살림 = 뒤 장(s6) 앞 · 둘 다 되살림 = 원래 순서
  { const { sid, xs } = await mk(10, "b");
    await run("remove_slide", { slide_id: xs[5] });
    await run("remove_slide", { slide_id: xs[4] });
    await run("add_slide", { service_id: sid, elements: [txt("합성 위에 더함")], position: 0 });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[5]] });
    N.neighbour_gone = order(sid, xs);
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[4]] });
    N.neighbour_back = order(sid, xs); }
  { const { sid, xs } = await mk(10, "c");
    await run("remove_slide", { slide_id: xs[5] });
    await run("remove_slide", { slide_id: xs[4] });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[5], xs[4]] });
    N.both_together = order(sid, xs); }
  // 3) 앞·뒤 장 모두 없다: s5 지움 → s4 · s6 지움 → 위에 둘 더함 → s5 = 예전 번호(5)
  { const { sid, xs } = await mk(10, "d");
    await run("remove_slide", { slide_id: xs[5] });
    await run("remove_slide", { slide_ids: [xs[4], xs[6]] });
    for (let i = 0; i < 2; i++) await run("add_slide", { service_id: sid, elements: [txt("합성 위에 더함")], position: 0 });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[5]] });
    N.both_gone = order(sid, xs); }
  // 4) 한 번에 지운 묶음(s3 s4 s5): s5만 되살림 → s2 뒤 · 나머지 둘 → 원래 순서로 이어짐
  { const { sid, xs } = await mk(10, "e");
    await run("remove_slide", { slide_ids: [xs[3], xs[4], xs[5]] });
    await run("add_slide", { service_id: sid, elements: [txt("합성 위에 더함")], position: 0 });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[5]] });
    N.batch_one = order(sid, xs);
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[4], xs[3]] });
    N.batch_rest = order(sid, xs); }
  { const { sid, xs } = await mk(8, "f");
    await run("remove_slide", { slide_ids: [xs[2], xs[3], xs[4]] });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[4], xs[2], xs[3]] });
    N.batch_all = order(sid, xs); }
  // 5) 맨 앞·맨 끝 장
  { const { sid, xs } = await mk(5, "g");
    await run("remove_slide", { slide_ids: [xs[0], xs[4]] });
    await run("add_slide", { service_id: sid, elements: [txt("합성 끝에 더함")] });
    await run("undelete_slides", { service_id: sid, slide_ids: [xs[0], xs[4]] });
    N.edges = order(sid, xs); }
  out.neighbours = N;
}

// ── 예전 DO(앞·뒤 장 열이 없던 첫 판)에 새 코드가 올라오면: 열을 더하고 지우기 트리거를 바꾼다(비파괴) ──
{
  const odb = createDoDb(fakeDoStorage());
  migrate(odb, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
  // 첫 판(a88150a)의 표·트리거 그대로
  odb.exec(`CREATE TABLE slide_versions (slide_id TEXT NOT NULL, rev INTEGER NOT NULL, service_id TEXT NOT NULL, position INTEGER, background TEXT, elements TEXT, transition TEXT, hidden INTEGER,
    made_at TEXT, made_by TEXT, replaced_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (slide_id, rev)) WITHOUT ROWID;
  CREATE TRIGGER slide_versions_on_delete BEFORE DELETE ON slides WHEN EXISTS (SELECT 1 FROM services WHERE id = old.service_id)
  BEGIN INSERT OR REPLACE INTO slide_versions (slide_id, rev, service_id, position, background, elements, transition, hidden, made_at, made_by, replaced_at, deleted)
    VALUES (old.id, old.rev, old.service_id, old.position, old.background, old.elements, old.transition, old.hidden, old.updated_at, old.updated_by, 'x', 1); END;`);
  odb.run("INSERT INTO services (id, title, date, worship_part, theme_id, created_at, updated_at) VALUES ('svc', '합성', '2026-12-20', '1부', 'dark-blue', 'x', 'x')");
  for (let i = 0; i < 3; i++) odb.run("INSERT INTO slides (id, service_id, position, background, elements) VALUES (?, 'svc', ?, NULL, '[]')", `o${i}`, i);
  odb.run("DELETE FROM slides WHERE id = 'o0'");   // 예전 트리거로 남은 판(앞·뒤 없음)
  migrateEditLog(odb);
  migrateEditLog(odb);
  odb.run("DELETE FROM slides WHERE id = 'o2'");
  const cols = odb.all("PRAGMA table_info(slide_versions)").map((c) => c.name);
  out.old_do = { cols: cols.includes("prev_id") && cols.includes("next_id"), old_row: odb.get("SELECT prev_id FROM slide_versions WHERE slide_id = 'o0'"),
    new_row: odb.get("SELECT prev_id, next_id FROM slide_versions WHERE slide_id = 'o2'"), triggers: odb.all("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'slides'").map((r) => r.name).sort() };
  // 예전 Worker로 되돌려 예전 EDIT_LOG_SQL(IF NOT EXISTS)이 다시 돌아도 새 트리거가 남는다
  odb.exec(EDIT_LOG_SQL.replace(/,\n  prev_id[\s\S]*?next_id     TEXT,/, ","));
  out.old_do.trigger_kept = String(odb.get("SELECT sql FROM sqlite_master WHERE name = 'slide_versions_on_delete'").sql).includes("prev_id");
}

// ── 스냅샷: 하루 한 번 · 많이 지우기 전 · 새 예배로 되살리기 ─────────────────
out.daily_snaps = db.get("SELECT COUNT(*) AS n FROM service_snapshots WHERE service_id = ? AND reason LIKE 'auto-daily%'", S).n;
const countBefore = db.get("SELECT COUNT(*) AS n FROM slides WHERE service_id = ?", S).n;
await run("remove_slide", { slide_ids: afterIds.slice(2, 13) });   // 11장
out.big_delete_snap = db.all("SELECT reason, slides FROM service_snapshots WHERE service_id = ? AND reason LIKE 'auto-before-delete%'", S);
out.count_before_big = countBefore;
clock += 86400_000;   // 다음 날 → 다시 한 번
await run("set_slide_hidden", { slide_id: afterIds[0], hidden: true });
out.daily_snaps_next_day = db.get("SELECT COUNT(*) AS n FROM service_snapshots WHERE service_id = ? AND reason LIKE 'auto-daily%'", S).n;
const snap = (await run("get_service_snapshots", { service_id: S })).snapshots.find((x) => x.reason.startsWith("auto-before-delete"));
const restored = await run("restore_snapshot_as_service", { snapshot_id: snap.id, label: "합성 스냅샷" });
out.snapshot_restore = {
  new_service: restored.service_id !== S,
  new_slides: db.get("SELECT COUNT(*) AS n FROM slides WHERE service_id = ?", restored.service_id).n,
  old_slides: db.get("SELECT COUNT(*) AS n FROM slides WHERE service_id = ?", S).n,
  title: restored.title,
  row: last(restored.service_id),
};

// ── 예배 지우기: 연쇄 삭제는 판을 남기지 않는다 ──────────────────────────
const { service_id: T } = await run("create_service", { title: "합성 지울 예배", date: "2026-12-27", worship_part: "1부" });
await run("add_slide", { service_id: T, elements: [txt("합성")] });
const vBefore = db.get("SELECT COUNT(*) AS n FROM slide_versions").n;
await run("delete_service", { service_id: T }, ctx("admin"));
out.cascade_versions = db.get("SELECT COUNT(*) AS n FROM slide_versions").n - vBefore;

// ── 하루 첫 저장의 스냅샷: 첨부마다 R2 HEAD를 하지 않는다 · 동시에 온 두 첫 저장도 스냅샷은 하나 ──────────
{
  const H = (await run("create_service", { title: "합성 첨부 많은 예배", date: "2030-12-29", worship_part: "1부" })).service_id;
  const hs = [];
  for (let i = 0; i < 40; i++) hs.push((await run("add_slide", { service_id: H, elements: [{ type: "image", url: `/uploads/${String(i).padStart(64, "a")}.webp`, x: 0, y: 0, w: 1, h: 1 }] })).slide_id);
  clock += 86400_000;
  heads = 0;
  await run("set_slide_hidden", { slide_id: hs[0], hidden: true });
  const snapH = db.all("SELECT payload FROM service_snapshots WHERE service_id = ? AND reason LIKE 'auto-daily%'", H);
  const today = new Date(clock + 9 * 3600_000).toISOString().slice(0, 10);
  out.snap_heads = { heads, snaps: db.get("SELECT COUNT(*) AS n FROM service_snapshots WHERE service_id = ? AND reason = ?", H, `auto-daily ${today}`).n, refs: JSON.parse(snapH.at(-1).payload).asset_refs.length, slides: JSON.parse(snapH.at(-1).payload).slides.length };
  // 비동기 exportService(느린 것)를 기다리는 사이 같은 예배의 두 번째 첫 저장 → 날 표시를 먼저 했으니 한 번만
  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = createEditLog({ db, now, exportService: async (sid) => { await gate; return servicePayload(db, sid); } });
  const sctx = () => reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: who("editor"), audit: slow });
  clock += 86400_000;
  const p1 = reg.execute("set_slide_hidden", { slide_id: hs[1], hidden: true }, sctx());
  const p2 = reg.execute("set_slide_hidden", { slide_id: hs[2], hidden: true }, sctx());
  await new Promise((r) => setTimeout(r, 20));
  release();
  await Promise.all([p1, p2]);
  const day = new Date(clock + 9 * 3600_000).toISOString().slice(0, 10);
  out.snap_race = db.get("SELECT COUNT(*) AS n FROM service_snapshots WHERE service_id = ? AND reason = ?", H, `auto-daily ${day}`).n;
}

// ── 자동 스냅샷 칸(14) ≠ 주보 Base 칸(30) — 날마다 고쳐도 Base 스냅샷은 그대로 ─────────
{
  const { takeSnapshot } = await import("../../core/tools/snapshot.tools.js");
  const B = (await run("create_service", { title: "합성 Base", date: "2030-12-28", worship_part: "1부" })).service_id;
  const b1 = (await run("add_slide", { service_id: B, elements: [txt("합성 Base 1")] })).slide_id;
  db.run("DELETE FROM service_snapshots WHERE service_id = ?", B);
  const baseIds = [];
  for (let i = 0; i < 30; i++) baseIds.push(takeSnapshot(db, B, { title: "합성 Base", slides: [{}] }, { reason: `build_weekly_service 2030-w${i}` }));
  for (let d = 0; d < 20; d++) { clock += 86400_000; await run("set_slide_hidden", { slide_id: b1, hidden: d % 2 === 0 }); }
  const left = db.all("SELECT id, reason FROM service_snapshots WHERE service_id = ? ORDER BY rowid", B);
  out.pools = { base: left.filter((r) => !r.reason.startsWith("auto-")).map((r) => r.id).join() === baseIds.join(), auto: left.filter((r) => r.reason.startsWith("auto-daily")).length };
  // 스냅샷 읽기: 자동 스냅샷은 기록 → 편집자·관리자만. 자동화 봇은 Base 스냅샷만(주보 스킬이 Base 비교에 쓴다). 검토자는 못 부른다.
  const kinds = async (role, via = "http") => {
    const c = via === "mcp" ? reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: mcpActor(who(role, via)) }) : ctx(role);
    const r = await reg.execute("get_service_snapshots", { service_id: B }, c);
    return { auto: r.snapshots.filter((x) => x.reason.startsWith("auto-")).length, other: r.snapshots.filter((x) => !x.reason.startsWith("auto-")).length };
  };
  const autoId = left.find((r) => r.reason.startsWith("auto-")).id;
  out.snap_read = {
    editor: await kinds("editor"), admin: await kinds("admin"), automation: await kinds("automation"), automation_mcp: await kinds("automation", "mcp"), editor_mcp: await kinds("editor", "mcp"),
    reviewer: await code(run("get_service_snapshots", { service_id: B }, ctx("reviewer"))),
    reviewer_one: await code(run("get_service_snapshots", { snapshot_id: baseIds[0] }, ctx("reviewer"))),
    automation_auto_one: await code(run("get_service_snapshots", { snapshot_id: autoId }, ctx("automation"))),
    automation_base_one: (await run("get_service_snapshots", { snapshot_id: baseIds[0] }, ctx("automation"))).reason,
    automation_all: (await run("get_service_snapshots", {}, ctx("automation"))).snapshots.filter((x) => x.reason?.startsWith("auto-")).length,
    remote: Object.fromEntries(["reviewer", "automation", "editor"].map((r) => [r, listTools({ role: r, surface: "remote", local: false, readonly: false }).some((t) => t.name === "get_service_snapshots")])),
  };
}

// ── 예전 Worker로 되돌린 뒤(ctx.audit 없음 · 표·트리거는 남음): 쓰기는 그대로 되고 slide_versions만 장마다 한 줄 는다 ──
{
  const old = (role = "editor") => reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: who(role) });   // audit 없음 = 예전 코드
  const runOld = (name, args) => reg.execute(name, args, old(name === "delete_service" ? "admin" : "editor"));
  const logN = () => db.get("SELECT COUNT(*) AS n FROM edit_log").n, verN = () => db.get("SELECT COUNT(*) AS n FROM slide_versions").n;
  const l0 = logN(), v0 = verN();
  const O = (await runOld("create_service", { title: "합성 예전 코드", date: "2030-12-30", worship_part: "1부" })).service_id;
  const os = [];
  for (let i = 0; i < 6; i++) os.push((await runOld("add_slide", { service_id: O, elements: [txt(`합성 ${i}`)] })).slide_id);
  const steps = [];
  const step = async (name, args) => { try { await runOld(name, args); steps.push("ok"); } catch (e) { steps.push(`${name}:${e.code || e.message}`); } };
  await step("set_slide_elements", { slide_id: os[0], elements: [txt("합성 고침")] });               // 1장 바뀜
  await step("set_slide_hidden", { slide_ids: os.slice(1, 4), hidden: true });                       // 3장
  await step("remove_slide", { slide_id: os[4] });                                                    // 1장 지움
  const snapO = await runOld("export_service", { service_id: O, assets: false });
  await step("restore_slides", { service_id: O, ops: [{ op: "insert", slide: { id: os[4], elements: [txt("합성 4")] }, index: 4 }] });   // 같은 id로 되살림
  await step("remove_slide", { slide_id: os[4] });                                                    // 같은 id·rev를 또 지움(OR REPLACE — 충돌 없음)
  await step("reorder_slides", { service_id: O, ordered_slide_ids: [...os.slice(0, 4), os[5]].reverse() });
  await step("import_service", { payload: snapO });
  await step("delete_service", { service_id: O });                                                    // cascade — 판 안 남김
  out.old_code = { steps, log_added: logN() - l0, versions_added: verN() - v0 };
}

// ── 정리(90일) ──────────────────────────────────────────────────────────
const totalLog = db.get("SELECT COUNT(*) AS n FROM edit_log").n;
const totalVer = db.get("SELECT COUNT(*) AS n FROM slide_versions").n;
clock += (KEEP_DAYS + 1) * 86400_000;
// 트리거는 실제 시각을 쓴다 — 시험 시계 기준으로 정리 기한(KEEP_DAYS)보다 하루 더 오래된 판으로 맞춘다
db.run("UPDATE slide_versions SET replaced_at = ?", new Date(clock - (KEEP_DAYS + 1) * 86400_000).toISOString());
await run("set_slide_hidden", { slide_id: afterIds[0], hidden: false });
out.prune = { log_before: totalLog, log_after: db.get("SELECT COUNT(*) AS n FROM edit_log").n, ver_before: totalVer, ver_after: db.get("SELECT COUNT(*) AS n FROM slide_versions").n,
  meta: db.get("SELECT v FROM do_meta WHERE k = 'edit_log_pruned'")?.v };

console.log(JSON.stringify(out));
