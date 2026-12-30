// 測試站「走遍每個畫面」的判準（tests/e2e/helpers/walk_rules.js）。
import rules from "../e2e/helpers/walk_rules";
const {
  screenKey,
  repeatShare,
  judgeClick,
  defaultYes,
  waitsAnyKey,
  tapTarget,
  judgeTap,
  edgePagingTap,
  judgeButtonLayout,
  judgeCommentRows,
  stepBackKey,
  judgeKey,
  deadKeyReason,
  recognizeScreen,
} = rules;

const click = ({ sent, ...o }) =>
  judgeClick({ cursor: "auto", link: null, question: null, sends: sent ? [sent] : [], reacted: false, ...o });

test("看起來不能點的地方：不送鍵就沒事，送了就是問題", () => {
  expect(click({})).toBeNull();
  expect(click({ reacted: true })).toBeNull();
  expect(click({ sent: "\x1b[D" })).toContain("看起來不能點");
});

test("看起來能點的：送了鍵或畫面有變都算有反應，都沒有就是問題", () => {
  expect(click({ cursor: "pointer", sent: "\r" })).toBeNull();
  expect(click({ cursor: 'url("x.png") 0 6, auto', reacted: true })).toBeNull();
  expect(click({ cursor: "pointer" })).toContain("沒反應");
  expect(click({ link: "(y)回應" })).toContain("(y)回應");
  // 翻頁、頭尾的箭頭：已經在頭／尾就不會動，不算問題；反方向的還是要動。
  const arrow = (name, atEdge) => click({ cursor: `url("http://localhost:8080/src/cursor/${name}.png") 0 6, auto`, atEdge });
  expect([arrow("pageup", "top"), arrow("home", "both"), arrow("pagedown", "bottom"), arrow("end", "both")]).toEqual([null, null, null, null]);
  expect(arrow("pagedown", "top")).toContain("沒反應");
  expect(arrow("back", "both")).toContain("沒反應");
});

test("PTT 在問的時候：可以取消，不可以替使用者回答", () => {
  const ask = (question, sent) => click({ cursor: "pointer", question, sent });
  expect(ask("請輸入看板名稱：", "\x03")).toBeNull();
  expect(ask("確定刪除嗎(y/N)?[N]", "\x03")).toBeNull();
  expect(ask("確定刪除嗎(y/N)?[N]", "\r")).toContain("替你回答");
  expect(ask("確定刪除嗎(y/N)?[N]", "y")).toContain("替你回答");
  expect(ask("收入看板文摘?(Y/n)", "\x03")).toContain("照預設做");
  // 取消之後列表自己接著對帳，不是在回答。
  const then = (...sends) => click({ cursor: "pointer", question: "標題：", sends });
  expect(then("\x03", "5\r\f")).toBeNull();
  expect(then("5\r", "\x03")).toContain("替你回答");
  // 點功能鍵本來就是在回答。
  expect(click({ link: "(Y)", question: "確定嗎(y/N)?", sent: "y" })).toBeNull();
});

test("預設答案：方括號、圓括號裡大寫的那個", () => {
  expect(["(y/N)?[N]", "[Y/n]: ", "(Y/n)", "[y/n]", "標題："].map(defaultYes)).toEqual([false, true, true, false, false]);
});

test("底列在等任意一個鍵：pressanykey、vmsg 橫幅、底列指令列", () => {
  expect(waitsAnyKey("▄▄▄ 請按任意鍵繼續 ▄▄▄")).toBe(true);
  expect(waitsAnyKey(" ◆ 沒有權限              [按任意鍵繼續]")).toBe(true);
  expect(waitsAnyKey(" 快速切換  (b)文章列表 (m)信箱          (←)離開")).toBe(true);
  expect(waitsAnyKey(" 文章選讀  (y)回應(X)推文(^X)轉錄 ")).toBe(false);
});

