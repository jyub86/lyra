// 미디어 업로드(설계 3.5 · 3.7.5 · 4.9) — 브라우저·LLM 셸이 **R2에 바로** 올린다. 바이트는 DO를 지나지 않는다.
//
//   create_upload({filename, bytes, sha256, …})  → 이미 있으면 { already, url }
//                                               → 아니면 { upload_id, mode, urls[], part_size, expires_at }
//   (클라이언트가 urls에 PUT — 조각마다 응답의 ETag를 모은다)
//   finish_upload({upload_id, parts?})           → 크기·sha256 확인 → media 표에 등록 → { url }
//
// 올리는 길은 둘이다(같은 클라이언트 코드 — url만 다르다):
//   presigned  R2 S3 주소(<계정>.r2.cloudflarestorage.com)로 직접. R2 API 토큰(R2_ACCESS_KEY_ID·
//              R2_SECRET_ACCESS_KEY)·R2_ACCOUNT_ID와 버킷 CORS가 필요하다. 설계의 기본안.
//   relay      같은 주소의 /api/upload-relay → Worker가 본문을 **그대로** R2 바인딩에 흘린다(스트리밍,
//              버퍼링 없음). 서명은 LYRA_UPLOAD_SECRET(HMAC). wrangler dev(로컬 R2에는 S3 주소가 없다)와
//              R2 API 토큰을 만들지 않은 배포에서 쓴다. 단일 PUT은 R2가 sha256을 직접 확인한다(put의 sha256).
// 95MiB를 넘으면 멀티파트(조각 50MiB — Worker 요청 본문 한도 100MB 아래). 끝나지 않은 멀티파트는 R2가 7일 뒤 지운다.
//
// 키: 미디어 media/<sha256>.<ext>(내용 주소 — 같은 파일은 한 번), 대표 프레임 posters/<영상 sha256>.jpg.
// 슬라이드에 쓰는 주소는 /uploads/<sha256>.<ext> · /uploads/posters/<sha256>.jpg (Worker가 R2로 바로 서빙).
import { presignUrl } from "./sigv4.js";
import { mediaContentType } from "./media.js";
import { ulid } from "../../core/lib/ulid.js";
import { kstDay } from "../../core/lib/media-retention.js";

export const UPLOAD_SQL = `
CREATE TABLE IF NOT EXISTS media (
  key          TEXT PRIMARY KEY,      -- '<sha256>.<ext>' (R2: media/<key>)
  kind         TEXT NOT NULL,         -- video | audio | image | other
  name         TEXT,                  -- 원래 파일명
  bytes        INTEGER,
  duration     REAL, width INTEGER, height INTEGER, codec TEXT,
  crc32        INTEGER,               -- 업로드 때 브라우저가 준 값(기록만 — 클라우드 .lyra 내보내기를 없애 쓰는 곳이 없다)
  poster_key   TEXT,                  -- posters/<sha256>.jpg
  verified     TEXT,                  -- sha256(R2가 확인) | client(클라이언트가 계산) | migrated(이전 도구가 확인)
  uploaded_at  TEXT, uploaded_by TEXT,
  last_used_on TEXT,                  -- 4단계(영상 정리)
  pinned       INTEGER NOT NULL DEFAULT 0, pinned_by TEXT, pin_reason TEXT,
  status       TEXT NOT NULL DEFAULT 'active',   -- active | scheduled | deleted
  delete_on    TEXT, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS upload_sessions (
  id           TEXT PRIMARY KEY,
  r2_key       TEXT NOT NULL,         -- media/<sha>.<ext> | posters/<sha>.jpg
  bytes        INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  content_type TEXT NOT NULL,
  mode         TEXT NOT NULL,         -- presigned | relay
  mpu_id       TEXT,                  -- 멀티파트면 R2 uploadId
  part_size    INTEGER,
  meta         TEXT NOT NULL,         -- {name, kind, crc32, duration, width, height, codec, poster_for}
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);
`;

