# 首頁儀表板（`home_dashboard.js`）

動 `home_dashboard.js`、`components/HomeDashboard` 前先讀。

## 是什麼

主功能表（`【主功能表】`）上蓋一層面板：我的最愛的看板卡片（有新文章的標「有新文章」）、最近去過的看板、新信提示（`你有新信件`）。點卡片進看板，「原生主選單」收起面板。開關 `enableHomeDashboard`（預設開，在安全模式名單內）。

## 規則

- **稍後再讀／最近讀過兩區**（`recent_articles.js`，見 `docs/recent-articles.md`）：清單在 `pttchrome.recentArticles`，面板只照畫；點一列走 deep link、✕ 只移出清單。
- **我發過的文章一區**（`my_posts.js`，見 `docs/my-posts.md`）：只列現在登入的帳號發的；一筆都沒有就沒有這一區。每列兩行、列高固定（「復原」列才會一樣高）。
- **文章各區的總篇數與「看全部」**（稍後閱讀、我發過的文章、離線文章、最近讀過；共用 `ArticleGroup`）：標題後面是總篇數，收起時各列 `HOME_ARTICLE_LIMIT`＝8 篇，超過才有「看全部 N 篇」／「收起」。不送鍵、沒有開關。
  - 篇數只算還在的；列哪 8 列、要不要那顆按鈕看「畫出來的列」（含剛移除等「復原」的）⇒ 等的那 6 秒版面一像素都不動，9 篇移除 1 篇時按鈕跟那一列同時收掉。
  - 展開狀態各區各自，放在 `HomeDashboard`（離開首頁時各區元件會卸載），重新整理網頁才回到收起。
  - 收起後標題在視窗上面 ⇒ 捲回看得到標題；看得到就不動。

