// 올린 파일 보관함 도구(클라우드 전용 — cloud/src/media-library.js). 편집기 "올린 파일" 창이 쓴다.
// 편집자·관리자만(min_role editor) — 검토자(방송실 PC)·자동화 봇·공개 보기 링크는 목록을 못 본다.
// 원격 MCP에는 내놓지 않는다(remote:false — 새 MCP 도구 없음). "changed"를 방송하지 않는다(church.js MEDIA_TOOL_NAMES).
import { register } from "../../core/tools/registry.js";
import { listMedia, useMedia, refreshUsage, PAGE, BUDGET, LIST_BUDGET } from "./media-library.js";
import { retentionContext, cleanupReport } from "./media-cleanup.js";

// 정리 작업 스위치(LYRA_MEDIA_CLEANUP)는 교회 DO가 ctx.cloud.cleanup으로 준다 — 없으면(시험 등) 꺼짐
const modeOf = (ctx) => ctx.cloud?.cleanup?.mode || "off";
const clockOf = (ctx) => ctx.cloud?.cleanup?.now || (() => new Date());

register({
  name: "list_media",
  title: "올린 파일 보기",
  access: "read",
  min_role: "editor",
  remote: false,
  description: `이미 올린 영상·음원·이미지를 최신순으로 ${PAGE}개씩(PPT 라이브러리 그림 제외). 이름·크기·올린 날·쓰는 예배·보관(자동 삭제까지 남은 날). ` +
    "kind = video | audio | image · query = 이름·예배 제목·트랙 이름 · offset = 더 보기(next_offset) · urls = 그 주소들만(이미 쓰는 자리의 보관 표시).",
  input_schema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["video", "audio", "image"] },
      kinds: { type: "array", items: { type: "string", enum: ["video", "audio", "image"] }, maxItems: 3 },
      query: { type: "string" },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      urls: { type: "array", items: { type: "string" }, maxItems: 200 },
      refresh: { type: "boolean", description: "true = 쓰는 곳만 이어 세고 목록은 주지 않는다({usage_pending}) — 편집기 창이 남은 것을 셀 때" },
    },
  },
  handler: (args, ctx) => {
    const { db } = ctx;
    // 바뀐 예배만 다시 훑는다(트리거가 표시한 것) — 남으면 pending > 0, 다음 호출이 이어 한다.
    // 요청 하나가 DO CPU 10ms를 넘지 않게: 목록을 주는 호출은 장 LIST_BUDGET개까지만, 이어 세기(refresh)는 BUDGET개까지(스테이징 실측).
    const now = clockOf(ctx);
    if (args.refresh) return { usage_pending: refreshUsage(db, { budget: BUDGET, now }).pending };
    const usage = refreshUsage(db, { budget: LIST_BUDGET, now });
    const rc = retentionContext(db, modeOf(ctx), now());
    return { ...listMedia(db, args, { rc, now }), usage_pending: usage.pending, cleanup: { mode: rc.mode, since: rc.since, policy: rc.policy } };
  },
});

register({
  name: "use_media",
  title: "올린 파일 다시 쓰기",
  access: "add",
  min_role: "editor",
  remote: false,
  description: "올린 파일 하나를 다시 쓴다고 알린다 — 저장소에 정말 있는지 확인하고(지워진 것은 NOT_FOUND) 마지막으로 쓴 날을 오늘로 올린다. " +
    "돌려받은 url을 트랙·영상·배경·이미지에 그대로 쓴다(복사하지 않는다).",
  input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  handler: ({ url }, ctx) => {
    const now = clockOf(ctx);
    return useMedia(ctx.db, ctx.cloud.bucket, url, { now, rc: retentionContext(ctx.db, modeOf(ctx), now()) });
  },
});

register({
  name: "media_cleanup_report",
  title: "자동 정리 보고",
  access: "read",
  min_role: "admin",
  remote: false,
  description: "올린 영상·음원 자동 정리(마지막으로 쓴 날 + 28일)의 상태 — 스위치(off·report·delete) · 처음 켠 날(기록만이면 '오늘 켜면') · 지울 수 있는 것(지우는 날 순 100개 · 수 · 크기) · 지금 차례 · 7일 안 · 최근 실행 기록. 아무것도 지우지 않는다.",
  input_schema: { type: "object", properties: {} },
  handler: (_args, ctx) => {
    const now = clockOf(ctx);
    const usage = refreshUsage(ctx.db, { budget: BUDGET, now });
    return { ...cleanupReport(ctx.db, modeOf(ctx), ctx.cloud?.cleanup?.max ?? null, now()), usage_pending: usage.pending };
  },
});
