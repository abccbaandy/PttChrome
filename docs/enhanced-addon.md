# Enhanced Add-on（黑名單／樓層／自動登入）

原生整合自 `3rd_script/PttChrome ...Enhanced Add-on`（原為 DOM-scraping userscript）。功能改用內部
`TermChar[]` 結構，不爬 DOM。測試：`yarn test:unit`（純邏輯＋渲染，不連網，見 `tests/unit/`）；
畫面行為走 offline e2e（`yarn test:e2e:offline`，live 只剩核心 `core.spec.js`）。

## 純邏輯核心：`src/js/comment_parse.js`
- `rowToText(chars)`：`TermChar[]`→Unicode（DBCS 合併，比照 `term_buf.getRowText`）。
- `parseComment(text)`→`{type:'推'|'噓'|'→', userid(lower), contentCol, anonymous?}|null`。
  **必須**結尾有時間戳 `COMMENT_TIME_RE=/\s\d{1,2}\/\d{2}\s+\d{2}:\d{2}\s*$/`（`string_util.js`，與 `push_screen.js` 共用），
  用以排除「內文中的推文格式文字（無時間戳）」與「`※ 編輯: … MM/DD/YYYY HH:MM:SS`」被誤計樓層。
  id 照 `names.c#is_validuserid`（`[A-Za-z][0-9A-Za-z]{1,11}`）或小天使匿名 `<暱稱>小天使`。官方終端格式（型別色碼、IP iff `BRD_IPLOGRECMD`、對齊 iff `BRD_ALIGNEDCMT`、FORWARD/轉錄不計樓）內嵌 `comment_parse.js` 的「Official cross-validation」docstring；交叉驗證測試見 `comment_parse.test.js`「official cross-validation」+ fixture `IpComment_M.1621089154.txt`／`Forward_M.1644506392.txt`。背景見 `docs/ptt-official-app-research.md`。
- **新格式推文**（post.svc：`[N] id 時間` 標頭＋`│` 內容列；upstream 87c3a1f3 起改成 `id: 內容 … [N]`＋縮到內容欄的續行，
  兩代與舊格式都可同篇並存，續行判準 `modernCommentBodyText`）：`parseModernCommentHeader`＋
  `ModernCommentThread`，自帶樓號、不吃 FloorCounter、不參與合併；黑名單連內容列一起藏。協定見
  `docs/pttbbs-screen-protocol.md` §11.11，守護 `tests/unit/modern_comment_parse.test.js`。
- `parseListAuthor(text)`→userid|null。**欄位常數 cols 17~28**（CONFIRMED 2026-06 對 C_Chat 校準）。
  fail-safe：非 userid→null→不隱藏。行首全形字（舊版 `●` 游標）造成位移→fall through（可接受的 under-hide）；現行游標是半形 `>`（pttbbs `b9a5029f`），不位移欄位。
  守護：`comment_parse.test.js`（欄位表，對 `bbs.c#readdoent`）＋ live `core.spec.js`「產品解析器認得列表列」（有序號的列 ≥70% 有 `data-list-author`，PTT 改版位移會先紅）。
- `FloorCounter`：`seq`(總樓)、`sub`(該 type 分項)；每篇文章 reset。含 **BePTT meta-latch 規則**
  （`nonComment(text)`，演算法來源見踩坑 B「BePTT 反編譯」）：非推文列在 `※ 發信站/※ 文章網址` latch 前一律歸零計數
  → 內文/簽名檔「帶假時間戳的假推文」拿到的暫時樓號被清掉，真推文從 1 起算。
  之後**每遇到一列** meta 都再歸零一次（同 pmore `comments_start`＝最後一列 `※ ` 之後）：內文貼了別篇結尾
  （自帶發信站＋推文）時，本篇樓層、新推文數、篩選則數都不會被貼來的那段墊高。
- `parseBlacklist(str)`→lower-case Set（換行分隔）。
- `parseArticleAuthor(text)`→原PO id(lower)|null，正則 `/^\s*作者\s+([0-9A-Za-z]+)/`。**僅文章首頁首行**（作者列）解析得到；翻頁後 lines[0] 是內文→null。
- **`annotateComment(text, ctx)`→逐列判斷的單一真相**（floor/hidden/pusher/contentCol/authorId 範圍）。
  `ctx={blacklist,showFloorNumbers,floorCounter,highlightAuthor,articleAuthor}`。
  推文者高亮**不在這裡**：述詞是同檔的 `isPusherHighlighted(ann, selectedPusher)`，由 renderer 現算。**單一渲染路徑
  呼叫它**（`js/screen_annotations.js#computeAnnotations`，兩模式共用）；勿為某路徑另寫一份（見踩坑 A「逐列加工走單一純函式」）。
  floor 對黑名單列仍 +1（樓號絕對正確）；hidden 短路其餘高亮。回 null=非推文列。守護測試 `tests/unit/comment_parse.test.js`。

## 渲染整合（單一路徑 `ScreenController`→`buildRow`）

> 核心渲染鏈是純 JS DOM（`src/render/`，見 `docs/easy-reading.md`「render 單軌」）：標註 `js/screen_annotations.js`、
> 控制器 `render/screen.js`、列 `render/row.js`、連結 `render/link_segment.js`、延遲預覽 `render/inline_preview_slot.js`。
> `ImagePreviewer` 仍是 React 葉子島。

- `buildRow`(`render/row.js`) 有參數 `floor`/`hidden`。`floor`→`link_segment.readChar`
  在 **col 2**（marker 與 userid 間的空格）插入 `.floorBadge`（CSS `main.css`：`display:inline-block;
  width:0;vertical-align:super` 小字上標，不位移等寬格線；`user-select:none` 故不污染複製）。
  **定位＝右對齊 userid 起始欄、向左生長**（零寬盒 `left:calc(0.5em/--floor-scale)` 右移 1 欄，內層
  `.floorBadgeNum` 再 `translateX(-100%)`）：1~2 位數落在空隙內，3 位數以上（`floorBadge--wide`，另補
  半透明深底）往 marker 方向溢出 → **作者 id 永不被蓋**。`hidden`→
  外層 bbsrow `visibility:hidden`（保留行高、不破壞固定格線）。樓層計數：黑名單推文 **仍 +1 樓**（先
  `counter.next` 再決定隱藏/移除），故編號維持絕對正確。
- **單一渲染路徑（兩模式都走 `renderScreen`→`screen_annotations.js#computeAnnotations`）**：逐列加工只有一處，無法發散。
  `term_view.redraw`/`_renderScreenLines` 傳 `enhance={blacklist,showFloorNumbers,highlightAuthor,
  articleAuthor,selectedPusher,pageState,dropHidden}`（`selectedPusher` 只給 renderer 當種子，**不進
  `annotationsKey`**）。`computeAnnotations`：`pageState==3`→`annotateComment`
  (floor／黑名單 hidden／作者高亮)；`pageState==2`→`parseListAuthor`(黑名單 hidden)。
  - 兩模式差別只在傳給 renderer 的 `lines`：原生/好讀列表選單=`buf.lines`(單頁)；好讀文章=`buf.pageLines`
    (累積長頁，`term_view.accumulatePageLines` 純 JS 去重：`resolvePageOverlap`＝狀態列行號為主、`findPageOverlap` 內文為輔，見 `docs/easy-reading.md`)。
  - **黑名單列移除 vs 隱藏由 `enhance.dropHidden` 決定**：好讀文章 `dropHidden=true`→該列不產生節點
    （整列移除、長卷無空行）；原生/列表 `dropHidden=false`→`visibility:hidden`（固定格線只能隱藏不移除）。
    不產生節點 **不位移**其餘列 `data-row`(=pageLines 絕對索引)，故選取/複製跨缺口仍對齊。
  - floor 跨頁：好讀文章 `lines=完整 pageLines`，`computeAnnotations` 每次 `new FloorCounter()` 走完整篇
    → 樓號自然正確（無 view 端持久計數器）。
- 測試讀列：`#mainContainer > span[type="bbsrow"]`(Row 外層) > `div` > `span[data-type="bbsline"]`(連結/徽章在此)。
  好讀文章（累積長頁）多一層分塊：`#mainContainer > .screenChunk > span[type="bbsrow"]`（`docs/easy-reading.md`「長頁分塊」）。
  讀推文用 `[data-type="bbsline"]` 的 **textContent**（`visibility:hidden` 列 innerText 為空），推文正則需容忍
  徽章數字：`/^(推|噓|→)\d*\s+/`。好讀文章黑名單列不產生節點→DOM 無該列（childCount 下降）。

## 原PO 推文高亮（same-author，只高亮 userid 區塊）
- 推文者 == 原PO id → **只**把 userid 欄位 `[3, 3+len)` 包成 `<span class="commentByAuthor">`（`main.css`
  `#103a5c`）。userid 起始欄 `COMMENT_USERID_COL=3`（marker 2 欄 DBCS + col2 空格；同 floorBadge 假設）；新格式推文依留言主題從第 0、3、4…欄起，用標註的 `idCol`（`data-pusher-id-col`），判斷「點到帳號了嗎」一律走 `commentIdHit`。
  char span `b0`(transparent) 透出底色、不蓋 ANSI。
- wrap 在 `LinkSegmentBuilder`（兩路徑共用）：`readChar` 在 `i===authorIdStart` 開 wrap（`_inAuthor=true`、
  segs 改 push 進 `_authorWrap`），`i===authorIdEnd` 收尾包成一個 span；`build()` 對「userid 到行尾」收尾。
  `authorIdStart/End` 任一 undefined→完全跳過。
- 原PO id 由 `view._articleAuthor` 跨頁持久：`redraw` 開頭 `pageState==3` 時 `parseArticleAuthor(lines[0])`，**有值才覆蓋**
  （翻頁 null 沿用上次；新文章首頁覆蓋）。**勿** reset，靠覆蓋即可。
- 逐列判斷由 `annotateComment` 統一（見上）。render 只負責「把回傳值畫出來」：`screen_annotations#computeAnnotations`
  →`ann.authorIdStart/End`→`buildRow` 參數（兩模式同走 `ScreenController`→`buildRow`，無第二條接線）。
- pref `highlightAuthorComments`(true)；`pttchrome.onPrefChange`→`view.*`+`redraw(true)`。i18n `options_highlightAuthorComments`。
- **自己的推文**（pref `highlightSelfComments`，預設開）：同一個 id 格、同一條 wrap，annotation 多帶
  `authorIdKind:'self'` → `LinkSegmentBuilder.authorIdClass='commentBySelf'`（低彩度綠 `#1d4a32`；手機卡片
  `.commentCardId` 同 class）。「我」優先於原PO。帳號＝`view._selfId`：`_renderScreenLines` 開頭在 pageState＝選單時
  讀底列 `string_util.parseStatusUserid`（`menu.c#show_status` 新舊兩格式，手動登入也拿得到），`App.onConnect` 清空；
  開關關掉時 `enhance.selfId=null`。`selfId` 在 `annotationsKey` 裡。上班模式 `#4b5563`。
- **提到我**（同一個開關）：內容出現自己帳號（`comment_parse.mentionsUser`：不分大小寫、前後不是英數；自己推的、
  被藏的不算）⇒ annotation `mentionsSelf` → `bbsrow`／手機卡片掛 `.mentionsSelf`（左緣 3px 綠色 inset shadow，
  不填底、不染字、不佔版面）。新格式推文標在含那段字的 `│` 內容列；合併塊任一則提到 ⇒ 整塊標。文章工具側欄的
  「提到你」用同一支判準（`article_tools.analyzeArticle` 的 `mentions`）。

## 點選推文者高亮（pusher highlight，整列）
- 左鍵點推文列的**可點區**（預設內容文字起訖，使用者可改，見 `docs/mouse.md`「點擊範圍」）→ 高亮該推文者**本篇所有推文列**
  （整列 navy `.pusherHighlight` `#000080`；`#mainContainer>span` 為 block→整行寬）。再點同一人取消、點別人切換。
- 觸發：`pttchrome.mouse_click`（**非** `onMouse_click`——後者只在 mouse browsing 開時跑）。在 `getSelection().isCollapsed`
  分支最前面：`e.target.closest('[data-pusher]')` 命中→`view.togglePusherHighlight(id)`+`preventDefault`+`return`
  （抑制 browsing 導航/leftButtonFunction）。
- **欄位條件**：`clientToPos().col` 要落在 `App.pusherClickRangeOf`（→ `mouse_regions.pusherClickRange`，
  欄位來自 `data-pusher-col`／`-end`／`-date-end`）的區間內。區間外**不 return**，讓下面的左側退出帶／邊緣翻頁
  接手 —— 整列都攔的話，左側「點一下離開文章」與右側翻頁在整個推文區永遠點不到（使用者回報）。
- 偵測一律走 DOM（**好讀畫面是重排長卷、不對應 buf 24 列網格**，不能用 `getRowText`；`clientToPos` 的 **col**
  是純幾何、兩模式都可信，**row** 才是被 clamp 的那個）。推文列 `data-pusher`(lower id) 與 `data-pusher-col`／`-end`／`-date-end`
  由 `buildRow` 的外層 span（參數 `pusher`／`pusherContentCol`／`pusherContentEnd`／`pusherDateEnd`，來自 `ann.*`）統一掛上，兩模式同（合併塊的 `-end` 是逐行清單，見 `docs/mouse.md`「點擊範圍」）。
- 狀態 `view._selectedPusher`（唯一真相）；`togglePusherHighlight` 兩模式同：設 `_selectedPusher`
  + `componentScreen.setSelectedPusher(id)` → renderer 逐列搬 `.pusherHighlight` class，**不重畫**
  （同 `setCursorHighlight` 的快路徑）。build 時的判斷由 `comment_parse.isPusherHighlighted(ann, selected)`
  現算，讀的是 controller 欄位（`update(props)` 從 `enhance.selectedPusher` 同步）而非 annotation。
  - **勿改回 `redraw(true)`／勿讓 `selectedPusher` 進 `annotationsKey`**：那等於點一下推文列就整份好讀長頁全量重算、
    每一列節點重建（佔位盒塌陷閃爍、雙擊選字時好時壞）。守護：`tests/e2e/offline/pusher_highlight.offline.spec.js`
    （點擊前替每個 bbsrow 掛 JS expando，點完必須全數存活）＋ `tests/unit/screen_incremental_render.test.js`／`screen_dirty_rows.test.js`／`screen_annotate_cache.test.js`。
- 清除：好讀新文章在 `accumulatePageLines` else（新文章）分支 reset；原生 `redraw` `pageState!==3` 時 reset。
  兩處**只設欄位**（都跑在 `_renderScreenLines` 之前，隨後那次 render 會經 `update()` 同步給 controller，
  再由 `_render()` 收尾的 `_appliedPusher` 對帳補 class）—— 在那裡呼叫 `setSelectedPusher` 只是對即將被
  丟掉的上一幀節點白做一次 O(n)。
- 無 pref/i18n（點擊驅動、恆可用）。

## 連續同作者推文合併（`src/js/comment_merge.js`）
- 規則（使用者定案）：**連續同 userid** 的推文列合成一塊（A A A B A A → A B A）；跨型別（推/噓/→）照合
  （PTT 連推自動降 →）；hidden（黑名單）列**透明**（不斷 run、不入 run）；非推文列斷 run；≥2 才合併。
  樓層徽章**只顯示 run 首則**（`floorBadge` 單一樓號）。**FloorCounter／黑名單判定不動**
  ——合併僅 render 層。
- 排版＝**一則一行**，**作者在第一則行首、時間在最後一則行尾且置右**（使用者定案）：去掉
  第 2 則起重複的「型別符＋id」前綴與中間各則的時間戳，則間一律插換行 cell（`\n`，Object.create
  繼承來源空格 prototype 的 clone，**勿 mutate 原 buf cell**），末行補上最後一則原列
  **「內容尾 → 時間戳結束」整段**（padding＋可選 IP＋時間）原樣。
  - **置右靠資料不靠 CSS**：run 內必為同 userid ⇒ 各列 `info.start` 相同 ⇒ 合併末行的左緣偏移
    （懸掛縮排）等於原列的 ⇒ 帶著原 padding 就落在**與原生逐列渲染完全相同的欄**（時間 col 67..77，
    整行 78 欄 < 容器 80 欄故不會換行）。勿改成「接在內容尾端」（使用者回報過）或 CSS 絕對定位。
  - **每則標時間（P82，pref `mergedCommentEachTime`，預設開）**：第 1～n-1 則也在換行 cell 前接上**自己那一列**
    的段尾（`buildMergedCommentChars(lines, run, { eachTime })`），每一行的時間都落在原生那一欄。換行前多了時間
    ⇒ `breaks[].leftEnd`＝左則內容尾端（url_wrap／aid_wrap 從那裡往左取殘段），`aid_parse.parseBoardSuffix`
    會跳過「padding＋可選 IP＋時間」再找下一則開頭的 `(看板)`；`lineTails` 給手機卡片拆用。關掉＝上面那條舊行為。
  - 全段**沿用原列 cell** → 配色與原生模式一致、且是一般文字，`^C`（走
    `window.getSelection().toString()`）選得到。**勿改成另外的標籤節點**（不可選取＝不可複製）。
