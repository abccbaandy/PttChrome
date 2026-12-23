import { useEffect, useState } from "react";
import { i18n } from "../../js/i18n";
import { BLACKLIST_UNDO_ID } from "../../js/blacklist_undo";
import "./BlacklistUndo.css";

// 加入黑名單、取消關注後的「復原」小卡（邏輯與計時在 js/blacklist_undo.js，這裡照畫）。
// 不是 modal：不搶 #t 焦點、不擋打字（事件規則同 WhatsNewCard）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

const TEXT = {
  blacklist: { title: "blacklistUndo_author", hint: "blacklistUndo_hint" },
  titleBlacklist: { title: "blacklistUndo_title", hint: null },
  // 關注名單只有「取消」會跳卡（加關注沒有東西會不見）。
  followList: { title: "blacklistUndo_unfollowAuthor", hint: null },
  followTitleList: { title: "blacklistUndo_unfollowTitle", hint: null },
};

export const BlacklistUndoCard = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.blacklistUndo;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));

  useEffect(() => {
    if (!ctl) return undefined;
    setState(ctl.state);
    return ctl.onChange(setState);
  }, [ctl]);

  if (!state) return null;
  const text = TEXT[state.prefKey];
  return (
    <div
      id={BLACKLIST_UNDO_ID}
      className="blacklistUndo nomouse_command"
      role="status"
      onMouseDown={keepFocus}
      onMouseUp={swallow}
      onClick={swallow}
      onContextMenu={swallow}
    >
      <div className="blacklistUndoText">
        <div className="blacklistUndoTitle">
          {i18n(text.title).replace("{name}", () => state.entry)}
        </div>
        {text.hint && (
          <div className="blacklistUndoHint">{i18n(text.hint)}</div>
        )}
      </div>
      <button
        type="button"
        className="blacklistUndoButton nomouse_command"
        onMouseDown={keepFocus}
        onClick={(e) => {
          e.stopPropagation();
          ctl.undo();
        }}
      >
        {i18n("undo")}
      </button>
      <button
        type="button"
        className="blacklistUndoClose nomouse_command"
        aria-label={i18n("blacklistUndo_close")}
        onMouseDown={keepFocus}
        onClick={(e) => {
          e.stopPropagation();
          ctl.dismiss();
        }}
      >
        ✕
      </button>
    </div>
  );
};

export default BlacklistUndoCard;
