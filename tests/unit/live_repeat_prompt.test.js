// 同一篇連開 10 次後 PTT 先問要不要進實況（livepost.c#live_check_repeat，字樣用 COMMENT_STR）：
// 舊系統寫「推文」、新留言系統寫「留言」。認不出 ⇒ 長推文重開文章時停在提問上報失敗。
import { isLiveRepeatPrompt, openPromptHint } from "../../src/js/open_prompt";

test.each(["推文", "留言"])("「看新%s嗎」認得出是實況詢問", (word) => {
  const prompt = "要直接進入實況模式看新" + word + "嗎？ [Y/n]: ";
  expect(isLiveRepeatPrompt(prompt)).toBe(true);
  expect(openPromptHint(prompt)).toContain("實況模式");
});

test.each(["要直接進入實況模式看新文章嗎？ [Y/n]: ", "推 abc: 看新留言嗎", "", null])("%s ⇒ 不是", (text) => {
  expect(isLiveRepeatPrompt(text)).toBe(false);
});
