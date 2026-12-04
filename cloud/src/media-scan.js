// media 표 채우기 — DO 알람이 조금씩 한다(요청당 CPU가 작게: 무료 플랜 10ms 가정).
//   ① R2 media/에 있는데 행이 없는 파일(1단계 이전 도구로 올린 588개 등) → 행 만들기(verified='migrated')
//   ② crc32가 없는 행 → R2 본문을 흘려 읽으며 CRC32(.lyra 스트리밍 zip에 필요 — zip-stream.js)
// CRC32는 node:zlib의 crc32(네이티브)를 쓴다 — 64MB가 3~4ms(M1). 없으면 JS 표 방식(느림 — 로그에 "js"로 찍힌다).
// 한 번에 BUDGET 바이트까지만 하고 남으면 알람을 다시 건다.
import * as zlib from "node:zlib";
import { crc32 as crc32js } from "./zip-stream.js";
import { kindOf } from "./uploads.js";

const KEY = /^media\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/;
// 알람 한 번에 16MB — 무료 플랜 CPU 한도가 DO에도 10ms라고 보고(문서가 분명하지 않다) 넉넉히 아래로 잡는다.
// 네이티브 crc32는 Apple M1에서 64MB가 3~4ms였다. 실데이터 사본(588개 · 210MB)이면 알람 15번쯤 · 2초 간격 · 30초 안팎.
export const SCAN_BUDGET = 16 * 1024 * 1024;

export const crc32Update = typeof zlib.crc32 === "function"
  ? (chunk, crc) => zlib.crc32(chunk, crc)
  : (chunk, crc) => crc32js(chunk, crc);
export const crc32Native = typeof zlib.crc32 === "function";

export async function crc32OfStream(stream) {
  let crc = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    crc = crc32Update(value, crc);
  }
  return crc >>> 0;
}

const metaGet = (db, k) => db.get("SELECT v FROM do_meta WHERE k = ?", k)?.v ?? null;
const metaSet = (db, k, v) => db.run("INSERT INTO do_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);

/**
 * @returns {{ listed:number, filled:number, bytes:number, remaining:number }}
 */
export async function scanMedia({ db, bucket, budget = SCAN_BUDGET, now = () => new Date() }) {
  let listed = 0;
  // ① 한 번만(끝나면 do_meta에 표시). R2 목록은 1,000개씩.
  if (metaGet(db, "media_listed") !== "1") {
    let cursor;
    do {
      const r = await bucket.list({ prefix: "media/", limit: 1000, cursor });
      for (const o of r.objects) {
        const m = KEY.exec(o.key);
        if (!m) continue;
        const res = db.run("INSERT OR IGNORE INTO media (key, kind, bytes, verified, uploaded_at) VALUES (?,?,?,?,?)",
          m[1], kindOf(m[1]), o.size, "migrated", (o.uploaded ? new Date(o.uploaded) : now()).toISOString());
        listed += res.changes;
      }
      cursor = r.truncated ? r.cursor : undefined;
    } while (cursor);
    metaSet(db, "media_listed", "1");
  }
  // ② CRC32
  let filled = 0, bytes = 0;
  const todo = db.all("SELECT key, bytes FROM media WHERE crc32 IS NULL AND status = 'active' ORDER BY bytes ASC");
  for (const row of todo) {
    if (filled > 0 && bytes + (row.bytes || 0) > budget) break;
    const obj = await bucket.get(`media/${row.key}`);
    if (!obj) { db.run("UPDATE media SET status = 'deleted', deleted_at = ? WHERE key = ?", now().toISOString(), row.key); continue; }
    const crc = await crc32OfStream(obj.body);
    db.run("UPDATE media SET crc32 = ?, bytes = ? WHERE key = ?", crc, obj.size, row.key);
    filled++; bytes += obj.size;
  }
  const remaining = db.get("SELECT COUNT(*) AS c FROM media WHERE crc32 IS NULL AND status = 'active'").c;
  return { listed, filled, bytes, remaining };
}
