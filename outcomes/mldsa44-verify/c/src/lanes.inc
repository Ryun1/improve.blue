/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
#if defined(PQV_NATIVE_X86_64)
/* Matrix decoding from lisicky-shift (#169). */
/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
static MLD_INLINE void pq_absorb(uint64_t *s, const uint8_t *in)
{
  unsigned i;
  for (i = 0; i < 16; i += 4)
  {
    __m256i a,b;
    memcpy(&a,s+i,32);
    memcpy(&b,in+8*i,32);
    a = _mm256_xor_si256(a,b);
    memcpy(s+i,&a,32);
  }
  {
    uint64_t v;
    memcpy(&v,in+128,8);
    s[16] ^= v;
  }
}

/* Continue an incomplete group in order, reading exactly three bytes
 * per candidate. Both SHAKE128 and the initial tail end on triples. */
static MLD_INLINE unsigned pq_tail(int32_t *a, unsigned n, const uint8_t *p,
                                  unsigned bytes)
{
  unsigned i;
  for (i = 0; i < bytes && n < 256; i += 3)
  {
    int32_t x = p[i] + 256*p[i+1] + 65536*(p[i+2] & 127);
    a[n] = x;
    n += pq_sample_bit(x < MLDSA_Q);
  }
  return n;
}

/* Keep the eight column maxima for a contiguous group. */
static MLD_INLINE __m256i pq_maximum(const int32_t *p)
{
  __m256i v0;
  memcpy(&v0,p+0,32);
  { __m256i t; memcpy(&t,p+8,32); v0 = _mm256_max_epi32(v0,t); }
  { __m256i t; memcpy(&t,p+16,32); v0 = _mm256_max_epi32(v0,t); }
  { __m256i t; memcpy(&t,p+24,32); v0 = _mm256_max_epi32(v0,t); }
  { __m256i t; memcpy(&t,p+32,32); v0 = _mm256_max_epi32(v0,t); }
  { __m256i t; memcpy(&t,p+40,32); v0 = _mm256_max_epi32(v0,t); }
  { __m256i t; memcpy(&t,p+48,32); v0 = _mm256_max_epi32(v0,t); }
  { __m256i t; memcpy(&t,p+56,32); v0 = _mm256_max_epi32(v0,t); }
  return v0;
}

/* Each byte records whether any candidate in the corresponding
 * vector position has been rejected. AVX2 packs within each
 * 128-bit half. Bits 4*j..4*j+3 and 16+4*j..19+4*j describe
 * group j. All inputs are among the first 256 candidates. */
static MLD_INLINE unsigned pq_rejections(const int32_t *p)
{
  const __m256i q = _mm256_set1_epi32(MLDSA_Q-1);
  __m256i v0 = _mm256_cmpgt_epi32(pq_maximum(p),q);
  __m256i v1 = _mm256_cmpgt_epi32(pq_maximum(p+64),q);
  __m256i v2 = _mm256_cmpgt_epi32(pq_maximum(p+128),q);
  __m256i v3 = _mm256_cmpgt_epi32(pq_maximum(p+192),q);
  __m256i a = _mm256_packs_epi32(v0,v1);
  __m256i b = _mm256_packs_epi32(v2,v3);
  return (unsigned)_mm256_movemask_epi8(_mm256_packs_epi16(a,b));
}

/* Exemption 3: the mask contains only ExpandA rejection bits.
 * Each store ends before the next unread vector. */
