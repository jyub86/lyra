// 올린 파일 보관함(클라우드 전용) — 이미 올린 영상·음원·이미지를 보고 다시 쓴다(2026-12-28 오너 요청).
//
//   list_media  편집기 "올린 파일" 창 · 사운드 탭/영상 속성의 "보관" 글자 — 종류·찾기·쪽 넘김 · 쓰는 곳 · 보관(남은 날)
//   use_media   고르기 = 다시 쓰기. 파일이 R2에 정말 있는지 보고, 마지막으로 쓴 날(last_used_on)을 오늘로 올린다.
//
// "어느 예배가 쓰나" = media_usage 색인(예배 × 파일 × 쓰는 자리). 창을 열 때마다 모든 장의 JSON을 훑지 않는다(무료 플랜 CPU 10ms):
//   · 장·예배가 바뀌면 SQLite 트리거가 그 예배의 media_usage_state.dirty = 1(이미 1이면 쓰기 0) — 모든 쓰기 길(편집기·MCP·sync)을 잡는다.
//   · list_media가 dirty인(또는 아직 안 본) 예배만 다시 훑는다. 한 번에 장 BUDGET개까지 — 남으면 다음 호출이 이어 한다(pending).
//   · 바뀐 줄만 쓴다(같으면 쓰기 0, 상태 행 1).
// 보관 규칙은 core/lib/media-retention.js 한 곳(화면 글자와 나중의 정리 작업이 같은 함수).
// PPT 라이브러리 그림(pin_reason 'library', 약 9,700장)은 목록에 넣지 않는다. 대표 프레임(posters/)은 media 행이 아니다.
//
// 표·트리거는 모두 IF NOT EXISTS로 더하기만 한다 — 예전 Worker로 되돌려도 그 Worker는 이 표를 모르고, 트리거는 남은 표만 건드린다(무해).
import { retentionOf, kstDay, isValidDay } from "../../core/lib/media-retention.js";
import { mediaKeyOf, mediaUrl, posterUrl } from "./uploads.js";

export const MEDIA_LIB_SQL = `
CREATE TABLE IF NOT EXISTS media_usage (
  service_id TEXT NOT NULL,
  key        TEXT NOT NULL,           -- media.key '<sha256>.<ext>'
  role       TEXT NOT NULL,           -- track | background | video | image | theme | other
  label      TEXT,                    -- 트랙 이름 등(이름 없는 옛 파일을 알아보게)
  PRIMARY KEY (service_id, key, role)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_media_usage_key ON media_usage(key);
CREATE TABLE IF NOT EXISTS media_usage_state (
  service_id TEXT PRIMARY KEY,
  indexed_at TEXT NOT NULL,
  dirty      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_media_list ON media(kind, uploaded_at) WHERE pin_reason IS NULL;
CREATE TRIGGER IF NOT EXISTS media_usage_slide_ins AFTER INSERT ON slides BEGIN
  UPDATE media_usage_state SET dirty = 1 WHERE service_id = NEW.service_id AND dirty = 0;
END;
CREATE TRIGGER IF NOT EXISTS media_usage_slide_del AFTER DELETE ON slides BEGIN
  UPDATE media_usage_state SET dirty = 1 WHERE service_id = OLD.service_id AND dirty = 0;
END;
CREATE TRIGGER IF NOT EXISTS media_usage_slide_upd AFTER UPDATE OF background, elements, service_id ON slides BEGIN
  UPDATE media_usage_state SET dirty = 1 WHERE service_id IN (OLD.service_id, NEW.service_id) AND dirty = 0;
END;
CREATE TRIGGER IF NOT EXISTS media_usage_service_upd AFTER UPDATE OF tracks, theme_overrides ON services BEGIN
  UPDATE media_usage_state SET dirty = 1 WHERE service_id = NEW.id AND dirty = 0;
END;
`;

