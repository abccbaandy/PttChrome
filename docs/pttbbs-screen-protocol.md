# pttbbs 畫面更新協定（server 端不變量）

來源：`3rd_script/pttbbs`（官方 github.com/ptt/pttbbs，最近一次全面反查 `main@908bb063` 2026-10-16）＝ term.ptt.cc 行為最佳近似。
上游 2026-10-16 把預設分支從 `master` 改名 `main`；舊文件提到的 `origin/piaip.newui` 分支已全部併入 `main`，下文「新版」即指它。
用途：client 畫面偵測以**確定性規則**取代 timing heuristic。本檔全部 CONFIRMED（讀碼驗證；標 ✚ 者另經 `tests/e2e/cassettes/cchat-list.json` 實錄交叉驗證）；unknown 另標。行號隨 upstream 演進會漂，函式名為準。

**新舊並存是常態**：PTT 實跑的是私有 commit（§0），upstream 有的改動不代表已上線、已上線的也可能在 PTT1/PTT2 先後不同。
畫面判定一律「新舊格式都吃」，upstream 刪掉的字串（例：§11.3 的舊冷卻訊息）保留做相容，不跟著刪。

**研究方法規範（強制）**：PTT 行為邏輯**一律先讀 `3rd_script/pttbbs` 原始碼**找出真實實作，**禁止**自行猜測或從錄製素材/畫面觀察反推規則——素材只用來**驗證**對 code 的理解是否有誤（反例：last-read 高亮從實錄反推連修三版仍錯，讀 `readdoent` 即知是 title-match，見 §10）。
**畫面指紋的 fixture 一律來自 pttbbs source 或線上實測位元組**，不可與被測程式共用同一個假設（否則「程式錯＋測試錯」互相背書）。

**⚠ 原始碼是 Big5，用 UTF-8 grep 中文會「查無」而不是報錯**，很容易誤判成「這行為不在開源碼裡」。
**中文字串一律先轉 Big5 再搜**：

```bash
grep -rlF "$(printf '登入太頻繁' | iconv -f UTF-8 -t BIG5)" --include=*.c 3rd_script/pttbbs
```

讀出來的片段要看得懂則反向轉：`sed -n '200,240p' mbbsd/talk.c | iconv -f BIG5 -t UTF-8`。
（ASCII 的識別字、函式名、`ANSI_COLOR` 這類巨集不受影響，一般 grep 即可。）
含 NUL 的檔案會被 grep 判成 binary（只印 `Binary file … matches`、沒有行號）⇒
**搜原始碼一律順手加 `-a`**，免得把「有找到但沒印行」誤讀成「查無」。

## 0. 版本對齊（先做，否則比對的是別的版本）

線上「系統資訊」畫面的欄位語意（`mbbsd/cal.c#p_sysinfo` ＋ `util/newvers.sh`）：

| 顯示欄位 | 變數 | 產生方式 |
|---|---|---|
| `https://github.com/ptt/pttbbs.git` | `build_remote` | `git config --get remote.origin.url` |
| 第 1 個 hash（如 `c1ff72df`） | `build_origin` | `git rev-parse --short origin/main`（2026-10-16 前是 `origin/master`）＝**build 機上的 upstream 預設分支** |
| 第 2 個 hash（如 `50372909`） | `build_hash` | `git rev-parse --short HEAD`＝PTT **私有** commit（不在公開 repo） |
| 尾綴 `M` | 同上 | `git diff --quiet` 失敗＝working tree 有未提交改動 |
| `編譯時間` | `build_time` | `date` |

⇒ **可公開對照的基準是第 1 個 hash（`build_origin`）**，不是第 2 個。比對前先
`cd 3rd_script/pttbbs && git checkout <build_origin>`；`3rd_script/` 在 `.gitignore`、非 submodule，checkout 不影響主 repo。
雲端 setup 是 `--depth 1` clone，要查歷史（`git log -S`）先 `git fetch --unshallow`。

**wire 上的 ANSI ≠ source 的字面 escape**：PTT 編 `pfterm`（`mbbsd/Makefile` 的 `USE_PFTERM` 分支，
非 `screen.c`）。pfterm 把畫面存成 attribute 陣列，輸出時由 `mbbsd/pfterm.c#fterm_chattr`
**重新產生**最短序列，格式固定為 `ESC [ [0;] [1;] [5;] [3<fg>;] [4<bg>] m`：`0` 只在
「bold/blink 由開轉關」或「fg/bg 回到預設」時出現，且 `FTCONF_WORKAROUND_BOLD` 會在
fg＝預設(7) 時強制補印 `37`。⇒ 比對 client 的 ANSI regex 時必須先過這層，不能直接拿
source 裡的 `ANSI_COLOR(...)` 字面。實例見 §9 水球。

## 1. 輸出層機制

**PTT 編的是 `pfterm.c`，不是 `screen.c`**（`mbbsd/Makefile`：`.if $(USE_PFTERM) OBJS+=pfterm.o .else OBJS+=screen.o`）。
兩者介面相同（`refresh`/`doupdate`/`clear`/`clrtoeol`/`redrawwin`…），本節依賴的不變量**在兩者皆成立**，
差別只在 dirty 粒度與 ANSI 產生方式：

| | `screen.c`（舊） | `pfterm.c`（PTT 實跑） |
|---|---|---|
| 虛擬螢幕 | `big_picture`，每列 mode/smod/emod/len/oldlen | `FTCMAP`(字元)/`FTAMAP`(attr) 雙緩衝 + `FTD[]` dirty map |
| dirty 粒度 | **每列**一段連續區間 smod..emod | **每 cell**（可跳著送；實錄 `ESC[24;39H` 直接跳欄補印即此） |
| ANSI attribute | ESC 原樣寫進 buffer、原樣送出 | 存成 attr、輸出時由 `fterm_chattr` **重新產生**（見 §0） |
| 清到行尾 | `oldlen>len` → `o_cleol` | `derase` → `fterm_rawclreol()` |
| 結尾游標 | `rel_move(→cur_col,cur_ln)` + `oflush()` | `fterm_rawcursor()` → `fterm_rawmove_opt(ft.y,ft.x)` + `fterm_rawflush()` |

- `refresh()` → `doupdate()`：**只送 dirty 的部分**；結尾**必**把終端游標移到確定 park 位置再 flush（兩者皆是）。
- clear 家族：`clear()` 清虛擬螢幕 → 下次 refresh 全屏重繪；`clrtoeol()` 截當列；`clrtobot()` 清游標以下全部列。
  `redrawwin()` 在 pfterm ＝ flippage + clrscr + `fterm_rawclear()` + markdirty。
- 滾動 |scrollcnt| ≥ t_lines-3 也退化成全屏重繪（screen.c doupdate 開頭；pfterm 有對應的 scroll 最佳化）。

## 1.1 2026-09 新控制碼（DEC 私有序列、CPR、SGR 66、ECMA-48）

PTT 公告 2026-09-08 預告、約 09-20 上線（2026-09-20 又一次發了六篇，見下方 CPR / SGR 66 / ECMA-48 三節）。**server 吐的 DEC 私有序列全集只有下列十條**
（`grep -rn '"\[?' 3rd_script/pttbbs` 的全部結果）：`?2026h/l`、`?1000h/l`、`?1002h/l`、
`?1003h/l`、`?1006h/l`。2026-09-29 起再加 `?7h/l`（DECAWM，見 §1.1.1）。沒有 `?25`（游標顯示）、`?1049`（alt screen）。

### Synchronized Output（DEC 2026 / BSU・ESU）

| 事實 | 出處 |
|---|---|
| `DEC_SYNC_BEGIN` = `ESC [ ? 2 0 2 6 h`、`DEC_SYNC_END` = `ESC [ ? 2 0 2 6 l`（source 寫成 `ESC_STR "[?2026h"`） | `mbbsd/pfterm.c:53-54`（commit `961c6239`） |
| 包住**整個 `doupdate()`**：首行 `fterm_rawbegin()`、尾端 `fterm_rawcursor(); fterm_rawend();` | `pfterm.c:817-823, 1074-1075` |
| **`!ft.dirty` 早退路徑也吐完整 BSU/ESU 對** ⇒ 存在**零內容 sync frame** | `pfterm.c:824-829` |
| 游標 park 被刻意移進 sync block 內、ESU 之前；`fterm_rawflush()` 從 `rawcursor` 移到 `rawend` ⇒ **每幀 flush 次數不變** | `pfterm.c:2164-2176, 2259-2264` |
| 登入畫面不送（`do_term_init` 在 `oklogin` 之後） | `mbbsd/mbbsd.c:1548-1554` |

**最重要的一條推論：ESU 不是「一頁」的邊界。**
`refresh()` 在 mbbsd 被呼叫 51 處，而且 `dogetch()` 每次回去等按鍵前都會再叫一次
（`mbbsd/io.c:451-452` 的 `while (vbuf_is_empty(pvin)) { refresh(); … }`）⇒ **一個 logical page
對應多個 `doupdate()`**，而且其中很多是零內容的。ESU 的常態語意是「server 回去等鍵了」。
⇒ client 可以拿它**擋畫面**（防撕裂），**不可以**拿它當 settle（會把 `command_queue` 的
expect 餘掉）。本專案的實作見 `term_buf.js#beginSyncUpdate` 與 `docs/easy-reading.md`。

### 滑鼠回報協定（XTerm SGR）

| 事實 | 出處 |
|---|---|
| 三種模式的實際字串：CLICK=`?1003l?1000h?1006h`、DRAG=`?1003l?1002h?1006h`、TRACK=`?1003h?1006h`、關閉=`?1000l?1002l?1003l?1006l` | `mbbsd/term.c#term_enable_mouse` |
| `term_init()` **無條件**呼叫 `term_enable_mouse(MOUSE_MODE_TRACK)`（2026-10 起；之前是 CLICK）⇒ 沒有 `UF_MOUSE` 的人收到**關閉四連** ⇒ **每個 session 都會收到 DEC 序列** | `term.c#term_init` |
| `UF_MOUSE`（`0x00004000`）**預設關**，設定項「MOUSE 啟用滑鼠支援」；改設定後會重送 | `include/uflags.h`、`mbbsd/user.c`、`mbbsd/mbbsd.c` |
| 入站解析**只認 SGR**（`csi_prefix == '<'`），且**不看 `UF_MOUSE`** ⇒ 只要 client 送，server 一定當按鍵收 | `common/sys/vtkbd.c` CSI `<` 分支 |
| `KEY_MOUSE`(0xDD01) **已有消費者**：`psb.c#cmd_dispatch_layers`／`psb_main` 處理左鍵點指令列 hotspot 與列表列、滾輪（`psb_wheel_cursor_key`：350ms 內座標有動＝觸控、單頁時反向）；motion 由 `io.c#system_key_hook` 交給 `vs_locator_handle_motion` 後回 `KEY_INCOMPLETE`；release 一律 `KEY_INCOMPLETE` | `mbbsd/psb.c`、`mbbsd/io.c` |
| `system_key_hook` 在 switch **之前**更新 `currutmp->lastact`（3 秒內兩個以上 byte 才算） ⇒ motion 也算活動 ⇒ **若實作 1003 motion 回報，使用者永不 idle** | `mbbsd/io.c#system_key_hook` |

⇒ client 實作回報時的三條：預設關（開了等於把滑鼠交給 server 解讀）、只實作 1000+1006（**不送 motion**）、
`sgr` 初值必須是 false。實作見 `src/js/mouse_report.js`。

### Cursor Position Report（`ESC[6n`，2026-09-20 公告，全部 CONFIRMED）

上線：PTT2 09/20、PTT1 09/27。公告：「App/Client 用 `ESC[r;cR` 格式回應目前游標位置，
**或是忽略此指令**。PTT 的登入程式會利用這個命令來偵測 terminal 的狀態 (主要是 encoding)。」

| 事實 | 出處 |
|---|---|
| **logind** 在連線當下送一次（編碼偵測）：`if (ctx.encoding == CONV_BIG5) _buff_write(conn, "\r\xc4\xa1\033[6n", 7);` | `daemon/logind/logind.c#login_ctx_activate`（commit `69f904fd`） |
| `\xc4\xa1` 是刻意挑的探針，source 原註解：`is valid for both Big5&UTF8 (and not in UAO) so can be used for detection.` UTF-8 下＝一個半形字 U+0121（游標停在 **col 2**）、Big5 下＝一個雙位元組字（**col 3**） | 同上 |
| 判定只看**第二個參數**：`if (raw_ch=='R' && csi_prefix==0 && csi_param_count==2) if (csi_params[1]==2) { ctx.encoding = CONV_UTF8; 重畫登入畫面 }` | `logind.c#login_conn_handle_terminal` |
| 初值 `LOGIND_INITIAL_ENCODING (0)` ＝ `CONV_BIG5` ⇒ **不回應與回應 col≠2 的結果相同** | `logind.c:116-117, 273-274` |
| 另一個切換入口：帳號結尾加 `,`＝UTF-8、`.`＝Big5（本專案未用） | `logind.c` 密碼提示前、`mbbsd/mbbsd.c` 的 uid 處理 |
| 回應在 `vtkbd_process` 裡是 `KEY_UNKNOWN`（final `'R'` 沒有對應 case）；mbbsd 只在等 OSC 8 偵測的回報時吃掉它（下一列），其餘時候不消費 | `common/sys/vtkbd.c` 的 CSI `default:` |
| **mbbsd** 登入後送一次（OSC 8 偵測，661b8651 起）：`ESC[H ESC]8;;ESC\ ESC[6n \r ESC[K`。回報**恰為 (1,1)** 才 `set_url_enabled(true)`；不回應＝整條連線不送 OSC 8 | `mbbsd/term.c#term_init`、`#term_handle_cpr`；回報在 `io.c#vkey_decode` 吃掉，不當按鍵 |

**本 client 的決定：依 pref `connectionEncoding` 分流**（`ansi_parser.js` 的 `case 'n':` 只呼叫
`onCursorPositionRequest`，回不回由 `wire_charset.js#answersCursorRequest` 決定）：
- `big5`（預設）：**只回應游標在 (1,1) 的那一種**（mbbsd 的 OSC 8 探針）。logind 的探針落在 col 3、不回應：
  正確答案是「留在 Big5」，回報 col 2 的代價是整站亂碼，而 (1,1) 不可能被當成 col 2。
  守護 `tests/unit/wire_charset.test.js`「OSC 8 偵測」、`tests/e2e/offline/utf8_wire.offline.spec.js`。
- `utf8`：回報真實游標。`src/js/wire_charset.js` 在 telnet 層把 UTF-8 轉成內部格子編碼，
  探針 U+0121 不在 UAO ⇒ 一格半形 Unicode 格 ⇒ col 2 ⇒ server 切 UTF-8。守護 `tests/unit/wire_charset.test.js`。
  **格子編碼**（`src/js/unicode_cells.js`，守護 `tests/unit/unicode_cells*.test.js`）：一格恆為一個
  UTF-16 code unit；Big5 收得下的字仍存 Big5 lead／trail 位元組（與 Big5 線路逐格相同，解析器不分支），
  收不下的字存 Unicode 本身（全形後接一格 `WIDE_TRAIL` U+FFFF）。`term_view.charset` 維持 `'big5'`，
  **不可改成 `'UTF-8'`**（那會啟動 term_buf 裡 PttChrome 遺留、與格子編碼不相容的 Unicode 分支）。
  格寬兩種 server（全部 CONFIRMED）：
  | server | 格寬 | 出處 |
  |---|---|---|
  | 內部 Big5（`MB_IS_BIG5`，pttbbs 預設、現行站台） | Big5 字恆 2 格；**不會**送 Big5 以外的字（只送 `b2u_table` 的值或 `?`） | `mbbsd/convert.c#convert_write_utf8` |
  | 內部 UTF-8（`MB_IS_UTF8`） | `ucs_width`＝`mk_wcwidth_cjk`（`src/js/ucs_width.js` 照抄表格）；寬 0 的字不輸出；`ftchar` 是 16 bit ⇒ BMP 以外換成 U+FFFD（寬）／`?`（窄） | `common/sys/string.c#ucs_width`、`mbbsd/pfterm.c#out_mbchar` |
  兩邊用同一份 UAO 表（`common/sys/big5data.tar.bz2` 與 `src/conv/uao` 逐位元組相同），b2u 值域全部來回一致
  ⇒ 收到來回不一致的字＝server 內部是 UTF-8（`unicode_cells.noteServerCodePoint` 立閂，排除探針 U+0121 與 U+FFFD），
  之後 Big5 收得下但 `ucs_width` 1 的字（ｱ、✓、☺…）改存一格。
  已知限制：立閂前已畫的字不回頭改；0x80–0xFF 的半形字（À 等）與 Big5 位元組同值域，存不成 Unicode 格，
  在 UTF-8 內部的 server 上仍佔 2 格。
  上游已在做 UTF-8 化（`MB_IS_UTF8` 系統、`upgrade/convert_utf8` 站台資料遷移，2026-09 起）。

### SGR 66 一字雙色（2026-09-20 公告，全部 CONFIRMED）

上線：PTT2 09/19、PTT1 09/20。**Big5 連線收不到它**，這是本節最重要的一行。

| 事實 | 出處 |
|---|---|
| 三個開關：`FTCONF_USE_DBCS_SGR66 (1)`（入站收）、`FTCONF_UTF8_OUTPUT_SGR66 (1)`（UTF-8 出站送）、**`FTCONF_DBCS_OUTPUT_SGR66 (0)`（Big5 出站不送）** | `mbbsd/pfterm.c:212-224` |
| 入站語意：`case 66: ft.half_attr = ft.attr; ft.has_half_attr = 1;` ⇒ 66 把**當下累積到的屬性**快照成下一個字元的「前半格」，序列剩下的參數繼續改一般屬性、成為「後半格」 | `pfterm.c#fterm_param` |
| 快照**只被下一個字元消費一次**：`if (FTCONF_USE_DBCS_SGR66 && ft.has_half_attr) { FTA = ft.half_attr; ft.has_half_attr = 0; }` | `pfterm.c` 的一般字元分支 |
| 出站線路格式：`fterm_rawattr(前半)` → `fterm_raws(ESC "[66;")` ＋ chattr 去掉開頭 `ESC[` → 也就是 **`ESC[<前半>m ESC[66;<後半>m <字>`** | `pfterm.c#fterm_rawattr_half` |
| Big5 出站走的是另一條：`if ((FTD[x] & FTDIRTY_DBCS) && (FT_DBCS_NOINTRESC \|\| output_sgr66))` 只擋住「在 DBCS 中間換屬性」，不產生 SGR 66 | `pfterm.c` 的 flush 迴圈 |
| `daemon/boardd/convert.c` 也產生 SGR 66，但那是 www.ptt.cc 的 web 輸出，**不在 WS 這條路上** | `convert.c:25,135` |

⇒ **client 端忽略即完全正確**，降級結果正是公告寫的「直接用後半部的顏色呈現」。
本專案 `TermChar.assignParams` 的 `case 66:` 是有意的 no-op（不是「剛好落在 30-37/40-47
範圍外」），守護 `tests/unit/ansi_parser_sgr66.test.js`。真要做分色渲染的觸發條件與代價見
`docs/handoff/sgr66-render.md`。

**送出方向（貼上一字雙色）**：複製時 `term_buf.getText` 把後半的色差寫成 `ESC[<後半>;50m<字>`（本專案自有慣例），
貼上時 `string_util.js#ansiHalfColorConv` 改送 `^U[66;<後半>m<字>`，兩種線路編碼都一樣。守護 `tests/unit/paste_half_color.test.js`。

| 事實（CONFIRMED） | 出處 |
|---|---|
| **一個字的兩個 byte 必須相連**：server 一次收一整個字，前半後面不是合法後半 ⇒ 前半丟掉（`KEY_UNKNOWN`），後面的 byte 重新解讀 ⇒ 把色碼塞進字中間會掉字＋亂碼。跟編輯器有沒有切 raw mode 無關 | `20604ea` `mbbsd/io.c#vkey_read` |
| 編輯器收 `^U` ＝插入一個 ESC，後面的 `[66;…m` 是一般可印字，全部原樣存進檔案 | `mbbsd/edit.c#edit_cmd_esc_char`、`vedit2` 的 `vkey_isprint` 分支 |
| 還支援半字上色的舊編輯器（`c5e78b89`～`908bb063`，`edit_dbcs_half`）也收同一串：`^U` 不在半字中間時走同一條插入 ESC，之後的全形字由 `vkey_to_mb` 一次收兩個 byte | `908bb063` `mbbsd/edit.c#edit_vkey`、`vkey_to_mb` |
| 後半色之後一直留著（只有前半是「下一個字用一次」）；空參數＝0＝重設 | `pfterm.c#fterm_param` |

輸入框（推文、搜尋）不是編輯器，不套這個轉換。

### ECMA-48 相容性要求（2026-09-20 公告）

公告「請實作ECMA-48」是上面那幾條的總綱：

> 本站預計未來會不定期增加輸出的控制碼類形。大多數的控制碼不需要 App/連線軟體真的
> 完整支援，只要收到不要當掉、不予回應即可。……只要讀到 CSI 能正確的讀完即可。
> Regex 範例：`\x1B\[[0-?]*[ -/]*[@-~]`

也就是 `CSI P...P I...I F`：參數位元組 `P` ＝ 0x30-0x3F、中間位元組 `I` ＝ 0x20-0x2F、
終結字元 `F` ＝ 0x40-0x7E。本專案 `src/js/ansi_parser.js` 依此補完的四件事：

| 缺口 | 症狀 | 守護 |
|---|---|---|
| CSI 終結字元範圍漏九個字元（2026-09 已修） | 序列永不終結，後續畫面被累積進 accumulator 直到某個舊範圍字元「假結束」並被當指令執行 | `ansi_parser_csi_final.test.js` |
| **控制字串（OSC/DCS/APC/PM/SOS）沒有終止子解析** | `ESC]0;title BEL` 的 payload 被當文字印到畫面上，BEL 還會響 | `ansi_parser_string_seq.test.js` |
| CSI 沒有中止／重啟規則 | 被切斷的 CSI 併吞下一條：`ESC[3` + `ESC[2J` ⇒ `term.clear(3)`，真正的 ED 從沒執行 | `ansi_parser_csi_final.test.js` |
| SGR 38/48/58 的子參數被當獨立參數 | `ESC[38;5;n` 的 `5` 變 blink；`ESC[38;2;r;g;b` 的 `30`/`40` 變黑底黑字 | `ansi_parser_sgr_subparams.test.js` |

中止規則**照抄 server 端** `common/sys/vtkbd.c` 的 CSI 態（ESC 重啟／CAN·SUB 丟棄／
其餘 C0 退回重新處理／≥0x80 丟棄），兩邊對「被截斷的序列」要有同一套認知。

兩條設計決定，別順手改回去：
1. **控制字串刻意沒有「吞」的長度上限**（CSI 參數區有，`CSI_MAX = 128`）。只有 OSC 會
   累積 payload（OSC 8 要用），超過 `OSC_PAYLOAD_MAX` 就放棄內容但**繼續吞**到終止子；
   「超過 N 就跳回文字態」的唯一效果是把剩下的 payload 印成畫面垃圾字，嚴格劣於繼續吞。
   救援靠下一個 ESC，而 PTT 每一幀都以 `ESC[?2026h` 開頭。
2. **不可以把 8-bit ST（0x9C）當終止子**：WS 那條資料流是 latin1 位元組，0x9C 落在 Big5
   的 trail byte 範圍內（例 0xA49C），正文會誤命中而把後面的序列全部吞掉。

### 1.1.1 2026-09-29／30 三條新指令（DECAWM、DECSTBM、OSC 8；CONFIRMED @ pttbbs c4ab8773）

PttCurrent 公告上線：PTT2 09-29／09-30、PTT1 10-04（DECAWM、DECSTBM）／10-11（OSC 8）。
公告另聲明「此類 ECMA-48 可正常處理的指令未來不再預先公告」⇒ parser 的通用吞法
（CSI 終結字元範圍、控制字串終止子）是底線，不能退。

