// 手機頂部 App Bar 的標題決策（src/js/mobile_app_bar.js）。docs/mobile.md「App Bar」。
import { appBarFromFacts, listSubtitle, sameAppBar, EMPTY_APP_BAR, NEW_MAIL_MARK, articleDetail } from "../../src/js/mobile_app_bar";
import { articleBarText } from "../../src/js/app_bar_article_header";
import { articleBylineFromScreen } from "../../src/js/comment_parse";
import { parseHeaderTitle } from "../../src/js/screen_titles";
import { OWNER_ARTICLE_LIST } from "../../src/js/list_render_owner";
import { boardListContextKind } from "../../src/js/board_list_parse";

const ROWS = 24;
const frame = (rows, extra) => {
  const rowTexts = Array.from({ length: ROWS }, () => "");
  Object.entries(rows).forEach(([i, t]) => (rowTexts[i] = t));
  return { rowTexts, rows: ROWS, curX: 0, curY: 5, inputField: false, listOwner: null, ...extra };
};

const LIST_ROW0 = "【板主:someone】      閒聊 天南地北          看板《Test》";
const LIST_FOOT = " 文章選讀  (y)回應(X)推文(^X)轉錄 ";
const MENU_ROW0 = "【主功能表】               批踢踢實業坊               看板《SYSOP》";
const READ_ROW = "  瀏覽 第 1/2 頁 ( 45%)  目前顯示: 第 1~23 行  (y)回應(X%)推文(h)說明(←)離開 ";

describe("appBarFromFacts：編輯器（P57）", () => {
  const EDITOR_ROW = "  編輯文章  (^Z/F1)說明 (^P/^G)插入符號/範本 (^X/^Q)離開║插入│aipr│    1:   1";
  test("pageState 6＋editorTitle ⇒ kind editor（元件寫「編輯文章」）", () => {
    expect(appBarFromFacts(frame({ 23: EDITOR_ROW }), { pageState: 6, editorTitle: true }).kind).toBe("editor");
  });
  test("開關關掉 ⇒ 照舊沿用上一個", () => {
    const prev = { kind: "list", title: "Test", subtitle: "", newMail: false };
    expect(appBarFromFacts(frame({ 23: EDITOR_ROW }), { pageState: 6, prev })).toBe(prev);
  });
});

describe("parseHeaderTitle", () => {
  test("col 0 的【X】取 X（去空白）", () => {
    expect(parseHeaderTitle(MENU_ROW0)).toBe("主功能表");
    expect(parseHeaderTitle("【 個人設定 】  批踢踢")).toBe("個人設定");
  });
  test("不在 col 0、沒有【】、空【】 ⇒ null（內文到處都有【】）", () => {
    expect(parseHeaderTitle(" 【主功能表】")).toBeNull();
    expect(parseHeaderTitle("主功能表")).toBeNull();
    expect(parseHeaderTitle("【】")).toBeNull();
    expect(parseHeaderTitle("")).toBeNull();
  });
});

