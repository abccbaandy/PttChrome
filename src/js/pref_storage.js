// Preference storage layer (localStorage). Extracted from PrefModal so that
// non-React modules (main.js, pref_sync.js) can read/write prefs without
// importing a component module.

import { readJson, writeJson } from "./user_data";

export const DEFAULT_PREFS = {
  // general
  //dbcsDetect    : false,
  // 安全模式「全部用原生」：PTT 改版、增強功能認錯畫面時的一鍵逃生門。開著時
  // NATIVE_SAFE_MODE_KEYS 在**讀取端**一律當成關（effectivePrefs），各自的 pref
  // 原封不動 ⇒ 關掉安全模式就回到使用者原本的設定。預設關。
  nativeSafeMode: false,
  enablePicPreview: true,
  // 預覽圖載「剛好夠用」的縮圖（目前只有 X／twimg，js/image_fit.js）。關＝一律原圖。
  // 一個 byte 都不送 PTT ⇒ 不在安全模式名單。重新整理後生效（預覽有 module cache）。
  imageFitScreen: true,
  // 好讀文章裡的圖片／影片／網頁預覽卡自動載入。關＝任何網路都改放「開圖」按鈕、點了才載
  // （js/image_load_gate.js）。不送 PTT ⇒ 不在安全模式名單。
  autoLoadArticleImages: true,
  // Android App 用行動數據／計費網路時，好讀不自動開圖，改在圖片連結下放「開圖」按鈕
  // （js/image_load_gate.js）。網路判定由 APK 原生回報，App 以外永遠不作用。不送 PTT ⇒ 不在安全模式名單。
  tapToLoadImagesOnMobileData: true,
  // P109 文章裡的 YouTube／Twitch clip 先放縮圖，點了才載播放器（js/video_facade.js）。
  // 一個 byte 都不送 PTT ⇒ 不在安全模式名單。
  videoThumbFirst: true,
  // P110 文章裡的一般網頁連結下面放預覽卡（標題＋縮圖＋網站名，經圖片代理 Worker `/og` 抓，
  // js/link_card.js）。圖片代理關著時也不抓。一個 byte 都不送 PTT ⇒ 不在安全模式名單。
  linkPreviewCard: true,
  enableNotifications: true,
  // 水球／系統訊息收件匣（js/message_inbox.js）：這次連線收到的水球與廣播留在鈴鐺裡。
  // 只看收到的資料、一個 byte 都不送 ⇒ 不在安全模式名單內。
  enableMessageInbox: true,
  // 文章好讀模式：整篇累積成一份可自由捲動的長頁（見 docs/easy-reading.md）。
  // **2026-09 起預設開**（功能已成熟，且是本專案與原版 term.ptt.cc 最主要的差異）。
  // 關掉＝逐位元回到原生的一次一頁，逃生門仍在設定頁。
  enableEasyReading: true,
  // List easy reading (v4): accumulate the board article list across pages into
  // one scrollable ASCENDING list (older→newer, like native) so blacklisted rows
  // can be removed entirely (no blank gaps). Engages on entering a board list.
  // **2026-09 起預設開**，理由與政策同 enableEasyReading（功能已成熟）。
  enableEasyReadingList: true,
  // 看板列表平滑捲動（js/board_list_session.js）：把 PTT 一頁 20 列的看板列表累積
  // 成一整段序列畫進捲動視口，捲動交給瀏覽器 —— 與文章列表好讀同一套引擎。
  // **只作用於「我的最愛」與「分類看板」的子分類**（footer 指紋，board.c:1279-1290）；
  // 全部看板／熱門看板／「新文章」模式一律維持原生的一次一頁。
  // **2026-09 起預設開**，與 enableEasyReading／enableEasyReadingList 同一套政策
  // （功能已成熟）。關掉＝那兩類看板列表回到原生的一次一頁。
  enableBoardListSmoothScroll: true,
  // 非導覽操作結束後自動切回好讀（list_session.js / board_list_session.js）。
  // 兩件事由這一顆開關同時管（它們是同一個承諾的兩半，拆兩顆會出現「A 類凍結但
  // B 類不回復」這種沒人想要的中間態）：
  //   L1 A 類鍵（[ ] = \ + - < > , . { } t／看板列表的 t v V）走凍結交易，全程不切原生
  //   L2 B 類鍵（/ v s Ctrl-P 子畫面…）操作完成、畫面靜下來之後自動回好讀
  // **預設開**：它是上面兩個 pref 的子功能，母開關開著時它就該跟著生效，
  // 預設關等於沒做。關掉＝逐位元回到 2026-09-03 之前（黏性原生：開文／離板
  // 才回好讀），這是使用者拍板的逃生門 —— 判定類功能的最後一道防線就是設定開關。
  enableListNativeAutoResume: true,
  // 列表忙時點的那一下不要丟（js/list_pending_click.js，P47）：到底／跳號／補頁接合／原地重整
  // 這類凍結交易中點文章，記住最後點的那篇，交易結束還對得上（同編號、同作者同主題）就替使用者開。
  // 會替使用者送開文鍵 ⇒ 在安全模式名單內。
  queueListClickWhenBusy: true,
  // 跳過進板畫面（js/board_note_skip.js）：從看板列表／選擇看板進板時，進板公告
  // （含動畫）由程式代按一鍵收掉，直接落在文章列表。預設開；文章列表按 `b` 看
  // 進板畫面不受影響。
  skipBoardEntryScreen: true,
  // 說明選單好讀（js/help_menu.js）：新版 h 說明選單改成一次列出全部指令的彈窗
  // （手機 bottom sheet），會替使用者送 PgDn 補頁。是文章好讀的子開關：
  // enableEasyReading 關著時一律原生（沿用原本的行為）。預設開。
  enableHelpMenuPopup: true,
  reconnectResume: true,
  // Android App 換網路造成的斷線自動重連一次（js/network_reconnect.js）。關掉＝照一般斷線提示，
  // 由使用者自己按重新連線。不改寫畫面、不送鍵 ⇒ 不在安全模式名單內。
  reconnectOnNetworkChange: true,
  // 開站回到上次的地方（js/reconnect_resume.js）：分頁切到背景／關掉時存書籤（本機、不上雲），
  // 下次開站登入後倒數、可取消，再替使用者送鍵回去 ⇒ 在安全模式名單內。預設開。
  resumeLastPlace: true,
  // 首頁儀表板（js/home_dashboard.js）：主功能表上蓋一層我的最愛／最近看板／新信面板，
  // 打開時快取過期會自己去抓一次我的最愛（Ctrl+Z f → q）⇒ 在安全模式名單內。
  enableHomeDashboard: true,
  // 首頁「我的最愛」多一顆「整理」（js/fav_order.js）：在自己的頁面排順序，按「存回 PTT」替使用者照著搬
  // ⇒ 在安全模式名單內。
  enableFavOrder: true,
  // 更新後的新功能介紹（js/whats_new.js）：換新版後在首頁儀表板最上面（儀表板沒開就是右下角小卡）列出新功能。
  // 只改顯示、不送鍵 ⇒ 不在安全模式名單內。
  showWhatsNew: true,
  // 最近讀過／稍後閱讀（js/recent_articles.js）：記下讀過的文章（只讀文末網址列）、右鍵收進
  // 稍後閱讀，首頁儀表板與指令面板點了開回去。記的時候不送鍵；開回去是使用者按的 ⇒ 不在安全模式名單內。
  enableRecentArticles: true,
  // 我發過的文章（js/my_posts.js）：打開自己的文章、用「寫文章」頁發文時記下來，首頁列出、點了開回去。
  // 記的時候不送鍵；開回去是使用者按的 ⇒ 不在安全模式名單內。
  enableMyPosts: true,
  // 離線文章（P64，saved_articles.js）：好讀文章存在這台裝置、不連線也能讀。不同步。
  enableSavedArticles: true,
  // 搜尋讀過的文章（js/read_articles.js）：好讀看過的文章把文字記在這台裝置，指令面板打字找得到。
  // 不送鍵、不同步、不進設定備份。
  enableReadArticleSearch: true,
  // 稍後閱讀跨裝置同步（read_later_sync.js）：只在登入雲端同步時有作用，增刪都同步。
  syncReadLater: true,
  // 分享到 PttChrome（P69，deep_link.js）：別的 App 分享的文字裡有文章連結就開文。跳文本身就是
  // 既有 deep link（使用者主動分享過來）⇒ 不在安全模式名單內。
  enableShareTarget: true,
  // 最近讀過開回去時接著上次讀到的地方（js/recent_articles.js，P49）：AID 跳文落地後只捲視口，
  // 不多送鍵 ⇒ 不在安全模式名單內。
  resumeRecentArticles: true,
  // 看板分頁（js/board_tabs.js）：文章列表上方一排最近去過的看板，點一下替使用者送
  // s<板>⏎ 切板 ⇒ 在安全模式名單內。
  enableBoardTabs: true,
  // 寬螢幕雙欄閱讀（js/split_reader.js）：讀文章時在終端機左邊的空白列出剛才的文章列表，
  // 點一篇會替使用者送 ← → <編號>⏎ → ⏎ 換文 ⇒ 在安全模式名單內。
  enableSplitReading: true,
  // 文章工具側欄（js/article_tools.js）：好讀文章時在終端機右邊的空白放 AID／推文統計／
  // 推文者／圖片牆。資料全取自累積頁、跳列只捲視口，一個 byte 都不送 ⇒ 不在安全模式名單內。
  enableArticleTools: true,
  // 電腦版工具列（js/desktop_toolbar.js）：終端機右邊空白的一欄按鈕，項目都是右鍵選單裡本來就有的。
  // 使用者按了才動作 ⇒ 不在安全模式名單內。
  enableDesktopToolbar: true,
  // 文章導覽軸（js/article_nav.js）：好讀文章終端機右緣的細軸，標出推文開始／新推文／提到我／
  // 圖片與目前看到哪，點或拖就捲過去。只捲視口、一個 byte 都不送 ⇒ 不在安全模式名單內。
  enableArticleNav: true,
  easyReadingFooterProgress: true,
  // 讀完接著讀下一篇（js/next_article.js）：好讀文末放下一篇的標題卡，點了才替使用者送
  // ← → <編號>⏎ → ⏎ 換文 ⇒ 在安全模式名單內。
  enableNextArticleCard: true,
  // 它的子開關：卡片下面再列同主題的上一篇／下一篇（next_article.js#sameSubjectEntryFrom，P28）。
  // 母開關關掉（含安全模式）時卡片整個不出現，這列也就不存在。
  nextArticleSameSubject: true,
  // Target number of VISIBLE (non-blacklisted) rows the background prefetch
  // accumulates before stopping; continuation is demand-driven (navigate near
  // an edge). 0 disables the background fill (current page + demand only).
  // 看板列表平滑捲動共用這個目標值（同一種「先抓多少列」的取捨）。
  easyReadingListPrefetchCount: 200,
  // Live 文（作者還在更新）收到新內容時自動跳到最後一頁。預設開：追 Live 文時
  // 停在舊的一頁沒有意義，不追的人也只有在畫面真的被 server 推新內容時才會動到。
  endTurnsOnLiveUpdate: true,
  // 選取文字即自動複製到剪貼簿（終端機慣例）。預設開：BBS 上「選起來就是要複製」，
  // 而且選取本身不會有別的用途。實作在 pttchrome.jsx#onMouseUp。
  copyOnSelect: true,
  // 複製文章時，被 PTT 每 78 欄切開的同一段不帶換行（render/copy_paragraphs.js）。只改剪貼簿、畫面不變、
  // 不送鍵 ⇒ 不在安全模式清單。
  copyJoinParagraphs: true,
  // 終端機提示音：PTT 送 BEL（^G）時嗶一聲（captcha／棋類／水球等）。預設開啟，
  // 與真實終端機一致；bell.js 有 150ms 節流，連發不會變成噪音。
  enableBell: true,
  antiIdleTime: 180,
  lineWrap: 78,
  // Easy reading: pressing this key jumps to the post bottom and switches back to
  // native mode (so native in-post search '/' becomes usable). Toggle off to let the
  // key fall through to the native terminal instead. Key value is an e.key string.
  easyReadingEndSwitchNative: true,
  easyReadingEndSwitchKey: "F8",
  // 好讀文章的搜尋交給瀏覽器：Ctrl+F 不攔截（開瀏覽器尋找列）、`/` 改顯示提示。
  // 關掉＝舊行為（Ctrl+F 本地翻頁、`/` 送 PTT 原生搜尋）。理由見
  // easy_reading.js#easyReadingFindKeyAction。
  easyReadingBrowserFind: true,
  // AID 跳文後「返回原文」的快捷鍵（e.key 字串）。預設 F9：F 鍵送不到 PTT
  // （term_keyboard 的 KeyMap 沒有它們，keyEventToBytes 回 null），而 Chrome 已
  // 佔用 F1/F3/F5/F6/F7/F10/F11/F12，F8 又給了 easyReadingEndSwitchKey。
  aidNavBackKey: "F9",
  // 「複製本篇連結」（deep link）的快捷鍵。預設 F2：上面那串被 Chrome 佔用的
  // F 鍵之外，F8/F9 又已經給了上面兩個功能，剩下的就是 F2/F4。
  deepLinkCopyKey: "F2",
  // 文章裡「複製本篇連結」一列三顆（P93：PTT 網址／AID／分享連結；右鍵選單、手機長按
  // 選單、「更多」面板）。三顆走同一條 AID 解析（deep_link_controller）：讀得到文末網址列
  // 就免費換算，否則照舊按 Q（跟原本那一項一樣）。使用者自己點才動、沒有新的送鍵方式
  // ⇒ 不在安全模式名單（同原本的「複製本篇文章連結」）。關＝只有原本那一項。
  articleCopyLinkRow: true,
  // 「跳到第一篇未讀」（文章列表，docs/unread-jump.md）的快捷鍵。預設 F7（使用者指定）：
  // Chrome 的 F7 是「鍵盤瀏覽模式」對話框，keydown 被 preventDefault 就不會出現。
  unreadJumpKey: "F7",
  // 跳到第一篇未讀的畫面回饋（P83／P84，js/unread_jump_ui.js）：找的過程顯示進度卡＋取消、
  // 落地後標出「以下未讀」分界。只畫浮層、取消只是不再往上翻＋跳回原本那篇 ⇒ 不在安全模式名單。
  unreadJumpProgress: true,
  unreadJumpDivider: true,
  // 指令面板（js/command_palette.js）：一個輸入框整合進板、貼網址開文、搜尋、各功能與
  // 設定項。快捷鍵預設 F4：上面那串之外剩下的 F 鍵；Ctrl+K 不行（pttbbs 編輯器／輸入欄／
  // pager 都在用）。只在按下快捷鍵／點右鍵選單時才動 ⇒ 不在安全模式名單內。
  enableCommandPalette: true,
  commandPaletteKey: "F4",
  // 指令面板空白時列出最近去過的看板與我的最愛、打板名開頭時排最前（command_palette.quickBoardItems）。
  paletteQuickBoards: true,
  // 「錄製」鈕（js/debug_record_control.js）：收在「⋯」／手機「更多」裡，任何畫面都有，按了才開始錄。
  // 預設開：問題發生時才去設定頁找開關，現場已經沒了。不替使用者送鍵 ⇒ 不在安全模式名單。
  enableRecordButton: true,
  // 背景自動錄製最近 3 分鐘：環形緩衝只在記憶體、不上傳，存檔要使用者自己按。預設開，所以
  // 密碼與驗證碼送出當下就換掉、不進緩衝（debug_recorder_logic.js「密碼不進錄製檔」），捲動也節流。
  // 舊 key bgDebugRecord（預設關）不沿用：開過設定頁的人都存著當時的預設值 false，翻預設對他們無效
  //（同 cursorRowBackground 的註解）。
  enableBgRecord: true,
  // 認不出的畫面（js/unknown_screens.js）：文章裡像留言、卻認不出來的那一頁記在這台裝置，設定裡可以存檔。
  enableUnknownScreens: true,
  // 重新整理（docs/screen-refresh.md）：F5／⌘R 在看板列表、文章列表、文章裡改成
  // 重整 PTT 畫面（其他畫面照舊交給瀏覽器）。瀏覽器網址列旁的重新整理按鈕頁面攔不到。
  refreshKeyIntercept: true,
  // 兩次重新整理至少相隔幾秒（0 ＝不限制）。pttbbs 開源碼查無讀取頻率限制，這是保守預設。
  refreshMinIntervalSec: 5,
  // 外部連結被**這個**分頁接手時（人在別的分頁）發出通知：標題閃爍 + 系統通知。
  // 刻意不複用 enableNotifications —— 那個的文案是「啟用水球通知」，而且在
  // App.onData 實際是當「要不要解析水球封包」的閘門在用；騷擾曲線也不同（水球
  // 高頻、可能被刻意關掉；交接低頻且可操作，不通知等於功能靜默失效）。
  // 頁內橫幅提示不受此開關控制（成本為零，且是切回來後唯一的痕跡）。
  deepLinkHandoffNotify: true,
  // 畫面下方的一般狀態提示（讀取中、已切至原生、推文已送出…）。給新手看懂當下發生
  // 什麼事；熟手可關。**錯誤提示（逾時切原生、操作失敗）不受影響**，永遠顯示且紅底。
  // 分級見 status_hint.js。
  showStatusHints: true,

  // Connection proxy: when on, connect through proxyUrl instead of DEFAULT_SITE so
  // users behind a block can reach PTT without installing anything. proxyUrl may be a
  // bare host (a wsstelnet:// scheme and /bbs path are filled in, see main.js) or a
  // full ws(s)telnet:// URL.
  // **空字串 = 用內建的公用 relay**（util.js#DEFAULT_PROXY_HOST，UI 拿它當
  // placeholder）。不把預設值寫進欄位，使用者才能把自訂位址整段刪掉回到預設，而不是
  // 刪成一個「開著卻沒有位址」的空設定。同理見 imgurProxyUrl。
  useProxy: false,
  proxyUrl: "",
  // 與 PTT 之間的線路編碼：'big5'｜'utf8'（js/wire_charset.js）。UTF-8 時 Big5 收不下的字
  // 在格子裡存成 Unicode（js/unicode_cells.js），並靠回應 logind 的 CPR 偵測讓 server 切過去。
  // 預設 big5（現況最穩）；utf8 是為 PTT 未來放棄 Big5 預先準備。重連後生效。
  connectionEncoding: "big5",
  // 連線協議（docs/ssh.md）：'websocket'（預設，現行 telnet over WebSocket）｜'ssh'（經 relay
  // 轉送 TCP ptt.cc:22，SSH 在頁面裡解開，relay 看不到帳密）。sshRelayUrl 空白＝公用 relay
  //（util.js#DEFAULT_SSH_RELAY_HOST，UI 拿它當 placeholder，理由同 proxyUrl）。
  // 兩個都是**本機專屬**（pref_sync_logic.js#LOCAL_ONLY_PREF_KEYS）：自架 relay 是
  // ws://127.0.0.1，同步到別台就連不上；協議能不能用也看這台機器的網路。重連後生效。
  connectionProtocol: "websocket",
  sshRelayUrl: "",

  // imgur 圖片快取代理。**預設開**（與上面的 BBS proxy 相反）：imgur 的 CDN 把台灣
  // 流量導到美西，同一張圖 20 次取樣有 4～5 次卡住 9～24 s，代理實測 stall 0/20；
  // 多數人不會去翻設定，預設關等於功能沒人用。median 幾乎不變，賣點是「不再卡住」
  // 不是「更快」。額度的計費單位是**回源次數**（快取命中時 Worker 不執行），加上
  // PTT 熱門文重複率高 ⇒ 100k/day 的消耗遠低於直覺。額度用盡或 Worker 掛掉時
  // srcset 會自動退回 i.imgur.com（見 image_proxy.js#imgurCandidates），不會更差。
  // 隱私：代理由專案方持有，會看到「哪個 IP 在看哪張圖」（Worker 不留任何 log），
  // 設定 UI 有明確揭露文字。量測見 docs/imgur-latency-research.md。
  // 空字串 = 用專案方的 Worker（image_proxy.js#DEFAULT_IMGUR_PROXY_BASE，UI 拿它當
  // placeholder），理由同 proxyUrl。
  //
  // 2026-09 起 useImgurProxy 升格為**圖片代理總開關**（涵蓋 imgur／twimg／catbox／tenor），
  // 各站再各有一個開關（image_proxy.js#IMAGE_PROXY_SITES）。總開關刻意沿用舊 key：
  // 本 repo 沒有 pref 遷移，改 key 會讓以前為隱私關掉代理的人被新 key 的預設值
  // 重新打開；沿用它則新站台對他們也維持關閉。imgurProxyUrl 同理沿用（已是共用位址）。
  useImgurProxy: true,
  imgurProxyUrl: "",
  imageProxyImgur: true,
  imageProxyTwimg: true,
  imageProxyCatbox: true,
  imageProxyTenor: true,

  // 開站快取（public/sw.js、js/open_cache.js、docs/open-cache.md）：Service Worker 讓帶 hash
  // 的程式檔直接用這台裝置存的那份，開站只問網頁本身一次。預設開；關掉＝unregister＋清 cache，
  // 回到瀏覽器自己逐檔確認。一個 byte 都不送 PTT ⇒ 不在安全模式名單。
  enableOpenCache: true,

  // 滑鼠（設定頁的「滑鼠」分頁）。決策層是純函式 js/mouse_regions.js，合約與
  // 舊→新 key 對照見 docs/mouse.md。
  //
  // useMouseBrowsing 是**真正的總開關**：關掉之後移動底色、左鍵、中鍵、滾輪全部
  // 失效（改版前中鍵與滾輪根本不看它，只關得掉一半）。既然它現在管得住全部，
  // 預設就得是 true，否則滾輪翻頁這類本來預設就會動的功能會憑空消失。
  // 文章裡的連結與圖片**不受它影響**，永遠可以點。
  useMouseBrowsing: true,
  // 游標底色。三個 pref 共用同一條渲染管線，決策在 js/cursor_highlight.js：
  //   mouseBrowsingHighlight       滑鼠停留的那一列上底色（需 useMouseBrowsing）
  //   keyboardCursorHighlight      鍵盤操作時把游標所在列上底色（原生：真游標列
  //                                buf.cur_y，只在選單／列表；列表好讀：虛擬游標列）
  //   mouseBrowsingHighlightColor  兩者共用的顏色 index → color.css 的 b1..b15
  // UI 分處兩個分頁（滑鼠那條在「滑鼠」分頁、鍵盤那條與色票在「一般」分頁），
  // 但底層是同一條管線。key 名稱刻意保留 mouseBrowsing 前綴（雖然現在不只滑鼠
  // 用）：改名等於要為本機與 Firestore 兩邊寫遷移，換不到任何行為。
  mouseBrowsingHighlight: true,
  keyboardCursorHighlight: true,
  mouseBrowsingHighlightColor: 2,
  // 游標所在列的**樣式層**（上面三個是「哪一列」的來源層，兩層正交）：
  //   cursorRowBrighten    整列提亮、背景不動 —— 還原 pttbbs e18a7182 的
  //                        grayout(row,row+1,GRAYOUT_COLORBOLD)＝整列 FTATTR_BOLD
  //                        (ESC[1m)。本專案 TermChar.getFg() 就是 bright ? fg+8 : fg，
  //                        所以「提亮一階」＝ q0..q7 換成 q8..q15 的色值（css/color.css
  //                        的 .cursorBrighten）。預設開：不遮住任何字、也不吃掉 PTT
  //                        自己畫的反白色塊，比整片底色安靜。
  //   cursorRowBackground  整列上底色（顏色沿用 mouseBrowsingHighlightColor）。
  //                        預設關 —— 改用提亮之後它變成可選的加強樣式；兩個可以同時開。
  // **為什麼底色要開新 key 而不是把 keyboardCursorHighlight 翻成 false**：
  // readValuesWithDefault 是 {...DEFAULT_PREFS, ...localStorage} 淺層合併，而
  // PrefModal 關閉時整包 writeValues ⇒ 任何開過一次設定頁的人 localStorage 裡已經有
  // 舊 key 的舊值，翻預設對他們完全無效。開新 key 是唯一能讓既有使用者也拿到新預設的做法
  // （本 repo 刻意沒有 pref 遷移機制，見 docs/mouse.md「舊 → 新 key 對照」）。
  cursorRowBrighten: true,
  cursorRowBackground: false,
  // 左鍵：列表點標題欄開文章／進看板 + 文章內點左側離開 + 自訂滑鼠指標圖示。
  // 單一開關，不再是「送 Enter／送右方向鍵」那種按鍵層級的設定。
  mouseLeftClick: true,
  // 點擊範圍（2026-10 取代舊的 mouseMisclickGuard 開關，issue #56；舊 key 不遷移，
  // 理由同 docs/mouse.md「舊 → 新 key 對照」）。決策在 mouse_regions。
  //   mouseListClickStart  文章列表從哪一欄起可點（＝底色起始欄）：
  //                        push 推文數 / date 日期 / author 作者 / title 標題
  //   mousePushClickStart  推文列可點區（點了高亮同一推文者）起點：author / content
  //   mousePushClickEnd    同上終點：content 內容結尾 / date 日期 / time 行尾
  // 預設「列表從作者起、推文只有內容文字」：推文列左側 0-6 欄留給退出帶、右側
  // IP／日期／時間留給邊緣翻頁。跟著 useMouseBrowsing 走（resolveMouseGates.clickRange）。
  mouseListClickStart: "author",
  mousePushClickStart: "content",
  mousePushClickEnd: "content",
  // 邊緣翻頁區（預設開）：頂列＝第一頁(Home)、底列＝最後一頁(End)、右緣上半／下半
  // ＝上一頁／下一頁；文章內沒有右緣帶，改成整片上半／下半翻頁、底列 End。
  // 2026-09 從 term.ptt.cc 原版找回來的功能（004c2c9 曾整組移除，理由是「沒有任何
  // 提示」）—— 現在配 hover 提示帶＋自訂指標，且可以在這裡關掉。
  // 三種 render 分支的語意各自沿用鍵盤路徑：原生送 PgUp/PgDn/Home/End 給 PTT，
  // 兩種好讀模式是捲動。**主功能表不套用**（PTT 端那裡的 Home/End 是「上下一項」，
  // 見 mouse_regions.listEdgeRegion）。跟著 useMouseBrowsing 走。
  mouseEdgePaging: true,
  // 功能鍵可點（預設開）：把畫面上的 `[d]刪除` / `(y)回應` 這類提示變成按鈕，
  // 點下去＝送出那個按鍵。只認**單一按鍵**的括號組（解析見 js/footer_keys.js），
  // `(v/V)` `(=[]<>)` 這種多鍵組維持純文字。
  // 跟著 useMouseBrowsing 走（設定頁 disabled，term_view 也一併 gate）。
  mouseFunctionKeys: true,
  // 中鍵：0=關閉 1=貼上 2=左方向鍵。**與舊 mouseMiddleFunction 的值域不同**
  // （舊的 1 是 Enter），刻意不做遷移，見 docs/mouse.md。
  // 預設 2（左方向鍵＝回上一層）：BBS 的「返回」是最高頻的操作，而中鍵貼上在
  // 這個 client 幾乎沒有用武之地（要輸入的場合都在 PTT 自己的編輯器裡）。
  mouseMiddleClick: 2,
  // 滾輪：0=關閉 1=上下頁。舊版有三組設定（素滾／按住右鍵／按住左鍵）× 四種動作，
  // 全部收斂成這一個。文章好讀模式一律交給瀏覽器捲動，不受此設定影響。
  mouseWheel: 1,
  // 滾輪平滑捲動（預設開）：**兩種列表的好讀畫面共用**（文章列表好讀 ＋ 看板列表
  // 平滑捲動）—— 語意在兩者完全同構，故刻意不開第二個滾輪開關。開＝body 視口
  // （render/screen.js 的 .listBodyView）走 overflow-y:auto，捲動完全交給瀏覽器，
  // 與文章好讀模式同一套引擎；關＝視口改 overflow:hidden，滾輪退回「一格一整頁」
  // （走與鍵盤 PgUp/PgDn 相同的一條路）。原生 24 列模式沒有這個選擇（翻頁在
  // server 端），文章好讀模式一律交給瀏覽器原生捲動、不受此設定影響。
  // 開新 key 而不是把 mouseWheel 擴成三選項：淺層合併 + 既有使用者已存 mouseWheel:1
  // ⇒ 只有新 key 的預設值吃得到（同 cursorRowBackground 那段註解）。
  mouseWheelSmoothScroll: true,
  // 攔截瀏覽器的「返回」→ 左方向鍵：0=關閉 1=開啟。**一個 key 涵蓋所有來源**
  // （觸控板左滑手勢、滑鼠側鍵、Alt+←／⌘[、工具列上一頁）——它們現在是同一條
  // 實作（history sentinel，見 js/history_back_guard.js），永遠一起開關。
  // 預設開：側鍵與觸控板左滑本來就是上一頁，不攔的話等於在 BBS 裡隨手離站。
  // 代價（tooltip 已寫明）：本站的返回變成「退出文章」，要離站得關掉分頁。
  // 舊 key mouseSwipeHorizontal / mouseBackButton 已刪除且**刻意不做遷移**
  // （readValuesWithDefault 是淺層合併，殘留舊 key 不會污染新 key）。
  mouseBackNav: 1,
  // 把滑鼠事件回報給 PTT server（XTerm SGR，`ESC[<Cb;Cx;CyM`）。開啟後我們自己
  // 那套滑鼠瀏覽（點標題開文、左側退出帶、滾輪翻頁、功能鍵按鈕…）整組讓位。
  //
  // **預設 false**，理由在 server 端可查：
  //   1. PTT 的 UF_MOUSE 使用者旗標預設就是關的（include/uflags.h、mbbsd/user.c）
  //      ⇒ 絕大多數人的主機根本不會開 tracking。
  //   2. pttbbs 已有消費者（psb.c 的指令列 hotspot／點列表列／滾輪，2026-10），但開了
  //      就是把滑鼠整組交給 server 解讀、拿掉自家滑鼠瀏覽 ⇒ 讓使用者自己選。
  mouseServerReport: false,

  // displays
  fontFitWindowWidth: false,
  fontFace: "MingLiu,SymMingLiu,monospace",
  fontSize: 20,
  termSize: { cols: 80, rows: 24 },
  termSizeMode: "fixed-term-size",
  bbsMargin: 0,
  // 手機版面（mobile_layout.js、docs/mobile.md）：auto ＝依裝置判斷（觸控＋不能 hover
  // ＋短邊 < 800px）；on/off 強制。手機模式本身的調整一律是 runtime 覆寫、不寫回
  // prefs（prefs 會同步到其他裝置）。
  mobileLayout: "auto",
  // 手機版面的字級（px，文章與列表卡片；列數跟著算）。與桌機 fontSize 分開 ——
  // 那組會跨裝置同步過來。值域與正規化見 mobile_layout.normalizeMobileFontPx。
  mobileFontSize: 16,
  // 手機 App Bar：點標題捲回頂端（app_bar_scroll_top.js）。只捲畫面、不送鍵 ⇒ 不在安全模式清單。
  mobileAppBarScrollTop: true,
  // 手機工具列「到底」已在底部時換成「到頂」（toolbar_end_to_top.js）。只捲畫面、不送鍵 ⇒ 不在安全模式清單。
  mobileToolbarEndToTop: true,
  // 手機文章 App Bar（P58，components/MobileAppBar）：檔頭標題看得到時只寫看板，捲出畫面後換成
  // 標題＋「作者 · 看板 · 時間」。只改 App Bar 文字、不送鍵 ⇒ 不在安全模式清單。
  mobileAppBarArticleDetail: true,
  // 手機「選取文字」頁（P81，select_text_page.js）：好讀文章「更多」與長按選單的入口。只讀畫面、
  // 不送鍵 ⇒ 不在安全模式清單。
  mobileSelectTextPage: true,
  // Android App 長按文章的字（內文、推文）直接用系統選字（native_select.js），不用先開選取模式。只決定長按開誰、
  // 不送鍵 ⇒ 不在安全模式清單。
  appLongPressSelect: true,
  // 手機文章內找字（P75，article_find.js）：好讀文章「更多」的「找字」。只讀畫面、標亮用瀏覽器的
  // Highlight API、不送鍵 ⇒ 不在安全模式清單。
  mobileFindInArticle: true,
  // 手機好讀文章「更多」的「文章資訊」（P102，article_tools.mobileInfo）：推噓統計、推文最多的人、
  // 本篇圖片。只讀累積頁、不送鍵 ⇒ 不在安全模式清單。
  mobileArticleInfo: true,
  // 手機文章卡片拿掉原文標題前的「□」（P55，render/list_card.js#isTitleBoxMark）。只改畫法、不送鍵
  // ⇒ 不在安全模式清單；R:／轉 照留。
  mobileCardHideTitleBox: true,
  // 手機看板卡片：有新文章的左邊圓點＋板名提亮、沒有的調暗、不畫「◎」（P54，list_card.isBoardUnreadMark）。
  // 只改畫法、不送鍵 ⇒ 不在安全模式清單。
  mobileBoardCardUnread: true,
  // 手機列表這頁不滿時，空白卡片不畫分隔線、第一張寫「沒有更多了」（P85，list_card.isBlankListRow）。
  // 只改畫法、不送鍵 ⇒ 不在安全模式清單。
  mobileListEndHint: true,
  // 手機下拉重新整理（js/pull_refresh.js）。使用者自己拉的手勢 ⇒ 不在安全模式清單；工具列的
  // 「重整」不受影響。
  mobilePullRefresh: true,
  // 手機列表卡片停在文摘時浮一顆「☆ 文摘」膠囊＋「完整列表」鈕（P97，search_status.js）。
  // 鈕＝使用者自己按的 Tab（走鍵盤同一條分派），認不出文摘就不出現 ⇒ 不在安全模式清單（同搜尋狀態列）。
  mobileDigestStatus: true,
  // 手機好讀文章右下的「⋯」浮動工具收進「更多」面板的「這篇文章」區（P76，screen.sheetTools）。
  // 只改入口位置、工具本身照舊 ⇒ 不在安全模式清單。
  mobileFloatToolsInMore: true,
  // 手機編輯器：底部導覽第 2 格「存檔」（送 ^X 打開 PTT 原生檔案處理選單）＋App Bar 寫「編輯文章」
  // （P57，mobile_toolbar.editorSave）。使用者自己按的鍵、只在本幀打字會進內文時出現。
  mobileEditorSave: true,
  // 手機信件列表（P59，mobile_toolbar.mailList）：卡片模式收起「[→]讀信 [z]信件夾…」按鍵說明列、
  // 底部導覽第 1、2 格放「搜尋」（/、a）與「寫信」（^P）、「到底」（End）可按。都是使用者自己按的
  // PTT 原生指令 ⇒ 不在安全模式清單（同 mobileEditorSave）。
  mobileMailListTools: true,
  // 手機選單上方的動態看板收成一列、點了展開（P87，js/menu_banner.js）。只改畫法、不送鍵 ⇒
  // 不在安全模式清單。展開／收起的選擇存本機（pttchrome.menuBannerExpanded），不在 prefs。
  mobileMenuBannerCollapse: true,
  // 手機精華區排成卡片（P88，js/essence_list.js、render/essence_card.js）。點卡片＝使用者自己按的
  // 「移游標＋⏎」（同主功能表／信件卡片）、認不出就照舊格線 ⇒ 不在安全模式清單。
  mobileEssenceCards: true,
  // 手機「分類看板」根目錄排成大按鈕（P99，js/class_root.js、render/class_root_card.js）。點按鈕＝
  // 使用者自己按的「移游標＋⏎」（同主功能表／精華區卡片）、認不出就照舊格線 ⇒ 不在安全模式清單。
  mobileClassRootCards: true,
  // 手機文章列表「更多」的「這個看板」（P66，mobile_toolbar.boardTools）：進板畫面 b／精華區 z／文摘 Tab／
  // 看板資訊 i，每顆是使用者自己按的單一原生鍵 ⇒ 不在安全模式清單（同 mobileMailListTools）。
  mobileBoardTools: true,
  // 手機讀信「更多」的上一封／下一封（P104，mobile_toolbar.mailNav）：使用者自己按的 PTT 讀信鍵 b／f
  // （more.c#more_list_nav_cmds），只在認得出是讀信的 pager 出現 ⇒ 不在安全模式清單（同 mobileBoardTools）。
  mobileMailNav: true,
  // 手機文章「更多」的「評分」與評分選單的大按鈕（mobile_toolbar.rate、prompt_choices.ratingPanel）：% 與推／噓
  // 都是使用者自己按的單一原生鍵、認不出開放評分就不出現 ⇒ 不在安全模式清單（同 mobileMailNav）。
  mobileRating: true,
  mobilePromptChoices: true,
  // 手機上 PTT 的其他輸入欄（P62，prompt_choices.typeInputPanel）浮出「開鍵盤輸入」：本身不送 byte，
  // 「取消」是使用者自己按的 ^C ⇒ 不在安全模式清單（同 mobilePromptChoices）。
  mobilePromptKeyboard: true,
  // 「請按任意鍵繼續」浮出「繼續」（P63）：使用者自己按、送空白 ⇒ 不在安全模式清單。
  mobileAnyKeyContinue: true,
  // 列表按 Q 的文章資訊框：「繼續」前面加複製網址／複製 AID／分享（P92，prompt_choices.postInfoOnScreen）。
  // 只讀畫面上印好的 AID、不送鍵 ⇒ 不在安全模式清單。
  mobilePostInfoActions: true,
  // 手機好讀文章的新格式推文（「id: 內容 … [N]」與更早的「[N] id … creation」）也排成推文卡片
  // （P60，render/comment_card.buildModernCommentCard）。只改畫法、不送鍵 ⇒ 不在安全模式清單。
  mobileModernCommentCards: true,
  // 手機好讀文章折行後，行首有空白的列續行對齊同一個縮排（P86，js/hang_indent.js）。
  // 只改畫法、不送鍵 ⇒ 不在安全模式清單。
  mobileHangIndent: true,
  // 手機好讀文章裡被 PTT 切成好幾列的段落與長留言接回一段、照螢幕寬度排（js/article_paragraphs.js、comment_paragraphs.js）。
  // 只改畫法、不送鍵 ⇒ 不在安全模式清單。
  mobileJoinParagraphs: true,
  // 手機好讀文章左右留白（body.mobileArticleSidePad → main.css）：內文兩側各 14px；推文卡片只在
  // 最長的一行推文也還放得下時才跟著內縮，原本一行的推文不會被擠成兩行。只改畫法、不送鍵 ⇒
  // 不在安全模式清單。
  mobileArticleSidePadding: true,
  // 手機好讀文章內文行距加大（body.mobileArticleLineHeight → main.css，列分類在 js/line_spacing.js）：
  // 內文列 1.6，ANSI 圖／框線列維持 1.0；只改行高、寬度不變 ⇒ 不會多折行。只改畫法、不送鍵 ⇒
  // 不在安全模式清單。
  mobileArticleLineHeight: true,
  // PTT 自己畫了 '>' 游標的畫面（列表／選單）不再疊一個閃爍游標 —— 兩個游標同框是
  // 重複資訊。輸入框／編輯器不走 pttbbs 的 cursor_show，閃爍游標照舊顯示，位置資訊
  // 不會消失，所以預設開。判定見 comment_parse.js#hasServerCursorMark。
  autoHideBlinkCursor: true,

  // 裝置端 AI（Chrome Prompt API）總開關。所有 AI 子功能的生效條件都是
  // `enableAi && <子 pref>`（AND 於 term_view.js 匯總）——關掉即全部停用，但子
  // 選項的值原樣保留，重開就回到先前的組合。UI 在設定的 "ai" 分頁。
  enableAi: false,
  // 好讀「左圖右文」的裝置端 AI 校正。預設關：模型首次使用要下載數 GB，且只有
  // Chrome 有 —— 開啟（且總開關開）後文章頁才會多出 AI 浮動按鈕。
  enableCaptionAi: false,
  // 裸網域的裝置端 AI 複核。預設關，理由同 enableCaptionAi。開啟後只會**減少**
  // 誤連的連結（單向收縮），且依附 enableBareDomainLink。
  enableUrlAi: false,
  // 文章工具側欄的「整理留言」（comment_digest.js）。預設關，理由同上；按了才推論。
  // 不送鍵 ⇒ 不在安全模式清單。
  enableCommentDigest: false,

  // enhanced add-on
  // 文章頁「⋯」浮動工具（render/merge_buttons.js）裡的圖文並排／開燈鈕。關掉＝按鈕
  // 不出現且效果還原（AI 校正鈕依附圖文並排鈕，由 enableCaptionAi 另管）。
  showMergeCaptionButton: true,
  showLightsOnButton: true,
  showFloorNumbers: true,
  mergeSameAuthorComments: true, // 好讀：連續同作者推文合併成一段
  // 好讀文章把長引言收起來（P106）：連續 5 行以上的「: 」引言只留前 2 行，點了展開。
  enableQuoteCollapse: true,
  // 合併塊裡每一則都標自己的時間（P82）：桌機每行在原時間欄、手機第二則起行右「時:分」。
  mergedCommentEachTime: true,
  // 推文區塊行距（僅文章好讀累積長頁）：推文之間拉開距離，同作者合併塊內部的
  // 間距則比較小 ⇒ 內緊外鬆、同一人的連續推文自成一組。**純 CSS**：只在
  // #mainContainer 上 toggle 一個 class（render/screen.js#_setCommentSpacing），不重建
  // 任何一列、也不進 annotationsKey。預設開——這是純排版改善，不改文字內容。
  commentBlockSpacing: true,
  // 已讀文章低亮（文章列表，桌機＋手機）：pttbbs 的已讀標記（`+` 消失）太小不好認，
  // 已讀列整列低亮。判定見 comment_parse#isListRowRead；**純 CSS**：列永遠帶
  // data-list-read，這個 pref 只 toggle #mainContainer.dimReadList。預設開。
  dimReadArticles: true,
  // 桌機看板列表（原生 80 欄）的新文章標記（P54 電腦版）：ˇ 畫成圓點、有新文章的板名加粗變亮、
  // 讀過的調暗；欄位不動、不送鍵（screen_annotations#applyBoardUnreadMarks）⇒ 不在安全模式清單。
  boardListUnreadMark: true,
  // 看板列表右鍵／長按「加入／移出我的最愛」（P112，board_fav_toggle.js）：關掉＝選單項不出現。
  boardListFavToggle: true,
  highlightAuthorComments: true,
  // 自己的推文：只染 id 格（綠），帳號取自選單底部狀態列（term_view._selfId）。
  highlightSelfComments: true,
  // 新推文標記（js/new_comments.js）：重開讀過的文章時，上次讀完之後的推文前面畫一條灰線。
  // 推文數只記在這個瀏覽器、一個 byte 都不送 ⇒ 不在安全模式名單內。
  markNewComments: true,
  // 推完文短暫標出自己剛推的那幾則（js/just_pushed.js，P42）：只看畫面、一個 byte 都不送
  // ⇒ 不在安全模式名單內。
  markJustPushed: true,
  // 文章列表的「+N」（js/new_comments.js#listNewPush）：讀過的文章推文數多了幾分。
  // 跟新推文標記共用同一份本機紀錄、一個 byte 都不送 ⇒ 不在安全模式名單內。
  listNewPushCount: true,
  enableAutoFixUrl: true, // detect & show a repaired link below a broken URL
  // 裸網域（無 scheme、無路徑，如 indiegametw.com）原位變成可點連結。
  enableBareDomainLink: true,
  // Steamgifts 抽獎文裡獨立一行的 5 碼代碼連到抽獎頁（js/steamgifts_parse.js）。
  enableSteamgiftsLink: true,
  // 新留言系統：留言開頭的 >>12 可以點，捲到那一樓（js/floor_jump.js，docs/comment-floor-jump.md）。
  enableFloorJump: true,
  enableXMentionLink: true, // auto-link @handle to x.com when the X account exists
  // 圖片上傳（urusai 圖床）：拖放／貼上／右鍵選單上傳，成功後把直連網址送進
  // 推文列或編輯器。預設開——只有真的拖檔案進來才會作用，不會干擾既有操作。
  // token 是**本機專屬**（見 pref_sync_logic.js 的 LOCAL_ONLY_PREF_KEYS）：它是
  // 憑證，比照 PTT 密碼不上雲、也不進設定匯出檔。留空＝匿名上傳。
  enableImageUpload: true,
  imageUploadToken: "",

  // 右鍵選單裡兩個小幫手的顯示開關。**預設關**：它們是小眾功能（打 ANSI 色碼、
  // 追 Live 文），卻長年佔著每個人的選單。關掉＝那一項不畫出來；Live 文小幫手的
  // End 鍵（開始推文實況）也跟著失效，因為那條路要先從選單開啟浮層才會掛上去
  // （見 ContextMenu/index.jsx 的 onLiveHelperEndKey）。
  enableInputHelper: false,
  enableLiveArticleHelper: false,

  // 右鍵／長按選單開著時，把選單作用的那篇文章框起來（js/menu_target_highlight.js）。
  highlightMenuTarget: true,

  // 長推文一鍵發送（右鍵選單→輸入一大段話，自動依 PTT 單則上限分段依序推出）。
  // 預設開：不點就不會作用，而且 PTT 本來就沒有「一次推一長串」的辦法。
  enableLongPush: true,

  // 編輯器輸入框（P27，js/editor_input.js）：PTT 編輯器畫面多一個入口，用一般文字框打字、按插入
  // 送進編輯器游標處（走貼上漏斗）。會替使用者送字 ⇒ 在安全模式名單內。
  enableEditorInput: true,

  // 「寫文章」頁（js/compose_page.js）：在自己的頁面寫，草稿只存這台裝置。
  enableComposePage: true,

  // 跟同一個人往來的信排成一串（js/mail_thread.js）：信箱、讀信時的選單多一項。
  enableMailThread: true,

  // 在文章裡按推文鍵（X／%）時，改開長推文輸入框而不是 PTT 原生的單則推文 prompt。
  // 三條入口（鍵盤／底列功能鍵按鈕／IME）共用判準，見 long_push_gate.js。
  // **從屬於 enableLongPush**（那個關掉時這個必定失效）。預設開：長推文本來就能送
  // 單則，多一層輸入框換到的是自動分段與游標錨定保護。留這個開關是逃生門——攔截
  // 若在某個畫面誤判，關掉就回到原生推文。文章列表按 X 一律不攔。
  pushKeyOpensLongPush: true,

  // 好讀文章底部常駐推文列（js/comment_bar.js）：好讀文章最下面一條「推／噓／→＋文字」，
  // Enter 就推出去（走長推文管線）。**從屬於 enableLongPush**；會替使用者送鍵 ⇒ 在安全模式名單內。
  enableCommentBar: true,
  // 長按／右鍵推文的選單多一項「回覆這則」：推文列切成 →、預填「帳號 」。只預填、不送鍵
  // ⇒ 不在安全模式名單（安全模式下推文列不出現，這一項也跟著不出現）。
  commentReplyMenu: true,
  // 右鍵／長按自己的留言多一項「修改這則留言」（js/comment_edit_session.js，新留言系統才有）。會替使用者送鍵
  // ⇒ 在安全模式名單內。
  enableCommentEdit: true,
  // 自己的文章的選單多一項「修改這篇」（js/post_edit.js）：在自己的頁面改，只把有改的行存回去。會替使用者送鍵
  // ⇒ 在安全模式名單內。
  enablePostEdit: true,
  // 推文篩選（js/comment_filter.js）：長按／右鍵推文多「只看這個人的推文」「只看原 PO」，
  // 其他推文收成「略過 N 則」。只改顯示、不送鍵 ⇒ 不在安全模式名單。
  enableCommentFilter: true,
  // 手機把推文列收進底部導覽：平常不佔畫面，點導覽的「推文」才滑出來並叫出鍵盤；
  // 送出／收鍵盤／返回就收回。關掉＝手機也常駐。桌機不受影響。不送鍵 ⇒ 不在安全模式名單。
  mobileCommentBarFold: true,
  // 推文列打字時右邊顯示「剩 N 字」／「會分成 N 則」（comment_bar.js#commentBarCounter）。
  // 只算字、不送鍵 ⇒ 不在安全模式名單。
  commentBarCounter: true,

  // 按搜尋鍵（文章列表的 / ? a Z；文章列表／看板列表／主功能表的 s）時改開搜尋彈窗，
  // 不送 PTT 原生 prompt。理由：PTT 的
  // 輸入記憶被列表好讀的跳號污染（article_search.js 檔頭），彈窗自己記關鍵字（只存
  // 本機）。預設開；關掉＝逃生門，回到原生 prompt。手機工具列的搜尋鈕不受它影響。
  searchKeyOpensModal: true,
  // 搜尋彈窗推文數頁的常用門檻按鈕（P103，SearchModal.jsx#PUSH_PRESETS）：點一下＝打那個數字
  // 按搜尋，走同一條搜尋流程、不新增送鍵路徑 ⇒ 不在安全模式名單。
  searchPushPresets: true,
  // 搜尋彈窗看板頁、輸入欄空著時列最近看過的板（P105，SearchModal.jsx#readRecentBoards）：點一下
  // ＝點補全候選，走同一條送出路徑、不新增送鍵方式 ⇒ 不在安全模式名單。
  searchRecentBoards: true,
  // 停在搜尋結果（系列文章）時右上角的搜尋狀態列（js/search_status.js）：顯示搜尋條件、
  // ✕ 回完整列表、＋條件。按鈕只是替使用者按 ← 與 / ⇒ 不在安全模式名單。
  enableSearchStatus: true,

  blacklist: "", // newline-separated user ids
  titleBlacklist: "", // newline-separated title keywords (board-list only)
  // 關注名單（P33，黑名單的反面）：符合的文章在列表整列標色、關注的人的推文 id 上色。
  // 格式同黑名單；黑名單優先。只改顯示 ⇒ 不在安全模式名單。名單空的就沒有任何變化。
  enableFollowList: true,
  followList: "",
  followTitleList: "",
  // 只看關注（P36）：文章列表（列表好讀）右上角的切換鈕「只看關注」。這是功能開關；
  // 切換鈕本身預設關、存 localStorage（js/follow_only.js）。只改顯示 ⇒ 不在安全模式名單。
  enableFollowOnly: true,
  // 列表快速捲動把手（P30，js/list_fast_scroll.js）：列表好讀捲動時右緣出現的把手，放開送一次跳號。
  enableListFastScroll: true,

  // 快速搜尋（右鍵選單）。內建項目定義在 quick_search.js#BUILTIN_QUICK_SEARCH，
  // 這裡只存「被停用的內建 id」而不是整份清單：陣列 pref 走 readValuesWithDefault
  // 的淺層合併＝整包覆蓋，一旦把內建塞進來就凍結在第一次寫入的狀態，日後新增內建
  // 項目時既有使用者永遠看不到。
  // Object.freeze 是刻意的：readValuesWithDefault 與 pref_reset.js#resetPrefs 都是
  // { ...DEFAULT_PREFS } 淺層複製、陣列共用同一個 reference，in-place push/splice
  // 會污染整個 session 的預設值 → 一律 [...arr] / filter / map。
  quickSearchDisabled: Object.freeze([]), // 內建 id，出現在裡面 = 停用
  // [{ id, name, urlTemplate, match: 'any'|'digits', enabled }]
  // 欄位不可為 undefined：Firestore SDK 遇到會 throw（見 pref_sync.js#savePrefs）。
  quickSearchCustom: Object.freeze([]),
  // 開站自動登入（src/js/auto_login.js）。**預設開**：沒有憑證時
  // `_resolveCredential` 只會 console.info 後 return —— `navigator.credentials.get`
  // 用的是 `mediation: 'optional'`，沒存過本站密碼的人不會看到任何 UI，所以對新
  // 使用者是零影響；存過的人正是「本來就想自動登入」的那群。
  autoLogin: true,
  autoLoginUser: "",
  autoLoginPassword: "",
  // Base32 TOTP secret for PTT's 2FA (see src/js/totp.js). Empty means either
  // "no 2FA on this account" or "I'd rather type the 6 digits myself" — both
  // end the same way: auto-login fills in account+password and hands the
  // keyboard back at the verification prompt.
  autoLoginOtpSecret: "",
  // 'Y' | 'N': answer when a duplicate login is detected。預設 'Y'（踢掉舊連線）：
  // 會撞到重複登入的絕大多數情況是自己上一個分頁／裝置的殘留連線。
  autoLoginDupConn: "Y",
  autoLoginSkipWelcome: true,

  // local-only (never synced to cloud — see LOCAL_ONLY_PREF_KEYS in
  // pref_sync_logic.js; UI lives in the "local" prefs tab)
  // Work mode: CSS-only remap of the 16 ANSI colors to muted grays so the
  // screen passes as a mainstream dark-theme web page. Render-layer only.
  enableWorkMode: false
};

