#!/bin/sh
# 把 upstream pttbbs 編好、裝進 PTT_TEST_HOME：只有程式，還沒建站、沒有資料（那是 start.sh）。
# 用法：sh tools/ptt-test-site/build.sh <pttbbs 目錄>
# 需要 clang、make、go、iconv。CI 把裝好的資料夾存成快取，鍵＝upstream 版本＋這支＋seed.c
# ⇒ 影響編譯結果的東西只能放在這裡，不要放 start.sh；路徑寫死在編出來的程式裡，換 PTT_TEST_HOME 要重編。
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
P=$(cd "$1" && pwd)
SITE=${PTT_TEST_HOME:-/tmp/ptt-test-site}
LOG=${PTT_TEST_LOG:-/tmp/ptt-test-site-build.log}
step() { echo "== $(date +%T) $1"; }
fail() {
  echo "build.sh: $1" >&2
  tail -80 "$LOG" >&2 || true
  exit 1
}

# 只清自己建的站（有標記檔才算），不碰指錯的目錄。
if [ -e "$SITE" ]; then
  [ -f "$SITE/.ptt-test-site" ] || fail "$SITE 已存在而且不是測試站，不動它"
  rm -rf "${SITE:?}"
fi
mkdir -p "$SITE"
: >"$SITE/.ptt-test-site"

step "設定"
{
  cat "$P/sample/pttbbs.conf"
  cat <<EOF | iconv -f UTF-8 -t BIG5

/* ---- PttChrome 測試站 ---- */
#undef BBSNAME
#undef BBSENAME
#undef MYHOSTNAME
#undef MYIP
#undef BBSUID
#undef BBSGID
#undef CONFIG_OLD_RECOMMEND
#define BBSNAME "批踢踢實業坊"
#define BBSENAME "PTT"
#define MYHOSTNAME "ptt.cc"
#define MYIP "127.0.0.1"
#define BBSUID $(id -u)
#define BBSGID $(id -g)
#define BBSHOME "$SITE"
#define USE_PFTERM
#define USE_PMORE
#define QUERY_ARTICLE_URL
#define NO_LOGIN_WAIT
#define NO_SAVE_WAIT
#define CONFIG_NEST 1
/* 30 天沒上站的要重設聯絡信箱（register.c#check_register；種子帳號 e2eforced） */
#define FORCE_UPDATE_CONTACT_EMAIL_LASTLOGIN ((time4_t)(time(NULL) - 30 * 86400))
EOF
} >"$P/pttbbs.conf"

step "編譯（log：$LOG）"
# upstream 的 .c 一律是 Big5（mk/clang_src.py 會擋 UTF-8）。
iconv -f UTF-8 -t BIG5 "$HERE/seed.c" >"$P/util/ptt_test_seed.c"
EXT_CFLAGS='-Wno-error -Wno-error=implicit-function-declaration'
export EXT_CFLAGS
# upstream 的平行相依偶有漏寫（同 tools/ptt-src-screens/generate.sh）⇒ 失敗就再跑一次。
make -C "$P" -j"$(nproc)" all >"$LOG" 2>&1 || make -C "$P" all >>"$LOG" 2>&1 || fail "upstream 編不過"
make -C "$P" install >>"$LOG" 2>&1 || fail "make install 失敗"
make -C "$P/sample" install BBSHOME="$SITE" >>"$LOG" 2>&1 || fail "sample install 失敗"
# 登入時的兩份說明，upstream 的 sample install 沒有裝。
cp "$P/sample/etc/ensurevalidcontactemail" "$P/sample/etc/forceupdatecontactemail" "$SITE/etc/" 2>>"$LOG" ||
  echo "沒有聯絡信箱的說明檔（upstream 換地方了？）" >&2
# 借 upstream 編 util 工具的那條規則編種子程式：旗標、lib 順序都是它的。
# 型別不合的指標要當錯誤：upstream 換參數型別時只有警告，種出來的是壞資料，紅在很後面才看得到。
EXT_CFLAGS="$EXT_CFLAGS -Werror=incompatible-pointer-types -Werror=int-conversion" make -C "$P/util" CPROG_WITH_UTIL_BUILD=ptt_test_seed ptt_test_seed >>"$LOG" 2>&1 || fail "種子程式編不過"
cp "$P/util/ptt_test_seed" "$SITE/bin/"
git -C "$P" rev-parse --short HEAD >"$SITE/.ptt-test-site"
