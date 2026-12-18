// 소스 무결성 가드 — 병합 충돌 흔적(<<<<<<< ======= >>>>>>>)과 CSS 괄호 짝.
// 왜: PR #33을 #32 위로 다시 쌓을 때 editor.css에 "=======" 한 줄이 남고 사운드 탭 @media 블록의 "}"가 빠졌다.
// 브라우저는 오류 없이 그 뒤 규칙(휴대폰 되돌리기 창 한 줄 배치)을 조용히 버려서 다른 시험이 모두 통과했다.
import { test, expect } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");
const DIRS = ["client", "core", "server", "adapters", "cloud/src", "cloud/test", "cloud/migrate", "scripts", "tests"];
const EXT = /\.(css|js|html|json|sql|md)$/;
const SKIP = /(node_modules|\/vendor\/|\.generated\.|\/__snapshots__\/)/;

function walk(dir, out = []) {
  let names;
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    const p = join(dir, n);
    if (SKIP.test(p)) continue;
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (EXT.test(n)) out.push(p);
  }
  return out;
}
const files = DIRS.flatMap((d) => walk(join(ROOT, d)));
const MARKER = /^(<{7}(?: |$)|={7}$|>{7}(?: |$)|\|{7}(?: |$))/m;

// CSS: 주석·문자열을 뺀 뒤 { } 짝을 센다 — 깊이가 음수가 되거나 끝에서 0이 아니면 실패
export function cssBraceProblem(src) {
  let depth = 0, line = 1, i = 0;
  const opens = [];
  while (i < src.length) {
    const c = src[i];
    if (c === "\n") { line++; i++; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end < 0) return `주석이 닫히지 않음 (${line}번째 줄)`;
      for (let k = i; k < end; k++) if (src[k] === "\n") line++;
      i = end + 2; continue;
    }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < src.length && src[k] !== c) { if (src[k] === "\\") k++; if (src[k] === "\n") return `문자열이 닫히지 않음 (${line}번째 줄)`; k++; }
      i = k + 1; continue;
    }
    if (c === "{") { depth++; opens.push(line); }
    else if (c === "}") { depth--; opens.pop(); if (depth < 0) return `짝 없는 "}" (${line}번째 줄)`; }
    i++;
  }
  return depth ? `닫히지 않은 "{" ${depth}개 (마지막으로 연 곳 ${opens.at(-1)}번째 줄)` : null;
}

test("병합 충돌 흔적이 없다", () => {
  expect(files.length).toBeGreaterThan(50);
  const bad = files.filter((f) => MARKER.test(readFileSync(f, "utf8"))).map((f) => relative(ROOT, f));
  expect(bad).toEqual([]);
});

test("CSS 괄호 짝이 맞다 (주석·문자열 제외)", () => {
  const css = files.filter((f) => f.endsWith(".css"));
  expect(css.length).toBeGreaterThan(3);
  const bad = css.map((f) => [relative(ROOT, f), cssBraceProblem(readFileSync(f, "utf8"))]).filter(([, p]) => p);
  expect(bad).toEqual([]);
});

test("가드가 실제로 잡는다 — 깨진 예시", () => {
  expect(cssBraceProblem("@media (x) {\n a { b: c; }\n")).toContain("닫히지 않은");
  expect(cssBraceProblem("a { b: c; } }")).toContain("짝 없는");
  expect(cssBraceProblem('/* { */ a { content: "}"; }')).toBeNull();
  expect(MARKER.test("a {}\n=======\nb {}")).toBe(true);
  expect(MARKER.test("/* ====================\n   제목\n   ======= */")).toBe(false);
  // 고치기 전 editor.css 모양: 끝 블록이 닫히지 않았다
  expect(cssBraceProblem("@media (pointer: coarse) {\n .a { x: 1 }\n=======\n@media only screen { .b { y: 2 } }\n")).toContain("닫히지 않은");
});
