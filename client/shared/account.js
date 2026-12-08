// 계정 메뉴(클라우드 편집기) — 누가 로그인했나 · 로그아웃 주소 · 로그아웃 확인 문장.
// DOM을 모르는 순수 함수만 둔다(시험: tests/account.test.js). 편집기만 쓴다 — 발표 화면·공개 보기 링크에는 로그아웃이 없다.
//
// 로그인·로그아웃은 Cloudflare Access가 한다(이메일로 받은 코드). Lyra 서버에는 세션이 없다 — 지울 것은 Access 쿠키뿐이다.
// Access는 로그인하면 CF_Authorization 쿠키를 두 곳에 둔다: 이 앱 호스트(앱 토큰)와 팀 도메인(<팀>.cloudflareaccess.com —
// 같은 계정의 모든 Access 앱이 함께 쓰는 로그인). 로그아웃은 두 곳의 로그아웃 주소를 returnTo로 잇는다:
//   ① <이 앱>/cdn-cgi/access/logout  → 이 호스트의 쿠키를 지우고 세션을 끊는다
//   ② <팀>/cdn-cgi/access/logout     → 팀 도메인의 쿠키를 지운다
//   ③ <이 앱>/editor/               → 쿠키가 둘 다 없으니 Access 로그인 화면(다시 로그인하면 편집기로 돌아온다)
// 왜 둘 다: Cloudflare 문서상 어느 주소든 세션을 끊지만 이미 낸 토큰은 20~30초 뒤에야 거절된다. ①만 하고 바로 ③으로 오면
// 팀 도메인에 남은 쿠키로 코드 없이 다시 로그인될 수 있다(로그아웃을 눌렀는데 편집기가 그대로 다시 뜬다).
// returnTo는 같은 Access 계정의 팀 주소·앱 주소만 받는다(그 밖은 400). 팀 주소를 모르면(wrangler dev 등) ①→③만 잇는다.
// 이 주소들은 Access가 앞에서 처리한다 — 로그인이 이미 끝난(만료된) 탭에서 눌러도 로그인 화면을 거치지 않고 바로 로그아웃된다.

export const ROLE_KO = { admin: "관리자", editor: "편집자", reviewer: "검토자", automation: "자동화" };

const TEAM_RE = /^https:\/\/[a-z0-9.-]+$/i;   // whoami.access_team — 스킴·호스트만(경로·쿼리 없음)

export function logoutUrl(origin, team) {
  const back = `${origin}/editor/`;
  const t = typeof team === "string" ? team.replace(/\/+$/, "") : "";
  const next = TEAM_RE.test(t) ? `${t}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(back)}` : back;
  return `${origin}/cdn-cgi/access/logout?returnTo=${encodeURIComponent(next)}`;
}

// 상단바 동그라미 글자 — 사람은 이메일 첫 글자(대문자), 서비스 토큰(봇)은 🤖.
export function accountBadge(w) {
  if (w?.kind === "bot") return "🤖";
  const c = String(w?.id || "").trim().charAt(0);
  return c ? c.toUpperCase() : "?";
}

// 로그아웃 직전 확인 문장. s = 편집기가 모은 사실:
//   unsaved       = 기다려도 서버에 닿지 않은 저장 수(오프라인 등 — 로그아웃하면 사라진다)
//   template      = 템플릿 디자인을 고치는 중(저장 전 초안 — 이 탭에만 있다)
//   presenterHere = 이 브라우저에 열린 발표 화면 수(로그아웃은 이 브라우저 전체의 로그인 쿠키를 지운다 → 그 창도 서버와 끊긴다)
//   presentLive   = 어딘가에 발표 화면이 켜져 있다(서버가 알려 준 "발표중")
//   relogin       = "다시 로그인"으로 왔다(로그인 끝나기 전 안내 띠 · 세션 고르기 창) — 문장만 다르다
// 돌려줌: { text, warn } — warn이면 무언가 사라지거나 끊긴다(확인창 문장도 "그래도"로 묻는다).
export function logoutQuestion(s = {}) {
  const warns = [];
  if (s.unsaved > 0) warns.push(`⚠️ 아직 저장되지 않은 변경이 ${s.unsaved}건 있습니다 — 지금 로그아웃하면 사라집니다.`);
  if (s.template) warns.push("⚠️ 템플릿 디자인을 고치는 중입니다(아직 저장 안 함) — 로그아웃하면 사라집니다. 먼저 「템플릿에 저장」을 누르세요.");
  if (s.presenterHere > 0) {
    warns.push(s.relogin
      ? "⚠️ 이 브라우저에 발표 화면이 열려 있습니다. 다시 로그인하는 동안(이메일 코드를 넣을 때까지) 그 창의 로그인도 풀립니다 — 이미 띄운 슬라이드는 계속 넘길 수 있지만 " +
        "고친 내용·휴대폰 리모컨·아직 안 받은 영상은 그동안 오지 않습니다. 코드를 넣어 다시 들어오면 그 창도 새 로그인으로 이어집니다. 예배 중이면 끝난 뒤에 하세요."
      : "⚠️ 이 브라우저에 발표 화면이 열려 있습니다. 로그아웃하면 그 창의 로그인도 함께 풀립니다 — 이미 띄운 슬라이드는 계속 넘길 수 있지만 " +
        "고친 내용·휴대폰 리모컨·아직 안 받은 영상은 더 이상 오지 않고, 새로 고치면 로그인 화면이 됩니다. 예배가 끝난 뒤 로그아웃하세요.");
  }
  // 다시 로그인하는 동안 이 기기(리모컨·편집기)는 넘기지 못한다 — 다른 기기에서 발표 중이면 그대로 알리고 [취소]에 포커스(위험 확인).
  // 로그아웃은 예전 그대로(발표가 이어진다는 한 줄만 — 로그아웃하려고 누른 사람에게는 그게 목적이다).
  if (s.relogin && !s.presenterHere && s.presentLive) {
    warns.push("⚠️ 지금 발표 중입니다. 다시 로그인하는 동안 이 기기의 넘기기는 이메일 코드를 넣을 때까지 멈춥니다 — 예배 중이면 끝난 뒤에 하세요.");
  }
  // relogin = 로그인이 곧 끝나서(또는 끝나서) "다시 로그인"을 눌렀다 — 하는 일은 로그아웃과 같고(이 경로가 새 24시간을 받는 유일한 길) 말만 다르다.
  const title = s.relogin ? (warns.length ? "그래도 지금 다시 로그인할까요?" : "다시 로그인할까요?")
    : (warns.length ? "그래도 로그아웃할까요?" : "로그아웃할까요?");
  const body = [s.relogin
    ? "지금 로그인을 끝내고 로그인 화면으로 갑니다. 이메일로 받은 코드를 넣으면 그때부터 24시간 동안 쓸 수 있습니다."
    : "이 브라우저의 Lyra 로그인이 끝나고 로그인 화면으로 갑니다. 다시 들어오려면 이메일로 받은 코드를 넣습니다."];
  if (!s.presenterHere && s.presentLive) body.push("다른 기기에서 켜 둔 발표 화면은 그대로 이어집니다.");
  if (warns.length) body.push("", ...warns);
  // title·message = 앱 안 확인창(client/shared/dialog.js), text = 한 덩어리(예전 모양 — 시험·기록용)
  return { title, message: body.join("\n"), text: [title, "", ...body].join("\n"), warn: warns.length > 0 };
}
