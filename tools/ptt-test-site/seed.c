// 測試站的種子資料：建帳號、建看板。由 start.sh 放進 upstream 的 util/ 一起編（連 libbof／libcmbbs）。
//
// 為什麼要自己寫一支：upstream 的註冊流程要收信箱驗證碼，initbbs 也不建可以發文的一般看板。
// 這裡走的是 upstream 自己的 API（bof_*），不直接寫 .PASSWDS／.BRD。
// 畫面上的中文一律由參數帶進來（Big5），字串常數維持 ASCII。start.sh 會把本檔轉成 Big5 再編。
//
//   ptt_test_seed user  <id> <password> <nickname>
//   ptt_test_seed board <name> <class> <title>
#include "bbs.h"

static int seed_user(const char *id, const char *pass, const char *nick)
{
    userec_t u;
    int person = 0;
    char home[PATHLEN];

    memset(&u, 0, sizeof(u));
    u.version = PASSWD_VERSION;
    strlcpy(u.userid, id, sizeof(u.userid));
    strlcpy(u.nickname, nick, sizeof(u.nickname));
    strlcpy(u.realname, nick, sizeof(u.realname));
    snprintf(u.email, sizeof(u.email), "%s@example.com", id);
    strlcpy(u.justify, "test site", sizeof(u.justify));
    strlcpy(u.lasthost, "127.0.0.1", sizeof(u.lasthost));
    u.userlevel = PERM_DEFAULT | PERM_POST | PERM_ACCEPTED;
    u.uflag = UF_BRDSORT;
    u.chatmsg = CHATMSG_ON;
    u.over_18 = 1;
    // 老帳號：新帳號有發文數／天數限制，測的就變成那些限制了。
    u.numlogindays = 1000;
    u.firstlogin = time(NULL) - 1000 * 86400;
    u.lastlogin = u.lastseen = time(NULL) - 86400;
    // login_account.spec.js：登入時 register.c#check_register 會多問或多說明的帳號。
    if (strcmp(id, "e2enomail") == 0)
        u.email[0] = '\0';
    if (strcmp(id, "e2eidle") == 0) // 超過一年沒上站＝閒置（person.svc 的 -inactive-max-days）
        u.lastlogin = u.lastseen = time(NULL) - 500 * 86400;
    if (strcmp(id, "e2eforced") == 0) // 還不到閒置，但要重設聯絡信箱（build.sh 的 FORCE_UPDATE_CONTACT_EMAIL_LASTLOGIN）
        u.lastlogin = u.lastseen = time(NULL) - 60 * 86400;
    if (strcmp(id, "e2enew") == 0) { // 剛註冊、還沒通過認證
        u.userlevel &= ~(PERM_ACCEPTED | PERM_POST);
        u.numlogindays = 1;
    }
    if (strcmp(id, "e2ebanned") == 0) // 停權
        u.userlevel &= ~PERM_BASIC;
    setuser_passwd(&u, pass);

    bof_error_t err = bof_bbs_register(NULL, BOF_ACCOUNT(&u), "127.0.0.1", &person);
    if (err != BOF_OK) {
        fprintf(stderr, "seed user %s: %s\n", id, bof_error_name(err));
        return 1;
    }
    sethomepath(home, id);
    Mkdir(home);
    printf("user %s: person %d\n", id, person);
    return 0;
}

static int seed_board(const char *name, const char *cls, const char *title)
{
    boardheader_t b;
    int bid = 0;

    memset(&b, 0, sizeof(b));
    strlcpy(b.brdname, name, sizeof(b.brdname));
    strlcpy(b.bclass, cls, sizeof(b.bclass));
    strlcpy(b.desc, title, sizeof(b.desc));
    // 開放評分（推／噓）的看板，rate_post.spec.js 用；其餘的看板只有留言。
    if (strcmp(name, "Rated") == 0)
        b.brdattr |= BRD_SCORE;
    b.gid = 5; // initbbs 的「2...........」（市民廣場）

    bof_error_t err = bof_create_board_header(NULL, 0, &b, &bid);
    if (err != BOF_OK) {
        fprintf(stderr, "seed board %s: %s\n", name, bof_error_name(err));
        return 1;
    }
    printf("board %s: bid %d\n", name, bid);
    return 0;
}

int main(int argc, char **argv)
{
    if (chdir(BBSHOME) != 0) {
        perror(BBSHOME);
        return 1;
    }
    attach_SHM();
    require_person_svc();
    if (argc == 5 && strcmp(argv[1], "user") == 0)
        return seed_user(argv[2], argv[3], argv[4]);
    if (argc == 5 && strcmp(argv[1], "board") == 0)
        return seed_board(argv[2], argv[3], argv[4]);
    fprintf(stderr, "usage: %s user|board ...\n", argv[0]);
    return 2;
}