static MLD_NOINLINE void pq_fix(pq_slot *slot, uint64_t bits,
                                const uint8_t *pk, unsigned id)
{
  /* The caller checks bits != 0. Exemption 3 allows the offset
   * of the first group with a rejection, then one test per group. */
  unsigned start = (unsigned)__builtin_ctzll(bits)/4*64;
  MLD_CT_TESTING_DECLASSIFY(&start,sizeof(start));
  unsigned i, n = start;
  bits >>= 4*(start/64);
  int32_t *a = slot->a.coeffs;
  for (i = start; i < 256; i += 64)
  {
    if (pq_sample_bit((bits & 15u) != 0))
    {
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+0,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+8,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+16,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+24,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+32,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+40,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+48,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
      {
        __m256i x, good;
        unsigned mask;
        memcpy(&x,a+i+56,32);
        good = _mm256_cmpgt_epi32(_mm256_set1_epi32(MLDSA_Q),x);
        mask = (unsigned)_mm256_movemask_ps(_mm256_castsi256_ps(good));
        MLD_CT_TESTING_DECLASSIFY(&mask,sizeof(mask));
        {
          __m128i pick = _mm_setzero_si128();
          memcpy(&pick,mld_rej_uniform_table[mask],8);
          x = _mm256_permutevar8x32_epi32(x,_mm256_cvtepu8_epi32(pick));
        }
        memcpy(a+n,&x,32);
        n += (unsigned)__builtin_popcount(mask);
      }
    }
    else
    {
      { __m256i v; memcpy(&v,a+i+0,32); memcpy(a+n+0,&v,32); }
      { __m256i v; memcpy(&v,a+i+8,32); memcpy(a+n+8,&v,32); }
      { __m256i v; memcpy(&v,a+i+16,32); memcpy(a+n+16,&v,32); }
      { __m256i v; memcpy(&v,a+i+24,32); memcpy(a+n+24,&v,32); }
      { __m256i v; memcpy(&v,a+i+32,32); memcpy(a+n+32,&v,32); }
      { __m256i v; memcpy(&v,a+i+40,32); memcpy(a+n+40,&v,32); }
      { __m256i v; memcpy(&v,a+i+48,32); memcpy(a+n+48,&v,32); }
      { __m256i v; memcpy(&v,a+i+56,32); memcpy(a+n+56,&v,32); }
      n += 64;
    }
    bits >>= 4;
  }
  for (i = 0; i < 24 && n < 256; i++)
  {
    int32_t v = slot->tail[i];
    a[n] = v;
    n += pq_sample_bit(v < MLDSA_Q);
  }
  if (n < 256)
  {
    /* The interleaved state has already advanced. Recreate this
     * stream from rho and the little-endian nonce, then resume at
     * block six, even when several more blocks are needed. */
    uint64_t s[25] = {0};
    memcpy(s,pk,32);
    s[4] = (id&3) + ((id>>2)<<8) + 0x1f0000u;
    s[20] = 1ULL << 63;
    for (i = 0; i < 5; i++) pq_single(s);
    while (n < 256)
    {
      pq_single(s);
      n = pq_tail(a,n,(const uint8_t *)s,168);
    }
  }
}

static MLD_INLINE void pq_collect(pq_slot *row, const uint8_t *pk, unsigned i)
{
  uint64_t pending = 0;
  unsigned j;
  /* Finish all four independent scans before repairing a row.
   * Each 16-bit field contains four nibbles, one per group. */
  for (j = 0; j < 4; j++)
  {
    unsigned bits = pq_rejections(row[j].a.coeffs);
    pending |= (uint64_t)((bits | (bits >> 16)) & 65535u) << (16*j);
  }
  /* Exemption 3. Only ExpandA rejection tests determine which
   * polynomial needs repair. Clear its entire field after use. */
  while (pq_sample_bit(pending != 0))
  {
    unsigned index = (unsigned)__builtin_ctzll(pending) >> 4;
    MLD_CT_TESTING_DECLASSIFY(&index,sizeof(index));
    pq_fix(row+index,(pending >> (16*index)) & 65535u,pk,4*i+index);
    pending &= ~((uint64_t)65535 << (16*index));
  }
}

/* Reverse placement and complemented windows follow #102 and #112.
 * Negative signs exchange t and 1023-t. This is equivalent
 * to negation after scaling by 8192 and adding one per complemented
 * term, since 1023 * 8192 = q-1. The sum fits in 16 unsigned bits. */
