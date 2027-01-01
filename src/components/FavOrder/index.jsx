import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  IconArrowBarToUp,
  IconChevronRight,
  IconCornerLeftUp,
  IconDots,
  IconFolder,
  IconFolderSymlink,
  IconMenu2,
  IconPencil,
  IconTrash,
} from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { MOVE_LIMIT } from "../../js/fav_order";
import { UP, folderMoves, folderName } from "../../js/fav_order_doc";
import { ComposeShell, fill } from "../ComposePage/ComposeShell";
import "./FavOrder.css";

// 「整理我的最愛」頁（js/fav_order.js、docs/home-dashboard.md「整理我的最愛」）：外殼同「寫文章」頁，狀態只從
// pttchrome.favOrder.onChange 來。這裡只管改：按了「存回 PTT」、打開目錄才送鍵。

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

const detailOf = (item, into, up) => {
  const folder = item.kind === "folder";
  if (up) return i18n("favOrder_goesUp");
  if (into != null) return fill("favOrder_goesInto", { name: into });
  if (item.removed)
    return i18n(folder ? "favOrder_removedFolder" : "favOrder_removed");
  return item.desc; // 目錄沒有：圖示就看得出來，兩行都留給名稱
};

const Row = memo(function Row({
  item,
  index,
  count,
  shift,
  dragging,
  acting,
  disabled,
  into,
  up,
  canMove,
  canOpen,
  moveLabel,
  dragHandlers,
  onKey,
  onAsk,
  onActions,
  onOpen,
  onUndo,
}) {
  const name = nameOf(item);
  const detail = detailOf(item, into, up);
  const { removed } = item;
  const leaves = up || into != null; // 存回時搬走
  const undo = removed || leaves;
  const folder = item.kind === "folder";
  // 名稱那一塊點下去：目錄是打開，看板是選要搬到哪裡。
  const opens = folder && canOpen && !removed;
  const ask = opens ? "favOrder_openFolder" : canMove && !undo && moveLabel;
  const AskIcon = opens ? IconChevronRight : IconFolderSymlink;
  const label = (
    <>
      <span className="favOrderName">
        <span>{name}</span>
        {ask && <AskIcon size={16} stroke={1.8} aria-hidden="true" />}
      </span>
      {detail && <span className="favOrderDesc">{detail}</span>}
    </>
  );
  return (
    <li
      className="favOrderRow"
      data-fav-item={item.kind === "line" ? "" : item.name}
      data-kind={item.kind}
      data-dragging={dragging ? "" : undefined}
      data-acting={acting ? "" : undefined}
      data-removed={removed ? "" : undefined}
      data-into={into ?? undefined}
      data-up={up ? "" : undefined}
      style={shift ? { transform: `translateY(${shift}px)` } : undefined}
    >
      {folder && <IconFolder size={20} stroke={1.6} aria-hidden="true" />}
      {ask ? (
        <button
          type="button"
          className="favOrderText favOrderAsk pttRipple"
          data-fav-open={opens ? item.id : undefined}
          data-fav-into={opens ? undefined : ""}
          disabled={disabled}
          aria-label={i18n(ask) + " " + name}
          title={i18n(ask)}
          onClick={(e) =>
            opens ? onOpen(item.id) : onAsk(item, e.currentTarget)
          }
        >
          {label}
        </button>
      ) : (
        <span className="favOrderText">{label}</span>
      )}
      {undo ? (
        <button
          type="button"
          className="composePageLink pttRipple"
          data-fav-undo
          disabled={disabled}
          aria-label={i18n("favOrder_undo") + " " + name}
          onClick={() => onUndo(item.id, leaves)}
        >
          {i18n("favOrder_undo")}
        </button>
      ) : (
        <button
          type="button"
          className="favOrderIcon pttRipple"
          data-fav-actions
          disabled={disabled}
          aria-label={i18n("favOrder_actions") + " " + name}
          title={i18n("favOrder_actions")}
          onClick={(e) => onActions(item, e.currentTarget)}
        >
          <IconDots size={22} stroke={1.8} aria-hidden="true" />
        </button>
      )}
      {!undo && (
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
      )}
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

// 打目錄名稱：放不下、畫不出來的當場說，按不下「好」。
const NamePanel = ({ ctl, naming }) => {
  const input = useRef(null);
  const [value, setValue] = useState(naming.name);
  const { problem, chars } = folderName(value);
  useEffect(() => {
    input.current.focus();
    input.current.select();
  }, []);
  return (
    <form
      className="composePagePost"
      data-fav-phase="naming"
      onSubmit={(e) => {
        e.preventDefault();
        ctl.setName(value);
      }}
    >
      <label className="composePageField favOrderNameField">
        <span>{i18n("favOrder_name")}</span>
        <input
          ref={input}
          name="favOrder_name"
          autoComplete="off"
          value={value}
          aria-invalid={!!problem}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      {problem && value !== "" && (
        <span className="composePageWarn" data-fav-name-problem role="alert">
          {fill(problem, { chars })}
        </span>
      )}
      <span className="composePagePostActions">
        <Btn id="favOrderNameNo" onClick={() => ctl.keepEditing()}>
          {i18n("favOrder_nameNo")}
        </Btn>
        <button
          type="submit"
          className="composePageBtn composePagePrimary pttRipple"
          data-key="__favOrderNameOk"
          disabled={!!problem}
        >
          {i18n("favOrder_nameOk")}
        </button>
      </span>
    </form>
  );
};

// 「⋯」：對這一項能做的事。名稱整串寫出來（列上放不下的在這裡看得到全部）。
const ActionsPanel = ({ ctl, state }) => {
  const { items, acting } = state;
  const list = useRef(null);
  const index = items.findIndex((x) => x.id === acting);
  const item = items[index];
  const inFolder = ctl.folders().length > 0;
  useEffect(() => list.current.querySelector("button").focus(), []);
  const actions = [
    item.kind === "folder" && {
      id: "rename",
      label: "favOrder_rename",
      Icon: IconPencil,
      run: () => ctl.askName(item.id),
    },
    folderMoves(items, inFolder).movable(item) && {
      id: "move",
      label: inFolder ? "favOrder_intoOther" : "favOrder_into",
      Icon: IconFolderSymlink,
      run: () => ctl.askFolder(item.id),
    },
    index > 0 && {
      id: "top",
      label: "favOrder_top",
      Icon: IconArrowBarToUp,
      run: () => ctl.move(index, 0),
    },
    {
      id: "remove",
      label: "favOrder_remove",
      Icon: IconTrash,
      run: () => ctl.setRemoved(item.id, true),
    },
  ].filter(Boolean);
  return (
    <div className="composePagePost" data-fav-phase="acting">
      <span id="favOrderActing">{nameOf(item)}</span>
      <ul
        className="favOrderFolders"
        ref={list}
        aria-labelledby="favOrderActing"
      >
        {actions.map(({ id, label, Icon, run }) => (
          <li key={id}>
            <button
              type="button"
              className="favOrderFolder pttRipple"
              data-fav-action={id}
              onClick={run}
            >
              <Icon size={20} stroke={1.8} aria-hidden="true" />
              <span>{i18n(label)}</span>
            </button>
          </li>
        ))}
      </ul>
      <span className="composePagePostActions">
        <Btn id="favOrderActionsNo" onClick={() => ctl.keepEditing()}>
          {i18n("favOrder_nameNo")}
        </Btn>
      </span>
    </div>
  );
};

// 在目錄裡的話，上一層叫什麼；最上層回 null。
const upperName = (ctl) => {
  const folders = ctl.folders();
  if (!folders.length) return null;
  return folders.length > 1 ? folders.at(-2) : i18n("favOrder_topLevel");
};

// 選要搬到哪裡：上一層、這一層的目錄；同名的寫出是第幾項。
const FolderPanel = ({ ctl, state }) => {
  const { items, picking } = state;
  const list = useRef(null);
  const { folders } = folderMoves(items);
  const upper = upperName(ctl);
  useEffect(() => list.current.querySelector("button").focus(), []);
  const label = (folder) =>
    folders.filter((f) => f.name === folder.name).length > 1
      ? fill("favOrder_intoNth", {
          name: folder.name,
          i: items.indexOf(folder) + 1,
        })
      : folder.name;
  return (
    <div className="composePagePost" data-fav-phase="picking">
      <span id="favOrderIntoWhich">
        {fill("favOrder_intoWhich", {
          name: items.find((x) => x.id === picking).name,
        })}
      </span>
      <ul
        className="favOrderFolders"
        ref={list}
        aria-labelledby="favOrderIntoWhich"
      >
        {upper != null && (
          <li>
            <button
              type="button"
              className="favOrderFolder pttRipple"
              data-fav-up
              onClick={() => ctl.setInto(picking, UP)}
            >
              <IconCornerLeftUp size={20} stroke={1.6} aria-hidden="true" />
              <span>{fill("favOrder_intoUp", { name: upper })}</span>
            </button>
          </li>
        )}
        {folders.map((folder) => (
          <li key={folder.id}>
            <button
              type="button"
              className="favOrderFolder pttRipple"
              data-fav-folder={folder.name}
              onClick={() => ctl.setInto(picking, folder.id)}
            >
              <IconFolder size={20} stroke={1.6} aria-hidden="true" />
              <span>{label(folder)}</span>
            </button>
          </li>
        ))}
      </ul>
      <span className="composePagePostActions">
        <Btn id="favOrderIntoNo" onClick={() => ctl.keepEditing()}>
          {i18n("favOrder_nameNo")}
        </Btn>
      </span>
    </div>
  );
};

// 要存的裡面有刪除：列出來，再按一次才動手。
const ConfirmPanel = ({ ctl, to }) => {
  const gone = ctl.removals();
  return (
    <div className="composePagePost" data-fav-phase="confirm" role="alert">
      <span>{fill("favOrder_confirm", { n: gone.length })}</span>
      <ul className="favOrderGone">
        {gone.map((item) => (
          <li key={item.id}>
            {item.kind === "folder"
              ? fill("favOrder_confirmFolder", { name: item.name })
              : nameOf(item)}
          </li>
        ))}
      </ul>
      <span className="composePagePostActions">
        <Btn id="favOrderConfirmNo" onClick={() => ctl.keepEditing()}>
          {i18n("favOrder_keep")}
        </Btn>
        <Btn id="favOrderConfirmYes" primary onClick={() => ctl.save(to)}>
          {i18n("favOrder_confirmYes")}
        </Btn>
      </span>
    </div>
  );
};

// 要換一層、這一層還沒存：一次只改一層。
const LeavePanel = ({ ctl, to }) => (
  <div className="composePagePost" data-fav-phase="leaving" role="alert">
    <span>{i18n("favOrder_leaveLevel")}</span>
    <span className="composePagePostActions">
      <Btn id="favOrderStay" onClick={() => ctl.keepEditing()}>
        {i18n("favOrder_leaveStay")}
      </Btn>
      <Btn id="favOrderDiscard" onClick={() => ctl.discard()}>
        {i18n("favOrder_leaveDrop")}
      </Btn>
      <Btn id="favOrderSaveFirst" primary onClick={() => ctl.save(to)}>
        {i18n("favOrder_leaveSave")}
      </Btn>
    </span>
  </div>
);

const Panel = ({ ctl, state }) => {
  if (state.acting != null) return <ActionsPanel ctl={ctl} state={state} />;
  if (state.naming) return <NamePanel ctl={ctl} naming={state.naming} />;
  if (state.picking != null) return <FolderPanel ctl={ctl} state={state} />;
  if (state.confirming) return <ConfirmPanel ctl={ctl} to={state.to} />;
  if (state.leaving && state.to) return <LeavePanel ctl={ctl} to={state.to} />;
  if (state.leaving)
    return (
      <div className="composePagePost" data-fav-phase="leaving" role="alert">
        <span>{i18n("favOrder_leave")}</span>
        <span className="composePagePostActions">
          <Btn id="favOrderDiscard" onClick={() => ctl.discard()}>
            {i18n("favOrder_discard")}
          </Btn>
          <Btn id="favOrderStay" primary onClick={() => ctl.keepEditing()}>
            {i18n("favOrder_keep")}
          </Btn>
        </span>
      </div>
    );
  if (state.phase !== "editing" || state.note)
    return (
      <div
        className="composePagePost"
        data-fav-phase={state.phase === "editing" ? "note" : state.phase}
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
  const opener = useRef(null); // 打完名稱、選完目錄，焦點還給打開它的那一顆（換成「復原」了就給那一顆）
  const toEnd = useRef(false); // 剛加了一項：捲到看得見它
  const { items, naming } = state;
  const count = items.length;
  const asking = state.acting != null || !!naming || state.picking != null;
  const editing = state.phase === "editing" && !asking && !state.confirming;
  const upper = upperName(ctl);
  const inFolder = upper != null;
  const moves = folderMoves(items, inFolder);
  const move = useCallback(
    (from, to) => {
      if (from === to) return;
      focusNext.current = ctl.state.items[from].id;
      ctl.move(from, to);
    },
    [ctl],
  );
  const onKey = useCallback(
    (e, i) => {
      const target = KEY_TARGET[e.key];
      if (!target) return;
      e.preventDefault();
      const n = ctl.state.items.length;
      move(i, clamp(target(i, n), 0, n - 1));
      // 用鍵盤換的要看得到它到了哪裡；用「移到最上面」的清單不動，接著挑下一個。
      const row = e.currentTarget.closest("li");
      requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
    },
    [ctl, move],
  );
  const onUndo = useCallback(
    (id, leaves) =>
      leaves ? ctl.setInto(id, null) : ctl.setRemoved(id, false),
    [ctl],
  );
  const onOpen = useCallback((id) => ctl.openFolder(id), [ctl]);
  const onAsk = useCallback(
    (item, button) => {
      opener.current = { button, row: button.closest("li") };
      if (item?.kind === "board") ctl.askFolder(item.id);
      else ctl.askName(item?.id);
    },
    [ctl],
  );
  const onActions = useCallback(
    (item, button) => {
      opener.current = { button, row: button.closest("li") };
      ctl.askActions(item.id);
    },
    [ctl],
  );
  const [drag, dragHandlers] = useRowDrag(scroller, count, move);
  useEffect(() => {
    if (asking || !opener.current) return;
    const { button, row } = opener.current;
    opener.current = null;
    const back = button.isConnected
      ? button
      : row.querySelector("[data-fav-undo]");
    back?.focus({ preventScroll: true });
  }, [asking]);
  const lastCount = useRef(count);
  useEffect(() => {
    if (toEnd.current && count > lastCount.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
    lastCount.current = count;
    if (!naming) toEnd.current = false;
  }, [count, naming]);
  // 換了位置的列會被重新插入，焦點跟著掉。
  useLayoutEffect(() => {
    const id = focusNext.current;
    focusNext.current = null;
    if (id != null)
      scroller.current
        .querySelector(`[data-fav-handle="${id}"]`)
        ?.focus({ preventScroll: true });
  }, [items]);
  // 剛從哪個目錄回到上一層：看得到它、焦點在它身上。
  const from = useRef(state.from);
  useLayoutEffect(() => {
    const back =
      from.current != null &&
      scroller.current.querySelector(`[data-fav-open="${from.current}"]`);
    if (back) back.scrollIntoView({ block: "center" });
    if (back || !pttchrome.mobile)
      (back || scroller.current.querySelector("[data-fav-handle]"))?.focus({
        preventScroll: true,
      });
  }, [pttchrome]);

  const shiftOf = (i) => {
    if (!drag) return 0;
    if (i === drag.from) return drag.dy;
    if (i > drag.from && i <= drag.over) return -drag.height;
    return i < drag.from && i >= drag.over ? drag.height : 0;
  };
  const steps = ctl.stepCount();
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
              acting={state.acting === item.id}
              disabled={!editing}
              into={moves.into(item)?.name}
              up={moves.up(item)}
              canMove={moves.movable(item)}
              canOpen={ctl.canOpen()}
              moveLabel={inFolder ? "favOrder_intoOther" : "favOrder_into"}
              dragHandlers={dragHandlers}
              onKey={onKey}
              onAsk={onAsk}
              onActions={onActions}
              onOpen={onOpen}
              onUndo={onUndo}
            />
          ))}
        </ol>
        {!count && (
          <p className="favOrderNote" data-fav-empty>
            {i18n(inFolder ? "favOrder_emptyInside" : "favOrder_empty")}
          </p>
        )}
        <div className="favOrderAdd">
          <button
            type="button"
            className="composePageBtn pttRipple"
            data-key="__favOrderAddFolder"
            disabled={!editing}
            onClick={(e) => {
              toEnd.current = true;
              onAsk(null, e.currentTarget);
            }}
          >
            {i18n("favOrder_addFolder")}
          </button>
          <Btn
            id="favOrderAddLine"
            disabled={!editing}
            onClick={() => {
              toEnd.current = true;
              ctl.addLine();
            }}
          >
            {i18n("favOrder_addLine")}
          </Btn>
        </div>
      </div>
      <Panel ctl={ctl} state={state} />
      {editing && steps > MOVE_LIMIT && (
        <div className="composePageSaveWarn" data-fav-count role="status">
          {fill("favOrder_tooMany", { n: steps, max: MOVE_LIMIT })}
        </div>
      )}
      <div className="composePageFooter">
        <span className="composePageSpace" />
        <Btn
          id="favOrderSave"
          primary
          disabled={!editing || !steps}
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
  const dismiss = useCallback(() => ctl.back(), [ctl]);
  const folder = ctl.folders().at(-1);
  return (
    <ComposeShell
      pttchrome={pttchrome}
      source="favOrder"
      label={i18n("favOrder_page")}
      title={folder ?? i18n("favOrder_page")}
      status={ctl.dirty() ? i18n("favOrder_untouched") : ""}
      closeLabel={i18n("favOrder_close")}
      onClose={close}
      onDismiss={dismiss}
      back={
        folder != null && {
          label: i18n("favOrder_up"),
          disabled: state.phase !== "editing" || !!state.leaving,
          onClick: dismiss,
        }
      }
    >
      {state.items ? (
        <Editor key={ctl.visit} pttchrome={pttchrome} ctl={ctl} state={state} />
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
