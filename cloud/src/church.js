// 교회 Durable Object — 교회당 1개(설계 2 · 3.2 · 3.4 · 3.7.2).
//   SQLite(ctx.storage.sql) + 설치판과 같은 Tool Registry + WebSocket 방(Hibernation) + 원격 MCP.
// Worker만 닿는다(공개 경로 없음) — Worker가 붙인 x-lyra-actor(신원)를 믿고, 역할은 members 표에서 정한다.
//
// 1단계는 읽기 전용(LYRA_READONLY="1"): 쓰기 도구는 Registry의 execute()가 READONLY로 거절한다.
// 이전 도구의 적재(/_migrate/*)는 도구가 아니라 SQL로 바로 쓰므로 읽기 전용과 무관하다.
import { DurableObject } from "cloudflare:workers";
import { setRuntime } from "../../core/runtime/index.js";
import { createEventBus } from "../../core/runtime/events.js";
import { migrate } from "../../core/db/migrate.js";
import { loadTools, makeCtx, get } from "../../core/tools/registry.js";
import { seedBuiltins } from "../../core/templates/builtins.js";
import { mcpActor } from "../../core/mcp-core.js";
import { handleToolRoute, json } from "../../adapters/http-tools.js";
import SCHEMA_SQL from "../../core/db/schema.sql";
import { createDoDb, createR2Storage, createPresentStore, DO_SQL } from "./do-runtime.js";
import { MEMBERS_SQL, NotMember, resolveActor } from "./members.js";
import { createChurchMcp } from "./mcp.js";
import { handleMigrate } from "./migrate-do.js";
import { readPresence, presenceList } from "../../core/lib/presence.js";

const readonlyFrom = (v) => !!v && !/^(0|false|no|off)$/i.test(String(v).trim());

