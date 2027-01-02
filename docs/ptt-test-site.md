# 測試用的 PTT 站（整站往返 e2e）

動 `tools/ptt-test-site/**`、`tests/e2e/test-site/**` 或 `.github/workflows/ptt-test-site.yml` 前先讀。

## 為什麼

開新留言系統（`CONFIG_NEST`）的功能，真 PTT 換系統之前沒有地方可以實際送一次；而且真 PTT 的登入額度很緊，
不能拿來反覆測。這裡用 upstream pttbbs 的原始碼在 CI runner 上架一整站，網頁真的連上去登入、進板、送留言。

| | 位元組從哪來 | 驗得到 | 驗不到 |
|---|---|---|---|
| offline e2e | 測試自己寫／錄好的 cassette | 畫面、版面、互動 | server 會不會真的這樣回 |
| PTT Source Screens（`ptt-src-screens.md`） | upstream 的畫面函式，逐一直接呼叫 | 解析器認不認得 upstream 的新畫面 | 登入、鍵序與等待時機、寫入有沒有成功 |
| **測試站** | upstream 整站的 `mbbsd` 行程 | 整段往返：送出去、server 收下、重讀看得到 | 真 PTT 自己加的私有改動、真網路的延遲 |

## 架構

```
build.sh ── 寫 pttbbs.conf（sample ＋ 測試站的覆寫）→ upstream 自己的 `make all`／`install`（CI 存成快取）
start.sh ── （需要時先跑 build.sh）→ initbbs → shmctl init → nest.ctl import-boards → 種子帳號、看板、文章 → mbbsd -d -p <port>
ws_bridge.mjs ── Vite dev server 的 `/bbs` WebSocket ⇄ 127.0.0.1:<port> 的 TCP（代替 proxy 到 ws.ptt.cc）
tests/e2e/test-site/*.spec.js ── Playwright project `test-site`
```

- **不寫 upstream 的替代品**：設定只用 `pttbbs.conf` 的開關，種子程式（`seed.c`）呼叫 upstream 自己的建帳號、
  建板函式，用 upstream 編 util 的規則編。upstream 改資料格式時，種子跟著對。
- **`/bbs` 的橋只在 `PTT_TEST_SITE_PORT` 有值時才掛**，目的地寫死 127.0.0.1。平常 `yarn start`、正式版都沒有它
  （守護 `tests/unit/ptt_test_site.test.js`）。
- 站名用「批踢踢實業坊」：App 靠它認登入前後的畫面，跟真 PTT 走同一條判定。
- 帳號只有 `start.sh` 種的那幾個（平常用的 `e2ealice`、`e2ebob`，加上下面「留言」表裡五個特別狀態的），密碼每次隨機產生、
  在 log 裡遮掉，只活在那個 runner 上。

## 什麼時候跑

- 改到這套檔案的 PR、每天一次（upstream 改了留言協定要在使用者遇到前知道，紅了開 issue「PTT 測試站檢查失敗」）、
  手動 dispatch。
- **不加進每個 PR**：一輪要佔六台 runner 各四分鐘，一般 PR 用不到。有 paths 過濾 ⇒ 不可加進 dev 的 required checks。
- 分六格平行跑（留言、功能、電腦-看板、電腦-選單、手機、按鍵），**每格自己架一站**：走遍用的是同一個帳號，擠在一站會互相影響。
  編好的站（`build.sh` 裝好、還沒建站）整個存成快取，鍵＝upstream 版本＋`build.sh`＋`seed.c` ⇒ 同一個版本只編一次，
  架站只剩幾秒；沒有快取時編譯要 3～5 分鐘（多半是 Go 的服務）。每天的排程在 dev 上存，之後的 PR 都拿得到；PR 自己
  存的只有那個 PR 用得到。**PR 沒有最新版就用最近編好的那版**（upstream 幾乎天天改，不然每個 PR 的第一輪六格各重編兩分鐘；upstream
  壞了也不會擋 PR），log 裡「測試站開好了」那行印的就是用了哪一版。排程與手動跑一定用最新版 ⇒ PR 要對著剛改的 upstream 測時，先在 dev 手動跑一次。會影響編譯結果的東西只能放 `build.sh`。
