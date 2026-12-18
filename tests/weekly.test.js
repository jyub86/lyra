// 주보 조립 도구 build_weekly_service (설계 3.7.6 ①, 7.1 ④⑨) — 합성 데이터만 쓴다.
//   ① 회귀: 도구로 옮기기 전 스크립트(git 7732959)와 새 도구를 합성 4주치로 돌려 출력·결과 예배가 같은지
//   ② dry_run은 아무것도 쓰지 않는다 ③ 한 트랜잭션(중간 실패 = 아무것도 안 남음) ④ 스냅샷(30개 보관·되살리기)
//   ⑤ 광고 이미지는 이미 올린 url ⑥ 역할(automation 가능, reviewer 불가)
import { test, expect, describe } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setup, rejects } from "./_setup.js";
import { BASE_ID, insertBase, insertContent, weeklySpecs, buildSyntheticDataDir } from "./fixtures/weekly-fixture.js";

const { db, reg } = await setup();
insertContent(db);
insertBase(db);
const call = (name, args = {}, actor = null) => reg.execute(name, args, reg.makeCtx({ actor }));
const count = (sql, ...p) => db.get(sql, ...p).n;
const specs = weeklySpecs(mkdtempSync(join(tmpdir(), "lyra-weekly-img-")));
// 이미지 광고는 테스트 저장소에 미리 올려 url로 바꾼다(설치판 래퍼가 하는 일).
async function withUploads(spec) {
  const s = structuredClone(spec);
  for (const a of s.announcements || []) {
    if (!a.image) continue;
    const bytes = await Bun.file(a.image).arrayBuffer();
    a.image = (await call("upload_media", { filename: "ad.png", data_base64: Buffer.from(bytes).toString("base64") })).url;
  }
  return s;
}
const totals = () => ({
  services: count("SELECT COUNT(*) AS n FROM services"),
  slides: count("SELECT COUNT(*) AS n FROM slides"),
  snapshots: count("SELECT COUNT(*) AS n FROM service_snapshots"),
});

