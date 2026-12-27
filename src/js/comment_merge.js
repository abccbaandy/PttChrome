// 好讀模式「連續同作者推文合併」純邏輯（無 DOM / 無網路，unit 守護：
// tests/unit/comment_merge.test.js）。
//
// 規則（2026-08 使用者定案）：連續同 userid 的推文列合併成一塊，**一則一行**——
// 只去掉第 2 則起重複的「型別符＋作者 id」前綴與行尾時間戳，內容對齊首則的內容
// 起始欄（懸掛縮排，main.css .mergedCommentBlock）。跨作者各自分開
// （A A A B A A → A B A）；跨型別（推/噓/→）照合——PTT 同帳號短時間連推會自動
// 降為 →，要求同型別會斷掉最常見 case；塊首顯示第一則的型別符號。黑名單 hidden
// 列透明（好讀本來就整列移除，視覺上前後同作者相鄰）。FloorCounter／黑名單判定
// 完全不動：合併只是 render 層（Screen#computeAnnotations 之後的重組），樓層仍按
// 原始逐則計數。
//
// ---- 為何不猜「被輸入欄截斷的續行」（勿再加回 gap 門檻） ----
// 舊版（2026-07）會把「行尾剩餘空白 < 門檻」的列當成打滿被切斷，與下一則直接
// 串接，好把「漲到120」+「0？」復原成「1200？」。2026-08 反查 pttbbs 證實此路
// 不通，已整組拆除：
//   bbs.c#recommend        maxlength = 78 - 3(lead) - 6(date) - 1(space) - 6(time)
//                                        [- 15 if BRD_IPLOGRECMD 或 guest] - strlen(myid)
//   comments.c#FormatCommentString  "type id:%-maxlength(msg)" + tail
//   vtuikit.c#vgetstring   可輸入上限 iend+1 < len；全形另需 len - iend >= 3
//   term.ptt.cc 實測       ':' 後多一格 → 內容欄 [3+len(id)+2, 66)（IP 板 [.., 51)），
//                          時間戳固定 col 67..77，全行 78 欄
// 也就是說「作者剛好寫滿一句話」與「被輸入欄切斷」在畫面上**完全同形**（實例：
// AI_Art M.1785606011 三連推的第 2 則，內容 50 bytes ＝ 10 字 id 的理論上限），
// 任何寬度門檻都判不出來。唯一還有訊息量的訊號是行尾時間戳（真被截斷的續行幾乎
// 都在同一分鐘送出），但仍是啟發式 → 使用者決定不猜：一則一行等於「原生畫面減去
// 重複雜訊」，不可能斷錯，代價只是被截斷的句子分兩行顯示（原生本來就長這樣）。
//
// 所有邊界掃描都在 TermChar cell 上做：型別符/id/時間戳/IP 全是 ASCII
// （cell==char），只有內容區有 DBCS——內容整段 slice、不逐字解讀，故不需
// text↔cell 對映（rowToText 的 DBCS 收合在這裡不會發生）。
//
// ---- 內容欄右界 fieldEnd（給「這一則是否被輸入欄寫滿」用）----
// 上面說「寬度判不出**散文**的續行」仍然成立，本節不是要復活 gap 門檻：fieldEnd
// 只是 url_wrap.js 接合跨行 URL 時的**必要條件之一**（真正的判別力來自「斷點兩側
// 併起來是一個合法 URL」），故一併在這裡算好交出去。反查 pttbbs：
//   comments.c#FormatCommentString  "型別符 id" + ':' + %-maxlength(msg) + tail
//                                   ——內容欄與 tail 之間沒有其他填充
//   bbs.c#recommend                 tail = " MM/DD HH:MM"（12 欄）
//                                        或 "%15s MM/DD HH:MM"（IP 右對齊 15 欄，27 欄）
//   vtuikit.c#vgetstring            size check 為 `iend+1 >= len → bell()`
//                                   ⇒ 可輸入長度上限 = maxlength - 1
// 時間戳固定 11 欄寬（col 67..77），故：
//   fieldEnd = ipFound ? timeStart - 16 : timeStart - 1      （內容欄 exclusive 右界）
//   寫滿的一列 ⇒ 內容 exclusive 尾端 == fieldEnd - 1
// 全部由該列自己的 timeStart 推導，不寫死 66/51（id 長度、IP 板、guest 都自動吃到）。
// IP 誤判（內容尾巴剛好是 "1.2.3.4" 形狀）只會讓 fieldEnd 偏小 ⇒ 判定成沒寫滿 ⇒
// 不接合，方向是安全的。

