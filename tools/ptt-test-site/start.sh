#!/bin/sh
# 用 upstream pttbbs 的原始碼在本機架一整站（新留言系統開著），給 test-site e2e 連。
# 用法：sh tools/ptt-test-site/start.sh <pttbbs 目錄> [port]
# 需要 clang、make、go、iconv、node（ubuntu-latest 內建）。站台資料在 PTT_TEST_HOME（每次重建）。
# 步驟照 upstream docs/INSTALL.md；說明見 docs/ptt-test-site.md。
set -eu
# 站台的時間跟真 PTT 一樣是台灣時間。
export TZ=Asia/Taipei
HERE=$(cd "$(dirname "$0")" && pwd)
P=$(cd "$1" && pwd)
PORT=${2:-3000}
SITE=${PTT_TEST_HOME:-/tmp/ptt-test-site}
LOG=${PTT_TEST_LOG:-/tmp/ptt-test-site-build.log}
step() { echo "== $(date +%T) $1"; }
# 站台指令一律限時：某個服務沒起來時會一直等，要在這裡停下來講是哪一個。
# 參數用 UTF-8 寫，進到子行程才轉 Big5（runner 的 timeout 不收非 UTF-8 的參數）。
# 輸出進檔案再印：服務會留在背景，直接接著這支的輸出會讓呼叫端等不到結束。
run() {
  echo "  $1 $2"
  # shellcheck disable=SC2016
  timeout 60 sh -c '
    n=$#
    while [ "$n" -gt 0 ]; do
      a=$(printf %s "$1" | iconv -f UTF-8 -t BIG5)
      shift
      set -- "$@" "$a"
      n=$((n - 1))
    done
    exec "$@"' sh "$@" >run.out 2>&1 </dev/null || {
    rc=$?
    iconv -f BIG5 -t UTF-8 -c run.out >&2
    echo "start.sh: $1 $2 失敗（$rc）" >&2
    exit 1
  }
  iconv -f BIG5 -t UTF-8 -c run.out
}
fail() {
  echo "start.sh: $1" >&2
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
# 借 upstream 編 util 工具的那條規則編種子程式：旗標、lib 順序都是它的。
make -C "$P/util" CPROG_WITH_UTIL_BUILD=ptt_test_seed ptt_test_seed >>"$LOG" 2>&1 || fail "種子程式編不過"
cp "$P/util/ptt_test_seed" "$SITE/bin/"

step "建站"
cd "$SITE"
# notify.svc 不會自己進背景，而 `shmctl init` 逐一等每個服務返回 ⇒ 會卡在它，後面的 nest.svc 起不來。
# 包一層放到背景；upstream 之後讓它自己進背景也照樣能用。
mv bin/notify.svc bin/notify.svc.fg
cat >bin/notify.svc <<'EOF'
#!/bin/sh
setsid "$0.fg" "$@" >>log/notify.svc.log 2>&1 </dev/null &
EOF
chmod +x bin/notify.svc
run bin/initbbs -DoIt
run bin/shmctl init
# shmctl 只等服務的行程起來，nest.svc 有時還要一下才開好 socket ⇒ 下一步會連不上。
i=0
until [ -S run/nest.svc.sock ]; do
  i=$((i + 1))
  [ "$i" -le 30 ] || { echo "start.sh: nest.svc 30 秒還沒開好 socket"; exit 1; }
  sleep 1
done
run bin/nest.ctl import-boards

step "種子資料"
run bin/ptt_test_seed user e2ealice "$PTT_TEST_PASS" "愛麗絲"
run bin/ptt_test_seed user e2ebob "$PTT_TEST_PASS" "鮑伯"
run bin/ptt_test_seed board Test "測試" "測試專用看板"
for i in 1 2 3; do
  title="[測試] 第 $i 篇文章"
  {
    printf '作者: e2ebob (鮑伯) 看板: Test\n標題: %s\n時間: %s\n\n' "$title" "$(LC_ALL=C date '+%a %b %e %T %Y')"
    printf '這是第 %s 篇測試文章的內文。\n' "$i"
    # 第一篇長一點：捲得動、翻得了頁。
    [ "$i" != 1 ] || seq -f '內文第 %g 行' 2 90
    printf '\n--\n'
  } | iconv -f UTF-8 -t BIG5 >"post.$i"
  run bin/post Test "$title" e2ebob "post.$i"
  [ "$i" = 1 ] || continue
  # 板上第二篇：留言區（內容在 comments.json，docs/ptt-test-site.md「留言」）。
  title="[測試] 留言區"
  {
    printf '作者: e2ebob (鮑伯) 看板: Test\n標題: %s\n時間: %s\n\n' "$title" "$(LC_ALL=C date '+%a %b %e %T %Y')"
    seq -f '留言區內文第 %g 行' 1 12
    # 真的文章都有這一列：網頁靠它認出留言從哪裡開始（comment_parse.js 的 META_LATCH_RE）。
    printf '\n--\n※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1\n'
  } | iconv -f UTF-8 -t BIG5 >post.comments
  run bin/post Test "$title" e2ebob post.comments
  timeout 60 node "$HERE/seed_comments.mjs" "$SITE/run/nest.svc.sock" Test || {
    echo "start.sh: 種留言失敗" >&2
    exit 1
  }
done
# 連續閱讀用的板（next_article.spec.js）：都是沒人開過的短文，第 2、3 篇作者與標題完全一樣。
# 第 6 篇只準備檔案，由 spec 讀到一半時發。
run bin/ptt_test_seed board NextRead "測試" "連續閱讀"
i=0
for title in "[測試] 連載" "Re: [測試] 連載" "Re: [測試] 連載" "[測試] 第四篇" "[測試] 第五篇" "[test] post 6"; do
  i=$((i + 1))
  {
    printf '作者: e2ebob (鮑伯) 看板: NextRead\n標題: %s\n時間: %s\n\n' "$title" "$(LC_ALL=C date '+%a %b %e %T %Y')"
    printf 'next-read body %s\n\n--\n' "$i"
  } | iconv -f UTF-8 -t BIG5 >"next.$i"
  [ "$i" = 6 ] || run bin/post NextRead "$title" e2ebob "next.$i"
done

step "開站"
run bin/mbbsd -d -p "$PORT"
i=0
until (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null || nc -z 127.0.0.1 "$PORT" 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -lt 50 ] || fail "mbbsd 沒有在 $PORT 聽"
  sleep 0.2
done
echo "測試站開好了：127.0.0.1:$PORT（upstream $(git -C "$P" rev-parse --short HEAD)）"
