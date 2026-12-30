import { useEffect, useState } from "react";
import { Alert, Button, Transition } from "@mantine/core";
import { i18n } from "../js/i18n";
import "./PageTopAlert.css";

const text = (key, names) =>
  Object.entries(names).reduce(
    (s, [k, v]) => s.replace(`{${k}}`, () => v),
    String(i18n(key)),
  );

// 換過去的帳號登不進去（App.onAccountRejected）。線路還連著、PTT 停在輸入代號那一行 ⇒ 不攔鍵盤
// （ConnectionAlert 會攔）：使用者可以不理它、自己打帳號。
export const AccountRejectedAlert = ({ user, back, onReconnect, onClose }) => {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <Transition mounted={mounted} transition="fade" duration={200}>
      {(styles) => (
        <Alert
          style={styles}
          color="red"
          className="PageTopAlert"
          data-account-rejected
          withCloseButton
          closeButtonLabel={i18n("switchAccount_rejectedClose")}
          onClose={onClose}
          title={text("switchAccount_rejected", { name: user })}
        >
          <p>{text("switchAccount_rejectedText", { back })}</p>
          <Button color="red" onClick={onReconnect}>
            {text("switchAccount_rejectedBack", { back })}
          </Button>
        </Alert>
      )}
    </Transition>
  );
};

export default AccountRejectedAlert;