- DOM：`LinkSegmentBuilder` 遇 `\n` cell 就**切一個新的 bbsline span**（`_flushLine`），每個 span 後面
  緊跟該行自己的自動開圖 div——否則整塊的預覽會全部堆到最後。`\n` 本身不進
  segment，換行改由區塊邊界表達；空的預覽 div 照樣輸出（區塊盒把下一行的 inline 內容擠到新行，
  跟單行路徑同形，不需額外包裝層）。**沒有 `\n` 的一般列走原路徑，DOM 一字不動。**
- 懸掛縮排：`main.css` 給 bbsrow `padding-left: var(--merged-comment-indent)`，首則 bbsline 再以
  **負 `margin-left`** 拉回 0 欄；變數由 `render/screen.js` 依 `contentStart × forceWidth/2` inline 指定。
  **勿用 `text-indent`**——每則各自是 bbsline span，text-indent 會繼承下去把每行都往左拉。
  - **縮排只管文字：`.inlinePreviewSlot` 以等量負 `margin-left` 豁免**。
    自動開圖的佔位盒住在**同一個 bbsrow 裡**且是區塊盒 ⇒ 不豁免的話 containing block 先被
    縮排扣掉一截：一般態 `margin:0.5em auto` 在變窄的盒子裡置中（左緣貼齊作者 id 欄）、
    放大態 `width:100%` 剛好少一個縮排寬。負 margin 同時拉回左緣並補回寬度
    （`margin-left + width(auto) = 容器寬`），故**勿改成寫死 width/padding**（字級與視窗寬一變就失準），
    也**只能寫在 stylesheet**（runtime 改寫 slot 樣式會抑制捲動錨點補償，見
    `render/inline_preview_slot.js` 檔頭）。與 `padding-left` 那條**成對**，少一條圖就凸出容器左緣。
    守護：`tests/unit/merged_comment_image_css.test.js`、`comment_merge.offline.spec.js`
    （「自動開圖不吃懸掛縮排」「放大態…填滿整個塊寬」）。
- **勿加 gap 門檻猜「這則是被截斷的續行」**：反查 pttbbs（`bbs.c#comment` 的 `maxlength`、`vtuikit.c#vgetstring` 上限）
  證實「作者剛好寫滿」與「被輸入欄切斷」在畫面上完全同形（推導見 `docs/pttbbs-screen-protocol.md` §11.1），任何寬度
  門檻都判不出來；使用者決定不猜。代價：被截斷的句子分兩行顯示（原生本來就這樣）。
- 純函式：`groupSameAuthorRuns(anns)`（走 computeAnnotations 的 per-row 結果）、`commentContentCells(chars)`
  （cell 邊界 `{start,end,time,timeStart}`：前綴/內容/時間戳/可選 IPv4，全 ASCII 區掃描故無
  DBCS 對映問題）、`buildMergedCommentChars`（回 `{chars,contentStart}`）。
  **fail-safe**：run 中任一列切不出邊界 → 整組還原逐列（寧不合併不錯切）。
- 接線：pref `mergeSameAuthorComments`(true) → `pttchrome.onPrefChange`→`view.*`+`redraw(true)` →
  `term_view` enhance → `screen_annotations#computeAnnotations` 好讀分支：run 首列掛 `mergeCommentRun`
  （合併 chars＋首則 timeLabel＋**對合併 chars 重跑的 detectRowExtras**——原列偵測 col 全失效）、
  其餘列 `mergedIntoComment`（頂層 render null）。i18n `options_mergeSameAuthorComments`（zh/en）。
- 關鍵不變量：合併 chars 的每個 cell **沿用原 TermChar 實例**（分隔空白重用 padding cell）——自造 plain
  object 會剝掉 prototype（`isStartOfURL` 崩潰，pageLines JSON-clone 事故同型）。前綴 `[0, start)` 原樣保留
  → `authorIdStart=3`、data-pusher、右鍵快速加黑名單的 col 數學全部照舊。
- 已知取捨：合併塊內 `getText` col 對映失真（^C 複製走 `window.getSelection().toString()` 不受影響）；
  正文假推文（完整含時間戳 shape）若連續同作者也會被合併（罕見，寧簡）。
- 測試：unit `tests/unit/comment_merge.test.js`（grouping/邊界/一則一行/末則時間＋wettland 十二連推、
  stock-end golden rz2x×7）、`merge_comment_render.test.js`（renderer 接線：分行數、縮排 CSS var、
  作者只在第一行／時間只在最後一行且置右到 col 67／時間戳是一般 cell 不是額外節點）、`row_render.test.js`
  （單一樓號徽章、`\n` 切成多個 bbsline 且文字零遺失、無 `\n` 仍是單一 span）；
  offline `comment_merge.offline.spec.js`（不變量：**相鄰 bbsrow 不得同 data-pusher**；stock-end 指名：
  7→1、徽章 `\d+`、內容零遺失、**7 個 bbsline**、作者/時間位置、**時間可被 getSelection 選取**（守
  user-select 回歸）、**時間戳 x 座標＝同頁原生推文列**（Range 量子字串 rect）、**懸掛縮排幾何**
  （只有真瀏覽器量得到）、**自動開圖跟在含連結那一行下面**、關開關還原）。
  依賴逐列斷言的既有 spec（enhance/easy-reading live+offline 樓層連號、pusher 計數）已顯式傳
  `mergeSameAuthorComments:false` 鎖舊行為。**pusher 解析勿用 textContent 正則**（樓號徽章數字會混進
  文字），一律讀 `data-pusher`。

### 推文區塊行距（`commentBlockSpacing`，預設開）

- 做什麼：文章好讀累積長頁裡，推文塊之間拉開 `margin-top: 0.55em`；同作者合併塊**內部**改用
  `line-height: 1.3`（＝每則多 0.3em）⇒ 內緊外鬆，同一人的連續推文自成一組。
- 純 CSS：`src/css/main.css` 的 `#mainContainer.commentSpacing` 兩條規則 ＋
  `render/screen.js#_setCommentSpacing`（同 `_setLightsOn`／`_setImagesEnlarged` 的形狀，
  容器 class 決定樣式、**不重建任何一列**）。刻意**不進** `annotationsKey`。
- **掛 class 的判準是 `enhance.stableRows`，不是 `easyReading && pageState===3`**：functionMode
  原生鏡像與「防黑守門」兩條 fallback 也帶 `easyReading:true`／`pageState:3`，畫的卻是活的 24 列
  buffer；那裡多出任何高度就打破「原生鏡像期間畫面必須不可捲」的不變量 ⇒ 復發「推文時游標戳出
  反白輸入匡」（`docs/easy-reading.md`）。
- **禁止**在這組規則用 `letter-spacing`／`padding`／`font-weight`（等寬格線位移 ⇒ `.wpadding` 寬度
  契約、`colFromClientX` 的推文列點擊欄位判定、`.floorBadge` 零寬盒全壞）、`margin-bottom`
  （會推離 `#easyReadingLastRow`）、以及改 `.main` 的 `line-height`（那是 `setTermFontSize` 的
  inline style）。
- 測試：`tests/unit/comment_spacing_css.test.js`（CSS 契約＋上述禁令）、
  `tests/unit/comment_spacing_class.test.js`（容器 class 的六種情形，含 **stableRows 缺席 ⇒ 不掛**
  的回歸鎖）、`comment_merge.offline.spec.js`「推文區塊行距」（真幾何：
  `outerGap > innerGap > 0`，關掉即兩者收斂回 0）。

### 已讀文章低亮（`dimReadArticles`，預設開）

- 判定：`comment_parse#isListRowRead`（按 cell 讀 cell 8 的 type 字元，規則表與 pttbbs
  `bbs.c#readdoent` 出處在函式註解）。`!`／`D` 蓋掉未讀資訊 ⇒ 不低亮；刪除列不處理。
- 標註層（`screen_annotations.js` 列表分支）**無條件**標 `listRead` ⇒ `data-list-read`
  （`row.js`／`list_card.js`）；pref 只 toggle 容器 class `#mainContainer.dimReadList`
  （`render/screen.js#_setDimRead`，同 `_setCommentSpacing` 形狀）⇒ **不進 `annotationsKey`**、切換不重建列。
- CSS 排除游標列（`:has()` 看 bbsline／`.listCardBody` 是否帶 highlight class）。
  程度 `opacity: 0.6`（使用者定案：0.45 太暗看不清，只要與未讀明顯不同；範圍 [0.55, 0.75] 由 `list_card_css.test.js` 守）。
- 測試：`list_read.test.js`（判定表）、`dim_read_class.test.js`（接線）、`list_card_css.test.js`（CSS 契約）。

## URL 結尾修剪（`src/js/url_trim.js`）
**一條純函式、四個消費點**：結尾的句尾標點（`. , ; : ! ?`）與**不成對**的 `) ] }` 屬於句子不屬於 URL。

例：`支援，(https://vt100.net/emu/ctrlseq_dec.html)，本站` 的連結不可吃進結尾的 `)`。
**不可以靠縮字元類解決**：`(` `)` 在 path 裡合法
（維基百科 `戈黛娃夫人_(歌手)`，反向鎖在 `url_cjk.test.js`），而且同一組 host/path 字元類
被複製在 **5 處**（`term_buf.uriRegEx`、`url_fix.PATH` 與 `VALID_URI_RE`、`url_cjk.PATH_ASCII`、
`url_join.URL_CHAR_RE`）—— 所以改成「算出結尾之後再修剪一次」，規則只有一份。

- 規則反覆套用到收斂：右括號只在**剩餘字串裡它比對應左括號多**時才砍（`(https://a/b)` 砍、
  `https://a/b_(c)` 保留、`https://a/b((c)))` 只砍最外面多出來那一層）；句尾標點無條件砍；
  永不砍進 `<scheme>://` ＋ 1 個字元（`https://)` 這種退化輸入原樣留著）。引號 `'` `"`
  **刻意不納入**（path 裡出現引號比句尾引號常見）。
- 四個消費點：
  | 檔案 | 位置 | 備註 |
  |---|---|---|
  | `term_buf.js` | `updateCharAttr` 的 exec 迴圈，算出 `uriEnd` 之後、**CJK 延伸判定之前** | 縮 `uriEnd` ＝ 縮 `uri[1]` ⇒ `partOfURL`／`endOfURL`／`fullurl` 自動一致。排在 CJK 延伸前是對的：被砍掉的那個 `)` 本來就會讓 `cjkUrlExtension` 的「前導必須是 `/` 或 `=`」守門拒絕延伸 |
  | `url_cjk.js` | 既有的結尾標點修剪改呼叫共用函式 | 括號平衡只看延伸段自己就夠：`(https://a.com/中文)` 的左括號在 URL 之外 ⇒ 本地不成對、正確砍；`/wiki/(中文)` 兩邊都在段內 ⇒ 平衡、保留 |
  | `url_fix.js` | `detectFixableUrls` 的 `fixed`，**排在 `fixed === original` 守門之後** | 修剪若排在前面，`(https://a.com/b)` 這種「主偵測器自己就處理得好」的列會因為修剪後不再等於原文而冒出一條重複的 ↳ 修復行。`VALID_URI_RE` 刻意**不動**（它比對的是未修剪的原文字面） |
  | `url_join.js` | `validateJoined` 先修剪再驗，回傳值多一個 `trimmed` | **呼叫端若自己算了欄位範圍必須跟著縮**：`body_wrap` 的 `parts` 是數格子數出來的，不縮就會底線比 href 長一格（砍到最後一段整段消失時整條候選棄掉） |
- 連帶修好的下游：同一個 `<a href>` 餵行內圖片預覽、hover 預覽、右鍵「複製文章代碼／deep link」，
  而 `image_url_detect.RE_IMAGE_EXT` 的 `(?:$|[?#])` 錨定對 `….png)` 不成立 ⇒ 以前這類連結的
  **預覽是靜默不出現**，不是顯示錯誤。
- 守護：`tests/unit/url_trim.test.js`（純規則全表）、`url_cjk.test.js`（真 `TermBuf`＋`AnsiParser`
  餵 Big5 bytes 驗旗標位置，含半形／全形括號包覆與 `_(歌手)` 反向鎖）、`url_fix.test.js`
  （含「括號包起來的完整網址不得冒出修復行」）、`body_wrap.test.js`（`parts` 跟著縮）、
  `tests/e2e/offline/body_url_wrap.offline.spec.js`。

## 自動修復斷掉的 URL（`src/js/url_fix.js`）
作者把 URL 弄壞（插空白／漏 scheme／副檔名被空白斷開）→ 既有 `TermBuf.uriRegEx`（要求 scheme、不容空白）
**完全偵測不到** → 不可點、不自動開圖。本功能**不改寫原文**，偵測後在原文那一列**下方加一行**修復版可點連結；
修復後 URL 是圖/影片且好讀模式開著時，沿用既有 `<ImagePreviewer>` 自動開圖。
- 純邏輯：`detectFixableUrls(text)->[{original,fixed}]`（無 DOM/網路，守護測試 `tests/unit/url_fix.test.js`）。
  策略=**TLD 錨定掃描**（非單一全域 regex，避免中文散文誤判）：host `label(\s*\.\s*label)*\s*\.\s*TLD\b`，
  **最後一段須屬封閉 TLD 允許清單**（主要防誤判閘門；全形句號 `。`U+3002 非 ASCII `.` → 中文句子天然免疫；
  `版本 3.5` 因 `5` 非 TLD 不中）。可選 scheme（容忍 `https : //`）、可選 :port、可選 path。
  - **path 內只容忍「斷開的副檔名」這一個空白**（`name. png`／`name .png`，EXT 清單與 `ImagePreviewer.jsx`
    `RE_IMAGE_EXT/RE_VIDEO_EXT` 對齊）；**禁止**一般「空白+單字」合併（否則 `http://a.com/b here` 會被吃成
    `bhere`，守護見 `url_fix.test.js`）。host/path 字元類純 ASCII → CJK 字自然終止 match。
  - 去重既有有效 URL：候選**在原文中字面**已被 `uriRegEx` verbatim 命中 → 跳過（`https://yahoo.com` 不重複）。
  - **裸網域提及守門**：候選**既無注入空白、又無路徑**→ 跳過（`if(!hasSpace&&!hasPath)continue`）。
    這擋掉 prose 裡的網域提及（如 `※ 發信站: …(ptt.cc)`）被補 scheme 成連結，同時保留**有路徑/檔案的
    scheme-less 深連結**（如 `i.imgur.com/ajHklmb.jpeg` → `https://…`，值得可點＋自動開圖）。**勿改成單一條件**：
    只認空白會誤殺後者、只認路徑會漏判前者（兩個方向都試過）。守護測試 `url_fix.test.js`「發信站 line」
    「scheme-less deep link」「imgur 同列去重」。**被這條擋掉的候選改由下節的 `bare_domain.js` 承接**
    （原位連結、不加行），本節不再放寬。
  - 重建 fixed=移除所有 ASCII 空白（真 URL 不含空白）；無 scheme 則前置 `https://`（既有 scheme 不改寫）。
  - **`gray` 旗標＝無 scheme 且無 path**（修復理由只有「注入空白」，產物是首頁連結）。這一類與英文散文的
    「句號＋句首單字」**完全同形**，因為 `it/in/to/me/us/be/la` 這些 ccTLD 剛好也是英文單字（regex 帶 `i` flag）：
    `...a modern Call of Duty. It does not.` → `Duty. It` → `https://Duty.It`（使用者 2026-08 回報）。
    靠空白位置或大小寫判反而兩邊都誤（已否決）。故 `detectFixableUrls` **只回報旗標不自行過濾**，由消費端決定：
    `screen_annotations#computeAnnotations` 一律套 `applyAiFix` → **AI 關 ⇒ gray 全部不修**，AI 判 `true` 才放行。
    守護 `url_fix.test.js`「句號誤判標成 gray」＋`tests/unit/url_fix_ai_render.test.js`＋
    `tests/e2e/offline/url-fix-gray.offline.spec.js`。
  - 取捨：保守設計，漏冷門 TLD 換取近零誤判。跨列斷開的 URL 由另外兩個模組承接：**推文**走
    `url_wrap.js`（下節），**內文**走 `body_wrap.js`（下下節）。
    2026-08 起再加一項：無 scheme 無 path 的斷開裸網域（`www . a .com`）未開 AI 時不修。
- 渲染：`screen_annotations#computeAnnotations` **逐列**（含內文非推文列，獨立於 `annotateComment`）算 `fixedUrls` 掛進 ann →
  `buildRow` 參數 → `link_segment.build()` 在 inline-preview 區塊後產生 `.fixedUrlLine`
  （`render/link_segment.js#fixedUrlLine`：連結錨點＋恆掛一個延遲載入佔位盒，讓 resolver 自判可否開圖）。
  **僅當 `enableLinkInlinePreview`（好讀模式）才渲染**——原生固定 24 列 grid 加行會破壞對齊，故不加，與自動開圖一致。
  CSS `.fixedUrlLine/.fixedUrlLabel`(`main.css`)。守護測試 `tests/unit/row_render.test.js`「列 fixed-URL line」。
- pref `enableAutoFixUrl`(true)；`pttchrome.onPrefChange`→`view.enableAutoFixUrl`+`redraw(true)`；
  傳入 `enhance.autoFixUrl`。i18n `options_enableAutoFixUrl`。

