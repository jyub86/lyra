// 올린 파일 보관함(2026-12-28 오너 요청) — 목록 · 쓰는 곳 색인 · 다시 쓰기 · 지운 파일 · 같은 파일 다시 올리기 · 역할.
// 도구는 따로 뜬 프로세스(_media-probe.js — 클라우드 도구를 실은 Registry). 합성 데이터만.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { firstSeenDay } from "../src/media-library.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const run = Bun.spawnSync(["bun", "run", new URL("./_media-probe.js", import.meta.url).pathname], { stdout: "pipe", stderr: "pipe" });
const raw = run.stdout.toString().trim().split("\n").pop();
let o = null;
try { o = JSON.parse(raw); } catch { console.error(run.stderr.toString().slice(-3000)); }
const SHA = (n) => n.toString(16).padStart(2, "0").repeat(32);
const K = { song: `${SHA(1)}.mp3`, loop: `${SHA(2)}.mp4`, oldv: `${SHA(3)}.mp4`, pic: `${SHA(4)}.webp`, gone: `${SHA(5)}.mp3`, lost: `${SHA(6)}.mp3` };

describe("올린 파일 보관함(도구)", () => {
  test("probe가 돈다", () => { expect(o).not.toBeNull(); });

  test("목록 = 영상·음원·이미지 최신순 · PPT 라이브러리 그림·지운 파일은 없다 · 읽기는 changed를 내지 않는다", () => {
    expect(o.list.keys).toEqual([K.pic, K.loop, K.song, K.lost, K.oldv]);
    expect(o.list.counts).toEqual({ video: 2, audio: 2, image: 1 });
    expect(o.list.keys).not.toContain(K.gone);
    expect(o.list_changed).toBe(0);
    expect(o.audio_only).toEqual([K.song, K.lost]);
    expect(o.video_image).toEqual([K.pic, K.loop, K.oldv]);   // 배경 고르기 = 영상·이미지
  });

  test("한 줄 = 이름 · 종류 · 크기 · 올린 날 · 올린 사람(이메일 앞) · 쓰는 예배 · 트랙 이름 · 보관", () => {
    expect(o.list.song).toMatchObject({ name: "합성 전주곡.mp3", kind: "audio", bytes: 101, uploaded_at: "2026-12-02T01:00:00Z", uploaded_by: "editor.kim",
      url: `/uploads/${K.song}`, uses: { service_count: 1, tracks: ["합성 트랙 이름"] } });
    expect(o.list.song.uses.services[0]).toMatchObject({ title: "합성 지난주 예배", date: "2026-12-20", roles: ["track"] });
    expect(o.list.loop.uses.services[0].roles).toEqual(["background"]);
    expect(o.list.song.retention.auto_delete).toBe(false);   // 지금은 자동 삭제 없음
  });

  test("이름 없는 옛 파일 = 쓰는 예배로 알아본다(해시가 아니라)", () => {
    expect(o.list.oldv).toMatchObject({ name: null, named: false, label: "합성 다음 주 예배에서 쓴 영상" });
  });

  test("찾기 = 파일 이름 · 트랙 이름 · 예배 제목", () => {
    expect(o.search_name).toEqual([K.loop]);
    expect(o.search_track).toEqual([K.song]);
    expect(o.search_service).toEqual([K.oldv]);
  });

  test("쪽 넘김(next_offset) · 주소로 묻기(지운 것은 status, 모르는 것은 missing)", () => {
    expect(o.page.items.map((i) => i.key)).toEqual([K.pic, K.loop]);
    expect(o.page.next_offset).toBe(2);
    expect(o.page2.items.map((i) => i.key)).toEqual([K.song, K.lost]);
    expect(o.by_urls.items.map((i) => [i.key, i.status])).toEqual([[K.song, "active"], [K.gone, "deleted"]]);
    expect(o.by_urls.missing).toEqual([`${SHA(99)}.mp3`]);
  });

  test("이어 세기(refresh:true) = 목록 없이 남은 수만", () => {
    expect(o.refresh_only).toEqual({ usage_pending: 0 });
  });

  test("첫 색인 = 그 예배 날짜를 마지막으로 쓴 날로(미래 예배는 오늘까지) — 옛 파일이 한꺼번에 오래된 것으로 보이지 않게", () => {
    expect(o.last_used_after_index[K.song]).toBe("2026-12-20");
    expect(o.last_used_after_index[K.loop]).toBe("2026-12-20");
    expect(o.last_used_after_index[K.oldv]).toBe(o.today);
  });

  test("색인은 바뀐 예배만 다시 훑는다(트리거) · 빼면 오늘까지 쓴 것 · 예배째 지우면 색인도 빠진다 · 예산을 넘으면 다음 호출로", () => {
    expect(o.refresh_idle).toEqual({ indexed: 0, pending: 0, slides: 0 });
    expect(o.dirty_after_edit).toEqual(expect.arrayContaining([["A", 0], ["B", 1]]));   // B만 고쳤다 → B만 다시
    expect(o.refresh_after_edit.indexed).toBe(1);
    expect(o.pic_uses.services[0].roles).toEqual(["image"]);
    expect(o.song_after_remove).toEqual({ services: 0, last: o.today });
    expect(o.after_delete_service).toEqual({ state: 1, usage: [K.loop] });
    expect(o.budget1).toMatchObject({ indexed: 1, pending: 2 });
    expect(o.budget2).toMatchObject({ indexed: 2, pending: 0 });
  });

  test("고르기(use_media) = 정말 있는 파일만 · 마지막으로 쓴 날 = 오늘 → 막 고른 파일은 정리 대상이 아니다 · 기록·방송 없음", () => {
    expect(o.use.url).toBe(`/uploads/${K.loop}`);
    expect(o.use.last).toBe(o.today);
    expect(o.due_before_pick).toBe(true);    // 28일 정책이라면 지울 차례였던 옛 파일이
    expect(o.due_after_pick).toBe(false);    // 고르자마자 빠진다
    expect(o.days_left_after_pick).toBe(28);
    expect(o.use.log).toBe(0);               // 예배 기록(edit_log)에 남지 않는다
    expect(o.use_gone).toBe("NOT_FOUND");
    expect(o.use_lost).toBe("NOT_FOUND");    // 행은 있는데 저장소에 없으면 지운 것으로 표시하고 목록에서 뺀다
    expect(o.lost_status).toBe("deleted");
    expect(o.list_after_lost).toBe(false);
    expect(o.use_bad).toBe("INVALID_INPUT");
  });

  test("편집자·관리자만 — 검토자·자동화 봇·익명은 거절 · 원격 MCP에는 없다", () => {
    expect(o.roles.reviewer).toEqual({ list: "FORBIDDEN", use: "FORBIDDEN" });
    expect(o.roles.automation).toEqual({ list: "FORBIDDEN", use: "FORBIDDEN" });
    expect(o.roles.editor).toEqual({ list: "ok", use: "ok" });
    expect(o.roles.admin).toEqual({ list: "ok", use: "ok" });
    expect(o.anon).toBe("FORBIDDEN");
    for (const r of ["reviewer", "automation", "editor", "admin"]) expect(o.remote[r]).toEqual([]);
    expect(o.remote_call).not.toBe("ok");
  });

  test("같은 파일 다시 올리기 = 새로 두지 않는다(같은 확장자 · 다른 확장자 모두) · 이름 없던 옛 파일엔 이번 이름 · 쓴 날 = 오늘", () => {
    expect(o.dup_same).toMatchObject({ already: true, key: K.loop });
    expect(o.dup_same_row).toEqual({ name: "다시 올린 루프.mp4", last_used_on: o.today });
    expect(o.dup_ext).toMatchObject({ already: true, key: K.loop, url: `/uploads/${K.loop}` });
    expect(o.r2_count).toBe(1);
    expect(o.dup_other_size.already).toBe(false);   // 크기가 다르면 같은 파일이 아니다
    expect(o.dup_mov).toEqual({ already: false, url: `/uploads/${SHA(2)}.mov` });   // 형식(Content-Type)이 다르면 짝이 아니다
  });

  test("처음 훑는 예배의 마지막 사용일 = 예배 날짜와 마지막으로 고친 날(KST) 중 늦은 쪽 · 오늘을 넘지 않음 · 틀린 날짜는 버림", () => {
    const today = "2026-12-28";
    expect(firstSeenDay({ date: "2026-11-01", updated_at: "2026-11-01T00:00:00Z" }, today)).toBe("2026-11-01");
    expect(firstSeenDay({ date: "2026-11-01", updated_at: "2026-12-27T16:00:00Z" }, today)).toBe("2026-12-28");   // 오늘 만든(되살린) 옛 날짜 예배 · KST 경계
    expect(firstSeenDay({ date: "2027-01-03", updated_at: "2026-12-20T00:00:00Z" }, today)).toBe(today);           // 미래 예배 = 오늘
    expect(firstSeenDay({ date: "2026-1-5", updated_at: "2026-12-01T00:00:00Z" }, today)).toBe("2026-12-01");      // 틀린 날짜는 안 쓴다
    expect(firstSeenDay({ date: "아무 글자", updated_at: null }, today)).toBe(today);
  });
});

