// 멤버 관리 도구 — 편집기 "👥 멤버 관리"(관리자만). cloud.tools.js가 싣는다(클라우드 DO 전용 — 설치판에는 로그인이 없다).
//
// 규칙(역할 검사는 Registry refusal 한 곳):
//   · 관리자만(min_role admin) · **원격 MCP에는 내놓지 않는다**(remote: false — mcp_max_role이 editor라 어차피 못 부르지만, 목록에도 없게).
//   · 마지막 관리자는 낮추거나 뺄 수 없다 · 자기 자신은 빼거나 역할을 바꿀 수 없다(members.js).
//   · 사람 멤버 역할은 관리자 · 편집자 · 검토자. 서비스 토큰(주보 봇 · 방송실 PC)은 보기 + 등록 빼기만(주보 봇은 이름을 다시 적어야 —
//     PROTECTED_PRINCIPALS). Cloudflare Access의 서비스 토큰 자체는 Access에서 따로 지운다.
//   · Access 멤버 정책: 스위치가 켜져 있으면 더하기·빼기 때 같이 고친다(access-sync.js), 꺼져 있으면 결과에 사람이 할 일
//     (붙여 넣을 cf 명령 · 대시보드 순서)을 담는다. 역할 바꾸기는 Access와 무관하다(검토자도 로그인은 한다).
//   · 바꾼 것은 모두 members_log에(누가·무엇을·언제 + Access 반영 결과).
import { register } from "../../core/tools/registry.js";
import {
  MEMBER_ROLES, SEAT_LIMIT, PROTECTED_PRINCIPALS, listMembers, listPrincipals, readMemberLog, addMember, setMemberRole, removeMember,
  removePrincipal, logMemberChange, noteMemberLog, normEmail,
} from "./members.js";
import { manualPlan } from "./access-sync.js";

const fail = (code, message) => Object.assign(new Error(message), { code });
const accessOf = (ctx) => ctx.cloud?.access ?? null;
const memberEmails = (db) => listMembers(db).map((m) => m.email);
const NO_CFG = { keep: [], policy_id: null, auto: false, switch: false, missing_settings: [] };
const cfgOf = (ctx) => accessOf(ctx)?.config ?? NO_CFG;

function accessInfo(ctx) {
  const c = cfgOf(ctx);
  return { mode: c.auto ? "auto" : "manual", switch: !!c.switch, missing_settings: c.missing_settings || [], policy_id: c.policy_id, keep: c.keep };
}

// 멤버 표를 고친 뒤 Access 정책도 맞춘다(이번 변경만). 실패해도 Lyra 쪽 변경은 그대로 두고, 할 일을 돌려준다.
async function syncAfter(ctx, { add = [], remove = [] }, logId) {
  const a = accessOf(ctx);
  const plan = () => manualPlan(memberEmails(ctx.db), cfgOf(ctx), { add, remove });
  if (!a?.config?.auto) {
    noteMemberLog(ctx.db, logId, "Access: 따로 맞춰야 함(자동 꺼짐)");
    return { mode: "manual", ok: null, ...plan() };
  }
  try {
    const protect = ctx.actor?.kind === "user" && ctx.actor.id ? [ctx.actor.id] : [];
    const r = await a.change({ add, remove, protect });
    const diff = [...r.added.map((e) => `+${e}`), ...r.removed.map((e) => `−${e}`)].join(" ");
    noteMemberLog(ctx.db, logId, (r.changed ? `Access: 반영됨(${diff})` : "Access: 이미 맞음") + (r.kept.length ? ` · Access에 남김: ${r.kept.join(", ")}` : ""));
    return { mode: "auto", ok: true, ...r };
  } catch (e) {
    noteMemberLog(ctx.db, logId, `Access: 실패 — ${e.message}`);
    return { mode: "auto", ok: false, error: e.message, ...plan() };
  }
}

const ROLE = { type: "string", enum: MEMBER_ROLES, description: "admin(관리자) · editor(편집자) · reviewer(검토자 — 읽기만)" };
const EMAIL = { type: "string", description: "Access 로그인 이메일" };

