// WebSocket 어댑터 (발표 동기화 · 접속자 표시) — design §13. 설치판(Bun) 서버 전용.
// Bridges the present_* tools (which publish on the event bus) to presenter clients.
// Tools stay transport-agnostic; this is the only place that knows about sockets.
// (클라우드는 같은 일을 교회 Durable Object가 한다 — cloud/src/church.js)
//
// 발표 세션이 여럿일 수 있다(v4.39): 발표 화면은 주소의 ?s=<세션>(없으면 기본 세션)으로 붙고 그 세션 소식만 받는다.
// 편집기·휴대폰 리모컨은 따라갈 세션을 {type:"follow", session}으로 바꾼다. 세션 목록은 편집기 모두에 "sessions"로.
import { changedMessage } from "../core/lib/changes.js";
import { loadSession, listSessions, sessionSummary, validSessionId, DEFAULT_SESSION, memoryPresentStore, publicState, readMediaState, mediaStateLimiter } from "../core/tools/present.tools.js";
import { readPresence, presenceList } from "../core/lib/presence.js";

const TOPIC = "present";
const LIST_ACTIONS = new Set(["start", "end", "rename"]);
const clients = new Set();
const darkTimers = new Map();   // 세션 → 발표 화면 새로고침(잠깐 끊김)에 깜박이지 않도록 유예 타이머
const lastRun = new Map();
const mediaLimit = mediaStateLimiter();   // 발표 화면 하나가 보내는 재생 위치 알림 상한(초당)      // 세션 → 마지막으로 알린 회차(예배가 바뀌면 세션 목록도 돌린다)

const sessionOf = (ws) => (ws.data?.role === "presenter" ? ws.data.session : ws.data?.follow) || DEFAULT_SESSION;
const isPresenter = (ws) => ws.data?.role === "presenter";

// 세션마다 붙은 발표 화면 수 — 발표 상태 저장소가 live 표시·저절로 끝내기에 쓴다.
export function presenterCount(sid = DEFAULT_SESSION) {
  let n = 0;
  for (const ws of clients) if (isPresenter(ws) && sessionOf(ws) === sid) n++;
  return n;
}
memoryPresentStore.setPresenterCounter(presenterCount);

const ctx0 = () => ({ present: null, events: null, origin: null });

export function broadcast(obj) {
  const s = JSON.stringify(obj);
  for (const ws of clients) {
    try { ws.send(s); } catch {}
  }
}

function sendSession(sid, obj) {
  const s = JSON.stringify(obj);
  for (const ws of clients) {
    if (sessionOf(ws) !== sid) continue;
    try { ws.send(s); } catch {}
  }
}

function sendViewers(obj) {
  const s = JSON.stringify(obj);
  for (const ws of clients) {
    if (isPresenter(ws)) continue;
    try { ws.send(s); } catch {}
  }
}

function sessionInit(sid) {
  const st = loadSession(ctx0(), sid);
  if (!st) return { type: "present", action: "missing", session: sid, live: presenterCount(sid) > 0 };
  return { type: "present", action: "init", ...publicState(st), session: sid, live: presenterCount(sid) > 0 };
}
function sessionsMsg() {
  const c = ctx0();
  return { type: "sessions", list: listSessions(c).map((st) => sessionSummary(c, st)) };
}

function liveChanged(sid, except = null) {
  const init = sessionInit(sid);
  if (init.action !== "missing") {
    const s = JSON.stringify(init);
    for (const ws of clients) if (ws !== except && sessionOf(ws) === sid) { try { ws.send(s); } catch {} }
  }
  sendViewers(sessionsMsg());
}

// 접속자 표시 — 편집기 소켓마다 마지막으로 보낸 값(설치판에는 로그인이 없어 who는 없다 → 기기 이름으로 보인다).
function presenceNow() {
  return presenceList([...clients].map((ws) => ws.data?.presence).filter(Boolean));
}
function sendPresence() {
  broadcast({ type: "presence", list: presenceNow() });
}

function readFollow(text) {
  if (typeof text !== "string" || text.length > 200 || !text.includes('"follow"')) return undefined;
  let m; try { m = JSON.parse(text); } catch { return undefined; }
  if (m?.type !== "follow") return undefined;
  return validSessionId(m.session) ? m.session : DEFAULT_SESSION;
}

// 서버가 upgrade에서 붙일 data — 역할 + 세션(?s=). 잘못된 세션 id는 기본 세션으로.
export function socketData(url) {
  const role = url.searchParams.get("role") || "viewer";
  const asked = url.searchParams.get("s");
  const sid = validSessionId(asked) ? asked : DEFAULT_SESSION;
  return role === "presenter" ? { role, session: sid } : { role, follow: sid };
}

