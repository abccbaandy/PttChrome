import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconX } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { filterOfflineArticles } from "../../js/offline_articles";
import "./OfflineArticles.css";

// 「離線文章」清單頁（js/offline_articles.js）：連不上時也能找存過的文章來讀。全螢幕、恆為暗色。
// 規則同 ComposePage：開著＝modal、系統返回與 Esc＝關掉。點一篇疊唯讀頁（SavedReaderOverlay）在上面。
export const OFFLINE_ARTICLES_Z_INDEX = 3140; // 低於唯讀頁（3150）、高於登出確認（3100）

const MODAL_SOURCE = "offlineArticles";

const dayOf = (at) => {
  const d = new Date(at);
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear()
    ? md
    : `${d.getFullYear()}/${md}`;
};

const Page = ({ pttchrome, ctl, items }) => {
  const [query, setQuery] = useState("");
  const pageRef = useRef(null);
  const close = useCallback(() => ctl.close(), [ctl]);

  useEffect(() => {
    pttchrome.setModalOpen(MODAL_SOURCE, true);
    return () => pttchrome.setModalOpen(MODAL_SOURCE, false);
  }, [pttchrome]);
  useEffect(() => pttchrome.registerSheetDismiss(close), [pttchrome, close]);

  // 焦點移進來：不放進搜尋框（手機會跳出鍵盤蓋住清單）。
  useEffect(() => pageRef.current.focus({ preventScroll: true }), []);

  // 唯讀頁疊在上面時 Esc 是它的（iframe 裡按的，走 postMessage），焦點還在這裡時也先關它。
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      const saved = pttchrome.savedArticles;
      if (saved && saved.reader) saved.closeReader();
      else close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pttchrome, close]);

  const shown = items ? filterOfflineArticles(items, query) : null;
  return createPortal(
    <div
      className="nomouse_command offlineArticles"
      data-key="__offlineArticles"
      role="dialog"
      aria-modal="true"
      aria-label={i18n("saved_section")}
      style={{ zIndex: OFFLINE_ARTICLES_Z_INDEX }}
      ref={pageRef}
      tabIndex={-1}
    >
      <div className="offlineArticlesHeader">
        <span className="offlineArticlesTitle">{i18n("saved_section")}</span>
        <button
          type="button"
          className="offlineArticlesClose pttRipple"
          data-key="__offlineArticlesClose"
          aria-label={i18n("saved_readerClose")}
          title={i18n("saved_readerClose")}
          onClick={close}
        >
          <IconX size={22} stroke={2} aria-hidden="true" />
        </button>
      </div>
      <input
        type="search"
        className="offlineArticlesSearch"
        name="offline_search"
        placeholder={i18n("offline_search")}
        aria-label={i18n("offline_search")}
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="offlineArticlesList">
        {shown &&
          shown.map((e) => (
            <button
              key={e.key}
              type="button"
              className="offlineArticlesRow pttRipple"
              data-offline-article={e.key}
              onClick={() => ctl.read(e)}
            >
              <span className="offlineArticlesRowTitle">
                {e.title || "#" + e.aid}
              </span>
              <span className="offlineArticlesRowMeta">
                {[e.board, e.author, dayOf(e.savedAt)]
                  .filter(Boolean)
                  .join("　")}
              </span>
            </button>
          ))}
        {shown && !shown.length && (
          <p className="offlineArticlesEmpty" role="status">
            {i18n(query.trim() ? "offline_noMatch" : "offline_empty")}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
};

export const OfflineArticles = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.offlineArticles;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));
  useEffect(() => (ctl ? ctl.onChange(setState) : undefined), [ctl]);
  if (!state || !state.open) return null;
  return <Page pttchrome={pttchrome} ctl={ctl} items={state.items} />;
};

export default OfflineArticles;
