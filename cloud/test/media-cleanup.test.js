// 올린 영상·음원 자동 정리(cloud/src/media-cleanup.js) — 합성 데이터만.
// 규칙(28일 · 처음 켠 날 · 지우지 않는 것) · 스위치(off/report/delete) · 안전장치(발표 중 · 색인 · 다시 확인 · 상한 · R2 실패) · 다음 실행 시각.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL } from "../src/do-runtime.js";
import { UPLOAD_SQL } from "../src/uploads.js";
import { migrateMediaLibrary, refreshUsage, listMedia, useMedia, deletedMediaIn } from "../src/media-library.js";
import { migrateCleanup, libraryRef, cleanupMode, cleanupMax, retentionContext, planCleanup, recheckDue, serviceRefsAmong, runCleanup, cleanupReport, nextRunAt, dueNow, markRan, noteDeleteSeen, testClockAllowed } from "../src/media-cleanup.js";
import { markServiceUsed, recordPutMedia } from "../src/media-library.js";
import { createUploads } from "../src/uploads.js";
import { isValidDay, retentionOf, lastUsedDay, retentionText, UNREADABLE_DATE } from "../../core/lib/media-retention.js";
import { migrate } from "../../core/db/migrate.js";
import { migrateLibrary } from "../src/library.js";

const SINCE = "2026-12-01";            // 처음 켠 날(시험마다 고정 — 진짜 오늘과 무관하게)
const NOW = new Date("2027-03-01T03:00:00Z");   // KST 2027-03-01 정오
const SHA = (n) => n.toString(16).padStart(64, "0");
const REAL_TODAY = () => new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);   // 바닥·seen·하룻밤 상한은 진짜 시계

async function world() {
  const db = createDoDb(fakeDoStorage());
  migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
  db.exec(DO_SQL); db.exec(UPLOAD_SQL); migrateMediaLibrary(db); migrateLibrary(db); migrateCleanup(db); migrateCleanup(db);
  db.run("INSERT INTO do_meta (k, v) VALUES ('media_retention_since', ?)", SINCE);
  db.run("INSERT INTO do_meta (k, v) VALUES ('media_retention_seen', ?)", REAL_TODAY());   // delete를 이어서 켜 둔 상태(끊기지 않음)
  const bucket = fakeR2();
  const files = {};
  const file = async (name, n, ext, kind, extra = {}) => {
    const key = `${SHA(n)}.${ext}`;
    await bucket.put(`media/${key}`, new Uint8Array(1000 + n));
    if (extra.poster) await bucket.put(`posters/${SHA(n)}.jpg`, new Uint8Array(10));
    db.run("INSERT INTO media (key, kind, name, bytes, verified, uploaded_at, uploaded_by, last_used_on, pinned, pin_reason, poster_key) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      key, kind, `합성 ${name}.${ext}`, 1000 + n, "client", extra.uploaded || "2026-10-01T00:00:00Z", "editor@example.org", extra.last || null,
      extra.pin ? 1 : 0, extra.pin || null, extra.poster ? `posters/${SHA(n)}.jpg` : null);
    files[name] = { key, url: `/uploads/${key}` };
    return files[name];
  };
  const now = new Date().toISOString();
  let sn = 0;
  const service = (title, date, { bg = null, els = [], tracks = null } = {}) => {
    const id = `S${++sn}`;
    db.run("INSERT INTO services (id, title, date, worship_part, theme_id, created_at, updated_at, tracks) VALUES (?,?,?,?,?,?,?,?)", id, title, date, "1부", "dark-blue", now, `${date}T03:00:00.000Z`, tracks ? JSON.stringify(tracks) : null);
    db.run("INSERT INTO slides (id, service_id, position, background, elements, transition) VALUES (?,?,?,?,?,?)", `${id}-1`, id, 0, bg ? JSON.stringify(bg) : null, JSON.stringify(els), "fade");
    return id;
  };
  return { db, bucket, files, file, service };
}

async function standard() {
  const w = await world();
  const { file, service, db } = w;
  await file("옛 영상", 1, "mp4", "video", { poster: true });           // 지난 예배(2026-11)에서만 — 지울 차례(켠 날 + 28 = 12-29 지남)
  await file("옛 음원", 2, "mp3", "audio");                            // 어디에도 안 씀 — 지울 차례
  await file("다가오는 영상", 3, "mp4", "video");                       // 다가오는 예배(2027-03-08) — 그 예배 + 28일까지
  await file("막 고른 음원", 4, "m4a", "audio", { last: "2027-02-25" });  // 4일 전에 고름 — 24일 남음
  await file("배경 영상", 5, "mp4", "video");                           // 저장한 배경
  await file("템플릿 영상", 6, "mp4", "video");                         // 디자인 템플릿
  await file("Base 음원", 7, "mp3", "audio");                           // 제목에 Base가 든 예배
  await file("설정 Base 영상", 8, "mp4", "video");                      // weekly_base_service_id 예배
  await file("옛 이미지", 9, "png", "image");                           // 이미지는 지우지 않는다
  await file("라이브러리", 10, "webp", "image", { pin: "library" });
  await file("고정 영상", 11, "mp4", "video", { pin: "manual" });
  await file("옛 영상2", 12, "mp4", "video");                           // 어디에도 안 씀 — 지울 차례
  const f = w.files;
  service("합성 지난 예배", "2026-11-15", { bg: { type: "video", url: f["옛 영상"].url }, els: [{ type: "image", url: f["옛 이미지"].url }] });
  service("합성 다음 주 예배", "2027-03-08", { els: [{ type: "video", url: f["다가오는 영상"].url }] });
  service("합성 예배 Base", "2026-09-06", { tracks: [{ id: "t", url: f["Base 음원"].url, name: "합성 Base 전주" }] });
  const baseId = service("합성 주보 원본", "2026-09-01", { bg: { type: "video", url: f["설정 Base 영상"].url } });
  db.run("INSERT INTO settings (key, value) VALUES ('weekly_base_service_id', ?)", baseId);
  db.run("INSERT INTO settings (key, value) VALUES ('backgrounds', ?)", JSON.stringify([{ id: "b1", name: "합성 물결", background: { type: "video", url: f["배경 영상"].url } }]));
  db.run("INSERT INTO templates (id, name, description, kind, produces, params_schema, spec) VALUES (?,?,?,?,?,?,?)", "tpl-x", "합성 가사 디자인", "", "custom", "slides", "{}",
    JSON.stringify({ background: { type: "video", url: f["템플릿 영상"].url }, elements: [] }));
  refreshUsage(db, { now: () => NOW });
  return w;
}
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const statusOf = (db, key) => db.get("SELECT status FROM media WHERE key = ?", key)?.status;

