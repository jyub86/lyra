// 앱 안 확인창 · 알림창 · 입력창 · 토스트 — 브라우저 기본 confirm()/alert()/prompt()를 대신한다.
//
// 왜(2026-12-06 오너 보고 "웹 기본 확인이라 중간에 프레젠테이션이 꺼진다"):
//   크롬·엣지(Chromium)는 기본 대화상자(alert/confirm/prompt)를 띄울 때 **그 창이 연 창들의 전체 화면(F)을 보안상 끈다**
//   (WebContentsImpl::RunJavaScriptDialog → ForSecurityDropFullscreen, crbug.com/728276). ▶ 발표로 연 발표 창은 rel=noopener여도
//   "원래 연 창(original opener)"이 편집기로 기록되므로, 편집기에서 장 하나 지우려고 확인창을 띄우면 프로젝터의 발표 화면이
//   전체 화면에서 빠져 창틀·작업 표시줄이 나온다(실측: 확인창이 뜬 지 13ms 뒤 fullscreenchange → false, 닫아도 돌아오지 않는다).
//   이 모듈의 창은 그냥 이 문서 안의 <dialog>라 브라우저가 아무것도 끄지 않는다 — 발표·WebSocket·영상은 그대로 돈다.
//
// 쓰는 법(모두 Promise — 이벤트 루프를 막지 않는다):
//   await ui.confirm({ title, message, confirmText, cancelText, danger })   → true / false
//     — href를 주면 [확인]이 진짜 링크(새 창). onOpen = 그 링크를 누르는 순간 부른다(창이 닫히는 건 다음 차례 — 그때 이 탭은
//       뒤로 가 있어 타이머가 늦어질 수 있다).
//   await ui.alert({ title, message, confirmText })                         → undefined
//   await ui.prompt({ title, message, label, value, validate, ... })        → 문자열 / null(취소)
//   await ui.form({ title, fields: [{ name, label, value, type, validate }] }) → { name: 값 } / null
//   await ui.choose({ title, message, choices: [{ value, text, primary }] }) → 고른 value / null(취소)
//   await ui.sheet({ title, message, build: (done) => Node | Node[], onSubmit, wide }) → done(값)의 값 / null(닫기)
//     — 내용을 직접 만드는 창(발표 세션 고르기). 안의 링크·단추가 done(값)을 부르면 닫힌다. data-autofocus = 처음 포커스.
//   ui.toast(text, { kind: "info" | "error", ms })                          → 막지 않는 짧은 알림
//   문자열 하나만 주면 message로 본다: ui.confirm("지울까요?")
//
// 규칙: 한 번에 하나만 뜬다(두 번째는 첫 창이 닫힌 뒤 — 순서대로). 위험한 동작(danger)은 빨간 단추에 첫 포커스가 [취소]라
//   Enter가 실수로 지우지 않는다. Esc = 취소. 바깥(어두운 곳)을 누르면 취소(입력창은 적던 글이 날아가지 않게 그대로 둔다).
//   창이 떠 있는 동안 키·포인터 이벤트는 창 밖(편집기 단축키 · 메뉴 닫기 · 속성 서랍)으로 새지 않는다.
//   글자는 textContent로만 넣는다(예배 제목·이메일 같은 남이 쓴 글이 HTML로 해석되지 않게).

const CSS_HREF = "/shared/styles/dialog.css";
let seq = 0;
let chain = Promise.resolve();
let current = null;   // 지금 떠 있는 창 { dlg, finish }

/** 앱 안 창이 떠 있는지(편집기 단축키 가드용). */
export function isDialogOpen() { return !!current; }

function ensureCss() {
  if (typeof document === "undefined") return;
  if (document.querySelector(`link[href="${CSS_HREF}"]`)) return;
  const l = document.createElement("link");
  l.rel = "stylesheet"; l.href = CSS_HREF;
  document.head.appendChild(l);
}