register({
  name: "list_members",
  title: "멤버 목록",
  access: "read",
  min_role: "admin",
  remote: false,
  description: "Lyra 멤버(이메일·역할·더한 사람·더한 때·마지막 접속 — 하루 단위)와 서비스 토큰(Client ID 없이 — protected_principals는 빼려면 이름 확인), 최근 변경 기록, " +
    "Access 멤버 정책을 맞추는 방식(auto = Worker가 같이 고침 · manual = 사람이 따로 — 붙여 넣을 명령 포함)을 돌려준다. 관리자만.",
  input_schema: { type: "object", properties: { log_limit: { type: "integer", default: 30 } } },
  handler: (args, ctx) => {
    const { db } = ctx;
    const members = listMembers(db);
    const access = accessInfo(ctx);
    return {
      me: ctx.actor?.id ?? null,
      roles: MEMBER_ROLES,
      members,
      service_principals: listPrincipals(db),
      protected_principals: PROTECTED_PRINCIPALS,
      admins: members.filter((m) => m.role === "admin").length,
      seats: { used: members.length, limit: SEAT_LIMIT },
      access: access.mode === "manual" ? { ...access, ...manualPlan(members.map((m) => m.email), cfgOf(ctx)) } : access,
      log: readMemberLog(db, { limit: args.log_limit }),
    };
  },
});

register({
  name: "add_member",
  title: "멤버 더하기",
  access: "admin",
  remote: false,
  description: "이메일과 역할로 멤버를 더한다. 이미 있으면 CONFLICT(역할은 set_member_role). Access 자동 맞추기가 켜져 있으면 멤버 정책에도 더하고, " +
    "꺼져 있으면 결과의 access.commands(붙여 넣을 cf 명령)와 access.dashboard(대시보드 순서)대로 따로 더한다. 무료 플랜 50자리까지.",
  input_schema: {
    type: "object",
    properties: { email: EMAIL, role: ROLE, name: { type: "string", description: "표시 이름(선택)" } },
    required: ["email", "role"],
  },
  handler: async (args, ctx) => {
    const r = addMember(ctx.db, args, ctx.actor);
    return { ...r, access: await syncAfter(ctx, { add: [r.member.email] }, r.log_id) };
  },
});

register({
  name: "set_member_role",
  title: "멤버 역할 바꾸기",
  access: "admin",
  remote: false,
  description: "멤버의 역할을 바꾼다(관리자 · 편집자 · 검토자). 자기 역할은 못 바꾸고, 마지막 관리자는 낮출 수 없다. Access 정책은 그대로다(역할은 Lyra만 안다).",
  input_schema: { type: "object", properties: { email: EMAIL, role: ROLE }, required: ["email", "role"] },
  handler: (args, ctx) => {
    const r = setMemberRole(ctx.db, args, ctx.actor);
    return { ...r, access: { mode: accessInfo(ctx).mode, ok: null, note: "역할은 Lyra만 바뀝니다 — Access 로그인 목록은 그대로입니다" } };
  },
});

register({
  name: "remove_member",
  title: "멤버 빼기",
  access: "admin",
  remote: false,
  description: "멤버를 뺀다(그 사람의 다음 요청부터 Lyra가 거절한다). 자기 자신과 마지막 관리자는 뺄 수 없다. Access 자동 맞추기가 켜져 있으면 멤버 정책에서도 빼고 " +
    "(LYRA_ACCESS_KEEP 이메일은 남긴다), 꺼져 있으면 결과의 access.commands대로 따로 뺀다 — 빼기 전까지는 Access 로그인과 /uploads 미디어가 그대로 열려 있다.",
  input_schema: { type: "object", properties: { email: EMAIL }, required: ["email"] },
  handler: async (args, ctx) => {
    const r = removeMember(ctx.db, args, ctx.actor);
    return { ...r, access: await syncAfter(ctx, { remove: [r.email] }, r.log_id) };
  },
});

register({
  name: "remove_service_principal",
  title: "서비스 토큰 등록 빼기",
  access: "admin",
  remote: false,
  description: "서비스 토큰(주보 봇 · 방송실 PC · 시험용 등)의 Lyra 등록을 이름으로 뺀다 — 그 토큰으로 오는 다음 요청부터 Lyra가 거절한다. " +
    "Cloudflare Access의 서비스 토큰 자체는 그대로라 Access에서 따로 지운다. 주보 봇(bot:weekly-bulletin)은 confirm에 이름을 그대로 적어야 뺀다. " +
    "같은 이름이 둘 이상이면 거절(CONFLICT). 기록(members_log)에 남는다.",
  input_schema: {
    type: "object",
    properties: {
      name: { type: "string", description: "서비스 토큰 이름(목록의 이름 그대로, 예: check:cutover-temp)" },
      confirm: { type: "string", description: "보호된 토큰(bot:weekly-bulletin)을 뺄 때만 — 이름을 그대로 다시 적는다" },
    },
    required: ["name"],
  },
  handler: (args, ctx) => {
    const r = removePrincipal(ctx.db, args, ctx.actor);
    return { ...r, note: "Lyra 등록만 뺐습니다 — Cloudflare Access의 서비스 토큰은 Zero Trust 대시보드(Access의 서비스 토큰 목록)나 cf 명령(cf zero-trust access service-tokens delete <id> --force)으로 따로 지우세요(이미 지웠다면 할 일 없음)" };
  },
});

