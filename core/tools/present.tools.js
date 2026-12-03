// Presentation-control tools (design §8-2). A single in-process "current
// presentation" state. Writers publish on the event bus; the WebSocket adapter
// relays to presenter clients. Tools stay transport-agnostic.
//
// 발표 화면은 **로컬 우선**으로 움직인다(키를 누르면 먼저 화면을 넘기고 서버에 알린다).
// 그래서 상태에 순서 번호를 붙여 내보낸다:
//   seq    = 상태가 바뀔 때마다 +1. 발표 화면은 이미 본 것보다 낮은 seq를 버린다(늦게 온 에코).
//   epoch  = 서버가 켜질 때마다 새로 정해지는 값. 바뀌면 서버가 재시작된 것 → seq를 처음부터 다시 본다.
//   origin = 이 명령을 보낸 탭(x-lyra-client). 보낸 탭은 이미 넘겼으므로 에코로 다시 움직이지 않는다.
//   nonce  = 보낸 쪽이 붙인 요청 번호(그대로 돌려준다 — 디버깅·추적용).
import { register } from "./registry.js";
import { ulid } from "../lib/ulid.js";

// Module-level singleton: survives across tool calls within the server process.
export const EPOCH = ulid();
const current = { service_id: null, index: 0, blackout: false, seq: 0, epoch: EPOCH };

function emit(events, action, ctx, nonce) {
  current.seq += 1;
  events.publish("present", { action, ...current, origin: ctx?.origin ?? null, nonce: nonce ?? null });
  return { ok: true, ...current };
}

const nonceProp = { type: "integer", description: "보낸 쪽 요청 번호(에코에 그대로 실린다)" };

register({
  name: "get_presentation_state",
  title: "발표 상태 보기",
  access: "read",
  description: "현재 발표 상태(서비스/슬라이드 인덱스/블랙아웃 + seq·epoch)를 반환한다.",
  input_schema: { type: "object", properties: {} },
  handler: () => ({ ...current }),
});

register({
  name: "present_goto",
  title: "발표 장 이동",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면을 특정 슬라이드로 이동한다. page_index는 서비스 전체 슬라이드의 0-base 순번. " +
    "blackout을 주면 그 상태로 맞추고(생략 시 해제), 발표 화면이 서버 재시작 뒤 자기 위치를 되돌려줄 때 쓴다.",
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
    if (service_id) current.service_id = service_id;
    current.index = page_index;
    current.blackout = blackout === true;
    return emit(ctx.events, "goto", ctx, nonce);
  },
});

register({
  name: "present_set_service",
  title: "발표할 예배 바꾸기",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 대상 서비스를 지정한다. 현재와 다르면 첫 슬라이드로 이동하고 발표 화면이 따라온다(같으면 유지). " +
    "편집기가 현재 예배를 발표 화면과 동기화하는 데 쓴다 — 새 예배를 열면 발표 화면·새로고침도 그 예배를 따라간다.",
  input_schema: {
    type: "object",
    properties: { service_id: { type: "string" } },
    required: ["service_id"],
  },
  handler: ({ service_id }, ctx) => {
    if (service_id === current.service_id) return { ok: true, ...current };
    current.service_id = service_id;
    current.index = 0;
    current.blackout = false;
    return emit(ctx.events, "goto", ctx);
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
    current.blackout = !!on;
    return emit(ctx.events, "blackout", ctx, nonce);
  },
});

register({
  name: "present_reload",
  title: "발표 화면 새로 고침",
  access: "change",
  live: true,     // 발표 화면만 움직인다 — "changed" 없음, 읽기 전용 모드에서도 허용
  remote: false,  // 예배 중 LLM이 화면을 넘기면 안 된다(설계 3.7.4)
  description: "발표 화면에 콘텐츠 새로고침을 지시한다(편집 후 반영).",
  input_schema: { type: "object", properties: {} },
  handler: (_a, ctx) => emit(ctx.events, "reload", ctx),
});
