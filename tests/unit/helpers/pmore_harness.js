// 真的 EasyReading ＋真的 TermView.accumulatePageLines，對著 pmore 分頁模擬器
// （tests/e2e/helpers/pmore_sim.js）逐幀餵。easy_reading_reverse／easy_reading_term_resize 共用。
import { TermView } from "../../../src/js/term_view";
import { EasyReading } from "../../../src/js/easy_reading";
import { parseStatusRow } from "../../../src/js/string_util";
import { rowToText } from "../../../src/js/comment_parse";
import { createPmoreSim } from "../../e2e/helpers/pmore_sim.js";

const ROWS = 24;
export const PGDN = "\x1b[6~";
export const PGUP = "\x1b[5~";
export const END = "\x1b[4~";

const cell = (ch) => ({
  ch,
  isLeadByte: false,
  getFg: () => 7,
  getBg: () => 0,
});
export const cells = (text) => {
  const row = [];
  for (let i = 0; i < 80; ++i) row.push(cell(text[i] || " "));
  return row;
};

export function setup(simOpts) {
  vi.useFakeTimers();
  const sim = createPmoreSim(simOpts);
  const wire = []; // 已送出、尚未被回應的鍵
  const sent = [];
  let overlaps = 0; // 送鍵當下線上已有未回應的鍵（P4）
  const logs = [];
  const core = {
    connectedUrl: { easyReadingSupported: true },
    debugRecorder: { log: (type, payload) => logs.push({ type, ...payload }) },
    sendMachineBytes(d) {
      if (wire.length) ++overlaps;
      sent.push(d);
      wire.push(d);
      return true;
    },
  };
  const view = Object.create(TermView.prototype);
  let er;
  const buf = {
    rows: (simOpts && simOpts.rows) || ROWS,
    cols: 80,
    cur_y: 0,
    cur_x: 79,
    lines: [],
    pageLines: [],
    prevPageState: 0,
    pageState: 3,
    easyReadingPendingReset: false,
    lineChangeds: new Array((simOpts && simOpts.rows) || ROWS).fill(false),
    changed: false,
    // 真 TermBuf：bytes 寫進 lines 之後，要等 30ms 的 notify 計時器跑 updateCharAttr
    // 才標 isLeadByte；這段空窗 getRowText 回的是沒解碼的 Big5（全形字變兩個亂碼）。
    stale: false,
    getRowText(r) {
      const t = rowToText(this.lines[r]);
      return this.stale ? t.replace(/[^\x00-\x7f]/g, "\u00a1\u00b0") : t;
    },
    addEventListener() {},
    // 與 term_buf.notify 同序：'change' → view.update（redraw → accumulate）→ 'viewUpdate'
    notify() {
      this.stale = false;
      this.pageState = parseStatusRow(this.getRowText(this.rows - 1)) ? 3 : 5;
      this.changed = false;
      er._onChanged();
      if (er._functionMode || this.pageState !== 3) {
        // functionMode／畫面不是文章：redraw 鏡像原生畫面，不累積
      } else {
        view.accumulatePageLines();
        this.prevPageState = 3;
      }
      er._onViewUpdated();
    },
  };
  view.buf = buf;
  view.mainContainer = null;
  view.mainDisplay = { scrollTop: 0, scrollHeight: 100000 };
  view.chh = 20;
  view._accEndRow = null;
  view._lastAccumulatedSig = null;
  view._articleInstanceId = 0;
  view._reverse = null;
  view._reverseResult = null;
  view._mirrorStatusRowToFooter = () => {};
  view.flashListHint = () => {};
  er = new EasyReading(core, view, buf);
  er._enabled = true;

  const writeFrame = (f) => {
    // 畫面是照伺服器當時的列數送來的：多出來的列都被夾到最後一列（後寫的蓋掉先寫的）。
    const n = buf.rows;
    const texts =
      f.texts.length > n
        ? [...f.texts.slice(0, n - 1), f.texts.at(-1)]
        : f.texts;
    buf.lines = Array.from({ length: n }, (_, r) => cells(texts[r] || ""));
    buf.cur_y = Math.min(f.cursor.y, n - 1);
    buf.cur_x = f.cursor.x;
    buf.lineChangeds.fill(true);
    buf.changed = true;
  };
  const deliverFrame = (f) => {
    writeFrame(f);
    buf.notify();
  };
  // 回應線上最早的那個鍵，但**不** notify：停在「bytes 已寫入、notify 計時器還沒跑」。
  const stepUnflushed = () => {
    const resp = sim.press(wire.shift());
    resp.frames.forEach(writeFrame);
    buf.stale = true;
  };
  // 回應線上最早的那個鍵；回傳是否有回應。
  const step = () => {
    const k = wire.shift();
    if (k === undefined) return false;
    const resp = k && k.naws ? sim.resize(k.naws) : sim.press(k);
    if (!resp) return true;
    resp.frames.forEach(deliverFrame);
    return true;
  };
  const pump = (max = 2000) => {
    let i = 0;
    while (wire.length && i++ < max) step();
  };
  // 視窗改高度：App.setTermSize 的順序（buf.resize → NAWS → 好讀接手）。
  const resize = (rows) => {
    const resume = er.planTermResize();
    buf.rows = rows;
    buf.lines = Array.from(
      { length: rows },
      (_, r) => buf.lines[r] || cells(""),
    );
    buf.lineChangeds = new Array(rows).fill(true);
    buf.cur_y = Math.min(buf.cur_y, rows - 1);
    wire.push({ naws: rows });
    er.noteTermResize();
    if (resume) resume();
  };
  const open = () => deliverFrame(sim.screen());
  // 畫面靜止（term_buf._armSettleTimer 的順序）：從 from 變成 to，再發 screenSettled。
  const settle = (from, to = 3) => {
    if (from !== to) {
      Object.assign(buf, { prevSettledPageState: from, settledPageState: to });
      er._onPageStateSettled();
    }
    er._onScreenSettled();
  };
  const key = (k) =>
    er._onKeyDownProcessUI({
      key: k,
      ctrlKey: false,
      altKey: false,
      preventDefault() {},
    });
  const texts = () =>
    buf.pageLines.map((r) => rowToText(r).replace(/\s+$/, ""));
  const expected = () => sim.allRows();
  return {
    sim,
    er,
    view,
    buf,
    wire,
    sent,
    logs,
    step,
    stepUnflushed,
    pump,
    resize,
    open,
    settle,
    key,
    texts,
    expected,
    get overlaps() {
      return overlaps;
    },
  };
}
