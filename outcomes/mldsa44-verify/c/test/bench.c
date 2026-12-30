/*
 * bench.c: times a verification on every path this machine has, and
 * libsodium's Ed25519 on messages of the same lengths, and prints one JSON
 * object:
 *
 *   {"cpu": str, "arch": str,
 *    "rows": [{"path": str, "msglen": int, "us": float}],
 *    "ed25519_us": {"32": float, "1024": float, "16384": float}}
 *
 *   bench FILE     (FILE: `gen bench`: valid cases of the three lengths)
 *
 * us is CPU time per verification in microseconds: the median of ROUNDS
 * rounds. A round times every row once, one after the other, so a slow
 * moment of the machine falls on all of them. Every answer is checked.
 * SPDX-License-Identifier: Apache-2.0
 */
#define _DEFAULT_SOURCE
#define _DARWIN_C_SOURCE
#include <sodium.h>
#include <time.h>
#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif

#include "../include/mldsa44_verify.h"
#include "cases.h"

#define ROUNDS 41
#define LENGTHS 3
#define ROW_US 4000.0 /* how long one measurement of a row lasts, about */

static const size_t length[LENGTHS] = {32, 1024, 16384};

struct ed_case
{
  uint8_t pk[crypto_sign_PUBLICKEYBYTES], sig[crypto_sign_BYTES];
};

struct row
{
  int path; /* a pq_mldsa44_path, or -1: Ed25519 */
  int len;
  unsigned repeat;
  double us[ROUNDS];
};

static struct kase *cases[LENGTHS];
static struct ed_case *ed[LENGTHS];
static unsigned count[LENGTHS];

static double now_us(void)
{
  struct timespec t;
  if (clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &t) != 0) die("no CPU clock", "bench");
  return 1e6 * (double)t.tv_sec + 1e-3 * (double)t.tv_nsec;
}

/* The CPU time of `repeat` verifications, over the cases in turn. */
static double run(const struct row *r, unsigned repeat)
{
  unsigned i, good = 0;
  double start = now_us();
  for (i = 0; i < repeat; i++)
  {
    const struct kase *k = &cases[r->len][i % count[r->len]];
    const struct ed_case *e = &ed[r->len][i % count[r->len]];
    if (r->path < 0)
      good += crypto_sign_verify_detached(e->sig, k->msg, k->msglen, e->pk) == 0;
    else
      good += pq_mldsa44_verify_path((enum pq_mldsa44_path)r->path, k->pk, k->msg,
                                     k->msglen, k->sig) == 1;
  }
  start = now_us() - start;
  if (good != repeat) die("a valid signature was refused", "bench");
  return start;
}

static int by_size(const void *a, const void *b)
{
  double x = *(const double *)a, y = *(const double *)b;
  return (x > y) - (x < y);
}

/* The CPU's name, with nothing in it that JSON would need escaped. */
static void cpu_name(char *out, size_t max)
{
  size_t i;
  out[0] = 0;
#if defined(__APPLE__)
  if (sysctlbyname("machdep.cpu.brand_string", out, &max, NULL, 0) != 0) out[0] = 0;
#else
  {
    /* x86_64 has a "model name"; aarch64 has the maker's and the part's
     * numbers only. */
    FILE *f = fopen("/proc/cpuinfo", "r");
    char line[512], part[32] = "", maker[32] = "";
    while (f != NULL && fgets(line, sizeof(line), f) != NULL)
    {
      char *v = strchr(line, ':');
      if (v == NULL) continue;
      v += v[1] == ' ' ? 2 : 1;
      v[strcspn(v, "\n")] = 0;
      if (out[0] == 0 && strncmp(line, "model name", 10) == 0)
        snprintf(out, max, "%.200s", v);
      if (strncmp(line, "CPU implementer", 15) == 0)
        snprintf(maker, sizeof(maker), "%.31s", v);
      if (strncmp(line, "CPU part", 8) == 0) snprintf(part, sizeof(part), "%.31s", v);
    }
    if (f != NULL) fclose(f);
    if (out[0] == 0 && part[0] != 0)
      snprintf(out, max, "Arm implementer %s part %s", maker, part);
  }
#endif
  if (out[0] == 0) strcpy(out, "unknown");
  for (i = 0; out[i] != 0; i++)
    if (out[i] < ' ' || out[i] > '~' || out[i] == '"' || out[i] == '\\') out[i] = ' ';
}

