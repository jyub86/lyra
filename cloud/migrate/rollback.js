#!/usr/bin/env bun
// 되돌리기 — 클라우드(교회 DO의 SQLite + R2)에서 **설치판 데이터 폴더**(worship.db + uploads/)를 다시 만든다(설계 7장 · 10).
// 클라우드로 옮긴 뒤 클라우드를 접어야 할 때(요금·장애·결정 번복) 그동안 클라우드에서 만든 예배를 잃지 않게.
//
//   bun run cloud/migrate/rollback.js --url <Lyra 주소> --out <새 데이터 폴더> [--base-data <설치판 data 폴더 사본>]
//        [--base-db <worship.db 사본>] [--base-uploads <uploads 폴더>] [--content]
//
//   --base-data   옮기기 전 설치판 데이터 폴더(의 사본) — worship.db를 바탕으로 쓰고(성경·찬송 등 콘텐츠 표, 이 맥에만 있는 설정),
//                 uploads/에 이미 있는 파일은 내려받지 않고 복사한다. 없으면 빈 DB에서 시작해 콘텐츠 표까지 클라우드에서 받는다.
//   --content     바탕 DB가 있어도 콘텐츠 표(성경·찬송·교독문)까지 클라우드 것으로 바꾼다.
//
// 인증(환경변수 — migrate.js와 같다): LYRA_MIGRATE_TOKEN(+ 배포판이면 CF_ACCESS_CLIENT_ID/SECRET, 로컬은 LYRA_DEV_USER).
// 덤프는 /_migrate/dump(읽기만), 첨부는 /uploads/<sha256>.<ext>(Access 서비스 토큰). 둘 다 클라우드에 쓰지 않는다.
//
// 하는 일
//   ① 앱 표(예배·장·템플릿·테마·설정·스냅샷·찬양)를 클라우드 덤프로 **통째로 바꾼다**(설정은 합친다 — 이 맥의 library_dir 등은 남긴다).
//      열은 양쪽에 다 있는 것만(설치판이 예전 버전이어도 된다). 한 트랜잭션 — 중간에 실패하면 바탕 DB 그대로.
//   ② 그 행들이 가리키는 /uploads 파일을 모은다: 바탕 uploads에 있으면 복사, 없으면 클라우드에서 받는다.
//      <sha256>.<ext> 이름은 받은 바이트의 sha256이 이름과 같은지 확인한다(다르면 버리고 실패로 적는다).
//   ③ 확인: integrity_check · foreign_key_check · 표마다 행 수(클라우드 = 결과) · 예배별 장 수 · 첨부 전부 있음 → 보고서.
// 결과 폴더는 비어 있어야 하고 저장소 밖이어야 한다(실데이터가 담긴다). 바탕 폴더는 읽기만 한다.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { wrapBunDatabase } from "../../core/runtime/sqlite-bun.js";
import { migrate as migrateSchema } from "../../core/db/migrate.js";
import { GROUPS, APP_TABLES, makeClient, parseArgs } from "./migrate.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHEMA = join(REPO, "core/db/schema.sql");
const FTS = new Set(["hymns_fts", "songs_fts", "readings_fts", "bible_fts"]);
const CONTENT_TABLES = GROUPS.flatMap((g) => g.tables).filter((t) => !APP_TABLES.includes(t));
// 되돌린 DB에는 의미가 없는 설정(클라우드에서 받은 사본 목록 — 가리키던 예배 id가 바뀐다).
const DROP_SETTINGS = ["cloud_mirrors"];
const SHA_NAME = /^([0-9a-f]{64})\.[a-z0-9]{1,10}$/;
const UPLOAD_REF = /\/uploads\/([A-Za-z0-9][A-Za-z0-9._-]{0,200})/g;
const log = (...a) => console.log(...a);
const n = (x) => Number(x).toLocaleString("en-US");

