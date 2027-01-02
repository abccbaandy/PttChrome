// 修改留言的送鍵流程：假的 PTT 照 upstream 的順序換畫面，看送了什麼、停在哪裡。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommentEditSession } from "../../src/js/comment_edit_session";
import { i18n } from "../../src/js/i18n";

const HEAD = "  樓 層 | 作  者     | 內  容";
const FOOT = " 我的留言  (Enter)修改 (d)刪除 (PgUp)上頁 (PgDn)下頁          (←)離開 (h)說明";
const PAGER = "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開 ";
const AREA = "請編輯留言內容 (Enter換行, ^Y刪行, ^X送出, ^C取消)";
const blank = () => Array.from({ length: 24 }, () => "");
const at = (rows, last) => Object.assign(blank(), rows, { 23: last });

// 游標在哪一則、文字區裡的字：假 PTT 的狀態。
function makePtt(opts = {}) {
  const ptt = { screen: "article", cur: 0, text: "", sent: [], saved: null, listAuthor: "e2ebob", ...opts };
  const mine = [
    [8, "回覆"],
    [29, "路過"],
    [31, "<已刪除>"],
  ];
  ptt.rows = () => {
    switch (ptt.screen) {
      case "article":
        return at({ 0: " 作者  e2ebob (鮑伯)", 1: " 標題  [測試] 留言區" }, PAGER);
      case "own":
        return at({}, "編輯: [1] 文章內文 [2] 我的留言 [q] 取消: ");
      case "list":
        return at(
          Object.assign({ 1: HEAD }, ...mine.map(([f, t], i) => ({ [2 + i]: `${i === ptt.cur ? ">" : " "} ${String(f).padStart(6)} e2ealice     ${t}` }))),
          FOOT,
        );
      case "editor":
        return at({ 0: "作者: e2ebob (鮑伯) 看板: Test" }, " 編輯文章  (^Z/F1)說明 (^P/^G)插入符號/範本 (^X/^Q)離開    ║插入│aipr║  1:  1");
      case "abandon":
        return at({}, " ◆ 結束但不儲存 [y/N]?                                  [按任意鍵繼續]");
      case "line":
        return at({ 22: "請編輯留言內容 (Tab/Ctrl-I 改為多行)" }, "  " + ptt.text);
      case "area":
        return at({ 19: AREA }, " 修改留言 1/15 ");
      case "confirm":
        return at({ 19: AREA }, "確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: ");
      case "giveUp":
        return at({ 19: AREA }, "確定要放棄嗎？[y/N]: ");
      case "del":
        return at({ 1: HEAD }, "確定要刪除此留言嗎？[y/N] ");
      case "notice":
        return at({}, ` ◆ ${ptt.notice}            [按任意鍵繼續]`);
      default:
        return at({ 0: "【板主:sysop】 測試", 5: `●    2 +  12/28 ${ptt.listAuthor.padEnd(12)} □ [測試] 留言區` }, " 文章列表  (^P)發表");
    }
  };
  ptt.press = (keys) => {
    ptt.sent.push(keys);
    const s = ptt.screen;
    if (s === "article" && keys === "E" && !ptt.dead) ptt.screen = ptt.own ? "own" : ptt.noneLeft ? "editor" : "list";
    else if (s === "editor") ptt.screen = keys === "\x11" ? "abandon" : "editor";
    else if (s === "abandon") ptt.screen = keys === "y" ? "articles" : "editor";
    else if (s === "own") ptt.screen = keys === "2\r" ? "list" : "articles";
    else if (s === "list" && keys === "\x1b[D") ptt.screen = "articles";
    else if (s === "list" && keys.startsWith("\x1b[B")) ptt.cur += keys.length / 3;
    else if (s === "list" && keys === "d") ptt.screen = "del";
    else if (s === "del") {
      ptt.screen = keys === "y\r" ? "notice" : "list";
      if (keys === "y\r") ptt.deleted = mine[ptt.cur][0];
    } else if (s === "list" && keys === "\r") {
      ptt.text = mine[ptt.cur][1];
      ptt.screen = "line";
    } else if (s === "line" && keys === "\t") ptt.screen = "area";
    else if (s === "area" && keys === "\x18") ptt.screen = "confirm";
    else if (s === "area" && keys === "\x03") ptt.screen = "giveUp";
    else if (s === "area") ptt.text = ptt.eat ? "少字" : ptt.typed;
    else if (s === "confirm" && keys === "y\r") {
      ptt.screen = ptt.silent ? "confirm" : "notice";
      ptt.saved = ptt.text;
    } else if (s === "giveUp") ptt.screen = "list";
    else if (s === "notice") ptt.screen = "list";
    else if (s === "articles" && keys === "\r") ptt.screen = "article";
  };
  return ptt;
}

