// 발표 화면 프레임 검사 공용(e2e-fade · e2e-chroma). 합성 데이터만.
import { spawnSync } from "node:child_process";
import { inflateSync } from "node:zlib";

// ---- 최소 PNG 해석(8비트 RGB/RGBA, 비월 없음 — 브라우저 스크린샷) ----
export function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; if (d[8] !== 8 || d[12]) throw new Error("png form"); }
    else if (type === "IDAT") idat.push(d);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; if (!bpp) throw new Error(`png color type ${ct}`);
  const raw = inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = 0;
      if (f === 1) v = a; else if (f === 2) v = b; else if (f === 3) v = (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[i] = (line[i] + v) & 255;
    }
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) out[(y * w + x) * 3 + k] = line[x * bpp + k];
    prev = line;
  }
  return { w, h, px: out };
}
// 프레임의 픽셀이 두 끝 장 사이인가(채널마다). 넘는 픽셀 비율을 돌려준다. 성긴 표본(2px마다)으로 충분하다.
// allow(f, i) = 이 픽셀은 따로 허용(예: 늦는 배경 동안 남는 이전 배경색).
export function outOfMix(f, A, B, tol = 14, allow = null) {
  let bad = 0, n = 0;
  for (let y = 1; y < f.h - 1; y += 2) for (let x = 1; x < f.w - 1; x += 2) {
    const i = (y * f.w + x) * 3; n++;
    if (allow && allow(f, i)) continue;
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(A.px[i + k], B.px[i + k]) - tol, hi = Math.max(A.px[i + k], B.px[i + k]) + tol;
      if (f.px[i + k] < lo || f.px[i + k] > hi) { bad++; break; }
    }
  }
  return bad / n;
}
// 두 끝 장 모두보다 어두운 픽셀 비율 — 크로마키에 새는 것(검정 쪽으로 꺼짐)은 이것이다.
export function darkerThanBoth(f, A, B, tol = 14, allow = null) {
  let bad = 0, n = 0;
  const L = (p, i) => 0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2];
  for (let y = 1; y < f.h - 1; y += 2) for (let x = 1; x < f.w - 1; x += 2) {
    const i = (y * f.w + x) * 3; n++;
    if (allow && allow(f, i)) continue;
    if (L(f.px, i) < Math.min(L(A.px, i), L(B.px, i)) - tol) bad++;
  }
  return bad / n;
}
export function darkShare(f, lim = 24) {
  let d = 0, n = 0;
  for (let i = 0; i < f.px.length; i += 6) { n++; if (0.2126 * f.px[i] + 0.7152 * f.px[i + 1] + 0.0722 * f.px[i + 2] < lim) d++; }
  return d / n;
}
export const meanLum = (f) => { let s = 0, n = 0; for (let i = 0; i < f.px.length; i += 30) { s += 0.2126 * f.px[i] + 0.7152 * f.px[i + 1] + 0.0722 * f.px[i + 2]; n++; } return Math.round(s / n); };

export function ff(args, out) { const r = spawnSync("ffmpeg", ["-y", "-loglevel", "error", ...args, out]); if (r.status) throw new Error(r.stderr.toString()); return out; }