| 指令 | server 何時送（source） | client 實作 | 舊版 server（不送）時 |
|---|---|---|---|
| `ESC[?7l` / `ESC[?7h` | `mbbsd/term.c#term_init` 連線即送 `?7l`；`term_uninit` 送 `?7h`。pfterm 同步改 `FTCONF_AUTO_WRAP=0`（`out_ftchar` 不寫第 80 欄之後） | `TermBuf.autoWrap`，預設 true；OFF 時寫過行尾停在最後一格覆寫（xterm） | 預設 ON ＝原行為 |
| `ESC[1;150r` / `ESC[r` | `term.c#term_set_size`：**只在 client 列數 > `MAX_TERM_ROWS`(150)** 時送，回到範圍內或登出送 `ESC[r`；兩者後面都緊接 CUP 復位 | `TermBuf.setScrollRegion`：bottom 夾到畫面列數、top>=bottom 忽略、游標歸位；`lineFeed` 在範圍下方不捲範圍；`deleteLine` 範圍外 no-op | 本專案列數上限 100 ⇒ 實務上收不到；夾限是防呆（舊碼收到會把游標推出 buffer 而炸） |
| `ESC]8;;<url>ESC\` … `ESC]8;;ESC\` | 661b8651 起要 client 先回應 OSC 8 偵測才送（§1.1 CPR）。`pfterm.c#fterm_rawurl`：params 恆空、終止子恆 7-bit ST；url 來源是 pmore 的 markdown `[文字](url)`（`common/sys/string.c#match_markdown_url` 只收 http/https、不含空白與 `(`，**不擋**非 ASCII）。pmore 正常模式**只顯示「文字」**，網址只在 OSC 裡 | parser 只累積 OSC payload（上限 `OSC_PAYLOAD_MAX`）；`TermBuf.hyperlink` 是游標狀態、寫入時蓋在每格 `TermChar.hyperlink`；`updateCharAttr` 把連續同 href 的格子當 URL 範圍，**優先於 uriRegEx**（重疊的 regex 命中丟棄） | 沒有 OSC ⇒ regex 自動連結照舊 |

OSC 8 的四條不變量（`src/js/osc_hyperlink.js` 檔頭）：
- **狀態跟游標走**，換列／CUP 不會自動關；只有 `8;;` 空 URI、擦除（`copyFromNewChar`）、斷線重設會清。
- **只放行 http/https**、含控制字元整條不收；非 ASCII 位元組經 `b2u` 解碼後只對非 ASCII 段做百分比編碼（整條 `encodeURI` 會把既有 `%xx` 二次編碼）。
- ST 要湊齊 `ESC \` 才生效：ESC 後接別的字元＝被新序列打斷，OSC 丟棄、新序列照常執行；CAN/SUB 丟棄；BEL 也收（xterm 慣例）。
- 帶 `hyperlink` 的格子不算「URL 字元」（`url_join.isUrlCell`）⇒ body_wrap 不會拿猜的網址蓋掉 server 指定的 href。
- 一條網址被 pmore 畫成多列（折行或作者硬斷行）時**每一列各自**送同一個完整 href 的 OSC 8
  （`pmore.c` 的 `url_state`／`common/sys/string.c#url_tracker_*`）⇒ 跨列合成一條鏈（只開一張預覽）由
  `body_wrap.detectOscWrappedLinks` 負責。

守護：`ansi_parser_osc8.test.js`、`osc_hyperlink.test.js`、`ansi_parser_decawm_decstbm.test.js`、`body_wrap.test.js`「OSC 8」兩條。

### 連線底層換 NIOS

`68fc0976 refactor(io): Unify io.c and nios.c` —— **純 server 端 I/O 重構，無 wire 協定改變**，
只有時序／緩衝特性可能不同。client 無需針對它做任何事。

## 1.2 輸入層：vtkbd 的 ESC 狀態機（2026-09-16 CONFIRMED）

`vtkbd_process()`（`common/sys/vtkbd.c:125-416`）是**有狀態**的四態機
（`NORMAL` / `ESC` / `CSI` / `SS3`）。送出端因此有一條硬不變量：

| 不變量 | 出處 |
|---|---|
| `NORMAL` 收到 ESC → 轉 `ESC` 態並回 `KEY_INCOMPLETE` ⇒ **裸 ESC 當下不產生任何按鍵**，只是把 server 留在半途 | `vtkbd.c:129-133` |
| `ESC` 態收到的位元組若**不是** `[`／`O`，就被存成 `esc_arg` 吃掉、回一個 `KEY_ESC`，狀態回 `NORMAL` | `vtkbd.c:145-160` |
| ⇒ **裸 ESC 之後的任何跳脫序列必定退化**：`←`(`ESC [ D`) 的開頭 ESC 被吃成 esc_arg，`[` 與 `D` 以**字面鍵**落到畫面 | 上兩列的推論 |
| `[` 在 pager ＝ `RELATE_PREV`，在文章列表 ＝ `thread(locmem, RELATE_PREV)` ⇒ **跳到同主題的上一篇** | `more.c:130-136`、`read.c:824-846` |
| `KEY_ESC` 只有 `edit.c` 消費（配 `KEY_ESC_arg` 做 ESC 組合鍵）；pager／列表／選單都沒有 `case KEY_ESC` ⇒ 對它們是 no-op | `io.c:318-320`、`edit.c:3678`、`edit.c:3764-3836` |
| `edit.c` 兩處 `switch (KEY_ESC_arg)` **都沒有 `default:`** ⇒ `esc_arg == 0x1b` 不命中任何 case，編輯器裡也是 no-op | `edit.c:3764-3836` |
| `CSI` 態收到新 ESC 會 restart 成 `ESC` 態（較晚加入的分支，跨版本可靠度低於上面幾條） | `vtkbd.c:230-235` |
| `SS3`（`ESC O x`）不論命中與否都只吃一個位元組就回 `NORMAL` | `vtkbd.c:162-228`＋函式尾 `vtkbd.c:405-416` |

### 停在 `ESC` 態時，多出來的那個 `KEY_ESC` 在各畫面的下場（2026-09-17 CONFIRMED）

化解懸空 ESC 的代價就是這一格。**四格只有最後一格有副作用**：

| 畫面 | 出處 | 反應 |
|---|---|---|
| pager／文章列表／選單／編輯器 | `edit.c` 是唯一消費者，兩處 `switch (KEY_ESC_arg)` 無 `default` | no-op |
| 推文型別選單 `vkey()` | `bbs.c:3001-3010` `if (!isascii(type) \|\| !isdigit(type)) type = RECTYPE_DEFAULT;` | 當成「沒選」＝**推** |
| `vgetstring`（推文內容列／`確定[y/N]`） | `vtuikit.c:1374` `if (c < ' ' \|\| c >= 0xFF) { bell(); continue; }` | 不吃字、不結束輸入 |
| `vmsg` 的 ◆ 橫幅 | `vtuikit.c:447` `do { i = vkey(); } while (i == 0);` | **任何鍵都消橫幅** |

推論兩條，兩條都是長推文的承重假設：
1. **不化解**時，型別選單那一步送的 `'2'` 會被吃成 esc_arg ⇒ 型別靜默變「推」而畫面
   照樣推進到內容輸入列 ⇒ 整段用錯的型別送出，使用者完全看不出來。
2. **化解**時若剛好落在 ◆ 橫幅那一格，ESC 會先消掉橫幅、原本要送的空白鍵落到底下的
   pager＝下一頁。所以「序列中間不可以處在 `ESC` 態」必須是承重不變量，不是註解
   （守護 `tests/unit/long_push_flow.test.js`：每一步送完 `nextSendState` 都要回 `NORMAL`）。

**對本 client 的意義**：任何來源送出的裸 ESC（`term_keyboard.KeyMap['Escape']`、
底列功能鍵 `footer_keys.js` 的 `Esc`、**浮層關閉時漏出去的那一下**）都會埋下地雷：
下一個方向鍵被拆成字面 `[`＝跳到同主題上一篇（中間可隔很久，畫面上看不出因果），
或下一個程式化按鍵被吃成 esc_arg、PTT 零反應（CommandQueue 判 miss）。

**浮層關閉那一下擋不住**（offline e2e 實測，別再試「有彈窗就不送鍵」）：
Mantine Modal 的 Escape handler 比 `term_view` 的 keydown listener 先跑，等 term_view
那條跑到時 `modalShown` 已經翻成 `false` ⇒ 每一次用 Esc 關掉浮層都會有一個裸 ESC 上線。
懸空的 ESC 態是常態不是例外。

修法＝送出端鏡像這個狀態機（`src/js/vtkbd_send_state.js`），而且**界線是送出入口不是
位元組內容**：`conn.send`／`convSend`（CommandQueue／`setBBSCmd`／`sendData`
等機器路徑）停在 `ESC` 態就一律補一個 ESC 化解；`conn.sendUserKey`／`convSendUserKey`
（只有 `term_view._send`／`_convSend` 會叫）才保留 ESC 組合鍵、維持原本的窄條件。
守護 `tests/unit/vtkbd_send_state.test.js`、`telnet_esc_guard.test.js`、
`user_key_send_wiring.test.js`（靜態掃描入口）。

### 1.3 防閒置／連線保持：IAC DO TIMING-MARK（CONFIRMED）

- 送 `FF FD 06`（`TelnetConnection.sendTimingMark`，走 `_sendRaw`、不加倍 IAC、不動 `_vkState`）。
- server：`common/sys/telnet.c#telnet_handler` IAC_COMMAND `DO` → IAC_WAIT_OPT → option 6 落 `default`
  → 回 `IAC WONT 6`，回傳非 0 ＝ bytes 從輸入緩衝剔除，**不進 vkey**。站方公告（PttCurrent 2026-09-23）同此。
- client 收 `WONT 6`／`WILL 6` 一律忽略、**不回 DONT**（`telnet.js` STATE_WILL 的 TIMING_MARK case）。
- **副作用：PTT 收到整包都是 telnet 指令之後，要等到下一個真的按鍵才會再動**（`mbbsd/igetch.c#dogetch` 的 `do { len = read_vin(); } while (len <= 0)`
  卡在 `read(0)`，不看 IPC）⇒ 官方實況的新留言、**每一種畫面的水球**都停住（通知也就不跳）。CONFIRMED @ f02578a 測試站實測：信件列表、我的最愛、
  文章列表、文章裡，送過一次（或改列數的 NAWS，只在文章裡試過）之後等 4 秒也不來，按下一個鍵才出現；沒送時 0.03 秒內到（主功能表、文章列表、文章）。
  - **沒有別的 telnet 指令可換**：`telnet_process` 只要把整包濾光就回 -1，`read_vin()` 一律再讀一次（NOP、AYT、協商都一樣）；
    按鍵層裡不產生按鍵的位元組只有 ^L 與新版才有的滑鼠放開（舊版會把後面的數字當成按鍵，不能用）。
  - 做法（`src/js/server_wake.js`）：TIMING-MARK 後面緊跟一個沒有作用的鍵。認得出來的列表、選單、文章、實況送 F12（上述畫面 PTT 一個 byte 都不回）；
    底列是水球送 ^L（F12 會替使用者按掉它；重畫約 0.7KB，同一則不再通知）；其他畫面（編輯器、提問、說明、按任意鍵）不送，等使用者自己按。
    使用者的鍵還沒有回應時先不送（畫面不可信），有回應之後連同 TIMING-MARK 補一次。
  - 改列數之後：列表、選單、實況、好讀的文章本來就會送鍵（`docs/terminal-size.md` §3）；原生模式的文章沒有，要等使用者按鍵。
- 不用的替代品：按鍵式（ESC ESC／NUL／^L／方向鍵）會進 vkey——ESC ESC 被吃成 esc_arg 產生一個 `KEY_ESC`，
  落在推文型別選單就是型別靜默變「推」（本專案舊實作的坑）；`IAC NOP`（telnet.c `case NOP`）無回應
  ⇒ 單向流量、偵測不到半開；`IAC AYT`（`telnet_send_ayt`）回明文 `I'm still alive.` 加 CRLF，污染畫面。
- 計時與半開斷線判定：`src/js/keep_alive.js`（任何送出重置計時；probe 後 30s 無任何 recv ⇒ `conn.abort()`）。
  - 一直打字會重置計時 ⇒ 另看「最早那個還沒回應的按鍵」（`TelnetConnection.unansweredSince`），滿 30s 就 probe。
    有些鍵 PTT 不回東西，所以只觸發 probe、不直接判斷線。
  - Android App 換網路：立刻 probe、只等 6s，35s 後再查一次（`docs/android-app.md`「換網路」）。
  - 判斷線前至少要跑過 3 次每秒的檢查：App 被凍結醒來時，回應可能還排在後面。
  - pref `antiIdleTime` 設 0 ⇒ 以上全部不送。
  - 守護 `tests/unit/keep_alive.test.js`、`network_reconnect.test.js`。

## 2. 時序不變量 → client 三推論

| 不變量 | 出處 |
|---|---|
| 等待輸入前必 refresh：`dogetch()` 在 `while(輸入buffer空)` 內先 `refresh()` 再 select | `mbbsd/io.c#dogetch` |
| flush 每次 refresh 結尾必執行；正常情況一次 `write` | pfterm `doupdate` 尾 `fterm_rawflush`／screen.c `oflush`、`common/sys/vbuf.c` |
| **typeahead 跳繪**：client 還有按鍵在途（輸入 buffer 非空）→ refresh **直接 return 不畫** | `mbbsd/pfterm.c#refresh`：`if (ft.typeahead && fterm_typeahead()) return;`（screen.c 同義） |
| 輸出 buffer 3072 bytes，快滿即中途 flush | `mbbsd/io.c`（OBUFSIZE） |
| `Ctrl-L` 是全域熱鍵：`redrawwin()+refresh()` 強制全屏重繪 | `mbbsd/io.c#igetch` switch |

推論（client 端設計依據）：
1. **一鍵一回應**：送一鍵收到的輸出＝恰一次完整畫面更新，結尾游標 park 位置確定。BBS 可當 request/response 協定用。
2. **並行送鍵必亂**：第二鍵先到 → server 跳過中間重繪，client 只看到合併後的最終畫面（中間狀態被吞）。⇒ 機器送鍵**必須序列化**（單一 in-flight，等回應驗證完成再送下一個）；使用者手打的 typeahead 無妨（最終畫面仍正確），但期間任何逐-frame 偵測都不可信。
3. **frame/封包邊界不可靠**：整頁彩繪 > 3072 必拆多個 write；WS proxy（不在 pttbbs repo，unknown）是否保留邊界未知。⇒ 「回應完成」判定靠**內容謂詞**，封包邊界最多當加速訊號。client 端 `src/js/websocket.js` 每 WS message 發一次 `data` 事件，邊界可見但勿依賴。

## 3. 看板文章列表畫面指紋 ✚

進板首繪：`clear()` 全屏（cassette 開頭 `ESC[H ESC[2J`）→ `i_read` FULLUPDATE 重建。24 列（0-indexed）：

| row | 內容 | 出處 |
|---|---|---|
| 0 | `showtitle()` 反白標題：`【title】` 從 col 0 起（**三段式 `vs_header`，2026-09-20 公告明文保證不變**；另兩種標題有改，見 §11.9），右端 `看板/系列/文摘《NAME》`（`title_tail_msgs[]`＝`看板`/`系列`/`文摘`，依 MODE_SELECT/MODE_DIGEST 決定）。**右段不保證在**（CONFIRMED）：`vtuikit.c#vs_draw_header` 在 `szmid + szright > w` 時 `szright = 0` 整段丟掉 ⇒ 看板描述太長（例 LoL）就沒有《NAME》。title＝`currBM`，只有 `板主:xxx`（過長截成 `..`）／`徵求中` 兩種（`bbs.c` enter_board）；mid＝看板描述，有新信時換成 `你有新信件`。client 判定走 `screen_titles.js#parseBoardKey`（有板名用板名，否則整條標題列當身分鍵） | `mbbsd/menu.c#showtitle`；由 `readtitle()` 呼叫 `mbbsd/bbs.c` |
| 1 | 指令列。舊：固定字串 `[←]離開 [→]閱讀 [Ctrl-P]發表文章 …`；新：`psb.c#vs_cmd_bar(VS_SUB_HEADER)` 動態產生的 `[k]名` 串（§11.10） | `mbbsd/bbs.c`／`mbbsd/read.c#read_header` |
| 2 | 反白表頭 `   編號    <日 期|價 格> 作  者       文  章  標  題`＋右端 `人氣:N`（vbarf ANSI_REVERSE；cassette 實測 30;47）。日期欄字樣依 LISTMODE 變動 ⇒ **只認「編號」最穩** | `mbbsd/bbs.c` vbarf |
| 3..rows-2 | entry 列，每頁 `headers_size = p_lines` 筆（24 列＝20 筆） | `mbbsd/read.c`（PARTUPDATE 內 realloc）、游標列算式 `3 + n - top`（`cursor_pos`） |
| rows-1 | feeter 反白 ` 文章選讀 `＋` (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面`；**RMAIL 是 ` 鴻雁往返 `＋` (R/y)回信 (x)站內轉寄 (d/D)刪信 (^P)寄發新信 \t(←/q)離開`**（不是「郵件選讀」）。新版（`read.c#i_read_caption`）caption 改 `文章列表`／`系列文章`／`文摘列表`／`信件列表`，見 §11.10；判定一律走 `screen_captions.js` | `mbbsd/read.c` READ_REDRAW 的 `vs_footer` |

entry 列欄位（`readdoent`，`mbbsd/bbs.c`）——逐欄依 printf 序列推出的 0-indexed 螢幕欄位：

| cols | 來源 | 內容 |
|---|---|---|
| 0-6 | `prints("%7d", num)` | 序號；**置底文**改印 `"  " ANSI "  ★ "`＝同寬 7 cells（★ 在 cols 4-5） |
| 7 | 字面 `" "` | |
| 8 | `"%c"` type | ` `/`+`/`~`/`*`/`#`/`m`/`M`/`=`/`!`/`s`/`S`/`D` |
| 9-10 | `ESC "[0;1;3%4.4s"` 的**後 2 字** | 推文數（`爆`/`XX`/數字；前 2 字被吃進 ANSI 序列） |
| 11-16 | `prints("%-6.5s", ent->date)`（`IS_LISTING_MONEY` 則 `" ---- "`／`"%5d "`） | 日期／金額 |
| 17-29 | `prints("%-13.12s", ent->owner)` | 作者（內容 ≤12 字 ⇒ 切片用 [17,29)；col 29 恆為 padding） |
| 30-31 | `outs(mark)` | `□`/`R:`/`轉`/`隱`（站方隱藏；d299e1e 前是 `鎖`）/`ˇ`/兩格空白（使用者封鎖的作者，標題「[已封鎖]」）（2 cells）。隱藏與封鎖的推文欄都是 `--`，哪些開得了見 `docs/list-row-filter.md` |
| 32 | `outc(' ')` | |
| 33- | title | `w = t_columns - 34` |

- **VCOL 動態分欄（2026-10-01 PttCurrent 公告；PTT2 9/30、PTT1 10/4；CONFIRMED @ pttbbs 36b5fd4d）**：
  列表改走 `psb.c#render_columns` → `vtuikit.c#vs_cols_layout_ex`／`vs_col_render`，欄位定義
  `bbs.c#bbs_coldefs`＝游標 1／編號 6／標記推文 4／日期 6／作者 13／標題 16..TTLEN+1，
  可用寬度 `t_columns - col_paddings(1)`。**80 欄下每一格位置與上表相同**（游標欄 1 格＋`%6d`＝舊 `%7d`；
  置底 `" " ANSI "  ★ "` 的 ★ 仍在 cols 4-5）；寬於 80 欄時前五欄 min==max 不動，只有標題延展到上限
  65 格。看板列表 `board.c#brdlist_coldefs` 同理（`%6d%c%s` 前接 1 格游標欄＝舊 `%7d%c%s`，板名仍起於
  col 10；80 欄時 minw 總和恰 79，沒有欄位延展）。**唯一可見差異**：超寬字串在字元邊界截斷並補全形
  `…`（`VCOL_ELLIPSIS`）⇒ 截斷標題的列表 subject 可能以 `…` 結尾，比對文章標頭時要走
  `long_push_anchor.js#subjectMatches` 的前綴比對。表頭仍是整列 `ANSI_REVERSE` 且含「編號」。
  守護：`tests/unit/ptt_vcol_list_layout.test.js`（移植排版演算法、經 AnsiParser/TermBuf 跑本專案解析器）。
  窄於 80 欄時 phase 1 放不下的欄位依 pri 由低到高**整欄省略**（編號 pri 20 最先）：看板列表 minw 總和恰 79，
  **79 欄就沒有編號欄**（看板列表平滑捲動讀不到編號 ⇒ 不 engage，fail-safe）；文章列表要 <47 欄才開始省略。
  本專案預設恆送 80 欄，只有使用者在 fixed-term-size 手設 <80 才會遇到（`docs/terminal-size.md` §3）。

- **游標欄（兩代，`include/common.h`）**：

  | | 字串 | 佔用 | 蓋掉 | 欄位位移 |
  |---|---|---|---|---|
  | 新（**現行**） | `STR_CURSOR ">"` | cell 0 | `%7d` 的前導空格（6 位序號完整可見） | 無（半形） |
  | 舊 | `STR_CURSOR2 "●"` | cells 0-1 | 前導空格＋**最高位數字** | 左移 1（`rowToText` 折疊 DBCS） |

  切換點＝`b9a5029f` **cleanup(cursor): Always do CURSOR_ASCII**：廢除 `UF_CURSOR_ASCII` 使用者旗標，全站強制 ASCII 游標（`stuff.c#cursor_show` 一律 `outs(STR_CURSOR)`；看板列表 `psb.c#psb_default_cursor` 同步；`cursor_clear` 也從 `STR_UNCUR2`「兩格空白」改成 `STR_UNCUR`「一格」）。
  **client 必須兩代都認**：`tests/e2e/cassettes/*.json` 是舊 server 錄的 raw bytes（offline e2e 是 CI gate）。解析 server 畫面＝雙支援（`comment_parse.js` 的 `LIST_CURSOR_WIDE`/`LIST_CURSOR_ASCII` 區塊）；我們自己畫的假游標＝一律 `>`（`list_window.js#labelListCursor`）。
- 同批 cleanup 對 client **無**影響：`ea31f725`（DBCS 旗標強制開，只動 server 輸入端）、`202f3324`（modmark 旗標移除，`~` 改一律顯示，col 8 type 字元集合不變）、`b6f93ffa`（LIVERIGHT）。
- 刪除文 `iscorpse = (owner[0]=='-' && owner[1]==0)` ⇒ 作者欄是單一 `-`。`/` 標題搜尋自 `1f91f4bf`起也會命中刪除文。
  `COLORIZED_SAFEDEL`（開源碼沒有任何地方定義，PTT 有沒有開未知）下刪除文另一種形狀：編號 `%7d` 塞進 6 格欄（被截成 `…`）、
  標記推文欄全空白、標題 `╳ <title>` 整列 1;30 —— 我們的列解析對它讀不出編號 ⇒ 當不是文章列（fail-safe）。
- **owner 欄不一定是 userid**（CONFIRMED）：`mbbsd/syspost.c#post_msg2` 直接 `STRLCPY(fhdr.owner, author)`，呼叫端傳 `"[系統]"`／`"[" BBSMNAME "法院]"`；匿名板 `bbs.c` HAVE_ANONYMOUS 分支 owner＝`real_name + "."`；列表原樣 `%-13.12s` 印出。live PttCurrent 看到的是無括號「系統」（guess：站方用 `bbs.c` 的改作者欄功能改過）。文章檔頭同源 ⇒ pmore 顯示 `作者  [系統]`，`comment_parse.js#parseArticleHeader` 對此回 `{author:null, board}`（仍算 header，清掉上一篇原PO）。
- client 對應常數：`comment_parse.js` 的 `LIST_AUTHOR_COL_START=17` / `LIST_AUTHOR_COL_END=29`（owner 內容 end-exclusive）／`LIST_TITLE_COL_START=30`（mark 起點）。**兩者差一格 padding，別混用**。
- **置底文只出現在板尾頁**：`get_records_and_bottom`（`mbbsd/read.c` ~1052）當 `n >= headers_size` **或 `MODE_SELECT|MODE_DIGEST`** 走純 `get_records` 不含置底。⇒ 非板尾頁、`/` 篩選清單、文摘模式**必無**置底列。新版（`.DIR.bottom` 改存 `boardheader_t.bottom[]`）CONFIRMED 同：置底是序列尾端的虛擬延伸（`read.c#read_loader` `last_line = btotal + bottom_count`、`read_renderer` 只對 `disp_num > bottom_line` 設 `FILE_BOTTOM`），MODE_SELECT/DIGEST 的 `bottom_count = 0`；★ 仍是 `bbs.c` doent 的 `"  " … "  ★ "`。

## 4. burst 特徵（一次按鍵回應動了哪些列）

