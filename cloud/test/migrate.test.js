// 이전 도구(cloud/migrate/migrate.js) — 합성(가짜) 원본 DB·업로드로 전 과정을 시험한다:
// 참조된 파일만 sha256으로 · 같은 파일은 한 번만 · url 치환(remapAssets) · 하루 예산에서 멈추고 이어 하기 · 검증.
// 클라우드 쪽은 DO 끝점(handleMigrate)을 bun:sqlite로 흉내 낸 DO 위에서 그대로 부른다(네트워크 없음).
import { test, expect, describe } from "bun:test";
import { join } from "node:path";
import { fixture, fakeCloud, newState, sha } from "./_migrate-fixture.js";
import { scanMedia, runLoad, verify, makePlan, transformRow, GROUPS, parseArgs } from "../migrate/migrate.js";

describe("미디어 훑기", () => {
  test("참조된 파일만 · 같은 내용은 하나로 · 확장자는 소문자 · 고아는 빠진다", async () => {
    const { src, up } = fixture();
    const scan = await scanMedia(src, up);
    expect(scan.refs).toBe(4);                               // VID · AAA · DUP · SND (템플릿·배경 라이브러리의 VID는 같은 url)
    expect(scan.files.length).toBe(3);                       // AAA와 DUP는 내용이 같다
    expect(scan.map["/uploads/01AAA.png"]).toBe(scan.map["/uploads/01DUP.PNG"]);
    expect(scan.map["/uploads/01AAA.png"]).toBe(`/uploads/${sha("png-a")}.png`);
    expect(Object.values(scan.map).every((u) => /^\/uploads\/[0-9a-f]{64}\.[a-z0-9]+$/.test(u))).toBe(true);
    expect(JSON.stringify(scan)).not.toContain("ORPHAN");
    expect(scan.missing).toEqual([]);
  });

  test("원본에 없는 파일은 missing으로 알린다", async () => {
    const { src, up } = fixture();
    Bun.spawnSync(["rm", join(up, "01SND.mp3")]);
    const scan = await scanMedia(src, up);
    expect(scan.missing.map((m) => m.url)).toEqual(["/uploads/01SND.mp3"]);
  });
});

describe("행 변환(remapAssets)", () => {
  test("바뀐 것만 다시 직렬화 · 템플릿·배경 라이브러리·트랙도 치환", async () => {
    const { src, up } = fixture();
    const { map } = await scanMedia(src, up);
    const untouched = src.query("SELECT * FROM slides WHERE id = 'B0'").get();
    expect(transformRow("slides", untouched, map)).toBe(untouched);   // 같은 객체 = 글자 그대로
    const a1 = transformRow("slides", src.query("SELECT * FROM slides WHERE id = 'A1'").get(), map);
    expect(JSON.parse(a1.background).url).toBe(map["/uploads/01VID.mp4"]);
    expect(JSON.parse(transformRow("services", src.query("SELECT * FROM services WHERE id = 'S1'").get(), map).tracks)[0].url).toBe(map["/uploads/01SND.mp3"]);
    expect(JSON.parse(transformRow("templates", src.query("SELECT * FROM templates WHERE id = 'custom-1'").get(), map).spec).background.url).toBe(map["/uploads/01VID.mp4"]);
    expect(JSON.parse(transformRow("settings", src.query("SELECT * FROM settings WHERE key = 'backgrounds'").get(), map).value)[0].background.url).toBe(map["/uploads/01VID.mp4"]);
  });
});

