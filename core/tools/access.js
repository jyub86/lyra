// 누가(actor) 어떤 도구(access)를 부를 수 있나 — 역할 검사·annotations·updated_by를 한 곳에서.
// (설계 3.7.3·3.7.4·7.1 ①②) 어댑터마다 따로 하지 않는다 — Registry의 execute()와 mcp-core가 이것만 본다.
// 런타임 중립: 아무것도 import하지 않는다(클라우드 DO에서도 그대로 쓴다).

// ── 도구의 access ────────────────────────────────────────────────────────────
//   read    읽기만 한다(DB를 바꾸지 않는다)
//   add     새로 만든다(예배·슬라이드·템플릿 추가) — 남의 것을 지우거나 덮어쓰지 않는다
//   change  고치거나 지운다(파괴형)
//   admin   관리(예배·템플릿·찬양 삭제, 기본 템플릿 초기화) — MCP에는 기본으로 내놓지 않는다
//   local   설치판 전용(서버 경로·네이티브 도우미·OS) — 클라우드에서는 빠진다
export const ACCESS = ["read", "add", "change", "admin", "local"];

// ── 역할 ─────────────────────────────────────────────────────────────────────
//   reviewer    검토자 — 읽기만
//   automation  자동화(토요일 주보 봇) — 읽기 + 추가·수정형 쓰기. 관리 도구 불가
//   editor      편집자 — 읽기 + 추가·수정형 쓰기
//   admin       관리자 — 전부
// 순위는 MCP 역할 상한(mcp_max_role)을 적용할 때 쓴다(더 낮은 쪽을 고른다).
export const ROLES = ["reviewer", "automation", "editor", "admin"];
const RANK = Object.fromEntries(ROLES.map((r, i) => [r, i]));

// access → 필요한 최소 역할.
const NEEDS = { read: "reviewer", add: "automation", change: "automation", admin: "admin", local: "admin" };

export function requiredRole(access) {
  return NEEDS[access] ?? "admin";
}

export function roleAllows(role, access) {
  if (!(role in RANK)) return false;
  return RANK[role] >= RANK[requiredRole(access)];
}

// role이 min 이상인가(도구의 min_role — registry.refusal).
export function roleAtLeast(role, min) {
  return role in RANK && min in RANK && RANK[role] >= RANK[min];
}

// 두 역할 중 낮은 쪽 — MCP 역할 상한(설계 3.7.3: 관리자라도 MCP로는 관리 도구를 못 부른다).
export function capRole(role, max = "editor") {
  if (!(role in RANK)) return null;
  if (!(max in RANK)) return role;
  return RANK[role] <= RANK[max] ? role : max;
}

// ── actor ────────────────────────────────────────────────────────────────────
// ctx.actor = { kind, id, role, via, client }
//   kind   "local"(설치판: 편집기 탭·CLI·stdio MCP) | "user"(로그인 이메일) | "bot"(서비스 토큰) | "anonymous"
//   id     local이면 예전 updated_by 값 그대로("tab:<탭id>"·"cli"·"mcp"·"http"), user면 이메일, bot이면 "bot:<이름>"
//   role   위 ROLES 중 하나(local은 admin — 그 컴퓨터를 쥔 사람이다)
//   via    "http" | "cli" | "mcp" | null
//   client MCP 클라이언트 이름(clientInfo.name) 등
export function localActor(id = null, via = null, client = null) {
  return { kind: "local", id, role: "admin", via, client };
}

const ANONYMOUS = Object.freeze({ kind: "anonymous", id: null, role: null, via: null, client: null });

// 예전 호출(문자열 actor)·빈 값까지 받아 actor 객체로 맞춘다.
//   문자열 → 설치판 actor(id = 그 문자열). 예전 테스트·도우미가 "cli"·"tab:…"을 넘기던 경로.
//   없음  → 로컬 런타임이면 설치판 actor, 아니면 익명(아무 도구도 못 부른다 — 클라우드에서 실수로
//           actor 없이 부르면 관리자가 되는 일이 없게).
export function toActor(a, { local = true } = {}) {
  if (a && typeof a === "object") {
    return {
      kind: a.kind ?? "local",
      id: a.id ?? null,
      role: a.role ?? (a.kind === "local" || a.kind == null ? "admin" : null),
      via: a.via ?? null,
      client: a.client ?? null,
      ...(a.expires_on ? { expires_on: a.expires_on } : {}),   // 서비스 토큰 등록 만료일(whoami가 미리 알린다)
    };
  }
  if (typeof a === "string" && a) return localActor(a);
  return local ? localActor() : { ...ANONYMOUS };
}

// updated_by에 남길 글자. 설치판은 예전 값 그대로(실행 취소가 "tab:<id>"로 내 변경을 찾는다).
// 클라우드에서 MCP로 고치면 "kim@church.kr (claude-ai)"처럼 경로를 남긴다(설계 3.7.3).
export function actorLabel(a) {
  if (a == null) return null;
  if (typeof a === "string") return a;
  if (a.kind === "local") return a.id ?? null;
  if (!a.id) return null;
  return a.via === "mcp" ? `${a.id} (${a.client || "MCP"})` : a.id;
}

// 만든 사람으로 남길 글자(services.created_by) — 경로·클라이언트를 빼고 주체만(같은 봇이 다른 클라이언트로 와도 같다).
//   local → 예전 updated_by 값("cli"·"tab:…"·"mcp"), user → 이메일, bot → "bot:<이름>"
export function actorKey(a) {
  if (a == null) return null;
  if (typeof a === "string") return a || null;
  return a.id ?? null;
}

// 자동화 역할은 **자기가 만든 예배**에서만 지운다(설계 3.7.3 — 주보 봇이 사람이 만든 예배의 장을 지우지 않게).
// 다른 역할은 그대로 통과. created_by가 없는 예배(예전·이전한 예배)도 자동화에게는 남의 것이다.
export function assertOwnsService(db, actor, serviceId, what = "장을 지울") {
  if (!actor || typeof actor !== "object" || actor.role !== "automation") return;
  const row = db.get("SELECT created_by FROM services WHERE id = ?", serviceId);
  if (row && row.created_by && row.created_by === actorKey(actor)) return;
  throw Object.assign(new Error(`자동화 역할은 자기가 만든 예배에서만 ${what} 수 있습니다(예배 ${serviceId})`), { code: "FORBIDDEN" });
}

// ── annotations (MCP) ────────────────────────────────────────────────────────
// 사양상 **믿을 수 없는 힌트**다 — 진짜 차단은 execute()의 역할 검사가 한다. 클라이언트는 이걸로
// "읽기 전용 / 승인 필요"를 표시한다. 도구 정의에 수기로 적지 않고 access에서 만든다.
export function annotationsFor(tool) {
  const base = { title: tool.title, openWorldHint: false };
  let a;
  if (tool.read) a = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
  else if (tool.live) a = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };   // 발표 화면만 움직인다
  else if (tool.access === "add") a = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
  else if (tool.access === "change") a = { readOnlyHint: false, destructiveHint: true, idempotentHint: tool.name.startsWith("set_") };
  else a = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };   // admin · 쓰는 local
  return { ...base, ...a, ...(tool.annotations || {}) };
}
