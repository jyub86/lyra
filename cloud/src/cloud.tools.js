// 클라우드판 런타임 전용 도구 — 설치판에도 같은 이름이 있지만 하는 일이 런타임마다 다른 것.
// 교회 DO가 runtime.loadRuntimeTools()로 싣는다(설치판은 core/tools/local-tools.js).
import { register } from "../../core/tools/registry.js";
// 글꼴 목록 — 설치판은 실행파일에 심은 자산을 읽는다(core/tools/font.tools.js). 클라우드는 같은 매니페스트를
// 번들에 JSON으로 담는다(글꼴 파일은 /fonts/ 정적 자산).
import FONTS from "../../data/fonts/fonts.json" with { type: "json" };

// 설치판 content_status는 원본 폴더(data/source/*.json)까지 본다. 클라우드는 **DB가 원본**이라
// 표의 행 수만 본다(원본 파일 칸은 비운다). 0행이면 아직 이전 도구로 옮기지 않은 것.
const CONTENT = [
  { file: "bible.json", table: "bible_verses", label: "성경" },
  { file: "hymns.json", table: "hymns", label: "찬송가" },
  { file: "readings.json", table: "responsive_readings", label: "교독문" },
  { file: "songs.json", table: "songs", label: "찬양 가사", optional: true },
];

function countRows(db, table) {
  try { return db.get(`SELECT COUNT(*) AS c FROM ${table}`).c; } catch { return null; }
}

register({
  name: "content_status",
  title: "콘텐츠 등록 상태 보기",
  access: "read",
  description: "성경·찬송가·교독문·찬양 가사가 DB에 몇 개 등록돼 있는지 반환한다. 클라우드는 DB가 원본이라 원본 파일(data/source) 항목은 비어 있다. " +
    "state: ok(등록됨) · empty(아직 옮기지 않음) · no-table(표 없음).",
  input_schema: { type: "object", properties: {} },
  handler: (_args, { db }) => ({
    source_dir: null,
    cloud: true,
    items: CONTENT.map((c) => {
      const rows = countRows(db, c.table);
      return {
        file: c.file, label: c.label, table: c.table, optional: !!c.optional,
        rows: rows ?? 0, file_exists: false, file_bytes: 0,
        state: rows === null ? "no-table" : rows > 0 ? "ok" : "empty",
      };
    }),
  }),
});

register({
  name: "list_fonts",
  title: "글꼴 목록",
  access: "read",
  description: "사용 가능한 self-host 웹폰트 목록을 반환한다. 각 항목의 family를 요소 font 또는 서비스 기본 글꼴로 지정한다.",
  input_schema: { type: "object", properties: {} },
  handler: () => ({ fonts: Array.isArray(FONTS) ? FONTS : [] }),
});
