import { useEffect } from "react";
import { createPortal } from "react-dom";
import { IconArrowLeft, IconX } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import "./ComposePage.css";

// 「寫文章」「修改這篇」兩頁的外殼：全螢幕、恆為暗色。規則同 SelectTextPage：開著＝modal
// （App.setModalOpen 具名來源 source，終端機鍵盤／滑鼠入口讓位）、系統返回與 Esc＝onClose
//（registerSheetDismiss）。頁面裡還有上一層的（整理我的最愛的目錄）：onDismiss ＝返回與 Esc 改做什麼，
// back ＝標題前面的返回鈕 { label, disabled, onClick }。
const COMPOSE_PAGE_Z_INDEX = 3200; // 高於 MobileSheet（3000）與登出確認（3100）

export const fill = (id, map) =>
  i18n(id).replace(/#(\w+)#/g, (m, k) => (k in map ? String(map[k]) : m));

export const ComposeShell = ({
  pttchrome,
  source,
  label,
  title,
  status,
  closeLabel,
  onClose,
  onDismiss = onClose,
  back,
  children,
}) => {
  useEffect(() => {
    pttchrome.setModalOpen(source, true);
    return () => pttchrome.setModalOpen(source, false);
  }, [pttchrome, source]);
  useEffect(
    () => pttchrome.registerSheetDismiss(onDismiss),
    [pttchrome, onDismiss],
  );
  useEffect(() => {
    const onKey = (e) => {
      // 組字中的 Esc 是取消組字。
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      onDismiss();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onDismiss]);

  return createPortal(
    <div
      className="nomouse_command composePage"
      data-key={"__" + source}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      style={{ zIndex: COMPOSE_PAGE_Z_INDEX }}
    >
      <div className="composePageHeader">
        {back && (
          <button
            type="button"
            className="composePageIcon composePageBack pttRipple"
            data-key="__composeBack"
            aria-label={back.label}
            title={back.label}
            disabled={back.disabled}
            onClick={back.onClick}
          >
            <IconArrowLeft size={22} stroke={2} aria-hidden="true" />
          </button>
        )}
        <span className="composePageTitle">{title}</span>
        <span className="composePageStatus" role="status">
          {status}
        </span>
        <button
          type="button"
          className="composePageIcon pttRipple"
          data-key="__composeClose"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={onClose}
        >
          <IconX size={22} stroke={2} aria-hidden="true" />
        </button>
      </div>
      {children}
    </div>,
    document.body,
  );
};

export default ComposeShell;
