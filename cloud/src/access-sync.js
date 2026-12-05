// Cloudflare Access 멤버 정책을 Lyra 멤버 표와 맞추기 — **스위치**(LYRA_ACCESS_SYNC = "1")로만 켠다. 기본은 꺼짐.
//
// 왜: 사람이 Lyra에 들어오려면 ① Access 멤버 정책(편집기 앱과 /mcp 앱이 같이 쓰는 재사용 정책 — 로그인, 그리고 /uploads 미디어는
// Access만 본다) ② DO members 표(역할) 두 곳에 같이 있어야 한다. 꺼져 있으면 멤버 관리 화면이 "Access는 따로"라고 알리고
// 붙여 넣을 명령을 보여 준다(manualPlan). 켜져 있으면 멤버를 더하거나 뺄 때 교회 DO가 정책을 같이 고친다(change).
//
// 설정(전부 `wrangler secret put` — 공개 저장소에 계정 ID·정책 ID·토큰을 적지 않는다):
//   CF_ACCOUNT_ID          계정 ID(32자리 16진수)
//   CF_ACCESS_POLICY_ID    멤버(이메일) 재사용 정책 ID(UUID)
//   CF_ACCESS_SYNC_TOKEN   API 토큰 — 권한 "Account · Access: Apps and Policies · Edit", 이 계정 하나만(cloud/README.md "멤버 관리")
//   LYRA_ACCESS_KEEP       (선택) 쉼표로 이메일 — Lyra 멤버 표에 없어도 정책에서 **절대 빼지 않는다**(오너)
//   LYRA_ACCESS_SYNC       "1"이면 켠다(스위치 — 위 셋이 다 있어야 실제로 켜진다)
//   LYRA_CF_API            (시험용) API 주소 — 가짜 API 서버(e2e-members.js). 사용자 문서에는 적지 않는다.
//
// 안전장치(하나라도 어긋나면 쓰지 않고 이유를 돌려준다):
//   · 고치기 직전에 정책을 **다시 읽는다**(대시보드에서 누가 고쳤어도 그 위에). 같은 DO 안의 호출은 한 줄로 세운다(읽고-고치고-쓰기 경합 방지).
//   · 바꾸는 것은 **이번 변경의 이메일 규칙만**(더한 멤버 더하기 · 뺀 멤버 빼기) — 이메일이 아닌 규칙(서비스 토큰·그룹·도메인 등),
//     exclude·require·세션 시간 같은 나머지 필드는 읽은 그대로 돌려보낸다.
//   · 부르는 사람(관리자 자신)과 LYRA_ACCESS_KEEP 이메일은 빼지 않는다(빼라는 요청이면 거절).
//   · decision이 allow가 아닌 정책(잘못된 정책 ID)은 건드리지 않는다. 쓴 뒤 다시 읽어 결과가 기대와 같은지 확인한다.
//   · 토큰 값은 오류·결과·로그 어디에도 싣지 않는다.

const DEFAULT_API = "https://api.cloudflare.com/client/v4";
const ACCOUNT_RE = /^[0-9a-f]{32}$/i;
const POLICY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// GET 결과에서 PUT으로 돌려보내면 안 되는 읽기 전용 필드. 나머지는 **그대로** 보낸다(모르는 쓰기 필드를 빼서 조용히 초기화하지 않게).
const READ_ONLY_FIELDS = ["id", "uid", "created_at", "updated_at", "app_count", "reusable"];
const TIMEOUT_MS = 10_000;

const lower = (s) => String(s ?? "").trim().toLowerCase();
const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const isEmailRule = (r) => r && typeof r === "object" && Object.keys(r).length === 1 && typeof r.email?.email === "string";
const emailsOf = (include) => new Set((include || []).filter(isEmailRule).map((r) => lower(r.email.email)));
const ruleKind = (r) => (r && typeof r === "object" ? Object.keys(r)[0] || "?" : "?");

export function parseKeep(v) {
  return [...new Set(String(v ?? "").split(",").map(lower).filter((e) => e.includes("@")))];
}

