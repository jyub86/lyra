// 교회 Durable Object — 교회당 1개(설계 2 · 3.2 · 3.4 · 3.7.2).
//   SQLite(ctx.storage.sql) + 설치판과 같은 Tool Registry + WebSocket 방(Hibernation) + 원격 MCP.
// Worker만 닿는다(공개 경로 없음) — Worker가 붙인 x-lyra-actor(신원)를 믿고, 역할은 members 표에서 정한다.
//
// 운영은 아직 읽기 전용(LYRA_READONLY="1"): 쓰기 도구는 Registry의 execute()가 READONLY로 거절한다.
// 이전 도구의 적재(/_migrate/*)는 도구가 아니라 SQL로 바로 쓰므로 읽기 전용과 무관하다.
// 2단계: 미디어 표·업로드(uploads.js), 내보내기(exports-do.js), media 표 채우기 알람(media-scan.js).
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
import { roleAllows } from "../../core/tools/access.js";
import { createUploads, UPLOAD_SQL, kindOf } from "./uploads.js";
import { EXPORT_SQL, EXPORT_TOOLS, mintExportToken, readExportToken, dropExportToken, packageManifest } from "./exports-do.js";
import { scanMedia, crc32Native } from "./media-scan.js";
import { MCP_LOG_SQL, createMcpGuard } from "./mcp-guard.js";
import { signDownload } from "./uploads.js";

const readonlyFrom = (v) => !!v && !/^(0|false|no|off)$/i.test(String(v).trim());

