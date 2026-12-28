// 올린 파일 창(클라우드 · 편집자·관리자 — 2026-12-28 오너 요청) — 이미 올린 영상·음원·이미지를 보고 골라 다시 쓴다.
//   open({ kinds, title, onPick })  고르기: 트랙(음원) · 영상 요소(영상) · 배경(영상·이미지) · 이미지 요소(이미지). 고른 파일은 **같은 주소**(복사 없음).
//   open({ browse: true })          ⚙예배 → 올린 파일… — 보기만(고르기 단추 없음)
//   fillKeep(root)                  이미 쓰는 자리(사운드 탭 트랙 · 영상 속성)의 [data-keep-url] 칸에 "보관: …"를 채운다
// 서버 도구 = list_media · use_media(cloud/src/media-library.tools.js — min_role editor · 원격 MCP 없음).
// 보관 글자는 core/lib/media-retention.js 한 곳의 규칙(서버가 계산해 보낸 retention을 그대로 글로 바꾼다).
// 미리 보기·듣기: ▶을 누를 때만 · 한 번에 하나(편집기 claim = pbStartPreview — 다른 미리 듣기를 멈춘다) · 창을 닫거나 찾기·종류를 바꾸면 멈추고 놓는다.
//   누르면 창 위쪽(목록 스크롤 밖)에 미리 보기 칸(#media-player)이 열린다 — 영상은 크게(창 너비 · 비율 그대로 · 화면 높이의 절반까지),
//   음원은 한 줄. 아래에 플레이바(▶/⏸ · 시간 · 위치 막대 — playbar.js 구간 없는 모양) · [고르기](고르기 창) · [✕ 닫기](목록으로).
//   줄(.media-row)은 재생해도 높이가 바뀌지 않는다. 줄의 ▶ 단추는 재생 상태가 **바뀔 때만** 아이콘을 바꾼다(예전: timeupdate마다 svg를 갈아 끼워 깜빡였다).
//   전체 화면(브라우저 기본)·PIP 없음 · 발표 출력엔 아무것도 없다.
import { retentionText, retentionTitle, DELETED_TEXT, DELETED_TITLE } from "/shared/media-retention.js";
import { createPlayBar } from "./playbar.js";

const KIND_KO = { video: "영상", audio: "음원", image: "이미지" };
const ACCEPT = { video: "video/*", audio: "audio/*", image: "image/*" };
const ICON = { video: "i-clapperboard", audio: "i-music", image: "i-image" };

