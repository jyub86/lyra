// 콘텐츠(성경·찬송가·교독문) 등록 상태 — content_status · register_content · check_environment(v0.1.9).
// 합성 원본만 쓴다(실제 성경·찬송 글자 없음). 원본 폴더는 테스트용 임시 data/source.
import { test, expect, describe } from "bun:test";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setup, rejects } from "./_setup.js";

const { dir, rt, reg } = await setup();
const { openBunDb } = await import("../core/db/index.js");
const { registerContent, contentStatus } = await import("../core/db/seed/index.js");
const { setRuntime } = await import("../core/runtime/index.js");

const user = (role) => ({ kind: "user", id: "u@example.org", role, via: "http", client: null });
const call = (actor, name, args = {}) => reg.execute(name, args, reg.makeCtx({ actor }));

// 합성 원본 — 윈도우에서 흔한 인코딩(UTF-8 BOM · UTF-16 LE)을 일부러 섞는다.
const HYMNS = [{ number: 901, title: "합성 찬송", verses: [{ no: 1, lines: ["합성 가사 1", "합성 가사 2"] }], body: "합성 가사 1\n(후렴) 합성 후렴" }];
const READINGS = [{ number: 901, title: "합성 교독", segments: [{ order: 0, role: "leader", text: "합성 인도" }, { order: 1, role: "congregation", text: "합성 회중" }] }];
const utf16le = (s) => { const b = new Uint8Array(2 + s.length * 2); b[0] = 0xff; b[1] = 0xfe; for (let i = 0; i < s.length; i++) { b[2 + i * 2] = s.charCodeAt(i) & 0xff; b[3 + i * 2] = s.charCodeAt(i) >> 8; } return b; };

describe("도구 메타데이터", () => {
  test("content_status = 읽기(설치판 전용), register_content = 관리(설치판 전용)", () => {
    expect(reg.get("content_status")).toMatchObject({ access: "read", read: true, local: true, title: "콘텐츠 등록 상태 보기" });
    expect(reg.get("register_content")).toMatchObject({ access: "admin", read: false, local: true });
    expect(reg.get("check_environment")).toMatchObject({ access: "local", read: true });
    expect(reg.get("check_environment").description).toContain("ffmpeg");
    expect(reg.get("check_environment").description).toContain("콘텐츠");
  });

  test("역할·읽기 전용: 상태 보기는 검토자도, 등록은 관리자만, 읽기 전용이면 등록 거절", async () => {
    expect((await call(user("reviewer"), "content_status")).items.length).toBe(4);
    expect((await rejects(call(user("editor"), "register_content", { files: ["none.json"] }))).code).toBe("FORBIDDEN");
    setRuntime({ ...rt, readonly: true, db: rt.db });
    try {
      expect((await rejects(call(null, "register_content", { files: ["none.json"] }))).code).toBe("READONLY");
      expect((await call(null, "content_status")).items.length).toBe(4);
    } finally {
      setRuntime(rt);
    }
  });
});

describe("등록·상태 (새 DB + 합성 원본)", () => {
  test("없음 → 인코딩이 달라도 등록 · 깨진 파일은 failed와 이유 · 표 없음과 0건을 가른다", () => {
    const db = openBunDb(join(dir, "content-test.db"));
    const src = contentStatus(db).source_dir;
    mkdirSync(src, { recursive: true });
    const files = ["bible.json", "hymns.json", "readings.json", "songs.json"].map((f) => join(src, f));
    try {
      // 1) 원본이 하나도 없다 — 모두 no-file, 찬양 가사만 optional
      let st = contentStatus(db);
      expect(st.items.map((i) => [i.file, i.state, i.rows, i.optional])).toEqual([
        ["bible.json", "no-file", 0, false], ["hymns.json", "no-file", 0, false],
        ["readings.json", "no-file", 0, false], ["songs.json", "no-file", 0, true],
      ]);

      // 2) 원본을 넣었지만 아직 등록 전 → pending
      writeFileSync(files[1], "﻿" + JSON.stringify(HYMNS));   // UTF-8 BOM
      writeFileSync(files[2], utf16le(JSON.stringify(READINGS)));    // UTF-16 LE + BOM
      writeFileSync(files[0], "{ 깨진 json");
      expect(contentStatus(db).items.find((i) => i.file === "hymns.json").state).toBe("pending");

      // 3) 지금 등록 — 찬송·교독문은 등록, 성경은 실패 이유를 남긴다
      const res = registerContent(db);
      const by = Object.fromEntries(res.map((r) => [r.file, r]));
      expect(by["hymns.json"]).toMatchObject({ state: "ok", rows: 1, imported: { hymns: 1, verses: 1, refrains: 1 } });
      expect(by["readings.json"]).toMatchObject({ state: "ok", rows: 1, imported: { readings: 1, segments: 2 } });
      expect(by["bible.json"].state).toBe("failed");
      expect(by["bible.json"].error).toBeTruthy();
      st = contentStatus(db);
      expect(st.items.map((i) => i.state)).toEqual(["failed", "ok", "ok", "no-file"]);
      expect(st.items[0].error).toBe(by["bible.json"].error);

      // 4) 이미 있으면 건너뛰고, force면 다시 읽는다
      expect(registerContent(db, { files: ["hymns.json"] })[0]).toMatchObject({ state: "ok", skipped: true });
      expect(registerContent(db, { files: ["hymns.json"], force: true })[0].imported).toEqual({ hymns: 1, verses: 1, refrains: 1 });

      // 5) 표가 없는 것(null)은 0건과 다르게 보인다
      db.exec("DROP TABLE IF EXISTS songs_fts; DROP TABLE song_pages; DROP TABLE songs;");
      expect(contentStatus(db).items.find((i) => i.file === "songs.json")).toMatchObject({ state: "no-table", rows: 0 });
    } finally {
      db.close();
      for (const f of files) rmSync(f, { force: true });
      rmSync(join(dir, "content-test.db"), { force: true });
    }
  });
});
