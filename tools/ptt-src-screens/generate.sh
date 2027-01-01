#!/bin/sh
# 從 upstream pttbbs 原始碼產生畫面 fixture（場景表見 scenes.mjs）。
# 用法：sh tools/ptt-src-screens/generate.sh [pttbbs 目錄]   （預設 3rd_script/pttbbs）
# 產出：tests/unit/fixtures/ptt_src_screens/<場景>.json
# exit 0＝有產出（可能「降級」：某些相容點認不得或某些場景失敗，清單寫進 env PTT_SRC_DEGRADED 指的檔，
#         一行一項；失敗的場景保留 repo 裡原本的 fixture）；
# exit 2＝連 driver 都做不出來，或所有場景都失敗（build／driver 環境問題，不是本專案解析器壞）。
#
# 重構無感知（docs/ptt-src-screens.md「重構無感知」）：本檔**不寫死 upstream 的檔案配置**。
#   - build：交給 upstream 自己的 makefile（頂層 `make mbbsd`：它自己的依賴順序、物件檔目錄、lib）。
#   - link：upstream 連 mbbsd 的那一條指令（`make -n` 取出），只換輸出檔、加 driver.o 與 --wrap。
#   - include／define：upstream mbbsd 的 CFLAGS（`make --eval` 印出）裡的 -I／-D。
#   - 欄位改名、函式改簽名：試編 driver.c 從 FEATURES 的候選值挑（driver.c 檔頭），都不過＝降級、不是紅。
# 不准在這裡加「grep 某個 header 決定旗標」或寫死 .o／-I 路徑：那正是 upstream 一重構就讓整套紅掉的原因。
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
P=$(cd "${1:-$ROOT/3rd_script/pttbbs}" && pwd) || exit 2
OUT=$(mktemp -d)
# PTT_SRC_KEEP=1：留下暫存目錄（driver、seed、log），除錯時自己跑 driver 用。
if [ -n "${PTT_SRC_KEEP:-}" ]; then echo "暫存目錄：$OUT"; else trap 'rm -rf "$OUT"' EXIT; fi
DEGRADED=${PTT_SRC_DEGRADED:-$OUT/degraded}
: >"$DEGRADED"
degrade() {
  echo "$1" >>"$DEGRADED"
  echo "降級：$1" >&2
}
fail() {
  echo "generate: $1" >&2
  [ -s "$OUT/log" ] && tail -60 "$OUT/log" >&2
  exit 2
}
MB=$P/mbbsd
[ -d "$MB" ] || fail "找不到 $MB"
CLANG=${CLANG:-clang}

# upstream 的 sample conf 補上 PTT 實跑、sample 沒開的兩項：
#   USE_PFTERM：vtuikit 無條件呼叫 pfterm 的 grayout_rect；
#   USE_PMORE：沒開時 more() 是 more.c 的 minimore，狀態列「瀏覽 P.1」不是 PTT 的 pmore 狀態列。
# 並關掉 sample 開著、PTT 沒開的 CONFIG_OLD_RECOMMEND（舊式推文：只有 →、沒有型別選單，推文列
# 是「→ id:msg推 日期」）：PTT 實跑的是推／噓／→ 三種，開著的話推文場景測的是 PTT 不會送的畫面。
# 內容檢查（upstream 254a21b）：upstream 認得 CONFIG_CONTENT_SVC 就開，服務由 driver.c 的
# __wrap_content_filter 假扮（推文含「spam」才擋，其餘放行＝跟服務連不上一樣）。
cp "$P/sample/pttbbs.conf" "$P/pttbbs.conf" &&
  printf '\n#define USE_PFTERM\n#define USE_PMORE\n#undef CONFIG_OLD_RECOMMEND\n' >>"$P/pttbbs.conf" || fail conf
if grep -rqs --include='*.c' --include='*.h' CONFIG_CONTENT_SVC "$P"; then
  printf '#define CONFIG_CONTENT_SVC 1\n' >>"$P/pttbbs.conf" || fail conf
fi

