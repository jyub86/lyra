// Font tools — self-hosted 무료 웹폰트 목록 (design §0 Tool-First).
// 폰트 파일·CSS·매니페스트는 `bun run scripts/build-fonts.js`가 data/fonts/에 생성.
// 요소(text/bible/hymn/reading)의 `font`=family 문자열, 서비스 기본은 theme_overrides.font.
import { register } from "./registry.js";
import { readFileSync } from "node:fs";
import { ASSETS } from "../assets.generated.js";

const MANIFEST = ASSETS.get("/fonts/fonts.json");

register({
  local: true,   // 설치판 전용 모듈(local-tools.js) — 클라우드는 cloud/src/cloud.tools.js의 같은 이름 도구
  name: "list_fonts",
  title: "글꼴 목록",
  access: "read",
  description: "사용 가능한 self-host 웹폰트 목록을 반환한다. 각 항목의 family를 요소 font 또는 서비스 기본 글꼴로 지정한다.",
  input_schema: { type: "object", properties: {} },
  handler: () => {
    try { return { fonts: JSON.parse(readFileSync(MANIFEST, "utf8")) }; }
    catch { return { fonts: [] }; }
  },
});
