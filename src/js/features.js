// @ts-check
// 週邊功能宣告表（架構 review A6「功能註冊表與明確的執行階段」）。
//
// 一個週邊功能＝App 上一個屬性（name，也是 owner 標籤）＋一個開關（pref，DEFAULT_PREFS 鍵；
// 故障停用時 `buf.addEventListener(…, { feature })` 登記的就是它）＋建構函式。App 建構子照陣列
// 順序建 ⇒ **陣列順序就是 settle 派發順序**（建構子裡註冊監聽）。
//
// 「順序有意義」寫在 `after`：列出必須先建好（先註冊 settle 監聽）的功能。createFeatures 建到這一項時
// 那些名稱還沒掛在 app 上就丟例外（開站即炸，unit 抓得到），不會靜默換了派發順序。每一組 after 也必須
// 列在 `tests/e2e/offline/listener_order.offline.spec.js` 的 BEFORE（真 boot 量派發順序），由
// `tests/unit/features_table.test.js` 對（兩邊不能各寫各的）。
//
// `after` 也可以指向核心流程（deepLinkController、reconnectResume 這類建構子裡直接 new 的），只要它們
// 在那一次 createFeatures 之前就建好。
//
// 三張表各是建構子裡本來就連在一起的一段，原地換成 createFeatures ⇒ 建構順序與搬之前完全相同。
// 中間夾的 installPullNextArticle／installWheelNextArticle 不是週邊功能物件（只掛 DOM 監聽、沒有 settle），
// 留在建構子裡。核心流程（listSession、aidNavigation…）不進表。草稿見共享資料夾
// research/plans/a6-feature-interface.md。

import { HomeDashboard } from './home_dashboard';
import { WhatsNew } from './whats_new';
import { RecentArticles } from './recent_articles';
import { MyPosts } from './my_posts';
import * as prefSync from './pref_sync';
import { SavedArticles } from './saved_articles';
import { ReadArticles } from './read_articles';
import { OfflineArticles } from './offline_articles';
import { SplitReader } from './split_reader';
import { ArticleTools } from './article_tools';
import { CommentDigest } from './comment_digest';
import { SelectTextPage } from './select_text_page';
import { ArticleFind } from './article_find';
import { FloorJump } from './floor_jump';
import { CommentBar } from './comment_bar';
import { SearchStatus } from './search_status';
import { FollowOnly } from './follow_only';
import { ListHidden } from './list_hidden';
import { ListFastScroll } from './list_fast_scroll';
import { EditorInput } from './editor_input';
import { ComposePage } from './compose_page';
import { PostEdit } from './post_edit';
import { FavOrder } from './fav_order';
import { MailThread } from './mail_thread';
import { NextArticle } from './next_article';
import { UnknownScreens } from './unknown_screens';
import { MessageInbox } from './message_inbox';
import { NewComments } from './new_comments';
import { ArticleNav } from './article_nav';
import { BoardTabs } from './board_tabs';
import { DesktopToolbar } from './desktop_toolbar';

/**
 * `settle: false`＝這個功能沒有 screenSettled 監聽者（只掛 DOM 事件或給別人呼叫），所以也沒有故障停用登記；
 * features_table.test.js 改查「它的檔案裡真的沒有 settle 監聽」。
 * `onClose`＝斷線收攤（選填）：App.onClose 經 closeFeatures 照表順序呼叫，每一個各自隔離（一個丟例外其餘照收）。
 * 跟著連線走的狀態才需要；其餘功能靠下一幀 settle 自己收起。可以回一句話，寫進斷線提示框。
 * @typedef {{ name: string, pref: string, create: (app: any) => any, after?: ReadonlyArray<string>, settle?: false, onClose?: (feature: any) => (string | null | void) }} FeatureDecl
 */

/**
 * 週邊功能多是 fork 來的舊式建構子（`function X(core) {}`＋`X.prototype = {…}`）。TypeScript 7（tsgo）不再把
 * JS 的這種寫法（連 JSDoc `@constructor`／`@class` 也不認）推成建構子 ⇒ 在 @ts-check 檔裡直接 `new X()` 會報
 * TS7009。表裡一律經這裡建立實例；哪天那些模組改成 `class` 就可以拿掉。
 * @param {any} Ctor
 * @param {...any} args
 * @returns {any}
 */
const construct = (Ctor, ...args) => new Ctor(...args);