# 編譯旗標經環境變數給：upstream 的 makefile 是 `EXT_CFLAGS+=`，環境值會被接上、不會蓋掉它自己的
# （例：它加的 -finput-charset／-fexec-charset 與 clang_src.py 轉碼）。
# upstream HEAD 在 -Werror 下常有 unused 警告編不過 ⇒ -Wno-error；漏 #include 的隱式宣告在 clang 16 起是
# 預設 error、不吃 -Wno-error ⇒ 單獨降回警告（upstream 254a21b 的 content.c 就漏過 <sys/time.h>）。
# 舊 upstream 不自己處理 Big5 ⇒ 補 -finput-charset=big5（clang 才不會把 Big5 尾碼 0x5C 當跳脫字元）。
EXT_CFLAGS='-Wno-error -Wno-error=implicit-function-declaration'
grep -qs 'finput-charset' "$P"/*.mk "$P"/GNUmakefile "$P"/Makefile ||
  EXT_CFLAGS="-finput-charset=big5 -fexec-charset=big5 $EXT_CFLAGS"
export EXT_CFLAGS
make -C "$P" clean >/dev/null 2>&1
# 平行編偶有 upstream 自己的相依漏寫（例：產生的 header 還沒寫完就被讀）⇒ 失敗就單線再來一次。
make -C "$P" -j8 mbbsd >"$OUT/log" 2>&1 || make -C "$P" mbbsd >>"$OUT/log" 2>&1 ||
  fail "upstream 自己的 build（make mbbsd）失敗"

# upstream mbbsd 的 CFLAGS，只留 driver 需要的 -I／-D／-U／-std／-include（driver.c 是 UTF-8，
# 不走 upstream 的 Big5 轉碼與警告設定）。
UP_CFLAGS=$(make -C "$MB" --no-print-directory -s --eval 'ptt-src-cflags: ; @echo $(CFLAGS)' ptt-src-cflags 2>>"$OUT/log" | tail -1)
[ -n "$UP_CFLAGS" ] || fail "取不到 upstream mbbsd 的 CFLAGS"
DFLAGS=
next=
set -f
for a in $UP_CFLAGS; do
  if [ -n "$next" ]; then DFLAGS="$DFLAGS $a"; next=; continue; fi
  case "$a" in
    -I?* | -D?* | -U?* | -std=*) DFLAGS="$DFLAGS $a" ;;
    -I | -D | -U | -include | -isystem | -iquote) DFLAGS="$DFLAGS $a"; next=1 ;;
  esac
done
set +f
# driver.c 以 upstream 的 header 編（在 mbbsd 目錄下編：-I 是相對路徑）。-w 之外留下兩種會讓 driver
# 跑起來才壞的錯：沒宣告的函式（upstream 改名）與型別不合的指標。
drv_cc() {
  # shellcheck disable=SC2086
  (cd "$MB" && $CLANG -g -O0 -Wno-everything -Werror=implicit-function-declaration \
    -Werror=incompatible-pointer-types -Werror=int-conversion $DFLAGS "$@")
}
try_driver() {
  drv_cc -fsyntax-only "$@" "$HERE/driver.c" >"$OUT/try.log" 2>&1
}
# upstream 有沒有這個符號（判斷「認不得」是不是降級：upstream 根本沒有這項功能時，關掉是正常的）。
declared() {
  {
    printf '#include "bbs.h"\n'
    for h in content.h activity.h gem.h gem_svc.h bof_svc.h bof.h bof_files.h ipc.h chat.h; do
      printf '#if __has_include("%s")\n#include "%s"\n#endif\n' "$h" "$h"
    done
    printf '__typeof__(%s) *ptt_src_probe;\n' "$1"
  } >"$OUT/probe.c"
  drv_cc -fsyntax-only "$OUT/probe.c" >/dev/null 2>&1
}

# 相容點：名稱、候選值（新到舊，逗號分隔）、認不得時算不算降級
#   !＝一定要有（畫面靠它）；?＝輔助旗標（不單獨報，用到它的功能會報）；
#   其他＝upstream 宣告了這個符號才算（沒有＝upstream 沒這項功能，關掉是正常的）。
# 依序挑：每個旗標在「前面已挑好的值＋後面全關」下試編 driver.c，取第一個編得過的；有相依的排後面。
# 值的意義寫在 driver.c 用到的地方。新增相容寫法＝driver.c 加分支＋這裡補候選值。
FEATURES='
FH_RATING_KIND 3,2,1,0 !
BH_MODERATORS 2,1,0 !
HAS_BRT 1,0 !
HAS_BNOTE 1,0 !
HAS_DEPRECATED_TOUCH 1,0,2 !
UTMP_KIND 1,0 !
NEWMAIL_KIND 1,0 !
WMSG_KIND 3,2,1,0 !
HAS_IPC_FD 1 vkey_attach_ipc
HAS_IPC_SYNC 1 ipc_get_fd
IPC_HANDLER_KIND 1,0 ?
LIVE_FMT 3,2,1,0 ?
LIVE_DATE_KIND 1,0 ?
HAS_LIVE 1 ipc_sub
HAS_READMARK_SVC 1 bof_bbs_read_marks_unavailable
HAS_CONTENT 1 content_filter
ACTIVITY_KIND 2,1 activity_nav_track
HAS_COMMENT_THEME 1 pwcuSetCommentTheme
HAS_GEM_SVC 1 gem_root_import
HAS_BLOCK 1 is_blocked_user
HAS_BOF_RULES 1 bofsvc_check_abilities
HAS_ARCHIVE_FIND 1 bof_bbs_get_archive_years
HAS_MAILBOX_SVC 1 bof_bbs_get_mailbox_counts
HAS_GEM_DIGEST 1,0 !
'
try_driver || fail "driver.c 在相容點全關時仍編不過（upstream 改了 driver 的基本依賴）：$(grep -m3 'error:' "$OUT/try.log")"
CHOSEN=
while read -r name cands need; do
  [ -n "$name" ] || continue
  got=-1
  why=
  for v in $(echo "$cands" | tr ',' ' '); do
    # shellcheck disable=SC2086
    if try_driver $CHOSEN "-D$name=$v"; then got=$v; break; fi
    # 報最新那個候選值為什麼編不過（舊值的錯誤只是「舊欄位不在了」）。
    [ -n "$why" ] || why="$name=$v: $(grep -m1 'error:' "$OUT/try.log" | sed 's#^.*/driver\.c:#driver.c:#')"
  done
  if [ "$got" = -1 ]; then
    case "$need" in
      '?') ;;
      '!') degrade "相容點 $name 認不得（$why）" ;;
      *) declared "$need" && degrade "相容點 $name 認不得（upstream 有 $need；$why）" ;;
    esac
  fi
  CHOSEN="$CHOSEN -D$name=$got"
  eval "F_$name=\$got"
