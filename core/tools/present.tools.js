// Presentation-control tools (design §8-2). 발표 상태 하나("지금 발표 화면에 무엇이 나가나").
// Writers publish on the event bus; the WebSocket adapter relays to presenter clients. Tools stay
// transport-agnostic.
//
// ★ 발표 세션(설계 3.4 — 클라우드 이전 전에 반드시): 발표는 **▶ 발표로 명시적으로 시작하는 세션**이다.
//   present_start(service_id) 한 곳에서만 발표할 예배가 바뀐다. 편집기에서 예배를 열거나 바꾸는 것은
//   발표 화면에 아무 영향이 없다(예전엔 편집기가 예배를 열 때마다 present_set_service를 불러서, 여러 곳에서
//   편집하면 발표 화면이 엉뚱한 예배로 넘어갔다). 세션에는 누가·언제 시작했는지가 남는다(편집기 "발표중" 표시).
//
// 발표 화면은 **로컬 우선**으로 움직인다(키를 누르면 먼저 화면을 넘기고 서버에 알린다).
// 그래서 상태에 순서 번호를 붙여 내보낸다:
//   seq    = 상태가 바뀔 때마다 +1. 발표 화면은 이미 본 것보다 낮은 seq를 버린다(늦게 온 에코).
//   epoch  = 서버가 상태를 잃을 때마다 새로 정해지는 값. 바뀌면 발표 화면이 자기 위치를 되돌려 준다.
//   origin = 이 명령을 보낸 탭(x-lyra-client). 보낸 탭은 이미 넘겼으므로 에코로 다시 움직이지 않는다.
//   nonce  = 보낸 쪽이 붙인 요청 번호(그대로 돌려준다 — 디버깅·추적용).
//
// 상태 저장소(ctx.present): 설치판은 프로세스 메모리(서버를 다시 켜면 epoch가 바뀐다 — 예전과 같다).
// 클라우드 DO는 SQLite에 둔다 — DO는 WebSocket을 쥔 채 메모리에서 내려갈 수 있어(Hibernation) 모듈 변수가
// 사라지면 epoch가 바뀐 것처럼 보이고, 그 순간 온 휴대폰 리모컨 명령을 발표 화면이 "재시작"으로 보고
// 자기 위치로 덮어쓴다. 저장해 두면 epoch가 이어진다(넘길 때마다 행 1개 — 일요일 수백 행).
import { register } from "./registry.js";
import { actorLabel } from "./access.js";
import { ulid } from "../lib/ulid.js";

// 설치판(프로세스 메모리) 기본값. 서버가 켜질 때마다 새 epoch.
export const EPOCH = ulid();

export function freshPresentState(epoch = ulid()) {
  return {
    service_id: null, index: 0, blackout: false, seq: 0, epoch,
    session_id: null, started_by: null, started_at: null,
  };
}

let memoryState = freshPresentState(EPOCH);
export const memoryPresentStore = {
  load: () => memoryState,
  save: (st) => { memoryState = st; },
};

const storeOf = (ctx) => ctx?.present ?? memoryPresentStore;
// 저장소가 비어 있으면(클라우드 첫 발표) 새 상태를 만들어 저장한다 — epoch가 이때 정해진다.
export function loadPresentState(ctx) {
  const store = storeOf(ctx);
  let st = store.load();
  if (!st) { st = freshPresentState(); store.save(st); }
  return { ...freshPresentState(st.epoch), ...st };
}

function emit(ctx, st, action, nonce) {
  st.seq += 1;
  storeOf(ctx).save(st);
  ctx.events.publish("present", { action, ...st, origin: ctx?.origin ?? null, nonce: nonce ?? null });
  return { ok: true, ...st };
}

// 새 세션: 다른 예배로 바꾸거나(첫 장부터), 처음 시작할 때.
function startSession(st, service_id, ctx) {
  st.service_id = service_id;
  st.index = 0;
  st.blackout = false;
  st.session_id = ulid();
  st.started_by = actorLabel(ctx?.actor) ?? null;
  st.started_at = new Date().toISOString();
}

const nonceProp = { type: "integer", description: "보낸 쪽 요청 번호(에코에 그대로 실린다)" };

