// 長推文一鍵發送的**送出端**純邏輯（無 DOM／無網路，unit 守護：
// tests/unit/long_push_split.test.js）。
//
// 一次打一大段話 → 依 PTT 單則推文的 Big5 byte 上限自動分段 → 由
// long_push_session.js 逐則送出。這裡只負責「算得出來」的部分：字元過濾、
// 長度上限、分段。
//
// **讀畫面的那一半在 push_screen.js**（classifyPushScreen／detectIpLogged 等）：
// 那是「server 這一幀在等什麼」的通用知識，圖片上傳（image_upload.js 決定網址
// 要送進推文列還是只複製）也在用，不是長推文專屬。
//
// 詳見 docs/long-push.md 與 docs/pttbbs-screen-protocol.md §11.3。

import { isPttDrawable } from './string_util';
import { SCHEME_RE, URL_CHAR_RE } from './url_join';

// 型別選單的按鍵（bbs.c#comment 的型別選單：vkey() 取一個 byte，'1'..'3' → RECTYPE_GOOD/
// BAD/ARROW，非數字一律 RECTYPE_DEFAULT ＝ 推）。
export const PUSH_TYPE_KEY = { push: '1', boo: '2', arrow: '3' };

// 型別的**原生配色**。出處 bbs.c#comment 的 ctype_attr：
//   推 ANSI_COLOR(1;33) 亮黃 / 噓 ANSI_COLOR(1;31) 亮紅 / → ANSI_COLOR(1;37) 亮白
// 同一組同時用在型別選單與推文輸入列的前綴（都在 bbs.c#comment），也就是
// 使用者按 X 之後**親眼看到**的那一行。term.ptt.cc 送來的 bytes 實錄（含 \e[1m 已
// 開著所以選單上只補 33/31）見 docs/long-push.md「型別配色」。
//
// **刻意不是**文章裡已送出推文列的那一組（comments.c#FormatCommentString 的
// ctype_attr2 = {1;37, 1;31, 1;31}，噓與 → 同色）：這個浮層取代的是型別選單，
// 不是推文列。
//
// 色碼＝term_buf.js `termColors` 的 bright 槽位 11 / 9 / 15，與終端機自己畫出來的
// 完全同一份。這裡刻意不 import term_buf（DOM 耦合的大模組，會把整條依賴鏈的冷
// 載入成本加到每個用到 long_push.js 的 unit test 上），一致性改由
// tests/unit/long_push_type_color.test.js 守。
export const PUSH_TYPE_COLOR = {
  push: '#ffff00',
  boo: '#ff0000',
  arrow: '#ffffff'
};

// ---------------------------------------------------------------------------
// 字元過濾
// ---------------------------------------------------------------------------

// u2b（string_util.js:103）對轉不出 Big5 的字元回 '\xFF\xFD'（emoji 是最常見的
// 來源）。0xFF 的 telnet IAC 問題**已在傳輸層修掉**（telnet.js#_sendEscaped 對
// 資料路徑加倍，守護 tests/unit/telnet_iac.test.js），所以這裡過濾的理由只剩
// 顯示：那些字 PTT 畫不出來，而使用者不會知道自己打的字被吃了 ⇒ 送出前先濾掉，
// 並把濾掉了什麼告訴使用者。
//
// 從別的程式貼進來的空白（不換行空白、全形以外的各種寬度）與行分隔字元也轉不出 Big5，直接濾掉的話前後
// 的字會黏在一起，列「顯示不出來的字」時又看不到空白 ⇒ 換成一般空白與換行，不算濾掉。
const plainSpaces = (s) => s.replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f]/g, ' ').replace(/[\u2028\u2029]/g, '\n');