export const MEDIA_TOOL_NAMES = new Set(["list_media", "use_media", "media_cleanup_report"]);
export const LIST_BUDGET = 100;      // 목록을 함께 주는 호출의 몫(목록·수 세기에도 CPU가 든다)
export const BUDGET = 250;           // 한 번에 다시 훑을 장 수 — 스테이징 실측(운영 모양 29예배·3,770장): 600장 = DO CPU 8~15ms → 250장으로(요청당 10ms 아래). 편집기가 남은 것을 이어 센다
export const PAGE = 40;
const KEY_RE = /\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})/g;
const KINDS = new Set(["video", "audio", "image"]);

/**
 * 되돌리기·되살리기(기록 · 스냅샷)가 다시 가져오는 장·예배 안에서 **이미 지워진**(status deleted) 파일 — 편집기가 "파일이 지워졌습니다"를 보인다.
 * 기록·스냅샷 속 주소는 "쓰는 곳"으로 치지 않는다(치면 4주가 90일로 늘어난다 — 오너 결정) → 되돌린 자리에 지워진 파일이 있을 수 있다.
 */
export function deletedMediaIn(db, ...values) {
  const keys = new Set();
  for (const v of values) for (const k of keysIn(typeof v === "string" ? v : JSON.stringify(v ?? null))) keys.add(k);
  if (!keys.size) return [];
  return db.all("SELECT key, kind, name FROM media WHERE status = 'deleted' AND key IN (SELECT value FROM json_each(?)) ORDER BY key", JSON.stringify([...keys]))
    .map((r) => ({ url: mediaUrl(r.key), kind: r.kind, name: r.name ?? null }));
}

export function migrateMediaLibrary(db) {
  db.exec(MEDIA_LIB_SQL);
}

const keysIn = (text) => {
  const out = new Set();
  if (!text) return out;
  for (const m of String(text).matchAll(KEY_RE)) out.add(m[1]);
  return out;
};
const parse = (s, d) => { try { return JSON.parse(s); } catch { return d; } };

// 한 예배가 지금 쓰는 파일 — Map("<key>\u0000<role>" → label)
function serviceRefs(db, s) {
  const want = new Map();
  const put = (key, role, label = null) => { const k = `${key}\u0000${role}`; if (!want.has(k) || (label && !want.get(k))) want.set(k, label); };
  for (const t of parse(s.tracks || "[]", []) || []) {
    for (const key of keysIn(t?.url)) put(key, "track", typeof t?.name === "string" ? t.name.slice(0, 80) : null);
  }
  for (const key of keysIn(s.theme_overrides)) put(key, "theme");
  const slides = db.all("SELECT background, elements FROM slides WHERE service_id = ?", s.id);
  for (const sl of slides) {
    for (const key of keysIn(sl.background)) put(key, "background");
    const inEls = keysIn(sl.elements);
    if (!inEls.size) continue;
    // 어떤 요소가 쓰나(영상 요소 · 이미지 요소) — 찾은 장만 JSON을 푼다
    const els = parse(sl.elements, []);
    const seen = new Set();
    for (const el of Array.isArray(els) ? els : []) {
      for (const key of keysIn(JSON.stringify(el))) {
        put(key, el?.type === "video" ? "video" : el?.type === "image" ? "image" : "other");
        seen.add(key);
      }
    }
    for (const key of inEls) if (!seen.has(key)) put(key, "other");
  }
  return { want, slides: slides.length };
}

// PPT 라이브러리 그림(핀)은 색인하지 않는다 — 목록에 안 나오고 보관 규칙 밖이다. 운영 예배는 장마다 라이브러리 그림이라 색인 줄의 96%가
// 이것이었고, 처음 셀 때 DO CPU가 요청당 10ms를 넘었다(스테이징 실측 12~33ms). 예배마다 한 번(json_each 한 칸)으로 거른다.
// 라이브러리 항목을 지워 핀이 풀리면 library.js가 색인을 다시 세게 표시한다.
function dropLibrary(db, want) {
  if (!want.size) return;
  const keys = [...new Set([...want.keys()].map((k) => k.split("\u0000")[0]))];
  const lib = new Set(db.all("SELECT key FROM media WHERE key IN (SELECT value FROM json_each(?)) AND pin_reason = 'library'", JSON.stringify(keys)).map((r) => r.key));
  if (!lib.size) return;
  for (const k of [...want.keys()]) if (lib.has(k.split("\u0000")[0])) want.delete(k);
}

