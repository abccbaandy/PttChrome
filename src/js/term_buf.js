// Terminal Screen Buffer, displayed by TermView

import { Event, reportIsolatedError, runIsolated } from './event';
import { ColorState } from './term_ui';
import { b2u, textCellWidth, parseStatusRow, parseListRow, parsePagerFooterContext } from './string_util';
import { isWideCellCode, cellText } from './unicode_cells';
import { cjkUrlExtension, encodeCjkUrlExtension } from './url_cjk';
import { trimUrlTailLength } from './url_trim';
import { oscHyperlinkHref } from './osc_hyperlink';
import { ringBell } from './bell';
import { MOUSE_CURSOR_URLS } from './mouse_cursors';
import {
  ACT_NONE,
  CUR_BACK,
  isEdgeCursor,
  resolveMouseRegion,
  visibleHintBand,
  cursorCss
} from './mouse_regions';
import { MouseReportState } from './mouse_report';
import { isAnyKeyAgreesScreen, resolveDismiss } from './screen_dismiss';
import { classifyPushScreen, isTextAreaPromptRow } from './push_screen';
import { isChatWindowScreen, isOfoReplyScreen } from './waterball_reply';
import { parseMenuItemRow, isMenuScreen } from './menu_items';
import { isFooterWaterball, isMenuUnderWaterball } from './waterball_row';
import { isMailListFooter, isMailListRows, mailHeaderRow, MAIL_HEADER_SCAN_ROWS } from './mail_list';
import { isEssenceItemRow, isEssenceListFooter, isEssenceMouseFooter, isEssenceListRows, ESSENCE_HEADER_SCAN_ROWS } from './essence_list';
import { CLASS_ROOT_FIRST_ROW, isClassRootFooter, isClassRootRows } from './class_root';
import { footerCaption, footerSelectCaption, isArchiveListFooter, isArticleListFooter, isBoardListFooter, isCommentListScreen, isEditorFooter } from './screen_captions';
import {
  ARCHIVE_LIST,
  BOARD_LIST,
  MENU_TITLES,
  isArticleListTitleRow,
  rowHasAnyTitle,
  rowHasTitle,
  TITLE_ROW_UNICOLOR_COLS
} from './screen_titles';
import { isLiveStatusRow } from './live_mode';
import { PAGE_STATE } from './screen_model';

// Quiet period (ms) after the last redraw window before pageState is promoted to
// `settledPageState`. Must exceed the 30ms notify debounce so a transient
// half-painted frame (empty last row → pageState 0) re-arms the timer instead of
// settling: while data keeps arriving every ~30ms the timer never fires, so it
// only captures the final stable value once PTT stops sending. See
// docs/easy-reading.md (settle 後判斷). Tunable; raise if slow links premature-settle.
const SETTLE_MS = 50;

// DEC 2026 Synchronized Output 的保險絲：收到 BSU（`ESC[?2026h`）卻遲遲等不到
// ESU（`ESC[?2026l`）時，最多壓住畫面這麼久就強制補畫。會發生的情境是連線中斷在
// 一幀中間、或 server 端異常。取 250ms 的理由：正常情況下同一幀的位元組塊間隔遠
// 小於它（一幀被 3072-byte OBUFSIZE 拆開而已），而 CommandQueue 的軟逾時是 3000ms
// （command_queue.js）⇒ 保險絲永遠先動，不會讓「畫面卡住」惡化成「命令逾時」。
const SYNC_SAFETY_MS = 250;

// 終端機的 16 色前景色票（索引 0-7 dark、8-15 bright；ANSI 的 3x ⇒ x，1;3x ⇒ 8+x）。
// export 是為了讓 React 側的 UI 引用**同一份**顏色而不是自己抄一組十六進位碼
// （長推文的型別選項就是這樣拿 PTT 原生配色的，見 long_push.js#PUSH_TYPE_COLOR）。
export const termColors = [
  // dark
  '#000000', // black
  '#800000', // red
  '#008000', // green
  '#808000', // yellow
  '#000080', // blue
  '#800080', // magenta
  '#008080', // cyan
  '#c0c0c0', // light gray
  // bright
  '#808080', // gray
  '#ff0000', // red
  '#00ff00', // green
  '#ffff00', // yellow
  '#0000ff', // blue
  '#ff00ff', // magenta
  '#00ffff', // cyan
  '#ffffff'  // white
];

export const termInvColors = [
  // dark
  '#FFFFFF', // black
  '#7FFFFF', // red
  '#FF7FFF', // green
  '#7F7FFF', // yellow
  '#FFFF7F', // blue
  '#7FFF7F', // magenta
  '#FF7F7F', // cyan
  '#3F3F3F', // light gray
  // bright
  '#7F7F7F', // gray
  '#00FFFF', // red
  '#FF00FF', // green
  '#0000FF', // yellow
  '#FFFF00', // blue
  '#00FF00', // magenta
  '#FF0000', // cyan
  '#000000'  // white
];


// 白底黑字（PTT 的反白）。getFg/getBg 已把 invert 攤平 ⇒ 兩種編碼（ESC[0;7m 與
// 直接送 fg=0/bg=7）都認得。isCursorOnInputField 用它認輸入欄。
export function isReversedCell(ch) {
  return !!ch && ch.getFg() === 0 && ch.getBg() === 7;
}

function TermChar(ch) {
  this.ch = ch;
  this.resetAttr();
  this.needUpdate = false;
  this.isLeadByte = false;
  this.startOfURL = false;
  this.endOfURL = false;
  this.partOfURL = false;
  this.partOfKeyWord = false;
  this.keyWordColor = '#ff0000';
  this.fullurl = '';
  // server 以 OSC 8 指定的連結（已過白名單的 href，'' ＝沒有）。寫入時由
  // TermBuf.puts 從「目前的連結狀態」蓋上，擦除時清掉；updateCharAttr 以它為準
  // 產生 URL 旗標（優先於 uriRegEx）。
  this.hyperlink = '';
}

// static variable for all TermChar objects
TermChar.defaultFg = 7;
TermChar.defaultBg = 0;

TermChar.prototype = {

  // SGR 參數。**逐個索引走而不是 forEach**：38/48/58 後面跟的是子參數
  // （`38;5;n` 256 色、`38;2;r;g;b` truecolor），必須整組吃掉才不會被當成獨立的
  // SGR —— 否則 `ESC[38;5;123m` 的 `5` 會變成 blink、`ESC[38;2;200;30;40m` 的
  // `30`/`40` 會變成黑字黑底。PTT 目前只送 `ESC[ [0;] [1;] [5;] [3x;] [4x] m`
  // （pfterm.c#fterm_chattr 重新產生的最短序列），但 2026-09 的公告主軸就是
  // 「本站預計未來會不定期增加輸出的控制碼類形」，所以這裡先擋起來。
  // 守護：tests/unit/ansi_parser_sgr_subparams.test.js
  assignParams: function(params) {
    for (var i = 0; i < params.length; ++i) {
      var v = params[i];
      switch (v) {
      case 0: // reset
        this.resetAttr();
        break;
      case 1: // bright
        this.bright=true;
        break;
      case 4:
        this.underLine=true;
        break;
      case 5: // blink
      case 6:
        this.blink=true;
        break;
      case 7: // invert
        this.invert=true;
        break;
      case 8:
        // invisible is not supported
        break;
      /*
      case 22: // normal, or not bright
        this.bright=false;
        break;
      case 24: // not underlined
        this.underLine=false;
        break;
      case 25: // steady, or not blink
        this.blink=false;
        break;
      case 27: // positive, or not invert
        this.invert=false;
        break;
      */
      case 38: // 前景擴充色
      case 48: // 背景擴充色
      case 58: // 底線擴充色
        // 只負責**把子參數吃掉**，不實作 256/truecolor 上色：我們的色票是 16 色
        // （termColors），PTT 也不送。`5` → 再吃 1 個；`2` → 再吃 3 個；其餘視為
        // 沒有子參數（有些終端機會送裸的 38 當 no-op）。
        if (params[i + 1] === 5) i += 2;
        else if (params[i + 1] === 2) i += 4;
        break;
      case 66:
        // PTTBBS 自訂的「一字雙色」（2026-09-20 公告，非 ANSI/ECMA 標準）。
        // 語意（mbbsd/pfterm.c#fterm_param 的 `case 66`）：把**當下累積到的屬性**
        // 快照成下一個字元的「前半格」顏色，序列剩下的參數繼續改一般屬性、成為
        // 「後半格」顏色。線路格式是 `ESC[<前半>m ESC[66;<後半>m <字>`
        // （pfterm.c#fterm_rawattr_half），快照只被下一個字元消費一次。
        //
        // **預設的 Big5 連線收不到它**：pfterm.c 的 `FTCONF_DBCS_OUTPUT_SGR66` 是 0、
        // `FTCONF_UTF8_OUTPUT_SGR66` 才是 1。只有 pref `connectionEncoding: 'utf8'`
        // （實驗性，wire_charset.js）會收到。公告也說「如果你目前是用 Big5
        // 與 PTT 連線，基本上不會收到」。
        //
        // 所以這裡是**有意的 no-op**，不是「剛好落在下面 default 的範圍外」。
        // 忽略它的結果正是公告描述的降級行為：整個字用後半格的顏色。
        // 真要實作渲染的觸發條件與代價見 docs/handoff/sgr66-render.md。
        // 守護：tests/unit/ansi_parser_sgr66.test.js
        break;
      default:
        if (v <= 37) {
          if (v >= 30) { // fg
            this.fg = v - 30;
          }
        } else if (v >= 40) {
          if (v<=47) { //bg
            this.bg = v - 40;
          }
        }
        break;
      }
    }
  },

  copyFromNewChar: function() {
    this.ch = TermChar.newChar.ch;
    this.isLeadByte = TermChar.newChar.isLeadByte;
    this.hyperlink = '';
    this.resetAttr();
  },

  copyAttr: function(attr) {
    this.fg = attr.fg;
    this.bg = attr.bg;
    this.bright = attr.bright;
    this.invert = attr.invert;
    this.blink = attr.blink;
    this.underLine = attr.underLine;
  },

  resetAttr: function() {
    this.fg = 7;
    this.bg = 0;
    this.bright = false;
    this.invert = false;
    this.blink = false;
    this.underLine = false;
  },
  
  getFg: function() {
    if (this.invert)
      return this.bright ? (this.bg + 8) : this.bg;
    return this.bright ? (this.fg + 8) : this.fg;
  },

  getBg: function() {
    return this.invert ? this.fg : this.bg;
  },

  getColor: function() {
    return new ColorState(this.getFg(), this.getBg(), this.blink);
  },

  isUnderLine: function() {
    return this.underLine;
  },

  isStartOfURL : function() {
    return this.startOfURL;
  },

  isEndOfURL : function() {
    return this.endOfURL;
  },

  isPartOfURL : function() {
    return this.partOfURL;
  },

  isPartOfKeyWord : function() {
    return this.partOfKeyWord;
  },

  getKeyWordColor : function() {
    return this.keyWordColor;
  },

  getFullURL: function() {
    return this.fullurl;
  }
};

TermChar.newChar = new TermChar(' ')

