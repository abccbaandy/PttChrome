// 測試站上的另一個人（docs/ptt-test-site.md）：直接用 TCP 連 mbbsd，不開瀏覽器、登入約半秒。
// 為什麼不用 nest.ctl comment：官方實況（文章裡按 v）的新留言只有 mbbsd 自己寫的才會推給正在看的人
//（mbbsd/post.c#CommentAddRecord 的 ipc_pub），nest.ctl 寫的看的人收不到。
const net = require('node:net');

const big5 = new TextDecoder('big5');
let table = null;
// Node 只會解 Big5，不會編 ⇒ 反查表。
function encode(text) {
  if (!table) {
    table = new Map();
    for (let hi = 0xa1; hi <= 0xf9; hi++)
      for (let lo = 0x40; lo <= 0xfe; lo++) {
        const ch = big5.decode(Uint8Array.of(hi, lo));
        if (ch.length === 1 && ch !== '\ufffd' && !table.has(ch)) table.set(ch, [hi, lo]);
      }
  }
  return Buffer.from([...text].flatMap((ch) => (ch.charCodeAt(0) < 0x80 ? [ch.charCodeAt(0)] : table.get(ch) || [0x3f])));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class SiteUser {
  constructor(id) {
    this.id = id;
    this._got = [];
  }
  // 上次送出之後 PTT 畫的東西（去掉控制碼；只重畫有變的格子，不是整個畫面）。
  seen() {
    // eslint-disable-next-line no-control-regex
    return big5.decode(Buffer.concat(this._got)).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  }
  send(text) {
    this._got = [];
    this.sock.write(Buffer.isBuffer(text) ? text : encode(text));
  }
  async until(re, what = re, ms = 15000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (re.test(this.seen())) return;
    throw new Error(`${this.id}：等不到 ${what}\n${this.seen().slice(-1500)}`);
  }
  async ask(text, re, ms) {
    this.send(text);
    await this.until(re, re, ms);
  }
  static async login(id, pass, port = Number(process.env.PTT_TEST_SITE_PORT)) {
    const u = new SiteUser(id);
    u.sock = net.connect(port, '127.0.0.1');
    u.sock.on('data', (d) => u._got.push(d));
    u.sock.on('error', () => {});
    await u.until(/請輸入代號/);
    await u.ask(id + '\r', /密碼/);
    u.send(pass + '\r');
    for (const end = Date.now() + 20000; Date.now() < end; await sleep(50)) {
      const s = u.seen();
      if (/主功能表/.test(s)) return u;
      if (/重複登入/.test(s)) u.send('\r');
      else if (/任意鍵/.test(s)) u.send(' ');
    }
    throw new Error(`${id} 登不進去：${u.seen().slice(-1500)}`);
  }
  // 進板（已經在板上就重進，才看得到新文章），游標放在最後一篇。
  async openBoardLast(board) {
    this.send('s' + board + '\r');
    for (const end = Date.now() + 15000; ; await sleep(50)) {
      const s = this.seen();
      if (/文章選讀|編號.*標/s.test(s)) break;
      if (/任意鍵/.test(s)) this.send(' ');
      if (Date.now() > end) throw new Error(`${this.id} 進不了 ${board}：${s.slice(-1500)}`);
    }
    this.send('\x1b[4~');
    await sleep(300);
  }
  // 在列表上對游標那一篇留言。一行的走單行輸入，太長或自己換行的走多行文字區（vtuikit.c#vtextarea）。
  static keysFor(text) {
    const cells = [...text].reduce((n, c) => n + (c.charCodeAt(0) < 0x80 ? 1 : 2), 0);
    return cells > 60 || text.includes('\n') ? `X\t${text.replace(/\n/g, '\r')}\x18y\r` : `X${text}\ry\r`;
  }
  async say(text) {
    await this.ask(SiteUser.keysFor(text), /文章列表 +\(\^P\)/);
  }
  // 連發：不等 PTT 回，一次全送。
  burst(texts) {
    this.send(texts.map(SiteUser.keysFor).join(''));
  }
  // 丟水球：使用者名單（^U，已經在名單上就留在那裡）找到那個人，按 w（chat.c#chatmsg_write）。
  async throwWaterball(to, text) {
    if (!this.onUserList) {
      await this.ask('\x15', /休閒聊天/);
      this.onUserList = true;
    }
    await this.ask('s', /請輸入使用者代號/);
    await this.ask(to + '\r', /排序:/); // 找不到的話下一步的「傳給」會等不到
    await this.ask('w', new RegExp('傳給' + to));
    await this.ask(text + '\r', /\[Y\/n\]/);
    await this.ask('\r', /休閒聊天/); // 「訊息送出去了」馬上被重畫蓋掉，看不到
  }
  close() {
    this.sock.destroy();
  }
}

module.exports = { SiteUser };