/**
 * 처음 훑는 예배가 쓰는 파일의 "마지막으로 쓴 날" — 예배 날짜와 그 예배를 마지막으로 고친 날(updated_at, KST) 중 늦은 쪽, 오늘을 넘지 않게.
 * 예배 날짜만 쓰면 오늘 만든 과거 날짜 예배(스냅샷 되살리기 · 복제 · 가져오기 · 지난 날짜로 만들기)의 파일이 실제보다 이르게 잡힌다.
 * 형식이 틀린 날짜("2026-1-5" 등)는 쓰지 않는다(글자 비교가 어긋난다).
 */
export function firstSeenDay(s, today) {
  let d = null;
  if (isValidDay(s.date)) d = s.date;
  const t = Date.parse(s.updated_at || "");
  if (Number.isFinite(t)) { const u = kstDay(new Date(t)); if (!d || u > d) d = u; }
  return !d || d > today ? today : d;
}

const bumpUsed = (db, key, day) =>
  db.run("UPDATE media SET last_used_on = ? WHERE key = ? AND (last_used_on IS NULL OR last_used_on < ?)", day, key, day);

/**
 * 서버 안에서 저장소에 넣은 파일(storage.put → onPut — upload_media 등)의 media 행. 같은 파일이 이미 있으면(지워진 것을 되살린 것 포함)
 * = 오늘 쓴 것: active · 지우는 날 비움 · 마지막으로 쓴 날 오늘(예전 사용일 그대로면 되살린 파일이 다음 밤 다시 지울 차례가 됐다).
 */
export function recordPutMedia(db, key, kind, { size, name, verified } = {}, nowMs = Date.now()) {
  if (!/^[0-9a-f]{64}\.[a-z0-9]{1,10}$/.test(key)) return;   // 내용 주소가 아닌 이름(예전 ULID)은 표에 넣지 않는다
  db.run("INSERT INTO media (key, kind, name, bytes, verified, uploaded_at, last_used_on) VALUES (?,?,?,?,?,?,?) " +
    "ON CONFLICT(key) DO UPDATE SET status = 'active', deleted_at = NULL, delete_on = NULL, " +
    "last_used_on = CASE WHEN media.last_used_on IS NULL OR media.last_used_on < excluded.last_used_on THEN excluded.last_used_on ELSE media.last_used_on END",
    key, kind, name ?? null, size ?? 0, verified || "client", new Date(nowMs).toISOString(), kstDay(nowMs));
}

const KEY_IN_TEXT = /\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})/g;
/**
 * 예배를 발표했다 = 그 예배의 영상·음원을 오늘 쓴 것(예배 날짜가 옛날이어도 — 매주 다시 여는 "상시 광고" 예배 등).
 * 색인(media_usage)을 믿지 않고 그 예배의 장·트랙·테마에서 주소를 바로 뽑는다(아직 색인 안 된 예배도). 행 쓰기 = 오늘 처음 바뀌는 파일 수만
 * (같은 날 다시 불러도 0 — WHERE가 거른다). 그림·고정 파일은 건드리지 않는다(지우지 않는 종류라 뜻이 없다).
 * @returns {number} 바꾼 파일 수
 */
export function markServiceUsed(db, serviceId, day) {
  if (!serviceId || !day) return 0;
  const keys = new Set();
  const take = (t) => { if (t) for (const m of String(t).matchAll(KEY_IN_TEXT)) keys.add(m[1]); };
  for (const r of db.all("SELECT background, elements FROM slides WHERE service_id = ? AND (instr(background, '/uploads/') > 0 OR instr(elements, '/uploads/') > 0)", serviceId)) { take(r.background); take(r.elements); }
  const svc = db.get("SELECT tracks, theme_overrides FROM services WHERE id = ?", serviceId);
  take(svc?.tracks); take(svc?.theme_overrides);
  if (!keys.size) return 0;
  return db.run("UPDATE media SET last_used_on = ? WHERE key IN (SELECT value FROM json_each(?)) AND status = 'active' AND kind IN ('video','audio') " +
    "AND (last_used_on IS NULL OR last_used_on < ?)", day, JSON.stringify([...keys]), day)?.changes ?? 0;
}

