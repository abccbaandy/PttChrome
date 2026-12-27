

import {
  WIDE_TRAIL,
  codePointCells,
  encodeCodePoint,
  isWideCellCode,
  serverIsUnicodeNative,
  unicodeCellsEnabled,
} from './unicode_cells';

/**
 * Only support caret notations (^C, ^H, ^U, ^[, ^?, ...)
 * If you want to show \ and ^, use \\ and \^ respectively
 */ 
export function unescapeStr(it) {
  var result = '';

  for (var i = 0; i < it.length; ++i) {
    var curChar = it.charAt(i);
    var nextChar = it.charAt(i+1);
    
    if (i == it.length - 1) {
      result += curChar;
      break;
    }

    if (curChar == '\\' && (nextChar == '\\' || nextChar == '^')) {
      result += nextChar;
      i++; // 逸出對是兩個字元，第二個不可再被當成獨立字元處理
    } else if (curChar == '^') {
      if ('@' <= nextChar && nextChar <= '_') {
        var code = it.charCodeAt(i+1) - 64;
        result += String.fromCharCode(code);
        i++;
      } else if (nextChar == '?') {
        result += '\x7f';
        i++;
      } else {
        result += '^';
      }
    } else {
      result += curChar;
    }
  }
  return result;
};

// Wrap text within maxLen without hyphenating English words,
// where the maxLen is generally the screen width.
export function wrapText(it, maxLen, enterChar) {
  // Divide string into non-hyphenated groups
  // classified as \r, \n, single full-width character, an English word,
  // and space characters in the beginning of original line. (indent)
  // Spaces next to a word group are merged into that group
  // to ensure the start of each wrapped line is a word.
  // The optional punctuation after a full-width char covers the CJK closers too
  // (，。、；：？！）」』】〉》): they are non-ASCII, so without them in the class each
  // one forms its OWN group and can be pushed to the start of the next line.
  // KNOWN boundary (deliberate): the mirror rule — full-width OPENERS （「『【 must
  // not end a line — is not handled; that needs lookahead to regroup, and every
  // caller here is paste normalization where a stray opener is merely ugly.
  // A surrogate pair (emoji) is ONE full-width group: matching code unit by code
  // unit would let the break land between the halves, and on the UTF-8 wire each
  // lone half is sent as '?' (unicode_cells.encodeCodePoint).
  var pattern = /\r|\n|((?:[\uD800-\uDBFF][\uDC00-\uDFFF]|[^\x00-\x7f])[,.?!:;，。、；：？！）」』】〉》]?[\t ]*)|([\x00-\x08\x0b\x0c\x0e-\x1f\x21-\x7f]+[\t ]*)|[\t ]+/g;
  var splited = it.match(pattern);
  if (!splited) return it; // '' (e.g. pasting an empty clipboard)

  var result = '';
  var len = 0;
  for (var i = 0; i < splited.length; ++i) {
    // Tab = 4 cells, newline = 0, everything else by its screen width.
    var grouplen = wrapGroupCells(splited[i].replace(/\t/g,"    ")
                                            .replace(/\r|\n/g,""));

    if (splited[i] == '\r' || splited[i] == '\n')
      len = 0;
    if (len + grouplen > maxLen) {
      result += enterChar;
      len = 0;
    }
    result += splited[i];
    len += grouplen;
  }
  return result;
};

// Cells a paste group occupies once sent. UTF-8 wire: the server's width
// (textCellWidth). Big5 wire: what u2b puts on the wire — 1 per ASCII code unit,
// 2 per non-ASCII code unit, so an emoji (two '\xFF\xFD') counts 4.
function wrapGroupCells(text) {
  if (unicodeCellsEnabled()) return textCellWidth(text);
  var nonAscii = text.match(/[^\x00-\x7f]/g);
  return text.length + (nonAscii ? nonAscii.length : 0);
}

