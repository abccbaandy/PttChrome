import { ActionIcon, Anchor, Button, Group, Paper, Text } from "@mantine/core";
import { i18n } from "../js/i18n";
import { mergeRemovedRows } from "../js/removed_rows";
import "./ImageUpload.css";

const formatTime = (at) => {
  if (!at) return "";
  try {
    return new Date(at).toLocaleString();
  } catch (e) {
    return "";
  }
};

const HistoryItem = ({ item, onInsert, onCopy, onRemove }) => (
  <li className="ImageUploadPanel__Item nomouse_command">
    <img
      className="ImageUploadPanel__Thumb nomouse_command"
      src={item.url}
      alt={item.filename || ""}
      loading="lazy"
    />
    <div className="ImageUploadPanel__Meta nomouse_command">
      <Text size="xs" className="nomouse_command" lineClamp={1}>
        {item.filename || item.url}
      </Text>
      <Text size="xs" c="dimmed" className="nomouse_command">
        {formatTime(item.at)}
      </Text>
      <Group gap="xs" mt={4} className="nomouse_command">
        <Button
          size="compact-xs"
          className="ImageUploadPanel__Insert nomouse_command"
          onClick={() => onInsert(item.url)}
        >
          {i18n("imageUpload_insert")}
        </Button>
        <Button
          size="compact-xs"
          variant="light"
          className="ImageUploadPanel__Copy nomouse_command"
          onClick={() => onCopy(item.url)}
        >
          {i18n("imageUpload_copyUrl")}
        </Button>
        {item.deleteUrl && (
          <Anchor
            size="xs"
            className="nomouse_command"
            href={item.deleteUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            {i18n("imageUpload_deleteLink")}
          </Anchor>
        )}
        <Button
          size="compact-xs"
          variant="subtle"
          color="red"
          className="ImageUploadPanel__Remove nomouse_command"
          onClick={() => onRemove(item.url)}
        >
          {i18n("imageUpload_removeEntry")}
        </Button>
      </Group>
    </div>
  </li>
);

const UndoButton = ({ className, onClick }) => (
  <Button
    size="compact-xs"
    variant="light"
    className={className + " nomouse_command"}
    onClick={onClick}
  >
    {i18n("undo")}
  </Button>
);

// 剛移除的那一筆（js/removed_rows.js）：跟 HistoryItem 同樣三行，高度不變，下面的不會往上跳。
const RemovedItem = ({ item, onUndo }) => (
  <li className="ImageUploadPanel__Item ImageUploadPanel__Item--removed nomouse_command">
    <img
      className="ImageUploadPanel__Thumb nomouse_command"
      src={item.url}
      alt=""
      loading="lazy"
    />
    <div className="ImageUploadPanel__Meta nomouse_command">
      <Text size="xs" c="dimmed" className="nomouse_command" lineClamp={1}>
        {i18n("removedRow").replace("{title}", () => item.filename || item.url)}
      </Text>
      <Text size="xs" c="dimmed" className="nomouse_command">
        {formatTime(item.at)}
      </Text>
      <Group gap="xs" mt={4} className="nomouse_command">
        <UndoButton className="ImageUploadPanel__UndoRemove" onClick={onUndo} />
      </Group>
    </div>
  </li>
);

// 上傳紀錄的浮動面板：挑一張舊圖再插入推文／內文，不必重傳。
//
// **不是 modal**（終端機要能繼續收鍵盤），所以每個可點元素都掛 nomouse_command，
// 且 pttchrome.jsx 的 mouse_* 入口會先問 isUploadLayerTarget 整條讓開——少了那條，
// 點「插入」會順便在 PTT 上送出一次滑鼠動作、面板內滾動會變成 PTT 翻頁。
export const ImageUploadPanel = ({
  history = [],
  removed = [],
  cleared = [],
  onInsert,
  onCopy,
  onRemove,
  onClear,
  onClose,
  onUndoRemove,
  onUndoClear,
}) => {
  const rows = mergeRemovedRows(
    history,
    removed,
    (it) => it.url,
    (it) => it.at || 0,
  );
  return (
    <Paper
      shadow="md"
      p="sm"
      withBorder
      className="ImageUploadPanel nomouse_command"
    >
      <Group justify="space-between" mb="xs" className="nomouse_command">
        <Text fw={700} size="sm" className="nomouse_command">
          {i18n("imageUpload_historyTitle")}
        </Text>
        <Group gap="xs" className="nomouse_command">
          <Button
            size="compact-xs"
            variant="subtle"
            color="red"
            className="ImageUploadPanel__Clear nomouse_command"
            disabled={!history.length}
            onClick={onClear}
          >
            {i18n("imageUpload_clearAll")}
          </Button>
          <ActionIcon
            size="sm"
            variant="subtle"
            className="nomouse_command"
            aria-label={i18n("imageUpload_close")}
            onClick={onClose}
          >
            ✕
          </ActionIcon>
        </Group>
      </Group>
      {cleared.map((c) => (
        <Group
          key={c.key}
          gap="xs"
          className="ImageUploadPanel__Cleared nomouse_command"
        >
          <Text size="sm" c="dimmed" className="nomouse_command">
            {i18n("imageUpload_cleared").replace("{n}", () => c.item.length)}
          </Text>
          <UndoButton
            className="ImageUploadPanel__UndoClear"
            onClick={onUndoClear}
          />
        </Group>
      ))}
      {rows.length === 0 ? (
        cleared.length === 0 && (
          <Text size="sm" c="dimmed" className="nomouse_command">
            {i18n("imageUpload_historyEmpty")}
          </Text>
        )
      ) : (
        <div className="ImageUploadPanel__Scroll nomouse_command">
          {/* 捲動用原生 overflow 而不是 Mantine ScrollArea：這裡只是一段清單，
            換成 ScrollArea 換不到任何行為。
            面板內滾動不會變成 PTT 翻頁——pttchrome 的 mouse_scroll 會先讓開。 */}
          <ul className="ImageUploadPanel__List nomouse_command">
            {rows.map(({ key, item, removed: gone }) =>
              gone ? (
                <RemovedItem
                  key={key}
                  item={item}
                  onUndo={() => onUndoRemove(item.url)}
                />
              ) : (
                <HistoryItem
                  key={key}
                  item={item}
                  onInsert={onInsert}
                  onCopy={onCopy}
                  onRemove={onRemove}
                />
              ),
            )}
          </ul>
        </div>
      )}
    </Paper>
  );
};

export default ImageUploadPanel;
