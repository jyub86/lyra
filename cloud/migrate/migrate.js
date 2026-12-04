#!/usr/bin/env bun
// Lyra → 클라우드 이전 도구 (설계 7장 1단계 · 8.1). 오너의 맥에서 **worship.db 사본**을 읽어 교회 DO에 싣는다.
//
//   bun run cloud/migrate/migrate.js plan    --db <사본.db> --uploads <uploads 폴더>
//   bun run cloud/migrate/migrate.js run     --db … --uploads … --url <주소> --state <작업 폴더> [--budget 90000]
//   bun run cloud/migrate/migrate.js members --url … --state … --file <members.json>
//   bun run cloud/migrate/migrate.js verify  --db … --uploads … --url … --state …
//   bun run cloud/migrate/migrate.js sync    --db … --uploads … --url … --state … [--dry-run] [--force]
//        ↑ 옮기는 날: 1단계 이전 뒤 설치판에서 바뀐 앱 데이터(예배·장·템플릿·설정·스냅샷·찬양)와 새 미디어를 다시 맞춘다.
//          클라우드 행을 덤프해 **다른 행만** 보내고, 설치판에서 지운 행은 지운다(/_migrate/prune). 클라우드가 쓰기 가능이면
//          거절한다(--force로만) — 클라우드에서 고친 것을 덮어쓰거나 지우지 않게. 순서는 docs/cloud-cutover.md.
//
// 인증(환경변수 — 파일·명령줄에 적지 않는다):
//   LYRA_MIGRATE_TOKEN                          Worker의 이전 전용 토큰(`wrangler secret put LYRA_MIGRATE_TOKEN`)
//   CF_ACCESS_CLIENT_ID · CF_ACCESS_CLIENT_SECRET  배포판: Access 서비스 토큰(Access를 통과한다)
//   LYRA_DEV_USER                               로컬(wrangler dev): 개발용 우회 신원
//
// 하는 일
//   ① 미디어: 슬라이드·트랙·템플릿·배경 라이브러리·스냅샷이 **실제로 쓰는** /uploads 파일만 sha256을 구해
//      R2 media/<sha256>.<ext>로 올린다(같은 파일은 한 번만). 아무도 안 쓰는 파일(고아)은 올리지 않는다.
//   ② url 치환: 기존 remapAssets / remapTracks(core/lib/asset-refs.js)로 /uploads/<ULID>.<ext> → /uploads/<sha256>.<ext>.
//   ③ 표 적재: 묶음 3개(1일차 앱 데이터 + 찬송·찬양·교독문, 2일차 성경 본문, 3일차 성경 검색 FTS)를 순서대로.
//      무료 플랜 DO 행 쓰기 하루 10만(00:00 UTC = 09:00 KST에 초기화)을 넘지 않게 **실제 쓴 행 수**(DO가 돌려주는
//      rowsWritten, 인덱스·FTS 내부 표 포함)를 UTC 날짜별로 장부에 적고, 다음 묶음이 예산을 넘으면 멈춘다.
//      다시 실행하면 체크포인트(표마다 마지막 rowid)부터 이어 간다. 같은 묶음을 다시 보내도 덮어쓰기라 안전하다.
//   ④ 검증: 예배별 슬라이드 수, 표마다 행 내용, 미디어 개수·크기·sha256(R2가 받은 체크섬)을 대조해 보고서를 쓴다.
//
// 원본 DB는 읽기 전용으로 연다. 작업 폴더(--state)는 저장소 밖이어야 한다(실데이터 사본·url 표가 담긴다).
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assetKey } from "../../core/lib/uploads.js";
import { collectAssetUrls, remapAssets, remapTracks } from "../../core/lib/asset-refs.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── 묶음(설계 8.1의 3일 분할) ─────────────────────────────────────────────────────
// 순서가 곧 외래키 순서다(services → slides, hymns → hymn_verses …).
export const GROUPS = [
  { id: "day1", label: "1일차: 앱 데이터 + 찬송·찬양·교독문",
    tables: ["services", "slides", "templates", "custom_themes", "settings", "service_snapshots",
      "hymns", "hymn_verses", "hymns_fts", "songs", "song_pages", "songs_fts",
      "responsive_readings", "reading_segments", "readings_fts"] },
  { id: "day2", label: "2일차: 성경 본문", tables: ["bible_books", "bible_aliases", "bible_verses"] },
  { id: "day3", label: "3일차: 성경 검색(FTS)", tables: ["bible_fts"] },
];
const FTS = new Set(["hymns_fts", "songs_fts", "readings_fts", "bible_fts"]);
// 옮기지 않는 설정(이 맥의 폴더 경로 — 클라우드에는 폴더가 없다).
// cloud_mirrors = 설치판이 클라우드에서 받은 사본 목록(설치판 전용).
const SKIP_SETTINGS = new Set(["library_dir", "cloud_mirrors"]);
// 옮기는 날 다시 맞추는 앱 표(설치판에서 계속 바뀌던 것)와 기본 키. 성경·찬송·교독문은 설치판에서도 안 바뀐다.
export const APP_TABLES = ["services", "slides", "templates", "custom_themes", "settings", "service_snapshots", "songs", "song_pages", "songs_fts"];
const APP_PK = { services: "id", slides: "id", templates: "id", custom_themes: "id", settings: "key", service_snapshots: "id", songs: "id", song_pages: "id", songs_fts: "rowid" };
const DEFAULT_BUDGET = 90_000;
const PROBE_ROWS = 20;           // 표마다 첫 묶음(행당 행 쓰기를 재기 위한 탐색)   // 무료 10만에서 1만은 평소 사용·멤버 등록 몫으로 남긴다
const MEDIA_RE = /^\/uploads\/[0-9a-f]{64}\.[a-z0-9]{1,10}$/;

