// tools/ptt-src-screens/capture.mjs：送鍵 → 收到 driver 回到等鍵（WAIT_MARK）為止＝一幀。用假 driver
// （tests/unit/helpers/fake_ptt_driver.mjs）驗切幀與各種失敗都會變成 CaptureError（失敗的場景不存半套
// fixture、記成降級；全部失敗 generate.sh 才 exit 2）。另守 driver.c／generate.sh 的相容點機制。
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { CaptureError, captureAll, degradedLine, runScene, WAIT_MARK } from "../../tools/ptt-src-screens/capture.mjs";
import { SCENES } from "../../tools/ptt-src-screens/scenes.mjs";

const FAKE = [process.execPath, path.join(__dirname, "helpers/fake_ptt_driver.mjs")];
// frameMaxMs 只是卡死保險：除了「卡死」那條，其餘 case 都不會碰到，結果與機器快慢無關。
const TIMING = { frameMaxMs: 3000 };
const scene = (entry, steps) => ({ file: entry, entry, rows: 24, steps });

test("每一步的輸出（分批 flush 也算）切成一幀，keys／name 照場景", async () => {
  const out = await runScene(FAKE, "seed", scene("echo", [{ name: "start" }, { keys: "q" }, { keys: "\x1b[B", name: "down" }]), TIMING);
  expect(out).toMatchObject({ cols: 80, rows: 24, entry: "echo" });
  expect(out.frames).toEqual([
    { name: "start", keys: "", bytes: "HELLO-SCREEN" },
    { name: null, keys: "q", bytes: "[q]" },
    { name: "down", keys: "\x1b[B", bytes: "[\x1b[B]" },
  ]);
});

test("driver 自己報錯結束 ⇒ CaptureError（即使已經吐了位元組）", async () => {
  await expect(runScene(FAKE, "seed", scene("die", [{ name: "list" }]), TIMING)).rejects.toThrow(CaptureError);
  await expect(runScene(FAKE, "seed", scene("die", [{ name: "list" }]), TIMING)).rejects.toThrow(/enter_board/);
});

test("同一幀的兩段 flush 隔很久（機器忙）⇒ 仍併成同一幀，不靠「多久沒輸出」猜幀尾", async () => {
  const out = await runScene(FAKE, "seed", scene("slow", [{ name: "start" }]), TIMING);
  expect(out.frames).toEqual([{ name: "start", keys: "", bytes: "HELLO-SCREEN" }]);
});

test("driver 吐完位元組之後很久才報錯結束（機器忙）⇒ 仍是 CaptureError，不當成功", async () => {
  await expect(runScene(FAKE, "seed", scene("die-slow", [{ name: "list" }]), TIMING)).rejects.toThrow(/enter_board/);
});

test("driver 一直沒回到等鍵 ⇒ CaptureError（不把半幀存成 fixture）", async () => {
  await expect(runScene(FAKE, "seed", scene("hang", [{ name: "a" }]), { frameMaxMs: 300 })).rejects.toThrow(/沒等到/);
});

test("driver.c 的 WAIT_MARK 跟 capture.mjs 同一串，且 driver 以 --wrap 接住 read／select／poll", () => {
  const dir = path.join(__dirname, "../../tools/ptt-src-screens");
  const c = fs.readFileSync(path.join(dir, "driver.c"), "utf8");
  const lit = c.match(/#define WAIT_MARK "((?:[^"\\]|\\.)*)"/);
  expect(lit).not.toBeNull();
  const unescaped = lit[1].replace(/\\x([0-9a-fA-F]{2})|\\(.)/g, (_, hex, ch) => (hex ? String.fromCharCode(parseInt(hex, 16)) : ch));
  expect(unescaped).toBe(WAIT_MARK);
  // generate.sh 對 driver.o 定義的每個 __wrap_* 都加 --wrap（見 ptt_src_screens_report.test.js「重構無感知」）
  for (const fn of ["read", "select", "poll"]) expect(c).toMatch(new RegExp(`^\\S[^\\n(]*\\b__wrap_${fn}\\(`, "m"));
});

const TOOL_DIR = path.join(__dirname, "../../tools/ptt-src-screens");
const driverC = () => fs.readFileSync(path.join(TOOL_DIR, "driver.c"), "utf8");
const generateSh = () => fs.readFileSync(path.join(TOOL_DIR, "generate.sh"), "utf8");
const noComments = (c) => c.replace(/\/\/.*$/gm, "");
// generate.sh 的 FEATURES：名稱 → { cands, need }
const features = () => {
  const m = generateSh().match(/^FEATURES='\n([\s\S]*?)\n'$/m);
  expect(m, "generate.sh 缺 FEATURES").not.toBeNull();
  return new Map(
    m[1]
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [name, cands, need] = l.split(/\s+/);
        return [name, { cands: cands.split(","), need }];
      }),
  );
};
// driver.c 裡 `#if NAME == v` … 到同層下一個 #elif／#else／#endif 為止的內容（不處理巢狀，夠用）
const branch = (c, name, v) => {
  const m = c.match(new RegExp(`#(?:el)?if ${name} == ${v}\\n([\\s\\S]*?)\\n#(?:elif|else|endif)`));
  expect(m, `driver.c 缺 #if ${name} == ${v}`).not.toBeNull();
  return m[1];
};

