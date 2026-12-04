// 공개 보기 링크(/v/<토큰>) — 로그인 없이 예배 하나를 "보기만" 하는 주소. DO 쪽.
//
//   편집자가 예배마다 만든다(create_view_link — cloud.tools.js). 토큰은 32바이트 난수(base64url 43자)이고
//   **sha256만 저장**한다(토큰 자체는 만들 때 한 번만 보여 준다). 취소(revoked_at)·만료(expires_at)는 다음 요청부터 바로 듣는다.
//
//   Worker(worker.js)가 /v/<토큰>/data · /v/<토큰>/m/<이름> 요청마다 토큰의 sha256을 들고 이 DO에 묻는다
//   (x-lyra-view 내부 헤더 — 밖에서 같은 이름으로 와도 Worker가 지운다). DO는 원래 토큰을 보지 않는다.
//     data  → 숨긴 장을 뺀 슬라이드(배경·요소·전환)와 예배 이름·날짜·테마만. 편집자 이메일(updated_by)·rev·트랙은 뺀다.
//     media → 그 링크의 예배가 (숨기지 않은 장에서) 쓰는 파일만 허용 — 링크가 나머지 미디어를 열지 않는다.
//
//   사용량 한도(무료 플랜 하루 요청 10만을 링크 하나가 다 쓰지 않게): 링크마다 하루 LYRA_VIEW_DAILY_LIMIT(기본 10,000),
//   모든 링크 합계 하루 LYRA_VIEW_DAILY_TOTAL(기본 30,000). "하루" = UTC 날짜(무료 한도가 00:00 UTC = 09:00 KST에 초기화).
//   세는 건 메모리, 저장은 FLUSH_EVERY번마다 한 번(행 쓰기를 아끼려고 — DO가 메모리에서 내려가면 그 사이 몇 번은 덜 센다).
//
//   나중에 "발표 중인 장 따라가기"를 붙이려면: 발표 상태(present_state)의 service_id가 이 링크의 예배와 같을 때만
//   index를 알려 주는 끝점(/_view/live)을 더하면 된다 — 지금은 보는 사람이 각자 넘긴다(오너 결정).
import { get as getTool } from "../../core/tools/registry.js";
import { collectAssetUrls } from "../../core/lib/asset-refs.js";

export const VIEW_SQL = `
CREATE TABLE IF NOT EXISTS view_links (
  id          TEXT PRIMARY KEY,
  token_hash  TEXT NOT NULL UNIQUE,   -- sha256(토큰) hex — 토큰 자체는 저장하지 않는다
  hint        TEXT NOT NULL,          -- 토큰 끝 4자(목록에서 어느 링크인지 알아보는 용도)
  service_id  TEXT NOT NULL,
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  revoked_at  TEXT,
  revoked_by  TEXT,
  hits        INTEGER NOT NULL DEFAULT 0,   -- 지금까지 요청 수(대략 — FLUSH_EVERY 단위로 저장)
  day         TEXT,                         -- day_hits가 센 날(UTC)
  day_hits    INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_view_links_service ON view_links(service_id, created_at);
`;

export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const HASH_RE = /^[0-9a-f]{64}$/;
export const MEDIA_NAME = /^[0-9a-f]{64}\.[a-z0-9]{1,10}$/;
export const DEFAULT_DAYS = 14;
export const MAX_DAYS = 365;
export const FLUSH_EVERY = 25;
const CACHE_MS = 60_000;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const hashToken = async (t) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(t))));
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));   // 256비트 → 43자