// Paste normalization, shared by EVERY paste route so they all put the same
// bytes on the wire. Two callers today:
//   - TermView.onTextInput(text, /*isPasting*/true) — the native path,
//   - ListSession.onPaste — list easy reading's serialized T3 passthrough,
// which sends through CommandQueue (raw conn.send) instead of convSend and so
// has to do the u2b/ansiHalfColorConv itself. Duplicating the rules here would
// mean "paste in easy reading" and "paste in native" quietly diverging.
//
// ENTER_CHAR: every newline flavour collapses to a single \r — a pasted line
// that ends in a newline therefore SUBMITS whatever PTT prompt is open (native
// terminal behaviour, deliberately preserved).
// ESC_CHAR: \x1b would put PTT's vgetstring into an escape sequence, so it is
// mapped to Ctrl-U (\x15). That mapping is also what closed the upstream FIXME
// "stop user from pasting DBCS words with 2-color": colored text copied off the
// screen carries its attributes as ESC sequences, and with every \x1b rewritten
// there is no way for them to reach PTT as attributes at all.
export const PASTE_ENTER_CHAR = '\r';
export const PASTE_ESC_CHAR = '\x15'; // Ctrl-U

export function normalizePasteText(text, lineWrap) {
  let out = String(text)
    .replace(/\r\n/g, '\r')
    .replace(/\n/g, '\r')
    .replace(/\r/g, PASTE_ENTER_CHAR);

  if (out.indexOf('\x1b') < 0 && lineWrap > 0)
    out = wrapText(out, lineWrap, PASTE_ENTER_CHAR);

  return out.replace(/\x1b/g, PASTE_ESC_CHAR);
}

// Unicode → 內部格子編碼（unicode_cells.js 檔頭）。Big5 線路：收不下的字回 '\xFF\xFD'
// （呼叫端拿它判「PTT 畫不出來」）。UTF-8 線路：收不下的字回字元本身（全形補一格
// WIDE_TRAIL），emoji 這類 BMP 以外的字與寬 0 的組合字元原樣保留，由
// wire_charset.big5ToUtf8Wire 轉成 UTF-8 送出。
// 要「這段字佔幾格」用 textCellWidth，不要用 u2b(…).length（寬 0 的字、emoji 會算錯）。
export function u2b(it) {
  if (unicodeCellsEnabled()) return u2bUnicode(it);
  var data = '';
  for (var i = 0; i < it.length; ++i) {
    if (it.charAt(i) < '\x80') {
      data += it.charAt(i);
      continue;
    }
    var pos = it.charCodeAt(i);
    var hi = lib.u2bArray[2*pos], lo = lib.u2bArray[2*pos+1];
    if (hi || lo)
      data += String.fromCharCode(hi) + String.fromCharCode(lo);
    else // Not a big5 char
      data += '\xFF\xFD';
  }
  return data;
};

function u2bUnicode(it) {
  let data = '';
  for (const ch of it) {
    const cp = ch.codePointAt(0);
    // ASCII 與 BMP 以外的字（emoji：格子存不下，但線路照送）原樣。
    if (cp < 0x80 || cp > 0xffff) {
      data += ch;
      continue;
    }
    const cells = encodeCodePoint(cp);
    // 寬 0 的組合字元存不進格子，一樣照送。
    data += cells === '' ? ch : cells;
  }
  return data;
}

// 內部格子編碼 → Unicode：Big5 雙位元組查表；≥ 0x100 的 Unicode 格原樣，WIDE_TRAIL 丟掉。
export function b2u(it) {
  var str = '';
  for (var i = 0; i < it.length; ++i) {
    var c = it.charCodeAt(i);
    if (c > 0xff) {
      if (it.charAt(i) !== WIDE_TRAIL) str += it.charAt(i);
      continue;
    }
    if (c < 0x80 || i == it.length-1) {
      str += it.charAt(i);
      continue;
    }

    var pos = it.charCodeAt(i) << 8 | it.charCodeAt(i+1);
    var code = lib.b2uArray[2*pos] << 8 | lib.b2uArray[2*pos+1];
    if (code) {
      str += String.fromCharCode(code);
      ++i;
    } else { // Not a big5 char
      str += it.charAt(i);
    }
  }
  return str;
};

// 一格的內容是不是全形字的左半：Big5 lead byte，或全形的 Unicode 格（unicode_cells.js）。
export function isDBCSLead(ch) {
  let code = ch.charCodeAt(0);
  return (code >= 0x81 && code <= 0xfe) || isWideCellCode(code);
};

// 一個字（b2u 之後的 Unicode）在畫面上佔幾格。Big5 線路：非 ASCII 一律 2；UTF-8 線路
// 照 server 的寬度（unicode_cells.codePointCells）。所有「文字 index → 欄號」的換算
// 都要走這裡，自己寫 `> 0x7f ? 2 : 1` 會在 Big5 以外的半形字上差一格。
export function charCells(ch) {
  return codePointCells(ch.codePointAt(0));
}

