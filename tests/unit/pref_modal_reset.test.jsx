// @unit-env browser
// real-input: tests/e2e/offline/pref_modal_layout.offline.spec.js、mobile_reset_confirm.offline.spec.js
// 「全部設回預設值…」的確認視窗（PrefResetConfirm.jsx）：按了紅色那顆才動設定，三種結果
//（保留／不保留／取消）、顯示哪些內容、寫入與上傳各只有一次。
// 歸類與計算在 tests/unit/pref_reset.test.js；真的 Esc、返回、版面在 e2e。
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { page } from "vitest/browser";
import { PrefModal } from "../../src/components/ContextMenu/PrefModal";
import { setupI18n, i18n } from "../../src/js/i18n";
import { DEFAULT_PREFS } from "../../src/js/pref_storage";
import * as prefSync from "../../src/js/pref_sync";
import { hideCredentialApi } from "./helpers/credential_api";

vi.mock("../../src/js/pref_sync", () => ({
  savePrefs: vi.fn(),
  signIn: vi.fn(() => Promise.resolve()),
  signOut: vi.fn(() => Promise.resolve()),
  onAuthState: vi.fn(() => () => {}),
}));

vi.mock("../../src/js/prompt_api", () => ({
  promptApiAvailability: () => Promise.resolve("available"),
  ensurePromptApiModel: vi.fn(() => Promise.resolve("available")),
  destroyPromptApi: vi.fn(),
}));

const PREF_KEY = "pttchrome.pref.v1";
const stored = () => JSON.parse(window.localStorage.getItem(PREF_KEY)).values;
const MINE = {
  blacklist: "a1\nb2\nc3",
  titleBlacklist: "業配",
  followList: "friend\npal",
  autoLoginUser: "someuser",
  autoLoginPassword: "hunter2",
  imageUploadToken: "tok-secret",
};

const onSave = vi.fn();
const onReset = vi.fn();
const pttchrome = {
  setModalOpen: vi.fn(),
  dismissers: [],
  registerSheetDismiss: (fn) => {
    pttchrome.dismissers.push(fn);
    return () => pttchrome.dismissers.splice(pttchrome.dismissers.indexOf(fn), 1);
  },
};

const open = (prefs = {}) => {
  window.localStorage.setItem(
    PREF_KEY,
    JSON.stringify({ values: { ...DEFAULT_PREFS, ...prefs } }),
  );
  render(
    <MantineProvider>
      <PrefModal
        show
        onSave={onSave}
        onReset={onReset}
        debugMode={false}
        onDebugModeChange={() => {}}
        pttchrome={pttchrome}
      />
    </MantineProvider>,
  );
};
const confirmBox = () => document.querySelector(".PrefResetConfirm");
const askReset = async () => {
  fireEvent.click(screen.getByText(i18n("options_reset")));
  await waitFor(() => expect(confirmBox()).not.toBeNull());
};
const press = (key) =>
  fireEvent.click(
    [...confirmBox().querySelectorAll("button")].find(
      (b) => b.textContent === i18n(key),
    ),
  );
const keepBox = () => confirmBox().querySelector('input[type="checkbox"]');
const lines = () =>
  [...confirmBox().querySelectorAll(".PrefResetConfirm__Line")].map(
    (el) => el.textContent,
  );

beforeAll(() => {
  setupI18n();
  hideCredentialApi();
});
beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  pttchrome.dismissers.length = 0;
  prefSync.onAuthState.mockImplementation(() => () => {});
});
afterEach(() => page.viewport(1024, 768));

