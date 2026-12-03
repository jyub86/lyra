#!/usr/bin/env bun
// CLI 회귀 시나리오 — 실제 CLI(`adapters/cli.js call …`)를 하위 프로세스로 돌려 도구 70여 개를
// 한 바퀴 돌리고, 결과를 정규화(ULID·시각·경로·rev 류 제거)해 한 파일로 남긴다.
// 코드 변경 전후로 돌려 diff가 비어 있으면 "기존 CLI 동작 그대로"다.
//
//   bun run tests/cli-regression.js <데이터폴더(사본)> <결과.json>
//
// ⚠️ 데이터 폴더는 반드시 **사본**을 준다 — 이 스크립트는 예배를 만들고 지운다.
// 실행 전에 그 폴더를 임시 폴더로 한 번 더 복사해서 쓰므로 원본 사본도 바뀌지 않는다.
import { cpSync, mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const [srcData, outFile] = process.argv.slice(2);
if (!srcData || !outFile) {
  console.error("usage: bun run tests/cli-regression.js <data-copy-dir> <out.json>");
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), "lyra-cli-"));
cpSync(srcData, work, { recursive: true });
const env = { ...process.env, LYRA_DATA: work, LYRA_OPEN: "0" };
delete env.WORSHIP_DB;

function cli(name, args = {}) {
  // 큰 인자(예: 첨부 base64가 든 예배 JSON)는 명령줄 한도를 넘으므로 --file로 넘긴다.
  const json = JSON.stringify(args);
  let argv = ["--json", json];
  if (json.length > 100_000) { const f = join(work, ".args.json"); writeFileSync(f, json); argv = ["--file", f]; }
  const r = Bun.spawnSync(["bun", "run", join(ROOT, "adapters/cli.js"), "call", name, ...argv], { env, cwd: ROOT });
  const out = r.stdout.toString();
  if (r.exitCode !== 0) return { __error: r.stderr.toString().trim().split("\n").pop() };
  try { return JSON.parse(out); } catch { return { __raw: out }; }
}

// 비교에 방해되는 값 정규화: ULID·ISO 시각·임시경로·rev/updated_by(새 필드는 비교에서 뺀다).
const DROP = new Set(["rev", "updated_by", "revs", "updated_at", "created_at", "epoch", "seq", "origin", "nonce", "indexed_at"]);
function norm(v, ids) {
  if (typeof v === "string") {
    let s = v.split(work).join("<DATA>");
    s = s.replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, (m) => { if (!ids.has(m)) ids.set(m, `<ID${ids.size}>`); return ids.get(m); });
    s = s.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "<TS>");
    return s;
  }
  if (Array.isArray(v)) return v.map((x) => norm(x, ids));
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) if (!DROP.has(k)) o[k] = norm(v[k], ids);
    return o;
  }
  return v;
}

const log = [];
const ids = new Map();
const rec = (label, value) => { log.push({ label, value: norm(value, ids) }); return value; };
const short = (svc) => svc && !svc.__error ? { title: svc.title, n: svc.slides?.length, slides: svc.slides?.map((s) => ({ p: s.position, h: s.hidden, t: s.transition, bg: s.background, e: s.elements })) } : svc;