// Bun.serve websocket handlers.
export const websocket = {
  open(ws) {
    const sid = sessionOf(ws);
    const presenter = isPresenter(ws);
    const wasLive = presenter && presenterCount(sid) > 0;
    clients.add(ws);
    if (presenter) { clearTimeout(darkTimers.get(sid)); darkTimers.delete(sid); }   // 재접속 → "발표 꺼짐" 예약 취소
    ws.send(JSON.stringify(sessionInit(sid)));   // catch new clients up
    if (presenter && !wasLive) liveChanged(sid, ws);   // 첫 발표 화면 → live 통지
    if (!presenter) {
      ws.send(JSON.stringify({ type: "presence", list: presenceNow() }));
      ws.send(JSON.stringify(sessionsMsg()));
    }
  },
  close(ws) {
    clients.delete(ws);
    if (ws.data?.presence) sendPresence();
    if (isPresenter(ws)) {
      const sid = sessionOf(ws);
      if (presenterCount(sid) === 0) {
        // 새로고침으로 잠깐 끊겼다가 다시 붙는 경우를 대비해 잠깐 유예 후 "발표 꺼짐" 통지.
        clearTimeout(darkTimers.get(sid));
        darkTimers.set(sid, setTimeout(() => { darkTimers.delete(sid); if (presenterCount(sid) === 0) liveChanged(sid); }, 1500));
      }
    }
  },
  message(ws, text) {
    // 발표 화면은 따라가기만 한다 — 조작은 present_* 도구(HTTP)로 온다. 편집기는 접속자 표시·따라갈 세션만 보낸다.
    // 발표 화면이 보내는 것은 지금 재생 위치(media-state)뿐 — 그 세션을 따라가는 편집기에 전한다(남기지 않는다).
    if (isPresenter(ws)) {
      const m = readMediaState(typeof text === "string" ? text : new TextDecoder().decode(text));
      if (!m || !mediaLimit(ws)) return;
      const sid = sessionOf(ws);
      const s = JSON.stringify({ ...m, session: sid });
      for (const c of clients) { if (!isPresenter(c) && sessionOf(c) === sid) { try { c.send(s); } catch {} } }
      return;
    }
    if (!ws.data) return;   // 서버가 upgrade에서 항상 객체를 붙인다
    const raw = typeof text === "string" ? text : new TextDecoder().decode(text);
    const follow = readFollow(raw);
    if (follow !== undefined) {
      ws.data.follow = follow;
      ws.send(JSON.stringify(sessionInit(follow)));
      return;
    }
    const p = readPresence(raw);
    if (!p) return;
    ws.data.presence = { ...p, who: null, at: new Date().toISOString() };
    sendPresence();
  },
};

// 이벤트 버스 → 소켓. 서버가 시작할 때 한 번 부른다(런타임의 events를 넘긴다).
export function wireWebSocketEvents(events) {
  // present_* tools publish the full current state of one session here → 그 세션의 발표 화면·따라가는 편집기에만.
  events.subscribe(TOPIC, (st) => {
    const { origin, nonce, reason, ...rest } = st || {};
    const sid = rest.session || DEFAULT_SESSION;
    // origin·nonce는 이번 명령에만 붙는다(새로 붙는 연결의 따라잡기 메시지에는 넣지 않는다).
    sendSession(sid, { type: "present", ...rest, session: sid, live: presenterCount(sid) > 0, origin: origin ?? null, nonce: nonce ?? null, ...(reason ? { reason } : {}) });
    const runChanged = (rest.session_id ?? null) !== (lastRun.get(sid) ?? null);
    lastRun.set(sid, rest.session_id ?? null);
    if (LIST_ACTIONS.has(rest.action) || runChanged) sendViewers(sessionsMsg());
  });

  // 발표 중 재생 조작(present_media) → 그 세션의 발표 화면에만(남기지 않는다).
  events.subscribe("present-media", (cmd) => {
    const sid = cmd?.session || DEFAULT_SESSION;
    const s = JSON.stringify({ type: "media-cmd", ...cmd });
    for (const ws of clients) { if (isPresenter(ws) && sessionOf(ws) === sid) { try { ws.send(s); } catch {} } }
  });

  // Any content mutation (edit from any client/CLI/MCP) → tell clients to refresh.
  // origin = 변경을 만든 탭의 id. 편집기는 자기 origin이면 무시하고 남의 변경만 반영한다.
  // 바뀐 예배·장 목록이 있으면 함께 싣는다(core/lib/changes.js) — 받는 쪽이 예배 전체 대신 그 장만 다시 받는다.
  events.subscribe("changed", (info) => broadcast(changedMessage(info)));
}