export class Church extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = createDoDb(ctx.storage);
    this.storage = createR2Storage(env.MEDIA);
    this.events = createEventBus();
    this.readonly = readonlyFrom(env.LYRA_READONLY ?? "1");
    this.live = false;          // 발표 화면이 하나라도 붙어 있나(편집기 "발표중" 표시)
    this.darkTimer = null;
    // 발표 상태 저장소(설치판은 프로세스 메모리, 여기는 SQLite) — present.tools.js가 ctx.present로 쓴다.
    this.presentStore = createPresentStore(this.db);
    // 스키마·도구 준비가 끝나기 전에는 요청을 받지 않는다.
    ctx.blockConcurrencyWhile(() => this.init());
  }

  async init() {
    // 도구 모듈 로딩(loadTools)이 런타임을 본다. 도구 호출 자체는 아래 ctx()로 이 객체의 db·storage를 넘긴다.
    setRuntime({
      name: "cloudflare-do",
      local: false,
      readonly: this.readonly,
      db: this.db,
      storage: this.storage,
      events: this.events,
      present: this.presentStore,
      loadRuntimeTools: () => import("./cloud.tools.js"),
    });
    migrate(this.db, SCHEMA_SQL);
    this.db.exec(MEMBERS_SQL);
    this.db.exec(DO_SQL);
    await loadTools();
    // loadTools는 격리 공간당 한 번만 시드한다 — 이 객체의 DB에도 확실히(INSERT OR IGNORE라 이미 있으면 쓰지 않는다).
    seedBuiltins(this.db, get);
    this.live = this.presenters() > 0;
    this.events.subscribe("changed", (info) => this.broadcast({ type: "changed", tool: info?.tool, origin: info?.origin ?? null }));
    this.events.subscribe("present", (state) => {
      const { origin, nonce, ...rest } = state || {};
      this.broadcast({ type: "present", ...rest, live: this.live, origin: origin ?? null, nonce: nonce ?? null });
    });
    this.mcp = createChurchMcp({
      makeCtx: (actor) => this.ctx_(actor, null),
      readonly: this.readonly,
      allowedHostnames: this.env.LYRA_HOSTNAME ? [this.env.LYRA_HOSTNAME] : undefined,
      allowedOriginHostnames: this.env.LYRA_HOSTNAME ? [this.env.LYRA_HOSTNAME] : undefined,
    });
  }

  // Registry 호출 문맥 — 런타임 전역 대신 이 객체의 것을 명시적으로 넘긴다.
  ctx_(actor, origin) {
    return makeCtx({ db: this.db, storage: this.storage, events: this.events, present: this.presentStore, local: false, readonly: this.readonly, actor, origin });
  }

  maxMcpRole() {
    try { return this.db.get("SELECT value FROM settings WHERE key = 'mcp_max_role'")?.value || "editor"; }
    catch { return "editor"; }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    let identity = null;
    try { identity = JSON.parse(request.headers.get("x-lyra-actor") || "null"); } catch {}

    if (p.startsWith("/_migrate/")) {
      if (request.headers.get("x-lyra-migrate") !== "1") return json({ error: "not found" }, 404);
      return handleMigrate(request, url, this.db);
    }

    // 멤버인가 — Access를 통과했어도 표에 없으면 거절한다.
    let actor;
    try {
      actor = resolveActor(this.db, identity, { via: p === "/mcp" ? "mcp" : "http" });
    } catch (e) {
      if (e instanceof NotMember) return json({ error: e.message, code: e.code }, 403);
      throw e;
    }

    if (p === "/ws") return this.acceptSocket(request, url, actor);

    if (p === "/mcp") {
      // 역할 상한(기본 편집자) — 관리자라도 MCP로는 관리 도구를 못 부른다(설계 3.7.3).
      return this.mcp.fetch(request, mcpActor(actor, { maxRole: this.maxMcpRole() }));
    }

    if (p.startsWith("/api/")) {
      const origin = request.headers.get("x-lyra-client") || null;
      const res = await handleToolRoute(request, url, () => this.ctx_(actor, origin));
      if (res) return res;
      // 멀티파트 특례(업로드·가져오기·내보내기)는 2단계 이후(브라우저 직접 업로드·Browser Run).
      return json({ error: "클라우드 미리보기에서는 아직 쓸 수 없는 기능입니다", code: "LOCAL_ONLY" }, 501);
    }
    return json({ error: "not found" }, 404);
  }

  // ── WebSocket(Hibernation) — 편집기·발표 화면에 "changed"·"present"를 알린다 ─────────────
  presenters() {
    return this.ctx.getWebSockets("presenter").filter((ws) => ws.readyState === 1).length;
  }

  presentState() {
    const st = get("get_presentation_state")?.handler({}, this.ctx_(null, null)) ?? {};
    return { action: "init", ...st, live: this.live };
  }

  acceptSocket(request, url, actor) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const role = url.searchParams.get("role") === "presenter" ? "presenter" : (url.searchParams.get("role") || "viewer");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [role === "presenter" ? "presenter" : "viewer"]);
    server.serializeAttachment({ role, id: actor.id });
    if (role === "presenter") {
      clearTimeout(this.darkTimer); this.darkTimer = null;   // 재접속 → "발표 꺼짐" 예약 취소
      if (!this.live) this.setLive(true);
    }
    server.send(JSON.stringify({ type: "present", ...this.presentState(), live: this.presenters() > 0 || this.live }));
    if (role !== "presenter") server.send(JSON.stringify({ type: "presence", list: this.presenceNow() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  // ── 접속자 표시(설계 3.3) — 소켓마다 attachment에 마지막 값을 둔다(Hibernation 뒤에도 남는다) ──────
  presenceNow(except = null) {
    const entries = [];
    for (const ws of this.ctx.getWebSockets("viewer")) {
      if (ws === except || ws.readyState > 1) continue;
      const p = ws.deserializeAttachment?.()?.presence;
      if (p) entries.push(p);
    }
    return presenceList(entries);
  }

  setLive(live) {
    if (this.live === live) return;
    this.live = live;
    this.broadcast({ type: "present", ...this.presentState() });
  }

  broadcast(obj, except = null) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(s); } catch {}
    }
  }

  webSocketMessage(ws, message) {
    // 발표 화면은 따라가기만 한다 — 조작은 present_* 도구(HTTP)로 온다. 편집기는 접속자 표시만 보낸다.
    const att = ws.deserializeAttachment?.() || {};
    if (att.role === "presenter") return;
    const p = readPresence(typeof message === "string" ? message : new TextDecoder().decode(message));
    if (!p) return;
    // who = Worker가 확인한 신원(이메일·봇 이름). 클라이언트가 보낸 값은 쓰지 않는다.
    ws.serializeAttachment({ ...att, presence: { ...p, who: att.id ?? null, at: new Date().toISOString() } });
    this.broadcast({ type: "presence", list: this.presenceNow() });
  }

  webSocketClose(ws) {
    const att = ws.deserializeAttachment?.() || {};
    if (att.presence) this.broadcast({ type: "presence", list: this.presenceNow(ws) }, ws);
    if (att.role !== "presenter") return;
    // 새로고침으로 잠깐 끊겼다 다시 붙는 경우를 위해 잠깐 기다린 뒤 "발표 꺼짐"을 알린다.
    clearTimeout(this.darkTimer);
    this.darkTimer = setTimeout(() => { if (this.presenters() === 0) this.setLive(false); }, 1500);
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
