#!/usr/bin/env bun
// 1단계 완료 기준을 로컬(wrangler dev + 개발용 인증 우회)에서 한 번에 확인한다.
//   bun run cloud/test/e2e-local.js [http://127.0.0.1:8787]
// 전제: `bun run dev:local`(cloud/package.json)로 띄운 wrangler dev, 이전 도구로 데이터를 실은 상태,
//       멤버 admin@ · editor@ · reviewer@example.org 와 서비스 주체 dev-bot-client.access(test/dev-members.json).
// 출력에는 개수·크기·상태만 찍는다(예배 제목·가사 같은 실데이터는 찍지 않는다).
const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/+$/, "");
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`); };
const as = (who) => (who.includes("@") ? { "x-lyra-dev-user": who } : { "x-lyra-dev-bot": who });

async function api(who, tool, args = {}) {
  const res = await fetch(`${BASE}/api/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", ...as(who) }, body: JSON.stringify(args) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

let rpcId = 0;
// 예전(2025-xx) 클라이언트처럼: 세션 없이 요청마다(무상태 서버가 받아 준다).
async function mcp(who, method, params = {}, { modern = false } = {}) {
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", ...as(who) };
  let body = { jsonrpc: "2.0", id: ++rpcId, method, params };
  if (modern) {
    headers["mcp-protocol-version"] = "2026-07-28";
    headers["mcp-method"] = method;
    if (params.name) headers["mcp-name"] = params.name;
    body.params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": { name: "lyra-e2e", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } };
  } else headers["mcp-protocol-version"] = "2025-06-18";
  const res = await fetch(`${BASE}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  const data = text.startsWith("event:") || text.startsWith("data:")
    ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : (() => { try { return JSON.parse(text); } catch { return { raw: text }; } })();
  return { status: res.status, data, bytes: text.length };
}
const toolText = (r) => r.data?.result?.content?.[0]?.text ?? "";

// ── 정적 자산 ──────────────────────────────────────────────────────────────────
for (const p of ["/", "/editor/", "/presenter/", "/editor/editor.js", "/shared/api.js", "/shared/element-match.js", "/fonts/fonts.css", "/themes/dark-blue.json"]) {
  const r = await fetch(BASE + p, { redirect: "manual" });
  check(`정적 자산 ${p}`, r.status === 200, String(r.status));
}

// ── 편집기 API (읽기 전용) ─────────────────────────────────────────────────────
const who = await api("editor@example.org", "whoami");
check("whoami(편집자) = 읽기 전용·클라우드", who.status === 200 && who.body.role === "editor" && who.body.readonly === true && who.body.local === false, JSON.stringify({ role: who.body.role, readonly: who.body.readonly }));
const svcs = await api("editor@example.org", "list_services");
check("list_services", svcs.status === 200 && svcs.body.length > 0, `${svcs.body.length}개`);
let maxSlides = 0, biggest = null, total = 0;
for (const s of svcs.body) {
  const g = await api("editor@example.org", "get_service", { service_id: s.id });
  total += g.body.slides?.length ?? 0;
  if ((g.body.slides?.length ?? 0) > maxSlides) { maxSlides = g.body.slides.length; biggest = s.id; }
}
check("get_service(모든 예배, HTTP)", total > 0, `슬라이드 합계 ${total} · 가장 큰 예배 ${maxSlides}장`);
const w = await api("editor@example.org", "create_service", { title: "x", date: "2030-01-01", worship_part: "1부" });
check("쓰기 도구는 READONLY(403)", w.status === 403 && w.body.code === "READONLY", `${w.status} ${w.body.code}`);
const u = await api("admin@example.org", "update_slide", { slide_id: "nope", fields: {} });
check("관리자도 쓰기 거절(READONLY)", u.status === 403 && u.body.code === "READONLY", `${u.status} ${u.body.code}`);
const rv = await api("reviewer@example.org", "get_service_outline", { service_id: biggest });
check("검토자 읽기 가능", rv.status === 200 && rv.body.slides?.length === maxSlides, `${rv.status}`);
const rp = await api("reviewer@example.org", "present_set_service", { service_id: biggest });
check("검토자는 발표 조작 불가(FORBIDDEN)", rp.status === 403 && rp.body.code === "FORBIDDEN", `${rp.status} ${rp.body.code}`);
const nm = await api("stranger@example.org", "list_services");
check("멤버가 아니면 403", nm.status === 403 && nm.body.code === "NOT_MEMBER", `${nm.status} ${nm.body.code}`);
const bot = await api("dev-bot-client.access", "whoami");
check("서비스 토큰 → bot:weekly-bulletin(자동화)", bot.body.id === "bot:weekly-bulletin" && bot.body.role === "automation", `${bot.body.id} · ${bot.body.role}`);
const loc = await api("admin@example.org", "make_loop_video", { url: "/uploads/x.mp4" });
check("설치판 전용 도구는 클라우드에 없음", loc.status === 404 || loc.body.code === "LOCAL_ONLY", `${loc.status}`);
const mp = await fetch(`${BASE}/api/upload`, { method: "POST", headers: as("admin@example.org"), body: new FormData() });
check("멀티파트 특례(업로드)는 501", mp.status === 501, String(mp.status));

// ── 원격 MCP ───────────────────────────────────────────────────────────────────
const expected = ["content_status", "get_bible_passage", "get_hymn", "get_presentation_state", "get_reading", "get_service",
  "get_service_outline", "get_slides", "get_song", "get_song_text", "get_template", "list_backgrounds",
  "list_bible_books", "list_element_keys", "list_fonts", "list_services", "list_songs", "list_templates", "list_tracks",
  "parse_bible_refs", "search_bible", "search_hymn", "search_reading", "search_song", "whoami"];
// 2단계 ③: get_download_link(미디어 서명 링크 — 읽기). 2단계 ⑤: list_view_links(읽기지만 편집자 이상 — 검토자·봇에게는 없다).
expected.push("get_download_link");
// 스냅샷(2026-12-18): 자동 스냅샷이 기록이라 검토자는 못 본다 — 자동화 봇(Base 비교)·편집자 이상만.
const forBot = [...expected, "get_service_snapshots"].sort();
expected.sort();
const forEditor = [...forBot, "list_view_links"].sort();
for (const role of ["reviewer", "editor", "admin"]) {
  const l = await mcp(`${role}@example.org`, "tools/list");
  const names = (l.data.result?.tools ?? []).map((t) => t.name);
  const want = role === "reviewer" ? expected : forEditor;
  check(`MCP tools/list(${role}) = 읽기 ${want.length}개, 이름순`, JSON.stringify(names) === JSON.stringify(want), `${names.length}개 · ${l.bytes}자`);
}
const lb = await mcp("dev-bot-client.access", "tools/list");
check("MCP tools/list(서비스 토큰)", (lb.data.result?.tools ?? []).length === forBot.length, `${lb.data.result?.tools?.length}개`);
const nmm = await mcp("stranger@example.org", "tools/list");
check("MCP 멤버 아님 → 403", nmm.status === 403, String(nmm.status));
const ini = await mcp("editor@example.org", "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
check("MCP initialize(예전 클라이언트)", ini.status === 200 && ini.data.result?.serverInfo?.name === "lyra", ini.data.result?.protocolVersion);
const modern = await mcp("editor@example.org", "tools/call", { name: "whoami", arguments: {} }, { modern: true });
const mw = (() => { try { return JSON.parse(toolText(modern)); } catch { return {}; } })();
check("MCP 2026-07-28(무상태) 요청 + 클라이언트 이름", modern.status === 200 && mw.role === "editor", `${modern.status} client=${mw.client ?? "-"} ${modern.data.error ? JSON.stringify(modern.data.error).slice(0, 120) : ""}`);
const wr = await mcp("admin@example.org", "tools/call", { name: "create_service", arguments: { title: "x", date: "2030-01-01", worship_part: "1부" } });
check("MCP 쓰기 도구 호출 거절", wr.data.result?.isError === true, toolText(wr).slice(0, 60));
const who2 = await mcp("admin@example.org", "tools/call", { name: "whoami", arguments: {} });
check("MCP 역할 상한: 관리자 → 편집자", JSON.parse(toolText(who2)).role === "editor", JSON.parse(toolText(who2)).role);

let maxText = 0, maxBody = 0, cut = 0;
const sizes = [];
for (const s of svcs.body) {
  for (const [tool, args] of [["get_service", { service_id: s.id }], ["get_service_outline", { service_id: s.id }], ["get_slides", { service_id: s.id, offset: 0, limit: 100 }]]) {
    const r = await mcp("reviewer@example.org", "tools/call", { name: tool, arguments: args });
    const t = toolText(r);
    if (t.includes("[잘림]")) cut++;
    maxText = Math.max(maxText, t.length); maxBody = Math.max(maxBody, r.bytes);
    sizes.push({ tool, chars: t.length });
  }
}
const by = (tool) => Math.max(...sizes.filter((x) => x.tool === tool).map((x) => x.chars));
check("MCP 결과 글자 수 ≤ 100,000", maxText <= 100_000, `최대 ${maxText}자(HTTP 본문 최대 ${maxBody}) · get_service 최대 ${by("get_service")} · outline 최대 ${by("get_service_outline")} · get_slides(100장) 최대 ${by("get_slides")} · 잘린 get_service ${cut}개`);
for (const [tool, args] of [["search_bible", { query: "사랑", limit: 20 }], ["search_hymn", { query: "주", limit: 10 }], ["search_song", { query: "주", limit: 10 }],
  ["get_bible_passage", { book: "요", chapter: 3, verse_start: 16, verse_end: 18 }], ["list_fonts", {}], ["content_status", {}], ["list_backgrounds", {}]]) {
  const r = await mcp("reviewer@example.org", "tools/call", { name: tool, arguments: args });
  const t = toolText(r);
  let detail = `${t.length}자`;
  try {
    const j = JSON.parse(t);
    if (Array.isArray(j.results)) detail += ` · 결과 ${j.results.length}개`;
    if (Array.isArray(j.verses)) detail += ` · 절 ${j.verses.length}개`;
    if (Array.isArray(j.fonts)) detail += ` · 글꼴 ${j.fonts.length}개`;
    if (Array.isArray(j.items)) detail += ` · ${j.items.map((i) => `${i.table}:${i.state}`).join(",")}`;
  } catch {}
  check(`MCP ${tool}`, r.data.result && !r.data.result.isError && t.length <= 100_000, detail);
}

// ── /uploads (R2) ──────────────────────────────────────────────────────────────
const g = await api("editor@example.org", "get_service", { service_id: biggest });
const media = [...new Set(JSON.stringify(g.body).match(/\/uploads\/[0-9a-f]{64}\.[a-z0-9]+/g) || [])];
check("예배가 내용 주소(/uploads/<sha256>.<ext>)를 쓴다", media.length > 0, `${media.length}개`);
const one = media.find((m) => m.endsWith(".mp4")) || media[0];
const r206 = await fetch(BASE + one, { headers: { range: "bytes=0-1023", ...as("editor@example.org") } });
check("미디어 Range → 206", r206.status === 206 && (await r206.arrayBuffer()).byteLength === 1024, `${r206.status} ${r206.headers.get("content-range")} ${r206.headers.get("content-type")} · ${r206.headers.get("cache-control")}`);
const r416 = await fetch(BASE + one, { headers: { range: "bytes=999999999999-", ...as("editor@example.org") } });
check("파일 밖 Range → 416", r416.status === 416, String(r416.status));
const full = await fetch(BASE + one, { headers: as("editor@example.org") });
const etag = full.headers.get("etag"); await full.arrayBuffer();
const r304 = await fetch(BASE + one, { headers: { "if-none-match": etag, ...as("editor@example.org") } });
check("If-None-Match → 304", r304.status === 304, String(r304.status));

// ── WebSocket(Hibernation) ─────────────────────────────────────────────────────
const wsUrl = BASE.replace(/^http/, "ws") + "/ws";
const open = (role, who) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`${wsUrl}?role=${role}`, { headers: as(who) });
  const msgs = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  ws.onopen = () => resolve({ ws, msgs });
  ws.onerror = (e) => reject(new Error("ws error"));
  setTimeout(() => reject(new Error("ws timeout")), 5000);
});
const ed = await open("editor", "reviewer@example.org");
await Bun.sleep(300);
check("WS(검토자 편집기) 접속 → 현재 발표 상태 수신", ed.msgs[0]?.type === "present", JSON.stringify({ live: ed.msgs[0]?.live }));
const pr = await open("presenter", "editor@example.org");
await Bun.sleep(300);
check("발표 화면 접속 → 편집기에 live=true", ed.msgs.some((m) => m.type === "present" && m.live === true));
const go = await api("editor@example.org", "present_goto", { service_id: biggest, page_index: 3, nonce: 42 });
await Bun.sleep(300);
check("present_goto(읽기 전용에서도 허용 — 발표 넘기기) → 두 화면에 전달",
  go.status === 200 && ed.msgs.some((m) => m.index === 3 && m.nonce === 42) && pr.msgs.some((m) => m.index === 3 && m.nonce === 42), `${go.status}`);
// 발표 세션(설계 3.4): ▶ 발표 = present_start. 같은 예배로 다시 시작하면 위치를 지키고, 누가 시작했는지 남는다.
const others = svcs.body.map((s) => s.id).filter((id) => id !== biggest);
const st1 = await api("editor@example.org", "present_start", { service_id: biggest });
check("present_start(같은 예배) → 위치 유지 · 세션 그대로", st1.status === 200 && st1.body.index === 3 && st1.body.service_id === biggest, `${st1.status} index=${st1.body.index}`);
if (others.length) {
  const st2 = await api("admin@example.org", "present_start", { service_id: others[0] });
  await Bun.sleep(300);
  check("present_start(다른 예배) → 새 세션 · 첫 장 · 시작한 사람",
    st2.status === 200 && st2.body.index === 0 && st2.body.session_id !== st1.body.session_id && st2.body.started_by === "admin@example.org"
      && pr.msgs.some((m) => m.action === "start" && m.started_by === "admin@example.org"), `${st2.status} by=${st2.body.started_by}`);
}
const ps = await api("reviewer@example.org", "get_presentation_state");
check("발표 상태는 DO SQLite에 남는다(epoch 유지)", ps.body.epoch === go.body.epoch && ps.body.seq >= go.body.seq, `seq ${go.body.seq}→${ps.body.seq}`);
const rs = await api("reviewer@example.org", "present_start", { service_id: biggest });
check("검토자는 발표 시작 불가(FORBIDDEN)", rs.status === 403 && rs.body.code === "FORBIDDEN", `${rs.status} ${rs.body.code}`);

// 접속자 표시(설계 3.3): 편집기가 보낸 값에 서버가 신원(Access 이메일)을 붙여 다른 편집기에 알린다.
const ed2 = await open("editor", "editor@example.org");
await Bun.sleep(300);
check("WS 편집기 접속 → 접속자 목록 수신", ed2.msgs.some((m) => m.type === "presence" && Array.isArray(m.list)));
ed2.ws.send(JSON.stringify({ type: "presence", tab: "tab-e2e", service_id: biggest, slide_id: "01ABCDEF", editing: true, device: "Mac", who: "spoof@example.org" }));
await Bun.sleep(300);
const seen = ed.msgs.filter((m) => m.type === "presence").at(-1)?.list?.find((p) => p.tab === "tab-e2e");
check("접속자 표시 → 다른 편집기에 전달 · who는 서버가 붙인다(보낸 값 무시)",
  seen?.who === "editor@example.org" && seen?.editing === true && seen?.slide_id === "01ABCDEF", JSON.stringify({ who: seen?.who, editing: seen?.editing }));
const before = ed.msgs.length;
ed2.ws.send(JSON.stringify({ type: "presence", tab: "bad tab!" }));
ed2.ws.send("x".repeat(5000));
pr.ws.send(JSON.stringify({ type: "presence", tab: "from-presenter" }));
await Bun.sleep(300);
check("모양이 틀린 접속자 메시지·발표 화면 메시지는 버린다", ed.msgs.length === before, `${ed.msgs.length - before}개 더 받음`);
ed2.ws.close();
await Bun.sleep(300);
const gone = ed.msgs.filter((m) => m.type === "presence").at(-1)?.list ?? [];
check("편집기 닫힘 → 목록에서 빠진다", !gone.some((p) => p.tab === "tab-e2e"), `${gone.length}명`);

pr.ws.close();
await Bun.sleep(2200);
const lastPresent = ed.msgs.filter((m) => m.type === "present").at(-1);
check("발표 화면 닫힘 → 1.5초 뒤 live=false", lastPresent?.live === false, JSON.stringify(lastPresent?.live));
ed.ws.close();
const nws = await fetch(`${BASE}/ws?role=editor`, { headers: { upgrade: "websocket", connection: "upgrade", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-version": "13", ...as("stranger@example.org") } });
check("WS 멤버 아님 → 403", nws.status === 403, String(nws.status));

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} 통과`);
if (bad.length) process.exitCode = 1;