export function stripNonBig5(text) {
  const src = plainSpaces(String(text == null ? '' : text));
  let out = '';
  const dropped = [];
  for (let i = 0; i < src.length; ++i) {
    const ch = src.charAt(i);
    // 換行留給分段當強制斷點，其餘控制字元一律丟（ESC 進 vgetstring 會變成
    // escape sequence，見 string_util.PASTE_ESC_CHAR 的說明）。
    if (ch === '\n' || ch === '\r') {
      out += '\n';
      continue;
    }
    if (ch < ' ' || ch === '\x7f') {
      dropped.push(ch);
      continue;
    }
    if (ch < '\x80') {
      out += ch;
      continue;
    }
    // surrogate pair（emoji）：兩個 code unit 都轉不出 Big5，各自被丟掉一次，
    // 但對使用者只是「一個字不見了」——合成回原字再記錄。
    const code = src.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      dropped.push(src.substr(i, 2));
      ++i;
      continue;
    }
    // Big5 收不下、server 又畫不出來（UTF-8 內部的 server 畫得出，見 isPttDrawable）。
    if (!isPttDrawable(ch)) {
      dropped.push(ch);
      continue;
    }
    out += ch;
  }
  return { text: out, dropped };
}

// stripNonBig5 之後，非 ASCII 的字元一定是 Big5 雙 byte 字 ⇒ 不必再查表。
export function big5ByteLength(text) {
  let n = 0;
  for (let i = 0; i < text.length; ++i) n += text.charAt(i) < '\x80' ? 1 : 2;
  return n;
}

// ---------------------------------------------------------------------------
// 長度上限
// ---------------------------------------------------------------------------

// **權威來源是畫面**：推文輸入列的反白欄寬就是 maxlength（vgetstring 的 len，
// term_buf.inputFieldWidth 量），有它就直接用——IP 欄、id 長度、BRD_ALIGNEDCMT 的
// id 補寬、小天使暱稱、term.ptt.cc 私有的格式差異全都已經算進去了。
// IP 板 36 格、非 IP 板 51 格
// （id 10 字），與下面公式逐位吻合。
//
// 量不到欄寬時才退回公式（舊版 bbs.c#recommend；upstream 4784fab4 改由 bbs.c#comment 呼叫
// bof 的 bof_bbs_comment_width(myid, logIP) 計算，下列數字未對新版重驗）：
//   maxlength = 78 - 3(lead) - 6(date) - 1(space) - 6(time)      = 62
//               [- 15 if (BRD_IPLOGRECMD || isGuest)]            → 47
//               - strlen(myid)
// BRD_ALIGNEDCMT 板（bbs.c#comment 的 aligncmt）先把 id 補成 `%-*s` IDLEN 才
// strlen ⇒ 扣的永遠是 12，不是 id 實際長度（alignedCmt）。
// term.ptt.cc 的私有版本在 ':' 後多一格空白，實測比上游少一格
// （docs/pttbbs-screen-protocol.md §11.1／§12）⇒ 61 / 46。upstream 7e78409 也併進了這格空白。
// vgetstring 的 size check 是 `iend+1 >= len → bell()`（舊版 vtuikit.c#vgetstring；upstream 4784fab4 的
// vgetstring_sz 改成 `max_bytes - rt.iend < mblen + 1 → bell()`，同樣留一個 byte 給 NUL）
// ⇒ 真正打得進去的是 maxlength - 1 bytes。
//
// 新留言系統（CONFIG_NEST，modern）的單行輸入列：vtuikit.c#vtextarea 的寬度是 COMMENT_LINE_LEN（60），
// 只有螢幕放不下（80 － id 寬 － 4）才縮 ⇒ 80 欄、id 最長 12 一律 60；vta_line 的 vgetstring len＝寬度＋1，
// 反白欄寬－1 的算法照樣成立。打超過寬度的那一個字會把輸入切進多行文字區（Enter 變換行）⇒ 一定不能超過。
export const MODERN_COMMENT_LINE_LEN = 60;
export function pushMaxBytes(opts) {
  const o = opts || {};
  if (o.fieldWidth >= 2) return o.modern ? Math.min(o.fieldWidth - 1, MODERN_COMMENT_LINE_LEN) : o.fieldWidth - 1;
  if (o.modern) return MODERN_COMMENT_LINE_LEN;
  // 拿不到 id 就用 IDLEN 保守估；對齊推文板一律扣 IDLEN。
  const idLen = o.alignedCmt ? 12 : (o.userId || '').length || 12;
  const base = o.ipLogged === false ? 61 : 46; // 判不出來時當 IP 板（較短＝安全）
  return Math.max(1, base - idLen - 1);
}