// ── 인자 ──────────────────────────────────────────────────────────────────────
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const o = { cmd };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const k = a.slice(2);
    const v = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
    o[k] = v;
  }
  return o;
}

const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);
const n = (x) => Number(x).toLocaleString("en-US");
const log = (...a) => console.log(...a);

// ── 원본 읽기 ───────────────────────────────────────────────────────────────────
export function openSource(path) {
  if (!existsSync(path)) throw new Error(`원본 DB가 없습니다: ${path}`);
  return new Database(path, { readonly: true });
}
const hasTable = (src, t) => !!src.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(t);
const sourceColumns = (src, t) => src.query(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const indexCount = (src, t) => src.query("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'index' AND tbl_name = ?").get(t).c;
const parse = (s, fallback) => { if (s == null || s === "") return fallback; try { return JSON.parse(s); } catch { return fallback; } };

// 원본이 참조하는 첨부 url 전부(어디서 쓰는지와 함께).
export function collectReferences(src) {
  const refs = new Map();   // url → Set(어디)
  const add = (urls, where) => { for (const u of urls) { if (!refs.has(u)) refs.set(u, new Set()); refs.get(u).add(where); } };
  for (const s of src.query("SELECT background, elements FROM slides").all()) {
    add(collectAssetUrls([{ background: parse(s.background, null), elements: parse(s.elements, []) }]), "slides");
  }
  for (const s of src.query("SELECT tracks FROM services").all()) add(collectAssetUrls([], parse(s.tracks, [])), "tracks");
  for (const t of src.query("SELECT spec FROM templates").all()) {
    const spec = parse(t.spec, {});
    add(collectAssetUrls([{ background: spec.background, elements: spec.elements || [] }]), "templates");
  }
  const bg = src.query("SELECT value FROM settings WHERE key = 'backgrounds'").get();
  for (const b of parse(bg?.value, [])) add(collectAssetUrls([{ background: b?.background, elements: [] }]), "backgrounds");
  if (hasTable(src, "service_snapshots")) {
    for (const r of src.query("SELECT payload FROM service_snapshots").all()) {
      const p = parse(r.payload, {});
      add(collectAssetUrls(p.slides || [], p.tracks || []), "snapshots");
    }
  }
  return refs;
}

async function sha256File(path) {
  const h = new Bun.CryptoHasher("sha256");
  const stream = Bun.file(path).stream();
  for await (const chunk of stream) h.update(chunk);
  return h.digest("hex");
}

// 참조된 /uploads 파일 → { map: old→new url, files: [{name, path, size, sha256, ext}], missing, skipped }
export async function scanMedia(src, uploadsDir, cached = {}) {
  const refs = collectReferences(src);
  const map = {}, byName = new Map(), missing = [], skipped = [];
  for (const [url, where] of refs) {
    const key = assetKey(url);
    if (!key?.startsWith("uploads/")) { skipped.push({ url, where: [...where] }); continue; }   // render-cache 등(파생물)
    const file = key.slice("uploads/".length);
    const path = join(uploadsDir, file);
    if (!existsSync(path)) { missing.push({ url, where: [...where] }); continue; }
    const st = statSync(path);
    const ext = (file.includes(".") ? file.split(".").pop() : "bin").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "bin";
    const c = cached[url];
    const sha = c && c.size === st.size && c.mtime === st.mtimeMs ? c.sha256 : await sha256File(path);
    cached[url] = { size: st.size, mtime: st.mtimeMs, sha256: sha };
    const name = `${sha}.${ext}`;
    map[url] = `/uploads/${name}`;
    if (!byName.has(name)) byName.set(name, { name, path, size: st.size, sha256: sha, ext, urls: [] });
    byName.get(name).urls.push(url);
  }
  return { map, files: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)), missing, skipped, refs: refs.size };
}

// ── 행 변환(url 치환) — 원본 글자를 되도록 그대로 둔다(바뀐 것만 다시 직렬화) ───────────────
function remapSlideRow(row, map) {
  const bg = parse(row.background, null), els = parse(row.elements, []);
  const before = collectAssetUrls([{ background: bg, elements: els }]);
  if (!before.some((u) => map[u])) return row;
  const s = remapAssets({ background: bg, elements: els }, map);
  return { ...row, background: row.background == null ? row.background : JSON.stringify(s.background), elements: JSON.stringify(s.elements) };
}

