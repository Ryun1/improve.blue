/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
#if defined(PQV_NATIVE_X86_64)
/* Matrix decoding from lisicky-shift (#169). */
/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
#define PQ_TAPE_WORDS 28
/* SHAKE128 emits 56 candidates per block. Keep all 280 in order.
 * The fifth block's last 24 are only consumed after rejections. */
typedef struct {
  mld_poly a;
  int32_t tail[24];
} pq_slot;
typedef char pq_slot_size[(sizeof(pq_slot)==1120) ? 1 : -1];
typedef struct {
  pq_slot slot[8];
  uint64_t tape[PQ_TAPE_WORDS];
} pq_matrix;
typedef char pq_matrix_size[(sizeof(pq_matrix)==9184) ? 1 : -1];
typedef struct {
  MLD_ALIGN uint64_t lanes[100];
  /* mu, then the four byte-per-coefficient hints. Each row shrinks
   * from 256 to 192 bytes in place as it enters the hash input.
   * The byte after the fourth row takes the writes of unused hint
   * slots. A whole line keeps the alignment of what follows. */
  MLD_ALIGN uint8_t hash[64+4*256+64];
  MLD_ALIGN pq_matrix matrix;
  mld_polyvecl z __attribute__((aligned(64)));
  uint16_t off[39];
  /* A dword per sign: VPBROADCASTD from memory needs no shuffle. */
  uint32_t mask[40];
  MLD_ALIGN uint8_t neg[512];
} pq_workspace;

/* Exemption 3: ExpandA may branch on rejection and index the next
 * slot by the accepted count. Only the test result is made public. */
static MLD_INLINE unsigned pq_sample_bit(unsigned bit)
{
  MLD_CT_TESTING_DECLASSIFY(&bit, sizeof(bit));
  return bit;
}
#else
/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
#define PQ_TAPE_WORDS 352
typedef struct {
  MLD_ALIGN uint64_t tape[PQ_TAPE_WORDS];
  MLD_ALIGN uint8_t hash[832];
  mld_polyvecl row, z;
  uint8_t hint[4][256];
  uint16_t mask[39];
  uint16_t off[39];
  uint8_t neg[256];
} pq_workspace;

/* Exemption 3: ExpandA may branch on rejection and index the next
 * slot by the accepted count. Only the test result is made public. */
static MLD_INLINE unsigned pq_sample_bit(unsigned bit)
{
  MLD_CT_TESTING_DECLASSIFY(&bit, sizeof(bit));
  return bit;
}

/* Called only for a group containing rejected candidates. At entry,
 * n <= 224, so all 32 speculative stores were in bounds. Compact
 * left to right, preserving the SHAKE order and all previous groups. */
static MLD_NOINLINE unsigned pq_compact(int32_t *a, unsigned n)
{
  unsigned i, dst = n;
  for (i = n; i < n+32; i++)
  {
    int32_t x = a[i];
    a[dst] = x;
    dst += pq_sample_bit(x < MLDSA_Q);
  }
  return dst;
}
#endif