export function textCellWidth(text) {
  let n = 0;
  for (const ch of text) n += codePointCells(ch.codePointAt(0));
  return n;
}

// 這個字送到 PTT 之後畫得出來嗎：Big5 收得下，或 server 已證實是 UTF-8 內部。
export function isPttDrawable(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x80) return true;
  if (serverIsUnicodeNative()) return cp <= 0xffff && codePointCells(cp) > 0;
  const hi = lib.u2bArray[2 * cp];
  const lo = lib.u2bArray[2 * cp + 1];
  return cp <= 0xffff && !!(hi || lo) && !(hi === 0xff && lo === 0xfd);
}

// Clipboard text normalization for doCopy: BBS-style line endings (\r) and no
// trailing spaces before a break. ANSI text (contains \x1b) is passed through
// untouched so colored copies keep their exact byte sequence.
export function normalizeCopyText(it) {
  if (it.indexOf('\x1b') >= 0) return it;
  return it
    .replace(/\r\n/g, '\r')
    .replace(/\n/g, '\r')
    .replace(/ +\r/g, '\r');
};

// 系統自己的複製（copy 事件）用：終端機一列補滿 80 格 ⇒ 跨行選取每行後面都帶一串空白，畫面上的空白
// 又是 &nbsp;。收乾淨成一般文字；跟 normalizeCopyText 不同，換行維持 \n（要貼到別的 App，不是貼回 BBS）。
export function cleanSelectionText(it) {
  return it.replace(/\u00a0/g, ' ').replace(/[^\S\n]+$/gm, '');
}

// Trailing PTT comment timestamp " MM/DD HH:MM" (right-aligned at the end of the
// row, always preceded by whitespace). A finished comment row ends with it; body
// text written in comment shape, the "→ id:" input prompt, and "※ 編輯: … ,
// MM/DD/YYYY HH:MM:SS" (different format) do NOT. Shared by parseComment (in
// comment_parse.js) and long_push.js#classifyPushScreen to tell real comments
// apart from the row you can type into.
export const COMMENT_TIME_RE = /\s\d{1,2}\/\d{2}\s+\d{2}:\d{2}\s*$/;

// 推文底列（型別選單／輸入列／確認列／擋人橫幅）的分類一律用
// long_push.js#classifyPushScreen（已逐字對過 bbs.c#recommend）。此處曾有一個
// parsePushInitText 只認 '→ id:'，跟不上推／噓 兩種型別符 ⇒ 圖片上傳在推文
// 列被判成「不在推文框」而改走剪貼簿；已移除，勿再在這裡另寫一套。