export function transformRow(table, row, map) {
  if (table === "slides") return remapSlideRow(row, map);
  if (table === "services" && row.tracks) {
    const tracks = parse(row.tracks, []);
    if (!collectAssetUrls([], tracks).some((u) => map[u])) return row;
    return { ...row, tracks: JSON.stringify(remapTracks(tracks, map)) };
  }
  if (table === "templates") {
    const spec = parse(row.spec, null);
    if (!spec || !collectAssetUrls([{ background: spec.background, elements: spec.elements || [] }]).some((u) => map[u])) return row;
    const r = remapAssets({ background: spec.background, elements: spec.elements || [] }, map);
    return { ...row, spec: JSON.stringify({ ...spec, background: r.background, ...(spec.elements ? { elements: r.elements } : {}) }) };
  }
  if (table === "settings" && row.key === "backgrounds") {
    const list = parse(row.value, []);
    const next = list.map((b) => (b?.background ? { ...b, background: remapAssets({ background: b.background, elements: [] }, map).background } : b));
    return JSON.stringify(next) === JSON.stringify(list) ? row : { ...row, value: JSON.stringify(next) };
  }
  if (table === "service_snapshots" && row.payload) {
    const p = parse(row.payload, null);
    if (!p || !collectAssetUrls(p.slides || [], p.tracks || []).some((u) => map[u])) return row;
    return { ...row, payload: JSON.stringify({ ...p, slides: (p.slides || []).map((s) => remapAssets(s, map)), tracks: remapTracks(p.tracks, map) }) };
  }
  return row;
}

// 옮길 행(rowid 순서). FTS는 rowid를 첫 열로.
export function* sourceRows(src, table, columns, after = 0, chunk = 1000) {
  const sel = FTS.has(table) ? ["rowid", ...columns] : columns;
  const q = src.query(`SELECT rowid AS __rowid, ${sel.map((c) => (c === "rowid" ? "rowid AS __r" : c)).join(", ")} FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`);
  let last = after;
  for (;;) {
    const rows = q.all(last, chunk);
    if (!rows.length) return;
    for (const r of rows) { last = r.__rowid; yield r; }
    if (rows.length < chunk) return;
  }
}

// ── 작업 상태(체크포인트) ─────────────────────────────────────────────────────────
function checkStateDir(dir) {
  if (!dir) throw new Error("--state <작업 폴더>가 필요합니다(저장소 밖)");
  const abs = resolve(dir);
  if (abs === REPO || abs.startsWith(REPO + sep)) throw new Error(`작업 폴더는 저장소 밖이어야 합니다(실데이터가 담긴다): ${abs}`);
  mkdirSync(abs, { recursive: true });
  return abs;
}
// 같은 작업 폴더에 두 번 동시에 돌리면 체크포인트가 엉킨다 → 잠금 파일(pid). 죽은 프로세스의 잠금은 넘겨받는다.
function lockState(dir) {
  const p = join(dir, "migrate.lock");
  if (existsSync(p)) {
    const pid = Number(readFileSync(p, "utf8"));
    let alive = false;
    try { process.kill(pid, 0); alive = true; } catch {}
    if (alive && pid !== process.pid) throw new Error(`이미 다른 이전 작업(pid ${pid})이 이 작업 폴더를 쓰고 있습니다`);
  }
  writeFileSync(p, String(process.pid));
  const release = () => { try { if (readFileSync(p, "utf8") === String(process.pid)) rmSync(p); } catch {} };
  process.on("exit", release);
  return release;
}

function loadState(dir) {
  const p = join(dir, "migrate-state.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8"))
    : { version: 1, media: {}, sha_cache: {}, tables: {}, ledger: {}, batches: [] };
}
function saveState(dir, state) {
  const p = join(dir, "migrate-state.json");
  writeFileSync(p + ".tmp", JSON.stringify(state, null, 1));
  renameSync(p + ".tmp", p);   // 쓰다 죽어도 이전 체크포인트가 남는다
}

// ── 클라우드 호출 ──────────────────────────────────────────────────────────────
export function makeClient(base, env = process.env) {
  if (!base) throw new Error("--url <Lyra 주소>가 필요합니다(예: http://127.0.0.1:8787)");
  const token = env.LYRA_MIGRATE_TOKEN;
  if (!token) throw new Error("LYRA_MIGRATE_TOKEN 환경변수가 필요합니다");
  const headers = { "x-lyra-migrate-token": token };
  if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
    headers["CF-Access-Client-Id"] = env.CF_ACCESS_CLIENT_ID;
    headers["CF-Access-Client-Secret"] = env.CF_ACCESS_CLIENT_SECRET;
  }
  if (env.LYRA_DEV_USER) headers["x-lyra-dev-user"] = env.LYRA_DEV_USER;
  const call = async (path, { method = "GET", body, headers: h = {}, raw = false } = {}) => {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(base.replace(/\/+$/, "") + path, {
          method, body, headers: { ...headers, ...(body && !raw ? { "content-type": "application/json" } : {}), ...h },
          redirect: "manual",
        });
        const text = await res.text();
        let data; try { data = JSON.parse(text); } catch { data = { error: text.slice(0, 300) }; }
        if (res.status >= 500 || res.status === 429) { lastErr = new Error(`${path} ${res.status}: ${data.error ?? ""}`); }
        else if (!res.ok) throw Object.assign(new Error(`${path} ${res.status}: ${data.error ?? text.slice(0, 200)}`), { fatal: true });
        else return data;
      } catch (e) {
        if (e.fatal) throw e;
        lastErr = e;
      }
      await Bun.sleep(500 * 2 ** attempt);
    }
    throw lastErr;
  };
  return {
    status: () => call("/_migrate/status"),
    rows: (table, columns, rows) => call("/_migrate/rows", { method: "POST", body: JSON.stringify({ table, columns, rows }) }),
    members: (payload) => call("/_migrate/members", { method: "POST", body: JSON.stringify(payload) }),
    dump: (table, after, limit = 1000) => call(`/_migrate/dump?table=${table}&after=${after}&limit=${limit}`),
    putMedia: (f) => call(`/_migrate/media/${f.name}`, {
      method: "PUT", raw: true, body: Bun.file(f.path),
      headers: { "content-type": Bun.file(f.path).type || "application/octet-stream", "content-length": String(f.size) },
    }),
    verifyMedia: (names) => call("/_migrate/media-verify", { method: "POST", body: JSON.stringify({ names }) }),
    prune: (table, keys) => call("/_migrate/prune", { method: "POST", body: JSON.stringify({ table, keys }) }),
  };
}

