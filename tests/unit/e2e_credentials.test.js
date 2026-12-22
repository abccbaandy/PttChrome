import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertCredentials,
  assertRecordCassetteCredentials,
} from "../e2e/helpers/credentials";
import { login } from "../e2e/helpers/ptt";

// PTT 已沒有 guest（logind 只回「請改用網頁版」）⇒ 沒帳密就登不進去。
// 必須在開站（＝連 PTT）之前就報「缺帳密」，不可退回 guest 去撞一次登入。

const read = (rel) =>
  fs.readFileSync(path.join(import.meta.dirname, "..", "e2e", rel), "utf8");

describe("assertCredentials", () => {
  test("帳密齊全 → 放行", () => {
    expect(() =>
      assertCredentials({ PTT_USER: "someone", PTT_PASS: "pw" })
    ).not.toThrow();
  });

  test.each([
    ["都沒給", {}],
    ["只有帳號", { PTT_USER: "someone" }],
    ["只有密碼", { PTT_PASS: "pw" }],
    ["帳號寫 guest", { PTT_USER: "Guest", PTT_PASS: "pw" }],
  ])("%s → 明講缺帳密", (_name, env) => {
    expect(() => assertCredentials(env)).toThrow(/PTT_USER\/PTT_PASS/);
  });
});

describe("assertRecordCassetteCredentials", () => {
  const missing = path.join(os.tmpdir(), "pttchrome-no-such-creds.json");
  let dir;
  let file;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pttchrome-creds-"));
    file = path.join(dir, "creds.json");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test("env 有帳密但沒明確允許 → 不默默用使用者的帳號", () => {
    expect(() =>
      assertRecordCassetteCredentials(
        { PTT_USER: "someone", PTT_PASS: "pw" },
        missing
      )
    ).toThrow(/RECORD_ALLOW_LOGIN/);
  });

  test("RECORD_ALLOW_LOGIN + env 帳密 → 放行；缺帳密照樣擋", () => {
    expect(() =>
      assertRecordCassetteCredentials(
        { RECORD_ALLOW_LOGIN: "1", PTT_USER: "someone", PTT_PASS: "pw" },
        missing
      )
    ).not.toThrow();
    expect(() =>
      assertRecordCassetteCredentials({ RECORD_ALLOW_LOGIN: "1" }, missing)
    ).toThrow(/PTT_USER\/PTT_PASS/);
  });

  test("憑證檔優先於 env，內容寫回 env 供登入流程讀", () => {
    fs.writeFileSync(file, JSON.stringify({ user: "filed", pass: "fpw" }));
    const env = { PTT_USER: "someone", PTT_PASS: "pw" };
    assertRecordCassetteCredentials(env, file);
    expect(env).toEqual({ PTT_USER: "filed", PTT_PASS: "fpw" });
  });

  test("憑證檔壞掉 → 報錯但不洩漏檔案內容", () => {
    fs.writeFileSync(file, '{"user":"filed","pass":secret-pw}');
    let message = "";
    try {
      assertRecordCassetteCredentials({}, file);
    } catch (e) {
      message = e.message;
    }
    expect(message).toMatch(/不是合法 JSON/);
    expect(message).not.toMatch(/secret|filed/);
  });
});

test("login() 沒帳密時一個 byte 都不送、連畫面都不讀", async () => {
  vi.stubEnv("PTT_USER", "");
  vi.stubEnv("PTT_PASS", "");
  const page = { evaluate: vi.fn() };
  try {
    await expect(login(page)).rejects.toThrow(/PTT_USER\/PTT_PASS/);
    expect(page.evaluate).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

test("preflight 在開站之前檢查帳密，且 E2E_SKIP_PREFLIGHT 跳不過", () => {
  const src = read("preflight.setup.js");
  const at = src.indexOf("assertCredentials(process.env)");
  expect(at).toBeGreaterThan(-1);
  expect(src.indexOf("assertRecordCassetteCredentials(process.env)")).toBeGreaterThan(-1);
  expect(at).toBeLessThan(src.indexOf("test.skip("));
  expect(at).toBeLessThan(src.indexOf("page.goto("));
});
