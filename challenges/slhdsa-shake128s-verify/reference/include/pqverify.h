/*
 * pqverify.h: the frozen interface of slhdsa-shake128s-verify (C verify kit v2).
 * Participants may not edit this file; the build compiles the units of src/
 * against it: the portable top-level .c files, and the .c and .S files at the
 * top of src/<arch>/ for the architecture it builds for.
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef PQVERIFY_H
#define PQVERIFY_H

#include <stddef.h>
#include <stdint.h>

/*
 * Pure SLH-DSA-SHAKE-128s verify of a 32-byte message: FIPS 205
 * Algorithm 24 with ctx = "", that is M' = 0x00 || 0x00 || msg. pk is
 * PK.seed || PK.root and sig is R || SIG_FORS || SIG_HT, the raw FIPS 205
 * encodings (the CIP-0206 version header is parsed in Haskell before the
 * call).
 *
 * Each returns 1 if the signature is valid and 0 if not, never reads outside
 * pk[0..32), msg[0..32) and sig[0..7856), never writes through them, and
 * never fails on any input.
 *
 * slhdsa_shake_128s_verify is required and portable C.
 * slhdsa_shake_128s_verify_x86_64 and slhdsa_shake_128s_verify_aarch64
 * are optional, each defined only by the src/ directory of that name, and
 * give the same answers; a caller uses one only on a CPU with its
 * instruction set (x86_64: AVX2, POPCNT, BMI1, BMI2, ADX, SHA; aarch64:
 * ARMv8.0 AdvSIMD).
 */
int slhdsa_shake_128s_verify(const uint8_t pk[32], const uint8_t msg[32],
                             const uint8_t sig[7856]);
int slhdsa_shake_128s_verify_x86_64(const uint8_t pk[32], const uint8_t msg[32],
                                    const uint8_t sig[7856]);
int slhdsa_shake_128s_verify_aarch64(const uint8_t pk[32], const uint8_t msg[32],
                                     const uint8_t sig[7856]);

/*
 * Constant-time rule (RULES.md, option B): no branch or memory index may
 * depend on the contents of an input, except (1) the final accept/reject,
 * (2) documented early rejects on malformed encodings, and (3) loop bounds
 * the scheme's specification makes data-dependent (here the WOTS+ chain
 * lengths). It applies to every entry point, assembly included.
 *
 * Mark each exemption by passing the value a branch or index depends on to
 * PQV_DECLASSIFY just before the branch, with a comment saying which of
 * (1)-(3) it is. In the scored build it does nothing. In the constant-time
 * build (PQV_CT) it tells Valgrind the bytes are public; every use is listed
 * in the build's report for review.
 */
#if defined(PQV_CT)
void pqv_declassify(const void *ptr, size_t len);
#define PQV_DECLASSIFY(ptr, len) pqv_declassify((ptr), (len))
#else
#define PQV_DECLASSIFY(ptr, len) ((void)(ptr), (void)(len))
#endif

/*
 * The x86 SHA instructions, for .c units of src/x86_64/ only (the only ones
 * compiled with -msha). Valgrind cannot execute them, so in the two builds
 * it runs (PQV_SOFT_SHA: memcheck's and the constant-time one) these
 * functions compute the same values in plain C; in every other build each is
 * the one instruction. The instructions may be used in no other way: a
 * _mm_sha* intrinsic, or one in a .S file, is refused (RULES.md).
 *
 *   pqv_sha256rnds2(cdgh, abef, wk)  two rounds; wk's low two words are W + K
 *   pqv_sha256msg1(a, b)             _mm_sha256msg1_epu32(a, b)
 *   pqv_sha256msg2(a, b)             _mm_sha256msg2_epu32(a, b)
 */
#if defined(__x86_64__) && defined(__SHA__)
#include <immintrin.h>

#if defined(PQV_SOFT_SHA)
static inline uint32_t pqv_ror32_(uint32_t x, unsigned n)
{
  return (x >> n) | (x << (32 - n));
}

static inline __m128i pqv_sha256rnds2(__m128i cdgh, __m128i abef, __m128i wk)
{
  uint32_t p[4], q[4], k[4], a, b, c, d, e, f, g, h;
  int i;
  _mm_storeu_si128((__m128i *)(void *)p, cdgh);
  _mm_storeu_si128((__m128i *)(void *)q, abef);
  _mm_storeu_si128((__m128i *)(void *)k, wk);
  h = p[0];
  g = p[1];
  d = p[2];
  c = p[3];
  f = q[0];
  e = q[1];
  b = q[2];
  a = q[3];
  for (i = 0; i < 2; i++)
  {
    uint32_t t1 = h + (pqv_ror32_(e, 6) ^ pqv_ror32_(e, 11) ^ pqv_ror32_(e, 25)) +
                  ((e & f) ^ (~e & g)) + k[i];
    uint32_t t2 = (pqv_ror32_(a, 2) ^ pqv_ror32_(a, 13) ^ pqv_ror32_(a, 22)) +
                  ((a & b) ^ (a & c) ^ (b & c));
    h = g;
    g = f;
    f = e;
    e = d + t1;
    d = c;
    c = b;
    b = a;
    a = t1 + t2;
  }
  p[0] = f;
  p[1] = e;
  p[2] = b;
  p[3] = a;
  return _mm_loadu_si128((const __m128i *)(const void *)p);
}

static inline __m128i pqv_sha256msg1(__m128i a, __m128i b)
{
  uint32_t w[8];
  int i;
  _mm_storeu_si128((__m128i *)(void *)w, a);
  _mm_storeu_si128((__m128i *)(void *)(w + 4), b);
  for (i = 0; i < 4; i++)
  {
    w[i] += pqv_ror32_(w[i + 1], 7) ^ pqv_ror32_(w[i + 1], 18) ^ (w[i + 1] >> 3);
  }
  return _mm_loadu_si128((const __m128i *)(const void *)w);
}

static inline __m128i pqv_sha256msg2(__m128i a, __m128i b)
{
  uint32_t w[6], v[4];
  int i;
  _mm_storeu_si128((__m128i *)(void *)v, b);
  w[0] = v[2];
  w[1] = v[3];
  _mm_storeu_si128((__m128i *)(void *)(w + 2), a);
  for (i = 0; i < 4; i++)
  {
    w[i + 2] += pqv_ror32_(w[i], 17) ^ pqv_ror32_(w[i], 19) ^ (w[i] >> 10);
  }
  return _mm_loadu_si128((const __m128i *)(const void *)(w + 2));
}
#else
static inline __m128i pqv_sha256rnds2(__m128i cdgh, __m128i abef, __m128i wk)
{
  return _mm_sha256rnds2_epu32(cdgh, abef, wk);
}

static inline __m128i pqv_sha256msg1(__m128i a, __m128i b)
{
  return _mm_sha256msg1_epu32(a, b);
}

static inline __m128i pqv_sha256msg2(__m128i a, __m128i b)
{
  return _mm_sha256msg2_epu32(a, b);
}
#endif
#endif

#endif /* PQVERIFY_H */
