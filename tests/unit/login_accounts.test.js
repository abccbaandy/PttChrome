// 多組帳號的打包格式與純函式（src/js/login_accounts.js、credential_pack.js 的 v2）。
import {
  MAX_LOGIN_ACCOUNTS,
  addAccount,
  findAccount,
  isLoginUserId,
  removeAccount,
  storedFromVault,
  vaultFromStored
} from '../../src/js/login_accounts';
import { CRED_VAULT_PREFIX, packCredential, packVault, unpackVault } from '../../src/js/credential_pack';

const SECRET = 'ABCDEFGHIJKLMNOP';
const acc = (user, pass = 'pw-' + user, otpSecret = '') => ({ user, pass, otpSecret });
const roundTrip = (v) => vaultFromStored(storedFromVault(v));

describe('打包', () => {
  test('密碼裡有引號、冒號、反斜線、中文、信封字樣，存進去讀出來都一樣', () => {
    const list = [acc('one', 'a":\\,[]{} :b'), acc('two', '密碼 pttchrome:v1:X:y', SECRET), acc('three', 'pttchrome:v2:[]')];
    expect(unpackVault(packVault(list))).toEqual(list);
  });

  test.each([
    ['截斷', packVault([acc('one'), acc('two')]).slice(0, -5)],
    ['空的', CRED_VAULT_PREFIX],
    ['空清單', CRED_VAULT_PREFIX + '[]'],
    ['不是清單', CRED_VAULT_PREFIX + '{"a":1}'],
    ['其中一組少了密碼', CRED_VAULT_PREFIX + '[["one","x"],["two"]]'],
    ['密碼是空的', CRED_VAULT_PREFIX + '[["one",""]]'],
    ['帳號重複', CRED_VAULT_PREFIX + '[["one","x"],["ONE","y"]]']
  ])('%s ⇒ 整筆不用，不會被當成密碼', (_name, password) => {
    expect(vaultFromStored({ id: 'one', password })).toBeNull();
  });
});

describe('單組：存的內容跟以前一個字都不差', () => {
  test.each([
    ['裸密碼', 'secretpass'],
    ['帶密鑰', packCredential('se:cret', SECRET)]
  ])('%s', (_n, password) => {
    const v = vaultFromStored({ id: 'TestUser', password });
    expect(v.packed).toBe(false);
    expect(storedFromVault(v)).toEqual({ id: 'TestUser', password });
  });

  test('加了第二組又拿掉 ⇒ 回到原本的格式', () => {
    const v = vaultFromStored({ id: 'one', password: packCredential('p', SECRET) });
    const two = roundTrip(addAccount(v, acc('two')));
    expect(two.packed).toBe(true);
    expect(storedFromVault(removeAccount(two, 'two'))).toEqual({ id: 'one', password: packCredential('p', SECRET) });
  });
});

describe('加、更新、移除', () => {
  const base = vaultFromStored({ id: 'One', password: 'p1' });

  test('那一筆的名字不變：換了就變成第二筆、每次都要選', () => {
    const v = addAccount(base, acc('two'));
    expect(storedFromVault(v).id).toBe('One');
    const left = removeAccount(v, 'One');
    expect(storedFromVault(left).id).toBe('One');
    expect(roundTrip(left).accounts).toEqual([acc('two')]);
  });

  test('同名（不分大小寫）＝更新，位置與原本的大小寫不變', () => {
    const v = addAccount(addAccount(base, acc('two')), acc('one', 'new', SECRET));
    expect(v.accounts.map((a) => a.user)).toEqual(['One', 'two']);
    expect(findAccount(v, 'ONE')).toEqual({ user: 'One', pass: 'new', otpSecret: SECRET });
  });

  test('不改動傳進來的那一份', () => {
    addAccount(base, acc('two'));
    addAccount(base, acc('One', 'changed'));
    expect(base.accounts).toEqual([acc('One', 'p1')]);
  });

  test('滿了不加（更新還是可以）；最後一組、不存在的不能拿掉', () => {
    let v = base;
    for (let i = 1; i < MAX_LOGIN_ACCOUNTS; ++i) v = addAccount(v, acc('user' + i));
    expect(addAccount(v, acc('extra'))).toBeNull();
    expect(addAccount(v, acc('user1', 'new'))).not.toBeNull();
    expect(removeAccount(base, 'One')).toBeNull();
    expect(removeAccount(v, 'nobody')).toBeNull();
  });
});

test('帳號格式照 names.c#is_validuserid', () => {
  for (const ok of ['ab', 'Abc123', 'a23456789012']) expect(isLoginUserId(ok)).toBe(true);
  for (const bad of ['', 'a', '1ab', 'a b', 'a2345678901234', 'ab_c', null]) expect(isLoginUserId(bad)).toBe(false);
});