export const SINGLE_MAX = 95 * 1024 * 1024;     // 이보다 크면 멀티파트(Worker 요청 본문 100MB 아래)
export const PART_SIZE = 50 * 1024 * 1024;      // R2: 마지막 조각 말고는 같은 크기, 최소 5MiB
export const MAX_BYTES = 2 * 1024 * 1024 * 1024; // 한 파일 2GiB까지
const URL_TTL = 15 * 60;                         // 올리기 주소 15분
const POSTER_MAX = 8 * 1024 * 1024;
export const DIRECT_MAX = 100;                    // prepareDirect 한 번에 장 수(R2 head = 하위 요청)
export const DIRECT_BYTES = 20 * 1024 * 1024;     // 장 그림 한 장
const DIRECT_EXT = new Set(["webp", "png", "jpg", "jpeg"]);
const SHA = /^[0-9a-f]{64}$/;
const MEDIA_KEY = /^([0-9a-f]{64})\.([a-z0-9]{1,10})$/;
const ALLOWED = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp", "mp4", "m4v", "webm", "mov", "mp3", "m4a", "aac", "wav", "ogg", "oga"]);

export function kindOf(name) {
  const t = mediaContentType(name);
  return t.startsWith("video/") ? "video" : t.startsWith("audio/") ? "audio" : t.startsWith("image/") ? "image" : "other";
}
export function extOf(filename) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(filename || ""));
  return m ? m[1].toLowerCase() : "";
}
export const mediaUrl = (key) => `/uploads/${key}`;
export const posterUrl = (sha) => `/uploads/posters/${sha}.jpg`;
// "/uploads/<sha>.<ext>" → "<sha>.<ext>" (아니면 null)
export function mediaKeyOf(url) {
  const m = /^\/uploads\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/.exec(String(url || "").split(/[?#]/)[0]);
  return m ? m[1] : null;
}

function bad(message, code = "INVALID_INPUT") { const e = new Error(message); e.code = code; return e; }

const b64url = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
async function hmacHex(secret, data) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// relay 주소 — Worker가 DO에 묻지 않고 확인할 수 있게 필요한 것을 모두 싣고 서명한다.
export async function signRelay(secret, payload) {
  const d = b64url(JSON.stringify(payload));
  return `/api/upload-relay?d=${d}&sig=${await hmacHex(secret, d)}`;
}
// 내려받기 링크(get_download_link, 설계 3.7.5) — 같은 비밀값, 다른 경로·종류(t:"dl"). relay 주소로는 못 쓴다.
export async function signDownload(secret, payload) {
  const d = b64url(JSON.stringify({ ...payload, t: "dl" }));
  return `/api/download?d=${d}&sig=${await hmacHex(secret, d)}`;
}
// Worker: relay 주소 확인 → payload(아니면 null). 상수 시간 비교.
export async function verifyRelay(secret, d, sig, now = Date.now()) {
  if (!secret || !d || !sig) return null;
  const want = await hmacHex(secret, d);
  if (want.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff) return null;
  let p;
  try { p = JSON.parse(fromB64url(d)); } catch { return null; }
  if (!p || typeof p.exp !== "number" || p.exp * 1000 < now) return null;
  return p;
}
export async function verifyDownload(secret, d, sig, now = Date.now()) {
  const p = await verifyRelay(secret, d, sig, now);
  return p?.t === "dl" ? p : null;
}

export function uploadMode(env) {
  if (env.LYRA_UPLOAD_MODE === "relay" && env.LYRA_UPLOAD_SECRET) return "relay";
  if (env.R2_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) return "presigned";
  if (env.LYRA_UPLOAD_SECRET) return "relay";
  return null;
}

/**
 * @param {object} o
 * @param o.db      DO db 어댑터
 * @param o.bucket  R2 바인딩(env.MEDIA)
 * @param o.env     비밀값·설정
 */
export function createUploads({ db, bucket, env, now = () => new Date() }) {
  const bucketName = env.R2_BUCKET_NAME || "lyra-media";

  async function urlsFor(session, partCount) {
    const exp = Math.floor(now().getTime() / 1000) + URL_TTL;
    const urls = [];
    if (session.mode === "presigned") {
      const base = { host: `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, path: `/${bucketName}/${session.r2_key}`,
        accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, expires: URL_TTL, now: now() };
      if (!session.mpu_id) urls.push(await presignUrl({ ...base, method: "PUT", headers: { "content-type": session.content_type } }));
      else for (let n = 1; n <= partCount; n++) {
        urls.push(await presignUrl({ ...base, method: "PUT", query: { partNumber: n, uploadId: session.mpu_id } }));
      }
    } else {
      const common = { id: session.id, key: session.r2_key, ct: session.content_type, exp };
      if (!session.mpu_id) urls.push(await signRelay(env.LYRA_UPLOAD_SECRET, { ...common, size: session.bytes, sha: session.sha256 }));
      else for (let n = 1; n <= partCount; n++) {
        const size = n < partCount ? session.part_size : session.bytes - session.part_size * (partCount - 1);
        urls.push(await signRelay(env.LYRA_UPLOAD_SECRET, { ...common, part: n, mpu: session.mpu_id, size }));
      }
    }
    return { urls, expires_at: new Date(exp * 1000).toISOString() };
  }

  // 이미 있는 R2 객체인데 media 행이 없으면(이전 도구로 올린 것) 행을 만든다.
  // 같은 파일을 다시 올리면(이미 있음) 그것도 "쓴 것"이다 — 마지막으로 쓴 날을 오늘로, 이름 없는 옛 파일이면 이번 파일명을 이름으로.
  function ensureRow(key, head, meta, actorId) {
    const row = db.get("SELECT key, crc32 FROM media WHERE key = ?", key);
    const today = kstDay(now());
    if (row) {
      if (row.crc32 == null && Number.isInteger(meta.crc32)) db.run("UPDATE media SET crc32 = ? WHERE key = ?", meta.crc32, key);
      db.run("UPDATE media SET status = 'active', deleted_at = NULL, name = COALESCE(name, ?), " +
        "last_used_on = CASE WHEN last_used_on IS NULL OR last_used_on < ? THEN ? ELSE last_used_on END WHERE key = ?",
        meta.name ?? null, today, today, key);
      return;
    }
    db.run("INSERT INTO media (key, kind, name, bytes, duration, width, height, codec, crc32, verified, uploaded_at, uploaded_by, last_used_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      key, kindOf(key), meta.name ?? null, head.size, meta.duration ?? null, meta.width ?? null, meta.height ?? null, meta.codec ?? null,
      Number.isInteger(meta.crc32) ? meta.crc32 : null, "migrated", (head.uploaded ? new Date(head.uploaded) : now()).toISOString(), actorId ?? null, today);
  }

  // 같은 내용(sha256)이 다른 확장자로 이미 있으면 그것을 쓴다 — 두 벌 두지 않는다. 단 내려줄 형식(Content-Type)이 같을 때만
  // (.jpg ↔ .jpeg 등). .mov ↔ .mp4 · .svg ↔ .png처럼 형식이 다르면 먼저 올린 쪽의 확장자가 틀렸을 수 있어 짝으로 보지 않는다.
  async function sameBytes(sha256, bytes, kind, contentType) {
    const rows = db.all("SELECT key FROM media WHERE key > ? AND key < ? AND status = 'active' AND kind = ? AND bytes = ?", sha256 + ".", sha256 + "/", kind, bytes);
    for (const r of rows) {
      if (mediaContentType(r.key) !== contentType) continue;
      const head = await bucket.head(`media/${r.key}`);
      if (head && head.size === bytes) return { key: r.key, head };
    }
    return null;
  }

  return {
    mode: () => uploadMode(env),

    async create(args, actor) {
      const mode = uploadMode(env);
      if (!mode) throw bad("업로드가 설정되지 않았습니다(R2 API 토큰 또는 LYRA_UPLOAD_SECRET이 필요합니다 — cloud/README.md)", "NOT_CONFIGURED");
      const sha256 = String(args.sha256 || "").toLowerCase();
      const bytes = Number(args.bytes);
      if (!SHA.test(sha256)) throw bad("sha256은 64자리 16진수여야 합니다");
      if (!Number.isInteger(bytes) || bytes <= 0) throw bad("bytes는 1 이상의 정수여야 합니다");
      if (bytes > MAX_BYTES) throw bad(`파일이 너무 큽니다(최대 ${MAX_BYTES / 1024 / 1024 / 1024}GiB)`);
      const crc32 = Number.isInteger(args.crc32) && args.crc32 >= 0 && args.crc32 <= 0xffffffff ? args.crc32 : null;
      const meta = {
        name: String(args.filename || "").split(/[\\/]/).pop().slice(0, 200) || null,
        crc32,
        duration: Number.isFinite(args.duration) ? args.duration : null,
        width: Number.isInteger(args.width) ? args.width : null,
        height: Number.isInteger(args.height) ? args.height : null,
        codec: typeof args.codec === "string" ? args.codec.slice(0, 40) : null,
      };

      let r2Key, contentType, url, key = null;
      if (args.poster_for) {
        // 영상 대표 프레임(JPEG) — 이름은 영상의 sha256을 따른다(내용 주소가 아니다).
        const m = MEDIA_KEY.exec(mediaKeyOf(args.poster_for) || String(args.poster_for));
        if (!m || kindOf(m[0]) !== "video") throw bad("poster_for는 영상 주소(/uploads/<sha256>.<ext>)여야 합니다");
        if (!db.get("SELECT key FROM media WHERE key = ?", m[0]) && !(await bucket.head(`media/${m[0]}`))) throw bad("대표 프레임을 붙일 영상이 없습니다");
        if (bytes > POSTER_MAX) throw bad("대표 프레임이 너무 큽니다(최대 8MB)");
        r2Key = `posters/${m[1]}.jpg`;
        contentType = "image/jpeg";
        url = posterUrl(m[1]);
        meta.poster_for = m[0];
      } else {
        const ext = extOf(args.filename);
        if (!ALLOWED.has(ext)) throw bad(`올릴 수 없는 형식입니다: .${ext || "?"} (이미지·영상·오디오만)`);
        key = `${sha256}.${ext}`;
        r2Key = `media/${key}`;
        contentType = mediaContentType(key);
        url = mediaUrl(key);
        meta.kind = kindOf(key);
        // 같은 내용이 이미 있으면 올리지 않는다(내용 주소).
        const head = await bucket.head(r2Key);
        // 자동 정리가 지운(지우는 중인) 파일이면 R2에 아직 보여도 믿지 않고 새로 올리게 한다 — 지우기가 곧 그 객체를 없앤다
        // (예전: "이미 있음"으로 행만 active로 되돌려 목록엔 있는데 파일은 없는 행이 남을 수 있었다)
        const gone = db.get("SELECT 1 FROM media WHERE key = ? AND status = 'deleted'", key);
        if (head && head.size === bytes && !gone) {
          ensureRow(key, head, meta, actor?.id);
          return { already: true, url, key, bytes };
        }
        const twin = await sameBytes(sha256, bytes, meta.kind, contentType);
        if (twin) {
          ensureRow(twin.key, twin.head, meta, actor?.id);
          return { already: true, url: mediaUrl(twin.key), key: twin.key, bytes };
        }
      }

      const multipart = bytes > SINGLE_MAX;
      if (multipart && args.poster_for) throw bad("대표 프레임은 한 번에 올려야 합니다");
      const partCount = multipart ? Math.ceil(bytes / PART_SIZE) : 1;
      let mpu_id = null;
      if (multipart) mpu_id = (await bucket.createMultipartUpload(r2Key, { httpMetadata: { contentType } })).uploadId;
      const t = now();
      const session = {
        id: ulid(), r2_key: r2Key, bytes, sha256, content_type: contentType, mode, mpu_id,
        part_size: multipart ? PART_SIZE : null, meta: JSON.stringify(meta),
        created_by: actor?.id ?? null, created_at: t.toISOString(),
        expires_at: new Date(t.getTime() + 24 * 3600 * 1000).toISOString(),
      };
      // 오래된(하루 지난) 세션은 여기서 치운다 — 따로 Cron을 두지 않는다.
      db.run("DELETE FROM upload_sessions WHERE expires_at < ?", t.toISOString());
      db.run("INSERT INTO upload_sessions (id, r2_key, bytes, sha256, content_type, mode, mpu_id, part_size, meta, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        session.id, session.r2_key, bytes, sha256, contentType, mode, mpu_id, session.part_size, session.meta, session.created_by, session.created_at, session.expires_at);
      const { urls, expires_at } = await urlsFor(session, partCount);
      return {
        upload_id: session.id, mode, method: "PUT", content_type: contentType,
        multipart, part_size: session.part_size, parts: partCount, urls, expires_at, url,
        // 셸(Claude Code)용 안내 — 한 번에 올릴 때만
        ...(multipart ? {} : { curl: `curl -X PUT -H 'content-type: ${contentType}' --data-binary @<파일> '<urls[0]>'` }),
      };
    },

    async finish({ upload_id, parts }, actor) {
      const s = db.get("SELECT * FROM upload_sessions WHERE id = ?", String(upload_id || ""));
      if (!s) throw bad("업로드를 찾지 못했습니다(만료됐거나 이미 끝남)", "NOT_FOUND");
      if (s.created_by && actor?.id && s.created_by !== actor.id) throw bad("다른 사람이 시작한 업로드입니다", "FORBIDDEN");
      const meta = JSON.parse(s.meta);
      let obj;
      if (s.mpu_id) {
        if (!Array.isArray(parts) || !parts.length) throw bad("멀티파트는 parts([{part, etag}])가 필요합니다");
        const list = parts.map((p) => ({ partNumber: Number(p.part), etag: String(p.etag || "").replace(/^"|"$/g, "") }))
          .sort((a, b) => a.partNumber - b.partNumber);
        const want = Math.ceil(s.bytes / s.part_size);
        if (list.length !== want || list.some((p, i) => p.partNumber !== i + 1 || !p.etag)) throw bad(`조각이 모자라거나 순서가 틀립니다(${list.length}/${want})`);
        try { obj = await bucket.resumeMultipartUpload(s.r2_key, s.mpu_id).complete(list); }
        catch (e) { throw bad(`멀티파트를 마치지 못했습니다: ${e.message}`, "UPLOAD_FAILED"); }
      } else {
        obj = await bucket.head(s.r2_key);
        if (!obj) throw bad("올린 파일이 없습니다(PUT이 끝나지 않았습니다)", "UPLOAD_FAILED");
      }
      if (obj.size !== s.bytes) {
        await bucket.delete(s.r2_key).catch(() => {});
        db.run("DELETE FROM upload_sessions WHERE id = ?", s.id);
        throw bad(`크기가 다릅니다(${obj.size} ≠ ${s.bytes}) — 지웠습니다. 다시 올려 주세요`, "UPLOAD_FAILED");
      }
      // R2가 sha256을 확인했나(relay 단일 PUT은 put({sha256})로 확인된다). presigned·멀티파트는 클라이언트 계산값.
      const sha = obj.checksums?.sha256 ? [...new Uint8Array(obj.checksums.sha256)].map((b) => b.toString(16).padStart(2, "0")).join("") : null;
      if (sha && sha !== s.sha256) {
        await bucket.delete(s.r2_key).catch(() => {});
        db.run("DELETE FROM upload_sessions WHERE id = ?", s.id);
        throw bad("sha256이 다릅니다 — 지웠습니다", "UPLOAD_FAILED");
      }
      const verified = sha ? "sha256" : "client";
      const at = now().toISOString();
      // 대표 프레임을 붙일 영상의 행이 아직 없으면(옛 파일 — 알람이 목록을 다 훑기 전) 먼저 만든다.
      // 안 그러면 아래 UPDATE가 0행이 되어 올린 대표 프레임이 어디에도 기록되지 않는다.
      if (meta.poster_for && !db.get("SELECT key FROM media WHERE key = ?", meta.poster_for)) {
        const head = await bucket.head(`media/${meta.poster_for}`);
        if (head) ensureRow(meta.poster_for, head, {}, actor?.id);
      }
      let url;
      db.transaction(() => {
        if (meta.poster_for) {
          db.run("UPDATE media SET poster_key = ? WHERE key = ?", s.r2_key, meta.poster_for);
          url = posterUrl(s.r2_key.slice(8, 72));
        } else {
          const key = s.r2_key.slice(6);
          db.run("INSERT INTO media (key, kind, name, bytes, duration, width, height, codec, crc32, verified, uploaded_at, uploaded_by, last_used_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) " +
            "ON CONFLICT(key) DO UPDATE SET status = 'active', deleted_at = NULL, delete_on = NULL, bytes = excluded.bytes, last_used_on = excluded.last_used_on, name = COALESCE(media.name, excluded.name), " +
            "crc32 = COALESCE(media.crc32, excluded.crc32), duration = COALESCE(excluded.duration, media.duration), " +
            "width = COALESCE(excluded.width, media.width), height = COALESCE(excluded.height, media.height), codec = COALESCE(excluded.codec, media.codec)",
            key, meta.kind, meta.name, s.bytes, meta.duration, meta.width, meta.height, meta.codec, meta.crc32, verified, at, actor?.id ?? null, kstDay(at));
          url = mediaUrl(key);
        }
        db.run("DELETE FROM upload_sessions WHERE id = ?", s.id);
      })();
      return { url, bytes: s.bytes, verified, ...(meta.poster_for ? { poster_for: mediaUrl(meta.poster_for) } : { key: s.r2_key.slice(6) }) };
    },

    // 라이브러리 장 그림(PPT 라이브러리 — library.tools.js prepare_library_upload) — 작은 그림 여러 장을 한 번에.
    // create_upload/finish_upload를 장마다 부르면 장당 DO 요청 2번 + 행 쓰기 6(세션 넣기·지우기 · media)이다. 옛 라이브러리 약 9천 장이면
    // 하루 행 쓰기 한도(10만)의 절반을 넘는다. 그래서 **세션 행을 만들지 않는다**: 이미 있으면 already, 없으면 한 번에 올리는(단일 PUT) 서명 주소만 준다.
    // relay는 그 주소에 sha256이 실려 R2가 내용을 확인한다(put의 sha256). 확인·등록(media 행 + 핀)은 create_library_item이 R2 head로 한다.
    async prepareDirect(pages) {
      const mode = uploadMode(env);
      if (!mode) throw bad("업로드가 설정되지 않았습니다(R2 API 토큰 또는 LYRA_UPLOAD_SECRET이 필요합니다 — cloud/README.md)", "NOT_CONFIGURED");
      if (!Array.isArray(pages) || !pages.length) throw bad("pages가 비었습니다");
      if (pages.length > DIRECT_MAX) throw bad(`한 번에 ${DIRECT_MAX}장까지입니다(${pages.length}장) — 나눠서 부르세요`);
      const list = pages.map((p, i) => {
        const sha256 = String(p?.sha256 || "").toLowerCase();
        const bytes = Number(p?.bytes);
        const ext = String(p?.ext || extOf(p?.filename) || "").replace(/^\./, "").toLowerCase();
        if (!SHA.test(sha256)) throw bad(`${i + 1}번째: sha256은 64자리 16진수여야 합니다`);
        if (!Number.isInteger(bytes) || bytes <= 0 || bytes > DIRECT_BYTES) throw bad(`${i + 1}번째: bytes는 1~${DIRECT_BYTES} 사이 정수여야 합니다(장 그림 한 장은 20MB까지)`);
        if (!DIRECT_EXT.has(ext)) throw bad(`${i + 1}번째: 장 그림은 webp·png·jpg만 됩니다(.${ext || "?"})`);
        const key = `${sha256}.${ext}`;
        return { key, sha256, bytes, r2_key: `media/${key}`, content_type: mediaContentType(key) };
      });
      const heads = [];
      for (let i = 0; i < list.length; i += 25) heads.push(...(await Promise.all(list.slice(i, i + 25).map((x) => bucket.head(x.r2_key)))));
      let expires_at = null;
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const x = list[i], h = heads[i];
        if (h && h.size === x.bytes) { out.push({ key: x.key, url: mediaUrl(x.key), bytes: x.bytes, already: true }); continue; }
        const r = await urlsFor({ id: "direct", mode, r2_key: x.r2_key, content_type: x.content_type, bytes: x.bytes, sha256: x.sha256, mpu_id: null }, 1);
        expires_at = r.expires_at;
        out.push({ key: x.key, url: mediaUrl(x.key), bytes: x.bytes, already: false, put_url: r.urls[0], content_type: x.content_type });
      }
      return { mode, method: "PUT", expires_at, pages: out };
    },

    async cancel({ upload_id }, actor) {
      const s = db.get("SELECT * FROM upload_sessions WHERE id = ?", String(upload_id || ""));
      if (!s) return { ok: true };
      if (s.created_by && actor?.id && s.created_by !== actor.id) throw bad("다른 사람이 시작한 업로드입니다", "FORBIDDEN");
      if (s.mpu_id) await bucket.resumeMultipartUpload(s.r2_key, s.mpu_id).abort().catch(() => {});
      db.run("DELETE FROM upload_sessions WHERE id = ?", s.id);
      return { ok: true };
    },
  };
}
