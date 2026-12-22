/*
 * WOTS+ chains and FORS trees four at a time, over four interleaved
 * Keccak-f[1600] states in AVX2 registers.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_BATCH4_H
#define SLH_BATCH4_H

#include <immintrin.h>

#include "../slhdsa/keccak.h"
#include "../slhdsa/params.h"
#include "../slhdsa/shake.h"
#include "pqverify.h"

#define KV __m256i
#define KXOR(a, b) _mm256_xor_si256(a, b)
#define KANDN(a, b) _mm256_andnot_si256(a, b)
#define KROL(a, n) _mm256_or_si256(_mm256_slli_epi64(a, n), _mm256_srli_epi64(a, 64 - (n)))
#define KSET(x) _mm256_set1_epi64x((long long)(x))
SLH_KECCAK_F1600(slh_keccak_x4)
#undef KV
#undef KXOR
#undef KANDN
#undef KROL
#undef KSET

/* Lane-wise loads and stores: lane l of a vector belongs to hash l. */
static inline __m256i slh_load4(const uint64_t v[4])
{
  return _mm256_loadu_si256((const __m256i *)(const void *)v);
}

static inline void slh_store4(uint64_t v[4], __m256i x)
{
  _mm256_storeu_si256((__m256i *)(void *)v, x);
}

/* slh_block for four addresses. */
static void slh_block4(__m256i s[25], const struct slh_hash *h, const struct slh_adrs a[4],
                       unsigned lanes)
{
  unsigned i, l;
  for (i = 0; i < 25; i++)
  {
    s[i] = _mm256_setzero_si256();
  }
  s[0] = _mm256_set1_epi64x((long long)h->seed[0]);
  s[1] = _mm256_set1_epi64x((long long)h->seed[1]);
  for (i = 0; i < 4; i++)
  {
    uint64_t v[4];
    for (l = 0; l < 4; l++)
    {
      v[l] = slh_adrs_lane(&a[l], 2 * i);
    }
    s[2 + i] = slh_load4(v);
  }
  s[6 + lanes] = _mm256_set1_epi64x(0x1f);
  s[16] = _mm256_set1_epi64x((long long)0x8000000000000000ull);
}

/* Four chains at a time, in order. A group runs from its smallest digit to
 * 15; a lane whose digit is not reached yet keeps its value. */
static void slh_wots_ends(const struct slh_hash *h, uint8_t out[SLH_LEN * SLH_N],
                          const uint8_t *sig, const uint8_t digit[SLH_LEN],
                          const struct slh_adrs *wots)
{
  unsigned i, j, l;
  for (i = 0; i < SLH_LEN; i += 4)
  {
    struct slh_adrs a[4];
    uint64_t v0[4], v1[4], d[4];
    __m256i s[25], x0, x1, dv;
    unsigned first = 15;
    for (l = 0; l < 4; l++)
    {
      /* The last group has three chains: its fourth lane repeats one. */
      unsigned c = i + l < SLH_LEN ? i + l : SLH_LEN - 1;
      uint8_t g = digit[c];
      /* Exemption (3): FIPS 205 makes a chain's length its digit. */
      PQV_DECLASSIFY(&g, sizeof g);
      first = g < first ? g : first;
      d[l] = g;
      a[l] = *wots;
      a[l].w[6] = c;
      v0[l] = slh_load64(sig + c * SLH_N);
      v1[l] = slh_load64(sig + c * SLH_N + 8);
    }
    x0 = slh_load4(v0);
    x1 = slh_load4(v1);
    dv = slh_load4(d);
    for (j = first; j < 15; j++)
    {
      __m256i wait = _mm256_cmpgt_epi64(dv, _mm256_set1_epi64x((long long)j));
      for (l = 0; l < 4; l++)
      {
        a[l].w[7] = j;
      }
      slh_block4(s, h, a, 2);
      s[6] = x0;
      s[7] = x1;
      slh_keccak_x4(s);
      x0 = _mm256_blendv_epi8(s[0], x0, wait);
      x1 = _mm256_blendv_epi8(s[1], x1, wait);
    }
    slh_store4(v0, x0);
    slh_store4(v1, x1);
    for (l = 0; l < 4 && i + l < SLH_LEN; l++)
    {
      slh_store64(out + (i + l) * SLH_N, v0[l]);
      slh_store64(out + (i + l) * SLH_N + 8, v1[l]);
    }
  }
}

/* Four FORS trees at a time (the last group has two; its other lanes
 * repeat them). */
static void slh_fors_roots(const struct slh_hash *h, uint8_t out[SLH_K * SLH_N],
                           const uint8_t *sig, const uint32_t index[SLH_K],
                           const struct slh_adrs *fors)
{
  unsigned i, j, l, q;
  for (i = 0; i < SLH_K; i += 4)
  {
    struct slh_adrs a[4];
    const uint8_t *p[4];
    uint32_t idx[4];
    uint64_t v[4][4];
    __m256i s[25];
    for (l = 0; l < 4; l++)
    {
      unsigned t = i + l < SLH_K ? i + l : i + l - 2;
      p[l] = sig + t * SLH_FORS_TREE_BYTES;
      idx[l] = index[t];
      a[l] = *fors;
      a[l].w[7] = ((uint32_t)t << SLH_A) + idx[l];
      v[0][l] = slh_load64(p[l]);
      v[1][l] = slh_load64(p[l] + 8);
    }
    slh_block4(s, h, a, 2);
    s[6] = slh_load4(v[0]);
    s[7] = slh_load4(v[1]);
    slh_keccak_x4(s);
    for (j = 0; j < SLH_A; j++)
    {
      slh_store4(v[0], s[0]);
      slh_store4(v[1], s[1]);
      for (l = 0; l < 4; l++)
      {
        uint8_t node[SLH_N], pair[2 * SLH_N];
        slh_store64(node, v[0][l]);
        slh_store64(node + 8, v[1][l]);
        a[l].w[6] = j + 1;
        a[l].w[7] >>= 1;
        slh_order(pair, node, p[l] + (j + 1) * SLH_N, idx[l] >> j);
        for (q = 0; q < 4; q++)
        {
          v[q][l] = slh_load64(pair + 8 * q);
        }
      }
      slh_block4(s, h, a, 4);
      for (q = 0; q < 4; q++)
      {
        s[6 + q] = slh_load4(v[q]);
      }
      slh_keccak_x4(s);
    }
    slh_store4(v[0], s[0]);
    slh_store4(v[1], s[1]);
    for (l = 0; l < 4 && i + l < SLH_K; l++)
    {
      slh_store64(out + (i + l) * SLH_N, v[0][l]);
      slh_store64(out + (i + l) * SLH_N + 8, v[1][l]);
    }
  }
}

#endif
