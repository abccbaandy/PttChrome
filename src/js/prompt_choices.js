// P61：手機上 PTT 問「選一個」時，底部導覽上方浮出可點的選項（components/MobileToolbar）。
// 點一下＝替使用者在 PTT 的輸入欄打那個字＋⏎，跟自己用鍵盤回答完全一樣。
//
// **只認固定字樣，認不出就不出現**（docs/mobile.md「提問選項」）。每一種提問的字樣都出自
// upstream pttbbs 原始碼（3rd_script/pttbbs，Big5）：
//
//   postType   mbbsd/bbs.c#do_post：row 21「種類：1.問題 2.建議 …」＋ getdata(…, "(1-%d或不選)",
//              tmp_title, 3, LCECHO)。種類名是看板自己的 FN_POSTTYPE（最多 8 個、%4.4s 截字），
//              所以從畫面讀，不寫死。打數字＋⏎；只按 ⏎＝不選。
//   replyTarget mbbsd/bbs.c#do_generalboardreply 的三種 getdata(b_lines - 1, …)：
//              「▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F] 」
//              「▲ 回應至 (F)看板 (Q)取消？[F] 」
//              「▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q] 」
//              整句比對（表 REPLY_PROMPTS），一個字不同就不出現。
//   choice     其他一句話的選擇題（表 FIXED_PROMPTS，整句比對；轉寄那題中間有地址，用 FORWARD_PROMPT_RE）：
//              edit.c#edit_quote_into 引用原文、#check_quote 引言超過八成、#restore_backup 未完成的文章、
//              #write_tmpbuf／區塊存檔「暫存檔已有資料」；bbs.c#cross_post、mail.c#mail_cross_post 轉錄
//              （L＝不轉信，現在用不到，不放）、bbs.c#b_mark_read_unread 已讀未讀、#report_post 檢舉兩題
//              （COMMENT_STR 新舊系統不同）；mail.c#mailbox_reply 群組信件、#forward_file 轉寄地址；
//              board.c#board_cmd_sort 我的最愛排序；talk.c 找人聊天。
//   editorSave mbbsd/edit.c#write_file：vs_hdr("檔案處理")、row 1「[S]發文 (T)改標題 (A)放棄 (E)繼續
//              (R/W/D)讀寫刪暫存檔」、getdata(2, 0, "確定要儲存檔案嗎？ ", ans, 2, LCECHO)。
//              upstream be3ce30 起 V 也是存檔，row 1 寫成「[S/V]發文」⇒ 新舊兩種都認（送的仍是 s）。
//              S 的字依種類是儲存／發文／發信；(U)上傳資料、(T)改標題 看設定有沒有。
//              R/W/D（暫存檔）不放：手機上幾乎用不到，要用照樣自己打。
//   boardPoll  mbbsd/poll.c（upstream 26cf84ab 起）：進板畫面之後問要不要投票。畫面一律先 poll_list
//              （clear＋「本看板正在進行以下投票：」＋空列＋每列「(k) 標題[ [已投票]| [不再詢問]]」），
//              再 getdata(b_lines - 1, …)：
//              一個投票 b_notes_poll「現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 : 」
//              多個投票 poll_choose「請輸入要投的項目，(s)不要再問，或是 [N]離開。 」
//                       （看板裡按 V＝poll_vote 是不帶 (s) 的「請輸入要投的項目，或是 [N]離開。 」）
//              整句比對＋第 0 列標頭；多個投票的編號從畫面讀（1..n 連號），讀不齊就不出現。
//   yesNo      vtuikit.c#vans／getdata 的是非題，提示結尾是 [y/N]、[Y/n]、(y/N)、(Y/N)？[N] 這幾種
//              寫法（mbbsd 全部的 y/n 提示都是這個格式；例 xyz.c 離站「您確定要離開【 … 】嗎(Y/N)？[N]」）。
//
//   rating     mbbsd/bbs.c#vote_post_prompt（新留言系統，開放評分的看板按 %；pref mobileRating）：底列
//              「您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? 」整句比對，禁噓的看板
//              沒有 2、從評分明細裡再評分沒有 V。它不是輸入欄，是 vkey 收一個鍵 ⇒ 送單一個字、不補 ⏎。
//              ⏎ 與空白在這裡都是「推」⇒ 不標預設，免得以為是「下一步」；「不評了」送 ^C。
//
// 面板放哪：anchor 'bottom'（提問在下半部）⇒ 終端機整個往上排、讓出面板高度（同按鍵面板），提問列
// 才不會被蓋；'top'（提問在上半部，例：編輯器檔案處理在第 2 列）⇒ 不讓位，面板只蓋到下半部，
// 否則往上排會把提問推進 App Bar 後面。
//
// 共同條件：游標在 PTT 的輸入欄上（term_buf.isCursorOnInputField，vgetstring 的反白欄）、
// 而且欄位還是空的——使用者自己打了一半，就不替他加字。
// vgets 一律要 ⏎ 才收（vtuikit.c#vgetstring），所以送「字＋⏎」。

