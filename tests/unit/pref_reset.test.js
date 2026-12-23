// 「全部設回預設值」：哪些設定算使用者自己加的內容、重設後寫入的整份設定（js/pref_reset.js）。
// 接線（確認視窗、只寫一次、上傳內容）在 tests/unit/pref_modal_reset.test.jsx。
import {
  USER_CONTENT_KEYS,
  USER_CONTENT_PREFS,
  resetPrefs,
  userContentLines
} from '../../src/js/pref_reset';
import { DEFAULT_PREFS } from '../../src/js/pref_storage';
import { sanitizeForCloud } from '../../src/js/pref_sync_logic';
import { zh_TW } from '../../src/js/zh_TW_messages';
import { en_US } from '../../src/js/en_US_messages';

// 字串／陣列／物件型但**刻意**跟著重設的設定。值是理由。
const RESET_ON_PURPOSE = {
  easyReadingEndSwitchKey: '快捷鍵',
  aidNavBackKey: '快捷鍵',
  deepLinkCopyKey: '快捷鍵',
  unreadJumpKey: '快捷鍵',
  commandPaletteKey: '快捷鍵',
  connectionEncoding: '固定選項',
  connectionProtocol: '固定選項；改壞了連不上，正是要靠重設救回來的',
  imgurProxyUrl: '圖片代理預設開著：填壞的位址留著，重設後圖片還是壞的',
  mouseListClickStart: '固定選項',
  mousePushClickStart: '固定選項',
  mousePushClickEnd: '固定選項',
  fontFace: '外觀',
  termSize: '外觀',
  termSizeMode: '固定選項',
  mobileLayout: '固定選項',
  quickSearchDisabled: '內建快速搜尋的開關（存成被關掉的 id），不是自己加的項目',
  autoLoginDupConn: '固定選項'
};

const CONTENT = {
  blacklist: 'spammer\nTroll\n\nspammer',
  titleBlacklist: '業配\n[廣告]\n業配',
  followList: 'friend',
  followTitleList: '颱風\n地震',
  quickSearchCustom: [{ id: 'c1', name: 'x', urlTemplate: 'https://x/%s', match: 'any', enabled: true }],
  autoLoginUser: 'someone',
  autoLoginPassword: 'hunter2',
  autoLoginOtpSecret: 'ABCDEFGHIJKLMNOP',
  imageUploadToken: 'tok-secret',
  proxyUrl: 'relay.example',
  sshRelayUrl: 'wssh://127.0.0.1:8022/ssh/relay-token'
};

describe('歸類守護', () => {
  test('每個字串／陣列／物件型設定都明確歸類：使用者的內容，或刻意重設', () => {
    const open = Object.keys(DEFAULT_PREFS).filter((k) =>
      ['string', 'object'].includes(typeof DEFAULT_PREFS[k])
    );
    const unclassified = open.filter((k) => !USER_CONTENT_KEYS.includes(k) && !(k in RESET_ON_PURPOSE));
    expect(
      unclassified,
      '新設定要歸類：使用者一筆一筆加的內容或自己填的帳密憑證 ⇒ pref_reset.js#USER_CONTENT_PREFS；其餘 ⇒ 本檔 RESET_ON_PURPOSE'
    ).toEqual([]);
  });

  test('兩份名單沒有腐爛：鍵都存在、不重複、不同時出現在兩邊', () => {
    const all = [...USER_CONTENT_KEYS, ...Object.keys(RESET_ON_PURPOSE)];
    expect(all.filter((k) => !(k in DEFAULT_PREFS))).toEqual([]);
    expect(all.filter((k, i) => all.indexOf(k) !== i)).toEqual([]);
    // 這份素材要跟著名單走，下面的「全部保留」才測得到每一個鍵。
    expect(Object.keys(CONTENT).sort()).toEqual([...USER_CONTENT_KEYS].sort());
  });

  test('使用者內容的預設值都是空的（重設＝真的會丟東西，才需要保留）', () => {
    for (const k of USER_CONTENT_KEYS) expect(DEFAULT_PREFS[k].length, k).toBe(0);
  });

  test('每一組都有中英文字，密碼類的文字不帶筆數位置', () => {
    for (const it of USER_CONTENT_PREFS) {
      for (const msgs of [zh_TW, en_US]) {
        expect(msgs[it.labelKey], it.labelKey).toBeTruthy();
        expect(msgs[it.labelKey].message.includes('{0}'), it.labelKey).toBe(!['secret', 'relay'].includes(it.line));
      }
    }
  });
});

describe('resetPrefs', () => {
  const before = {
    ...DEFAULT_PREFS,
    ...CONTENT,
    fontSize: 32,
    enableEasyReading: false,
    useProxy: true,
    connectionProtocol: 'ssh',
    aidNavBackKey: 'F2',
    quickSearchDisabled: ['google']
  };

  test('保留：開關、數值、快捷鍵回預設，內容與帳密原封不動', () => {
    expect(resetPrefs(before, true)).toEqual({ ...DEFAULT_PREFS, ...CONTENT });
  });

  test('不保留：整份就是預設值', () => {
    expect(resetPrefs(before, false)).toEqual({ ...DEFAULT_PREFS });
  });

  test('舊資料缺某個內容鍵 ⇒ 補預設值，不留 undefined（Firestore 會拒收）', () => {
    const next = resetPrefs({ fontSize: 30 }, true);
    expect(next).toEqual({ ...DEFAULT_PREFS });
  });

  test('不動傳入的物件', () => {
    const copy = structuredClone(before);
    resetPrefs(before, true);
    resetPrefs(before, false);
    expect(before).toEqual(copy);
  });

  test('上雲的那份：名單帶著、帳密與憑證不帶', () => {
    const cloud = sanitizeForCloud(resetPrefs(before, true));
    expect(cloud.blacklist).toBe(CONTENT.blacklist);
    expect(cloud.quickSearchCustom).toEqual(CONTENT.quickSearchCustom);
    expect(JSON.stringify(cloud)).not.toMatch(/hunter2|tok-secret|relay-token|ABCDEFGHIJKLMNOP|someone/);
  });
});

describe('userContentLines', () => {
  const flat = (v) => userContentLines({ ...DEFAULT_PREFS, ...v }).map((l) => l.map((it) => [it.labelKey, it.count]));

  test('全部是空的 ⇒ 空陣列；只有空白行也算空', () => {
    expect(flat({})).toEqual([]);
    expect(flat({ blacklist: ' \n\n', autoLoginUser: ' ' })).toEqual([]);
  });

  test('是 0 的不列，同類排同一行，重複的行只算一筆', () => {
    expect(flat({ blacklist: CONTENT.blacklist, followTitleList: CONTENT.followTitleList })).toEqual([
      [['options_resetKeep_blacklist', 2]],
      [['options_resetKeep_followTitleList', 2]]
    ]);
    expect(flat(CONTENT)).toEqual([
      [['options_resetKeep_blacklist', 2], ['options_resetKeep_titleBlacklist', 2]],
      [['options_resetKeep_followList', 1], ['options_resetKeep_followTitleList', 2]],
      [['options_resetKeep_quickSearchCustom', 1]],
      [['options_resetKeep_autoLogin', 1], ['options_resetKeep_imageUploadToken', 1]],
      [['options_resetKeep_relay', 1]]
    ]);
  });

  test('只填了帳密其中一格也算有', () => {
    expect(flat({ autoLoginOtpSecret: 'ABC' })).toEqual([[['options_resetKeep_autoLogin', 1]]]);
  });
});
