// 공개 보기 링크(cloud/src/view-links.js) — 토큰·만료·보는 사람에게 주는 것·미디어 허용 목록·취소·한도·역할. 합성 데이터만.
// 실제 Worker·Access·R2 위의 동작은 test/e2e-view.js(wrangler dev)와 스테이징이 본다.
import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { fakeDoStorage } from "./_fake-do.js";
import { createDoDb, DO_SQL } from "../src/do-runtime.js";
import { migrate } from "../../core/db/migrate.js";
import { refusal } from "../../core/tools/registry.js";
import { setup } from "../../tests/_setup.js";
import {
  VIEW_SQL, TOKEN_RE, FLUSH_EVERY, hashToken, newToken, defaultExpiry, expiryFromDate, createViewLinkRow, listViewLinks,
  updateViewLink, revokeViewLink, createViewer, viewPayload,
} from "../src/view-links.js";

const SCHEMA = readFileSync(new URL("../../core/db/schema.sql", import.meta.url), "utf8");
const freshDb = () => { const db = createDoDb(fakeDoStorage()); migrate(db, SCHEMA); db.exec(DO_SQL); db.exec(VIEW_SQL); return db; };
const K = (c, ext = "png") => `${c.repeat(64)}.${ext}`;
const editor = { kind: "user", id: "kim@example.org", role: "editor" };

// 합성 예배: 보이는 장 2(이미지 A·영상 배경 B) + 숨긴 장 1(이미지 H). 미디어 C는 다른 예배 것.
async function seed(db) {
  const { reg } = await setup();
  const ctx = { db, storage: { kind: "none" }, local: false, events: { publish() {} }, actor: { ...editor, role: "admin" } };
  const svc = await reg.execute("create_service", { title: "합성 예배", date: "2026-12-06", worship_part: "1부" }, ctx);
  const s1 = await reg.execute("add_slide", { service_id: svc.service_id, elements: [{ type: "image", url: `/uploads/${K("a")}`, x: 0, y: 0, w: 1, h: 1 }] }, ctx);
  const s2 = await reg.execute("add_slide", { service_id: svc.service_id, background: { type: "video", url: `/uploads/${K("b", "mp4")}` },
    elements: [{ type: "text", text: "합성 가사", x: 0.1, y: 0.4, w: 0.8, h: 0.2 }] }, ctx);
  const s3 = await reg.execute("add_slide", { service_id: svc.service_id, elements: [{ type: "image", url: `/uploads/${K("h")}`, x: 0, y: 0, w: 1, h: 1 }] }, ctx);
  db.run("UPDATE slides SET hidden = 1 WHERE id = ?", s3.slide_id);
  const other = await reg.execute("create_service", { title: "다른 예배", date: "2026-12-13", worship_part: "1부" }, ctx);
  await reg.execute("add_slide", { service_id: other.service_id, elements: [{ type: "image", url: `/uploads/${K("c")}`, x: 0, y: 0, w: 1, h: 1 }] }, ctx);
  return { reg, ctx, service_id: svc.service_id, other_id: other.service_id, slides: [s1.slide_id, s2.slide_id, s3.slide_id] };
}
async function link(db, service_id, opts = {}) {
  const token = newToken();
  const row = createViewLinkRow(db, { service_id, actor: editor, ...opts }, token, await hashToken(token));
  return { token, h: await hashToken(token), row };
}

