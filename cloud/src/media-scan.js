// media 표 채우기 — R2 media/에 있는데 행이 없는 파일(1단계 이전 도구로 올린 588개 등)의 행을 만든다(verified='migrated').
// DO 알람이 **작은 묶음**으로 한다(무료 플랜: 호출당 CPU 10ms를 넉넉히 밑돌게). R2 목록을 SCAN_BATCH개씩 읽어
// 행을 넣고, 이어 읽을 자리(cursor)를 do_meta에 적은 뒤 알람을 다시 건다. 다 읽으면 media_listed = 1.
//
// 예전에는 여기서 파일 본문을 흘려 읽으며 CRC32도 채웠다(.lyra 스트리밍 zip용 — 알람당 16MB, 스테이징 실측 DO CPU 64~190ms).
// 클라우드에서 내보내기를 없앴으므로(오너 결정 2026-12-04) 본문은 읽지 않는다 — CRC32는 업로드 때 브라우저가 준 값만 남는다.
import { kindOf } from "./uploads.js";

const KEY = /^media\/([0-9a-f]{64}\.[a-z0-9]{1,10})$/;
// 묶음 크기 — 행 하나에 INSERT 한 번. 스테이징(무료 플랜)에서 알람 CPU를 재어 정했다(cloud/README.md "media 스캔").
export const SCAN_BATCH = 100;

const metaGet = (db, k) => db.get("SELECT v FROM do_meta WHERE k = ?", k)?.v ?? null;
const metaSet = (db, k, v) => db.run("INSERT INTO do_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);

/**
 * 알람 한 번 = R2 목록 한 쪽(batch개).
 * @returns {{ seen:number, listed:number, done:boolean }}
 */
export async function scanMedia({ db, bucket, batch = SCAN_BATCH, now = () => new Date() }) {
  if (metaGet(db, "media_listed") === "1") return { seen: 0, listed: 0, done: true };
  const cursor = metaGet(db, "media_cursor") || undefined;
  const r = await bucket.list({ prefix: "media/", limit: batch, cursor });
  let listed = 0;
  db.transaction(() => {
    for (const o of r.objects) {
      const m = KEY.exec(o.key);
      if (!m) continue;
      listed += db.run("INSERT OR IGNORE INTO media (key, kind, bytes, verified, uploaded_at) VALUES (?,?,?,?,?)",
        m[1], kindOf(m[1]), o.size, "migrated", (o.uploaded ? new Date(o.uploaded) : now()).toISOString()).changes;
    }
    if (r.truncated) metaSet(db, "media_cursor", r.cursor);
    else { metaSet(db, "media_listed", "1"); db.run("DELETE FROM do_meta WHERE k = 'media_cursor'"); }
  })();
  return { seen: r.objects.length, listed, done: !r.truncated };
}
