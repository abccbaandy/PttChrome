// Main Program
import { AnsiParser } from './ansi_parser';
import { TermView } from './term_view';
import { TermBuf } from './term_buf';
import { TelnetConnection } from './telnet';
import { createTransport, sshSupported } from './transport';
import { EasyReading, switchModePlan, isEasyReadingLive } from './easy_reading';
import { ListSession } from './list_session';
import { BoardListSession } from './board_list_session';
import { OWNER_BOARD_LIST, listRenderOwnerOf } from './list_render_owner';
import { CommandQueue, LINK_STALL_CAP_MS } from './command_queue';
import { AidNavigation } from './aid_navigation';
import { needsAidBoardChoice } from './aid_board_choice';
import { ResizeRepaint } from './resize_repaint';
import { ScreenRefresh } from './screen_refresh';
import { ReadingRecord } from './reading_record';
import { ReconnectResume, isResumeToastTarget, kickedForSearchFlood } from './reconnect_resume';
import { NetworkReconnect } from './network_reconnect';
import { UnreadJump } from './unread_jump';
import { MarkAllRead } from './mark_all_read';
import { BoardMarkRead } from './board_mark_read';
import { BoardFavToggle } from './board_fav_toggle';
import { installPullRefresh } from './pull_refresh';
import { installNativeSelectMenu } from './native_select';
import { installPullNextArticle, installWheelNextArticle } from './pull_next_article';
import { LongPushSession } from './long_push_session';
import { CommentEditSession } from './comment_edit_session';
import { UserCardSession } from './user_card';
import { LogoutSession } from './logout_session';
import { BoardNoteSkip } from './board_note_skip';
import { HelpMenuController } from './help_menu';
import { DeepLinkController } from './deep_link_controller';
import { AutoLogin } from './auto_login';
import { LIST_TITLE_COL_START, parseBlacklist, parseTitleBlacklist, shouldClearArticleContextOnSettle } from './comment_parse';
import { MouseButtonTracker } from './mouse_button_tracker';
import {
  ACT_NONE,
  ACT_ENTER,
  ACT_EXIT,
  ACT_EXIT_ARTICLE,
  ACT_PAGE_UP,
  ACT_PAGE_DOWN,
  ACT_HOME,
  ACT_END,
  EDGE_NAV_KEY,
  EXIT_COL_END,
  pusherClickRange,
  pusherLineContentEnd,
  resolveMouseGates
} from './mouse_regions';
import { colFromClientX, gridOriginY, rowFromClientY, rowHeight } from './mouse_geometry';
import { encodeClick, encodeWheel } from './mouse_report';
import { dismissClickAllowed } from './screen_dismiss';
import { functionKeyClickPlan, LEFT_ARROW } from './function_key_plan';
import { serializedOpHint, disconnectedNow } from './serialized_op_gate';
import { beginInFlight, endInFlight } from './article_search';
import { HINT_ERROR } from './status_hint';
import {
  decideKeepAlive,
  KEEP_ALIVE_TIMEOUT_MS,
  NETWORK_PROBE_TIMEOUT_MS,
  NETWORK_RECHECK_MS,
} from './keep_alive';
import * as wire from './wire_send';
import { WIRE_SOURCE } from './wire_send';
import { isPushKey, pushGateFacts, shouldInterceptPushKey } from './long_push_gate';
import { TypedAhead } from './typed_ahead';
import { effectivePrefs, readEffectivePrefs, readValuesWithDefault, writeValues } from './pref_storage';
import { answersCursorRequest, cursorPositionReport } from './wire_charset';
import * as prefSync from './pref_sync';
import {
  stopDebugRecording,
  toggleDebugRecording,
  startBackgroundRecording,
  stopBackgroundRecording,
  saveBackgroundRecording,
  isDebugRecording,
} from './debug_record_control';
import { adviseConnectFailure, probeWebSocket } from './connection_probe';
import {
  MFDISP_RAW_PLAIN,
  rawModeKey,
  rawModePrefRowVisible
} from './pmore_pref';
import { navKeyAllowed, navKeyBlockReason } from './nav_key_gate';
import { isHorizontalWheel } from './swipe_gesture';
import { isPreviewTarget } from './preview_targets';
import { ImageUploadController, isUploadLayerTarget } from './image_upload_controller';
import { isHomeDashboardTarget } from './home_dashboard';
import { isWhatsNewTarget } from './whats_new';
import { BlacklistUndo, isUndoCardTarget } from './blacklist_undo';
import { isRecentResumeTarget } from './recent_articles';
import { isCommentFilterBarTarget } from './comment_filter';
import { isMessageInboxTarget } from './message_inbox';
import { ActivitySlow, isActivitySlowTarget } from './activity_slow';
import { isSplitReaderTarget } from './split_reader';
import { filterSummary } from './list_row_filter';
import { isArticleToolsTarget } from './article_tools';
import { isDesktopToolbarTarget } from './desktop_toolbar';
import { isNextArticleTarget } from './next_article';
import { isCommentBarTarget } from './comment_bar';
import { isArticleNavTarget } from './article_nav';
import { isBoardTabsTarget } from './board_tabs';
import { isSearchStatusTarget, searchStripPx } from './search_status';
import { isFollowOnlyTarget } from './follow_only';
import { isListHiddenTarget } from './list_hidden';
import { isListFastScrollTarget } from './list_fast_scroll';
import { isEditorInputTarget } from './editor_input';
import { closeFeatures, createFeatures, HOME_FEATURES, READING_FEATURES, PERIPHERAL_FEATURES, LATE_PERIPHERAL_FEATURES } from './features';
import { inputModeFor, isListCardTarget, isTouchCardMultiTap, touchTapClearsSelection, menuCardTargetRow, isMobileEnv, keyboardInset, overlayKeyboardInset, listRowSpan, listViewportGeometry, mobileTermGeometry, mobileRowsHeight, mobileChromeInsets, normalizeMobileFontPx, MOBILE_ROW_FONT_PX } from './mobile_layout';
import { essenceCursorRowOk } from './essence_list';
import { classRootCursorRowOk, parseClassRootRow } from './class_root';
import { needsCursorSync, noteOwnRedraw, rowEnterKeys } from './waterball_row';
import { KEY_REDRAW, wakeKey } from './server_wake';
import { syncCursorThenEnter } from './row_enter_sync';
import { readMenuBannerExpanded, writeMenuBannerExpanded } from './menu_banner';
import { EMPTY_TOOLBAR_CONTEXT, mobileToolbarContext, sameToolbarContext } from './mobile_toolbar';
import { sameAppBar } from './mobile_app_bar';
import { BUSY_IDLE, BUSY_SHOW_DELAY_MS, BUSY_TIMEOUT_MS, busyNext, isBusyShown } from './mobile_busy';
import { i18n } from './i18n';
import { setListenerErrorPolicy, runIsolated, reportIsolatedError } from './event';
import { installPageErrorLog } from './page_error_log';
import { unescapeStr, normalizeCopyText } from './string_util';
import { defaultSite, proxySiteFromPrefs, setTimer } from './util';
import { isAndroidApp, androidImeInset, onAndroidIme, quitAndroidApp, androidCanSetProtocol, androidSetProtocol, watchAndroidMeteredNetwork, onAndroidNetworkChange } from './android_bridge';
import { setAutoLoadImages, setNetworkMetered, setTapToLoadEnabled } from './image_load_gate';
import { setVideoThumbFirst } from './video_facade';
import { setLinkPreviewCard } from './link_card';
import { installKeyboardOnReturn } from './keyboard_on_return';
import { keyboardSample } from './debug_recorder';
import { bootSite } from './boot_site';
import { shouldWarnBeforeUnload } from './unload_guard';
import {
  IMAGE_PROXY_SITES,
  normalizeImgurProxyBase,
  setImageProxyConfig
} from './image_proxy';
import { setImageFitEnabled } from './image_fit';
import PasteShortcutAlert from '../components/PasteShortcutAlert';
import ConnectionAlert from '../components/ConnectionAlert';
import AccountRejectedAlert from '../components/AccountRejectedAlert';
import ContextMenu from '../components/ContextMenu';
import { renderInto, unmountFrom } from './react_root';
import { setBellEnabled } from './bell';
import { MantineRoot } from '../components/MantineRoot';
import { isScreenChunk, readSelectionText } from '../render/screen_chunk';
import { applyOpenCache } from './open_cache';
import logoIcon from '../icon/logo.png';
import logoConnectIcon from '../icon/logo_connect.png';
import logoDisconnectIcon from '../icon/logo_disconnect.png';
import { PAGE_STATE } from './screen_model';

function noop() {}

// True when the click landed on a link, so link clicks bypass the terminal's own
// mouse handling.
//
// **必須是 closest('a')，不可以只看 parentElement**：連結內部的 DOM 最深可到
// a > span > span（LinkSegmentBuilder 的 TwoColorWord / ForceWidthWord，DBCS
// 雙色字與強制寬度字），只往上找一層的舊寫法在那種字上會漏判，於是「點連結」變成
// 「送出終端機動作」——在文章裡就是左側 7 欄點到連結卻退出文章。
function isAnchorTarget(el) {
  return !!(el && el.closest && el.closest('a'));
}

// True when the click landed on one of our own in-page controls —— 目前是畫面右下角
// 的「⋯」浮動工具（開燈／圖文並排／AI 校正，`render/merge_buttons.js` 的純
// <button>，沒有 class 可以給 checkClass 認）與 debug 錄製鈕。
// `[data-own-control]` 涵蓋「⋯」整塊（展開面板裡按鈕之間的間隙不是 button）。
//
// 2026-09 找回邊緣點擊翻頁之後這條才變成必要的：在那之前文章區的 col >= 7 沒有任何
// 滑鼠動作，點按鈕只會觸發按鈕自己的 listener；現在那片是「上半／下半翻頁」，不擋的話
// 每按一次浮動鈕就順便送一個翻頁鍵給 PTT（實錄：lights_on.offline.spec.js 量到
// 送出的 bytes 從 `\` 變成 `\` ＋ End）。
//
// 用標籤名而不是逐一列舉 id：日後再加一顆浮動鈕不必回來改這裡。
function isOwnControlTarget(el) {
  return !!(el && el.closest && el.closest('button, [data-own-control]'));
}

// hover 時「這一格其實不歸終端機管」的合併判準：連結／功能鍵按鈕／我們自己的浮動
// 按鈕。邊緣翻頁的提示帶看它決定要不要讓位（見 App.onMouse_move）。
function isClickableTarget(el) {
  return isAnchorTarget(el) || isOwnControlTarget(el);
}