- **合併前看每一格的秒數**：整支 PR 等的是最慢的那一格。六格差不多長（各約 200～220 秒，其中架站、裝套件約 40 秒），加了情境讓某一格
  變成最慢的 ⇒ 先搬檔案或縮短再合併。
- 六格同時佔著 runner（帳號同時約 20 個 job）⇒ 這種 PR 的一般檢查會有幾個 job 多排隊兩分鐘；沒動到這套檔案的 PR 不受影響。
  每天的排程任何一格紅都只開一張 issue。
- 截圖以 base64 印在 log（`SHOT <檔名> <base64>`，**綠的也印**），雲端 session 讀得到 log、下載不到 artifact ⇒ 要看畫面就抓
  那一格的 job log 把那行 `base64 -d` 出來，不必為了看圖另開試驗分支。

## 踩坑

| 現象 | 原因／做法 |
|---|---|
| 種子程式編不過，訊息說 UTF-8 在 Big5 原始碼裡 | upstream 的 `mk/clang_src.py` 只收 Big5 的 `.c` ⇒ `build.sh` 先用 iconv 轉 |
| 開站停在 `shmctl init`，最後一行是 notify.svc listening | `shmctl init` 逐一等每個服務返回，upstream 的 `notify.svc` 卻留在前景 ⇒ `start.sh` 包一層放到背景。同類問題看「站台指令一律限時」印出的是哪一個 |
| `import-boards failed: connect to …/nest.svc.sock`（偶發） | `shmctl init` 返回時 nest.svc 還沒開好 socket ⇒ `start.sh` 先等到它在（最多 30 秒） |
| `invalid UTF-8 was detected in one or more arguments` | runner 的 `timeout` 只收 UTF-8 參數，站台工具要 Big5 ⇒ `start.sh` 的 `run` 進到子行程才轉 |
| 六格一起紅 | 先看 log 是編不過，還是 `seed_comments` 回 ERR：多半是 upstream 又搬目錄、改名或換了 nest.svc 的線上格式，不是被測 code |
| 開文變成「要直接進入實況模式看新推文嗎？」 | 18 秒內連開同一篇到第 11 次，PTT 會先問（`livepost.c#live_check_repeat`；換篇、超過 18 秒都歸零），測試按得快就會碰到 ⇒ 同一條 spec 不要連開同一篇超過 9 次 |
| 「回到同一篇」認不出是哪一篇 | 種子文章沒有「※ 文章網址」⇒ `currentPostAid` 拿不到；用測試自己發的文章驗 |
| PTT 的「按任意鍵」訊息一閃就不見 | 先看 `autoLogin._done`：自動登入還沒收手時會替使用者按掉 |
| 點列沒反應、或變成離開 | `locator.click()` 要給 `position` 點中間（預設點可能落在左邊的離開帶）；連點之間等 `__app.dblclickTimer` 清掉（`tests/e2e/README.md`） |
| 找不到右鍵選單的項目 | 電腦版只有成組的小按鈕有 `data-cmenu`，一般項目用文字找 |
| 開了 `hasTouch` 之後讀不到「主功能表」、登入逾時 | App 看到觸控就進手機版面，標題列收起來了 ⇒ 電腦那一段要先設 `mobileLayout: 'off'`；要用手指點才需要 `hasTouch` |
| 用 `nest.ctl comment` 留言，正在看實況的人收不到 | 新留言只有 mbbsd 自己寫的才會推出去（`mbbsd/post.c#CommentAddRecord` 的 `ipc_pub`）⇒ 用 `helpers/site_user.js` 的 `SiteUser`：直接 TCP 登入另一個帳號（約半秒，不開瀏覽器），`say()` 留一則、`burst()` 一次連發、`throwWaterball()` 丟水球 |
| 留到一半 PTT 不再收（`◆ 系統禁止短時間內大量留言`） | 同一個帳號每分鐘最多 60 次（`bbs.c#comment`，按了 X 就算一次）⇒ 換人留，或等下一分鐘 |
| 測試裡連續留了幾則，列表的則數卻沒變 | 同一個人三分鐘內的下一則會併進上一則（見「留言」）⇒ 要數則數就換人留，或用種子留言 |
| 看板沒有「封存文章」 | `bin/post` 發的都是今年 ⇒ 要有封存得自己種 `.DIR.a<年>`；畫面判讀先用畫面場景 `archive_*` 驗 |