import { resolveDismiss, emptyAnswerCommits, yesNoDefault, DISMISS_ANY_KEY, DISMISS_FOOTER_SELECT, KEY_DISMISS, KEY_ABORT } from './screen_dismiss';
import { parsePostInfoAid, parsePostInfoUrl } from './aid_parse';

const REPLY_PROMPTS = Object.freeze([
  {
    text: '▲ 回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消？[F]',
    items: [['f', '看板'], ['m', '作者信箱'], ['b', '二者皆是'], ['q', '取消']],
    def: 'f'
  },
  {
    text: '▲ 回應至 (F)看板 (Q)取消？[F]',
    items: [['f', '看板'], ['q', '取消']],
    def: 'f'
  },
  {
    text: '▲ 無法回應至看板。 改回應至 (M)作者信箱 (Q)取消？[Q]',
    items: [['m', '作者信箱'], ['q', '取消']],
    def: 'q'
  }
]);

const FIXED_PROMPTS = Object.freeze([
  {
    text: '請問要引用原文嗎(Y/N/All/Repost)？[Y]',
    title: '要引用原文嗎',
    items: [['y', '引用'], ['n', '不引用'], ['a', '引用整篇'], ['r', '原文照貼']],
    def: 'y'
  },
  {
    text: '(E)繼續編輯 (W)強制寫入？[E]',
    title: '引言超過 80%',
    items: [['e', '繼續編輯'], ['w', '強制寫入']],
    def: 'e'
  },
  {
    text: '您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S]',
    title: '您有一篇文章尚未完成',
    items: [['s', '寫入暫存檔'], ['q', '算了']],
    def: 's'
  },
  {
    text: '暫存檔已有資料 (A)附加 (W)覆寫 (Q)取消？[A]',
    title: '暫存檔已有資料',
    items: [['a', '附加'], ['w', '覆寫'], ['q', '取消']],
    def: 'a'
  },
  {
    text: '暫存檔已有資料 (A)附加 (W)覆寫 (Q)取消？[W]',
    title: '暫存檔已有資料',
    items: [['a', '附加'], ['w', '覆寫'], ['q', '取消']],
    def: 'w'
  },
  {
    text: '(S/L)發文 (Q)取消？[Q]',
    title: '確定要轉錄嗎',
    items: [['s', '發文'], ['q', '取消']],
    def: 'q'
  },
  {
    text: '設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q]',
    title: '設定所有文章',
    items: [['u', '未讀'], ['v', '已讀'], ['w', '前已讀後未讀'], ['q', '取消']],
    def: 'q'
  },
  ...['留言', '推文'].map((c) => ({
    text: '檢舉: (1)這篇文章 (2)文章中的' + c + ' [q]取消:',
    title: '檢舉',
    items: [['1', '這篇文章'], ['2', '文章中的' + c], ['q', '取消']],
    def: 'q'
  })),
  {
    text: '類別: (1)違反板規 (2)違反站規 (3)廣告或騷擾 (4)其他 [q]取消:',
    title: '檢舉類別',
    items: [['1', '違反板規'], ['2', '違反站規'], ['3', '廣告或騷擾'], ['4', '其他'], ['q', '取消']],
    def: 'q'
  },
  {
    // 沒有預設答案：只按 ⏎ 會再問一次。
    text: '請問要回信給原發信者(r)還是全部的人(a)，或離開(q) [r/a/q]?',
    title: '回信給誰',
    items: [['r', '原發信者'], ['a', '全部的人'], ['q', '離開']],
    def: null
  },
  {
    text: '排序方式 (1)按照板名排序 (2)按照類別排序 ==> [0]取消',
    title: '排序方式',
    items: [['1', '按照板名'], ['2', '按照類別'], ['0', '取消']],
    def: '0'
  },
  {
    text: '要和對方 (T)水球訊息聊天(F)五子棋(C)象棋(N)取消?[N]',
    title: '要和對方',
    items: [['t', '水球訊息聊天'], ['f', '五子棋'], ['c', '象棋'], ['n', '取消']],
    def: 'n'
  }
]);