const TEST = "01M8FR9ZB5P5MS8W00KDFJ7CW9";
try {
  const tools = Bun.spawnSync(["bun", "run", join(ROOT, "adapters/cli.js"), "tools"], { env, cwd: ROOT });
  const names = JSON.parse(tools.stdout.toString()).map((t) => t.name).sort();
  rec("tools", names);
  rec("list_services", cli("list_services").map((s) => s.title));
  rec("get_service(test)", short(cli("get_service", { service_id: TEST })));

  const { service_id: S } = rec("create_service", cli("create_service", { title: "zz 회귀", date: "2030-01-05", worship_part: "1부" }));
  rec("apply_template title", cli("apply_template", { template_id: "builtin-title", service_id: S, params: { title: "회귀 예배", subtitle: "부제" } }));
  rec("add_bible_slides", cli("add_bible_slides", { service_id: S, book: "요한복음", chapter: 3, verse_start: 16, verse_end: 18 }));
  rec("add_hymn_slides", cli("add_hymn_slides", { service_id: S, number: 1 }));
  rec("add_reading_slides", cli("add_reading_slides", { service_id: S, number: 1 }));
  rec("add_praise_slides", cli("add_praise_slides", { service_id: S, title: "찬양", sections: [{ label: "1절", lines: ["가", "나", "다", "라"] }], lines_per_slide: 2 }));
  rec("add_announcement_slide", cli("add_announcement_slide", { service_id: S, items: ["광고 하나", "광고 둘"] }));
  const { slide_id: A } = rec("add_slide", cli("add_slide", { service_id: S, elements: [{ type: "text", text: "추가", x: 0.1, y: 0.1, w: 0.3, h: 0.1 }], position: 0 }));
  let svc = cli("get_service", { service_id: S });
  const ids0 = svc.slides.map((s) => s.id);
  rec("set_slide_elements", cli("set_slide_elements", { slide_id: A, elements: [{ type: "text", text: "바뀜", x: 0.2, y: 0.2, w: 0.3, h: 0.1 }, { type: "shape", shape: "rect", x: 0, y: 0, w: 1, h: 0.1, fill: "#123456" }] }));
  rec("update_slide", cli("update_slide", { slide_id: A, fields: { transition: "none" } }));
  rec("set_slide_hidden", cli("set_slide_hidden", { slide_id: ids0[1], hidden: true }));
  rec("set_slide_background multi", cli("set_slide_background", { slide_ids: [ids0[1], ids0[2]], background: { type: "color", value: "#202020" } }));
  rec("set_video_background", cli("set_video_background", { slide_id: ids0[3], url: "/uploads/x.mp4" }));
  rec("list_element_keys", cli("list_element_keys", { service_id: S }));
  rec("update_elements", cli("update_elements", { service_id: S, key: "type:shape:1", patch: { fill: "#654321" } }));
  rec("add_element_to_slides", cli("add_element_to_slides", { service_id: S, element: { type: "image", url: "/uploads/logo.png", x: 0.9, y: 0, w: 0.1, h: 0.1 } }));
  rec("add_element_to_slides again", cli("add_element_to_slides", { service_id: S, element: { type: "image", url: "/uploads/logo.png", x: 0.9, y: 0, w: 0.1, h: 0.1 } }));
  rec("remove_elements", cli("remove_elements", { service_id: S, key: "type:image:1" }));
  rec("copy_slide_style", cli("copy_slide_style", { source_slide_id: A, target_slide_ids: [ids0[4]] }));
  rec("reorder_slides", cli("reorder_slides", { service_id: S, ordered_slide_ids: [...ids0].reverse() }));
  rec("remove_slide", cli("remove_slide", { slide_id: ids0[5] }));
  rec("update_service", cli("update_service", { service_id: S, fields: { title: "zz 회귀 2" } }));
  rec("set_service_theme", cli("set_service_theme", { service_id: S, theme_id: "black", overrides: { accent: "#ff0000" } }));
  rec("set_service_transition", cli("set_service_transition", { service_id: S, transition: "fade" }));
  svc = cli("get_service", { service_id: S });
  const t = rec("add_track", cli("add_track", { service_id: S, url: "/uploads/a.mp3", start_slide_id: svc.slides[0].id, end_slide_id: svc.slides[2].id }));
  rec("list_tracks", cli("list_tracks", { service_id: S }));
  rec("update_track", cli("update_track", { service_id: S, track_id: t.track_id ?? t.track?.id, fields: { volume: 0.5 } }));
  rec("get_service(S)", short(cli("get_service", { service_id: S })));

  const dup = rec("duplicate_service", cli("duplicate_service", { service_id: S }));
  rec("get_service(dup)", short(cli("get_service", { service_id: dup.service_id })));
  const exp = cli("export_service", { service_id: TEST });
  rec("export_service(test) meta", { n: exp.slides?.length, assets: exp.assets?.length, refs: exp.asset_refs });
  const imp = rec("import_service", cli("import_service", { payload: exp, title: "zz 가져옴" }));
  const impSvc = cli("get_service", { service_id: imp.service_id });
  rec("imported slide count", impSvc.slides.length);
  const pkg = rec("export_service_package", cli("export_service_package", { service_id: TEST, include_assets: true }));
  rec("import_service_package", cli("import_service_package", { path: pkg.path, title: "zz 패키지" }));
  const pkg2 = rec("export_service_package refs-only", cli("export_service_package", { service_id: S, include_assets: false }));
  rec("pkg2 exists", existsSync(pkg2.path));

  const tpl = rec("save_template", cli("save_template", { name: "zz 디자인", slide: { background: { type: "color", value: "#111111" }, elements: [{ type: "text", bind: "lyrics", text: "가사", x: 0.1, y: 0.3, w: 0.8, h: 0.4 }] } }));
  rec("apply custom template", cli("apply_template", { template_id: tpl.template_id, service_id: S, params: { lyrics: "하나\n둘\n\n셋\n넷" } }));
  rec("list_templates count", cli("list_templates").length);
  rec("delete_template", cli("delete_template", { template_id: tpl.template_id }));

  rec("search_bible", cli("search_bible", { query: "사랑", limit: 3 }));
  rec("get_bible_passage", cli("get_bible_passage", { book: "요", chapter: 3, verse_start: 16, verse_end: 16 }));
  rec("search_hymn", cli("search_hymn", { query: "만복", limit: 3 }));
  rec("get_hymn", cli("get_hymn", { number: 1 }));
  rec("get_reading", cli("get_reading", { number: 1 }));
  rec("search_song", cli("search_song", { query: "주님", limit: 3 }));
  rec("list_songs", cli("list_songs", { limit: 3 }));
  rec("parse_bible_refs", cli("parse_bible_refs", { text: "요 3:16-18, 롬 8:28" }));

  const bg = rec("save_background", cli("save_background", { name: "zz 배경", background: { type: "color", value: "#000000" } }));
  const zz = (bg.backgrounds || []).find((b) => b.name === "zz 배경");
  rec("remove_background", cli("remove_background", { background_id: zz?.id }));

  const up = rec("upload_media", cli("upload_media", { filename: "zz.txt", data_base64: Buffer.from("hello").toString("base64") }));
  rec("uploaded exists", existsSync(join(work, up.url)));

  rec("present_goto", cli("present_goto", { page_index: 2, service_id: S }));
  rec("present_blackout", cli("present_blackout", { on: true }));
  rec("get_presentation_state", cli("get_presentation_state"));
  rec("list_fonts count", (cli("list_fonts").fonts || []).length);
  rec("get_version", typeof cli("get_version").version);
  rec("unknown slide error", cli("set_slide_background", { slide_ids: ["01ZZZZZZZZZZZZZZZZZZZZZZZZ"], background: null }));
  rec("invalid input error", cli("add_slide", {}));

  for (const id of [S, dup.service_id, imp.service_id]) rec("delete_service", cli("delete_service", { service_id: id }));
  rec("list_services after", cli("list_services").map((s) => s.title));
} finally {
  writeFileSync(outFile, JSON.stringify(log, null, 1));
  rmSync(work, { recursive: true, force: true });
}
console.log(`${log.length} steps → ${outFile}`);
