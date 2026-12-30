// 測試站「走遍」的判準（tests/e2e/test-site/walk_*.spec.js，docs/ptt-test-site.md）。純函式，unit 守護
// tests/unit/e2e_walk_rules.test.js。
// 只看使用者看得到的事：指標長什麼樣、點了之後送了什麼、畫面有沒有變——不問產品自己的判斷函式，
// 不然「判斷錯了」測不出來。

// 每一段（＝workflow 的一格，標題就是 key）的時間上限與至少要走到幾個畫面。pr：PR 上的短版；full：每天排程的完整版。
// 到時間就停在下一個畫面之前，走到的照樣判。atLeast 要比平常走到的少一截，機器慢一點不可以紅。
const LIMITS = {
  '走遍每個畫面（看板）': { pr: { minutes: 3.5, atLeast: 23 }, full: { minutes: 15, atLeast: 26 } },
  '走遍每個畫面（選單）': { pr: { minutes: 3.5, atLeast: 28 }, full: { minutes: 15, atLeast: 32 } },
  走遍手機畫面: { pr: { minutes: 3.5, atLeast: 10 }, full: { minutes: 15, atLeast: 12 } },
  走遍常用按鍵: { pr: { minutes: 3.5, atLeast: 7 }, full: { minutes: 15, atLeast: 8 } },
};
const limitsOf = (title, env) => LIMITS[title][env.PTT_TEST_WALK === 'full' ? 'full' : 'pr'];

// 同一個畫面（按了沒有作用的鍵，停在原來的列表、文章）：游標在哪一列、列表上已讀未讀的記號不算，PTT 有沒有在問、列表是誰在畫要一樣。
const screenKey = (s, mode) =>
  JSON.stringify([s.ps, s.question, mode, s.rows.map((r) => r.replace(/^[ >●]+/, '').replace(s.ps === 2 ? /^(\d+ )./ : /^$/, '$1'))]);
// PR 上，同一個畫面第 nth 次（從 1 起）再走到時只點一部分：看起來能點的 kinds 種裡輪一種、空白處的 rows 列裡輪一列。
// 三個鍵合起來就把每一種都點過，不是每個鍵都從頭點一遍。
const repeatShare = (nth, kinds, rows) => ({ kind: (nth - 1) % Math.max(1, kinds), row: (nth - 1) % rows });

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

// 照 pttbbs 的寫法（字樣出處見 docs/mouse.md「點空白處關框」）：底列在等任意一個鍵，按什麼都是「繼續」；
// 底列指令列（psb.c#cmd_footer_select：快速切換、文章資訊）沒綁的鍵＝取消，也是點一下就收。
const waitsAnyKey = (lastRow) => /請按任意鍵繼續|\[按任意鍵繼續\]|^\s*★?(快速切換|文章資訊).*離開/.test(lastRow || '');

// 一段 byte 算不算在替使用者回答 PTT 的問題（vtuikit.c#vgetstring_sz：只有 Enter、^C 會結束輸入，可見字元會
// 打進欄位；方向鍵、Home／End、Tab、Esc 只移游標或嗶一聲）。預設是「是」的題目，連取消鍵都算。回問題或 null。
const NAV_BYTES = /\x1b*(?:\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z])|\x1b|\t/g;
function answersForYou(question, bytes, how) {
  const rest = bytes.replace(NAV_BYTES, '');
  if (/[\r\n\x20-\x7e]|[^\x00-\x7f]/.test(rest)) return `PTT 在問「${question}」，${how}卻替你回答 ${JSON.stringify(bytes)}`;
  if (rest.includes('\x03') && ANSWER_RE.test(question) && defaultYes(question))
    return `PTT 在問「${question}」（預設是「是」），${how}送了取消鍵＝照預設做`;
  return null;
}

/**
 * 一次點擊 → 問題（字串）或 null。
 *   cursor     點之前滑鼠底下的指標
 *   link       點到的是功能鍵或連結（它的文字），不是就 null
 *   question   PTT 正在問的那一行（反白輸入欄左邊的字），沒在問＝null
 *   sends      點完送給 PTT 的 byte，一次送一筆的陣列。取消掉題目之後列表會自己接著對帳，所以
 *              「有沒有替你回答」只看第一筆：那時題目還在。
 *   reacted    畫面、網頁有沒有任何變化
 *   atEdge     'top'／'bottom'／'both'：內容已經捲到頭尾（翻頁、頭尾的箭頭在那裡按了本來就不會動）
 */
function judgeClick({ cursor, link, question, sends, reacted, atEdge }) {
  const sent = sends.join('');
  const first = sends[0] || '';
  const clickable = !!link || looksClickable(cursor);
  if (!clickable && sent) return `看起來不能點，卻送出 ${JSON.stringify(sent)}`;
  if (question != null && !link && sent) {
    // 滑鼠只可以「取消」，不可以替使用者回答。
    const bad = answersForYou(question, first, '點空白');
    if (bad) return bad;
  }
  const arrow = (/\/(pageup|home|pagedown|end)\b[^/]*\.png/.exec(cursor || '') || [])[1];
  const stuck = arrow && [/^(pageup|home)$/.test(arrow) ? 'top' : 'bottom', 'both'].includes(atEdge);
  if (clickable && !sent && !reacted && !stuck) return `看起來能點${link ? `（${link}）` : ''}，點了沒反應`;
  return null;
}