export const App = function() {

  this.CmdHandler = document.getElementById('cmdHandler');
  this.CmdHandler.setAttribute('useMouseBrowsing', '1');
  this.CmdHandler.setAttribute('doDOMMouseScroll','0');
  this.CmdHandler.setAttribute('SkipMouseClick','0');

  this.view = new TermView();
  this.buf = new TermBuf(80, 24);
  this.buf.setView(this.view);
  //this.buf.severNotifyStr=this.getLM('messageNotify');
  //this.buf.PTTZSTR1=this.getLM('PTTZArea1');
  //this.buf.PTTZSTR2=this.getLM('PTTZArea2');
  this.view.setBuf(this.buf);
  this.view.setCore(this);
  this.parser = new AnsiParser(this.buf);
  // ORDER MATTERS (implicit coupling, do not reshuffle): easyReading registers its
  // termBuf 'screenSettled' listener HERE, before listSession does below — and
  // listSession's listener is what drives CommandQueue.onSettle (hence every
  // command's onDone). That ordering is what lets aid_navigation's landing onDone
  // run AFTER easyReading has already had its shot at the same settle, which is
  // why easy_reading.ensureEnabledOnArticle can rely on `_enabled` being final by
  // the time it is called (no double enterEasyReading → no duplicate PageDown/P4).
  this.easyReading = new EasyReading(this, this.view, this.buf);
  // 閱讀紀錄：使用者眼睛看到的位置（文章讀到哪／列表視野）的唯一擁有者。會暫時改掉
  // 畫面的功能一律 begin()／end() 交回，還原與否由決策表決定（docs/reading-record.md）。
  this.readingRecord = new ReadingRecord(this);
  // List easy reading (v4): serialized machine keys + explicit state machine.
  // The queue only ever talks to the live connection; a dropped link makes the
  // send a no-op and the command dies by its own timeout, or by
  // dropForNewConnection when a new link opens first (onConnect).
  this.commandQueue = new CommandQueue({
    send: (d) => {
      if (this.conn && this.conn.isConnected) wire.sendBytes(WIRE_SOURCE.QUEUE, this.conn, d);
    },
    // Per-command timeline into the debug recording (null recorder = zero
    // cost): a reproduced "畫面停住/處理中" hang shows exactly which kind sat
    // on the wire, for how long, and whether it ended done/miss/timeout.
    onEvent: (name, info) => this.debugRecorder?.log('queue.' + name, info),
    // Only a COMPLETE screen may end a probed command as 'miss' (see
    // command_queue's header). The probe is a bare \f = redrawwin, whose
    // response always opens with ESC[H ESC[2J, and term_buf's erase-display
    // case 2 does _touchRows(0, rows-1) ⇒ a full-screen clear is exactly
    // "changedRows covers every row". Anything narrower is a partial response
    // frame that raced the probe out, not an answer to it.
    isCompleteFrame: (facts) =>
      !!(facts && facts.changedRows && facts.rows && facts.changedRows.size >= facts.rows),
    // 手機線路閒置後的第一個回應常常 1～2 秒才到：線路完全沒聲音時不要 0.85 秒就
    // 判逾時降級原生（見 command_queue 檔頭 stallCapMs）。收包由 onData 的
    // commandQueue.noteRecv() 回報。
    stallCapMs: LINK_STALL_CAP_MS,
    // 回應已寫進畫面、settle 還沒跑（主執行緒卡過一陣）⇒ 不判逾時（見 command_queue 檔頭）。
    hasUnsettledOutput: () => this.buf.hasUnsettledOutput(),
    // 線路空了就叫醒好讀：它的自動翻頁被 easy_reading._send 的閘門擋住時，是
    // **延後**不是丟棄，而文章落地那一幀好讀必定比 queue 早跑（見上面的 ORDER
    // MATTERS）⇒ 第一個 PageDown 一定被擋。少了這條線就只剩好讀自己的 620ms
    // watchdog 能救，等於每篇文章開頭固定卡一下。見 easy_reading.onWireIdle。
    onIdle: () => this.easyReading.onWireIdle()
  });
  // 使用者按的鍵 PTT 回應了沒（搜尋鍵、推文鍵攔截前問，typed_ahead.js）。
  this.typedAhead = new TypedAhead();
  this.listSession = new ListSession(this, this.view, this.buf, this.commandQueue);
  // 看板列表（我的最愛／分類看板子分類）的平滑捲動。與 listSession 共用
  // buf.listRenderMode（所有權層見 js/list_render_owner.js）與同一條 CommandQueue
  // （命令一律 'brd-' 前綴，那是佇列的所有權判準）。
  // **順序有意義**：它的 screenSettled listener 排在 listSession 之後，於是「離開
  // 看板列表→進板」那一幀 listSession 先 engage、我們後收攤，收攤的 flushKind 才
  // 不會把對方剛排進去的 prefetch 殺掉。
  this.boardListSession = new BoardListSession(this, this.view, this.buf, this.commandQueue);
  // AID (#文章代碼) link click → serialized native-key navigation to the target
  // article. A boardless link asks first (本版／指定看板, App.onAidClick); 本版 is
  // the current article's board (tracked by term_view alongside articleAuthor).
  this.aidNavigation = new AidNavigation(this, this.view, this.buf, this.commandQueue);
  // 長推文一鍵發送（右鍵選單）：把一大段話切成 N 則，逐則跑完 PTT 的推文互動。
  // 與 aidNavigation 共用同一條 CommandQueue（一次只有一個鍵在線上），並同樣用
  // `active` 擋住使用者輸入。
  // 畫面重新整理（F5／手機工具列／下拉）：列表走 s<板>⏎ 或 /⏎，文章走 aidNavigation.refresh()。
  // 見 screen_refresh.js、docs/screen-refresh.md。
  this.screenRefresh = new ScreenRefresh(this);
  // 跳到第一篇未讀（F7／手機工具列「更多」）：End → PgUp… → 跳號，見 unread_jump.js。
  this.unreadJump = new UnreadJump(this);
  // 設為全部已讀（右鍵選單／手機工具列「更多」）：v → v⏎，見 mark_all_read.js。
  this.markAllRead = new MarkAllRead(this);
  // 看板列表右鍵／長按「<板名> 設為已讀」：跳號 → v，見 board_mark_read.js。
  this.boardMarkRead = new BoardMarkRead(this);
  // 看板列表右鍵／長按「<板名> 加入／移出我的最愛」：跳號 → m，見 board_fav_toggle.js。
  this.boardFavToggle = new BoardFavToggle(this);
  // 手機下拉重整（只在 mobile 版面起作用，被動監聽）。
  this._uninstallPullRefresh = installPullRefresh(this);
  // Android App：系統選字列上放快速搜尋（只有認得 bridge 'selectMenu' 的 App 有作用）。
  this.nativeSelectMenu = installNativeSelectMenu({
    readText: readSelectionText,
    isReflow: () => !!this.view.reflow,
    openCommentMenu: at => this.openContextMenuAt?.(at)
  });
  this.longPush = new LongPushSession(this, this.view, this.buf, this.commandQueue);
  // 修改、刪除自己的留言（新留言系統，docs/comment-edit.md）：框開著的時候 PTT 停在修改畫面，線路都是它的。
  this.commentEdit = new CommentEditSession(this, this.view, this.buf, this.commandQueue);
  // 看某個帳號的 PTT 名片（docs/user-card.md）：走到使用者名單查完再退回文章，途中線路是它的。
  this.userCard = new UserCardSession(this, this.view, this.buf, this.commandQueue);
  // 一鍵登出（手機按鍵列）：走 Goodbye → y → 任意鍵，由 server 自己關線。同一條
  // CommandQueue、同樣以 `active` 擋使用者輸入（serialized_op_gate）。
  this.logout = new LogoutSession(this, this.view, this.buf, this.commandQueue);
  // 跳過進板畫面（pref skipBoardEntryScreen）：同一條 CommandQueue 代按一鍵。
  // **順序有意義**：它的 screenSettled listener 排在 listSession／boardListSession
  // 之後 ⇒ 開板命令（brd-open-board）已在同一個 settle 完成，我們的鍵才排得上線。
  // arm 由送出出口觸發（_attachConn 的 conn.onDataSent）。
  this.boardNoteSkip = new BoardNoteSkip(this, this.view, this.buf, this.commandQueue);
  // 說明選單好讀（h 的新版游標選單 → 彈窗／bottom sheet 列出全部頁，見 help_menu.js）。
  // listener 排在列表 session 之後：同一個 settle 裡佇列的命令先完成，補頁的 PgDn 才排得上線。
  this.helpMenu = new HelpMenuController(this, this.buf);
  // 搜尋彈窗送出的兩步在途（article_search.submitSearch 寫、serialized_op_gate 讀）。
  this.searchInFlight = false;
  this.view.onAidClick = (aid, board) => this.onAidClick(aid, board);
  this.view.onFloorJump = (from, to, link) => this.floorJump?.go(from, to, link);
  // 功能鍵按鈕（畫面上的 `[d]刪除` / `(y)回應`）→ 送出那個按鍵。
  // **只指派這一次，引用從此不變**：annotationsKey.refs 與 render/screen.js 的
  // outerHTML 節點重用都以它的參考身分為前提（每幀新建箭頭函式會讓整份標註快取
  // 每幀失效，長文直接回到 O(n²)）。
  this.view.onFunctionKey = (bytes, label) => this.onFunctionKey(bytes, label);
  // 「開燈」的軌 B：把 pmore 的色彩顯示模式切成純文字（或切回預設格式化）。
  // **只指派這一次，引用從此不變**（同 onFunctionKey 的理由）。
  this.view.onLightsRawMode = (mode) => this.onLightsRawMode(mode);
  // 浮動工具面板的「跳到新推文」：只捲好讀的視口，不送鍵（同文章工具側欄的跳列）。
  // 手機選單動態看板的收起／展開（P87，js/menu_banner.js）：只存本機＋重畫，不送鍵。
  // **只指派這一次，引用從此不變**（同 onFunctionKey 的理由）。
  this.view.onMenuBannerToggle = () => {
    writeMenuBannerExpanded(!readMenuBannerExpanded());
    this.view.redraw(true);
  };
  // 剛送出的留言下面的「修改這則留言」（docs/comment-edit.md）。**只指派這一次**（同上）。
  this.view.onEditJustSent = (floor, userid) => this.commentEdit.openOrHint({ floor, userid, deleting: false });
  this.view.onJumpToNewComments = (row) => {
    if (this.easyReading) this.easyReading.scrollToArticleRow(row);
  };
  // Deep link (外部連結 #<Board>/<AID>) → 同一套 AID 跳轉。目標可能比登入先到，
  // 所以排程權在 controller 手上，不在 URL 解析那邊。
  this.deepLinkController = new DeepLinkController(this, this.view, this.buf);
  // 記住 PTT 的「限速中」。**要建在 reconnectResume 之前**：換帳號那一幀先清掉，它才判斷要不要出發。
  this.activitySlow = new ActivitySlow(this);
  // 斷線重連後回到原處（閱讀紀錄）。**要建在 deepLinkController 之後**：兩者都在
  // 登入後的主功能表 settle 出發，deep link 的監聽要先跑（使用者剛給的連結優先）。
  this.reconnectResume = new ReconnectResume(this, this.view, this.buf);
  // 換網路造成的斷線自動重連（Android App）。
  this.networkReconnect = new NetworkReconnect();
  this.autoLogin = new AutoLogin(this);
  // 圖片上傳（urusai）：拖放／貼上截圖／右鍵選單 → 上傳 → 網址送進推文列或編輯器。
  // 自己綁 window 的 drag* 事件；右鍵選單透過 this.imageUpload 呼叫它。
  this.imageUpload = new ImageUploadController(this);
  // 改列數之後請 PTT 把列表、選單照新大小重畫（js/resize_repaint.js）。
  this.resizeRepaint = new ResizeRepaint(this);
  // 加入黑名單後的「復原」小卡（右鍵選單加完就叫它 show）。
  this.blacklistUndo = new BlacklistUndo(this);
  // Debug 錄製器（src/js/debug_recorder.js）：由 debug_record_control.js 掛上/卸下，
  // 純 runtime、不落地。關鍵路徑用 this.debugRecorder?.log(tag, info) 留痕。
  this.debugRecorder = null;
  // 功能故障隔離（event.js、docs/feature-isolation.md）：正式版某個功能的 settle 監聽者丟例外
  // ⇒ 其他功能照跑、記進 debug 錄製；有登記停用方式的功能這次連線暫停並提示一次。
  // dev build／測試是 strict（照樣丟出），這裡不會被叫到。
  setListenerErrorPolicy({ onError: (info) => this._onFeatureError(info) });
  // 全域未捕捉的例外：只在開著 debug 錄製時記一筆（page_error_log.js），不攔、不上傳。
  if (typeof window !== 'undefined') installPageErrorLog(window, () => this.debugRecorder);
  // Debug 模式（pref enableRecordButton，設定→關於）：開著時「⋯」浮動工具裡出現錄製鈕。
  // 唯一寫入點 setDebugMode。
  this.debugMode = false;
  this._debugRecordDownloadedListeners = new Set();
  // 錄製鈕的點擊入口（render/screen.js 經 enhance.onDebugRecord 呼叫）。
  // **只指派這一次，引用從此不變**（同 onFunctionKey 的理由）。
  this.view.onDebugRecord = () => this.toggleDebugRecording();
  // 背景錄製（pref enableBgRecord，只留最後三分鐘）：唯一寫入點 setBackgroundRecording。
  // 「存下最近 3 分鐘」鈕同樣收在「⋯」裡，入口引用同上只指派一次。
  this.bgDebugRecord = false;
  this.view.onDebugSave = () => this.saveBackgroundRecording();

  //new pref - start
  // 單位是毫秒（pref 存秒，onValuesPrefChange 乘 1000）；對應 DEFAULT_PREFS.antiIdleTime。
  this.antiIdleTime = 180 * 1000;
  // 待回應的 probe（見 antiIdle）與換網路的重查。
  resetLineCheck(this);
  //new pref - end

  // for picPreview
  this.curX = 0;
  this.curY = 0;

  this.inputArea = document.getElementById('t');
  this.BBSWin = document.getElementById('BBSWindow');
  // 首頁儀表板（after deep link／斷線回原處）／新功能介紹／最近讀過：宣告表第一段（features.js）。
  // 要在 inputArea 之後（儀表板聽 #t 的按鍵收起面板）。
  createFeatures(this, HOME_FEATURES);
  // 存到本機／雙欄閱讀／文章工具側欄／選取文字頁／手機找字：宣告表第二段（features.js）。
  createFeatures(this, READING_FEATURES);
  // 推文列／搜尋狀態列／只看關注／列表快速捲動把手／編輯器輸入框／下一篇卡片：週邊功能宣告表
  // （features.js，A6），照表順序建。
  createFeatures(this, PERIPHERAL_FEATURES);
  // 手機讀到文末再往上拉過門檻 ⇒ 開下一篇（只在 mobile 版面起作用，被動監聽）。
  this._uninstallPullNextArticle = installPullNextArticle(this);
  // 桌機：讀到文末、停一下、再往下捲過門檻 ⇒ 開下一篇（被動監聽，pull_next_article.js）。
  this._uninstallWheelNextArticle = installWheelNextArticle(this);
  // 水球收件匣／新推文標記／導覽軸（after 推文列）／看板分頁：宣告表第二段（features.js）。
  createFeatures(this, LATE_PERIPHERAL_FEATURES);
  // 電腦版工具列右邊放不下時收進「⋯」：畫的是核心畫面那一側（render/screen.js）。
  if (this.desktopToolbar) {
    this.view.desktopToolbar = this.desktopToolbar;
    this.desktopToolbar.onChange(() => this.view.componentScreen.syncToolbarTools());
  }

  // 終端機水平置中。**不要因為 align 是 deprecated 屬性就刪掉它**：Chrome/Firefox
  // 把它算成 `text-align: -webkit-center` / `-moz-center`，那個值會連 **block
  // 子元素**（＝ `.main`）一起置中 —— 一般的 `text-align: center` 做不到這件事，
  // 要換掉得改成 `.main` 自己的 margin auto，而那是會動到座標契約的獨立改動：
  //   * `mouse_geometry.gridOriginX` 的縮放分支 `(innerWidth - chw*cols*scaleX)/2`
  //     成立的前提就是「layout box 置中 ＋ transform-origin: center」；
  //   * 未縮放分支量的是 `.main` 的 offsetLeft，會跟著任何換法走，但兩條分支必須
  //     同時正確。
  // 另一半是 `.main` 自己的 `textAlign = 'left'`（term_view.setTermFontSize）——
  // -webkit-center 會繼承下去，那行是用來擋住它的，兩者是一組。
  // 守護：tests/e2e/offline/term_size.offline.spec.js。
  this.BBSWin.setAttribute("align", "center");
  this.view.mainDisplay.style.transformOrigin = 'center';

  this.mouseButtons = new MouseButtonTracker();

  this.inputAreaFocusTimer = null;
  // 目前開著的 modal 來源名稱集合；modalShown = size > 0（見 setModalOpen）。
  this._openModals = new Set();
  // oxlint-disable-next-line pttchrome/no-modal-shown-assign -- 初值，之後只由 setModalOpen 寫
  this.modalShown = false;
  // 最後一個 modal 關閉的時間（performance.now() 基準）。term_view 用它擋掉「關框
  // 的那一下」按鍵（modal_key_gate.js）。
  this.modalClosedAt = -Infinity;

  this.lastSelection = null;

  // 手機模式（mobile_layout.js、docs/mobile.md）。runtime 狀態，不寫回 prefs。
  //   mobileLayoutMode：pref mobileLayout（onPrefChange 寫）
  //   mobile          ：推導值，唯一寫入點 applyMobileLayout
  //   softKeyboard    ：使用者用按鍵列的鍵盤鈕叫出了軟鍵盤
  this.mobileLayoutMode = 'auto';
  //   mobileFontPx    ：pref mobileFontSize（onPrefChange 寫，已正規化）
  this.mobileFontPx = MOBILE_ROW_FONT_PX;
  this.mobile = false;
  this.softKeyboard = false;
  //   mobileSelectMode：按鍵列的「選取模式」（長按＝原生選字複製，不開我們的選單）。
  //                     預設關、不存（重整回到關），唯一寫入點 setMobileSelectMode。
  this.mobileSelectMode = false;
  //   mobileCtrlArmed ：按鍵面板的黏滯 Ctrl（下一個字元送控制碼，用一次就解除）。
  //                     唯一寫入點 setMobileCtrlArmed；消費端 term_view（keydown／input）。
  this.mobileCtrlArmed = false;
  this._mobileListeners = new Set();
  this._keyboardSeen = false;
  //   _keyboardInset  ：此刻任何輸入框叫出的鍵盤高度（不看 softKeyboard），唯一寫入點 _onVisualViewport。
  this._keyboardInset = 0;
  //   _keyboardAway   ：鍵盤開著時切出去了，還沒回來結算（keyboard_on_return.js）。
  this._keyboardAway = false;
  //   _focusParked    ：切出去時把 #t 的焦點收起來了，回來才放回（同上）。
  this._focusParked = false;
  //   _focusSettling  ：回來了，要等 WebView 告訴系統「沒有輸入框」才放回 #t（同上）。
  this._focusSettling = false;
  //   _keysPanelInset ：底部工具列的按鍵面板展開時蓋住的高度。暫態 ⇒ 不改列數，
  //                     併進 view.setKeyboardInset（同軟鍵盤），見 setMobileKeysPanelInset。
  this._keysPanelInset = 0;
  //   _screenContext  ：底部工具列該顯示哪些按鈕（mobile_toolbar.js），screenSettled 時重算。
  this._screenContext = EMPTY_TOOLBAR_CONTEXT;
  this._screenContextListeners = new Set();
  this.buf.addEventListener('screenSettled', () => {
    if (shouldClearArticleContextOnSettle({
      pageState: this.buf.pageState,
      functionMode: this.buf.easyReadingFunctionMode,
      healInFlight: this.buf.easyReadingHealInFlight
    })) this.view.clearArticleContext();
    this._refreshScreenContext();
    this._settleRejectedAlert();
    // 提問出現／消失 ⇒ 浮動提示換位置，不蓋住 PTT 的提問（status_hint.hintPlacement）。
    if (this.view.placeListHint) this.view.placeListHint();
    this._busyEvent({ type: 'settled' });
  });
  // 首頁儀表板收起／出現不一定伴隨 settle（打字收起是 keydown）：工具列的「重整」跟著它。
  this.homeDashboard.onChange(state => {
    this._refreshScreenContext();
    // 換好帳號了：「正在改用 X 登入…」不留在首頁上。
    if (state.visible && this._loginAsHint) {
      this.view.hideListHint(this._loginAsHint);
      this._loginAsHint = null;
    }
  });
  //   _busy           ：手機 App Bar 的等待進度條（mobile_busy.js），唯一寫入點 _busyEvent。
  this._busy = BUSY_IDLE;
  this._busyListeners = new Set();

  this.waterball = { userId: '', message: '' };
  this.appFocused = true;

  // 值須與 pref_storage.js DEFAULT_PREFS 一致（boot 走 main.jsx →
  // onValuesPrefChange 逐 key 重套，這裡只是佔位初值）。
  this.endTurnsOnLiveUpdate = true;
  this.copyOnSelect = true;

  var self = this;

  window.addEventListener('click', function(e) {
    self.mouse_click(e);
  }, false);

  // 這一下是不是觸控：相容滑鼠事件（mousedown…）沒有 pointerType，取同一下的 pointerdown。
  this._lastPointerType = null;
  window.addEventListener('pointerdown', function(e) {
    self._lastPointerType = e.pointerType;
    // 手指點在終端機上、畫面還留著選取：先收掉，這一下照一般 tap 走（見 touchTapClearsSelection）。
    if (touchTapClearsSelection({
      pointerType: e.pointerType,
      selectionCollapsed: window.getSelection().isCollapsed,
      onTerminal: !self.modalShown && !!(e.target && e.target.closest && e.target.closest('#mainContainer'))
    }))
      window.getSelection().removeAllRanges();
  }, true);

  window.addEventListener('mousedown', function(e) {
    self.mouse_down(e);
  }, false);

  window.addEventListener('mousedown', function(e) {
    var ret = self.middleMouse_down(e);
    if (ret === false) {
      e.preventDefault();
    }
  }, false);

  window.addEventListener('mouseup', function(e) {
    self.mouse_up(e);
  }, false);

  document.addEventListener('mousemove', function(e) {
    self.mouse_move(e);
  }, false);

  document.addEventListener('mouseover', function(e) {
    self.mouse_over(e);
  }, false);

  if ('onwheel' in window) {
    window.addEventListener('wheel', function(e) {
      self.mouse_scroll(e);
    }, true);
  } else {
    window.addEventListener('mousewheel', function(e) {
      self.mouse_scroll(e);
    }, true);
  }

  window.addEventListener('focus', function(e) {
    self.appFocused = true;
    self.view.stopTitleFlash();
  }, false);

  // 分頁列切換不保證觸發 window 'focus'（各平台不一），而 deep link 交接的通知
  // 正是「使用者人在別的分頁」時發出的 —— visibilitychange 才是規範的訊號。
  // 只停閃爍，**不碰 appFocused**：那個旗標的語意是 window focus，且是水球解析的
  // 閘門（App.onData），混進 visibility 會改變水球行為。stopTitleFlash 冪等。
  document.addEventListener('visibilitychange', function() {
    if (!document.hidden) self.view.stopTitleFlash();
  }, false);

  window.addEventListener('blur', function(e) {
    self.appFocused = false;
    // A mouseup while unfocused never reaches us — clear held-button state
    // or the wheel stays stuck in page-scroll mode until reload.
    self.mouseButtons.reset();
    // 同理：滑鼠移出視窗不會再有 mousemove 把提示帶關掉（兩條帶子都要）。
    self.view.setExitAffordance(false);
    self.view.setEdgeHintBand(null);
  }, false);

  this.inputArea.addEventListener('paste', function(e) {
    self.onDOMPaste(e);
  });

  this.view.innerBounds = this.getWindowInnerBounds();
  this.view.firstGridOffset = this.getFirstGridOffsets();
  window.onresize = function() {
    self.onWindowResize();
  };

  window.addEventListener('beforeunload', (e) => {
    if (shouldWarnBeforeUnload({
      connected: !!(this.conn && this.conn.isConnected),
      pageState: this.buf.pageState,
      androidApp: isAndroidApp(),
    })) {
      e.returnValue = 'You are currently connected. Are you sure?';
      return e.returnValue;
    }
  });

  this.dblclickTimer=null;
  this.mbTimer=null;
  this.timerEverySec=null;
  this.onWindowResize();
  this.setupContextMenus();
  this.contextMenuShown = false;

  // 指標能力會在執行中改變（Chrome DevTools 切裝置模擬、平板接上滑鼠）。
  if (typeof window.matchMedia === 'function') {
    ['(pointer: coarse)', '(hover: none)'].forEach((q) => {
      var mql = window.matchMedia(q);
      if (mql && mql.addEventListener)
        mql.addEventListener('change', () => this.applyMobileLayout());
    });
  }
  if (window.visualViewport) {
    var onVV = () => this._onVisualViewport();
    window.visualViewport.addEventListener('resize', onVV);
    window.visualViewport.addEventListener('scroll', onVV);
  }
  // Android APK：鍵盤高度由原生回報（見 android_bridge.js 'pttandroid:ime'）。
  if (isAndroidApp()) onAndroidIme(() => this._onVisualViewport());
  // Android APK：行動數據／計費網路 ⇒ 好讀改成點了才開圖（js/image_load_gate.js）。
  watchAndroidMeteredNetwork(setNetworkMetered);
  // Android APK：換了網路 ⇒ 立刻檢查連線，斷了就自動重連（network_reconnect.js）。
  onAndroidNetworkChange(() => this.onNetworkChange());
  document.addEventListener('visibilitychange', () => this.networkReconnect.noteVisible());
  this._keyboardOnReturn = installKeyboardOnReturn(this);
  this.applyMobileLayout();
};

// 按鍵列「登出」鈕（確認過後）。回 true ＝登出序列開始了。
// opts.quitApp（「登出並關閉 App」）：登出完由 onClose 關 APK；本來就沒連線＝沒東西要登出，直接關。
App.prototype.startLogout = function(opts) {
  if (opts && opts.quitApp && !this.isConnected()) return quitAndroidApp();
  if (!this.isConnected()) return false;
  // 確認畫面已經收掉了：不說一聲的話，看起來像按了沒反應。
  const busy = serializedOpHint(this);
  if (busy) {
    this.view.flashListHint(busy, 3000);
    return false;
  }
  return this.logout.start(opts);
};

// 換帳號（首頁；自動登入存了好幾組，docs/enhanced-addon.md「多組帳號」）：照正常流程登出，PTT 關線之後 onClose 才
// 改用那一組重連。登出失敗就什麼都沒換。
App.prototype.switchAccount = function(user) {
  return this.startLogout({ switchTo: user });
};

App.prototype.isConnected = function() {
  return this.connectState == 1 && !!this.conn;
};

App.prototype.connect = function(url) {
  this.connectState = 0;
  console.log('connect: ' + url);

  // 依 scheme 選載體（transport.js）：wstelnet/wsstelnet ＝ WebSocket，wssh/wsssh ＝ SSH over relay。
  var self = this;
  var transport = createTransport(url, {
    size: function() {
      return { cols: self.buf.cols, rows: self.buf.rows };
    }
  });
  var parsed = this._parseURLSimple(url) || {};
  // connectedUrl 先於 _attachConn 建立：連線失敗的 close 可能早於任何
  // 使用者動作，onClose 要讀得到這次的 url/opened。
  this.connectedUrl = {
    url: url,
    site: parsed.hostname,
    port: parsed.port,
    easyReadingSupported: true,
    // 這次連線是否 open 過：連線失敗診斷分辨「從未連上」與「中途斷線」
    //（connection_probe.js#diagnoseConnectFailure）。
    opened: false,
    // 載體回報的斷線原因（SSH 載體的 relay／tcp／hostkey…，或位址開不了的 address），onClose 填。
    closeReason: null
  };
  this.networkReconnect?.noteConnect();
  this._attachConn(new TelnetConnection(transport));
};

