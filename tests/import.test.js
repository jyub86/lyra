// 슬라이드 가져오기(PPT·PDF·이미지 → 이미지 슬라이드)가 저장소 어댑터에 제대로 쓰는지.
// v4.21에서 saveUpload(storage, …)로 바뀌었는데 pdf-import.js만 예전 모양으로 불러서
// 편집기 "＋추가 → 파일"과 import_pdf(라이브러리 가져오기)가 "storage.put is not a function"으로 실패했다.
// 이미지는 외부 도구(LibreOffice·poppler) 없이 같은 저장 경로를 타므로 그걸로 확인한다.
import { test, expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup } from "./_setup.js";

const { dir, reg, rt } = await setup();
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const call = (name, args) => reg.execute(name, args, reg.makeCtx({ origin: "t" }));

test("import_pdf(이미지 경로) → 이미지 슬라이드 + 저장소에 파일", async () => {
  const { service_id } = await call("create_service", { title: "가져오기", date: "2030-01-05", worship_part: "1부" });
  const path = join(dir, "page.png");
  writeFileSync(path, PNG);
  const { slide_ids } = await call("import_pdf", { service_id, path });
  expect(slide_ids.length).toBe(1);
  const { slides } = await call("get_service", { service_id });
  const url = slides[0].elements[0].url;
  expect(url).toMatch(/^\/uploads\/[0-9A-Z]+\.png$/);
  const obj = await rt.storage.get(url.slice(1));
  expect(obj.size).toBe(PNG.length);
});

test("POST /api/import(멀티파트 이미지) → 이미지 슬라이드", async () => {
  const { handleApi } = await import("../adapters/http.js");
  const { service_id } = await call("create_service", { title: "업로드 가져오기", date: "2030-01-06", worship_part: "1부" });
  const fd = new FormData();
  fd.append("file", new File([PNG], "scan.png", { type: "image/png" }));
  const url = new URL(`http://x/api/import?service_id=${service_id}`);
  const res = await handleApi(new Request(url, { method: "POST", body: fd }), url);
  const body = await res.json();
  expect(res.status).toBe(200);
  expect(body.slide_ids.length).toBe(1);
  const { slides } = await call("get_service", { service_id });
  expect(slides[0].elements[0]).toMatchObject({ type: "image", fit: "contain", x: 0, y: 0, w: 1, h: 1 });
  expect(await rt.storage.head(slides[0].elements[0].url.slice(1))).toBeTruthy();
});

// ── 클라우드 편집 경로(2단계 ②) — 브라우저가 R2에 올린 뒤 도구로 슬라이드를 만든다 ──
test("add_image_slides: 이미 올린 주소들 → 이미지 슬라이드(import_pdf와 같은 모양) · 순서·위치 지킴", async () => {
  const { service_id } = await call("create_service", { title: "이미지 장", date: "2030-01-07", worship_part: "1부" });
  await call("add_slide", { service_id });
  const urls = ["/uploads/" + "a".repeat(64) + ".webp", "/uploads/" + "b".repeat(64) + ".webp"];
  const { slide_ids } = await call("add_image_slides", { service_id, urls, position: 0 });
  expect(slide_ids.length).toBe(2);
  const { slides } = await call("get_service", { service_id });
  expect(slides.map((s) => s.elements[0]?.url)).toEqual([...urls, undefined]);
  expect(slides[0]).toMatchObject({ background: { type: "color", value: "#000000" } });
  expect(slides[0].elements[0]).toMatchObject({ type: "image", fit: "contain", x: 0, y: 0, w: 1, h: 1 });
  // 다른 출처·경로 이탈은 거절
  for (const bad of ["https://evil.example/x.png", "/uploads/../x.png", "/render-cache/x.jpg"]) {
    const e = await call("add_image_slides", { service_id, urls: [bad] }).catch((x) => x);
    expect(e.code).toBe("INVALID_INPUT");
  }
});

test("import_service url_map: 받은 쪽에서 새로 올린 주소로 바꿔 넣는다(첨부 바이트는 도구를 지나지 않는다)", async () => {
  const { service_id } = await call("create_service", { title: "원본", date: "2030-01-08", worship_part: "1부" });
  const old = "/uploads/01OLDNAME.mp4", fresh = "/uploads/" + "c".repeat(64) + ".mp4";
  await call("add_slide", { service_id, background: { type: "video", url: old }, elements: [{ type: "image", url: old, x: 0, y: 0, w: 1, h: 1 }] });
  const payload = await call("export_service", { service_id, assets: false });
  const r = await call("import_service", { payload, url_map: { [old]: fresh } });
  const got = await call("get_service", { service_id: r.service_id });
  expect(got.slides[0].background.url).toBe(fresh);
  expect(got.slides[0].elements[0].url).toBe(fresh);
  const e = await call("import_service", { payload, url_map: { [old]: "https://elsewhere/x.mp4" } }).catch((x) => x);
  expect(e.code).toBe("INVALID_INPUT");
});

test("saveUpload: 내용 주소 저장소(클라우드)면 이름 = sha256 · 같은 파일은 한 번만 쓴다", async () => {
  const { saveUpload } = await import("../core/lib/uploads.js");
  const puts = [];
  const store = new Map();
  const storage = {
    contentAddressed: true,
    async head(k) { return store.has(k) ? { size: store.get(k).length } : null; },
    async put(k, v, o) { puts.push([k, o]); store.set(k, v); },
  };
  const a = await saveUpload(storage, "사진.PNG", PNG);
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", PNG))].map((b) => b.toString(16).padStart(2, "0")).join("");
  expect(a).toEqual({ url: `/uploads/${sha}.png`, filename: "사진.PNG" });
  expect(puts).toEqual([[`uploads/${sha}.png`, { sha256: sha, name: "사진.PNG" }]]);
  await saveUpload(storage, "다른이름.png", PNG.buffer);
  expect(puts.length).toBe(1);
  expect((await saveUpload(storage, "이상한.확장자!!", PNG)).url).toBe(`/uploads/${sha}.bin`);
});