// 轉寄到 Email：大寫 Y 那種是自己註冊的信箱（預設寄），小寫是上次用的別的地址（預設不寄）。
// n ⇒ PTT 接著問要寄到哪裡。
const FORWARD_PROMPT_RE = /^(確定轉寄給 \[.+\]) 嗎\((Y\/N\/Q\)？\[Y\]|y\/N\/q\)？\[N\])$/;

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// mbbsd/poll.c 的投票提問（見檔頭 boardPoll）。
const POLL_LIST_HEAD = '本看板正在進行以下投票：';
const POLL_ASK_ONE = '現在可以投票嗎？ (y)投票 (s)不要再問 [N]晚點再說 :';
const POLL_CHOOSE_SKIP = '請輸入要投的項目，(s)不要再問，或是 [N]離開。';
const POLL_CHOOSE = '請輸入要投的項目，或是 [N]離開。';
const POLL_ROW_RE = /^\((\d{1,2})\) (.+?)( \[(?:已投票|不再詢問)\])?$/;

// poll_list 畫的清單 → [{ n, title, mark }]；標頭不對、編號不連號、一列都沒有 ⇒ null。
// 清單從第 2 列起連續印（prints "(%d) %s%s\n"），遇到第一個空列就結束。
export function parsePollList(rowTexts) {
  const rows = rowTexts || [];
  if (norm(rows[0]) !== POLL_LIST_HEAD || norm(rows[1]) !== '') return null;
  const out = [];
  for (let y = 2; y < rows.length; ++y) {
    const t = norm(rows[y]);
    if (!t) break;
    const m = POLL_ROW_RE.exec(t);
    if (!m || Number(m[1]) !== out.length + 1) return null;
    out.push({ n: out.length + 1, title: m[2].trim(), mark: m[3] ? m[3].trim() : '' });
  }
  return out.length ? out : null;
}

// anchor 一律 'top'（不讓位）：提問在倒數第二列，但要投什麼寫在最上面的清單裡 —— 讓位會把清單推進
// App Bar 後面；面板標題就是提問本身，蓋掉底下那列提問不缺資訊。
function pollChoices(prompt, rows) {
  if (prompt !== POLL_ASK_ONE && prompt !== POLL_CHOOSE_SKIP && prompt !== POLL_CHOOSE) return null;
  const polls = parsePollList(rows);
  if (!polls) return null;
  if (prompt === POLL_ASK_ONE) {
    // b_notes_poll 只在 n == 1 時問這句
    if (polls.length !== 1) return null;
    return {
      kind: 'boardPoll',
      title: '現在可以投票嗎？',
      titleKey: '',
      anchor: 'top',
      items: [item('y', '投票'), item('s', '不要再問'), item('n', '晚點再說', { isDefault: true })]
    };
  }
  const items = polls.map((p) => item(String(p.n), p.mark ? p.title + ' ' + p.mark : p.title));
  if (prompt === POLL_CHOOSE_SKIP) items.push(item('s', '不要再問'));
  items.push(item('n', '離開', { isDefault: true }));
  return { kind: 'boardPoll', title: '請輸入要投的項目', titleKey: '', anchor: 'top', items: items };
}