describe("자동 정리 — 스위치", () => {
  test("모드 읽기: 비었거나 모르는 값 = off · 상한 기본 10", () => {
    expect(cleanupMode({})).toBe("off");
    expect(cleanupMode({ LYRA_MEDIA_CLEANUP: "DELETE" })).toBe("delete");
    expect(cleanupMode({ LYRA_MEDIA_CLEANUP: "yes" })).toBe("off");
    expect(cleanupMax({})).toBe(10);
    expect(cleanupMax({ LYRA_MEDIA_CLEANUP_MAX: "3" })).toBe(3);
    expect(cleanupMax({ LYRA_MEDIA_CLEANUP_MAX: "999" })).toBe(100);
  });

  test("off = 아무것도 안 한다 · 화면 policy {}", async () => {
    const { db, bucket } = await standard();
    const before = bucket.objects.size;
    expect((await runCleanup({ db, bucket, mode: "off", now: () => NOW })).outcome).toBe("off");
    expect(bucket.objects.size).toBe(before);
    expect(retentionContext(db, "off").policy).toEqual({});
    const r = listMedia(db, { kind: "video" }, { now: () => NOW, rc: retentionContext(db, "off") });
    expect(r.items.every((it) => it.retention.auto_delete === false)).toBe(true);
  });

  test("처음 켠 날은 delete를 처음 볼 때 한 번 남긴다(진짜 오늘) — report는 남기지 않는다", async () => {
    const { db } = await world();
    db.run("DELETE FROM do_meta WHERE k = 'media_retention_since'");
    expect(retentionContext(db, "report", new Date("2030-01-01"), { plan: true })).toMatchObject({ hypothetical: true });
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_retention_since'")).toBeNull();
    const rc = retentionContext(db, "delete", new Date("2030-01-01"));
    expect(rc.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(rc.since < "2030-01-01").toBe(true);   // 시험 시계가 아니라 진짜 시계
    expect(retentionContext(db, "delete").since).toBe(rc.since);
  });

  test("report = 화면은 꺼짐과 같다(지우지 않을 것을 '며칠 뒤 삭제'라 하지 않는다) · 보고만 '오늘 켜면'으로", async () => {
    const { db, bucket, files: f } = await standard();
    db.run("DELETE FROM do_meta WHERE k = 'media_retention_since'");
    const screen = listMedia(db, { kind: "video" }, { now: () => NOW, rc: retentionContext(db, "report", NOW) });
    expect(screen.items.length).toBeGreaterThan(0);
    expect(screen.items.every((it) => it.retention.auto_delete === false)).toBe(true);
    expect(listMedia(db, { urls: [f["옛 음원"].url] }, { now: () => NOW, rc: retentionContext(db, "report", NOW) }).items[0].retention.auto_delete).toBe(false);
    const rep = cleanupReport(db, "report", 10, NOW);
    expect(rep.hypothetical).toBe(true);
    expect(rep.due).toEqual([]);   // 오늘 켜면 28일 동안은 아무것도 안 지운다
    const first = rep.upcoming.slice(0, 3).map((d) => d.name).sort();
    expect(first).toEqual(["합성 옛 영상.mp4", "합성 옛 영상2.mp4", "합성 옛 음원.mp3"].sort());
    expect(rep.upcoming[0].delete_on).toBe(retentionContext(db, "report", NOW, { plan: true }).since.replace(/^(\d+)-(\d+)-(\d+)$/, (m) => new Date(Date.parse(m + "T00:00:00Z") + 28 * 86400000).toISOString().slice(0, 10)));
    expect(rep.upcoming.some((d) => /배경 영상|템플릿 영상|Base|이미지|라이브러리|고정/.test(d.name))).toBe(false);
    const r = await runCleanup({ db, bucket, mode: "report", now: () => NOW });
    expect(r).toMatchObject({ outcome: "reported", due: 0, hypothetical: true });
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_retention_since'")).toBeNull();
    expect(JSON.parse(db.get("SELECT detail FROM media_cleanup_log ORDER BY id DESC").detail).length).toBeGreaterThanOrEqual(3);
  });
});

describe("자동 정리 — 무엇을 지우나", () => {
  test("계획: 지울 차례 = 지난 예배에서만 쓴 영상 · 안 쓴 음원·영상(오래된 순) — 다가오는 예배 · 막 고른 것 · 이미지 · 라이브러리 · 고정 · 저장한 배경 · 템플릿 · Base는 아니다", async () => {
    const { db, files: f } = await standard();
    const plan = planCleanup(db, retentionContext(db, "delete"), NOW);
    const names = plan.due.map((d) => d.name);
    expect(names.sort()).toEqual(["합성 옛 영상.mp4", "합성 옛 영상2.mp4", "합성 옛 음원.mp3"].sort());
    expect(plan.due.every((d) => d.delete_on === "2026-12-29")).toBe(true);   // 켠 날(12-01) + 28
    const upcoming = listMedia(db, { urls: [f["다가오는 영상"].url, f["막 고른 음원"].url, f["배경 영상"].url, f["템플릿 영상"].url, f["Base 음원"].url, f["설정 Base 영상"].url, f["고정 영상"].url] },
      { now: () => NOW, rc: retentionContext(db, "delete") }).items;
    const by = Object.fromEntries(upcoming.map((it) => [it.name, it.retention]));
    expect(by["합성 다가오는 영상.mp4"]).toMatchObject({ auto_delete: true, delete_on: "2027-04-05", days_left: 35 });   // 03-08 + 28
    expect(by["합성 막 고른 음원.m4a"]).toMatchObject({ days_left: 24 });
    expect(by["합성 배경 영상.mp4"]).toMatchObject({ auto_delete: false, keep: "저장한 배경" });
    expect(by["합성 템플릿 영상.mp4"]).toMatchObject({ auto_delete: false, keep: "디자인 템플릿" });
    expect(by["합성 Base 음원.mp3"]).toMatchObject({ auto_delete: false, keep: "Base 예배" });
    expect(by["합성 설정 Base 영상.mp4"]).toMatchObject({ auto_delete: false, keep: "Base 예배" });
    expect(by["합성 고정 영상.mp4"]).toMatchObject({ auto_delete: false, keep: "고정" });
  });

  test("28일 경계는 한국 시각 — 지우는 날 KST 0시 1초 전엔 차례가 아니고, 0시에 차례", async () => {
    const { db } = await standard();
    const rc = retentionContext(db, "delete");
    expect(planCleanup(db, rc, new Date("2026-12-28T14:59:59Z")).due.length).toBe(0);   // KST 12-28 23:59:59
    expect(planCleanup(db, rc, new Date("2026-12-28T15:00:00Z")).due.length).toBe(3);   // KST 12-29 00:00 = 켠 날 12-01 + 28
    // 마지막으로 쓴 예배 날짜 + 28: 11-15 예배만 쓴 영상은 켠 날 바닥이 없으면 12-13
    db.run("UPDATE do_meta SET v = '2026-10-01' WHERE k = 'media_retention_since'");
    const rc2 = retentionContext(db, "delete");
    const at = (iso) => planCleanup(db, rc2, new Date(iso)).due.map((d) => d.name);
    expect(at("2026-12-12T14:59:59Z")).not.toContain("합성 옛 영상.mp4");
    expect(at("2026-12-12T15:00:00Z")).toContain("합성 옛 영상.mp4");
  });

  test("경계 날: 지우는 날 하루 전엔 안 지우고, 그날 지운다", async () => {
    const { db, bucket, files: f } = await standard();
    const day = (d) => new Date(`${d}T03:00:00Z`);
    expect(planCleanup(db, retentionContext(db, "delete"), day("2026-12-28")).due.length).toBe(0);
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => day("2026-12-29") });
    expect(r.deleted).toBe(3);
    expect(bucket.objects.has(`media/${f["옛 음원"].key}`)).toBe(false);
  });

  test("report = 기록만(아무것도 안 지운다) · 기록에 차례 수·크기", async () => {
    const { db, bucket } = await standard();
    const before = bucket.objects.size;
    const r = await runCleanup({ db, bucket, mode: "report", now: () => NOW });
    expect(r).toMatchObject({ outcome: "reported", due: 3 });
    expect(bucket.objects.size).toBe(before);
    expect(bucket.calls.some(([op]) => op === "delete")).toBe(false);
    const log = db.get("SELECT mode, outcome, due, deleted, bytes FROM media_cleanup_log ORDER BY id DESC");
    expect(log).toMatchObject({ mode: "report", outcome: "reported", due: 3, deleted: 0, bytes: 1001 + 1002 + 1012 });
  });

  test("delete = R2(영상 + 대표 프레임)에서 지우고 행은 deleted로 남긴다 · 나머지는 그대로", async () => {
    const { db, bucket, files: f } = await standard();
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r).toMatchObject({ outcome: "done", due: 3, deleted: 3 });
    for (const n of ["옛 영상", "옛 음원", "옛 영상2"]) {
      expect(bucket.objects.has(`media/${f[n].key}`)).toBe(false);
      expect(statusOf(db, f[n].key)).toBe("deleted");
    }
    expect(bucket.objects.has(`posters/${SHA(1)}.jpg`)).toBe(false);
    for (const n of ["다가오는 영상", "막 고른 음원", "배경 영상", "템플릿 영상", "Base 음원", "설정 Base 영상", "옛 이미지", "라이브러리", "고정 영상"]) {
      expect(bucket.objects.has(`media/${f[n].key}`)).toBe(true);
      expect(statusOf(db, f[n].key)).toBe("active");
    }
    // 목록에서 빠지고, 이미 쓰던 자리엔 지워졌다고(status deleted)
    expect(listMedia(db, { kind: "video" }, { now: () => NOW }).items.some((it) => it.name === "합성 옛 영상.mp4")).toBe(false);
    expect(listMedia(db, { urls: [f["옛 영상"].url] }, { now: () => NOW }).items[0].status).toBe("deleted");
    // 두 번째 실행은 지울 것이 없다
    expect((await runCleanup({ db, bucket, mode: "delete", now: () => NOW })).deleted).toBe(0);
  });

  test("한 번에 상한(max)개 — 지우는 날이 이른 것부터", async () => {
    const { db, bucket, file } = await standard();
    await file("더 옛 음원", 20, "mp3", "audio", { last: "2026-12-20" });   // 지우는 날 2027-01-17
    db.run("UPDATE media SET last_used_on = '2027-01-01' WHERE name = '합성 옛 음원.mp3'");   // 01-29
    const r = await runCleanup({ db, bucket, mode: "delete", max: 2, now: () => NOW });
    expect(r.deleted).toBe(2);
    expect(r.items.map((d) => d.name)).toEqual(["합성 옛 영상2.mp4", "합성 옛 영상.mp4"]);   // 12-29 둘 먼저(같은 날이면 정말 마지막으로 쓴 날이 이른 것 — 10-01 올림 · 11-15 예배) · 01-17 · 01-29는 다음 날
    expect((await runCleanup({ db, bucket, mode: "delete", max: 2, now: () => NOW })).outcome).toBe("cap-reached");   // 상한은 하룻밤 누적(리뷰 5)
    db.run("DELETE FROM do_meta WHERE k = 'media_cleanup_count'");   // 다음 밤
    expect((await runCleanup({ db, bucket, mode: "delete", max: 2, now: () => NOW })).items.map((d) => d.name)).toEqual(["합성 더 옛 음원.mp3", "합성 옛 음원.mp3"]);
  });
});

