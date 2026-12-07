// "클라우드에서 이번 주 예배 받기" — 클라우드가 원본이 된 뒤 설치판은 **읽기 전용 + 비상 발표 노드**다(설계 7장 2단계).
// 클라우드의 예배를 받아 이 설치판에 사본으로 두고, 와이파이가 끊겨도 여기서 발표할 수 있게 한다.
//
// 어떻게 받나(스테이징 실측으로 고른 길):
//   ① HTTP `/api/tools/list_services` → 고를 예배, `/api/tools/export_service`(assets:false) → 슬라이드 + 첨부 목록.
//      원격 MCP는 결과를 10만 자에서 자르므로 쓰지 않는다(208장 예배가 잘린다).
//   ② 첨부는 `/uploads/<sha256>.<ext>`에서 **하나씩** 받는다 — Worker가 R2 본문을 그대로 돌려줘 CPU 0~2ms.
//      .lyra(zip)로 받으면 Worker가 이어 붙이느라 105MB에 41~84ms(무료 플랜 문서 한도 10ms를 넘는다).
//      받은 바이트의 sha256이 이름과 같은지 확인하고, 같은 이름이 이미 있으면(크기 같음) 건너뛴다.
//   ③ 이름을 그대로 둔다(`uploads/<sha256>.<ext>`) → 슬라이드 주소를 바꿀 필요가 없다.
//   ④ `import_service`로 새 예배를 만들고, 같은 클라우드 예배의 예전 사본은 **새 사본이 생긴 뒤에** 지운다
//      (지금 발표 중인 사본은 지우지 않는다). 대응표는 settings `cloud_mirrors`.
// 인증: Access 서비스 토큰(core/lib/cloud-config.js — 맥은 키체인 headersHelper, 윈도우는 cloud.json의 headers).
//   검토자(reviewer) 역할이면 충분하다 — 읽기만 한다.
// 이 도구는 `mirror: true` — 읽기 전용(data/READONLY) 설치판에서도 돈다(그게 이 도구의 쓸모다).
import { createHash } from "node:crypto";
import { register, execute } from "./registry.js";
import { DATA_DIR } from "../lib/paths.js";
import { findCloudConfig, loadCloudConfig, cloudHeaders, CloudConfigError } from "../lib/cloud-config.js";

const MEDIA = /^\/uploads\/([0-9a-f]{64})\.([a-z0-9]{1,10})$/;
const MIRRORS = "cloud_mirrors";
const MAX_PER_DAY = 5;          // 같은 날짜 예배를 다 받되(1부·2부 등) 이 이상이면 고르라고 한다

// 오늘(한국 시간) — 주일 아침에 받는다면 그날이 "이번 주"다.
export function todayKst(now = Date.now()) {
  return new Date(now + 9 * 3600_000).toISOString().slice(0, 10);
}

// 받을 날짜: 지정한 날짜 → 오늘 이후 가장 가까운 날짜 → 없으면 가장 최근 날짜.
export function pickDate(services, { date = null, today = todayKst() } = {}) {
  const dates = [...new Set(services.map((s) => s.date).filter(Boolean))].sort();
  if (date) return dates.includes(date) ? date : null;
  return dates.find((d) => d >= today) ?? dates[dates.length - 1] ?? null;
}

function mirrorsOf(db) {
  try { return JSON.parse(db.get("SELECT value FROM settings WHERE key = ?", MIRRORS)?.value || "{}") || {}; } catch { return {}; }
}
function saveMirrors(db, m) {
  db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", MIRRORS, JSON.stringify(m));
}

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

