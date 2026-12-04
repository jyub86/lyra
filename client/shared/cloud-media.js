// 클라우드 편집기의 미디어 올리기(설계 3.5) — 바이트는 브라우저 → R2로 바로 간다(Worker·DO를 거치지 않음).
//   ① 브라우저가 sha256·CRC32를 계산하고(내용 주소 · .lyra 스트리밍 zip용) 영상이면 코덱을 본다(H.264 MP4만)
//   ② create_upload → 이미 있으면 끝(같은 파일은 한 번만 저장된다)
//   ③ 받은 주소(들)에 PUT — 95MiB가 넘으면 50MiB 조각(멀티파트), 조각마다 ETag를 모은다
//   ④ finish_upload → /uploads/<sha256>.<ext>
//   ⑤ 영상이면 중간 프레임을 JPEG로 떠서 대표 프레임(poster_for)으로 올린다 — PDF·이미지 내보내기가 이걸 쓴다
// 설치판은 이 파일을 쓰지 않는다(멀티파트 /api/upload 그대로 — api.js uploadFile이 가른다).

// ---------- sha256(스트리밍) · CRC32 ----------
// WebCrypto digest는 통째 버퍼만 받는다 → 큰 영상(수백 MB~2GB)은 메모리가 버거워 JS로 조각씩 계산한다.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function createSha256() {
  const H = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Int32Array(64);
  const buf = new Uint8Array(64);
  let bufLen = 0, total = 0;
  function block(b, o) {
    for (let i = 0; i < 16; i++) W[i] = (b[o + 4 * i] << 24) | (b[o + 4 * i + 1] << 16) | (b[o + 4 * i + 2] << 8) | b[o + 4 * i + 3];
    for (let i = 16; i < 64; i++) {
      const w15 = W[i - 15], w2 = W[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let a = H[0], b1 = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b1) ^ (a & c) ^ (b1 & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b1; b1 = a; a = (t1 + t2) | 0;
    }
    H[0] += a; H[1] += b1; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
  }
  return {
    update(data) {
      let i = 0;
      total += data.length;
      if (bufLen) {
        while (bufLen < 64 && i < data.length) buf[bufLen++] = data[i++];
        if (bufLen < 64) return;
        block(buf, 0); bufLen = 0;
      }
      for (; i + 64 <= data.length; i += 64) block(data, i);
      while (i < data.length) buf[bufLen++] = data[i++];
    },
    hex() {
      const bits = total * 8;
      const pad = new Uint8Array(((bufLen < 56 ? 56 : 120) - bufLen) + 8);
      pad[0] = 0x80;
      const dv = new DataView(pad.buffer);
      dv.setUint32(pad.length - 8, Math.floor(bits / 2 ** 32));
      dv.setUint32(pad.length - 4, bits >>> 0);
      const saveTotal = total;
      this.update(pad);
      total = saveTotal;
      return [...H].map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
    },
  };
}

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
export function crc32Update(crc, data) {
  let c = ~crc;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

const hexOf = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const WEBCRYPTO_MAX = 192 * 1024 * 1024;   // 이보다 작으면 통째로 WebCrypto(빠르다), 크면 조각씩 JS

/** File/Blob → { sha256, crc32 } — onProgress(0~1) */
export async function hashFile(file, onProgress) {
  if (file.size <= WEBCRYPTO_MAX && crypto.subtle) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = hexOf(await crypto.subtle.digest("SHA-256", bytes));
    const crc32 = crc32Update(0, bytes);
    onProgress?.(1);
    return { sha256, crc32 };
  }
  const sha = createSha256();
  let crc = 0, done = 0;
  const reader = file.stream().getReader();
  for (;;) {
    const { done: end, value } = await reader.read();
    if (end) break;
    sha.update(value);
    crc = crc32Update(crc, value);
    done += value.length;
    onProgress?.(done / file.size);
  }
  return { sha256: sha.hex(), crc32: crc };
}

// ---------- 영상 검사 ----------
const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
export const isVideoFile = (file) => /^video\//.test(file.type) || VIDEO_EXT.test(file.name || "");