describe("토큰 · 만료일", () => {
  test("토큰은 43자 base64url(256비트) · 표에는 sha256과 끝 4자만", async () => {
    const db = freshDb();
    const { service_id } = await seed(db);
    const { token, h, row } = await link(db, service_id);
    expect(token).toMatch(TOKEN_RE);
    expect(newToken()).not.toBe(token);
    expect(row.token_hash).toBe(h);
    expect(row.hint).toBe(token.slice(-4));
    expect(JSON.stringify(db.all("SELECT * FROM view_links"))).not.toContain(token);
    expect(JSON.stringify(listViewLinks(db, { service_id }))).not.toContain(h);   // 목록에 해시도 내보내지 않는다
    expect(row.created_by).toBe("kim@example.org");
  });

  test("기본 = 예배일 + 14일(KST 그날 끝) · 이미 지난 예배면 오늘부터 14일 · 365일을 넘지 않는다", () => {
    const now = new Date("2026-12-04T03:00:00Z");   // KST 12-04 12:00
    expect(defaultExpiry("2026-12-06", now)).toBe("2026-12-20T14:59:59.000Z");   // 12-20 23:59:59 KST
    expect(defaultExpiry("2026-01-04", now)).toBe("2026-12-18T14:59:59.000Z");
    expect(defaultExpiry(null, now)).toBe("2026-12-18T14:59:59.000Z");
    expect(defaultExpiry("2030-03-01", now)).toBe("2027-12-04T14:59:59.000Z");   // 아주 먼 예배 → 오늘 + 365일까지
  });

  test("편집자가 고르는 만료일: 오늘 ~ 365일, 형식이 틀리면 거절", () => {
    const now = new Date("2026-12-04T03:00:00Z");
    expect(expiryFromDate("2026-12-04", now)).toBe("2026-12-04T14:59:59.000Z");   // 오늘 끝까지는 된다
    expect(expiryFromDate("2026-12-06T13:00+09:00", now)).toBe("2026-12-06T04:00:00.000Z");   // 예배가 끝나는 시각까지
    expect(expiryFromDate("2026-12-04T03:05:00Z", now)).toBe("2026-12-04T03:05:00.000Z");
    for (const bad of ["2026-12-03", "2027-12-31", "12/25", "2026-13-01", "", "2026-12-06T13:00", "2026-12-04T02:59:00Z"]) {
      expect(() => expiryFromDate(bad, now)).toThrow();
    }
  });
});

describe("보는 사람에게 주는 것", () => {
  test("숨긴 장은 빼고 · 편집 정보(updated_by·rev)와 트랙은 없다 · 미디어 허용 목록은 보이는 장에서만", async () => {
    const db = freshDb();
    const { service_id, slides } = await seed(db);
    const { payload, names } = viewPayload(db, service_id);
    expect(payload.slides.map((s) => s.id)).toEqual(slides.slice(0, 2));
    expect(Object.keys(payload.slides[0]).sort()).toEqual(["background", "elements", "id", "transition"]);
    expect(Object.keys(payload).sort()).toEqual(["date", "slides", "theme_id", "theme_overrides", "title", "transition", "worship_part"]);
    expect(JSON.stringify(payload)).not.toContain("example.org");   // 편집자 이메일이 새지 않는다
    expect([...names].sort()).toEqual([K("a"), K("b", "mp4")]);
  });

  test("data · media: 그 예배가 쓰는 파일만 · 숨긴 장의 파일·다른 예배 파일·이상한 이름은 404 · 없는 토큰 404", async () => {
    const db = freshDb();
    const { service_id } = await seed(db);
    const { h } = await link(db, service_id);
    const v = createViewer({ db });
    const d = v.data(h);
    expect(d).toMatchObject({ ok: true, status: 200 });
    expect(d.body.title).toBe("합성 예배");
    expect(d.body.slides).toHaveLength(2);
    expect(d.body.expires_at).toBeTruthy();
    expect(v.media(h, K("a")).ok).toBe(true);
    expect(v.media(h, K("b", "mp4")).ok).toBe(true);
    for (const name of [K("h"), K("c"), "../worship.db", `${K("a")}/x`, "A".repeat(64) + ".png"]) {
      expect(v.media(h, name)).toMatchObject({ ok: false, status: 404 });
    }
    expect(v.data("0".repeat(64))).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(v.data("not-a-hash")).toMatchObject({ status: 404 });
  });

  test("내용이 바뀌면(장을 숨기면) 캐시를 비운 다음 요청부터 빠진다 — 그 장의 미디어도", async () => {
    const db = freshDb();
    const { service_id, slides } = await seed(db);
    const { h } = await link(db, service_id);
    const v = createViewer({ db });
    expect(v.media(h, K("a")).ok).toBe(true);
    db.run("UPDATE slides SET hidden = 1 WHERE id = ?", slides[0]);
    v.invalidate();   // church.js: "changed" 이벤트마다
    expect(v.data(h).body.slides.map((s) => s.id)).toEqual([slides[1]]);
    expect(v.media(h, K("a"))).toMatchObject({ status: 404 });
  });

  test("예배를 지우면 404", async () => {
    const db = freshDb();
    const { reg, ctx, service_id } = await seed(db);
    const { h } = await link(db, service_id);
    const v = createViewer({ db });
    await reg.execute("delete_service", { service_id }, ctx);
    v.invalidate();
    expect(v.data(h)).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });
});

