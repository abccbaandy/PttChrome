import {
  Fragment,
  Suspense,
  lazy,
  useState,
  useRef,
  useCallback,
  useEffect,
} from "react";
import { i18n } from "../../js/i18n";
import { recentKey } from "../../js/recent_articles";
import DropdownMenu from "./DropdownMenu";
import ContextSheet from "./ContextSheet";
import { useMobile } from "../useMobile";
import TitleBlacklistModal from "./TitleBlacklistModal";
import LongPushProgressModal from "./LongPushProgressModal";
import LongPushErrorModal from "./LongPushErrorModal";
import CommentEditModal from "./CommentEditModal";
import UserCardModal from "./UserCardModal";
import { searchAuthorPosts } from "../../js/author_posts";
import AidBoardChoiceModal from "./AidBoardChoiceModal";
import { PAGE_STATE } from "../../js/screen_model";

// 用到才開的大彈窗拆成獨立 chunk，不進主 bundle（手機冷啟動少解析一截）。
// 仍在 ContextMenu 掛載時就 render ⇒ chunk 在開站時背景載入、元件照舊常駐，
// 開關語意與拆檔前一致（PrefModal 靠 show 由 false→true 重讀 prefs 也照舊；
// 載入前就被打開的話，掛載當下 show 已是 true，mount effect 一樣會重讀）。
// 名單與量測見 docs/build-modernization.md「主 bundle 拆檔」，守護
// tests/unit/lazy_modal_chunks.test.js。
const PrefModal = lazy(() => import("./PrefModal"));
const CommandPalette = lazy(() => import("./CommandPalette"));
const SearchModal = lazy(() => import("./SearchModal"));
const InputHelperModal = lazy(() => import("./InputHelperModal"));
const LiveHelperModal = lazy(() => import("./LiveHelperModal"));
const LongPushModal = lazy(() => import("./LongPushModal"));
import { currentBoardOption } from "../../js/aid_board_choice";
import DebugRecordNotice from "../DebugRecordNotice";
import MobileToolbar from "../MobileToolbar";
import MobileAppBar from "../MobileAppBar";
import HomeDashboard from "../HomeDashboard";
import WhatsNewCard from "../WhatsNew";
import BlacklistUndoCard from "../BlacklistUndo";
import InboxClearUndo from "../InboxClearUndo";
import { UndoCards } from "../UndoCard";
import CommentFilterBar from "../CommentFilterBar";
import SplitReader from "../SplitReader";
import ArticleTools from "../ArticleTools";
import DesktopToolbar from "../DesktopToolbar";
import { desktopToolbarGroups } from "../DesktopToolbar/toolbar_items";
import SelectTextPage from "../SelectTextPage";
import SavedReaderOverlay from "../SavedReaderOverlay";
import MailThread from "../MailThread";
import OfflineArticles from "../OfflineArticles";
import ArticleFindBar from "../ArticleFind";
import CommentBar from "../CommentBar";
import ArticleNav from "../ArticleNav";
import BoardTabs from "../BoardTabs";
import SearchStatus from "../SearchStatus";
import FollowOnly from "../FollowOnly";
import ListHidden from "../ListHidden";
import ListFastScroll from "../ListFastScroll";
import EditorInput from "../EditorInput";
import ComposePage from "../ComposePage";
import PostEditPage from "../ComposePage/PostEditPage";
import FavOrder from "../FavOrder";
import AidBackButton from "../AidBackButton";
import FloorBackButton from "../FloorBackButton";
import MessageInbox from "../MessageInbox";
import ActivitySlowNotice from "../ActivitySlowNotice";
import HelpMenu from "../HelpMenu";
import { onPrefSaveImpl } from "./pref_save";
import {
  readEffectivePrefs,
  readValuesWithDefault,
  writeValues,
} from "../../js/pref_storage";
import * as prefSync from "../../js/pref_sync";
import { savePrefValues } from "../../js/blacklist_undo";
import {
  parseBlacklist,
  parseTitleBlacklist,
  listColRegion,
  appendBlacklistEntry,
  removeBlacklistEntry,
  blacklistEntryAsWritten,
  commentIdHit,
  isBlacklistableUserId,
  parseListTitleRaw,
  rowToText,
} from "../../js/comment_parse";
import { titleKeywordHit } from "../../js/list_row_filter";
import {
  quickSearchQueryFor,
  visibleQuickSearchItems,
  buildQuickSearchUrl,
} from "../../js/quick_search";
import {
  articleTextRegion,
  longPressSelects,
  nativeSelectEnabled,
} from "../../js/native_select";
import {
  isAidLinkAnchor,
  articleTargetFromAnchor,
} from "../../js/article_link_target";
import {
  menuTargetFlags,
  isTouchContextMenu,
  contextMenuDisposition,
  shouldClearTouchSelection,
  headerAuthorTarget,
  listBlacklistTargets,
  copyTextFor,
  copyPreviews,
  commentReplyPrefix,
  displayUserId,
} from "../../js/context_menu_items";
import {
  isNativeMenuTarget,
  isOwnContextMenuTarget,
} from "../../js/preview_targets";
import { pushMaxBytes } from "../../js/long_push";
import { longPushAvailable, longPushBlockedKey } from "../../js/long_push_gate";
import { commentEditTarget } from "../../js/comment_edit";
import { clearDraft, writeDraft } from "../../js/long_push_draft";
import {
  inputHelperSendAllowed,
  INPUT_HELPER_COLOR,
  INPUT_HELPER_TEXT,
} from "../../js/input_helper_gate";
import {
  nativeReadLaterTargetAt,
  readLaterNative,
} from "../../js/native_read_later";
import { quickPushPlan } from "../../js/comment_bar";
import { serializedOpHint } from "../../js/serialized_op_gate";
import {
  liveHelperFacts,
  startLive,
  leaveLive,
  toggleLiveBell,
  sameLiveHelperView,
  LIVE_HELPER_POLL_MS,
} from "../../js/live_helper";
import {
  availableSearchKinds,
  normalizeSearchText,
  searchGateFacts,
  submitBlockedHint,
  submitSearch,
} from "../../js/article_search";
import { rememberSearch } from "../../js/search_history";
import { BoardSearchBridge } from "../../js/board_search_bridge";
import { readSelectionText } from "../../render/screen_chunk";
import { commentCardCopyText } from "../../render/comment_card";
import { listCardLines } from "../../js/select_text_page";
import { HINT_ERROR } from "../../js/status_hint";
import {
  menuTargetFromElement,
  setMenuTargetHighlight,
} from "../../js/menu_target_highlight";
import { menuAnchorRect } from "../../js/sheet_placement";
import * as wire from "../../js/wire_send";
import { WIRE_SOURCE } from "../../js/wire_send";

function noop() {}

// 探路中的遮罩（LongPushProgressModal）。
const PREFLIGHT_PROGRESS = {
  index: 0,
  total: 0,
  phase: "preflight",
  waitSec: 0,
  message: "",
};

const EVENT_KEY_BY_HOT_KEY = {
  ["C".charCodeAt(0)]: "copy",
  ["E".charCodeAt(0)]: "copyLinkUrl",
  ["P".charCodeAt(0)]: "paste",
  ["T".charCodeAt(0)]: "openUrlNewTab",
};

// Quick-add one blacklist entry (author id or title keyword) through the SAME
// persist pipeline the settings modal uses: localStorage → cloud sync (no-op when
// signed out) → onValuesPrefChange (re-parse + redraw). NOT onPrefSaveImpl — that
// carries settings-modal-only side effects (modalShown/easy-reading re-entry).
// appendBlacklistEntry returns null when the entry is already present/empty →
// skip the whole pipeline (no updatedAt bump pinging other devices for nothing).
// 加完一律跳「復原」小卡：從名片、看不到顏色的地方加關注時，這張卡是唯一的回應。
export const quickAddBlacklist = (pttchrome, prefKey, entry) => {
  const values = readValuesWithDefault();
  const appended = appendBlacklistEntry(values[prefKey], entry);
  if (appended === null) return;
  savePrefValues(pttchrome, { ...values, [prefKey]: appended });
  pttchrome.blacklistUndo?.show(prefKey, entry);
};

// 取消關注（prefKey：followList／followTitleList）：同一條存檔管線，一律跳「復原」小卡。
export const quickRemoveFollow = (pttchrome, prefKey, entry) => {
  const values = readValuesWithDefault();
  const before = values[prefKey];
  const removed = removeBlacklistEntry(before, entry);
  if (removed === null) return;
  savePrefValues(pttchrome, { ...values, [prefKey]: removed });
  pttchrome.blacklistUndo?.show(prefKey, entry, before);
};

// 指令面板切換安全模式：與設定頁同一條存檔管線（localStorage → 雲端同步 →
// onValuesPrefChange 讀取端覆寫），再照設定頁關閉時的做法重新套一次好讀模式。
// 不走 onPrefSaveImpl：那條帶 fromPrefModal，會把 localStorage 裡的帳密填進登入快取。
const setNativeSafeMode = (pttchrome, on) => {
  const values = readValuesWithDefault();
  if (!!values.nativeSafeMode === on) return;
  const newValues = { ...values, nativeSafeMode: on };
  writeValues(newValues);
  prefSync.savePrefs(newValues);
  try {
    pttchrome.onValuesPrefChange(newValues);
    pttchrome.switchToEasyReadingMode?.(pttchrome.view.useEasyReadingMode);
  } catch (e) {
    console.error("指令面板：套用安全模式時出錯", e);
  }
};

// 名片框裡的鈕（UserCardModal）：跟右鍵選單同一組處理，對象換成名片上的帳號。自己的名片只留文章。
const userCardActions = (pttchrome, { card: { id }, posts }) => {
  const prefs = readEffectivePrefs();
  const listed = (key) => parseBlacklist(prefs[key]).has(id.toLowerCase());
  const mine =
    id.toLowerCase() === String(pttchrome.view._selfId || "").toLowerCase();
  const menu = (key) => () =>
    menuHandlerByEventKey[key](pttchrome, { blacklistAuthorTarget: id });
  const follow = listed("followList")
    ? "removeAuthorFollow"
    : "addAuthorFollow";
  return [
    posts && {
      key: "posts",
      label: i18n("userCard_posts"),
      run: () => searchAuthorPosts(pttchrome, id),
    },
    !mine &&
      pttchrome.composePage?.available?.() && {
        key: "mail",
        label: i18n("userCard_mail"),
        run: menu("mailAuthor"),
      },
    !mine &&
      prefs.enableFollowList && {
        key: "follow",
        label: i18n("cmenu_" + follow),
        run: menu(follow),
      },
    !mine &&
      !listed("blacklist") && {
        key: "blacklist",
        label: i18n("cmenu_addAuthorBlacklist"),
        run: menu("addAuthorBlacklist"),
      },
  ].filter(Boolean);
};

