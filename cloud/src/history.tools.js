// 바꾼 기록 · 되돌리기 도구(클라우드 전용 — cloud/src/edit-log.js). 편집기 오른쪽 패널 "기록" 탭이 쓴다.
// 오너 결정(2026-12-18): **편집자·관리자만**(min_role editor) — 검토자(방송실 PC 서비스 토큰 포함)·자동화 봇은 못 본다.
// 원격 MCP에는 내놓지 않는다(remote:false). 읽기는 "changed"를 내지 않는다(read 도구).
// 되돌리기는 모두 그 자체로 한 줄의 기록이 되고, 장의 예전 판이 남으므로 다시 되돌릴 수 있다.
//   restore_slide_version  한 장을 그 판(rev)으로 — 지금 rev(base_rev)일 때만(실행 취소와 같은 규칙, 아니면 CONFLICT)
//   undelete_slides        지운 장을 원래 자리 가까이에 되살린다(같은 id · 지워질 때의 rev에서 이어 올린다)
//   restore_snapshot_as_service  예배 스냅샷 → **새 예배**(지금 예배는 덮어쓰지 않는다)
import { register, get } from "../../core/tools/registry.js";
import { readEditLog, slideVersion, slideVersionBefore, deletedVersion, PAGE, KEEP_DAYS } from "./edit-log.js";
import { deletedMediaIn } from "./media-library.js";

// 되돌린 장·예배에 정리 작업이 이미 지운 파일이 있으면 결과에 deleted_media(편집기가 알린다) — 없으면 필드도 없다
const withDeleted = (out, list) => (list.length ? { ...out, deleted_media: list } : out);

export const HISTORY_TOOL_NAMES = new Set(["list_edit_log", "get_slide_versions", "restore_slide_version", "undelete_slides", "restore_snapshot_as_service"]);

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const who = (label) => (label ? String(label).replace(/\s*\(.*\)$/, "").split("@")[0] : "다른 사람");

register({
  name: "list_edit_log",
  title: "바꾼 기록 보기",
  access: "read",
  min_role: "editor",
  remote: false,
  description: `예배 하나의 바꾼 기록(누가·언제·어느 장·무엇)을 최신순으로 ${PAGE}줄씩 돌려준다(${KEEP_DAYS}일 보관). ` +
    "slide_id = 그 장이 들어간 줄만 · kind = person(사람) | machine(AI·자동화) · before_id = 더 보기(앞 쪽 결과의 next_before).",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      slide_id: { type: "string" },
      kind: { type: "string", enum: ["person", "machine"] },
      before_id: { type: "integer" },
      limit: { type: "integer", minimum: 1, maximum: 200 },
    },
    required: ["service_id"],
  },
  handler: (args, { db }) => readEditLog(db, args),
});

register({
  name: "get_slide_versions",
  title: "장의 예전 판 보기",
  access: "read",
  min_role: "editor",
  remote: false,
  description: "기록 한 줄의 장(slide_id)과 그 줄이 남긴 rev로 그때의 판을 돌려준다: after = 그 고침 바로 뒤(=그 rev), " +
    "before = 그 고침 바로 전, current = 지금 장(rev·있나). 판은 그 장이 다시 바뀌거나 지워질 때 남는다(90일).",
  input_schema: {
    type: "object",
    properties: { slide_id: { type: "string" }, rev: { type: "integer", description: "기록 줄의 rev(그 고침 뒤). 지운 줄이면 생략" } },
    required: ["slide_id"],
  },
  handler: ({ slide_id, rev }, { db }) => {
    const cur = db.get("SELECT id, service_id, position, rev, updated_at, updated_by FROM slides WHERE id = ?", slide_id);
    if (rev == null) return { current: cur ? { ...cur, exists: true } : { exists: false }, deleted: deletedVersion(db, slide_id) };
    return {
      current: cur ? { ...cur, exists: true } : { exists: false },
      after: slideVersion(db, slide_id, rev),
      before: slideVersionBefore(db, slide_id, rev),
      deleted: cur ? null : deletedVersion(db, slide_id),
    };
  },
});

