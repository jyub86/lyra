// whoami — 지금 부르는 쪽이 누구로 보이는지(설계 3.7.4, 7.1 ⑤).
// 무인 작업(토요일 주보)의 사전 점검과 시험에 쓴다: 서비스 토큰이 만료됐거나 역할이 틀리면
// 여기서 바로 드러난다. 설치판에서는 { kind: "local", role: "admin" }.
// 런타임 중립: ctx만 본다.
import { register } from "./registry.js";
import { actorLabel } from "./access.js";

// 서비스 토큰 등록 만료(설계 3.7.8): 30일 전부터 warning을 붙인다 — 토요일 주보 cron이 이걸 보고 미리 알린다.
const WARN_DAYS = 30;
function expiry(on, today = new Date()) {
  if (!on) return {};
  const days = Math.floor((Date.parse(`${on}T00:00:00Z`) - Date.parse(today.toISOString().slice(0, 10) + "T00:00:00Z")) / 86400000);
  return {
    expires_on: on,
    expires_in_days: days,
    ...(days <= WARN_DAYS ? { warning: `서비스 토큰 등록이 ${days}일 뒤(${on}) 만료됩니다. 새 토큰을 만들어 등록하세요.` } : {}),
  };
}

// 사람의 Access 로그인이 끝나는 때(클라우드 — Worker가 확인한 토큰 exp). 로그인할 때 정해지고 새로 고쳐도 늘지 않는다
// (Access 세션 24시간). 편집기가 이걸 보고 끝나기 몇 시간 전부터 알린다 — 예배 중에 끝나면 넘기기가 멈춘다.
// auth_expires_in = 남은 초(서버 시계 기준 — 브라우저 시계가 틀려도 남은 시간은 맞게).
function loginExpiry(actor, cloud, now = Date.now()) {
  const exp = cloud?.authExp;
  if (actor?.kind !== "user" || !(exp > 0)) return {};
  return { auth_expires_at: new Date(exp * 1000).toISOString(), auth_expires_in: Math.round(exp - now / 1000) };
}

register({
  name: "whoami",
  title: "나는 누구로 보이나",
  access: "read",
  description: "지금 이 도구를 부르는 쪽(actor)이 누구로 보이는지 돌려준다: 종류(local·user·bot)·id·역할·경로(http·cli·mcp)·클라이언트, " +
    "슬라이드에 남는 이름(updated_by), 읽기 전용 모드 여부, 클라우드면 로그인 서비스(Access 팀 주소 — 편집기 로그아웃이 쓴다)와 " +
    "사람의 로그인이 끝나는 때(auth_expires_at · auth_expires_in 초). " +
    "무인 작업을 시작하기 전 점검용.",
  input_schema: { type: "object", properties: {} },
  handler: (_a, { actor, readonly, local, readonly_info, cloud }) => ({
    kind: actor?.kind ?? null,
    id: actor?.id ?? null,
    role: actor?.role ?? null,
    via: actor?.via ?? null,
    client: actor?.client ?? null,
    updated_by: actorLabel(actor),
    readonly: !!readonly,
    ...(readonly && readonly_info ? { readonly_reason: readonly_info } : {}),
    local: !!local,
    // 클라우드: Cloudflare Access 팀 주소. 편집기 계정 메뉴의 로그아웃이 이 앱과 팀 도메인 두 곳의 로그인 쿠키를 지운다.
    ...(cloud?.accessTeam ? { access_team: cloud.accessTeam } : {}),
    ...expiry(actor?.expires_on),
    ...loginExpiry(actor, cloud),
  }),
});