describe("자동 정리 — 지우는 종류는 영상·음원만(오너 결정 2026-12-28: PPT 그림·PDF는 지우지 않는다)", () => {
  const WIDE = { video: 28, audio: 28, image: 28, other: 28, pdf: 28, weird: 28 };   // 정책 표에 이미지·그 밖이 들어가도
  const keyOf = (db, name) => db.get("SELECT key FROM media WHERE name = ?", name).key;
  test("허용 목록 — 이미지 · 그 밖(PDF 등) · 모르는 종류는 정책에 있어도 지울 차례가 되지 않는다", async () => {
    const { db, file } = await standard();
    await file("옛 PDF", 30, "pdf", "other");
    await file("옛 GIF", 31, "gif", "image");
    await file("모르는 종류", 32, "bin", "weird");
    const rc = { ...retentionContext(db, "delete"), policy: WIDE };
    const names = planCleanup(db, rc, NOW).due.map((d) => d.name).sort();
    expect(names).toEqual(["합성 옛 영상.mp4", "합성 옛 영상2.mp4", "합성 옛 음원.mp3"].sort());
    for (const n of ["합성 옛 이미지.png", "합성 옛 PDF.pdf", "합성 옛 GIF.gif", "합성 모르는 종류.bin"])
      expect(recheckDue(db, keyOf(db, n), rc, null, NOW)).toMatchObject({ due: false });
  });

  test("PPT·PDF에서 만든 그림 장(예배 안 이미지)은 지난 예배에서만 써도 그대로 — 실제로 지우기를 돌려도", async () => {
    const { db, bucket, file, service } = await standard();
    const pages = [await file("PDF 1쪽", 40, "webp", "image"), await file("PDF 2쪽", 41, "webp", "image")];
    service("합성 PDF 가져온 지난 예배", "2026-10-04", { els: pages.map((p) => ({ type: "image", url: p.url, x: 0, y: 0, w: 1, h: 1 })) });
    refreshUsage(db, { now: () => NOW });
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.deleted).toBe(3);
    for (const p of pages) { expect(bucket.objects.has(`media/${p.key}`)).toBe(true); expect(statusOf(db, p.key)).toBe("active"); }
  });

  test("PPT 라이브러리가 가리키는 파일은 종류와 상관없이(핀이 빠진 영상·음원이어도) 지우지 않는다", async () => {
    const { db, bucket, files: f } = await standard();
    const t = "2026-10-01T00:00:00Z";
    db.run("INSERT INTO library_items (id, title, pages, page_count, cover, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
      "L1", "합성 찬양", JSON.stringify([{ key: f["옛 영상"].key, bytes: 1 }]), 1, f["옛 음원"].key, t, t);
    expect(libraryRef(db, f["옛 영상"].key)).toBe(true);
    expect(libraryRef(db, f["옛 음원"].key)).toBe(true);
    expect(libraryRef(db, f["옛 영상2"].key)).toBe(false);
    const rc = retentionContext(db, "delete");
    expect(planCleanup(db, rc, NOW).due.map((d) => d.name)).toEqual(["합성 옛 영상2.mp4"]);
    expect(recheckDue(db, f["옛 영상"].key, rc, null, NOW)).toMatchObject({ due: false, why: "PPT 라이브러리" });
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.deleted).toBe(1);
    expect(bucket.objects.has(`media/${f["옛 영상"].key}`)).toBe(true);
    expect(bucket.objects.has(`media/${f["옛 음원"].key}`)).toBe(true);
    expect(statusOf(db, f["라이브러리"].key)).toBe("active");
  });

  test("원본 PDF·PPT는 클라우드에 저장하지 않는다 — library_items엔 이름·sha256만, 장은 WebP 그림", () => {
    const src = readFileSync(new URL("../src/library.js", import.meta.url), "utf8");
    expect(src).toMatch(/source_sha256\s+TEXT/);
    expect(src).not.toMatch(/source_key|source_url|original_key/);
  });

  test("소스 가드 — 허용 목록은 공용 규칙 한 곳 · 정리 작업 SQL도 그 목록 · '이미지 말고 전부'(NOT IN/!=) 없음", () => {
    const rule = readFileSync(new URL("../../core/lib/media-retention.js", import.meta.url), "utf8");
    const job = readFileSync(new URL("../src/media-cleanup.js", import.meta.url), "utf8");
    expect(rule).toMatch(/DELETABLE_KINDS = Object\.freeze\(\["video", "audio"\]\)/);
    expect(job).toMatch(/kind IN \(\$\{KINDS_SQL\}\)/);
    expect(job).not.toMatch(/kind\s*(NOT IN|!=|<>)/i);
    expect(job).not.toMatch(/kind IN \('video'/);
  });
});