// pmore 底部狀態列＝「這頁是文章」的決定性指紋（pageState 3 / classifyListScreen
// 'article' 都靠它）。官方 mbbsd/pmore.c#mf_display_footer 三段拼接：
//
//   part1 SUMMARY  "  瀏覽 第 %1d/%1d 頁 (%3d%%) "   allpages >= 0
//                  "  瀏覽 第 %1d 頁 (%3d%%) "        allpages <  0（總頁未知）
//   part2 DETAIL   " 目前顯示: 第 %02d~%02d 行"                mf.xpos == 0
//                  " 顯示範圍: %d~%d 欄位, %02d~%02d 行"       mf.xpos >  0（左右捲動中）
//   part3 HELP     mbbsd/more.c#common_pmore_footer_handler。兩代：
//                  舊（≤ 2026-09）依剩餘寬度五選一 "(y)回信 (h)說明 (←/q)離開 "（RMAIL）/
//                  "(y)回應(X%)推文(h)說明(←)離開 " / "(y)回應(X/%)推文 (←)離開 " /
//                  "(h)說明 (←/q)離開 " / "(←q)離開 "；
//                  新（CONFIRMED @ 908bb063）＝ psb.c#vs_cmd_bar(VS_FOOTER, NULL) 的 inline
//                  形：" (y)回應(X)推文(s)切換看板…" 依 prio 排、塞到放不下為止，右端
//                  "(←)離開(h)說明"（項目之間**沒有空白**）；RMAIL 是 "(y)回信…"
//                  ——兩代都可能**一種都不印**（見下）
//
// part1 尾 1 空格 ＋ part2 首 1 空格 ⇒ 「%)」與 part2 之間恰 2 空格。
// 頁碼/百分比用 %1d/%3d，**沒有位數上限**（實錄 stock-end 已見 540/540），所以
// 不可寫成 \d{1,3}。part2 兩個分支的行號欄位形狀相同（" S~E 行"），共用同一組
// capture；「顯示範圍」分支若不支援，使用者一按 `.`/`>` 右捲長行就掉出文章判定。
//
// **part3 完全不比對（2026-08 反查 efc21a30）**：它會整段消失，兩層來源——
//   1. pmore.c#mf_display_footer 印完 part2 後 `if (avail <= 0) return;`
//      （連 footer_handler 都不呼叫）；
//   2. more.c#common_pmore_footer_handler:461 最後 `else while (width-- > w) outc(' ');`
//      （連 FOOTERMSG_VERYSHORT 都塞不下時只填空白）。
// 觸發條件是 part1+part2 太寬（多位數頁碼／六位數行號／xpos 的「顯示範圍」分支）。
// 要求 part3 的代價不是少一個欄位，而是**整列失配** → term_buf.setPageState 判不出
// pageState 3 → term_view.redraw 落到 native 分支 → hideEasyReadingOverlays() 清空
// buf.pageLines（好讀累積頁整個消失）。part1+part2 本身已是唯一的畫面指紋，足夠。
//
// part1 的「瀏覽」在實況模式（upstream 3c7d9af，文章裡按 v ⇒ pmore_live_active）印成「實況」
// （mf_display_footer 的 mode_str；oldstatusbar 那句也是）。三條 regex 都兩個都吃。
const STATUS_ROW_RE =
  /  (?:瀏覽|實況) 第 (\d+)(?:\/(\d+))? 頁 *\( *(\d+)%\)  (?:目前顯示: 第|顯示範圍: \d+~\d+ 欄位,) 0*(\d+)~0*(\d+) 行/;

// 同一列的兩種**沒有行號**的變體——一樣是文章 pager，只是 part2 拿不到：
//
//   override_msg  part2 整段換成警告（mf_display_footer `if (override_msg)` 分支）。
//                 文章裡有 `ESC *s` 這類會依讀者展開的碼（mf_display_handle_esc_star →
//                 PMORE_MSG_WARN_FAKEUSERINFO）或移位碼（PMORE_MSG_WARN_MOVECMD）時，
//                 **每次**畫到那一頁都會印——不是罕見畫面，「\x1b*s 你好」就會觸發。
//                 實況切換失敗（cb->live_toggle 連不上 IPC service）也走這裡：" [系統連線服務異常] "。
//   oldstatusbar  使用者在 pmore 設定裡切到舊式狀態列：只印 "  瀏覽 P.%d(%d%%)  " 就 return。
//
// 認不出來的代價跟 part3 那段一樣：整列失配 → pageState 掉出 3 → 好讀累積頁被清空。
// 回傳的 rowIndexStart/End 是 null、rowsUnknown 為 true；呼叫端要畫面簽章時一律走
// statusSignature，不可自己拼 `S~E`（兩個 null 會讓每一頁簽章都相同 ⇒ 翻頁交易卡死）。
const STATUS_ROW_OVERRIDE_RE =
  /  (?:瀏覽|實況) 第 (\d+)(?:\/(\d+))? 頁 *\( *(\d+)%\)  (?:▲此頁內容(?:含移位碼|會依閱讀者不同)|\[系統連線服務異常\])/;
const STATUS_ROW_OLD_RE = /^  (?:瀏覽|實況) P\.(\d+)\( *(\d+)%\)  /;