// ── 계획 ──────────────────────────────────────────────────────────────────────
// 행 쓰기 추정(실제는 DO가 돌려주는 rowsWritten으로 장부에 적는다): 표 1 + 인덱스마다 1(+AUTOINCREMENT 갱신 약 0.06).
// FTS 가상 표는 **행당 1**이다 — 내부 표(%_content·%_data) 쓰기는 rowsWritten에 따로 잡히지 않는다.
// workerd 실측(wrangler dev)에 이어 배포판 이전(2026-12-04)에서 Cloudflare 분석과 장부가 맞아 확정했다(cloud/README.md).
// run은 표마다 관측값으로 바로 갈아 끼운다.
export function estimatePerRow(src, table) {
  if (FTS.has(table)) return 1.1;
  return 1 + indexCount(src, table) + 0.1;
}

// 한 번에 보낼 행 수 — DO CPU(무료 플랜에서 요청당 10ms일 수 있다, 설계 8.1)에 맞춘 기본값.
// V8 측정(cloud/test/cpu-bench.mjs): slides 400행 ≈ 5ms · bible_verses 400행 ≈ 2.4ms · bible_fts 400행 ≈ 10.4ms.
// → FTS 150행(≈ 4ms), slides 200행(≈ 2.5ms), 나머지 400행. --batch로 한꺼번에 바꿀 수 있다.
export function batchRowsFor(table, override) {
  if (override) return override;
  if (FTS.has(table)) return 150;
  if (table === "slides" || table === "service_snapshots" || table === "templates") return 200;
  return 400;
}

export function makePlan(src) {
  const groups = GROUPS.map((g) => {
    const tables = g.tables.filter((t) => hasTable(src, t)).map((t) => {
      const rows = t === "settings"
        ? src.query(`SELECT COUNT(*) AS c FROM settings WHERE key NOT IN (${[...SKIP_SETTINGS].map(() => "?").join(",")})`).get(...SKIP_SETTINGS).c
        : src.query(`SELECT COUNT(*) AS c FROM ${t}`).get().c;
      const per = estimatePerRow(src, t);
      return { table: t, rows, per_row: +per.toFixed(1), est_writes: Math.ceil(rows * per) };
    });
    return { ...g, tables, rows: tables.reduce((a, t) => a + t.rows, 0), est_writes: tables.reduce((a, t) => a + t.est_writes, 0) };
  });
  return { groups, total_rows: groups.reduce((a, g) => a + g.rows, 0), total_est_writes: groups.reduce((a, g) => a + g.est_writes, 0) };
}

