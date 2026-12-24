/*
 * The SHA-256 compression function with the SHA extensions, one block at a
 * time. The three SHA instructions are used through pqverify.h's wrappers
 * (pqv_sha256*), the only way the rules allow.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_SHA256_NI_H
#define SLH_SHA256_NI_H

#include <immintrin.h>
#include <stdint.h>

#include "../slhdsa/sha256_k.h"

static void sha256_compress(uint32_t st[8], const uint8_t block[64])
{
  const __m128i swap = _mm_set_epi64x(0x0c0d0e0f08090a0bll, 0x0405060700010203ll);
  __m128i m[4], s0, s1, t, abef, cdgh;
  unsigned i;
  /* The SHA instructions have no VEX form. After 32-byte moves (gcc copies the
   * state with one) they run about 60 times slower on an AMD EPYC 7763 unless
   * the upper halves of the registers are cleared. */
  _mm256_zeroupper();
  /* The instructions keep the state as ABEF and CDGH. */
  t = _mm_shuffle_epi32(_mm_loadu_si128((const __m128i *)(const void *)st), 0xb1);
  s1 = _mm_shuffle_epi32(_mm_loadu_si128((const __m128i *)(const void *)(st + 4)), 0x1b);
  s0 = _mm_alignr_epi8(t, s1, 8);
  s1 = _mm_blend_epi16(s1, t, 0xf0);
  abef = s0;
  cdgh = s1;
  for (i = 0; i < 4; i++)
  {
    m[i] = _mm_shuffle_epi8(
        _mm_loadu_si128((const __m128i *)(const void *)(block + 16 * i)), swap);
  }
  for (i = 0; i < 16; i++)
  {
    __m128i w = m[i & 3];
    if (i >= 4)
    {
      /* W[4i .. 4i+4] from the sixteen words before. */
      __m128i m3 = m[(i + 3) & 3];
      w = pqv_sha256msg1(w, m[(i + 1) & 3]);
      w = _mm_add_epi32(w, _mm_alignr_epi8(m3, m[(i + 2) & 3], 4));
      w = pqv_sha256msg2(w, m3);
      m[i & 3] = w;
    }
    w = _mm_add_epi32(
        w, _mm_loadu_si128((const __m128i *)(const void *)(slh_sha256_k + 4 * i)));
    s1 = pqv_sha256rnds2(s1, s0, w);
    s0 = pqv_sha256rnds2(s0, s1, _mm_shuffle_epi32(w, 0x0e));
  }
  s0 = _mm_add_epi32(s0, abef);
  s1 = _mm_add_epi32(s1, cdgh);
  t = _mm_shuffle_epi32(s0, 0x1b);
  s1 = _mm_shuffle_epi32(s1, 0xb1);
  _mm_storeu_si128((__m128i *)(void *)st, _mm_blend_epi16(t, s1, 0xf0));
  _mm_storeu_si128((__m128i *)(void *)(st + 4), _mm_alignr_epi8(s1, t, 8));
}

#endif