const menuHandlerByEventKey = {
  compose: (pttchrome) => pttchrome.composePage?.open?.(),
  editPost: (pttchrome) => pttchrome.postEdit?.open(),
  mailAuthor: (pttchrome, { blacklistAuthorTarget }) =>
    pttchrome.composePage?.openNewMail?.(blacklistAuthorTarget),
  userCard: (pttchrome, { blacklistAuthorTarget }) =>
    pttchrome.userCard?.open(blacklistAuthorTarget),
  mailThread: (pttchrome, { mailThreadTarget }) =>
    pttchrome.mailThread?.open?.(mailThreadTarget),
  addAuthorBlacklist: (pttchrome, { blacklistAuthorTarget }) =>
    quickAddBlacklist(pttchrome, "blacklist", blacklistAuthorTarget),
  // 關注名單（P33）：同一條存檔管線，目標同黑名單（游標下的作者／推文者）。
  addAuthorFollow: (pttchrome, { blacklistAuthorTarget }) =>
    quickAddBlacklist(pttchrome, "followList", blacklistAuthorTarget),
  removeAuthorFollow: (pttchrome, { blacklistAuthorTarget }) =>
    quickRemoveFollow(pttchrome, "followList", blacklistAuthorTarget),
  removeTitleFollow: (pttchrome, { titleFollowKeyword }) =>
    quickRemoveFollow(pttchrome, "followTitleList", titleFollowKeyword),
  // 列表好讀模式：把游標下那一列設成「以前已讀、以後未讀」的分界。整條序列
  //（真游標跳號 → v → w+Enter）由 listSession 序列化，這裡只傳目標序號。
  markReadUnread: (pttchrome, { markReadTarget }) =>
    pttchrome.listSession.markReadUnreadBefore(markReadTarget.num),
  // 設為全部已讀（v → v⏎）：序列與可用判定都在 js/mark_all_read.js。
  markAllRead: (pttchrome) => pttchrome.markAllRead.start(),
  // 看板列表：把右鍵那一列的看板設為已讀（跳號 → v）。目標在開選單當下就算好了。
  boardMarkRead: (pttchrome, { boardMarkReadTarget }) =>
    pttchrome.boardMarkRead.start(boardMarkReadTarget),
  // 看板列表：把右鍵那一列的看板加入／移出我的最愛（跳號 → m）。
  boardFavToggle: (pttchrome, { boardFavTarget }) =>
    pttchrome.boardFavToggle.start(boardFavTarget),
  copy: (pttchrome, { selectedText }) => pttchrome.doCopy(selectedText),
  copyAnsi: (pttchrome) => pttchrome.doCopyAnsi(),
  paste: (pttchrome) => pttchrome.doPaste(),
  openUrlNewTab: (pttchrome, { aElement }) =>
    pttchrome.doOpenUrlNewTab(aElement),
  // 三個「內容當下算得出來」的複製項一律走 copyTextFor —— 選單裡畫的預覽用的是
  // 同一個函式，使用者看到什麼就複製到什麼。
  copyLinkUrl: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyLinkUrl", state)),
  // 「本篇」刻意不走 copyTextFor：讀不到「※ 文章網址」那行時要按 Q 問 PTT，還要
  // 自己回原處（見 deep_link_controller）。copyTextFor 那條只服務預覽。
  copyArticleLink: (pttchrome) =>
    pttchrome.deepLinkController.copyCurrentPostLink(),
  // P93 一列三顆的另外兩顆：同一條 AID 解析（免費路徑或按 Q），只差交件格式。
  copyArticlePttUrl: (pttchrome) =>
    pttchrome.deepLinkController.copyCurrentPostLink("ptt"),
  copyArticleCode: (pttchrome) =>
    pttchrome.deepLinkController.copyCurrentPostLink("aid"),
  // 游標下那篇（不是「本篇」）：文章代碼與分享連結。target 在開選單當下就算好了。
  copyArticleAid: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyArticleAid", state)),
  copyArticleDeepLink: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyArticleDeepLink", state)),
  // 手機推文卡片：長按那一則／整段合併推文（預覽與複製同源，同上）。
  copyComment: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyComment", state)),
  copyCommentAll: (pttchrome, state) =>
    pttchrome.doCopy(copyTextFor("copyCommentAll", state)),
  // 回覆這則推文：推文列切成 →、預填「帳號 」（新留言系統「>>樓號 」）並叫出輸入框。只是預填，送出照推文列。
  replyComment: (pttchrome, { replyCommentTarget, replyCommentFloor }) =>
    pttchrome.commentBar?.prefill?.({
      type: "arrow",
      text: commentReplyPrefix(replyCommentTarget, replyCommentFloor),
    }),
  // 修改、刪除自己的留言（docs/comment-edit.md）：開框；開不起來就說原因。
  editComment: (pttchrome, state) => openCommentEdit(pttchrome, state, false),
  deleteComment: (pttchrome, state) => openCommentEdit(pttchrome, state, true),
  // 推文篩選（P29）：只改顯示，view 負責重畫與把點的那一列放回原位。
  filterCommentUser: (pttchrome, { commentFilterTarget: t }) =>
    t && pttchrome.view.setCommentFilter(t.pusher, false, t.row),
  filterCommentOp: (pttchrome, { commentFilterTarget: t }) =>
    t && t.op && pttchrome.view.setCommentFilter(t.op, true, t.row),
  // 只看推文／只看噓文（P39）。
  filterCommentPush: (pttchrome, { commentFilterTarget: t }) =>
    t && pttchrome.view.setCommentTypeFilter("推", t.row),
  filterCommentBoo: (pttchrome, { commentFilterTarget: t }) =>
    t && pttchrome.view.setCommentTypeFilter("噓", t.row),
  clearCommentFilter: (pttchrome) => pttchrome.view.clearCommentFilter(),
  // 稍後再讀（P34）：收進／移出清單（recent_articles.js），一個 byte 都不送。
  readLater: (pttchrome, { readLaterTarget: t }) => {
    if (t && t.native) return readLaterFromNative(pttchrome, t);
    if (t && t.listNum != null) return readLaterFromList(pttchrome, t);
    if (t && pttchrome.recentArticles?.toggleLater(t) === true)
      pttchrome.view?.flashListHint?.(i18n("recent_added"), 2000);
  },
  removeReadLater: (pttchrome, { readLaterTarget: t }) => {
    if (t) pttchrome.recentArticles?.toggleLater(t);
  },
  // 存到本機（P64，js/saved_articles.js）：只讀好讀累積頁，一個 byte 都不送。
  saveLocal: (pttchrome) => pttchrome.savedArticles?.saveCurrent?.(),
  // 手機「選取文字」頁（P81，js/select_text_page.js）：文章開到長按的那一行，列表只放那張卡片的字。
  selectText: (pttchrome, { selectTextTarget: t }) => {
    if (t && t.lines) pttchrome.selectTextPage?.openLines(t.lines);
    else if (t) pttchrome.selectTextPage?.open(t.row);
  },
  selectAll: (pttchrome) => pttchrome.doSelectAll(),
  // 圖片上傳（urusai）：開檔案選擇器／開上傳紀錄面板。實作在
  // js/image_upload_controller.js，App 在建構時掛成 pttchrome.imageUpload。
  uploadImage: (pttchrome) => pttchrome.imageUpload.openFilePicker(),
  uploadHistory: (pttchrome) => pttchrome.imageUpload.openPanel(),
};

// 列表的「稍後再讀」（P53）：列沒有 AID ⇒ 列表好讀替使用者在那一列按 Q 問、空白關框
// （list_session.readLaterAt）；問到才收。只收不移（開選單時不知道是哪一篇）。
export function readLaterFromList(pttchrome, t) {
  const view = pttchrome.view;
  const hint = (msg, ms, level) => view?.flashListHint?.(msg, ms, level);
  const ls = pttchrome.listSession;
  const taken =
    !!ls &&
    ls.readLaterAt(t.listNum, (info) => {
      const r =
        info && info.board
          ? pttchrome.recentArticles?.addLater({
              board: info.board,
              aid: info.aid,
              title: t.title || "",
            })
          : null;
      if (r === "added") hint(i18n("recent_added"), 2000);
      else if (r === "exists") hint(i18n("recent_already_later"), 2000);
      else hint(i18n("recent_list_no_aid"), 3000, HINT_ERROR);
    });
  if (!taken) hint(i18n("recent_list_busy"), 3000, HINT_ERROR);
  return taken;
}

// 原生列表的「稍後再讀」：跳號（不是游標列時）→ Q → 空白關框（js/native_read_later.js）。
export function readLaterFromNative(pttchrome, t) {
  const view = pttchrome.view;
  const hint = (msg, ms, level) => view?.flashListHint?.(msg, ms, level);
  const answered = (info) => {
    const r =
      info && info.board
        ? pttchrome.recentArticles?.addLater({
            board: info.board,
            aid: info.aid,
            title: t.title || "",
          })
        : null;
    if (r === "added") hint(i18n("recent_added"), 2000);
    else if (r === "exists") hint(i18n("recent_already_later"), 2000);
    else hint(i18n("recent_list_no_aid"), 3000, HINT_ERROR);
  };
  const taken = readLaterNative(pttchrome, t.native, answered, () =>
    hint(i18n("recent_list_no_aid"), 3000, HINT_ERROR),
  );
  if (!taken) hint(i18n("recent_list_busy"), 3000, HINT_ERROR);
  return taken;
}

// 稍後再讀（P34）的選單目標：游標下的文章連結優先，否則「本篇」（findLocalPostAid），
// 再來是列表好讀裡右鍵／長按的那一列（listRow：{ num, title }，P53；saved 一律 false，
// AID 要按 Q 才知道）。saved＝已經在稍後再讀裡（選單改給「從稍後再讀移除」）。
// 關掉／不是文章 ⇒ null。
export function readLaterTargetOf(
  pttchrome,
  prefs,
  contextArticle,
  currentArticle,
  listRow,
) {
  const ra = pttchrome.recentArticles;
  if (!prefs.enableRecentArticles || !ra) return null;
  if (!contextArticle && !currentArticle && listRow && listRow.native)
    return {
      listNum: listRow.num,
      native: listRow.native,
      title: listRow.title || "",
      saved: false,
    };
  if (!contextArticle && !currentArticle && listRow && listRow.num != null)
    return { listNum: listRow.num, title: listRow.title || "", saved: false };
  const a = contextArticle
    ? { board: contextArticle.board, aid: contextArticle.aid, title: "" }
    : currentArticle
      ? {
          board: currentArticle.board,
          aid: currentArticle.aid,
          title: pttchrome.view?._articleTitle || "",
        }
      : null;
  if (!a || !a.board || !a.aid) return null;
  // current＝目標是「本篇」（不是游標下的連結）：跟長按位置無關，手機改在「更多」
  //（context_menu_entries.js）。
  return {
    ...a,
    saved: ra.isLater(recentKey(a.board, a.aid)),
    ...(contextArticle ? {} : { current: true }),
  };
}

// 畫面第 row 列能不能「稍後再讀」（P53）：列表好讀的那一份優先，沒有才問原生列表。
// title：列表好讀那一列的標題（字串或現算的函式）。
function readLaterListRowAt(pttchrome, row, title) {
  // 列表好讀：同「前已讀後未讀」那組列條件，另外要自動回好讀開著（listSession 判）。
  const num = pttchrome.listSession?.readLaterTargetAtRow
    ? pttchrome.listSession.readLaterTargetAtRow(row)
    : null;
  if (num)
    return {
      num: num.num,
      title: typeof title === "function" ? title() : title,
    };
  // 原生列表（列表好讀沒在畫）：同一個選單項，改走跳號＋Q（js/native_read_later.js）。
  const native = nativeReadLaterTargetAt(pttchrome, row);
  return native ? { num: native.num, title: native.title, native } : null;
}

// 電腦版工具列的「稍後閱讀」在列表上的對象：游標那一篇（鍵盤操作的同一篇）。
function readLaterCursorRow(pttchrome) {
  const buf = pttchrome.buf;
  const drawn = pttchrome.listSession?.cursorRenderRow?.();
  return readLaterListRowAt(pttchrome, drawn ?? buf.cur_y, () => {
    const abs = pttchrome.listSession.getListView().cursorAbs;
    return parseListTitleRaw(rowToText(buf.listLines[abs])) || "";
  });
}

// 「複製本篇連結」只在文章畫面有意義（要按 Q 問文章資訊框）。pageState 3
// = READING，與 term_view 判「可切回好讀模式」用的是同一個值。看板精華區的
// 文章按 Q 只會退回精華區選單（TermBuf.pagerContext）⇒ 不給。
const articleLinkAvailable = (buf) =>
  buf.pageState === PAGE_STATE.READING && !buf.pagerFromEssence;

// 推文篩選（P29）的選單目標：好讀文章裡的推文列（帳號、不是小天使）。篩選生效中 ⇒ 只給
// 「顯示全部推文」（active）。op＝這篇的原PO（解析不到就不給「只看原 PO」）。
function commentFilterTargetOf(pttchrome, prefs, normalEnabled, rowElement) {
  const view = pttchrome.view;
  if (!normalEnabled || !prefs.enableCommentFilter || !view) return null;
  if (
    !view.useEasyReadingMode ||
    !view.buf ||
    view.buf.pageState !== PAGE_STATE.READING
  )
    return null;
  if (typeof view.activeCommentFilter !== "function") return null;
  if (view.activeCommentFilter()) return { active: true };
  const pusher = rowElement && rowElement.getAttribute("data-pusher");
  if (!pusher || !isBlacklistableUserId(pusher)) return null;
  const row = Number(rowElement.getAttribute("srow"));
  return {
    pusher: pusherIdOf(pttchrome, rowElement, pusher),
    op: view.articleAuthorId() || null,
    row: isNaN(row) ? null : row,
    active: false,
  };
}

function openCommentEdit(pttchrome, { editCommentFloor }, deleting) {
  pttchrome.commentEdit.openOrHint({
    floor: editCommentFloor,
    userid: pttchrome.view._selfId,
    deleting,
  });
}

