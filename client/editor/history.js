// 실행 취소 / 다시 실행 기록 — **이 편집기가 바꾼 슬라이드만**, rev로 지킨다.
//
// 예전에는 예배 전체 스냅샷을 쌓아 두었다가 set_service_slides로 통째로 덮어썼다. 그 사이 다른
// 탭·CLI·MCP가 바꾼 것까지 지워졌다(동시 편집에서 남의 작업 손실). 이제는:
//   · 내 동작 뒤마다 직전 상태와 비교해 **내가 바꾼 슬라이드**만 기록한다.
//     내 것인지는 편집기가 알려 주는 "방금 쓴 장"(쓰기 결과의 revs — observe의 mineIds)으로, 없으면 서버가 남긴
//     updated_by(설치판 = 이 탭 "tab:<id>")로, 지운 장은 내가 보낸 remove_slide(slide_id·slide_ids)로 판단한다.
//   · 각 기록에는 "내가 남긴 버전(afterRev)"이 있다. 되돌릴 때 restore_slides에 base_rev로 넘기고,
//     그 뒤 다른 곳에서 고쳤으면 서버가 CONFLICT로 거절한다 → 아무것도 바뀌지 않고 안내만 한다.
//   · 되돌리면 그 슬라이드의 rev가 새로 올라간다. 같은 내용을 가리키던 옛 버전 번호(label)를
//     새 번호로 바꿔 적어 두어(relabel) 더 이전 기록도 이어서 되돌릴 수 있게 한다. 그 사이 남이
//     끼어들었으면 번호가 이어지지 않아 자연히 거절된다.
//
// DOM을 모르는 순수 모듈이다 — 편집기(editor.js)가 쓰고, bun test가 그대로 시험한다.

const MAX = 60;

