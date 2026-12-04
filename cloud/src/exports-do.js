// 내보내기 — DO 쪽(설계 3.5 · 8.1). 무거운 일(바이트)은 Worker가 하고, DO는 판단과 목록만 만든다.
//
//   PDF·이미지: Browser Run이 /export 화면을 굽는다. 그 브라우저는 Access 로그인이 없으므로
//     ① Worker가 DO에 **1회용 내보내기 토큰**을 받고(예배 하나·3분), ② Browser Run에 내보내기 전용 서비스 토큰
//     헤더(CF-Access-Client-Id/Secret)와 x-lyra-export-token을 실어 보낸다. ③ 굽는 동안 그 화면이 부르는 요청은
//     DO가 "export 주체"로 받는다 — 토큰의 예배 하나에 대해 get_service·get_video_poster만 된다.
//     ④ 끝나면 Worker가 토큰을 지운다(실패해도 3분 뒤 만료).
//   .lyra: DO가 매니페스트(service.json + 첨부 목록·크기·CRC32)를 만들고 Worker가 R2 본문을 이어 붙인다.
import { execute } from "../../core/tools/registry.js";
import { mediaKeyOf, kindOf } from "./uploads.js";

export const EXPORT_SQL = `
CREATE TABLE IF NOT EXISTS export_tokens (
  token_hash TEXT PRIMARY KEY,   -- sha256(토큰) — 토큰 자체는 저장하지 않는다
  service_id TEXT NOT NULL,
  created_by TEXT,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS do_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
`;

export const EXPORT_TTL_MS = 3 * 60 * 1000;
// 굽는 화면이 부를 수 있는 도구(예배 하나 읽기).
export const EXPORT_TOOLS = new Set(["get_service", "get_video_poster"]);

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const hashToken = async (t) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(t))));

export async function mintExportToken(db, { service_id, actor, now = new Date() }) {
  const token = hex(crypto.getRandomValues(new Uint8Array(24)));
  db.run("DELETE FROM export_tokens WHERE expires_at < ?", now.toISOString());
  db.run("INSERT INTO export_tokens (token_hash, service_id, created_by, expires_at) VALUES (?,?,?,?)",
    await hashToken(token), service_id, actor?.id ?? null, new Date(now.getTime() + EXPORT_TTL_MS).toISOString());
  return token;
}

// 헤더의 토큰 → { service_id } (없거나 만료면 null)
export async function readExportToken(db, token, now = new Date()) {
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return null;
  const row = db.get("SELECT service_id, expires_at FROM export_tokens WHERE token_hash = ?", await hashToken(token));
  if (!row || row.expires_at < now.toISOString()) return null;
  return { service_id: row.service_id };
}

export async function dropExportToken(db, token) {
  if (token) db.run("DELETE FROM export_tokens WHERE token_hash = ?", await hashToken(token));
}

const safeName = (s) => String(s || "service").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "_").slice(0, 80);

/**
 * .lyra 매니페스트 — 설치판 export_service_package와 같은 내용(service.json 모양·파일 이름 규칙).
 * 첨부 이름은 R2 키 그대로(<sha256>.<ext>)라 sha256을 다시 계산하지 않는다.
 * crc32가 아직 없는 첨부가 있으면 pending에 담는다(호출자가 알람을 걸고 "잠시 후 다시"로 답한다).
 */
export async function packageManifest(ctx, { service_id, include_assets = true }) {
  // 첨부 크기는 media 표가 이미 안다 — export_service가 첨부마다 R2 head를 부르면(스테이징 실측: 73개 7초,
  // 515개는 한 번의 DO 요청에서 R2 호출이 1,000개를 넘어 실패) 느리고 호출 한도에 걸린다.
  // 표에 없는 것만 R2에 묻고, 같은 키는 한 번만 묻는다(아래 행 만들기에서도 다시 묻지 않게).
  const asked = new Map();
  const storage = Object.create(ctx.storage);
  storage.head = async (k) => {
    const name = String(k).replace(/^uploads\//, "");
    const row = ctx.db.get("SELECT bytes FROM media WHERE key = ? AND status = 'active'", name);
    if (row) return { size: row.bytes };
    if (!asked.has(name)) asked.set(name, await ctx.storage.head(`uploads/${name}`));
    return asked.get(name);
  };
  const payload = await execute("export_service", { service_id, assets: false }, { ...ctx, storage });
  const refs = payload.asset_refs || [];
  const entries = [], skipped = [], pending = [];
  for (const r of refs) {
    const key = mediaKeyOf(r.url);
    let row = key ? ctx.db.get("SELECT bytes, crc32, status FROM media WHERE key = ?", key) : null;
    if (key && !row) {
      // R2에는 있는데 행이 없다(이전 도구가 R2에 바로 올린 뒤 DO가 이미 목록을 훑은 경우) — 지금 행을 만들고 CRC32를 기다린다.
      const head = await storage.head(key);
      if (head) {
        ctx.db.run("INSERT OR IGNORE INTO media (key, kind, bytes, verified, uploaded_at) VALUES (?,?,?,?,?)",
          key, kindOf(key), head.size, "migrated", (head.uploaded ? new Date(head.uploaded) : new Date()).toISOString());
        row = { bytes: head.size, crc32: null, status: "active" };
      }
    }
    if (!key || !row || row.status !== "active" || r.bytes == null) { skipped.push({ url: r.url, reason: "파일 없음" }); continue; }
    r.sha256 = key.slice(0, 64);
    r.bytes = r.bytes ?? row.bytes;
    if (!include_assets) continue;
    if (row.crc32 == null) { pending.push(key); continue; }
    entries.push({ name: `assets/${key}`, r2_key: `media/${key}`, size: r.bytes, crc32: row.crc32 });
  }
  payload.assets = [];
  payload.asset_refs = refs;
  payload.package = { include_assets, created_at: new Date().toISOString() };
  const suffix = include_assets ? "" : "_참조만";
  const filename = `${payload.date || "service"}_${safeName(payload.worship_part)}_${safeName(payload.title)}${suffix}.lyra`;
  return {
    filename,
    service_json: JSON.stringify(payload, null, 2),
    entries, skipped, pending,
    slides: (payload.slides || []).length,
    assets: entries.length, assets_total: refs.length, include_assets,
  };
}
