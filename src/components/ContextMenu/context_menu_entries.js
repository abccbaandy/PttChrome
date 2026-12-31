import { i18n } from "../../js/i18n";
import { quickSearchLabel } from "../../js/quick_search";

// 右鍵／長按選單的項目清單（純資料）。桌機畫成 Mantine Menu（DropdownMenu.jsx），手機
// 畫成 bottom sheet（ContextSheet.jsx）——兩邊共用這一份，順序與出現條件只有一個真相源。
// 項目在哪些條件下出現的說明見各段註解；出現條件的旗標由 index.jsx 算好傳進來。
//
// entry：
//   { type: "item", key, label, preview?, disabled?, right?, className?, onClick(e) }
//   { type: "divider", key }
//   { type: "chips", key, label, preview?, chips: [{ key, label, onClick(e) }] }
//     一列標題＋幾顆小鈕（P93「複製本篇連結」三顆），點哪顆做哪顆。
// preview：複製類選項的第二行（「按下去實際會複製什麼」，context_menu_items.copyPreviews）。
//
// 手機（p.mobile，ContextSheet 畫的）長按選單**只放跟長按位置有關的項目**：按到的那一列／那則推文／
// 那個連結／長按選到的字。跟位置無關的（本篇的稍後再讀、複製本篇連結、存到本機、長推文、兩個小幫手、
// 貼上、指令面板、設定、全選、圖片上傳、設為全部已讀）一律在工具列「更多」（MobileToolbar），
// 不兩邊都放（docs/mobile.md「長按 vs 更多」）。桌機右鍵選單照舊全放。
export function buildContextMenuEntries(p) {
  const out = [];
  const item = (key, label, onClick, extra) =>
    out.push({ type: "item", key, label, onClick, ...(extra || {}) });
  // 分隔線只畫在兩段之間：開頭不畫、連續兩條只留一條（手機把整段搬去「更多」後，那段可能是空的），
  // 結尾的那條最後拿掉。
  const divider = (key) => {
    const last = out[out.length - 1];
    if (!last || last.type === "divider") return;
    out.push({ type: "divider", key });
  };
  const desktop = !p.mobile;
  const previews = p.previews || {};
  const quickSearchItems = p.quickSearchItems || [];

  // 黑名單快速新增：桌機右鍵落在作者/標題區塊才出現；手機卡片長按整張都算，兩項
  // 一起出現（context_menu_items.listBlacklistTargets）。作者已在黑名單 → 反灰顯示「已在黑名單」不給點（不隱藏，避免
  // 看起來像選項壞掉）。
  if (p.normalEnabled && p.authorBlacklistId)
    item(
      "addAuthorBlacklist",
      p.authorBlacklistExists
        ? `'${p.authorBlacklistId}' ${i18n("cmenu_authorBlacklistExists")}`
        : `${i18n("cmenu_addAuthorBlacklist")} '${p.authorBlacklistId}'`,
      (e) => p.onMenuSelect("addAuthorBlacklist", e),
      { disabled: !!p.authorBlacklistExists },
    );
  // 關注名單（P33）：跟「加入作者黑名單」同一個目標；已在關注 ⇒ 同一個位置改給「取消關注」。
  if (p.normalEnabled && p.authorBlacklistId && p.followEnabled) {
    if (p.authorFollowExists)
      item(
        "removeAuthorFollow",
        `${i18n("cmenu_removeAuthorFollow")} '${p.authorBlacklistId}'`,
        (e) => p.onMenuSelect("removeAuthorFollow", e),
      );
    else
      item(
        "addAuthorFollow",
        `${i18n("cmenu_addAuthorFollow")} '${p.authorBlacklistId}'`,
        (e) => p.onMenuSelect("addAuthorFollow", e),
      );
  }
  // 看這個人的 PTT 名片（js/user_card.js）：同一個目標，按了才跟 PTT 查。
  if (p.normalEnabled && p.authorBlacklistId && p.userCardEnabled)
    item(
      "userCard",
      `${i18n("cmenu_userCard")} '${p.authorBlacklistId}'`,
      (e) => p.onMenuSelect("userCard", e),
    );
  // 寄信給這個人（js/compose_page.js#openNewMail）：同一個目標。先開頁面寫，不送鍵。
  if (p.normalEnabled && p.authorBlacklistId && p.composeEnabled)
    item(
      "mailAuthor",
      `${i18n("cmenu_mailAuthor")} '${p.authorBlacklistId}'`,
      (e) => p.onMenuSelect("mailAuthor", e),
    );
  // 跟這個人往來的信（js/mail_thread.js）：信箱的那一列、正在讀的那封信。
  if (p.normalEnabled && p.mailThreadTarget)
    item(
      "mailThread",
      i18n("cmenu_mailThread").replace("#who#", () => p.mailThreadTarget),
      (e) => p.onMenuSelect("mailThread", e),
    );
  if (p.normalEnabled && p.titleBlacklistText)
    item(
      "addTitleBlacklist",
      i18n("cmenu_addTitleBlacklist"),
      p.onTitleBlacklistClick,
    );
  // 關注標題：跟「加入標題黑名單」同一個目標。已經因為某個關鍵字被關注 ⇒ 改給「取消關注」並寫出
  // 是哪一個（titleFollowKeyword，同時中好幾個時是先列的那個）。
  if (p.normalEnabled && p.titleBlacklistText && p.followEnabled) {
    if (p.titleFollowKeyword)
      item(
        "removeTitleFollow",
        i18n("cmenu_removeTitleFollow").replace(
          "{name}",
          () => p.titleFollowKeyword,
        ),
        (e) => p.onMenuSelect("removeTitleFollow", e),
      );
    else
      item(
        "addTitleFollow",
        i18n("cmenu_addTitleFollow"),
        p.onTitleFollowClick,
      );
  }
  // 「前已讀後未讀」：只在列表好讀模式、右鍵落在有序號的文章列時出現
  // （判定在 list_session.markReadTargetAtRow）。不加確認對話框 ——
  // 原生 PTT 的 prompt 由我們代打，後果只能靠這行字說清楚。
  if (p.normalEnabled && p.markReadTarget)
    item("markReadUnread", i18n("cmenu_markReadUnread"), (e) =>
      p.onMenuSelect("markReadUnread", e),
    );
  // 看板列表「<板名> 設為已讀」：作用在右鍵／長按的那一列（board.c 的 `v` 只認游標所在
  // 那個看板），所以桌機手機都放這裡，不放手機「更多」。判定在 board_mark_read.targetAtRow。
  if (p.normalEnabled && p.boardMarkReadTarget)
    item(
      "boardMarkRead",
      `'${p.boardMarkReadTarget.name}' ${i18n("cmenu_boardMarkRead")}`,
      (e) => p.onMenuSelect("boardMarkRead", e),
    );
  // 看板列表「<板名> 加入／移出我的最愛」（P112）：同樣作用在那一列，判定在 board_fav_toggle.targetAtRow。
  if (p.normalEnabled && p.boardFavTarget)
    item(
      "boardFavToggle",
      `'${p.boardFavTarget.name}' ${i18n("cmenu_boardFavToggle")}`,
      (e) => p.onMenuSelect("boardFavToggle", e),
    );
  // 「設為全部已讀」：文章列表（列表好讀與原生都可，判定在 mark_all_read.available）。
  // 手機不放這裡：在工具列「更多」（MobileToolbar）。
  const markAllRead = p.normalEnabled && p.markAllReadEnabled && !p.mobile;
  if (markAllRead)
    item("markAllRead", i18n("cmenu_markAllRead"), (e) =>
      p.onMenuSelect("markAllRead", e),
    );
  if (
    p.normalEnabled &&
    (p.authorBlacklistId ||
      p.titleBlacklistText ||
      p.markReadTarget ||
      p.boardMarkReadTarget ||
      p.boardFavTarget ||
      markAllRead)
  )
    divider("d-blacklist");
  // 回覆這則推文（推文列預填 → 與帳號）：放在推文那一段的最前面。出現條件在 index.jsx
  //（推文列看得到＋開關＋是帳號）。
  if (p.replyCommentTarget)
    item(
      "replyComment",
      `${i18n("cmenu_replyComment")} '${p.replyCommentTarget}'`,
      (e) => p.onMenuSelect("replyComment", e),
    );
  // 修改、刪除自己的留言（新留言系統才有；js/comment_edit.js#commentEditTarget）。
  if (p.editCommentFloor) {
    item("editComment", i18n("cmenu_editComment"), (e) =>
      p.onMenuSelect("editComment", e),
    );
    item("deleteComment", i18n("cmenu_deleteComment"), (e) =>
      p.onMenuSelect("deleteComment", e),
    );
  }
  // 手機推文卡片：長按就能複製整則推文（推文第一個字貼著螢幕左緣，選取把手拉不過去）。
  // 出現與否＝預覽算不算得出來（context_menu_items 的 copyComment／copyCommentAll），
  // 與連結／選取旗標無關：長按推文裡的網址也照樣給。
  if (previews.copyComment)
    item(
      "copyComment",
      i18n("cmenu_copyComment"),
      (e) => p.onMenuSelect("copyComment", e),
      { preview: previews.copyComment, copy: true },
    );
  if (previews.copyCommentAll)
    item(
      "copyCommentAll",
      i18n("cmenu_copyCommentAll"),
      (e) => p.onMenuSelect("copyCommentAll", e),
      { preview: previews.copyCommentAll, copy: true },
    );
  // 推文篩選（P29）：生效中只給「顯示全部推文」；否則「只看這個人」＋（解析得到原PO 時）「只看原 PO」
  // ＋「只看推文」「只看噓文」（P39）。
  const cf = p.commentFilterTarget;
  if (cf && cf.active)
    item("clearCommentFilter", i18n("cmenu_clearCommentFilter"), (e) =>
      p.onMenuSelect("clearCommentFilter", e),
    );
  else if (cf) {
    item(
      "filterCommentUser",
      `${i18n("cmenu_filterCommentUser")} '${cf.pusher}'`,
      (e) => p.onMenuSelect("filterCommentUser", e),
    );
    if (cf.op)
      item("filterCommentOp", i18n("cmenu_filterCommentOp"), (e) =>
        p.onMenuSelect("filterCommentOp", e),
      );
    item("filterCommentPush", i18n("cmenu_filterCommentPush"), (e) =>
      p.onMenuSelect("filterCommentPush", e),
    );
    item("filterCommentBoo", i18n("cmenu_filterCommentBoo"), (e) =>
      p.onMenuSelect("filterCommentBoo", e),
    );
  }
  if (
    p.replyCommentTarget ||
    p.editCommentFloor ||
    cf ||
    previews.copyComment ||
    previews.copyCommentAll
  )
    divider("d-comment");
  if (p.selEnabled) {
    item("copy", i18n("cmenu_copy"), (e) => p.onMenuSelect("copy", e), {
      right: "Ctrl+C",
    });
    item("copyAnsi", i18n("cmenu_copyAnsi"), (e) =>
      p.onMenuSelect("copyAnsi", e),
    );
  }
  if (p.normalEnabled && desktop)
    item("paste", i18n("cmenu_paste"), (e) => p.onMenuSelect("paste", e), {
      right: "Shift+Insert",
    });
  // 快速搜尋：一層平鋪，每項自帶關鍵字（像 Chrome 原生的右鍵搜尋）。清單與
  // 適用條件（任意文字／純數字）由 index.jsx 現讀偏好算出，這裡只負責排。
  quickSearchItems.forEach((qs) =>
    item(
      "qs-" + qs.id,
      `${quickSearchLabel(qs)} '${p.quickSearchQuery || ""}'`,
      (e) => p.onQuickSearchSelect(qs, e),
      { className: "DropdownMenu__QuickSearch" },
    ),
  );
  if (p.urlEnabled) {
    item("openUrlNewTab", i18n("cmenu_openUrlNewTab"), (e) =>
      p.onMenuSelect("openUrlNewTab", e),
    );
    item(
      "copyLinkUrl",
      i18n("cmenu_copyLinkUrl"),
      (e) => p.onMenuSelect("copyLinkUrl", e),
      { preview: previews.copyLinkUrl, copy: true },
    );
  }
  // 游標下的連結指向某一篇文章時多給兩個選項。獨立成一塊而不是掛進上面的
  // urlEnabled：ptt.cc 文章網址走 urlEnabled、好讀模式的文章代碼連結走
  // normalEnabled（它的 href 是佔位符，不算 URL），兩邊共用同一塊才不必寫兩份。
  if (p.contextArticle) {
    item(
      "copyArticleAid",
      i18n("cmenu_copyArticleAid"),
      (e) => p.onMenuSelect("copyArticleAid", e),
      { preview: previews.copyArticleAid, copy: true },
    );
    item(
      "copyArticleDeepLink",
      i18n("cmenu_copyArticleDeepLink"),
      (e) => p.onMenuSelect("copyArticleDeepLink", e),
      { preview: previews.copyArticleDeepLink, copy: true },
    );
  }
  // 稍後再讀（P34）：游標下的文章連結、列表那一列，或本篇。已經收了就改給「移除」。
  // 手機的「本篇」（readLaterTarget.current）跟長按位置無關 ⇒ 在「更多」。
  if (p.readLaterTarget && (desktop || !p.readLaterTarget.current)) {
    const saved = p.readLaterTarget.saved;
    const key = saved ? "removeReadLater" : "readLater";
    item(key, i18n(saved ? "cmenu_removeReadLater" : "cmenu_readLater"), (e) =>
      p.onMenuSelect(key, e),
    );
  }
  if (p.saveLocalEnabled && desktop)
    item("saveLocal", i18n("saved_action"), (e) =>
      p.onMenuSelect("saveLocal", e),
    );
  // 手機「選取文字」頁（P81）：只有手機長按選單（ContextSheet）有。
  if (p.mobile && p.selectTextTarget)
    item("selectText", i18n("selectText_title"), (e) =>
      p.onMenuSelect("selectText", e),
    );
  divider("d-main");
  // 以下整段（本篇連結、長推文、小幫手、全選、圖片上傳、指令面板、設定）跟長按位置無關：手機都在「更多」。
  if (!desktop) {
    trimDividers(out);
    return out;
  }
  if (p.normalEnabled) {
    item(
      "selectAll",
      i18n("cmenu_selectAll"),
      (e) => p.onMenuSelect("selectAll", e),
      { right: "Ctrl+A" },
    );
    // 複製本篇文章的 deep link（外部程式貼上後點開即跳回這篇）。只在
    // 文章畫面出現：要靠 Q 資訊框才問得出本篇的 AID。
    // P93：開關開著（預設）畫成一列三顆，點哪顆複製哪種；三顆走同一條 AID 解析。
    // 「分享連結」那顆沿用 copyArticleLink 的 key 與預覽（handler 不變）。
    // ChipRow 先顯示整列的 preview（＝第一顆），再隨滑鼠／焦點換成那一顆的。
    // （手機在「更多 → 分享」，攤成三列各帶預覽，P95。）
    if (p.articleLinkEnabled && p.articleLinkRow) {
      const chips = [
        ["copyArticlePttUrl", "cmenu_chipPttUrl"],
        ["copyArticleCode", "cmenu_chipAid"],
        ["copyArticleLink", "cmenu_chipShareLink"],
      ].map(([key, labelKey]) => ({
        key,
        label: i18n(labelKey),
        preview: previews[key] || null,
        onClick: (e) => p.onMenuSelect(key, e),
      }));
      out.push({
        type: "chips",
        key: "copyArticleLinkRow",
        label: i18n("cmenu_copyArticleLinkRow"),
        preview: chips[0].preview,
        chips,
      });
    } else if (p.articleLinkEnabled)
      item(
        "copyArticleLink",
        i18n("cmenu_copyArticleLink"),
        (e) => p.onMenuSelect("copyArticleLink", e),
        { preview: previews.copyArticleLink, copy: true },
      );
    // 長推文一鍵發送：打一大段話，自動依 PTT 單則上限分段依序推出。
    // 只在文章畫面出現（要按得到 X），總開關 enableLongPush 預設開。
    if (p.longPushEnabled)
      item("longPush", i18n("cmenu_longPush"), p.onLongPushClick);
    // 修改自己發過的文章（js/post_edit.js）：作者是自己才有。
    if (p.editPostEnabled)
      item("editPost", i18n("cmenu_editPost"), (e) =>
        p.onMenuSelect("editPost", e),
      );
    // 「寫文章」頁（js/compose_page.js）：跟畫面無關，到處都能開。
    if (p.composeEnabled)
      item("compose", i18n("compose_page"), (e) =>
        p.onMenuSelect("compose", e),
      );
    // 兩個小幫手是小眾功能，**預設不顯示**（enableInputHelper /
    // enableLiveArticleHelper，設定→一般→右鍵選單），手法同下面的圖片上傳。
    if (p.inputHelperEnabled)
      item("inputHelper", i18n("cmenu_showInputHelper"), p.onInputHelperClick);
    if (p.liveArticleHelperEnabled)
      item(
        "liveArticleHelper",
        i18n("cmenu_showLiveArticleHelper"),
        p.onLiveArticleHelperClick,
      );
    // 圖片上傳（urusai）。拖放與 Ctrl+V 是主要入口，這兩項給「不方便
    // 拖曳」與「想插入之前傳過的圖」的情況；跟著總開關 enableImageUpload。
    if (p.imageUploadEnabled) {
      item("uploadImage", i18n("cmenu_uploadImage"), (e) =>
        p.onMenuSelect("uploadImage", e),
      );
      item("uploadHistory", i18n("cmenu_uploadHistory"), (e) =>
        p.onMenuSelect("uploadHistory", e),
      );
    }
    divider("d-tools");
  }
  // 指令面板（pref enableCommandPalette，預設開）：快捷鍵之外的入口（手機在「更多」）。
  if (p.commandPaletteEnabled)
    item(
      "commandPalette",
      i18n("cmenu_commandPalette"),
      p.onCommandPaletteClick,
      p.commandPaletteKey ? { right: p.commandPaletteKey } : undefined,
    );
  item("settings", i18n("cmenu_settings"), p.onSettingsClick);
  return out;
}

function trimDividers(out) {
  while (out.length && out[out.length - 1].type === "divider") out.pop();
}

// 這份清單有沒有可以按的東西（分隔線不算）。手機長按選單只放位置相關的項目，
// 長按一段普通文字可能一項都沒有 ⇒ 不開選單（index.jsx#onContextMenu）。
export function hasMenuItems(entries) {
  return entries.some((e) => e.type !== "divider");
}