describe("회귀: 예전 스크립트 = 새 도구 (합성 4주치)", () => {
  test("출력 줄(dry_run·실제 실행)과 만들어진 예배가 슬라이드 하나하나까지 같다", async () => {
    const { compareOne } = await import("./weekly-regression.js");
    const dir = mkdtempSync(join(tmpdir(), "lyra-weekly-data-"));
    try {
      const { base, specs: paths } = await buildSyntheticDataDir(join(dir, "data"));
      const results = await Promise.all(paths.map((spec) => compareOne({ dataDir: join(dir, "data"), spec, base })));
      for (const r of results) {
        expect({ spec: r.spec.split("/").pop(), error: r.error ?? null, ok: r.ok }).toEqual({ spec: r.spec.split("/").pop(), error: null, ok: true });
        expect(r.lines.legacy).toBeGreaterThan(10);   // 실제로 비교할 줄이 있었다
        expect(r.slides.legacy).toBeGreaterThan(25);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("build_weekly_service", () => {
  test("dry_run은 아무것도 쓰지 않고 계획만 돌려준다", async () => {
    const before = totals();
    const r = await call("build_weekly_service", { spec: await withUploads(specs[0]), base_service_id: BASE_ID, dry_run: true });
    expect(totals()).toEqual(before);   // 업로드는 저장소에만 — DB 행은 그대로
    expect(r).toMatchObject({ dry_run: true, service_id: null, snapshot_id: null, title: "2030-02-03 주일오전예배" });
    expect(r.edits).toContain('찬송 901장 "합성 찬송 901"');
    expect(r.edits).toContain("말씀선포 \"합성 설교 제목\"");
    expect(r.blocks.announcements).toBe(2);
    expect(r.hymn_design).toEqual({ applied: r.blocks.hymn1 + r.blocks.hymn2, background: "video" });
    expect(r.todo).toEqual([
      "찬양대 가사 (합성 찬양 1 / 합성 찬양 2) — 크로마키 가사 슬라이드는 지난주 곡 그대로",
      "새가족 명단 — 주보에 없음",
      "설교 인용 성구 — 지난주 설교 것 그대로",
    ]);
    expect(r.warnings).toEqual([]);
  });

  test("실제 실행: 새 예배 + Base 스냅샷을 한 번에 — 장수는 dry_run과 같다", async () => {
    const spec = await withUploads(specs[1]);
    const dry = await call("build_weekly_service", { spec, base_service_id: BASE_ID, dry_run: true });
    const r = await call("build_weekly_service", { spec, base_service_id: BASE_ID }, { kind: "bot", id: "bot:weekly-bulletin", role: "automation", via: "mcp" });
    expect(r.service_id).toBeTruthy();
    expect(r.total).toBe(dry.total);
    const svc = await call("get_service", { service_id: r.service_id });
    expect(svc).toMatchObject({ title: "2030-02-10 주일오전예배", date: "2030-02-10", worship_part: "1부", theme_id: "black", transition: "fade" });
    expect(svc.theme_overrides).toEqual({ accent: "#ffcc00" });
    expect(svc.slides.length).toBe(dry.total);
    expect(svc.slides.every((s) => s.updated_by === "bot:weekly-bulletin (MCP)")).toBe(true);
    // 봇이 만든 예배 — 자동화 역할이 장을 지울 수 있는 유일한 예배(설계 3.7.3)
    expect(svc.created_by).toBe("bot:weekly-bulletin");
    // 찬송 가사 장에는 Base의 가사 디자인과 영상 배경이 입혀진다(번호 없는 2번 찬송은 만들지 못하고 TODO)
    const lyrics = svc.slides.filter((s) => s.elements.some((e) => e.type === "hymn"));
    expect(lyrics.length).toBe(r.blocks.hymn1);
    expect(lyrics.every((s) => s.background?.type === "video" && s.elements.length === 1 && s.elements[0].shadow === true)).toBe(true);
    expect(r.todo[0]).toContain("번호 없는 합성 곡");

    // 스냅샷: 목록 → payload → import_service로 Base 되살리기
    const { snapshots } = await call("get_service_snapshots", { service_id: BASE_ID });
    expect(snapshots[0]).toMatchObject({ id: r.snapshot_id, service_id: BASE_ID, title: "합성 Base", reason: "build_weekly_service 2030-02-10" });
    const snap = await call("get_service_snapshots", { snapshot_id: r.snapshot_id });
    expect(snap.payload.format).toBe("worship-service/v2");
    expect(snap.payload.assets).toEqual([]);   // 첨부는 빼고(uploads에 그대로 있다)
    const back = await call("import_service", { payload: snap.payload, title: "zz 되살림" });
    expect((await call("get_service", { service_id: back.service_id })).slides.length).toBe(snap.slides);
    for (const id of [r.service_id, back.service_id]) await call("delete_service", { service_id: id });
  });

  test("한 트랜잭션: 슬라이드를 쓰다 실패하면 새 예배도 스냅샷도 남지 않는다", async () => {
    const before = totals();
    db.run(`CREATE TEMP TRIGGER zz_boom BEFORE INSERT ON slides WHEN NEW.elements LIKE '%합성 광고 하나%'
            BEGIN SELECT RAISE(ABORT, 'zz boom'); END`);
    try {
      const e = await rejects(call("build_weekly_service", { spec: await withUploads(specs[0]), base_service_id: BASE_ID }));
      expect(e.message).toContain("zz boom");
    } finally {
      db.run("DROP TRIGGER zz_boom");
    }
    expect(totals()).toEqual(before);
  });

  test("광고 이미지: 실제 실행은 저장소에 없는 url을 거절, dry_run은 경고만", async () => {
    const spec = structuredClone(specs[1]);   // image = 이 컴퓨터의 파일 경로(올리지 않음)
    const before = totals();
    const e = await rejects(call("build_weekly_service", { spec, base_service_id: BASE_ID }));
    expect(e.message).toContain("upload_media");
    expect(totals()).toEqual(before);
    const dry = await call("build_weekly_service", { spec, base_service_id: BASE_ID, dry_run: true });
    expect(dry.warnings.some((w) => w.includes("저장소에 없습니다"))).toBe(true);
  });

  test("Base 구조가 바뀌었으면(필수 순서 없음) 아무것도 안 쓰고 이유를 알려 준다", async () => {
    const { service_id } = await call("create_service", { title: "zz 빈 Base", date: "2030-01-01", worship_part: "1부" });
    await call("add_slide", { service_id, elements: [{ type: "text", text: "묵 도", size: 9, align: "center" }] });
    const before = totals();
    const e = await rejects(call("build_weekly_service", { spec: specs[2], base_service_id: service_id, dry_run: true }));
    expect(e.message).toContain("순서 슬라이드가 없습니다");
    expect(e.message).toContain("교독문");
    expect(totals()).toEqual(before);
    await call("delete_service", { service_id });
  });

  test("Base id: 인자 → 설정 weekly_base_service_id → 없으면 오류", async () => {
    const e = await rejects(call("build_weekly_service", { spec: specs[2], dry_run: true }));
    expect(e.message).toContain("base_service_id");
    db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('weekly_base_service_id', ?)", BASE_ID);
    try {
      const r = await call("build_weekly_service", { spec: specs[2], dry_run: true });
      expect(r.base.service_id).toBe(BASE_ID);
      expect(r.blocks.announcements).toBe(0);   // 광고 0개 → 교회소식 뒤 블록만 지운다
    } finally {
      db.run("DELETE FROM settings WHERE key = 'weekly_base_service_id'");
    }
  });

  test("역할: access add — 자동화 봇은 되고(위) 검토자는 FORBIDDEN", async () => {
    const e = await rejects(call("build_weekly_service", { spec: specs[2], base_service_id: BASE_ID, dry_run: true },
      { kind: "user", id: "r@example.org", role: "reviewer" }));
    expect(e.code).toBe("FORBIDDEN");
    expect(reg.get("build_weekly_service").access).toBe("add");
  });

  test("스냅샷은 예배마다 최근 30개만 남긴다", async () => {
    const { takeSnapshot, SNAPSHOT_KEEP } = await import("../core/tools/snapshot.tools.js");
    const ids = [];
    for (let i = 0; i < SNAPSHOT_KEEP + 3; i++) ids.push(takeSnapshot(db, "zz-snap", { title: `t${i}`, slides: [] }, { reason: "zz" }));
    const left = db.all("SELECT id FROM service_snapshots WHERE service_id = 'zz-snap' ORDER BY rowid").map((r) => r.id);
    expect(left.length).toBe(SNAPSHOT_KEEP);
    expect(left).toEqual(ids.slice(-SNAPSHOT_KEEP));
    db.run("DELETE FROM service_snapshots WHERE service_id = 'zz-snap'");
  });

  test("자동 스냅샷(auto-…)은 따로 14개 — 주보 Base 스냅샷을 밀어내지 않는다(거꾸로도)", async () => {
    const { takeSnapshot, SNAPSHOT_KEEP, SNAPSHOT_KEEP_AUTO } = await import("../core/tools/snapshot.tools.js");
    expect(SNAPSHOT_KEEP_AUTO).toBe(14);
    const snap = (reason) => takeSnapshot(db, "zz-pool", { title: reason, slides: [] }, { reason });
    const base = [snap("build_weekly_service 2030-12-01"), snap("build_weekly_service 2030-12-08"), snap(null)];
    const autos = [];
    for (let i = 0; i < 40; i++) autos.push(snap(i % 2 ? `auto-daily 2030-12-${10 + (i % 18)}` : "auto-before-delete remove_slide"));
    const rows = () => db.all("SELECT id, reason FROM service_snapshots WHERE service_id = 'zz-pool' ORDER BY rowid");
    const isAuto = (r) => (r.reason || "").startsWith("auto-");
    expect(rows().filter((r) => !isAuto(r)).map((r) => r.id)).toEqual(base);          // Base는 하나도 안 빠졌다
    expect(rows().filter(isAuto).map((r) => r.id)).toEqual(autos.slice(-SNAPSHOT_KEEP_AUTO));
    // 거꾸로: 주보 스냅샷이 30개를 넘겨도 자동 14개는 그대로
    const more = [];
    for (let i = 0; i < SNAPSHOT_KEEP + 5; i++) more.push(snap(`build_weekly_service w${i}`));
    expect(rows().filter((r) => !isAuto(r)).map((r) => r.id)).toEqual([...base, ...more].slice(-SNAPSHOT_KEEP));
    expect(rows().filter(isAuto).map((r) => r.id)).toEqual(autos.slice(-SNAPSHOT_KEEP_AUTO));
    expect(rows().length).toBe(SNAPSHOT_KEEP + SNAPSHOT_KEEP_AUTO);
    db.run("DELETE FROM service_snapshots WHERE service_id = 'zz-pool'");
  });
});
