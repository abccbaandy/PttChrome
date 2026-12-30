// 自動登入的多組帳號（AutoLogin 的 accounts／addAccount／removeAccount／useAccount／storeFromForm 與補存）。
// 密碼管理員用一個照 Chrome 行為的替身：同一個網站一筆就自動給，兩筆以上要使用者選（無聲讀法拿不到）。
// 最重要的承諾：原本存好的那一組照樣自動登入、不會被蓋掉或弄丟。
import { AutoLogin, _resetSessionCredentialForTest } from '../../src/js/auto_login';
import { packCredential, packVault, unpackVault } from '../../src/js/credential_pack';
import { DEFAULT_PREFS, readValuesWithDefault } from '../../src/js/pref_storage';
import { STORAGE_KEYS } from '../../src/js/user_data_keys';

const SECRET = 'ABCDEFGHIJKLMNOP';
const SECRET2 = 'QRSTUVWXYZ234567';
const acc = (user, pass = 'pw-' + user, otpSecret = '') => ({ user, pass, otpSecret });

let pm; // { entries: Map, choosers, accept, cancel, autoSignIn }
let logs;

function install() {
  const data = new Map();
  const localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => void data.set(k, String(v)),
    removeItem: (k) => void data.delete(k),
    clear: () => data.clear()
  };
  pm = { entries: new Map(), choosers: 0, accept: true, cancel: false, autoSignIn: true, stored: [] };
  class PasswordCredential {
    constructor(o) {
      Object.assign(this, o);
    }
  }
  vi.stubGlobal('window', { localStorage, PasswordCredential });
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('navigator', {
    credentials: {
      get: async ({ mediation }) => {
        const all = [...pm.entries].map(([id, password]) => ({ id, password }));
        if (!all.length) return null;
        if (all.length === 1 && pm.autoSignIn) return all[0];
        if (mediation === 'silent') return null;
        pm.choosers++;
        return pm.cancel ? null : all[0];
      },
      store: async ({ id, password }) => {
        pm.stored.push({ id, password });
        if (pm.accept) pm.entries.set(id, password);
      }
    }
  });
}
const writePrefs = (p) =>
  window.localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify({ values: { ...DEFAULT_PREFS, autoLogin: true, ...p } }));

// 一次「開網頁」：頁面快取沒了，密碼管理員與 localStorage 留著。
const openPage = async () => {
  _resetSessionCredentialForTest();
  const al = new AutoLogin({ connectState: 1 });
  al.cred = await al._resolveCredential(readValuesWithDefault());
  return al;
};
// 用現在這一組登入成功（到了主功能表）。
const loggedIn = async (al) => {
  const c = al.cred;
  Object.assign(al, { _user: c.user, _pass: c.pass, _otpSecret: c.otpSecret, _usedLegacy: !!c.legacy, _needsStore: !!c.needsStore });
  al._maybeMigrate();
  await Promise.resolve();
};
const saved = (id) => unpackVault(pm.entries.get(id));

