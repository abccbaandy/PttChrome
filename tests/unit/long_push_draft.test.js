// @unit-env browser
// 長推文草稿（src/js/long_push_draft.js）。
//
// 守三件事：
//   1. round-trip：打到一半關掉，下次開回來內容還在
//   2. localStorage 壞掉／被關掉不可以炸掉輸入框（隱私視窗、封鎖 site data）
//   3. **不可以跟 pref 共用 key** —— 草稿是使用者打的推文內容，混進
//      pttchrome.pref.v1 就會被雲端同步與設定匯出一起帶走
import {
  readDraft,
  writeDraft,
  clearDraft,
  keepInDraft,
  resetDraftCacheForTests,
} from "../../src/js/long_push_draft";

const KEY = "pttchrome.longPush.draft.v1";

beforeEach(() => {
  localStorage.clear();
  resetDraftCacheForTests();
});

describe("round-trip", () => {
  test("寫進去讀得回來", () => {
    writeDraft("打到一半的推文");
    expect(readDraft()).toBe("打到一半的推文");
  });

  test("沒寫過就是空字串（不是 null，呼叫端直接丟給 setValue）", () => {
    expect(readDraft()).toBe("");
  });

  test("清空之後讀回空字串，而且 key 整個移掉不留垃圾", () => {
    writeDraft("安安");
    clearDraft();
    expect(readDraft()).toBe("");
    expect(localStorage.getItem(KEY)).toBe(null);
  });

  test("寫空字串等於清空", () => {
    writeDraft("安安");
    writeDraft("");
    expect(localStorage.getItem(KEY)).toBe(null);
  });

  test("非字串當成空的處理，不會存進 'undefined' 這種字面值", () => {
    writeDraft(undefined);
    expect(readDraft()).toBe("");
    resetDraftCacheForTests();
    writeDraft({ a: 1 });
    expect(readDraft()).toBe("");
  });
});

describe("keepInDraft：不蓋掉草稿裡別的內容", () => {
  test("草稿空的 ⇒ 就是這段；已經是同一段 ⇒ 不重複", () => {
    expect(keepInDraft("這段")).toEqual({ base: "", whole: "這段" });
    expect(readDraft()).toBe("這段");
    keepInDraft("這段");
    expect(readDraft()).toBe("這段");
  });

  test("有別的內容 ⇒ 接在後面；帶上一次的結果 ⇒ 只換自己那一段", () => {
    writeDraft("原本的");
    const first = keepInDraft("第一版");
    expect(readDraft()).toBe("原本的\n第一版");
    keepInDraft("第二版", first);
    expect(readDraft()).toBe("原本的\n第二版");
  });

  test("之間草稿被使用者改過 ⇒ 不當成自己存的，整份留著接在後面", () => {
    const first = keepInDraft("第一版");
    writeDraft("第一版，使用者又補了字");
    keepInDraft("第二版", first);
    expect(readDraft()).toBe("第一版，使用者又補了字\n第二版");
  });

  test("只有空白 ⇒ null，草稿不動", () => {
    writeDraft("原本的");
    expect(keepInDraft("  ")).toBeNull();
    expect(readDraft()).toBe("原本的");
  });
});

describe("key 不可以跟 pref 共用", () => {
  test("用自己的 key，且不等於 pttchrome.pref.v1", () => {
    writeDraft("秘密");
    expect(localStorage.getItem(KEY)).toBe("秘密");
    expect(KEY).not.toBe("pttchrome.pref.v1");
    expect(localStorage.getItem("pttchrome.pref.v1")).toBe(null);
  });

  test("清草稿不會動到 pref", () => {
    localStorage.setItem("pttchrome.pref.v1", '{"values":{}}');
    writeDraft("安安");
    clearDraft();
    expect(localStorage.getItem("pttchrome.pref.v1")).toBe('{"values":{}}');
  });
});

describe("localStorage 不可用時只能降級，不可以炸", () => {
  const withBroken = (fn, run) => {
    const orig = Object.getOwnPropertyDescriptor(
      window,
      "localStorage",
    );
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        return fn;
      },
    });
    try {
      run();
    } finally {
      Object.defineProperty(window, "localStorage", orig);
    }
  };

  test("setItem throw（配額滿／私密模式）不會往上冒", () => {
    withBroken(
      {
        getItem: () => null,
        setItem() {
          throw new Error("QuotaExceededError");
        },
        removeItem() {},
      },
      () => {
        expect(() => writeDraft("安安")).not.toThrow();
      },
    );
  });

  test("getItem throw 時回空字串", () => {
    withBroken(
      {
        getItem() {
          throw new Error("SecurityError");
        },
        setItem() {},
        removeItem() {},
      },
      () => {
        expect(readDraft()).toBe("");
      },
    );
  });

  test("存到非字串（外部寫壞）回空字串", () => {
    withBroken(
      {
        getItem: () => 42,
        setItem() {},
        removeItem() {},
      },
      () => {
        expect(readDraft()).toBe("");
      },
    );
  });
});

describe("重複寫同一個值只寫一次", () => {
  test("每打一個字就寫是可接受的，但一模一樣的值不該重複 setItem", () => {
    let writes = 0;
    const real = localStorage.setItem.bind(localStorage);
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((k, v) => {
        writes++;
        real(k, v);
      });
    writeDraft("安安");
    writeDraft("安安");
    writeDraft("安安你好");
    expect(writes).toBe(2);
    spy.mockRestore();
  });

  // 去重的快取是這個分頁自己的，localStorage 卻是同源分頁共用：另一個分頁整段送完
  // 把草稿清掉之後，這個分頁再打出「跟自己上次寫的一樣」的字，不可以被當成重複而略過
  // （略過 ⇒ 關掉分頁這段就丟了，正是這個功能要防的事）。
  test("別的分頁清掉草稿後，再打一樣的字照樣存得進去", () => {
    writeDraft("安安");
    localStorage.removeItem("pttchrome.longPush.draft.v1"); // 另一個分頁 clearDraft()
    writeDraft("安安");
    expect(readDraft()).toBe("安安");
  });

  test("別的分頁改寫了草稿，再打回自己上次的字照樣蓋回去", () => {
    writeDraft("安安");
    localStorage.setItem("pttchrome.longPush.draft.v1", "別的分頁打的");
    writeDraft("安安");
    expect(readDraft()).toBe("安安");
  });
});
