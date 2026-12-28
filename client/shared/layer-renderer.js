// Layer compositor (v4). A slide = background + elements. Every element
// (text/shape/image + content elements bible/hymn/reading) is rendered here, so
// editor preview, tiles, and presenter render identically. Content elements draw
// their fetched `content` snapshot at the element's font size/color/align.

import { applyPlayRange } from "./media-range.js";   // 상대 경로 — 공개 보기(/v/_/)에도 같은 사본이 있다

export function applyTheme(root, theme) {
  const c = (theme && theme.colors) || {};
  const f = (theme && theme.font) || {};
  const set = (k, v) => v != null && root.style.setProperty(k, v);
  set("--text", c.text || "#ffffff");
  set("--accent", c.accent || "#7aa2f7");
  set("--muted", c.muted || "#c0caf5");
  set("--leader", c.leader || c.accent || "#7aa2f7");
  set("--congregation", c.congregation || "#e0af68");
  set("--font-family", f.family || "sans-serif");
}

// 배경의 "정체성" 키. 두 슬라이드의 키가 같으면 같은 배경이다.
// 가사 뒤에 루프 영상/GIF를 까는 구성에서, 슬라이드를 넘길 때마다 배경을 새로 만들면
// 영상이 처음으로 되감기고 검게 깜박인다 → 키가 같으면 아예 다시 그리지 않는다.
export function bgKey(bg) {
  if (!bg) return "none";
  return [bg.type, bg.url || bg.value || "", bg.from || "", bg.to || "", bg.angle ?? "",
    bg.fit || "", bg.loop !== false, bg.muted !== false, bg.playback_rate ?? "",
    bg.overlay_dim ?? ""].join("|");
}

