#!/usr/bin/env bun
// 설치판을 읽기 전용으로 돌리기·되돌리기 — 클라우드로 옮기는 날(설계 7장 2단계 "공존").
//
//   bun run scripts/lyra-readonly.js on  [--cloud-url https://…] [--note "…"]   # data/READONLY를 만든다
//   bun run scripts/lyra-readonly.js off                                        # 지운다(되돌리기 — 클라우드를 접을 때)
//   bun run scripts/lyra-readonly.js status
//
// data/READONLY가 있으면 설치판은 **다음에 켤 때부터** 읽기 전용이다(LYRA_READONLY=1과 같다 — 환경변수가 있으면 그쪽이 이긴다).
// 읽기·발표·"클라우드에서 이번 주 예배 받기"만 되고 편집·추가·삭제는 READONLY로 거절된다.
// 파일 하나라 스크립트 없이도 된다: 데이터 폴더(시작 로그의 "데이터:" 줄)에 READONLY라는 빈 파일을 만들면 된다(윈도우 방송실 PC).
// 이 스크립트는 거기에 클라우드 주소를 적어 둬서 편집기가 "편집은 클라우드에서"라고 안내하게 한다.
// LYRA_DATA로 다른 데이터 폴더(사본)를 가리킬 수 있다.
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "../core/lib/paths.js";
import { READONLY_FILE, readonlyState } from "../core/runtime/local.js";

const FILE = join(DATA_DIR, READONLY_FILE);

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function show() {
  const s = readonlyState({ env: process.env.LYRA_READONLY });
  console.log(`데이터 폴더: ${DATA_DIR}`);
  if (!s.on) { console.log("상태: 편집 가능(읽기 전용 아님)"); return; }
  console.log(`상태: 읽기 전용 (${s.source === "env" ? "LYRA_READONLY 환경변수" : FILE})`);
  if (s.cloud_url) console.log(`클라우드: ${s.cloud_url}`);
  if (s.since) console.log(`언제부터: ${s.since}`);
  if (s.note) console.log(`메모: ${s.note}`);
}

const cmd = process.argv[2];
if (cmd === "on") {
  const url = arg("--cloud-url");
  if (url) { try { new URL(url); } catch { console.error(`❌ 주소가 잘못됐습니다: ${url}`); process.exit(2); } }
  const prev = existsSync(FILE) ? (() => { try { return JSON.parse(readFileSync(FILE, "utf8")); } catch { return {}; } })() : {};
  const info = { cloud_url: url ?? prev.cloud_url ?? null, since: prev.since ?? new Date().toISOString(), note: arg("--note") ?? prev.note ?? null };
  writeFileSync(FILE, JSON.stringify(info, null, 2) + "\n");
  console.log("✅ 읽기 전용 표시를 남겼습니다 — Lyra를 다시 켜면 적용됩니다.");
  show();
} else if (cmd === "off") {
  if (existsSync(FILE)) { rmSync(FILE); console.log("✅ 읽기 전용 표시를 지웠습니다 — Lyra를 다시 켜면 편집할 수 있습니다."); }
  else console.log("읽기 전용 표시가 없습니다.");
  if (process.env.LYRA_READONLY) console.log("⚠️ LYRA_READONLY 환경변수가 남아 있습니다 — 그것도 지워야 편집할 수 있습니다.");
  show();
} else if (cmd === "status") {
  show();
} else {
  console.error("사용법: bun run scripts/lyra-readonly.js on [--cloud-url https://…] [--note …] | off | status");
  process.exit(2);
}