// 儲存形狀固定是 { values: {...} }（上線過，不能改）。讀不到／壞掉 ⇒ 全部預設值。
export const readValuesWithDefault = () => {
  const stored = readJson('prefs');
  const values = stored && typeof stored === 'object' ? stored.values : null;
  return {
    ...DEFAULT_PREFS,
    ...(values && typeof values === 'object' ? values : null)
  };
};

// 安全模式要關掉的 pref：會改寫 PTT 原生畫面、替使用者送鍵，或攔下原本會送給 PTT
// 的按鍵的功能。使用者自己按下去才動的（跳到未讀、設為已讀、AID 跳文、滑鼠點擊、
// 圖片上傳）不在內，自動登入有自己的開關也不在內。
export const NATIVE_SAFE_MODE_KEYS = Object.freeze([
  "enableEasyReading",
  "enableEasyReadingList",
  "enableBoardListSmoothScroll",
  "enableListNativeAutoResume",
  "queueListClickWhenBusy",
  "skipBoardEntryScreen",
  "enableHelpMenuPopup",
  "reconnectResume",
  "resumeLastPlace",
  "enableHomeDashboard",
  "enableFavOrder",
  "enableBoardTabs",
  "enableSplitReading",
  "enableNextArticleCard",
  "endTurnsOnLiveUpdate",
  "easyReadingEndSwitchNative",
  "refreshKeyIntercept",
  "searchKeyOpensModal",
  "pushKeyOpensLongPush",
  "enableCommentBar",
  "enableCommentEdit",
  "enablePostEdit",
  "enableEditorInput"
]);

