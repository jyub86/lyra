// 올린 파일 보관 규칙(core/lib/media-retention.js) — 화면의 "남은 날"과 정리 작업의 "지울 차례"가 같은 함수인지 · 경계 날. 합성 값만.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { RETENTION_DAYS, retentionOf, isDue, lastUsedDay, kstDay, retentionText, retentionTitle } from "../core/lib/media-retention.js";

const P = { video: 28, audio: 28 };   // 시험용 정책(정리 작업을 켤 때의 값) — 지금 쓰는 표는 비어 있다

describe("보관 규칙", () => {
  test("지금은 어떤 종류도 저절로 지우지 않는다(클라우드에 정리 작업이 없다)", () => {
    expect(Object.keys(RETENTION_DAYS)).toEqual([]);
    for (const kind of ["video", "audio", "image", "other"]) {
      const r = retentionOf({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28" });
      expect(r.auto_delete).toBe(false);
      expect(retentionText(r)).toBe("자동 삭제 없음");
      expect(isDue({ kind, uploaded_at: "2020-01-01T00:00:00Z" }, { today: "2026-12-28" })).toBe(false);
    }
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