| 操作 | 髒列集合 | 出處 |
|---|---|---|
| 同頁游標上下 | **恰 2 列**：舊列＋新列，各只動 col0 起始的游標欄（`cursor_clear` 印 1 格空白／`cursor_show` 印 1 格 `>`；舊版各 2 格） | `mbbsd/read.c:183-185`、`mbbsd/stuff.c:217,235` |
| 翻頁（跨頁移動/PgUp/PgDn） | `move(3,0)+clrtobot()` → row3..rows-1 全重畫（含 feeter；fall-through PART_REDRAW→READ_REDRAW）；**row0-2 不動** | `mbbsd/read.c:1172-1231` |
| 標題列變更（進板/回板/`s` 跳板） | TITLE_REDRAW 或 FULLUPDATE：row0-2 一併重畫 | 同上（FULLUPDATE `(*dotitle)()` fall-through） |
| 開文（進 pmore） | 先 `clear()` → 全屏重繪，底列變 pmore 狀態列 | `mbbsd/pmore.c#_pmore2` 的 `clear()` |
| 文章內翻頁 | pmore 自管；底列狀態列 `  瀏覽 第 %d/%d 頁 (%d%%)`（單頁版）＋`目前顯示: 第 %02d~%02d 行` | `mbbsd/pmore.c#mf_display_footer` |
| 文章返回列表 | i_read 收 FULLUPDATE → row0-2＋row3..rows-1 全重建 | `mbbsd/read.c:1172-` |
| prompt（`/` 搜尋、數字跳號…） | 畫在底列附近，游標 park 在輸入點；結束後 dirty 更新還原 | `mbbsd/read.c`（各 key handler）＋vget 系 |
| **數字跳號完成後** ✚ | 舊版：prompt 行被清掉、**底列留空**（feeter「文章選讀」要到**下一個**回應才重畫）；游標 park 在目標 entry 列 col≤1。**新版：`read.c#read_cmd_num` 設 `redraw_footer_lines = 1` ⇒ 底列當場重畫成 caption（clean-list）**（看板列表 `board_cmd_num` 同，CONFIRMED 讀碼）；guess：落地頁以 clean-list 被 accumulate 無害，**上線後錄 cassette 驗** | `tests/e2e/cassettes/cchat-list-nav.json` jump step 實錄（舊版，settle 畫面末列全空）。client 端 open-jump 完成判定因此**不能**等 clean-list，改用 park＋目標序號（`list_session.js#_beginOpen`）——兩代通吃 |
| 新版 的列表重畫粒度 | `psb.c#psb_main`：同頁移動只重畫新舊游標兩列；換頁（`base` 變）＝`cmd.redraw` → `clear()` 全畫面（pfterm 只送差異 ⇒ 沒變的 row0-2 零 byte）；新信只重畫 header 3 列。client 看的是 TermBuf 全畫面 ⇒「一幀＝完整列表」不受影響 | CONFIRMED 讀碼 |

## 5. 游標 park 位置（page fingerprint）

每次回應結尾（doupdate 末 `rel_move`）游標必停在：
- **文章列表**：游標列（entry 區內）**col 0**（`cursor_show` 印完 `>` 後 `move(row, column)`，column 恆 0，stuff.c:214-222）。舊 `●` 版是 `move(row, column+1)`＝col 1 ⇒ client 判準一律寫 **`col ≤ 1`**，兩代通吃（`list_session.js` 共 8 處）。
- **pmore 文章**：底部狀態列。
- **prompt**：底列輸入點。
⇒ `park 在 entry 區` vs `park 在底列` 是「乾淨列表 vs 文章/prompt」的廉價判別式。client 端 settle 時的 `term_buf.cur_x/cur_y` 即 park 位置（settle 已定義為內容＋游標皆靜，`src/js/term_buf.js` `_armSettleTimer` 前註解）。

### 5.1 輸入框指紋（`vgetstring`，CONFIRMED @ vtuikit.c:1211-1240）

所有輸入點（`getdata`／`namecomplete`／推文／`y-N` 詢問）都走 `vgetstring`，它每次重畫欄位：
`outs(VCLR_INPUT_FIELD)` → `vfill(len, 0, buf)` → `outs(ANSI_RESET)` → `move(line_ansi, col_ansi + rt.icurr)`。
`VCLR_INPUT_FIELD` ＝ `ANSI_COLOR(0;7)` ＝ `ESC[0;7m`（`include/vtuikit.h:37`）⇒ 反白欄，且**游標必定 park 在欄內**。
⇒ client 判別式：**游標所在格是白底黑字 ＝ 畫面正在等使用者輸入**（`term_buf.isCursorOnInputField`，
消費端見 `docs/mouse.md`「區域決策表」的 `inputPrompt`）。

**判斷必須用實際顯色（`getFg()===0 && getBg()===7`），不可以讀 `ch.invert`**：pfterm 把 reverse 攤平成 fg/bg 互換
（§14.2），線上 `invert` 旗標**從來不會被設起來**。輸入欄寬可量（搜尋看板 13 格＝`IDLEN+1`）。
第二個條件「該列不是從 col 0 就反白」排除列表表頭／`【 搜尋全站看板 】`這類整列反白；列表狀態列
`fg=4/bg=6`、pmore 狀態列 `fg=7/bg=4` 不會誤判。推文輸入欄也是反白（`ESC[30;47m` ＋ `maxlength` 格，
欄寬＝`term_buf.inputFieldWidth`，消費端見 §11.3 末）。
守護：`tests/e2e/offline/board_list.offline.spec.js`「搜尋看板 prompt」（素材 `scn-board-search-prompt`＝真 PTT 錄下的 bytes）。

**列表上叫出的 prompt 不改變 `pageState`（client 推論，CONFIRMED 讀碼）**：`mbbsd/board.c#search_local_board`
（`s`／`Ctrl-S` 搜尋看板）只 `move(0,0); clrtoeol()` 後印兩列 prompt，下方列表整片殘留 ⇒ row 0 不再是整列
反白、最後一列非空 ⇒ `term_buf.setPageState` 每個分支都不命中，而它**沒有 reset 分支** ⇒ 沿用前一幀的
`pageState`（列表 2）。任何「這個畫面是不是列表／選單」的判斷都不可以只看 `pageState`，要再問 §5.1 的輸入框指紋。

**同一個沿用也涵蓋「整頁被換掉」的畫面**：從列表按 `Ctrl-P` 的分類選擇畫面（`發表文章於【 board 】`）同樣
一個 `setPageState` 分支都不命中、末列非空 ⇒ 沿用列表的 2。修法不是給 `setPageState` 加分支（沿用是刻意的），
而是消費端再問**逐列指紋** `comment_parse#isListShapedRow`（細節見 `docs/enhanced-addon.md` 踩坑 A）。

**子選單的 MENU 指紋只有底部狀態列**：`setPageState` 判 MENU 只有兩條路——row0 開頭是
`【主功能表】`/`【分類看板】`/`【精華文章】`，或 `parseListRow(末列)`。`menu.c#domenu` 開出來的子選單
row0 是各自的標題（`【工具程式】`、`(U)ser 個人設定區`…）⇒ **只剩 `parseListRow`**，它必須照 source
寫 `show_status` 的新舊兩種精確格式（§11.9）。失配的症狀：子選單沿用上一幀的 pageState（黏在 5 ⇒
滑鼠瀏覽失效；黏在 3 ⇒ 好讀不自動啟用）。返回手勢的 `nav_key_gate` 另問 `term_buf.isPassScreenNow()`
（本幀事實）判殘留的 5。
守護：`tests/unit/term_buf_page_state.test.js`、`tests/unit/string_util.test.js`。

## 6. `\f`（Ctrl+L）確定性交易依據（v5 新增，全部 CONFIRMED）

- **igetch 全域熱鍵**：`Ctrl('L')` → `redrawwin()+refresh()` 後 `continue`（`mbbsd/io.c` igetch switch）——`\f` 永不回傳給呼叫者，等同「插入一幀全幅重繪」。`vkey()`＝`igetch()`（io.c `vkey`），故**所有走 vkey 的輸入點都吃這條**。
- **getdata/vget 中途誤送安全**：`getdata` → `vgets` → `vgetstring`（`mbbsd/stuff.c:372`→`mbbsd/vtuikit.c:1154`）主迴圈 `c = vkey()` → `\f` 在 igetch 層就被攔掉，不進輸入 buffer、不炸，且照樣觸發全幅重繪（游標 park 回輸入點）。即使未被攔，content filter `c < ' '` 也只 `bell(); continue`。
- **pmore 內安全**：pmore 主迴圈 `ch = vkey()`（`mbbsd/pmore.c#_pmore2`）→ 同樣被 igetch 攔截全幅重繪。開文/退文交易尾附 `\f` 可行。
- **read.c 列表層再保險**：`i_read_key` 自己也有 `case Ctrl('L'): redrawwin()+refresh()`（`mbbsd/read.c:735`）。新版 已刪（`read_nav_cmds` 無 Ctrl-L），由 `io.c#igetch` 的全域熱鍵兜住，行為不變。
- typeahead 交互（BePTT 實證＋§2 推論）：`指令+\f` 同送 → 中間增量重繪被跳繪吞 → client 恰見一幀全幅畫面。單獨 `\f`＝零副作用「我在哪」探針。
- **`\f` 關不掉任何「按任意鍵」**：`pressanykey()`＝`vmsg(NULL)` 的 `do { i = vkey(); } while (i == 0)`——`\f` 在 `system_key_hook` 就回 `KEY_INCOMPLETE`，**那個 byte 根本不會成為一個「鍵」**。拿它當關框鍵的後果是**整串位移一格**：下一個字元被拿去關框，剩下的字串被 pager／列表當快捷鍵逐鍵吃掉。要關 pressanykey 一律用**空白鍵**。
- **零回應跳號：跳號到真游標「已經所在」的那一列 ⇒ 畫面零增量 ⇒ server 不送任何格子**（PTT 只送畫面差異，可重現，不是抽風）。⇒ client 端所有 `<數字>\r` 交易一律尾附 `\f`（`src/js/list_session.js` 的跳號腿、`docs/easy-reading-list.md` 不變量 7g）；任何「目標可能等於現況」的鍵（End 於底端、Home 於頂端）都屬同一類。
- `\f` 不取代 settle：全幅重繪仍拆包（OBUFSIZE 3072），settle 判「何時看」、`\f` 保證「必有得看」。
- **`redrawwin` 重繪的是 server 虛擬螢幕「現狀」，不會推進畫面狀態**——舊版跳號完成後底列本來就空，`跳號+\f` 的全幅重繪底列**仍空** ⇒ jump 落點判定必須維持 park 指紋（§4/§5），不可改等 clean-list。`\f` 的真實價值＝**零回應情境的確定性化**：timeout 探針、相對命令 miss（`鍵+\f` 保證有回應）。

## 6.1 「等一個按鍵」的三種畫面：指紋與收尾鍵（2026-09 CONFIRMED）

§6 只在 `\f` 的脈絡下提過 pressanykey。這裡把「server 停在等一個按鍵」的三種畫面
與各自的收尾鍵列全，client 端消費者是 `src/js/screen_dismiss.js`（滑鼠點空白處關框）
與 `src/js/long_push_session.js`（長推文的取消收尾），**兩者共用同一組常數**。

| 類別 | 畫面指紋（一律在**最後一列**，`vshowmsg` 固定 `move(b_lines, 0)`） | 收尾鍵 | 出處 |
|---|---|---|---|
| **pressanykey** | 整列 `▄`（`VMSG_PAUSE_PAD`）填滿、正中央 ` 請按任意鍵繼續 `（`VMSG_PAUSE`），配色 `VCLR_PAUSE`＝`ANSI_COLOR(1;37;44)` | **任一真按鍵** | `include/proto.h:657` `#define pressanykey() vmsg(NULL)`；`mbbsd/vtuikit.c:328` `vshowmsg(NULL)`；`include/vtuikit.h:39-40` |
| **vmsg 橫幅** | ` ◆ <訊息>`（`VMSG_MSG_PREFIX`）＋右靠 ` [按任意鍵繼續]`（`VMSG_MSG_FLOAT`） | **任一真按鍵** | `mbbsd/vtuikit.c:439-455`；`include/vtuikit.h:41-42` |
| **vgetstring 輸入欄** | 游標所在格白底黑字（`VCLR_INPUT_FIELD`＝`ESC[0;7m`），且該列不是從 col 0 就反白（見 §5.1） | **`Ctrl-C`** | `mbbsd/vtuikit.c:1346` `case Ctrl('C'): rt.icurr=rt.iend=0; buf[0]=0; abort=1;` ⇒ `getdata` 回 0 ⇒ 呼叫端一律當取消 |

- 前兩者的等待迴圈都是 `do { i = vkey(); } while (i == 0);`（`vtuikit.c:445-448`）
  ⇒ **任何真的按鍵**都收得掉。**但 `\f` 不算按鍵**（§6 那一條），所以一律用**空白鍵**。
- `system_key_hook`（`io.c:228-247`）**只**吃 `Ctrl-L`（與 DEBUG 版的 `Ctrl-Q`），
  `Ctrl-C` 原樣通過。
- `vans` 也是輸入欄：`vtuikit.c:405-413` `vans()` → `vgets()` → `vgetstring()`
  ⇒ ` 確定[y/N]:`、`要使用小天使匿名推文嗎？ [Y/n]:` 這類提示**游標都在反白欄裡**，
  適用第三列。它們是「整行輸入」（要 Enter 才送出），單送一個 `Y` 只會進欄位。

### 任何鍵＝同意的提問（CONFIRMED 讀碼 @ 0c331dc）

程式替使用者送的 `←`／空白在這些畫面上＝答應。全部的 `vkey()`／`vmsg()`／`vans()`／`getdata()` 逐一查過：

| 提問 | 出處 | 哪些鍵算不要 | client |
|---|---|---|---|
| 站外信 `確定要寄出嗎? (Y/N) [Y]` | `mail.c#mail_ui_send_internet`（`prints`＋`vkey`，不是輸入欄） | 只有 N／n | `promptKind` `anyKeyAgrees`：所有自動序列都不出發、返回手勢不送、不給點空白關 |
| 推文型別選單 `您覺得這篇文章 …[1]?` | `bbs.c#recommend` | 舊版沒有；`CONFIG_RATING` 是 Ctrl-C／ESC | `typeMenu`（同樣擋；只前進到內容列，還沒送出） |
| `★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]` | `pmore.c` | n／q／↑／← | 不擋：逃生的 ← 就是不要，播放也沒有副作用 |
| `按 q 放棄，或是任意鍵繼續:`（板主刪除文字） | `bbs.c` 的 `vmsg` | q | 照 vmsg 處理：後面還有「確定要刪除這些內容嗎? [y/N]」 |
| `密碼錯誤，請重試或按 n 取消交易。` | `cal.c` 的 `vmsg` | n | 照 vmsg 處理：只是再問一次密碼 |

`是否核准此申請單(Y/N/Q/Del/Skip)？[S]`（`register.c`，站務）的其他鍵是跳過，不算。
`[Y/n]`、`(Y/n)`、`(Y/N)？[Y]` 的 `vans`／`getdata` 都是輸入欄（`input`）：要 Enter 才算回答，← 只移動游標；
空答案會照做的那幾種由 `screen_dismiss.emptyAnswerCommits` 擋住 ^C。

### `Ctrl-C` 不是「安全鍵」——逐條查證

| 畫面 | 送 `Ctrl-C` 的結果 | 出處 |
|---|---|---|
| `vgetstring` 輸入欄 | 清空 ＋ abort ＝ 取消（**要的行為**） | `vtuikit.c:1346` |
| `pressanykey` / `vmsg` | 當成一個按鍵收掉（可以，但慣例用空白鍵） | `vtuikit.c:445` |
| `b_config` 的「若要進行修改請按 Ctrl-P，其它鍵直接離開。」 | `!= Ctrl('P')` ⇒ `return FULLUPDATE`＝離開 | `board.c:603-605` |
| 底列指令列（`psb.c#cmd_footer_select`：Ctrl-Z「快速切換」、新留言系統的 Q「文章資訊」；舊版是 `★快速切換:` footer） | 沒綁的鍵＝取消並丟掉；空白也是 | `menu.c#ZA_Select`、`bbs.c#view_postinfo` |
| 推文型別選單 `您覺得這篇文章 …[1]?` | `type=vkey()`，非數字 ⇒ `RECTYPE_DEFAULT`，**不是取消，會前進到內容輸入欄** | `bbs.c:3000-3004` |
| **文章列表（無 prompt）** | `read.c:950` `case Ctrl('C'):` **清空標記清單** `ClearTagList()` ⇒ **有副作用** | `mbbsd/read.c:950-955` |

⇒ 最後一列是承重點：**`Ctrl-C` 只能在「確定輸入欄開著」時送**，不可以當成「反正點空白
就送一個安全鍵」。推文型別選單那一條同時說明了「一次送不一定關得掉」——收尾要用
「重複送、每次重新分類畫面」的模型（`long_push_session._enqueueAbort`）。

### 進版畫面的完整序列（`(b)進板畫面`／進板）

```
Read()  bbs.c:4640-4657
  enter_board()
  more(<板>/notes, NA)                → pmore 畫進版畫面（與文章同形）
  if (mr != READ_NEXT) pressanykey();  ← bbs.c:4654 ★「按任意鍵繼續」那張畫面
  i_read(...)                          → 文章列表
```

**進板時這張畫面「有時候有、有時候沒有」是 by design**（CONFIRMED @ `bbs.c:23/4646/4657`）：
gate 是 `currbid != bnote_lastbid`，而 `bnote_lastbid` 是**行程內的 static cache**
（`static int bnote_lastbid = -1`，只在 `b_notes` 編輯進板畫面時 `bbs.c:4053` 重設成 -1）
⇒ **同一連線第二次進同一個板就不再顯示**，直接落在文章列表。
⇒ client 端「開板之後畫面會是什麼」**不可以假設是文章列表**：第一次進是
`pmore` 的進板畫面或「請按任意鍵繼續」，第二次進才是文章列表。
**文章列表／文章內的 `s<板>⏎` 也一樣**（upstream adc87d0）：舊版 `do_select` 在原列表裡直接
`enter_board`、不出進板畫面；新版 `select_board_to_read` 只選板、`DOQUIT` 關掉舊列表，由 `Read()`
的迴圈重新進板 ⇒ 換到「有進板畫面、又不是上一個看的板」時同樣先畫進板畫面。文章內的 `s` 不管換不換得成
都先離開 pmore（進不去 ⇒ 落回原板列表）。PTT 實跑哪一版未知 ⇒ 兩種都要吃（`aid_navigation#_boardJumpExpect`，
`ptt_src_screens/board_switch.json` 守）。看板列表平滑捲動
就踩過這個坑（守門寫成「落點是文章列表才保留緩衝」⇒ 手測時好時壞，
見 `docs/board-list-smooth-scroll.md` §4.3 別名守門）。分類看板的**群組看板**
（`BRD_GROUPBOARD`）遞迴進另一份 `choose_board` 之前也跑同一段
（`board.c:1992-1998`，gate 換成 `time4_lt(now, bupdate)`）。

動畫公告（CONFIRMED 讀碼 `pmore.c`）：`PMORE_AUTO_EXIT` 下 movie 自動播放；播放中任何鍵被
`mf_movieWaitKey` 讀掉 ⇒ STOP_MOVIE、`retval = READ_NEXT`（3196-3202）⇒ **不再 pressanykey**，直接 i_read。
互動式動畫會遮罩按鍵，但 `q`／Ctrl-C 不可遮罩（3871-3887）。自然播完 retval 0 ⇒ pressanykey。
client 端自動收掉見 `docs/board-note-skip.md`。

`(b)進板畫面` 走 `read_comms[]` 的 `{ 0, b_notes }`（`bbs.c:4601`），`b_notes` 是同一段
（`bbs.c:4061-4081`，`mr==-1` 時另印「本看板尚無進板畫面。」）。
`[i]看板資訊`（`b_config`，`board.c:326`）對非板主也是 `pressanykey(); return FULLUPDATE;`
（`board.c:598`）；`[h]說明` → `b_help`（`bbs.c:4223`）→ `show_help_table` → `PRESSANYKEY()`。

## 7. `v` 已讀設定交易（`b_mark_read_unread`，CONFIRMED）

`mbbsd/bbs.c:4223`（鍵表 flag 1）：
- 畫面：`move(b_lines-4,0); clrtobot()` → 空行＋提示行「設定已讀未讀記錄 (注意: …'~')」→ `getdata(b_lines-1, 0, "設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] ", ans, 3, LCECHO)`。
- **prompt 指紋**：底 4 列被清、b_lines-3 起提示文字、游標 park 在底列 prompt 輸入點。
- **LCECHO＝`VGET_LOWERCASE` 多字元 getdata（`stuff.c:340`），單字元後必須送 `\r` 收尾**；空輸入（直接 `\r`）＝取消（default 分支）。
- 完成後 `return FULLUPDATE` → server 自行全幅重繪＝交易天生確定性收尾，**免附 `\f`**。W 以游標文章檔名時間戳（`filename+2`）為分界；時間戳無效時 `vmsg`（按任意鍵 prompt）——client 送 `\r` 收掉再等 FULLUPDATE。
- **交易以 server 真游標為基準** ⇒ client 交易形＝`跳選取序號\r`（sync-jump，park 指紋）→ `v` → expect prompt → `u/v/w/\r`。本地導航零網路、真游標停在上次互動處——漏掉 sync-jump 腿，W 分界會是舊游標位置（v5/M4 實錯）。

## 8. MODE_SELECT（`/` 搜尋）交易進出對（CONFIRMED）

- 進入：`/` → `select_read(locmem, RS_KEYWORD)`（`mbbsd/read.c:811-813`；舊記的 `:776` 現在是 Ctrl-H 的 `RS_NEWPOST`，行號會漂、以函式名為準）→ `getdata(b_lines, 0, "搜尋標題: ", …, DOECHO)`（Enter 收尾；空字串→`READ_REDRAW` 回原列表）→ 命中 count>0：`currmode |= MODE_SELECT` ＋ `NEWDIRECT`（全幅重建搜尋清單，序號空間獨立、無置底，見 §3）；count==0：`READ_REDRAW`（回原列表全幅重繪，底列 vmsg 類訊息）。
- 已在 MODE_SELECT 再 `/`＝「增加條件」疊加篩選。
- 其他搜尋鍵（`a` 作者、`Z` 推文數…）同走 `read.c#ask_filter_predicate`，prompt 字串表見 `docs/article-search.md`。
- **輸入記憶（↑↓）是全 session 共用一份**（`vtuikit.c` `static InputHistory ih`，508 bytes、≥2 bytes 才存、只有 `VGET_NOECHO` 不存），跳號 ` 跳至第幾項: `（NUMECHO）也會存 ⇒ client 送的 `N\r` 會擠掉搜尋關鍵字。CONFIRMED；client 對策見 `docs/article-search.md`。
- **新版（SR.* 換成 `search.svc`）**：`read.c#select_read` 命中 → `NEWDIRECT`、游標落在末列；`total <= 0` → `READ_REDRAW`；序號＝結果內 1-based（獨立空間、無置底）。
- **退出：`q`／`e`／`←`**（`read.c#read_cmd_quit`）→ `board_select()` 回主 directory ＋ `NEWDIRECT` 全幅重建主列表。
  落點兩代不同：舊版 `crs_ln=refer` ＝**帳號已讀進度**（live CONFIRMED，非進 select 前位置）；新版以 `read_view_real_recno` 換回**剛才游標那篇在主目錄的序號**。
  ⇒ client 不得假設退回畫面含進板時取樣的最新序號；測試判準用「序號回到主空間（> select 清單 max）」。
- **select 清單 row0 指紋**：板名前綴由「看板」變「**系列**《板名》」——可做輔助指紋，但主要區分仍靠 client 自身交易狀態。

## 8.1 `#` AID 搜尋交易（`select_by_aid`，CONFIRMED）

`mbbsd/read.c:366-481`；入口 `i_read_key` 的 `case '#'`（`read.c:766-768`；新版 `read.c#read_common_cmds` → `read_cmd_aid`，成功仍 `move(b_lines)+clrtoeol`＋`DONOTHING` ⇒ 同頁落點底列留空、換頁則 psb 全幅重畫；置底改搜 `boardheader_t.bottom[]`，落點 `btotal + slot`，CONFIRMED）。**不走 `read_comms[]` onekey 表**（`bbs.c` 表中 35 號為 `{0,NULL}`）⇒ 一般/mail/man/digest 各模式一律生效。

