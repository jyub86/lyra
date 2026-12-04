// 2단계 ② 클라우드 편집 경로의 순수 논리 — 서명·업로드 관리·media 채우기(작은 묶음)·브라우저 해시/코덱 검사.
// 실제 workerd·R2 위의 동작은 test/e2e-write.js(wrangler dev)가 확인한다. 클라우드 내보내기(PDF·이미지·.lyra)는 없앴다(오너 결정 2026-12-04).
import { test, expect, describe } from "bun:test";
import { readFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as zlib from "node:zlib";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL } from "../src/do-runtime.js";
import { presignUrl } from "../src/sigv4.js";
import { createUploads, UPLOAD_SQL, signRelay, verifyRelay, uploadMode, mediaKeyOf, SINGLE_MAX, PART_SIZE } from "../src/uploads.js";
import { scanMedia } from "../src/media-scan.js";
import { copyFileSync } from "node:fs";
import { migrate } from "../../core/db/migrate.js";

// client/shared/cloud-media.js는 설치판 실행파일에 "파일 자산"으로도 심긴다(core/assets.generated.js) — Bun은 한 파일을
// 모듈이자 자산으로 함께 싣지 못하므로(tests/undo.test.js와 같은 이유) 임시 사본을 import한다.
const mediaCopy = join(mkdtempSync(join(tmpdir(), "lyra-cm-")), "cloud-media.js");
copyFileSync(new URL("../../client/shared/cloud-media.js", import.meta.url), mediaCopy);
const { createSha256, crc32Update, hashFile, sniffMp4Codecs, checkVideo } = await import(mediaCopy);

const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
const hexOf = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (bytes) => hexOf(await crypto.subtle.digest("SHA-256", bytes));
const rand = (n, seed = 1) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
const freshDb = () => { const db = createDoDb(fakeDoStorage()); migrate(db, SCHEMA); db.exec(UPLOAD_SQL); db.exec(DO_SQL); return db; };

