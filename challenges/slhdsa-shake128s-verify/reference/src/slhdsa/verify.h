/*
 * FIPS 205 Algorithm 20 (slh_verify_internal) on M' = 0x00 || 0x00 || msg,
 * the pure mode of Algorithm 24 with an empty context. Included after a hash
 * header (struct slh_hash, slh_init, slh_h_msg, slh_f, slh_h, slh_tl,
 * slh_chain) and slh_wots_ends and slh_fors_roots (serial.h or a batched
 * version).
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_VERIFY_H
#define SLH_VERIFY_H

#include "params.h"
#include "pqverify.h"

/* The 32 base-16 digits of a node and the 3 of its checksum. */
static void slh_digits(uint8_t digit[SLH_LEN], const uint8_t m[SLH_N])
{
  unsigned i, sum = 0;
  for (i = 0; i < SLH_N; i++)
  {
    digit[2 * i] = m[i] >> 4;
    digit[2 * i + 1] = m[i] & 15;
    sum += 30u - (unsigned)(m[i] >> 4) - (unsigned)(m[i] & 15);
  }
  digit[32] = (uint8_t)(sum >> 8);
  digit[33] = (uint8_t)((sum >> 4) & 15);
  digit[34] = (uint8_t)(sum & 15);
}

/* Algorithm 10: the root of the XMSS tree in which sig signs node. */
static void slh_xmss_root(const struct slh_hash *h, uint8_t node[SLH_N], const uint8_t *sig,
                          struct slh_adrs *a, uint32_t leaf)
{
  uint8_t ends[SLH_LEN * SLH_N], pair[2 * SLH_N], digit[SLH_LEN];
  unsigned j;
  slh_digits(digit, node);
  slh_adrs_type(a, SLH_WOTS_HASH, leaf, 0, 0);
  slh_wots_ends(h, ends, sig, digit, a);
  slh_adrs_type(a, SLH_WOTS_PK, leaf, 0, 0);
  slh_tl(h, node, a, ends, sizeof ends);
  sig += SLH_LEN * SLH_N;
  for (j = 0; j < SLH_HP; j++)
  {
    slh_adrs_type(a, SLH_TREE, 0, j + 1, leaf >> (j + 1));
    slh_order(pair, node, sig, leaf >> j);
    slh_h(h, node, a, pair);
    sig += SLH_N;
  }
}

static int slh_verify_msg32(const uint8_t *pk, const uint8_t *msg, const uint8_t *sig)
{
  struct slh_hash h;
  struct slh_adrs a;
  uint8_t digest[SLH_M], roots[SLH_K * SLH_N], node[SLH_N], bad = 0;
  uint32_t index[SLH_K], leaf;
  uint64_t tree = 0;
  unsigned i, r;

  slh_init(&h, pk);
  slh_h_msg(digest, sig, pk, msg);
  /* 14 indices of 12 bits, then 54 bits of tree, then 9 bits of leaf. */
  for (i = 0; i < SLH_K; i += 2)
  {
    const uint8_t *p = digest + 3 * (i / 2);
    index[i] = ((uint32_t)p[0] << 4) | (p[1] >> 4);
    index[i + 1] = ((uint32_t)(p[1] & 15) << 8) | p[2];
  }
  for (i = 21; i < 28; i++)
  {
    tree = (tree << 8) | digest[i];
  }
  tree &= ((uint64_t)1 << 54) - 1;
  leaf = (((uint32_t)digest[28] << 8) | digest[29]) & 511;

  slh_adrs_tree(&a, 0, tree);
  slh_adrs_type(&a, SLH_FORS_TREE, leaf, 0, 0);
  slh_fors_roots(&h, roots, sig + SLH_SIG_FORS, index, &a);
  slh_adrs_type(&a, SLH_FORS_ROOTS, leaf, 0, 0);
  slh_tl(&h, node, &a, roots, sizeof roots);

  /* Algorithm 13: up the hypertree. */
  for (i = 0; i < SLH_D; i++)
  {
    slh_adrs_tree(&a, i, tree);
    slh_xmss_root(&h, node, sig + SLH_SIG_HT + i * SLH_XMSS_BYTES, &a, leaf);
    leaf = (uint32_t)tree & 511;
    tree >>= SLH_HP;
  }
  for (i = 0; i < SLH_N; i++)
  {
    bad |= (uint8_t)(node[i] ^ pk[SLH_N + i]);
  }
  r = bad == 0;
  /* Exemption (1): the final accept or reject. */
  PQV_DECLASSIFY(&r, sizeof r);
  return (int)r;
}

#endif
