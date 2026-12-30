// 手機底部工具列的「這個畫面能做什麼」決策表（src/js/mobile_toolbar.js）。
import {
  toolbarContextFromFacts,
  sameToolbarContext,
  EMPTY_TOOLBAR_CONTEXT,
  TOOLBAR_KEYS,
  THREAD_NAV_KEYS,
  BOARD_TOOL_KEYS,
  toolbarSlots,
  TOOLBAR_SLOT_COUNT,
  hasHelpHint,
  staticReaderContext,
  mobileToolbarContext,
  ratedBoardFromFacts,
  sendRateKey,
} from "../../src/js/mobile_toolbar";
import { KeyMap } from "../../src/js/term_keyboard";
import { promptChoices } from "../../src/js/prompt_choices";

const ROWS = 24;
const frame = (rows) => {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  Object.entries(rows).forEach(([i, t]) => (rowTexts[i] = t));
  return { rowTexts, rows: ROWS, curX: 0, curY: 5, inputField: false, listOwner: null };
};

const READ_ROW =
  "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
const MAIL_ROW =
  "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~18 行  (y)回信 (h)說明 (←/q)離開 ";
const LIST = { 0: " 【板主:none】看板《Test》", 23: " 文章選讀  (y)回應(X)推文(^X)轉錄 " };

// 新留言系統的評分：只有文章列表的表頭看得出這塊板開不開放。
describe("評分（rate）", () => {
  const HEAD = "   編號  推日 期 作  者       文  章  標  題                             人氣:1 ";
  const HEAD_PLAIN = "   編號    日 期 作  者       文  章  標  題                             人氣:1 ";
  const list = (row2, row0 = LIST[0]) => frame({ ...LIST, 0: row0, 2: row2 });
  const MODERN = "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行 (y)回應(X)留言  (←)離開(h)說明 ";
  const rate = (last, opts, facts = {}) =>
    toolbarContextFromFacts({ ...frame({ 23: last }), ...facts }, 3, { rating: true, articleBoard: "Test", ...opts }).rate;

  test("列表表頭寫「推」⇒ 記下板名；空白 ⇒ 清掉；別的畫面沿用", () => {
    expect(ratedBoardFromFacts(list(HEAD), null)).toBe("Test");
    expect(ratedBoardFromFacts(list(HEAD_PLAIN), "Test")).toBeNull();
    expect(ratedBoardFromFacts(frame({ 23: MODERN }), "Test", "Test")).toBe("Test");
    expect(ratedBoardFromFacts({ ...list(HEAD_PLAIN), inputField: true }, "Test")).toBe("Test");
  });
  test("標題列的《板名》被看板描述擠掉 ⇒ 進了文章換成那篇的看板", () => {
    const rated = ratedBoardFromFacts({ ...list(HEAD, " 【板主:none】很長很長的看板描述"), listOwner: "article-list" }, null);
    expect(rated).toBe("");
    expect(ratedBoardFromFacts(frame({ 23: MODERN }), rated, null)).toBe("");
    expect(ratedBoardFromFacts(frame({ 23: MODERN }), rated, "LoL")).toBe("LoL");
  });
  test("同一塊開放評分的看板、新留言系統的文章才給", () => {
    expect(rate(MODERN, { ratedBoard: "test" })).toBe(true);
    expect(rate(MODERN, { ratedBoard: "Other" })).toBe(false);
    expect(rate(MODERN, { ratedBoard: null })).toBe(false);
    expect(rate(MODERN, { ratedBoard: "Test", rating: false })).toBe(false);
    expect(rate(READ_ROW, { ratedBoard: "Test" })).toBe(false); // 舊系統：% 是推文
    expect(rate(MAIL_ROW, { ratedBoard: "Test" })).toBe(false);
    expect(rate(MODERN, { ratedBoard: "Test" }, { inputField: true })).toBe(false);
    expect(rate(MODERN, { ratedBoard: "Test" }, { pagerFromEssence: true })).toBe(false);
  });
  test("只有 ratedBoard 變了也算不同（不然下一次拿到舊的）", () => {
    expect(sameToolbarContext({ ...EMPTY_TOOLBAR_CONTEXT, ratedBoard: "Test" }, EMPTY_TOOLBAR_CONTEXT)).toBe(false);
    expect(sameToolbarContext({ ...EMPTY_TOOLBAR_CONTEXT, rate: true }, EMPTY_TOOLBAR_CONTEXT)).toBe(false);
  });
  test("sendRateKey：用本幀再驗一次，是就只送 %，不是就不送", () => {
    const core = (last) => ({
      mobile: true,
      _screenContext: { ...EMPTY_TOOLBAR_CONTEXT, ratedBoard: "Test" },
      view: { _articleBoard: "Test", sendKeyAsUser: vi.fn() },
      // 畫面種類的其他判準（實況、編輯器…）一律答「不是」。
      buf: new Proxy(
        { rows: ROWS, cols: 80, cur_x: 79, cur_y: 23, pageState: 3, getRowText: (y) => (y === 23 ? last : "") },
        { get: (t, k) => (k in t ? t[k] : /^is[A-Z]/.test(String(k)) ? () => false : undefined) },
      ),
    });
    const ok = core(MODERN);
    expect(sendRateKey(ok)).toBe(true);
    expect(ok.view.sendKeyAsUser.mock.calls).toEqual([["%"]]);
    const no = core("搜尋標題: ");
    expect(sendRateKey(no)).toBe(false);
    expect(no.view.sendKeyAsUser).not.toHaveBeenCalled();
  });
});

