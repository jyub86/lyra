#!/usr/bin/env bun
// 클라우드 Lyra 원격 MCP의 작은 셸 클라이언트 — 토요일 주보 자동화(cron·스킬)가 쓴다(설계 3.7.3 · 3.7.6).
//
//   bun run scripts/lyra-remote.js check  [--expect-role automation]   # whoami — 안 되면 크게 실패(종료코드 ≠ 0)
//   bun run scripts/lyra-remote.js upload <파일>…                      # create_upload → PUT → finish_upload → url
//   bun run scripts/lyra-remote.js call   <도구> [--json '{…}']        # 도구 하나 부르기(결과 텍스트)
//   bun run scripts/lyra-remote.js target                              # 지금 대상(cloud | local)
//
// 설정은 Claude Code의 --mcp-config 파일을 **그대로** 읽는다(둘이 어긋날 일이 없게):
//   LYRA_MCP_CONFIG(기본 ~/.config/lyra/mcp-cloud.json) = { "mcpServers": { "lyra": { "type": "http",
//     "url": "https://<lyra 주소>/mcp", "headersHelper": "<헤더를 JSON으로 찍는 스크립트>" } } }
// headersHelper는 키체인에서 Access 서비스 토큰을 꺼내 {"CF-Access-Client-Id": …, "CF-Access-Client-Secret": …}를 찍는다.
// 이 스크립트는 그 값을 **출력·저장하지 않는다**(요청 헤더로만 쓴다).
//
// 대상: LYRA_TARGET 또는 ~/.config/lyra/target 파일("cloud" | "local", 없으면 local). 설치판으로 되돌릴 때는
// 이 파일을 local로 바꾸면 스킬·cron이 예전 경로(scripts/build-weekly-service.js — 같은 build_weekly_service 도구)로 간다.
//
// 종료코드: 0 성공 · 2 사용법/설정 · 3 인증(401/403·멤버 아님·토큰 만료) · 4 연결 실패 · 5 역할·모드가 기대와 다름 · 6 도구 오류
import { readFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, basename } from "node:path";

const HOME = homedir();
const CONFIG = process.env.LYRA_MCP_CONFIG || join(HOME, ".config/lyra/mcp-cloud.json");
const TARGET_FILE = join(HOME, ".config/lyra/target");

export function target() {
  const t = (process.env.LYRA_TARGET || (existsSync(TARGET_FILE) ? readFileSync(TARGET_FILE, "utf8") : "local")).trim();
  return t === "cloud" ? "cloud" : "local";
}

class Fail extends Error { constructor(code, msg) { super(msg); this.exit = code; } }

function loadConfig() {
  if (!existsSync(CONFIG)) throw new Fail(2, `설정 파일이 없습니다: ${CONFIG} (cloud/README.md "주보 자동화" 참고)`);
  let cfg;
  try { cfg = JSON.parse(readFileSync(CONFIG, "utf8")); } catch (e) { throw new Fail(2, `설정 파일을 읽지 못했습니다: ${e.message}`); }
  const s = cfg?.mcpServers?.lyra;
  if (!s?.url) throw new Fail(2, `설정에 mcpServers.lyra.url이 없습니다: ${CONFIG}`);
  return s;
}

// headersHelper 실행(10초) → 헤더 객체. 값은 어디에도 찍지 않는다.
function helperHeaders(s) {
  const h = { ...(s.headers || {}) };
  if (!s.headersHelper) return h;
  const p = Bun.spawnSync(["/bin/zsh", "-c", s.headersHelper], { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  if (p.exitCode !== 0) throw new Fail(3, `headersHelper가 실패했습니다(종료코드 ${p.exitCode}) — 키체인에 서비스 토큰이 있나요? ${p.stderr.toString().trim().slice(0, 200)}`);
  try { Object.assign(h, JSON.parse(p.stdout.toString())); } catch { throw new Fail(3, "headersHelper 출력이 JSON이 아닙니다"); }
  return h;
}

let rpcId = 0;
export function client({ server = loadConfig(), fetchImpl = fetch } = {}) {
  const headers = helperHeaders(server);
  const url = server.url;
  const origin = new URL(url).origin;
  async function rpc(method, params = {}) {
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28",
          "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}), ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "lyra-remote", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } }),
        redirect: "manual",
      });
    } catch (e) {
      throw new Fail(4, `클라우드 Lyra에 연결하지 못했습니다(${origin}): ${e.message}`);
    }
    const text = await res.text();
    // Access가 막으면 로그인 화면으로 돌려보내거나(302) 401/403을 준다.
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
      let why = "";
      try { why = JSON.parse(text).error || ""; } catch {}
      throw new Fail(3, `인증 실패(HTTP ${res.status}) — 서비스 토큰이 만료됐거나 등록되지 않았습니다${why ? `: ${why}` : ""}`);
    }
    if (!res.ok) throw new Fail(4, `HTTP ${res.status}: ${text.slice(0, 200)}`);
    const body = text.startsWith("event:") || text.startsWith("data:")
      ? JSON.parse(text.split("\n").find((l) => l.startsWith("data: ")).slice(6)) : JSON.parse(text);
    if (body.error) throw new Fail(6, `MCP 오류: ${body.error.message}`);
    return body.result;
  }
  async function call(name, args = {}) {
    const r = await rpc("tools/call", { name, arguments: args });
    const text = r?.content?.[0]?.text ?? "";
    if (r?.isError) throw new Fail(6, text);
    try { return JSON.parse(text); } catch { return text; }
  }
  // 올리기 주소가 Lyra 주소면(relay) Access를 지나도록 같은 헤더를 붙이고, R2 주소(presigned)면 붙이지 않는다(비밀을 밖에 보내지 않게).
  const putHeaders = (u) => (new URL(u).origin === origin ? headers : {});
  return { rpc, call, origin, putHeaders, fetchImpl };
}

