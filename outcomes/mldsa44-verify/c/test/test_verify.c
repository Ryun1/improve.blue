/*
 * test_verify.c: runs the cases of its files (cases.h) on every path this
 * machine has.
 *
 *   test_verify [--require-native] [--assume-adx] [--bytes I/N] FILE...
 *
 * Without --bytes, for each case and each path: the answer is the expected
 * one; and for a valid case, the same signature is refused for the message
 * one byte shorter, one byte longer (a zero, and SHAKE's 1f, which a wrong
 * padding would take for the original), and, when the message is empty,
 * accepted with a NULL pointer. A 32-byte message also goes through the
 * challenge's frozen entry points (pqverify.h).
 *
 * With --bytes, instead: for each valid case, one bit of every byte of the
 * message is flipped in turn, and each must be refused, so no byte of a
 * message is ignored. It does part I of N (0-based), for running in
 * parallel; every case of its files is used.
 *
 * Key, message and signature each end at the last byte before a page that
 * cannot be read, so reading past an end is a crash.
 *
 * --require-native fails if only the portable path can run here.
 * --assume-adx (only in the build with the test hook, on x86_64) runs the
 * native path on a machine that has all it needs but ADX. That is right
 * only for objects with no adcx and no adox: the Makefile checks.
 * SPDX-License-Identifier: Apache-2.0
 */
#define _DEFAULT_SOURCE
#define _DARWIN_C_SOURCE
#include <sys/mman.h>
#include <unistd.h>

#include "../dispatch.h"
#include "../include/mldsa44_verify.h"
#include "../include/pqverify.h"
#include "cases.h"

/* A buffer whose end is the end of readable memory. */
static uint8_t *guarded_end(size_t max)
{
  size_t page = (size_t)sysconf(_SC_PAGESIZE);
  size_t len = (max + page - 1) / page * page;
  uint8_t *p = mmap(NULL, len + page, PROT_READ | PROT_WRITE,
                    MAP_PRIVATE | MAP_ANON, -1, 0);
  if (p == MAP_FAILED || mprotect(p + len, page, PROT_NONE) != 0)
    die("cannot map memory", "test_verify");
  return p + len;
}

static uint8_t *pk_end, *msg_end, *sig_end;
static unsigned long checks, failures;

static void check(enum pq_mldsa44_path path, const struct kase *k,
                  const char *what, const uint8_t *msg, size_t msglen, int want)
{
  int got = pq_mldsa44_verify_path(path, pk_end - PK_LEN, msg, msglen,
                                   sig_end - SIG_LEN);
  checks++;
  if (got == want) return;
  failures++;
  if (failures <= 20)
    printf("FAIL %s, %s, path %s: %d, not %d\n", k->name, what, path_name[path],
           got, want);
}

static void frozen(const struct kase *k, enum pq_mldsa44_path path,
                   int (*entry)(const uint8_t *, const uint8_t *, const uint8_t *))
{
  int got = entry(pk_end - PK_LEN, msg_end - 32, sig_end - SIG_LEN);
  checks++;
  if (got == k->valid) return;
  failures++;
  printf("FAIL %s, frozen entry, path %s: %d, not %d\n", k->name,
         path_name[path], got, k->valid);
}

static void answers(const struct kase *k, const int *runs)
{
  int p;
  for (p = 0; p < 4; p++)
  {
    enum pq_mldsa44_path path = (enum pq_mldsa44_path)p;
    uint8_t *msg = msg_end - k->msglen;
    if (!runs[p]) continue;
    memcpy(msg, k->msg, k->msglen);
    check(path, k, "as given", msg, k->msglen, k->valid);
    if (k->msglen == 32)
    {
      if (path == PQ_MLDSA44_PORTABLE) frozen(k, path, mldsa44_verify);
#if defined(__x86_64__)
      if (path == PQ_MLDSA44_X86_64) frozen(k, path, mldsa44_verify_x86_64);
#elif defined(__aarch64__)
      if (path == PQ_MLDSA44_AARCH64) frozen(k, path, mldsa44_verify_aarch64);
#endif
    }
    if (!k->valid) continue;
    if (k->msglen == 0)
      check(path, k, "NULL message", NULL, 0, 1);
    else
    {
      check(path, k, "NULL with a length", NULL, k->msglen, 0);
      check(path, k, "without the first byte", msg + 1, k->msglen - 1, 0);
      memmove(msg + 1, msg, k->msglen - 1);
      check(path, k, "without the last byte", msg + 1, k->msglen - 1, 0);
    }
    msg = msg_end - k->msglen - 1;
    memcpy(msg, k->msg, k->msglen);
    msg[k->msglen] = 0;
    check(path, k, "with a zero after it", msg, k->msglen + 1, 0);
    msg[k->msglen] = 0x1f;
    check(path, k, "with a 1f after it", msg, k->msglen + 1, 0);
  }
}

