// 好讀累積長頁增量標註的「前沿快路徑」（src/js/screen_annotations.js 的 fastFrom ／
// annotationFrontier，docs/easy-reading.md「長頁分塊」支柱 C）。
//
// 快路徑讓每頁只算前沿之後的列：前綴的最終標註（含推文合併、跨行網址的裝飾）整段
// 沿用上一幀的物件。它最怕的是**前沿算錯**——某個跨列耦合其實會被新列改到前沿之前的
// 列，結果就是靜默畫出過期的標註（推文合併少一則、跨行網址斷掉、文末補白不消失）。
// 所以這裡用「固定種子的隨機文章 × 隨機頁長逐頁 append」逐幀對照「同一份 lines 從頭
// 全量算」，任何一幀任何一列不同就紅。素材刻意把每一種跨列耦合都放到頁邊界附近：
//   同作者推文 run 跨頁、黑名單列夾在 run 中間（透明）、推文區裡的非推文列（斷 run）、
//   內文跨行網址鏈（兩列與三列）、文末空白列（手機補白）、AI 候選（裸網域／灰色修復）、
//   圖文塊（前言段）。
// 另外鎖兩件事：快路徑真的有走到（否則這支測試等於只測了全量路徑），以及前綴
// 真的是上一幀同一批物件（renderer 的節點快路徑靠這個身分）。
import { row, seg, color } from "./helpers/screen_fixtures";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { spliceShape } from "../../src/js/screen_annotate_cache";

// 決定性 PRNG（mulberry32）。
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAXCOL = 77; // pmoreMaxCol(80)
// pmore 給引言行（含折下來的續行）上的顏色：ANSI_COLOR(0;36)。
const QUOTE_CYAN = color(6, 0);
const pad80 = (s) => row(seg(s.padEnd(80).slice(0, 80)));
const push = (type, uid, text, mm) =>
  row(seg(type + " " + uid + ": " + text, color(2, 0)), seg("  08/09 22:" + mm));
// 真實 PTT 推文的形狀：時間戳靠右，最後一格剛好落在 maxcol（是 URL 字元）。這種列對
// 跨行網址偵測是 skip 列，前沿不可因為它「寫滿 maxcol」就當成還開著的網址鏈
// （回歸：真 app 裡每一則推文都把前沿拉回第一則推文，快路徑從不生效）。
const pushFull = (type, uid, text, mm) => {
  const head = type + " " + uid + ": " + text;
  let cols = 0;
  for (const ch of head) cols += ch.charCodeAt(0) > 0x7f ? 2 : 1; // 全形 2 欄
  return row(
    seg(head, color(2, 0)),
    seg(" ".repeat(Math.max(1, MAXCOL + 1 - 11 - cols)) + "08/09 22:" + mm),
  );
};

// 一條被切成 k 列的內文網址：左片段收在 maxcol，中段整列寫滿，末段不滿。
function wrappedUrl(r, k) {
  const out = [];
  const left = "https://www.ptt.cc/bbs/Test/M.17880" + Math.floor(r() * 1e5) + ".A.";
  out.push(pad80(" ".repeat(MAXCOL + 1 - left.length) + left));
  for (let i = 0; i < k - 2; ++i) out.push(pad80("x".repeat(MAXCOL + 1)));
  out.push(pad80("ABC.html"));
  return out;
}

// 同一條網址被 server 以 OSC 8 送成 k 列（PTT 2026-09-30 起；pmore 折行／作者硬斷行時
// 每一列各自帶同一個完整 href）：左段收在 maxcol、中段整列、末段不滿。
function oscWrapped(r, k) {
  const href = "https://img.example.com/p/" + Math.floor(r() * 1e5) + ".png";
  const mark = (rw, from, to) => {
    for (let i = from; i < to; ++i) rw[i].hyperlink = href;
    return rw;
  };
  const out = [mark(pad80("圖 " + "a".repeat(MAXCOL + 1 - 3)), 3, MAXCOL + 1)];
  for (let i = 0; i < k - 2; ++i) out.push(mark(pad80("b".repeat(80)), 0, 80));
  out.push(mark(pad80("c.png"), 0, 5));
  return out;
}