done <<EOF
$FEATURES
EOF
echo "相容點：$CHOSEN"

# 精華區服務（upstream 74023bbe 起精華區只在 gem.svc，Go＋cgo 連 libcmbbs）：編 upstream 自己的 gem.svc，
# driver 種完 man/ 後起它、匯入（driver.c#start_gem_svc）。目錄用找的：放哪都一樣。
# shellcheck disable=SC2154
if [ "$F_HAS_GEM_SVC" = 1 ]; then
  # 58cbcaa 起有兩個：bof/ 下的是不認得 BBS 檔案的獨立版（匯入 man/ 會說 no legacy files backend），要站台自己的那個。
  GEM_DIR=$(find "$P" -path "$P/.git" -prune -o -path "$P/bof" -prune -o -path '*/gem/main.go' -print | head -1)
  [ -n "$GEM_DIR" ] || GEM_DIR=$(find "$P/bof" -path '*/gem/main.go' -print 2>/dev/null | head -1)
  GEM_DIR=${GEM_DIR%/main.go}
  if [ -n "$GEM_DIR" ] && command -v go >/dev/null &&
    { make -C "$GEM_DIR" gem.svc >>"$OUT/log" 2>&1 || (cd "$GEM_DIR" && go build -o gem.svc .) >>"$OUT/log" 2>&1; }; then
    PTT_SRC_GEM_SVC="$GEM_DIR/gem.svc"
    export PTT_SRC_GEM_SVC
  else
    degrade "gem.svc 編不出來（精華區、文摘場景）"
  fi
fi

# shellcheck disable=SC2086
drv_cc $CHOSEN -c "$HERE/driver.c" -o "$OUT/driver.o" >>"$OUT/log" 2>&1 || fail "driver.c 編不過（相容點：$CHOSEN）"

# upstream 連 mbbsd 的指令（刪掉成品讓 make -n 印出來）：物件檔清單、目錄、lib 與順序都是 upstream 的。
# 換掉輸出檔、加上 driver.o；--wrap 取 driver.o 定義的每個 __wrap_*（含 main ⇒ 從 driver 的 __wrap_main 進）。
rm -f "$MB/mbbsd"
LINK=$(make -C "$MB" --no-print-directory -n mbbsd 2>>"$OUT/log" | grep -E '[[:space:]]-o[[:space:]]+mbbsd([[:space:]]|$)' | tail -1)
[ -n "$LINK" ] || fail "make -n mbbsd 裡找不到 upstream 連結 mbbsd 的指令"
WRAPS=$(nm "$OUT/driver.o" | sed -n 's/^[0-9a-fA-F]* T __wrap_\(.*\)$/,--wrap=\1/p' | tr -d '\n')
case "$WRAPS" in *,--wrap=main,* | *,--wrap=main) ;; *) fail "driver.o 沒有 __wrap_main" ;; esac
LINK=$(printf '%s\n' "$LINK" | sed -E "s#([[:space:]])-o[[:space:]]+mbbsd([[:space:]]|\$)#\\1-o $OUT/driver $OUT/driver.o\\2#")
(cd "$MB" && eval "$LINK -Wl$WRAPS") >>"$OUT/log" 2>&1 || fail "連結 driver 失敗（upstream 的 link 指令＋driver.o）"

iconv -f UTF-8 -t BIG5 "$HERE/seed.tsv" >"$OUT/seed.big5" || fail "seed.tsv 轉 Big5"
node "$HERE/capture.mjs" "$OUT/driver" "$OUT/seed.big5" "$ROOT/tests/unit/fixtures/ptt_src_screens" "$DEGRADED" || exit 2
echo "ok: $(cd "$P" && git rev-parse --short HEAD 2>/dev/null)"
if [ -s "$DEGRADED" ]; then
  echo "有降級（$(wc -l <"$DEGRADED") 項）："
  cat "$DEGRADED"
fi
