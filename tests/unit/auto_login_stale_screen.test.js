// 重連時的畫面殘影不拿來判斷（src/js/auto_login.js#noteData／_residue）。
//
// TermBuf 一個頁面只建一次、連線時不清畫面 ⇒ 新連線剛開始時畫面還是上一條連線留下的那一頁。
// server 端的順序（daemon/logind/logind.c）：
//   listen_cb          accept 當下先 write 一段 INSCREEN（`\r\n【…】◎(…) \r\n`，**不清畫面**）
//   login_ctx_activate 之後才 draw_text_screen → _mt_clear（ESC[H ESC[2J）＋歡迎畫面＋代號 prompt
// 所以「收到過資料」還不算新畫面，要等到清畫面。
//
// 用真的 AnsiParser＋TermBuf 餵 Big5 位元組，只有 App 是假的。
import { AutoLogin, _resetSessionCredentialForTest } from "../../src/js/auto_login";
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { u2b } from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { DEFAULT_PREFS } from "../../src/js/pref_storage";

const ESC = "\x1b";
const CLEAR = ESC + "[H" + ESC + "[2J";
const at = (row, text) => ESC + "[" + row + ";1H" + ESC + "[K" + text;
const INSCREEN = ESC + "[m\r\n【批踢踢實業坊】◎(ptt.cc, 127.0.0.1) \r\n";
const PROMPT = "請輸入代號，或以 guest 參觀，或以 new 註冊: ";
const WELCOME = ESC + "[m" + CLEAR + "歡迎光臨" + at(21, PROMPT);
const PASSWD = at(22, "請輸入您的密碼: ");
const MENU = CLEAR + "【主功能表】              批踢踢實業坊";
const BLOCK_1 = "[PTT DDoS/BOT 偵測系統] 偵測到連線異常/不當連續登入行為！";
const BLOCK_2 = "帳號 xxx 已被暫時禁止登入。";
const ARTICLE = CLEAR + "作者  someone  看板  Test\r\n標題  [問題] 請教\r\n\r\n內文" + at(24, "  瀏覽 第 1/1 頁 (100%)");
const QUOTED_BLOCK = CLEAR + "作者  someone  看板  Test\r\n\r\n: " + BLOCK_1 + "\r\n: " + BLOCK_2;

const USER = "testuser";
const LOGIN_KEYS = [USER + "\r", "pw\r"];

let saved;
beforeAll(() => loadBig5Tables());
beforeEach(() => {
  vi.useFakeTimers();
  saved = { window: globalThis.window, localStorage: globalThis.localStorage };
  const m = new Map([
    ["pttchrome.pref.v1", JSON.stringify({ values: { ...DEFAULT_PREFS, autoLogin: true, autoLoginSkipWelcome: true } })],
  ]);
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
  globalThis.window = globalThis;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  _resetSessionCredentialForTest();
  Object.assign(globalThis, saved);
});

// 假 App：接線順序與 App.onConnect／onData／onClose 相同。
function makeApp() {
  const buf = new TermBuf(80, 24);
  buf.setView({
    update() {},
    updateCursorPos() {},
    refreshCursorVisibility() {},
    blinkOn: false,
    charset: "big5",
  });
  buf.useMouseBrowsing = false;
  const parser = new AnsiParser(buf);
  const sent = [];
  const app = { connectState: 0, sendData: (s) => sent.push(s), buf };
  const al = new AutoLogin(app);
  al.setSessionCredential(USER, "pw", "");
  al._maybeMigrate = vi.fn();
  return {
    al,
    sent,
    connect() {
      app.connectState = 1;
      return al.start();
    },
    recv(text) {
      const bytes = u2b(text);
      if (al.noteData) al.noteData(bytes);
      parser.feed(bytes);
    },
    close() {
      app.connectState = 2;
      if (al.noteClosed) al.noteClosed();
    },
    wait: (ms) => vi.advanceTimersByTime(ms),
  };
}

