// Enhanced Add-on: remember credentials + auto login.
//
// Self-driven polling loop (does NOT wait for keypresses). Each tick reads the
// current screen straight from the term buffer (getRowText — always up to date,
// unlike #mainContainer.innerText which lags one frame because the 'change' event
// fires before the React re-render) and responds to login prompts, mirroring the
// proven flow in tests/e2e/helpers/ptt.js#login. Account/password are sent via
// app.sendData (Big5-converted). Stops once the main menu is reached or after a
// max duration, so it never interferes with normal use.
//
// Credential sources, in order (see _resolveCredential):
//   1. session cache — set when PrefModal saves, or by an earlier resolution;
//      keeps reconnects from re-prompting the browser chooser.
//   2. password manager via credential_store.js: the browser's Credential
//      Management API (PasswordCredential, e.g. Google Password Manager;
//      mediation 'optional': silent once the user enables auto sign-in,
//      otherwise shows the account chooser on page load), or — inside the
//      Android APK, whose WebView has no PasswordCredential — the native
//      Credential Manager over android_bridge.js.
//   3. legacy plaintext prefs in localStorage (pre-migration data, unsupported
//      browsers like Firefox/Safari, and e2e injection).
// The stored password may carry the 2FA secret alongside it (credential_pack.js)
// because a PasswordCredential has nowhere else to put it.
// Migration is self-healing and never drops credentials: a legacy login that
// reaches the main menu triggers credentials.store() (browser save prompt), but
// the plaintext copy (username AND password) is only wiped once a later get()
// proves the browser really has it (store() resolving does not mean the user
// accepted the prompt). The same store() call re-packs the credential when the
// user has since added an OTP secret.

import {
  readValuesWithDefault,
  clearLegacyAutoLoginCredential
} from './pref_storage';
import { CRED_VAULT_PREFIX, packCredential, unpackCredential } from './credential_pack';
import {
  credentialStoreAvailable,
  getStoredCredential,
  peekStoredCredential,
  storeCredential
} from './credential_store';
import {
  addAccount,
  findAccount,
  isLoginUserId,
  readActiveUser,
  removeAccount,
  storedFromVault,
  vaultFromStored,
  writeActiveUser
} from './login_accounts';
import {
  isValidOtpSecret,
  totpCode,
  totpCounter,
  totpRemainingMs,
  normalizeOtpSecret,
  TOTP_PERIOD_SEC
} from './totp';
import { isLoginBlockText, isLoginBlockScreen } from './login_block';
import { b2u } from './string_util';
import { isMailListRows } from './mail_list';

const MAIN_MENU = ['主功能表', '【主功能表】'];
// 畫面一靜止就回答下一步（_onSettled）；輪詢只是保底（畫面沒再變、要等時間的 2FA 換窗）。
const POLL_MS = 500;
// 輪詢看到的可能是畫到一半的畫面、或 PTT 還沒回應上一個鍵 ⇒ 隔這麼久才再送。
const ACTION_COOLDOWN_MS = 900;
const MAX_DURATION_MS = 90000;

// 2FA screens, from the official mbbsd/mbbsd.c#checkuser_2fa:
//   prompt  「請輸入兩步驟驗證碼(6位限時數字 或 8位救援碼):」
//           (before 2026-12-20:「請輸入兩階段(2FA)驗證碼(…)」)
//   error   「驗證碼錯誤。請確定在時限前輸入完畢。」(mbbsd: 5 attempts, then locked;
//           logind prints「驗證碼錯誤！…」and disconnects at 3 — see OTP_SKEW_STEPS)
//   locked  「兩步驟驗證失敗次數過多。」(before:「兩階段驗證失敗次數過多。」)
//           → back to the account prompt
// PTT renamed 2FA from「兩階段」to「兩步驟驗證」on 2026-12-20 (PttCurrent notice,
// upstream pttbbs c3e9b59, issue 608). PTT1/PTT2 switch at different times and
// the site runs private commits, so both wordings stay accepted.
// The marker must NOT be '2FA': the success line (old「2FA 兩階段驗證成功。」),
// logind's ERR_2FA「兩步驟驗證 (2FA) 失敗。」and the self-heal notice
//「[系統提示] 找不到 2FA 設定檔…」all contain it, and matching those would type
// digits into screens that never asked for a code. Nor may it be「兩步驟驗證」
// alone: the new success line「兩步驟驗證成功。」and header「此帳號已開啟兩步驟驗證。」
// carry it. The anchors sit at the head/middle/tail of the prompt, so the one
// place the line can wrap on an 80-column screen still leaves one intact
// (_readScreen joins rows with '\n', which breaks substring matches).
const OTP_PROMPT_MARKERS = ['請輸入兩步驟', '請輸入兩階段', '位限時數字', '位救援碼'];
const OTP_BAD_CODE = '驗證碼錯誤';
const OTP_LOCKED = ['兩步驟驗證失敗次數過多', '兩階段驗證失敗次數過多'];
// Clock-skew ladder, in 30s steps, applied in order as the server rejects each
// code. The server already verifies with time_window=1 (±30s, see totp.js), so
// step 0 covers a small skew on its own; a machine whose clock is off by more
// than that gets its codes rejected *every* time, and re-sending the same
// window's code (what we used to do) can never recover. Trying the neighbouring
// windows extends the tolerance to roughly ±90s.
//
// Attempt budget: the WebSocket path logs in through daemon/logind, not mbbsd
// (daemon/wsproxy/wsproxy.lua connects to bbs_logind_addr). logind draws its own
// 2FA prompt (TFA_PROMPT_MSG「…(6位限時數字 或8位救援碼):」, TFA_FAIL_MSG
//「驗證碼錯誤！請確認後重新輸入。」— both still hit the markers below) and every
// wrong code bumps ctx.retry; at LOGINATTEMPTS (3, include/config.h) it calls
// draw_goodbye and drops the connection (logind.c#auth_user_challenge
// AUTH_RESULT_FAIL_2FA). So at most 2 automatic codes: the third try stays
// with the user (hand-typed code or recovery code) instead of a disconnect.
// Only one neighbouring window fits; -1 covers a client clock that runs fast.
const OTP_SKEW_STEPS = [0, -1];
const MAX_OTP_ATTEMPTS = OTP_SKEW_STEPS.length;
// Don't send a code that is about to expire (guards against a fast local
// clock; the server itself tolerates ±30s). Only meaningful for step 0 — a
// neighbouring window's code was never "current" to begin with.
const OTP_MIN_REMAIN_MS = 2000;
// Minimum gap between two codes. The「驗證碼錯誤」line stays on screen after a
// rejection, so without this the next poll would fire the following code before
// the server has answered the previous one.
const OTP_RETRY_GAP_MS = 1200;
// Waiting for the next 30s window can outlast the normal budget, so extend it
// once a 2FA prompt is actually on screen.
const OTP_EXTRA_MS = 75000;