// 推文列佈局（見 comment_parse.js COMMENT_RE / COMMENT_USERID_COL）：
//   cols 0-1 型別符（推/噓/→，DBCS lead+trail）、col 2 空格、col 3 起 ASCII id、
//   可選空格（Stock 板 BRD_ALIGNEDCMT 的 id 補空格）、':'、空格、內容、
//   padding、可選 IP（BRD_IPLOGRECMD 板）、" MM/DD HH:MM" 時間戳、行尾空白。
const ASCII_ID_RE = /[0-9A-Za-z]/;
const TAIL_TIME_RE = /(\d{1,2}\/\d{2} \d{2}:\d{2})$/; // 鏡像 string_util COMMENT_TIME_RE
const IPV4_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

// 一列推文的內容 cell 邊界：{ start, end, time, timeStart, fieldEnd }
// （[start, end) 為內容、time 為該則時間戳字串、timeStart 為它的起始欄——合併塊要把
// 最後一則的時間戳 cell 原樣接到段尾；fieldEnd 為內容欄的 exclusive 右界，推導見
// 檔頭）。切不出完整形狀回傳 null——caller 對整個 run fail-safe 還原逐列渲染，寧可
// 不合併也不錯切（同 parseListAuthor 的失敗安全原則）。
export function commentContentCells(chars) {
  if (!chars || chars.length < 8) return null;
  // ---- 內容起點：跳過 2-cell 型別符 + 空格 + id（可選補空格）+ ':' + 空格 ----
  if (!chars[2] || chars[2].ch !== ' ') return null;
  let i = 3;
  const idStart = i;
  while (i < chars.length && chars[i] && ASCII_ID_RE.test(chars[i].ch)) ++i;
  if (i === idStart) return null;
  while (i < chars.length && chars[i] && chars[i].ch === ' ') ++i;
  if (!chars[i] || chars[i].ch !== ':') return null;
  ++i;
  if (chars[i] && chars[i].ch === ' ') ++i;
  const start = i;
  // ---- 內容終點：右端剝行尾空白 → 時間戳 → 空白 → 可選 IPv4 → 空白 ----
  let e = chars.length - 1;
  const isSpace = (k) => chars[k] && chars[k].ch === ' ';
  while (e >= start && isSpace(e)) --e;
  // 時間戳（"MM/DD HH:MM"，月份 1-2 位）全 ASCII：從右往左收集足夠的尾字串再比對。
  let tail = '';
  for (let k = e; k >= start && e - k < 12; --k) {
    const c = chars[k];
    if (!c || c.ch.charCodeAt(0) > 0x7f || c.isLeadByte) break;
    tail = c.ch + tail;
  }
  const tm = tail.match(TAIL_TIME_RE);
  if (!tm) return null;
  const time = tm[1];
  e -= time.length;
  if (!isSpace(e)) return null; // 時間戳前必有空白（COMMENT_TIME_RE 的 \s）
  const timeStart = e + 1;
  while (e >= start && isSpace(e)) --e;
  // 可選 IP（BRD_IPLOGRECMD 板）：緊鄰時間戳左側、被空白隔開的嚴格 IPv4 token。
  let tok = '';
  let k = e;
  let ipFound = false;
  while (k >= start && chars[k] && /[\d.]/.test(chars[k].ch) && !chars[k].isLeadByte) {
    tok = chars[k].ch + tok;
    --k;
  }
  if (tok && IPV4_RE.test(tok) && (k < start || (chars[k] && chars[k].ch === ' '))) {
    ipFound = true;
    e = k;
    while (e >= start && isSpace(e)) --e;
  }
  // tail = " MM/DD HH:MM"（12 欄）或 "%15s MM/DD HH:MM"（27 欄）→ 內容欄右界，見檔頭。
  const fieldEnd = ipFound ? timeStart - 16 : timeStart - 1;
  return { start, end: e + 1, time, timeStart, fieldEnd };
}