function makeArticle(seed, total, fullPush = false, quotes = false, osc = false) {
  const r = rng(seed);
  const rows = [
    pad80("作者  poster (暱稱) 看板  Test"),
    pad80("標題  [測試] 前沿快路徑"),
    pad80("時間  Sat Aug  9 22:00:00 2026"),
    pad80(""),
  ];
  // 前言段：圖＋說明（圖文塊）、跨行網址、裸網域
  for (let i = 0; i < 3; ++i) {
    rows.push(pad80("https://i.imgur.com/cap" + i + ".jpg"));
    rows.push(pad80("說明第 " + i + " 段"));
    rows.push(pad80(""));
  }
  rows.push(...wrappedUrl(r, 2));
  rows.push(pad80("看看 example.com 這個站"));
  // 長引言（P106）：只在 quotes 組出現（不多抽亂數，其他組的種子序列不變）。
  if (quotes) {
    rows.push(pad80("※ 引述《someone (某人)》之銘言："));
    for (let q = 0; q < 7; ++q) rows.push(pad80(": 前言引言第 " + q + " 行"));
  }
  rows.push(pad80("--"));
  rows.push(pad80("※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4"));
  const authors = ["alpha1", "alpha1", "beta22", "badguy", "gamma3", "poster"];
  let uid = "alpha1";
  let i = 0;
  while (rows.length < total) {
    const x = r();
    const mm = String((i++ % 59) + 1).padStart(2, "0");
    if (fullPush) {
      // 整段都是真實形狀的推文（含黑名單）：最接近一般熱門文的推文區。
      if (r() < 0.4) uid = authors[Math.floor(r() * authors.length)];
      // 每 7 則提到一次自己（enhance.selfId）：不多抽亂數，種子序列不變。
      rows.push(pushFull(r() < 0.8 ? "推" : "→", uid, (i % 7 ? "留言 " : "@gamma3 留言 ") + i, mm));
    } else if (x < 0.55) {
      // 同作者機率高 ⇒ run 會跨頁
      if (r() < 0.4) uid = authors[Math.floor(r() * authors.length)];
      const t = r() < 0.08 ? "看 example.org 吧" : r() < 0.05 ? "https: //i.imgur.com/fx" + i + ".png" : (i % 7 ? "留言 " : "gamma3 你看 ") + i;
      rows.push((fullPush || r() < 0.5 ? pushFull : push)(r() < 0.8 ? "推" : "→", uid, t, mm));
    } else if (x < 0.62) {
      rows.push(push("推", "badguy", "黑名單 " + i, mm));
    } else if (x < 0.72) {
      if (quotes) {
        // 引言段長度 1～9 行，常常剛好被頁界切開（下一頁再變長、收不收會變）。
        const k = 1 + Math.floor(r() * 9);
        // 每三段有一段的引言行太長、被 pmore 折到下一列（續行沒有「: 」，靠引言色接回同一段；
        // quote_collapse.isQuoteWrapContinuation）。用 i 決定、不抽亂數 ⇒ 其他組的種子序列不變。
        const wrap = i % 3 === 0;
        for (let q = 0; q < k; ++q) {
          if (!wrap) rows.push(pad80(": 引言 " + i + "-" + q));
          else {
            rows.push(row(seg((": 引言 " + i + "-" + q + " ").padEnd(MAXCOL + 1, "長"), QUOTE_CYAN)));
            rows.push(row(seg("續行 " + i + "-" + q, QUOTE_CYAN)));
          }
        }
      } else rows.push(pad80("edit reply line " + i));
    } else if (x < 0.8) {
      const k = r() < 0.5 ? 2 : 3;
      rows.push(...(osc ? oscWrapped(r, k) : wrappedUrl(r, k)));
    } else if (x < 0.86) {
      rows.push(pad80(""));
    } else if (x < 0.93) {
      // 新格式推文（post.svc）：標頭＋`│` 內容列，黑名單要連內容列一起藏 ⇒ 跨列狀態
      // （ModernCommentThread）跟著增量快取走，必須與全量重算一致。
      const who = r() < 0.4 ? "badguy" : authors[Math.floor(r() * authors.length)];
      const k = 1 + Math.floor(r() * 3);
      if (i % 2) {
        rows.push(pad80("[" + i + "] " + who + "                     10/16/2026 13:" + mm));
        for (let j = 0; j < k; ++j) rows.push(pad80("│新格式內容 " + i + "-" + j + (j === 1 ? " GAMMA3" : "")));
      } else {
        // ea9fe3d6 之後的經典醒目：「推 id: 內容 … [N]」＋續行重複「→ id: 」（不多抽亂數，種子序列不變）。
        const head = "推 " + who + ": 新格式內容 " + i;
        rows.push(pad80(head + " ".repeat(Math.max(1, 50 - head.length)) + "10/16/2026 13:" + mm + " [" + i + "]"));
        for (let j = 1; j < k; ++j) rows.push(pad80("→ " + who + ": 續行 " + i + "-" + j + (j === 1 ? " GAMMA3" : "")));
      }
    } else {
      rows.push(push("推", uid, "接續 " + i, mm));
    }
  }
  return rows.slice(0, total);
}