// 功能判斷要用的「實際生效」偏好：安全模式開著時把上面那串蓋成 false。回傳新物件，
// 不動傳入的 values。**只能拿來判斷，不可寫回**（寫回會把使用者的設定蓋掉）；要改
// 偏好的路徑（讀出→改一個 key→writeValues）一律用 readValuesWithDefault。
export const effectivePrefs = values => {
  if (!values || !values.nativeSafeMode) return values;
  const out = { ...values };
  for (const key of NATIVE_SAFE_MODE_KEYS) out[key] = false;
  return out;
};

export const readEffectivePrefs = () => effectivePrefs(readValuesWithDefault());

// 寫不進去（隱私模式、容量滿）就只在這一頁有效（user_data 的契約）。
export const writeValues = values => {
  writeJson('prefs', { values });
  return values;
};

// Auto-login migration (see src/js/auto_login.js): wipe the legacy plaintext
// credentials once the browser credential store has been confirmed to hold
// them. The username goes too — it serves no purpose without the password
// (the browser store supplies both via cred.id/cred.password).
//
// The OTP secret is only dropped when `clearSecret` says the credential we got
// back really carried one. A stored credential that is still a bare password
// (not yet re-packed, see credential_pack.js) means the secret exists on this
// machine ONLY, so clearing it unconditionally would lose it for good.
export const clearLegacyAutoLoginCredential = ({ clearSecret = false } = {}) => {
  const v = readValuesWithDefault();
  const stale =
    v.autoLoginPassword || v.autoLoginUser || (clearSecret && v.autoLoginOtpSecret);
  if (!stale) return;
  writeValues({
    ...v,
    autoLoginUser: "",
    autoLoginPassword: "",
    autoLoginOtpSecret: clearSecret ? "" : v.autoLoginOtpSecret
  });
};