register({
  name: "access_sync_status",
  title: "Access 멤버 정책 확인",
  access: "read",
  min_role: "admin",
  remote: false,
  description: "Access 멤버 정책과 Lyra 멤버 표를 비교한다(쓰지 않는다). auto면 정책을 읽어 missing(멤버인데 Access에 없음 — 로그인 못 함)·" +
    "extra(Access에만 있음 — 로그인은 되고 Lyra가 거절, 미디어는 보임)·이메일이 아닌 규칙 종류를 돌려준다. manual이면 붙여 넣을 명령.",
  input_schema: { type: "object", properties: {} },
  handler: async (_args, ctx) => {
    const a = accessOf(ctx);
    const info = accessInfo(ctx);
    if (!a?.config?.auto) return { ...info, ...manualPlan(memberEmails(ctx.db), cfgOf(ctx)) };
    try { return { ...info, ok: true, ...(await a.status(memberEmails(ctx.db))) }; }
    catch (e) { return { ...info, ok: false, error: e.message }; }
  },
});

register({
  name: "sync_access_members",
  title: "Access 멤버 정책 맞추기",
  access: "admin",
  remote: false,
  description: "Access 자동 맞추기가 켜져 있을 때, access_sync_status가 보여 준 차이를 고친다: add = Access에 더할 멤버 이메일(멤버여야 한다), " +
    "remove = Access에서 뺄 이메일(멤버가 아니어야 하고, 자기 자신·LYRA_ACCESS_KEEP은 안 된다). 고르지 않은 것은 건드리지 않는다.",
  input_schema: {
    type: "object",
    properties: {
      add: { type: "array", items: { type: "string" }, default: [] },
      remove: { type: "array", items: { type: "string" }, default: [] },
    },
  },
  handler: async ({ add = [], remove = [] }, ctx) => {
    const a = accessOf(ctx);
    if (!a?.config?.auto) throw fail("ACCESS_SYNC_OFF", "Access 자동 맞추기가 꺼져 있습니다 — 멤버 관리 화면의 명령으로 따로 맞추세요");
    const members = new Set(memberEmails(ctx.db));
    const adds = [...new Set(add.map(normEmail))], rms = [...new Set(remove.map(normEmail))];
    if (!adds.length && !rms.length) throw fail("INVALID_INPUT", "더하거나 뺄 이메일을 고르세요");
    const notMember = adds.filter((e) => !members.has(e));
    if (notMember.length) throw fail("INVALID_INPUT", `멤버가 아닌 이메일은 Access에 더하지 않습니다(먼저 멤버로 더하세요): ${notMember.join(", ")}`);
    const stillMember = rms.filter((e) => members.has(e));
    if (stillMember.length) throw fail("INVALID_INPUT", `아직 멤버인 이메일은 Access에서만 빼지 않습니다(멤버 빼기를 쓰세요): ${stillMember.join(", ")}`);
    const me = ctx.actor?.kind === "user" ? String(ctx.actor.id || "").toLowerCase() : null;
    const guarded = rms.filter((e) => e === me || a.config.keep.includes(e));
    if (guarded.length) throw fail("FORBIDDEN", `이 이메일은 Access에서 빼지 않습니다(자기 자신 · 남겨 둘 이메일): ${guarded.join(", ")}`);
    const logId = logMemberChange(ctx.db, { actor: ctx.actor?.id ?? null, action: "access", note: [...adds.map((e) => `+${e}`), ...rms.map((e) => `−${e}`)].join(" ") });
    try {
      const r = await a.change({ add: adds, remove: rms, protect: me ? [me] : [] });
      noteMemberLog(ctx.db, logId, `Access 맞추기: ${r.changed ? "반영됨" : "이미 맞음"}(${[...r.added.map((e) => `+${e}`), ...r.removed.map((e) => `−${e}`)].join(" ") || "변화 없음"})`);
      return { ok: true, ...r };
    } catch (e) {
      noteMemberLog(ctx.db, logId, `Access 맞추기: 실패 — ${e.message}`);
      throw e;
    }
  },
});