- **不是 modal**：焦點留在 `#t`，鍵盤照常送 PTT。面板開著時打任何鍵（純修飾鍵、F 鍵、⌘R 除外；⌘R 要讓 screen_refresh 認成首頁，面板先收起就變整頁重載）⇒ 面板收起、那個鍵照原生走。這一趟留在主功能表期間不再出現，離開主功能表再回來才出現。
- **認不出 ⇒ 原生**：只在「標題列是主功能表＋畫面上有 `(F)avorite` 選單項＋游標不在輸入欄」時出現（`isHomeScreen`）。
- **抓我的最愛＝原生鍵**（`fetchFavorites`）：`Ctrl+Z f`（menu.c#ZA_Select 的「我的最愛」，任何畫面都能進根目錄、不動主功能表的游標）→ 讀頁 →（進來不在第 1 頁就跳 `1⏎`）→ 一頁滿 20 個就跳 `<最後一號+1>⏎`，被夾回同一頁＝沒有下一頁（stuff.c#search_num）→ 跳回進來時的游標 → `q`。最多 `FAV_MAX_PAGES` 頁。一個板都沒加（`board.c#brdlist_empty_renderer` 那句話）⇒ 直接 `q`，不算失敗。每一步落地不符就停手（`fail`），人留在 PTT 給的畫面上。
- **什麼時候抓**：面板出現後等 `AUTO_FETCH_DELAY_MS`，快取超過 `FAV_TTL_MS` 才抓；中間使用者打字、線路有別人的事（`serializedOpHint`、CommandQueue 不閒、deep link／斷線回到原處還在排程）就不抓。失敗後 TTL 內不重試。
- **手動更新＝重新整理**：面板的「更新」、F5／⌘R、手機工具列「重整」、手機下拉，全部走 `screen_refresh` 的 `home` target（面板畫著才算；收起後的原生主功能表照舊不接，F5 交還瀏覽器），同一道冷卻、同一套忙碌提示，最後落到 `fetchFavorites`。下拉在整片卡片按鈕上也能起手（`pull_refresh.ignoredTarget` 對 `#homeDashboard` 放行）；點一下不會走出 slop，拉過門檻也不會變成點卡片。
- **逛完看板回來的「有新文章」不重抓**（`newestArticleUnread`）：看板的未讀旗標是 `board.c#check_newpost` ＝ `brc_unread_time(lastposttime)`，`lastposttime` 是 `.DIR` 最後一筆（最新一篇、不含置底）的建立時間（`cache.c#setbtotal`）⇒ **只看最新一篇讀了沒**，與讀過其他哪幾篇無關。文章列表 settle 時，最新一篇看得出來（它下面接置底 ★ 或空白列）就讀 cell 8 的已讀標記（`bbs.c#readdoent`）：`+`／`M` 未讀；` `／`m`／`~`／`=`／`s`／`*` 已讀（`check_newpost` 傳 modified 0，有新推文不算）；`S`／`#`（分不出 1／2）、`!`／`D`（蓋掉未讀資訊）、刪除文、最新一篇剛好在條目區最後一列、搜尋結果／文摘 ⇒ 看不出來，不動。只在那個板是我的最愛時才讀滿整頁（每次 settle 都跑）。使用者自己開原生我的最愛時照抄那一頁的 ˇ（`withFavPageUnread`，只改已有的板）。兩者都寫回快取、一個 byte 都不送。
- **列的讀法**（`parseFavRow`，board.c#brdlist_renderer）：編號（`%6d`／舊版 `%7d`）→ 未讀「ˇ」→ 板名 → 類別 → `◎Σ☆` → 中文敘述 34 格。未讀看「編號與板名之間有沒有 ˇ」，不靠欄位位置。分隔線、目錄、禁入不收。按 `y` 列全部看板（variant `all`）不收；按 `c` 的新文章模式（row2「總數」）只收那一頁、不翻。
- **進看板**＝搜尋彈窗的「前往看板」同一條（`submitSearch(core, 'board', name)`，`s<板>⏎`，閱讀紀錄 `board-search`）。**開信箱**＝`Ctrl+Z m`。
- **手機**：標題「首頁」與「原生主選單」都放在 App Bar（`MobileAppBar` 訂 `homeDashboard.onChange`，面板開著就把標題換成「首頁」、右邊多一顆「原生主選單」）；面板自己不再畫那一行大標題，只有新信時留一行放「開信箱」。理由：App Bar 寫「主功能表」、底下又一行「首頁」，兩行標題吃掉一排卡片。桌機照舊。
- 閱讀紀錄：面板的捲動位置是 `home` 紀錄（`readingPosition`：面板頂端那張卡片或那一列文章＋離上緣幾 px，只存身分不存像素；key 帶區別 `later:`／`mine:`／`read:`／`saved:`，同一篇可能每區都有）。最近讀過、最近去過的看板點進去的那個會排到最前面 ⇒ 頂端那個連同後面各個一起記（`rows`），還原時用第一個沒往前移的，不跟著跳到清單開頭。從面板出發的交易——點看板／最近看板（`board-search`）、點文章（`deep-link-jump`）、抓最愛（`home-favorites`）、開信箱（`home-mail`）——不論結果都交回待還原錨，面板下一次畫出來（或更新完重畫）時由外殼的 `useLayoutEffect` 呼叫 `applyPendingViewport` 套用；那張卡片不在了就不動。按「原生主選單」或打字收起面板 ⇒ 作廢。debug 錄製檔 `homeDashboard.viewportRestore`（saved／applied／dropped）。
- **切換帳號**：自動登入存了好幾個帳號才有這顆鈕（手機也因此多出那一行），見 `enhanced-addon.md`「多組帳號」。
- 快取：`pttchrome.homeFavorites.v1`（清單＋時間＋是哪個帳號的，換了帳號就丟掉重抓；跨重整保留只為了先畫出來；已讀標記只對這次登入有意義，所以「新鮮」只算這一頁抓過的）、`pttchrome.homeRecentBoards.v1`（最近看板，文章列表 settle 時記）。
- 滑鼠：面板在 `#BBSWindow` 外。App 的滑鼠入口在 window（滾輪是 capture），`_onUploadLayer` 認 `#homeDashboard` 放過；按鈕 mousedown `preventDefault`（不搶 `#t` 焦點）＋ stopPropagation。
- e2e：`installReplay` 預設把 `enableHomeDashboard` 關掉（畫主功能表的 spec 不能被面板擋住、多送 byte），live 的自動登入 prefs 也關掉；只有 `home_dashboard.offline.spec.js` 以 `bootOffline(page, ptt, { homeDashboard: true })` 打開。

