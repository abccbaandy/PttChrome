// @unit-env browser
// 設定 → 自動登入的多組帳號（components/ContextMenu/LoginAccounts.jsx）。存、讀、蓋不蓋掉在
// auto_login_accounts.test.js 守；這裡守畫面：什麼時候換成清單、移除要按兩次、失敗看得到原因、
// 關閉設定頁不會再拿單組去存。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { PrefModal } from "../../src/components/ContextMenu/PrefModal";
import { AutoLogin, _resetSessionCredentialForTest } from "../../src/js/auto_login";
import { packVault, unpackVault } from "../../src/js/credential_pack";
import { setupI18n, i18n } from "../../src/js/i18n";
import { DEFAULT_PREFS, readValuesWithDefault } from "../../src/js/pref_storage";
import { hideCredentialApi, setNavigatorCredentials } from "./helpers/credential_api";

vi.mock("../../src/js/pref_sync", () => ({
  savePrefs: vi.fn(),
  signIn: vi.fn(() => Promise.resolve()),
  signOut: vi.fn(() => Promise.resolve()),
  onAuthState: vi.fn(() => () => {}),
}));
vi.mock("../../src/js/prompt_api", () => ({
  promptApiAvailability: () => Promise.resolve("available"),
  ensurePromptApiModel: vi.fn(() => Promise.resolve("available")),
  destroyPromptApi: vi.fn(),
}));

const acc = (user, pass = "pw-" + user) => ({ user, pass, otpSecret: "" });
let entries;
const q = (sel) => document.querySelector(sel);
const rows = () =>
  [...document.querySelectorAll("[data-login-account]")].map((el) => el.dataset.loginAccount);
const type = (name, value) => fireEvent.change(q(`[name="${name}"]`), { target: { value } });

async function openTab({ load = true } = {}) {
  window.localStorage.setItem("pttchrome.pref.v1", JSON.stringify({ values: { ...DEFAULT_PREFS } }));
  const autoLogin = new AutoLogin({ connectState: 1 });
  if (load) await autoLogin._resolveCredential(readValuesWithDefault());
  render(
    <MantineProvider>
      <PrefModal show onSave={() => {}} onReset={() => {}} pttchrome={{ autoLogin }} />
    </MantineProvider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: i18n("options_autoLoginTab") }));
  return autoLogin;
}

beforeAll(() => setupI18n());
beforeEach(() => {
  window.localStorage.clear();
  _resetSessionCredentialForTest();
  entries = new Map();
  window.PasswordCredential = class {
    constructor(o) {
      Object.assign(this, o);
    }
  };
  setNavigatorCredentials({
    get: vi.fn(async () => {
      const [e] = entries;
      return e ? { id: e[0], password: e[1] } : null;
    }),
    store: vi.fn(async ({ id, password }) => void entries.set(id, password)),
  });
});
afterEach(() => hideCredentialApi());