/**
 * 바뀐 예배만 다시 훑어 media_usage를 맞춘다.
 * 마지막으로 쓴 날(last_used_on): 예배에 새로 들어간 파일 = 오늘(그 예배를 처음 훑는 것이면 그 예배의 날짜 — 옛 파일에 알맞은 값을 채운다),
 * 예배에서 빠진(또는 예배째 지워진) 파일 = 오늘(어제까지 쓰였다).
 * @returns {{ indexed:number, pending:number, slides:number }}
 */
export function refreshUsage(db, { budget = BUDGET, now = () => new Date() } = {}) {
  const t = now();
  const today = kstDay(t);
  const at = t.toISOString();
  // 지워진 예배 — 그 예배가 쓰던 파일은 오늘까지 쓰인 것으로
  for (const { service_id } of db.all("SELECT service_id FROM media_usage_state WHERE service_id NOT IN (SELECT id FROM services)")) {
    db.transaction(() => {
      for (const { key } of db.all("SELECT DISTINCT key FROM media_usage WHERE service_id = ?", service_id)) bumpUsed(db, key, today);
      db.run("DELETE FROM media_usage WHERE service_id = ?", service_id);
      db.run("DELETE FROM media_usage_state WHERE service_id = ?", service_id);
    })();
  }
  const stale = db.all(
    "SELECT s.id, s.date, s.updated_at, s.tracks, s.theme_overrides, st.service_id AS known FROM services s " +
    "LEFT JOIN media_usage_state st ON st.service_id = s.id WHERE st.service_id IS NULL OR st.dirty = 1 ORDER BY s.date DESC, s.id");
  let used = 0, indexed = 0;
  for (const s of stale) {
    if (indexed && used >= budget) break;
    const { want, slides } = serviceRefs(db, s);
    used += slides + 1;
    dropLibrary(db, want);
    const have = new Map(db.all("SELECT key, role, label FROM media_usage WHERE service_id = ?", s.id).map((r) => [`${r.key}\u0000${r.role}`, r.label]));
    const addDay = s.known ? today : firstSeenDay(s, today);
    db.transaction(() => {
      const addedKeys = new Set(), removedKeys = new Set();
      for (const [k, label] of want) {
        const [key, role] = k.split("\u0000");
        if (!have.has(k)) { db.run("INSERT OR REPLACE INTO media_usage (service_id, key, role, label) VALUES (?,?,?,?)", s.id, key, role, label); addedKeys.add(key); }
        else if ((have.get(k) ?? null) !== (label ?? null)) db.run("UPDATE media_usage SET label = ? WHERE service_id = ? AND key = ? AND role = ?", label, s.id, key, role);
      }
      for (const k of have.keys()) {
        if (want.has(k)) continue;
        const [key, role] = k.split("\u0000");
        db.run("DELETE FROM media_usage WHERE service_id = ? AND key = ? AND role = ?", s.id, key, role);
        removedKeys.add(key);
      }
      for (const key of addedKeys) bumpUsed(db, key, addDay);
      for (const key of removedKeys) if (!addedKeys.has(key)) bumpUsed(db, key, today);
      db.run("INSERT INTO media_usage_state (service_id, indexed_at, dirty) VALUES (?,?,0) ON CONFLICT(service_id) DO UPDATE SET indexed_at = excluded.indexed_at, dirty = 0", s.id, at);
    })();
    indexed++;
  }
  return { indexed, pending: stale.length - indexed, slides: used };
}