int main(int argc, char **argv)
{
  static struct kase k;
  static struct row row[4 * LENGTHS];
  static uint8_t secret[crypto_sign_SECRETKEYBYTES], seed[crypto_sign_SEEDBYTES];
  unsigned rows = 0, r, round;
  int p, l;
  char cpu[256];
  const char *arch = "other", *sep = "";
  FILE *f = argc == 2 ? fopen(argv[1], "r") : NULL;
  if (f == NULL) die("cannot open the file of cases", "bench");
  if (sodium_init() < 0) die("libsodium does not start", "bench");
  while (next_case(f, &k))
  {
    for (l = 0; l < LENGTHS && length[l] != k.msglen; l++) {}
    if (l == LENGTHS || !k.valid) die("not a valid case of a length timed", k.name);
    cases[l] = realloc(cases[l], (count[l] + 1) * sizeof(k));
    ed[l] = realloc(ed[l], (count[l] + 1) * sizeof(**ed));
    if (cases[l] == NULL || ed[l] == NULL) die("no memory", "bench");
    cases[l][count[l]] = k;
    /* The same message, signed with Ed25519. The key is no secret. */
    memcpy(seed, k.pk, sizeof(seed));
    crypto_sign_seed_keypair(ed[l][count[l]].pk, secret, seed);
    crypto_sign_detached(ed[l][count[l]].sig, NULL, k.msg, k.msglen, secret);
    count[l]++;
  }
  fclose(f);

  for (p = -1; p <= PQ_MLDSA44_AARCH64; p++)
    for (l = 0; l < LENGTHS; l++)
    {
      struct row *q = &row[rows];
      if (count[l] == 0) die("a length has no case", argv[1]);
      if (p == PQ_MLDSA44_AUTO) continue;
      if (p > 0 && pq_mldsa44_verify_path((enum pq_mldsa44_path)p, cases[l]->pk, NULL,
                                          0, cases[l]->sig) == -1)
        continue;
      q->path = p;
      q->len = l;
      run(q, 64); /* the caches and the clock settle */
      q->repeat = 1 + (unsigned)(ROW_US * 64 / (run(q, 64) + 1));
      rows++;
    }
  for (round = 0; round < ROUNDS; round++)
    for (r = 0; r < rows; r++)
      row[r].us[round] = run(&row[r], row[r].repeat) / row[r].repeat;
  for (r = 0; r < rows; r++) qsort(row[r].us, ROUNDS, sizeof(double), by_size);

  cpu_name(cpu, sizeof(cpu));
#if defined(__x86_64__)
  arch = "x86_64";
#elif defined(__aarch64__)
  arch = "aarch64";
#endif
  printf("{\"cpu\": \"%s\", \"arch\": \"%s\", \"rows\": [", cpu, arch);
  for (r = LENGTHS; r < rows; r++) /* the first rows are Ed25519's */
  {
    printf("%s{\"path\": \"%s\", \"msglen\": %lu, \"us\": %.3f}", sep,
           path_name[row[r].path], (unsigned long)length[row[r].len],
           row[r].us[ROUNDS / 2]);
    sep = ", ";
  }
  printf("], \"ed25519_us\": {");
  for (r = 0; r < LENGTHS; r++)
    printf("%s\"%lu\": %.3f", r ? ", " : "", (unsigned long)length[row[r].len],
           row[r].us[ROUNDS / 2]);
  printf("}}\n");
  return 0;
}