const enhanceFor = (o) => ({
  blacklist: new Set(["badguy"]),
  titleBlacklist: [],
  showFloorNumbers: true,
  highlightAuthor: true,
  articleAuthor: "poster",
  // 自己的推文／提到我（P12）：逐列判斷，跨列只經過新格式的 thread 與合併塊。
  selfId: "gamma3",
  autoFixUrl: o.autoFixUrl,
  bareDomainLink: true,
  enableXMention: true,
  mergeSameAuthorComments: o.merge,
  commentCards: o.cards,
  modernCommentCards: o.cards,
  pageState: 3,
  easyReading: true,
  dropHidden: true,
  stableRows: true,
  articleId: 1,
  // 推文篩選（P29）：「略過 N 則」是跨列的累計，尾端那串由前沿的 filter 選項留給下一幀。
  commentFilter: o.filter || null,
  // 長引言收起（P106）：尾端那一段下一頁可能再變長，由前沿的 quote 選項留給下一幀。
  quoteCollapse: !!o.quotes,
});

// 序列化：函式（onClick 閉包、TermChar 方法）略過，其餘逐欄比。
const ser = (v) =>
  JSON.stringify(v, (k, x) => (typeof x === "function" ? undefined : x));
// 逐列比對的快路徑：回 true ⇒ ser(a) === ser(b)（同樣略過函式與 undefined、欄位順序也要一樣）；
// 任何一點不同就回 false，由 ser 給定論與差異內容。每列都 ser 兩份會佔掉整支測試近一半時間。
const plain = (v) => (typeof v === "function" ? undefined : v);
const definedKeys = (o) => Object.keys(o).filter((k) => plain(o[k]) !== undefined);
const sameSer = (x, y) => {
  const a = plain(x);
  const b = plain(y);
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameSer(v, b[i]));
  if (Array.isArray(b) || a.toJSON || b.toJSON) return false;
  const ka = definedKeys(a);
  const kb = definedKeys(b);
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameSer(a[k], b[k]));
};
const extras = (a) => ({
  hasLitHidden: a.hasLitHidden,
  hasErasedHidden: a.hasErasedHidden,
  imageCaptionBlockCount: a.imageCaptionBlockCount,
  captionMaxCols: a.captionMaxCols,
  domainCandsSig: a.domainCandsSig,
  fixCandsSig: a.fixCandsSig,
  domainCands: ser(a.domainCands),
  fixCands: ser(a.fixCands),
});