// 相容點（upstream 改名／搬家／改簽名）的機制：generate.sh 依序試編 driver.c 挑候選值，都不過＝-1（關）＋降級。
describe("相容點：driver.c 的功能旗標 × generate.sh 的 FEATURES", () => {
  test("每個旗標 driver.c 都有預設 -1（沒給＝關），候選值都有對應分支；關掉時不碰任何 upstream 欄位", () => {
    const c = driverC();
    for (const [name, { cands, need }] of features()) {
      expect(c, `${name} 沒有預設 -1`).toMatch(new RegExp(`#ifndef ${name}\\n#define ${name} -1\\n#endif`));
      expect(need, `${name} 的第三欄`).toMatch(/^(!|\?|[A-Za-z_][A-Za-z0-9_]*)$/);
      for (const v of cands) expect(c, `${name}=${v} 沒有分支`).toMatch(new RegExp(`#(el)?if ${name} (==|>=) ${v}\\b`));
    }
  });

  test("fileheader_t 推文數欄位（rating→score→upvote）：只在 FH_RATING_KIND 各分支裡寫，新到舊依序試", () => {
    const c = driverC();
    expect(features().get("FH_RATING_KIND")).toEqual({ cands: ["3", "2", "1", "0"], need: "!" });
    expect(branch(c, "FH_RATING_KIND", 3)).toMatch(/fh\.upvote = atoi\(f\[3\]\);/);
    expect(branch(c, "FH_RATING_KIND", 2)).toMatch(/fh\.score = atoi\(f\[3\]\);/);
    expect(branch(c, "FH_RATING_KIND", 1)).toMatch(/fh\.rating = atoi\(f\[3\]\);/);
    expect(branch(c, "FH_RATING_KIND", 0)).toMatch(/fh\.recommend = atoi\(f\[3\]\);/);
    const rest = noComments(c).replace(/#if FH_RATING_KIND == 3[\s\S]*?#endif/, "");
    expect(rest).not.toMatch(/\.(recommend|rating|score|upvote|downvote)\b/);
  });

  test("看板／SHM 欄位搬家：nuser 進 brt、bupdate→bnote、touchtime 改名，舊名只在 == 0 分支", () => {
    const c = driverC();
    const f = features();
    for (const n of ["HAS_BRT", "HAS_BNOTE"]) expect(f.get(n), n).toEqual({ cands: ["1", "0"], need: "!" });
    expect(f.get("BH_MODERATORS")).toEqual({ cands: ["2", "1", "0"], need: "!" });
    // 2＝兩個 deprecated_* 都拿掉了：排最後，1／0 都編不過才算（不是降級）
    expect(f.get("HAS_DEPRECATED_TOUCH")).toEqual({ cands: ["1", "0", "2"], need: "!" });
    expect(branch(c, "HAS_DEPRECATED_TOUCH", 2).trim()).toBe("SHM->Ptouchtime = 1;");
    expect(branch(c, "HAS_BRT", 1)).toMatch(/SHM->brt\[bid\]\.nuser = /);
    expect(branch(c, "HAS_BRT", 0)).toMatch(/bh->nuser = /);
    expect(branch(c, "HAS_BNOTE", 1)).toMatch(/\.bnote = 1;/);
    expect(branch(c, "HAS_BNOTE", 0)).toMatch(/\.bupdate = /);
    expect(branch(c, "HAS_DEPRECATED_TOUCH", 1)).toMatch(/SHM->deprecated_Btouchtime = .*SHM->deprecated_Ftouchtime = 1;/);
    expect(branch(c, "HAS_DEPRECATED_TOUCH", 0)).toMatch(/SHM->Btouchtime = .*SHM->Ftouchtime = 1;/);
    expect(branch(c, "BH_MODERATORS", 0)).toMatch(/STRLCPY\(bh->BM, bms\);/);
    const rest = noComments(c).replace(/#elif (HAS_BRT|HAS_BNOTE|HAS_DEPRECATED_TOUCH|BH_MODERATORS) == 0\n[\s\S]*?\n#(elif|else|endif)/g, "");
    expect(rest).not.toMatch(/->nuser\b(?! = 42;\n#elif)|\.bupdate\b|\bBtouchtime\b|\bFtouchtime\b|->BM\b/);
  });

  // upstream a99d018／78c16c9／96c708f／e346385：帳號搬進 person.svc、線上使用者表搬進 utmp.svc 的 SHM（UTMP）、
  // alerts 改成每個 session 自己記、PERM_LOGINOK 改名 PERM_ACCEPTED。舊寫法在全關時編不過 ⇒ generate 整個紅。
  test("帳號／線上使用者表／新信／認證權限搬家：新舊寫法都只在各自分支，全關時不碰搬走的欄位", () => {
    const c = driverC();
    const f = features();
    // 板主：2＝person ID（user_set_person），名字由 driver 自己的表回（--wrap user_name／person_userid）
    expect(c).toMatch(
      /static void set_moderators\([^)]*\)\n\{\n#if BH_MODERATORS == 2\n[\s\S]*?user_set_person\(&bh->moderators\[m\+\+\], driver_person\(id\)\);\n#elif BH_MODERATORS == 1\n/,
    );
    expect(c).toMatch(/int __wrap_person_userid\(uint32_t person_id, char \*buf, size_t sz\)/);
    expect(c).toMatch(/int __wrap_user_name\(const user_t \*u, char \*buf, size_t sz\)/);
    expect(noComments(c).replace(/#elif BH_MODERATORS == 1\n[\s\S]*?\n#elif/, "")).not.toMatch(/SHM->userid\b/);
    // 線上使用者表：UINFO 是唯一入口；UTMP 1 的假 SHM 要 ready（utmp_shm_ready 只看 UTMP 在不在、retired）
    expect(f.get("UTMP_KIND")).toEqual({ cands: ["1", "0"], need: "!" });
    expect(branch(c, "UTMP_KIND", 1)).toBe("#define UINFO (UTMP->uinfo)");
    expect(branch(c, "UTMP_KIND", 0)).toBe("#define UINFO (SHM->uinfo)");
    expect(noComments(c).replace(/#define UINFO \((UTMP|SHM)->uinfo\)/g, "")).not.toMatch(/->uinfo\b/);
    expect(c).toMatch(/UTMP = calloc\(1, sizeof\(utmp_shm_t\)\);[\s\S]*?UTMP->ready = 1;/);
    expect(c).toMatch(/#ifdef UINFO\n {4}currutmp = &UINFO\[0\];\n#else\n {4}currutmp = calloc\(1, sizeof\(userinfo_t\)\);/);
    // 新信：1＝alerts_add、0＝currutmp->alerts；1 時其他場景先把信箱載入的新信旗標清掉（seed 的 L 信是未讀的）
    expect(f.get("NEWMAIL_KIND")).toEqual({ cands: ["1", "0"], need: "!" });
    expect(c).toMatch(/#if NEWMAIL_KIND == 1\n {8}alerts_add\(ALERT_NEW_MAIL\);\n#elif NEWMAIL_KIND == 0\n {8}currutmp->alerts \|= ALERT_NEW_MAIL;/);
    expect(c).toMatch(/#if NEWMAIL_KIND == 1\n(?: {4}\/\/.*\n)* {4}alerts_clear\(ALERT_NEW_MAIL\);\n#endif\n {4}const char \*entry = argv\[3\];/);
    expect(noComments(c).replace(/currutmp->alerts \|= ALERT_NEW_MAIL;\n#else/, "")).not.toMatch(/->alerts\b/);
    // 認證權限：巨集 ⇒ #ifdef 挑名字，其他地方只用 DRIVER_PERM_ACCEPTED
    expect(c).toMatch(/#if defined\(PERM_ACCEPTED\)\n#define DRIVER_PERM_ACCEPTED PERM_ACCEPTED\n#elif defined\(PERM_LOGINOK\)\n#define DRIVER_PERM_ACCEPTED PERM_LOGINOK\n/);
    expect(noComments(c).replace(/#elif defined\(PERM_LOGINOK\)\n#define DRIVER_PERM_ACCEPTED PERM_LOGINOK\n/, "")).not.toMatch(/\bPERM_LOGINOK\b/);
  });

  // Cdate_mdHM 改成吃 time_t（傳值）後，舊寫法 Cdate_mdHM(&now) 是 int-conversion 錯 ⇒ HAS_LIVE 整個關掉、
  // 實況場景全部產不出來，live_repeat_yes 還會換成「沒有提問」的畫面讓 check 紅。
  test("實況推文的日期：只經 LIVE_DATE() 取，HAS_LIVE 要它在", () => {
    const c = driverC();
    expect(features().get("LIVE_DATE_KIND")).toEqual({ cands: ["1", "0"], need: "?" });
    expect(branch(c, "LIVE_DATE_KIND", 1)).toBe("#define LIVE_DATE() Cdate_mdHM4(&now)");
    expect(branch(c, "LIVE_DATE_KIND", 0)).toBe("#define LIVE_DATE() Cdate_mdHM(&now)");
    expect(noComments(c).replace(/#define LIVE_DATE\(\) Cdate_mdHM4?\(&now\)/g, "")).not.toMatch(/\bCdate_mdHM4?\(/);
    expect(c).toMatch(/#if HAS_LIVE == 1 && \([^)]*LIVE_DATE_KIND < 0/);
    const order = [...features().keys()];
    expect(order.indexOf("LIVE_DATE_KIND")).toBeLessThan(order.indexOf("HAS_LIVE"));
  });

  test("水球：WMSG_KIND 3／2＝IPC 投遞（chat_on_msg_deliver／chat_on_write_deliver，non-modal）、1／0＝舊 msgs；呼叫器欄位只經 UT_WMSG 寫", () => {
    const c = driverC();
    expect(features().get("WMSG_KIND")).toEqual({ cands: ["3", "2", "1", "0"], need: "!" });
    expect(branch(c, "WMSG_KIND", 3)).toMatch(
      /#define UT_WMSG chatmsg\n#define UT_WMSG_ON CHATMSG_ON\n#define WMSG_IPC_T ipc_chatmsg_t\n#define WMSG_DELIVER chat_on_msg_deliver\n/,
    );
    // 4c674d3 起一對一模式回來了（UF_CHAT_OFO）
    expect(branch(c, "WMSG_KIND", 3)).toMatch(/#define UF_WMSG_OFO_FLAG UF_CHAT_OFO/);
    expect(branch(c, "WMSG_KIND", 2)).toMatch(/#define UT_WMSG wmsg[\s\S]*#define WMSG_DELIVER chat_on_write_deliver/);
    expect(branch(c, "WMSG_KIND", 1)).toMatch(/#define UT_WMSG wmsg[\s\S]*UF_WMSG_OFO_FLAG UF_WMSG_OFO/);
    expect(branch(c, "WMSG_KIND", 0)).toMatch(/#define UT_WMSG pager/);
    const inject = noComments(c).match(/static void inject_waterballs\(void\)\n\{([\s\S]*?)\n\}/);
    expect(inject).not.toBeNull();
    // 投遞前切 non-modal、之後還原：不當場彈出等鍵（那會吃掉場景的第一個鍵）
    expect(inject[1]).toMatch(/bool prev = chat_set_nonmodal\(true\);\s*WMSG_DELIVER\(&w\);\s*chat_set_nonmodal\(prev\);/);
    const rest = noComments(c).replace(/#if WMSG_KIND == 2\n[\s\S]*?#endif/, "");
    expect(rest).not.toMatch(
      /->(pager|wmsg|chatmsg)\b|\bPAGER_ON\b|\bWMSG_ON\b|\bCHATMSG_ON\b|\bUF_(PAGER|WMSG|CHAT)_OFO\b|\bchat_on_(write|msg)_deliver\b|\bipc_(wmsg|chatmsg)_t\b/,
    );
  });

  // upstream 改簽名時，舊的 __wrap_ 照樣編得過、連得起來，跑起來才參數錯位。每個假服務都要核對簽名。
  test("每個 --wrap 假服務都用 WRAP_SIG 核對 upstream 的簽名（read／select／poll／main 除外）", () => {
    const c = noComments(driverC());
    const wraps = [...c.matchAll(/^\S[^\n(]*\b__wrap_([A-Za-z0-9_]+)\(/gm)].map((m) => m[1]);
    expect(wraps).toEqual(expect.arrayContaining(["main", "read", "select", "poll", "passwd_query", "content_filter"]));
    for (const w of new Set(wraps)) {
      if (["main", "read", "select", "poll"].includes(w)) continue;
      expect(c, `__wrap_${w} 沒有 WRAP_SIG`).toContain(`WRAP_SIG(${w});`);
    }
    expect(c).toMatch(/#define WRAP_SIG\(name\)[\s\S]*?__builtin_types_compatible_p\(__typeof__\(name\), __typeof__\(__wrap_##name\)\)/);
  });

  test("留言主題持久化（upstream 01dc2b11）：pwcuSetCommentTheme 經 --wrap 只寫 cuser，不走 PWCU（driver 沒 usernum／.PASSWDS，assert SIGABRT）", () => {
    const c = driverC();
    expect(features().get("HAS_COMMENT_THEME")).toEqual({ cands: ["1"], need: "pwcuSetCommentTheme" });
    const block = branch(c, "HAS_COMMENT_THEME", 1);
    expect(block).toMatch(/int __wrap_pwcuSetCommentTheme\(uint8_t theme\)/);
    expect(block).toContain("pwcuser.comment_theme = theme;");
    expect(block).not.toMatch(/__real_pwcuSetCommentTheme/);
  });

  test("已讀服務（readmark.svc）：driver 起假服務回「沒有已讀紀錄」，不是把 unavailable 蓋掉（那樣列表的未讀全不見）", () => {
    const c = noComments(driverC());
    expect(features().get("HAS_READMARK_SVC")).toEqual({ cands: ["1"], need: "bof_bbs_read_marks_unavailable" });
    expect(c).not.toMatch(/__wrap_bof_bbs_read_marks_unavailable/);
    // bof 的內部函式 ⇒ weak：upstream 改名也連得起來（只是接不上，stderr 說）
    expect(c).toMatch(/extern void rdmk_set_socket\(const char \*path\) __attribute__\(\(weak\)\);/);
    expect(c).toMatch(/if \(write\(c, "OK 0\\n", 5\) < 0\)/);
    expect(c).toMatch(/seed\(argv\[2\], argv\[3\]\);[\s\S]*start_readmark_svc\(\);[\s\S]*init_io\(\);/);
  });
});

test("精華區只在 gem.svc（upstream 74023bbe）：generate.sh 找出 upstream 的 gem.svc 來編，driver 種完 man/ 才起它並匯入", () => {
  const gen = generateSh().replace(/^\s*#.*$/gm, "");
  expect(gen).toMatch(/find "\$P" [^\n]*'\*\/gem\/main\.go'/);
  expect(gen).toMatch(/export PTT_SRC_GEM_SVC/);
  expect(gen).toMatch(/degrade "gem\.svc 編不出來/);
  expect(features().get("HAS_GEM_SVC")).toEqual({ cands: ["1"], need: "gem_root_import" });
  expect(features().get("HAS_GEM_DIGEST")).toEqual({ cands: ["1", "0"], need: "!" });

  const code = noComments(driverC());
  // 種完（seed）才起 gem.svc：匯入讀的是 seed 寫好的 man/
  expect(code).toMatch(/seed\(argv\[2\], argv\[3\]\);\n#if HAS_GEM_SVC == 1\n\s+start_gem_svc\(\);/);
  const start = code.match(/static void start_gem_svc\(void\)\n\{([\s\S]*?)\n\}/);
  expect(start).not.toBeNull();
  // 沒有 gem.svc（generate.sh 編不出來、已記降級）⇒ 不 die：只有精華區場景會壞
  expect(start[1]).not.toMatch(/die\("PTT_SRC_GEM_SVC/);
  // driver 被 capture.mjs 收掉時跟著走；-D＝前景（不 fork 到背景，否則 PDEATHSIG 沒用、場景間殘留）
  expect(start[1]).toMatch(/prctl\(PR_SET_PDEATHSIG, SIGKILL\)/);
  expect(start[1]).toMatch(/execl\(svc, svc, "-D", "-bbshome", home, "-socket", sock/);
  expect(start[1]).toMatch(/gem_set_socket\(sock\)/);
  expect(start[1]).toMatch(/gem_root_import\(root\)/);
  // 文摘不經 gem_digest_add：項目時間是 gem.svc 的現在時間 ⇒ fixture 日期欄每天不同；寫成 man/ 檔案釘 FIXED_NOW 後匯入
  expect(code).not.toMatch(/gem_digest_add\(/);
  const digest = code.match(/static void seed_gem_digests\(void\)\n\{([\s\S]*?)\n\}/);
  expect(digest).not.toBeNull();
  expect(digest[1]).toMatch(/struct utimbuf ut = \{ FIXED_NOW, FIXED_NOW \}/);
  expect(digest[1]).toMatch(/utime\(ddir, &ut\)/);
  expect(digest[1]).toMatch(/GEM_DIGEST_DIR/);
  expect(digest[1]).toMatch(/GEM_DIGEST_TITLE/);
});

// upstream 改了某條畫面流程（例：水球改成全螢幕聊天視窗，^R 之後的鍵不再換畫面），只有那幾個場景產不出來；
// 以前一個場景失敗整個 generate exit 2，其餘 40 個畫面都沒驗到。
describe("captureAll：一個場景失敗不拖垮其他場景", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pss-capture-"));

  test("失敗的場景記進 failed、不寫檔（保留 repo 原本的 fixture），其餘照常寫", async () => {
    const out = tmp();
    fs.writeFileSync(path.join(out, "die.json"), "OLD\n");
    const { failed } = await captureAll(FAKE, "seed", out, [scene("echo", [{ name: "start" }]), scene("die", [{ name: "list" }])], TIMING);
    expect(failed.map((f) => f.file)).toEqual(["die"]);
    expect(failed[0].error).toMatch(/enter_board/);
    expect(fs.readFileSync(path.join(out, "die.json"), "utf8")).toBe("OLD\n");
    expect(JSON.parse(fs.readFileSync(path.join(out, "echo.json"), "utf8")).frames[0].bytes).toBe("HELLO-SCREEN");
    // 降級清單一行一項：只取第一行（後面是 driver 的 stderr）
    expect(degradedLine(failed[0])).toMatch(/^場景 die 產不出來（沿用 repo 的 fixture）：die: 第 0 步：driver 異常結束[^\n]*$/);
  });

  test("全部場景都失敗 ⇒ CaptureError（driver 根本跑不起來，generate exit 2）", async () => {
    await expect(captureAll(FAKE, "seed", tmp(), [scene("die", [{ name: "a" }]), scene("die", [{ name: "b" }])], TIMING)).rejects.toThrow(
      /所有場景都失敗/,
    );
  });
});

test("送鍵之後沒有任何輸出 ⇒ CaptureError（鍵在 upstream 失效，不存空幀）", async () => {
  await expect(runScene(FAKE, "seed", scene("mute", [{ name: "a" }, { keys: "h", name: "b" }]), TIMING)).rejects.toThrow(
    /第 1 步/,
  );
});

test("場景表：第一步不送鍵、幀名在場景內不重複、入口是 driver 認得的", () => {
  const files = new Set();
  for (const s of SCENES) {
    expect(files.has(s.file)).toBe(false);
    files.add(s.file);
    expect(s.steps[0].keys || "").toBe("");
    const names = s.steps.map((st) => st.name).filter(Boolean);
    expect(new Set(names).size).toBe(names.length);
    expect(s.entry).toMatch(/^(read:[A-Za-z0-9_-]+|fav|menu|menu:newmail|wmsg:(default|ofo))$/);
    expect(s.rows).toBeGreaterThanOrEqual(24);
  }
});

// nightly 拿新產的 fixture 跟 repo 的逐位元組比（git diff）：repo 裡的格式跟 capture.mjs 的輸出不同，
// 就天天報「upstream 改了畫面」。lint-staged 對 *.json 跑 prettier（2 格縮排）⇒ 兩個目錄要在 .prettierignore。
test("fixture 維持 capture.mjs 的原始格式（JSON 縮排 1），且不被 pre-commit 的 prettier 改寫", () => {
  const root = path.join(__dirname, "../..");
  const ignore = fs.readFileSync(path.join(root, ".prettierignore"), "utf8").split("\n");
  const cap = fs.readFileSync(path.join(root, "tools/ptt-src-screens/capture.mjs"), "utf8");
  expect(cap).toContain("JSON.stringify(out, null, 1) + '\\n'");
  for (const dir of ["ptt_src_screens", "ptt_src_screens_legacy"]) {
    expect(ignore).toContain(`tests/unit/fixtures/${dir}/`);
    const abs = path.join(__dirname, "fixtures", dir);
    for (const f of fs.readdirSync(abs).filter((n) => n.endsWith(".json"))) {
      const raw = fs.readFileSync(path.join(abs, f), "utf8");
      expect(raw, `${dir}/${f}`).toBe(JSON.stringify(JSON.parse(raw), null, 1) + "\n");
    }
  }
});