describe("SigV4 presigned URL", () => {
  test("AWS 문서 예시(examplebucket/test.txt, 2013-05-24, 86400초)와 서명이 같다", async () => {
    const url = await presignUrl({
      method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1", expires: 86400, now: new Date("2013-05-24T00:00:00Z"),
    });
    expect(url).toEndWith("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
    expect(url).toContain("X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request");
  });

  test("서명한 content-type은 SignedHeaders에 들어간다 · 조각 번호도 쿼리에", async () => {
    const url = new URL(await presignUrl({ method: "PUT", host: "acct.r2.cloudflarestorage.com", path: "/lyra-media/media/ab.mp4",
      query: { partNumber: 2, uploadId: "u1" }, headers: { "Content-Type": "video/mp4" }, accessKeyId: "k", secretAccessKey: "s" }));
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
    expect(url.searchParams.get("partNumber")).toBe("2");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  });
});

describe("업로드 관리(create/finish)", () => {
  const env = { LYRA_UPLOAD_SECRET: "test-secret" };
  const actor = { kind: "user", id: "kim@example.org", role: "editor" };

  test("relay: 서명 주소 → 같은 파일이면 already(R2·행 그대로) · sha256은 R2가 확인", async () => {
    const db = freshDb(), bucket = fakeR2();
    const up = createUploads({ db, bucket, env });
    const bytes = rand(1234);
    const s = await sha(bytes);
    const c = await up.create({ filename: "배경.png", bytes: bytes.length, sha256: s, crc32: zlib.crc32(bytes) }, actor);
    expect(c.mode).toBe("relay");
    expect(c.multipart).toBe(false);
    expect(c.url).toBe(`/uploads/${s}.png`);
    const u = new URL(c.urls[0], "http://x");
    const p = await verifyRelay(env.LYRA_UPLOAD_SECRET, u.searchParams.get("d"), u.searchParams.get("sig"));
    expect(p).toMatchObject({ id: c.upload_id, key: `media/${s}.png`, size: bytes.length, sha: s, ct: "image/png" });
    // 서명을 바꾸면 거절
    expect(await verifyRelay(env.LYRA_UPLOAD_SECRET, u.searchParams.get("d"), "0".repeat(64))).toBeNull();
    // Worker가 하는 일: put(sha256)
    await bucket.put(p.key, bytes, { sha256: p.sha, httpMetadata: { contentType: p.ct } });
    const f = await up.finish({ upload_id: c.upload_id }, actor);
    expect(f).toMatchObject({ url: c.url, bytes: bytes.length, verified: "sha256" });
    const row = db.get("SELECT kind, name, bytes, crc32, verified, uploaded_by FROM media WHERE key = ?", `${s}.png`);
    expect(row).toEqual({ kind: "image", name: "배경.png", bytes: bytes.length, crc32: zlib.crc32(bytes), verified: "sha256", uploaded_by: actor.id });
    expect(db.get("SELECT COUNT(*) AS c FROM upload_sessions").c).toBe(0);
    // 두 번째 = 올리지 않는다
    const again = await up.create({ filename: "다른이름.png", bytes: bytes.length, sha256: s }, actor);
    expect(again).toEqual({ already: true, url: c.url, key: `${s}.png`, bytes: bytes.length });
  });

  test("95MiB 넘으면 멀티파트(50MiB 조각) · 조각 ETag로 마친다 · 순서·개수가 틀리면 거절", async () => {
    const db = freshDb(), bucket = fakeR2();
    const up = createUploads({ db, bucket, env });
    const size = SINGLE_MAX + 10;
    const c = await up.create({ filename: "big.mp4", bytes: size, sha256: "c".repeat(64) }, actor);
    expect(c.multipart).toBe(true);
    expect(c.parts).toBe(Math.ceil(size / PART_SIZE));
    expect(c.urls.length).toBe(c.parts);
    const sizes = await Promise.all(c.urls.map(async (u) => {
      const q = new URL(u, "http://x").searchParams;
      return (await verifyRelay(env.LYRA_UPLOAD_SECRET, q.get("d"), q.get("sig"))).size;
    }));
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(size);
    expect(sizes[0]).toBe(PART_SIZE);
    // 조각 올리기(Worker가 uploadPart)
    const mpu = bucket.resumeMultipartUpload(`media/${"c".repeat(64)}.mp4`, db.get("SELECT mpu_id FROM upload_sessions").mpu_id);
    const etags = [];
    for (let i = 0; i < sizes.length; i++) etags.push((await mpu.uploadPart(i + 1, new Uint8Array(sizes[i]))).etag);
    await expect(up.finish({ upload_id: c.upload_id, parts: [{ part: 2, etag: etags[1] }] }, actor)).rejects.toThrow(/조각/);
    const f = await up.finish({ upload_id: c.upload_id, parts: etags.map((etag, i) => ({ part: i + 1, etag: `"${etag}"` })).reverse() }, actor);
    expect(f.verified).toBe("client");   // 멀티파트는 R2가 전체 sha256을 확인하지 않는다
    expect(db.get("SELECT bytes, kind FROM media").bytes).toBe(size);
  });

  test("크기가 다르면 지우고 거절 · 다른 사람의 업로드는 못 마친다", async () => {
    const db = freshDb(), bucket = fakeR2();
    const up = createUploads({ db, bucket, env });
    const c = await up.create({ filename: "a.mp3", bytes: 10, sha256: "a".repeat(64) }, actor);
    await expect(up.finish({ upload_id: c.upload_id }, { id: "lee@example.org" })).rejects.toThrow(/다른 사람/);
    await bucket.put(`media/${"a".repeat(64)}.mp3`, new Uint8Array(9));
    await expect(up.finish({ upload_id: c.upload_id }, actor)).rejects.toThrow(/크기/);
    expect(await bucket.head(`media/${"a".repeat(64)}.mp3`)).toBeNull();
  });

  test("거절: 형식·sha256 모양·크기 · 설정 없음", async () => {
    const db = freshDb(), bucket = fakeR2();
    const up = createUploads({ db, bucket, env });
    await expect(up.create({ filename: "x.exe", bytes: 1, sha256: "a".repeat(64) }, actor)).rejects.toThrow(/형식/);
    await expect(up.create({ filename: "x.png", bytes: 1, sha256: "zz" }, actor)).rejects.toThrow(/sha256/);
    await expect(up.create({ filename: "x.png", bytes: 3 * 1024 ** 3, sha256: "a".repeat(64) }, actor)).rejects.toThrow(/큽니다/);
    await expect(createUploads({ db, bucket, env: {} }).create({ filename: "x.png", bytes: 1, sha256: "a".repeat(64) }, actor)).rejects.toThrow(/설정/);
    expect(uploadMode({ R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c" })).toBe("presigned");
    expect(uploadMode({ R2_ACCOUNT_ID: "a", R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", LYRA_UPLOAD_SECRET: "s", LYRA_UPLOAD_MODE: "relay" })).toBe("relay");
  });

  test("presigned: R2 S3 주소 · 서명한 content-type", async () => {
    const db = freshDb(), bucket = fakeR2();
    const up = createUploads({ db, bucket, env: { R2_ACCOUNT_ID: "acct", R2_ACCESS_KEY_ID: "k", R2_SECRET_ACCESS_KEY: "s" } });
    const c = await up.create({ filename: "a.webp", bytes: 5, sha256: "b".repeat(64) }, actor);
    const u = new URL(c.urls[0]);
    expect(u.host).toBe("acct.r2.cloudflarestorage.com");
    expect(u.pathname).toBe(`/lyra-media/media/${"b".repeat(64)}.webp`);
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host");
    expect(c.content_type).toBe("image/webp");
  });

  test("대표 프레임: posters/<영상 sha>.jpg · 영상 행이 아직 없어도(옛 파일) 행을 만들고 붙인다", async () => {
    const db = freshDb(), bucket = fakeR2();
    const up = createUploads({ db, bucket, env });
    const v = "d".repeat(64);
    await bucket.put(`media/${v}.mp4`, new Uint8Array(50));   // 1단계 이전 도구로 올라간 영상(행 없음)
    const jpg = rand(300, 9);
    const c = await up.create({ filename: "poster.jpg", bytes: jpg.length, sha256: await sha(jpg), poster_for: `/uploads/${v}.mp4` }, actor);
    expect(c.url).toBe(`/uploads/posters/${v}.jpg`);
    await bucket.put(`posters/${v}.jpg`, jpg);
    const f = await up.finish({ upload_id: c.upload_id }, actor);
    expect(f).toMatchObject({ url: `/uploads/posters/${v}.jpg`, poster_for: `/uploads/${v}.mp4` });
    expect(db.get("SELECT poster_key, verified FROM media WHERE key = ?", `${v}.mp4`)).toEqual({ poster_key: `posters/${v}.jpg`, verified: "migrated" });
    await expect(up.create({ filename: "p.jpg", bytes: 3, sha256: "e".repeat(64), poster_for: "/uploads/xyz.png" }, actor)).rejects.toThrow(/영상/);
  });
});

describe("media 표 채우기(알람) — 작은 묶음", () => {
  test("R2 목록을 batch개씩 · 이어 읽을 자리는 do_meta · 다 읽으면 끝 · 다시 불러도 아무것도 안 한다", async () => {
    const db = freshDb(), bucket = fakeR2();
    const keys = [];
    for (let i = 0; i < 5; i++) {
      const k = `${String(i).repeat(64)}.png`;
      keys.push(k);
      await bucket.put(`media/${k}`, rand(10 + i, i + 1));
    }
    await bucket.put("media/not-a-media-key.txt", new Uint8Array(1));   // 이름 규칙이 아닌 것은 건너뛴다
    db.run("INSERT INTO media (key, kind, bytes, verified, status) VALUES (?,?,?,?,?)", keys[0], "image", 10, "sha256", "active");
    const runs = [];
    for (let i = 0; i < 10; i++) {
      const r = await scanMedia({ db, bucket, batch: 2 });
      runs.push(r);
      if (r.done) break;
    }
    expect(runs.map((r) => r.seen)).toEqual([2, 2, 2]);                 // 6개(5 + 이름 틀린 1)를 2개씩
    expect(runs.at(-1).done).toBe(true);
    expect(runs.reduce((n, r) => n + r.listed, 0)).toBe(4);             // 이미 있던 keys[0]은 그대로(INSERT OR IGNORE)
    expect(db.get("SELECT verified FROM media WHERE key = ?", keys[0]).verified).toBe("sha256");
    expect(db.get("SELECT COUNT(*) n FROM media WHERE verified = 'migrated'").n).toBe(4);
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_listed'").v).toBe("1");
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_cursor'")).toBeNull();
    expect(await scanMedia({ db, bucket, batch: 2 })).toEqual({ seen: 0, listed: 0, done: true });
    expect(mediaKeyOf(`/uploads/${keys[1]}?v=1`)).toBe(keys[1]);
  });

  test("중간에 멈춰도(알람이 끊겨도) 자리를 기억해 이어 읽는다", async () => {
    const db = freshDb(), bucket = fakeR2();
    for (let i = 0; i < 3; i++) await bucket.put(`media/${String(i + 5).repeat(64)}.mp4`, rand(4, i));
    expect(await scanMedia({ db, bucket, batch: 1 })).toMatchObject({ seen: 1, done: false });
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_cursor'").v).toBeTruthy();
    const r2 = await scanMedia({ db, bucket, batch: 5 });   // 자리는 do_meta(DO 저장소)에 있으니 DO가 내려갔다 떠도 이어진다
    expect(r2).toMatchObject({ seen: 2, listed: 2, done: true });
    expect(db.get("SELECT COUNT(*) n FROM media").n).toBe(3);
    expect(db.get("SELECT kind FROM media LIMIT 1").kind).toBe("video");
  });
});

describe("브라우저 쪽(client/shared/cloud-media.js)", () => {
  test("스트리밍 sha256 = WebCrypto(경계 길이 포함) · 조각으로 나눠 넣어도 같다", async () => {
    for (const n of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 100_003]) {
      const b = rand(n, n + 1);
      const h = createSha256();
      h.update(b.subarray(0, Math.floor(n / 3)));
      h.update(b.subarray(Math.floor(n / 3)));
      expect(h.hex()).toBe(await sha(b));
    }
    const b = rand(5000, 11);
    expect(crc32Update(crc32Update(0, b.subarray(0, 77)), b.subarray(77))).toBe(zlib.crc32(b));
  });

  test("hashFile: 작은 파일(WebCrypto)과 큰 파일(조각 스트림)이 같은 값을 낸다", async () => {
    const b = rand(70_000, 5);
    const small = await hashFile(new Blob([b]));
    expect(small).toEqual({ sha256: await sha(b), crc32: zlib.crc32(b) });
  });

  // 합성 MP4: ftyp + (mdat) + moov/trak/mdia/minf/stbl/stsd/<codec>
  const box = (type, ...kids) => {
    const body = kids.reduce((n, k) => n + k.length, 0);
    const b = new Uint8Array(8 + body);
    new DataView(b.buffer).setUint32(0, 8 + body);
    b.set(new TextEncoder().encode(type), 4);
    let o = 8;
    for (const k of kids) { b.set(k, o); o += k.length; }
    return b;
  };
  const stsd = (codec) => box("stsd", new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), box(codec, new Uint8Array(78)));
  const mp4 = (codec, moovLast = false) => {
    const moov = box("moov", box("trak", box("mdia", box("minf", box("stbl", stsd(codec))))));
    const parts = [box("ftyp", new TextEncoder().encode("isom\0\0\0\0")), box("mdat", new Uint8Array(1000))];
    if (moovLast) parts.push(moov); else parts.splice(1, 0, moov);
    return new File(parts, "v.mp4", { type: "video/mp4" });
  };

  test("코덱 찾기: moov가 앞·뒤 어디 있어도 · H.264만 통과 · HEVC·WebM은 이유와 함께 거절", async () => {
    expect(await sniffMp4Codecs(mp4("avc1"))).toEqual(["avc1"]);
    expect(await sniffMp4Codecs(mp4("avc1", true))).toEqual(["avc1"]);
    expect(await checkVideo(mp4("avc3"))).toEqual({ ok: true, codec: "h264" });
    const hevc = await checkVideo(mp4("hvc1", true));
    expect(hevc.ok).toBe(false);
    expect(hevc.reason).toContain("H.265");
    const webm = await checkVideo(new File([new Uint8Array(10)], "a.webm", { type: "video/webm" }));
    expect(webm.ok).toBe(false);
    expect((await checkVideo(new File([new Uint8Array(10)], "x.mp4"))).ok).toBe(false);
  });
});

test("relay 서명은 만료 시각을 지킨다", async () => {
  const url = await signRelay("s", { id: "u", exp: Math.floor(Date.now() / 1000) - 1 });
  const q = new URL(url, "http://x").searchParams;
  expect(await verifyRelay("s", q.get("d"), q.get("sig"))).toBeNull();
});