describe("자동 정리 — 안전장치", () => {
  test("발표 화면이 붙어 있으면 건너뛴다(1시간 뒤 다시) — 아무것도 안 지운다", async () => {
    const { db, bucket } = await standard();
    const before = bucket.objects.size;
    const r = await runCleanup({ db, bucket, mode: "delete", live: true, now: () => NOW });
    expect(r).toMatchObject({ outcome: "skipped-live", retryMs: 3600000 });
    expect(bucket.objects.size).toBe(before);
  });

  test("쓰는 곳 색인을 끝내지 못하면 건너뛴다", async () => {
    const { db, bucket, service, files: f } = await standard();
    service("합성 새 예배", "2027-03-15", { els: [{ type: "video", url: f["옛 영상2"].url }] });   // 아직 색인 안 됨
    const before = bucket.objects.size;
    const p1 = await runCleanup({ db, bucket, mode: "delete", refreshPasses: 0, indexTries: 2, now: () => NOW });
    expect(p1).toMatchObject({ outcome: "index-pending", retryMs: 60_000 });   // 1분 뒤 이어 센다(기록 없이)
    const r = await runCleanup({ db, bucket, mode: "delete", refreshPasses: 0, indexTries: 2, now: () => NOW });
    expect(r.outcome).toBe("skipped-index");
    expect(r.retryMs).toBeUndefined();   // 그날은 건너뛴다
    expect(bucket.objects.size).toBe(before);
    // 색인을 끝내면 새 예배가 쓰는 옛 영상2는 지울 차례가 아니다
    const r2 = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r2.items.map((d) => d.name).sort()).toEqual(["합성 옛 영상.mp4", "합성 옛 음원.mp3"]);
    expect(statusOf(db, f["옛 영상2"].key)).toBe("active");
  });

  test("다시 확인: 색인이 틀려도(어긋난 색인) DB를 직접 훑어 다가오는 예배가 쓰면 안 지운다 · 그 예배를 다시 색인하게 표시", async () => {
    const { db, bucket, service, files: f } = await standard();
    const sid = service("합성 몰래 넣은 예배", "2027-03-15", { bg: { type: "video", url: f["옛 음원"].url } });
    // 색인을 일부러 틀리게: 새 예배는 "이미 색인했고 쓰는 파일 없음"으로
    db.run("INSERT INTO media_usage_state (service_id, indexed_at, dirty) VALUES (?, ?, 0)", sid, NOW.toISOString());
    db.run("UPDATE media_usage_state SET dirty = 0 WHERE service_id = ?", sid);
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.items.find((d) => d.key === f["옛 음원"].key)).toMatchObject({ action: "kept", why: "not-due" });
    expect(bucket.objects.has(`media/${f["옛 음원"].key}`)).toBe(true);
    expect(db.get("SELECT dirty FROM media_usage_state WHERE service_id = ?", sid).dirty).toBe(1);
    expect(r.deleted).toBe(2);
  });

  test("다시 확인: 설정·템플릿에 새로 들어간 파일도 안 지운다", async () => {
    const { db, bucket, files: f } = await standard();
    const rc = retentionContext(db, "delete");
    db.run("UPDATE settings SET value = ? WHERE key = 'backgrounds'", JSON.stringify([{ name: "합성 새 배경", background: { type: "video", url: f["옛 영상2"].url } }]));
    expect(recheckDue(db, f["옛 영상2"].key, rc, null, NOW)).toMatchObject({ due: false });
  });

  test("다시 확인이 실패(오류)하면 이번 실행을 멈춘다 — 그 뒤 파일도 안 지운다", async () => {
    const { db, bucket } = await standard();
    let calls = 0;   // 셋째 파일의 확인에서만 실패 — 앞의 두 파일도 지우지 않아야 한다
    const broken = new Proxy(db, {
      get(t, k) {
        if (k === "get") return (sql, ...a) => { if (/FROM templates WHERE instr/.test(sql) && ++calls === 3) throw new Error("합성 오류"); return t.get(sql, ...a); };
        const v = t[k];
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
    const before = bucket.objects.size;
    const r = await runCleanup({ db: broken, bucket, mode: "delete", now: () => NOW });
    expect(r.outcome).toBe("aborted-recheck");
    expect(r.deleted).toBe(0);
    expect(bucket.objects.size).toBe(before);
    expect(db.get("SELECT outcome FROM media_cleanup_log ORDER BY id DESC").outcome).toBe("aborted-recheck");
    expect(calls).toBe(3);
    expect(db.get("SELECT COUNT(*) AS n FROM media WHERE status = 'deleted'").n).toBe(0);
    expect(bucket.calls.some(([op]) => op === "delete")).toBe(false);
  });

  test("R2 지우기가 실패하면 멈춘다(행은 active 그대로)", async () => {
    const { db, bucket } = await standard();
    let n = 0;
    const flaky = { ...bucket, head: bucket.head, delete: async (k) => { if (k.startsWith("media/") && ++n >= 2) throw new Error("합성 R2 오류"); return bucket.delete(k); } };
    const r = await runCleanup({ db, bucket: flaky, mode: "delete", now: () => NOW });
    expect(r.outcome).toBe("error");
    expect(db.get("SELECT COUNT(*) AS n FROM media WHERE status = 'deleted'").n).toBe(1);   // 첫 파일만 지워졌고, 못 지운 파일은 active로 되돌렸다
    const failed = r.items.find((d) => d.action === "r2-failed");
    expect(statusOf(db, failed.key)).toBe("active");
  });

  test("대표 프레임만 못 지우면 파일은 지운 것으로 두고 계속한다", async () => {
    const { db, bucket } = await standard();
    const flaky = { ...bucket, head: bucket.head, delete: async (k) => { if (k.startsWith("posters/")) throw new Error("합성 R2 오류"); return bucket.delete(k); } };
    const r = await runCleanup({ db, bucket: flaky, mode: "delete", now: () => NOW });
    expect(r.outcome).toBe("done");
    expect(r.deleted).toBe(3);
    expect(r.items.filter((d) => d.poster_left).length).toBe(1);
  });

  test("대표 프레임을 지우면 행의 poster_key도 비운다", async () => {
    const { db, bucket, files: f } = await standard();
    await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(db.get("SELECT poster_key FROM media WHERE key = ?", f["옛 영상"].key).poster_key).toBeNull();
  });

  test("R2를 기다리는 사이 같은 파일을 다시 올려 되살렸으면(active) 그 파일은 지우지 않는다", async () => {
    const { db, bucket, files: f } = await standard();
    let revived = null;
    const slow = { ...bucket, head: bucket.head, delete: async (k) => {
      // 첫 파일을 지우는 동안 셋째 파일이 다시 올라와 active가 됐다(finish_upload)
      if (k.startsWith("media/") && !slow.done) { slow.done = true; revived = k === `media/${f["옛 음원"].key}` ? f["옛 영상"].key : f["옛 음원"].key; db.run("UPDATE media SET status = 'active', deleted_at = NULL WHERE key = ?", revived); }
      return bucket.delete(k);
    } };
    const r = await runCleanup({ db, bucket: slow, mode: "delete", now: () => NOW });
    expect(r.items.find((d) => d.key === revived)).toMatchObject({ action: "kept-revived" });
    expect(bucket.objects.has(`media/${revived}`)).toBe(true);
    expect(r.deleted).toBe(2);
  });

  test("다시 확인은 Base를 새로 읽는다 — 계획 뒤 제목을 Base로 바꾼 예배가 쓰는 파일은 지우지 않는다", async () => {
    const { db, bucket, files: f } = await standard();
    const rc = retentionContext(db, "delete");
    expect(planCleanup(db, rc, NOW).due.some((d) => d.key === f["옛 영상"].key)).toBe(true);
    db.run("UPDATE services SET title = '합성 지난 예배 base' WHERE id = 'S1'");
    expect(recheckDue(db, f["옛 영상"].key, rc, null, NOW)).toMatchObject({ due: false, why: "Base 예배" });
  });

  test("한 번에 훑기(serviceRefsAmong) = 파일마다 묻기 — 장 배경·요소·트랙·테마", async () => {
    const { db, files: f } = await standard();
    const keys = db.all("SELECT key FROM media").map((r) => r.key);
    const all = serviceRefsAmong(db, keys);
    for (const k of keys) {
      const u = `/uploads/${k}`;
      const one = db.all("SELECT DISTINCT service_id AS id FROM slides WHERE instr(background, ?) > 0 OR instr(elements, ?) > 0 " +
        "UNION SELECT id FROM services WHERE instr(coalesce(tracks, ''), ?) > 0 OR instr(coalesce(theme_overrides, ''), ?) > 0", u, u, u, u).map((r) => r.id).sort();
      expect([...all.get(k)].sort()).toEqual(one);
    }
    expect([...all.values()].some((v) => v.length)).toBe(true);
    expect(f).toBeTruthy();
  });

  test("발표 화면이 붙어 있어 건너뛴 기록은 하루 한 번", async () => {
    const { db, bucket } = await standard();
    for (let i = 0; i < 5; i++) await runCleanup({ db, bucket, mode: "delete", live: true, now: () => NOW });
    expect(db.get("SELECT COUNT(*) AS n FROM media_cleanup_log WHERE outcome = 'skipped-live'").n).toBe(1);
  });

  test("주보 자동화가 인자로 준 Base(설정·제목에 없음)도 지우지 않는다 — build_weekly_service 스냅샷으로 알아본다", async () => {
    const { db, bucket, file, service } = await standard();
    const v = await file("인자 Base 영상", 30, "mp4", "video");
    const sid = service("합성 원본 덱", "2026-08-30", { bg: { type: "video", url: v.url } });
    db.run("INSERT INTO service_snapshots (id, service_id, title, slides, reason, taken_at, taken_by, payload) VALUES (?,?,?,?,?,?,?,?)",
      "snap1", sid, "합성 원본 덱", 1, "build_weekly_service 2026-12-27", "2026-12-26T00:00:00Z", "bot:weekly-bulletin", "{}");
    refreshUsage(db, { now: () => NOW });
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.items.some((d) => d.key === v.key)).toBe(false);
    expect(statusOf(db, v.key)).toBe("active");
    const row = listMedia(db, { kind: "video" }, { rc: retentionContext(db, "delete"), now: () => NOW }).items.find((m) => m.url === v.url);
    expect(row.retention).toMatchObject({ auto_delete: false, keep: "Base 예배" });
  });

  test("R2를 기다리는 사이 고르면(use_media) NOT_FOUND — 상태를 먼저 바꾼다", async () => {
    const { db, bucket, files: f } = await standard();
    let release; const gate = new Promise((r) => { release = r; });
    let picked = null;
    const slow = { ...bucket, head: bucket.head, delete: async (k) => {
      if (k === `media/${f["옛 음원"].key}`) {
        picked = useMedia(db, bucket, f["옛 음원"].url, { now: () => NOW }).then(() => "ok", (e) => e.code);
        await gate;
      }
      return bucket.delete(k);
    } };
    const run = runCleanup({ db, bucket: slow, mode: "delete", now: () => NOW });
    await new Promise((r) => setTimeout(r, 10));
    release();
    const r = await run;
    expect(await picked).toBe("NOT_FOUND");
    expect(r.items.find((d) => d.key === f["옛 음원"].key)?.action).toBe("deleted");
    expect(statusOf(db, f["옛 음원"].key)).toBe("deleted");
  });

  test("기록·스냅샷 속 주소는 쓰는 곳이 아니다 — 지운 뒤 되돌리면 deleted_media로 알린다", async () => {
    const { db, bucket, files: f } = await standard();
    // 스냅샷·장의 예전 판에만 남은 음원 = 지울 차례 그대로(90일로 늘지 않는다)
    db.run("INSERT INTO service_snapshots (id, service_id, title, slides, reason, taken_at, taken_by, payload) VALUES (?,?,?,?,?,?,?,?)",
      "snap2", "S1", "합성 지난 예배", 1, "auto-daily 2026-11-15", "2026-11-15T00:00:00Z", "editor@example.org", JSON.stringify({ tracks: [{ url: f["옛 음원"].url }] }));
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.items.find((d) => d.key === f["옛 음원"].key)?.action).toBe("deleted");
    const gone = deletedMediaIn(db, db.get("SELECT payload FROM service_snapshots WHERE id = 'snap2'").payload, [{ type: "image", url: f["옛 이미지"].url }]);
    expect(gone).toEqual([{ url: f["옛 음원"].url, kind: "audio", name: "합성 옛 음원.mp3" }]);   // 살아 있는 이미지는 빠진다
    expect(deletedMediaIn(db, null, "글자만")).toEqual([]);
    const src = readFileSync(new URL("../src/history.tools.js", import.meta.url), "utf8");
    expect(src.match(/return withDeleted\(/g)?.length).toBe(3);   // 되돌리기 · 되살리기 · 스냅샷
  });

  test("막 고른 파일(use_media = last_used_on 오늘)은 그날 정리에서 빠진다", async () => {
    const { db, bucket, files: f } = await standard();
    db.run("UPDATE media SET last_used_on = '2027-03-01' WHERE key = ?", f["옛 음원"].key);
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.items.some((d) => d.key === f["옛 음원"].key)).toBe(false);
    expect(statusOf(db, f["옛 음원"].key)).toBe("active");
  });
});

