import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconMailSearch, IconPencil, IconX } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import "./MailThread.css";

// 「跟某個人的信」頁（js/mail_thread.js）：往來的信排成一串，對方在左、自己在右。全螢幕、恆為暗色。
// 規則同 OfflineArticles：開著＝modal、系統返回與 Esc＝關掉。
export const MAIL_THREAD_Z_INDEX = 3110; // 高於登出確認（3100）、低於離線文章（3140）

const MODAL_SOURCE = "mailThread";

const two = (n) => String(n).padStart(2, "0");
const whenOf = ({ at, dayOnly }) => {
  const d = new Date(at);
  const day = `${d.getMonth() + 1}/${d.getDate()}`;
  return dayOnly ? day : `${day} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

const Mail = ({ item, onOpen }) => (
  <li
    className={"mailThreadItem" + (item.mine ? " mailThreadMine" : "")}
    data-mail-thread={item.mine ? "mine" : "theirs"}
  >
    <div className="mailThreadMeta">
      <span>{item.title}</span>
      <time>{whenOf(item)}</time>
    </div>
    {item.text === null ? (
      <button
        type="button"
        className="mailThreadUnread pttRipple"
        onClick={() => onOpen(item.key)}
      >
        {i18n("mailThread_unopened")}
      </button>
    ) : (
      <div className="mailThreadText">{item.text}</div>
    )}
  </li>
);

const Page = ({ pttchrome, ctl, who, items }) => {
  const pageRef = useRef(null);
  const listRef = useRef(null);
  const close = useCallback(() => ctl.close(), [ctl]);

  useEffect(() => {
    pttchrome.setModalOpen(MODAL_SOURCE, true);
    return () => pttchrome.setModalOpen(MODAL_SOURCE, false);
  }, [pttchrome]);
  useEffect(() => pttchrome.registerSheetDismiss(close), [pttchrome, close]);
  useEffect(() => {
    pageRef.current.focus({ preventScroll: true });
    listRef.current.scrollTop = listRef.current.scrollHeight; // 最新的在最下面
  }, []);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);

  const title = i18n("mailThread_title").replace("#who#", () => who);
  return createPortal(
    <div
      className="nomouse_command mailThread"
      data-key="__mailThread"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{ zIndex: MAIL_THREAD_Z_INDEX }}
      ref={pageRef}
      tabIndex={-1}
    >
      <div className="mailThreadHeader">
        <span className="mailThreadTitle">{title}</span>
        <button
          type="button"
          className="mailThreadClose pttRipple"
          data-key="__mailThreadClose"
          aria-label={i18n("saved_readerClose")}
          title={i18n("saved_readerClose")}
          onClick={close}
        >
          <IconX size={22} stroke={2} aria-hidden="true" />
        </button>
      </div>
      <div className="mailThreadScroll" ref={listRef}>
        <p className="mailThreadNote">{i18n("mailThread_note")}</p>
        <ol className="mailThreadList">
          {items.map((item) => (
            <Mail
              key={item.key}
              item={item}
              onOpen={(key) => ctl.openMail(key)}
            />
          ))}
        </ol>
      </div>
      <div className="mailThreadActions">
        <button
          type="button"
          className="pttRipple"
          data-key="__mailThreadFind"
          onClick={() => ctl.find()}
        >
          <IconMailSearch size={20} stroke={1.8} aria-hidden="true" />
          {i18n("mailThread_find")}
        </button>
        {pttchrome.composePage?.available?.() && (
          <button
            type="button"
            className="pttRipple mailThreadWrite"
            data-key="__mailThreadWrite"
            onClick={() => ctl.write()}
          >
            <IconPencil size={20} stroke={1.8} aria-hidden="true" />
            {i18n("compose_newMail")}
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
};

export const MailThread = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.mailThread;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));
  useEffect(() => (ctl ? ctl.onChange(setState) : undefined), [ctl]);
  if (!state || !state.open) return null;
  return (
    <Page
      pttchrome={pttchrome}
      ctl={ctl}
      who={state.who}
      items={state.items}
    />
  );
};

export default MailThread;