// 存到本機的唯讀頁（view._staticRows）：沒有連線 ⇒ 只留到底與閱讀工具，App Bar 是那篇的標題。
describe("唯讀頁（staticReaderContext）", () => {
  const view = { _staticRows: [[]], _articleTitle: "[新聞] 標題", _articleBoard: "Stock", _articleByline: null };
  test("只有到底、閱讀工具；推／回文／重整／搜尋都沒有；readOnly", () => {
    const c = staticReaderContext(view);
    expect(c).toMatchObject({
      end: true,
      contentTools: true,
      readOnly: true,
      push: false,
      reply: false,
      share: false,
      threadNav: false,
      refresh: false,
      help: false,
      search: [],
    });
    expect(c.appBar).toMatchObject({ kind: "article", title: "[新聞] 標題", subtitle: "Stock" });
    expect(toolbarSlots(c).slice(0, 2)).toEqual([null, null]);
  });

  test("mobileToolbarContext 在唯讀頁不看活 buffer（空的），直接給唯讀版", () => {
    expect(mobileToolbarContext({ view })).toEqual(staticReaderContext(view));
  });

  test("readOnly 變了算不同（工具列要重畫）", () => {
    expect(sameToolbarContext({ ...EMPTY_TOOLBAR_CONTEXT, readOnly: true }, EMPTY_TOOLBAR_CONTEXT)).toBe(false);
  });
});