- prompt：`getdata(b_lines, 0, "搜尋" AID_DISPLAYNAME ": #", aidc, 20, DOECHO)` ⇒ 底列全文 **`搜尋文章代碼(AID): #`**（`AID_DISPLAYNAME` 見 `include/common.h:151`）。尾端 `#` **印死在 prompt 裡**，非使用者輸入。
- `DOECHO`＝`VGET_DEFAULT` → `vgets`/`vgetstring`（`vtuikit.c:1150`）：**Enter 收尾**；Ctrl-C 或空字串＝取消（`move(b_lines,0); clrtoeol(); return FULLUPDATE`）。**ESC 不是取消鍵**：`vgetstring` 的離開鍵只有 `KEY_ENTER`／`Ctrl('C')`，`KEY_ESC` 非可列印 ⇒ `bell()`（2026-10 讀碼更正，舊文寫「ESC＝取消」）。buffer len 20 ⇒ 實收上限 19 bytes。
- 輸入前處理（`read.c:394-399`）：strip 前置空白與**一個** `#` ⇒ 送 `#1gIeu-3A` 與 `1gIeu-3A` 等價。`aidc2aidu()` 遇非法字元回 0。
- **成功（`read.c:477-481`）：`*pnew_ln = n+1; move(b_lines,0); clrtoeol(); return DONOTHING;`** ⇒ **只把游標移到目標序號、不重繪清單、不自動開文**。畫面指紋與「數字跳號」完全相同（底列留空）⇒ **client 直接沿用 §4 ✚ 的 park 判定**，不可等 clean-list。
- 失敗（`read.c:464-475`）：`move(21,0); clrtobot(); move(22,0)` ＋ `不合法的文章代碼(AID)，請確定輸入是正確的` / `找不到這個文章代碼(AID)，可能是文章已消失，或是你找錯看板了` ＋ `pressanykey()` ＋ `FULLUPDATE`。
- **看板與置底都沒有、但收在文摘裡（CONFIRMED @ `20604ea`）**：`select_by_aid` 把檔名首字換成 M 去 `gem_digest_find`（檔名完全相同才算），找到就 `bbs.c#enter_digest_at`：先 `vk_ungetc(KEY_ENTER)` 再進文摘目錄 ⇒ **直接打開文摘裡那一篇**，途中不畫精華區選單。那是精華區文章（不能推文／回文，← 回文摘選單）。client：`aid_navigation._enqueueAidSearch` 把「已經在文章裡」也當落地、不再送 ⏎，並自己標 `pagerFromEssence`（畫面上看不出來）。守護 `tests/unit/aid_digest_copy.test.js`。
- **看板上沒有、但已封存（@ `58cbcaa`，未對 live 驗過）**：`select_by_aid` → `bbs.c#enter_archive_at`：開那一年的封存列表、游標停在那篇，**不會**自動 ⏎。封存列表沒有綁 `s`（板名會被當成那裡的按鍵）；這樣開的文章裡按 `s<板>⏎`，新板的 `Read()` 結束後落回**原本的板**。client：`TermBuf.pagerFromArchive`（`pagerContext()` 回 `'archive'`）⇒ 換板走 ← 退回主功能表。守護 `tests/unit/aid_archive.test.js`。
- 拒絕分支：MODE_SELECT（搜尋清單中）或 RMAIL → `此狀態下無法使用搜尋文章代碼(AID)功能` ＋ `pressanykey()`。
- **`s<board>` 不會離開 MODE_SELECT**（CONFIRMED 讀碼，舊文「currmode 重來」錯）：`enter_board()`（`board.c`）只換 currboard／currdirect、不碰 currmode；新版搜尋條件住在 `read_ctx`（`sr_preds`），NEWDIRECT 後 `read_loader` 以同條件 `search_predicates_window` 篩**新板** ⇒ 落地是「系列《新板》」，可能一篇都沒有（`read_empty_renderer`「    沒有文章...」，不是 clean-list），游標停子列表尾（`sr_locmem.crs_ln = last_line`）。只有主功能表的 `s`（`ReadSelect`→新的 `i_read`，開頭 `currmode &= ~MODE_SELECT`）是乾淨的。
- **離開 MODE_SELECT＝在列表上按 ←**：`read_cmd_quit` 的 MODE_SELECT 分支 `board_select()`＋游標停同一篇的真實序號（`read_view_real_recno`）＋NEWDIRECT，不離板；MODE_DIGEST 的 ← 是 `board_digest()` 切回；完整列表的 ← 才是離板（DOQUIT）⇒ client 只在認得子列表 caption／標題時送。
- pager ← 與 `s` 取消（Ctrl-C）都回 FULLUPDATE（非 NEWDIRECT）⇒ 停回原列表、游標仍在剛讀的那篇、搜尋結果保留 ⇒ 直接 ⏎ 即重開同一篇。列表的篇數與每一列都重讀（`read_apply_mode` 的 reload＋redraw → `read_loader`），而且不算進看板；文章內 `s<同一個板>` 則是關掉列表重新 `enter_board`，`activity_nav_track(BOARD_SWITCH)` 多記一次（`docs/next-article.md`「為什麼不走 s<板>⏎」）。client：`_enqueueBackToList`（讀完接著讀）／`aid_navigation.landedOnBoardList`／`_enqueueLeaveSubList`／`reopenPicked`／`_enqueueRefreshViaList`。
- **跨模式跳轉會產生二段式畫面更新**：命中處與目前模式不符（一般↔文摘）時設 `*pdefault_ch = KEY_TAB; return DONOTHING;`——server **自己補按一個 TAB**，下一圈 `i_read_key` 用它跑 `board_digest()` 切模式 ⇒ client 會看到「prompt 消失」與「全幅切換清單」兩段。
- 文章內（pmore）按 `#`：`more.c:108-112` → `RET_SELECTAID` → `read.c:1018-1024` 先退出 pmore 回列表再開同一個 prompt，收尾強制 `FULLUPDATE`（與列表內的 `DONOTHING` 不同）。
- **死碼警告**：`mbbsd/aids.c` 的 `do_search_aid()`（支援 `AID@BOARDNAME` 跨板語法）整段包在 `#ifdef NEW_AIDS` 內，而 `NEW_AIDS` 全 repo 無任何定義 ⇒ **真正跑的只有 `read.c#select_by_aid`，不支援 `@板名`**。勿照那段實作 client。
- **只搜 currboard**：`select_by_aid` 依序找 `<currboard>/.DIR.bottom`（新版改搜 `boardheader_t.bottom[]`）、`.DIR`、`fn_mandex`，全都是**目前看板** ⇒ 跨板一定要先 `s<board>`。**置底排在最前面 ⇒ 置底文的 `#AID` 搜尋會中**（游標停在該 `★` 列）。
- **置底（★）列的落地與開文**：置底區是 `bottom_line+1..last_line` 的虛擬延伸（§3），列表上那一列**沒有序號**（印 `★` 取代編號）⇒ **client 的落地判定不可要求「游標列解析得出編號」**（`aid_navigation#aidSearchLanded`）。⏎ 開文在 server 端本來就支援（`num = crs_ln - bottom_line > 0` 時把 `direct` 換成置底目錄再 `read_post`）。
- **per-board 游標記憶（getkeep）＝「返回原看板」可行的根據（CONFIRMED）**：`i_read` 在 `NEWDIRECT`（第一次進入該目錄）呼叫 `getkeep(currdirect, …)`（`read.c:1171`），而 `getkeep`（`read.c:105`）以 board path 的 hash 查既有 entry，**命中就沿用舊的 `crs_ln`**（`read.c:128-139`）；儲存結構是不斷追加的 link block（`KEEPSLOT=10` 一塊，滿了 malloc 下一塊），**session 內永不淘汰**。`board.c:1976` 的 `getkeep(buf, head, tmp+1)` 只在 entry 不存在時才用未讀位置當預設值，不會覆寫既有的。⇒ `s<原板>` 回去時游標仍停在離開時那一列。
  - **推論（單一例外）**：同板的 `#<aid>` 跳轉會覆寫該板的 `crs_ln`，所以「靠 getkeep 回原文」在**原板 == 目標板**時不成立（client 端 `nav_history.chooseAnchor` 據此讓 board 級錨點作廢）。
- client 對照：`src/js/aid_navigation.js`（點 AID 連結的四段式交易＋返回時的反向重放）、`src/js/nav_history.js`（錨點兩級：aid / board；刻意沒有序號級）與列表好讀的貼上 passthrough（`list_session.js#onPaste`）——後者刻意**不**代按 Enter、不特判 AID，讓上述原生行為原樣呈現。

## 8.2 `Q` 文章資訊框交易（`view_postinfo`，CONFIRMED）

**唯一能問出「我現在這篇的 AID」的原語**——`#` 只能用 AID 去找文章，反向要靠這個。是 AID 返回錨點的資料來源（`aid_navigation._enqueueOriginAid`）。

- 觸發：列表 `Q`（`bbs.c:4410` onekey 表 → `view_postinfo`）；**文章內（pmore）`Q` 也可以**（`more.c:70` → `RET_DOQUERYINFO` → `bbs.c:2376`），會**先退出 pmore 回列表**再疊資訊框。無 `currstat` 閘門（與 `s`/`#` 不同）。
- 畫面：以游標列為基準疊一個 `┌─…┐`／`└─…┘` 方框（`bbs.c:3650-3690` 決定 `area_l`；游標偏下時整框上移），內容定版 `bbs.c:3697-3705`：
  `│ 文章代碼(AID): #<8碼AIDc> (<板名>) [ptt.cc] <標題截斷>`，其後可有 `│ 文章網址: https://…`（`QUERY_ARTICLE_URL`）、金錢／匿名／投票列。
  `AID_DISPLAYNAME` = `include/common.h:154`。`currboard` 為空時板名印中文「不明」。
