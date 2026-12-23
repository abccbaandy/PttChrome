import { useEffect, useState } from "react";
import { i18n } from "../../js/i18n";
import { UNDO_MS } from "../../js/blacklist_undo";
import UndoCard from "../UndoCard";

// 清空水球收件匣後的「復原」小卡（邏輯與計時在 js/message_inbox.js，這裡照畫）。
export const InboxClearUndo = ({ pttchrome }) => {
  const inbox = pttchrome && pttchrome.messageInbox;
  const [count, setCount] = useState(() => (inbox ? inbox.state.cleared : 0));

  useEffect(() => {
    if (!inbox) return undefined;
    return inbox.onChange((s) => setCount(s.cleared));
  }, [inbox]);

  if (!count) return null;
  return (
    <UndoCard
      id="inboxClearUndo"
      title={i18n("inbox_cleared").replace("{count}", String(count))}
      hint={i18n("inbox_cleared_hint").replace(
        "{seconds}",
        String(UNDO_MS / 1000),
      )}
      onUndo={() => inbox.undoClear()}
      onClose={() => inbox.dismissCleared()}
    />
  );
};

export default InboxClearUndo;
