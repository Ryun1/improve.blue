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
 * Key, message and signature each lie against a page that cannot be read,
 * so reading outside one is a crash. The first pass over the cases puts
 * each at the end of its memory, right before such a page; the second at
 * the start, right after one. --bytes has the first placing only.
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

/* Whole readable pages, start to end, between two that cannot be read. */
struct memory
{
  uint8_t *start, *end;
};
static struct memory pk_mem, msg_mem, sig_mem;
static int at_start; /* the second pass */
static const uint8_t *pk, *sig;
static unsigned long checks, failures;

static struct memory guarded(size_t max)
{
  size_t page = (size_t)sysconf(_SC_PAGESIZE);
  size_t len = (max + page - 1) / page * page;
  struct memory m;
  uint8_t *p = mmap(NULL, len + 2 * page, PROT_READ | PROT_WRITE,
                    MAP_PRIVATE | MAP_ANON, -1, 0);
  if (p == MAP_FAILED || mprotect(p, page, PROT_NONE) != 0 ||
      mprotect(p + page + len, page, PROT_NONE) != 0)
    die("cannot map memory", "test_verify");
  m.start = p + page;
  m.end = p + page + len;
  return m;
}

/* Copies data to the end of m, or in the second pass to its start. */
static uint8_t *place(const struct memory *m, const uint8_t *data, size_t len)
{
  uint8_t *p = at_start ? m->start : m->end - len;
  memcpy(p, data, len);
  return p;
}

static void report(enum pq_mldsa44_path path, const struct kase *k,
                   const char *what, int got, int want)
{
  checks++;
  if (got == want) return;
  failures++;
  if (failures <= 20)
    printf("FAIL %s, %s, path %s: %d, not %d\n", k->name, what, path_name[path],
           got, want);
}

/* The case's key and signature with the message data[0..msglen). */
static void check(enum pq_mldsa44_path path, const struct kase *k,
                  const char *what, const uint8_t *data, size_t msglen, int want)
{
  const uint8_t *msg = data == NULL ? NULL : place(&msg_mem, data, msglen);
  report(path, k, what, pq_mldsa44_verify_path(path, pk, msg, msglen, sig), want);
}

static void frozen(const struct kase *k, enum pq_mldsa44_path path,
                   int (*entry)(const uint8_t *, const uint8_t *, const uint8_t *))
{
  const uint8_t *msg = place(&msg_mem, k->msg, 32);
  report(path, k, "frozen entry", entry(pk, msg, sig), k->valid);
}

static void answers(const struct kase *k, const int *runs)
{
  static uint8_t longer[MSG_MAX + 1];
  size_t n = k->msglen;
  int p;
  memcpy(longer, k->msg, n);
  for (p = 0; p < 4; p++)
  {
    enum pq_mldsa44_path path = (enum pq_mldsa44_path)p;
    if (!runs[p]) continue;
    check(path, k, "as given", k->msg, n, k->valid);
    if (n == 32)
    {
      if (path == PQ_MLDSA44_PORTABLE) frozen(k, path, mldsa44_verify);
#if defined(__x86_64__)
      if (path == PQ_MLDSA44_X86_64) frozen(k, path, mldsa44_verify_x86_64);
#elif defined(__aarch64__)
      if (path == PQ_MLDSA44_AARCH64) frozen(k, path, mldsa44_verify_aarch64);
#endif
    }
    if (!k->valid) continue;
    if (n == 0)
      check(path, k, "NULL message", NULL, 0, 1);
    else
    {
      check(path, k, "NULL with a length", NULL, n, 0);
      check(path, k, "without the first byte", k->msg + 1, n - 1, 0);
      check(path, k, "without the last byte", k->msg, n - 1, 0);
    }
    longer[n] = 0;
    check(path, k, "with a zero after it", longer, n + 1, 0);
    longer[n] = 0x1f;
    check(path, k, "with a 1f after it", longer, n + 1, 0);
  }
}

static void every_byte(struct kase *k, const int *runs, unsigned long part,
                       unsigned long parts)
{
  static unsigned long turn;
  uint8_t *msg = k->msg;
  size_t i;
  int p;
  if (!k->valid) return;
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
  int runs[4], i, p, first, native = 0, need_native = 0, bytes = 0;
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

  pk_mem = guarded(PK_LEN);
  msg_mem = guarded(MSG_MAX + 1);
  sig_mem = guarded(SIG_LEN);
  /* All zeros: enough to ask which paths there are. */
  pk = place(&pk_mem, k.pk, PK_LEN);
  sig = place(&sig_mem, k.sig, SIG_LEN);
  printf("auto is %s here; paths:", path_name[pq_mldsa44_chosen_path()]);
  for (p = 0; p < 4; p++)
  {
    runs[p] = pq_mldsa44_verify_path((enum pq_mldsa44_path)p, pk, NULL, 0, sig) != -1;
    printf(" %s=%s", path_name[p], runs[p] ? "run" : "not here");
    if (p >= PQ_MLDSA44_X86_64) native |= runs[p];
  }
  printf("\n");
  if (need_native && !native) die("no native path on this machine", "--require-native");
  if (!runs[PQ_MLDSA44_AUTO] || !runs[PQ_MLDSA44_PORTABLE])
    die("a path every machine has did not run", "test_verify");

  first = i;
  for (at_start = 0; at_start < (bytes ? 1 : 2); at_start++)
  {
    cases = valid = 0;
    for (i = first; i < argc; i++)
    {
      FILE *f = fopen(argv[i], "r");
      unsigned long before = cases;
      if (f == NULL) die("cannot open", argv[i]);
      while (next_case(f, &k))
      {
        cases++;
        valid += (unsigned long)k.valid;
        pk = place(&pk_mem, k.pk, PK_LEN);
        sig = place(&sig_mem, k.sig, SIG_LEN);
        if (bytes)
          every_byte(&k, runs, part, parts);
        else
          answers(&k, runs);
      }
      if (ferror(f)) die("cannot read", argv[i]);
      fclose(f);
      if (cases == before) die("no cases in it", argv[i]);
    }
  }
  printf("%s test_verify%s: %lu cases (%lu valid), %s, %lu checks, %lu failures\n",
         failures ? "FAIL" : "ok", bytes ? " --bytes" : "", cases, valid,
         bytes ? "before a guard page" : "before and after a guard page", checks,
         failures);
  return failures != 0 || checks == 0;
}
