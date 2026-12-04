// 클라우드 Lyra에 닿는 설정 — 토요일 주보 자동화(scripts/lyra-remote.js)와 설치판의 "클라우드에서 이번 주 예배 받기"
// (core/tools/cloud-pull.tools.js)가 같이 쓴다. 두 군데가 다른 파일을 읽으면 하나만 고치고 다른 하나가 낡는다.
//
// 형식은 Claude Code의 --mcp-config 그대로(같은 파일을 `claude -p --mcp-config`에도 준다):
//   { "mcpServers": { "lyra": { "type": "http", "url": "https://<lyra 주소>/mcp",
//       "headersHelper": "<헤더를 JSON으로 찍는 명령>"   ← 맥: 키체인에서 Access 서비스 토큰을 꺼낸다(값이 파일에 없다)
//       "headers": { "CF-Access-Client-Id": "…", "CF-Access-Client-Secret": "…" }   ← 윈도우 방송실 PC처럼 키체인이 없을 때
//   } } }
// 찾는 순서(처음 있는 것): 명시한 경로 → LYRA_CLOUD_CONFIG → <data>/cloud.json → ~/.config/lyra/mcp-cloud.json
// 헤더 값은 어디에도 찍거나 저장하지 않는다(요청 헤더로만 쓴다).
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export class CloudConfigError extends Error {
  // exit: 셸 도구의 종료코드(2 설정 · 3 인증) — scripts/lyra-remote.js가 그대로 쓴다.
  constructor(code, message, exit) { super(message); this.code = code; this.exit = exit; }
}

export function cloudConfigCandidates({ explicit = null, dataDir = null, env = process.env } = {}) {
  return [explicit, env.LYRA_CLOUD_CONFIG, dataDir ? join(dataDir, "cloud.json") : null, join(homedir(), ".config/lyra/mcp-cloud.json")]
    .filter(Boolean);
}

export function findCloudConfig(opts = {}) {
  return cloudConfigCandidates(opts).find((p) => existsSync(p)) ?? null;
}

// → { path, url(/mcp 주소), origin, headers?, headersHelper? }
export function loadCloudConfig(path) {
  if (!path || !existsSync(path)) {
    throw new CloudConfigError("NOT_CONFIGURED", `클라우드 설정 파일이 없습니다${path ? `: ${path}` : ""} (cloud/README.md "주보 자동화" 참고)`, 2);
  }
  let cfg;
  try { cfg = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")); }
  catch (e) { throw new CloudConfigError("BAD_CONFIG", `클라우드 설정 파일을 읽지 못했습니다(${path}): ${e.message}`, 2); }
  const s = cfg?.mcpServers?.lyra;
  if (!s?.url) throw new CloudConfigError("BAD_CONFIG", `설정에 mcpServers.lyra.url이 없습니다: ${path}`, 2);
  let origin;
  try { origin = new URL(s.url).origin; } catch { throw new CloudConfigError("BAD_CONFIG", `주소가 잘못됐습니다: ${s.url}`, 2); }
  return { path, url: s.url, origin, headers: s.headers || null, headersHelper: s.headersHelper || null };
}

// headersHelper를 돌려(10초) 헤더 객체를 만든다. 맥·리눅스는 zsh(없으면 sh), 윈도우는 cmd.
export function cloudHeaders(server, { spawnSync = Bun.spawnSync, platform = process.platform } = {}) {
  const h = { ...(server.headers || {}) };
  if (!server.headersHelper) return h;
  const shell = platform === "win32" ? ["cmd.exe", "/d", "/s", "/c"] : [existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/sh", "-c"];
  const p = spawnSync([...shell, server.headersHelper], { stdout: "pipe", stderr: "pipe", timeout: 10_000 });
  if (p.exitCode !== 0) {
    throw new CloudConfigError("AUTH", `headersHelper가 실패했습니다(종료코드 ${p.exitCode}) — 키체인에 서비스 토큰이 있나요? ${String(p.stderr ?? "").trim().slice(0, 200)}`, 3);
  }
  try { Object.assign(h, JSON.parse(String(p.stdout))); }
  catch { throw new CloudConfigError("AUTH", "headersHelper 출력이 JSON이 아닙니다", 3); }
  return h;
}