// ---------------------------------------------------------------------------
// 分段
// ---------------------------------------------------------------------------

// 文字裡的網址位置 [{start, end})。零件與 url_join.js 共用（SCHEME_RE / URL_CHAR_RE），
// **不另寫 regex**——圖片上傳當年自己寫底列 regex 的分歧實錄見 docs/image-upload.md。
//
// 為什麼分段要知道網址在哪：切斷一條網址＝PTT 上兩則各一半，圖**永遠開不起來**
// （url_wrap.js 那套跨列接合是「讀」別人推文用的，救不了自己送出去的）。而
// BREAK_AFTER_RE 裡就含 . 和 :（見下方），不保護的話回退找斷點會直接停在
// https://i.urusai.cc/ab.png 的 . 後面，把網址剖成兩半。
export function findUrlSpans(text) {
  const src = String(text == null ? '' : text);
  const spans = [];
  for (let i = 0; i < src.length; ) {
    // 便宜的前置守門：scheme 只可能從 h/f/t 開頭（https／http／ftp／telnet）。
    const c = src.charAt(i).toLowerCase();
    if ((c !== 'h' && c !== 'f' && c !== 't') || !SCHEME_RE.test(src.slice(i))) {
      ++i;
      continue;
    }
    let end = i;
    while (end < src.length && URL_CHAR_RE.test(src.charAt(end))) ++end;
    spans.push({ start: i, end });
    i = end;
  }
  return spans;
}

// abs 這個位置是不是落在某條網址的**內部**（兩端不算：切在網址前或網址後都沒問題）。
function urlSpanAround(spans, abs) {
  for (const s of spans) if (s.start < abs && abs < s.end) return s;
  return null;
}

// 優先在這些字元「之後」斷（使用者定案：優先標點／空白斷，不加 (1/3) 序號）。
const BREAK_AFTER_RE = /[\s,.;:!?)\]}，、。；：！？）」』】》〉…]/;
// 回退找斷點時最多讓一段短掉幾成——找太遠會切出一堆碎段。
const MAX_BACKTRACK_RATIO = 0.35;

// text（已過 stripNonBig5）→ 每則推文 { text, end }，end ＝「原文消費到哪個 index」
// （exclusive）。狀態機拿它推進位移，所以「尚未送出的內容」永遠是**原文的一段
// slice**——中途取消時複製給使用者的就是他原本打的字，不是被切開又接回去的版本；
// 長度上限中途變動（long_push_session 會用畫面校正它）時，也只要拿剩下那段重切，
// 段落不會愈接愈碎。
//
// maxBytes ＝ pushMaxBytes()。段末若是全形字會再自動少收 1 byte：vgetstring 的
// DBCS 保護是 `c > 0x80 && vkey_is_ready() && len - iend < 3 → vkey_purge()`
// （舊版 vtuikit.c#vgetstring；upstream 4784fab4 的 vgetstring_sz 已改成整字組裝、
// 不再 vkey_purge，線上私有版是否已換未驗，保守照舊）——Big5 的第二個 byte 常常也 > 0x80，一旦踩到，purge 會把
// 後面那個 Enter 一起清掉 ⇒ 推文停在輸入列，整條序列卡死。少收一個 byte 換免疫。
export function splitPushSpans(text, maxBytes) {
  const limit = Math.max(2, maxBytes | 0);
  const src = String(text == null ? '' : text);
  const urlSpans = findUrlSpans(src);
  const out = [];
  let pos = 0;
  for (;;) {
    const nl = src.indexOf('\n', pos);
    const lineEnd = nl < 0 ? src.length : nl;
    let cursor = pos;
    while (cursor < lineEnd) {
      const line = src.slice(cursor, lineEnd);
      // 1. 先吃到「不超過上限」為止。
      let bytes = 0;
      let end = 0;
      while (end < line.length) {
        const w = line.charAt(end) < '\x80' ? 1 : 2;
        if (bytes + w > limit) break;
        bytes += w;
        ++end;
      }
      // 2. 段末是全形字時保留 1 byte 餘裕（見上面的 vkey_purge 說明）。**這一行最後一則也算**：
      //    每一則都是「內容＋\r」同一包送出，最後一則剛好塞滿時 \r 一樣會被清掉。
      if (bytes === limit && line.charAt(end - 1) >= '\x80')
        --end;
      // 2.5 切點落在網址內部 → 退到該網址的**起點**，讓整條網址落進下一則。
      //     這只是「盡量」：網址起點在 cursor 之前（＝這一則就是從網址中間開始的，
      //     也就是網址本身比單則上限還長）時退不動，只能照 step 1 硬切繼續前進
      //     ——退到 cursor 等於原地不動，會變成無限迴圈。LongPushModal 會事先
      //     警告這種網址（使用者 2026-09-02 拍板：硬切＋警告，不擋送出）。
      const cutSpan =
        end < line.length ? urlSpanAround(urlSpans, cursor + end) : null;
      const protectedByUrl = !!cutSpan && cutSpan.start > cursor;
      if (protectedByUrl) end = cutSpan.start - cursor;
      // 3. 還有剩 → 往回找標點／空白斷點，切在它後面。網址內部的 . 與 : 不算斷點
      //    （切在那裡就是把網址剖成兩半）。
      if (!protectedByUrl && end < line.length) {
        const floor = Math.max(1, Math.ceil(end * (1 - MAX_BACKTRACK_RATIO)));
        for (let k = end; k >= floor; --k) {
          if (urlSpanAround(urlSpans, cursor + k)) continue;
          if (BREAK_AFTER_RE.test(line.charAt(k - 1))) {
            end = k;
            break;
          }
        }
      }
      if (end <= 0) end = 1; // 保底：單一字元就比上限長時也要前進
      const seg = line.slice(0, end).trim();
      // 斷點後的空白是分隔符，跟著上一段一起消費掉。
      let next = cursor + end;
      while (
        next < lineEnd &&
        (src.charAt(next) === ' ' || src.charAt(next) === '\t')
      )
        ++next;
      if (seg) out.push({ text: seg, end: next });
      cursor = next;
    }
    if (nl < 0) break;
    pos = lineEnd + 1;
  }
  return out;
}