App.prototype._parseURLSimple = function(url) {
  var protocol = url.split(/:\/\//, 2);
  if (protocol.length != 2)
    return null;
  var hostname = protocol[1].split(/\//, 2);
  var hostport = hostname[0].split(/:/);
  if (hostport > 2)
    return null;
  var port = hostport.length > 1 ? parseInt(hostport[1]) : {
    'wstelnet': 80,
    'wsstelnet': 443,
    'wssh': 80,
    'wsssh': 443,
    'telnet': 23,
    'ssh': 22
  }[protocol[0]];
  return {
    protocol: protocol[0],
    hostname: hostname[0],
    host: hostport[0],
    port: port,
    path: '/' + (hostname.length > 1 ? hostname[1] : '')
  };
};

App.prototype._attachConn = function(conn) {
  var self = this;
  this.conn = conn;
  // 錄製中（含背景錄製）重連：送出改掛到新的連線物件上。
  if (this.debugRecorder) this.debugRecorder.attachConn(conn);
  // 線路編碼：連線前讀一次（server 只在登入時決定編碼，中途改 pref 要重連才生效）。
  conn.setWireCharset(readValuesWithDefault().connectionEncoding);
  // server 問游標位置（編碼偵測、OSC 8 偵測）：回不回由 answersCursorRequest 依線路編碼決定。
  this.parser.onCursorPositionRequest = function(row, col) {
    if (self.conn === conn && answersCursorRequest(conn.wireCharset, row, col))
      wire.sendBytes(WIRE_SOURCE.CPR, conn, cursorPositionReport(row, col));
  };
  conn.onDataSent = function(bytes) {
    self.boardNoteSkip.noteSent(bytes);
    self.typedAhead.noteSent(bytes);
    // 手機等待進度條：只有「我們的 UI 剛被按」之後的送出才算（mobile_busy.js）。
    if (self.mobile) self._busyEvent({ type: 'sent' });
  };
  this.conn.addEventListener('open', this.onConnect.bind(this));
  this.conn.addEventListener('close', this.onClose.bind(this));
  this.conn.addEventListener('data', function(e) {
    self.onData(e.detail.data);
  });
  this.conn.addEventListener('doNaws', function(e) {
    wire.sendWindowSize(conn, self.buf.cols, self.buf.rows, { will: true });
  });
};

// 功能監聽者出錯（event.js 的故障隔離）。只記本機（console＋debug 錄製），不上傳。
App.prototype._onFeatureError = function(info) {
  var err = info.error || {};
  // 同一個錯每一幀都丟（核心畫面的步驟不停用，event.js）⇒ 10 秒記一次就好；停用的那一次一定記。
  var seen = this._errorSeenAt = this._errorSeenAt || new Map();
  var errKey = info.type + '|' + String(err && err.message ? err.message : err);
  var now = Date.now();
  if (!info.disabled && now - (seen.get(errKey) ?? -Infinity) < 10000) return;
  if (seen.size > 100) seen.clear();
  seen.set(errKey, now);
  console.error('pttchrome feature error', info.type, info.feature || '', err);
  this.debugRecorder?.log('featureError', {
    type: info.type,
    feature: info.feature,
    disabled: info.disabled,
    message: String(err && err.message ? err.message : err),
    stack: err && err.stack ? String(err.stack).slice(0, 1200) : null,
  });
  if (!info.disabled || !info.feature) return;
  this._pausedFeatures = this._pausedFeatures || new Set();
  if (this._pausedFeatures.has(info.feature)) return;
  this._pausedFeatures.add(info.feature);
  var name = i18n('options_' + info.feature) || info.feature;
  this.view.flashListHint(String(i18n('featurePaused')).replace('{name}', name), 5000, HINT_ERROR);
};

App.prototype.onConnect = function() {
  // 上一條連線（含斷線之後才排的）留在佇列的命令：線路接通前清掉，不然下一步會打進登入畫面。
  runIsolated('connect:commandQueue', () => this.commandQueue.dropForNewConnection());
  this.conn.isConnected = true;
  // 上一條連線因出錯暫停的功能恢復（event.js 的故障隔離只停一條連線）。
  this.buf.enableAllListeners?.();
  this._pausedFeatures = null;
  this.view.resetRenderFallback?.();
  this.view.setConn(this.conn);
  // 終端機模式（DEC 2026 同步輸出…）是 per-connection 的。TermBuf 一個頁面只建
  // 一次，所以新連線一定要從乾淨狀態開始，否則上一條連線若斷在一幀中間
  // （收到 BSU 沒收到 ESU），新連線的畫面會被壓到保險絲才動。
  this.buf.resetTerminalModes();
  // 自己的帳號是 per-connection（換帳號登入）：等新連線的選單狀態列再讀。
  this.view.resetSelfId?.();
  // App Bar 認不出畫面時沿用上一個標題 ⇒ 上一條連線的不可以留下來（登入畫面寫著「主功能表」）。
  this._setScreenContext?.(EMPTY_TOOLBAR_CONTEXT);
  console.info("pttchrome onConnect");
  this.debugRecorder?.log('app.onConnect');
  this.connectState = 1;
  if (this.connectedUrl) this.connectedUrl.opened = true;
  this.updateTabIcon('connect');
  resetLineCheck(this);
  var self = this;
  this.timerEverySec = setTimer(true, function() {
    self.antiIdle();
    self.view.onBlink();
  }, 1000);

  // Enhanced Add-on: kick off auto login (no-op unless enabled with credentials).
  this.autoLogin.start();
};

App.prototype.onData = function(data) {
  // 在 parser.feed 之前：這包內容引發的 settle／逾時判定都要看得到「線路有聲音」。
  this.commandQueue.noteRecv();
  this.boardNoteSkip.noteRecv();
  this.typedAhead?.noteRecv();
  // 新連線清過畫面沒有（自動登入不看上一條連線的殘影）。
  this.autoLogin?.noteData(data);
  this.parser.feed(data);
  // 收件匣每包都解析（跨包接續在模組裡），新的水球與廣播再交給下面的 notifyMessages。
  this.messageInbox.noteData(data);
};

// 收件匣讀到的新訊息（message_inbox.js，跟收件匣同一份資料）⇒ 失焦時跳通知。
// APK：WebView 切到背景不一定有 blur ⇒ 每則都交給原生，前景與否由原生判斷
// （android_bridge.js 'notify'）。
App.prototype.notifyMessages = function(messages) {
  if ((this.appFocused && !isAndroidApp()) || !this.view.enableNotifications) return;
  for (const msg of messages) {
    if (msg.kind === 'waterball') this.waterball.userId = msg.from;
    this.waterball.message = msg.text;
    this.view.showWaterballNotification();
  }
};

App.prototype.onClose = function(e) {
  console.info("pttchrome onClose");
  this.debugRecorder?.log('app.onClose');
  // 載體回報的斷線原因（SSH：relay／tcp／hostkey…；位址開不了：address；其餘 WebSocket 沒有）。失敗提示用。
  if (this.connectedUrl) this.connectedUrl.closeReason = (e && e.detail && e.detail.reason) || null;
  // 先問：這次斷線是不是我們自己登出造成的（要在下面 disable 清佇列之前收攤）。
  const { loggedOut, quitApp, switchTo } = this.logout.onConnectionClosed();
  // PTT 的登入封鎖畫面（login_block.js）：斷線那一刻畫面上還看得到。重連就是再登入一次 ⇒
  // 本頁的自動登入停手，斷線提示講清楚規則。要在下面的 reset 之前讀畫面。
  // 只認登入途中（這條連線還沒到過主功能表）：登入後畫面可能是引用那段字的文章。上一條連線
  // 留下的畫面也不算（loginBlockSeen）。
  const loggedInBeforeClose = this.reconnectResume.loggedInThisConnection();
  const loginBlocked = !loggedInBeforeClose && this.autoLogin.loginBlockSeen();
  if (loginBlocked) this.autoLogin.suspend();
  this.autoLogin?.noteClosed();
  if (this.timerEverySec) {
    this.timerEverySec.cancel();
  }
  this.conn.isConnected = false;
  // 要在下面的收攤之前：收攤會清佇列，被清掉的操作（AID 跳文…）當場就問 isConnected() 決定
  // 失敗原因怎麼說，晚翻會說成「畫面已變更」。
  this.connectState = 2;
  // 見 onConnect：斷線當下就把 per-connection 的終端機模式清掉，別讓卡住的 BSU
  // 撐到下一條連線。
  this.buf.resetTerminalModes();

  // 下面逐功能收攤各自包起來（event.js#runIsolated）：正式版某一個丟例外，其餘照收、
  // 斷線提示照畫（否則畫面停在「連線中」、沒有重連鈕）；dev／測試照樣丟出。
  const iso = (label, fn) => runIsolated('close:' + label, fn);

  // 閱讀紀錄：記下斷線這一刻使用者在哪，重新登入後帶回去。**必須在下面的
  // disable／reset 之前**（它們會丟掉看板身分與跳文落地的那篇）。
  iso('reconnectResume', () => this.reconnectResume.capture(loggedOut));

  // 長推文：停倒數、放掉鍵盤、內容交回錯誤框；探路的錨點是這條連線的列表游標（pttbbs
  // getkeep），一併作廢。放在列表 session 清佇列之前，回報的原因才會是「連線已中斷」。
  iso('longPush', () => this.longPush.onDisconnect());
  iso('commentEdit', () => this.commentEdit.onDisconnect());
  iso('userCard', () => this.userCard.onDisconnect());

  // Connection gone: the list buffer is stale by definition — hard reset to
  // idle/native so the reconnect starts clean.
  iso('listSession', () => this.listSession.disable());
  iso('boardListSession', () => this.boardListSession.disable());
  // Same for the AID back stack: its anchors are replayed as key sequences and
  // rely on this session's per-board cursors (pttbbs getkeep), which die with it.
  iso('aidNavigation', () => this.aidNavigation.reset());
  iso('boardNoteSkip', () => this.boardNoteSkip.reset());
  iso('helpMenu', () => this.helpMenu.reset());
  // A deep link waiting for login belongs to the session that is now gone: the
  // reconnect starts back at the login screen, and firing a jump into whatever
  // the user does next is worse than making them click the link again.
  iso('deepLinkController', () => this.deepLinkController.reset());
  // 週邊功能的斷線收攤（宣告表的 onClose，例：水球收件匣跟著連線走、斷線清空）。
  const notices = closeFeatures(this, iso);

  iso('mbTimer', () => this.cancelMbTimer());
  // 手機工具列：斷線不伴隨 settle，提問面板要在這裡收。
  iso('screenContext', () => this._refreshScreenContext?.());

  resetLineCheck(this);

  // 連線失敗診斷：直連從未 open ⇒ 經 proxy 探測，分辨「Origin 偽裝沒設好」與
  // 「PTT 連不上」；前者再問要不要一鍵改走 proxy。另外給「改用另一個協議」（docs/ssh.md）。
  // 決策表見 connection_probe.js#adviseConnectFailure。
  const failed = this.connectedUrl;
  const proxySite = proxySiteFromPrefs({ ...readValuesWithDefault(), useProxy: true });
  const android = isAndroidApp();
  const diagnose = () => adviseConnectFailure({
    site: failed.url,
    opened: failed.opened,
    closeReason: failed.closeReason,
    defaultSite: defaultSite(),
    proxySite: proxySite,
    probe: probeWebSocket,
    android: android,
    canSwitch: android ? androidCanSetProtocol() : sshSupported()
  });
  const onSwitchProtocol = protocol => {
    unmountFrom(container);
    this.switchProtocolAndReconnect(protocol);
  };
  const onDismiss = () => {
    unmountFrom(container);
    // 位址開不了 ⇒ 照現在的設定重算：提示要使用者去改位址，改好按重新連線就要生效。
    const values = readValuesWithDefault();
    this.connect(failed.closeReason === 'address' ? bootSite(values, '') : this.connectedUrl.url);
  };
  const onEnableProxy = () => {
    unmountFrom(container);
    this.enableProxyAndReconnect();
  };
  // 斷線提示攔鍵時要知道「設定頁這類對話框是不是開著」（Esc 要留給對話框關自己）。
  const isModalOpen = () => this.modalShown;
  const container = document.getElementById('reactAlert');
  // 「登出並關閉 App」：上面的收攤（閱讀紀錄、列表 session…）照做完，App 直接結束、不畫提示。
  // 關不了（不該發生：按鈕只在 androidCanQuit 時出現）就退回一般的「已登出」。
  if (quitApp && quitAndroidApp()) {
    this.updateTabIcon('disconnect');
    return;
  }
  const loginAs = user => {
    this.autoLogin.useAccount(user);
    onDismiss();
    this._loginAsHint = i18n('switchAccount_connecting').replace('{name}', () => user);
    this.view.flashListHint(this._loginAsHint, 5000);
  };
  // 「用 X 重新連線」（onAccountRejected）：這次斷線是我們自己關的。
  const rejoinAs = this._rejoinAs;
  this._rejoinAs = null;
  if (rejoinAs) {
    this.updateTabIcon('disconnect');
    return loginAs(rejoinAs);
  }
  if (loggedOut) {
    // 有話要告訴使用者（草稿存起來了…）就先停在提示上，讓他自己按。
    if (switchTo && !notices.length) {
      this.updateTabIcon('disconnect');
      return loginAs(switchTo);
    }
    // 正常登出：不是連線失敗，不跑診斷，只給「已登出／重新連線」，存了好幾個帳號的可以直接換一個登入。
    renderInto(container, <MantineRoot><ConnectionAlert
      onDismiss={onDismiss} loggedOut accounts={this.autoLogin?.switchTargets()} onLoginAs={loginAs} notices={notices} onCompose={composeOpener(this)} offline={this.offlineArticles} isModalOpen={isModalOpen} /></MantineRoot>);
    this.updateTabIcon('disconnect');
    return;
  }
  // 換網路造成的斷線：自動重連一次，不畫提示（network_reconnect.js）。現在不能連（還沒有新網路、
  // App 在背景）就照樣畫提示，等時機到了收掉提示再連。
  this.updateTabIcon('disconnect');
  const reconnected = this.networkReconnect?.noteClose({
    eligible: failed.opened && !loginBlocked && !notices.length &&
      loggedInBeforeClose && !kickedForSearchFlood(this.buf),
    reconnect: () => {
      this.debugRecorder?.log('network.reconnect');
      onDismiss();
      this.view.flashListHint(i18n('networkReconnecting'), 5000);
    }
  });
  if (reconnected) return;
  // Android APK 的連線永遠是原生本機 proxy：「Origin 沒設好 → 改走 proxy」這條
  // 診斷在那裡不成立（adviseConnectFailure 的 android 分支不探測），只剩「改用另一個協議」
  //（新版 APK 才有，androidCanSetProtocol）。被 PTT 封鎖時不診斷、不給任何建議。
  renderInto(container, <MantineRoot><ConnectionAlert
    onDismiss={onDismiss} diagnose={loginBlocked ? undefined : diagnose}
    onEnableProxy={onEnableProxy} onSwitchProtocol={onSwitchProtocol}
    onCompose={composeOpener(this)} offline={this.offlineArticles}
    loginBlocked={loginBlocked} notices={notices} isModalOpen={isModalOpen} /></MantineRoot>);
};

// 換過去的帳號登不進去（AutoLogin._onRejected）：PTT 的說明還在畫面上，給一顆用回原本帳號的鈕（手機沒有別的地方可以按）。
App.prototype.onAccountRejected = function(user, back) {
  const container = document.getElementById('reactAlert');
  // 同一個容器後來可能換成別的框（斷線、貼上）⇒ 只收自己畫的。
  const close = () => {
    this._rejectedAlert = null;
    if (container.querySelector('[data-account-rejected]')) unmountFrom(container);
  };
  const onReconnect = () => {
    close();
    this._rejoinAs = back;
    this.conn.abort();
  };
  const onClose = () => {
    close();
    this.setInputAreaFocus();
  };
  this._rejectedAlert = { close, atPrompt: false };
  // 「正在改用 X 登入…」會疊在這個框的標題上。
  this.view.hideListHint();
  renderInto(container, <MantineRoot><AccountRejectedAlert
    user={user} back={back} onReconnect={onReconnect} onClose={onClose} /></MantineRoot>);
};

// 使用者自己打帳號登入了（輸入代號那一行不見了）⇒ 收掉「登不進去」。那一行可能比說明晚一點才到，先看到過才算。
App.prototype._settleRejectedAlert = function() {
  const alert = this._rejectedAlert;
  if (!alert) return;
  if (this.autoLogin.atAccountPrompt()) alert.atPrompt = true;
  else if (alert.atPrompt) alert.close();
};

// 斷線提示框的「先寫文章」（js/compose_page.js，沒連線也能寫）；功能關著就沒有這顆鈕。
function composeOpener(app) {
  const compose = app.composePage;
  return compose?.available() ? () => compose.open() : undefined;
}

// 連線失敗提示的「是，開啟 Proxy 並重連」：與設定頁同一條持久化管線
//（localStorage → 雲端同步 → onValuesPrefChange），然後直接連 proxy，不必重新整理。
App.prototype.enableProxyAndReconnect = function() {
  var values = { ...readValuesWithDefault(), useProxy: true };
  writeValues(values);
  prefSync.savePrefs(values);
  this.onValuesPrefChange(values);
  this.connect(proxySiteFromPrefs(values));
};

// 連線失敗提示的「改用 SSH／改用 WebSocket」（docs/ssh.md「失敗提示」）：記住新協議並立即重連。
// 網頁：寫回**本機** pref（connectionProtocol 在 LOCAL_ONLY_PREF_KEYS，不同步、不進備份）；
// APK：bridge 'setProtocol' 寫原生設定，回新的本機 proxy 站台。
App.prototype.switchProtocolAndReconnect = function(protocol) {
  if (isAndroidApp()) {
    return androidSetProtocol(protocol).then(site => {
      this.connect(site || this.connectedUrl.url);
    });
  }
  var values = { ...readValuesWithDefault(), connectionProtocol: protocol };
  writeValues(values);
  this.onValuesPrefChange(values);
  this.connect(bootSite(values, ''));
  return Promise.resolve();
};

App.prototype.sendData = function(str) {
  if (this.connectState == 1)
    wire.sendText(WIRE_SOURCE.APP_TEXT, this.conn, str);
};

// 機器狀態機的 byte 出口（第五條機器路徑，2026-09-20）。消費者：好讀（自動翻頁／gap 自癒／
// 整頁重繪）、說明選單補頁的 PgDn／收尾 Home、agent collectNative 的 PgDn
// （tests/unit/view_send_callers.test.js）。
//
// **為什麼不能沿用 `view._send`**：那是真鍵盤／IME 的出口，78c276a 起在它上面掛了
// 一道**使用者按鍵**的 fail-closed cursor-sync 守門（`adoptUserBytes`，推導見
// `list_user_bytes.js` 檔頭）。好讀是機器狀態機，它的 PageDown 經過那道守門時會被
// 列表 session 當成使用者按鍵：文章落地那一瞬間 owner 還是 article-list、state 還是
// `opening` ⇒ 判 SWALLOW ⇒ **零 byte 上線**，好讀卻已經記下「送出去了」 ⇒ 只剩
// 620ms 的 watchdog 能救 ⇒ 每篇文章開頭固定卡 0.5 秒＋閃一次假的
// 「開啟文章中，請稍候…」。完整推導見
// `docs/easy-reading.md`「送鍵閘門」。機器 byte 去跑 cursor-sync 腿本身也毫無意義。
//
// 走 `conn.send`（機器變體）而非 `sendUserKey`：界線是**送出入口**不是位元組內容
// （2026-09-17 的先例，見 `vtkbd_send_state.js` 檔頭）。對好讀送的那幾個跳脫序列
// （`\x1b[6~`／`\x1b[1~`／`\x1b[4~`／方向鍵）兩個模式逐位元相同；對 `:N\r`（gap
// 自癒跳行）機器模式會多補一個 ESC 化解懸空態 —— 那才是正確行為，否則 `:` 被
// server 的 vtkbd 吃成 esc_arg，跳行靜默失效。
//
// **回傳值是合約**：true ＝ bytes 真的上線。呼叫端（`easy_reading._maybeSendPageDown`）
// 靠它決定要不要寫交易狀態 —— 「送不出去」必須是可觀測的事實，不是靜默丟棄。
// `conn.isConnected` 一定要看：`Websocket.send` 對已關閉的 socket 會 throw
// InvalidStateError，而這裡的呼叫點都在 settle／notify handler 裡（throw 會炸斷整條
// 渲染路徑）。形狀與 CommandQueue 的 send 一致。
App.prototype.sendMachineBytes = function(bytes) {
  if (!bytes) return false;
  if (!this.conn || !this.conn.isConnected) return false;
  wire.sendBytes(WIRE_SOURCE.MACHINE, this.conn, bytes);
  return true;
};

App.prototype.cancelMbTimer = function() {
  if (this.mbTimer) {
    this.mbTimer.cancel();
    this.mbTimer = null;
  }
};

App.prototype.setMbTimer = function() {
  this.cancelMbTimer();
  var _this = this;
  this.mbTimer = setTimer(false, function() {
    _this.mbTimer.cancel();
    _this.mbTimer = null;
    _this.CmdHandler.setAttribute('SkipMouseClick', '0');
  }, 100);
};

App.prototype.cancelDblclickTimer = function() {
  if (this.dblclickTimer) {
    this.dblclickTimer.cancel();
    this.dblclickTimer = null;
  }
};

App.prototype.setDblclickTimer = function() {
  this.cancelDblclickTimer();
  var _this = this;
  this.dblclickTimer = setTimer(false, function() {
    _this.dblclickTimer.cancel();
    _this.dblclickTimer = null;
  }, 350);
};

// `#t` 的**唯一** focus 漏斗。preventScroll 是防禦性的第二道鎖：#t 平時停在
// left:-10000px，只要哪天它變成某個捲動容器的子孫，focus() 的自動 scrollIntoView
// 就會把那個容器捲飛（見 index.html 的註解）。目前 #t 掛在 #BBSWindow 底下、
// 結構上不會發生，但這行成本是零。
App.prototype.setInputAreaFocus = function() {
  if (this.modalShown)
    return;
  // 手機切出去的期間不放回焦點，不然回來時系統會自己叫出鍵盤（keyboard_on_return.js）。
  if (this._focusSettling || (this.mobile && document.hidden) || (this._focusParked && !document.hasFocus()))
    return;
  //this.DocInputArea.disabled="";
  this.inputArea.focus({ preventScroll: true });
};

// 手機模式的唯一推導點：重算 this.mobile，把結果套到 DOM（body class、#t 的
// inputmode），有變化才通知訂閱者（按鍵列）。入口：建構子、matchMedia change、
// onWindowResize、pref mobileLayout。
App.prototype.applyMobileLayout = function() {
  var mq = function(q) {
    return typeof window.matchMedia === 'function' && window.matchMedia(q).matches;
  };
  var mobile = isMobileEnv({
    mode: this.mobileLayoutMode,
    coarse: mq('(pointer: coarse)'),
    hoverNone: mq('(hover: none)'),
    width: window.innerWidth,
    height: window.innerHeight
  });
  var changed = mobile !== this.mobile;
  this.mobile = mobile;
  if (!mobile) {
    this.softKeyboard = false;
    this._keyboardAway = false;
    this.mobileSelectMode = false;
    this.mobileCtrlArmed = false;
    this._keysPanelInset = 0;
  }
  document.body.classList.toggle('mobile-layout', mobile);
  document.body.classList.toggle('mobileSelectMode', mobile && this.mobileSelectMode);
  this._applyInputMode();
  if (!changed) return;
  // 尺寸規則換了一套（手機無視 termSizeMode）。_termSizeValues 未定義＝prefs 還沒
  // 載入（建構子階段），等 onValuesPrefChange 自己套。
  if (this._termSizeValues !== undefined) this.applyTermSize();
  this._onVisualViewport();
  this._emitMobileState();
  this._refreshScreenContext();
};

App.prototype._emitMobileState = function() {
  var mobile = this.mobile;
  var kb = this.softKeyboard;
  var sel = this.mobileSelectMode;
  var ctrl = this.mobileCtrlArmed;
  this._mobileListeners.forEach(function(fn) { fn(mobile, kb, sel, ctrl); });
};

// 黏滯 Ctrl 的唯一寫入點（按鍵面板的 Ctrl 鍵、term_view 消費後解除）。回傳新狀態。
App.prototype.setMobileCtrlArmed = function(on) {
  var next = !!on && this.mobile;
  if (next === this.mobileCtrlArmed) return next;
  this.mobileCtrlArmed = next;
  this._emitMobileState();
  return next;
};

// 底部工具列的按鍵面板高度（展開＝面板高，收合＝0）。併進終端機的底部 inset：
// 面板蓋住的那段不排終端機，放不下就底對齊（PTT 的輸入列在底列，見 term_size）。
App.prototype.setMobileKeysPanelInset = function(px) {
  var v = this.mobile && px > 0 ? Math.round(px) : 0;
  if (v === this._keysPanelInset) return;
  this._keysPanelInset = v;
  this._onVisualViewport();
};

// 我們自己的手機 UI 剛被按（底部導覽、按鍵面板、選單大按鈕、列表卡片）。接著
// BUSY_ACTION_WINDOW_MS 內真的送出 byte 才進入等待（mobile_busy.js）。
App.prototype.noteUserAction = function() {
  if (this.mobile) this._busyEvent({ type: 'action' });
};

// 進度條狀態的唯一寫入點。計時器只在進入 pending 時排（顯示延遲、逾時各一個）。
App.prototype._busyEvent = function(ev) {
  if (!this._busyListeners) return; // 測試以 Object.create 造的 App
  var now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  var prev = this._busy;
  var next = busyNext(prev, Object.assign({ t: now }, ev));
  this._busy = next;
  if (next.phase === 'pending' && prev.phase !== 'pending') {
    var self = this;
    setTimeout(function() { self._busyEvent({ type: 'tick' }); }, BUSY_SHOW_DELAY_MS);
    setTimeout(function() { self._busyEvent({ type: 'tick' }); }, BUSY_TIMEOUT_MS);
  }
  var shown = isBusyShown(next);
  if (shown !== isBusyShown(prev))
    this._busyListeners.forEach(function(fn) { fn(shown); });
};

// App Bar 訂閱進度條顯示與否 fn(shown)；回傳取消訂閱。
App.prototype.onBusyChange = function(fn) {
  this._busyListeners.add(fn);
  fn(isBusyShown(this._busy));
  return () => this._busyListeners.delete(fn);
};

// 手機 bottom sheet（components/MobileSheet）開著時登記自己的關閉函式；回傳取消登記。
// 系統返回（history_back_guard）先問 dismissTopSheet：有 sheet 開著就收最上面那個、
// 回 true（這一次返回被 sheet 用掉，不送 ←）。Android 原生 App 的返回語意。
App.prototype.registerSheetDismiss = function(fn) {
  if (!this._sheetDismissers) this._sheetDismissers = [];
  var list = this._sheetDismissers;
  list.push(fn);
  return function() {
    var i = list.lastIndexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };
};

App.prototype.dismissTopSheet = function() {
  var list = this._sheetDismissers;
  if (!list || !list.length) return false;
  var fn = list[list.length - 1];
  try {
    fn();
  } catch (e) {
    // 關閉函式出錯也算用掉這次返回：不能讓返回落到送 ← 去動 PTT 畫面。
  }
  return true;
};

// 工具列訂閱「這個畫面能做什麼」fn(context)；回傳取消訂閱。訂閱當下先回一次現值。
App.prototype.onScreenContextChange = function(fn) {
  this._screenContextListeners.add(fn);
  // 訂閱前沒人算過（_refreshScreenContext 沒訂閱者時跳過）⇒ 先算一次現值。
  if (this.mobile) this._screenContext = mobileToolbarContext(this);
  fn(this._screenContext);
  return () => this._screenContextListeners.delete(fn);
};

// 只在手機模式算（桌機沒有工具列，不白掃 24 列）。有變才通知。
App.prototype._refreshScreenContext = function() {
  // 沒人訂閱（測試以 Object.create 造的 App、工具列還沒 mount）就不必算。
  if (!this._screenContextListeners || !this._screenContextListeners.size) return;
  this._setScreenContext(this.mobile ? mobileToolbarContext(this) : EMPTY_TOOLBAR_CONTEXT);
};

App.prototype._setScreenContext = function(next) {
  if (!this._screenContextListeners) return;
  if (sameToolbarContext(next, this._screenContext)) return;
  if (!sameAppBar(next.appBar, this._screenContext.appBar)) this.debugRecorder?.log('appBar', next.appBar);
  this._screenContext = next;
  this._screenContextListeners.forEach(function(fn) { fn(next); });
};

App.prototype._applyInputMode = function() {
  var mode = inputModeFor({ mobile: this.mobile, softKeyboard: this.softKeyboard });
  if (mode) this.inputArea.setAttribute('inputmode', mode);
  else this.inputArea.removeAttribute('inputmode');
};

// 按鍵列訂閱手機狀態 fn(mobile, softKeyboard, selectMode)；回傳取消訂閱。
App.prototype.onMobileChange = function(fn) {
  this._mobileListeners.add(fn);
  return () => this._mobileListeners.delete(fn);
};

// 按鍵列的「選取模式」開關（docs/mobile.md「選取模式」）。只在手機上有意義；
// 消費端是 ContextMenu 的 contextmenu handler（開＝觸控長按放行原生選取）與 CSS
// body.mobileSelectMode。回傳新狀態。
App.prototype.setMobileSelectMode = function(on) {
  var next = !!on && this.mobile;
  if (next === this.mobileSelectMode) return next;
  this.mobileSelectMode = next;
  document.body.classList.toggle('mobileSelectMode', next);
  // 關掉時把殘留的原生選取收掉，免得選取把手留在畫面上跟下一次長按選單打架。
  if (!next && window.getSelection) window.getSelection().removeAllRanges();
  this._emitMobileState();
  return next;
};

// 按鍵列的鍵盤鈕。**必須在使用者手勢（click handler）裡同步呼叫**：瀏覽器只在
// user activation 內才肯因 focus 叫出軟鍵盤。inputmode 對已經有焦點的欄位不會
// 即時生效（鍵盤不會自己彈出／收起），所以切換後 blur→focus 讓瀏覽器重新判斷。
// 回傳新狀態。
App.prototype.toggleSoftKeyboard = function() {
  if (!this.mobile || this.modalShown) return this.softKeyboard;
  if (this._keyboardAway) this.settleKeyboard();
  this.softKeyboard = !this.softKeyboard;
  this._keyboardSeen = false;
  this._applyInputMode();
  this.inputArea.blur();
  this.inputArea.focus({ preventScroll: true });
  this._onVisualViewport();
  this.debugRecorder?.log('keyboard', keyboardSample(this, 'toggle'));
  return this.softKeyboard;
};

// 鍵盤不在了 ⇒ 狀態歸零、通知按鍵列。
App.prototype.dropSoftKeyboard = function() {
  this._keyboardSeen = false;
  this._keyboardAway = false;
  this.softKeyboard = false;
  this._applyInputMode();
  this._emitMobileState();
};

// 鍵盤開著但不是鍵盤鈕叫的，而且收不掉（keyboard_on_return.js）⇒ 狀態跟上畫面。
App.prototype.adoptSoftKeyboard = function() {
  this.softKeyboard = true;
  this._applyInputMode();
  this._emitMobileState();
  this._onVisualViewport();
};

// 鍵盤開著時切出去、回來之後：照鍵盤現在在不在結算（keyboard_on_return.js）。
App.prototype.settleKeyboard = function() {
  this._keyboardAway = false;
  this._onVisualViewport();
};

// visualViewport resize/scroll（建構子掛）。兩件事：
//   1. 鍵盤蓋住的高度 → term_view.setKeyboardInset（終端機排進可視區）＋ CSS 變數
//      --kb-inset（按鍵列是 position:fixed，錨在 layout viewport，不推就被鍵盤蓋住）。
//   2. 鍵盤被**別的方式**收起（Android 返回鍵、點網址列）：看過鍵盤出現、之後又
//      不見了 ⇒ softKeyboard 歸零，否則下次按鍵盤鈕會是「收起」、要按兩下才叫得出來。
//      「看過出現」是必要條件：剛按下鍵盤鈕的那幾幀鍵盤還沒升起，inset 也是 0。
//      切出 App 時鍵盤也會不見，那不是使用者收的（_keyboardAway）⇒ 回來再結算。
App.prototype._onVisualViewport = function() {
  var vv = window.visualViewport;
  var vvFacts = vv ? {
    mobile: this.mobile,
    softKeyboard: this.softKeyboard,
    layoutHeight: document.documentElement.clientHeight,
    vvHeight: vv.height,
    vvOffsetTop: vv.offsetTop,
    vvScale: vv.scale,
    hostInset: androidImeInset()
  } : null;
  // 手機 bottom sheet 的輸入框（搜尋）叫出的鍵盤：只讓浮層讓位（CSS 變數），
  // 終端機幾何不動。見 mobile_layout.overlayKeyboardInset。
  var anyInset = vvFacts ? overlayKeyboardInset(vvFacts) : 0;
  document.documentElement.style.setProperty('--vv-kb-inset', anyInset + 'px');
  if (anyInset !== (this._keyboardInset || 0)) {
    this._keyboardInset = anyInset;
    this.debugRecorder?.log('keyboard', keyboardSample(this, 'inset'));
    // 沒有人要的鍵盤自己出現 ⇒ 收掉（keyboard_on_return.js）。
    this._keyboardOnReturn?.onKeyboardInset();
  }
  // 上面那一步可能改了 softKeyboard（adoptSoftKeyboard）⇒ 之後才算。
  var inset = vvFacts ? keyboardInset({ ...vvFacts, softKeyboard: this.softKeyboard }) : 0;
  if (inset > 0) {
    this._keyboardSeen = true;
  } else if (this._keyboardSeen && this.softKeyboard && !this._keyboardAway) {
    this.dropSoftKeyboard();
  }
  // --kb-inset 只算軟鍵盤（工具列靠它浮在鍵盤上）。終端機的上／下 inset 另加常駐的
  // App Bar、底部工具列、展開中的按鍵面板與 safe-area：終端機只排在它們中間
  // （mobile_layout.mobileChromeInsets → term_size.termLayoutOffsets）。
  document.documentElement.style.setProperty('--kb-inset', inset + 'px');
  var safe = this.mobile ? this._readSafeInsets() : { top: 0, bottom: 0 };
  var chrome = mobileChromeInsets({
    kb: inset,
    keysPanel: this._keysPanelInset || 0,
    safeTop: safe.top,
    safeBottom: safe.bottom
  });
  document.documentElement.style.setProperty('--safe-top', chrome.safeTop + 'px');
  document.documentElement.style.setProperty('--safe-bottom', chrome.safeBottom + 'px');
  if (this.view && this.view.setTopInset)
    this.view.setTopInset(this.mobile ? chrome.top + searchStripPx(this) : 0);
  var bottomInset = this.mobile ? chrome.bottom : inset;
  // 底部浮動提示（term_view 的 flashListHint／讀取中／T2 輸入框）靠它讓開工具列與鍵盤。
  document.documentElement.style.setProperty('--term-bottom-inset', bottomInset + 'px');
  if (this.view && this.view.setKeyboardInset)
    this.view.setKeyboardInset(bottomInset);
};

// 瀏海／手勢列的 safe-area（index.html 的 viewport-fit=cover 才會不是 0）。JS 讀不到
// env()，用一個不可見的探針元素把它變成 padding 再量。Android APK 殼自己對 WebView 做了
// systemBars padding（MainActivity），那裡的 env() 恆為 0 ⇒ 不會重複讓位。
App.prototype._readSafeInsets = function() {
  try {
    var p = this._safeProbe;
    if (!p) {
      p = this._safeProbe = document.createElement('div');
      p.setAttribute('aria-hidden', 'true');
      p.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;' +
        'pointer-events:none;padding-top:env(safe-area-inset-top,0px);' +
        'padding-bottom:env(safe-area-inset-bottom,0px)';
    }
    if (!p.isConnected) document.body.appendChild(p);
    var cs = getComputedStyle(p);
    return {
      top: parseFloat(cs.paddingTop) || 0,
      bottom: parseFloat(cs.paddingBottom) || 0
    };
  } catch (e) {
    return { top: 0, bottom: 0 };
  }
};

// modalShown 是終端機鍵盤／焦點的總閘門（讀取點散在 term_view.js 的 shouldAcceptInput
// ／onInput 與本檔的 setInputAreaFocus／mouse_click／mouse_down／mouse_up／mouse_over
// ／mouse_scroll）。歷史上它是「各處手動兩邊維護的裸布林」，只要任何一條關閉路徑漏掉
// 復位（early-return、或副作用中途 throw），就會變成「畫面上還有對話框、app 卻以為
// 沒有」→ keyup/mouseover/mouseup 永久把焦點搶回隱藏 input #t，整頁只能重整才能打字。
//
// 改為具名來源集合：
//   - 呼叫端只宣告「我這個來源開著／關了」，不直接寫 modalShown，兩個 modal 交錯開關
//     不會互相把對方的旗標關掉。
//   - React 側（components/ContextMenu/index.jsx）由 render state 推導後呼叫本函式，
//     結構上不可能失同步。
//   - 關掉最後一個 modal 時才把焦點還給終端機。
App.prototype.setModalOpen = function(source, open) {
  if (open)
    this._openModals.add(source);
  else
    this._openModals.delete(source);
  var shown = this._openModals.size > 0;
  if (shown === this.modalShown)
    return;
  // oxlint-disable-next-line pttchrome/no-modal-shown-assign -- 唯一寫入點
  this.modalShown = shown;
  if (!shown && typeof performance !== 'undefined')
    this.modalClosedAt = performance.now();
  // 對話框蓋上來時滑鼠已經離開終端機，提示帶留著會變成殘影（mousemove 被 modal
  // gate 擋掉，永遠等不到把它關掉的那一幀）。
  // 這個函式是終端機鍵盤／焦點的總閘門，**任何路徑都不可以 throw**（半途中斷 ⇒
  // 「畫面上有對話框、app 卻以為沒有」，整頁只能重整），故一律防禦性取用。
  if (shown && this.view && this.view.setExitAffordance)
    this.view.setExitAffordance(false);
  if (shown && this.view && this.view.setEdgeHintBand)
    this.view.setEdgeHintBand(null);
  if (!shown)
    this.setInputAreaFocus();
};

// Live 文小幫手的 End 鍵入口（文章裡按 End ＝開始推文實況，js/live_helper.js）：預設 noop，
// 只有面板開著時才由 components/ContextMenu/index.jsx 的 useEffect 注入真的實作。
// 這是刻意的——消費端在 term_view.onKeyDown 的熱路徑上，不能為了「功能沒開」到處加判斷。
// 回 true 代表按鍵已被吃掉，noop 回 undefined ⇒ End 落到原本的行為（好讀捲到底／原生 End）。
App.prototype.onLiveHelperEndKey = noop;

// 攔截推文鍵之後開長推文輸入框的唯一入口。同樣是預設 noop ＋ ContextMenu 的
// useEffect 注入真實作（右鍵選單走的是同一個函式，計算點只有一處）。
//
// **回傳值就是合約**：true ＝ **我接手了這次按鍵**，呼叫端才可以 preventDefault／
// 不送 byte。noop 回 undefined ⇒ 三條攔截入口自動退回原生推文。ContextMenu 還沒
// mount、已 unmount、以及線路上已經有別的序列化操作都落在這個分支——吞掉按鍵又
// 什麼都不做是這個功能最嚴重的失敗模式。
//
// 2026-09 起 true **不等於**「輸入框已經開了」：接手之後先跑一次探路
// （LongPushSession.startPreflight 送一個 X 問 PTT 推不推得了），輸入框或錯誤框要
// 等答案回來才開，中間蓋一層遮罩。線路上仍然只有那一個 X，淨效果與原生按 X 一致
// （使用者本來就是要推文才按的）。詳見 docs/long-push.md「探路（preflight）」。
App.prototype.openLongPushModal = noop;

// 好讀文章底部常駐推文列按 Enter（comment_bar.js）：({ text, type }) → 探路 → 直接送，或
// 退回長推文輸入框讓使用者看一眼。合約同上：noop ＝ ContextMenu 未 mount ⇒ 回 undefined。
App.prototype.openQuickPush = noop;

// 搜尋彈窗（文章列表的 / ? a Z、工具列的各類搜尋）。合約同上：noop ＝ ContextMenu
// 未 mount ⇒ 回 undefined ⇒ 攔截入口不吞鍵，照原生送出。見 article_search.js。
App.prototype.openSearchModal = noop;

// 沒寫看板的 #AID → 看板選擇彈窗（本版跳轉／指定看板，見 aid_board_choice.js）。
// 合約同上：noop ＝ ContextMenu 未 mount ⇒ 照舊遞補目前文章的看板直接跳。
App.prototype.openAidBoardChoice = noop;

// AID 連結點擊。board＝連結自己帶的看板（後綴／轉錄標頭），沒有就先問使用者。
App.prototype.onAidClick = function(aid, board) {
  const current = this.view._articleBoard;
  if (
    needsAidBoardChoice({
      explicitBoard: board,
      navigating: this.aidNavigation.active,
      startedEasyReading: this.buf.startedEasyReading
    }) &&
    this.openAidBoardChoice(aid, current)
  )
    return;
  this.aidNavigation.start(aid, board || current);
};

App.prototype.switchToEasyReadingMode = function(doSwitch) {
  this.debugRecorder?.log('app.switchToEasyReadingMode', { doSwitch: !!doSwitch });
  // 這裡做什麼是純決策（switchModePlan，見 easy_reading.js 的長註解 + unit
  // tests/unit/switch_mode_plan.test.js）。要點：**正在鏡像原生（functionMode，
  // 使用者停在 X 推文／r 回應／編輯器這類 prompt 上）時，只重繪，什麼都不准重置** —
  // 清掉 _functionMode 會讓 ^L 的整頁重繪落進好讀文章分支，而 prompt 幀的游標不在
  // (rows-1, cols-1) ⇒ accumulatePageLines 判 incomplete ⇒ pageLines 空 ⇒ 整頁全黑。
  //
  // NOTE: leavePost 這條路會經 leaveCurrentPost() 重設 per-post 狀態。呼叫端
  // （onPrefSaveImpl，以及 easyReading.exitEasyReading() 的傳遞呼叫）依賴它 —
  // an easy hop to miss when tracing the exit path.
  var plan = switchModePlan({
    doSwitch: !!doSwitch,
    functionMode: !!this.buf.easyReadingFunctionMode,
    pageState: this.buf.pageState
  });
  if (plan.leavePost)
    this.easyReading.leaveCurrentPost();
  if (plan.restoreNativeView) {
    this.view.mainContainer.style.paddingBottom = '';
    this.view.lastRowIndex = 22;
    this.view.lastRowDiv.style.display = '';
  }
  // clear the deep cloned copy of lines
  if (plan.clearPageLines)
    this.buf.pageLines = [];
  if (plan.cursorNudge) this.sendMachineBytes('\x1b[D\x1b[C');
  // request the full screen.
  // **走 sendMachineBytes，不是 view._send**（2026-09-20）：這兩個都是**程式**要求的
  // 重繪，不是使用者按的鍵。留在使用者出口的後果是列表好讀（renderMode 'buffer'、
  // state 'active'）下 `decideUserBytes` 判 ADOPT ⇒ `_beginPassthroughBytes('\x0c')`
  // ⇒ `_enterFunctionMode()` ⇒ **關掉設定頁就被踢到原生鏡像**（連 cache 一起丟，
  // 不變量 15）＋閃一次「已切至原生操作」。而這條路是無條件的：`pref_save.js` 每次
  // 關框都呼 switchToEasyReadingMode。同根因的另一半見 easy_reading._send 與
  // `App.sendMachineBytes` 的註解。
  //
  // 它自己帶 `if (!this.conn || !this.conn.isConnected) return false`，所以原本
  // 「不可直接 this.view.conn.send —— 連線從未成功時 view.conn 是 undefined、
  // 直接 deref 會 TypeError 把關設定頁整條路徑炸斷」那道保護沒有變弱。
  // 回歸守護：tests/e2e/offline/connect_failure.offline.spec.js。
  this.sendMachineBytes(unescapeStr('^L'));
};

// 剪貼簿寫入**一定要自己接住失敗**：document 沒有焦點、非 secure context、
// 權限被拒時 writeText 會 reject NotAllowedError，navigator.clipboard 本身在非
// secure context 更是根本不存在（裸 deref ＝同步 TypeError，會把呼叫端整條路徑
// 炸斷，長推文取消收尾 long_push_session#_finish 就走這條）。
// 沒接住的 rejection 除了讓真實使用者 console 冒紅字，還會被 Vite HMR client 轉發
// 回 dev server（vite:forward-console）→ 離線 e2e 的 stub WebSocket 把那段 JSON
// 記成「app 送出的 bytes」→ 讀 __sent 的 spec 偶發紅。
// 回歸守護：tests/unit/copy_clipboard_reject.test.js。
App.prototype.doCopy = function(str) {
  try {
    var clip = navigator.clipboard;
    if (!clip || !clip.writeText) return Promise.resolve(false);
    return Promise.resolve(clip.writeText(normalizeCopyText(str))).then(
      function() { return true; },
      function() { return false; }
    );
  } catch (e) {
    return Promise.resolve(false);
  }
};

App.prototype.doCopyAnsi = function() {
  if (!this.lastSelection)
    return;

  var selection = this.lastSelection;
  // 選取的 row 是 DOM 的 data-row ＝「這一幀交給 <Screen> 的 lines index」，所以
  // 反查內容只能用同一份（term_view._renderScreenLines 記下的那份），不能用
  // buf.lines —— 列表好讀畫的是自己組的虛擬視窗，列數與內容都與 server 真實
  // 24 列不對應（超出 24 的列在 getText 裡直接 TypeError）。null＝還沒 render 過，
  // getText 自己會退回 buf.lines。守護：tests/unit/list_copy_ansi.test.js。
  var pageLines = (this.view && this.view._renderedLines) || null;

  var ansiText = '';
  if (selection.start.row == selection.end.row) {
    ansiText += this.buf.getText(selection.start.row, selection.start.col, selection.end.col, true, true, false, pageLines);
  } else {
    // 選取的 col 是 countCol 的「之前有幾格」、getText 的 colEnd 不含端點：非最後一列
    // 取到 cols（含第 80 欄）；最後一列只到 end.col，end.col 0（選到下一列開頭）＝那一列
    // 一格都沒選（getText 會把 colEnd 0 當成整列）。
    for (var i = selection.start.row; i <= selection.end.row; ++i) {
      var scol = 0;
      var ecol = this.buf.cols;
      if (i == selection.start.row) {
        scol = selection.start.col;
      } else if (i == selection.end.row) {
        ecol = selection.end.col;
      }
      if (i == selection.end.row && ecol <= 0) break;
      ansiText += this.buf.getText(i, scol, ecol, true, true, false, pageLines);
      if (i != selection.end.row ) {
        ansiText += '\r';
      }
    }
  }

  this.doCopy(ansiText);
};

App.prototype.doPaste = function() {
  if (navigator.clipboard && navigator.clipboard.readText) {
    navigator.clipboard.readText().then(
      (text) => this.onPasteDone(text),
      () => this.showPasteUnimplemented());
  } else {
    this.showPasteUnimplemented();
  }
};

App.prototype.showPasteUnimplemented = function() {
  const container = document.getElementById('reactAlert')
  const onDismiss = () => {
    unmountFrom(container)
    this.setModalOpen('pasteAlert', false);
  }
  // PasteShortcutAlert 本身即 Mantine Modal（backdrop + ESC 由 Mantine 提供）；
  // × / 按鈕 / onClose 皆走 onDismiss → unmount 容器。
  renderInto(
    container,
    <MantineRoot>
      <PasteShortcutAlert opened onClose={onDismiss} />
    </MantineRoot>
  )
  this.setModalOpen('pasteAlert', true);
};

// Single funnel for every paste route (DOM paste on #t, Ctrl-Shift-V, context
// menu, middle click) — so both easy-reading modes only have to be taught here.
// 回 false ＝ 一個 byte 都沒送（序列在途、已斷線）；手上有使用者內容的呼叫端（編輯器輸入框、
// 圖片上傳）靠它決定要不要留著內容。
App.prototype.onPasteDone = function(content) {
  // 序列化操作（AID 跳文／長推文）在途：貼上的 bytes 會插進程式化的鍵序列中間。
  // **排在 listSession.onPaste 之前**——那條會把內容排進同一條 CommandQueue。
  // 這裡不是重複 onTextInput 的守門：這個漏斗有三個呼叫端（onDOMPaste、doPaste、
  // image_upload_controller），而列表好讀接手那條根本走不到 view.onTextInput。
  const busyHint = serializedOpHint(this);
  if (busyHint) {
    if (this.view.flashListHint)
      this.view.flashListHint(busyHint);
    return false;
  }
  if (disconnectedNow(this)) return false;

  // List easy reading owns the wire while it renders the buffer: a raw convSend
  // would race its serialized commands AND land on a screen the user can't see.
  // onPaste returns false when it isn't engaged (native mirror / idle).
  this.noteListNativeInput(); // 原生鏡像下 activeListSession() 回 null，見該函式
  const pasteOwner = this.activeListSession();
  if (pasteOwner && pasteOwner.onPaste(content))
    return true;

  // Article easy reading: the same blind spot in miniature. _onKeyDown enters
  // functionMode for any single character it doesn't handle, precisely so the
  // prompt PTT opens (#, /, ;, :, s…) is mirrored live — but a paste isn't a
  // keypress, so it never tripped that rule and the prompt stayed hidden behind
  // the accumulated long page. Mirror natively before the text goes out.
  // (_enterFunctionMode is a no-op when already in it.)
  if (this.view.useEasyReadingMode && this.buf.startedEasyReading)
    this.easyReading._enterFunctionMode();

  this.view.onTextInput(content, true);
  return true;
};

// 點畫面上功能鍵按鈕的**唯一**漏斗。形狀比照 onPasteDone —— 那是這個 app 已經
// 解過同一題（「一個非鍵盤的輸入要怎麼進到兩種好讀模式」）的地方。
//
// **必須自己守門**：<a> 上的 click listener 是元素層，永遠比掛在 window 的
// App.mouse_click 先跑 ⇒ 那邊的三道守門（modalShown / aidNavigation.active /
// 上傳浮層）攔不到它（aidLink 也是靠 aid_navigation 自己的 `if (this.active) return;`
// 自保，這裡比照）。見 docs/mouse.md 的點擊優先權表。
App.prototype.onFunctionKey = function(bytes, label) {
  if (!bytes) return;
  if (this.modalShown) return;
  // 序列化操作（AID 跳文／長推文）在途：整條序列在程式化按 PTT 的鍵，插一個進去
  // 就會打亂 X → 型別 → 內容 的配對（長推文的進度遮罩本身也會讓 modalShown 擋住，
  // 這裡是同一條件的自保）。條件與提示文字四條入口共用，見 serialized_op_gate.js。
  const busyHint = serializedOpHint(this);
  if (busyHint) {
    if (this.view.flashListHint)
      this.view.flashListHint(busyHint);
    return;
  }
  // 底列的「(X%)推文」按鈕：與鍵盤 X 同一個判準，改開長推文輸入框。
  // 使用者以為「攔了鍵盤就會一起攔到」，但這條路根本不經過 term_view.onKeyDown
  // （元素 onClick → 這裡 → view._send），兩條必須各攔一次。
  // tokenizeKeyGroup 把 (X%)推文 拆成兩顆按鈕，所以 '%' 那顆也要攔（isPushKey）。
  // 排在 functionKeyClickPlan 之前：那條會 _enterFunctionMode()，理由同 term_view
  // 的攔截點（LongPushSession.start 的 ORDER INVARIANT）。
  // 沒開成 modal 就什麼都不做，往下照原本的路送出去。
  if (isPushKey(bytes)) {
    const pushFacts = pushGateFacts(this);
    if (pushFacts && shouldInterceptPushKey({
          key: bytes, prefs: readEffectivePrefs(),
          pageState: pushFacts.pageState, lastRowText: pushFacts.lastRowText,
          cursorOnInputField: pushFacts.cursorOnInputField,
          pagerFromEssence: pushFacts.pagerFromEssence
        }) && this.openLongPushModal()) return;
  }
  // 列表好讀：封閉互動（v5）。回 true ＝它接手了，不可以再送一次。
  this.noteListNativeInput(); // 同上：點功能鍵也是使用者送 byte
  const fnOwner = this.activeListSession();
  if (fnOwner && fnOwner.onFunctionKey(bytes)) return;

  const plan = functionKeyClickPlan({
    bytes: bytes,
    mode:
      isEasyReadingLive(this.easyReading)
        ? 'live-easy'
        : this.view.useEasyReadingMode && this.buf.startedEasyReading
          ? 'article-easy'
          : 'native'
  });
  // 送 byte **之前**先進原生鏡像：PTT 會開 prompt（(y)回應 / (X)推文 / (h)說明），
  // 但好讀的累積長頁原封不動 ⇒ 使用者看不到輸入框。docs/easy-reading.md 的
  // 「貼上驅動」「IME 驅動」補過同一個洞兩次，這是第三個入口。
  // （_enterFunctionMode 已在鏡像中時是 no-op。）
  if (plan.enterFunctionMode) this.easyReading._enterFunctionMode();
  // `←` 走與鍵盤 ArrowLeft 完全同一條路，離開文章時才不會閃一下原生 24 列。
  if (plan.stopEasyReading) this.easyReading.stopEasyReading();
  if (!plan.send) return;
  // **刻意不用 easyReading._send**：它 _wireBusy() 時直接**丟棄**（那是給狀態機
  // 自己送的鍵設計的，丟了只是少翻一頁）。使用者按下去的按鈕被靜默吞掉是 bug，
  // 所以在這裡自己判同一組條件並**給提示**。
  if (this.commandQueue && this.commandQueue.inFlightKind) {
    if (this.view.flashListHint)
      this.view.flashListHint('指令處理中，請稍候…');
    return;
  }
  // view._send 內含 `if (this.conn)`（view.conn 只在 onConnect 被設）。
  // **不用 _convSend**（會做 u2b 轉碼，對 [D 這種控制序列無意義），
  // **不用 setBBSCmd**（那是翻頁語意的分派器），**絕不用 this.view.conn.send**。
  this.view._send(bytes);
};

// Debug 模式開關（pref enableRecordButton）。關閉時若仍在錄製：
// 先停止並下載（不丟資料），再讓「⋯」裡的錄製鈕消失。
App.prototype.setDebugMode = function(enabled) {
  const on = !!enabled;
  if (!on && stopDebugRecording(this)) this._notifyDebugRecordDownloaded();
  if (this.debugMode === on) return;
  this.debugMode = on;
  this.view.debugRecordButton = on;
  this.view.redraw(true);
};

// 背景錄製開關（pref enableBgRecord）。關掉＝丟掉緩衝；手動錄製中不受影響
//（手動停止時看 this.bgDebugRecord 決定要不要補開背景錄製）。
App.prototype.setBackgroundRecording = function(enabled) {
  const on = !!enabled;
  if (this.bgDebugRecord === on) return;
  this.bgDebugRecord = on;
  if (on) startBackgroundRecording(this);
  else stopBackgroundRecording(this);
  this.view.debugSaveButton = on;
  this.view.redraw(true);
};

// 「存下最近 3 分鐘」（「⋯」裡的鈕、指令面板）。回傳是否真的下載了。
App.prototype.saveBackgroundRecording = function() {
  const downloaded = saveBackgroundRecording(this);
  if (downloaded) this._notifyDebugRecordDownloaded();
  this.setInputAreaFocus();
  return downloaded;
};

// 指令面板列不列「存下最近 3 分鐘」：背景錄製開著、而且不是手動錄製中。
App.prototype.canSaveBackgroundRecording = function() {
  return this.bgDebugRecord && !isDebugRecording(this);
};

// 錄製鈕的點擊：開始／停止（停止＝下載錄製檔）。回傳切換後是否在錄。
App.prototype.toggleDebugRecording = function() {
  const result = toggleDebugRecording(this);
  if (result.downloaded) this._notifyDebugRecordDownloaded();
  // 焦點還給終端機隱藏輸入框，避免按鈕吃掉鍵盤。
  this.setInputAreaFocus();
  return result.recording;
};

// 「已下載錄製檔」提示（React 週邊 UI：components/DebugRecordNotice）的訂閱入口。
App.prototype.onDebugRecordDownloaded = function(fn) {
  this._debugRecordDownloadedListeners.add(fn);
  return () => this._debugRecordDownloadedListeners.delete(fn);
};

App.prototype._notifyDebugRecordDownloaded = function() {
  this._debugRecordDownloadedListeners.forEach((fn) => fn());
};

// 開燈鈕送 `\` → 數字期間的線路使用權（wire_lease）。
const LIGHTS_PREF_FLAG = 'lightsPrefInFlight';
const LIGHTS_PREF_HINT = '切換顯示模式中，請稍候…';

// 「開燈」按鈕的軌 B：替使用者切 pmore 的色彩顯示模式（bpref.rawmode）。
//
// 為什麼非切不可：PTT server 在送出畫面之前就把「前景色==背景色」的**半形**格換成
// 空白了（pfterm.c 的 PFTERM_DISABLE_HIDDEN_MESSAGE），那些字**根本沒到瀏覽器**，
// 本地怎麼改 CSS 都救不回來。唯一的路是讓 server 用不上色的模式重送一次。
//
// **必須序列化成兩步，不可以把 `\3` 兩個 byte 一次送出**：pttbbs 的 typeahead 會把
// 中間那一幀吞掉（docs/pttbbs-screen-protocol.md §2），而 `3` 若落回文章按鍵是
// pmore 的「跳至第 3 頁」，會把使用者彈到別的地方。所以第一步用 CommandQueue 送
// `\` 並以**畫面內容**（選項列出現）判定完成，確定進了設定頁才送數字鍵。
//
// 第二步刻意**不**再排一條 queue 命令：EasyReading 的 screenSettled listener 註冊在
// listSession（＝驅動 queue.onSettle 的那個）之前，所以「文章回來」那一幀
// _evalFunctionModeExit 會比 queue.onDone 先跑；此時若還有命令在飛，
// easy_reading._send 的 _wireBusy 閘門會把 reenterFromTop 的 Home 直接丟掉
// （整篇重讀就失效了）。cmd1.onDone 執行時 queue 已 _finish()，線路是空的。
App.prototype.onLightsRawMode = function(mode) {
  const key = rawModeKey(mode);
  if (!key) return;
  if (this.modalShown) return;
  const busyHint = serializedOpHint(this);
  if (busyHint) {
    if (this.view.flashListHint) this.view.flashListHint(busyHint);
    return;
  }
  // 開燈鈕浮在畫面上，文章裡按 X（推文型別選單）、`:` 跳行、`/` 搜尋時都還按得到：
  // `\` 會被型別選單（vkey，非數字一律當「推」）收下、或打進輸入欄。本幀事實擋掉。
  if (this.buf && this.buf.isPromptPending && this.buf.isPromptPending()) {
    if (this.view.flashListHint)
      this.view.flashListHint(i18n('lightsOn_promptPending'));
    return;
  }
  if (!this.commandQueue) return;
  if (this.commandQueue.inFlightKind) {
    if (this.view.flashListHint)
      this.view.flashListHint('指令處理中，請稍候…');
    return;
  }
  // 送 byte **之前**先進原生鏡像：設定頁畫在原生 24 列上，好讀的累積長頁卻原封
  // 不動 ⇒ 使用者根本看不到它（同 onFunctionKey / onPasteDone 的既有結論）。
  // _enterFunctionMode 在好讀關著或已在鏡像中時是 no-op。
  if (this.view.useEasyReadingMode && this.buf.startedEasyReading)
    this.easyReading._enterFunctionMode();
  const self = this;
  // 送出 `\` 到送出數字之間佔著線路：這時使用者按任何鍵都會先收掉設定頁，數字就落在文章上
  // （＝跳至第 N 頁）。每個收尾都要放。
  const release = () => endInFlight(this, LIGHTS_PREF_FLAG);
  beginInFlight(this, LIGHTS_PREF_FLAG, LIGHTS_PREF_HINT);
  this.commandQueue.enqueue({
    keys: '\\',
    kind: 'lights-pref',
    expect: function(snapshot, facts) {
      return rawModePrefRowVisible(facts && facts.rowTexts);
    },
    onDone: function() {
      // pmore.c 的 case '1'/'2'/'3' 直選並立即 return —— **不需要 Enter**。
      // **刻意留在真鍵盤出口**（tests/unit/view_send_callers.test.js 的 keep）：使用者在 `\` 之後
      // 多按一下 Esc ⇒ server 停在 VK_ESC。真鍵盤模式不補 ESC，數字被吃成 esc_arg ⇒ 設定頁收掉、
      // 什麼都沒發生；機器模式會補一個 ESC ⇒ 補的 ESC 收掉設定頁（vmsg 任何鍵都收），真的 `3`
      // 落到 pager ＝「跳至第 3 頁」，正是這條流程要避免的。
      self.view._send(key);
      release();
      // 選項列在直選時不會被重畫，parseRawModeFromPrefRow 讀到的仍是切換前的值，
      // 所以程式化切換要自己記下目標（見 easy_reading.js 的 _rawMode 註解）。
      self.easyReading._rawMode = mode;
      if (self.view.flashListHint && mode === MFDISP_RAW_PLAIN)
        self.view.flashListHint(i18n('lightsOn_switchedPlain'), 5000);
    },
    onFlushed: release,
    onFail: function() {
      release();
      // 第一步沒等到設定頁 ⇒ **絕不送數字鍵**（會被當成 pmore 的「跳至第 N 頁」）。
      if (self.view.flashListHint)
        self.view.flashListHint(i18n('lightsOn_switchFailed'), 0, HINT_ERROR);
    }
  });
};

App.prototype.onDOMPaste = function(e) {
  // 剪貼簿裡是圖（截圖直接 Ctrl+V）→ 交給圖片上傳，吃掉這次貼上。沒有圖時
  // 回 false，文字貼上的行為與加這個功能之前完全一樣。
  if (this.imageUpload && this.imageUpload.tryClipboardImage(e))
    return;
  let str = e.clipboardData.getData('text');
  if (str) {
    e.preventDefault();
    this.onPasteDone(str);
  }
};

App.prototype.doSelectAll = function() {
  window.getSelection().selectAllChildren(this.view.mainDisplay);
};

App.prototype.doOpenUrlNewTab = function(a) {
  // ctrlKey opens the anchor in a new tab without stealing focus flow.
  a.dispatchEvent(new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    view: window,
    ctrlKey: true,
  }));
};