// 登入到主功能表，再把畫面換成 screen 後斷線。
async function loginThenDropAt(app, screen) {
  await app.connect();
  app.recv(WELCOME);
  app.wait(2000);
  app.recv(PASSWD);
  app.wait(2000);
  app.recv(MENU);
  app.wait(2000);
  if (screen) app.recv(screen);
  app.close();
  app.sent.length = 0;
  app.al._maybeMigrate.mockClear();
}

async function expectFullLogin(app) {
  app.recv(WELCOME);
  app.wait(3000);
  expect(app.sent).toEqual(LOGIN_KEYS.slice(0, 1));
  app.recv(PASSWD);
  app.wait(3000);
  expect(app.sent).toEqual(LOGIN_KEYS);
  app.recv(MENU);
  app.wait(3000);
  expect(app.sent).toEqual(LOGIN_KEYS);
  expect(app.al._maybeMigrate).toHaveBeenCalledTimes(1);
  expect(app.al._done).toBe(true);
}

describe("首次開站", () => {
  test("照常送一次帳號、一次密碼，到主功能表收手", async () => {
    const app = makeApp();
    await app.connect();
    app.recv(INSCREEN);
    app.wait(1000);
    expect(app.sent).toEqual([]);
    await expectFullLogin(app);
  });

  test("封鎖畫面 ⇒ 不送鍵、本頁停手", async () => {
    const app = makeApp();
    await app.connect();
    app.recv(CLEAR + BLOCK_1 + "\r\n" + BLOCK_2);
    app.wait(3000);
    expect(app.sent).toEqual([]);
    expect(app.al.isSuspended()).toBe(true);
  });
});

describe("畫面一靜止就回答，不等輪詢", () => {
  const ANY = at(24, " ▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄ ");
  const QUICK = 150; // 一次 settle 夠了，遠不到輪詢（500）與間隔（900）

  test("帳號、密碼、按任意鍵每一步都馬上送；同一個畫面不連送兩次", async () => {
    const app = makeApp();
    await app.connect();
    for (const [screen, key] of [[WELCOME, USER + "\r"], [PASSWD, "pw\r"], [CLEAR + "公告一" + ANY, " "], [CLEAR + "公告二" + ANY, " "]]) {
      app.sent.length = 0;
      app.recv(screen);
      app.wait(QUICK);
      expect(app.sent).toEqual([key]);
      // 只移了游標、內容沒變：PTT 還沒回應剛才那個鍵。
      app.recv(ESC + "[24;1H" + ESC + "[24;80H");
      app.wait(QUICK);
      expect(app.sent).toEqual([key]);
    }
    app.sent.length = 0;
    app.recv(MENU);
    app.wait(QUICK);
    expect(app.sent).toEqual([]);
    expect(app.al._done).toBe(true);
  });

  test("公告裡有「密碼」兩個字、密碼提示還沒出來 ⇒ 先不送密碼", async () => {
    const app = makeApp();
    await app.connect();
    app.recv(CLEAR + "公告：請定期更換密碼" + at(21, PROMPT));
    app.wait(QUICK);
    app.recv(USER); // 帳號的回顯
    app.wait(QUICK);
    expect(app.sent).toEqual([USER + "\r"]);
    app.recv(PASSWD);
    app.wait(QUICK);
    expect(app.sent).toEqual(LOGIN_KEYS);
  });
});