// 저장한 배경 · 디자인 템플릿 · Base 예배 — 매주 복사해 쓰는 자리(쓰는 곳 표시에 함께 · 나중의 정리 작업은 이 파일을 지우지 않는다)
export function sharedRefs(db) {
  const out = new Map();   // key → { backgrounds:[], templates:[] }
  const add = (key, field, name) => { if (!out.has(key)) out.set(key, { backgrounds: [], templates: [] }); const a = out.get(key)[field]; if (!a.includes(name)) a.push(name); };
  const bgs = parse(db.get("SELECT value FROM settings WHERE key = 'backgrounds'")?.value || "[]", []);
  for (const b of Array.isArray(bgs) ? bgs : []) for (const key of keysIn(JSON.stringify(b?.background ?? b))) add(key, "backgrounds", String(b?.name || "저장한 배경").slice(0, 80));
  for (const t of db.all("SELECT name, spec FROM templates WHERE instr(spec, '/uploads/') > 0")) for (const key of keysIn(t.spec)) add(key, "templates", String(t.name).slice(0, 80));
  // 주보 Base: 설정(weekly_base_service_id)에 걸린 예배 + 제목에 "Base"가 든 예배 + 주보 자동화가 본뜬 예배(스냅샷 reason)(운영엔 "…_Base" · "… Base"가 있다 — 매주 복사해 쓰는 원본)
  const base = db.get("SELECT value FROM settings WHERE key = 'weekly_base_service_id'")?.value || null;
  return { byKey: out, baseServiceId: base, baseIds: baseServiceIds(db) };
}

/** Base 예배 id — 설정(weekly_base_service_id) · 제목에 "Base" · 주보 자동화가 본뜬 예배(build_weekly_service 스냅샷). 다시 확인마다 새로 읽는다. */
// 주보 자동화가 인자(base_service_id)로 Base를 준 경우 — build_weekly_service는 그 Base를 스냅샷으로 남긴다(예배마다 최근 30개)
export function baseServiceIds(db) {
  const ids = new Set(db.all("SELECT id FROM services WHERE instr(lower(title), 'base') > 0").map((r) => r.id));
  const set = db.get("SELECT value FROM settings WHERE key = 'weekly_base_service_id'")?.value;
  if (set) ids.add(set);
  for (const r of db.all("SELECT DISTINCT service_id FROM service_snapshots WHERE reason LIKE 'build_weekly_service%'")) ids.add(r.service_id);
  return ids;
}


const KIND_KO = { video: "영상", audio: "음원", image: "이미지", other: "파일" };
const who = (id) => (id ? String(id).replace(/\s*\(.*\)$/, "").split("@")[0] : null);

/** 지우지 않는 이유 — 저장한 배경 · 디자인 템플릿 · Base 예배(정리 작업과 화면이 같은 판단) */
export function keepReason(sh, serviceIds, shared) {
  if (sh?.backgrounds?.length) return "저장한 배경";
  if (sh?.templates?.length) return "디자인 템플릿";
  for (const id of serviceIds) if (shared.baseIds?.has(id)) return "Base 예배";
  return null;
}

// 정리 작업 스위치가 꺼져 있으면 policy = {} → 화면도 "자동 삭제 없음"(media-cleanup.js retentionContext)
const OFF = Object.freeze({ policy: Object.freeze({}), since: null });