function item(send, label, opts) {
  const o = opts || {};
  return {
    send: send,
    // 按鈕上顯示的鍵（大寫字母、數字；空字串＝只按 ⏎）。o.key 給 '' ＝不顯示（空白、^C 這種）。
    key: 'key' in o ? o.key : send ? send.toUpperCase() : '',
    label: label || '',
    labelKey: o.labelKey || '',
    isDefault: !!o.isDefault,
    // false ＝只送 send、不補 ⏎（pressanykey 的空白、輸入欄的 ^C）。
    enter: o.enter !== false,
    // 'keyboard' ＝不送任何 byte，只叫出系統鍵盤（P62）。
    action: o.action || ''
  };
}

// 「種類：1.問題 2.建議 … 8.公告 (1-8或不選)」→ [{n, label}]；格式不符回 null。
// 種類名可能是英文或含空白（%4.4s 右靠補空白），所以照順序找「j.」，不用 split。
export function parsePostTypes(promptText) {
  const t = String(promptText || '');
  const m = /種類：(.*)\(1-([1-8])或不選\)\s*$/.exec(t);
  if (!m) return null;
  const body = m[1];
  const n = Number(m[2]);
  const out = [];
  let pos = 0;
  for (let j = 1; j <= n; ++j) {
    const tag = j + '.';
    const at = j === 1 ? body.indexOf(tag) : body.indexOf(' ' + tag, pos);
    if (at < 0) return null;
    const start = (j === 1 ? at : at + 1) + tag.length;
    if (j === 1 && body.slice(0, at).trim() !== '') return null;
    let end = body.length;
    if (j < n) {
      end = body.indexOf(' ' + (j + 1) + '.', start);
      if (end < 0) return null;
    }
    const label = body.slice(start, end).trim();
    if (!label) return null;
    out.push({ n: j, label: label });
    pos = end;
  }
  return out;
}

const YES_NO_RE = /^(.*?)\s*[[(]([yY])\/([nN])[\])]\s*[？?]?\s*(?:\[([YyNn])\])?\s*[:：]?\s*$/;

// facts：{ promptText, fieldText, cursorRow, rows, rowTexts }（promptChoiceFacts 從 buf 取）。
// 回 null（不出現）或 { kind, title, titleKey, anchor, items: [{ send, key, label, labelKey, isDefault }] }。
export function promptChoices(facts) {
  const c = recognize(facts);
  if (!c) return null;
  const rows = facts.rows > 0 ? facts.rows : 24;
  if (!c.anchor) c.anchor = facts.cursorRow < rows / 2 ? 'top' : 'bottom';
  return c;
}

