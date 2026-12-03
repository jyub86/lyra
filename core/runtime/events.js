// 이벤트 버스 — 프로세스 안 구현. 외부 의존성이 없어서 Durable Object 안에서도 그대로 쓸 수 있다
// (DO에선 구독자가 WebSocket 방이 된다). 인터페이스는 core/runtime/index.js 참고.
export function createEventBus() {
  const topics = new Map();   // topic → Set<fn>
  return {
    publish(topic, payload) {
      const subs = topics.get(topic);
      if (!subs) return;
      for (const fn of [...subs]) {
        // 구독자 하나가 던져도 나머지·발행한 쪽은 계속 간다 — 발행은 이미 커밋된 쓰기 뒤에 일어난다.
        try { fn(payload); } catch (e) { console.error(`[events] ${topic} 구독자 오류:`, e?.message || e); }
      }
    },
    subscribe(topic, fn) {
      if (!topics.has(topic)) topics.set(topic, new Set());
      topics.get(topic).add(fn);
      return () => topics.get(topic)?.delete(fn);
    },
  };
}