// 逐列 annotation（Screen#computeAnnotations 產出，推文列帶 userid / hidden）→
// 合併 run 清單 [{ userid, rows }]（rows 為可見推文列 index、≥2 才成 run）。
// breakAt（可省略）：在這一列之前強制斷 run —— 反向讀取時 head 的最後一則與 tail 的
// 第一則在文章裡並不相鄰（見 docs/easy-reading.md「反向讀取」）。
export function groupSameAuthorRuns(anns, breakAt) {
  const runs = [];
  let current = null;
  const close = () => {
    if (current && current.rows.length >= 2) runs.push(current);
    current = null;
  };
  for (let i = 0; i < anns.length; ++i) {
    if (i === breakAt) close();
    const a = anns[i];
    // 新格式推文（comment_parse.parseModernCommentHeader）是多列一則、沒有內容欄，
    // 不能用舊格式的 cell 重組合併 ⇒ 當成非推文列斷 run。
    if (a && a.userid && !a.modern) {
      if (a.hidden) continue; // 黑名單列透明：不斷 run、不入 run
      if (current && current.userid === a.userid) current.rows.push(i);
      else {
        close();
        current = { userid: a.userid, rows: [i] };
      }
    } else {
      close(); // 非推文列（含只有 fixedUrls 之類的 annotation）斷 run
    }
  }
  close();
  return runs;
}