const KST = 9 * 3600_000;
export const kstDate = (now = new Date()) => new Date(now.getTime() + KST).toISOString().slice(0, 10);
const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);
// YYYY-MM-DD(KST)의 그날 끝 + plusDays
const endOfKstDay = (ymd, plusDays = 0) => new Date(Date.parse(`${ymd}T23:59:59+09:00`) + plusDays * 86400_000);
const isYmd = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** 기본 만료: 예배일 + 14일(그날 끝, KST). 이미 지난 예배면 오늘부터 14일. 아주 먼 예배라도 오늘 + 365일을 넘지 않는다. */
export function defaultExpiry(serviceDate, now = new Date()) {
  const fromToday = endOfKstDay(kstDate(now), DEFAULT_DAYS);
  const fromService = isYmd(serviceDate) ? endOfKstDay(serviceDate, DEFAULT_DAYS) : null;
  const at = fromService && fromService > fromToday ? fromService : fromToday;
  const cap = endOfKstDay(kstDate(now), MAX_DAYS);
  return (at > cap ? cap : at).toISOString();
}

/**
 * 편집자가 고른 만료 → ISO. 오늘 ~ 오늘+365일만.
 *   "YYYY-MM-DD"            = 그날 끝까지(KST 23:59:59)
 *   "YYYY-MM-DDTHH:MM(:SS)+09:00" / "…Z" = 그 시각까지(예: 예배가 끝나는 시각). 시간대를 꼭 적는다(모호하지 않게).
 */
export function expiryFromDate(when, now = new Date()) {
  const bad = (m) => Object.assign(new Error(m), { code: "INVALID_INPUT" });
  let at;
  if (isYmd(when)) at = endOfKstDay(when);
  else if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(when) && !Number.isNaN(Date.parse(when))) at = new Date(Date.parse(when));
  else throw bad("만료는 YYYY-MM-DD(그날 끝까지) 또는 시간대가 있는 시각(예: 2026-12-06T13:00+09:00)이어야 합니다");
  if (at.getTime() <= now.getTime()) throw bad("만료가 이미 지났습니다");
  if (at > endOfKstDay(kstDate(now), MAX_DAYS)) throw bad(`만료는 오늘부터 ${MAX_DAYS}일 안이어야 합니다`);
  return at.toISOString();
}

export function linkState(row, now = new Date()) {
  if (row.revoked_at) return "revoked";
  if (row.expires_at <= now.toISOString()) return "expired";
  return "active";
}

// 목록·결과로 내보내는 모양(토큰·해시는 없다).
export function publicRow(row, now = new Date()) {
  return {
    id: row.id, service_id: row.service_id, hint: row.hint, created_by: row.created_by, created_at: row.created_at,
    expires_at: row.expires_at, revoked_at: row.revoked_at, revoked_by: row.revoked_by,
    hits: row.hits, last_seen_at: row.last_seen_at, state: linkState(row, now),
  };
}

const notFound = () => Object.assign(new Error("링크가 없습니다"), { code: "NOT_FOUND" });

export function createViewLinkRow(db, { service_id, expires_on, actor, now = new Date() }, token, tokenHash) {
  const svc = db.get("SELECT id, date FROM services WHERE id = ?", String(service_id || ""));
  if (!svc) throw Object.assign(new Error(`없는 예배입니다: ${service_id}`), { code: "NOT_FOUND" });
  const expires_at = expires_on ? expiryFromDate(expires_on, now) : defaultExpiry(svc.date, now);
  const id = "vl_" + hex(crypto.getRandomValues(new Uint8Array(8)));
  db.run("INSERT INTO view_links (id, token_hash, hint, service_id, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?)",
    id, tokenHash, token.slice(-4), svc.id, actor?.id ?? null, now.toISOString(), expires_at);
  return db.get("SELECT * FROM view_links WHERE id = ?", id);
}

export function listViewLinks(db, { service_id = null, now = new Date() } = {}) {
  const rows = service_id
    ? db.all("SELECT * FROM view_links WHERE service_id = ? ORDER BY created_at DESC LIMIT 200", String(service_id))
    : db.all("SELECT * FROM view_links ORDER BY created_at DESC LIMIT 200");
  return rows.map((r) => publicRow(r, now));
}

