// 옮기는 날(공존 → 전환)과 되돌리기 — 합성 데이터로 전 과정을 시험한다(네트워크 없음).
//   ① migrate.js sync: 1단계 이전 뒤 설치판에서 바뀐 것(새 예배·고친 장·지운 예배·지운 템플릿·찬양)을 다시 맞춘다.
//      다른 행만 보내고 지운 행은 지운다 · 설정·기본 템플릿은 지우지 않는다 · 클라우드가 쓰기 가능이면 거절 · 두 번째는 0행.
//   ② /_migrate/prune 끝점의 울타리(표·쓰기 가능·기본 템플릿).
//   ③ rollback.js: 클라우드에서 고친 것까지 설치판 worship.db + uploads/로 되살린다(바탕 DB의 콘텐츠·맥 설정은 남긴다,
//      첨부 sha256 확인, 바뀐 바이트는 잡는다).
import { test, expect, describe } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fixture, fakeCloud, newState, sha } from "./_migrate-fixture.js";
import { scanMedia, runLoad, verify, syncApp } from "../migrate/migrate.js";
import { rollback } from "../migrate/rollback.js";

// 1단계 이전까지 끝난 클라우드 + 그 뒤 설치판에서 바뀐 원본
async function migrated({ readonly = true } = {}) {
  const fx = fixture();
  const cloud = fakeCloud({ readonly });
  const scan = await scanMedia(fx.src, fx.up);
  for (const f of scan.files) await cloud.client.putMedia(f);
  await runLoad({ src: fx.src, client: cloud.client, scan, state: newState(), stateDir: fx.dir, budget: 1e9 });
  // 클라우드에만 있는 것: 클라우드가 시드한 기본 템플릿 · 클라우드 설정
  cloud.db.run("INSERT INTO templates (id,name,description,kind,produces,params_schema,spec) VALUES ('builtin-x','기본','d','builtin','slides','{}','{}')");
  cloud.db.run("INSERT INTO settings (key,value) VALUES ('mcp_max_role','reviewer')");
  return { ...fx, cloud };
}

function editSource(fx) {
  fx.src.close();
  const w = new Database(fx.dbPath);
  const now = "2030-01-20T00:00:00Z";
  w.run("DELETE FROM slides WHERE service_id = 'S2'");
  w.run("DELETE FROM services WHERE id = 'S2'");
  w.query("INSERT INTO services (id,title,date,worship_part,created_at,updated_at) VALUES (?,?,?,?,?,?)").run("S3", "가짜 예배 3", "2030-01-20", "1부", now, now);
  writeFileSync(join(fx.up, "01NEW.png"), "new-image");
  w.query("INSERT INTO slides (id,service_id,position,elements) VALUES (?,?,?,?)").run("C0", "S3", 0, JSON.stringify([{ type: "text", text: "새 장" }]));
  w.query("INSERT INTO slides (id,service_id,position,elements) VALUES (?,?,?,?)").run("C1", "S3", 1, JSON.stringify([{ type: "image", url: "/uploads/01NEW.png" }]));
  w.run(`UPDATE slides SET elements = '${JSON.stringify([{ type: "image", url: "/uploads/01AAA.png" }, { type: "text", text: "고침" }])}' WHERE id = 'A2'`);
  w.run("DELETE FROM templates WHERE id = 'custom-1'");
  w.run("INSERT INTO settings (key,value) VALUES ('cloud_mirrors','{}')");
  w.run("INSERT INTO songs (id,title,pages) VALUES (7,'가짜 찬양',1)");
  w.run("INSERT INTO song_pages (song_id,page_no,text) VALUES (7,1,'가짜 가사')");
  w.run("INSERT INTO songs_fts (rowid,title,text,song_id) VALUES (7,'가짜 찬양','가짜 가사',7)");
  w.close();
  return new Database(fx.dbPath, { readonly: true });
}

const byTable = (rep) => Object.fromEntries(rep.tables.map((t) => [t.table, t]));

