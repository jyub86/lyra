// 배포 설정의 자동 정리 스위치를 한 줄로 — deploy-config.js(만들 때)와 show-deploy-vars.js(배포 직전)가 같이 찍는다.
/** 배포할 자동 정리 스위치 한 줄 */
export function cleanupLine(vars) {
  const m = String(vars?.LYRA_MEDIA_CLEANUP ?? "").trim().toLowerCase() || "off";
  const max = vars?.LYRA_MEDIA_CLEANUP_MAX ?? "10(기본)";
  const clock = vars?.LYRA_MEDIA_CLEANUP_CLOCK_DAYS ? ` · 시험 시계 +${vars.LYRA_MEDIA_CLEANUP_CLOCK_DAYS}일` : "";
  return m === "off" ? "자동 정리 스위치: off(꺼짐 — 아무것도 지우지 않는다)"
    : `자동 정리 스위치: ${m}${m === "delete" ? ` (하룻밤 ${max}개까지 실제로 지운다)` : " (기록만)"}${clock}`;
}


/** 비교용 짧은 값 — "off" · "report" · "delete(하룻밤 10개)" (지난번 운영 설정과 다른지 본다) */
export function switchSummary(vars) {
  const m = String(vars?.LYRA_MEDIA_CLEANUP ?? "").trim().toLowerCase() || "off";
  if (m !== "delete") return m;
  return `delete(하룻밤 ${vars?.LYRA_MEDIA_CLEANUP_MAX ?? 10}개)`;
}

/** deploy-config.js가 파일 첫머리에 남기는 바뀜 줄 */
export const CHANGE_RE = /^\/\/ 자동 정리 스위치 바뀜: (.+)$/m;
