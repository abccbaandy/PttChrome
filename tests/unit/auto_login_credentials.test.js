// @unit-env browser
// Unit guard for auto-login credential resolution and migration
// (AutoLogin._resolveCredential / _maybeMigrate / setSessionCredential,
// src/js/auto_login.js) — previously untested, and now the place where the 2FA
// secret is packed into / unpacked out of the browser credential store
// (src/js/credential_pack.js).
//
// The module keeps a page-lifetime credential cache, so every test starts from
// _resetSessionCredentialForTest()（瀏覽器原生 ESM 不能 vi.resetModules() 重載）。

import { App } from "../../src/js/pttchrome";
import { AutoLogin, _resetSessionCredentialForTest } from "../../src/js/auto_login";
import { packCredential } from "../../src/js/credential_pack";
import { hideCredentialApi, setNavigatorCredentials } from "./helpers/credential_api";
import { DEFAULT_PREFS, readValuesWithDefault } from "../../src/js/pref_storage";

const PREF_KEY = "pttchrome.pref.v1";
const SECRET = "ABCDEFGHIJKLMNOP";

const writePrefs = prefs =>
  window.localStorage.setItem(
    PREF_KEY,
    JSON.stringify({ values: { ...DEFAULT_PREFS, autoLogin: true, ...prefs } })
  );

// Install a fake Credential Management API. `stored` is what get() resolves to
// (null = "the store has nothing"); pass supported:false to simulate
// Firefox/Safari.
function installCredentialApi({ stored = null, supported = true } = {}) {
  const calls = { stored: [] };
  if (!supported) {
    hideCredentialApi();
    return calls;
  }
  window.PasswordCredential = class PasswordCredential {
    constructor({ id, password, name }) {
      Object.assign(this, { id, password, name });
    }
  };
  setNavigatorCredentials({
    get: vi.fn(async () => stored),
    store: vi.fn(async cred => {
      calls.stored.push(cred);
      return cred;
    })
  });
  return calls;
}

async function freshAutoLogin() {
  _resetSessionCredentialForTest();
  return new AutoLogin({ connectState: 1 });
}

beforeEach(() => {
  window.localStorage.clear();
  hideCredentialApi();
});

describe("_resolveCredential: browser store", () => {
  test("unpacks a packed credential and clears every local copy", async () => {
    installCredentialApi({
      stored: { id: "testuser", password: packCredential("secretpass", SECRET) }
    });
    writePrefs({
      autoLoginUser: "olduser",
      autoLoginPassword: "oldpass",
      autoLoginOtpSecret: SECRET
    });

    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());

    expect(cred).toMatchObject({
      user: "testuser",
      pass: "secretpass",
      otpSecret: SECRET,
      legacy: false,
      needsStore: false
    });
    const v = readValuesWithDefault();
    expect(v.autoLoginUser).toBe("");
    expect(v.autoLoginPassword).toBe("");
    expect(v.autoLoginOtpSecret).toBe("");
  });

  // The upgrade path: the password was saved before 2FA support existed, so the
  // secret lives on this machine only. Clearing it here would lose it for good.
  test("a bare password keeps the local secret and asks to re-store", async () => {
    installCredentialApi({ stored: { id: "testuser", password: "secretpass" } });
    writePrefs({ autoLoginOtpSecret: SECRET });

    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());

    expect(cred).toMatchObject({
      user: "testuser",
      pass: "secretpass",
      otpSecret: SECRET,
      needsStore: true
    });
    expect(readValuesWithDefault().autoLoginOtpSecret).toBe(SECRET);
  });

  test("a bare password with no local secret leaves 2FA unconfigured", async () => {
    installCredentialApi({ stored: { id: "testuser", password: "secretpass" } });
    writePrefs({ autoLoginUser: "testuser", autoLoginPassword: "secretpass" });

    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());

    expect(cred).toMatchObject({ otpSecret: "", needsStore: false });
    expect(readValuesWithDefault().autoLoginUser).toBe("");
  });
});

describe("_resolveCredential: fallbacks", () => {
  test("without the Credential API the local plaintext (incl. secret) is used and kept", async () => {
    installCredentialApi({ supported: false });
    writePrefs({
      autoLoginUser: "testuser",
      autoLoginPassword: "secretpass",
      autoLoginOtpSecret: SECRET
    });

    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());

    expect(cred).toMatchObject({
      user: "testuser",
      pass: "secretpass",
      otpSecret: SECRET,
      legacy: true
    });
    expect(readValuesWithDefault().autoLoginPassword).toBe("secretpass");
    expect(readValuesWithDefault().autoLoginOtpSecret).toBe(SECRET);
  });

  test("an empty store falls back to the local plaintext", async () => {
    installCredentialApi({ stored: null });
    writePrefs({ autoLoginUser: "testuser", autoLoginPassword: "secretpass" });

    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());

    expect(cred).toMatchObject({ user: "testuser", legacy: true });
    expect(readValuesWithDefault().autoLoginUser).toBe("testuser");
  });

  test("nothing anywhere → no credential", async () => {
    installCredentialApi({ stored: null });
    writePrefs({});

    const al = await freshAutoLogin();
    expect(await al._resolveCredential(readValuesWithDefault())).toBeNull();
  });
});

