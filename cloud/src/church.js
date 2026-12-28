// 교회 Durable Object — 교회당 1개(설계 2 · 3.2 · 3.4 · 3.7.2).
//   SQLite(ctx.storage.sql) + 설치판과 같은 Tool Registry + WebSocket 방(Hibernation) + 원격 MCP.
// Worker만 닿는다(공개 경로 없음) — Worker가 붙인 x-lyra-actor(신원)를 믿고, 역할은 members 표에서 정한다.
//
// 운영은 아직 읽기 전용(LYRA_READONLY="1"): 쓰기 도구는 Registry의 execute()가 READONLY로 거절한다.
// 이전 도구의 적재(/_migrate/*)는 도구가 아니라 SQL로 바로 쓰므로 읽기 전용과 무관하다.
// 2단계: 미디어 표·업로드(uploads.js), media 표 채우기 알람(media-scan.js), 공개 보기 링크(view-links.js).
// 내보내기(PDF·이미지·.lyra)는 클라우드에 없다(오너 결정 2026-12-04 — 설치판에서만). .lyra·예배 파일 가져오기도 없다(2026-12-05).
import { DurableObject } from "cloudflare:workers";
import { setRuntime } from "../../core/runtime/index.js";
import { createEventBus } from "../../core/runtime/events.js";
import { migrate } from "../../core/db/migrate.js";
import { loadTools, makeCtx, get, execute } from "../../core/tools/registry.js";
import { seedBuiltins } from "../../core/templates/builtins.js";
import { mcpActor } from "../../core/mcp-core.js";
import { handleToolRoute, json } from "../../adapters/http-tools.js";
import SCHEMA_SQL from "../../core/db/schema.sql";
import { createDoDb, createR2Storage, createPresentStore, DO_SQL } from "./do-runtime.js";
import { migrateMembers, NotMember, resolveActor, MEMBER_TOOL_NAMES } from "./members.js";
import { createAccessSync } from "./access-sync.js";
import { createChurchMcp } from "./mcp.js";
import { handleMigrate } from "./migrate-do.js";
import { readPresence, presenceList } from "../../core/lib/presence.js";
import { changedMessage } from "../../core/lib/changes.js";
import { loadSession, listSessions, sessionSummary, validSessionId, DEFAULT_SESSION, publicState, readMediaState, mediaStateLimiter } from "../../core/tools/present.tools.js";
import { createUploads, UPLOAD_SQL, kindOf } from "./uploads.js";
import { scanMedia } from "./media-scan.js";
import { migrateViewLinks, createViewer, newToken, hashToken, createViewLinkRow, listViewLinks, updateViewLink, revokeViewLink, publicRow } from "./view-links.js";
import { MCP_LOG_SQL, createMcpGuard } from "./mcp-guard.js";
import { migrateEditLog, createEditLog } from "./edit-log.js";
import { servicePayload } from "../../core/tools/service.tools.js";
import { migrateLibrary, LIBRARY_TOOL_NAMES } from "./library.js";
import { migrateMediaLibrary, MEDIA_TOOL_NAMES, markServiceUsed, recordPutMedia } from "./media-library.js";
import { kstDay } from "../../core/lib/media-retention.js";
import { migrateCleanup, cleanupMode, cleanupMax, runCleanup, nextRunAt, dueNow, markRan, noteDeleteSeen, testClockAllowed } from "./media-cleanup.js";
import { signDownload } from "./uploads.js";
import { teamOrigin } from "./access.js";