// 重連時的畫面殘影：TermBuf 一個頁面只建一次、連線時不清畫面，新連線剛開始看到的是上一條
// 連線最後那一頁。拿它判斷會誤認「登入完成」「被封鎖」，或把密碼送進代號欄（殘影裡就有密碼
// prompt）⇒ 等 server 清過畫面才看 buf。只等「收到資料」不夠：logind.c#listen_cb 一 accept 就先
// write 一段不清畫面的 INSCREEN，之後 login_ctx_activate 的 draw_text_screen 才 _mt_clear
// （ESC[H ESC[2J）。首次開站畫面是空的，沒有殘影，不必等。
const SCREEN_CLEAR_RE = /\x1b\[(?:2J|(?:1;1)?H\x1b\[0?J)/;
const CSI_RE = /\x1b\[[0-9;?]*[@-~]/g;
// 清畫面之前收到的位元組最多留這麼多（切成兩包的序列、沒先清畫面的封鎖訊息都在裡面）。
const RESIDUE_RECV_MAX = 8192;

// Page-lifetime cache: { user, pass, otpSecret, legacy, needsStore, vault }.
// user/pass/otpSecret＝現在用的那一組；vault＝密碼管理員那一筆裡的全部帳號（login_accounts.js），明文、剛在設定頁
// 填的沒有。
let sessionCred = null;

// 存的是多組帳號嗎。還沒讀到密碼管理員（自動登入關著、使用者取消了選單）時，看這台有沒有記著上次用哪一組。
const isMulti = () => (sessionCred && sessionCred.vault ? sessionCred.vault.packed : !!readActiveUser());

// 測試用：清掉 page-lifetime 快取（瀏覽器原生 ESM 不能重新執行模組，
// vi.resetModules() 在 unit-browser 無效）。
export function _resetSessionCredentialForTest() {
  sessionCred = null;
}

// 「不會再往下走」的出口：server 印一句話後退回代號 prompt。
//   include/common.h ERR_PASSWD "密碼不對或無此帳號。…"（舊「密碼不對喔！…」）
//     — 帳號格式合法（存在與否都一樣）但密碼錯，回頭重問代號。
//   include/common.h ERR_UID    "這裡沒有這個人啦！"
//     — mbbsd 的 is_validuserid(uid) 失敗（長度非 2..12 / 首字非字母 / 含非 alnum），
//       **不會再問密碼** ⇒ 少了這條就永遠等不到密碼 prompt。
//   passwd_require_secure_connection → "抱歉，此帳號已設定為只能使用安全連線(如ssh)登入。"
//       同樣 continue 回帳號輸入（上游已刪，留著相容）。
// 一律取前綴比對（畫面上這些訊息後面還會接著重印的代號 prompt）。
const LOGIN_FAILED = ['密碼不對', '這裡沒有這個人啦', '只能使用安全連線'];
// logind.c#auth_start 的另外三種（LOCKED／UNAVAILABLE／INVALID_ID），印在代號 prompt 的下一列：
//   ACCOUNT_LOCKED_MSG "密碼錯誤次數過多，帳號暫時鎖定，請稍後再試。"
//   PERSON_FAIL_MSG    "帳號系統維護中，暫時無法登入，請稍後再試。"
//   USERID_EMPTY_MSG   "請重新輸入。"（帳號格式不合；使用者取消 2FA 也是它）
// 歡迎畫面的公告也可能寫到這些字 ⇒ 要送過密碼、在列首；最後一則太短，還要整列相符、
// 而且看得到代號 prompt。
const LOGIN_FAILED_ROW_HEADS = ['密碼錯誤次數過多', '帳號系統維護中'];
const LOGIN_RETRY_ROW = '請重新輸入。';
const ACCOUNT_PROMPTS = ['請輸入代號', '請輸入帳號'];

function isLoginFailedScreen(screen, sentPass) {
  if (LOGIN_FAILED.some(m => screen.includes(m))) return true;
  if (!sentPass) return false;
  const rows = screen.split('\n').map(r => r.trim());
  return rows.some(
    r =>
      LOGIN_FAILED_ROW_HEADS.some(m => r.startsWith(m)) ||
      (r === LOGIN_RETRY_ROW && ACCOUNT_PROMPTS.some(m => rows.some(p => p.startsWith(m))))
  );
}

// 畫面（或其中一列）是不是停在「按任意鍵」。vtuikit.c#vshowmsg 恆畫在底列 ⇒ 只看最後一個有字的列：
// welcome_msg 的「歡迎您再度拜訪」按完還留在畫面上，底列卻可能已經是等使用者回答的提示
// （mbbsd.c#user_login 的「找到 N 個新看板，確定要加入我的最愛嗎？[y/N]」），那時送空白會進輸入欄。
const ANY_KEY = ['按任意鍵', '任意鍵繼續', 'Press any key'];
const YES_NO_RE = /[[(]y\/n[\])]/i;

function isWaitingAnyKey(screen) {
  const last = screen.trimEnd().split('\n').pop();
  return ANY_KEY.some(m => last.includes(m)) && !YES_NO_RE.test(last);
}

// 密碼對了之後，PTT 要使用者自己處理或看清楚的畫面（mbbsd.c#user_login → register.c#check_register）：
//   閒置帳號（要收信箱驗證碼才能繼續）、設定／確認聯絡信箱、停權通知、帳號尚未認證。
// 這些畫面接著的「按任意鍵」（「驗證碼錯誤」「系統錯誤」「請聯絡站長解除閒置」…）替使用者按掉，他就看不到
// 為什麼登不進去，有幾則按完還會直接斷線 ⇒ 一看到就收手。
// 進站公告裡也可能寫到這些詞 ⇒ 只認第一列開頭的標題（vtuikit.c#vs_hdr 的【標題】、vs_hdr2 的「 標題  說明」）與那幾份固定文字的開頭。
const HANDOVER_TITLES = [
  '閒置帳號',
  '驗證聯絡信箱',
  '信箱自動認證',
  '確認目前的聯絡信箱',
  '停權通知',
  '帳號尚未認證'
];
// 「您上次上站在 … 之前，請重新設定您的聯絡信箱」＝站方要某個日期以前沒上過站的人重設信箱（etc/forceupdatecontactemail）。
const HANDOVER_ROW_HEADS = ['您的聯絡信箱不是有效的信箱', '您上次上站在', '抱歉，您的帳號資料異常或已被停權'];

export function needsUserAfterPassword(screen) {
  const rows = screen.split('\n').map(r => r.trim());
  const title = rows[0].replace(/^【/, '').trim();
  if (HANDOVER_TITLES.some(t => title.startsWith(t))) return true;
  return rows.some(r => HANDOVER_ROW_HEADS.some(m => r.startsWith(m)));
}

export function AutoLogin(app) {
  this._app = app;
  // 畫面還是上一條連線的殘影（見 SCREEN_CLEAR_RE）。
  this._residue = false;
  // 殘影期間這條連線收到的位元組。
  this._residueRecv = '';
}

// App.onData 每包都餵（自動登入沒開也要：loginBlockSeen 靠它）。
AutoLogin.prototype.noteData = function(data) {
  if (!this._residue) return;
  this._residueRecv = (this._residueRecv + data).slice(-RESIDUE_RECV_MAX);
  if (!SCREEN_CLEAR_RE.test(this._residueRecv)) return;
  this._residue = false;
  this._residueRecv = '';
};

// 每一次重畫（term_buf 的 change，在畫上螢幕之前）：主功能表一出現就收手，不等畫面靜止。使用者看到就可能按下一個鍵，
// 那樣主功能表一閃而過，之後 90 秒內 PTT 每一則「按任意鍵」都會被我們按掉。不能收到資料就看：全形字的前後半是重畫時
// 才配對的，那之前讀到的是亂碼。
AutoLogin.prototype._onFrame = function() {
  if (this._done !== false || this._residue) return;
  this._finishIfLoggedIn(this._readScreen());
};

// App.onClose：畫面從這一刻起屬於已經結束的連線（下一次可能連 open 都沒有就又 close）。
AutoLogin.prototype.noteClosed = function() {
  this._residue = true;
  this._residueRecv = '';
};

// 畫面還是上一條連線的殘影 ⇒ 看到主功能表不算這條連線登入完成（自動登入沒開也準）。
AutoLogin.prototype.screenIsStale = function() {
  return this._residue;
};

// 這條連線有沒有畫出 PTT 的登入封鎖畫面。還有殘影時只看這條連線送來的文字。
AutoLogin.prototype.loginBlockSeen = function() {
  if (this._residue) return isLoginBlockText(b2u(this._residueRecv.replace(CSI_RE, '')));
  return isLoginBlockScreen(this._app.buf);
};

// Called when PrefModal saves with credentials filled in, so they take effect
// this session even though the password is no longer persisted to localStorage.
// Merging rather than replacing: "I only changed the OTP secret" is a normal
// edit now that the password may already live in the browser store alone.
AutoLogin.prototype.setSessionCredential = function(user, pass, otpSecret) {
  if (!user && !pass && !otpSecret) return;
  // 多組帳號時設定頁沒有這三格，prefs 裡若有值是還沒清掉的舊明文，不是使用者現在填的。
  if (isMulti()) return;
  const base = sessionCred || { user: '', pass: '', otpSecret: '', legacy: false };
  if (user && pass) {
    sessionCred = { ...base, user, pass, legacy: false, vault: null };
  } else {
    sessionCred = { ...base, vault: null };
  }
  if (otpSecret) sessionCred.otpSecret = otpSecret;
};

AutoLogin.prototype._resolveCredential = async function(v) {
  if (sessionCred) {
    console.info('auto_login: credential source = session cache');
    return sessionCred;
  }

  const legacy = () => {
    if (v.autoLoginUser && v.autoLoginPassword) {
      console.info('auto_login: credential source = legacy localStorage');
      sessionCred = {
        user: v.autoLoginUser,
        pass: v.autoLoginPassword,
        otpSecret: v.autoLoginOtpSecret || '',
        legacy: true
      };
      return sessionCred;
    }
    console.info('auto_login: no credential available');
    return null;
  };

  if (!credentialStoreAvailable()) {
    console.info('auto_login: no password manager available');
    return legacy();
  }

  try {
    const cred = await getStoredCredential();
    if (cred && cred.password) {
      console.info('auto_login: credential source = browser store');
      const vault = vaultFromStored(cred);
      if (!vault) {
        console.warn('auto_login: saved accounts are unreadable');
        const local = legacy();
        // 可能是更新的版本存的：登入成功也不要拿這一組去蓋掉它。
        if (local) local.keepSaved = true;
        return local;
      }
      return this._useStored(vault, v);
    }
    console.info('auto_login: browser store returned no credential');
    return legacy();
  } catch (e) {
    return legacy();
  }
};

// 密碼管理員交回來的那一筆 → 這次要用的帳號，順便收拾 prefs 裡的明文。
AutoLogin.prototype._useStored = function(vault, v) {
  // prefs 的明文（2FA 之前存的只有密鑰）是哪一組的：單組就是那一組；多組照帳號對，沒寫帳號的算那一筆的主人。
  const target = vault.packed ? findAccount(vault, v.autoLoginUser || vault.id) : vault.accounts[0];
  const active = (vault.packed && findAccount(vault, readActiveUser())) || vault.accounts[0];
  // A credential saved before 2FA support carries no secret; fall back to
  // the one in prefs and re-pack it on the next successful login.
  const needsStore = !!target && !target.otpSecret && !!v.autoLoginOtpSecret;
  if (needsStore) target.otpSecret = v.autoLoginOtpSecret;
  // The browser store is now the source of truth → drop any leftover
  // plaintext credentials (username included — useless without the
  // password) from prefs. The secret only goes once the store is proven to
  // hold it as well, otherwise this machine holds the only copy.
  // 多組裡沒有這個帳號 ⇒ 明文是唯一的一份，留著。
  if (target && (v.autoLoginPassword || v.autoLoginUser || (!needsStore && v.autoLoginOtpSecret))) {
    console.info('auto_login: clearing legacy plaintext credentials from prefs');
    clearLegacyAutoLoginCredential({ clearSecret: !needsStore });
  }
  this._hold(vault, active, { legacy: false, needsStore: needsStore && target === active });
  return sessionCred;
};

AutoLogin.prototype._hold = function(vault, account, flags) {
  sessionCred = Object.assign({ user: account.user, pass: account.pass, otpSecret: account.otpSecret || '', vault }, flags);
  writeActiveUser(vault.packed ? account.user : '');
};

// ---- 多組帳號（設定 → 自動登入，components/ContextMenu/LoginAccounts.jsx；docs/enhanced-addon.md「多組帳號」）----
// 每個動作都是使用者在設定頁按的；失敗回 { ok: false, reason }，什麼都沒存。訊息與 log 一律不帶帳號。

AutoLogin.prototype.accounts = function() {
  const cred = sessionCred;
  const users = cred ? (cred.vault ? cred.vault.accounts.map(a => a.user) : [cred.user]) : [];
  return { loaded: !!cred, multi: isMulti(), users, active: cred ? cred.user : '' };
};

AutoLogin.prototype.loadAccounts = async function() {
  const v = readValuesWithDefault();
  await this._resolveCredential(v);
  return this.accounts();
};

// 動手改之前一律重讀一次密碼管理員：別的分頁、別台裝置可能剛加過帳號，拿手上的舊清單存回去就把它蓋掉了。
AutoLogin.prototype._freshVault = async function() {
  const held = sessionCred;
  const cred = await getStoredCredential().catch(() => null);
  if (cred && cred.password) {
    const vault = vaultFromStored(cred);
    if (!vault) return { reason: 'unreadable' };
    // 這台補的密鑰還沒存回去（needsStore）⇒ 帶著，不然會少掉。
    const mine = held && findAccount(vault, held.user);
    if (mine && !mine.otpSecret) mine.otpSecret = held.otpSecret;
    return { vault };
  }
  if (!held) return { reason: isMulti() ? 'cancelled' : 'noBase' };
  // 本來就是從那裡讀來的卻讀不到＝使用者取消了選單。
  if (held.vault || isMulti()) return { reason: 'cancelled' };
  return { vault: { id: held.user, accounts: [{ user: held.user, pass: held.pass, otpSecret: held.otpSecret }], packed: false } };
};

AutoLogin.prototype._commitVault = async function(vault, user) {
  const legacy = !!(sessionCred && sessionCred.legacy);
  this._hold(vault, findAccount(vault, user) || vault.accounts[0], { legacy, needsStore: false });
  await storeCredential(storedFromVault(vault));
  return { ok: true };
};

// 加一組；已經有的帳號＝更新它的密碼與密鑰。不會換成用它。
AutoLogin.prototype.addAccount = async function({ user, pass, otpSecret }) {
  const secret = normalizeOtpSecret(otpSecret);
  if (!isLoginUserId(user)) return { ok: false, reason: 'badUser' };
  if (!pass) return { ok: false, reason: 'noPass' };
  if (secret && !isValidOtpSecret(secret)) return { ok: false, reason: 'badSecret' };
  const { vault, reason } = await this._freshVault();
  if (!vault) return { ok: false, reason };
  const next = addAccount(vault, { user, pass, otpSecret: secret });
  if (!next) return { ok: false, reason: 'full' };
  return this._commitVault(next, sessionCred ? sessionCred.user : vault.accounts[0].user);
};

AutoLogin.prototype.removeAccount = async function(user) {
  const { vault, reason } = await this._freshVault();
  if (!vault) return { ok: false, reason };
  const next = removeAccount(vault, user);
  if (!next) return { ok: false, reason: 'last' };
  return this._commitVault(next, sessionCred && sessionCred.user);
};

// 換成用這一組，下次連線生效。密碼管理員裡的東西不動，只改這台記的帳號名。
AutoLogin.prototype.useAccount = function(user) {
  const vault = sessionCred && sessionCred.vault;
  const account = findAccount(vault, user);
  if (!account) return { ok: false, reason: 'noBase' };
  // 新的這一組還沒真的登入過：登不進去就用回原本的（_onRejected），不然以後每次開網頁都拿錯的密碼去試。
  if (!this._fallback) this._fallback = sessionCred.user;
  if (this._fallback === account.user) this._fallback = null;
  this._hold(vault, account, { legacy: sessionCred.legacy, needsStore: false });
  return { ok: true };
};

// 自動登入的帳密被 PTT 退回來。剛換過來的 ⇒ 換回原本那一組（下次連線生效；不自己再試，連續失敗會被 PTT 鎖）。
AutoLogin.prototype._onRejected = function() {
  const back = this._fallback;
  this._fallback = null;
  if (!back || !this._sentPass || !this.useAccount(back).ok) return;
  this._fallback = null;
  this._app.onAccountRejected?.(this._user, back);
};

// 密碼管理員裡那一筆已經被使用者刪了，這台卻還記著用過多組 ⇒ 忘掉，設定頁回到一組帳號那三格重新填。讀不到分不出是
// 刪了還是取消了選單，所以只在使用者自己按的時候做；密碼管理員不動，那一筆其實還在的話下次讀到就恢復。
AutoLogin.prototype.forgetAccounts = function() {
  if (sessionCred && sessionCred.vault) sessionCred = null;
  this._fallback = null;
  writeActiveUser('');
};

// PTT 正停在輸入帳號那一行。
AutoLogin.prototype.atAccountPrompt = function() {
  const screen = this._readScreen();
  return ACCOUNT_PROMPTS.some(m => screen.includes(m));
};

// 首頁、登出後可以直接換成哪幾組：current（不知道就當是自動登入用的那一組）以外的。只有一組、自動登入關著或這一頁停用了 ⇒ 空的（換了也不會登入）。
AutoLogin.prototype.switchTargets = function(current) {
  const values = readValuesWithDefault();
  const { users, active } = this.accounts();
  if (!values.autoLogin || this._suspended || users.length < 2) return [];
  return users.filter(u => u.toLowerCase() !== String(current || active).toLowerCase());
};

// 設定頁那三格（單組）關閉時要存的一筆。密碼管理員裡其實已經是多組（別台裝置加的、這台還沒讀過）⇒ 加進去，
// 不能拿單組蓋掉。
AutoLogin.prototype.storeFromForm = async function(cred) {
  if (isMulti()) return;
  const saved = await peekStoredCredential();
  if (!saved || !saved.password.startsWith(CRED_VAULT_PREFIX)) return storeCredential(cred);
  const vault = vaultFromStored(saved);
  const { password, otpSecret } = unpackCredential(cred.password);
  const next = vault && addAccount(vault, { user: cred.id, pass: password, otpSecret });
  if (next) await this._commitVault(next, cred.id);
};

// Debug 錄製要遮的：每一組的帳號、密碼、密鑰。
AutoLogin.prototype.redactions = function() {
  const list = (sessionCred && sessionCred.vault && sessionCred.vault.accounts) || [];
  return { ids: list.map(a => a.user), secrets: list.flatMap(a => [a.pass, a.otpSecret]).filter(Boolean) };
};

// Login succeeded and the browser store either doesn't have these credentials
// yet (legacy plaintext) or holds a copy without the OTP secret → offer to
// save/update them. Plaintext is wiped later, on a successful get().
AutoLogin.prototype._maybeMigrate = function() {
  if (!(this._usedLegacy || this._needsStore) || !credentialStoreAvailable()) return;
  if (sessionCred && sessionCred.keepSaved) return;
  if (isMulti()) {
    // 整筆一起存；手上沒有完整清單（讀不到那一筆、用明文登入的）就不存，存了會把其他帳號蓋掉。
    const vault = sessionCred && sessionCred.vault;
    if (findAccount(vault, this._user)) storeCredential(storedFromVault(vault)).catch(() => {});
    return;
  }
  storeCredential({
    id: this._user,
    password: packCredential(this._pass, this._otpSecret)
  }).catch(() => {});
};

AutoLogin.prototype.start = async function() {
  this.stop(); // clear any previous run (reconnect)
  const seq = (this._seq = (this._seq || 0) + 1);
  // 連線剛 open、還沒收到任何資料：畫面上有東西就是殘影。
  this._residue = !!this._readScreen().trim();
  this._residueRecv = '';
  // PTT 的登入封鎖（login_block.js）：再登入只會延長封鎖 ⇒ 本頁剩下的時間都不替使用者登入。
  if (this._suspended) {
    this._app.debugRecorder?.log('autoLogin.suspended');
    return;
  }

  const v = readValuesWithDefault();
  if (!v.autoLogin) return;
  this._app.debugRecorder?.log('autoLogin.start');
  const cred = await this._resolveCredential(v);
  // A newer start() may have begun while the credential chooser was open.
  if (!cred || seq !== this._seq) return;
  this._user = cred.user;
  this._pass = cred.pass;
  this._otpSecret = cred.otpSecret || '';
  this._usedLegacy = !!cred.legacy;
  this._needsStore = !!cred.needsStore;
  this._dupConn = v.autoLoginDupConn === 'Y' ? 'Y' : 'N';
  this._skipWelcome = !!v.autoLoginSkipWelcome;

  this._done = false;
  this._sentUser = false;
  this._sentPass = false;
  this._answeredDup = false;
  this._answeredErr = false;
  this._sawOtpPrompt = false;
  this._otpPending = false;
  this._otpAttempts = 0;
  this._otpLastCounter = -1;
  this._otpLastCode = '';
  this._otpSentAt = 0;
  this._otpPromise = null;
  this._lastActionAt = 0;
  this._answeredScreen = null;
  this._deadline = Date.now() + MAX_DURATION_MS;
  this._watchSettle();
  this._poll();
};

// 本頁不再自動登入（重新整理網頁才恢復）。看到 PTT 的登入封鎖畫面時呼叫。
AutoLogin.prototype.suspend = function() {
  this._suspended = true;
  this.stop();
};

AutoLogin.prototype.isSuspended = function() {
  return !!this._suspended;
};

AutoLogin.prototype.stop = function() {
  this._done = true;
  if (this._timer) {
    clearTimeout(this._timer);
    this._timer = null;
  }
};

AutoLogin.prototype._poll = function() {
  if (this._done) return;
  if (Date.now() > this._deadline) {
    this.stop();
    return;
  }
  try {
    this._tick();
  } catch (e) {
    // ignore transient read/send errors and keep polling
  }
  if (!this._done) {
    this._timer = setTimeout(this._poll.bind(this), POLL_MS);
  }
};

// Read the whole screen straight from the term buffer (current frame).
AutoLogin.prototype._readScreen = function() {
  const buf = this._app.buf;
  const lines = [];
  for (let r = 0; r < buf.rows; r++) {
    lines.push(buf.getRowText(r, 0, buf.cols));
  }
  return lines.join('\n');
};

AutoLogin.prototype._cursorRow = function() {
  const buf = this._app.buf;
  return buf.getRowText(buf.cur_y, 0, buf.cols);
};

// Account/password + text answers go through sendData (converts to Big5).
AutoLogin.prototype._send = function(str) {
  this._answeredScreen = this._readScreen();
  this._app.sendData(str);
  this._lastActionAt = Date.now();
};

// Two-factor step. Returns true when it owns this tick (the caller must not
// fall through to the later prompts).
//
// Computing a TOTP needs WebCrypto, which is async while _tick is not, so the
// send happens in a promise guarded by _otpPending; _otpPromise is also the
// seam the unit tests await.
AutoLogin.prototype._handleOtp = function(screen) {
  // Out of tries: the server has dropped us back to the account prompt, so any
  // further key would be typed into the account field.
  if (OTP_LOCKED.some(m => screen.includes(m))) {
    console.warn('auto_login: 2FA locked out (too many failed codes)');
    this.stop();
    return true;
  }

  if (!OTP_PROMPT_MARKERS.some(m => screen.includes(m))) return false;

  if (!this._sawOtpPrompt) {
    this._sawOtpPrompt = true;
    // Waiting out a 30s window can exceed the normal budget.
    this._deadline = Math.max(this._deadline, Date.now() + OTP_EXTRA_MS);
  }

  if (this._otpPending) return true;

  // No usable secret → hand the keyboard back with the prompt still on screen.
  // This is the documented opt-out for people who don't want the secret stored
  // in a password manager, so it must not type anything: a stray key counts as
  // a wrong code and burns one of the server's attempts (logind: 3, then disconnect).
  if (!isValidOtpSecret(this._otpSecret)) {
    console.warn(
      'auto_login: 2FA prompt but no usable OTP secret — handing over to the user'
    );
    this.stop();
    return true;
  }

  const failed = screen.includes(OTP_BAD_CODE);
  if (failed && this._otpAttempts >= MAX_OTP_ATTEMPTS) {
    console.warn(
      'auto_login: 2FA code rejected on every clock-skew step — handing over to the user'
    );
    this.stop();
    return true;
  }
  // Requiring the explicit「驗證碼錯誤」line (rather than "the prompt is still
  // there") avoids re-sending while the server is still checking the previous
  // code; the gap guards against the rejection line lingering on screen.
  const shouldSend =
    this._otpAttempts === 0 ||
    (failed && Date.now() - this._otpSentAt >= OTP_RETRY_GAP_MS);
  if (!shouldSend) return true;

  const skew = OTP_SKEW_STEPS[this._otpAttempts] || 0;
  // Don't send a code that expires in flight (step 0 only — see OTP_MIN_REMAIN_MS).
  if (skew === 0 && totpRemainingMs() < OTP_MIN_REMAIN_MS) return true;

  this._otpPending = true;
  const seq = this._seq;
  const atMs = Date.now() + skew * TOTP_PERIOD_SEC * 1000;
  this._otpPromise = totpCode(this._otpSecret, { atMs })
    .then(code => {
      if (this._done || seq !== this._seq) return;
      if (this._app.connectState !== 1) return;
      // The screen may have moved on while we were hashing.
      if (!OTP_PROMPT_MARKERS.some(m => this._readScreen().includes(m))) return;
      this._otpLastCounter = totpCounter(atMs);
      this._otpAttempts++;
      // Crossing a window boundary between two steps can make the next step
      // land on the code we just sent. Burn the step rather than the server's
      // attempt budget: the next poll moves on to the following step.
      if (code === this._otpLastCode) return;
      this._otpLastCode = code;
      this._otpSentAt = Date.now();
      this._send(code + '\r');
    })
    .catch(e => {
      console.warn('auto_login: TOTP generation failed', e);
      this.stop();
    })
    .finally(() => {
      this._otpPending = false;
    });
  return true;
};

// 登入完了就收手，回傳有沒有收。主功能表可能一閃而過（使用者馬上按了鍵）⇒ 每次重畫就問一次（_onFrame），
// 靜止時、輪詢時再問是保底。
AutoLogin.prototype._finishIfLoggedIn = function(screen) {
  // Reached the main menu → login finished, detach.
  // 密碼要是我們送的才存：帳號選擇器開著（start 還沒開始輪詢）或等密碼時，使用者可能自己登入完，
  // 手上這組從沒驗證過（可能是錯的、或別的帳號）。
  //
  // 超額信箱：登入後 PTT 不進主功能表，vmsg「…超出上限, 請整理」後直接 m_read() 進信件列表，
  // 遠超上限時離開又 vmsg 再進（mbbsd.c#check_mailbox_quota；upstream babcbce 把門檻從 50 倍
  // 降到 15 倍）。進了信件列表＝登入已完成、之後是使用者自己在操作 ⇒ 收手，不再代按「任意鍵」
  // （不然那則提醒使用者看不到，也會跟使用者自己按的鍵重複送）。
  if (!MAIN_MENU.some(m => screen.includes(m)) &&
      !(this._sentPass && isMailListRows(screen.split('\n')))) return false;
  if (this._sentPass) {
    this._maybeMigrate();
    this._fallback = null;
  }
  this.stop();
  return true;
};

AutoLogin.prototype._watchSettle = function() {
  const buf = this._app.buf;
  if (this._watching || !buf || !buf.addEventListener) return;
  this._watching = true;
  buf.addEventListener('change', () => this._onFrame());
  buf.addEventListener('screenSettled', () => this._onSettled());
};

// 畫面靜止了，而且跟上次送鍵時不一樣（PTT 回應了）⇒ 馬上走下一步，不等輪詢與間隔：每一步白等約 1 秒，
// 登入要走五、六步，網路來回加起來卻只有零點幾秒。畫面沒變（只移了游標）⇒ 交給輪詢，同一個提問不會連答兩次。
AutoLogin.prototype._onSettled = function() {
  if (this._done || this._app.connectState !== 1) return;
  if (!this._lastActionAt || this._readScreen() !== this._answeredScreen) this._tick(true);
};

// responded：畫面已經靜止而且換過了（_onSettled），不必等間隔。
AutoLogin.prototype._tick = function(responded) {
  if (this._app.connectState !== 1) return;
  // 新連線還沒清畫面：畫面是殘影，不判斷也不送鍵；只認這條連線自己送來的封鎖訊息。
  if (this._residue) {
    if (this.loginBlockSeen()) this.suspend();
    return;
  }
  const screen = this._readScreen();
  if (!screen.trim()) return;

  // PTT 的登入封鎖畫面：一個鍵都不再送（再試會延長封鎖），本頁之後也不再自動登入。
  if (isLoginBlockText(screen)) {
    this.suspend();
    return;
  }

  if (this._finishIfLoggedIn(screen)) return;

  if (this._sentPass && needsUserAfterPassword(screen)) {
    this.stop();
    return;
  }

  // Throttle repeatable prompts so a slow screen transition isn't double-answered.
  if (!responded && Date.now() - this._lastActionAt < ACTION_COOLDOWN_MS) return;

  // 剛靜止就回答時，提問只認游標那一列：PTT 由上往下只重畫有變的字，網路卡一下就會停在畫到一半，上一頁底列的
  // 「按任意鍵」還在、公告裡也可能有「密碼」；游標停在提問那一列才是畫完了在等。認不出就留給輪詢。
  const asked = responded ? this._cursorRow() : screen;

  // 1. Account prompt.
  if (!this._sentUser &&
      ACCOUNT_PROMPTS.some(m => asked.includes(m))) {
    this._sentUser = true;
    this._send(this._user + '\r');
    return;
  }

  // 2. Password prompt.
  if (this._sentUser && !this._sentPass && asked.includes('密碼')) {
    this._sentPass = true;
    this._send(this._pass + '\r');
    return;
  }

  // 3. Two-factor (TOTP) prompt. Purely reactive: with PTT's U_2FA_NEWIP mode
  // the server skips this entirely when the source IP matches lasthost, so the
  // steps below must keep gating on _sentPass alone — adding an _sentOtp
  // condition would deadlock every login that never sees this prompt.
  if (this._sentPass && this._handleOtp(screen)) return;

  // 4. Duplicate login → answer per preference. One-shot: the prompt appears at
  // most once per login, and welcome banners may still contain「重複登入」after
  // it's answered — re-sending would leak keys into later screens. The loose
  // 「重複登入」match additionally requires a y/n indicator for the same reason.
  if (this._sentPass && !this._answeredDup &&
      (asked.includes('您想刪除其他重複登入') ||
       (asked.includes('重複登入') && /\[Y\/n\]|\(Y\/N\)/i.test(asked)))) {
    this._answeredDup = true;
    this._send(this._dupConn + '\r');
    return;
  }

  // 5. Keep/clear error-attempt prompts → default no. One-shot, same as #4.
  if (this._sentPass && !this._answeredErr &&
      (asked.includes('您要刪除以上錯誤嘗試') || asked.includes('是否保留') ||
       asked.includes('保留上次') || asked.includes('清除錯誤嘗試'))) {
    this._answeredErr = true;
    this._send('n\r');
    return;
  }

  // 6. Welcome / "press any key" screens → advance (only if enabled).
  if (this._skipWelcome && isWaitingAnyKey(screen) && isWaitingAnyKey(asked)) {
    this._send(' ');
    return;
  }

  // 登入失敗 → 收手（避免重試觸發帳號鎖定，或一路空轉到 timeout）。之後是使用者自己在登入，
  // 可能是別的帳號：繼續輪詢會替那個帳號代打 2FA／重複登入，到主功能表還會存下沒驗證過的帳密。
  if (isLoginFailedScreen(screen, this._sentPass)) {
    this.stop();
    this._onRejected();
  }
};

export default AutoLogin;
