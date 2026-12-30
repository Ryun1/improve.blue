/*
 * mu.inc: the input of mu = SHAKE256(tr || 00 00 || msg) for a message of
 * any length. Not the record's: added by patches/any-length.patch.
 *
 * The record runs mu's last permutation inside its interleaved schedule.
 * These functions make the state just before that permutation, so the
 * schedule stays as it is. A message that fits the first rate block (136
 * bytes) needs no other permutation, as in the record. A longer one is
 * absorbed here first, one permutation for each full block.
 *
 * lanes.inc includes this once for each architecture family, after its
 * pq_absorb (one rate block) and pq_single (one permutation).
 * The branches depend on the length of the message only, which is public.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#define PQ_RATE 136
/* tr and the two zero bytes come before the message. */
#define PQ_MU_HEAD 66
/* The longest message that leaves room for SHAKE's 1f in the first block. */
#define PQ_MU_FITS (PQ_RATE - PQ_MU_HEAD - 1)

/* Words 8..16 of the first block, which is also the last: 00 00, the
 * message, the padding. n <= PQ_MU_FITS. */
static MLD_INLINE void pq_mu_short(uint64_t m[9], const uint8_t *msg, size_t n)
{
  uint8_t *p = (uint8_t *)m;
  memset(p, 0, 72);
  memcpy(p + 2, msg, n);
  p[2 + n] = 31;
  p[71] ^= 128;
}

/* s[0..8) is tr; the rest of s is set here. n > PQ_MU_FITS. */
static MLD_NOINLINE void pq_mu_long(uint64_t s[25], const uint8_t *msg, size_t n)
{
  uint8_t block[PQ_RATE];
  const size_t first = PQ_RATE - PQ_MU_HEAD;
  memset(s + 8, 0, 136);
  /* Zeros over tr, which is in the state already. */
  memset(block, 0, PQ_MU_HEAD);
  memcpy(block + PQ_MU_HEAD, msg, first);
  pq_absorb(s, block);
  pq_single(s);
  msg += first;
  n -= first;
  while (n >= PQ_RATE)
  {
    pq_absorb(s, msg);
    pq_single(s);
    msg += PQ_RATE;
    n -= PQ_RATE;
  }
  /* The last block, of 0 to 135 message bytes. It is not permuted here. */
  memset(block, 0, PQ_RATE);
  memcpy(block, msg, n);
  block[n] = 31;
  block[PQ_RATE - 1] ^= 128;
  pq_absorb(s, block);
}
