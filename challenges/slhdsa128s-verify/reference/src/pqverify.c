/*
 * The portable entry: SLH-DSA-SHA2-128s verify in C99.
 * Derived from pq-code-package/slhdsa-c @ 4d41884 (Copyright (c) The slhdsa-c
 * project authors), reduced to the verify of one parameter set. See NOTICE.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#include "pqverify.h"

#include "slhdsa/sha256_c.h"
#include "slhdsa/sha2.h"
#include "slhdsa/serial.h"
#include "slhdsa/verify.h"

int slhdsa_sha2_128s_verify(const uint8_t pk[32], const uint8_t msg[32], const uint8_t sig[7856])
{
  return slh_verify_msg32(pk, msg, sig);
}
