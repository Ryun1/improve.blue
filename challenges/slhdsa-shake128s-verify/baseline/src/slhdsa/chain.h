/*
 * What serial.h hashes one at a time: F, and a WOTS+ chain, one
 * Keccak-f[1600] a step.
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_CHAIN_H
#define SLH_CHAIN_H

#include "shake.h"

static void slh_f(const struct slh_hash *h, uint8_t out[SLH_N], const struct slh_adrs *a,
                  const uint8_t m[SLH_N])
{
  uint64_t s[25];
  slh_block(s, h, a, 2);
  s[6] = slh_load64(m);
  s[7] = slh_load64(m + 8);
  slh_keccak(s);
  slh_store64(out, s[0]);
  slh_store64(out + 8, s[1]);
}

/* Algorithm 5 from step `start` to 15. */
static void slh_chain(const struct slh_hash *h, uint8_t out[SLH_N], const uint8_t in[SLH_N],
                      const struct slh_adrs *adrs, unsigned start)
{
  struct slh_adrs a = *adrs;
  uint64_t s[25], v0 = slh_load64(in), v1 = slh_load64(in + 8);
  unsigned j;
  for (j = start; j < 15; j++)
  {
    a.w[7] = j;
    slh_block(s, h, &a, 2);
    s[6] = v0;
    s[7] = v1;
    slh_keccak(s);
    v0 = s[0];
    v1 = s[1];
  }
  slh_store64(out, v0);
  slh_store64(out + 8, v1);
}

#endif
