// 用 upstream pttbbs 原始碼產生畫面位元組（不架站、不登入）：跟 upstream 自己的 mbbsd 用同一條
// link 指令連結（generate.sh 從 upstream 的 makefile 取，加 -Wl,--wrap=main 讓程式從本檔的
// __wrap_main 進來），自己假造 SHM／使用者狀態，從指定入口直接呼叫 upstream 的
// 畫面函式，畫面由 upstream 自己的 readdoent／psb／pfterm 畫出來，寫到 stdout。
//
// 相容點（upstream 改名／搬家／改簽名）一律寫成「功能旗標」：每個旗標是一組候選值（新到舊）＋
// -1＝關。generate.sh 依序試編本檔挑第一個編得過的值（見它的 FEATURES）；都不過就關掉、記成
// 降級（那幾個場景的畫面可能不對，其餘照常產出、照常檢查）。所以：
//   - 新的相容寫法＝在這裡加一個值的分支，並在 generate.sh 的 FEATURES 補上候選值；
//   - --wrap 的假服務一律用 WRAP_SIG 核對簽名：upstream 改簽名 ⇒ 編不過 ⇒ 該功能關掉，
//     不會連出一個參數錯位、跑起來才壞的 driver。
// 按鍵從 stdin 進來（capture.mjs 等到 WAIT_MARK 才送下一個鍵）。
//
// 用法：driver <bbshome 絕對路徑> <seed 檔絕對路徑> <入口> [列數]
// 入口：
//   read:<板名>  enter_board＋Read()（文章列表；看板有進板畫面就先畫進板畫面）
//   fav          我的最愛（Favorite()，內容＝seed 的 F 列）
//   menu         主功能表（main_menu()）
//   menu:newmail 同上，但有新信（ALERT_NEW_MAIL）
//   wmsg:<模式>  先收下 seed 的 W 列水球（write_request），再進主功能表；模式 default＝一般
//                水球、ofo＝一對一（UF_WMSG_OFO_FLAG）。之後送 ^R 就是 upstream 的回水球畫面。
// seed 檔（Big5，tab 分隔）：
//   B <brdname> <class> <desc> <BM> [flags] [parent]      開一個看板（之後的 A／N 屬於它）；
//                                                         flags G＝群組，parent＝所屬群組板名；
//                                                         O＝只有入口是 read:<這塊板> 時才種（其他場景的
//                                                         看板清單不變，加場景不必重產別的 fixture）
//   A <owner> <date> <recommend> <flags> <title>          一篇文章；flags: m=marked s=solved（m＋s＝m+L 鎖定）
//                                                         h=隱藏（^E） b=置底 g=收入文摘；
//                                                         owner 是 BLOCKED_OWNER ⇒ 使用者封鎖的作者
//   Y <year> <owner> <date> <title>                      封存的舊文章（upstream 77d7fac 起；看板的 .DIR.a<年>）；T 接它的檔尾
//   G <count> <owner> <title>                             批次 count 篇「<title> <i>」（無內文）
//   N <text>                                              一列進板畫面（notes）
//   T <text>                                              接在上一個 A 的文章檔尾的一列（原樣）
//   E <owner> <title>                                     看板精華區的一個檔案項目
//   F <brdname>                                           加進我的最愛
//   L <owner> <date> <title>                              tester 信箱裡的一封信（內文 body；T 列接在它的檔尾）
//   W <userid> <text>                                     一顆水球（依序收，只有 wmsg 入口用）
#include "bbs.h"
#include <poll.h>
#include <sys/select.h>
#include <unistd.h>
#include <utime.h>

// 功能旗標（generate.sh 以 -D 給；沒給＝-1＝關）。值的意義寫在各自用到的地方。
#ifndef FH_RATING_KIND
#define FH_RATING_KIND -1
#endif
#ifndef BH_MODERATORS
#define BH_MODERATORS -1
#endif
#ifndef HAS_BRT
#define HAS_BRT -1
#endif
#ifndef HAS_BNOTE
#define HAS_BNOTE -1
#endif
#ifndef HAS_DEPRECATED_TOUCH
#define HAS_DEPRECATED_TOUCH -1
#endif
#ifndef WMSG_KIND
#define WMSG_KIND -1
#endif
#ifndef HAS_IPC_FD
#define HAS_IPC_FD -1
#endif
#ifndef HAS_IPC_SYNC
#define HAS_IPC_SYNC -1
#endif
#ifndef HAS_CONTENT
#define HAS_CONTENT -1
#endif
#ifndef ACTIVITY_KIND
#define ACTIVITY_KIND -1
#endif
#ifndef HAS_COMMENT_THEME
#define HAS_COMMENT_THEME -1
#endif
#ifndef HAS_GEM_SVC
#define HAS_GEM_SVC -1
#endif
#ifndef HAS_GEM_DIGEST
#define HAS_GEM_DIGEST -1
#endif

