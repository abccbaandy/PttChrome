// PTT 正在等使用者回答時（buf.isPromptPending），上面殘留的功能鍵按鈕不能點。
//
// 推文型別選單（bbs.c#recommend 的 vkey()）只重畫最後一列，row 1 的「[→]閱讀 [Tab]文摘 …」是列表的
// 殘影；vkey 收到數字以外的鍵一律當預設的「推」⇒ 點 [→] 想看文章，結果是選了「推」、停在內容輸入列。
// 選單自己那一列的 [1] 是真的選項，要留著。
//
// 畫面位元組是 upstream pttbbs 產的（fixtures/ptt_src_screens），走真的 TermBuf →
// TermView._renderScreenLines（只換掉最後把 lines 交給 DOM 的 renderScreen）→ computeAnnotations →
// App.onFunctionKey。DOM 上的那一半在 ptt_src_screens.test.js（unit-browser）。
import fs from "node:fs";
import path from "node:path";

const captured = vi.hoisted(() => ({ calls: [] }));
vi.mock("../../src/js/term_ui", async (importOriginal) => ({
  ...(await importOriginal()),
  renderScreen: (lines, forceWidth, inline, hover, root, enhance) => {
    captured.calls.push({ lines, enhance });
    return null;
  },
}));

import { TermView } from "../../src/js/term_view";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { App } from "../../src/js/pttchrome";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const DIR = path.join(process.cwd(), "tests/unit/fixtures/ptt_src_screens");
const load = (name) => JSON.parse(fs.readFileSync(path.join(DIR, name + ".json"), "utf8"));

// 場景的每一幀依序餵進去（跟 app 一樣每幀跑一次 setPageState），每幀畫完叫一次 each。
function play(fx, each) {
  const buf = new TermBuf(fx.cols, fx.rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  for (const f of fx.frames) {
    parser.feed(f.bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    if (buf._settleTimer) clearTimeout(buf._settleTimer);
    each(buf, f.name);
  }
}

// 這一幀畫出來的功能鍵按鈕：[{ row, label, click }]；click 走 App.onFunctionKey，送出的鍵收進 sent。
function buttons(buf, sent) {
  const app = Object.assign(Object.create(App.prototype), {
    modalShown: false,
    buf,
    commandQueue: null,
    openLongPushModal: () => false,
    noteListNativeInput() {},
    activeListSession: () => null,
    easyReading: null,
  });
  const view = Object.assign(Object.create(TermView.prototype), {
    buf,
    mouseFunctionKeys: true,
    useEasyReadingMode: false,
    listCards: false,
    _noteSelfId() {},
    _syncMobileSurface() {},
    _frameSurface: () => "grid",
    activeCommentFilter: () => null,
    listFollowOnly: () => false,
    onFunctionKey: (bytes, label) => app.onFunctionKey(bytes, label),
    _send: (s) => sent.push(s),
  });
  app.view = view;
  const mouse = buf.useMouseBrowsing;
  buf.useMouseBrowsing = true;
  captured.calls.length = 0;
  view._renderScreenLines(buf.lines, false, false, false);
  buf.useMouseBrowsing = mouse;
  const { lines, enhance } = captured.calls[0];
  const { annotations } = computeAnnotations(lines, enhance, false);
  return annotations.flatMap((a, row) =>
    ((a && a.fnKeys) || []).map((k) => ({ row, label: k.label, click: k.onClick })),
  );
}

function at(fixture, name) {
  let out = null;
  play(load(fixture), (buf, n) => {
    if (n !== name) return;
    const sent = [];
    out = { sent, buttons: buttons(buf, sent), pending: buf.isPromptPending() };
  });
  return out;
}

describe("推文型別選單開著：上面殘留的功能鍵不能點", () => {
  test("對照：文章列表 row 1 的 [→] 是按鈕，點了送 →", () => {
    const list = at("push_flow", "list");
    const read = list.buttons.find((b) => b.row === 1 && b.label === "[→]");
    expect(read).toBeTruthy();
    read.click();
    expect(list.sent).toEqual(["\x1b[C"]);
  });

  test.each([
    ["push_flow", "menu"],
    ["push", "push-1"],
    ["push_search", "menu"],
  ])("%s 的 %s：只剩選單自己那一列的 [1]，點了送 1", (fixture, name) => {
    const menu = at(fixture, name);
    expect(menu.pending).toBe(true);
    expect(menu.buttons.map((b) => [b.row, b.label])).toEqual([[23, "[1]"]]);
    menu.buttons[0].click();
    expect(menu.sent).toEqual(["1"]);
  });

  test("選單收掉、回到列表 ⇒ row 1 的按鈕回來", () => {
    expect(at("push_flow", "done").buttons.some((b) => b.row === 1 && b.label === "[→]")).toBe(true);
  });
});

describe("所有 upstream 畫面：等使用者回答的那幾幀", () => {
  test("isPromptPending 成立 ⇒ 除了型別選單自己的 [1]，整幀沒有功能鍵按鈕", () => {
    const bad = [];
    let pending = 0;
    for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith(".json"))) {
      const fixture = file.replace(/\.json$/, "");
      play(load(fixture), (buf, name) => {
        if (!buf.isPromptPending()) return;
        ++pending;
        for (const b of buttons(buf, []))
          if (!(b.row === buf.rows - 1 && b.label === "[1]")) bad.push(`${fixture}/${name} row ${b.row} ${b.label}`);
      });
    }
    expect(pending).toBeGreaterThan(20);
    expect(bad).toEqual([]);
  });
});