export function updateViewLink(db, { link_id, expires_on, now = new Date() }) {
  const row = db.get("SELECT * FROM view_links WHERE id = ?", String(link_id || ""));
  if (!row) throw notFound();
  if (row.revoked_at) throw Object.assign(new Error("취소한 링크는 되살릴 수 없습니다 — 새로 만드세요"), { code: "INVALID_INPUT" });
  db.run("UPDATE view_links SET expires_at = ? WHERE id = ?", expiryFromDate(expires_on, now), row.id);
  return publicRow(db.get("SELECT * FROM view_links WHERE id = ?", row.id), now);
}

export function revokeViewLink(db, { link_id, actor, now = new Date() }) {
  const row = db.get("SELECT * FROM view_links WHERE id = ?", String(link_id || ""));
  if (!row) throw notFound();
  if (!row.revoked_at) db.run("UPDATE view_links SET revoked_at = ?, revoked_by = ? WHERE id = ?", now.toISOString(), actor?.id ?? null, row.id);
  return publicRow(db.get("SELECT * FROM view_links WHERE id = ?", row.id), now);
}

// ── 보는 사람 쪽(Worker → DO) ─────────────────────────────────────────────────────────

// 보는 사람에게 줄 예배: 숨긴 장 빼고, 그릴 때 필요한 것만.
export function viewPayload(db, serviceId) {
  const svc = getTool("get_service").handler({ service_id: serviceId }, { db });
  const slides = (svc.slides || []).filter((s) => !s.hidden).map((s) => ({
    id: s.id, background: s.background ?? null, elements: s.elements || [], transition: s.transition ?? null,
  }));
  const names = new Set();
  for (const u of collectAssetUrls(slides)) {
    const m = /^\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/.exec(u.split(/[?#]/)[0]);
    if (m) names.add(m[1]);
  }
  return {
    payload: {
      title: svc.title, date: svc.date, worship_part: svc.worship_part,
      theme_id: svc.theme_id, theme_overrides: svc.theme_overrides ?? null, transition: svc.transition || "none",
      slides,
    },
    names,
  };
}

/**
 * 보는 사람 요청을 판단하는 객체(DO마다 하나). 링크·예배 목록을 60초 캐시하고, 내용이 바뀌면(changed) 비운다.
 * env: { LYRA_VIEW_DAILY_LIMIT, LYRA_VIEW_DAILY_TOTAL }
 */
export function createViewer({ db, env = {}, now = () => new Date() }) {
  const perLink = Math.max(1, Number(env.LYRA_VIEW_DAILY_LIMIT) || 10_000);
  const total = Math.max(1, Number(env.LYRA_VIEW_DAILY_TOTAL) || 30_000);
  const cache = new Map();          // token_hash → { row, payload, names, at }
  const counts = new Map();         // link id → { day, n, pending }
  let sum = null;                   // { day, n, pending } — 모든 링크 합계

  const metaGet = (k) => { try { return db.get("SELECT v FROM do_meta WHERE k = ?", k)?.v ?? null; } catch { return null; } };
  const metaSet = (k, v) => db.run("INSERT INTO do_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);

  function loadSum(day) {
    if (sum?.day === day) return sum;
    let saved = null;
    try { saved = JSON.parse(metaGet("view_day") || "null"); } catch {}
    sum = { day, n: saved?.day === day ? saved.n : 0, pending: 0 };
    return sum;
  }
  function loadCount(row, day) {
    let c = counts.get(row.id);
    if (!c || c.day !== day) {
      c = { day, n: row.day === day ? row.day_hits : 0, pending: 0 };
      counts.set(row.id, c);
    }
    return c;
  }
  function flush(row, c, s, at, force = false) {
    if (force || c.pending >= FLUSH_EVERY) {
      db.run("UPDATE view_links SET hits = hits + ?, day = ?, day_hits = ?, last_seen_at = ? WHERE id = ?", c.pending, c.day, c.n, at, row.id);
      c.pending = 0;
    }
    if (force || s.pending >= FLUSH_EVERY) {
      metaSet("view_day", JSON.stringify({ day: s.day, n: s.n }));
      s.pending = 0;
    }
  }

  // → { ok, status, code, error?, entry? }
  function admit(tokenHash) {
    if (!HASH_RE.test(String(tokenHash || ""))) return { ok: false, status: 404, code: "NOT_FOUND", error: "링크가 없습니다" };
    const t = now();
    let entry = cache.get(tokenHash);
    if (!entry || t.getTime() - entry.at > CACHE_MS) {
      const row = db.get("SELECT * FROM view_links WHERE token_hash = ?", tokenHash);
      if (!row) { cache.delete(tokenHash); return { ok: false, status: 404, code: "NOT_FOUND", error: "링크가 없습니다" }; }
      entry = { row, at: t.getTime(), payload: null, names: null };
      cache.set(tokenHash, entry);
    }
    const st = linkState(entry.row, t);
    if (st === "revoked") return { ok: false, status: 410, code: "REVOKED", error: "이 링크는 취소됐습니다" };
    if (st === "expired") return { ok: false, status: 410, code: "EXPIRED", error: "이 링크는 기간이 끝났습니다" };
    if (!entry.payload) {
      if (!db.get("SELECT 1 AS x FROM services WHERE id = ?", entry.row.service_id)) {
        return { ok: false, status: 404, code: "NOT_FOUND", error: "예배가 없습니다(지워졌습니다)" };
      }
      const v = viewPayload(db, entry.row.service_id);
      entry.payload = v.payload;
      entry.names = v.names;
    }
    // 사용량
    const day = utcDay(t);
    const s = loadSum(day);
    const c = loadCount(entry.row, day);
    if (c.n >= perLink) return { ok: false, status: 429, code: "RATE_LIMITED", error: "이 링크의 오늘 사용량이 다 찼습니다(09:00에 초기화)", retry_after: retryAfter(t) };
    if (s.n >= total) return { ok: false, status: 429, code: "RATE_LIMITED", error: "보기 링크 전체의 오늘 사용량이 다 찼습니다(09:00에 초기화)", retry_after: retryAfter(t) };
    c.n++; c.pending++; s.n++; s.pending++;
    flush(entry.row, c, s, t.toISOString());
    return { ok: true, entry };
  }

  return {
    data(tokenHash) {
      const a = admit(tokenHash);
      if (!a.ok) return a;
      return { ok: true, status: 200, body: { ...a.entry.payload, expires_at: a.entry.row.expires_at } };
    },
    media(tokenHash, name) {
      if (!MEDIA_NAME.test(String(name || ""))) return { ok: false, status: 404, code: "NOT_FOUND", error: "파일이 없습니다" };
      const a = admit(tokenHash);
      if (!a.ok) return a;
      if (!a.entry.names.has(name)) return { ok: false, status: 404, code: "NOT_FOUND", error: "이 예배의 파일이 아닙니다" };
      return { ok: true, status: 200, body: { ok: true } };
    },
    // 내용이 바뀌거나 링크를 고치면 바로 — 다음 요청이 새로 읽는다(취소가 즉시 듣는다).
    invalidate() { cache.clear(); },
    flushAll() {
      const t = now().toISOString();
      for (const [id, c] of counts) {
        if (!c.pending) continue;
        db.run("UPDATE view_links SET hits = hits + ?, day = ?, day_hits = ?, last_seen_at = ? WHERE id = ?", c.pending, c.day, c.n, t, id);
        c.pending = 0;
      }
      if (sum?.pending) { metaSet("view_day", JSON.stringify({ day: sum.day, n: sum.n })); sum.pending = 0; }
    },
    limits: { perLink, total },
  };
}

// 다음 00:00 UTC까지 초
function retryAfter(t) {
  const next = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - t.getTime()) / 1000));
}
