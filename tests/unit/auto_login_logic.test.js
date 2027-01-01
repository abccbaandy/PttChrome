// Unit guard for the auto-login prompt/response state machine
// (AutoLogin.prototype._tick, src/js/auto_login.js). The live e2e shared-login
// fixture only exercises this path incidentally; this drives _tick deterministically
// with scripted screens (no network/DOM) to lock down the regression-prone bits:
//   - the duplicate-login / error-attempt answers are ONE-SHOT (the prompt may
//     linger in later banners; re-sending would leak keys into the menu), and
//   - the loose 「重複登入」match additionally requires a [Y/n] / (Y/N) indicator.
// Mirrors enhanced-addon.md's former「auto_login 重複送鍵帶離主選單」note.

import { AutoLogin, needsUserAfterPassword } from "../../src/js/auto_login";
import { MAIL_LIST_ROWS } from "./fixtures/mail_list_rows";

// Build an AutoLogin already past credential resolution (start() reads localStorage
// / the credential store, which we don't exercise here). Screen + side effects are
// stubbed on the instance; flags default to "just connected, nothing sent yet".
function makeLogin(overrides = {}) {
  const al = new AutoLogin({ connectState: 1 });
  al.__sent = [];
  al.__stopped = false;
  al.__migrated = false;
  al._readScreen = () => al.__screen || "";
  al._send = function(str) {
    al.__sent.push(str);
    al._lastActionAt = Date.now();
  };
  al.stop = function() {
    al.__stopped = true;
    al._done = true;
  };
  al._maybeMigrate = function() {
    al.__migrated = true;
  };

  al._user = "testuser";
  al._pass = "secretpass";
  al._otpSecret = ""; // no 2FA here — that path lives in auto_login_2fa.test.js
  al._dupConn = "N";
  al._skipWelcome = true;
  al._sentUser = false;
  al._sentPass = false;
  al._answeredDup = false;
  al._answeredErr = false;
  al._lastActionAt = 0; // past the cooldown

  Object.assign(al, overrides);
  al.__screen = overrides.__screen || "";
  return al;
}

// 帳號搬到新系統後，久未上站的帳號、沒有聯絡信箱的帳號登入時多出來的畫面。
describe("密碼之後要使用者自己處理的畫面 → 收手，不替他按任意鍵", () => {
  const ANY = " ▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄ ";
  const at = (rows) => Array.from({ length: 24 }, (_, i) => (rows[i] || "").padEnd(80)).join("\n");
  test.each([
    ["閒置帳號、沒有信箱", { 0: "【閒置帳號】", 2: "此帳號已經很久沒有使用，成為閒置帳號。", 5: "此帳號沒有聯絡信箱，請聯絡站長解除閒置。", 23: ANY }],
    ["閒置帳號、驗證碼打錯", { 0: "【閒置帳號】", 20: "請輸入驗證碼：", 23: " ◆ 驗證碼錯誤                                       [按任意鍵繼續]" }],
    ["設定聯絡信箱", { 0: "【驗證聯絡信箱】", 23: ANY }],
    ["聯絡信箱無效的說明", { 0: "您的聯絡信箱不是有效的信箱，", 1: "請重新設定您的聯絡信箱。", 23: ANY }],
    ["太久沒上站，要重設信箱的說明", { 0: "您上次上站在 2022-12-20 00:00:00 之前，", 1: "請重新設定您的聯絡信箱。", 23: ANY }],
    ["帳號尚未認證", { 0: "帳號尚未認證  您的帳號尚未通過認證", 23: ANY }],
    ["停權通知", { 0: "停權通知  部份功能已被暫停使用", 23: ANY }],
    ["帳號資料異常", { 0: "抱歉，您的帳號資料異常或已被停權。", 23: ANY }],
  ])("%s", (_name, rows) => {
    const al = makeLogin({ _sentUser: true, _sentPass: true, __screen: at(rows) });
    al._tick();
    expect(al.__sent).toEqual([]);
    expect(al.__stopped).toBe(true);
  });

  test("進站公告裡提到信箱、閒置帳號：照樣幫忙按過去", () => {
    const screen = at({ 0: "  【公告】 帳號系統更新", 3: "閒置帳號登入時要用聯絡信箱收驗證碼", 4: "請先驗證聯絡信箱", 5: "請重新設定您的聯絡信箱。", 23: ANY });
    expect(needsUserAfterPassword(screen)).toBe(false);
    const al = makeLogin({ _sentUser: true, _sentPass: true, __screen: screen });
    al._tick();
    expect(al.__sent).toEqual([" "]);
  });

  test("還沒送密碼（使用者自己在登入）⇒ 不管這條", () => {
    const al = makeLogin({ __screen: at({ 0: "【閒置帳號】" }) });
    al._tick();
    expect(al.__stopped).toBe(false);
  });
});

