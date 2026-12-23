# 電腦版工具列（`desktop_toolbar.js`）

動 `desktop_toolbar.js`、`components/DesktopToolbar`，或改右鍵選單項目的出現條件前先讀。

## 是什麼

終端機右邊的空白放一欄按鈕，把右鍵選單裡「跟滑鼠點在哪無關、一下就做完」的項目擺出來。開關 `enableDesktopToolbar`（設定 → 一般，預設開，`desktopOnly`）；關掉就完全沒有。右鍵選單一項都不少。手機不出現（手機的「更多」已經有同一組）。

| 畫面 | 項目（上到下） |
|---|---|
| 文章列表（原生／列表好讀） | 全部已讀、稍後閱讀（游標那一篇） |
| 文章（好讀／原生 pmore） | 稍後閱讀／移出稍後（本篇）、分享、存到本機、長推文 |
| 每個畫面都有，接在分隔線下面 | 上傳圖片（開了圖片上傳才有）、指令面板、設定 |

要指定哪一列、哪則推文、哪個連結的（黑名單、只看這個人、看板設為已讀…）不放：放了還得另外選目標。

## 分工

| 檔案 | 管什麼 |
|---|---|
| `js/desktop_toolbar.js` | 用哪種呈現（`toolbarPresentation`）、位置（`columnGeometry`）、什麼時候重算。`state`＝`{ mode, sidePanel, left, top, width, groups }`，按下＝`run(key, sub)` |
| `components/DesktopToolbar/toolbar_items.js` | 有哪些項目、順序、圖示與字（純函式 `desktopToolbarGroups`） |
| `components/ContextMenu` | `queryDesktopTools` 算每一項做不做得了、`runDesktopTool` 執行；掛載時經 `setSource` 交給控制器 |
| `components/DesktopToolbar/index.jsx` | 右側直欄（wide／narrow） |
| `render/toolbar_tools.js`＋`render/screen.js#_withToolbarTools` | 收進「⋯」的項目（dot）。畫面重畫時算一次；`state` 自己變的時候 App 叫 `syncToolbarTools` |
| `components/ArticleTools`（`Toolbar`） | 併在文章工具側欄最上面的那一排（`sidePanel`） |

## 規則

- **判定與動作只有右鍵選單那一份**：`queryDesktopTools` 用手機「更多」的 `queryToolbarTools` 加上右鍵選單的同一組函式（`markAllRead.available`、`savedArticles.canSave`、`articleLinkAvailable`、`readLaterListRowAt`…），按下走 `menuHandlerByEventKey`／`onToolbarTool`。右鍵有它才有它；加項目時不要在工具列另寫一份條件。
- **列表的稍後閱讀對象＝游標那一篇**（列表好讀＝`listSession.cursorRenderRow()`，原生＝`buf.cur_y`），不是滑鼠指著的那一列 ⇒ 提示框寫出標題。對象在按下的當下重算。游標停在置底文或刪除的文章時沒有這一項（同右鍵）。
- **只用空白處**：直欄完全在終端機右緣之外，不縮字級、不改終端機寬度（`docs/terminal-size.md` LOCKED）。只有提示框與「分享」的小選單會暫時往左蓋。
- **寬度分級**（終端機右邊的空白）：≥76px `wide`＝圖示＋短字；32～75px `narrow`＝只有圖示；更窄 `dot`＝放不下一欄，收進「⋯」；手機、開關關掉、量不到版面 `off`。
- **收進「⋯」**：用現有那顆圓點（`docs/mobile.md`「浮動工具」），每個畫面都有它（至少有設定）；拉寬或關掉開關就回到圓點自己的規則。
  面板由上往下＝畫面項目、共用組、圓點原有的工具，組間一條細線；往下展開時整個對調。工具列的項目不影響圓點顏色（錄製紅、作用中綠）。
  按鈕節點依 key 快取：畫面靜止一次就重算一次，換節點會讓按到一半的那一下不算點擊。面板最高到視窗邊、自己捲（滾輪歸它，`isDesktopToolbarTarget` 認）。
  **不進 `sheetTools()`**：手機「更多」自己就有這些項目。
- **文章工具側欄展開時不畫直欄**：`mode` 是 `off`、`sidePanel` 是 true，`groups` 照給，畫成側欄標題下面的 3 欄格狀（不跟著側欄內容捲）。側欄收起就回到直欄。
- **「分享」的三種格式**：直欄往左開小選單；「⋯」與側欄原地換成三顆（藍框），兩處都會被捲動容器裁掉彈出選單。選完**不馬上換回去**
  （游標底下會變成別顆，連點就按錯），滑鼠離開、點外面、按任何鍵才換回。Esc 只收這個、不送進 PTT（三處共用 `dismissWatch`；項目自己消失時要一起解除，不然下一個 Esc 被吃掉）。
- **首頁儀表板**蓋滿視窗、捲軸貼右緣：直欄讓開 17px（最寬的傳統捲軸），內容兩側讓開直欄（`--desktop-toolbar-inset`）。
- **替使用者送多步序列的途中不換項目**（`serializedOpHint` 或列表凍結中）：那段時間畫面會短暫變成別的樣子，按鈕往上遞補的話第二下會按到別顆。
- **不搶焦點、滑鼠不外洩**：mousedown `preventDefault`，`App._onUploadLayer` 認 `#desktopToolbar`。
- **不在安全模式名單**：使用者按了才動作，不改原生畫面、不攔鍵。
- **疊放**：z-index 141，比蓋滿視窗的首頁儀表板高一階（主功能表也要看得到），低於「⋯」與對話框。水球鈴鐺會疊到時從它下面開始；「⋯」出現時下緣停在它的預設位置上方，太高就自己捲。
- e2e：`bootOffline` 預設關掉，以 `{ desktopToolbar: true }` 打開；live 的自動登入 prefs 也關掉。

## 測試

unit：`desktop_toolbar.test.js`（分級、位置、控制器何時重算、忙碌中不換項目、停用）、`desktop_toolbar_items.test.js`（逐畫面項目與順序）、`desktop_toolbar_ui.test.jsx`（真 CSS 版面、不搶焦點、不外洩、分享小選單、與右鍵選單同一個處理函式）、`toolbar_in_dot.test.js`（收進「⋯」：常駐與消失、順序與細線、顏色、同一個 `run`、分享三種、不超出視窗、不混進手機「更多」）、`article_tools_ui.test.jsx`（併進側欄的那一排）。offline e2e：`desktop_toolbar.offline.spec.js`（不蓋終端機、三種寬度、真滑鼠點全部已讀與稍後閱讀送的鍵、「⋯」與側欄裡的項目、首頁儀表板、pref 關）；`bottom_overlay` 的 COMBOS 有 `desktopToolbar`，另跑一個收進「⋯」的寬度。