function flashLongPushBlocked(pttchrome, resume) {
  const key = longPushBlockedKey(
    pttchrome.longPush?.preflightBlock?.(),
    resume,
  );
  // 斷線時畫面還停在斷線前那一幀 ⇒ 不可以換成「請先完成目前的輸入」這類畫面推出來的原因。
  const text =
    key === "longPushError_disconnected"
      ? i18n(key)
      : submitBlockedHint(pttchrome, i18n(key));
  pttchrome.view?.flashListHint?.(
    text,
    ...(key === "longPushError_busy" ? [3000] : [8000, HINT_ERROR]),
  );
}

// 推文列的帳號，照畫面上的大小寫；原PO 用檔頭那份（有的留言主題不把原PO 的帳號印在推文列上）。
function pusherIdOf(pttchrome, rowElement, pusher) {
  // 多行留言的第二行以後：帳號不一定在這一列上，寫法由標頭列帶過來（render/row.js 的 pusherCont）。
  const cont = rowElement.getAttribute("data-pusher-cont");
  if (cont) return cont;
  const byline = pttchrome.view && pttchrome.view._articleByline;
  return displayUserId(rowElement.textContent, pusher, byline && byline.author);
}

// 文章檔頭的作者（context_menu_items.headerAuthorTarget）；不是檔頭那一列 ⇒ null。
function headerAuthorAt(pttchrome, target, col) {
  // 看整列（bbsrow）：手機的檔頭卡片，名字右邊的空白在 bbsline 外面。
  const row = target.closest ? target.closest('[type="bbsrow"]') : null;
  const byline = pttchrome.view && pttchrome.view._articleByline;
  if (!row || !byline) return null;
  return headerAuthorTarget({
    rowText: row.textContent,
    col,
    wholeRow: row.classList.contains("articleMeta--author"),
    author: byline.author,
  });
}

// 手機「選取文字」頁（P81）的長按目標：長按的那一列的 data-row（＝畫面那一份 lines 的索引，
// 好讀累積頁的分塊裡也一樣），列表卡片則是那張卡片的文字。頁面不能開（不是手機、開關關著、
// 這個畫面沒有）⇒ null。
export function selectTextTargetOf(pttchrome, normalEnabled, target) {
  const page = pttchrome.selectTextPage;
  if (!normalEnabled || !pttchrome.mobile || !page || !page.enabled())
    return null;
  const lines = listCardLines(target);
  if (lines.length) return { lines };
  if (!page.available()) return null;
  const rowEl =
    target && target.closest ? target.closest('[data-type="bbsline"]') : null;
  return { row: page.rowOfElement(rowEl) };
}

const initialState = {
  // --- Menu state ---
  open: false,
  pageX: 0,
  pageY: 0,
  contextOnUrl: "",
  aElement: undefined,
  // 游標下的連結指向哪一篇文章（{ board, aid }）；null → 兩個文章選項不出現。
  contextArticle: null,
  // 「本篇」是哪一篇（aidNavigation.findLocalPostAid()，零副作用）。只用來算
  // 「複製本篇文章連結」的預覽；null → 那一項不畫預覽，但照樣可點。
  currentArticle: null,
  // eventKey → 已截斷的預覽字串（context_menu_items.copyPreviews 算好的）。
  previews: {},
  // 長按的推文卡片內容（render/comment_card.commentCardCopyText；null ＝ 不在卡片上）。
  commentCopy: null,
  selectedText: "",
  urlEnabled: false,
  normalEnabled: false,
  selEnabled: false,
  // Quick-add blacklist targets under the right-click cursor (null → item hidden).
  blacklistAuthorTarget: null,
  blacklistAuthorExists: false,
  userCardEnabled: false,
  followEnabled: false,
  followAuthorExists: false,
  // 稍後再讀（P34，readLaterTargetOf）：{ board, aid, title, saved } | null。
  readLaterTarget: null,
  // 存到本機（P64）：這一刻 savedArticles.canSave()。
  saveLocalEnabled: false,
  selectTextTarget: null,
  blacklistTitleTarget: null,
  // 這個標題是因為哪個關鍵字被關注的（照使用者填的寫法；沒有 ⇒ null）。
  titleFollowKeyword: null,
  // 長按／右鍵的推文是誰推的（「回覆這則」；推文列沒出現或開關關掉 ⇒ null）。
  replyCommentTarget: null,
  replyCommentFloor: null,
  // 自己的留言（新留言系統）：樓號 | null。
  editCommentFloor: null,
  // 推文篩選（P29）：{ pusher, op, row, active } | null。
  commentFilterTarget: null,
  // 列表好讀模式下，右鍵那一列可不可以做「前已讀後未讀」（{ num } / null）。
  // 判定全在 listSession.markReadTargetAtRow（狀態、置底文、header 列）。
  markReadTarget: null,
  // 「設為全部已讀」出不出現（文章列表才有，markAllRead.available）。
  markAllReadEnabled: false,
  // 看板列表右鍵那一列的看板（{ num, name } / null），boardMarkRead.targetAtRow。
  boardMarkReadTarget: null,
  // 看板列表右鍵那一列的看板（{ num, name, fav } / null），boardFavToggle.targetAtRow。
  boardFavTarget: null,
  // 選單作用的那篇文章（列表列／手機卡片；js/menu_target_highlight.js）。選單開著
  // 時在畫面上標出來，避免對錯的文章操作。null ＝ 不是在文章列上開的。
  menuTarget: null,
  // 長按的對象（那一列／卡片／觸點）的 client 矩形 { top, bottom, x }：手機選單據此
  // 浮在它旁邊、不蓋住它（js/sheet_placement.js）。與 highlightMenuTarget 無關。
  menuAnchor: null,
  // 右鍵當下是不是在文章畫面（決定「複製本篇連結」出不出現）。
  articleLinkEnabled: false,
  // P93：「複製本篇連結」畫成一列三顆（PTT 網址／AID／分享連結）；關掉＝舊的單一項。
  articleLinkRow: false,
  // Quick search items shown for the current selection (already filtered by the
  // enabled flag + each item's match rule), and the normalized query they use.
  quickSearchItems: [],
  quickSearchQuery: "",
  // 圖片上傳總開關（enableImageUpload），開選單當下現讀。
  imageUploadEnabled: false,
  // 兩個小幫手的顯示開關（預設關），同樣開選單當下現讀。
  inputHelperEnabled: false,
  liveArticleHelperEnabled: false,
  // 指令面板的選單項（enableCommandPalette）與它顯示在右邊的快捷鍵，開選單當下現讀。
  commandPaletteEnabled: false,
  commandPaletteKey: "",
  // 長推文一鍵發送：總開關（enableLongPush）＋「現在這個畫面按 X 推得了文嗎」。
  longPushEnabled: false,
  composeEnabled: false,
  editPostEnabled: false,
  mailThreadTarget: null,
  // 輸入框顯示「會分成幾則」用的**預估**上限；真正送出時由 LongPushSession 依
  // 推文輸入列的 prompt（自己的帳號）與畫面上的推文列（有沒有 IP 欄）校正。
  // 這個保守初值只在「輸入框還沒開過」時成立——開的那一刻 openLongPush 會現算。
  longPushMaxBytes: pushMaxBytes({}),
  // --- Modal state ---
  showsInputHelper: false,
  // 標題關鍵字小視窗：titleListKey＝加到哪份名單（titleBlacklist／followTitleList）。
  showsTitleBlacklist: false,
  titleListKey: "titleBlacklist",
  titleBlacklistDraft: "",
  showsLongPush: false,
  // 探路（startPreflight）從 PTT 畫面讀回來的事實，交給輸入框顯示：禁不禁噓、
  // 這次會不會被降級成 →、目前在不在冷卻。null ＝ 沒探過路。
  longPushPreflight: null,
  // LongPushSession 的進度快照（null ＝ 沒在送，遮罩不出現）。探路期間也用它
  // （phase: 'preflight'），使用者按下 X 之後才不會什麼都沒有。
  longPushProgress: null,
  // 推不出去的終局（探路被擋／送出中止／取消）。內含 PTT 的原文訊息與還沒送出
  // 的內容，null ＝ 沒有錯誤框。
  longPushError: null,
  showsLiveArticleHelper: false,
  showsSettings: false,
  // 搜尋彈窗（docs/article-search.md）：種類＝觸發的鍵／工具列選的那項；
  // searchKinds＝開的當下這個畫面能用的種類（切換用）。
  showsSearch: false,
  searchKind: "title",
  searchKinds: [],
  // 沒寫看板的 #AID（js/aid_board_choice.js）：aidChoice＝二選一彈窗 { aid, currentBoard }；
  // 選「指定看板」後搜尋彈窗以看板種類開啟，searchAidTarget＝{ aid } 讓它只挑板名。
  aidChoice: null,
  searchAidTarget: null,
  // 指令面板（js/command_palette.js）：paletteCtx＝開的當下量好的「這一刻能做什麼」。
  showsPalette: false,
  paletteCtx: null,
  // 從指令面板挑了某個設定項：設定頁開啟後跳到那一項（PrefModal jumpTarget）。
  prefJump: null,
  // --- LiveHelper state ---
  // js/live_helper.liveHelperFacts 的結果（面板開著時每半秒重讀一次本幀）。
  liveHelperView: null,
};

