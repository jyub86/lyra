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
