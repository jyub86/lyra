// media-library.test.js의 도우미 — **따로 뜬 프로세스**에서 클라우드 도구(cloud.tools.js — 올린 파일 보관함 포함)를 실은 Registry로
// 목록 · 쓰는 곳 색인 · 다시 쓰기(use_media) · 지운 파일 · 같은 파일 다시 올리기 · 역할을 본다(합성 데이터만).
// bun test는 파일끼리 모듈을 함께 쓴다 — 같은 프로세스에서 클라우드 도구를 실으면 설치판 목록 수 시험과 섞인다.
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL, createR2Storage } from "../src/do-runtime.js";
import { UPLOAD_SQL, createUploads } from "../src/uploads.js";
import { migrateMediaLibrary, refreshUsage, listMedia } from "../src/media-library.js";
import { migrateEditLog } from "../src/edit-log.js";

const { setRuntime } = await import("../../core/runtime/index.js");
const { createEventBus } = await import("../../core/runtime/events.js");
const { migrate } = await import("../../core/db/migrate.js");
const reg = await import("../../core/tools/registry.js");
const { listTools, callTool, mcpActor } = await import("../../core/mcp-core.js");
const { kstDay, isDue, retentionOf } = await import("../../core/lib/media-retention.js");

const db = createDoDb(fakeDoStorage());
const events = createEventBus();
const bucket = fakeR2();
const storage = createR2Storage(bucket);
setRuntime({ name: "media-probe", local: false, readonly: false, db, storage, events, loadRuntimeTools: () => import("../src/cloud.tools.js") });
migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
db.exec(DO_SQL);
db.exec(UPLOAD_SQL);
migrateEditLog(db);
migrateMediaLibrary(db);
migrateMediaLibrary(db);   // 두 번 돌려도 같다(IF NOT EXISTS)
await reg.loadTools();

const changed = [];
events.subscribe("changed", (i) => changed.push(i.tool));
const who = (role) => ({ kind: role === "automation" ? "bot" : "user", id: role === "automation" ? "bot:weekly-bulletin" : `${role}.kim@example.org`, role, via: "http", client: null });
const ctx = (role = "editor") => reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: who(role), cloud: { bucket } });
const run = (name, args, c = ctx()) => reg.execute(name, args, c);
const code = (p) => p.then(() => "ok", (e) => e.code || e.message);
const rowsWritten = () => db.stats?.().rowsWritten ?? null;
const out = {};

const SHA = (n) => n.toString(16).padStart(2, "0").repeat(32);
// R2에 파일 두기 + media 행(올린 것처럼)
async function stored(n, ext, kind, { name = null, uploaded = "2026-11-01T01:00:00Z", pin = null, status = "active", inR2 = true } = {}) {
  const key = `${SHA(n)}.${ext}`;
  if (inR2) await bucket.put(`media/${key}`, new Uint8Array(100 + n));
  db.run("INSERT INTO media (key, kind, name, bytes, verified, uploaded_at, uploaded_by, pinned, pin_reason, status) VALUES (?,?,?,?,?,?,?,?,?,?)",
    key, kind, name, 100 + n, "client", uploaded, "editor.kim@example.org", pin ? 1 : 0, pin, status);
  return { key, url: `/uploads/${key}` };
}

const song = await stored(1, "mp3", "audio", { name: "합성 전주곡.mp3", uploaded: "2026-12-02T01:00:00Z" });
const loop = await stored(2, "mp4", "video", { name: "합성 물결 루프.mp4", uploaded: "2026-12-03T01:00:00Z" });
const oldv = await stored(3, "mp4", "video", { name: null, uploaded: "2026-10-01T01:00:00Z" });   // 이름 없는 옛 파일(이전 도구)
const pic = await stored(4, "webp", "image", { name: "합성 로고.webp", uploaded: "2026-12-04T01:00:00Z" });
for (let i = 0; i < 30; i++) await stored(100 + i, "webp", "image", { name: `library.webp`, pin: "library" });   // PPT 라이브러리 그림
const gone = await stored(5, "mp3", "audio", { name: "지운 음원.mp3", status: "deleted", inR2: false });
const lost = await stored(6, "mp3", "audio", { name: "저장소에 없는 음원.mp3", inR2: false });   // 행은 있는데 R2에 없다