function shape(r, uses, shared, today, rc = OFF) {
  const services = uses.filter((u) => u.service_id);
  const byService = new Map();
  for (const u of services) {
    if (!byService.has(u.service_id)) byService.set(u.service_id, { id: u.service_id, title: u.title, date: u.date, roles: [] });
    const s = byService.get(u.service_id);
    if (!s.roles.includes(u.role)) s.roles.push(u.role);
  }
  const svc = [...byService.values()].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  const tracks = [...new Set(services.filter((u) => u.role === "track" && u.label).map((u) => u.label))];
  const sh = shared.byKey.get(r.key) || { backgrounds: [], templates: [] };
  // 이름: 원래 파일명 → 트랙 이름 → 저장한 배경 이름 → "‘예배’에서 쓴 영상" → "영상 1a2b3c4d"
  const label = r.name || tracks[0] || sh.backgrounds[0] ||
    (svc[0] ? `${svc[0].title}에서 쓴 ${KIND_KO[r.kind] || "파일"}` : `${KIND_KO[r.kind] || "파일"} ${r.key.slice(0, 8)}`);
  return {
    key: r.key, url: mediaUrl(r.key), kind: r.kind, name: r.name ?? null, label, named: !!r.name,
    bytes: r.bytes ?? null, duration: r.duration ?? null, width: r.width ?? null, height: r.height ?? null, codec: r.codec ?? null,
    uploaded_at: r.uploaded_at ?? null, uploaded_by: who(r.uploaded_by), status: r.status || "active",
    poster_url: r.poster_key ? posterUrl(r.poster_key.slice(8, 72)) : null,
    uses: {
      services: svc.slice(0, 5), service_count: svc.length, tracks: tracks.slice(0, 5),
      backgrounds: sh.backgrounds, templates: sh.templates, base: [...byService.keys()].some((id) => shared.baseIds?.has(id)),
    },
    retention: retentionOf(r, { today, serviceDates: svc.map((s) => s.date), policy: rc.policy, since: rc.since, keep: keepReason(sh, byService.keys(), shared) }),
  };
}

function usesFor(db, keys) {
  const map = new Map(keys.map((k) => [k, []]));
  for (let i = 0; i < keys.length; i += 80) {
    const part = keys.slice(i, i + 80);
    const rows = db.all(`SELECT u.key, u.role, u.label, u.service_id, s.title, s.date FROM media_usage u JOIN services s ON s.id = u.service_id WHERE u.key IN (${part.map(() => "?").join(",")})`, ...part);
    for (const r of rows) map.get(r.key)?.push(r);
  }
  return map;
}

const COLS = "key, kind, name, bytes, duration, width, height, codec, poster_key, uploaded_at, uploaded_by, last_used_on, pinned, status";

/**
 * @param {{ kind?: string, kinds?: string[], query?: string, offset?: number, limit?: number, urls?: string[] }} args
 */