// 只要內容、不要位移時的便利包裝。
export function splitPushSegments(text, maxBytes) {
  return splitPushSpans(text, maxBytes).map((s) => s.text);
}

// ---------------------------------------------------------------------------
// 新留言系統（CONFIG_NEST）：一則多行留言
// ---------------------------------------------------------------------------
//
// vtuikit.c#vtextarea（bbs.c#comment 的 opts：max_rows＝COMMENT_MAX_LINES 15、width＝COMMENT_LINE_LEN 60、
// paragraphs）：文字是一段一段（Enter 分段），每段照 common/sys/string.c#mbs_wrap_row 折成寬度 width 的列
// ——像終端機一樣**任何地方都能折**（英文字中間也折），只有雙寬字不拆；空段也佔一列。總列數超過 max_rows
// 時那個字打不進去（vta_splice 回 false ⇒ bell，字被吞掉）⇒ 每則一定要 ≤ 15 列。
// 送出的是段落（不是折好的列），網頁版寬度夠時會接回去 ⇒ 一段裡的軟折行不會切斷網址。
export const MODERN_COMMENT_MAX_ROWS = 15;

// 一段文字（不含 \n）折成寬度 width 的列數（mbs_wrap_row 的算法；空段＝1）。
export function modernWrapRows(line, width) {
  const w = Math.max(2, width | 0);
  if (!line) return 1;
  let rows = 0;
  let i = 0;
  while (i < line.length) {
    const start = i;
    let cols = 0;
    while (i < line.length) {
      const cw = line.charAt(i) < '\x80' ? 1 : 2;
      if (cols + cw > w) break;
      cols += cw;
      ++i;
    }
    if (i === start) ++i; // 至少一個字（mbs_wrap_row 的保底）
    ++rows;
  }
  return rows;
}

// 一段文字折完之後最後一列用了幾欄（同 modernWrapRows 的折法）。
function modernLastRowCols(line, width) {
  const w = Math.max(2, width | 0);
  let cols = 0;
  for (let i = 0; i < line.length; ++i) {
    const cw = line.charAt(i) < '\x80' ? 1 : 2;
    if (cols + cw > w) cols = 0;
    cols += cw;
  }
  return cols;
}