async function sha256File(path) {
  const h = new Bun.CryptoHasher("sha256");
  const reader = Bun.file(path).stream().getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; h.update(value); }
  return h.digest("hex");
}

export async function uploadFile(c, path) {
  const bytes = statSync(path).size;
  const sha256 = await sha256File(path);
  const up = await c.call("create_upload", { filename: basename(path), bytes, sha256 });
  if (up.already) return { file: path, url: up.url, already: true };
  try {
    const parts = [];
    for (let i = 0; i < up.urls.length; i++) {
      const start = up.multipart ? i * up.part_size : 0;
      const end = up.multipart ? Math.min(bytes, start + up.part_size) : bytes;
      const res = await c.fetchImpl(up.urls[i], {
        method: "PUT",
        headers: { ...(up.multipart ? {} : { "content-type": up.content_type }), ...c.putHeaders(up.urls[i]) },
        // 조각을 메모리로 읽어 보낸다(최대 95MiB). 파일 조각(Blob)을 그대로 넘기면 길이가 빠진 채 흘러가
        // wrangler dev에서 멈추는 것을 봤다 — relay는 content-length가 정확해야 받는다.
        body: new Uint8Array(await Bun.file(path).slice(start, end).arrayBuffer()),
      });
      if (!res.ok) throw new Fail(6, `올리기 실패(HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`);
      if (up.multipart) {
        let etag = res.headers.get("etag");
        if (!etag) try { etag = (await res.json()).etag; } catch {}
        parts.push({ part: i + 1, etag });
      }
    }
    const fin = await c.call("finish_upload", { upload_id: up.upload_id, ...(up.multipart ? { parts } : {}) });
    return { file: path, url: fin.url, already: false };
  } catch (e) {
    await c.call("cancel_upload", { upload_id: up.upload_id }).catch(() => {});
    throw e;
  }
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const flag = (k) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : null; };
  if (cmd === "target") { console.log(target()); return; }
  if (cmd === "check") {
    const c = client();
    const who = await c.call("whoami");
    const want = flag("--expect-role");
    const out = { ok: true, origin: c.origin, kind: who.kind, id: who.id, role: who.role, readonly: who.readonly,
      ...(who.expires_on ? { expires_on: who.expires_on, expires_in_days: who.expires_in_days } : {}), ...(who.warning ? { warning: who.warning } : {}) };
    if (want && who.role !== want) throw new Fail(5, `역할이 ${who.role}입니다(기대: ${want}) — service_principals 등록을 확인하세요`);
    if (who.readonly) throw new Fail(5, "클라우드가 읽기 전용입니다(전환 전) — 대상을 local로 두세요");
    console.log(JSON.stringify(out));
    if (who.warning) console.error(`⚠️ ${who.warning}`);
    return;
  }
  if (cmd === "upload") {
    const files = rest.filter((a) => !a.startsWith("--"));
    if (!files.length) throw new Fail(2, "올릴 파일을 주세요");
    const c = client();
    for (const f of files) {
      if (!existsSync(f)) throw new Fail(2, `파일이 없습니다: ${f}`);
      console.log(JSON.stringify(await uploadFile(c, f)));
    }
    return;
  }
  if (cmd === "call") {
    const name = rest[0];
    if (!name) throw new Fail(2, "도구 이름을 주세요");
    const args = flag("--json") ? JSON.parse(flag("--json")) : {};
    const r = await client().call(name, args);
    console.log(typeof r === "string" ? r : JSON.stringify(r, null, 2));
    return;
  }
  throw new Fail(2, "사용법: lyra-remote.js check [--expect-role automation] | upload <파일>… | call <도구> [--json '{…}'] | target");
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`❌ ${e.message}`);
    process.exit(e.exit ?? 1);
  });
}
