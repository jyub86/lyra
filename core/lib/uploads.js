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

async function toU8(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (typeof bytes === "string") return new TextEncoder().encode(bytes);
  if (bytes && typeof bytes.arrayBuffer === "function") return new Uint8Array(await bytes.arrayBuffer());
  throw new Error("saveUpload: 알 수 없는 데이터 형식");
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

// `bytes`: ArrayBuffer | Uint8Array | Blob | string (storage.put이 받는 것)
// 저장소가 **내용 주소**(storage.contentAddressed — 클라우드 R2)면 이름 = sha256 + 확장자다.
// 클라우드 Worker는 /uploads/<sha256>.<ext>만 서빙하고, 같은 파일은 한 번만 저장된다(설계 3.5).
// 설치판(파일 시스템)은 예전처럼 ULID 이름.
export async function saveUpload(storage, filename, bytes) {
  if (storage.contentAddressed) {
    const buf = await toU8(bytes);
    const sha256 = hex(await crypto.subtle.digest("SHA-256", buf));
    const ext = /^\.[a-z0-9]{1,10}$/.test(extOf(filename)) ? extOf(filename) : ".bin";
    const stored = sha256 + ext;
    if (!(await storage.head(`uploads/${stored}`))) {
      await storage.put(`uploads/${stored}`, buf, { sha256, name: baseName(filename) || null });
    }
    return { url: `/uploads/${stored}`, filename: baseName(filename) || stored };
  }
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
