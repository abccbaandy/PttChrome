import { Fragment } from "react";
import { Button, Group, Loader, Modal, Stack, Text } from "@mantine/core";
import { i18n } from "../../js/i18n";
import MobileSheet from "../MobileSheet";

// 某個帳號的 PTT 名片（docs/user-card.md）。state 由 UserCardSession 推上來：
//   loading 查詢中｜card 有名片｜closing 按了關閉、等退回文章｜error 查不到
// actions（state ⇒ [{ key, label, run }]）：看到名片之後能做的事，按了先關框。還沒退回原本的畫面（state.busy）不能按。
export const UserCardModal = ({
  state,
  onClose,
  actions,
  mobile,
  pttchrome,
}) => {
  const card = state && state.card;
  const waiting =
    !!state && (state.phase === "loading" || state.phase === "closing");
  const body = (
    <Stack gap="sm">
      {waiting && !card && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="sm">{i18n("userCard_loading")}</Text>
        </Group>
      )}
      {state && state.message && (
        <Text size="sm" data-testid="userCardError">
          {state.message}
        </Text>
      )}
      {card && (
        <div
          data-testid="userCardFields"
          style={{
            display: "grid",
            gridTemplateColumns: "max-content 1fr",
            gap: "4px 16px",
          }}
        >
          {card.fields.map((f) => (
            <Fragment key={f.label}>
              <Text size="sm" c="dimmed">
                {f.label}
              </Text>
              <Text size="sm" style={{ overflowWrap: "anywhere" }}>
                {f.value}
              </Text>
            </Fragment>
          ))}
        </div>
      )}
      {card &&
        (card.plan.length ? (
          <Text
            component="pre"
            size="xs"
            data-testid="userCardPlan"
            style={{
              margin: 0,
              overflowX: "auto",
              // 名片檔照 80 欄排（多半是圖案）：不折行，字寬跟終端機一樣。Text 的樣式會把 pre 改成折行。
              whiteSpace: "pre",
              fontFamily: "MingLiu, SymMingLiu, monospace",
            }}
          >
            {card.plan.join("\n")}
          </Text>
        ) : (
          <Text size="sm" c="dimmed">
            {i18n("userCard_noPlan")}
          </Text>
        ))}
      {card && (
        <Group gap="xs" data-testid="userCardActions">
          {actions(state).map((a) => (
            <Button
              key={a.key}
              variant="light"
              size={mobile ? "md" : "xs"}
              disabled={state.busy}
              onClick={() => {
                onClose();
                a.run();
              }}
            >
              {a.label}
            </Button>
          ))}
        </Group>
      )}
    </Stack>
  );
  const buttons = (
    <Group justify="flex-end" mt="md">
      <Button
        variant="default"
        onClick={onClose}
        loading={!!state && state.phase === "closing"}
      >
        {i18n("userCard_close")}
      </Button>
    </Group>
  );
  const shell = {
    opened: !!state,
    onClose,
    title: card
      ? card.nick
        ? `${card.id}（${card.nick}）`
        : card.id
      : (state && state.id) || "",
  };
  if (mobile)
    return (
      <MobileSheet
        {...shell}
        pttchrome={pttchrome}
        sheetKey="userCard"
        footer={buttons}
      >
        {body}
      </MobileSheet>
    );
  return (
    <Modal {...shell} centered size="lg">
      {body}
      {buttons}
    </Modal>
  );
};

export default UserCardModal;
