// 認不出的畫面（js/unknown_screens.js，docs/unknown-screens.md）。鎖：
//   - 認得的畫面一頁都不記（upstream 產的全部畫面＋真實文章）；留言換了樣子就記得到。
//   - 信件、開關關著、同一篇第二頁不記；同一種樣子不會把別種擠掉。
//   - 存出來的檔重放回去是同一頁，自己的帳號遮掉。
import fs from "node:fs";
import path from "node:path";
import {
  UNKNOWN_PER_SIGNATURE,
  UNKNOWN_SCREENS_LIMIT,
  UnknownScreens,
  addUnknownScreen,
  commentTail,
  signatureOf,
  unknownCommentRows,
} from "../../src/js/unknown_screens";
import { articleContextFromScreen, parseModernCommentHeader } from "../../src/js/comment_parse";
import { parseStatusRow } from "../../src/js/string_util";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { b64decode } from "../../src/js/debug_recorder_logic";
import { loadBig5Tables } from "./helpers/load_big5_tables";

const prefs = vi.hoisted(() => ({ enableUnknownScreens: true, autoLoginUser: "" }));
vi.mock("../../src/js/pref_storage", async (orig) => ({ ...(await orig()), readEffectivePrefs: () => prefs }));

const FIX = path.join(__dirname, "fixtures");
beforeAll(loadBig5Tables);

function makeTerm(cols, rows) {
  const buf = new TermBuf(cols, rows);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const texts = () => Array.from({ length: buf.rows }, (_, y) => buf.getRowText(y, 0, buf.cols));
  const feed = (bytes) => {
    parser.feed(bytes);
    buf.notify();
    clearTimeout(buf.timerUpdate);
    clearTimeout(buf._settleTimer);
    return texts();
  };
  return { buf, feed };
}

// 每一幀：畫面文字（不含底列）與那時候知道的原PO。
function framesOf(file) {
  const fx = JSON.parse(fs.readFileSync(file, "utf8"));
  const { feed } = makeTerm(fx.cols, fx.rows);
  let ctx = null;
  return fx.frames.map((f) => {
    const texts = feed(f.bytes);
    ctx = articleContextFromScreen(texts[0], texts[1], parseStatusRow(texts[texts.length - 1])) || ctx;
    return { name: f.name, texts: texts.slice(0, -1), author: ctx && ctx.author };
  });
}

test("認得的畫面一頁都不記：upstream 產的每一幀、真實文章", () => {
  let frames = 0;
  for (const dir of ["ptt_src_screens", "ptt_src_screens_legacy"])
    for (const f of fs.readdirSync(path.join(FIX, dir)).filter((n) => n.endsWith(".json")))
      for (const { name, texts, author } of framesOf(path.join(FIX, dir, f))) {
        ++frames;
        expect(unknownCommentRows(texts, author), `${f} ${name}`).toEqual([]);
      }
  expect(frames).toBeGreaterThan(300);
  for (const f of fs.readdirSync(FIX).filter((n) => /_M\.\d+\.txt$/.test(n))) {
    const lines = fs
      .readFileSync(path.join(FIX, f), "utf8")
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith("#"))
      .map((l) => l.slice(l.indexOf("\t") + 1));
    for (let i = 0; i < lines.length; ++i) expect(unknownCommentRows(lines.slice(i, i + 23)), f).toEqual([]);
  }
});