// opts.immediate：跳過 resizer 的 500ms debounce 當場重算。只給「終端機剛從
// display:none 變成可見」用（main.jsx 開站）：隱藏時量到的滑鼠座標原點
// （view.firstGridOffset）是 0，debounce 的那半秒內點擊整片偏移。
//
// 手機轉方向（寬度跟上次套用的不同）只等 ROTATE_RESIZE_MS：等的這段時間畫面還是舊的高度，
// 新露出來的那一塊沒有東西可點，手指點下去沒反應。只變高度（鍵盤、網址列）照舊等 500ms。
var RESIZE_MS = 500;
var ROTATE_RESIZE_MS = 150;
App.prototype.onWindowResize = function(opts) {
  this.view.innerBounds = this.getWindowInnerBounds();
  this.applyMobileLayout();

  if (this.resizeTimeout) {
    clearTimeout(this.resizeTimeout);
    this.resizeTimeout = null;
  }
  if (this.resizer && opts && opts.immediate) {
    this.resizer();
  } else if (this.resizer) {
    const start = Date.now();
    const apply = () => {
      // 好讀還在讀這篇 ⇒ 讀完再改（最多等 8 秒），理由見 EasyReading.planTermResize。
      if (this.easyReading && this.easyReading.holdTermResize() && Date.now() - start < 8000) {
        this.resizeTimeout = setTimeout(apply, 200);
        return;
      }
      this.resizeTimeout = null;
      if (this.resizer) {
        this.resizer();
      }
    };
    // 跟「上次套用的寬度」比，不是跟上一個事件比：轉方向會連來好幾個 resize，後面只變高度的不可以把等待拉回 500ms。
    const rotated = this.mobile && this._mobileAppliedWidth > 0 &&
      this._mobileAppliedWidth !== this.view.innerBounds.width;
    this.resizeTimeout = setTimeout(apply, rotated ? ROTATE_RESIZE_MS : RESIZE_MS);
  } else {
    this.view.fontResize();
  }
};