// 同一列 part3（HELP）反推 pmore 當下的 `currstat` ——「這個畫面按 s / # 有沒有用」。
// mbbsd/more.c:102-112：pager 的 `s`(RET_SELECTBRD) 與 `#`(RET_SELECTAID) 都寫死
//   if (!HasUserPerm(PERM_BASIC) || currstat != READING) break;
// 站內信是 currstat == RMAIL → 兩鍵都是 DONOTHING，送出的 "s<板名>\r" 會被 pager
// **逐鍵當快捷鍵吃掉**（Y=回信給所有人 / X,%=推文 / T=改標題 / E=編輯…）＝誤觸。
// part3 正好是 currstat 的直接投影（more.c#common_pmore_footer_handler）：
//   舊：RMAIL → "(y)回信 …"；READING → "(y)回應(X%)推文 …"；其餘只有說明／離開。
//   新：layer 依 currstat 選 pager_reading_cmds（y「回應」，HIGH 排最前）／
//       pager_mail_cmds（y「回信」）／pager_empty_cmds，再疊 pager_common_cmds
//       （含 r「回信回文」——精華區等畫面也可能出現「回信」，'mail' 只能挑措辭）。
//   兩代「回應」都只在 READING 出現。
//
// **推論只能單向**：含「回應」⇒ READING（RMAIL 分支排在最前面，不可能印出「回應」）。
// 反向不成立——上面 part3 那段已寫明它會**整段消失**（avail <= 0 / 塞不下只填空白），
// 所以「沒有回應」只代表**不確定**，呼叫端一律要降級到不依賴 s/# 的安全路徑。
// 'mail' 只用來挑失敗訊息的措辭，永遠不可拿它當唯一判準。
export function parsePagerFooterContext(lastRowText) {
  var str = lastRowText || '';
  if (str.indexOf('回應') >= 0) return 'reading';
  if (str.indexOf('回信') >= 0) return 'mail';
  return 'unknown';
}

export function parseStatusRow(str) {
  var result = STATUS_ROW_RE.exec(str);

  if (result && result.length === 6) {
    return {
      pageIndex:     parseInt(result[1]),
      pageTotal:     parseInt(result[2]),
      pagePercent:   parseInt(result[3]),
      rowIndexStart: parseInt(result[4]),
      rowIndexEnd:   parseInt(result[5])
    };
  }

  result = STATUS_ROW_OVERRIDE_RE.exec(str);
  if (result) {
    return {
      pageIndex:     parseInt(result[1]),
      pageTotal:     parseInt(result[2]),
      pagePercent:   parseInt(result[3]),
      rowIndexStart: null,
      rowIndexEnd:   null,
      rowsUnknown:   true
    };
  }

  result = STATUS_ROW_OLD_RE.exec(str || '');
  if (result) {
    return {
      pageIndex:     parseInt(result[1]),
      pageTotal:     NaN,
      pagePercent:   parseInt(result[2]),
      rowIndexStart: null,
      rowIndexEnd:   null,
      rowsUnknown:   true
    };
  }

  return null;
};

// 狀態列說的行數比畫面放得下的還多 ⇒ 這一幀是照**改列數之前**的大小畫的（視窗剛變矮：改大小的
// 通知還沒到 PTT，它回的舊版面被夾進新的列數，內容缺了中間）。這種幀不能拿來累積。
export function statusRowFits(status, rows) {
  return !status || status.rowIndexEnd == null ||
    status.rowIndexEnd - status.rowIndexStart + 1 <= rows - 1;
}

// pmore 的 ASCII 動畫詢問列（pmore.c PMORE_MSG_MOVIE_DETECTED，畫在 b_lines 取代
// 狀態列）。這張畫面**也是文章 pager**——開文的落地判斷要認它，否則等到逾時。
// 但它停在 vkey()：除了 n／↑／←／q，任何鍵（含 PgDn、空白、Enter）都會開始播放
// （pmore.c `if (w != 'n' && w != KEY_UP && w != KEY_LEFT && w != 'q')`），所以它
// **刻意不算** parseStatusRow：好讀的自動翻頁只在有狀態列時送鍵，留給使用者回答。
const MOVIE_PROMPT_TEXT = '這份文件是可播放的文字動畫，要開始播放嗎？';
export function isMoviePromptRow(str) {
  return String(str || '').indexOf(MOVIE_PROMPT_TEXT) >= 0;
}

// 這一頁的畫面簽章（翻頁交易的 ack、累積去重的鍵）。有行號就是 "S~E"；沒有行號的
// 變體（rowsUnknown）退而用頁碼＋百分比——每次 PageDown 都會讓 dispe 前進，兩者
// 至少一個會變；萬一兩個都沒變，最壞是那一頁的交易等到 watchdog 放棄，不會送重複鍵。
export function statusSignature(status) {
  if (!status) return null;
  if (status.rowsUnknown) return 'p' + status.pageIndex + '@' + status.pagePercent + '%';
  return status.rowIndexStart + '~' + status.rowIndexEnd;
}

