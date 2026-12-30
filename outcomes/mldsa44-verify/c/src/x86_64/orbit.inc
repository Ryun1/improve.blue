/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* Ticks 0..9 produce tr and A0..5. The scalar path supplies
 * SampleInBall, all of A6 the first A15 block and the last A10 block.
 * After mu, lane zero handles four A10 and three A13 blocks
 * before the four SHAKE256 absorbs. */
#define PQ_A(j,k) (1120*(j)+224*(k))
#define PQ_H 8960
#define PQ_THREE_AT(x,j,k) {x,PQ_A(j,k),PQ_A((j)+1,k),PQ_A((j)+2,k)}
static const uint16_t pq_dest[22][4] = {
  PQ_THREE_AT(PQ_H,0,0), PQ_THREE_AT(PQ_H,0,1), PQ_THREE_AT(PQ_H,0,2),
  PQ_THREE_AT(PQ_H,0,3), PQ_THREE_AT(PQ_H,0,4),
  PQ_THREE_AT(PQ_H,3,0), PQ_THREE_AT(PQ_H,3,1), PQ_THREE_AT(PQ_H,3,2),
  PQ_THREE_AT(PQ_H,3,3), PQ_THREE_AT(PQ_H,3,4),
  {PQ_H,      PQ_A(7,0),PQ_A(0,0),PQ_A(1,0)},
  {PQ_A(2,0), PQ_A(7,1),PQ_A(0,1),PQ_A(1,1)},
  {PQ_A(2,1), PQ_A(7,2),PQ_A(0,2),PQ_A(1,2)},
  {PQ_A(2,2), PQ_A(7,3),PQ_A(0,3),PQ_A(1,3)},
  {PQ_A(2,3), PQ_A(7,4),PQ_A(0,4),PQ_A(1,4)},
  {PQ_A(5,0),PQ_A(3,0),PQ_A(4,0),PQ_A(6,0)},
  {PQ_A(5,1),PQ_A(3,1),PQ_A(4,1),PQ_A(6,1)},
  {PQ_A(5,2),PQ_A(3,2),PQ_A(4,2),PQ_A(6,2)},
  {PQ_H,PQ_A(3,3),PQ_A(4,3),PQ_A(7,1)},
  {PQ_H,PQ_A(3,4),PQ_A(4,4),PQ_A(7,2)},
  PQ_THREE_AT(PQ_H,5,3), PQ_THREE_AT(PQ_H,5,4)
};
#undef PQ_THREE_AT
#undef PQ_H
#undef PQ_A

/* Iota constants rotated by the accumulated rho offset for each
 * round. For a byte rotation r, shuffle byte j from j-r/8 mod 8.
 * Left rotation counts in bits: 8, 16, 24, 56. */
/* Pre-broadcast each round constant for a single memory XOR. */
#define PQ_IOTA(c) c,c,c,c
/* Two vector rounds and one scalar round share a cursor.
 * Repeat the vector constants for the second half of scalar Keccak. */
