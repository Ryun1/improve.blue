/*
 * The SHA2 hash functions of FIPS 205 section 11.2.1 (category 1: SHA-256
 * alone), over sha256_compress, which the including unit supplies. PK.seed
 * and its 48 zero bytes fill the first block, hashed once per verify.
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_SHA2_H
#define SLH_SHA2_H

#include "params.h"

struct slh_hash
{
  uint32_t seed[8]; /* the state after PK.seed || 0^48 */
};

static const uint32_t slh_sha256_iv[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                          0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};

static void slh_init(struct slh_hash *h, const uint8_t seed[SLH_N])
{
  uint8_t b[64] = {0};
  memcpy(b, seed, SLH_N);
  memcpy(h->seed, slh_sha256_iv, sizeof h->seed);
  sha256_compress(h->seed, b);
}

/* The compressed address ADRSc: 22 bytes. */
static inline void slh_adrsc(uint8_t b[22], const struct slh_adrs *a)
{
  b[0] = (uint8_t)a->w[0];
  slh_store32(b + 1, a->w[2]);
  slh_store32(b + 5, a->w[3]);
  b[9] = (uint8_t)a->w[4];
  slh_store32(b + 10, a->w[5]);
  slh_store32(b + 14, a->w[6]);
  slh_store32(b + 18, a->w[7]);
}

static inline void slh_store_n(uint8_t out[SLH_N], const uint32_t st[8])
{
  unsigned i;
  for (i = 0; i < 4; i++)
  {
    slh_store32(out + 4 * i, st[i]);
  }
}

/* The rest of a message of total bytes, of which len are at m; the first
 * total - len (a whole number of blocks) are in st already. */
static void slh_sha256_finish(uint32_t st[8], const uint8_t *m, size_t len, size_t total)
{
  uint8_t b[64];
  while (len >= 64)
  {
    sha256_compress(st, m);
    m += 64;
    len -= 64;
  }
  memset(b, 0, sizeof b);
  memcpy(b, m, len);
  b[len] = 0x80;
  if (len >= 56)
  {
    sha256_compress(st, b);
    memset(b, 0, sizeof b);
  }
  slh_store32(b + 60, (uint32_t)(8 * total));
  sha256_compress(st, b);
}

/* T_l: Trunc_16(SHA-256(PK.seed || 0^48 || ADRSc || m)). */
static void slh_tl(const struct slh_hash *h, uint8_t out[SLH_N], const struct slh_adrs *a,
                   const uint8_t *m, size_t len)
{
  uint8_t b[22 + SLH_LEN * SLH_N];
  uint32_t st[8];
  slh_adrsc(b, a);
  memcpy(b + 22, m, len);
  memcpy(st, h->seed, sizeof st);
  slh_sha256_finish(st, b, 22 + len, 64 + 22 + len);
  slh_store_n(out, st);
}

static void slh_f(const struct slh_hash *h, uint8_t out[SLH_N], const struct slh_adrs *a,
                  const uint8_t m[SLH_N])
{
  slh_tl(h, out, a, m, SLH_N);
}

static void slh_h(const struct slh_hash *h, uint8_t out[SLH_N], const struct slh_adrs *a,
                  const uint8_t m[2 * SLH_N])
{
  slh_tl(h, out, a, m, 2 * SLH_N);
}

/* Algorithm 5 from step `start` to 15: one block a step, in which only the
 * hash address and the value change. */
static void slh_chain(const struct slh_hash *h, uint8_t out[SLH_N], const uint8_t in[SLH_N],
                      const struct slh_adrs *a, unsigned start)
{
  uint8_t b[64] = {0};
  uint32_t st[8];
  unsigned j;
  slh_adrsc(b, a);
  memcpy(b + 22, in, SLH_N);
  b[38] = 0x80;
  slh_store32(b + 60, 8 * (64 + 38));
  for (j = start; j < 15; j++)
  {
    b[21] = (uint8_t)j;
    memcpy(st, h->seed, sizeof st);
    sha256_compress(st, b);
    slh_store_n(b + 22, st);
  }
  memcpy(out, b + 22, SLH_N);
}

/* H_msg: MGF1-SHA-256(R || PK.seed || SHA-256(R || PK || 00 00 || msg), 30). */
static void slh_h_msg(uint8_t out[SLH_M], const uint8_t r[SLH_N], const uint8_t pk[2 * SLH_N],
                      const uint8_t msg[32])
{
  uint8_t b[3 * SLH_N + 2 + 32], d[32];
  uint32_t st[8];
  unsigned i;
  memcpy(b, r, SLH_N);
  memcpy(b + SLH_N, pk, 2 * SLH_N);
  b[48] = 0;
  b[49] = 0;
  memcpy(b + 50, msg, 32);
  memcpy(st, slh_sha256_iv, sizeof st);
  slh_sha256_finish(st, b, sizeof b, sizeof b);
  for (i = 0; i < 8; i++)
  {
    slh_store32(b + 32 + 4 * i, st[i]);
  }
  slh_store32(b + 64, 0); /* MGF1's counter */
  memcpy(st, slh_sha256_iv, sizeof st);
  slh_sha256_finish(st, b, 68, 68);
  for (i = 0; i < 8; i++)
  {
    slh_store32(d + 4 * i, st[i]);
  }
  memcpy(out, d, SLH_M);
}

#endif