const OPTION_SETS = [
  { merge: true, autoFixUrl: true, cards: false, mergeCaption: "imageFirst" },
  { merge: true, autoFixUrl: true, cards: true, mergeCaption: null },
  { merge: false, autoFixUrl: true, cards: true, mergeCaption: null },
  { merge: true, autoFixUrl: false, cards: false, mergeCaption: "captionFirst" },
  { merge: true, autoFixUrl: true, cards: false, mergeCaption: null, fullPush: true },
  { merge: true, autoFixUrl: true, cards: false, mergeCaption: null, filter: "alpha1" },
  { merge: false, autoFixUrl: false, cards: true, mergeCaption: null, filter: "poster" },
  // P38：「略過 N 則」點開的串（隔一串展開一串）。展開的列改成 filterShown、仍算同一串。
  { merge: true, autoFixUrl: true, cards: false, mergeCaption: null, filter: "alpha1", expand: true },
  // P106：長引言收起（含隔一段展開一段）。
  { merge: true, autoFixUrl: true, cards: false, mergeCaption: null, quotes: true },
  { merge: false, autoFixUrl: true, cards: true, mergeCaption: null, quotes: true, quoteExpand: true },
  // OSC 8 跨列連結鏈（server 指定，不受「自動修復網址」開關影響）。
  { merge: true, autoFixUrl: false, cards: false, mergeCaption: null, osc: true },
  { merge: false, autoFixUrl: true, cards: true, mergeCaption: null, osc: true },
];

// 全文先算一次，每隔一段取那段的 quoteKey 當「使用者點開過的」。
const expandedQuoteKeys = (full, o) => {
  const { annotations } = computeAnnotations(full, enhanceFor(o), o.mergeCaption, false, {}, {}, {}, null, null);
  const keys = annotations.filter((a) => a && a.quoteSkip).map((a) => a.quoteKey);
  return keys.filter((_, i) => i % 2 === 0);
};

// 全文先算一次，每隔一串取那串的 key（第一列文字）當「使用者點開過的」。
const expandedKeys = (full, o) => {
  const { annotations } = computeAnnotations(full, enhanceFor(o), o.mergeCaption, false, {}, {}, {}, null, null);
  const keys = annotations.filter((a) => a && a.filterSkip).map((a) => a.filterSkipKey);
  return keys.filter((_, i) => i % 2 === 0);
};

test("正向對照：隨機文章裡 ea9fe3d6 形的新格式推文（「推 id: … [N]」＋「→ id: 」續行）真的被認出來", () => {
  const o = OPTION_SETS[0];
  const { annotations } = computeAnnotations(makeArticle(31, 700), enhanceFor(o), o.mergeCaption, false, {}, {}, {}, null, null);
  // 「│」續行的內容欄是 2～3；「→ id: 」續行是 3＋id 長＋2 ≥ 9
  expect(annotations.filter((a) => a && a.modernBody && a.modernBodyCol >= 9).length).toBeGreaterThan(2);
  // 黑名單那一則的「→ badguy: 」續行一起藏
  expect(annotations.filter((a) => a && a.modernBody && a.hidden).length).toBeGreaterThan(2);
});