// 합성 예배 둘 — A(지난주): 트랙 = 전주곡, 배경 = 루프 · B(다음 주): 영상 요소 = 옛 영상(이름 없음)
const { service_id: A } = await run("create_service", { title: "합성 지난주 예배", date: "2026-12-20", worship_part: "1부" });
const { service_id: B } = await run("create_service", { title: "합성 다음 주 예배", date: "2027-01-03", worship_part: "1부" });
const sa = (await run("add_slide", { service_id: A, background: { type: "video", url: loop.url, loop: true }, elements: [] })).slide_id;
await run("add_track", { service_id: A, url: song.url, name: "합성 트랙 이름", start_slide_id: sa });
await run("add_slide", { service_id: B, elements: [{ type: "video", url: oldv.url, x: 0, y: 0, w: 1, h: 1 }] });
const sb2 = (await run("add_slide", { service_id: B, elements: [{ type: "text", text: "합성", x: 0, y: 0, w: 1, h: 1 }] })).slide_id;
db.run("UPDATE services SET updated_at = '2026-12-20T01:00:00.000Z' WHERE id = ?", A);   // A = 배포 전에 마지막으로 고친 옛 예배

// ── 목록 ──────────────────────────────────────────────────────────────
changed.length = 0;
const l1 = await run("list_media", {});
out.list = {
  keys: l1.items.map((i) => i.key), counts: l1.counts, pending: l1.usage_pending,
  song: l1.items.find((i) => i.key === song.key), oldv: l1.items.find((i) => i.key === oldv.key),
  loop: l1.items.find((i) => i.key === loop.key),
};
out.list_changed = changed.length;
out.refresh_only = await run("list_media", { refresh: true });
out.audio_only = (await run("list_media", { kind: "audio" })).items.map((i) => i.key);
out.video_image = (await run("list_media", { kinds: ["video", "image"] })).items.map((i) => i.key);
out.search_track = (await run("list_media", { query: "트랙 이름" })).items.map((i) => i.key);
out.search_service = (await run("list_media", { query: "다음 주" })).items.map((i) => i.key);
out.search_name = (await run("list_media", { query: "물결" })).items.map((i) => i.key);
out.page = await run("list_media", { limit: 2 });
out.page2 = await run("list_media", { limit: 2, offset: 2 });
out.by_urls = await run("list_media", { urls: [song.url, gone.url, "/uploads/" + SHA(99) + ".mp3"] });
// 첫 색인 = 그 예배의 날짜를 마지막으로 쓴 날로(옛 파일이 한꺼번에 오래된 것으로 보이지 않게) — 미래 예배는 오늘까지만 적는다
out.last_used_after_index = Object.fromEntries(db.all("SELECT key, last_used_on FROM media WHERE key IN (?,?,?)", song.key, loop.key, oldv.key).map((r) => [r.key, r.last_used_on]));
out.today = kstDay(new Date());

// ── 색인은 바뀐 예배만 ───────────────────────────────────────────────
out.refresh_idle = refreshUsage(db);
await run("set_slide_elements", { slide_id: sb2, elements: [{ type: "image", url: pic.url, x: 0, y: 0, w: 1, h: 1 }] });
out.dirty_after_edit = db.all("SELECT service_id, dirty FROM media_usage_state ORDER BY service_id").map((r) => [r.service_id === A ? "A" : "B", r.dirty]);
out.refresh_after_edit = refreshUsage(db);
out.pic_uses = (await run("list_media", { urls: [pic.url] })).items[0].uses;
// 트랙에서 빼면 색인도 빠지고 "오늘까지 쓴 것"
db.run("UPDATE media SET last_used_on = '2026-01-01' WHERE key = ?", song.key);
const tracks = (await run("list_tracks", { service_id: A })).tracks;
await run("remove_track", { service_id: A, track_id: tracks[0].id });
const l2 = await run("list_media", { urls: [song.url] });
out.song_after_remove = { services: l2.items[0].uses.service_count, last: db.get("SELECT last_used_on FROM media WHERE key = ?", song.key).last_used_on };
// 예배째 지우기
await run("delete_service", { service_id: B }, ctx("admin"));
await run("list_media", {});
out.after_delete_service = { state: db.all("SELECT service_id FROM media_usage_state").length, usage: db.all("SELECT key FROM media_usage").map((r) => r.key) };
// 색인 예산: 작은 예산이면 남은 예배를 다음 호출로
for (let i = 0; i < 3; i++) {
  const { service_id } = await run("create_service", { title: `합성 예산 ${i}`, date: `2026-11-0${i + 1}`, worship_part: "1부" });
  for (let j = 0; j < 3; j++) await run("add_slide", { service_id, elements: [] });
}
out.budget1 = refreshUsage(db, { budget: 1 });
out.budget2 = refreshUsage(db, { budget: 100000 });

