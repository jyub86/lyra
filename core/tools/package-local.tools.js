// 설치판 전용 — 예배 공유 패키지(.lyra) 만들기·가져오기. 설치판 런타임(core/tools/local-tools.js)만 싣는다.
// 클라우드에는 내보내기가 없다(오너 결정 2026-12-04 — PDF·이미지·.lyra는 설치판에서만). 클라우드 편집기는 .lyra를 브라우저가 풀어
// 첨부를 올리고 import_service(payload, url_map)를 부른다(client/editor) — 이 모듈은 클라우드 번들에 들어가지 않는다.
//
// 왜 JSON 대신 패키지인가: export_service는 첨부(배경 영상·이미지·음악)를 base64로 JSON 안에
// 넣는다. base64는 1.33배로 부풀고(실측 398MB 영상 → 531MB JSON), 브라우저가 그 문자열과
// Blob을 통째로 메모리에 들고 있어야 해서 큰 예배는 내보내다 죽는다.
// → zip 컨테이너에 파일을 **그대로** 담고, 서버가 디스크에 구운 뒤 스트리밍으로 내려준다.
//
// 구조 (안의 service.json은 기존 worship-service/v2 그대로 → 코드·호환성 유지):
//   service.json          assets 배열은 비우고 asset_refs(url·bytes·sha256)만 남긴다
//   assets/<저장명>        uploads의 파일명을 그대로 쓴다
//
// 압축은 하지 않는다(level 0). mp4·webm·webp·png는 이미 압축돼 있어 재압축해도 거의 안 줄고
// 시간만 오래 걸린다. 이미지 내보내기(zipSync level 0)와 같은 정책.
//
// 파일명을 그대로 두는 이유: 가져올 때 uploads에 같은 이름이 있으면 **그 파일을 재사용**한다.
// 저장명이 ULID라 이름이 같으면 같은 파일이다 → 같은 배경 영상을 쓰는 예배를 여러 개
// 가져와도 디스크에 한 번만 저장되고, url 재매핑도 필요 없다.
//
// 파일은 저장소 어댑터(ctx.storage)로만 읽고 쓴다 — 첨부는 "uploads/…", 결과물은 "exports/…".
import { register, execute } from "./registry.js";
import { zipSync, unzipSync, strFromU8, strToU8 } from "fflate";
import { assetKey } from "../lib/uploads.js";

const SHARE_FORMAT = "worship-service/v2";
const baseName = (u) => String(u || "").split("/").pop();

// WebCrypto — Bun·Workers 공통(node:crypto에 기대지 않는다).
async function sha256(buf) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 파일명에 쓸 수 없는 문자를 정리(예배 제목이 그대로 파일명이 된다).
const safeName = (s) => String(s || "service").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, "_").slice(0, 80);