describe("적재 — 하루 예산 · 체크포인트 · 이어 하기 · 검증", () => {
  test("예산에서 멈추고, 다음 날 이어서 끝까지 · 검증 일치", async () => {
    const { src, up, dir } = fixture();
    const cloud = fakeCloud();
    const scan = await scanMedia(src, up);
    for (const f of scan.files) await cloud.client.putMedia(f);
    const state = newState();
    const plan = makePlan(src);
    expect(plan.groups.map((g) => g.id)).toEqual(["day1", "day2", "day3"]);
    const days = [];
    for (let d = 1; d <= 30; d++) {
      const today = `2030-01-${String(d).padStart(2, "0")}`;
      const rep = await runLoad({ src, client: cloud.client, scan, state, stateDir: dir, budget: 12, today, batchRows: 4 });
      days.push({ today, spent: state.ledger[today], stopped: !!rep.stopped });
      if (!rep.stopped) break;
    }
    expect(days.length).toBeGreaterThan(2);                       // 여러 날로 나뉘었다
    expect(days.every((d) => d.spent <= 12)).toBe(true);          // 날마다 예산 안
    expect(days.at(-1).stopped).toBe(false);
    const allTables = GROUPS.flatMap((g) => g.tables).filter((t) => src.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(t));
    expect(allTables.every((t) => state.tables[t]?.done)).toBe(true);
    // 클라우드 내용
    expect(cloud.db.get("SELECT COUNT(*) AS c FROM slides").c).toBe(10);
    expect(cloud.db.get("SELECT value FROM settings WHERE key = 'library_dir'")).toBeNull();   // 맥 폴더 경로는 옮기지 않는다
    expect(cloud.db.get("SELECT elements FROM slides WHERE id = 'A2'").elements).toContain(sha("png-a"));
    expect(cloud.db.get("SELECT COUNT(*) AS c FROM bible_fts WHERE bible_fts MATCH '본문'").c).toBe(12);
    // 다시 돌려도(체크포인트) 아무것도 안 한다 · 같은 묶음을 다시 보내도 덮어쓰기라 행 수가 같다
    const again = await runLoad({ src, client: cloud.client, scan, state, stateDir: dir, budget: 12, today: "2030-02-01" });
    expect(again.stopped).toBeNull();
    expect(state.ledger["2030-02-01"]).toBe(0);
    await cloud.client.rows("slides", ["id", "service_id", "position", "elements"], [["B0", "S2", 0, "[]"]]);
    expect(cloud.db.get("SELECT COUNT(*) AS c FROM slides").c).toBe(10);
    await cloud.client.rows("slides", ["id", "service_id", "position", "elements"], [["B0", "S2", 0, src.query("SELECT elements FROM slides WHERE id='B0'").get().elements]]);

    const rep = await verify({ src, client: cloud.client, scan });
    expect(rep.ok).toBe(true);
    expect(rep.services).toEqual({ total: 2, matched: 2, mismatched: [] });
    expect(rep.media).toMatchObject({ expected: 3, ok: 3, old_style_refs: 0, dangling_refs: 0 });
  });

  test("검증은 어긋남을 잡는다(슬라이드 하나 바뀜 · 파일 하나 없음)", async () => {
    const { src, up, dir } = fixture();
    const cloud = fakeCloud();
    const scan = await scanMedia(src, up);
    for (const f of scan.files.slice(1)) await cloud.client.putMedia(f);   // 하나는 안 올림
    await runLoad({ src, client: cloud.client, scan, state: newState(), stateDir: dir, budget: 1e9 });
    cloud.db.run("UPDATE slides SET elements = '[]' WHERE id = 'B3'");
    const rep = await verify({ src, client: cloud.client, scan });
    expect(rep.ok).toBe(false);
    expect(rep.tables.slides.differing).toBe(1);
    expect(rep.media.ok).toBe(2);
  });

  test("DO 끝점: 모르는 표·열은 거절", async () => {
    const cloud = fakeCloud();
    await expect(cloud.client.rows("library_index", ["path"], [["/x"]])).rejects.toThrow(/옮길 수 없는/);
    await expect(cloud.client.rows("slides", ["id", "evil; DROP TABLE x"], [["a", 1]])).rejects.toThrow(/columns/);
    await expect(cloud.client.rows("slides", ["id", "nope"], [["a", 1]])).rejects.toThrow(/열이 없습니다/);
  });

  test("인자 해석", () => {
    expect(parseArgs(["run", "--db", "a.db", "--budget", "100", "--dry"])).toEqual({ cmd: "run", db: "a.db", budget: "100", dry: true });
  });
});
