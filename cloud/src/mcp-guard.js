// 원격 MCP 쓰기의 안전장치(설계 3.7.3 · 3.7.8) — 교회 DO 안에서만 쓴다.
//   · 쓰기 속도 제한: 주체(이메일·봇)마다 분당 60회. 슬라이드 글자에 숨은 지시에 끌려간 LLM이 쓰기를
//     쏟아내도 한 번에 망가지는 양을 묶어 둔다. 메모리에만 둔다 — DO가 쉬었다 깨면 다시 센다(안전망이지 과금 장치가 아니다).
//   · mcp_log: 쓰기 호출만 1행(행 쓰기 1). 인자·결과는 남기지 않는다(사람이 쓴 글이 들어 있다) — 누가·언제·무엇을·성공했나만.
// 읽기 도구·발표 넘기기(live)는 세지도 남기지도 않는다.

export const MCP_LOG_SQL = `
CREATE TABLE IF NOT EXISTS mcp_log (
  at     TEXT NOT NULL,      -- ISO 시각
  actor  TEXT,               -- 이메일 또는 bot:<이름>
  client TEXT,               -- MCP 클라이언트 이름(claude-ai · claude-code …)
  tool   TEXT NOT NULL,
  ok     INTEGER NOT NULL,   -- 1 성공 · 0 실패(거절 포함)
  ms     REAL,
  note   TEXT                -- 실패 이유(코드 + 앞 200자) 또는 service_id
);
`;

export const WRITE_LIMIT = 60;           // 분당
export const LOG_KEEP_DAYS = 90;
const PRUNE_EVERY = 500;                 // 쓰기 500번마다 오래된 줄 정리(지우기도 행 쓰기라 가끔만)

// 미끄러지는 창(최근 windowMs 안의 횟수). take(key) → { ok, remaining } 또는 { ok:false, retry_after(초) }.
export function createRateLimiter({ limit = WRITE_LIMIT, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map();
  return {
    take(key) {
      const t = now();
      const recent = (hits.get(key) || []).filter((x) => t - x < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { ok: false, retry_after: Math.max(1, Math.ceil((recent[0] + windowMs - t) / 1000)) };
      }
      recent.push(t);
      hits.set(key, recent);
      // 오래 안 쓴 주체는 지운다(메모리가 늘지 않게).
      if (hits.size > 200) for (const [k, v] of hits) if (!v.length || t - v[v.length - 1] >= windowMs) hits.delete(k);
      return { ok: true, remaining: limit - recent.length };
    },
  };
}

// db = DO 어댑터. 로그 쓰기가 실패해도 도구 결과는 그대로 돌려준다(감사 로그 때문에 쓰기가 깨지면 안 된다).
export function createMcpGuard({ db, limit = WRITE_LIMIT, now = () => Date.now() } = {}) {
  const limiter = createRateLimiter({ limit, now });
  let writes = 0;
  const iso = () => new Date(now()).toISOString();

  function log({ actor, tool, ok, ms = null, note = null }) {
    try {
      db.run("INSERT INTO mcp_log (at, actor, client, tool, ok, ms, note) VALUES (?,?,?,?,?,?,?)",
        iso(), actor?.id ?? null, actor?.client ?? null, tool, ok ? 1 : 0, ms == null ? null : Math.round(ms * 10) / 10,
        note == null ? null : String(note).slice(0, 240));
      if (++writes % PRUNE_EVERY === 0) {
        db.run("DELETE FROM mcp_log WHERE at < ?", new Date(now() - LOG_KEEP_DAYS * 86400_000).toISOString());
      }
    } catch (e) {
      console.error("[mcp_log]", e?.message || e);
    }
  }

  return {
    // 쓰기 호출 전에 — 넘쳤으면 MCP 결과(isError)를 돌려준다. 첫 거절만 로그에 남긴다(거절이 로그를 채우지 않게).
    before(actor, tool) {
      const r = limiter.take(actor?.id ?? "anonymous");
      if (r.ok) return null;
      if (!this._noted?.has(actor?.id)) {
        (this._noted ??= new Set()).add(actor?.id);
        log({ actor, tool, ok: false, note: `RATE_LIMITED (분당 ${limit}회)` });
      }
      return {
        content: [{ type: "text", text: `error [RATE_LIMITED]: 쓰기가 너무 잦습니다(분당 ${limit}회까지). ${r.retry_after}초 뒤 다시 하세요.` }],
        isError: true,
      };
    },
    after(actor, tool, result, ms, args = {}) {
      this._noted?.delete(actor?.id);
      const text = result?.content?.[0]?.text ?? "";
      const ok = !result?.isError;
      const note = ok ? (args?.service_id ? `service_id=${args.service_id}` : null) : text.replace(/^error\s*/, "").slice(0, 200);
      log({ actor, tool, ok, ms, note });
    },
  };
}

// 관리자가 최근 줄을 본다(편집기·HTTP). 인자·결과는 원래 없다.
export function readMcpLog(db, { limit = 100, actor = null } = {}) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = actor
    ? db.all("SELECT at, actor, client, tool, ok, ms, note FROM mcp_log WHERE actor = ? ORDER BY rowid DESC LIMIT ?", String(actor), n)
    : db.all("SELECT at, actor, client, tool, ok, ms, note FROM mcp_log ORDER BY rowid DESC LIMIT ?", n);
  return { entries: rows, limit_per_minute: WRITE_LIMIT, keep_days: LOG_KEEP_DAYS };
}
