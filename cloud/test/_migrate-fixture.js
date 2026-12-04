// 이전 도구 시험용 합성 원본(가짜 예배·첨부)과 가짜 클라우드(DO 끝점 handleMigrate를 bun:sqlite DO 위에서 그대로) —
// migrate.test.js(적재·검증)와 cutover.test.js(다시 맞추기·되돌리기)가 같이 쓴다.
import { expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb } from "../src/do-runtime.js";
import { MEMBERS_SQL } from "../src/members.js";
import { handleMigrate } from "../src/migrate-do.js";
import { migrate } from "../../core/db/migrate.js";

export const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
export const sha = (b) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

export function fixture() {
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

export function fakeCloud({ readonly = true } = {}) {
  const db = createDoDb(fakeDoStorage());
  migrate(db, SCHEMA);
  db.exec(MEMBERS_SQL);
  const r2 = new Map();
  const call = async (method, path, body) => {
    const url = new URL(`http://do${path}`);
    const res = await handleMigrate(new Request(url, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), url, db, { readonly });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error);
    return j;
  };
  // /uploads/<이름> 흉내(되돌리기가 첨부를 받는 길) — R2에 있는 바이트를 그대로.
  const fetchMedia = async (url) => {
    const name = decodeURIComponent(new URL(url).pathname.replace(/^\/uploads\//, ""));
    const o = r2.get(name);
    return o ? new Response(o.bytes) : new Response("not found", { status: 404 });
  };
  return {
    db, r2, fetchMedia,
    client: {
      status: () => call("GET", "/_migrate/status"),
      rows: (table, columns, rows) => call("POST", "/_migrate/rows", { table, columns, rows }),
      dump: (table, after, limit = 1000) => call("GET", `/_migrate/dump?table=${table}&after=${after}&limit=${limit}`),
      putMedia: async (f) => { const b = await Bun.file(f.path).bytes(); expect(sha(b)).toBe(f.sha256); r2.set(f.name, { size: b.length, sha256: sha(b), bytes: b }); return { already: false }; },
      prune: (table, keys) => call("POST", "/_migrate/prune", { table, keys }),
      verifyMedia: async (names) => ({ items: names.map((n) => ({ name: n, exists: r2.has(n), size: r2.get(n)?.size ?? null, sha256: r2.get(n)?.sha256 ?? null })) }),
    },
  };
}
export const newState = () => ({ version: 1, media: {}, sha_cache: {}, tables: {}, ledger: {}, batches: [] });

