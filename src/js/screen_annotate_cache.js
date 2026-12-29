// 好讀累積頁的「增量重算」判準（純邏輯，無 DOM／無 React；unit 守護：
// tests/unit/screen_annotate_cache.test.js）。
//
// ---- 為什麼需要這層 ----
// 好讀文章模式每收到一頁回應就同步重繪**整份累積頁**（term_buf.notify →
// view.update → redraw → _renderScreenLines(buf.pageLines) → renderInto 的
// flushSync）。Screen#computeAnnotations 原本每幀對全部 n 列重跑 rowToText /
// annotateComment / detectRowExtras，React 也重建 n 個 <Row> ⇒ 每頁 O(n)、整篇
// O(n²)。實錄 ptt-debug-20260809（EZsoft 8512 行）翻頁週期從 55ms 惡化到 1196ms，
// 越過 PAGE_DOWN_GRACE_MS(600) 後 watchdog 誤判掉包 → 補送 PageDown → P4 吞頁 →
// 缺頁自癒 → 「讀到一半跳回第一頁 / 卡住不讀」。效能是那組 bug 的根因。
//
// ---- 可以增量的根據 ----
// 累積是**純 append**：term_view.accumulatePageLines 的 append 分支寫
// `pageLines = pageLines.concat(新尾巴)`，舊列的 TermChar[] 物件參考永不變動
// （cloneRow 只在 append 當下複製一次）。所以「上一次的 lines 是這一次的前綴」
// ⟺ 這是一次單純的往後長，前面每一列的標註結果都仍然成立。
//
// rebuild（換文章／缺頁自癒 Home）、list 模式的視窗重建、functionMode 的原生
// 24 列鏡像，全都會產生**新的 row 物件**或更短的陣列 ⇒ reusablePrefix 自然掉到
// 0 或小於 prev.length ⇒ 呼叫端退回全量重算。不需要任何額外的旗標。

// 上一次與這一次 lines 的共同前綴長度（比較的是**列物件參考**，不是內容）。
// 呼叫端只有在 `reusablePrefix(prev, next) === prev.length && next.length >= prev.length`
// 時才可以重用快取——中途換掉任何一列都代表那不是 append。
export function reusablePrefix(prevLines, nextLines) {
  if (!prevLines || !nextLines) return 0;
  const n = Math.min(prevLines.length, nextLines.length);
  let i = 0;
  while (i < n && prevLines[i] === nextLines[i]) ++i;
  return i;
}

// 純 append 判定（上面那條規則的具名版本，避免呼叫端各自拼一次）。
export function isAppendOnly(prevLines, nextLines) {
  if (!prevLines || !nextLines) return false;
  if (nextLines.length < prevLines.length) return false;
  return reusablePrefix(prevLines, nextLines) === prevLines.length;
}