App.prototype.setTermSize = function(cols, rows) {
  if (this.buf.cols == cols && this.buf.rows == rows) {
    return;
  }

  const resume = this.easyReading ? this.easyReading.planTermResize() : null;
  const repaint = !resume && !!this.conn && this.resizeRepaint.wanted();
  this.buf.resize(cols, rows);
  if (this.conn) {
    wire.sendWindowSize(this.conn, cols, rows);
    if (this.easyReading) this.easyReading.noteTermResize();
    if (resume) resume();
    else if (repaint) this.resizeRepaint.ask();
  }
};

// 檢查連線的狀態是 per-connection 的：連上、斷線都歸零。
function resetLineCheck(app) {
  app._keepAliveProbeAt = null;
  app._keepAliveProbeTimeout = KEEP_ALIVE_TIMEOUT_MS;
  app._keepAliveProbeTicks = 0;
  app._lineRecheckAt = null;
  app._wakeDueAt = null;
}

// 防閒置／連線保持（每秒一次，onConnect 的 timerEverySec）。送的是 IAC DO
// TIMING-MARK，在 server 的 telnet 層就被吃掉、不進 vkey ⇒ 插在 AID 跳文／長推文
// 這類序列化操作中間也不會變成按鍵，不需要守門；後面跟的那個鍵由 server_wake.js 守門。決策與半開斷線判定見 keep_alive.js。
App.prototype.antiIdle = function() {
  if (this.connectState != 1 || !this.conn) return;
  var now = Date.now();
  var decision = decideKeepAlive({
    now: now,
    intervalMs: this.antiIdleTime,
    lastSendAt: this.conn.lastSendAt,
    lastRecvAt: this.conn.lastRecvAt,
    unansweredSince: this.conn.unansweredSince,
    recheckAt: this._lineRecheckAt,
    timeoutMs: this._keepAliveProbeTimeout,
    probeTicks: ++this._keepAliveProbeTicks,
    probeAt: this._keepAliveProbeAt
  });
  if (decision.action === 'probe') {
    if (decision.recheck) this._lineRecheckAt = null;
    this._sendLineProbe(decision.recheck ? NETWORK_PROBE_TIMEOUT_MS : KEEP_ALIVE_TIMEOUT_MS);
  } else if (decision.action === 'dead') {
    console.info('pttchrome keep-alive: no response, closing');
    this.debugRecorder?.log('keepAlive.dead', { probeAt: this._keepAliveProbeAt });
    // abort 會同步 dispatch close → onClose（斷線提示、重連入口）。
    this.conn.abort();
  } else if (this._wakeDueAt != null && this._wakeDueAt !== this.conn.lastSendAt) {
    this._wakeDueAt = null; // 之後送過別的鍵 ⇒ PTT 已經醒了
  } else if (this._wakeDueAt != null && wakeKey(this)) {
    this._sendLineProbe(KEEP_ALIVE_TIMEOUT_MS);
  }
};

App.prototype._sendLineProbe = function(timeoutMs) {
  wire.sendKeepAliveProbe(this.conn);
  // 只送這個的話 PTT 會卡到下一個按鍵，水球、實況的新留言全部停住（server_wake.js）。
  const key = wakeKey(this);
  if (key === KEY_REDRAW) noteOwnRedraw(this);
  if (key) this.sendMachineBytes(key);
  this._wakeDueAt = key === null ? this.conn.lastSendAt : null;
  this._keepAliveProbeAt = Date.now();
  this._keepAliveProbeTimeout = timeoutMs;
  this._keepAliveProbeTicks = 0;
  this.debugRecorder?.log('keepAlive.probe', { timeoutMs: timeoutMs });
};

// Android App 換了網路：連著就立刻 probe（只等幾秒），過一會再查一次；已經斷了就看要不要重連。
App.prototype.onNetworkChange = function() {
  this.debugRecorder?.log('network.change');
  this.networkReconnect.noteNetworkChange();
  // 防閒置設 0＝不准自己送檢查封包。
  if (this.connectState != 1 || !this.conn || !(this.antiIdleTime > 0)) return;
  this._sendLineProbe(NETWORK_PROBE_TIMEOUT_MS);
  this._lineRecheckAt = Date.now() + NETWORK_RECHECK_MS;
};

App.prototype.updateTabIcon = function(aStatus) {
  var icon = logoIcon;
  switch (aStatus) {
    case 'connect':
      icon = logoConnectIcon;
      this.setInputAreaFocus();
      break;
    case 'disconnect':
      icon = logoDisconnectIcon;
      break;
    default:
      break;
  }

  var link = document.querySelector("link[rel~='icon']");
  if (!link) {
    link = document.createElement("link");
    link.setAttribute("rel", "icon");
    link.setAttribute("href", icon);
    document.head.appendChild(link);
  } else {
    link.setAttribute("href", icon);
  }
};

// use this method to get better window size in case of page zoom != 100%
App.prototype.getWindowInnerBounds = function() {
  var width = document.documentElement.clientWidth - this.view.bbsViewMargin * 2;
  var height = document.documentElement.clientHeight - this.view.bbsViewMargin * 2;
  var bounds = {
    width: width,
    height: height
  };
  return bounds;
};

App.prototype.getFirstGridOffsets = function() {
  var container = document.querySelector(".main");
  return {
    top: container.offsetTop,
    left: container.offsetLeft
  };
};

// 畫面座標 → 格子座標。**欄的那一半刻意委給 mouse_geometry.colFromClientX**：
// 文章左側的退出提示帶（#exitHintBand）必須與這裡算出來的可點區逐格對齊，兩邊
// 共用同一份實作才不會漂移。（歷史上 term_view 另有一套 convertMN2XYEx 原點公式，
// 多了 +10 與 bbsViewMargin，用錯就差十幾個像素；已刪除，見 mouse_geometry.js 開頭。）
App.prototype.clientToPos = function(cX, cY) {
  // 列的那一半同樣委給 mouse_geometry（2026-09 邊緣翻頁區的提示帶要用垂直幾何，
  // 兩邊共用同一份原點數學，理由同上）。
  var geom = this.gridGeometry();
  var y = cY - gridOriginY(geom);
  var col = colFromClientX(cX, geom);
  var rowH = rowHeight(geom);

  // 列表好讀：body 區是一個捲動視口（整段序列都畫在裡面），所以那一段的列號要
  // 自己算 —— 螢幕 y 落在視口裡的位置，加上視口已經捲掉的距離。捲掉的距離是
  // **內容 px**，而 y 是螢幕 px ⇒ 乘 scaleY 換到同一個座標系。
  // header／footer 不受影響（它們不在視口裡，是 #mainContainer 的直系子層）。
  // header 列數**問 session**，不要自己挑常數：兩種列表的 header 是兩個不同的
  // 常數（LIST_HEADER_ROWS / BRD_HEADER_ROWS，語意不同、刻意各自宣告），而這條
  // 路兩者共用。挑錯的那一個目前不會出錯（兩者同為 3），但「其中一邊改版」時
  // 就是靜默連坐 —— 算出來的 row 會被 BoardListSession.onMouseClick 用**它自己**
  // 的常數反算回 body idx ⇒ 點進錯的看板。
  var listSession = this.activeListSession();
  var listTop = listSession ? this._listScrollTop() : null;
  if (listTop != null) {
    var listHeaderRows = listSession.headerRows();
    // 視口的位置與高度（列）：桌機＝header 下面 rows-4 列；手機卡片＝header／footer
    // 收起、從頂端起整個高（mobile_layout.listViewportGeometry，與 term_view 同源）。
    var vg = listViewportGeometry({
      rows: this.buf.rows, headerRows: listHeaderRows, cards: !!this.view.listCards
    });
    var bodyTop = vg.bodyTopRows * rowH;
    var bodyRows = vg.viewportRows;
    if (y >= bodyTop && y < bodyTop + bodyRows * rowH) {
      // 手機卡片（view.listCards）：一筆佔 LIST_CARD_ROWS 列（固定高，見
      // render/list_card.js）⇒ 同一條算式、除數換成卡片高。
      var itemH = rowH * listRowSpan(!!this.view.listCards);
      var bodyIdx = Math.floor(
        (y - bodyTop + listTop * this.view.scaleY) / itemH
      );
      if (bodyIdx < 0) bodyIdx = 0;
      return { col: col, row: listHeaderRows + bodyIdx };
    }
    // footer：全序列渲染後它的列號 ＝ 這一幀 lines 的最後一個 index。手機卡片的
    // footer 是收起的（點不到），視口以下只剩 .main 的留白。
    if (!this.view.listCards && y >= bodyTop + bodyRows * rowH) {
      var wl = this.view._listWindowLines;
      if (wl && wl.length) return { col: col, row: wl.length - 1 };
    }
  }

  return { col: col, row: rowFromClientY(cY, geom) };
};

// 現在是誰在畫列表畫面：文章列表好讀（listSession）／看板列表平滑捲動
// （boardListSession）／null＝原生。**唯一真相源**——兩者共用 buf.listRenderMode，
// 分派點散在鍵盤、貼上、功能鍵、左鍵、滾輪、捲動事件、render 分支七處，各自推導
// 一次就是遲早漏一處的靜默錯畫（handoff §6.2）。
// 「使用者剛往 PTT 送了 byte」的**無條件**通知（原生鏡像期間 activeListSession()
// 回 null，所以不能走上面那條所有權分派 —— 收不到鍵正是我們要記的那段時間）。
// 兩個 session 各自只記一個時間戳（不變量 N2：只讀不寫、零副作用），供
// 「非導覽操作完成後自動切回好讀」的靜置探針判斷「使用者的手停了沒」。
// 少了它，使用者在原生 prompt 打字打到一半就會被搶畫面。
App.prototype.noteListNativeInput = function() {
  if (this.listSession && this.listSession.noteNativeInput)
    this.listSession.noteNativeInput();
  if (this.boardListSession && this.boardListSession.noteNativeInput)
    this.boardListSession.noteNativeInput();
};

// 列表好讀的線路出口守門（2026-09-19）。`term_view._send` / `_convSend` 在送上線
// **之前**問這一支，回 true ＝已被 session 接手（走 _beginPassthroughBytes 的
// cursor-sync 腿），呼叫端不可以再送。推導見 `list_user_bytes.js` 檔頭。
//
// 放在 App 而不是讓 term_view 直接摸 session：`activeListSession()` 是「現在誰在畫
// 列表」的唯一真相源（它讀 buf.listRenderOwner），term_view 另開一條就是第二份判斷。
App.prototype.adoptUserBytes = function(bytes, opts) {
  var s = this.activeListSession();
  return !!(s && s.adoptUserBytes && s.adoptUserBytes(bytes, opts));
};

App.prototype.activeListSession = function() {
  switch (listRenderOwnerOf(this.buf)) {
    case OWNER_BOARD_LIST:
      return this.boardListSession || null;
    case null:
      return null;
    default:
      return this.listSession || null;
  }
};

// 列表好讀 body 視口目前捲掉的距離（未縮放的內容 px）。null＝不適用（其他畫面）。
// frozen 也要回報：交易期間畫面凍在原地，滑鼠仍然要能算出正確的列號來提示。
App.prototype._listScrollTop = function() {
  var mode = this.buf.listRenderMode;
  if (mode !== 'buffer' && mode !== 'frozen') return null;
  var screen = this.view.componentScreen;
  if (!screen || !screen.getListScrollTop) return null;
  return screen.getListScrollTop() || 0;
};

// 手勢（觸控板水平滑動）與瀏覽器「上一頁」共用的送鍵出口。回傳「有沒有真的送出
// 去」——history_back_guard 用它決定要不要提示離站方式。
//
// 分派本身一律走 view.sendKeyAsUser（合成鍵盤事件 → 既有分派鏈），這裡只負責
// 「現在可不可以送」的守門（純函式 navKeyAllowed，與 history 那條共用）。
App.prototype.sendNavKeyAsUser = function(keyName) {
  if (!navKeyAllowed(this)) return false;
  // 水球訊息視窗、聊天室：← 只在輸入欄裡移游標 ⇒ 返回手勢按了沒反應、出不去。離開是 ^C
  // （chat.c#chat_ui_vgetcb_peek；聊天室會先問一次）。
  if (keyName === 'ArrowLeft' && this.buf.isChatWindowNow && this.buf.isChatWindowNow()) {
    this.view.sendKeyAsUser('c', { ctrlKey: true });
    return true;
  }
  this.view.sendKeyAsUser(keyName);
  return true;
};