describe("前沿快路徑：逐頁 append 與全量重算逐列相同", () => {
  for (const [oi, o] of OPTION_SETS.entries()) {
    for (const seed of [1, 7, 42]) {
      test(`選項組 ${oi}／種子 ${seed}`, () => {
        const full = makeArticle(seed * 31 + oi, 700, !!o.fullPush, !!o.quotes, !!o.osc);
        if (o.osc) {
          // 正向對照：OSC 鏈真的有被認出來（只有最後一段掛預覽）
          const { annotations } = computeAnnotations(full, enhanceFor(o), o.mergeCaption, false, {}, {}, {}, null, null);
          const parts = annotations.flatMap((a) => (a && a.wrapUrls) || []);
          expect(parts.filter((p) => p.href.startsWith("https://img.example.com/") && !p.preview).length).toBeGreaterThan(5);
        }
        const enhance = enhanceFor(o);
        if (o.quotes) {
          // 正向對照：真的有收起的段
          const { annotations } = computeAnnotations(full, enhance, o.mergeCaption, false, {}, {}, {}, null, null);
          expect(annotations.filter((a) => a && a.quoteSkip).length).toBeGreaterThan(2);
          // 折行續行真的被收進引言段（不是被當成回文把段切斷）
          const hiddenWraps = full.filter(
            (rw, k) => annotations[k] && annotations[k].quoteHidden && rw[0].ch === "\xc4" && rw[1].ch === "\xf2", // 「續」
          );
          expect(hiddenWraps.length).toBeGreaterThan(0);
        }
        if (o.quoteExpand) {
          enhance.quoteExpanded = expandedQuoteKeys(full, o);
          expect(enhance.quoteExpanded.length).toBeGreaterThan(1);
        }
        if (o.expand) {
          enhance.commentFilterExpanded = expandedKeys(full, o);
          // 正向對照：真的有展開到東西
          expect(enhance.commentFilterExpanded.length).toBeGreaterThan(2);
        }
        const r = rng(seed);
        let prev = null; // { lines, cache, annotations }
        let fastFrames = 0;
        let frames = 0;
        let maxTail = 0;
        for (let end = 20; ; ) {
          const lines = full.slice(0, end);
          let reuse = null;
          let shape = null;
          if (prev) {
            shape = spliceShape(prev.lines, lines);
            if (shape && shape.removed === 0 && shape.suffix === 0) reuse = prev.cache;
            else shape = null;
          }
          const inc = computeAnnotations(lines, enhance, o.mergeCaption, false, {}, {}, {}, reuse, shape);
          const ref = computeAnnotations(lines, enhance, o.mergeCaption, false, {}, {}, {}, null, null);
          for (let row = 0; row < lines.length; ++row) {
            if (sameSer(inc.annotations[row], ref.annotations[row])) continue;
            const a = ser(inc.annotations[row]);
            const b = ser(ref.annotations[row]);
            if (a !== b) expect({ end, row, a }).toEqual({ end, row, a: b });
          }
          expect(extras(inc.annotations)).toEqual(extras(ref.annotations));
          if (inc.stablePrefix > 0) {
            ++fastFrames;
            maxTail = Math.max(maxTail, lines.length - inc.stablePrefix);
            // 只在不同時才叫 expect：一條測試有上萬列，expect 本身就要好幾秒。
            for (let row = 0; row < inc.stablePrefix; ++row)
              if (inc.annotations[row] !== prev.annotations[row]) expect(inc.annotations[row]).toBe(prev.annotations[row]);
          }
          ++frames;
          prev = { lines, cache: inc.cache, annotations: inc.annotations };
          if (end >= full.length) break;
          end = Math.min(full.length, end + 1 + Math.floor(r() * 30));
        }
        // 正向對照：快路徑真的有走到（推文區開始之後幾乎每一幀都該走）
        expect(fastFrames).toBeGreaterThan(frames * 0.5);
        expect(maxTail, "快路徑每幀重算的尾段應是常數級").toBeLessThan(120);
        // 對照組每幀都全量重算（刻意 O(n²)）：單跑 ~1–2s，整批 unit 吃滿 CPU 時量過 6.4s，
        // 預設 5000ms 會偶發紅。純計算、無等待，給明確預算。
      }, 30000);
    }
  }
});

