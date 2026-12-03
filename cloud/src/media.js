// 확장자 → Content-Type (R2에 메타데이터가 없을 때의 대비). 런타임 중립.
const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  avif: "image/avif", bmp: "image/bmp",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg",
  pdf: "application/pdf", json: "application/json",
};

export function mediaContentType(name) {
  const ext = String(name).split(".").pop().toLowerCase();
  return TYPES[ext] || "application/octet-stream";
}