describe("옮기는 날 다시 맞추기(migrate.js sync)", () => {
  test("다른 행만 보내고 지운 행은 지운다 · 설정·기본 템플릿은 남긴다 · 두 번째는 0", async () => {
    const fx = await migrated();
    const src = editSource(fx);
    const scan = await scanMedia(src, fx.up);
    const state = newState();
    const before = fx.cloud.db.get("SELECT COUNT(*) AS c FROM slides").c;

    const dry = byTable(await syncApp({ src, client: fx.cloud.client, scan, state, stateDir: fx.dir, dryRun: true }));
    expect(dry.services).toMatchObject({ changed: 1, pruned: 1 });            // S3 새로 · S2 지움
    expect(dry.slides).toMatchObject({ changed: 3, pruned: 7 });              // C0·C1·A2 · S2의 7장
    expect(dry.templates).toMatchObject({ changed: 0, pruned: 1 });           // custom-1만(builtin-x는 남긴다)
    expect(dry.settings).toMatchObject({ changed: 0, pruned: 0 });            // cloud_mirrors는 보내지 않는다 · mcp_max_role은 안 지운다
    expect(dry.songs).toMatchObject({ changed: 1, pruned: 0 });
    expect(dry.songs_fts).toMatchObject({ changed: 1 });
    expect(fx.cloud.db.get("SELECT COUNT(*) AS c FROM slides").c).toBe(before);   // 미리 보기는 아무것도 안 쓴다

    for (const f of scan.files) if (!fx.cloud.r2.has(f.name)) await fx.cloud.client.putMedia(f);
    const rep = byTable(await syncApp({ src, client: fx.cloud.client, scan, state, stateDir: fx.dir, budget: 1e9 }));
    expect(rep.slides.written).toBeGreaterThan(0);
    const db = fx.cloud.db;
    expect(db.get("SELECT COUNT(*) AS c FROM slides WHERE service_id = 'S2'").c).toBe(0);
    expect(db.get("SELECT 1 AS x FROM services WHERE id = 'S2'")).toBeNull();
    expect(db.get("SELECT elements FROM slides WHERE id = 'C1'").elements).toContain(sha("new-image"));   // 새 첨부도 sha 이름
    expect(db.get("SELECT elements FROM slides WHERE id = 'A2'").elements).toContain("고침");
    expect(db.get("SELECT 1 AS x FROM templates WHERE id = 'builtin-x'")).not.toBeNull();
    expect(db.get("SELECT 1 AS x FROM templates WHERE id = 'custom-1'")).toBeNull();
    expect(db.get("SELECT value FROM settings WHERE key = 'mcp_max_role'").value).toBe("reviewer");
    expect(db.get("SELECT 1 AS x FROM settings WHERE key = 'cloud_mirrors'")).toBeNull();
    expect(db.get("SELECT COUNT(*) AS c FROM songs_fts WHERE songs_fts MATCH '가짜'").c).toBe(1);

    const v = await verify({ src, client: fx.cloud.client, scan });
    expect(v.ok).toBe(true);
    expect(v.tables.slides).toMatchObject({ differing: 0, cloud_only: 0 });
    expect(v.services.mismatched).toEqual([]);

    const again = byTable(await syncApp({ src, client: fx.cloud.client, scan, state, stateDir: fx.dir, budget: 1e9 }));
    for (const t of Object.values(again)) expect([t.table, t.changed, t.pruned, t.written]).toEqual([t.table, 0, 0, 0]);
  });

  test("클라우드가 쓰기 가능이면 거절(--force로만) · 예산을 넘으면 쓰기 전에 멈춘다", async () => {
    const fx = await migrated({ readonly: false });
    const src = editSource(fx);
    const scan = await scanMedia(src, fx.up);
    await expect(syncApp({ src, client: fx.cloud.client, scan, state: newState(), stateDir: fx.dir })).rejects.toThrow(/쓰기 가능/);
    const ro = await migrated();
    const src2 = editSource(ro);
    const scan2 = await scanMedia(src2, ro.up);
    const n0 = ro.cloud.db.get("SELECT COUNT(*) AS c FROM slides").c;
    await expect(syncApp({ src: src2, client: ro.cloud.client, scan: scan2, state: newState(), stateDir: ro.dir, budget: 3 })).rejects.toThrow(/예산/);
    expect(ro.cloud.db.get("SELECT COUNT(*) AS c FROM slides").c).toBe(n0);
  });
});

describe("/_migrate/prune 울타리", () => {
  test("설정·콘텐츠 표는 거절 · 기본 템플릿은 안 지운다 · 쓰기 가능이면 409", async () => {
    const fx = await migrated();
    await expect(fx.cloud.client.prune("settings", ["backgrounds"])).rejects.toThrow(/지울 수 없는/);
    await expect(fx.cloud.client.prune("bible_verses", [1])).rejects.toThrow(/지울 수 없는/);
    await expect(fx.cloud.client.prune("slides", "A1")).rejects.toThrow(/keys/);
    const r = await fx.cloud.client.prune("templates", ["builtin-x", "custom-1"]);
    expect(r.deleted).toBe(1);
    expect(fx.cloud.db.get("SELECT 1 AS x FROM templates WHERE id = 'builtin-x'")).not.toBeNull();
    const s = await fx.cloud.client.prune("services", ["S2"]);
    expect(s.deleted).toBe(1);
    expect(fx.cloud.db.get("SELECT COUNT(*) AS c FROM slides WHERE service_id = 'S2'").c).toBe(0);   // 장도 함께
    const w = fakeCloud({ readonly: false });
    await expect(w.client.prune("slides", ["A1"])).rejects.toThrow(/쓰기 가능/);
    expect((await w.client.status()).readonly).toBe(false);
  });
});