static MLD_NOINLINE unsigned pq_ball(pq_workspace *w, uint64_t *s)
{
  /* Flip all 39 signs, then ADD the complemented product. For
   * 0<=v<=1023 and b in {0,1}, the pair v*8192+b and
   * (1023-v)*8192+(1-b) sums to q. Thus the new result differs by
   * exactly 39*q and still has magnitude < 2^29. */
  const uint64_t signs = ~s[0] & 0x7fffffffffULL;
  uint8_t draws[39+31];
  uint8_t dest[256];
  unsigned k, p = 8;
  const unsigned positive = 39 - (unsigned)__builtin_popcountll(signs);
  /* Each byte position i before the first rejection has limit
   * 217+k+i. Test 32 in parallel. Use the first failing bit only,
   * then restart at the next byte with the corrected limit.
   * Scratch space permits a full store even at k=38. Bytes past
   * the rate, or past the final accepted draw, never enter a test. */
  k = 0;
  while (k < 39)
  {
    const __m256i limits = _mm256_setr_epi8(
        89,90,91,92,93,94,95,96,97,98,99,100,101,102,103,104,
        105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,120);
    __m256i x, cmp;
    uint64_t failures;
    unsigned n = 39-k, used;
    if (p == 136)
    {
      pq_single(s);
      p = 0;
    }
    if (n > 32) n = 32;
    if (n > 136-p) n = 136-p;
    /* p <= 135, so all 32 bytes are within the 200-byte state.
     * XOR with 128 maps unsigned order to signed order. Lanes
     * outside the first n are ignored by the sentinel. */
    memcpy(&x,(const uint8_t *)s+p,32);
    memcpy(draws+k,&x,32);
    cmp = _mm256_cmpgt_epi8(_mm256_xor_si256(x,_mm256_set1_epi8(-128)),
                           _mm256_add_epi8(limits,_mm256_set1_epi8((char)k)));
    failures = (uint32_t)_mm256_movemask_epi8(cmp);
    failures |= 1ULL<<n;
    used = (unsigned)__builtin_ctzll(failures);
    /* Exemption 3: the accepted prefix length determines the next
     * position draw. A rejection consumes one extra byte. */
    MLD_CT_TESTING_DECLASSIFY(&used,sizeof(used));
    k += used;
    p += used + (used < n);
  }
  /* Exemption 3: only the 39 accepted positions index dest.
   * Neither the signs nor the speculative tail are declassified. */
  MLD_CT_TESTING_DECLASSIFY(draws,39);
  /* Reversing the moves gives the final destination of each sign.
   * For output n a positive term wraps negatively before its position,
   * and a negative term afterwards. Start with the positive count. */
  {
    __m256i ids = _mm256_setr_epi8(
        0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,
        16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31);
    for (k = 0; k < 256; k += 32)
    {
      memcpy(dest+k,&ids,32);
      ids = _mm256_add_epi8(ids,_mm256_set1_epi8(32));
    }
  }
  memset(w->neg + sizeof(w->neg) - 256, 1, 256);
  /* Walk sign bits with a constant shift. The placement depends
   * only on the accepted positions. */
  {
    uint64_t msb = signs << 25;
    for (k = 39; k-- > 0;)
    {
      unsigned from = draws[k], to = dest[from];
      dest[from] = dest[217+k];
      /* The window offset is derived from this position below. */
      w->off[k] = (uint16_t)to;
      w->neg[256+to] = (uint8_t)((msb >> 62) & 2);
      msb <<= 1;
    }
  }
  /* Make the sign masks in five groups of eight. Each dword holds
   * the 10-bit mask in both words. Entry 39 is never read. */
  {
    const __m256i bit = _mm256_setr_epi32(1,2,4,8,16,32,64,128);
    for (k = 0; k < 40; k += 8)
    {
      __m256i x = _mm256_set1_epi32((int32_t)(uint32_t)(signs >> k));
      x = _mm256_cmpeq_epi32(_mm256_and_si256(x,bit),bit);
      x = _mm256_srli_epi16(x,6);
      memcpy(w->mask+k,&x,32);
    }
  }
  return positive;
}

/* The remaining passes read the sign bytes and positions stored
 * above as whole vectors. The caller runs them after the next
 * ticks, when those narrow stores have reached the cache. */