describe("toolbarContextFromFacts", () => {
  test("文章（pager 狀態列）⇒ 推，沒有搜尋", () => {
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3)).toMatchObject({ push: true, search: [] });
  });
  test("站內信 pager ⇒ 不給推（信件的 X 是別的鍵）", () => {
    expect(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3).push).toBe(false);
  });
  test("prompt 幀沿用舊 pageState 3 ⇒ 不給推", () => {
    expect(toolbarContextFromFacts(frame({ 23: "搜尋標題: " }), 3).push).toBe(false);
  });
  // pmore 的 `/` 搜尋、`:` 跳行畫在倒數第二列，狀態列還在（upstream 畫面見 ptt_src_screens 的
  // article_prompts）：只剩游標在輸入欄分得出來。
  test("pmore prompt 開著（狀態列還在、游標在輸入欄）⇒ 不給推／回文／到底", () => {
    const f = { ...frame({ 22: "[搜尋]關鍵字:", 23: READ_ROW }), inputField: true };
    expect(toolbarContextFromFacts(f, 3)).toMatchObject({ push: false, reply: false, end: false, threadNav: false });
  });
  test("文章列表 ⇒ 四種搜尋，沒有推", () => {
    expect(toolbarContextFromFacts(frame(LIST), 2)).toMatchObject({
      push: false,
      search: ["title", "author", "push", "board"],
    });
  });
  test("同一次計算帶出 App Bar 標題（mobile_app_bar.js）", () => {
    expect(toolbarContextFromFacts(frame(LIST), 2).appBar).toMatchObject({ kind: "list", title: "Test" });
    expect(
      toolbarContextFromFacts(frame({ 23: READ_ROW }), 3, { articleTitle: "[問卦] 測試", articleBoard: "Gossiping" })
        .appBar
    ).toMatchObject({ kind: "article", title: "[問卦] 測試", subtitle: "Gossiping" });
  });
  test("主功能表 ⇒ 只有看板搜尋", () => {
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1).search).toEqual([
      "board",
    ]);
  });
  test("文章：回文／分享／文章導覽；信件：只有回文（label 回信）", () => {
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3)).toMatchObject({
      push: true, reply: true, mail: false, share: true, threadNav: true, post: false,
    });
    expect(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3)).toMatchObject({
      push: false, reply: true, mail: true, share: false, threadNav: false, post: false,
    });
  });
  test("P104 讀信的上一封／下一封：只在讀信、pref 開著時；文章與 prompt 幀不給", () => {
    expect(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3, { mailNav: true }).mailNav).toBe(true);
    expect(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3, { mailNav: false }).mailNav).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3, { mailNav: true }).mailNav).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: "搜尋標題: " }), 3, { mailNav: true }).mailNav).toBe(false);
    expect(toolbarContextFromFacts({ ...frame({ 23: MAIL_ROW }), inputField: true }, 3, { mailNav: true }).mailNav).toBe(false);
    expect(toolbarContextFromFacts({ ...frame({ 23: MAIL_ROW }), pagerFromEssence: true }, 3, { mailNav: true }).mailNav).toBe(false);
  });
  test("prompt 幀（沿用 pageState 3）⇒ 文章動作全收", () => {
    expect(toolbarContextFromFacts(frame({ 23: "搜尋標題: " }), 3)).toMatchObject({
      push: false, reply: false, share: false, threadNav: false,
    });
  });
  test("文章列表 ⇒ 發文；游標在輸入欄（prompt 開著）時不給", () => {
    expect(toolbarContextFromFacts(frame(LIST), 2).post).toBe(true);
    expect(toolbarContextFromFacts({ ...frame(LIST), inputField: true }, 2).post).toBe(false);
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1).post).toBe(false);
  });
  // 手機上卡片／好讀文章／選單大按鈕會收起底列，原生的 (h)說明 點不到（使用者 2026-10-18）。
  test("操作說明（更多）：底列有 (h)說明／(h)按鍵說明 就給；prompt 開著、主功能表、說明選單本身不給", () => {
    const FAV = " 我的最愛  (a)增加看板 (d)刪除 (g)新增目錄 (M)移動位置 (v)已讀/未讀    (h)說明";
    const MENU = " 主選單   世界郵政日   10/9 週五 13:31 | someone | 線上24764人     (h)說明 ";
    const PMORE = "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (h)按鍵說明 ←[q]離開 ";
    expect(toolbarContextFromFacts(frame({ 23: FAV }), 2).help).toBe(true);
    // 主功能表：sheet 再多一列就蓋住整個選單（mobile_sheet.offline「點遮罩」那條守的版面）
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】", 23: MENU }), 1).help).toBe(false);
    expect(hasHelpHint(MENU)).toBe(true);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3).help).toBe(true);
    expect(hasHelpHint(PMORE)).toBe(true);
    expect(toolbarContextFromFacts({ ...frame({ 23: FAV }), inputField: true }, 2).help).toBe(false);
    expect(
      hasHelpHint(" 操作說明  [第 1/2 頁] (PgUp)上頁 (PgDn)下頁 (Enter)執行 (h)小天使  (q/←)離開")
    ).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: "搜尋標題: " }), 3).help).toBe(false);
    expect(EMPTY_TOOLBAR_CONTEXT.help).toBe(false);
    expect(TOOLBAR_KEYS.help).toEqual({ key: "h" });
  });
  test("這個看板（更多，P66）：pref 開著的文章列表才給；搜尋結果、prompt、文章、主功能表、pref 關不給", () => {
    const on = { boardTools: true };
    expect(toolbarContextFromFacts(frame(LIST), 2, on).boardTools).toBe(true);
    expect(toolbarContextFromFacts(frame(LIST), 2).boardTools).toBe(false);
    expect(toolbarContextFromFacts({ ...frame(LIST), inputField: true }, 2, on).boardTools).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3, on).boardTools).toBe(false);
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1, on).boardTools).toBe(false);
    // 搜尋結果（新版 caption「系列文章」／舊版標題列右段「系列《板》」）：b／z／Tab 在 MODE_SELECT 裡意義不同，不給
    const SELECT_NEW = { 0: " 【板主:none】看板《Test》", 23: " 系列文章  (y)回應(X)推文(^X)轉錄 " };
    const SELECT_OLD = { 0: " 【板主:none】看板《Test》            系列《Test》", 23: LIST[23] };
    expect(toolbarContextFromFacts(frame(SELECT_NEW), 2, on).boardTools).toBe(false);
    expect(toolbarContextFromFacts(frame(SELECT_OLD), 2, on).boardTools).toBe(false);
    // 文摘列表照給（Tab 就是離開文摘）
    const DIGEST = { 0: " 【板主:none】看板《Test》", 23: " 文摘列表  (y)回應(X)推文(^X)轉錄 " };
    expect(toolbarContextFromFacts(frame(DIGEST), 2, on).boardTools).toBe(true);
    expect(EMPTY_TOOLBAR_CONTEXT.boardTools).toBe(false);
  });

  test("這個看板的鍵：b／z／Tab／i 各一個，都是 KeyMap 認得的單鍵", () => {
    expect(BOARD_TOOL_KEYS.map((b) => b.key)).toEqual(["b", "z", "Tab", "i"]);
    expect(KeyMap.Tab).toBe("\t");
    expect(new Set(BOARD_TOOL_KEYS.map((b) => b.id)).size).toBe(4);
  });

  test("跳到第一篇未讀（更多）：只有文章列表；prompt 開著、文章、主功能表不給", () => {
    expect(toolbarContextFromFacts(frame(LIST), 2).unreadJump).toBe(true);
    expect(toolbarContextFromFacts({ ...frame(LIST), inputField: true }, 2).unreadJump).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3).unreadJump).toBe(false);
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1).unreadJump).toBe(false);
    expect(EMPTY_TOOLBAR_CONTEXT.unreadJump).toBe(false);
  });
  test("設為全部已讀（更多）：只有文章列表；prompt 開著、文章、主功能表不給", () => {
    expect(toolbarContextFromFacts(frame(LIST), 2).markAllRead).toBe(true);
    expect(toolbarContextFromFacts({ ...frame(LIST), inputField: true }, 2).markAllRead).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3).markAllRead).toBe(false);
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1).markAllRead).toBe(false);
    expect(EMPTY_TOOLBAR_CONTEXT.markAllRead).toBe(false);
  });
  test("全選／圖片上傳（更多）：主功能表不給，列表與文章給", () => {
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1).contentTools).toBe(false);
    expect(toolbarContextFromFacts(frame(LIST), 2).contentTools).toBe(true);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3).contentTools).toBe(true);
    expect(EMPTY_TOOLBAR_CONTEXT.contentTools).toBe(false);
  });
  test("送鍵表：具名鍵都在 term_keyboard.KeyMap；其餘是單字元", () => {
    const all = [...Object.values(TOOLBAR_KEYS).map((k) => k.key), ...THREAD_NAV_KEYS.map((k) => k.key)];
    for (const k of all) expect(k.length === 1 || k in KeyMap).toBe(true);
    expect(TOOLBAR_KEYS.post).toEqual({ key: "p", mods: { altKey: true } });
  });
  test("重整：與 F5 同一個判準（screen_refresh）；沒連線不給", () => {
    const on = { connected: true, articleBoard: "Test" };
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3, on).refresh).toBe(true);
    expect(toolbarContextFromFacts(frame(LIST), 2, on).refresh).toBe(true);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3, { articleBoard: "Test" }).refresh).toBe(false);
    expect(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3, on).refresh).toBe(false);
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1, on).refresh).toBe(false);
    // 主功能表上畫著首頁儀表板 ⇒ 重整＝重抓我的最愛。
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1, { ...on, home: true }).refresh).toBe(true);
  });
  test("到底（End）：文章／信件／文章列表；主功能表與 prompt 不給", () => {
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3).end).toBe(true);
    expect(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3).end).toBe(true);
    expect(toolbarContextFromFacts(frame(LIST), 2).end).toBe(true);
    expect(toolbarContextFromFacts({ ...frame(LIST), inputField: true }, 2).end).toBe(false);
    expect(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1).end).toBe(false);
    expect(TOOLBAR_KEYS.end).toEqual({ key: "End" });
  });
  test("toolbarSlots：固定 6 格，第 3～6 格永遠是重整／到底／按鍵／更多", () => {
    const tail = ["refresh", "end", "keys", "more"];
    expect(toolbarSlots(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3))).toEqual(["push", "reply", ...tail]);
    expect(toolbarSlots(toolbarContextFromFacts(frame({ 23: MAIL_ROW }), 3))).toEqual([null, "reply", ...tail]);
    expect(toolbarSlots(toolbarContextFromFacts(frame(LIST), 2))).toEqual(["search", "post", ...tail]);
    expect(toolbarSlots(toolbarContextFromFacts(frame({ 0: "【主功能表】    批踢踢實業坊" }), 1))).toEqual([
      "search",
      null,
      ...tail,
    ]);
    // 編輯器（pageState 6）：第 1 格＝輸入框（P27，editor_input.js），其餘照舊
    const EDITOR_ROW = "  編輯文章  (^Z/F1)說明 (^P/^G)插入符號/範本 (^X/^Q)離開║插入│aipr│    1:   1";
    expect(toolbarContextFromFacts(frame({ 23: EDITOR_ROW }), 6).editor).toBe(true);
    expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3).editor).toBe(false);
    expect(toolbarSlots(toolbarContextFromFacts(frame({ 23: EDITOR_ROW }), 6))).toEqual(["editorInput", null, ...tail]);
    expect(sameToolbarContext({ editor: true, search: [] }, { editor: false, search: [] })).toBe(false);
    expect(toolbarSlots(EMPTY_TOOLBAR_CONTEXT)).toEqual([null, null, ...tail]);
    expect(toolbarSlots(EMPTY_TOOLBAR_CONTEXT).length).toBe(TOOLBAR_SLOT_COUNT);
  });
  test("沒有 buf ⇒ 空", () => {
    expect(toolbarContextFromFacts(null, 3)).toBe(EMPTY_TOOLBAR_CONTEXT);
  });
  // P57：編輯器第 2 格「存檔」（^X 打開 edit.c#write_file 的檔案處理選單）。只在本幀打字會進內文時給：
  // ^S 搜尋／F5 跳行是 getdata(b_lines - 1)，底列 caption 還在、游標在輸入欄（ptt_src_screens 的 editor_prompt）。
  describe("editorSave（pref mobileEditorSave）", () => {
    const EDITOR_ROW = "  編輯文章  (^Z/F1)說明 (^P/^G)插入符號/範本 (^X/^Q)離開║插入│aipr│    1:   1";
    const tail = ["refresh", "end", "keys", "more"];
    const on = { editorSave: true };
    test("編輯器＋游標在內文 ⇒ 第 2 格是存檔，送 ^X（Alt remap）", () => {
      const c = toolbarContextFromFacts(frame({ 23: EDITOR_ROW }), 6, on);
      expect(c.editorSave).toBe(true);
      expect(toolbarSlots(c)).toEqual(["editorInput", "editorSave", ...tail]);
      expect(TOOLBAR_KEYS.editorSave).toEqual({ key: "x", mods: { altKey: true } });
    });
    test("編輯器裡的 prompt 開著（底列還在、游標在輸入欄）⇒ 不給", () => {
      const f = { ...frame({ 22: "[搜尋] 關鍵字: ", 23: EDITOR_ROW }), inputField: true };
      expect(toolbarContextFromFacts(f, 6, on).editorSave).toBe(false);
    });
    test("底列已經不是編輯器（檔案處理選單、存檔後回文章）⇒ 不給；pageState 黏在 6 也一樣", () => {
      expect(toolbarContextFromFacts(frame({ 2: "確定要儲存檔案嗎？ ", 23: "" }), 6, on).editorSave).toBe(false);
      expect(toolbarContextFromFacts(frame({ 23: READ_ROW }), 3, on).editorSave).toBe(false);
    });
    test("開關關掉 ⇒ 照舊空格", () => {
      const c = toolbarContextFromFacts(frame({ 23: EDITOR_ROW }), 6, {});
      expect(c.editorSave).toBe(false);
      expect(toolbarSlots(c)).toEqual(["editorInput", null, ...tail]);
    });
    test("context 比較看得到它的翻轉", () => {
      expect(sameToolbarContext({ editorSave: true, search: [] }, { editorSave: false, search: [] })).toBe(false);
    });
  });
  // P59：手機信件列表（searchGateFacts 的 mailListTools＝手機＋pref＋buf.isMailListScreen）。
  // mail.c#mail_comms 的 Ctrl('P') 寄信；read.c 共用表的 / a（標題／作者）與 KEY_END。
  describe("mailList（pref mobileMailListTools）", () => {
    const MAIL_FOOTER = " 信件列表  (^P)寄信 (y)回信 (x)轉寄 (d)刪信 (v)全部已讀       (←)離開 (h)說明  ";
    const mail = (extra) => ({ ...frame({ 23: MAIL_FOOTER }), mailListTools: true, ...extra });
    test("信件列表 ⇒ 第 1 格搜尋（標題、作者）、第 2 格寫信（^P）、到底可按", () => {
      const c = toolbarContextFromFacts(mail(), 1);
      expect(c).toMatchObject({ mailList: true, end: true, search: ["title", "author"], post: false });
      expect(toolbarSlots(c)).toEqual(["search", "mailCompose", "refresh", "end", "keys", "more"]);
      expect(TOOLBAR_KEYS.mailCompose).toEqual({ key: "p", mods: { altKey: true } });
    });
    test("prompt 開著（游標在輸入欄）⇒ 都不給", () => {
      const c = toolbarContextFromFacts(mail({ inputField: true }), 1);
      expect(c).toMatchObject({ mailList: false, end: false, search: [] });
      expect(toolbarSlots(c).slice(0, 2)).toEqual([null, null]);
    });
    test("開關關掉／不是手機（facts 沒有 mailListTools）⇒ 照舊：兩格空、到底反灰", () => {
      const c = toolbarContextFromFacts(frame({ 23: MAIL_FOOTER }), 1);
      expect(c).toMatchObject({ mailList: false, end: false, search: [] });
      expect(toolbarSlots(c).slice(0, 2)).toEqual([null, null]);
    });
    test("context 比較看得到它的翻轉", () => {
      expect(sameToolbarContext({ mailList: true, search: [] }, { mailList: false, search: [] })).toBe(false);
    });
  });
});

