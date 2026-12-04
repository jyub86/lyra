// mcp-core — MCP SDK와 무관한 "도구 목록 · 호출 · 결과 다듬기" (설계 3.7.2, 7.1 ③).
//
// 설치판 stdio 어댑터(adapters/mcp.js, SDK 1.x)와 나중의 클라우드 원격 MCP(Durable Object 안의
// createMcpHandler, SDK v2)가 **같은 함수**를 쓴다. SDK 객체·전송은 여기서 모른다 — 평범한 JSON만
// 주고받으므로 SDK 버전이 갈려도 도구 목록·결과가 똑같다.
//
// 노출 규칙은 도구 정의(access·local·remote)에서 나온다. 여기에 도구별 표를 두지 않는다.
//   surface "stdio"  = 설치판 stdio MCP. 지금 그 런타임에서 쓸 수 있는 도구 전부(예전과 같다).
//   surface "remote" = 클라우드 원격 MCP. 설치판 전용(local) 도구와 remote: false 도구는 빠진다.
// 역할·읽기 전용 모드는 execute()와 **같은 함수**(registry.refusal)로 거른다 — 목록에 보이는 것 =
// 부를 수 있는 것. 원격 MCP의 역할 상한(mcp_max_role)은 actor를 만들 때 mcpActor()로 씌운다.
//
// 런타임 중립: Registry와 access.js만 본다.
import { list, get, execute, refusal } from "./tools/registry.js";
import { annotationsFor, capRole, toActor } from "./tools/access.js";
import { getRuntime } from "./runtime/index.js";

export const SURFACES = ["stdio", "remote"];

// 결과 한도(설계 3.7.5): claude.ai 약 15만 자, Claude Code는 5만 자가 넘으면 파일로 뺀다 → 10만 자.
export const MAX_RESULT_CHARS = 100_000;

const CUT_HINT = "예배 전체가 필요하면 get_service_outline(service_id)으로 장 목록을 먼저 보고, " +
  "필요한 장만 get_slides(service_id, offset·limit 또는 slide_ids)로 나눠 읽으세요.";

// 이 표면(surface)에 내놓는 도구인가(역할과 무관한 부분).
function onSurface(tool, surface, local) {
  if (tool.local && (!local || surface === "remote")) return false;
  if (surface === "remote" && tool.remote === false) return false;
  return true;
}

// 목록용 문맥 — refusal()이 ctx 모양(local·readonly·actor.role)을 본다.
function probeCtx({ role, local, readonly }) {
  return { local, readonly, actor: { role } };
}

// 원격 MCP용 actor — 역할 상한을 씌운다(관리자라도 MCP로는 관리 도구를 못 부른다. 기본 = 편집자).
export function mcpActor({ kind, id, role, client = null, expires_on }, { maxRole = "editor" } = {}) {
  return { kind, id, role: capRole(role, maxRole), via: "mcp", client, ...(expires_on ? { expires_on } : {}) };
}

// tools/list — 이름순 고정(사양 권고: 결정적 순서 → 클라이언트·프롬프트 캐시 적중).
// role은 부르는 쪽 actor의 역할(설치판 = "admin"). 빠뜨리면 아무것도 보이지 않는다(관리자로 새지 않게).
// 반환: [{ name, title, description, inputSchema, annotations }]
export function listTools({ role = null, surface = "stdio", local, readonly } = {}) {
  if (!SURFACES.includes(surface)) throw new Error(`unknown surface: ${surface}`);
  const rt = getRuntime();
  const ctx = probeCtx({ role, local: local ?? !!rt.local, readonly: readonly ?? !!rt.readonly });
  return list()
    .filter((t) => onSurface(t, surface, ctx.local) && !refusal(t, ctx))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: t.input_schema,
      annotations: annotationsFor(t),
    }));
}

// 결과를 텍스트로 — 10만 자가 넘으면 앞부분만 보내고 나눠 읽는 방법을 붙인다(전체 길이 ≤ max).
export function cutText(text, max = MAX_RESULT_CHARS) {
  if (text.length <= max) return text;
  const n = (x) => String(x).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const notice = `\n\n[잘림] 결과가 ${n(text.length)}자라 앞부분만 보냅니다(한도 ${n(max)}자). ${CUT_HINT}`;
  const tail = notice.length < max ? notice : "";   // 한도가 안내문보다 작으면(시험용) 안내 없이 자르기만
  let keep = max - tail.length;
  // 서로게이트 쌍(이모지 등)을 반으로 자르지 않는다.
  const c = text.charCodeAt(keep - 1);
  if (keep > 0 && c >= 0xd800 && c <= 0xdbff) keep -= 1;
  return text.slice(0, keep) + tail;
}

export function formatResult(result, max = MAX_RESULT_CHARS) {
  return cutText(JSON.stringify(result) ?? "null", max);
}

// tools/call — 결과는 MCP CallToolResult 모양의 평범한 객체({ content, isError? }).
// 이 표면에 없는 도구는 "unknown tool"(목록에 없는 것을 부른 것과 같다). 역할·읽기 전용 거절은
// execute()가 하고, 그 이유를 그대로 돌려준다.
export async function callTool(name, args, ctx, { surface = "stdio" } = {}) {
  const tool = get(name);
  if (!tool || !onSurface(tool, surface, !!ctx.local)) {
    return { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true };
  }
  try {
    const result = await execute(name, args ?? {}, { ...ctx, actor: toActor(ctx.actor, { local: !!ctx.local }) });
    return { content: [{ type: "text", text: formatResult(result) }] };
  } catch (e) {
    const extra = e.code === "CONFLICT" ? ` ${JSON.stringify(e.conflict)}` : "";
    const code = e.code ? ` [${e.code}]` : "";
    return { content: [{ type: "text", text: `error${code}: ${e.message}${extra}` }], isError: true };
  }
}