const asOpts = (o) => (typeof o === "string" ? { message: o } : { ...(o || {}) });
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const visible = (n) => !!n && n.isConnected && !n.closest("[hidden]") && n.getClientRects().length > 0;
// 사파리(맥·아이패드)는 단추를 눌러도 그 단추에 포커스를 주지 않는다(activeElement = body) → 창을 닫은 뒤
// 포커스를 돌려줄 자리로 "방금 누른 단추"를 기억해 둔다(WebKit 실측).
let lastPress = null;
document.addEventListener("pointerdown", (e) => { lastPress = { el: e.target?.closest?.(FOCUSABLE) || null, at: Date.now() }; }, true);

// 순서대로 하나씩 — 앞 창이 닫혀야 다음 창이 뜬다.
function enqueue(spec) {
  const run = chain.then(() => open(spec));
  chain = run.then(() => {}, () => {});
  return run;
}

function open(spec) {
  ensureCss();
  return new Promise((resolve) => {
    const id = `ld${++seq}`;
    let trigger = document.activeElement;
    if ((!trigger || trigger === document.body) && lastPress?.el && Date.now() - lastPress.at < 5000 && !lastPress.el.closest("dialog.lyra-dialog")) trigger = lastPress.el;
    const dlg = el("dialog", `lyra-dialog${spec.danger ? " danger" : ""}`);
    dlg.dataset.kind = spec.kind;
    dlg.setAttribute("role", spec.fields?.length || spec.build ? "dialog" : "alertdialog");
    dlg.setAttribute("aria-modal", "true");
    const box = el("form", `ld-box${spec.wide ? " ld-wide" : ""}`);
    box.noValidate = true;
    if (spec.title) {
      const h = el("h2", "ld-title", spec.title); h.id = `${id}-t`;
      box.append(h);
      dlg.setAttribute("aria-labelledby", h.id);
    }
    if (spec.message) {
      const p = el("p", "ld-msg", spec.message); p.id = `${id}-m`;
      box.append(p);
      dlg.setAttribute(spec.title ? "aria-describedby" : "aria-labelledby", p.id);
    }
    // 직접 만든 내용(ui.sheet) — 안에서 done(값)을 부르면 닫힌다(finish는 아래 함수 선언이라 여기서도 닿는다).
    if (typeof spec.build === "function") {
      const content = spec.build((v) => finish(v));
      const wrap = el("div", "ld-content");
      wrap.append(...[].concat(content).filter(Boolean));
      box.append(wrap);
    }
    // 입력칸
    const inputs = [];
    if (spec.fields?.length) {
      const wrap = el("div", "ld-fields");
      spec.fields.forEach((f, i) => {
        const fid = `${id}-f${i}`;
        const lab = el("label", "ld-field");
        lab.htmlFor = fid;
        if (f.label) lab.append(el("span", "ld-label", f.label));
        const inp = el("input", "ld-input");
        inp.id = fid;
        inp.name = f.name;
        inp.type = f.type || "text";
        inp.value = f.value ?? "";
        inp.autocomplete = f.autocomplete || "off";
        inp.spellcheck = false;
        if (f.placeholder) inp.placeholder = f.placeholder;
        if (f.inputmode) inp.inputMode = f.inputmode;
        if (f.maxLength) inp.maxLength = f.maxLength;
        if (f.required !== false) inp.setAttribute("aria-required", "true");
        const err = el("span", "ld-err"); err.id = `${fid}-e`; err.setAttribute("aria-live", "assertive");
        const describedBy = [err.id];
        if (f.hint) { const h = el("span", "ld-hint", f.hint); h.id = `${fid}-h`; describedBy.unshift(h.id); lab.append(inp, h, err); }
        else lab.append(inp, err);
        inp.setAttribute("aria-describedby", describedBy.join(" "));
        inp.addEventListener("input", () => { if (inp.getAttribute("aria-invalid")) { inp.removeAttribute("aria-invalid"); err.textContent = ""; } });
        inputs.push({ f, inp, err });
        wrap.append(lab);
      });
      box.append(wrap);
    }
    // 단추: [취소] [확인] (넓은 화면은 오른쪽 정렬, 휴대폰은 반반)
    const acts = el("div", "ld-acts");
    const buttons = [];
    if (spec.cancelText) {
      const b = el("button", "ld-btn", spec.cancelText);
      b.type = "button"; b.dataset.act = "cancel";
      b.addEventListener("click", () => finish(spec.dismissValue));
      buttons.push(b);
    }
    for (const c of spec.choices || []) {
      let b;
      if (c.href) {
        // 새 창을 여는 확인(▶ 발표) — 단추가 진짜 링크라야 그 탭이 사용자 동작으로 열린다(팝업 차단·사파리).
        b = el("a", "ld-btn", c.text);
        b.href = c.href; b.target = c.target || "_blank"; b.rel = "noopener";
        // 링크 기본 동작(새 창)이 먼저 — 창은 다음 차례에 닫는다. 그런데 새 창이 앞으로 오면 이 탭은 뒤로 가서 크롬이 타이머를
        // 몇 초씩 늦춘다(뒤 탭 타이머 예산) → 꼭 지금 해야 할 일(따라갈 세션 바꾸기 등)은 onOpen으로 누르는 그 순간에 한다.
        b.addEventListener("click", () => { try { c.onOpen?.(); } catch (e) { console.error(e); } setTimeout(() => finish(c.value), 0); });
      } else {
        b = el("button", "ld-btn", c.text);
        b.type = c.submit ? "submit" : "button";
        if (!c.submit) b.addEventListener("click", () => finish(c.value));
      }
      b.dataset.act = c.act || "choice";
      if (c.primary) b.classList.add("ld-primary");
      if (c.primary && spec.danger) b.classList.add("ld-danger");
      buttons.push(b);
    }
    acts.append(...buttons);
    if (buttons.length > 2) acts.classList.add("many");
    box.append(acts);
    dlg.append(box);

    // Enter(입력칸) · 제출 단추 → 검사 후 확인
    let composing = false;   // 한글 조합 중 Enter는 글자를 끝내는 것이지 제출이 아니다(사파리)
    box.addEventListener("compositionstart", () => { composing = true; });
    box.addEventListener("compositionend", () => { setTimeout(() => { composing = false; }, 0); });
    box.addEventListener("submit", (e) => {
      e.preventDefault();
      if (composing) return;
      if (spec.build) { spec.onSubmit?.(e); return; }   // 직접 만든 내용: Enter를 그 창이 정한다(닫지 않는다)
      if (!inputs.length) { finish(spec.submitValue); return; }
      const values = Object.fromEntries(inputs.map(({ f, inp }) => [f.name, inp.value]));
      let firstBad = null;
      for (const { f, inp, err } of inputs) {
        const v = inp.value;
        let m = "";
        if (f.required !== false && !v.trim()) m = f.requiredText || "입력하세요.";
        else if (typeof f.validate === "function") m = f.validate(v, values) || "";
        err.textContent = m;
        if (m) { inp.setAttribute("aria-invalid", "true"); firstBad ||= inp; } else inp.removeAttribute("aria-invalid");
      }
      if (firstBad) { firstBad.focus(); firstBad.select?.(); return; }
      finish(values);
    });

    // 키: Esc = 취소 · Tab은 창 안에서만 돈다 · 그 밖의 키는 창 밖(편집기 단축키)으로 새지 않는다
    const onKey = (e) => {
      if (e.type === "keydown") {
        if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); finish(spec.dismissValue); }
        else if (e.key === "Tab") {
          // 창 안 칸·단추를 직접 돈다 — 사파리는 기본 설정에서 Tab이 단추를 건너뛰어 포커스가 창 밖(body)으로 나갔다(WebKit 실측)
          e.preventDefault();
          const list = [...dlg.querySelectorAll(FOCUSABLE)].filter(visible);
          if (list.length) {
            const i = list.indexOf(document.activeElement);
            const n = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : (i < 0 || i === list.length - 1 ? 0 : i + 1);
            list[n].focus();
          }
        }
      }
      e.stopPropagation();
    };
    for (const t of ["keydown", "keyup", "keypress"]) dlg.addEventListener(t, onKey);
    // 포커스가 창 밖(body 등)에 있을 때 친 키도 막는다 — 편집기의 Delete(장 지우기)·⌘Z가 창 뒤에서 돌지 않게.
    const onWinKey = (e) => {
      if (dlg.contains(e.target)) return;
      e.stopPropagation(); e.preventDefault();
      if (e.type === "keydown" && e.key === "Escape") finish(spec.dismissValue);
      else if (e.type === "keydown") focusFirst();
    };
    for (const t of ["keydown", "keyup", "keypress"]) window.addEventListener(t, onWinKey, true);
    // 포인터: 창 밖으로 새지 않게(메뉴·속성 서랍 바깥 누르기 닫기가 창 뒤에서 돌지 않게). 어두운 곳을 눌렀다 떼면 취소.
    let downOnBackdrop = false;
    const onPointer = (e) => {
      if (e.type === "pointerdown" || e.type === "mousedown") downOnBackdrop = e.target === dlg;
      if (e.type === "click" && e.target === dlg && downOnBackdrop && spec.backdropCancels) finish(spec.dismissValue);
      e.stopPropagation();
    };
    for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "touchstart", "touchend", "contextmenu"]) dlg.addEventListener(t, onPointer);
    // 브라우저가 보내는 닫기 요청(Esc · 안드로이드 뒤로)도 취소로
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); finish(spec.dismissValue); });
    dlg.addEventListener("close", () => finish(spec.dismissValue));

    // 화면 키보드가 올라오면 보이는 영역(visualViewport) 안에서 가운데 — 입력칸이 키보드 뒤로 숨지 않게
    const vv = window.visualViewport;
    const fit = () => {
      if (!vv) return;
      dlg.style.top = `${Math.round(vv.offsetTop)}px`;
      dlg.style.height = `${Math.round(vv.height)}px`;
    };
    if (vv) { vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); }

    function focusFirst() {
      const target = inputs[0]?.inp
        || dlg.querySelector("[data-autofocus]")
        || (spec.danger ? dlg.querySelector('[data-act="cancel"]') : null)
        || dlg.querySelector(".ld-primary")
        || dlg.querySelector(FOCUSABLE);
      target?.focus({ preventScroll: true });
      if (inputs[0] && target === inputs[0].inp) inputs[0].inp.select?.();
    }

    let done = false;
    function finish(value) {
      if (done) return;
      done = true;
      for (const t of ["keydown", "keyup", "keypress"]) window.removeEventListener(t, onWinKey, true);
      if (vv) { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); }
      try { if (dlg.open) dlg.close(); } catch { /* 이미 닫힘 */ }
      dlg.remove();
      current = null;
      if (!document.querySelector("dialog.lyra-dialog")) document.documentElement.classList.remove("lyra-dialog-open");
      // 포커스를 누른 자리로 돌려준다. 메뉴 항목처럼 이미 숨었으면 그 메뉴 단추로.
      let back = trigger;
      if (back && !visible(back)) back = back.closest?.(".menu")?.querySelector(".menu-btn") || null;
      if (back && visible(back) && typeof back.focus === "function") back.focus({ preventScroll: true });
      resolve(value);
    }

    document.body.append(dlg);
    document.documentElement.classList.add("lyra-dialog-open");
    current = { dlg, finish };
    fit();
    try { dlg.showModal(); }
    catch { dlg.setAttribute("open", ""); dlg.classList.add("ld-fallback"); }   // showModal이 없는 아주 오래된 브라우저
    focusFirst();
  });
}