## 整理我的最愛（`fav_order.js`）

「我的最愛」旁的「整理」：列出最上層的看板、目錄、分隔線，可以排順序、刪、改目錄名、加目錄與分隔線，按「存回 PTT」才照著做。
pref `enableFavOrder`（預設開，在安全模式名單內）。目錄裡面的看板不做。讀畫面與算要做哪幾步在 `fav_order_doc.js`，頁面在
`components/FavOrder`（外殼同「寫文章」頁）。

- **改的時候 PTT 停在主功能表**：打開時 `Ctrl+Z f` 整份讀一次（不用首頁的快取，那份沒有目錄和分隔線）就退出來；按「存回 PTT」再進去一次。
- **頁面上**：刪掉的列留在原位、可以按「復原」；要存的裡面有刪除就先列出來再問一次（目錄寫明裡面的看板也會移出），沒有就不多問。目錄名稱空的、超過 48 格、PTT 畫不出來的字當場擋（`folderName`）。
- **存**：整份再讀一次，跟打開時一樣才動手 → 照 `planSteps` 一步一步做，每做一步等清單那一頁跟預期一樣（`applyStep`）→ 整份再讀一次 → 游標放回原來那一項 → `q`。讀回來的同時換掉首頁的清單（`adoptFavorites`），不另外重抓。
- **先後**：刪除（編號大的先，前面的編號不會變）→ 改名 → 加（由後往前，新目錄加完馬上改名）→ 搬。每一步都先 `<編號>⏎` 等游標到了。合起來一次最多 `MOVE_LIMIT`＝20 步，超過就先做 20 步、說還有幾項，再按一次。

| 做什麼 | 鍵 | PTT 的行為（`board.c`） |
|---|---|---|
| 刪除 | `d` → 最後一列 `你確定刪除嗎? [N/y]` → `y⏎` | `fav_cmd_toggle_or_del`；`vans` 要 ⏎，不是 `y` 開頭就不刪。**沒有復原，目錄連裡面的看板一起** |
| 改目錄名 | `T` → 倒數第二列 `請修改名稱: ` 帶著舊名字 → `^Y` 清空＋新名字，看到完整的才 `⏎` | `fav_cmd_edit_title`；**這個提問沒有「不改」**，`^C` 會寫回空的名字 |
| 加目錄、分隔線 | `g`、`L` | 沒有提問。加在最後再搬到游標那一列（`move_in_current_folder(brdnum, curr)`）⇒ 插在那一項前面，清單是空的就是第一項；目錄的名字固定是「新的目錄」 |
| 搬 | `M` → `請輸入新次序:` → `<次序>⏎` | `imovefav`；空的、超出範圍 ⇒「輸入範圍有誤」要多按一鍵 |