describe("設回預設值的確認視窗", () => {
  test("按下按鈕只開視窗，什麼都還沒改；勾選預設打勾，是 0 的不列、帳密不印內容", async () => {
    open({ ...MINE, fontSize: 32 });
    await askReset();
    expect(stored()).toMatchObject({ ...MINE, fontSize: 32 });
    expect(prefSync.savePrefs).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    expect(keepBox().checked).toBe(true);
    const n = (key, count) => i18n(key).replace("{0}", count);
    const sep = i18n("options_resetKeep_separator");
    expect(lines()).toEqual([
      n("options_resetKeep_blacklist", 3) + sep + n("options_resetKeep_titleBlacklist", 1),
      n("options_resetKeep_followList", 2),
      i18n("options_resetKeep_autoLogin") + sep + i18n("options_resetKeep_imageUploadToken"),
    ]);
    expect(confirmBox().textContent).not.toMatch(/hunter2|someuser|tok-secret/);
    // 沒登入雲端同步 ⇒ 不提其他裝置。
    expect(confirmBox().textContent).not.toContain(i18n("options_resetConfirm_sync"));
  });

  test("保留：開關與數值回預設，名單與帳密留著；寫入與上傳各一次，且都是最後的樣子", async () => {
    open({ ...MINE, fontSize: 32, enableBell: false });
    await askReset();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    press("options_resetConfirm_ok");
    const writes = setItem.mock.calls.filter(([k]) => k === PREF_KEY);
    setItem.mockRestore();
    const want = { ...DEFAULT_PREFS, ...MINE };
    expect(writes.map(([, v]) => JSON.parse(v).values)).toEqual([want]);
    expect(prefSync.savePrefs.mock.calls).toEqual([[want]]);
    expect(onReset.mock.calls).toEqual([[want, i18n("options_resetDone")]]);
    expect(onSave).not.toHaveBeenCalled();
    await waitFor(() => expect(confirmBox()).toBeNull());
  });

  test("取消打勾：全部清空，同樣只寫一次", async () => {
    open({ ...MINE, fontSize: 32 });
    await askReset();
    fireEvent.click(keepBox());
    expect(keepBox().checked).toBe(false);
    press("options_resetConfirm_ok");
    const want = { ...DEFAULT_PREFS };
    expect(stored()).toEqual(want);
    expect(prefSync.savePrefs.mock.calls).toEqual([[want]]);
    expect(onReset.mock.calls[0][0]).toEqual(want);
  });

  test("取消：設定沒動、設定頁還在；再打開又是打勾的", async () => {
    open({ ...MINE, fontSize: 32 });
    await askReset();
    fireEvent.click(keepBox());
    press("options_resetConfirm_cancel");
    await waitFor(() => expect(confirmBox()).toBeNull());
    expect(stored()).toMatchObject({ ...MINE, fontSize: 32 });
    expect(prefSync.savePrefs).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    expect(document.querySelector(".PrefModal")).not.toBeNull();
    await askReset();
    expect(keepBox().checked).toBe(true);
  });

  test("Esc 只收確認視窗；收掉之後 Esc 照舊關設定頁", async () => {
    open(MINE);
    await askReset();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(confirmBox()).toBeNull());
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  test("系統返回＝取消；開著時登記成 modal，收掉就解除", async () => {
    open(MINE);
    expect(pttchrome.dismissers).toHaveLength(0);
    await askReset();
    expect(pttchrome.dismissers).toHaveLength(1);
    expect(pttchrome.setModalOpen.mock.calls).toEqual([["prefResetConfirm", true]]);
    act(() => pttchrome.dismissers[0]());
    await waitFor(() => expect(confirmBox()).toBeNull());
    expect(pttchrome.dismissers).toHaveLength(0);
    expect(pttchrome.setModalOpen).toHaveBeenLastCalledWith("prefResetConfirm", false);
    expect(onReset).not.toHaveBeenCalled();
  });

  test("沒有自己加的內容 ⇒ 勾選項整個不出現，照樣能重設", async () => {
    open({ fontSize: 32 });
    await askReset();
    expect(keepBox()).toBeNull();
    expect(lines()).toEqual([]);
    press("options_resetConfirm_ok");
    expect(stored()).toEqual({ ...DEFAULT_PREFS });
  });

  test("登入雲端同步時才說其他裝置也會改", async () => {
    prefSync.onAuthState.mockImplementation((cb) => {
      cb({ uid: "u1" });
      return () => {};
    });
    open(MINE);
    await askReset();
    expect(confirmBox().textContent).toContain(i18n("options_resetConfirm_sync"));
  });

  test("設定頁裡剛打、還沒存的名單與別處剛加的名單都算數、也都留得住", async () => {
    open({ blacklist: "a1" });
    fireEvent.click(screen.getByRole("tab", { name: i18n("options_enhance") }));
    fireEvent.change(document.querySelector('textarea[name="blacklist"]'), {
      target: { name: "blacklist", value: "a1\nnewone" },
    });
    // 設定頁開著的時候，另一個分頁加了關注。
    window.localStorage.setItem(
      PREF_KEY,
      JSON.stringify({ values: { ...DEFAULT_PREFS, blacklist: "a1", followList: "friend" } }),
    );
    await askReset();
    expect(lines()).toEqual([
      i18n("options_resetKeep_blacklist").replace("{0}", 2),
      i18n("options_resetKeep_followList").replace("{0}", 1),
    ]);
    press("options_resetConfirm_ok");
    expect(stored()).toMatchObject({ blacklist: "a1\nnewone", followList: "friend" });
  });

  test("窄版（手機）內容最底那顆也開同一個視窗", async () => {
    await page.viewport(412, 840);
    open(MINE);
    await waitFor(() =>
      expect(document.querySelector('[data-pref-category="general"]')).not.toBeNull(),
    );
    fireEvent.click(document.querySelector('[data-pref-category="general"]'));
    await askReset();
    expect(keepBox().checked).toBe(true);
  });
});