/** 확인창 → true(확인) / false(취소). danger면 빨간 단추 · 첫 포커스는 [취소]. href를 주면 확인 단추가 그 주소를 새 창으로 여는 링크다. */
export function confirm(o) {
  const s = asOpts(o);
  return enqueue({
    kind: "confirm", title: s.title, message: s.message, danger: !!s.danger,
    cancelText: s.cancelText || "취소", dismissValue: false, submitValue: true, backdropCancels: true,
    choices: [{ act: "ok", text: s.confirmText || "확인", primary: true, value: true, submit: !s.href, href: s.href, target: s.target, onOpen: s.onOpen }],
  });
}

/** 알림창(단추 하나) — 읽고 닫을 때까지 기다린다. */
export function alert(o) {
  const s = asOpts(o);
  return enqueue({
    kind: "alert", title: s.title, message: s.message, danger: false,
    dismissValue: undefined, submitValue: undefined, backdropCancels: true,
    choices: [{ act: "ok", text: s.confirmText || "확인", primary: true, submit: true }],
  });
}

/** 여러 칸 입력창 → { name: 값 } / null(취소). 칸마다 required(기본 true)·validate(값, 전체) → 오류 문장. */
export function form(o) {
  const s = asOpts(o);
  return enqueue({
    kind: "form", title: s.title, message: s.message, danger: !!s.danger,
    fields: s.fields || [], cancelText: s.cancelText || "취소", dismissValue: null, backdropCancels: false,
    choices: [{ act: "ok", text: s.confirmText || "확인", primary: true, submit: true }],
  });
}