static MLD_NOINLINE void pq_counts(pq_workspace *w, unsigned positive)
{
  unsigned k;
  /* Each 128-bit half starts with sixteen changes in {-1,0,1}.
   * Scan both halves locally, then add the low total to the high
   * half. Counts are in [0,39], with byte arithmetic modulo 256. */
  {
    __m256i count = _mm256_set1_epi8((char)positive);
    for (k = 0; k < 256; k += 32)
    {
      __m256i d, totals;
      memcpy(&d,w->neg+256+k,32);
      d = _mm256_sub_epi8(d,_mm256_set1_epi8(1));
      d = _mm256_add_epi8(d,_mm256_slli_si256(d,1));
      d = _mm256_add_epi8(d,_mm256_slli_si256(d,2));
      d = _mm256_add_epi8(d,_mm256_slli_si256(d,4));
      d = _mm256_add_epi8(d,_mm256_slli_si256(d,8));
      totals = _mm256_shuffle_epi8(d,_mm256_set1_epi8(15));
      d = _mm256_add_epi8(d,_mm256_permute2x128_si256(totals,totals,8));
      d = _mm256_add_epi8(d,count);
      /* Expand bytes from the upper half in place. After k+32
       * inputs, 2*(k+32) <= 256+k+32 leaves unread bytes intact.
       * Arrange each group of 16 as 0..3,8..11,4..7,12..15 for
       * lane-local unpacks. The counts (0..39) fit after scaling. */
      {
        __m256i v = _mm256_permutevar8x32_epi32(d,
                         _mm256_setr_epi32(0,2,1,3,4,6,5,7));
        __m256i lo = _mm256_cvtepu8_epi16(_mm256_castsi256_si128(v));
        __m256i hi = _mm256_cvtepu8_epi16(_mm256_extracti128_si256(v,1));
        lo = _mm256_slli_epi16(lo,3);
        hi = _mm256_slli_epi16(hi,3);
        memcpy(w->neg+2*k,&lo,32);
        memcpy(w->neg+2*k+32,&hi,32);
      }
      count = _mm256_shuffle_epi8(_mm256_permute4x64_epi64(d,255),
                                   _mm256_set1_epi8(7));
    }
  }
  /* A term at position p starts at logical byte t = 512-2p of the
   * window, which is byte 64*j+r of its doubled lines for t = 32*j+r.
   * Biased by 256 for pq_sparse this is 1280 - 2p - roundup32(2p).
   * Read all 39 positions before the overlapping stores. */
  {
    const __m256i c31 = _mm256_set1_epi16(31);
    const __m256i top = _mm256_set1_epi16(1280);
    __m256i g0, g1, g2;
    memcpy(&g0,w->off,32);
    memcpy(&g1,w->off+16,32);
    memcpy(&g2,w->off+23,32);
    g0 = _mm256_add_epi16(g0,g0);
    g1 = _mm256_add_epi16(g1,g1);
    g2 = _mm256_add_epi16(g2,g2);
    g0 = _mm256_sub_epi16(_mm256_sub_epi16(top,g0),
           _mm256_andnot_si256(c31,_mm256_add_epi16(g0,c31)));
    g1 = _mm256_sub_epi16(_mm256_sub_epi16(top,g1),
           _mm256_andnot_si256(c31,_mm256_add_epi16(g1,c31)));
    g2 = _mm256_sub_epi16(_mm256_sub_epi16(top,g2),
           _mm256_andnot_si256(c31,_mm256_add_epi16(g2,c31)));
    memcpy(w->off,&g0,32);
    memcpy(w->off+16,&g1,32);
    memcpy(w->off+23,&g2,32);
  }
}

static MLD_INLINE uint8_t *pq_hint_row(pq_workspace *w, unsigned i)
{
  return w->hash + 64 + 256*i;
}

/* FIPS 204 HintBitUnpack, retaining one byte per coefficient.
 * Slot j of the 80 belongs to row r(j), the number of the four end
 * bytes that are <= j, and r(j) = 4 marks padding. The encoding is
 * valid when the ends are ordered and at most 80, every padding slot
 * is zero, and each slot exceeds its predecessor unless it starts a
 * row or is padding. Slot j then sets byte 256*r(j)+y[j]: a padding
 * slot of a valid encoding sets the spare byte after the fourth row. */
#define PQ_HINT_SCAN(V,W,T,y,n,j,lo,hi) do { \
    const T one = V##_set1_epi8(1), zero = V##_setzero_##W(); \
    const T j1 = V##_add_epi8(j,one); \
    const T g0 = V##_cmpeq_epi8(V##_max_epu8(j,V##_set1_epi8((char)h[80])),j); \
    const T g1 = V##_cmpeq_epi8(V##_max_epu8(j,V##_set1_epi8((char)h[81])),j); \
    const T g2 = V##_cmpeq_epi8(V##_max_epu8(j,V##_set1_epi8((char)h[82])),j); \
    const T g3 = V##_cmpeq_epi8(V##_max_epu8(j,V##_set1_epi8((char)h[83])),j); \
    const T r = V##_sub_epi8(zero,V##_add_epi8(V##_add_epi8(g0,g1), \
                                                V##_add_epi8(g2,g3))); \
    T skip = V##_or_##W( \
        V##_or_##W(V##_cmpeq_epi8(j1,V##_set1_epi8((char)h[80])), \
                   V##_cmpeq_epi8(j1,V##_set1_epi8((char)h[81]))), \
        V##_or_##W(V##_cmpeq_epi8(j1,V##_set1_epi8((char)h[82])), \
                   V##_cmpeq_epi8(j1,V##_set1_epi8((char)h[83])))); \
    T fail = V##_andnot_##W(V##_or_##W(skip,g3), \
                            V##_cmpeq_epi8(V##_max_epu8(y,n),y)); \
    fail = V##_or_##W(fail,V##_andnot_##W(V##_cmpeq_epi8(y,zero),g3)); \
    bad |= (uint32_t)V##_movemask_epi8(fail); \
    lo = V##_unpacklo_epi8(y,r); \
    hi = V##_unpackhi_epi8(y,r); \
  } while (0)