// 選單畫面底部狀態列＝ MENU 指紋（term_buf.setPageState / classifyListScreen）。
//
// **這是 menu.c#domenu 子選單唯一的指紋**：setPageState 的 row0 白名單只有
// 【主功能表】/【分類看板】/【精華文章】，而 (X)yz 系統資訊區的 row0 是【工具程式】、
// (U)ser 個人設定區等亦然 ⇒ 這條 regex 失配，整個子選單就落進「沒有分支命中」，
// 沿用上一幀的 pageState（setPageState 刻意沒有 reset 分支）。
//
// ── 這一列有兩種格式，必須同時吃 ───────────────────────────────────────────
//
// 舊格式（CONFIRMED @ mbbsd/menu.c#show_status，vbarf 的 format string 逐段）：
//   ANSI "%d/%d周%c%c %d:%02d"  ANSI "%-14s"(SHM->today_is)
//   ANSI " 線上" ANSI "%d" ANSI "人,我是" ANSI "%s" ANSI ",呼叫器" ANSI "%s"
//   "\t"（vbarf 之後靠右對齊） ANSI "(h)" ANSI "說明"
//   實例：`9/10周四 17:09 [ 射手時 ]    線上25809人,我是<id>,呼叫器開啟          (h)說明`
//
// 新格式（CONFIRMED @ pttbbs origin/piaip.newui 7e35b24e，menu.c#show_status(menu_index, cmdtitle)）：
//   VCLR_FOOTER_CAPTION " %s "(cmdtitle) ANSI(1;33;45) "%-14s"(today_is)
//   ANSI(30;47) " %d/%d 週%s %d:%02d | " ANSI(31) "%s"(userid) ANSI(30)
//   然後才接 " | 線上" ANSI(31) "%d" ANSI(30) "人"；vbarlr 靠右
//   子選單 "(←)回到上層 (h)說明 "、主選單 "(h)說明 "。
//   **子選單在 stream_width(lbuf)+22 > t_columns-1 時 lbuf[n]=0，整段「 | 線上N人」
//   被截掉**（80 欄幾乎必然）⇒ 線上人數不是新格式的錨點。
//
// ⇒ 兩種格式各用自己精確的指紋，任一命中即為選單狀態列：
//   舊：`%d/%d周%s %d:%02d` ＋ `線上N人`
//   新：`%d/%d 週%s %d:%02d | `（週、前後空白、「 | 」分隔都是 show_status 的必印段）
// 不採用公告建議的「只辨識最開頭的分類標籤」：標籤集合（主功能表／休閒遊樂／…）
// 無法窮舉，而且舊格式根本沒有這一段。
//
// 兩條都不錨定 `^`（新格式最左側是 cmdtitle）；誤命中由**既有的**閘門吸收：
//   term_buf.setPageState 先要求 row 0 是反白標題列
//     （isUnicolor(0,0,TITLE_ROW_UNICOLOR_COLS) && isUnicolor(0, cols-20, cols-10)）才會走到這裡；
//   list_session.classifyListScreen 另有 row0 白名單。
//
// ⚠️ 2026-09 之前這裡寫的是 `[%d/%d 星期%c%c %d:%02d] … [呼叫器]%s`，**那個格式
// pttbbs 史上不存在**（「星期」二字全 source 都沒有）⇒ parseListRow 恆為 false 的死碼，
// 當時的 fixture 照同一個錯誤假設生成而把錯誤鎖死 —— **指紋的 fixture 必須來自
// source 或線上實測位元組，不可與被測程式共用同一個假設**。
//
// 舊格式的細節：
//  1. `周%c%c` 取的是 myweek = "日一二三四五六" 的**兩個 Big5 位元組＝一個字**。
//  2. today_is 是站長可改的任意文字（`%-14s` 補的是位元組寬度）⇒ 不對它做任何假設。
//  3. 尾端的 `\t` → `(h)說明` 不比對：會消失／被擠掉的段落一旦要求就整列失配。
const LIST_ROW_OLD_DATE_RE = /\d{1,2}\/\d{1,2}周[日一二三四五六] +\d{1,2}:\d{2}/;
const LIST_ROW_OLD_ONLINE_RE = /線上\s*\d+\s*人/;
const LIST_ROW_NEW_RE = /\d{1,2}\/\d{1,2} 週[日一二三四五六] \d{1,2}:\d{2} \| /;