__attribute__((aligned(128))) static const uint64_t pq_iota[288] = {
  PQ_IOTA(0x0000001000000000ULL), PQ_IOTA(0x0000000080820000ULL), 0x0000000000000001ULL, 0, 0, 0,
  PQ_IOTA(0x08a8000000000008ULL), PQ_IOTA(0x8000800080000000ULL), 0x0000000000008082ULL, 0, 0, 0,
  PQ_IOTA(0x00000000000808b0ULL), PQ_IOTA(0x0001000000008000ULL), 0x800000000000808aULL, 0, 0, 0,
  PQ_IOTA(0x0008000808180000ULL), PQ_IOTA(0x8000000000008009ULL), 0x8000000080008000ULL, 0, 0, 0,
  PQ_IOTA(0x000008a000000000ULL), PQ_IOTA(0x0000000000880000ULL), 0x000000000000808bULL, 0, 0, 0,
  PQ_IOTA(0x0090000000080008ULL), PQ_IOTA(0x8000000a00000000ULL), 0x0000000080000001ULL, 0, 0, 0,
  PQ_IOTA(0x00000008000808b0ULL), PQ_IOTA(0x008b800000000000ULL), 0x8000000080008081ULL, 0, 0, 0,
  PQ_IOTA(0x0000000808980000ULL), PQ_IOTA(0x8000000000008003ULL), 0x8000000000008009ULL, 0, 0, 0,
  PQ_IOTA(0x0008002800000000ULL), PQ_IOTA(0x0000000000808000ULL), 0x000000000000008aULL, 0, 0, 0,
  PQ_IOTA(0x00a0000000000008ULL), PQ_IOTA(0x8000000a80000000ULL), 0x0000000000000088ULL, 0, 0, 0,
  PQ_IOTA(0x0000000800080818ULL), PQ_IOTA(0x8080800000000000ULL), 0x0000000080008009ULL, 0, 0, 0,
  PQ_IOTA(0x0008000000100000ULL), PQ_IOTA(0x8000000080008008ULL), 0x000000008000000aULL, 0, 0, 0,
  PQ_IOTA(0x0000001000000000ULL), PQ_IOTA(0x0000000080820000ULL), 0x000000008000808bULL, 0, 0, 0,
  PQ_IOTA(0x08a8000000000008ULL), PQ_IOTA(0x8000800080000000ULL), 0x800000000000008bULL, 0, 0, 0,
  PQ_IOTA(0x00000000000808b0ULL), PQ_IOTA(0x0001000000008000ULL), 0x8000000000008089ULL, 0, 0, 0,
  PQ_IOTA(0x0008000808180000ULL), PQ_IOTA(0x8000000000008009ULL), 0x8000000000008003ULL, 0, 0, 0,
  PQ_IOTA(0x000008a000000000ULL), PQ_IOTA(0x0000000000880000ULL), 0x8000000000008002ULL, 0, 0, 0,
  PQ_IOTA(0x0090000000080008ULL), PQ_IOTA(0x8000000a00000000ULL), 0x8000000000000080ULL, 0, 0, 0,
  PQ_IOTA(0x00000008000808b0ULL), PQ_IOTA(0x008b800000000000ULL), 0x000000000000800aULL, 0, 0, 0,
  PQ_IOTA(0x0000000808980000ULL), PQ_IOTA(0x8000000000008003ULL), 0x800000008000000aULL, 0, 0, 0,
  PQ_IOTA(0x0008002800000000ULL), PQ_IOTA(0x0000000000808000ULL), 0x8000000080008081ULL, 0, 0, 0,
  PQ_IOTA(0x00a0000000000008ULL), PQ_IOTA(0x8000000a80000000ULL), 0x8000000000008080ULL, 0, 0, 0,
  PQ_IOTA(0x0000000800080818ULL), PQ_IOTA(0x8080800000000000ULL), 0x0000000080000001ULL, 0, 0, 0,
  PQ_IOTA(0x0008000000100000ULL), PQ_IOTA(0x8000000080008008ULL), 0x8000000080008008ULL, 0, 0, 0,
};
#undef PQ_IOTA
/* Also addressed directly by the mixed-round assembly. */
#define pq_rotations MLD_NAMESPACE(pq_shift_masks)
MLD_ALIGN const uint64_t pq_rotations[24] = {
  0x0605040302010007ULL, 0x0e0d0c0b0a09080fULL, 0x0605040302010007ULL, 0x0e0d0c0b0a09080fULL,
  0x0504030201000706ULL, 0x0d0c0b0a09080f0eULL, 0x0504030201000706ULL, 0x0d0c0b0a09080f0eULL,
  0x0403020100070605ULL, 0x0c0b0a09080f0e0dULL, 0x0403020100070605ULL, 0x0c0b0a09080f0e0dULL,
  0x0007060504030201ULL, 0x080f0e0d0c0b0a09ULL, 0x0007060504030201ULL, 0x080f0e0d0c0b0a09ULL,
  /* Unpack [A,B | B,C] into eight 24-bit values, then clear bit 23. */
  0xff050403ff020100ULL, 0xff0b0a09ff080706ULL,
  0xff090807ff060504ULL, 0xff0f0e0dff0c0b0aULL,
  0x007fffff007fffffULL, 0x007fffff007fffffULL,
  0x007fffff007fffffULL, 0x007fffff007fffffULL,
};

