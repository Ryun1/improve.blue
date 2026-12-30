/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* Four little-endian 18-bit fields span nine bytes. For every
 * pair, read [0,15] and [2,17] and extract fields at 0 and 7
 * within those loads. Accumulate the norm as the fields decode. */
static MLD_INLINE int32x4_t pq_z4(uint8x16_t a, uint8x16_t idx)
{
  const int32x4_t shifts = {14,12,10,8};
  uint32x4_t x = vreinterpretq_u32_u8(vqtbl1q_u8(a,idx));
  x = vshrq_n_u32(vshlq_u32(x,shifts),14);
  return vsubq_s32(vdupq_n_s32(131072),vreinterpretq_s32_u32(x));
}

static MLD_INLINE uint32_t pq_unpack(mld_polyvecl *z, const uint8_t *sig)
{
  const uint8x16_t lo = {0,1,2,255,2,3,4,255,4,5,6,255,6,7,8,255};
  const uint8x16_t hi = {7,8,9,255,9,10,11,255,11,12,13,255,13,14,15,255};
  int32x4_t ma = vdupq_n_s32(0), mb = ma, mc = ma, md = ma;
  unsigned i,j;
  for (i = 0; i < 4; i++)
    for (j = 0; j < 256; j += 16, sig += 36)
    {
      int32_t *p = z->vec[i].coeffs+j;
      int32x4_t a = pq_z4(vld1q_u8(sig),lo);
      int32x4_t b = pq_z4(vld1q_u8(sig+2),hi);
      int32x4_t c = pq_z4(vld1q_u8(sig+18),lo);
      int32x4_t d = pq_z4(vld1q_u8(sig+20),hi);
      ma = vmaxq_s32(ma,vabsq_s32(a));
      mb = vmaxq_s32(mb,vabsq_s32(b));
      mc = vmaxq_s32(mc,vabsq_s32(c));
      md = vmaxq_s32(md,vabsq_s32(d));
      vst1q_s32(p,a);
      vst1q_s32(p+4,b);
      vst1q_s32(p+8,c);
      vst1q_s32(p+12,d);
    }
  ma = vmaxq_s32(vmaxq_s32(ma,mb),vmaxq_s32(mc,md));
  return (uint32_t)(vmaxvq_s32(ma) >= MLDSA_GAMMA1-MLDSA_BETA);
}


static MLD_INLINE int32x4_t pq_four(const uint8_t *p)
{
  const uint8x16_t pick = {0,1,2,255,3,4,5,255,6,7,8,255,9,10,11,255};
  uint8x16_t x = vqtbl1q_u8(vld1q_u8(p), pick);
  return vandq_s32(vreinterpretq_s32_u8(x), vdupq_n_s32(0x7fffff));
}

static MLD_INLINE unsigned pq_decode(int32_t *a, const uint8_t *p)
{
  unsigned i, n = 0;
  for (i = 0; i < 256; i += 32, p += 96)
  {
    int32x4_t x0 = pq_four(p), x1 = pq_four(p+12);
    int32x4_t x2 = pq_four(p+24), x3 = pq_four(p+36);
    int32x4_t x4 = pq_four(p+48), x5 = pq_four(p+60);
    int32x4_t x6 = pq_four(p+72), x7 = pq_four(p+84);
    int32x4_t lo = vmaxq_s32(vmaxq_s32(x0,x1), vmaxq_s32(x2,x3));
    int32x4_t hi = vmaxq_s32(vmaxq_s32(x4,x5), vmaxq_s32(x6,x7));
    vst1q_s32(a+n, x0);    vst1q_s32(a+n+4, x1);
    vst1q_s32(a+n+8, x2);  vst1q_s32(a+n+12, x3);
    vst1q_s32(a+n+16, x4); vst1q_s32(a+n+20, x5);
    vst1q_s32(a+n+24, x6); vst1q_s32(a+n+28, x7);
    if (pq_sample_bit(vmaxvq_s32(vmaxq_s32(lo,hi)) >= MLDSA_Q)) n = pq_compact(a,n);
    else n += 32;
  }
  return n;
}

/* Decode two groups of eight 10-bit fields. Both 16-byte loads
 * stay within the 20 bytes occupied by the pair. */
static MLD_INLINE void pq_t1(uint16_t *w, const uint8_t *p)
{
  const uint8x16_t i = {0,1,1,2,2,3,3,4,5,6,6,7,7,8,8,9};
  const int16x8_t shifts = {6,4,2,0,6,4,2,0};
  uint16x8_t a = vreinterpretq_u16_u8(vqtbl1q_u8(vld1q_u8(p), i));
  uint16x8_t b = vreinterpretq_u16_u8(vqtbl1q_u8(vld1q_u8(p+4),
                                      vaddq_u8(i, vdupq_n_u8(6))));
  a = vshrq_n_u16(vshlq_u16(a, shifts), 6);
  b = vshrq_n_u16(vshlq_u16(b, shifts), 6);
  vst1q_u16(w, veorq_u16(a, vdupq_n_u16(1023)));
  vst1q_u16(w+8, veorq_u16(b, vdupq_n_u16(1023)));
  vst1q_u16(w+256, a);
  vst1q_u16(w+264, b);
}

