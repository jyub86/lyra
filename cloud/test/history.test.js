// 바꾼 기록 · 되돌리기(2026-12-18 오너 결정 C안) — 요약 함수(순수) · 도구(따로 뜬 프로세스) · 소스 가드. 합성 데이터만.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { summarizeEdit, describeElements, diffElements, editKind, QUOTE } from "../src/edit-summary.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const txt = (t, extra = {}) => ({ type: "text", text: t, x: 0.1, y: 0.1, w: 0.5, h: 0.2, size: 4, color: "#fff", ...extra });

describe("요약 함수(순수)", () => {
  test("글자 · 위치 · 색 · 요소 더함/지움을 가른다", () => {
    expect(describeElements([txt("A")], [txt("B")])).toMatchObject({ cat: "text", summary: "글자 고침", quote: ["A", "B"], detail: "“A” → “B”" });
    expect(describeElements([txt("A")], [txt("A", { x: 0.3 })])).toMatchObject({ cat: "move", summary: "위치·크기 바꿈" });
    expect(describeElements([txt("A")], [txt("A", { color: "#000", font: "X" })])).toMatchObject({ cat: "style", summary: "색·글꼴 바꿈", detail: "색 · 글꼴" });
    // 영상 재생 구간만 바꾼 저장은 "재생 구간 바꿈"(색·글꼴이 아니다)
    const vid = (o = {}) => ({ type: "video", url: "/uploads/v.mp4", x: 0, y: 0, w: 1, h: 1, ...o });
    expect(describeElements([vid()], [vid({ play_start: 3, play_end: 5 })])).toMatchObject({ cat: "range", summary: "재생 구간 바꿈" });
    expect(summarizeEdit({ tool: "update_elements", args: { patch: { play_start: 3, play_end: null } }, result: { changed: 2 } }).detail).toBe("재생 구간");
    expect(describeElements([txt("A")], [txt("A"), { type: "image", url: "/uploads/a.webp" }])).toMatchObject({ cat: "add-el", detail: "더함: 그림" });
    expect(describeElements([txt("A"), txt("B")], [txt("A")])).toMatchObject({ cat: "rm-el", summary: "요소 지움" });
    expect(describeElements([txt("A")], [txt("B", { y: 0.5 })])).toMatchObject({ cat: "text+move", summary: "글자 고침 · 위치·크기 바꿈" });
    expect(describeElements([txt("A")], [txt("A")]).cat).toBe("same");
  });

  test("인라인 편집의 html도 글자로 본다 · 같은 글을 굵게 하면 서식", () => {
    expect(describeElements([txt("가나")], [{ ...txt("가나"), html: "<div>가나다</div>" }]).quote).toEqual(["가나", "가나다"]);
    expect(diffElements([txt("가나")], [{ ...txt("가나"), html: "<b>가나</b>" }]).style.has("서식")).toBe(true);
  });

  test(`따온 글은 ${QUOTE}자까지 · 설명은 120자까지`, () => {
    const long = "가".repeat(80);
    const d = describeElements([txt(long)], [txt(long + "나")]);
    expect(d.quote[0].length).toBe(QUOTE);
    expect(d.quote[0].endsWith("…")).toBe(true);
    expect(d.detail.length).toBeLessThanOrEqual(120);
  });

  test("도구별 글 · 지운 장 제목 · 모르는 도구는 이름 그대로", () => {
    const before = new Map([["s1", { id: "s1", elements: [txt("합성 광고 넷", { size: 6 })] }], ["s2", { id: "s2", elements: [] }]]);
    expect(summarizeEdit({ tool: "remove_slide", args: { slide_ids: ["s1", "s2"] }, before })).toMatchObject({ cat: "delete", summary: "장 지움 2장", detail: "“합성 광고 넷” 외 1장" });
    expect(summarizeEdit({ tool: "set_slide_hidden", args: { slide_ids: ["a", "b", "c"], hidden: true } })).toMatchObject({ cat: "hide", summary: "발표에서 숨김 3장" });
    expect(summarizeEdit({ tool: "set_slide_background", args: { slide_ids: ["a", "b"], background: { type: "video" } } })).toMatchObject({ summary: "배경 바꿈 2장", detail: "영상" });
    expect(summarizeEdit({ tool: "update_elements", args: { patch: { color: "#f00", x: 0.2 } }, result: { changed: 4 } })).toMatchObject({ summary: "같은 요소 함께 고침 4장", detail: "색 · 위치" });
    expect(summarizeEdit({ tool: "set_service_transition", args: { transition: "fade" } })).toMatchObject({ summary: "전환 효과 바꿈", detail: "페이드" });
    expect(summarizeEdit({ tool: "build_weekly_service" }).summary).toBe("주보로 이번 주 예배 만듦");
    expect(summarizeEdit({ tool: "new_tool", title: "새 도구" })).toMatchObject({ cat: "new_tool", summary: "새 도구" });
  });

  test("누가: 사람 · AI(원격 MCP) · 자동화(서비스 토큰)", () => {
    expect(editKind({ kind: "user", via: "http" })).toBe("person");
    expect(editKind({ kind: "user", via: "mcp", client: "claude-ai" })).toBe("ai");
    expect(editKind({ kind: "bot", id: "bot:weekly-bulletin", via: "mcp" })).toBe("auto");
  });
});