export function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)}MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)}GB`;
}
export function fmtDur(s) {
  if (!Number.isFinite(s) || s <= 0) return "";
  const m = Math.floor(s / 60), x = Math.round(s % 60);
  return `${m}:${String(x).padStart(2, "0")}`;
}
const fmtDay = (iso) => {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d)) return "";
  const k = new Date(d.getTime() + 9 * 3600000);
  return `${k.getUTCFullYear()}. ${k.getUTCMonth() + 1}. ${k.getUTCDate()}.`;
};
const shortDay = (day) => (day ? day.slice(5).replace("-", "/").replace(/^0/, "").replace("/0", "/") : "");
const ROLE_KO = { track: "트랙", background: "배경", video: "영상", image: "이미지", theme: "테마", other: "장" };

/** 쓰는 곳 한 줄 — "합성 예배(12/20) 배경 외 2곳 · 저장한 배경 “물결”" */
export function usesText(u) {
  if (!u) return "";
  const parts = [];
  if (u.services?.length) {
    const s = u.services[0];
    const roles = (s.roles || []).map((r) => ROLE_KO[r] || r).join("·");
    parts.push(`${s.title}${s.date ? `(${shortDay(s.date)})` : ""}${roles ? ` ${roles}` : ""}${u.service_count > 1 ? ` 외 ${u.service_count - 1}곳` : ""}`);
  }
  if (u.backgrounds?.length) parts.push(`저장한 배경 “${u.backgrounds[0]}”${u.backgrounds.length > 1 ? ` 외 ${u.backgrounds.length - 1}` : ""}`);
  if (u.templates?.length) parts.push(`템플릿 “${u.templates[0]}”${u.templates.length > 1 ? ` 외 ${u.templates.length - 1}` : ""}`);
  return parts.length ? parts.join(" · ") : "아직 쓰는 예배 없음";
}

export function createMediaLibrary({ callTool, ui, uploadFile, claim, toast, isAdmin = () => false, onOpenChange = () => {} }) {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const icon = (name) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", "ic"); s.setAttribute("aria-hidden", "true"); const u = document.createElementNS("http://www.w3.org/2000/svg", "use"); u.setAttribute("href", `/shared/icons.svg#${name}`); s.appendChild(u); return s; };
  const st = { open: false, browse: true, allowed: ["video", "audio", "image"], kind: null, query: "", offset: 0, items: [], more: false, seq: 0, counts: null, onPick: null, busy: false, playing: null, openId: 0 };
  const keepCache = new Map();   // url → { item, at }
  let wired = false, qTimer = null;

  function wire() {
    if (wired) return;
    wired = true;
    $("media-close").onclick = close;
    $("mp-close").onclick = () => { const b = st.playing?.btn; stopPreview(); b?.focus?.(); };
    $("media-modal").addEventListener("pointerdown", (e) => { if (e.target === $("media-modal")) close(); });
    $("media-query").addEventListener("input", () => {
      clearTimeout(qTimer);
      qTimer = setTimeout(() => { st.query = $("media-query").value.trim(); load(); }, 250);
    });
    $("media-more").onclick = () => load({ more: true });
    $("media-upload").addEventListener("click", () => { if (!st.busy) $("media-file").click(); });
    $("media-file").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (f) await uploadAndPick(f);
    });
  }

  function stopPreview() {
    const p = st.playing;
    st.playing = null;
    if (p) {
      try { p.m._pbDetach?.(); p.m.pause(); p.m.removeAttribute("src"); p.m.load(); } catch {}
      setRowBtn(p.btn, p.it, false);
    }
    const box = $("media-player");
    if (box) { box.hidden = true; $("mp-stage").replaceChildren(); $("mp-bar").replaceChildren(); $("mp-pick").onclick = null; }
  }

  // 줄의 ▶ 단추 — 상태가 바뀔 때만 손댄다(아이콘은 바깥 svg <use>라 갈아 끼우면 한 프레임 비어 보인다)
  function setRowBtn(btn, it, on) {
    if (!btn || btn._on === on) return;
    btn._on = on;
    btn.classList.toggle("on", on);
    btn.querySelector("use")?.setAttribute("href", `/shared/icons.svg#${on ? "i-square" : "i-play"}`);
    btn.setAttribute("aria-label", `${it.label} ${on ? "멈추기" : it.kind === "video" ? "미리 보기" : "미리 듣기"}`);
    btn.setAttribute("aria-pressed", String(on));
  }

  function open({ kinds = null, title = null, onPick = null, browse = false } = {}) {
    wire();
    st.browse = browse || !onPick;
    st.allowed = (kinds && kinds.length ? kinds : ["video", "audio", "image"]).filter((k) => KIND_KO[k]);
    st.kind = st.allowed.length === 1 ? st.allowed[0] : null;
    st.onPick = onPick;
    st.openId++;   // 창을 열 때마다 — 늦게 끝난 올리기가 다른 창의 자리에 들어가지 않게
    st.query = "";
    st.items = [];
    $("media-query").value = "";
    $("media-title").textContent = title || (st.browse ? "올린 파일" : `올린 ${st.allowed.map((k) => KIND_KO[k]).join("·")}에서 고르기`);
    const upl = $("media-upload");
    upl.hidden = st.browse;
    $("media-file").accept = st.allowed.map((k) => ACCEPT[k]).join(",");
    $("media-note").textContent = st.browse
      ? "이미 올린 파일입니다. 트랙·영상·배경·이미지를 넣을 때 ‘올린 파일에서 고르기’로 다시 쓰면 새로 올리지 않습니다. ▶을 누르면 이 화면에서만 미리 보고 듣습니다(영상은 크게)."
      : "고르면 같은 파일을 그대로 씁니다(새로 올리지 않습니다). 같은 파일을 새로 올려도 한 벌만 저장됩니다.";
    $("media-status").textContent = "";
    $("media-modal").hidden = false;
    st.open = true;
    onOpenChange(true);
    renderKinds();
    load();
    if (!document.body.classList.contains("touch")) setTimeout(() => $("media-query").focus(), 0);
  }

  function close() {
    if (!st.open) return;
    stopPreview();
    $("media-modal").hidden = true;
    $("media-list").replaceChildren();
    st.open = false;
    st.onPick = null;
    onOpenChange(false);
  }

  function renderKinds() {
    const box = $("media-kinds");
    const chips = [];
    const chip = (value, label, n) => {
      const b = el("button", "clib-chip" + (st.kind === value ? " on" : ""));
      b.type = "button";
      b.append(label);
      if (n != null) b.append(el("span", "n", String(n)));
      b.setAttribute("aria-pressed", String(st.kind === value));
      b.onclick = () => { if (st.kind === value) return; st.kind = value; renderKinds(); load(); };
      return b;
    };
    const c = st.counts;
    if (st.allowed.length > 1) chips.push(chip(null, "전체", c ? st.allowed.reduce((n, k) => n + (c[k] || 0), 0) : null));
    for (const k of st.allowed) chips.push(chip(k, KIND_KO[k], c ? c[k] || 0 : null));
    box.replaceChildren(...chips);
    box.hidden = st.allowed.length <= 1;   // 한 종류만 고르는 창(트랙·영상)에는 칩이 쓸모없다
  }

  async function load({ more = false } = {}) {
    const seq = ++st.seq;
    if (!more) { st.offset = 0; stopPreview(); }
    const list = $("media-list");
    if (!more) list.replaceChildren(el("div", "clib-empty", "불러오는 중…"));
    try {
      const args = { offset: st.offset, query: st.query || undefined };
      if (st.kind) args.kind = st.kind; else args.kinds = st.allowed;
      const r = await callTool("list_media", args);
      if (seq !== st.seq || !st.open) return;
      st.items = more ? [...st.items, ...r.items] : r.items;
      st.offset = r.next_offset ?? st.offset;
      st.more = r.next_offset != null;
      st.counts = r.counts;
      const total = st.allowed.reduce((n, k) => n + (r.counts?.[k] || 0), 0);
      const size = st.allowed.reduce((n, k) => n + (r.sizes?.[k] || 0), 0);
      $("media-count").textContent = `${total}개${size ? ` · ${fmtBytes(size)}` : ""}`;
      renderKinds();
      render(more ? r.items : null);
      if (!more) ruleNote(r.cleanup);
      if (r.usage_pending > 0 && !more) catchUp(seq);
    } catch (e) {
      if (seq !== st.seq) return;
      list.replaceChildren(el("div", "clib-empty", "목록을 못 불러왔습니다: " + (e.message || e)));
    }
  }

  // 쓰는 곳 색인이 한 번에 다 안 끝났으면(서버가 장 600개씩) 조용히 이어 센다 — 작은 요청(limit 1)만.
  // 다 세면 첫 쪽을 다시 그린다. 단 미리 듣기 중이거나 "더 보기"로 늘렸으면 그대로 두고 안내만.
  async function catchUp(seq) {
    const status = $("media-status");
    status.textContent = "쓰는 곳을 세는 중…";
    for (let i = 0; i < 40; i++) {   // 한 번에 장 250개(서버 BUDGET) — 운영 약 3,800장 = 16번
      await new Promise((r) => setTimeout(r, 150));
      if (seq !== st.seq || !st.open) return;
      let r;
      try { r = await callTool("list_media", { refresh: true }); } catch { break; }   // 목록 없이 세기만(요청당 CPU를 작게)
      if (seq !== st.seq || !st.open) return;
      if (!(r.usage_pending > 0)) {
        status.textContent = "";
        if (!st.playing && !st.more && st.offset <= 40) load();   // 한 쪽 = 40(서버 PAGE)
        return;
      }
    }
    if (seq === st.seq && st.open) status.textContent = "쓰는 곳을 아직 다 세지 못했습니다 — 다시 열면 이어서 셉니다.";
  }

  // 자동 정리 스위치를 창 위에 한 줄. 꺼짐·기록만(report) = 아무 말 없음(줄마다 "자동 삭제 없음" — 지우지 않을 것을 지운다고 말하지 않는다).
  // 지우기(delete) = 규칙 한 줄. 관리자에게만 [자동 정리 미리 보기…](기록만일 때도 — 켜기 전에 지울 목록을 보는 곳).
  function ruleNote(c) {
    const n = $("media-rule");
    if (!n) return;
    const mode = c?.mode || "off";
    const media = st.allowed.some((k) => k === "video" || k === "audio");
    const admin = isAdmin() && mode !== "off";
    n.hidden = !media || (mode !== "delete" && !admin);
    n.replaceChildren();
    if (n.hidden) return;
    if (mode === "delete") n.appendChild(document.createTextNode("영상·음원은 마지막으로 쓴 뒤 4주가 지나면 저절로 지워집니다(이미지 · 저장한 배경 · 디자인 템플릿 · Base 예배 · PPT 라이브러리 파일은 그대로). 다시 고르거나 예배에 넣으면 4주가 새로 시작됩니다. "));
    if (admin) {
      const b = el("button", "mini media-rule-btn", mode === "delete" ? "지울 목록 보기…" : "자동 정리 미리 보기…(관리자 · 아직 아무것도 지우지 않습니다)");
      b.type = "button";
      b.onclick = () => openReport();
      n.appendChild(b);
    }
  }

  // 관리자: 지울 목록(media_cleanup_report — 아무것도 지우지 않는다)
  async function openReport() {
    let r;
    try { r = await callTool("media_cleanup_report", {}); }
    catch (e) { await ui.alert({ title: "목록을 읽지 못했습니다", message: e?.message || String(e) }); return; }
    const list = r.upcoming || [];
    const head = r.mode === "delete"
      ? `지우기 켜짐 · ${r.since}부터 셈 · 하루 새벽 3시에 ${r.max}개까지.`
      : `지금은 기록만(아무것도 지우지 않습니다). 오늘 지우기를 켜면 ${r.since}부터 28일을 세어 아래 순서로 지웁니다(하루 ${r.max}개까지).`;
    const sum = `지울 수 있는 영상·음원 ${r.upcoming_count}개 · ${fmtBytes(r.upcoming_bytes) || "0B"}${r.due?.length ? ` · 오늘 차례 ${r.due.length}개` : ""}${r.usage_pending ? " · 쓰는 곳을 아직 다 세지 못함(다시 열면 이어 셈)" : ""}`;
    await ui.sheet({
      title: "자동 정리 미리 보기", wide: true,
      message: `${head}\n${sum}\n이미지 · 저장한 배경 · 디자인 템플릿 · Base 예배 · PPT 라이브러리 파일은 목록에 없습니다(지우지 않음).`,
      build: () => {
        const box = el("div", "media-report");
        if (!list.length) { box.appendChild(el("p", "muted", "지울 수 있는 파일이 없습니다.")); return box; }
        for (const d of list) {
          const row = el("div", "media-report-row");
          row.appendChild(el("span", "mr-name", d.name || "(이름 없음)"));
          row.appendChild(el("span", "mr-meta", [KIND_KO[d.kind], fmtBytes(d.bytes), `마지막 ${d.last_used}`].filter(Boolean).join(" · ")));
          row.appendChild(el("span", "mr-day" + (d.days_left <= 7 ? " soon" : ""), d.days_left <= 0 ? `${d.delete_on} (오늘 차례)` : `${d.delete_on} 삭제 · ${d.days_left}일 뒤`));
          box.appendChild(row);
        }
        if (r.upcoming_count > list.length) box.appendChild(el("p", "muted", `… 그 밖 ${r.upcoming_count - list.length}개`));
        return box;
      },
    });
  }

  function render(appended = null) {
    const list = $("media-list");
    if (!appended) list.replaceChildren();
    if (!st.items.length) {
      list.replaceChildren(el("div", "clib-empty", st.query ? "찾는 파일이 없습니다." : `아직 올린 ${st.kind ? KIND_KO[st.kind] : "파일"}이 없습니다.`));
    }
    for (const it of appended || st.items) list.appendChild(row(it));
    $("media-more").hidden = !st.more;
  }

  function row(it) {
    const r = el("div", "media-row");
    r.setAttribute("role", "listitem");
    r.dataset.key = it.key;
    const thumb = el("div", "media-thumb");
    if (it.kind === "image") { const img = el("img"); img.loading = "lazy"; img.decoding = "async"; img.alt = ""; img.src = it.url; thumb.appendChild(img); }
    else if (it.poster_url) { const img = el("img"); img.loading = "lazy"; img.alt = ""; img.src = it.poster_url; thumb.appendChild(img); }
    else thumb.appendChild(icon(ICON[it.kind] || "i-file-up"));
    r.appendChild(thumb);

    const main = el("div", "media-main");
    const name = el("div", "media-name", it.label);
    name.title = it.named ? it.name : `${it.label} (원래 파일 이름이 남아 있지 않은 옛 파일)`;
    if (!it.named) name.classList.add("unnamed");
    main.appendChild(name);
    const meta = [KIND_KO[it.kind], fmtBytes(it.bytes), fmtDur(it.duration), it.uploaded_at ? `${fmtDay(it.uploaded_at)} 올림` : "", it.uploaded_by || ""].filter(Boolean);
    main.appendChild(el("div", "media-meta", meta.join(" · ")));
    const uses = el("div", "media-uses", usesText(it.uses));
    if (it.uses?.services?.length > 1) uses.title = it.uses.services.map((s) => `${s.title} ${s.date || ""}`).join("\n");
    main.appendChild(uses);
    r.appendChild(main);

    const acts = el("div", "media-acts");
    const keep = el("span", "media-keep" + (it.retention?.auto_delete ? (it.retention.days_left <= 7 ? " soon" : " timed") : ""), retentionText(it.retention));
    keep.title = retentionTitle(it.retention);
    acts.appendChild(keep);
    if (it.kind === "audio" || it.kind === "video") {
      const play = el("button", "mini media-play");
      play.type = "button";
      play.setAttribute("aria-label", `${it.label} ${it.kind === "video" ? "미리 보기" : "미리 듣기"}`);
      play.setAttribute("aria-pressed", "false");
      play.title = it.kind === "video" ? "미리 보기(이 화면에서만 · 크게)" : "미리 듣기(이 화면에서만)";
      play.append(icon("i-play"));
      play.onclick = () => togglePlay(it, r, play);
      acts.appendChild(play);
    }
    if (!st.browse) {
      const pick = el("button", "primary-sm media-pick", "고르기");
      pick.type = "button";
      pick.setAttribute("aria-label", `${it.label} 고르기`);
      pick.onclick = () => pickItem(it, pick);
      acts.appendChild(pick);
    }
    r.appendChild(acts);
    return r;
  }

  function togglePlay(it, rowEl, btn) {
    const p = st.playing;
    if (p && p.it.key === it.key) {   // 같은 줄 — 멈춤 ↔ 다시 재생(칸은 열어 둔다 · 닫기는 ✕)
      if (p.m.paused) { claim(p.m); p.m.play().catch(() => {}); } else p.m.pause();
      return;
    }
    stopPreview();
    const m = it.kind === "audio" ? el("audio") : el("video");
    m.preload = "auto"; m.playsInline = true;
    if (it.kind === "video") {
      m.className = "mp-video";
      m.disablePictureInPicture = true;
      m.setAttribute("controlslist", "nofullscreen nodownload noremoteplayback");
      if (it.poster_url) m.poster = it.poster_url;
      if (it.width > 0 && it.height > 0) m.style.aspectRatio = `${it.width} / ${it.height}`;
      m.addEventListener("loadedmetadata", () => { if (m.videoWidth && m.videoHeight) m.style.aspectRatio = `${m.videoWidth} / ${m.videoHeight}`; });
      m.addEventListener("click", () => { if (m.paused) { claim(m); m.play().catch(() => {}); } else m.pause(); });
      m.addEventListener("dblclick", (e) => e.preventDefault());
    }
    m.src = it.url;
    const box = $("media-player");
    box.classList.toggle("audio", it.kind !== "video");
    $("mp-name").textContent = it.label;
    $("mp-name").title = it.label;
    $("mp-stage").replaceChildren(...(it.kind === "video" ? [m] : []));
    $("mp-stage").hidden = it.kind !== "video";
    if (it.kind !== "video") { m.hidden = true; $("mp-stage").appendChild(m); }
    $("mp-bar").replaceChildren(createPlayBar({ media: m, ranged: false, label: `${it.label} ${it.kind === "video" ? "미리 보기" : "미리 듣기"}`, onPlay: (x) => claim(x) }));
    const pick = $("mp-pick");
    pick.hidden = st.browse;
    pick.setAttribute("aria-label", `${it.label} 고르기`);
    pick.onclick = () => pickItem(it, pick);
    box.hidden = false;
    st.playing = { it, m, btn };
    const sync = () => { if (st.playing?.m === m) setRowBtn(btn, it, !m.paused); };
    for (const ev of ["play", "pause", "ended", "emptied"]) m.addEventListener(ev, sync);
    m.addEventListener("error", () => { if (st.playing?.m === m) { const t = $("mp-bar").querySelector(".pb-time"); if (t) t.textContent = "이 파일을 재생하지 못했습니다"; } });
    claim(m);   // 다른 미리 듣기(사운드 탭·영상 속성·배경 미리 듣기)를 멈춘다 — 한 번에 하나
    m.play().catch(() => {});
  }

  async function pickItem(it, btn) {
    if (st.busy) return;
    st.busy = true;
    btn.disabled = true;
    try {
      const got = await callTool("use_media", { url: it.url });
      keepCache.set(got.url, { item: got, at: Date.now() });
      const done = st.onPick;
      close();
      await done?.(got);
    } catch (e) {
      if (e.code === "NOT_FOUND") {
        await ui.alert({ title: "이 파일은 다시 쓸 수 없습니다", message: (e.message || "지워진 파일입니다") + "\n목록을 새로 고칩니다." });
        load();
      } else toast?.("고르지 못했습니다: " + (e.message || e), "error");
    } finally {
      st.busy = false;
      btn.disabled = false;
    }
  }

  async function uploadAndPick(file) {
    if (st.busy) return;
    st.busy = true;
    const status = $("media-status");
    status.textContent = `${file.name} 올리는 중…`;
    // 시작할 때의 창과 고른 뒤 할 일을 잡아 둔다 — 올리는 동안 창을 닫았거나 다른 창을 열었으면 끝나도 넣지 않는다(엉뚱한 자리에 들어가던 것)
    const done = st.onPick, openId = st.openId;
    const same = () => st.open && st.openId === openId;
    try {
      const r = await uploadFile(file, { onProgress: ({ phase, ratio }) => { if (same()) status.textContent = `${phase === "hash" ? "확인" : phase === "poster" ? "대표 프레임" : "올리는 중"} ${Math.round((ratio || 0) * 100)}%`; } });
      const kind = /^video\//.test(file.type) ? "video" : /^audio\//.test(file.type) ? "audio" : "image";
      if (!same()) { toast?.(`“${file.name}”을(를) 올렸습니다 — 창을 닫아 넣지 않았습니다. 다시 고르기에서 골라 주세요.`); return; }
      close();
      if (r.already) toast?.("이미 올린 파일이라 저장된 것을 그대로 씁니다(새로 두지 않았습니다)");
      await done?.({ url: r.url, kind, name: file.name, label: file.name.replace(/\.[^.]+$/, ""), named: true });
    } catch (e) {
      if (same()) status.textContent = "올리지 못했습니다: " + (e.message || e);
      else toast?.("올리지 못했습니다: " + (e.message || e), "error");
    } finally { st.busy = false; }
  }

  /** 이미 쓰는 자리의 보관 표시 — root 안의 [data-keep-url] 칸을 한 번의 요청으로 채운다(1분 기억) */
  async function fillKeep(root) {
    const cells = [...(root?.querySelectorAll?.("[data-keep-url]") || [])];
    if (!cells.length) return;
    const now = Date.now();
    const need = [...new Set(cells.map((c) => c.dataset.keepUrl))].filter((u) => /^\/uploads\/[0-9a-f]{64}\./.test(u) && !(keepCache.get(u)?.at > now - 60000));
    if (need.length) {
      try {
        const r = await callTool("list_media", { urls: need });
        for (const it of r.items || []) keepCache.set(it.url, { item: it, at: now });
      } catch { return; }
    }
    for (const c of cells) {
      const it = keepCache.get(c.dataset.keepUrl)?.item;
      if (!it) { c.hidden = true; continue; }
      c.hidden = false;
      c.textContent = it.status === "deleted" ? DELETED_TEXT : `보관: ${retentionText(it.retention)}`;
      c.title = it.status === "deleted" ? DELETED_TITLE : retentionTitle(it.retention);
      c.classList.toggle("gone", it.status === "deleted");
      c.classList.toggle("soon", !!it.retention?.auto_delete && it.retention.days_left <= 7);
    }
  }

  /** 이 주소들 중 지워진 파일(정리 작업 · 저장소에 없음) — 슬라이드 속성의 알림용. 60초 캐시를 같이 쓴다. */
  async function deletedAmong(urls) {
    const list = [...new Set((urls || []).filter((u) => /^\/uploads\/[0-9a-f]{64}\./.test(u || "")))];
    if (!list.length) return [];
    const now = Date.now();
    const need = list.filter((u) => !(keepCache.get(u)?.at > now - 60000));
    if (need.length) {
      const r = await callTool("list_media", { urls: need });
      for (const it of r.items || []) keepCache.set(it.url, { item: it, at: now });
    }
    return list.map((u) => keepCache.get(u)?.item).filter((it) => it?.status === "deleted");
  }

  return { open, close, isOpen: () => st.open, fillKeep, stopPreview, deletedAmong };
}
