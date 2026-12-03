// HTTP 어댑터 (UI 전용 얇은 래퍼) — design §13.
// POST /api/tools/:name (write), GET /api/tools/:name (read tools only),
// GET /api/tools (list). All routes funnel through registry.execute — same path
// as CLI/MCP, no per-tool routing.
//
// 이 파일은 **설치판(Bun) 서버의** HTTP 어댑터다. 멀티파트 특례 중 가져오기·내보내기 일부는
// 네이티브 도우미(LibreOffice·poppler·크롬)를 부르므로 로컬 전용이다(아래 표시).
import { loadTools, schemas, get, execute, makeCtx } from "../core/tools/registry.js";
import { localActor } from "../core/tools/access.js";
import { saveUpload } from "../core/lib/uploads.js";
import { fileToSlides } from "../core/lib/pdf-import.js";
import { extractRefsFromPdf } from "../core/lib/pdf-refs.js";
import { insertSlides } from "../core/tools/slide.tools.js";

// 도구 오류 → HTTP 상태. CONFLICT(낡은 base_rev)는 409로, 편집기가 다시 불러오고 안내한다.
const STATUS = { INVALID_INPUT: 400, FORBIDDEN: 403, READONLY: 403, CONFLICT: 409, LOCAL_ONLY: 501 };
function errorJson(e, fallback = 500) {
  return json({ error: e.message, code: e.code, errors: e.errors, conflict: e.conflict }, STATUS[e.code] || fallback);
}

