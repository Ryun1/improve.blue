/*
 * The two places a verify can hash independent values side by side, here one
 * after another: the 35 WOTS+ chains of a layer and the 14 FORS trees. The
 * hash header included before this one gives slh_chain, slh_f and slh_h.
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_SERIAL_H
#define SLH_SERIAL_H

#include "params.h"
#include "pqverify.h"

/* FIPS 205 Algorithm 8, lines 8-14: each chain from its digit to 15. */
static void slh_wots_ends(const struct slh_hash *h, uint8_t out[SLH_LEN * SLH_N],
                          const uint8_t *sig, const uint8_t digit[SLH_LEN],
                          const struct slh_adrs *wots)
{
  struct slh_adrs a = *wots;
  unsigned i;
  for (i = 0; i < SLH_LEN; i++)
  {
    uint8_t d = digit[i];
    /* Exemption (3): FIPS 205 makes a chain's length its digit. */
    PQV_DECLASSIFY(&d, sizeof d);
    a.w[6] = i;
    slh_chain(h, out + i * SLH_N, sig + i * SLH_N, &a, d);
  }
}

/* FIPS 205 Algorithm 17, lines 3-18: each FORS tree's root. */
static void slh_fors_roots(const struct slh_hash *h, uint8_t out[SLH_K * SLH_N],
                           const uint8_t *sig, const uint32_t index[SLH_K],
                           const struct slh_adrs *fors)
{
  struct slh_adrs a = *fors;
  unsigned i, j;
  for (i = 0; i < SLH_K; i++)
  {
    uint8_t node[SLH_N], pair[2 * SLH_N];
    uint32_t idx = index[i];
    a.w[6] = 0;
    a.w[7] = ((uint32_t)i << SLH_A) + idx;
    slh_f(h, node, &a, sig);
    sig += SLH_N;
    for (j = 0; j < SLH_A; j++)
    {
      a.w[6] = j + 1;
      a.w[7] >>= 1;
      slh_order(pair, node, sig, idx >> j);
      slh_h(h, node, &a, pair);
      sig += SLH_N;
    }
    memcpy(out + i * SLH_N, node, SLH_N);
  }
}

#endif
