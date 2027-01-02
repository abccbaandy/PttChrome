// Pure logic for the Enhanced Add-on features (no DOM / no network → easy to test).
//
// Used to detect blacklisted authors/pushers and to number comment floors. Both
// render modes (native 24-row screen and the easy-reading accumulated long page)
// now draw through src/js/screen_annotations.js#computeAnnotations — there is a single
// render path, so this logic is applied in exactly one place.
//
// Mirrors the DBCS handling in src/js/term_buf.js#getRowText and
// src/render/color_segment.js.

import { parseFloorRefs } from './floor_refs';
import { b2u, charCells, COMMENT_TIME_RE, textCellWidth } from './string_util';
import { cellText } from './unicode_cells';
import { PAGE_STATE } from './screen_model';

// Reconstruct the Unicode text of a row from its TermChar[] (one screen line).
// A DBCS character is stored as a lead byte followed by its second byte; combine
// them with b2u, exactly like TermBuf.getRowText.
export function rowToText(chars) {
  if (!chars) return '';
  let text = '';
  for (let i = 0; i < chars.length; ++i) {
    const c = chars[i];
    if (!c) continue;
    if (c.isLeadByte) {
      const next = chars[i + 1];
      const b5 = c.ch + (next ? next.ch : '');
      text += b5.length === 1 ? b5 : b2u(b5);
      i++; // skip the second byte
    } else {
      text += cellText(c.ch);
    }
  }
  return text;
}

// A PTT comment line looks like: "推 userid: text ...   MM/DD HH:MM"
// (噓 / → for boo / arrow). userid starts with a letter then alphanumerics, ≥2
// chars (mirrors official go-bbs `[a-zA-Z][a-zA-Z0-9]+` + the PTT account rule —
// see the cross-validation note below). The id field may be space-padded before
// ':' on some boards (Stock: "推 diefishfish : …"; C_Chat: "推 Haruna1998: …").
// Returns the pusher in lower case so blacklist matching is case-insensitive.
//
// The trailing " MM/DD HH:MM" timestamp (COMMENT_TIME_RE) is REQUIRED: it is what
// distinguishes a real comment from body text written in comment shape (no
// timestamp — e.g. an OP quoting "→ tony :" in the body) and from a "※ 編輯: …"
// line (leading ※, and a MM/DD/YYYY HH:MM:SS time). Without it those rows were
// wrongly numbered as floors. See docs/enhanced-addon.md.
//
// Body text CAN still fake the full shape including the timestamp (C_Chat
// #1g8zcjhj even copies the comment colors with ANSI codes — no per-row signal
// survives). Those fakes are handled by the FloorCounter meta-latch rule below
// (BePTT's algorithm), not by this regex.
//
// Official cross-validation (Ptt-official-app — CONFIRMED terminal byte/format spec
// this scrape逆-parses; sources are GPLv3 so we borrow the format knowledge, not code):
//   - Type prefix bytes — go-pttbbs/ptttype/comment_type.go CommentType.Bytes():
//       推 = ESC[1;37m \xb1\xc0   噓 = ESC[1;31m \xbcN   → = ESC[1;31m \xa1\xf7
//   - Row layout — go-pttbbs/ptt/comments.go FormatCommentString():
//       <typeBytes> <space> ESC[33m<id>ESC[m: <content><padding>ESC[m <IP?> MM/DD HH:MM
//     IP appears iff the board has BRD_IPLOGRECMD; the id is fixed-width iff
//     BRD_ALIGNEDCMT (explains why id alignment / the IP column differ per board).
//     We strip the ANSI upstream (rowToText), so the regex sees plain text; the IP,
//     when present, is absorbed by ".*" before the timestamp.
//   - Floor = record order — go-bbs/user_comment_record.go CommentOrder() (樓層即序號);
//     its id regex `[a-zA-Z][a-zA-Z0-9]+` is what we mirror above.
//   - Official also defines FORWARD/REPLY/EDIT/DELETED types, but on the terminal a
//     轉錄 ("※ id:轉錄至看板 X … MM/DD HH:MM") and 編輯 line lead with ※, so they stay
//     non-comment here and take no floor — matches BePTT's terminal numbering.
//   Regression: tests/unit/comment_parse.test.js "official cross-validation" + fixtures
//   IpComment_M.1621089154.txt / Forward_M.1644506392.txt.
//   - id 長度上限 — common/bbs/names.c#is_validuserid：長度 2..IDLEN、首字 isalpha、
//     其餘 isalnum；include/pttstruct.h `#define IDLEN 12`（fileheader_t.owner 也只有
//     IDLEN+1 bytes）。所以 id 恰是 [A-Za-z][0-9A-Za-z]{1,11}；沒有上限時，內文裡
//     更長的 "推 xxxxxxxxxxxxxx: …" 假冒行會被當成真推文而多吃一個樓層。
//   - 小天使匿名推文 — mbbsd/bbs.c#recommend：板有 BRD_ANGELANONYMOUS、推文者是小天使
//     且選了匿名時 `myid = mynick`，mynick 由 angel.c#angel_load_my_fullnick 填成
//     「<小天使暱稱>小天使」，緩衝區 mynick[IDLEN+1] ⇒ 整段 ≤ 12 bytes、暱稱 ≤ 6 bytes
//     （可以是中文）。這種列一樣佔樓層，漏認的話之後的樓號全部少 1。
const ANGEL_SUFFIX = '小天使';
const COMMENT_RE = new RegExp(
  /^(推|噓|→)\s+([A-Za-z][0-9A-Za-z]{1,11}|[^\s:]{0,6}小天使)\s*:.*/.source +
    COMMENT_TIME_RE.source
);

// The user id starts at col 3: the 推/噓/→ marker is a 2-col DBCS char (cols 0-1)
// and col 2 is the single space before the id (same gap the floor badge uses).
// So the id occupies cols [COMMENT_USERID_COL, COMMENT_USERID_COL + userid.length).
// 只有舊格式固定在這裡；新格式（parseModernCommentHeader 的 idCol）依留言主題從第 0、3、4…欄起，
// 「這一格是不是帳號」一律用 commentIdHit，不要直接拿這個常數比。
export const COMMENT_USERID_COL = 3;

// 推文列的這一格（cell 空間）落在帳號上嗎。idCol＝該列標註的起始欄，沒有（null／undefined／NaN）⇒ 舊格式位置。
export function commentIdHit(col, userid, idCol) {
  const start = commentIdStartCol(idCol);
  return col >= start && col < start + userid.length;
}
export function commentIdStartCol(idCol) {
  return Number.isFinite(idCol) ? idCol : COMMENT_USERID_COL;
}

// 推文列「內容文字」的起始欄（cell 空間）。滑鼠的推文可點區（起點＝內容）用它把左邊
// 「型別符＋id＋冒號」整塊排除在可點區之外，好把 cols 0-6 還給文章的左側退出帶
// （docs/mouse.md「點擊範圍」）。
//
// 文字空間 → cell 空間只差型別符那一個 DBCS 字（rowToText 把 2 格收合成 1 個字元，
// 其後的 id／冒號全是 ASCII）⇒ 欄號 = 文字 index + 1。冒號後的那一格空白是
// comments.c#FormatCommentString 的固定格式，但**不假設它一定在**（commentd／官方
// App／bot 走的路徑不見得經過 vgetstring），沒有就少跳一格。
// 與 comment_merge.commentContentCells 的 `start` 同語意，那邊是逐格掃 TermChar
// （合併塊要真的搬 cell），這裡只為了一個欄號，走純文字不必碰 80 格。
// 小天使匿名推文的 id 可以含中文（全形 2 格）⇒ 冒號之前每多一個全形字，欄號再加 1。
function commentContentCol(text, userid) {
  const idAt = text.indexOf(userid, 1);
  if (idAt < 0) return COMMENT_USERID_COL;
  const colon = text.indexOf(':', idAt + userid.length);
  if (colon < 0) return COMMENT_USERID_COL;
  let wide = 0;
  for (let i = 1; i < colon; ++i) wide += charCells(text.charAt(i)) - 1;
  return colon + 2 + wide + (text[colon + 1] === ' ' ? 1 : 0);
}

// 文字 index → cell 欄號：rowToText 把每個 DBCS 字收合成 1 個字元（佔 2 格），
// 所以每多一個非 ASCII 字元欄號就多 1。
export function cellColOf(text, idx) {
  let wide = 0;
  for (let i = 0; i < idx; ++i) wide += charCells(text.charAt(i)) - 1;
  return idx + wide;
}

// 推文列右側的欄位（cell 空間，半開）：
//   contentEnd 內容文字結尾（去掉尾端空白；有 IP 欄時排除 IP）
//   dateEnd    日期 MM/DD 的結尾
// 版面＝go-pttbbs FormatCommentString：`<內容><padding> <IP?> MM/DD HH:MM`（見檔頭）。
// IP 欄只在 BRD_IPLOGRECMD 板出現；內容本身恰好以 IP 形狀結尾的列會被當成 IP 切掉，
// 代價只是可點區短一截（方向安全）。給滑鼠的推文可點區用（mouse_regions.pusherClickRange）。
const COMMENT_DATE_RE = /^(\d{1,2}\/\d{2})\s+\d{2}:\d{2}/;
const COMMENT_IP_TAIL_RE = /\s\d{1,3}(?:\.\d{1,3}){3}\s*$/;
export function commentTailCols(text, contentCol) {
  const t = text.match(COMMENT_TIME_RE);
  if (!t) return {};
  const dateAt = t.index + 1;
  const d = text.slice(dateAt).match(COMMENT_DATE_RE);
  if (!d) return {};
  let head = text.slice(0, t.index);
  const ip = head.match(COMMENT_IP_TAIL_RE);
  if (ip) head = head.slice(0, ip.index);
  const contentEnd = Math.max(cellColOf(text, head.trimEnd().length), contentCol);
  return {
    contentEnd,
    dateEnd: cellColOf(text, dateAt + d[1].length),
  };
}

// 新格式留言的可點區欄位（同上三欄，cell 空間；h ＝parseModernCommentHeader 的結果）。算不出內容從哪到哪的
// （已刪除的、87c3a1f3 之前內容不在標頭列上的）回 {} ⇒ 該列維持整列可點。
function modernHeaderCols(text, h) {
  if (h.bodyCol == null || h.deleted || !h.content) return {};
  const endIdx = h.bodyIdx + h.content.length;
  const cols = { contentCol: h.bodyCol, contentEnd: cellColOf(text, endIdx) };
  // 時間欄是「MM/DD[/YYYY] HH:MM」；只剩「HH:MM」或整段擠掉的沒有日期。
  const dateLen = h.time ? h.time.indexOf(' ') : -1;
  const at = dateLen > 0 ? text.lastIndexOf(h.time) : -1;
  if (at >= endIdx) cols.dateEnd = cellColOf(text, at + dateLen);
  return cols;
}

// 能不能當黑名單項目：只有真帳號（names.c#is_validuserid 的形狀）。小天使匿名推文的
// 「<暱稱>小天使」不是帳號，加進黑名單只會變成一條永遠不中的規則。
export function isBlacklistableUserId(id) {
  return typeof id === 'string' && /^[A-Za-z][0-9A-Za-z]{1,11}$/.test(id);
}