describe("畫面一靜止就回答：少見的登入畫面", () => {
  const ANY = at(24, " ▄▄▄▄▄▄▄▄ 請按任意鍵繼續 ▄▄▄▄▄▄▄▄ ");
  const QUICK = 150;
  const loggedIn = async () => {
    const app = makeApp();
    await app.connect();
    for (const s of [WELCOME, PASSWD]) {
      app.recv(s);
      app.wait(QUICK);
    }
    expect(app.sent).toEqual(LOGIN_KEYS);
    app.sent.length = 0;
    return app;
  };

  // pfterm 只送有變的字、由上往下；網路卡住超過一次 settle，底列還是上一頁的「按任意鍵」。
  test("下一頁畫到一半卡住 ⇒ 不替使用者按掉；畫完是要他自己看的就收手", async () => {
    const app = await loggedIn();
    app.recv(CLEAR + "公告" + ANY);
    app.wait(QUICK);
    expect(app.sent).toEqual([" "]);
    app.recv(at(5, "抱歉，你的"));
    app.wait(QUICK);
    expect(app.sent).toEqual([" "]);
    app.recv(at(1, "停權通知  部份功能已被暫停使用") + ESC + "[24;79H");
    app.wait(3000);
    expect(app.sent).toEqual([" "]);
    expect(app.al._done).toBe(true);
  });

  test("重複登入、錯誤嘗試紀錄：只答一次，之後 PTT 想幾秒都不再送", async () => {
    const app = await loggedIn();
    app.recv(at(21, "注意: 您有其它連線已登入此帳號。") + at(23, "您想刪除其他重複登入的連線嗎？[Y/n] "));
    app.wait(QUICK);
    expect(app.sent).toEqual(["Y\r"]);
    app.recv("Y");
    app.wait(6000);
    expect(app.sent).toEqual(["Y\r"]);
    app.recv(CLEAR + "錯誤嘗試 10.0.0.1" + at(24, "您要刪除以上錯誤嘗試的記錄嗎? "));
    app.wait(QUICK);
    expect(app.sent).toEqual(["Y\r", "n\r"]);
    app.recv("n");
    app.wait(6000);
    expect(app.sent).toEqual(["Y\r", "n\r"]);
  });

  test("密碼錯、系統維護 ⇒ 馬上收手，之後的鍵盤都是使用者的", async () => {
    for (const why of ["密碼不對或無此帳號。", "帳號系統維護中，暫時無法登入，請稍後再試。"]) {
      const app = await loggedIn();
      app.al._onRejected = vi.fn();
      app.recv(at(23, "正在檢查帳號與密碼..."));
      app.wait(2000);
      app.recv(at(23, why) + at(21, PROMPT));
      app.wait(QUICK);
      expect(app.sent).toEqual([]);
      expect(app.al._done).toBe(true);
      expect(app.al._onRejected).toHaveBeenCalledTimes(1);
    }
  });
});

// 測試站的寄信、評分測試抓到的：主功能表還沒靜止，下一個鍵就送出去了，「信件已寄出」「已推」被按掉。
describe("主功能表一畫出來就收手，不等靜止", () => {
  test("馬上換到別頁 ⇒ 之後的「按任意鍵」不替使用者按", async () => {
    const app = makeApp();
    await app.connect();
    for (const s of [WELCOME, PASSWD]) {
      app.recv(s);
      app.wait(150);
    }
    app.sent.length = 0;
    app.recv(MENU);
    app.wait(35); // 畫上螢幕了，還沒到一次 settle
    app.recv(CLEAR + "【電子郵件】" + at(24, " ◆ 信件已寄出                          [按任意鍵繼續]"));
    app.wait(3000);
    expect(app.sent).toEqual([]);
    expect(app.al._done).toBe(true);
  });
});