// 저장소 객체(get 결과)를 내려받기 응답으로. 본문은 스트리밍(통째로 메모리에 들지 않는다).
function download(obj, contentType, filename, fallbackName, extra = {}) {
  return new Response(obj.body, {
    headers: {
      "content-type": contentType,
      "content-length": String(obj.size),
      // 한글 파일명은 RFC 5987 형식으로 넘긴다(브라우저가 그대로 저장하게).
      "content-disposition": `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      ...extra,
    },
  });
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// Query params are strings; try JSON for each (numbers/booleans), else keep string.
function parseQuery(params) {
  const out = {};
  for (const [k, v] of params) {
    try { out[k] = JSON.parse(v); } catch { out[k] = v; }
  }
  return out;
}

export async function handleApi(req, url) {
  if (!url.pathname.startsWith("/api/")) return null;
  await loadTools();

  // 변경을 일으킨 탭(클라이언트) id. "내용 바뀜" 알림에 실어보내 그 탭만 다시 안 불러오게 한다.
  // 같은 값이 updated_by(actor)가 된다 — 아직 사용자 계정이 없어서 "어느 탭이 고쳤나"가 최선이다.
  // (클라우드에서는 Access 이메일이 actor가 된다)
  const origin = req.headers.get("x-lyra-client") || null;
  const actor = localActor(origin ? `tab:${origin}` : "http", "http");
  const ctx = () => makeCtx({ origin, actor });
  // 아래 멀티파트 특례 중 쓰기는 execute()를 거치지 않는 곳이 있다 — 읽기 전용 모드를 여기서도 지킨다.
  const readonlyRefusal = () => (ctx().readonly
    ? json({ error: "읽기 전용 모드(LYRA_READONLY)라 쓸 수 없습니다", code: "READONLY" }, 403) : null);

  if (url.pathname === "/api/tools" && req.method === "GET") {
    return json(schemas());
  }

  // Thin UI convenience: multipart file upload (avoids base64 through JSON).
  if (url.pathname === "/api/upload" && req.method === "POST") {
    const ro = readonlyRefusal(); if (ro) return ro;
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") return json({ error: "no file" }, 400);
    return json(await saveUpload(ctx().storage, file.name, file));
  }

  // Import existing slides: PDF (per page) or image → image-element slides.
  // 로컬 전용: LibreOffice·poppler·cwebp로 페이지를 이미지로 굽는다.
  if (url.pathname === "/api/import" && req.method === "POST") {
    const ro = readonlyRefusal(); if (ro) return ro;
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const serviceId = url.searchParams.get("service_id") || form?.get("service_id");
    if (!file || typeof file === "string") return json({ error: "no file" }, 400);
    if (!serviceId) return json({ error: "service_id required" }, 400);
    // position 지정 시 그 위치부터 순서대로 삽입(선택 슬라이드 아래로), 생략 시 맨 끝.
    const posRaw = url.searchParams.get("position");
    let position = posRaw != null && posRaw !== "" ? Number(posRaw) : undefined;
    try {
      const c = ctx();
      if (!c.db.query("SELECT id FROM services WHERE id = ?").get(serviceId)) return json({ error: `unknown service: ${serviceId}` }, 404);
      const slides = await fileToSlides(file.name, await file.arrayBuffer());
      // 페이지별 add_slide 반복 대신 한 트랜잭션으로 일괄 삽입 + "changed" 이벤트 1회
      // (발표 화면이 매 페이지마다 전체를 다시 불러오는 것 방지).
      const slide_ids = insertSlides(c.db, serviceId, slides, position, c.actor);
      c.events.publish("changed", { tool: "import_pdf", origin });
      return json({ slide_ids });
    } catch (e) {
      return json({ error: e.message }, 500);
    }
  }

  // 예배 순서 가져오기(멀티파트). 큰 JSON(이미지 base64 포함, 수백 MB)을 클라이언트가
  // 파싱/재직렬화하지 않고 파일 그대로 전송 → 서버가 한 번만 파싱해 import_service 호출.
  if (url.pathname === "/api/import-service" && req.method === "POST") {
    const ro = readonlyRefusal(); if (ro) return ro;
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    const title = form?.get("title") || undefined;
    if (!file || typeof file === "string") return json({ error: "no file" }, 400);
    try {
      // .lyra 패키지(zip)와 예전 JSON을 모두 받는다 — 매직바이트로 알아서 갈린다.
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { importPackageBytes } = await import("../core/tools/package.tools.js");
      return json(await importPackageBytes(bytes, title ? String(title) : undefined, ctx()));
    } catch (e) {
      return json({ error: e.message }, 500);
    }
  }

  // 주보 PDF에서 빨강 성구 추출(멀티파트, 로컬 전용: pdf.js Node 폴리필). 슬라이드는 만들지 않고 참조만 반환 →
  // UI에서 검토 후 add_bible_ref_slides로 추가.
  if (url.pathname === "/api/bible-refs/extract" && req.method === "POST") {
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") return json({ error: "no file" }, 400);
    try {
      return json(await extractRefsFromPdf(new Uint8Array(await file.arrayBuffer())));
    } catch (e) {
      return json({ error: e.message }, 500);
    }
  }

  // 슬라이드 → 이미지 내보내기 후 zip 하나로 내려준다(로컬 전용: 헤드리스 크롬). 파일 수백 개를 브라우저가
  // 한 장씩 받는 것보다 낫고, 폴더 경로를 클라이언트에 노출하지 않아도 된다.
  if (url.pathname === "/api/export/images" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    try {
      const c = ctx();
      const res = await execute("export_slide_images", body, c);
      const { zipSync } = await import("fflate");
      const files = {};
      for (const f of res.files) {
        const obj = await c.storage.get(`${res.key}${f}`);
        if (!obj) return json({ error: `내보낸 파일을 찾지 못했습니다: ${f}` }, 500);
        files[f] = await obj.bytes();
      }
      const zip = zipSync(files, { level: 0 });   // 이미 압축된 WebP/PNG → 재압축 안 함(빠름)
      const name = res.key.replace(/\/+$/, "").split("/").pop() + ".zip";
      return new Response(zip, {
        headers: {
          "content-type": "application/zip",
          // 한글 파일명은 RFC 5987 형식으로 넘긴다(브라우저가 그대로 저장하게).
          "content-disposition": `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(name)}`,
          "x-lyra-count": String(res.count),
          "x-lyra-method": res.method,
        },
      });
    } catch (e) {
      return json({ error: e.message }, 500);
    }
  }

  // 슬라이드 → 리뷰용 PDF 한 파일. 굽고 나서 **스트리밍**으로 내려준다
  // (수십 MB를 브라우저가 메모리에 들지 않게 — 패키지 내보내기와 같은 이유).
  if (url.pathname === "/api/export/pdf" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    try {
      const c = ctx();
      const res = await execute("export_review_pdf", body, c);
      const obj = await c.storage.get(res.key);
      if (!obj) return json({ error: "내보낸 파일을 찾지 못했습니다" }, 500);
      return download(obj, "application/pdf", res.filename, "review.pdf", { "x-lyra-pages": String(res.pages) });
    } catch (e) {
      return errorJson(e);
    }
  }

  // 예배 → .lyra 패키지. 서버가 파일로 굽고 그 파일을 **스트리밍**으로 내려준다.
  // (JSON+base64는 브라우저가 수백 MB 문자열을 메모리에 들어야 해서 큰 예배에서 실패했다)
  if (url.pathname === "/api/export/package" && req.method === "POST") {
    const body = await req.json().catch(() => ({}));
    try {
      const c = ctx();
      const res = await execute("export_service_package", body, c);
      const obj = await c.storage.get(res.key);
      if (!obj) return json({ error: "내보낸 파일을 찾지 못했습니다" }, 500);
      return download(obj, "application/zip", res.filename, "service.lyra", {
        "x-lyra-assets": `${res.assets}/${res.assets_total}`,
        "x-lyra-slides": String(res.slides),
      });
    } catch (e) {
      return errorJson(e);
    }
  }

  const m = url.pathname.match(/^\/api\/tools\/([A-Za-z0-9_]+)$/);
  if (!m) return json({ error: "not found" }, 404);

  const name = m[1];
  const tool = get(name);
  if (!tool) return json({ error: `unknown tool: ${name}` }, 404);

  let args = {};
  if (req.method === "GET") {
    if (!tool.read) return json({ error: `${name} is a write tool; use POST` }, 405);
    args = parseQuery(url.searchParams);
  } else if (req.method === "POST") {
    args = await req.json().catch(() => ({}));
  } else {
    return json({ error: "method not allowed" }, 405);
  }

  try {
    return json(await execute(name, args, ctx()));
  } catch (e) {
    return errorJson(e);
  }
}