// env → 설정. 화면에 보여 줄 것(어떤 값이 빠졌는지·정책 ID)만 담는다 — 토큰은 있는지만.
export function accessSyncConfig(env = {}) {
  const on = /^(1|true|on|yes)$/i.test(String(env.LYRA_ACCESS_SYNC ?? "").trim());
  const accountId = String(env.CF_ACCOUNT_ID ?? "").trim();
  const policyId = String(env.CF_ACCESS_POLICY_ID ?? "").trim();
  const token = String(env.CF_ACCESS_SYNC_TOKEN ?? "").trim();
  const missing = [];
  if (!ACCOUNT_RE.test(accountId)) missing.push("CF_ACCOUNT_ID");
  if (!POLICY_RE.test(policyId)) missing.push("CF_ACCESS_POLICY_ID");
  if (!token) missing.push("CF_ACCESS_SYNC_TOKEN");
  return {
    switch: on,
    auto: on && missing.length === 0,
    missing_settings: on ? missing : [],   // 스위치는 켰는데 빠진 설정(이름만)
    policy_id: POLICY_RE.test(policyId) ? policyId : null,
    keep: parseKeep(env.LYRA_ACCESS_KEEP),
    api: String(env.LYRA_CF_API || DEFAULT_API).replace(/\/+$/, ""),
    _accountId: accountId, _token: token,
  };
}

// 스위치가 꺼져 있을 때(또는 반영에 실패했을 때) 사람이 할 일 — 화면이 그대로 보여 준다.
// 정책 update는 include를 **통째로 바꾸므로** 멤버 전부 + 남길 이메일을 다 적는다. 이메일이 아닌 규칙은 이쪽에서 모르므로 안내만 한다.
export function manualPlan(memberEmails, cfg, { add = [], remove = [] } = {}) {
  const all = [...new Set([...cfg.keep, ...memberEmails.map(lower)])].sort();
  const id = cfg.policy_id || "<정책 id>";
  const include = all.map((e) => ({ email: { email: e } }));
  const body = JSON.stringify({ name: "<그대로>", decision: "allow", include });
  const todo = [
    ...add.map((e) => `Access에 더하기: ${lower(e)}`),
    ...remove.filter((e) => !cfg.keep.includes(lower(e))).map((e) => `Access에서 빼기: ${lower(e)}`),
  ];
  return {
    todo,
    emails: all,
    commands: [
      `cf zero-trust access policies get ${id}      # 지금 include · 이름 확인`,
      `cf zero-trust access policies update ${id} --body '${body}'`,
    ].join("\n"),
    note: "update는 include를 통째로 바꿉니다 — get 결과에 이메일이 아닌 규칙(서비스 토큰·그룹·도메인 등)이 있으면 include에 그대로 붙이고, " +
      "name은 get에서 본 이름 그대로 적으세요.",
    dashboard: "Cloudflare 대시보드 → Zero Trust → Access → Policies → 멤버(이메일) 정책 → Include의 Emails에 더하거나 빼기 → Save " +
      "(편집기 앱과 /mcp 앱이 같은 정책을 쓰므로 한 번이면 됩니다).",
  };
}

