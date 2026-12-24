// 測試站「走遍每個畫面」的判準（tests/e2e/helpers/walk_rules.js）。
import rules from "../e2e/helpers/walk_rules";
const { judgeClick, defaultYes } = rules;

const click = (o) => judgeClick({ cursor: "auto", link: null, question: null, sent: "", reacted: false, ...o });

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
});

test("PTT 在問的時候：可以取消，不可以替使用者回答", () => {
  const ask = (question, sent) => click({ cursor: "pointer", question, sent });
  expect(ask("請輸入看板名稱：", "\x03")).toBeNull();
  expect(ask("確定刪除嗎(y/N)?[N]", "\x03")).toBeNull();
  expect(ask("確定刪除嗎(y/N)?[N]", "\r")).toContain("替你回答");
  expect(ask("確定刪除嗎(y/N)?[N]", "y")).toContain("替你回答");
  expect(ask("收入看板文摘?(Y/n)", "\x03")).toContain("照預設做");
  // 點功能鍵本來就是在回答。
  expect(click({ link: "(Y)", question: "確定嗎(y/N)?", sent: "y" })).toBeNull();
});

test("預設答案：方括號、圓括號裡大寫的那個", () => {
  expect(["(y/N)?[N]", "[Y/n]: ", "(Y/n)", "[y/n]", "標題："].map(defaultYes)).toEqual([false, true, true, false, false]);
});
