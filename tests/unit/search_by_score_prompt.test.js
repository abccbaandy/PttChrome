// 新留言系統（read.c#ask_score_predicate）的 Z 搜尋：提示分「留言數」「推噓數」兩種，V 切成推噓數
// （輸入欄裡的單鍵，score_search_peek ⇒ 當場重問）。搜尋彈窗的「推文數」：正數照 PTT 當下問的那一種送
// （沒開評分的板問留言數，那裡新文章的推噓數恆為 0），負數才先切到推噓數（留言數的欄位不收「-」，-10 會變成 10）。
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { buildSearchSteps, isSearchPromptFrame, submitSearch } from "../../src/js/article_search";
import { CommandQueue } from "../../src/js/command_queue";
import { ListSession } from "../../src/js/list_session";

loadBig5Tables();

const HINT = " [C留言數 V推噓數]: ";
const BY_COMMENTS = "搜尋留言數高於多少的文章" + HINT;
const BY_SCORE = "搜尋推噓數高於多少 (<0則低於) 的文章" + HINT;
const MORE_COMMENTS = "增加條件 留言數" + HINT;
const MORE_SCORE = "增加條件 推噓數" + HINT;
const OLD = "搜尋推文數高於多少 (<0則搜噓文數) 的文章: ";

const frame = (last, curY = 23) => {
  const rowTexts = Array(24).fill("");
  rowTexts[23] = last;
  return { rowTexts, rows: 24, curX: 0, curY };
};
const LIST = frame(" 文章選讀  (y)回應(X)留言(^X)轉錄 ", 5);

// 要素缺一就不認：parse_failure_degrade.test.js。
describe("提示指紋", () => {
  test.each([OLD, "增加條件 推文數: ", BY_COMMENTS, BY_SCORE, MORE_COMMENTS, MORE_SCORE])("%s ⇒ 認得", (p) => {
    expect(isSearchPromptFrame("push", frame(p))).toBe(true);
    expect(isSearchPromptFrame("title", frame(p))).toBe(false);
  });
});

function nativeCore() {
  const sent = [];
  let screen = LIST;
  const queue = new CommandQueue({ send: (d) => sent.push(d), setTimeout: () => 0, clearTimeout: () => {} });
  const core = {
    commandQueue: queue,
    activeListSession: () => null,
    buf: { rows: 24, cols: 80, cur_x: 0, get cur_y() { return screen.curY; }, getRowText: (r) => screen.rowTexts[r] },
  };
  const settle = (f) => {
    screen = f;
    queue.onSettle(null, f);
  };
  return { core, queue, sent, settle };
}

describe("送出", () => {
  test.each([
    [BY_COMMENTS, BY_SCORE],
    [MORE_COMMENTS, MORE_SCORE],
  ])("問的是留言數（%s）⇒ 送 V，畫面換成推噓數才送數字", (asked, switched) => {
    const { core, sent, settle } = nativeCore();
    const onDone = vi.fn();
    expect(submitSearch(core, "push", "-10", { onDone })).toBe(true);
    settle(frame(asked));
    expect(sent).toEqual(["Z\f", "V\f"]);
    settle(frame(asked)); // 還沒換過來
    expect(sent).toHaveLength(2);
    expect(core.searchInFlight).toBe(true);
    settle(frame(switched));
    expect(sent).toEqual(["Z\f", "V\f", "-10\r"]);
    settle(LIST);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(core.searchInFlight).toBe(false);
  });

  test.each([BY_COMMENTS, MORE_COMMENTS, BY_SCORE, MORE_SCORE, OLD])("正數：%s ⇒ 照 PTT 問的直接送數字", (asked) => {
    const { core, sent, settle } = nativeCore();
    submitSearch(core, "push", "10");
    settle(frame(asked));
    expect(sent).toEqual(["Z\f", "10\r"]);
  });

  test.each([BY_SCORE, MORE_SCORE, OLD])("負數：%s 本來就收 ⇒ 不切", (asked) => {
    const { core, sent, settle } = nativeCore();
    submitSearch(core, "push", "-10");
    settle(frame(asked));
    expect(sent).toEqual(["Z\f", "-10\r"]);
  });

  test("換不過來 ⇒ 數字不送，用 ^C 收掉輸入欄並回報失敗", () => {
    const { core, queue, sent, settle } = nativeCore();
    const onFail = vi.fn();
    submitSearch(core, "push", "-10", { onFail });
    settle(frame(BY_COMMENTS));
    queue._timedOut(queue._inFlight);
    settle(frame(BY_COMMENTS));
    expect(sent).toEqual(["Z\f", "V\f", "\f", "\x03\f"]);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(core.searchInFlight).toBe(false);
    settle(LIST);
    expect(queue.idle).toBe(true);
    expect(sent).toHaveLength(4);
  });

  test("PTT 沒有回應 ⇒ 看當下畫面，輸入欄還在一樣收掉", () => {
    const { core, queue, sent, settle } = nativeCore();
    submitSearch(core, "push", "-10");
    settle(frame(BY_COMMENTS));
    queue._timedOut(queue._inFlight);
    queue._timedOut(queue._inFlight);
    expect(sent).toEqual(["Z\f", "V\f", "\f", "\x03\f"]);
  });

  test("輸入欄已經不在了 ⇒ 不送 ^C（列表上是清掉標記）", () => {
    const { core, queue, sent, settle } = nativeCore();
    submitSearch(core, "push", "-10");
    settle(frame(BY_COMMENTS));
    queue._timedOut(queue._inFlight);
    settle(LIST);
    expect(sent).toEqual(["Z\f", "V\f", "\f"]);
  });

  // 列表好讀接管中：失敗時 session 會切原生並 flush 佇列，^C 必須在那之前就上線。
  test("列表好讀：同一條序列，換不過來時 ^C 照樣送得出去", () => {
    const { core, queue, sent, settle } = nativeCore();
    const session = {
      state: "functionMode",
      _renderMode: "frozen",
      _queue: queue,
      _armFrozenWatchdog() {},
      _enterFunctionMode() {
        this._renderMode = "native";
        queue.flush();
      },
      _enqueuePassthroughStep: ListSession.prototype._enqueuePassthroughStep,
    };
    core.activeListSession = () => ({
      state: "active",
      _beginPassthroughBytes: (steps) => session._enqueuePassthroughStep(steps, 0, () => {}),
    });
    submitSearch(core, "push", "-10");
    settle(frame(BY_COMMENTS));
    queue._timedOut(queue._inFlight);
    settle(frame(BY_COMMENTS));
    expect(sent).toEqual(["Z\f", "V\f", "\f", "\x03\f"]);
    expect(queue.idle).toBe(true);
    expect(session._renderMode).toBe("native");
  });

  test("別種搜尋沒有這一步", () => {
    expect(buildSearchSteps("title", "abc").map((s) => s.kind)).toEqual(["search-open", "search-submit"]);
  });
});
