// 頁面裡的假 PTT 文章列表（offline e2e 用）：照 pttbbs read.c 的翻頁規則回應列表按鍵，
// 讓列表好讀的凍結交易（游標同步腿、End／PgUp／跳號）能整段跑完。
//
// 只懂列表會用到的那幾個鍵（read.c）：
//   End    → 游標到最後一篇（read_cmd_end）
//   PgUp   → 游標到 top - p_lines、新頁從游標開始（read_cmd_pgup，頁與頁不重疊）
//   PgDn   → 游標往下一頁（read_cmd_pgdn）
//   Home   → 第 1 篇
//   ↑／↓   → 游標上下一篇
//   <數字>⏎ → 跳至第幾項（search_num），頁＝含那篇的那一頁
//   \f     → 重畫
// 回應在同一個 task 之後餵（不經 Playwright 往返）：凍結交易的窗口很短，從測試端等送出
// 再餵，機器一忙就超過窗口（list_landing_resume.offline.spec.js 同一個理由）。
// 已讀標記：編號 ≥ unreadFrom 是未讀 '+'，其餘已讀 ' '（第一篇未讀＝unreadFrom）。
// 畫面版型照 bbs.c#readdoent（%7d 序號、type 在 cell 8）。

// delayMs：每個回應晚多久到（模擬 PTT 的往返；讓「找的過程」長到看得見）。要小於列表
// 凍結交易的探針門檻（list_session CMD_PROBE_AFTER_MS 250ms），否則每一步都會先被補 \f 探。
// stallMs：第一次收到 PgUp 之後把主執行緒卡住這麼久（手機切回 App、機器忙）。回應與逾時計時器
// 都在卡住期間到期，卡完才一起排隊跑。
async function installFakeBoard(page, { total, unreadFrom, cursor, delayMs = 0, stallMs = 0 }) {
  await page.evaluate(
    ({ total, unreadFrom, cursor, delayMs, stallMs }) => {
      let stallLeft = stallMs;
      const P = 20; // 條目區 rows 4..23（24 列畫面）
      const TITLES = ['[問卦] 有沒有今天好冷的八卦', '[新聞] 颱風動態更新', 'Re: [問卦] 晚餐吃什麼', '[爆卦] 某某事件懶人包', '[閒聊] 週末去哪玩', '[問卦] 為什麼貓咪這麼可愛'];
      const markOf = (n) => (n >= unreadFrom ? '+' : ' ');
      const u2b = (str) => {
        let out = '';
        for (const ch of str) {
          const c = ch.charCodeAt(0);
          if (c < 0x80) {
            out += ch;
            continue;
          }
          out += String.fromCharCode(window.lib.u2bArray[2 * c]) + String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
        }
        return out;
      };
      const st = { cur: cursor, top: Math.floor((cursor - 1) / P) * P + 1, digits: '' };
      const clamp = (n) => Math.max(1, Math.min(total, n));
      const draw = () => {
        const REV = '\x1b[7m';
        const OFF = '\x1b[0m';
        let d = '\x1b[2J';
        d += '\x1b[1;1H' + REV + u2b('【板主：test】看板《Gossiping》'.padEnd(80)) + OFF;
        d += '\x1b[2;1H' + u2b('[←]離開 [→]閱讀 [^P]發表文章 [b]備忘錄');
        d += '\x1b[3;1H' + REV + u2b('  編號    日 期 作  者       文  章  標  題'.padEnd(70)) + OFF;
        let curRow = 4;
        for (let i = 0; i < P; ++i) {
          const num = st.top + i;
          if (num > total) break;
          const isCur = num === st.cur;
          if (isCur) curRow = 4 + i;
          const head = isCur ? '>' + String(num).padStart(6) : String(num).padStart(7);
          d +=
            '\x1b[' + (4 + i) + ';1H' +
            u2b(head + ' ' + markOf(num) + ' ' + ((num % 7) + 1) + ' 11/14 user' + String(num % 97).padEnd(8) + ' □ ' + TITLES[num % TITLES.length]);
        }
        d += '\x1b[24;1H' + u2b(' 文章選讀  (y)回應(X)推文(^X)轉錄 ');
        d += '\x1b[' + curRow + ';1H';
        window.__app.onData(d);
      };
      const setCur = (n) => {
        st.cur = clamp(n);
        if (st.cur < st.top || st.cur >= st.top + P) st.top = Math.floor((st.cur - 1) / P) * P + 1;
      };
      const KEYS = [
        ['\x1b[4~', () => {
          st.cur = total;
          st.top = Math.max(1, total - P + 1);
        }],
        ['\x1b[5~', () => {
          st.cur = clamp(st.top - P);
          st.top = st.cur;
        }],
        ['\x1b[6~', () => {
          st.top = clamp(st.top + P);
          st.cur = clamp(st.cur + P);
        }],
        ['\x1b[1~', () => setCur(1)],
        ['\x1b[A', () => setCur(st.cur - 1)],
        ['\x1b[B', () => setCur(st.cur + 1)],
        ['\x1bOA', () => setCur(st.cur - 1)],
        ['\x1bOB', () => setCur(st.cur + 1)]
      ];
      window.__fakeBoard = st;
      window.__fakeBoardKeys = [];
      const prev = window.__stubWSSent;
      window.__stubWSSent = (data) => {
        if (prev) prev(data);
        let s = String(data);
        let redraw = false;
        while (s.length) {
          const k = KEYS.find(([seq]) => s.startsWith(seq));
          if (k) {
            window.__fakeBoardKeys.push(k[0]);
            k[1]();
            s = s.slice(k[0].length);
            redraw = true;
            continue;
          }
          const ch = s[0];
          s = s.slice(1);
          if (ch >= '0' && ch <= '9') st.digits += ch;
          else if (ch === '\r' && st.digits) {
            window.__fakeBoardKeys.push(st.digits + '\r');
            setCur(Number(st.digits));
            st.digits = '';
            redraw = true;
          } else if (ch === '\f') redraw = true;
        }
        if (redraw) setTimeout(draw, delayMs);
        if (stallLeft && window.__fakeBoardKeys.includes('\x1b[5~')) {
          const until = performance.now() + stallLeft;
          stallLeft = 0;
          while (performance.now() < until);
        }
      };
      draw();
    },
    { total, unreadFrom, cursor, delayMs, stallMs }
  );
}

