// 내보내기 — Worker 쪽(설계 3.5 · 8.1). DO는 판단·목록(exports-do.js), Worker는 바이트를 흘린다.
//   .lyra  : DO 매니페스트 → zip 헤더 + R2 본문을 그대로 이어서(FixedLengthStream, 통째 버퍼링 없음)
//   PDF    : DO가 준 1회용 토큰을 실어 Browser Run(바인딩 quickAction "pdf")이 /export 화면을 굽는다
// 이미지 내보내기는 브라우저가 이 PDF를 pdf.js로 쪼갠다(poppler 없이 — client/shared/pdf-browser.js).
import { planZip, writeZip, crc32 } from "./zip-stream.js";

const enc = new TextEncoder();
const LOCALHOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

// 한글 파일명은 RFC 5987 형식으로(설치판 adapters/http.js와 같은 모양).
const disposition = (filename, fallback) => `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;

/** .lyra 스트리밍 응답 — manifest는 exports-do.js packageManifest의 결과 */
export function streamPackage(manifest, bucket, waitUntil, now = new Date()) {
  const meta = enc.encode(manifest.service_json);
  const entries = [
    { name: "service.json", size: meta.length, crc32: crc32(meta), data: meta },
    ...manifest.entries.map((e) => ({
      name: e.name, size: e.size, crc32: e.crc32,
      open: async () => (await bucket.get(e.r2_key))?.body ?? null,
    })),
  ];
  const plan = planZip(entries, now);
  // FixedLengthStream(Workers) — 길이를 알려 주면 content-length가 붙고 본문을 JS 없이 잇는다.
  const { readable, writable } = typeof FixedLengthStream === "function" ? new FixedLengthStream(plan.total) : new TransformStream();
  const pump = writeZip(plan, writable).catch((e) => console.error(`package stream failed: ${e.message}`));
  waitUntil?.(pump);
  return new Response(readable, {
    headers: {
      "content-type": "application/zip",
      "content-length": String(plan.total),
      "content-disposition": disposition(manifest.filename, "service.lyra"),
      "x-lyra-assets": `${manifest.assets}/${manifest.assets_total}`,
      "x-lyra-slides": String(manifest.slides),
      "cache-control": "no-store",
    },
  });
}

// Browser Run이 우리 화면을 열 때 붙일 헤더. 배포판 = 내보내기 전용 Access 서비스 토큰,
// wrangler dev = 개발용 우회 헤더(localhost일 때만 Worker가 받아 준다).
export function renderHeaders(env, origin, token) {
  const host = new URL(origin).hostname;
  const h = { "x-lyra-export-token": token };
  if (env.LYRA_DEV_AUTH_BYPASS === "1" && LOCALHOSTS.has(host)) {
    h["x-lyra-dev-bot"] = env.LYRA_EXPORT_CLIENT_ID || "export-render";
    return h;
  }
  if (!env.LYRA_EXPORT_CLIENT_ID || !env.LYRA_EXPORT_CLIENT_SECRET) return null;
  h["CF-Access-Client-Id"] = env.LYRA_EXPORT_CLIENT_ID;
  h["CF-Access-Client-Secret"] = env.LYRA_EXPORT_CLIENT_SECRET;
  return h;
}

export function exportPageUrl(origin, { service_id, slide_ids, include_hidden, numbers = true }) {
  const u = new URL("/export/", origin);
  u.searchParams.set("service_id", service_id);
  if (Array.isArray(slide_ids) && slide_ids.length) u.searchParams.set("ids", slide_ids.join(","));
  if (include_hidden) u.searchParams.set("hidden", "1");
  if (numbers) u.searchParams.set("numbers", "1");
  return u.toString();
}

/**
 * PDF 굽기. askDo(path, body) = DO 내부 호출(신원 그대로). 결과는 PDF 스트림 그대로.
 */
export async function exportPdf({ request, env, origin, askDo, waitUntil }) {
  if (!env.BROWSER?.quickAction) return json({ error: "PDF 내보내기(Browser Run)가 설정되지 않았습니다 — wrangler.jsonc의 browser 바인딩", code: "NOT_CONFIGURED" }, 501);
  const body = await request.json().catch(() => ({}));
  if (!body.service_id) return json({ error: "service_id가 필요합니다", code: "INVALID_INPUT" }, 400);
  const t = await askDo("/api/_export/pdf-token", { service_id: body.service_id });
  if (!t.ok) return t.res;
  const { token, filename } = t.body;
  const headers = renderHeaders(env, origin, token);
  if (!headers) {
    waitUntil?.(askDo("/api/_export/done", { token }));
    return json({ error: "PDF 내보내기용 서비스 토큰(LYRA_EXPORT_CLIENT_ID·LYRA_EXPORT_CLIENT_SECRET)이 없습니다", code: "NOT_CONFIGURED" }, 501);
  }
  const started = Date.now();
  let res;
  try {
    res = await env.BROWSER.quickAction("pdf", {
      url: exportPageUrl(origin, body),
      setExtraHTTPHeaders: headers,
      viewport: { width: 1920, height: 1080 },
      gotoOptions: { waitUntil: "domcontentloaded", timeout: 60000 },
      // export.js가 글꼴·이미지를 다 그린 뒤 붙이는 표시(설치판 크롬 경로와 같은 신호)
      waitForSelector: { selector: "html[data-ready='1']", timeout: 60000 },
      pdfOptions: { printBackground: true, preferCSSPageSize: true, timeout: 120000 },
    });
  } catch (e) {
    res = json({ error: e.message }, 502);
  } finally {
    waitUntil?.(askDo("/api/_export/done", { token }));
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const code = res.status === 429 ? "BROWSER_LIMIT" : "EXPORT_FAILED";
    const msg = res.status === 429
      ? "오늘 PDF 굽기 한도(무료 플랜 하루 10분)를 다 썼거나 너무 자주 눌렀습니다. 잠시 뒤(또는 내일 09:00 이후) 다시 해 주세요."
      : `PDF를 굽지 못했습니다(${res.status})`;
    return json({ error: msg, code, detail: detail.slice(0, 500) }, res.status === 429 ? 429 : 502);
  }
  return new Response(res.body, {
    headers: {
      "content-type": "application/pdf",
      ...(res.headers.get("content-length") ? { "content-length": res.headers.get("content-length") } : {}),
      "content-disposition": disposition(filename, "review.pdf"),
      "x-lyra-browser-ms": res.headers.get("x-browser-ms-used") || "",
      "x-lyra-elapsed-ms": String(Date.now() - started),
      "cache-control": "no-store",
    },
  });
}
