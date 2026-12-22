/*
 * The SHA-256 compression function (FIPS 180-4 section 6.2.2), portable C.
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_SHA256_C_H
#define SLH_SHA256_C_H

#include <stdint.h>

#include "sha256_k.h"

#define SLH_ROR(x, n) (((x) >> (n)) | ((x) << (32 - (n))))

/* One round: sets d and h from the eight words and w = K + W. */
#define SLH_ROUND(a, b, c, d, e, f, g, h, w)                                               \
  do                                                                                       \
  {                                                                                        \
    h += ((g) ^ ((e) & ((f) ^ (g)))) + (w) + (SLH_ROR(e, 6) ^ SLH_ROR(e, 11) ^ SLH_ROR(e, 25)); \
    d += h;                                                                                \
    h += ((((a) | (c)) & (b)) | ((c) & (a))) + (SLH_ROR(a, 2) ^ SLH_ROR(a, 13) ^ SLH_ROR(a, 22)); \
  } while (0)

static void sha256_compress(uint32_t st[8], const uint8_t block[64])
{
  uint32_t w[16], a, b, c, d, e, f, g, h;
  unsigned i, j;
  for (i = 0; i < 16; i++)
  {
    w[i] = ((uint32_t)block[4 * i] << 24) | ((uint32_t)block[4 * i + 1] << 16) |
           ((uint32_t)block[4 * i + 2] << 8) | block[4 * i + 3];
  }
  a = st[0];
  b = st[1];
  c = st[2];
  d = st[3];
  e = st[4];
  f = st[5];
  g = st[6];
  h = st[7];
  for (i = 0; i < 64; i += 16)
  {
    const uint32_t *k = slh_sha256_k + i;
    if (i != 0)
    {
      for (j = 0; j < 16; j++)
      {
        uint32_t x = w[(j + 1) & 15], y = w[(j + 14) & 15];
        w[j] += w[(j + 9) & 15] + (SLH_ROR(x, 7) ^ SLH_ROR(x, 18) ^ (x >> 3)) +
                (SLH_ROR(y, 17) ^ SLH_ROR(y, 19) ^ (y >> 10));
      }
    }
    for (j = 0; j < 16; j += 8)
    {
      SLH_ROUND(a, b, c, d, e, f, g, h, w[j] + k[j]);
      SLH_ROUND(h, a, b, c, d, e, f, g, w[j + 1] + k[j + 1]);
      SLH_ROUND(g, h, a, b, c, d, e, f, w[j + 2] + k[j + 2]);
      SLH_ROUND(f, g, h, a, b, c, d, e, w[j + 3] + k[j + 3]);
      SLH_ROUND(e, f, g, h, a, b, c, d, w[j + 4] + k[j + 4]);
      SLH_ROUND(d, e, f, g, h, a, b, c, w[j + 5] + k[j + 5]);
      SLH_ROUND(c, d, e, f, g, h, a, b, w[j + 6] + k[j + 6]);
      SLH_ROUND(b, c, d, e, f, g, h, a, w[j + 7] + k[j + 7]);
    }
  }
  st[0] += a;
  st[1] += b;
  st[2] += c;
  st[3] += d;
  st[4] += e;
  st[5] += f;
  st[6] += g;
  st[7] += h;
}

#endif
