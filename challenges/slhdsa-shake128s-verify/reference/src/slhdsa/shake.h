/*
 * The SHAKE hash functions of FIPS 205 section 11.1, each
 * SHAKE256(PK.seed || ADRS || M, 128 bits).
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_SHAKE_H
#define SLH_SHAKE_H

#include "keccak.h"
#include "params.h"

#define KV uint64_t
#define KXOR(a, b) ((a) ^ (b))
#define KANDN(a, b) (~(a) & (b))
#define KROL(a, n) (((a) << (n)) | ((a) >> (64 - (n))))
#define KSET(x) (x)
SLH_KECCAK_F1600(slh_keccak)
#undef KV
#undef KXOR
#undef KANDN
#undef KROL
#undef KSET

#define SLH_RATE 136

struct slh_hash
{
  uint64_t seed[2];
};

static inline uint64_t slh_load64(const uint8_t *p)
{
  return (uint64_t)p[0] | ((uint64_t)p[1] << 8) | ((uint64_t)p[2] << 16) |
         ((uint64_t)p[3] << 24) | ((uint64_t)p[4] << 32) | ((uint64_t)p[5] << 40) |
         ((uint64_t)p[6] << 48) | ((uint64_t)p[7] << 56);
}

static inline void slh_store64(uint8_t *p, uint64_t x)
{
  unsigned i;
  for (i = 0; i < 8; i++)
  {
    p[i] = (uint8_t)(x >> (8 * i));
  }
}

static inline uint32_t slh_swap32(uint32_t x)
{
  return (x >> 24) | ((x >> 8) & 0xff00u) | ((x << 8) & 0xff0000u) | (x << 24);
}

/* Words i and i + 1 of an address as the lane its eight bytes make. */
static inline uint64_t slh_adrs_lane(const struct slh_adrs *a, unsigned i)
{
  return (uint64_t)slh_swap32(a->w[i]) | ((uint64_t)slh_swap32(a->w[i + 1]) << 32);
}

static void slh_init(struct slh_hash *h, const uint8_t seed[SLH_N])
{
  h->seed[0] = slh_load64(seed);
  h->seed[1] = slh_load64(seed + 8);
}

/* SHAKE256's first `outlen` bytes (at most one block) of m. */
static void slh_shake256(uint8_t *out, size_t outlen, const uint8_t *m, size_t len)
{
  uint64_t s[25] = {0};
  uint8_t b[SLH_RATE];
  size_t i;
  while (len >= SLH_RATE)
  {
    for (i = 0; i < SLH_RATE / 8; i++)
    {
      s[i] ^= slh_load64(m + 8 * i);
    }
    slh_keccak(s);
    m += SLH_RATE;
    len -= SLH_RATE;
  }
  memset(b, 0, sizeof b);
  memcpy(b, m, len);
  b[len] = 0x1f;
  b[SLH_RATE - 1] |= 0x80;
  for (i = 0; i < SLH_RATE / 8; i++)
  {
    s[i] ^= slh_load64(b + 8 * i);
  }
  slh_keccak(s);
  for (i = 0; i < outlen; i++)
  {
    out[i] = (uint8_t)(s[i / 8] >> (8 * (i % 8)));
  }
}

/* The state of a one-block hash: PK.seed || ADRS, room for the message, and
 * the padding of a message of `lanes` 8-byte lanes. */
static inline void slh_block(uint64_t s[25], const struct slh_hash *h, const struct slh_adrs *a,
                             unsigned lanes)
{
  memset(s, 0, 25 * sizeof s[0]);
  s[0] = h->seed[0];
  s[1] = h->seed[1];
  s[2] = slh_adrs_lane(a, 0);
  s[3] = slh_adrs_lane(a, 2);
  s[4] = slh_adrs_lane(a, 4);
  s[5] = slh_adrs_lane(a, 6);
  s[6 + lanes] = 0x1f;
  s[16] = 0x8000000000000000ull;
}

static void slh_h(const struct slh_hash *h, uint8_t out[SLH_N], const struct slh_adrs *a,
                  const uint8_t m[2 * SLH_N])
{
  uint64_t s[25];
  unsigned i;
  slh_block(s, h, a, 4);
  for (i = 0; i < 4; i++)
  {
    s[6 + i] = slh_load64(m + 8 * i);
  }
  slh_keccak(s);
  slh_store64(out, s[0]);
  slh_store64(out + 8, s[1]);
}

static void slh_tl(const struct slh_hash *h, uint8_t out[SLH_N], const struct slh_adrs *a,
                   const uint8_t *m, size_t len)
{
  uint8_t b[SLH_N + 32 + SLH_LEN * SLH_N];
  unsigned i;
  slh_store64(b, h->seed[0]);
  slh_store64(b + 8, h->seed[1]);
  for (i = 0; i < 8; i++)
  {
    slh_store32(b + SLH_N + 4 * i, a->w[i]);
  }
  memcpy(b + SLH_N + 32, m, len);
  slh_shake256(out, SLH_N, b, SLH_N + 32 + len);
}

/* H_msg: SHAKE256(R || PK.seed || PK.root || 00 00 || msg, 240 bits). */
static void slh_h_msg(uint8_t out[SLH_M], const uint8_t r[SLH_N], const uint8_t pk[2 * SLH_N],
                      const uint8_t msg[32])
{
  uint8_t b[3 * SLH_N + 2 + 32];
  memcpy(b, r, SLH_N);
  memcpy(b + SLH_N, pk, 2 * SLH_N);
  b[48] = 0;
  b[49] = 0;
  memcpy(b + 50, msg, 32);
  slh_shake256(out, SLH_M, b, sizeof b);
}

#endif