MLD_SYSV_ABI
void MLD_NAMESPACE(stream_avx2)(uint64_t *a, const uint64_t *rc,
    const uint64_t *masks, pq_matrix *matrix,
    const uint16_t *offsets, const uint8_t *block, unsigned count,
    uint64_t *x);

/* Each active matrix lane emits 56 candidates per tick.
 * Extract a hash or paused lane separately from the live state. */
static MLD_INLINE void pq_steps(pq_workspace *w, unsigned tick,
                                const uint8_t *block, unsigned count)
{
  MLD_NAMESPACE(stream_avx2)(w->lanes,pq_iota,pq_rotations,&w->matrix,
                              pq_dest[tick],block,count,NULL);
}

static MLD_INLINE void pq_step(pq_workspace *w, unsigned tick,
                               const uint8_t *block)
{
  pq_steps(w,tick,block,1);
}

static MLD_INLINE uint64_t pq_nonce(unsigned id)
{
  return (uint64_t)(id & 3) | ((uint64_t)(id >> 2) << 8) | 0x1f0000ULL;
}

/* The first three groups preserve lane zero. The last starts four streams. */
#define PQ_HEADER(n) (0x1f0000ULL | (((n) >> 2) << 8) | ((n) & 3))
#define PQ_THREE(n) {0, PQ_HEADER(n), PQ_HEADER((n)+1), PQ_HEADER((n)+2)}
MLD_ALIGN static const uint64_t pq_headers[4][4] = {
  PQ_THREE(0), PQ_THREE(3), PQ_THREE(7),
  {PQ_HEADER(13),PQ_HEADER(11),PQ_HEADER(12),PQ_HEADER(14)}
};
#undef PQ_THREE
#undef PQ_HEADER

MLD_SYSV_ABI void MLD_NAMESPACE(pq_group)(uint64_t *, const uint8_t *,
                                          const uint64_t *);

/* The next tick loads each row of four lanes as one vector. A word
 * store into a row would hold that load until the store reaches the
 * cache, so every change of lane zero rewrites whole rows. */
static MLD_INLINE void pq_lane0(uint64_t *s, unsigned k, uint64_t v)
{
  __m256i t;
  memcpy(&t,s+4*k,32);
  t = _mm256_blend_epi32(t,_mm256_castsi128_si256(
        _mm_cvtsi64_si128((long long)v)),3);
  memcpy(s+4*k,&t,32);
}

static MLD_INLINE void pq_row0(uint64_t *s, unsigned k, uint64_t v)
{
  __m256i t = _mm256_zextsi128_si256(_mm_cvtsi64_si128((long long)v));
  memcpy(s+4*k,&t,32);
}

static MLD_NOINLINE void pq_prepare(uint64_t *s, unsigned id,
                                    const uint8_t *pk)
{
  unsigned k;
  for (k = 0; k < 4; k++)
  {
    uint64_t v;
    memcpy(&v,pk+8*k,8);
    pq_lane0(s,k,v);
  }
  pq_lane0(s,4,pq_nonce(id));
  for (k = 5; k < 25; k++) pq_lane0(s,k,0);
  pq_lane0(s,20,1ULL << 63);
}

static MLD_NOINLINE void pq_extract(uint64_t *to, const uint64_t *from)
{
  to[0] = from[0];
  to[1] = from[4];
  to[2] = from[8];
  to[3] = from[12];
  to[4] = from[16];
  to[5] = from[20];
  to[6] = from[24];
  to[7] = from[28];
  to[8] = from[32];
  to[9] = from[36];
  to[10] = from[40];
  to[11] = from[44];
  to[12] = from[48];
  to[13] = from[52];
  to[14] = from[56];
  to[15] = from[60];
  to[16] = from[64];
  to[17] = from[68];
  to[18] = from[72];
  to[19] = from[76];
  to[20] = from[80];
  to[21] = from[84];
  to[22] = from[88];
  to[23] = from[92];
  to[24] = from[96];
}

