// 업로드 파일 저장 — 충돌 없는 이름(ULID)으로 저장소의 uploads/ 아래에 둔다.
// upload_media 도구와 HTTP 멀티파트(/api/upload)가 함께 쓴다. 런타임 중립:
// 파일 시스템이 아니라 저장소 어댑터(storage.put)로 쓴다 → 설치판은 data/uploads, 클라우드는 R2.
import { ulid } from "./ulid.js";

const baseName = (name) => String(name || "").split(/[\\/]/).pop();
const extOf = (name) => {
  const b = baseName(name);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i).toLowerCase() : "";
};

// `bytes`: ArrayBuffer | Uint8Array | Blob | string (storage.put이 받는 것)
export async function saveUpload(storage, filename, bytes) {
  const stored = ulid() + extOf(filename);
  await storage.put(`uploads/${stored}`, bytes);
  return { url: `/uploads/${stored}`, filename: baseName(filename) || stored };
}

// "/uploads/x.png" · "/render-cache/x.jpg" → 저장소 키("uploads/x.png"). 다른 경로·이탈(..)은 null.
const ASSET_PREFIXES = ["/uploads/", "/render-cache/"];
export function assetKey(url) {
  const u = String(url || "");
  if (!ASSET_PREFIXES.some((p) => u.startsWith(p))) return null;
  const key = u.slice(1).split(/[?#]/)[0];
  if (key.split("/").some((seg) => seg === ".." || seg === "" || seg === ".")) return null;
  return key;
}
