// 電腦版工具列收進「⋯」時的那幾顆按鈕（docs/desktop-toolbar.md「收進⋯」）。有哪些項目、按了做什麼
// 都來自 app.desktopToolbar（與右側直欄同一份 state.groups、同一個 run），這裡只把它們做成
// merge_buttons.js#createFloatingTools 面板裡的節點。
//
// 按鈕節點依 key 快取、每次只更新字：畫面每靜止一次就重算，節點換掉的話按到一半（mousedown 與
// mouseup 之間）的那一下就不算點擊。
import { i18n } from "../js/i18n";
import { dismissWatch } from "../js/desktop_toolbar";
import { toolbarItemTip } from "../components/DesktopToolbar/toolbar_items";
import { el } from "./dom";
import { restyle } from "./merge_buttons";

const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};

// run(key, sub)＝desktopToolbar.run；onChange＝「分享」換成三顆（或換回來）了，要重排；
// isInside(target)＝點在「⋯」裡面（點外面才收回三顆）。
export function createToolbarTools({ run, onChange, isInside }) {
  const cache = new Map();
  let expanded = null; // 展開中的項目 key（目前只有「分享」有 chips）
  let unwatch = null;

  // 回傳有沒有變。
  const expand = (key) => {
    if (expanded === key) return false;
    expanded = key;
    if (unwatch) unwatch();
    unwatch = key === null ? null : dismissWatch(isInside, collapse);
    return true;
  };
  const collapse = () => {
    if (expand(null)) onChange();
  };

  const cached = (id, make) => {
    if (!cache.has(id)) cache.set(id, make());
    return cache.get(id);
  };
  const button = (id, attr, value, border, onClick) =>
    cached(id, () => {
      const node = el("button", { type: "button", [attr]: value });
      restyle(node, "#495057", "2px solid " + border);
      node.addEventListener("click", onClick);
      return node;
    });
  const separator = (i) =>
    cached("sep:" + i, () => el("div", { class: "floatTools__sep" }));

  const itemNode = (it) => {
    const node = button(it.key, "data-toolbar-item", it.key, "#ced4da", (e) => {
      if (!node.hasAttribute("aria-haspopup")) return run(it.key);
      // 換成三顆不是「選完了」：不冒泡，面板才不會收起來。
      e.stopPropagation();
      if (expand(it.key)) onChange();
    });
    setText(node, i18n(it.shortKey));
    const tip = toolbarItemTip(it, i18n);
    node.title = tip;
    node.setAttribute("aria-label", tip);
    if (it.chips) node.setAttribute("aria-haspopup", "true");
    else node.removeAttribute("aria-haspopup");
    return node;
  };
  const chipNode = (it, c) => {
    const node = button(
      it.key + ":" + c.key,
      "data-toolbar-chip",
      c.key,
      "#4a8fe0",
      () => run(it.key, c.key),
    );
    setText(node, i18n(c.labelKey));
    node.title = toolbarItemTip(
      { ...it, detail: i18n(c.labelKey), shortcut: c.shortcut },
      i18n,
    );
    return node;
  };

  return {
    // 面板節點，**最靠近圓點的排最前面**（同 createFloatingTools.setTools 的慣例：往上展開時 CSS
    // 倒過來排）⇒ groups 由下往上取。below＝圓點原有的工具，隔一條細線接在它們外側。
    nodes(groups, below) {
      if (!groups.some((g) => g.some((it) => it.key === expanded && it.chips)))
        expand(null);
      const out = below.slice();
      for (let g = groups.length - 1; g >= 0; --g) {
        if (out.length) out.push(separator(g));
        for (let i = groups[g].length - 1; i >= 0; --i) {
          const it = groups[g][i];
          if (it.key === expanded)
            for (let c = it.chips.length - 1; c >= 0; --c)
              out.push(chipNode(it, it.chips[c]));
          else out.push(itemNode(it));
        }
      }
      return out;
    },
    collapse,
    destroy: () => expand(null),
  };
}
