// 도구 호출 한 번이 바꾼 것 — "changed" 알림에 실어 다른 화면이 **바뀐 장만** 다시 받게 한다.
// (예전엔 알림이 "뭔가 바뀜"뿐이라 편집기·발표 화면이 쓰기마다 예배 전체(185장 ≈ 행 읽기 185)를 다시 읽었다)
//
// 도구 정의에 changes: true가 있는 도구만 이걸 받는다(ctx.changes) — "내 변경을 빠짐없이 적는다"는 약속이다.
// 없는 도구는 알림에 아무것도 안 실리고, 받는 쪽은 예전처럼 예배 전체를 다시 읽는다(장을 더하는 도구 등 — 안전한 기본값).
//
// 알림 모양(받는 쪽: client/shared/live-sync.js):
//   { slides: { <id>: rev } }                          — 아무것도 안 바뀜(service_id 없음)
//   { service_id, slides: { <id>: rev }, removed?: [id], order?: true | [id…] }   — order 배열 = 그 예배의 새 순서 전체
//   { service_id, full: true }                         — 그 예배를 통째로 다시 읽어야 한다(너무 많이 바뀜·장 추가)
//   (slides 없음)                                      — 모른다 → 받는 쪽은 지금 보는 예배를 다시 읽는다
// 런타임 중립(아무것도 import하지 않는다).

export const MAX_CHANGED = 200;   // 이보다 많이 바뀌면 목록 대신 full(알림 크기 · 받는 쪽 get_slides 한도 100장 × 2)
export const MAX_ORDER = 1000;    // 순서 목록은 이 장수까지만 싣는다(id 26자 × 1,000 ≈ 30KB) — 넘으면 order: true(받는 쪽이 다시 읽는다)

export function createChangeLog() {
  let service;              // undefined = 아직 없음, string = 그 예배 하나
  let many = false;         // 예배 둘 이상 → 자세히 알릴 수 없다(받는 쪽이 다시 읽는다)
  let full = false;
  let order = false;        // false | true(바뀜 — 모양은 모름) | [id…](새 순서 전체)
  const slides = new Map(); // id → rev
  const removed = new Set();
  const touch = (serviceId) => {
    if (!serviceId) { many = true; return; }
    if (service === undefined) service = serviceId;
    else if (service !== serviceId) many = true;
  };
  return {
    // 내용이 바뀐 장들 — { id: 새 rev }
    slides(serviceId, revs) {
      touch(serviceId);
      for (const [id, rev] of Object.entries(revs || {})) if (rev != null) { slides.set(id, rev); removed.delete(id); }
    },
    removed(serviceId, ids) {
      touch(serviceId);
      for (const id of ids || []) { removed.add(id); slides.delete(id); }
    },
    // ids = 새 순서 전체(알면). 받는 쪽은 자기 목록과 같은 장들이면 다시 읽지 않고 그대로 세운다.
    order(serviceId, ids = null) { touch(serviceId); order = Array.isArray(ids) && ids.length <= MAX_ORDER ? [...ids] : true; },
    // 장을 더하는 등 목록으로 알릴 수 없는 변경 — 그 예배를 다시 읽게 한다.
    full(serviceId) { touch(serviceId); full = true; },
    summary() {
      if (many) return {};
      if (service === undefined) return { slides: {} };
      if (full || slides.size + removed.size > MAX_CHANGED) return { service_id: service, full: true };
      return {
        service_id: service,
        slides: Object.fromEntries(slides),
        ...(removed.size ? { removed: [...removed] } : {}),
        ...(order ? { order } : {}),
      };
    },
  };
}

// 이벤트 버스의 "changed" → WebSocket 메시지(설치판 adapters/ws.js · 클라우드 church.js가 같이 쓴다). 아는 필드만 싣는다.
export function changedMessage(info = {}) {
  const m = { type: "changed", tool: info.tool, origin: info.origin ?? null };
  for (const k of ["service_id", "slides", "removed", "order", "full"]) if (info[k] !== undefined) m[k] = info[k];
  return m;
}