export function parseListRow(str) {
  if (!str) return false;
  if (LIST_ROW_NEW_RE.test(str)) return true;
  return LIST_ROW_OLD_DATE_RE.test(str) && LIST_ROW_OLD_ONLINE_RE.test(str);
};

// 同一列裡登入者自己的帳號（cuser.userid），兩種格式都吃（格式見上）：
//   新：`… 週X H:MM | <userid> | 線上…`（子選單「 | 線上N人」可能被截掉 ⇒ 帳號後面
//       只要求字界，不要求「 | 」）
//   舊：`人,我是<userid>,呼叫器`
// 帳號字元照 common/bbs/names.c#is_validuserid：英文字母開頭、其餘英數、2..IDLEN(12)。
// 回小寫（與推文 userid、黑名單同一個比對空間）；認不出 ⇒ null。
const STATUS_USERID_NEW_RE =
  /\d{1,2}\/\d{1,2} 週[日一二三四五六] \d{1,2}:\d{2} \| ([A-Za-z][A-Za-z0-9]{1,11})(?![A-Za-z0-9])/;
const STATUS_USERID_OLD_RE = /人,我是([A-Za-z][A-Za-z0-9]{1,11}),呼叫器/;

export function parseStatusUserid(str) {
  if (!str) return null;
  const m = STATUS_USERID_NEW_RE.exec(str) || (LIST_ROW_OLD_DATE_RE.test(str) && STATUS_USERID_OLD_RE.exec(str));
  return m ? m[1].toLowerCase() : null;
}

