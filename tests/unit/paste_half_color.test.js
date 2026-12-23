// 一字雙色：複製含色碼的內容 → 貼進 PTT 編輯器，字一個都不能少，每個半格的顏色都要跟原畫面一樣。
// PTT 一次收一整個字（io.c#vkey_read），所以色碼不能夾在字的兩個 byte 中間，改用 SGR 66。
import { TermBuf } from "../../src/js/term_buf";
import { AnsiParser } from "../../src/js/ansi_parser";
import { ansiHalfColorConv, normalizePasteText, u2b, b2u } from "../../src/js/string_util";
import { big5ToUtf8Wire } from "../../src/js/wire_charset";
import { loadBig5Tables } from "./helpers/load_big5_tables";

loadBig5Tables();

const ESC = "\x1b";

function screenOf(bytes) {
  const buf = new TermBuf(80, 24);
  buf.setView({ update() {}, updateCursorPos() {}, refreshCursorVisibility() {}, blinkOn: false, charset: "big5" });
  buf.useMouseBrowsing = false;
  new AnsiParser(buf).feed(bytes);
  buf.updateCharAttr();
  clearTimeout(buf.timerUpdate);
  if (buf._settleTimer) clearTimeout(buf._settleTimer);
  return buf;
}

const cells = (buf, n) =>
  buf.lines[0].slice(0, n).map((c) => [c.ch, c.fg, c.bg, !!c.bright, !!c.blink, !!c.invert, !!c.underLine].join(","));

// io.c#vkey_read（Big5）＋ edit.c#vedit2：全形字整個插入、^U 插入 ESC、可印字照插，其餘不進內文。
function editorBytes(wire) {
  let out = "";
  for (let i = 0; i < wire.length; ++i) {
    const c = wire.charCodeAt(i);
    if (c >= 0x80) {
      const b = wire.charCodeAt(i + 1);
      if (!(b >= 0x40 && b !== 0xff)) continue; // 前半丟掉，b 留給下一輪
      out += wire.substr(i, 2);
      ++i;
    } else if (c === 0x15) out += ESC;
    else if (c >= 0x20 && c < 0x7f) out += wire.charAt(i);
  }
  return out;
}

// pfterm.c#fterm_param 的 66：66 之前的參數先生效＝前半，之後的參數＝後半。
// TermBuf 不畫 66 ⇒ 攤回「前半 色碼 後半」再餵給它比對。
const expandSgr66 = (bytes) =>
  bytes.replace(/\x1b\[(?:([0-9;]*);)?66(?:;([0-9;]*))?m([\x81-\xfe])([\x40-\xfe])/g, (_, pre, post, lead, trail) =>
    (pre ? ESC + "[" + pre + "m" : "") + lead + (post === undefined ? "" : ESC + "[" + post + "m") + trail
  );

const pasteWire = (text) => ansiHalfColorConv(u2b(normalizePasteText(text, 0)));

// 字的兩個 byte 中間夾一段色碼（PTT 的 Big5 畫面就是這樣送一字雙色）。
const split = (ch, sgr) => u2b(ch)[0] + ESC + "[" + sgr + "m" + u2b(ch)[1];

describe("複製 → 貼進編輯器 → 重新顯示", () => {
  test.each([
    ["中間一個，後面的字維持後半色", ESC + "[31m" + u2b("甲") + split("中", "1;32") + u2b("文字") + ESC + "[m" + u2b("尾"), 10],
    ["連續三個", ESC + "[31m" + split("中", "33") + split("文", "44") + split("字", "1;5;36") + ESC + "[m" + u2b("尾"), 8],
    ["後半是重設", ESC + "[1;33;44m" + split("中", "") + u2b("文"), 4],
    ["後半重設再上色", ESC + "[1;33;44m" + split("中", "0;31") + u2b("文") + "ab", 6],
    ["前半預設色、整列第一個字", split("中", "7;35") + "x", 3],
  ])("%s", (_n, bytes, n) => {
    const original = screenOf(bytes);
    const copied = original.getText(0, 0, n, true, true, false);
    const wire = pasteWire(copied);
    expect(wire).toContain("\x15[66;");
    expect(cells(screenOf(expandSgr66(editorBytes(wire))), n)).toEqual(cells(original, n));
  });
});

describe("ansiHalfColorConv", () => {
  test("色碼移到字前面，字的兩個 byte 相連", () => {
    expect(b2u(pasteWire(ESC + "[1;32;50m中"))).toBe("\x15[66;1;32m中");
    expect(b2u(pasteWire(ESC + "[;50m中"))).toBe("\x15[66;m中");
  });

  test.each([
    ["本來就是 66", ESC + "[66;31m中" + ESC + "[1;37;66;33m文"],
    ["一般色碼", ESC + "[1;31m中" + ESC + "[m文"],
    ["沒有色碼", "中文 [1;50m"],
    ["後面是半形字", ESC + "[31;50mab"],
  ])("%s：原樣通過", (_n, text) => {
    expect(b2u(pasteWire(text))).toBe(text.replaceAll(ESC, "\x15"));
  });

  test("UTF-8 線路也是同一串 SGR 66", () => {
    const utf8 = String.fromCharCode(...new TextEncoder().encode("中"));
    expect(big5ToUtf8Wire(pasteWire(ESC + "[31;50m中"))).toBe("\x15[66;31m" + utf8);
  });
});