function recognize(facts) {
  if (!facts || facts.fieldText !== '') return null; // 不在輸入欄、或已經打了字
  const prompt = norm(facts.promptText);
  if (!prompt) return null;
  const rows = facts.rowTexts || [];

  const types = parsePostTypes(facts.promptText);
  if (types) {
    return {
      kind: 'postType',
      title: '',
      titleKey: 'promptChoices_postType',
      items: types.map((t) => item(String(t.n), t.label)).concat([
        item('', '', { labelKey: 'promptChoices_none', isDefault: true })
      ])
    };
  }

  for (const r of REPLY_PROMPTS) {
    if (prompt !== r.text) continue;
    return {
      kind: 'replyTarget',
      title: prompt.replace(/\s*\(.*$/, '').replace(/^▲\s*/, ''),
      titleKey: '',
      items: r.items.map((p) => item(p[0], p[1], { isDefault: p[0] === r.def }))
    };
  }

  for (const r of FIXED_PROMPTS) {
    if (prompt !== r.text) continue;
    return {
      kind: 'choice',
      title: r.title,
      titleKey: '',
      items: r.items.map((p) => item(p[0], p[1], { isDefault: p[0] === r.def }))
    };
  }

  const fw = FORWARD_PROMPT_RE.exec(prompt);
  if (fw) {
    const own = fw[2][0] === 'Y';
    return {
      kind: 'choice',
      title: fw[1],
      titleKey: '',
      items: [
        item('y', '轉寄', { isDefault: own }),
        item('n', '換地址', { isDefault: !own }),
        item('q', '取消')
      ]
    };
  }

  if (prompt === '確定要儲存檔案嗎？' && facts.cursorRow === 2 &&
      norm(rows[0]).indexOf('檔案處理') >= 0) {
    const m = /^[[(]S(?:\/V)?[\])](儲存|發文|發信)( \(U\)上傳資料)?( \(T\)改標題)? \(A\)放棄 \(E\)繼續 \(R\/W\/D\)讀寫刪暫存檔$/
      .exec(norm(rows[1]));
    if (m) {
      const items = [item('s', m[1], { isDefault: true })];
      if (m[3]) items.push(item('t', '改標題'));
      items.push(item('a', '放棄'), item('e', '繼續編輯'));
      return { kind: 'editorSave', title: prompt, titleKey: '', items: items };
    }
    return null;
  }

  const poll = pollChoices(prompt, rows);
  if (poll) return poll;

  const yn = YES_NO_RE.exec(prompt);
  if (yn) {
    const def = yn[4] ? yn[4].toLowerCase() : yesNoDefault(yn[2], yn[3]);
    const title = yn[1].trim();
    if (!title) return null;
    return {
      kind: 'yesNo',
      title: title,
      titleKey: '',
      items: [
        item('y', '', { labelKey: 'promptChoices_yes', isDefault: def === 'y' }),
        item('n', '', { labelKey: 'promptChoices_no', isDefault: def === 'n' })
      ]
    };
  }
  return null;
}

// 從 TermBuf 取本幀事實（每次現算，不快取：提問是「畫面剛變出來」的東西）。
export function promptChoiceFacts(buf) {
  if (!buf || typeof buf.inputFieldText !== 'function') return null;
  const fieldText = buf.inputFieldText();
  if (fieldText === null) return null;
  const rowTexts = [buf.getRowText(0, 0, buf.cols), buf.getRowText(1, 0, buf.cols)];
  // 投票清單（poll_list）要整頁才讀得到各項；只在標頭對上時才多讀，平常仍只讀兩列。
  if (norm(rowTexts[0]) === POLL_LIST_HEAD)
    for (let y = 2; y < buf.rows; ++y) rowTexts.push(buf.getRowText(y, 0, buf.cols));
  return {
    promptText: buf.inputPromptText(),
    fieldText: fieldText,
    cursorRow: buf.cur_y,
    rows: buf.rows,
    rowTexts: rowTexts
  };
}

export function promptChoicesFromBuf(buf) {
  return promptChoices(promptChoiceFacts(buf));
}

// ---- P62／P63：同一個面板的另外兩種內容（各自有 pref，預設開） ----
//
// typeInput（P62，pref mobilePromptKeyboard）：游標在 PTT 的輸入欄、又不是上面認得的選擇題（發文標題、
//   搜尋標題／作者、選看板、跳到第幾篇、登入代號…）。手機上點畫面刻意不叫鍵盤，要「按鍵」→鍵盤鈕兩下
//   ⇒ 面板一顆「開鍵盤輸入」（**不送任何 byte**，只叫系統鍵盤），旁邊「取消」只在空答案＝不做的提問才放
//   （screen_dismiss.emptyAnswerCommits：送 ^C，vgetstring 清空並 abort，同點空白處關框的那一鍵）。
//   鍵盤已經叫出來就不出現（components/MobileToolbar）。
// anyKey（P63，pref mobileAnyKeyContinue）：PTT 停在「請按任意鍵繼續」（pressanykey）或 vmsg 的
//   〔按任意鍵繼續〕橫幅 ⇒ 一顆「繼續」，送空白（不補 ⏎：⏎ 會變成下一個畫面的指令）。判準＝
//   screen_dismiss.resolveDismiss 的 DISMISS_ANY_KEY，跟點空白處關框同一套、同一個鍵。
//
// 一律「認得的選擇題 > 打字欄 > 按任意鍵」：輸入欄開著時底列的字可能剛好像 pressanykey，游標在不在
// 欄位裡才是確定的（resolveDismiss 也是輸入欄優先）。

const RATING_MENU_RE = /^您覺得這篇文章 1\.值得推薦\(推\) (2\.不喜歡\(噓\) )?0\.取消評分 (V\.評分明細 )?\[1\]\?$/;

function ratingPanel(lastRowText) {
  const m = RATING_MENU_RE.exec(norm(lastRowText));
  if (!m) return null;
  const items = [item('1', '推', { enter: false })];
  if (m[1]) items.push(item('2', '噓', { enter: false }));
  items.push(item('0', '', { labelKey: 'promptChoices_unrate', enter: false }));
  if (m[2]) items.push(item('v', '', { labelKey: 'promptChoices_rateDetails', enter: false }));
  items.push(item(KEY_ABORT, '', { key: '', labelKey: 'promptChoices_rateNone', enter: false }));
  return { kind: 'rating', title: '', titleKey: 'promptChoices_rating', anchor: 'bottom', items: items };
}

// prefs：{ mobilePromptChoices, mobilePromptKeyboard, mobileAnyKeyContinue, mobileRating }。
export function promptPanelFromBuf(buf, prefs) {
  const p = prefs || {};
  if (!buf || typeof buf.inputFieldText !== 'function') return null;
  const facts = promptChoiceFacts(buf);
  if (facts) {
    if (p.mobilePromptChoices) {
      const c = promptChoices(facts);
      if (c) return c;
    }
    return p.mobilePromptKeyboard ? typeInputPanel(facts) : null;
  }
  if (typeof buf.getRowText !== 'function') return null;
  const rating = p.mobileRating ? ratingPanel(buf.getRowText(buf.rows - 1, 0, buf.cols)) : null;
  if (rating) return rating;
  if (!p.mobileAnyKeyContinue) return null;
  const d = resolveDismiss({
    cursorOnInputField: false,
    lastRowText: buf.getRowText(buf.rows - 1, 0, buf.cols)
  });
  if (!d || (d.kind !== DISMISS_ANY_KEY && d.kind !== DISMISS_FOOTER_SELECT)) return null;
  const cont = item(KEY_DISMISS, '', { key: '', labelKey: 'promptChoices_continue', isDefault: true, enter: false });
  const info = p.mobilePostInfoActions ? postInfoOnScreen(buf) : null;
  if (info) {
    return {
      kind: 'postInfo',
      title: '#' + info.aid + ' (' + info.board + ')',
      titleKey: 'promptChoices_postInfo',
      anchor: anyKeyAnchor(buf),
      postInfo: info,
      items: [
        item('', '', { key: '', labelKey: 'promptChoices_copyPttUrl', action: POST_INFO_COPY_PTT }),
        item('', '', { key: '', labelKey: 'promptChoices_copyAid', action: POST_INFO_COPY_AID }),
        item('', '', { key: '', labelKey: 'promptChoices_share', action: POST_INFO_SHARE }),
        cont
      ]
    };
  }
  // 底列指令列（快速切換、認不出 AID 的文章資訊框）：那一列本身就是可點的選項，不用面板蓋掉它。
  if (d.kind === DISMISS_FOOTER_SELECT) return null;
  return {
    kind: 'anyKey',
    title: '',
    titleKey: 'promptChoices_anyKey',
    anchor: anyKeyAnchor(buf),
    items: [cont]
  };
}

// ---- P92：Q 文章資訊框（bbs.c#view_postinfo）上的複製／分享 ----
// 框是 pressanykey 畫面，新留言系統是底列指令列「文章資訊」（上面已確定底列是這兩種）。認得出「文章代碼(AID): #xxxxxxxx (板名)」
// 才給（aid_parse.parsePostInfoAid，同 aid_navigation.postInfoAnswer）；板名印成「不明」時由同框
// 第二列的網址補。少一樣（沒 AID、沒板名）⇒ null ＝照舊只有「繼續」。三顆都**不送任何 byte**：
// 只讀畫面上已經印出來的字，交給 deep_link_controller 組字（同右鍵「複製本篇連結」的格式）。
export const POST_INFO_COPY_PTT = 'copyPttUrl';
export const POST_INFO_COPY_AID = 'copyAid';
export const POST_INFO_SHARE = 'share';

// 指紋＝框：bbs.c 在 col 0 先印框頂「┌───…┐」，下一列才是「│ 文章代碼(AID): …」，再下一列
// 「│ 文章網址: …」。只比對 AID 字樣不夠：文章內文貼了同樣的字、底列又剛好是 vmsg 按任意鍵時，
// 會把內文當成資訊框。框頂與「│」任一不在 ⇒ 不是資訊框。
const POST_INFO_BOX_TOP_RE = /^\s*┌/;
const POST_INFO_BOX_SIDE_RE = /^\s*│/;
function postInfoOnScreen(buf) {
  for (let y = 1; y < buf.rows - 1; ++y) {
    const t = buf.getRowText(y, 0, buf.cols);
    if (!POST_INFO_BOX_SIDE_RE.test(t)) continue;
    if (!POST_INFO_BOX_TOP_RE.test(buf.getRowText(y - 1, 0, buf.cols))) continue;
    const info = parsePostInfoAid(t);
    if (!info) continue;
    const fromUrl = parsePostInfoUrl(buf.getRowText(y + 1, 0, buf.cols));
    const board = info.board || (fromUrl && fromUrl.aid === info.aid ? fromUrl.board : null);
    return board ? { aid: info.aid, board: board } : null;
  }
  return null;
}

// 「繼續」面板讓不讓位。pressanykey／vmsg 一律畫在最後一列（vtuikit.c#vshowmsg 的 move(b_lines, 0)），
// 但手機上終端機放不下「面板＋整個畫面」：讓位＝整個往上排，最上面約 ANY_KEY_SHIFT_ROWS 列躲進 App Bar
// 後面；不讓位＝面板蓋住底部那幾列（含按任意鍵那列，面板本身就是它）。
// 整頁通知（限速中／未搜尋的 activity_alert、一頁的進板畫面）字在最上面、下面空白 ⇒ 不讓位，
// 否則通知的標題與理由正好被推到 App Bar 後面；其他（列表上的 vmsg 等）照舊讓位。
const ANY_KEY_SHIFT_ROWS = 6;
function anyKeyAnchor(buf) {
  const rows = buf.rows;
  const hasText = (from, to) => {
    for (let y = Math.max(0, from); y < Math.min(rows - 1, to); ++y)
      if (buf.getRowText(y, 0, buf.cols).trim()) return true;
    return false;
  };
  const top = hasText(0, ANY_KEY_SHIFT_ROWS);
  const bottom = hasText(rows - 1 - ANY_KEY_SHIFT_ROWS, rows - 1);
  return top && !bottom ? 'top' : 'bottom';
}

function typeInputPanel(facts) {
  const prompt = norm(facts.promptText);
  const rows = facts.rows > 0 ? facts.rows : 24;
  const items = [item('', '', { key: '', labelKey: 'promptChoices_keyboard', isDefault: true, action: 'keyboard' })];
  if (!emptyAnswerCommits(facts.promptText))
    items.push(item(KEY_ABORT, '', { key: '', labelKey: 'promptChoices_cancel', enter: false }));
  return {
    kind: 'typeInput',
    title: prompt,
    titleKey: prompt ? '' : 'promptChoices_typeInput',
    anchor: facts.cursorRow < rows / 2 ? 'top' : 'bottom',
    items: items
  };
}

// 兩次結果是不是同一組選項（工具列 context 比對、點下去前再驗一次都用它）。
export function promptChoicesSig(c) {
  if (!c) return '';
  return c.kind + '|' + c.anchor + '|' + c.title + '|' + c.titleKey + '|' +
    c.items.map((i) => i.send + ':' + i.label + ':' + i.labelKey + ':' + i.action + (i.enter ? '' : '!') +
      (i.isDefault ? '*' : '')).join(',');
}
