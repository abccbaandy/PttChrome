// upstream pttbbs 原始碼畫面的場景表：每個場景＝一次 driver（入口＋列數）＋一串按鍵，
// 每送一次鍵就切一幀。產出 tests/unit/fixtures/ptt_src_screens/<file>.json，由
// tests/unit/ptt_src_screens.test.js 依幀名斷言。
//
// 規則：
//   - 第一幀不送鍵（入口畫完的畫面）；之後每幀的 keys 是「送出後畫出這一幀」的鍵。
//   - 只有要斷言的幀才取 name；中途的幀（例：跳號的 prompt）也照樣存，重放時要從頭疊。
//   - 場景彼此獨立（各自一個暫存 BBSHOME），一條路徑壞掉不會連坐其他畫面。
//   - 鍵序列只用 upstream 鍵表（bbs.c read_comms／psb.c）裡的鍵；upstream 改鍵會讓斷言紅，
//     那正是要抓的。
export const COLS = 80;

export const SCENES = [
  {
    // 文章列表：一般列、m 標記、Re:、長標題截斷、置底 ★。
    file: 'article_list',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }],
  },
  {
    // 列表記號：1 一般、2 站方隱藏（^E，⏎ 開不了）、3 鎖定（m+L，記號與推文數照常、開得了）、
    // 4 作者被使用者封鎖（標題換成「[已封鎖]」、推文數 --，開得了）、5 回文。
    file: 'list_marks',
    entry: 'read:Marks',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '3' },
      { keys: '\r' },
      { keys: '\r', name: 'locked-opened' },
      { keys: 'q', name: 'back' },
      { keys: '4' },
      { keys: '\r' },
      { keys: '\r', name: 'blocked-opened' },
    ],
  },
  {
    // 列數 > 24（固定字體大小模式送的 NAWS；欄數恆 80，見 docs/terminal-size.md）。
    // Long 板 50 篇：一頁 rows-4 列全滿，量得到 p_lines 跟著列數走。
    file: 'article_list_tall',
    entry: 'read:Long',
    rows: 40,
    steps: [{ name: 'list' }],
  },
  {
    // 跳到第 1 篇開文 ⇒ pmore 狀態列。
    file: 'article',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: '1' }, { keys: '\r', name: 'list-jumped' }, { keys: '\r', name: 'article' }],
  },
  {
    // pmore 自己的 getdata prompt（pmore.c#pmore_do_goto、pmore_search_keyword）畫在 b_lines-1，
    // **狀態列留在底列**：`:` 跳行 → 2⏎ 落地 → `/` 搜尋 → 打 X。
    file: 'article_prompts',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: ':', name: 'goto' },
      { keys: '2\r', name: 'landed' },
      { keys: '/', name: 'search' },
      { keys: 'X', name: 'search-typed' },
    ],
  },
  {
    // 文章裡的 h：同一套 psb 說明選單（psb.c#cmd_show_help_layers_inner，caption「文章閱讀」，3 頁），
    // 有「(Space)」「(→)」這種只有鍵、沒有名稱的項目。空白＝PgDn，q 回文章。
    file: 'article_help',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'h', name: 'help' },
      { keys: ' ', name: 'help-2' },
      { keys: ' ', name: 'help-3' },
      { keys: 'q', name: 'back' },
    ],
  },
  {
    // pmore 的設定頁（pmore.c#pmore_Preference／pmore_QuickRawModePref）：o 完整設定頁、\ 在頁上
    // 循環色彩模式（→ 原始ANSI控制碼）、q 離開；再 \ 開快速設定（選中的是 2）、1 直選回預設。
    // 完整設定頁的選項沒有數字熱鍵（「 *預設格式化內容 | …」），快速設定頁有（「1*預設格式化內容 |2 …」）。
    // pmore_pref.js 靠它決定要不要整篇重讀、記下目前的色彩模式（開燈按鈕的狀態）。
    file: 'article_pref',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 'o', name: 'pref' },
      { keys: '\\', name: 'pref-cycled' },
      { keys: 'q', name: 'pref-closed' },
      { keys: '\\', name: 'quick' },
      { keys: '1', name: 'back' },
    ],
  },
  {
    // 文章列表的 Q：文章資訊（bbs.c#view_postinfo）——AID／網址，aid_navigation 讀它落地。
    file: 'post_info',
    entry: 'read:Test',
    rows: 24,
    // 關框：pressanykey 吃掉空白後 FULLUPDATE 重畫列表、游標不動（列表的稍後再讀落地靠它）。
    steps: [{ name: 'list' }, { keys: 'Q', name: 'info' }, { keys: ' ', name: 'dismissed' }],
  },
  {
    // 文章列表的 h：新版說明選單（psb.c#cmd_show_help_layers_inner）。
    file: 'help_menu',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: 'h', name: 'help' }],
  },
  {
    // 有進板畫面的看板：Read() 先 more(notes) 再 pressanykey，按空白進文章列表。
    file: 'board_note',
    entry: 'read:Notes',
    rows: 24,
    steps: [{ name: 'note' }, { keys: ' ', name: 'list' }],
  },
  {
    // 我的最愛（看板列表 fav 變體）。
    file: 'board_list',
    entry: 'fav',
    rows: 24,
    steps: [{ name: 'fav' }],
  },
  {
    // 分類看板：主功能表游標預設就在 (C)lass，⏎ 進根（class_bid 1，只列 gid＝1 的群組），
    // 再 ⏎ 進群組（class_bid>1，看板列表的 class 變體）。
    file: 'class_list',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }, { keys: '\r', name: 'root' }, { keys: '\r', name: 'group' }],
  },
  {
    // 我的最愛按 y 列出全部看板（caption 不變，只能靠提示分 fav／all）、再按 y 回最愛，
    // c 切成顯示文章總數（row 2「總數」）。
    file: 'board_list_toggles',
    entry: 'fav',
    rows: 24,
    steps: [
      { name: 'fav' },
      { keys: 'y', name: 'all' },
      { keys: 'y', name: 'fav-again' },
      { keys: 'c', name: 'newflag' },
    ],
  },
  {
    // 看板列表的重新整理（screen_refresh.buildBoardListRefreshSteps）：/ 開「請輸入看板中文關鍵字」
    // prompt（board.c），⏎ 用原關鍵字送出＝重讀列表。
    file: 'board_list_refresh',
    entry: 'fav',
    rows: 24,
    steps: [{ name: 'fav' }, { keys: '/', name: 'keyword' }, { keys: '\r', name: 'reloaded' }],
  },
  {
    // 主功能表。
    file: 'main_menu',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }],
  },
  {
    // 有新信的主功能表（標題列中段「你有新信件」）。
    file: 'main_menu_newmail',
    entry: 'menu:newmail',
    rows: 24,
    steps: [{ name: 'menu' }],
  },
  {
    // 文章列表按 X 推文（bbs.c#comment）：型別選單（vkey 單鍵）→ 1 ⇒「推 id:」輸入列。
    file: 'push',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: 'X', name: 'push-1' }, { keys: '1', name: 'push-2' }],
  },
  {
    // 推文走完：型別選單 → 輸入 → 確定[y/N] → y⏎ 寫進文章 → 開文看到那一則推文列（帶時間戳，long_push 判 IP 記錄板用）。
    file: 'push_flow',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'X', name: 'menu' },
      { keys: '1', name: 'input' },
      { keys: 'hello\r', name: 'confirm' },
      { keys: 'y\r', name: 'done' },
      { keys: '\r', name: 'article' },
    ],
  },
  {
    // 推文被內容檢查擋下（upstream 254a21b，content.svc）：y⏎ 之後不寫檔，畫整頁「 內容檢查 ／ 未送出」
    // ＋理由＋有問題的內容＋pressanykey（contentcheck.c#content_alert）；按鍵後 scr_restore 再 FULLUPDATE。
    // driver 的假服務只擋含「spam」的推文；理由字串是佔位的（真的由站方私有服務給）。
    file: 'push_content_denied',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'X' },
      { keys: '1' },
      { keys: 'buy spam now\r', name: 'confirm' },
      { keys: 'y\r', name: 'denied' },
      { keys: ' ', name: 'after' },
    ],
  },
  {
    // 長推文續推：推完一則 90 秒內再按 X ⇒ 沒有型別選單，倒數第二列「時間太近, 使用 → 加註方式」
    // ＋直接是「→ id:」輸入列（bbs.c#comment 的 if/else if 互斥；driver 的時間釘死 ⇒ 間隔 0 秒）。
    file: 'push_again',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'X' },
      { keys: '1' },
      { keys: 'hello\r' },
      { keys: 'y\r', name: 'done' },
      { keys: 'X', name: 'too-close' },
      { keys: 'world\r', name: 'confirm' },
    ],
  },
  {
    // 搜尋結果（系列文章）裡推文：型別選單 → 輸入列。bbs.c#comment 對「direct 不是 .DIR」會在輸入列上方
    // 印「◆您正在搜尋…」警告，但 upstream 現行搜尋是 .DIR 上的過濾視圖（read.c#search_predicates_window），
    // direct 仍是 .DIR ⇒ 不印；舊 server（SR.* 檔）才會出現，push_screen 只讀底列，兩種都不受影響。
    file: 'push_search',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '/' },
      { keys: 'Re\r', name: 'result' },
      { keys: 'X', name: 'menu' },
      { keys: '1', name: 'input' },
    ],
  },
  {
    // 推自己的文章：沒有型別選單，倒數第二列「作者本人, 使用 → 加註方式」＋「→ id:」輸入列。
    file: 'push_owner',
    entry: 'read:Mine',
    rows: 24,
    steps: [{ name: 'list' }, { keys: 'X', name: 'owner' }],
  },
  {
    // 使用限制（upstream 368f91f5）：activity.svc 拒絕 #AID／標題搜尋並給理由 ⇒ read.c 不再假裝
    // 「找不到」，改畫 activity_alert 整頁（row 0「使用限制 … 未搜尋」＋理由＋pressanykey），
    // 按鍵後 scr_restore 回列表、游標不動。driver 只在 Mine 板拒絕（見 driver.c）。
    file: 'activity_denied',
    entry: 'read:Mine',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '#' },
      { keys: '1AAAAAAA\r', name: 'aid-denied' },
      { keys: ' ', name: 'aid-back' },
      { keys: '/' },
      { keys: 'test\r', name: 'search-denied' },
      { keys: ' ', name: 'search-back' },
    ],
  },
  {
    // 限速通知（upstream f369626a）：activity.svc 說帳號限速中時，進板／開文／#AID 在延遲前先畫
    // activity_alert(理由, " 限速中 ") 整頁（row 0「使用限制 … 限速中」＋理由＋pressanykey），按鍵後照常
    // 繼續：進板到列表、開文到文章、#AID 跳到那一篇。driver 依 env 只通知指定的種類、各一次（見 driver.c）。
    // 進板那張在 entry 的 enter_board 裡就畫了 ⇒ 第一幀就是它。
    file: 'activity_slow',
    entry: 'read:Gossip',
    rows: 24,
    env: { PTT_SRC_ACTIVITY_SLOW: 'board,read,aid' },
    steps: [
      { name: 'board-slow' },
      { keys: ' ', name: 'list' },
      { keys: '\r', name: 'read-slow' },
      { keys: ' ', name: 'article' },
      { keys: 'q', name: 'back' },
      { keys: '#' },
      { keys: '1AAAAAAA\r', name: 'aid-slow' },
      { keys: ' ', name: 'aid-after' },
    ],
  },
  {
    // 文章列表的搜尋 prompt（read.c#ask_filter_predicate、bbs.c#do_select）：每種開一次，
    // 空白 ⏎ 取消回列表再開下一種；最後 s 選看板停在兩段式 prompt。
    file: 'search_prompts',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '/', name: 'title' },
      { keys: '\r' },
      { keys: 'a', name: 'author' },
      { keys: '\r' },
      { keys: 'Z', name: 'push' },
      { keys: '\r' },
      { keys: 's', name: 'board' },
    ],
  },
  {
    // 文章列表的 #AID 跳文找不到（read.c 的 AID 搜尋）：格式對但沒有這篇 ⇒「找不到這個文章代碼」，
    // 格式錯 ⇒「不合法的文章代碼」；兩者都是 vmsg（按任意鍵）。aid_navigation／long_push_session 認這兩句。
    file: 'aid_miss',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '#', name: 'prompt' },
      { keys: '1AAAAAAA\r', name: 'not-found' },
      { keys: ' ', name: 'back' },
      { keys: '#' },
      { keys: '!!\r', name: 'invalid' },
    ],
  },
  {
    // 已在搜尋結果裡（MODE_SELECT）再搜 ⇒「增加條件 …」。
    file: 'search_refine',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '/' },
      { keys: 'Re\r', name: 'result' },
      { keys: '/', name: 'title' },
    ],
  },
  {
    // 文章列表的 v（bbs.c#b_mark_read_unread）：getdata prompt「設定所有文章 (U)未讀 (V)已讀 …」。
    file: 'mark_read_prompt',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: 'v', name: 'prompt' }],
  },
  {
    // 主功能表 G⏎ 離站（xyz.c#Goodbye）：確認 getdata，y⏎ 之後 vmsg 停留時間（pressanykey）。
    // 再按一鍵就 u_exit 關線，所以停在 pressanykey。
    file: 'goodbye',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }, { keys: 'G\r', name: 'confirm' }, { keys: 'y\r', name: 'pause' }],
  },
  {
    // 主功能表的 s：同一個選看板 prompt。
    file: 'menu_search',
    entry: 'menu',
    rows: 24,
    steps: [{ name: 'menu' }, { keys: 's', name: 'board' }],
  },
  {
    // 主功能表 Ctrl+Z m（menu.c#ZA_Select 的信箱）：信件列表。caption「信件列表」⇒ 列表好讀不得接管
    // （classifyListScreen 只認文章列表 caption）。首頁儀表板的「新信」走這條。
    file: 'mail_list',
    entry: 'menu',
    rows: 24,
    // ^Z 本身不畫東西（等第二鍵），所以跟 m 一起送（同 home_dashboard 的 ZA_MAIL）。
    steps: [{ name: 'menu' }, { keys: '\x1am', name: 'mail' }],
  },
  {
    // 信件列表 ⏎ 讀信（mail.c#mail_read → more()）：跟看板文章同一個 pmore 狀態列 ⇒ pageState 3、
    // 好讀接手；← 離開回信件列表（P31 信箱卡片的延伸：讀信接不接得上好讀）。
    file: 'mail_read',
    entry: 'menu',
    rows: 24,
    steps: [
      { name: 'menu' },
      { keys: '\x1am', name: 'mail' },
      { keys: '\r', name: 'read' },
      { keys: '\x1b[D', name: 'back' },
    ],
  },
  {
    // 編輯器（edit.c）：在自己的文章上按 E ⇒ vedit，底列「 編輯文章 」caption＋右側狀態框
    // （插入／取代、旗標、行:欄）。term_buf.setPageState 靠它認 pageState 6。
    // ^X ⇒ edit.c#write_file 的「檔案處理」：getdata(2, 0, "確定要儲存檔案嗎？ ")，空答案＝[S] 存檔
    // ⇒ 點空白處關框不可以送 ^C（vgetstring 的 ^C 清空送出＝存檔／發文，screen_dismiss）。
    // 再 t⏎ ⇒ 「舊標題：」「新標題：」（post_edit.js 改標題）。
    file: 'editor',
    entry: 'read:Mine',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'E', name: 'edit' },
      { keys: '\x18', name: 'save-menu' },
      { keys: 't\r', name: 'save-title' },
    ],
  },
  {
    // 編輯器裡的倒數第二列 prompt：^S 搜尋（edit.c#search_str：getdata_buf(b_lines - 1, …,
    // "[搜尋]關鍵字:")）。底列的「 編輯文章 」caption 沒被清掉 ⇒ 光看底列會以為還在編輯器，
    // 這時「插入」整段字＝打進 prompt、換行＝替使用者回答（下一題「區分大小寫(Y/N/Q)?」）。
    // F5 跳行（prompt_goto_line）、^Y/^U 暫存檔等都是同一個 getdata(b_lines - 1, …) 形狀。
    file: 'editor_prompt',
    entry: 'read:Mine',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'E', name: 'edit' },
      { keys: '\x13', name: 'search' },
      { keys: 'ab', name: 'search-typed' },
      { keys: '\r', name: 'case-prompt' },
    ],
  },
  {
    // 選看板 prompt 的自動完成（namecomplete）：打 M 再按空白 ⇒ Mine／Movie 兩個候選，列出清單；
    // x 沒有看板以 Mx 開頭 ⇒ bell、字被丟掉；再打 o、空白 ⇒ 唯一的 Movie 補完。
    // board_search_bridge.parseBoardPromptFrame 讀輸入欄與候選。
    file: 'board_complete',
    entry: 'menu',
    rows: 24,
    steps: [
      { name: 'menu' },
      { keys: 's', name: 'board' },
      { keys: 'M', name: 'typed' },
      { keys: ' ', name: 'candidates' },
      { keys: 'x', name: 'rejected' },
      { keys: 'o', name: 'typed-2' },
      { keys: ' ', name: 'completed' },
    ],
  },
  {
    // 文摘（Tab）：upstream c0ce95bf 起是看板精華區的 DIGEST 目錄（bbs.c#enter_digest → board_gem），
    // 畫面就是精華區選單（標題列【精華文章】◆ [文摘]）；開一篇是精華區文章，← 回文摘選單、再 ← 回
    // 完整列表。精華區選單裡 Q 是離開（不是看 AID），所以不按 Q。
    // 舊版（MODE_DIGEST 讀 fn_mandex 的「文摘《板》」子列表、Q 看 G 檔名 AID）的畫面留在
    // ptt_src_screens_legacy/digest_*.json。
    file: 'digest',
    entry: 'read:Gossip',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\t', name: 'digest' },
      { keys: '\r', name: 'article' },
      { keys: '\x1b[D', name: 'back' },
      { keys: '\x1b[D', name: 'plain' },
    ],
  },
  {
    // 完整列表上 # 文摘的 AID（舊文摘的 G 檔名，type 1）：upstream c0ce95bf 起 read.c#read_cmd_aid
    // 在看板找不到時把檔名首字換成 M、到文摘（精華區 DIGEST）找 ⇒ enter_digest_at 進文摘並直接開那篇
    // （精華區文章）。← 回文摘選單、再 ← 回列表。換回原文的 AID（M，toPostAid）則落在看板原文上。
    // 游標先停到 1，看得出有沒有動。舊版（游標不動、沒有錯誤訊息）的畫面留在 legacy/digest_aid_*.json。
    file: 'digest_aid',
    entry: 'read:Gossip',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r', name: 'at-1' },
      { keys: '#' },
      { keys: '5giJk-0-\r', name: 'g-aid' },
      { keys: '\x1b[D', name: 'g-back' },
      { keys: '\x1b[D', name: 'g-plain' },
      { keys: '#' },
      { keys: '1giJk-0-\r', name: 'm-aid' },
    ],
  },
  {
    // 精華區（z，bbs.c#b_man → announce.c#a_menu）：row 0 是【板主】的選單畫面，開一篇是
    // 精華區文章（pmore，currstat 不是 READING：s／#／推文都不在），← 回精華區、再 ← 回列表。
    file: 'essence',
    entry: 'read:Gossip',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: 'z', name: 'menu' },
      { keys: '\r', name: 'article' },
      { keys: '\x1b[D', name: 'back' },
      { keys: '\x1b[D', name: 'list-again' },
    ],
  },
  {
    // 一般模式回水球：收了 alice、bob、carol 三顆。d5d1a74 起是 chat.c 的全螢幕訊息視窗
    // （chat_global_key_hook → chat_ui_message）：^R 打開、停在第一個有未讀的對象分頁；視窗裡再按
    // ^R 只在「全部」分頁換選取，已經在最新來訊的對象分頁就什麼都不做（沒有輸出）⇒ 只按一下。
    // 舊版（wmsg.c：第一下 prompt、再按 ^R 出訊息回顧）留在 legacy `*_c161c6c.json`。
    file: 'waterball_default',
    entry: 'wmsg:default',
    rows: 24,
    steps: [{ name: 'menu' }, { keys: '\x12', name: 'chat' }],
  },
  {
    // 一對一模式（4c674d3 起 UF_CHAT_OFO，chat.c#msg_ui_ofo_peek_key）：^R 打開訊息視窗、先選對象，
    // 再按 ^R 換下一位（msg_ui_ofo_switch(ctx, 1)）。舊版「↑反擊對象↓」名單在 legacy `*_c161c6c.json`。
    file: 'waterball_ofo',
    entry: 'wmsg:ofo',
    rows: 24,
    steps: [
      { name: 'menu' },
      { keys: '\x12', name: 'ofo-1' },
      { keys: '\x12', name: 'ofo-2' },
      { keys: '\x12', name: 'ofo-3' },
    ],
  },
  {
    // 文章裡的 v（upstream 3c7d9af 實況模式）：driver 沒有 IPC service ⇒ live_toggle 失敗，
    // 狀態列 part2 換成 override_msg「[系統連線服務異常]」；仍是文章頁。
    file: 'article_live',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: '1\r' }, { keys: '\r', name: 'article' }, { keys: 'v', name: 'live-failed' }],
  },
  {
    // 實況模式切換成功（driver 只讓 Live 看板訂閱得到）＋別人推文送到（driver.c 的 HAS_LIVE）。
    // 短文：畫面還沒滿 ⇒ pmore_print_live_line 寫在內文下一列、狀態列「目前顯示」的 E 加 1。
    file: 'live_short',
    entry: 'read:Live',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1\r' },
      { keys: '\r', name: 'article' },
      { keys: 'v', name: 'live-on' },
      { live: 'first live comment', name: 'live-1' },
      { live: 'second live comment', name: 'live-2' },
      // 490ceaf 起實況只認 q／Q 離開（其他鍵忽略、沒有任何輸出）；更早是任意鍵離開 ⇒ q 新舊都離開。
      { keys: 'q', name: 'live-off' },
    ],
  },
  {
    // 長文：v 先 mf_goBottom（還沒看完）；推文到了畫面已滿 ⇒ 終端機上捲一列、寫在倒數第二列、
    // lineno＋1（狀態列 S～E 一起加 1）。最後按 q 離開實況（490ceaf 起 ↑ 這類鍵在實況裡一律忽略）。
    file: 'live_long',
    entry: 'read:Live',
    rows: 24,
    steps: [
      // 游標本來就停在最後一篇（2）。
      { name: 'list' },
      { keys: '\r', name: 'article' },
      { keys: 'v', name: 'live-on' },
      { live: 'first live comment', name: 'live-1' },
      { live: 'second live comment', name: 'live-2' },
      { keys: 'q', name: 'live-off' },
    ],
  },
  {
    // upstream 432e98a：T/M/S 調時可以調成負的（倒數到活動開始，歸零時響鈴）⇒ 狀態列
    // 「 實況中 -mm:ss [+N] 」。T＝把開始時間往後 10 分鐘 ⇒ 00:00 變 -10:00；t 再調回正的。
    file: 'live_countdown',
    entry: 'read:Live',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1\r' },
      { keys: '\r', name: 'article' },
      { keys: 'v', name: 'live-on' },
      { keys: 'T', name: 'countdown' },
      { live: 'first live comment', name: 'countdown-1' },
      { keys: 't', name: 'count-up' },
      { keys: 'q', name: 'live-off' },
    ],
  },
  {
    // 好讀的常態：自動翻頁讀完整篇（PageDown 到 100%）才按 v ⇒ 實況畫面的文章段就是累積頁的尾巴。
    // 推文多到「實 況 開 始」橫幅捲出畫面（live_next_row 每列上捲一次），好讀要照上捲列數接上
    // （live_mode.mergeLiveWindow，offline e2e live_mode 守）。
    file: 'live_long_read',
    entry: 'read:Live',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\r', name: 'article' },
      { keys: '\x1b[6~', name: 'page-2' },
      { keys: '\x1b[6~', name: 'page-3' },
      { keys: 'v', name: 'live-on' },
      ...Array.from({ length: 26 }, (_, i) => ({ live: `live comment ${i + 1}`, name: `live-${i + 1}` })),
      { keys: 'q', name: 'live-off' },
    ],
  },
  {
    // upstream f1a32e2：同一篇連續開 LIVE_AUTO_PROMPT_REPEAT（10）次後，第 11 次開文前先問
    // more.c#live_check_repeat 的 vans「要直接進入實況模式看新推文嗎？ [Y/n]: 」（畫在列表殘影的底列，
    // 還沒 clear）；是 getdata 輸入欄（要 ⏎ 才送出），答案不是 n 就直接進實況（pmore.c#_pmore2 的 start_live）。
    file: 'live_repeat_prompt',
    entry: 'read:Live',
    rows: 24,
    steps: [
      { name: 'list' },
      ...Array.from({ length: 10 }, () => [{ keys: '\r' }, { keys: 'q' }]).flat(),
      { keys: '\r', name: 'live-prompt' },
      { keys: 'n', name: 'live-prompt-n' },
      { keys: '\r', name: 'article' },
    ],
  },
  {
    // 同上，但直接按 ⏎（預設 Y）⇒ 跳過 pmore 直接是實況畫面。
    file: 'live_repeat_yes',
    entry: 'read:Live',
    rows: 24,
    steps: [
      { name: 'list' },
      ...Array.from({ length: 10 }, () => [{ keys: '\r' }, { keys: 'q' }]).flat(),
      { keys: '\r', name: 'live-prompt' },
      { keys: '\r', name: 'live-on' },
      { keys: 'q', name: 'live-off' },
    ],
  },
  {
    // 文章裡按 y（bbs.c#do_reply）：「回應至 (F)看板 (M)作者信箱 (B)二者皆是 (Q)取消」之類的 getdata。
    file: 'reply_prompt',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: '1\r' }, { keys: '\r', name: 'article' }, { keys: 'y', name: 'reply' }],
  },
  {
    // 文章列表 ^P（bbs.c#do_post）：發文前的種類／標題 prompt。
    file: 'post_flow',
    entry: 'read:Test',
    rows: 24,
    steps: [{ name: 'list' }, { keys: '\x10', name: 'post' }],
  },
  {
    // 新格式推文（nest.svc 寫回檔案的 "RS[*][-|!]id|[~]N|creation|[ip]|內容"＋續行 "RS[*]+id|內容"，
    // 含刪除／移除）：pmore 在哪都畫成推文（comments.c#comment_render_header／comment_render_body_prefix）。
    // 留言色彩主題（pmore 設定頁 c 循環）：3b106c6 起預設對齊顯示（幀名沿用 bordered）→ 經典醒目 → 經典批兔 →
    // 單純易讀（01dc2b11～3b106c6 從單純易讀開始；更早從經典醒目開始。幀名照主題取，新舊 fixture 都對得上）。
    // comment_parse 的新格式認法靠它守。
    file: 'modern_comments',
    entry: 'read:Comment',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\r', name: 'bordered' },
      { keys: 'o' },
      { keys: 'c' },
      { keys: 'q', name: 'classic' },
      { keys: 'o' },
      { keys: 'c' },
      { keys: 'q', name: 'classic2' },
      { keys: 'o' },
      { keys: 'c' },
      { keys: 'q', name: 'simple' },
    ],
  },
  {
    // 文章內／文章列表的 `s<板>⏎`（aid_navigation 的換板那一步）：upstream adc87d0 起 s 只選板、
    // 關掉舊列表，由 Read() 重新進板 ⇒ 換到「有進板畫面、又不是上一個看的板」時先畫進板畫面＋
    // pressanykey（舊版 do_select 直接進板、沒有進板畫面）。文章內的 s 不管換不換得成都先離開 pmore：
    // 進不去的板名落回原板的文章列表，不會回到文章。
    file: 'board_switch',
    entry: 'read:Test',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '1' },
      { keys: '\r' },
      { keys: '\r', name: 'article' },
      { keys: 's', name: 'prompt' },
      { keys: 'Notes\r', name: 'note' },
      { keys: ' ', name: 'notes-list' },
      { keys: 'sTest\r', name: 'test-list' },
      { keys: '\r', name: 'article-2' },
      { keys: 'sZzz\r', name: 'rejected' },
      { keys: 'sNotes\r', name: 'note-again' },
      { keys: ' ', name: 'notes-list-again' },
    ],
  },
  {
    // 封存文章（upstream 77d7fac 起）：Tab ⇒ 年份清單（bbs.c#enter_archive，底列「已封存」，新的在上），
    // ⏎ ⇒ 那一年的列表（read_archive_year，i_read，底列「封存文章」、另一個編號空間），⏎ 開文章，← 逐層退回。
    // X 是推文要付費的提問（bbs.c#5232），n 不付。
    file: 'archive',
    entry: 'read:Old',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\t', name: 'years' },
      { keys: '\r', name: 'posts' },
      { keys: 'k', name: 'posts-up' },
      { keys: '\r', name: 'article' },
      { keys: 'q', name: 'posts-back' },
      { keys: 'X', name: 'fee' },
      { keys: '\x1b[D', name: 'after-fee' },
      { keys: '\x1b[D', name: 'years-back' },
      { keys: '\x1b[D', name: 'list-back' },
    ],
  },
  {
    // 封存文章裡的 Q、從文章按 s 換板，以及從別處用 #AID 找封存的文章（read.c#select_by_aid →
    // bbs.c#enter_archive_at：直接開那一年的列表、游標停在那篇，← 回看板列表）。
    file: 'archive_aid',
    entry: 'read:Old',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\t' },
      { keys: '\r', name: 'posts' },
      { keys: 'k' },
      { keys: '\r', name: 'article' },
      { keys: 'Q', name: 'info' },
      { keys: ' ', name: 'posts-back' },
      { keys: '\x1b[D' },
      { keys: '\x1b[D', name: 'list-back' },
      { keys: '#1bnjpQ1A\r', name: 'hit' },
      { keys: '\r', name: 'hit-article' },
      { keys: '#1bnjpQ1A\r', name: 'hit-again' },
      { keys: '\r' },
      { keys: 'sTest\r', name: 'switched' },
    ],
  },
  {
    // 在封存的某一年裡搜尋、換到更早一年再搜（src/js/archive_search.js 走的就是這一串）：
    // ← 離開搜尋、← 回年份清單（游標還在剛才那一年）、↓、⏎、/ 再搜一次；那一年沒有 ⇒ vmsg。
    // 最舊那一年再按 ↓，PTT 一個 byte 都不回（所以送之前要先看下面還有沒有）。
    file: 'archive_search',
    entry: 'read:Old',
    rows: 24,
    steps: [
      { name: 'list' },
      { keys: '\t', name: 'years' },
      { keys: '\r', name: 'newest' },
      { keys: '/', name: 'prompt' },
      { keys: 'Re\r', name: 'hits' },
      { keys: '\x1b[D', name: 'left-search' },
      { keys: '\x1b[D', name: 'years-same' },
      { keys: '\x1b[B', name: 'years-down' },
      { keys: '\r', name: 'older' },
      { keys: '/', name: 'prompt-older' },
      { keys: 'Re\r', name: 'miss' },
      { keys: ' ', name: 'after-miss' },
      { keys: '\x1b[D', name: 'years-older' },
      // 每一年都有的字：換過去真的搜得到。
      { keys: '\x1b[A' },
      { keys: '\r' },
      { keys: '/' },
      { keys: ']\r', name: 'hits-all' },
      { keys: '\x1b[D', name: 'left-all' },
      { keys: '\x1b[D', name: 'years-again' },
      { keys: '\x1b[B', name: 'years-down-again' },
      { keys: '\r', name: 'older-again' },
      { keys: '/', name: 'prompt-again' },
      { keys: ']\r', name: 'older-hits' },
    ],
  },
];