// 送不出去時是哪一道擋下（null＝可送）。只給 debug log 用，見 history_back_guard。
App.prototype.navKeyBlockReason = function() {
  return navKeyBlockReason(this);
};

// 各滑鼠入口的生效與否。總開關（buf.useMouseBrowsing）與子開關（view 上的
// mouseLeftClick / mouseEdgePaging / mouseMiddleClick / mouseWheel…）在純函式
// resolveMouseGates 匯總，所以「總開關關掉＝中鍵與滾輪也失效」只有一個真相源。
// 這一幀的畫面是不是「server 的真實 24 列」——只有它成立時，clientToPos 的列號
// 才與 PTT 端的終端機座標對得起來，回報出去才不會點錯格。
//
// 另兩種 render 分支畫的都是我們自己組的虛擬視窗：列表好讀（buffer/frozen）的
// 列號是 buffer 索引不是螢幕列，文章好讀是一整條長頁、列號會被 clamp。
// 見 docs/mouse.md「三種 render 分支各由誰處理」。
App.prototype._serverMouseReportable = function() {
  if (this.buf.listRenderMode !== 'native') return false;
  if (this.view.useEasyReadingMode && this.buf.pageState === PAGE_STATE.READING) return false;
  return true;
};

// 滑鼠送鍵前的序列閘門：鍵盤、輸入法、貼上、功能鍵四條入口共用的 serializedOpHint，
// 滑鼠（左鍵動作、滾輪翻頁、中鍵 ←、回報給 server）也要過。回 true ＝擋下（已閃提示）。
// AID 跳文另有自己更早的那道（含提示字），這裡一併涵蓋其餘的序列化操作。
App.prototype._mouseSendBlocked = function() {
  var busy = serializedOpHint(this);
  if (!busy)
    return false;
  if (this.view && this.view.flashListHint)
    this.view.flashListHint(busy);
  return true;
};

App.prototype.mouseGates = function() {
  return resolveMouseGates({
    useMouseBrowsing: this.buf.useMouseBrowsing,
    mouseLeftClick: this.view.mouseLeftClick,
    mouseEdgePaging: this.view.mouseEdgePaging,
    mouseMiddleClick: this.view.mouseMiddleClick,
    mouseWheel: this.view.mouseWheel,
    mouseWheelSmoothScroll: this.view.mouseWheelSmoothScroll,
    mouseBackNav: this.view.mouseBackNav,
    // 使用者偏好 × 主機宣告的事實，兩個都要真才會把滑鼠讓給 PTT。
    mouseServerReport: this.view.mouseServerReport,
    serverMouse: this.buf.mouseReport.isActive(),
    reflow: this.view.reflow
  });
};

// 餵給 mouse_geometry 的一組幾何（see clientToPos / TermView.setTermFontSize）。
App.prototype.gridGeometry = function() {
  return {
    innerWidth: this.view.innerBounds.width,
    innerHeight: this.view.innerBounds.height,
    chw: this.view.chw,
    chh: this.view.chh,
    cols: this.buf.cols,
    rows: this.buf.rows,
    scaleX: this.view.scaleX,
    scaleY: this.view.scaleY,
    firstGridLeft: this.view.firstGridOffset && this.view.firstGridOffset.left,
    firstGridTop: this.view.firstGridOffset && this.view.firstGridOffset.top
  };
};

// 左鍵在終端機區域點下去要送什麼。動作只有三種（見 mouse_regions.js）：
//   ACT_ENTER        列表／選單：把 server 的真游標移到目標列再 Enter
//   ACT_EXIT_ARTICLE 文章左側帶：左方向鍵離開
//   其餘             **真的什麼都不做**
// 最後一條是重點：改版前的 case 0 也會送左方向鍵，於是在文章裡隨手點一下空白處
// 就跳出文章。
App.prototype.onMouse_click = function (e) {
  if (!this.conn || !this.conn.isConnected)
    return;

  // AID navigation in flight: swallow clicks so a stray mouse-browsing action
  // can't inject keys into the serialized sequence (never silent — banner).
  if (this.aidNavigation.active) {
    e.preventDefault();
    this.view.flashListHint('AID 跳文中，請稍候…');
    return;
  }
  // 其他序列化操作在線上（搜尋兩步、找未讀、設為已讀、長推文…）：同鍵盤四條入口，不送。
  if (this._mouseSendBlocked()) {
    e.preventDefault();
    return;
  }

  // **先取值再交給好讀**：easyReading._onMouseClick 會 stopEasyReading()，那條路徑
  // 一路走到 buf.notify() → clearHighlight() 把 mouseAction 清成 none。改版前這個
  // 順序沒事只是因為舊的 case 0（＝被清掉的狀態）也送左方向鍵，剛好跟離開同義。
  var action = this.buf.mouseAction;
  var targetRow = this.buf.mouseActionRow;

  // 分派順序＝好讀先收狀態機，再由下面的 switch 送真正的按鍵。點擊優先權表在
  // docs/mouse.md，動作本身由純函式決策層 mouse_regions.js 決定（四種動作）。
  this.easyReading._onMouseClick(e);
  if (e.defaultPrevented)
    return;

  switch (action) {
    case ACT_EXIT_ARTICLE:
      // 官方推文實況（more.c#live_run）不認 ←，離開是 q（回文章列表）。
      this.view._send(this.buf.isLiveScreenNow() ? 'q' : '\x1b[D'); //Arrow Left
      break;
    // 列表／選單的左側退出帶。送的 byte 與鍵盤左方向鍵**完全相同**，行為等價，
    // 不需要新語意（list_session._enqueueLeaveKey 用的也是它）。
    // **不可以掉進 default** —— 舊的 mouseCursor 改名 mouseAction 就是為了讓漏改
    // 變成 undefined 而不是靜默走錯 case（見 mouse_regions.js 檔頭）。
    // 註：列表好讀模式**走不到這裡**，它在 mouse_click 就被 buffer/frozen 分支
    // 攔下並交給 listSession.onMouseExitClick（封閉互動，見 docs/mouse.md）。
    case ACT_EXIT:
      this.view._send(LEFT_ARROW);
      break;
    // 邊緣翻頁區（pref mouseEdgePaging）。**一律走 sendNavKeyAsUser**（合成 keydown
    // 走既有分派鏈），絕不直送 byte：同一顆 PageUp 在原生是 [5~、在文章好讀是
    // 捲一頁（easy_reading 的 case）、在列表好讀是 ListSession 的封閉互動交易，
    // 那三套語意早就寫在鍵盤路徑上了。理由與出口見 docs/mouse.md「出口」。
    case ACT_PAGE_UP:
    case ACT_PAGE_DOWN:
    case ACT_HOME:
    case ACT_END:
      this.sendNavKeyAsUser(EDGE_NAV_KEY[action]);
      break;
    case ACT_ENTER:
      this._sendRowEnter(targetRow);
      break;
    default:
      //do nothing
      break;
  }
};

// 原生列表／選單：把 server 的真游標移到 targetRow 再 Enter（ACT_ENTER 與手機主功能表按鈕
// 共用）。targetRow < 0、或看不出真游標在哪一列 ＝什麼都不做。底列是水球時的處理見該函式。
App.prototype._sendRowEnter = function(targetRow) {
  var self = this;
  // 線上使用者名單：點一列＝看他的名片（docs/user-card.md）。聊天照舊用鍵盤 Enter。
  if (targetRow >= 0 && this.userCard?.openFromUserList(targetRow)) return;
  if (targetRow >= 0 && needsCursorSync(this.buf)) {
    syncCursorThenEnter(this, targetRow, function() { self._sendRowEnter(targetRow); });
    return;
  }
  var rowKeys = rowEnterKeys(this.buf, targetRow);
  if (rowKeys)
    this.view._send(rowKeys);
};

// overAnchor ＝指標正壓在一個 <a> 上（連結／AID 連結／功能鍵按鈕）。那些是**元素層**
// 的可點物件，在點擊優先權表上贏過所有滑鼠瀏覽分支（它們的 listener 掛在元素自己
// 身上，比 window 的 mouse_click 早跑）⇒ 邊緣翻頁的提示帶這時必須讓位，否則帶子
// 亮著說「這裡是翻頁」、點下去卻送出那顆功能鍵。指標本身不必特別處理：元素自己的
// CSS cursor 本來就蓋過 BBSWin 的。
// 推文列（[data-pusher]）的可點區（格子空間 {start,end}）；不在推文列上＝null。
// **點擊（mouse_click）與指標（onMouse_move）共用這一支**，兩邊不可能分岔。
// 滑鼠交給 PTT 時一律 null：推文高亮是純裝飾，不該吃掉回報（見 mouse_click）。
// 回傳 { el, range }：el ＝該推文元素（[data-pusher]，點擊端讀它的 id 做高亮）。
App.prototype.pusherHitOf = function(target, clientX, clientY) {
  var gates = this.mouseGates();
  if (gates.serverReport) return null;
  var hit = this._pusherAt(target, clientX, clientY);
  if (!hit) return null;
  var el = hit.el;
  var y = hit.y;
  var num = function(name) {
    var v = el.getAttribute(name);
    return v == null || v === '' ? NaN : Number(v);
  };
  // 合併推文塊每則一行（各自一個 bbsline）⇒ 內容結尾逐行取，見 pusherLineContentEnd。
  // 行號**用 y 找**，不用事件目標：非末行的內容後面沒有補空白字元，點在內容右側的
  // 空白處時目標是外層容器、不是那一行。y 落在任何一行之外（行間的預覽插槽）⇒
  // 不是推文文字 ⇒ null，交回區域決策（退出帶／翻頁）。
  // 每行的範圍是**行盒**（rect 上下各補半個 leading）：inline 行的 rect 只有字高，
  // 推文區塊行距（main.css .commentSpacing 的 line-height）放大的那段 leading 不在
  // rect 裡，不補的話兩行之間會冒出一條翻頁帶。
  var endAttr = el.getAttribute('data-pusher-end');
  var lineIdx = -1;
  if (endAttr && endAttr.indexOf(',') >= 0) {
    var lh = parseFloat(window.getComputedStyle(el).lineHeight);
    var lines = el.querySelectorAll('[data-type="bbsline"]');
    for (var i = 0; i < lines.length; ++i) {
      var r = lines[i].getBoundingClientRect();
      var lead = lh > r.height ? (lh - r.height) / 2 : 0;
      if (y >= r.top - lead && y < r.bottom + lead) { lineIdx = i; break; }
    }
    if (lineIdx < 0) return null;
  }
  var range = pusherClickRange(
    {
      idCol: num('data-pusher-id-col'),
      contentCol: num('data-pusher-col'),
      contentEnd: pusherLineContentEnd(el.getAttribute('data-pusher-end'), lineIdx),
      dateEnd: num('data-pusher-date-end')
    },
    gates.clickRange,
    this.view.mousePushClickStart,
    this.view.mousePushClickEnd
  );
  return { el: el, range: range };
};

// pusherHitOf 的 range 部分（指標端只要區間）。
App.prototype.pusherClickRangeOf = function(target, clientX, clientY) {
  var hit = this.pusherHitOf(target, clientX, clientY);
  return hit ? hit.range : null;
};

// 推文區塊行距的 margin 探測上限（px）。行距是 round(0.55em, 1px)，字級再大也到不了。
var PUSHER_GAP_PROBE_PX = 64;

// 指標底下的推文元素，與判行用的 y → { el, y }；不在推文上＝null。
// 推文區塊之間的行距（main.css .commentSpacing 的 margin-top）不屬於任何推文元素：
// 指標在那裡時事件目標是 #mainContainer 本身。空隙**跟著最近的那一列走**（是推文就
// 是推文、是內文就照內文）⇒ 兩則推文中間不會冒出翻頁帶。
// 只在目標＝容器本身時探：從文字列往外探會把隔壁的推文誤認進來。
// 累積長頁的列住在分塊裡（render/screen_chunk.js）：空隙的事件目標是**塊**，列的
// 「頂層節點」是塊的直系子層 ⇒ 塊與容器一律視為「列與列之間的空白」。
App.prototype._pusherAt = function(target, clientX, clientY) {
  if (!target || !target.closest) return null;
  var el = target.closest('[data-pusher]');
  if (el) return { el: el, y: clientY };
  var container = this.view.mainContainer;
  var isGap = function(h) {
    return h === container || (isScreenChunk(h) && h.parentElement === container);
  };
  if (!container || !isGap(target)) return null;
  var probe = function(y) {
    var h = document.elementFromPoint(clientX, y);
    return isGap(h) ? null : h;
  };
  // 往下找空隙底下那一塊：margin-top 是它的。
  var below = null;
  var d = 1;
  for (; d <= PUSHER_GAP_PROBE_PX; ++d) {
    below = probe(clientY + d);
    if (below) break;
  }
  if (!below || !container.contains(below)) return null;
  var block = below;
  while (!isGap(block.parentElement)) block = block.parentElement;
  var gap = parseFloat(window.getComputedStyle(block).marginTop) || 0;
  // 不在它的 margin 裡（容器 padding 之類的空白）⇒ 不是推文行距。
  if (!(gap > 0) || d > gap + 1) return null;
  // 離上下哪一塊近就歸哪一塊。
  var hitEl, y;
  if (d <= gap - d) {
    hitEl = below;
    y = clientY + d;
  } else {
    y = clientY - (gap - d) - 1;
    hitEl = probe(y);
    if (!hitEl || !container.contains(hitEl)) return null;
  }
  var p = hitEl.closest('[data-pusher]');
  return p ? { el: p, y: y } : null;
};

// target：事件目標（算推文列可點區用，見 pusherClickRangeOf，另吃 cY 判合併塊的行）。
App.prototype.onMouse_move = function(cX, cY, overAnchor, target) {
  var pos = this.clientToPos(cX, cY);
  // 列表好讀模式的畫面是我們自己組的虛擬視窗，term_buf.onMouse_move 那套（可點列
  // 判斷、欄位、該列是否為空）全部依 server 的真實 24 列判斷，套上去只會得到錯的
  // 游標形狀與錯的光棒。改由 view 依視窗內容判斷（見 onListMouseMove）。
  if (this.buf.listRenderMode === 'buffer' || this.buf.listRenderMode === 'frozen') {
    // 第三個參數是**螢幕**列號：pos.row 在 body 區是序列 index（可以到幾千），
    // 邊緣翻頁區的上下半分界必須用螢幕座標算（見 mouse_geometry.rowFromClientY）。
    this.view.onListMouseMove(
      pos.row,
      pos.col,
      rowFromClientY(cY, this.gridGeometry()),
      overAnchor
    );
    return;
  }
  this.buf.onMouse_move(pos.col, pos.row, overAnchor, this.pusherClickRangeOf(target, cX, cY));
};

App.prototype.resetMouseCursor = function() {
  this.buf.BBSWin.style.cursor = 'auto';
  this.buf.mouseAction = ACT_NONE;
  this.buf.mouseActionRow = -1;
  if (this.view.setExitAffordance) this.view.setExitAffordance(false);
  if (this.view.setEdgeHintBand) this.view.setEdgeHintBand(null);
};

App.prototype.onValuesPrefChange = function(values, opts) {
  // 安全模式（全部用原生）在這裡蓋掉增強功能；values 本身照存，關掉就回原設定。
  var applied = effectivePrefs(values);
  for (var name in applied) {
    this.onPrefChange(name, applied[name]);
  }
  // 自己的開關之外，項目還看上傳圖片、指令面板等好幾個設定 ⇒ 整份套完重算一次。
  if (this.desktopToolbar) this.desktopToolbar.refresh();
  // 快速搜尋的清單變了 ⇒ 告訴 App 的選字列。
  if (this.nativeSelectMenu) this.nativeSelectMenu.refresh();

  // Enhanced Add-on: cache the credentials for this session's reconnects, but
  // ONLY when they come from the user editing the settings dialog
  // (setSessionCredential merges, so "only the OTP secret was filled in" is a
  // valid update too).
  //
  // Never on the startup/cloud path: prefs read from localStorage still hold
  // the plaintext until the migration completes, and seeding the cache with
  // them short-circuits _resolveCredential before it ever calls
  // credentials.get() — so the browser store would never be proven and the
  // plaintext would never be cleared.
  if (values.autoLogin && opts && opts.fromPrefModal) {
    this.autoLogin.setSessionCredential(
      values.autoLoginUser,
      values.autoLoginPassword,
      values.autoLoginOtpSecret
    );
  }

  // These prefs have to be processed as a whole. 存起來：手機模式切換時
  // （applyMobileLayout）要用同一組值重套一次。真實呼叫端都傳整份 prefs；只帶
  // 部分 key 的呼叫不動尺寸。
  if (values.termSizeMode === undefined) return;
  this._termSizeValues = {
    termSizeMode: values.termSizeMode,
    termSize: values.termSize,
    fontSize: values.fontSize,
    fontFitWindowWidth: values.fontFitWindowWidth
  };
  this.applyTermSize();
};

// 手機模式的幾何（不 redraw）。surface 由 term_view 這一幀畫的是什麼決定（見
// term_view._frameSurface）：好讀文章長頁＝ 'article'（正常字級＋換行，Phase 3）、
// 列表好讀視窗＝ 'list'（正常字級＋卡片，Phase 4），其餘＝ 'grid'（塞滿縮放）。
// 呼叫端：applyTermSize 的 resizer（沒帶 surface ＝沿用上一幀的，接著 redraw），以及
// term_view._syncMobileSurface（render 前對帳，同一幀接著就畫）。回傳是否真的套用了
// （尺寸未知時不動）。
App.prototype._applyMobileGeometry = function(surface) {
  var view = this.view;
  var s = surface || view._wantSurface || view.mobileSurface || 'grid';
  var b = view.innerBounds;
  var g = mobileTermGeometry({
    width: b.width,
    // 頂部 App Bar 與底部工具列都常駐 ⇒ 列數從兩者中間的高度算，只在進出手機模式
    // 時變（不因按鍵面板／軟鍵盤開關、畫面切換重送 NAWS）。位置由 _onVisualViewport
    // 把兩條 bar 併進 view 的上／下 inset。
    height: mobileRowsHeight(b.height, this._readSafeInsets()),
    dpr: window.devicePixelRatio || 1,
    surface: s,
    fontPx: this.mobileFontPx
  });
  if (!(g.chh > 0)) return false;
  // 改視窗大小還在等（onWindowResize）⇒ 這裡先不動列數：開文章換版面也走這條，跟著改就搶在好讀讀完之前。
  this.setTermSize(g.cols, this.resizeTimeout ? this.buf.rows : g.rows);
  view.setMobileSurface(s);
  view.reflowWidth = g.mainWidth;
  view.fixedResize(g.chh);
  return true;
};

// 終端機尺寸的唯一套用點。手機模式**無視 termSizeMode**（runtime 覆寫，pref 原封
// 不動 —— 它會同步回桌機），改用 mobile_layout.mobileTermGeometry；見 docs/mobile.md。
App.prototype.applyTermSize = function() {
  var values = this._termSizeValues || {};
  try {
    this.resizer = null;

    if (this.mobile) {
      this.view.fontFitWindowWidth = false;
      this.resizer = () => {
        if (!this._applyMobileGeometry()) return;
        this._mobileAppliedWidth = this.view.innerBounds.width;
        this.view.redraw(true);
      };
      this.resizer();
    } else {
      // 桌機規則沒有換行版面／卡片（手機 Phase 3–4 專屬）。
      this.view.setMobileSurface('grid');
      this.view.reflowWidth = null;
    }
    if (!this.mobile) switch (values.termSizeMode) {
      case 'fixed-term-size':
        this.view.fontFitWindowWidth = values.fontFitWindowWidth;

        let size = values.termSize;
        this.setTermSize(size.cols, size.rows);
        this.view.fontResize();
        this.view.redraw(true);
        break;

      case 'fixed-font-size':
        this.view.fontFitWindowWidth = false;

        let fontSize = values.fontSize;
        this.resizer = () => {
          let size = this.view.calcTermSizeFromFont(fontSize);
          this.setTermSize(size.cols, size.rows);
          this.view.fixedResize(fontSize);
          this.view.redraw(true);
        };
        // Immediately recalc once.
        this.resizer();
        break;
    }

    var mainEls = document.querySelectorAll('.main');
    if (this.view.fontFitWindowWidth) {
      mainEls.forEach(function(el) { el.classList.add('trans-fix'); });
    } else {
      mainEls.forEach(function(el) { el.classList.remove('trans-fix'); });
    }
  } catch (e) {}
};