## 跨行推文連結接合（`src/js/url_wrap.js`）
推文輸入欄有固定寬度上限，長網址會被硬切成兩則連續推文：
```
→ pttuser : ...DeepMind員工 https://i.imgur.c  08/09 15:35
→ pttuser : om/Pn3XurX.jpeg                    08/09 15:35
```
兩層偵測都逐列做 ⇒ 都失效：`uriRegEx` 只看到殘段 `https://i.imgur.c`（渲染成一個 404 連結），
`url_fix` 逐列也拼不回來。**只有「連續同作者推文合併」塊做得到**——它已經把同一位作者的連續推文
重組成含 `\n` cell 的 `TermChar[]`，接合所需的上下文全在手上。沿用 `url_fix` 的呈現方式：
**不改寫原文**，只在合併塊下方多一行 `↳ 完整網址`（可點＋自動開圖）。

**三個訊號缺一不可**（單一訊號都會誤判）：
1. `breaks[].leftFull`＝左邊那則寫滿內容欄（`comment_merge.commentContentCells` 的 `fieldEnd`，
   依 pttbbs 算式由該列自己的 `timeStart` 推導，見 `docs/pttbbs-screen-protocol.md` §11.1）。
2. 兩則時間戳相差 **≤ 1 分鐘**（被切斷的續推幾乎都在同一分鐘送出；月長一律當 31 天，短月月底
   跨日會多算 ⇒ 判成不接，方向安全）。
3. 斷點兩側**併起來**是合法 URL：host 尾段屬 `url_fix.TLDS`（共用同一份清單）＋（有 scheme 或有 path）。
   無 scheme 又無 path＝`url_fix` 的 `gray` 那一類，直接排除 ⇒ **永遠不需要 AI 閘門**（`gray:false`）。
- **反向守門**：左片段自己就以媒體副檔名收尾（共用 `url_fix` 的 `EXT`，經 `endsWithMediaExt`）
  ⇒ 那是「作者剛好寫滿的完整網址」，不接。
- **這不是把 gap 門檻加回來**（見上面「連續同作者推文合併」的禁令）：那條講的是**中文散文**續行，
  寬度單獨用判不出來；這裡寬度只是必要條件，判別力來自「併起來是不是網址」。散文續行仍不猜。
- 掃描一律走 `TermChar[]` 旗標判 DBCS，**不可只看 `ch`**：Big5 trail byte 可能剛好是 `0x40`（`'@'`）
  這種合法 URL 字元（踩坑 A 同源）。
- 接線：`screen_annotations#computeAnnotations` 的合併塊分支在 `detectRowExtras(merged.chars, …)` 之後，
  以 `fixed` 去重併進 `fixedUrls` → 渲染（`FixedUrlLine`）／`runCache`／`applyAiFix` 全部沿用、零改動。
- 限制：需 `mergeSameAuthorComments` 開啟（預設開）＋好讀模式；中間被別人插一則推文而斷開 run 的不接。
- 「時間戳相差 ≤ 1 分鐘」與「這一格是不是 DBCS 的一半」抽在 `src/js/comment_break.js`
  （與下節的 AID 接合共用同一份判準，守護 `tests/unit/comment_break.test.js`）。
- 守護測試：`tests/unit/url_wrap.test.js`（三訊號逐條＋78 欄整合＋IP 板 `fieldEnd`）、
  `tests/unit/comment_merge.test.js`（`fieldEnd`／`breaks`）、
  `tests/unit/merge_comment_render.test.js`「跨行連結接合」。

## 內文跨行連結（`src/js/body_wrap.js`）
同一個坑換到**文章內文**（素材 `tests/e2e/cassettes/pttbug-body-urlwrap.json`：`※ 文章網址: …/M.1788041180.A.` ／ `404.html`）：
逐列偵測兩層都只看得到殘段 ⇒ 右鍵「複製文章代碼／deep link」消失、hover／行內預覽失效。

**與 `url_fix` / `url_wrap` 的呈現方式相反**：內文這裡**不補 `↳` 修復行**，而是讓連結本身跨行
成立 —— 兩列的殘段各自包成一個 `<a class="y">`，`href` 都是接好的完整網址。用一般連結的
`class="y"` 是刻意的：底線樣式、hover 預覽、`pttchrome.isAnchorTarget`、右鍵的 `contextOnUrl`
全部原樣沿用，消費端一行都不用改。

**三個訊號缺一不可 ＋ 一道反向守門**（與 `url_wrap` 對稱，只有「左邊寫滿」的來源不同）：
1. **左列寫滿**：URL 字元一路到 `maxcol` 為止，且 `maxcol+1` 不是 URL 字元。`maxcol` 由 pmore
   算式推導（`pmoreMaxCol()`，`pmore.c#mf_display` 開頭，80 欄 ⇒ **77**），**不寫死**。折行符號 `\`
   落在 `maxcol+1`，因為反斜線不在 `URL_CHAR_RE` 內 ⇒ 這個條件自然成立。
2. **右列續上**：下一列的 col 0 就是 URL 字元（中間有空白就不是續行）。
3. **併起來是合法 URL**：共用 `url_join.validateJoined`（TLD 允許清單＋host 後只能空或 `/` 路徑；
   無 scheme 又無 path 直接排除）⇒ `gray` 恆為 false，永遠不進 AI 閘門。
- **反向守門**：左片段自己就以媒體副檔名收尾 ⇒ 剛好寫滿的完整網址，不接。
- **列型守門**：兩列都不得是推文列／被黑名單隱藏的列（推文的跨行由 `url_wrap` 負責）。
- 為什麼「寫滿 maxcol」單看很弱、合起來卻夠：pmore 是**逐字元**硬折行（不斷詞，`pmore.c#mf_display` 的 `MFDISP_WRAP_WRAP`）
  ⇒「URL 字元跑到 maxcol、下一列 col 0 接著仍是 URL 字元」在折行情形下**必然**是同一個 token 被切開。
- 超長網址跨 3 列以上會繼續延伸（中間列必須整列 col 0..maxcol 都是 URL 字元）。

**為什麼在標註層而不是 `term_buf`**：`updateCharAttr` 的 `line.uris` / `fullurl` 是逐列語意（且已有
既知的座標脫勾問題，見該檔 KNOWN 註解），而且它跑在活的 24 列 buffer 上；好讀模式的左列可能來自
更早、已經快照進 `buf.pageLines` 的那一頁。跨列資訊只有 `computeAnnotations` 手上齊全。

**接線細節（改之前先讀）**：
- pass 放在逐列迴圈之後、caption／run 兩個裝飾 pass **之前**，**只寫 `result[row]`、絕不碰
  `base[row]`**（同 `applyFunctionKeys` 的規則：`base` 的參考身分是 `captionCache`/`runCache` 的鍵）。
- **刻意每幀全掃、不吃增量**：斷點可能剛好落在 append 邊界（左列在上一幀就算完、`from` 之後不會
  再跑到它），只掃新列必漏接。第一個條件是單一格子的 `isUrlCell`，幾乎所有列瞬間出局。
  **掃描每幀做，裝飾出來的物件卻要跨幀沿用**（`wrapCache`：`base[row]` 參考 → range 簽章 → 物件，
  鍵不含列號以相容反向讀取的位移）。每幀新物件 ⇒ 節點快取失效 ⇒ 這兩列每翻一頁就重建、佔位盒重掛。
  守護 `screen_incremental_render.test.js`「內文跨行連結的兩列」。
- **重疊排除**（`applyWrapUrlRange`）：落在範圍內的 `mentions`/`aids`/`giveaways`/`bareDomains`
  一律丟掉。左列殘段本來就被 `uriRegEx` 標了所以其他偵測器自己會避開，**右列的殘段沒有**
  （`404.html` 對 `uriRegEx` 完全不成立）⇒ 這條必須自己補，不然同一段文字會被包成兩個 `<a>`。
- 渲染端 `link_segment.js` 的 `_wrapUrl` 是範圍型候選（開/關邊界機制同 `_bareDomain`），兩條額外規則：
  **範圍內抑制 `isStartOfURL`/`isEndOfURL` 的切段**（不抑制的話左列殘段會被 term_buf 的舊邊界切開、
  拿回那個壞 `fullurl`）、**行內預覽 slot 只掛在 `preview:true` 的最後一段**（一條網址只開一張圖）。
- 沿用 pref `enableAutoFixUrl`（不加新 pref）。合併推文塊那條 render 分支**不傳** `wrapUrls`。
- **OSC 8 鏈（`detectOscWrappedLinks`）走同一條 `wrapUrls`、不受 `enableAutoFixUrl` 管**：pmore 折行
  （`MFDISP_URL_LIMIT`）或作者硬斷行（`string.c#url_tracker_init`，結尾 74～80 欄、續行可帶 `: `／`> `）時，
  server 讓**每一列各自**帶同一個完整 href ⇒ 不收成鏈就每列各開一張預覽（同一張圖兩次）。
  判準：列尾（後面只剩空白／`\`）是 OSC 連結 ＋ 下一列 col 0（或引言前綴後 col 2）同一個 href。
  前沿：以 OSC 連結收尾的列一律算開著（`bodyWrapFrontier` 的 `guess` 只管純文字那條）。
- 限制：**非好讀模式**下若斷點跨頁（左列是該頁最後一列），兩列不同時在 buffer 裡 ⇒ 不接；
  好讀累積成 `buf.pageLines`，相鄰列一定拿得到 ⇒ 正常運作。
- 共用原語（`URL_CHAR_RE` / `isUrlCell` / `validateJoined`）抽在 `src/js/url_join.js`，與 `url_wrap.js` 共用。
- 守護測試：`tests/unit/body_wrap.test.js`（三訊號逐條＋折行符號＋3 列鏈＋`pmoreMaxCol` 算式）、
  `tests/unit/screen_body_wrap_render.test.js`（兩列同一個 href／只有一個 slot／不是 ↳ 那條路）、
  `tests/e2e/offline/body_url_wrap.offline.spec.js`（右鍵選單的兩個文章選項回來了）。
- **那卷素材的版面是 PTT 端的資料 bug，不是新 spec**：`bbs.c:1523-1532` 的格式字串是
  `"※ 文章網址: %s\n"`，前面沒有時間戳，也不該在 col 78 斷開。不可據此對「※ 文章網址」這行特判。

## 跨行 AID 接合（`src/js/aid_wrap.js` ＋ `aid_parse.parseBoardSuffix`）
同一個坑、被切斷的東西換成文章代碼。**兩種切法走不同的程式路徑，別混為一談**：

| 切法 | 畫面 | 實作 | 需要三訊號？ |
|---|---|---|---|
| A. 只有看板後綴被切到下一則 | `…可到 #1gU3wwNZ` ／ `(Browsers) 體驗` | `aid_parse.parseBoardSuffix` 的分隔段允許 `[空白?] [換行?] [空白?]` | **否** |
| B. AID 本體 8 碼被切成兩半 | `…說明 #1gU3ww` ／ `NZ (Browsers)` | `aid_wrap.detectWrappedAids` | 是（同 `url_wrap`） |

- **A 為什麼不要 `leftFull`／同分鐘**：使用者 2026-08-27 的錄製檔（`ask-aid-wrap.json`）裡，
  左邊那則收尾還剩 **6 格空白**——要求「寫滿內容欄」會直接漏掉真實案例。而看板 token 本來
  就要 `[0-9A-Za-z_-]{2,}` ＋閉合 `)`，誤判成本只是「跳到不存在的看板」（PTT 自己會擋）。
  這與 `comment_merge` 檔頭「勿再猜散文續行」不衝突：這裡沒有猜續行，只是讓後綴的分隔段
  多認一個換行。
- **B 的三訊號**與 `url_wrap` 完全對稱（`leftFull` ＋ 時間差 ≤ 1 分鐘 ＋ 併起來**恰好** 8 個
  AID 字元）。反向守門：左片段自己已滿 8 碼 ⇒ 逐列 `detectAids` 抓得到，不重複產生；
  `'#'` 前一格是 AID 字元或 `'#'` ⇒ 沿用 `detectAids` 的前綴規則不認。
  兩端任一落在 `term_url_flag` 標記的 URL 內也不接（網址 fragment 與 AIDc 同形）。
- **B 一次接合產出「兩筆」候選（左殘段一筆、右殘段一筆）**，`aid`／`board`／`onClick` 相同。
  理由：`LinkSegmentBuilder.readChar` 在 `'\n'` cell 上**一律收錨並清掉** `_aid`／`_mention`／…
  （那個無條件清空是刻意的，否則 `endCol` 落在換行格時狀態外溢、整塊被畫底線）。分成兩錨
  ⇒ 兩半都有底線、點哪一半都跳同一篇，而 renderer 與「候選範圍不跨換行」這條不變量零改動。
- 接線：`screen_annotations#computeAnnotations` 的合併塊分支，在 `detectWrappedUrls` 那段正
  下方以 `startCol` 去重併進 `aids` → 渲染（`aidLink`）／`runCache` 全部沿用、零改動。
- 限制同 `url_wrap`：需 `mergeSameAuthorComments`（預設開）＋好讀模式；被別人插一則而斷開
  run 的不接；文章**內文**的跨列 AID 仍 out of scope（內文沒有「輸入欄寫滿」這種訊號）。

- 守護測試：`tests/unit/aid_wrap.test.js`（三訊號逐條＋形狀邊界＋URL fragment）、
  `tests/unit/aid_parse.test.js`「board suffix across a merged-comment newline」、
  `tests/unit/merge_comment_render.test.js`「跨行 AID 接合」、
  `tests/e2e/offline/aid_wrap.offline.spec.js`（真鏈重放使用者現場，含「點下去送出的是
  `sBrowsers` 不是 `sask`」）。

## 無看板 AID 的看板選擇（`src/js/aid_board_choice.js`）
- 觸發：`App.onAidClick` 收到的 board 為空（無後綴、無轉錄標頭補板）⇒ `openAidBoardChoice`（ContextMenu 注入；noop ⇒ 舊行為：遞補 `_articleBoard` 直跳）。帶板的連結一鍵直跳不問。導航中／好讀沒開不問（`needsAidBoardChoice`）。
- 二選一（`AidBoardChoiceModal`，手機 MobileSheet）：本版＝`aidNavigation.start(aid, _articleBoard)`，`_articleBoard` 非合法板名時停用；其他看板＝`SearchModal` 看板種類＋`aidTarget`（**原樣複用 `s` 看板搜尋彈窗＋`BoardSearchBridge` 原生補全**，只換標題／送出鈕字）。
- 順序不變量：橋接在文章裡送 `s` 那一刻就離開文章（pager 的 s＝`RET_SELECTBRD`，pager 收掉才進 `do_select`；取消也落在文章列表）⇒ 開彈窗**之前** `aidNavigation.preparePicked(aid)` 量返回錨（閱讀書籤＋`landed`＋文末網址列免費 AID；Q 用不了）。拿不到 token（導航中／不在好讀）就不開彈窗。
- 送出：`bridge.submit` 在 prompt 上 Enter 進板（板跳就是這一步）→ onDone → `continuePicked(token, 板)`：`_begin` 的 `run.picked` 分支先送 `\f` 驗 `landedOnBoard`，才 `#AID⏎`→`⏎`。落地不符 ⇒ 可見失敗、不送 `#`。prompt 沒開出來（橋接 dead）⇒ 人還在文章 ⇒ 退回 `start(aid, 板)`。
- 取消：原生 `s` 取消只會停在原文所在的那份列表（`do_select` 失敗回 FULLUPDATE，read loop 游標不動、搜尋結果保留）⇒ 橋接 `opts.onCancel.onDone`（Ctrl-C 收完 prompt）→ `reopenPicked(token)`：`\f` 驗 `landedOnBoardList(原板)`（含子列表）→ **一律直接 `⏎`**（不用 `#AID`：子列表裡被拒）→ 落地 `recordFor.end(bm,'cancel',{only:'article'})`，決策表 `aid-board-pick` cancel＝原列。
- 搜尋結果裡跳文（本版／指定看板／一般帶板 AID 共用）：落地是子列表 ⇒ `#` 前先 ←，見 `docs/easy-reading.md`「返回原文」與協定 §8.1。
- 返回堆疊：`_picking` 期間 `noteLeftPost`／`noteSettle` 不作廢（離開文章的是背景 prompt）；`endPicked(token, stillInArticle)` 收尾：prompt 沒開出來＝保留，其餘＝作廢。
- 守護：`tests/unit/aid_board_choice.test.js`（判準＋`App.onAidClick` 分流）、`aid_navigation.test.js`「指定看板」describe、`aid_board_choice_modal.test.jsx`（真橋接＋假佇列：先 prepare 再送 `s`、落地後才 continue）、`tests/e2e/offline/aid_board_choice.offline.spec.js`（卷內 `(Browsers)` 換空白→真點擊；文章內迷你 namecomplete 模擬）。

## 裸網域自動連結（`src/js/bare_domain.js` + `url_ai*.js`）
「無 scheme、無路徑、無空白」的網域（`indiegametw.com`、`eaigc.filtergame.com`）：`uriRegEx` 要 scheme 看不見，
`url_fix` 的裸網域提及守門刻意跳過 → 兩層都漏（使用者 2026-08 回報）。本功能專責這塊灰色地帶。

**分層契約（關鍵不變量）**