describe("AutoLogin._tick prompt → response", () => {
  test("account prompt → sends the username once", () => {
    const al = makeLogin({ __screen: "請輸入代號，或以 guest 參觀" });
    al._tick();
    expect(al.__sent).toEqual(["testuser\r"]);
    expect(al._sentUser).toBe(true);
  });

  test("password prompt (after username sent) → sends the password once", () => {
    const al = makeLogin({ _sentUser: true, __screen: "請輸入您的密碼:" });
    al._tick();
    expect(al.__sent).toEqual(["secretpass\r"]);
    expect(al._sentPass).toBe(true);
  });

  test("does not send the password before the username", () => {
    const al = makeLogin({ __screen: "請輸入您的密碼:" });
    al._tick();
    expect(al.__sent).toEqual([]);
  });

  test("explicit duplicate-login prompt → answers with the dup preference", () => {
    const al = makeLogin({
      _sentPass: true,
      _dupConn: "Y",
      __screen: "您想刪除其他重複登入的連線嗎?[Y/n]"
    });
    al._tick();
    expect(al.__sent).toEqual(["Y\r"]);
    expect(al._answeredDup).toBe(true);
  });

  test("loose 「重複登入」 only answers when a [Y/n] indicator is present", () => {
    const noIndicator = makeLogin({ _sentPass: true, __screen: "歡迎你 重複登入 的朋友" });
    noIndicator._tick();
    expect(noIndicator.__sent).toEqual([]);
    expect(noIndicator._answeredDup).toBe(false);

    const withIndicator = makeLogin({ _sentPass: true, __screen: "重複登入 (Y/N)" });
    withIndicator._tick();
    expect(withIndicator.__sent).toEqual(["N\r"]);
  });

  test("duplicate-login answer is one-shot (lingering banner is not re-answered)", () => {
    const al = makeLogin({
      _sentPass: true,
      _answeredDup: true,
      __screen: "您想刪除其他重複登入的連線嗎?[Y/n]"
    });
    al._tick();
    expect(al.__sent).toEqual([]);
  });

  test("error-attempt prompt → answers 'n' once", () => {
    const al = makeLogin({ _sentPass: true, __screen: "您要刪除以上錯誤嘗試的記錄嗎?[Y/n]" });
    al._tick();
    expect(al.__sent).toEqual(["n\r"]);
    expect(al._answeredErr).toBe(true);
  });

  test("error-attempt answer is one-shot", () => {
    const al = makeLogin({
      _sentPass: true,
      _answeredErr: true,
      __screen: "您要刪除以上錯誤嘗試的記錄嗎?[Y/n]"
    });
    al._tick();
    expect(al.__sent).toEqual([]);
  });

  test("welcome / press-any-key screen advances when skipWelcome is on", () => {
    const al = makeLogin({ _sentPass: true, __screen: "請按任意鍵繼續" });
    al._tick();
    expect(al.__sent).toEqual([" "]);
  });

  test("welcome screen is NOT advanced when skipWelcome is off", () => {
    const al = makeLogin({ _sentPass: true, _skipWelcome: false, __screen: "請按任意鍵繼續" });
    al._tick();
    expect(al.__sent).toEqual([]);
  });

  // mbbsd.c#welcome_msg 把「歡迎您再度拜訪…」印在 t_lines-4，再 pressanykey()＝vmsg(NULL)，提示恆在
  // 底列（vtuikit.c#vshowmsg 的 move(b_lines, 0)）。按完只清底列 ⇒ 歡迎列會留到下一次清畫面。
  const WELCOME_ROW = "      歡迎您再度拜訪，上次您是從 1.2.3.4 連往本站。";
  const screen24 = (rows) => Array.from({ length: 24 }, (_, r) => (rows[r] || "").padEnd(80)).join("\n");

  test("歡迎頁（welcome_msg 的真實版面）→ 送一個空白", () => {
    const al = makeLogin({
      _sentPass: true,
      __screen: screen24({ 20: WELCOME_ROW, 23: " ▄▄▄▄▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄▄▄▄▄ " })
    });
    al._tick();
    expect(al.__sent).toEqual([" "]);
  });

  test("vmsg 橫幅（右靠 [按任意鍵繼續]）→ 送一個空白", () => {
    const al = makeLogin({
      _sentPass: true,
      __screen: screen24({ 20: WELCOME_ROW, 23: " ◆ 您保存信件數目 250 超出上限 200, 請整理      [按任意鍵繼續]" })
    });
    al._tick();
    expect(al.__sent).toEqual([" "]);
  });

  // 送出去的空白會進輸入欄，使用者再打 y 就變成「 y」⇒ 被當成不要。
  for (const [name, rows] of [
    [
      "新看板詢問（mbbsd.c#user_login）",
      { 20: WELCOME_ROW, 23: "找到 13 個新看板，確定要加入我的最愛嗎？[y/N]" },
    ],
    [
      "進站公告裡剛好有「按任意鍵」",
      { 3: "看完請按任意鍵繼續", 20: WELCOME_ROW, 23: "找到 13 個新看板，確定要加入我的最愛嗎？[y/N] y" },
    ],
    [
      "未完成文章（edit.c#restore_backup，提問在上方、下面是文章內容）",
      { 1: "您有一篇文章尚未完成，(S)寫入暫存檔 (Q)算了？[S] ", 5: "請按任意鍵", 8: "內文" },
    ],
    [
      "一列裡同時有 y/N 與按任意鍵",
      { 23: " ◆ 確定嗎？ (y/N):      [按任意鍵繼續]" },
    ],
    ["按完之後 server 還沒畫下一頁", { 20: WELCOME_ROW }],
  ]) {
    test("沒有在等「任意鍵」就不送：" + name, () => {
      const al = makeLogin({ _sentUser: true, _sentPass: true, __screen: screen24(rows) });
      al._tick();
      expect(al.__sent).toEqual([]);
      expect(al.__stopped).toBe(false);
    });
  }

  test("reaching the main menu migrates then stops", () => {
    const al = makeLogin({ _sentPass: true, __screen: "【主功能表】" });
    al._tick();
    expect(al.__migrated).toBe(true);
    expect(al.__stopped).toBe(true);
    expect(al.__sent).toEqual([]);
  });

  // 超額信箱（mbbsd.c#check_mailbox_quota）：登入後 PTT 不進主功能表，先 vmsg「您保存信件數目
  // N 超出上限 M, 請整理」再直接 m_read() 進信件列表；遠超上限（upstream babcbce 起 15 倍，
  // 舊版 50 倍）時使用者離開信件列表會再 vmsg「遠超出上限」並再進一次。進了信件列表＝登入流程
  // 已完成、之後是使用者自己在操作 ⇒ 收手。沒收手時 90 秒內每個「任意鍵」都被代按：那則提醒
  // 使用者看不到（只覺得「怎麼離不開信箱」），也會跟使用者自己按的鍵重複送。
  test("登入後被帶進信件列表（超額信箱）⇒ 視同登入完成：記帳密並收手", () => {
    const al = makeLogin({ _sentPass: true, __screen: MAIL_LIST_ROWS.join("\n") });
    al._tick();
    expect(al.__migrated).toBe(true);
    expect(al.__stopped).toBe(true);
    expect(al.__sent).toEqual([]);
  });

  test("收手後離開信件列表的「遠超出上限, 請整理」由使用者自己按", () => {
    const al = makeLogin({ _sentPass: true, __screen: MAIL_LIST_ROWS.join("\n") });
    al._tick();
    al.__screen = "您保存信件數目 3500 遠超出上限 200, 請整理\n請按任意鍵繼續";
    al._lastActionAt = 0;
    if (!al._done) al._tick();
    expect(al.__sent).toEqual([]);
  });

  test("登入途中的「超出上限, 請整理」提示照舊代按（skipWelcome）", () => {
    const al = makeLogin({
      _sentPass: true,
      __screen: "您保存信件數目 250 超出上限 200, 請整理\n請按任意鍵繼續"
    });
    al._tick();
    expect(al.__sent).toEqual([" "]);
    expect(al.__stopped).toBe(false);
  });

  test("只有底列像信件列表（缺欄位標題列）⇒ 不當成信件列表", () => {
    const rows = MAIL_LIST_ROWS.slice();
    rows[2] = " ".repeat(80);
    const al = makeLogin({ _sentPass: true, __screen: rows.join("\n") });
    al._tick();
    expect(al.__stopped).toBe(false);
  });

  // 官方 include/common.h：
  //   ERR_PASSWD "密碼不對喔！請檢查帳號及密碼大小寫有無輸入錯誤。"
  //   ERR_UID    "這裡沒有這個人啦！"
  // 這兩條都必須讓 AutoLogin 收手（避免重試觸發帳號鎖定／空轉到 timeout）。
  // 舊版寫的「密碼或代號錯誤」「無法登入」在官方 source 裡**不存在**。
  test("ERR_PASSWD 全文 → stops without retrying (avoids lockout loops)", () => {
    const al = makeLogin({
      _sentPass: true,
      __screen: "密碼不對喔！請檢查帳號及密碼大小寫有無輸入錯誤。"
    });
    al._tick();
    expect(al.__stopped).toBe(true);
    expect(al.__sent).toEqual([]);
  });

  // mbbsd.c 登入迴圈：is_validuserid(uid) 失敗 → outs(err_uid) 後 continue，
  // **不會**再問密碼 → 沒有這條就一路空轉到 timeout。
  test("ERR_UID（帳號格式不合法，不會再問密碼）→ stops", () => {
    const al = makeLogin({ _sentUser: true, __screen: "這裡沒有這個人啦！" });
    al._tick();
    expect(al.__stopped).toBe(true);
    expect(al.__sent).toEqual([]);
  });

  // passwd_require_secure_connection：同樣 continue 回帳號輸入，不問密碼。
  test("只能使用安全連線 → stops", () => {
    const al = makeLogin({
      _sentUser: true,
      __screen: "抱歉，此帳號已設定為只能使用安全連線(如ssh)登入。"
    });
    al._tick();
    expect(al.__stopped).toBe(true);
    expect(al.__sent).toEqual([]);
  });

  // daemon/logind/logind.c#auth_start：LOCKED／UNAVAILABLE／INVALID_ID 都是在 row 22 印一句話，
  // 再把代號 prompt（row 21）清空重畫（auth_fail → draw_userid_prompt）。
  const LOGIND_PROMPT = "請輸入代號，或以 guest 參觀，或以 new 註冊: ";
  const LOGIND_FAILS = {
    ACCOUNT_LOCKED_MSG: "密碼錯誤次數過多，帳號暫時鎖定，請稍後再試。",
    PERSON_FAIL_MSG: "帳號系統維護中，暫時無法登入，請稍後再試。",
    USERID_EMPTY_MSG: "請重新輸入。",
  };
  for (const [name, msg] of Object.entries(LOGIND_FAILS)) {
    test("logind 退回代號（" + name + "）→ stops", () => {
      const al = makeLogin({ _sentUser: true, _sentPass: true, __screen: LOGIND_PROMPT + "\n" + msg });
      al._tick();
      expect(al.__stopped).toBe(true);
      expect(al.__sent).toEqual([]);
    });

    test("收手後使用者手動登入別的帳號（" + name + "）→ 不代答、不記帳密", () => {
      const al = makeLogin({ _sentUser: true, _sentPass: true, __screen: LOGIND_PROMPT + "\n" + msg });
      for (const screen of [
        al.__screen,
        LOGIND_PROMPT + "accountb\n請輸入您的密碼: ",
        "您想刪除其他重複登入的連線嗎？[Y/n]",
        "請按任意鍵繼續",
        "【主功能表】",
      ]) {
        al.__screen = screen;
        al._lastActionAt = 0;
        if (!al._done) al._tick(); // _poll 收手後不再跑 _tick
      }
      expect(al.__sent).toEqual([]);
      expect(al.__migrated).toBe(false);
    });
  }

  // 短字串單獨出現不算：歡迎畫面／公告可能寫到，「驗證碼錯誤！請確認後重新輸入。」（TFA_FAIL_MSG）
  // 也很像。誤認就會中途丟下使用者。
  for (const [name, screen, sentPass] of [
    ["請重新輸入。但沒有代號 prompt", "請重新輸入。", true],
    ["請重新輸入。夾在別的句子裡", LOGIND_PROMPT + "\n格式不符請重新輸入。謝謝", true],
    ["2FA 的重新輸入", LOGIND_PROMPT + "\n驗證碼錯誤！請確認後重新輸入。", true],
    ["歡迎畫面公告寫到維護", "公告：帳號系統維護中，造成不便\n" + LOGIND_PROMPT, true],
    ["還沒送密碼", LOGIND_PROMPT + "\n帳號系統維護中，暫時無法登入，請稍後再試。", false],
  ]) {
    test("不是登入失敗 → 不收手：" + name, () => {
      const al = makeLogin({ _sentUser: true, _sentPass: sentPass, __screen: screen });
      al._tick();
      expect(al.__stopped).toBe(false);
      expect(al.__sent).toEqual([]);
    });
  }

  test("throttles repeatable prompts within the action cooldown", () => {
    const al = makeLogin({ _lastActionAt: Date.now(), __screen: "請輸入代號" });
    al._tick();
    expect(al.__sent).toEqual([]);
  });

  test("does nothing while not connected", () => {
    const al = makeLogin({ __screen: "請輸入代號" });
    al._app.connectState = 0;
    al._tick();
    expect(al.__sent).toEqual([]);
  });
});

