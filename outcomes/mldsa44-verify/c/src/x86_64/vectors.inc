/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* Decode two groups of eight 18-bit fields from exactly 36 bytes.
 * Loads [0,31] and [4,35] cover groups 0,2 and 1,3 respectively.
 * Accumulate the absolute maxima before restoring coefficient order. */
static MLD_INLINE void pq_z16(int32_t *out, const uint8_t *sig,
                               __m256i *lo, __m256i *hi)
{
  const __m256i m0 = _mm256_setr_epi8(
    0,1,2,-1,2,3,4,-1,4,5,6,-1,6,7,8,-1,
    2,3,4,-1,4,5,6,-1,6,7,8,-1,8,9,10,-1);
  const __m256i m1 = _mm256_setr_epi8(
    5,6,7,-1,7,8,9,-1,9,10,11,-1,11,12,13,-1,
    7,8,9,-1,9,10,11,-1,11,12,13,-1,13,14,15,-1);
  const __m256i shift = _mm256_setr_epi32(0,2,4,6,0,2,4,6);
  const __m256i field = _mm256_set1_epi32(262143);
  const __m256i offset = _mm256_set1_epi32(131072);
  __m256i a,b,x,y;
  memcpy(&a,sig,32);
  memcpy(&b,sig+4,32);
  a = _mm256_srlv_epi32(_mm256_shuffle_epi8(a,m0),shift);
  b = _mm256_srlv_epi32(_mm256_shuffle_epi8(b,m1),shift);
  a = _mm256_sub_epi32(offset,_mm256_and_si256(a,field));
  b = _mm256_sub_epi32(offset,_mm256_and_si256(b,field));
  *lo = _mm256_max_epi32(*lo,_mm256_abs_epi32(a));
  *hi = _mm256_max_epi32(*hi,_mm256_abs_epi32(b));
  x = _mm256_permute2x128_si256(a,b,0x20);
  y = _mm256_permute2x128_si256(a,b,0x31);
  memcpy(out,&x,32);
  memcpy(out+8,&y,32);
}

static MLD_INLINE uint32_t pq_unpack(mld_polyvecl *z, const uint8_t *sig)
{
  __m256i lo = _mm256_setzero_si256(), hi = lo, bad;
  unsigned i,j;
  for (i = 0; i < 4; i++)
  {
    for (j = 0; j < 256; j += 64, sig += 144)
    {
      int32_t *out = z->vec[i].coeffs+j;
      pq_z16(out,    sig,     &lo,&hi);
      pq_z16(out+16, sig+36,  &lo,&hi);
      pq_z16(out+32, sig+72,  &lo,&hi);
      pq_z16(out+48, sig+108, &lo,&hi);
    }
  }
  bad = _mm256_cmpgt_epi32(_mm256_max_epi32(lo,hi),
          _mm256_set1_epi32(MLDSA_GAMMA1-MLDSA_BETA-1));
  return (uint32_t)!_mm256_testz_si256(bad,bad);
}

/* Decode 32 ten-bit fields from exactly 40 bytes. The two 32-byte
 * loads cover [0,31] and [8,39]. Their 128-bit halves contain groups
 * 0,2 and 1,3 respectively. Multiplication places the desired ten bits
 * at bits 6..15 modulo 2^16. Then restore consecutive group order.
 * The logical window is 32 chunks of 16 words: sixteen complemented,
 * then sixteen plain. Chunk j is stored twice, at 64*j and at 64*j-32,
 * so that 64-byte line j holds chunks j and j+1. A 32-byte read that
 * starts r < 32 bytes into chunk j is then the read at 64*j+r, inside
 * one line. The copy of chunk 0 before the first line is never read. */
static MLD_INLINE void pq_t1(uint8_t *window, const uint8_t *p)
{
  const __m256i even = _mm256_setr_epi8(
    0,1,1,2,2,3,3,4,5,6,6,7,7,8,8,9,
    4,5,5,6,6,7,7,8,9,10,10,11,11,12,12,13);
  const __m256i odd = _mm256_setr_epi8(
    2,3,3,4,4,5,5,6,7,8,8,9,9,10,10,11,
    6,7,7,8,8,9,9,10,11,12,12,13,13,14,14,15);
  const __m256i mul = _mm256_set1_epi64x(0x0001000400100040LL);
  __m256i x,y,t0,t1,c0,c1;
  memcpy(&x, p, 32);
  memcpy(&y, p+8, 32);
  x = _mm256_shuffle_epi8(x, even);
  y = _mm256_shuffle_epi8(y, odd);
  x = _mm256_srli_epi16(_mm256_mullo_epi16(x,mul),6);
  y = _mm256_srli_epi16(_mm256_mullo_epi16(y,mul),6);
  t0 = _mm256_permute2x128_si256(x,y,0x20);
  t1 = _mm256_permute2x128_si256(x,y,0x31);
  c0 = _mm256_xor_si256(t0, _mm256_set1_epi16(1023));
  c1 = _mm256_xor_si256(t1, _mm256_set1_epi16(1023));
  memcpy(window-32, &c0, 32);
  memcpy(window, &c0, 32);
  memcpy(window+32, &c1, 32);
  memcpy(window+64, &c1, 32);
  memcpy(window+992, &t0, 32);
  memcpy(window+1024, &t0, 32);
  memcpy(window+1056, &t1, 32);
  memcpy(window+1088, &t1, 32);
}

/* See pq_ball for the complemented product identity. The corrected
 * product is below 2^29, and even with 4.505q of inverse output the
 * addition fits within the domain used by pq_units below. */
MLD_SYSV_ABI
void MLD_NAMESPACE(pq_sparse)(int32_t *, const uint8_t *, const uint16_t *,
                              const uint32_t *, const uint8_t *);

