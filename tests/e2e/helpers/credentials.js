'use strict';

// live e2e／record 的帳密檢查。PTT 已沒有 guest（upstream pttbbs 285fd63f 起，logind 只回
// 「請改用網頁版」）⇒ 沒帳密一定登不進去，所以在開站（＝連 PTT）之前就停。
// 呼叫端：preflight.setup.js（整包一次）、helpers/ptt.js#login／autoLoginBoot、record-cassette。
// 守護 tests/unit/e2e_credentials.test.js。

const fs = require('fs');
const path = require('path');

const CREDS_FILE = path.join(__dirname, '..', '.ptt-creds.json');

function assertCredentials(env = process.env) {
  const user = (env.PTT_USER || '').trim();
  if (user && user.toLowerCase() !== 'guest' && env.PTT_PASS) return;
  throw new Error(
    '缺少 PTT 帳密：需要 env PTT_USER/PTT_PASS（PTT 已沒有 guest，沒有帳密登不進去）。尚未連線。\n' +
      '  $env:PTT_USER="你的帳號"; $env:PTT_PASS="你的密碼"; yarn test:e2e'
  );
}

// record:cassette 的產物會進公開 repo ⇒ 用真實帳號要明確允許：憑證檔（gitignored）或
// RECORD_ALLOW_LOGIN=1。憑證檔優先，內容寫回 env 供登入與 redact 讀。
function assertRecordCassetteCredentials(env = process.env, file = CREDS_FILE) {
  let allowed = !!env.RECORD_ALLOW_LOGIN;
  if (fs.existsSync(file)) {
    let c;
    try {
      c = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      // 不附原始錯誤：JSON.parse 的訊息會引用檔案內容（可能含密碼）。
      throw new Error('tests/e2e/.ptt-creds.json 不是合法 JSON，應為 {"user","pass"}。尚未連線。');
    }
    if (c.user) env.PTT_USER = c.user;
    if (c.pass) env.PTT_PASS = c.pass;
    allowed = true;
  }
  if (!allowed)
    throw new Error(
      'record:cassette 要明確允許才會用真實帳號：設 RECORD_ALLOW_LOGIN=1＋PTT_USER/PTT_PASS，' +
        '或放 tests/e2e/.ptt-creds.json（{"user","pass"}）。尚未連線。'
    );
  assertCredentials(env);
}

module.exports = { assertCredentials, assertRecordCassetteCredentials };