function setup(opts) {
  const ptt = makePtt({ notice: "留言已修改。", ...opts });
  const buf = {
    rows: 24,
    cols: 80,
    get pageState() {
      return ptt.screen === "article" ? 3 : 1;
    },
    get lines() {
      // 只給文字區用：第 20 列是內容、第 21 列是空的 '_'。
      const cell = (ch, rev) => ({ ch, getFg: () => (rev ? 0 : 7), getBg: () => (rev ? 7 : 0) });
      const row = (t) => {
        const out = [cell(" "), cell(" ")];
        for (const c of t) {
          out.push(cell(c, true));
          if (c > "\x7f") out.push(cell("", true));
        }
        if (t || opts?.blankLast) out.push(cell(" "));
        while (out.length < 63) out.push(cell("_"));
        while (out.length < 80) out.push(cell(" "));
        return out;
      };
      return Array.from({ length: 24 }, (_, y) => row(y === 20 && ptt.screen === "area" ? ptt.text : ""));
    },
    isEditorTypingNow: () => ptt.screen === "editor",
    getRowText(y, a, b) {
      if (ptt.screen === "area" && y === 20) return buf.lines[y].slice(a, b).map((c) => c.ch).join("");
      return ptt.rows()[y];
    },
  };
  const queue = {
    pending: null,
    enqueue(cmd) {
      if (opts?.dropAt && opts.dropAt(ptt, cmd.keys)) return s.onDisconnect();
      ptt.press(cmd.keys);
      const facts = { rows: 24, rowTexts: ptt.rows(), curY: 5, kind: ptt.screen === "articles" ? "clean-list" : ptt.screen === "article" ? "article" : "unknown" };
      const r = cmd.expect(null, facts);
      if (r) cmd.onDone(r);
      else if (opts?.hold) queue.pending = cmd;
      else cmd.onFail("timeout", facts);
    },
    flushKind: vi.fn(),
  };
  const view = { flashListHint: vi.fn() };
  const core = { buf, view, isConnected: () => true, easyReading: { _enterFunctionMode: vi.fn(), onWireIdle: vi.fn() } };
  const s = new CommentEditSession(core, view, buf, queue);
  const states = [];
  s.onChange = (x) => states.push(x && x.phase);
  return { s, ptt, view, core, states };
}
const send = (t, text) => {
  t.ptt.typed = text;
  t.s.send(text);
};