/** 建構子裡 inputArea 之後那一段（首頁）。 @type {ReadonlyArray<FeatureDecl>} */
export const HOME_FEATURES = Object.freeze([
  // 首頁儀表板（主功能表上的我的最愛／最近看板面板）。要在 inputArea 之後（聽 #t 的按鍵收起面板）；
  // settle 排在 deep link／斷線回原處之後（使用者剛給的連結、斷線前的位置優先於首頁）。
  {
    name: 'homeDashboard',
    pref: 'enableHomeDashboard',
    create: (app) => construct(HomeDashboard, app),
    after: ['deepLinkController', 'reconnectResume'],
  },
  // 更新後的新功能介紹（首頁儀表板最上面／右下角小卡）。
  { name: 'whatsNew', pref: 'showWhatsNew', create: (app) => construct(WhatsNew, app) },
  // 最近讀過的文章＋稍後再讀（儀表板／指令面板／右鍵選單共用的清單）。稍後閱讀跨裝置同步
  // （read_later_sync.js）：pref_sync 的 snapshot 交雲端清單過來、變動由它寫回。
  {
    name: 'recentArticles',
    pref: 'enableRecentArticles',
    create: (app) =>
      construct(RecentArticles, app, undefined, {
        signedIn: () => !!prefSync.getUser(),
        upload: (/** @type {any} */ plan) => prefSync.saveReadLaterEntries(plan),
        subscribe: (/** @type {any} */ cb) => prefSync.registerOnCloudReadLater(cb),
      }),
  },
  // 我發過的文章（首頁列出來）：打開文章時作者是自己就記、「寫文章」頁發出去時由 compose_post 記。
  { name: 'myPosts', pref: 'enableMyPosts', create: (app) => construct(MyPosts, app) },
]);

/** 建構子裡我發過的文章（myPosts）之後那一段＝首頁表的後半，接著就是 PERIPHERAL_FEATURES。 @type {ReadonlyArray<FeatureDecl>} */
export const READING_FEATURES = Object.freeze([
  // 存到本機（P64）：存好讀累積頁到 IndexedDB、在唯讀頁打開。只掛 keydown／給選單呼叫，沒有 settle。
  { name: 'savedArticles', pref: 'enableSavedArticles', create: (app) => construct(SavedArticles, app), settle: false },
  // 搜尋讀過的文章：好讀看過的文字自動記在 IndexedDB，指令面板打字找得到。
  { name: 'readArticles', pref: 'enableReadArticleSearch', create: (app) => construct(ReadArticles, app) },
  // 離線文章清單頁：由斷線提示呼叫，沒有 settle。看過的文章另外看 enableReadArticleSearch（自己判斷）。
  { name: 'offlineArticles', pref: 'enableSavedArticles', create: (app) => construct(OfflineArticles, app), settle: false },
  // 寬螢幕雙欄閱讀（讀文章時左邊空白列出剛才的文章列表）。
  { name: 'splitReader', pref: 'enableSplitReading', create: (app) => construct(SplitReader, app) },
  // 文章工具側欄（好讀文章時右邊空白放 AID／推文統計／推文者／圖片牆）。
  { name: 'articleTools', pref: 'enableArticleTools', create: (app) => construct(ArticleTools, app) },
  // 側欄的「整理留言」（裝置端 AI，按了才跑，預設關）。
  { name: 'commentDigest', pref: 'enableCommentDigest', create: (app) => construct(CommentDigest, app) },
  // 手機「選取文字」頁（P81）：好讀文章的文字開成可原生選取的全螢幕頁。由「更多」呼叫，沒有 settle。
  { name: 'selectTextPage', pref: 'mobileSelectTextPage', create: (app) => construct(SelectTextPage, app), settle: false },
  // 手機文章內找字（P75）：好讀文章「更多」→ 找字，標亮並逐一跳到每一處。
  { name: 'articleFind', pref: 'mobileFindInArticle', create: (app) => construct(ArticleFind, app) },
]);

/** 建構子裡手機找字（articleFind）之後那一段。 @type {ReadonlyArray<FeatureDecl>} */
export const PERIPHERAL_FEATURES = Object.freeze([
  // 好讀文章底部常駐推文列（送出走長推文管線，App.openQuickPush）。
  { name: 'commentBar', pref: 'enableCommentBar', create: (app) => construct(CommentBar, app), onClose: (bar) => bar.onDisconnect() },
  // 搜尋狀態列（搜尋結果列表上方的條件與筆數）。
  { name: 'searchStatus', pref: 'enableSearchStatus', create: (app) => construct(SearchStatus, app) },
  // 只看關注（文章列表右上角的切換鈕）。
  { name: 'followOnly', pref: 'enableFollowOnly', create: (app) => construct(FollowOnly, app) },
  // 文章都被黑名單藏起來時說一聲（只有列表好讀會把列收掉）。
  { name: 'listHidden', pref: 'enableEasyReadingList', create: (app) => construct(ListHidden, app) },
  // 列表快速捲動把手（P30）：捲動列表好讀時右緣出現，拖動不送鍵、放開跳號。
  { name: 'listFastScroll', pref: 'enableListFastScroll', create: (app) => construct(ListFastScroll, app) },
  // 編輯器輸入框（P27）：PTT 編輯器畫面用一般文字框打字，按插入走貼上漏斗。
  { name: 'editorInput', pref: 'enableEditorInput', create: (app) => construct(EditorInput, app) },
  // 點留言裡的 >>12 跳到那一樓（只捲好讀的視口）。
  { name: 'floorJump', pref: 'enableFloorJump', create: (app) => construct(FloorJump, app) },
  // 「寫文章」頁：在自己的頁面寫，草稿存這台，寫好發到看板。由選單、指令面板、斷線提示呼叫，沒有 settle。
  {
    name: 'composePage',
    pref: 'enableComposePage',
    create: (app) => construct(ComposePage, app),
    settle: false,
    onClose: (page) => page.onDisconnect(),
  },
  // 修改自己發過的文章：由選單呼叫，沒有 settle。
  { name: 'postEdit', pref: 'enablePostEdit', create: (app) => construct(PostEdit, app), settle: false, onClose: (e) => e.onDisconnect() },
  // 整理我的最愛的順序：由首頁的「整理」呼叫，沒有 settle。
  { name: 'favOrder', pref: 'enableFavOrder', create: (app) => construct(FavOrder, app), settle: false, onClose: (o) => o.onDisconnect() },
  // 跟同一個人往來的信排成一串。看過的信只放記憶體，斷線就清掉（下次登入可能是別的帳號）。
  { name: 'mailThread', pref: 'enableMailThread', create: (app) => construct(MailThread, app), onClose: (t) => t.clear() },
  // 讀完接著讀下一篇（好讀文末的下一篇標題卡）。
  { name: 'nextArticle', pref: 'enableNextArticleCard', create: (app) => construct(NextArticle, app) },
]);