## 走遍每個畫面

從主功能表開始，自己走過選單、文章列表、文章和按鍵叫出來的詢問框，在每個畫面上點、按。走法在
`tests/e2e/helpers/walk_driver.js`，判準是 `tests/e2e/helpers/walk_rules.js` 的純函式（unit `e2e_walk_rules.test.js`），
**只看使用者看得到的事，不問產品自己的判斷函式**。每一段自己一格，各登入一次：

| 段（測試標題） | spec | 走什麼 | 判準 |
|---|---|---|---|
| 走遍每個畫面（看板）、（選單） | `walk_screens` | 電腦版面，每個畫面一片格點，移動滑鼠、點擊 | 指標看起來不能點 ⇒ 點了不可以送鍵；看起來能點 ⇒ 點了要有反應（翻頁、頭尾的箭頭已經在頭尾時除外） |
| 走遍手機畫面 | `walk_mobile` | Pixel 7 的視窗與觸控：輕點一片格點；底部工具列、上方列的按鈕逐一按；文章捲到底看浮層 | 見下 |
| 走遍常用按鍵 | `walk_keys` | 電腦版面的文章列表、我的最愛、文章、主功能表、個人設定區、三個詢問框、「按任意鍵」，各按移動鍵、Tab、Esc、F1～F12、空白、Enter、幾個字母 | 見下 |

共同的一條：PTT 在問問題 ⇒ 點空白、按方向鍵或 Esc 只可以取消，不可以替使用者回答（vgetstring 只有 Enter、^C 會結束輸入；
預設是「是」的題目，連 ^C 都算回答）。

**手機**沒有指標可看，能不能點從看得到的東西判斷：按鈕、連結、卡片、原樣列表裡有編號或「(X)」的列是能點的，其餘是空白。
空白處輕點不可以送鍵（PTT 在問、或在等任意鍵時，取消與繼續除外）；卡片點了 PTT 畫面要真的動，只有底色移過去不算。
離連結、按鈕 12px 內的不拿來當空白處（瀏覽器會把手指的那一下算給它）。按鈕不可以互相蓋住、不可以超出畫面，按了要有反應
（點擊波紋不算）；會發文、離站的只走到詢問框。

**逐鍵**：一次按鍵要送出東西或看得到反應（含捲動）；都沒有就要在 `DEAD_KEYS` 裡，**每一條都要寫出處**。移動鍵停在頭尾時
不會動 ⇒ 先按反方向退一步再試。按完要看得出在哪裡（標題列、狀態列、提問、寫著怎麼離開），而且不用重新連線就回得去。

抓到的先重新走進來再試一次：什麼都不做時它自己不送、再做又一樣，才算問題（列表會在背景抓頁，剛好撞上的印成「沒有重現」）。
手機原樣列表的邊緣翻頁區是設定裡寫明的功能，由 `edgePagingTap` 放過；其他送鍵照樣算問題。

點空白處只等 click 送到、再兩幀（`w.clicked`）：送鍵的 handler 是同步的，固定等 80ms 一輪就要多一分鐘。

**PR 上，按了沒有作用的鍵不重點一遍**：停在原來的列表、文章（`screenKey` 相同、已經點過疏的格點）⇒ 只輪著點一種能點的、一列空白處（`repeatShare`），
`SCREEN` 多一個 `repeat`。每天那輪（`PTT_TEST_WALK=full`）照樣全部點。

log 裡 `SCREEN {…}` 是走過的畫面（`at` 是第幾秒），`PROBLEM …` 是抓到的，附之前、之後的畫面；`8 秒都沒停下來` 是網頁一直
有東西在改，會拖慢整段，手機也一直耗電 ⇒ 去查是誰在改，不要在 `walk_driver.js` 排除它。

