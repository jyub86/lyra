// 올린 파일 보관 규칙(core/lib/media-retention.js) — 화면의 "남은 날"과 정리 작업의 "지울 차례"가 같은 함수인지 · 경계 날. 합성 값만.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { RETENTION_DAYS, DELETABLE_KINDS, canAutoDelete, retentionOf, isDue, lastUsedDay, kstDay, retentionText, retentionTitle, isValidDay } from "../core/lib/media-retention.js";
import { setup, rejects } from "./_setup.js";

const P = { video: 28, audio: 28 };   // 오너 결정(2026-12-28)과 같은 값 — RETENTION_DAYS가 이것과 같은지도 본다

describe("보관 규칙", () => {
  test("허용 목록(오너 결정 2026-12-28): 영상·음원만 — 정책 표에 이미지·PDF(other)·모르는 종류가 들어가도 지우지 않는다", () => {
    expect(DELETABLE_KINDS).toEqual(["video", "audio"]);
    const wide = { video: 28, audio: 28, image: 1, other: 1, pdf: 1, weird: 1 };
    for (const kind of ["image", "other", "pdf", "weird", undefined]) {
      expect(canAutoDelete(kind)).toBe(false);
      const r = retentionOf({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28", policy: wide });
      expect(r.auto_delete).toBe(false);
      expect(isDue({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28", policy: wide })).toBe(false);
    }
    for (const kind of ["video", "audio"]) expect(retentionOf({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28", policy: wide }).auto_delete).toBe(true);
  });

  test("오너 결정: 영상·음원 28일 · 이미지는 없음 — 스위치가 꺼지면(policy {}) 어떤 종류도 지우지 않는다", () => {
    expect(RETENTION_DAYS).toEqual({ video: 28, audio: 28 });
    for (const kind of ["video", "audio", "image", "other"]) {
      const r = retentionOf({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28", policy: {} });
      expect(r.auto_delete).toBe(false);
      expect(retentionText(r)).toBe("자동 삭제 없음");
      expect(isDue({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28", policy: {} })).toBe(false);
    }
    expect(isDue({ kind: "video", uploaded_at: "2020-01-01" }, { today: "2026-12-28" })).toBe(true);   // 기본 = RETENTION_DAYS
    expect(isDue({ kind: "image", uploaded_at: "2020-01-01" }, { today: "2026-12-28" })).toBe(false);
  });

  test("처음 켠 날(since) — 켜기 전 파일은 그날부터 28일(한꺼번에 만료되지 않는다)", () => {
    const old = { kind: "audio", uploaded_at: "2026-01-01T00:00:00Z" };
    expect(retentionOf(old, { today: "2026-12-28", since: "2026-12-28" })).toMatchObject({ delete_on: "2027-01-25", days_left: 28 });
    expect(isDue(old, { today: "2027-01-24", since: "2026-12-28" })).toBe(false);
    expect(isDue(old, { today: "2027-01-25", since: "2026-12-28" })).toBe(true);
    // 켠 뒤에 쓴 날이 더 늦으면 그날부터
    expect(retentionOf({ ...old, last_used_on: "2027-01-10" }, { today: "2027-01-24", since: "2026-12-28" }).delete_on).toBe("2027-02-07");
  });

  test("지우지 않는 이유(keep) — 저장한 배경 · 템플릿 · Base · 고정", () => {
    const r = retentionOf({ kind: "video", uploaded_at: "2020-01-01" }, { today: "2026-12-28", keep: "저장한 배경" });
    expect(r).toMatchObject({ auto_delete: false, keep: "저장한 배경" });
    expect(retentionText(r)).toBe("자동 삭제 없음(저장한 배경)");
    expect(retentionTitle(r)).toContain("저장한 배경에서 쓰는 파일이라");
    const pin = retentionOf({ kind: "video", uploaded_at: "2020-01-01", pinned: 1 }, { today: "2026-12-28" });
    expect(pin.keep).toBe("고정");
    expect(retentionTitle(pin)).toContain("고정된 파일이라");
    // 꺼져 있으면 keep 이유도 말하지 않는다(그냥 "자동 삭제 없음")
    expect(retentionText(retentionOf({ kind: "video" }, { policy: {}, keep: "Base 예배" }))).toBe("자동 삭제 없음");
  });

  test("KST 날짜 — UTC 15:00 = 다음 날 0시", () => {
    expect(kstDay("2026-12-27T14:59:59Z")).toBe("2026-12-27");
    expect(kstDay("2026-12-27T15:00:00Z")).toBe("2026-12-28");
    expect(kstDay("2026-12-28")).toBe("2026-12-28");
    expect(kstDay(null)).toBe(null);
  });

  test("마지막으로 쓴 날 = 올린 날 · last_used_on · 쓰는 예배 날짜 중 가장 늦은 날", () => {
    expect(lastUsedDay({ uploaded_at: "2026-11-01T01:00:00Z" })).toBe("2026-11-01");
    expect(lastUsedDay({ uploaded_at: "2026-11-01T01:00:00Z", last_used_on: "2026-11-20" })).toBe("2026-11-20");
    expect(lastUsedDay({ uploaded_at: "2026-11-01T01:00:00Z", last_used_on: "2026-11-20" }, ["2026-11-15", "2027-01-03"])).toBe("2027-01-03");
  });

  test("경계 날 — 남은 날 1 · 0(지울 차례) · −1", () => {
    const row = { kind: "video", uploaded_at: "2026-11-01T00:00:00Z", last_used_on: "2026-12-01" };
    const at = (today) => retentionOf(row, { today, policy: P });
    expect(at("2026-12-01")).toMatchObject({ auto_delete: true, last_used: "2026-12-01", delete_on: "2026-12-29", days_left: 28 });
    expect(at("2026-12-28").days_left).toBe(1);
    expect(retentionText(at("2026-12-28"))).toBe("1일 뒤 삭제");
    expect(isDue(row, { today: "2026-12-28", policy: P })).toBe(false);
    expect(at("2026-12-29").days_left).toBe(0);
    expect(retentionText(at("2026-12-29"))).toBe("오늘 삭제");
    expect(isDue(row, { today: "2026-12-29", policy: P })).toBe(true);
    expect(isDue(row, { today: "2026-12-30", policy: P })).toBe(true);
    // 화면 글자와 지울 차례는 같은 계산
    for (let d = 20; d <= 31; d++) {
      const today = `2026-12-${String(d).padStart(2, "0")}`;
      expect(isDue(row, { today, policy: P })).toBe(at(today).days_left <= 0);
    }
  });

  test("막 고른 파일(last_used_on = 오늘)은 정리 대상이 아니다 · 다가오는 예배에 든 파일은 그 예배 뒤 28일까지", () => {
    const old = { kind: "audio", uploaded_at: "2026-01-01T00:00:00Z" };
    expect(isDue(old, { today: "2026-12-28", policy: P })).toBe(true);
    expect(isDue({ ...old, last_used_on: "2026-12-28" }, { today: "2026-12-28", policy: P })).toBe(false);
    expect(retentionOf({ ...old, last_used_on: "2026-12-28" }, { today: "2026-12-28", policy: P }).days_left).toBe(28);
    expect(retentionOf(old, { today: "2026-12-28", serviceDates: ["2027-01-10"], policy: P })).toMatchObject({ delete_on: "2027-02-07", days_left: 41 });
  });

  test("이미지 · 핀(PPT 라이브러리) = 정책이 있어도 저절로 지우지 않는다", () => {
    expect(retentionOf({ kind: "image", uploaded_at: "2020-01-01" }, { today: "2026-12-28", policy: P }).auto_delete).toBe(false);
    expect(retentionOf({ kind: "video", uploaded_at: "2020-01-01", pinned: 1 }, { today: "2026-12-28", policy: P }).auto_delete).toBe(false);
  });

  test("풍선 도움말", () => {
    expect(retentionTitle({ auto_delete: false, last_used: "2026-12-01" })).toContain("저절로 지워지지 않습니다");
    expect(retentionTitle(retentionOf({ kind: "video", last_used_on: "2026-12-01" }, { today: "2026-12-10", policy: P }))).toContain("2026-12-29");
  });

  test("소스 가드 — 화면(편집기)과 서버가 같은 모듈을 쓴다", () => {
    const lib = readFileSync(new URL("../cloud/src/media-library.js", import.meta.url), "utf8");
    expect(lib).toMatch(/from "\.\.\/\.\.\/core\/lib\/media-retention\.js"/);
    const ed = readFileSync(new URL("../client/editor/media-library.js", import.meta.url), "utf8");
    expect(ed).toMatch(/from "\/shared\/media-retention\.js"/);
    expect(readFileSync(new URL("../scripts/gen-assets.js", import.meta.url), "utf8")).toMatch(/"media-retention\.js"/);
  });
});

describe("없는 날짜(리뷰 3 — 2026-13-01 · 2026-02-30)", () => {
  test("계산은 버리고(던지지 않는다) · kstDay는 null", () => {
    expect(kstDay("2026-13-01")).toBeNull();
    expect(kstDay("2026-02-30")).toBeNull();
    expect(isValidDay("2028-02-29")).toBe(true);
    expect(() => retentionOf({ kind: "video", uploaded_at: "2026-10-01T00:00:00Z", last_used_on: "2026-99-99" }, { today: "2026-12-28", serviceDates: ["2026-13-01"] })).not.toThrow();
    expect(lastUsedDay({ uploaded_at: "2026-10-01T00:00:00Z" }, ["2026-13-01"])).toBe("2026-10-01");
  });

  test("예배를 만들거나 날짜를 고칠 때 거절(INVALID_INPUT) — 주보 자동화도", async () => {
    const { as } = await setup();
    const A = as("tab:zz-date");
    for (const date of ["2026-13-01", "2026-02-30", "2026-1-5"]) {
      const e = await rejects(A("create_service", { title: "zz 날짜", date, worship_part: "1부" }));
      expect(e.code).toBe("INVALID_INPUT");
    }
    const { service_id } = await A("create_service", { title: "zz 날짜", date: "2028-02-29", worship_part: "1부" });
    expect((await rejects(A("update_service", { service_id, fields: { date: "2026-02-30" } }))).code).toBe("INVALID_INPUT");
    expect((await A("update_service", { service_id, fields: { title: "zz 날짜 2" } })).ok).toBe(true);
    const spec = { date: "2026-13-01", hymn1: { title: "합성" }, hymn2: { title: "합성" }, reading: { number: 1, title: "합성" },
      scripture: { book: "요한복음", chapter: 1, verse_start: 1, verse_end: 2, ref_text: "합성", page_text: "합성" }, sermon: { title: "합성", preacher: "합성" } };
    const we = await rejects(A("build_weekly_service", { spec, base_service_id: service_id, dry_run: true }));
    expect(we.code).toBe("INVALID_INPUT");
    expect(we.message).toMatch(/실제 있는 YYYY-MM-DD/);   // 스키마가 아니라 날짜 검사가 막았다
    await A("delete_service", { service_id });
  });

  test("가져오기·복제·스냅샷 되살리기는 막지 않고 오늘(KST)로 바꿔 알린다 — 예전 예배도 되살릴 수 있게(2차 리뷰 A)", async () => {
    const { as, db } = await setup();
    const A = as("tab:zz-date2");
    const today = kstDay(Date.now());
    const payload = { format: "worship-service/v2", title: "zz 합성 가져오기", date: "2027-02-30", worship_part: "1부", slides: [{ elements: [] }] };
    const r = await A("import_service", { payload });
    expect(db.query("SELECT date FROM services WHERE id = ?").get(r.service_id).date).toBe(today);
    expect(r.date_replaced).toMatchObject({ from: "2027-02-30", to: today });
    const ok = await A("import_service", { payload: { ...payload, date: "2027-02-28" } });
    expect(ok.date_replaced).toBeUndefined();
    expect(db.query("SELECT date FROM services WHERE id = ?").get(ok.service_id).date).toBe("2027-02-28");
    // 이 기능 전에 들어간 없는 날짜 예배를 복제해도 막히지 않는다
    db.query("UPDATE services SET date = '2026-13-01' WHERE id = ?").run(ok.service_id);
    const d = await A("duplicate_service", { service_id: ok.service_id });
    expect(d.date_replaced).toMatchObject({ from: "2026-13-01", to: today });
    expect(db.query("SELECT date FROM services WHERE id = ?").get(d.service_id).date).toBe(today);
    for (const id of [r.service_id, ok.service_id, d.service_id]) await A("delete_service", { service_id: id });
    // 스냅샷 되살리기(클라우드)는 import_service를 그대로 부르고 알림을 넘긴다 — 소스 가드
    const hist = readFileSync(new URL("../cloud/src/history.tools.js", import.meta.url), "utf8");
    expect(hist).toMatch(/get\("import_service"\)\.handler/);
    expect(hist).toMatch(/r\.date_replaced \? \{ date_replaced: r\.date_replaced \}/);
  });
});
