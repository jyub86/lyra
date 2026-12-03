// 테스트 공용 — 임시 폴더에 빈 DB·저장소를 만들고 런타임을 꽂은 뒤 도구를 싣는다.
// (실데이터는 절대 건드리지 않는다. LYRA_DATA를 임시 폴더로 돌린 다음에 모듈을 불러온다)
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

let ready = null;

export function setup() {
  ready ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "lyra-test-"));
    process.env.LYRA_DATA = dir;
    delete process.env.WORSHIP_DB;
    const { openBunDb } = await import("../core/db/index.js");
    const { setRuntime } = await import("../core/runtime/index.js");
    const { createFsStorage } = await import("../core/runtime/storage-fs.js");
    const { createEventBus } = await import("../core/runtime/events.js");
    const db = openBunDb(join(dir, "test.db"));
    const { loadLocalTools } = await import("../core/tools/local-tools.js");
    const rt = setRuntime({ name: "test", local: true, db, storage: createFsStorage(dir), events: createEventBus(), loadRuntimeTools: loadLocalTools });
    const reg = await import("../core/tools/registry.js");
    await reg.loadTools();
    // ctx(actor) 별로 도구를 부르는 짧은 함수 — 두 편집기(탭)를 흉내 낸다.
    const as = (actor) => (name, args = {}) => reg.execute(name, args, reg.makeCtx({ actor, origin: actor }));
    return { dir, db, rt, reg, as };
  })();
  return ready;
}

// 실패해야 하는 호출 → 오류 객체를 돌려준다(성공하면 테스트 실패).
export async function rejects(p) {
  try { await p; } catch (e) { return e; }
  throw new Error("expected rejection");
}