export function TermBuf(cols, rows) {
  this.cols = cols;
  this.rows = rows;
  this.view = null;
  this.cur_x = 0;
  this.cur_y = 0;
  this.cur_x_sav = -1;
  this.cur_y_sav = -1;
  this.scrollStart = 0;
  this.scrollEnd = rows-1;
  // DECAWM（`ESC[?7h/l`）。預設 ON ＝ VT100 預設，也是舊版 PTT（不送 ?7）下的原行為；
  // 新版 PTT 連線當下送 `?7l`（mbbsd/term.c#term_init）。
  this.autoWrap = true;
  // OSC 8 的「目前連結」：之後 puts 寫進的每一格都蓋上它（見 setHyperlink）。
  this.hyperlink = '';
  this._nowHighlight = -1;
  Object.defineProperty(this, 'nowHighlight', {
    set: this.setHighlight.bind(this),
    get: function() { return this._nowHighlight; }.bind(this)
  });
  this.tempMouseCol = 0;
  this.tempMouseRow = 0;
  // 指標壓在 <a>／我們自己的浮動按鈕上（App.onMouse_move 傳進來）。它們是元素層的
  // 可點物件，在點擊優先權表上贏過滑鼠瀏覽 ⇒ 邊緣翻頁的提示帶要讓位。
  this._overAnchor = false;
  // 指標底下那一列推文的可點區（{start,end}，不在推文列上＝null），見 onMouse_move。
  this._pusherRange = null;
  // 滑鼠停在哪一格代表什麼動作（mouse_regions 的 ACT_*）與它的目標列。
  // 改版前是 0..14 的 mouseCursor 數字，同時兼任「長什麼樣」與「點了做什麼」。
  this.mouseAction = ACT_NONE;
  this.mouseActionRow = -1;
  this.highlightCursor = true;
  this.useMouseBrowsing = true;
  //this.scrollingTop=0;
  //this.scrollingBottom=23;
  this.attr = new TermChar(' ');
  this.disableLinefeed = false;
  this.altScreen = '';
  this.changed = false;
  this.posChanged = false;
  // notify 每處理一次內容或游標變動就加一：screen_model.screenOf 的「一幀」以它為界。
  this.frameSeq = 0;
  this.pageState = PAGE_STATE.NORMAL;
  // 最近一張認得出的選單／列表畫面是精華區（標題列【精華文章】）⇒ 之後開的 pager 是精華區
  // 文章，不是看板文章（見 pagerContext）。只在 setPageState 判出 1／2 的那一幀改寫。
  this.pagerFromEssence = false;
  // 同上，但那張列表是封存文章（底列「封存文章」）。說明、資訊框蓋住底列時沿用。
  this.pagerFromArchive = false;
  this.forceFullWidth = false;

  this.startedEasyReading = false;
  this.prevPageState = PAGE_STATE.NORMAL;
  // Debounced pageState: updated only once the screen has been quiet for
  // SETTLE_MS, so transient half-painted frames never pollute it. EasyReading's
  // auto re-enable keys off the clean 2 (list) -> 3 (article) settled transition.
  this.settledPageState = PAGE_STATE.NORMAL;
  this.prevSettledPageState = PAGE_STATE.NORMAL;
  this._settleTimer = null;

  this.lines = new Array(rows);

  this.pageLines = [];

  // ---- 列表好讀的累積緩衝（兩種列表各一份，刻意不共用）----------------------
  // listRenderMode：'native' | 'buffer' | 'frozen' —— 全專案十幾個消費端的分岔點
  // （滑鼠座標換算、左鍵路徑、滾輪、游標高亮、onMouse_move…）。
  // listRenderOwner：buffer/frozen 時是誰在畫（js/list_render_owner.js 的
  // OWNER_ARTICLE_LIST / OWNER_BOARD_LIST）。兩個 session 都掛在 screenSettled 上，
  // **同一幀**可能一邊要 engage、另一邊要收攤 ⇒ 沒有這個欄位就是靜默的競態。
  this.listRenderMode = 'native';
  this.listRenderOwner = null;
  // 文章列表（ListSession）：升冪的文章列 ＋ 平行的文章編號（置底列為 null）。
  this.listLines = [];
  this.listLineNums = [];
  // 看板列表（BoardListSession）：升冪的看板列 ＋ 平行的看板編號。**獨立欄位**——
  // 共用的話「進板 → ← 回看板列表」會讓兩個 session 的 cleanup 互相清掉對方的緩衝。
  this.brdListLines = [];
  this.brdListLineNums = [];

  // 逐列 dirty 旗標：updateCharAttr 升起（由 ch.needUpdate 聚合）、term_view.redraw
  // 是**唯一**的清除點。初值全 true ＝ 首幀必須整份畫一次；redraw 用嚴格
  // `=== false` 判定，別把它退回 new Array(rows)（undefined 恰好也能過，但語意
  // 從此靠巧合成立）。
  this.lineChangeds = new Array(rows).fill(true);

  // Per-settle-window accumulation of the rows the SERVER wrote (puts/clear/
  // erase/scroll — see _touchRows call sites), frozen into settleSnapshot when
  // the settle timer fires (_armSettleTimer).
  //
  // **Deliberately NOT derived from lineChangeds** (docs/easy-reading-list.md
  // invariant 2). needUpdate stopped being sticky in 2026-08 (updateCharAttr now
  // clears it per row), so lineChangeds IS a real dirty set today — but its window
  // and its semantics are still the wrong ones here:
  //   - window: lineChangeds is cleared by term_view.redraw, so ONE settle window
  //     can span several redraws and lose earlier rows.
  //   - semantics: local forced repaints (lineChangeds.fill(true) in
  //     easy_reading._forceRepaint / list_session._forceRedraw) feed lineChangeds
  //     but must NEVER feed this set — burst classification asks "which rows did
  //     the SERVER write in this response", and mixing local paints in is exactly
  //     invariant 2b (holding a nav key would starve the settle forever).
  this._settleChangedRows = new Set();
  this.settleSnapshot = null;
  // True iff the SERVER produced activity (content write or cursor escape) since
  // the settle timer was last (re-)armed. notify() re-arms the timer only when
  // this is set: purely LOCAL repaints (list easy reading's _forceRedraw on every
  // held-down nav key ~30ms apart) must not keep postponing a pending settle, or
  // the CommandQueue expects starve and prefetch wedges while a key is held.
  this._serverActivity = false;
  // True iff a server cursor escape moved the cursor during the current settle
  // window. Frozen into settleSnapshot.cursorMoved: a response whose content
  // window and final cursor-park window straddle a >SETTLE_MS gap settles
  // TWICE, and the second (cursor-only, zero content rows) settle must still
  // reach the ListSession/CommandQueue — its screen is the complete response.
  this._settleCursorMoved = false;

  // ---- DEC 2026 Synchronized Output（BSU/ESU）------------------------------
  // PTT 從 2026-09 起把每個 doupdate() 包在 `ESC[?2026h` … `ESC[?2026l` 之間
  // （pfterm.c#doupdate 的 fterm_rawbegin／fterm_rawend → io.c#obegin_frame／oend_frame，
  // 送出的序列是 DEC2026_BSU／DEC2026_ESU）。我們只拿它**擋畫面**（BSU 期間不重繪，
  // ESU 一到補一次），**不拿它當 settle**——理由見 tests/unit/term_buf_sync_update.js
  // 開頭與 docs/easy-reading.md：一個 logical page 對應多個 doupdate()，而且
  // `!ft.dirty` 早退路徑會吐零內容的 BSU/ESU 對，ESU 的常態語意是「server 回去等
  // 按鍵了」而非「這一頁畫完了」。（零內容的 BSU/ESU 對是線上實測；upstream 4784fab4 的
  // `!ft.dirty` 早退不經 rawbegin，且 io.c 的 BSU 是 OFRAME_PENDING 延到首次輸出才送，未重驗線上版。）
  // 沒收到 2026 的環境（登入畫面、舊 server、其他站台）`inSyncUpdate` 恆 false
  // ⇒ 下面的 early-return 永不命中 ⇒ 行為與加這段之前逐字相同。
  this.syncUpdateEnabled = true; // 程式層 kill switch（無 UI；e2e/console 可關）
  this.inSyncUpdate = false;
  this._syncSafetyTimer = null;

  // XTerm SGR 滑鼠回報的模式狀態（主機用 ESC[?1000h 這類序列宣告）。
  // `enabled` 由 pref mouseServerReport 寫入（App.onPrefChange），預設關。
  this.mouseReport = new MouseReportState();

  this.viewBufferTimer = 30;

  while (--rows >= 0) {
    var line = new Array(cols);
    var c = cols;
    while (--c >= 0) {
      line[c] = new TermChar(' ');
    }
    this.lines[rows] = line;
    //this.keyWordLine[rows]=false;
  }
  // 解析路徑不需要 DOM：#BBSWindow 只用來設滑鼠游標樣式（用到處已判斷存在）。
  // `yarn debug:screens` 在純 node 裡跑同一份 TermBuf（tests/unit/term_buf_no_dom.test.js）。
  this.BBSWin = typeof document === 'undefined' ? null : document.getElementById('BBSWindow');
}

