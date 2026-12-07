// 접속자 표시를 **사람마다 한 번** 보이게 묶는다(편집기 상단바 · 슬라이드 이름표 · "편집 중" 안내).
// 서버는 편집기 창(탭)마다 한 줄씩 보낸다(core/lib/presence.js — 프로토콜은 그대로). 그래서 한 사람이 휴대폰·아이패드·맥에
// 편집기를 열어 두면 같은 이름이 창 수만큼 나왔다(2026-12-07 오너 보고 "제 아이디가 세 개"). 묶는 일은 보여 주는 쪽에서 한다.
// 창 수는 이름표에 쓰지 않고 풍선 도움말·읽기 이름(aria-label)에만 넣는다("jyub86 · 창 3개").
// 런타임 중립 순수 함수 — 아무것도 import하지 않는다(시험이 그대로 부른다).

const LOCAL_ACTOR = /^tab:|^cli$|^mcp$|^http$/;   // 설치판(로그인 없음)이 남기는 예전 글자 — 사람이 아니다

// 이메일은 @ 앞만, 봇은 🤖, 설치판(로그인 없음)은 기기 이름.
export function peerLabel(who, device) {
  if (who && typeof who === "string") {
    if (LOCAL_ACTOR.test(who)) return device || "";
    return who.replace(/^bot:/, "🤖 ").replace(/ \(.*\)$/, "").split("@")[0];
  }
  return device || "다른 화면";
}

// 같은 사람 = 서버가 붙인 신원(로그인 이메일 · 봇 이름 — " (클라이언트)" 꼬리는 뗀다)이 같은 것.
// 신원이 없으면(설치판 — 기기 이름만 있다) 창마다 다른 사람으로 둔다: "iPhone" 두 대가 한 사람으로 묶이면 안 된다.
export function personKey(p) {
  const who = typeof p?.who === "string" ? p.who : "";
  if (who && !LOCAL_ACTOR.test(who)) return "who:" + who.replace(/ \(.*\)$/, "").toLowerCase();
  return "tab:" + (p?.tab ?? "");
}

// 창 목록 → 사람 목록(처음 나온 순서). windows = 그 사람이 연 창 수, editing = 그중 하나라도 편집 중.
export function groupByPerson(list) {
  const people = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    if (!p) continue;
    const key = personKey(p);
    let g = people.get(key);
    if (!g) people.set(key, (g = { key, label: peerLabel(p.who, p.device), windows: 0, editing: false, slide_ids: [], devices: [] }));
    g.windows++;
    if (p.editing) g.editing = true;
    if (p.slide_id && !g.slide_ids.includes(p.slide_id)) g.slide_ids.push(p.slide_id);
    if (p.device && !g.devices.includes(p.device)) g.devices.push(p.device);
  }
  return [...people.values()];
}

// 풍선 도움말·읽기 이름용 — 창이 둘 이상일 때만 수를 붙인다.
export function personTitle(g) {
  return g.windows > 1 ? `${g.label} · 창 ${g.windows}개` : g.label;
}

// 슬라이드마다 그 장을 보고 있는 사람(사람마다 한 번). Map<slide_id, person[]> — person.windows는 **그 장에 있는** 창 수.
export function peopleBySlide(list) {
  const bySlide = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    if (!p?.slide_id) continue;
    if (!bySlide.has(p.slide_id)) bySlide.set(p.slide_id, []);
    bySlide.get(p.slide_id).push(p);
  }
  const out = new Map();
  for (const [id, ps] of bySlide) out.set(id, groupByPerson(ps));
  return out;
}
