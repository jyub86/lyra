// 2단계 ② 클라우드 편집 경로의 순수 논리 — 서명·zip·업로드 관리·media 채우기·내보내기 토큰·브라우저 해시/코덱 검사.
// 실제 workerd·R2·Browser Run 위의 동작은 test/e2e-local.js(wrangler dev)가 확인한다.
import { test, expect, describe } from "bun:test";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as zlib from "node:zlib";
import { unzipSync } from "fflate";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb } from "../src/do-runtime.js";
import { presignUrl } from "../src/sigv4.js";
import { planZip, writeZip, crc32 } from "../src/zip-stream.js";
import { createUploads, UPLOAD_SQL, signRelay, verifyRelay, uploadMode, mediaKeyOf, SINGLE_MAX, PART_SIZE } from "../src/uploads.js";
import { scanMedia, crc32OfStream } from "../src/media-scan.js";
import { EXPORT_SQL, mintExportToken, readExportToken, dropExportToken, packageManifest } from "../src/exports-do.js";
import { renderHeaders, exportPageUrl } from "../src/exports-worker.js";
import { copyFileSync } from "node:fs";
import { migrate } from "../../core/db/migrate.js";
import { setup } from "../../tests/_setup.js";

// client/shared/cloud-media.js는 설치판 실행파일에 "파일 자산"으로도 심긴다(core/assets.generated.js) — Bun은 한 파일을
// 모듈이자 자산으로 함께 싣지 못하므로(tests/undo.test.js와 같은 이유) 임시 사본을 import한다.
const mediaCopy = join(mkdtempSync(join(tmpdir(), "lyra-cm-")), "cloud-media.js");
copyFileSync(new URL("../../client/shared/cloud-media.js", import.meta.url), mediaCopy);
const { createSha256, crc32Update, hashFile, sniffMp4Codecs, checkVideo } = await import(mediaCopy);

const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
const hexOf = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (bytes) => hexOf(await crypto.subtle.digest("SHA-256", bytes));
const rand = (n, seed = 1) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
const freshDb = () => { const db = createDoDb(fakeDoStorage()); migrate(db, SCHEMA); db.exec(UPLOAD_SQL); db.exec(EXPORT_SQL); return db; };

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