static void every_byte(const struct kase *k, const int *runs, unsigned long part,
                       unsigned long parts)
{
  static unsigned long turn;
  uint8_t *msg = msg_end - k->msglen;
  size_t i;
  int p;
  if (!k->valid) return;
  memcpy(msg, k->msg, k->msglen);
  /* Else a path that refuses everything would pass. */
  for (p = PQ_MLDSA44_PORTABLE; p < 4; p++)
    if (runs[p]) check((enum pq_mldsa44_path)p, k, "as given", msg, k->msglen, 1);
  for (i = 0; i < k->msglen; i++)
  {
    if (turn++ % parts != part) continue;
    msg[i] ^= (uint8_t)(1u << (i % 8));
    /* AUTO is one of the others: the answers above cover it. */
    for (p = PQ_MLDSA44_PORTABLE; p < 4; p++)
      if (runs[p])
        check((enum pq_mldsa44_path)p, k, "one byte changed", msg, k->msglen, 0);
    msg[i] ^= (uint8_t)(1u << (i % 8));
  }
}

int main(int argc, char **argv)
{
  static struct kase k;
  int runs[4], i, p, native = 0, need_native = 0, bytes = 0;
  unsigned long part = 0, parts = 1, cases = 0, valid = 0;
  for (i = 1; i < argc && argv[i][0] == '-' && argv[i][1] == '-'; i++)
  {
    if (strcmp(argv[i], "--require-native") == 0)
      need_native = 1;
    else if (strcmp(argv[i], "--bytes") == 0 && i + 1 < argc &&
             sscanf(argv[i + 1], "%lu/%lu", &part, &parts) == 2 && part < parts)
    {
      bytes = 1;
      i++;
    }
#if defined(PQ_MLDSA44_TEST_HOOK) && defined(__x86_64__)
    else if (strcmp(argv[i], "--assume-adx") == 0)
      pq_mldsa44_test_set_features(pq_mldsa44_test_detect() | PQ_HAVE_ADX);
#endif
    else
      die("bad option", argv[i]);
  }
  if (i == argc) die("no file of cases", "test_verify");

  pk_end = guarded_end(PK_LEN);
  msg_end = guarded_end(MSG_MAX + 1);
  sig_end = guarded_end(SIG_LEN);
  printf("auto is %s here; paths:", path_name[pq_mldsa44_chosen_path()]);
  for (p = 0; p < 4; p++)
  {
    memset(pk_end - PK_LEN, 0, PK_LEN);
    memset(sig_end - SIG_LEN, 0xff, SIG_LEN);
    runs[p] = pq_mldsa44_verify_path((enum pq_mldsa44_path)p, pk_end - PK_LEN,
                                     NULL, 0, sig_end - SIG_LEN) != -1;
    printf(" %s=%s", path_name[p], runs[p] ? "run" : "not here");
    if (p >= PQ_MLDSA44_X86_64) native |= runs[p];
  }
  printf("\n");
  if (need_native && !native) die("no native path on this machine", "--require-native");
  if (!runs[PQ_MLDSA44_AUTO] || !runs[PQ_MLDSA44_PORTABLE])
    die("a path every machine has did not run", "test_verify");

  for (; i < argc; i++)
  {
    FILE *f = fopen(argv[i], "r");
    unsigned long before = cases;
    if (f == NULL) die("cannot open", argv[i]);
    while (next_case(f, &k))
    {
      cases++;
      valid += (unsigned long)k.valid;
      memcpy(pk_end - PK_LEN, k.pk, PK_LEN);
      memcpy(sig_end - SIG_LEN, k.sig, SIG_LEN);
      if (bytes)
        every_byte(&k, runs, part, parts);
      else
        answers(&k, runs);
    }
    if (ferror(f)) die("cannot read", argv[i]);
    fclose(f);
    if (cases == before) die("no cases in it", argv[i]);
  }
  printf("%s test_verify%s: %lu cases (%lu valid), %lu checks, %lu failures\n",
         failures ? "FAIL" : "ok", bytes ? " --bytes" : "", cases, valid, checks,
         failures);
  return failures != 0 || checks == 0;
}