// PTT 可能怎麼改：樓號、時間、字首換寫法。拿現在的新留言畫面改一處，解析器認不得的那種每一頁都要記得到。
const CHANGES = {
  樓號換成樓: (t) => t.replace(/ #(~?\d+) *$/, " $1樓"),
  樓號換成大寫B: (t) => t.replace(/#(~?\d+) *$/, "B$1"),
  帳號後面的冒號換掉: (t) => t.replace(":", "|"),
  時間後面多了秒: (t) => t.replace(/(\d{2}:\d{2}) #/, "$1:09 #"),
};
test.each(Object.entries(CHANGES))("留言改版認不出來就記得到：%s", (_, change) => {
  let pages = 0;
  for (const { name, texts, author } of framesOf(path.join(FIX, "ptt_src_screens", "modern_comments.json"))) {
    const heads = texts.filter((t) => parseModernCommentHeader(t, author));
    if (heads.length < 4) continue;
    ++pages;
    const changed = texts.map((t) => (parseModernCommentHeader(t, author) ? change(t.trimEnd()) : t));
    expect(unknownCommentRows(changed, author).length, name).toBeGreaterThanOrEqual(3);
  }
  expect(pages).toBeGreaterThan(3);
});

describe("哪些列算「結尾像留言」", () => {
  const at80 = (left, right) => left + " ".repeat(79 - left.length - right.length) + right;
  test("時間、樓號貼在右邊才算", () => {
    expect(commentTail(at80("someone> hi", "12/24 10:00"))).toBe("12/24 10:00");
    expect(commentTail(at80("someone> hi", "12/24 10:00 #12"))).toBe("12/24 10:00 #12");
    expect(commentTail(at80("someone> hi", "[12]"))).toBe("[12]");
    expect(commentTail("meet at 12/24 10:00")).toBe(null);
    expect(commentTail(at80("someone> hi", "1234"))).toBe(null);
  });
  test("引言、系統行不算", () => {
    for (const p of [": push someone: hi", "> someone: hi", "※ 編輯: someone", "◆ From: 1.2.3.4"])
      expect(commentTail(at80(p, "12/24 10:00"))).toBe(null);
  });
  const row = at80("someone> hi", "12/24 10:00");
  const push = at80("推 someone: hi", "12/24 10:00");
  test("不到三列不算；看得到文末網址列就只看它下面", () => {
    expect(unknownCommentRows([row, row, ""], "op")).toEqual([]);
    expect(unknownCommentRows([row, row, "", row], "op")).toEqual([0, 1, 3]);
    expect(unknownCommentRows([row, row, row, "※ 文章網址: https://www.ptt.cc/x", row], "op")).toEqual([]);
  });
  test("不知道原PO 是誰、別人的留言都認得 ⇒ 不記", () => {
    expect(unknownCommentRows([push, row, row, row], null)).toEqual([]);
    expect(unknownCommentRows([push, row, row, row], "op")).toEqual([1, 2, 3]);
  });
});

test("同一種樣子只留最新幾筆，不擠掉別種；全部有上限", () => {
  const e = (sig, at) => ({ sig, at });
  expect(signatureOf("12/24 10:00 #12")).toBe(signatureOf("1/02 09:31 #7"));
  let list = [e("old", 0)];
  for (let i = 1; i <= 20; ++i) list = addUnknownScreen(list, e("same", i));
  expect(list.map((x) => x.at)).toEqual([20, 19, 18, 0]);
  expect(UNKNOWN_PER_SIGNATURE).toBe(3);
  for (let i = 1; i <= 30; ++i) list = addUnknownScreen(list, e("s" + i, 100 + i));
  expect(list).toHaveLength(UNKNOWN_SCREENS_LIMIT);
  expect(list[0].at).toBe(130);
});

describe("記下來、存檔", () => {
  const memoryStorage = () => {
    const m = new Map();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  };
  const put = (r, s) => `\x1b[${r + 1};1H\x1b[33m${s}\x1b[m`;
  const comment = (n) => `myself${n}> hi`.padEnd(60) + `12/24 10:0${n} #${n}`;
  const page = "\x1b[H\x1b[2J" + [1, 2, 3, 4].map((n) => put(n + 2, comment(n).padEnd(79))).join("");

  function setup(view = {}) {
    prefs.enableUnknownScreens = true;
    const { buf, feed } = makeTerm(80, 24);
    const texts = feed(page);
    buf.pageState = 3;
    const core = { buf, view: { _articleBoard: "Test", _articleAuthor: "op", _articleTitle: "[公告] 測試", _articleInstanceId: 1, _selfId: "myself1", ...view } };
    const storage = memoryStorage();
    let t = 1000;
    const us = new UnknownScreens(core, { now: () => ++t, storage });
    const settle = () => buf.dispatchEvent(new CustomEvent("screenSettled"));
    return { buf, core, us, settle, texts, storage };
  }

  test("一篇記一次；換一篇再記；清掉就空了", () => {
    const { core, us, settle } = setup();
    settle();
    settle();
    expect(us.list()).toMatchObject([{ board: "Test", title: "[公告] 測試", rows: 4, sig: "9/9 9:9 #9" }]);
    core.view._articleInstanceId = 2;
    settle();
    expect(us.list().map((e) => e.at)).toEqual([1002, 1001]);
    us.clear();
    expect(us.list()).toEqual([]);
  });

  test("信件（檔頭沒有看板）、開關關著、不在文章裡都不記", () => {
    for (const make of [
      () => setup({ _articleBoard: null }),
      () => { const s = setup(); prefs.enableUnknownScreens = false; return s; },
      () => { const s = setup(); s.buf.pageState = 2; return s; },
    ]) {
      const { us, settle } = make();
      settle();
      expect(us.list()).toEqual([]);
    }
  });

  test("存出來的檔重放回去是同一頁；自己的帳號遮掉", () => {
    const { us, settle, texts } = setup();
    settle();
    const json = us.serialize(us.list()[0]);
    expect(json).not.toContain("myself1");
    const file = JSON.parse(json);
    expect(file.meta.unknownScreen).toMatchObject({ board: "Test", rows: 4 });
    const again = makeTerm(file.cassette.cols, file.cassette.rows).feed(b64decode(file.events[0].data));
    expect(again.map((t, r) => (r === 3 ? t.slice(7) : t))).toEqual(texts.map((t, r) => (r === 3 ? t.slice(7) : t)));
    expect(again[3]).not.toContain("myself1");
  });

  test("存著的資料壞掉就當沒有", () => {
    const { us, storage } = setup();
    for (const v of ["{", '{"a":1}', '[null,{"at":1}]']) {
      storage.setItem("pttchrome.unknownScreens.v1", v);
      expect(us.list()).toEqual([]);
    }
  });
});