**時間上限與至少幾個畫面**在 `walk_rules.js` 的 `LIMITS`，到時間就停在下一個畫面之前：

| 段 | PR（上限／至少） | 每天與手動（上限／至少） | 平常走到 |
|---|---|---|---|
| 看板 | 3.5 分／23 | 15 分／26 | 32 個，約 165 秒走完 |
| 選單（加上文章裡會問問題的幾個鍵） | 3.5 分／28 | 15 分／32 | 43 個，約 160 秒走完 |
| 手機 | 3.5 分／10 | 15 分／12 | 16 個，約 155 秒走完 |
| 按鍵 | 3.5 分／7 | 15 分／8 | 10 個，約 140 秒走完 |

- 誤報 ⇒ 改判準，並在 `tests/unit/e2e_walk_rules.test.js` 加那一條；不要用畫面名稱跳過。
- 要多走一個畫面 ⇒ 電腦版的文章列表、文章的按鍵加進 `LIST_KEYS`／`ARTICLE_KEYS`，選單項目是從畫面讀的，不用加；手機與逐鍵在
  spec 最後那串 `visit` 加一行。
- 新的一段 ⇒ `LIMITS` 加一筆，workflow 的 matrix 加一格（`ptt_test_site.test.js` 守兩邊一致）。
- 編輯器要用 `^X` → `a` 放棄離開：直接斷線的話，下次登入會先問要不要救回那篇，自動登入走不過去。

## 留言

`Test` 板第二篇「[測試] 留言區」有三十幾則留言：多人（含原 PO 與登入的那個帳號）、同一人連續幾則、自動折行與自己換行的
多行、中間空一行、網址（含折成兩列的）、`>>樓號`、本人刪掉的、板主移除的、12 個字的帳號。內容在
`tools/ptt-test-site/comments.json`，要加一種就加在最後（前面的樓號被別則引用、測試也用）。

- **`seed_comments.mjs` 直接對 `nest.svc` 的 socket 送**，不用 `nest.ctl comment`：它的時間一律是現在，而同一個人三分鐘內的
  下一則會併進上一則（`engine.go#AddComment`），做不出「連續幾則」。時間從固定的日期起每則隔五分鐘。
- 不要讓別人回 `e2ealice` 的樓、或用 `@` 提到她：那會變成她的通知，走遍看到的主功能表就跟平常不一樣。
- **舊格式的推文這裡看不到**：換系統時 `nest.ctl import-board` 把推／噓／→ 都轉成新留言，重新產生的文章檔只剩新格式
  （upstream `docs/guide/nest_migration.md` 第 5、8 步）⇒ 不另外種；舊格式由 offline 的錄製檔守。