describe("重連：上一條連線留下的畫面不算數", () => {
  for (const [name, stale] of [
    ["主功能表", null],
    ["文章", ARTICLE],
    ["引用封鎖畫面的文章", QUOTED_BLOCK],
  ]) {
    test("斷線在" + name + " ⇒ 登入畫面到了才送帳密，且只送一次", async () => {
      const app = makeApp();
      await loginThenDropAt(app, stale);
      await app.connect();
      app.wait(3000);
      expect(app.al.isSuspended()).toBe(false);
      expect(app.al._maybeMigrate).not.toHaveBeenCalled();
      // 前導字串不清畫面 ⇒ 殘影還在。
      app.recv(INSCREEN);
      app.wait(3000);
      expect(app.sent).toEqual([]);
      expect(app.al.isSuspended()).toBe(false);
      await expectFullLogin(app);
    });
  }

  test("斷線在代號 prompt ⇒ 新連線的代號 prompt 出現前不送帳號，之後照常登入", async () => {
    const app = makeApp();
    await app.connect();
    app.recv(WELCOME);
    app.close();
    await app.connect();
    app.wait(3000);
    expect(app.sent).toEqual([]);
    await expectFullLogin(app);
  });

  test("斷線在密碼 prompt ⇒ 不拿殘影裡的 prompt 送帳密（密碼會被打進代號欄）", async () => {
    const app = makeApp();
    await app.connect();
    app.recv(WELCOME + PASSWD);
    app.close();
    app.sent.length = 0;
    await app.connect();
    app.wait(5000);
    expect(app.sent).toEqual([]);
    await expectFullLogin(app);
  });

  test("快速重連（還沒收到資料又斷一次）⇒ 只有最後那條連線送帳密", async () => {
    const app = makeApp();
    await loginThenDropAt(app, null);
    const first = app.connect();
    app.close();
    const second = app.connect();
    await Promise.all([first, second]);
    await expectFullLogin(app);
  });

  test("清畫面序列被切成兩包也認得", async () => {
    const app = makeApp();
    await loginThenDropAt(app, ARTICLE);
    await app.connect();
    app.recv(ESC + "[H" + ESC + "[");
    app.recv("2J" + at(21, PROMPT));
    app.wait(3000);
    expect(app.sent).toEqual([USER + "\r"]);
  });

  test("新連線被封鎖 ⇒ 不送鍵、本頁停手，再重連也不登入", async () => {
    const app = makeApp();
    await loginThenDropAt(app, ARTICLE);
    await app.connect();
    app.recv(CLEAR + BLOCK_1 + "\r\n" + BLOCK_2);
    app.wait(3000);
    expect(app.al.isSuspended()).toBe(true);
    app.close();
    await app.connect();
    app.recv(WELCOME);
    app.wait(5000);
    expect(app.sent).toEqual([]);
  });

  test("封鎖訊息沒有先清畫面 ⇒ 一樣停手", async () => {
    const app = makeApp();
    await loginThenDropAt(app, ARTICLE);
    await app.connect();
    app.recv("\r\n" + BLOCK_1 + "\r\n" + BLOCK_2 + "\r\n");
    app.wait(3000);
    expect(app.sent).toEqual([]);
    expect(app.al.isSuspended()).toBe(true);
  });
});

// App.onClose 用它決定斷線提示要不要寫封鎖規則、要不要停手（自動登入沒開也要能問）。
describe("loginBlockSeen：斷線那一刻這條連線有沒有看到封鎖畫面", () => {
  test("登入途中看到 ⇒ true", async () => {
    const app = makeApp();
    await app.connect();
    app.recv(CLEAR + BLOCK_1 + "\r\n" + BLOCK_2);
    app.wait(100); // TermBuf 排的重繪跑過，列文字才解碼
    expect(app.al.loginBlockSeen()).toBe(true);
  });

  test("新連線什麼都還沒畫就斷、或根本沒連上 ⇒ 不看上一條連線留下的文章", async () => {
    const app = makeApp();
    await loginThenDropAt(app, QUOTED_BLOCK);
    expect(app.al.loginBlockSeen()).toBe(false); // 沒連上就又收到 close
    await app.connect();
    app.recv(INSCREEN);
    expect(app.al.loginBlockSeen()).toBe(false);
  });

  test("封鎖訊息沒有先清畫面 ⇒ 也看得到", async () => {
    const app = makeApp();
    await loginThenDropAt(app, ARTICLE);
    await app.connect();
    app.recv("\r\n" + BLOCK_1 + "\r\n" + BLOCK_2 + "\r\n");
    expect(app.al.loginBlockSeen()).toBe(true);
  });
});