| 層 | 行為 | pref | 預設 |
|---|---|---|---|
| 規則 `bare_domain.js` | 裸網域**預設連**，三道守則排除提及型 | `enableBareDomainLink` | 開 |
| AI `url_ai.js`（key `url`） | 只能**撤掉**規則已允許的連結（單向收縮），永不新增 | `enableAi && enableBareDomainLink && enableUrlAi` | 關 |
| AI `url_ai.js`（key `urlfix`） | **方向相反**：只能**放行** URL 修復的 gray 候選，永不撤掉非 gray | `enableAi && enableAutoFixUrl && enableUrlAi` | 關 |

→ 裸網域那條：AI 關／不支援／逾時／垃圾回覆 ⇒ 結果恆等於純規則結果。與 `merge-caption-ai-assist` 的零回歸同構，
**方向相反**（那邊 AI 單向擴張、這邊單向收縮）。
→ **URL 修復那條又是相反的**（規則不敢認 → 預設不修，AI 才放行）：同一個檔案裡住著兩組方向相反的 `apply*`，
改動時務必先確認是哪一組。保守側的定義不同——裸網域是「連結留著」，URL 修復是「不要生出假連結」。
`applyAiFix(cands, {}) ≡ cands.filter(c => !c.gray)`；`fixKey` 帶 `fix:` 前綴，與 `domainKey` 不得撞（同一列同一
host 兩邊問的是不同問題）。session key 也分開（`prompt_api.js` 依 key 快取 base session，system prompt 定義任務框架）。

- 偵測 `detectBareDomains(chars, rowText) -> [{startCol,endCol,host,href,gray}]`（守護 `tests/unit/bare_domain.test.js`）。
  **走 `TermChar[]` 而非 `rowToText`**，理由同 `mention_parse`：Big5 trail byte 落在 0x40–0x7E 涵蓋 `A-Za-z`，
  字串掃描會湊出假 label（「中」的 trail byte = `a` → 假的 `a.com`）。TLD 允許清單**從 `url_fix.js` export 的
  `TLDS` 複用**，兩功能不得各持一份。
  - 三道提及守則：①`SYSTEM_LINE_RE` 命中（`※ 發信站/文章網址/編輯/轉錄/引述`、`◆ From:`）→ **整列**不偵測；
    ②候選前後被括號包住（半形 `()`／Big5 全形 `（）`= `a1 5d`/`a1 5e`，UTF-8 charset 下 `cell.ch` 直接是該字元）；
    ③`SYSTEM_HOSTS` 黑名單（`ptt.cc`/`ptt2.cc`/`www.*`）。
  - 重疊排除：run 內任一 cell `isPartOfURL()` 為真（`uriRegEx` 已標，判定走共用的
    `term_url_flag.js#isTermUrlCell`，`aid_parse`／`mention_parse` 同一套）／前後緊鄰 `@`（email）／後接 `/`（深連結歸
    `url_fix`）。`Screen#detectRowExtras` 另比對 `fixedUrls[].original` 含同 host 者剔除。
  - `gray`＝規則沒把握、值得送 AI：`www.` 前綴或 **≥3 段子網域**視為強訊號（`gray:false`，省一次 ~1s 推論）；
    其餘（兩段裸網域，形狀與 `ptt.cc` 型提及相同）`gray:true`。
- 渲染：**原位**（複用 mentions 的 `[startCol,endCol)` open/close 邊界機制）→ `<a className="bareDomainLink">`，
  **不加行、不掛 inline `ImagePreviewer`**（裸網域多半非圖），掛 hover 預覽 handler。因為是 range 不加行，
  **原生 24 列模式也生效**（與 `FixedUrlLine` 的好讀限定不同）。CSS `.bareDomainLink`(`main.css`)。
  守護 `row_render.test.js`「Row bare-domain link」、`tests/e2e/offline/bare-domain-link.offline.spec.js`。
- AI 層：純函式 `url_ai_logic.js`（`buildDomainPrompt`／`domainLinkSchema`＝單一 boolean `link`／`parseLinkReply`／
  `applyAiLink`／`domainKey`／`candNeedsAi`），瀏覽器層 `url_ai.js`。
  **零回歸不變量：`applyAiLink(cands, {}) ≡ cands`**（引用都不換），只有明確 `false` 才 filter 掉。
  `link === null`（逾時／垃圾／不支援）**不寫進 cache** → 連結保留且不被記成永久答案。
  `domainKey` = FNV-1a(host + 整列文字)：同 host 在不同句子答案本就該不同；換文章（`articleId` 變）整包丟掉。
  接線在 `Screen`：`computeAnnotations` 收 `result.domainCands`/`domainCandsSig`（**套判決前**的候選，簽章才不抖），
  effect 依 `[urlAiEnabled, domainCandsSig]` 漸進推論。**無浮動按鈕**——這是壓誤判、不是使用者要切換的排版。
- URL 修復側的對應物（同兩檔、方向相反）：`urlFixSystemPrompt`／`buildBrokenUrlPrompt`／`fixCandNeedsAi`／
  `fixKey`／`applyAiFix`＋`classifyBrokenUrl(s)`（session key `urlfix`）。`Screen` 收 `result.fixCands`/
  `fixCandsSig`，effect 依 `[fixAiEnabled, fixCandsSig]`。`destroyUrlAi()` 兩把 key 一起關。
  注意 `detectRowExtras` 內 **bareDomains 的重疊過濾必須對「未套 `applyAiFix` 的完整 `fixedUrls`」做**，
  否則 AI 撤掉一筆修復會讓原本被壓住的裸網域連結冒出來。
- session 樣板抽在共用的 `src/js/prompt_api.js`（`caption_ai.js` 也改建其上，export 簽名不變）：
  依 key 分別快取 base session（system prompt 決定任務框架，共用會互相帶偏）。模型下載由設定「AI」
  分頁的**總開關**觸發（模型是 per-origin，兩功能只需下載一次），見下「設定」節。

## X(Twitter) @帳號自動連結（`src/js/mention_parse.js`）
內文/推文出現 `@帳號`→做成連 `https://x.com/帳號` 的連結。**存在性驗證目前 OFF**（見下「驗證」）：所有格式合格 `@handle` 一律連結，可能連到不存在帳號。
- **偵測（純邏輯，無 DOM/網路）`detectMentions(chars)->[{startCol,endCol,handle}]`**（守護 `tests/unit/mention_parse.test.js`）。
  規則：`@`+1–15 個 `[A-Za-z0-9_]`；`@` 前須非單詞字元/非 `@`（擋 email `a@b`、`@@`）；後接單詞字元則截斷（16+ 連續→不連）；全數字 `@123` 排除。`endCol` exclusive（同 `authorIdStart/End` 慣例）。
  - **走 `TermChar[]`（cols）而非 `rowToText` 字串**：Big5 DBCS **trail byte 可能=0x40(`@`)**，掃字串會誤判中文內的假 `@`；逐列遇 `isLeadByte` 跳 2 格、只在單 byte ASCII 偵測，回傳的 col 就是 `LinkSegmentBuilder.readChar(ch,i)` 比對的 index。守護有「trail byte 0x40 不誤判」case。
  - **落在既有 URL 內的 `@` 不算提及**（`https://x.com/@jack`、`http://user@host/…`）：走共用的
    `term_url_flag.js#rangeInTermUrl`，理由與 `aid_parse` 同（見「踩坑筆記 A」該條）。
- 渲染：`screen_annotations#computeAnnotations`（`pageState=READING`、非 hidden、非原PO-id 列）`detectMentions`→掛 `ann.mentions`→`buildRow` 參數→`link_segment` 比照 URL href 邊界，在 `[startCol,endCol)` 包 `<a className="xMention" target=_blank rel=noreferrer>`（**不掛內嵌預覽**，與一般 URL 錨點區隔）。CSS `.xMention`(`main.css`) 比照 `.y`(color.css)：橘色 `http.bmp` 底線、文字保留 ANSI 原色，外觀同一般連結。守護 `row_render.test.js`「Row X mention link」。
- pref `enableXMentionLink`(true)；`pttchrome.onPrefChange`→`view.enableXMention`+`redraw(true)`；傳入 `enhance.enableXMention`。i18n `options_enableXMentionLink`。
- **驗證為何 OFF（CONFIRMED 2026-06 實測，外部事實）**：純前端無可行探測法——unavatar 免費版每日僅 25 次（`X-Rate-Limit-Limit:25`）且 `<img>` `onerror` 無法區分 404 與 429 → 限流期會把存在帳號誤標 invalid；直連 x.com 存在/不存在 HTTP **都回 200**（SPA）；官方 API 需付費 bearer 且無瀏覽器 CORS；syndication 端點 ACAO 鎖 `platform.twitter.com`。
  - **唯一可行路＝自建 worker**：server-side 用**一般瀏覽器 UA** `fetch('https://x.com/<handle>')`，存在帳號 HTML `<title>Name (@handle) / X`、不存在 title 空（facebookexternalhit/Twitterbot UA 一律回 404，**勿用**）。worker 回小 JSON＋Cloudflare KV 快取；前端只快取明確「不存在」、429/錯誤不快取。風險：X 對 Cloudflare 出口 IP 可能另眼相待，部署後需實測。

## 開燈：隱藏文字（`src/js/hidden_text.js` ＋ `src/js/pmore_pref.js`）

