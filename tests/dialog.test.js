// 앱 안 확인창(client/shared/dialog.js) — 브라우저 기본 confirm/alert/prompt를 다시 쓰지 않게 지키고, 창 자체를 진짜 브라우저에서 시험한다.
//
// 왜(2026-12-06 오너 보고 "웹 기본 확인이라 중간에 프레젠테이션이 꺼진다"): 크롬·엣지는 기본 대화상자를 띄우면 그 창이 연 창들의
// HTML 전체 화면을 끈다(WebContentsImpl::RunJavaScriptDialog → ForSecurityDropFullscreen). ▶ 발표로 연 발표 창은 rel=noopener여도
// "원래 연 창"이 편집기로 남아, 편집기에서 장 하나 지우려고 확인창을 띄우면 프로젝터의 발표 화면이 전체 화면에서 빠졌다.
//
// ① 소스 가드(항상): client/ 아래 어디에도 confirm( · alert( · prompt( · beforeunload가 없다(주석 제외). 발표·보기 화면은 창 모듈도 싣지 않는다.
// ② 창 시험(크롬이 있을 때 — 없으면 건너뛴다): 헤드리스 크롬에 작은 시험 쪽을 띄워 확인·취소·Esc·Enter·위험 동작 포커스·Tab 가두기·
//    포커스 돌려주기·입력 검사·순서대로 하나씩·글자 그대로(HTML 아님)·키가 창 밖으로 새지 않음·이벤트 루프가 멈추지 않음·토스트를 본다.
//    CHROME=<경로>로 다른 크롬을 쓸 수 있다.
import { test, expect, describe, beforeAll, afterAll } from "bun:test";
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const ROOT = join(import.meta.dir, "..");
const CLIENT = join(ROOT, "client");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|mjs|html)$/.test(name)) out.push(p);
  }
  return out;
}
// 주석을 뺀 소스(줄 번호는 유지). 문자열 안의 "//"(주소)는 앞이 콜론이면 남긴다.
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .split("\n").map((line) => line.replace(/(^|[^:"'`\\])\/\/.*$/, "$1")).join("\n");
}
// window.confirm( · confirm( · self.alert( · globalThis.prompt( · window["confirm"] — 그러나 ui.confirm( · function confirm( 은 아니다
const NATIVE_CALL = /(?<![.\w$])(?<!function\s+)(?:(?:window|self|globalThis|top|parent|opener)\s*\.\s*)?\b(confirm|alert|prompt)\s*\(/;
const NATIVE_BRACKET = /\b(?:window|self|globalThis)\s*\[\s*["'`](confirm|alert|prompt)["'`]\s*\]/;
const UNLOAD = /\bbeforeunload\b|\bonbeforeunload\b/;

describe("소스 가드 — 브라우저 기본 대화상자를 쓰지 않는다", () => {
  const files = walk(CLIENT);
  test("client/ 파일을 다 훑는다", () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith("editor/editor.js"))).toBe(true);
  });
  test("confirm( · alert( · prompt( · beforeunload가 없다 — 앱 안 창(client/shared/dialog.js)을 쓴다", () => {
    const hits = [];
    for (const f of files) {
      const lines = stripComments(readFileSync(f, "utf8")).split("\n");
      lines.forEach((line, i) => {
        if (NATIVE_CALL.test(line) || NATIVE_BRACKET.test(line) || UNLOAD.test(line)) hits.push(`${relative(ROOT, f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    // beforeunload가 꼭 필요해지면(저장 안 된 편집 보호) 여기서 막힌다 — 먼저 저장하는 길을 찾고, 그래도 필요하면 이유를 적고 예외로 둔다.
    expect(hits).toEqual([]);
  });
  test("가드 정규식이 실제로 잡는다(거짓 통과 방지)", () => {
    for (const bad of ["if (!confirm(`x`)) return;", "window.alert('x')", "const n = prompt(\"이름\")", "self.confirm (1)", "window['prompt']('a')", "addEventListener('beforeunload', f)"])
      expect(NATIVE_CALL.test(bad) || NATIVE_BRACKET.test(bad) || UNLOAD.test(bad)).toBe(true);
    for (const ok of ["await ui.confirm({ title })", "export function confirm(o) {", "confirmRemove(s.id)", "askRemove(id)", "const promptText = 1", "ui.alert(x)", "confirmSwitchPresentation()"])
      expect(NATIVE_CALL.test(ok) || NATIVE_BRACKET.test(ok) || UNLOAD.test(ok)).toBe(false);
    expect(stripComments("a(); // confirm(1)\nb = 'https://x'; /* alert(2) */")).not.toMatch(NATIVE_CALL);
  });
  test("편집기는 창 모듈을 싣고 그 CSS를 링크한다", () => {
    expect(readFileSync(join(CLIENT, "editor/editor.js"), "utf8")).toMatch(/import \{ ui, isDialogOpen \} from "\/shared\/dialog\.js"/);
    expect(readFileSync(join(CLIENT, "editor/index.html"), "utf8")).toContain('href="/shared/styles/dialog.css"');
  });
  test("발표 화면·공개 보기 화면에는 창이 뜨지 않는다(창 모듈을 싣지 않는다 — 창은 동작한 그 창의 것)", () => {
    for (const p of ["presenter/presenter.js", "presenter/index.html", "viewer/viewer.js", "viewer/index.html"])
      expect(readFileSync(join(CLIENT, p), "utf8")).not.toMatch(/dialog\.js|dialog\.css/);
  });
  test("창 모듈: 글자는 textContent로만 넣는다(innerHTML 없음) · <dialog>.showModal · 위험 동작은 [취소]에 첫 포커스", () => {
    const src = stripComments(readFileSync(join(CLIENT, "shared/dialog.js"), "utf8"));
    expect(src).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    expect(src).toMatch(/showModal\(\)/);
    expect(src).toMatch(/spec\.danger \? dlg\.querySelector\('\[data-act="cancel"\]'\)/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
const CHROME = process.env.CHROME || [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/shared/styles/dialog.css"><title>dialog test</title></head>
<body style="margin:0;background:#0f1117;color:#eee;font-family:sans-serif">
<button id="trigger">열기</button> <button id="other">다른 단추</button> <input id="field" value="밖">
<script type="module">
  import { ui, isDialogOpen } from "/shared/dialog.js";
  window.ui = ui; window.isDialogOpen = isDialogOpen;
  window.__docKeys = []; document.addEventListener("keydown", (e) => window.__docKeys.push(e.key));
  window.__docDown = 0; document.addEventListener("pointerdown", () => window.__docDown++);
  window.__ticks = 0; setInterval(() => window.__ticks++, 20);
  window.__ready = true;
</script></body></html>`;

describe.skipIf(!CHROME)("앱 안 확인창 — 헤드리스 크롬", () => {
  let server, chrome, profile, ws, base, nextId = 0;
  const waiters = new Map(), dialogsNative = [];
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId; waiters.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const KEYS = { Enter: [13, "\r"], Escape: [27], Tab: [9], Delete: [46], a: [65, "a"] };
  const key = async (k, { shift = false } = {}) => {
    const [code, text] = KEYS[k];
    const base = { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    await sleep(30);
  };
  const clickAt = async (x, y) => {
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    await sleep(40);
  };
  const click = async (sel) => {
    const p = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
    if (!p) throw new Error(`없음: ${sel}`);
    await clickAt(p.x, p.y);
  };
  // 창을 열고(약속은 window.__p에 둔다) 뜰 때까지 기다린다
  const open = async (expr) => {
    await ev(`window.__res = undefined; window.__p = (${expr}).then((v) => { window.__res = { v }; }); true`);
    for (let i = 0; i < 50 && !(await ev(`!!document.querySelector("dialog.lyra-dialog[open]")`)); i++) await sleep(20);
    await sleep(30);
  };
  const result = async () => {
    for (let i = 0; i < 100 && !(await ev("!!window.__res")); i++) await sleep(20);
    return ev("window.__res ? window.__res.v : '⏳ 아직 열림'");
  };
  const focused = () => ev(`(() => { const a = document.activeElement; return a?.dataset?.act || a?.id || a?.tagName; })()`);
  const fresh = async () => { await send("Page.navigate", { url: `${base}/t.html` }); for (let i = 0; i < 100 && !(await ev("!!window.__ready").catch(() => false)); i++) await sleep(30); };

  beforeAll(async () => {
    server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      fetch(req) {
        const { pathname } = new URL(req.url);
        if (pathname === "/t.html") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
        if (pathname === "/shared/dialog.js") return new Response(Bun.file(join(CLIENT, "shared/dialog.js")), { headers: { "content-type": "text/javascript" } });
        if (pathname === "/shared/styles/dialog.css") return new Response(Bun.file(join(CLIENT, "shared/styles/dialog.css")), { headers: { "content-type": "text/css" } });
        return new Response("not found", { status: 404 });
      },
    });
    base = `http://127.0.0.1:${server.port}`;
    profile = mkdtempSync(join(tmpdir(), "lyra-dialog-test-"));
    chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1280,800", "about:blank"], { stdio: "ignore" });
    let port;
    for (let i = 0; i < 100 && !port; i++) { try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { await sleep(100); } }
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find((t) => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && waiters.has(m.id)) { const w = waiters.get(m.id); waiters.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); }
      else if (m.method === "Page.javascriptDialogOpening") { dialogsNative.push(m.params.message); send("Page.handleJavaScriptDialog", { accept: false }); }
    };
    await new Promise((r) => (ws.onopen = r));
    await send("Page.enable"); await send("Runtime.enable");
    await fresh();
  }, 30000);
  afterAll(() => {
    try { ws?.close(); } catch {}
    chrome?.kill();
    server?.stop(true);
    try { rmSync(profile, { recursive: true, force: true }); } catch {}
  });

  test("확인: [확인] → true · [취소] → false · 접근성 속성 · 글자는 HTML이 아니다 · 기본 대화상자는 안 뜬다", async () => {
    await fresh();
    await open(`ui.confirm({ title: "장 3개를 지울까요?", message: "<img src=x onerror=window.__xss=1> 되돌리기로 살릴 수 있습니다.", confirmText: "지우기" })`);
    const a = await ev(`(() => { const d = document.querySelector("dialog.lyra-dialog"); const t = document.getElementById(d.getAttribute("aria-labelledby")); const m = document.getElementById(d.getAttribute("aria-describedby"));
      return { role: d.getAttribute("role"), modal: d.getAttribute("aria-modal"), title: t?.textContent, msg: m?.textContent, img: !!d.querySelector("img"), open: isDialogOpen(), lock: document.documentElement.classList.contains("lyra-dialog-open"),
        ok: d.querySelector('[data-act="ok"]').textContent, cancel: d.querySelector('[data-act="cancel"]').textContent }; })()`);
    expect(a).toEqual({ role: "alertdialog", modal: "true", title: "장 3개를 지울까요?", msg: "<img src=x onerror=window.__xss=1> 되돌리기로 살릴 수 있습니다.", img: false, open: true, lock: true, ok: "지우기", cancel: "취소" });
    await click('[data-act="ok"]');
    expect(await result()).toBe(true);
    expect(await ev(`[!!document.querySelector("dialog.lyra-dialog"), isDialogOpen(), document.documentElement.classList.contains("lyra-dialog-open"), window.__xss || 0]`)).toEqual([false, false, false, 0]);
    await open(`ui.confirm("지울까요?")`);
    await click('[data-act="cancel"]');
    expect(await result()).toBe(false);
    expect(dialogsNative).toEqual([]);
  }, 20000);

  test("키보드: 보통 확인은 [확인]에 포커스 → Enter = 확인 · Esc = 취소 · 위험 동작은 [취소]에 포커스 → Enter = 취소", async () => {
    await fresh();
    await open(`ui.confirm({ title: "서식을 붙일까요?" })`);
    expect(await focused()).toBe("ok");
    await key("Enter");
    expect(await result()).toBe(true);
    await open(`ui.confirm({ title: "서식을 붙일까요?" })`);
    await key("Escape");
    expect(await result()).toBe(false);
    await open(`ui.confirm({ title: "예배를 지울까요?", danger: true, confirmText: "예배 지우기" })`);
    expect(await focused()).toBe("cancel");
    expect(await ev(`document.querySelector('[data-act="ok"]').classList.contains("ld-danger")`)).toBe(true);
    await key("Enter");
    expect(await result()).toBe(false);
  }, 20000);

  test("Tab은 창 안에서만 돈다 · 닫으면 누른 단추로 포커스가 돌아온다", async () => {
    await fresh();
    await click("#trigger");
    expect(await focused()).toBe("trigger");
    await ev(`document.getElementById("trigger").onclick = () => { window.__p = ui.confirm({ title: "확인" }).then((v) => { window.__res = { v }; }); }; true`);
    await ev(`window.__res = undefined; true`);
    await click("#trigger");
    await sleep(80);
    const seen = [];
    for (let i = 0; i < 4; i++) { seen.push(await focused()); await key("Tab"); }
    expect(seen).toEqual(["ok", "cancel", "ok", "cancel"]);
    await key("Tab", { shift: true });
    expect(await focused()).toBe("cancel");
    await key("Escape");
    expect(await result()).toBe(false);
    expect(await focused()).toBe("trigger");
  }, 20000);

  test("사파리처럼 눌러도 단추에 포커스가 안 가도 닫으면 그 단추로 돌아온다 · Tab은 입력칸과 단추를 다 돈다(WebKit 실측)", async () => {
    await fresh();
    // 사파리(맥·아이패드)는 단추를 눌러도 포커스를 주지 않는다 — mousedown 기본 동작을 막아 같은 상태를 만든다(activeElement = body)
    await ev(`(() => { const t = document.getElementById("trigger"); t.addEventListener("mousedown", (e) => e.preventDefault());
      t.onclick = () => { window.__p = ui.confirm({ title: "확인" }).then((v) => { window.__res = { v }; }); }; document.activeElement?.blur(); window.__res = undefined; return true })()`);
    await click("#trigger");
    await sleep(80);
    expect(await ev(`!!document.querySelector("dialog.lyra-dialog[open]")`)).toBe(true);
    await key("Escape");
    expect(await result()).toBe(false);
    expect(await focused()).toBe("trigger");
    // 입력창: Tab = 입력칸 → [취소] → [확인] → 입력칸(브라우저 기본 Tab 순서에 맡기지 않는다 — 사파리는 단추를 건너뛰어 창 밖으로 나갔다)
    await open(`ui.prompt({ title: "이름", value: "abc" })`);
    const seen = [];
    for (let i = 0; i < 4; i++) { seen.push(await focused()); await key("Tab"); }
    expect(seen[0]).toMatch(/^ld\d+-f0$/);
    expect(seen.slice(1)).toEqual(["cancel", "ok", seen[0]]);
    await key("Escape");
    expect(await result()).toBe(null);
  }, 20000);

  test("창이 떠 있는 동안 키·포인터가 창 밖(편집기 단축키·메뉴 닫기)으로 새지 않는다 · 바깥(어두운 곳)을 누르면 취소", async () => {
    await fresh();
    await open(`ui.confirm({ title: "지울까요?", danger: true })`);
    await ev(`window.__docKeys.length = 0; window.__docDown = 0; true`);
    await key("Delete"); await key("a");
    await ev(`document.body.focus(); document.activeElement.blur(); true`);   // 포커스가 창 밖으로 빠져도
    await key("Delete");
    expect(await ev(`window.__docKeys`)).toEqual([]);
    expect(await ev(`!!document.querySelector("dialog.lyra-dialog[open]")`)).toBe(true);
    await clickAt(8, 8);   // 어두운 곳
    expect(await result()).toBe(false);
    expect(await ev(`window.__docDown`)).toBe(0);
  }, 20000);

  test("이벤트 루프를 막지 않는다 — 창이 떠 있는 동안에도 타이머가 돈다(기본 confirm은 이 창의 스크립트를 멈춘다)", async () => {
    await fresh();
    await open(`ui.confirm({ title: "기다리기" })`);
    const t0 = await ev("window.__ticks");
    await sleep(500);
    const t1 = await ev("window.__ticks");
    expect(t1 - t0).toBeGreaterThan(10);
    await key("Escape");
    expect(await result()).toBe(false);
  }, 20000);

  test("입력창: 처음 값 · 비우면 막고 오류 문장 · validate · Enter = 제출 · 취소 = null · 바깥을 눌러도 적던 글이 날아가지 않는다", async () => {
    await fresh();
    await open(`ui.prompt({ title: "템플릿 이름", label: "새 이름", value: "가사 디자인" })`);
    expect(await ev(`(() => { const i = document.querySelector(".ld-input"); return [document.activeElement === i, i.value, i.selectionStart, i.selectionEnd, document.querySelector("dialog").getAttribute("role"), document.querySelector('label[for="' + i.id + '"]')?.textContent]; })()`))
      .toEqual([true, "가사 디자인", 0, 6, "dialog", "새 이름"]);
    await ev(`(() => { const i = document.querySelector(".ld-input"); i.value = "   "; i.dispatchEvent(new Event("input")); return true; })()`);
    await key("Enter");
    expect(await ev(`[!!document.querySelector("dialog[open]"), document.querySelector(".ld-input").getAttribute("aria-invalid"), document.querySelector(".ld-err").textContent]`)).toEqual([true, "true", "입력하세요."]);
    await clickAt(8, 8);   // 입력창은 바깥을 눌러도 닫히지 않는다
    expect(await ev(`!!document.querySelector("dialog[open]")`)).toBe(true);
    await ev(`document.querySelector(".ld-input").select(); true`);
    await send("Input.insertText", { text: "새 찬양 디자인" });
    await key("Enter");
    expect(await result()).toBe("새 찬양 디자인");
    await open(`ui.prompt({ title: "이름" })`);
    await key("Escape");
    expect(await result()).toBe(null);
    // validate: 이름을 그대로 적어야 통과(서비스 토큰 빼기)
    await open(`ui.prompt({ title: "빼기", danger: true, validate: (v) => v.trim() === "bot:weekly" ? "" : "이름이 맞지 않습니다." })`);
    await send("Input.insertText", { text: "bot:week" });
    await key("Enter");
    expect(await ev(`document.querySelector(".ld-err").textContent`)).toBe("이름이 맞지 않습니다.");
    expect(await ev(`(() => { const i = document.querySelector(".ld-input"); return [document.activeElement === i, i.selectionStart, i.selectionEnd]; })()`)).toEqual([true, 0, 8]);   // 틀린 글을 골라 둔다 → 다시 적기 쉽게
    await send("Input.insertText", { text: "bot:weekly" });
    await key("Enter");
    expect(await result()).toBe("bot:weekly");
  }, 20000);

  test("여러 칸 입력(예배 만들기) → 객체 · 고르기(셋 중 하나) → 값 / 취소 → null", async () => {
    await fresh();
    await open(`ui.form({ title: "새 예배", fields: [{ name: "title", label: "제목", value: "주일 예배" }, { name: "date", label: "날짜", type: "date", value: "2030-12-22" }, { name: "part", label: "부", value: "", required: false }] })`);
    expect(await ev(`document.querySelectorAll(".ld-input").length`)).toBe(3);
    await click('[data-act="ok"]');
    expect(await result()).toEqual({ title: "주일 예배", date: "2030-12-22", part: "" });
    await open(`ui.choose({ title: "첨부도 담을까요?", choices: [{ value: "refs", text: "참조만" }, { value: "all", text: "첨부까지", primary: true }] })`);
    expect(await focused()).toBe("choice-all");
    await click('[data-act="choice-refs"]');
    expect(await result()).toBe("refs");
    await open(`ui.choose({ title: "첨부도 담을까요?", choices: [{ value: "refs", text: "참조만" }, { value: "all", text: "첨부까지", primary: true }] })`);
    await key("Escape");
    expect(await result()).toBe(null);
  }, 20000);

  test("한 번에 하나씩 — 두 번째 창은 첫 창이 닫힌 뒤에 뜬다 · 알림창은 닫을 때까지 기다린다", async () => {
    await fresh();
    await ev(`window.__order = []; ui.alert({ title: "첫째" }).then(() => window.__order.push(1)); ui.confirm({ title: "둘째" }).then((v) => window.__order.push(v)); true`);
    await sleep(80);
    expect(await ev(`[document.querySelectorAll("dialog.lyra-dialog").length, document.querySelector(".ld-title").textContent]`)).toEqual([1, "첫째"]);
    await key("Enter");
    await sleep(80);
    expect(await ev(`document.querySelector(".ld-title")?.textContent`)).toBe("둘째");
    await key("Enter");
    await sleep(80);
    expect(await ev(`window.__order`)).toEqual([1, true]);
  }, 20000);

  test("새 창을 여는 확인(▶ 발표): [확인]이 진짜 링크(target=_blank · rel=noopener)", async () => {
    await fresh();
    await open(`ui.confirm({ title: "발표를 바꿀까요?", danger: true, href: "/presenter/?start=x", confirmText: "이 예배로 발표" })`);
    expect(await ev(`(() => { const a = document.querySelector('[data-act="ok"]'); return [a.tagName, a.getAttribute("href"), a.target, a.rel]; })()`)).toEqual(["A", "/presenter/?start=x", "_blank", "noopener"]);
    await key("Escape");
    expect(await result()).toBe(false);
  }, 20000);

  test("토스트: 막지 않는다 · 오류는 assertive + ✕ · 보통 알림은 곧 사라진다", async () => {
    await fresh();
    await ev(`ui.toast("복사됨"); true`);
    expect(await ev(`(() => { const t = document.getElementById("toast"); return [t.classList.contains("show"), t.getAttribute("role"), t.getAttribute("aria-live"), t.textContent, !!t.querySelector("button")]; })()`)).toEqual([true, "status", "polite", "복사됨", false]);
    await sleep(1700);
    expect(await ev(`document.getElementById("toast").classList.contains("show")`)).toBe(false);
    await ev(`ui.toast("빼지 못했습니다: 마지막 관리자", { kind: "error" }); true`);
    expect(await ev(`(() => { const t = document.getElementById("toast"); return [t.classList.contains("toast-error"), t.getAttribute("aria-live"), t.querySelector(".toast-text").textContent, t.querySelector(".toast-x")?.getAttribute("aria-label")]; })()`)).toEqual([true, "assertive", "빼지 못했습니다: 마지막 관리자", "알림 닫기"]);
    await click(".toast-x");
    expect(await ev(`document.getElementById("toast").classList.contains("show")`)).toBe(false);
    expect(dialogsNative).toEqual([]);
  }, 20000);
});
