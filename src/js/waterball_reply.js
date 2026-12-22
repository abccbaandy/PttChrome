// 水球收件匣「回覆」最新一位以外的寄件人（docs/message-inbox.md「回覆」）。
//
// 第一下 ^R 在兩種水球模式都指向 swater[0]：最近一位**往來**的人。收到水球、自己丟出水球
// （my_write 送出後 swater_get_slot 把收件人提上來）都會換掉它 ⇒ 不一定是清單裡最新的寄件人，
// 一律從畫面讀出目前的對象再判（一般模式讀底列 outmsg 的「★id」，一對一模式讀 row 0）。
// 兩種模式換人都是「再按 ^R」（讀碼 mbbsd/wmsg.c）：
//   - 一對一模式（UF_PAGER_OFO，ofo_my_write）：row 0 是 `丟<id>:` 輸入列，row 1 起是
//     「↑反擊對象↓」名單（最多 WB_OFO_USER_NUM=5 人）；^R／↓ 換下一位（ofo_switch_user(1)），
//     row 0 跟著改成新的對象。
//   - 一般模式（wmsg_handle_ctrl_r_default）：第一下 row 0 是 `訊息傳過去: `、底列 outmsg
//     「★<對象> <上一則>」；第二下起在 row 1
//     畫「訊息回顧」面板（wmsg_show_panel_new），row 3 起是最近 MAX_REVIEW=7 則水球，選中那則
//     行首是 `>`＋寄件人；每按一下 ^R 往舊的選一則，送出時對象就是選中那則的寄件人
//     （my_write_get_input 的 watermode > 0 分支）。
// upstream d5d1a74 起（PTT 實跑哪一版不一定 ⇒ 新舊都認）^R 開的是 chat.c 的全螢幕訊息視窗
// （chat_ui_message）：row 0 標題「聊天訊息」、row 1 分頁列（` 全部 `／`[全部]`，之後每位對象一格，
// 選中的是 `[id]`、有未讀加 `*`），底列 footer 也是「聊天訊息」。打開時停在第一位有未讀的對象：
//   - 一般模式：換人是 Tab（msg_ui_switch_tab）；視窗裡再按 ^R 只在「全部」分頁換選取，已經在
//     最新來訊對象的分頁就什麼都不做 ⇒ 換人不能送 ^R。
//   - 一對一模式（4c674d3 起 UF_CHAT_OFO）：先選對象，footer「(^R/↓)下一位」，^R 換下一位
//     （msg_ui_ofo_peek_key）。
// 每按一下都等畫面停下來、認出是哪一種、讀出目前選中的人，對上了就停手交給使用者打字。
// **認不出 ⇒ 停手**：不再送任何鍵，使用者留在 PTT 原生的回覆畫面（可以自己換人或 ← 取消），
// 不會被多送的鍵帶去別處。回覆畫面是 scr_dump／scr_restore 包起來的，回完原畫面原樣回來
// ⇒ 不經閱讀紀錄（同第一下 ^R）。

import { footerCaption } from './screen_captions';
import { parseStatusRow } from './string_util';

// wmsg.c#PROMPT_OFO "丟%s:"；PROMPT_TO "訊息傳過去: "。
const OFO_PROMPT_RE = /^丟(\S+?):/;
const DEFAULT_PROMPT = '訊息傳過去: ';
// ofo_init_screen 的名單標題（WB_OFO_USER_TOP=1）。
const OFO_LIST_MARK = '↑反擊對象↓';
// wmsg_show_panel_new 的 row 1；新舊字樣都只認這段（MSG_SEPARATOR 夾字的部分）。
const PANEL_MARK = '訊─息─回─顧';
const PANEL_FIRST_ROW = 3;
// 面板最後一列 MSG_SEPARATOR（common.h，一整列「─」）。
const PANEL_END_RE = /^─{8,}\s*$/;
// 一般模式第一下的 outmsg（底列）：「★%s %s」，對象 id 緊接在 ★ 後。
const FIRST_TARGET_RE = /^★(\S+)/;
// chat.c 訊息視窗：CHAT_CAP_MESSAGE（標題列、footer 都以它開頭）、row 1 分頁列的「全部」分頁
// （msg_ui_top_bar：選中 `[全部]`、沒選中 ` 全部 `）、選中的對象分頁 `[id]`／`[id*]`、一對一選人的 footer。
const CHAT_CAPTION = '聊天訊息';
const CHAT_TABS_RE = /^\s?(?:\[全部\]| 全部 )/;
const CHAT_SELECTED_TAB_RE = /\[([^\]\s*]+)\*?\]/g;
const CHAT_OFO_FOOTER = '(^R/↓)下一位';
// 一對一模式名單最多 5 人、一般模式回顧最多 7 則；多給一輪就收手。
export const MAX_SWITCH_STEPS = 8;
export const STEP_TIMEOUT_MS = 3000;

