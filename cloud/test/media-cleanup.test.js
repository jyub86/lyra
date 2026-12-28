// 올린 영상·음원 자동 정리(cloud/src/media-cleanup.js) — 합성 데이터만.
// 규칙(28일 · 처음 켠 날 · 지우지 않는 것) · 스위치(off/report/delete) · 안전장치(발표 중 · 색인 · 다시 확인 · 상한 · R2 실패) · 다음 실행 시각.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { fakeR2 } from "./_fake-r2.js";
import { createDoDb, DO_SQL } from "../src/do-runtime.js";
import { UPLOAD_SQL } from "../src/uploads.js";
import { migrateMediaLibrary, refreshUsage, listMedia, useMedia, deletedMediaIn } from "../src/media-library.js";
import { migrateCleanup, libraryRef, cleanupMode, cleanupMax, retentionContext, planCleanup, recheckDue, serviceRefsAmong, runCleanup, cleanupReport, nextRunAt, dueNow, markRan } from "../src/media-cleanup.js";
import { migrate } from "../../core/db/migrate.js";
import { migrateLibrary } from "../src/library.js";

const SINCE = "2026-12-01";            // 처음 켠 날(시험마다 고정 — 진짜 오늘과 무관하게)
const NOW = new Date("2027-03-01T03:00:00Z");   // KST 2027-03-01 정오
const SHA = (n) => n.toString(16).padStart(64, "0");

async function world() {
  const db = createDoDb(fakeDoStorage());
  migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
  db.exec(DO_SQL); db.exec(UPLOAD_SQL); migrateMediaLibrary(db); migrateLibrary(db); migrateCleanup(db); migrateCleanup(db);
  db.run("INSERT INTO do_meta (k, v) VALUES ('media_retention_since', ?)", SINCE);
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
    expect(church).toMatch(/LYRA_DEV_AUTH_BYPASS === "1" \|\| this\.env\.LYRA_MEDIA_CLEANUP_TEST_CLOCK === "1"/);   // 시험 시계는 개발 우회·스테이징 스위치에서만
    // Cloudflare 로그(console)에는 수만 — 파일 이름·주소를 찍지 않는다
    for (const line of church.split("\n").filter((l) => /console\.log\(`media cleanup/.test(l))) expect(line).not.toMatch(/name|key|url/);
    const wr = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
    expect(wr).not.toMatch(/LYRA_MEDIA_CLEANUP"\s*:\s*"(report|delete)"/);   // 배포 설정에 켜 두지 않는다(오너가 켠다)
    expect(wr).not.toMatch(/LYRA_MEDIA_CLEANUP_(TEST_CLOCK|CLOCK_DAYS)/);   // 시험 시계는 배포 설정에 없다
    expect(read("../scripts/deploy-config.js")).not.toMatch(/LYRA_MEDIA_CLEANUP/);
  });
});
