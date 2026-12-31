import { useCallback, useEffect, useRef, useState } from "react";
import { IconTrash } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { draftIsEmpty, COMPOSE_DRAFTS_LIMIT } from "../../js/compose_drafts";
import { shortenedPostType } from "../../js/compose_post";
import { isQuoted } from "../../js/compose_reply";
import { BodyEditor, CopyBodyButton } from "./BodyEditor";
import { ComposeShell, fill } from "./ComposeShell";

// 「寫文章」頁（js/compose_page.js、docs/compose-page.md）：狀態只從 pttchrome.composePage.onChange 來。
// 外殼（全螢幕、modal、返回、Esc）在 ComposeShell，內文欄在 BodyEditor，跟「修改這篇」頁共用。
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
  const mobile = !!pttchrome.mobile;
  // 回文、回信：看板（收信人）與標題由那一篇決定（PTT 自己帶）。新的信都自己填。
  const freshMail = !!draft.mail && !!draft.mail.fresh;
  const reply = draft.reply || (freshMail ? null : draft.mail);

  // 剛開這一篇：電腦直接游標就位（回文＝引言後面；看板還沒填就停在看板，否則標題）。手機不搶，鍵盤會蓋掉半頁。
  useEffect(() => {
    if (mobile) return;
    if (reply && bodyRef.current) {
      const el = bodyRef.current;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
      el.scrollTop = el.scrollHeight;
    } else if (firstRef.current) firstRef.current.focus();
  }, [draft.id, mobile]);

  const field = (key) => ({
    name: "compose_" + key,
    value: draft[key],
    readOnly: running || (!!reply && key !== "body"),
    onChange: (e) => ctl.edit({ [key]: e.target.value }),
  });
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
        <BodyEditor
          pttchrome={pttchrome}
          docKey={"compose:" + draft.id}
          bodyRef={bodyRef}
          name="compose_body"
          body={draft.body}
          readOnly={running}
          checked={draft.title + draft.body}
          preview={draft}
          onBody={(body) => ctl.edit({ body })}
        >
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
        </BodyEditor>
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
        <CopyBodyButton pttchrome={pttchrome} body={draft.body} />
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

  return (
    <ComposeShell
      pttchrome={pttchrome}
      source="composePage"
      label={i18n("compose_page")}
      title={i18n(
        !draft || !draft.mail
          ? "compose_page"
          : draft.mail.fresh
            ? "compose_newMail"
            : "compose_mailPage",
      )}
      status={
        draft && !draftIsEmpty(draft) && save && save.result === "ok"
          ? saveText(save)
          : i18n("compose_localOnly")
      }
      closeLabel={i18n("compose_close")}
      onClose={close}
    >
      {draft ? (
        <Editor pttchrome={pttchrome} ctl={ctl} state={state} />
      ) : (
        <DraftList ctl={ctl} state={state} />
      )}
    </ComposeShell>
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
