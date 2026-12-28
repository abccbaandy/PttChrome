import {
  IconBan,
  IconStar,
  IconStarOff,
  IconListCheck,
  IconChecks,
  IconHeart,
  IconMessageReply,
  IconCopy,
  IconUser,
  IconCrown,
  IconThumbUp,
  IconThumbDown,
  IconFilterOff,
  IconPalette,
  IconClipboard,
  IconExternalLink,
  IconLink,
  IconHash,
  IconBookmarkPlus,
  IconBookmarkMinus,
  IconDeviceFloppy,
  IconTextWrap,
  IconSelectAll,
  IconMessages,
  IconForms,
  IconBroadcast,
  IconPhotoUp,
  IconHistory,
  IconCommand,
  IconSettings,
  IconPencil,
  IconMail,
  IconSearch,
  IconShare,
} from "@tabler/icons-react";

// 動作 → 圖示，桌機右鍵選單（ContextMenu/DropdownMenu.jsx）、手機「更多」（MobileToolbar）與
// 長按推文的圖示鈕（ContextMenu/ContextSheet.jsx）共用，同一個動作在哪裡都是同一個圖示。
// key＝context_menu_entries.js 的 entry.key；「更多」的 data-key 是同名加 `__`。
// share 是電腦版工具列（DesktopToolbar）與「更多」共用的。
// 只有手機「更多」才有的動作（找字…）圖示留在 MobileToolbar。
// context_menu_entries.js 的每個 key 都要列；沒有合適的圖示就寫 null（右鍵選單留同寬空位）。
// 守護 tests/unit/action_icons.test.jsx。
export const ACTION_ICONS = {
  addAuthorBlacklist: IconBan,
  addAuthorFollow: IconStar,
  removeAuthorFollow: IconStarOff,
  mailAuthor: IconMail,
  addTitleBlacklist: IconBan,
  addTitleFollow: IconStar,
  removeTitleFollow: IconStarOff,
  markReadUnread: IconListCheck,
  boardMarkRead: IconChecks,
  boardFavToggle: IconHeart,
  markAllRead: IconChecks,
  replyComment: IconMessageReply,
  copyComment: IconCopy,
  copyCommentAll: IconCopy,
  clearCommentFilter: IconFilterOff,
  filterCommentUser: IconUser,
  filterCommentOp: IconCrown,
  filterCommentPush: IconThumbUp,
  filterCommentBoo: IconThumbDown,
  copy: IconCopy,
  copyAnsi: IconPalette,
  paste: IconClipboard,
  openUrlNewTab: IconExternalLink,
  copyLinkUrl: IconLink,
  copyArticleAid: IconHash,
  copyArticleDeepLink: IconLink,
  readLater: IconBookmarkPlus,
  removeReadLater: IconBookmarkMinus,
  saveLocal: IconDeviceFloppy,
  selectText: IconTextWrap,
  selectAll: IconSelectAll,
  copyArticleLinkRow: IconLink,
  copyArticleLink: IconLink,
  share: IconShare,
  longPush: IconMessages,
  compose: IconPencil,
  inputHelper: IconForms,
  liveArticleHelper: IconBroadcast,
  uploadImage: IconPhotoUp,
  uploadHistory: IconHistory,
  commandPalette: IconCommand,
  settings: IconSettings,
};

// 快速搜尋的 key 是 `qs-<id>`（使用者自訂，列不完）⇒ 一律放大鏡。沒有圖示回傳 null。
export function actionIcon(key) {
  if (key.startsWith("qs-")) return IconSearch;
  return ACTION_ICONS[key] || null;
}