describe("setSessionCredential", () => {
  test("caches what PrefModal saved, secret included", async () => {
    installCredentialApi({ stored: { id: "other", password: "otherpass" } });
    const al = await freshAutoLogin();
    al.setSessionCredential("testuser", "secretpass", SECRET);

    // Session cache wins over the browser store (no chooser on reconnect).
    expect(await al._resolveCredential(readValuesWithDefault())).toMatchObject({
      user: "testuser",
      pass: "secretpass",
      otpSecret: SECRET
    });
  });

  // "I only filled in the OTP secret" — the password already lives in the
  // browser store, so it must not be wiped from the cache.
  test("a secret-only update keeps the cached password", async () => {
    const al = await freshAutoLogin();
    al.setSessionCredential("testuser", "secretpass", "");
    al.setSessionCredential("", "", SECRET);

    expect(await al._resolveCredential(readValuesWithDefault())).toMatchObject({
      user: "testuser",
      pass: "secretpass",
      otpSecret: SECRET
    });
  });

  test("an empty call changes nothing", async () => {
    installCredentialApi({ stored: null });
    writePrefs({ autoLoginUser: "testuser", autoLoginPassword: "secretpass" });
    const al = await freshAutoLogin();
    al.setSessionCredential("", "", "");

    expect(await al._resolveCredential(readValuesWithDefault())).toMatchObject({
      user: "testuser",
      legacy: true
    });
  });
});

// 迴歸守護：明文改成「留到 get() 證實才清」之後，啟動路徑（main.jsx 也呼叫
// onValuesPrefChange）若順手把 localStorage 的明文塞進 session cache，
// _resolveCredential 會直接回快取、永遠不呼叫 credentials.get() → 明文永遠清不掉。
// 症狀：設定完帳密、重整、自動登入成功，但設定頁欄位仍留著明文。
describe("App.onValuesPrefChange: 只有設定頁編輯能填 session cache", () => {
  const callWith = (opts) => {
    const setSessionCredential = vi.fn();
    App.prototype.onValuesPrefChange.call(
      { onPrefChange: vi.fn(), autoLogin: { setSessionCredential } },
      {
        autoLogin: true,
        autoLoginUser: "testuser",
        autoLoginPassword: "secretpass",
        autoLoginOtpSecret: SECRET
      },
      opts
    );
    return setSessionCredential;
  };

  test("啟動／雲端路徑（無 opts）不快取", () => {
    expect(callWith(undefined)).not.toHaveBeenCalled();
  });

  test("設定頁存檔路徑（fromPrefModal）才快取，且帶著密鑰", () => {
    expect(callWith({ fromPrefModal: true })).toHaveBeenCalledWith(
      "testuser",
      "secretpass",
      SECRET
    );
  });
});

describe("_maybeMigrate", () => {
  const migrateWith = async (props, api) => {
    const calls = installCredentialApi(api);
    const al = await freshAutoLogin();
    Object.assign(al, {
      _user: "testuser",
      _pass: "secretpass",
      _otpSecret: "",
      _usedLegacy: false,
      _needsStore: false,
      ...props
    });
    al._maybeMigrate();
    return calls;
  };

  test("legacy login with a secret stores the packed credential", async () => {
    const calls = await migrateWith({ _usedLegacy: true, _otpSecret: SECRET });
    expect(calls.stored).toHaveLength(1);
    expect(calls.stored[0].id).toBe("testuser");
    expect(calls.stored[0].password).toBe(packCredential("secretpass", SECRET));
  });

  test("legacy login without a secret stores the bare password", async () => {
    const calls = await migrateWith({ _usedLegacy: true });
    expect(calls.stored[0].password).toBe("secretpass");
  });

  // The store already had the password but not the secret → re-store so the
  // browser offers "update password".
  test("needsStore alone triggers the re-store", async () => {
    const calls = await migrateWith({ _needsStore: true, _otpSecret: SECRET });
    expect(calls.stored[0].password).toBe(packCredential("secretpass", SECRET));
  });

  test("nothing to do → no store() call", async () => {
    const calls = await migrateWith({});
    expect(calls.stored).toHaveLength(0);
  });

  test("no Credential API → no crash, no store", async () => {
    const calls = await migrateWith(
      { _usedLegacy: true, _otpSecret: SECRET },
      { supported: false }
    );
    expect(calls.stored).toHaveLength(0);
  });
});