PTT 慣例把「雷」用低亮度黑字寫在黑底上（`ESC[30m`），讀者按 `\` 切 pmore 的色彩顯示模式
「開燈」。本專案把它做成浮動按鈕 —— 但**只有一半救得回來**（server 端事實見
`docs/pttbbs-screen-protocol.md` §14.2 `PFTERM_DISABLE_HIDDEN_MESSAGE`）：

| 軌 | 條件 | 意義 | 處理 |
|---|---|---|---|
| **A** | `fg === bg` 且該格**有字** | DBCS（中文）與帶 BLINK 的半形沒被 server 擦掉 | **純 CSS 提亮**（容器 class `.lightsOn`），可標示 |
| **B** | `fg === bg` 且該格是空白，且滿足 run 門檻 | server 已擦成空白，**內容根本沒到瀏覽器** | 只能替使用者切 rawmode 讓 server 重送 |

- **判準只有一條 `fg === bg`**（經 `TermChar.getColor()`，已把 bright/invert 攤平），一條式涵蓋
  `ESC[30m`／`ESC[30;40m`／`ESC[34;44m`／`ESC[37;47m`／`ESC[7;30;40m`。
  **刻意不涵蓋 `ESC[1;30m`**（fg=8 深灰）—— 那是 pmore 進設定頁時 grayout 整片上半畫面用的，
  判準寫成 `fg===0` 會在每次按 `\` 時整頁誤判。**不要加「顏色相近」的模糊判定。**
- **軌 B 的 run 門檻依背景色分兩組**（單一數字不是漏抓就是誤報，`ERASED_RUN_MIN_*`）：
  `bg === 0`（黑底＝PTT 文章常態）**≥ 2 格**；`bg !== 0`（彩底）**≥ 8 格**。
  - 黑底取 2 的根據：`fg=0/bg=0` 的空白**只可能**來自 server 明確送過 `ESC[30m`；`ESC[K` 擦出來的格
    走 `copyFromNewChar()` → `resetAttr()` ⇒ fg=7/bg=0，**不繼承當前 SGR**，不會製造假訊號。
  - 彩底取 8 的根據：文章狀態列開頭有 **2 格 fg=7/bg=7**（`ESC[0;47m` 之後），門檻 8 正好擋掉它。
    **這也是「掃描不必特別排除狀態列」的原因** —— 排除最後一列會破壞好讀累積長頁的逐列獨立性。
  - **不要為了「簡單」把黑底也設成 8**：實測真樣本一個是 9 格（`abc test2`）、一個是 60 格（隱藏網址），
    但短的隱藏字串很常見。
- **偵測掛在 `computeAnnotations` 的 `PAGE_READING` 分支**，與 `imageCaptionBlockCount` 同一條路，
  只掃 `[from, n)` 並純累加成 `result.hasLitHidden` / `hasErasedHidden`（計數存進回傳的 cache）。
  **不需要**像 `hasSteamgifts` 那樣「首次翻 true 就全量重算」：那個是逐列偵測的**輸入**，這兩個只是輸出。
- **軌 A 的提亮是純 CSS，零渲染改動**：`.lightsOn .q0.b0 … .q7.b7 { color:#ffd43b; text-shadow:… }`
  （`color.css` 檔尾，specificity (0,3,0) 蓋得過 `.work-mode-active .q0` 與 `.cursorBrighten .q0` 的 (0,2,0)）。
  - **只准用不影響 layout 的屬性**（`color`／`text-shadow`）：`font-weight`／`letter-spacing`／`padding`
    一律禁止，等寬格線一位移 `.wpadding` 的寬度契約（`term_view.fixedResize`）跟著壞。
  - **用 `text-shadow` 不用 `background-color`**：隱藏文字那列的尾隨空白多半在同一個 `ESC[30m` 區段裡，
    背景色會把一大片空白一起塗亮；text-shadow 對沒有字形的空白格完全不顯示。
  - **提亮色不可用 `#808080`**（與 `1;30` 深灰撞色）。
  - class 掛在 `#mainContainer`（`ScreenController._setLightsOn`），沿用 `_setImagesEnlarged` 的形狀 ⇒
    toggle 是 O(1)、不重建任何一列、不碰 golden 快照、不失效兩層快取。**刻意不在
    `word_segment.build()` 依 `fg===bg` 加 class**：那會改動核心渲染鏈的 DOM 輸出 ⇒ 整份 golden 要重跑。
  - 旁證：「上班模式」開啟時隱藏中文本來就隱約可見（`.work-mode-active .q0{color:#111827}` 而 `.b0`
    沒被覆寫 ⇒ 深藍灰 on 黑），隱藏英數字仍完全看不見 —— 正是上表的必然結果。
- **軌 B 的送鍵序列（`App.onLightsRawMode`）**：`\` → 等**畫面內容**確認設定頁（`rawModePrefRowVisible`
  ＝**快速設定頁**整幀：col 0 標題＋選項列＋底列 vmsg；完整設定頁沒有 1/2/3 直選，不算）→ 才送 `3`（`pmore.c` 的 `case '3'` 直選並立即 return，**不需要 Enter**）。
  - **兩個 byte 絕不可以一次送**（typeahead 會吞掉中間那一幀）；**第一步沒成功就絕不送數字鍵**
    （`3` 落回文章按鍵是 pmore 的「跳至第 N 頁」，會把使用者彈到別的地方）。
  - `\` 送出到數字送出之間佔著線路（`wire_lease`，owner `lightsPrefInFlight`）：設定頁任意鍵結束，
    中間插進使用者的一鍵，數字就落在文章上。
  - 第一步走 `CommandQueue`（`kind: 'lights-pref'`）；**第二步刻意不再排一條 queue 命令** ——
    EasyReading 的 `screenSettled` listener 註冊在 listSession（＝驅動 `queue.onSettle` 的那個）**之前**，
    所以「文章回來」那一幀 `_evalFunctionModeExit` 比 `queue.onDone` 先跑；此時若還有命令在飛，
    `easy_reading._send` 的 `_wireBusy` 閘門會把 `reenterFromTop` 的 Home 直接丟掉 ⇒ 整篇重讀失效。
  - 送鍵前先 `easyReading._enterFunctionMode()`（好讀關著時是 no-op），否則設定頁畫在原生 24 列上、
    好讀長頁原封不動 ⇒ 使用者看不到它。
  - 之後由 `easy_reading` 的「離開 pmore 設定頁 ⇒ 整篇重讀」接手（`docs/easy-reading.md`）。
- **按鈕出現條件**（`ScreenController._syncOverlays`，bottom:160）：`pageState === PAGE_READING` 且
  （`hasLitHidden || hasErasedHidden || 燈已經亮著`）。第三項不可省：軌 B 切成純文字之後畫面上再也
  偵測不到隱藏文字，少了它按鈕會消失、使用者關不掉燈。**原生模式（好讀關閉）也要出現** —— 隱藏文字
  在原生一樣看不見。
- **狀態的兩半**：`_lightsOn`（軌 A 的 CSS 開關，per-article，`articleId` 變即重置）與
  `enhance.rawMode`（軌 B，來自 `easyReading._rawMode`）。**軌 B 不隨換文章還原**：`bpref` 是
  pmore 的 process 層全域、跨文章持續到登出（§14.1 Q10），所以下一篇文章的按鈕直接顯示成「關燈」。
  刻意不在離開文章時自動還原 —— 那必須在**離開之前**送 `\`（列表畫面的 `\` 是別的鍵），會拖慢每一次離開文章。
- **`_rawMode` 的已知落差**：使用者自己按 `1`/`2`/`3` **直選**時 pmore 直接 return、不重畫選項列 ⇒
  `parseRawModeFromPrefRow` 讀到的仍是按鍵前的值，按鈕標籤會落後一步（只影響標籤：再點一次
  只是重送一遍同樣的模式，無其他後果）。`\` 循環那條路會逐次重畫選項列，跟得上。
- **刻意不做**：(a) 不加 pref 開關（比照黑名單右鍵快速新增，靠「偵測到才出現按鈕」自我 gating）；
  (b) 軌 B 用「純文字」(2) 而不是「原始ANSI控制碼」(1)——後者把每個控制碼印成可見字元，畫面完全不能讀；
  (c) 軌 B 切換後**不標示**「哪些字是被開燈的」——兩種模式的行號／斷行都可能不同，沒有可靠的對位資訊。
- 守護：`tests/unit/hidden_text.test.js`（每條對應一個實測樣本）、`lights_on_css.test.js`、
  `lights_on_render.test.js`、`lights_on_raw_mode.test.js`、`pmore_pref_screen.test.js`、
  `easy_reading_pmore_pref.test.js`、`tests/e2e/offline/lights_on.offline.spec.js`。

## 設定（`PrefModal.jsx`）
pref keys（`DEFAULT_PREFS`，存 localStorage `pttchrome.pref.v1`）。套用見 `pttchrome.onPrefChange`
（`showFloorNumbers`/`blacklist`→`view.*`+`redraw(true)`）。i18n 鍵在 zh_TW/en_US `options_*`。

**「全部設回預設值…」**：先開確認視窗（`PrefResetConfirm.jsx`，疊在設定頁上），按紅色那顆才動設定。預設勾「保留我自己加的
內容」＝`pref_reset.js#USER_CONTENT_PREFS`（名單、自訂快速搜尋、帳密憑證、自訂中繼站位址），其餘回預設；取消打勾＝全部清空。
整份算好只寫一次、上傳一次（先清空再寫回，別台裝置會短暫收到空名單）。視窗只說帳密「有」，不印內容。
**新增字串／陣列／物件型設定要歸類**（守護 `pref_reset.test.js`）。兩個 Mantine Modal 都在 window 聽 Esc ⇒ 只讓設定頁那個聽，
開著確認視窗時它收的是確認視窗。守護 `pref_modal_reset.test.jsx`、`mobile_reset_confirm`／`pref_modal_layout` offline spec。

**「增強功能」分頁**：`showFloorNumbers`(true)、`mergeSameAuthorComments`(true)、
`commentBlockSpacing`(true)、`dimReadArticles`(true)、
`highlightAuthorComments`(true)、`enableAutoFixUrl`(true)、`enableXMentionLink`(true)、
`enableBareDomainLink`(true)、`blacklist`/`titleBlacklist`("" 換行)。

**「一般 → 右鍵選單」分頁**：`enableInputHelper`(**false**)、`enableLiveArticleHelper`(**false**)
—— 右鍵選單那兩個小幫手選項的顯示開關。走 `enableImageUpload` 那條最輕的鏈路（`ContextMenu/
index.jsx#onContextMenu` 開選單當下 `readValuesWithDefault()` 現讀，**不進 `onPrefChange`**）。
關掉＝選單不畫該項；Live 文小幫手的 End 鍵（開始推文實況）也跟著失效（那條要先從選單開浮層才會掛上
`onLiveHelperEndKey`）。守護 `tests/unit/dropdown_menu_preview.test.jsx`、
`tests/unit/pref_modal_context_menu.test.jsx`、`tests/e2e/offline/article_link_menu.offline.spec.js`。

**「一般 → 游標所在列」分頁區塊**：`cursorRowBrighten`(**true**)、`cursorRowBackground`(**false**)
＝**樣式層**（畫什麼，兩者可同時開）；`keyboardCursorHighlight`(true) 與「滑鼠」分頁的
`mouseBrowsingHighlight`(true) ＝**來源層**（哪一列）；`mouseBrowsingHighlightColor`(2) 只對底色
樣式有意義（底色關掉時色票整排 `aria-disabled`）。提亮＝還原 pttbbs `GRAYOUT_COLORBOLD`（整列
`ESC[1m`，前景提亮一階、背景不動），實作全在 `css/color.css` 的 `.cursorBrighten`。
分層合約與「為什麼底色要開新 key」見 `docs/mouse.md`「游標列標示」，pttbbs 考證見
`docs/pttbbs-screen-protocol.md` §11.4。

**「一般 → 介面」分頁**：`autoHideBlinkCursor`(true) — PTT 自己畫了游標的畫面不再疊閃爍游標。
判定純函式 `comment_parse.js#hasServerCursorMark`（cur_x/cur_y 那格＝游標記號；兩代 `>`/`●` 都認），
依據是 pttbbs `mbbsd/stuff.c#cursor_show` 印完記號會把終端機游標**移回同一格**（`psb.c` 用
`STR_CURSOR "\b"` 同義）。套用鏈：`term_buf.notify`（changed/posChanged 的共同匯流點，每幀一次）
→ `term_view.refreshCursorVisibility` → `_applyCursorVisibility`。
**`_cursorSuppressed` 與列表好讀的 `_cursorHidden` 是兩個獨立來源、OR 合併**——共用一個旗標會讓
`list_session` 的 `showCursor()` 誤清抑制狀態，且 `_cursorHidden` 會讓 `updateCursorPos` 提早 return。
守護：`tests/unit/server_cursor_mark.test.js`、`tests/e2e/offline/blink_cursor.offline.spec.js`
（inline display:none 疊上閃爍的 `visibility`，要看 computed 值才知道最終結果）。
閃爍本身只切換 `#cursor.cursor--blink-on`，並只動 visibility；`body.blink--active` 只在畫面有 SGR 5 閃爍字時才掛
（`term_view.toggleBlinkPhase`，省電，守護 `tests/unit/blink_phase.test.js`）。

**「自動登入」分頁**（2026-08 從增強功能＋本機設定兩處集中過來）——整條登入流程一頁看完，
內部兩個 fieldset 各自標示同步性質：

| fieldset | pref | 上雲 |
|---|---|---|
| 開關組 | `autoLogin`(**true**)、`autoLoginDupConn`(**'Y'**)、`autoLoginSkipWelcome`(true) | 是 |
| 憑證組 | `autoLoginUser`、`autoLoginPassword`、`autoLoginOtpSecret`（皆 `""`） | **否**（`LOCAL_ONLY_PREF_KEYS`） |

- 分開的理由：只看開關組不知道帳密填哪、只看憑證組不知道何時觸發；但兩者同步性質不同，
  合成一個 fieldset 會讓「只存本機」的承諾失真。**「本機設定」分頁仍是 local-only 的預設去處**，
  憑證是唯一例外（流程可讀性優先）。
- 欄位狀態＝**localStorage 當下實際內容**，取自開啟對話框時的 `storedSnapshot`（不可用 `values`，
  那會隨打字變動）。空欄位的 placeholder 明說「已交給密碼管理員保管」——否則使用者會誤判沒存成功。
- 三態說明 `options_autoLoginLocalStatus_{none,pending,plaintext}`（純函式 `localCredentialStatus`）。
- `#autoLoginClearLocalBtn` 只 `setValues` 清三欄，寫入仍走既有的「關閉才落地」路徑。
- **這一頁不可長駐 DOM**：`Tabs.Panel value="autologin"` 內容再包一層
  `navActiveKey === "autologin" &&`（其他分頁維持 Tabs 預設 keepMounted）。它是唯一「長得像
  登入表單」的內容，留在 DOM 會讓瀏覽器密碼管理員在使用者根本沒在看它時就跑自動填入。
- **2FA 密鑰欄禁用 `type="password"`**（實測災情，見踩坑筆記「設定頁的憑證欄位＝瀏覽器眼中的
  登入表單」）。整頁只准有一個真正的密碼欄，且必須標 `autoComplete="new-password"`。

**「連線」分頁**（2026-08 從一般分頁獨立出來）——兩組「開關＋自訂 URL」的代理設定：

| pref | 預設 | 角色 |
|---|---|---|
| `useProxy` | false | BBS 連線走 relay。套用在 `main.jsx` 啟動時（`util.js#proxySiteFromPrefs`），故標「重新整理後生效」 |
| `proxyUrl` | `""` | 裸 host、`wss://`／`https://`（`ws://`／`http://`）或完整 `ws(s)telnet://`；**空＝`util.js#DEFAULT_PROXY_HOST`**。容錯全在 `proxySiteFromPrefs` |
| `useImgurProxy` | **true** | **圖片代理總開關**（`proxy/imgur-worker`）。key 名沿用 imgur 單站時代：無 pref 遷移機制，改名會讓以前為隱私關掉的人被新 key 預設值打開。預設開：多數人不翻設定；額度計費單位是回源次數，快取命中不計 |
| `imageProxyImgur`／`Twimg`／`Catbox`／`Tenor` | **true** | 各站開關，清單＝`image_proxy.js#IMAGE_PROXY_SITES`（UI 逐項寫死 `name="…"` 給設定搜尋靜態掃描；註冊表↔畫面一致性由 `pref_modal_connection_tab.test.jsx` 守）。總開關關閉時反灰、值保留 |
| `imgurProxyUrl` | `""` | 所有站台共用的 Worker 位址。裸 host 或完整 URL；**空＝`image_proxy.js#DEFAULT_IMGUR_PROXY_BASE`**。容錯在 `normalizeImgurProxyBase` |

- 兩組形狀相同：Checkbox 當閘門、URL 欄位 `disabled={!閘門}`（值保留）、UI 層零驗證（容錯下放純函式）。
- **預設位址放 `placeholder`，不寫進 pref 值**：欄位空著＝用預設，使用者才能把自訂位址整段刪掉回到預設，而不是刪成「開著卻沒有位址」。說明文字改掛 `description`（原本佔著 placeholder）。回退由兩個純函式各自負責，守在 `proxy_site.test.js` / `image_proxy.test.js`。
- 代理改寫層 `src/js/image_proxy.js`，判斷一律走 `siteProxyEnabled(config, id)`＝總開關 ∧ 該站未關（`sites` 缺項視為開）。
  twimg：`twimgCandidates`＝代理 `/twimg/orig/<id>.<jpg|png|webp>` 第一＋整合前四個直連候選原樣墊後。
  catbox：`catboxCandidates`＝`[代理 /catbox/<name>.<圖片副檔名>, 原址]`，resolver 在泛用直連圖之前；影片仍走泛用影片 resolver 直連。
  兩者白名單逐字對齊 Worker 的 `RE_TWIMG_ASSET`／`RE_CATBOX_ASSET`，Worker 路徑刻意以圖片副檔名結尾（offline e2e 攔截層靠副檔名接住）。
- imgur 白名單 `^[A-Za-z0-9]{1,12}$` + `jpg|jpeg|png|gif|webp`，**逐字對齊 Worker 的 `RE_ASSET`**；對不上一律回原址 ⇒ 影片、未知副檔名、異常 id 全被同一條規則擋掉（影片送過去會撞 Worker 的 **404**，不是 fail-open 的 302）。
- `imgurCandidates()` 產「代理第一、`i.imgur.com` 墊底」的候選陣列，交給既有的 `FallbackImage`；Worker 掛掉／額度用盡（Error 1027）自動退回現況。候選只有一個時不放 `srcset`，代理關閉時 descriptor 與整合前逐字相同。
- 模組級 config **預設 `enabled:false` 是 fail-safe**，真值由 `onPrefChange` 注入（`setImageProxyConfig`，各站走 `default` 分支查註冊表）；沒接上 pref 的路徑（含 unit 測試）維持直連。
- 型別探測（`imgur_probe.js`）**只有 `.jpg` 那一發走代理**，`.mp4` 硬寫直連——代理擋影片回 404 → `mp4Ok=false` → 影片型動圖被誤判成 `static` → 動圖被靜音。
- 切換**不 redraw**：`requestPreview`（href 為鍵）與 `probeCache`（id 為鍵）都是 module cache，只對之後新解析的連結生效 ⇒ 文案標「重新整理後生效」。
- 隱私：代理由專案方持有，會看到「哪個 IP 在看哪張圖」；**Worker 程式碼不主動寫入任何請求紀錄**
  （Cloudflare 平台層仍有 metrics／`wrangler tail`／Logs 這類站方視角，不在我方保存範圍）。設定 UI 有
  揭露段（`tooltip_imgurProxy`）。**別加上會留存使用者請求的紀錄。**
- imgur 的賣點是**「不再卡住」而非「更快」**（median 幾乎不變，max 15.7 s → 1.04 s、stall 0/20），文案不得宣稱 imgur 加速；twimg 大圖則是真的變快（`:orig` 直連 24–40 s → 1.4 s）。量測見 `docs/imgur-latency-research.md`。
- 守護：`tests/unit/image_proxy.test.js`（白名單/候選/config/各站開關）、`image_proxy_resolver.test.jsx`（twimg／catbox 代理優先、影片不代理、各站獨立）、`offline_network_route.test.js`（代理路徑歸 image）、`proxy/imgur-worker/test/{path,fetch}.test.js`（路由白名單、回源帶 UA）、`imgur_probe.test.js`（`.jpg` 走代理、`.mp4` 不走）、`imgur_webp_resolver.test.jsx`（代理優先原址墊底、影片不代理）、`pref_modal_connection_tab.test.jsx`（分頁 UI 契約）、`ui_behavior.offline.spec.js`（分頁切換可見性）。

**「AI」分頁**（2026-08 從增強功能分頁獨立出來）——所有裝置端 AI 設定收攏於此：

| pref | 預設 | 角色 |
|---|---|---|
| `enableAi` | false | **總閘門**。勾選＝帶著 user activation 觸發模型下載（`prompt_api.js#ensurePromptApiModel`）；取消勾選＝`destroyPromptApi()` 釋放常駐 session |
| `enableCaptionAi` | false | 好讀圖文並排的 AI 校正配對（`docs/merge-caption-ai-assist.md`） |
| `enableCommentDigest` | false | 文章工具側欄的「整理留言」（`docs/comment-digest.md`）；依附 `enableArticleTools`，兩個 AI 開關的 AND 在 `comment_digest.js` |
| `enableUrlAi` | false | 網址類 AI 複核，**一次管兩個增強功能**：裸網域連結（撤誤連）與 URL 修復的 gray 候選（放行）。依附 `enableBareDomainLink \|\| enableAutoFixUrl`（兩個都關才反灰） |

- **AND 的單一 choke point 在 `term_view.js#_renderScreenLines`**：`captionAiEnabled = enableAi &&
  enableCaptionAi`、`urlAiEnabled = enableAi && enableBareDomainLink && enableUrlAi`、
  `fixAiEnabled = enableAi && enableAutoFixUrl && enableUrlAi`。子功能不各自查總開關。
- 總開關關閉時子選項只是**反灰、值原樣保留**（重開即回到先前組合），不清空。
- **不支援的瀏覽器／裝置：分頁照常顯示、全部反灰＋狀態說明**（`options_aiStatus_*` 五態），
  使用者才知道有這功能與為何不能用。判斷一律以 `availability()` 探測結果為準。
- 補救鈕 `#aiDownloadBtn` **只在 `enableAi=true && availability='downloadable'` 時出現**：prefs 會跨
  裝置同步，換一台機器時勾選那次的 user activation 早就用掉了，沒有別的入口能觸發下載。
- 舊的常駐下載鈕 `#captionAiEnableBtn` 已移除（其職責併入總開關）。`ensureCaptionAiReady`／
  `ensureUrlAiReady` 仍存在但 app 不再呼叫（前者供 `tools/caption-ai-eval.html`）。
- 守護：`tests/unit/pref_modal_ai_tab.test.jsx`（分頁 UI 契約）、`tests/unit/prompt_api_model.test.js`
  （暖機入口不偷下載／建完即毀）、`ui_behavior.offline.spec.js`（分頁切換＋三種 availability 的反灰）、
  `bare-domain-link.offline.spec.js`（總開關關閉時子選項開著也不推論）。

### 安全模式：全部用原生（`nativeSafeMode`，預設關）

- 用途：PTT 改版、增強功能認錯畫面時，使用者一個開關回到原生，不必逐項找。
- 範圍＝`pref_storage.js#NATIVE_SAFE_MODE_KEYS`：會改寫原生畫面、替使用者送鍵、或攔下原本送給 PTT
  的按鍵的功能（好讀三件、非導覽後自動回好讀、跳過進板畫面、斷線回原處、首頁儀表板、寬螢幕雙欄閱讀、Live 文小幫手的 End 鍵、
  好讀 F8 切原生、F5／搜尋鍵／推文鍵攔截）。使用者主動觸發的（跳到未讀、AID 跳文、滑鼠點擊、
  圖片上傳）與自動登入（有自己的開關）不在內。新增這類功能時要把它的開關加進名單。
- **只在讀取端覆寫，不寫回**：判斷一律讀 `readEffectivePrefs()`／`effectivePrefs(values)`
  （`App.onValuesPrefChange` 先過它再分派）；要改偏好的路徑（讀出→改→`writeValues`）一律用
  `readValuesWithDefault`，否則會把使用者的設定蓋掉。設定頁上被蓋掉的項目只反灰、值原樣保留。
- 守護：`tests/unit/native_safe_mode.test.js`（行為＋靜態掃描「讀名單內 key 的檔案不准讀原始值」）、
  `pref_modal_safe_mode.test.jsx`（反灰、存回原值）、`board_note_skip.offline.spec.js`（完整 boot 鏈）。

### 設定搜尋（`src/js/pref_search.js` ＋ `components/ContextMenu/PrefSearchBox.jsx`）
左欄搜尋框 → 下拉結果 → 切分頁＋捲動＋短暫高亮。**與右鍵選單的「快速搜尋」
（`quick_search.js`）無關**，命名一律 `settingsSearch`/`prefSearch`，勿混。

- **索引 `PREF_SEARCH_ITEMS` 是手動維護的第二份事實**：`PrefModal.jsx` 純 hardcode JSX、無 schema
  可反射。漏收＝那一項**永遠搜不到**且畫面一切正常（靜默失效）⇒ 唯一防線是
  `tests/unit/pref_search_index.test.js`（靜態掃原始碼的 `name=`／`<PrefSection legendKey=`／
  `<PrefAnchor anchorKey=`／`{...anchor(…)}`，雙向比對＋兩語系字串存在性）。**新增設定項必須同步索引。**
- **錨點 key ＝ `data-pref-anchor` 值**。非 pref 一律帶前綴，永不與 pref key 撞名：
  `ui:`（沒有 `name` 的可操作項，如 `ui:theme`）、`section:`（分區）。
- **三個 adapter 各管一種錨點**：`PrefCheckbox`（自動掛，約 45 項）、`PrefSection`（取代原本 27 份
  重複的 `<fieldset className=…><legend>`）、`PrefAnchor`（沒有 name 的項目與「關於」頁的區塊）。
  其餘輸入元件寫 `{...anchor("<key>")}`。
- **比對規則只有一份**：`searchPrefSettings()` 回傳 `ranges`，UI 照切，**不得自己再比對一次**。
  分數由高到低：當前語系標題前綴 100／子字串 90 → pref key 前綴 80／子字串 70（去駝峰後，
  所以中文介面打 `auto` 或 `easy reading` 會命中）→ 分區或分頁名 60 → 當前語系 tooltip 50 →
  另一語系標題 40 → 另一語系其他 30。同分先短標題、再索引順序。`matchedVia !== "title"` 時
  `ranges` 為空（靠英文 key 命中就不畫假高亮）。
- **`MAX_RESULTS = 8` 是刻意的**：Mantine Modal 的 `RemoveScroll` 沒傳 `shards`，會
  `preventDefault()` 掉 portal 出去的下拉上的 wheel ⇒ 下拉**捲不動**。壓在不需捲動的高度內就沒問題
  （鍵盤 ↑↓ 走 `scrollIntoView`，不受影響）。真要長清單的逃生門是
  `<Modal removeScrollProps={{ shards: [dropdownRef] }}>`。
- **Escape 的歸屬零程式碼**：`Combobox.Target` 在下拉開著時自動掛 `data-mantine-stop-propagation`，
  而 Modal 的 Esc 攔截是 **window + capture**（自己呼叫 `stopPropagation()` 對它無效）。⇒ 下拉開著
  按 Esc 只關下拉，關著才關設定頁。
- 查詢字是**純 UI state，不進 `values`** ⇒ `onCloseClick` 的 `deepEqual` 仍短路，只是搜尋不會多寫一次
  pref、也不會 ping 其他裝置。
- 守護：`tests/unit/pref_search.test.js`（比對／排序純邏輯）、`pref_search_index.test.js`（索引覆蓋度）、
  `pref_modal_search.test.jsx`（UI 接線＋錨點動態全覆蓋＋e2e marker 未破壞）、
  `tests/e2e/offline/pref_search.offline.spec.js`（**真的捲到了沒** —— jsdom 沒有版面，只有這層量得到）。

## 自動登入：`src/js/auto_login.js`
`App` constructor `new AutoLogin(this)`；`onConnect` 末尾 `start()`（async fire-and-forget）。**自走
polling**（setTimeout 每 500ms），每 tick 直接從 `buf.getRowText` 讀整頁（**勿用
`#mainContainer.innerText`**：`'change'` 事件在 React re-render **之前** 觸發 → DOM 慢一幀，導致
「要按鍵才動」）。比對提示字串沿用 `tests/e2e/helpers/ptt.js#login` 流程，帳密用 `app.sendData`(Big5)、
空白/Y/N 同。到主功能表即 `stop()`；超額信箱登入後直接被帶進信件列表（`mbbsd.c#check_mailbox_quota`，不經主功能表）也算登入完成、`stop()`，之後的「請整理」提醒由使用者自己按；逾時 90s 自停；reconnect 時 `start()` 重置（`_seq` 防 async 重入）。

**重連時的畫面殘影不算數**：`TermBuf` 一個頁面只建一次、連線時不清畫面 ⇒ 新連線剛開始看到的是上一條連線最後那一頁
（主功能表＝誤認登入完成；引用封鎖字樣的文章＝誤停手；密碼 prompt＝把密碼送進代號欄）。`App.onData` 把每包交給
`noteData`，看到 server 清畫面（`logind.c#draw_text_screen` 的 `ESC[H ESC[2J`）之前一律不判斷、不送鍵；「收到過資料」不夠，
`listen_cb` 先送的 `INSCREEN` 不清畫面。這段期間只認這條連線自己送來的封鎖訊息；`App.onClose` 問封鎖也走同一個
`loginBlockSeen()`。守護 `auto_login_stale_screen.test.js`、`auto_login_stale_wiring.test.js`。

**「任意鍵」只看最後一個有字的列**：`vshowmsg` 恆畫在底列；底列是提問（例：歡迎列還在時的「找到 N 個新看板…[y/N]」）
就不送，否則空白會進使用者的輸入欄。「歡迎您再度拜訪」只是 `welcome_msg` 的內文、會殘留，不當成等按鍵的依據。

**登入失敗就收手**（`isLoginFailedScreen`；之後是使用者自己在登入，可能是別的帳號 ⇒ 不代打、不存帳密）：`密碼不對`、
`這裡沒有這個人啦`、`只能使用安全連線`，以及 logind 退回代號時的 `密碼錯誤次數過多`（帳號鎖定）、`帳號系統維護中`、
`請重新輸入。`（帳號格式不合、取消 2FA）。後三種要求已送過密碼且在列首，最後一種還要整列相符並看得到代號 prompt。

**密碼對了之後要使用者自己處理的畫面一律收手**（`needsUserAfterPassword`）：閒置帳號要收信箱驗證碼、設定／確認聯絡信箱、太久沒上站要重設信箱、停權通知、帳號尚未認證（PTT 公告帳號要搬到新系統、之後久未上站的帳號變成閒置，沒寫日期；2027/01/01 白天停機更新可能就是）。接著的「按任意鍵」是原因說明，替使用者按掉他就不知道為什麼登不進去，有幾則按完直接斷線。只認第一列開頭的標題與站方那幾份固定文字的開頭，進站公告提到這些詞不算。畫面照 upstream `register.c#check_register`；每一種都在測試站走過（`login_account.spec.js`），沒對真的 PTT 驗過。

**每一步馬上回答**（`_onSettled`）：畫面靜止、而且跟上次送鍵時不一樣（PTT 回應了）就走下一步，不等輪詢（500ms）與間隔（900ms）。以前每一步白等約 1 秒，登入要五、六步；
使用者錄製檔裡手機到 PTT 的來回中位數只有 30ms。輪詢留著保底：畫面沒再變、2FA 等換窗。這條路只認**游標那一列**的提問：PTT 由上往下只重畫有變的字，網路卡一下就會停在畫到一半，上一頁底列的「按任意鍵」還在，照送就把下一頁也按掉了；認不出就留給輪詢。守護 `auto_login_stale_screen.test.js`「畫面一靜止就回答」。登入完了沒則是每包畫完就看（`noteScreen`）：主功能表還沒靜止下一個鍵就送出去的話會漏看，之後的「按任意鍵」（例如「信件已寄出」）都被按掉。守護 `auto_login_logic.test.js`。

守護：`tests/unit/auto_login_logic.test.js`（假 app 驅動 `_tick`：帳號/密碼順序、dup/err one-shot、loose「重複登入」需 `[Y/n]`/`(Y/N)`、主選單 stop、密碼錯誤 stop）；e2e shared 登入 fixture 亦間接走此路徑（需 env PTT_USER/PTT_PASS）。

### 兩步驟驗證 2FA / TOTP（`_handleOtp`）
server 端行為以 `3rd_script/pttbbs` 為準（**勿從畫面反推**）。**WebSocket 連線的登入走 `daemon/logind`**
（`daemon/wsproxy/wsproxy.lua` 連 `bbs_logind_addr`），不是 `mbbsd.c#checkuser_2fa`：logind 錯一次 `ctx.retry++`，
**達 `LOGINATTEMPTS`(3) 就斷線**（mbbsd 那條是 5 次後鎖）。密碼正確後才問；`U_2FA_NEWIP` 模式下 `lasthost`
相同就整段跳過 ⇒ **同一帳號 2FA 提示可能不出現**。TOTP 參數見 `common/sys/2fa.c`：HMAC-SHA1 / 6 位 / 30 秒 /
Base32（PTT 給 10 bytes＝16 字元），server 驗證 `time_window=1`（±30s）。兩邊的提示／錯誤字面不同（協定 §11 `auto_login` 列），marker 兩邊都中。

- 純函式 `src/js/totp.js`：`base32Decode`（**非法字元回 `null` 不可跳過**——`0/1/8/9` 誤植會變成
  「格式看似正確、code 永遠錯」）、`normalizeOtpSecret`（吃純 base32／含空白破折號／整段
  `otpauth://`；用 regex 不用 `new URL()`，otpauth 是 non-special scheme）、`totpCode`（WebCrypto，
  async）、`totpCounter`/`totpRemainingMs`。守 RFC 6238 官方向量。
- **偵測 marker 是 `請輸入兩步驟`/`請輸入兩階段`/`位限時數字`/`位救援碼`，絕不可用 `2FA`，也不可只用 `兩步驟驗證`**：
  舊成功訊息、logind 的 `ERR_2FA`「兩步驟驗證 (2FA) 失敗。」與「找不到 2FA 設定檔」自癒訊息都含 `2FA`；
  新成功訊息「兩步驟驗證成功。」與標頭「此帳號已開啟兩步驟驗證。」都含 `兩步驟驗證` ⇒ 會在不需驗證的畫面亂送數字。
  anchor 分散在 prompt 頭中尾 ⇒ 80 欄下單處折行仍至少一個存活（`_readScreen` 以 `\n` 串列會切斷子字串；
  unit 逐欄折行守護新舊四種 prompt）。
- **2026-12-20 用語統一（issue 608，upstream pttbbs `c3e9b59`）**：「兩階段(2FA)驗證碼」→「兩步驟驗證碼」、
  鎖定訊息「兩階段驗證失敗次數過多。」→「兩步驟驗證失敗次數過多。」。PTT1／PTT2 上線時間不同 ⇒
  prompt marker 與鎖定訊息（`OTP_LOCKED`）**新舊都吃**，舊字串保留做相容。`驗證碼錯誤` 不變。
- **後續步驟（dup／err／歡迎畫面／主選單）一律只 gate `_sentPass`，禁止加 `_sentOtp`**，
  否則 NEWIP 直接放行時整條流程卡死。
- **沒有可用密鑰 → `stop()` 且一個鍵都不送**：這是刻意支援的降級用法（不想把密鑰交給密碼
  管理員的人留空即可），不是錯誤處理。送空白會被當錯誤驗證碼、白燒 server 的嘗試額度。
- 重試：需畫面出現 `驗證碼錯誤` 這個明確證據，**且必須跨 30 秒窗**（同窗重算 code 相同，重送必錯）；
  `OTP_SKEW_STEPS=[0,-1]` ⇒ 最多 2 次，第 3 次留給人手打或 8 位救援碼（logind 第 3 次錯就斷線；救援碼一次性，不自動填）。
- 本窗剩餘 `< OTP_MIN_REMAIN_MS(2s)` 就等下一窗；看到 prompt 才把 deadline 加 `OTP_EXTRA_MS`。
- async 送出用 `_otpPending` 防重入，resolve 後**重驗** `_done`／`_seq`／`connectState`／prompt 還在。
  `_otpPromise` 是測試 seam。
- 守護：`tests/unit/totp.test.js`、`tests/unit/auto_login_2fa.test.js`。

### 憑證儲存（Credential Management API）
密碼**不再長期明文落地 localStorage**（支援的瀏覽器）。解析順序（`_resolveCredential`）：
1. **session cache**（module-level `sessionCred`；PrefModal 存檔經 `onValuesPrefChange` →
   `setSessionCredential` 寫入，reconnect 不重跳 chooser。**合併語意**：只給密鑰也合法）
2. **瀏覽器密碼管理員**：`navigator.credentials.get({password:true, mediation:'optional'})`——
   使用者開啟 auto sign-in 後無聲取回，否則 page load 跳帳號選擇器（取消→走 3）
3. **legacy localStorage 明文**（舊資料、Firefox/Safari 等無 `PasswordCredential` 的 fallback、
   e2e addInitScript 注入路徑）

**密鑰打包（`src/js/credential_pack.js`）**：`PasswordCredential` 只有 id/password，且 `get()` 一次
只回一筆 ⇒ 第二筆 credential 永遠讀不回來，只能把密鑰塞進 password 欄位：

```
pttchrome:v1:<BASE32_SECRET>:<password>      # 密碼永遠在最後
```
解包＝剝前綴後取**第一個** `:` 一刀切（`indexOf`，**不是 `split`**）。密鑰打包前已正規化成
`[A-Z2-7]+`，不含 `:` ⇒ 第一個 `:` 必為分隔符，密碼含幾個 `:` 都不必跳脫。判別子與密鑰放前面是
因為只需找一個邊界（後綴式得從尾巴倒著猜 marker，而密碼是任意 72 字）。**無密鑰就不套信封**
⇒ 非 2FA 使用者的條目維持可讀、舊版 build 也讀得懂。畸形信封一律回 legacy 語意（整串當密碼）。

寫入端（`PrefModal` → `pref_credential.js#credentialToStore`）：帳密齊全且支援 API →
`credentials.store(new PasswordCredential({ password: packCredential(...) }))` 觸發瀏覽器
「儲存／更新密碼？」提示。**localStorage 照原樣寫入，不提早剝除**：
`store()` 的 promise resolve **早於**使用者回答提示，提早清會讓使用者按「不儲存」時兩邊都沒了。只填密鑰沒填
密碼 → 回 `null`（組不出 credential），改由下面的 `needsStore` 補完。

遷移（自我修復、不弄丟憑證）：`_maybeMigrate()` 在到主選單時觸發，條件 `_usedLegacy || _needsStore`
（**此時不清明文**：store resolve ≠ 使用者按了儲存）；之後某次 `get()` 真取回 → 才
`clearLegacyAutoLoginCredential()` 清掉 prefs 明文**帳號+密碼**。
**密鑰的清除條件不同**：只有解包真的拿到密鑰（`clearSecret`）才清——PM 回來若是尚未 repack 的
裸密碼，密鑰只存在本機一份，跟著清會永久遺失；這種情況設 `needsStore=true`，下次登入成功後
重新 `store()` 打包版，再下次 `get()` 取回才清。這條也是「舊使用者只補填密鑰」的主要升級路徑。
連動：`autoLoginUser`／`autoLoginOtpSecret` 皆 local-only（不上雲，見
`docs/pref-sync-firestore.md`），否則清空的 `""` 會經雲端洗掉其他裝置的資料。
`pref_sync.savePrefs` **不給 `autoLoginOtpSecret` 送 `deleteField()`**：它從第一天就是 local-only，
雲端文件不可能有，加了只是每次上傳多送無用欄位（`autoLoginUser` 需要是因為它曾經上雲）。
密鑰也已列入 `debug_recorder` 的 redact `secrets`（長期憑證，外洩要重設 2FA 才能作廢）。

**多組帳號（`src/js/login_accounts.js`、`components/ContextMenu/LoginAccounts.jsx`）**：全部帳號包在密碼管理員的**同一筆**，
password 欄是 `pttchrome:v2:` ＋ JSON `[[帳號, 密碼, 密鑰?], …]`。一組帳號存一筆的話，瀏覽器只要看到兩筆就一定跳選單、
網頁也指定不了哪一筆 ⇒ 全自動登入就沒了。
- **只有一組時存的內容不變**（裸密碼或 v1）；移到剩一組、而且就是那一筆的名字時也變回去。`id` 固定是第一組的帳號名，
  **不可以跟著換**（換了就是第二筆）。
- 這台只記上次用哪個帳號名（`autoLoginActive`，不含密碼）；有它＝這台用過多組，還沒讀到密碼管理員之前靠它知道。別台裝置
  沒記過 ⇒ 用第一組。
- **不可以拿單組蓋掉多組**：設定頁那三格在多組時不出現；關閉設定頁走 `AutoLogin.storeFromForm`（先無聲偷看一次，已經是多組就
  加進去）；登入成功後的補存（`_maybeMigrate`）多組時存整筆，手上沒有完整清單就不存。加、刪之前一律重讀密碼管理員，讀不到就
  什麼都不改。偷看不到的時候（瀏覽器要先問使用者、APK）仍可能蓋掉，但要使用者在瀏覽器的視窗按「更新」。
- 使用者把密碼管理員那一筆刪了（移除最後一組只能這樣做）⇒ 這台還記著 `autoLoginActive`，讀不到又分不出是刪了還是取消選單。
  讀失敗時設定頁給一顆「重新填一個帳號」（`AutoLogin.forgetAccounts`），按了才忘掉、回到一組帳號那三格；少了它就永遠卡住。
- v2 讀不懂 ⇒ 整筆不用、退回本機明文，**不可以當成密碼送出去**。舊版網頁不認得 v2，會把整串當密碼送一次、失敗就停手。
- prefs 的明文在多組裡找不到同名帳號 ⇒ 不清（那是唯一一份）。
- Debug 錄製與「認不出的畫面」遮掉每一組（`AutoLogin.redactions`）；log 與訊息不帶帳號。
- 沒有密碼管理員的瀏覽器（Firefox、Safari）不給加：多存幾份明文不值得。
- **首頁、登出後直接換**（`App.switchAccount`、`AutoLogin.switchTargets`）：首頁「切換帳號」點開再點名字 ⇒ 照正常流程登出（`logout_session` 帶 `switchTo`），
  PTT 關線後 `App.onClose` 才 `useAccount`＋重連；登出失敗、途中斷線＝什麼都沒換。自己按登出的，「已登出」提示多一排「改用 X 登入」，
  「重新連線」照舊用原本那一組。有話要告訴使用者（草稿存起來了…）就停在提示上，不自動重連。只換這台記的帳號名，密碼管理員不動。
- **換過去卻登不進去**（密碼存錯、帳號不存在）：停在 PTT 的登入畫面讓使用者看原因，這台記的帳號名換回上一個真的能用的
  （`AutoLogin._onRejected`），不自己再試（連續失敗會被鎖）；上方的提示有「用 X 重新連線」（`App.onAccountRejected`），按了才斷線重連。
  提示不攔鍵盤，使用者自己打帳號登入就收掉。登入成功過一次就不再換回。
- 換帳號不重新整理網頁 ⇒ 開機後只讀一次、又跟帳號有關的快取要自己認人：首頁我的最愛記 `owner`（`home_dashboard._dropOthersFavorites`），
  最近看板換成那個帳號的（`_useAccountRecents`），最近讀過每一筆記 `owner`（`docs/recent-articles.md`「各帳號分開」）；
  收件匣、信件往來斷線就清。黑名單、關注、稍後閱讀、草稿、看板分頁、搜尋紀錄目前所有帳號共用。
守護：`login_accounts.test.js`、`auto_login_accounts.test.js`、`login_accounts_ui.test.jsx`、`logout_quit_app.test.js`；測試站 `login_account.spec.js`（兩個帳號真的換過去再換回來）。

UI 警語/placeholder 依 `window.PasswordCredential` 切換。需 secure context（localhost/HTTPS）。
守護：`tests/unit/credential_pack.test.js`、`auto_login_credentials.test.js`、
`pref_credential.test.js`、`pref_modal_autologin_tab.test.jsx`。

## 未移植（原腳本失效/越界）
axios/tippy/GM_config/國旗 IP 查詢(外部 osk2.me:9977 已失效)、滑鼠瀏覽友善模式、右鍵搜尋作者選單。

## 踩坑筆記

維護原則：本節只留**對後續 session 有前瞻價值**的內容——(A) 動到相關 code 仍會踩的活躍陷阱；(B) 不可由本專案 code 反推的外部參考。**已修正的 bug 不列敘事**（靠回歸測試 + git 守護），只在仍有可重用教訓時併入 A。引用以標題為準（勿用流水號）。

### A. 活躍陷阱（動到相關 code 前先讀）

- **async/await 已可用**（`vite.config.mjs` `build.target` = 現代桌機瀏覽器）。**勿把 target 降回舊瀏覽器**（歷史教訓，Babel 時代 preset-env 會注入 regenerator → 整包 bundle 載入即炸；現 esbuild/oxc 對過舊 target 直接報錯，仍不要降）。診斷捷徑：Playwright `page.on('pageerror')`。
- **讀「當前畫面文字」用 `buf.getRowText`，勿讀 `#mainContainer.innerText`**。`term_buf.notify` 先 `dispatchEvent('change')` 才 `view.update()` → DOM 慢一幀（下次更新才追上）。← auto-login「要按鍵才動」根因。
- **DOM scraping 容錯**（測試/外部讀畫面）：① `visibility:hidden` 列 `innerText` 回空字串（Chromium）→ 改讀 `textContent`；② floorBadge 插在 bbsline 內污染文字（`推9 userid`）→ 推文正則須容忍 `/^(推|噓|→)\d*\s+/`。app 邏輯讀 buf、複製有 `user-select:none`，皆不受影響。
- **改樓層徽章必須守三個契約**（各有測試守護，破一個就紅）：① 對等寬格線**淨推進 0**（零寬盒 + `position:relative`/`transform` 位移，勿改用 margin/padding 撐位）；② `[data-floor]` 的 `textContent` 仍是純樓號數字（unit/e2e 皆以此讀樓號）；③ `color` 留在 `.floorBadge` 外層（上班模式 `color.css` 以 `.floorBadge` 覆寫壓灰，`ui_behavior.offline.spec.js` 直接探測該 class）。幾何回歸（不侵入 id 欄）只有真瀏覽器量得到 → 守在 `enhance.offline.spec.js`（含合成 4 位數樓號）。
- **打字游標（`#cursor`）的顏色是 inline style，任何「用 CSS 改寫配色」的功能都必須同步它**。`term_view.updateCursorPos` 以 `cursor_color.js#cursorColorForBg(bg, workModeActive)` 設 `bbsCursor.style.color`，原生模式取的是**原生 ANSI 背景的反色**（`term_buf.termInvColors`）→ class 覆寫（`.work-mode-active` 之類）碰不到它，一脫鉤最慘的是 PTT 反白輸入列（b7/b15：推文列/標題列/搜尋列）：游標 `#3F3F3F` 畫在被壓灰的 `#374151` 上，對比 ≈1.0＝隱形。上班模式因此改回傳與 bg 無關的固定淺灰，且 `cursor_color.js#workModeBgColor` 是 `color.css` `.work-mode-active .b*` 的鏡像（**改一邊要改另一邊**，否則對比保證失效）。旗標由 `App.onPrefChange` → `view.setWorkMode` 餵。守護：`tests/unit/cursor_color.test.js`（對比 ≥4.5:1）＋ `ui_behavior.offline.spec.js` 上班模式那條（接線）。
- **打字游標必須跟畫面共用同一個座標系；「對齊」是錯誤的解法（勿回頭）**。`#cursor` 由 `term_view` 建構子建在 **`.main` 裡面**（不在 `index.html`），位置就是 `.main` 的內容座標 `(cur_x*chw, cur_y*chh)` —— 捲動由 `.main` 帶著走、縮放由 `.main` 的 `transform` 一起套、置中／`marginTop`／捲軸讓位的 `+10` 全部自動吸收。**不可以再引入任何 `scrollTop` 或 `scale` 補償**；需要補償就代表它又被搬出 `.main` 了（搬出去時「純捲動不重繪」與「縮放垂直原點差」兩個結構性漏洞補不完）。
  - **`.main` 必須有 `position: relative`**（`main.css`）：縮放時 `transform` 本來就會讓它成為 containing block，但未縮放時 `transform` 是 `none`，少了這行游標會退回以 `#BBSWindow` 為基準而全盤錯位。
  - **React 不可以直接 render 進 `.main`**：React 19 在 root container 首次 mount 的 commit 會執行 `container.textContent = ''`（`react-dom-client` 的 HostRoot mutation phase）⇒ 預先放進去的 `#cursor` 第一次 render 就被清光。故 `.main` 內另切 `#screenRoot` 給 React 獨佔，`#cursor` 是它的兄弟。
  - **`#t`（隱藏輸入框／注音候選）刻意留在 `#BBSWindow`**：它 `left:-10000px`，一旦成為 scroller 的子孫，瀏覽器對焦時會把 `.main` 捲過去。它仍走 `convertMN2XYEx`（那是 `convertMN2XYEx` 目前唯一的消費者）。
  - **非格線幀（好讀累積長頁）直接隱藏游標**：畫面第 N 列與格線第 N 列無關，`buf.cur_y` 指不到任何一列。文章內的輸入一律先進 functionMode 鏡像原生 24 列（`easy_reading._onKeyDownProcessUI` 對任何單字元鍵），那是格線幀，所以不影響打字。
  - 守護：`tests/e2e/offline/cursor_shape.offline.spec.js`（8 條：形狀／格內／水平／縮放／functionMode 不可捲／純捲動不脫鉤／`#cursor` 活在 `.main`／長頁隱藏）＋ `tests/unit/server_cursor_mark.test.js`（三個可見性來源 OR 合併）。
- **「pref → 畫面」的鏈路要有測試盯著終點，不能只看到有人賦值就算接上**：新增/搬動任何「設定值影響渲染」的 pref，回歸測試要斷言**渲染輸出**（DOM class/style），不是斷言中間欄位被設到（反例：游標底色 pref 曾只寫不讀，選任何顏色畫面都不變，持久化與 redraw 卻一切正常）。
- **游標列標示只有一個套用入口 `term_view.applyCursorHighlight`**，決策全在純函式 `src/js/cursor_highlight.js`（`resolveHighlightRow`＝哪一列、`cursorHighlightClasses`＝畫什麼、`highlightColStart`＝從第幾欄畫起）。來源有三種（原生真游標 `buf.cur_y`／列表好讀虛擬游標／滑鼠 hover）、模式判斷靠 `buf.listRenderMode` 與 `pageState`，**勿在 render 分支各自呼叫 Screen 的命令式 API**（舊版只有原生分支呼叫 `setHighlightedRow`，所以列表好讀與 functionMode 的游標永遠沒有底色）。掛載點：redraw 的 if/else 鏈之後（統一一次）、`term_buf.setHighlight`、`updateCursorPos`（涵蓋只有游標動的幀）、pref 變更。
- **傳給 `React.PureComponent` 的 prop 勿在 render 內現生新物件/Promise**。否則 shallow-compare 永遠不等 → PureComponent 形同失效、子樹每次重掛。實例：`ImagePreviewer` 的 `request` 曾每 render `of(href).then(resolveSrcToImageUrl)` 新 Promise → pusherHighlight 重繪時 value 重置、YouTube iframe 卸載重掛**閃爍**（img 有快取無感）；改 `ImagePreviewer.jsx#requestPreview(href)` 以 href memoize（module `Map`），同 href 同參考。核心渲染鏈去 React 化後 `ImagePreviewer` 仍是 React 葉子島，這條照樣成立。守護 `tests/unit/row_render.test.js`「same href → requestPreview 回同一個 Promise」。
- **逐列節點快取只在 `enhance.stableRows` 為真時成立**（好讀累積長頁 `buf.pageLines`，由 `term_view.js` 的 `STABLE_ROWS` 帶）。那裡的列是 `cloneRow` 快照、append 之後永不再被寫，所以「列物件參考相同 ⇒ 內容相同」才成立。**原生 24 列畫面與列表視窗是 `term_buf` 就地改寫的活 buffer**：`buf.lines[y][x].ch = …`，列參考一路不變而內容每幀在變 —— 這兩條路徑加上 `stableRows` 就會一直畫出上一幀的內容。守護 `screen_incremental_render.test.js`「stableRows 沒帶 ⇒ 不套快取」。細節與另一半（逐列節點快取）見 `docs/easy-reading.md`「累積頁的每頁 render 成本必須是 O(新增列)」。
- **自動開圖是延遲載入的（`render/inline_preview_slot.js`）：測試要驗預覽必先捲到，且捲完要等版面靜下來再量座標**。replay/boot 完就 `querySelector('img')` 只會量到空的佔位盒（用 `tests/e2e/helpers/replay.js` 的 `mountLazyPreviewsAt`／`seekInlineMedia`）。更隱蔽的一條：`scrollIntoView()` 之後**立刻**讀 `getBoundingClientRect()` 會拿到過期座標 —— 附近的圖這時才開始掛上、載入完又長高，把目標推走 → 後續 `page.mouse.click(x, y)` 點在別列上（`blacklist_quick_add` 的右鍵選單「查無加入黑名單」就是這樣紅的）。捲動與量測分開，中間等 `scrollHeight` 連續兩輪不變。
- **佔位盒的塌陷補償只能給「真的有媒體」的 slot**（`lazy_media.recordSlotHeight` 的 `hasMedia`）：好讀對**每一個**連結都掛 slot，非媒體連結（每篇結尾的「※ 文章網址」）只會短暫顯示「讀取中…」，釘住它的高度＝推文區前多一塊永遠填不滿的假空白。判準用 `LAZY_MEDIA_SELECTOR`，**刻意不含** `.previewLoading`／`.previewError`。守護：`tests/unit/lazy_inline_preview.test.js` ＋ `tests/e2e/offline/lazy_preview_blank.offline.spec.js`（素材必須夠長才會觸發卸載）。
- **送鍵（或任何副作用）不可寫在 `console.log` 的字串運算式裡**：每幀日誌由 `util.js` 的 `TRACE`（= `process.env.DEVELOPER_MODE`）在**呼叫端**包住、prod 整段消除 ⇒ 寫在 log 裡的副作用在正式版會消失。
- **逐列加工走單一純函式 `comment_parse.annotateComment`**，勿為某路徑另寫一份。逐列狀態用每圈新物件 `const ann={}`，**勿用函式作用域 `var`**（不每圈重設 → 非推文列繼承前列 floor/authorId）。守護 `comment_parse.test.js`。
- **`parseListAuthor` 欄位**（cols 17–28）照 `bbs.c#readdoent` 的欄位表；PTT 改版位移會先讓 live `core.spec.js`（解析器健康度）紅。
- **Mantine 元件的 rest props 落在 `<input>`，不是整列外框**（`Checkbox.mjs:49,127`、`use-input-props.mjs`）。要標記／捲到／高亮「含 label 與說明文字的整列」一律用 `wrapperProps`；`Select` 更是只能靠它（`name` 會被渲染成 `<input type="hidden">`，沒有版面，`scrollIntoView` 對它無效）。
  - **但 `wrapperProps` 裡絕不可放 `className`**：它是在 `...getStyles("root")` **之後**展開的（`Checkbox.mjs:91` vs `111`）⇒ 會把 `mantine-Checkbox-root` 整個換掉、版面爆掉。加 class 走 `classNames={{ root }}`（Styles API 是 concat，安全）。設定搜尋的錨點／高亮就是踩過這組才定案，見「設定搜尋」節。
- **Mantine `Combobox` 預設 `keepMounted: true` + `keepMountedMode: "display-none"`**：下拉的 DOM **永遠在**，關閉時只是被加上 inline `display:none`。⇒ 測試判斷「下拉開了沒」**不能數 `role=option` 的數量**（關閉後照樣是那幾個），要看可見性（`toBeVisible()`）或 target 上的 `data-mantine-stop-propagation`。同理，全域 `querySelectorAll("[role=option]")` 會把畫面上每一個 Mantine `Select` 的選項一起撈進來——要限定在自己的 dropdown 容器內。
- **Mantine 的鍵盤導覽讀 `event.nativeEvent.code`，不是 `event.key`**（`use-combobox-target-props.mjs`；只有 Escape 那條用 `key`）。⇒ 測試裡 `fireEvent.keyDown(el, { key: "Enter" })` **不會有任何反應**，必須一併給 `code`。
- **Mantine 的 `Tabs.Panel` 走 React 19 `<Activity>`**（`TabsPanel.mjs:24`，`keepMountedMode` 預設 `"activity"`）：非作用分頁整塊 `display:none`。⇒ 任何「切分頁之後量版面／捲動」的動作**必須等一個 frame**（`requestAnimationFrame`），同一個 commit 裡 `scrollIntoView` 是 no-op。這與「自動登入分頁是條件渲染」是兩個各自獨立的理由，十個分頁都適用。
- Mantine 會**無條件**呼叫 `Element.prototype.scrollIntoView`（`useCombobox#selectOption`）與 `document.fonts.addEventListener`（Textarea autosize）。DOM 測試跑在真 Chromium（unit-browser），兩者都是真的。
- **列表黑名單標註不可只信 `pageState`／`inListContext` —— 每一列都要先過 `comment_parse#isListShapedRow`**。兩層守門**同時都是黏的**：`term_buf.setPageState` 沒有 reset 分支（刻意，協定 §5.1），從列表叫出來的整頁畫面（Ctrl-P 發文分類、板規、精華區…）會**沿用** `pageState = 2`；`term_view._inBoardListContext` 又只在 pageState 1/3 才清掉。而 `parseListTitleRaw` 對任何長度 > 29 的列都回傳 col≥29 的文字 ⇒ 板規／分類提示列會被標題黑名單「命中」換成通知列。
  **判準要嚴：先要求合法 userid 作者欄，再要求編號或 ★**（單用編號會漏接「1. 不得…」）。`list_session#visibleListIndices` 必須同步同一道閘門（不變量 10）。守護：`comment_parse.test.js` 的 `isListShapedRow`、`screen_dropHidden.test.js`、golden `list_native_fnkeys` / `list_easy_reading_scrolled`。
  第二層（防禦性）：`term_view._renderScreenLines` 在畫面 row2 找不到「編號」表頭時清掉 `_inBoardListContext`。**刻意不用 footer 當判準**——`v 設定已讀未讀` 那類 overlay 只重畫最後一列，表頭仍在。
- **要算「逐列欄位位置（col）」一律走 `TermChar[]`，勿掃 `rowToText` 後字串**。Big5 DBCS **trail byte 可能=0x40(`@`)**（其他 ASCII 標點同理）→ 掃字串會在中文內誤命中、且 string index ≠ TermChar col（DBCS 佔 2 cols）。逐列遇 `isLeadByte` 跳 2 格、只在單 byte ASCII 比對（同 `rowToText` 走訪）。實例：`mention_parse.detectMentions`（X @帳號），守護有「trail byte 0x40 不誤判」case。
- **額外連結偵測器（`bare_domain`／`aid_parse`／`mention_parse`）一律要排除「已被 `uriRegEx` 標成 URL」的格子**，統一走 `src/js/term_url_flag.js` 的 `isTermUrlCell`／`rangeInTermUrl`。在 URL 內命中會讓 `LinkSegmentBuilder` 在那個 col 切開 segment ⇒ 一條網址被拆成好幾個 `<a>`（例：`https://…/#Browsers/1gU3wwNZ` 的 `#Browsers` 恰是 AIDc 形狀、`https://x.com/@jack` 的 `@jack`）。守護：`aid_parse.test.js`／`mention_parse.test.js` 的「已被 uriRegEx 標記的 URL 內不產生候選」＋ `tests/e2e/offline/url-fragment-aid.offline.spec.js`（真 uriRegEx 設旗標）。
- **`LinkSegmentBuilder.readChar` 對 `'\n'` 提前 return，範圍型連結的關閉邊界必須在那裡一併清掉**：範圍型（`_mention`/`_aid`/`_giveaway`/`_bareDomain`）靠 `i === endCol` 關閉，`endCol` 落在換行 cell 上（`comment_merge` 剝掉行尾空白後是常態）就永遠關不掉、外溢到後續每一行。清空要在 `saveSegment()` **之後**。守護 `row_render.test.js`「行尾裸網域不得外溢到後續行」。

- **裝置端 AI（`window.LanguageModel`）的存在 ≠ 可用**：Playwright 的 Chromium 有這個 global，但沒有模型。任何「要不要顯示 AI 功能」的判斷一律以 **`availability()` 探測結果**為準，勿用 `typeof window.LanguageModel`——否則會出現一顆按下去每次都 fallback 的假按鈕。中文也**不在** Prompt API 官方支援語言（en/ja/es/de/fr）內，故 `expectedInputs` 一律不傳語言（傳了可能丟 `NotSupportedError`）。見 `docs/merge-caption-ai-assist.md`。
  - **e2e 別斷言 Chromium 的 availability 實際回值**：真實 origin 下它回 `'downloadable'`（`about:blank` 下整個 global 都沒有），
    這個值會隨 browser 版本漂移 → 要測「不支援／裝置不符」的分支，一律用 `addInitScript` stub
    `window.LanguageModel`（或 `delete` 它）明確驅動，見 `ui_behavior.offline.spec.js` 的 AI 分頁三條。
- **設定頁的憑證欄位＝瀏覽器眼中的登入表單**。Chrome 的密碼管理員靠版面啟發式判斷：只要頁面上有
  `<input type="password">`，它就會抓「最近的文字輸入」當帳號欄配對（2FA 密鑰欄若也是 password 欄，會跳出
  「使用者名稱：刪除其他連線 (Y)」的假儲存提示並自動填入，毀掉「欄位空白＝已交給密碼管理員」這條說明）。三條規則，動設定頁憑證區前先讀：
  ① 密鑰欄用一般 `TextInput`（它本來就是 PTT 在終端機上明文印出來給人抄的東西，不是密碼）；
  ② 整頁只准有一個真正的 `type="password"`，且標 `autoComplete="new-password"`（Chrome 的
  「這是變更密碼表單，別自動填」標準訊號）；③ 整組欄位只在切到該分頁時才渲染。
  守護：`tests/unit/pref_modal_autologin_tab.test.jsx`「不被瀏覽器密碼管理員誤判成登入表單」。
- **`onValuesPrefChange` 有三個呼叫端，只有設定頁那條可以碰憑證快取**：啟動
  （`main.jsx`）、雲端 snapshot、設定頁存檔（`pref_save.js`，帶 `{ fromPrefModal: true }`）。
  少了這個旗標，啟動時就會把 localStorage 裡**還沒遷移完的明文**塞進 `sessionCred` →
  `_resolveCredential` 第一段直接命中 → `credentials.get()` 永遠不執行 → 明文永遠清不掉。
  症狀很像「清除邏輯壞了」，實際上是快取把它短路了。守護：`pref_save_close.test.js` 與
  `auto_login_credentials.test.js`「只有設定頁編輯能填 session cache」。
- **送機器按鍵前必須確認「這個畫面吃不吃這個鍵」——pmore 的快捷鍵被 `currstat` 綁死**。
  `more.c` 的 `s`（切換看板）與 `#`（代碼搜尋）只在 `currstat == READING` 且有 `PERM_BASIC` 時生效
  （新版是 `pager_reading_cmds` 只在 READING 那層）。站內信是 `RMAIL` ⇒ 兩鍵無效，AID 跳文送的 `s<板名>\r`
  **被 pager 逐鍵當快捷鍵吃掉**（`Y`=回信給所有人、`X`/`%`=推文、`T`=改標題…）——不是沒作用，是**誤觸**。
  三件必須一起記的事實：
  ① **判別式**：pager footer part3 就是 `currstat` 的直接投影（`more.c#common_pmore_footer_handler`，新舊兩代格式見
     協定 §11.10）——READING 才有「(y)**回應**」。純函式 `string_util.parsePagerFooterContext`。
     **推論只能單向**：含「回應」⇒ READING；反向不成立（part3 在寬狀態列下會**整段消失**），一律降級走安全路徑。
  ② **退出終點只能是主功能表**：`menu.c:498` 只有 MMENU/TMENU/XMENU 的 `s` 走
     `ReadSelect()`→`do_select()` 真的進板；`board.c:1902`（看板列表／我的最愛／分類看板）的 `s`
     是「搜尋看板」，命中只**移動游標**不進板 → 拿它當終點會靜默失敗。
  ③ **走主功能表就會遇到進板畫面**：`ReadSelect()` 會呼叫 `Read()`，本 session 首次進該板先跑
     `more(notes)` ＋ `pressanykey()`（`bbs.c:4482-4492`）；文章內的 `s`（`more.c:177` 只呼叫
     `Select()`）不會。所以兩條路徑的 expect 不能共用同一套。
  實作在 `src/js/aid_navigation.js`（`_pagerContext` 分流 → `_enqueueEscape` ← 到主功能表 →
  `_enqueueBoardJump(viaMenu)` 化解進板畫面），守護 `tests/unit/aid_navigation.test.js`
  「非 READING context」整個 describe。連帶：退出流程會行經選單，`transitionListSession` 的
  `functionMode`／`suspended` 兩處 `menu` 分支必須有 `if (event.inFlightKind) return stay`，
  否則 `_cleanup()` 的 `queue.flush()` 會把 in-flight 的 AID 指令連根拔掉（onFlushed → 整串失敗）。
- **`_articleBoard` 這類「跨頁沿用」的欄位，要跟它的來源 header 綁成同一次事件**。
  文章 header（`作者 x (y) 看板 Z`）只出現在第一頁，所以必須跨翻頁保留；但**站內信 header 沒有
  「看板」欄位**（該欄只存在於看板文章檔）。舊碼 `if (parsedBoard) this._articleBoard = parsedBoard;`
  分開判斷 ⇒ 信裡沿用**上一篇看板文章**的板名 ⇒ 沒帶後綴的 `#AID` 跳到毫不相干的看板。
  改用 `comment_parse.parseArticleHeader`（回傳 `{author, board}`，非 header 列回 `null`）一次寫入。
- **「這篇是列表好讀自己開的」只認 `_openedNum`，不可拿 `_selectedNum`**（`ListSession.currentAnchor()`）：
  置底文沒有序號、`_selectedNum` 會留著上一個數字列的殘值；列表以原生渲染時（functionMode）方向鍵是
  passthrough，`_selectedNum` 停在舊值。`_openedNum` 由 `_beginOpen` 設，`_enterFunctionMode`／`_cleanup`／
  `noteLeftPost` 清掉。返回錨點已不用任何序號（只認 AID，見 `docs/easy-reading.md`「返回原文」）。
  守護：`tests/unit/list_session.test.js`「currentAnchor」describe。
- **`\f` 關不掉任何「按任意鍵」——它根本不是一個「鍵」**（協定 §6）：送 `\f` 關框的後果是整串位移一格，
  剩下的字串被 pager／列表當快捷鍵逐鍵吃掉。**關 pressanykey 一律用空白鍵**（不可用 `←`：外漏會離板；不可用 `Q`：
  `view_postinfo` 會切成金錢排序）。這種「回應以 pressanykey 收尾」的交易一律 `fullRepaint: false`，判定純靠內容。
  守護：`tests/unit/aid_navigation.test.js`「origin AID 錨點」describe 的 REGRESSION 條。
- **AID 導航自己的落地，會觸發一次「使用者離開文章」的通知**。`_begin()` 進 `easyReading` 的
  functionMode，目標文章 settle 時 functionMode 退出走 'leave' 分支 → `leaveCurrentPost()` →
  `aidNavigation.noteLeftPost()`；而 `_enqueueOpen.onDone` **已經先把 `active` 清成 false**，
  所以那個「導航中就略過」的守門擋不住它 → 每次跳完都會把剛 push 的返回層抹掉。修法是 `_ownedLeave` one-shot，在 `_begin()` 武裝、
  第一次 `noteLeftPost` 消耗掉。守護：`aid_navigation.test.js`「我方落地自己會產生一次 leaveCurrentPost」。
- **可點的 overlay 不能沿用 `flashListHint` 那一族**：它們是 `pointer-events:none`（純提示），
  照抄會做出一顆按不下去的按鈕。返回鈕（`components/AidBackButton`）要
  `pointer-events:auto`，className 掛 `nomouse_command` 讓 `App.checkClass` 把它排除在終端機區域外
  （否則滑鼠瀏覽開著時，點按鈕會連帶把游標指令送給 PTT），mousedown preventDefault（不搶 `#t` 焦點）、
  mousedown/mouseup/click `stopPropagation()`（App 的滑鼠入口掛在 window）。
  守護：`tests/unit/aid_back_button.test.jsx`、`tests/e2e/offline/aid_back_ui.offline.spec.js`、`mobile_app_bar.offline.spec.js`。

- **在測試/工具裡直接餵 cassette 進 `TermBuf` 後讀 `getRowText`，必須先讓事件回圈跑一拍**（unit 用 `vi.advanceTimersByTime(300)`、瀏覽器用 `await sleep(120)`）：`isLeadByte` 只在 buf 的 update pass（notify 30ms + settle 50ms）才標記，沒跑完就讀會拿到**未轉碼的 Big5 位元組**（症狀：整片 `§@ªÌ` 亂碼，看起來像編碼表沒載）。
- **終端機的任何祖先都不可有 `user-select: none`**（issue #22）。Firefox 判定可選取性是沿 frame 鏈**往上**走、
  最外層的非 auto 值決定 ⇒ 祖先的 `user-select:none` 會蓋掉 `.main { user-select:text }`，而且**只壞讀取端**：
  拖曳照樣反白，唯獨 **`Selection.toString()` 回空字串** ⇒ 自動複製／快速搜尋／^C 全拿到空字串。
  **Chrome 讓子層覆寫成功，所以 Chromium e2e 永遠綠**——這類症狀一律先在 Firefox 量整條祖先鏈的
  `getComputedStyle(row).userSelect`。真正不該被選到的節點（`#cursor`、好讀狀態列、樓層徽章）各自宣告 none 即可。
  另：Firefox 的 `Element.focus()` 會收合 document selection（Chrome 不會），`setInputAreaFocus` 各呼叫點都要有 `isCollapsed` 守門。
  守護：`tests/e2e/offline/selection.offline.spec.js`（**offline-firefox** project，
  真滑鼠拖曳；程式化 `addRange` 會繞過瀏覽器選取機制 ⇒ Firefox 也會綠，測不到）
  ＋ `tests/unit/css_user_select.test.js`（沒裝 Firefox 也擋得住手滑加回去）。

- **`Alt+字母` 快捷鍵一律用 `e.code` 判斷，不可只比對 `e.key`**（`term_keyboard.js#altRemapCharCode`）：
  macOS 的 Option 是**組字鍵**，`⌥V`/`⌥R`/`⌥T`/`⌥W` 的 `e.key` 是 `√`(U+221A)/`®`/`†`/`∑` 而非字母
  ⇒ 比對 `e.key` 的分支在 Mac 上**靜默全失效**（Ctrl+V 已讓給瀏覽器貼上，`Alt+V` 是送 `^V` 的唯一路，
  於是 Mac 上根本送不出去）。`e.code` 是實體鍵位（`KeyV`），不受 Option 影響。現行順序是
  **key 優先、code 補位**：Win/Linux 的非 QWERTY 佈局仍以實際打出的字母為準，且 `e.code` 缺失
  （合成事件）時不炸。假事件測試只寫 `key:'v'` 測不到這類 bug，必須同時給 Mac 風格的 `key`+`code`
  （`tests/unit/term_keyboard_paste.test.js`）。
  - **Alt 涵蓋全 26 字母**（Alt＝PTT 的 Ctrl，`docs/pttbbs-screen-protocol.md` §11.8），四種 mac 形態都會真的出現：
    ①組字輸出；②**dead key**（`⌥E/⌥I/⌥N/⌥U` 的 `e.key === 'Dead'`，而且 keydown 回報
    **keyCode 229**，必須在 `term_view.acceptsKeyEvent` 開例外，否則事件在進到 remap 之前
    就被當成 IME 丟掉、組字還會照開讓 `é/î/ñ/ü` 漏進 PTT）；③`'ß'.toUpperCase() === 'SS'`
    （長度 2）；④`'µ'.toUpperCase()` 是**希臘大寫 Μ**(U+039C) 不是 ASCII `M`。
  - **這條的「假事件要給 mac 形態」延伸到 session 層**：`list_session`／`board_list_session`
    自己呼叫 `altRemapCharCode`，只寫 `key:'t'` 的 Windows 形態等於沒測到 mac
    （`tests/unit/list_keys.test.js`、`board_list_session.test.js` 已各補一條）。
- **`pttchrome.modalShown` 是推導值，禁止直接賦值**：它是終端機鍵盤／焦點的總閘門，一律走
  `App.setModalOpen(source, open)`（具名來源集合）。React 側由 `components/ContextMenu/index.jsx`
  的 `useEffect` 依 render state 推導後呼叫。手動兩邊維護時，只要關閉路徑中途 throw 就會「畫面上有對話框、
  app 卻以為沒有」→ 焦點永久被搶回隱藏 input `#t`，整頁只能重整才能打字。
  守護：lint 規則 `pttchrome/no-modal-shown-assign`、`tests/unit/modal_shown_sources.test.js`、`tests/e2e/offline/connect_failure.offline.spec.js`。
  界線：`showsInputHelper`／`showsLiveArticleHelper` 刻意**不算** modal（終端機仍收鍵盤），勿順手納入。

### B. BePTT 反編譯（外部參考，不可由本專案 code 反推）

樓層演算法（meta-latch 規則）移植自 BePTT 7.0.9（`tw.ystudio.beptt`，jadx 反編譯確證、使用者實測過行為）。架構：文章閱讀依登入分流——免登入走 www.ptt.cc HTML（AID→URL 在 `Z7/b.java`，okhttp `over18=1`，`div.push` 計樓天然排除假推文）；登入走 telnet 逐頁解析（`I3()` 等變體，grep 錨點 `f3943g1`/`f3959j3`），跨頁去重用近 40 列含色 ring buffer 內容比對。「檢查新推文」= telnet 重進文章（AID+`$$00`）增量解析共用計數器。

**導航／返回（2026-08 反編譯，決定我們**不**走重放路線的依據）**：每個畫面帶一份「從主選單起算、可重放的原始按鍵腳本」`enterStep`（固定前綴 `ESC[D`×10），推進全域 stack `N7/C0683p.java`（就一個 `List<String>`）；返回＝pop 自己那格、把上一格整串重打（`N7/C0632k.java:7821-7824` → `C0654s.run()` 送 `"eeeqq"+腳本+"\f"`）。
- **`/` 搜尋會疊進腳本**：`N7/C0665o.java:2846-2864` `f4258Y += "$$$$/"+關鍵字+"\r\n\f"` 後**取代 stack 頂端那格**（`a` 作者／`Z` 推文數／`Gm`/`Gs` 同模式）⇒ 返回時篩選狀態一起重播。
- **但 AID 跳轉的目標腳本是乾淨的**：`O7/f.java:1350-1393` 產出 `ESC[D×10 s<板>\r\n …#<AID>\r\n`，不帶來源頁任何搜尋條件。
- **重放不可靠，它自己也知道**：落地後比對游標列第 17–29 欄的作者，不符跳 Toast「文章編號可能已改變」（`C0632k.java:1555-1566`／`1403-1413`），作者欄 `-` ⇒「本文已被刪除」——**只是警告，照樣進去**。真正的身分來源是畫面上的「文章代碼(AID):」（`C0632k.java:1579-1593`、`5337-5394`），閱讀紀錄 DB 的 primary key 也是 `<Board>/<AID>`。
- ⇒ 本專案採它信得過的那半（`Q` 讀 AID → `#AID` 定位，見 `docs/easy-reading.md`「返回原文」），不採「重放搜尋＋事後比對作者」。重放另有一個 BePTT 沒解掉的殘留風險：篩選清單本身也會因新文章位移。

要再開反編譯：素材位置、jadx recipe 與三個踩坑見 `docs/easy-reading-list-research.md` §3。
