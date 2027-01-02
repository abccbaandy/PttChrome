import { useEffect, useId, useMemo, useState } from "react";
import {
  Alert,
  Button,
  Group,
  Modal,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";
import { i18n } from "../../js/i18n";
import { stripNonBig5 } from "../../js/long_push";
import { EDIT_MAX_ROWS, editRows, tidyComment } from "../../js/comment_edit";
import MobileSheet from "../MobileSheet";

// 修改、刪除自己的留言（docs/comment-edit.md）。state 由 CommentEditSession 推上來：
//   opening 讀原文｜editing 使用者在改｜confirm 刪除前問一次｜sending／closing 送出與退回文章｜error 沒改成，字留在框裡給複製
const fill = (id, map) =>
  i18n(id).replace(/#(\w+)#/g, (all, k) => map[k] ?? all);

export const CommentEditModal = ({
  state,
  onCancel,
  onSend,
  onDelete,
  onCopy,
  mobile,
  pttchrome,
}) => {
  const phase = state ? state.phase : null;
  const [value, setValue] = useState("");
  // 原文讀回來了 ⇒ 填進框；其他階段沿用使用者打的字。
  useEffect(() => {
    if (phase === "editing") setValue(state.text || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);
  const formId = "commentEditForm" + useId().replace(/:/g, "");
  const parsed = useMemo(() => {
    const { text, dropped } = stripNonBig5(value);
    return { text, dropped, rows: editRows(text), empty: !tidyComment(text) };
  }, [value]);

  const editing = phase === "editing";
  const busy = phase === "sending" || phase === "closing";
  const failed = phase === "error";
  const tooLong = parsed.rows > EDIT_MAX_ROWS;
  const canSend = editing && !parsed.empty && !tooLong;
  const deleting = !!state && !!state.deleting;
  const asking = deleting && (phase === "confirm" || busy);
  // 斷線時 state.text 還是原文，使用者打的只在這裡 ⇒ 給他的是框裡的字。沒讀到原文就失敗的沒有字可給。
  const rest = failed && !deleting && state.text ? value || state.text : "";

  const submit = (event) => {
    event.preventDefault();
    if (canSend) onSend(parsed.text);
  };
  const onKeyDown = (event) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    submit(event);
  };

  const fields = (
    <Stack gap="xs">
      {failed ? (
        <Alert color="red" variant="light">
          <Text
            data-testid="commentEditError"
            style={{ whiteSpace: "pre-wrap" }}
          >
            {state.message}
          </Text>
          {state.fromPtt && (
            <Text size="xs" c="dimmed">
              {i18n("longPushError_sourcePtt")}
            </Text>
          )}
        </Alert>
      ) : null}
      {phase === "opening" && (
        <Text size="sm">{i18n("commentEdit_opening")}</Text>
      )}
      {asking && (
        <>
          <Text size="sm">{i18n("commentDelete_ask")}</Text>
          <Text
            size="sm"
            data-testid="commentDeleteText"
            style={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              borderLeft: "3px solid var(--mantine-color-dimmed)",
              paddingLeft: 8,
            }}
          >
            {state.text}
          </Text>
        </>
      )}
      {!deleting && (editing || busy) && (
        <Textarea
          data-autofocus
          name="commentEditText"
          aria-label={i18n("commentEdit_label")}
          autosize
          minRows={mobile ? 3 : 5}
          maxRows={mobile ? 8 : 16}
          readOnly={!editing}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      {rest && (
        <Textarea
          name="commentEditRest"
          aria-label={i18n("commentEdit_label")}
          readOnly
          autosize
          minRows={3}
          maxRows={10}
          value={rest}
        />
      )}
      {editing && parsed.dropped.length > 0 && (
        <Alert color="yellow" variant="light">
          {fill("longPushModal_dropped", {
            chars: Array.from(new Set(parsed.dropped)).join(" "),
          })}
        </Alert>
      )}
      {editing && tooLong && (
        <Alert color="yellow" variant="light">
          {fill("commentEdit_tooLong", { n: EDIT_MAX_ROWS })}
        </Alert>
      )}
    </Stack>
  );

  const buttons = (
    <Group justify="flex-end" mt={mobile ? 0 : "md"}>
      {rest && (
        <Button variant="default" mr="auto" onClick={() => onCopy(rest)}>
          {i18n("commentEdit_copy")}
        </Button>
      )}
      <Button variant="default" disabled={busy} onClick={onCancel}>
        {i18n(failed ? "longPushError_close" : "longPushModal_cancel")}
      </Button>
      {asking && (
        <Button
          color="red"
          data-testid="commentDeleteYes"
          loading={busy}
          onClick={onDelete}
        >
          {i18n("commentDelete_yes")}
        </Button>
      )}
      {!deleting && (editing || busy) && (
        <Button type="submit" form={formId} disabled={!canSend} loading={busy}>
          {i18n("commentEdit_send")}
        </Button>
      )}
    </Group>
  );
  const form = (
    <form id={formId} onSubmit={submit} onKeyDown={onKeyDown}>
      {fields}
    </form>
  );
  const title = state
    ? fill(
        (deleting ? "commentDelete" : "commentEdit") +
          (failed ? "_titleError" : "_title"),
        {
          n: state.floor,
        },
      )
    : "";
  // 改到一半誤觸外面不可以關掉；送出途中關不掉（onCancel 自己會擋）。
  const shell = {
    opened: !!state,
    onClose: onCancel,
    closeOnClickOutside: false,
    title,
  };
  if (mobile)
    return (
      <MobileSheet
        {...shell}
        pttchrome={pttchrome}
        sheetKey="commentEdit"
        footer={buttons}
      >
        {form}
      </MobileSheet>
    );
  return (
    <Modal {...shell} centered size="lg">
      {form}
      {buttons}
    </Modal>
  );
};

export default CommentEditModal;