/* Each mixed tick executes twelve rounds of a fifth permutation
 * (cardanobikes #164). The caller always sees the result in x[0..24].
 * The scalar half selects which 12 pairs of constants to read. */
static MLD_INLINE void pq_mixed(pq_workspace *w, unsigned tick,
    const uint8_t *block, unsigned count, uint64_t *x, unsigned half)
{
  MLD_NAMESPACE(stream_avx2)(w->lanes,pq_iota+144*half,pq_rotations,&w->matrix,
      pq_dest[tick],block,count,x);
}

/* Decode one scalar SHAKE128 block with the same masks as the
 * four-lane output stage. Each pair of loads spans exactly 24 bytes. */
static MLD_INLINE void pq_emit8(uint8_t *out, const uint8_t *p,
                                  __m256i shuffle, __m256i mask)
{
  __m128i lo,hi;
  __m256i y;
  memcpy(&lo,p,16);
  memcpy(&hi,p+8,16);
  y = _mm256_inserti128_si256(_mm256_castsi128_si256(lo),hi,1);
  y = _mm256_and_si256(_mm256_shuffle_epi8(y,shuffle),mask);
  memcpy(out,&y,32);
}

static MLD_NOINLINE void pq_emit(pq_slot *slot, unsigned block,
                                 const uint64_t *x)
{
  const uint8_t *p = (const uint8_t *)x;
  uint8_t *out = (uint8_t *)slot + 224*block;
  __m256i shuffle, mask;
  memcpy(&shuffle,pq_rotations+16,32);
  memcpy(&mask,pq_rotations+20,32);
  pq_emit8(out+0,p+0,shuffle,mask);
  pq_emit8(out+32,p+24,shuffle,mask);
  pq_emit8(out+64,p+48,shuffle,mask);
  pq_emit8(out+96,p+72,shuffle,mask);
  pq_emit8(out+128,p+96,shuffle,mask);
  pq_emit8(out+160,p+120,shuffle,mask);
  pq_emit8(out+192,p+144,shuffle,mask);
}

static MLD_INLINE void pq_begin5(uint64_t *x, unsigned id,const uint8_t *pk)
{
  memcpy(x,pk,32);
  x[4] = pq_nonce(id);
  memset(x+5,0,160);
  x[20] = 1ULL << 63;
}

/* Whole rows, so that the tick that follows can load them at once. */
static MLD_INLINE void pq_clear(uint64_t *s, unsigned rows)
{
  const __m256i zero = _mm256_setzero_si256();
  unsigned k;
  for (k = 0; k < rows; k++) memcpy(s+4*k,&zero,32);
}