// run → 合併後的 TermChar[]：首列前綴「推 id: 」保留原色（**作者在第一則**），
// 其後各列內容 slice 以換行 cell 逐則分行，末行補上**最後一則**原列「內容尾 →
// 時間戳結束」整段（padding＋可選 IP＋時間）→ 時間**置右對齊到與原生相同的欄**
// （使用者 2026-08 定案：作者在頭、時間在尾且比照原生位置）。全部沿用原列 cell
// ——配色與原生一致、且是一般文字可被 getSelection 選取複製（舊版是
// .mergedCommentTime React 節點＋user-select:none，不可複製）。回傳：
//   chars        合併後的 cell 陣列
//   contentStart 首則內容起始欄 → 懸掛縮排寬度（Screen 換算像素）
//   breaks       每個換行 cell 的位置與左右兩則的接合線索（給 url_wrap.js 判斷
//                「上一則是被輸入欄截斷、下一則是它的續行」）：
//                  { index, leftFull, leftTime, rightTime }
//                index＝該換行 cell 在 chars 內的 index；leftFull＝左邊那則寫滿
//                內容欄（end >= fieldEnd - 1，推導見檔頭）；leftTime/rightTime＝
//                兩則的 MM/DD HH:MM。**只是線索不是判決**——這裡不做任何續行推測。
// run 中任一列切不出邊界回傳 null（caller 還原逐列渲染）。
//
// 內容 cell 都沿用 lines 內的既有 TermChar 實例——絕不可自造 plain object，
// prototype 方法（isStartOfURL 等）一剝離 LinkSegmentBuilder 就 runtime 崩潰
// （pageLines JSON-clone 事故的同型地雷，見 CLAUDE.md 測試段）。內容 slice 保留
// URL flag，推文裡的連結／inline 圖片預覽照常。唯一的合成 cell 是換行：以
// Object.create 繼承來源空格 cell 的 prototype 再覆寫 ch='\n'（clone 而非
// mutate——原 cell 屬於 buf，直接改會污染畫面），配合 .mergedCommentBlock 的
// pre-wrap 渲染成真換行。
//
// opts.eachTime（P82，pref mergedCommentEachTime，預設開）：第 1～n-1 則也在換行前
// 接上**自己那一列**「內容尾 → 時間戳結束」整段（同末行的做法，原 cell 原樣）⇒ 每一行
// 的時間都落在原生那一欄（桌機），同作者隔幾小時補一句看得出來。這時換行 cell 前面
// 是時間不是內容 ⇒ breaks[].leftEnd 交出左邊那則內容的 exclusive 尾端（url_wrap／
// aid_wrap 從那裡往左取殘段）；沒開時 leftEnd === index，行為與舊版逐格相同。
// lineTails[n]＝第 n 行段尾在 chars 內的 { tailStart, timeStart, timeEnd }（開關關掉時
// 只有末行有段尾，其餘為 null）——手機推文卡片（render/comment_card.js）靠它把每行的
// 段尾從內容裡拿掉、改畫成行右的「時:分」。
export function buildMergedCommentChars(lines, run, opts) {
  const eachTime = !!(opts && opts.eachTime);
  const infos = [];
  for (const r of run.rows) {
    const info = commentContentCells(lines[r]);
    if (!info) return null;
    infos.push(info);
  }
  const firstRow = lines[run.rows[0]];
  const out = firstRow.slice(0, infos[0].start);
  const prefixLen = out.length;
  // 換行 cell 樣板：col 2 的空格（必存在、預設屬性、無 URL flag）。
  const spaceSrc = firstRow[2];
  const newlineCell = () =>
    Object.assign(Object.create(Object.getPrototypeOf(spaceSrc)), spaceSrc, {
      ch: '\n',
    });
  let lastContentful = -1;
  const breaks = [];
  const lineTails = [];
  // 把第 n 則的段尾（padding＋可選 IP＋時間）原樣接到 out，回傳它在 out 內的位置。
  const pushTail = (n) => {
    const rowChars = lines[run.rows[n]];
    const info = infos[n];
    const tailStart = out.length;
    const tailEnd = info.timeStart + info.time.length;
    for (let c = info.end; c < tailEnd; ++c) out.push(rowChars[c]);
    return {
      tailStart,
      timeStart: tailStart + (info.timeStart - info.end),
      timeEnd: out.length,
    };
  };
  // 每一行（＝每一則有內容的推文）內容結尾的**畫面欄號**。懸掛縮排把第 2 則起對齊
  // 首則內容起始欄 ⇒ 第 n 行內容佔 [infos[0].start, infos[0].start + 內容長)，欄位與
  // 原生逐列相同。給滑鼠推文可點區逐行比照（mouse_regions.pusherClickRange）。
  const lineEnds = [];
  for (let n = 0; n < run.rows.length; ++n) {
    const rowChars = lines[run.rows[n]];
    const info = infos[n];
    if (info.end <= info.start) continue; // 空內容列：跳過
    if (out.length > prefixLen) {
      const prev = infos[lastContentful];
      const leftEnd = out.length;
      lineTails.push(eachTime ? pushTail(lastContentful) : null);
      breaks.push({
        index: out.length, // 換行 cell 即將被放在這一格
        leftEnd, // 左邊那則內容的 exclusive 尾端（eachTime 時換行前還隔著它的時間）
        // vgetstring 的上限讓 end 落在 fieldEnd-1；容一格是因為推文也可能來自不走
        // vgetstring 的路徑（commentd／官方 App／bot），那邊可以填滿整個欄位。
        leftFull: prev.end >= prev.fieldEnd - 1,
        leftTime: prev.time,
        rightTime: info.time,
      });
      out.push(newlineCell());
    }
    for (let c = info.start; c < info.end; ++c) out.push(rowChars[c]);
    lineEnds.push(infos[0].start + (info.end - info.start));
    lastContentful = n;
  }
  if (lastContentful < 0) return null; // 整組空內容：沒東西可合併
  // 末行接上該列「內容尾 → 時間戳結束」整段（padding＋可選 IP＋時間）**原樣**。
  // run 內必為同 userid ⇒ 各列 info.start 相同 ⇒ 合併末行的左緣偏移等於原列的，
  // 故時間戳落在與原生逐列渲染完全相同的欄（置右對齊），不需任何 CSS 定位。
  const lastInfo = infos[lastContentful];
  // tailStart／timeStart：末行段尾（padding＋可選 IP＋時間）在合併序列裡的位置。手機推文
  // 卡片（render/comment_card.js）把它們搬到標頭列，內容只畫 [contentStart, tailStart)。
  const lastTail = pushTail(lastContentful);
  lineTails.push(lastTail);
  return {
    chars: out,
    contentStart: infos[0].start,
    breaks,
    tailStart: lastTail.tailStart,
    timeStart: lastTail.timeStart,
    lineTails: eachTime ? lineTails : null,
    lineEnds,
    // 日期 MM/DD 結尾的畫面欄號（eachTime 時每行都在這一欄畫自己的時間；沒開時只有
    // 末行畫，其餘行在同一欄位是空白，位置語意相同 ⇒ 全塊共用這一欄）。
    dateEnd:
      infos[0].start +
      (lastInfo.timeStart - lastInfo.start) +
      lastInfo.time.indexOf(' '),
  };
}

