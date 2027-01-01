// 修改自己發過的文章（js/post_edit.js、docs/post-edit.md）。
//
// 真的 TermBuf／AnsiParser／CommandQueue，對面是照 upstream 寫的假 PTT：文章、列表、會吃鍵會畫畫面的編輯器
// （mbbsd/bbs.c#edit_post、edit.c）。鎖的症狀：
//   1. 只有改到的行動過，檔頭、檔尾一個字都沒動；存完回到同一篇。
//   2. 使用者打字的時候 PTT 停在文章，不在編輯器裡。
//   3. 網頁格式、封存、認不出檔頭…⇒ 不接管，退回文章。有顏色、太長的行鎖住：前後照改，它們自己一個字都沒動。
//   4. 改標題：看到完整的新標題才按 ⏎；存完認得出同一篇；內文存了只有標題沒改成要說清楚。
//   5. 有人改過、打進去的不一樣、PTT 說不行、斷線 ⇒ 沒有存，使用者打的字還在；存檔的鍵送出後沒回音 ⇒ 說不確定、不重送。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { CommandQueue } from "../../src/js/command_queue";
import { b2u, textCellWidth, u2b } from "../../src/js/string_util";
import { PostEdit } from "../../src/js/post_edit";
import { serializedOpHint } from "../../src/js/serialized_op_gate";
import { STORAGE_KEYS } from "../../src/js/user_data_keys";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => {
  setupI18n();
  loadBig5Tables();
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// 這個檔在 node 跑，沒有 localStorage ⇒ 平常都是預設值。
const stubPrefs = (values) =>
  vi.stubGlobal("window", { localStorage: { getItem: (k) => (k === STORAGE_KEYS.prefs ? JSON.stringify({ values }) : null) } });

const ROWS = 24;
const VIEW = ROWS - 1;
const at = (row, text) => `\x1b[${row + 1};1H\x1b[m\x1b[K${text}`;
const CLEAR = "\x1b[m\x1b[2J";
const HEAD = ["作者: e2ealice (愛麗絲) 看板: Test", "標題: [心得] 洗冷氣", "時間: Wed Dec 30 10:00:00 2026", ""];
const file = (body) => [...HEAD, ...body, ""];
// 列表上的標題放不下就切掉補「…」（bbs.c#readdoent，80 欄時 46 格）。
const cutTitle = (t) => (textCellWidth(t) > 46 ? [...t].reduce((a, c) => (a.endsWith("…") ? a : textCellWidth(a + c) > 44 ? a + "…" : a + c), "") : t);
const CTRL = { "\x01": "home", "\x05": "end", "\x03": "abort", "\x0b": "kill", "\x11": "quit", "\x14": "eof", "\x18": "save", "\x19": "del", "\x1d": "bof", "\r": "enter" };
const ESC = { "\x1b[A": "up", "\x1b[B": "down", "\x1b[C": "right", "\x1b[5~": "pgup", "\x1b[6~": "pgdn" };
const parseKeys = (keys) =>
  [...keys.matchAll(/\x1b\[(?:[ABC]|[56]~)|[\s\S]/g)].map(([k]) => ({ name: ESC[k] || CTRL[k] || "char", ch: k }));

// 編輯器（edit.c）：游標、視窗、按鍵與畫法都照原始碼。
class Editor {
  constructor(lines, half) {
    this.lines = [...lines];
    this.half = half;
    this.y = this.pos = this.top = 0;
  }
  get line() {
    return this.lines[this.y];
  }
  press({ name, ch }) {
    const last = this.lines.length - 1;
    const page = VIEW - 1;
    const splice = (n, ...ins) => this.lines.splice(this.y, n, ...ins);
    if (name === "home") this.pos = 0;
    else if (name === "end") this.pos = this.line.length;
    else if (name === "right" && this.pos < this.line.length) this.pos += 1;
    else if (name === "right" && this.y < last) [this.y, this.pos] = [this.y + 1, 0];
    else if (name === "up") this.y = Math.max(0, this.y - 1);
    else if (name === "down") this.y = Math.min(last, this.y + 1);
    else if (name === "pgup") [this.top, this.y] = [Math.max(0, this.top - page), Math.max(0, this.y - page)];
    else if (name === "pgdn") [this.top, this.y] = [Math.min(last, this.top + page), Math.min(last, this.y + page)];
    else if (name === "bof") this.top = this.y = this.pos = 0;
    else if (name === "eof") [this.top, this.y, this.pos] = [Math.max(0, last - VIEW + 1), last, 0];
    else if (name === "del" || (name === "kill" && !this.line)) {
      splice(1);
      this.pos = 0;
      this.y = Math.min(this.y, this.lines.length - 1);
    } else if (name === "kill") splice(1, this.line.slice(0, this.pos));
    else if (name === "enter") {
      splice(1, this.line.slice(0, this.pos), this.line.slice(this.pos));
      this.y += 1;
      this.pos = 0;
    } else if (name === "char") {
      splice(1, this.line.slice(0, this.pos) + ch + this.line.slice(this.pos));
      this.pos += 1;
    }
    this.pos = Math.min(this.pos, this.line.length);
    this.top = Math.max(Math.min(this.top, this.y), this.y - VIEW + 1);
  }
  draw() {
    const col = textCellWidth(this.line.slice(0, this.pos));
    // 游標到第 80 欄整個畫面往右捲 72 欄。
    const margin = col < 79 ? 0 : Math.floor(col / 72) * 72;
    const cut = (l) => {
      let w = 0;
      let out = "";
      // 顏色碼整串畫成亮白的（edit_outs_attr_n 的 inAnsi）。
      for (const token of l.match(/\x1b(?:\[[\d;]*[A-Za-z])?|[^\x1b]/gu) || [])
        for (const c of token) {
          const cw = textCellWidth(c);
          const ch = c === "\x1b" ? "*" : c;
          // 內部用 Big5 的站：第 79 欄印得出全形字的左半邊，pfterm 換成「?」。
          if (this.half && cw === 2 && w - margin === 78) out += "?";
          if (w >= margin && w - margin + cw <= 79) out += token[0] === "\x1b" ? `\x1b[1m${ch}\x1b[m` : ch;
          w += cw;
        }
      return out;
    };
    let out = "";
    for (let r = 0; r < VIEW; ++r) out += at(r, this.top + r < this.lines.length ? cut(this.lines[this.top + r]) : "~");
    const pos = `${String(this.y + 1).padStart(3)}:${String(col + 1).padStart(3)}`;
    out += at(23, ` 編輯文章  (^X)存檔 (^C)色碼 (^V)預覽   (^Z)說明║插入│aipm║${pos} `);
    return out + `\x1b[${this.y - this.top + 1};${col - margin + 1}H`;
  }
}

// opts：file（看板上的檔案）、half（內部用 Big5 的站）、own（先問要改哪個）、on（換掉某個畫面收到鍵的反應）、everyKey（每吃一個鍵就畫一次）、
// oldSystem（檔頭不會跟著新標題變）、titleMax（標題欄放得下幾格）。
function fakePtt(opts = {}) {
  const ptt = { state: "article", file: opts.file || file(["第一行"]), editor: null, log: [], saves: 0, author: "e2ealice", title: "[心得] 洗冷氣", asked: "", field: "", ...opts.start };
  const screens = {
    article: () =>
      CLEAR + at(0, " 作者  e2ealice (愛麗絲)                                        看板  Test") + at(1, ` 標題  ${ptt.title}`) +
      at(23, "  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X)留言  (←)離開 ") + "\x1b[24;80H",
    list: () => CLEAR + at(0, "【板主:sysop】   測試   看板《Test》") + at(5, `●    2 +  12/28 ${ptt.author.padEnd(12)} □ ${cutTitle(ptt.title)}`) + at(23, " 文章列表  (^P)發表 ") + "\x1b[6;1H",
    own: () => at(23, "編輯: [1] 文章內文 [2] 我的留言 [q] 取消: "),
    editor: () => ptt.editor.draw(),
    abandon: () => at(23, " ◆ 結束但不儲存 [y/N]?                                  [按任意鍵繼續]"),
    save: () => CLEAR + at(0, "【 檔案處理 】") + at(1, "[S/V]儲存 (T)改標題 (A)放棄 (E)繼續 (R/W/D)讀寫刪暫存檔") + at(2, "確定要儲存檔案嗎？ \x1b[30;47m  \x1b[m\x1b[3;20H"),
    // edit.c#write_file 的 't'：同一張畫面往下多兩列，欄位帶好舊的標題。
    title: () =>
      screens.save() + at(3, `舊標題：${ptt.asked}`) +
      at(4, `新標題：\x1b[30;47m${ptt.field}${" ".repeat(64 - textCellWidth(ptt.field))}\x1b[m\x1b[5;${9 + textCellWidth(ptt.field)}H`),
    markdown: () => CLEAR + at(0, "【 編輯網頁格式 (Markdown) 文章 】") + at(23, "請選擇: [1] 繼續 Markdown 編輯 [2] 轉為 BBS ANSI 編輯 [q] 取消: "),
    paid: () => at(23, "文章已封存，修改文章要付 10 Ptt幣，確定嗎？[y/N]: "),
    notice: () => at(23, ` ◆ ${ptt.notice}                 [按任意鍵繼續]`),
    raced: () => CLEAR + at(5, "檔案全被其他人修改過，無法寫入。") + at(6, "新內容已存入您的暫存檔[0]。 請重新編輯。") + at(23, "▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄"),
  };
  const go = (s) => {
    ptt.state = s;
    if (s === "editor" && !ptt.editor) [ptt.editor, ptt.asked] = [new Editor(ptt.file, opts.half), ptt.title];
    if (s === "title") ptt.field = ptt.asked;
    if (s === "list") ptt.editor = null;
    return screens[s]();
  };
  const TABLE = {
    article: { E: opts.own ? "own" : opts.asks || "editor", "\f": "article" },
    own: { "1\r": opts.asks || "editor", "q\r": "list" },
    list: { "\r": "article" },
    abandon: { y: "list" },
    markdown: { "q\r": "list" },
    paid: { "n\r": "list" },
    notice: { " ": opts.noticeTo || "list" },
    raced: { " ": "list" },
    save: { "e\r": "editor", "t\r": "title" },
  };
  ptt.go = go;
  ptt.press = (raw) => {
    const keys = b2u(raw);
    ptt.log.push(keys);
    const custom = opts.on && opts.on[ptt.state] && opts.on[ptt.state](keys, ptt);
    if (custom !== undefined && custom !== false) return custom;
    if (ptt.state === "editor") {
      const frames = [];
      for (const k of parseKeys(keys)) {
        if (k.name === "save") return go("save");
        if (k.name === "quit") return go("abandon");
        ptt.editor.press(k);
        if (opts.everyKey) frames.push(ptt.editor.draw());
      }
      return opts.everyKey ? frames : ptt.editor.draw();
    }
    if (ptt.state === "title") {
      // vtuikit.c#vgetstring：放不下的字默默丟掉；^C、空的 ⇒ 標題不改。
      for (const { name, ch } of parseKeys(keys)) {
        if (name === "abort") return go("editor");
        if (name === "enter") {
          ptt.asked = ptt.field || ptt.asked;
          return go("editor");
        }
        if (name === "del") ptt.field = "";
        else if (name === "char" && textCellWidth(ptt.field + ch) <= (opts.titleMax || 63)) ptt.field += ch;
      }
      return screens.title();
    }
    if (ptt.state === "save" && keys === "s\r") {
      ptt.saves += 1;
      ptt.title = ptt.asked;
      // write_file：每行去掉行尾空白，最後一行是空的就不寫。
      ptt.file = ptt.editor.lines.map((l) => l.trimEnd());
      if (!opts.oldSystem) ptt.file[1] = `標題: ${ptt.title}`;
      return go("list");
    }
    const next = TABLE[ptt.state][keys];
    if (!next) throw new Error(`假 PTT 在 ${ptt.state} 收到沒料到的鍵 ${JSON.stringify(keys)}`);
    return go(next);
  };
  return ptt;
}

function setup(ptt) {
  const buf = new TermBuf(80, ROWS);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, applyCursorHighlight() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const pending = [];
  const facts = () => ({
    rowTexts: Array.from({ length: ROWS }, (_, r) => buf.getRowText(r, 0, buf.cols)),
    rows: ROWS,
    curY: buf.cur_y,
    kind: buf.getRowText(0, 0, 80).includes("看板《") ? "clean-list" : "transient",
  });
  const show = (ansi) => {
    parser.feed(u2b(ansi));
    buf.notify();
    core.commandQueue.onSettle(null, facts());
  };
  const core = {
    buf,
    connected: true,
    isConnected: () => core.connected,
    view: { _selfId: "e2eAlice", articleAuthorId: () => "e2ealice", flashListHint: vi.fn(), sendKeyAsUser: vi.fn(), currentLineIndex: () => 12 },
    easyReading: { _enabled: true, _enterFunctionMode: vi.fn(), onWireIdle: vi.fn(), requestScrollRestore: vi.fn() },
    listSession: { currentFacts: facts, beginExternalNavigation: vi.fn(), endExternalNavigation: vi.fn() },
  };
  core.commandQueue = new CommandQueue({ send: (keys) => pending.push(keys) });
  const edit = new PostEdit(core);
  const pump = () => {
    for (let i = 0; i < 4000 && pending.length; ++i) {
      expect(pending).toHaveLength(1);
      for (const frame of [ptt.press(pending.shift())].flat()) if (frame) show(frame);
    }
  };
  show(ptt.go("article"));
  return {
    core,
    edit,
    pending,
    pump,
    show,
    open: () => (edit.open(), pump(), edit.state),
    // 改好 → 存回去 → 確認。
    save: (text, title) => (edit.edit(text), title && edit.editTitle(title), edit.askSave(), edit.confirmSave(), pump(), edit.state),
  };
}

const LONG = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行的內文`);

describe("改好存回去", () => {
  test("改一行、加一行、刪一行：只有那幾行動過，回到同一篇、同一列", () => {
    const ptt = fakePtt({ file: file(LONG), own: true });
    const t = setup(ptt);
    expect(t.open()).toMatchObject({ phase: "editing", board: "Test", title: "[心得] 洗冷氣", tail: false, text: LONG.join("\n") });
    // 使用者打字的時候人在文章裡、線路是空的，看板上的文章沒有動。
    expect(ptt.state).toBe("article");
    expect(t.edit.active).toBe(false);
    expect(serializedOpHint(t.core)).toBe(null);
    expect(ptt.saves).toBe(0);
    expect(t.core.easyReading.requestScrollRestore).toHaveBeenLastCalledWith(12);

    const want = [...LONG];
    want[49] = "改過的第 50 行";
    want.splice(20, 1);
    want.splice(2, 0, "", "插進去的 abc 一行");
    t.edit.edit(want.join("\n"));
    t.edit.askSave();
    expect(t.edit.state).toMatchObject({
      phase: "confirm",
      changes: [
        { line: 3, del: [], ins: ["", "插進去的 abc 一行"] },
        { line: 21, del: ["第 21 行的內文"], ins: [] },
        { line: 50, del: ["第 50 行的內文"], ins: ["改過的第 50 行"] },
      ],
    });
    ptt.log.length = 0;
    t.edit.confirmSave();
    expect(t.edit.state.phase).toBe("saving");
    expect(serializedOpHint(t.core)).toBe(i18n("postEdit_busy"));
    t.pump();
    expect(ptt.file).toEqual(file(want));
    expect(ptt.saves).toBe(1);
    expect(ptt.state).toBe("article");
    expect(t.edit.state).toBe(null);
    expect(t.edit.active).toBe(false);
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith(i18n("postEdit_saved"), 5000);
    expect(t.core.listSession.endExternalNavigation).toHaveBeenCalled();
    // 沒改到的行一個字都沒有重打。
    expect(ptt.log.join("")).not.toContain("行的內文");
  });

  test("每吃一個鍵就畫一次（慢線路看得到中間的畫面）也一樣", () => {
    const ptt = fakePtt({ file: file(LONG), everyKey: true });
    const t = setup(ptt);
    t.open();
    const want = ["新的開頭", ...LONG.slice(1, 30), "", "", ...LONG.slice(33), "結尾"];
    expect(t.save(want.join("\n"))).toBe(null);
    expect(ptt.file).toEqual(file(want));
  });

  test("還沒換系統的 PTT：檔尾的發信站、推文不給看也不動；檔案結尾沒有換行也行", () => {
    const tail = ["", "--", "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4", "\x1b[1;31m→ \x1b[33me2ebob\x1b[m\x1b[33m:推" + "長".repeat(40)];
    let ptt = fakePtt({ file: [...HEAD, "內文", ...tail, ""] });
    let t = setup(ptt);
    expect(t.open()).toMatchObject({ phase: "editing", text: "內文", tail: true });
    expect(t.save("內文改過\n第二行")).toBe(null);
    expect(ptt.file).toEqual([...HEAD, "內文改過", "第二行", ...tail, ""]);

    ptt = fakePtt({ file: [...HEAD, "一", "二"] });
    t = setup(ptt);
    t.open();
    t.save("一\n二\n三");
    expect(ptt.file).toEqual([...HEAD, "一", "二", "三"]);
  });

  test.each([false, true])("剛好寫滿的行可以改；使用者打的長行照樣存得進去，整行都核對過（內部用 Big5：%s）", (half) => {
    const body = ["x".repeat(78) + "?", "字".repeat(39), "短的"];
    const ptt = fakePtt({ file: file(body), half });
    const t = setup(ptt);
    expect(t.open()).toMatchObject({ phase: "editing", text: body.join("\n") });
    const want = [body[0], body[1], "長".repeat(60), "a" + "長".repeat(60), "x".repeat(76) + "  長的"];
    expect(t.save(want.join("\n"))).toBe(null);
    expect(ptt.file).toEqual(file(want));
  });

  test("使用者自己打的 * 不是顏色碼", () => {
    const t = setup(fakePtt({ file: file(["** 重點 *[1m"]) }));
    expect(t.open().text).toBe("** 重點 *[1m");
  });
});

describe("有顏色、太長的行鎖住，其他行照改", () => {
  const YELLOW = "\x1b[1;33m黃字\x1b[m";
  const LONG_LINE = "長".repeat(60);
  // 每一段：{ lines }＝可以打字的、{ shown }＝鎖住的。
  const pieces = (s) => s.parts.map((p) => (p.locked ? { shown: p.lines } : { lines: p.lines }));
  const saveParts = (t, texts) => {
    for (const [i, text] of Object.entries(texts)) t.edit.edit(text, Number(i));
    t.edit.askSave();
    if (t.edit.state.phase !== "confirm") throw new Error("沒有進到確認：" + t.edit.state.error);
    t.edit.confirmSave();
    t.pump();
    return t.edit.state;
  };

  test.each([false, true])("切成幾段：連續的合成一塊、去掉顏色碼、太長的補「…」；開頭結尾一定有欄位（內部用 Big5：%s）", (half) => {
    const ptt = fakePtt({ file: file([YELLOW, "\x1b[31m紅", "中間", "", LONG_LINE, "*[1;31m自己打的"]), half });
    const t = setup(ptt);
    const s = t.open();
    expect(s.phase).toBe("editing");
    expect(pieces(s)).toEqual([{ lines: [] }, { shown: ["黃字", "紅"] }, { lines: ["中間", ""] }, { shown: ["長".repeat(39) + "…"] }, { lines: ["*[1;31m自己打的"] }]);
    expect(s.text).toBe(["黃字", "紅", "中間", "", "長".repeat(39) + "…", "*[1;31m自己打的"].join("\n"));
    expect(t.edit.dirty()).toBe(false);
    expect(ptt.log.filter((k) => k.endsWith("\x05"))).toHaveLength(1); // 只量太長的那一行
  });

  test.each([false, true])("改前面、改後面、插在旁邊：鎖住的行一個字都沒動，沒有重打（每鍵都畫：%s）", (everyKey) => {
    const body = ["開頭", YELLOW, "\x1b[44m" + "藍".repeat(50), "後面", ...LONG, LONG_LINE, "結尾"];
    const ptt = fakePtt({ file: file(body), everyKey });
    const t = setup(ptt);
    t.open();
    ptt.log.length = 0;
    expect(saveParts(t, { 0: "開頭改了\n多一行", 2: ["後面改了", ...LONG.slice(1), "加在太長的前面"].join("\n"), 4: "加在太長的後面\n結尾" })).toBe(null);
    expect(ptt.file).toEqual(file(["開頭改了", "多一行", YELLOW, body[2], "後面改了", ...LONG.slice(1), "加在太長的前面", LONG_LINE, "加在太長的後面", "結尾"]));
    for (const s of ["黃字", "藍", "長長"]) expect(ptt.log.join("")).not.toContain(s);
  });

  test("整篇都鎖住：開頭、結尾照樣能加；結尾沒有換行、最後一行比畫面寬也一樣", () => {
    for (const end of [[""], []]) {
      const ptt = fakePtt({ file: [...HEAD, YELLOW, LONG_LINE, ...end], everyKey: true });
      const t = setup(ptt);
      expect(pieces(t.open()).map((p) => Object.keys(p)[0])).toEqual(["lines", "shown", "lines"]);
      expect(saveParts(t, { 0: "[已解決]", 2: "補充\n第二行" })).toBe(null);
      expect(ptt.file).toEqual([...HEAD, "[已解決]", YELLOW, LONG_LINE, "補充", "第二行", ...end]);
    }
  });

  test("刪到只剩鎖住的行；空行的欄位沒動就還是一個空行", () => {
    const ptt = fakePtt({ file: file(["前", YELLOW, "", LONG_LINE, "後", "後二"]) });
    const t = setup(ptt);
    t.open();
    expect(saveParts(t, { 0: "", 4: "" })).toBe(null);
    expect(ptt.file).toEqual(file([YELLOW, "", LONG_LINE]));
  });

  test("自己打的灰色 *[1;33m 跟顏色碼的字一樣：刪的是自己打的那行", () => {
    const fake = "*[1;33m黃字*[m";
    const ptt = fakePtt({ file: file([fake, YELLOW, fake, "後面"]) });
    const t = setup(ptt);
    t.open();
    expect(saveParts(t, { 0: "", 2: "後面" })).toBe(null);
    expect(ptt.file).toEqual(file([YELLOW, "後面"]));
  });

  test("顏色跨好幾行：中間沒有顏色碼的行照改；連標題一起改", () => {
    const ptt = fakePtt({ file: file(["\x1b[32m開始", "中間", "結束\x1b[m"]) });
    const t = setup(ptt);
    t.open();
    t.edit.editTitle("新標題");
    expect(saveParts(t, { 2: "中間改過" })).toBe(null);
    expect(ptt.file.slice(4)).toEqual(["\x1b[32m開始", "中間改過", "結束\x1b[m", ""]);
    expect(ptt.title).toBe("新標題");
  });

  // 分四條跑：每一輪都是完整的開檔、打字、存檔，60 輪放一條在量 coverage 時（程式慢十倍）會超過單條的 5 秒。
  test.each([11, 23, 37, 41])("亂改一通（亂數 %i）：存下來的就是使用者看到的，鎖住的行照原本的順序全都在", (start) => {
    let seed = start;
    const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648) >> 16) % n;
    const pick = (list) => list[rnd(list.length)];
    const free = ["", "一", "二", "x".repeat(79), "*[1;33m黃字*[m"];
    for (let round = 0; round < 15; ++round) {
      const body = Array.from({ length: 1 + rnd(9) }, () => pick([...free, YELLOW, LONG_LINE, "\x1b[7m" + "x".repeat(100)]));
      const original = rnd(2) ? file(body) : [...HEAD, ...body, "檔尾沒有換行"];
      const ptt = fakePtt({ file: original, half: rnd(2) === 1 });
      const t = setup(ptt);
      const s = t.open();
      const want = [];
      let at = 4;
      let changed = false;
      s.parts.forEach((p, i) => {
        const now = original.slice(at, at + p.lines.length);
        at += p.lines.length;
        if (p.locked || rnd(3) === 0) return want.push(...now);
        const lines = Array.from({ length: 1 + rnd(4) }, () => pick(["新的", LONG_LINE + "新", ...free]));
        const blank = lines.length === 1 && !lines[0];
        const kept = blank && !(now.length && now.every((l) => !l)) ? [] : lines;
        changed = changed || kept.join("\n") !== now.join("\n") || kept.length !== now.length;
        t.edit.edit(lines.join("\n"), i);
        want.push(...kept);
      });
      if (!changed || (s.parts.length === 1 && !want.some((l) => l))) continue;
      expect(saveParts(t, {})).toBe(null);
      expect(ptt.file).toEqual([...HEAD, ...want, ...original.slice(at)]);
    }
  });

  test.each([
    ["顏色沒了、字一樣", YELLOW, "*[1;33m黃字*[m"],
    ["沒顏色的變成有顏色、字一樣", "*[1mA*[m", "\x1b[1mA\x1b[m"],
    ["太長的行後面看不到的地方變了", LONG_LINE, LONG_LINE + "多"],
  ])("打開之後%s ⇒ 有人改過，不動手", (_n, from, to) => {
    const ptt = fakePtt({ file: file(["前", from]) });
    const t = setup(ptt);
    t.open();
    const changed = file(["前", to]);
    ptt.file = changed;
    const last = t.edit.state.parts.length - 1;
    expect(saveParts(t, last ? { 0: "前面改了" } : { 0: "前面改了\n" + from })).toMatchObject({ phase: "editing", error: i18n("postEdit_errChanged") });
    expect(ptt).toMatchObject({ saves: 0, state: "article" });
    expect(ptt.file).toBe(changed);
  });

  test.each([
    ["顏色不見了", "*[1;33m黃字*[m"],
    ["整行不見了", "黃字"],
  ])("打字的途中有顏色的那行%s ⇒ 存之前核對抓到，沒有存", (_n, becomes) => {
    const ptt = fakePtt({
      file: file([YELLOW, ...LONG]),
      on: { editor: (k, p) => void (k.includes("最後改") && (p.editor.lines[4] = becomes)) },
    });
    const t = setup(ptt);
    t.open();
    expect(saveParts(t, { 2: [...LONG.slice(0, -1), "最後改"].join("\n") })).toMatchObject({ phase: "editing", error: i18n("postEdit_errTyped") });
    expect(ptt).toMatchObject({ saves: 0, state: "article" });
  });

  test("沒有顏色碼的行後面墊著空白才收掉顏色（畫面上看不到）：不動它就沒事，要改、要刪就停手", () => {
    const pad = " ".repeat(90) + "\x1b[m";
    const body = ["前", "\x1b[44m藍底", "字" + pad, pad, "後"];
    for (const [texts, n] of [[{ 2: "字改了\n\n後" }, 3], [{ 2: "字\n後" }, 4]]) {
      const ptt = fakePtt({ file: file(body) });
      const t = setup(ptt);
      expect(t.open().parts).toHaveLength(3);
      expect(saveParts(t, texts)).toMatchObject({ phase: "editing", error: i18n("postEdit_errHidden").replace("#n#", n) });
      expect(ptt).toMatchObject({ saves: 0, state: "article" });
    }
    const ptt = fakePtt({ file: file([...body, "", "最後"]) });
    const t = setup(ptt);
    t.open();
    expect(saveParts(t, { 0: "前改了", 2: "字\n\n後改了\n最後" })).toBe(null);
    expect(ptt.file).toEqual(file(["前改了", ...body.slice(1, 4), "後改了", "最後"]));
  });

  test("防呆：要換的那一段裡有鎖住的行 ⇒ 一個字都不打", () => {
    const ptt = fakePtt({ file: file(["前", YELLOW]) });
    const t = setup(ptt);
    t.open();
    t.edit.edit("改了", 0);
    t.edit.askSave();
    t.edit.state.changes = [{ line: 1, del: ["前", "*[1;33m黃字*[m"], ins: ["改了"] }];
    t.edit.confirmSave();
    t.pump();
    expect(t.edit.state).toMatchObject({ phase: "editing", error: i18n("postEdit_errScreen") });
    expect(ptt.log.join("")).not.toContain("改了");
    expect(ptt.saves).toBe(0);
  });

  test("從編輯頁改用 PTT 的編輯器：改過的先問", () => {
    const t = setup(fakePtt({ file: file(["前", YELLOW]) }));
    t.open();
    t.edit.edit("改了", 0);
    t.edit.useNative();
    expect(t.edit.state).toMatchObject({ phase: "editing", leaving: "native", text: "改了\n黃字" });
    expect(t.core.view.sendKeyAsUser).not.toHaveBeenCalled();
    t.edit.useNative();
    expect(t.edit.state).toBe(null);
    expect(t.core.view.sendKeyAsUser).toHaveBeenCalledWith("E");
  });
});

describe("改標題", () => {
  const titled = (title, body) => [HEAD[0], `標題: ${title}`, ...HEAD.slice(2), ...body, ""];

  test("只改標題：內文一個字都不打、不必再讀一遍；回到同一篇", () => {
    const ptt = fakePtt({ file: file(LONG) });
    const t = setup(ptt);
    t.open();
    t.edit.editTitle(" [心得] 洗分離式冷氣 ");
    t.edit.askSave();
    expect(t.edit.state).toMatchObject({ phase: "confirm", retitle: { del: ["[心得] 洗冷氣"], ins: ["[心得] 洗分離式冷氣"] }, changes: [] });
    ptt.log.length = 0;
    t.edit.confirmSave();
    t.pump();
    expect(t.edit.state).toBe(null);
    expect(ptt.title).toBe("[心得] 洗分離式冷氣");
    expect(ptt.file).toEqual(titled("[心得] 洗分離式冷氣", LONG));
    expect(ptt.state).toBe("article");
    expect(t.core.easyReading.requestScrollRestore).toHaveBeenLastCalledWith(12);
    expect(ptt.log.join("")).not.toContain("行的內文");
    expect(ptt.log.filter((k) => k === "\x14")).toHaveLength(1);
    expect(ptt.log.slice(-7)).toEqual(["\x18", "t\r", "\x19[心得] 洗分離式冷氣", "\r", "\x18", "s\r", "\r"]);
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith(i18n("postEdit_saved"), 5000);
  });

  test("標題、內文一起改；寫滿的長行讓畫面往右捲著也核對得到", () => {
    const ptt = fakePtt({ file: file(["x".repeat(79), "短的"]) });
    const t = setup(ptt);
    t.open();
    expect(t.save(["x".repeat(79), "改過的"].join("\n"), "Re: 換一個")).toBe(null);
    expect(ptt.file).toEqual(titled("Re: 換一個", ["x".repeat(79), "改過的"]));
    expect(ptt.saves).toBe(1);
  });

  test("只改內文 ⇒ 標題那一題不會出現；原來的標題就算太長也不擋", () => {
    const long = "[公告] " + "長".repeat(29);
    const ptt = fakePtt({ file: titled(long, ["第一行"]), start: { title: long } });
    const t = setup(ptt);
    t.open();
    expect(t.save("改過")).toBe(null);
    expect(ptt.log).not.toContain("t\r");
    expect(ptt.file).toEqual(titled(long, ["改過"]));
  });

  test("還沒換系統的 PTT：檔頭不會自己變 ⇒ 一起換，其餘檔頭與檔尾照鎖", () => {
    const tail = ["", "--", "※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4", ""];
    const ptt = fakePtt({ file: [...HEAD, "內文", ...tail], oldSystem: true });
    const t = setup(ptt);
    t.open();
    expect(t.save("內文", "[心得] $& 新的")).toBe(null);
    expect(ptt.title).toBe("[心得] $& 新的");
    expect(ptt.file).toEqual([HEAD[0], "標題: [心得] $& 新的", ...HEAD.slice(2), "內文", ...tail]);
    expect(ptt.state).toBe("article");
  });

  test("標題欄放不下 ⇒ 不按 ⏎、收回到文章，沒有存；標題與內文都還在頁面上", () => {
    const ptt = fakePtt({ titleMax: 20 });
    const t = setup(ptt);
    t.open();
    t.save("我改的", "[心得] 洗冷氣之前要先看這篇");
    vi.advanceTimersByTime(5100);
    t.pump();
    expect(t.edit.state).toMatchObject({ phase: "editing", text: "我改的", title: "[心得] 洗冷氣之前要先看這篇", error: i18n("postEdit_errTitle") });
    expect(ptt.log.slice(-4)).toEqual(["\x03", "\x11", "y", "\r"]);
    expect(ptt).toMatchObject({ saves: 0, title: "[心得] 洗冷氣", state: "article" });
    expect(ptt.file).toEqual(file(["第一行"]));
  });

  test.each([
    ["t 沒有反應", { save: (k) => (k === "t\r" ? null : undefined) }],
    ["回到編輯器時內文不一樣", { title: (k, p) => k === "\r" && ((p.editor.lines[4] = "被動到了"), p.go("editor")) }],
  ])("%s ⇒ 停手，沒有存", (_n, on) => {
    const ptt = fakePtt({ on });
    const t = setup(ptt);
    t.open();
    t.save("第一行", "新標題");
    vi.advanceTimersByTime(5100);
    t.pump();
    expect(t.edit.state).toMatchObject({ phase: "editing", title: "新標題", error: i18n("postEdit_errTitle") });
    expect(ptt).toMatchObject({ saves: 0, state: "article" });
  });

  test("內文存了、只有標題沒改成 ⇒ 不當成失敗、不重送，回到同一篇；PTT 擋下來的照樣是沒存", () => {
    const saveOnly = (k, p) => {
      if (k !== "s\r") return undefined;
      p.file = titled(p.title, p.editor.lines.slice(4, -1));
      p.notice = "文章已儲存，但標題未能修改，請稍後再試。";
      return p.go("notice");
    };
    let ptt = fakePtt({ on: { save: saveOnly } });
    let t = setup(ptt);
    t.open();
    expect(t.save("我改的", "新標題")).toBe(null);
    expect(ptt.file).toEqual(file(["我改的"]));
    expect(ptt.state).toBe("article");
    expect(ptt.log.filter((k) => k === "s\r")).toHaveLength(1);
    expect(t.core.view.flashListHint).toHaveBeenLastCalledWith(i18n("postEdit_savedNoTitle"), 5000);

    ptt = fakePtt({ start: { notice: "內容不能存" }, noticeTo: "editor", on: { save: (k, p) => k === "s\r" && p.go("notice") } });
    t = setup(ptt);
    t.open();
    expect(t.save("我改的", "新標題")).toMatchObject({ phase: "editing", text: "我改的", title: "新標題", error: "內容不能存" });
    expect(ptt.state).toBe("article");
  });

  test("不能用的標題 ⇒ 說明原因，一個鍵都不送；改了標題要關掉也先問", () => {
    const ptt = fakePtt();
    const t = setup(ptt);
    t.open();
    const sent = ptt.log.length;
    for (const [title, key] of [[" ", "compose_needTitle"], ["長".repeat(32), "postEdit_titleTooLong"], ["[公告] 洗冷氣", "postEdit_titleAnnounce"], ["洗冷氣😀", "postEdit_titleChars"]]) {
      t.edit.editTitle(title);
      t.edit.askSave();
      expect(t.edit.state).toMatchObject({ phase: "editing", title, error: i18n(key).replace("#chars#", "😀") });
    }
    expect(t.edit.newText()).toBe("洗冷氣😀");
    t.edit.close();
    expect(t.edit.state.leaving).toBe(true);
    expect(ptt.log).toHaveLength(sent);
  });
});

describe("不接管", () => {
  const long = Array.from({ length: 1001 }, () => "x");
  test.each([
    ["鎖住的行太碎", { file: file(Array.from({ length: 82 }, (_, i) => (i % 2 ? "\x1b[1m亮\x1b[m" : "字"))) }, "errPieces", true],
    ["寫滿的行太多", { file: file(Array.from({ length: 101 }, () => "x".repeat(79))) }, "errWide", true],
    ["檔頭有顏色", { file: [HEAD[0], "標題: \x1b[1;31m[心得]\x1b[m 洗冷氣", ...HEAD.slice(2), "內文", ""] }, "errHeader", true],
    ["認不出檔頭", { file: ["發信人: 別種格式", "內文", "", ""] }, "errHeader", true],
    ["太長", { file: file(long) }, "errLong", true],
    ["網頁格式", { asks: "markdown" }, "errMarkdown", true],
    ["封存要付錢", { asks: "paid" }, "errPaid", true],
    ["彩色預覽開著", { on: { article: (k, p) => k === "E" && p.go("editor").replace("aipm", "Aipm") } }, "errScreen", true],
  ])("%s ⇒ 退回文章、說明原因，可以改用 PTT 的編輯器", (_n, opts, key, native) => {
    const ptt = fakePtt(opts);
    const t = setup(ptt);
    const s = t.open();
    expect(s).toMatchObject({ phase: "refused", native });
    expect(s.message).toBe(i18n("postEdit_" + key).replace("#n#", "1000"));
    expect(ptt.state).toBe("article");
    expect(ptt.saves).toBe(0);
    t.edit.useNative();
    expect(t.edit.state).toBe(null);
    expect(t.core.view.sendKeyAsUser).toHaveBeenCalledWith("E");
  });

  test("PTT 說不行 ⇒ 給使用者看原話", () => {
    const ptt = fakePtt({ asks: "notice", start: { notice: "文章已封存, 無法修改文章" } });
    expect(setup(ptt).open()).toMatchObject({ phase: "refused", message: "文章已封存, 無法修改文章", native: false });
    expect(ptt.state).toBe("article");
  });

  test("E 沒有反應 ⇒ 請文章重畫一次就收工", () => {
    const ptt = fakePtt({ on: { article: (k) => (k === "E" ? null : undefined) } });
    const t = setup(ptt);
    t.open();
    vi.advanceTimersByTime(5100);
    t.pump();
    expect(ptt.log).toEqual(["E", "\f"]);
    expect(t.edit.state).toMatchObject({ phase: "refused", message: i18n("postEdit_errNoEdit"), native: false });
    expect(t.edit.active).toBe(false);
  });

  test("從搜尋結果打開的 ⇒ 一個鍵都不送", () => {
    const ptt = fakePtt();
    const t = setup(ptt);
    t.core.listSession.currentAnchor = () => ({ num: 3 });
    t.core.listSession.readingPosition = () => ({ board: "Test", mode: "select", topNum: 1, scrollFrac: 0, cursorNum: 3 });
    expect(t.open()).toMatchObject({ phase: "refused", message: i18n("postEdit_errSearch") });
    expect(ptt.log).toEqual([]);
  });

  test("列表游標換成別篇 ⇒ 停在列表，不開別人的文章", () => {
    const ptt = fakePtt({ start: { author: "e2ecarol" }, asks: "paid" });
    const t = setup(ptt);
    const s = t.open();
    expect(ptt.state).toBe("list");
    expect(s.message).toContain(i18n("postEdit_notBack"));
    expect(s.native).toBe(false);
    expect(t.core.easyReading.requestScrollRestore).not.toHaveBeenCalled();
  });
});

describe("存之前停手：看板上的文章沒有動，使用者打的字還在", () => {
  const kept = (ptt, t, s, message) => {
    expect(s).toMatchObject({ phase: "editing", text: "我改的", error: message });
    expect(ptt.state).toBe("article");
    expect(t.edit.active).toBe(false);
  };
  test("打開之後有人改過", () => {
    const ptt = fakePtt();
    const t = setup(ptt);
    t.open();
    ptt.file = file(["別人改的"]);
    kept(ptt, t, t.save("我改的"), i18n("postEdit_errChanged"));
    expect(ptt.file).toEqual(file(["別人改的"]));
    expect(ptt.saves).toBe(0);
  });

  test("打進去的字少了", () => {
    const ptt = fakePtt({
      on: {
        editor: (k, p) => {
          if (!k.includes("我改的")) return undefined;
          for (const key of parseKeys(k.replace("我", ""))) p.editor.press(key);
          return p.editor.draw();
        },
      },
    });
    const t = setup(ptt);
    t.open();
    t.edit.edit("我改的");
    t.edit.askSave();
    t.edit.confirmSave();
    t.pump();
    vi.advanceTimersByTime(16000);
    t.pump();
    kept(ptt, t, t.edit.state, i18n("postEdit_errTyped"));
    expect(ptt.saves).toBe(0);
  });

  test("換的那一頁沒錯、別的地方被動到 ⇒ 整篇核對時抓到", () => {
    const ptt = fakePtt({
      file: file(["第一行", ...LONG]),
      on: {
        editor: (k, p) => {
          if (k.includes("我改的")) p.editor.lines[60] = "被動到了";
          return undefined;
        },
      },
    });
    const t = setup(ptt);
    t.open();
    const s = t.save(["我改的", ...LONG].join("\n"));
    expect(s).toMatchObject({ phase: "editing", error: i18n("postEdit_errTyped") });
    expect(ptt.saves).toBe(0);
    expect(ptt.state).toBe("article");
  });

  test("存檔時 PTT 說不行（別人搶先改、內容檢查）", () => {
    let ptt = fakePtt({ on: { save: (k, p) => k === "s\r" && p.go("raced") } });
    let t = setup(ptt);
    t.open();
    kept(ptt, t, t.save("我改的"), i18n("postEdit_errChanged"));

    ptt = fakePtt({ start: { notice: "內容不能存" }, noticeTo: "editor", on: { save: (k, p) => k === "s\r" && p.go("notice") } });
    t = setup(ptt);
    t.open();
    kept(ptt, t, t.save("我改的"), "內容不能存");
  });

  test("已經不在那篇文章裡 ⇒ 一個鍵都不送", () => {
    const ptt = fakePtt();
    const t = setup(ptt);
    t.open();
    const sent = ptt.log.length;
    t.show(ptt.go("list"));
    const s = t.save("我改的");
    expect(s).toMatchObject({ phase: "editing", error: i18n("postEdit_errElsewhere") });
    expect(s.text).toBe("我改的");
    t.show(ptt.go("article") + at(1, " 標題  別篇文章"));
    expect(t.save("我改的").error).toBe(i18n("postEdit_errElsewhere"));
    expect(ptt.log).toHaveLength(sent);
  });

  test("途中斷線", () => {
    const ptt = fakePtt({ on: { editor: (k) => (k.includes("我改的") ? null : undefined) } });
    const t = setup(ptt);
    t.open();
    t.save("我改的");
    t.core.connected = false;
    t.edit.onDisconnect();
    expect(t.edit.state).toMatchObject({ phase: "editing", text: "我改的", error: i18n("postEdit_errOffline") });
    expect(t.edit.active).toBe(false);
  });
});

test("存檔的鍵送出去之後沒有回音、或斷線 ⇒ 說不確定，之後什麼鍵都不再送", () => {
  for (const cut of [(t) => vi.advanceTimersByTime(46000) && t, (t) => ((t.core.connected = false), t.edit.onDisconnect())]) {
    const ptt = fakePtt({ on: { save: (k) => (k === "s\r" ? null : undefined) } });
    const t = setup(ptt);
    t.open();
    t.save("我改的");
    expect(ptt.log.at(-1)).toBe("s\r");
    cut(t);
    t.pump();
    expect(ptt.log.at(-1)).toBe("s\r");
    expect(t.edit.state).toMatchObject({ phase: "editing", text: "我改的" });
    expect(t.edit.state.error).toBe(i18n("postEdit_errUnsure"));
    expect(t.edit.active).toBe(false);
  }
});

describe("頁面上的操作", () => {
  test("沒有改到、改成空的 ⇒ 不問、不送；改了又關掉要先問一次", () => {
    const ptt = fakePtt();
    const t = setup(ptt);
    t.open();
    const sent = ptt.log.length;
    t.edit.edit("第一行  ");
    t.edit.askSave();
    expect(t.edit.state).toMatchObject({ phase: "editing", error: i18n("postEdit_same") });
    t.edit.edit(" \n");
    t.edit.askSave();
    expect(t.edit.state.error).toBe(i18n("compose_needBody"));

    t.edit.edit("改了");
    t.edit.close();
    expect(t.edit.state).toMatchObject({ phase: "editing", leaving: true, text: "改了" });
    t.edit.keepEditing();
    expect(t.edit.state.leaving).toBeFalsy();
    t.edit.askSave();
    t.edit.close();
    expect(t.edit.state.phase).toBe("editing");
    t.edit.close();
    t.edit.close();
    expect(t.edit.state).toBe(null);
    expect(ptt.log).toHaveLength(sent);
  });

  test("沒改就關掉不問；讀到一半關掉 ⇒ 照樣退回文章", () => {
    const ptt = fakePtt({ file: file(LONG) });
    const t = setup(ptt);
    t.open();
    t.edit.close();
    expect(t.edit.state).toBe(null);

    t.edit.open();
    t.edit.close();
    expect(t.edit.state).toBe(null);
    expect(t.edit.active).toBe(true);
    t.pump();
    expect(ptt.state).toBe("article");
    expect(t.edit.active).toBe(false);
    expect(t.edit.state).toBe(null);
  });

  test("選單什麼時候有：自己的文章、開關開著、不在安全模式", () => {
    const t = setup(fakePtt());
    expect(t.edit.available()).toBe(true);
    t.core.view.articleAuthorId = () => "e2ebob";
    expect(t.edit.available()).toBe(false);
    // 原生的文章畫面：看檔頭。
    t.core.view.articleAuthorId = () => null;
    expect(t.edit.available()).toBe(true);
    t.core.view._selfId = null;
    expect(t.edit.available()).toBe(false);
    t.core.view._selfId = "e2ealice";
    for (const off of [{ enablePostEdit: false }, { nativeSafeMode: true }]) {
      stubPrefs(off);
      expect(t.edit.available()).toBe(false);
      vi.unstubAllGlobals();
    }
    expect(t.edit.available()).toBe(true);
    t.show(at(23, " 文章列表  (^P)發表 "));
    expect(t.edit.available()).toBe(false);
  });
});