void MLD_NAMESPACE(pq_accumulate)(uint16x8_t *, const uint16_t *,
                                  const uint16_t *, const uint16_t *, unsigned);

static MLD_NOINLINE void pq_subtract(mld_poly *a, const uint8_t *pk,
                                      const pq_workspace *w)
{
  MLD_ALIGN uint16_t window[512];
  unsigned i,j;
  for (i = 0; i < 16; i++) pq_t1(window+16*i, pk+20*i);
  for (i = 0; i < 256; i += 128)
  {
    uint16x8_t v[16];
    /* At n = 255 there is no wrap, so neg[255] counts exactly
     * the negative challenge signs. Put all their 1023 offsets
     * into the initial sum. For each sign MLA then adds t or -t,
     * giving t or 1023-t including that offset. All operations
     * are modulo 65536, with final sum at most 39 * 1023. */
    MLD_NAMESPACE(pq_accumulate)(v,window+i,w->off,w->mask,
                                 1023u * w->neg[255]);
    for (j = 0; j < 16; j++)
    {
      unsigned n = i + 8*j;
      int32_t *p = a->coeffs + n;
      uint16x8_t bias = vmovl_u8(vld1_u8(w->neg+n));
      uint32x4_t lo = vshll_n_u16(vget_low_u16(v[j]),13);
      uint32x4_t hi = vshll_high_n_u16(v[j],13);
      lo = vaddw_u16(lo, vget_low_u16(bias));
      hi = vaddw_high_u16(hi, bias);
      vst1q_s32(p, vsubq_s32(vld1q_s32(p), vreinterpretq_s32_u32(lo)));
      vst1q_s32(p+4, vsubq_s32(vld1q_s32(p+4), vreinterpretq_s32_u32(hi)));
    }
  }
}

/* For |x| < 2^29 subtract q*round(x / 2^23) to get a residual
 * r of magnitude <= 2^22 + 64*8191. Set y = r + (q-1) + (r<0).
 * This gives the canonical residue for negative r, and adds exactly
 * 88*95232 to the canonical residue otherwise. Thus s=ceil(y/95232)
 * has the right parity for UseHint and floor(s/2) is correct mod 44.
 * Here 38 <= s <= 138, so even after adding +1 for odd s or -1
 * for even s when hinted, one unsigned min reduces modulo 44.
 * Divide u=(y+95231)>>10 by 93 exactly via (u*22551)>>21.
 * 22551*93 - 2^21 = 91 and u < 13000, so the error is < 1/93. */
static MLD_INLINE int32x4_t pq_units(const int32_t *p)
{
  int32x4_t x = vld1q_s32(p);
  int32x4_t r = vmlsq_n_s32(x,vrshrq_n_s32(x,23),MLDSA_Q);
  uint32x4_t y = vreinterpretq_u32_s32(r);
  y = vsraq_n_u32(y,y,31);
  y = vaddq_u32(y,vdupq_n_u32(MLDSA_Q-1+95231));
  return vreinterpretq_s32_u32(y);
}

static MLD_INLINE uint16x8_t pq_digits(const int32_t *p, const uint8_t *h)
{
  int16x8_t u = vshrn_high_n_s32(vshrn_n_s32(pq_units(p),10),pq_units(p+4),10);
  uint16x8_t s = vreinterpretq_u16_s16(vqdmulhq_n_s16(u,22551));
  uint16x8_t b = vmovl_u8(vld1_u8(h));
  uint16x8_t d;
  s = vshrq_n_u16(s,6);
  d = vsubq_u16(vshlq_n_u16(vandq_u16(s,b),1),b);
  d = vsraq_n_u16(d,s,1);
  return vminq_u16(d,vsubq_u16(d,vdupq_n_u16(44)));
}

static MLD_INLINE void pq_pack(uint8_t *out, const mld_poly *a, const uint8_t *h)
{
  const int16x8_t shifts = {0,6,0,6,0,6,0,6};
  const uint8x16_t pick = {0,1,2,4,5,6,8,9,10,12,13,14,255,255,255,255};
  unsigned i;
  for (i = 0; i < 256; i += 16, out += 12)
  {
    uint16x8_t x = pq_digits(a->coeffs+i,h+i);
    uint16x8_t y = pq_digits(a->coeffs+i+8,h+i+8);
    uint16x8_t t = vpaddq_u16(vshlq_u16(x,shifts), vshlq_u16(y,shifts));
    uint32x4_t v = vreinterpretq_u32_u16(t);
    uint8x16_t bytes;
    /* Keep bits 0..11 of the first digit and insert the second at 12. */
    v = vsliq_n_u32(v,vshrq_n_u32(v,16),12);
    bytes = vqtbl1q_u8(vreinterpretq_u8_u32(v),pick);
    memcpy(out, &bytes, 12);
  }
}

#define pq_single mld_keccakf1600_permute
