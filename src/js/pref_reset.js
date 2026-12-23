// @ts-check
// 「全部設回預設值」（設定頁）：哪些設定是使用者自己加的內容，重設時預設保留。
//
// 開關、數值、快捷鍵、版面這類設定一律回預設值；一筆一筆加的名單、自己填的帳密與位址丟了就
// 拿不回來（有雲端同步時其他裝置也跟著沒了），所以確認視窗預設勾「保留我自己加的內容」。
// 新增字串／陣列／物件型的設定要歸類：是使用者的內容就加進 USER_CONTENT_PREFS，否則加進
// tests/unit/pref_reset.test.js 的 RESET_ON_PURPOSE（漏歸類那支測試會紅）。

import { DEFAULT_PREFS } from './pref_storage';
import { parseBlacklist, parseTitleBlacklist } from './comment_parse';

/** @typedef {Record<string, any>} Prefs */

const hasAny = (/** @type {string[]} */ keys) => (/** @type {Prefs} */ v) =>
  keys.some((k) => String(v[k] || '').trim()) ? 1 : 0;

const LOGIN_KEYS = ['autoLoginUser', 'autoLoginPassword', 'autoLoginOtpSecret'];
// 自訂中繼站：sshRelayUrl 的路徑帶這台的 token（docs/ssh.md）。保留也不會害人連不上——用不用它們
// 看 useProxy／connectionProtocol，那兩個照樣回預設值。imgurProxyUrl 沒有這層（圖片代理預設開，
// 填壞的位址留著就繼續壞），所以刻意不在這裡。
const RELAY_KEYS = ['proxyUrl', 'sshRelayUrl'];

/**
 * line＝確認視窗裡排在同一行的組別；count 回幾筆（0＝不列）；labelKey 帶 {0} 的顯示筆數，
 * 其餘（帳密、位址）只說有，不顯示內容。
 * @type {ReadonlyArray<{ keys: string[], line: string, labelKey: string, count: (v: Prefs) => number }>}
 */
export const USER_CONTENT_PREFS = [
  {
    keys: ['blacklist'],
    line: 'blacklist',
    labelKey: 'options_resetKeep_blacklist',
    count: (v) => parseBlacklist(v.blacklist).size
  },
  {
    keys: ['titleBlacklist'],
    line: 'blacklist',
    labelKey: 'options_resetKeep_titleBlacklist',
    count: (v) => new Set(parseTitleBlacklist(v.titleBlacklist)).size
  },
  {
    keys: ['followList'],
    line: 'follow',
    labelKey: 'options_resetKeep_followList',
    count: (v) => parseBlacklist(v.followList).size
  },
  {
    keys: ['followTitleList'],
    line: 'follow',
    labelKey: 'options_resetKeep_followTitleList',
    count: (v) => new Set(parseTitleBlacklist(v.followTitleList)).size
  },
  {
    keys: ['quickSearchCustom'],
    line: 'quickSearch',
    labelKey: 'options_resetKeep_quickSearchCustom',
    count: (v) => (Array.isArray(v.quickSearchCustom) ? v.quickSearchCustom.length : 0)
  },
  {
    keys: LOGIN_KEYS,
    line: 'secret',
    labelKey: 'options_resetKeep_autoLogin',
    count: hasAny(LOGIN_KEYS)
  },
  {
    keys: ['imageUploadToken'],
    line: 'secret',
    labelKey: 'options_resetKeep_imageUploadToken',
    count: hasAny(['imageUploadToken'])
  },
  {
    keys: RELAY_KEYS,
    line: 'relay',
    labelKey: 'options_resetKeep_relay',
    count: hasAny(RELAY_KEYS)
  }
];

export const USER_CONTENT_KEYS = USER_CONTENT_PREFS.flatMap((it) => it.keys);

/**
 * 現在有哪些自己加的內容，照行分組；全部是 0 ⇒ 空陣列（確認視窗不出現勾選項）。
 * @param {Prefs} values
 * @returns {{ labelKey: string, count: number }[][]}
 */
export function userContentLines(values) {
  /** @type {Map<string, { labelKey: string, count: number }[]>} */
  const lines = new Map();
  for (const it of USER_CONTENT_PREFS) {
    const count = it.count(values);
    if (!count) continue;
    const line = lines.get(it.line) || [];
    line.push({ labelKey: it.labelKey, count });
    lines.set(it.line, line);
  }
  return [...lines.values()];
}

/**
 * 重設後要寫入的整份設定。一次算好、呼叫端只寫一次：先清空再把名單寫回去，會讓其他裝置
 * 經雲端同步短暫收到空名單。
 * @param {Prefs} values 重設前的值
 * @param {boolean} keepUserContent
 * @returns {Prefs}
 */
export function resetPrefs(values, keepUserContent) {
  /** @type {Prefs} */
  const next = { ...DEFAULT_PREFS };
  if (!keepUserContent) return next;
  for (const key of USER_CONTENT_KEYS)
    if (values[key] !== undefined) next[key] = values[key];
  return next;
}
