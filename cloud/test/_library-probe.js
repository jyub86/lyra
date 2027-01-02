// library.test.js의 도우미 — **따로 뜬 프로세스**에서 클라우드 도구(cloud.tools.js — PPT 라이브러리 포함)를 실은 Registry로
// 역할·노출(원격 MCP)·예배에 넣기를 본다. bun test는 파일끼리 모듈을 함께 쓰므로 같은 프로세스에서 클라우드 도구를 실으면
// 설치판 시험(설치판 search_library와 이름이 같다 · 목록 수)에 섞인다 → 여기서만 싣고 결과를 JSON 한 줄로 내보낸다. 합성 데이터만.
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL, createR2Storage } from "../src/do-runtime.js";
import { UPLOAD_SQL, createUploads } from "../src/uploads.js";
import { migrateLibrary } from "../src/library.js";

const { setRuntime } = await import("../../core/runtime/index.js");
const { createEventBus } = await import("../../core/runtime/events.js");
const { migrate } = await import("../../core/db/migrate.js");
const reg = await import("../../core/tools/registry.js");
const { listTools, callTool, mcpActor } = await import("../../core/mcp-core.js");

const db = createDoDb(fakeDoStorage());
const events = createEventBus();
const bucket = fakeR2();
const storage = createR2Storage(bucket);
const uploads = createUploads({ db, bucket, env: { LYRA_UPLOAD_SECRET: "probe-secret", LYRA_UPLOAD_MODE: "relay" } });
setRuntime({ name: "library-probe", local: false, readonly: false, db, storage, events, loadRuntimeTools: () => import("../src/cloud.tools.js") });
migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
db.exec(DO_SQL);
db.exec(UPLOAD_SQL);
migrateLibrary(db);
await reg.loadTools();

const changed = [];
events.subscribe("changed", (info) => changed.push(info));
const who = (role) => ({ kind: role === "automation" ? "bot" : "user", id: role === "automation" ? "bot:probe" : `${role}@example.org`, role, via: "http" });
const ctx = (role, { readonly = false } = {}) => reg.makeCtx({ db, storage, events, local: false, readonly, actor: who(role),
  cloud: { uploads, publicOrigin: "https://lyra.example.org" } });
const code = (p) => p.then(() => "ok", (e) => e.code || e.message);

// 합성 장 그림 3장(R2에 미리 둔다 — 브라우저·옮기기 도구가 PUT한 뒤와 같다)
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const pages = [];
for (let i = 0; i < 3; i++) {
  const bytes = new TextEncoder().encode(`합성 장 그림 ${i}`);
  const sha = hex(await crypto.subtle.digest("SHA-256", bytes));
  await bucket.put(`media/${sha}.webp`, bytes, { sha256: sha });
  pages.push({ key: `${sha}.webp`, bytes: bytes.length });
}

const LIB = ["search_library", "get_library_item", "add_library_slides", "prepare_library_upload", "create_library_item", "update_library_item", "delete_library_item"];
const out = { listed: {}, create: {}, search: {}, add: {}, readonly: {}, mcp: {} };
for (const role of ["reviewer", "automation", "editor", "admin"]) {
  const names = listTools({ role, surface: "remote", local: false, readonly: false }).map((t) => t.name);
  out.listed[role] = LIB.filter((n) => names.includes(n));
  out.create[role] = await code(reg.execute("create_library_item", { title: `합성 항목 ${role}`, category: "찬양", pages }, ctx(role)));
  out.search[role] = await code(reg.execute("search_library", { query: "합성" }, ctx(role)));
}
// 편집기(HTTP) 목록 — 원격이 아닌 표면에서는 편집자에게 올리기·고치기·지우기도 보인다(stdio 표면 = 설치판 목록 규칙)
out.editor_http = listTools({ role: "editor", surface: "stdio", local: false, readonly: false }).map((t) => t.name).filter((n) => LIB.includes(n));

const made = await reg.execute("create_library_item", { title: "합성 새벽 별 노래", category: "찬양", tags: ["새벽"], pages, source_sha256: "a".repeat(64) }, ctx("editor"));
out.made = { already: made.already, pages: made.item.page_count, cover: made.item.cover_url };
out.again = (await reg.execute("create_library_item", { title: "다른 이름", pages, source_sha256: "a".repeat(64) }, ctx("editor"))).already;
const item_id = made.item.id;

