// WebSocket 어댑터 (발표 동기화) — design §13.
// Bridges the present_* tools (which publish on the event bus) to presenter clients.
// Tools stay transport-agnostic; this is the only place that knows about sockets.
import { EPOCH } from "../core/tools/present.tools.js";

const TOPIC = "present";
const clients = new Set();
// live = 발표 화면(presenter)이 하나라도 연결돼 있는지. 편집기는 이 값으로 "발표중"
// 표시를 켜고 끈다. 발표 화면을 닫으면 live=false로 브로드캐스트된다.
// seq/epoch = 발표 상태 순서 번호(present.tools.js 참고). 새 연결은 지금 값을 받아
// 서버가 재시작됐는지(epoch가 다른지) 알 수 있다.
let lastState = { action: "init", index: 0, blackout: false, service_id: null, live: false, seq: 0, epoch: EPOCH };
let presenters = 0;
let darkTimer = null;   // 발표 화면 새로고침(잠깐 끊김)에 깜박이지 않도록 유예 타이머

export function broadcast(obj) {
  const s = JSON.stringify(obj);
  for (const ws of clients) {
    try { ws.send(s); } catch {}
  }
}

function setLive(live) {
  if (lastState.live === live) return;
  lastState = { ...lastState, live };
  broadcast({ type: "present", ...lastState });
}

// Bun.serve websocket handlers.
export const websocket = {
  open(ws) {
    clients.add(ws);
    if (ws.data?.role === "presenter") {
      presenters++;
      clearTimeout(darkTimer); darkTimer = null;   // 재접속 → "발표 꺼짐" 예약 취소
      if (!lastState.live) setLive(true);           // 첫 발표 화면 → live 통지
    }
    ws.send(JSON.stringify({ type: "present", ...lastState, live: presenters > 0 })); // catch new clients up
  },
  close(ws) {
    clients.delete(ws);
    if (ws.data?.role === "presenter") {
      presenters = Math.max(0, presenters - 1);
      if (presenters === 0) {
        // 새로고침으로 잠깐 끊겼다가 다시 붙는 경우를 대비해 잠깐 유예 후 "발표 꺼짐" 통지.
        clearTimeout(darkTimer);
        darkTimer = setTimeout(() => { if (presenters === 0) setLive(false); }, 1500);
      }
    }
  },
  message() {
    // Presenter is a passive follower for now; control flows via present_* tools.
  },
};

// 이벤트 버스 → 소켓. 서버가 시작할 때 한 번 부른다(런타임의 events를 넘긴다).
export function wireWebSocketEvents(events) {
  // present_* tools publish the full current state here.
  events.subscribe(TOPIC, (state) => {
    const { origin, nonce, ...rest } = state || {};
    lastState = { ...lastState, ...rest, live: presenters > 0 };
    // origin·nonce는 이번 명령에만 붙는다(새로 붙는 연결의 따라잡기 메시지에는 넣지 않는다).
    broadcast({ type: "present", ...lastState, origin: origin ?? null, nonce: nonce ?? null });
  });

  // Any content mutation (edit from any client/CLI/MCP) → tell clients to refresh.
  // origin = 변경을 만든 탭의 id. 편집기는 자기 origin이면 무시하고 남의 변경만 반영한다.
  events.subscribe("changed", (info) => broadcast({ type: "changed", tool: info?.tool, origin: info?.origin ?? null }));
}