// ── 다시 쓰기(고르기) ─────────────────────────────────────────────────
db.run("UPDATE media SET last_used_on = '2026-01-01', uploaded_at = '2026-01-01T00:00:00Z' WHERE key = ?", loop.key);
db.run("DELETE FROM media_usage WHERE key = ?", loop.key);   // 아무 예배도 안 쓰는 옛 파일로 — 정리 정책이 있다면 지울 차례
const P = { video: 28, audio: 28 };
const rowOf = (k) => db.get("SELECT kind, uploaded_at, last_used_on, pinned FROM media WHERE key = ?", k);
out.due_before_pick = isDue(rowOf(loop.key), { policy: P });
changed.length = 0;
const used = await run("use_media", { url: loop.url });
out.use = { url: used.url, last: db.get("SELECT last_used_on FROM media WHERE key = ?", loop.key).last_used_on, changed: changed.slice(), log: db.get("SELECT COUNT(*) AS n FROM edit_log WHERE tool = 'use_media'").n };
out.due_after_pick = isDue(rowOf(loop.key), { policy: P });
out.days_left_after_pick = retentionOf(rowOf(loop.key), { policy: P }).days_left;
out.use_gone = await code(run("use_media", { url: gone.url }));
out.use_lost = await code(run("use_media", { url: lost.url }));
out.lost_status = db.get("SELECT status FROM media WHERE key = ?", lost.key).status;
out.list_after_lost = (await run("list_media", {})).items.map((i) => i.key).includes(lost.key);
out.use_bad = await code(run("use_media", { url: "/uploads/posters/" + SHA(2) + ".jpg" }));

// ── 역할 · 원격 MCP ──────────────────────────────────────────────────
out.roles = {};
for (const role of ["reviewer", "automation", "editor", "admin"]) {
  out.roles[role] = { list: await code(run("list_media", {}, ctx(role))), use: await code(run("use_media", { url: song.url }, ctx(role))) };
}
out.anon = await code(reg.execute("list_media", {}, reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: null, cloud: { bucket } })));
out.remote = {};
for (const role of ["reviewer", "automation", "editor", "admin"]) {
  out.remote[role] = (await listTools({ role, surface: "remote" })).map((t) => t.name).filter((n) => /media/.test(n));
}
out.remote_call = await code(callTool("list_media", {}, reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: mcpActor(who("editor")), cloud: { bucket } }), { surface: "remote" }).then((r) => { if (r.isError) throw new Error(r.content?.[0]?.text || "err"); return r; }));

// ── 같은 파일 다시 올리기 ────────────────────────────────────────────
const up = createUploads({ db, bucket, env: { LYRA_UPLOAD_SECRET: "s" } });
db.run("UPDATE media SET last_used_on = '2026-01-01', name = NULL WHERE key = ?", loop.key);
out.dup_same = await up.create({ filename: "다시 올린 루프.mp4", bytes: 102, sha256: SHA(2) }, who("editor"));
out.dup_same_row = db.get("SELECT name, last_used_on FROM media WHERE key = ?", loop.key);
out.dup_ext = await up.create({ filename: "확장자만 다른 루프.m4v", bytes: 102, sha256: SHA(2) }, who("editor"));
out.r2_count = [...bucket.objects.keys()].filter((k) => k.startsWith(`media/${SHA(2)}`)).length;
out.dup_mov = await up.create({ filename: "형식이 다른 루프.mov", bytes: 102, sha256: SHA(2) }, who("editor")).then((r) => ({ already: !!r.already, url: r.url }));   // video/quicktime ≠ video/mp4
out.dup_other_size = await up.create({ filename: "크기가 다른.m4v", bytes: 999, sha256: SHA(2) }, who("editor")).then((r) => ({ already: !!r.already, url: r.url }));

console.log(JSON.stringify(out));
