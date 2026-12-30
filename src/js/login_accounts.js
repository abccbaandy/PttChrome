// 自動登入的多組帳號：純函式＋「這台用哪一組」（docs/enhanced-addon.md「多組帳號」）。
//
// 全部帳號包在密碼管理員的**同一筆**：同一個網站存兩筆以上，瀏覽器就不會自動給、一定跳選單，網頁也沒辦法
// 指定要哪一筆 ⇒ 全自動登入就沒了。這台另外只記「上次用哪個帳號名」，不記密碼。
//
// 保險箱 vault＝{ id, accounts: [{ user, pass, otpSecret }], packed }：
//   id     密碼管理員那一筆的名字（＝第一組帳號）。**加、刪帳號都不能改它**，換了就變成第二筆。
//   packed 存的時候是不是多組格式（v2）；false＝單組，存的內容跟以前一個字都不差。
import { CRED_VAULT_PREFIX, packCredential, packVault, unpackCredential, unpackVault } from './credential_pack';
import { defaultStorage, readRaw, removeData, writeRaw } from './user_data';

export const MAX_LOGIN_ACCOUNTS = 10;

// PTT 帳號（names.c#is_validuserid）：2～12 個英數，第一個是字母。
const USER_RE = /^[A-Za-z][0-9A-Za-z]{1,11}$/;
export const isLoginUserId = (user) => USER_RE.test(String(user || ''));

const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

export const findAccount = (vault, user) => (vault && vault.accounts.find((a) => same(a.user, user))) || null;

// 密碼管理員交回來的那一筆 → vault。多組格式但讀不懂 ⇒ null：不可以把整包當成密碼送出去。
export function vaultFromStored(cred) {
  if (!cred || !cred.password) return null;
  if (!String(cred.password).startsWith(CRED_VAULT_PREFIX)) {
    const { password, otpSecret } = unpackCredential(cred.password);
    return { id: cred.id, accounts: [{ user: cred.id, pass: password, otpSecret }], packed: false };
  }
  const accounts = unpackVault(cred.password);
  return accounts ? { id: cred.id, accounts, packed: true } : null;
}

// vault → 要存進密碼管理員的那一筆。剩一組而且就是那一筆的名字 ⇒ 回到單組格式（舊版網頁也讀得懂）。
export function storedFromVault(vault) {
  const [first] = vault.accounts;
  if (vault.accounts.length === 1 && first.user === vault.id)
    return { id: vault.id, password: packCredential(first.pass, first.otpSecret) };
  return { id: vault.id, password: packVault(vault.accounts) };
}

const withAccounts = (vault, accounts) => ({
  id: vault.id,
  accounts,
  packed: accounts.length > 1 || accounts[0].user !== vault.id
});

// 加一組；同名（不分大小寫）＝更新那一組，位置不變。滿了 ⇒ null。
export function addAccount(vault, account) {
  const old = findAccount(vault, account.user);
  if (old) return withAccounts(vault, vault.accounts.map((a) => (a === old ? { ...account, user: old.user } : a)));
  if (vault.accounts.length >= MAX_LOGIN_ACCOUNTS) return null;
  return withAccounts(vault, vault.accounts.concat(account));
}

// 拿掉一組。最後一組不能拿（那要到密碼管理員刪那一筆）⇒ null。
export function removeAccount(vault, user) {
  const rest = vault.accounts.filter((a) => !same(a.user, user));
  return rest.length && rest.length < vault.accounts.length ? withAccounts(vault, rest) : null;
}

// 這台上次用的帳號名；有值＝這台用過多組帳號（還沒讀到密碼管理員之前靠它知道）。
export const readActiveUser = (storage = defaultStorage()) => {
  const user = readRaw('autoLoginActive', storage);
  return isLoginUserId(user) ? user : '';
};

export const writeActiveUser = (user, storage = defaultStorage()) => {
  if (user) writeRaw('autoLoginActive', user, storage);
  else removeData('autoLoginActive', storage);
};
