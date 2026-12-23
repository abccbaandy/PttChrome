import { memo, useEffect, useState } from "react";
import { Modal, Button, Checkbox, Text } from "@mantine/core";
import { i18n } from "../../js/i18n";

// 「全部設回預設值」的確認視窗（疊在設定頁上面）。lines＝js/pref_reset.js#userContentLines：
// 現在有哪些自己加的內容；空的就不出現勾選項。
// 規則同 LogoutConfirm：開著＝modal（App.setModalOpen 具名來源）、系統返回＝取消
//（registerSheetDismiss，比設定頁窄版分類那個晚登記 ⇒ 先被問到）。
// Esc 不在這裡聽：兩個 Mantine Modal 各聽各的，同一下 Esc 會連設定頁一起關掉 ⇒ 由設定頁
// 那一個聽，開著確認視窗時只收確認視窗（PrefModal#onModalClose）。
const Z_INDEX = 210; // 高於設定頁（Mantine modal 200）、低於提示（2000）
const MODAL_SOURCE = "prefResetConfirm";

// 視窗打開才掛載 ⇒ 每次打開勾選都從「保留」開始。
const Body = ({ lines, synced, onConfirm, onCancel }) => {
  const [keep, setKeep] = useState(true);
  const [before, after] = i18n("options_resetConfirm_desc").split("#all#");
  return (
    <>
      <Text>
        {before}
        <strong>{i18n("options_resetConfirm_all")}</strong>
        {after}
      </Text>
      {lines.length > 0 && (
        <Checkbox
          className="PrefResetConfirm__Keep"
          checked={keep}
          onChange={(e) => setKeep(e.currentTarget.checked)}
          label={i18n("options_resetConfirm_keep")}
          description={lines.map((line) => (
            <span key={line[0].labelKey} className="PrefResetConfirm__Line">
              {line
                .map((it) => i18n(it.labelKey).replace("{0}", it.count))
                .join(i18n("options_resetKeep_separator"))}
            </span>
          ))}
        />
      )}
      {synced && (
        <Text className="PrefResetConfirm__Sync">
          {i18n("options_resetConfirm_sync")}
        </Text>
      )}
      <div className="PrefResetConfirm__Actions">
        <Button variant="default" size="md" data-autofocus onClick={onCancel}>
          {i18n("options_resetConfirm_cancel")}
        </Button>
        <Button color="red" size="md" onClick={() => onConfirm(keep)}>
          {i18n("options_resetConfirm_ok")}
        </Button>
      </div>
    </>
  );
};

export const PrefResetConfirm = memo(
  ({ opened, lines, synced, onConfirm, onCancel, pttchrome }) => {
    useEffect(() => {
      if (!opened || !pttchrome || typeof pttchrome.setModalOpen !== "function")
        return undefined;
      pttchrome.setModalOpen(MODAL_SOURCE, true);
      return () => pttchrome.setModalOpen(MODAL_SOURCE, false);
    }, [opened, pttchrome]);

    useEffect(() => {
      if (
        !opened ||
        !pttchrome ||
        typeof pttchrome.registerSheetDismiss !== "function"
      )
        return undefined;
      return pttchrome.registerSheetDismiss(onCancel);
    }, [opened, pttchrome, onCancel]);

    return (
      <Modal
        opened={opened}
        onClose={onCancel}
        closeOnEscape={false}
        withCloseButton={false}
        centered
        zIndex={Z_INDEX}
        title={i18n("options_resetConfirm_title")}
        classNames={{ content: "PrefResetConfirm" }}
      >
        <Body
          lines={lines}
          synced={synced}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      </Modal>
    );
  },
);

export default PrefResetConfirm;