test("只有一組：畫面照舊，多一顆「加另一個帳號」；按了換成清單，可以返回", async () => {
  entries.set("first", "pw-first");
  await openTab();
  expect(q('[name="autoLoginPassword"]')).not.toBeNull();
  expect(q("[data-login-accounts]")).toBeNull();
  fireEvent.click(q("#autoLoginAddAccountBtn"));
  expect(rows()).toEqual(["first"]);
  // 整頁只准有一個真正的密碼欄。
  expect(document.querySelectorAll('input[type="password"]')).toHaveLength(1);
  // 唯一的一組不給移除。
  expect(q("[data-login-account-remove]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: i18n("loginAccounts_back") }));
  expect(q('[name="autoLoginPassword"]')).not.toBeNull();
});

test("加一個、改用它、移除（按兩次）", async () => {
  entries.set("first", "pw-first");
  await openTab();
  fireEvent.click(q("#autoLoginAddAccountBtn"));
  type("loginAccountUser", " second ");
  type("loginAccountPassword", "pw-second");
  fireEvent.click(q("[data-login-accounts-add]"));
  await waitFor(() => expect(rows()).toEqual(["first", "second"]));
  expect(unpackVault(entries.get("first"))).toEqual([acc("first"), acc("second")]);
  // 打的密碼不留在畫面上，也不進 prefs。
  expect(q('[name="loginAccountPassword"]').value).toBe("");
  expect(window.localStorage.getItem("pttchrome.pref.v1")).not.toContain("pw-second");

  fireEvent.click(q('[data-login-account="second"] [data-login-account-use]'));
  await waitFor(() => expect(q('[data-login-account="second"]').textContent).toContain(i18n("loginAccounts_active")));
  expect(q('[data-login-account="first"] [data-login-account-use]')).not.toBeNull();

  const remove = () => q('[data-login-account="first"] [data-login-account-remove]');
  fireEvent.click(remove());
  expect(rows()).toHaveLength(2);
  expect(remove().textContent).toBe(i18n("loginAccounts_removeSure"));
  fireEvent.click(remove());
  await waitFor(() => expect(rows()).toEqual(["second"]));
});

test("失敗：說得出原因，打的字還在", async () => {
  await openTab();
  fireEvent.click(q("#autoLoginAddAccountBtn"));
  type("loginAccountUser", "second");
  type("loginAccountPassword", "pw-second");
  fireEvent.click(q("[data-login-accounts-add]"));
  await screen.findByText(i18n("loginAccounts_error_noBase"));
  expect(q('[name="loginAccountUser"]').value).toBe("second");
});

test("已經是多組：直接是清單，關閉設定頁不會拿單組去存", async () => {
  const both = packVault([acc("first"), acc("second")]);
  entries.set("first", both);
  await openTab();
  expect(rows()).toEqual(["first", "second"]);
  expect(q('[name="autoLoginUser"]')).toBeNull();
  fireEvent.click(document.querySelector('[name="autoLoginSkipWelcome"]'));
  fireEvent.click(screen.getByLabelText("Close"));
  await Promise.resolve();
  expect(navigator.credentials.store).not.toHaveBeenCalled();
  expect(entries.get("first")).toBe(both);
});

test("這台記得是多組、還沒讀過密碼管理員 ⇒ 按「讀出已存的帳號」才讀", async () => {
  entries.set("first", packVault([acc("first"), acc("second")]));
  window.localStorage.setItem("pttchrome.autoLogin.active.v1", "second");
  await openTab({ load: false });
  expect(rows()).toEqual([]);
  expect(navigator.credentials.get).not.toHaveBeenCalled();
  fireEvent.click(q("[data-login-accounts-load]"));
  await waitFor(() => expect(rows()).toEqual(["first", "second"]));
  expect(q('[data-login-account="second"] [data-login-account-use]')).toBeNull();
});

test("密碼管理員那一筆刪了：讀不到之後可以重新填一個帳號", async () => {
  window.localStorage.setItem("pttchrome.autoLogin.active.v1", "second");
  await openTab({ load: false });
  expect(q("[data-login-accounts-forget]")).toBeNull();
  fireEvent.click(q("[data-login-accounts-load]"));
  await waitFor(() => expect(q("[data-login-accounts-forget]")).not.toBeNull());
  fireEvent.click(q("[data-login-accounts-forget]"));
  await waitFor(() => expect(q('[name="autoLoginPassword"]')).not.toBeNull());
  expect(q("[data-login-accounts]")).toBeNull();
  expect(window.localStorage.getItem("pttchrome.autoLogin.active.v1")).toBeNull();
});

test("沒有密碼管理員的瀏覽器：不給加", async () => {
  hideCredentialApi();
  await openTab();
  expect(q("#autoLoginAddAccountBtn")).toBeNull();
  expect(q('[name="autoLoginPassword"]')).not.toBeNull();
});
