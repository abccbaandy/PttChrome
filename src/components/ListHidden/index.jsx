import { useEffect, useState } from "react";
import { i18n } from "../../js/i18n";
import { LIST_HIDDEN_ID } from "../../js/list_hidden";
import "./ListHidden.css";

// 列表的文章全被黑名單藏起來時的說明（js/list_hidden.js）。滑鼠事件規則同 FollowOnly。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => e.stopPropagation();

export const ListHidden = ({ pttchrome, onOpenSetting }) => {
  const ctl = pttchrome && pttchrome.listHidden;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));

  useEffect(() => {
    if (!ctl || typeof ctl.onChange !== "function") return undefined;
    return ctl.onChange((s) => setState(s));
  }, [ctl]);

  if (!state || !state.visible) return null;
  return (
    <div
      id={LIST_HIDDEN_ID}
      className="nomouse_command listHiddenNote"
      role="status"
      style={{ left: state.left, top: state.top, width: state.width }}
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
    >
      <span>{i18n("listHidden_all")}</span>
      <button
        type="button"
        className="listHiddenSettings pttRipple"
        onClick={() => onOpenSetting("blacklist")}
      >
        {i18n("listHidden_settings")}
      </button>
    </div>
  );
};

export default ListHidden;
