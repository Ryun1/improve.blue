/*
 * mldsa44_verify.h: ML-DSA-44 signature verification (FIPS 204, pure,
 * empty context) of a message of any length. Not audited: see ../README.md.
 *
 * No function here allocates, keeps a secret or fails; all may be called
 * from several threads at once. Each reads pk[0..1312), msg[0..msglen) and
 * sig[0..2420), and writes to none of them. msg may be NULL when msglen is
 * 0; NULL with any other length gives 0.
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#ifndef MLDSA44_VERIFY_H
#define MLDSA44_VERIFY_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* 1 if sig is a valid ML-DSA-44 signature (FIPS 204, pure, empty context) of msg under pk, else 0. */
int pq_mldsa44_verify(const uint8_t pk[1312], const uint8_t *msg, size_t msglen, const uint8_t sig[2420]);

enum pq_mldsa44_path { PQ_MLDSA44_AUTO, PQ_MLDSA44_PORTABLE, PQ_MLDSA44_X86_64, PQ_MLDSA44_AARCH64 };

/* As above on one path; -1 if this machine cannot run it. So compare the answer with 1: -1 is not "valid". */
int pq_mldsa44_verify_path(enum pq_mldsa44_path path, const uint8_t pk[1312], const uint8_t *msg, size_t msglen, const uint8_t sig[2420]);

/* The path AUTO takes here. */
enum pq_mldsa44_path pq_mldsa44_chosen_path(void);

#ifdef __cplusplus
}
#endif

#endif /* MLDSA44_VERIFY_H */
