/*
 * anylength.h: the record's three entry points (pqverify.h) for a message
 * of any length. Not the record's: added by patches/any-length.patch.
 *
 * Each returns 1 if the signature is valid and 0 if not, and never reads
 * outside pk[0..1312), msg[0..msglen) and sig[0..2420). msg must not be
 * NULL. A native one needs the instruction set pqverify.h names.
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
#ifndef PQV_ANYLENGTH_H
#define PQV_ANYLENGTH_H

#include <stddef.h>
#include <stdint.h>

int pqv_mldsa44_verify_any(const uint8_t pk[1312], const uint8_t *msg,
                           size_t msglen, const uint8_t sig[2420]);
int pqv_mldsa44_verify_any_x86_64(const uint8_t pk[1312], const uint8_t *msg,
                                  size_t msglen, const uint8_t sig[2420]);
int pqv_mldsa44_verify_any_aarch64(const uint8_t pk[1312], const uint8_t *msg,
                                   size_t msglen, const uint8_t sig[2420]);

#endif /* PQV_ANYLENGTH_H */