// \u6c34\u7403\uff0f\u5ee3\u64ad\u3002\u5403\u7684\u662f b2u(\u539f\u59cb WS bytes)\uff08pttchrome.jsx\uff09\uff0c\u4e0d\u662f\u6e32\u67d3\u5f8c\u7684\u756b\u9762\u3002
// \u5b98\u65b9 mbbsd/mbbsd.c#show_call_in \u2192 mbbsd/kaede.c#outmsg\uff1a
//   \u4e00\u822c        ANSI_COLOR(1;33;46) "\u2605%s" ANSI_COLOR(37;45) " %s " ANSI_RESET
//   PLAY_ANGEL  ANSI_COLOR(1;37;46) "\u2605%s" ANSI_COLOR(37;45) " %s " ANSI_RESET
//
// **\u91cd\u8981\uff1awire \u4e0a\u7684 ANSI \u4e0d\u662f source \u7684\u5b57\u9762\u5e8f\u5217\u3002** PTT \u7528 pfterm\uff08mbbsd/Makefile
// \u7684 USE_PFTERM \u5206\u652f\u7de8 pfterm.o\uff09\uff0c\u5b83\u628a\u756b\u9762\u5b58\u6210 attribute \u9663\u5217\uff0c\u8f38\u51fa\u6642\u7531
// mbbsd/pfterm.c#fterm_chattr **\u91cd\u65b0\u7522\u751f**\u6700\u77ed\u5e8f\u5217\uff0c\u683c\u5f0f\u56fa\u5b9a\u70ba
//   ESC "[" [0;] [1;] [5;] [3<fg>;] [4<bg>] "m"
// \u5176\u4e2d "0" \u53ea\u5728\u300cbold/blink \u7531\u958b\u8f49\u95dc\u300d\u6216\u300cfg/bg \u8b8a\u56de\u9810\u8a2d\u300d\u6642\u51fa\u73fe\uff0c\u4e14
// FTCONF_WORKAROUND_BOLD \u6703\u5728 fg==\u9810\u8a2d(7) \u6642\u5f37\u5236\u88dc\u5370 "37"\u3002
// \u64da\u6b64\u63a8\u5c0e\u672c\u5217\uff1a\u9810\u8a2d attr \u2192 1;33;46 \u5f97 ESC[1;33;46m\uff08bold 0\u21921\u3001fg 3\u3001bg 6\uff09\uff1b
// \u63a5\u8457\u5207\u5230 bold+fg7+bg5 \u6642\uff0c\u56e0 fg \u56de\u5230\u9810\u8a2d\u503c\u800c\u89f8\u767c reset\uff0c\u5f97 ESC[0;1;37;45m
// \u2014\u2014 \u6b63\u662f\u7dda\u4e0a\u5be6\u969b\u89c0\u5bdf\u5230\u7684\u5e8f\u5217\u3002
// \u76f8\u5c0d\u820a\u7248\u653e\u5bec\u4e09\u8655\uff1a
//   - \u958b\u982d 1;33;46\uff08\u4e00\u822c\uff09\uff0f1;37;46\uff08\u5c0f\u5929\u4f7f\uff09
//   - \u4e2d\u6bb5\u6536 "37;45"\uff08upstream \u5b57\u9762\uff09\u8207 "0;1;37;45"\uff08\u7dda\u4e0a pfterm \u7522\u7269\uff09\u5169\u7a2e
//   - \u5c3e\u7aef ESC "[K"\uff08\u6e05\u5230\u884c\u5c3e\uff09\u53ea\u6709\u65b0\u8a0a\u606f\u6bd4\u524d\u4e00\u5247\u77ed\u6642\u624d\u6703\u9001\uff0c\u820a\u7248\u5f37\u5236\u8981\u6c42\u5b83
//     \u2192 \u8a0a\u606f\u8b8a\u9577\u7684\u90a3\u4e00\u5247\u6574\u500b\u6f0f\u6293
// \u767c\u9001\u8005\u6b04\u4e0d\u53ea\u662f ASCII \u5e33\u865f\uff1a\u81ea\u5df1\u7684\u5c0f\u5929\u4f7f\u56de\u7684\u6c34\u7403\uff0cmbbsd/wmsg.c\uff08WATERBALL_ANSWER\uff09\u628a
// from_id \u63db\u6210 angel_load_my_fullnick \u7684\u300c<\u66b1\u7a31>\u5c0f\u5929\u4f7f\u300d\uff08\u53ef\u4ee5\u662f\u4e2d\u6587\uff09\u21d2 \u4e0d\u80fd\u7528 \w\u3002
export const WATERBALL_SCAN_RE =
  /\x1b\[1;3[37];46m\u2605([^\x1b\s]+)\x1b\[(?:0;1;)?37;45m (.+?) \x1b\[m/;
// \u5ee3\u64ad\uff0f\u7cfb\u7d71\u8a0a\u606f\uff1adoupdate \u7684 rel_move \u5148\u628a\u6e38\u6a19\u5b9a\u4f4d\u5230\u5e95\u5217\u518d\u4e0a\u8272\u3002
export const BROADCAST_SCAN_RE =
  /\x1b\[24;\d{2}H\x1b\[1;37;45m([^\x1b]+)(?:\x1b\[24;18H)?\x1b\[m/;

export function parseWaterball(str) {
  var result = WATERBALL_SCAN_RE.exec(str);
  if (result && result.length == 3) {
    return { userId: result[1], message: result[2] };
  } else {
    result = BROADCAST_SCAN_RE.exec(str);
    if (result && result.length == 2) {
      return { message: result[1] };
    }
  }

  return null;
};

// 一字雙色（複製時 term_buf.getText 寫成「後半的色差＋`;50m`」緊貼在字前面，本專案自有慣例）
// → PTT 的 SGR 66。輸入是貼上漏斗的輸出：ESC 已換成 Ctrl-U（編輯器的「插入 ESC」）。
//   `^U[<後半>;50m<字>` ⇒ `^U[66;<後半>m<字>`
// pfterm.c#fterm_param 的 66 把當下屬性記成下一個字的前半，後面的參數才改成後半，並一直
// 留著 ⇒ 與「字前的顏色＝前半、色差＝後半、之後延續後半」逐項相同（空參數＝0＝重設也一樣）。
// 字的兩個 byte 必須相連：server 一次收一整個字（io.c#vkey_read），中間夾東西前半就被丟掉。
// 後面不是全形字就不轉：半形字沒有兩半，原序列的顏色本來就對（server 不理 50）。
const HALF_COLOR_RE = /\x15\[((?:[0-9]*;)+)50m(?=[^\x00-\x7f])/g;
export function ansiHalfColorConv(it) {
  return it.replace(HALF_COLOR_RE, (_, params) => '\x15[66;' + params.slice(0, -1) + 'm');
};
