// @unit-env browser
// 首頁的文章連點兩下（第二下在面板收起之前）：只跳一次，「接著上次讀到的地方」照樣有。
// 第二下若被當成「正在忙、先收著」，文章開好之後會再退出、重開一次。
// 真的 RecentArticles → DeepLinkController → AidNavigation → CommandQueue，只有畫面是假的。
import { CommandQueue } from "../../src/js/command_queue";
import { AidNavigation } from "../../src/js/aid_navigation";
import { DeepLinkController } from "../../src/js/deep_link_controller";
import { RecentArticles, RECENT_ARTICLES_KEY } from "../../src/js/recent_articles";

const ENTRY = { board: "Test", aid: "1gKF7GO4", title: "t", at: 1, line: 50 };

function setup() {
  const sent = [];
  const settleFns = [];
  const queue = new CommandQueue({ send: (d) => sent.push(d) });
  const buf = {
    rows: 24,
    cols: 80,
    pageState: 1,
    startedEasyReading: false,
    isPromptPending: () => false,
    isMailListScreen: () => false,
    getRowText: (r) => (r === 0 ? "【主功能表】 (0)離開" : ""),
    addEventListener: (type, fn) => type === "screenSettled" && settleFns.push(fn),
  };
  const view = { flashListHint() {}, hideListHint() {}, hideBackButton() {}, showBackButton() {}, _articleInstanceId: 1 };
  const core = {
    connectState: 1,
    conn: { isConnected: true },
    buf,
    view,
    commandQueue: queue,
    easyReading: { _enterFunctionMode() {} },
  };
  core.aidNavigation = new AidNavigation(core, view, buf, queue);
  core.deepLinkController = new DeepLinkController(core, view, buf);
  const mem = { [RECENT_ARTICLES_KEY]: JSON.stringify({ recent: [ENTRY] }) };
  const recent = new RecentArticles(core, {
    getItem: (k) => mem[k] ?? null,
    setItem: (k, v) => {
      mem[k] = v;
    },
  });
  const settle = () => settleFns.forEach((f) => f());
  settle(); // 看到主功能表＝登入完成
  return { core, recent, sent, queue };
}

test("連點兩下同一篇 ⇒ 不收著等、不多送鍵、接著讀的設定還在", () => {
  const h = setup();
  expect(h.recent.open(ENTRY)).toBe(true);
  const sent = h.sent.slice();
  const resume = h.recent._resume;
  expect(sent.length).toBe(1);
  expect(resume.line).toBe(50);
  expect(h.recent.open(ENTRY)).toBe(true);
  expect(h.core.deepLinkController.hasPending()).toBe(false);
  expect(h.sent).toEqual(sent);
  expect(h.recent._resume).toBe(resume);
  h.queue.flush();
});

test("連點兩篇不同的 ⇒ 第二篇照舊收著，等第一篇做完再跳", () => {
  const h = setup();
  h.recent.open(ENTRY);
  expect(h.recent.open({ ...ENTRY, aid: "1gIeu-3A" })).toBe(true);
  expect(h.core.deepLinkController.hasPending()).toBe(true);
  h.queue.flush();
});