// ---- 手機（沒有指標可看，「能不能點」從看得到的東西判斷）----

// 80 欄原樣畫面上的一列是不是看起來能點的項目：編號（文章、看板、信件列表）或「(X)名稱」（選單）。
const isItemRow = (text) => /^[\s>●]*\d+[\s.]/.test(text || '') || /^[\s>●]*\([A-Z0-9]\)\S/.test(text || '');

/**
 * 手指底下是什麼 → 看起來能點的東西的名字，空白處＝null。
 *   control   按鈕、連結、輸入框（它的文字）；card：列表卡片、選單大按鈕；blankCard：不滿一頁補的空白卡片
 *   rowText   原樣畫面（沒有換行、不是卡片）那一列的字；pager：底列是文章的狀態列（內文裡的「1. …」不是項目）
 *   question  PTT 在問的時候只有按鈕能點：下面的列表是還沒重畫的殘影
 */
function tapTarget({ control, card, blankCard, rowText, pager, question }) {
  if (control) return `按鈕「${control}」`;
  if (question != null) return null;
  if (card && !blankCard) return `卡片「${card}」`;
  if (!card && !pager && rowText && isItemRow(rowText)) return `「${rowText.trim().slice(0, 20)}」這一列`;
  return null;
}

/**
 * 一次輕點 → 問題或 null。照 docs/mobile.md：點卡片、選單按鈕＝打開；文章內文、卡片以外什麼都不送；
 * PTT 停在輸入欄或「按任意鍵」時，點空白＝取消／繼續（docs/mouse.md「點空白處關框」，手機共用）。
 *   target    tapTarget 的結果；anyKey：底列在等任意一個鍵（waitsAnyKey）
 *   sends     同 judgeClick（題目收掉之後列表自己的對帳不算）
 *   reacted   看得出反應。卡片要 PTT 畫面真的有動，只有底色移過去不算（點了沒開）——由呼叫端照 target 給
 */
function judgeTap({ target, question, anyKey, sends, reacted }) {
  const sent = sends.join('');
  if (target) return sent || reacted ? null : `${target}看起來能點，點了沒反應`;
  if (!sent) return null;
  if (question != null) return answersForYou(question, sends[0], '輕點空白');
  if (anyKey) return sends[0][0] === ' ' ? null : `在等任意鍵，輕點空白卻送出 ${JSON.stringify(sends[0])}`;
  return `輕點空白處，卻送出 ${JSON.stringify(sent)}`;
}

