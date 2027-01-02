'use strict';

// 列表好讀（文章列表／看板列表）送出原生鍵之前，要先把 PTT 的游標對到選取的那一列（sync 腿，約一個來回）。
// 這段時間畫面凍住；原生的 PTT 裡連續打 `^Z` `m`、`s`＋板名不會掉字，這裡也不可以把後面的鍵吃掉
// ⇒ 先記著，游標對好之後跟第一個鍵一起送（同一串送出，之後在原生畫面打的字才不會插到前面）。
//
// 只給「使用者按一個鍵 → 切原生」這條用：多步序列、開文、離板、原地重繪照舊擋掉並提示。
// 游標沒對上 ⇒ 記著的鍵丟掉並提示：`d` 落在別篇時，後面那個 `y` 不可以自動跟上。

import { altRemapCharCode, isAltRemapEvent, keyEventToBytes } from './term_keyboard';
import { u2b } from './string_util';

const MAX_BYTES = 64;
export const TYPE_AHEAD_DROPPED_HINT = '游標沒對上，剛才接著按的鍵沒有送出';

// 這個按鍵送給 PTT 是什麼 byte；算不出來回 null。
export function typedKeyBytes(e) {
  if (isAltRemapEvent(e)) return String.fromCharCode(altRemapCharCode(e));
  if (e.altKey || e.metaKey) return null;
  const bytes = keyEventToBytes(e);
  if (!bytes) return null;
  return !e.ctrlKey && bytes.length === 1 && bytes.charCodeAt(0) > 127 ? u2b(bytes) : bytes;
}

export class TypeAhead {
  constructor() {
    this._bytes = null; // null ＝現在不收
  }

  // 正在收（第一個鍵還沒上線）。
  get collecting() {
    return this._bytes !== null;
  }

  open() {
    this._bytes = '';
  }

  close() {
    this._bytes = null;
  }

  // 收下了回 true；不收（沒在等、按住不放的重複、太長、算不出 byte）回 false ⇒ 呼叫端照舊擋掉並提示。
  add(e) {
    if (this._bytes === null || e.repeat) return false;
    const bytes = typedKeyBytes(e);
    if (!bytes || this._bytes.length + bytes.length > MAX_BYTES) return false;
    this._bytes += bytes;
    return true;
  }

  take() {
    const bytes = this._bytes || '';
    this._bytes = null;
    return bytes;
  }
}