// ---- 新留言系統（一則好幾列、每則有自己的樓號）----
// 不重組 cell（舊格式那套靠「一則一列」）：同一個人緊接著的下一則，標頭列標 modernFollow，卡片就不再畫帳號，
// 改在內容第一行右邊寫樓號與時間（render/comment_card.js）。只有手機卡片這樣畫；電腦版畫面照 PTT。
const MODERN_STAMP_RE = /(\d{2}\/\d{2})(?:\/\d{4})? (\d{2}:\d{2}) +#~?\d+\s*$/;

/**
 * 標出 [from, 結尾) 裡「跟上一則同一個人」的標頭列：`modernFollow`＝要寫的時間（同一天只寫時:分，沒有時間就是空字串）。
 * 黑名單藏起來的整則當作不存在（同 groupSameAuthorRuns）；中間隔著不是留言的列就斷開。
 * 只寫 result[row]；結果只由前面的列決定 ⇒ 往後接新列時前綴不變。
 * @param {any[]} result
 * @param {string[]} texts
 * @param {number} from
 * @param {{ breakAt?: number | null, eachTime: boolean, cache: WeakMap<object, any> }} opts
 *   breakAt：反向讀取的接合點，前後兩則在文章裡不相鄰。cache：同一個標註物件沿用上次標好的（節點才不會重建）。
 */
export function applyModernSameAuthor(result, texts, from, { breakAt = null, eachTime, cache }) {
  const isHead = (a) => !!(a && a.modern && a.userid);
  let user = null; // 上一則看得到的是誰
  let day = null; // 這一串最後一個認得出的日期
  const see = (row) => {
    const m = MODERN_STAMP_RE.exec(texts[row] || '');
    if (m) day = m[1];
    return m;
  };
  // 從 from 往回找到這一串的狀態（留言中間的列與藏起來的跳過）。
  for (let r = from - 1; r >= 0; --r) {
    const a = result[r];
    if (!a || !(a.modern || a.modernBody)) break;
    if (a.hidden || !isHead(a)) continue;
    if (user === null) user = a.userid;
    if (a.userid !== user || see(r) || a.modernFollow === undefined) break;
  }
  for (let row = from; row < result.length; ++row) {
    if (row === breakAt) user = day = null;
    const a = result[row];
    if (!a || !(a.modern || a.modernBody)) {
      user = day = null;
      continue;
    }
    if (a.hidden || !isHead(a)) continue;
    const same = a.userid === user && a.contentCol != null && !a.newCommentsStart;
    if (a.userid !== user) day = null;
    user = a.userid;
    const prevDay = day;
    const m = see(row);
    if (!same) continue;
    const stamp = m && eachTime ? (m[1] === prevDay ? m[2] : `${m[1]} ${m[2]}`) : '';
    let hit = cache.get(a);
    if (!hit || hit.modernFollow !== stamp) {
      hit = { ...a, modernFollow: stamp };
      cache.set(a, hit);
    }
    result[row] = hit;
  }
}