// P91：列表上「→ testuser:」輸入列由推文列接手時，工具列不出「開鍵盤輸入／取消」面板（兩個疊在一起，
// 點面板會繞過推文列直接送鍵）。
describe("推文提問由推文列接手 ⇒ 不出提問面板", () => {
  const rows = new Array(24).fill("");
  rows[23] = "→ testuser:";
  const buf = {
    rows: 24,
    cols: 80,
    cur_y: 23,
    pageState: 2,
    getRowText: (r) => rows[r] || "",
    inputFieldText: () => "",
    inputPromptText: () => "→ testuser:",
  };
  test.each([
    [true, null],
    [false, "typeInput"],
  ])("takesOverListPrompt=%s ⇒ choices %s", (takes, kind) => {
    const core = { buf, view: {}, commentBar: { takesOverListPrompt: () => takes } };
    const c = mobileToolbarContext(core).choices;
    if (kind) expect(c).toMatchObject({ kind });
    else expect(c).toBeNull();
  });
});

// 登出後最後一幀停在「按任意鍵繼續」：斷線了還掛著「繼續」，按了只有等待條在跑、什麼都不會發生。
test("REGRESSION 斷線了 ⇒ 不出提問面板", () => {
  const rows = new Array(24).fill("");
  rows[23] = " ◆ 此次停留時間: 0 小時 12 分                                  [按任意鍵繼續]";
  const buf = { rows: 24, cols: 80, cur_y: 23, pageState: 5, getRowText: (r) => rows[r] || "", inputFieldText: () => "", inputPromptText: () => "" };
  const at = (up) => mobileToolbarContext({ buf, view: {}, isConnected: () => up }).choices;
  expect(at(true)).not.toBeNull();
  expect(at(false)).toBeNull();
});