describe("手機輕點", () => {
  const under = (o) => tapTarget({ control: null, card: null, blankCard: false, rowText: null, pager: false, question: null, ...o });
  test("看起來能點的：按鈕、卡片、原樣畫面上有編號或「(X)」的列", () => {
    expect(under({ control: "推文" })).toContain("推文");
    expect(under({ card: "[閒聊] 標題" })).toContain("卡片");
    expect(under({ rowText: "●    12 + 12/24 e2ebob  □ [測試]" })).toContain("這一列");
    expect(under({ rowText: "     (U)ser        【 個人設定區 】" })).toContain("這一列");
  });
  test("空白處：補白的卡片、內文、說明列；PTT 在問的時候下面的列表是殘影", () => {
    expect(under({ card: "沒有更多了", blankCard: true })).toBeNull();
    expect(under({ rowText: "1. 內文裡的條列", pager: true })).toBeNull();
    expect(under({ rowText: "[←]離開 [→]閱讀" })).toBeNull();
    expect(under({ rowText: "     12 + 12/24 e2ebob", question: "標題：" })).toBeNull();
    expect(under({ control: "取消", question: "標題：" })).toContain("取消");
  });

  const tap = ({ sent, ...o }) =>
    judgeTap({ target: null, question: null, anyKey: false, sends: sent ? [].concat(sent) : [], reacted: false, ...o });
  test("空白處不可以送鍵；能點的要有反應", () => {
    expect(tap({})).toBeNull();
    expect(tap({ reacted: true })).toBeNull(); // 底色移過去、推文者高亮
    expect(tap({ sent: "\x1b[D" })).toContain("輕點空白處");
    expect(tap({ target: "卡片「A」" })).toContain("沒反應");
    expect(tap({ target: "卡片「A」", sent: "\r" })).toBeNull();
    expect(tap({ target: "按鈕「更多」", reacted: true })).toBeNull();
  });
  test("在問的時候只可以取消；等任意鍵時只可以送空白", () => {
    expect(tap({ question: "標題：", sent: "\x03" })).toBeNull();
    expect(tap({ question: "標題：", sent: "\r" })).toContain("替你回答");
    expect(tap({ question: "確定嗎(Y/n)", sent: "\x03" })).toContain("照預設做");
    expect(tap({ anyKey: true, sent: [" ", "5\r\f"] })).toBeNull();
    expect(tap({ anyKey: true, sent: "\x1b[D" })).toContain("等任意鍵");
  });
});

test("手機原樣列表的邊緣只放過翻頁、跳頭尾；離開、開文章照樣是問題", () => {
  const paging = (o) => edgePagingTap({ grid: true, question: null, sends: ["\x1b[4~"], ...o });
  expect(paging({})).toBeTruthy();
  expect(paging({ sends: ["\x1b[6~"] })).toBeTruthy();
  for (const o of [{ grid: false }, { question: "標題：" }, { sends: ["\r"] }, { sends: ["\x1b[D"] }, { sends: ["\x1b[4~", "\r"] }])
    expect(paging(o)).toBeNull();
});

test("按鈕版面：超出畫面、被蓋住、疊在一起各報一筆；貼邊不算", () => {
  const view = { width: 412, height: 839 };
  const b = (label, left, right, o) => ({ label, rect: { left, right, top: 791, bottom: 839 }, hit: true, ...o });
  expect(judgeButtonLayout([b("推文", 0, 68.7), b("回文", 68.6, 137), b("更多", 343, 412.4)], view)).toEqual([]);
  expect(judgeButtonLayout([b("更多", 380, 448)], view)[0]).toContain("超出畫面");
  expect(judgeButtonLayout([b("更多", 343, 412, { hit: false })], view)[0]).toContain("蓋住");
  expect(judgeButtonLayout([b("推文", 0, 100), b("回文", 60, 160)], view)).toEqual(["「推文」跟「回文」疊在一起 40×48"]);
});

describe("逐鍵", () => {
  const press = ({ sent, ...o }) => judgeKey({ place: "list", question: null, sends: sent ? [sent] : [], reacted: false, ...o });
  test("送了東西、有反應，或文件寫明不作用的鍵都行；其餘是問題", () => {
    expect(press({ key: "ArrowDown", sent: "\x1b[B" })).toBeNull();
    expect(press({ key: "ArrowDown", reacted: true })).toBeNull();
    expect(press({ key: "ArrowDown" })).toContain("沒有反應");
    expect(press({ key: "F6" })).toBeNull();
    expect(press({ key: "F5" })).toContain("沒有反應"); // 列表上 F5 是重新整理
    expect(press({ key: "F5", place: "menu" })).toBeNull();
    expect(deadKeyReason("Tab", "article")).toContain("docs/easy-reading.md");
    expect(deadKeyReason("Tab", "menu")).toBeNull();
    // 停在頭尾：退一步再試。詢問框裡不按別的鍵。
    expect(stepBackKey("n", "list")).toBe("ArrowUp");
    expect(stepBackKey("F5", "list")).toBeNull();
    expect(stepBackKey("End", "question")).toBeNull();
  });
  test("PTT 在問的時候：方向鍵、Esc 不可以替使用者回答；Enter、字母本來就是回答", () => {
    const ask = (key, sent, question = "您確定要離開嗎(Y/N)？[N]") => press({ key, sent, question, place: "question" });
    for (const [k, b] of [["ArrowLeft", "\x1b[D"], ["Escape", "\x1b"], ["ArrowLeft", "\x1b\x1b\x1b[D"], ["Home", "\x1b[1~"], ["Tab", "\t"]])
      expect(ask(k, b)).toBeNull();
    expect(ask("Escape", "\x03")).toBeNull();
    expect(ask("Escape", "\x03", "收入看板文摘?(Y/n)")).toContain("照預設做");
    expect(ask("ArrowRight", "\r")).toContain("替你回答");
    expect(ask("End", "3\r")).toContain("替你回答");
    expect(ask("Enter", "\r")).toBeNull();
    expect(ask("q", "q")).toBeNull();
  });
});