describe("도구(따로 뜬 프로세스)", () => {
  const run = Bun.spawnSync(["bun", "run", new URL("./_history-probe.js", import.meta.url).pathname], { stdout: "pipe", stderr: "pipe" });
  const out = JSON.parse(String(run.stdout).trim().split("\n").pop() || "{}");

  test("쓰기마다 한 줄 — 사람 · 장 id · 받은 rev · 따온 글 · 안에서 부른 도구는 한 줄", () => {
    if (run.exitCode !== 0) console.error(String(run.stderr));
    expect(run.exitCode).toBe(0);
    expect(out.create).toMatchObject({ tool: "create_service", summary: "예배 만듦", kind: "person", actor: "editor.kim@example.org" });
    expect(out.add).toMatchObject({ cat: "add", count: 1 });
    expect(out.text).toMatchObject({ summary: "글자 고침", quote: ["합성 가사 4째 줄", "합성 가사 넷째 줄 고침"] });
    expect(Object.values(out.text.revs)).toEqual([2]);
    expect(out.move.summary).toBe("위치·크기 바꿈");
    expect(out.style.summary).toBe("색·글꼴 바꿈");
    expect(out.addel.summary).toBe("요소 더함");
    expect(out.same_saved_row).toBe(0);
    expect(out.hide).toMatchObject({ summary: "발표에서 숨김 2장", count: 2 });
    expect(out.nested.rows).toEqual(["add_announcement_slide"]);
    expect(out.ai).toMatchObject({ kind: "ai", client: "claude-ai" });
    expect(out.auto).toMatchObject({ kind: "auto", actor: "bot:weekly-bulletin" });
  });

  test("장의 예전 판: rev마다 하나(트리거 — 같은 문장 안)", () => {
    expect(out.versions_A).toEqual([1, 2, 3, 4, 5]);
    expect(out.rev_A).toBe(6);
    expect(out.versions).toEqual({ after: "합성 가사 넷째 줄 고침", before: "합성 가사 4째 줄", cur: 6 });
  });

  test("권한: 편집자·관리자만 · 검토자·자동화 봇은 FORBIDDEN · 원격 MCP 목록에 없다 · 읽기는 changed 없음", () => {
    expect(out.read).toEqual({ editor: "ok", admin: "ok", reviewer: "FORBIDDEN", automation: "FORBIDDEN", reviewer_versions: "FORBIDDEN",
      reviewer_restore: "FORBIDDEN", reviewer_undelete: "FORBIDDEN", reviewer_snapshot: "FORBIDDEN", automation_restore: "FORBIDDEN" });
    expect(out.remote_listed).toEqual({ reviewer: [], automation: [], editor: [], admin: [] });
    expect(out.editor_listed.length).toBe(5);
    expect(out.reviewer_listed).toEqual([]);
    expect(out.read_changed).toBe(0);
  });

  test("목록: 100줄씩 더 보기 · 이 장만 · 사람 / AI·자동화", () => {
    expect(out.paging).toEqual({ n1: 5, n2: 5, ordered: true });
    expect(out.only_A).toEqual(["요소 더함", "색·글꼴 바꿈", "위치·크기 바꿈", "글자 고침", "장 더함"]);
    expect(out.machine.sort()).toEqual(["ai", "auto"]);
    expect(out.person_has_machine).toBe(false);
  });

  test("이 때로 되돌리기: 낡은 rev는 거절(분명한 글) · 되돌리면 한 줄 · 되돌리기도 되돌린다", () => {
    expect(out.conflict).toBe("CONFLICT");
    expect(out.conflict_msg).toMatch(/그 사이 editor\.kim님이 이 장을 고쳤습니다/);
    expect(out.restore).toMatchObject({ rev: 7, text: "합성 가사 4째 줄", els: 1, changed: ["restore_slide_version"] });
    expect(out.restore.row).toMatchObject({ tool: "restore_slide_version", summary: "이 때로 되돌림", detail: "오후 12:00 · 이 고침 전" });
    expect(out.restore_undo).toEqual({ rev: 8, els: 2 });
    expect(out.same_rev).toBe("INVALID_INPUT");
  });

  test("지운 장: 판에 자리까지 · 되살리면 원래 자리 · 같은 내용 · 두 번은 없음", () => {
    expect(out.del).toMatchObject({ summary: "장 지움 2장", detail: "“합성 가사 2째 줄” 외 1장" });
    expect(Object.values(out.del.revs)).toEqual([null, null]);
    expect(out.del_versions).toEqual([[1, 1], [2, 2]]);
    expect(out.undelete).toMatchObject({ restored: 2, text: "합성 가사 2째 줄" });
    // 위에 한 장이 더해진 뒤에도 원래 앞 장(ids[0]) 바로 뒤로 — 예전 번호(1, 2)가 아니라
    expect(out.undelete.pos).toEqual([out.undelete.prev_pos + 1, out.undelete.prev_pos + 2]);
    expect(out.undelete.order_kept).toBe(true);
    expect(out.undelete.row.summary).toBe("지운 장 되살림 2장");
    expect(out.undelete_again).toBe("NOT_FOUND");
  });

  test("되살리기 자리 = 지울 때 앞 장 뒤 → 뒤 장 앞 → 예전 번호(위에 장이 더해져도 · 이웃도 지웠어도 · 한 번에 지운 묶음)", () => {
    const n = out.neighbours;
    expect(n.prev_next).toEqual([4, 6]);                                              // 트리거가 앞·뒤 장 id를 남긴다
    expect(n.added_above).toBe("new new new s0 s1 s2 s3 s4 s5 s6 s7 s8 s9");          // 위에 셋 더해도 s4 뒤
    expect(n.neighbour_gone).toBe("new s0 s1 s2 s3 s5 s6 s7 s8 s9");                 // 앞 장(s4)도 지움 → 뒤 장(s6) 앞
    expect(n.neighbour_back).toBe("new s0 s1 s2 s3 s4 s5 s6 s7 s8 s9");               // 그 뒤 s4도 되살리면 제자리
    expect(n.both_together).toBe("s0 s1 s2 s3 s4 s5 s6 s7 s8 s9");
    expect(n.both_gone).toBe("new new s0 s1 s2 s5 s3 s7 s8 s9");                       // 앞·뒤 둘 다 없음 → 예전 번호 5
    expect(n.batch_one).toBe("new s0 s1 s2 s5 s6 s7 s8 s9");                          // 묶음 중 하나만
    expect(n.batch_rest).toBe("new s0 s1 s2 s3 s4 s5 s6 s7 s8 s9");
    expect(n.batch_all).toBe("s0 s1 s2 s3 s4 s5 s6 s7");                               // 고른 순서와 무관
    expect(n.edges).toBe("s0 s1 s2 s3 s4 new");
  });

  test("하루 첫 저장의 스냅샷은 SQL만(첨부 40개에도 R2 HEAD 0) · 동시에 온 두 첫 저장도 스냅샷 하나", () => {
    expect(out.snap_heads).toEqual({ heads: 0, snaps: 1, refs: 40, slides: 40 });
    expect(out.snap_race).toBe(1);
  });

  test("스냅샷 읽기: 자동 스냅샷은 편집자·관리자만 · 자동화 봇은 Base 등 그 밖의 것만 · 검토자는 못 부른다(원격 MCP 목록에도 없다)", () => {
    const r = out.snap_read;
    expect(r.editor).toEqual({ auto: 14, other: 30 });
    expect(r.admin).toEqual({ auto: 14, other: 30 });
    expect(r.editor_mcp).toEqual({ auto: 14, other: 30 });
    expect(r.automation).toEqual({ auto: 0, other: 30 });
    expect(r.automation_mcp).toEqual({ auto: 0, other: 30 });
    expect(r.automation_all).toBe(0);
    expect(r.automation_auto_one).toContain("unknown snapshot");
    expect(r.automation_base_one).toBe("build_weekly_service 2030-w0");
    expect(r.reviewer).toBe("FORBIDDEN");
    expect(r.reviewer_one).toBe("FORBIDDEN");
    expect(r.remote).toEqual({ reviewer: false, automation: true, editor: true });
  });

  test("예전 DO(앞·뒤 열 없던 첫 판)에 올려도 비파괴로 열·트리거를 바꾸고, 예전 Worker의 IF NOT EXISTS가 되돌리지 않는다", () => {
    expect(out.old_do).toEqual({ cols: true, old_row: { prev_id: null }, new_row: { prev_id: "o1", next_id: null },
      triggers: ["slide_versions_on_delete", "slide_versions_on_update"], trigger_kept: true });
  });

  test("자동 스냅샷: 하루 첫 고침 전 한 번 · 10장 이상 지우기 전 · 새 예배로 되살리기(지금 예배는 그대로)", () => {
    expect(out.daily_snaps_after_adds).toBe(1);
    expect(out.daily_snaps).toBe(1);
    expect(out.daily_snaps_next_day).toBe(2);
    // 20일 동안 날마다 고쳐도: 주보 Base 스냅샷 30개는 하나도 안 빠지고, 자동은 14개까지
    expect(out.pools).toEqual({ base: true, auto: 14 });
  });

  test("예전 Worker로 되돌려도(audit 없음 · 트리거는 남음) 쓰기는 모두 되고 기록 줄은 안 생기며 판만 바뀐 장마다 한 줄", () => {
    expect(out.old_code.steps.every((x) => x === "ok")).toBe(true);
    expect(out.old_code.log_added).toBe(0);
    // 고침 1 + 숨김 3 + 지움 1 = 5 · 같은 id로 되살렸다 다시 지우면 같은 (id, rev) 줄을 OR REPLACE로 덮는다(충돌로 쓰기를 막지 않는다)
    // 순서 바꾸기는 rev가 안 바뀐다 · 예배째 지우기는 안 남긴다
    expect(out.old_code.versions_added).toBe(5);
    expect(out.big_delete_snap).toEqual([{ reason: "auto-before-delete remove_slide", slides: out.count_before_big }]);
    expect(out.snapshot_restore).toMatchObject({ new_service: true, new_slides: out.count_before_big, old_slides: 3 });
    expect(out.snapshot_restore.title).toMatch(/^합성 주일 예배 \(되살림 /);
    expect(out.snapshot_restore.row).toMatchObject({ summary: "스냅샷에서 새 예배로 되살림" });
  });

  test("예배 통째로 지우기는 판을 남기지 않는다 · 90일 지나면 정리", () => {
    expect(out.cascade_versions).toBe(0);
    expect(out.prune.log_after).toBe(1);
    expect(out.prune.ver_after).toBe(0);
    expect(out.prune.meta).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("소스 가드", () => {
  const church = read("../src/church.js");
  const editLog = read("../src/edit-log.js");
  const hist = read("../src/history.tools.js");
  test("교회 DO가 표·트리거를 만들고 쓰기 문맥에 audit를 준다(읽기 전용이면 없음)", () => {
    expect(church).toContain("migrateEditLog(this.db)");
    expect(church).toMatch(/this\.editLog = this\.readonly \? null : createEditLog/);
    expect(church).toMatch(/audit: this\.editLog \?\? null/);
  });
  test("Registry: 쓰기 호출 바깥 한 번만(_inner) · 기록 실패가 쓰기를 깨지 않는다", () => {
    const reg = read("../../core/tools/registry.js");
    expect(reg).toMatch(/ctx\.audit && !ctx\._inner/);
    expect(reg).toMatch(/try \{ audit\.after\(token, result, summary\); \} catch/);
  });
  test("기록 도구는 모두 편집자 이상 · 원격 MCP 비노출", () => {
    const blocks = hist.split("register({").slice(1);
    expect(blocks.length).toBe(5);
    for (const b of blocks) { expect(b).toContain('min_role: "editor"'); expect(b).toContain("remote: false"); }
  });
  test("모듈 최상위에 난수·시각 없음(Workers 전역 범위 규칙) · 색인은 하나", () => {
    for (const src of [editLog, hist, read("../src/edit-summary.js")]) {
      const top = src.split("\n").filter((l) => /^(export )?(const|let|var) /.test(l)).join("\n");
      expect(top).not.toMatch(/ulid\(|Math\.random|crypto\.|Date\.now\(\)/);
    }
    expect(editLog.match(/CREATE INDEX/g).length).toBe(1);
  });
  test("이전·되돌리기 도구는 기록 표를 옮기지 않는다(클라우드 전용)", () => {
    for (const f of ["../migrate/migrate.js", "../migrate/rollback.js", "../src/migrate-do.js"]) expect(read(f)).not.toMatch(/edit_log|slide_versions/);
  });
  test("발표 화면·공개 보기에는 기록이 없다", () => {
    for (const f of ["../../client/presenter/presenter.js", "../../client/presenter/index.html", "../../client/viewer/viewer.js", "../../client/viewer/index.html"]) {
      expect(read(f)).not.toMatch(/edit_log|list_edit_log|history-pane|기록 탭/);
    }
  });
});