// 帳號選擇器開著時使用者可以自己先登入：start() 等選擇器關掉才開始看畫面，那時已經在主功能表，
// 我們手上的帳密一次都沒送過（可能是打錯的、或別的帳號）⇒ 不能叫密碼管理員存起來。
describe("到主功能表時的存檔：帳密要真的送過", () => {
  const MAIN = "【主功能表】                 批踢踢實業坊";
  async function runTo(screenOf) {
    writePrefs({ autoLoginUser: "testuser", autoLoginPassword: "wrongpass" });
    const calls = installCredentialApi({ stored: null });
    const al = await freshAutoLogin();
    let screen = "";
    al._readScreen = () => screen;
    al._app = { connectState: 1, sendData: vi.fn() };
    const started = al.start();
    await screenOf((s) => (screen = s), al, started);
    al.stop();
    return calls;
  }

  test("選擇器還開著時使用者自己登入完 ⇒ 不存", async () => {
    const calls = await runTo(async (show, al, started) => {
      show(MAIN);
      await started;
      expect(al._done).toBe(true); // 仍然收手
    });
    expect(calls.stored).toEqual([]);
  });

  test("只代打了帳號、密碼是使用者自己打的 ⇒ 不存", async () => {
    const calls = await runTo(async (show, al, started) => {
      show("請輸入代號，或以 new 註冊:");
      await started;
      expect(al._app.sendData).toHaveBeenCalledWith("testuser\r");
      show(MAIN);
      al._tick();
    });
    expect(calls.stored).toEqual([]);
  });

  test("對照：帳密都是我們送的 ⇒ 照存", async () => {
    const calls = await runTo(async (show, al, started) => {
      show("請輸入代號，或以 new 註冊:");
      await started;
      al._lastActionAt = 0;
      show("請輸入您的密碼:");
      al._tick();
      show(MAIN);
      al._tick();
    });
    expect(calls.stored).toHaveLength(1);
  });
});

// Android APK：WebView 沒有 PasswordCredential，密碼管理員走原生 bridge
// （android_bridge.js / credential_store.js）。以前在 APK 裡一律退回「無憑證」。
describe("Android APK (native Credential Manager bridge)", () => {
  function installAndroid(reply) {
    const listeners = [];
    const sent = [];
    window.__PTT_ANDROID__ = { site: "wstelnet://127.0.0.1:1/bbs/t" };
    window.PttAndroid = {
      postMessage: str => {
        const msg = JSON.parse(str);
        sent.push(msg);
        const out = { id: msg.id, ...reply(msg) };
        queueMicrotask(() =>
          listeners.forEach(fn => fn({ data: JSON.stringify(out) }))
        );
      },
      addEventListener: (t, fn) => listeners.push(fn)
    };
    return sent;
  }

  afterEach(() => {
    delete window.__PTT_ANDROID__;
    delete window.PttAndroid;
  });

  test("resolves the credential from the native password manager", async () => {
    installAndroid(() => ({
      ok: true,
      user: "testuser",
      password: packCredential("secretpass", SECRET)
    }));
    writePrefs({ autoLoginUser: "olduser", autoLoginPassword: "oldpass" });

    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());

    expect(cred).toMatchObject({
      user: "testuser",
      pass: "secretpass",
      otpSecret: SECRET,
      legacy: false
    });
    expect(readValuesWithDefault().autoLoginPassword).toBe("");
  });

  test("cancelled chooser falls back to local plaintext", async () => {
    installAndroid(() => ({ ok: false }));
    writePrefs({ autoLoginUser: "u", autoLoginPassword: "p" });
    const al = await freshAutoLogin();
    const cred = await al._resolveCredential(readValuesWithDefault());
    expect(cred).toMatchObject({ user: "u", pass: "p", legacy: true });
  });

  test("legacy login is offered to the native store (packed)", async () => {
    const sent = installAndroid(() => ({ ok: true }));
    const al = await freshAutoLogin();
    Object.assign(al, {
      _user: "testuser",
      _pass: "secretpass",
      _otpSecret: SECRET,
      _usedLegacy: true,
      _needsStore: false
    });
    al._maybeMigrate();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      op: "storePassword",
      user: "testuser",
      password: packCredential("secretpass", SECRET)
    });
  });
});