describe("appBarFromFacts", () => {
  test("文章（pageState 3）：標題＝檔頭標題，副標＝看板", () => {
    expect(
      appBarFromFacts(frame({ 23: READ_ROW }), { pageState: 3, articleTitle: "[問卦] 有沒有", articleBoard: "Gossiping" })
    ).toEqual({ kind: "article", title: "[問卦] 有沒有", subtitle: "Gossiping", newMail: false, detail: "Gossiping" });
  });

  // P58：捲過檔頭後的副標＝作者 · 看板 · 時間（缺的省略）。
  test("文章：detail＝作者 · 看板 · 時間", () => {
    const o = { pageState: 3, articleTitle: "T", articleBoard: "ask", articleByline: { author: "Jason050117", time: "08/12 00:19" } };
    expect(appBarFromFacts(frame({ 23: READ_ROW }), o).detail).toBe("Jason050117 · ask · 08/12 00:19");
    expect(articleDetail({ author: "a", time: null }, null)).toBe("a");
    expect(articleDetail(null, "ask")).toBe("ask");
  });

  test("文章列表：標題＝看板名（【板主:x】必須先被當成列表，不是選單）", () => {
    expect(appBarFromFacts(frame({ 0: LIST_ROW0, 23: LIST_FOOT }), { pageState: 2 })).toEqual({
      kind: "list", title: "Test", subtitle: "閒聊 天南地北", newMail: false, detail: "",
    });
  });

  // 列表底列換成 prompt（推文的「您覺得這篇文章 1.值得推薦…」、推文輸入列、搜尋…）時 footer 認不出，
  // 但 row 0 還是 bbs.c#readtitle 的【板主:x】⇒ 不可當成子選單把標題換成「板主:x」。
  test("文章列表底列換成 prompt：仍是列表（不變成「板主:x」選單）", () => {
    const prompt = "您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ";
    const prev = { kind: "list", title: "Test", subtitle: "", newMail: false, detail: "" };
    expect(appBarFromFacts(frame({ 0: LIST_ROW0, 23: prompt }), { pageState: 2, prev })).toMatchObject({
      kind: "list", title: "Test",
    });
    const longRow0 = "【板主:someone】      [LoL] 世界大賽主題曲 Know My Name 很長很長很長";
    // 《板名》被省略、上一個也不是列表（主功能表直接進板就按推文）：標題留空，不寫「板主:x」。
    const menuPrev = { kind: "menu", title: "主功能表", subtitle: "", newMail: false, detail: "" };
    expect(appBarFromFacts(frame({ 0: longRow0, 23: prompt }), { pageState: 2, prev: menuPrev })).toMatchObject({
      kind: "list", title: "",
    });
    expect(appBarFromFacts(frame({ 0: "【徵求中】   沒有板主的板   看板《Test2》", 23: prompt }), { pageState: 2 })).toMatchObject({
      kind: "list", title: "Test2",
    });
  });

  // 列表 → 列表換板（`s`、AID／deep link）：新板描述太長，vtuikit.c#vs_draw_header 在 szmid+szright>w 時把
  // 右段「看板《X》」整段丟掉（右段只取決於這一板的描述／新信件中段，與前一板無關）。上一幀是別的板，
  // 沿用它的板名就是在新板上掛錯板名 ⇒ 認不出板名時標題留空（降級），不拿 prev。
  test("換到《板名》被省略的板：不沿用前一板的板名", () => {
    const prev = { kind: "list", title: "C_Chat", subtitle: "", newMail: false, detail: "" };
    const longRow0 = "【板主:abc】     [LoL] 世界大賽主題曲 Know My Name 超長描述超長描述超長描述";
    const facts = { rowTexts: [longRow0, "", "", "", "文章選讀  (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面"], rows: 5, listOwner: null };
    expect(boardListContextKind(facts)).toBe("article-list");
    expect(appBarFromFacts(facts, { pageState: 2, prev })).toMatchObject({ kind: "list", title: "" });
    // 底列換成 prompt（footer 認不出，靠【板主:x】認列表）也一樣。
    const prompt = "您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? ";
    expect(appBarFromFacts(frame({ 0: longRow0, 23: prompt }), { pageState: 2, prev })).toMatchObject({ kind: "list", title: "" });
  });

  test("列表好讀 session 持有、row 0 認不出（過渡幀）：沿用上一個列表標題，不閃", () => {
    const prev = { kind: "list", title: "Test", subtitle: "", newMail: false, detail: "" };
    expect(appBarFromFacts(frame({}, { listOwner: OWNER_ARTICLE_LIST }), { pageState: 2, prev })).toMatchObject({
      kind: "list", title: "Test",
    });
  });

  test("列表好讀 session 持有時同樣是列表", () => {
    const f = frame({ 0: LIST_ROW0 }, { listOwner: OWNER_ARTICLE_LIST });
    expect(appBarFromFacts(f, { pageState: 2 })).toMatchObject({ kind: "list", title: "Test" });
  });

  test("主功能表與子選單：row 0 的【X】", () => {
    expect(appBarFromFacts(frame({ 0: MENU_ROW0 }), { pageState: 1 })).toMatchObject({ kind: "menu", title: "主功能表" });
    expect(appBarFromFacts(frame({ 0: "【個人設定】        批踢踢實業坊" }), { pageState: 1 })).toMatchObject({
      kind: "menu", title: "個人設定",
    });
  });

  test("看板列表：kind boards，標題＝row 0 的【X】", () => {
    // 形狀同 tests/unit/board_list_parse.test.js 的 brdScreen（board.c:1462 的列）。
    const rows = {
      0: "【看板列表】 批踢踢實業坊",
      1: "[←][q]回上層 [→][r]閱讀 [↑↓]選擇 [PgUp][PgDn]翻頁 [c]新文章 [/]搜尋 [h]求助",
      2: "   編號   看  板       類別   中   文   敘   述               人氣 板   主",
      23: "  選擇看板    (a)增加看板 (s)進入已知板名 (y)列出全部 (v/V)已讀/未讀",
    };
    for (let i = 0; i < 20; ++i)
      rows[3 + i] = String(i + 1).padStart(7, " ") + "  " + ("Board" + (i + 1)).padEnd(13, " ") + "綜合  ｜閒聊｜ 測試看板";
    const f = { ...frame(rows), curY: 3 };
    expect(boardListContextKind(f)).toMatch(/^brdlist/);
    expect(appBarFromFacts(f, { pageState: 1 })).toMatchObject({ kind: "boards", title: "看板列表" });
  });

  test("認不出的畫面（prompt／編輯器／過渡幀）沿用上一個，不閃爍", () => {
    const prev = { kind: "list", title: "Test", subtitle: "", newMail: false };
    expect(appBarFromFacts(frame({ 0: "請輸入看板名稱：" }), { pageState: 2, prev })).toBe(prev);
    expect(appBarFromFacts(frame({}), {})).toBe(EMPTY_APP_BAR);
    expect(appBarFromFacts(null, { prev })).toBe(prev);
  });

  test("新信件提示（menu.c#redraw_title 的中段）", () => {
    const row0 = "【主功能表】       " + NEW_MAIL_MARK + "        看板《SYSOP》";
    expect(appBarFromFacts(frame({ 0: row0 }), { pageState: 1 }).newMail).toBe(true);
  });
});