describe("PTT 的登入封鎖畫面（login_block.js）", () => {
  const BLOCK = "[PTT DDoS/BOT 偵測系統] 偵測到連線異常/不當連續登入行為！\n帳號 testuser 已被暫時禁止登入。";

  test("看到封鎖畫面 ⇒ 一個鍵都不送、本頁之後不再自動登入", async () => {
    const al = makeLogin();
    al.stop = AutoLogin.prototype.stop;
    al.__screen = BLOCK + "\n請輸入代號，或以 guest 參觀，或以 new 註冊:";
    al._tick();
    expect(al.__sent).toEqual([]);
    expect(al.isSuspended()).toBe(true);
    al._app.debugRecorder = { log: vi.fn() };
    await al.start(); // 重新連線
    expect(al.__sent).toEqual([]);
    expect(al._timer || null).toBeNull();
    expect(al._app.debugRecorder.log).toHaveBeenCalledWith("autoLogin.suspended");
  });
});

// 使用者在主功能表馬上按了鍵（不到一次輪詢的時間）：主功能表一閃而過，輪詢沒看到就會繼續代按「按任意鍵」。
describe("畫面靜止時也看一次登入完了沒", () => {
  const PAUSE = " ◆ 留言已修改。                                     [按任意鍵繼續]";
  function watching(overrides) {
    const listeners = [];
    const al = makeLogin(overrides);
    al._done = false;
    al._app.buf = { addEventListener: (type, fn) => listeners.push([type, fn]), getRowText: () => al.__screen };
    al._watchSettle();
    al._watchSettle(); // 每次連線 start() 都會叫，只掛一條
    expect(listeners.map((l) => l[0])).toEqual(["screenSettled"]);
    return { al, settle: (screen) => ((al.__screen = screen), listeners[0][1]()) };
  }

  test("主功能表一靜止就收手，之後的「按任意鍵」留給使用者", () => {
    const { al, settle } = watching({ _sentUser: true, _sentPass: true });
    settle("【主功能表】                 批踢踢實業坊");
    expect(al.__stopped).toBe(true);
    expect(al.__migrated).toBe(true);
    al.__screen = PAUSE;
    al._poll();
    expect(al.__sent).toEqual([]);
  });

  // 測試站的寄信測試抓到的：主功能表還沒靜止，下一個鍵就送出去了，「信件已寄出」被按掉。
  test("主功能表還沒靜止就換頁了也收手", () => {
    const { al, settle } = watching({ _sentUser: true, _sentPass: true });
    al.__screen = "【主功能表】                 批踢踢實業坊";
    al.noteScreen();
    expect(al.__stopped).toBe(true);
    settle(" ◆ 信件已寄出                                       [按任意鍵繼續]");
    expect(al.__sent).toEqual([]);
  });

  test("還在登入的畫面不收手；上一條連線的殘影不算", () => {
    const { al, settle } = watching({ _sentUser: true, _sentPass: true });
    al.__screen = "請按任意鍵繼續";
    al.noteScreen();
    expect(al.__stopped).toBe(false);
    settle("請按任意鍵繼續");
    expect(al.__stopped).toBe(false);
    al._residue = true;
    settle("【主功能表】                 批踢踢實業坊");
    al.noteScreen();
    expect(al.__stopped).toBe(false);
  });
});
