// 설치판 전용 — 서버 경로의 .lyra/.json 파일을 읽어 가져온다(브라우저는 POST /api/import-service로 바이트를 보낸다).
// 설치판 런타임(core/tools/local-tools.js)만 싣는다.
import { register } from "./registry.js";
import { importPackageBytes } from "./package.tools.js";

register({
  name: "import_service_package",
  title: "예배 패키지(.lyra) 파일 가져오기",
  access: "local",
  description: "예배 패키지(.lyra) 또는 예배 JSON 파일을 읽어 새 예배로 가져온다. " +
    "첨부는 uploads에 같은 이름이 이미 있으면 재사용하고(디스크 절약), 패키지에 없으면 " +
    "무엇이 빠졌는지 알려주되 나머지는 정상 가져온다.",
  local: true,   // 서버의 임의 파일 경로를 읽는다(브라우저는 POST /api/import-service로 바이트를 보낸다)
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "서버의 .lyra 또는 .json 파일 경로" },
      title: { type: "string", description: "가져올 제목(생략 시 패키지 제목)" },
    },
    required: ["path"],
  },
  handler: async ({ path, title }, ctx) => {
    const { existsSync, readFileSync } = await import("node:fs");
    if (!existsSync(path)) throw new Error(`파일이 없습니다: ${path}`);
    return importPackageBytes(new Uint8Array(readFileSync(path)), title, ctx);
  },
});
