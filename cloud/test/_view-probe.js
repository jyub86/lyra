// view.test.js의 도우미 — **따로 뜬 프로세스**에서 클라우드 도구(cloud.tools.js)를 실은 Registry로 보기 링크 도구의
// 역할 규칙을 본다. bun test는 파일끼리 모듈을 함께 쓰므로, 같은 프로세스에서 클라우드 도구를 실으면 설치판 시험
// (tests/mcp.test.js의 목록 수 등)에 섞인다 → 여기서만 싣고 결과를 JSON 한 줄로 내보낸다. 합성 데이터만.
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb, DO_SQL } from "../src/do-runtime.js";
import { migrateViewLinks, newToken, hashToken, createViewLinkRow, listViewLinks, updateViewLink, revokeViewLink, publicRow } from "../src/view-links.js";

const { setRuntime } = await import("../../core/runtime/index.js");
const { createEventBus } = await import("../../core/runtime/events.js");
const { migrate } = await import("../../core/db/migrate.js");
const reg = await import("../../core/tools/registry.js");
const { listTools, callTool, mcpActor } = await import("../../core/mcp-core.js");

const db = createDoDb(fakeDoStorage());
const events = createEventBus();
setRuntime({ name: "view-probe", local: false, readonly: false, db, storage: { kind: "none" }, events, loadRuntimeTools: () => import("../src/cloud.tools.js") });
migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
db.exec(DO_SQL);
migrateViewLinks(db);
await reg.loadTools();

// church.js viewLinkOps()와 같은 모양(그쪽은 cloudflare:workers를 불러 bun에서 못 싣는다 — 실제 접착은 e2e-view가 본다)
const views = {
  limits: { perLink: 10_000, total: 30_000 },
  create: async ({ service_id, expires_on, include_hidden, actor, origin }) => {
    const token = newToken();
    const row = createViewLinkRow(db, { service_id, expires_on, include_hidden, actor }, token, await hashToken(token));
    return { ...publicRow(row), url: (origin || "") + `/v/${token}`, path: `/v/${token}` };
  },
  list: ({ service_id }) => listViewLinks(db, { service_id }),
  update: ({ link_id, expires_on, include_hidden }) => updateViewLink(db, { link_id, expires_on, include_hidden }),
  revoke: ({ link_id, actor }) => revokeViewLink(db, { link_id, actor }),
};
const ctx = (role, via = "http") => reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly: false,
  actor: { kind: role === "automation" ? "bot" : "user", id: `${role}@example.org`, role, via }, cloud: { views, publicOrigin: "https://lyra.example.org" } });

const svc = await reg.execute("create_service", { title: "합성 예배", date: "2026-12-06", worship_part: "1부" }, ctx("editor"));
const VIEW_TOOLS = ["create_view_link", "list_view_links", "update_view_link", "revoke_view_link"];
const out = { listed: {}, calls: {} };
for (const role of ["reviewer", "automation", "editor", "admin"]) {
  const names = listTools({ role, surface: "remote", local: false, readonly: false }).map((t) => t.name);
  out.listed[role] = VIEW_TOOLS.filter((n) => names.includes(n));
  try {
    const r = await reg.execute("create_view_link", { service_id: svc.service_id }, ctx(role));
    out.calls[role] = { ok: true, url_ok: /^https:\/\/lyra\.example\.org\/v\/[A-Za-z0-9_-]{43}$/.test(r.url), state: r.state, include_hidden: r.include_hidden };
    if (role === "editor") out.made = r.id;
  } catch (e) { out.calls[role] = { ok: false, code: e.code }; }
}
// 숨긴 장 포함 여부: 도구로 끄고 켜기 · 참/거짓이 아니면·바꿀 게 없으면 거절 · 만들 때 끄기
const code = (p) => p.then(() => "ok", (e) => e.code);
out.toggle = {
  off: (await reg.execute("update_view_link", { link_id: out.made, include_hidden: false }, ctx("editor"))).include_hidden,
  on: (await reg.execute("update_view_link", { link_id: out.made, include_hidden: true }, ctx("editor"))).include_hidden,
  bad: await code(reg.execute("update_view_link", { link_id: out.made, include_hidden: "no" }, ctx("editor"))),
  none: await code(reg.execute("update_view_link", { link_id: out.made }, ctx("editor"))),
  made_off: (await reg.execute("create_view_link", { service_id: svc.service_id, include_hidden: false }, ctx("editor"))).include_hidden,
};
// 원격 MCP: 관리자도 MCP로는 편집자(상한) — 그래도 편집자 이상이니 부를 수 있다. 자동화 봇은 MCP로도 못 부른다.
const mcpCall = async (role) => {
  const actor = mcpActor({ kind: "user", id: `${role}@example.org`, role });
  const r = await callTool("list_view_links", { service_id: svc.service_id }, reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly: false, actor, cloud: { views } }), { surface: "remote" });
  return { isError: !!r.isError, text: r.content?.[0]?.text?.slice(0, 80) };
};
out.mcp = { admin: await mcpCall("admin"), automation: await mcpCall("automation") };
// 읽기 전용(운영 지금 상태)이면 만들기는 거절, 목록은 된다
const ro = reg.makeCtx({ db, storage: { kind: "none" }, events, local: false, readonly: true, actor: { kind: "user", id: "e@example.org", role: "editor" }, cloud: { views } });
out.readonly = {
  create: await reg.execute("create_view_link", { service_id: svc.service_id }, ro).then(() => "ok", (e) => e.code),
  list: await reg.execute("list_view_links", {}, ro).then((r) => r.links.length, (e) => e.code),
};
// 예전 .lyra 경로는 없다: get_download_link는 미디어만
out.download_service = await reg.execute("get_download_link", { service_id: svc.service_id }, ctx("editor")).then(() => "ok", (e) => e.code);
console.log(JSON.stringify(out));