register({
  name: "get_presentation_state",
  title: "발표 상태 보기",
  access: "read",
  description: "현재 발표 상태를 반환한다: 발표 중인 예배(service_id)·슬라이드 인덱스·블랙아웃·세션(누가·언제 시작) + seq·epoch.",
  input_schema: { type: "object", properties: {} },
  handler: (_a, ctx) => loadPresentState(ctx),
});

register({
  name: "present_start",
  title: "발표 시작",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 세션을 시작한다(▶ 발표). 발표 화면이 이 예배를 띄운다. 이미 같은 예배를 발표 중이면 위치를 그대로 둔다 " +
    "(발표 창을 하나 더 열어도 1장으로 돌아가지 않는다). 다른 예배면 그 예배의 첫 장(page_index를 주면 그 장)부터 새 세션. " +
    "편집기에서 예배를 열거나 바꾸는 것은 발표에 영향을 주지 않는다 — 발표할 예배를 바꾸는 곳은 여기뿐이다.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      page_index: { type: "integer", description: "시작할 장(0-base). 생략하면 새 세션은 첫 장, 같은 예배면 지금 위치" },
      nonce: nonceProp,
    },
    required: ["service_id"],
  },
  handler: ({ service_id, page_index, nonce }, ctx) => {
    const st = loadPresentState(ctx);
    const same = st.service_id === service_id && !!st.session_id;
    if (!same) startSession(st, service_id, ctx);
    if (page_index != null) { st.index = page_index; st.blackout = false; }
    else if (same) return { ok: true, ...st };   // 같은 예배 · 위치 지정 없음 → 그대로(알림도 없다)
    return emit(ctx, st, same ? "goto" : "start", nonce);
  },
});

register({
  name: "present_goto",
  title: "발표 장 이동",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면을 특정 슬라이드로 이동한다. page_index는 서비스 전체 슬라이드의 0-base 순번. " +
    "blackout을 주면 그 상태로 맞추고(생략 시 해제), 발표 화면이 서버 재시작 뒤 자기 위치를 되돌려줄 때 쓴다. " +
    "service_id가 지금 발표 중인 예배와 다르면 그 예배로 새 세션을 시작한다(편집기는 먼저 확인을 받는다).",
  input_schema: {
    type: "object",
    properties: {
      page_index: { type: "integer", description: "전체 슬라이드 기준 0-base 인덱스" },
      service_id: { type: "string", description: "발표할 서비스(생략 시 현재 유지)" },
      blackout: { type: "boolean", description: "블랙아웃 상태(생략 시 해제)" },
      nonce: nonceProp,
    },
    required: ["page_index"],
  },
  handler: ({ page_index, service_id, blackout, nonce }, ctx) => {
    const st = loadPresentState(ctx);
    if (service_id && (service_id !== st.service_id || !st.session_id)) startSession(st, service_id, ctx);
    st.index = page_index;
    st.blackout = blackout === true;
    return emit(ctx, st, "goto", nonce);
  },
});

register({
  name: "present_set_service",
  title: "발표할 예배 바꾸기(예전 이름)",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "present_start의 예전 이름(스크립트 호환용) — 발표 세션을 시작한다. 같은 예배면 위치를 유지하고, " +
    "다르면 그 예배의 첫 장부터. 편집기는 더 이상 예배를 열 때 이 도구를 부르지 않는다.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" } },
    required: ["service_id"],
  },
  handler: ({ service_id }, ctx) => {
    const st = loadPresentState(ctx);
    if (service_id === st.service_id && st.session_id) return { ok: true, ...st };
    startSession(st, service_id, ctx);
    return emit(ctx, st, "start");
  },
});

register({
  name: "present_blackout",
  title: "발표 화면 끄기·켜기",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면을 검은 화면으로 전환/해제한다.",
  input_schema: {
    type: "object",
    properties: { on: { type: "boolean", default: true }, nonce: nonceProp },
    required: ["on"],
  },
  handler: ({ on, nonce }, ctx) => {
    const st = loadPresentState(ctx);
    st.blackout = !!on;
    return emit(ctx, st, "blackout", nonce);
  },
});

register({
  name: "present_reload",
  title: "발표 화면 새로 고침",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면에 콘텐츠 새로고침을 지시한다(편집 후 반영). 발표할 예배는 바꾸지 않는다.",
  input_schema: { type: "object", properties: {} },
  handler: (_a, ctx) => emit(ctx, loadPresentState(ctx), "reload"),
});