static MLD_NOINLINE void pq_run(pq_workspace *w, const uint8_t *pk,
                               const uint8_t *msg, size_t msglen,
                               const uint8_t *sig)
{
  uint64_t *s = w->lanes, *t = w->matrix.tape;
  MLD_ALIGN uint64_t x[50];
  MLD_ALIGN uint64_t y[50], paused[50];
  unsigned k, positive;
  pq_clear(s,25);
  memcpy(x,sig,32);
  memset(x+4,0,168);
  x[4] = 31;
  x[16] = 1ULL << 63;
  MLD_NAMESPACE(pq_group)(s,pk,pq_headers[0]);
  pq_mixed(w,0,pk,2,x,0);
  positive = pq_ball(w,x);
  pq_begin5(x,6,pk);
  pq_mixed(w,2,pk+272,2,x,0);
  pq_emit(w->matrix.slot+6,0,x);
  pq_counts(w,positive);
  pq_mixed(w,4,pk+544,1,x,0);
  MLD_NAMESPACE(pq_group)(s,pk,pq_headers[1]);
  /* A7 begins at tick 10. Until then its 1120-byte slot holds
   * five SHAKE256 blocks and two intervening A6 rates. The fifth
   * block contains the final 88 key bytes and SHAKE padding. */
  {
    uint8_t *last = (uint8_t *)&w->matrix.slot[7];
    memcpy(last,pk+680,632);
    memset(last+632,0,48);
    last[632] = 31;
    last[679] = 128;
    pq_mixed(w,5,last,5,x,1);
    pq_emit(w->matrix.slot+6,1,(const uint64_t *)(last+680));
    pq_emit(w->matrix.slot+6,2,(const uint64_t *)(last+848));
  }
  pq_emit(w->matrix.slot+6,3,x);
  pq_row(w,0,pk);
  MLD_NAMESPACE(pq_group)(s,pk,pq_headers[2]);
  /* pq_group cleared lanes 1..3 of rows 8..24, except the final
   * bit in row 20. Store those rows whole with the rest of mu's
   * input: two zero bytes, the message, 0x1f and the final bit. */
  if (msglen <= PQ_MU_FITS)
  {
    const __m256i last = _mm256_set_epi64x((long long)(1ULL << 63),
        (long long)(1ULL << 63),(long long)(1ULL << 63),0);
    uint64_t m[9];
    pq_mu_short(m,msg,msglen);
    for (k = 0; k < 9; k++) pq_row0(s,8+k,m[k]);
    for (k = 17; k < 25; k++) pq_row0(s,k,0);
    memcpy(s+80,&last,32);
  }
  else
  {
    /* A longer message: absorb it beside the four lanes, then put its
     * state in lane zero. pq_lane0 keeps the other three lanes. y is
     * not in use yet. */
    for (k = 0; k < 8; k++) y[k] = s[4*k];
    pq_mu_long(y,msg,msglen);
    for (k = 0; k < 25; k++) pq_lane0(s,k,y[k]);
  }
  pq_mixed(w,10,NULL,1,x,0);
  for (k = 0; k < 8; k++) memcpy(w->hash+8*k,s+4*k,8);
  pq_prepare(s,10,pk);
  pq_mixed(w,11,NULL,1,x,1);
  pq_emit(w->matrix.slot+6,4,x);
  pq_begin5(x,15,pk);
  pq_mixed(w,12,NULL,2,x,0);
  pq_step(w,14,NULL);
  pq_row(w,1,pk);
  pq_emit(w->matrix.slot+7,0,x);
  /* Finish A10 in the scalar path so all vector lanes can
   * start with the same rho and padding at tick 15. */
  pq_extract(y,s);
  for (k = 0; k < 4; k++)
  {
    uint64_t v;
    __m256i seed;
    memcpy(&v,pk+8*k,8);
    seed = _mm256_set1_epi64x((int64_t)v);
    memcpy(s+4*k,&seed,32);
  }
  memcpy(s+16,pq_headers[3],32);
  pq_clear(s+20,20);
  {
    const __m256i last = _mm256_set1_epi64x((long long)(1ULL << 63));
    memcpy(s+80,&last,32);
  }
  pq_mixed(w,15,NULL,2,y,0);
  pq_emit(w->matrix.slot+2,4,y);
  pq_step(w,17,NULL);
  /* Save A13 and A14 together. Resume A15 for its four
   * remaining blocks and absorb the first two digest blocks. */
  for (k = 0; k < 25; k++)
  {
    __m256i t, v;
    __m128i keep;
    memcpy(&t,s+4*k,32);
    keep = _mm256_castsi256_si128(_mm256_permute4x64_epi64(t,0x0c));
    memcpy(paused+2*k,&keep,16);
    v = _mm256_set1_epi64x((long long)x[k]);
    t = _mm256_blend_epi32(t,v,0xc0);
    t = _mm256_blend_epi32(t,_mm256_setzero_si256(),0x03);
    memcpy(s+4*k,&t,32);
  }
  pq_steps(w,18,w->hash,2);
  pq_row(w,2,pk);
  for (k = 0; k < 25; k++)
  {
    __m256i t, v;
    __m128i keep;
    memcpy(&t,s+4*k,32);
    memcpy(&keep,paused+2*k,16);
    v = _mm256_permute4x64_epi64(_mm256_castsi128_si256(keep),0x10);
    t = _mm256_blend_epi32(t,v,0x3c);
    memcpy(s+4*k,&t,32);
  }
  pq_steps(w,20,w->hash+272,2);
  pq_extract(t,s);
  pq_row(w,3,pk);
}
#undef pq_rotations