- **本篇無合法 AID（`fn2aidu()<=0`）時只印一根 `│`**（`bbs.c:3707`）⇒ client 不可假設一定讀得到。
- **AIDc ⇄ 檔名 `M.<v1>.A.<v2>` 完全可逆、可離線算**（`mbbsd/aids.c`：`fn2aidu`/`aidu2aidc`/`aidc2aidu`/`aidu2fn`）。位元佈局、64 字表、`%03X` 等細節**內嵌在 `src/js/aid_codec.js` 的檔頭**（逐行標了 aids.c 行號），此處不重抄。看板名不在 AIDc 裡 ⇒ 短碼還原成完整網址一定得外部提供看板。
  - 因此 client 有**免費**取得「本篇 AID」的第二條路：讀本文的 `※ 文章網址: https://www.ptt.cc/bbs/<Board>/<檔名>.html` 再換算，不必按 `Q`（`aid_navigation.findLocalPostAid`）。守則與取捨見 `docs/deep-link.md`「本篇 AID 的兩條取得路徑」。
  - **同板轉錄被擋**（`bbs.c:2097`「同板不需轉錄。」）⇒ 「網址裡的看板 ≠ 目前看板」足以判定**看板間**轉錄帶進來的**原文**網址。
  - **信箱轉錄不擋**（`mail.c:2067`：`※ [本文轉錄自 <id> 信箱]` ＋ `b_suckinfile` 整封信 ＋ `addforwardsignature`）：原文可以來自同一個看板，轉錄文本身沒有網址列 ⇒ 看板守門失效，要靠列首的「※ [本文轉錄自」標頭判（`aid_parse.isCrossPostHeaderLine`）。三種標頭寫法：`bbs.c:2212`（看板 ＋ `#aid`）、`bbs.c:2195`（某隱形看板）、`mail.c:2067`（信箱）。
- **MODE_SELECT 下數值仍正確**：`view_postinfo` 讀的是 `fhdr->filename`（篩選清單的 record 帶的是真實檔名），不碰 `bbs.c:3732` 註記會亂掉的 `multi`。
- **收尾 `pressanykey()`（`bbs.c:3773`）＝ `vmsg(NULL)`（`proto.h:636`／`vtuikit.c:439-455`）吃掉正好一個鍵**，然後 `FULLUPDATE`。
  - **新留言系統（`CONFIG_RATING`）的收尾不是 pressanykey**，是底列指令列（`cmd_footer_select_cmd("文章資訊", …)`）：Q 價格列表、C 留言數列表、V 推噓明細、X 轉錄記錄、h 說明、← 離開，**不分大小寫**；其餘任何鍵取消、那個鍵丟掉 ⇒ 一樣用空白關（`screen_captions.isPostInfoFooter`）。
  - **框畫在「剛離開的文章畫面」上**（`view_postinfo` 用 `grayout()` 壓灰背景），要等 `pressanykey` 收掉後才由 `read_post` 的 `return FULLUPDATE` 重繪**列表** ⇒ 框在時 client 看到的底色仍是文章。
  - client 三條硬規則：
    ① 這個交易**不可帶 `fullRepaint`**：判定一律靠內容，多送一個 `\f` 只會讓 settle 幀的意義變模糊。
    ② **關框的鍵不可以是 `\f`**（見 §6 末條：Ctrl-L 送不到 handler，框關不掉，下一個字元會被拿去關框，剩下的板名就被 pager 當快捷鍵吃掉），也**不可以是 `←`**（外漏到列表會直接離板）。現用**空白鍵**：外漏到列表或 pager 都只是翻頁，對後續的 `s<board>` 無影響。
    ③ `pressanykey` 的回傳值有一個特例：`r == 'Q'` 會切換金錢排序模式（`bbs.c:3774-3781`）⇒ 關框鍵不可用 `Q`。

## 9. 水球/廣播指紋（T4 非請自來，CONFIRMED）

- 路徑：SIGUSR2 → `write_request` → `show_call_in` → `outmsg` ＝ `move(b_lines - msg_occupied, 0); clrtoeol(); outs(msg)`（2026-10 起在 `mbbsd/wmsg.c`，pager 改名 wmsg；之前分散在 `mbbsd.c`／`kaede.c`）。
- source 字面（`show_call_in`）：
  - 一般 `ANSI_COLOR(1;33;46) "★%s" ANSI_COLOR(37;45) " %s " ANSI_RESET`
  - PLAY_ANGEL（MSGMODE_TOANGEL）`ANSI_COLOR(1;37;46) "★%s" …`（同結構）
  - **字元是 `★`（Big5 `A1B9`）不是 `◆`**（`string_util.js#WATERBALL_SCAN_RE`）。
- **wire 上的實際 byte**（經 §0 的 pfterm 重寫）：`ESC[1;33;46m★userid` `ESC[0;1;37;45m 訊息 ESC[m`。
  第二段之所以是 `0;1;37;45` 而非 source 的 `37;45`：fg 回到預設 7 觸發 `fterm_chattr` 的 reset，
  再由 `FTCONF_WORKAROUND_BOLD` 補印 `37`。尾端的 `ESC[K` 只有新訊息比前一則**短**時才會送 ⇒ 不可當必要條件。
- **client 指紋**：無 in-flight ∧ 非使用者觸發的 settle，髒列集合 ⊆ {底列}（msg_occupied>0 時上移一列），且該列以反白 `★` 帶 `1;33;46`／`1;37;46` 色起頭。dogetch 等待中即時觸發（`io.c`），可出現在任何畫面。
- **水球之後 PTT 會等一個鍵並丟掉**（`chat.c#chat_on_msg_deliver`，CONFIRMED @ 20604ea）：`outmsg` → `can_pop_msg_ui()` 成立時 `vkey()`，什麼鍵都收、收了不用。
  編輯、聊天、閒置等模式（`can_pop_msg_ui` 列的）不等；`chat_nonmodal` 的畫面只響鈴、不蓋底列；系統廣播（`ipc.c` 的 `outmsg`）不等。
  - 等待時再來一則只換底列、不多等一個鍵。`^L` 關不掉它（`io.c#system_key_hook` 回 `KEY_INCOMPLETE`，不算一個鍵）。
  - 關掉之後底列不重畫 ⇒ ★ 還留著，**看畫面分不出還在不在等**。`outmsg` 把游標留在底列，要等列表處理完下一個鍵才放回項目上（`psb.c#psb_main` 迴圈開頭）⇒ 這段期間終端機游標不是列表的游標，要看列首的 `>`／`●`。
- **`F12`（`ESC[24~`）是「在等就被吃掉、沒在等就沒作用」的鍵**（同一版逐條讀碼）：`vtkbd.c#vtkbd_process` 解成單一的 `KEY_F12`；vkey 的三個 hook（`system_key_hook` 認 ^L／^Q／滑鼠、`chat_global_key_hook` 認 ^R、`talk_key_hook` 認 ^U）原樣放行；
  文章／信件列表（read.c）、看板列表、精華區（gem.c）、選單（menu.c）都走 `psb_main` → `cmd_dispatch_layers`，指令表沒有綁它 ⇒ 不響鈴、不重畫、不離開。`menu_on_key` 會把鍵截成 8 bit 再比快捷鍵，F12 截完是 0x0C，沒有選單項用它（別顆功能鍵要另外查）。
  輸入欄（`vtuikit.c#vgetstring_sz`）只響鈴、把游標放回欄位；pmore（`_pmore2` 的指令表）與編輯器（`edit_cmds`）沒有綁它。
  **不是到處都沒作用**：說明選單（`psb.c#cmd_show_help_layers_inner`）任何沒綁的鍵都離開、推文型別選單當成「推」前進到內容列、底列指令列（`cmd_footer_select`）會被取消 ⇒ 只在列表、選單與「反正要離開」的第一個 ← 前面用。改用 psb 之前的舊版伺服器沒有對照過。

## 10. last-read 高亮（readdoent title-match，CONFIRMED）

- 條件（`mbbsd/bbs.c` `readdoent:830`）：`strcmp(currtitle, subject_ex(ent->title)) == 0` → **同 subject 的每一列都亮**（多列同亮＝正常；實錄 20260717-224420 t=1937 兩列同紅）。
- `currtitle`：per-login 全域（`mbbsd/var.c:137` 初始空），讀完文章設 `subject(fhdr->title)`（bbs.c:2424，緊接 `brc_addlist`）；回文時也設（bbs.c:1678/1696）。跨看板都比對。
- `subject_ex`（`common/bbs/string.c:58`）：**loop** 剝 case-insensitive `Re:`/`Fw:` 前綴（各可跟一個空白）。列表顯示的標題已是剝完的。
- 顏色：`ANSI_COLOR(1;3c)`，c＝該列自身 title_type（bbs.c:735-752）：`□`=1紅、`R:`=3黃、`轉`=6青、`鎖`／`隱`=5紫、`ˇ`=2綠。範圍 mark→行尾（special=1 → 行尾才 RESET），**不含作者欄**。
- **作者欄亮色與 last-read 無關**：`isonline`（作者在線上）→ 作者名 `ANSI_COLOR(1)` 亮（bbs.c:815-823；lightbar 使用者旗標則 36 青）。
- client 對應：`src/js/list_session.js` `_lastReadTitle`／`subjectOfListRow`／`paintLastReadListRow`；不變量見 `docs/easy-reading-list.md` #16。

## 11. client parser ↔ 官方格式字串對照（CONFIRMED，最近一次全面反查 `main@908bb063`）

`src/js/` 這批「讀畫面文字反推狀態」的 parser 逐條對過 source。回歸守護在
`tests/unit/string_util.test.js`（每個 case 註明出處）、`comment_parse.test.js`、`modern_comment_parse.test.js`、
`auto_login_logic.test.js`、`auto_login_2fa.test.js`、`easy_reading_logic.test.js`。
反查方法：把 `mbbsd`/`common`/`include`/`daemon/logind` 轉成 UTF-8 副本，再把 `src/js` 字串／regex 字面裡的中文段逐一比對是否仍在 source；查無的逐條判定是「我們自己的 UI 字」或「上游刪掉、保留做相容」。

| client | 官方出處 | 契約 |
|---|---|---|
| `parseStatusRow` | `pmore.c#mf_display_footer` ＋ `more.c#common_pmore_footer_handler` | part1 `"  瀏覽 第 %1d[/%1d] 頁 (%3d%%) "`（頁碼**無位數上限**，實錄已見 540/540；upstream 3c7d9af 起實況模式（文章裡 v）把「瀏覽」印成「實況」，oldstatusbar 那句也是，兩個都吃）；part2 `" 目前顯示: 第 %02d~%02d 行"`／**`" 顯示範圍: %d~%d 欄位, %02d~%02d 行"`（`mf.xpos>0` 左右捲動）**；**part3 完全不比對**——它會整段消失（見 §13 P5），要求它會讓整列失配 → 掉出 pageState 3 → 好讀累積頁被清空。兩種**沒有行號**的變體也認（回 `rowsUnknown`，行號 null）：`override_msg`（頁內有 `ESC *s` 依讀者展開碼或移位碼時 part2 換成「▲此頁內容會依閱讀者不同…」／「▲此頁內容含移位碼…」，每次畫那頁都印）、實況切換失敗（連不上 IPC service）的「[系統連線服務異常]」與 `bpref.oldstatusbar` 的 `"  瀏覽 P.%d(%d%%)  "`；好讀在這種頁只能靠內容重疊接頁、簽章改用頁碼＋百分比（`statusSignature`）。ASCII 動畫詢問列 `PMORE_MSG_MOVIE_DETECTED` **刻意不算**狀態列（除 n／↑／←／q 外任何鍵都會開播），只在 `classifyListScreen` 當開文落地 |
| `parseListRow` | `menu.c#show_status`（舊 @ 03cdf5eb；新 @ main） | **兩種格式都要吃**，見 §11.9。舊：`%d/%d周X H:MM` ＋ `線上N人`（尾端 `(h)說明` 靠右，**不比對**）。新：`%d/%d 週X H:MM \| `（`線上N人` 在 80 欄子選單會被截掉，**不可當錨點**）。兩條都不錨 `^`，誤命中由 `setPageState` 的 row0 反白閘門吸收。**這是 `menu.c#domenu` 子選單唯一的指紋** |
| `WATERBALL_SCAN_RE` | `wmsg.c#show_call_in` | 見 §9 |
| `push_screen.classifyPushScreen`（消費者：`long_push_session.js`、`image_upload.js`、`nav_key_gate.js`（型別選單上不送返回手勢／邊緣翻頁的鍵）、`term_buf.isPromptPending`（型別選單上滑鼠點列與游標底色整幀關掉）） | `bbs.c#comment`（2026-10 前叫 `recommend`） | 見 §11.3；輸入 prompt「推 id:」**無行尾時間戳** |
| `comment_parse.COMMENT_RE` | `comments.c#FormatCommentString`＋`common/bbs/names.c#is_validuserid` | `<attr><推/噓/→><空格>ESC[33m<id>ESC[m:<msg 補到 maxlength>ESC[m<tail>`；id 長度 **2..IDLEN(12)**、首 isalpha 其餘 isalnum；`BRD_ALIGNEDCMT` 時 id 以 `%-*s` 補到 12 寬（故 `:` 前可有空格）；小天使匿名推文的 id 欄是 `<暱稱>小天使`（`angel.c`），全形字、不是合法 userid ⇒ 算樓層但標 `anonymous`，右鍵黑名單用 `isBlacklistableUserId` 擋掉；tail＝`[%15s ]MM/DD HH:MM`（`Cdate_mdHM`，IP 僅 `BRD_IPLOGRECMD`／guest）。`CONFIG_OLD_RECOMMEND`（舊式「→ id:msg推」）`config.h` 預設關、`sample/pttbbs.conf` 開著，PTT 實跑推／噓／→ ⇒ 不收（`tools/ptt-src-screens` 產畫面時也關掉） |
| `comment_parse.parseModernCommentHeader` | `service/post/storage/engine.go#RenderFullPostText`＋`pmore.c#mf_display_comment_header` | 新格式推文（post.svc），見 §11.11。與舊格式可同篇並存 |
| `comment_parse` 列表欄位 | `bbs.c#readdoent` | 見 §3 欄位表 |
| `auto_login` | **WS 實際走 `daemon/logind`**（`daemon/wsproxy/wsproxy.lua` 連 `bbs_logind_addr`）；`mbbsd.c` 登入迴圈是 telnet 舊路徑。字串在 `logind.c` 的 `*_MSG` 巨集與 `include/common.h` | prompt `請輸入代號，或以 guest 參觀，或以 new 註冊: `／`MSG_PASSWD "請輸入您的密碼: "`／`您想刪除其他重複登入的連線嗎？[Y/n] `／`您要刪除以上錯誤嘗試的記錄嗎? [Y/n] `（**都要 `\r`**）。失敗出口＝`ERR_PASSWD`（現行「密碼不對或無此帳號。…」，舊「密碼不對喔！…」，一律比前綴 `密碼不對`）、`ERR_UID "這裡沒有這個人啦！"`；舊的「只能使用安全連線」上游已移除（`b12c6bb4`），保留做相容。**2FA 兩套**：logind `請輸入兩步驟驗證碼(6位限時數字 或8位救援碼):`（2026-12-20 前 `請輸入兩階段(2FA)驗證碼(…)`，upstream `c3e9b59`；鎖定訊息同樣 `兩階段驗證失敗次數過多。`→`兩步驟驗證失敗次數過多。`，新舊都吃）／錯誤 `驗證碼錯誤！請確認後重新輸入。`，**錯一次 `ctx.retry++`，達 `LOGINATTEMPTS`(3) 就 `draw_goodbye` 斷線**；mbbsd `…(6位限時數字 或 8位救援碼):`／`驗證碼錯誤。請確定在時限前輸入完畢。`（5 次後鎖）⇒ 自動 2FA 最多送 2 個碼 |
| `easy_reading.reachedPageEnd` | `pmore.c` FOOTER1 配色 | VIEWALL `ANSI_COLOR(37;44)`＝fg7/bg4（＝看完）；VIEWNONE `33;45`；一般 `34;46` |
| `term_buf.isTextWrappedRow` | `pmore.c` `MFDISP_WRAP_INDICATOR ANSI_COLOR(0;1;37) "\\"` | 80 欄下 `maxcol = 77`（`dispw = DBCS_HEADERWIDTH(79) = 78`）⇒ indicator 落在 **col 78**（ASCII 斷行）或 **col 77**（DBCS 跨界被回退擦掉 lead byte）；顏色 fg7/bright/bg0。TRUNC 用 `>`、WNAV 用 `<`，不可混 |
| `term_buf.setPageState` | `vtuikit.h`／`edit.c`／`angel.c` | `VMSG_PAUSE " 請按任意鍵繼續 "`；`請按 空白鍵 繼續`＝`angel.c` 的新手提示（中間夾 ANSI）；編輯器底列 caption ` 編輯文章 ` ＋ 右側狀態框，三代：`%s│%c%c%c%c%3d:%3d`（舊）→ 同（新版）→ `║%s│%c%c%c%c║%3d:%3d`。判定只認 caption ＋ `(插入\|取代).*\d+:\s*\d+$`（`term_buf.js#EDITOR_STATUS_BOX_RE`），中段提示不比對 |
| `screen_captions.js` | 舊 `read.c:1234-1238`／`board.c:1285`／`edit.c:470`（@ 03cdf5eb）＋新 `read.c#i_read_caption`／`board.c#brdlist_caption`／`edit.c#edit_msg` | 最後一列**行首** token ∈ 已知 caption 集合（`vtuikit.c#vs_footer_draw_caption` 一律 `" %s "` 從 col 0 印）。消費端：`classifyListScreen`、`classifyBoardListScreen`／`boardListContextKind`、`term_view` 兩個 footer 快取、`setPageState` 編輯器、`isCursorOnInputField` 例外。見 §11.10 |
| `term_keyboard` | `common/sys/vtkbd.c`＋`include/vtkbd.h` | `ESC[A/B/C/D`→`KEY_UP+(c-'A')`；`ESC[1~`→HOME、`ESC[2~`→INS、`ESC[3~/4~/5~/6~`→`KEY_DEL+(c-'3')`＝DEL/END/PGUP/PGDN（`vtkbd.h` 註明 "must follow vt220 ordering"）。全部對上 |
| `aid_parse` | `mbbsd/aids.c#aidu2aidc` | 字母表 `0-9A-Za-z-_`（64 字），產出**恆 8 字**；反向 `aidc2aidu` 不限長度但畫面上只會出現產生端形式 |
| `symbol_table.js` | — | **不適用**：是 client 端壞 DBCS 表（畫成 `??`；撐寬規則在 `render/color_segment.js#shouldForceWidth`），與 server 邏輯無關 |

## 11.1 推文列欄位寬度與輸入上限（2026-08 CONFIRMED）

用途：判斷「這則推文是不是被輸入欄截斷」——結論是**畫面上判不出來**，故
`comment_merge.js` 不再猜續行（見 `docs/enhanced-addon.md`）。此處只留欄寬事實本身。

| 項目 | 出處 | 值 |
|---|---|---|
| 內容欄寬 `maxlength` | `bbs.c#recommend` | `78 - 3(lead) - 6(date) - 1(space) - 6(time) - strlen(myid)`；`BRD_IPLOGRECMD` 或 guest 再 `-15` |
| 行組成 | `comments.c#FormatCommentString` | `type(2) + " " + id + ":" + %-maxlength(msg) + tail`；tail＝`" MM/DD HH:MM"`，IP 板為 `"%15s MM/DD HH:MM"`（IP **右對齊 15 欄**） |
| 可輸入位元組上限 | `vtuikit.c#vgetstring` | 插入條件 `iend+1 < len` ⇒ 上限 `maxlength-1`；全形另需 `len - iend >= 3`（2 bytes + NUL） |
| 線上實測（term.ptt.cc） | 本次 debug 錄製（AI_Art／Stock／IpComment fixture） | `':'` 後多一格（§12 已知差異）⇒ 內容欄 = `[3+len(id)+2, 66)`；IP 板 = `[…, 51)`；時間戳固定 col **67..77**，全行 78 欄 |

推論（勿再重算）：`剩餘欄位數 = 66 - 內容尾欄`（IP 板 `51 - 內容尾欄`）。全形塞得下需剩 ≥3；
但**實測「作者剛好寫滿」與「被截斷」同形**（AI_Art M.1785606011 三連推第 2 則內容 50 bytes
＝ 10 字 id 的理論上限 `61-10-1`），所以此數字只能當「上界」用，不能反推作者意圖。

程式化推導（`comment_merge.commentContentCells` 回傳的 `fieldEnd`，勿寫死 66/51）：時間戳固定
11 欄寬 ⇒ `fieldEnd = ipFound ? timeStart-16 : timeStart-1`（tail 為 27／12 欄），id 長度、IP 板、
guest 都自動吃到。「寫滿」＝內容 exclusive 尾端 `>= fieldEnd-1`（`maxlength-1` 上限；容一格是因為
commentd／官方 App／bot 不走 `vgetstring`，可填滿整欄）。

**這個「寫滿」只可當必要條件，不可當判決**——上一段已證同形。唯一有在用它的是
`url_wrap.js`（跨行連結接合），那裡真正的判別力來自「斷點兩側併起來是合法 URL（TLD 允許清單）」，
寬度只負責排除「作者根本沒寫滿、只是分兩則講話」。散文續行**仍然判不出來，勿再嘗試**。

## 11.1.1 內文折行寬度與「怎麼判斷這兩列本來是同一行」（2026-08-30 CONFIRMED）

消費端：`src/js/body_wrap.js`（內文跨行連結接合）、`term_buf.isTextWrappedRow`。

| # | 事實 | 依據 |
|---|---|---|
| W1 | pmore **自己做 soft wrap，不靠終端機 auto-wrap**，而且刻意不用最後一欄：`headerw = MFDISP_DBCS_HEADERWIDTH(t_columns-1)`（無條件捨去成偶數，保證不切半個中文字）、`dispw = headerw - (t_columns - headerw < 2)`、`maxcol = dispw - 1`。**80 欄 ⇒ maxcol = 77**（內容佔 col 0..77 共 78 欄，不是 80） | `pmore.c#MFDISP_DBCS_HEADERWIDTH`、`mf_display` 開頭 |
| W2 | `t_columns` 由 `term.c#term_set_size` 用 `VALID_TERM_COLS` 夾在 `MIN_TERM_COLS`..`MAX_TERM_COLS`：舊版 80–200，upstream `4488584e`（portrait mode）放寬為 **20–200** ⇒ 只要 client 送窄欄 NAWS，寬度就可能小於 80（本專案恆送 80，見 `docs/terminal-size.md`） | `config.h`、`term.c#term_set_size` |
| W3 | 兩條放寬路徑會讓某列多吐一格：借用 indicator 那一格（`col + off <= maxcol+1`）、`PMORE_TRADITIONAL_FULLCOL`（預設開，`col + off < t_columns` 時印到底並改走 `MFDISP_NEWLINE_MOVE`，**不送 clrtoeol**）。⇒ **「這一列寫到 col 78/79」代表整行塞得下，不是折行** | `pmore.c` 的 `PMORE_TRADITIONAL_FULLCOL`、`mf_display` |
| W4 | 折行符號預設**開**（`bpref.wrapindicator = 1`，process 全域、不做 per-user 持久化）：WRAP 印 `\`、TRUNCATE 印 `>`、左右捲動列首印 `<`，位置在 col 78（DBCS 跨界被回退時 col 77），配色 fg7/bright/bg0 | `pmore.c` 的 `bpref` 初值、`MFDISP_*_INDICATOR`、`mf_display` |
| W5 | **`ESC[K` 不可當續行訊號**。pmore 自己送的 `ESC[K` 與換行都被 pfterm 的虛擬螢幕吃掉；線上的 `ESC[K` 唯一來源是 `doupdate` 的 erase 最佳化，是 **per 螢幕列**且**只有該列尾端空白是 dirty 時才送**（`derase`）。同 §9 水球那條的原理 | `pfterm.c:954-1061,1315-1329,1646-1652,2008-2019` |
| W6 | 錄到的 CR/LF 是 `fterm_rawmove_opt` 的**游標移動**（`adx && x==0` → 送 CR；`y>ft.ry && ady<FTMV_COST && adx==0` → 送 LF），不是 line terminator | `pfterm.c:2088-2153` |

**⇒ 判別「同一檔案行折成兩列」的可靠訊號只有 W4 的 indicator（要先重建成螢幕 buffer 再看 cell，
不能掃 raw stream —— pfterm 是 per-cell diff）。但反過來不成立：**沒有 indicator 也可能是斷開的**
—— 檔案裡本來就有換行時（下面的實例）當然不會有 indicator。故 `body_wrap.js` 的訊號改成
「URL 字元一路寫到 maxcol、下一列 col 0 續上」，兩種成因都涵蓋。

**實例（2026-08-30，`tests/e2e/cassettes/pttbug-body-urlwrap.json`）**：
```
08/30/2026 06:06:19 ※ 文章網址: https://www.ptt.cc/bbs/PttBug/M.1788041180.A.<CR><LF>
404.html<ESC>[K<CR><LF>
```
左列內容正好 78 欄（col 0..77 ＝ maxcol），**整份畫面 `\` 出現 0 次**（而 wrapindicator 預設開）
⇒ 這不是 pmore 折行，是**檔案裡就有換行**：`bbs.c:1523-1532` 寫的是 `log_filef(…, "※ " URL_DISPLAYNAME ": %s\n", url)`，
格式字串前面沒有時間戳、也不會在 col 78 斷開 ⇒ **PTT 端寫檔的 bug，不是版面改版，不可當新 spec**。
（`.A.` 後面沒有 `ESC[K` 只是 W5 的 dirty 最佳化，不是續行證據。）

## 11.2 登入頻率限制與擋人機制（2026-08-25，開源碼部分 CONFIRMED）

起因：整輪 live e2e 連跑兩次，測試帳號被 PTT 擋住（`tests/e2e/README.md`）。以下區分
「開源碼裡真的有的」與「PTT 私有的」，因為兩者的處置完全不同。

### 開源碼裡有的（CONFIRMED，可讀出確切數字）

**a. 登入頻率 — `daemon/utmpd/utmpserver3.c#action_frequently(uid)`**（每 uid 計數，回 0/1/2）：

| 條件 | 回傳 | 意義 |
|---|---|---|
| 距上次登入 **≤ 3 秒** | 2 | reject |
| 同一分鐘內 **> 10 次** | 2 | reject |
| 同一小時內 **> 60 次** | 2 | reject |
| 同一分鐘內 **> 3 次** | 1 | delay |
| 同一小時內 **> 20 次** | 1 | delay |
| 其餘 | 0 | 放行 |

計數器是**掛鐘分/時的桶**（跨分、跨時整批歸零），不是滑動視窗 ⇒ 剛好跨過整點的兩次爆量不會被合併計算。
整段包在 `#ifdef NOFLOODING` 內（巨集名與語意相反，別被誤導）。

**b. reject 的畫面 — `mbbsd/talk.c`（res==2）**：`outs("登入太頻繁, 為避免系統負荷過重, 請稍後再試\n")`
→ `log_usies("REJECTLOGIN")` → `sleep(30); exit(0)`。**連線等同已死、按鍵無效**，client 只能重連
（`tests/e2e/helpers/login_flow.js` 的 `throttled` 分支就是依這條做 30 秒退避重連）。
另註同檔：非真登入路徑（`!do_login`）自己 `sleep(3)`，註解直說「utmpserver usually treat 3 seconds as flooding」。

**c. 密碼錯誤次數 — `LOGINATTEMPTS = 3`**（`include/config.h`）：
`daemon/logind/logind.c#auth_fail` 與 `mbbsd/mbbsd.c` 各自數，超過就 goodbye 斷線。
這條數的是**錯誤嘗試**，與「成功登入太多次」無關，別混為一談。

**d. IP 黑名單** `~bbs/etc/banip.conf`（`common/bbs/banip.c`，支援單 IP／CIDR／range／萬用字元）
與**全站封鎖檔** `FN_BAN`（`logind.c:1457`，存在即畫 ban 畫面）。

**e. 容量閘門**（非濫用）：`regular_check()` 的 CPU 過載／人數過多／guest 名額，見 §11 的登入表。

### PTT 私有的（**不在**開源碼裡）

實錄畫面：

```
[PTT DDoS/BOT 偵測系統] 偵測到連線異常/不當連續登入行為！
帳號 xxx 已被暫時禁止登入。
[PTT DDoS/BOT 偵測系統] 帳號 xxx 有疑似不當連續登入行為所以暫停連線。
```

`3rd_script/pttbbs` 全樹查無 `DDoS`（ASCII）、也查無 Big5 的「不當連續登入」「暫停連線」
「禁止登入」⇒ 這是 PTT 站方自有的防濫用層（對照 §0：線上「系統資訊」的第 2 個 hash 就是
PTT 私有 commit，不在公開 repo）。**觸發門檻無從得知**，但**解除規則畫面自己寫了**：

```
[PTT DDoS/BOT 偵測系統] 帳號 xxx 有疑似不當連續登入行為所以暫停連線。

由於本站近日有大量廣告信皆來自於機器人自動帳號，即日起會偵測不當連線。
本系統為獨立動態偵測連線，與BBS內帳號權限無關，無法申請手動解除鎖定，
也不會告知暫停時限。

在停止使用機器人或行為不正常的App（部份App需要關閉自動登入）、
無任何登入行為之後最多12小時後會恢復。
注意在暫停期間若持續嘗試登入會被視為機器人，將無限期延長暫停時間。
```

產品端：`src/js/login_block.js` 認這兩種字樣；AutoLogin 在登入途中看到就停手、本頁不再代打（`suspend`），斷線時畫面是它（且這條連線沒到過主功能表）⇒ 斷線提示加一段封鎖規則說明、不跑連線診斷。

三條硬事實（**全部與 mbbsd 的 `action_frequently` 不同層**，別套用上表的數字去推算）：

| 事實 | 後果 |
|---|---|
| 「無任何登入行為之後最多 12 小時」 | 計時從**最後一次登入行為**重新起算；掛著自動登入的一般瀏覽也會一直重置它 |
| 「持續嘗試登入…將無限期延長」 | 這是唯一一種「再試一次」嚴格劣於「什麼都不做」的失敗模式 |
| 「無法申請手動解除鎖定」 | 沒有申訴管道，也不會告知剩餘時間 |

「部份App需要關閉自動登入」等於直接點名 client 端的自動登入功能（本專案的
`src/js/auto_login.js`、e2e 的兩條開站自動登入 spec）＝最容易被判定成機器人的行為模式。

⇒ client／測試端唯一能做的兩件事：
1. **少登入**。開源碼的數字給了下界：同一分鐘 >3 次就已經進入 delay，>10 次 reject；
   同一小時 >20 次 delay。live e2e 因此把整輪登入次數壓到 **1 次共用 session ＋ 2 條
   本質在測開站自動登入的 spec**（`tests/e2e/helpers/fixtures.js`，守護
   `tests/unit/e2e_login_budget.test.js`）。
2. **一偵測到就整輪停手**，而不是重試——重試會無限期延長封鎖。
   `tests/e2e/helpers/bot_block.js`（偵測純函式＋跨 worker 閂鎖），守護 `tests/unit/e2e_bot_block.test.js`。
   實測：封鎖期間跑整輪 live 只送出 1 次登入嘗試、8.6 秒結束。

## 11.3 推文互動序列（`bbs.c#comment`，舊名 `recommend`，CONFIRMED）

§11.1 只講**已完成**的推文列長什麼樣；這一節是「怎麼推」——長推文一鍵發送
（`src/js/long_push*.js`）與圖片上傳插入位置（`src/js/image_upload.js`）的共同依據，
兩者共用 `src/js/push_screen.js#classifyPushScreen`。消費端守護：`tests/unit/push_screen.test.js`
（每個字串一個 case）、`long_push_flow.test.js`（鍵序）。

進入點：`bbs.c` 的 `X`（`'%'` 同）；文章內按 X 走 `more.c#pager_cmd_comment` → `RET_DOCOMMENT`
→ `read_post` 的 `comment(ent, fhdr, direct); return FULLUPDATE;`。2026-10 前函式叫 `recommend`、
回傳碼叫 `RET_DORECOMMEND`，畫面序列與字串不變。新版 pager 另有 `pager_cmd_vote`（`RET_DOVOTE`，
for 新格式「評分」），`read_post` 目前**沒有**處理它 ⇒ 還沒有作用。
`needitem=1` ⇒ 游標必須在文章列上；`recommend()` **不移動游標**，所以列表與文章按 X
推的是同一篇。

| 步 | server（底列＝`b_lines`，提示畫在 `b_lines-1`） | client 送什麼 |
|---|---|---|
| 0 | 擋人 `vmsg`/`vmsgf`：`" ◆ "`＋訊息，右靠 `" [按任意鍵繼續]"`（`vtuikit.h` `VMSG_MSG_PREFIX`／`VMSG_MSG_FLOAT`） | **任一真按鍵**（`vmsg` 是 `do{i=vkey();}while(i==0)`；`\f` 被 `io.c#system_key_hook` 吃掉，同 §6 的 pressanykey 坑） |
| 1a | 型別選單 `您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? `；`BRD_NOBOO` 板**不印 `2.`**，`3.` 仍是 3 | **單一 byte** `1`/`2`/`3`。`type = vkey()` ⇒ **不可帶 `\r`**（`\r` 會被下一個 `getdata` 當 Enter 吃掉 → 空內容 → 整則靜默取消）。非數字一律 `RECTYPE_DEFAULT`＝推 |
| 1b | `作者本人, 使用 → 加註方式`（`is_file_owner`） | 不送鍵，直接進步驟 3 |
| 1c | `時間太近, 使用 → 加註方式`（`now - lastrecommend < 90`，**寫死 90 秒**；`lastrecommend` 是 `recommend()` 的 `static`＝整個 mbbsd session 共用，跨看板跨文章，只在推文**成功**後更新） | 同上 |
| 2 | 選配警告橫幅（匿名／外站轉信板、`/`搜尋等特殊列表模式），佔 `b_lines-1`/`-2` | 不需輸入 |
| 2.5 | `要使用小天使匿名推文嗎？ [Y/n]: `（`HAS_ANGEL && PERM_ANGEL && BRD_ANGELANONYMOUS`，`vans`→`vgets`） | `n\r`。**空 Enter ＝ 匿名 YES** |
| 3 | 內容輸入列 `<型別符> <id>:` ＋ `maxlength` 格反白欄（§11.1） | Big5 內容 ＋ `\r`；**空字串＝取消整則**（`if (!getdata(...)) return FULLUPDATE;`） |
| 4 | 確認列 …` 確定[y/N]:`（"確定"前的空格是格式的一部分） | `y\r`。`sizeof(ans)==2` ⇒ 只吃一個字元，原始碼的 `:w`／`zz` 分支**打不進去**（死碼） |
| 5 | 寫檔 → `return FULLUPDATE` | — |

**所有擋人判斷都在步驟 3 的 `getdata` 之前完成**（`bbs.c#comment`：`BRD_NORECOMMEND`／
`CheckPostPerm2`／guest／`BN_ONLY_OP_CAN_ADD_COMMENT`／已刪除文／`get_board_restriction_reason`／
`BRD_NOFASTRECMD`／同分鐘 >60 則／檔案過大；舊版另有 `check_cooldown`），一律 `vmsg` ＋
`return FULLUPDATE` ⇒ **送一個 X 就問得到「這篇推不推得了」**，而且答案是 PTT 自己的字。
兩個讓「白按一次」成立的事實：`lastrecommend = now` 只在**成功寫檔後**才更新
（`bbs.c:3144`），`check_cooldown()` 唯讀（`bbs.c:4344`）⇒ 按了 X 再 Ctrl-C 取消，
不會害下一次被降級成 → 或被冷卻擋下。唯一的足跡是 `recommend_in_minute++`
（`bbs.c:2909`，在檢查之前遞增，上限 60/分鐘）。
消費端：`src/js/long_push_session.js#startPreflight`，設計見 `docs/long-push.md`
「探路（preflight）」。

**1a / 1b / 1c 是 `if / else if / else` 互斥**：client 必須讀畫面才知道要不要送型別鍵。
在 1b/1c 送 `1` ⇒ 那個 1 直接變成推文內容。**第 2 則起 90 秒內一定走 1c**（板主
`MODE_BOARD` 除外），這是連續推文最容易炸的地方。

冷卻與擋人訊息全集（都是步驟 0 的 ◆ 橫幅）：

| 訊息 | 出處／條件 | 等得到嗎 |
|---|---|---|
| `本板禁止快速連續推文，請再等 %d 秒` | `BRD_NOFASTRECMD`，`bp->fastrecommend_pause` 板主可設 5–240s | ✅ 秒數在訊息裡 |
| `本文已過長, 禁止快速連續推文, 請再等 %d 秒` | 文章 >100KiB，**固定 10 秒** | ✅ |
| `冷靜一下吧！ (限制 %d 分 %d 秒)` | 舊 `check_cooldown`，`BRD_COOLDOWN`（上游 `92228430` 2026-09-25 移除，保留相容） | ✅ |
| `對不起，您的文章或推文間隔太近囉！ (限制 %d 分 %d 秒)` | 舊 `check_cooldown`，`REJECT_FLOOD_POST`（同上，已移除） | ✅ |
| `對不起，您被設退文！ (限制 %d 分 %d 秒)` | 舊 `posttimesof(usernum)==0xf`（同上，已移除） | ❌ 懲罰狀態，等完照樣擋 |
| `系統禁止短時間內大量推文` | 同一「分鐘桶」>**60** 則 | ❌ 無秒數 |
| `抱歉, 禁止推薦` | `BRD_NORECOMMEND`／檔名首字 `L`／`FILE_MARKED&&FILE_SOLVED` | ❌ |
| `無法推文: %s` | `!CheckPostPerm2()` 或 guest；`%s` 全集見 `cache.c#postperm_msg`（含水桶的 `使用者不可發言(尚有%d天)`） | ❌ |
| `本板推文限定管理人員使用。` | `BN_ONLY_OP_CAN_ADD_COMMENT`（`#ifdef`） | ❌ |
| `本文已刪除` | `SAFE_ARTICLE_DELETE` | ❌ |
| `未達看板發文限制: %s` | `get_board_restriction_reason`（登入次數／退文篇數） | ❌ |
| `檔案太大, 無法繼續推文, 請另撰文發表` | 文章 >5MiB | ❌ |
| `錯誤: 資料庫連線異常，無法寫入。請稍候再試。` | `USE_COMMENTD` 寫入階段 | ❌ |

其他事實：連署板（`BRD_VOTEBOARD`／`FILE_VOTE`）的 X 轉去 `do_voteboardreply()`＝**完全不同的
UI**，不在推文流程內。`MAX_RECOMMENDS(100)` 只影響列表上的計數顯示（`爆`／`X%d`），不擋推文。
上游**沒有**「是否要繼續推文」之類的續推詢問。

- **CONFIRMED**：`read_post` 對 pmore 的 `RET_DOCOMMENT` 是
  `comment(ent, fhdr, direct); return FULLUPDATE;`⇒ **推完必定離開 pager
  回到文章列表**。第 1 則的 `fhdr` 是進文章那一刻 `i_read_key` 傳進來的快取，必定推對；**第 2 則
  起的 X 是在列表按的**，`i_read_key` 現場取 `&headers[crs_ln - top_ln]`（`read.c:1007`）。
- **CONFIRMED：列表游標沒有文章身分綁定。** `crs_ln` 是 `.DIR` 的 1-based record index
  （`include/pttstruct.h#keeploc_t`），`cursor_pos()` 只做上下界 clamp（`read.c:171`）。
  `i_read` 的 `PARTUPDATE` 在 `getbtotal()` 變動時只是 `recbase = -1` 重讀 headers，
  **`crs_ln` 原地不動**（`read.c:1198-1221`），唯一修正是 `crs_ln > last_line` 夾到最後一列
  （`fixkeep` 只有自己 `del_range` 時才呼叫，別人刪文不會修）。所以：
  - 一般刪文 `delete_record2`（`common/sys/record.c:157`）把後面每一筆往前搬 ⇒ 游標滑到下一篇；
    熱門板的 safe delete 是**原地覆蓋**（`substitute_fileheader`）⇒ index 不變。
  - 置底文放在 `.DIR.bottom`，在畫面上是 index `bottom_line+1..last_line` 的虛擬延伸
    （`read.c#get_records_and_bottom`）⇒ 有人發新文 `bottom_line` +1，置底區整批位移。
  - 新文章一律 append 在 `.DIR` **尾端**（`record.c#append_record`）。
  ⇒ **「同編號」不等於「同一篇」**。列表畫面上又**沒有**印檔名或 AID（`bbs.c#readdoent` 只印
  編號/型別/推文數/日期(M/DD)/作者(≤12)/截斷標題），所以 client 想確定游標指哪一篇只有兩條路：
  `Q`＝`view_postinfo` 讀 AID（`bbs.c:3748`），或 `#<AIDc>⏎`＝`select_by_aid` 主動設游標
  （`read.c:366`；**置底文也搜得到**，`.DIR.bottom` 排在搜尋順序第一位，見 §8.1）。
  消費端與決策表見 `docs/long-push.md`「游標錨定」＋`src/js/long_push_anchor.js`。
- 順帶：`do_add_recommend` 自己留了 race 自白（`bbs.c:2721`）——推文內容 append 到記憶體裡的
  **舊檔名**，`.DIR` 計數卻用 `ent` 行號寫，「推的時候前文被刪 → 加到後文的推文數」。
- CONFIRMED：推文輸入欄是 `ESC[30;47m` 反白，**欄寬＝`maxlength`**。實錄同一帳號（id 10 字）
  IP 板 36 格、非 IP 板 51 格，差 15＝IP 欄，`欄寬-1` 與 §11.1 公式逐位吻合。
  ⇒ 長推文**以數反白格為準**（`term_buf.inputFieldWidth`
  → `long_push.js#pushMaxBytes({fieldWidth})`），§11.1 公式＋推文列 IP 推論降為量不到時的退路。
  確認列（`確定[y/N]:`）的線上 bytes 只有 `ESC[28;53H確定[y/N]:` ＋ 2 格欄（t=10064）——pfterm 只送差異，
  內容欄沿用輸入列那一幀；不必也不要再從確認列量。

## 11.4 游標標示：`cursor_show()` 的兩套 flag（2026-08-26 全部 CONFIRMED @ `mbbsd/stuff.c`）

**別把「圓點」與「光棒」混為一談**——它們是**兩個獨立的 user flag**，官方中文名在
`[U] 個人設定 → 個人化設定`（`mbbsd/user.c#Customize`，字串在 `user.c:477-486`）：

| 官方中文（現行） | flag（`include/uflags.h`） | 做的事 |
|---|---|---|
| `使用舊式實心圓游標●` | `UF_CURSOR_LEGACY` `0x04000000` | **只換符號** `STR_CURSOR`(`>`) → `STR_CURSOR2`(`●`)。本身沒有任何整列高亮 |
| `使用光棒式游標` | `UF_CURSOR_STANDOUT` `0x01000000` | `grayout(row,row+1,GRAYOUT_STANDOUT)` ＝整列**有底色**（前景/背景反轉） |

現行 `cursor_show()`（`mbbsd/stuff.c:211-227`）：

```c
void cursor_show(int row, int column) {
    move(row, column);
    if (!HasUserFlag(UF_CURSOR_LEGACY)) { outs(STR_CURSOR);  move(row, column);     }
    else                                { outs(STR_CURSOR2); move(row, column + 1); }
    if (HasUserFlag(UF_CURSOR_STANDOUT)) grayout(row, row+1, GRAYOUT_STANDOUT);
}
```
`STR_CURSOR2 = "●"`（Big5 `0xA1 0xB4`，佔兩格；`STR_UNCUR2` 是兩個空白）。
呼叫點：`menu.c:615`、`psb.c:47`（Favorite／看板清單）、`read.c:176,187`、`stuff.c#cursor_key`。

### `grayout` 的四個 level（`mbbsd/pfterm.c:2281-2345`）

```c
case GRAYOUT_COLORBOLD:  grayout_shift(y, end, 1, FTATTR_BOLD, FTATTR_BLINK);   // 提亮一階
case GRAYOUT_COLORNORM:  grayout_shift(y, end, 0, FTATTR_BOLD, FTATTR_BLINK);   // 還原
case GRAYOUT_STANDOUT:   grayout_apply(y, end, FTATTR_BLINK, 0); ft.standout=1; // 反轉
case GRAYOUT_STANDEND:   grayout_apply(y, end, 0, FTATTR_BLINK); ft.standout=0;
```
`STANDOUT` 是「借 BLINK 位元」再由 `fterm_chattr()`（`pfterm.c:1786-1794`）在
`ft.standout` 時把 `FTATTR_BLINK` 重新解讀成 `FTATTR_REVERSE` ⇒ **有底色**。
`COLORBOLD` 走的是 `FTATTR_BOLD`（`ESC[1m`）⇒ 前景提亮一階、**背景不變**。

「無底色整列提亮」（2013 年的實驗性光棒選單 `e18a7182`）已於 `814adde3`移除，現行無對應選項；
官方詞彙裡的「光棒」自 `33290148`起專指**有底色**那個。`●` 由 `640a074f` 以 `UF_CURSOR_LEGACY` 復活。

### 對本 client 的意義

server 送的是編碼後的 ANSI，client 看不到 flag，只看得到結果。本專案把這兩種樣式做成
自己的 pref（`cursorRowBrighten` / `cursorRowBackground`，見 `docs/mouse.md`）：

- 「提亮一階」在本專案是既有的色彩模型：`TermChar.getFg()` ＝ `bright ? fg+8 : fg`，
  與 `ESC[1m` 同語意 ⇒ CSS 只要把 `q0..q7` 換成 `q8..q15` 的色值（`css/color.css`
  的 `.cursorBrighten`）。**不可以用 `font-weight`**（等寬格線會整列位移）。
- 已經是 `q8..q15` 的字沒有更亮的一階可去（原始碼是再疊 `FTATTR_BLINK`），本專案改用
  整列 `text-shadow` 微發光，不採用閃爍。
- 游標**符號**（`>` / `●`）是 PTT 帳號端設定，client 不偽造 server 沒送的字元。

## 11.5 `v` 已讀設定交易（`bbs.c#b_mark_read_unread`，2026-09-02 CONFIRMED）

看板列表右鍵選單「前已讀後未讀」（`src/js/list_session.js#markReadUnreadBefore`）的依據。
消費端守護：`tests/unit/list_mark_read.test.js`、`tests/e2e/offline/list_mark_read.offline.spec.js`。
「設為全部已讀」（`src/js/mark_all_read.js`，右鍵選單／手機「更多」）走同一個 prompt 的 `v` 分支：
`v` → 等 prompt → `v⏎` ⇒ `brc_toggle_all_read(currbid, 1)`。該分支**不看** `fhdr`，游標在哪一篇都一樣
（仍需有一篇可當 needitem），所以不送游標同步以外的跳號；沒有拒絕路徑（不像 `w` 的 `vmsg`）。
兩者在列表好讀時都是凍結交易、step 3 的 FULLUPDATE 落地即回好讀（`docs/easy-reading-list.md`「落地即回好讀」）：
step 2 的判定＝prompt 消失（打字回顯那一幀 prompt 還在）**或**出現 `vmsg` 拒絕句（`vmsg` 畫在底列，prompt 那一列還留著）。
守護 `tests/unit/mark_all_read.test.js`。

**看板列表的 `v` 是另一個指令**（`board.c#board_cmd_mark_read`，`boardlist_cmds` 的 `'v'`／`'V'`）：
沒有 prompt，直接對**游標所在那一個看板** `brc_toggle_all_read(bid, 1)`（`V`＝設為未讀），回來整頁重畫；
`bid < 0`（最愛的目錄／分隔線）或沒權限時什麼都不做。⇒ 右鍵／長按「<板名> 設為已讀」
（`src/js/board_mark_read.js`）必須先把真游標搬到那一列：平滑捲動接管中走 session 的凍結交易
（與鍵盤按 `v` 同一條，`board_list_session.markBoardRead`）；原生走「`<編號>⏎` → 落地確認游標停在
**同一個板名** → 才送 `v`」，認不出就停手。所以它放在那一列的選單，不放手機「更多」。
守護 `tests/unit/board_mark_read.test.js`、`board_list_session.test.js`、`parse_failure_degrade.test.js`、
`tests/e2e/offline/board_list.offline.spec.js`。

進入點 `read_comms[]`：`{1, b_mark_read_unread} // 'v'`（`bbs.c:4621`）。`onekey` flag **1**
＝ needitem ⇒ 需要有效 `fhdr`，也就是**游標所在那一篇**；函式本身不移動游標。

| 步 | server 畫面 | client 送什麼 |
|---|---|---|
| 0 | 列表畫面。**游標必須先在目標列上** | `<num>` + `⏎`（序號跳轉，本專案的 `native-sync-jump`；jump 腿一律附 `\f`，見 §6） |
| 1 | `move(b_lines-4,0); clrtobot();` → `"\n設定已讀未讀記錄 (注意: 文章設為已讀後不會再出現修改記號 '~')\n"` → `getdata(b_lines-1, 0, "設定所有文章 (U)未讀 (V)已讀 (W)前已讀後未讀 (Q)取消？[Q] ", ans, 3, LCECHO)` | `v` |
| 2 | `getdata` → `vgets`（**整行輸入**，LCECHO＝`VGET_LOWERCASE` 自動轉小寫，`stuff.c:309/346`） | `w` + `⏎`（**單送 `w` 不會動**） |
| 3 | 回 `FULLUPDATE` ⇒ 整個列表重畫（已讀標記欄變了）；`w` 分支時間戳無效時先 `vmsg("請改用其它文章設定當參考點")`＝等按任意鍵 | 無 |

- **prompt 畫在 `b_lines-1`**，`b_lines = t_lines - 1`（`term.c:66`）⇒ 24 列終端時 prompt 在
  **row 22，不是底列 row 23**（`clrtobot` 從 row 19 起清空，說明文字落在 row 20）。
  判「prompt 出現了沒」必須掃整個畫面，只看底列會永遠判否。
- ⚠ **`v` 沒成功進 prompt 時，後續按鍵會落回列表按鍵**：`w` ＝ `b_call_in`（呼叫器，
  對該列作者送出，**有副作用**，`bbs.c:4622` / 實作 `bbs.c:1748`）、`⏎` ＝ 開文。所以
  step1→step2 之間**必須**有「prompt 真的出現」的內容判定，不可一次送 `vw\r`。
- `w` 分支語意（`bbs.c:4325-4333` → `brc.c:529` `brc_toggle_read` → `brc_trunc`）：
  拿該篇檔名時間戳 `curr` 覆蓋整份 brc 記錄成單一筆 `{create: curr, modified: curr}`；
  之後 `brc_unread_time` 判 `ftime > create` 為未讀、`ftime == create` 為已讀
  ⇒ **該篇（含）以前已讀、以後未讀**，且**不可回復**（原本的逐篇記錄整份被截斷）。
- guest（`cuser.userlevel == 0`）brc 不落地（`brc.c:542`）⇒ 流程照跑但看不到效果，
  拿 guest 驗證會誤判成 bug。
- 置底文沒有序號，step 0 無從跳起 ⇒ client 端直接不提供（`markReadTargetAtRow` 回 null）。

## 12. 版本與未知

- 以 §0 的 `build_origin` 讀碼；PTT 實跑的是私有 commit，差異不可見。`#ifdef`（COLORIZED_SAFEDEL、COLORDATE 等）影響著色不影響行列結構。
- unknown：ws.ptt.cc 的 WS proxy 是否保留 server write 邊界（`daemon/wsproxy/wsproxy.lua` 是 nginx lua，實際部署設定不在 repo）。
- unknown：私有 commit 與 upstream 的實際差異。已知線索——水球第二段顏色（§9）推得線上應為 `ANSI_COLOR(1;37;45)`，upstream 字面是 `ANSI_COLOR(37;45)`；推文列 `:` 與內容間的一格空白 upstream 字面（`":%-*s"`）沒有、實錄有 ⇒ client 兩種都收。
- unknown：新格式推文（§11.11）、新版底列指令列（§11.10）、`read_cmd_num` 當場重畫底列（§4）在 PTT1／PTT2 的上線時間。
- 大字型 term（rows≠24）：`p_lines`/`b_lines` 相對式全部成立，但 client 端規則需寫成 rows-relative；未實測。

## 13. pmore 分頁不變量（文章好讀模式的確定性依據，2026-08 全部 CONFIRMED @ efc21a30）

用途：把「文章好讀模式」的翻頁／累積從逐幀啟發式（內容比對＋比對率 guard＋sticky 旗標）
換成 request/response 交易。client 對應 `src/js/easy_reading.js`、`term_view.accumulatePageLines`、
`comment_parse.classifyPageTransition`；守護見該段末的測試清單。

| # | 不變量 | 出處 |
|---|---|---|
| P1 | PageDown ＝ `mf_forward(mf.dispedlines - 1)` ⇒ **下一頁 `S' == 上一頁 E`**；末頁被 `maxdisps` 夾住則 `S' < E`。**`S' > E` 在單次 PageDown 下不可能** | `pmore.c#PMORE_UINAV_FORWARDPAGE`(2234)、`mf_forward`(1026)、`mf_determinemaxdisps` |
| P2 | footer part2 的 `第 S~E 行` 是**檔案行號**；`dispedlines` 只在 `!wrapping && dispe < end` 遞增 ⇒ 不含 wrap 續列、不含 EOF 後空列 ⇒ **顯示列數 ≥ (E-S+1)** | `mf_display`(1476)、`mf_display_footer` |
| P3 | `progress = (dispe-start)*100/len` 且 `len == end-start`（`mf_postattach`）⇒ **`progress==100` ⟺ `mf_viewedAll()`（整數除法剛好等價）**；已 viewedAll 時 PageDown 直接 `return`，**PTT 零回應** | `mf_display_footer`(2046)、`mf_viewedAll`(1081)、`PMORE_UINAV_FORWARDPAGE`(2245) |
| P4 | client 尚有按鍵在途 → `refresh()` 直接 return **不畫** ⇒ **兩個 PageDown 同時在途＝中間那頁的畫面永遠不會送出來（內容永久掉）** | `pfterm.c#refresh`(798)；§2 |
| P5 | footer part3 **會整段不印**，兩層來源：`mf_display_footer` 印完 part2 後 `if (avail <= 0) return;`（連 footer_handler 都不呼叫）；`common_pmore_footer_handler` 最後 `else while (width-- > w) outc(' ');`（連 VERYSHORT 都塞不下）。觸發條件＝part1+part2 太寬（多位數頁碼／六位數行號／xpos 的「顯示範圍」分支） | `pmore.c#mf_display_footer`、`more.c`(461) |
| P6 | 每次回應結尾游標 park 在 `(rows-1, cols-1)`；footer 是 **per-cell patch**（實錄 `ESC[24;11H3 ESC[24;37H44~66 ESC[24;80H`）⇒ **半畫幀的 footer 是上一頁的舊值**，游標也還沒 park | `pfterm.c#fterm_rawcursor`(2144)、`tests/e2e/cassettes/stock-end.json` step2 |
| P7 | **goto-line 是確定性的絕對定位**：`:` → `pageMode = (ch != ':') == 0` → `getdata_buf(b_lines-1, 0, PMORE_MSG_GOTO_LINE「跳至此行: 」, buf, 8, DOECHO)` → `i = atoi(buf)` → `if (i-- > 0) mf_goto(i)` → `mf.disps = mf.start; mf.lineno = 0; mf_forward(N-1)` ⇒ 送 `:N\r` 後 **footer 的 `S` 恰為 N**（超過末頁被 `maxdisps` 夾住只會更小）。`;` 與 `1`-`9` 走**頁**模式。輸入緩衝 **8 bytes**。prompt 畫在**倒數第二列**（b_lines-1），**底列的 footer 留著、照樣匹配**；那一幀游標停在輸入欄、不在右下角，所以靠游標 park 判斷「完整幀」才擋得住它（`/` 搜尋的「[搜尋]關鍵字:」同列同理；upstream 原始碼產的畫面守在 `ptt_src_screens.test.js` 的 `article_prompts`） | `pmore.c` goto 區塊（`case '1'..'9'/';'/':'`）、`mf_goto`(1067)、`PMORE_MSG_GOTO_LINE`(147) |
| P8 | **畫面沒變就零「畫面回應」**：`refresh` 走 `doupdate` 逐 cell diff，結尾 `fterm_rawcursor` → `fterm_rawmove_opt`（已在該位置則不輸出）⇒ **已在第 1 行時再送 Home（`mf_goTop`）可能完全沒有回應**。任何以 Home 當 request/response 交易的路徑都要先確認 `S > 1`。**2026-09 修訂：不再是「零 bytes」** —— DEC 2026 同步輸出讓每個 `doupdate()` 都吐一對 `ESC[?2026h/l`（連 `!ft.dirty` 早退路徑也吐，見 §1.1）⇒ 線上固定 16 bytes。但那兩條序列在 client 端不寫任何一格、不動游標 ⇒ **不 re-arm settle timer**，所以所有建立在這條上的 client 推論（「零回應只能等 timeout」⇒ `fullRepaint: true` 附 `\f`）**結論不變**。判準要改用「有沒有 settle」而不是「有沒有 byte」 | `pfterm.c#doupdate`／`fterm_rawmove_opt`、`mf_goTop`(1046)；§1.1 |
| P9 | **goto／搜尋不受 P1 約束，可往回**：`:N`／`;N`／`1`-`9` 走 `mf_goto`（P7），`/`／`n`／`N` 走 `mf_search`：起點是**PTT 端目前頁**（`mf_forward(1)` 後往下找，`N` 往上），找到則 `disps` 停在命中那行、畫面上所有命中處加 `ANSI_REVERSE`；**找不到則 `disps = maxdisps`（跳到末頁）** | `pmore.c#mf_search`(1125)、`pmore_cmd_search`(2549)、`mf_display` 的 `sr.search_str` 分支(1835) |
| P10 | **PgUp ＝ `mf_backward(MFNAV_PAGE = t_lines-2)`，以檔案行計** ⇒ 無 wrap 時新頁 `E' == S`（重疊一行，P1 的鏡像）。**wrap 模式（`bpref` 預設 `MFDISP_WRAP_WRAP`）下 `E'` 可能 `< S`**：往回退 22 個檔案行，畫 23 個顯示列時續列佔掉名額。`E` ＝ `lineno + dispedlines`，而 `dispedlines` 在一行**開始**顯示時就 +1 ⇒ 畫面最後一列可能只畫了第 `E` 行的前半段 ⇒ 「`E' == S-1` 相鄰」**不算接得上**。第 1 行按 PgUp：`PMORE_AUTONEXT_ON_PAGEFLIP`（→ `READ_PREV` 開上一篇）**只在 `M3_USE_PMORE` 區塊定義，PTT 沒有** ⇒ `mf_backward` 原地不動 ⇒ P8 **零回應**（會跳上一篇的是 `Ctrl-H`／`↑` 的 `pmore_cmd_bksp`／`pmore_cmd_up`） | `pmore.c#pmore_cmd_pgup`(2419)、`mf_backward`(1033)、`MFNAV_PAGE`(510)、`bpref`(567)、`mf_display` 的 `dispedlines++`(1590)、footer(2229-2235)、AUTONEXT 定義(106/268，後者在 245–297 的 `#ifdef M3_USE_PMORE` 內) |
| P11 | **End ＝ `mf_goBottom`（`disps = maxdisps`），線上只有一幀**，但因 `PMORE_ACCURATE_WRAPEND`，`maxdisps` 只延長 `wraplines` ⇒ **落地頁可能 <100%**，要再 PageDown 才到底。`$`／`G` 同一個 handler | `pmore.c#pmore_cmd_end`(2500)、`mf_display` 的 maxdisps 延長(2083-2108) |

client 端推論（改這段 code 前先讀）：

1. **翻頁＝單一 in-flight 交易**（P4）。ack ＝頁面簽章（`S~E`）改變；在看到新簽章前一律不得再送。
   快路徑（`_onViewUpdated`）與 settle 路徑（`_onScreenSettled`）**必須共用同一個 gate**
   （`nextPageDownDecision`）。舊版只有 settle 有去重，快路徑記下簽章卻不檢查 → 同頁重複送 → 掉頁。
2. **累積只在完整回應幀**（P6）：`cur_y === rows-1 && cur_x === cols-1`。半畫幀只重畫不累積，
   否則舊 footer 的行號會寫進 `_accEndRow`，之後整條去重都建在錯的基準上。
3. **到底判定用 `pagePercent === 100`**（P3），不是 footer 首格顏色——per-cell dirty 更新下，
   單一格的顏色比讀百分比脆弱（顏色僅留作 fallback）。
4. **掉頁可判定**（P1）：`statusStart > accEndRow + 1` ⇒ 中間整頁沒收到。自癒優先用
   **goto-line 精準跳回**（P7）：送 `:` + `_accEndRow` + `\r`，落地幀的 `S == accEndRow`
   ＝ P1 正常翻頁的形狀，走既有 continuation/append 路徑、已累積的內容一列都不用丟。
   Home 從頭重讀降為最後手段（超長文重讀整篇就是使用者回報的「讀到一半跳回第一頁」）。
   **goto prompt 期間底部列不匹配 footer**（P7）⇒ 那一幀的 `pageState` 可能不是 3，而
   `term_view.redraw` 每幀都寫 `prevPageState` ⇒ 落地幀會命中 `prevPageState !== 3 → rebuild`
   **從中段重建累積頁**。必須用 `buf.easyReadingHealInFlight` 顯式封住 rebuild 與 settle teardown。
4b. **retry 的時間基準是「自己送鍵後多久」，不是「畫面靜止」**（P4 的另一面）：settle 計時器
   由**送鍵之前**抵達的畫面 arm，長文 render 慢時 callback 會落到送鍵之後 ⇒ 誤判掉包 →
   補送 → P4 → 真的掉一頁。而且 `_armSettleTimer` 只由伺服器活動 re-arm ⇒ 真掉鍵時**不會再有
   settle**，所以 grace 必須配一個 client 自己的 watchdog，不能只靠 settle。
4c. **往回跳（P9）不是翻頁**：落地頁 `E' < accEndRow` ⇒ `classifyPageTransition` 回 `backward`（**含 `S'==1`**，
   跳回第一頁也是 seek 不是新文章；真正換文章由 rebuild 條件先接住）→ `decideAccumulateBranch` 回
   `seekBack`：累積頁、`_accEndRow` 一格都不動，再以 goto-line `:_accEndRow` 把 PTT 指標一次拉回尾端
   （與 4. 的自癒同形）。舊版走 append 把 `_accEndRow` 設成落地頁的 E（倒退）⇒ 之後每次 PageDown
   都把已累積的內容重複接到尾巴。**原生搜尋在好讀下因此不可用**：好讀早就把 PTT 指標翻到文末，
   `/` 的起點與使用者看的位置無關 ⇒ 好讀文章的搜尋改交給瀏覽器（`docs/easy-reading.md`）。
4d. **反向讀取（好讀讀取中按 End）**＝End（P11）→ 往下補到 100% → PgUp 逐頁往上（P10），
   新頁插在已讀 head 與文末 tail 之間。同一套單一 in-flight 交易；`S==1` 絕不送 PgUp（P10 零回應）；
   wrap 缺口（`E' < S_t`）以 goto（P7）重新對準；接合後再送一次 End 把指標停回文末（4c 的
   seekBack realign 與 functionMode resume 都假設指標在文末）。見 `docs/easy-reading.md`「反向讀取」。
5. **parser 不可要求 part3**（P5）。
6. **強制重繪一律走 `term_buf.notify()`**，不可直接 `view.redraw()`：`updateCharAttr()` 只在
   notify 裡跑，它是 Big5 lead byte 標上 `isLeadByte` 的地方。settle 可能落在「bytes 已到、
   30ms notify 計時器還沒跑」之間，此時直接 redraw 會把未轉碼的列 clone 進 `pageLines`，
   `rowToText` 得到原始 Big5（`¡°` 而非 `※`）→ 下一頁比對不上 → 重疊算成 0 → 重疊列被貼兩次。

守護：`tests/unit/string_util.test.js`（P5 的三種無 part3 形狀）、`comment_parse.test.js`
（`classifyPageTransition` 四種轉移、`decideAccumulateBranch` 的 complete/gap/seekBack、`locateScreenInPage`）、
`easy_reading_seek_back.test.js`（P9：真 `accumulatePageLines` 逐幀餵往回跳、realign、resume 捲動）、
`easy_reading_logic.test.js`（`nextPageDownDecision` 的 grace 決策表、watchdog、快路徑去重、
goto 自癒與有界升級、補畫走 notify）、
`replay_fixture.test.jsx`（實錄素材的 P1/P2 不變量）、
`tests/e2e/offline/easy-reading.offline.spec.js`（`dropSteps` 模擬 P4 吞頁 → `answerGoto` 驗
精準自癒且不重建累積頁；`splitFrames` 模擬 P6 半畫幀 → 內容完整、每頁只送一次 PageDown；
`ezsoft-longpost.json` 150 頁長文連續累積＋每頁成本不隨長度成長的曲線斷言）。

## 14. pmore 設定頁與隱藏文字擦除（2026-09-05 CONFIRMED，讀碼＋錄製檔逐格實證）

用途：「離開 pmore 設定頁 ⇒ 好讀整篇重讀」與「開燈」兩個功能的依據。client 對應
`src/js/pmore_pref.js`、`src/js/hidden_text.js`、`easy_reading._evalFunctionModeExit`。

### 14.1 設定頁的畫面協定（`mbbsd/pmore.c`）

| # | 事實 | 出處 |
|---|---|---|
| Q1 | 文章內 `\` → `pmore_QuickRawModePref()`；`o` → `pmore_Preference()`；兩者回來後都 `MFDISP_DIRTY()` | `pmore.c#pmore_cmd_rawmode`／`pmore_cmd_pref` |
| Q2 | rawmode 三值：`MFDISP_RAW_NA`(0 預設格式化) / `MFDISP_RAW_NOANSI`(1 原始ANSI控制碼) / `MFDISP_RAW_PLAIN`(2 純文字) | `pmore.c` 的 `MFDISP_RAW_*` enum |
| Q3 | 快速設定頁按鍵：`\` 循環、`1`/`2`/`3` **直選並立即 return（不需要 Enter）**、`←`/`→` 增減、其他任意鍵 return | `pmore.c#pmore_QuickRawModePref` |
| Q4 | 三個標題字串：快速設定頁 `" piaip's more: pmore 2007+ 快速設定 - 色彩(ANSI碼)顯示模式 "`／完整設定頁 `" piaip's more: pmore 2007+ 設定選項 "`／說明頁 `" piaip's more: pmore 2007+ 瀏覽程式使用說明"`。**只有前兩者含「設定」** ⇒ 這是把 `h` 說明頁排除掉的判準 | `pmore.c` 的 `PMORE_MSG_PREF_TITLE`／`PMORE_MSG_PREF_TITLE_QRAW`／`PMORE_MSG_HELP_TITLE` |
| Q5 | 選項列＝`色彩顯示方式:` ＋ `1 預設格式化內容 \|2 原始ANSI控制碼 \|3 純文字`，**選中項的數字後面緊接 `*`**，未選是空白 | `pmore.c` 的 `PMORE_MSG_QPREF_*`、`pmore_prefEntry` |
| Q6 | 兩個設定頁都以 `vmsg()` 收尾 ⇒ 末列右側是反白的 `[按任意鍵繼續]` ⇒ client 判成 `pageState 5`。標題（`pmore_PromptBar`）與選項列（`pmore_prefEntry`）都從 col 0 起印；**client 指紋＝標題＋選項列＋底列 vmsg 三件齊備**（文章內文引用這些字時底列是狀態列）。`1`/`2`/`3` 直選只在快速設定頁，完整設定頁落 default 直接離開 | `pmore.c#pmore_QuickRawModePref`、`pmore_Preference` |
| Q7 | 快速設定頁畫在 `ystart = b_lines-2`；24 列終端 `b_lines = t_lines-1 = 23` ⇒ **0-based row 21 標題／22 選項／23 提示**。完整設定頁 `ystart = b_lines-9`＋`PMORE_SHADOW_ABOVE` 的一列 `▔` ⇒ 標題在 row 15。**client 端不得綁死列號**（`t_lines` 一變就位移） | `pmore.c#pmore_QuickRawModePref`、`pmore_Preference` 的 `ystart`、`mbbsd/term.c:66` |
| Q8 | 進設定頁前 `grayout(0, ystart-1, GRAYOUT_DARK)` ⇒ 上半畫面整片重畫成 `ESC[1;30m`（fg=0 **＋BOLD** ⇒ client 端 `getFg()` 是 **8**，不是 0） | `pmore.c#pmore_QuickRawModePref`、`pmore_Preference` 的 `grayout`；§11.4 |
| Q9 | 完整設定頁另有 `w` 斷行／`m` 斷行符號／`l` 分隔線／`t` 傳統狀態列 —— **五項全都改變整篇文章的呈現與行數** | `pmore.c#pmore_Preference` |
| Q10 | `bpref` 是 **process 層全域、沒有任何 load/save** ⇒ 設定**跨文章持續到登出**，不寫回使用者設定檔（`grep -a bpref` 只命中 pmore.c） | `pmore.c` 的 `bpref` 定義 |

wire 行為（錄製檔實錄，兩份檔各三輪 `\`）：進設定頁 ~2.1KB（grayout 整片重畫＋三列）；
再按 `\` 只 **56~84 bytes**（只 patch 選項列那幾格）；離開任意鍵 1.6~2.2KB（`ESC[H` 起整頁重畫，
**只重畫「目前這一頁」**）。離開後的狀態列：切「純文字」⇒ 行號與切換前**完全相同**
（`第 33~55 行`）；切「原始ANSI控制碼」⇒ 停在 66%（控制碼變可見字元 ⇒ 每則推文吃兩列）。

⇒ **client 端結論**：好讀累積長頁的去重主判準是狀態列絕對行號，「預設 ↔ 純文字」行號相同
⇒ 一列都不 append ⇒ 畫面完全沒變。**離開設定頁必須整篇重讀**，且判準要判**畫面**不判按鍵
（改到 rawmode 的入口有 `\`、`|`、`1`/`2`/`3` 三組，`w`/`l`/`t` 又改行數）。

### 14.2 server 端的隱藏文字擦除（`PFTERM_DISABLE_HIDDEN_MESSAGE`）

```c
// mbbsd/pfterm.c:1037-1047，refresh() 逐格輸出時
if (FTATTR_GETFG(FTAMAP[y][x]) == FTATTR_GETBG(FTAMAP[y][x]) &&
    (FTAMAP[y][x] & ~(FTATTR_FGMASK | FTATTR_BGMASK)) == 0 &&
    !(FTD[x] & FTDIRTY_DBCS) &&
    !(x + 1 < len && (FTD[x+1] & FTDIRTY_DBCS)))
    fterm_rawc(' ');            // ← 送空白，不送真正的字元
else
    fterm_rawc(FTDC[x]);
```

`ftattr` 的位元只有 `FG(3) | BOLD | BG(3) | BLINK`（`pfterm.c:285-295`，**沒有 reverse／
underline** ⇒ reverse 更早就被攤平成 fg/bg 互換），所以擦除條件精確等於
**fg == bg 且 BOLD=0 且 BLINK=0 且（自己與下一格都不是 DBCS）**：

| 作者寫法 | server 送出的 | client `getFg()/getBg()` | 本地救得回來？ |
|---|---|---|---|
| `ESC[30m` + 半形英數（含網址） | **空白** | 0 / 0 | ❌ 內容不存在 |
| `ESC[30m` + 中文（DBCS） | 原字元 | 0 / 0 | ✅ |
| `ESC[5;30m` + 半形（blink） | 原字元 | 0 / 0 | ✅ |
| `ESC[7;30;40m`（reverse 同色） | **空白** | 0 / 0 | ❌ |
| `ESC[34;44m` 藍字藍底半形 | **空白** | 4 / 4 | ❌ |
| `ESC[1;30m`（grayout 用的） | 原字元 | **8** / 0 | 不適用（看得見） |

`PFTERM_DISABLE_HIDDEN_MESSAGE` 在開源碼裡**沒有任何地方 `#define`**（全 repo 只出現在
上面那一處 `#ifdef`）⇒ 是 PTT 站方自己開的，與 §11.2 的「DDoS/BOT 偵測」同性質的私有設定。
但整條規則（含 DBCS 例外）已被錄製檔**逐格**實證：Test 板一篇自建測試文，原文
`abc test2`（9 個半形，隱藏）在預設模式下送的是 `ESC[30m` ＋ **9 個 0x20**；同一篇的
`中文測試2`（隱藏）送的是 `ESC[30m` ＋ **`中文測試` 的原始 Big5 位元組** ＋ **1 個 0x20**
（末尾那個半形 `2` 被擦掉）。Hunter 板那篇的隱藏網址：預設模式 60 格全空白、全畫面
`partOfURL` 一格都沒有；純文字模式同一列是完整網址、60 格 `partOfURL`。

⇒ **這是「畫面上看不到的字，client 端可能根本收不到」的通則**，會影響未來任何
「從畫面文字推導」的功能。另兩則副作用：

- 文章狀態列開頭有 **2 格 fg=7/bg=7 的空白**（`ESC[0;47m` 之後）⇒ 任何 `fg===bg` 的偵測
  都要有彩底門檻（client 取連續 ≥8 格），否則每一篇文章都誤報。
- 純文字模式（rawmode 2）送的是**原始檔頭** `作者: someuser (暱稱) 看板: Test`，不是格式化過的
  `作者  someuser` ⇒ `comment_parse` 的 `作者`／`標題`／`看板` regex 兩種都要吃
  （已改成 `作者[:：]?\s+`）。推文列不受影響（`推 `/`噓 `/`→ ` 與顏色無關）。

## 11.6 Home / End 的原生語意（2026-09-05 全部 CONFIRMED）

列表好讀的 Home/End 直通原生鍵（`docs/easy-reading-list.md`「導覽」）的依據。三個消費點各自對應
一份 source，改任何一邊前先回來對一次：

| 畫面 | source | `KEY_HOME`（同義 `0`） | `KEY_END`（同義 `$`） |
|---|---|---|---|
| 文章列表 | `mbbsd/read.c:893-902`（新版 `read.c#read_cmd_home/end`，CONFIRMED 同義） | `new_ln = 0; new_top = 0` | `new_ln = last_line; new_top = p_lines-1` |
| 看板列表 | `mbbsd/board.c:1830 / 1768`（新版 `board.c#board_cmd_home/end`） | `num = 0` | `num = brdnum - 1` |
| psb 通用清單 | `mbbsd/psb.c:58-64`（新版 `psb.c#psb_cmd_home/end`） | `return 0` | `return total-1` |

兩個會影響 client 設計的事實：

- **`last_line` 含置底文**（read.c 的 `last_line` 是 entry 總數 - 1，置底列也在裡面）⇒ 原生 End 落在
  真正的板尾。跳號 `<很大的數字>` + `⏎` 的 `search_num(ch, last_line)`（`stuff.c:189-208`）夾到的**也是**
  這個 `last_line` ⇒ 同樣落在最後一個 ★ 列（舊 read.c NEWDIRECT 分支 `last_line += getbottomtotal`；新版 `read.c#read_loader` 同）。
  用原生 End 的理由是少一段 prompt、少一次 `search_num` 畫面。
- **游標已經在落點上時 PTT 一個 byte 都不送**（live-tested）。這正是舊 client 繞去跳號的理由，
  現在由 §6 的 `\f` 解決：交易送「鍵 ＋ Ctrl-L」，igetch 的全域熱鍵保證回一個完整幀。

## 11.7 吃「真游標那一列」的 Ctrl 鍵（2026-09-13 CONFIRMED @ read.c / board.c）

列表好讀的本地導覽（T1）是零網路的，**server 的真實游標長期落後選取**（通常停在背景
prefetch 的落點）。所以任何「對游標所在那一列動作」的鍵，代送前一定要先跑
`native-sync-jump` 腿。

**權威判準是 `read_comms[ch-1].needitem === 1`（新版 cmd_t 的 `need_item`），不是下面這張表**：
`i_read_key` 的 one-key 分派（`read.c:996-1005`）只有 `needitem` 非零時才把
`&headers[crs_ln - top_ln]` 當參數傳給命令函式（`onekey_t` 定義在
`include/pttstruct.h:447-450`，註解自承「`needitem = 0` 表示不需要 item」）。
⇒ **`read_comms` 裡每一顆 `{ 1, ... }` 都吃真游標**，包含表上原本漏掉的
`^A`(`show_filename`)、`^E`(`manage_post`)、`^X`(`cross_post`)、`%`(`recommend`)
與 `C`/`D`/`E`/`F` 一整排字母鍵。

手寫表必然漏（`^X` 漏過，症狀「Ctrl+X 轉錄轉到別篇」）⇒ **client 端
已不再依賴這張表**：`term_view._send`/`_convSend` 一律先問
`list_user_bytes.decideUserBytes`，好讀緩衝期間所有使用者 byte 無條件走 sync 腿
（`docs/easy-reading-list.md` 不變量 12e）。下表留作**查詢與推理入口**，不是白名單。

### 文章列表（`mbbsd/read.c#i_read_key`）

新版 搬到 `read.c#read_common_cmds`（`read_cmd_query/edituser/tag/tag_thread/tag_prune/clear_tag`，一律取 `headers[curr - base]`），吃真游標這件事 CONFIRMED 不變。

| 鍵 | 行 | 實作 | 吃真游標？ |
|---|---|---|---|
| `Ctrl-Q` | :904 | `my_query(headers[locmem->crs_ln - locmem->top_ln].owner)` | **是**（查詢作者） |
| `Ctrl-S` | :911 | `getuser(headers[crs_ln - top_ln].owner, &muser)` | **是**（使用者設定，需 `PERM_ACCOUNTS`） |
| `Ctrl-T` | :957 | `TagThread(currdirect)`（註解自承 copy from `case 't'`） | **是** |
| `Ctrl-D` | :970 | `TagPruner(bid)`；`MODE_SELECT` 下拒絕 | **是** |
| `Ctrl-X` | `bbs.c:4555` | `read_comms` 的 `{ 1, cross_post }` ⇒ `cross_post(ent, fhdr, direct)`，`fhdr` 來自 `crs_ln` | **是**（轉錄） |
| `Ctrl-A` | `bbs.c:4532` | `{ 1, show_filename }` | **是** |
| `Ctrl-E` | `bbs.c:4536` | `{ 1, manage_post }` | **是** |
| `%` | `bbs.c:4560` | `{ 1, recommend }`（m3itoc 式推文） | **是** |
| `Ctrl-C` | :950 | `ClearTagList()`（全域） | 否，但 FULLUPDATE 只重畫當前頁 ⇒ 緩衝其他頁 tag 殘留，歸 T3-B |
| `Ctrl-F` / `Ctrl-B` | :880 / :886 | 翻頁同義鍵 | 否（刻意不納白名單，維持與瀏覽器快捷鍵的分界） |

### 看板列表（`mbbsd/board.c`）

新版 搬到 `board.c#boardlist_cmds`（`Ctrl-S` `board_cmd_search_local`、`Ctrl-W`/`Ctrl-Y` `board_cmd_whereami`、`t` `board_cmd_tag`，皆以 `ctx->curr` 為準），CONFIRMED 不變。

| 鍵 | 行 | 實作 | 吃真游標？ |
|---|---|---|---|
| `Ctrl-S` | :1890 | 看板設定 | **是** |
| `Ctrl-T` | :2044 | `fav_remove_all_tag()` | 否（sync 無害，照走同一條序列） |
| `Ctrl-W` | :1731 | `whereami()` | 否 |
| `Ctrl-P` | :2050 | `paste_taged_brds(class_bid)` | 否 |

### 連帶：Alt remap

`Alt+A~Z` 是**本 app 自己造的送鍵入口**，送出的 byte 與 `Ctrl+A~Z` 完全相同
（§11.8）⇒ 語意上與上表同一格。`Alt+T` 在文章列表就是 `read.c:957` 的 `Ctrl('T')`。

**代送路徑與是哪個 byte 無關**：`list_session._beginPassthroughBytes` /
`board_list_session._beginPassthroughBytes` 一律先比 `_selectedNum !== _serverNum`
再決定要不要排 sync 腿 ⇒ 26 個字母全部自動享有。**上面兩張表是查詢入口（「為什麼
需要 sync」），不是白名單，新增鍵不需要動它。**

守則與守護測試見 `docs/easy-reading-list.md` 不變量 12。

---

## 11.8 Alt 當 Ctrl：全字母 remap 的依據（2026-09-15 CONFIRMED）

`Alt`（macOS 的 `Option`）＝ PTT 的 `Ctrl`，涵蓋 26 個字母。不變量：

> **`Alt+<letter>` 送出的 byte 與 `Ctrl+<letter>` 逐位元相同；差別只在誰先接手。**
> Alt **繞過 app 自己的 UI 快捷鍵**（複製／全選／貼上 —— OS 另有入口），
> 但**不繞過**「app 代替 PTT 管狀態」的模擬（好讀的 `^F`/`^B`/`^H`，見下）。

動機：macOS 上好幾顆 `Ctrl` 組合根本按不出來（Cocoa 文字系統把 `Ctrl-Y` 綁成 yank、
`Ctrl-A`/`Ctrl-E` 綁成行首行尾），逐顆救火沒有盡頭。實作：`src/js/term_keyboard.js` 的
`ALT_REMAP_LETTERS` / `isAltRemapEvent`。

### 為什麼協定上安全

`common/sys/vtkbd.c` 的解析器只認三類輸入：裸 ASCII 控制碼（`vtkbd.h:81`
`Ctrl(c) = c & 0x1F`）、`ESC [ …`（CSI）、`ESC O …`（SS3）。

* **沒有任何 modifier 語意**：`ESC[1;5A`（Ctrl+方向鍵）的 modifier 參數被直接丟棄，
  只當普通 `KEY_UP`（`vtkbd.c:336-340`，註解自承）。
* 唯一的 **ESC-prefix（Meta）語意在 `mbbsd/edit.c`**（`io.c:318-320` 把第二個 byte
  塞進全域 `KEY_ESC_arg`，只有 `edit.c:3679/3761/3790` 讀它）：`ESC X` ＝ 存檔離開、
  `ESC q` ＝ 不存檔離開等 Emacs 風 Meta 命令。
* **本 client 從不送 ESC-prefix** ⇒ Alt→Ctrl 撞不到任何既有解析。

⇒ **反過來才危險**：若讓 Alt 走終端機慣例送 `ESC + 字元`，在編輯器裡會直接命中
edit.c 的 Meta 表，其他畫面則是「裸 ESC 沒有 timeout，會把使用者的下一個按鍵吃掉」
（`vtkbd.c:145-160` 進 `VKSTATE_ESC` 後一律等下一個 byte）。**不要這樣做。**

### 控制碼別名（這幾顆的 `^X` 形式另有身分）

| byte | 別名 | PTT 端 | source |
|---|---|---|---|
| `^H` 0x08 | Backspace | 文章：上一頁／`READ_PREV`；列表：`select_read(RS_NEWPOST)` | `pmore.c#pmore_cmds`（`pmore_cmd_pgup`）、`read.c:775` |
| `^I` 0x09 | Tab | `board_digest`（精華區） | `bbs.c#read_comms` |
| `^J` 0x0A | LF | **整個被忽略**（`return KEY_INCOMPLETE`） | `io.c:327`、`vtkbd.h:87` |
| `^L` 0x0C | FF | `redrawwin()`；也是本 app 的 `fullRepaint` byte（§6） | `read.c:770`、`io.c:242-248` |
| `^M` 0x0D | CR | `KEY_ENTER`（開文／送出） | `vtkbd.h:86,88`、`read.c:987` |

`^J` 是零 byte 零 settle ⇒ 靠 `_beginPassthroughBytes` 尾附的 `\f` 才不會空等 3s
timeout。這正是該機制存在的理由，**不需要為它做特例**。

### 「系統 > 我們」怎麼達成：零黑名單

**不維護瀏覽器快捷鍵表、不做平台偵測。** 靠一個事實：瀏覽器**保留**的快捷鍵根本不會
把 keydown 送到頁面，收不到就不會 remap。規則因此簡化成「收得到的 Alt+字母就 remap」。

例外只有一種：**收得到 keydown、但 `preventDefault` 之後瀏覽器仍有動作**（雙重觸發）。
那種字母才進 `term_keyboard.js` 的 `ALT_REMAP_EXCLUDE`。

量測頁：`tools/alt-key-probe.html`（dev-only，`yarn start` 後用**自己的**瀏覽器開
`/tools/alt-key-probe.html`）。**Playwright 量不到**：CDP 的 `Input.dispatchKeyEvent`
不經過 browser chrome 的快捷鍵分派，量到的永遠是「都收得到、preventDefault 都有效」
的假綠。頁面跑**兩趟**（Pass 1 不攔＝這顆原本會發生什麼；Pass 2 攔＝還會不會發生），
沒有 Pass 1 就分不出「preventDefault 有效」與「這顆本來就沒快捷鍵」。

#### 量測結論

| 環境 | 狀態 | 雙重觸發的字母 |
|---|---|---|
| Chrome 152 / Windows 10 | **已量** | 無 |
| Firefox / Windows | **未量** | — |
| Chrome・Safari / macOS | **未量**（需要一台 Mac） | — |

現值：`ALT_REMAP_EXCLUDE = ''`（零排除表）。**改它必須同步更新這張表。**

**Chrome / Windows 的完整結果**：26 個字母 `keydown` **全部到得了頁面**，`e.key` 都是
小寫字母、`e.code` 都是 `Key<L>`、`keyCode` 都是 65–90，**零組字事件**，Pass 2 全部
`否`（preventDefault 攔得住）。

⚠️ **但「零排除表」不等於「Chrome 沒用到 Alt」，這個區別很重要**：

* **`Alt+D` / `Alt+E` / `Alt+F` 的 Pass 1 是「有反應」**（網址列／選單），也就是它們屬於
  **可覆寫**快捷鍵 —— 頁面先收到、不攔才輪到瀏覽器。我們攔下來 ⇒ 這三顆在本站被
  PTT 拿走（`^D` TagPruner、`^E` manage_post、`^F` 下頁）。**這是使用者 2026-09-15
  明確拍板的取捨**（「全部 26 個字母」＋「Alt+D 照常 remap」），不是量測結果自然導出的。
  要還給瀏覽器就把字母加進 `ALT_REMAP_EXCLUDE`。
* 其餘 23 顆 Pass 1「無」＝ Chrome 本來就沒綁，攔不攔都一樣。
* **「瀏覽器保留、頁面收不到 keydown」那一類在 Chrome/Windows 的 Alt+字母裡一個都沒有**
  （`Ctrl+T`/`Ctrl+N`/`Ctrl+W` 那種保留鍵是 Ctrl 組合，不在本表範圍）。所以「系統 > 我們」
  在這個環境其實是靠**我們選擇不攔**來達成的，不是靠事件收不到。換到 Firefox
  （`Alt+F/E/V/S/B/T/H` 是選單存取鍵）結論可能不同，量了才知道。

### macOS 的 dead key（未實證，靠三道防線死守）

`Option` 是**組字修飾鍵**：US 佈局的 `⌥E`/`⌥I`/`⌥N`/`⌥U` 是組合重音的 dead key，
Chrome 對它們的 keydown 回報 **keyCode 229**（Firefox 有時是 0）—— 與真 IME 組字一模
一樣的訊號。`term_view` 的入口守門本來看到 229 就丟掉，會同時壞兩件事：

1. `Alt+E/I/N/U` 變啞巴鍵；
2. 沒有人跑到 `preventDefault` ⇒ 組字照開，`é/î/ñ/ü` 從 `compositionend` →
   `onInput` → `onTextInput` → `_convSend` **漏進 PTT**。

三道防線（`src/js/term_view.js`）：`acceptsKeyEvent` 對 Alt remap 開 229/0 例外、
`onCompositionStart` 不設 `isComposition`、`onInput` 不放行。後兩道用**時間窗**
（`ALT_COMPOSITION_SUPPRESS_MS`）而非一次性旗標 —— 組字事件不保證會來（Windows 上
根本不來），旗標沒有正確的清除時機。守護 `tests/unit/term_view_alt_composition.test.js`。

`e.key` 在 mac 上全部失真，唯一還原得了的欄位是 `e.code`。四種形態（`altRemapCharCode`
的註解有完整清單）：組字輸出（`⌥V` → `√`）、dead key（`e.key === 'Dead'`）、
`'ß'.toUpperCase() === 'SS'`（長度 2）、`'µ'.toUpperCase()` 是希臘大寫 `Μ` 不是 ASCII `M`。

### 不做 parity 的例外：好讀模式的 `^F`/`^B`/`^H`

這三顆**不裸送給 server**。`pmore.c#pmore_cmds` 表的 `Ctrl('F')/Ctrl('B')/Ctrl('H')`
直接移動 pmore 的頁指標，而好讀模式的狀態機自己在驅動 PageDown 累積長頁 ⇒ 裸送會讓
server 的頁指標被移走而長頁不知道（症狀：翻頁跳格／重複段落）。Ctrl 版與 Alt 版一律由
`easy_reading.ctrlLetterOf` 收到同一條本地模擬。

### 不在範圍內

* **符號鍵**（`[ ] \ @ ^ _ ?`）的 Alt remap：mac 的 `⌥[` 是組字鍵、要擴 `e.code` 比對到
  `BracketLeft` 等，複雜度高一階。Ctrl 版本身已送正確控制碼（見下條）。
* **Ctrl+符號鍵必須送 ASCII 控制碼，絕不可送 ≥0x80 的 byte**（2026-09-23 CONFIRMED，讀碼）：
  upstream `CtrlShiftMap` 曾把 keyCode 當字元碼（`]`→221＝`0xDD`）。`include/cmsys.h` 預設
  `VKEY_IS_MB 1` ⇒ `common/sys/vtkbd.c` VKSTATE_NORMAL 把 ≥0x80 原封交給呼叫端；
  `mbbsd/vtuikit.c#vgetstring` 的過濾 `vkey_isprint`（`include/vtkbd.h`）對非 ASCII 回真 ⇒
  孤兒 byte 被插進 getdata 緩衝，下一個 0x40–0x7E 字元跟它拼成一個 Big5 字（edit.c／pager.c
  同樣用 `vkey_isprint`）。已修成 27/28/29/0/30/31，守護 `tests/unit/term_keyboard_ctrl_map.test.js`。
  `Ctrl+[`＝`\x1b` 與 Esc 鍵逐 byte 相同。
* **AltGr**（Windows US-International ＝ `ctrlKey+altKey`）：被 `!ctrlKey` 排除，打出的
  字元仍走 keypress → `#t` → `onInput`。守護在 `tests/unit/alt_ctrl_remap.test.js`。

## 11.9 標題列與主選單狀態列改版（CONFIRMED @ main）

公告上線：PTT2 09/20、PTT1 10/04。公告文字與 source 有出入時**以 source 為準**（下表已標出）。

### 三種標題形狀

| 形狀 | 函式 | 舊 | 新 |
|---|---|---|---|
| 三段式 | `vtuikit.c#vs_header(title, mid, right, mid_cb)`（`menu.c#showtitle` 呼叫） | `【title】` ＋ 中段 ＋ 右段 | **不變**（只多 `mid_cb` 參數） |
| 單段式 | `vtuikit.c#vs_hdr` | `【 title 】` | `【title】`（`VMSG_HDR_*` 改指向 `VMSG_HEADER_*`） |
| 兩段式 | `vtuikit.c#vs_draw_hdr2` | 呼叫端自帶 `【】` | `VCLR_HDR2_LEFT " " left " "` ＋ `VCLR_HDR2_RIGHT`（`VCLR_STANDOUT`=0;30;47）右段填到行尾 |

⇒ 本專案判畫面用的四個標題（主功能表／分類看板／精華文章／看板列表）**全部走三段式**，不受影響。
判定收斂在 `src/js/screen_titles.js`，**同時吃 `【X】…` 與 ` X …`**。守護 `tests/unit/screen_titles.test.js`。
配色常數整組改名（`THEME_BG`／`VCLR_TITLE`／`VCLR_MODE`=0;34;46／`VCLR_STANDOUT`=0;30;47），實際色值不變。

### 主選單底部狀態列（`menu.c#show_status(menu_index, cmdtitle)`）

```
舊：ESC[34;46m %d/%d周%s %d:%02d ESC[1;33;45m %-14s(today_is)
    ESC[30;47m 線上N人,我是ID,呼叫器XX  \t(h)說明
新：VCLR_FOOTER_CAPTION " %s "(cmdtitle) ESC[1;33;45m %-14s(today_is)
    ESC[0;30;47m " %d/%d 週%s %d:%02d | " ESC[1;31;47m ID ESC[0;30;47m [" | 線上" ESC[1;31;47m N ESC[0;30;47m "人"]
    靠右：子選單 "(←)回到上層 (h)說明 "、主選單（M_MMENU）"(h)說明 "（2026-10 起兩者都是可點 hotspot）
```

- **子選單在 `stream_width(lbuf)+22 > t_columns-1` 時 `lbuf[n]='\0'`，整段「 | 線上N人」被截掉**（80 欄幾乎必然）
  ⇒ 線上人數**不是**新格式的錨點。
- 公告寫的 `(?)回到上層` 是錯的，source 是 `(←)`（`footer_keys` 照吃，送左方向鍵）。
- `parseListRow` 實作：舊 `%d/%d周X H:MM` ＋ `線上N人`，**或**新 `%d/%d 週X H:MM | `；兩條都不錨 `^`，
  誤命中由 `setPageState` 的 row0 反白閘門吸收。**這是 `menu.c#domenu` 子選單唯一的指紋**。

### 官方給第三方的三條建議（照抄，因為它們就是我們的設計依據）

1. 判「已登入並回到主選單」：Row 0 左側仍是「【主功能表】」，**而且**底部狀態列最左側也固定是「 主功能表 」。
2. 「可以的話只辨識最開頭的分類標籤就好」—— 本專案**沒有採用**：標籤集合無法窮舉，而且舊格式沒有這一段，
   照做會退化成只認新版。改用上面兩條各自精確的指紋。
3. **不要對顏色做判定**（配色會不預告地改）—— 對本專案是**已知負債**：`setPageState` 的 `isUnicolor(0,0,TITLE_ROW_UNICOLOR_COLS)`
   row0 反白閘門、`isCursorOnInputField` 的 fg0/bg7、`easy_reading` 的 FOOTER1 配色 fallback 都在看顏色。
   目前都有「顏色只是閘門、內容才是判準」的結構（見 §5.1、§13 P3），暫不動。
   row0 閘門只能涵蓋標題列**保證同底色**的欄：中段可自帶顏色（投票中看板 `bbs.c#readtitle` 的黃底提示從第 25 欄起），
   範圍與理由見 `screen_titles.js#TITLE_ROW_UNICOLOR_COLS`。

## 11.10 動態指令列與看板資訊改版（CONFIRMED @ main）

公告上線：PTT2 09/20、PTT1 10/18（預定）。實作一律「新舊都吃」。

### 指令列產生器：`psb.c#vs_cmd_bar(row_type, prompt, cmd_layers)`

- 候選＝各 layer 裡有 label、`prio > CMD_PRIO_NONE`、權限過、（`need_item` 時列表非空）的指令；同一鍵以先出現的 layer 為準。
  依 prio 由高到低排（`CMD_PRIO_NAV 10／LOW 30／NORM 50／HIGH 80／TOP 90／MAX 100`，`include/psb.h`）。
- 格式（`cmd_bar_draw_cmd_ex`／`psb_key_name`）：底列 `" (k)名"`；其他列 `"[k]名"`（首項無前導空白）。
  鍵名：Ctrl 鍵 `^X`、方向鍵 `←→↑↓`、`Enter`／`Tab`／`S-Tab`／`DEL`／`Ins`／`BS`／`Home`／`End`／`PgUp`／`PgDn`／`Space`／`ESC`／`F1`…、
  `Esc-<c>`（編輯器的 ESC 組合鍵），其餘字元原樣。`footer_keys.js` 認得能送單一序列的那些；`S-Tab`／`F<n>`／`Esc-<c>` 整組維持純文字（**不可**把 `Esc-h` 拆出一顆裸 `Esc`）。
- **右端兩顆**：`CMD_PRIO_QUIT`（或 `KEY_LEFT`）＋`CMD_PRIO_USAGE`（或 `h`）靠右，例 `(←)離開 (h)說明`；放不下先丟離開那顆。
- **inline 形（caption 為 NULL，pmore 用）**：從 `vgetx()` 接著印，**第一項前一格空白、其餘項目之間沒有空白**，右端兩顆也不加空白：
  `" (y)回應(X)推文(s)切換看板…      (←)離開(h)說明 "`。
- 兩列模式（`VS_SUB_HEADER|VS_FOOTER`，文章列表與看板列表）：`KEY_LEFT` 先放 row 1；**prio ≤ NORM 進 row 1、
  ≥ HIGH 進底列**，放不下的再溢位到任一列。底列右端 `"\t(h)說明"`；單列（`VS_FOOTER` only）且有 `KEY_LEFT` 時右端是
  `"\t(←)名 (h)說明"`。
- 底列走 `vs_footer(caption, msg)`：caption 配 `VCLR_FOOTER_CAPTION`(0;34;46)、其餘 `VCLR_FOOTER`(0;30;47)，
  `(` 起切 `VCLR_FOOTER_QUOTE`；最後以 30;47 `outc(' ')` 填 col 79。caption 為 NULL 時從 `vgetx()` 接著印（pmore 用）。
- `read_header` 單獨重畫時 row 1 會以 caption 開頭（`sub_prompt`）；完整重畫時 `read_footer` 再把 row 1 蓋成不含 caption 的版本。本專案不讀 row 1 的 caption。

### 底列 caption（判定收在 `src/js/screen_captions.js`，只認**行首** token）

| 畫面 | 舊（CONFIRMED @ 03cdf5eb） | 新（CONFIRMED） | 本專案用途 |
|---|---|---|---|
| 文章列表（非信箱） | ` 文章選讀 `（read.c:1237） | `read.c#i_read_caption`：MODE_DIGEST→` 文摘列表 `、MODE_SELECT→` 系列文章 `、其餘→` 文章列表 `；77d7fac 起封存的舊文章→` 封存文章 `（`bbs.c#read_archive_year`，搜尋時也是；沒有綁 s／^P／b／z／Tab／i／^V，← 回年份清單 ` 已封存 `） | 列表好讀 clean-list、footer 快取、看板列表情境 `article-list` |
| 信箱 | ` 鴻雁往返 `（read.c:1234） | RMAIL→` 信件列表 ` | **排除**（信箱不得 engage 列表好讀） |
| 看板列表 | `  選擇看板  `（board.c:1285，三變體共用） | `board.c#brdlist_caption`：IN_CLASSROOT→` 分類看板 `、IN_FAVORITE（`class_bid==0`）→` 我的最愛 `、其餘→` 看板列表 ` | 平滑捲動指紋；變體見下 |
| 編輯器 | ` 編輯文章 `＋`\t%s│%c%c%c%c%3d:%3d` | `edit.c#edit_msg`：caption 與狀態框**不變**；Markdown 格式的文章（`EDITFLAG_MARKDOWN`）caption 是 ` 編輯 Markdown `（中間有空白）（公告範例 `||插入|5ipr||` 是錯的），中段 ` (^X)存檔 (^C)色碼 …` 塞得下才印 | pageState 6（圖片上傳 `send` 路徑） |

### 看板列表變體（`board_list_parse.js#boardListVariant`）

- **「我的最愛」≠ fav**：IN_FAVORITE 不看 `yank_flag`，在最愛按 `y`（`fav_cmd_yank` → `LIST_BRD`）列出**全站看板**時
  caption 不變。分法看指令表：`IS_LISTING_FAV` → `myfav_cmds`（底列 `(a)增加看板` HIGH、row 1 `[y]列出全部`）；
  否則 `board_fav_cmds`（底列 `(m)加入最愛` HIGH、row 1 `[y]只列最愛`）。兩者都不見 ⇒ unknown。
- **「看板列表」＝熱門（`class_bid<0`）或分類子層（`>1`）**：指令表是靜態的，兩者畫面完全相同 ⇒ **一律當 class**
  （2026-09-25 使用者定案）。代價：熱門看板排序動態變化，跨頁拼接可能重複／漏板；退出看板時仍有板名比對兜底。
- 舊版仍靠 footer 三元式：`(a)增加看板`→fav、`(y)只列最愛`→all、`(m)加入/移出最愛`→class。

### 其他變更與影響

- **空列表**（`psb.c#psb_main`）：`total==0` 只呼叫 `empty_renderer`（read.c：`    沒有文章...`），不畫 `>`，
  最後 `move(b_lines, t_columns-1)` ⇒ 游標停在 (23,79)，那格是 vs_footer 的 30;47 ＝ fg0/bg7。
  ⇒ `classifyListScreen` 判 `prompt`（非 clean-list）＝原生，安全。
  ⇒ `isCursorOnInputField` 已加例外：游標在最後一列且該列是 `parseStatusRow` 或已知 caption ⇒ false
  （誤判後果：返回手勢被擋、滑鼠整幀 NONE、點擊送 Ctrl-C）。
- **pmore 底列**：part1／part2（`pmore.c#mf_display_footer`）不變；part3 改由 `more.c#common_pmore_footer_handler` →
  `vs_cmd_bar(VS_FOOTER, NULL)` 的 inline 形：READING 的 `(y)回應(X)推文`（HIGH，排最前）…`(←)離開(h)說明`；RMAIL 是
  `(y)回信`；`pager_common_cmds` 的 `(r)回信回文` 三種模式都有 ⇒ 「回信」不證明是信箱。`parseStatusRow` 不比對 part3；
  `parsePagerFooterContext` 單向推論（含「回應」⇒ READING）照舊成立，寬度不夠擠掉時退 unknown。
- **`[i]` 看板資訊**：改成全螢幕可捲動列表（`board.c` 的 bconfig PSB），**必須 `q` 或 `←` 才離開**（Space／PgDn 變翻頁），
  板主熱鍵要先 `Ctrl-P` 切編輯模式。本專案沒有自動送 `i`；`aid_navigation` 逃生鍵是 ←；`screen_dismiss` 只在
  「請按任意鍵」／vmsg／輸入欄才動作 ⇒ 無需改。**日後若要自動化 `[i]`，離開一律送 ←。**
- **滑鼠**：新版伺服器端有 locator 反白、指令列／標題列（新信）hotspot、滾輪捲列表（§1.1），只在 client 送 xterm 滑鼠回報時才有作用。
  滾輪把 `base` 移 ±1 會打破看板列表的分頁對齊；本 client 只在原生畫面（`listRenderMode === 'native'`）且使用者開了
  `mouseServerReport` 才回報，正確性不受影響，細節見 `docs/board-list-smooth-scroll.md` §2.2。
- **未接線的新元件**：`vtuikit.c#v_multiline_text`（多列輸入框）目前沒有呼叫端；日後若推文改用它，§11.3 的單列輸入欄假設要重查。

## 11.11 新格式推文（post.svc，CONFIRMED @ main 908bb063；PTT 是否已上線未知）

上游新增 `service/post`（Go 的 post.svc，2026-10）與 `mbbsd/post.c`。post.svc 寫回看板檔案時，推文改成多列一則：

```
[<Sequence>] <Author> [<IP> ]MM/DD/YYYY HH:MM     ← engine.go#RenderFullPostText／AppendCommentCache
  <內容第一行>                                      ← 每行前縮 2 格、去 ANSI；刪除的推文內容是 "  <原因>"
  <內容第二行>
```

pmore 只在 `comments_start`（檔案最後一個 `※ ` 開頭行之後）且 rawmode 為預設格式化時改畫
（`pmore.c#mf_display_comment_header`）：`[N] ` ＋ id（原PO `1;36`，其他 `0;33`）＋ 右靠的 creation（`1;30`；
塞不下從左逐段丟，全丟光就不印）；內容列的前 2 格空白換成 `│`。

- **upstream 之後的變化（CONFIRMED @ e56edc3，新舊都吃）**：畫法搬到 `comments.c#comment_render_modern_header`／
  `comment_render_body_prefix`；內容列縮排是 `│ `（多一格空白）。留言色彩主題（`bpref.comment_theme`，pmore 設定頁 `c`）：
  經典醒目（預設）／單純易讀只換顏色；**典雅邊框**在標頭列前加 `╭ `（第一則）／`├ `（其他）、id 與 creation 之間用 `─` 填。
  刪除的推文改成單列 `[N] id 留言已刪除`（本人刪）／`[N] id 留言不顯示 (<原因>)`（別人刪），沒有 creation、沒有內容列。
  三種主題與刪除列都由 upstream 原始碼產的畫面守（`ptt_src_screens_legacy/modern_comments_768b172a.json`）。
- **87c3a1f3（11/05）檔案與畫面都再換一次（新舊都吃）**：
  - 檔案（`engine.go`）：`|id[!]|第一行內容|creation|[~]N` ＋ 續行 `| 內容`。`!`＝刪除（內容「留言已刪除」或
    「留言已隱藏 (<原因>)」，沒有續行），`~`＝改過。
  - 畫面（`comments.c#comment_render_modern_header`）：`id: 內容` ＋ 空白填 ＋ 灰色 meta ＋ ` [N]`／` [~N]`，樓號貼右邊
    （`max_width` = 79）。meta 依塞得下的程度退成「IP 日期 時間」→「IP 月/日 時間」→「日期 時間」→「月/日 時間」→「時間」→
    不印；內容太長時連樓號都不印。第三個主題改名**對齊顯示**：id 前補空白到 `IDLEN`（12）格、不再有 `╭ ├ ─`。
  - 續行（`comment_render_body_prefix`）：印 `cur_header_width`（id 寬＋2；對齊顯示 14）格空白再接原文，不再有 `│`。
  - client 認法：列尾 ` [N]` 前要有 `HH:MM`、前導空白只能是 0 或補到 12 格；續行要剛好縮到內容欄。meta 被擠光的極長推文
    不認（fail-safe）。由 `ptt_src_screens_legacy/modern_comments_ea9fe3d6.json` 守。
- **904baa9a／ea9fe3d6（11/28）檔案再換、畫面小改（新舊都吃）**：
  - 檔案（`engine.go#FormatCommentBlock`）：`RS[*][-|!]id|[~]N|MM/DD/YYYY HH:MM|[ip]|第一行` ＋ 續行 `RS[*]+id|內容`
    （RS＝0x1e，編輯器打不出來 ⇒ 內文不會被當推文；pmore 在檔案任何位置都畫成推文）。`*`＝原PO（只換顏色）、
    `-`＝本人刪「留言已刪除」、`!`＝板主移除「留言已移除」／「留言已移除 (<原因>)」。
  - 畫面（`comments.c#comment_render_modern_header`／`print_more_prefix`）：標頭列同 87c3a1f3；**經典醒目**前面多
    `推 `（刪除的也是「推」，變灰），續行是 `→ id: 內容`；**單純易讀**續行重複 `id: `（灰色）；**對齊顯示**續行照舊空白縮到 14 格。
    01dc2b11 起預設主題是單純易讀、存在 `userec_t.comment_theme`（設定頁順序：單純易讀／對齊顯示／經典醒目）。
    3b106c6（2026-12-28）起預設改成**對齊顯示**，順序是 對齊顯示／經典醒目／經典批兔／單純易讀 ⇒ 測試不可以假設從哪一種開始。
  - client 認法：標頭可帶 `推 ` 前綴（此時不可再補空白）；續行吃「這一則的字首」（`→ id: `／`id: `，跟標頭列同寬 ⇒ 內容欄同 bodyCol）
    或空白縮排。由 `ptt_src_screens/modern_comments.json`（現行 seed）守。
- **0c3e3973（11/28）主題再調（新舊都吃）**：`print_more_prefix` 在主題沒有續行 id 色（`color_commenter_more`／`_op`
  為 NULL）時不印 id，改成 `→ `＋空白補到標頭內容欄 ⇒ **單純易讀**全部續行、**經典醒目原PO** 的續行都是
  `→ ` 空白縮排；經典醒目非原PO 仍 `→ id: `。client：`→ ` 之後的空白剛好補到 bodyCol（cell）才算續行。
  同一個 commit 的 `print_commenter` 也把**對齊顯示**改成 id **靠左**、後面補空白到 `IDLEN` 再接 `: `
  （`alice       : 內容`；以前是前面補空白、id 靠右）；續行照舊空白縮到 14 格。meta 只剩 `MM/DD HH:MM`（不印年份與 IP，raw mode 才有）。
  client：id 前或 id 後補白（二選一、剛好補到 12 格、不帶 `推 `）都認。
- **0a247821（11/28）第四種主題「經典批兔」**（`COMMENT_THEME_CLASSIC2`，PTT2 舊 OLDRECOMMEND 的樣子；c1319abf 同時拿掉
  `CONFIG_OLD_RECOMMEND`，「作者本人首推」「→ id:」輸入列這些字串 upstream 已刪，client 照舊相容）：標頭 `→ id:內容`
  （`tight_colon`：冒號後沒有空白）＋右靠 `推 MM/DD HH:MM [N]`（`info_mark`）；續行 `mark_more` 是兩格空白 ⇒ 非原PO
  `   id:內容`、原PO 空白補到內容欄（3＋id 寬＋1）。client：`→ `＋緊貼冒號＋`推 `＋時間＋`[N]` 整組齊才認。
  以上由 legacy `modern_comments_0a247821.json`（c1319abf～6b8e3151 之前產，含 `classic2` 幀）守；0c3e3973 之前的畫面留在
  legacy `modern_comments_0c3e3973.json`。
- **6b8e3151（12/03）經典醒目的原PO 裸文字**（`comment_theme_t.op_bare`，只有經典醒目開）：`comment_render_modern_header`
  遇到原PO 不印 `推 ` 與 id ⇒ 標頭列從第 0 欄就是內容（白色），右邊照舊 `MM/DD HH:MM [N]` 貼齊 `max_width`
  （`t_columns-1`＝79 格）；`print_more_prefix` 遇到原PO 回 0 ⇒ 續行也從第 0 欄、沒有字首。同 commit 對齊顯示的非原PO
  id 改成亮黃（只換色）。client：畫面上沒有 id ⇒ 只在知道原PO（檔頭作者）時、其他格式都認不出之後才試，整組指紋
  （第 0 欄非空白＋空白＋`MM/DD HH:MM`＋` [~N]`＋整列剛好 79 格）缺一就不認（突變矩陣 `parse_failure_degrade`）；
  原PO 的續行跟內文無從分辨 ⇒ 不接（黑名單原PO 時續行照樣顯示、agent 只拿到第一行）。
  由 legacy `modern_comments_6b8e3151.json`（d2109b8a 產）守。
- **baf205a5／9dda80e2（12/07）樓號改 `#N`**：右邊從 `MM/DD HH:MM [N]`（改過 `[~N]`）改成 ` MM/DD HH:MM #N`（`#~N`），
  時間塞不下只剩 ` #N`；pmore 的 `max_width` 改成 `PMORE_TRADITIONAL_FULLCOL ? t_columns : t_columns-1`＝80 ⇒ 樓號貼齊
  最後一欄、op_bare 整列剛好 80 格；推文換行寬從 64 改 60。9dda80e2：經典批兔的 `推 ` 塞不下時只丟 `推 `、時間照留
  （`room`＝avail − 樓號寬 − 2 < 14 ⇒ 內容跟時間之間只剩 1～3 格空白）。client：樓號兩種寫法都吃；op_bare 的寬度跟著
  寫法配對（`[N]`↔79、`#N`↔80）；經典批兔只在 `#N` 那一代、空白 ≤ 3 格時允許沒有 `推 `。
  **只剩 ` #N` 的標頭列**（`room` < 11）很常見：一列內容最多 60 欄（`commenttext.go#CommentWidth`），折行的長留言第一列
  一定用滿 ⇒ 帳號 4 個字以上就印不下時間。client（`parseNoTimeCommentHeader`，`time` 給 null）整組指紋齊才認：主題字首＋
  整列剛好 80 格＋` #[~]N` 貼右緣＋內容 ≤ 60 欄＋剩下的空間真的放不下時間；缺一當內文（突變矩陣 `parse_failure_degrade`）。
  連 ` #N` 都放不下的列（經典醒目 12 字帳號、內容用滿、樓號兩位數以上）沒有指紋 ⇒ 不認。
  由 `fixtures/ptt_src_screens/modern_comments.json`（3f9e8a77 產）守。
- **續行可以是空的、可以以空白開頭**（CONFIRMED @ 552975e）：`commenttext.go#NormalizeComment` 保留一個空行（連續的收成一個、
  頭尾去掉），`#WrapComment` 折行不去空白，`engine.go#FormatCommentBlock` 每列都寫字首 ⇒ 字首對就是續行，內容欄以後的空白
  算內容。對齊顯示、經典批兔的原PO 用空白縮排 ⇒ 空行是整列空白，跟留言結束分不出來：`ModernCommentThread.follow` 先等一列，
  下一列剛好縮到內容欄才連空行一起接回（`blankBefore`，`computeAnnotations` 回頭補標），否則這一則就此結束。
  守護 `tests/unit/modern_comment_blank_line.test.js`。
- **終端推文仍是舊格式**：`bbs.c#comment` → `post.c#CommentAddRecord` 寫的是 `FormatCommentString` 那一列。
  ⇒ 一篇文章可以「上半舊格式、下半新格式」並存；兩種都要認。
- client：`comment_parse.parseModernCommentHeader`（要求列尾 creation，80 欄下一定塞得下；id 照 `is_validuserid`）、
  `ModernCommentThread`（黑名單連 `│` 內容列一起藏）、`agent_parse.parseModernCommentLine`（多列合成一則）。
  新格式自帶樓號 ⇒ 不吃本地 FloorCounter、不畫樓層徽章；不參與同作者合併。守護 `tests/unit/modern_comment_parse.test.js`、
  `screen_annotations_frontier.test.js`（含新格式的增量＝全量）。