- **什麼時候才答 `y`**（`canConfirmDelete`）：問句一字不差、預設是 N、欄位還是空的，而且上面那一頁就是預期的那一段、標著「>」的正是要刪的那一項（編號、種類、名稱）。差一點就按 `^C`（連打了一半的都清掉，一定不是 y）、停手。
- **次序＝搬完之後它在第幾個**，往下搬不用另外加一（`fav.c#move_in_folder` 先記下 dst 那一格，中間的往回補，再放進去）；整份從 1 算，目錄、分隔線也算。做完游標留在**原來那個編號**（刪掉最後一項就往前一項）。只搬真的換位置的（`planMoves`：最長遞增子序列不動）。
- **停手**：看到的跟預期不一樣就不再做下一步，退回主功能表。已經做的留著，使用者改的也留著；下次存之前重讀對不上，就換成最新的那份、把使用者改的接過去（`rebaseEdits`），請使用者看過再按一次。
  - 要刪的已經不在 ⇒ 當刪好了；要改名的目錄不在 ⇒ 說出來；有同名的目錄又對不上 ⇒ 分不出哪一個，刪除與改名都不帶過去。
  - 停在改名的提問 ⇒ 先打回舊名字再 ⏎。加的鍵送出去、沒看到結果（`_unseen`）⇒ 下次讀到多出來的那一個就是它，不再加一次。
  - 分隔線、目錄各 64、全部 1024（`fav.h`）滿了，PTT 說一句「新增失敗…」⇒ 照原話給使用者看。按掉之後底列是空的、PTT 不重畫 ⇒ 跳一次號補回來才認得出清單。
  - 讀或做到一半改了列數（轉手機）時，PTT 要等下一個鍵才照新的列數重畫（`docs/terminal-size.md` §3）⇒ 認不出，停在 PTT 的清單。
- **不接管**：有一列認不出、編號不連續、按 `c` 的新文章模式（第一欄是文章數）、`y` 列出全部、超過 `FAV_ORDER_MAX_PAGES` 頁。從主功能表進去的一定是最上層，也沒有關鍵字過濾（`board.c#choose_board` 的 keyword 是區域變數）。
- **PTT 離線時才寫檔**，斷線、被踢都會寫 ⇒ 不會掉；同一個帳號兩邊都連著時，後離線的那邊整份蓋掉 ⇒ 頁面上寫一句提醒。
- **斷線**：頁面收掉（重新連線的框在它下面），還沒存的留在記憶體，斷線提示框寫一句，同一個帳號下次按「整理」接回來。
- **拖曳**：把手收 pointer 事件＋`setPointerCapture`，`touch-action: none` 只下在把手上（其他地方照樣捲清單）；拖到清單上下緣 56px 內每幀自己捲。拖的時候只用 transform 移，放開才換順序 ⇒ 每一列要一樣高（打名稱的欄位放在頁面下方，不放在列裡）。不用拖：把手上按 ↑↓ Home End，或「移到最上面」。

測試：`fav_order_doc.test.js`（隨機改一通照 PTT 的規則重放、可不可以答 y、接回使用者改的、每種列）、`fav_order.test.js`（送鍵與每一種停手）、`fav_order_ui.test.jsx`（畫面、鍵盤、拖曳的分支）、`parse_failure_degrade.test.js`；真的手指拖曳與打字在 `mobile_home_dashboard.offline.spec.js`，真的存回去在測試站 `login_account.spec.js`。

## 測試

unit：`home_dashboard.test.js`（主功能表指紋、列的讀法、最新一篇的已讀標記、送鍵序列與翻頁／夾回、收起與自動抓時機、逛完看板更新未讀、更新鈕接 screen_refresh）、`home_dashboard_ui.test.jsx`（外殼照 state 畫、按鈕接到控制器、不搶焦點、滑鼠不外洩、真版面的捲動位置還原）、`home_show_all.test.jsx`（總篇數、看全部／收起、展開狀態與位置保留、跟「復原」列一起時不跳動）、`screen_refresh.test.js`／`mobile_toolbar.test.js`（`home` target）、`reading_record.test.js`（`home` 欄）。offline e2e：`home_dashboard.offline.spec.js`（自動抓 → 卡片、點卡片送 `s`、真鍵盤打字收起且鍵照送、原生主選單、pref 關、逛完看板不再標有新文章、F5 重抓）、`mobile_home_dashboard.offline.spec.js`（在卡片上下拉重抓、工具列重整、捲到中段點看板回來捲回原處、最近讀過展開後點一篇讀完回來停在原處、App Bar 標題＝首頁且「原生主選單」在 App Bar）。
