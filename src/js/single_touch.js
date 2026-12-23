// 單指手勢的起手與追蹤，下拉重整（pull_refresh.js）與往上拉開下一篇（pull_next_article.js）共用。
//
// **不能只看 `e.touches.length === 1`**：Android WebView 會留下「幽靈手指」——手指早就放開了，
// 頁面卻沒收到它的 touchend，之後每一次觸控的 `touches` 都多一根、座標永遠不變，直到重開 App。
// 只看數量的話，這兩個手勢從那一刻起就再也起不了手（docs/screen-refresh.md「幽靈手指」）。
//
// 起手那一刻，另一根手指符合任一條就當它是幽靈：
//   1. 它的目標節點已不在文件裡：那個畫面都換掉了，多半是之前留下來的（真的手指還按著時
//      那一列剛好被重畫也會這樣，靠下面的退路擋）。
//   2. 它靜止超過 GHOST_STILL_MS：縮放的兩根手指幾乎同時落下，不會隔這麼久。
//   3. 它靜止的期間，別的手指已經完整按下又放開過一次。這條不看時間，保證卡住之後頂多
//      失敗一次：失敗的那一次放開時就認出來了。
// 認錯的退路：被當成幽靈的那根只要動了，就是真的手指 ⇒ 當場放棄這次手勢（縮放時兩根都會動）。

export const GHOST_STILL_MS = 1000;
// 座標差這麼多 px 才算動了（幽靈的座標一個小數點都不會變，留一點給捨入）。
const MOVE_EPS_PX = 1;

const listOf = (touches) => Array.from(touches || []);
const movedFrom = (p, t) =>
  Math.abs(t.clientX - p.x) >= MOVE_EPS_PX || Math.abs(t.clientY - p.y) >= MOVE_EPS_PX;

// 只做判斷：每個觸控事件都要餵 observe，起手時問 lone。
export function createTouchTracker(now) {
  const clock = now || (() => performance.now());
  // id → { x, y, start, still（最後一次動的時間）, ghost }
  const seen = new Map();

  return {
    observe(e, isStart) {
      const t = clock();
      const touches = listOf(e.touches);
      const started = isStart ? listOf(e.changedTouches).map((c) => c.identifier) : [];
      for (const c of touches) {
        const rec = seen.get(c.identifier);
        if (!rec || started.includes(c.identifier))
          seen.set(c.identifier, { x: c.clientX, y: c.clientY, start: t, still: t, ghost: false });
        else if (movedFrom(rec, c))
          Object.assign(rec, { x: c.clientX, y: c.clientY, still: t, ghost: false });
      }
      for (const [id, gone] of seen) {
        if (touches.some((c) => c.identifier === id)) continue;
        seen.delete(id);
        for (const rec of seen.values()) if (gone.start >= rec.still) rec.ghost = true;
      }
    },
    // 扣掉幽靈之後只剩一根 ⇒ 那一根；否則 null。
    lone(e) {
      const t = clock();
      const live = listOf(e.touches).filter((c) => {
        const rec = seen.get(c.identifier);
        if (c.target && c.target.isConnected === false) return false;
        return !rec || (!rec.ghost && t - rec.still < GHOST_STILL_MS);
      });
      return live.length === 1 ? live[0] : null;
    },
  };
}

// 掛上監聽，只把「單指手勢」交給 h（全部被動、從不 preventDefault）：
//   start(touch, e)  回 true 才開始追蹤
//   move(touch)      回 false ＝放棄（會接著收到 cancel）
//   end()            追蹤中的那一根放開了（別根放開不算）
//   cancel()         沒有結果就結束：多了一根手指、被系統取消、move 放棄
// 回傳解除監聽的函式。
export function installSingleTouch(d, h, now) {
  const tracker = createTouchTracker(now);
  const opts = { passive: true, capture: true };
  let active = null;

  // 手指底下的節點若在途中被重畫換掉，之後的事件只送到那個脫離文件的節點、傳不到 document
  // ⇒ 起手時在它身上也掛一份，只在它脫離之後才用。
  const onDetached = function(e) {
    if (!active || active.target.isConnected) return;
    if (e.type === 'touchmove') onMove(e);
    else if (e.type === 'touchend') onEnd(e);
    else onCancel(e);
  };
  const DETACHED_TYPES = ['touchmove', 'touchend', 'touchcancel'];
  const release = function() {
    const target = active.target;
    active = null;
    if (target && target.removeEventListener)
      DETACHED_TYPES.forEach((type) => target.removeEventListener(type, onDetached));
  };
  const drop = function() {
    if (!active) return;
    release();
    h.cancel();
  };

  const onStart = function(e) {
    tracker.observe(e, true);
    drop();
    const t = tracker.lone(e);
    if (!t || !h.start(t, e)) return;
    const others = new Map();
    for (const c of listOf(e.touches))
      if (c !== t) others.set(c.identifier, { x: c.clientX, y: c.clientY });
    active = { id: t.identifier, others, target: e.target };
    if (e.target && e.target.addEventListener)
      DETACHED_TYPES.forEach((type) => e.target.addEventListener(type, onDetached, { passive: true }));
  };

  const onMove = function(e) {
    tracker.observe(e);
    if (!active) return;
    let mine = null;
    for (const c of listOf(e.touches)) {
      if (c.identifier === active.id) {
        mine = c;
        continue;
      }
      const other = active.others.get(c.identifier);
      if (!other || movedFrom(other, c)) return drop();
    }
    if (!mine || h.move(mine) === false) drop();
  };

  const onEnd = function(e) {
    tracker.observe(e);
    if (!active || listOf(e.touches).some((c) => c.identifier === active.id)) return;
    release();
    h.end();
  };

  const onCancel = function(e) {
    tracker.observe(e);
    drop();
  };

  d.addEventListener('touchstart', onStart, opts);
  d.addEventListener('touchmove', onMove, opts);
  d.addEventListener('touchend', onEnd, opts);
  d.addEventListener('touchcancel', onCancel, opts);
  return function uninstall() {
    if (active) release();
    d.removeEventListener('touchstart', onStart, opts);
    d.removeEventListener('touchmove', onMove, opts);
    d.removeEventListener('touchend', onEnd, opts);
    d.removeEventListener('touchcancel', onCancel, opts);
  };
}