App.prototype.onPrefChange = function(name, value) {
  try {
    switch (name) {
    case 'enableWorkMode':
      // CSS-only disguise: color.css maps the 16 ANSI colors (fg/bg/glow/blink)
      // to muted grays under this class. body-level so the whole screen
      // (including easy-reading overlay) is covered.
      document.body.classList.toggle('work-mode-active', !!value);
      // The typing cursor's color is an inline style (not reachable by that
      // class) and is derived from the NATIVE bg palette — it has to be told,
      // or it goes invisible on the grayed-out reverse-video input rows.
      if (this.view) this.view.setWorkMode(!!value);
      break;
    case 'enableOpenCache':
      applyOpenCache(value);
      break;
    // 手機好讀文章左右留白：純 CSS（main.css `.mobileArticleSidePad`），只在換行版面有作用。
    case 'mobileArticleSidePadding':
      document.body.classList.toggle('mobileArticleSidePad', !!value);
      break;
    // 手機好讀文章內文行距：純 CSS（main.css `.mobileArticleLineHeight`；列分類在 js/line_spacing.js）。
    case 'mobileArticleLineHeight':
      document.body.classList.toggle('mobileArticleLineHeight', !!value);
      break;
    case 'mobileLayout':
      this.mobileLayoutMode = value;
      this.applyMobileLayout();
      break;
    // 手機字級（列數跟著算）。桌機不吃它；沒變就不重套（onValuesPrefChange 每次
    // 把全部 pref 掃一遍，別讓無關設定的儲存觸發一次重排）。
    case 'mobileFontSize':
      var mobileFontPx = normalizeMobileFontPx(value);
      if (mobileFontPx === this.mobileFontPx) break;
      this.mobileFontPx = mobileFontPx;
      if (this.mobile && this.view) this.applyTermSize();
      break;
    case 'autoHideBlinkCursor':
      // 純顯示切換：只影響 #cursor 的 display，不需 redraw。
      if (this.view) this.view.setAutoHideBlinkCursor(!!value);
      break;
    // 總開關。關掉＝底色、左鍵、中鍵、滾輪、指標圖示、左側提示帶全部停用
    // （改版前中鍵與滾輪根本不看它）。連結與圖片不受影響。
    case 'useMouseBrowsing':
      var useMouseBrowsing = !!value;
      this.CmdHandler.setAttribute('useMouseBrowsing', useMouseBrowsing?'1':'0');
      this.buf.useMouseBrowsing = useMouseBrowsing;

      if (!useMouseBrowsing) {
        this.buf.BBSWin.style.cursor = 'auto';
        this.buf.clearHighlight();
        this.buf.tempMouseCol = 0;
        this.buf.tempMouseRow = 0;
      }
      this.buf.resetMousePos();
      this.view.redraw(true);
      this.view.updateCursorPos();
      break;
    // 游標所在列標示（見 pref_storage.js）：來源層三兄弟 + 樣式層兩兄弟，
    // 都只影響「哪一列畫什麼」，套用入口統一是 view.applyCursorHighlight，
    // 不需要重畫整個畫面（col > 0 的部分寬度會由 Screen 自己退回 _render）。
    case 'mouseBrowsingHighlight':
      this.buf.highlightCursor = value;
      this.view.applyCursorHighlight();
      break;
    case 'keyboardCursorHighlight':
      this.view.keyboardCursorHighlight = !!value;
      this.view.applyCursorHighlight();
      break;
    case 'mouseBrowsingHighlightColor':
      this.view.highlightBG = value;
      this.view.applyCursorHighlight();
      break;
    case 'cursorRowBrighten':
      this.view.cursorRowBrighten = !!value;
      this.view.applyCursorHighlight();
      break;
    case 'cursorRowBackground':
      this.view.cursorRowBackground = !!value;
      this.view.applyCursorHighlight();
      break;
    // 左鍵開關同時管指標圖示與左側提示帶 ⇒ 要立刻重新評估滑鼠目前停的那一格，
    // 否則要等使用者再動一次滑鼠才會看到變化。
    case 'mouseLeftClick':
      this.view.mouseLeftClick = !!value;
      if (!this.view.mouseLeftClick && this.view.setExitAffordance)
        this.view.setExitAffordance(false);
      this.buf.resetMousePos();
      break;
    // 列表點擊起點同時管「可點區」與「底色區」⇒ 兩邊都要立刻重算：resetMousePos 重跑
    // 目前這一格的區域決策（指標／提示帶／nowHighlight），applyCursorHighlight
    // 補上「滑鼠沒動、只有鍵盤游標列上色」的那種畫面。
    case 'mouseListClickStart':
      this.view.mouseListClickStart = value;
      this.buf.resetMousePos();
      this.view.applyCursorHighlight();
      break;
    // 推文可點區起訖：點擊當下才從 DOM 現算（pusherClickRangeOf），不必重畫；
    // 指標等下一次滑鼠移動自然更新。
    case 'mousePushClickStart':
      this.view.mousePushClickStart = value;
      break;
    case 'mousePushClickEnd':
      this.view.mousePushClickEnd = value;
      break;
    // 邊緣翻頁區：只改「點下去做什麼／指標／提示帶」，不影響底色 ⇒ resetMousePos
    // 就夠（它重跑目前這一格的區域決策）。關掉時還要主動收掉可能正亮著的帶子，
    // 否則要等使用者再動一次滑鼠才會消失。
    case 'mouseEdgePaging':
      this.view.mouseEdgePaging = !!value;
      if (!this.view.mouseEdgePaging && this.view.setEdgeHintBand)
        this.view.setEdgeHintBand(null);
      this.buf.resetMousePos();
      break;
    // 功能鍵可點：改的是 annotation 的**內容**（哪幾格要包成 <a class="fnKey">），
    // 不是滑鼠當下停在哪一格 ⇒ 必須 redraw，而且要 **force**：dirty-row 逐列 patch
    // 只重畫 server 這一幀寫過的列，切 pref 時那批列通常是空的，不 force 的話按鈕
    // 該出現不出現、該消失不消失，直到 PTT 下次重畫該列為止。
    case 'mouseFunctionKeys':
      this.view.mouseFunctionKeys = !!value;
      this.view.redraw(true);
      break;
    case 'mouseMiddleClick':
      this.view.mouseMiddleClick = Number(value) || 0;
      break;
    case 'mouseWheel':
      this.view.mouseWheel = Number(value) || 0;
      break;
    // 這條**會改變已畫出來的畫面**：列表好讀的 body 視口靠 CSS overflow 決定吃不吃
    // 使用者的捲動輸入（開＝auto 交給瀏覽器、關＝hidden 退回一次一頁），而
    // overflow 是在 render 時套上去的 ⇒ 不 force redraw 的話要等下一次 PTT 寫畫面
    // 才生效（使用者看到的是「關了設定滾輪還是原生捲動」）。
    case 'mouseWheelSmoothScroll':
      this.view.mouseWheelSmoothScroll = !!value;
      this.view.redraw(true);
      break;
    case 'mouseBackNav':
      this.view.mouseBackNav = Number(value) || 0;
      break;
    // 兩份都要寫：view 上那份是 gate 的輸入，mouseReport.enabled 是狀態機自己的
    // 短路（isActive 的第一個條件）。resetMousePos 讓指標／底色立刻依新 gate 重算，
    // 否則要等下一次 PTT 寫畫面才看得出「自訂指標消失了」。
    case 'mouseServerReport':
      this.view.mouseServerReport = !!value;
      this.buf.mouseReport.enabled = !!value;
      this.buf.resetMousePos();
      break;
    case 'copyOnSelect':
      this.copyOnSelect = value;
      break;
    case 'endTurnsOnLiveUpdate':
      this.endTurnsOnLiveUpdate = value;
      break;
    case 'enablePicPreview':
      // 刻意存成 view 欄位：它在 redraw 時才被讀（term_view 傳成 hoverPreview 給
      // src/render/），所以真相源必須活在渲染鏈能同步讀到的地方，不是預覽元件裡。
      this.view.enablePicPreview = value;
      break;
    // 圖片快取代理（useImgurProxy＝總開關）：只更新 image_proxy.js 的模組 config，**不 redraw**。已解析過的
    // 預覽有 module cache（requestPreview 以 href 為鍵、probeCache 以 id 為鍵），切換
    // 只對之後新解析的連結生效 ⇒ 設定 UI 的文案標「重新整理後生效」。
    case 'imageFitScreen':
      // 同 useImgurProxy：只改模組 config、不 redraw，對之後新解析的預覽生效。
      setImageFitEnabled(value);
      break;
    // 這兩個只改閘門狀態：存活中的佔位盒自己訂閱了變化（按鈕出現／消失），不 redraw。
    case 'autoLoadArticleImages':
      setAutoLoadImages(value);
      break;
    case 'tapToLoadImagesOnMobileData':
      setTapToLoadEnabled(value);
      break;
    case 'videoThumbFirst':
      // 只改模組旗標：對之後新掛的播放器生效，已經在畫面上的縮圖／播放器不動。
      setVideoThumbFirst(value);
      break;
    case 'linkPreviewCard':
      // 同 videoThumbFirst：只改模組旗標，對之後新解析的連結生效（已經畫出來的卡不收）。
      setLinkPreviewCard(value);
      break;
    case 'useImgurProxy':
      setImageProxyConfig({ enabled: value });
      break;
    case 'imgurProxyUrl':
      setImageProxyConfig({ base: normalizeImgurProxyBase(value) });
      break;
    case 'enableNotifications':
      this.view.enableNotifications = value;
      break;
    case 'deepLinkHandoffNotify':
      this.view.deepLinkHandoffNotify = value;
      break;
    case 'showStatusHints':
      this.view.showStatusHints = value;
      // 關掉時，正在顯示的「讀取中…」也要收掉（它不會自己淡出）。
      if (!value && this.view.setListLoading) this.view.setListLoading(false);
      break;
    case 'showFloorNumbers':
      this.view.showFloorNumbers = value;
      this.view.redraw(true);
      break;
    case 'mergeSameAuthorComments':
      this.view.mergeSameAuthorComments = value;
      this.view.redraw(true);
      break;
    case 'enableQuoteCollapse':
      this.view.enableQuoteCollapse = value;
      this.view.redraw(true);
      break;
    case 'mergedCommentEachTime':
      this.view.mergedCommentEachTime = value;
      this.view.redraw(true);
      break;
    case 'commentBlockSpacing':
      this.view.commentBlockSpacing = value;
      this.view.redraw(true);
      break;
    case 'dimReadArticles':
      this.view.dimReadArticles = value;
      this.view.redraw(true);
      break;
    case 'enableAi':
      this.view.enableAi = value;
      this.view.redraw(true);
      break;
    case 'enableCaptionAi':
      this.view.enableCaptionAi = value;
      this.view.redraw(true);
      break;
    case 'showMergeCaptionButton':
      this.view.showMergeCaptionButton = value;
      this.view.redraw(true);
      break;
    case 'showLightsOnButton':
      this.view.showLightsOnButton = value;
      this.view.redraw(true);
      break;
    // P76：term_view 每次 render 直接讀 pref（readEffectivePrefs），這裡只負責「切了就馬上重畫」，
    // 不然「⋯」要等下一頁才換位置。
    case 'mobileFloatToolsInMore':
      this.view.redraw(true);
      break;
    case 'highlightAuthorComments':
      this.view.highlightAuthorComments = value;
      this.view.redraw(true);
      break;
    case 'highlightSelfComments':
      this.view.highlightSelfComments = value;
      this.view.redraw(true);
      break;
    case 'markJustPushed':
      this.view.markJustPushedEnabled = value;
      if (!value) this.view.clearJustPushed();
      break;
    case 'enableAutoFixUrl':
      this.view.enableAutoFixUrl = value;
      this.view.redraw(true);
      break;
    case 'enableBareDomainLink':
      this.view.enableBareDomainLink = value;
      this.view.redraw(true);
      break;
    case 'enableSteamgiftsLink':
      this.view.enableSteamgiftsLink = value;
      this.view.redraw(true);
      break;
    case 'enableUrlAi':
      this.view.enableUrlAi = value;
      this.view.redraw(true);
      break;
    case 'enableFloorJump':
      this.view.enableFloorJump = value;
      this.view.redraw(true);
      break;
    case 'enableXMentionLink':
      this.view.enableXMention = value;
      this.view.redraw(true);
      break;
    case 'blacklist':
      this.debugRecorder?.log('list.filter', filterSummary(this.view));
      this.view.setBlacklist(parseBlacklist(value));
      this.listHidden?.refresh();
      break;
    case 'titleBlacklist':
      this.view.titleBlacklist = parseTitleBlacklist(value);
      this.debugRecorder?.log('list.filter', filterSummary(this.view));
      this.view.redraw(true);
      this.listHidden?.refresh();
      break;
    // 關注名單（P33）：只改顯示（列表標色、推文 id 上色），不送任何鍵。
    // 更新後的新功能介紹：關掉時正在顯示的一起收起（不記成看過）。
    // 推文篩選：關掉時正在生效的篩選一起取消（推文全部回來）。
    case 'enableCommentFilter':
      if (!value && this.view.clearCommentFilter) this.view.clearCommentFilter();
      break;
    case 'enableRecordButton':
      this.setDebugMode(value);
      break;
    case 'enableBgRecord':
      this.setBackgroundRecording(value);
      break;
    case 'showWhatsNew':
      if (!value && this.whatsNew) this.whatsNew.dismiss();
      break;
    // 手機文章內找字：關掉時開著的找字列一起收起、標亮清掉。
    case 'mobileFindInArticle':
      if (!value && this.articleFind) this.articleFind.close();
      break;
    case 'followList':
      this.view.followAuthors = parseBlacklist(value);
      this.view.redraw(true);
      if (this.followOnly) this.followOnly.refresh();
      break;
    case 'followTitleList':
      this.view.followTitleKeywords = parseTitleBlacklist(value);
      this.view.redraw(true);
      if (this.followOnly) this.followOnly.refresh();
      break;
    case 'enableFollowList':
      this.view.enableFollowList = !!value;
      this.view.redraw(true);
      if (this.followOnly) this.followOnly.refresh();
      break;
    case 'enableListFastScroll':
      if (this.listFastScroll) this.listFastScroll.refresh();
      break;
    // 關掉 ⇒ 已收的與「清空」的復原小卡一起收掉（之後的資料由 noteData 自己看設定）。
    case 'enableMessageInbox':
      if (!value && this.messageInbox) this.messageInbox.clear();
      break;
    case 'enableEditorInput':
      if (this.editorInput) this.editorInput.refresh();
      break;
    // 只看關注（P36）：關掉＝列表回到全部、切換鈕收起（切換狀態本身留著，再打開時照舊）。
    case 'enableFollowOnly':
      this.view.enableFollowOnly = !!value;
      this.view.redraw(true);
      if (this.followOnly) this.followOnly.refresh();
      break;
    case 'enableEasyReading':
      /*if (this.connectedUrl.site == 'ptt.cc') {
        this.view.useEasyReadingMode = value;
      } else {
        this.view.useEasyReadingMode = false;
      }*/
      break;
    case 'enableEasyReadingList':
      // ON while already sitting on a settled board list: no settle will come,
      // so evaluate the current screen immediately (e2e applyPrefs relies on
      // this). OFF: single-exit cleanup back to native.
      if (value) {
        this.listSession.evaluateNow();
      } else {
        this.listSession.disable();
      }
      break;
    case 'enableBoardListSmoothScroll':
      // 看板列表平滑捲動。與上面那條對稱（畫面靜止時打開不會再有 settle）。
      if (value) {
        this.boardListSession.evaluateNow();
      } else {
        this.boardListSession.disable();
      }
      break;
    case 'enableListNativeAutoResume':
      // 在原生鏡像上打開時畫面可能已經靜止（不會再有 settle 來排探針）⇒ 主動排
      // 一次。關掉時把已排的收掉（探針自己也會再檢查一次 pref，這裡只是不留
      // 沒有意義的 timer）。
      for (const s of [this.listSession, this.boardListSession]) {
        if (!s) continue;
        if (value) s._scheduleResumeProbe();
        else s._cancelResumeProbe();
      }
      break;
    case 'antiIdleTime':
      this.antiIdleTime = value * 1000;
      break;
    case 'enableBell':
      setBellEnabled(!!value);
      break;
    case 'lineWrap':
      // 消費端是 term_view.onTextInput 的 this.lineWrap 與 list_session.onPaste 的
      // this._view.lineWrap ——「貼上時每滿 N 欄插一個 \r」的欄寬，不是畫面寬度
      // （那是 termSize.cols）。曾經寫進 this.conn.lineWrap，但那個欄位沒有任何
      // 讀取點，且 conn 每次重連都會被換掉 ⇒ 這個 pref 整個是死的（本函式把所有
      // 錯誤都吃掉，接錯線連一聲都不會響）。守護 tests/unit/pref_line_wrap.test.js。
      this.view.lineWrap = value;
      break;
    case 'fontFace':
      var fontFace = value;
      if (!fontFace) 
        fontFace='monospace';
      this.view.setFontFace(fontFace);
      break;
    case 'bbsMargin':
      var margin = value;
      this.view.bbsViewMargin = margin;
      this.onWindowResize();
      break;
    default:
      // 圖片代理的各站開關（imageProxy*）：清單在 image_proxy.js#IMAGE_PROXY_SITES，
      // 加站台不必動這裡。語意同上面的 useImgurProxy（重新整理後生效）。
      var proxySite = IMAGE_PROXY_SITES.find(function(site) { return site.prefKey === name; });
      if (proxySite) {
        var sites = {};
        sites[proxySite.id] = !!value;
        setImageProxyConfig({ sites: sites });
      }
      break;
    }
  } catch(e) {
    // 逐 key 隔離：一個設定套用失敗不擋其他 key（onValuesPrefChange 逐個呼叫）。
    // 正式版記進 debug 錄製；dev／測試照樣丟出（以前在這裡默默吞掉，壞了沒人知道）。
    reportIsolatedError('pref:' + name, e);
  }
};

// 列表好讀上會開文的那一下：點在「+N」徽章上 ⇒ 開文後跳到新推文（new_comments.noteListClick）。
// 只在文章列表 session 會收下這一下時才記（交易中被吞掉的那一下不留下待跳的請求，
// 否則會跳到交易自己開的那篇）。
App.prototype._noteListOpenClick = function(owner, target) {
  if (!this.newComments) return;
  if (owner === this.listSession && owner.state === 'active' && owner._renderMode === 'buffer')
    this.newComments.noteListClick(target);
  else this.newComments.cancelJumpOnOpen();
};

App.prototype.checkClass = function(cn) {
  // SVG 元素（Mantine 圖示如關閉鈕的 ✕、chevron 等）的 className 是
  // SVGAnimatedString（物件、truthy，故會通過呼叫端的 `if (e.target.className)`
  // 守門）而非字串 → 直接 .indexOf 會丟 TypeError。取其 baseVal 字串。
  if (cn && typeof cn !== "string") cn = cn.baseVal || "";
  if (!cn) return false;
  return (  cn.indexOf("closeSI") >= 0  || cn.indexOf("EPbtn") >= 0 ||
      cn.indexOf("closePP") >= 0 || cn.indexOf("picturePreview") >= 0 || 
      cn.indexOf("drag") >= 0    || cn.indexOf("floatWindowClientArea") >= 0 || 
      cn.indexOf("WinBtn") >= 0  || cn.indexOf("sBtn") >= 0 || 
      cn.indexOf("nonspan") >= 0 || cn.indexOf("nomouse_command") >= 0);
};

// 圖片上傳浮層（拖曳遮罩／進度／紀錄面板）上的滑鼠事件，終端機一律不碰：它不是
// modal（終端機要能繼續打字），所以擋不住 modalShown；而滾輪是註冊在 window 的
// **capture** listener，浮層自己 stopPropagation 也攔不到 —— 少了這道，點面板的
// 「插入」會順便在 PTT 上送出一次滑鼠動作、面板裡滾動會變成 PTT 翻頁。
App.prototype._onUploadLayer = function(e) {
  // 首頁儀表板、雙欄閱讀的左欄、文章工具側欄、文末的下一篇標題卡同理：點／捲面板不是點終端機（放過去會被當成滑鼠瀏覽送鍵）。
  const t = e && e.target;
  return (
    isUploadLayerTarget(t) || isHomeDashboardTarget(t) || isSplitReaderTarget(t) || isArticleToolsTarget(t) || isDesktopToolbarTarget(t) ||
    isCommentBarTarget(t) || isMessageInboxTarget(t) || isNextArticleTarget(t) || isResumeToastTarget(t) || isRecentResumeTarget(t) ||
    isSearchStatusTarget(t) || isArticleNavTarget(t) || isBoardTabsTarget(t) || isWhatsNewTarget(t) ||
    isCommentFilterBarTarget(t) || isFollowOnlyTarget(t) || isListHiddenTarget(t) || isListFastScrollTarget(t) ||
    isEditorInputTarget(t) || isUndoCardTarget(t) || isActivitySlowTarget(t)
  );
};

// 手機列表卡片的 tap 留痕（debug 錄製才寫）：「點了沒開文」不好重現（使用者回報
// 2026-10-20），錄製檔要看得出這一下在哪裡被擋掉。只記卡片模式，桌機不加噪音。
App.prototype._traceListTap = function(outcome, e) {
  if (!this.debugRecorder || !this.view.listCards) return;
  var t = e && e.target;
  this.debugRecorder.log('listTap', {
    outcome: outcome,
    target: t ? String((typeof t.className === 'string' && t.className) || t.tagName || '') : '',
    renderMode: this.buf.listRenderMode,
    state: this.listSession ? this.listSession.state : null
  });
};

