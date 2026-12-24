// @ts-check
// 單一份純文字草稿（長推文 long_push_draft.js、編輯器輸入框 editor_input.js 共用）。
//
// 每種草稿自帶一顆 localStorage 鍵，不放進 pttchrome.pref.v1：草稿是使用者打的內容，不是偏好，
// 混進 pref 會被雲端同步與設定匯出一起帶走。
//
// 刻意**不用 debounce**：那會生出「關分頁那一刻還有一筆沒 flush」的新 race，而草稿存在的理由
// 正是「關掉也不能丟」。每打一個字 setItem 一次是可接受的（同步、幾百 bytes）。

import { readRaw, writeRaw, removeData } from './user_data';

/**
 * @param {import('./user_data').StorageKeyId} id
 */
export function createTextDraft(id) {
  // 上一次真的寫進去的值：完全相同的值重複寫沒有意義 ⇒ 擋掉。
  // 這顆快取只屬於本分頁，localStorage 卻是同源分頁共用：別的分頁送完會把草稿清掉
  // ⇒ 略過之前還要確認儲存裡真的還是這個值（getItem 跟 setItem 一樣便宜）。
  /** @type {string | null} */
  let lastWritten = null;

  // 讀不到／被關掉／存到壞東西一律回空字串：這是附屬功能，絕不可以炸掉輸入框。
  // 存的是原文字串（不是 JSON，舊資料就是這個形狀）⇒ 走 readRaw／writeRaw。
  const read = () => {
    const raw = readRaw(id);
    return typeof raw === 'string' ? raw : '';
  };

  /** @param {unknown} text */
  const write = (text) => {
    const next = typeof text === 'string' ? text : '';
    if (next === lastWritten && read() === next) return;
    lastWritten = next;
    // 寫不進去就算了，輸入框照樣能用（user_data 的契約）。
    if (next) writeRaw(id, next);
    else removeData(id);
  };

  return {
    read,
    write,
    clear: () => write(''),
    // 只給測試用：lastWritten 是 page-lifetime 快取，跨 case 會互相污染。
    resetForTests: () => {
      lastWritten = null;
    }
  };
}
