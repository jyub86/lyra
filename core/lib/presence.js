// 접속자 표시(설계 3.3) — 같은 예배를 보는 사람, 각자 고른 슬라이드, "편집 중" 표시.
// **소프트**다: 잠그지 않는다(끊긴 잠금이 예배 직전 발목을 잡는다). 덮어쓰기는 rev(base_rev)가 막는다.
//
// 프로토콜(WebSocket, 편집기 → 서버):
//   { type: "presence", tab, service_id, slide_id, editing, device }
//     tab      = 편집기 탭 id(CLIENT_ID) — 같은 사람이 탭 두 개를 열어도 따로 보인다
//     editing  = 지금 그 슬라이드를 손대는 중(글자 입력·끌기) → 다른 편집기에 "✎ 편집 중"
//     device   = 기기 이름(설치판에는 로그인이 없어 사람 대신 "iPhone"·"Mac" 같은 이름으로 보인다)
// 서버 → 편집기: { type: "presence", list: [{ tab, who, device, service_id, slide_id, editing, at }] }
//   who = 서버가 정한 신원(클라우드 = Access 이메일 · 봇 이름, 설치판 = null). 클라이언트가 보낸 값은 믿지 않는다.
//
// 런타임 중립(설치판 adapters/ws.js와 클라우드 DO가 같이 쓴다). 아무것도 import하지 않는다.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const id = (v) => (typeof v === "string" && ID.test(v) ? v : null);
const MAX_MESSAGE = 1024;   // 이보다 큰 메시지는 접속자 표시가 아니다 — 읽지 않고 버린다

// 받은 글자 → 정리된 접속자 정보(아니면 null). 소켓 메시지라 무엇이든 올 수 있다.
export function readPresence(text) {
  if (typeof text !== "string" || text.length > MAX_MESSAGE) return null;
  let m;
  try { m = JSON.parse(text); } catch { return null; }
  if (!m || m.type !== "presence") return null;
  const tab = id(m.tab);
  if (!tab) return null;
  return {
    tab,
    service_id: id(m.service_id),
    slide_id: id(m.slide_id),
    editing: m.editing === true,
    device: typeof m.device === "string" ? m.device.replace(/[\u0000-\u001f<>]/g, "").slice(0, 24) : null,
  };
}

// 소켓마다 쥔 정보들 → 내보낼 목록. who는 서버가 붙인다. 같은 탭이 두 번(재연결 직후) 있으면 최근 것만.
export function presenceList(entries) {
  const byTab = new Map();
  for (const e of entries) {
    if (!e?.tab) continue;
    const prev = byTab.get(e.tab);
    if (!prev || (e.at || "") >= (prev.at || "")) byTab.set(e.tab, e);
  }
  return [...byTab.values()]
    .map(({ tab, who = null, device = null, service_id = null, slide_id = null, editing = false, at = null }) =>
      ({ tab, who, device, service_id, slide_id, editing: !!editing, at }))
    .sort((a, b) => (a.tab < b.tab ? -1 : a.tab > b.tab ? 1 : 0));
}