export function createAccessSync({ env = {}, fetchImpl = (...a) => fetch(...a) } = {}) {
  const cfg = accessSyncConfig(env);
  const url = () => `${cfg.api}/accounts/${cfg._accountId}/access/policies/${cfg.policy_id}`;
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  async function api(method, body) {
    let res;
    try {
      res = await fetchImpl(url(), {
        method,
        headers: { authorization: `Bearer ${cfg._token}`, "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw fail("ACCESS_SYNC_FAILED", `Cloudflare API에 닿지 못했습니다(${e?.name === "TimeoutError" ? "시간 초과" : "연결 실패"})`);
    }
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.success || !j.result) {
      const m = j?.errors?.[0]?.message ? String(j.errors[0].message).slice(0, 160) : "";
      const hint = res.status === 401 || res.status === 403 ? " — 토큰 권한(Access: Apps and Policies · Edit)·만료를 확인하세요" : "";
      throw fail("ACCESS_SYNC_FAILED", `Cloudflare API ${method} ${res.status}${m ? `: ${m}` : ""}${hint}`);
    }
    return j.result;
  }

  function checkPolicy(pol) {
    if (pol.decision !== "allow") throw fail("ACCESS_SYNC_FAILED", `정책의 decision이 allow가 아닙니다(${pol.decision}) — CF_ACCESS_POLICY_ID가 멤버 정책인지 확인하세요`);
    if (!Array.isArray(pol.include)) throw fail("ACCESS_SYNC_FAILED", "정책에 include 목록이 없습니다");
  }

  function body(pol, include) {
    const b = { ...pol, include };
    for (const k of READ_ONLY_FIELDS) delete b[k];
    return b;
  }

  // 이번 변경만 반영한다: add = 정책에 없으면 더할 이메일, remove = 정책에 있으면 뺄 이메일.
  // protect = 절대 빼지 않을 이메일(부르는 사람) — LYRA_ACCESS_KEEP과 합친다. 빼라는 목록에 들어 있으면 거절한다.
  async function change({ add = [], remove = [], protect = [] } = {}) {
    if (!cfg.auto) throw fail("ACCESS_SYNC_OFF", "Access 자동 맞추기가 꺼져 있습니다");
    const keep = new Set([...cfg.keep, ...protect.map(lower)]);
    const rmWanted = [...new Set(remove.map(lower))];
    const kept = rmWanted.filter((e) => keep.has(e));
    return serial(async () => {
      const pol = await api("GET");
      checkPolicy(pol);
      const before = emailsOf(pol.include);
      const rm = new Set(rmWanted.filter((e) => !keep.has(e) && before.has(e)));
      const toAdd = [...new Set(add.map(lower))].filter((e) => e.includes("@") && !before.has(e));
      if (!rm.size && !toAdd.length) return { changed: false, added: [], removed: [], kept, policy_name: pol.name };
      const next = pol.include.filter((r) => !(isEmailRule(r) && rm.has(lower(r.email.email))));
      for (const e of toAdd) next.push({ email: { email: e } });
      if (!next.length) throw fail("ACCESS_SYNC_FAILED", "정책 include가 비게 됩니다 — 쓰지 않았습니다");
      for (const e of keep) if (before.has(e) && !emailsOf(next).has(e)) throw fail("ACCESS_SYNC_FAILED", `지키는 이메일이 빠지게 됩니다(${e}) — 쓰지 않았습니다`);
      await api("PUT", body(pol, next));
      // 쓴 뒤 다시 읽어 확인: 이메일 집합 · 이메일이 아닌 규칙 수 · 이름 · decision이 기대와 같아야 한다.
      const after = await api("GET");
      const want = emailsOf(next), got = emailsOf(after.include);
      const same = want.size === got.size && [...want].every((e) => got.has(e))
        && (after.include || []).filter((r) => !isEmailRule(r)).length === next.filter((r) => !isEmailRule(r)).length
        && after.name === pol.name && after.decision === pol.decision;
      if (!same) throw fail("ACCESS_SYNC_FAILED", "정책을 썼지만 다시 읽은 결과가 기대와 다릅니다 — 대시보드에서 확인하세요");
      return { changed: true, added: toAdd, removed: [...rm], kept, policy_name: pol.name };
    });
  }

  // 지금 정책과 멤버 표가 얼마나 다른가(화면의 "Access 확인"). 쓰지 않는다.
  async function status(memberEmails) {
    if (!cfg.auto) throw fail("ACCESS_SYNC_OFF", "Access 자동 맞추기가 꺼져 있습니다");
    const pol = await serial(() => api("GET"));
    checkPolicy(pol);
    const inPolicy = emailsOf(pol.include);
    const members = new Set(memberEmails.map(lower));
    return {
      policy_name: pol.name,
      emails_in_policy: inPolicy.size,
      missing: [...members].filter((e) => !inPolicy.has(e)).sort(),                       // 멤버인데 Access에 없다 → 로그인 못 한다
      extra: [...inPolicy].filter((e) => !members.has(e) && !cfg.keep.includes(e)).sort(), // Access에만 있다 → 로그인은 되고 Lyra가 거절(미디어는 보인다)
      kept: cfg.keep.filter((e) => inPolicy.has(e)),
      other_rules: pol.include.filter((r) => !isEmailRule(r)).map(ruleKind),
    };
  }

  return { config: cfg, change, status };
}
