// 剛送出的留言下面的「修改這則留言」（標註在 js/just_pushed.js#applyJustSentEdit，docs/comment-edit.md）。
//
// 放在那一列自己的節點裡（不另外包一層：推文間距、合併塊的規則認的是頂層節點）。字畫在 ::before
// （main.css .justSentEdit 讀 data-label）⇒ 選取、複製、讀這一列 textContent 的人都拿不到它。
import { el } from "./dom";
import { i18n } from "../js/i18n";

export function buildJustSentEdit(floor, userid, onEdit) {
  const label = i18n("cmenu_editComment");
  const btn = el("button", {
    // 不寫 type="button"：消費端用 [type] 認 bbsrow（同 commentFilterSkip）。
    tabindex: "-1",
    class: "justSentEdit",
    "data-label": label,
    "aria-label": label,
  });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    if (onEdit) onEdit(floor, userid);
  });
  return btn;
}
