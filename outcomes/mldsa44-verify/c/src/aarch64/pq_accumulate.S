/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* AAPCS64. x0: sixteen output vectors, x1: window plus block offset,
 * x2: 39 term positions, x3: 39 signed factors, w4: initial offset.
 * Accumulate 128 coefficients in v0..7 and v16..23. Only public
 * positions select addresses. Factors +1 and -1 are broadcast data. */
#include "backend.h"

.text
.balign 4
.global MLD_ASM_NAMESPACE(pq_accumulate)
MLD_ASM_FN_SYMBOL(pq_accumulate)
        .cfi_startproc
        dup v0.8h, w4
        mov w5, #39
        mov v1.16b, v0.16b
        mov v2.16b, v0.16b
        mov v3.16b, v0.16b
        mov v4.16b, v0.16b
        mov v5.16b, v0.16b
        mov v6.16b, v0.16b
        mov v7.16b, v0.16b
        mov v16.16b, v0.16b
        mov v17.16b, v0.16b
        mov v18.16b, v0.16b
        mov v19.16b, v0.16b
        mov v20.16b, v0.16b
        mov v21.16b, v0.16b
        mov v22.16b, v0.16b
        mov v23.16b, v0.16b

Lpq_accumulate_terms:
        ldrh w6, [x2], #2
        ld1r { v24.8h }, [x3], #2
        add x6, x1, x6, lsl #1
        ldp q25, q26, [x6, #0]
        ldp q27, q28, [x6, #32]
        mla v0.8h, v25.8h, v24.8h
        mla v1.8h, v26.8h, v24.8h
        mla v2.8h, v27.8h, v24.8h
        mla v3.8h, v28.8h, v24.8h
        ldp q25, q26, [x6, #64]
        ldp q27, q28, [x6, #96]
        mla v4.8h, v25.8h, v24.8h
        mla v5.8h, v26.8h, v24.8h
        mla v6.8h, v27.8h, v24.8h
        mla v7.8h, v28.8h, v24.8h
        ldp q25, q26, [x6, #128]
        ldp q27, q28, [x6, #160]
        mla v16.8h, v25.8h, v24.8h
        mla v17.8h, v26.8h, v24.8h
        mla v18.8h, v27.8h, v24.8h
        mla v19.8h, v28.8h, v24.8h
        ldp q25, q26, [x6, #192]
        ldp q27, q28, [x6, #224]
        mla v20.8h, v25.8h, v24.8h
        mla v21.8h, v26.8h, v24.8h
        mla v22.8h, v27.8h, v24.8h
        mla v23.8h, v28.8h, v24.8h
        subs w5, w5, #1
        b.ne Lpq_accumulate_terms

        stp q0, q1, [x0, #0]
        stp q2, q3, [x0, #32]
        stp q4, q5, [x0, #64]
        stp q6, q7, [x0, #96]
        stp q16, q17, [x0, #128]
        stp q18, q19, [x0, #160]
        stp q20, q21, [x0, #192]
        stp q22, q23, [x0, #224]
        ret
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_accumulate)

#if defined(__ELF__)
.section .note.GNU-stack,"",%progbits
#endif