beforeEach(() => {
  install();
  logs = [];
  for (const m of ['info', 'warn', 'error', 'log']) vi.spyOn(console, m).mockImplementation((...a) => void logs.push(a.join(' ')));
});
afterEach(() => {
  // 帳號、密碼、密鑰不可以出現在 console。
  expect(logs.join('\n')).not.toMatch(/pw-|first|second|third|ABCDEFGH|QRSTUVWX/);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('本來就存好的那一組', () => {
  test.each([
    ['裸密碼', 'pw-first', ''],
    ['帶密鑰', packCredential('pw-first', SECRET), SECRET]
  ])('%s：照樣自動登入，密碼管理員、本機都沒有被動過', async (_n, password, otpSecret) => {
    pm.entries.set('first', password);
    const al = await openPage();
    expect(al.cred).toMatchObject({ user: 'first', pass: 'pw-first', otpSecret, legacy: false, needsStore: false });
    await loggedIn(al);
    expect(pm.stored).toEqual([]);
    expect(pm.choosers).toBe(0);
    expect(window.localStorage.getItem(STORAGE_KEYS.autoLoginActive)).toBeNull();
    expect(al.accounts()).toEqual({ loaded: true, multi: false, users: ['first'], active: 'first' });
  });
});

describe('加第二組', () => {
  test('還是只有一筆、下次開網頁不用選；加了不會換掉現在用的', async () => {
    pm.entries.set('first', packCredential('pw-first', SECRET));
    const al = await openPage();
    expect(await al.addAccount(acc('second', 'pw-second', SECRET2))).toEqual({ ok: true });
    expect([...pm.entries.keys()]).toEqual(['first']);
    expect(saved('first')).toEqual([acc('first', 'pw-first', SECRET), acc('second', 'pw-second', SECRET2)]);

    const next = await openPage();
    expect(next.cred).toMatchObject({ user: 'first', pass: 'pw-first', otpSecret: SECRET });
    expect(pm.choosers).toBe(0);
  });

  test('改用第二組：下次開網頁登入它，第一組還在；別台裝置照樣用第一組', async () => {
    pm.entries.set('first', 'pw-first');
    const al = await openPage();
    await al.addAccount(acc('second'));
    expect(al.useAccount('second')).toEqual({ ok: true });
    expect((await openPage()).cred).toMatchObject({ user: 'second', pass: 'pw-second' });
    expect(saved('first')).toEqual([acc('first'), acc('second')]);
    // 本機只記帳號名。
    expect(window.localStorage.getItem(STORAGE_KEYS.autoLoginActive)).toBe('second');
    window.localStorage.clear();
    expect((await openPage()).cred).toMatchObject({ user: 'first', pass: 'pw-first' });
  });

  test('使用者沒按「更新」：原本那一組原封不動，下次照舊', async () => {
    pm.entries.set('first', 'pw-first');
    const al = await openPage();
    pm.accept = false;
    await al.addAccount(acc('second'));
    expect(pm.entries.get('first')).toBe('pw-first');
    const next = await openPage();
    expect(next.cred).toMatchObject({ user: 'first', pass: 'pw-first' });
    expect(next.accounts().multi).toBe(false);
  });

  test('讀不到原本的那一筆（取消選單）⇒ 什麼都不存', async () => {
    pm.entries.set('first', 'pw-first');
    const al = await openPage();
    pm.autoSignIn = false;
    pm.cancel = true;
    expect(await al.addAccount(acc('second'))).toEqual({ ok: false, reason: 'cancelled' });
    expect(pm.stored).toEqual([]);
  });

  test('還沒有存好的帳號、內容不合 ⇒ 不存', async () => {
    const al = await openPage();
    expect(await al.addAccount(acc('second'))).toEqual({ ok: false, reason: 'noBase' });
    expect(await al.addAccount(acc('1bad'))).toMatchObject({ reason: 'badUser' });
    expect(await al.addAccount(acc('second', ''))).toMatchObject({ reason: 'noPass' });
    expect(await al.addAccount(acc('second', 'pw-second', 'NOPE'))).toMatchObject({ reason: 'badSecret' });
    expect(pm.stored).toEqual([]);
  });

  test('第一組還只有本機明文 ⇒ 兩組一起存；確認密碼管理員真的有了才清明文', async () => {
    writePrefs({ autoLoginUser: 'first', autoLoginPassword: 'pw-first', autoLoginOtpSecret: SECRET });
    const al = await openPage();
    await al.addAccount(acc('second'));
    expect(readValuesWithDefault().autoLoginPassword).toBe('pw-first');
    expect(saved('first')).toEqual([acc('first', 'pw-first', SECRET), acc('second')]);
    await openPage();
    expect(readValuesWithDefault()).toMatchObject({ autoLoginUser: '', autoLoginPassword: '', autoLoginOtpSecret: '' });
  });

  test('手上的清單舊了（別台裝置剛加過）⇒ 以密碼管理員現在的為準，不會蓋掉', async () => {
    pm.entries.set('first', 'pw-first');
    const al = await openPage();
    pm.entries.set('first', packVault([acc('first'), acc('third')]));
    await al.addAccount(acc('second'));
    expect(saved('first').map((a) => a.user)).toEqual(['first', 'third', 'second']);
  });
});

describe('移除', () => {
  test('移掉使用中的 ⇒ 換回第一組；剩原本那一組時存回原本的格式', async () => {
    pm.entries.set('first', packVault([acc('first'), acc('second')]));
    const al = await openPage();
    al.useAccount('second');
    expect(await al.removeAccount('second')).toEqual({ ok: true });
    expect(pm.entries.get('first')).toBe('pw-first');
    expect(al.accounts()).toEqual({ loaded: true, multi: false, users: ['first'], active: 'first' });
    expect((await openPage()).cred).toMatchObject({ user: 'first', pass: 'pw-first' });
  });

  test('移掉第一組 ⇒ 剩下的登入得進去，那一筆的名字不變', async () => {
    pm.entries.set('first', packVault([acc('first'), acc('second')]));
    await (await openPage()).removeAccount('first');
    expect([...pm.entries.keys()]).toEqual(['first']);
    expect((await openPage()).cred).toMatchObject({ user: 'second', pass: 'pw-second' });
    expect(pm.choosers).toBe(0);
  });

  test('最後一組不能移', async () => {
    pm.entries.set('first', 'pw-first');
    expect(await (await openPage()).removeAccount('first')).toEqual({ ok: false, reason: 'last' });
    expect(pm.entries.get('first')).toBe('pw-first');
  });
});

describe('密碼管理員那一筆被使用者刪了', () => {
  test('讀不到 ⇒ 加不進去；重新開始之後填的一組存得進去、下次自動登入', async () => {
    await install2();
    let al = await openPage();
    pm.entries.clear();
    expect(await al.addAccount(acc('third'))).toEqual({ ok: false, reason: 'cancelled' });
    al = await openPage();
    expect(al.accounts()).toMatchObject({ loaded: false, multi: true });
    al.forgetAccounts();
    expect(al.accounts()).toMatchObject({ loaded: false, multi: false });
    await al.storeFromForm({ id: 'third', password: 'pw-third' });
    al = await openPage();
    expect(al.cred).toMatchObject({ user: 'third', pass: 'pw-third' });
    expect(al.accounts().multi).toBe(false);
  });

  test('其實只是取消了選單 ⇒ 那一筆沒動，下次讀到就恢復多組', async () => {
    await install2();
    const before = pm.entries.get('first');
    let al = await openPage();
    al.forgetAccounts();
    expect(pm.entries.get('first')).toBe(before);
    al = await openPage();
    expect(al.accounts()).toMatchObject({ multi: true, users: ['first', 'second'] });
  });

  test('還有本機明文的那一組留著', async () => {
    writePrefs({ autoLoginUser: 'first', autoLoginPassword: 'pw-first' });
    window.localStorage.setItem(STORAGE_KEYS.autoLoginActive, 'second');
    const al = await openPage();
    al.forgetAccounts();
    expect(al.accounts()).toEqual({ loaded: true, multi: false, users: ['first'], active: 'first' });
  });

  async function install2() {
    writePrefs({});
    pm.entries.set('first', packVault([acc('first'), acc('second')]));
    window.localStorage.setItem(STORAGE_KEYS.autoLoginActive, 'second');
  }
});

describe('不拿單組蓋掉多組', () => {
  const BOTH = [acc('first'), acc('second')];
  const form = { id: 'first', password: 'pw-first-new' };

  test('設定頁關閉時的那一筆：這台知道是多組 ⇒ 不存', async () => {
    pm.entries.set('first', packVault(BOTH));
    const al = await openPage();
    await al.storeFromForm(form);
    expect(saved('first')).toEqual(BOTH);
    // 舊明文也不會變成現在用的那一組。
    al.setSessionCredential('first', 'pw-first-old', '');
    expect((await al._resolveCredential(readValuesWithDefault())).pass).toBe('pw-first');
  });

  test('這台還不知道（別台裝置加的、還沒讀過）⇒ 加進去，其他組還在', async () => {
    pm.entries.set('first', packVault(BOTH));
    _resetSessionCredentialForTest();
    await new AutoLogin({ connectState: 1 }).storeFromForm(form);
    expect(saved('first')).toEqual([acc('first', 'pw-first-new'), acc('second')]);
  });

  test('單組的人照舊：存的就是填的那一筆', async () => {
    pm.entries.set('first', 'pw-first');
    const al = await openPage();
    await al.storeFromForm(form);
    expect(pm.stored).toEqual([form]);
  });

  test('讀不到多組那一筆、用本機明文登入成功 ⇒ 不補存', async () => {
    pm.entries.set('first', packVault(BOTH));
    await openPage(); // 這台記得是多組
    writePrefs({ autoLoginUser: 'first', autoLoginPassword: 'pw-first' });
    pm.autoSignIn = false;
    pm.cancel = true;
    const al = await openPage();
    expect(al.cred).toMatchObject({ user: 'first', legacy: true });
    await loggedIn(al);
    expect(saved('first')).toEqual(BOTH);
  });

  test('只有這台知道的密鑰：登入成功後整筆補存，其他組還在，密鑰存好了才清', async () => {
    pm.entries.set('first', packVault(BOTH));
    writePrefs({ autoLoginOtpSecret: SECRET });
    const al = await openPage();
    expect(al.cred).toMatchObject({ user: 'first', otpSecret: SECRET, needsStore: true });
    expect(readValuesWithDefault().autoLoginOtpSecret).toBe(SECRET);
    await loggedIn(al);
    expect(saved('first')).toEqual([acc('first', 'pw-first', SECRET), acc('second')]);
    await openPage();
    expect(readValuesWithDefault().autoLoginOtpSecret).toBe('');
  });

  test('本機明文是多組裡沒有的帳號 ⇒ 那是唯一一份，不清', async () => {
    pm.entries.set('first', packVault(BOTH));
    writePrefs({ autoLoginUser: 'third', autoLoginPassword: 'pw-third', autoLoginOtpSecret: SECRET });
    const al = await openPage();
    expect(al.cred).toMatchObject({ user: 'first', otpSecret: '' });
    expect(readValuesWithDefault()).toMatchObject({ autoLoginUser: 'third', autoLoginPassword: 'pw-third', autoLoginOtpSecret: SECRET });
  });
});

describe('存的那一筆壞了', () => {
  const BROKEN = packVault([acc('first'), acc('second')]).slice(0, -4);

  test('退回本機明文；沒有明文就不登入，絕不把整包當密碼', async () => {
    pm.entries.set('first', BROKEN);
    expect((await openPage()).cred).toBeNull();
    writePrefs({ autoLoginUser: 'first', autoLoginPassword: 'pw-first' });
    const al = await openPage();
    expect(al.cred).toMatchObject({ user: 'first', pass: 'pw-first', legacy: true });
    await loggedIn(al);
    expect(pm.entries.get('first')).toBe(BROKEN);
  });

  test('加、移除、關閉設定頁都不蓋掉它', async () => {
    pm.entries.set('first', BROKEN);
    const al = await openPage();
    expect(await al.addAccount(acc('second'))).toEqual({ ok: false, reason: 'unreadable' });
    expect(await al.removeAccount('second')).toEqual({ ok: false, reason: 'unreadable' });
    await al.storeFromForm({ id: 'first', password: 'x' });
    expect(pm.entries.get('first')).toBe(BROKEN);
  });
});

test('錄製檔要遮的包含每一組', async () => {
  pm.entries.set('first', packVault([acc('first'), acc('second', 'pw-second', SECRET2)]));
  expect((await openPage()).redactions()).toEqual({ ids: ['first', 'second'], secrets: ['pw-first', 'pw-second', SECRET2] });
});

test('可以直接換成哪幾組：現在這個帳號以外的；自動登入關著、只有一組、這一頁停用了 ⇒ 沒有', async () => {
  writePrefs({});
  pm.entries.set('first', packVault([acc('first'), acc('second'), acc('third')]));
  const al = await openPage();
  expect(al.switchTargets()).toEqual(['second', 'third']);
  // 自己打帳號登入成別組的：照畫面上的帳號算。
  expect(al.switchTargets('Second')).toEqual(['first', 'third']);
  writePrefs({ autoLogin: false });
  expect(al.switchTargets()).toEqual([]);
  writePrefs({});
  al.suspend();
  expect(al.switchTargets()).toEqual([]);
  pm.entries.set('first', 'pw-first');
  expect((await openPage()).switchTargets()).toEqual([]);
});

describe('換過去的帳號登不進去', () => {
  // 自動登入跑一步，畫面是 text。
  const tick = (al, text) => {
    al._readScreen = () => text;
    Object.assign(al, { _user: al.accounts().active, _sentUser: true, _sentPass: true, _done: false });
    al._tick();
  };
  const WRONG = '密碼不對或無此帳號。請檢查大小寫及有無輸入錯誤。\n請輸入代號，或以 guest 參觀，或以 new 註冊:';
  const two = async () => {
    pm.entries.set('first', packVault([acc('first'), acc('second')]));
    const al = await openPage();
    al._app.onAccountRejected = vi.fn();
    return al;
  };

  it('密碼不對 ⇒ 下次連線、下次開網頁都用回原本那一組，並告訴使用者', async () => {
    const al = await two();
    al.useAccount('second');
    tick(al, WRONG);
    expect(al.accounts().active).toBe('first');
    expect(al._app.onAccountRejected).toHaveBeenCalledExactlyOnceWith('second', 'first');
    expect((await openPage()).cred.user).toBe('first');
    expect(pm.stored).toEqual([]);
  });
  it('換過去登入成功過 ⇒ 之後就算登不進去也不換回來', async () => {
    const al = await two();
    al.useAccount('second');
    tick(al, '【主功能表】');
    tick(al, WRONG);
    expect(al.accounts().active).toBe('second');
    expect(al._app.onAccountRejected).not.toHaveBeenCalled();
  });
  it('還沒登入就連換兩次 ⇒ 退回最後一個真的能用的，不是中間那個；沒換過的照舊', async () => {
    pm.entries.set('first', packVault([acc('first'), acc('second'), acc('third')]));
    const al = await openPage();
    al._app.onAccountRejected = vi.fn();
    tick(al, WRONG);
    expect(al._app.onAccountRejected).not.toHaveBeenCalled();
    al.useAccount('second');
    al.useAccount('third');
    tick(al, WRONG);
    expect(al.accounts().active).toBe('first');
  });
});