register({
  name: "restore_slide_version",
  title: "장을 예전 판으로 되돌리기",
  access: "change",
  min_role: "editor",
  remote: false,
  changes: true,
  description: "한 장을 예전 판(rev)의 내용(요소·배경·전환·숨김)으로 되돌린다. base_rev = 지금 보고 있는 그 장의 rev — 그 사이 누가 고쳤으면 " +
    "아무것도 안 바꾸고 CONFLICT. 되돌리기 전 내용도 판으로 남으므로 다시 되돌릴 수 있다. 자리는 그대로.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      slide_id: { type: "string" },
      rev: { type: "integer", description: "되돌릴 판" },
      base_rev: { type: "integer", description: "지금 그 장의 rev" },
      label: { type: "string", maxLength: 120, description: "기록에 남길 설명(예: “오후 3:42 · 이 고침 전”)" },
    },
    required: ["service_id", "slide_id", "rev", "base_rev"],
  },
  handler: (args, ctx) => {
    const { db } = ctx;
    const { service_id, slide_id, rev, base_rev } = args;
    const cur = db.get("SELECT rev, service_id, updated_by FROM slides WHERE id = ?", slide_id);
    if (!cur) throw fail("NOT_FOUND", "이 장은 지워졌습니다 — 지운 기록 줄의 “되살리기”를 쓰세요");
    if (cur.service_id !== service_id) throw fail("INVALID_INPUT", "다른 예배의 장입니다");
    if (cur.rev !== base_rev) {
      throw fail("CONFLICT", `그 사이 ${who(cur.updated_by)}님이 이 장을 고쳤습니다 — 기록을 새로 보고 다시 고르세요(아무것도 바꾸지 않았습니다)`,
        { conflict: { entity: "slide", id: slide_id, base_rev, rev: cur.rev, updated_by: cur.updated_by } });
    }
    if (rev === cur.rev) throw fail("INVALID_INPUT", "지금 이 장이 바로 그 판입니다");
    const v = slideVersion(db, slide_id, rev);
    if (!v) throw fail("NOT_FOUND", `그 판(${rev})이 남아 있지 않습니다(${KEEP_DAYS}일이 지났거나 기록 전의 것)`);
    // 실행 취소와 같은 길(restore_slides — 검사 · rev 올리기 · 알림 목록)을 그대로 쓴다
    const r = get("restore_slides").handler({ service_id, ops: [{ op: "update", slide_id, base_rev, slide: v }] }, ctx);
    return withDeleted({ ok: true, slide_id, from_rev: rev, rev: r.revs[slide_id], revs: r.revs }, deletedMediaIn(db, v.background, v.elements));
  },
});

// 되살릴 장들을 지금 순서(now: id 배열)에 끼운 최종 순서. vs = deletedVersion들(position · prev_id · next_id).
// 예전 자리 순으로 하나씩: 앞 장(prev_id)이 지금 있으면 그 뒤 — 단 그 바로 뒤에 이번에 먼저 되살린 장(예전 자리가 더 앞)이 이어져 있으면
// 그 끝까지 건너간다(한 번에 지운 묶음은 트리거가 앞 장을 "남은 장 중 가장 가까운 앞"으로 적었을 수 있다 — 그래도 원래 순서로 이어진다).
// 앞 장이 없으면 뒤 장(next_id) 앞, 둘 다 없으면 예전 번호(지금 길이로 자름).
export function undeletePlacement(now, vs) {
  const list = [...now];
  const placed = new Map();   // id → 예전 자리(이번에 되살린 장)
  for (const v of [...vs].sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9))) {
    let i = v.prev_id ? list.indexOf(v.prev_id) : -1;
    if (i >= 0) {
      i++;
      while (i < list.length && placed.has(list[i]) && (placed.get(list[i]) ?? -1) < (v.position ?? 1e9)) i++;
    } else {
      const j = v.next_id ? list.indexOf(v.next_id) : -1;
      i = j >= 0 ? j : Math.max(0, Math.min(v.position ?? list.length, list.length));
    }
    list.splice(i, 0, v.slide_id);
    placed.set(v.slide_id, v.position ?? 1e9);
  }
  return list;
}

