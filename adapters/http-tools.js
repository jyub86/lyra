// HTTP 도구 경로 — 런타임 중립 부분(설치판 Bun 서버와 클라우드 Durable Object가 같이 쓴다).
//   GET  /api/tools            → 도구 스키마 목록
//   GET  /api/tools/:name      → 읽기 도구만(쿼리 문자열을 JSON으로 풀어 인자로)
//   POST /api/tools/:name      → 모든 도구(JSON 본문)
// 모두 registry.execute 한 곳을 지난다 — 역할·읽기 전용 검사도 거기서 한다(어댑터에 도구별 표 없음).
// 멀티파트 특례(업로드·가져오기·내보내기)는 런타임마다 다르므로 여기 없다(adapters/http.js = 설치판).
import { schemas, get, execute } from "../core/tools/registry.js";

// 도구 오류 → HTTP 상태. CONFLICT(낡은 base_rev)는 409로, 편집기가 다시 불러오고 안내한다.
export const STATUS = { INVALID_INPUT: 400, FORBIDDEN: 403, READONLY: 403, NOT_FOUND: 404, CONFLICT: 409, LOCAL_ONLY: 501 };

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function errorJson(e, fallback = 500) {
  return json({ error: e.message, code: e.code, errors: e.errors, conflict: e.conflict }, STATUS[e.code] || fallback);
}

// Query params are strings; try JSON for each (numbers/booleans), else keep string.
export function parseQuery(params) {
  const out = {};
  for (const [k, v] of params) {
    try { out[k] = JSON.parse(v); } catch { out[k] = v; }
  }
  return out;
}

// /api/tools 와 /api/tools/:name 만 처리한다. 해당 경로가 아니면 null.
// makeCtx = () => ctx (registry.makeCtx 결과 — actor·origin을 담는다).
export async function handleToolRoute(req, url, makeCtx) {
  if (url.pathname === "/api/tools" && req.method === "GET") return json(schemas());

  const m = url.pathname.match(/^\/api\/tools\/([A-Za-z0-9_]+)$/);
  if (!m) return null;

  const name = m[1];
  const tool = get(name);
  if (!tool) return json({ error: `unknown tool: ${name}` }, 404);

  let args = {};
  if (req.method === "GET") {
    if (!tool.read) return json({ error: `${name} is a write tool; use POST` }, 405);
    args = parseQuery(url.searchParams);
  } else if (req.method === "POST") {
    args = await req.json().catch(() => ({}));
  } else {
    return json({ error: "method not allowed" }, 405);
  }

  try {
    return json(await execute(name, args, makeCtx()));
  } catch (e) {
    return errorJson(e);
  }
}