// 클라우드 HTTP 도구 호출(Access 헤더). 302 = Access가 막음(토큰 없음·만료), 403 = 멤버 아님.
export function cloudClient({ server, headers, fetchImpl = fetch }) {
  async function call(name, args = {}) {
    let res;
    try {
      res = await fetchImpl(`${server.origin}/api/tools/${name}`, {
        method: "POST", redirect: "manual", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(args),
      });
    } catch (e) {
      throw fail("CLOUD_UNREACHABLE", `클라우드 Lyra에 연결하지 못했습니다(${server.origin}): ${e.message}`);
    }
    if (res.status >= 300 && res.status < 400) throw fail("CLOUD_AUTH", "클라우드가 로그인 화면으로 돌려보냈습니다 — 서비스 토큰이 없거나 만료됐습니다");
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch {}
    if (res.status === 401 || res.status === 403) throw fail("CLOUD_AUTH", `클라우드가 거절했습니다(${res.status}): ${body?.error ?? text.slice(0, 120)}`);
    if (!res.ok) throw fail("CLOUD_ERROR", `클라우드 ${name} 실패(${res.status}): ${body?.error ?? text.slice(0, 160)}`);
    return body;
  }
  async function media(url) {
    const res = await fetchImpl(`${server.origin}${url}`, { headers, redirect: "manual" });
    if (!res.ok) throw fail("CLOUD_ERROR", `첨부를 받지 못했습니다(${res.status}): ${url}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  return { call, media, origin: server.origin };
}

function connect(ctx, { config = null, fetchImpl } = {}) {
  const path = config || findCloudConfig({ dataDir: DATA_DIR });
  if (!path) throw fail("NOT_CONFIGURED", "클라우드 설정이 없습니다 — data 폴더의 cloud.json(또는 ~/.config/lyra/mcp-cloud.json)을 만드세요(cloud/README.md)");
  try {
    const server = loadCloudConfig(path);
    return cloudClient({ server, headers: cloudHeaders(server), fetchImpl });
  } catch (e) {
    if (e instanceof CloudConfigError) throw fail(e.code === "AUTH" ? "CLOUD_AUTH" : "NOT_CONFIGURED", e.message);
    throw e;
  }
}

// 한 예배 받기 → { cloud_id, local_id, title, date, slides, files:{downloaded, reused, bytes}, replaced }
async function pullOne(ctx, client, svc, { mirrors, presenting }) {
  const payload = await client.call("export_service", { service_id: svc.id, assets: false });
  const files = { downloaded: 0, reused: 0, bytes: 0, missing: [] };
  for (const r of payload.asset_refs || []) {
    const m = MEDIA.exec(r.url || "");
    if (!m) { files.missing.push(r.url); continue; }     // 클라우드 주소 형식이 아니면(있을 수 없음) 건너뛴다
    const key = `uploads/${m[1]}.${m[2]}`;
    const have = await ctx.storage.head(key);
    if (have && (r.bytes == null || have.size === r.bytes)) { files.reused++; continue; }
    if (r.bytes == null) { files.missing.push(r.url); continue; }   // 클라우드에도 파일이 없다
    const bytes = await client.media(r.url);
    const sha = createHash("sha256").update(bytes).digest("hex");
    if (sha !== m[1]) throw fail("CLOUD_ERROR", `받은 파일의 sha256이 이름과 다릅니다: ${r.url}`);
    await ctx.storage.put(key, bytes);
    files.downloaded++; files.bytes += bytes.length;
  }
  // 쓰기는 이 도구 안에서만 읽기 전용을 넘는다(사본 만들기 · 예전 사본 지우기).
  const wctx = { ...ctx, readonly: false };
  payload.assets = [];
  const { service_id } = await execute("import_service", { payload }, wctx);
  const prev = mirrors[svc.id]?.local_id;
  let replaced = null;
  if (prev && prev !== service_id && ctx.db.get("SELECT 1 AS x FROM services WHERE id = ?", prev)) {
    if (presenting.has(prev)) replaced = { kept: prev, reason: "발표 중인 사본이라 지우지 않았습니다" };
    else { await execute("delete_service", { service_id: prev }, wctx); replaced = { deleted: prev }; }
  }
  mirrors[svc.id] = { local_id: service_id, title: payload.title, date: payload.date, origin: client.origin, pulled_at: new Date().toISOString() };
  return { cloud_id: svc.id, local_id: service_id, title: payload.title, date: payload.date, slides: (payload.slides || []).length, files, replaced };
}

register({
  name: "pull_cloud_service",
  title: "클라우드에서 이번 주 예배 받기",
  access: "local",
  mirror: true,
  remote: false,
  description: "클라우드 Lyra의 예배를 받아 이 설치판에 사본으로 둔다(비상 발표용 — 읽기 전용 설치판에서도 된다). " +
    "service_id(클라우드 id)나 date(YYYY-MM-DD)를 주지 않으면 '이번 주' = 오늘(한국 시간) 이후 가장 가까운 날짜, 없으면 가장 최근 날짜의 예배를 모두 받는다. " +
    "첨부는 /uploads에서 하나씩 받아 sha256을 확인하고 같은 이름으로 둔다(이미 있으면 건너뜀). 같은 예배를 다시 받으면 예전 사본을 새 사본으로 바꾼다(발표 중인 사본은 남긴다). " +
    "인증은 cloud.json(또는 ~/.config/lyra/mcp-cloud.json)의 Access 서비스 토큰.",
  input_schema: {
    type: "object",
    properties: {
      service_id: { type: "string", description: "클라우드 예배 id(생략 시 날짜로 고른다)" },
      date: { type: "string", description: "받을 예배 날짜 YYYY-MM-DD(생략 시 이번 주)" },
      dry_run: { type: "boolean", default: false, description: "받을 예배만 알려 주고 아무것도 받지 않는다" },
    },
  },
  handler: async ({ service_id, date, dry_run = false }, ctx) => {
    const client = connect(ctx, ctx.cloudPull ?? {});
    const all = await client.call("list_services");
    const list = Array.isArray(all) ? all : all?.services ?? [];
    let targets;
    if (service_id) {
      targets = list.filter((s) => s.id === service_id);
      if (!targets.length) throw fail("NOT_FOUND", `클라우드에 그 예배가 없습니다: ${service_id}`);
    } else {
      const d = pickDate(list, { date });
      if (!d) throw fail("NOT_FOUND", date ? `클라우드에 ${date} 예배가 없습니다` : "클라우드에 예배가 없습니다");
      targets = list.filter((s) => s.date === d);
      if (targets.length > MAX_PER_DAY) throw fail("INVALID_INPUT", `${d}에 예배가 ${targets.length}개입니다 — service_id로 하나를 고르세요`);
    }
    const plan = targets.map((s) => ({ cloud_id: s.id, title: s.title, date: s.date, worship_part: s.worship_part }));
    if (dry_run) return { origin: client.origin, dry_run: true, services: plan };
    const mirrors = mirrorsOf(ctx.db);
    // 어느 발표 세션에서든 띄우고 있는 사본은 지우지 않는다(발표 세션이 여럿일 수 있다 — v4.39).
    const ps = await execute("get_presentation_state", { sessions: true }, ctx).catch(() => null);
    const presenting = new Set([ps?.service_id, ...(ps?.sessions || []).map((x) => x.service_id)].filter(Boolean));
    const pulled = [];
    for (const s of targets) pulled.push(await pullOne(ctx, client, s, { mirrors, presenting }));
    saveMirrors(ctx.db, mirrors);
    return { origin: client.origin, services: pulled };
  },
});

register({
  name: "cloud_mirror_status",
  title: "클라우드 사본 상태",
  access: "local",
  read: true,
  remote: false,
  description: "이 설치판이 클라우드에 닿도록 설정됐는지(설정 파일 위치·주소 — 토큰 값은 보이지 않는다)와, 지금까지 받은 클라우드 사본 목록.",
  input_schema: { type: "object", properties: {} },
  handler: async (_a, ctx) => {
    const path = findCloudConfig({ dataDir: DATA_DIR });
    let origin = null, error = null;
    if (path) { try { origin = loadCloudConfig(path).origin; } catch (e) { error = e.message; } }
    const mirrors = mirrorsOf(ctx.db);
    const list = Object.entries(mirrors).map(([cloud_id, m]) => ({ cloud_id, ...m,
      present_locally: !!ctx.db.get("SELECT 1 AS x FROM services WHERE id = ?", m.local_id) }));
    return { configured: !!origin, config_path: path, origin, error, readonly: !!ctx.readonly, mirrors: list };
  },
});
