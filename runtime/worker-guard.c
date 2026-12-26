// Optional entry point for the Harness process tree, never for a worker.
// Grant execute on selected directories only. All other file operations
// retain Docker's existing permissions, including shared data transfers.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/landlock.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

static void fail(const char *what) {
    perror(what);
    fputs("Strict worker routing requires Linux Landlock and real workspace directories.\n", stderr);
    exit(1);
}

static int directory(int parent, const char *path) {
    int fd = openat(parent, path, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) fail(path);
    return fd;
}

static void allow(int rules, int parent, const char *path) {
    struct landlock_path_beneath_attr attr = {
        .allowed_access = LANDLOCK_ACCESS_FS_EXECUTE,
        .parent_fd = directory(parent, path),
    };
    if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &attr, 0) < 0)
        fail("landlock_add_rule");
    close(attr.parent_fd);
}

int main(int argc, char **argv) {
    if (argc < 2) return 1;
    struct landlock_ruleset_attr attr = {.handled_access_fs = LANDLOCK_ACCESS_FS_EXECUTE};
    int rules = syscall(SYS_landlock_create_ruleset, &attr, sizeof(attr), 0);
    if (rules < 0) fail("landlock_create_ruleset");
    allow(rules, AT_FDCWD, "/usr");
    allow(rules, AT_FDCWD, "/opt");
    allow(rules, AT_FDCWD, "/tmp");
    int home = directory(AT_FDCWD, "/home/node");
    int workspace = directory(home, "workspace");
    const char *local[] = {"bin", "src", "packages", NULL};
    for (int i = 0; local[i]; i++) {
        if (mkdirat(workspace, local[i], 0755) < 0 && errno != EEXIST) fail(local[i]);
        allow(rules, workspace, local[i]);
    }
    close(workspace);
    close(home);
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0) fail("no_new_privs");
    if (syscall(SYS_landlock_restrict_self, rules, 0) < 0) fail("landlock_restrict_self");
    close(rules);
    if (setenv("HARNESS_WORKER_ROUTING", "strict", 1) < 0) fail("setenv");
    execv(argv[1], argv + 1);
    fail("execv");
}
