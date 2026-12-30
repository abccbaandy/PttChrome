// 設定 → 自動登入：存了多組帳號（或正要加第二組）時，取代原本那三格（docs/enhanced-addon.md「多組帳號」）。
//
// 每顆按鈕按了就做，不等關閉設定頁；打的密碼只交給密碼管理員，不寫進 prefs。
// 整頁只准有一個 type=password、2FA 密鑰欄不可以是 password（理由見 PrefModal.jsx 密鑰欄的註解）⇒ 這個元件跟
// 原本那三格不同時出現。
import { useState } from "react";
import { Button, Group, Text, TextInput } from "@mantine/core";
import { i18n } from "../../js/i18n";
import { isValidOtpSecret } from "../../js/totp";

const fill = (key, n) => String(i18n(key) || "").replace("{n}", () => n);
const EMPTY = { user: "", pass: "", otpSecret: "" };

export function LoginAccounts({ autoLogin, onBack }) {
  const [state, setState] = useState(() => autoLogin.accounts());
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null); // { error, text }
  const [removing, setRemoving] = useState(""); // 移除要按兩次：密碼拿掉就找不回來
  const [unread, setUnread] = useState(false); // 讀不到密碼管理員裡那一筆：可能是取消，也可能已經刪了

  const run = async (action, doneKey, name) => {
    setBusy(true);
    setMsg(null);
    setRemoving("");
    let r;
    try {
      r = await action();
    } catch (_e) {
      r = { ok: false, reason: "failed" };
    }
    setBusy(false);
    setState(autoLogin.accounts());
    setUnread(!r.ok && r.reason === "cancelled");
    setMsg(
      r.ok
        ? { text: fill(doneKey, name) }
        : { error: true, text: i18n("loginAccounts_error_" + r.reason) },
    );
    return r.ok;
  };
  const onLoad = () =>
    run(async () => {
      const s = await autoLogin.loadAccounts();
      return s.loaded ? { ok: true } : { ok: false, reason: "cancelled" };
    }, "loginAccounts_loaded");
  const onAdd = async () => {
    const user = form.user.trim();
    if (
      await run(
        () => autoLogin.addAccount({ ...form, user }),
        "loginAccounts_added",
        user,
      )
    )
      setForm(EMPTY);
  };
  const edit = (key) => (e) => {
    const { value } = e.currentTarget;
    setForm((f) => ({ ...f, [key]: value }));
  };

  return (
    <div data-login-accounts>
      <Text size="xs" c="dimmed" mb="xs">
        {i18n("loginAccounts_hint")}
      </Text>
      {!state.loaded && (
        <Button
          variant="default"
          size="xs"
          mb="xs"
          disabled={busy}
          data-login-accounts-load
          onClick={onLoad}
        >
          {i18n("loginAccounts_load")}
        </Button>
      )}
      {state.users.map((user) => (
        <Group
          key={user}
          gap="xs"
          mb={6}
          wrap="nowrap"
          data-login-account={user}
        >
          <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
            {user}
          </Text>
          {user === state.active ? (
            <Text size="xs" c="dimmed">
              {i18n("loginAccounts_active")}
            </Text>
          ) : (
            <Button
              variant="default"
              size="xs"
              disabled={busy}
              data-login-account-use
              onClick={() =>
                run(
                  () => autoLogin.useAccount(user),
                  "loginAccounts_used",
                  user,
                )
              }
            >
              {i18n("loginAccounts_use")}
            </Button>
          )}
          {state.users.length > 1 && (
            <Button
              variant={removing === user ? "filled" : "default"}
              color={removing === user ? "red" : undefined}
              size="xs"
              disabled={busy}
              data-login-account-remove
              onClick={() =>
                removing === user
                  ? run(
                      () => autoLogin.removeAccount(user),
                      "loginAccounts_removed",
                      user,
                    )
                  : setRemoving(user)
              }
            >
              {i18n(
                removing === user
                  ? "loginAccounts_removeSure"
                  : "loginAccounts_remove",
              )}
            </Button>
          )}
        </Group>
      ))}
      <Text size="sm" mt="sm" mb={4}>
        {i18n("loginAccounts_add")}
      </Text>
      <TextInput
        label={i18n("options_autoLoginUser")}
        name="loginAccountUser"
        autoComplete="off"
        maxLength={12}
        value={form.user}
        onChange={edit("user")}
        mb="xs"
      />
      <TextInput
        label={i18n("options_autoLoginPassword")}
        type="password"
        name="loginAccountPassword"
        autoComplete="new-password"
        maxLength={72} /* PTT PW_PLAIN_LEN */
        value={form.pass}
        onChange={edit("pass")}
        mb="xs"
      />
      <TextInput
        label={i18n("options_autoLoginOtpSecret")}
        name="loginAccountOtpSecret"
        autoComplete="off"
        description={i18n("loginAccounts_otpHint")}
        error={
          form.otpSecret && !isValidOtpSecret(form.otpSecret)
            ? i18n("tooltip_autoLoginOtpSecretInvalid")
            : null
        }
        value={form.otpSecret}
        onChange={edit("otpSecret")}
        mb="xs"
      />
      <Group gap="xs">
        <Button
          size="xs"
          disabled={busy || !form.user.trim() || !form.pass}
          data-login-accounts-add
          onClick={onAdd}
        >
          {i18n("loginAccounts_save")}
        </Button>
        {!state.multi && onBack && (
          <Button variant="default" size="xs" disabled={busy} onClick={onBack}>
            {i18n("loginAccounts_back")}
          </Button>
        )}
      </Group>
      <Text
        size="xs"
        mt="xs"
        c={msg && msg.error ? "red" : "dimmed"}
        role="status"
      >
        {msg && msg.text}
      </Text>
      {unread && state.multi && (
        <>
          <Text size="xs" c="dimmed" mt="xs" mb={4}>
            {i18n("loginAccounts_forgetHint")}
          </Text>
          <Button
            variant="default"
            size="xs"
            disabled={busy}
            data-login-accounts-forget
            onClick={() => {
              autoLogin.forgetAccounts();
              onBack();
            }}
          >
            {i18n("loginAccounts_forget")}
          </Button>
        </>
      )}
      <Text className="PrefModal__warning">{i18n("loginAccounts_cost")}</Text>
    </div>
  );
}
