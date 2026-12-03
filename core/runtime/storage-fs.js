// 파일 저장소 — node:fs 구현 (설치판, data/ 아래). 인터페이스는 core/runtime/index.js 참고.
// 클라우드 구현(R2)은 같은 메서드를 R2 바인딩 위에 만든다. range 모양({offset,length}|{suffix})과
// list 결과({objects, truncated, cursor})를 R2에 맞춰 둔 이유다.
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";

// 키 = 저장소 루트 기준 상대 경로("uploads/abc.png"). 경로 이탈·절대경로·백슬래시는 거부한다.
export function checkKey(key) {
  const k = String(key ?? "");
  if (!k || k.startsWith("/") || k.includes("\\") || k.split("/").some((seg) => seg === ".." || seg === "")) {
    throw new Error(`storage: 허용되지 않는 키입니다: ${JSON.stringify(key)}`);
  }
  return k;
}

// R2 range → [시작, 끝(포함)]. 범위가 파일 밖이면 null.
export function resolveRange(range, size) {
  if (!range) return null;
  let start, end;
  if (range.suffix != null) {
    const n = Math.min(Number(range.suffix), size);
    start = size - n; end = size - 1;
  } else {
    start = Number(range.offset ?? 0);
    end = range.length != null ? start + Number(range.length) - 1 : size - 1;
  }
  if (!(start >= 0) || start >= size || end < start) return null;
  return [start, Math.min(end, size - 1)];
}

function bodyOf(blob) {
  return {
    body: blob,
    arrayBuffer: () => blob.arrayBuffer(),
    bytes: async () => new Uint8Array(await blob.arrayBuffer()),
    text: () => blob.text(),
  };
}

export function createFsStorage(root) {
  const ROOT = normalize(root);
  const pathOf = (key) => {
    const full = normalize(join(ROOT, checkKey(key)));
    if (!full.startsWith(ROOT + sep)) throw new Error(`storage: 루트 밖 경로입니다: ${key}`);
    return full;
  };
  const statFile = (p) => { try { const s = statSync(p); return s.isFile() ? s : null; } catch { return null; } };

  return {
    kind: "fs",
    root: ROOT,

    async put(key, data, _opts = {}) {
      const p = pathOf(key);
      mkdirSync(dirname(p), { recursive: true });
      const body = typeof ReadableStream !== "undefined" && data instanceof ReadableStream ? new Response(data) : data;
      await Bun.write(p, body);
      return { key, size: statSync(p).size };
    },

    async get(key, { range } = {}) {
      const p = pathOf(key);
      const st = statFile(p);
      if (!st) return null;
      const f = Bun.file(p);
      const size = st.size;
      const out = { key, size, contentType: f.type || "application/octet-stream", uploaded: st.mtime };
      if (range) {
        const r = resolveRange(range, size);
        if (!r) { const e = new RangeError(`storage: 범위를 벗어났습니다 (${key}, size ${size})`); e.code = "RANGE"; throw e; }
        return { ...out, range: { offset: r[0], length: r[1] - r[0] + 1 }, ...bodyOf(f.slice(r[0], r[1] + 1)) };
      }
      return { ...out, ...bodyOf(f) };
    },

    async head(key) {
      const p = pathOf(key);
      const st = statFile(p);
      if (!st) return null;
      return { key, size: st.size, uploaded: st.mtime, contentType: Bun.file(p).type || "application/octet-stream" };
    },

    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) rmSync(pathOf(k), { force: true });
    },

    async list({ prefix = "", limit = 1000, cursor } = {}) {
      // prefix가 가리키는 가장 깊은 폴더부터 훑는다("uploads/" → data/uploads).
      const slash = prefix.lastIndexOf("/");
      const baseRel = slash >= 0 ? prefix.slice(0, slash) : "";
      const base = baseRel ? pathOf(baseRel) : ROOT;
      const keys = [];
      const walk = (dir, rel) => {
        let ents = [];
        try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const d of ents) {
          const k = rel ? `${rel}/${d.name}` : d.name;
          if (d.isDirectory()) walk(join(dir, d.name), k);
          else if (d.isFile() && k.startsWith(prefix)) keys.push(k);
        }
      };
      if (existsSync(base)) walk(base, baseRel);
      keys.sort();
      const from = cursor ? keys.findIndex((k) => k > cursor) : 0;
      const page = from < 0 ? [] : keys.slice(from, from + limit);
      const objects = page.map((key) => {
        const st = statSync(pathOf(key));
        return { key, size: st.size, uploaded: st.mtime };
      });
      const truncated = from >= 0 && from + limit < keys.length;
      return { objects, truncated, ...(truncated ? { cursor: page[page.length - 1] } : {}) };
    },

    // 로컬 전용 — 네이티브 도우미(ffmpeg·LibreOffice·poppler·크롬)에 넘길 실제 경로.
    localPath(key) {
      return pathOf(key);
    },
  };
}
