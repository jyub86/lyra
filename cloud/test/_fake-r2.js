// 시험용 — R2 바인딩(env.MEDIA)의 필요한 부분만 메모리로 흉내 낸다.
// 실제 R2(로컬 miniflare) 위의 동작은 test/e2e-local.js가 wrangler dev로 확인한다.
export function fakeR2() {
  const objects = new Map();   // key → { bytes:Uint8Array, contentType, uploaded, sha256? }
  const mpus = new Map();      // uploadId → { key, parts: Map<n, bytes> }
  const calls = [];
  const meta = (key, o) => ({
    key, size: o.bytes.length, uploaded: o.uploaded, httpEtag: `"${key.length}-${o.bytes.length}"`,
    checksums: o.sha256 ? { sha256: hexToBuf(o.sha256) } : {},
    writeHttpMetadata(h) { if (o.contentType) h.set("content-type", o.contentType); },
  });
  const hexToBuf = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16)).buffer;
  const toBytes = async (data) => {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof data === "string") return new TextEncoder().encode(data);
    if (data?.getReader) return new Uint8Array(await new Response(data).arrayBuffer());
    return new Uint8Array(await new Response(data).arrayBuffer());
  };
  return {
    objects, calls,
    async head(key) { calls.push(["head", key]); const o = objects.get(key); return o ? meta(key, o) : null; },
    async get(key) {
      calls.push(["get", key]);
      const o = objects.get(key);
      if (!o) return null;
      return { ...meta(key, o), body: new Response(o.bytes).body, arrayBuffer: async () => o.bytes.slice().buffer };
    },
    async put(key, data, opts = {}) {
      calls.push(["put", key]);
      const bytes = await toBytes(data);
      if (opts.sha256) {
        const got = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
        if (got !== opts.sha256) throw new Error("put: sha256 mismatch");
      }
      objects.set(key, { bytes, contentType: opts.httpMetadata?.contentType, uploaded: new Date(), sha256: opts.sha256 });
      return meta(key, objects.get(key));
    },
    async delete(key) { calls.push(["delete", key]); objects.delete(key); },
    async list({ prefix = "", limit = 1000, cursor } = {}) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = keys.slice(start, start + limit);
      const truncated = start + limit < keys.length;
      return { objects: page.map((k) => meta(k, objects.get(k))), truncated, cursor: truncated ? String(start + limit) : undefined };
    },
    async createMultipartUpload(key) {
      const uploadId = `mpu-${mpus.size + 1}`;
      mpus.set(uploadId, { key, parts: new Map() });
      return { uploadId, key };
    },
    resumeMultipartUpload(key, uploadId) {
      const m = mpus.get(uploadId);
      return {
        async uploadPart(n, data) { const b = await toBytes(data); m.parts.set(n, b); return { partNumber: n, etag: `etag-${n}-${b.length}` }; },
        async complete(list) {
          if (!m) throw new Error("no such upload");
          const chunks = list.map((p) => {
            const b = m.parts.get(p.partNumber);
            if (!b || p.etag !== `etag-${p.partNumber}-${b.length}`) throw new Error(`bad part ${p.partNumber}`);
            return b;
          });
          const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
          let o = 0;
          for (const c of chunks) { bytes.set(c, o); o += c.length; }
          objects.set(key, { bytes, uploaded: new Date() });
          mpus.delete(uploadId);
          return meta(key, objects.get(key));
        },
        async abort() { mpus.delete(uploadId); },
      };
    },
  };
}
