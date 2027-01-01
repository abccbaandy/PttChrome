#!/bin/sh
# 用 upstream pttbbs 的原始碼在本機架一整站（新留言系統開著），給 test-site e2e 連。
# 用法：sh tools/ptt-test-site/start.sh <pttbbs 目錄> [port]（先編譯，見 build.sh；已經編好就把目錄寫成 -）
# 需要 iconv、node，編譯另外要 clang、make、go（ubuntu-latest 內建）。站台資料在 PTT_TEST_HOME（每次重建）。
# 步驟照 upstream docs/INSTALL.md；說明見 docs/ptt-test-site.md。
set -eu
# 站台的時間跟真 PTT 一樣是台灣時間。
export TZ=Asia/Taipei
HERE=$(cd "$(dirname "$0")" && pwd)
PORT=${2:-3000}
SITE=${PTT_TEST_HOME:-/tmp/ptt-test-site}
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
  exit 1
}

# 給 '-' ＝ 程式已經在 PTT_TEST_HOME（CI 的快取），只建站。
[ "$1" = - ] || sh "$HERE/build.sh" "$1"
[ -f "$SITE/.ptt-test-site" ] && [ -x "$SITE/bin/mbbsd" ] || fail "$SITE 沒有編好的站，先跑 build.sh"
[ ! -e "$SITE/post.1" ] || fail "$SITE 已經建過站了，要重來請重跑 build.sh"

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
# 名片檔：框線全形、裡面半形全形混排，寬 78 欄（手機看名片要左右捲、圖不能散）。
mkdir -p home/e/e2ebob
iconv -f UTF-8 -t BIG5 >home/e/e2ebob/plans <<'EOF'
╔═════════════════════════════════════╗
║   /\_/\     鮑伯的名片                                    看到這裡 →    ║
║  ( o.o )    河邊跑步、看電影、睡覺                                       ║
║   > ^ <     12345678901234567890123456789012345678901234567890           ║
╚═════════════════════════════════════╝
EOF
run bin/ptt_test_seed user e2enomail "$PTT_TEST_PASS" "沒信箱"
run bin/ptt_test_seed user e2eidle "$PTT_TEST_PASS" "很久沒來"
run bin/ptt_test_seed user e2eforced "$PTT_TEST_PASS" "要重設"
run bin/ptt_test_seed user e2enew "$PTT_TEST_PASS" "新來的"
run bin/ptt_test_seed user e2ebanned "$PTT_TEST_PASS" "停權中"
run bin/ptt_test_seed board Gossiping "綜合" "八卦板：什麼都可以聊的看板"
run bin/ptt_test_seed board C_Chat "閒談" "動漫遊戲閒聊"
run bin/ptt_test_seed board MobileComm "通訊" "智慧型手機與行動通訊"
run bin/ptt_test_seed board HardwareSale "市集" "電腦硬體買賣"
run bin/ptt_test_seed board Movie "影視" "電影討論"
run bin/ptt_test_seed board TaiwanDrama "影視" "台劇"
run bin/ptt_test_seed board WomenTalk "心情" "女孩板"
run bin/ptt_test_seed board Stock "學術" "股票市場"
run bin/ptt_test_seed board Baseball "棒球" "中華職棒與國際賽"
run bin/ptt_test_seed board Tech_Job "工作" "科技業工作討論"
run bin/ptt_test_seed board Japan_Travel "旅遊" "日本旅遊分享與行程規劃"
run bin/ptt_test_seed board Rated "測試" "開放評分的看板"
{
  printf '作者: e2ebob (鮑伯) 看板: Rated\n標題: [測試] 評分\n時間: %s\n\nrated body\n\n' "$(LC_ALL=C date '+%a %b %e %T %Y')"
  printf -- '--\n※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 127.0.0.1\n'
} | iconv -f UTF-8 -t BIG5 >rated.1
run bin/post Rated "[測試] 評分" e2ebob rated.1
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
# 給登入的帳號改的兩篇（post_edit.spec.js）：只準備檔案，由 spec 自己發。
{
  printf '作者: e2ealice (愛麗絲) 看板: Test\n標題: [test] typo\n時間: %s\n\n' "$(LC_ALL=C date '+%a %b %e %T %Y')"
  seq -f '第 %g 行：發出去的內文 abc' 1 40
  printf '\n* 自己打的星號不是顏色\n'
  seq -f '第 %g 行：發出去的內文 abc' 43 50
} | iconv -f UTF-8 -t BIG5 >post.edit
{
  printf '作者: e2ealice (愛麗絲) 看板: Test\n標題: [test] color\n時間: %s\n\n' "$(LC_ALL=C date '+%a %b %e %T %Y')"
  printf '一般的一行\n\033[1;33m有顏色的一行\033[m\n後面的一行\n'
  printf '寬%.0s' $(seq 60) # 比畫面寬，跟有顏色的一樣會鎖住
  printf '\n\n--\n'
} | iconv -f UTF-8 -t BIG5 >post.color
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
echo "測試站開好了：127.0.0.1:$PORT（upstream $(cat "$SITE/.ptt-test-site")）"