describe("되돌리기(rollback.js)", () => {
  async function cloudEdited() {
    const fx = await migrated();
    // 옮긴 뒤 클라우드에서 만든 예배(브라우저가 올린 첨부 = sha256 이름)
    const img = new TextEncoder().encode("cloud-made-image");
    const name = `${sha(img)}.webp`;
    fx.cloud.r2.set(name, { size: img.length, sha256: sha(img), bytes: img });
    const now = "2030-02-01T00:00:00Z";
    fx.cloud.db.run("INSERT INTO services (id,title,date,worship_part,created_at,updated_at,created_by) VALUES ('K1','클라우드 예배','2030-02-03','1부',?,?,'someone@example.org')", now, now);
    fx.cloud.db.run("INSERT INTO slides (id,service_id,position,elements) VALUES ('K1a','K1',0,?)", JSON.stringify([{ type: "image", url: `/uploads/${name}` }]));
    fx.cloud.db.run("UPDATE slides SET elements = ? WHERE id = 'B0'", JSON.stringify([{ type: "text", text: "클라우드에서 고침" }]));
    fx.cloud.db.run("DELETE FROM slides WHERE id = 'B6'");
    return { ...fx, name };
  }

  test("클라우드에서 고친 것까지 되살린다 · 바탕 DB의 콘텐츠·맥 설정은 남긴다 · 첨부는 바탕에서 복사하거나 받는다", async () => {
    const fx = await cloudEdited();
    const out = mkdtempSync(join(tmpdir(), "lyra-rollback-"));
    const rep = await rollback({ client: fx.cloud.client, out, baseDb: fx.dbPath, baseUploads: fx.up, origin: "http://cloud", fetchImpl: fx.cloud.fetchMedia });
    expect(rep.ok).toBe(true);
    expect(rep.checks).toEqual({ integrity: "ok", foreign_keys: 0 });
    expect(rep.services).toMatchObject({ total: 3, matched: 3 });
    expect(rep.media).toMatchObject({ missing: [], bad: [] });
    expect(rep.media.downloaded).toBe(1);                       // 클라우드에서 만든 첨부만 받는다
    expect(rep.media.copied).toBe(3);                           // 옮긴 첨부는 바탕 uploads(예전 ULID 이름)에서 내용으로 찾아 복사
    const db = new Database(join(out, "worship.db"), { readonly: true });
    expect(db.query("SELECT title FROM services WHERE id = 'K1'").get().title).toBe("클라우드 예배");
    expect(db.query("SELECT elements FROM slides WHERE id = 'B0'").get().elements).toContain("클라우드에서 고침");
    expect(db.query("SELECT 1 AS x FROM slides WHERE id = 'B6'").get()).toBeNull();
    expect(db.query("SELECT value FROM settings WHERE key = 'library_dir'").get().value).toBe("/Users/someone/PPT");   // 맥 설정은 바탕에서
    expect(db.query("SELECT COUNT(*) AS c FROM bible_verses").get().c).toBe(12);                                         // 콘텐츠는 바탕에서
    expect(db.query("SELECT COUNT(*) AS c FROM slides").get().c).toBe(fx.cloud.db.get("SELECT COUNT(*) AS c FROM slides").c);
    // 모든 참조 첨부가 있고 sha256이 이름과 같다
    for (const r of db.query("SELECT elements, background FROM slides").all()) {
      for (const m of `${r.elements}${r.background ?? ""}`.matchAll(/\/uploads\/([0-9a-f]{64})\.([a-z0-9]+)/g)) {
        const p = join(out, "uploads", `${m[1]}.${m[2]}`);
        expect(existsSync(p)).toBe(true);
        expect(sha(readFileSync(p))).toBe(m[1]);
      }
    }
    expect(readFileSync(join(out, "uploads", fx.name), "utf8")).toBe("cloud-made-image");
  });

  test("바탕 없이(빈 DB) 콘텐츠까지 받는다 · 바뀐 바이트·없는 첨부는 실패로 적는다", async () => {
    const fx = await cloudEdited();
    const out = mkdtempSync(join(tmpdir(), "lyra-rollback-"));
    const tampered = async (url) => {
      if (url.endsWith(fx.name)) return new Response("tampered");
      return fx.cloud.fetchMedia(url);
    };
    fx.cloud.db.run("UPDATE slides SET elements = ? WHERE id = 'B1'", JSON.stringify([{ type: "image", url: `/uploads/${"0".repeat(64)}.png` }]));
    const rep = await rollback({ client: fx.cloud.client, out, origin: "http://cloud", fetchImpl: tampered });
    expect(rep.ok).toBe(false);
    expect(rep.media.bad.map((b) => b.name)).toEqual([fx.name]);
    expect(rep.media.missing).toEqual([`${"0".repeat(64)}.png`]);
    expect(existsSync(join(out, "uploads", fx.name))).toBe(false);   // 바뀐 바이트는 쓰지 않는다
    const db = new Database(join(out, "worship.db"), { readonly: true });
    expect(db.query("SELECT COUNT(*) AS c FROM bible_verses").get().c).toBe(12);   // 바탕이 없으니 콘텐츠도 클라우드에서
    expect(db.query("SELECT COUNT(*) AS c FROM bible_fts WHERE bible_fts MATCH '본문'").get().c).toBe(12);
    expect(db.query("SELECT COUNT(*) AS c FROM settings WHERE key = 'library_dir'").get().c).toBe(0);
  });
});