// 슬라이드 → 되돌릴 수 있는 내용(서버 restore_slides의 slide 모양)
export function contentOf(s) {
  return {
    elements: structuredClone(s.elements || []),
    background: s.background ? structuredClone(s.background) : null,
    transition: s.transition || "fade",
    hidden: s.hidden ? 1 : 0,
  };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function snapshot(slides) {
  const map = new Map();
  (slides || []).forEach((s, pos) => map.set(s.id, { content: contentOf(s), rev: s.rev ?? null, by: s.updated_by ?? null, pos }));
  return { map, order: (slides || []).map((s) => s.id) };
}

export function createHistory(actor, { max = MAX } = {}) {
  let base = snapshot([]);   // 마지막으로 본 서버 상태
  let entries = [];          // [{ slides:[{id,before,after,beforeRev,afterRev,beforePos,afterPos}], order? }]
  let idx = 0;               // 적용된 기록 수(= 다음 undo 대상은 entries[idx-1])
  let mine = { removed: new Set(), reordered: false };   // 다음 observe까지 내가 보낸 지우기·순서 바꾸기

  // 버전 번호 바꿔 적기: 이 슬라이드의 옛 label을 가리키던 모든 기록을 새 번호로.
  function relabel(id, from, to) {
    if (from == null || to == null || from === to) return;
    for (const e of entries) {
      for (const c of e.slides) {
        if (c.id !== id) continue;
        if (c.beforeRev === from) c.beforeRev = to;
        if (c.afterRev === from) c.afterRev = to;
      }
    }
  }

  // 기준의 순서·자리(pos)를 맞춘다. 내가 순서를 바꿨으면 지금 순서를, 아니면 예전 순서에서 사라진 장만 뺀다.
  function settleOrder(reordered, cur) {
    const order = reordered ? cur.order : base.order;
    base.order = order.filter((id) => base.map.has(id));
    base.order.forEach((id, pos) => { base.map.get(id).pos = pos; });
  }

  return {
    // 새 예배를 열었을 때 — 기록을 비우고 지금을 기준으로.
    reset(slides) { base = snapshot(slides); entries = []; idx = 0; mine = { removed: new Set(), reordered: false }; },

    // 남의 변경을 받아 다시 불러왔을 때 — 기준만 옮긴다. 내 기록은 남긴다(rev가 지켜 준다).
    // ids를 주면 그 장만(바뀐 장만 받아 왔을 때 — 아직 서버에 가는 중인 내 동작이 기준에 섞이지 않게).
    //   reordered = 남이 순서를 바꿨다 → 기준 순서도 지금 것으로(안 그러면 내 다음 순서 되돌리기가 남의 순서까지 되돌린다).
    rebase(slides, ids = null, reordered = false) {
      if (!ids) { base = snapshot(slides); mine = { removed: new Set(), reordered: false }; return; }
      const cur = snapshot(slides);
      for (const id of ids) { const c = cur.map.get(id); if (c) base.map.set(id, c); else base.map.delete(id); }
      settleOrder(reordered, cur);
    },

    // 내가 보낸 도구 호출을 알린다(지운 장·순서 바꾸기는 서버 기록만으로 누가 했는지 알 수 없다).
    noteCall(name, args) {
      if (name === "remove_slide") for (const id of [args?.slide_id, ...(args?.slide_ids || [])]) if (id) mine.removed.add(id);
      if (name === "reorder_slides") mine.reordered = true;
    },

    // 내 동작 뒤의 슬라이드 → 바뀐 것 중 내 것만 기록. 기록했으면 그 항목을 돌려준다.
    // 내 것인지: mineIds(이 탭이 방금 쓴 장 — 쓰기 결과의 revs)를 주면 그것으로, 아니면 서버가 남긴 updated_by로.
    //   클라우드는 updated_by가 로그인 이메일이라(같은 사람의 다른 탭도 같다) 편집기는 mineIds를 준다.
    // mineIds를 주면 **그 장(과 내가 지운 장·순서)만** 기준을 옮긴다 — 편집기는 화면을 먼저 바꾸고 서버에 보내므로
    //   (낙관적 쓰기) 아직 가는 중인 다음 동작이 이 동작의 기준에 섞이면 그 동작이 기록되지 않는다.
    observe(slides, mineIds = null) {
      const cur = snapshot(slides);
      const changes = [];
      for (const [id, c] of cur.map) {
        const b = base.map.get(id);
        if (mineIds ? !mineIds.has(id) : c.by !== actor) continue;   // 내가 쓴 게 아니다(남의 변경·옛 행)
        if (!b) {                                            // 내가 더한 장
          changes.push({ id, before: null, after: c.content, beforeRev: null, afterRev: c.rev, beforePos: null, afterPos: c.pos });
        } else if (c.rev !== b.rev && !same(c.content, b.content)) {
          // 한 동작은 한 장을 한 번만 쓴다 → rev가 1보다 많이 뛰었으면 그 사이 남이 끼어든 것이다.
          // 그 장은 기록하지 않는다(되돌리면 남의 변경까지 지울 수 있으니 보수적으로).
          if (b.rev != null && c.rev !== b.rev + 1) continue;
          changes.push({ id, before: b.content, after: c.content, beforeRev: b.rev, afterRev: c.rev, beforePos: b.pos, afterPos: c.pos });
        }
      }
      for (const [id, b] of base.map) {
        if (cur.map.has(id) || !mine.removed.has(id)) continue;   // 내가 지운 장만
        changes.push({ id, before: b.content, after: null, beforeRev: b.rev, afterRev: null, beforePos: b.pos, afterPos: null });
      }
      let order;
      const sameSet = base.order.length === cur.order.length && base.order.every((id) => cur.map.has(id));
      if (mine.reordered && sameSet && base.order.join(",") !== cur.order.join(",")) {
        order = { before: base.order, after: cur.order };
      }
      if (mineIds) {
        for (const id of mineIds) { const c = cur.map.get(id); if (c) base.map.set(id, c); }
        for (const id of mine.removed) if (!cur.map.has(id)) base.map.delete(id);
        settleOrder(mine.reordered, cur);
      } else {
        base = cur;
      }
      mine = { removed: new Set(), reordered: false };
      if (!changes.length && !order) return null;
      const entry = { slides: changes, order };
      entries = entries.slice(0, idx);   // 새 동작 → 다시 실행 가지 자르기
      entries.push(entry);
      if (entries.length > max) entries.shift();
      idx = entries.length;
      return entry;
    },

    canUndo: () => idx > 0,
    canRedo: () => idx < entries.length,

    // restore_slides 인자. 되돌리기 = 내가 남긴 버전(afterRev)이 그대로일 때 이전 내용으로.
    undoPlan() {
      const e = entries[idx - 1];
      if (!e) return null;
      const ops = [];
      for (const c of e.slides) {
        if (c.before && c.after) ops.push({ op: "update", slide_id: c.id, base_rev: c.afterRev, slide: c.before });
        else if (c.after) ops.push({ op: "delete", slide_id: c.id, base_rev: c.afterRev });
        else ops.push({ op: "insert", slide: { id: c.id, ...c.before }, position: c.beforePos, prev_rev: c.beforeRev });
      }
      return { ops, order: e.order ? { expect: e.order.after, ids: e.order.before } : undefined };
    },
    redoPlan() {
      const e = entries[idx];
      if (!e) return null;
      const ops = [];
      for (const c of e.slides) {
        if (c.before && c.after) ops.push({ op: "update", slide_id: c.id, base_rev: c.beforeRev, slide: c.after });
        else if (c.after) ops.push({ op: "insert", slide: { id: c.id, ...c.after }, position: c.afterPos, prev_rev: c.afterRev });
        else ops.push({ op: "delete", slide_id: c.id, base_rev: c.beforeRev });
      }
      return { ops, order: e.order ? { expect: e.order.before, ids: e.order.after } : undefined };
    },

    // 서버가 받아 준 뒤: 새 버전 번호로 바꿔 적고 위치를 옮긴다. revs = restore_slides 결과.
    undone(revs = {}) {
      const e = entries[idx - 1];
      for (const c of e.slides) if (c.before) relabel(c.id, c.beforeRev, revs[c.id]);
      idx -= 1;
    },
    redone(revs = {}) {
      const e = entries[idx];
      for (const c of e.slides) if (c.after) relabel(c.id, c.afterRev, revs[c.id]);
      idx += 1;
    },

    // 서버가 거절했을 때(그 사이 남이 고침) — 그 기록은 더 이상 쓸 수 없으니 뺀다.
    // 더 이전 기록 중 같은 장을 다루는 것은 버전이 이어지지 않아 역시 거절된다(안전).
    dropUndo() { if (idx > 0) { entries.splice(idx - 1, 1); idx -= 1; } },
    dropRedo() { if (idx < entries.length) entries.splice(idx, 1); },

    // 시험·디버깅용
    get size() { return entries.length; },
    get index() { return idx; },
  };
}