TermBuf.prototype = {

  resize: function(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    this.lineChangeds.length = rows;
    // 換行列數之後全列重畫：App.setTermSize 之後沒有任何強制重繪，而新增的 slot
    // 是 undefined、新建的 TermChar 是 needUpdate = false ⇒ 不補這一行的話新列
    // 永遠不會被畫出來。
    this.lineChangeds.fill(true);
    this.scrollStart = 0;
    this.scrollEnd = rows - 1;
    this.lines.length = rows;
    // 游標也收進來：`cur_y` 超出 lines 時，往上掃列的判斷（_isTextArea）會讀到不存在的列而丟例外。
    this.cur_y = Math.min(this.cur_y, rows - 1);
    this.cur_x = Math.min(this.cur_x, cols - 1);
    for (let r = 0; r < rows; r++) {
      if (!this.lines[r]) {
        this.lines[r] = new Array(cols);
      }
      this.lines[r].length = cols;
      for (let c = 0; c < cols; c++){
        if (!this.lines[r][c]) {
          this.lines[r][c] = new TermChar(' ');
        }
      }
    }
  },

  timerUpdate: null,

  uriRegEx: /((ftp|http|https|telnet):\/\/([A-Za-z0-9_]+:{0,1}[A-Za-z0-9_]*@)?([A-Za-z0-9_#!:.?+=&%@!\-\/\$\^,;|*~'()]+)(:[0-9]+)?(\/|\/([A-Za-z0-9_#!:.?+=&%@!\-\/]))?)|(pid:\/\/(\d{1,10}))/ig,

  setView: function(view) {
    this.view = view;
  },

  assignParamsToAttrs: function(params) {
    this.attr.assignParams(params)
  },

  puts: function(str) {
    if (!str)
      return;
    var cols = this.cols;
    var lines = this.lines;
    var n = str.length;
    var line = lines[this.cur_y];
    for (var i = 0; i < n; ++i) {
      var ch = str[i];
      switch (ch) {
      case '\x07':
        // BEL。pttbbs 的 bell()（mbbsd/term.c）在 captcha／棋類／水球等處會送。
        // 只出聲，不做視覺提示：畫面通知在這裡分不出「哪件事在叫」，反而會誤導。
        // ringBell 自己吃掉所有錯誤並節流，這條熱路徑上不需要任何守門。
        ringBell();
        // 水球收件匣：PTT 畫完水球才響鈴 ⇒ 這一刻底列是完整的一則（自己吃掉所有錯誤）。
        if (this.onBell) this.onBell();
        continue;
      case '\b':
        this.back();
        continue;
      case '\r':
        this.carriageReturn();
        continue;
      case '\n':
      case '\f':
      case '\v':
        this.lineFeed();
        line = lines[this.cur_y];
        continue;
      case '\0':
          continue;
      }
      //if( ch < ' ')
      //    //dump('Unhandled invisible char' + ch.charCodeAt(0)+ '\n');

      if (this.cur_x >= cols) {
        if (this.autoWrap) {
          // next line
          if(!this.disableLinefeed) this.lineFeed();
          this.cur_x=0;
          line = lines[this.cur_y];
        } else {
          // DECAWM off：停在最後一格覆寫（xterm 行為）。pfterm 在 FTCONF_AUTO_WRAP=0
          // 下自己就不會寫出第 80 欄（pfterm.c#out_ftchar），會走到這裡的只有
          // 亂碼／DBCS 被切半這類 server 也算不準寬度的情形 —— 正是公告要防的破版。
          this.cur_x = cols - 1;
        }
        this.posChanged=true;
      }

      switch (ch) {
      case '\t':
        this.tab();
        break;
      default:
        var ch2 = line[this.cur_x];
        ch2.ch=ch;
        ch2.copyAttr(this.attr);
        ch2.hyperlink = this.hyperlink;
        ch2.needUpdate=true;
        ++this.cur_x;
        if (ch2.isLeadByte) // previous state before this function
          line[this.cur_x].needUpdate=true;
        if (this.view.charset == 'UTF-8' && this.isFullWidth(ch) && this.cur_x < cols) {
          ch2 = line[this.cur_x];
          ch2.ch = '';
          ch2.copyAttr(this.attr);
          ch2.hyperlink = this.hyperlink;
          ch2.needUpdate = true;
          ++this.cur_x;
          // assume server will handle mouse moving on full-width char
        }
        this._touchRows(this.cur_y, this.cur_y);
        this.changed = true;
        this.posChanged = true;
      }
    }
    this.queueUpdate();
  },

  // 每次 notify 的 changed 分支跑一次：重算 DBCS lead byte、把逐格的 needUpdate
  // 聚合成 lineChangeds[row]、對變動的列重掃 URI。
  //
  // KNOWN（既有瑕疵，與去 sticky 無關、sticky 下也修不好，本次不處理）：
  // copyFromNewChar() 不清 startOfURL/endOfURL/partOfURL/fullurl，也不清
  // line.uris；insert/del 的列內 splice 又會讓 line.uris 的欄位座標與實際 cell
  // 錯開 ⇒ 舊 URL 旗標可能殘留。只影響 PTT 編輯器畫面（pageState 6），那裡不走
  // 增強渲染。
  updateCharAttr: function() {
    var cols = this.cols;
    var rows = this.rows;
    var lines = this.lines;
    for (var row = 0; row < rows; ++row) {
      var line = lines[row];
      var needUpdate = false;
      for (var col = 0; col < cols; ++col) {
        var ch = line[col];
        if (ch.needUpdate)
            needUpdate=true;
        // Big5 模式下 isFullWidth() 就是「位元組 > 0x7f」（見本檔 isFullWidth；UTF-8 線路的
        // Unicode 格另依 server 字寬判定，全形格後面固定是 WIDE_TRAIL，配對不會錯）。
        // 這是近似而非判準——Big5 的 trail byte 同樣落在 0x81..0xFE，單看一格分不出
        // 頭尾。之所以還是對的，是因為這裡**每一列都從 col 0 起逐對配對**：認出頭就
        // ++col 跳過尾，所以只要該列的高位元組成雙就不會錯。
        // 失效條件（無法在這一層修）：列內出現奇數個高位元組時（半個全形字被覆蓋、
        // 或全形字被畫面右緣切斷），其後的配對整個位移一格。cell-based 的終端機沒有
        // byte-stream 狀態可以回推，PTT server 端的 pfterm 也受同樣限制。
        if ( this.isFullWidth(ch.ch) && (col + 1) < cols ) {
          ch.isLeadByte = true;
          ++col;
          var ch0 = ch;
          ch = line[col];
          if (ch.needUpdate)
            needUpdate = true;
          // ensure simutaneous redraw of both bytes
          if ( ch0.needUpdate != ch.needUpdate ) {
            ch0.needUpdate = ch.needUpdate = true;
          }
        }
        // 這裡曾有一段 `else if (ch.isleadbyte && ...) line[col+1].needUpdate = true`
        // ——欄位名大小寫打錯（正確是 isLeadByte），條件恆為 undefined，2014 年寫下後
        // 從未執行過。已刪：它要保證的「全形字的頭被半形字蓋掉時，被孤立的尾格也要
        // 重畫」，puts() 在寫入當下就給了（`if (ch2.isLeadByte) line[cur_x].needUpdate
        // = true`）。守護 tests/unit/term_buf_dirty_rows.test.js「覆蓋全形字的 lead
        // byte」。別把它加回來。
        ch.isLeadByte = false;
      }

      if (needUpdate) { // this line has been changed
        this.lineChangeds[row] = true;
        // perform URI detection again
        // remove all previously cached uri positions
        if (line.uris) {
          var uris = line.uris;
          var nuris = uris.length;

          for (var iuri = 0; iuri < nuris; ++iuri) {
            var uri = uris[iuri];
            line[uri[0]].startOfURL = false;
            line[uri[0]].endOfURL = false;
            line[uri[0]].fullurl = '';
            line[uri[1]-1].startOfURL = false;
            line[uri[1]-1].endOfURL = false;
            line[uri[1]-1].fullurl = '';
            for (var col=uri[0]; col < uri[1]; ++col) {
              line[col].partOfURL = false;
              line[col].needUpdate = true;
            }
          }
          line.uris=null;
        }
        var s = '';
        if (this.view.charset != 'UTF-8') {
          // 每格一個字元的 URL 掃描字串：全形字（Big5 lead＋trail、全形 Unicode 格＋
          // WIDE_TRAIL）換成 \xab\xcd，半形的 Unicode 格換成一個非 URL 字元。配對直接用
          // 上面剛算好的 isLeadByte，與畫面同一套。
          for (var col = 0; col < cols; ++col) {
            var cell = line[col];
            if (cell.isLeadByte) s += '\xab';
            else if (col > 0 && line[col - 1].isLeadByte) s += '\xcd';
            else if (cell.ch.charCodeAt(0) > 0x7f) s += '\x01';
            else s += cell.ch;
          }
        } else {
          for (var col = 0; col < cols; ++col)
            s += line[col].ch;
          var str = '';
          for (var i = 0; i < s.length; ++i) {
            str += s.charAt(i);
            if (this.isFullWidth(s.charAt(i)))
              str += s.charAt(i);
          }
          s = str;
        }
        var res;
        var uris = null;
        // pairs of URI start and end positions are stored in line.uri.
        while ( (res = this.uriRegEx.exec(s)) !== null ) {
          if (!uris)   uris = [];
          var uriEnd = res.index + res[0].length;
          // 結尾的句尾標點／不成對括號屬於句子不屬於 URL（src/js/url_trim.js）。
          // 必須在 CJK 延伸判定**之前**縮：被砍掉的那個 `)` 本來就會讓
          // cjkUrlExtension 的「前導必須是 / 或 =」守門拒絕延伸，先縮才問得對。
          // 縮 uriEnd 就等於同時縮 uri[1] ⇒ partOfURL / endOfURL / fullurl 三者
          // 自動一致（它們全部由 uri[0]..uri[1] 推導，見下方寫旗標那一段）。
          uriEnd -= trimUrlTailLength(res[0]);
          var cjkExt = '';
          // CJK path extension (Big5 branch only: non-ASCII byte pairs were
          // replaced by \xab\xcd above, so uriRegEx always stops right before
          // a Chinese char — e.g. /wiki/戈黛娃夫人). Decode the raw tail and
          // let url_cjk.js decide how far the URL really extends.
          if (this.view.charset != 'UTF-8' && s.substr(uriEnd, 2) === '\xab\xcd') {
            var rawTail = '';
            for (var tc = uriEnd; tc < cols; ++tc)
              rawTail += line[tc].ch;
            cjkExt = cjkUrlExtension(s.charAt(uriEnd - 1), b2u(rawTail));
            if (cjkExt)
              uriEnd += textCellWidth(cjkExt); // cells == columns
          }
          var uri = [res.index, uriEnd, cjkExt];
          uris.push(uri);
          // dump('found URI: ' + res[0] + '\n');
        }

        // OSC 8：server 指定的連結範圍＝連續、hyperlink 相同的格子。它優先於
        // uriRegEx（PTT 公告建議 2）：重疊的 regex 命中整條丟掉，否則連結文字本身
        // 長得像網址時會被切成兩個 <a>、其中一段指向錯的 href。uri[3] 帶 href。
        var oscSpans = null;
        for (var col = 0; col < cols; ) {
          var link = line[col].hyperlink;
          if (!link) { ++col; continue; }
          var spanStart = col;
          while (col < cols && line[col].hyperlink === link) ++col;
          if (!oscSpans) oscSpans = [];
          oscSpans.push([spanStart, col, '', link]);
        }
        if (oscSpans) {
          uris = (uris || []).filter(function(u) {
            return !oscSpans.some(function(o) { return u[0] < o[1] && o[0] < u[1]; });
          }).concat(oscSpans).sort(function(a, b) { return a[0] - b[0]; });
        }

        if (uris) {
          line.uris = uris;
          // dump(line.uris.length + "uris found\n");
        }
        //
        if (line.uris) {
          var uris = line.uris;
          var nuris = uris.length;
          for (var iuri = 0; iuri < nuris; ++iuri) {
            var uri = uris[iuri];
            var urlTemp = '';

            for (var col = uri[0]; col < uri[1]; ++col) {
              urlTemp += line[col].ch;
              line[col].partOfURL = true;
              line[col].needUpdate = true; //fix link bug
            }
            var u;
            if (this.view.charset != 'UTF-8')
              u = urlTemp;//this.conv.convertStringToUTF8(urlTemp, this.view.charset,  true);
            else {
              var str = '';
              for (var i = 0; i < urlTemp.length; ++i) {
                str += urlTemp.charAt(i);
                if (this.isFullWidth(urlTemp.charAt(i)))
                  str += urlTemp.charAt(i);
              }
              u = str;
            }
            var urlTemp2 = urlTemp.toLowerCase();
            line[uri[0]].startOfURL = true;
            if (uri[3]) {
              line[uri[0]].fullurl = uri[3];
            } else if (urlTemp2.substr(0,6) == 'pid://') {
              line[uri[0]].fullurl='http://www.pixiv.net/member_illust.php?mode=big&illust_id='+urlTemp2.substr(6,15);
            } else {
              // CJK extension: urlTemp's tail is raw Big5 bytes — swap it for
              // the percent-encoded Unicode form so the link actually opens
              // (only the non-ASCII part: an existing %xx must not become %25xx).
              if (uri[2])
                u = urlTemp.slice(0, urlTemp.length - textCellWidth(uri[2])) +
                    encodeCjkUrlExtension(uri[2]);
              line[uri[0]].fullurl = u;
            }
            line[uri[1]-1].endOfURL = true;
            //line[uri[1]-1].needUpdate = true; //fix link bug, some wee need update 2 byte(this byte and prevous byte)
            //for (var col = uri[0]; col < uri[1]; ++col)
            //  line[col].fullurl = g;
          }
        }
        //
        // ---- 去 sticky（2026-08）----
        // needUpdate 的語意是「上一次 notify 之後 server 寫過這一格」，消費完
        // （lineChangeds 已升起、URI 已重掃）就該清掉。以前從來不清 ⇒ 任何寫過
        // 一次的列永遠是 dirty ⇒ term_view.redraw 的逐列 continue 幾乎永不生效，
        // 逐列 patch 也就無從談起。
        // **必須排在 URI 偵測之後**：上面的 teardown 與 fix-link 還會再設一批 true。
        // **lineChangeds 不在這裡清**（唯一清除點是 term_view.redraw），所以
        // 「notify 了但沒 redraw」的幀不會漏畫，easy_reading._forceRepaint /
        // list_session._forceRedraw 的 lineChangeds.fill(true) 也活得下來。
        for (var uc = 0; uc < cols; ++uc)
          line[uc].needUpdate = false;
      }
    }
  },

  // updateCharAttr 丟例外的那一幀：還沒處理到的列只認全形字、標成要重畫，網址不認（含上一次留下的，
  // 位置已經對不上）。旗標照樣消費掉，下一幀才不會又整批重畫。
  _basicCharAttr: function() {
    for (var row = 0; row < this.rows; ++row) {
      var line = this.lines[row];
      if (!line.some(function(ch) { return ch.needUpdate; })) continue;
      var lead = false;
      line.forEach((ch, col) => {
        ch.isLeadByte = lead = !lead && col + 1 < this.cols && this.isFullWidth(ch.ch);
        ch.startOfURL = ch.endOfURL = ch.partOfURL = false;
        ch.fullurl = '';
        ch.needUpdate = false;
      });
      line.uris = null;
      this.lineChangeds[row] = true;
    }
  },

  clear: function(param) {
    var rows = this.rows;
    var cols = this.cols;
    var lines = this.lines;

    switch (param) {
    case 0:
      this._touchRows(this.cur_y, this.rows - 1);
      var line = lines[this.cur_y];
      var col, row;
      for (col = this.cur_x; col < cols; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate = true;
      }
      for (row = this.cur_y; row < rows; ++row) {
        line = lines[row];
        for (col = 0; col < cols; ++col) {
          line[col].copyFromNewChar();
          line[col].needUpdate = true;
        }
      }
      break;
    case 1:
      this._touchRows(0, this.cur_y);
      var line;
      var col, row;
      for (row = 0; row < this.cur_y; ++row) {
        line = lines[row];
        for (col = 0; col < cols; ++col) {
          line[col].copyFromNewChar();
          line[col].needUpdate = true;
        }
      }
      line = lines[this.cur_y];
      for (col = 0; col < this.cur_x; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate = true;
      }
      break;
    case 2:
      this._touchRows(0, this.rows - 1);
      while (--rows >= 0) {
        var col = cols;
        var line = lines[rows];
        while (--col >= 0) {
          line[col].copyFromNewChar();
          line[col].needUpdate = true;
        }
      }
      break;
    }
    this.changed = true;
    this.gotoPos(0, 0);
    this.queueUpdate();
  },

  back: function() {
    if (this.cur_x > 0) {
      --this.cur_x;
      this.posChanged = true;
      this.queueUpdate();
    }
  },

  tab: function(param) {
    var mod = this.cur_x % 4;
    this.cur_x += 4 - mod;
    if (param > 1) this.cur_x += 4 * (param-1);
    if (this.cur_x >= this.cols)
      this.cur_x = this.cols-1;
    this.posChanged = true;
    this.queueUpdate();
  },

  backTab: function(param) {
    var mod = this.cur_x % 4;
    this.cur_x -= (mod > 0 ? mod : 4);
    if (param > 1) this.cur_x -= 4 * (param-1);
    if (this.cur_x < 0)
      this.cur_x = 0;
    this.posChanged = true;
    this.queueUpdate();
  },

  insert: function(param) {
    var line = this.lines[this.cur_y];
    var cols = this.cols;
    var cur_x = this.cur_x;
    if (cur_x > 0 && line[cur_x-1].isLeadByte) ++cur_x;
    if (cur_x == cols) return;
    if (cur_x + param >= cols) {
      for(var col = cur_x; col < cols; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate = true;
      }
    } else {
      while (--param >= 0) {
        var ch = line.pop();
        line.splice(cur_x, 0, ch);
        ch.copyFromNewChar();
      }
      for (var col = cur_x; col < cols; ++col)
        line[col].needUpdate = true;
    }
    this._touchRows(this.cur_y, this.cur_y);
    this.changed = true;
    this.queueUpdate();
  },

  del: function(param) {
    var line = this.lines[this.cur_y];
    var cols = this.cols;
    var cur_x = this.cur_x;
    if (cur_x > 0 && line[cur_x-1].isLeadByte) ++cur_x;
    if (cur_x == cols) return;
    if (cur_x + param >= cols) {
      for (var col = cur_x; col < cols; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate = true;
      }
    } else {
      var n = cols - cur_x - param;
      while (--n >= 0)
        line.splice(cur_x, 0, line.pop());
      for (var col = cols - param; col < cols; ++col)
        line[col].copyFromNewChar();
      for (var col = cur_x; col < cols; ++col)
        line[col].needUpdate = true;
    }
    this._touchRows(this.cur_y, this.cur_y);
    this.changed = true;
    this.queueUpdate();
  },

  eraseChar: function(param) {
    var line = this.lines[this.cur_y];
    var cols = this.cols;
    var cur_x = this.cur_x;
    if (cur_x > 0 && line[cur_x-1].isLeadByte) ++cur_x;
    if (cur_x == cols) return;
    var n = (cur_x + param > cols) ? cols : cur_x + param;
    for (var col = cur_x; col < n; ++col) {
      line[col].copyFromNewChar();
      line[col].needUpdate = true;
    }
    this._touchRows(this.cur_y, this.cur_y);
    this.changed = true;
    this.queueUpdate();
  },

  eraseLine: function(param) {
    var line = this.lines[this.cur_y];
    var cols = this.cols;
    switch (param) {
    case 0: // erase to rigth
      for (var col = this.cur_x; col < cols; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate = true;
      }
      break;
    case 1: //erase to left
      var cur_x = this.cur_x;
      for (var col = 0; col < cur_x; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate=true;
      }
      break;
    case 2: //erase all
      for (var col = 0; col < cols; ++col) {
        line[col].copyFromNewChar();
        line[col].needUpdate = true;
      }
      break;
    default:
      return;
    }
    this._touchRows(this.cur_y, this.cur_y);
    this.changed = true;
    this.queueUpdate();
  },

  deleteLine: function(param) {
    // 游標在捲動範圍外時 DL 是 no-op（VT100）。不擋的話 scrollStart 會被設到
    // scrollEnd 之後，scroll() 的防呆退回全螢幕 ⇒ 範圍外的一個 DL 捲掉整個畫面。
    if (this.cur_y < this.scrollStart || this.cur_y > this.scrollEnd) return;
    var scrollStart = this.scrollStart;
    this.scrollStart = this.cur_y;
    this.scroll(false, param);
    this.scrollStart = scrollStart;
    this.changed = true;
    this.queueUpdate();
  },

  insertLine: function(param) {
    var scrollStart = this.scrollStart;
    if (this.cur_y < this.scrollEnd) {
      this.scrollStart=this.cur_y;
      this.scroll(true, param);
    }
    this.scrollStart = scrollStart;
    this.changed = true;
    this.queueUpdate();
  },

  scroll: function(up, n) {
    var scrollStart=this.scrollStart;
    var scrollEnd=this.scrollEnd;
    if(scrollEnd<=scrollStart) {
      scrollStart=0;
      if(scrollEnd<1) scrollEnd=this.rows-1;
    }
    if(n>=this.rows) // scroll more than 1 page = clear
      this.clear(2);
    else if(n >= scrollEnd-scrollStart+1) {
      var lines = this.lines;
      var cols = this.cols;
      for(var row=scrollStart; row <= scrollEnd; ++row) {
        for(var col=0; col< cols; ++col) {
          lines[row][col].copyFromNewChar();
          lines[row][col].needUpdate=true;
        }
      }
    } else {
      var lines = this.lines;
      var rows = this.rows;
      var cols = this.cols;

      if (up) { // move lines down
        for (var i = 0; i < rows-1-scrollEnd; ++i)
          lines.unshift(lines.pop());
        while (--n >= 0) {
          var line = lines.pop();
          lines.splice(rows-1-scrollEnd+scrollStart, 0, line);
          for (var col = 0; col < cols; ++col)
            line[col].copyFromNewChar();
        }
        for (var i = 0; i < rows-1-scrollEnd; ++i)
          lines.push(lines.shift());
      } else { // move lines up
        for (var i = 0; i < scrollStart; ++i)
          lines.push(lines.shift());
        while (--n >= 0) {
          var line = lines.shift();
          lines.splice(scrollEnd-scrollStart, 0, line);
          for (var col = 0; col < cols; ++col) // clear the line
            line[col].copyFromNewChar();
        }
        for (var i = 0; i < scrollStart; ++i)
          lines.unshift(lines.pop());
      }

      // update the whole screen within scroll region
      for (var row = scrollStart; row <= scrollEnd; ++row) {
        var line = lines[row];
        for (var col = 0; col < cols; ++col) {
          line[col].needUpdate = true;
        }
      }
    }
    this._touchRows(scrollStart, scrollEnd);
    this.changed = true;
    this.queueUpdate();
  },

  gotoPos: function(x,y) {
    // dump('gotoPos: ' + x + ', ' + y + '\n');
    if (x >= this.cols) x = this.cols-1;
    if (y >= this.rows) y = this.rows-1;
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    this.cur_x = x;
    this.cur_y = y;
    this.posChanged = true;
    this.queueUpdate();
  },

  carriageReturn: function() {
    this.cur_x = 0;
    this.posChanged = true;
    this.queueUpdate();
  },

  // 只有游標**正好在**捲動範圍底線上才捲；在範圍下方時往下走到畫面最後一列為止
  // （VT100 IND 語意）。舊寫法 `cur_y < scrollEnd ? ++ : scroll` 在範圍非全螢幕時
  // 會讓範圍外的換行去捲範圍內的列。全螢幕範圍下兩者完全等價。
  lineFeed: function() {
    if (this.cur_y == this.scrollEnd) { // at bottom of scroll region
      this.scroll(false, 1);
    } else if (this.cur_y < this.rows - 1) {
      ++this.cur_y;
      this.posChanged = true;
      this.queueUpdate();
    }
  },

  // DECSTBM（`ESC[top;bottomr`，1-based，0 ＝預設）。
  //   - bottom 超過畫面夾到最後一列（xterm 同做法）：PTT 對 >150 列的 client 送
  //     `ESC[1;150r`，列數較少時直接寫進 scrollEnd 會讓游標被推出 buffer。
  //   - top >= bottom 是無效範圍，整條忽略（VT100）。
  //   - 生效後游標回原點（VT100；PTT 自己會緊接 CUP 復位，兩者不衝突）。
  setScrollRegion: function(top, bottom) {
    var t = (top > 0 ? top : 1) - 1;
    var b = (bottom > 0 ? Math.min(bottom, this.rows) : this.rows) - 1;
    if (t >= b) return;
    this.scrollStart = t;
    this.scrollEnd = b;
    this.gotoPos(0, 0);
  },

  // DECAWM（`ESC[?7h` / `ESC[?7l`）。
  setAutoWrap: function(on) {
    this.autoWrap = !!on;
  },

  // OSC 8：之後寫入的字帶這條連結；'' ＝結束連結。白名單（只收 http/https）與
  // Big5 網址的解碼都在 osc_hyperlink.js，這裡只存結果。
  setHyperlink: function(uri) {
    this.hyperlink = oscHyperlinkHref(uri, b2u);
  },

  // BSU（`ESC[?2026h`）：server 宣告「這一幀我還沒寫完」。壓住重繪直到 ESU。
  beginSyncUpdate: function() {
    if (!this.syncUpdateEnabled) return;
    this.inSyncUpdate = true;
    // 撤掉已排定的 30ms debounce：不撤的話它會在幀中途醒來畫出半幀，正是這整段
    // 要修掉的東西。內容不會遺失（changed/posChanged 仍為 true），ESU 會補畫。
    clearTimeout(this.timerUpdate);
    this.timerUpdate = null;
    // 刻意用布林不用巢狀計數：pfterm 的 rawbegin/rawend 嚴格成對且不遞迴
    // （pfterm.c#fterm_rawbegin／fterm_rawend），計數只會讓「掉了一個 ESU」從「這一幀晚 250ms」
    // 惡化成「永久鎖死」。連續兩個 BSU 只是重新起算保險絲。
    clearTimeout(this._syncSafetyTimer);
    this._syncSafetyTimer = setTimeout(() => {
      this._syncSafetyTimer = null;
      this.endSyncUpdate();
    }, SYNC_SAFETY_MS);
  },

  // ESU（`ESC[?2026l`）：這一幀寫完了，補畫一次。
  endSyncUpdate: function() {
    clearTimeout(this._syncSafetyTimer);
    this._syncSafetyTimer = null;
    if (!this.inSyncUpdate) return; // 落單的 ESU（例如重連收到後半句）＝ no-op
    this.inSyncUpdate = false;
    // 零內容的 sync frame（pfterm 的 !ft.dirty 早退路徑，PTT 每次回去等按鍵都會
    // 送一對）不該產生任何重繪 ⇒ 只有真的有東西變才補。
    if (this.changed || this.posChanged) this.queueUpdate(true);
  },

  // 連線層級的終端機模式重設。TermBuf/AnsiParser 一個頁面只建一次（pttchrome.jsx），
  // onClose 只重建 conn ⇒ 這些跨連線的狀態必須顯式清掉，否則上一條連線斷在一幀
  // 中間就會讓新連線的畫面一直被壓住。
  resetTerminalModes: function() {
    clearTimeout(this._syncSafetyTimer);
    this._syncSafetyTimer = null;
    this.inSyncUpdate = false;
    this.mouseReport.reset();
    // 下一條連線可能是舊版 server（不送 ?7l / ESC[r / 關閉連結的 OSC 8），
    // 上一條連線留下的模式不可以帶過去。
    this.autoWrap = true;
    this.hyperlink = '';
    this.scrollStart = 0;
    this.scrollEnd = this.rows - 1;
  },

  // AnsiParser 的 DECSET/DECRST 轉發（`ESC[?1000h` 這類）。
  handleDECSET: function(mode) {
    this.mouseReport.handleDECSET(mode);
  },

  handleDECRST: function(mode) {
    this.mouseReport.handleDECRST(mode);
  },

  queueUpdate: function(directupdate) {
    // BSU 期間不排重繪。注意這道閘門刻意放在 queueUpdate 而**不是** notify：
    // queueUpdate 是所有 server 寫入路徑的共同出口，而 notify() 另有本地重繪的
    // 直呼者（easy_reading / list_session / board_list_session 的 _forceRepaint
    // 系列）——本地重繪不可以被 server 的 BSU 擋住。
    if (this.inSyncUpdate)
      return;
    if (this.timerUpdate)
      return;

    var _this = this;
    var func = function() {
      _this.notify();
    };
    if (directupdate)
      this.timerUpdate = setTimeout(func, 1);
    else
      this.timerUpdate = setTimeout(func, 30);
  },

  // 每一步各自包起來（docs/feature-isolation.md「核心畫面出錯」）：正式版某一步壞了，字照樣畫出來、
  // changed／posChanged 照樣歸零、settle 照樣到（指令佇列與按鍵靠它往下走）。dev／測試照樣往外丟。
  notify: function(timer) {
    clearTimeout(this.timerUpdate);
    this.timerUpdate = null;
    if (this.changed || this.posChanged) ++this.frameSeq;

    if (this.changed) { // content changed
      try {
        this.updateCharAttr();
      } catch (err) {
        reportIsolatedError('frame:charAttr', err);
        runIsolated('frame:charAttr', () => this._basicCharAttr());
      }

      try {
        this.setPageState();
      } catch (err) {
        reportIsolatedError('frame:pageState', err);
        // 認不出 ⇒ 原生：上一幀的 pageState 不能拿來讓好讀／列表繼續接管（收到的字會看不到）。
        runIsolated('frame:pageState', () => this.view.releaseTakeover(err));
        this.pageState = PAGE_STATE.NORMAL;
      }
      // Re-arm the settle timer only when the SERVER wrote in this window. A
      // purely local repaint (list easy reading _forceRedraw: lineChangeds.fill
      // + changed=true, no _touchRows / no cursor escape) must not postpone a
      // pending settle — holding a nav key repaints every ~30ms and would
      // starve the CommandQueue expects forever. The posChanged branch below
      // stays unconditional: posChanged is only ever set by server cursor
      // escapes, never by local paints.
      if (this._serverActivity) {
        this._serverActivity = false;
        this._armSettleTimer();
      }
      if (this.useMouseBrowsing) {
        // clear highlight and reset cursor on page change
        // without the redraw being called here
        runIsolated('frame:highlight', () => this.clearHighlight());
      }

      this.dispatchEvent(new CustomEvent('change'));

      if (this.view) {
        runIsolated('render', () => this.view.update());
      }
      this.changed = false;

      this.dispatchEvent(new CustomEvent('viewUpdate'));
    }

    if (this.posChanged) { // cursor pos changed
      if (this.view) {
        runIsolated('frame:cursor', () => this.view.updateCursorPos());
      }
      this.posChanged=false;
      this._settleCursorMoved = true;
      // Cursor-only frames re-arm the settle timer too: PTT parks the cursor on the
      // bottom status row as a SEPARATE escape (posChanged, NOT changed) that can land
      // in its own notify window. "Quiet" must mean content AND cursor have both
      // stopped, otherwise the settle fires before the cursor is parked and the
      // easy-reading page-down recovery (EasyReading._onScreenSettled) reads a stale
      // cursor. See docs/easy-reading.md.
      this._armSettleTimer();
    }

    // 閃爍游標抑制（autoHideBlinkCursor）：changed / posChanged 兩個分支各有 early
    // return，notify 是兩者唯一的共同匯流點，所以在這裡每幀無條件重算一次。
    if (this.view) runIsolated('frame:cursorVisibility', () => this.view.refreshCursorVisibility());

    // 同一個理由掛在同一個位置：畫面（或只有游標）變了之後，用快取的滑鼠座標把
    // 「點下去做什麼」重算一次 —— 上面的 clearHighlight() 才剛把它清成 none，而
    // 滑鼠可能整段時間都沒有物理移動。**必須排在 setPageState() 之後**（讀本幀的
    // 新 pageState），也涵蓋只有游標 park escape 的幀（inputPrompt／dismiss 都看游標）。
    try {
      this.refreshMouseAction();
    } catch (err) {
      reportIsolatedError('frame:mouse', err);
      // 上一個畫面的動作不能留著：點下去會送錯鍵。
      this.mouseAction = ACT_NONE;
      this.mouseActionRow = -1;
    }

    if (this.view.blinkOn) {
      this.view.blinkOn = false;
      runIsolated('frame:blink', () => this.view.toggleBlinkPhase());
    }
  },

  // Mark rows [start, end] as server-written for the current settle window
  // (see the _settleChangedRows comment in the constructor).
  _touchRows: function(start, end) {
    for (var r = start; r <= end; ++r) this._settleChangedRows.add(r);
    this._serverActivity = true;
  },

  // server 的輸出已經寫進緩衝、但還沒 settle（在等 notify、等 settle，或 BSU 還沒收尾）。
  // 本地重繪不算（同上，不設 _serverActivity）。給 CommandQueue 判逾時前看的。
  hasUnsettledOutput: function() {
    return !!(this._settleTimer || this._serverActivity || this.posChanged || this.inSyncUpdate);
  },

  // Re-arm the quiet-period timer. Called on every changed OR cursor-only redraw
  // window: while data/cursor keep arriving (~30ms apart) it keeps resetting and
  // never fires; SETTLE_MS after the LAST window — i.e. once the screen is truly
  // quiet — it (a) promotes the current pageState to settledPageState and dispatches
  // 'pageStateSettled' ONLY on an actual state change (auto-enable edge, see
  // EasyReading.nextEasyReadingState), and (b) ALWAYS dispatches 'screenSettled' so
  // mid-article consumers (the easy-reading page-down recovery) get a "screen is
  // stable now" signal even while pageState stays 3. Transient half-painted frames
  // never settle because a later window always re-arms the timer.
  _armSettleTimer: function() {
    clearTimeout(this._settleTimer);
    this._settleTimer = setTimeout(() => {
      this._settleTimer = null;
      // Server output already written into the buffer but not yet flushed by
      // notify() (the 30ms queueUpdate timer, or held by BSU) ⇒ NOT quiet. Firing
      // here would hand listeners a half-processed buffer: updateCharAttr has not
      // run, so the Big5 status row is undecoded ⇒ parseStatusRow misses ⇒
      // EasyReading takes the article for a "press any key" screen and drops
      // startedEasyReading (an End pressed in that window went to PTT natively).
      // The pending notify re-arms us; re-arming here too keeps the settle from
      // ever being lost. Guard: tests/unit/settle_gating.test.js.
      if (this.timerUpdate || this.inSyncUpdate) {
        this._armSettleTimer();
        return;
      }
      // Freeze the settle snapshot BEFORE dispatching: a listener may send keys /
      // force repaints that start filling the NEXT window's set — swapping first
      // keeps each snapshot scoped to exactly one quiet period. The screen is
      // quiet here (content AND cursor stopped), so cur_x/cur_y are the server's
      // final cursor park position for this response.
      this.settleSnapshot = {
        changedRows: this._settleChangedRows,
        cursorMoved: this._settleCursorMoved,
        curX: this.cur_x,
        curY: this.cur_y,
        pageState: this.pageState
      };
      this._settleChangedRows = new Set();
      this._settleCursorMoved = false;
      // 素色畫面靜止在另一個畫面 ⇒ 換回一般畫法。要在派發之前：恢復的功能才接得到這一次。
      if (this.view && this.view._plainRender) this.view.retryNormalRender();
      if (this.pageState !== this.settledPageState) {
        this.prevSettledPageState = this.settledPageState;
        this.settledPageState = this.pageState;
        this.dispatchEvent(new CustomEvent('pageStateSettled'));
      }
      this.dispatchEvent(new CustomEvent('screenSettled'));
    }, SETTLE_MS);
  },

  // Adopt the CURRENT per-frame pageState as the settled one, without producing a
  // settle edge (prev == settled). For callers that already know, from a user action,
  // what screen we are on and must not let a stale snapshot speak for it later.
  //
  // Why this is needed: the settle snapshot only advances when the screen goes quiet
  // for SETTLE_MS. Easy reading's auto page-down keeps the screen busy every ~30-40ms
  // for the WHOLE article, so a long post can be read start to finish without a single
  // settle — `settledPageState` then still says LIST(2) from before the post was even
  // opened. The next quiet moment (e.g. the ^L repaint after switching back to native)
  // fires a settle that reads as a brand new "list(2) -> article(3)" edge, and
  // EasyReading.nextEasyReadingState re-enables easy reading against the user's
  // explicit choice. See EasyReading.exitEasyReading (its only caller) and
  // docs/easy-reading.md.
  syncSettledPageState: function() {
    this.prevSettledPageState = this.pageState;
    this.settledPageState = this.pageState;
  },

  getText: function(row, colStart, colEnd, color, isutf8, reset, lines) {
    var text = '';
    if (lines) {
      text = lines[row];
    } else {
      text = this.lines[row];
    }
    // always start from leadByte, and end at second-byte of DBCS.
    // Note: this might change colStart and colEnd. But currently we don't return these changes.
    if (colStart == this.cols) return '';

    if ( colStart > 0 ) {
      if ( !text[colStart].isLeadByte && text[colStart-1].isLeadByte ) colStart--;
    } else colStart = 0;

    if ( colEnd > 0 ){
      // 已到行尾就不再往外擴（第 80 欄落單的前導位元組，後半在下一列）。
      if ( colEnd < this.cols && text[colEnd-1].isLeadByte ) colEnd++;
    } else colEnd = this.cols;

    if (colStart >= colEnd) return '';

    if (!this.view) return;

    var charset = this.view.charset;

    // generate texts with ansi color
    if (color) {
      var output = this.ansiCmp(TermChar.newChar, text[colStart], reset);
      for (var col = colStart; col < colEnd-1; ++col) {
        if (isutf8 && text[col].isLeadByte && this.ansiCmp(text[col], text[col+1]))
          output += this.ansiCmp(text[col], text[col+1]).replace(/m$/g, ';50m') + text[col].ch;
        else
          output += text[col].ch + this.ansiCmp(text[col], text[col+1]);
      }
      output += text[colEnd-1].ch + this.ansiCmp(text[colEnd-1], TermChar.newChar);
      return (isutf8 && charset != 'UTF-8' ? b2u(output) : output);
    }

    text = text.slice(colStart, colEnd);
    return text.map( function(c, col, line) {
      if (!c.isLeadByte) {
        if (col >=1 && line[col-1].isLeadByte) { // second byte of DBCS char
          var prevC = line[col-1];
          var b5 = prevC.ch + c.ch;
          if ((this.view && this.view.charset == 'UTF-8') || b5.length == 1)
            return b5;
          else
            return b2u(b5);
        } else
          return cellText(c.ch);
      }
    }).join('');
  },

  getRowText: function(row, colStart, colEnd, lines) {

    var text = '';
    if (lines) {
      text = lines[row];
    } else {
      text = this.lines[row];
    }
    // always start from leadByte, and end at second-byte of DBCS.
    // Note: this might change colStart and colEnd. But currently we don't return these changes.
    if ( colStart > 0 ){
      if ( !text[colStart].isLeadByte && text[colStart-1].isLeadByte ) colStart--;
    } else colStart = 0;

    if ( colEnd < this.cols ){
      if ( text[colEnd].isLeadByte ) colEnd++;
    } else colEnd = this.cols;

    text = text.slice(colStart, colEnd);
    let that = this;
    return text.map( function(c, col, line) {
      if (!c.isLeadByte) {
        if (col >= 1 && line[col-1].isLeadByte) { // second byte of DBCS char
          var prevC = line[col-1];
          var b5 = prevC.ch + c.ch;
          if ((that.view && that.view.charset == 'UTF-8') || b5.length == 1)
            return b5;
          else
            return b2u(b5);
        } else
          return cellText(c.ch);
      }
    }).join('');

  },

  ansiCmp: function(preChar, thisChar, forceReset) {
    var text = '';
    var reset = forceReset;
    if ((preChar.bright && !thisChar.bright) ||
        (preChar.underLine && !thisChar.underLine) ||
        (preChar.blink && !thisChar.blink) ||
        (preChar.invert && !thisChar.invert)) reset = true;
    if (reset) text = ';';
    if ((reset || !preChar.bright) && thisChar.bright) text += '1;';
    if ((reset || !preChar.underLine) && thisChar.underLine) text += '4;';
    if ((reset || !preChar.blink) && thisChar.blink) text += '5;';
    if ((reset || !preChar.invert) && thisChar.invert) text += '7;';
    var DeFg = TermChar.defaultFg;
    var DeBg = TermChar.defaultBg;
    var thisFg = (thisChar.fg == -1) ? DeFg : thisChar.fg;
    var preFg = (preChar.fg == -1) ? DeFg : preChar.fg;
    var thisBg = (thisChar.bg == -1) ? DeBg : thisChar.bg;
    var preBg = (preChar.bg == -1) ? DeBg : preChar.bg;
    if (reset ? (thisFg != DeFg) : (preFg != thisFg))
      text += '3' + thisFg + ';';
    if (reset ? (thisBg != DeBg) : (preBg != thisBg))
      text += '4' + thisBg + ';';
    if (!text) return '';
    else return ('\x1b[' + text.substr(0,text.length-1) + 'm');
  },

  isFullWidth: function(str) {
    var code = str.charCodeAt(0);
    if (this.view.charset != 'UTF-8' || this.forceFullWidth) { // PTT support
      // 0x80–0xFF：Big5 位元組。≥ 0x100：UTF-8 線路的 Unicode 格，寬度照 server
      // （unicode_cells.js；半形的 Unicode 格不是 lead）。
      if (code > 0x7f) return code <= 0xff || isWideCellCode(code);
      else return false;
    }
    if ((code >= 0x1100 && code <= 0x115f) || 
        (code >= 0x2329 && code <= 0x232a) || 
        (code >= 0x2e80 && code <= 0x303e) || 
        (code >= 0x3040 && code <= 0xa4cf) || 
        (code >= 0xac00 && code <= 0xd7a3) || 
        (code >= 0xf900 && code <= 0xfaff) || 
        (code >= 0xfe30 && code <= 0xfe6f) || 
        (code >= 0xff00 && code <= 0xff60) || 
        (code >= 0xffe0 && code <= 0xffe6)) {
      return true;
    } else {
      return false;
    }
  },

  // NOTE: no longer called — the easy-reading cross-page de-dup switched from
  // wrapped-line arithmetic to pure content comparison (comment_parse.findPageOverlap).
  // Kept for now in case other logic needs wrapped-row detection.
  isTextWrappedRow: function(row) {
    // determine whether it is wrapped by looking for the ending "\"
    var rowText = this.getRowText(row, 0, this.cols);
    var slashIndex = rowText.lastIndexOf('\\');
    if (slashIndex > 0 ) {
      var col = textCellWidth(rowText.substr(0, slashIndex));
      if (col != 77 && col != 78) return false;
      // check the color
      var ch = this.lines[row][col];
      if (ch.fg == 7 && ch.bg === 0 && ch.bright)
        return true;
    }
    return false;
  },

  // 本幀是不是「pageState 5（PASS）」的畫面 —— setPageState 那兩條 5 的唯一真相源。
  // 為什麼要能單獨問：setPageState 沒有 reset 分支，pressanykey 之後落在判不出的畫面
  // 時 pageState 會黏在 5。消費端（nav_key_gate）用它分辨「真的 pass 畫面」與殘留。
  _isPauseRow: function(lastRowText) {
    return lastRowText.indexOf('請按任意鍵繼續') > 0 || lastRowText.indexOf('請按 空白鍵 繼續') > 0;
  },

  // ansi drawing screen to pass：row0 不是反白標題列、末列中段同色、游標 park 在右下角。
  // 官方推文實況（more.c#live_run）的狀態列中段也是同一底色、游標也停右下角 ⇒ 不排除就被
  // 當成 PASS 畫面（pageState 5）。實況是文章的一種顯示，見 setPageState。
  // pmore 的文章狀態列（「瀏覽 第 x/y 頁」）也是：setPageState 先認狀態列所以 pageState 沒事，但
  // isPassScreenNow 直接問這裡 ⇒ 每一頁文章都說是 pass（守護 screen_model.test.js 的 upstream 普查）。
  _isAnsiPassFrame: function() {
    var lastRowNum = this.rows - 1;
    var lastRowText = this.getRowText(lastRowNum, 0, this.cols);
    if (isLiveStatusRow(lastRowText) || parseStatusRow(lastRowText)) return false;
    return !(this.isUnicolor(0, 0, TITLE_ROW_UNICOLOR_COLS) && this.isUnicolor(0, this.cols-20, this.cols-10)) &&
      this.isUnicolor(lastRowNum, 28, 53) && this.cur_y == lastRowNum && this.cur_x == this.cols-1;
  },

  // 本幀是不是官方推文實況（底列是實況狀態列）。pageState 也是 3，只看 pageState 分不出來。
  isLiveScreenNow: function() {
    return isLiveStatusRow(this.getRowText(this.rows - 1, 0, this.cols));
  },

  isPassScreenNow: function() {
    return this._isPauseRow(this.getRowText(this.rows - 1, 0, this.cols)) || this._isAnsiPassFrame();
  },

  // 本幀是不是編輯器（setPageState 那條 6 的唯一真相源）。pageState 6 同樣會黏住：編輯器裡
  // 在底列問話的 prompt（^Q「結束但不儲存 [y/N]?」、跳至第幾行、區塊刪除…，edit.c 的
  // vmsg／getdata(b_lines…)）不命中 setPageState 任何分支 ⇒ 還是 6。替使用者送字的消費端
  // （編輯器輸入框、上傳網址插入）一律問這個，不能只看 pageState。
  isEditorScreenNow: function() {
    return isEditorFooter(this.getRowText(this.rows - 1, 0, this.cols));
  },

  // 本幀打的字會進編輯器內文（不是進 prompt）：底列是編輯器、游標不在輸入欄。
  // edit.c 的 ^S 搜尋、F5 跳行、暫存檔等 prompt 是 getdata(b_lines - 1, …)，底列的「編輯文章」
  // caption 不會被清掉 ⇒ 只看底列會把 prompt 當成內文，替使用者送字／換行＝回答 prompt。
  isEditorTypingNow: function() {
    return this.isEditorScreenNow() && !this.isCursorOnInputField();
  },

  // pager 現在是誰的：string_util.parsePagerFooterContext 讀底列，再加一條底列看不出來的：
  // 看板精華區（文章列表的 z，bbs.c#b_man）不 setutmpmode，currstat 還是 READING ⇒
  // footer 照印 pager_reading_cmds，跟看板文章一字不差；但那裡 s／#／Q／X／y 都只會讓
  // announce_cmd_select 的迴圈 break 回精華區選單，後面送的字全打進選單。所以從精華區
  // 開的 pager 一律回 'essence'（呼叫端照「不是 reading」走安全路徑，不會被升級）。
  pagerContext: function() {
    if (this.pagerFromEssence) return 'essence';
    // 封存文章：# Q X y 都通，但 s<板> 不可靠——封存列表沒有綁 s（板名會變成那裡的按鍵），用 #AID 開的那種
    // 還會落回原本的板（upstream select_by_aid 不理 read_next）⇒ 換板一律退回主功能表再走。
    if (this.pagerFromArchive) return 'archive';
    return parsePagerFooterContext(this.getRowText(this.rows - 1, 0, this.cols));
  },

  setPageState: function() {
    let lastRowNum = this.rows - 1;
    let cols = this.cols;
    //this.pageState = 0; //NORMAL
    var lastRowText = this.getRowText(lastRowNum, 0, cols);
    if (this._isPauseRow(lastRowText)) {
      //console.log('pageState = 5 (PASS)');
      this.pageState = PAGE_STATE.PASS; // some ansi drawing screen to pass
      return;
    }
    if (isEditorFooter(lastRowText)) {
      this.pageState = PAGE_STATE.EDITOR;
      return;
    }
    if (parseStatusRow(lastRowText)) {
      this.pageState = PAGE_STATE.READING; // READING
      return;
    }
    // 官方推文實況（文章裡按 v，more.c#live_run）：畫面是文章最後一頁＋推文，底列是實況自己的
    // 狀態列。仍是「在文章裡」（q 回文章列表）⇒ 3；要分辨就問 isLiveScreenNow()。
    // 以前落到下面的 _isAnsiPassFrame 被判成 5（PASS），好讀只能原生鏡像。
    if (isLiveStatusRow(lastRowText)) {
      this.pageState = PAGE_STATE.READING;
      return;
    }
    // 信件列表（mail.c 走 read.c 的 i_read）：底下的單色判準認不出它（欄位標題列右端的
    // 「(大小:N篇)」另一個底色），以前 pageState 沿用上一個畫面 ⇒ 從主功能表進來是 1、
    // 讀完一封信 ← 回來卻黏在 3（文章）：點信件沒反應、游標列沒底色、手機 App Bar 還是
    // 那封信的標題。一律定成 1，與從主功能表進來時相同（滑鼠只認信件列，見
    // mouse_regions 的 mailHeaderRow）。認不出 ⇒ 照舊走下面。
    if (this.isMailListScreen()) {
      this.pageState = PAGE_STATE.MENU; // MENU（信件列表）
      this.pagerFromEssence = false;
      this.pagerFromArchive = false;
      return;
    }

    // 文章裡按 E 的「我的留言」：同樣認不出 ⇒ 黏在 3（文章），點留言變成翻頁、不能修改。項目從第 2 列開始，
    // 2（文章列表）會擋掉它 ⇒ 定成 1，空白列、標題列由 _isNonItemRow 擋。
    if (isCommentListScreen(this.getRowText(1, 0, cols), lastRowText)) {
      this.pageState = PAGE_STATE.MENU;
      this.pagerFromEssence = false;
      return;
    }

    var firstRowText = this.getRowText(0, 0, cols);

    if ( this.isUnicolor(0, 0, TITLE_ROW_UNICOLOR_COLS) && this.isUnicolor(0, cols-20, cols-10) ) {
      if (rowHasAnyTitle(firstRowText, MENU_TITLES) ||
        parseListRow(lastRowText)) {
        //console.log('pageState = 1 (MENU)');
        this.pageState = PAGE_STATE.MENU; // MENU
        this.pagerFromEssence = rowHasTitle(firstRowText, ARCHIVE_LIST);
        this.pagerFromArchive = false;
      } else if (this.isUnicolor(2, 0, cols-10) && !this.isLineEmpty(1) && (this.cur_x < 19 || this.cur_y == lastRowNum)) {
        //console.log('pageState = 2 (LIST)');
        this.pageState = PAGE_STATE.LIST; // LIST
        this.pagerFromEssence = rowHasTitle(firstRowText, ARCHIVE_LIST);
        if (footerCaption(lastRowText) != null) this.pagerFromArchive = isArchiveListFooter(lastRowText);
      }
    } else if (this._isAnsiPassFrame()) {
      //console.log('pageState = 5 (PASS)');
      this.pageState = PAGE_STATE.PASS; // some ansi drawing screen to pass
    }
    if (this.pageState != PAGE_STATE.MENU && this.isLineEmpty(lastRowNum)) {
      //console.log('pageState = 0 (NORMAL)');
      this.pageState = PAGE_STATE.NORMAL;
    }
  },

  isUnicolor: function(lineindex, start, end){
    var lines = this.lines;
    var line = lines[lineindex];
    var clr = line[start].getBg();

    // a dirty hacking, because of the difference between maple and firebird bbs.
    for (var i = start; i < end; i++) {
      var clr1 = line[i].getBg();
      if (clr1 != clr || clr1 === 0)
        return false;
    }
    return true;
  },

  isLineEmpty: function(iLine){
    var lines = this.lines;
    var line = lines[iLine];

    for ( var col = 0; col < this.cols; col++ )
      if ( line[col].ch != ' ' || line[col].getBg() )
        return false;
    return true;
  },

  // 這個畫面是不是**正在等使用者輸入**（PTT 的輸入框）。
  //
  // 依據 mbbsd/vtuikit.c#vgetstring_sz（畫輸入欄那段）：輸入欄一律是
  //   outs(VCLR_INPUT_FIELD)  // include/vtuikit.h#VCLR_INPUT_FIELD → ANSI_COLOR(0;7) = ESC[0;7m
  //   vfill(len, 0, buf)      // 填滿 len 格（實測 term.ptt.cc：看板名輸入欄 13 格
  //                           //  ＝ IDLEN+1，與 namecomplete 的 len 相符）
  //   outs(ANSI_RESET)
  //   move(line_ansi, col_ansi + rt.icurr)   // 游標**必定**落在那條反白欄內
  // ⇒「游標所在格是白底黑字」＝所有 PTT 輸入框（推文／搜尋／跳頁／y-N）的共通指紋。
  //
  // **判斷用 getFg/getBg（實際顯色）而不是 ch.invert**：畫面不是由 mbbsd 直接吐 ANSI，
  // 中間隔了 pfterm 這層 framebuffer（mbbsd/pfterm.c 自己算最省的輸出），實測 2026-08
  // term.ptt.cc 的輸入欄送的是 fg=0/bg=7，`invert` 旗標根本不會被設起來。
  //
  // 第二個條件擋掉「整列反白」的狀態列／標題列／列表表頭（實測 revCount=79）：
  // vgetstring 前面一定先 outs(prompt)，輸入欄不可能從 col 0 開始。
  //
  // 為什麼需要它：setPageState 沒有 reset 分支，而列表上叫出的 prompt 只重畫
  // row 0/1（mbbsd/board.c#search_local_board 只 move(0,0)+clrtoeol）⇒ pageState
  // 黏在 2，游標底色與滑鼠可點區都還以為自己在列表上。消費端見 cursor_highlight
  // .resolveHighlightRow 與 mouse_regions.resolveMouseRegion 的 inputPrompt。
  //
  // 例外：游標停在**已知狀態列**上（pmore 的「瀏覽 第 x/y 頁」、vs_footer 的列表／
  // 編輯器 caption）⇒ 一定不是輸入框。vs_footer 右段配色 VCLR_FOOTER = 0;30;47
  // （vtuikit.h#VCLR_FOOTER → VCLR_STANDOUT）＝fg0/bg7，caption 是 34;46（VCLR_FOOTER_CAPTION
  // → VCLR_MODE）不反白，光看顏色會把
  // 「游標 park 在底列右下角」誤判成輸入框；pmore 的 FOOTER3 也是 30;47
  // （pmore.c 的 PMORE_COLOR_FOOTER3）。反過來 vgetstring 的 prompt 從 col 0 覆寫整列，prompt 在畫面上
  // 時這兩種指紋不可能成立。新版動態指令列讓這件事變常態（CONFIRMED 讀碼 @ piaip.newui：
  // psb.c#psb_main 空列表 move(b_lines, t_columns-1)；pmore 右半改由 vs_cmd_bar 產生）。誤判的後果：nav_key_gate 擋掉
  // 返回手勢、mouse_regions 整幀 NONE、點擊改送 Ctrl-C。
  isCursorOnInputField: function() {
    var line = this.lines[this.cur_y];
    if (!line) return false;
    if (!(isReversedCell(line[this.cur_x]) && !isReversedCell(line[0])))
      return false;
    if (this.cur_y === this.rows - 1) {
      var text = this.getRowText(this.cur_y, 0, this.cols);
      if (parseStatusRow(text) || footerCaption(text) != null) return false;
    } else if (this.cur_y < this.rows - 2 && this.isEditorScreenNow()) {
      // 編輯器（底列是「編輯文章」狀態列）：游標在內文裡，那格的白底黑字是文章自己的顏色
      // （Ctrl-V 彩色預覽、水平捲動時的區塊選取），不是輸入欄。編輯器的 prompt 都是
      // getdata(b_lines…) 或彩色模式色碼的 getdata(b_lines - 1…)，所以只排除倒數兩列以上。
      // 誤認 ⇒ 點空白處送 ^C ＝ edit.c 的「插入色碼」，草稿被改。
      return false;
    }
    return true;
  },

  // chat.c 的訊息視窗／聊天室（輸入欄沒有反白，見 waterball_reply.isChatWindowScreen）。
  // 每幀、每次滑鼠移動都會問 ⇒ 先看 row 0，不像才不讀其他列。
  isChatWindowNow: function() {
    if (!/^ 聊天/.test(this.getRowText(0, 0, this.cols))) return false;
    var rows = [];
    for (var y = 0; y < this.rows; ++y) rows.push(this.getRowText(y, 0, this.cols));
    return isChatWindowScreen(rows);
  },

  // PTT 正在等使用者回答底列的 prompt：vgetstring 輸入欄，或推文型別選單
  // （bbs.c#recommend 的 vkey：不是輸入欄，數字以外的鍵一律當「推」前進到內容列），
  // 或評分選單（bbs.c#vote_post_prompt 的 vkey：⏎／空白＝推，方向鍵只是收掉選單、剩下的鍵落在列表上），
  // 或 chat.c 的聊天畫面（輸入欄沒有反白；點列送的 ↑⏎ 會把輸入歷史送給對方），
  // 或舊版一對一水球名單（wmsg.c#ofo_my_write 的 vkey：↑↓ 換人，其他鍵開始寫訊息給那個人），
  // 或多行文字區（vtuikit.c#vtextarea，新留言系統的留言、檢舉理由、投票意見…：游標可能停在反白的字上，也可能是字後面的普通空白；↑↓← 在草稿裡移動、⏎ 換行）。
  // 或底列指令列（psb.c#cmd_footer_select：Ctrl-Z「快速切換」、Q「文章資訊」；沒綁的鍵＝取消並丟掉 ⇒ 點列送的第一個方向鍵被吃掉）。
  // 或「任何鍵都等於同意」的提問（screen_dismiss.isAnyKeyAgreesScreen：站外信「確定要寄出嗎? (Y/N) [Y]」，← 也會寄出）。
  // 這幾種畫面上方都是殘影、pageState 也黏在原畫面 ⇒ 滑鼠點列／游標底色／功能鍵都不該
  // 生效（resolveMouseRegion、resolveHighlightRow 的 inputPrompt）。nav_key_gate 另外
  // 分兩個 reason 回報，判準相同（評分選單、水球名單、底列指令列除外：返回手勢的 ← 在那裡就是取消）。
  isPromptPending: function() {
    return this.promptKind() !== null;
  },

  // 上面那件事的細分：'input'（反白輸入欄）｜'chat'（chat.c 的聊天畫面）｜'typeMenu'
  // （推文型別選單）｜'ratingMenu'（% 的評分選單）｜'ofoReply'（舊版水球名單）｜'textArea'（多行文字區）
  // ｜'footerSelect'（底列指令列）｜'anyKeyAgrees'（任何鍵＝同意的提問）｜null（沒在等）。**條件只列在這裡**：需要分辨是
  // 哪一種的呼叫端（footer_keys.functionKeyRows：選單自己那一列的選項是真的，要留著）用它，
  // 不要各自再列一次。
  promptKind: function() {
    var last = this.getRowText(this.rows - 1, 0, this.cols);
    if (this.isCursorOnInputField()) {
      // 多行文字區的字也是反白的（vtuikit.c#vta_draw 用同一個 VCLR_INPUT_FIELD）：還沒打字、或游標移進
      // 已打的字裡，游標那格都跟輸入欄一樣。底列的「確定要送出嗎?／要放棄嗎？」才是輸入欄。
      return this.cur_y < this.rows - 1 && this._isTextArea(last) ? 'textArea' : 'input';
    }
    // 聊天室裡按 Ctrl-Z 也是它 ⇒ 排在聊天畫面之前。
    if (footerSelectCaption(last)) return 'footerSelect';
    if (this.isChatWindowNow()) return 'chat';
    if (isOfoReplyScreen(this.getRowText(0, 0, this.cols), this.getRowText(1, 0, this.cols))) return 'ofoReply';
    var kind = classifyPushScreen([last], 1).kind;
    if (kind === 'typeMenu' || kind === 'ratingMenu') return kind;
    if (this._isAnyKeyAgrees()) return 'anyKeyAgrees';
    return this._isTextArea(last) ? 'textArea' : null;
  },

  // 底列判定最後才做（第 0 列不像就不必讀格子）。
  _isAnyKeyAgrees: function() {
    var buf = this;
    var text = function(y) { return buf.getRowText(y, 0, buf.cols); };
    if (text(0).indexOf('信件即將寄給') !== 0) return false;
    return isAnyKeyAgreesScreen(text, this.rows, this.isLineEmpty(this.rows - 1) || isFooterWaterball(this));
  },

  // PTT 的多行文字區（vtuikit.c#vtextarea：留言、修改留言、檢舉理由、投票意見）：提示列（push_screen.js）
  // 在游標上面。底列是已知的狀態列 ⇒ 那一行只是文章或列表的內容。每幀、每次滑鼠移動都會問 ⇒ 先看列首幾格，像才讀整列。
  _isTextArea: function(last) {
    if (parseStatusRow(last) || footerCaption(last) != null) return false;
    for (var y = this.cur_y - 1; y >= 0; --y)
      if (this.getRowText(y, 0, 2) === '請' && isTextAreaPromptRow(this.getRowText(y, 0, this.cols)))
        return true;
    return false;
  },

  // 游標所在那條反白輸入欄有幾格；不在輸入欄上回 null。
  // 欄寬＝vgetstring 的 len（vfill(len,…) 整欄重畫，已打的字也是同一個反白色），
  // 推文輸入列上就是 bbs.c#recommend 的 maxlength ⇒ 長推文的單則上限以它為準
  // （long_push.js#pushMaxBytes）。實測：
  // `ESC[30;47m` ＋ IP 板 36 格／非 IP 板 51 格。
  inputFieldWidth: function() {
    if (!this.isCursorOnInputField()) return null;
    var line = this.lines[this.cur_y];
    var start = this.cur_x;
    var end = this.cur_x;
    while (start > 0 && isReversedCell(line[start - 1])) --start;
    while (end + 1 < this.cols && isReversedCell(line[end + 1])) ++end;
    return end - start + 1;
  },

  // 游標所在那條反白輸入欄**左邊**的提示字（getdata 的 prompt）；不在輸入欄上回 ''。
  // screen_dismiss 用它判斷「空答案是不是取消」。
  inputPromptText: function() {
    if (!this.isCursorOnInputField()) return '';
    var line = this.lines[this.cur_y];
    var start = this.cur_x;
    while (start > 0 && isReversedCell(line[start - 1])) --start;
    return this.getRowText(this.cur_y, 0, start);
  },

  // 游標所在那條反白輸入欄**裡面**已經打了什麼（去掉尾端空白）；不在輸入欄上回 null。
  // prompt_choices 用它確認欄位還是空的：使用者自己打了一半就不替他加字。
  inputFieldText: function() {
    if (!this.isCursorOnInputField()) return null;
    var line = this.lines[this.cur_y];
    var start = this.cur_x;
    var end = this.cur_x;
    while (start > 0 && isReversedCell(line[start - 1])) --start;
    while (end + 1 < this.cols && isReversedCell(line[end + 1])) ++end;
    return this.getRowText(this.cur_y, start, end + 1).replace(/\s+$/, '');
  },

  // 這一幀有沒有一個「滑鼠關得掉的框」（pressanykey／vmsg 橫幅／vgetstring 輸入
  // 欄）→ { kind, bytes }，沒有回 null。判斷本身在純函式
  // screen_dismiss.resolveDismiss（pttbbs 出處逐條在那裡），這裡只餵事實。
  //
  // **每次呼叫都現算**，不快取：框是「畫面剛變出來」的東西，任何跨幀的暫存都會
  // 在使用者不動滑鼠直接點的那一下讀到過期值。
  dismissTarget: function() {
    return resolveDismiss({
      lastRowText: this.getRowText(this.rows - 1, 0, this.cols),
      cursorOnInputField: this.isCursorOnInputField(),
      inputPromptText: this.inputPromptText()
    });
  },

  // pageState 1 底下有兩種完全不同的畫面：看板列表（mbbsd/board.c#show_brdlist）
  // 與主功能表（mbbsd/menu.c）。邊緣翻頁區只給前者：選單只有一頁、沒有東西可翻，右緣翻頁帶
  // 還會吃掉選單項；選單的 Home/End 在舊版伺服器又是「下一項／上一項」（現行 menu.c#menu_nav_cmds
  // 是第一項／最後一項，跟看板列表的 board.c#board_cmd_home／board_cmd_end 同義）。
  //
  // 指紋只看標題列，出處 board.c#brdlist_header 的 redraw_title("看板列表", …) ⇒ `【看板列表】`（board_list_parse
  // .classifyBoardListScreen 的第一條判斷也是它）。只有 pageState 1 會問，其餘畫面
  // 一格都不掃。getRowText 在這條路上是安全的：notify 先 view.update()（redraw →
  // updateCharAttr 設好 isLeadByte）才 refreshMouseAction。
  isBoardListScreen: function() {
    if (this.pageState !== PAGE_STATE.MENU) return false;
    var title = this.getRowText(0, 0, this.cols);
    return rowHasTitle(title, BOARD_LIST);
  },

  // pageState 1 的另一種畫面：選單（mbbsd/menu.c#domenu，主功能表與子選單）。
  // 判定見 menu_items.js。
  isMenuScreen: function() {
    if (this.pageState !== PAGE_STATE.MENU) return false;
    return isMenuScreen(
      this.pageState,
      this.getRowText(0, 0, this.cols),
      this.getRowText(this.rows - 1, 0, this.cols)
    );
  },

  // 精華區列表（mbbsd/announce.c，判定見 essence_list.js：標題列＋欄位標題列＋底列 caption）。
  // 跟信件列表一樣，底列 caption 是便宜的第一關，過了才解前幾列。footerOk：底列判定，
  // 預設一般瀏覽；滑鼠（_isNonItemRow）傳較寬的 isEssenceMouseFooter（有標記項目時也算）。
  isEssenceListScreen: function(footerOk) {
    footerOk = footerOk || isEssenceListFooter;
    var last = this.getRowText(this.rows - 1, 0, this.cols);
    if (!footerOk(last)) return false;
    var texts = [];
    for (var y = 0; y < this.rows - 1; ++y)
      texts.push(y < ESSENCE_HEADER_SCAN_ROWS ? this.getRowText(y, 0, this.cols) : '');
    texts.push(last);
    return isEssenceListRows(texts, footerOk);
  },

  // 分類看板根目錄（P99，mbbsd/board.c 的 IN_CLASSROOT，判定見 class_root.js）：標題、底列、
  // 至少一列群組。只靠畫面指紋。
  isClassRootScreen: function(footerOk) {
    footerOk = footerOk || isClassRootFooter;
    var last = this.getRowText(this.rows - 1, 0, this.cols);
    if (!footerOk(last)) return false;
    var texts = [];
    for (var y = 0; y < this.rows; ++y) texts.push(y === this.rows - 1 ? last : this.getRowText(y, 0, this.cols));
    return isClassRootRows(texts, footerOk);
  },

  // 滑鼠用的底列判定：底列被水球蓋住時畫面的主體沒變，只剩底列認不出 ⇒ 放行，靠標題列、欄位
  // 標題列與項目形狀認。**只給滑鼠區域用**（卡片、pageState 照舊要看得到底列）。
  _footerOk: function(normal) {
    return isFooterWaterball(this) ? function() { return true; } : normal;
  },

  // pageState 1 上，這一列確定不是項目（空列、標題底下的說明列與 ANSI 圖）。先認精華區與分類根；
  // 其餘是 pageState 黏在 1 的 psb 畫面（偏好設定、信箱資源回收筒…，清單見 docs/mouse.md「不是項目的列」）：
  // ↑↓ 夾在頭尾或繞回頭 ⇒ 點空列、標題列會切換／打開第一項或最後一項。不逐一認畫面，只用 psb 共通的兩件事：
  // 項目不會是空列、項目列從第 0 欄的游標記號或空白開始。分類根的列只看位置與空白，形狀認不出的群組照樣點得到。
  _isNonItemRow: function(row) {
    if (this.pageState !== PAGE_STATE.MENU || !(row > 0 && row < this.rows - 1)) return false;
    if (this.isLineEmpty(row)) return true;
    if (this._isEmptyListNote(row)) return true;
    if (this.isEssenceListScreen(this._footerOk(isEssenceMouseFooter))) return !isEssenceItemRow(this.getRowText(row, 0, this.cols));
    if (this.isClassRootScreen(this._footerOk(isClassRootFooter))) return row < CLASS_ROOT_FIRST_ROW;
    return this._isRowAboveItems(row);
  },

  // 空的看板列表只有一行說明（board.c#brdlist_empty_renderer 的三種），不是看板：點它什麼都不會開。
  _isEmptyListNote: function(row) {
    return /^ {10}--- (空目錄|通過認證的使用者|本目錄目前尚無看板)/.test(this.getRowText(row, 0, this.cols));
  },

  // 第一項上面的說明列、欄位標題列（psb.c：header_lines 的內容）。游標記號一律畫在第 0 欄
  // （psb_default_cursor → stuff.c#cursor_show），所以每個項目列的第 0 欄都是 `>`／`●` 或空白、底色是黑的；
  // 游標以上的列第 0 欄有別的字、或畫了底色（psb_render_header_columns 的反白）⇒ 不是項目。
  // 標題列沒有底色的畫面（整頁說明、別人的 ANSI 圖）不判斷。
  _isRowAboveItems: function(row) {
    if (row >= this.cur_y || !this.lines[0][0].getBg()) return false;
    if (/^[>●]/.test(this.getRowText(row, 0, 2))) return false;
    var cell = this.lines[row][0];
    return cell.ch !== ' ' || cell.getBg() !== 0;
  },

  // 信件列表（mbbsd/mail.c，判定見 mail_list.js）。**只靠畫面指紋，不看 pageState**；
  // setPageState 反過來用它把信件列表定成 1（見那裡）。
  isMailListScreen: function() {
    return this.mailListHeaderRow() >= 0;
  },

  // 信件列表的欄位標題列（mail_list.mailHeaderRow）；不是信件列表回 -1。底列 caption 是
  // 便宜的第一關，過了才解前幾列（指紋只看底列與 MAIL_HEADER_SCAN_ROWS 列以內；滑鼠每動
  // 一下都會問，中間的列不解）。
  mailListHeaderRow: function(footerOk) {
    footerOk = footerOk || isMailListFooter;
    var last = this.getRowText(this.rows - 1, 0, this.cols);
    if (!footerOk(last)) return -1;
    var texts = [];
    for (var y = 0; y < this.rows - 1; ++y)
      texts.push(y < MAIL_HEADER_SCAN_ROWS ? this.getRowText(y, 0, this.cols) : '');
    texts.push(last);
    return isMailListRows(texts, footerOk) ? mailHeaderRow(texts) : -1;
  },

  // 空列的左側退出帶能不能成立：這一幀確定是文章列表或看板列表（標題列、欄位表頭、底列
  // caption，要素同 list_session.classifyListScreen／board_list_parse.classifyBoardListScreen；
  // 看板列表的 pageState 也是 2）或信件列表（mailHeader ＝ mailListHeaderRow()），而且游標停在
  // 表頭以下。**不能只看 pageState**：setPageState 沒有 reset 分支，從列表叫出的整頁
  // 畫面會黏在 2；列表上的 prompt（^X 轉錄）只改寫上面幾列，游標在那裡。認不出 ⇒ 不送 ←。
  isEmptyRowExitScreen: function(mailHeader) {
    if (mailHeader >= 0) return this.cur_y > mailHeader;
    if (this.pageState !== PAGE_STATE.LIST || this.cur_y <= 2) return false;
    var title = this.getRowText(0, 0, this.cols);
    var last = this.getRowText(this.rows - 1, 0, this.cols);
    var header = this.getRowText(2, 0, this.cols);
    // 看板列表按 c（顯示文章總數）時表頭是「總數」。
    if (rowHasTitle(title, BOARD_LIST))
      return isBoardListFooter(last) && /編號|總數/.test(header);
    return isArticleListTitleRow(title) && isArticleListFooter(last) && header.indexOf('編號') >= 0;
  },

  // 滑鼠移到 (tcol, trow)：算出這一格的語意、更新游標底色列、換滑鼠指標、開關
  // 文章左側的退出提示帶。決策本身在純函式 mouse_regions.resolveMouseRegion
  // （逐格的行為表與依據見那裡與 docs/mouse.md），這裡只負責套用。
  //
  // 這裡**只管原生 24 列畫面**。列表好讀模式畫的是 ListSession 的虛擬視窗，座標
  // 與 server 的真實 24 列並不對應，一律由 term_view.onListMouseMove 處理
  // （App.onMouse_move 分流）；這裡再擋一次，涵蓋 resetMousePos 這類不經 App 的
  // 呼叫者。
  onMouse_move: function(tcol, trow, overAnchor, pusherRange){
    if (this.listRenderMode === 'buffer' || this.listRenderMode === 'frozen')
      return;
    this.tempMouseCol = tcol;
    this.tempMouseRow = trow;
    // 指標壓在 <a> 上（連結／功能鍵按鈕）＝元素層贏，邊緣提示帶讓位。快取起來讓
    // refreshMouseAction（重畫後的重算，滑鼠沒動）也看得到同一個事實。
    this._overAnchor = !!overAnchor;
    // 指標底下推文列的可點區（mouse_regions.pusherClickRange，App 由 DOM 目標算）。
    // 同樣快取給 refreshMouseAction；不經 App 的呼叫（resetMousePos）傳不進來＝null。
    this._pusherRange = pusherRange || null;

    var region = this._resolveMouseRegionAt(tcol, trow);

    this.mouseAction = region.action;
    this.mouseActionRow = region.row;
    // setter 會轉呼叫 view.applyCursorHighlight（唯一套用入口）。**只有這裡**
    // 會寫 nowHighlight，因為 row >= 0 時它等於宣告「滑鼠取得底色優先權」——
    // 詳見 refreshMouseAction。
    this.nowHighlight = region.highlightRow;

    this._applyMousePointer(region);
  },

  // 這一格的滑鼠語意（純查詢，不寫任何狀態）。onMouse_move 與 refreshMouseAction
  // 共用；兩者的**套用範圍不同**，故刻意分成 resolve / apply 兩段。
  _resolveMouseRegionAt: function(tcol, trow) {
    // 空列判斷只有列表用得到，其餘畫面不必掃 80 格。
    // trow 來自 App.clientToPos，它**不 clamp**（指標移到終端機上／下方時會超出
    // 0..rows-1），而 refreshMouseAction 每幀都會走到這裡 ⇒ 先擋掉越界，否則
    // isLineEmpty 會 deref undefined 把整條 notify 炸斷。
    var mailHeader = this.mailListHeaderRow(this._footerOk(isMailListFooter));
    var lineEmpty =
      (this.pageState === PAGE_STATE.LIST || this.pageState === PAGE_STATE.LEGACY_4 || mailHeader >= 0) &&
      trow >= 0 && trow < this.rows ?
        this.isLineEmpty(trow) || this._isEmptyListNote(trow) : false;
    // 選單的 ANSI 圖區不可點（見 mouse_regions case 1），同樣只有 pageState 1 才掃。
    var menuScreen = this.isMenuScreen() || (isFooterWaterball(this) && isMenuUnderWaterball(this));
    var menuItemRow = menuScreen && trow >= 0 && trow < this.rows ?
      !!parseMenuItemRow(this.getRowText(trow, 0, this.cols), trow) : false;

    return resolveMouseRegion({
      pageState: this.pageState,
      col: tcol,
      row: trow,
      rows: this.rows,
      cols: this.cols,
      lineEmpty: lineEmpty,
      emptyRowExit: lineEmpty && this.isEmptyRowExitScreen(mailHeader),
      // 邊緣翻頁區（頂列 Home／底列 End／右緣與文章上下半翻頁），跟著總開關走。
      edgePaging: !!(
        this.useMouseBrowsing && this.view && this.view.mouseEdgePaging
      ),
      // pageState 1 的兩種畫面只有看板列表給邊緣翻頁區
      // （見 mouse_regions.listEdgeRegion 的註解）。
      boardList: this.isBoardListScreen(),
      menuScreen: menuScreen,
      menuItemRow: menuItemRow,
      mailHeaderRow: mailHeader,
      nonItemRow: this._isNonItemRow(trow),
      // 點擊範圍（可點區＝底色區的起始欄）跟著總開關走，見 resolveMouseGates。
      clickRange: !!this.useMouseBrowsing,
      listClickStart: this.view && this.view.mouseListClickStart,
      // 指標底下那一列推文的可點區（App.onMouse_move 由 DOM 目標算好帶進來，
      // 同 _overAnchor 的快取語意）。只有 pageState 3 看。
      pusherRange: this._pusherRange || null,
      // PTT 在等使用者回答 ⇒ 這一幀什麼都不能點也不上色（見 resolveMouseRegion）。
      inputPrompt: this.isPromptPending(),
      // 框開著（pressanykey／vmsg／輸入欄）⇒ 整片是「點空白處關框」的目標，
      // 只換指標。**送鍵不在這條路上**（見 App.mouse_click 的說明）。
      dismiss: this.dismissTarget(),
      // 滑鼠已交給 PTT ⇒ 整個畫面沒有任何我們自己的滑鼠語意（排在最前面的早退）。
      serverMouse: !!(
        this.mouseReport.isActive() &&
        this.view && this.view.mouseServerReport
      ),
      touch: !!(this.view && this.view.bbscore && this.view.bbscore.mobile),
      // 手機換行版面：好讀文章的格子座標不對應畫面（見 resolveMouseRegion）。
      reflow: !!(this.view && this.view.reflow),
      // 手機主功能表大按鈕：格子座標同樣對不上（見 resolveMouseRegion）。
      menuCards: !!(this.view && this.view.menuCards)
    });
  },

  // 指標圖示與左側提示帶都是「這裡點下去會做什麼」的提示 ⇒ 跟著左鍵開關走，
  // 與底色（滑鼠移動）各自獨立。
  _applyMousePointer: function(region) {
    var affordance =
      !!(this.useMouseBrowsing && this.view && this.view.mouseLeftClick);
    if (this.BBSWin) {
      this.BBSWin.style.cursor = cursorCss(region.cursor, {
        urls: MOUSE_CURSOR_URLS,
        // 邊緣區的圖示不跟 mouseLeftClick（見 mouse_regions.isEdgeCursor）：那個
        // 區域是另一顆 pref 管的，區域在、提示就要在。
        iconsEnabled: affordance || isEdgeCursor(region.cursor)
      });
    }
    // 邊緣翻頁區的提示帶。null ＝收掉；region.hintBand 只有 mouseEdgePaging 開著時
    // 才可能非 null（resolveMouseRegion 已 gate 過），所以這裡不必再問一次 pref。
    // 壓在 <a> 上時一律收掉：那顆按鈕／連結才是真正會發生的事（見 App.onMouse_move）。
    // PgUp／PgDn 區不畫帶子（面積太大會蓋住內文），見 mouse_regions.visibleHintBand。
    if (this.view && this.view.setEdgeHintBand)
      this.view.setEdgeHintBand(this._overAnchor ? null : visibleHintBand(region));
    if (this.view && this.view.setExitAffordance) {
      // 用 **cursor** 當單一真相（不逐一列舉 action）：文章與列表／選單的退出帶
      // 是同一個手勢、同一個 back 指標，日後再多一種退出 action 也不會漏列舉。
      this.view.setExitAffordance(affordance && region.cursor === CUR_BACK);
    }
  },

  // server 重畫之後，用**快取的滑鼠格座標**重算「點下去做什麼」。
  //
  // 為什麼需要：notify 的每個 changed 幀都會 clearHighlight()，把 mouseAction 清成
  // none；而重算原本只由真實 mousemove 觸發（resetMousePos 不在 notify 路徑上）
  // ⇒ 使用者點掉「請按任意鍵繼續」後指標停在原地不動時，下一次點擊讀到的是 none，
  // 整個落進 App.onMouse_click 的 `default: //do nothing`。
  //
  // **不可以碰 nowHighlight**：它的 setter 在 row >= 0 時會以 'mouse' 為來源呼叫
  // view.applyCursorHighlight ＝宣告滑鼠取得底色優先權。每個重畫幀都宣告一次的話，
  // _highlightMover 會永遠是 'mouse'，鍵盤再也搶不回光棒（fddf274 修掉的那個 bug）。
  // 底色維持原行為：重畫幀由 clearHighlight() 讓出，交回鍵盤游標列。
  // 守護：tests/unit/term_buf_mouse_refresh.test.js、cursor_highlight_arbitration.test.js。
  refreshMouseAction: function() {
    if (!this.useMouseBrowsing) return;
    // 列表好讀畫的是 ListSession 的虛擬視窗，座標與 server 的真實列不對應
    // （同 onMouse_move 的守門），一律交給 term_view.onListMouseMove。
    if (this.listRenderMode === 'buffer' || this.listRenderMode === 'frozen')
      return;
    var region = this._resolveMouseRegionAt(this.tempMouseCol, this.tempMouseRow);
    this.mouseAction = region.action;
    this.mouseActionRow = region.row;
    this._applyMousePointer(region);
  },

  resetMousePos: function() {
    if (this.useMouseBrowsing) {
      this.onMouse_move(this.tempMouseCol, this.tempMouseRow);
    }
  },

  // nowHighlight 的 setter（見建構子的 defineProperty）＝「滑鼠停在哪一列」。
  // 實際上不上色由 view 決定：鍵盤游標也可能是來源，且列表好讀模式用的是另一組
  // 座標，故一律轉交唯一入口 applyCursorHighlight（見 js/cursor_highlight.js）。
  //
  // row >= 0 才算「滑鼠移動」（讓滑鼠重新取得底色優先權）：row < 0 是 clearHighlight，
  // 而 notify 每個重畫幀都會呼叫它，把那個也當成滑鼠移動會讓鍵盤永遠搶不到底色。
  setHighlight: function(row) {
    this._nowHighlight = row;
    if (this.view) this.view.applyCursorHighlight(row >= 0 ? 'mouse' : undefined);
  },

  clearHighlight: function(){
    this.nowHighlight = -1;
    this.mouseAction = ACT_NONE;
    this.mouseActionRow = -1;
    if (this.view && this.view.setExitAffordance) this.view.setExitAffordance(false);
    if (this.view && this.view.setEdgeHintBand) this.view.setEdgeHintBand(null);
  }
};

// isolate：screenSettled 等二十幾個功能掛同一條鏈，一個丟例外不能拖垮其他（event.js 檔頭）。
Event.mixin(TermBuf.prototype, { isolate: true });