App.prototype.mouse_click = function(e) {
  if (this.modalShown) {
    this._traceListTap('modal', e);
    return;
  }
  if (this._onUploadLayer(e))
    return;
  // AID navigation in flight: mouse-browsing must not inject keys. (The
  // initiating link click never reaches here — anchors early-return below.)
  if (this.aidNavigation.active) {
    this._traceListTap('aid-navigation', e);
    e.preventDefault();
    return;
  }
  var skipMouseClick = (this.CmdHandler.getAttribute('SkipMouseClick') == '1');
  this.CmdHandler.setAttribute('SkipMouseClick','0');

  if (e.button == 2) { //right button
  } else if (e.button === 0) { //left button
    // 文章裡的可點擊物件一律優先，且**不受任何滑鼠 pref 影響**。順序不可調換：
    // 文章模式的第 0-6 欄現在是「點了就離開文章」，而連結與內嵌預覽圖都可能落在
    // 那幾欄裡（預覽圖甚至是整寬區塊、起點就在第 0 欄）。
    if (isAnchorTarget(e.target)) {
      return;
    }
    // 內嵌預覽（圖／影片／讀取中／載入失敗）走的是 Screen 的事件委派 onClick，
    // 不是 <a> 的子孫 ⇒ 上面那條攔不到，必須另外擋一次。
    if (isPreviewTarget(e.target)) {
      return;
    }
    // 我們自己的浮動按鈕（開燈／圖文並排／AI 校正／debug 錄製）同理：它們是純
    // <button>，既不是 <a> 也不是預覽。見 isOwnControlTarget。
    if (isOwnControlTarget(e.target)) {
      return;
    }
    if (window.getSelection().isCollapsed) { //no anything be select
      // Pusher highlight: clicking a comment row toggles a whole-row highlight of
      // all comments by that pusher. Runs regardless of mouse browsing; return
      // early to suppress browsing nav / left-button command.
      // **只有使用者選的可點區**算數（pref mousePushClickStart／End，預設＝內容文字
      // 起訖，見 mouse_regions.pusherClickRange）：左邊「型別符＋id＋冒號」留給文章的
      // 左側退出帶（cols 0-6），右邊 IP／日期／時間留給邊緣翻頁的上下頁。
      // 區間外**不 return**，讓下面的滑鼠瀏覽分支接手（＝退出文章／翻頁）。
      // 滑鼠交給 PTT 時 pusherHitOf 回 null ＝整條 pusher 分支跳過：它是純裝飾
      // （本地高亮），不該吃掉一整片的回報。推文之間的行距空隙也算推文（目標是
      // 容器，推文元素由 pusherHitOf 探出來，不能讀 e.target）。
      var pusherHit = this.pusherHitOf(e.target, e.clientX, e.clientY);
      if (pusherHit) {
        var pusherRange = pusherHit.range;
        // row 在好讀長頁會被 clamp，但 col 是純幾何（mouse_geometry.colFromClientX），
        // 兩種 render 分支都可信。
        var pcol = this.clientToPos(e.clientX, e.clientY).col;
        if (pcol >= pusherRange.start && pcol < pusherRange.end) {
          this.view.togglePusherHighlight(pusherHit.el.getAttribute('data-pusher'));
          e.preventDefault();
          return;
        }
      }
      // 點空白處關框。PTT 停在「等一個按鍵」的畫面（進版畫面／說明畫面收尾的
      // pressanykey、vmsg 橫幅、vgetstring 輸入欄）時，滑鼠原本沒有任何出口 ——
      // resolveMouseRegion 對 pageState 5 走 default、對 inputPrompt 整幀早退。
      //
      // 位置：**在 closest('a') / 內嵌預覽 / 有選取 / [data-pusher] 之後**（那些
      // 都已在上面 return）⇒ 功能鍵按鈕、連結、預覽圖、選字一律優先；
      // **在 buffer/frozen 分支之前**只是順序上的方便，那條分支由下面的
      // listRenderMode 守門明確排除。
      //
      // 送鍵**刻意不走 buf.mouseAction**：term_buf.notify 的每個 changed 幀都
      // clearHighlight() 把它清成 none，而框正是「畫面剛變出來」的東西 ⇒ 使用者
      // 不動滑鼠直接點下去時必定讀到 none，按鈕會像壞掉。這裡在點擊當下現算。
      //
      // listRenderMode 守門：列表好讀的 buffer/frozen 是 v5 封閉互動，直送 byte
      // 會打亂 CommandQueue。而所有會開框的鍵在列表好讀底下都走
      // _beginPassthroughBytes → _enterFunctionMode() → 原生鏡像，所以框出現時
      // listRenderMode 已經是 'native'。
      if (this.buf.listRenderMode === 'native' && this.mouseGates().leftClick) {
        var dismiss = this.buf.dismissTarget();
        if (dismiss) {
          // 框開著時整個畫面都是我們的 ⇒ 就算點在游標列（不送鍵）也要
          // preventDefault，不讓瀏覽器預設行為對這張畫面動作。
          e.preventDefault();
          var dpos = this.clientToPos(e.clientX, e.clientY);
          if (dismissClickAllowed({ clickRow: dpos.row, cursorRow: this.buf.cur_y }))
            this.view._send(dismiss.bytes);
          return;
        }
      }
      // 手機主功能表大按鈕（view.menuCards，docs/mobile.md「Phase 5」）：按鈕高 ≠ chh，
      // clientToPos 的列號對不上 ⇒ 以 DOM 目標取列（data-menu-row ＝ buf 列號）。
      // 點到按鈕＝直接進入（使用者定案，同桌機點選單列）；按鈕以外（縮小的 ANSI 圖）
      // 什麼都不做。標題／狀態列的功能鍵是 <a>，上面已經 return。
      if (this.view.menuCards && this.buf.listRenderMode === 'native' &&
          this.mouseGates().leftClick) {
        e.preventDefault();
        // 同 onMouse_click：AID 跳文在途時不插鍵進序列。
        if (this.aidNavigation.active) {
          this.view.flashListHint('AID 跳文中，請稍候…');
          return;
        }
        // 跟滑鼠／鍵盤同一道：序列化操作在途（長推文、AID 跳文…）不插鍵；PTT 在問東西時
        // （輸入欄已到、卡片還沒重畫的那一下）↑↓⏎ 會打進輸入欄。
        if (this._mouseSendBlocked() || this.buf.isPromptPending()) return;
        // 精華區卡片（P88）：↑↓ 次數用 cur_y 算 ⇒ 游標要真的停在項目列上（帶 `>`／`●`）才送，
        // 不然 ⏎ 開到別項（#278 同類）。
        if (this.view._essenceCardsNow() &&
            !essenceCursorRowOk(this.buf.getRowText(this.buf.cur_y, 0, this.buf.cols)))
          return;
        // 分類看板根目錄（P99）：同上，游標要停在群組列上；點到的也要是群組列（收起的 ANSI 圖不算）。
        if (this.view._classRootCardsNow()) {
          var crTarget = menuCardTargetRow(e.target);
          if (!classRootCursorRowOk(this.buf.getRowText(this.buf.cur_y, 0, this.buf.cols)) ||
              !(crTarget >= 0) || !parseClassRootRow(this.buf.getRowText(crTarget, 0, this.buf.cols)))
            return;
        }
        this.noteUserAction();
        this._sendRowEnter(menuCardTargetRow(e.target));
        this.setInputAreaFocus();
        return;
      }
      // List easy reading buffer/frozen render: the click is OURS — 單擊＝把選取
      // 移到那一列並開文（與原生滑鼠瀏覽同語意）。座標換算後交給 ListSession 走
      // 既有的開文交易。**永遠不要**落到下面的 useMouseBrowsing 分支：那條會依
      // server 的真實 24 列幾何直送方向鍵，虛擬視窗的座標與它並不對應（會開錯文），
      // 而且繞過 CommandQueue（違反 v5 封閉互動）。
      // preventDefault 是**無條件**的（即使滑鼠功能整組關掉）：這個模式的畫面是
      // 我們自己組的，不能讓瀏覽器預設行為或下游 handler 對它動作。pref gate 只
      // 包住「要不要真的開文」。
      if (this.buf.listRenderMode === 'buffer' || this.buf.listRenderMode === 'frozen') {
        e.preventDefault();
        var clickOwner = this.activeListSession();
        if (this.mouseGates().leftClick && clickOwner) {
          var lpos = this.clientToPos(e.clientX, e.clientY);
          // 左側退出帶（cols 0..EXIT_COL_END）：與原生列表同一個手勢。**絕不直送
          // byte** —— onMouseExitClick 走 reducer 的 _beginLeave，它會先 getkeep
          // 同步 server 的真游標再送鍵（v5 封閉互動）。
          // 邊緣翻頁區（與 hover 同一支判斷，term_view.listEdgeRegion）。送鍵走
          // sendNavKeyAsUser ⇒ ListSession 自己的 nav 交易會接手（_classifyKey 的
          // pgup/pgdn/home/end），不會繞過 CommandQueue。
          // 手機卡片（view.listCards）：卡片不是 80 欄格線，col 沒有意義 ⇒ 退出帶與
          // 邊緣翻頁都不成立（退出用按鍵列的 ←），點卡片任何位置＝開那一筆。
          // 以標題欄當 col 傳：標題欄 ≥ 任何可點起始欄選項，點卡片本來就是在點標題。
          var ledge = this.view.listCards ? null : this.view.listEdgeRegion(
            rowFromClientY(e.clientY, this.gridGeometry()),
            lpos.col
          );
          // 點在卡片上（含上下間距）才開文：視口以外（header／footer 已收起）什麼都
          // 不是。見 mobile_layout.isListCardTarget。
          if (this.view.listCards) {
            if (isListCardTarget(e.target)) {
              this._traceListTap('card', e);
              this.noteUserAction();
              this._noteListOpenClick(clickOwner, e.target);
              clickOwner.onMouseClick(lpos.row, LIST_TITLE_COL_START);
            } else {
              this._traceListTap('not-card', e);
            }
          }
          else if (ledge)
            this.sendNavKeyAsUser(EDGE_NAV_KEY[ledge.action]);
          else if (!this.mobile && lpos.col >= 0 && lpos.col < EXIT_COL_END)
            clickOwner.onMouseExitClick();
          else {
            this._noteListOpenClick(clickOwner, e.target);
            clickOwner.onMouseClick(lpos.row, lpos.col);
          }
        }
        return;
      }
      // 滑鼠回報給 PTT server（XTerm SGR）。位置刻意在這裡：
      //   - 在 closest('a') / 內嵌預覽 / 有選取 / buffer-frozen 分支**之後**
      //     ⇒ 連結、功能鍵按鈕、預覽圖、選字、列表好讀一律優先，回報不會搶走它們；
      //   - 在 useMouseBrowsing / mouseLeftClick 分支**之前** ⇒ 我們自己那套滑鼠
      //     瀏覽讓位（實際上 gates 已經把它們關掉了，這裡是順序上的保險）。
      // 到得了這裡就一定是 listRenderMode === 'native'（buffer/frozen 上面已 return）
      // ⇒ 座標與 server 的真實 24 列對得起來。
      if (this.mouseGates().serverReport && this._serverMouseReportable()) {
        if (this._mouseSendBlocked()) {
          e.preventDefault();
          return;
        }
        var mpos = this.clientToPos(e.clientX, e.clientY);
        this.view._send(encodeClick({
          button: 0, // click 事件只對主鍵發（非主鍵走 auxclick）
          col: mpos.col,
          row: mpos.row,
          cols: this.buf.cols,
          rows: this.buf.rows,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey
        }));
        e.preventDefault();
        this.setInputAreaFocus();
        return;
      }
      if (this.mouseGates().leftClick) {
        var doMouseCommand = true;
        if (e.target.className)
          if (this.checkClass(e.target.className))
            doMouseCommand = false;
        if (e.target.tagName)
          if(e.target.tagName.indexOf("menuitem") >= 0 )
            doMouseCommand = false;
        if (skipMouseClick) {
          doMouseCommand = false;
          var pos = this.clientToPos(e.clientX, e.clientY);
          this.buf.onMouse_move(pos.col, pos.row, false, this.pusherClickRangeOf(e.target, e.clientX, e.clientY));
        }
        if (doMouseCommand) {
          this.onMouse_click(e);
          this.setDblclickTimer();
          e.preventDefault();
          this.setInputAreaFocus();
        }
      }
    } else {
      this._traceListTap('selection', e);
    }
  } else if (e.button == 1) { //middle button
  } else {
  }
};

// 中鍵：0=關閉 1=貼上 2=左方向鍵（值域與設定頁的 Select index 對齊）。
// 送字一律走 view._send —— 它內含 `if (this.conn)`，而 view.conn 只在 onConnect
// 被設，連線成功前直接用 this.conn.send 會炸。
App.prototype.middleMouse_down = function(e) {
  if (e.button == 1) {
    if (isAnchorTarget(e.target)) {
      return;
    }
    if (this._onUploadLayer(e)) {
      return;
    }
    var middle = this.mouseGates().middleClick;
    if (middle === 1) {
      this.doPaste();
      return false;
    } else if (middle === 2) {
      // 底列 prompt（輸入欄、推文型別選單）開著：← 會被型別選單當成「推」⇒ 不送（同滾輪）。
      if (this._mouseSendBlocked())
        return false;
      if (!(this.buf.isPromptPending && this.buf.isPromptPending()))
        this.view._send('\x1b[D');
      return false;
    }
  }
};

App.prototype.mouse_down = function(e) {
  if (this.modalShown)
    return;
  if (this._onUploadLayer(e))
    return;
  //0=left button, 1=middle button, 2=right button
  if (e.button === 0) {
    // 觸控連點的第二下落在卡片上：不讓瀏覽器選字（見 mobile_layout.isTouchCardMultiTap）。
    // 只擋選字這個預設動作，click 照發 ⇒ mouse_click 照常開那一筆。
    if (isTouchCardMultiTap({ detail: e.detail, pointerType: this._lastPointerType, target: e.target }))
      e.preventDefault();
    if (this.buf.useMouseBrowsing) {
      // 350ms 內的第二下＝雙擊（或三擊）。要壓掉的只有「再送一次 PTT 指令」，
      // **不可以 preventDefault** —— mousedown 的預設行為就是瀏覽器的選取，
      // 取消它等於把原生雙擊選詞／三擊選行整組掐死（滑鼠瀏覽預設開 ⇒ 預設就壞）。
      // 同一類坑見 docs/enhanced-addon.md 踩坑 A（user-select:none）。
      // 改用既有的一次性旗標：mouse_click 開頭無條件讀取＋清空，命中時
      // doMouseCommand=false，「第二下不重複翻頁」的原意完整保住。
      // stopPropagation 也一併移除：mousedown 的兩個 listener 都掛在 window、
      // 同 target 本來就不受它影響，留著只是誤導。
      if (this.dblclickTimer) { //skip
        this.CmdHandler.setAttribute('SkipMouseClick','1');
      }
      this.setDblclickTimer();
    }
    this.mouseButtons.onMouseDown(e.button);
    //this.setInputAreaFocus();
    if (!(window.getSelection().isCollapsed))
      this.CmdHandler.setAttribute('SkipMouseClick','1');
  } else if(e.button == 2) {
    this.mouseButtons.onMouseDown(e.button);
  }
};

App.prototype.mouse_up = function(e) {
  // Held-button state must clear even under a modal, or a right-click
  // released over a dialog leaves the wheel stuck in page-scroll mode.
  this.mouseButtons.onMouseUp(e.button);
  if (this.modalShown)
    return;
  // 讓開上傳浮層（放開按鍵的狀態自癒已在上面做完，不可以更早 return）。
  if (this._onUploadLayer(e))
    return;
  //0=left button, 1=middle button, 2=right button
  if (e.button === 0) {
    this.setMbTimer();
  }

  if (e.button === 0 || e.button == 2) { //left or right button
    if (window.getSelection().isCollapsed) { //no anything be select
      if (this.buf.useMouseBrowsing)
        this.onMouse_move(e.clientX, e.clientY, isClickableTarget(e.target), e.target);

      this.setInputAreaFocus();
      if (e.button === 0) {
        var preventDefault = true;
        if (e.target.className)
          if (this.checkClass(e.target.className))
            preventDefault = false;
        if (e.target.tagName)
          if (e.target.tagName.indexOf("menuitem") >= 0 )
            preventDefault = false;
        if (preventDefault)
          e.preventDefault();
      }
    } else { //something has be select
      if (this.copyOnSelect) {
        // readSelectionText\uff1a\u9577\u9801\u5206\u584a\u7684\u9589\u584a\u8981\u5148\u5c55\u958b\uff0cFirefox \u624d\u4e0d\u6703\u6f0f\u5b57\uff08screen_chunk.js\uff09\u3002
        this.doCopy(readSelectionText().replace(/\u00a0/g, " "));
      }
    }
  } else {
    this.setInputAreaFocus();
    e.preventDefault();
  }
  var _this = this;
  this.inputAreaFocusTimer = setTimer(false, function() {
    clearTimeout(_this.inputAreaFocusTimer);
    _this.inputAreaFocusTimer = null;
    if (window.getSelection().isCollapsed)
      _this.setInputAreaFocus();
  }, 10);
};

App.prototype.mouse_move = function(e) {
  if (this._onUploadLayer(e))
    return;
  if (this.buf.useMouseBrowsing) {
    if (window.getSelection().isCollapsed) {
      if(!this.mouseButtons.left)
        this.onMouse_move(e.clientX, e.clientY, isClickableTarget(e.target), e.target);
    } else
      this.resetMouseCursor();
  }

};

App.prototype.mouse_over = function(e) {
  if (this.modalShown)
    return;
  // 浮層上不可以把焦點搶回隱藏的 #t：面板裡的按鈕會失焦、面板也沒得操作。
  if (this._onUploadLayer(e))
    return;

  this.curX = e.clientX;
  this.curY = e.clientY;

  if(window.getSelection().isCollapsed && !this.mouseButtons.left)
    this.setInputAreaFocus();
};

// 滾輪。改版前有三組設定（素滾／按住右鍵／按住左鍵）× 四種動作，全部收斂成單一
// pref `mouseWheel`（0=關閉 1=上下頁）。三種畫面三種歸屬：
//   原生 24 列   → 送 PageUp/PageDown 給 server（server 端翻頁，沒有逐行的可能）
//   文章好讀     → 早退，完全交給瀏覽器原生捲動（不受 mouseWheel 影響）
//   列表好讀     → 本地視窗操作：預設**平滑捲動**（pref mouseWheelSmoothScroll），
//                 關掉才回到一次一頁
//
// 關閉時**直接 return，不 preventDefault** —— 語意是「我們完全不碰滾輪」。原生
// 24 列模式下畫面沒有可捲距離（#BBSWindow 是 fixed + overflow:hidden，.main 的
// 高度就是內容高），所以放行不會造成怪異捲動。
App.prototype.mouse_scroll = function(e) {
  // Self-heal: e.buttons is the browser's authoritative held-button state,
  // recovering any flag stuck by a mouseup we never saw.
  this.mouseButtons.syncFromButtons(e.buttons);
  if (this.modalShown)
    return;
  // 上傳紀錄面板要能自己捲動（它的清單比視窗短，但仍會超出面板高度）。
  if (this._onUploadLayer(e))
    return;
  // 比視窗高的右鍵選單自己捲，不可以變成後面的終端機翻頁。
  if (e.target && e.target.closest && e.target.closest('.DropdownMenu'))
    return;
  // AID navigation in flight: no wheel-driven keys may hit the wire.
  if (this.aidNavigation.active) {
    e.preventDefault();
    return;
  }
  var gates = this.mouseGates();
  // 水平主導的事件到此為止。下面整段都是「上下翻頁」，而 `up` 只看 deltaY ⇒
  // 純水平滑動（deltaY === 0）會被算成「往下」，原生 24 列列表左滑因此會偷送一個
  // PageDown 給 PTT（斜向滑動同理誤翻頁）。守護 tests/unit/wheel_horizontal.test.js。
  //
  // **這裡刻意不做手勢辨識**：觸控板的返回手勢交給瀏覽器原生跑（CSS 不擋
  // overscroll），由 history_back_guard 的 sentinel 接住。原生手勢一啟動，頁面
  // 只收得到 1–3 個 wheel 事件就被瀏覽器接管。
  if (isHorizontalWheel(e))
    return;
  // 滑鼠交給 PTT server：滾輪回報成 xterm 的 64（上）／65（下）。
  // **排在 gates.wheel 之前**——serverReport 為真時 gates.wheel 已被強制關掉，
  // 放在後面會被上面那行 early return 吃掉。
  // 水平滾輪不回報（上面已 return）：xterm 的 66/67 我們不實作。
  if (gates.serverReport && this._serverMouseReportable()) {
    if (this._mouseSendBlocked()) {
      e.preventDefault();
      return;
    }
    var wpos = this.clientToPos(e.clientX, e.clientY);
    this.view._send(encodeWheel({
      wheel: (e.deltaY < 0 || e.wheelDelta > 0) ? 'up' : 'down',
      col: wpos.col,
      row: wpos.row,
      cols: this.buf.cols,
      rows: this.buf.rows,
      shiftKey: e.shiftKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      ctrlKey: e.ctrlKey
    }));
    return;
  }
  if (!gates.wheel)
    return;
  // if in easyreading, use it like webpage
  if (this.view.useEasyReadingMode && this.buf.pageState == PAGE_STATE.READING) {
    return;
  }

  var up = e.deltaY < 0 || e.wheelDelta > 0;

  // List easy reading buffer/frozen render：body 是一個真正的捲動視口，
  // **捲動交給瀏覽器**（與文章好讀同一條路：early return、不 preventDefault）。
  //
  // 「吞掉捲動」不能靠 preventDefault —— 這個 handler 掛在 window 上且沒指定
  // passive，Chrome 73+ 一律視為 passive ⇒ preventDefault 是 no-op。改由 CSS
  // 決定：frozen（交易中）與 pref 關掉時 .listBodyView 是 overflow:hidden
  // （見 render/screen.js#_ensureBodyView），使用者輸入自然捲不動它。
  // pref 關掉時滾輪退回「一次一頁」，走與鍵盤 PgUp/PgDn 完全相同的一條路。
  if (this.buf.listRenderMode === 'buffer' || this.buf.listRenderMode === 'frozen') {
    var wheelOwner = this.activeListSession();
    if (gates.wheelSmoothScroll) {
      // 放行給瀏覽器之前先問一句「是不是已經捲到邊了」：捲不動就不會有 scroll
      // 事件，而 demand 正是由它驅動的（buffer 只有一頁時往上滾會看起來卡住）。
      if (wheelOwner) wheelOwner.onWheelAtEdge(up ? -1 : 1);
      return;
    }
    if (this.buf.listRenderMode === 'buffer' && wheelOwner)
      wheelOwner.onWheel(up ? 'pgup' : 'pgdn');
    e.stopPropagation();
    e.preventDefault();
    return;
  }

  e.stopPropagation();
  e.preventDefault();
  // 序列化操作在線上：翻頁鍵會插進序列中間（同鍵盤四條入口）。
  if (this._mouseSendBlocked())
    return;
  // PTT 正等著底列的 prompt（輸入欄、推文型別選單）：PgUp／PgDn 會被型別選單的 vkey 當成
  // 「推」前進到內容列（輸入欄則什麼都不做）。上方是殘影，翻頁沒有意義 ⇒ 不送（同滑鼠點列）。
  // 例外：聊天訊息視窗／聊天室的 PgUp／PgDn 只捲歷史訊息（chat.c#chat_ui_vgetcb_peek），照送；
  // ^C 叫出的「確定要離開嗎」是一般輸入欄，不算。
  var chatScroll = this.buf.isChatWindowNow && this.buf.isChatWindowNow() && !this.buf.isCursorOnInputField();
  if (chatScroll || !(this.buf.isPromptPending && this.buf.isPromptPending()))
    this.setBBSCmd(up ? 'doPageUp' : 'doPageDown');

  // 按住右鍵滾輪不再是被設定的手勢，但瀏覽器仍會在放開右鍵時發 contextmenu ⇒
  // 翻完頁還跳出選單。這個旗標是 ContextMenu/index.jsx 唯一的消費者，留著。
  if (this.mouseButtons.right) //prevent context menu popup
    this.CmdHandler.setAttribute('doDOMMouseScroll','1');
  if (this.mouseButtons.left) {
    this.CmdHandler.setAttribute('SkipMouseClick','1');
  }
};

App.prototype.setBBSCmd = function setBBSCmd(cmd) {
  switch (cmd) {
    case "doArrowUp":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        if (this.view.mainDisplay.scrollTop === 0) {
          this.easyReading.leaveCurrentPost();
          wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[D\x1b[A\x1b[C');
        } else {
          this.view.mainDisplay.scrollTop -= this.view.chh;
        }
      } else {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[A');
      }
      break;
    case "doArrowDown":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        if (this.view.mainDisplay.scrollTop >= this.view.mainContainer.clientHeight - this.view.chh * this.buf.rows) {
          this.easyReading.leaveCurrentPost();
          wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[B');
        } else {
          this.view.mainDisplay.scrollTop += this.view.chh;
        }
      } else {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[B');
      }
      break;
    case "doPageUp":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        this.view.mainDisplay.scrollTop -= this.view.chh * this.easyReading._turnPageLines;
      } else {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[5~');
      }
      break;
    case "doPageDown":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        this.view.mainDisplay.scrollTop += this.view.chh * this.easyReading._turnPageLines;
      } else {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[6~');
      }
      break;
    case "previousThread":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        this.easyReading.leaveCurrentPost();
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '[');
      } else if (this.buf.pageState==PAGE_STATE.LIST || this.buf.pageState==PAGE_STATE.READING || this.buf.pageState==PAGE_STATE.LEGACY_4) {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '[');
      }
      break;
    case "nextThread":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        this.easyReading.leaveCurrentPost();
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, ']');
      } else if (this.buf.pageState==PAGE_STATE.LIST || this.buf.pageState==PAGE_STATE.READING || this.buf.pageState==PAGE_STATE.LEGACY_4) {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, ']');
      }
      break;
    case "doEnter":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        if (this.view.mainDisplay.scrollTop >= this.view.mainContainer.clientHeight - this.view.chh * this.buf.rows) {
          this.easyReading.leaveCurrentPost();
          wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\r');
        } else {
          this.view.mainDisplay.scrollTop += this.view.chh;
        }
      } else {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\r');
      }
      break;
    case "doRight":
      if (this.view.useEasyReadingMode && this.buf.startedEasyReading) {
        if (this.view.mainDisplay.scrollTop >= this.view.mainContainer.clientHeight - this.view.chh * this.buf.rows) {
          this.easyReading.leaveCurrentPost();
          wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[C');
        } else {
          this.view.mainDisplay.scrollTop += this.view.chh * this.easyReading._turnPageLines;
        }
      } else {
        wire.sendBytes(WIRE_SOURCE.BBS_CMD, this.conn, '\x1b[C');
      }
      break;
    default:
      break;
  }
}

App.prototype.setupContextMenus = function() {
  renderInto(
    document.getElementById('cmenuReact'),
    <MantineRoot><ContextMenu pttchrome={this} /></MantineRoot>
  );
};
