import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconArrowBarToUp, IconFolder, IconMenu2 } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { MOVE_LIMIT } from "../../js/fav_order";
import { ComposeShell, fill } from "../ComposePage/ComposeShell";
import "./FavOrder.css";

// 「整理我的最愛」頁（js/fav_order.js、docs/home-dashboard.md「整理我的最愛」）：外殼同「寫文章」頁，狀態只從
// pttchrome.favOrder.onChange 來。這裡只管排：按了「存回 PTT」才送鍵。

const EDGE_PX = 56; // 拖到清單上下緣這麼近就自己捲
const EDGE_SPEED = 14; // 貼到邊時一幀捲幾 px

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const nameOf = (item) =>
  item.kind === "line" ? i18n("favOrder_line") : item.name;

// 拖曳：把手收 pointer 事件（滑鼠與觸控同一套），拖的時候只用 transform 移，放開才真的換順序 ⇒ 把手
// 一直是同一個元素，capture 不會掉。每一列一樣高（FavOrder.css），第幾格用算的。
function useRowDrag(scroller, count, onDrop) {
  const [drag, setDrag] = useState(null); // { from, over, dy, height }
  const live = useRef(null);

  const update = () => {
    const d = live.current;
    const moved = d.y - d.startY + scroller.current.scrollTop - d.startScroll;
    const dy = clamp(
      moved,
      -d.from * d.height,
      (count - 1 - d.from) * d.height,
    );
    d.over = d.from + Math.round(dy / d.height);
    setDrag({ from: d.from, over: d.over, dy, height: d.height });
  };
  const stop = () => {
    const d = live.current;
    live.current = null;
    if (d) cancelAnimationFrame(d.frame);
    setDrag(null);
    return d;
  };
  useEffect(() => () => cancelAnimationFrame(live.current?.frame), []);

  const scrollAtEdge = () => {
    const d = live.current;
    if (!d) return;
    const el = scroller.current;
    const box = el.getBoundingClientRect();
    const near =
      Math.max(0, d.y - (box.bottom - EDGE_PX)) -
      Math.max(0, box.top + EDGE_PX - d.y);
    if (near) {
      const before = el.scrollTop;
      el.scrollTop += clamp(near / EDGE_PX, -1, 1) * EDGE_SPEED;
      if (el.scrollTop !== before) update();
    }
    d.frame = requestAnimationFrame(scrollAtEdge);
  };

  const handlers = {
    onPointerDown: (e) => {
      if (e.button !== 0 || live.current) return; // 觸控的 button 也是 0
      e.currentTarget.setPointerCapture(e.pointerId);
      live.current = {
        pointer: e.pointerId,
        from: Number(e.currentTarget.dataset.index),
        over: Number(e.currentTarget.dataset.index),
        startY: e.clientY,
        y: e.clientY,
        startScroll: scroller.current.scrollTop,
        height: e.currentTarget.closest("li").offsetHeight,
      };
      update();
      live.current.frame = requestAnimationFrame(scrollAtEdge);
    },
    onPointerMove: (e) => {
      if (live.current?.pointer !== e.pointerId) return;
      live.current.y = e.clientY;
      update();
    },
    onPointerUp: (e) => {
      if (live.current?.pointer !== e.pointerId) return;
      const { from, over } = stop();
      onDrop(from, over);
    },
    // 手勢被系統接走不是使用者放開 ⇒ 放回原位。
    onPointerCancel: (e) => {
      if (live.current?.pointer === e.pointerId) stop();
    },
  };
  // 每次畫都換新的 handlers，列卻只在自己變了才重畫 ⇒ 經 ref 叫到最新的。
  const latest = useRef(handlers);
  latest.current = handlers;
  const [stable] = useState(() =>
    Object.fromEntries(
      Object.keys(handlers).map((k) => [k, (e) => latest.current[k](e)]),
    ),
  );
  return [drag, stable];
}

const Row = memo(function Row({
  item,
  index,
  count,
  shift,
  dragging,
  disabled,
  dragHandlers,
  onTop,
  onKey,
}) {
  const name = nameOf(item);
  return (
    <li
      className="favOrderRow"
      data-fav-item={item.kind === "line" ? "" : item.name}
      data-kind={item.kind}
      data-dragging={dragging ? "" : undefined}
      style={shift ? { transform: `translateY(${shift}px)` } : undefined}
    >
      {item.kind === "folder" && (
        <IconFolder size={20} stroke={1.6} aria-hidden="true" />
      )}
      <span className="favOrderText">
        <span className="favOrderName">{name}</span>
        {(item.desc || item.kind === "folder") && (
          <span className="favOrderDesc">
            {item.kind === "folder" ? i18n("favOrder_folder") : item.desc}
          </span>
        )}
      </span>
      <button
        type="button"
        className="favOrderIcon pttRipple"
        data-fav-top
        disabled={disabled || index === 0}
        aria-label={i18n("favOrder_top") + " " + name}
        title={i18n("favOrder_top")}
        onClick={() => onTop(index)}
      >
        <IconArrowBarToUp size={20} stroke={1.8} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="favOrderIcon favOrderHandle"
        data-fav-handle={item.id}
        data-index={index}
        disabled={disabled}
        aria-label={fill("favOrder_handle", {
          name,
          i: index + 1,
          n: count,
        })}
        onKeyDown={(e) => onKey(e, index)}
        onContextMenu={(e) => e.preventDefault()}
        {...dragHandlers}
      >
        <IconMenu2 size={22} stroke={1.8} aria-hidden="true" />
      </button>
    </li>
  );
});

const KEY_TARGET = {
  ArrowUp: (i) => i - 1,
  ArrowDown: (i) => i + 1,
  Home: () => 0,
  End: (i, n) => n - 1,
};

