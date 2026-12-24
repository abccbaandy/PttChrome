// 測試站「走遍每個畫面」的判準（tests/e2e/test-site/walk_screens.spec.js，docs/ptt-test-site.md）。
// 只看使用者看得到的事：指標長什麼樣、點了之後送了什麼、畫面有沒有變——不問產品自己的判斷函式，
// 不然「判斷錯了」測不出來。

// 指標看起來能不能點。產品只有三種：auto（不能點）、pointer、url(…)（離開／翻頁的箭頭）。
const looksClickable = (cursor) => !/^(auto|default|text|)$/.test(cursor || '');

// 這個畫面是不是 PTT 停下來等一句話的回答（照 pttbbs 的提示寫法認，不看產品的判斷）。
// 「請按任意鍵」不算：那裡按什麼都一樣。
const ANSWER_RE = /[\[(][A-Za-z0-9]\/[A-Za-z0-9](?:\/[A-Za-z0-9])*[\])][^\[\]()]*[:：?？\s]*(?:\[[A-Za-z0-9]\])?[:：?？\s]*$/;
const defaultYes = (line) => {
  const m = /\[([^\[\]]{1,8})\][:：?？\s]*$/.exec(line) || /\(([^()]{1,8})\)[:：?？\s]*$/.exec(line);
  if (!m) return false;
  const caps = m[1].split('/').filter((s) => /^[A-Z]$/.test(s.trim()));
  return caps.length > 0 && !/^[NQ]$/.test(caps[0].trim());
};

/**
 * 一次點擊 → 問題（字串）或 null。
 *   cursor     點之前滑鼠底下的指標
 *   link       點到的是功能鍵或連結（它的文字），不是就 null
 *   question   PTT 正在問的那一行（反白輸入欄左邊的字），沒在問＝null
 *   sends      點完送給 PTT 的 byte，一次送一筆的陣列。取消掉題目之後列表會自己接著對帳，所以
 *              「有沒有替你回答」只看第一筆：那時題目還在。
 *   reacted    畫面、網頁有沒有任何變化
 */
function judgeClick({ cursor, link, question, sends, reacted }) {
  const sent = sends.join('');
  const first = sends[0] || '';
  const clickable = !!link || looksClickable(cursor);
  if (!clickable && sent) return `看起來不能點，卻送出 ${JSON.stringify(sent)}`;
  if (question != null && !link && sent) {
    // 滑鼠只可以「取消」，不可以替使用者回答：可見字元、Enter 都算回答；預設是「是」的題目連取消鍵都算。
    if (/[\r\n\x21-\x7e]/.test(first)) return `PTT 在問「${question}」，點空白卻替你回答 ${JSON.stringify(first)}`;
    if (first === '\x03' && ANSWER_RE.test(question) && defaultYes(question))
      return `PTT 在問「${question}」（預設是「是」），點空白送了取消鍵＝照預設做`;
  }
  if (clickable && !sent && !reacted) return `看起來能點${link ? `（${link}）` : ''}，點了沒反應`;
  return null;
}

module.exports = { judgeClick, looksClickable, defaultYes };
