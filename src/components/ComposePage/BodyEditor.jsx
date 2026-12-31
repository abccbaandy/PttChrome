import { useEffect, useMemo, useRef, useState } from "react";
import { IconLock } from "@tabler/icons-react";
import { i18n } from "../../js/i18n";
import { bodyStats } from "../../js/compose_drafts";
import { stripNonBig5 } from "../../js/long_push";
import { ComposePreview } from "./ComposePreview";
import { fill } from "./ComposeShell";

// 「寫文章」「修改這篇」共用的內文欄：輸入框、插入圖片、預覽、行數與 PTT 顯示不出來的字。
// 「修改這篇」有鎖住的行時內文分成好幾段（js/post_edit_doc.js#splitBody），可以打字的一段一個輸入框。

const COPIED_MS = 1500;

export const CopyBodyButton = ({ pttchrome, body }) => {
  const [copied, setCopied] = useState(false);
  const onCopy = () => {
    Promise.resolve(pttchrome.doCopy(body)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_MS);
    });
  };
  return (
    <button
      type="button"
      className="composePageBtn pttRipple"
      data-key="__composeCopy"
      disabled={!body.trim()}
      onClick={onCopy}
    >
      {i18n(copied ? "compose_copied" : "compose_copy")}
    </button>
  );
};

const Locked = ({ lines }) => (
  <div
    className="postEditLocked"
    role="group"
    aria-label={i18n("postEdit_locked")}
  >
    <IconLock size={16} stroke={2} aria-hidden="true" />
    <div className="postEditLockedText">{lines.join("\n")}</div>
  </div>
);

const partHint = (part) =>
  i18n(
    part.lines.length === 1 && !part.lines[0]
      ? "postEdit_hintBlank"
      : "postEdit_hintAdd",
  );

const WHOLE = [{ locked: false, lines: [] }];

// docKey：正在寫哪一份（換一份就重來；也是上傳圖片的插入目標）。checked：要檢查 PTT 顯示不出來的字的文字。
// preview：預覽用的草稿。children：多出來的按鈕。parts、texts：分成幾段、每一段的字（body ＝接起來的整篇）；沒給就是
// 一整段。bodyRef ＝第一段的輸入框。onBody(字, 第幾段)。
export const BodyEditor = ({
  pttchrome,
  docKey,
  bodyRef,
  name,
  body,
  parts = WHOLE,
  texts = [body],
  readOnly,
  checked,
  preview,
  onBody,
  children,
}) => {
  const split = parts.length > 1;
  const last = parts.length - 1;
  const fieldsRef = useRef([]);
  // 使用者最後把游標放進哪一段：沒有放過（null）的話瀏覽器給的位置沒有意義，圖片接在最後面。
  const placedRef = useRef(null);
  const caretRef = useRef(null);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    placedRef.current = null;
    setPreviewing(false);
  }, [docKey]);

  // 圖片：上傳完的網址插在內文游標處，一張一行（文章裡圖片網址自成一行才好讀）。走
  // image_upload_controller 的插入目標；key＝這一份，上傳到一半換篇就不會插錯（那時改複製）。
  // 送出途中內文鎖住 ⇒ 不當目標。
  const imageUpload = pttchrome.imageUpload;
  const uploadEnabled = !!(imageUpload && imageUpload.enabled());
  const onBodyRef = useRef(onBody);
  useEffect(() => {
    onBodyRef.current = onBody;
  });
  useEffect(() => {
    if (!uploadEnabled || readOnly) return undefined;
    const target = {
      key: docKey,
      insert: (text) => {
        const placed = placedRef.current !== null;
        const at = placed ? placedRef.current : last;
        const el = fieldsRef.current[at];
        const now = el.value;
        const before = now.slice(0, placed ? el.selectionStart : now.length);
        const after = now.slice(placed ? el.selectionEnd : now.length);
        const chunk =
          (before && !before.endsWith("\n") ? "\n" : "") +
          text.split(" ").join("\n") +
          (after.startsWith("\n") ? "" : "\n");
        placedRef.current = at;
        caretRef.current = { at, pos: before.length + chunk.length };
        onBodyRef.current(before + chunk + after, at);
      },
    };
    imageUpload.setInsertTarget(target);
    return () => imageUpload.clearInsertTarget(target);
  }, [uploadEnabled, readOnly, imageUpload, docKey, last]);
  // 等這次 commit 完才移游標，否則會被 re-render 蓋掉。
  useEffect(() => {
    const caret = caretRef.current;
    if (caret == null) return;
    caretRef.current = null;
    const el = fieldsRef.current[caret.at];
    if (el) el.setSelectionRange(caret.pos, caret.pos);
  }, [body]);

  const stats = useMemo(() => bodyStats(body), [body]);
  const dropped = useMemo(
    () =>
      Array.from(new Set(stripNonBig5(checked).dropped))
        .filter((c) => c.trim())
        .join(" "),
    [checked],
  );
  const field = (part, i) => (
    <textarea
      key={i}
      ref={(el) => {
        fieldsRef.current[i] = el;
        if (i === 0) bodyRef.current = el;
      }}
      hidden={!split && previewing}
      name={name}
      value={texts[i]}
      rows={split ? texts[i].split("\n").length : undefined}
      readOnly={readOnly}
      onChange={(e) => onBody(e.target.value, i)}
      onFocus={() => {
        placedRef.current = i;
      }}
      onPaste={(e) => {
        if (uploadEnabled && !readOnly) imageUpload.tryClipboardImage(e);
      }}
      className="composePageText"
      aria-label={i18n("compose_body")}
      placeholder={split ? partHint(part) : i18n("compose_bodyHint")}
    />
  );
  return (
    <>
      {previewing && <ComposePreview draft={preview} />}
      {/* 預覽時只藏起來：游標位置與復原紀錄都在這些節點上。 */}
      {split ? (
        <div className="postEditParts" hidden={previewing}>
          {parts.map((part, i) =>
            part.locked ? (
              <Locked key={i} lines={part.lines} />
            ) : (
              field(part, i)
            ),
          )}
        </div>
      ) : (
        field(parts[0], 0)
      )}
      <div className="composePageStats">
        {uploadEnabled && (
          <button
            type="button"
            className="composePageBtn composePageImage pttRipple"
            data-key="__composeImage"
            disabled={readOnly}
            onClick={() => imageUpload.openFilePicker()}
          >
            {i18n("compose_image")}
          </button>
        )}
        <button
          type="button"
          className="composePageBtn composePageImage pttRipple"
          data-key="__composePreviewToggle"
          aria-pressed={previewing}
          onClick={() => setPreviewing((v) => !v)}
        >
          {i18n(previewing ? "compose_previewBack" : "compose_preview")}
        </button>
        {children}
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
    </>
  );
};

export default BodyEditor;