register({
  name: "undelete_slides",
  title: "지운 장 되살리기",
  access: "change",
  min_role: "editor",
  remote: false,
  changes: true,
  description: "지운 장을 지워지기 직전 내용으로 되살린다 — 지울 때 바로 앞에 있던 장 뒤(그 장이 없으면 바로 뒤 장 앞, 둘 다 없으면 예전 번호)에, 같은 id로. " +
    "이미 다시 있는 장은 건너뛴다. 90일이 지나 판이 없는 장도 건너뛴다(skipped에 이유).",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string" },
      slide_ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 200 },
    },
    required: ["service_id", "slide_ids"],
  },
  handler: ({ service_id, slide_ids }, ctx) => {
    const { db } = ctx;
    if (!db.get("SELECT id FROM services WHERE id = ?", service_id)) throw fail("NOT_FOUND", `unknown service: ${service_id}`);
    const found = [], skipped = [];
    for (const id of [...new Set(slide_ids)]) {
      if (db.get("SELECT id FROM slides WHERE id = ?", id)) { skipped.push({ id, reason: "이미 있음" }); continue; }
      const v = deletedVersion(db, id);
      if (!v) { skipped.push({ id, reason: "남은 판 없음" }); continue; }
      if (v.service_id !== service_id) { skipped.push({ id, reason: "다른 예배" }); continue; }
      found.push(v);
    }
    // 자리: 지울 때 바로 앞 장 뒤로 → 그 장이 없으면 바로 뒤 장 앞으로 → 둘 다 없으면 예전 번호(지금 장 수로 자름).
    // 그 사이 위에 장이 더해지거나 빠져도 원래 이웃 옆으로 돌아온다(예전 번호만 쓰면 엉뚱한 순서 칸에 들어갔다).
    const now = db.all("SELECT id FROM slides WHERE service_id = ? ORDER BY position", service_id).map((r) => r.id);
    const list = undeletePlacement(now, found);
    const at = new Map(list.map((id, i) => [id, i]));
    // restore_slides는 position 오름차순으로 끼운다 → 최종 자리를 주면 그대로 이 순서가 된다
    const ops = found.map((v) => ({ op: "insert", slide: { id: v.slide_id, elements: v.elements, background: v.background, transition: v.transition, hidden: v.hidden }, position: at.get(v.slide_id), prev_rev: v.rev }));
    if (!ops.length) throw fail("NOT_FOUND", skipped.length && skipped.every((s) => s.reason === "이미 있음") ? "이미 모두 되살아나 있습니다" : "되살릴 장이 없습니다(판이 남아 있지 않습니다)", { skipped });
    const r = get("restore_slides").handler({ service_id, ops }, ctx);
    return withDeleted({ ok: true, restored: ops.map((o) => o.slide.id), revs: r.revs, skipped }, deletedMediaIn(db, ...found.flatMap((v) => [v.background, v.elements])));
  },
});

register({
  name: "restore_snapshot_as_service",
  title: "스냅샷을 새 예배로 되살리기",
  access: "add",
  min_role: "editor",
  remote: false,
  description: "예배 스냅샷(get_service_snapshots)을 **새 예배**로 되살린다 — 지금 예배는 그대로 둔다(덮어쓰지 않는다). " +
    "제목은 “<그때 제목> (되살림 <스냅샷 날짜>)”. 첨부는 이미 올라간 주소를 그대로 쓴다.",
  input_schema: {
    type: "object",
    properties: {
      snapshot_id: { type: "string" },
      title: { type: "string", maxLength: 120 },
      label: { type: "string", maxLength: 120, description: "기록에 남길 설명" },
    },
    required: ["snapshot_id"],
  },
  handler: async ({ snapshot_id, title }, ctx) => {
    const { db } = ctx;
    const s = db.get("SELECT service_id, title, taken_at, payload FROM service_snapshots WHERE id = ?", snapshot_id);
    if (!s) throw fail("NOT_FOUND", `unknown snapshot: ${snapshot_id}`);
    let payload;
    try { payload = JSON.parse(s.payload); } catch { throw fail("INVALID_INPUT", "스냅샷을 읽지 못했습니다"); }
    const kst = new Date(Date.parse(s.taken_at) + 9 * 3600_000).toISOString();
    const name = title || `${payload.title || s.title || "예배"} (되살림 ${kst.slice(5, 10).replace("-", "/")} ${kst.slice(11, 16)})`;
    const r = await get("import_service").handler({ payload, title: name }, ctx);
    return withDeleted({ ok: true, service_id: r.service_id, title: name, from_service_id: s.service_id, ...(r.date_replaced ? { date_replaced: r.date_replaced } : {}) }, deletedMediaIn(db, s.payload));
  },
});