static MLD_INLINE int pq_hints(pq_workspace *w, const uint8_t *h)
{
  MLD_ALIGN uint16_t at[80];
  uint8_t *rows = pq_hint_row(w,0);
  uint32_t bad;
  unsigned i;
  /* Exemptions 2 and 3. Check endpoints, strict order and padding,
   * and write at the encoded positions only after all checks. */
  MLD_CT_TESTING_DECLASSIFY(h, 84);
  bad = (uint32_t)((h[80] > h[81]) | (h[81] > h[82]) | (h[82] > h[83]) |
                   (h[83] > 80));
  {
    /* Slots 0..31 and 32..63 with their successors. */
    __m256i j = _mm256_setr_epi8(
        0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,
        16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31);
    for (i = 0; i < 64; i += 32)
    {
      __m256i y, n, lo, hi;
      memcpy(&y,h+i,32);
      memcpy(&n,h+i+1,32);
      PQ_HINT_SCAN(_mm256,si256,__m256i,y,n,j,lo,hi);
      memcpy(at+i,&lo,32);
      memcpy(at+i+16,&hi,32);
      j = _mm256_add_epi8(j,_mm256_set1_epi8(32));
    }
  }
  {
    /* Slots 64..79. The successor of slot 79 is the first end byte:
     * slot 80 is padding or equals the last end, so it is skipped. */
    const __m128i j = _mm_setr_epi8(
        64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79);
    __m128i y, n, lo, hi;
    memcpy(&y,h+64,16);
    memcpy(&n,h+65,16);
    PQ_HINT_SCAN(_mm,si128,__m128i,y,n,j,lo,hi);
    memcpy(at+64,&lo,16);
    memcpy(at+72,&hi,16);
  }
  if (bad) return 0;
  {
    const __m256i zero = _mm256_setzero_si256();
    for (i = 0; i < 4*256; i += 32) memcpy(rows+i,&zero,32);
  }
  for (i = 0; i < 80; i += 8)
  {
    rows[at[i]] = 1;
    rows[at[i+1]] = 1;
    rows[at[i+2]] = 1;
    rows[at[i+3]] = 1;
    rows[at[i+4]] = 1;
    rows[at[i+5]] = 1;
    rows[at[i+6]] = 1;
    rows[at[i+7]] = 1;
  }
  return 1;
}
#undef PQ_HINT_SCAN

static MLD_NOINLINE void pq_row(pq_workspace *w, unsigned i, const uint8_t *pk)
{
  /* The fused inverse reads all four columns for each 64-coefficient
   * tile before overwriting that tile in slot 0. */
  pq_slot *row = w->matrix.slot + 4*(i&1);
  mld_poly *a = &row[0].a;
  pq_collect(row,pk,i);
  MLD_NAMESPACE(pq_inverse)(row, pq_inverse_roots, &w->z);
  /* The dot product has consumed the other slots. Write the window
   * now: the last two layers give its stores time to reach the cache
   * before pq_sparse reads across them. */
  pq_window(pk + 32 + 320*i, (uint8_t *)(row+1));
  MLD_NAMESPACE(pq_wide)(row, pq_inverse_roots);
  pq_subtract(a, w, (const uint8_t *)(row+1));
  /* On x86 rows share storage. After reading k hint bytes from
   * this row, pq_pack has written at most 3*k/4 bytes, starting
   * 64*i bytes behind its input. No unread byte is overwritten. */
  pq_pack(w->hash + 64 + 192*i, a, pq_hint_row(w,i));
}

#include "mu.inc"


/* The first four rate blocks ran in parallel. Absorb the final 288 bytes. */
static MLD_INLINE int pq_finish(pq_workspace *w, const uint8_t *sig)
{
  uint64_t *s = w->matrix.tape;
  pq_last(s,w->hash+544);
  return mld_ct_memcmp(sig, (const uint8_t *)s, 32);
}

static MLD_NOINLINE void pq_run(pq_workspace *, const uint8_t *,
                               const uint8_t *, size_t, const uint8_t *);