register({
  name: "export_service_package",
  title: "예배 패키지(.lyra) 만들기",
  access: "read",
  remote: false,
  local: true,    // 설치판 전용 — 클라우드에는 내보내기(PDF·이미지·.lyra)가 없다(오너 결정 2026-12-04)
  description: "예배 하나를 .lyra 패키지(zip) 파일로 내보낸다. 배경 영상·이미지·음악을 파일 그대로 담아 " +
    "base64 JSON보다 작고 메모리를 쓰지 않는다. include_assets=false면 **첨부를 빼고 참조만** 담는다 " +
    "— 받는 쪽에 같은 파일이 이미 있을 때(매주 같은 배경 영상) 수백 MB가 수십 KB가 된다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      include_assets: { type: "boolean", default: true, description: "false면 첨부 파일을 빼고 참조만 담는다" },
    },
    required: ["service_id"],
  },
  handler: async ({ service_id, include_assets = true }, ctx) => {
    // 첨부는 여기서 직접 담으므로 base64는 만들지 않는다(메모리·시간 절약).
    const payload = await execute("export_service", { service_id, assets: false }, ctx);
    const refs = payload.asset_refs || [];

    const { storage } = ctx;
    const files = {};
    const included = [];
    const skipped = [];
    for (const r of refs) {
      const key = assetKey(r.url);
      const obj = key ? await storage.get(key) : null;
      if (!obj) { skipped.push({ url: r.url, reason: "파일 없음" }); continue; }
      const buf = await obj.bytes();
      r.sha256 = await sha256(buf);
      r.bytes = buf.length;
      if (include_assets) { files[`assets/${baseName(r.url)}`] = buf; included.push(r.url); }
    }
    // asset_refs는 항상 남긴다 — 첨부를 뺐어도 받는 쪽이 "무엇이 필요한지" 알 수 있어야 한다.
    payload.assets = [];
    payload.asset_refs = refs;
    payload.package = { include_assets, created_at: new Date().toISOString() };
    files["service.json"] = strToU8(JSON.stringify(payload, null, 2));

    // 첨부 포함/제외를 이름으로 구분한다 — 같은 이름이면 한쪽이 다른 쪽을 덮어써서
    // "첨부가 든 줄 알았는데 참조뿐"인 파일을 건네게 된다(실제로 그렇게 당했다).
    const suffix = include_assets ? "" : "_참조만";
    const name = `${payload.date || "service"}_${safeName(payload.worship_part)}_${safeName(payload.title)}${suffix}.lyra`;
    const key = `exports/${name}`;
    const { size } = await storage.put(key, zipSync(files, { level: 0 }));   // 이미 압축된 미디어 → 재압축 안 함
    return {
      // key = 저장소 키(HTTP가 스트리밍). 서버 절대경로는 넣지 않는다(설계 7.1 ⑧ — 클라우드에서는 링크가 된다).
      // CLI는 이 키의 실제 경로를 path로 붙여 보여 준다(adapters/cli.js).
      key, filename: name, bytes: size,
      slides: (payload.slides || []).length,
      assets: included.length, assets_total: refs.length, skipped,
      include_assets,
    };
  },
});

// .lyra(zip) 또는 예전 .json 페이로드를 모두 받는다.
// zip은 앞 2바이트가 "PK" → 그걸로 구분한다(확장자를 믿지 않는다).
function readPackage(bytes) {
  const isZip = bytes.length > 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    try { return { payload: JSON.parse(new TextDecoder().decode(bytes)), entries: {} }; }
    catch { throw new Error("패키지를 읽지 못했습니다(.lyra 또는 예배 JSON이 아닙니다)"); }
  }
  const entries = unzipSync(bytes);
  const meta = entries["service.json"];
  if (!meta) throw new Error(".lyra 안에 service.json이 없습니다");
  return { payload: JSON.parse(strFromU8(meta)), entries };
}

// 업로드된 바이트에서 바로 가져오기(HTTP 멀티파트가 쓴다).
export async function importPackageBytes(bytes, title, ctx) {
  const { payload, entries } = readPackage(bytes);
  if (payload.format !== SHARE_FORMAT) {
    throw new Error(`지원하지 않는 형식입니다: ${payload.format ?? "알 수 없음"}`);
  }

  // 첨부 복원: ① uploads에 같은 이름이 있으면 재사용 ② 패키지에 있으면 꺼내 쓰기 ③ 없으면 기록
  const { storage } = ctx;
  const restored = [], reused = [], missing = [];
  for (const r of payload.asset_refs || []) {
    const name = baseName(r.url);
    if (!name || name === "." || name === "..") continue;
    const dest = `uploads/${name}`;
    if (await storage.head(dest)) { reused.push(r.url); continue; }
    const data = entries[`assets/${name}`];
    if (!data) { missing.push(r.url); continue; }
    await storage.put(dest, data);
    restored.push(r.url);
  }

  // 예전 JSON(assets base64 포함)도 계속 받는다 → import_service가 그 경로를 이미 처리한다.
  const svc = await execute("import_service", { payload, title }, ctx);
  return { ...svc, restored: restored.length, reused: reused.length, missing };
}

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