// 上一次 → 這一次 lines 的「形狀」（比較的是**列物件參考**）：
//   prefix   共同前綴列數
//   suffix   共同後綴列數（與前綴不重疊）
//   inserted 這一次多出來、夾在前後綴之間的列數
//   removed  上一次有、這一次不見的列數
// 純 append ⇒ suffix 0、removed 0；反向讀取（End）把新頁插在接合點 ⇒ removed 0 但
// suffix > 0（見 docs/easy-reading.md「反向讀取」）。呼叫端只在 removed === 0 時
// 重用快取；中段插入另有條件（插入點不得早於接合點，見 render/screen.js#_render）。
export function spliceShape(prevLines, nextLines) {
  if (!prevLines || !nextLines) return null;
  const prefix = reusablePrefix(prevLines, nextLines);
  const room = Math.min(prevLines.length, nextLines.length) - prefix;
  let suffix = 0;
  while (
    suffix < room &&
    prevLines[prevLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
  ) ++suffix;
  return {
    prefix,
    suffix,
    inserted: nextLines.length - prefix - suffix,
    removed: prevLines.length - prefix - suffix
  };
}

// Set / Array / 純值 → 穩定字串。blacklist 是 Set、titleBlacklist 是 Array，兩者
// 的**參考**會隨偏好重讀而換掉（readValuesWithDefault 每次都建新的），所以只能比
// 內容；排序後 join 讓「同一組黑名單」永遠得到同一個簽章。
function stable(v) {
  if (v == null) return '';
  if (v instanceof Set) return Array.from(v).sort().join(',');
  if (Array.isArray(v)) return v.join(',');
  if (typeof v === 'object') {
    const keys = Object.keys(v).sort();
    let s = '';
    for (let i = 0; i < keys.length; ++i) s += keys[i] + '=' + v[keys[i]] + ';';
    return s;
  }
  return String(v);
}

// 影響**每一列**標註／渲染的輸入 → 一組快取鍵。任何一項變動（改設定、切圖文
// 合併、AI 回填新判決…）都讓整份快取失效並全量重算：那是一次性的使用者操作，
// 長文卡一幀可接受；真正要防的是「每頁翻頁都全量重算」。
//
// 刻意**不含** currentHighlighted：它一次只影響兩列，由呼叫端逐列處理，不該把
// 整份快取炸掉（原生模式滑鼠瀏覽每移動一列就換一次）。
//
// 刻意**不含** selectedPusher（推文者高亮），同上理由再加兩條實際症狀 —— 它在
// 這裡的年代，點一下推文列 ⇒ 整份好讀長頁全量重算（含每個 run 的
// buildMergedCommentChars）＋每一列節點重建 ⇒ 所有 inlinePreviewSlot 被
// disposeNode 收掉重建、佔位盒塌陷再非同步撐回來（合併推文空白區閃爍），而節點
// 抽換又落在雙擊的第二個 mousedown 之前（雙擊選字時好時壞）。現在它是 renderer
// 的 class 層狀態：ScreenController 在 build 時從自己的欄位現算、切換時逐列搬
// class（render/screen.js#setSelectedPusher）。
// **不要加回來**：renderer 讀的是 controller 欄位而不是 props.enhance，加回來會
// 讓 setCursorHighlight 慢路徑「用舊 props 算 key、用新欄位建節點」而脫鉤。
// 刻意**不含** articleId：它變動時 lines 一定也被 rebuild 換掉了。
//
// refs 放無法字串化又必須逐一比對的東西（onAidClick 的閉包會進 aids 的 onClick，
// 換了就得重算）。
//
// 也刻意**不含** enhance.changedRows / enhance.rowIdentityStable：那兩個是給 render
// 層做逐列節點重用的 hint（見 render/screen.js#_buildNodes），不影響任何一列算出
// 來的 annotation。這個函式是白名單式列舉，新增 render hint 時不必來改它——但也
// 不要順手把它們加進來，否則每一幀 changedRows 都是新陣列 ⇒ 快取永遠失效。
// functionKeyRows → key 字串。後半段的列號改記成「倒數第幾列」（負數）：[1, n-1] 不論
// n 多少都是 "1,-1"。功能鍵列永遠是 row 1（列表／主選單的提示列）與最後一列（footer），
// 列物件也跟著位置走（header／footer 快取），所以同一個列物件的功能鍵與否不會因為
// 序列變長而改變 ⇒ key 不必跟著變。沒給 lineCount（單元測試直接呼叫）就照原樣。
function fnRowsKey(rows, n) {
  if (!rows || !n) return stable(rows);
  return rows.map((r) => (r * 2 >= n ? r - n : r)).join(',');
}

export function annotationsKey(input) {
  const e = (input && input.enhance) || {};
  const sig = [
    stable(e.blacklist),
    stable(e.titleBlacklist),
    // 關注名單（P33）：列表整列標色、推文 id 上色都看它。
    stable(e.followAuthors),
    stable(e.followTitleKeywords),
    stable(e.listFollowOnly),
    stable(e.commentFilter),
    stable(e.commentFilterExpanded),
    // 長引言收起（P106）：開關＋這篇展開過哪幾段。
    stable(e.quoteCollapse),
    stable(e.quoteExpanded),
    stable(e.showFloorNumbers),
    stable(e.highlightAuthor),
    stable(e.articleAuthor),
    stable(e.articleAuthorName),
    stable(e.selfId),
    stable(e.pageState),
    stable(e.autoFixUrl),
    stable(e.bareDomainLink),
    stable(e.steamgiftsLink),
    stable(e.easyReading),
    stable(e.enableXMention),
    stable(e.mergeSameAuthorComments),
    // 合併塊每則標時間（P82）：合併後的 chars 不同 ⇒ 要進 key。
    stable(e.mergedCommentEachTime),
    stable(e.inListContext),
    stable(e.listEasyReading),
    stable(e.dropHidden),
    // 反向讀取的接合點：它決定哪些列不編樓層、跨列掃描在哪裡斷開。整段反向期間
    // 不變（新頁一律插在同一點），接合完成變回 undefined ⇒ **一次**全量重算，樓層
    // 在這時補上。
    stable(e.reverseJunction),
    // 功能鍵按鈕：**一定要在**。列表好讀視窗走 rowIdentityStable，render/screen.js
    // 的節點重用條件是 `rowIdentityStable || !changedRows.has(row)` ⇒ changedRows
    // 根本不參與判斷。漏了它，切 pref 之後 row 1 / row 23 的節點會被無條件沿用，
    // 按鈕該出現不出現、該消失不消失，直到視窗捲動換掉那些列物件為止。
    // 以「從頭／從尾數第幾列」入 key（fnRowsKey）：列表視窗的序列一變長，最後一列的
    // 列號就跟著變，原樣入 key ⇒ 補頁到上限之前每補一頁整份序列重建。
    fnRowsKey(e.functionKeyRows, input && input.lineCount),
    // 這一列只有哪幾顆可點（多行文字區）：同理。
    stable(e.functionKeyOnly),
    // 手機列表卡片（'article'｜'board'｜undefined）：同一批列物件改畫成卡片，節點
    // 重用條件（rowIdentityStable）看不到這件事 ⇒ 必須進 key，切換時整批重建。
    stable(e.listCards),
    // 文章卡片標題前的「□」拿不拿掉（P55，pref mobileCardHideTitleBox）：切開關要整批重畫。
    stable(e.listCardHideTitleBox),
    // 看板卡片的新文章圓點（P54，pref mobileBoardCardUnread）：同理。
    stable(e.listCardBoardUnread),
    // 空白卡片的「沒有更多了」（P85，pref mobileListEndHint）：同理。
    stable(e.listCardEndHint),
    // 桌機看板列表的新文章標記（P54 電腦版，pref boardListUnreadMark）：同理。看板列表好讀
    // 的視窗走 rowIdentityStable，漏了它切開關後節點會被原封沿用。
    stable(e.boardUnreadMark),
    // 手機推文卡片：同理（同一批列物件在換行版面切換時改畫成卡片），整批重建。
    stable(e.commentCards),
    // 新格式推文卡片（P60，pref mobileModernCommentCards）：同理。
    stable(e.modernCommentCards),
    // 折行時保留縮排（P86，pref mobileHangIndent）：同理。
    stable(e.hangIndent),
    // 段落接合（pref mobileJoinParagraphs，js/article_paragraphs.js）：同理。
    stable(e.joinParagraphs),
    // 新推文標記的列（js/new_comments.js）：一篇文章裡從 null 翻成某一列最多一次。
    stable(e.newCommentsRow),
    // 推完文剛推的那幾則（js/just_pushed.js）：設定、到期各翻一次 ⇒ 那一幀全量重算。
    stable(e.justPushed ? e.justPushed.key : null),
    // 剛送出的那幾則下面的「修改」鈕：同一次送出是同一個 key，離開這篇才沒有。
    stable(e.justSent ? e.justSent.key : null),
    // 文章列表的「+N」（new_comments.listBadge）：紀錄或看板一變就換 key，整批重算。
    // 列表好讀的視窗走 rowIdentityStable，不進 key 的話讀完回列表節點會被原封沿用。
    stable(e.listNewPushKey),
    // 手機主功能表大按鈕：同理（同一批列物件改畫成按鈕），整批重建。
    stable(e.menuCards),
    // 手機信件列表收起按鍵說明列（P59，pref mobileMailListTools）：切開關要整批重畫。
    stable(e.mailHideKeyHint),
    // 選單動態看板收起／展開（P87，pref mobileMenuBannerCollapse＋本機狀態）：切換要整批重畫。
    stable(e.menuBanner),
    stable(input.mergeCaption),
    stable(input.captionAi),
    stable(input.aiKeep),
    stable(input.aiLink),
    stable(input.aiFix),
    stable(input.forceWidth),
    stable(input.enableLinkInlinePreview),
    stable(input.enableLinkHoverPreview)
  ].join('|');
  return {
    sig: sig,
    refs: [
      e.onAidClick,
      e.onFloorJump,
      e.onFunctionKey,
      input.onHyperLinkMouseOver,
      input.onHyperLinkMouseOut
    ]
  };
}

export function sameKey(a, b) {
  if (!a || !b) return false;
  if (a.sig !== b.sig) return false;
  if (a.refs.length !== b.refs.length) return false;
  for (let i = 0; i < a.refs.length; ++i) if (a.refs[i] !== b.refs[i]) return false;
  return true;
}

// 「連續同作者推文合併」的一個 run 的身分。命中即可重用上一幀算好的
// mergeCommentRun 物件（buildMergedCommentChars 會重建 TermChar 陣列、又要對合併
// 後的 chars 再跑一次 detectRowExtras，是這條路徑最貴的一段）。
// rows 可能不連續（黑名單 hidden 列在 groupSameAuthorRuns 被 continue 跳過），
// 故整串 join 而不是只記首尾。
export function mergeRunKey(run) {
  if (!run) return '';
  return run.userid + '@' + run.rows.join(',');
}