// 一對一模式的名單選人畫面（row 0「丟<id>:」＋row 1「↑反擊對象↓」）。這一刻 PTT 在等 vkey
// （↑↓／^R 換人、打字開始回覆、← 取消），還不是輸入欄；下面殘留的
// 選單／列表看起來能點，點下去送的 ↑↓⏎ 卻是在名單裡換人、開始回覆；滾輪的 PgUp／PgDn、換板的 s 也是
// 開始回覆（可印的字直接成為訊息第一個字）⇒ term_buf.promptKind 用它（'ofoReply'）。
export function isOfoReplyScreen(row0, row1) {
  return OFO_PROMPT_RE.test(row0 || '') && (row1 || '').indexOf(OFO_LIST_MARK) >= 0;
}

// chat.c 的全螢幕聊天畫面：訊息視窗（chat_ui_message_run，^R 與「和對方聊天」chat_ui_talk 都開它）
// 與聊天室（chat_ui_chatroom）。兩者的輸入欄都是 VGET_TRANSPARENT（vtuikit.c#vgetstring_sz 不畫反白）
// ⇒ isCursorOnInputField 認不出「PTT 在等人打字」。這時替使用者送的 ↑ 是叫回輸入歷史（一對一選人時是
// 換人）、⏎ 是送出、字母會混進訊息 ⇒ term_buf.isPromptPending 用它把滑鼠與機器代送鍵一起關掉。
// 要素（chat_ui_reset_scr 每次整頁重畫都有）：
//   row 0          vs_draw_hdr2 的左段「 聊天訊息 」／「 聊天室 [房名] 」
//   row 1          訊息視窗是分頁列（msg_ui_top_bar）、聊天室是分隔線（chat_ui_separators）
//   row t_lines-3  輸入列上方的分隔線（CCW_STOP_LINE；尾端的字會換成「回顧模式」）
// 底列**不當要素**：別的對象來訊會用 outmsg 蓋掉 footer，輸入欄還在。但底列是 pmore 狀態列或
// 已知的列表／編輯器 caption ⇒ 是有人把這個畫面貼進文章，不算。
const CHAT_WINDOW_TITLE_RE = /^ 聊天訊息(?: |$)/;
const CHAT_ROOM_TITLE_RE = /^ 聊天室 \[/;
const CHAT_RULE_RE = /^─{8,}/;
export function isChatWindowScreen(rows) {
  const n = (rows && rows.length) || 0;
  const r0 = (n && rows[0]) || '';
  const room = CHAT_ROOM_TITLE_RE.test(r0);
  if (!room && !CHAT_WINDOW_TITLE_RE.test(r0)) return false;
  if (!(room ? CHAT_RULE_RE : CHAT_TABS_RE).test(rows[1] || '')) return false;
  if (!CHAT_RULE_RE.test(rows[n - 3] || '')) return false;
  const last = rows[n - 1] || '';
  return !parseStatusRow(last) && footerCaption(last) == null;
}

// 認畫面。rows＝整頁每列文字。回傳：
//   { mode: 'ofo', selected: id }
//   { mode: 'default', selected: id|null }   第一下（還沒有回顧面板；selected＝底列 ★ 的對象，讀不出 null）
//   { mode: 'default', selected: id|null }   回顧面板（selected＝行首 `>` 那則的寄件人）
//   null                                      認不出
export function classifyReplyScreen(rows) {
  const r0 = (rows && rows[0]) || '';
  const r1 = (rows && rows[1]) || '';
  const chat = classifyChatWindow(rows, r0, r1);
  if (chat !== undefined) return chat;
  const ofo = OFO_PROMPT_RE.exec(r0);
  if (ofo && r1.indexOf(OFO_LIST_MARK) >= 0) return { mode: 'ofo', selected: ofo[1], panel: false };
  if (r0.indexOf(DEFAULT_PROMPT) !== 0) return null;
  if (r1.indexOf(PANEL_MARK) < 0) {
    const m = FIRST_TARGET_RE.exec((rows && rows[rows.length - 1]) || '');
    return { mode: 'default', selected: m ? m[1] : null, panel: false };
  }
  let selected = null;
  for (let i = PANEL_FIRST_ROW; i < rows.length; i++) {
    // 面板到 MSG_SEPARATOR 那一列為止（wmsg_render_history_section：水球列、「To id: …」、分隔線），
    // 再下面是回覆前的原畫面（文章內文可能有「>id 」開頭的引文列），不算面板。
    if (PANEL_END_RE.test(rows[i] || '')) break;
    const m = /^>(\S+) /.exec(rows[i] || '');
    if (m) {
      if (selected) return null; // 兩列都像選中 ⇒ 不是我們認得的面板
      selected = m[1];
    }
  }
  return selected ? { mode: 'default', selected, panel: true } : null;
}

// chat.c 訊息視窗。不是它 ⇒ undefined（交給舊版判斷）；是它但讀不懂 ⇒ null（認不出）。
//   { mode: 'chat', selected: id|null, ofo }   selected null＝停在「全部」分頁；ofo＝一對一選人中（換人送 ^R）
function classifyChatWindow(rows, r0, r1) {
  const last = (rows && rows[rows.length - 1]) || '';
  if (r0.trim().indexOf(CHAT_CAPTION) !== 0 || !CHAT_TABS_RE.test(r1) || last.trim().indexOf(CHAT_CAPTION) !== 0)
    return undefined;
  let selected = null;
  for (const m of r1.matchAll(CHAT_SELECTED_TAB_RE)) {
    if (m[1] === '全部') continue;
    if (selected) return null; // 兩格都像選中 ⇒ 讀不懂
    selected = m[1];
  }
  if (selected && r1.indexOf('[全部]') >= 0) return null;
  return { mode: 'chat', selected, panel: false, ofo: last.indexOf(CHAT_OFO_FOOTER) >= 0 };
}

// 換到下一位要送的鍵（sendKeyAsUser 的參數）：chat.c 一般模式是 Tab，其餘都是 ^R。
export function switchKey(screen) {
  if (screen && screen.mode === 'chat' && !screen.ofo) return { key: 'Tab', mods: {} };
  return { key: 'r', mods: { ctrlKey: true } };
}

// 下一步。screen＝classifyReplyScreen 的結果。回傳 'done'（對上了，交給使用者）、
// 'next'（再按一下 ^R）、'stop'（換一輪還找不到，停手）、'wait'（認不出 ⇒ 不送鍵，等下一次
// 畫面停下；一直認不出就由逾時收手）。認不出不立刻收手：按下第一下時好讀切原生鏡像會先停
// 一次舊畫面，那不是 PTT 的回應。
export function nextReplyStep(screen, target, latest, steps) {
  if (!screen) return 'wait';
  if (screen.mode === 'ofo' || screen.mode === 'chat' || screen.panel || screen.selected) {
    if (screen.selected === target) return 'done';
  } else if (target === latest) {
    // 一般模式第一下、底列讀不出對象：退回「第一下＝最新一位寄件人」的假設（使用者沒丟過別人時成立）。
    return 'done';
  }
  return steps < MAX_SWITCH_STEPS ? 'next' : 'stop';
}

// 「現在停在哪一格」。按下換人的鍵之後，這個值沒變＝PTT 還沒回應（畫面為了別的事重畫：來了別人的
// 訊息、一頁分兩包到）⇒ 不可以再按，多出來的那一下會把對象再推一位、回錯人。
// 只取按鍵一定會改變、別的重畫不會改變的東西：
//   回顧面板   選中的是第幾列（同一個人可以連佔好幾列）
//   一般第一下 面板還沒開（底列 ★ 會被新來的水球換掉，不算）
//   訊息視窗   選中的 id，加上它是同名分頁裡的第幾個（分頁以 userid＋pid 為單位，chat.c#chat_make_peer_key）。
//              不用整列的位置：來訊會把那個人排到最前面、整列位移（msg_ui_handle_incoming）
//   一對一名單 row 0 的 id
function replyPosition(screen, rows) {
  if (screen.mode === 'chat') {
    let nth = 0;
    for (const token of rows[1].trim().split(/\s+/)) {
      if (token.replace(/^\[|\*?\]?$/g, '') !== screen.selected) continue;
      nth++;
      if (token[0] === '[') break;
    }
    return 'chat:' + (screen.selected || '') + ':' + nth;
  }
  if (screen.mode === 'ofo') return 'ofo:' + screen.selected;
  if (!screen.panel) return 'first';
  return 'panel:' + rows.findIndex((t, i) => i >= PANEL_FIRST_ROW && /^>\S+ /.test(t));
}

// 一趟回覆。core 要有 buf（screenSettled／getRowText／rows）與 view.sendKeyAsUser。
// onEnd(outcome) 收 'done'／'stop'／'timeout'（認不出的畫面一直沒換掉）／'cancel'。回傳 cancel 函式。
export function startWaterballReply(core, target, latest, opts) {
  const buf = core.buf;
  const view = core.view;
  const setTimer = (opts && opts.setTimeout) || setTimeout;
  const clearTimer = (opts && opts.clearTimeout) || clearTimeout;
  const onEnd = (opts && opts.onEnd) || function() {};
  let steps = 0;
  let timer = null;
  let ended = false;
  // 上一下換人的鍵是在哪一格按的（replyPosition）；null＝還沒按過（第一下 ^R 不算）。
  let pressedAt = null;

  const finish = (outcome) => {
    if (ended) return;
    ended = true;
    if (timer) clearTimer(timer);
    buf.removeEventListener('screenSettled', onSettled);
    onEnd(outcome);
  };
  // 第一下一律 ^R（開回覆畫面）；之後依認出的畫面送換人的鍵（switchKey）。
  const press = (screen) => {
    if (timer) clearTimer(timer);
    timer = setTimer(() => finish('timeout'), STEP_TIMEOUT_MS);
    const k = switchKey(screen);
    view.sendKeyAsUser(k.key, k.mods);
  };
  function onSettled() {
    // 同一次派發裡排在前面的監聽者可能已經收掉這趟（收件匣故障停用、斷線 reset 呼叫 cancel）：
    // 派發用的是複製出來的清單，移除監聽者擋不住這一幀 ⇒ 自己看 ended，不再多送一下 ^R。
    if (ended) return;
    const rows = [];
    for (let i = 0; i < buf.rows; i++) rows.push(buf.getRowText(i));
    const screen = classifyReplyScreen(rows);
    const at = screen && replyPosition(screen, rows);
    if (at !== null && at === pressedAt) return; // 還沒回應；一直沒有就由逾時收手
    const step = nextReplyStep(screen, target, latest, steps);
    if (step === 'wait') return;
    if (step === 'next') {
      steps++;
      pressedAt = at;
      press(screen);
    } else {
      finish(step);
    }
  }

  buf.addEventListener('screenSettled', onSettled);
  press();
  return () => finish('cancel');
}