async function dumpAll(client, table) {
  const out = [];
  for (let after = 0; after != null;) {
    const r = await client.dump(table, after, 1000);
    out.push(...r.rows);
    after = r.next;
  }
  return out;
}

function checkOut(dir) {
  if (!dir) throw new Error("--out <새 데이터 폴더>가 필요합니다(저장소 밖, 비어 있어야 함)");
  const abs = resolve(dir);
  if (abs === REPO || abs.startsWith(REPO + sep)) throw new Error(`결과 폴더는 저장소 밖이어야 합니다(실데이터가 담긴다): ${abs}`);
  if (existsSync(abs) && readdirSync(abs).length) throw new Error(`결과 폴더가 비어 있지 않습니다: ${abs} — 덮어쓰지 않습니다`);
  mkdirSync(join(abs, "uploads"), { recursive: true });
  return abs;
}

async function sha256File(path) {
  const h = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) h.update(chunk);
  return h.digest("hex");
}

// 클라우드 덤프 행들을 로컬 표에 넣는다. replace=false(설정)면 합친다.
function restoreTable(raw, table, rows, { replace = true } = {}) {
  const local = raw.query(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!local.length) return { table, skipped: "로컬에 표가 없음" };
  const fts = FTS.has(table);
  const cloudCols = rows.length ? Object.keys(rows[0]).filter((c) => c !== "__rowid") : local;
  const cols = local.filter((c) => cloudCols.includes(c));
  const dropped = cloudCols.filter((c) => !local.includes(c));
  const ins = fts ? ["rowid", ...cols] : cols;
  if (replace) raw.run(`DELETE FROM ${table}`);
  const stmt = raw.prepare(`INSERT OR REPLACE INTO ${table} (${ins.join(",")}) VALUES (${ins.map(() => "?").join(",")})`);
  for (const r of rows) stmt.run(...ins.map((c) => (c === "rowid" ? r.__rowid : r[c] ?? null)));
  return { table, rows: rows.length, columns: cols.length, cloud_only_columns: dropped };
}

