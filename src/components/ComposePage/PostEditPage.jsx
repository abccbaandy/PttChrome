import { useCallback, useEffect, useRef, useState } from "react";
import { i18n } from "../../js/i18n";
import { BodyEditor, CopyBodyButton } from "./BodyEditor";
import { ComposeShell, fill } from "./ComposeShell";

// 「修改這篇」頁（js/post_edit.js、docs/post-edit.md）：外殼與內文欄跟「寫文章」頁共用，狀態只從
// pttchrome.postEdit.onChange 來。

const Lines = ({ lines, type }) =>
  lines.map((l, i) => (
    <div
      key={i}
      className={"postEditLine postEditLine--" + type}
      data-diff={type}
    >
      <span className="postEditSign">{type === "del" ? "－" : "＋"}</span>
      <span className="postEditText">
        {l || <i>{i18n("postEdit_blankLine")}</i>}
      </span>
    </div>
  ));

const Btn = ({ id, primary, onClick, children }) => (
  <button
    type="button"
    className={
      "composePageBtn pttRipple" + (primary ? " composePagePrimary" : "")
    }
    data-key={"__" + id}
    onClick={onClick}
  >
    {children}
  </button>
);

// 確認標題與哪幾行改了 → 進度 → 沒存成的原因；要關掉還沒存的也在這裡問。
const Panel = ({ ctl, state }) => {
  if (state.phase === "confirm")
    return (
      <div
        className="composePagePost postEditConfirm"
        data-post-phase="confirm"
        role="status"
      >
        <span>{i18n("postEdit_confirm")}</span>
        <div className="postEditDiff" tabIndex={0}>
          {state.retitle && (
            <div>
              <div className="postEditAt">{i18n("compose_title")}</div>
              <Lines lines={state.retitle.del} type="del" />
              <Lines lines={state.retitle.ins} type="ins" />
            </div>
          )}
          {state.changes.map((c) => (
            <div key={c.line}>
              <div className="postEditAt">
                {fill("postEdit_line", { n: c.line })}
              </div>
              <Lines lines={c.del} type="del" />
              <Lines lines={c.ins} type="ins" />
            </div>
          ))}
        </div>
        <span className="composePagePostActions">
          <Btn id="postEditNo" onClick={() => ctl.keepEditing()}>
            {i18n("postEdit_keep")}
          </Btn>
          <Btn id="postEditYes" primary onClick={() => ctl.confirmSave()}>
            {i18n("postEdit_yes")}
          </Btn>
        </span>
      </div>
    );
  if (state.phase === "saving")
    return (
      <div className="composePagePost" data-post-phase="running" role="status">
        {state.message}
      </div>
    );
  if (state.leaving) {
    const native = state.leaving === "native";
    return (
      <div className="composePagePost" data-post-phase="leaving" role="alert">
        <span>{i18n(native ? "postEdit_leaveNative" : "postEdit_leave")}</span>
        <span className="composePagePostActions">
          <Btn
            id="postEditDiscard"
            onClick={() => (native ? ctl.useNative() : ctl.close())}
          >
            {i18n(native ? "postEdit_discardNative" : "postEdit_discard")}
          </Btn>
          <Btn id="postEditStay" primary onClick={() => ctl.keepEditing()}>
            {i18n("postEdit_keep")}
          </Btn>
        </span>
      </div>
    );
  }
  if (state.error)
    return (
      <div className="composePagePost" data-post-phase="failed" role="alert">
        {state.error}
      </div>
    );
  return null;
};

const Editor = ({ pttchrome, ctl, state }) => {
  const bodyRef = useRef(null);
  const editing = state.phase === "editing";
  // 電腦直接游標就位；手機不搶，鍵盤會蓋掉半頁。
  useEffect(() => {
    if (pttchrome.mobile || !bodyRef.current) return;
    bodyRef.current.focus();
    bodyRef.current.setSelectionRange(0, 0);
  }, [pttchrome]);
  return (
    <>
      <div className="composePageBody composePageEditor">
        <div className="composePageFields">
          <label className="composePageField" data-field="board">
            <span>{i18n("compose_board")}</span>
            <input name="postEdit_board" value={state.board} readOnly />
          </label>
          <label className="composePageField" data-field="title">
            <span>{i18n("compose_title")}</span>
            <input
              name="postEdit_title"
              autoComplete="off"
              value={state.title}
              readOnly={!editing}
              onChange={(e) => ctl.editTitle(e.target.value)}
            />
          </label>
        </div>
        <div className="composePageNote postEditNote">
          <span>
            {i18n(state.tail ? "postEdit_noteTail" : "postEdit_note")}
            {state.parts.length > 1 && i18n("postEdit_noteLocked")}
          </span>
          {state.parts.length > 1 && (
            <button
              type="button"
              className="composePageLink pttRipple"
              data-key="__postEditNative"
              disabled={!editing}
              onClick={() => ctl.useNative()}
            >
              {i18n("postEdit_native")}
            </button>
          )}
        </div>
        <BodyEditor
          pttchrome={pttchrome}
          docKey="postEdit"
          bodyRef={bodyRef}
          name="postEdit_body"
          body={state.text}
          parts={state.parts}
          texts={state.texts}
          readOnly={!editing}
          checked={ctl.newText()}
          preview={{ title: state.title, body: state.text }}
          onBody={(text, i) => ctl.edit(text, i)}
        />
      </div>
      <Panel ctl={ctl} state={state} />
      <div className="composePageFooter">
        <span className="composePageSpace" />
        <CopyBodyButton pttchrome={pttchrome} body={state.text} />
        <button
          type="button"
          className="composePageBtn composePagePrimary pttRipple"
          data-key="__postEditSave"
          disabled={!editing}
          onClick={() => ctl.askSave()}
        >
          {i18n("postEdit_save")}
        </button>
      </div>
    </>
  );
};

const Page = ({ pttchrome, ctl, state }) => {
  const close = useCallback(() => ctl.close(), [ctl]);
  const opened = state.text !== undefined;
  return (
    <ComposeShell
      pttchrome={pttchrome}
      source="postEdit"
      label={i18n("postEdit_page")}
      title={i18n("postEdit_page")}
      status={opened ? i18n("postEdit_untouched") : ""}
      closeLabel={i18n("postEdit_close")}
      onClose={close}
    >
      {opened ? (
        <Editor pttchrome={pttchrome} ctl={ctl} state={state} />
      ) : (
        <div className="composePageBody composePageList">
          <div
            className="composePageNote"
            data-post-phase={state.phase}
            role={state.phase === "refused" ? "alert" : "status"}
          >
            {state.message}
          </div>
          {state.phase === "refused" && (
            <span className="postEditRefused">
              {state.native && (
                <Btn
                  id="postEditNative"
                  primary
                  onClick={() => ctl.useNative()}
                >
                  {i18n("postEdit_native")}
                </Btn>
              )}
              <Btn id="postEditClose" onClick={close}>
                {i18n("postEdit_close")}
              </Btn>
            </span>
          )}
        </div>
      )}
    </ComposeShell>
  );
};

export const PostEditPage = ({ pttchrome }) => {
  const ctl = pttchrome && pttchrome.postEdit;
  const [state, setState] = useState(() => (ctl ? ctl.state : null));

  useEffect(() => {
    if (!ctl || typeof ctl.onChange !== "function") return undefined;
    return ctl.onChange((s) => setState(s));
  }, [ctl]);

  return state ? <Page pttchrome={pttchrome} ctl={ctl} state={state} /> : null;
};

export default PostEditPage;
