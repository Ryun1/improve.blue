/*
 * Keccak-f[1600] (FIPS 202 section 3), written once for any lane type: the
 * including unit defines KV (the type), KXOR, KANDN (~a & b), KROL and KSET
 * (a 64-bit constant), then instantiates SLH_KECCAK_F1600(name).
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef SLH_KECCAK_H
#define SLH_KECCAK_H

#include <stdint.h>

static const uint64_t slh_keccak_rc[24] = {
    0x0000000000000001ull, 0x0000000000008082ull, 0x800000000000808aull, 0x8000000080008000ull,
    0x000000000000808bull, 0x0000000080000001ull, 0x8000000080008081ull, 0x8000000000008009ull,
    0x000000000000008aull, 0x0000000000000088ull, 0x0000000080008009ull, 0x000000008000000aull,
    0x000000008000808bull, 0x800000000000008bull, 0x8000000000008089ull, 0x8000000000008003ull,
    0x8000000000008002ull, 0x8000000000000080ull, 0x000000000000800aull, 0x800000008000000aull,
    0x8000000080008081ull, 0x8000000000008080ull, 0x0000000080000001ull, 0x8000000080008008ull};

#define SLH_X5(a, b, c, d, e) KXOR(KXOR(KXOR(a, b), KXOR(c, d)), e)
/* b[y + 5x'] row y of chi, from the five lanes rho and pi bring to it. */
#define SLH_CHI(y, b0, b1, b2, b3, b4)      \
  do                                        \
  {                                         \
    KV p0 = b0, p1 = b1, p2 = b2, p3 = b3, p4 = b4; \
    t[(y) + 0] = KXOR(p0, KANDN(p1, p2));   \
    t[(y) + 1] = KXOR(p1, KANDN(p2, p3));   \
    t[(y) + 2] = KXOR(p2, KANDN(p3, p4));   \
    t[(y) + 3] = KXOR(p3, KANDN(p4, p0));   \
    t[(y) + 4] = KXOR(p4, KANDN(p0, p1));   \
  } while (0)
#define SLH_L(i, x, n) KROL(KXOR(s[i], d[x]), n)

#define SLH_KECCAK_F1600(name)                                                             \
  static void name(KV s[25])                                                               \
  {                                                                                        \
    unsigned r, i;                                                                         \
    for (r = 0; r < 24; r++)                                                               \
    {                                                                                      \
      KV c[5], d[5], t[25];                                                                \
      for (i = 0; i < 5; i++)                                                              \
      {                                                                                    \
        c[i] = SLH_X5(s[i], s[i + 5], s[i + 10], s[i + 15], s[i + 20]);                    \
      }                                                                                    \
      d[0] = KXOR(c[4], KROL(c[1], 1));                                                    \
      d[1] = KXOR(c[0], KROL(c[2], 1));                                                    \
      d[2] = KXOR(c[1], KROL(c[3], 1));                                                    \
      d[3] = KXOR(c[2], KROL(c[4], 1));                                                    \
      d[4] = KXOR(c[3], KROL(c[0], 1));                                                    \
      SLH_CHI(0, KXOR(s[0], d[0]), SLH_L(6, 1, 44), SLH_L(12, 2, 43), SLH_L(18, 3, 21),    \
              SLH_L(24, 4, 14));                                                           \
      SLH_CHI(5, SLH_L(3, 3, 28), SLH_L(9, 4, 20), SLH_L(10, 0, 3), SLH_L(16, 1, 45),      \
              SLH_L(22, 2, 61));                                                           \
      SLH_CHI(10, SLH_L(1, 1, 1), SLH_L(7, 2, 6), SLH_L(13, 3, 25), SLH_L(19, 4, 8),       \
              SLH_L(20, 0, 18));                                                           \
      SLH_CHI(15, SLH_L(4, 4, 27), SLH_L(5, 0, 36), SLH_L(11, 1, 10), SLH_L(17, 2, 15),    \
              SLH_L(23, 3, 56));                                                           \
      SLH_CHI(20, SLH_L(2, 2, 62), SLH_L(8, 3, 55), SLH_L(14, 4, 39), SLH_L(15, 0, 41),    \
              SLH_L(21, 1, 2));                                                            \
      t[0] = KXOR(t[0], KSET(slh_keccak_rc[r]));                                           \
      for (i = 0; i < 25; i++)                                                             \
      {                                                                                    \
        s[i] = t[i];                                                                       \
      }                                                                                    \
    }                                                                                      \
  }

#endif
