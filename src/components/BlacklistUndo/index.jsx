import { useEffect, useState } from "react";
import { i18n } from "../../js/i18n";
import { BLACKLIST_UNDO_ID } from "../../js/blacklist_undo";
import UndoCard from "../UndoCard";

// 加入黑名單、取消關注後的「復原」小卡（邏輯與計時在 js/blacklist_undo.js，這裡照畫）。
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
    <UndoCard
      id={BLACKLIST_UNDO_ID}
      title={i18n(text.title).replace("{name}", () => state.entry)}
      hint={text.hint && i18n(text.hint)}
      onUndo={() => ctl.undo()}
      onClose={() => ctl.dismiss()}
    />
  );
};

export default BlacklistUndoCard;