// ── 現代推文版面（post.svc，CONFIRMED @ pttbbs 908bb063）──────────────────────
// 檔案格式（service/post/storage/engine.go#RenderFullPostText／AppendCommentCache）：
//   "[%d] %s %s\n"（Sequence, Author, creation） ＋ 每行內容前縮 2 格 "  <content>"
//   creation ＝ `[<IP> ]MM/DD/YYYY HH:MM`（`01/02/2006 15:04`）；刪除的推文內容列是
//   "  <刪除原因>"。
// 終端顯示（mbbsd/pmore.c#mf_display_comment_header，只在 comments_start 之後、
// rawmode 為預設格式化時）：`[N] ` ＋ id（原PO 1;36，其他 0;33）＋ 右靠的 creation
// （1;30；塞不下時從左邊逐段丟，全丟光就不印）；內容列的前 2 格空白換成 `│`。
// comments_start ＝檔案最後一列「※ 」開頭的行（發信站／文章網址）之後。
//
// 認法刻意比 pmore 嚴：除了 `[N] id` 還要求列尾是 creation 的日期時間 —— 80 欄下
// `[N] id`（≤ 20 格）＋ creation（≤ 32 格）一定塞得下，所以真的標頭列必有；內文裡
// 「[1] 某某 說…」這類寫法沒有它。id 照 names.c#is_validuserid 的形狀，認不出就不認
// （fail-safe：當一般內文）。
//
// 舊格式（推/噓/→ 單列）與新格式可以同一篇並存（舊推文留在檔案裡，post.svc 之後
// 追加的才是新格式），所以兩條都要吃。新格式自帶樓號 ⇒ 不吃本地 FloorCounter、
// 不畫樓層徽章；一則推文跨多列 ⇒ 黑名單要連 `│` 內容列一起藏（ModernCommentThread）。
//
// upstream 之後的變化（CONFIRMED @ pttbbs e56edc3，同樣新舊都吃）：
// - 留言色彩主題（comments.c#comment_themes，pmore 設定頁 c）：經典醒目／單純易讀只換顏色；
//   典雅邊框在標頭列前加 `╭ `（第一則）／`├ `（其他），id 與 creation 之間用 `─` 填。
// - 刪除的推文（engine.go#RenderFullPostText）改成單列 `[N] id 留言已刪除`（本人刪）或
//   `[N] id 留言不顯示 (<原因>)`（別人刪），沒有 creation、沒有內容列。
//   comment_render_modern_header 認「留言」開頭，照樣畫成標頭列。
// 兩者都由 upstream 原始碼產的畫面守（ptt_src_screens_legacy/modern_comments_768b172a.json）。
//
// upstream 87c3a1f3（11/05）再改一次，檔案與畫面都換了（CONFIRMED，同樣新舊都吃）：
// - 檔案（engine.go#RenderFullPostText）："|id[!]|第一行內容|creation|[~]N" ＋ 續行 "| 內容"；
//   ! ＝刪除（內容是「留言已刪除」或「留言已隱藏 (原因)」，沒有續行），~ ＝改過。
// - 畫面（comments.c#comment_render_modern_header）：`id: 內容` ＋ 空白填到右邊 ＋ 灰色 meta
//   ＋ ` [N]`（改過是 `[~N]`），樓號永遠貼右邊 79 欄。對齊顯示主題 id 靠右對齊到 IDLEN（12）
//   格，其餘主題從第 0 欄起。meta 照塞得下的程度依序退成「IP 日期 時間」「IP 月/日 時間」「日期 時間」
//   「月/日 時間」「時間」，再塞不下就整段不印（內容太長時連樓號都不印）。
// - 續行：前面空白縮到內容起始欄（id 寬＋2；對齊顯示是 14），不再有「│」。
// 認法：要有列尾 ` [N]` 與它前面的 HH:MM —— 內文裡「someone: 某句話」這類寫法沒有；
// meta 整段被擠掉的極長推文就不認（fail-safe：當一般內文，最多少藏一則；「#N」那一代見 parseNoTimeCommentHeader）。
//
// upstream 904baa9a／ea9fe3d6（11/28）檔案再換、畫面小改（CONFIRMED，同樣新舊都吃）：
// - 檔案（engine.go#FormatCommentBlock）："RS[*][-|!]id|[~]N|MM/DD/YYYY HH:MM|[ip]|第一行內容"
//   ＋ 續行 "RS[*]+id|內容"（RS＝0x1e；* 原PO、- 本人刪「留言已刪除」、! 板主移除「留言已移除 (原因)」）。
// - 畫面（comments.c#comment_render_modern_header）：標頭列同上；經典醒目前面多 mark_first「推 」
//   （刪除的也是「推」，只是變灰）。續行（print_more_prefix）不再是空白縮排而是重複 id：
//   單純易讀「id: 內容」（id 灰色）、經典醒目「→ id: 內容」；對齊顯示沒有續行色 ⇒ 照舊空白縮到內容欄。
//   01dc2b11 起預設主題是單純易讀；3b106c6（2026-12-28）起是對齊顯示（四種都認，跟預設哪一種無關）。
// 續行的字首（contPrefix）跟標頭列一起決定，只接同一則的 id ⇒ 下一則的標頭列（有 [N]）不會被吃成續行。
// upstream 0c3e3973（11/28）再調主題（CONFIRMED，同樣新舊都吃）：print_more_prefix 在主題沒有續行 id 色時
// 不印 id，改成「→ 」＋空白補到內容欄 —— 單純易讀全部續行、經典醒目原PO 的續行都是這樣；
// 經典醒目非原PO 仍是「→ id: 」。對齊顯示（print_commenter）改成 id 靠左、後面補空白到 IDLEN 再接「: 」
// （以前是前面補空白、id 靠右）；續行照舊空白縮到內容欄 14。
// upstream 0a247821（11/28）加第四種主題「經典批兔」（CLASSIC2，PTT2 舊 OLDRECOMMEND 的樣子，CONFIRMED）：
// 標頭「→ id:內容」（tight_colon：冒號後沒有空白）＋右靠 meta 前多 info_mark「推 」；續行 mark_more 是
// 兩格空白 ⇒ 非原PO「   id:內容」、原PO 空白補到內容欄（3＋id 寬＋1）。認法要整組指紋齊（「→ 」＋緊貼冒號
// ＋「推 」＋時間＋[N]），只有其中一兩件的都不認。
// upstream 6b8e3151（12/03）經典醒目加 op_bare（CONFIRMED，同樣新舊都吃）：原PO 的標頭列不印「推 」與 id，
// 從第 0 欄就是內容，右邊照舊「MM/DD HH:MM [N]」貼齊 max_width（t_columns-1＝79 格）；原PO 的續行也從
// 第 0 欄、沒有任何字首（跟內文一模一樣）。畫面上沒有 id ⇒ 只在呼叫端知道原PO 是誰（opAuthor）時才試，
// 而且排在其他格式之後；整組指紋（第 0 欄不是空白＋空白＋「MM/DD HH:MM」＋「 [~N]」＋整列剛好 79 格）
// 缺一就不認。續行沒有指紋 ⇒ 一律不接（bodyCol 0 ＋沒有字首，modernCommentBodyText 回 null）。
// upstream baf205a5／9dda80e2（12/07）樓號改寫法（CONFIRMED，同樣新舊都吃）：右邊「 MM/DD HH:MM #N」（改過
// 「#~N」），pmore 的 max_width 改成 t_columns（80）⇒ 樓號貼齊最後一欄、op_bare 整列剛好 80 格（「[N]」那一代
// 仍是 79，寬度跟著樓號寫法配對）。時間塞不下只剩「 #N」⇒ parseNoTimeCommentHeader。經典批兔的「推 」塞不下時只丟「推 」、
// 時間照留（9dda80e2）⇒「#N」那一代允許沒有「推 」，但只在內容跟時間之間剩 1～3 格空白（真的塞不下）時。
const PIPE_COMMENT_HEADER_RE =
  /^(推 )?( *)([A-Za-z][0-9A-Za-z]{1,11})( *): (.*?) +(?:(\d{1,3}(?:\.\d{1,3}){3}|[0-9A-Fa-f]*:[0-9A-Fa-f:]+) )?(?:(\d{2}\/\d{2}(?:\/\d{4})?) )?(\d{2}:\d{2}) (\[~?\d+\]|#~?\d+)\s*$/;
const PIPE_TOMBSTONE_RE = /^(留言已刪除|留言已隱藏(?: \(.*\))?|留言已移除(?: \(.*\))?)$/;
const PTT_IDLEN = 12;
const CLASSIC2_COMMENT_HEADER_RE =
  /^→ ([A-Za-z][0-9A-Za-z]{1,11}):(.*?)( +)(推 )?(?:(\d{2}\/\d{2}(?:\/\d{4})?) )?(\d{2}:\d{2}) (\[~?\d+\]|#~?\d+)\s*$/;
const MARK_MORE = '→ ';
const CLASSIC2_MARK_MORE = '   ';
const OP_BARE_COMMENT_HEADER_RE = /^(\S.*?) +(\d{2}\/\d{2} \d{2}:\d{2}) (\[~?\d+\]|#~?\d+)$/;
// comments.h#comment_ctx_t.max_width（欄數恆 80，docs/terminal-size.md）：「[N]」那一代 pmore.c 設
// t_columns - 1 ＝ 79；baf205a5 起（同一個 commit 換成「#N」）PMORE_TRADITIONAL_FULLCOL ⇒ t_columns ＝ 80。
const COMMENT_MAX_WIDTH_BRACKET = 79;
const COMMENT_MAX_WIDTH_HASH = 80;
// 樓號標記 → 樓號。baf205a5 之前「[N]」（改過「[~N]」），之後「#N」（改過「#~N」）。
const floorTagSeq = (tag) => parseInt(tag.replace(/\D/g, ''), 10);
const isHashFloorTag = (tag) => tag.charAt(0) === '#';
function parseOpBareCommentHeader(text, opAuthor) {
  if (!opAuthor) return null;
  const t = text.trimEnd();
  const m = OP_BARE_COMMENT_HEADER_RE.exec(t);
  if (!m) return null;
  const width = isHashFloorTag(m[3]) ? COMMENT_MAX_WIDTH_HASH : COMMENT_MAX_WIDTH_BRACKET;
  if (textCellWidth(t) !== width) return null;
  const content = m[1].trimEnd();
  const h = {
    seq: floorTagSeq(m[3]),
    userid: opAuthor.toLowerCase(),
    user: opAuthor,
    idCol: null,
    bodyCol: 0,
    bodyIdx: 0,
    contPrefix: null,
    content,
    ip: null,
    time: m[2],
    opBare: true,
  };
  if (PIPE_TOMBSTONE_RE.test(content)) h.deleted = content;
  return h;
}
function parseClassic2CommentHeader(text) {
  const m = CLASSIC2_COMMENT_HEADER_RE.exec(text);
  if (!m) return null;
  // 「推 」只有 9dda80e2（「#N」那一代）塞不下時才會單獨被丟、時間照留；「[N]」那一代沒有「推 」就沒有時間。
  // 塞不下＝comments.c 的 room（avail − 樓號寬 − 2）< 11＋3 ⇒ 內容跟時間之間只剩 1～3 格空白。
  if (!m[4] && (!isHashFloorTag(m[7]) || m[3].length > 3)) return null;
  return classic2HeaderOf(text, {
    id: m[1],
    content: m[2].trimEnd(),
    tag: m[7],
    time: m[5] ? m[5] + ' ' + m[6] : m[6],
  });
}
function classic2HeaderOf(text, { id, content, tag, time }) {
  const idIdx = MARK_MORE.length;
  const bodyIdx = idIdx + id.length + 1;
  const h = {
    seq: floorTagSeq(tag),
    userid: id.toLowerCase(),
    user: id,
    idCol: cellColOf(text, idIdx),
    bodyCol: cellColOf(text, bodyIdx),
    bodyIdx,
    contPrefix: CLASSIC2_MARK_MORE + id + ':',
    content,
    ip: null,
    time,
  };
  if (PIPE_TOMBSTONE_RE.test(content)) h.deleted = content;
  return h;
}
function parsePipeCommentHeader(text) {
  const m = PIPE_COMMENT_HEADER_RE.exec(text);
  if (!m) return parseClassic2CommentHeader(text) || parseNoTimeCommentHeader(text);
  return pipeHeaderOf(text, {
    prefix: m,
    content: m[5].trimEnd(),
    tag: m[9],
    ip: m[6] || null,
    time: m[7] ? m[7] + ' ' + m[8] : m[8],
  });
}
// prefix：[, 推, id 前的空白, id, id 後的空白]（PIPE_COMMENT_HEADER_RE／PIPE_PREFIX_RE 的前四組）。
function pipeHeaderOf(text, { prefix, content, tag, ip, time }) {
  const mark = prefix[1] || '';
  const pad = prefix[2].length;
  const id = prefix[3];
  const tail = prefix[4].length;
  // 對齊顯示：空白剛好把 id 補到 IDLEN 格 —— 0c3e3973 之前補在前面（id 靠右），之後補在後面（id 靠左）；
  // 其他主題從第 0 欄（經典醒目在「推 」之後）、id 後緊接冒號。其餘縮排都不是 pmore 畫的。
  if (pad !== 0 && tail !== 0) return null;
  if (pad + tail !== 0 && (mark || pad + tail + id.length !== PTT_IDLEN)) return null;
  const idIdx = mark.length + pad;
  const bodyIdx = idIdx + id.length + tail + 2;
  const h = {
    seq: floorTagSeq(tag),
    userid: id.toLowerCase(),
    user: id,
    idCol: cellColOf(text, idIdx),
    bodyCol: cellColOf(text, bodyIdx),
    // 標頭列上內容的起點（字元索引；經典醒目的「推」是全形，跟 bodyCol 差 1）。
    bodyIdx,
    // ea9fe3d6 之後續行的字首；對齊顯示（補了空白）只有空白縮排。
    contPrefix: mark ? MARK_MORE + id + ': ' : pad + tail === 0 ? id + ': ' : null,
    content,
    ip,
    time,
  };
  if (PIPE_TOMBSTONE_RE.test(content)) h.deleted = content;
  return h;
}

// 時間塞不下、右邊只剩「 #N」的標頭列（comments.c#comment_render_modern_header 的 room < 11；CONFIRMED @ 552975e）。
// 一列內容最多 60 欄（commenttext.go#CommentWidth），折行的長留言第一列一定用滿 ⇒ 帳號 4 個字以上就沒有時間。
// 內文也會有「someone: 某句話 #3」，所以要整組指紋齊才認（缺一就當內文）：
//   - 某個主題的字首（字首＋id＋冒號，跟有時間的標頭列同一套）；
//   - 「#N」（改過「#~N」）貼齊第 80 格、前面有空白；
//   - 內容不超過 60 欄（刪除的那幾種除外：原因可以更長）；
//   - 內容跟樓號之間真的放不下時間（放得下 pmore 一定會印）。
// 最後兩條合起來，內容後面只空一格的一般句子幾乎不可能過關：id 要 11 個字以上才湊得滿 80 格。
// 「[N]」那一代塞不下時整段不印，沒有這種列；連「 #N」都放不下的列（經典醒目 12 字帳號）沒有指紋 ⇒ 不認。
const PIPE_PREFIX_RE = /^(推 )?( *)([A-Za-z][0-9A-Za-z]{1,11})( *): /;
const CLASSIC2_PREFIX_RE = /^→ ([A-Za-z][0-9A-Za-z]{1,11}):/;
const HASH_FLOOR_TAG_RE = /^#~?\d+$/;
const COMMENT_LINE_LEN = 60;
// 「MM/DD HH:MM」11 格＋前後各一格空白：內容到樓號之間要有這麼寬才印時間。
const COMMENT_TIME_ROOM = 13;
function parseNoTimeCommentHeader(text) {
  const t = text.trimEnd();
  const at = t.lastIndexOf('#');
  if (at < 1 || t.charAt(at - 1) !== ' ') return null;
  const tag = t.slice(at);
  if (!HASH_FLOOR_TAG_RE.test(tag) || textCellWidth(t) !== COMMENT_MAX_WIDTH_HASH) return null;
  const pipe = PIPE_PREFIX_RE.exec(t);
  const classic2 = pipe ? null : CLASSIC2_PREFIX_RE.exec(t);
  const prefix = pipe || classic2;
  if (!prefix) return null;
  const bodyIdx = prefix[0].length;
  const content = t.slice(bodyIdx, at).trimEnd();
  if (!content) return null;
  const width = textCellWidth(content);
  if (width > COMMENT_LINE_LEN && !PIPE_TOMBSTONE_RE.test(content)) return null;
  // 軟折行不去空白 ⇒ 用滿的那一列可能以空白結尾，畫面上看起來短一兩格：照用滿算。
  const full = width >= COMMENT_LINE_LEN - 2 ? Math.max(width, COMMENT_LINE_LEN) : width;
  const room = COMMENT_MAX_WIDTH_HASH - textCellWidth(t.slice(0, bodyIdx)) - full - tag.length;
  if (room >= COMMENT_TIME_ROOM) return null;
  return pipe
    ? pipeHeaderOf(text, { prefix, content, tag, ip: null, time: null })
    : classic2HeaderOf(text, { id: prefix[1], content, tag, time: null });
}

const MODERN_COMMENT_HEADER_RE =
  /^((?:[╭├] )?)\[(\d+)\] ([A-Za-z][0-9A-Za-z]{1,11}) (?:.*\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}|(留言已刪除|留言不顯示 \(.*\)))\s*$/;
export const MODERN_COMMENT_BODY_MARK = '│';
// opAuthor：原PO 的 id（呼叫端從檔頭知道的；不知道給 null）⇒ 6b8e3151 經典醒目的原PO 裸文字標頭才認得出。
export function parseModernCommentHeader(text, opAuthor) {
  if (!text) return null;
  const c0 = text.charCodeAt(0);
  const h =
    c0 !== 0x5b && c0 !== 0x256d && c0 !== 0x251c // [ ╭ ├
      ? parsePipeCommentHeader(text)
      : parseBracketCommentHeader(text);
  return h || parseOpBareCommentHeader(text, opAuthor);
}
function parseBracketCommentHeader(text) {
  const m = MODERN_COMMENT_HEADER_RE.exec(text);
  if (!m) return null;
  const h = {
    seq: parseInt(m[2], 10),
    userid: m[3].toLowerCase(),
    user: m[3],
    idCol: cellColOf(text, m[1].length) + m[2].length + 3,
  };
  if (m[4]) h.deleted = m[4];
  return h;
}

// 內容續行的內容從第幾格開始（cell 空間；手機推文卡片 P60 從這格讀內容）。
// 87c3a1f3 之後＝bodyCol（前面全是半形空白）；之前＝「│」（全形 2 格）＋緊接的一格空白。
export function modernCommentBodyCol(text, h) {
  if (!text || !h) return null;
  if (h.bodyCol != null) return h.bodyCol;
  return cellColOf(text, 1) + (text.charAt(1) === ' ' ? 1 : 0);
}

// 新格式一則推文的內容續行 → 去掉縮排的原文；不是這一則的續行 ⇒ null。
// h ＝這一則的標頭（parseModernCommentHeader 的結果，或 ModernCommentThread／{ bodyCol, contPrefix }）。
// ea9fe3d6 之後（h.contPrefix 有值）：以這一則的「id: 」／「→ id: 」開頭（字首與標頭列同寬 ⇒ 內容欄＝bodyCol）。
// 87c3a1f3 之後（h.bodyCol 有值）：前面剛好 bodyCol 格空白、接著不是空白。
// 之前：「│」開頭（現行 body_indent「│ 」⇒ 只吃掉緊接的一格空白，原文自己的縮排留著）。
// 內容欄是 0 又沒有字首（6b8e3151 經典醒目原PO 的裸文字）：續行跟內文沒有任何差別 ⇒ 一律不認。
// 留言中間可以有一個空行（commenttext.go#NormalizeComment），折行也不去空白（#WrapComment）⇒ 字首對、內容是空的
// 回 ''；內容欄以後的空白算內容。整列空白的續行（對齊顯示）沒有指紋，這裡回 null，由 ModernCommentThread.follow 接。
export function modernCommentBodyText(text, h) {
  if (!text || !h) return null;
  if (!h.contPrefix && h.bodyCol === 0) return null;
  // 空行的字首尾巴可能連補位空白一起被去掉（呼叫端給的列不一定補滿 80 格）。
  if (h.contPrefix && (text.startsWith(h.contPrefix) || text === h.contPrefix.trimEnd())) {
    // 單純易讀的字首「id: 」也是同一人下一則標頭列的開頭 ⇒ 是標頭（列尾有樓號）就不是續行。
    if (parsePipeCommentHeader(text)) return null;
    return text.slice(h.contPrefix.length).trimEnd();
  }
  // 0c3e3973 之後：主題沒有續行 id 色（單純易讀、經典醒目的原PO）⇒「→ 」＋空白補到內容欄。
  if (h.contPrefix && h.bodyCol != null && (text.startsWith(MARK_MORE) || text === MARK_MORE.trimEnd())) {
    const at = h.bodyCol - 1; // 「→」佔 2 格、是 1 個字元
    for (let i = MARK_MORE.length; i < at; i++) if (i < text.length && text.charAt(i) !== ' ') return null;
    return text.slice(at).trimEnd();
  }
  if (h.bodyCol != null) {
    const n = h.bodyCol;
    if (text.length <= n) return null;
    for (let i = 0; i < n; i++) if (text.charAt(i) !== ' ') return null;
    return text.slice(n).trimEnd() || null;
  }
  if (text.charAt(0) !== MODERN_COMMENT_BODY_MARK) return null;
  return text.slice(1).replace(/^ /, '').trimEnd();
}

// 新格式一則推文的「目前這一則」狀態：標頭列 start，緊接的內容續行 follow，其他列結束。
// 只往前推（同 FloorCounter）：computeAnnotations 跨幀持有一個，agent_parse／article_tools 掃整篇各自 new。
const BLANK_ROW_RE = /^ *$/;
export class ModernCommentThread {
  constructor() {
    this.userid = null;
    this.user = null;
    this.seq = null;
    this.idCol = null;
    this.floors = new Map(); // 這一篇看過的樓號 → 是否藏起來（>>12 可不可以點，js/floor_jump.js）
    this.dateEnd = undefined; // 標頭列的日期結尾欄（annotateModernComment 填）
    this.hidden = false;
    this.bodyCol = null;
    this.contPrefix = null;
    this.blankPending = false;
  }

  // h：parseModernCommentHeader 的結果。
  start(h) {
    this.userid = h.userid;
    this.user = h.user || null;
    this.seq = h.seq != null ? h.seq : null;
    this.idCol = h.idCol != null ? h.idCol : null;
    this.bodyCol = h.bodyCol != null ? h.bodyCol : null;
    this.contPrefix = h.contPrefix || null;
    this.blankPending = false;
  }

  end() {
    this.userid = null;
    this.blankPending = false;
  }

  // 下一列是這一則的續行嗎：
  //   { body, blankBefore? }  是；blankBefore ＝上一列那個空行也是這一則的
  //   { pending: true }       整列空白：留言中間的空行還是留言結束了，要看下一列（先不算這一則）
  //   null                    不是，這一則結束
  // 續行用空白縮排的主題（對齊顯示、經典批兔的原PO）空行就是整列空白。只等一列（NormalizeComment 把連續空行
  // 收成一個），而且下一列要剛好縮到內容欄才接；文章結尾、下一則、縮排對不上的內文都接不上。
  follow(text) {
    if (!this.userid) return null;
    // 前面一大段空白，長得像「對齊顯示」的續行。
    if (text.trim() === LIVE_BANNER_TEXT) {
      this.end();
      return null;
    }
    if (BLANK_ROW_RE.test(text) && !this.blankPending && this._indentsWithBlanks()) {
      this.blankPending = true;
      return { pending: true };
    }
    const body = modernCommentBodyText(text, this);
    if (body == null || (this.blankPending && (!body || body.charAt(0) === ' '))) {
      this.end();
      return null;
    }
    const r = this.blankPending ? { body, blankBefore: true } : { body };
    this.blankPending = false;
    return r;
  }

  _indentsWithBlanks() {
    return this.bodyCol > 0 && (!this.contPrefix || this.contPrefix.startsWith(CLASSIC2_MARK_MORE));
  }
}

// 文章內推文的 id 黑名單（userid 是小寫）。比對只准在這個檔與 list_row_filter.js（list_row_filter_usage.test.js）。
export function isBlockedCommenter(userid, blacklist) {
  return !!(blacklist && blacklist.has(userid));
}

// 官方實況的橫幅列（live_mode.js；mbbsd/livepost.c 的 LIVE_BANNER_TEXT）。
export const LIVE_BANNER_TEXT = '實 況 開 始';

export function parseComment(text) {
  if (!text) return null;
  const m = text.match(COMMENT_RE);
  if (!m) return null;
  return {
    type: m[1],
    userid: m[2].toLowerCase(),
    contentCol: commentContentCol(text, m[2]),
    // 小天使匿名：不是帳號 ⇒ 不能拿去加黑名單（見 isBlacklistableUserId）。
    ...(m[2].endsWith(ANGEL_SUFFIX) ? { anonymous: true } : {})
  };
}

// Per-comment-row annotation used by the single render path (Screen#computeAnnotations,
// for both native and easy-reading modes). Returns null for non-comment rows. `floor`
// advances even for blacklisted rows (they still occupy a floor).
//
// Non-comment rows are NOT a no-op: they feed FloorCounter.nonComment (the BePTT
// reset/latch rule), so every article row must flow through here in order — the
// caller (computeAnnotations) walks the whole `lines` array in sequence.
//
// ctx = {
//   blacklist:      Set<lower id> | undefined
//   showFloorNumbers: bool
//   floorCounter:   FloorCounter   (mutated; caller owns its lifetime/reset)
//   highlightAuthor: bool
//   articleAuthor:  lower id | null   (原PO)
//   articleAuthorName: id | null      (原PO，保留大小寫；只拿來顯示)
//   selfId:         lower id | null   (登入者自己；null ＝不標示，開關由 term_view 決定)
//   followAuthors:  Set<lower id> | undefined   (關注名單；黑名單優先：被藏的不標)
//   commentFilter:  lower id | 'type:推' | 'type:噓' | null
//                   (推文篩選 P29：只留這個人的推文，其餘 hidden＋filtered；P39 只看推／噓)
// }
// Result: { type, userid, floor?, hidden, pusher, contentCol, contentEnd?, dateEnd?,
//           idCol?, authorIdStart?, authorIdEnd?, authorIdKind?, mentionsSelf? }
// idCol：新格式推文的帳號從第幾欄開始（舊格式恆為 COMMENT_USERID_COL，不帶；畫面上沒有帳號的也不帶）。
// mentionsSelf：內容提到我（mentionsUser），render 在該列左緣畫一條細色條、不染文字。
// authorIdKind：'self' ＝自己的推文（同一個 id 格、換一個顏色）；我同時是原PO 時以
// 「我」為準。沒有 ＝原PO。
// contentCol／contentEnd／dateEnd ＝內容起始／內容結尾／日期結尾欄 → Row 輸出成
// data-pusher-col／-end／-date-end，滑鼠的推文可點區（使用者自選起訖，
// mouse_regions.pusherClickRange）據此判斷這一點落在哪一段（App.mouse_click）。
export function annotateComment(text, ctx) {
  const c = parseComment(text);
  if (!c) {
    if (ctx.showFloorNumbers && ctx.floorCounter) {
      ctx.floorCounter.nonComment(text);
    }
    return annotateModernComment(text, ctx);
  }
  if (ctx.modernThread) ctx.modernThread.end();
  const floor =
    ctx.showFloorNumbers && ctx.floorCounter
      ? ctx.floorCounter.next(c.type)
      : undefined;
  const blocked = isBlockedCommenter(c.userid, ctx.blacklist);
  const filtered = !blocked && isFilteredOut(c.userid, ctx, c.type);
  const hidden = blocked || filtered;
  const result = {
    type: c.type,
    userid: c.userid,
    floor,
    hidden,
    pusher: c.userid,
    contentCol: c.contentCol,
    ...commentTailCols(text, c.contentCol)
  };
  if (filtered) result.filtered = true;
  if (!hidden) {
    // 原PO comment → highlight only the user-id columns [start, end).
    markAuthorId(result, c.userid, COMMENT_USERID_COL, ctx);
    // 推文者帳號之後的第一個冒號起才是內容（帳號只有英數，不會有冒號）。
    if (c.userid !== ctx.selfId && mentionsUser(text.slice(text.indexOf(':') + 1), ctx.selfId)) {
      result.mentionsSelf = true;
    }
  }
  return result;
}

// 「提到我」：內容裡出現 userid（不分大小寫、前後不是英數 ⇒ 不會把 abc 認成 abcd 的
// 一部分）。帳號字元只有英數（names.c#is_validuserid），不必跳脫。自己推的不算（呼叫端擋）。
export function mentionsUser(content, userid) {
  if (!content || !userid) return false;
  return new RegExp('(?:^|[^0-9A-Za-z])' + userid + '(?![0-9A-Za-z])', 'i').test(content);
}

// 推文篩選（P29，好讀文章「只看這個人／只看原 PO」）：設了篩選時，不是那個人的推文
// 一律藏起來（跟黑名單同一套 hidden ⇒ 好讀 dropHidden 整列移除），另標 filtered 讓
// 標註層把連續被藏的幾則收成一條「略過 N 則」。只改顯示、不送任何鍵。
// COMMENT_TYPE_FILTER_PREFIX 開頭 ⇒ 只看某種推文（P39：'type:推'／'type:噓'，→ 兩種都收）。
// 帳號只有英數，不會撞到 ':'。看不出種類（新格式推文沒有推／噓，type 是空的）⇒ 不收。
export const COMMENT_TYPE_FILTER_PREFIX = 'type:';
function isFilteredOut(userid, ctx, type) {
  const f = ctx.commentFilter;
  if (!f) return false;
  if (f.startsWith(COMMENT_TYPE_FILTER_PREFIX)) return !!type && type !== f.slice(COMMENT_TYPE_FILTER_PREFIX.length);
  return userid !== f;
}

// 推文者 id 格的標示（原PO／自己／關注的人）。優先序：「我」＞原PO＞關注（ctx.followAuthors，
// P33 關注名單）：自己的推文不管我是不是原PO，都畫成「我」；原PO 本來就標了，不再改色。
function markAuthorId(result, userid, idCol, ctx) {
  const self = !!ctx.selfId && userid === ctx.selfId;
  const author = ctx.highlightAuthor && ctx.articleAuthor && userid === ctx.articleAuthor;
  const follow = !self && !author && !!ctx.followAuthors && ctx.followAuthors.has(userid);
  if (!self && !author && !follow) return;
  // 畫面上沒有 id（6b8e3151 經典醒目原PO 的裸文字）：沒有格子可標，只記下「這一則要標」給手機卡片的 id。
  if (idCol == null) result.authorIdBare = true;
  else {
    result.authorIdStart = idCol;
    result.authorIdEnd = idCol + userid.length;
  }
  if (self) result.authorIdKind = 'self';
  else if (follow) result.authorIdKind = 'follow';
}

// 新格式推文（見 parseModernCommentHeader）。標頭列：推文者／黑名單／原PO 高亮，
// **不給樓層**（`[N]` 就是 server 給的樓號）。推文可點區欄位見 modernHeaderCols；續行的內容從 modernBodyCol 起、
// 到那一列的字尾，日期欄沿用標頭列的（中間的空行只留一格 ⇒ 其餘照樣退出／翻頁）。
// `modern: true` 讓 comment_merge.groupSameAuthorRuns 不把它當舊格式推文合併。
// 樓號另記在 seq（「回覆這則」填 >>N 用）。
// 內容續行（modernCommentBodyText）：該則被黑名單藏起來時回 { hidden }；其餘回
// { modernBody, modernBodyCol, pusher, pusherCont, seq, idCol }（內容提到我（ctx.selfId）時另帶 mentionsSelf）：
// 點推文高亮、右鍵選單跟標頭列一樣。帳號多半不在這一列上 ⇒ pusherCont 記畫面上的大小寫。**不給 userid**：
// 那是「一則推文的第一列」的意思（合併、新推文標記、剛推的那則都靠它數則數）。
// 上一列整列空白、到這一列才知道那個空行也是這一則的 ⇒ 帶 blankBefore，由 computeAnnotations 回頭補標那一列。
// 沒有 ctx.modernThread、或這一則的標頭還沒讀到（反向讀取的 tail 從留言中間開始）時內容列不標 ⇒ 最多少藏
// 幾列，不會藏錯。
function annotateModernComment(text, ctx) {
  const thread = ctx.modernThread;
  const h = parseModernCommentHeader(text, ctx.articleAuthor);
  if (!h) {
    const next = thread ? thread.follow(text) : null;
    if (!next || next.pending) return null;
    const r = { hidden: thread.hidden, modernBody: true };
    if (next.blankBefore) r.blankBefore = true;
    if (thread.hidden) {
      if (!thread.filtered) return r;
      // 篩掉的可以展開（applyCommentFilterSkips 的 filterShown）⇒ 要畫、要點得到，欄位照給。
      r.filtered = true;
    }
    // modernBodyCol：手機推文卡片（P60）把這一列畫成上一張卡片的續行，從這格讀內容。
    r.modernBodyCol = modernCommentBodyCol(text, thread);
    r.pusher = thread.userid;
    r.pusherCont = thread.user || thread.userid;
    if (thread.seq != null) r.seq = thread.seq;
    if (thread.idCol != null) r.idCol = thread.idCol;
    r.contentCol = r.modernBodyCol;
    r.contentEnd = Math.max(cellColOf(text, text.trimEnd().length), r.contentCol + 1);
    if (thread.dateEnd != null) r.dateEnd = thread.dateEnd;
    if (thread.hidden) return r;
    // 提到我：標在含那段字的 │ 內容列（標頭列只有帳號與時間）。
    if (thread.userid !== ctx.selfId && mentionsUser(next.body, ctx.selfId)) r.mentionsSelf = true;
    return r;
  }
  const blocked = isBlockedCommenter(h.userid, ctx.blacklist);
  const filtered = !blocked && isFilteredOut(h.userid, ctx);
  const hidden = blocked || filtered;
  const cols = modernHeaderCols(text, h);
  if (thread) {
    thread.start(h);
    thread.dateEnd = cols.dateEnd;
    thread.hidden = hidden;
    thread.filtered = filtered;
  }
  if (ctx.floorCounter && h.seq != null) ctx.floorCounter.serverNumbered = true;
  // 留言開頭的 >>12：那一樓已經載入而且看得到才記（先查再登記自己）。反向讀取的 tail 沒有 floors（上面還有哪幾樓
  // 不知道）⇒ 不給連結，接合完整篇重算時補上。
  const floors = thread && thread.floors;
  const refs = floors && !hidden ? parseFloorRefs(h.content, floors) : null;
  if (floors && h.seq != null) floors.set(h.seq, hidden);
  const result = { type: 'modern', modern: true, userid: h.userid, hidden, pusher: h.userid, seq: h.seq, ...cols };
  if (h.idCol != null) result.idCol = h.idCol;
  if (refs) {
    result.floorRefs = refs.map((r) => ({ startCol: h.bodyCol + r.start, endCol: h.bodyCol + r.end, from: r.from, to: r.to }));
  }
  if (h.opBare) {
    result.opBare = true;
    // 畫面上沒有 id，手機卡片要自己寫 ⇒ 用保留大小寫的那份（userid 是小寫，比對用）。
    const name = ctx.articleAuthorName;
    if (name && name.toLowerCase() === h.userid) result.opName = name;
  }
  if (filtered) result.filtered = true;
  if (!hidden) {
    markAuthorId(result, h.userid, h.idCol, ctx);
    // 87c3a1f3 之後內容就在標頭列上（「id: 內容」）。
    if (h.content && h.userid !== ctx.selfId && mentionsUser(h.content, ctx.selfId)) result.mentionsSelf = true;
  }
  return result;
}

// 推文者高亮（點推文列 → 該作者的每一則整列 tint）的**唯一述詞**。
//
// 2026-08 從 annotateComment 搬出來：寫進 annotation 就等於讓一個純互動狀態進
// screen_annotate_cache.annotationsKey ⇒ 點一下推文列就炸掉整份增量快取、重建
// 好讀累積長頁的每一列節點。兩個實際回報的症狀：
//   1. 每個 inlinePreviewSlot 被 disposeNode 收掉重建（pinned=null ⇒ 佔位高度
//      歸零）⇒ 圖片佔位盒塌陷再非同步撐回來＝合併推文的空白區閃爍
//   2. 節點抽換落在雙擊的第二個 mousedown 之前 ⇒ 雙擊選字時好時壞
// 現在由 ScreenController 在 build 時現算、切換時逐列搬 class
// （render/screen.js#setSelectedPusher，同 setCursorHighlight 的快路徑）。
//
// 規則與改版前的 annotateComment 逐字等價：黑名單列不 tint。
export function isPusherHighlighted(ann, selectedPusher) {
  return !!(
    selectedPusher &&
    ann &&
    !ann.hidden &&
    ann.pusher === selectedPusher
  );
}

// Article header (first line of a post): "作者  userid (nickname) 看板 board".
// Returns the 原PO id in lower case (for same-author comment highlighting), or
// null when the line is not an author header (e.g. a later page of the article).
//
// 冒號的那一種是 pmore 的**純文字**顯示模式（bpref.rawmode = MFDISP_RAW_PLAIN）：
// server 送的是原始檔頭 `作者: someuser (暱稱) 看板: Test`，不是格式化過的
// `作者  someuser`。「開燈」會替使用者切到那個模式，所以兩種都要吃 —— 否則原PO
// 推文高亮與 long_push_anchor 會在開燈之後靜默失效。
const ARTICLE_AUTHOR_RE = /^\s*作者[:：]?\s+([0-9A-Za-z]+)/;

export function parseArticleAuthor(text) {
  if (!text) return null;
  const m = text.match(ARTICLE_AUTHOR_RE);
  if (!m) return null;
  return m[1].toLowerCase();
}

// 帳號在這一列上原本的大小寫（userid＝比對用的小寫）；這一列沒有它 ⇒ null。只拿來顯示。
export function userIdAsWritten(text, userid) {
  if (!text || !userid) return null;
  for (const m of text.matchAll(/[0-9A-Za-z]+/g)) if (m[0].toLowerCase() === userid) return m[0];
  return null;
}

// 作者欄的「身分 key」，不要求是合法帳號 —— 給錨點比對（long_push_anchor）用，**不給**
// 黑名單／原PO 高亮（那些要的是帳號，繼續用 parseArticleAuthor／parseListAuthor）。
// 系統發的文章 owner 是 `[系統]`（mbbsd/syspost.c#post_msg2 原樣 STRLCPY 進 fhdr.owner）：
// 線上實測文章標頭印 `[系統]`、列表作者欄印 `系統`（上游 readdoent 原樣印 ⇒ 也可能是
// `[系統]`）⇒ 剝掉外層 [] 當同一個 key。已刪除列的 "-"、空欄、中間有空白（欄位切歪）回 null。
export function ownerKey(raw) {
  if (!raw) return null;
  let t = String(raw).trim();
  const m = /^\[(.+)\]$/.exec(t);
  if (m) t = m[1].trim();
  if (!t || t === '-' || /\s/.test(t)) return null;
  return t.toLowerCase();
}

const ARTICLE_OWNER_RE = /^\s*作者[:：]?\s+(\S+)/;

// 文章標頭的作者身分 key：一般帳號同 parseArticleAuthor，系統文章回 `系統`。
export function parseArticleOwner(text) {
  const id = parseArticleAuthor(text);
  if (id) return id;
  const m = text ? text.match(ARTICLE_OWNER_RE) : null;
  return m ? ownerKey(m[1]) : null;
}

// Same header line also carries "看板 board"; the board name is what an AID
// link without an explicit board falls back to. Returned as-is (PTT board
// lookup is case-insensitive), or null when the line is not an author header.
const ARTICLE_BOARD_RE = /看板[:：]?\s+([0-9A-Za-z_-]+)/;

export function parseArticleBoard(text) {
  if (!text) return null;
  const m = text.match(ARTICLE_BOARD_RE);
  return m ? m[1] : null;
}

// Both fields of the header line as ONE event, so callers can't keep a board
// from a PREVIOUS post. 站內信 headers carry 作者/標題/時間 but no 看板 (the field
// only exists in board post files), so a mail's header must CLEAR the tracked
// board — otherwise a suffix-less #AID inside a mail inherits the last board
// read and jumps somewhere unrelated. Returns null when the line is not a
// header at all (later pages of an article), which callers use to keep the
// current value across page-downs.
//
// 作者欄不一定是 userid（mbbsd/syspost.c 的 "[系統]"／"[PTT法院]"），那仍是 header：
// 回 { author: null, board }，讓呼叫端清掉上一篇的原PO，而不是當成翻頁後的非首頁
// 沿用下去。判準只放寬到「userid 或 [ 開頭」：翻頁後 row 0 恰好是以「作者」起頭的
// 內文時，不該被當成 header 而清掉原PO。
const ARTICLE_HEADER_RE = /^\s*作者[:：]?\s+[0-9A-Za-z[]/;

export function parseArticleHeader(text) {
  if (!text || !ARTICLE_HEADER_RE.test(text)) return null;
  return { author: parseArticleAuthor(text), board: parseArticleBoard(text) };
}

// Article header, second line: "標題  [閒聊] 標題文字". Returned RAW (the reply
// prefix is NOT stripped here — subjectKey does that, so both this and a list
// row's title reach the same key). null when the line is not a title header.
//
// The long-push cursor anchor uses it to learn, WHILE STILL IN THE ARTICLE, which
// post the run belongs to — a baseline taken from the list after the first push
// would already be poisoned by whatever moved the cursor (see long_push_anchor).
const ARTICLE_TITLE_RE = /^\s*標題[:：]?\s+(\S.*?)\s*$/;

export function parseArticleTitle(text) {
  if (!text) return null;
  const m = text.match(ARTICLE_TITLE_RE);
  return m ? m[1] : null;
}

// term_view 的「目前這篇」事實（作者／看板／標題）每幀怎麼更新。status＝末列的
// string_util.parseStatusRow 結果。回 {author, board, title} ⇒ 整組覆寫；null ⇒ 沿用。
// row0／row1＝檔頭那兩列（articleHeaderRow 找的，平常就是第 0、1 列）。檔頭只在文章首頁
// （pmore 從第 1 行畫起）⇒ 首頁卻沒有檔頭＝沒有檔頭的特殊文章（進站系統公告、動畫…），
// 必須清空，否則 App Bar 會顯示上一篇的標題。
const NO_ARTICLE_CONTEXT = Object.freeze({ author: null, board: null, title: null });

// 這一幀是不是文章首頁（檔案的第 1 行在 row 0）。
function isArticleTop(status) {
  if (!status) return false;
  return status.rowIndexStart != null ? status.rowIndexStart === 1 : status.pageIndex === 1;
}

// 檔頭在第幾列。平常恆為 0；作者用 E 編輯文章時在最前面多留了空行，檔案第一行就不是「作者:」⇒
// pmore 不格式化檔頭（pmore.c#mf_parseHeaders 只認檔案開頭的 STR_AUTHOR1／2），原樣印在空行
// 下面：
//     （空行）
//     作者: someuser (暱稱) 看板: Test
//     標題: [閒聊] 標題
// 只認「首頁、上面全是空行、作者列緊接標題列」；其他（檔頭整個刪掉、上面還有字）回 0，
// 照沒有檔頭處理。textAt(r)＝第 r 列的文字，rows＝找幾列。
export function articleHeaderRow(textAt, rows, status) {
  if (!isArticleTop(status)) return 0;
  let r = 0;
  while (r < rows && !(textAt(r) || '').trim()) r++;
  if (r === 0 || r + 1 >= rows) return 0;
  return parseArticleHeader(textAt(r)) && parseArticleTitle(textAt(r + 1)) ? r : 0;
}

export function articleContextFromScreen(row0, row1, status) {
  const header = parseArticleHeader(row0);
  if (header) {
    return { author: header.author, board: header.board, title: parseArticleTitle(row1) };
  }
  return isArticleTop(status) ? { ...NO_ARTICLE_CONTEXT } : null;
}

// 手機 App Bar 捲過檔頭後的副標（P58）：作者 id（保留大小寫，_articleAuthor 是小寫比對用）
// ＋發文時間「MM/DD HH:MM」。時間列是 pmore 檔頭第三列 `時間  Wed Aug 12 00:19:48 2026`
// （ctime 形狀；純文字模式是 `時間: …`）。row0 不是檔頭 ⇒ null（沿用）；時間認不出 ⇒ time null。
const ARTICLE_TIME_RE = /^\s*時間[:：]?\s+[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2})/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function articleBylineFromScreen(row0, row2) {
  if (!parseArticleHeader(row0)) return null;
  const a = String(row0).match(ARTICLE_AUTHOR_RE);
  let time = null;
  const t = row2 ? String(row2).match(ARTICLE_TIME_RE) : null;
  const mon = t ? MONTHS.indexOf(t[1]) : -1;
  if (mon >= 0) {
    const pad = (n) => String(n).padStart(2, '0');
    time = pad(mon + 1) + '/' + pad(+t[2]) + ' ' + pad(+t[3]) + ':' + t[4];
  }
  return { author: a ? a[1] : null, time: time };
}

// 離開文章（settle 判定，不吃逐幀抖動）⇒ 整組清空，免得哪個消費端漏清又顯示舊值。
// 例外都是「之後還會回到同一篇的非首頁」：好讀 functionMode（推文／回應 prompt、
// 編輯器）、跳行修補的 prompt、按任意鍵繼續。
export function shouldClearArticleContextOnSettle({ pageState, functionMode, healInFlight }) {
  if (pageState === PAGE_STATE.READING || pageState === PAGE_STATE.PASS) return false;
  return !functionMode && !healInFlight;
}

// Board list column map — 逐欄對 mbbsd/bbs.c#readdoent 的 printf 序列推出來的
// （pttbbs @ c1ff72df；先前是 live 校準值，現已與官方 source 對上）：
//
//   cols  來源                                              內容
//   0-6   prints("%7d", num)                                序號（置底文改印
//                                                           "  " ANSI "  ★ " ＝同寬 7 cells）
//   7     printf 字面 " "                                    空格
//   8     "%c" type                                         ' '/'+'/'~'/'*'/'#'/'m'/'M'/'='/'!'/'s'/'S'/'D'
//   9-10  ESC "[0;1;3%4.4s" 的後 2 字                        推文數（"爆"/"XX"/數字，前 2 字被吃進 ANSI）
//   11-16 prints("%-6.5s", ent->date)（或 IS_LISTING_MONEY   日期 " 6/05" / 金額
//         的 " ---- " / "%5d "）
//   17-29 prints("%-13.12s", ent->owner)                    作者（≤12 字 + ≥1 格 padding）
//   30-31 outs(mark)                                        □ / R: / 轉 / 鎖 / 隱 / ˇ / 空白（2 cells）
//   32    outc(' ')
//   33-   title                                             標題（w = t_columns - 34）
//
// LIST_AUTHOR_COL_END(29) 是 **owner 內容**（%.12s）的 end-exclusive，用來切作者字串；
// 標題區起點是 LIST_TITLE_COL_START(30)，兩者差一格 padding —— 別混用。
// Fail-safe: if the extracted text is not a plain userid we
// return null and the row is NOT hidden, so we never hide a legitimate post by
// mistake. Pinned rows (★) — and, with the OLD cursor generation, the cursor row (●)
// — carry a leading full-width char that shifts the columns; realignListColumns below
// compensates for it. The current '>' cursor is half-width and shifts nothing.
export const LIST_AUTHOR_COL_START = 17;
export const LIST_AUTHOR_COL_END = 29;
export const LIST_TITLE_COL_START = 30;
const USERID_RE = /^[0-9A-Za-z]+$/;

// The board-list keyboard cursor, TWO generations (pttbbs include/common.h):
//
//   舊 STR_CURSOR2 "●"  全形，佔 cells [0,1]：蓋掉 %7d 序號的前導空格 ＋ 最高位
//                       數字。rowToText 折疊 2 cells → 1 char ⇒ 後面每欄左移一格。
//   新 STR_CURSOR  ">"  半形，只佔 cell [0]：蓋掉前導空格，6 位序號完整可見，
//                       欄位不位移。
//
// 切換點＝pttbbs `b9a5029f` "cleanup(cursor): Always do CURSOR_ASCII"（2026-08-11）：
// 廢除 UF_CURSOR_ASCII 使用者旗標，全站強制 ASCII 游標（`mbbsd/stuff.c#cursor_show`
// 一律 `outs(STR_CURSOR)`，看板列表的 `mbbsd/psb.c#psb_default_cursor` 同步）。
//
// **兩代都必須認得**：`tests/e2e/cassettes/*.json` 是舊 server 錄的 raw bytes，
// offline e2e 是 CI gate。只換不加＝ offline 全紅。認得的地方共四處，改一處就要想到
// 另外三處：`parseListArticleNum`（strict）、`parseListArticleNumLoose`（strip 集合）、
// `term_view.js#serverCursorWidth`（還原被蓋的 cell 數，以 `isLeadByte` 判寬）、
// 以及下方的 `hasServerCursorMark`（閃爍游標抑制）。
//
// 反向：**我們自己畫**的假游標（列表好讀視窗）一律 `>`，見 `list_window.js#labelListCursor`。

const OLD_CURSOR_GLYPH = '●'; // ● (STR_CURSOR2，舊 server)

// 終端機游標所在的那一格，是不是 PTT 自己畫的鍵盤游標記號？
//
// 不變量（pttbbs `mbbsd/stuff.c#cursor_show`）：
//     move(row, column); outs(STR_CURSOR); move(row, column);
// 印完游標記號後**把終端機游標移回同一格**，看板列表的 `mbbsd/psb.c#psb_default_cursor`
// 用 `outs(STR_CURSOR "\b")` 達成同樣效果。所以「這一格就是游標記號」＝「PTT 已經自己畫了
// 游標」，此時我們的閃爍游標是重複資訊（term_view.js#refreshCursorVisibility）。
// 反之輸入框／編輯器不走 cursor_show，該格是內容或空白 → 閃爍游標照舊顯示。
//
// 半形 '>' 佔一格；舊的全形 ● 是 DBCS pair（cell 存單一 Big5 byte，故走 rowToText 還原）。
export function hasServerCursorMark(line, x) {
  if (!line || x == null || x < 0 || x >= line.length) return false;
  const c = line[x];
  if (!c) return false;
  if (!c.isLeadByte) return c.ch === '>';
  return rowToText(line.slice(x, x + 2)) === OLD_CURSOR_GLYPH;
}

// Pinned rows carry a full-width ★, and the OLD cursor a full-width ●. rowToText
// collapses each 2-cell DBCS glyph to ONE Unicode char, so such a leading wide
// marker shifts every later column LEFT by one — col 17-28 then yields a truncated
// author (e.g. "jhengkunlin" → "hengkunlin"), so the blacklist match (and thus the
// hidden state) silently drops on whichever row the cursor is sitting on. Re-pad one
// space per leading wide char (codepoint > 0x7F within the ASCII prefix region) to
// restore the fixed-column alignment before slicing. Normal rows — and rows under
// the NEW half-width '>' cursor — have an all-ASCII prefix → no padding needed,
// which is exactly right: '>' occupies one cell and shifts nothing.
function realignListColumns(text) {
  let pad = 0;
  for (let i = 0; i < text.length && i < LIST_AUTHOR_COL_START; ++i) {
    pad += charCells(text.charAt(i)) - 1;
  }
  return pad ? ' '.repeat(pad) + text : text;
}

export function parseListAuthor(text) {
  if (!text || text.length < LIST_AUTHOR_COL_START) return null;
  const row = realignListColumns(text);
  const author = row.substring(LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END).trim();
  if (!author || !USERID_RE.test(author)) return null;
  return author.toLowerCase();
}

// 列表列依**格**切 [start, end)：rowToText／getRowText 把兩格的寬字收成一個字，
// realignListColumns 只補得回作者欄**之前**的寬字（★／●）；作者欄自己有寬字時
// （系統文章的 `系統`／`[系統]`）後面的標題欄會整段左移，只能逐字累計格數來切。
// 跨在 start 上的寬字（左半在 start 之前）不算進來。
function sliceListCells(text, start, end) {
  const stop = end == null ? Infinity : end;
  let cell = 0;
  let out = '';
  for (const ch of text) {
    if (cell >= stop) break;
    const w = charCells(ch);
    if (cell >= start && cell + w <= stop) out += ch;
    cell += w;
  }
  return out;
}

// 作者欄的身分 key（見 ownerKey）：一般帳號同 parseListAuthor，系統文章回 `系統`。
export function parseListOwner(text) {
  if (!text) return null;
  return ownerKey(sliceListCells(text, LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END));
}

// Board list title column. Same calibration as parseListAuthor: the author field
// ends at LIST_AUTHOR_COL_END (col 29) and the title region (incl. the "R:" reply
// marker / "□"/"轉" state glyph) follows to end of line, e.g.:
//   " 350024 + 2 6/14 a0930307148  R: [閒聊] 烙印勇士384 …"
//   "                              ^29(title region)"
// Returns the title lower-cased for case-insensitive keyword matching, or '' when
// the row is too short. Unlike the author we do NOT validate the shape — any text
// in this region is a candidate for substring keyword matching, and a non-matching
// row is simply never hidden (fail-safe).
export function parseListTitle(text) {
  return parseListTitleRaw(text).toLowerCase();
}

// Raw-case variant of parseListTitle, for the quick-add-title-blacklist modal
// prefill: the user edits the REAL title, so casing must be preserved (matching
// itself is case-insensitive — parseTitleBlacklist lower-cases the keywords).
// 依格切（sliceListCells）：開頭的 ★／● 與作者欄裡的寬字都不會讓標題區位移。
export function parseListTitleRaw(text) {
  if (!text) return '';
  return sliceListCells(text, LIST_AUTHOR_COL_END).trim();
}

// 列表標題區開頭的類型記號（bbs.c#readdoent 的 mark：□ 一般／R: 回文／轉 轉錄／鎖、隱 站方隱藏／ˇ 連署），
// 後面固定接一個空白。去掉它＝同一個標題在原文、回文、轉錄上都一樣的那一段；大小寫不動。
export function stripListTitleMark(title) {
  return (title || '').replace(/^(?:R:|[□轉鎖隱ˇ])(?: +|$)/, '');
}

// Which quick-blacklist region a screen column falls in on a board-list row.
// Columns are fixed screen cells (欄位表見上方 readdoent 對照)：作者欄 %-13.12s
// 佔 [17, 30)、標題區（mark 起）從 30。col 29 是作者欄自己的 padding 格，屬
// author —— 舊版用 LIST_AUTHOR_COL_END(29) 當標題起點，點在該格會誤判成 title。
// Anything left of the author field (seq/push/date) is neither.
export function listColRegion(col) {
  if (col >= LIST_TITLE_COL_START) return 'title';
  if (col >= LIST_AUTHOR_COL_START) return 'author';
  return null;
}

// Append one entry to a newline-separated blacklist pref string (works for both
// `blacklist` and `titleBlacklist`). Dedup is case-insensitive on trimmed lines;
// returns the new string, or null when nothing needs writing (already present /
// empty entry) so callers can skip the whole persist+sync+redraw pipeline.
export function appendBlacklistEntry(existing, entry) {
  const trimmed = (entry || '').trim();
  if (!trimmed) return null;
  const lines = (existing || '').split('\n');
  const lower = trimmed.toLowerCase();
  for (let i = 0; i < lines.length; ++i) {
    if (lines[i].trim().toLowerCase() === lower) return null;
  }
  // 去尾端換行用迴圈，不用 /\n+$/：中間有一長串換行時那個 regex 是平方時間（CodeQL js/polynomial-redos）。
  const src = existing || '';
  let end = src.length;
  while (end > 0 && src.charCodeAt(end - 1) === 10) end--;
  const base = src.slice(0, end);
  return base ? base + '\n' + trimmed : trimmed;
}

// 從名單字串拿掉一筆（appendBlacklistEntry 的反向，取消關注與加入黑名單後的「復原」用）：同一套比對
// （去頭尾空白、不分大小寫），其他行原樣保留。名單裡沒有這一筆 ⇒ null（不用存檔）。
export function removeBlacklistEntry(existing, entry) {
  const lower = (entry || '').trim().toLowerCase();
  if (!lower) return null;
  const lines = (existing || '').split('\n');
  const kept = lines.filter((line) => line.trim().toLowerCase() !== lower);
  return kept.length === lines.length ? null : kept.join('\n');
}

// 名單裡那一筆原本的寫法（大小寫照使用者填的）；沒有 ⇒ null。只拿來顯示。
export function blacklistEntryAsWritten(existing, entry) {
  const key = listLineKey(entry);
  const line = key && (existing || '').split('\n').find((l) => listLineKey(l) === key);
  return line ? line.trim() : null;
}

// removeBlacklistEntry 的復原：把 before（拿掉前的名單）裡的那一行加回**目前**的名單，放回原本的
// 鄰居旁邊（前一行還在就接在它後面，否則接在後一行前面，都不在才加到最後）。只加這一行，
// before 的其他內容不寫回去。順序有意義：標題關鍵字先列的先算命中。已經有這一筆 ⇒ null。
export function restoreBlacklistEntry(existing, entry, before) {
  const key = listLineKey(entry);
  const old = (before || '').split('\n');
  const at = key ? old.findIndex((l) => listLineKey(l) === key) : -1;
  if (at < 0) return appendBlacklistEntry(existing, entry);
  const lines = (existing || '').split('\n');
  const indexOfLine = (l) => (listLineKey(l) ? lines.findIndex((x) => listLineKey(x) === listLineKey(l)) : -1);
  if (indexOfLine(old[at]) >= 0) return null;
  const insertAt = (i) => [...lines.slice(0, i), old[at], ...lines.slice(i)].join('\n');
  for (let i = at - 1; i >= 0; --i) {
    const prev = indexOfLine(old[i]);
    if (prev < 0) continue;
    // 中間原本隔著的空行照樣留在前面（使用者拿空行分組）。
    let pos = prev + 1;
    for (let gap = at - i - 1; gap > 0 && pos < lines.length && !listLineKey(lines[pos]); --gap) ++pos;
    return insertAt(pos);
  }
  for (let i = at + 1; i < old.length; ++i) {
    const next = indexOfLine(old[i]);
    if (next >= 0) return insertAt(next);
  }
  return appendBlacklistEntry(existing, old[at]);
}

function listLineKey(line) {
  return (line || '').trim().toLowerCase();
}

// Board list article sequence number (the leading numeric column, e.g.
// " 352960 + 4 6/05 author title" → 352960). It is monotonic across the board, so
// list easy reading uses it as the stable de-dup key when accumulating pages and as
// the jump target when opening an article (type the number → cursor jumps there).
// Returns the int, or null for rows where it is not readable: the ★pinned rows
// (公告/置底) which PTT shows as "★" instead of a number, separators, the bottom
// status row, AND — with the OLD full-width cursor only — the keyboard-cursor row.
//
// Cursor handling differs per generation (see the LIST_CURSOR_* block above):
//   舊 ●  overwrites the first 2 cells (leading space + the number's top digit), so
//         the number is genuinely obscured (" 350039" → "●50039") → null. That is
//         deliberate: list easy reading recovers that one row's number from the same
//         article on an adjacent (cursor-free) page (term_view accumulateListLines);
//         a wrong number would corrupt de-dup and jump-to-open.
//   新 >  covers only the leading padding space, so the number is fully readable —
//         the leading '>' is stripped and the row parses like any other. Getting this
//         wrong made facts.cursorRowNum permanently null, so every jump transaction's
//         expect (`facts.cursorRowNum === num`) starved → open/End/Home/prefetch all
//         timed out（使用者實測「文章列表好讀讀取卡住」）.
// A 7-digit board number would fill col 0 and thus be covered by '>' too; the
// neighbour-recovery path still handles it (parseListArticleNumLoose).
export function parseListArticleNum(text) {
  if (!text) return null;
  const m = realignListColumns(text).match(/^[>\s]*(\d+)\s/);
  if (!m) return null;
  return parseInt(m[1], 10);
}

// A deleted-article row: pttbbs paints "-" in the author column for both
// self-deleted 「(本文已被刪除) [author]」 and mod-deleted 「(已被xxx刪除)
// <author>」 rows（upstream cf19382f 起別人刪的改寫「(本文已被移除) <author>」／
// 「(已被xxx移除) <author>」，作者欄仍是 "-"：只看作者欄，新舊標題都吃）。 parseListAuthor deliberately rejects it (USERID_RE), so slice
// the same realigned column here. These rows cannot be opened (Enter never
// yields an article → the serialized open would time out), so list hiding
// treats them exactly like blacklisted rows.
export function isDeletedListRow(text) {
  if (!text || text.length < LIST_AUTHOR_COL_START) return false;
  const row = realignListColumns(text);
  return row.substring(LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END).trim() === '-';
}

// 站方隱藏的文章（^E，FILE_HIDE；pttbbs 0713c0f 之前叫「鎖定」，這裡的 locked 是那時的名字）。
// mbbsd/bbs.c#readdoent 的長相：mark「隱」、標題換成「[已隱藏]」（d299e1e 起），之前是 mark「鎖」＋
// 原標題；推文欄都固定是 "--"。連署文的 mark 恆為 ˇ（FILE_PETITION 先判）⇒ 只剩 "--" 看得出來。
// 跟刪除文一樣打不開：read_post → READ_SKIP，read.c 的 `if (mode == READ_SKIP) mode = lastmode;`
// ⇒ 畫面完全不動（序列化開文會等到逾時）。
// 不算在內、開得了的兩種：
//   - 板主鎖定（m+L，不能回文推文）：列表上只有 type 是「!」，記號與推文數照常。
//   - 使用者在 PTT 封鎖的作者（SUBJECT_BLOCKED）：推文欄也是 "--"，標題換成「[已封鎖]」，mark 空白
//     （58307d9～d299e1e 之間也是「鎖」）。封鎖的作者、文章又被隱藏時畫面跟單純封鎖一樣，當開得了。
const LIST_BLOCKED_TITLE = '[已封鎖]';
const LIST_HIDDEN_TITLE = '[已隱藏]';
const HIDDEN_ROW_MARKS = ['鎖', '隱', 'ˇ'];
export function isLockedListRow(text) {
  if (!text || text.length <= LIST_TITLE_COL_START || text.indexOf('--') < 0) return false;
  return (
    sliceListCells(text, 9, 11) === '--' &&
    HIDDEN_ROW_MARKS.includes(sliceListCells(text, LIST_TITLE_COL_START, LIST_TITLE_COL_START + 2).trim()) &&
    sliceListCells(text, LIST_TITLE_COL_START + 2).trim() !== LIST_BLOCKED_TITLE
  );
}

// 列表那一列的主題是不是 PTT 換上去的字（真標題畫面上看不到）⇒ 不能拿來比同主題。
export function isMaskedListSubject(subject) {
  return subject === LIST_BLOCKED_TITLE || subject === LIST_HIDDEN_TITLE;
}

// 列表上「按 Enter 不會開出文章」的列：刪除文＋站方隱藏的文章。列表好讀把它們當黑名單命中隱藏。
export function isUnopenableListRow(text) {
  return isDeletedListRow(text) || isLockedListRow(text);
}

// 已讀文章低亮（pref dimReadArticles）的已讀判定。**按 cell 讀**（TermChar[]，不走
// rowToText）：pttbbs `mbbsd/bbs.c#readdoent` 把 type 字元畫在 cell 8 —— `%7d` 序號
// ＋ `" %s%c"`（空白＋typeattr ANSI＋type）；置底列 `"  " "  ★ "` 同樣 7 格。
//   已讀：' '（無標記）、m（M 已讀）、s（S 已讀）、*（板主模式文摘已讀）
//   未讀：+、~（讀過但有新推文）、M、=、S、#（文摘未讀）
//   其餘（! solved、D tag）蓋掉了未讀資訊 ⇒ 不判定（回 false，不低亮）。
// 前 7 格須含序號數字或 ★（擋掉表頭與空白列），cell 7 須為空白。
const LIST_TYPE_COL = 8;
const LIST_READ_TYPES = new Set([' ', 'm', 's', '*']);
export function isListRowRead(chars) {
  if (!chars || chars.length <= LIST_TYPE_COL) return false;
  const lead = rowToText(chars.slice(0, LIST_TYPE_COL - 1));
  if (!/[0-9★]/.test(lead)) return false;
  if (chars[LIST_TYPE_COL - 1].ch !== ' ') return false;
  return LIST_READ_TYPES.has(chars[LIST_TYPE_COL].ch);
}

// Native-mode blacklisted list row → a deleted-article-style notice line, structured
// to match the way pttbbs paints a deleted row so it lines up in the grid:
//   "  62349 + 6 7/09 -            □ （本文已被黑名單） someone"
// The author column is blanked to '-' (12-wide field), then a space + □ state glyph
// at the title column, then the FULL-WIDTH-parenthesised 「（本文已被黑名單）」 (half-
// width ASCII parens break the 2-cell CJK rhythm and skew every following glyph — the
// 「排版歪掉」 bug) and the original author (kept in its original case).
//
// The PREFIX is the RAW (un-realigned) text: under the OLD full-width ● cursor the
// glyph covers cells [0,1] and rowToText collapses it to one char, so a realigned
// prefix would insert a padding space and shift the whole line right (the
// cursor-moves-and-layout-jumps bug). Keeping the raw prefix preserves the cursor
// mark exactly where the server drew it — and the NEW half-width '>' needs no
// compensation at all (one cell, one char). Only the AUTHOR is read from the
// realigned text (the wide cursor shifts that column, so realign is needed to slice
// it). rawPrefixLen = author column minus the count of leading wide glyphs realign
// would have padded.
// Optional `label` overrides the trailing token: author-blacklist hits omit it
// (show the author, the reason IS the author); title-keyword hits pass the
// matched keyword so the notice tells the user WHICH keyword fired.
export function blacklistNoticeText(text, label) {
  const raw = text || '';
  let wide = 0;
  for (let i = 0; i < raw.length && i < LIST_AUTHOR_COL_START; ++i)
    wide += charCells(raw.charAt(i)) - 1;
  const prefix = raw.substring(0, LIST_AUTHOR_COL_START - wide); // seq + date (+● if cursor)
  const author = realignListColumns(raw)
    .substring(LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END)
    .trim();
  // '-' at the author column, then pad to the title column (the □ sits one cell past
  // the 12-wide author field, exactly like a deleted row).
  const gap = ' '.repeat(LIST_AUTHOR_COL_END - LIST_AUTHOR_COL_START);
  return prefix + '-' + gap + '□ （本文已被黑名單） ' + (label || author);
}

// A board-list ★pinned (置底/公告) row: it carries normal article columns (a valid
// author, hence a real article) but PTT prints a ★ instead of a sequence number. List
// easy reading accumulates these as ordinary rows keyed by their title (no number to key
// on) instead of dropping them — they live at the very bottom of the board (below the
// newest article), so they naturally end up as the last rows of the ascending buffer.
//
// Distinguishes pinned rows from: status / separator / blank rows (no valid author →
// false) and normal/cursor article rows (a number is present). IMPORTANT: only call this
// on rows whose RECOVERED number (pageArticleNums) is null — under the OLD full-width ●
// cursor the row has no readable number from text alone (the ● covers it) but
// pageArticleNums recovers it from a neighbour, so the caller classifies it as numbered
// before reaching here. Under the NEW '>' cursor the number reads directly, so a
// cursor-on-article row is rejected here on the number alone.
export function isPinnedListRow(text) {
  if (!text) return false;
  if (parseListArticleNum(text) != null) return false;
  return parseListAuthor(text) != null;
}

// Loose variant: the VISIBLE leading digits on a cursor row. With the OLD full-width
// ● the top digit is covered (e.g. "●49886" → 49886, missing the top "3"); with the
// NEW half-width '>' nothing is covered and this agrees with the strict parse.
// Strips a leading cursor-mark/space run, then reads the digit run. Returns null
// when no digits follow (header / a pinned ★ row / status row). Only meaningful
// when paired with recoverCursorArticleNum to restore the covered high-order digit
// from a neighbour. Exported ALSO as the pinned-map guard in accumulateListLines:
// a row with visible digits after stripping the cursor mark is a covered NUMBERED
// row (a mid-response frame can paint the cursor on a row that is not buf.cur_y — no
// neighbour recovery), never a pinned row. `classifyListScreen`'s board-tail
// short-page rule also depends on it (a tail page may hold ONE numbered row).
//
// MUST NOT strip ★: unlike the cursor marks, ★ marks a genuine pinned row and NEVER covers an
// article number (pinned rows have none — PTT prints ★ where the number would go).
// The column right after ★ is the push-count (推文數), which is often a bare integer
// (e.g. "★    4 …", "★   35 …" — announcements without an m/M/=/+ mark). Stripping
// ★ exposed that push count → the guard misread the pinned row as a numbered one and
// dropped it, so those announcements vanished from the buffer (user-reported「部分置底
// 文固定消失」). Leaving ★ in place shields the push count: `^(\d+)` never matches a
// row that still starts with ★ — that holds for BOTH cursor generations (a pinned row
// under the new cursor reads ">   ★ …", the ★ still blocks).
export function parseListArticleNumLoose(text) {
  if (!text) return null;
  const m = text
    .replace(/^[\s●>]+/, '')
    .match(/^(\d+)\b/);
  return m ? parseInt(m[1], 10) : null;
}

// 這一列**真的長得像看板文章列表的一列**嗎？黑名單標註（screen_annotations 的
// PAGE_LIST 分支）與 visibleListIndices 的逐列守門。
//
// 為什麼需要它：`term_buf.setPageState` 沒有 reset 分支（見 docs/pttbbs-screen-
// protocol.md §5.1），從列表叫出來的整頁畫面（Ctrl-P 發文、板規、精華區…）會**沿用**
// 上一幀的 pageState 2，而 term_view 的 _inBoardListContext 又是黏的 ⇒ 標註層的
// 「這是列表嗎」兩個輸入都不可信。逐列解析本身也不設防：parseListTitleRaw 對任何
// 長度 > LIST_AUTHOR_COL_END 的列都回傳 col≥29 的整段文字 ⇒ 發文分類列
// 「種類：1.閒聊 … 7.Vtub 8.自介 (1-8或不選)」的 col≥29 含 "Vtub"，只要使用者的標題
// 黑名單有 vtub 就整列被換成「（本文已被黑名單）」通知列（2026-09-05 錄製檔）。
// 文件早就寫了「任何『這個畫面是不是列表』的判斷都不可以只看 pageState」——這裡就是
// 那個指紋。
//
// 判準（三者取聯集，順序即成本）：
//   1. 作者欄是 '-' ＝ 被刪除文（parseListAuthor 會拒絕它，所以要先問）。
//   2. **先要求合法的 userid 作者欄**（或日期欄像日期＋作者欄非空，見
//      hasNonUseridOwner）。少了這關就形同虛設：parseListArticleNumLoose
//      是 `^(\d+)\b`，板規的「1. 不得…」會回 1 而放行。
//   3. 有編號（loose ⇒ 連舊全形 ● 游標蓋掉最高位的那一列也算）或有 ★（置底文沒有
//      編號，PTT 把 ★ 印在編號欄）。★ 這關與 list_session.js 既有的
//      `t.indexOf('★') >= 0 && isPinnedListRow(t)` 是同一個判準。
// 與 list_session.js#classifyListScreen 內的區域 listShapedRow 是同一個概念，
// 但那邊只在**已確認是列表畫面**的 entry 區裡用，可以寬鬆；這裡是畫面身分本身
// 不可信的場合，所以嚴格。
export function isListShapedRow(text) {
  if (!text) return false;
  if (isDeletedListRow(text)) return true;
  if (parseListAuthor(text) == null && !hasNonUseridOwner(text)) return false;
  return parseListArticleNumLoose(text) != null || text.indexOf('★') >= 0;
}

// 作者欄不是 userid 的文章列（PttCurrent 的「系統」公告：owner 是任意字串，
// `mbbsd/bbs.c#readdoent` 照樣 %s 印出）。parseListAuthor 拒絕它，改以日期欄
// （`%-6.5s` 的 ent->date，col 11-15，如 " 9/20"／"10/01"）＋作者欄非空認列表形。
// 只用在 isListShapedRow；黑名單作者比對仍只認 userid。
const LIST_DATE_COL_START = 11;
const LIST_DATE_RE = /^[ \d]\d\/\d\d$/;
// 列表列的日期欄（` 9/20`／`10/01`，trim 後回傳）；不是日期形就回 null。
// 長推文從列表開始時（P90）把它跟作者＋主題一起當成「還是同一篇」的身分。
export function parseListDate(text) {
  if (!text || text.length < LIST_DATE_COL_START + 5) return null;
  const s = realignListColumns(text).substring(LIST_DATE_COL_START, LIST_DATE_COL_START + 5);
  return LIST_DATE_RE.test(s) ? s.trim() : null;
}

function hasNonUseridOwner(text) {
  if (text.length < LIST_AUTHOR_COL_START) return false;
  const row = realignListColumns(text);
  if (!LIST_DATE_RE.test(row.substring(LIST_DATE_COL_START, LIST_DATE_COL_START + 5)))
    return false;
  return row.substring(LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END).trim() !== '';
}

// Recover a cursor row's full article number from its visible suffix and a clean
// neighbour's number. The cursor ● covers only the high-order digit(s); board numbers
// are monotonic and neighbours are numerically close, so the covered high part equals
// the neighbour's value rounded to the suffix's magnitude. P = 10^(suffix digit count):
//   recover = round((neighbour - suffix) / P) * P + suffix
// e.g. suffix 49886 (5 digits, P=100000), neighbour 349887 → round(3.00001)*100000+49886
// = 349886. Correct across a high-digit boundary too (suffix 49999, neighbour 350000 →
// 349999). The user's insight: the obscured leading digits match the neighbour's.
export function recoverCursorArticleNum(suffix, neighbor) {
  if (suffix == null || neighbor == null) return null;
  const P = Math.pow(10, String(suffix).length);
  return Math.round((neighbor - suffix) / P) * P + suffix;
}

// Per-row article numbers for one painted board-list page. `rowTexts` are the rows'
// getRowText output (DBCS collapsed), `cursorY` the buf.cur_y of the ●cursor row.
// Returns an array parallel to rowTexts: the article number for real article rows
// (the cursor row recovered from its nearest numbered neighbour), or null for
// header / pinned-★ / status / blank rows. Pure; regression-tested against captured
// live rows in tests/unit. Used by accumulateListLines for monotonic-number de-dup.
export function pageArticleNums(rowTexts, cursorY) {
  const nums = rowTexts.map(parseListArticleNum);
  if (
    cursorY != null && cursorY >= 0 && cursorY < rowTexts.length &&
    nums[cursorY] == null
  ) {
    const suffix = parseListArticleNumLoose(rowTexts[cursorY]);
    if (suffix != null) {
      let neighbor = null;
      for (let d = 1; d < rowTexts.length && neighbor == null; ++d) {
        if (nums[cursorY + d] != null) neighbor = nums[cursorY + d];
        else if (nums[cursorY - d] != null) neighbor = nums[cursorY - d];
      }
      if (neighbor != null) nums[cursorY] = recoverCursorArticleNum(suffix, neighbor);
    }
  }
  // Monotonicity repair: a board list ascends top→bottom, so a numbered row can never be
  // SMALLER than a confirmed earlier one. When PTT leaves the leading digit cell of a row
  // blank (a partial-redraw artifact after the keyboard cursor moves off it — e.g. the
  // newest article 351903 painted as "  51903"), parseListArticleNum reads the truncated
  // value, which is NOT the cursor row so the recovery above misses it. Recover any such
  // drop from the previous confirmed number; recoverCursorArticleNum is a no-op when the
  // value isn't actually truncated (fewer digits → smaller P → real fix; same digits → 0).
  let prev = null;
  for (let i = 0; i < nums.length; ++i) {
    if (nums[i] == null) continue;
    if (prev != null && nums[i] < prev) {
      const fixed = recoverCursorArticleNum(nums[i], prev);
      if (fixed > nums[i]) nums[i] = fixed;
    }
    prev = nums[i];
  }
  return nums;
}

// PTT appends these lines between the article body (incl. signature) and the
// real comments. BePTT latches on them — see FloorCounter.nonComment.
// 錨列首：PTT 一律另起一列寫（edit.c、bbs.c 的 STR_POST_MARK）。留言續行（「id: ※ 文章網址: …」）
// 貼到的不是這篇的 meta 列，認錯會把樓數歸零。
const META_LATCH_RE = /^※ (發信站|文章網址): /;

// Running floor counter for an article. seq = overall floor number; sub = ordinal
// within the same type (推/噓/→). Reset per article (new post entered).
//
// Implements BePTT's floor algorithm (decompiled 7.0.9, login-mode telnet parser —
// the behavior the user verified; see docs/enhanced-addon.md):
//   - comment rows take the next floor (next), fake ones in the body included;
//   - until the article's "※ 發信站:"/"※ 文章網址:" line is seen, every
//     non-comment row (blank ones too) zeroes the counters (nonComment);
//   - that meta line is a one-way latch (cleared per article by reset): after it,
//     non-comment rows like "※ 編輯:" never interrupt the numbering.
// Net effect: body/signature fake comments get transient numbers but the meta
// lines always sit between them and the real comments, so real floors start at 1.
// Every later meta line restarts the count (pmore's comments_start is the region
// after the LAST "※ " line): a body that pastes another post's ending — its own
// "※ 發信站" plus its comments — no longer shifts this post's floors.
// Known BePTT-identical limit: in articles with no meta lines, a blank row
// between comments re-counts.
export class FloorCounter {
  constructor() {
    this.reset();
  }

  reset() {
    this.seq = 0;
    this.push = 0;
    this.shu = 0;
    this.arrow = 0;
    this.metaSeen = false;
    // 這篇的留言 PTT 自己有編樓號（annotateModernComment 設）。實況裡併進上一樓的、太長的留言是用舊格式送來的
    //（mbbsd/post.c#CommentAddRecord）⇒ 自己數的一定不對，不編。
    this.serverNumbered = false;
  }

  // Called (via annotateComment) for every article row that is NOT a comment.
  // Returns true on a meta line, so callers that accumulate their own totals
  // (CommentScanner, FilterChipCounter) can zero them at the same moment.
  nonComment(text) {
    const meta = !!(text && META_LATCH_RE.test(text));
    if (!this.metaSeen || meta) {
      this.seq = 0;
      this.push = 0;
      this.shu = 0;
      this.arrow = 0;
    }
    if (meta) {
      this.metaSeen = true;
      this.serverNumbered = false; // 上面那些是內文裡貼的
    }
    return meta;
  }

  next(type) {
    if (this.serverNumbered) return undefined;
    this.seq++;
    let sub;
    if (type === '推') sub = ++this.push;
    else if (type === '噓') sub = ++this.shu;
    else sub = ++this.arrow;
    return { seq: this.seq, sub, type };
  }
}

// 推文篩選切換鈕的則數（P44，docs/comment-filter.md）：逐列餵好讀累積頁的文字，數「點了那顆之後看得到幾則」。
// - 推文的範圍＝樓層的範圍（FloorCounter 的閂：過了「※ 發信站／文章網址」那一列才算），
//   內文裡引用的推文長相不算。一列都還沒過閂 ⇒ seen 為 false，呼叫端不標數字（認不出就不標）。
// - 推／噓只數舊格式（新格式推文看不出種類，篩選也不收它）；全部／原 PO／帳號兩種格式都數。
// - opAuthor：原 PO（小寫帳號，不知道給 null）⇒ 經典醒目主題裡原 PO 沒有帳號的留言才認得出（同
//   article_tools.analyzeArticle）。晚一點才知道原 PO 是誰 ⇒ 呼叫端換一個新的從頭數。
// - 黑名單的人不算（篩不篩都看不到）。新格式的 `│` 內容列跟著標頭，本來就不另計。
export class FilterChipCounter {
  constructor(blacklist, opAuthor) {
    this.blacklist = blacklist || null;
    this.opAuthor = opAuthor || null;
    this.latch = new FloorCounter();
    this.scanned = 0;
    this.all = 0;
    this.push = 0;
    this.boo = 0;
    this.byUser = new Map();
  }

  feed(text) {
    this.scanned++;
    const c = parseComment(text);
    const h = c ? null : parseModernCommentHeader(text, this.opAuthor);
    if (!c && !h) {
      if (this.latch.nonComment(text)) {
        this.all = 0;
        this.push = 0;
        this.boo = 0;
        this.byUser = new Map();
      }
      return;
    }
    if (!this.latch.metaSeen) return;
    const id = c ? c.userid : h.userid;
    if (this.blacklist && this.blacklist.has(id)) return;
    this.all++;
    if (c && c.type === '推') this.push++;
    else if (c && c.type === '噓') this.boo++;
    this.byUser.set(id, (this.byUser.get(id) || 0) + 1);
  }

  get seen() {
    return this.latch.metaSeen;
  }

  // 每顆切換鈕的則數（data-filter 的 key）；author／userid 小寫，沒有就 0。
  counts(author, userid) {
    const u = (id) => (id ? this.byUser.get(String(id).toLowerCase()) || 0 : 0);
    return { all: this.all, push: this.push, boo: this.boo, op: u(author), user: u(userid) };
  }
}

// Cross-page de-duplication for easy reading. When PTT pages down, the top of the
// new screen re-displays the bottom rows of the previous screen (the overlap);
// genuinely new content follows. Returns how many top rows of `newText` are that
// re-display (= rows to skip before appending).
//
// PURE CONTENT COMPARISON — deliberately does NOT use PTT's status-line row numbers
// ("目前顯示: 第 N~M 行"). The old arithmetic (rowIndexStart vs a self-counted
// actualRowIndex, plus the首頁 `i==4` hack) mis-counted by 1 and dropped the first
// comment. BePTT (same ws.ptt.cc/bbs telnet client) likewise carries no status-line
// parsing — content overlap is the robust signal. See docs/enhanced-addon.md.
//
// Both inputs are arrays of row text (caller maps TermChar[] via rowToText). Trailing
// whitespace is normalised so padding differences don't break a match.
export function findPageOverlap(accText, newText) {
  const maxK = Math.min(accText.length, newText.length);
  // Largest plausible overlap first: PTT only re-shows the overlap region, so rows
  // above it are absent from the new screen — a k larger than the true overlap would
  // need coincidentally-repeated content across the boundary (rare).
  for (let k = maxK; k >= 1; --k) {
    let ok = true;
    let hasContent = false;
    for (let i = 0; i < k; ++i) {
      const a = accText[accText.length - k + i].replace(/\s+$/, '');
      const b = newText[i].replace(/\s+$/, '');
      if (a !== b) {
        ok = false;
        break;
      }
      if (b.trim() !== '') hasContent = true;
    }
    // Require ≥1 non-blank row in the matched block: a purely-blank "overlap" is
    // ambiguous, so fall through to 0 (append all) rather than risk eating content.
    if (ok && hasContent) return k;
  }
  return 0; // no overlap → append the whole screen
}

// Resolve how many top rows of the new screen to skip when accumulating an easy-reading
// page, using PTT's status-line row numbers ("目前顯示: 第 S~E 行") as the PRIMARY signal
// and findPageOverlap's content result (kContent) as cross-check / fallback.
//
// Why status-primary: content comparison returns the LARGEST text-matching run, so on a
// half-painted intermediate frame (a row in the true overlap not yet settled) it locks
// onto a SMALLER k → the caller re-appends already-accumulated rows → a duplicate block
// on screen (hard to reproduce, not article-specific — it's a render/timing race). The
// status numbers are PTT's absolute article-line numbers: as long as parseStatusRow
// matched, they are exact regardless of paint state, so they recover the true overlap.
//
// The status numbers had historically been mis-used (off-by-1 floor counting, 首頁 i==4
// hack — see findPageOverlap comment). Here we only use them for overlap sizing, bounded
// to [0, maxK], with a drift guard against a wrong (discontinuous) accEndRow.
//
// accEndRow  = article-line number of the last accumulated row (prev screen's rowIndexEnd)
// statusStart = new screen's rowIndexStart. maxK = min(accTail.length, newTexts.length).
// accTail/newTexts (optional) = the row texts findPageOverlap compared, for the guard.
export function resolvePageOverlap({ accEndRow, statusStart, kContent, maxK, accTail, newTexts }) {
  if (accEndRow == null || statusStart == null) return kContent; // no tracking → content
  // A NEGATIVE raw overlap means statusStart ran past accEndRow — pmore invariant P1
  // says that cannot happen on a PageDown, so it is a LOST PAGE, not an overlap of 0.
  // classifyPageTransition catches it upstream ('gap' branch) and the caller self-heals;
  // if one still reaches here, fall back to the content-proven overlap instead of
  // pretending the pages are adjacent.
  const kStatus = Math.max(0, Math.min(maxK, accEndRow - statusStart + 1));

  // kContent is the LARGEST text-matching run, i.e. a proven lower bound of the overlap:
  // those rows genuinely re-appear and MUST be skipped, so never go below it (going below
  // re-appends real duplicates — long article "行" can wrap across display rows, making the
  // arithmetic kStatus smaller than the true display-row overlap). Status only helps in the
  // OTHER direction: a half-painted frame left a row in the overlap unsettled so content
  // under-counted — then kStatus > kContent recovers the rows content missed.
  if (kStatus <= kContent) return kContent;

  // kStatus > kContent. Trust status UNLESS accEndRow drifted (tracking lost continuity),
  // which would make kStatus point at rows that share ~nothing with the accumulated tail →
  // trusting it could eat genuinely-new content. Distinguish a paint glitch (a few overlap
  // rows differ, most still match) from drift (almost none match).
  if (accTail && newTexts) {
    let nonBlank = 0;
    let matched = 0;
    for (let i = 0; i < kStatus; ++i) {
      const b = (newTexts[i] || '').replace(/\s+$/, '');
      if (b.trim() === '') continue;
      ++nonBlank;
      const a = (accTail[accTail.length - kStatus + i] || '').replace(/\s+$/, '');
      if (a === b) ++matched;
    }
    // ratio < 0.5 → the status-implied region barely matches → treat as drift, fall back.
    if (nonBlank > 0 && matched / nonBlank < 0.5) return kContent;
  }
  return kStatus;
}

// Classify how the newly painted article page relates to what we have accumulated,
// using PTT's absolute file-line numbers from the status row. This is the CLIENT-SIDE
// expression of pmore invariant P1 (docs/pttbbs-screen-protocol.md §13):
//
//   PageDown == mf_forward(mf.dispedlines - 1)   (pmore.c#PMORE_UINAV_FORWARDPAGE)
//
// i.e. the next screen's FIRST file line is exactly the current screen's LAST file
// line (`S' == E`), because pmore advances by one less than what it displayed. Near
// the end of the article mf_forward is clamped by mf.maxdisps so the new screen can
// start EARLIER (`S' < E`, a bigger overlap) — but it can NEVER start later.
//
// ⇒ `S' > E + 1` is impossible for a single PageDown. Observing it proves at least
//   one whole screen was never received — the typeahead-skip failure mode (P4:
//   pfterm.c#refresh returns without drawing while client keys are still queued), i.e.
//   permanently lost article text. The old code hid this: resolvePageOverlap clamped
//   the negative overlap to 0 and appended anyway, leaving a silent hole.
//
// `S' == E + 1` (zero overlap) is tolerated as a continuation: pmore's `if (i < 1) i = 1`
// guard makes it reachable when a screen displays a single file line.
//
// 'backward' (statusEnd < accEndRow) = the PTT page pointer moved BACK into the range we
// already accumulated — pmore's goto (`:N` line / `;N` page) or search (`/`, n, N) run
// from functionMode; none of them is bound by P1. It is checked BEFORE the first-page
// 'restart': jumping back to line 1 of a long article is still a seek, not a new
// article (a genuinely new article is caught earlier by decideAccumulateBranch's
// rebuild conditions, which keep their priority).
//
// Returns null when there is no status row to judge from (transient half-painted
// frame) — the caller falls back to its own transient handling.
export function classifyPageTransition({ accEndRow, statusStart, statusEnd }) {
  if (statusStart == null) return null;
  if (accEndRow == null) return 'restart';
  if (statusStart > accEndRow + 1) return 'gap';
  if (statusEnd != null && statusEnd < accEndRow) return 'backward';
  if (statusStart === 1) return 'restart';
  return 'continuation';
}

// 短文（一個畫面就裝得下）在原地長高：pmore 的實況模式（upstream 3c7d9af，文章裡按 v）收到別人的
// 推文時，畫面還沒滿就把推文寫在內文下一列（pmore.c#pmore_print_live_line 的
// `mf.dispedlines < b_lines` 分支）、狀態列「第 1~E 行」的 E 加 1，lineno 不動。
// 一般翻頁做不出這種幀：多頁的文章 PgDn 會被 mf.maxdisps 夾成整頁，只有單頁短文會留空白填充列。
// 照「往後接」處理時，累積頁是第一幀的整個畫面（含空白填充列）、狀態列行號卻只到 E ⇒ 重疊量對不上，
// 整個畫面被再接一次（每則推文都把作者列以下重複一份，新推文埋在空白列後面）。
// 另外，有檔頭的文章第一則實況推文會**蓋掉**內文最後一列：檔頭下的分隔線多佔一列畫面，
// dispedlines 卻沒算它，`move(mf.dispedlines, 0)` 落在最後一列內文上（upstream 3c7d9af 的行為，
// 本機 ptt-src-screens 的 live_short 場景產得出來）。好讀照 PTT 畫面鏡像，那一列跟著被蓋。
// 判準：累積頁正好是一個畫面、兩幀都從第 1 行開始、E 變大，而且舊畫面每一列不是空白、就是跟新畫面
// 同一列一樣（只長不改）；唯一的例外是舊畫面最後一列有字的那一列被換掉（上面那種蓋掉）。
// 成立 ⇒ 呼叫端直接換成新畫面（'regrow'），不是換文章，不清任何每篇狀態。
export function isShortPageGrowth({ accEndRow, statusStart, statusEnd, accTexts, newTexts }) {
  if (accEndRow == null || statusStart !== 1 || statusEnd == null || statusEnd <= accEndRow) return false;
  if (!accTexts || !newTexts || accTexts.length !== newTexts.length) return false;
  const trim = (t) => (t || '').replace(/\s+$/, '');
  let lastFilled = -1;
  for (let i = 0; i < accTexts.length; ++i) if (trim(accTexts[i]) !== '') lastFilled = i;
  let changed = false;
  for (let i = 0; i < accTexts.length; ++i) {
    const a = trim(accTexts[i]);
    const b = trim(newTexts[i]);
    if (a === b) continue;
    if (a !== '' && i !== lastFilled) return false;
    changed = true;
  }
  return changed;
}

// Branch decision for term_view.accumulatePageLines — 'rebuild' (restart pageLines
// as this screen) | 'append' (continuation de-dup) | 'skip' (transient/incomplete
// frame) | 'gap' (P1 violated: a page was lost, caller must self-heal).
//
// Fixes the [ ] same-title-jump pile-up: leaveCurrentPost's one-shot prevPageState=0
// gets consumed by a stale old-article frame (redraw rewrites prevPageState=pageState
// every frame), so the NEW article's first page took the continuation branch and got
// concatenated under the old one — permanently, since accEndRow then tracks the new
// pages. Two independent defences:
//   sticky   — pendingReset (buf.easyReadingPendingReset) is only consumed on a
//              CONFIRMED first article page (statusStart===1), so stale frames
//              can't eat it;
//   self-heal — first page (statusStart===1) with ZERO content overlap AND a
//              CHANGED first row (the article header/author line) cannot be
//              "the next page of the same article" → force rebuild even if some
//              unknown path lost the flag. headerChanged is required: a
//              half-painted repaint of the SAME article's first page also shows
//              statusStart===1 with kContent 0 (rows not settled yet) — without
//              the header check it would wrongly restart accumulation
//              (stock-end offline regression). The caller compares row 0 texts
//              (both non-blank and different).
// statusStart==null (no status row = transient/half-painted frame): keep the current
// behaviour — skip while continuing (prevPageState 3), rebuild otherwise.
//
// `complete` (pmore invariant P6) is the THIRD defence and the one that removes the
// root cause of the two above: pfterm parks the cursor at (rows-1, cols-1) only at the
// very END of a server response, and the footer is a per-cell patch — so a half-painted
// frame still carries the PREVIOUS page's line numbers. Accumulating off such a frame
// makes _accEndRow drift, which is what forced resolvePageOverlap to grow its
// match-ratio drift guard. Only an explicit `false` gates (callers pass a real boolean;
// the older call sites that omit it are testing the branch logic itself).
//
// `transition` comes from classifyPageTransition: 'gap' means pmore invariant P1 was
// violated (a whole screen was lost) — the caller must self-heal rather than append a
// hole. Checked after the first-page rebuild so a genuine restart still wins.
// `healInFlight` (buf.easyReadingHealInFlight) — easy reading is seeking back to a
// swallowed page with pmore's goto-line (`:N\r`, see EasyReading._healAtLine). Upstream
// draws the 「跳至此行:」 prompt on b_lines-1 and keeps the status row; on a server whose
// prompt covers the status row that frame can classify as a non-article pageState —
// and term_view.redraw writes
// buf.prevPageState on EVERY rendered frame, so the landing frame would then take the
// `prevPageState !== 3 → rebuild` route and restart pageLines from the MIDDLE of the
// article, silently discarding everything above it. Both rebuild routes are therefore
// suppressed for the duration; 'gap' and the P6 'skip' deliberately still apply, so
// neither the escalation path nor the half-frame guard is weakened.
export function decideAccumulateBranch({
  complete,
  prevPageState,
  pendingReset,
  statusStart,
  kContent,
  hasAcc, // eslint-disable-line no-unused-vars -- kept for call-site readability
  headerChanged,
  transition,
  healInFlight,
  rowsUnknown,
  shortPageGrowth
}) {
  if (complete === false) return 'skip';
  if (!healInFlight && prevPageState !== PAGE_STATE.READING) return 'rebuild';
  // 狀態列是文章 pager、但沒有行號（string_util.parseStatusRow 的 rowsUnknown：
  // pmore override_msg 警告／oldstatusbar）。P1 的 gap／backward 判定與「第 1 行」都
  // 無從判斷，只剩內容重疊可用：
  //   - heal 在途：落地頁核對不了 `:N`，不動（heal 自己的 watchdog 會往下升級）；
  //   - pendingReset（[ ] 換文章）：零重疊＝新文章 → rebuild；有重疊＝舊文章的殘幀 → skip。
  //     headerChanged 的自癒**不**套用：文章中段的第 0 列本來就跟累積頁的作者列不同，
  //     少了 statusStart===1 這道前提就會把整篇累積清掉；
  //   - 其餘照內容重疊接上（'appendByContent'），呼叫端把 _accEndRow 設成未知，
  //     下一張有行號的頁會走 accEndRow==null 的內容接法，再從它的 E 接回行號追蹤。
  if (rowsUnknown) {
    if (healInFlight) return 'skip';
    if (pendingReset) return kContent === 0 ? 'rebuild' : 'skip';
    return 'appendByContent';
  }
  if (statusStart == null) return 'skip';
  if (!healInFlight && statusStart === 1 && (pendingReset || (kContent === 0 && headerChanged)))
    return 'rebuild';
  if (shortPageGrowth) return 'regrow';
  if (transition === 'gap') return 'gap';
  // Seek back into the accumulated range (see classifyPageTransition 'backward'). It
  // used to fall through to 'append': resolvePageOverlap clamps k to maxK so no row is
  // added, but the caller then set _accEndRow to this screen's END — moving it
  // BACKWARDS — and every later PageDown re-appended already-accumulated text to the
  // tail of the long page. 'seekBack' leaves the accumulation untouched.
  if (transition === 'backward') return 'seekBack';
  return 'append';
}

// ---- 反向讀取（End，見 docs/easy-reading.md「反向讀取」）----
//
// 好讀讀取中按 End：保留已從頭累積的 head，從文末建立 tail，逐頁往上把新頁插在
// head 與 tail 之間（接合點 J＝head 長度，整段反向期間不變），碰到 head 就接合。
// 以下兩個純函式是 term_view.accumulatePageLines 的反向分支。
//
// 行號事實（pmore.c，協定 §13 P10/P11）：
//   - 狀態列 `第 S~E 行` 的 E＝lineno + dispedlines，而 dispedlines 在一行**開始**
//     顯示時就 +1 ⇒ wrap 模式（預設）下畫面最後一列可能只顯示第 E 行的前半段。
//     所以「剛好相鄰」(E' == S_t-1) **不能**當成接得上：第 S_t-1 行的後半段沒收到。
//     prepend 要求 E' ≥ S_t（至少重疊一行），接合要求 S_t ≤ H_E，理由相同。
//   - tail 的第一頁一定從畫面頂端開始畫（S_t 那一行完整），head 的末頁則可能在 H_E
//     截斷 —— 重疊區永遠以「下面那段」為準（裁上面那段的尾巴 / 裁下面那段的頭，
//     由 resolveJoinOverlap 以內容為下界量出列數）。
//
// 回傳：
//   'skip'        非完整幀（P6）或沒有狀態列
//   'ignore'      這一幀帶不來新內容（舊 head 幀、tail 內部、wrap 缺口）——不動；
//                 要不要重新對準由 EasyReading 的決策端判斷
//   'joinForward' tail 還沒建立，落地頁已與 head 重疊（短文 / head 快讀完了）
//                 ⇒ 就是一次普通的往後接，反向讀取結束
//   'seed'        End 的落地頁：接在 J 之後成為 tail
//   'extend'      落地頁 <100%（PMORE_ACCURATE_WRAPEND）時往下補 tail
//   'prepend'     往上讀到的一頁：插在 J
//   'stitch'      往上讀到的一頁已碰到 head：插入並接合
export function decideReverseBranch({
  complete, statusStart, statusEnd, headEndLine, tailStartLine, tailEndLine
}) {
  if (complete === false || statusStart == null || statusEnd == null) return 'skip';
  if (tailStartLine == null) {
    if (statusEnd <= headEndLine) return 'ignore';
    if (statusStart <= headEndLine) return 'joinForward';
    return 'seed';
  }
  if (statusStart >= tailStartLine) {
    // 往下補：P1 保證 S' ≤ E_tail；超出就是掉頁，交給決策端重新對準。
    if (statusEnd > tailEndLine && statusStart <= tailEndLine) return 'extend';
    return 'ignore';
  }
  if (statusEnd < tailStartLine) return 'ignore';  // wrap 缺口：接不上
  return statusStart <= headEndLine ? 'stitch' : 'prepend';
}

// 兩段累積內容接起來時，重疊了幾個顯示列（＝要從**下面那段**開頭丟掉幾列，或等價地
// 從上面那段尾巴丟掉幾列）。就是 resolvePageOverlap 的兩段版：upper＝上面那段（以
// upperEndLine 結尾），lower＝下面那段（從 lowerStartLine 開始）。
//   - 行號給出重疊的**行數**，wrap 會讓顯示列更多 ⇒ findPageOverlap 的內容比對是下界
//     （與 forward 同一條規則，見 resolvePageOverlap）。
//   - 兩段都只取靠近接縫的 `window` 列：重疊不會超過一頁（反向每次最多退 t_lines-2
//     行），window 取兩頁寬留給 wrap。
export function resolveJoinOverlap({ upperEndLine, lowerStartLine, upperTexts, lowerTexts, window }) {
  const w = window || 48;
  const upperTail = upperTexts.slice(-w);
  const lowerHead = lowerTexts.slice(0, w);
  const maxK = Math.min(upperTail.length, lowerHead.length);
  if (!maxK) return 0;
  return resolvePageOverlap({
    accEndRow: upperEndLine,
    statusStart: lowerStartLine,
    kContent: findPageOverlap(upperTail, lowerHead),
    maxK,
    accTail: upperTail,
    newTexts: lowerHead
  });
}

// Where does the screen PTT just painted sit inside the accumulated long page?
// Used on a seekBack landing (goto / search from functionMode) to scroll the long page
// to the jump target, and as the safety gate for re-aligning PTT's page pointer: if
// the screen is NOT found, it may not be the same article and nothing is done.
//
// Text only (search highlighting changes attributes, not text). The file-line numbers
// on the status row are NOT used as the index: with pmore's wrap mode one file line
// spans several display rows (see resolvePageOverlap), so statusStart-1 is only the
// hint for which of several identical runs to prefer.
//
// Match = the first min(8, screen) rows equal (trailing blanks ignored), truncated at the
// end of the page, with at least 2 non-blank rows compared — an all-blank run matches
// everywhere and would scroll to a random place. Returns the row index or -1.
export function locateScreenInPage({ pageTexts, screenTexts, hintIndex }) {
  const trim = t => (t || '').replace(/\s+$/, '');
  const m = Math.min(8, screenTexts.length);
  if (!m || !pageTexts.length) return -1;
  const scr = screenTexts.slice(0, m).map(trim);
  const hint = Math.max(0, Math.min(pageTexts.length - 1, hintIndex || 0));
  const matchAt = (i) => {
    let nonBlank = 0;
    for (let j = 0; j < m && i + j < pageTexts.length; ++j) {
      if (trim(pageTexts[i + j]) !== scr[j]) return false;
      if (scr[j].trim() !== '') ++nonBlank;
    }
    return nonBlank >= 2;
  };
  // Nearest to the hint first: hint, hint+1, hint-1, hint+2, …
  for (let d = 0; d < pageTexts.length; ++d) {
    if (hint + d < pageTexts.length && matchAt(hint + d)) return hint + d;
    if (d > 0 && hint - d >= 0 && matchAt(hint - d)) return hint - d;
    if (hint + d >= pageTexts.length && hint - d < 0) break;
  }
  return -1;
}

// Build a lower-cased Set from the newline-separated blacklist textarea value.
export function parseBlacklist(str) {
  const set = new Set();
  if (!str) return set;
  str
    .split(/\r?\n/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
    .forEach(id => set.add(id));
  return set;
}

// Build a lower-cased keyword list from the newline-separated title-blacklist
// textarea value. Unlike parseBlacklist (exact userid match) these are substring
// keywords matched against the post title, so order/duplicates don't matter — a
// plain array is enough.
export function parseTitleBlacklist(str) {
  if (!str) return [];
  return str
    .split(/\r?\n/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
}

// Returns the FIRST keyword the (already lower-cased) title contains, or null.
// Truthy iff blacklisted, so boolean call sites (list_session hide check) keep
// working; the keyword itself feeds the notice line (「命中的關鍵字」 display).
export function matchTitleBlacklist(title, keywords) {
  if (!title || !keywords || !keywords.length) return null;
  return keywords.find(k => title.includes(k)) ?? null;
}

// The subject key of a list row — pttbbs's strcmp(currtitle, subject_ex(title))
// re-done client-side. The displayed title is ALREADY subject_ex-stripped by the
// server (readdoent prints mark + stripped title), so the key is the title
// region minus the leading type mark ("R:"/"□"/"轉"/"鎖"/"隱"/"ˇ"); the defensive
// Re:/Fw: loop-strip mirrors subject_ex (common/bbs/string.c:58, case-insensitive,
// optional trailing space) in case a raw prefix ever leaks through. null = no
// usable title (blank/short row) — never matches.
//
// Lives here (pure layer) rather than in list_session because THREE serialized
// operations verify a list landing against it — list easy reading, the AID back
// jump (aid_navigation) and the long-push cursor anchor (long_push_anchor) —
// and the latter two must not drag the DOM-coupled list_session chain in.
// list_session re-exports both for its own consumers.
export function subjectOfListRow(row) {
  return subjectOfListText(rowToText(row));
}

// Same key from an already-flattened row STRING (settle facts carry rowTexts,
// not TermChar rows — aid_navigation's back landing and long_push's anchor
// check both verify against these).
export function subjectOfListText(text) {
  let t = parseListTitleRaw(text);
  if (!t) return null;
  if (t.charAt(0) === 'R' && t.charAt(1) === ':') t = t.substring(2);
  else if (t.charCodeAt(0) > 0x7f) t = t.substring(1); // □/轉/鎖/隱/ˇ state glyph
  t = t.trim();
  let prev;
  do {
    prev = t;
    t = t.replace(/^(re:|fw:) ?/i, '');
  } while (t !== prev);
  t = t.trim();
  return t || null;
}