static MLD_INLINE void pq_window(const uint8_t *pk, uint8_t *window)
{
  /* After the dot product, the second and third slots are dead.
   * Reuse their object representation for the doubled window: one
   * spare chunk, then 63 chunks in 2016 bytes, ending 960 bytes
   * into the third polynomial. The first line is 64-byte aligned.
   * Only byte copies and the assembly routine access this data. */
  unsigned i;
  for (i = 0; i < 8; i++) pq_t1(window+64+128*i, pk+40*i);
}

static MLD_INLINE void pq_subtract(mld_poly *a, pq_workspace *w,
                                   const uint8_t *window)
{
  MLD_NAMESPACE(pq_sparse)(a->coeffs,window+64,w->off,w->mask,w->neg);
}

/* For |x| < 2^29 subtract q*round(x / 2^23) to get a residual
 * r of magnitude <= 2^22 + 64*8191. Set y = r + (q-1) + (r<0).
 * This gives the canonical residue for negative r, and adds exactly
 * 88*95232 to the canonical residue otherwise. Use the zero-based
 * interval index k=floor((y-1)/95232), one less than ceil(y/95232).
 * It lies in [37,137], so it fits in an unsigned byte.
 * Divide u=(y-1)>>10 by 93 exactly via (u*22551)>>21.
 * 22551*93 - 2^21 = 91 and u < 13000, so the error is < 1/93. */
static MLD_INLINE __m256i pq_units(const int32_t *p)
{
  __m256i x, t;
  /* Let u=x+2^22, t=floor(u/2^23). Since q=2^23-8191,
   * x-t*q = (u mod 2^23) + 8191*t - 2^22. The low word of
   * t is signed, |t| <= 64. The high word is multiplied by zero. */
  memcpy(&x, p, 32);
  /* The inverse table already added the bias to every word. */
  t = _mm256_srai_epi32(x,23);
  t = _mm256_madd_epi16(t,_mm256_set1_epi32(8191));
  x = _mm256_and_si256(x,_mm256_set1_epi32((1<<23)-1));
  x = _mm256_add_epi32(x,t);
  /* x now represents r+2^22. Defer the subtraction to
   * the final bias and subtract the negative comparison mask. */
  t = _mm256_cmpgt_epi32(_mm256_set1_epi32(1<<22),x);
  x = _mm256_sub_epi32(x,t);
  return _mm256_srli_epi32(_mm256_add_epi32(x, _mm256_set1_epi32(MLDSA_Q-2-(1<<22))), 10);
}

static MLD_INLINE __m256i pq_intervals(const int32_t *p)
{
  __m256i u = _mm256_packs_epi32(pq_units(p),pq_units(p+8));
  return _mm256_srli_epi16(_mm256_mulhi_epu16(u,_mm256_set1_epi16(22551)),5);
}

static MLD_INLINE __m256i pq_digits(const int32_t *p, const uint8_t *h)
{
  __m256i b,k,d;
  memcpy(&b,h,32);
  /* The two packs produce groups of four in order 0,2,4,6,1,3,5,7. */
  k = _mm256_packus_epi16(pq_intervals(p),pq_intervals(p+16));
  k = _mm256_permutevar8x32_epi32(k,_mm256_setr_epi32(0,4,1,5,2,6,3,7));
  /* PAVGB rounds up. With b=0 we get ceil(k/2). With b=1 it
   * increments this for even k, while the AND subtracts one for
   * odd k. Since 0 <= d < 88, one unsigned min reduces mod 44. */
  d = _mm256_sub_epi8(_mm256_avg_epu8(k,b),_mm256_and_si256(k,b));
  return _mm256_min_epu8(d,_mm256_sub_epi8(d,_mm256_set1_epi8(44)));
}

/* Pair radix-64 digits, then pair radix-4096 digits. The high byte
 * of each result is zero. Compress four words to 12 bytes per half. */
static MLD_INLINE void pq_pack(uint8_t *out, const mld_poly *a, const uint8_t *h)
{
  const __m256i r64 = _mm256_set1_epi16(1 + (64 << 8));
  const __m256i r4096 = _mm256_set1_epi32(1 + (4096 << 16));
  const __m256i mask = _mm256_setr_epi8(
    0,1,2,4,5,6,8,9,10,12,13,14,-1,-1,-1,-1,
    0,1,2,4,5,6,8,9,10,12,13,14,-1,-1,-1,-1);
  unsigned i;
  for (i = 0; i < 256; i += 32, out += 24)
  {
    __m256i t = _mm256_maddubs_epi16(pq_digits(a->coeffs+i,h+i),r64);
    __m256i v = _mm256_madd_epi16(t,r4096);
    __m128i lo,hi;
    v = _mm256_shuffle_epi8(v,mask);
    v = _mm256_permutevar8x32_epi32(v,_mm256_setr_epi32(0,1,2,4,5,6,3,7));
    lo = _mm256_castsi256_si128(v);
    hi = _mm256_extracti128_si256(v,1);
    memcpy(out, &lo, 16);
    memcpy(out+16, &hi, 8);
  }
}

/* Only the fixed 32-byte digest uses the shortened output path.
 * Rejection sampling can request more output and keeps all 25 words. */
#define pq_single mld_keccakf1600_permute
MLD_SYSV_ABI void MLD_NAMESPACE(pq_keccak)(uint64_t *, const uint64_t *,
                                          const uint8_t *);
static MLD_INLINE void pq_last(uint64_t *state, const uint8_t *input)
{
  MLD_NAMESPACE(pq_keccak)(state, mld_KeccakF_RoundConstants, input);
}
