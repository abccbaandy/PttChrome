import { useEffect, useMemo, useRef, useState } from "react";
import { i18n } from "../../js/i18n";
import { bodyStats } from "../../js/compose_drafts";
import { stripNonBig5 } from "../../js/long_push";
import { ComposePreview } from "./ComposePreview";
import { fill } from "./ComposeShell";

// 「寫文章」「修改這篇」共用的內文欄：輸入框、插入圖片、預覽、行數與 PTT 顯示不出來的字。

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

// docKey：正在寫哪一份（換一份就重來；也是上傳圖片的插入目標）。checked：要檢查 PTT 顯示不出來的字的文字。
// preview：預覽用的草稿。children：多出來的按鈕。
export const BodyEditor = ({
  pttchrome,
  docKey,
  bodyRef,
  name,
  body,
  readOnly,
  checked,
  preview,
  onBody,
  children,
}) => {
  // 使用者把游標放進內文過沒有：沒有的話瀏覽器給的位置沒有意義，圖片接在最後面。
  const caretPlacedRef = useRef(false);
  const caretRef = useRef(null);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => {
    caretPlacedRef.current = false;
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
        const el = bodyRef.current;
        const now = el.value;
        const placed = caretPlacedRef.current;
        const before = now.slice(0, placed ? el.selectionStart : now.length);
        const after = now.slice(placed ? el.selectionEnd : now.length);
        const chunk =
          (before && !before.endsWith("\n") ? "\n" : "") +
          text.split(" ").join("\n") +
          (after.startsWith("\n") ? "" : "\n");
        caretPlacedRef.current = true;
        caretRef.current = before.length + chunk.length;
        onBodyRef.current(before + chunk + after);
      },
    };
    imageUpload.setInsertTarget(target);
    return () => imageUpload.clearInsertTarget(target);
  }, [uploadEnabled, readOnly, imageUpload, docKey, bodyRef]);
  // 等這次 commit 完才移游標，否則會被 re-render 蓋掉。
  useEffect(() => {
    const caret = caretRef.current;
    if (caret == null) return;
    caretRef.current = null;
    if (bodyRef.current) bodyRef.current.setSelectionRange(caret, caret);
  }, [body, bodyRef]);

  const stats = useMemo(() => bodyStats(body), [body]);
  const dropped = useMemo(
    () =>
      Array.from(new Set(stripNonBig5(checked).dropped))
        .filter((c) => c.trim())
        .join(" "),
    [checked],
  );
  return (
    <>
      {previewing && <ComposePreview draft={preview} />}
      {/* 預覽時只藏起來：游標位置與復原紀錄都在這個節點上。 */}
      <textarea
        ref={bodyRef}
        hidden={previewing}
        name={name}
        value={body}
        readOnly={readOnly}
        onChange={(e) => onBody(e.target.value)}
        onFocus={() => {
          caretPlacedRef.current = true;
        }}
        onPaste={(e) => {
          if (uploadEnabled && !readOnly) imageUpload.tryClipboardImage(e);
        }}
        className="composePageText"
        aria-label={i18n("compose_body")}
        placeholder={i18n("compose_bodyHint")}
      />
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
