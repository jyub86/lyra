// 접속자 표시를 사람마다 한 번(2026-12-07 오너 보고 "특정 슬라이드에 제 아이디가 세 개 나온다").
// 원인: 서버(core/lib/presence.js)는 편집기 창(탭)마다 한 줄을 보내고, 편집기는 그 줄을 그대로 이름표로 그렸다 →
// 휴대폰·아이패드·맥에 편집기를 열어 둔 사람은 같은 이름이 셋. 프로토콜은 그대로 두고 보여 주는 쪽(client/shared/presence-view.js)이 묶는다.
// 실제 화면(창 셋 → 이름표 하나 · 풍선에 "창 3개")은 cloud/test/e2e-mobile.js.
import { test, expect, describe } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { presenceList } from "../core/lib/presence.js";

const here = dirname(fileURLToPath(import.meta.url));
// client/ 파일은 임베드 자산으로도 실려 있어 같은 경로를 모듈로 부르면 Bun이 named export를 잃는다 → 임시 사본(live-sync와 같은 방식)
const tmp = mkdtempSync(join(tmpdir(), "lyra-presence-view-"));
copyFileSync(join(here, "../client/shared/presence-view.js"), join(tmp, "presence-view.js"));
const { peerLabel, personKey, groupByPerson, personTitle, peopleBySlide } = await import(join(tmp, "presence-view.js"));

const win = (tab, who, slide_id, extra = {}) => ({ tab, who, device: "iPhone", service_id: "S1", slide_id, editing: false, at: "2026-12-07T00:00:00Z", ...extra });

describe("접속자 표시 — 사람마다 한 번", () => {
  test("서버 목록은 창마다 한 줄이다(그래서 묶어야 한다)", () => {
    const list = presenceList([win("t1", "owner@example.org", "A"), win("t2", "owner@example.org", "A"), win("t3", "owner@example.org", "A")]);
    expect(list).toHaveLength(3);
  });

  test("같은 이메일의 창 셋 → 한 사람 · windows 3 · 이름표는 이름만 · 도움말에 '창 3개'", () => {
    const people = groupByPerson([win("t1", "owner@example.org", "A"), win("t2", "Owner@Example.org", "B", { device: "iPad" }), win("t3", "owner@example.org", "A", { device: "Mac" }), win("t4", "other@example.org", "C")]);
    expect(people).toHaveLength(2);
    const [me, other] = people;
    expect(me.label).toBe("owner");
    expect(me.windows).toBe(3);
    expect(me.slide_ids).toEqual(["A", "B"]);
    expect(me.devices).toEqual(["iPhone", "iPad", "Mac"]);
    expect(personTitle(me)).toBe("owner · 창 3개");
    expect(personTitle(other)).toBe("other");   // 창 하나면 수를 붙이지 않는다
  });

  test("한 창이라도 편집 중이면 그 사람은 편집 중", () => {
    const [g] = groupByPerson([win("t1", "a@example.org", "A"), win("t2", "a@example.org", "A", { editing: true })]);
    expect(g.editing).toBe(true);
  });

  test("슬라이드마다 사람마다 한 번 — 그 장에 있는 창 수만 센다", () => {
    const m = peopleBySlide([win("t1", "a@example.org", "A"), win("t2", "a@example.org", "A"), win("t3", "a@example.org", "B"), win("t4", "b@example.org", "A"), win("t5", "b@example.org", null)]);
    expect([...m.keys()].sort()).toEqual(["A", "B"]);
    expect(m.get("A").map((g) => [g.label, g.windows])).toEqual([["a", 2], ["b", 1]]);
    expect(m.get("B").map((g) => [g.label, g.windows])).toEqual([["a", 1]]);
  });

  test("봇은 클라이언트 꼬리를 떼고 한 사람으로 · 🤖 표시", () => {
    const people = groupByPerson([win("t1", "bot:weekly-bulletin (claude)", "A"), win("t2", "bot:weekly-bulletin (cli)", "A")]);
    expect(people).toHaveLength(1);
    expect(people[0].label).toBe("🤖 weekly-bulletin");
  });

  test("신원이 없는 설치판(기기 이름만)은 창마다 따로 — iPhone 두 대를 한 사람으로 묶지 않는다", () => {
    const people = groupByPerson([win("t1", null, "A"), win("t2", null, "A"), win("t3", "tab:t3", "A", { device: "Mac" })]);
    expect(people).toHaveLength(3);
    expect(people.map((g) => g.label)).toEqual(["iPhone", "iPhone", "Mac"]);
    expect(personKey({ tab: "t1", who: null })).not.toBe(personKey({ tab: "t2", who: null }));
  });

  test("peerLabel은 예전과 같다(이메일 @ 앞 · 봇 · 기기 이름)", () => {
    expect(peerLabel("someone@example.org")).toBe("someone");
    expect(peerLabel("bot:weekly-bulletin")).toBe("🤖 weekly-bulletin");
    expect(peerLabel("cli", "Mac")).toBe("Mac");
    expect(peerLabel(null, null)).toBe("다른 화면");
  });

  test("편집기는 묶어서 그린다(서버 줄을 그대로 이름표로 쓰지 않는다)", () => {
    const js = readFileSync(join(here, "../client/editor/editor.js"), "utf8");
    const body = js.slice(js.indexOf("function updatePeerMarkers()"), js.indexOf("setInterval(() => syncPresence(), 1500)"));
    expect(body).toMatch(/groupByPerson\(here\)/);
    expect(body).toMatch(/peopleBySlide\(here\)/);
    expect(body).not.toMatch(/here\.slice\(0, 4\)/);   // 예전: 창마다 칩
  });
});