describe("修改、刪除自己的留言", () => {
  let t;
  beforeEach(() => {
    t = setup();
  });

  it("走到那一則、讀回原文；送出後回到同一篇", () => {
    expect(t.s.open({ floor: 29, userid: "e2ealice" })).toBe(true);
    expect(t.s.state).toMatchObject({ phase: "editing", text: "路過", floor: 29 });
    expect(t.s.active).toBe(true);
    send(t, "abc");
    expect(t.ptt.sent).toEqual(["E", "\x1b[B", "\r", "\t", "\x1b[5~\x19\x19abc", "\x18", "y\r", " ", "\x1b[D", "\r"]);
    expect(t.ptt.saved).toBe("abc");
    expect(t.s.state).toBeNull();
    expect(t.s.active).toBe(false);
    expect(t.view.flashListHint).toHaveBeenCalledWith("留言已修改。", 5000);
    expect(t.core.easyReading.onWireIdle).toHaveBeenCalled();
  });

  it("openOrHint：開得起來就開；忙碌時只說原因、不送鍵", () => {
    t.s.openOrHint({ floor: 29, userid: "e2ealice" });
    expect(t.s.state.phase).toBe("editing");
    const n = t.ptt.sent.length;
    t.s.openOrHint({ floor: 8, userid: "e2ealice" });
    expect(t.ptt.sent).toHaveLength(n);
    expect(t.view.flashListHint).toHaveBeenCalledWith(i18n("longPushError_busy"), 5000);
  });

  it("自己的文章先選「我的留言」", () => {
    t = setup({ own: true });
    t.s.open({ floor: 8, userid: "e2ealice" });
    expect(t.ptt.sent.slice(0, 3)).toEqual(["E", "2\r", "\r"]);
    expect(t.s.state.phase).toBe("editing");
  });

  it("取消、或沒改就按送出：放棄、退回文章，沒有存", () => {
    for (const end of [() => t.s.cancel(), () => t.s.send("路過 ")]) {
      t = setup();
      t.s.open({ floor: 29, userid: "e2ealice" });
      end();
      expect(t.ptt.sent.slice(4)).toEqual(["\x03", "y\r", "\x1b[D", "\r"]);
      expect(t.ptt.saved).toBeNull();
      expect(t.s.state).toBeNull();
      expect(t.ptt.screen).toBe("article");
    }
  });

  it("打進去的跟使用者寫的不一樣：不送出，字留在錯誤框", () => {
    t = setup({ eat: true });
    t.s.open({ floor: 29, userid: "e2ealice" });
    send(t, "abcdef");
    expect(t.ptt.saved).toBeNull();
    expect(t.ptt.sent).not.toContain("\x18");
    expect(t.s.state).toMatchObject({ phase: "error", text: "abcdef" });
    expect(t.ptt.screen).toBe("article");
    t.s.cancel();
    expect(t.s.state).toBeNull();
  });

  it("PTT 說不行：原話顯示，字留著", () => {
    t = setup({ notice: "留言已被修改、刪除或移除，請重新進入。" });
    t.s.open({ floor: 29, userid: "e2ealice" });
    send(t, "abc");
    expect(t.s.state).toMatchObject({ phase: "error", fromPtt: true, text: "abc", message: "留言已被修改、刪除或移除，請重新進入。" });
  });

  it("送出後沒有回答：說不確定，不再送一次", () => {
    t = setup({ silent: true });
    t.s.open({ floor: 29, userid: "e2ealice" });
    send(t, "abc");
    expect(t.ptt.sent.filter((k) => k === "y\r")).toHaveLength(1);
    expect(t.s.state).toMatchObject({ phase: "error", text: "abc" });
    expect(t.s.state.message).toBe(i18n("commentEdit_errUnsure"));
  });

  it("找不到那一樓：退回文章，不打開別則", () => {
    t.s.open({ floor: 15, userid: "e2ealice" });
    expect(t.ptt.sent).toEqual(["E", "\x1b[D", "\r"]);
    expect(t.s.state.phase).toBe("error");
  });

  it("E 沒反應：請文章重畫一次就收工", () => {
    t = setup({ dead: true });
    t.s.open({ floor: 8, userid: "e2ealice" });
    expect(t.ptt.sent).toEqual(["E", "\f"]);
    expect(t.s.state.phase).toBe("error");
    expect(t.s.active).toBe(false);
  });

  it("列表游標換成別篇：停在列表，不開別人的文章", () => {
    t = setup({ listAuthor: "e2ecarol" });
    t.s.open({ floor: 8, userid: "e2ealice" });
    t.s.cancel();
    expect(t.ptt.screen).toBe("articles");
    expect(t.s.active).toBe(false);
  });

  it("改到一半斷線：放掉線路，字留在錯誤框", () => {
    t.s.open({ floor: 29, userid: "e2ealice" });
    t.s.onDisconnect();
    expect(t.s.active).toBe(false);
    expect(t.s.state).toMatchObject({ phase: "error", text: "路過" });
  });

  it("已經改好了、退回文章的路上才斷線：說改好了，不說「沒有改」", () => {
    t = setup({ dropAt: (ptt, keys) => ptt.screen === "notice" && keys === " " });
    t.s.open({ floor: 29, userid: "e2ealice" });
    send(t, "abc");
    expect(t.ptt.saved).toBe("abc");
    expect(t.s.active).toBe(false);
    expect(t.s.state).toBeNull();
    expect(t.view.flashListHint).toHaveBeenCalledWith("留言已修改。", 5000);
  });

  it("送出的鍵已經按了、還沒回答就斷線：說不確定", () => {
    t = setup({ dropAt: (ptt, keys) => ptt.screen === "confirm" && keys === "y\r" });
    t.s.open({ floor: 29, userid: "e2ealice" });
    send(t, "abc");
    expect(t.s.state).toMatchObject({ phase: "error", text: "abc", message: i18n("commentEdit_errUnsure") });
  });

  it("自己的文章上已經沒有自己的留言：E 直接進文章的編輯器 ⇒ 放棄離開、回到文章，不停在編輯器裡", () => {
    for (const deleting of [false, true]) {
      t = setup({ noneLeft: true });
      t.s.open({ floor: 29, userid: "e2ealice", deleting });
      expect(t.ptt.sent).toEqual(["E", "\x11", "y", "\r"]);
      expect(t.ptt.screen).toBe("article");
      expect(t.s.state).toMatchObject({ phase: "error", message: i18n("commentEdit_errNotFound") });
    }
  });

  it("刪除：先給使用者看是哪一則，按了才送 d", () => {
    t = setup({ notice: "留言已刪除。" });
    t.s.open({ floor: 29, userid: "e2ealice", deleting: true });
    expect(t.s.state).toMatchObject({ phase: "confirm", deleting: true, text: "路過" });
    expect(t.ptt.sent).toEqual(["E", "\x1b[B"]);
    t.s.remove();
    expect(t.ptt.sent.slice(2)).toEqual(["d", "y\r", " ", "\x1b[D", "\r"]);
    expect(t.ptt.deleted).toBe(29);
    expect(t.s.state).toBeNull();
    expect(t.view.flashListHint).toHaveBeenCalledWith("留言已刪除。", 5000);
  });

  it("刪除：取消、已經刪掉的、畫面換到別則，都不送 d", () => {
    t.s.open({ floor: 29, userid: "e2ealice", deleting: true });
    t.s.cancel();
    expect(t.ptt.screen).toBe("article");
    expect(t.s.state).toBeNull();
    const gone = setup();
    gone.s.open({ floor: 31, userid: "e2ealice", deleting: true });
    expect(gone.s.state.phase).toBe("error");
    const moved = setup();
    moved.s.open({ floor: 29, userid: "e2ealice", deleting: true });
    moved.ptt.cur = 0;
    moved.s.remove();
    expect(moved.s.state).toMatchObject({ phase: "error", deleting: true });
    for (const x of [t, gone, moved]) {
      expect(x.ptt.sent).not.toContain("d");
      expect(x.ptt.deleted).toBeUndefined();
    }
  });

  it("刪除：修改的框開著時按不到刪除，反過來也是", () => {
    t.s.open({ floor: 29, userid: "e2ealice" });
    t.s.remove();
    expect(t.s.state.phase).toBe("editing");
    const d = setup();
    d.s.open({ floor: 29, userid: "e2ealice", deleting: true });
    d.s.send("abc");
    expect(d.s.state.phase).toBe("confirm");
  });

  it("不在文章裡、已經在改：不開", () => {
    t.s.open({ floor: 8, userid: "e2ealice" });
    expect(t.s.open({ floor: 8, userid: "e2ealice" })).toBe(false);
    t = setup({ screen: "articles" });
    expect(t.s.blocked()).toBe("longPushError_notArticle");
  });
});
