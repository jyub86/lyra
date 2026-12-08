// 클라우드 로그인이 끝나는 때 미리 알리기 — DOM을 모르는 순수 함수만(시험: tests/login-expiry.test.js).
//
// 클라우드 Lyra의 로그인은 Cloudflare Access가 한다(이메일로 받은 코드). Access 세션은 24시간이고 끝나는 때는 **로그인할 때 정해진다** —
// 새로 고쳐도 늘지 않는다. 예배 중에 끝나면: 이미 띄운 발표 창은 자기 키로는 넘어가지만, 편집기·휴대폰 리모컨의 넘기기가 서버에 닿지 않고
// (소켓은 AUTH_EXPIRED, HTTP는 Access가 로그인 화면으로 돌린다) 다른 화면이 따라오지 않는다. 새로 고치면 로그인 화면이 된다.
// 그래서 끝나기 몇 시간 전부터 알리고, "다시 로그인"(로그아웃 → 이메일 코드)으로 새 24시간을 받게 한다.
//
// 언제 알리나(오너 결정 2026-12-08 — Access 설정은 그대로, 알리기만):
//   · 끝나기 6시간 전부터 = "soon" — 편집기 위쪽 띠(✕로 닫을 수 있다) + ▶ 발표 세션 고르기 창의 한 줄.
//   · ✕로 닫았으면 1시간 전에 한 번 더 띄운다("last" — 마지막 한 번). 그 밖에는 다시 띄우지 않는다(잔소리 없음).
//   · 끝났으면 = "expired" — 닫을 수 없는 띠(넘기기·저장이 실패할 때도 같은 띠를 다시 보인다 — 창을 겹겹이 띄우지 않는다).
//   그 밖(6시간보다 많이 남음 · 끝나는 때를 모름 · 설치판 · 서비스 토큰)에는 아무것도 안 보인다.

export const WARN_BEFORE_MS = 6 * 3600 * 1000;
export const LAST_CALL_MS = 3600 * 1000;

// whoami → 이 브라우저 시계로 본 끝나는 때(ms). auth_expires_in(서버가 잰 남은 초)을 받은 때에 더한다 —
// 브라우저 시계가 몇 분 틀려도 "남은 시간"은 맞다(보여 주는 시각은 이 기기 시계 — 그 사람이 보는 시계).
export function loginDeadline(w, receivedAt = Date.now()) {
  if (!w || w.kind !== "user") return null;
  if (Number.isFinite(w.auth_expires_in)) return receivedAt + w.auth_expires_in * 1000;
  const t = Date.parse(w.auth_expires_at || "");
  return Number.isFinite(t) ? t : null;
}

// "none" | "soon" | "last" | "expired"
export function loginStage(deadline, now = Date.now()) {
  if (!Number.isFinite(deadline)) return "none";
  const left = deadline - now;
  if (left <= 0) return "expired";
  if (left <= LAST_CALL_MS) return "last";
  if (left <= WARN_BEFORE_MS) return "soon";
  return "none";
}

// 보여 줄 단계: 닫은 단계(dismissed)보다 높은 단계만 다시 띄운다. soon을 닫으면 last에서 한 번 더, last를 닫으면 끝날 때까지 없음.
const RANK = { none: 0, soon: 1, last: 2, expired: 3 };
export function bannerStage(stage, dismissed = "none") {
  if (stage === "expired") return "expired";
  if (stage === "none") return "none";
  return RANK[stage] > RANK[dismissed || "none"] ? stage : "none";
}

// "오늘 오전 10:12" · "내일 오후 3:05" · "12월 9일 오전 9:00"
export function clockText(deadline, now = Date.now()) {
  const d = new Date(deadline);
  const h = d.getHours(), m = d.getMinutes();
  const t = `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${String(m).padStart(2, "0")}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date(now))) / 86400000);
  const when = diff === 0 ? "오늘" : diff === 1 ? "내일" : diff === -1 ? "어제" : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  return `${when} ${t}`;
}

export const RELOGIN_HINT = "다시 로그인하면 그때부터 24시간 동안 쓸 수 있습니다 — 이메일로 받은 코드를 넣어야 합니다.";

// 띠·세션 고르기 창에 쓰는 문장.
// 끝나는 때를 모르면(whoami를 못 받았는데 서버가 로그인 끝남이라 했다) 시각 없이 말한다.
export function loginText(stage, deadline, now = Date.now()) {
  const known = Number.isFinite(deadline) && deadline > 0;
  if (stage === "expired") {
    return `로그인이 ${known ? `${clockText(deadline, now)}에 ` : ""}끝났습니다. 넘기기·저장이 서버에 닿지 않습니다 — 다시 로그인하세요.`;
  }
  if (!known) return "";
  const at = clockText(deadline, now);
  if (stage === "soon" || stage === "last") {
    return `로그인이 ${at}에 끝납니다. 예배 중에 끝나면 넘기기가 멈출 수 있어요.`;
  }
  return "";
}

// 실패한 호출이 "로그인이 끝나서"인가.
//   · 소켓 넘기기가 AUTH_EXPIRED
//   · HTTP가 Access 로그인 화면으로 돌려졌다(api.js가 AUTH_LOST로 표시 — 따라간 응답이 JSON이 아니거나 redirected)
//   · 연결 자체가 실패했는데(fetch TypeError — 다른 출처 로그인 화면으로 가다 CORS에 막힌 것과 오프라인이 똑같이 보인다)
//     끝나는 때가 이미 지났다 — 그때만 로그인 탓으로 본다(오프라인을 로그인 탓으로 오해하지 않게).
export function isAuthLost(e, deadline, now = Date.now()) {
  if (!e) return false;
  if (e.code === "AUTH_EXPIRED" || e.code === "AUTH_LOST") return true;
  if (e.status === 401) return true;
  const network = e.name === "TypeError" || e.code === "NETWORK";
  return network && Number.isFinite(deadline) && now >= deadline;
}
