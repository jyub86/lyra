// 클라우드 PPT 라이브러리에 항목 올리기 — 서버에는 변환기가 없으므로 브라우저가 그림을 만든다(설계 3.5와 같은 길).
//   ① 원본 파일의 sha256 → prepare_library_upload({source_sha256}) — 같은 파일로 만든 항목이 있으면 거기서 끝(그리지도 올리지도 않는다)
//   ② PDF = pdf.js가 쪽마다 WebP(너비 1920 · 품질 0.85 — 1080p 화면에 충분, 2560보다 장당 약 40% 작다) + 글자 층(검색용) + 첫 쪽 작은 그림(480)
//      이미지 = 이름순으로 한 장씩(webp·png·jpg는 그대로, 너무 크거나 다른 형식이면 1920 WebP로 다시 그린다)
//   ③ 장 그림을 25장씩 prepare_library_upload(주소만 — 행 쓰기 없음) → PUT(4개씩 나란히, 이미 있는 그림은 건너뜀)
//   ④ create_library_item 한 번 — 서버가 R2에 정말 있는지(크기까지) 보고 항목 + 핀을 한 트랜잭션으로 쓴다
// 설치판은 이 파일을 쓰지 않는다(설치판 라이브러리 = 맥 폴더 색인, core/tools/library.tools.js).
import { putBlob } from "/shared/cloud-media.js";

export const PAGE_WIDTH = 1920;
export const PAGE_QUALITY = 0.85;
export const COVER_WIDTH = 480;
export const MAX_PAGES = 300;            // 서버 LIMITS.pages와 같다
const MAX_PAGE_BYTES = 20 * 1024 * 1024; // 서버 DIRECT_BYTES와 같다
const BATCH = 25;
const KEEP = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (blob) => hex(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
const extOf = (blob) => KEEP[blob.type] || "png";
export const isPdfFile = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name || "");
export const isOfficeFile = (f) => /\.(pptx?|odp|key)$/i.test(f.name || "");
export const isImageFile = (f) => /^image\//.test(f.type) || /\.(webp|png|jpe?g|gif|bmp|heic|avif)$/i.test(f.name || "");
const byName = (a, b) => (a.name || "").localeCompare(b.name || "", "ko", { numeric: true });

/** 파일 이름 → 제목 후보(확장자·흔한 꼬리표 빼고) */
export function titleFromName(name) {
  return String(name || "").normalize("NFC").replace(/\.[^.]+$/, "")
    .replace(/[_]+/g, " ").replace(/\b(16[_ ]?9|wide)\b/gi, "").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim();
}

/** 고른 파일들이 한 항목이 될 수 있나 — 이유 문장(안 되면) 또는 null */
export function checkFiles(files) {
  if (!files.length) return "파일을 고르세요";
  if (files.some(isOfficeFile)) {
    return "PowerPoint 파일은 클라우드에서 바로 바꿀 수 없습니다(변환 프로그램이 필요합니다).\n" +
      "PowerPoint에서 [파일 → 다른 이름으로 저장 → PDF]로 저장한 뒤 그 PDF를 올리세요.";
  }
  const pdfs = files.filter(isPdfFile);
  if (pdfs.length && files.length > 1) return "PDF는 한 번에 하나씩 올려 주세요(이미지는 여러 장을 골라 한 항목으로 묶을 수 있습니다).";
  const other = files.find((f) => !isPdfFile(f) && !isImageFile(f));
  if (other) return `PDF나 이미지만 올릴 수 있습니다: ${other.name}`;
  if (!pdfs.length && files.length > MAX_PAGES) return `한 항목은 ${MAX_PAGES}장까지입니다(${files.length}장)`;
  return null;
}

// 이미지 한 장 → {blob, width, height}. 그대로 쓸 수 있으면 원본, 아니면 1920 WebP로 다시 그린다.
async function imagePage(file, { cover = false } = {}) {
  const bmp = await createImageBitmap(file);
  try {
    const keep = KEEP[file.type] && file.size <= MAX_PAGE_BYTES && bmp.width <= 3840;
    let blob = file, width = bmp.width, height = bmp.height;
    if (!keep) {
      const scale = Math.min(1, PAGE_WIDTH / bmp.width);
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      blob = await new Promise((res) => c.toBlob(res, "image/webp", PAGE_QUALITY));
      if (!blob || blob.type !== "image/webp") blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
      width = c.width; height = c.height;
      c.width = c.height = 0;
    }
    let coverBlob = null;
    if (cover) {
      const { shrink } = await import("/shared/pdf-browser.js");
      coverBlob = await shrink(bmp, COVER_WIDTH);
    }
    return { blob, width, height, cover: coverBlob };
  } finally { bmp.close?.(); }
}