static MLD_INLINE int pq_verify(const uint8_t pk[1312], const uint8_t *msg,
                                size_t msglen, const uint8_t sig[2420])
{
  pq_workspace w;
  unsigned i;
  uint32_t bad;
  int cmp;
  if (!pq_hints(&w, sig + MLDSA_SIG_H_OFFSET)) return 0;
  bad = pq_unpack(&w.z, sig + MLDSA_SIG_Z_OFFSET);
  /* Exemption 2: only the norm failure bit is needed for early rejection. */
  MLD_CT_TESTING_DECLASSIFY(&bad, sizeof(bad));
  if (bad) return 0;
  for (i = 0; i < 4; i++)
    MLD_NAMESPACE(pq_forward)(w.z.vec[i].coeffs, pq_forward_roots);
  pq_run(&w, pk, msg, msglen, sig);
  cmp = pq_finish(&w, sig);
  /* Exemption 1: the result of the full 32-byte comparison. */
  MLD_CT_TESTING_DECLASSIFY(&cmp, sizeof(cmp));
  return cmp == 0;
}
#else
/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
static MLD_INLINE void pq_absorb(uint64_t *s, const uint8_t *in)
{
  unsigned i;
  for (i = 0; i < 17; i++)
  {
    uint64_t v;
    memcpy(&v, in + 8*i, 8);
    s[i] ^= v;
  }
}

/* Continue an incomplete group in order, reading exactly three bytes
 * per candidate. Both SHAKE128 and the initial tail end on triples. */
static MLD_INLINE unsigned pq_tail(int32_t *a, unsigned n, const uint8_t *p,
                                  unsigned bytes)
{
  unsigned i;
  for (i = 0; i < bytes && n < 256; i += 3)
  {
    int32_t x = p[i] + 256*p[i+1] + 65536*(p[i+2] & 127);
    a[n] = x;
    n += pq_sample_bit(x < MLDSA_Q);
  }
  return n;
}

/* FIPS 204 ExpandA. The initial 840 bytes are a fast path only.
 * If fewer than 256 candidates survive, continue this very stream. */
static MLD_NOINLINE void pq_sample(mld_poly *a, const uint8_t *buf, uint64_t *s)
{
  unsigned n = pq_decode(a->coeffs, buf);
  if (n < 256) n = pq_tail(a->coeffs, n, buf+768, 72);
  while (n < 256)
  {
    pq_single(s);
    n = pq_tail(a->coeffs, n, (const uint8_t *)s, 168);
  }
}


/* Reverse placement and complemented windows follow #102 and #112.
 * On Arm, negative signs exchange t and 1023-t. This is equivalent
 * to negation after scaling by 8192 and adding one per complemented
 * term, since 1023 * 8192 = q-1. The sum fits in 16 unsigned bits. */
static MLD_NOINLINE void pq_ball(pq_workspace *w, uint64_t *s)
{
  const uint64_t signs = s[0] & 0x7fffffffffULL;
  uint8_t draws[39];
  uint8_t dest[256];
  unsigned k, p = 8;
  uint64_t carry = 64 + 39 - (unsigned)__builtin_popcountll(signs);
  for (k = 0; k < 39; k++)
  {
    unsigned j;
    do
    {
      if (p == 136)
      {
        pq_single(s);
        p = 0;
      }
      /* Exemption 3: only the current SampleInBall position draw.
       * The signs stay data and never control branches or addresses. */
      MLD_CT_TESTING_DECLASSIFY((const uint8_t *)s+p, 1);
      j = ((const uint8_t *)s)[p++];
    } while (j > 217 + k);
    draws[k] = (uint8_t)j;
  }
  /* Reversing the moves gives the final destination of each sign.
   * For output n a positive term wraps negatively before its position,
   * and a negative term afterwards. Start with the positive count. */
  for (k = 0; k < 256; k++) dest[k] = (uint8_t)k;
  memset(w->neg, 1, 256);
  for (k = 39; k-- > 0;)
  {
    unsigned from = draws[k], to = dest[from];
    unsigned neg = (unsigned)((signs >> k) & 1);
    dest[from] = dest[217+k];
    w->off[k] = (uint16_t)(256 - to);
    w->mask[k] = (uint16_t)(1u - 2u * neg);
    w->neg[to] = (uint8_t)(2 * neg);
  }
  /* As in #112, eight prefix counts fit in independent bytes. The
   * running count includes 64 to prevent borrows, removed below. */
  for (k = 0; k < 256; k += 8)
  {
    uint64_t u;
    memcpy(&u, w->neg+k, 8);
    u = (u+carry)*0x0101010101010101ULL - 0x0807060504030201ULL;
    carry = u >> 56;
    u -= 0x4040404040404040ULL;
    memcpy(w->neg+k, &u, 8);
  }
}