describe("소스 가드", () => {
  test("표·트리거는 더하기만(IF NOT EXISTS) · 교회 DO가 싣는다 · changed 방송 안 함", () => {
    const src = read("../src/media-library.js");
    const sql = src.slice(src.indexOf("MEDIA_LIB_SQL"), src.indexOf("`;", src.indexOf("MEDIA_LIB_SQL")));
    for (const m of sql.matchAll(/CREATE (TABLE|INDEX|TRIGGER)\s+(\S+\s+\S+\s+\S+)/g)) expect(m[2]).toMatch(/^IF NOT EXISTS/);
    expect(sql).not.toMatch(/DROP|ALTER/);
    const church = read("../src/church.js");
    expect(church).toMatch(/migrateMediaLibrary\(this\.db\)/);
    expect(church).toMatch(/MEDIA_TOOL_NAMES\.has\(info\?\.tool\)/);
    expect(read("../src/cloud.tools.js")).toMatch(/import "\.\/media-library\.tools\.js"/);
    const tools = read("../src/media-library.tools.js");
    expect((tools.match(/min_role: "editor"/g) || []).length).toBe(2);   // list_media · use_media
    expect((tools.match(/min_role: "admin"/g) || []).length).toBe(1);    // media_cleanup_report(관리자만)
    expect((tools.match(/remote: false/g) || []).length).toBe(3);
  });
});

