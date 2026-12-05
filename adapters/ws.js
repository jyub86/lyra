// WebSocket 어댑터 (발표 동기화 · 접속자 표시) — design §13. 설치판(Bun) 서버 전용.
// Bridges the present_* tools (which publish on the event bus) to presenter clients.
// Tools stay transport-agnostic; this is the only place that knows about sockets.
// (클라우드는 같은 일을 교회 Durable Object가 한다 — cloud/src/church.js)
import { changedMessage } from "../core/lib/changes.js";
import { loadPresentState } from "../core/tools/present.tools.js";
import { readPresence, presenceList } from "../core/lib/presence.js";

const TOPIC = "present";
const clients = new Set();
// live = 발표 화면(presenter)이 하나라도 연결돼 있는지. 편집기는 이 값으로 "발표중"
// 표시를 켜고 끈다. 발표 화면을 닫으면 live=false로 브로드캐스트된다.
// seq/epoch = 발표 상태 순서 번호(present.tools.js 참고). 새 연결은 지금 값을 받아
// 서버가 재시작됐는지(epoch가 다른지) 알 수 있다.
let lastState = null;   // 첫 연결 때 발표 상태 저장소에서 읽는다
const state = () => (lastState ??= { action: "init", ...loadPresentState({}), live: false });
let presenters = 0;
let darkTimer = null;   // 발표 화면 새로고침(잠깐 끊김)에 깜박이지 않도록 유예 타이머

export function broadcast(obj) {
  const s = JSON.stringify(obj);
  for (const ws of clients) {
    try { ws.send(s); } catch {}
  }
}

function setLive(live) {
  if (state().live === live) return;
  lastState = { ...state(), live };
  broadcast({ type: "present", ...lastState });
}

// 접속자 표시 — 편집기 소켓마다 마지막으로 보낸 값(설치판에는 로그인이 없어 who는 없다 → 기기 이름으로 보인다).
function presenceNow() {
  return presenceList([...clients].map((ws) => ws.data?.presence).filter(Boolean));
}
function sendPresence() {
  broadcast({ type: "presence", list: presenceNow() });
}

// Bun.serve websocket handlers.
export const websocket = {
  open(ws) {
    clients.add(ws);
    if (ws.data?.role === "presenter") {
      presenters++;
      clearTimeout(darkTimer); darkTimer = null;   // 재접속 → "발표 꺼짐" 예약 취소
      if (!state().live) setLive(true);             // 첫 발표 화면 → live 통지
    }
    ws.send(JSON.stringify({ type: "present", ...state(), live: presenters > 0 })); // catch new clients up
    if (ws.data?.role !== "presenter") ws.send(JSON.stringify({ type: "presence", list: presenceNow() }));
  },
  close(ws) {
    clients.delete(ws);
    if (ws.data?.presence) sendPresence();
    if (ws.data?.role === "presenter") {
      presenters = Math.max(0, presenters - 1);
      if (presenters === 0) {
        // 새로고침으로 잠깐 끊겼다가 다시 붙는 경우를 대비해 잠깐 유예 후 "발표 꺼짐" 통지.
        clearTimeout(darkTimer);
        darkTimer = setTimeout(() => { if (presenters === 0) setLive(false); }, 1500);
      }
    }
  },
  message(ws, text) {
    // 발표 화면은 따라가기만 한다 — 조작은 present_* 도구(HTTP)로 온다. 편집기는 접속자 표시만 보낸다.
    if (ws.data?.role === "presenter") return;
    const p = readPresence(typeof text === "string" ? text : new TextDecoder().decode(text));
    if (!p) return;
    if (!ws.data) return;   // 서버가 upgrade에서 항상 객체를 붙인다
    ws.data.presence = { ...p, who: null, at: new Date().toISOString() };
    sendPresence();
  },
};

// 이벤트 버스 → 소켓. 서버가 시작할 때 한 번 부른다(런타임의 events를 넘긴다).
export function wireWebSocketEvents(events) {
  // present_* tools publish the full current state here.
  events.subscribe(TOPIC, (st) => {
    const { origin, nonce, ...rest } = st || {};
    lastState = { ...state(), ...rest, live: presenters > 0 };
    // origin·nonce는 이번 명령에만 붙는다(새로 붙는 연결의 따라잡기 메시지에는 넣지 않는다).
    broadcast({ type: "present", ...lastState, origin: origin ?? null, nonce: nonce ?? null });
  });

  // Any content mutation (edit from any client/CLI/MCP) → tell clients to refresh.
  // origin = 변경을 만든 탭의 id. 편집기는 자기 origin이면 무시하고 남의 변경만 반영한다.
  // 바뀐 예배·장 목록이 있으면 함께 싣는다(core/lib/changes.js) — 받는 쪽이 예배 전체 대신 그 장만 다시 받는다.
  events.subscribe("changed", (info) => broadcast(changedMessage(info)));
}
