// 설치판(Bun) 런타임 — bun:sqlite + data/ 폴더 + 프로세스 안 이벤트 버스.
// 진입점(server/index.js · adapters/cli.js · adapters/mcp.js)이 이 파일을 불러오면 런타임이 꽂힌다.
// 클라우드 런타임(Durable Object)은 이 파일을 쓰지 않고 자기 구현으로 setRuntime()을 부른다.
import { getRuntime, hasRuntime, setRuntime } from "./index.js";
import { createFsStorage } from "./storage-fs.js";
import { createEventBus } from "./events.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "../db/index.js";
import { DATA_DIR } from "../lib/paths.js";
import { loadLocalTools } from "../tools/local-tools.js";

// LYRA_READONLY=1 → 읽기 전용(설계 3.7.6·7장): 클라우드가 원본이 된 뒤 설치판이 옛 DB에 쓰지 않게 한다.
// execute()가 읽기 외 도구를 거절한다(발표 넘기기는 허용 — 비상 발표 노드). "0"·"false"·빈 값은 꺼짐.
export function readonlyFromEnv(v = process.env.LYRA_READONLY) {
  return !!v && !/^(0|false|no|off)$/i.test(String(v).trim());
}

// 전환일 이후의 설치판(설계 7장): 더블클릭으로 켜는 배포판에는 환경변수를 줄 수 없다 → data 폴더의 **표시 파일**로도 켠다.
//   data/READONLY = {"cloud_url": "https://…", "since": "YYYY-MM-DD", "note": "…"} (JSON이 아니어도 있기만 하면 켜짐)
//   scripts/lyra-readonly.js on|off|status 가 만들고 지운다. 되돌리기(클라우드 → 설치판)에서는 이 파일을 지운다.
// LYRA_READONLY를 **명시하면** 그 값이 이긴다("0"이면 파일이 있어도 쓰기 허용 — 되돌리기 시험용).
export const READONLY_FILE = "READONLY";
export function readonlyState({ env = process.env.LYRA_READONLY, dir = DATA_DIR } = {}) {
  if (env != null && String(env).trim() !== "") return { on: readonlyFromEnv(env), source: "env" };
  const f = join(dir, READONLY_FILE);
  if (!existsSync(f)) return { on: false, source: null };
  let info = {};
  try { info = JSON.parse(readFileSync(f, "utf8")) || {}; } catch {}
  return { on: true, source: "file", cloud_url: info.cloud_url ?? null, since: info.since ?? null, note: info.note ?? null };
}

export function initLocalRuntime() {
  if (hasRuntime()) return getRuntime();
  const ro = readonlyState();
  return setRuntime({
    name: "bun-local",
    local: true,                    // 네이티브 도우미·로컬 경로를 쓰는 도구까지 싣는다
    readonly: ro.on,                // 읽기 전용 모드(registry.execute가 쓰기 도구를 거절한다)
    readonly_info: ro.on ? { source: ro.source, cloud_url: ro.cloud_url ?? null, since: ro.since ?? null, note: ro.note ?? null } : null,
    get db() { return getDb(); },   // 처음 쓸 때 연다(가져오기만 해서는 DB 파일을 만들지 않는다)
    storage: createFsStorage(DATA_DIR),
    events: createEventBus(),
    // 설치판 전용 도구 모듈(폴더 경로·네이티브 도우미·OS) — Registry가 직접 모르게 런타임이 싣는다.
    loadRuntimeTools: loadLocalTools,
  });
}

initLocalRuntime();