describe("쓰는 곳 색인 — PPT 라이브러리 그림은 세지 않는다(운영 CPU · 스테이징 실측 12~33ms → 줄임)", () => {
  test("라이브러리 그림(핀)은 색인 줄이 없다 · 항목을 지워 핀이 풀리면 다음에 열 때 다시 세어 나타난다", async () => {
    const { fakeDoStorage } = await import("./_fake-do.js");
    const { createDoDb, DO_SQL } = await import("../src/do-runtime.js");
    const { UPLOAD_SQL } = await import("../src/uploads.js");
    const { migrateMediaLibrary, refreshUsage } = await import("../src/media-library.js");
    const { migrateLibrary, createLibraryItem, deleteLibraryItem } = await import("../src/library.js");
    const { migrate } = await import("../../core/db/migrate.js");
    const db = createDoDb(fakeDoStorage());
    migrate(db, readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8"));
    db.exec(DO_SQL); db.exec(UPLOAD_SQL); migrateLibrary(db); migrateMediaLibrary(db);
    const keys = Array.from({ length: 5 }, (_, i) => `${SHA(200 + i)}.webp`);
    for (const k of keys) db.run("INSERT INTO media (key, kind, bytes, verified, uploaded_at) VALUES (?, 'image', 10, 'client', '2026-12-01T00:00:00Z')", k);
    const own = `${SHA(250)}.webp`;
    db.run("INSERT INTO media (key, kind, bytes, verified, uploaded_at) VALUES (?, 'image', 10, 'client', '2026-12-01T00:00:00Z')", own);
    const item = await createLibraryItem(db, { head: async () => ({ size: 10 }) }, { title: "합성 찬양", pages: keys.map((k) => ({ key: k })) });
    const now = new Date().toISOString();
    db.run("INSERT INTO services (id, title, date, worship_part, theme_id, created_at, updated_at) VALUES ('S1','합성 예배','2026-12-20','1부','dark-blue',?,?)", now, now);
    keys.forEach((k, i) => db.run("INSERT INTO slides (id, service_id, position, background, elements) VALUES (?, 'S1', ?, ?, '[]')", `s${i}`, i, JSON.stringify({ type: "image", url: `/uploads/${k}` })));
    db.run("INSERT INTO slides (id, service_id, position, background, elements) VALUES ('s9', 'S1', 9, NULL, ?)", JSON.stringify([{ type: "image", url: `/uploads/${own}` }]));
    refreshUsage(db);
    expect(db.all("SELECT key FROM media_usage").map((r) => r.key)).toEqual([own]);
    deleteLibraryItem(db, { item_id: item.item.id });
    expect(db.get("SELECT dirty FROM media_usage_state WHERE service_id = 'S1'").dirty).toBe(1);
    refreshUsage(db);
    expect(db.all("SELECT key FROM media_usage ORDER BY key").map((r) => r.key).sort()).toEqual([...keys, own].sort());
  });
});