/* FIPS 204 HintBitUnpack, retaining one byte per coefficient. */
static MLD_INLINE int pq_hints(pq_workspace *w, const uint8_t *h)
{
  unsigned i, j = 0;
  /* Exemptions 2 and 3. Check endpoints, strict order and padding,
   * and write at the encoded positions only after bounds checks. */
  MLD_CT_TESTING_DECLASSIFY(h, 84);
  memset(w->hint, 0, sizeof(w->hint));
  for (i = 0; i < 4; i++)
  {
    unsigned end = h[80+i];
    int prev = -1;
    if (end < j || end > 80) return 0;
    for (; j < end; j++)
    {
      int pos = h[j];
      if (pos <= prev) return 0;
      w->hint[i][pos] = 1;
      prev = pos;
    }
  }
  for (; j < 80; j++) if (h[j] != 0) return 0;
  return 1;
}


static MLD_NOINLINE void pq_row(pq_workspace *w, unsigned i, const uint8_t *pk)
{
  mld_poly tmp, *a = &tmp;
  mld_polyvecl_pointwise_acc_montgomery(a, &w->row, &w->z);
  mld_poly_invntt_tomont(a);
  pq_subtract(a, pk + 32 + 320*i, w);
  pq_pack(w->hash + 64 + 192*i, a, w->hint[i]);
}

#include "mu.inc"

/* SHAKE256(tr || 00 00 || msg). The first 64 bytes are still tr
 * in this lane. Only the remaining 136 bytes of the state are reset. */
static MLD_INLINE void pq_mu(uint64_t *s, const uint8_t *msg, size_t msglen)
{
  if (msglen > PQ_MU_FITS)
  {
    pq_mu_long(s, msg, msglen);
    return;
  }
  pq_mu_short(s + 8, msg, msglen);
  memset(s + 17, 0, 64);
}

static MLD_INLINE void pq_begin(uint64_t *s, unsigned id, const uint8_t *pk)
{
  memcpy(s, pk, 32);
  s[4] = (uint64_t)(id & 3) | ((uint64_t)(id >> 2) << 8) | 0x1f0000ULL;
  memset(s+5, 0, 160);
  s[20] = 1ULL << 63;
}

/* A v8a hybrid call consumes all 25 words of each state before
 * writing that state's output. The four streams are disjoint.
 * The output can overlap the input in the same stream. */
void MLD_NAMESPACE(pq_stream4)(uint64_t *const io[8], const uint64_t rc[24]);

/* Preserve the ordinary four-state backend's in-place interface. */
void mld_keccak_f1600_x4_v8a_scalar_hybrid_aarch64_asm(uint64_t s[100],
                                                       const uint64_t rc[24])
{
  uint64_t *io[8] = {s,s+25,s+50,s+75,s,s+25,s+50,s+75};
  MLD_NAMESPACE(pq_stream4)(io,rc);
}

void MLD_NAMESPACE(pq_stream3)(uint64_t *const io[6], const uint64_t rc[24]);

/* Advance each continuing matrix output by the 21-word rate, overwriting
 * only the preceding capacity. Fresh streams and serial hashes stay put. */
static MLD_INLINE void pq_three(uint64_t *a, uint64_t *b, uint64_t *c,
                                unsigned advance)
{
  uint64_t *io[6] = {a,b,c, a+21*(advance&1),
                     b+21*((advance>>1)&1), c+21*((advance>>2)&1)};
  MLD_NAMESPACE(pq_stream3)(io,mld_keccakf1600_round_constants);
}

static MLD_INLINE void pq_take(pq_workspace *w, unsigned id, uint64_t *slot)
{
  pq_sample(&w->row.vec[id%4],(const uint8_t *)slot,slot+84);
}

/* 80 matrix permutations, 10 tr, one mu, one challenge and the
 * first four final-hash blocks fill exactly 32 triples. */
