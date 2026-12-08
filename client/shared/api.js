// Tiny browser client for the HTTP tool API. Every UI action is a tool call —
// the UI is just one consumer of the registry (design §0).

// 이 탭의 식별자. 서버가 "내용 바뀜"을 모든 클라이언트에 알릴 때 이 값을 함께 실어보내,
// 각 탭이 자기가 만든 변경은 무시하고 남의 변경만 반영하게 한다(둘이서 동시 편집).
export const CLIENT_ID = (crypto.randomUUID?.() || String(Math.random()).slice(2)) + "";

// 낡은 버전(base_rev)으로 쓰려다 서버가 거절했을 때(409 CONFLICT) 부를 함수.
// 편집기가 등록한다 → 최신 내용을 다시 불러오고 짧게 안내한다. 오류는 그대로 던지되
// handled 표시를 붙여 각 호출부의 일반 오류 처리(빨간 메시지 등)와 겹치지 않게 한다.
let conflictHandler = null;
export function onConflict(fn) { conflictHandler = fn; }

// 오류 객체에 서버가 준 code(INVALID_INPUT·CONFLICT·LOCAL_ONLY…)와 충돌 정보를 실어 던진다.
// 로그인(클라우드 Access)이 끝나 호출이 실패했을 때 부를 함수 — 편집기가 등록한다("다시 로그인" 띠).
// 판정은 등록한 쪽이 한다(client/shared/login-expiry.js isAuthLost — 끝나는 때를 아는 쪽). 오류는 그대로 던진다.
let authLostHandler = null;
export function onAuthLost(fn) { authLostHandler = fn; }
// 도구 호출이 서버에 닿아 결과를 받았다(로그인이 살아 있다는 증거) — 편집기가 "로그인 끝남" 띠를 다시 확인하는 데 쓴다.
let toolOkHandler = null;
export function onToolOk(fn) { toolOkHandler = fn; }
function reportFailure(err) {
  if (authLostHandler) { try { authLostHandler(err); } catch {} }
  return err;
}

export async function callTool(name, args = {}) {
  let res;
  try {
    res = await fetch(`/api/tools/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-lyra-client": CLIENT_ID },
      body: JSON.stringify(args),
    });
  } catch (e) {
    // 연결 실패 — 오프라인 · 서버 꺼짐 · 로그인이 끝나 Access가 다른 출처(로그인 화면)로 돌려 CORS에 막힘(셋이 똑같이 보인다).
    throw reportFailure(Object.assign(e instanceof Error ? e : new Error(String(e)), { code: "NETWORK", tool: name }));
  }
  // Access가 로그인 화면으로 돌렸다(같은 출처 안에서 따라가 HTML을 받았다) — 도구 결과가 아니다. 예전엔 빈 결과({})로 "성공"했다.
  const ct = res.headers.get("content-type") || "";
  if (res.redirected || (res.ok && !ct.includes("json"))) {
    throw reportFailure(Object.assign(new Error("로그인이 끝나 서버에 닿지 않았습니다"), { code: "AUTH_LOST", status: res.status, tool: name }));
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `${name} failed (${res.status})`);
    err.code = body.code;
    err.status = res.status;
    err.conflict = body.conflict;
    err.tool = name;
    if (err.code === "CONFLICT" && conflictHandler) {
      err.handled = true;
      try { conflictHandler(err); } catch {}
    }
    throw reportFailure(err);
  }
  if (toolOkHandler) { try { toolOkHandler(name); } catch {} }
  return body;
}

// HTTP 페이지면 ws://, HTTPS(클라우드)면 wss:// — 하드코딩하면 HTTPS에서 연결이 막힌다.
export function wsUrl(path) {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${path}`;
}

// 지금 붙은 서버가 설치판인지 클라우드인지(whoami.local). 설치판은 파일을 서버로 보내고(멀티파트),
// 클라우드는 브라우저가 R2로 바로 올리고 PDF도 브라우저가 처리한다(설계 3.5). 한 번만 묻는다.
let runtimeP = null;
export function runtimeInfo() {
  // 실패하면 설치판으로 본다(예전 동작) — failed 표시는 "역할을 모른다"(편집기가 같은 브라우저 직통을 안 쓴다).
  runtimeP ??= callTool("whoami").catch(() => ({ local: true, failed: true }));
  return runtimeP;
}
export const isCloud = async () => !(await runtimeInfo()).local;

// opts.onProgress({phase, ratio}) — 클라우드에서만(해시·올리기·대표 프레임 단계).
export async function uploadFile(file, opts = {}) {
  if (await isCloud()) {
    const { uploadToCloud } = await import("/shared/cloud-media.js");
    return uploadToCloud(file, callTool, opts);   // { url, filename, already?, poster? }
  }
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch("/api/upload", { method: "POST", body: fd, headers: { "x-lyra-client": CLIENT_ID } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "업로드 실패");
  return body; // { url, filename }
}

const themeCache = new Map();
export async function loadTheme(id) {
  if (themeCache.has(id)) return themeCache.get(id);
  const theme = await fetch(`/themes/${id}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  themeCache.set(id, theme);
  return theme;
}

// Merge per-service overrides { background?, accent?, font? } onto a base theme.
// accent also drives the ref/label/leader color. font = 서비스 기본 글꼴(family).
// Returns a fresh object.
export function mergeTheme(base, overrides) {
  const t = base ? structuredClone(base) : { colors: {}, font: {} };
  if (!overrides) return t;
  if (overrides.background) t.background = overrides.background;
  if (overrides.accent) {
    t.colors = { ...(t.colors || {}) };
    t.colors.accent = overrides.accent;
    t.colors.leader = overrides.accent;
  }
  if (overrides.font) {
    t.font = { ...(t.font || {}) };
    t.font.family = `'${overrides.font}', ${t.font.family || "sans-serif"}`;
  }
  return t;
}

// Load a service's effective theme (base preset + its color overrides).
export async function loadServiceTheme(service) {
  return mergeTheme(await loadTheme(service?.theme_id || "dark-blue"), service?.theme_overrides);
}

export const BUILTIN_THEMES = [
  { id: "dark-blue", name: "다크 블루" },
  { id: "light-warm", name: "라이트 웜" },
  { id: "black", name: "블랙" },
];
