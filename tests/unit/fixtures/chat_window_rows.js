// mbbsd/chat.c 兩種全螢幕聊天畫面的文字列（80×24），照原始碼的版型寫：
//   chat_ui_header（row 0）、chat_ui_separators（row 1 與 row t_lines-3）、chat_ui_prompt（row
//   t_lines-2）、chat_ui_footer（底列）。訊息視窗另有 upstream 產的真實位元組
//   （ptt_src_screens/waterball_*.json）；聊天室要連 xchatd，產生器沒有場景。
const blank = () => Array(24).fill("");

// chat_ui_message_run：msg_ui_header／msg_ui_top_bar／msg_ui_prompt／msg_ui_footer。
export function chatWindowRows() {
  const rows = blank();
  rows[0] = " 聊天訊息  tester → carol";
  rows[1] = " 全部  [carol]  bob*   alice* ";
  rows[2] = "09:06 carol: 第三顆水球";
  rows[21] = "─".repeat(30) + " ^Z 說明 ^C 離開 ";
  rows[22] = "傳給carol: ";
  rows[23] = " 聊天訊息  (Tab/S-Tab)切換對象 (PgUp/PgDn)回顧 (^Z)說明         (^C/空行)離開 ";
  return rows;
}

// chat_ui_chatroom：chatroom_header／chatroom_prompt／chatroom_footer。
export function chatRoomRows() {
  const rows = blank();
  rows[0] = " 聊天室 [main]  話題: 閒聊";
  rows[1] = "─".repeat(39);
  rows[2] = "tester    大家好";
  rows[21] = "─".repeat(28) + " /h 查詢指令 /b 離開 ";
  rows[22] = "tester  》";
  rows[23] = " 聊天大廳  (PgUp/PgDn)回顧聊天室記錄 (Ctrl-Z)快速切換       (Ctrl-C)離開聊天室 ";
  return rows;
}