/** 建構子裡下一篇手勢（installPull／WheelNextArticle）之後那一段。 @type {ReadonlyArray<FeatureDecl>} */
export const LATE_PERIPHERAL_FEATURES = Object.freeze([
  // 水球／系統訊息收件匣（這次連線收到的水球與廣播，鈴鐺打開看）。收件匣跟著連線走：斷線清空。
  {
    name: 'messageInbox',
    pref: 'enableMessageInbox',
    create: (app) => construct(MessageInbox, app),
    onClose: (inbox) => inbox.reset(),
  },
  // 新推文標記（重開讀過的文章，上次讀完之後的推文前面一條灰線）；term_view 畫好讀累積頁時
  // 經 app.newComments.rowFor 問那一列。
  { name: 'newComments', pref: 'markNewComments', create: (app) => construct(NewComments, app) },
  // 導覽軸：下緣要扣掉推文列 ⇒ 同一個 screenSettled 推文列要先更新。
  { name: 'articleNav', pref: 'enableArticleNav', create: (app) => construct(ArticleNav, app), after: ['commentBar'] },
  // 看板分頁。
  { name: 'boardTabs', pref: 'enableBoardTabs', create: (app) => construct(BoardTabs, app) },
  // 電腦版工具列（終端機右邊空白的一欄按鈕）。建構時訂閱側欄、稍後閱讀與收件匣的變化 ⇒ 排在它們後面
  // （settle 派發順序無所謂：它們一變就會通知）。
  { name: 'desktopToolbar', pref: 'enableDesktopToolbar', create: (app) => construct(DesktopToolbar, app) },
  // PTT 改版後認不出來的留言：把那一頁記在這台裝置，設定裡可以存檔。不改畫面、不送鍵。
  { name: 'unknownScreens', pref: 'enableUnknownScreens', create: (app) => construct(UnknownScreens, app) },
]);

/** 所有宣告表（給守護測試逐一對）。 */
export const ALL_FEATURE_TABLES = Object.freeze([
  HOME_FEATURES,
  READING_FEATURES,
  PERIPHERAL_FEATURES,
  LATE_PERIPHERAL_FEATURES,
]);

/**
 * 照表順序建，掛到 app[name]。`after` 列的功能必須已經建好，否則丟例外。
 * @param {any} app
 * @param {ReadonlyArray<FeatureDecl>} list
 */
export function createFeatures(app, list) {
  for (const f of list) {
    for (const dep of f.after || []) {
      if (app[dep] == null) throw new Error(`features: ${f.name} 要排在 ${dep} 之後，但 ${dep} 還沒建`);
    }
    app[f.name] = f.create(app);
  }
}

/**
 * 斷線收攤：照表順序呼叫有 onClose 的功能，每一個交給 run(name, fn) 包起來（App.onClose 傳 runIsolated 的包裝）。
 * 沒建起來的（app[name] 不在）略過。回傳各功能要寫進斷線提示框的話。
 * @param {any} app
 * @param {(label: string, fn: () => void) => void} run
 * @returns {string[]}
 */
export function closeFeatures(app, run) {
  /** @type {string[]} */
  const notices = [];
  for (const table of ALL_FEATURE_TABLES) {
    for (const f of table) {
      const close = f.onClose;
      const feature = app[f.name];
      if (close && feature != null)
        run(f.name, () => {
          const notice = close(feature);
          if (notice) notices.push(notice);
        });
    }
  }
  return notices;
}
