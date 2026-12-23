import { i18n } from "../../js/i18n";
import "./UndoCard.css";

// 「復原」小卡的外殼（黑名單／關注、清空水球收件匣共用；計時與內容由各自的 js 管）。
// 不是 modal：不搶 #t 焦點、不擋打字（事件規則同 WhatsNewCard）。
const keepFocus = (e) => {
  e.preventDefault();
  e.stopPropagation();
};
const swallow = (e) => {
  e.stopPropagation();
};

export const UndoCard = ({ id, title, hint, onUndo, onClose }) => (
  <div
    id={id}
    className="undoCard nomouse_command"
    role="status"
    onMouseDown={keepFocus}
    onMouseUp={swallow}
    onClick={swallow}
    onContextMenu={swallow}
  >
    <div className="undoCardText">
      <div className="undoCardTitle">{title}</div>
      {hint && <div className="undoCardHint">{hint}</div>}
    </div>
    <button
      type="button"
      className="undoCardButton nomouse_command"
      onMouseDown={keepFocus}
      onClick={(e) => {
        e.stopPropagation();
        onUndo();
      }}
    >
      {i18n("undo")}
    </button>
    <button
      type="button"
      className="undoCardClose nomouse_command"
      aria-label={i18n("undoCard_close")}
      onMouseDown={keepFocus}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      ✕
    </button>
  </div>
);

// 右下角放復原卡的地方：好幾張同時在就上下排。
export const UndoCards = ({ children }) => (
  <div className="undoCards">{children}</div>
);

export default UndoCard;