const svc = await reg.execute("create_service", { title: "합성 예배", date: "2026-12-06", worship_part: "1부" }, ctx("editor"));
const first = await reg.execute("add_slide", { service_id: svc.service_id, elements: [] }, ctx("editor"));
await reg.execute("add_slide", { service_id: svc.service_id, elements: [] }, ctx("editor"));
changed.length = 0;
const added = await reg.execute("add_library_slides", { service_id: svc.service_id, item_id, from: 2, to: 3, position: 1 }, ctx("automation"));
const after = await reg.execute("get_service", { service_id: svc.service_id }, ctx("editor"));
out.add = {
  pages: added.pages,
  order: after.slides.map((s) => (s.id === first.slide_id ? "first" : s.elements?.[0]?.type === "image" ? s.elements[0].url.slice(9, 13) : "blank")),
  same_urls: added.slide_ids.length === 2 && after.slides[1].elements[0].url === `/uploads/${pages[1].key}` && after.slides[2].elements[0].url === `/uploads/${pages[2].key}`,
  changed: changed.map((c) => ({ tool: c.tool, service_id: c.service_id === svc.service_id, full: !!c.full })),
  reviewer: await code(reg.execute("add_library_slides", { service_id: svc.service_id, item_id }, ctx("reviewer"))),
  bad_range: await code(reg.execute("add_library_slides", { service_id: svc.service_id, item_id, from: 3, to: 9 }, ctx("editor"))),
  no_service: await code(reg.execute("add_library_slides", { service_id: "nope", item_id }, ctx("editor"))),
};
// 고치기·지우기 — 편집자만. 자동화 봇도 못 한다(min_role editor).
changed.length = 0;
out.update = {
  automation: await code(reg.execute("update_library_item", { item_id, title: "봇이 바꿈" }, ctx("automation"))),
  editor: (await reg.execute("update_library_item", { item_id, title: "합성 새벽 별 노래(고침)", base_rev: 1 }, ctx("editor"))).item.rev,
  conflict: await code(reg.execute("update_library_item", { item_id, title: "늦은 고침", base_rev: 1 }, ctx("editor"))),
};
out.update.changed = changed.length;   // 라이브러리 고치기도 "changed"는 낸다(DO가 방송하지 않는다 — church.js)
// 올릴 주소(편집자) — 이미 있는 그림은 already, 새 그림은 절대 주소의 relay PUT
const fresh = "f".repeat(64);
const prep = await reg.execute("prepare_library_upload", { pages: [{ sha256: pages[0].key.slice(0, 64), bytes: pages[0].bytes, ext: "webp" }, { sha256: fresh, bytes: 10, ext: "webp" }] }, ctx("editor"));
out.prepare = { mode: prep.mode, already: prep.pages.map((p) => p.already), abs: /^https:\/\/lyra\.example\.org\/api\/upload-relay\?d=/.test(prep.pages[1].put_url || ""),
  automation: await code(reg.execute("prepare_library_upload", { pages: [{ sha256: fresh, bytes: 10, ext: "webp" }] }, ctx("automation"))) };
// 읽기 전용(배포판이 쓰기를 닫았을 때): 찾기는 되고 더하기·넣기는 READONLY
out.readonly = {
  search: await code(reg.execute("search_library", {}, ctx("editor", { readonly: true }))),
  create: await code(reg.execute("create_library_item", { title: "x", pages }, ctx("editor", { readonly: true }))),
  add: await code(reg.execute("add_library_slides", { service_id: svc.service_id, item_id }, ctx("editor", { readonly: true }))),
};
// 원격 MCP: 자동화 봇이 찾고 넣는다 · 만들기는 목록에 없어 unknown
const mcp = async (role, name, args) => {
  const r = await callTool(name, args, reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: mcpActor({ ...who(role), via: "mcp" }), cloud: { uploads } }), { surface: "remote" });
  return { isError: !!r.isError, text: r.content?.[0]?.text?.slice(0, 120) };
};
out.mcp = {
  search: await mcp("automation", "search_library", { query: "새벽" }),
  add: await mcp("automation", "add_library_slides", { service_id: svc.service_id, item_id, pages: [1] }),
  create: await mcp("editor", "create_library_item", { title: "x", pages }),
};
// 주보 2부예배(build_weekly_service part 2)가 이 라이브러리 표(진짜 스키마 · DO 어댑터)에서 찬송 그림을 찾는다 — 봇 · 원격 MCP
{
  const { PART_BASE, insertContent, insertPartBase, partSpec } = await import("../../tests/fixtures/weekly-fixture.js");
  insertContent(db); insertPartBase(db, 2);
  await reg.execute("create_library_item", { title: "901장", category: "찬송가", pages: pages.slice(0, 2) }, ctx("editor"));
  await reg.execute("create_library_item", { title: "합성 첫 줄 (합성 주제곡)", category: "찬양", pages }, ctx("editor"));
  await bucket.put("media/synthetic-table.png", new Uint8Array([1]));
  const spec = { ...partSpec(), announcements: [{ text: "합성 광고" }], theme_praise: { title: "합성 주제곡", pages: 3 } };
  const call = async () => JSON.parse((await callTool("build_weekly_service", { spec, part: 2, base_service_id: PART_BASE[2] },
    reg.makeCtx({ db, storage, events, local: false, readonly: false, actor: mcpActor({ ...who("automation"), via: "mcp" }), cloud: { uploads } }), { surface: "remote" })).content[0].text);
  const a = await call(), b = await call();
  const urls = (await reg.execute("get_service", { service_id: a.service_id }, ctx("editor"))).slides.flatMap((s) => s.elements.filter((e) => e.type === "image").map((e) => e.url));
  const n = (i) => urls.filter((u) => u === `/uploads/${pages[i].key}`).length;
  out.weekly = { status: a.status, again: b.status, same: a.service_id === b.service_id, page_uses: [n(0), n(1), n(2)], not_in_library: a.not_in_library.map((x) => x.number) };
}
out.del = {
  automation: await code(reg.execute("delete_library_item", { item_id }, ctx("automation"))),
  editor: (await reg.execute("delete_library_item", { item_id }, ctx("editor"))).deleted,
  gone: await code(reg.execute("get_library_item", { item_id }, ctx("editor"))),
  // 예배에 넣은 장은 그대로(같은 그림 주소)
  slides_kept: (await reg.execute("get_service", { service_id: svc.service_id }, ctx("editor"))).slides.filter((s) => s.elements?.[0]?.type === "image").length,
};
console.log(JSON.stringify(out));