test("看得出在哪裡：標題列、狀態列、提問、按任意鍵、寫著怎麼離開；空白的看不出來", () => {
  const at = (first, last, question = null) => recognizeScreen({ rows: [first, "", last], question });
  expect(at("【主功能表】", "[12/24 星期四]")).toBe("選單或列表");
  expect(at("【板主:e2ebob】 看板《Test》", " 文章選讀 ")).toBe("選單或列表");
  expect(at("作者 e2ebob", "  瀏覽 第 1/4 頁 ( 25%)  目前顯示: 第 01~23 行")).toBe("文章");
  expect(at("", "", "標題：")).toBe("提問");
  expect(at("", " 請按任意鍵繼續 ")).toBe("按任意鍵");
  expect(at("", " 編輯文章  (^Z/F1)說明")).toBe("編輯器");
  expect(at(" 聊天室 [main]", " 聊天大廳  (Ctrl-C)離開聊天室")).toBe("寫著怎麼離開");
  expect(at(" 偏好設定列表", " 偏好設定  (↑/↓)移動 (q/←)結束")).toBe("寫著怎麼離開");
  expect(at("", "")).toBeNull();
});

test("同一個畫面：游標停在哪一列、讀過沒有不算；PTT 在問、列表換人畫、內容不同就不是", () => {
  const s = { ps: 2, question: null, rows: ["看板《Test》", ">   3 + 12/30 e2ebob", "    4 + 12/30 e2ebob"] };
  const key = screenKey(s, "buffer");
  expect(screenKey({ ...s, rows: ["看板《Test》", "    3 + 12/30 e2ebob", "●   4   12/30 e2ebob"] }, "buffer")).toBe(key); // 讀過了
  expect(screenKey({ ...s, question: "確定刪除" }, "buffer")).not.toBe(key);
  expect(screenKey(s, "native")).not.toBe(key);
  expect(screenKey({ ...s, rows: ["看板《Test》", ">   3 + 12/30 e2ebob", ""] }, "buffer")).not.toBe(key);
});

test("同一個畫面再走到：輪著點，走幾次就把每一種、每一列都輪到", () => {
  const got = [1, 2, 3, 4, 5, 6].map((n) => repeatShare(n, 3, 6));
  expect(got.map((g) => g.kind)).toEqual([0, 1, 2, 0, 1, 2]);
  expect(got.map((g) => g.row)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(repeatShare(2, 0, 6).kind).toBe(0); // 上一次沒有東西可以點
});

test("留言區的列：樓號一號接一號、續行跟著上一則、不疊在一起、不超出畫面", () => {
  const view = { width: 400, height: 800 };
  const row = (floor, top, o) => ({ floor, pusher: "amy", cont: false, text: "字", rect: { left: 0, right: 400, top, bottom: top + 20 }, ...o });
  const ok = [row(5, 0), row(5, 20, { cont: true }), row(6, 40, { pusher: "bob" })];
  expect(judgeCommentRows(ok, view)).toEqual([]);
  expect(judgeCommentRows([row(5, 0), row(7, 20)], view)[0]).toContain("後面接的是 #7");
  // 篩選、黑名單藏了幾則 ⇒ 跳號是對的。
  expect(judgeCommentRows([row(5, 0), row(7, 20)], view, { whole: false })).toEqual([]);
  expect(judgeCommentRows([row(5, 0), row(5, 20, { cont: true, pusher: "bob" })], view)[0]).toContain("不是上一則");
  expect(judgeCommentRows([row(5, 0), row(6, 12)], view)[0]).toContain("疊到上一列");
  // 接成一段的列排在同一行，方框會重疊；跑到上一列上面才是問題。
  expect(judgeCommentRows([row(5, 20), row(5, 32, { cont: true, joined: true })], view)).toEqual([]);
  expect(judgeCommentRows([row(5, 20), row(5, 8, { cont: true, joined: true })], view)[0]).toContain("疊到上一列");
  expect(judgeCommentRows([{ ...row(5, 0), rect: { left: 0, right: 420, top: 0, bottom: 20 } }], view)[0]).toContain("超出畫面");
});