| 誰 | 做什麼 |
|---|---|
| `list_new_comments.spec.js`（留言那格） | 自己發一篇、讀完，別人再留三則 ⇒ 文章列表那一列標「+3」（電腦、手機版面），點了開文並停在第一則新的；再多一則 ⇒ 手機首頁「我發過的文章」那一列標「+1」，點了開回那篇停在新的；最後在自己的文章裡從手機改自己的留言、再刪掉 |
| `mail_reply.spec.js`（功能那格） | 寄一封信給自己，手機版面讀它、按「回信」在寫文章頁寫好寄出，停在信箱，打開看到內文與引言；信箱按「寫信」、文章裡在帳號上按右鍵「寄信給」各寄一封新的，後者寄完回到那塊板的同一篇 |
| `my_comments.spec.js`（留言那格） | 留言區那篇裡按 `E` 進「我的留言」，電腦與手機各點一下自己的留言 ⇒ 開始改；右鍵「修改這則留言」把最後一則改成多行、重開確認、再打開取消；看留言者、檔頭作者、列表（列表好讀、原生）上作者的名片，關掉後都還在原處；手機長按列表卡片與推文看名片、從名片寫信 |
| `login_account.spec.js`（功能那格） | 五個特別的種子帳號自動登入：`e2eidle`（500 天沒上站＝閒置，要收信箱驗證碼）、`e2enomail`（沒有聯絡信箱）、`e2eforced`（站方要求重設信箱）、`e2enew`（還沒認證）、`e2ebanned`（停權）⇒ 停在 PTT 的說明，不替使用者按掉；後兩個按任意鍵照樣進主功能表；存了好幾個帳號：電腦首頁換過去，手機登出後換回來，再換到密碼錯的；首頁的「我的最愛」走一遍：用 PTT 的 `a` 加三個板、照順序列出、新文章記號、點卡片進板、讀完記號消失（電腦與手機）；「整理」電腦用拖的、手機按「移到最上面」、刪一個板、改目錄名、加目錄與分隔線、把一個板搬進剛加的目錄，各存一次，登出再登入都還在；打開那個目錄看得到那個板，搬到上一層、回去時先存，最上層有它 |
| `resize_article.spec.js` 最後一段（留言那格） | 官方實況：`v` 進去，另一個帳號連發 9 則自己出現；往上捲時來新的不被拉走、End 回底；防閒置送出之後、改視窗高度之後還收得到；← 回列表，防閒置之後別人丟的水球馬上出現（連兩則） |
| `rate_post.spec.js`（功能那格） | 第一條結尾借同一次登入走精華區與文摘（`helpers/walk_essence.js`，用站台的 `bin/gem.ctl` 在測試裡收錄，docs/board-list-smooth-scroll.md §1）。開放評分的 `Rated` 板：文章裡按 `%` 出現 PTT 的評分選單（不是長推文），推了之後「已推」留到使用者按掉，列表的「推」欄變 1；手機從「更多」的「評分」選噓、看明細、取消，沒開放評分的看板沒有這一顆 |
| `comments_read.spec.js`（留言那格） | 四種留言樣式（文章裡 `o` → `c`）各一次：每一列是誰、第幾樓、哪幾列是同一則、字對不對；一開就按 End 從文末往回讀，結果要一樣；換成手機版面從頭、從文末各讀一次，長留言接回來要等於種子的原文；「只看原 PO」的則數＝看得到的則數；黑名單的人整則不見 |
| `helpers/walk_comments.js`（按鍵那格＝電腦版面、手機） | 翻完整篇、開選單、只看原 PO、展開與收起「略過 N 則」、點 `>>1` 跳過去再回來；手機再加選取文字頁、下一篇。每一步要有反應、不可以送鍵、版面不可以重疊或超出畫面 |
| `post_edit.spec.js`（功能那格） | 登入的帳號發的一篇（`post.edit`）、兩個人留言，電腦右鍵與手機「更多」各「修改這篇」一次，重開確認只有那幾行變了、留言還在、停在原來的地方；手機那次順便改標題，檔頭與列表都是新的；另一篇（`post.color`）有顏色與太長的行鎖住，改它們前後的行，存好後顏色與長行都還在 |

預期的列在 `helpers/site_comments.js`，折行照 upstream `commenttext.go#WrapComment` 自己算一次。

## 加一個情境

在 `tests/e2e/test-site/` 加 spec，用 `helpers/ptt.js` 的 `autoLoginBoot`、`gotoBoard`。這裡不受「一輪只登入一次」
的限制（那是真 PTT 的額度）。驗「有沒有送成功」要**退出去重開**再看，不能只看送出當下的畫面。
會發文的 spec 檔名要排在 `comment_*` 後面（照檔名順序跑，那兩支開的是板上最後兩篇）。種子的第一篇有 90 行，要捲動、翻頁就開它。
檔名是 `comment*`、`my_comments`、`list_new_comments`、`markdown_post`、`next_article`、`resize_article` 的跑在「留言」那格，其餘沒有「走遍」的都在「功能」（workflow 的 matrix）。
測到一半要別人發一篇新文章：在站台資料夾跑 `bin/post <板> <標題> e2ebob next.6`（例 `next_article.spec.js`），內文借 `start.sh` 寫好的檔，
不要由 spec 自己寫檔到站台資料夾（CodeQL 會當成不安全的暫存檔擋下 PR）。
要「沒人開過的文章」（已讀、未讀）用 `NextRead` 板；其他 spec 不要去那裡開文章。
需要新的帳號、看板或文章時加在 `start.sh` 的「種子資料」。