const Btn = ({ id, primary, disabled, onClick, children }) => (
  <button
    type="button"
    className={
      "composePageBtn pttRipple" + (primary ? " composePagePrimary" : "")
    }
    data-key={"__" + id}
    disabled={disabled}
    onClick={onClick}
  >
    {children}
  </button>
);

const Panel = ({ ctl, state }) => {
  if (state.leaving)
    return (
      <div className="composePagePost" data-fav-phase="leaving" role="alert">
        <span>{i18n("favOrder_leave")}</span>
        <span className="composePagePostActions">
          <Btn id="favOrderDiscard" onClick={() => ctl.close()}>
            {i18n("favOrder_discard")}
          </Btn>
          <Btn id="favOrderStay" primary onClick={() => ctl.keepEditing()}>
            {i18n("favOrder_keep")}
          </Btn>
        </span>
      </div>
    );
  if (state.phase === "saving" || state.note)
    return (
      <div
        className="composePagePost"
        data-fav-phase={state.phase === "saving" ? "saving" : "note"}
        role="status"
      >
        {state.message || state.note}
      </div>
    );
  if (state.error)
    return (
      <div
        className="composePagePost"
        data-post-phase="failed"
        data-fav-phase="failed"
        role="alert"
      >
        {state.error}
      </div>
    );
  return null;
};

const Editor = ({ pttchrome, ctl, state }) => {
  const scroller = useRef(null);
  const focusNext = useRef(null); // 換完順序要讓哪一項的把手拿到焦點
  const { items } = state;
  const count = items.length;
  const editing = state.phase === "editing";
  const move = useCallback(
    (from, to) => {
      if (from === to) return;
      focusNext.current = ctl.state.items[from].id;
      ctl.move(from, to);
    },
    [ctl],
  );
  const onTop = useCallback((i) => move(i, 0), [move]);
  const onKey = useCallback(
    (e, i) => {
      const target = KEY_TARGET[e.key];
      if (!target) return;
      e.preventDefault();
      const n = ctl.state.items.length;
      move(i, clamp(target(i, n), 0, n - 1));
      // 用鍵盤換的要看得到它到了哪裡；用「移到最上面」的留在原地，接著挑下一個。
      const row = e.currentTarget.closest("li");
      requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
    },
    [ctl, move],
  );
  const [drag, dragHandlers] = useRowDrag(scroller, count, move);
  // 換了位置的列會被重新插入，焦點跟著掉。
  useLayoutEffect(() => {
    const id = focusNext.current;
    focusNext.current = null;
    if (id != null)
      scroller.current
        .querySelector(`[data-fav-handle="${id}"]`)
        ?.focus({ preventScroll: true });
  }, [items]);
  useEffect(() => {
    if (!pttchrome.mobile)
      scroller.current
        .querySelector("[data-fav-handle]")
        ?.focus({ preventScroll: true });
  }, [pttchrome]);

  const shiftOf = (i) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (i > drag.from && i <= drag.over) return -drag.height;
    return i < drag.from && i >= drag.over ? drag.height : 0;
  };
  const moves = ctl.moveCount();
  return (
    <>
      <div className="composePageBody favOrderBody" ref={scroller}>
        <p className="favOrderNote">
          {i18n(pttchrome.mobile ? "favOrder_hintMobile" : "favOrder_hint")}
        </p>
        <p className="favOrderNote">{i18n("favOrder_warn")}</p>
        <ol
          className="favOrderList"
          data-fav-list
          data-active={drag ? "" : undefined}
        >
          {items.map((item, i) => (
            <Row
              key={item.id}
              item={item}
              index={i}
              count={count}
              shift={shiftOf(i)}
              dragging={drag?.from === i}
              disabled={!editing}
              dragHandlers={dragHandlers}
              onTop={onTop}
              onKey={onKey}
            />
          ))}
        </ol>
      </div>
      <Panel ctl={ctl} state={state} />
      {editing && moves > MOVE_LIMIT && (
        <div className="composePageSaveWarn" data-fav-count role="status">
          {fill("favOrder_tooMany", { n: moves, max: MOVE_LIMIT })}
        </div>
      )}
      <div className="composePageFooter">
        <span className="composePageSpace" />
        <Btn
          id="favOrderSave"
          primary
          disabled={!editing || !moves}
          onClick={() => ctl.save()}
        >
          {i18n("favOrder_save")}
        </Btn>
      </div>
    </>
  );
};

const Page = ({ pttchrome, ctl, state }) => {
  const close = useCallback(() => ctl.close(), [ctl]);
  return (
    <ComposeShell
      pttchrome={pttchrome}
      source="favOrder"
      label={i18n("favOrder_page")}
      title={i18n("favOrder_page")}
      status={ctl.dirty() ? i18n("favOrder_untouched") : ""}
      closeLabel={i18n("favOrder_close")}
      onClose={close}
    >
      {state.items ? (
        <Editor pttchrome={pttchrome} ctl={ctl} state={state} />
      ) : (
        <div className="composePageBody composePageList">
          <div
            className="composePageNote"
            data-fav-phase={state.phase}
            role={state.phase === "refused" ? "alert" : "status"}
          >
            {state.message}
          </div>
          {state.phase === "refused" && (
            <span>
              <Btn id="favOrderClose" onClick={close}>
                {i18n("favOrder_close")}
              </Btn>
            </span>
          )}
        </div>
      )}
    </ComposeShell>
  );
};

export const FavOrder = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.favOrder;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));

  useEffect(() => {
    if (!ctl || typeof ctl.onChange !== "function") return undefined;
    return ctl.onChange((s) => setState(s));
  }, [ctl]);

  return state ? <Page pttchrome={pttchrome} ctl={ctl} state={state} /> : null;
};

export default FavOrder;