// 영상·GIF처럼 "계속 움직이는" 배경인지. 이런 배경만 슬라이드를 넘길 때 살려둘 값이 있다.
export function isLiveBackground(bg) {
  if (!bg) return false;
  if (bg.type === "video") return true;
  return bg.type === "image" && /\.gif(\?|#|$)/i.test(bg.url || "");
}

// 배경 영상은 첫 프레임이 오기 전까지 아무것도 안 그려서, 그냥 두면 슬라이드가 바뀔 때
// 검은 순간이 스쳐 "깜박"인다. → 처음엔 투명하게 두고 **첫 프레임이 준비되면 페이드인**한다.
// 안전장치: 파일이 느리거나 깨져 loadeddata가 안 오면 일정 시간 뒤 그냥 보여준다
// (안 그러면 배경이 영영 검은 채로 남는다). 이미 재생 가능한 상태면 바로 보여준다.
const VIDEO_FADE_FALLBACK_MS = 1200;
export function fadeInVideo(v) {
  const show = () => v.classList.remove("bg-fade");
  if (v.readyState >= 2) return;           // 캐시돼 이미 프레임이 있으면 페이드 없이 즉시
  v.classList.add("bg-fade");
  const done = () => { clearTimeout(t); show(); };
  v.addEventListener("loadeddata", done, { once: true });
  v.addEventListener("error", done, { once: true });
  const t = setTimeout(show, VIDEO_FADE_FALLBACK_MS);
}

// 배경 영상의 첫 프레임을 기다린다(최대 ms). 화면을 바꾸기 **전에** 불러 두면
// 새 슬라이드가 빈 영상으로 뜨는 순간이 아예 없어진다.
export function waitVideoReady(root, ms = 400) {
  const vids = [...root.querySelectorAll("video")].filter((v) => v.readyState < 2);
  if (!vids.length) return Promise.resolve();
  return Promise.race([
    Promise.all(vids.map((v) => new Promise((r) => {
      v.addEventListener("loadeddata", r, { once: true });
      v.addEventListener("error", r, { once: true });
    }))),
    new Promise((r) => setTimeout(r, ms)),
  ]);
}

export function renderBackground(bgEl, bg) {
  const key = bgKey(bg);
  if (bgEl.dataset.bgKey === key) return;   // 같은 배경 → 그대로 둔다(영상 재시작·깜박임 방지)
  bgEl.dataset.bgKey = key;
  bgEl.replaceChildren();
  bgEl.style.cssText = "";
  if (!bg || bg.type === "color") {
    bgEl.style.background = (bg && bg.value) || "#000";
  } else if (bg.type === "gradient") {
    bgEl.style.background = `linear-gradient(${bg.angle ?? 135}deg, ${bg.from}, ${bg.to})`;
  } else if (bg.type === "image") {
    bgEl.style.backgroundImage = `url("${bg.url}")`;
    bgEl.style.backgroundSize = bg.fit || "cover";
    bgEl.style.backgroundPosition = "center";
  } else if (bg.type === "video") {
    const v = document.createElement("video");
    v.src = bg.url; v.autoplay = true; v.muted = bg.muted !== false; v.loop = bg.loop !== false; v.playsInline = true;
    v.preload = "auto";
    v.className = "bg-video";
    if (bg.playback_rate) v.playbackRate = bg.playback_rate;
    // 이미지로 내보낼 때 찍을 프레임 위치(초). 지정 없으면 내보내기 화면이 중간 지점을 쓴다.
    if (bg.poster_time != null) v.dataset.posterTime = String(bg.poster_time);
    bgEl.appendChild(v); v.play?.().catch(() => {});
    fadeInVideo(v);
  }
  const dim = bg && bg.overlay_dim;
  if (dim && dim > 0) { const d = document.createElement("div"); d.className = "bg-dim"; d.style.background = `rgba(0,0,0,${dim})`; bgEl.appendChild(d); }
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

// substitute {token} placeholders from values (missing → "")
function fmtStr(str, vals) {
  return String(str).replace(/\{(\w+)\}/g, (_, k) => (vals[k] != null ? String(vals[k]) : ""));
}

// ----- content element bodies (bible / hymn / reading) -----
// field: "all" (default) | "ref" | "text". `format` customizes the ref line.
function renderBibleBody(root, c, showNumbers, field, format) {
  field = field || "all";
  if (field === "ref") { root.textContent = fmtStr(format || "{ref}", { ref: c?.ref }); return; }
  if (field !== "text" && c?.ref) root.appendChild(el("div", "ce-ref", c.ref));
  const body = el("div", "ce-body");
  const verses = c?.verses || [];
  // show_numbers: "auto"(기본) = 한 장에 여러 절이 있을 때만 / "always" / "never".
  // 한 절뿐이면 어느 절인지 참조(ce-ref)에 이미 나와 있어 번호가 군더더기다.
  // 예전 값(true=always / false=never)도 그대로 받는다.
  const mode = showNumbers === true ? "always" : showNumbers === false ? "never" : (showNumbers || "auto");
  const multi = new Set(verses.filter((v) => v.verse != null).map((v) => v.verse)).size > 1;
  const useNo = mode === "always" || (mode === "auto" && multi);
  for (const v of verses) {
    const row = el("span", "ce-verse");
    // v.cont = 긴 절이 다음 장으로 이어지는 조각 → 절 번호를 다시 붙이지 않는다.
    const withNo = useNo && !v.cont && v.verse != null;
    if (withNo) row.appendChild(el("sup", "ce-verse-no", String(v.verse)));
    row.appendChild(el("span", null, (withNo ? " " : "") + v.text));
    body.appendChild(row);
    body.appendChild(document.createTextNode(" "));
  }
  root.appendChild(body);
}
// field: "all" | "title" | "label" | "lyrics". `format` customizes title/label text.
function renderHymnBody(root, c, field, format) {
  field = field || "all";
  if (field === "title") { root.textContent = fmtStr(format || "{number}장 {title}", { number: c?.number, title: c?.title }); return; }
  if (field === "label") { root.textContent = fmtStr(format || "{label}", { label: c?.label }); return; }
  if (field === "lyrics") { for (const line of c?.lines || []) root.appendChild(el("div", "ce-line", line)); return; }
  const head = el("div", "ce-head");
  if (c?.number) head.appendChild(el("span", "ce-no", `${c.number}장`));
  if (c?.title) head.appendChild(el("span", null, " " + c.title));
  root.appendChild(head);
  if (c?.label) root.appendChild(el("div", "ce-label", c.label));
  for (const line of c?.lines || []) root.appendChild(el("div", "ce-line", line));
}
// field: "all" | "title" | "body" | "leader" | "congregation" | "unison".
// role fields render only that role (separate styleable element); all/body stay
// interleaved (call-response) with per-role tag colors + optional tags.
const ROLE_TAG = { leader: "인도자", congregation: "회중", unison: "다같이" };
function renderReadingBody(root, c, field, format, opts = {}) {
  field = field || "all";
  const titleText = c?.title ? fmtStr(format || "{number}번 {title}", { number: c?.number, title: c?.title }) : "";
  if (field === "title") { root.textContent = titleText; return; }
  const onlyRole = ROLE_TAG[field] ? field : null; // "leader"|"congregation"|"unison"
  if (!onlyRole && field !== "body" && titleText) root.appendChild(el("div", "ce-ref", titleText));
  const roleColor = { leader: opts.leader_color, congregation: opts.congregation_color, unison: opts.unison_color };
  for (const seg of c?.segments || []) {
    if (onlyRole && seg.role !== onlyRole) continue;
    const row = el("div", `ce-seg role-${seg.role}`);
    if (!onlyRole && opts.show_tags !== false && ROLE_TAG[seg.role]) {
      const t = el("span", "ce-tag", ROLE_TAG[seg.role]);
      if (roleColor[seg.role]) t.style.background = roleColor[seg.role];
      row.appendChild(t);
    }
    row.appendChild(el("span", null, seg.text));
    root.appendChild(row);
  }
}

// vertical align → flex justify-content (column). default: 가운데(center).
function vAlign(v) {
  return v === "top" ? "flex-start" : v === "bottom" ? "flex-end" : "center";
}

// 텍스트 효과: 그림자 · 외곽선(테두리). em 기준이라 글자 크기에 비례.
function applyTextEffects(n, e) {
  if (e.shadow) {
    const blur = e.shadow_blur ?? 0.12;
    n.style.textShadow = `0.05em 0.06em ${blur}em ${e.shadow_color || "#000000"}`;
  }
  if (e.outline_width) {
    n.style.webkitTextStroke = `${e.outline_width}px ${e.outline_color || "#000000"}`;
    n.style.paintOrder = "stroke fill";   // 외곽선이 글자를 덜 먹도록
  }
}

// 리치 텍스트(부분 색상·글꼴 등) HTML 위생 처리 — span/font/b/i/u/br/div/p + 안전한 style만 허용.
const RT_TAGS = new Set(["SPAN", "FONT", "B", "STRONG", "I", "EM", "U", "SUP", "SUB", "BR", "DIV", "P"]);
const RT_STYLE = /^(color|font-weight|font-style|font-family|text-decoration|background-color|vertical-align)$/i;
function filterStyle(style) {
  return String(style).split(";").map((s) => s.trim()).filter(Boolean)
    .filter((s) => RT_STYLE.test(s.split(":")[0].trim())).join("; ");
}
function sanitizeHtml(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html);
  const walk = (node) => {
    for (const c of [...node.childNodes]) {
      if (c.nodeType === 1) {
        if (!RT_TAGS.has(c.tagName)) { c.replaceWith(...c.childNodes); continue; } // 허용 안 된 태그는 벗겨냄
        for (const a of [...c.attributes]) {
          if (a.name === "color" || a.name === "face") continue;                   // <font color>·<font face>(글꼴)
          if (a.name === "style") { const f = filterStyle(a.value); if (f) c.setAttribute("style", f); else c.removeAttribute("style"); continue; }
          c.removeAttribute(a.name);                                               // 나머지 속성(onclick 등) 제거
        }
        walk(c);
      } else if (c.nodeType !== 3) { c.remove(); }                                 // 텍스트 노드 외 기타 제거
    }
  };
  walk(tpl.content);
  return tpl.innerHTML;
}

// 콘텐츠 요소(성경/찬송/교독)에 전체 색을 적용할 때, 하위(참조·절번호·라벨 등 CSS accent
// 고정색)까지 함께 바꾼다. 부분 색상(<font color>)은 그대로 유지.
const CE_COLORED = ".ce-ref, .ce-verse-no, .ce-head, .ce-head .ce-no, .ce-hno, .ce-label, .role-unison";
function applyWholeColor(n, color) {
  if (!color) return;
  for (const x of n.querySelectorAll(CE_COLORED)) x.style.color = color;
}

function placeElement(n, e) {
  n.style.left = (e.x ?? 0.4) * 100 + "%";
  n.style.top = (e.y ?? 0.4) * 100 + "%";
  n.style.width = (e.w ?? 0.3) * 100 + "%";
  n.style.height = (e.h ?? 0.15) * 100 + "%";
}

// Render the elements layer. opts.live=true(발표)면 영상 요소가 소리를 낸다(편집/썸네일은 음소거).
export function renderElements(root, elements, opts = {}) {
  root.replaceChildren();
  for (const e of elements || []) {
    let n;
    if (e.type === "image") {
      n = document.createElement("img");
      n.className = "el el-image"; n.src = e.url; if (e.fit) n.style.objectFit = e.fit;
    } else if (e.type === "video") {
      // 영상 요소(로컬 업로드 /uploads/… 또는 URL). 소리는 발표에서만.
      n = document.createElement("video");
      n.className = "el el-video";
      // 파일을 못 받으면(자동 정리로 지워진 영상 · 404) 상자째 감춘다 — .el-video의 검정 바탕이 출력(크로마키)에 남지 않게. 편집기는 속성 칸에서 따로 알린다.
      n.addEventListener("error", () => n.classList.add("el-missing"), { once: true });
      if (opts.live) {
        // 발표 출력: 첫 장면이 올 때까지 감춘 채 둔다(배경 영상의 .bg-fade와 같은 발상) — 지워진 파일의 404가 늦거나(느린 망) 안 오면(오프라인)
        // 그동안 검정 상자가 크로마키에 남던 것. 받아지는 영상은 발표 화면이 넘기기 전에 첫 장면을 기다리므로(waitVideoReady 400ms) 늦게 뜨지 않는다.
        // 안전장치: 메타데이터는 왔는데 첫 장면이 늦으면(아이패드 사파리의 소리 켠 영상 등) 1.2초 뒤 보인다 — 없는 파일은 메타데이터도 오지 않아 계속 감춘다.
        n.classList.add("el-pending");
        const show = () => n.classList.remove("el-pending");
        n.addEventListener("loadeddata", show, { once: true });
        n.addEventListener("loadedmetadata", () => setTimeout(show, VIDEO_FADE_FALLBACK_MS), { once: true });
      }
      if (e.url) n.src = e.url;
      n.style.objectFit = e.fit || "contain";
      n.loop = e.loop !== false;
      n.autoplay = true; n.playsInline = true;
      n.muted = opts.live ? !!e.muted : true;   // 편집 미리보기·썸네일은 항상 음소거
      if (e.controls) n.controls = true;
      if (e.playback_rate) n.playbackRate = e.playback_rate;
      applyPlayRange(n, e, { loop: e.loop !== false });   // 파일 안 재생 구간(play_start · play_end) — 없으면 예전 그대로
      n.play?.().catch(() => {});
    } else if (e.type === "shape") {
      n = el("div", "el el-shape el-" + (e.shape || "rect"));
      n.style.background = e.shape === "line" ? "transparent" : (e.fill || "transparent");
      const sw = e.stroke_width ?? (e.shape === "line" ? 2 : 0);
      if (e.shape === "line") n.style.borderTop = `${sw / 10}cqw solid ${e.stroke || "#fff"}`;
      else if (sw) n.style.border = `${sw / 10}cqw solid ${e.stroke || "#fff"}`;
      if (e.shape === "ellipse") n.style.borderRadius = "50%";
      else if (e.radius) n.style.borderRadius = (e.radius / 10) + "cqw";
    } else if (e.type === "bible" || e.type === "hymn" || e.type === "reading") {
      n = el("div", "el el-content el-" + e.type);
      n.style.fontSize = (e.size ?? 3.2) + "cqw";
      if (e.color) n.style.color = e.color;
      if (e.font) n.style.fontFamily = `'${e.font}', var(--font-family, sans-serif)`;
      n.style.textAlign = e.align || "center";
      n.style.justifyContent = vAlign(e.valign);
      n.style.fontWeight = e.weight || 600;
      if (e.line_height) n.style.lineHeight = e.line_height;
      if (e.html) {
        // 인라인 편집으로 부분 글꼴·색을 입힌 경우 그 HTML을 그대로 렌더(구조 대신).
        const inner = el("div", "el-content-inner el-text-inner");
        inner.innerHTML = sanitizeHtml(e.html);
        n.appendChild(inner);
      } else {
        if (e.type === "bible") renderBibleBody(n, e.content, e.show_numbers, e.field, e.format);
        else if (e.type === "hymn") renderHymnBody(n, e.content, e.field, e.format);
        else renderReadingBody(n, e.content, e.field, e.format, {
          leader_color: e.leader_color, congregation_color: e.congregation_color, unison_color: e.unison_color, show_tags: e.show_tags,
        });
        applyWholeColor(n, e.color);   // 전체 색을 참조·절번호까지 적용(부분 색상은 유지)
        // 절 번호 색은 전체 색보다 **나중에** 칠한다. 전체 색을 주면 번호까지 같은 색이 되어
        // 여러 절이 한 장에 흐를 때 어디서 절이 바뀌는지 분간이 안 된다(실제 예배 덱이 그 상태였다).
        if (e.type === "bible" && e.verse_no_color) {
          for (const x of n.querySelectorAll(".ce-verse-no")) x.style.color = e.verse_no_color;
        }
      }
      applyTextEffects(n, e);   // 성경/가사도 그림자·외곽선(영상 위 가독성)
    } else {
      n = el("div", "el el-text");
      // 텍스트는 단일 내부 블록에 담는다. .el-text가 flex(세로정렬)라, 부분 색상으로
      // 생기는 <font>+텍스트 조각이 각각 flex 아이템(=별도 줄)이 되는 것을 막는다.
      const inner = el("div", "el-text-inner");
      if (e.html) inner.innerHTML = sanitizeHtml(e.html);   // 부분 색상 등 리치 텍스트(inline 흐름 유지)
      else inner.textContent = e.text ?? "";
      n.appendChild(inner);
      n.style.fontSize = (e.size ?? 4) + "cqw";
      if (e.color) n.style.color = e.color;
      if (e.font) n.style.fontFamily = `'${e.font}', var(--font-family, sans-serif)`;
      n.style.textAlign = e.align || "center";
      n.style.justifyContent = vAlign(e.valign);
      if (e.line_height) n.style.lineHeight = e.line_height;
      n.style.fontWeight = e.weight || 600;
      applyTextEffects(n, e);
    }
    placeElement(n, e);
    if (e.opacity != null) n.style.opacity = e.opacity;   // 요소 투명도(0~1). 기본=불투명
    root.appendChild(n);
  }
}

export function renderSlideWithLayers(container, slide, theme, opts = {}) {
  container.classList.add("slide-layers");
  applyTheme(container, theme);

  let bgEl = container.querySelector(":scope > .layer-bg");
  let elemEl = container.querySelector(":scope > .layer-elements");
  if (!bgEl) {
    container.replaceChildren();
    bgEl = mk("layer-bg"); elemEl = mk("layer-elements");
    container.append(bgEl, elemEl);
  }
  const bg = slide.background ?? (theme && theme.background) ?? { type: "color", value: "#000" };
  renderBackground(bgEl, bg);
  renderElements(elemEl, slide.elements || [], opts);
}

function mk(cls) { const n = document.createElement("div"); n.className = cls; return n; }
