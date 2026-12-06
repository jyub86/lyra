// 시험 도구용: 편집기의 앱 안 확인창(client/shared/dialog.js)을 읽고 대답한다.
// 예전엔 브라우저 기본 confirm/alert/prompt라 CDP의 Page.javascriptDialogOpening / handleJavaScriptDialog로 다뤘다.
// 이제 창은 그냥 문서 안의 <dialog class="lyra-dialog">다 — 뜨면 그 제목·본문을 모으고 [확인]/[취소] 단추를 진짜로 누른다.
//
// ① CDP 시험(e2e-account · e2e-mobile · e2e-dialogs): wireDialogs(c, dialogs, dlg)
//    dialogs ← { text: "제목\n본문", title, message, kind, danger, focus, at } 를 쌓고, dlg.accept(true/false)·dlg.value(입력창 값)로 대답한다.
//    dlg.manual = true면 대답하지 않는다(시험이 직접 누른다).
// ② 페이지 안에서만 다루는 시험(e2e-editor · e2e-members · e2e-bulk): T.ev(AUTO_ANSWER)
//    window.__dialogs(문장 목록) · window.__dlgAccept(기본 true) · window.__dlgValue(입력창 값, null이면 취소)

// 뜬 창을 읽는 식(페이지 안). text = 제목 + 줄바꿈 + 본문(예전 한 덩어리 문장과 비슷하게 — 정규식 시험이 그대로 맞는다).
const READ = `(d) => { const t = d.querySelector('.ld-title')?.textContent || ''; const m = d.querySelector('.ld-msg')?.textContent || '';
  const a = document.activeElement; return { text: [t, m].filter(Boolean).join('\\n'), title: t, message: m, kind: d.dataset.kind, danger: d.classList.contains('danger'),
  focus: (d.contains(a) && (a.dataset.act || (a.classList.contains('ld-input') ? 'input' : a.tagName))) || null,
  ok: d.querySelector('[data-act="ok"]')?.textContent || '', cancel: d.querySelector('[data-act="cancel"]')?.textContent || '' }; }`;

// 새 문서마다 심는 관찰기: 창이 뜨면 바인딩(__lyraDialogSeen)으로 알린다.
export const DIALOG_HOOK = `(() => {
  const read = ${READ};
  const seen = new WeakSet();
  const scan = () => {
    const d = document.querySelector('dialog.lyra-dialog[open]');
    if (!d || seen.has(d)) return;
    seen.add(d);
    setTimeout(() => { if (d.isConnected) window.__lyraDialogSeen?.(JSON.stringify(read(d))); }, 0);   // 첫 포커스가 잡힌 뒤
  };
  const start = () => new MutationObserver(scan).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start);
})()`;

/** 지금 뜬 창에 대답하는 식 — accept면 [확인](입력창이면 value를 넣고), 아니면 [취소]. 창이 없으면 false. */
export const answerDialog = (accept, value) => `(() => {
  const d = document.querySelector('dialog.lyra-dialog[open]');
  if (!d) return false;
  const inp = d.querySelector('.ld-input');
  if (${accept ? "true" : "false"} && inp && ${JSON.stringify(value ?? null)} != null) { inp.value = ${JSON.stringify(value ?? "")}; inp.dispatchEvent(new Event('input', { bubbles: true })); }
  const b = d.querySelector(${accept ? `'[data-act="ok"]'` : `'[data-act="cancel"]'`});
  if (b && b.tagName === 'A') { b.removeAttribute('target'); b.href = 'javascript:void 0'; }   // 시험에서 새 창은 열지 않는다(▶ 발표 바꾸기)
  b?.click();
  return true;
})()`;

/** CDP 연결 c에 붙인다 — Page.navigate 전에 부를 것. { text: true }면 dialogs에 문장(문자열)만 쌓는다(예전 시험 모양). */
export async function wireDialogs(c, dialogs, dlg, { text = false } = {}) {
  await c.send("Runtime.addBinding", { name: "__lyraDialogSeen" });
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: DIALOG_HOOK });
  c.on((m) => {
    if (m.method !== "Runtime.bindingCalled" || m.params.name !== "__lyraDialogSeen") return;
    const d = JSON.parse(m.params.payload);
    dialogs.push(text ? d.text : { ...d, at: Date.now() });
    if (!dlg.manual) c.send("Runtime.evaluate", { expression: answerDialog(dlg.accept, dlg.value) });
  });
}

// 페이지 안 자동 대답기(한 번 심으면 그 문서가 살아 있는 동안). 같은 문서에 두 번 심어도 하나만 돈다.
export const AUTO_ANSWER = `(() => {
  window.__dialogs = []; window.__dialogInfo = [];
  if (window.__dlgAccept === undefined) window.__dlgAccept = true;
  if (window.__autoAnswer) return true;
  window.__autoAnswer = true;
  const read = ${READ};
  const seen = new WeakSet();
  new MutationObserver(() => {
    const d = document.querySelector('dialog.lyra-dialog[open]');
    if (!d || seen.has(d)) return;
    seen.add(d);
    setTimeout(() => {
      if (!d.isConnected) return;
      const info = read(d);
      window.__dialogs.push(info.text); window.__dialogInfo.push(info);
      const inp = d.querySelector('.ld-input');
      const accept = window.__dlgAccept && !(inp && window.__dlgValue === null);
      if (accept && inp && window.__dlgValue != null) { inp.value = window.__dlgValue; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      const b = d.querySelector(accept ? '[data-act="ok"]' : '[data-act="cancel"]');
      if (b && b.tagName === 'A') { b.removeAttribute('target'); b.href = 'javascript:void 0'; }
      b?.click();
    }, 0);
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  return true;
})()`;