describe("前沿的邊界情形", () => {
  const o = OPTION_SETS[0];
  const run = (lines, steps) => {
    let prev = null;
    let out = null;
    for (const end of steps) {
      const ls = lines.slice(0, end);
      const shape = prev ? spliceShape(prev.lines, ls) : null;
      out = computeAnnotations(ls, enhanceFor(o), o.mergeCaption, false, {}, {}, {}, prev ? prev.cache : null, shape);
      prev = { lines: ls, cache: out.cache };
    }
    return out;
  };

  test("還沒出現任何推文（圖文塊未定型）⇒ 不走快路徑", () => {
    const lines = makeArticle(3, 40).slice(0, 12);
    const out = run(lines, [6, 9, 12]);
    expect(out.stablePrefix).toBe(0);
  });

  test("run 跨頁：上一頁最後一則與下一頁第一則同作者 ⇒ 合併塊涵蓋兩頁", () => {
    const head = makeArticle(5, 40).slice(0, 19);
    const tail = [];
    for (let i = 0; i < 6; ++i) tail.push(push("推", "zeta99", "第 " + i + " 則", "0" + i));
    const lines = head.concat(tail);
    const out = run(lines, [head.length + 3, lines.length]);
    expect(out.stablePrefix).toBeGreaterThan(0);
    const first = head.length;
    expect(out.annotations[first].mergeCommentRun).toBeTruthy();
    for (let i = 1; i < 6; ++i) expect(out.annotations[first + i].mergedIntoComment).toBe(first);
  });

  test("合併塊裡任一則提到我 ⇒ 整塊（run 首列）mentionsSelf；都沒提到 ⇒ 沒有", () => {
    const head = makeArticle(5, 40).slice(0, 19);
    const tail = [
      push("推", "zeta99", "第一則", "01"),
      push("推", "zeta99", "叫一下 gamma3", "02"),
      push("推", "zeta99", "第三則", "03"),
      push("推", "omega1", "別人", "04"),
    ];
    const out = run(head.concat(tail), [head.length + tail.length]);
    const first = head.length;
    expect(out.annotations[first].mergeCommentRun).toBeTruthy();
    expect(out.annotations[first].mentionsSelf).toBe(true);
    expect(out.annotations[first + 3].mentionsSelf).toBeUndefined();
  });

  test("跨行網址鏈跨頁：左片段在上一頁最後一列 ⇒ 下一頁接上後三列同一條連結", () => {
    // 要含簽名線與推文（圖文塊定型）快路徑才會走；最後一幀斷言它真的走了。
    const head = makeArticle(9, 40).slice(0, 19).concat([push("推", "omega1", "x", "01")]);
    const chain = wrappedUrl(rng(1), 3);
    const lines = head.concat(chain, [pad80("after")]);
    const out = run(lines, [head.length, head.length + 1, head.length + 2, lines.length]);
    expect(out.stablePrefix).toBeGreaterThan(0);
    const hrefs = [0, 1, 2].map((k) => {
      const w = out.annotations[head.length + k].wrapUrls;
      return w && w[0].href;
    });
    expect(hrefs[0]).toBeTruthy();
    expect(new Set(hrefs).size).toBe(1);
  });

  test("OSC 8 連結鏈跨頁（自動修復網址關閉）：上一頁的左段在下一頁接上後不再掛預覽", () => {
    const oo = { ...o, autoFixUrl: false };
    const head = makeArticle(9, 40).slice(0, 19).concat([push("推", "omega1", "x", "01")]);
    const chain = oscWrapped(rng(1), 3);
    const lines = head.concat(chain, [pad80("after")]);
    let prev = null;
    let out = null;
    for (const end of [head.length + 1, head.length + 2, lines.length]) {
      const ls = lines.slice(0, end);
      const shape = prev ? spliceShape(prev.lines, ls) : null;
      out = computeAnnotations(ls, enhanceFor(oo), oo.mergeCaption, false, {}, {}, {}, prev ? prev.cache : null, shape);
      prev = { lines: ls, cache: out.cache };
    }
    expect(out.stablePrefix).toBeGreaterThan(0);
    const w = [0, 1, 2].map((k) => out.annotations[head.length + k].wrapUrls);
    expect(w.map((x) => x && x.length)).toEqual([1, 1, 1]);
    expect(new Set(w.map((x) => x[0].href)).size).toBe(1);
    expect(w.map((x) => x[0].preview)).toEqual([false, false, true]);
  });
});
