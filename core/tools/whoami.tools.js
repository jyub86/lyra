// whoami — 지금 부르는 쪽이 누구로 보이는지(설계 3.7.4, 7.1 ⑤).
// 무인 작업(토요일 주보)의 사전 점검과 시험에 쓴다: 서비스 토큰이 만료됐거나 역할이 틀리면
// 여기서 바로 드러난다. 설치판에서는 { kind: "local", role: "admin" }.
// 런타임 중립: ctx만 본다.
import { register } from "./registry.js";
import { actorLabel } from "./access.js";

register({
  name: "whoami",
  title: "나는 누구로 보이나",
  access: "read",
  description: "지금 이 도구를 부르는 쪽(actor)이 누구로 보이는지 돌려준다: 종류(local·user·bot)·id·역할·경로(http·cli·mcp)·클라이언트, " +
    "슬라이드에 남는 이름(updated_by), 읽기 전용 모드 여부. 무인 작업을 시작하기 전 점검용.",
  input_schema: { type: "object", properties: {} },
  handler: (_a, { actor, readonly, local }) => ({
    kind: actor?.kind ?? null,
    id: actor?.id ?? null,
    role: actor?.role ?? null,
    via: actor?.via ?? null,
    client: actor?.client ?? null,
    updated_by: actorLabel(actor),
    readonly: !!readonly,
    local: !!local,
  }),
});
