/*
 * mldsa44_verify_aarch64 (pqverify.h) over mldsa-native v2.1.0 with
 * the AArch64 backend (Neon arithmetic; the scalar 1-way and the
 * v8a scalar/Neon hybrid 4-way Keccak-f1600, no SHA3 extension): one C unit (this file,
 * which includes the shared C of ../mldsa_native/ and the backend's C), plus
 * the assembly units, the .S files of this directory.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#include "pqverify.h"

#include "../anylength.h"
#include "backend.h"
#include "../mldsa_native/src/packing.c"
#include "../mldsa_native/src/poly.c"
#include "../mldsa_native/src/poly_kl.c"
#include "../mldsa_native/src/polyvec.c"
#include "../mldsa_native/src/polyvec_lazy.c"
#include "../mldsa_native/src/sign.c"
#include "../mldsa_native/src/fips202/fips202.c"
#include "../mldsa_native/src/fips202/fips202x4.c"
#include "../mldsa_native/src/fips202/keccakf1600.c"
#include "native/src/aarch64_zetas.c"
#include "native/src/polyz_unpack_table.c"
#include "native/src/rej_uniform_table.c"
#include "fips202/src/keccakf1600_round_constants.c"

#include <arm_neon.h>
#include "../lanes.h"
#include "vectors.inc"
#include "../lanes.inc"

int pqv_mldsa44_verify_any_aarch64(const uint8_t pk[1312], const uint8_t *msg,
                                   size_t msglen, const uint8_t sig[2420])
{
  return pq_verify(pk, msg, msglen, sig);
}

int mldsa44_verify_aarch64(const uint8_t pk[1312], const uint8_t msg[32],
                          const uint8_t sig[2420])
{
  return pqv_mldsa44_verify_any_aarch64(pk, msg, 32, sig);
}