describe("취소 · 만료 · 만료일 바꾸기", () => {
  test("취소는 바로(캐시를 비운다) → 410 REVOKED · 되살리기 불가 · 같은 예배의 다른 링크는 그대로", async () => {
    const db = freshDb();
    const { service_id } = await seed(db);
    const a = await link(db, service_id), b = await link(db, service_id);
    const v = createViewer({ db });
    expect(v.data(a.h).ok).toBe(true);
    const r = revokeViewLink(db, { link_id: a.row.id, actor: editor });
    v.invalidate();
    expect(r).toMatchObject({ state: "revoked", revoked_by: "kim@example.org" });
    expect(v.data(a.h)).toMatchObject({ status: 410, code: "REVOKED" });
    expect(v.media(a.h, K("a"))).toMatchObject({ status: 410, code: "REVOKED" });
    expect(v.data(b.h).ok).toBe(true);
    expect(() => updateViewLink(db, { link_id: a.row.id, expires_on: "2026-12-30", now: new Date("2026-12-04T00:00:00Z") })).toThrow(/새로/);
    expect(() => revokeViewLink(db, { link_id: "vl_nope" })).toThrow();
  });

  test("만료 시각이 지나면 410 EXPIRED(캐시와 무관) · 만료일을 늘리면 다시 열린다", async () => {
    let t = new Date("2026-12-04T03:00:00Z");
    const db = freshDb();
    const { service_id } = await seed(db);
    const { h, row } = await link(db, service_id, { now: t, expires_on: "2026-12-05" });
    const v = createViewer({ db, now: () => t });
    expect(v.data(h).ok).toBe(true);
    t = new Date("2026-12-05T15:00:00Z");   // 12-06 00:00 KST
    expect(v.data(h)).toMatchObject({ status: 410, code: "EXPIRED" });
    updateViewLink(db, { link_id: row.id, expires_on: "2026-12-10", now: t });
    v.invalidate();
    expect(v.data(h).ok).toBe(true);
    expect(listViewLinks(db, { service_id, now: t })[0]).toMatchObject({ state: "active", expires_at: "2026-12-10T14:59:59.000Z" });
  });
});

