import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconTrash, IconX } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import {
  bodyStats,
  draftIsEmpty,
  COMPOSE_DRAFTS_LIMIT,
} from "../../js/compose_drafts";
import { shortenedPostType } from "../../js/compose_post";
import { isQuoted } from "../../js/compose_reply";
import { stripNonBig5 } from "../../js/long_push";
import { ComposePreview } from "./ComposePreview";
import "./ComposePage.css";

// 「寫文章」頁（js/compose_page.js、docs/compose-page.md）：全螢幕、恆為暗色，狀態只從
// pttchrome.composePage.onChange 來。規則同 SelectTextPage：開著＝modal（App.setModalOpen
// 具名來源，終端機鍵盤／滑鼠入口讓位）、系統返回＝關掉（registerSheetDismiss）。
export const COMPOSE_PAGE_Z_INDEX = 3200; // 高於 MobileSheet（3000）與登出確認（3100）

const MODAL_SOURCE = "composePage";
const COPIED_MS = 1500;

const fill = (id, map) =>
  i18n(id).replace(/#(\w+)#/g, (m, k) => (k in map ? String(map[k]) : m));

const pad = (n) => String(n).padStart(2, "0");
const clock = (at) => {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dayClock = (at) => {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${clock(at)}`;
};

const SAVE_TEXT = {
  ok: "compose_saved",
  full: "compose_saveFull",
  failed: "compose_saveFailed",
};
const saveText = (save) =>
  fill(SAVE_TEXT[save.result], {
    time: clock(save.at),
    limit: COMPOSE_DRAFTS_LIMIT,
  });

const DraftList = ({ ctl, state }) => (
  <div className="composePageBody composePageList">
    {state.replyTo && (
      <button
        type="button"
        className="composePageBtn composePagePrimary pttRipple"
        data-key="__composeReply"
        onClick={() => ctl.startReply()}
      >
        {fill(state.replyTo.mail ? "compose_replyMail" : "compose_reply", {
          title: state.replyTo.title,
        })}
      </button>
    )}
    <button
      type="button"
      className={
        "composePageBtn pttRipple" +
        (state.replyTo ? "" : " composePagePrimary")
      }
      data-key="__composeNew"
      onClick={() => ctl.startNew()}
    >
      {i18n("compose_new")}
    </button>
    <button
      type="button"
      className="composePageBtn pttRipple"
      data-key="__composeNewMail"
      onClick={() => ctl.startNewMail("")}
    >
      {i18n("compose_newMail")}
    </button>
    {state.removed && (
      <div className="composePageNote" role="status">
        <span>{i18n("compose_removed")}</span>
        <button
          type="button"
          className="composePageLink"
          data-key="__composeUndoRemove"
          onClick={() => ctl.undoRemove()}
        >
          {i18n("compose_undo")}
        </button>
      </div>
    )}
    {!state.drafts.length && (
      <div className="composePageNote">{i18n("compose_noDrafts")}</div>
    )}
    {state.drafts.map((d) => (
      <div className="composePageItem" key={d.id}>
        <button
          type="button"
          className="composePageItemOpen pttRipple"
          data-compose-draft={d.id}
          onClick={() => ctl.openDraft(d.id)}
        >
          <span className="composePageItemTitle">
            {(d.kind ? `[${d.kind}] ` : "") +
              (d.title.trim() || d.body.trim().split(/\r?\n/)[0])}
          </span>
          <span className="composePageItemMeta">
            {[
              d.mail
                ? d.mail.to
                  ? fill("compose_mailTo", { to: d.mail.to })
                  : i18n("compose_mailNoTo")
                : d.board,
              dayClock(d.at),
              d.postedAt
                ? i18n(d.mail ? "compose_mailedTag" : "compose_postedTag")
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </button>
        <button
          type="button"
          className="composePageIcon pttRipple"
          aria-label={i18n("compose_remove")}
          title={i18n("compose_remove")}
          onClick={() => ctl.remove(d.id)}
        >
          <IconTrash size={18} stroke={1.75} aria-hidden="true" />
        </button>
      </div>
    ))}
  </div>
);

// 發文走到哪：確認 → 進度 → 結果。
const PostPanel = ({ ctl, draft, post }) => (
  <div
    className="composePagePost"
    data-post-phase={post.phase}
    role={post.phase === "failed" ? "alert" : "status"}
  >
    {post.phase === "confirm" ? (
      <>
        <span>
          {fill(draft.mail ? "compose_confirmMail" : "compose_confirm", {
            to: draft.mail ? draft.mail.to : "",
            board: draft.board.trim(),
            title: (draft.kind ? `[${draft.kind}] ` : "") + draft.title.trim(),
          })}
          {shortenedPostType(draft.kind) && (
            <span className="composePagePostNote">
              {fill("compose_confirmKind", {
                kind: shortenedPostType(draft.kind),
              })}
            </span>
          )}
        </span>
        <span className="composePagePostActions">
          <button
            type="button"
            className="composePageBtn pttRipple"
            data-key="__composePostNo"
            onClick={() => ctl.cancelPost()}
          >
            {i18n("compose_confirmNo")}
          </button>
          <button
            type="button"
            className="composePageBtn composePagePrimary pttRipple"
            data-key="__composePostYes"
            onClick={() => ctl.confirmPost()}
          >
            {i18n(draft.mail ? "compose_confirmMailYes" : "compose_confirmYes")}
          </button>
        </span>
      </>
    ) : (
      <span>
        {post.message}
        {post.note && <span className="composePagePostNote">{post.note}</span>}
      </span>
    )}
  </div>
);

const Editor = ({ pttchrome, ctl, state }) => {
  const { draft, save, post } = state;
  const running = !!post && post.phase === "running";
  const firstRef = useRef(null);
  const bodyRef = useRef(null);
  // 使用者把游標放進內文過沒有：沒有的話瀏覽器給的位置沒有意義，圖片接在最後面。
  const caretPlacedRef = useRef(false);
  const caretRef = useRef(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState(false);
  const mobile = !!pttchrome.mobile;
  // 回文、回信：看板（收信人）與標題由那一篇決定（PTT 自己帶）。新的信都自己填。
  const freshMail = !!draft.mail && !!draft.mail.fresh;
  const reply = draft.reply || (freshMail ? null : draft.mail);

  // 剛開這一篇：電腦直接游標就位（回文＝引言後面；看板還沒填就停在看板，否則標題）。手機不搶，鍵盤會蓋掉半頁。
  useEffect(() => {
    caretPlacedRef.current = false;
    setPreview(false);
    if (mobile) return;
    if (reply && bodyRef.current) {
      const el = bodyRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    } else if (firstRef.current) firstRef.current.focus();
  }, [draft.id, mobile]);

  // 圖片：上傳完的網址插在內文游標處，一張一行（文章裡圖片網址自成一行才好讀）。走
  // image_upload_controller 的插入目標；key＝這一篇，上傳到一半換篇就不會插錯（那時改複製）。
  // 送出途中內文鎖住 ⇒ 不當目標。
  const imageUpload = pttchrome.imageUpload;
  const uploadEnabled = !!(imageUpload && imageUpload.enabled());
  useEffect(() => {
    if (!uploadEnabled || running) return undefined;
    const target = {
      key: "compose:" + draft.id,
      insert: (text) => {
        const el = bodyRef.current;
        const body = ctl.state.draft.body;
        const at =
          caretPlacedRef.current && el ? el.selectionStart : body.length;
        const to = caretPlacedRef.current && el ? el.selectionEnd : body.length;
        const before = body.slice(0, at);
        const after = body.slice(to);
        const chunk =
          (before && !before.endsWith("\n") ? "\n" : "") +
          text.split(" ").join("\n") +
          (after.startsWith("\n") ? "" : "\n");
        caretPlacedRef.current = true;
        caretRef.current = before.length + chunk.length;
        ctl.edit({ body: before + chunk + after });
      },
    };
    imageUpload.setInsertTarget(target);
    return () => imageUpload.clearInsertTarget(target);
  }, [uploadEnabled, running, imageUpload, ctl, draft.id]);
  // 等這次 commit 完才移游標，否則會被 re-render 蓋掉。
  useEffect(() => {
    const caret = caretRef.current;
    if (caret == null) return;
    caretRef.current = null;
    if (bodyRef.current) bodyRef.current.setSelectionRange(caret, caret);
  }, [draft.body]);
  const onPaste = (e) => {
    if (uploadEnabled && !running) imageUpload.tryClipboardImage(e);
  };

  const stats = useMemo(() => bodyStats(draft.body), [draft.body]);
  const dropped = useMemo(
    () =>
      Array.from(new Set(stripNonBig5(draft.title + draft.body).dropped))
        .filter((c) => c.trim())
        .join(" "),
    [draft.title, draft.body],
  );
  const field = (key) => ({
    name: "compose_" + key,
    value: draft[key],
    readOnly: running || (!!reply && key !== "body"),
    onChange: (e) => ctl.edit({ [key]: e.target.value }),
  });
  const onCopy = () => {
    Promise.resolve(pttchrome.doCopy(draft.body)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_MS);
    });
  };
  const focusBoard = draft.mail ? !draft.mail.to : !draft.board;
  // 看板填好之後不可以把焦點搬走 ⇒ 只在換一篇的時候決定（上面的 effect 只看 draft.id）。
  return (
    <>
      <div className="composePageBody composePageEditor">
        <div className="composePageFields">
          {draft.mail ? (
            <label className="composePageField" data-field="to">
              <span>{i18n("compose_to")}</span>
              <input
                ref={freshMail && focusBoard ? firstRef : null}
                name="compose_to"
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                placeholder={i18n("compose_toHint")}
                value={draft.mail.to}
                readOnly={running || !freshMail}
                onChange={(e) => ctl.editTo(e.target.value)}
              />
            </label>
          ) : (
            <label className="composePageField" data-field="board">
              <span>{i18n("compose_board")}</span>
              <input
                ref={focusBoard ? firstRef : null}
                autoCapitalize="none"
                autoComplete="off"
                spellCheck={false}
                {...field("board")}
              />
            </label>
          )}
          {!reply && !draft.mail && (
            <label className="composePageField" data-field="kind">
              <span>{i18n("compose_kind")}</span>
              <input
                autoComplete="off"
                placeholder={i18n("compose_kindHint")}
                {...field("kind")}
              />
            </label>
          )}
          <label className="composePageField" data-field="title">
            <span>{i18n("compose_title")}</span>
            <input
              ref={focusBoard ? null : firstRef}
              autoComplete="off"
              {...field("title")}
            />
          </label>
        </div>
        {preview && <ComposePreview draft={draft} />}
        {/* 預覽時只藏起來：游標位置與復原紀錄都在這個節點上。 */}
        <textarea
          ref={bodyRef}
          hidden={preview}
          onFocus={() => {
            caretPlacedRef.current = true;
          }}
          onPaste={onPaste}
          className="composePageText"
          aria-label={i18n("compose_body")}
          placeholder={i18n("compose_bodyHint")}
          {...field("body")}
        />
        <div className="composePageStats">
          {uploadEnabled && (
            <button
              type="button"
              className="composePageBtn composePageImage pttRipple"
              data-key="__composeImage"
              disabled={running}
              onClick={() => imageUpload.openFilePicker()}
            >
              {i18n("compose_image")}
            </button>
          )}
          <button
            type="button"
            className="composePageBtn composePageImage pttRipple"
            data-key="__composePreviewToggle"
            aria-pressed={preview}
            onClick={() => setPreview((v) => !v)}
          >
            {i18n(preview ? "compose_previewBack" : "compose_preview")}
          </button>
          {reply && reply.quote && (
            <button
              type="button"
              className="composePageBtn composePageImage pttRipple"
              data-key="__composeQuote"
              disabled={running}
              onClick={() => ctl.toggleQuote()}
            >
              {i18n(
                draft.body.split("\n").some(isQuoted)
                  ? "compose_quoteOff"
                  : "compose_quoteOn",
              )}
            </button>
          )}
          <span>
            {fill(stats.wide.length ? "compose_linesWide" : "compose_lines", {
              lines: stats.lines,
              wide: stats.wide.slice(0, 5).join("、"),
              count: stats.wide.length,
            })}
          </span>
          {dropped && (
            <span className="composePageWarn">
              {fill("compose_dropped", { chars: dropped })}
            </span>
          )}
        </div>
      </div>
      {save && save.result !== "ok" && (
        <div className="composePageWarn composePageSaveWarn" role="alert">
          {saveText(save)}
        </div>
      )}
      {post && <PostPanel ctl={ctl} draft={draft} post={post} />}
      <div className="composePageFooter">
        <button
          type="button"
          className="composePageBtn pttRipple"
          data-key="__composeDrafts"
          disabled={running}
          onClick={() => ctl.showList()}
        >
          {fill("compose_drafts", { count: state.drafts.length })}
        </button>
        <span className="composePageSpace" />
        <button
          type="button"
          className="composePageBtn pttRipple"
          data-key="__composeCopy"
          disabled={!draft.body.trim()}
          onClick={onCopy}
        >
          {i18n(copied ? "compose_copied" : "compose_copy")}
        </button>
        <button
          type="button"
          className="composePageBtn composePagePrimary pttRipple"
          data-key="__composePost"
          disabled={!!post && post.phase !== "failed"}
          onClick={() => ctl.askPost()}
        >
          {draft.mail
            ? draft.mail.to
              ? fill("compose_mailTo", { to: draft.mail.to })
              : i18n("compose_mailNoTo")
            : draft.board.trim()
              ? fill("compose_post", { board: draft.board.trim() })
              : i18n("compose_postNoBoard")}
        </button>
      </div>
    </>
  );
};

const Page = ({ pttchrome, ctl, state }) => {
  const close = useCallback(() => ctl.close(), [ctl]);
  const { draft, save } = state;

  useEffect(() => {
    pttchrome.setModalOpen(MODAL_SOURCE, true);
    return () => pttchrome.setModalOpen(MODAL_SOURCE, false);
  }, [pttchrome]);
  useEffect(() => pttchrome.registerSheetDismiss(close), [pttchrome, close]);
  useEffect(() => {
    const onKey = (e) => {
      // 組字中的 Esc 是取消組字。
      if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [close]);

  return createPortal(
    <div
      className="nomouse_command composePage"
      data-key="__composePage"
      role="dialog"
      aria-modal="true"
      aria-label={i18n("compose_page")}
      style={{ zIndex: COMPOSE_PAGE_Z_INDEX }}
    >
      <div className="composePageHeader">
        <span className="composePageTitle">
          {i18n(
            !draft || !draft.mail
              ? "compose_page"
              : draft.mail.fresh
                ? "compose_newMail"
                : "compose_mailPage",
          )}
        </span>
        <span className="composePageStatus" role="status">
          {draft && !draftIsEmpty(draft) && save && save.result === "ok"
            ? saveText(save)
            : i18n("compose_localOnly")}
        </span>
        <button
          type="button"
          className="composePageIcon pttRipple"
          data-key="__composeClose"
          aria-label={i18n("compose_close")}
          title={i18n("compose_close")}
          onClick={close}
        >
          <IconX size={22} stroke={2} aria-hidden="true" />
        </button>
      </div>
      {draft ? (
        <Editor pttchrome={pttchrome} ctl={ctl} state={state} />
      ) : (
        <DraftList ctl={ctl} state={state} />
      )}
    </div>,
    document.body,
  );
};

export const ComposePage = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.composePage;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));

  useEffect(() => {
    if (!ctl || typeof ctl.onChange !== "function") return undefined;
    return ctl.onChange((s) => setState(s));
  }, [ctl]);

  if (!state || !state.open) return null;
  return <Page pttchrome={pttchrome} ctl={ctl} state={state} />;
};

export default ComposePage;