const readonlyFrom = (v) => !!v && !/^(0|false|no|off)$/i.test(String(v).trim());
// 세션 목록을 편집기 모두에 돌릴 발표 동작(넘기기·블랙아웃은 그 세션에만 — 일요일 아침 수백 번이라 목록까지 돌리지 않는다).
const LIST_ACTIONS = new Set(["start", "end", "rename"]);
// 이미 열린 WebSocket으로 부를 수 있는 도구 — 발표 넘기기·블랙아웃뿐(HTTP 요청 한 번 = 엣지 → Worker → DO 왕복을 아낀다, 25~40ms).
// 같은 execute()·refusal()을 지난다(검토자는 FORBIDDEN). 원격 MCP에는 여전히 발표 조작이 없다(오너 규칙).
// present_media(발표 중 재생 위치 옮기기·멈춤·재생 — 재생 구간 2단계)도 같은 길.
export const WS_TOOLS = new Set(["present_goto", "present_blackout", "present_media"]);
const TAB_RE = /^[A-Za-z0-9-]{8,64}$/;   // 탭 id(api.js CLIENT_ID) — 에코 거르기·같은 명령 두 번 막기에 쓴다
// {type:"tool", id, name, args} — 모양이 맞지 않으면 null(접속자 메시지로 넘긴다).
function readToolCall(text) {
  if (typeof text !== "string" || text.length > 2000 || !text.includes('"tool"')) return null;
  let m; try { m = JSON.parse(text); } catch { return null; }
  if (m?.type !== "tool" || !Number.isInteger(m.id) || typeof m.name !== "string") return null;
  return { id: m.id, name: m.name, args: m.args && typeof m.args === "object" && !Array.isArray(m.args) ? m.args : {} };
}
// 편집기 → {type:"follow", session} — 따라갈 세션. 모양이 맞지 않으면 undefined(접속자 메시지로 넘긴다).
function readFollow(text) {
  if (typeof text !== "string" || text.length > 200 || !text.includes('"follow"')) return undefined;
  let m; try { m = JSON.parse(text); } catch { return undefined; }
  if (m?.type !== "follow") return undefined;
  return validSessionId(m.session) ? m.session : DEFAULT_SESSION;
}

