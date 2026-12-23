import { useEffect, useRef, useState } from "react";
import { i18n } from "../../js/i18n";
import {
  DESKTOP_TOOLBAR_ID,
  dismissWatch,
  isDesktopToolbarTarget,
} from "../../js/desktop_toolbar";
import { ACTION_ICONS } from "../action_icons";
import { toolbarItemTip } from "./toolbar_items";
import "./DesktopToolbar.css";

// 電腦版工具列的右側直欄（mode wide／narrow；邏輯在 js/desktop_toolbar.js，設計見
// docs/desktop-toolbar.md）。狀態只從 pttchrome.desktopToolbar.onChange 來，這裡照畫。
//
// 事件規則同文章工具側欄：mousedown preventDefault（不搶 #t 焦點）、滑鼠事件 stopPropagation；
// 滾輪與滑鼠移動由 App._onUploadLayer 放過（它認 #desktopToolbar）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

export const DesktopToolbar = ({ pttchrome }) => {
  const toolbar = pttchrome && pttchrome.desktopToolbar;
  const [state, setState] = useState(() => (toolbar ? toolbar.state : null));
  // 提示框／小選單畫在清單外面（清單高度不夠時自己捲，放裡面會被裁掉）⇒ 記下按鈕的上緣。
  const [tip, setTip] = useState(null); // { key, top }
  const [menu, setMenu] = useState(null); // { key, top }
  const rootRef = useRef(null);

  useEffect(() => {
    if (!toolbar || typeof toolbar.onChange !== "function") return undefined;
    return toolbar.onChange((s) => setState(s));
  }, [toolbar]);

  const shown = !!state && (state.mode === "wide" || state.mode === "narrow");
  const items = shown ? state.groups.flat() : [];
  const menuItem = menu && items.find((it) => it.key === menu.key && it.chips);
  // 看的是「畫著沒有」：項目自己消失（斷線、瀏覽器上一頁）時選單跟著不見，不能還在等 Esc
  // 把它收掉（下一個 Esc 就送不到 PTT），也不能等項目回來又自己打開。
  const menuOpen = !!menuItem;
  useEffect(() => {
    if (!menuOpen) setMenu(null);
  }, [menuOpen]);
  useEffect(
    () =>
      menuOpen
        ? dismissWatch(isDesktopToolbarTarget, () => setMenu(null))
        : undefined,
    [menuOpen],
  );

  // 直欄佔掉視窗右邊多少：首頁儀表板據此縮窄內容（HomeDashboard.css .homeInner）。
  const inset = shown ? window.innerWidth - state.left : 0;
  useEffect(() => {
    const style = document.documentElement.style;
    if (inset) style.setProperty("--desktop-toolbar-inset", inset + "px");
    else style.removeProperty("--desktop-toolbar-inset");
    return () => style.removeProperty("--desktop-toolbar-inset");
  }, [inset]);
  useEffect(() => {
    if (!shown) setTip(null);
  }, [shown]);
  if (!shown) return null;

  const tipItem = !menuItem && tip && items.find((it) => it.key === tip.key);
  const anchorOf = (el, key) => ({
    key,
    top:
      el.getBoundingClientRect().top -
      rootRef.current.getBoundingClientRect().top,
  });

  return (
    <div
      id={DESKTOP_TOOLBAR_ID}
      ref={rootRef}
      className="desktopToolbar"
      data-mode={state.mode}
      style={{
        left: state.left,
        top: state.top,
        width: state.width,
        "--toolbar-top": state.top + "px",
      }}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      <div
        className="desktopToolbarList"
        role="toolbar"
        aria-orientation="vertical"
        aria-label={i18n("options_enableDesktopToolbar")}
        onScroll={() => {
          setTip(null);
          setMenu(null);
        }}
      >
        {state.groups.map((group) => (
          <div key={group[0].key} className="desktopToolbarGroup">
            {group.map((it) => {
              const Icon = ACTION_ICONS[it.action];
              return (
                <button
                  key={it.key}
                  type="button"
                  className="desktopToolbarItem"
                  data-toolbar-item={it.key}
                  aria-label={toolbarItemTip(it, i18n)}
                  {...(it.chips
                    ? {
                        "aria-haspopup": "menu",
                        "aria-expanded": menuItem === it,
                      }
                    : {})}
                  onMouseEnter={(e) =>
                    setTip(anchorOf(e.currentTarget, it.key))
                  }
                  onMouseLeave={() => setTip(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTip(null);
                    if (it.chips) {
                      setMenu(
                        menuItem === it
                          ? null
                          : anchorOf(e.currentTarget, it.key),
                      );
                      return;
                    }
                    setMenu(null);
                    toolbar.run(it.key);
                  }}
                >
                  <Icon size={18} stroke={1.75} aria-hidden="true" />
                  {state.mode === "wide" && (
                    <span className="desktopToolbarShort">
                      {i18n(it.shortKey)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {tipItem && (
        <div
          className="desktopToolbarTip"
          style={{ top: tip.top }}
          aria-hidden="true"
        >
          {toolbarItemTip(tipItem, i18n)}
        </div>
      )}
      {menuItem && (
        <div
          className="desktopToolbarMenu"
          role="menu"
          aria-label={toolbarItemTip(menuItem, i18n)}
          style={{ top: menu.top }}
        >
          {menuItem.chips.map((c) => (
            <button
              key={c.key}
              type="button"
              role="menuitem"
              className="desktopToolbarMenuItem"
              data-toolbar-chip={c.key}
              onClick={(e) => {
                e.stopPropagation();
                setMenu(null);
                toolbar.run(menuItem.key, c.key);
              }}
            >
              {i18n(c.labelKey)}
              {c.shortcut && (
                <span className="desktopToolbarShortcut">{c.shortcut}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default DesktopToolbar;