export async function rollback({ client, out, baseDb = null, baseUploads = null, content = false, mediaHeaders = {}, origin, fetchImpl = fetch, concurrency = 4 }) {
  const rep = { started_at: new Date().toISOString(), origin, base_db: !!baseDb, tables: [], media: {}, services: {}, checks: {}, ok: true };
  const dbPath = join(out, "worship.db");
  mkdirSync(join(out, "uploads"), { recursive: true });
  if (baseDb) copyFileSync(baseDb, dbPath);
  const raw = new Database(dbPath, { create: true });
  raw.exec("PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = OFF;");
  migrateSchema(wrapBunDatabase(raw), readFileSync(SCHEMA, "utf8"));   // 예전 버전 바탕 DB에도 새 열을 더한다(비파괴)

  const tables = [...APP_TABLES, ...(content || !baseDb ? CONTENT_TABLES : [])];
  const order = GROUPS.flatMap((g) => g.tables).filter((t) => tables.includes(t));
  const dumps = {};
  for (const t of order) {
    dumps[t] = await dumpAll(client, t);
    log(`  덤프 ${t}: ${n(dumps[t].length)}행`);
  }
  raw.transaction(() => {
    for (const t of order) rep.tables.push(restoreTable(raw, t, dumps[t], { replace: t !== "settings" }));
    for (const k of DROP_SETTINGS) raw.run("DELETE FROM settings WHERE key = ?", k);
  })();

  // ② 첨부 — 앱 표의 모든 글자에서 /uploads/<이름>을 찾는다(장·트랙·템플릿·배경 라이브러리·스냅샷·찬양 어디든).
  const names = new Set();
  for (const t of APP_TABLES) for (const r of dumps[t] || []) for (const v of Object.values(r)) {
    if (typeof v === "string" && v.includes("/uploads/")) for (const m of v.matchAll(UPLOAD_REF)) names.add(m[1]);
  }
  const media = { referenced: names.size, copied: 0, downloaded: 0, bytes: 0, missing: [], bad: [] };
  const queue = [...names].sort();
  // 바탕 uploads는 옮기기 전 이름(<ULID>.<ext>)이고 클라우드는 <sha256>.<ext>다 → 내용(sha256)으로 찾아 복사한다
  // (588개·210MB를 다시 받지 않는다). 처음 필요할 때 한 번만 훑는다.
  let baseIndexP = null;
  const baseBySha = (sha) => {
    if (!baseUploads) return null;
    baseIndexP ??= (async () => {
      const m = new Map();
      for (const f of readdirSync(baseUploads)) {
        const p = join(baseUploads, f);
        if (statSync(p).isFile()) m.set(await sha256File(p), p);
      }
      return m;
    })();
    return baseIndexP.then((m) => m.get(sha) ?? null);
  };
  const one = async (name) => {
    const dest = join(out, "uploads", name);
    const sha = SHA_NAME.exec(name)?.[1] ?? null;
    // 바탕 폴더에 있으면 복사 — 이름이 sha256이면 내용으로 찾는다(이름이 같아도 내용이 다르면 클라우드에서 받는다).
    const src = sha ? await baseBySha(sha) : (baseUploads && existsSync(join(baseUploads, name)) ? join(baseUploads, name) : null);
    if (src) { copyFileSync(src, dest); media.copied++; return; }
    const res = await fetchImpl(`${origin}/uploads/${name}`, { headers: mediaHeaders, redirect: "manual" });
    if (res.status === 404) { media.missing.push(name); return; }
    if (!res.ok) { media.bad.push({ name, from: "cloud", reason: `HTTP ${res.status}` }); return; }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (sha) {
      const got = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      if (got !== sha) { media.bad.push({ name, from: "cloud", reason: "sha256 다름" }); return; }
    }
    writeFileSync(dest, bytes);
    media.downloaded++; media.bytes += bytes.length;
  };
  await Promise.all(Array.from({ length: concurrency }, async () => { for (let x; (x = queue.shift());) await one(x); }));
  rep.media = media;

  // ③ 확인
  rep.checks.integrity = raw.query("PRAGMA integrity_check").get()?.integrity_check;
  rep.checks.foreign_keys = raw.query("PRAGMA foreign_key_check").all().length;
  for (const t of order) {
    if (t === "settings") continue;
    const local = raw.query(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
    const row = rep.tables.find((x) => x.table === t);
    row.local = local;
    row.ok = local === dumps[t].length;
    if (!row.ok) rep.ok = false;
  }
  const byService = new Map();
  for (const s of dumps.slides) byService.set(s.service_id, (byService.get(s.service_id) || 0) + 1);
  const localBy = new Map(raw.query("SELECT service_id, COUNT(*) AS c FROM slides GROUP BY service_id").all().map((r) => [r.service_id, r.c]));
  rep.services = { total: dumps.services.length, matched: [...byService].filter(([id, c]) => localBy.get(id) === c).length, with_slides: byService.size };
  if (rep.checks.integrity !== "ok" || rep.checks.foreign_keys || media.missing.length || media.bad.length || rep.services.matched !== rep.services.with_slides) rep.ok = false;
  raw.close();
  rep.finished_at = new Date().toISOString();
  return rep;
}

function mdReport(rep, out) {
  const L = ["# Lyra 되돌리기 보고서", "", `- 결과: **${rep.ok ? "완료 — 문제 없음" : "확인 필요"}**`,
    `- 데이터 폴더: \`${out}\` (worship.db + uploads/)`,
    `- 바탕 DB: ${rep.base_db ? "옮기기 전 설치판 DB" : "없음(빈 DB + 콘텐츠 표까지 클라우드에서)"}`,
    `- 예배 ${rep.services.total}개 · 장 수 일치 ${rep.services.matched}/${rep.services.with_slides}`,
    `- 첨부: 참조 ${rep.media.referenced}개 → 복사 ${rep.media.copied} · 내려받음 ${rep.media.downloaded}(${(rep.media.bytes / 1048576).toFixed(1)}MB) · 없음 ${rep.media.missing.length} · 이상 ${rep.media.bad.length}`,
    `- SQLite: integrity_check=${rep.checks.integrity} · foreign_key_check ${rep.checks.foreign_keys}건`, "",
    "| 표 | 클라우드 | 결과 DB | 결과 |", "|---|---:|---:|---|"];
  for (const t of rep.tables) L.push(`| ${t.table} | ${t.rows == null ? "-" : n(t.rows)} | ${t.local == null ? "(합침)" : n(t.local)} | ${t.table === "settings" ? "합침" : t.ok ? "✅" : "❌"} |`);
  if (rep.media.missing.length) L.push("", "## 클라우드에도 없는 첨부", ...rep.media.missing.map((x) => `- ${x}`));
  if (rep.media.bad.length) L.push("", "## 이상한 첨부", ...rep.media.bad.map((x) => `- ${x.name} (${x.from}: ${x.reason})`));
  L.push("", "다음: Lyra를 끄고 → 지금 데이터 폴더를 옆으로 옮겨 두고 → 이 폴더를 그 자리에 두거나 `LYRA_DATA=<이 폴더>`로 켠다.",
    "그 다음 `~/.config/lyra/target`을 local로, Claude 설정의 MCP를 설치판(stdio)으로 되돌린다(docs/cloud-cutover.md \"되돌리기\").");
  return L.join("\n") + "\n";
}

async function main(argv) {
  const o = parseArgs(["rollback", ...argv]);
  if (!o.url) throw new Error("--url <Lyra 주소>가 필요합니다");
  const out = checkOut(o.out);
  const baseDb = o["base-db"] || (o["base-data"] ? join(o["base-data"], "worship.db") : null);
  const baseUploads = o["base-uploads"] || (o["base-data"] ? join(o["base-data"], "uploads") : null);
  if (baseDb && !existsSync(baseDb)) throw new Error(`바탕 DB가 없습니다: ${baseDb}`);
  if (baseUploads && !statSync(baseUploads, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`바탕 uploads 폴더가 없습니다: ${baseUploads}`);
  const client = makeClient(o.url);
  const st = await client.status();
  log(`클라우드: ${o.url} (${st.readonly ? "읽기 전용" : "쓰기 가능 — 되돌리는 동안 바뀐 것은 빠질 수 있다"})`);
  const mediaHeaders = {};
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    mediaHeaders["CF-Access-Client-Id"] = process.env.CF_ACCESS_CLIENT_ID;
    mediaHeaders["CF-Access-Client-Secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
  }
  if (process.env.LYRA_DEV_USER) mediaHeaders["x-lyra-dev-user"] = process.env.LYRA_DEV_USER;
  const t0 = Date.now();
  let rep;
  try {
    rep = await rollback({ client, out, baseDb, baseUploads, content: o.content === true, mediaHeaders, origin: new URL(o.url).origin, concurrency: Number(o.concurrency ?? 4) });
  } catch (e) {
    rmSync(join(out, "worship.db"), { force: true });   // 반쯤 만든 DB를 남기지 않는다(uploads는 다시 실행하면 이어 쓴다 — 폴더를 비우고)
    throw e;
  }
  rep.seconds = +((Date.now() - t0) / 1000).toFixed(1);
  writeFileSync(join(out, "rollback-report.json"), JSON.stringify(rep, null, 1));
  const md = mdReport(rep, out);
  writeFileSync(join(out, "rollback-report.md"), md);
  log(md);
  log(`${rep.seconds}초 · 보고서: ${join(out, "rollback-report.md")}`);
  if (!rep.ok) process.exitCode = 1;
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e) => { console.error(`❌ ${e.message}`); process.exit(2); });
}