export class Church extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = createDoDb(ctx.storage);
    // uploads/ 에 쓰면(upload_media 등 서버 안에서 올리는 도구) media 표에도 남긴다.
    this.storage = createR2Storage(env.MEDIA, { onPut: (key, info) => this.recordMedia(key, info) });
    this.events = createEventBus();
    this.readonly = readonlyFrom(env.LYRA_READONLY ?? "1");
    this.mediaLimit = mediaStateLimiter();   // 발표 화면 하나가 보내는 재생 위치 알림 상한(초당) — 메모리(Hibernation으로 사라져도 무해)
    this.darkTimers = new Map();  // 세션 → "발표 꺼짐" 예약(발표 화면 새로 고침으로 잠깐 끊길 때 깜박이지 않게)
    this.lastRun = new Map();     // 세션 → 마지막으로 알린 회차(session_id) — 예배가 바뀌면 세션 목록도 돌린다
    // 발표 상태 저장소(설치판은 프로세스 메모리, 여기는 SQLite — 세션마다 한 행) — present.tools.js가 ctx.present로 쓴다.
    // presenters(세션) = 그 세션에 붙은 발표 화면 수(WebSocket 태그 "p:<세션>") — live 표시·저절로 끝내기 기준.
    // idleMs = 발표 화면 없이 조작이 없으면 저절로 끝내는 시간(기본 12시간, present.tools.js IDLE_MS). LYRA_PRESENT_IDLE_MS는 시험용(짧게).
    this.presentStore = createPresentStore(this.db, {
      presenters: (sid) => this.presenterCount(sid),
      idleMs: Number(env.LYRA_PRESENT_IDLE_MS) > 0 ? Number(env.LYRA_PRESENT_IDLE_MS) : undefined,
    });
    // 업로드(create_upload·finish_upload) — R2 바인딩과 비밀값을 쥔다. 도구는 ctx.cloud.uploads로 쓴다.
    this.uploads = createUploads({ db: this.db, bucket: env.MEDIA, env });
    // Access 멤버 정책 맞추기(스위치 LYRA_ACCESS_SYNC — 기본 꺼짐). 멤버 관리 도구가 ctx.cloud.access로 쓴다.
    this.accessSync = createAccessSync({ env });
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
    migrateMembers(this.db);   // members · service_principals · members_log (+ 예전 DO에 새 열)
    this.db.exec(DO_SQL);
    this.db.exec(UPLOAD_SQL);
    this.db.exec(MCP_LOG_SQL);
    migrateEditLog(this.db);   // 바꾼 기록 · 장의 예전 판(트리거) — 클라우드 전용(edit-log.js · 예전 DO엔 앞·뒤 장 열을 더한다)
    migrateViewLinks(this.db);   // view_links (+ 예전 DO에 include_hidden — 예전 링크는 0 = 숨긴 장 빠짐)
    migrateLibrary(this.db);     // PPT 라이브러리(library_items + trigram 색인 — 못 만들면 instr 검색)
    migrateMediaLibrary(this.db);   // 올린 파일 보관함 — 쓰는 곳 색인(media_usage) + 바뀐 예배 표시 트리거(더하기만)
    migrateCleanup(this.db);        // 자동 정리 기록(media_cleanup_log — 더하기만)
    await loadTools();
    // loadTools는 격리 공간당 한 번만 시드한다 — 이 객체의 DB에도 확실히(INSERT OR IGNORE라 이미 있으면 쓰지 않는다).
    seedBuiltins(this.db, get);
    try { await this.scheduleCleanup(); } catch (e) { console.error("[media cleanup schedule]", e?.message || e); }
    // 공개 보기 링크 — 내용이 바뀌면(장 숨기기·지우기 포함) 캐시를 비워 다음 요청이 새로 읽는다.
    this.viewer = createViewer({ db: this.db, env: this.env });
    this.events.subscribe("changed", (info) => {
      // 멤버 관리·라이브러리 올리기/고치기는 예배 내용이 아니다 — 편집기를 다시 불러오게 하지 않는다(보기 링크 캐시도 그대로)
      if (MEMBER_TOOL_NAMES.has(info?.tool) || LIBRARY_TOOL_NAMES.has(info?.tool) || MEDIA_TOOL_NAMES.has(info?.tool)) return;
      this.viewer.invalidate();
      this.broadcast(changedMessage(info));   // 바뀐 예배·장 목록까지(core/lib/changes.js) — 받는 쪽이 그 장만 다시 받는다
    });
    // 발표 상태 → **그 세션의** 발표 화면과 그 세션을 따라가는 편집기·리모컨에만(다른 세션 화면은 깨우지 않는다).
    // 세션이 생기거나·끝나거나·이름·예배가 바뀌면 편집기 모두에 세션 목록("sessions")을 돌린다.
    this.events.subscribe("present", (state) => {
      const { origin, nonce, reason, ...rest } = state || {};
      const sid = rest.session || DEFAULT_SESSION;
      this.sendSession(sid, { type: "present", ...rest, session: sid, live: this.presenterCount(sid) > 0,
        origin: origin ?? null, nonce: nonce ?? null, ...(reason ? { reason } : {}) });
      const runChanged = (rest.session_id ?? null) !== (this.lastRun.get(sid) ?? null);
      this.lastRun.set(sid, rest.session_id ?? null);
      if (LIST_ACTIONS.has(rest.action) || runChanged) this.broadcastViewers(this.sessionsMsg());
      // 발표 = 그 예배의 영상·음원을 오늘 쓴 것(자동 정리 — 예배 날짜가 옛날이어도). 예배·날마다 한 번만(메모리) · 행 쓰기 = 오늘 처음 바뀌는 파일 수
      if (rest.service_id) {
        const day = kstDay(Date.now());
        if (this.presentUsedDay !== day) { this.presentUsedDay = day; this.presentUsed = new Set(); }
        if (!this.presentUsed.has(rest.service_id)) {
          this.presentUsed.add(rest.service_id);
          try { markServiceUsed(this.db, rest.service_id, day); } catch (e) { console.error("[present used]", e?.message || e); }
        }
      }
    });
    // 발표 중 재생 조작(present_media) → 그 세션의 발표 화면에만. 남기지 않는다(메모리로 전하기만 — 행 쓰기 0).
    this.events.subscribe("present-media", (cmd) => {
      const s = JSON.stringify({ type: "media-cmd", ...cmd });
      for (const ws of this.ctx.getWebSockets(`p:${cmd.session || DEFAULT_SESSION}`)) { try { ws.send(s); } catch {} }
    });
    // media 표가 R2와 어긋나 있으면(첫 배포·이전 직후) 알람으로 조금씩 채운다.
    if (this.mediaScanNeeded()) await this.kickMediaScan();
    // 원격 MCP 쓰기의 안전장치(쓰기 속도 제한·mcp_log) — 읽기 전용이면 쓰기 자체가 없으므로 두지 않는다.
    this.mcpGuard = this.readonly ? null : createMcpGuard({ db: this.db });
    // 바꾼 기록(edit_log) — 쓰기 호출마다 한 줄 + 하루 첫 고침 전·많이 지우기 전 자동 스냅샷. 읽기 전용이면 쓰기가 없으므로 두지 않는다.
    this.editLog = this.readonly ? null : createEditLog({
      db: this.db,
      exportService: (sid) => servicePayload(this.db, sid),   // 동기 · R2 HEAD 없음(첨부 크기는 스냅샷에 필요 없다)
    });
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
  ctx_(actor, origin, { publicOrigin = null, identity = null, authExp = null } = {}) {
    const secret = this.env.LYRA_UPLOAD_SECRET;
    return makeCtx({
      db: this.db, storage: this.storage, events: this.events, present: this.presentStore, local: false, readonly: this.readonly, actor, origin,
      audit: this.editLog ?? null,   // 바꾼 기록(Registry execute가 쓰기 호출 바깥에서 한 번 부른다)
      // 클라우드 전용 도구(cloud.tools.js)가 쓰는 것 — 설치판 도구는 보지 않는다.
      cloud: {
        uploads: this.uploads, bucket: this.env.MEDIA, cleanup: { mode: cleanupMode(this.env), max: cleanupMax(this.env), now: this.cleanupClock() }, kickMediaScan: () => this.kickMediaScan(), publicOrigin, identity,
        signDownload: secret ? (payload) => signDownload(secret, payload) : null,
        views: this.viewLinkOps(),
        access: this.accessSync,
        // Access 팀 주소(https://<팀>.cloudflareaccess.com) — 편집기 로그아웃이 팀 도메인의 로그인 쿠키까지 지우는 데 쓴다(whoami).
        // 비밀값이 아니다: 로그인할 때 브라우저가 이 주소를 거쳐 오고, Access 토큰의 iss에도 들어 있다.
        accessTeam: teamOrigin(this.env.ACCESS_TEAM_DOMAIN) || null,
        // 이 요청을 연 Access 로그인이 끝나는 때(초) — 사람의 /api 요청에만 Worker가 붙인다(whoami.auth_expires_at).
        authExp,
      },
    });
  }

  recordMedia(key, info) { recordPutMedia(this.db, key, kindOf(key), info); }

  // ── media 표 채우기(알람) ────────────────────────────────────────────────────────
  mediaScanNeeded() {
    try {
      return this.db.get("SELECT v FROM do_meta WHERE k = 'media_listed'")?.v !== "1";
    } catch { return false; }
  }
  async kickMediaScan(delayMs = 1000) {
    // 정리 작업 알람(새벽 3시)이 걸려 있어도 표 채우기는 곧 — 더 이른 쪽으로 당긴다(alarm()이 끝나면 정리 알람을 다시 건다)
    const at = await this.ctx.storage.getAlarm();
    const want = Date.now() + delayMs;
    if (at == null || at > want) await this.ctx.storage.setAlarm(want);
  }
  // 시험용 시계: LYRA_MEDIA_CLEANUP_CLOCK_DAYS = 오늘에서 며칠 뒤로 친다. **주소로 가른다**(변수는 어디에든 복사될 수 있다 — 운영에 무엇이 들어 있어도 듣지 않게):
  //   · 개발(wrangler dev): LYRA_DEV_AUTH_BYPASS=1 + 주소(LYRA_HOSTNAME)가 없거나 localhost/127.0.0.1
  //   · 스테이징: LYRA_MEDIA_CLEANUP_TEST_CLOCK=1 + 주소의 첫 이름에 "staging"(deploy-config --staging의 주소)
  // 그 밖(운영 주소)은 늘 진짜 시계 — 변수가 있으면 한 번 알린다.
  cleanupClock() {
    const days = Number(this.env.LYRA_MEDIA_CLEANUP_CLOCK_DAYS);
    if (!Number.isFinite(days) || !days) return () => new Date();
    if (!testClockAllowed(this.env)) {
      if (!this.clockWarned) { this.clockWarned = true; console.warn("[media cleanup] 시험 시계 변수를 무시합니다(개발·스테이징 주소가 아님)"); }
      return () => new Date();
    }
    return () => new Date(Date.now() + days * 86400_000);
  }
  // 자동 정리(media-cleanup.js) — 스위치가 켜져 있으면 다음 새벽 3시(KST) 알람을 건다. 꺼져 있으면 아무것도 하지 않는다.
  async scheduleCleanup() {
    if (cleanupMode(this.env) === "off") return;
    const at = await this.ctx.storage.getAlarm();
    const next = nextRunAt(this.db);
    if (at == null || at > next) await this.ctx.storage.setAlarm(next);
  }
  async alarm() {
    if (this.mediaScanNeeded()) {
      const r = await scanMedia({ db: this.db, bucket: this.env.MEDIA });
      if (r.listed || r.seen) console.log(`media scan: R2 ${r.seen}개 봄 · 행 ${r.listed}개 추가 · ${r.done ? "끝" : "계속"}`);
      if (!r.done) { await this.ctx.storage.setAlarm(Date.now() + 1000); return; }
    }
    const mode = cleanupMode(this.env);
    // delete를 켜 둔 동안 날마다 "봤다"를 남긴다(발표 창 때문에 건너뛰는 날도) — 끊기면(끔·되돌림·배포가 스위치를 뺌) 다시 켤 때 28일 바닥을 오늘로 다시 세운다
    if (mode === "delete") { try { noteDeleteSeen(this.db); } catch (e) { console.error("[media cleanup seen]", e?.message || e); } }
    if (mode !== "off" && dueNow(this.db)) {
      let r;
      try {
        r = await runCleanup({ db: this.db, bucket: this.env.MEDIA, mode, max: cleanupMax(this.env), now: this.cleanupClock(), live: this.ctx.getWebSockets("presenter").length > 0 });
      } catch (e) {
        console.error("[media cleanup]", e?.message || e);
        r = { outcome: "error" };
      }
      // 이름·주소는 찍지 않는다(로그는 Cloudflare에 남는다) — 수만
      console.log(`media cleanup(${mode}): ${r.outcome} · 차례 ${r.due ?? 0} · 지움 ${r.deleted ?? 0}`);
      if (r.retryMs) { await this.ctx.storage.setAlarm(Date.now() + r.retryMs); return; }
      markRan(this.db);
    }
    await this.scheduleCleanup();
  }

  // ── 공개 보기 링크(view-links.js) ─────────────────────────────────────────────────
  // 도구(create_view_link 등)가 ctx.cloud.views로 쓴다. 고치면 캐시를 비워 취소·만료일 변경이 바로 듣는다.
  viewLinkOps() {
    const db = this.db;
    return {
      limits: this.viewer?.limits ?? null,
      create: async ({ service_id, expires_on, include_hidden, actor, origin }) => {
        const token = newToken();
        const row = createViewLinkRow(db, { service_id, expires_on, include_hidden, actor }, token, await hashToken(token));
        const path = `/v/${token}`;
        return { ...publicRow(row), url: (origin || "") + path, path, note: "이 주소는 지금 한 번만 보입니다 — 잃어버리면 새로 만드세요." };
      },
      list: ({ service_id }) => listViewLinks(db, { service_id }),
      update: ({ link_id, expires_on, include_hidden }) => { const r = updateViewLink(db, { link_id, expires_on, include_hidden }); this.viewer?.invalidate(); return r; },
      revoke: ({ link_id, actor }) => { const r = revokeViewLink(db, { link_id, actor }); this.viewer?.invalidate(); return r; },
    };
  }

  // Worker만 부르는 보는 사람 경로(x-lyra-view) — 몸에는 토큰의 sha256만 온다.
  async viewFetch(request, url) {
    const body = await request.json().catch(() => ({}));
    const r = url.pathname === "/_view/data" ? this.viewer.data(body.h)
      : url.pathname === "/_view/media" ? this.viewer.media(body.h, body.name)
      : { ok: false, status: 404, code: "NOT_FOUND", error: "not found" };
    if (r.ok) return json(r.body);
    return json({ error: r.error, code: r.code, ...(r.retry_after ? { retry_after: r.retry_after } : {}) }, r.status);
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
      // 자동 정리를 지금 한 번(이전 도구 토큰이 있을 때만 — 오너가 보고를 바로 보거나 시험할 때). 스위치보다 세게 못 돈다:
      // 스위치가 delete일 때만 지우고, {report:true}면 언제나 기록만. 꺼져 있으면 report로도 안 돈다(off = 정리 작업 없음).
      if (p === "/_migrate/media-cleanup" && request.method === "POST") {
        const body = await request.json().catch(() => ({}));
        const envMode = cleanupMode(this.env);
        if (envMode === "off") return json({ outcome: "off", mode: "off" });
        const mode = body.report ? "report" : envMode;
        const r = await runCleanup({ db: this.db, bucket: this.env.MEDIA, mode, max: cleanupMax(this.env), now: this.cleanupClock(),
          live: this.ctx.getWebSockets("presenter").length > 0 });
        return json({ mode, ...r });
      }
      return handleMigrate(request, url, this.db, { readonly: this.readonly });
    }

    // 공개 보기 링크 — Worker가 붙인 내부 표시가 있을 때만(멤버가 아니라 토큰의 해시로 판단한다).
    if (p.startsWith("/_view/")) {
      if (request.headers.get("x-lyra-view") !== "1" || request.method !== "POST") return json({ error: "not found" }, 404);
      return this.viewFetch(request, url);
    }

    // 멤버인가 — Access를 통과했어도 표에 없으면 거절한다.
    let actor;
    try {
      actor = resolveActor(this.db, identity, { via: p === "/mcp" ? "mcp" : "http" });
    } catch (e) {
      if (e instanceof NotMember) return json({ error: e.message, code: e.code }, 403);
      throw e;
    }

    if (p === "/ws") return this.acceptSocket(request, url, actor, identity);

    if (p === "/mcp") {
      // 역할 상한(기본 편집자) — 관리자라도 MCP로는 관리 도구를 못 부른다(설계 3.7.3).
      return this.mcp.fetch(request, mcpActor(actor, { maxRole: this.maxMcpRole() }), identity);
    }

    if (p.startsWith("/api/export/")) {
      return json({ error: "클라우드에는 내보내기(PDF·이미지·.lyra)가 없습니다 — 설치판에서 하세요. 보여 줄 때는 보기 링크를 쓰세요.", code: "NOT_FOUND" }, 404);
    }
    if (p === "/api/import-service") {
      return json({ error: "클라우드에서는 예배 파일(.lyra·예전 JSON)을 가져오지 않습니다 — 설치판에서 하세요.", code: "NOT_FOUND" }, 404);
    }
    if (p.startsWith("/api/")) {
      // 탭 id — 소켓 길과 같은 모양만 받는다(세션 행의 탭별 nonce 표·driver.tab에 그대로 남으므로). 아니면 없는 것으로.
      const client = request.headers.get("x-lyra-client") || "";
      const origin = TAB_RE.test(client) ? client : null;
      // 이 도구 호출이 읽고 쓴 SQLite 행 수(무료 플랜 하루 한도 — 읽기 500만·쓰기 10만)를 응답 머리에 싣는다.
      // 시작점은 본문을 다 읽은 뒤(ctx를 만들 때) 잡는다 — 그 뒤로는 I/O 없이 도구가 끝까지 돌아 다른 요청이 끼지 않는다.
      let mark = null;
      const res = await handleToolRoute(request, url, () => {
        mark = { r: this.db.stats.rowsRead, w: this.db.stats.rowsWritten };
        const exp = Number(request.headers.get("x-lyra-auth-exp"));
        return this.ctx_(actor, origin, { publicOrigin: url.origin, identity, authExp: Number.isFinite(exp) && exp > 0 ? exp : null });
      });
      if (res && mark) {
        res.headers.set("x-lyra-rows-read", String(this.db.stats.rowsRead - mark.r));
        res.headers.set("x-lyra-rows-written", String(this.db.stats.rowsWritten - mark.w));
      }
      if (res) return res;
      // 설치판의 멀티파트 특례(/api/upload · /api/import · /api/bible-refs/extract)는 클라우드에 없다 —
      // 편집기가 브라우저에서 한다(바로 올리기 · pdf.js). /api/import-service(.lyra 가져오기)는 위에서 이유와 함께 404.
      return json({ error: "클라우드에서는 편집기가 브라우저에서 처리합니다(새로 고침 후 다시 해 보세요)", code: "CLIENT_SIDE" }, 501);
    }
    return json({ error: "not found" }, 404);
  }

  // ── WebSocket(Hibernation) — 편집기·발표 화면에 "changed"·"present"·"sessions"를 알린다 ─────────────
  // 태그: 발표 화면 = "presenter" + "p:<세션>"(세션은 주소 ?s=, 없으면 기본 세션 — 예전 발표 주소·방송실 PC 즐겨찾기),
  //       편집기·휴대폰 리모컨 = "viewer"(따라가는 세션은 attachment.follow — 실행 중에 바꿀 수 있어 태그 대신).
  presenterCount(sid = DEFAULT_SESSION) {
    return this.ctx.getWebSockets(`p:${sid}`).filter((ws) => ws.readyState === 1).length;
  }

  // 한 세션의 지금 상태(새로 붙은 소켓의 따라잡기 메시지). 없는 세션이면 "missing" — 발표 화면이 되살리거나 안내한다.
  sessionInit(sid) {
    const st = loadSession(this.ctx_(null, null), sid);
    if (!st) return { type: "present", action: "missing", session: sid, live: this.presenterCount(sid) > 0 };
    return { type: "present", action: "init", ...publicState(st), session: sid, live: this.presenterCount(sid) > 0 };
  }

  // 열린 세션 목록(오래 쉰 세션은 여기서 끝난다 — present.tools.js listSessions).
  sessionsMsg() {
    const c = this.ctx_(null, null);
    return { type: "sessions", list: listSessions(c).map((st) => sessionSummary(c, st)) };
  }

  sendSession(sid, obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets(`p:${sid}`)) { try { ws.send(s); } catch {} }
    for (const ws of this.ctx.getWebSockets("viewer")) {
      if ((ws.deserializeAttachment?.()?.follow || DEFAULT_SESSION) !== sid) continue;
      try { ws.send(s); } catch {}
    }
  }

  broadcastViewers(obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets("viewer")) { try { ws.send(s); } catch {} }
  }

  acceptSocket(request, url, actor, identity = null) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
    const role = url.searchParams.get("role") === "presenter" ? "presenter" : (url.searchParams.get("role") || "viewer");
    const asked = url.searchParams.get("s");
    const sid = validSessionId(asked) ? asked : DEFAULT_SESSION;
    const presenter = role === "presenter";
    const wasLive = presenter && this.presenterCount(sid) > 0;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, presenter ? ["presenter", `p:${sid}`] : ["viewer"]);
    // ident = Worker가 확인한 신원 — 소켓으로 넘기기를 부를 때마다 이걸로 역할을 members 표에서 다시 읽는다(빠졌거나 낮아지면 바로 거절).
    // client = 탭 id(HTTP의 x-lyra-client와 같다) — 발표 소식의 origin(보낸 탭의 에코 거르기).
    const tab = TAB_RE.test(url.searchParams.get("client") || "") ? url.searchParams.get("client") : null;
    // exp = 이 소켓을 연 Access 토큰의 만료(초, Worker가 확인한 값). 지나면 소켓 넘기기는 AUTH_EXPIRED — 편집기가 HTTP로(Access를 다시 거친다).
    const exp = Number(request.headers.get("x-lyra-auth-exp"));
    server.serializeAttachment({ role, id: actor.id, ident: identity, client: tab, ...(Number.isFinite(exp) && exp > 0 ? { exp } : {}),
      ...(presenter ? { session: sid } : { follow: sid }) });
    if (presenter) {
      clearTimeout(this.darkTimers.get(sid)); this.darkTimers.delete(sid);   // 재접속 → "발표 꺼짐" 예약 취소
    }
    // 이 소켓으로 부를 수 있는 도구를 알린다 — 이 알림을 받은 소켓만 소켓 넘기기를 쓴다(설치판·예전 소켓은 HTTP 그대로).
    server.send(JSON.stringify({ type: "hello", ws_tools: [...WS_TOOLS] }));
    const init = this.sessionInit(sid);
    server.send(JSON.stringify({ ...init, live: init.live || presenter }));
    if (presenter && !wasLive) this.liveChanged(sid, server);   // 첫 발표 화면 → 그 세션을 따라가는 편집기에 live
    if (!presenter) {
      server.send(JSON.stringify({ type: "presence", list: this.presenceNow() }));
      server.send(JSON.stringify(this.sessionsMsg()));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // 그 세션의 발표 화면이 붙거나 모두 떨어졌다 → 따라가는 쪽에 live, 편집기 모두에 세션 목록.
  liveChanged(sid, except = null) {
    const init = this.sessionInit(sid);
    if (init.action !== "missing") {
      const s = JSON.stringify(init);
      for (const ws of this.ctx.getWebSockets("viewer")) {
        if ((ws.deserializeAttachment?.()?.follow || DEFAULT_SESSION) !== sid) continue;
        try { ws.send(s); } catch {}
      }
      for (const ws of this.ctx.getWebSockets(`p:${sid}`)) { if (ws !== except) { try { ws.send(s); } catch {} } }
    }
    this.broadcastViewers(this.sessionsMsg());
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

  broadcast(obj, except = null) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(s); } catch {}
    }
  }

  // 소켓으로 온 발표 넘기기·블랙아웃. HTTP와 같은 execute()(역할·읽기 전용 검사 그대로) — 신원은 소켓을 받을 때 Worker가 확인한 것,
  // 역할은 **메시지마다** members 표에서 다시 읽는다(행 읽기 1 · 쓰기 없음 — 하루 한 번 last_seen만). 답 = {type:"tool-result", id, ok, …}.
  async wsTool(ws, att, call) {
    const reply = (o) => { try { ws.send(JSON.stringify({ type: "tool-result", id: call.id, ...o })); } catch {} };
    if (!WS_TOOLS.has(call.name)) return reply({ ok: false, code: "INVALID_INPUT", error: `소켓으로는 ${[...WS_TOOLS].join(", ")}만 부를 수 있습니다` });
    if (att.exp && Date.now() / 1000 > att.exp) return reply({ ok: false, code: "AUTH_EXPIRED", error: "이 연결의 로그인이 만료됐습니다 — HTTP로 다시 보내세요" });
    let actor;
    try { actor = resolveActor(this.db, att.ident ?? null, { via: "ws" }); }
    catch (e) { return reply({ ok: false, code: e instanceof NotMember ? "FORBIDDEN" : (e.code || "ERROR"), error: e.message }); }
    try {
      reply({ ok: true, result: await execute(call.name, call.args, this.ctx_(actor, att.client || null)) });
    } catch (e) {
      reply({ ok: false, code: e.code || "ERROR", error: e.message });
    }
  }

  webSocketMessage(ws, message) {
    // 발표 화면은 따라가기만 한다. 편집기는 접속자 표시·따라갈 세션, 그리고 발표 넘기기(소켓 도구)를 보낸다.
    const att = ws.deserializeAttachment?.() || {};
    const text = typeof message === "string" ? message : new TextDecoder().decode(message);
    const call = readToolCall(text);
    if (call) return this.wsTool(ws, att, call);
    if (att.role === "presenter") return this.relayMediaState(ws, att, text);
    const follow = readFollow(text);
    if (follow !== undefined) {
      // 따라갈 세션 바꾸기(편집기 ▶ 발표 고르기 · 휴대폰 리모컨) → 그 세션 상태를 바로 보낸다.
      ws.serializeAttachment({ ...att, follow });
      try { ws.send(JSON.stringify(this.sessionInit(follow))); } catch {}
      return;
    }
    const p = readPresence(text);
    if (!p) return;
    // who = Worker가 확인한 신원(이메일·봇 이름). 클라이언트가 보낸 값은 쓰지 않는다.
    ws.serializeAttachment({ ...att, presence: { ...p, who: att.id ?? null, at: new Date().toISOString() } });
    this.broadcast({ type: "presence", list: this.presenceNow() });
  }

  // 발표 화면 → 지금 재생 위치(media-state) → 그 세션을 따라가는 편집기·리모컨에만 전한다. 저장하지 않는다(행 읽기·쓰기 0).
  // 발표 화면은 실제로 재생 중일 때만 1초에 한 번, 멈춤·끝남·블랙아웃이면 바뀔 때 + 4.5초에 한 번 보낸다. 넘치면 버린다(mediaLimit).
  relayMediaState(ws, att, text) {
    const m = readMediaState(text);
    if (!m || !this.mediaLimit(ws)) return;
    const sid = att.session || DEFAULT_SESSION;
    const s = JSON.stringify({ ...m, session: sid });
    for (const v of this.ctx.getWebSockets("viewer")) {
      if ((v.deserializeAttachment?.()?.follow || DEFAULT_SESSION) !== sid) continue;
      try { v.send(s); } catch {}
    }
  }

  webSocketClose(ws) {
    const att = ws.deserializeAttachment?.() || {};
    if (att.presence) this.broadcast({ type: "presence", list: this.presenceNow(ws) }, ws);
    if (att.role !== "presenter") return;
    // 새로고침으로 잠깐 끊겼다 다시 붙는 경우를 위해 잠깐 기다린 뒤 그 세션의 "발표 꺼짐"을 알린다.
    const sid = att.session || DEFAULT_SESSION;
    clearTimeout(this.darkTimers.get(sid));
    this.darkTimers.set(sid, setTimeout(() => {
      this.darkTimers.delete(sid);
      if (this.presenterCount(sid) === 0) this.liveChanged(sid);
    }, 1500));
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
