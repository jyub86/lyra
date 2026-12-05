// 시험용 가짜 Cloudflare API — Access 재사용 정책 하나(GET · PUT /accounts/<id>/access/policies/<id>)만 흉내 낸다.
// members.test.js(fetch 대신 handle을 직접)와 e2e-members.js(Bun.serve로 띄워 wrangler dev의 DO가 부르게)가 같이 쓴다.
// 진짜 API처럼: 토큰이 틀리면 403, PUT은 include를 **통째로** 바꾸고 나머지 필드도 받은 대로 바꾼다, 읽기 전용 필드를 보내면 400.
export const FAKE_ACCOUNT = "0123456789abcdef0123456789abcdef";
export const FAKE_POLICY = "11111111-2222-4333-8444-555555555555";
export const FAKE_TOKEN = "fake-access-token-not-real";

export function createFakePolicyApi({ policy, token = FAKE_TOKEN, account = FAKE_ACCOUNT, id = FAKE_POLICY } = {}) {
  const state = {
    policy: structuredClone(policy ?? {
      id, name: "Lyra 멤버(합성)", decision: "allow", reusable: true, app_count: 2,
      include: [{ email: { email: "owner@example.org" } }, { email: { email: "admin@example.org" } }, { service_token: { token_id: "st-1" } }],
      exclude: [], require: [], session_duration: "24h",
      created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
    }),
    calls: [],
    failNextPut: null,      // 숫자(HTTP 상태)를 넣으면 다음 PUT 한 번을 실패시킨다
    tamperAfterPut: false,  // PUT 뒤 GET이 다른 값을 돌려주게(쓰기 확인 시험)
    seenAuth: new Set(),
  };
  const ok = (result) => Response.json({ success: true, errors: [], messages: [], result });
  const err = (status, message) => Response.json({ success: false, errors: [{ code: status, message }], messages: [], result: null }, { status });
  async function handle(req) {
    const url = new URL(req.url);
    const auth = req.headers.get("authorization") || "";
    state.seenAuth.add(auth);
    state.calls.push(`${req.method} ${url.pathname}`);
    if (auth !== `Bearer ${token}`) return err(403, "Authentication error");
    if (url.pathname !== `/client/v4/accounts/${account}/access/policies/${id}`) return err(404, "not found");
    if (req.method === "GET") {
      if (state.tamperAfterPut && state.calls.filter((c) => c.startsWith("PUT")).length) {
        return ok({ ...state.policy, include: state.policy.include.slice(1) });
      }
      return ok(state.policy);
    }
    if (req.method === "PUT") {
      if (state.failNextPut) { const s = state.failNextPut; state.failNextPut = null; return err(s, "simulated failure"); }
      const b = await req.json();
      for (const k of ["id", "created_at", "updated_at", "app_count", "reusable"]) if (k in b) return err(400, `read-only field: ${k}`);
      if (!b.name || !b.decision || !Array.isArray(b.include) || !b.include.length) return err(400, "name, decision, include required");
      state.policy = { ...b, id, reusable: true, app_count: state.policy.app_count, created_at: state.policy.created_at, updated_at: new Date().toISOString() };
      return ok(state.policy);
    }
    return err(405, "method not allowed");
  }
  return { state, handle, fetchImpl: (input, init) => handle(new Request(input, init)), emails: () => state.policy.include.filter((r) => r.email).map((r) => r.email.email).sort() };
}

export const fakeEnv = (extra = {}) => ({
  LYRA_ACCESS_SYNC: "1", CF_ACCOUNT_ID: FAKE_ACCOUNT, CF_ACCESS_POLICY_ID: FAKE_POLICY, CF_ACCESS_SYNC_TOKEN: FAKE_TOKEN,
  LYRA_CF_API: "https://api.example.invalid/client/v4", ...extra,
});