export class Church extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = createDoDb(ctx.storage);
    // uploads/ 에 쓰면(upload_media · import_service의 base64 첨부) media 표에도 남긴다.
    this.storage = createR2Storage(env.MEDIA, { onPut: (key, info) => this.recordMedia(key, info) });
    this.events = createEventBus();
    this.readonly = readonlyFrom(env.LYRA_READONLY ?? "1");
    this.live = false;          // 발표 화면이 하나라도 붙어 있나(편집기 "발표중" 표시)
    this.darkTimer = null;
    // 발표 상태 저장소(설치판은 프로세스 메모리, 여기는 SQLite) — present.tools.js가 ctx.present로 쓴다.
    this.presentStore = createPresentStore(this.db);
    // 업로드(create_upload·finish_upload) — R2 바인딩과 비밀값을 쥔다. 도구는 ctx.cloud.uploads로 쓴다.
    this.uploads = createUploads({ db: this.db, bucket: env.MEDIA, env });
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
    this.db.exec(UPLOAD_SQL);
    this.db.exec(EXPORT_SQL);
    this.db.exec(MCP_LOG_SQL);
    await loadTools();
    // loadTools는 격리 공간당 한 번만 시드한다 — 이 객체의 DB에도 확실히(INSERT OR IGNORE라 이미 있으면 쓰지 않는다).
    seedBuiltins(this.db, get);
    this.live = this.presenters() > 0;
    this.events.subscribe("changed", (info) => this.broadcast({ type: "changed", tool: info?.tool, origin: info?.origin ?? null }));
    this.events.subscribe("present", (state) => {
      const { origin, nonce, ...rest } = state || {};
      this.broadcast({ type: "present", ...rest, live: this.live, origin: origin ?? null, nonce: nonce ?? null });
    });
    // media 표가 R2와 어긋나 있으면(첫 배포·이전 직후) 알람으로 조금씩 채운다.
    if (this.mediaScanNeeded()) await this.kickMediaScan();
    // 원격 MCP 쓰기의 안전장치(쓰기 속도 제한·mcp_log) — 읽기 전용이면 쓰기 자체가 없으므로 두지 않는다.
    this.mcpGuard = this.readonly ? null : createMcpGuard({ db: this.db });
    this.mcp = createChurchMcp({
      makeCtx: (actor, origin, identity) => this.ctx_(actor, null, { publicOrigin: origin, identity }),
      readonly: this.readonly,
      guard: this.mcpGuard,
      allowedHostnames: this.env.LYRA_HOSTNAME ? [this.env.LYRA_HOSTNAME] : undefined,
      allowedOriginHostnames: this.env.LYRA_HOSTNAME ? [this.env.LYRA_HOSTNAME] : undefined,
    });
  }

  // Registry 호출 문맥 — 런타임 전역 대신 이 객체의 것을 명시적으로 넘긴다.
  //   publicOrigin = 요청이 들어온 주소(https://<호스트>) — 셸(curl)에 줄 주소를 절대 주소로 만든다.
  //   identity     = Worker가 확인한 원래 신원({kind, id}) — 내려받기 링크가 나중에 같은 신원으로 DO에 다시 묻는다.
  ctx_(actor, origin, { publicOrigin = null, identity = null } = {}) {
    const secret = this.env.LYRA_UPLOAD_SECRET;
    return makeCtx({
      db: this.db, storage: this.storage, events: this.events, present: this.presentStore, local: false, readonly: this.readonly, actor, origin,
      // 클라우드 전용 도구(cloud.tools.js)가 쓰는 것 — 설치판 도구는 보지 않는다.
      cloud: {
        uploads: this.uploads, kickMediaScan: () => this.kickMediaScan(), publicOrigin, identity,
        signDownload: secret ? (payload) => signDownload(secret, payload) : null,
      },
    });
  }

  recordMedia(key, { size, name, verified }) {
    if (!/^[0-9a-f]{64}\.[a-z0-9]{1,10}$/.test(key)) return;   // 내용 주소가 아닌 이름(예전 ULID)은 표에 넣지 않는다
    this.db.run("INSERT INTO media (key, kind, name, bytes, verified, uploaded_at) VALUES (?,?,?,?,?,?) " +
      "ON CONFLICT(key) DO UPDATE SET status = 'active', deleted_at = NULL", key, kindOf(key), name, size, verified || "client", new Date().toISOString());
    this.kickMediaScan().catch(() => {});   // CRC32는 알람이 채운다
  }

  // ── media 표 채우기(알람) ────────────────────────────────────────────────────────
  mediaScanNeeded() {
    try {
      if (this.db.get("SELECT v FROM do_meta WHERE k = 'media_listed'")?.v !== "1") return true;
      return !!this.db.get("SELECT 1 AS x FROM media WHERE crc32 IS NULL AND status = 'active' LIMIT 1");
    } catch { return false; }
  }
  async kickMediaScan(delayMs = 1000) {
    const at = await this.ctx.storage.getAlarm();
    if (at == null) await this.ctx.storage.setAlarm(Date.now() + delayMs);
  }
  async alarm() {
    const r = await scanMedia({ db: this.db, bucket: this.env.MEDIA });
    if (r.listed || r.filled) console.log(`media scan: 행 ${r.listed}개 추가 · CRC32 ${r.filled}개(${(r.bytes / 1048576).toFixed(1)}MB, ${crc32Native ? "zlib" : "js"}) · 남음 ${r.remaining}`);
    if (r.remaining > 0) await this.ctx.storage.setAlarm(Date.now() + 2000);
  }

  // ── 내보내기 주체 — Browser Run이 /export 화면을 구울 때 그 화면이 부르는 요청(exports-do.js) ─────────
  isExportPrincipal(identity) {
    return identity?.kind === "bot" && !!this.env.LYRA_EXPORT_CLIENT_ID && identity.id === this.env.LYRA_EXPORT_CLIENT_ID;
  }
  async exportFetch(request, url) {
    const scope = await readExportToken(this.db, request.headers.get("x-lyra-export-token"));
    if (!scope) return json({ error: "내보내기 토큰이 없거나 만료됐습니다", code: "FORBIDDEN" }, 403);
    const m = url.pathname.match(/^\/api\/tools\/([a-z_]+)$/);
    if (!m || request.method !== "POST" || !EXPORT_TOOLS.has(m[1])) return json({ error: "내보내기 화면에서는 부를 수 없습니다", code: "FORBIDDEN" }, 403);
    const args = await request.json().catch(() => ({}));
    if (m[1] === "get_service" && args.service_id !== scope.service_id) return json({ error: "다른 예배입니다", code: "FORBIDDEN" }, 403);
    const actor = { kind: "bot", id: "bot:export", role: "reviewer", via: "http", client: null };
    try {
      const { execute } = await import("../../core/tools/registry.js");
      return json(await execute(m[1], args, this.ctx_(actor, null)));
    } catch (e) {
      return json({ error: e.message, code: e.code || "ERROR" }, e.code === "FORBIDDEN" ? 403 : 400);
    }
  }

  // Worker만 부르는 내부 경로(x-lyra-internal) — 내보내기 토큰·.lyra 매니페스트.
  async internalFetch(request, url, actor) {
    const body = await request.json().catch(() => ({}));
    if (!roleAllows(actor.role, "read")) return json({ error: "권한이 없습니다", code: "FORBIDDEN" }, 403);
    if (url.pathname === "/api/_export/pdf-token") {
      const svc = this.db.get("SELECT id, title, date, worship_part FROM services WHERE id = ?", String(body.service_id || ""));
      if (!svc) return json({ error: `없는 예배입니다: ${body.service_id}`, code: "NOT_FOUND" }, 404);
      const token = await mintExportToken(this.db, { service_id: svc.id, actor });
      const safe = (s) => String(s || "").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "_").slice(0, 80);
      return json({ token, filename: `${svc.date}_${safe(svc.worship_part)}_${safe(svc.title)}.pdf` });
    }
    if (url.pathname === "/api/_export/done") {
      await dropExportToken(this.db, body.token);
      return json({ ok: true });
    }
    if (url.pathname === "/api/_export/package") {
      try {
        const m = await packageManifest(this.ctx_(actor, null), { service_id: body.service_id, include_assets: body.include_assets !== false });
        if (m.pending.length) {
          await this.kickMediaScan(100);
          return json({ error: `첨부 파일 ${m.pending.length}개를 검사하는 중입니다(처음 한 번). 1분쯤 뒤 다시 눌러 주세요.`, code: "MEDIA_PENDING", pending: m.pending.length }, 409);
        }
        return json(m);
      } catch (e) {
        return json({ error: e.message, code: e.code || "ERROR" }, e.code === "FORBIDDEN" ? 403 : 400);
      }
    }
    return json({ error: "not found" }, 404);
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
      return handleMigrate(request, url, this.db, { readonly: this.readonly });
    }

    // Browser Run이 굽는 /export 화면(1회용 토큰) — 멤버 표가 아니라 토큰으로 판단한다.
    if (this.isExportPrincipal(identity)) return this.exportFetch(request, url);

    // 멤버인가 — Access를 통과했어도 표에 없으면 거절한다.
    let actor;
    try {
      actor = resolveActor(this.db, identity, { via: p === "/mcp" ? "mcp" : "http" });
    } catch (e) {
      if (e instanceof NotMember) return json({ error: e.message, code: e.code }, 403);
      throw e;
    }

    if (p === "/ws") return this.acceptSocket(request, url, actor);
    if (p.startsWith("/api/_") && request.headers.get("x-lyra-internal") === "1") return this.internalFetch(request, url, actor);

    if (p === "/mcp") {
      // 역할 상한(기본 편집자) — 관리자라도 MCP로는 관리 도구를 못 부른다(설계 3.7.3).
      return this.mcp.fetch(request, mcpActor(actor, { maxRole: this.maxMcpRole() }), identity);
    }

    if (p.startsWith("/api/")) {
      const origin = request.headers.get("x-lyra-client") || null;
      const res = await handleToolRoute(request, url, () => this.ctx_(actor, origin, { publicOrigin: url.origin, identity }));
      if (res) return res;
      // 설치판의 멀티파트 특례(/api/upload · /api/import · /api/import-service · /api/bible-refs/extract ·
      // /api/export/images)는 클라우드에 없다 — 편집기가 브라우저에서 한다(바로 올리기 · pdf.js · 내보낸 PDF 쪼개기).
      return json({ error: "클라우드에서는 편집기가 브라우저에서 처리합니다(새로 고침 후 다시 해 보세요)", code: "CLIENT_SIDE" }, 501);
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