// 手機收起表頭三列後，人氣（第 2 列右端）與看板中文標題（第 0 列中段）只剩 App Bar 副標看得到。
describe("文章列表副標：人氣 N · 看板中文標題", () => {
  const HEAD = "   編號    日 期 作  者       文  章  標  題                        ";
  const ROW0 = "【板主:daniel0527/arrenwu/mot..】[希洽] 8/11 寶鐘瑪琳7周年3DLive 看板《C_Chat》 ";
  const ROW2 = HEAD + "人氣:1945   ";
  const sub = (row0, row2, extra) =>
    appBarFromFacts(frame({ 0: row0, 2: row2, 23: LIST_FOOT }, extra), { pageState: 2 });

  test("兩段都有：人氣在前", () => {
    expect(sub(ROW0, ROW2)).toEqual({
      kind: "list", title: "C_Chat", subtitle: "人氣 1945 · [希洽] 8/11 寶鐘瑪琳7周年3DLive", newMail: false, detail: "",
    });
  });
  test("搜尋結果（系列《》）、舊文摘（文摘《》）、沒有板主：右段都不混進標題", () => {
    expect(sub(ROW0.replace("看板", "系列"), ROW2).subtitle).toBe("人氣 1945 · [希洽] 8/11 寶鐘瑪琳7周年3DLive");
    expect(sub(ROW0.replace("看板", "文摘"), ROW2).subtitle).toBe("人氣 1945 · [希洽] 8/11 寶鐘瑪琳7周年3DLive");
    expect(sub("【徵求中】   沒有板主的板   看板《Test2》", ROW2).subtitle).toBe("人氣 1945 · 沒有板主的板");
  });
  test("列表好讀 session 持有（底列不是列表 footer）也有", () => {
    const f = frame({ 0: ROW0, 2: ROW2 }, { listOwner: OWNER_ARTICLE_LIST });
    expect(appBarFromFacts(f, { pageState: 2 }).subtitle).toBe("人氣 1945 · [希洽] 8/11 寶鐘瑪琳7周年3DLive");
  });
  // vs_draw_header：中段放不下 ⇒ 截斷（沒有刪節號）、右段「看板《X》」整段丟掉。
  test("標題被 server 截斷、《板名》被省略：畫截斷後的標題", () => {
    const cut = "【板主:abc】     [LoL] 世界大賽主題曲 Know My Name 超長描述超長描述超長";
    expect(sub(cut, ROW2)).toMatchObject({ title: "", subtitle: "人氣 1945 · [LoL] 世界大賽主題曲 Know My Name 超長描述超長描述超長" });
  });
  test("標題自己有《》：只切右段", () => {
    expect(sub("【板主:a】 熊貓《必勝客送你吃》 看板《Lifeismoney》 ", ROW2).subtitle).toBe("人氣 1945 · 熊貓《必勝客送你吃》");
  });
  test("缺人氣（冷靜中的 [靜]、表頭列被蓋掉）：只畫標題", () => {
    for (const r of [HEAD + "[靜] ", HEAD, "", "標題含 人氣:99"])
      expect(sub(ROW0, r).subtitle).toBe("[希洽] 8/11 寶鐘瑪琳7周年3DLive");
  });
  test("缺標題（沒寫描述；中段是新信件／投票／註冊單提示）：只畫人氣", () => {
    for (const mid of ["", NEW_MAIL_MARK, "本看板投票中,請按 V 投票", "本看板投票中,請按", "超過 120 篇未審核"])
      expect(sub("【板主:a】    " + mid + "    看板《Test》 ", ROW2).subtitle).toBe("人氣 1945");
    expect(sub("【板主:a】  " + NEW_MAIL_MARK + "  看板《Test》", ROW2).newMail).toBe(true);
  });
  test("兩段都認不出：沒有副標", () => {
    expect(sub("【板主:a】    看板《Test》 ", HEAD).subtitle).toBe("");
    expect(listSubtitle([])).toBe("");
  });
  test("列表好讀的過渡幀（row 0 認不出）：標題與副標一起沿用，不閃", () => {
    const prev = sub(ROW0, ROW2);
    expect(appBarFromFacts(frame({}, { listOwner: OWNER_ARTICLE_LIST }), { pageState: 2, prev })).toEqual(prev);
  });
  test("看板列表、選單沒有副標", () => {
    expect(appBarFromFacts(frame({ 0: MENU_ROW0, 2: ROW2 }), { pageState: 1 }).subtitle).toBe("");
  });
});