// --wrap 的假服務：簽名跟 upstream 的宣告不同就編不過（generate.sh 因此關掉該功能，見檔頭）。
#define WRAP_SIG(name) \
    _Static_assert(__builtin_types_compatible_p(__typeof__(name), __typeof__(__wrap_##name)), \
                   #name " 的簽名跟 driver 的 __wrap_" #name " 不同")

// 線上使用者表：upstream 78c16c9 把 uinfo 搬出 SHM，改放 utmp.svc 建的 POSIX SHM（`UTMP`，utmp_shm.h）。
// 假的一樣是 calloc：UTMP 不是 NULL，utmp_shm_ready() 就成立（retired 是 0）。
// UTMP_KIND 1＝UTMP->uinfo、0＝SHM->uinfo、-1＝都不認得（currutmp 自己 calloc 一個；水球寄件人沒地方放
// ⇒ wmsg 入口不能用，WMSG_KIND 跟著關）。
#ifndef UTMP_KIND
#define UTMP_KIND -1
#endif
#if UTMP_KIND == 1
#define UINFO (UTMP->uinfo)
#elif UTMP_KIND == 0
#define UINFO (SHM->uinfo)
#endif

// 新信：upstream 96c708f 起 alerts 不在 userinfo_t，改成每個 session 自己記（mail.c#alerts_get／alerts_add，
// 由 ipc.svc 送來）。NEWMAIL_KIND 1＝alerts_add、0＝currutmp->alerts、-1＝都不認得（menu:newmail 入口不能用）。
#ifndef NEWMAIL_KIND
#define NEWMAIL_KIND -1
#endif

// 已認證的權限位元：upstream e346385 把 PERM_LOGINOK 改名 PERM_ACCEPTED（同一個位元）。是巨集 ⇒ 直接 #ifdef。
#if defined(PERM_ACCEPTED)
#define DRIVER_PERM_ACCEPTED PERM_ACCEPTED
#elif defined(PERM_LOGINOK)
#define DRIVER_PERM_ACCEPTED PERM_LOGINOK
#else
#error "已認證的權限位元認不得（新舊兩個名字都沒有）"
#endif

// 水球呼叫器：upstream c4a7085f 把 PAGER_* 改名成 WMSG_*（userinfo_t.pager→wmsg、UF_PAGER_OFO→UF_WMSG_OFO，
// 畫面不變）。之後水球改走 IPC（ipc_wmsg_t ⇒ chat.c#chat_on_write_deliver 記進 chat store），^R 開
// 全螢幕的 chat.c#chat_ui_write；userinfo_t.msgs 與一對一模式（UF_WMSG_OFO）都拿掉了。
// 6dca4b5／4c674d3 再改名：userinfo_t.wmsg→chatmsg（WMSG_ON→CHATMSG_ON）、ipc_wmsg_t→ipc_chatmsg_t、
// chat_on_write_deliver→chat_on_msg_deliver（回 int）。
// WMSG_KIND 3＝IPC 投遞＋chatmsg 名、2＝IPC 投遞＋wmsg 名、1＝msgs＋WMSG 名、0＝msgs＋PAGER 名、
// -1＝都不認得（wmsg 入口不能用）。
#if WMSG_KIND == 2
#include "chat.h"
#define UT_WMSG wmsg
#define UT_WMSG_ON WMSG_ON
#define WMSG_IPC_T ipc_wmsg_t
#define WMSG_DELIVER chat_on_write_deliver
#elif WMSG_KIND == 3
#include "chat.h"
#define UT_WMSG chatmsg
#define UT_WMSG_ON CHATMSG_ON
#define WMSG_IPC_T ipc_chatmsg_t
#define WMSG_DELIVER chat_on_msg_deliver
// 4c674d3 起一對一模式回來了：UF_CHAT_OFO（^R 先選對象再打字，chat.c#msg_ui_ofo_peek_key）。
#define UF_WMSG_OFO_FLAG UF_CHAT_OFO
#elif WMSG_KIND == 1
#define UT_WMSG wmsg
#define UT_WMSG_ON WMSG_ON
#define UF_WMSG_OFO_FLAG UF_WMSG_OFO
#elif WMSG_KIND == 0
#define UT_WMSG pager
#define UT_WMSG_ON PAGER_ON
#define UF_WMSG_OFO_FLAG UF_PAGER_OFO
#endif

// 實況推文的排版函式：upstream f72c44a5 把 comments.c 的 FormatCommentString 搬進 bof、改名
// bof_files_format_comment，之後又改名 bof_format_comment_line（參數與輸出都相同）。
// LIVE_FMT 3＝同 2 但吐 UTF-8（6d6938c 起 libbof 一律 UTF-8，畫面還是 Big5 ⇒ 要自己轉）、
// 2＝bof_format_comment_line、1＝bof_files_format_comment、0＝FormatCommentString。
#ifndef LIVE_FMT
#define LIVE_FMT -1
#endif
#if LIVE_FMT == 3
#include "bof_charset.h"
#ifndef UTF8_TO_MB
#error "LIVE_FMT 3 needs UTF8_TO_MB"
#endif
#endif
#if LIVE_FMT == 2 || LIVE_FMT == 3
#include "bof_storage.h"
#define FormatCommentString bof_format_comment_line
#elif LIVE_FMT == 1
#include "bof_files.h"
#define FormatCommentString bof_files_format_comment
#endif
#if LIVE_FMT >= 0
_Static_assert(__builtin_types_compatible_p(__typeof__(FormatCommentString),
                                            void(char *, size_t, int, const char *, int, const char *, const char *)),
               "FormatCommentString 簽名變了");
#endif
// IPC 封包 handler：upstream f5bb8f5 把 wmsg_ipc_handler 改名 mbbsd_ipc_handler。IPC_HANDLER_KIND 1＝新名、0＝舊名。
#ifndef IPC_HANDLER_KIND
#define IPC_HANDLER_KIND -1
#endif
#if IPC_HANDLER_KIND == 1
#define IPC_HANDLER mbbsd_ipc_handler
#elif IPC_HANDLER_KIND == 0
#define IPC_HANDLER wmsg_ipc_handler
#endif
#if IPC_HANDLER_KIND >= 0
_Static_assert(__builtin_types_compatible_p(__typeof__(IPC_HANDLER), int(const ipc_hdr_t *, const void *)),
               "IPC handler 簽名變了");
#endif
// 推文列的「月/日 時:分」：upstream 6dca4b5 前後把 Cdate_mdHM 改成吃 time_t（傳值），吃 time4_t 指標的
// 另名 Cdate_mdHM4（bbs.c#recommend 用它）。LIVE_DATE_KIND 1＝Cdate_mdHM4(&now)、0＝舊的 Cdate_mdHM(&now)。
#ifndef LIVE_DATE_KIND
#define LIVE_DATE_KIND -1
#endif
#if LIVE_DATE_KIND == 1
#define LIVE_DATE() Cdate_mdHM4(&now)
#elif LIVE_DATE_KIND == 0
#define LIVE_DATE() Cdate_mdHM(&now)
#endif
// 實況模式（HAS_LIVE 1＝接）要上面幾個加上 IPC fd 都接得上。
#ifndef HAS_LIVE
#define HAS_LIVE -1
#endif
#if HAS_LIVE == 1 && (LIVE_FMT < 0 || LIVE_DATE_KIND < 0 || IPC_HANDLER_KIND < 0 || HAS_IPC_FD != 1)
#error "HAS_LIVE needs LIVE_FMT, LIVE_DATE_KIND, IPC_HANDLER_KIND and HAS_IPC_FD"
#endif

static void die(const char *m) { fprintf(stderr, "driver: %s\n", m); exit(2); }

// 幀尾：upstream 要阻塞等 stdin（＝這一幀畫完、pfterm 已 flush）時，在 stdout 寫 WAIT_MARK，
// capture.mjs 收到它才切幀、送下一個鍵；沒等到它就結束＝失敗。以前靠「多久沒輸出」猜，機器忙時
// 會切出半幀、或把還沒死透的 die() 當成功。APC 字串 pfterm 不會吐；capture.mjs 的 WAIT_MARK 要同一串。
// generate.sh 以 -Wl,--wrap=read,--wrap=select,--wrap=poll 連結：igetch.c 直接 read(0)，
// 有 attached_fd 時先 select(NULL)，nios.c 則 poll(INFTIM)；三條都經過這裡。
// 只在「真的會阻塞」時寫：stdin 已有資料（typeahead／prefetch）或有逾時的等待都不是幀尾。
#define WAIT_MARK "\x1b_ptt-src-screens:wait\x1b\\"
int __real_poll(struct pollfd *fds, nfds_t n, int timeout);
ssize_t __real_read(int fd, void *buf, size_t n);
int __real_select(int n, fd_set *r, fd_set *w, fd_set *e, struct timeval *tv);

// driver 掛給 upstream 的 IPC fd（實況＝capture.mjs 的 fd 3，否則永遠不可讀的 pipe；見 main）。
static int driver_ipc_fd = -1;

// also_fd：這次等待也在等的另一個 fd（driver 的 IPC fd；-1＝沒有）。它已經可讀（實況推文剛寫進來）
// ⇒ 等待會立刻醒來處理它，不是幀尾（不然 capture 會在推文畫出來之前就切幀）。
static void mark_wait(int also_fd)
{
    struct pollfd p[2] = { { .fd = 0, .events = POLLIN }, { .fd = also_fd, .events = POLLIN } };
    if (__real_poll(p, also_fd >= 0 ? 2 : 1, 0) > 0)
        return;
    if (write(1, WAIT_MARK, sizeof(WAIT_MARK) - 1) < 0)
        die("write wait mark");
}

ssize_t __wrap_read(int fd, void *buf, size_t n)
{
    if (fd == 0)
        mark_wait(-1);
    return __real_read(fd, buf, n);
}

int __wrap_select(int n, fd_set *r, fd_set *w, fd_set *e, struct timeval *tv)
{
#if HAS_LIVE == 1
    // 實況迴圈（upstream c6d35a8 起在 more.c#live_run）每秒醒來重畫狀態列的經過時間（有逾時的等待
    // ⇒ WAIT_MARK 永遠不出現）。driver 的時間是釘死的（見 time()），每秒重畫畫的是同一幀 ⇒ 同時在等
    // stdin 與 driver 的 IPC fd 的有逾時等待，一律當成無限期等待：等到按鍵或推文才醒。
    // 只限 ≥1 秒的等待（實況是 LIVE_STATUS_REFRESH_MS＝1000）：vkey_purge 的 wait_input(0.01) 是
    // 「把殘留輸入讀掉」的短等，當成無限期會把下一個鍵吃掉、畫面也不 flush（內容檢查的 alert 就是這樣卡住）。
    if (tv && tv->tv_sec >= 1 && r && driver_ipc_fd > 0 && driver_ipc_fd < n &&
        FD_ISSET(0, r) && FD_ISSET(driver_ipc_fd, r))
        tv = NULL;
#endif
    if (!tv && r && n > 0 && FD_ISSET(0, r))
        mark_wait(driver_ipc_fd > 0 && driver_ipc_fd < n && FD_ISSET(driver_ipc_fd, r) ? driver_ipc_fd : -1);
    return __real_select(n, r, w, e, tv);
}

int __wrap_poll(struct pollfd *fds, nfds_t n, int timeout)
{
    if (timeout < 0)
        for (nfds_t i = 0; i < n; i++)
            if (fds[i].fd == 0 && (fds[i].events & POLLIN)) {
                int also = -1;
                for (nfds_t j = 0; j < n; j++)
                    if (driver_ipc_fd > 0 && fds[j].fd == driver_ipc_fd) also = driver_ipc_fd;
                mark_wait(also);
                break;
            }
    return __real_poll(fds, n, timeout);
}

// 板主：upstream 653523c 起 boardheader_t 的 BM 字串改成 moderators[]（使用者編號），畫面由
// cache.c#board_format_moderators 換回 id：先 passwd_query（沒有 .PASSWDS 就 exit(1)），
// 查不到且 firstlogin＝0 才退回 getuserid（SHM->userid）。driver 不造 .PASSWDS ⇒ 以
// --wrap=passwd_query 一律回「查不到」，id 寫在 SHM->userid。
// a99d018 起帳號在 person.svc（SHM->userid 拿掉）：user_t.unum 是 PERSON_TAG|person ID
// （person_shm.c#user_set_person），名字經 user_name／person_userid 問 person SHM 或 person.svc。
// driver 沒有 person SHM ⇒ --wrap 這兩個，從 driver 自己的表查（person ID＝表的 index＋1）。
// BH_MODERATORS 2＝person ID、1＝moderators[]＋SHM->userid、0＝舊的 char BM[]、-1＝都不認得（板主欄留空）。
#if BH_MODERATORS == 2
#define MAX_PERSONS 32
static char driver_persons[MAX_PERSONS][IDLEN + 1];
static int driver_person_count = 0;

static uint32_t driver_person(const char *id)
{
    for (int i = 0; i < driver_person_count; i++)
        if (!strcasecmp(driver_persons[i], id)) return (uint32_t)i + 1;
    if (driver_person_count == MAX_PERSONS) die("persons full");
    STRLCPY(driver_persons[driver_person_count], id);
    return (uint32_t)++driver_person_count;
}

int __wrap_person_userid(uint32_t person_id, char *buf, size_t sz)
{
    if (person_id < 1 || person_id > (uint32_t)driver_person_count) return -1;
    strlcpy(buf, driver_persons[person_id - 1], sz);
    return 0;
}
WRAP_SIG(person_userid);

// user_name 跟 person_userid 在同一個 .o：--wrap 攔不到檔內呼叫 ⇒ 兩個都包。
int __wrap_user_name(const user_t *u, char *buf, size_t sz)
{
    uint32_t person = user_person(u);
    return person ? __wrap_person_userid(person, buf, sz) : -1;
}
WRAP_SIG(user_name);
#endif
#if BH_MODERATORS == 1
int __wrap_passwd_query(int num, userec_t *buf)
{
    (void)num;
    (void)buf;
    return -1;
}
WRAP_SIG(passwd_query);
#endif

#if HAS_COMMENT_THEME == 1
// 留言主題：upstream 01dc2b11 起有 PERM_BASIC 的使用者存在 cuser.comment_theme（comments.c#comment_pref_theme
// 讀它），設定走 passwd.c#pwcuSetCommentTheme 的 PWCU_START／END：要 usernum＋.PASSWDS，driver 都沒有
// （assert 失敗 SIGABRT）。畫面只看 cuser ⇒ 只寫它的可寫本體 pwcuser（CONFIG_CONST_CUSER 下 cuser 是 const），
// 不寫回 .PASSWDS。
int __wrap_pwcuSetCommentTheme(uint8_t theme)
{
    pwcuser.comment_theme = theme;
    return 0;
}
WRAP_SIG(pwcuSetCommentTheme);
#endif

static void set_moderators(boardheader_t *bh, const char *bms)
{
#if BH_MODERATORS == 2
    char tmp[IDLEN * 3 + 3];
    STRLCPY(tmp, bms);
    int m = 0;
    for (char *save = NULL, *id = strtok_r(tmp, "/", &save); id && m < MAX_BMs;
         id = strtok_r(NULL, "/", &save))
        user_set_person(&bh->moderators[m++], driver_person(id));
#elif BH_MODERATORS == 1
    char tmp[IDLEN * 3 + 3];
    STRLCPY(tmp, bms);
    int m = 0;
    for (char *save = NULL, *id = strtok_r(tmp, "/", &save); id && m < MAX_BMs;
         id = strtok_r(NULL, "/", &save)) {
        int uid = 0;
        for (int i = 0; i < MAX_USERS && SHM->userid[i][0]; i++)
            if (!strcasecmp(SHM->userid[i], id)) uid = i + 1;
        if (!uid) {
            int i = 0;
            while (i < MAX_USERS && SHM->userid[i][0]) i++;
            if (i == MAX_USERS) die("userid full");
            STRLCPY(SHM->userid[i], id);
            uid = i + 1;
        }
        bh->moderators[m].unum = uid;
        bh->moderators[m].firstlogin = 0;
        m++;
    }
#elif BH_MODERATORS == 0
    STRLCPY(bh->BM, bms);
#else
    (void)bh;
    (void)bms;
#endif
}

// 輸出要可重現（fixture 進 repo，有 diff＝upstream 改了畫面）：時間釘死。
// 執行檔自己定義的 time() 會蓋過 libc 的（動態連結的符號解析先找執行檔）。
#define FIXED_NOW 1790500000 /* 2026-09-27 (UTC) */
time_t time(time_t *t)
{
    if (t)
        *t = FIXED_NOW;
    return FIXED_NOW;
}

// 實況模式（upstream 3c7d9af，文章裡按 v）：pmore 的 live_toggle ⇒ more.c#common_pager_live_toggle
// ⇒ ipc_sub(bid, aid) 向 IPC service 訂閱這篇；別人推文時 post.c 把**寫進文章檔的那一列**
// （comments.c#FormatCommentString）ipc_pub 出去，service 轉成 IPC_TYPE_LIVE_COMMENT 送到訂閱者的
// IPC fd ⇒ io.c#vkey_process_ipc 讀封包 ⇒ wmsg.c#wmsg_ipc_handler ⇒ pmore_feed_comment ⇒ 等鍵回
// I_OTHERDATA ⇒ pmore_print_live_comment 把那一列畫上畫面。
// driver 沒有 service：--wrap 讓訂閱一律成功並記下 bid／aid；IPC fd 用 capture.mjs 給的 fd 3，
// 場景的 live 步驟往 fd 3 寫一列推文內容（msg），__wrap_ipc_read_packet 照 bbs.c#recommend 的參數
// 用 upstream 自己的 FormatCommentString 排成推文列，包成 LIVE_COMMENT 封包交回去。
#if HAS_LIVE == 1
#define LIVE_FD 3
static uint32_t live_bid;
static aidu_t live_aid;

int __wrap_ipc_is_connected(void) { return 1; }
WRAP_SIG(ipc_is_connected);
#endif

#if HAS_IPC_SYNC == 1
// upstream f5bb8f5：等鍵前 vkey_sync_ipc 以 ipc_get_fd() 重抓 IPC fd，蓋掉 vkey_attach_ipc 掛的那個
// （沒連上 ⇒ 0 ⇒ 實況推文進不來、實況迴圈只剩有逾時的等待，WAIT_MARK 不出現）。交回 driver 掛的 fd。
int __wrap_ipc_get_fd(void) { return driver_ipc_fd; }
WRAP_SIG(ipc_get_fd);
#endif

#if HAS_LIVE == 1
// 只有 Live 看板訂閱得到：其他看板照舊走「service 連不上」（article_live 場景守 override_msg 那條）。
int __wrap_ipc_sub(uint32_t bid, aidu_t aid)
{
    if (strcmp(currboard, "Live") != 0)
        return -1;
    live_bid = bid;
    live_aid = aid;
    return 0;
}
int __wrap_ipc_unsub(uint32_t bid, aidu_t aid)
{
    (void)bid;
    (void)aid;
    return 0;
}
WRAP_SIG(ipc_sub);
WRAP_SIG(ipc_unsub);

int __real_ipc_read_packet(int fd, ipc_hdr_t *hdr, void *payload_buf, size_t bufsz);
int __wrap_ipc_read_packet(int fd, ipc_hdr_t *hdr, void *payload_buf, size_t bufsz)
{
    if (fd != LIVE_FD)
        return __real_ipc_read_packet(fd, hdr, payload_buf, bufsz);
    // upstream f5bb8f5 起 vkey_process_ipc 一次醒來連讀到 32 包、讀不到才停 ⇒ 沒有下一列就回「沒有封包」，
    // 不可以阻塞在 fd 3 上（那會卡死在實況推文之後）。
    struct pollfd lp = { .fd = LIVE_FD, .events = POLLIN };
    if (__real_poll(&lp, 1, 0) <= 0)
        return 0;
    char msg[STRLEN] = "";
    size_t n = 0;
    char c;
    while (__real_read(LIVE_FD, &c, 1) == 1 && c != '\n')
        if (n + 1 < sizeof(msg)) msg[n++] = c;
    msg[n] = '\0';
    if (!n) die("live: empty comment");

    // bbs.c#recommend：推（type 0）、看板沒開 IP 記錄 ⇒ tail 是「 月/日 時:分」。
    const char *myid = "bob";
    int maxlength = 78 - 3 - 6 - 1 - 6 - (int)strlen(myid);
    char tail[STRLEN];
    SNPRINTF(tail, " %s", LIVE_DATE());
    char formatted[STRLEN * 2];
    FormatCommentString(formatted, sizeof(formatted), 0, myid, maxlength, msg, tail);
#if LIVE_FMT == 3
    char shown[sizeof(formatted)];
    UTF8_TO_MB(formatted, shown, sizeof(shown));
    STRLCPY(formatted, shown);
#endif
    // post.c 送出前去掉行尾換行（ipc_pub 那段）。
    size_t len = strlen(formatted);
    while (len > 0 && (formatted[len - 1] == '\n' || formatted[len - 1] == '\r'))
        formatted[--len] = '\0';

    ipc_pubsub_t ps;
    if (bufsz < sizeof(ps)) die("live: payload buffer");
    memset(&ps, 0, sizeof(ps));
    ps.bid = live_bid;
    ps.timestamp = (uint32_t)now;
    ps.aid = live_aid;
    STRLCPY(ps.text, formatted);
    memcpy(payload_buf, &ps, sizeof(ps));
    memset(hdr, 0, sizeof(*hdr));
    hdr->magic = IPC_MAGIC;
    hdr->version = IPC_VERSION;
    hdr->type = IPC_TYPE_LIVE_COMMENT;
    hdr->len = sizeof(ps);
    return 1;
}
WRAP_SIG(ipc_read_packet);
#endif

// 已讀資料服務（readmark.svc，bof/readmarks.c）：連不上時 bof 把每篇都當已讀（列表沒有未讀記號），
// mbbsd/readmarks.c#rdmk_tell_down 還在進第一個看板時 vmsg「文章已讀資料服務無法連線…」要按鍵
// ⇒ 每個場景的按鍵都錯位一格。真的 readmark.svc 要掛 BBS 的 SHM（driver 的是 calloc 的）⇒ 起一個
// 假服務（start_readmark_svc）：每個請求都回「OK 0」＝這個人沒有任何已讀紀錄（新帳號：全部未讀）。
// bof 連的 socket 是編譯期的 BBSHOME/run/readmark.svc.sock ⇒ 用 bof 的 rdmk_set_socket 改指到 driver 的。
// 它是 bof 的內部函式（bof_int.h）⇒ weak 引用：upstream 改名也連得起來，只是服務接不上（stderr 會說）。
// HAS_READMARK_SVC 1＝接。
#ifndef HAS_READMARK_SVC
#define HAS_READMARK_SVC -1
#endif
#if HAS_READMARK_SVC == 1
#include "bof.h"
#include <signal.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/un.h>
_Static_assert(__builtin_types_compatible_p(__typeof__(bof_bbs_read_marks_unavailable), int(void)),
               "bof_bbs_read_marks_unavailable 簽名變了");
extern void rdmk_set_socket(const char *path) __attribute__((weak));

static void readmark_serve(int ls)
{
    for (;;) {
        int c = accept(ls, NULL, NULL);
        if (c < 0) continue;
        // 請求是一行 "<CMD> <userid> <published> ..."；SAVE 的最後一欄是後面 payload 的長度，讀掉再回。
        char hdr[256];
        size_t n = 0;
        char ch;
        while (n + 1 < sizeof(hdr) && read(c, &ch, 1) == 1 && ch != '\n') hdr[n++] = ch;
        hdr[n] = '\0';
        if (!strncmp(hdr, "SAVE ", 5)) {
            const char *last = strrchr(hdr, ' ');
            unsigned long left = last ? strtoul(last + 1, NULL, 10) : 0;
            char buf[4096];
            while (left > 0) {
                ssize_t r = read(c, buf, left < sizeof(buf) ? left : sizeof(buf));
                if (r <= 0) break;
                left -= (unsigned long)r;
            }
        }
        if (write(c, "OK 0\n", 5) < 0) {}
        close(c);
    }
}

static void start_readmark_svc(void)
{
    if (!rdmk_set_socket) {
        fprintf(stderr, "driver: bof 沒有 rdmk_set_socket，假 readmark.svc 接不上\n");
        return;
    }
    static char sock[PATHLEN];
    char home[PATHLEN];
    if (!getcwd(home, sizeof(home))) die("getcwd");
    if (system("mkdir -p run")) die("mkdir run");
    snprintf(sock, sizeof(sock), "%s/run/readmark.svc.sock", home);
    int ls = socket(AF_UNIX, SOCK_STREAM, 0);
    struct sockaddr_un sa = { .sun_family = AF_UNIX };
    STRLCPY(sa.sun_path, sock);
    if (ls < 0 || bind(ls, (struct sockaddr *)&sa, sizeof(sa)) < 0 || listen(ls, 16) < 0)
        die("readmark socket");
    pid_t pid = fork();
    if (pid < 0) die("fork readmark");
    if (pid == 0) {
        // driver 被 capture.mjs 收掉時跟著走；stdin／stdout／fd 3 是 capture.mjs 的管線，一個都不能留。
        prctl(PR_SET_PDEATHSIG, SIGKILL);
        int null = open("/dev/null", O_RDWR);
        if (null < 0) _exit(127);
        dup2(null, 0); dup2(null, 1); dup2(null, 2);
        for (int fd = 3; fd < 256; fd++)
            if (fd != ls) close(fd);
        readmark_serve(ls);
        _exit(0);
    }
    close(ls);
    rdmk_set_socket(sock);
}
#endif

// 內容檢查（upstream 254a21b，content.svc）：推文／發文／信件／水球送出前問外部服務，擋下來時
// contentcheck.c#content_alert 畫「 內容檢查 ／ 未送出」整頁＋pressanykey。服務是站方私有的
// （規則、理由字串都不在 upstream），driver 沒有服務 ⇒ --wrap=content_filter：推文內容含「spam」
// 才擋（ui＝ALERT、理由用佔位英文字串，解析端不准認理由本文），其餘一律放行（跟服務連不上一樣）。
// generate.sh 看 upstream 有沒有 CONFIG_CONTENT_SVC 決定要不要在 pttbbs.conf 開它（HAS_CONTENT 1＝接）。
#if HAS_CONTENT == 1
#include "content.h"
int __wrap_content_filter(int kind, const char *userid, const char *ip, const char *board,
                          const char *target, unsigned flags, int extra, const char *path,
                          const char *title, const char *text, size_t text_len, int timeout_ms,
                          content_verdict_t *v)
{
    (void)userid; (void)ip; (void)board; (void)target; (void)flags; (void)extra;
    (void)path; (void)title; (void)text_len; (void)timeout_ms;
    memset(v, 0, sizeof(*v));
    if (kind != CONTENT_KIND_COMMENT || !text || !strstr(text, "spam"))
        return 0;
    v->deny = 1;
    v->ui = CONTENT_UI_ALERT;
    STRLCPY(v->reason, "placeholder reason from content.svc");
    return 1;
}
WRAP_SIG(content_filter);
#endif

// 使用限制提示（upstream 368f91f5，activity.svc）：服務拒絕 #AID／搜尋時帶「為什麼、到何時」的理由，
// read.c 改畫 contentcheck.c#activity_alert（vs_hdr2(" 使用限制 ", " 未搜尋 ")＋理由＋pressanykey）。
// 服務是站方私有的 ⇒ --wrap=activity_nav_track：只在 Mine 板（沒有別的場景在那裡搜尋）拒絕 AID 與
// 搜尋，理由用佔位字串（解析端不准認理由本文）；其餘一律放行、不延遲（跟服務沒開一樣）。
// ACTIVITY_KIND 2＝帶 on_delay 的簽名（f369626a 起，連 activity_read_post 一起接）、1＝帶 msg 的舊簽名。
// （第二個參數 upstream 由 time4_t firstlogin 改成 int32_t user_token：同一型別，簽名核對照樣過。）
#if ACTIVITY_KIND >= 1
#include "activity.h"
#if ACTIVITY_KIND == 2
// 限速通知（upstream f369626a）：服務回「slow <到何時> <理由>」時，read_post／enter_board／#AID／搜尋
// 在延遲之前先 on_delay(理由) ⇒ contentcheck.c#activity_slow_alert 畫 activity_alert(理由, " 限速中 ")
// 整頁＋pressanykey，按鍵後照常繼續（開文、進板、跳到那篇）。同一次限速只通知一次（common/bbs/activity.c
// 的 act_pause 用 static told 記）。場景用環境變數 PTT_SRC_ACTIVITY_SLOW 指定哪幾種要通知（逗號分隔：
// board／read／aid），每種只通知第一次；沒設＝跟服務沒開一樣，舊場景畫面不變。
static int activity_slow_once(const char *kind, activity_delay_fn on_delay)
{
    static char told[64];
    const char *want = getenv("PTT_SRC_ACTIVITY_SLOW");
    if (!want || !on_delay || !strstr(want, kind) || strstr(told, kind)) return 0;
    strlcat(told, kind, sizeof(told));
    on_delay("placeholder slow reason from activity.svc");
    return 1;
}

void __wrap_activity_read_post(const char *userid, time4_t firstlogin, uint32_t client_code,
                               int is_exempt, int bid, const char *filename,
                               activity_delay_fn on_delay)
{
    (void)userid; (void)firstlogin; (void)client_code; (void)is_exempt; (void)bid; (void)filename;
    activity_slow_once("read", on_delay);
}
WRAP_SIG(activity_read_post);

int __wrap_activity_nav_track(const char *userid, time4_t firstlogin, const char *hostip,
                              uint32_t client_code, int is_exempt, int nav_type, int target_bid,
                              int value, char *msg, size_t msgsz, activity_delay_fn on_delay)
{
    int *delay_ms = NULL;
    if (nav_type == ACTIVITY_NAV_BOARD_SWITCH) activity_slow_once("board", on_delay);
    else if (nav_type == ACTIVITY_NAV_SEARCH_AID) activity_slow_once("aid", on_delay);
#else
int __wrap_activity_nav_track(const char *userid, time4_t firstlogin, const char *hostip,
                              uint32_t client_code, int is_exempt, int nav_type, int target_bid,
                              int value, int *delay_ms, char *msg, size_t msgsz)
{
#endif
    (void)userid; (void)firstlogin; (void)hostip; (void)client_code; (void)is_exempt;
    (void)target_bid; (void)value;
    if (delay_ms) *delay_ms = 0;
    if (msg && msgsz) *msg = '\0';
    if (strcmp(currboard, "Mine") != 0) return 0;
    if (nav_type != ACTIVITY_NAV_SEARCH_AID && nav_type != ACTIVITY_NAV_SEARCH_SR) return 0;
    if (msg && msgsz) strlcpy(msg, "placeholder reason from activity.svc", msgsz);
    return 1;
}
WRAP_SIG(activity_nav_track);
#endif

// 使用者封鎖的作者（upstream 58307d9 起，friend.c#is_blocked_user 問 person.svc）：服務沒有 ⇒
// 假的只封鎖這一個 id，只有 list_marks 場景的看板有他的文章。HAS_BLOCK 1＝接。
#ifndef HAS_BLOCK
#define HAS_BLOCK -1
#endif
#if HAS_BLOCK == 1
#define BLOCKED_OWNER "blockeduser"
int __wrap_is_blocked_user(const char *userid)
{
    return userid && strcasecmp(userid, BLOCKED_OWNER) == 0;
}
WRAP_SIG(is_blocked_user);
#endif

// 權限規則（upstream 963ad17 起）：mbbsd 自己不判斷，每一步都問 bof.svc（Go，site/policy），沒有回應就全部
// 拒絕（看不到看板、進不了板）。mbbsd/access.c 經這兩個函式問 ⇒ --wrap 它們，照 site/policy/policy.go#Can
// 回答 tester（已認證、不是板主也沒有站務權限的一般使用者）的結果；用到新的能力時照那份規則補。
// HAS_BOF_RULES 1＝接。
#ifndef HAS_BOF_RULES
#define HAS_BOF_RULES -1
#endif
#if HAS_BOF_RULES == 1
#include "bof_svc.h"
// ACCESS_* 原本在 bbs_const.h，58cbcaa 起搬到 site_policy.h。
#if __has_include("site_policy.h")
#include "site_policy.h"
#endif
static bof_error_t driver_rule(bof_ability_t ability, const bof_target_t *target, bof_denial_t *why)
{
    const bof_post_t *post = target ? target->post : NULL;
    const int bid = target && target->community ? target->community->bbs_board_id : 0;
    const bool mine = post && strcasecmp(post->creator_name, cuser.userid) == 0;
    *why = BOF_DENIED_NONE;
    switch (ability) {
    case BOF_CAN_SEE_COMMUNITY:
    case BOF_CAN_CREATE_POST:
    case BOF_CAN_BBS_SIGN_PETITION:
        if (bid > 0) return BOF_OK;
        *why = BOF_DENIED_NO_COMMUNITY;
        return BOF_ERR_COULDNT_FIND_COMMUNITY;
    case BOF_CAN_CREATE_COMMENT:
    case BOF_CAN_CREATE_POST_LIKE:
        if (bid > 0 && post && !bof_bbs_post_hidden(post) && !bof_bbs_post_locked(post)) return BOF_OK;
        *why = BOF_DENIED_NO_COMMENTS;
        return BOF_ERR_LOCKED;
    case BOF_CAN_EDIT_POST:
    case BOF_CAN_DELETE_POST:
        if (mine) return BOF_OK;
        *why = BOF_DENIED_ROLE;
        return BOF_ERR_NO_POST_EDIT_ALLOWED;
    case BOF_CAN_CREATE_PRIVATE_MESSAGE:
    case BOF_CAN_BBS_VOTE_POLL:
        return BOF_OK;
    default:  // 板主、小組長、站務、警察的能力
        *why = BOF_DENIED_ROLE;
        return BOF_ERR_BBS_NOT_ALLOWED;
    }
}

int __wrap_bofsvc_check_abilities(const char *user, const bof_ability_t *abilities, int n,
                                  const bof_target_t *target, bof_error_t *errs, bof_denial_t *whys)
{
    (void)user;
    for (int i = 0; i < n; i++) {
        bof_denial_t why;
        errs[i] = driver_rule(abilities[i], target, &why);
        if (whys) whys[i] = why;
    }
    return 0;
}
WRAP_SIG(bofsvc_check_abilities);

int __wrap_bofsvc_get_community_access(const char *user, uint8_t *access, int n, int *complete)
{
    (void)user;
    memset(access, ACCESS_SEE, n);
    *complete = 1;
    return 0;
}
WRAP_SIG(bofsvc_get_community_access);
#endif

// #AID 找不到時去封存列表找（upstream bcc7336，bbs.c#enter_archive_at → bof_bbs_find_post）：會找封存的是
// nest.svc 那個後端（bof/backend/nest.c#nest_find_post），driver 用的檔案後端只找 .DIR ⇒ --wrap 補上同一步：
// 由檔名的時間算出年份，到 .DIR.a<年> 找同名的那筆。HAS_ARCHIVE_FIND 1＝接。
#ifndef HAS_ARCHIVE_FIND
#define HAS_ARCHIVE_FIND -1
#endif
#if HAS_ARCHIVE_FIND == 1
#include "bof.h"
bof_error_t __real_bof_bbs_find_post(const bof_post_key_t *key, bof_found_post_t *out);
bof_error_t __wrap_bof_bbs_find_post(const bof_post_key_t *key, bof_found_post_t *out)
{
    bof_error_t err = __real_bof_bbs_find_post(key, out);
    time_t t = atol(key->bbs_post_file + 2);
    struct tm tm;
    if (err == BOF_OK || key->bbs_post_file[0] != 'M' || !localtime_r(&t, &tm)) return err;
    char name[32], path[PATHLEN];
    snprintf(name, sizeof(name), FN_DIR ".a%d", tm.tm_year + 1900);
    setbfile(path, key->community, name);
    FILE *fp = fopen(path, "r");
    if (!fp) return err;
    fileheader_t fh;
    for (int i = 1; fread(&fh, sizeof(fh), 1, fp) == 1; i++) {
        if (strcmp(fh.filename, key->bbs_post_file) != 0) continue;
        STRLCPY(out->bbs_dir, path);
        out->bbs_index = i;
        err = BOF_OK;
        break;
    }
    fclose(fp);
    return err;
}
WRAP_SIG(bof_bbs_find_post);
#endif

// 信箱（upstream bfc56ef 起只在 mailbox.svc，home/…/.DIR 與 M.* 是它的快取）：封數、列表、已讀都要問服務，連不上就是
// 「您沒有來信」、進不了信箱 ⇒ --wrap：服務沒回應時直接讀寫 driver 種的 .DIR（之前的檔案後端也是這樣）。信件
// 內容不用：bof 問不到服務會自己讀那個檔。之前的 upstream 問得到檔案後端，不受影響。HAS_MAILBOX_SVC 1＝接。
#ifndef HAS_MAILBOX_SVC
#define HAS_MAILBOX_SVC -1
#endif
#if HAS_MAILBOX_SVC == 1
#include "bof.h"
static FILE *open_mailbox_dir(const char *mailbox)
{
    char dir[PATHLEN];
    sethomedir(dir, mailbox);
    return fopen(dir, "r");
}

bof_error_t __real_bof_bbs_get_mailbox_counts(const char *mailbox, int *mails, int *unread, int *trash);
bof_error_t __wrap_bof_bbs_get_mailbox_counts(const char *mailbox, int *mails, int *unread, int *trash)
{
    bof_error_t err = __real_bof_bbs_get_mailbox_counts(mailbox, mails, unread, trash);
    FILE *fp = err == BOF_OK ? NULL : open_mailbox_dir(mailbox);
    if (!fp) return err;
    fileheader_t fh;
    int total = 0, fresh = 0;
    for (; fread(&fh, sizeof(fh), 1, fp) == 1; total++)
        if (!(fh.filemode & FILE_READ)) fresh++;
    fclose(fp);
    if (mails) *mails = total;
    if (unread) *unread = fresh;
    return BOF_OK;
}
WRAP_SIG(bof_bbs_get_mailbox_counts);

bof_error_t __real_bof_get_private_messages(const bof_get_private_messages_t *req, bof_private_message_t *out,
                                            int *count, int *total);
bof_error_t __wrap_bof_get_private_messages(const bof_get_private_messages_t *req, bof_private_message_t *out,
                                            int *count, int *total)
{
    bof_error_t err = __real_bof_get_private_messages(req, out, count, total);
    FILE *fp = err == BOF_OK || req->bbs_trash ? NULL : open_mailbox_dir(req->bbs_mailbox);
    if (!fp) return err;
    fileheader_t fh;
    int all = 0, n = 0;
    for (; fread(&fh, sizeof(fh), 1, fp) == 1; all++) {
        if (all < req->offset || n >= req->limit) continue;
        if (out[n].bbs_header) bof_post_import_stored(out[n].bbs_header, &fh);
        n++;
    }
    fclose(fp);
    if (count) *count = n;
    if (total) *total = all;
    return BOF_OK;
}
WRAP_SIG(bof_get_private_messages);

// 讀過的信要記下來：不然回列表後未讀的「+」還在。
bof_error_t __real_bof_mark_private_message_as_read(const bof_actor_t *actor, const bof_private_message_ref_t *pm,
                                                    int read);
bof_error_t __wrap_bof_mark_private_message_as_read(const bof_actor_t *actor, const bof_private_message_ref_t *pm,
                                                    int read)
{
    bof_error_t err = __real_bof_mark_private_message_as_read(actor, pm, read);
    if (err == BOF_OK) return err;
    char dir[PATHLEN];
    sethomedir(dir, pm->bbs_mailbox);
    FILE *fp = fopen(dir, "r+");
    if (!fp) return err;
    fileheader_t fh;
    while (fread(&fh, sizeof(fh), 1, fp) == 1) {
        if (strcmp(fh.filename, pm->bbs_filename) != 0) continue;
        fh.filemode = read ? fh.filemode | FILE_READ : fh.filemode & ~FILE_READ;
        fseek(fp, -(long)sizeof(fh), SEEK_CUR);
        fwrite(&fh, sizeof(fh), 1, fp);
        break;
    }
    fclose(fp);
    return BOF_OK;
}
WRAP_SIG(bof_mark_private_message_as_read);
#endif

#define MAX_FAV 16
static char fav_names[MAX_FAV][IDLEN + 1];
static int fav_count = 0;

// 水球只在 wmsg 入口才送進 currutmp：其他場景的畫面不能被它改到（fixture 要逐位元組不變）。
#define MAX_WB MAX_MSGS
static char wb_from[MAX_WB][IDLEN + 1];
static char wb_text[MAX_WB][76];
static int wb_count = 0;

// 寄件人各佔一個 UINFO（線上使用者表）。WMSG_KIND 2：照 ipc.svc 投遞的樣子交給 chat_on_write_deliver，
// 以 non-modal 收（同 livepost.c 的實況模式：只記進 chat store、不當場彈出等鍵）。
// WMSG_KIND 1／0：訊息照 common/bbs/message.c#write_message_full 填進 currutmp->msgs ——
// 不直接呼叫它：它會對收件人（＝自己）送 SIGUSR2。
#if WMSG_KIND >= 0 && defined(UINFO)
static void inject_waterballs(void)
{
    int users = 0;
    for (int i = 0; i < wb_count; i++) {
        int slot = 0;
        for (int u = 1; u <= users; u++)
            if (strcmp(UINFO[u].userid, wb_from[i]) == 0)
                slot = u;
        if (!slot) {
            slot = ++users;
            userinfo_t *u = &UINFO[slot];
            STRLCPY(u->userid, wb_from[i]);
            u->pid = 10000 + slot;
            u->UT_WMSG = UT_WMSG_ON;
        }
#if WMSG_KIND >= 2
        WMSG_IPC_T w;
        memset(&w, 0, sizeof(w));
        STRLCPY(w.from_userid, wb_from[i]);
        STRLCPY(w.to_userid, currutmp->userid);
        w.from_pid = (uint32_t)UINFO[slot].pid;
        w.from_uslot = slot;
        w.msgmode = MSGMODE_WRITE;
        w.timestamp = (uint32_t)now;
        STRLCPY(w.text, wb_text[i]);
        bool prev = chat_set_nonmodal(true);
        WMSG_DELIVER(&w);
        chat_set_nonmodal(prev);
#else
        msgque_t *m = &currutmp->msgs[i];
        m->pid = UINFO[slot].pid;
        STRLCPY(m->userid, wb_from[i]);
        m->msgmode = MSGMODE_WRITE;
        STRLCPY(m->last_call_in, wb_text[i]);
        m->uslot = slot;
        currutmp->msgcount = i + 1;
#endif
    }
}
#endif

#if HAS_GEM_SVC == 1
// upstream 74023bbe 起精華區只在 gem.svc（bof/service/gem，Go）：mbbsd/gem.c 的列表與文章都經
// common/bbs/gem.c 問它，man/ 下的檔案只剩 gem.ctl import 的來源。seed 照舊寫 man/（E 列），
// 種完由 start_gem_svc 起一個 upstream 自己的 gem.svc（generate.sh 編好、經 PTT_SRC_GEM_SVC 傳進來），
// 用 gem_root_import 匯入有精華區的看板（＝gem.ctl import），再補上文摘（gem_digest_add）。
#include <signal.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/un.h>
// upstream 9b7d13a 把 gem.h 改名 gem_svc.h（函式名不變）。
#if __has_include("gem_svc.h")
#include "gem_svc.h"
#else
#include "gem.h"
#endif
#define MAX_GEM 16
static char gem_boards[MAX_GEM][IDLEN + 1];
static int gem_board_count = 0;
static struct {
    char board[IDLEN + 1];
    fileheader_t fh;
    char fpath[PATHLEN];
} gem_digests[MAX_GEM];
static int gem_digest_count = 0;

static void gem_note_board(const char *bname)
{
    for (int i = 0; i < gem_board_count; i++)
        if (strcmp(gem_boards[i], bname) == 0) return;
    if (gem_board_count >= MAX_GEM) die("too many gem boards");
    STRLCPY(gem_boards[gem_board_count++], bname);
}

#if HAS_GEM_DIGEST == 1
// 文摘（upstream c0ce95bf）：bbs.c#good_post 的 gem_digest_add 在精華區頂層加一個 GEM_DIGEST_DIR 目錄
// （common/bbs/gem_digest.c#digest_dir_item）、裡面放文章副本（#digest_item）。這裡寫成同樣兩筆的
// man/ 檔案、跟 E 列一起經 gem_root_import 匯入，不直接呼叫 gem_digest_add：它的項目時間是 gem.svc
// 的現在時間（Go，driver 釘死的 time() 管不到），列表日期欄每天不同 ⇒ fixture 不穩；匯入則保留
// 檔案 mtime（跟 E 列一樣釘成 FIXED_NOW）。種完才寫（seed 讀完）＝目錄排在 E 列之後，同 good_post
// 在精華區已有內容後才收第一篇。
static void seed_gem_digests(void)
{
    char apath[PATHLEN], ddir[PATHLEN], path[PATHLEN], cmd[PATHLEN * 2];
    struct utimbuf ut = { FIXED_NOW, FIXED_NOW };
    for (int i = 0; i < gem_digest_count; i++) {
        const char *bname = gem_digests[i].board;
        const fileheader_t *post = &gem_digests[i].fh;
        setapath(apath, bname);
        snprintf(ddir, sizeof(ddir), "%s/" GEM_DIGEST_DIR, apath);
        if (access(ddir, F_OK) < 0) {
            snprintf(cmd, sizeof(cmd), "mkdir -p %s", ddir);
            if (system(cmd)) die("mkdir digest");
            fileheader_t h;  // digest_dir_item
            memset(&h, 0, sizeof(h));
            STRLCPY(h.filename, GEM_DIGEST_DIR);
            STRLCPY(h.owner, "SYSOP");
            STRLCPY(h.title, GEM_DIGEST_TITLE);
            fhdr_set_date(&h, (time4_t)time(NULL));
            snprintf(path, sizeof(path), "%s/" FN_DIR, apath);
            if (append_record(path, &h, sizeof(h)) < 0) die("append_record digest dir");
        }
        fileheader_t h;  // digest_item
        memset(&h, 0, sizeof(h));
        STRLCPY(h.filename, post->filename);
        if (h.filename[0] == 'G' || h.filename[0] == 'L')
            h.filename[0] = 'M';
        STRLCPY(h.owner, post->owner);
        memcpy(h.date, post->date, sizeof(h.date));
        snprintf(h.title, sizeof(h.title), "\xa1\xba %s", post->title);  // Big5「◇ 」
        snprintf(path, sizeof(path), "%s/%s", ddir, h.filename);
        if (Copy(gem_digests[i].fpath, path) < 0) die("digest copy");
        if (utime(path, &ut) < 0) die("utime digest");
        snprintf(path, sizeof(path), "%s/" FN_DIR, ddir);
        if (append_record(path, &h, sizeof(h)) < 0) die("append_record digest");
        if (utime(ddir, &ut) < 0) die("utime digest dir");
        gem_note_board(bname);
    }
}
#endif

static void start_gem_svc(void)
{
#if HAS_GEM_DIGEST == 1
    seed_gem_digests();
#endif
    if (!gem_board_count) return;
    // generate.sh 編不出 gem.svc 時不給（它記成降級）：只有進精華區的場景會壞，其餘場景照常產出。
    const char *svc = getenv("PTT_SRC_GEM_SVC");
    if (!svc || !*svc) {
        fprintf(stderr, "driver: no PTT_SRC_GEM_SVC, gem area left empty\n");
        return;
    }
    static char sock[PATHLEN];
    char home[PATHLEN];
    if (!getcwd(home, sizeof(home))) die("getcwd");
    snprintf(sock, sizeof(sock), "%s/run/gem.svc.sock", home);
    // etc/gem.svc.conf 空檔＝全用預設（config.Load），沒有的話 gem.svc 開檔失敗就結束。
    if (system("mkdir -p run log db etc && : > etc/gem.svc.conf")) die("mkdir gem.svc dirs");
    pid_t pid = fork();
    if (pid < 0) die("fork gem.svc");
    if (pid == 0) {
        // driver 被 capture.mjs 收掉時跟著走（-D：前景、不 fork 到背景）。
        prctl(PR_SET_PDEATHSIG, SIGKILL);
        int null = open("/dev/null", O_RDWR);
        int logfd = open("log/gem.svc.out", O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (null < 0 || logfd < 0) _exit(127);
        // stdin／stdout 是 capture.mjs 的按鍵與畫面管線、fd 3 是實況推文：一個都不能碰。
        dup2(null, 0); dup2(logfd, 1); dup2(logfd, 2);
        for (int fd = 3; fd < 256; fd++) close(fd);
        execl(svc, svc, "-D", "-bbshome", home, "-socket", sock, (char *)NULL);
        _exit(127);
    }
    gem_set_socket(sock);
    int up = 0;
    for (int i = 0; i < 300 && !up; i++) {
        int fd = socket(AF_UNIX, SOCK_STREAM, 0);
        struct sockaddr_un sa = { .sun_family = AF_UNIX };
        STRLCPY(sa.sun_path, sock);
        up = fd >= 0 && connect(fd, (struct sockaddr *)&sa, sizeof(sa)) == 0;
        if (fd >= 0) close(fd);
        if (!up) usleep(50 * 1000);
    }
    if (!up) die("gem.svc did not start (see log/gem.svc.out)");
    for (int i = 0; i < gem_board_count; i++) {
        char root[GEM_ROOT_SIZE];
        snprintf(root, sizeof(root), "board:%s", gem_boards[i]);
        if (gem_root_import(root) < 0) {
            fprintf(stderr, "gem_root_import %s: %s\n", root, gem_last_error());
            die("gem_root_import");
        }
    }
}
#elif HAS_GEM_DIGEST == 1
#error "gem_digest_add without gem.svc"
#endif

static void seed(const char *path, const char *entry)
{
    FILE *fp = fopen(path, "r");
    if (!fp) die("seed open");
    char line[1024], dir[PATHLEN];
    int bid = 0;
    char bname[IDLEN + 1] = "";
    int serial = 0, bottoms = 0;
    char last_article[PATHLEN] = ""; // T 列接在這篇的檔尾
    int skip = 0; // 不屬於這個入口的 O 看板：到下一個 B 為止都略過
    while (fgets(line, sizeof(line), fp)) {
        line[strcspn(line, "\n")] = 0;
        char *f[8] = {0};
        int n = 0;
        for (char *p = line; n < 8; ) {
            f[n++] = p;
            char *t = strchr(p, '\t');
            if (!t) break;
            *t = 0;
            p = t + 1;
        }
        if (f[0][0] == 'B')
            skip = n >= 6 && strchr(f[5], 'O') &&
                   (strncmp(entry, "read:", 5) != 0 || strcmp(entry + 5, f[1]) != 0);
        if (skip) continue;
        if (f[0][0] == 'B' && n >= 5) {
            boardheader_t *bh = &SHM->bcache[bid];
            memset(bh, 0, sizeof(*bh));
            STRLCPY(bh->brdname, f[1]);
            STRLCPY(bh->bclass, f[2]);
            STRLCPY(bh->desc, f[3]);
            set_moderators(bh, f[4]);
            // 板上人數：upstream 0805e2e7 起只在 SHM->brt（boardrt_t）、boardheader_t 的是 deprecated_nuser。
            // driver 自己 calloc SHM、不走 attach（那裡才從舊欄位搬進 brt）⇒ 直接寫 brt。
            // HAS_BRT 1＝brt、0＝舊的 bh->nuser、-1＝都不認得（不寫）。
#if HAS_BRT == 1
            SHM->brt[bid].nuser = 42;
#elif HAS_BRT == 0
            bh->nuser = 42;
#endif
            // 分類看板：G＝群組（目錄，BRD_GROUPBOARD）；parent＝所屬群組（gid，
            // cache.c#resolve_board_group 依它串子清單）。主功能表 C 的根是 bid 1。
            if (n >= 6 && strchr(f[5], 'G'))
                bh->brdattr |= BRD_GROUPBOARD;
            if (n >= 7 && f[6][0]) {
                for (int i = 0; i < bid; i++)
                    if (!strcasecmp(SHM->bcache[i].brdname, f[6]))
                        bh->gid = i + 1;
                if (!bh->gid) die("parent before B");
            }
            bid++;
            SHM->Bnumber = bid;
            bottoms = 0;
            STRLCPY(bname, f[1]);
            setbpath(dir, bname);
            char cmd[PATHLEN * 2];
            snprintf(cmd, sizeof(cmd), "mkdir -p %s", dir);
            if (system(cmd)) die("mkdir");
            // 沒有 .DIR 的看板 enter_board 會失敗：先建一個空的。
            setbdir(dir, bname);
            FILE *df = fopen(dir, "a");
            if (!df) die("touch .DIR");
            fclose(df);
        } else if (f[0][0] == 'G' && n >= 4) {
            // 批次產生 <count> 篇「<title> <i>」：填滿高終端的一頁用。
            if (!bid) die("G before B");
            int count = atoi(f[1]);
            for (int i = 1; i <= count; i++) {
                fileheader_t fh;
                memset(&fh, 0, sizeof(fh));
                snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790000000 + serial, serial);
                serial++;
                STRLCPY(fh.owner, f[2]);
                STRLCPY(fh.date, "10/01");
                snprintf(fh.title, sizeof(fh.title), "%s %d", f[3], i);
                setbdir(dir, bname);
                if (append_record(dir, &fh, sizeof(fh)) < 0) die("append_record");
            }
        } else if (f[0][0] == 'A' && n >= 6) {
            if (!bid) die("A before B");
            fileheader_t fh;
            memset(&fh, 0, sizeof(fh));
            snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790000000 + serial, serial);
            serial++;
            STRLCPY(fh.owner, f[1]);
            STRLCPY(fh.date, f[2]);
            // 淨推數。fileheader_t 的欄位：upstream b500faf 把 char pad＋char recommend 併成 int16_t rating、
            // 8d5a7928 改名 score、5c1cd6bb 改名 upvote 並另拿 reserved 尾端當 downvote（列表顯示
            // FHDR_SCORE＝upvote - downvote；downvote 已 memset 0 ⇒ 淨推數寫進 upvote，畫面不變）。
            // FH_RATING_KIND 3＝upvote、2＝score、1＝rating、0＝recommend、-1＝都不認得（不寫）。
#if FH_RATING_KIND == 3
            fh.upvote = atoi(f[3]);
#elif FH_RATING_KIND == 2
            fh.score = atoi(f[3]);
#elif FH_RATING_KIND == 1
            fh.rating = atoi(f[3]);
#elif FH_RATING_KIND == 0
            fh.recommend = atoi(f[3]);
#endif
            if (strchr(f[4], 'm')) fh.filemode |= FILE_MARKED;
            if (strchr(f[4], 's')) fh.filemode |= FILE_SOLVED;
            if (strchr(f[4], 'h')) fh.filemode |= FILE_HIDE;
            STRLCPY(fh.title, f[5]);
            // 置底：upstream 的置底是 boardheader_t.bottom[] 裡的 AID 參照（指回 .DIR 裡
            // 掛 FILE_BOTTOM 的原文，common/bbs/cache.c#resolve_board_bottoms），列表尾端
            // 另外畫一列 ★。舊版另存 .DIR.bottom 副本的做法已移除。
            if (strchr(f[4], 'b')) {
                if (bottoms >= MAX_BOTTOM_POSTS) die("too many bottoms");
                fh.filemode |= FILE_BOTTOM;
                SHM->bcache[bid - 1].bottom[bottoms++] = fn2aidu(fh.filename);
            }
            char fpath[PATHLEN];
            setbfile(fpath, bname, fh.filename);
            FILE *af = fopen(fpath, "w");
            if (af) {
                // pmore 認的檔頭（作者／看板、標題、時間）＋本文。標題／時間是 Big5 跳脫
                // （本檔是 UTF-8；字串拆開寫，免得 \xc3 吃掉後面的 D）。
                fprintf(af, STR_AUTHOR1 " %s (%s) " STR_POST1 " %s\n", fh.owner, fh.owner, bname);
                fprintf(af, "\xbc\xd0\xc3" "D: %s\n", fh.title);
                fprintf(af, "\xae\xc9\xb6\xa1: Sun Sep 27 12:00:00 2026\n");
                fprintf(af, "\nbody\n");
                fclose(af);
            }
            STRLCPY(last_article, fpath);
            // 收入文摘：同 bbs.c#good_post——檔名首字換成 G 複製一份、filemode 清零後
            // append 到看板的 fn_mandex（文摘模式的 .DIR，stuff.c#setbdir），原文掛 FILE_DIGEST。
            // upstream c0ce95bf 起文摘改成精華區的 DIGEST 目錄（fn_mandex、MODE_DIGEST 都拿掉）：
            // g 走 common/bbs/gem_digest.c#gem_digest_add（bbs.c#good_post 同一條），不再掛 FILE_DIGEST；
            // 它要 gem.svc ⇒ 先記下來，種完由 start_gem_svc 補。
#if HAS_GEM_DIGEST == 1
            if (strchr(f[4], 'g')) {
                if (gem_digest_count >= MAX_GEM) die("too many digests");
                STRLCPY(gem_digests[gem_digest_count].board, bname);
                gem_digests[gem_digest_count].fh = fh;
                STRLCPY(gem_digests[gem_digest_count].fpath, fpath);
                gem_digest_count++;
            }
#elif HAS_GEM_DIGEST == 0
            if (strchr(f[4], 'g')) {
                fileheader_t digest = fh;
                digest.filename[0] = 'G';
                digest.filemode = 0;
                char gpath[PATHLEN];
                setbfile(gpath, bname, digest.filename);
                if (Copy(fpath, gpath) < 0) die("digest copy");
                setbfile(dir, bname, fn_mandex);
                if (append_record(dir, &digest, sizeof(digest)) < 0) die("append_record digest");
                fh.filemode |= FILE_DIGEST;
            }
#endif
            setbdir(dir, bname);
            if (append_record(dir, &fh, sizeof(fh)) < 0) die("append_record");
        } else if (f[0][0] == 'Y' && n >= 5) {
            // 封存的舊文章：檔案仍在看板目錄，列表搬到 .DIR.a<年>（bbs.c#read_archive_year、
            // site/adapter/fs/backend.c#bof_fs_get_archive_years 逐年找這個檔）。舊 upstream 沒有它 ⇒ 沒人讀，無害。
            if (!bid) die("Y before B");
            fileheader_t fh;
            memset(&fh, 0, sizeof(fh));
            // 檔名的時間要落在那一年：#AID 由檔名算出年份去找 .DIR.a<年>（fs/backend.c#archive_dir）。
            snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X",
                     (atoi(f[1]) - 1970) * 31556952 + 40 * 86400 + serial, serial);
            serial++;
            STRLCPY(fh.owner, f[2]);
            STRLCPY(fh.date, f[3]);
            STRLCPY(fh.title, f[4]);
            char fpath[PATHLEN], ypath[PATHLEN], yname[32];
            setbfile(fpath, bname, fh.filename);
            FILE *yf = fopen(fpath, "w");
            if (!yf) die("archive file");
            fprintf(yf, STR_AUTHOR1 " %s (%s) " STR_POST1 " %s\n", fh.owner, fh.owner, bname);
            fprintf(yf, "\xbc\xd0\xc3" "D: %s\n", fh.title);
            fprintf(yf, "\xae\xc9\xb6\xa1: Sun Sep 27 12:00:00 2026\n");
            fprintf(yf, "\nbody\n");
            fclose(yf);
            STRLCPY(last_article, fpath);
            snprintf(yname, sizeof(yname), FN_DIR ".a%d", atoi(f[1]));
            setbfile(ypath, bname, yname);
            if (append_record(ypath, &fh, sizeof(fh)) < 0) die("append_record archive");
        } else if (f[0][0] == 'E' && n >= 3) {
            // 精華區一個檔案項目（man/boards/<c>/<板>/.DIR，bbs.c#b_man 的 setapath）。
            // 標題照 a_copyitem 的慣例帶「◇ 」前綴，寫在 seed 裡。
            if (!bid) die("E before B");
            char apath[PATHLEN], fpath[PATHLEN], cmd[PATHLEN * 2];
            setapath(apath, bname);
            snprintf(cmd, sizeof(cmd), "mkdir -p %s", apath);
            if (system(cmd)) die("mkdir man");
            fileheader_t fh;
            memset(&fh, 0, sizeof(fh));
            snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790000000 + serial, serial);
            serial++;
            STRLCPY(fh.owner, f[1]);
            STRLCPY(fh.title, f[2]);
            snprintf(fpath, sizeof(fpath), "%s/%s", apath, fh.filename);
            FILE *ef = fopen(fpath, "w");
            if (!ef) die("man file");
            fprintf(ef, STR_AUTHOR1 " %s (%s) " STR_POST1 " %s\n", fh.owner, fh.owner, bname);
            fprintf(ef, "\xbc\xd0\xc3" "D: %s\n", fh.title);
            fprintf(ef, "\xae\xc9\xb6\xa1: Sun Sep 27 12:00:00 2026\n");
            fprintf(ef, "\nbody\n");
            fclose(ef);
            // 精華區列表的日期欄是檔案 mtime（announce.c 的 dasht → a_timestamp），不釘死的話
            // fixture 每天都不一樣。
            struct utimbuf ut = { FIXED_NOW, FIXED_NOW };
            if (utime(fpath, &ut) < 0) die("utime man");
            snprintf(dir, sizeof(dir), "%s/" FN_DIR, apath);
            if (append_record(dir, &fh, sizeof(fh)) < 0) die("append_record man");
#if HAS_GEM_SVC == 1
            gem_note_board(bname);
#endif
        } else if (f[0][0] == 'N' && n >= 2) {
            if (!bid) die("N before B");
            char fpath[PATHLEN];
            setbfile(fpath, bname, fn_notes);
            FILE *nf = fopen(fpath, "a");
            if (!nf) die("notes open");
            fprintf(nf, "%s\n", f[1]);
            fclose(nf);
            // Read() 只在 bupdate 非 0 時畫進板畫面（bbs.c#Read 的 board_note_time）；
            // upstream daaa9285 起改看 uint8_t bnote（0/1），bupdate 改名 deprecated_bupdate。
            // HAS_BNOTE 1＝bnote、0＝bupdate、-1＝都不認得（進板畫面出不來）。
#if HAS_BNOTE == 1
            SHM->bcache[bid - 1].bnote = 1;
#elif HAS_BNOTE == 0
            SHM->bcache[bid - 1].bupdate = FIXED_NOW;
#endif
        } else if (f[0][0] == 'T' && n >= 2) {
            // 文章檔尾的一列（原樣，含行首空白）：發信站「※ 」列與 post.svc 的新格式推文
            // （upstream 87c3a1f3 起 "|id[!]|內容|ip 日期 時間|[~]N"＋"| 續行"；之前是 "[N] id creation"＋"  內容"）。
            // pmore 從最後一個「※ 」列之後畫成推文。
            // upstream 904baa9a／ea9fe3d6 起推文列以 RS（0x1e，comments.c#COMMENT_LINE_MARK）開頭：
            // "RS[*][-|!]id|[~]N|MM/DD/YYYY HH:MM|[ip]|內容"＋續行 "RS[*]+id|內容"，在哪都畫成推文。
            // 種子是文字檔，RS 寫成行首的 "\x1e"（4 個 ASCII 字元），這裡換回位元組。
            if (!last_article[0]) die("T before A");
            FILE *tf = fopen(last_article, "a");
            if (!tf) die("article append");
            const char *tline = f[1];
            if (!strncmp(tline, "\\x1e", 4)) {
                fputc(0x1e, tf);
                tline += 4;
            }
            fprintf(tf, "%s\n", tline);
            fclose(tf);
        } else if (f[0][0] == 'F' && n >= 2) {
            if (fav_count >= MAX_FAV) die("too many favs");
            STRLCPY(fav_names[fav_count], f[1]);
            fav_count++;
        } else if (f[0][0] == 'L' && n >= 4) {
            // 一封信（tester 的信箱 .DIR＋信件內容，mail.c#mail_read 用 more() 開）。
            fileheader_t fh;
            memset(&fh, 0, sizeof(fh));
            snprintf(fh.filename, sizeof(fh.filename), "M.%d.A.%03X", 1790000000 + serial, serial);
            serial++;
            STRLCPY(fh.owner, f[1]);
            STRLCPY(fh.date, f[2]);
            STRLCPY(fh.title, f[3]);
            char mpath[PATHLEN];
            sethomefile(mpath, "tester", fh.filename);
            FILE *mf = fopen(mpath, "w");
            if (!mf) die("mail file");
            // 站內信的檔頭（edit.c#write_header 的寄信分支：作者／標題／時間，沒有看板欄）。
            fprintf(mf, STR_AUTHOR1 " %s (%s)\n", fh.owner, fh.owner);
            fprintf(mf, "\xbc\xd0\xc3" "D: %s\n", fh.title);
            fprintf(mf, "\xae\xc9\xb6\xa1: Sun Sep 27 12:00:00 2026\n");
            fprintf(mf, "\nbody\n");
            fclose(mf);
            STRLCPY(last_article, mpath);
            sethomedir(dir, "tester");
            if (append_record(dir, &fh, sizeof(fh)) < 0) die("append_record mail");
        } else if (f[0][0] == 'W' && n >= 3) {
            if (wb_count >= MAX_WB) die("too many waterballs");
            STRLCPY(wb_from[wb_count], f[1]);
            STRLCPY(wb_text[wb_count], f[2]);
            wb_count++;
        }
    }
    fclose(fp);
    // getbnum 對 bsorted 做二分搜尋：用 upstream 自己的排序（板名／分類兩份）。
    sort_bcache();
    for (int i = 1; i <= bid; i++)
        setbtotal(i);
}

// 進入點：generate.sh 以 -Wl,--wrap=main 連結 ⇒ C runtime 呼叫的 main 進到這裡；upstream 的 main
// 照樣連進去但沒人呼叫（不必像以前找出 mbbsd.o 改名，物件檔在哪個目錄都一樣）。
int __wrap_main(int argc, char *argv[])
{
    if (argc < 4) die("usage: driver <bbshome> <seed> <entry> [rows]");
    int rows = argc >= 5 ? atoi(argv[4]) : 24;
    if (rows < 24) die("rows");
    if (chdir(argv[1])) die("chdir");

    SHM = calloc(1, sizeof(SHM_t));
    if (!SHM) die("calloc");
    SHM->version = SHM_VERSION;
    SHM->size = sizeof(SHM_t);
    SHM->loaded = 1;
    // upstream 5b0a994c 把 Btouchtime／Ftouchtime 改名 deprecated_*（行為不變），ee77f6c3 起沒人讀。
    // a99d018 起 SHM 只剩 Ptouchtime（兩個 deprecated_* 拿掉了）。
    // HAS_DEPRECATED_TOUCH 1＝新名、0＝舊名、2＝都拿掉了、-1＝認不得（2 跟 -1 寫的一樣，只寫 Ptouchtime；
    // 2 排在候選值最後：前兩個都編不過才是「拿掉了」，不算降級）。
#if HAS_DEPRECATED_TOUCH == 1
    SHM->deprecated_Btouchtime = SHM->Ptouchtime = SHM->deprecated_Ftouchtime = 1;
#elif HAS_DEPRECATED_TOUCH == 0
    SHM->Btouchtime = SHM->Ptouchtime = SHM->Ftouchtime = 1;
#elif HAS_DEPRECATED_TOUCH == 2
    SHM->Ptouchtime = 1;
#else
    SHM->Ptouchtime = 1;
#endif
    bcache = SHM->bcache;

#if UTMP_KIND == 1
    UTMP = calloc(1, sizeof(utmp_shm_t));
    if (!UTMP) die("calloc utmp");
    UTMP->version = UTMP_SHM_VERSION;
    UTMP->size = sizeof(utmp_shm_t);
    UTMP->ready = 1;
#endif
#ifdef UINFO
    currutmp = &UINFO[0];
#else
    currutmp = calloc(1, sizeof(userinfo_t));
    if (!currutmp) die("calloc currutmp");
#endif
    STRLCPY(pwcuser.userid, "tester");
    STRLCPY(currutmp->userid, "tester");
    pwcuser.userlevel = PERM_BASIC | PERM_CHAT | PERM_PAGE | PERM_POST | DRIVER_PERM_ACCEPTED | PERM_READMAIL;
    // 登入流程走完的旗標（mbbsd.c#user_login 最後才設）：Ctrl+Z 快速切換（menu.c#ZA_Select）、
    // Ctrl+U 等全域鍵沒有它一律不理。
    is_login_ready = 1;
    currutmp->pid = getpid();
    now = FIXED_NOW;
    login_start_time = FIXED_NOW;

    char home[PATHLEN];
    sethomepath(home, "tester");
    char cmd[PATHLEN * 2];
    // tmp/：真站台 BBSHOME 本來就有。upstream bof 起編輯／發文的草稿寫在 tmp/post.<pid>.<n>
    // （post.c#post_draft_path），沒有它 edit_post 只會畫「系統錯誤，無法準備編輯檔案」。
    snprintf(cmd, sizeof(cmd), "mkdir -p %s tmp", home);
    if (system(cmd)) die("mkdir home");

    seed(argv[2], argv[3]);
#if HAS_GEM_SVC == 1
    start_gem_svc();
#endif
#if HAS_READMARK_SVC == 1
    start_readmark_svc();
#endif

    // init_io 沒叫的話 pfterm 的輸出緩衝不存在，什麼都不會寫出來。
    init_io();
#if HAS_IPC_FD == 1
    int ipc_attach_fd;
    // upstream acee9aa 起等鍵也等 IPC service 的 fd；沒連上時改成每 2～3 秒醒來重連（有逾時的等待），
    // WAIT_MARK 永遠不出現。掛一個永遠不會可讀的 pipe 當 IPC fd ⇒ 回到無限期等待（select(NULL)／poll(INFTIM)）。
#if HAS_LIVE == 1
    // 實況推文從 fd 3 進來（見 __wrap_ipc_read_packet）；capture.mjs 一直開著它，沒寫就永遠不可讀。
    if (fcntl(LIVE_FD, F_GETFD) < 0) die("live fd 3");
    ipc_attach_fd = LIVE_FD;
    vkey_set_ipc_handler(IPC_HANDLER);
#else
    int ipc_pipe[2];
    if (pipe(ipc_pipe)) die("ipc pipe");
    ipc_attach_fd = ipc_pipe[0];
#endif
    vkey_attach_ipc(ipc_attach_fd);
    driver_ipc_fd = ipc_attach_fd;
#endif
    term_init();
    term_set_size(80, rows);
    initscr();

#if NEWMAIL_KIND == 1
    // alerts_get 第一次被叫才看信箱（mail.c#load_mailalert，登入時的那一次 driver 沒走）：seed 的 L 信是未讀的
    // ⇒ 每個場景的標題列都會變成「你有新信件」、主功能表游標停在 Mail。照 NEWMAIL_KIND 0 的樣子（alerts
    // 只有 menu:newmail 會設）先載入再清掉。
    alerts_clear(ALERT_NEW_MAIL);
#endif
    const char *entry = argv[3];
    if (strncmp(entry, "read:", 5) == 0) {
        // currboard 先清空：brc_initial_board 看到同名會走捷徑、不設 currbid。
        currboard = "";
        if (enter_board(entry + 5) < 0) die("enter_board");
        Read();
    } else if (strcmp(entry, "fav") == 0) {
        fav_load();
        for (int i = 0; i < fav_count; i++) {
            int bid = getbnum(fav_names[i]);
            if (bid <= 0) die("fav board");
            fav_add_board(bid);
        }
        Favorite();
    } else if (strcmp(entry, "menu") == 0) {
        main_menu();
    } else if (strcmp(entry, "menu:newmail") == 0) {
        // 有新信：menu.c#redraw_title 看 ISNEWMAIL 把標題列中段換成「你有新信件」。
#if NEWMAIL_KIND == 1
        alerts_add(ALERT_NEW_MAIL);
#elif NEWMAIL_KIND == 0
        currutmp->alerts |= ALERT_NEW_MAIL;
#else
        die("menu:newmail: 新信旗標認不得（NEWMAIL_KIND）");
#endif
        main_menu();
    } else if (strncmp(entry, "wmsg:", 5) == 0) {
#if WMSG_KIND < 0
        die("wmsg: userinfo_t 的呼叫器欄位認不得（WMSG_KIND）");
#else
        if (strcmp(entry + 5, "default") != 0 && strcmp(entry + 5, "ofo") != 0)
            die("wmsg mode");
#ifdef UF_WMSG_OFO_FLAG
        // 一對一模式（WMSG_KIND 2 的 upstream 沒有：ofo 跟 default 同一個畫面；3 又有了，UF_CHAT_OFO）。
        if (strcmp(entry + 5, "ofo") == 0)
            pwcuser.uflag |= UF_WMSG_OFO_FLAG;
#endif
        currutmp->UT_WMSG = UT_WMSG_ON;
        inject_waterballs();
#if WMSG_KIND <= 1
        write_request(0);
#endif
        main_menu();
#endif
    } else {
        die("entry");
    }
    oflush();
    return 0;
}