/**
 * 파일(PDF 하나 또는 이미지 여러 장) → 라이브러리 항목 하나.
 * @param meta {title, category, tags, text}
 * @param callTool api 도구 호출(역할은 서버가 본다 — 편집자 이상)
 * @param opts.onStep(문장) 진행 안내
 * @returns {{already:boolean, item:object}}
 */
export async function addToLibrary(files, meta, callTool, { onStep = () => {} } = {}) {
  files = [...files];
  const why = checkFiles(files);
  if (why) throw Object.assign(new Error(why), { code: "INVALID_INPUT" });
  const pdf = files.find(isPdfFile) || null;
  const images = pdf ? [] : files.sort(byName);

  // ① 같은 원본이 이미 있나 — PDF는 파일 sha256, 이미지 묶음은 장 sha256을 이은 것의 sha256(순서까지 같아야 같은 항목)
  onStep("파일 확인 중…");
  const sourceSha = pdf ? await sha256(pdf)
    : images.length === 1 ? await sha256(images[0])
    : await sha256(new Blob([(await Promise.all(images.map(sha256))).join("\n")]));
  const first = await callTool("prepare_library_upload", { source_sha256: sourceSha });
  if (first.existing) return { already: true, item: first.existing };

  // ②·③ 그리면서 25장씩 올린다(장이 많아도 메모리에 다 들지 않게)
  const pages = [];          // {key, bytes, width, height}
  let coverKey = null, pdfText = "";
  let pending = [];          // 아직 안 올린 {blob, sha, ext}
  const seen = new Set();    // 이미 올렸거나 올릴 key(같은 그림이 두 번 나오면 한 번만)
  let sent = 0;
  const flush = async () => {
    if (!pending.length) return;
    const batch = pending; pending = [];
    const r = await callTool("prepare_library_upload", { pages: batch.map((b) => ({ sha256: b.sha, bytes: b.blob.size, ext: b.ext })) });
    const byKey = new Map(r.pages.map((p) => [p.key, p]));
    const todo = batch.map((b) => ({ b, p: byKey.get(`${b.sha}.${b.ext}`) })).filter((x) => x.p && !x.p.already);
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const { b, p } = todo[next++];
        await putBlob(p.put_url, b.blob, p.content_type);
        sent++;
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  };
  const add = async (blob, { width, height, isCover = false } = {}) => {
    const sha = await sha256(blob);
    const ext = extOf(blob);
    const key = `${sha}.${ext}`;
    if (!seen.has(key)) { seen.add(key); pending.push({ blob, sha, ext }); }
    if (isCover) coverKey = key;
    else pages.push({ key, bytes: blob.size, ...(width ? { width } : {}), ...(height ? { height } : {}) });
    if (pending.length >= BATCH) await flush();
  };

  if (pdf) {
    const { pdfToImages } = await import("/shared/pdf-browser.js");
    const texts = [];
    await pdfToImages(await pdf.arrayBuffer(), {
      width: PAGE_WIDTH, quality: PAGE_QUALITY, text: true, cover: COVER_WIDTH,
      onPage: (p, n) => {
        if (n > MAX_PAGES) throw Object.assign(new Error(`한 항목은 ${MAX_PAGES}장까지입니다(이 PDF는 ${n}쪽) — PDF를 나눠 올리세요`), { code: "INVALID_INPUT" });
        onStep(`${p}/${n}쪽 그리는 중${sent ? ` · ${sent}장 올림` : ""}`);
      },
      each: async (blob, p, n, info) => {
        if (info.text) texts.push(info.text);
        await add(blob, info);
        if (info.cover) await add(info.cover, { isCover: true });
      },
    });
    pdfText = texts.join("\n\n");
  } else {
    for (let i = 0; i < images.length; i++) {
      onStep(`${i + 1}/${images.length}장 준비 중${sent ? ` · ${sent}장 올림` : ""}`);
      const pg = await imagePage(images[i], { cover: i === 0 });
      await add(pg.blob, pg);
      if (pg.cover) await add(pg.cover, { isCover: true });
    }
  }
  onStep(`올리는 중 · ${pages.length}장`);
  await flush();

  // ④ 항목 만들기
  onStep("라이브러리에 더하는 중…");
  const typed = String(meta.text || "").trim();
  const text = [typed, pdfText].filter(Boolean).join("\n\n");
  return callTool("create_library_item", {
    title: meta.title, category: meta.category || "기타", tags: meta.tags || [],
    text, text_source: typed ? "typed" : pdfText ? "pdf" : "none",
    source_name: pdf ? pdf.name : images.length === 1 ? images[0].name : `${images[0].name} 외 ${images.length - 1}장`,
    source_sha256: sourceSha,
    pages, ...(coverKey ? { cover: coverKey } : {}),
  });
}