describe("스트리밍 zip(.lyra)", () => {
  test("작은 항목(data) + 스트림 항목(open)을 이어 쓰면 fflate·unzip이 그대로 읽고 CRC가 맞다", async () => {
    const a = new TextEncoder().encode(JSON.stringify({ format: "worship-service/v2", title: "합성" }));
    const big = rand(300_000, 7);
    const entries = [
      { name: "service.json", size: a.length, crc32: crc32(a), data: a },
      { name: "assets/" + "a".repeat(64) + ".bin", size: big.length, crc32: zlib.crc32(big), open: async () => new Response(big).body },
    ];
    const plan = planZip(entries, new Date("2026-12-06T10:00:00Z"));
    const ts = new TransformStream();
    const [out] = await Promise.all([new Response(ts.readable).arrayBuffer(), writeZip(plan, ts.writable)]);
    const zip = new Uint8Array(out);
    expect(zip.length).toBe(plan.total);   // content-length를 미리 알 수 있다
    const files = unzipSync(zip);
    expect(new TextDecoder().decode(files["service.json"])).toContain("worship-service/v2");
    expect(files[entries[1].name]).toEqual(big);
    // 시스템 unzip(-t: CRC 검사) — 있으면 같이 본다
    if (Bun.which("unzip")) {
      const dir = mkdtempSync(join(tmpdir(), "lyra-zip-"));
      try {
        writeFileSync(join(dir, "t.lyra"), zip);
        const r = Bun.spawnSync(["unzip", "-tq", join(dir, "t.lyra")]);
        expect(r.exitCode).toBe(0);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });

  test("JS crc32 = zlib.crc32 · 크기가 틀린 항목은 쓰다가 멈춘다", async () => {
    const b = rand(10_001, 3);
    expect(crc32(b)).toBe(zlib.crc32(b));
    expect(crc32(b.subarray(5000), crc32(b.subarray(0, 5000)))).toBe(zlib.crc32(b));
    const plan = planZip([{ name: "x", size: 5, crc32: 0, data: new Uint8Array(4) }]);
    const ts = new TransformStream();
    const drain = new Response(ts.readable).arrayBuffer().catch(() => null);
    await expect(writeZip(plan, ts.writable)).rejects.toThrow(/크기/);
    await drain;
    expect(() => planZip([{ name: "x", size: 1 }])).toThrow(/CRC32/);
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

describe("media 표 채우기(알람)", () => {
  test("R2 목록 → 행(한 번만) · CRC32는 예산만큼씩 · 없는 파일은 deleted", async () => {
    const db = freshDb(), bucket = fakeR2();
    const files = [rand(100, 1), rand(200, 2), rand(300, 3)];
    const keys = [];
    for (const [i, b] of files.entries()) {
      const k = `${String(i).repeat(64)}.png`;
      keys.push(k);
      await bucket.put(`media/${k}`, b);
    }
    await bucket.put("media/not-a-media-key.txt", new Uint8Array(1));
    const r1 = await scanMedia({ db, bucket, budget: 350 });
    expect(r1).toMatchObject({ listed: 3, filled: 2, bytes: 300, remaining: 1 });   // 작은 것부터 100+200 → 다음 300은 예산 350을 넘는다
    expect((await scanMedia({ db, bucket, budget: 1 })).filled).toBe(1);             // 예산보다 커도 한 번에 최소 1개는 한다
    db.run("UPDATE media SET crc32 = NULL WHERE key = ?", keys[2]);
    expect(db.get("SELECT crc32 FROM media WHERE key = ?", keys[0]).crc32).toBe(zlib.crc32(files[0]));
    await bucket.delete(`media/${keys[2]}`);
    const r2 = await scanMedia({ db, bucket });
    expect(r2).toMatchObject({ listed: 0, filled: 0, remaining: 0 });
    expect(db.get("SELECT status FROM media WHERE key = ?", keys[2]).status).toBe("deleted");
    expect(await crc32OfStream(new Response(files[1]).body)).toBe(zlib.crc32(files[1]));
  });
});

describe("내보내기(DO 쪽)", () => {
  test("1회용 토큰: 해시만 저장 · 3분 뒤 만료 · 지우면 끝", async () => {
    const db = freshDb();
    const t0 = new Date("2026-12-06T10:00:00Z");
    const token = await mintExportToken(db, { service_id: "S1", actor: { id: "kim@example.org" }, now: t0 });
    expect(token).toMatch(/^[0-9a-f]{48}$/);
    expect(db.get("SELECT token_hash FROM export_tokens").token_hash).not.toBe(token);
    expect(await readExportToken(db, token, new Date(t0.getTime() + 60_000))).toEqual({ service_id: "S1" });
    expect(await readExportToken(db, token, new Date(t0.getTime() + 4 * 60_000))).toBeNull();
    expect(await readExportToken(db, "nope", t0)).toBeNull();
    await dropExportToken(db, token);
    expect(await readExportToken(db, token, t0)).toBeNull();
  });

  test("굽는 브라우저 헤더: 로컬 = 개발 우회(localhost만) · 배포 = 서비스 토큰 · 없으면 null", () => {
    expect(renderHeaders({ LYRA_DEV_AUTH_BYPASS: "1" }, "http://127.0.0.1:8787", "t")).toEqual({ "x-lyra-export-token": "t", "x-lyra-dev-bot": "export-render" });
    expect(renderHeaders({ LYRA_DEV_AUTH_BYPASS: "1" }, "https://lyra.example.org", "t")).toBeNull();
    expect(renderHeaders({ LYRA_EXPORT_CLIENT_ID: "id", LYRA_EXPORT_CLIENT_SECRET: "sec" }, "https://lyra.example.org", "t"))
      .toEqual({ "x-lyra-export-token": "t", "CF-Access-Client-Id": "id", "CF-Access-Client-Secret": "sec" });
    expect(exportPageUrl("https://h", { service_id: "S", slide_ids: ["a", "b"], numbers: false })).toBe("https://h/export/?service_id=S&ids=a%2Cb");
  });

  test(".lyra 매니페스트: 첨부는 R2 키 그대로 · CRC 없는 첨부는 pending · 참조만이면 파일명에 _참조만", async () => {
    const db = freshDb();
    const k1 = `${"1".repeat(64)}.png`, k2 = `${"2".repeat(64)}.mp4`;
    db.run("INSERT INTO media (key, kind, bytes, crc32, status) VALUES (?,?,?,?,?)", k1, "image", 10, 123, "active");
    db.run("INSERT INTO media (key, kind, bytes, status) VALUES (?,?,?,?)", k2, "video", 20, "active");
    // 도구는 시험 공용 런타임으로 싣고(tests/_setup.js), 부를 때는 DO 모양의 ctx를 넘긴다(클라우드와 같은 조건).
    const { reg } = await setup();
    const execute = reg.execute;
    const storage = { async head(key) { const k = key.replace(/^uploads\//, ""); const r = db.get("SELECT bytes FROM media WHERE key = ?", k); return r ? { size: r.bytes } : null; } };
    const ctx = { db, storage, local: false, events: { publish() {} }, actor: { kind: "user", id: "kim@example.org", role: "admin" } };
    const svc = await execute("create_service", { title: "합성", date: "2026-12-06", worship_part: "1부" }, ctx);
    await execute("add_slide", { service_id: svc.service_id, background: { type: "video", url: `/uploads/${k2}` }, elements: [{ type: "image", url: `/uploads/${k1}`, x: 0, y: 0, w: 1, h: 1 }] }, ctx);
    const m = await packageManifest(ctx, { service_id: svc.service_id });
    expect(m.filename).toBe("2026-12-06_1부_합성.lyra");
    expect(m.entries).toEqual([{ name: `assets/${k1}`, r2_key: `media/${k1}`, size: 10, crc32: 123 }]);
    expect(m.pending).toEqual([k2]);
    expect(JSON.parse(m.service_json).asset_refs.map((r) => r.sha256)).toEqual(expect.arrayContaining(["1".repeat(64), "2".repeat(64)]));
    const ref = await packageManifest(ctx, { service_id: svc.service_id, include_assets: false });
    expect(ref.filename).toEndWith("_참조만.lyra");
    expect(ref.entries).toEqual([]);
    expect(ref.pending).toEqual([]);
    expect(mediaKeyOf(`/uploads/${k1}?v=1`)).toBe(k1);
  });

  test(".lyra 매니페스트: R2에만 있고 media 행이 없는 파일(스캔 뒤에 옮겨진 것)은 그 자리에서 행을 만들고 pending · R2 head는 모르는 키만 한 번씩", async () => {
    const db = freshDb();
    const k3 = `${"3".repeat(64)}.png`, gone = `${"4".repeat(64)}.png`, known = `${"5".repeat(64)}.png`;
    db.run("INSERT INTO media (key, kind, bytes, crc32, status) VALUES (?,?,?,?,?)", known, "image", 7, 99, "active");
    const { reg } = await setup();
    const r2 = new Map([[`uploads/${k3}`, { size: 33, uploaded: new Date("2026-11-01T00:00:00Z") }], [`uploads/${known}`, { size: 7 }]]);
    const heads = [];
    const ctx = { db, storage: { async head(key) { heads.push(key); return r2.get(key) ?? null; } }, local: false, events: { publish() {} },
      actor: { kind: "user", id: "kim@example.org", role: "admin" } };
    const svc = await reg.execute("create_service", { title: "합성", date: "2026-12-06", worship_part: "1부" }, ctx);
    await reg.execute("add_slide", { service_id: svc.service_id, elements: [
      { type: "image", url: `/uploads/${k3}`, x: 0, y: 0, w: 0.5, h: 1 }, { type: "image", url: `/uploads/${gone}`, x: 0.5, y: 0, w: 0.5, h: 1 },
      { type: "image", url: `/uploads/${known}`, x: 0, y: 0, w: 0.1, h: 0.1 }] }, ctx);
    heads.length = 0;
    const m = await packageManifest(ctx, { service_id: svc.service_id });
    expect(heads.sort()).toEqual([`uploads/${k3}`, `uploads/${gone}`].sort());   // 표에 있는 known은 R2에 묻지 않는다
    expect(m.entries.map((e) => e.name)).toEqual([`assets/${known}`]);
    expect(m.pending).toEqual([k3]);          // 예전에는 "파일 없음"으로 조용히 빠졌다
    expect(m.skipped.map((x) => x.url)).toEqual([`/uploads/${gone}`]);
    expect(db.get("SELECT kind, bytes, verified, status, uploaded_at FROM media WHERE key = ?", k3))
      .toEqual({ kind: "image", bytes: 33, verified: "migrated", status: "active", uploaded_at: "2026-11-01T00:00:00.000Z" });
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
