// AWS Signature V4 — 쿼리 서명(presigned URL)만. R2의 S3 호환 주소로 브라우저가 **직접** 올리게 한다(설계 3.5).
// 외부 라이브러리 없이 WebCrypto(HMAC-SHA256)만 쓴다 — Worker·DO·Bun 어디서나 같다.
// 시험: cloud/test/upload.test.js가 AWS 문서의 예시 값(examplebucket/test.txt)으로 서명이 같은지 본다.
//
// R2 메모(2026-12 문서): 주소는 https://<계정>.r2.cloudflarestorage.com/<버킷>/<키>, region은 "auto",
// presigned는 GET·HEAD·PUT·DELETE(최대 7일). 서명한 헤더(content-type 등)는 브라우저가 똑같이 보내야 한다.

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? enc.encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, typeof data === "string" ? enc.encode(data) : data));
}
const sha256Hex = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

// RFC 3986 — 영문·숫자·-._~ 만 그대로(S3 규칙). 경로는 '/'를 남긴다.
const uriEncode = (s, keepSlash = false) =>
  [...enc.encode(String(s))].map((b) => {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === "/")) return c;
    return "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }).join("");

const amzDate = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");   // 20130524T000000Z

/**
 * presigned URL을 만든다.
 * @param {object} o
 * @param {string} o.method      "PUT" | "GET" …
 * @param {string} o.host        "<계정>.r2.cloudflarestorage.com"
 * @param {string} o.path        "/<버킷>/<키>" (인코딩 전)
 * @param {object} [o.query]     서명에 넣을 추가 쿼리(partNumber·uploadId 등)
 * @param {object} [o.headers]   서명할 헤더(소문자 이름) — 브라우저가 같은 값을 보내야 한다(content-type 등)
 * @param {number} [o.expires]   초(1~604800)
 * @param {Date}   [o.now]
 */
export async function presignUrl({ method, host, path, query = {}, headers = {}, accessKeyId, secretAccessKey,
  region = "auto", service = "s3", expires = 900, now = new Date() }) {
  if (!accessKeyId || !secretAccessKey) throw new Error("presign: 키가 없습니다");
  const ttl = Math.max(1, Math.min(604800, Math.floor(expires)));
  const t = amzDate(now);
  const day = t.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const hdrs = { host, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])) };
  const signedHeaders = Object.keys(hdrs).sort().join(";");
  const q = {
    ...Object.fromEntries(Object.entries(query).map(([k, v]) => [k, String(v)])),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${accessKeyId}/${scope}`,
    "X-Amz-Date": t,
    "X-Amz-Expires": String(ttl),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.keys(q).sort().map((k) => `${uriEncode(k)}=${uriEncode(q[k])}`).join("&");
  const canonicalHeaders = Object.keys(hdrs).sort().map((k) => `${k}:${hdrs[k]}\n`).join("");
  const canonicalPath = uriEncode(path, true);
  const canonicalRequest = [method, canonicalPath, canonicalQuery, canonicalHeaders, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", t, scope, await sha256Hex(canonicalRequest)].join("\n");
  let key = await hmac(`AWS4${secretAccessKey}`, day);
  for (const part of [region, service, "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, stringToSign));
  return `https://${host}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