/** 한 칸 입력창 → 문자열 / null(취소). */
export async function prompt(o) {
  const s = asOpts(o);
  const r = await form({
    title: s.title, message: s.message, danger: s.danger, confirmText: s.confirmText, cancelText: s.cancelText,
    fields: [{ name: "value", label: s.label, value: s.value, type: s.type, placeholder: s.placeholder, hint: s.hint,
      required: s.required, requiredText: s.requiredText, validate: s.validate, inputmode: s.inputmode, maxLength: s.maxLength }],
  });
  return r ? r.value : null;
}

/** 고르기 → 고른 value / null(취소). choices = [{ value, text, primary }] (보이는 순서대로, 취소는 맨 앞). */
export function choose(o) {
  const s = asOpts(o);
  return enqueue({
    kind: "choose", title: s.title, message: s.message, danger: !!s.danger,
    cancelText: s.cancelText || "취소", dismissValue: null, backdropCancels: true,
    choices: (s.choices || []).map((c) => ({ act: c.act || `choice-${c.value}`, text: c.text, value: c.value, primary: !!c.primary })),
  });
}

/** 내용을 직접 만드는 창 → 안에서 done(값)으로 닫은 값 / null(닫기·Esc·바깥). build(done) → Node | Node[]. */
export function sheet(o) {
  const s = asOpts(o);
  return enqueue({
    kind: "sheet", title: s.title, message: s.message, danger: false, wide: !!s.wide,
    build: s.build, onSubmit: s.onSubmit, cancelText: s.cancelText || "닫기", dismissValue: null, backdropCancels: true, choices: [],
  });
}

// ---- 토스트: 막지 않는 짧은 알림. 오류는 6초 + ✕(읽을 시간) ----
let toastT = null;
export function toast(text, { kind = "info", ms } = {}) {
  ensureCss();
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    t.setAttribute("role", "status");
    document.body.appendChild(t);
  }
  const err = kind === "error";
  t.className = `toast${err ? " toast-error" : ""}`;
  t.setAttribute("aria-live", err ? "assertive" : "polite");
  const span = el("span", "toast-text", text);
  if (err) {
    const x = el("button", "toast-x", "✕");
    x.type = "button"; x.title = "닫기"; x.setAttribute("aria-label", "알림 닫기");
    x.onclick = () => t.classList.remove("show");
    t.replaceChildren(span, x);
  } else t.replaceChildren(span);
  void t.offsetWidth;   // 다시 띄울 때도 나타나는 움직임이 보이게
  t.classList.add("show");
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove("show"), ms ?? (err ? 6000 : 1400));
}

export const ui = { confirm, alert, prompt, form, choose, sheet, toast, isOpen: isDialogOpen };
export default ui;
