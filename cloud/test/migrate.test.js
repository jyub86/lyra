// 이전 도구(cloud/migrate/migrate.js) — 합성(가짜) 원본 DB·업로드로 전 과정을 시험한다:
// 참조된 파일만 sha256으로 · 같은 파일은 한 번만 · url 치환(remapAssets) · 하루 예산에서 멈추고 이어 하기 · 검증.
// 클라우드 쪽은 DO 끝점(handleMigrate)을 bun:sqlite로 흉내 낸 DO 위에서 그대로 부른다(네트워크 없음).
import { test, expect, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb } from "../src/do-runtime.js";
import { MEMBERS_SQL } from "../src/members.js";
import { handleMigrate } from "../src/migrate-do.js";
import { migrate } from "../../core/db/migrate.js";
import { scanMedia, runLoad, verify, makePlan, transformRow, GROUPS, parseArgs } from "../migrate/migrate.js";

const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "lyra-migrate-"));
  const up = join(dir, "uploads");
  const files = {
    "01AAA.png": "png-a", "01DUP.PNG": "png-a",          // 같은 내용 → 하나로
    "01VID.mp4": "video-bytes", "01SND.mp3": "sound", "01ORPHAN.png": "nobody-uses-me",
  };
  Bun.spawnSync(["mkdir", "-p", up]);
  for (const [n, c] of Object.entries(files)) writeFileSync(join(up, n), c);
  const dbPath = join(dir, "src.db");
  const raw = new Database(dbPath, { create: true });
  raw.exec(SCHEMA);
  const now = "2030-01-01T00:00:00Z";
  raw.query("INSERT INTO services (id,title,date,worship_part,created_at,updated_at,tracks) VALUES (?,?,?,?,?,?,?)")
    .run("S1", "가짜 예배 1", "2030-01-06", "1부", now, now, JSON.stringify([{ id: "t", name: "음악", url: "/uploads/01SND.mp3" }]));
  raw.query("INSERT INTO services (id,title,date,worship_part,created_at,updated_at) VALUES (?,?,?,?,?,?)").run("S2", "가짜 예배 2", "2030-01-13", "1부", now, now);
  const slide = raw.query("INSERT INTO slides (id,service_id,position,background,elements) VALUES (?,?,?,?,?)");
  slide.run("A1", "S1", 0, JSON.stringify({ type: "video", url: "/uploads/01VID.mp4", loop: true }), JSON.stringify([{ type: "text", text: "가사" }]));
  slide.run("A2", "S1", 1, null, JSON.stringify([{ type: "image", url: "/uploads/01AAA.png", x: 0, y: 0, w: 1, h: 1 }]));
  slide.run("A3", "S1", 2, null, JSON.stringify([{ type: "image", url: "/uploads/01DUP.PNG" }]));
  for (let i = 0; i < 7; i++) slide.run(`B${i}`, "S2", i, null, JSON.stringify([{ type: "text", text: `장 ${i}` }]));
  raw.query("INSERT INTO templates (id,name,description,kind,produces,params_schema,spec) VALUES (?,?,?,?,?,?,?)")
    .run("custom-1", "가사 배경", "d", "custom", "slides", "{}", JSON.stringify({ background: { type: "video", url: "/uploads/01VID.mp4" }, elements: [] }));
  raw.query("INSERT INTO settings (key,value) VALUES (?,?)").run("backgrounds", JSON.stringify([{ id: "b1", name: "물결", background: { type: "video", url: "/uploads/01VID.mp4" } }]));
  raw.query("INSERT INTO settings (key,value) VALUES (?,?)").run("library_dir", "/Users/someone/PPT");
  raw.query("INSERT INTO hymns (number,title) VALUES (1,'가짜 찬송')").run();
  raw.query("INSERT INTO hymn_verses (hymn_number,verse_no,label,text) VALUES (1,1,'1절','가짜 가사 한 줄')").run();
  raw.query("INSERT INTO hymns_fts (rowid,title,text,number) VALUES (1,'가짜 찬송','가짜 가사 한 줄',1)").run();
  raw.query("INSERT INTO bible_books (book_order,name,short_name,testament,chapter_count) VALUES (1,'가짜서','가',  'old', 1)").run();
  for (let v = 1; v <= 12; v++) {
    raw.query("INSERT INTO bible_verses (book_order,chapter,verse,text) VALUES (1,1,?,?)").run(v, `가짜 본문 ${v}`);
    raw.query("INSERT INTO bible_fts (rowid,text,book_order,chapter,verse) VALUES (?,?,1,1,?)").run(v, `가짜 본문 ${v}`, v);
  }
  raw.close();
  return { dir, up, dbPath, src: new Database(dbPath, { readonly: true }) };
}

function fakeCloud() {
  const db = createDoDb(fakeDoStorage());
  migrate(db, SCHEMA);
  db.exec(MEMBERS_SQL);
  const r2 = new Map();
  const call = async (method, path, body) => {
    const url = new URL(`http://do${path}`);
    const res = await handleMigrate(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url, db);
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    return j;
  };
  return {
    db, r2,
    client: {
      status: () => call("GET", "/_migrate/status"),
      rows: (table, columns, rows) => call("POST", "/_migrate/rows", { table, columns, rows }),
      dump: (table, after, limit = 1000) => call("GET", `/_migrate/dump?table=${table}&after=${after}&limit=${limit}`),
      putMedia: async (f) => { const b = await Bun.file(f.path).bytes(); expect(sha(b)).toBe(f.sha256); r2.set(f.name, { size: b.length, sha256: sha(b) }); return { already: false }; },
      verifyMedia: async (names) => ({ items: names.map((n) => ({ name: n, exists: r2.has(n), size: r2.get(n)?.size ?? null, sha256: r2.get(n)?.sha256 ?? null })) }),
    },
  };
}
const newState = () => ({ version: 1, media: {}, sha_cache: {}, tables: {}, ledger: {}, batches: [] });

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
