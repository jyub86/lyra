// 남이 바꾼 것 반영 — "changed" 알림(core/lib/changes.js)을 모았다가 **바뀐 장만** 다시 받는다.
// 편집기와 발표 화면이 같이 쓴다. DOM을 모르는 순수 모듈이다.
//
// 예전엔 알림마다 예배 전체(get_service — 185장 예배면 행 읽기 185 · 약 70KB)를 다시 읽었다. 화면이 셋 열려 있으면
// 한 장을 고칠 때마다 행 읽기 555였고, 다른 예배를 고쳐도(주보 봇이 다음 주 예배를 만들 때도) 지금 보는 예배를 다시 읽었다.
// 이제는:
//   · 다른 예배만 바뀌었으면 아무것도 안 한다.
//   · 내용만 바뀐 장은 get_slides(slide_ids)로 그 장만 받는다(행 읽기 = 장수). 이미 그 rev를 갖고 있으면 받지 않는다.
//   · 지운 장은 목록에서 뺀다(받을 것 없음).
//   · 순서만 바뀌었으면 알림에 실린 새 순서로 목록을 다시 세운다(받을 것 없음 — 내 목록과 같은 장들일 때만).
//   · 모르는 장이 생겼거나 · 순서를 모르거나 · 알림에 목록이 없으면(장을 더하는 도구 등) 예전처럼 전체를 다시 읽는다.

const MAX_FETCH = 100;   // get_slides 한 번의 한도 — 넘으면 전체를 다시 읽는다

// 알림을 모은다. pending = null(없음) | { unknown } | { services: Map(service_id → {full, order, slides: Map, removed: Set}) }
//   order = false | true(바뀌었는데 모양은 모름) | [id…](가장 최근 알림의 새 순서 전체)
export function mergeChange(pending, m) {
  if (pending?.unknown) return pending;
  if (!m || (!m.slides && !m.full)) return { unknown: true };   // 무엇이 바뀌었는지 모른다
  const acc = pending ?? { services: new Map() };
  if (!m.service_id) return acc;                                  // 아무것도 안 바뀌었다
  const s = acc.services.get(m.service_id) ?? { full: false, order: false, slides: new Map(), removed: new Set() };
  if (m.full) s.full = true;
  for (const [id, rev] of Object.entries(m.slides || {})) { s.slides.set(id, Math.max(rev, s.slides.get(id) ?? 0)); s.removed.delete(id); }
  for (const id of m.removed || []) { s.removed.add(id); s.slides.delete(id); }
  // 순서: 새 순서 전체가 오면 그게 최신이다(그 뒤에 지운 장은 아래 planSync가 뺀다). 모양 없이 바뀌었다는 것만 오면 모른다.
  if (Array.isArray(m.order)) s.order = s.order === true ? true : [...m.order].filter((id) => !s.removed.has(id));
  else if (m.order) s.order = true;
  else if (Array.isArray(s.order) && m.removed?.length) s.order = s.order.filter((id) => !s.removed.has(id));
  acc.services.set(m.service_id, s);
  return acc;
}

// 지금 보는 예배에 무엇을 할지. → { kind: "none" } | { kind: "full" } | { kind: "partial", fetch: [id], removed: [id], order?: [id] }
export function planSync(pending, serviceId, slides) {
  if (!pending || !serviceId) return { kind: "none" };
  if (pending.unknown) return { kind: "full" };
  const s = pending.services.get(serviceId);
  if (!s) return { kind: "none" };                  // 다른 예배만 바뀌었다
  if (s.full || s.order === true) return { kind: "full" };
  const have = new Map((slides || []).map((x) => [x.id, x]));
  let order;
  if (Array.isArray(s.order)) {
    // 지운 장을 뺀 내 목록과 같은 장들이어야 그대로 세울 수 있다(아니면 그 사이 장이 생겼다 — 자리를 모른다)
    const keep = (slides || []).filter((x) => !s.removed.has(x.id)).map((x) => x.id);
    const want = new Set(s.order);
    if (want.size !== s.order.length || keep.length !== want.size || keep.some((id) => !want.has(id))) return { kind: "full" };
    if (keep.join(",") !== s.order.join(",")) order = s.order;
  }
  const fetch = [];
  for (const [id, rev] of s.slides) {
    const cur = have.get(id);
    if (!cur) return { kind: "full" };              // 모르는 장 — 그 사이 생겼다(자리를 모른다)
    if (cur.rev == null || cur.rev < rev) fetch.push(id);
  }
  if (fetch.length > MAX_FETCH) return { kind: "full" };
  const removed = [...s.removed].filter((id) => have.has(id));
  if (!fetch.length && !removed.length && !order) return { kind: "none" };   // 이미 다 갖고 있다(내가 바꾼 것 · 먼저 받은 것)
  return { kind: "partial", fetch, removed, ...(order ? { order } : {}) };
}

// partial을 service.slides에 적용한다(자리에서 바꾸기 · 빼기 · 순서 다시 세우기). 바꾼 장 id 목록을 돌려준다.
// 받으려던 장이 그 사이 없어졌으면(missing) null → 부르는 쪽이 전체를 다시 읽는다.
export async function applyPartial(service, plan, callTool) {
  let fresh = [];
  if (plan.fetch.length) {
    const r = await callTool("get_slides", { service_id: service.id, slide_ids: plan.fetch });
    if (r.missing?.length) return null;
    fresh = r.slides || [];
  }
  const byId = new Map(fresh.map((s) => [s.id, s]));
  const gone = new Set(plan.removed);
  let list = (service.slides || [])
    .filter((s) => !gone.has(s.id))
    .map((s) => {
      const f = byId.get(s.id);
      // 받는 동안 내가 더 새 버전을 썼으면 그대로 둔다(늦게 온 답이 내 변경을 덮지 않게).
      return f && !(s.rev != null && f.rev != null && s.rev > f.rev) ? f : s;
    });
  if (plan.order) {
    const at = new Map(list.map((s) => [s.id, s]));
    if (plan.order.length !== list.length || plan.order.some((id) => !at.has(id))) return null;   // 그 사이 목록이 바뀌었다
    list = plan.order.map((id) => at.get(id));
  }
  service.slides = list;
  return [...byId.keys()];
}
