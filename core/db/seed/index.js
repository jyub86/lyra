// Seed orchestrator — imports 성경/찬송가/교독문/찬양가사 into the DB.
// Reads from WORSHIP_DATA_DIR (default: data/source), expecting
// bible.json / hymns.json / readings.json (+ songs.json, 있으면).
// Idempotent (clears then inserts).
//
//   bun run core/db/seed/index.js
//   WORSHIP_DATA_DIR=/path/to/data bun run core/db/seed/index.js
//   bun run core/db/seed/index.js --songs   # 찬양 가사만 다시 적재(가사 수정 반영)
import { join } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dataPath } from "../../lib/paths.js";
import { getDb } from "../index.js";
import { importBible } from "./import-bible.js";
import { importHymns } from "./import-hymns.js";
import { importReadings } from "./import-readings.js";
import { importSongs } from "./import-songs.js";

const DATA_DIR = process.env.WORSHIP_DATA_DIR || dataPath("source");

// 원본 JSON 읽기. **인코딩을 보고 읽는다** — 윈도우에서 받은 파일은 UTF-8 BOM이나
// UTF-16으로 저장돼 오는 일이 흔하다(메모장 "ANSI/유니코드", PowerShell `>` 리디렉션의
// 기본값). 그냥 utf8로 읽어 JSON.parse하면 "Unrecognized token"으로 죽고, 사용자에겐
// "성경은 되는데 찬송가만 안 나온다"로만 보인다 — 파일을 쳐다봐도 멀쩡해 보인다.
function readJson(path) {
  const buf = readFileSync(path);
  const decode = (enc, skip) => new TextDecoder(enc).decode(buf.subarray(skip));
  let text;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = decode("utf-16le", 2);        // UTF-16 LE BOM
  else if (buf[0] === 0xfe && buf[1] === 0xff) text = decode("utf-16be", 2);   // UTF-16 BE BOM
  else if (buf[0] !== 0 && buf[1] === 0) text = decode("utf-16le", 0);         // BOM 없는 UTF-16 LE
  else text = buf.toString("utf8").replace(/^\uFEFF/, "");                     // UTF-8 (+ BOM 제거)
  return JSON.parse(text);
}

function load(name) {
  const p = join(DATA_DIR, name);
  if (!existsSync(p)) {
    throw new Error(`원본 파일 없음: ${p}\n  WORSHIP_DATA_DIR 환경변수로 경로를 지정하거나 data/source/에 두세요.`);
  }
  return readJson(p);
}

// songs.json은 선택 — 찬양 PPT 모음에서 추출했을 때만 있다(없으면 조용히 건너뛴다).
function seedSongs(db) {
  const p = join(DATA_DIR, "songs.json");
  if (!existsSync(p)) return null;
  return importSongs(db, readJson(p));
}

export function seed(db = getDb()) {
  console.log("데이터 경로:", DATA_DIR);
  const bible = importBible(db, load("bible.json"));
  const hymns = importHymns(db, load("hymns.json"));
  const readings = importReadings(db, load("readings.json"));
  const songs = seedSongs(db);
  return { bible, hymns, readings, songs };
}

// 첫 실행 자동 등록 — data/source 에 넣어둔 파일 중 **아직 DB에 없는 것만** 채운다.
// 배포판(단일 실행파일)에는 저작권 자료가 들어 있지 않아서, 사용자가 파일을 넣고
// 다시 켜면 알아서 등록되어야 한다. 이미 들어 있으면 건너뛰므로 매번 켜도 느려지지 않는다.
const CONTENT = [
  { file: "bible.json", table: "bible_verses", label: "성경", fn: importBible },
  { file: "hymns.json", table: "hymns", label: "찬송가", fn: importHymns },
  { file: "readings.json", table: "responsive_readings", label: "교독문", fn: importReadings },
  { file: "songs.json", table: "songs", label: "찬양 가사", fn: importSongs, optional: true },
];

// 표가 없는 것(null)과 비어 있는 것(0)을 구분한다 — "스키마가 덜 적용됐다"와
// "원본을 아직 안 넣었다"는 전혀 다른 문제인데 사용자에겐 둘 다 "안 나온다"로 보인다.
function countRows(db, table) {
  try { return db.query(`SELECT COUNT(*) AS c FROM ${table}`).get().c; }
  catch { return null; }
}

// 마지막 등록 시도 결과. 실패를 콘솔에만 찍으면 아무도 못 본다 — 검은 창은 스크롤돼
// 사라지고 배포판 사용자는 거기를 읽지 않는다. 여기 남겨 content_status가 보여준다.
let lastRun = null;

function registerOne(db, item, force) {
  const path = join(DATA_DIR, item.file);
  const base = { file: item.file, label: item.label, table: item.table, optional: !!item.optional, path };
  const before = countRows(db, item.table);
  if (before === null) return { ...base, rows: 0, state: "no-table", error: `${item.table} 표가 없습니다 (DB 스키마가 덜 적용됨)` };
  if (!existsSync(path)) return { ...base, rows: before, state: before > 0 ? "ok" : "no-file" };
  if (before > 0 && !force) return { ...base, rows: before, state: "ok", skipped: true };
  try {
    const imported = item.fn(db, readJson(path));
    return { ...base, rows: countRows(db, item.table) ?? 0, state: "ok", imported };
  } catch (e) {
    return { ...base, rows: countRows(db, item.table) ?? 0, state: "failed", error: e.message };
  }
}

// files=null이면 전부. force면 이미 등록된 것도 다시 읽는다(원본을 고쳤을 때).
export function registerContent(db = getDb(), { files = null, force = false } = {}) {
  const items = CONTENT.filter((c) => !files?.length || files.includes(c.file)).map((c) => registerOne(db, c, force));
  lastRun = { at: new Date().toISOString(), items };
  return items;
}

export function autoSeed(db = getDb()) {
  return registerContent(db, { force: false });
}

// 지금 상태 — 등록된 양 + 원본 파일 유무 + (실패했다면) 그 이유.
// "성경은 되는데 찬송가만 안 된다" 같은 제보에서 원인을 한 번에 가른다.
export function contentStatus(db = getDb()) {
  const items = CONTENT.map((c) => {
    const path = join(DATA_DIR, c.file);
    const exists = existsSync(path);
    const rows = countRows(db, c.table);
    const last = lastRun?.items.find((r) => r.file === c.file);
    let state;
    if (rows === null) state = "no-table";
    else if (rows > 0) state = "ok";
    else if (!exists) state = "no-file";
    else state = last?.state === "failed" ? "failed" : "pending";  // 파일은 있는데 아직 안 읽혔다
    const error = state === "no-table" ? `${c.table} 표가 없습니다 (DB 스키마가 덜 적용됨)`
      : state === "failed" ? last?.error : null;
    return {
      file: c.file, label: c.label, table: c.table, optional: !!c.optional,
      rows: rows ?? 0,
      file_exists: exists,
      file_bytes: exists ? statSync(path).size : 0,
      state,
      ...(error ? { error } : {}),
    };
  });
  return { source_dir: DATA_DIR, items };
}

if (import.meta.main) {
  // --songs = 찬양 가사만 다시 적재. 가사 오탈자를 songs.json에서 고친 뒤 쓰면
  // 성경/찬송가를 다시 넣는 시간(수십 초)을 아낀다.
  const result = process.argv.includes("--songs") ? { songs: seedSongs(getDb()) } : seed();
  console.log("시드 완료:", JSON.stringify(result));
}
