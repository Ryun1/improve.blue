/*
 * FIPS 205 parameters of SLH-DSA-*-128s (section 11, table 2), and the
 * 32-byte address ADRS (section 4.2).
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_PARAMS_H
#define SLH_PARAMS_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define SLH_N 16    /* bytes of a hash value */
#define SLH_D 7     /* hypertree layers */
#define SLH_HP 9    /* height of each XMSS tree */
#define SLH_A 12    /* height of each FORS tree */
#define SLH_K 14    /* FORS trees */
#define SLH_LEN1 32 /* WOTS+ message digits, base 16 */
#define SLH_LEN 35  /* and 3 checksum digits */
#define SLH_M 30    /* bytes of the message digest */

/* Offsets in the signature: R || SIG_FORS || SIG_HT. */
#define SLH_SIG_FORS SLH_N
#define SLH_FORS_TREE_BYTES ((SLH_A + 1) * SLH_N)
#define SLH_SIG_HT (SLH_SIG_FORS + SLH_K * SLH_FORS_TREE_BYTES)
#define SLH_XMSS_BYTES ((SLH_LEN + SLH_HP) * SLH_N)

#define SLH_WOTS_HASH 0u
#define SLH_WOTS_PK 1u
#define SLH_TREE 2u
#define SLH_FORS_TREE 3u
#define SLH_FORS_ROOTS 4u

/* ADRS as eight big-endian words: layer, tree (three words, the first always
 * 0 here), type, then three words whose meaning depends on the type. */
struct slh_adrs
{
  uint32_t w[8];
};

static inline void slh_store32(uint8_t *p, uint32_t x)
{
  p[0] = (uint8_t)(x >> 24);
  p[1] = (uint8_t)(x >> 16);
  p[2] = (uint8_t)(x >> 8);
  p[3] = (uint8_t)x;
}

static inline void slh_adrs_tree(struct slh_adrs *a, uint32_t layer, uint64_t tree)
{
  a->w[0] = layer;
  a->w[1] = 0;
  a->w[2] = (uint32_t)(tree >> 32);
  a->w[3] = (uint32_t)tree;
}

/* The type, and the three words after it. */
static inline void slh_adrs_type(struct slh_adrs *a, uint32_t type, uint32_t w5, uint32_t w6,
                                 uint32_t w7)
{
  a->w[4] = type;
  a->w[5] = w5;
  a->w[6] = w6;
  a->w[7] = w7;
}

/* out = l || r if bit is 0, r || l if it is 1, with no branch on bit. */
static inline void slh_order(uint8_t out[2 * SLH_N], const uint8_t l[SLH_N],
                             const uint8_t r[SLH_N], uint32_t bit)
{
  uint8_t m = (uint8_t)(0u - (bit & 1u));
  size_t i;
  for (i = 0; i < SLH_N; i++)
  {
    uint8_t x = (uint8_t)((l[i] ^ r[i]) & m);
    uint8_t a = (uint8_t)(l[i] ^ x), b = (uint8_t)(r[i] ^ x);
    out[i] = a;
    out[SLH_N + i] = b;
  }
}

#endif
