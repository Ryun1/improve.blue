/*
 * test_dispatch.c: which path is chosen, on this machine and, through the
 * test hook, on an x86_64 machine that lacks any one of the features the
 * native code needs.
 *
 *   test_dispatch FILE     (FILE: cases, cases.h; its valid ones are used)
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "../dispatch.h"
#include "../include/mldsa44_verify.h"
#include "cases.h"

static struct kase k;
static int failures;

static void expect(const char *what, int ok)
{
  printf("%s %s\n", ok ? "ok" : "FAIL", what);
  failures += !ok;
}

static int on(enum pq_mldsa44_path path)
{
  return pq_mldsa44_verify_path(path, k.pk, k.msg, k.msglen, k.sig);
}

#if defined(__x86_64__)
/* The kernel's list of this CPU's features, on Linux: 1, 0, or -1 if there
 * is no list. */
static int kernel_says(const char *flag)
{
  static char line[16384];
  FILE *f = fopen("/proc/cpuinfo", "r");
  char want[32];
  int found = -1;
  if (f == NULL) return -1;
  snprintf(want, sizeof(want), " %s ", flag);
  while (found < 0 && fgets(line, sizeof(line), f) != NULL)
  {
    if (strncmp(line, "flags", 5) != 0) continue;
    line[strcspn(line, "\n")] = ' ';
    found = strstr(line, want) != NULL;
  }
  fclose(f);
  return found;
}

static void x86_64(void)
{
  static const struct
  {
    unsigned bit;
    const char *name, *kernel;
  } feature[] = {
      {PQ_HAVE_POPCNT, "POPCNT", "popcnt"}, {PQ_HAVE_YMM, "YMM state", "avx"},
      {PQ_HAVE_AVX2, "AVX2", "avx2"},       {PQ_HAVE_BMI1, "BMI1", "bmi1"},
      {PQ_HAVE_BMI2, "BMI2", "bmi2"},       {PQ_HAVE_ADX, "ADX", "adx"},
  };
  unsigned real = pq_mldsa44_test_detect(), i, all = 0;
  char what[96];
  expect("the answer kept is cpuid's", pq_mldsa44_test_features() == real);
  for (i = 0; i < sizeof(feature) / sizeof(feature[0]); i++)
  {
    int has = (real & feature[i].bit) != 0, says = kernel_says(feature[i].kernel);
    all |= feature[i].bit;
    snprintf(what, sizeof(what), "%s: %s here%s", feature[i].name,
             has ? "present" : "missing",
             says < 0 ? "" : ", as the kernel says");
    expect(what, says < 0 || says == has);
  }
  expect("no other feature is asked for", all == PQ_HAVE_ALL);
  expect("the native path is chosen exactly when all are present",
         (pq_mldsa44_chosen_path() == PQ_MLDSA44_X86_64) == (real == PQ_HAVE_ALL));

  /* Machines that are not this one. Only the choice is asked of the one
   * with everything: this CPU may not be able to run the code. */
  pq_mldsa44_test_set_features(PQ_HAVE_ALL);
  expect("with every feature: x86_64", pq_mldsa44_chosen_path() == PQ_MLDSA44_X86_64);
  for (i = 0; i <= sizeof(feature) / sizeof(feature[0]); i++)
  {
    int last = i == sizeof(feature) / sizeof(feature[0]);
    pq_mldsa44_test_set_features(last ? 0 : PQ_HAVE_ALL & ~feature[i].bit);
    snprintf(what, sizeof(what), "without %s: portable, x86_64 refused, answers right",
             last ? "any of them" : feature[i].name);
    expect(what, pq_mldsa44_chosen_path() == PQ_MLDSA44_PORTABLE &&
                     on(PQ_MLDSA44_X86_64) == -1 && on(PQ_MLDSA44_AUTO) == 1 &&
                     on(PQ_MLDSA44_PORTABLE) == 1);
  }
  pq_mldsa44_test_set_features(real);
}
#endif

int main(int argc, char **argv)
{
  FILE *f = argc == 2 ? fopen(argv[1], "r") : NULL;
  enum pq_mldsa44_path chosen;
  if (f == NULL) die("cannot open the file of cases", "test_dispatch");
  do
    if (!next_case(f, &k)) die("no valid case", argv[1]);
  while (!k.valid);
  fclose(f);
#if defined(__x86_64__)
  x86_64();
#endif
  chosen = pq_mldsa44_chosen_path();
#if defined(__aarch64__)
  expect("aarch64 is chosen", chosen == PQ_MLDSA44_AARCH64);
#else
  expect("aarch64 is refused", on(PQ_MLDSA44_AARCH64) == -1);
#endif
#if !defined(__x86_64__)
  expect("x86_64 is refused", on(PQ_MLDSA44_X86_64) == -1);
#endif
  expect("the chosen path runs", on(chosen) == 1);
  expect("auto runs", on(PQ_MLDSA44_AUTO) == 1);
  expect("portable runs", on(PQ_MLDSA44_PORTABLE) == 1);
  expect("pq_mldsa44_verify accepts", pq_mldsa44_verify(k.pk, k.msg, k.msglen, k.sig) == 1);
  expect("a path that does not exist is refused", on((enum pq_mldsa44_path)4) == -1);
  k.sig[0] ^= 1;
  expect("pq_mldsa44_verify refuses", pq_mldsa44_verify(k.pk, k.msg, k.msglen, k.sig) == 0);
  return failures != 0;
}
