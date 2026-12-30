/*
 * dispatch.c: the library's public functions (include/mldsa44_verify.h),
 * and the choice between the record's native code and its portable code.
 * Ours, not the record's.
 *
 * aarch64 has one requirement, AdvSIMD, which every ARMv8.0-A machine with
 * a C library has: the native code always runs there. On x86_64 the native
 * code needs AVX2, POPCNT, BMI1, BMI2 and ADX, and an operating system that
 * saves the YMM registers. If one of them is missing, the portable code
 * runs.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include "mldsa44_verify.h"
#include "src/anylength.h"

#if defined(__x86_64__)
#include <cpuid.h>

#include "dispatch.h"

/* cpuid's bits (Intel SDM, volume 2, CPUID): leaf 1 ECX, leaf 7 EBX. */
#define LEAF1_POPCNT (1u << 23)
#define LEAF1_OSXSAVE (1u << 27)
#define LEAF1_AVX (1u << 28)
#define LEAF7_BMI1 (1u << 3)
#define LEAF7_AVX2 (1u << 5)
#define LEAF7_BMI2 (1u << 8)
#define LEAF7_ADX (1u << 19)
/* XCR0: the system saves the XMM and the YMM registers. */
#define XCR0_YMM 6u

/* What the machine has, as the PQ_HAVE_ bits of dispatch.h. */
static unsigned detect(void)
{
  unsigned a, b, c, d, have = 0;
  if (!__get_cpuid(1, &a, &b, &c, &d)) return 0;
  if (c & LEAF1_POPCNT) have |= PQ_HAVE_POPCNT;
  /* xgetbv is an illegal instruction where OSXSAVE is not set. */
  if ((c & LEAF1_OSXSAVE) && (c & LEAF1_AVX))
  {
    unsigned lo, hi;
    __asm__ volatile("xgetbv" : "=a"(lo), "=d"(hi) : "c"(0));
    (void)hi;
    if ((lo & XCR0_YMM) == XCR0_YMM) have |= PQ_HAVE_YMM;
  }
  if (__get_cpuid_max(0, NULL) < 7) return have;
  __cpuid_count(7, 0, a, b, c, d);
  if (b & LEAF7_AVX2) have |= PQ_HAVE_AVX2;
  if (b & LEAF7_BMI1) have |= PQ_HAVE_BMI1;
  if (b & LEAF7_BMI2) have |= PQ_HAVE_BMI2;
  if (b & LEAF7_ADX) have |= PQ_HAVE_ADX;
  return have;
}

/* cpuid is slow in a virtual machine, where the hypervisor answers it, so
 * its answer is kept. Threads that race here all store the same value. */
#define KNOWN 0x80000000u
static unsigned seen;

static unsigned features(void)
{
  unsigned have = __atomic_load_n(&seen, __ATOMIC_RELAXED);
  if (!(have & KNOWN))
  {
    have = detect() | KNOWN;
    __atomic_store_n(&seen, have, __ATOMIC_RELAXED);
  }
  return have & ~KNOWN;
}

#if defined(PQ_MLDSA44_TEST_HOOK)
unsigned pq_mldsa44_test_features(void) { return features(); }
unsigned pq_mldsa44_test_detect(void) { return detect(); }
void pq_mldsa44_test_set_features(unsigned have)
{
  __atomic_store_n(&seen, have | KNOWN, __ATOMIC_RELAXED);
}
#endif
#endif

enum pq_mldsa44_path pq_mldsa44_chosen_path(void)
{
#if defined(__x86_64__)
  if ((features() & PQ_HAVE_ALL) == PQ_HAVE_ALL) return PQ_MLDSA44_X86_64;
#elif defined(__aarch64__) && defined(__AARCH64EL__)
  return PQ_MLDSA44_AARCH64;
#endif
  return PQ_MLDSA44_PORTABLE;
}

int pq_mldsa44_verify_path(enum pq_mldsa44_path path, const uint8_t pk[1312],
                           const uint8_t *msg, size_t msglen,
                           const uint8_t sig[2420])
{
  static const uint8_t none[1] = {0};
  enum pq_mldsa44_path native = pq_mldsa44_chosen_path();
  if (path == PQ_MLDSA44_AUTO) path = native;
  /* The machine has the path AUTO takes and the portable one, no other. */
  if (path != PQ_MLDSA44_PORTABLE && path != native) return -1;
  if (msg == NULL)
  {
    if (msglen != 0) return 0;
    msg = none;
  }
#if defined(__x86_64__)
  if (path == PQ_MLDSA44_X86_64)
    return pqv_mldsa44_verify_any_x86_64(pk, msg, msglen, sig);
#elif defined(__aarch64__) && defined(__AARCH64EL__)
  if (path == PQ_MLDSA44_AARCH64)
    return pqv_mldsa44_verify_any_aarch64(pk, msg, msglen, sig);
#endif
  return pqv_mldsa44_verify_any(pk, msg, msglen, sig);
}

int pq_mldsa44_verify(const uint8_t pk[1312], const uint8_t *msg,
                      size_t msglen, const uint8_t sig[2420])
{
  return pq_mldsa44_verify_path(PQ_MLDSA44_AUTO, pk, msg, msglen, sig);
}