static MLD_NOINLINE void pq_run(pq_workspace *w, const uint8_t *pk,
                               const uint8_t *msg, size_t msglen,
                               const uint8_t *sig)
{
  uint64_t *a = w->tape, *b = a+109, *c = b+109, *t = c+109;
  unsigned i,k;
  memset(t,0,200);
  for (i = 0; i < 2; i++)
  {
    unsigned id = 2*i;
    pq_begin(a,id,pk);
    pq_begin(b,id+1,pk);
    pq_absorb(t,pk+680*i);
    pq_three(a,b,t,0);
    for (k = 1; k < 5; k++)
    {
      unsigned off = 21*(k-1);
      if (i == 1 && k == 4)
      {
        unsigned j;
        for (j = 0; j < 11; j++)
        {
          uint64_t v;
          memcpy(&v,pk+1224+8*j,8);
          t[j] ^= v;
        }
        t[11] ^= 31;
        t[16] ^= 1ULL << 63;
      }
      else
        pq_absorb(t,pk+680*i+136*k);
      pq_three(a+off,b+off,t,3);
    }
    pq_take(w,id,a);
    pq_take(w,id+1,b);
  }

  /* Offset the third matrix stream by two blocks for mu and c. */
  pq_begin(a,4,pk);
  pq_begin(b,5,pk);
  pq_mu(t,msg,msglen);
  pq_three(a,b,t,0);
  memcpy(w->hash,t,64);
  memcpy(t,sig,32);
  memset(t+4,0,168);
  t[4] = 31;
  t[16] = 1ULL << 63;
  pq_three(a,b,t,3);
  pq_ball(w,t);
  pq_row(w,0,pk);
  pq_begin(c,6,pk);
  pq_three(a+21,b+21,c,3);
  pq_three(a+42,b+42,c,7);
  pq_three(a+63,b+63,c+21,7);
  pq_take(w,4,a);
  pq_take(w,5,b);

  /* Finish 6 and 9 in slot c while starting 7/8 and 10/11.
   * Decode A8 in slot b only after using row 1 in the shared buffer. */
  for (i = 0; i < 2; i++)
  {
    unsigned id = 7+3*i;
    pq_begin(a,id,pk);
    pq_begin(b,id+1,pk);
    pq_three(a,b,c+42,4);
    pq_three(a,b,c+63,7);
    pq_take(w,id-1,c);
    pq_begin(c,id+2,pk);
    pq_three(a+21,b+21,c,3);
    pq_three(a+42,b+42,c,7);
    pq_three(a+63,b+63,c+21,7);
    pq_take(w,id,a);
    if (i == 0) pq_row(w,1,pk);
    pq_take(w,id+1,b);
  }
  pq_row(w,2,pk);

  pq_begin(a,13,pk);
  pq_begin(b,14,pk);
  pq_three(a,b,c+42,4);
  pq_three(a,b,c+63,7);
  pq_take(w,12,c);
  pq_begin(c,15,pk);
  pq_three(a+21,b+21,c,3);
  /* The first 544 hash bytes only need rows 0..2. Pair them with
   * the two blocks left for each of 13/14 and the four left for 15. */
  memset(t,0,200);
  for (k = 0; k < 4; k++)
  {
    uint64_t *ab = (k < 2 ? a : b)+42+21*(k&1);
    pq_absorb(t,w->hash+136*k);
    pq_three(ab,c+21*k,t,3);
  }
  pq_take(w,13,a);
  pq_take(w,14,b);
  pq_take(w,15,c);
  pq_row(w,3,pk);
}



/* The first four rate blocks ran in parallel. Absorb the final 288 bytes. */
static MLD_INLINE int pq_finish(pq_workspace *w, const uint8_t *sig)
{
  uint64_t *s = w->tape+(PQ_TAPE_WORDS-25);
  uint64_t a, b;
  pq_absorb(s, w->hash+544);
  pq_single(s);
  pq_absorb(s, w->hash+680);
  pq_single(s);
  memcpy(&a, w->hash+816, 8);
  memcpy(&b, w->hash+824, 8);
  s[0] ^= a;
  s[1] ^= b;
  s[2] ^= 31;
  s[16] ^= 1ULL << 63;
  pq_single(s);
  return mld_ct_memcmp(sig, (const uint8_t *)s, 32);
}


static MLD_INLINE int pq_verify(const uint8_t pk[1312], const uint8_t *msg,
                                size_t msglen, const uint8_t sig[2420])
{
  pq_workspace w;
  uint32_t bad;
  int cmp;
  if (!pq_hints(&w, sig + MLDSA_SIG_H_OFFSET)) return 0;
  bad = pq_unpack(&w.z, sig + MLDSA_SIG_Z_OFFSET);
  /* Exemption 2: only the norm failure bit is needed for early rejection. */
  MLD_CT_TESTING_DECLASSIFY(&bad, sizeof(bad));
  if (bad) return 0;
  mld_polyvecl_ntt(&w.z);
  pq_run(&w, pk, msg, msglen, sig);
  cmp = pq_finish(&w, sig);
  /* Exemption 1: the result of the full 32-byte comparison. */
  MLD_CT_TESTING_DECLASSIFY(&cmp, sizeof(cmp));
  return cmp == 0;
}
#endif