test("sameAppBar 比全部欄位", () => {
  const a = { kind: "menu", title: "主功能表", subtitle: "", newMail: false };
  expect(sameAppBar(a, { ...a })).toBe(true);
  expect(sameAppBar(a, { ...a, newMail: true })).toBe(false);
  expect(sameAppBar(a, { ...a, title: "個人設定" })).toBe(false);
});

describe("articleBylineFromScreen（P58）", () => {
  test("檔頭：作者保留大小寫、時間轉成 MM/DD HH:MM", () => {
    expect(
      articleBylineFromScreen(" 作者  Jason050117 (暱稱)                                 看板  ask", " 時間  Wed Aug 12 00:19:48 2026")
    ).toEqual({ author: "Jason050117", time: "08/12 00:19" });
  });
  test("純文字模式（冒號）也吃；時間認不出 ⇒ time null", () => {
    expect(articleBylineFromScreen("作者: someuser (x) 看板: Test", "時間: Sun Feb  1 09:05:00 2026")).toEqual({
      author: "someuser",
      time: "02/01 09:05",
    });
    expect(articleBylineFromScreen("作者  a (b) 看板  X", "轉信  something")).toEqual({ author: "a", time: null });
  });
  test("不是檔頭 ⇒ null", () => {
    expect(articleBylineFromScreen("隨便一行", " 時間  Wed Aug 12 00:19:48 2026")).toBeNull();
  });
});

describe("articleBarText（P58：標題看得到只寫看板，捲出去才補作者）", () => {
  const art = { kind: "article", title: "Re: 標題", subtitle: "ask", detail: "a · ask · 08/12 00:19", newMail: false };
  test("檔頭看得到 ⇒ 只寫看板", () => {
    expect(articleBarText(art, true, true)).toEqual({ title: "ask", subtitle: "" });
  });
  test("檔頭看不到（或找不到檔頭卡片）⇒ 標題＋作者 · 看板 · 時間", () => {
    expect(articleBarText(art, false, true)).toEqual({ title: "Re: 標題", subtitle: "a · ask · 08/12 00:19" });
    expect(articleBarText(art, null, true)).toEqual({ title: "Re: 標題", subtitle: "a · ask · 08/12 00:19" });
  });
  test("開關關掉 ⇒ 照舊（標題＋看板）", () => {
    expect(articleBarText(art, true, false)).toEqual({ title: "Re: 標題", subtitle: "ask" });
  });
  test("站內信沒有看板：檔頭看得到時照舊寫標題", () => {
    expect(articleBarText({ ...art, subtitle: "", detail: "a" }, true, true)).toEqual({ title: "Re: 標題", subtitle: "" });
  });
  test("不是文章 ⇒ 不動", () => {
    expect(articleBarText({ kind: "list", title: "Test", subtitle: "" }, true, true)).toEqual({ title: "Test", subtitle: "" });
  });
});
