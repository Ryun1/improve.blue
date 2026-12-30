/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* SysV. rdi points to 256 aligned output words, rsi to one matrix
 * row and rdx to the four transformed polynomials. Each column
 * contributes signed even and odd products to 64-bit sums.
 *
 * Montgomery reduction uses m = low32(sum * 58728449). The low
 * words of sum and m*q agree, hence there is no borrow from those
 * words. Subtract the high words directly and interleave results. */
#include "backend.h"

.text
.balign 4
.global MLD_ASM_NAMESPACE(pq_dot)
MLD_ASM_FN_SYMBOL(pq_dot)
        .cfi_startproc
        leaq 1024(%rdi), %rcx
        movl $58728449, %eax
        vmovd %eax, %xmm14
        vpbroadcastd %xmm14, %ymm14
        movl $8380417, %eax
        vmovd %eax, %xmm15
        vpbroadcastd %xmm15, %ymm15
Lpq_dot_loop:
        vmovdqa 0(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 0(%rdx), %ymm12
        vpmuldq 0(%rdx), %ymm8, %ymm0
        vpmuldq %ymm12, %ymm9, %ymm1
        vmovdqa 32(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 32(%rdx), %ymm12
        vpmuldq 32(%rdx), %ymm8, %ymm2
        vpmuldq %ymm12, %ymm9, %ymm3
        vmovdqa 1024(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 1024(%rdx), %ymm12
        vpmuldq 1024(%rdx), %ymm8, %ymm10
        vpmuldq %ymm12, %ymm9, %ymm11
        vpaddq %ymm10, %ymm0, %ymm0
        vpaddq %ymm11, %ymm1, %ymm1
        vmovdqa 1056(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 1056(%rdx), %ymm12
        vpmuldq 1056(%rdx), %ymm8, %ymm10
        vpmuldq %ymm12, %ymm9, %ymm11
        vpaddq %ymm10, %ymm2, %ymm2
        vpaddq %ymm11, %ymm3, %ymm3
        vmovdqa 2048(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 2048(%rdx), %ymm12
        vpmuldq 2048(%rdx), %ymm8, %ymm10
        vpmuldq %ymm12, %ymm9, %ymm11
        vpaddq %ymm10, %ymm0, %ymm0
        vpaddq %ymm11, %ymm1, %ymm1
        vmovdqa 2080(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 2080(%rdx), %ymm12
        vpmuldq 2080(%rdx), %ymm8, %ymm10
        vpmuldq %ymm12, %ymm9, %ymm11
        vpaddq %ymm10, %ymm2, %ymm2
        vpaddq %ymm11, %ymm3, %ymm3
        vmovdqa 3072(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 3072(%rdx), %ymm12
        vpmuldq 3072(%rdx), %ymm8, %ymm10
        vpmuldq %ymm12, %ymm9, %ymm11
        vpaddq %ymm10, %ymm0, %ymm0
        vpaddq %ymm11, %ymm1, %ymm1
        vmovdqa 3104(%rsi), %ymm8
        vmovshdup %ymm8, %ymm9
        vmovshdup 3104(%rdx), %ymm12
        vpmuldq 3104(%rdx), %ymm8, %ymm10
        vpmuldq %ymm12, %ymm9, %ymm11
        vpaddq %ymm10, %ymm2, %ymm2
        vpaddq %ymm11, %ymm3, %ymm3
        vpmuldq %ymm0, %ymm14, %ymm8
        vpmuldq %ymm1, %ymm14, %ymm9
        vpmuldq %ymm8, %ymm15, %ymm8
        vpmuldq %ymm9, %ymm15, %ymm9
        vpsubd %ymm8, %ymm0, %ymm0
        vpsubd %ymm9, %ymm1, %ymm1
        vmovshdup %ymm0, %ymm0
        vpblendd $0xaa, %ymm1, %ymm0, %ymm0
        vmovdqa %ymm0, 0(%rdi)
        vpmuldq %ymm2, %ymm14, %ymm8
        vpmuldq %ymm3, %ymm14, %ymm9
        vpmuldq %ymm8, %ymm15, %ymm8
        vpmuldq %ymm9, %ymm15, %ymm9
        vpsubd %ymm8, %ymm2, %ymm2
        vpsubd %ymm9, %ymm3, %ymm3
        vmovshdup %ymm2, %ymm2
        vpblendd $0xaa, %ymm3, %ymm2, %ymm2
        vmovdqa %ymm2, 32(%rdi)
        addq $64, %rsi
        addq $64, %rdx
        addq $64, %rdi
        cmpq %rcx, %rdi
        jne Lpq_dot_loop
        vzeroupper
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_dot)

#if defined(__ELF__)
.section .note.GNU-stack,"",%progbits
#endif