// MP4/MOV 상자(box)에서 표본 항목(stsd)의 코덱 이름을 찾는다 — avc1/avc3 = H.264.
// moov는 파일 끝에 있을 수도 있어(faststart가 아닌 파일) 최상위 상자를 건너뛰며 찾는다.
export async function sniffMp4Codecs(file) {
  const read = async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer());
  const type = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  let off = 0;
  for (let guard = 0; off + 8 <= file.size && guard < 64; guard++) {
    const h = await read(off, 16);
    let size = new DataView(h.buffer).getUint32(0);
    const t = type(h, 4);
    if (size === 1) size = Number(new DataView(h.buffer).getBigUint64(8));
    else if (size === 0) size = file.size - off;
    if (size < 8) return null;
    if (t === "moov") {
      if (size > 64 * 1024 * 1024) return null;
      const m = await read(off, size);
      const codecs = [];
      for (let i = 4; i + 24 < m.length; i++) {
        if (m[i] === 0x73 && type(m, i) === "stsd") codecs.push(type(m, i + 16));   // stsd: 판·플래그(4) 개수(4) 항목 크기(4) 항목 이름
      }
      return codecs;
    }
    off += size;
  }
  return null;
}

const KNOWN = { avc1: "H.264", avc3: "H.264", hvc1: "H.265(HEVC)", hev1: "H.265(HEVC)", vp09: "VP9", av01: "AV1", mp4v: "MPEG-4", ap4h: "ProRes", apcn: "ProRes", apch: "ProRes" };

/**
 * 영상 받아도 되나(설계 9 #9: H.264 MP4만, 1080p 권장).
 * @returns {{ok:boolean, codec?:string, reason?:string}}
 */
export async function checkVideo(file) {
  const name = file.name || "";
  if (/\.webm$/i.test(name) || /webm/.test(file.type)) {
    return { ok: false, codec: "WebM", reason: "WebM 영상은 받지 않습니다. H.264 MP4로 바꿔 올려 주세요(설치판 Lyra의 🔁 루프로 굽기가 H.264 MP4를 만듭니다)." };
  }
  const codecs = await sniffMp4Codecs(file).catch(() => null);
  if (!codecs || !codecs.length) return { ok: false, reason: "영상 형식을 읽지 못했습니다. H.264 MP4로 바꿔 올려 주세요." };
  const video = codecs.find((c) => KNOWN[c] && c !== "mp4a") || codecs[0];
  if (video === "avc1" || video === "avc3") return { ok: true, codec: "h264" };
  const label = KNOWN[video] || video;
  return { ok: false, codec: label, reason: `이 영상은 ${label}입니다. 방송실 PC에서 안 나올 수 있어 H.264 MP4만 받습니다 — 바꿔 올려 주세요(설치판 Lyra의 🔁 루프로 굽기가 H.264로 만듭니다).` };
}

// <video>로 길이·크기를 읽고 가운데(또는 at초) 프레임을 JPEG로 뜬다. 실패하면 null(포스터 없이 계속).
// src = File/Blob 또는 같은 출처 주소(/uploads/… — 다른 출처면 캔버스가 오염돼 못 뜬다).
export async function videoFrame(src, { at = null, maxWidth = 1920, quality = 0.85, timeoutMs = 20000 } = {}) {
  const v = document.createElement("video");
  v.muted = true; v.playsInline = true; v.preload = "auto";
  const objUrl = typeof src === "string" ? null : URL.createObjectURL(src);
  v.src = objUrl || src;
  const wait = (ev) => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("timeout")), timeoutMs);
    v.addEventListener(ev, () => { clearTimeout(t); res(); }, { once: true });
    v.addEventListener("error", () => { clearTimeout(t); rej(new Error("video error")); }, { once: true });
  });
  try {
    await wait("loadedmetadata");
    const meta = { duration: Number.isFinite(v.duration) ? Math.round(v.duration * 100) / 100 : null, width: v.videoWidth || null, height: v.videoHeight || null };
    const t = at != null ? Math.min(Math.max(0, at), v.duration || 0) : (v.duration || 0) / 2;
    v.currentTime = t;
    await wait("seeked");
    const scale = Math.min(1, maxWidth / (v.videoWidth || maxWidth));
    const c = document.createElement("canvas");
    c.width = Math.round((v.videoWidth || 1280) * scale);
    c.height = Math.round((v.videoHeight || 720) * scale);
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", quality));
    return { ...meta, blob };
  } catch {
    return null;
  } finally {
    v.removeAttribute("src"); v.load();
    if (objUrl) URL.revokeObjectURL(objUrl);
  }
}

// ---------- 올리기 ----------
// PUT 한 번(진행률이 필요해 XHR). 응답의 ETag(멀티파트 조각) 또는 relay가 돌려준 JSON {etag}.
function put(url, body, contentType, onProgress) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    if (contentType) x.setRequestHeader("content-type", contentType);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded); };
    x.onload = () => {
      if (x.status < 200 || x.status >= 300) {
        let msg = `올리기 실패(${x.status})`;
        try { msg = JSON.parse(x.responseText).error || msg; } catch {}
        return reject(new Error(msg));
      }
      let etag = x.getResponseHeader("etag");
      try { etag = JSON.parse(x.responseText).etag || etag; } catch {}
      resolve(etag ? etag.replace(/^"|"$/g, "") : null);
    };
    x.onerror = () => reject(new Error("네트워크 오류로 올리지 못했습니다"));
    x.send(body);
  });
}

