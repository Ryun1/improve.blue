/*
 * dispatch.h: the names dispatch.c gives the x86_64 features it needs, and the
 * test hook. The hook exists only in objects built with
 * -DPQ_MLDSA44_TEST_HOOK (the Makefile's test programs), never in the
 * library.
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef PQ_MLDSA44_DISPATCH_H
#define PQ_MLDSA44_DISPATCH_H

#define PQ_HAVE_POPCNT 1u
#define PQ_HAVE_YMM 2u /* AVX, and the system saves the YMM registers */
#define PQ_HAVE_AVX2 4u
#define PQ_HAVE_BMI1 8u
#define PQ_HAVE_BMI2 16u
#define PQ_HAVE_ADX 32u
#define PQ_HAVE_ALL 63u

#if defined(PQ_MLDSA44_TEST_HOOK) && defined(__x86_64__)
/* The features in use, and those cpuid reports now. */
unsigned pq_mldsa44_test_features(void);
unsigned pq_mldsa44_test_detect(void);
/* From now on, act as a machine with exactly these features. */
void pq_mldsa44_test_set_features(unsigned have);
#endif

#endif /* PQ_MLDSA44_DISPATCH_H */