// 一則留言還能再打幾欄（打在最後一段的尾巴；不換行）：剩下的整列＋最後一列的空位。
export function modernCommentRoom(text, width, maxRows) {
  const w = Math.max(2, width | 0);
  const limitRows = Math.max(1, (maxRows | 0) || MODERN_COMMENT_MAX_ROWS);
  const t = String(text == null ? '' : text);
  const rows = modernCommentRows(t, w);
  if (rows > limitRows) return 0;
  const paras = t.split('\n');
  return (limitRows - rows) * w + (w - modernLastRowCols(paras[paras.length - 1], w));
}

// 一則留言（段落以 \n 分）在文字區裡佔幾列。
export function modernCommentRows(text, width) {
  return String(text == null ? '' : text)
    .split('\n')
    .reduce((n, p) => n + modernWrapRows(p, width), 0);
}

// 這一則可以用單行模式送（vta_line）嗎：沒有換行、而且一列放得下。剛好塞滿一列又以雙寬字結尾的
// 改走文字區（同 splitPushSpans 的 DBCS 餘裕：舊版 vgetstring 的 vkey_purge 會把後面的 Enter 一起清掉）。
export function fitsModernLine(text, width) {
  const t = String(text == null ? '' : text);
  if (t.indexOf('\n') >= 0) return false;
  const bytes = big5ByteLength(t);
  const w = Math.max(2, width | 0);
  return bytes < w || (bytes === w && t.charAt(t.length - 1) < '\x80');
}

// 新留言系統的分則：整段文字切成幾則多行留言，每則 ≤ maxRows 列（寬度 width）。
// 回 [{ text, end }]，text 的段落以 \n 分、end 是消費到原文的哪個 index（同 splitPushSpans 的位移模型）。
// - 段落整段放進目前這則；放不下就另起一則。
// - 一段本身就超過 maxRows 列 ⇒ 先用 splitPushSpans 依 (width－1)×maxRows bytes 切（每列至少裝得下 width－1 欄
//   ⇒ 一定 ≤ maxRows 列），網址、標點斷點的規則照舊。
// - 每段去掉行尾空白；一則開頭的空段丟掉、結尾的空段不送。
export function splitModernCommentSpans(text, width, maxRows) {
  const w = Math.max(2, (width | 0) || MODERN_COMMENT_LINE_LEN);
  const limitRows = Math.max(1, (maxRows | 0) || MODERN_COMMENT_MAX_ROWS);
  const src = String(text == null ? '' : text);
  const out = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const lines = cur.lines.slice();
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    if (lines.length) out.push({ text: lines.join('\n'), end: cur.end });
    cur = null;
  };
  const add = (piece, end) => {
    const rows = modernWrapRows(piece, w);
    if (cur && cur.rows + rows > limitRows) flush();
    if (!cur) {
      if (!piece) return; // 一則不以空段開頭
      cur = { lines: [], rows: 0, end: end };
    }
    cur.lines.push(piece);
    cur.rows += rows;
    cur.end = end;
  };
  let pos = 0;
  for (;;) {
    const nl = src.indexOf('\n', pos);
    const lineEnd = nl < 0 ? src.length : nl;
    const consumed = nl < 0 ? src.length : nl + 1;
    const para = src.slice(pos, lineEnd).replace(/\s+$/, '');
    if (modernWrapRows(para, w) <= limitRows) add(para, consumed);
    else {
      const spans = splitPushSpans(para, (w - 1) * limitRows);
      for (let k = 0; k < spans.length; ++k)
        add(spans[k].text, k === spans.length - 1 ? consumed : pos + spans[k].end);
    }
    if (nl < 0) break;
    pos = consumed;
  }
  flush();
  return out;
}

// 長推文輸入框／推文列算則數用：新留言系統（modern）一則可以多行，其餘同 splitPushSegments。
export function splitCommentSegments(text, maxBytes, modern) {
  if (modern) return splitModernCommentSpans(text, Math.min(maxBytes || MODERN_COMMENT_LINE_LEN, MODERN_COMMENT_LINE_LEN)).map((s) => s.text);
  return splitPushSegments(text, maxBytes);
}