// 手機上沒有換成卡片的 80 欄原樣列表，點邊緣是翻頁、跳頭尾：設定「邊緣翻頁區」寫明的功能（可以關），不是偷送鍵。
// 左邊離開（←）不算在內：手機沒有指標、沒有提示帶，看不出點那裡會離開。回原因或 null。
const edgePagingTap = ({ grid, question, sends }) =>
  grid && question == null && sends.length === 1 && /^\x1b\[(1~|4~|5~|6~)$/.test(sends[0])
    ? '原樣列表的邊緣翻頁區'
    : null;

/**
 * 一排按鈕的版面 → 問題清單。buttons：[{ label, rect: {left,top,right,bottom}, hit }]，hit＝中心點最上面的是不是它自己。
 */
function judgeButtonLayout(buttons, view) {
  const out = [];
  const EDGE = 1; // 次像素貼邊
  for (const { label, rect: r, hit } of buttons) {
    if (r.left < -EDGE || r.top < -EDGE || r.right > view.width + EDGE || r.bottom > view.height + EDGE)
      out.push(`「${label}」超出畫面（${[r.left, r.top, r.right, r.bottom].map(Math.round)}，畫面 ${view.width}×${view.height}）`);
    else if (!hit) out.push(`「${label}」被別的東西蓋住`);
  }
  buttons.forEach((a, i) =>
    buttons.slice(i + 1).forEach((b) => {
      const w = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const h = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (w > EDGE && h > EDGE) out.push(`「${a.label}」跟「${b.label}」疊在一起 ${Math.round(w)}×${Math.round(h)}`);
    }),
  );
  return out;
}

/**
 * 留言區看得到的列 → 問題清單。rows 由上到下：[{ floor, cont, joined, pusher, text, rect }]，cont＝同一則的第二行以後，
 * joined＝跟上一列接成同一段（同一行接著排，方框本來就會重疊，只看有沒有往回跑）。
 *   whole  沒有篩選、沒有黑名單 ⇒ 樓號要一號接一號。
 */
function judgeCommentRows(rows, view, { whole = true } = {}) {
  const EDGE = 1;
  const out = [];
  const name = (r) => `#${r.floor}「${r.text.trim().slice(0, 16)}」`;
  rows.forEach((r, i) => {
    if (r.rect.left < -EDGE || r.rect.right > view.width + EDGE)
      out.push(`${name(r)} 超出畫面左右（${Math.round(r.rect.left)}～${Math.round(r.rect.right)}，畫面寬 ${view.width}）`);
    const prev = rows[i - 1];
    if (!prev) return;
    if (r.rect.top < (r.joined ? prev.rect.top : prev.rect.bottom) - EDGE) out.push(`${name(r)} 疊到上一列 ${name(prev)}`);
    if (r.cont && (r.floor !== prev.floor || r.pusher !== prev.pusher)) out.push(`${name(r)} 是續行，卻不是上一則 ${name(prev)} 的`);
    if (!r.cont && whole && r.floor !== prev.floor + 1) out.push(`${name(prev)} 後面接的是 ${name(r)}`);
  });
  return out;
}

// ---- 逐鍵 ----

const NAV_KEY_RE = /^(Arrow(Up|Down|Left|Right)|PageUp|PageDown|Home|End|Escape|Tab|F\d+)$/;

// 文件或原始碼寫明在這裡按了不會有反應的鍵。place：按的時候在哪（menu／list／article／question／anyKey），
// 沒寫 places＝到處都是。新增一條一定要寫出處。
const DEAD_KEYS = [
  {
    keys: ['F1', 'F3', 'F6', 'F10', 'F11', 'F12'],
    why: 'F 鍵送不到 PTT（src/js/term_keyboard.js 的 KeyMap 沒有），這幾顆也不是預設快捷鍵（src/js/pref_storage.js：F2 F4 F7 F8 F9）',
  },
  {
    keys: ['F5'],
    places: ['menu', 'question', 'anyKey'],
    why: 'src/js/screen_refresh.js#refreshTargetFromFacts：只重整看板列表、文章列表、文章；其他畫面交還瀏覽器重新載入（測試送的 F5 不會觸發瀏覽器那一半）',
  },
  { keys: ['F8'], places: ['menu', 'list', 'question', 'anyKey'], why: 'docs/easy-reading.md「切換」：只在文章裡切換好讀／原生' },
  { keys: ['Tab'], places: ['article'], why: 'docs/easy-reading.md「pmore 功能鍵一律走 functionMode」：好讀文章的 Tab 例外，吞掉' },
];
const deadKeyReason = (key, place) => {
  const hit = DEAD_KEYS.find((d) => d.keys.includes(key) && (!d.places || d.places.includes(place)));
  return hit ? hit.why : null;
};

// 移動鍵停在頭尾時按了不會動。沒反應的移動鍵先按它的反方向退一步再試，還是不動才是問題。
const OPPOSITE = {
  PageDown: 'PageUp',
  PageUp: 'PageDown',
  End: 'Home',
  Home: 'End',
  ArrowDown: 'ArrowUp',
  ArrowUp: 'ArrowDown',
  Space: 'PageUp',
  Enter: 'PageUp',
  j: 'k',
  k: 'j',
  n: 'ArrowUp',
};
const stepBackKey = (key, place) => (place === 'list' || place === 'article' ? OPPOSITE[key] || null : null);

/**
 * 按一個鍵 → 問題或 null。
 *   question  按之前 PTT 在問的話，沒在問＝null；sends、reacted 同 judgeClick（reacted 含捲動）
 */
function judgeKey({ key, place, question, sends, reacted }) {
  const sent = sends.join('');
  if (question != null && NAV_KEY_RE.test(key) && sent) {
    const bad = answersForYou(question, sent, `按 ${key} `);
    if (bad) return bad;
  }
  if (!sent && !reacted && !deadKeyReason(key, place)) return `按 ${key} 沒有反應，也沒有文件寫它在這裡不作用`;
  return null;
}

// 使用者看得出自己在哪裡嗎：標題列、狀態列、提問、「按任意鍵」或寫著怎麼離開，有一樣就算。回名稱或 null。
function recognizeScreen({ rows, question }) {
  if (question != null) return '提問';
  const first = rows[0] || '';
  const last = rows[rows.length - 1] || '';
  if (waitsAnyKey(last)) return '按任意鍵';
  if (/瀏覽 +第 .*頁/.test(last)) return '文章';
  if (/^ *編輯文章/.test(last)) return '編輯器';
  if (/^\s*【[^】]+】/.test(first) || /《[^》]+》/.test(first)) return '選單或列表';
  if (/[(\[][^)\]]*(←|q|Ctrl-C)[^)\]]*[)\]] ?(離開|結束|回到?上層)/.test([first, rows[1], last].join('\n'))) return '寫著怎麼離開';
  return null;
}

module.exports = {
  screenKey,
  repeatShare,
  LIMITS,
  limitsOf,
  judgeClick,
  looksClickable,
  defaultYes,
  waitsAnyKey,
  tapTarget,
  judgeTap,
  edgePagingTap,
  judgeButtonLayout,
  judgeCommentRows,
  deadKeyReason,
  stepBackKey,
  judgeKey,
  recognizeScreen,
};