/**
 * 파일 하나 올리기. callTool = api.js의 도구 호출(역할·읽기 전용 검사는 서버가 한다).
 * @param opts.onProgress ({phase:"hash"|"upload"|"poster", ratio})
 * @param opts.posterFor  이 파일이 영상의 대표 프레임이면 그 영상 주소
 * @param opts.checkVideo false면 코덱 검사를 건너뛴다(.lyra 가져오기 — 이미 쓰던 파일)
 * @param opts.poster     false면 대표 프레임을 만들지 않는다
 * @returns {{url, filename, already?, poster?}}
 */
export async function uploadToCloud(file, callTool, opts = {}) {
  const { onProgress, posterFor = null, poster = true } = opts;
  const video = !posterFor && isVideoFile(file);
  let frame = null, codec = null;
  if (video && opts.checkVideo !== false) {
    const c = await checkVideo(file);
    if (!c.ok) { const e = new Error(c.reason); e.code = "VIDEO_FORMAT"; throw e; }
    codec = c.codec;
  }
  if (video && poster) frame = await videoFrame(file);
  const { sha256, crc32 } = await hashFile(file, (r) => onProgress?.({ phase: "hash", ratio: r }));
  const filename = posterFor ? "poster.jpg" : (file.name || "file");
  const c = await callTool("create_upload", {
    filename, bytes: file.size, sha256, crc32,
    ...(posterFor ? { poster_for: posterFor } : {}),
    ...(frame ? { duration: frame.duration, width: frame.width, height: frame.height } : {}),
    ...(codec ? { codec } : {}),
  });
  let url = c.url, already = !!c.already;
  if (!already) {
    try {
      if (!c.multipart) {
        await put(c.urls[0], file, c.content_type, (n) => onProgress?.({ phase: "upload", ratio: n / file.size }));
        url = (await callTool("finish_upload", { upload_id: c.upload_id })).url;
      } else {
        // 조각 3개씩 나란히. 조각마다 ETag를 모아 finish_upload에 넘긴다.
        const sent = new Array(c.parts).fill(0);
        const parts = new Array(c.parts);
        let next = 0;
        const worker = async () => {
          while (next < c.parts) {
            const i = next++;
            const blob = file.slice(i * c.part_size, Math.min(file.size, (i + 1) * c.part_size));
            const etag = await put(c.urls[i], blob, null, (n) => {
              sent[i] = n;
              onProgress?.({ phase: "upload", ratio: sent.reduce((a, b) => a + b, 0) / file.size });
            });
            if (!etag) throw new Error("조각 응답에 ETag가 없습니다(버킷 CORS의 ExposeHeaders에 ETag가 필요합니다)");
            parts[i] = { part: i + 1, etag };
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        url = (await callTool("finish_upload", { upload_id: c.upload_id, parts })).url;
      }
    } catch (e) {
      callTool("cancel_upload", { upload_id: c.upload_id }).catch(() => {});
      throw e;
    }
  }
  let posterUrl = null;
  if (frame?.blob) {
    onProgress?.({ phase: "poster", ratio: 0 });
    posterUrl = (await uploadToCloud(frame.blob, callTool, { posterFor: url }).catch(() => null))?.url ?? null;
  }
  return { url, filename: file.name || filename, already, ...(posterUrl ? { poster: posterUrl } : {}) };
}

/**
 * 이미 올라간 영상들 중 대표 프레임이 없는 것을 채운다(1단계 이전 도구로 옮긴 영상 등).
 * PDF·이미지 내보내기 전에 부른다 — 서버(Browser Run)는 영상을 디코딩하지 않고 대표 프레임을 그린다.
 * @param urls 영상 주소들(/uploads/…)
 * @returns 새로 만든 개수
 */
export async function ensurePosters(urls, callTool, backgroundsByUrl = {}) {
  let made = 0;
  for (const url of new Set(urls)) {
    try {
      await callTool("get_video_poster", { url });
      continue;   // 이미 있다
    } catch (e) {
      if (e.code !== "NOT_FOUND") continue;
    }
    const at = backgroundsByUrl[url]?.poster_time ?? null;
    const frame = await videoFrame(url, { at });
    if (!frame?.blob) continue;
    const r = await uploadToCloud(frame.blob, callTool, { posterFor: url }).catch(() => null);
    if (r) made++;
  }
  return made;
}