export function listMedia(db, args = {}, { now = () => new Date(), rc = OFF } = {}) {
  const today = kstDay(now());
  const shared = sharedRefs(db);
  // 이미 쓰는 자리의 "보관" 글자(사운드 탭 · 영상 속성) — 주소로 바로(지운 것·라이브러리 그림도 그대로 알려 준다)
  if (Array.isArray(args.urls)) {
    const keys = [...new Set(args.urls.map(mediaKeyOf).filter(Boolean))].slice(0, 200);
    const rows = [];
    for (let i = 0; i < keys.length; i += 80) {
      const part = keys.slice(i, i + 80);
      rows.push(...db.all(`SELECT ${COLS} FROM media WHERE key IN (${part.map(() => "?").join(",")})`, ...part));
    }
    const uses = usesFor(db, rows.map((r) => r.key));
    return { items: rows.map((r) => shape(r, uses.get(r.key) || [], shared, today, rc)), missing: keys.filter((k) => !rows.some((r) => r.key === k)) };
  }
  // kind 하나 또는 kinds 여럿(배경 = 영상·이미지)
  const kinds = [...new Set([...(Array.isArray(args.kinds) ? args.kinds : []), args.kind].filter((k) => KINDS.has(k)))];
  const limit = Math.max(1, Math.min(100, Number(args.limit) || PAGE));
  const offset = Math.max(0, Number(args.offset) || 0);
  const q = String(args.query || "").normalize("NFC").trim().toLowerCase().slice(0, 80);
  const where = ["pin_reason IS NULL", "status = 'active'", "kind IN ('video','audio','image')"];
  const p = [];
  if (kinds.length) { where.push(`kind IN (${kinds.map(() => "?").join(",")})`); p.push(...kinds); }
  if (q) {
    // 이름 · 그 파일을 쓰는 예배 제목 · 트랙 이름으로 찾는다
    // DO SQLite는 문장 하나에 바인딩 100개까지다 — 예배 제목으로 걸린 키는 하위 질의로(운영 예배는 라이브러리 그림이 수십 개라 키가 수천 개),
    // 저장한 배경·템플릿 이름으로 걸린 키는 JSON 배열 하나로(json_each) 넘긴다.
    const named = [];
    for (const [key, sh] of shared.byKey) if ([...sh.backgrounds, ...sh.templates].some((n) => n.toLowerCase().includes(q))) named.push(key);
    where.push("(instr(lower(coalesce(name, '')), ?) > 0" +
      // 제목이 맞는 예배를 먼저 고른 뒤 그 예배의 줄만(기본 키 앞부분 service_id) — 색인 줄마다 제목을 소문자로 바꾸지 않게
      " OR key IN (SELECT key FROM media_usage WHERE service_id IN (SELECT id FROM services WHERE instr(lower(title), ?) > 0))" +
      " OR key IN (SELECT key FROM media_usage WHERE label IS NOT NULL AND instr(lower(label), ?) > 0)" +
      (named.length ? " OR key IN (SELECT value FROM json_each(?))" : "") + ")");
    p.push(q, q, q);
    if (named.length) p.push(JSON.stringify(named));
  }
  const rows = db.all(`SELECT ${COLS} FROM media WHERE ${where.join(" AND ")} ORDER BY uploaded_at DESC, key LIMIT ? OFFSET ?`, ...p, limit + 1, offset);
  const more = rows.length > limit;
  if (more) rows.pop();
  const uses = usesFor(db, rows.map((r) => r.key));
  const counts = { video: 0, audio: 0, image: 0 }, sizes = { video: 0, audio: 0, image: 0 };
  for (const r of db.all("SELECT kind, COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS b FROM media WHERE pin_reason IS NULL AND status = 'active' AND kind IN ('video','audio','image') GROUP BY kind")) {
    counts[r.kind] = r.n; sizes[r.kind] = r.b;
  }
  return { items: rows.map((r) => shape(r, uses.get(r.key) || [], shared, today, rc)), next_offset: more ? offset + limit : null, counts, sizes, today };
}

const bad = (code, message) => Object.assign(new Error(message), { code });

/** 고르기 = 다시 쓰기. 정말 있는 파일만 내주고, 마지막으로 쓴 날을 오늘로(나중의 정리 작업이 막 고른 파일을 지우지 않게). */
export async function useMedia(db, bucket, url, { now = () => new Date(), rc = OFF } = {}) {
  const key = mediaKeyOf(url);
  if (!key) throw bad("INVALID_INPUT", "올린 파일 주소(/uploads/<sha256>.<ext>)가 아닙니다");
  const row = db.get(`SELECT ${COLS} FROM media WHERE key = ?`, key);
  if (!row || row.status !== "active") throw bad("NOT_FOUND", "이 파일은 지워져서 다시 쓸 수 없습니다 — 새로 올려 주세요");
  const head = await bucket.head(`media/${key}`);
  if (!head) {
    db.run("UPDATE media SET status = 'deleted', deleted_at = ? WHERE key = ? AND status = 'active'", now().toISOString(), key);
    throw bad("NOT_FOUND", "이 파일은 저장소에 없어 다시 쓸 수 없습니다 — 새로 올려 주세요");
  }
  // R2를 기다리는 사이 정리 작업이 지웠으면(상태를 먼저 바꾼다) 다시 쓰지 않는다
  if (db.get("SELECT status FROM media WHERE key = ?", key)?.status !== "active") throw bad("NOT_FOUND", "이 파일은 지워져서 다시 쓸 수 없습니다 — 새로 올려 주세요");
  const today = kstDay(now());
  bumpUsed(db, key, today);
  const fresh = db.get(`SELECT ${COLS} FROM media WHERE key = ?`, key);
  const uses = usesFor(db, [key]);
  return shape(fresh, uses.get(key) || [], sharedRefs(db), today, rc);
}
