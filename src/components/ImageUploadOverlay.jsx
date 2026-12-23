import { Alert, Button, Group, Paper, Progress, Text } from "@mantine/core";
import { i18n } from "../js/i18n";
import { isUndelivered } from "../js/image_upload";
import "./ImageUpload.css";

// 失敗原因 → 文案。reason 可能是本地判斷的機器碼（type/size/network/timeout/busy），
// 也可能是 urusai 回來的 message 原文（未知碼一律原樣顯示，不吞掉伺服器說的話）。
export const uploadErrorText = (reason) => {
  const key = "imageUploadErr_" + String(reason || "");
  if (String(reason || "").indexOf("http_") === 0)
    return i18n("imageUploadErr_http") + " (" + reason + ")";
  const known = [
    "type",
    "size",
    "network",
    "timeout",
    "busy",
    "invalid_response",
  ];
  return known.indexOf(String(reason)) >= 0 ? i18n(key) : String(reason);
};

// 三種目的地（image_upload.js#decideInsertMode）：頁面上的輸入框（長推文）／終端機／剪貼簿；
// 其餘是沒送到的（isUndelivered）。
const INSERTED_TEXT = {
  target: "imageUpload_insertedTarget",
  send: "imageUpload_insertedSend",
  copyFailed: "imageUpload_copyFailed",
  offline: "imageUpload_offline",
  busy: "imageUpload_notInserted",
};
const insertedText = (mode) =>
  i18n(INSERTED_TEXT[mode] || "imageUpload_insertedClipboard");

const noticeColor = ({ type, mode }) =>
  type !== "success" ? "red" : isUndelivered(mode) ? "yellow" : "teal";

// 按卡片上的按鈕不搶焦點：手機軟鍵盤不收起來、長推文輸入框的游標還在。
// 只擋按鈕，網址文字照樣選得起來。
const keepFocus = (e) => {
  if (e.target.closest("button")) e.preventDefault();
};

const ResultCard = ({
  title,
  color,
  where,
  urls,
  failures,
  onRetry,
  onCopy,
  onOpenPanel,
  onClose,
}) => (
  <Alert
    color={color}
    className="ImageUploadCard ImageUploadCard--notice nomouse_command"
    withCloseButton
    onClose={onClose}
    onMouseDown={keepFocus}
    closeButtonLabel={i18n("imageUpload_close")}
    title={title}
  >
    {where && (
      <Text size="xs" className="nomouse_command">
        {where}
      </Text>
    )}
    {urls && urls.length > 0 && (
      <Text size="xs" className="ImageUploadCard__Urls nomouse_command">
        {urls.join(" ")}
      </Text>
    )}
    {failures && failures.length > 0 && (
      <ul className="ImageUploadCard__Failures nomouse_command">
        {failures.map((f, i) => (
          <li key={i} className="nomouse_command">
            {f.name ? f.name + "：" : ""}
            {uploadErrorText(f.reason)}
          </li>
        ))}
      </ul>
    )}
    {onRetry && (
      <Text size="xs" mt={4} className="ImageUploadCard__Hint nomouse_command">
        {i18n("imageUpload_retryHint")}
      </Text>
    )}
    <Group gap="xs" mt="xs" className="nomouse_command">
      {onRetry && (
        <Button
          size="compact-xs"
          color="red"
          className="ImageUploadCard__Retry nomouse_command"
          onClick={onRetry}
        >
          {i18n("imageUpload_retry")}
        </Button>
      )}
      {onCopy && (
        <Button
          size="compact-xs"
          className="ImageUploadCard__Copy nomouse_command"
          onClick={onCopy}
        >
          {i18n("imageUpload_copyAgain")}
        </Button>
      )}
      <Button
        size="compact-xs"
        variant="light"
        className="nomouse_command"
        onClick={onOpenPanel}
      >
        {i18n("imageUpload_openHistory")}
      </Button>
    </Group>
  </Alert>
);

const failedTitle = ({ urls, failures }) =>
  urls.length
    ? i18n("imageUpload_partial")
        .replace("{n}", () => String(urls.length))
        .replace("{m}", () => String(failures.length))
    : i18n("imageUpload_failed");

// 拖曳遮罩／上傳進度／結果提示。都是**非 modal** 浮層：終端機要能繼續打字，
// 而且插入動作本來就需要焦點留在終端機（見 docs/image-upload.md）。
// failed（不自動收）、進度、notice（6 秒）會同時在 ⇒ 疊成一欄，誰也不蓋住誰。
export const ImageUploadOverlay = ({
  dragging,
  uploading,
  notice,
  failed,
  onOpenPanel,
  onDismiss,
  onRetry,
  onDismissFailed,
  onCopyNotice,
  onCopyFailed,
}) => (
  <div className="nomouse_command">
    {dragging && (
      <div className="ImageUploadDropZone nomouse_command">
        <div className="ImageUploadDropZone__Box nomouse_command">
          <Text size="xl" fw={700} className="nomouse_command">
            {i18n("imageUpload_dropHint")}
          </Text>
          <Text size="sm" c="dimmed" className="nomouse_command">
            {i18n("imageUpload_dropSubHint")}
          </Text>
        </div>
      </div>
    )}
    {(failed || uploading || notice) && (
      <div className="ImageUploadStack nomouse_command">
        {failed && (
          <ResultCard
            title={failedTitle(failed)}
            color="red"
            where={failed.urls.length ? insertedText(failed.mode) : null}
            urls={failed.urls}
            failures={failed.failures}
            onRetry={failed.failures.some((f) => f.file) ? onRetry : null}
            onCopy={isUndelivered(failed.mode) ? onCopyFailed : null}
            onOpenPanel={onOpenPanel}
            onClose={onDismissFailed}
          />
        )}
        {uploading && (
          <Paper
            shadow="md"
            p="sm"
            withBorder
            className="ImageUploadCard nomouse_command"
          >
            <Text size="sm" className="nomouse_command">
              {i18n("imageUpload_uploading")} {uploading.index}/
              {uploading.total}
              {uploading.filename ? " — " + uploading.filename : ""}
            </Text>
            <Progress
              value={uploading.percent}
              size="sm"
              mt="xs"
              className="nomouse_command"
            />
          </Paper>
        )}
        {notice && (
          <ResultCard
            title={
              notice.type === "success"
                ? insertedText(notice.mode)
                : i18n("imageUpload_failed")
            }
            color={noticeColor(notice)}
            urls={notice.urls}
            failures={notice.failures}
            onCopy={isUndelivered(notice.mode) ? onCopyNotice : null}
            onOpenPanel={onOpenPanel}
            onClose={onDismiss}
          />
        )}
      </div>
    )}
  </div>
);

export default ImageUploadOverlay;