describe("choices（P61，pref mobilePromptChoices）", () => {
  const yn = (title) => promptChoices({ promptText: title + " [y/N]: ", fieldText: "", cursorRow: 22, rowTexts: [] });
  test("opts.choices 原樣帶進 context；沒給是 null", () => {
    const c = yn("確定嗎?");
    expect(toolbarContextFromFacts(frame({}), 1, { choices: c }).choices).toBe(c);
    expect(toolbarContextFromFacts(frame({}), 1).choices).toBeNull();
    expect(EMPTY_TOOLBAR_CONTEXT.choices).toBeNull();
  });
  test("context 比較看得到選項出現／消失／換一題", () => {
    const base = { push: false, search: [] };
    expect(sameToolbarContext({ ...base, choices: yn("A?") }, { ...base, choices: yn("A?") })).toBe(true);
    expect(sameToolbarContext({ ...base, choices: yn("A?") }, { ...base, choices: null })).toBe(false);
    expect(sameToolbarContext({ ...base, choices: yn("A?") }, { ...base, choices: yn("B?") })).toBe(false);
  });
});

test("sameToolbarContext：內容相同就相同（不必每次 settle 重 render）", () => {
  expect(sameToolbarContext({ push: true, search: ["a"] }, { push: true, search: ["a"] })).toBe(true);
  expect(sameToolbarContext({ push: true, search: [] }, { push: false, search: [] })).toBe(false);
  expect(sameToolbarContext({ push: false, search: ["a"] }, { push: false, search: ["a", "b"] })).toBe(false);
  const bar = (title) => ({ kind: "list", title, subtitle: "", newMail: false });
  expect(
    sameToolbarContext({ push: false, search: [], appBar: bar("A") }, { push: false, search: [], appBar: bar("A") })
  ).toBe(true);
  // 只有標題變（換看板）也要通知，否則 App Bar 停在上一個看板。
  expect(
    sameToolbarContext({ push: false, search: [], appBar: bar("A") }, { push: false, search: [], appBar: bar("B") })
  ).toBe(false);
});