// 第一次 End 之後送出的跳號（'<編號>⏎'）。接管後的背景補頁也會動真游標（手機卡片一屏
// 放不滿就補頁），所以「跳到哪」看送了什麼，不看假 server 的游標最後停在哪。
function jumpsAfterEnd(page) {
  return page.evaluate(() => {
    const keys = window.__fakeBoardKeys || [];
    const i = keys.indexOf('\x1b[4~');
    return i < 0 ? [] : keys.slice(i + 1).filter((k) => /^\d+\r$/.test(k));
  });
}

// 使用者看到的游標那篇（列表好讀＝選取、原生＝游標列；同閱讀紀錄的書籤）。
function listCursorNum(page) {
  return page.evaluate(() => {
    const pos = window.__app.listSession.readingPosition();
    return pos ? pos.cursorNum : null;
  });
}

// 頁面裡的假精華區（gem.c#announce_renderer 的版面，psb.c 的翻頁與跳號規則）：24 列、一頁 20 項。
// 最上層 `top` 項，最後一項是「◆ [文摘]」目錄，裡面 `digest` 項；其餘都是文章，開了是一頁的內文。
// 懂的鍵：<數字>⏎、⏎／→（進目錄或開文章）、←／q（回上一層）、End、Home、PgUp／PgDn、↑／↓、\f。
async function installFakeEssence(page, { top, digest, cursor }) {
  await page.evaluate(
    ({ top, digest, cursor }) => {
      const P = 20;
      const u2b = (str) =>
        [...str].map((ch) => {
          const c = ch.charCodeAt(0);
          return c < 0x80 ? ch : String.fromCharCode(window.lib.u2bArray[2 * c]) + String.fromCharCode(window.lib.u2bArray[2 * c + 1]);
        }).join('');
      const cells = (str) => [...str].reduce((w, ch) => w + (ch.charCodeAt(0) < 0x80 ? 1 : 2), 0);
      const pad = (str, n) => str + ' '.repeat(Math.max(0, n - cells(str)));
      const REV = '\x1b[7m';
      const OFF = '\x1b[0m';
      const levels = [{ name: '測試板', total: top, cur: cursor, title: (n) => (n === top ? '◆ [文摘]' : '◇ [公告] 精華第' + n + '篇') }];
      const DIGEST = () => ({ name: '文摘', total: digest, cur: 1, title: (n) => '◇ [心得] 文摘第' + n + '篇' });
      let reading = false;
      let digits = '';
      const lv = () => levels[levels.length - 1];
      const draw = () => {
        const l = lv();
        let d = '\x1b[H\x1b[2J';
        if (reading) {
          d += '\x1b[1;1H' + u2b('作者  writer (某人) 看板 Test') + '\x1b[2;1H' + u2b('標題  ' + l.title(l.cur).slice(2));
          d += '\x1b[4;1H' + u2b('內文') + '\x1b[24;1H' + u2b('  瀏覽 第 1/1 頁 (100%)  目前顯示: 第 01~22 行  (y)回應(X/%)推文(h)說明(←)離開 ');
          window.__app.onData(d);
          return;
        }
        const head = Math.floor((l.cur - 1) / P) * P + 1;
        d += '\x1b[1;1H' + REV + u2b(pad('【精華文章】                      ' + l.name + '                     看板《Test》', 80)) + OFF;
        d += '\x1b[2;1H' + u2b('[→]讀取資料 [/]搜尋 [i]目錄索引');
        d += '\x1b[3;1H' + REV + u2b(pad('   編號   標  題                                        編  選       日  期', 80)) + OFF;
        for (let n = head; n < head + P && n <= l.total; ++n)
          d += '\x1b[' + (4 + n - head) + ';1H' + (n === l.cur ? '>' : ' ') + String(n).padStart(6) + '.  ' + u2b(pad(l.title(n), 46)) + 'judy         [09/27/26]';
        d += '\x1b[24;1H' + REV + u2b(pad(' 精華列表  (F)寄回信箱 (c)複製項目 (→)讀取資料 (/)搜尋       (←)離開 (h)說明', 79)) + OFF;
        d += '\x1b[' + (4 + l.cur - head) + ';1H';
        window.__app.onData(d);
      };
      const move = (n) => {
        if (!reading) lv().cur = Math.max(1, Math.min(lv().total, n));
      };
      const open = () => {
        if (reading) return;
        if (levels.length === 1 && lv().cur === top) levels.push(DIGEST());
        else reading = true;
      };
      const leave = () => {
        if (reading) reading = false;
        else if (levels.length > 1) levels.pop();
      };
      const KEYS = [
        ['\x1b[4~', () => move(lv().total)],
        ['\x1b[1~', () => move(1)],
        ['\x1b[5~', () => move(lv().cur - P)],
        ['\x1b[6~', () => move(lv().cur + P)],
        ['\x1b[A', () => move(lv().cur - 1)],
        ['\x1bOA', () => move(lv().cur - 1)],
        ['\x1b[B', () => move(lv().cur + 1)],
        ['\x1bOB', () => move(lv().cur + 1)],
        ['\x1b[C', open],
        ['\x1bOC', open],
        ['\x1b[D', leave],
        ['\x1bOD', leave],
        ['q', leave],
        ['\f', () => {}],
      ];
      const prev = window.__stubWSSent;
      window.__stubWSSent = (data) => {
        if (prev) prev(data);
        let s = String(data);
        let redraw = false;
        while (s.length) {
          const k = KEYS.find(([seq]) => s.startsWith(seq));
          if (k) {
            k[1]();
            redraw = true;
            s = s.slice(k[0].length);
            continue;
          }
          const ch = s[0];
          s = s.slice(1);
          if (ch >= '0' && ch <= '9') digits += ch;
          else if (ch === '\r') {
            if (digits) move(Number(digits));
            else open();
            digits = '';
            redraw = true;
          }
        }
        if (redraw) setTimeout(draw, 0);
      };
      draw();
    },
    { top, digest, cursor }
  );
}

module.exports = { installFakeBoard, installFakeEssence, jumpsAfterEnd, listCursorNum };