describe("하루 사용량 한도", () => {
  test("링크마다 · 전체 합계 → 429 + 다음 00:00 UTC까지 retry_after · 날이 바뀌면 다시", async () => {
    let t = new Date("2026-12-04T23:59:00Z");
    const db = freshDb();
    const { service_id } = await seed(db);
    const a = await link(db, service_id, { now: t }), b = await link(db, service_id, { now: t }), c = await link(db, service_id, { now: t });
    const v = createViewer({ db, env: { LYRA_VIEW_DAILY_LIMIT: "3", LYRA_VIEW_DAILY_TOTAL: "5" }, now: () => t });
    expect(v.limits).toEqual({ perLink: 3, total: 5 });
    for (let i = 0; i < 3; i++) expect(v.data(a.h).ok).toBe(true);
    const r = v.media(a.h, K("a"));   // 미디어도 같이 센다
    expect(r).toMatchObject({ status: 429, code: "RATE_LIMITED", retry_after: 60 });
    expect(v.data(b.h).ok).toBe(true);
    expect(v.data(b.h).ok).toBe(true);
    expect(v.data(c.h)).toMatchObject({ status: 429 });   // 합계 5
    t = new Date("2026-12-05T00:00:01Z");
    expect(v.data(a.h).ok).toBe(true);
    expect(v.data(c.h).ok).toBe(true);
  });

  test(`센 값은 ${FLUSH_EVERY}번마다 표에 남고(flushAll은 즉시) · DO가 다시 떠도 그날 센 값을 이어 쓴다`, async () => {
    const t = new Date("2026-12-04T10:00:00Z");
    const db = freshDb();
    const { service_id } = await seed(db);
    const a = await link(db, service_id, { now: t });
    const v = createViewer({ db, now: () => t });
    for (let i = 0; i < FLUSH_EVERY + 2; i++) v.data(a.h);
    expect(db.get("SELECT hits, day, day_hits FROM view_links WHERE id = ?", a.row.id)).toEqual({ hits: FLUSH_EVERY, day: "2026-12-04", day_hits: FLUSH_EVERY });
    v.flushAll();
    expect(db.get("SELECT hits, day_hits, last_seen_at FROM view_links WHERE id = ?", a.row.id)).toEqual({ hits: FLUSH_EVERY + 2, day_hits: FLUSH_EVERY + 2, last_seen_at: t.toISOString() });
    expect(JSON.parse(db.get("SELECT v FROM do_meta WHERE k = 'view_day'").v)).toEqual({ day: "2026-12-04", n: FLUSH_EVERY + 2 });
    const v2 = createViewer({ db, env: { LYRA_VIEW_DAILY_LIMIT: String(FLUSH_EVERY + 3) }, now: () => t });   // 새 인스턴스
    expect(v2.data(a.h).ok).toBe(true);
    expect(v2.data(a.h)).toMatchObject({ status: 429 });
  });
});

describe("역할 — 편집자 이상만", () => {
  test("refusal: min_role은 access 역할 위에 한 번 더 · 읽기(list)도 편집자 이상", () => {
    const t = { name: "x", access: "change", read: false, min_role: "editor" };
    const r = (role) => refusal(t, { local: false, readonly: false, actor: { role } })?.code ?? null;
    expect([r("reviewer"), r("automation"), r("editor"), r("admin")]).toEqual(["FORBIDDEN", "FORBIDDEN", null, null]);
    const l = { name: "y", access: "read", read: true, min_role: "editor" };
    expect(refusal(l, { local: false, actor: { role: "reviewer" } })?.code).toBe("FORBIDDEN");
  });

  test("클라우드 도구를 실은 Registry(따로 뜬 프로세스): 목록·호출·원격 MCP·읽기 전용", () => {
    const p = Bun.spawnSync(["bun", new URL("./_view-probe.js", import.meta.url).pathname], { stderr: "pipe" });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    const out = JSON.parse(p.stdout.toString().trim().split("\n").at(-1));
    const all = ["create_view_link", "list_view_links", "revoke_view_link", "update_view_link"];
    expect(out.listed.reviewer).toEqual([]);
    expect(out.listed.automation).toEqual([]);
    expect([...out.listed.editor].sort()).toEqual(all);
    expect([...out.listed.admin].sort()).toEqual(all);
    expect(out.calls.reviewer).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(out.calls.automation).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(out.calls.editor).toEqual({ ok: true, url_ok: true, state: "active" });
    expect(out.calls.admin.ok).toBe(true);
    expect(out.mcp.admin.isError).toBe(false);
    expect(out.mcp.automation).toMatchObject({ isError: true });
    expect(out.mcp.automation.text).toContain("FORBIDDEN");
    expect(out.readonly).toEqual({ create: "READONLY", list: 2 });
    expect(out.download_service).toBe("INVALID_INPUT");   // 예전 .lyra 내려받기 링크는 없다
  });
});