describe("자동 정리 — 시각 · 보고 · 기록", () => {
  test("다음 실행 = 새벽 3시(KST) · 오늘 돌았으면 내일", async () => {
    const { db } = await world();
    const t = Date.parse("2027-03-01T15:00:00Z");   // KST 03-02 00:00
    expect(new Date(nextRunAt(db, t)).toISOString()).toBe("2027-03-01T18:00:00.000Z");   // KST 03-02 03:00
    expect(dueNow(db, t)).toBe(false);
    const t2 = Date.parse("2027-03-01T19:00:00Z");  // KST 04:00
    expect(dueNow(db, t2)).toBe(true);
    markRan(db, t2);
    expect(dueNow(db, t2)).toBe(false);
    expect(new Date(nextRunAt(db, t2)).toISOString()).toBe("2027-03-02T18:00:00.000Z");
    // 3~6시(KST)에만 — 낮에 다른 알람이 깨워도 돌지 않는다(오늘 안 돌았어도)
    const { db: db2 } = await world();
    expect(dueNow(db2, Date.parse("2027-03-02T08:00:00Z"))).toBe(false);   // KST 17:00
    expect(dueNow(db2, Date.parse("2027-03-01T20:59:00Z"))).toBe(true);    // KST 05:59
    expect(dueNow(db2, Date.parse("2027-03-01T21:00:00Z"))).toBe(false);   // KST 06:00
    expect(new Date(nextRunAt(db2, Date.parse("2027-03-02T08:00:00Z"))).toISOString()).toBe("2027-03-02T18:00:00.000Z");
  });

  test("보고(media_cleanup_report) — 차례 · 크기 · 7일 안 · 최근 실행 · 꺼짐이면 다음 실행 없음", async () => {
    const { db, bucket, file } = await standard();
    await file("곧 음원", 21, "mp3", "audio", { last: "2027-02-05" });   // 03-05 = 4일 남음
    await runCleanup({ db, bucket, mode: "report", now: () => NOW });
    const rep = cleanupReport(db, "report", 10, NOW);
    expect(rep).toMatchObject({ mode: "report", since: SINCE, today: "2027-03-01" });
    expect(rep.due.length).toBe(3);
    expect(rep.due_bytes).toBe(1001 + 1002 + 1012);
    expect(rep.soon.map((d) => d.name)).toEqual(["합성 곧 음원.mp3"]);
    expect(rep.runs[0]).toMatchObject({ outcome: "reported", due: 3 });
    expect(rep.next_run).toMatch(/T18:00:00/);
    expect(cleanupReport(db, "off", 10, NOW)).toMatchObject({ next_run: null, due: [] });
  });

  test("기록은 200줄까지", async () => {
    const { db, bucket } = await world();
    for (let i = 0; i < 205; i++) await runCleanup({ db, bucket, mode: "report", now: () => NOW });
    expect(db.get("SELECT COUNT(*) AS n FROM media_cleanup_log").n).toBe(200);
  });

  test("발표 화면이 다음에 열 때 미리 그리는 배경엔 영상이 없다 — 지운 영상이 시작 화면에 404로 남지 않는다", () => {
    const src = readFileSync(new URL("../../client/presenter/presenter.js", import.meta.url), "utf8");
    expect(src).toMatch(/const keep = bg && \["color", "gradient", "image"\]\.includes\(bg\.type\) && !isLiveBackground\(bg\)/);
  });

  test("소스 가드 — 같은 규칙 · 더하기만 · 기본 꺼짐 · 교회 DO 연결 · 로그에 이름 없음", () => {
    const src = readFileSync(new URL("../src/media-cleanup.js", import.meta.url), "utf8");
    expect(src).toMatch(/from "\.\.\/\.\.\/core\/lib\/media-retention\.js"/);
    expect(src).toMatch(/CREATE TABLE IF NOT EXISTS media_cleanup_log/);
    expect(src).not.toMatch(/DROP |ALTER TABLE/);
    const church = readFileSync(new URL("../src/church.js", import.meta.url), "utf8");
    expect(church).toMatch(/migrateCleanup\(this\.db\)/);
    expect(church).toMatch(/getWebSockets\("presenter"\)\.length > 0/);
    expect(church).toMatch(/if \(!testClockAllowed\(this\.env\)\)/);   // 시험 시계는 주소로 가른다(아래 시험)
    // Cloudflare 로그(console)에는 수만 — 파일 이름·주소를 찍지 않는다
    for (const line of church.split("\n").filter((l) => /console\.log\(`media cleanup/.test(l))) expect(line).not.toMatch(/name|key|url/);
    const wr = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    expect(wr).not.toMatch(/LYRA_MEDIA_CLEANUP"\s*:\s*"(report|delete)"/);   // 배포 설정에 켜 두지 않는다(오너가 켠다)
    expect(wr).not.toMatch(/LYRA_MEDIA_CLEANUP_(TEST_CLOCK|CLOCK_DAYS)/);   // 시험 시계는 배포 설정에 없다
    // 배포 설정은 스위치를 지난번 파일에서 이어받고(조용히 꺼지지 않게) 배포 직전에 찍는다 · 운영 설정엔 시험 시계를 이어받지 않는다
    const dc = read("../scripts/deploy-config.js");
    expect(dc).toMatch(/지난번 설정에서 이어받음/);
    expect(dc).toMatch(/staging \? \["LYRA_MEDIA_CLEANUP_TEST_CLOCK", "LYRA_MEDIA_CLEANUP_CLOCK_DAYS"\] : \[\]/);
    expect(JSON.parse(read("../package.json")).scripts.deploy).toMatch(/show-deploy-vars\.js \.wrangler\.deploy\.jsonc && wrangler deploy/);
  });
});

// ── PR #40 리뷰 손보기(2026-12-28) ─────────────────────────────────────────────────────────────
const dayShift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400_000).toISOString().slice(0, 10);
const atKst = (d, h = 3) => new Date(Date.parse(d + "T00:00:00Z") + (h - 9) * 3600_000);   // 그 KST 날짜의 h시

describe("리뷰 1 — 끄고 다시 켜면 28일 바닥을 다시 세운다", () => {
  test("delete → off(30일) → delete: 첫날 밤 아무것도 안 지운다 · 이어서 켜 둔 대조군은 지운다", async () => {
    const today = REAL_TODAY();
    // 대조군: 어제까지 delete를 봤다(이어짐) · 바닥 60일 전 → 오늘 지울 차례 3개
    const a = await standard();
    a.db.run("UPDATE do_meta SET v = ? WHERE k = 'media_retention_since'", dayShift(today, -60));
    a.db.run("UPDATE do_meta SET v = ? WHERE k = 'media_retention_seen'", dayShift(today, -1));
    expect((await runCleanup({ db: a.db, bucket: a.bucket, mode: "delete", now: () => atKst(today) })).deleted).toBe(3);
    // 끊김: 마지막으로 delete를 본 날이 30일 전(그 뒤 off) → 다시 켠 첫날 밤 0개 · 바닥 = 오늘
    const b = await standard();
    b.db.run("UPDATE do_meta SET v = ? WHERE k = 'media_retention_since'", dayShift(today, -60));
    b.db.run("UPDATE do_meta SET v = ? WHERE k = 'media_retention_seen'", dayShift(today, -30));
    const before = b.bucket.objects.size;
    const r = await runCleanup({ db: b.db, bucket: b.bucket, mode: "delete", now: () => atKst(today) });
    expect(r).toMatchObject({ outcome: "done", due: 0, deleted: 0 });
    expect(b.bucket.objects.size).toBe(before);
    expect(b.db.get("SELECT v FROM do_meta WHERE k = 'media_retention_since'").v).toBe(today);
    expect(b.db.get("SELECT v FROM do_meta WHERE k = 'media_retention_seen'").v).toBe(today);
    // 화면도 "28일 뒤 삭제"부터 다시
    const it = listMedia(b.db, { urls: [b.files["옛 음원"].url] }, { now: () => atKst(today), rc: retentionContext(b.db, "delete") }).items[0];
    expect(it.retention).toMatchObject({ auto_delete: true, days_left: 28 });
    // 27일 뒤에도 0 · 28일 뒤에 차례(그동안 날마다 delete를 봤다고 친다)
    expect(planCleanup(b.db, { policy: { video: 28, audio: 28 }, since: today }, atKst(dayShift(today, 27))).due.length).toBe(0);
    expect(planCleanup(b.db, { policy: { video: 28, audio: 28 }, since: today }, atKst(dayShift(today, 28))).due.length).toBe(3);
  });

  test("noteDeleteSeen: 날마다 보면 바닥 그대로 · 하루 비어도 그대로 · 이틀 넘게 비면(끔·되돌림·변수 빠짐) 오늘로 · 처음이면 오늘 · seen 없는 예전 DO도 오늘로", async () => {
    const { db } = await world();
    db.run("DELETE FROM do_meta WHERE k IN ('media_retention_since', 'media_retention_seen')");
    const ms = (d) => atKst(d, 4).getTime();
    expect(noteDeleteSeen(db, ms("2027-01-01"))).toBe("2027-01-01");
    expect(noteDeleteSeen(db, ms("2027-01-02"))).toBe("2027-01-01");
    expect(noteDeleteSeen(db, ms("2027-01-03"))).toBe("2027-01-01");
    expect(noteDeleteSeen(db, ms("2027-01-05"))).toBe("2027-01-05");   // 하루(01-04)를 못 봤다 = 이틀 전이 마지막 → 다시 세운다(알람은 날마다 돈다)
    expect(noteDeleteSeen(db, ms("2027-02-10"))).toBe("2027-02-10");   // 한 달 꺼져 있다 다시 켬
    expect(noteDeleteSeen(db, ms("2027-02-11"))).toBe("2027-02-10");
    // 이 기능 전 DO(since만 있고 seen 없음)
    db.run("DELETE FROM do_meta WHERE k = 'media_retention_seen'");
    expect(noteDeleteSeen(db, ms("2027-03-01"))).toBe("2027-03-01");
    // 같은 날 다시 불러도 행 쓰기 없음
    const v = db.get("SELECT v FROM do_meta WHERE k = 'media_retention_seen'").v;
    noteDeleteSeen(db, ms("2027-03-01"));
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_retention_seen'").v).toBe(v);
  });

  test("report는 'delete를 오늘 켜면'(이어지지 않았으면 바닥 = 오늘) — 아무것도 쓰지 않는다", async () => {
    const { db } = await standard();
    db.run("UPDATE do_meta SET v = ? WHERE k = 'media_retention_seen'", dayShift(REAL_TODAY(), -5));
    const rc = retentionContext(db, "report", NOW, { plan: true });
    expect(rc.since).toBe("2027-03-01");
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_retention_since'").v).toBe(SINCE);
    expect(cleanupReport(db, "report", 10, NOW).due).toEqual([]);
  });

  test("알람은 delete인 동안 날마다 seen을 남긴다(발표 창 때문에 건너뛰는 날도) — 소스 가드", () => {
    const church = read("../src/church.js");
    expect(church).toMatch(/if \(mode === "delete"\) \{ try \{ noteDeleteSeen\(this\.db\); \}[^\n]*\n\s*if \(mode !== "off" && dueNow\(this\.db\)\)/);
  });
});

describe("리뷰 3 — 없는 날짜(2026-13-01)", () => {
  test("isValidDay · 날짜 계산에서 버린다 · 쓰는 예배 날짜를 못 읽으면 지킨다(2차 리뷰 A)", () => {
    expect(isValidDay("2026-12-28")).toBe(true);
    for (const d of ["2026-13-01", "2026-02-30", "2026-00-10", "2026-1-5", "", null, 20261228]) expect(isValidDay(d)).toBe(false);
    expect(isValidDay("2028-02-29")).toBe(true);
    expect(lastUsedDay({ uploaded_at: "2026-10-01T00:00:00Z" }, ["2026-13-01", "2026-02-30"])).toBe("2026-10-01");
    const r = retentionOf({ kind: "video", uploaded_at: "2026-10-01T00:00:00Z", last_used_on: "2026-13-01" }, { today: "2026-12-28", serviceDates: [], since: "2026-12-01" });
    expect(r).toMatchObject({ auto_delete: true, last_used: "2026-12-01", delete_on: "2026-12-29" });   // 파일의 틀린 last_used_on은 버린다
    const kept = retentionOf({ kind: "video", uploaded_at: "2026-10-01T00:00:00Z" }, { today: "2026-12-28", serviceDates: ["2026-11-01", "9999-99-99"], since: "2026-12-01" });
    expect(kept).toMatchObject({ auto_delete: false, keep: UNREADABLE_DATE });
    expect(retentionText(kept)).toBe("자동 삭제 없음(날짜를 읽을 수 없는 예배)");
    // 스위치가 꺼져 있으면(policy {}) 이유 없이 "자동 삭제 없음" 그대로
    expect(retentionOf({ kind: "video", uploaded_at: "2026-10-01T00:00:00Z" }, { today: "2026-12-28", serviceDates: ["9999-99-99"], policy: {} })).toEqual({ auto_delete: false, last_used: "2026-10-01" });
    expect(retentionOf({ kind: "audio", uploaded_at: "nope" }, { today: "2026-13-01" })).toMatchObject({ auto_delete: false });
  });

  test("그런 예배가 있어도 정리·목록이 멈추지 않는다(예전: RangeError)", async () => {
    const { db, bucket, files: f, service } = await standard();
    service("합성 날짜 틀린 예배", "2026-13-01", { els: [{ type: "video", url: f["옛 영상2"].url }] });
    service("합성 없는 날 예배", "2026-02-30", { tracks: [{ id: "t9", url: f["옛 음원"].url, name: "합성" }] });
    refreshUsage(db, { now: () => NOW });
    expect(() => listMedia(db, { kind: "video" }, { now: () => NOW, rc: retentionContext(db, "delete") })).not.toThrow();
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(r.outcome).toBe("done");
    // 날짜를 못 읽는 예배가 쓰는 파일은 지키고(2차 리뷰 A), 나머지 정리는 그대로 돈다
    expect(statusOf(db, f["옛 영상2"].key)).toBe("active");
    expect(statusOf(db, f["옛 음원"].key)).toBe("active");
    expect(statusOf(db, f["옛 영상"].key)).toBe("deleted");
  });
});

describe("2차 리뷰 A — 날짜를 읽을 수 없는 예배가 쓰는 파일은 지킨다(계획 · 다시 확인 · 화면)", () => {
  // 리뷰어 재현 D4: import_service 길로 들어온 2027-02-30(2월 말 예배를 뜻함) 예배의 영상 · 마지막으로 고친 날 2026-10-01 → 2027-01-15 새벽 delete
  test("D4 — 지우지 않는다 · 목록에 '자동 삭제 없음(날짜를 읽을 수 없는 예배)' · 다시 확인도 같은 이유", async () => {
    const db = createDoDb(fakeDoStorage());
    migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
    db.exec(DO_SQL); db.exec(UPLOAD_SQL); migrateMediaLibrary(db); migrateLibrary(db); migrateCleanup(db);
    const bucket = fakeR2();
    const key = `${"a".repeat(64)}.mp4`;
    await bucket.put(`media/${key}`, new Uint8Array(10));
    db.run("INSERT INTO media (key, kind, name, bytes, verified, uploaded_at) VALUES (?,?,?,?,?,?)", key, "video", "x.mp4", 10, "client", "2026-10-01T00:00:00Z");
    db.run("INSERT INTO services (id, title, date, worship_part, theme_id, created_at, updated_at) VALUES ('S1','합성 2월 예배','2027-02-30','1부','dark-blue','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z')");
    db.run("INSERT INTO slides (id, service_id, position, background, elements, transition) VALUES ('S1-1','S1',0,?,?, 'fade')", JSON.stringify({ type: "video", url: `/uploads/${key}` }), "[]");
    db.run("INSERT INTO do_meta (k, v) VALUES ('media_retention_since','2026-11-01'), ('media_retention_seen','2027-01-14')");
    const now = () => new Date("2027-01-14T19:00:00Z");   // KST 1/15 04:00
    refreshUsage(db, { now });
    const rc = { policy: { video: 28, audio: 28 }, since: "2026-11-01" };
    expect(planCleanup(db, rc, now()).due.map((d) => d.key)).not.toContain(key);
    expect(recheckDue(db, key, rc, null, now())).toMatchObject({ due: false, why: UNREADABLE_DATE });
    const row = listMedia(db, { kind: "video" }, { now, rc }).items.find((m) => m.key === key);
    expect(row.retention).toMatchObject({ auto_delete: false, keep: UNREADABLE_DATE });
    const r = await runCleanup({ db, bucket, mode: "delete", now });
    expect(r.deleted || 0).toBe(0);
    expect(statusOf(db, key)).toBe("active");
    expect(!!(await bucket.head(`media/${key}`))).toBe(true);
    // 날짜를 (오래된 날로) 고치면 다시 센다 — 이제 지울 차례
    db.run("UPDATE services SET date = '2026-10-04' WHERE id = 'S1'");
    expect(recheckDue(db, key, rc, null, now()).due).toBe(true);
  });

  test("다시 확인만 날짜를 못 읽어도 지키지 않는 일이 없다 — 색인엔 없는 예배가 쓰는 파일", async () => {
    const { db, files: f, service } = await standard();
    const rc = retentionContext(db, "delete");
    expect(recheckDue(db, f["옛 영상"].key, rc, null, NOW).due).toBe(true);
    service("합성 날짜 틀린 예배", "2026-13-01", { els: [{ type: "video", url: f["옛 영상"].url }] });   // 색인을 새로 세지 않는다
    expect(recheckDue(db, f["옛 영상"].key, rc, null, NOW)).toMatchObject({ due: false, why: UNREADABLE_DATE });
  });
});

describe("2차 리뷰 C — 운영 배포 설정: 셸 환경변수는 스위치를 덮지 못한다 · 바뀌면 전 → 후를 찍는다", () => {
  const { spawnSync } = require("node:child_process");
  const { rmSync, existsSync: ex } = require("node:fs");
  const CLOUD = new URL("..", import.meta.url).pathname;
  const out = `.wrangler.zzct${process.pid}.jsonc`;
  const gen = (args = [], env = {}, host = "lyra.example.org") => {
    const p = spawnSync("bun", ["run", "scripts/deploy-config.js", host, "--out", out, ...args], { cwd: CLOUD, encoding: "utf8",
      env: { ...process.env, LYRA_MEDIA_CLEANUP: "", LYRA_MEDIA_CLEANUP_MAX: "", ...env } });
    return { code: p.status, text: p.stdout + p.stderr, vars: ex(CLOUD + out) ? JSON.parse(readFileSync(CLOUD + out, "utf8").split("\n").filter((l) => !l.startsWith("//")).join("\n")).vars : null };
  };
  const show = (...a) => spawnSync("bun", ["run", "scripts/show-deploy-vars.js", out, ...a], { cwd: CLOUD, encoding: "utf8" }).stdout;
  test("환경변수 무시(운영) · 인자로만 켬 · 바뀜은 배포 직전에도 · 배포 뒤엔 기준이 배포된 값 · 스테이징은 환경변수 받음", () => {
    try {
      expect(gen().vars.LYRA_MEDIA_CLEANUP).toBeUndefined();
      let r = gen([], { LYRA_MEDIA_CLEANUP: "delete" });   // 스테이징 작업 중 export 해 둔 값
      expect(r.vars.LYRA_MEDIA_CLEANUP).toBeUndefined();
      expect(r.text).toMatch(/환경변수 LYRA_MEDIA_CLEANUP="delete"는 운영 설정에서 쓰지 않습니다/);
      r = gen(["--media-cleanup", "delete", "--media-cleanup-max", "5"]);
      expect(r.vars).toMatchObject({ LYRA_MEDIA_CLEANUP: "delete", LYRA_MEDIA_CLEANUP_MAX: "5" });
      expect(r.text).toMatch(/운영 자동 정리 스위치가 바뀝니다: off → delete\(하룻밤 5개\)/);
      expect(show()).toMatch(/이번 배포로 운영 자동 정리 스위치가 바뀝니다: off → delete\(하룻밤 5개\)/);
      // 배포 전에 다시 만들어도 경고가 남는다 · 셸의 report가 지난번 delete를 덮지 않는다
      r = gen([], { LYRA_MEDIA_CLEANUP: "report" });
      expect(r.vars.LYRA_MEDIA_CLEANUP).toBe("delete");
      expect(r.text).toMatch(/off → delete\(하룻밤 5개\)/);
      expect(show("--deployed")).toMatch(/배포됨/);
      expect(show()).not.toMatch(/바뀝니다/);
      r = gen();                                             // 이어받기 — 바뀜 없음
      expect(r.vars.LYRA_MEDIA_CLEANUP).toBe("delete");
      expect(r.text).not.toMatch(/바뀝니다/);
      r = gen(["--media-cleanup", "off"]);                   // 끄는 쪽도 크게
      expect(r.vars.LYRA_MEDIA_CLEANUP).toBeUndefined();
      expect(r.text).toMatch(/운영 자동 정리 스위치가 바뀝니다: delete\(하룻밤 5개\) → off/);
      rmSync(CLOUD + out, { force: true });
      r = gen(["--staging"], { LYRA_MEDIA_CLEANUP: "report" }, "lyra-staging.example.org");
      expect(r.vars.LYRA_MEDIA_CLEANUP).toBe("report");
    } finally { rmSync(CLOUD + out, { force: true }); }
  });
});

describe("리뷰 4 — 시험 시계는 운영 주소에서 듣지 않는다", () => {
  test("주소로 가른다 — 운영 주소면 어떤 변수가 있어도 거짓", () => {
    const all = { LYRA_DEV_AUTH_BYPASS: "1", LYRA_MEDIA_CLEANUP_TEST_CLOCK: "1", LYRA_MEDIA_CLEANUP_CLOCK_DAYS: "40" };
    expect(testClockAllowed({ ...all, LYRA_HOSTNAME: "lyra.example.org" })).toBe(false);
    expect(testClockAllowed({ ...all, LYRA_HOSTNAME: "worship.example.org" })).toBe(false);
    expect(testClockAllowed({ LYRA_DEV_AUTH_BYPASS: "1" })).toBe(true);                                     // wrangler dev(주소 없음)
    expect(testClockAllowed({ LYRA_DEV_AUTH_BYPASS: "1", LYRA_HOSTNAME: "localhost" })).toBe(true);
    expect(testClockAllowed({ LYRA_MEDIA_CLEANUP_TEST_CLOCK: "1", LYRA_HOSTNAME: "lyra-staging.example.org" })).toBe(true);
    expect(testClockAllowed({ LYRA_MEDIA_CLEANUP_TEST_CLOCK: "1" })).toBe(false);                           // 스테이징 스위치만으로는 아니다
    expect(testClockAllowed({ LYRA_MEDIA_CLEANUP_TEST_CLOCK: "1", LYRA_HOSTNAME: "example.org.staging.evil" })).toBe(false);
    expect(testClockAllowed({ LYRA_HOSTNAME: "lyra-staging.example.org" })).toBe(false);
  });
});

describe("리뷰 5 — 상한은 하룻밤 누적(수동 경로·알람 다시 돌기 포함)", () => {
  test("max 2: 첫 실행 2개 · 같은 밤 다시 부르면 0개(cap-reached) · R2 실패로 되돌린 것은 세지 않는다", async () => {
    const { db, bucket } = await standard();
    expect((await runCleanup({ db, bucket, mode: "delete", max: 2, now: () => NOW })).deleted).toBe(2);
    const again = await runCleanup({ db, bucket, mode: "delete", max: 2, now: () => NOW });
    expect(again).toMatchObject({ outcome: "cap-reached", deleted: 0, due: 1 });
    expect(db.get("SELECT outcome FROM media_cleanup_log ORDER BY id DESC").outcome).toBe("cap-reached");
    // 어제 센 수는 오늘 상한에 들지 않는다
    db.run("UPDATE do_meta SET v = '2000-01-01:2' WHERE k = 'media_cleanup_count'");
    expect((await runCleanup({ db, bucket, mode: "delete", max: 2, now: () => NOW })).deleted).toBe(1);
  });

  test("R2 실패로 되돌린 파일은 그날 수에서 뺀다", async () => {
    const { db, bucket } = await standard();
    const del = bucket.delete.bind(bucket);
    let n = 0;
    bucket.delete = async (k) => { if (k.startsWith("media/") && ++n === 2) throw new Error("합성 R2 실패"); return del(k); };
    const r = await runCleanup({ db, bucket, mode: "delete", max: 3, now: () => NOW });
    expect(r).toMatchObject({ outcome: "error", deleted: 1 });
    expect(db.get("SELECT v FROM do_meta WHERE k = 'media_cleanup_count'").v).toBe(`${REAL_TODAY()}:1`);
  });

  test("수동 경로도 같은 runCleanup(같은 상한) — 소스 가드", () => {
    const church = read("../src/church.js");
    const manual = church.slice(church.indexOf('p === "/_migrate/media-cleanup"'), church.indexOf("return handleMigrate("));
    expect(manual).toMatch(/runCleanup\(\{ db: this\.db, bucket: this\.env\.MEDIA, mode, max: cleanupMax\(this\.env\)/);
  });
});

describe("리뷰 6·7 — 되살린 파일", () => {
  test("서버 안 저장(recordPutMedia)으로 되살리면 오늘 쓴 것 — 다음 밤 다시 차례가 되지 않는다", async () => {
    const { db, bucket, files: f } = await standard();
    await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(statusOf(db, f["옛 음원"].key)).toBe("deleted");
    recordPutMedia(db, f["옛 음원"].key, "audio", { size: 1002, name: "합성 옛 음원.mp3" }, NOW.getTime());
    const row = db.get("SELECT status, last_used_on, delete_on, deleted_at FROM media WHERE key = ?", f["옛 음원"].key);
    expect(row).toEqual({ status: "active", last_used_on: "2027-03-01", delete_on: null, deleted_at: null });
    expect(planCleanup(db, retentionContext(db, "delete"), new Date("2027-03-02T03:00:00Z")).due.map((d) => d.key)).not.toContain(f["옛 음원"].key);
  });

  test("지우는 사이 같은 파일을 다시 올려(행 active) 파일이 없어졌으면 지워진 것으로 되돌린다 · 파일이 있으면 그대로", async () => {
    const { db, bucket, files: f } = await standard();
    const del = bucket.delete.bind(bucket);
    // 옛 음원: R2 지우기를 기다리는 사이 "이미 있음"이 행을 active로(파일은 지우기가 없앤다)
    // 옛 영상2: 그 사이 새로 올려 지우기 뒤 다시 들어왔다
    bucket.delete = async (k) => {
      const r = await del(k);
      if (k === `media/${f["옛 음원"].key}`) db.run("UPDATE media SET status = 'active', deleted_at = NULL WHERE key = ?", f["옛 음원"].key);
      if (k === `media/${f["옛 영상2"].key}`) { db.run("UPDATE media SET status = 'active', deleted_at = NULL WHERE key = ?", f["옛 영상2"].key); await bucket.put(k, new Uint8Array(5)); }
      return r;
    };
    const r = await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(statusOf(db, f["옛 음원"].key)).toBe("deleted");
    expect(statusOf(db, f["옛 영상2"].key)).toBe("active");
    expect(r.items.map((i) => i.action).sort()).toEqual(["deleted", "revived-kept", "revived-lost"]);
  });

  test("create_upload: 지워진(지우는 중인) 행이면 R2에 아직 보여도 '이미 있음'으로 되살리지 않는다 — 새로 올리게", async () => {
    const { db, bucket, files: f } = await standard();
    db.run("UPDATE media SET status = 'deleted', deleted_at = ? WHERE key = ?", NOW.toISOString(), f["옛 음원"].key);
    const up = createUploads({ db, bucket, env: { LYRA_UPLOAD_SECRET: "합성-비밀" } });
    const actor = { kind: "user", id: "editor@example.org", role: "editor" };
    const c = await up.create({ filename: "x.mp3", bytes: 1002, sha256: SHA(2) }, actor);
    expect(c.already).toBeUndefined();
    expect(c.upload_id).toBeTruthy();
    expect(statusOf(db, f["옛 음원"].key)).toBe("deleted");
    // 대조: active 행이면 예전처럼 "이미 있음"
    const c2 = await up.create({ filename: "y.mp4", bytes: 1012, sha256: SHA(12) }, actor);
    expect(c2.already).toBe(true);
  });
});

describe("리뷰 10 — 발표하면 그날 쓴 것", () => {
  test("옛 날짜 예배를 발표하면 그 예배의 영상·음원 = 오늘(그림·다른 예배 파일은 그대로) · 같은 날 다시 = 행 쓰기 0", async () => {
    const { db, files: f, service } = await standard();
    const sid = service("합성 상시 광고", "2026-06-01", { bg: { type: "video", url: f["옛 영상2"].url }, els: [{ type: "image", url: f["옛 이미지"].url }], tracks: [{ id: "t", url: f["옛 음원"].url }] });
    const imgBefore = db.get("SELECT last_used_on FROM media WHERE key = ?", f["옛 이미지"].key).last_used_on;
    expect(markServiceUsed(db, sid, "2027-03-01")).toBe(2);
    expect(markServiceUsed(db, sid, "2027-03-01")).toBe(0);
    const lu = (n) => db.get("SELECT last_used_on FROM media WHERE key = ?", f[n].key).last_used_on;
    expect(lu("옛 영상2")).toBe("2027-03-01");
    expect(lu("옛 음원")).toBe("2027-03-01");
    expect(lu("옛 이미지")).toBe(imgBefore);
    expect(lu("옛 영상")).toBe("2026-11-15");   // 다른 예배의 파일은 그대로
    expect(planCleanup(db, retentionContext(db, "delete"), NOW).due.map((d) => d.name)).toEqual(["합성 옛 영상.mp4"]);
  });

  test("교회 DO: 발표 소식에서 예배·날마다 한 번 — 소스 가드", () => {
    const church = read("../src/church.js");
    expect(church).toMatch(/if \(!this\.presentUsed\.has\(rest\.service_id\)\) \{\n\s*this\.presentUsed\.add\(rest\.service_id\);\n\s*try \{ markServiceUsed\(this\.db, rest\.service_id, day\);/);
  });
});

describe("리뷰 13 — 마지막 방어선 단독 시험", () => {
  test("M3: 테마(theme_overrides)에만 든 파일도 한 번에 훑기가 찾고, 다가오는 예배면 안 지운다(색인이 비어 있어도)", async () => {
    const { db, bucket, files: f, service } = await standard();
    const sid = service("합성 테마 예배", "2027-03-15");
    db.run("UPDATE services SET theme_overrides = ? WHERE id = ?", JSON.stringify({ background: { type: "video", url: f["옛 음원"].url } }), sid);
    expect(serviceRefsAmong(db, [f["옛 음원"].key]).get(f["옛 음원"].key)).toEqual([sid]);
    db.run("DELETE FROM media_usage WHERE key = ?", f["옛 음원"].key);
    db.run("UPDATE media_usage_state SET dirty = 0");
    const rc = retentionContext(db, "delete");
    const fresh = { baseIds: new Set(), refs: serviceRefsAmong(db, [f["옛 음원"].key]), lib: new Set() };
    expect(recheckDue(db, f["옛 음원"].key, rc, fresh, NOW)).toMatchObject({ due: false, why: "not-due" });
    await runCleanup({ db, bucket, mode: "delete", now: () => NOW });
    expect(statusOf(db, f["옛 음원"].key)).toBe("active");
  });

  test("M8: use_media — R2를 기다리는 사이 지워지면(상태 deleted) NOT_FOUND · 사용일을 올리지 않는다", async () => {
    const { db, bucket, files: f } = await standard();
    const head = bucket.head.bind(bucket);
    bucket.head = async (k) => { const r = await head(k); db.run("UPDATE media SET status = 'deleted' WHERE key = ?", f["옛 음원"].key); return r; };
    await expect(useMedia(db, bucket, f["옛 음원"].url, { now: () => NOW })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.get("SELECT last_used_on FROM media WHERE key = ?", f["옛 음원"].key).last_used_on).toBeNull();
  });

  test("M17: 다시 확인만으로 — 계획 뒤 고정(pinned)·고정 이유(pin_reason)가 붙으면 안 지운다", async () => {
    const { db, files: f } = await standard();
    const rc = retentionContext(db, "delete");
    const fresh = () => ({ baseIds: new Set(), refs: new Map(), lib: new Set() });
    expect(recheckDue(db, f["옛 음원"].key, rc, fresh(), NOW).due).toBe(true);
    db.run("UPDATE media SET pinned = 1 WHERE key = ?", f["옛 음원"].key);
    expect(recheckDue(db, f["옛 음원"].key, rc, fresh(), NOW)).toMatchObject({ due: false, why: "고정" });
    db.run("UPDATE media SET pinned = 0, pin_reason = 'library' WHERE key = ?", f["옛 음원"].key);
    expect(recheckDue(db, f["옛 음원"].key, rc, fresh(), NOW)).toMatchObject({ due: false, why: "PPT 라이브러리" });
  });
});

describe("리뷰 9 — 발표 출력의 영상 요소는 첫 장면 전 감춘다", () => {
  test("소스 가드 — live일 때만 el-pending · loadeddata에 보임 · 메타데이터만 오면 1.2초 뒤 · CSS visibility hidden", () => {
    const lr = read("../../client/shared/layer-renderer.js");
    expect(lr).toMatch(/if \(opts\.live\) \{[\s\S]{0,600}n\.classList\.add\("el-pending"\)[\s\S]{0,200}addEventListener\("loadeddata", show/);
    expect(lr).toMatch(/addEventListener\("loadedmetadata", \(\) => setTimeout\(show, VIDEO_FADE_FALLBACK_MS\)/);
    expect(read("../../client/shared/styles/slide.css")).toMatch(/\.el-video\.el-pending \{ visibility: hidden; \}/);
  });
});