export const ContextMenu = ({ pttchrome }) => {
  const [state, setState] = useState(initialState);
  // 設定頁窄版在某個分類裡時登記：系統返回先回分類清單（App.dismissTopSheet）。
  const registerSettingsBack = useCallback(
    (fn) =>
      typeof pttchrome.registerSheetDismiss === "function"
        ? pttchrome.registerSheetDismiss(fn)
        : undefined,
    [pttchrome],
  );
  // 手機版面：長按選單與搜尋改成 bottom sheet（components/MobileSheet）。
  const mobile = useMobile(pttchrome);
  // Several handlers both read state for a side-effect AND set it, so we mirror
  // state into a ref (synced every render) and read stateRef.current in
  // callbacks to avoid stale closures.
  const stateRef = useRef(state);
  stateRef.current = state;
  // 底部推文列交給探路的那一則（{ text, type }）；onPreflight 一回來就取走清空。
  const quickPushRef = useRef(null);
  // Shallow-merge a partial into state; undefined → no-op.
  const update = useCallback((partial) => {
    if (partial !== undefined) setState((s) => ({ ...s, ...partial }));
  }, []);

  // pttchrome.modalShown（終端機鍵盤／焦點的總閘門）由 render state **推導**，不由各個
  // 事件處理器手動兩邊維護：任何一條關閉路徑中途 throw／early-return，都不會留下
  // 「畫面上有對話框、app 卻以為沒有」的失同步 —— 那個失同步會讓 term_view 的 keyup
  // 與 pttchrome 的 mouseover/mouseup 永久把焦點搶回隱藏 input #t，整頁只能重整才能
  // 打字。回歸守護：tests/e2e/offline/connect_failure.offline.spec.js。
  //
  // 界線（刻意維持現狀，勿順手擴大）：showsInputHelper／showsLiveArticleHelper 一直
  // 都不算 modal（終端機在它們開著時仍收鍵盤），ui_behavior.offline.spec.js 的
  // 「點到 Mantine 圖示(SVG) 不崩潰」正是靠 InputHelper 屬「非 modal 浮層」才測得到。
  //
  // 長推文的兩層都算 modal：輸入框要收鍵盤（同標題黑名單），送出中的進度遮罩更
  // 是**必須**——整段序列都在程式化地按 PTT 的鍵，使用者這時打字會插進 X → 型別
  // → 內容 的中間，pttbbs 的 typeahead 會把中間那幀吞掉（command_queue.js 檔頭）。
  // 修改留言的輸入框：狀態在 session（選單的 state 每次開關都會整份重設）。
  const [commentEdit, setCommentEdit] = useState(null);
  useEffect(() => {
    const session = pttchrome.commentEdit;
    if (!session) return undefined;
    session.onChange = setCommentEdit;
    return () => {
      session.onChange = null;
    };
  }, [pttchrome]);

  const [userCard, setUserCard] = useState(null);
  useEffect(() => {
    const session = pttchrome.userCard;
    if (!session) return undefined;
    session.onChange = setUserCard;
    return () => {
      session.onChange = null;
    };
  }, [pttchrome]);

  const modalOpen =
    state.showsSettings ||
    state.showsTitleBlacklist ||
    state.showsLongPush ||
    state.showsSearch ||
    state.showsPalette ||
    !!state.aidChoice ||
    !!state.longPushProgress ||
    !!state.longPushError ||
    !!commentEdit ||
    !!userCard;
  useEffect(() => {
    pttchrome.setModalOpen("contextMenu", modalOpen);
  }, [pttchrome, modalOpen]);

  // 設定頁蓋滿畫面（手機全螢幕、桌機 90% 高）：背景功能的狀態提示不該停在中間壓字
  // （term_view.setHintDialogCover：一般提示先不顯示、錯誤貼底）。同樣由 render state 推導。
  const settingsOpen = state.showsSettings;
  useEffect(() => {
    const view = pttchrome.view;
    if (!view || typeof view.setHintDialogCover !== "function")
      return undefined;
    view.setHintDialogCover(settingsOpen);
    return () => view.setHintDialogCover(false);
  }, [pttchrome, settingsOpen]);

  // 送出進度由 LongPushSession 推上來（它是純 JS，不認得 React）。
  useEffect(() => {
    const session = pttchrome.longPush;
    if (!session) return undefined;
    session.onChange = (progress) => update({ longPushProgress: progress });
    // 探路的結果。遮罩收掉與「開輸入框／開錯誤框」**必須在同一次 update**：分兩次
    // 的話 modalOpen 會 true→false→true，中間那一幀終端機會把焦點搶回隱藏 input #t
    // （modal_shown_sources.test.js / connect_failure.offline.spec.js 守的那個坑）。
    session.onPreflight = (result) => {
      // 底部推文列（comment_bar.js）來的：沒有要使用者先看一眼的事就直接送，不開輸入框。
      const quick = quickPushRef.current;
      quickPushRef.current = null;
      if (quick && !result.blocked) {
        const maxBytes = result.maxBytes || stateRef.current.longPushMaxBytes;
        const plan = quickPushPlan(result, quick, maxBytes);
        if (plan.direct) {
          // 遮罩不收：探路那層直接接到送出的進度（modalOpen 不閃 false，理由同上）。
          update({
            showsLongPush: false,
            longPushPreflight: null,
            longPushMaxBytes: maxBytes,
            longPushProgress: PREFLIGHT_PROGRESS,
          });
          // 不在這裡同步重入 session：此刻還在它的 _preflightDone 裡。
          setTimeout(() => {
            if (!session.start({ text: plan.text, type: quick.type, maxBytes }))
              update({ longPushProgress: null });
          }, 0);
          return;
        }
      }
      update(
        result.blocked
          ? {
              longPushProgress: null,
              showsLongPush: false,
              longPushPreflight: null,
              longPushError: result,
            }
          : {
              longPushProgress: null,
              showsLongPush: true,
              longPushPreflight: result,
              longPushMaxBytes:
                result.maxBytes || stateRef.current.longPushMaxBytes,
            },
      );
    };
    // 送出階段的終局（失敗／取消）。成功不走這裡（session 自己閃一則 toast）。
    session.onResult = (result) =>
      update({ longPushProgress: null, longPushError: result });
    // 整段成功送完＝草稿唯一該清的時機。送到一半失敗／取消都刻意留著，使用者才
    // 有機會把沒送出去的那段救回來（long_push_draft.js 檔頭）。
    session.onSent = () => clearDraft();
    return () => {
      session.onChange = null;
      session.onPreflight = null;
      session.onResult = null;
      session.onSent = null;
    };
  }, [pttchrome, update]);

  // 開我們的選單。at＝contextmenu 事件，或 { target, clientX, clientY, pageX, pageY }（App 選字列的
  // 「這則推文」）；touch＝當成手指長按。
  const openMenu = useCallback(
    (at, touch) => {
      pttchrome.contextMenuShown = true;
      // 清掉之前先記下長按自動選起來的那個詞：快速搜尋要拿它當關鍵字
      // （quick_search.quickSearchQueryFor）。
      let longPressWord = "";
      if (
        shouldClearTouchSelection({
          mobile: pttchrome.mobile,
          touch,
          selectMode: pttchrome.mobileSelectMode,
        })
      ) {
        longPressWord = readSelectionText();
        window.getSelection().removeAllRanges();
      }
      // just in case the selection get de-selected
      if (window.getSelection().isCollapsed) {
        pttchrome.lastSelection = null;
      } else {
        pttchrome.lastSelection = pttchrome.view.getSelectionColRow();
      }

      const target = at.target;
      let contextOnUrl = "";
      // closest 而非「只看 parentElement」：連結內部最深可到 a > span > span
      // （LinkSegmentBuilder 的 TwoColorWord / ForceWidthWord），只找一層的舊寫法
      // 在 DBCS 雙色字上會漏判 ⇒ 對那種連結按右鍵時「複製連結網址」「複製文章
      // 代碼」整組不出現。與 pttchrome.jsx#isAnchorTarget 同一個修法。
      const aElement = target.closest ? target.closest("a") : null;
      // 文章代碼連結的 href 是佔位用的 "#"（導航靠 onClick + preventDefault），
      // 不是一條真的網址 —— 當成 URL 的話「複製連結網址」會複製到一個孤零零的
      // '#'，而且 urlEnabled 變 true 會讓整組 normalEnabled 項目（含「複製本篇
      // 文章連結」）全部消失。改由 contextArticle 那兩個專用項目服務它。
      if (aElement && !isAidLinkAnchor(aElement))
        contextOnUrl = aElement.getAttribute("href");
      // 游標下的連結指向哪一篇（文章代碼連結 or 內文裡的 ptt.cc 文章網址）。
      // 沒寫看板的 #AID 用目前文章的看板遞補 —— 與 pttchrome.jsx 的點擊路徑同一套。
      const contextArticle = articleTargetFromAnchor(
        aElement,
        pttchrome.view && pttchrome.view._articleBoard,
      );

      // replace the &nbsp;
      // readSelectionText：長頁分塊的閉塊要先展開，Firefox 才不會漏字（render/screen_chunk.js）。
      const selectedText = readSelectionText().replace(/ /g, " ");
      // 三個旗標的定義集中在 context_menu_items.menuTargetFlags（selEnabled 曾被
      // 寫成 normalEnabled 的補集 ⇒ 在連結上沒選取也畫出點了沒作用的「複製」）。
      const { urlEnabled, normalEnabled, selEnabled } = menuTargetFlags({
        contextOnUrl,
        selectionCollapsed: window.getSelection().isCollapsed,
        touchLongPress: touch,
      });
      // 偏好一次讀完給下面幾個判定共用（快速搜尋／黑名單／選單開關）。
      const prefs = readValuesWithDefault();
      // 底列（pmore 的 footer / prompt）——長推文的 gating 要靠它分辨站內信。
      // 讀 buf 不讀 DOM（DOM 慢一幀，見 docs/enhanced-addon.md 踩坑 A）。
      const buf = pttchrome.buf;
      const lastRowText = buf.getRowText(buf.rows - 1, 0, buf.cols);

      // 「複製本篇文章連結」的預覽：只走**免費**路徑（讀畫面上的「※ 文章網址:」
      // 那行換算，零副作用、增量掃描有快取）。絕不為了畫一行預覽去按 Q —— 那會被
      // FULLUPDATE 抛回文章列表，理由同 deep_link_controller._syncAddressBar。
      const nav = pttchrome.aidNavigation;
      const currentArticle =
        (normalEnabled &&
          nav &&
          nav.findLocalPostAid &&
          nav.findLocalPostAid()) ||
        null;
      // 手機推文卡片：長按的那則推文（不必拉選取把手到螢幕左緣）。桌機沒有卡片 ⇒ null。
      const commentCopy = commentCardCopyText(target);
      const previews = copyPreviews({
        contextOnUrl,
        contextArticle,
        currentArticle,
        commentCopy,
      });

      // 快速搜尋：每次開選單「現讀」偏好（同下面黑名單判定的手法）→ 設定改完立刻
      // 生效，不必在 pttchrome.jsx#onPrefChange 掛 case。適用條件（純數字）不符的
      // 項目在這裡就被濾掉，DropdownMenu 只負責畫。
      const quickSearchQuery = quickSearchQueryFor({
        selEnabled,
        selectedText,
        longPressWord,
      });
      const quickSearchItems = quickSearchQuery
        ? visibleQuickSearchItems(prefs, quickSearchQuery)
        : [];

      // Quick-add blacklist: which author/title region (if any) sits under the
      // cursor. The ROW comes from the DOM (data-pusher / data-list-author /
      // data-list-title — easy reading is one long accumulated page, so a visual
      // y→buf row mapping would be wrong there); the COLUMN comes from
      // clientToPos (fixed screen cells, x is mode-independent). Comment rows:
      // only the id cells (commentIdHit; data-pusher-id-col on new-format rows).
      // List rows: author field vs title region per listColRegion.
      //
      // 格子座標算一次共用（黑名單看 col、下面的「前已讀後未讀」看 row）。
      // clientToPos 已處理列表好讀 body 的捲動偏移，row 就是 render row。
      const pos = normalEnabled
        ? pttchrome.clientToPos(at.clientX, at.clientY)
        : null;
      let blacklistAuthorTarget = null;
      let blacklistAuthorExists = false;
      let followAuthorExists = false;
      let blacklistTitleTarget = null;
      let titleFollowKeyword = null;
      const rowElement =
        target.closest &&
        target.closest("[data-pusher], [data-list-author], [data-list-title]");
      if (rowElement && normalEnabled) {
        const col = pos.col;
        const pusher = rowElement.getAttribute("data-pusher");
        const listAuthor = rowElement.getAttribute("data-list-author");
        const listTitle = rowElement.getAttribute("data-list-title");
        // 小天使匿名推文（「<暱稱>小天使」）不是帳號，不給加黑名單。
        if (pusher && isBlacklistableUserId(pusher)) {
          // 手機換行版面（term_view.reflow）一列會折成好幾行，col 對不上畫面上的字
          // ⇒ 整列推文都算 id 區（該列的作者只有一個，不會加錯人）。
          if (
            pttchrome.view.reflow ||
            commentIdHit(
              col,
              pusher,
              parseInt(rowElement.getAttribute("data-pusher-id-col"), 10),
            )
          ) {
            blacklistAuthorTarget = pusherIdOf(pttchrome, rowElement, pusher);
          }
        } else {
          // 手機卡片（view.listCards）：整張卡片＝同一組，作者與標題一起給
          // （context_menu_items.listBlacklistTargets）；桌機看 col 落在哪一欄。
          const cards = !!pttchrome.view.listCards;
          const t = listBlacklistTargets({
            cards,
            region: cards ? null : listColRegion(col),
            listAuthor,
            listTitle,
          });
          // 手機卡片的標題排在作者前面 ⇒ 只讀作者那一段，不會認到標題裡的字。
          const authorEl = rowElement.querySelector(".listCardAuthor");
          blacklistAuthorTarget =
            t.author &&
            displayUserId((authorEl || rowElement).textContent, t.author);
          blacklistTitleTarget = t.title;
          const keyword =
            t.title &&
            titleKeywordHit(
              listTitle,
              parseTitleBlacklist(prefs.followTitleList),
            );
          if (keyword)
            titleFollowKeyword = blacklistEntryAsWritten(
              prefs.followTitleList,
              keyword,
            );
        }
      } else if (normalEnabled) {
        blacklistAuthorTarget = headerAuthorAt(pttchrome, target, pos.col);
      }
      if (blacklistAuthorTarget) {
        blacklistAuthorExists = parseBlacklist(prefs.blacklist).has(
          blacklistAuthorTarget.toLowerCase(),
        );
        followAuthorExists = parseBlacklist(prefs.followList).has(
          blacklistAuthorTarget.toLowerCase(),
        );
      }
      // 「回覆這則」：整列推文都算（一列只有一個推文者）；推文列要看得到才給（它在
      // 好讀文章、推文列開關與安全模式都過了才出現 ⇒ 不另判）。小天使匿名推文不是帳號。
      const replyPusher = rowElement && rowElement.getAttribute("data-pusher");
      const replyCommentTarget =
        normalEnabled &&
        prefs.commentReplyMenu &&
        replyPusher &&
        isBlacklistableUserId(replyPusher) &&
        pttchrome.commentBar?.state?.available
          ? pusherIdOf(pttchrome, rowElement, replyPusher)
          : null;
      // 那一則的樓號（新留言系統才有）：回覆填 >>樓號。
      const replyCommentFloor =
        replyCommentTarget && rowElement.getAttribute("data-pusher-floor");

      const editCommentFloor = normalEnabled
        ? commentEditTarget({
            el: rowElement,
            selfId: pttchrome.view._selfId,
            prefs,
            facts: {
              pageState: pttchrome.buf.pageState,
              lastRowText,
              pagerFromEssence: !!pttchrome.buf.pagerFromEssence,
            },
          })
        : null;

      // 「前已讀後未讀」（列表好讀）：只要列號，可行與否由 listSession 判定
      // ——它一併擋掉非 active／非 buffer、header 列、空白列與置底文。
      const markReadTarget =
        (normalEnabled &&
          pttchrome.listSession &&
          pttchrome.listSession.markReadTargetAtRow(pos.row)) ||
        null;
      const readLaterListRow = normalEnabled
        ? readLaterListRowAt(
            pttchrome,
            pos.row,
            (rowElement && rowElement.getAttribute("data-list-title")) || "",
          )
        : null;

      update({
        open: true,
        pageX: at.pageX,
        pageY: at.pageY,
        contextOnUrl,
        aElement,
        contextArticle,
        currentArticle,
        previews,
        commentCopy,
        selectedText,
        urlEnabled,
        normalEnabled,
        selEnabled,
        blacklistAuthorTarget,
        blacklistAuthorExists,
        userCardEnabled: !!pttchrome.userCard?.available?.(),
        followEnabled: !!prefs.enableFollowList,
        followAuthorExists,
        blacklistTitleTarget,
        titleFollowKeyword,
        replyCommentTarget,
        replyCommentFloor,
        editCommentFloor,
        commentFilterTarget: commentFilterTargetOf(
          pttchrome,
          prefs,
          normalEnabled,
          rowElement,
        ),
        readLaterTarget: readLaterTargetOf(
          pttchrome,
          prefs,
          contextArticle,
          currentArticle,
          readLaterListRow,
        ),
        saveLocalEnabled:
          !!normalEnabled && !!pttchrome.savedArticles?.canSave?.(),
        selectTextTarget: selectTextTargetOf(pttchrome, normalEnabled, target),
        markReadTarget,
        boardMarkReadTarget:
          (normalEnabled &&
            pttchrome.boardMarkRead &&
            pttchrome.boardMarkRead.targetAtRow(pos.row)) ||
          null,
        boardFavTarget:
          (normalEnabled &&
            pttchrome.boardFavToggle &&
            pttchrome.boardFavToggle.targetAtRow(pos.row)) ||
          null,
        markAllReadEnabled:
          !!normalEnabled &&
          !!pttchrome.markAllRead &&
          pttchrome.markAllRead.available(),
        menuTarget:
          normalEnabled && prefs.highlightMenuTarget
            ? menuTargetFromElement(target)
            : null,
        menuAnchor: menuAnchorRect(target, at.clientY, at.clientX),
        quickSearchItems,
        quickSearchQuery,
        articleLinkEnabled: articleLinkAvailable(pttchrome.buf),
        articleLinkRow: !!prefs.articleCopyLinkRow,
        // 圖片上傳與兩個小幫手的選項各自跟著自己的開關走（同樣是現讀）。
        imageUploadEnabled: !!prefs.enableImageUpload,
        inputHelperEnabled: !!prefs.enableInputHelper,
        liveArticleHelperEnabled: !!prefs.enableLiveArticleHelper,
        // 長推文要真的按得到 X。判準與「攔截推文鍵」共用**同一個**函式，兩處不可能
        // 分歧（見 long_push_gate.js；push_screen 的分歧是前車之鑑）。攔截那邊多一
        // 道 atPagerStatusRow 是刻意的不對稱：吞掉按鍵比多畫一個選單項嚴重。
        composeEnabled: !!pttchrome.composePage?.available?.(),
        editPostEnabled: !!pttchrome.postEdit?.available?.(),
        mailThreadTarget: normalEnabled
          ? pttchrome.mailThread?.targetAt?.(pos.row) || null
          : null,
        longPushEnabled: longPushAvailable({
          prefs,
          pageState: pttchrome.buf.pageState,
          lastRowText,
          pagerFromEssence: !!pttchrome.buf.pagerFromEssence,
        }),
        commandPaletteEnabled: !!prefs.enableCommandPalette,
        commandPaletteKey: prefs.commandPaletteKey || "",
      });
    },
    [pttchrome, update],
  );

  const onContextMenu = useCallback(
    (event) => {
      // **preventDefault 不可以再無條件放在最前面**：壓在內嵌預覽圖上時要整個放行
      // 瀏覽器原生選單（另存圖片／複製圖片／以智慧鏡頭搜尋）——那是唯一入口，沒有
      // 任何網頁 API 叫得出來。三個分支的**順序**由 contextMenuDisposition 決定
      // （純函式，守護 tests/unit/context_menu_disposition.test.js）。
      const { CmdHandler } = pttchrome;
      const touch = isTouchContextMenu(event);
      const disposition = contextMenuDisposition({
        nativeTarget: isNativeMenuTarget(event.target),
        ownTarget: isOwnContextMenuTarget(event.target),
        doDOMMouseScroll: CmdHandler.getAttribute("doDOMMouseScroll") === "1",
        // 不帶 touch：拖選取把手後補發的 contextmenu 沒有觸控標記（見該函式註解）。
        mobile: pttchrome.mobile,
        selectMode: pttchrome.mobileSelectMode,
        // App：長按文章的字＝系統選字（docs/mobile.md「App 長按選字」）。
        nativeSelect: longPressSelects({
          enabled: nativeSelectEnabled(readEffectivePrefs()),
          touch,
          hasSelection: !window.getSelection().isCollapsed,
          region: articleTextRegion(event.target, {
            reflow: !!pttchrome.view.reflow,
          }),
        }),
      });
      if (disposition === "swallow") {
        // 「按住右鍵滾輪翻頁」放開右鍵時補發的那一次，照舊吞掉。
        event.stopPropagation();
        event.preventDefault();
        CmdHandler.setAttribute("doDOMMouseScroll", "0");
        return;
      }
      if (disposition === "native") return; // 一個 preventDefault 都不准叫
      if (disposition === "own") return; // 元素自己的 contextmenu listener 處理
      event.stopPropagation();
      event.preventDefault();
      openMenu(event, touch);
    },
    [pttchrome, openMenu],
  );

  // Close ONLY the context menu — never the modal flags. Mantine Menu's
  // closeOnItemClick/closeOnClickOutside fire onChange(false) → onHide after a
  // menu item runs, so resetting the whole state here (old initialState reset,
  // which relied on the items' event.stopPropagation to suppress it) would wipe
  // the showsSettings/showsInputHelper flag the click just set and the modal
  // would never open. The modals have their own hide handlers.
  const onHide = useCallback(() => {
    if (stateRef.current.open) {
      pttchrome.contextMenuShown = false;
      update({
        open: false,
        contextOnUrl: "",
        aElement: undefined,
        currentArticle: null,
        previews: {},
        commentCopy: null,
        selectedText: "",
        urlEnabled: false,
        normalEnabled: false,
        selEnabled: false,
        blacklistAuthorTarget: null,
        blacklistAuthorExists: false,
        blacklistTitleTarget: null,
        titleFollowKeyword: null,
        markReadTarget: null,
        markAllReadEnabled: false,
        boardMarkReadTarget: null,
        boardFavTarget: null,
        menuTarget: null,
        menuAnchor: null,
        quickSearchItems: [],
        quickSearchQuery: "",
      });
    }
  }, [pttchrome, update]);

  // 選中文章的標示跟著 render state 走（同 modalOpen 的推導手法）：關選單的路徑
  // 不只一條（onHide、onMenuSelect、各 modal 入口的 update(initialState)），由
  // state 推導就不會漏清。
  const menuTargetShown = state.open ? state.menuTarget : null;
  useEffect(() => {
    setMenuTargetHighlight(menuTargetShown);
    return () => setMenuTargetHighlight(null);
  }, [menuTargetShown]);

  const onMenuSelect = useCallback(
    (eventKey, event) => {
      menuHandlerByEventKey[eventKey](pttchrome, stateRef.current);
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update(initialState);
    },
    [pttchrome, update],
  );

  const onInputHelperClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update({ ...initialState, showsInputHelper: true });
    },
    [pttchrome, update],
  );

  // Title quick-add opens an editable prompt (prefilled with the full title)
  // instead of writing immediately. showsTitleBlacklist 會被上方的 useEffect 推導成
  // modalShown=true，讓終端機鍵盤處理器讓位給 TextInput（打字不會驅動 BBS session）。
  const openTitleListModal = useCallback(
    (event, titleListKey) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update({
        ...initialState,
        showsTitleBlacklist: true,
        titleListKey,
        titleBlacklistDraft: stateRef.current.blacklistTitleTarget || "",
      });
    },
    [pttchrome, update],
  );
  const onTitleBlacklistClick = useCallback(
    (event) => openTitleListModal(event, "titleBlacklist"),
    [openTitleListModal],
  );
  const onTitleFollowClick = useCallback(
    (event) => openTitleListModal(event, "followTitleList"),
    [openTitleListModal],
  );
  const onTitleBlacklistHide = useCallback(() => {
    update({ showsTitleBlacklist: false, titleBlacklistDraft: "" });
  }, [update]);
  const onTitleBlacklistConfirm = useCallback(
    (keyword) => {
      quickAddBlacklist(pttchrome, stateRef.current.titleListKey, keyword);
      onTitleBlacklistHide();
    },
    [pttchrome, onTitleBlacklistHide],
  );

  // 長推文：探路 → 開輸入框 → 按下送出後交給 LongPushSession，遮罩由它推上來的
  // 進度驅動。
  //
  // 這個是**唯一**的入口函式，右鍵選單與「攔截推文鍵」共用。它先啟動探路
  // （送一個 X 問 PTT 推不推得了），輸入框要等 onPreflight 回來才開——不能推的話
  // 開的是錯誤框。**回 true 的意思是「我接手了這次按鍵」**（見 openLongPushModal
  // 的合約註解），不是「輸入框已經開了」。
  //
  // maxBytes 在這一刻現算當**預估**：攔截那條沒有「開右鍵選單」那一刻，沿用開選單
  // 時算好的值會拿到 initialState 的保守預設，「會分成幾則」就明顯高估。探路回來時
  // 若讀到了自己的帳號／IP 欄，會再用準的值蓋過去。
  // resume：「改成只送剩下的」。人在列表而且游標還在原來那篇 ⇒ 由 session 開回去再探路（resumeFromList）。
  const openLongPush = useCallback(
    (resume) => {
      const prefs = readValuesWithDefault();
      const estimate = pushMaxBytes({ userId: prefs.autoLoginUser });
      const session = pttchrome.longPush;
      // 測試替身／還沒建好 session：退回探路上線前的行為，直接開輸入框。
      if (!session || !session.startPreflight) {
        update({
          ...initialState,
          showsLongPush: true,
          longPushMaxBytes: estimate,
        });
        return true;
      }
      // **順序不可換**：startPreflight 內部的 _emit 會先經 onChange 寫一次
      // longPushProgress，接著的 update({...initialState}) 會把它蓋掉，所以那個
      // 值要在這裡補回去。
      const opts = { maxBytes: estimate };
      if (
        !session.startPreflight(opts) &&
        !(resume === true && session.resumeFromList?.(opts))
      )
        return false;
      update({
        ...initialState,
        longPushMaxBytes: estimate,
        longPushProgress: {
          index: 0,
          total: 0,
          phase: "preflight",
          waitSec: 0,
          message: "",
        },
      });
      return true;
    },
    [pttchrome, update],
  );
  const onLongPushClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      // 接不下來就要說一聲，不能默默沒反應。
      if (!openLongPush()) flashLongPushBlocked(pttchrome);
    },
    [pttchrome, openLongPush],
  );
  // App → React 的注入，比照 onLiveHelperEndKey。**不掛 pref 當
  // dependency**：能不能攔是每次按鍵現算的（pageState／底列，見 long_push_gate），
  // 綁上去會做出「改完設定要重開選單才生效」的怪行為。
  useEffect(() => {
    pttchrome.openLongPushModal = openLongPush;
    return () => {
      pttchrome.openLongPushModal = noop;
    };
  }, [pttchrome, openLongPush]);
  // 好讀文章底部常駐推文列按 Enter（components/CommentBar → App.openQuickPush）。
  // 同一條探路；探路回來由 onPreflight 依 quickPushPlan 決定直接送，或退回輸入框。
  // 內容先寫進草稿：退回輸入框時打開就是它，送到一半失敗也救得回來（整段送完才清）。
  const openQuickPush = useCallback(
    ({ text, type, arrowOnly } = {}) => {
      const body = String(text || "");
      if (!body.trim()) return false;
      writeDraft(body);
      const session = pttchrome.longPush;
      if (session && session.startPreflight)
        quickPushRef.current = { text: body, type: type || "push", arrowOnly };
      if (!openLongPush()) {
        quickPushRef.current = null;
        flashLongPushBlocked(pttchrome);
        return false;
      }
      return true;
    },
    [pttchrome, openLongPush],
  );
  useEffect(() => {
    pttchrome.openQuickPush = openQuickPush;
    return () => {
      pttchrome.openQuickPush = noop;
    };
  }, [pttchrome, openQuickPush]);
  // 關掉輸入框＝這次不推了：探路成果（錨點／閱讀位置／AID）沒有用了，留著只會
  // 讓下一次 start() 拿舊錨點去比對新畫面。
  const onLongPushHide = useCallback(() => {
    update({ showsLongPush: false, longPushPreflight: null });
    pttchrome.longPush?.disarm();
  }, [pttchrome, update]);
  const onLongPushErrorHide = useCallback(
    () => update({ longPushError: null }),
    [update],
  );
  // 剩餘內容由使用者自己按（舊版是偷偷蓋掉他的剪貼簿）。
  const onLongPushCopyRest = useCallback(
    (text) => pttchrome.doCopy(text),
    [pttchrome],
  );
  // 「改成只送剩下的」（P43）：使用者按了才把草稿換成剩餘內容（不變量 14 不自動改寫），
  // 再走同一條入口重開推文框（探路送 X；開框讀回草稿、型別照規矩回到推）。錯誤框由
  // openLongPush 的 initialState 收掉；接不下來 ⇒ 錯誤框留著、閃提示。人在列表上時先試著替他開回原來
  // 那篇（resumeFromList）；游標不在那篇了，session 會用錯誤框說明怎麼自己做。
  const onLongPushResumeRest = useCallback(
    (rest) => {
      writeDraft(rest);
      if (!openLongPush(true)) flashLongPushBlocked(pttchrome, true);
    },
    [pttchrome, openLongPush],
  );
  const onLongPushConfirm = useCallback(
    ({ text, type }) => {
      update({ showsLongPush: false, longPushPreflight: null });
      if (pttchrome.longPush)
        pttchrome.longPush.start({
          text,
          type,
          maxBytes: stateRef.current.longPushMaxBytes,
        });
    },
    [pttchrome, update],
  );
  const onLongPushCancel = useCallback(() => {
    if (pttchrome.longPush) pttchrome.longPush.cancel();
  }, [pttchrome]);

  // 搜尋彈窗的唯一入口（鍵盤攔截經 pttchrome.openSearchModal、手機工具列直接呼叫）。
  // 回傳值是合約（同 openLongPushModal）：true ＝我接手了這次按鍵。可用種類每次現算
  // （availableSearchKinds，與工具列同一個判準）。
  const openSearch = useCallback(
    (kind) => {
      if (serializedOpHint(pttchrome)) return false;
      const kinds = availableSearchKinds(searchGateFacts(pttchrome));
      if (kinds.indexOf(kind) < 0) return false;
      update({
        ...initialState,
        showsSearch: true,
        searchKind: kind,
        searchKinds: kinds,
      });
      return true;
    },
    [pttchrome, update],
  );
  useEffect(() => {
    pttchrome.openSearchModal = openSearch;
    return () => {
      pttchrome.openSearchModal = noop;
    };
  }, [pttchrome, openSearch]);
  // 沒寫看板的 #AID 點擊（App.onAidClick）。合約同 openSearch：true ＝我接手了。
  const openAidBoardChoice = useCallback(
    (aid, currentBoard) => {
      update({
        ...initialState,
        aidChoice: { aid, currentBoard: currentBoardOption(currentBoard) },
      });
      return true;
    },
    [update],
  );
  useEffect(() => {
    pttchrome.openAidBoardChoice = openAidBoardChoice;
    return () => {
      pttchrome.openAidBoardChoice = noop;
    };
  }, [pttchrome, openAidBoardChoice]);
  const onAidChoiceHide = useCallback(
    () => update({ aidChoice: null }),
    [update],
  );
  const onAidChoiceCurrent = useCallback(
    (choice) => {
      update({ aidChoice: null });
      if (choice && choice.currentBoard)
        pttchrome.aidNavigation.start(choice.aid, choice.currentBoard);
    },
    [pttchrome, update],
  );
  // 開 `s` 補全的那一刻就離開文章 ⇒ 返回錨要先記（preparePicked），記不了就不開。
  const onAidChoicePick = useCallback(
    (choice) => {
      const token = pttchrome.aidNavigation.preparePicked(choice.aid);
      if (!token) {
        update({ aidChoice: null });
        pttchrome.view?.flashListHint?.(
          i18n("aidBoardChoice_failed"),
          3000,
          HINT_ERROR,
        );
        return;
      }
      update({
        aidChoice: null,
        showsSearch: true,
        searchKind: "board",
        searchKinds: ["board"],
        searchAidTarget: { aid: choice.aid, token },
      });
    },
    [pttchrome, update],
  );
  const onSearchHide = useCallback(
    () => update({ showsSearch: false }),
    [update],
  );

  // 指令面板的唯一入口（快捷鍵經 pttchrome.openCommandPalette、右鍵／長按選單）。
  // 合約同 openSearch：true ＝我接手了這次按鍵。「這一刻能做什麼」在這裡現量，判準
  // 與右鍵選單／手機工具列共用同一組函式（列出來就一定能按）。
  const openPalette = useCallback(() => {
    const prefs = readValuesWithDefault();
    if (!prefs.enableCommandPalette) return false;
    const busy = !!serializedOpHint(pttchrome);
    const saved = pttchrome.savedArticles;
    const savedOn = !!saved?.enabled?.();
    update({
      ...initialState,
      showsPalette: true,
      paletteCtx: {
        searchKinds: busy
          ? []
          : availableSearchKinds(searchGateFacts(pttchrome)),
        refresh: !!pttchrome.screenRefresh?.target?.(),
        unreadJump: !!pttchrome.unreadJump?.available?.(),
        markAllRead: !!pttchrome.markAllRead?.available?.(),
        copyLink:
          !!pttchrome.deepLinkController &&
          pttchrome.buf?.pageState === PAGE_STATE.READING,
        back: !!pttchrome.aidNavigation?.canGoBack?.(),
        safeMode: !!prefs.nativeSafeMode,
        saveDebugRecord: !!pttchrome.canSaveBackgroundRecording?.(),
        compose: !!pttchrome.composePage?.available?.(),
        quickBoards: prefs.paletteQuickBoards
          ? pttchrome.homeDashboard?.quickBoards?.() || null
          : null,
        recentArticles: prefs.enableRecentArticles
          ? pttchrome.recentArticles?.state || null
          : null,
        savedArticles: savedOn ? saved.state || null : null,
        saveArticle: !!saved?.canSave?.(),
        // 手機版面：設定搜尋不列只在電腦版畫的格子（P100，pref_search desktopOnly）。
        mobile: !!pttchrome.mobile,
      },
    });
    // 本機收藏的清單在 IndexedDB（非同步）：開面板時重讀，讀到了而面板還開著就補上。
    if (savedOn)
      saved.refresh().then(
        (list) =>
          setState((s) =>
            s.showsPalette && s.paletteCtx
              ? { ...s, paletteCtx: { ...s.paletteCtx, savedArticles: list } }
              : s,
          ),
        () => {},
      );
    return true;
  }, [pttchrome, update]);
  useEffect(() => {
    pttchrome.openCommandPalette = openPalette;
    return () => {
      pttchrome.openCommandPalette = noop;
    };
  }, [pttchrome, openPalette]);
  const onPaletteHide = useCallback(
    () => update({ showsPalette: false }),
    [update],
  );
  const onCommandPaletteClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      openPalette();
    },
    [pttchrome, openPalette],
  );
  // 看板種類的原生補全橋接（board_search_bridge.js）：彈窗切到看板時才建立。
  // 替 #AID 挑看板時（searchAidTarget）：取消＝原生 `s` 取消落在文章列表 ⇒ 重開原文、
  // 閱讀紀錄還原原列（aid_navigation.reopenPicked）。
  const pickTarget = state.searchAidTarget;
  const createBoardSearch = useCallback(
    (onUpdate) => {
      if (!pickTarget) return new BoardSearchBridge(pttchrome, onUpdate);
      const nav = pttchrome.aidNavigation;
      const token = pickTarget.token;
      return new BoardSearchBridge(pttchrome, onUpdate, {
        onCancel: {
          onDone: () => {
            if (!nav.reopenPicked(token))
              pttchrome.view?.flashListHint?.(
                i18n("aidBoardChoice_reopenFailed"),
                3000,
                HINT_ERROR,
              );
          },
          onFail: (reason) => nav.endPicked(token, reason === "no-prompt"),
        },
      });
    },
    [pttchrome, pickTarget],
  );
  const onSearchConfirm = useCallback(
    ({ kind, text, bridge, aidTarget }) => {
      update({ showsSearch: false });
      const value = normalizeSearchText(kind, text);
      if (!value) return;
      rememberSearch(kind, value);
      const hint = (msg, level) =>
        pttchrome.view?.flashListHint?.(msg, 3000, level);
      // 替 #AID 挑看板：背景的 `s` prompt 照常送出進板，落地後由 aidNavigation 接手
      // #AID（返回錨在開彈窗前已記下，aid_navigation.preparePicked）。
      if (aidTarget) {
        const nav = pttchrome.aidNavigation;
        const cb = {
          onDone: () => {
            if (!nav.continuePicked(aidTarget.token, value))
              hint(i18n("aidBoardChoice_failed"), HINT_ERROR);
          },
          onFail: (reason) => {
            nav.endPicked(aidTarget.token, reason === "no-prompt");
            hint(i18n("aidBoardChoice_failed"), HINT_ERROR);
          },
        };
        if (bridge && bridge.submit(value, cb)) return;
        // prompt 沒開出來 ⇒ 人還在文章裡：走一般的 AID 跳轉（s<板> 由它自己送）。
        nav.endPicked(aidTarget.token, true);
        nav.start(aidTarget.aid, value);
        return;
      }
      // 搜尋狀態列：送出前記下在完整列表還是搜尋結果，PTT 收下了才記條件。
      const noted = pttchrome.searchStatus?.beginSearch?.(kind, value);
      const cb = {
        onDone: () => noted && noted(),
        onFail: () => hint(i18n("searchModal_failed"), HINT_ERROR),
      };
      // 背景的看板 prompt 已經開著：直接在上面送出。開不出來／已丟失才走一般兩步。
      if (bridge && bridge.submit(value, cb)) return;
      const sent = submitSearch(pttchrome, kind, value, cb);
      if (!sent) hint(submitBlockedHint(pttchrome, i18n("searchModal_busy")));
    },
    [pttchrome, update],
  );

  // 指令面板挑了一項：每一類都接到既有入口（送鍵、閱讀紀錄、忙碌提示由它們負責）。
  const runPaletteItem = useCallback(
    (item) => {
      const hint = (msg, level) =>
        pttchrome.view?.flashListHint?.(msg, 3000, level);
      if (item.kind === "setting" || item.action === "settings") {
        // 同一次 update 關面板、開設定頁：分兩次的話 modalOpen 會 true→false→true，
        // 中間那一幀終端機把焦點搶回 #t（modal_shown_sources.test.js 守的那個坑）。
        update({
          showsPalette: false,
          showsSettings: true,
          prefJump:
            item.kind === "setting"
              ? { tab: item.tab, key: item.settingKey, n: Date.now() }
              : null,
        });
        return;
      }
      update({ showsPalette: false });
      if (typeof pttchrome.noteUserAction === "function")
        pttchrome.noteUserAction();
      switch (item.kind) {
        case "article": {
          // 本機收藏：另開唯讀頁（不送鍵、不連線），跟首頁「本機收藏」同一條。
          if (item.source === "saved") {
            if (!pttchrome.savedArticles?.open?.(item.key))
              hint(i18n("palette_failed"), HINT_ERROR);
            return;
          }
          // 最近讀過／稍後再讀的項目走 recentArticles.open（跟首頁儀表板同一條：接著上次讀到的
          // 地方、落地不閃「已跳至」）；貼網址的照舊直接 deep link。
          const recent = item.source ? pttchrome.recentArticles : null;
          const ok = recent
            ? recent.open(item.target)
            : pttchrome.deepLinkController?.request(item.target);
          if (!ok) hint(i18n("palette_failed"), HINT_ERROR);
          return;
        }
        case "board":
          onSearchConfirm({ kind: "board", text: item.text });
          return;
        case "search":
          onSearchConfirm({ kind: item.searchKind, text: item.text });
          return;
        default:
          break;
      }
      switch (item.action) {
        case "refresh":
          pttchrome.screenRefresh?.refresh("palette");
          return;
        case "unreadJump":
          pttchrome.unreadJump?.start();
          return;
        case "markAllRead":
          pttchrome.markAllRead?.start();
          return;
        case "copyLink":
          pttchrome.deepLinkController?.copyCurrentPostLink();
          return;
        case "back":
          pttchrome.aidNavigation?.back();
          return;
        case "safeModeOn":
        case "safeModeOff":
          setNativeSafeMode(pttchrome, item.action === "safeModeOn");
          hint(
            i18n(
              item.action === "safeModeOn"
                ? "palette_safeModeOnDone"
                : "palette_safeModeOffDone",
            ),
          );
          return;
        case "saveDebugRecord":
          pttchrome.saveBackgroundRecording?.();
          return;
        case "saveArticle":
          pttchrome.savedArticles?.saveCurrent?.();
          return;
        case "compose":
          pttchrome.composePage?.open?.();
          return;
        default:
          return;
      }
    },
    [pttchrome, update, onSearchConfirm],
  );

  const onLiveArticleHelperClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update({
        ...initialState,
        showsLiveArticleHelper: true,
        liveHelperView: liveHelperFacts(pttchrome),
      });
    },
    [pttchrome, update],
  );

  const onSettingsClick = useCallback(
    (event) => {
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update({ ...initialState, showsSettings: true });
    },
    [pttchrome, update],
  );

  // 手機底部工具列（MobileToolbar）的兩個入口：與鍵盤／右鍵選單同一個實作。
  const onToolbarSearch = useCallback(
    (kind) => {
      if (!openSearch(kind))
        pttchrome.view?.flashListHint?.(
          serializedOpHint(pttchrome) || i18n("searchModal_busy"),
          3000,
        );
    },
    [pttchrome, openSearch],
  );
  const onToolbarSettings = useCallback(() => {
    update({ ...initialState, showsSettings: true });
  }, [pttchrome, update]);
  // 手機「更多」裡跟位置無關、從長按選單搬過去的幾項（context_menu_entries.js 檔頭）。出現條件與
  // 右鍵選單同一組判斷，開「更多」那一刻現算一次（MobileToolbar 存起來，收起前不重算）。
  const queryToolbarTools = useCallback(() => {
    const prefs = readValuesWithDefault();
    const buf = pttchrome.buf;
    const nav = pttchrome.aidNavigation;
    const currentArticle = nav?.findLocalPostAid?.() || null;
    return {
      readLater: readLaterTargetOf(
        pttchrome,
        prefs,
        null,
        currentArticle,
        null,
      ),
      longPush:
        !!buf &&
        longPushAvailable({
          prefs,
          pageState: buf.pageState,
          lastRowText: buf.getRowText(buf.rows - 1, 0, buf.cols),
          pagerFromEssence: !!buf.pagerFromEssence,
        }),
      inputHelper: !!prefs.enableInputHelper,
      liveArticleHelper: !!prefs.enableLiveArticleHelper,
      commandPalette: !!prefs.enableCommandPalette,
      compose: !!pttchrome.composePage?.available?.(),
      editPost: !!pttchrome.postEdit?.available?.(),
      mailThread: pttchrome.mailThread?.readingTarget?.() || null,
    };
  }, [pttchrome]);
  // tools＝開「更多」那一刻 queryToolbarTools 的結果（稍後再讀要用當時的目標）。
  const onToolbarTool = useCallback(
    (key, tools) => {
      switch (key) {
        case "readLater": {
          const t = tools && tools.readLater;
          if (t)
            menuHandlerByEventKey[t.saved ? "removeReadLater" : "readLater"](
              pttchrome,
              { readLaterTarget: t },
            );
          return;
        }
        case "longPush":
          if (!openLongPush()) flashLongPushBlocked(pttchrome);
          return;
        case "inputHelper":
          update({ ...initialState, showsInputHelper: true });
          return;
        case "liveArticleHelper":
          update({
            ...initialState,
            showsLiveArticleHelper: true,
            liveHelperView: liveHelperFacts(pttchrome),
          });
          return;
        case "commandPalette":
          openPalette();
          return;
        case "mailThread":
          menuHandlerByEventKey.mailThread(pttchrome, {
            mailThreadTarget: tools && tools.mailThread,
          });
          return;
        case "paste":
        case "compose":
        case "editPost":
          menuHandlerByEventKey[key](pttchrome);
          return;
        default:
          return;
      }
    },
    [pttchrome, update, openLongPush, openPalette],
  );
  // 電腦版工具列（js/desktop_toolbar.js、docs/desktop-toolbar.md）：每次畫面靜止算一次。與右鍵選單
  // 同一組判定，差別只有列表的稍後閱讀對象＝游標那一篇。
  const queryDesktopTools = useCallback(() => {
    const prefs = readValuesWithDefault();
    const buf = pttchrome.buf;
    const tools = queryToolbarTools();
    return {
      ...tools,
      markAllRead: !!pttchrome.markAllRead?.available?.(),
      readLater:
        tools.readLater ||
        readLaterTargetOf(
          pttchrome,
          prefs,
          null,
          null,
          readLaterCursorRow(pttchrome),
        ),
      share: articleLinkAvailable(buf) && {
        chips: !!prefs.articleCopyLinkRow,
        shortcut: prefs.deepLinkCopyKey || "",
      },
      saveLocal: !!pttchrome.savedArticles?.canSave?.(),
      uploadImage: !!prefs.enableImageUpload,
      commandPaletteKey: prefs.commandPaletteKey || "",
    };
  }, [pttchrome, queryToolbarTools]);
  // sub＝「分享」小選單選的格式（右鍵選單同名的 key）；沒有小選單時就是那個單一項。
  const runDesktopTool = useCallback(
    (key, sub) => {
      onHide();
      switch (key) {
        case "markAllRead":
        case "saveLocal":
        case "uploadImage":
          menuHandlerByEventKey[key](pttchrome);
          return;
        case "share":
          menuHandlerByEventKey[sub || "copyArticleLink"](pttchrome);
          return;
        case "settings":
          onToolbarSettings();
          return;
        case "readLater": {
          // 對象現算：畫面上看到的游標在哪一篇就收哪一篇。
          const tools = queryDesktopTools();
          if (tools.readLater) onToolbarTool(key, tools);
          else
            pttchrome.view?.flashListHint?.(
              serializedOpHint(pttchrome) || i18n("recent_list_busy"),
              3000,
              HINT_ERROR,
            );
          return;
        }
        default:
          onToolbarTool(key);
      }
    },
    [pttchrome, onHide, onToolbarSettings, onToolbarTool, queryDesktopTools],
  );
  useEffect(
    () =>
      pttchrome.desktopToolbar?.setSource({
        query: () => desktopToolbarGroups(queryDesktopTools()),
        run: runDesktopTool,
      }),
    [pttchrome, queryDesktopTools, runDesktopTool],
  );
  // 首頁「這次更新」每條的「⚙ 設定」（P71）：開設定頁並停在那個開關（同指令面板挑設定項的 prefJump）。
  // 分頁要查設定搜尋索引：按下去才動態載入（索引會帶進兩份語系檔，不能進開站必載，
  // lazy_modal_chunks.test.js 守）。索引裡找不到 ⇒ 照樣開設定頁，只是不跳。
  const onOpenSettingFromHome = useCallback(
    (key) => {
      import("../../js/pref_search")
        .then((m) => m.PREF_SEARCH_ITEMS.find((it) => it.key === key))
        .catch(() => null)
        .then((item) => {
          update({
            ...initialState,
            showsSettings: true,
            prefJump: item ? { tab: item.tab, key, n: Date.now() } : null,
          });
        });
    },
    [update],
  );

  const onQuickSearchSelect = useCallback(
    (item, event) => {
      const url = buildQuickSearchUrl(
        item.urlTemplate,
        stateRef.current.quickSearchQuery,
      );
      window.open(url, "_blank", "noopener");
      event.stopPropagation();
      pttchrome.contextMenuShown = false;
      update(initialState);
    },
    [pttchrome, update],
  );

  const onInputHelperHide = useCallback(
    () => update({ showsInputHelper: false }),
    [update],
  );
  // 不在編輯器（色彩）／不在編輯器或輸入欄（符號）⇒ 一個 byte 都不送、閃提示
  // （js/input_helper_gate.js：^U 在編輯器外是「線上使用者」）。
  const inputHelperBlocked = useCallback(
    (kind) => {
      if (inputHelperSendAllowed(kind, pttchrome.buf)) return false;
      pttchrome.view?.flashListHint?.(
        i18n(
          kind === INPUT_HELPER_COLOR
            ? "inputHelper_colorNotEditing"
            : "inputHelper_textNotTyping",
        ),
        3000,
      );
      return true;
    },
    [pttchrome],
  );
  const onInputHelperReset = useCallback(() => {
    if (inputHelperBlocked(INPUT_HELPER_COLOR)) return;
    wire.sendBytes(WIRE_SOURCE.INPUT_HELPER, pttchrome.conn, "\x15[m");
  }, [pttchrome, inputHelperBlocked]);
  const onInputHelperCmdSend = useCallback(
    (cmd) => {
      if (inputHelperBlocked(INPUT_HELPER_COLOR)) return;
      if (
        !window.getSelection().isCollapsed &&
        pttchrome.buf.pageState == PAGE_STATE.EDITOR
      ) {
        // something selected
        var sel = pttchrome.view.getSelectionColRow();
        var y = pttchrome.buf.cur_y;
        var selCmd = "";
        // move cursor to end and send reset code
        selCmd += "\x1b[H";
        if (y > sel.end.row) {
          selCmd += "\x1b[A".repeat(y - sel.end.row);
        } else if (y < sel.end.row) {
          selCmd += "\x1b[B".repeat(sel.end.row - y);
        }
        var repeats = pttchrome.buf.getRowText(
          sel.end.row,
          0,
          sel.end.col,
        ).length;
        selCmd += "\x1b[C".repeat(repeats) + "\x15[m";

        // move cursor to start and send color code
        y = sel.end.row;
        selCmd += "\x1b[H";
        if (y > sel.start.row) {
          selCmd += "\x1b[A".repeat(y - sel.start.row);
        } else if (y < sel.start.row) {
          selCmd += "\x1b[B".repeat(sel.start.row - y);
        }
        repeats = pttchrome.buf.getRowText(
          sel.start.row,
          0,
          sel.start.col,
        ).length;
        selCmd += "\x1b[C".repeat(repeats);
        cmd = selCmd + cmd;
      }
      wire.sendBytes(WIRE_SOURCE.INPUT_HELPER, pttchrome.conn, cmd);
    },
    [pttchrome, inputHelperBlocked],
  );
  const onInputHelperConvSend = useCallback(
    (value) => {
      if (inputHelperBlocked(INPUT_HELPER_TEXT)) return;
      wire.sendText(WIRE_SOURCE.INPUT_HELPER, pttchrome.conn, value);
    },
    [pttchrome, inputHelperBlocked],
  );

  const onLiveHelperHide = useCallback(() => {
    update({ showsLiveArticleHelper: false, liveHelperView: null });
  }, [update]);
  // 三個動作都只在本幀認得出來的畫面上送那一個鍵（js/live_helper.js）；送不出去＝畫面已經變了，
  // 下一次重讀就會反映在面板上。送完把焦點還給終端機（面板不是 modal，鍵盤本來就該在 #t）。
  const runLiveAction = useCallback(
    (action) => {
      action(pttchrome);
      update({ liveHelperView: liveHelperFacts(pttchrome) });
      pttchrome.setInputAreaFocus?.();
    },
    [pttchrome, update],
  );
  const onLiveHelperStart = useCallback(
    () => runLiveAction(startLive),
    [runLiveAction],
  );
  const onLiveHelperLeave = useCallback(
    () => runLiveAction(leaveLive),
    [runLiveAction],
  );
  const onLiveHelperBell = useCallback(
    () => runLiveAction(toggleLiveBell),
    [runLiveAction],
  );

  const onPrefSave = useCallback(
    (values) => {
      update(onPrefSaveImpl(pttchrome, values));
    },
    [pttchrome, update],
  );
  // 全部重套（設回預設值、匯入備份）。notice＝關掉設定頁後顯示的一句話；設定頁蓋著時一般提示
  // 會被擋下，要先解除（之後 settingsOpen 的 effect 再設一次同樣的值）。
  const onPrefReset = useCallback(
    (values, notice) => {
      pttchrome.view.redraw(true);
      update(onPrefSaveImpl(pttchrome, values));
      if (!notice) return;
      pttchrome.view.setHintDialogCover(false);
      pttchrome.view.flashListHint(notice);
    },
    [pttchrome, update],
  );

  // 面板開著時：每半秒重讀本幀（實況計時、收到幾則、鈴聲、現在能不能開始），並把 End 鍵入口
  // （App.onLiveHelperEndKey，term_view.onKeyDown 在好讀之前問它）接上「開始實況」。
  // 面板關掉就解綁成 noop ⇒ End 回到原本的行為。
  const liveHelperShown = state.showsLiveArticleHelper;
  useEffect(() => {
    if (!liveHelperShown) {
      pttchrome.onLiveHelperEndKey = noop;
      return undefined;
    }
    pttchrome.onLiveHelperEndKey = () => {
      if (!startLive(pttchrome)) return false;
      update({ liveHelperView: liveHelperFacts(pttchrome) });
      return true;
    };
    const timer = setInterval(() => {
      const next = liveHelperFacts(pttchrome);
      setState((st) =>
        sameLiveHelperView(st.liveHelperView, next)
          ? st
          : { ...st, liveHelperView: next },
      );
    }, LIVE_HELPER_POLL_MS);
    return () => {
      clearInterval(timer);
      pttchrome.onLiveHelperEndKey = noop;
    };
  }, [liveHelperShown, pttchrome, update]);

  // App 選字列的「這則推文」（js/native_select.js）：開長按推文的那個選單。
  useEffect(() => {
    pttchrome.openContextMenuAt = ({ target, x, y }) =>
      openMenu(
        {
          target,
          clientX: x,
          clientY: y,
          pageX: x + window.scrollX,
          pageY: y + window.scrollY,
        },
        true,
      );
    return () => {
      pttchrome.openContextMenuAt = noop;
    };
  }, [pttchrome, openMenu]);

  // Global listeners for opening/closing the menu and its hotkeys. Mounted once;
  // the callbacks are stable (deps are pttchrome + the stable `update`).
  useEffect(() => {
    const bbsWindow = document.getElementById("BBSWindow");
    const contextMenuHandler = (event) => onContextMenu(event);
    bbsWindow.addEventListener("contextmenu", contextMenuHandler, true);

    const clickHandler = () => onHide();
    window.addEventListener("click", clickHandler, false);

    const hotKeyUpHandler = (event) => {
      if (!stateRef.current.open) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.altKey || event.ctrlKey || event.shiftKey) {
        return;
      }
      const eventKey = EVENT_KEY_BY_HOT_KEY[event.keyCode];
      if (eventKey) {
        onMenuSelect(eventKey, event);
      }
    };
    window.addEventListener("keyup", hotKeyUpHandler, false);

    return () => {
      window.removeEventListener("keyup", hotKeyUpHandler, false);
      window.removeEventListener("click", clickHandler, false);
      bbsWindow.removeEventListener("contextmenu", contextMenuHandler, true);
    };
  }, [onContextMenu, onHide, onMenuSelect]);

  const {
    pageX,
    pageY,
    open,
    urlEnabled,
    normalEnabled,
    selEnabled,
    blacklistAuthorTarget,
    blacklistAuthorExists,
    userCardEnabled,
    followEnabled,
    followAuthorExists,
    blacklistTitleTarget,
    titleFollowKeyword,
    markReadTarget,
    markAllReadEnabled,
    boardMarkReadTarget,
    boardFavTarget,
    replyCommentTarget,
    editCommentFloor,
    commentFilterTarget,
    readLaterTarget,
    saveLocalEnabled,
    selectTextTarget,
    articleLinkEnabled,
    articleLinkRow,
    contextArticle,
    previews,
    quickSearchItems,
    quickSearchQuery,
    imageUploadEnabled,
    inputHelperEnabled,
    liveArticleHelperEnabled,
    longPushEnabled,
    composeEnabled,
    editPostEnabled,
    mailThreadTarget,
    longPushMaxBytes,
    showsLongPush,
    longPushPreflight,
    longPushProgress,
    longPushError,
    showsInputHelper,
    showsTitleBlacklist,
    titleListKey,
    titleBlacklistDraft,
    showsLiveArticleHelper,
    liveHelperView,
    showsSettings,
    showsSearch,
    searchKind,
    searchKinds,
    aidChoice,
    searchAidTarget,
    showsPalette,
    paletteCtx,
    prefJump,
    commandPaletteEnabled,
    commandPaletteKey,
    menuAnchor,
  } = state;

  // 長按／右鍵選單的外殼：手機＝bottom sheet，桌機＝游標旁的 Mantine Menu。項目清單
  // 與所有判斷共用（context_menu_entries.js、上面的 onContextMenu）。
  const MenuShell = mobile ? ContextSheet : DropdownMenu;

  return (
    <Fragment>
      <MenuShell
        pttchrome={pttchrome}
        open={open}
        onHide={onHide}
        pageX={pageX}
        pageY={pageY}
        urlEnabled={urlEnabled}
        normalEnabled={normalEnabled}
        selEnabled={selEnabled}
        quickSearchItems={quickSearchItems}
        quickSearchQuery={quickSearchQuery}
        authorBlacklistId={blacklistAuthorTarget}
        authorBlacklistExists={blacklistAuthorExists}
        userCardEnabled={userCardEnabled}
        followEnabled={followEnabled}
        authorFollowExists={followAuthorExists}
        titleBlacklistText={blacklistTitleTarget}
        titleFollowKeyword={titleFollowKeyword}
        replyCommentTarget={replyCommentTarget}
        editCommentFloor={editCommentFloor}
        commentFilterTarget={commentFilterTarget}
        readLaterTarget={readLaterTarget}
        saveLocalEnabled={saveLocalEnabled}
        selectTextTarget={selectTextTarget}
        markReadTarget={markReadTarget}
        markAllReadEnabled={markAllReadEnabled}
        boardMarkReadTarget={boardMarkReadTarget}
        boardFavTarget={boardFavTarget}
        menuAnchor={menuAnchor}
        articleLinkEnabled={articleLinkEnabled}
        articleLinkRow={articleLinkRow}
        imageUploadEnabled={imageUploadEnabled}
        inputHelperEnabled={inputHelperEnabled}
        liveArticleHelperEnabled={liveArticleHelperEnabled}
        longPushEnabled={longPushEnabled}
        composeEnabled={composeEnabled}
        editPostEnabled={editPostEnabled}
        mailThreadTarget={mailThreadTarget}
        contextArticle={contextArticle}
        previews={previews}
        onTitleBlacklistClick={onTitleBlacklistClick}
        onTitleFollowClick={onTitleFollowClick}
        onLongPushClick={onLongPushClick}
        onMenuSelect={onMenuSelect}
        onInputHelperClick={onInputHelperClick}
        onLiveArticleHelperClick={onLiveArticleHelperClick}
        onSettingsClick={onSettingsClick}
        commandPaletteEnabled={commandPaletteEnabled}
        commandPaletteKey={commandPaletteKey}
        onCommandPaletteClick={onCommandPaletteClick}
        onQuickSearchSelect={onQuickSearchSelect}
      />
      <Suspense fallback={null}>
        <InputHelperModal
          show={showsInputHelper}
          onHide={onInputHelperHide}
          onReset={onInputHelperReset}
          onCmdSend={onInputHelperCmdSend}
          onConvSend={onInputHelperConvSend}
        />
      </Suspense>
      <Suspense fallback={null}>
        <LiveHelperModal
          show={showsLiveArticleHelper}
          onHide={onLiveHelperHide}
          view={liveHelperView}
          onStart={onLiveHelperStart}
          onLeave={onLiveHelperLeave}
          onBell={onLiveHelperBell}
        />
      </Suspense>
      <TitleBlacklistModal
        show={showsTitleBlacklist}
        listKey={titleListKey}
        draft={titleBlacklistDraft}
        onHide={onTitleBlacklistHide}
        onConfirm={onTitleBlacklistConfirm}
      />
      <Suspense fallback={null}>
        <LongPushModal
          show={showsLongPush}
          maxBytes={longPushMaxBytes}
          preflight={longPushPreflight}
          imageUpload={pttchrome.imageUpload}
          onHide={onLongPushHide}
          onConfirm={onLongPushConfirm}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <LongPushProgressModal
        progress={longPushProgress}
        onCancel={onLongPushCancel}
      />
      <LongPushErrorModal
        error={longPushError}
        onHide={onLongPushErrorHide}
        onCopy={onLongPushCopyRest}
        onResumeRest={onLongPushResumeRest}
      />
      <UserCardModal
        state={userCard}
        onClose={() => pttchrome.userCard.close()}
        actions={(state) => userCardActions(pttchrome, state)}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <CommentEditModal
        state={commentEdit}
        onCancel={() => pttchrome.commentEdit.cancel()}
        onSend={(text) => pttchrome.commentEdit.send(text)}
        onDelete={() => pttchrome.commentEdit.remove()}
        onCopy={onLongPushCopyRest}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <Suspense fallback={null}>
        <SearchModal
          show={showsSearch}
          kind={searchKind}
          kinds={searchKinds}
          onHide={onSearchHide}
          onConfirm={onSearchConfirm}
          createBoardSearch={createBoardSearch}
          aidTarget={searchAidTarget}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <AidBoardChoiceModal
        choice={aidChoice}
        onHide={onAidChoiceHide}
        onCurrent={onAidChoiceCurrent}
        onPickBoard={onAidChoicePick}
        mobile={mobile}
        pttchrome={pttchrome}
      />
      <HelpMenu pttchrome={pttchrome} mobile={mobile} />
      <Suspense fallback={null}>
        <PrefModal
          show={showsSettings}
          onSave={onPrefSave}
          onReset={onPrefReset}
          jumpTarget={showsSettings ? prefJump : null}
          registerBack={registerSettingsBack}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <Suspense fallback={null}>
        <CommandPalette
          show={showsPalette}
          ctx={paletteCtx}
          onHide={onPaletteHide}
          onRun={runPaletteItem}
          mobile={mobile}
          pttchrome={pttchrome}
        />
      </Suspense>
      <DebugRecordNotice pttchrome={pttchrome} />
      <HomeDashboard
        pttchrome={pttchrome}
        onOpenSetting={onOpenSettingFromHome}
      />
      <WhatsNewCard pttchrome={pttchrome} />
      <UndoCards>
        <BlacklistUndoCard pttchrome={pttchrome} />
        <InboxClearUndo pttchrome={pttchrome} />
      </UndoCards>
      <CommentFilterBar pttchrome={pttchrome} />
      <SplitReader pttchrome={pttchrome} />
      <ArticleTools pttchrome={pttchrome} />
      <DesktopToolbar pttchrome={pttchrome} />
      <CommentBar pttchrome={pttchrome} />
      <ArticleNav pttchrome={pttchrome} />
      <BoardTabs pttchrome={pttchrome} />
      <SearchStatus pttchrome={pttchrome} />
      <FollowOnly pttchrome={pttchrome} />
      <ListHidden pttchrome={pttchrome} onOpenSetting={onOpenSettingFromHome} />
      <ListFastScroll pttchrome={pttchrome} />
      <EditorInput pttchrome={pttchrome} />
      <MobileAppBar pttchrome={pttchrome} />
      <AidBackButton pttchrome={pttchrome} />
      <FloorBackButton pttchrome={pttchrome} />
      <MessageInbox pttchrome={pttchrome} />
      <ActivitySlowNotice pttchrome={pttchrome} />
      <MobileToolbar
        pttchrome={pttchrome}
        hidden={modalOpen}
        onOpenSearch={onToolbarSearch}
        onOpenSettings={onToolbarSettings}
        queryMoreTools={queryToolbarTools}
        onMoreTool={onToolbarTool}
      />
      <SelectTextPage pttchrome={pttchrome} />
      <SavedReaderOverlay pttchrome={pttchrome} />
      <MailThread pttchrome={pttchrome} />
      <OfflineArticles pttchrome={pttchrome} />
      <ComposePage pttchrome={pttchrome} />
      <PostEditPage pttchrome={pttchrome} />
      <FavOrder pttchrome={pttchrome} />
      <ArticleFindBar pttchrome={pttchrome} />
    </Fragment>
  );
};

export default ContextMenu;