// ── 실행 ──────────────────────────────────────────────────────────────────────
async function uploadMedia(client, scan, state, stateDir, { concurrency = 4 } = {}) {
  const todo = scan.files.filter((f) => !state.media[f.name]?.uploaded);
  let done = 0, bytes = 0, already = 0;
  const queue = [...todo];
  const worker = async () => {
    for (let f; (f = queue.shift());) {
      const r = await client.putMedia(f);
      state.media[f.name] = { size: f.size, sha256: f.sha256, uploaded: true, already: !!r.already };
      done++; bytes += f.size; if (r.already) already++;
      if (done % 25 === 0 || done === todo.length) {
        saveState(stateDir, state);
        log(`  미디어 ${done}/${todo.length} (${(bytes / 1024 / 1024).toFixed(1)}MB)`);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  saveState(stateDir, state);
  return { uploaded: done, already, bytes, total: scan.files.length };
}

export async function runLoad({ src, client, scan, state, stateDir, budget, batchRows = null, maxBytes = 512 * 1024, today = utcDay(), only = null }) {
  const target = await client.status();
  state.ledger[today] ??= 0;
  const spent = () => state.ledger[today];
  const report = { stopped: null, tables: [] };
  const groups = GROUPS.filter((g) => !only || only === g.id);
  for (const g of groups) {
    for (const table of g.tables) {
      if (!hasTable(src, table)) continue;
      const st = (state.tables[table] ??= { after: 0, done: false, rows: 0, written: 0, per_row: null });
      if (st.done) continue;
      const tcols = target.tables[table]?.columns;
      if (!tcols) throw new Error(`클라우드에 ${table} 표가 없습니다`);
      const cols = sourceColumns(src, table).filter((c) => tcols.includes(c));
      const sendCols = FTS.has(table) ? ["rowid", ...cols] : cols;
      let per = st.per_row ?? estimatePerRow(src, table);
      let batch = [], bytes = 0, lastRowid = st.after;
      const flush = async () => {
        if (!batch.length) return true;
        const r = await client.rows(table, sendCols, batch.map((b) => b.vals));
        state.ledger[today] += r.rows_written;
        st.written += r.rows_written;
        st.rows += batch.length;
        st.after = batch[batch.length - 1].rowid;
        per = Math.max(per * 0.5, r.rows_written / batch.length);   // 관측값을 따라가되 급히 줄이지 않는다
        st.per_row = +(Math.max(st.per_row ?? 0, r.rows_written / batch.length)).toFixed(2);
        state.batches.push({ at: new Date().toISOString(), day: today, table, rows: batch.length, written: r.rows_written });
        saveState(stateDir, state);
        batch = []; bytes = 0;
        return true;
      };
      const settingsSkip = table === "settings";
      for (const row of sourceRows(src, table, cols, st.after)) {
        if (settingsSkip && SKIP_SETTINGS.has(row.key)) { lastRowid = row.__rowid; continue; }
        const t = transformRow(table, row, scan.map);
        const vals = sendCols.map((c) => (c === "rowid" ? t.__r : t[c]));
        const size = JSON.stringify(vals).length;
        // 예산: 지금 묶음을 더하면 넘는가 — 넘으면 보낼 수 있는 만큼만 보내고 멈춘다.
        if (spent() + (batch.length + 1) * per > budget) {
          await flush();
          report.stopped = { table, reason: "budget", day: today, spent: spent(), budget };
          report.tables.push({ table, ...st });
          return report;
        }
        batch.push({ rowid: row.__rowid, vals });
        bytes += size;
        lastRowid = row.__rowid;
        // 이 표의 행당 비용을 아직 모르면 첫 묶음은 작게(탐색) — 추정이 틀려도 예산을 크게 넘지 않게.
        const limit = st.per_row == null ? Math.min(PROBE_ROWS, batchRowsFor(table, batchRows)) : batchRowsFor(table, batchRows);
        if (batch.length >= limit || bytes >= maxBytes) await flush();
      }
      await flush();
      st.after = Math.max(st.after, lastRowid);
      st.done = true;
      saveState(stateDir, state);
      report.tables.push({ table, ...st });
      log(`  ✓ ${table}: ${n(st.rows)}행 · 행 쓰기 ${n(st.written)} (행당 ${st.per_row ?? "-"}) · 오늘 누계 ${n(spent())}/${n(budget)}`);
    }
  }
  return report;
}

// ── 옮기는 날 다시 맞추기(sync) ─────────────────────────────────────────────────────
// 1단계 이전(run) 뒤에도 설치판이 원본이었다 → 그동안 바뀐 앱 표를 클라우드에 다시 맞춘다.
// 전부 다시 보내지 않고 클라우드 행을 덤프해 비교한다(읽기는 싸고 쓰기는 하루 10만) — 다른 행만 보내고, 설치판에 없는 행은 지운다.
// settings는 지우지 않는다(클라우드에만 있는 mcp_max_role 등). templates는 custom만 지운다(DO가 한 번 더 막는다).
export async function syncApp({ src, client, scan, state, stateDir, budget = DEFAULT_BUDGET, today = utcDay(), dryRun = false, force = false }) {
  const target = await client.status();
  if (target.readonly === false && !force) {
    throw new Error("클라우드가 이미 쓰기 가능 상태입니다 — 다시 맞추면 클라우드에서 고친 것을 덮어쓰거나 지웁니다. " +
      "옮기는 날 순서(설치판 읽기 전용 → sync → verify → 클라우드 쓰기 열기)를 지키세요. 그래도 하려면 --force");
  }
  const plan = [];
  for (const table of APP_TABLES) {
    if (!hasTable(src, table)) continue;
    const tcols = target.tables[table]?.columns;
    if (!tcols) throw new Error(`클라우드에 ${table} 표가 없습니다`);
    const fts = FTS.has(table);
    const pk = APP_PK[table];
    const cols = sourceColumns(src, table).filter((c) => tcols.includes(c));
    const sendCols = fts ? ["rowid", ...cols] : cols;
    const keyOf = (r) => String(fts ? (r.__r ?? r.__rowid) : r[pk]);
    const cloud = new Map((await dumpAll(client, table)).map((r) => [String(fts ? r.__rowid : r[pk]), r]));
    const changed = [], seen = new Set();
    for (const row of sourceRows(src, table, cols, 0)) {
      if (table === "settings" && SKIP_SETTINGS.has(row.key)) continue;
      const t = transformRow(table, row, scan.map);
      const k = keyOf(t);
      seen.add(k);
      const c = cloud.get(k);
      if (!c || cols.some((col) => !same(t[col], c[col]))) changed.push(sendCols.map((col) => (col === "rowid" ? t.__r : t[col])));
    }
    const gone = table === "settings" ? []
      : [...cloud.entries()].filter(([k, r]) => !seen.has(k) && (table !== "templates" || r.kind === "custom")).map(([, r]) => (fts ? r.__rowid : r[pk]));   // 원래 값(정수 id는 정수로)
    plan.push({ table, sendCols, changed, gone, source: seen.size, cloud: cloud.size, per: st0(state, table) ?? estimatePerRow(src, table) });
  }
  const estimate = Math.ceil(plan.reduce((a, p) => a + p.changed.length * p.per + p.gone.length * 2, 0));
  state.ledger[today] ??= 0;
  const report = { dry_run: dryRun, readonly: target.readonly ?? null, estimate, budget, spent_before: state.ledger[today],
    tables: plan.map((p) => ({ table: p.table, source: p.source, cloud: p.cloud, changed: p.changed.length, pruned: p.gone.length, written: 0 })) };
  if (dryRun) return report;
  if (state.ledger[today] + estimate > budget) {
    throw new Error(`오늘 행 쓰기 예산을 넘습니다(이미 ${n(state.ledger[today])} + 추정 ${n(estimate)} > ${n(budget)}) — 00:00 UTC(09:00 KST) 뒤에 다시 하거나 --budget`);
  }
  // 넣기는 외래키 순서(services → slides), 지우기는 반대(slides → services).
  for (const p of plan) {
    const r = report.tables.find((t) => t.table === p.table);
    const per = batchRowsFor(p.table);
    for (let i = 0; i < p.changed.length; i += per) {
      const w = await client.rows(p.table, p.sendCols, p.changed.slice(i, i + per));
      state.ledger[today] += w.rows_written; r.written += w.rows_written;
      state.batches.push({ at: new Date().toISOString(), day: today, table: p.table, rows: Math.min(per, p.changed.length - i), written: w.rows_written, sync: true });
      saveState(stateDir, state);
    }
  }
  for (const p of [...plan].reverse()) {
    const r = report.tables.find((t) => t.table === p.table);
    for (let i = 0; i < p.gone.length; i += 500) {
      const w = await client.prune(p.table, p.gone.slice(i, i + 500));
      state.ledger[today] += w.rows_written; r.written += w.rows_written;
      state.batches.push({ at: new Date().toISOString(), day: today, table: p.table, pruned: w.deleted, written: w.rows_written, sync: true });
      saveState(stateDir, state);
    }
  }
  report.spent_after = state.ledger[today];
  return report;
}
const st0 = (state, table) => state.tables?.[table]?.per_row ?? null;

// 이미 R2에 있는(크기·sha256 같은) 파일은 다시 올리지 않게 표시해 둔다 — 새 작업 폴더로 sync해도 210MB를 다시 보내지 않는다.
async function markUploaded(client, scan, state) {
  const todo = scan.files.filter((f) => !state.media[f.name]?.uploaded);
  let known = 0;
  for (let i = 0; i < todo.length; i += 200) {
    const part = todo.slice(i, i + 200);
    const { items } = await client.verifyMedia(part.map((f) => f.name));
    for (const it of items) {
      const f = part.find((x) => x.name === it.name);
      if (it.exists && it.size === f.size && it.sha256 === f.sha256) { state.media[f.name] = { size: f.size, sha256: f.sha256, uploaded: true, already: true }; known++; }
    }
  }
  return { checked: todo.length, known };
}

// ── 검증 ──────────────────────────────────────────────────────────────────────
async function dumpAll(client, table) {
  const out = [];
  for (let after = 0; after != null;) {
    const r = await client.dump(table, after, 1000);
    out.push(...r.rows);
    after = r.next;
  }
  return out;
}

const same = (a, b) => (a == null && b == null) || a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-9);

export async function verify({ src, client, scan }) {
  const rep = { tables: {}, services: { total: 0, matched: 0, mismatched: [] }, media: {}, refs: {}, ok: true };
  // 표: 행 수 + (FTS 제외) 행 내용이 변환 결과와 같은가
  for (const g of GROUPS) {
    for (const table of g.tables) {
      if (!hasTable(src, table)) continue;
      const cols = sourceColumns(src, table);
      const expected = [];
      for (const row of sourceRows(src, table, cols, 0)) {
        if (table === "settings" && SKIP_SETTINGS.has(row.key)) continue;
        expected.push(transformRow(table, row, scan.map));
      }
      if (FTS.has(table)) {
        const st = await client.status();
        const got = st.tables[table]?.rows ?? null;
        rep.tables[table] = { source: expected.length, cloud: got, ok: got === expected.length };
      } else {
        const got = await dumpAll(client, table);
        const pkOf = (r) => cols.filter((c) => ["id", "key", "number", "alias", "book_order", "email"].includes(c)).map((c) => r[c]).join("|") || r.__rowid;
        const byPk = new Map(got.map((r) => [pkOf(r), r]));
        let diff = 0;
        const examples = [];
        for (const e of expected) {
          const r = byPk.get(pkOf(e));
          const bad = !r ? ["(없음)"] : cols.filter((c) => !same(e[c], r[c]));
          if (bad.length) { diff++; if (examples.length < 3) examples.push({ pk: String(pkOf(e)).slice(0, 40), columns: bad }); }
        }
        // 클라우드에만 있는 행(설치판에 없던 것 — 예: 클라우드가 시드한 기본 템플릿)은 따로 센다.
        const extra = got.length - expected.filter((e) => byPk.has(pkOf(e))).length;
        rep.tables[table] = { source: expected.length, cloud: got.length, differing: diff, cloud_only: extra, ok: diff === 0, examples };
        if (table === "slides") {
          const count = (rows) => rows.reduce((m, r) => m.set(r.service_id, (m.get(r.service_id) || 0) + 1), new Map());
          const a = count(expected), b = count(got);
          rep.services.total = a.size;
          for (const [sid, c] of a) {
            if (b.get(sid) === c) rep.services.matched++;
            else rep.services.mismatched.push({ service: sid, source: c, cloud: b.get(sid) ?? 0 });
          }
        }
        if (table === "slides" || table === "services" || table === "templates" || table === "settings" || table === "service_snapshots") {
          // 클라우드 데이터가 가리키는 /uploads 주소가 전부 새 형식(<sha256>)이고 올라간 파일인가
          for (const r of got) for (const v of Object.values(r)) {
            if (typeof v !== "string" || !v.includes("/uploads/")) continue;
            for (const m of v.matchAll(/\/uploads\/[^"'\s)\\]+/g)) {
              const u = m[0];
              rep.refs[u] = MEDIA_RE.test(u) ? "sha" : "old";
            }
          }
        }
      }
      if (!rep.tables[table].ok) rep.ok = false;
    }
  }
  const urls = Object.keys(rep.refs);
  const old = urls.filter((u) => rep.refs[u] === "old");
  const names = new Set(scan.files.map((f) => f.name));
  const dangling = urls.filter((u) => rep.refs[u] === "sha" && !names.has(u.slice("/uploads/".length)));
  // 미디어: R2에 있고 크기·sha256(R2가 받은 체크섬)이 같은가
  let okFiles = 0, bad = [];
  for (let i = 0; i < scan.files.length; i += 200) {
    const part = scan.files.slice(i, i + 200);
    const { items } = await client.verifyMedia(part.map((f) => f.name));
    for (const it of items) {
      const f = part.find((x) => x.name === it.name);
      if (it.exists && it.size === f.size && it.sha256 === f.sha256) okFiles++;
      else bad.push({ name: it.name.slice(0, 16) + "…", exists: it.exists, size_ok: it.size === f.size, sha_ok: it.sha256 === f.sha256 });
    }
  }
  rep.media = {
    expected: scan.files.length, ok: okFiles, bad, bytes: scan.files.reduce((a, f) => a + f.size, 0),
    missing_in_source: scan.missing.length, skipped_non_upload: scan.skipped.length,
    cloud_refs: urls.length, old_style_refs: old.length, dangling_refs: dangling.length,
  };
  rep.refs = undefined;
  if (okFiles !== scan.files.length || old.length || dangling.length || rep.services.mismatched.length) rep.ok = false;
  return rep;
}

function mdReport(rep, plan) {
  const L = ["# Lyra 클라우드 이전 검증 보고서", "", `- 결과: **${rep.ok ? "일치" : "불일치 있음"}**`,
    `- 예배: ${rep.services.matched}/${rep.services.total}개 슬라이드 수 일치`,
    `- 미디어: ${rep.media.ok}/${rep.media.expected}개 크기·sha256 일치 (${(rep.media.bytes / 1024 / 1024).toFixed(1)}MB)`,
    `- 클라우드 데이터의 /uploads 참조: ${rep.media.cloud_refs}개 (옛 형식 ${rep.media.old_style_refs} · 없는 파일 ${rep.media.dangling_refs})`,
    `- 원본에서 참조했지만 파일이 없던 것: ${rep.media.missing_in_source}개`, "", "| 표 | 원본 | 클라우드 | 다른 행 | 클라우드에만 | 결과 |", "|---|---:|---:|---:|---:|---|"];
  for (const [t, r] of Object.entries(rep.tables)) L.push(`| ${t} | ${n(r.source)} | ${r.cloud == null ? "-" : n(r.cloud)} | ${r.differing ?? "-"} | ${r.cloud_only ?? "-"} | ${r.ok ? "✅" : "❌"} |`);
  if (rep.services.mismatched.length) L.push("", "## 슬라이드 수가 다른 예배", ...rep.services.mismatched.map((m) => `- ${m.service}: 원본 ${m.source} · 클라우드 ${m.cloud}`));
  if (plan) L.push("", `계획(추정 행 쓰기): ${plan.groups.map((g) => `${g.id} ${n(g.est_writes)}`).join(" · ")}`);
  return L.join("\n") + "\n";
}

// ── 명령 ──────────────────────────────────────────────────────────────────────
async function main(argv) {
  const o = parseArgs(argv);
  const budget = o.budget != null ? Number(o.budget) : DEFAULT_BUDGET;
  const today = typeof o.today === "string" ? o.today : utcDay();
  if (o.cmd === "plan") {
    const src = openSource(o.db);
    const plan = makePlan(src);
    for (const g of plan.groups) {
      log(`${g.label} — ${n(g.rows)}행 · 추정 행 쓰기 ${n(g.est_writes)}`);
      for (const t of g.tables) log(`   ${t.table.padEnd(20)} ${n(t.rows).padStart(7)}행 × ${t.per_row} ≈ ${n(t.est_writes)}`);
    }
    log(`합계 ${n(plan.total_rows)}행 · 추정 행 쓰기 ${n(plan.total_est_writes)} → 하루 예산 ${n(budget)}이면 최소 ${Math.ceil(plan.total_est_writes / budget)}일`);
    if (o.uploads) {
      const scan = await scanMedia(src, o.uploads);
      log(`미디어: 참조 ${scan.refs}개 → 파일 ${scan.files.length}개 · ${(scan.files.reduce((a, f) => a + f.size, 0) / 1024 / 1024).toFixed(1)}MB (원본에 없음 ${scan.missing.length} · uploads 밖 ${scan.skipped.length})`);
    }
    return;
  }
  const stateDir = checkStateDir(o.state);
  lockState(stateDir);
  const state = loadState(stateDir);
  const client = makeClient(o.url);
  if (o.cmd === "members") {
    if (!o.file) throw new Error("--file <members.json>이 필요합니다");
    const r = await client.members(JSON.parse(readFileSync(o.file, "utf8")));
    state.ledger[today] = (state.ledger[today] ?? 0) + r.rows_written;
    saveState(stateDir, state);
    log(`멤버 ${r.members}명 · 서비스 주체 ${r.service_principals}개 등록 (행 쓰기 ${r.rows_written})`);
    return;
  }
  const src = openSource(o.db);
  if (!o.uploads) throw new Error("--uploads <uploads 폴더>가 필요합니다");
  log("미디어 훑는 중(참조된 파일만 sha256)…");
  const scan = await scanMedia(src, o.uploads, state.sha_cache);
  state.url_map = scan.map;
  saveState(stateDir, state);
  log(`  참조 ${scan.refs}개 → 파일 ${scan.files.length}개 · ${(scan.files.reduce((a, f) => a + f.size, 0) / 1024 / 1024).toFixed(1)}MB · 원본에 없음 ${scan.missing.length}`);
  if (o.cmd === "run") {
    if (o.only !== "tables") {
      const m = await uploadMedia(client, scan, state, stateDir, { concurrency: Number(o.concurrency ?? 4) });
      log(`미디어: 이번에 ${m.uploaded}개 올림(이미 있음 ${m.already}) · 전체 ${m.total}개`);
      if (o.only === "media") return;
    }
    const t0 = Date.now();
    const rep = await runLoad({ src, client, scan, state, stateDir, budget, today,
      batchRows: o.batch ? Number(o.batch) : null, only: typeof o.only === "string" && o.only.startsWith("day") ? o.only : null });
    const remaining = GROUPS.flatMap((g) => g.tables).filter((t) => hasTable(src, t) && !state.tables[t]?.done);
    log(`오늘(${today} UTC) 행 쓰기 ${n(state.ledger[today])} / 예산 ${n(budget)} · ${((Date.now() - t0) / 1000).toFixed(1)}초`);
    if (rep.stopped) {
      log(`⏸  예산에 닿아 멈춤: ${rep.stopped.table} (rowid ${state.tables[rep.stopped.table].after}까지). ` +
        "한도는 00:00 UTC(09:00 KST)에 초기화된다 — 그 뒤 같은 명령을 다시 실행하면 이어서 한다.");
    }
    log(remaining.length ? `남은 표: ${remaining.join(", ")}` : "✅ 모든 표 적재 완료 → verify를 실행하세요");
    return;
  }
  if (o.cmd === "sync") {
    const dryRun = o["dry-run"] === true;
    if (!dryRun) {
      const st = await client.status();
      if (st.readonly === false && o.force !== true) throw new Error("클라우드가 쓰기 가능 상태입니다 — sync는 클라우드를 열기 전에 합니다(--force로만)");
      const k = await markUploaded(client, scan, state);
      saveState(stateDir, state);
      log(`미디어: R2에 이미 있음 ${k.known}/${k.checked}개(크기·sha256 같음)`);
      const m = await uploadMedia(client, scan, state, stateDir, { concurrency: Number(o.concurrency ?? 4) });
      log(`미디어: 이번에 ${m.uploaded}개 올림 · 전체 ${m.total}개`);
    }
    const rep = await syncApp({ src, client, scan, state, stateDir, budget, today, dryRun, force: o.force === true });
    for (const t of rep.tables) log(`  ${t.table.padEnd(18)} 원본 ${n(t.source).padStart(6)} · 클라우드 ${n(t.cloud).padStart(6)} → 보낼 행 ${n(t.changed)} · 지울 행 ${n(t.pruned)}${dryRun ? "" : ` · 행 쓰기 ${n(t.written)}`}`);
    log(dryRun ? `(미리 보기) 추정 행 쓰기 ${n(rep.estimate)} · 클라우드 ${rep.readonly ? "읽기 전용" : "쓰기 가능"}`
      : `✅ 다시 맞춤 — 오늘(${today} UTC) 행 쓰기 ${n(rep.spent_after)} → verify를 실행하세요`);
    writeFileSync(join(stateDir, `sync-report${dryRun ? "-dry" : ""}.json`), JSON.stringify(rep, null, 1));
    return;
  }
  if (o.cmd === "verify") {
    const rep = await verify({ src, client, scan });
    const plan = makePlan(src);
    writeFileSync(join(stateDir, "verify-report.json"), JSON.stringify(rep, null, 1));
    writeFileSync(join(stateDir, "verify-report.md"), mdReport(rep, plan));
    log(mdReport(rep, plan));
    log(`보고서: ${join(stateDir, "verify-report.md")}`);
    if (!rep.ok) process.exitCode = 1;
    return;
  }
  throw new Error("명령: plan | run | members | verify | sync");
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e) => { console.error(`❌ ${e.message}`); process.exit(2); });
}
