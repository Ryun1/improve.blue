/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* Forward transform from ramosn (#161). */
/* Based on the lisicky-trident transform and cardanobikes register
 * allocation. Reordered within each loop, preserving all dependencies. */
/* SysV. rdi is the aligned 256-word polynomial. rsi is the
 * table described in roots.inc. ymm15 selects bit 15, ymm14
 * holds the pair (128,8191).
 * Single-use root loads are folded into the multiply-add.
 * Reused roots stay in registers across independent butterflies. */
#include "backend.h"
.text
.balign 4
.global MLD_ASM_NAMESPACE(pq_forward)
MLD_ASM_FN_SYMBOL(pq_forward)
        .cfi_startproc
        leaq 3360(%rsi), %rdx
        vpbroadcastd 24(%rsi), %ymm15
        vpbroadcastd 28(%rsi), %ymm14
        xorl %eax, %eax
Lpq_forward_wide:
        /* Dependencies include input loads before in-place output stores. */
        vpbroadcastd 0(%rsi), %ymm1
        vmovdqa 896(%rdi,%rax), %ymm0
        vpbroadcastd 4(%rsi), %ymm3
        vmovdqa 768(%rdi,%rax), %ymm5
        vmovdqa 640(%rdi,%rax), %ymm4
        vmovdqa 384(%rdi,%rax), %ymm6
        vpxor %ymm15, %ymm0, %ymm0
        vpmaddwd %ymm1, %ymm0, %ymm2
        vpmaddwd %ymm3, %ymm0, %ymm0
        vpbroadcastd 16(%rsi), %ymm7
        vpxor %ymm15, %ymm2, %ymm2
        vpmaddwd %ymm14, %ymm2, %ymm2
        vmovdqa 512(%rdi,%rax), %ymm11
        vpxor %ymm15, %ymm5, %ymm5
        vpxor %ymm15, %ymm4, %ymm4
        vpbroadcastd 8(%rsi), %ymm8
        vpmaddwd %ymm1, %ymm5, %ymm9
        vpaddd %ymm2, %ymm0, %ymm0
        vpaddd %ymm0, %ymm6, %ymm2
        vpsubd %ymm0, %ymm6, %ymm0
        vpmaddwd %ymm1, %ymm4, %ymm6
        vpxor %ymm15, %ymm0, %ymm0
        vpmaddwd %ymm3, %ymm4, %ymm4
        vpmaddwd %ymm7, %ymm0, %ymm10
        vpxor %ymm15, %ymm2, %ymm2
        vpmaddwd %ymm3, %ymm5, %ymm5
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd %ymm1, %ymm11, %ymm1
        vpxor %ymm15, %ymm9, %ymm9
        vpmaddwd %ymm14, %ymm9, %ymm9
        vpmaddwd %ymm3, %ymm11, %ymm3
        vpxor %ymm15, %ymm10, %ymm10
        vpmaddwd %ymm14, %ymm10, %ymm10
        vpaddd %ymm6, %ymm4, %ymm4
        vpmaddwd %ymm8, %ymm2, %ymm6
        vmovdqa 128(%rdi,%rax), %ymm11
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd %ymm14, %ymm1, %ymm1
        vpaddd %ymm9, %ymm5, %ymm5
        vmovdqa 256(%rdi,%rax), %ymm9
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpaddd %ymm1, %ymm3, %ymm1
        vpbroadcastd 20(%rsi), %ymm3
        vpmaddwd %ymm3, %ymm0, %ymm0
        vpaddd %ymm10, %ymm0, %ymm0
        vpbroadcastd 12(%rsi), %ymm10
        vpmaddwd %ymm10, %ymm2, %ymm2
        vpaddd %ymm6, %ymm2, %ymm2
        vpsubd %ymm4, %ymm11, %ymm6
        vpaddd %ymm4, %ymm11, %ymm4
        vpaddd %ymm5, %ymm9, %ymm11
        vpsubd %ymm5, %ymm9, %ymm5
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd %ymm8, %ymm11, %ymm8
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm7, %ymm5, %ymm7
        vpsubd %ymm2, %ymm4, %ymm9
        vpaddd %ymm2, %ymm4, %ymm2
        vpsubd %ymm0, %ymm6, %ymm4
        vpaddd %ymm0, %ymm6, %ymm0
        vpmaddwd %ymm10, %ymm11, %ymm10
        vpxor %ymm15, %ymm2, %ymm2
        vpmaddwd 32(%rsi), %ymm2, %ymm11
        vpxor %ymm15, %ymm9, %ymm9
        vpmaddwd 96(%rsi), %ymm9, %ymm6
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd %ymm14, %ymm8, %ymm8
        vpmaddwd %ymm3, %ymm5, %ymm3
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vmovdqa 0(%rdi,%rax), %ymm5
        vpxor %ymm15, %ymm0, %ymm0
        vpxor %ymm15, %ymm4, %ymm4
        vpaddd %ymm8, %ymm10, %ymm8
        vpmaddwd 160(%rsi), %ymm0, %ymm10
        vpaddd %ymm7, %ymm3, %ymm3
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd 224(%rsi), %ymm4, %ymm7
        vpmaddwd %ymm14, %ymm11, %ymm11
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpmaddwd 64(%rsi), %ymm2, %ymm2
        vpmaddwd 256(%rsi), %ymm4, %ymm4
        vpmaddwd 192(%rsi), %ymm0, %ymm0
        vpsubd %ymm1, %ymm5, %ymm12
        vpaddd %ymm1, %ymm5, %ymm1
        vpsubd %ymm8, %ymm1, %ymm5
        vpaddd %ymm8, %ymm1, %ymm1
        vpsubd %ymm3, %ymm12, %ymm8
        vpxor %ymm15, %ymm10, %ymm10
        vpmaddwd %ymm14, %ymm10, %ymm10
        vpmaddwd 128(%rsi), %ymm9, %ymm9
        vpaddd %ymm3, %ymm12, %ymm3
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpaddd %ymm11, %ymm2, %ymm2
        vpaddd %ymm7, %ymm4, %ymm4
        vpsubd %ymm2, %ymm1, %ymm7
        vpaddd %ymm2, %ymm1, %ymm1
        vmovdqa %ymm7, 128(%rdi,%rax)
        vmovdqa %ymm1, 0(%rdi,%rax)
        vpaddd %ymm10, %ymm0, %ymm0
        vpaddd %ymm0, %ymm3, %ymm10
        vmovdqa %ymm10, 512(%rdi,%rax)
        vpsubd %ymm0, %ymm3, %ymm0
        vmovdqa %ymm0, 640(%rdi,%rax)
        vpaddd %ymm6, %ymm9, %ymm6
        vpsubd %ymm4, %ymm8, %ymm9
        vpsubd %ymm6, %ymm5, %ymm2
        vpaddd %ymm4, %ymm8, %ymm4
        vpaddd %ymm6, %ymm5, %ymm5
        vmovdqa %ymm4, 768(%rdi,%rax)
        vmovdqa %ymm9, 896(%rdi,%rax)
        vmovdqa %ymm2, 384(%rdi,%rax)
        vmovdqa %ymm5, 256(%rdi,%rax)
        addq $32, %rax
        cmpq $128, %rax
        jne Lpq_forward_wide
        addq $448, %rsi
        leaq 128(%rdi), %r10
        leaq 1152(%rdi), %r11
Lpq_forward_tiles:
        /* Dependencies include input loads before in-place output stores. */
        vmovdqa 96(%r10), %ymm1
        vpbroadcastd -152(%rsi), %ymm3
        vmovdqa -32(%r10), %ymm0
        vpbroadcastd -160(%rsi), %ymm2
        vpbroadcastd -156(%rsi), %ymm6
        vpbroadcastd -148(%rsi), %ymm7
        vmovdqa -64(%r10), %ymm9
        vpxor %ymm15, %ymm0, %ymm0
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd %ymm3, %ymm1, %ymm5
        vpmaddwd %ymm2, %ymm0, %ymm4
        vmovdqa -96(%r10), %ymm8
        vpxor %ymm15, %ymm4, %ymm4
        vmovdqa 32(%r10), %ymm10
        vpmaddwd %ymm6, %ymm0, %ymm0
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm14, %ymm4, %ymm4
        vpxor %ymm15, %ymm9, %ymm9
        vmovdqa 64(%r10), %ymm11
        vpmaddwd %ymm14, %ymm5, %ymm5
        vpmaddwd %ymm7, %ymm1, %ymm1
        vpmaddwd %ymm2, %ymm9, %ymm2
        vpaddd %ymm4, %ymm0, %ymm0
        vpaddd %ymm5, %ymm1, %ymm1
        vpsubd %ymm0, %ymm8, %ymm4
        vpaddd %ymm0, %ymm8, %ymm0
        vpxor %ymm15, %ymm2, %ymm2
        vpxor %ymm15, %ymm0, %ymm0
        vpmaddwd -128(%rsi), %ymm0, %ymm8
        vpsubd %ymm1, %ymm10, %ymm5
        vpxor %ymm15, %ymm11, %ymm11
        vpaddd %ymm1, %ymm10, %ymm1
        vpmaddwd %ymm6, %ymm9, %ymm6
        vpxor %ymm15, %ymm4, %ymm4
        vpmaddwd -64(%rsi), %ymm4, %ymm10
        vpmaddwd %ymm14, %ymm2, %ymm2
        vpmaddwd %ymm3, %ymm11, %ymm3
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd 0(%rsi), %ymm1, %ymm12
        vmovdqa -128(%r10), %ymm9
        vpxor %ymm15, %ymm5, %ymm5
        vpaddd %ymm2, %ymm6, %ymm2
        vpmaddwd 64(%rsi), %ymm5, %ymm6
        vpxor %ymm15, %ymm3, %ymm3
        vpmaddwd -96(%rsi), %ymm0, %ymm0
        vpmaddwd %ymm7, %ymm11, %ymm7
        vmovdqa 0(%r10), %ymm11
        vpmaddwd %ymm14, %ymm3, %ymm3
        vpmaddwd 32(%rsi), %ymm1, %ymm1
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd -32(%rsi), %ymm4, %ymm4
        vpmaddwd 96(%rsi), %ymm5, %ymm5
        vpxor %ymm15, %ymm10, %ymm10
        vpxor %ymm15, %ymm6, %ymm6
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm10, %ymm10
        vpaddd %ymm3, %ymm7, %ymm3
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm8, %ymm8
        vpsubd %ymm2, %ymm9, %ymm7
        vpaddd %ymm2, %ymm9, %ymm2
        vpsubd %ymm3, %ymm11, %ymm9
        vpaddd %ymm3, %ymm11, %ymm3
        vpaddd %ymm12, %ymm1, %ymm1
        vpaddd %ymm8, %ymm0, %ymm0
        vpaddd %ymm6, %ymm5, %ymm5
        vpaddd %ymm10, %ymm4, %ymm4
        vpsubd %ymm0, %ymm2, %ymm6
        vpaddd %ymm0, %ymm2, %ymm0
        vpsubd %ymm4, %ymm7, %ymm2
        vpaddd %ymm4, %ymm7, %ymm4
        vpsubd %ymm1, %ymm3, %ymm7
        vpunpckhdq %ymm6, %ymm0, %ymm8
        vpaddd %ymm1, %ymm3, %ymm1
        vpunpckhdq %ymm7, %ymm1, %ymm10
        vpsubd %ymm5, %ymm9, %ymm3
        vpaddd %ymm5, %ymm9, %ymm5
        vpunpckhdq %ymm2, %ymm4, %ymm9
        vpunpckhqdq %ymm9, %ymm8, %ymm12
        vpunpckhdq %ymm3, %ymm5, %ymm11
        vpunpckldq %ymm6, %ymm0, %ymm0
        vpunpckhqdq %ymm11, %ymm10, %ymm6
        vpunpckldq %ymm2, %ymm4, %ymm2
        vperm2i128 $0x31, %ymm6, %ymm12, %ymm4
        vpunpckldq %ymm7, %ymm1, %ymm1
        vmovdqa 128(%rsi), %ymm7
        vpxor %ymm15, %ymm4, %ymm4
        vpunpckldq %ymm3, %ymm5, %ymm3
        vpmaddwd %ymm7, %ymm4, %ymm5
        vpunpcklqdq %ymm9, %ymm8, %ymm8
        vmovdqa 160(%rsi), %ymm9
        vpxor %ymm15, %ymm5, %ymm5
        vpunpcklqdq %ymm11, %ymm10, %ymm10
        vpunpckhqdq %ymm2, %ymm0, %ymm11
        vpmaddwd %ymm9, %ymm4, %ymm4
        vpmaddwd %ymm14, %ymm5, %ymm5
        vperm2i128 $0x20, %ymm6, %ymm12, %ymm6
        vpunpckhqdq %ymm3, %ymm1, %ymm12
        vpaddd %ymm5, %ymm4, %ymm4
        vperm2i128 $0x31, %ymm12, %ymm11, %ymm5
        vpunpcklqdq %ymm3, %ymm1, %ymm1
        vpxor %ymm15, %ymm5, %ymm5
        vpsubd %ymm4, %ymm6, %ymm3
        vpaddd %ymm4, %ymm6, %ymm4
        vpmaddwd %ymm7, %ymm5, %ymm6
        vpunpcklqdq %ymm2, %ymm0, %ymm0
        vperm2i128 $0x31, %ymm10, %ymm8, %ymm2
        vpmaddwd %ymm9, %ymm5, %ymm5
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpxor %ymm15, %ymm2, %ymm2
        vperm2i128 $0x20, %ymm12, %ymm11, %ymm11
        vpmaddwd %ymm7, %ymm2, %ymm12
        vpaddd %ymm6, %ymm5, %ymm5
        vmovdqa 256(%rsi), %ymm6
        vperm2i128 $0x20, %ymm1, %ymm0, %ymm13
        vpxor %ymm15, %ymm4, %ymm4
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm9, %ymm2, %ymm2
        vperm2i128 $0x31, %ymm1, %ymm0, %ymm0
        vperm2i128 $0x20, %ymm10, %ymm8, %ymm8
        vmovdqa 192(%rsi), %ymm10
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpxor %ymm15, %ymm0, %ymm0
        vpxor %ymm15, %ymm3, %ymm3
        vpmaddwd %ymm7, %ymm0, %ymm7
        vpmaddwd %ymm9, %ymm0, %ymm0
        vmovdqa 288(%rsi), %ymm9
        vpmaddwd %ymm6, %ymm3, %ymm1
        vpaddd %ymm12, %ymm2, %ymm2
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm10, %ymm4, %ymm12
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd %ymm14, %ymm1, %ymm1
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpmaddwd %ymm9, %ymm3, %ymm3
        vpaddd %ymm7, %ymm0, %ymm0
        vmovdqa 224(%rsi), %ymm7
        vpmaddwd %ymm7, %ymm4, %ymm4
        vpaddd %ymm1, %ymm3, %ymm1
        vpsubd %ymm5, %ymm11, %ymm3
        vpaddd %ymm5, %ymm11, %ymm5
        vpsubd %ymm2, %ymm8, %ymm11
        vpaddd %ymm2, %ymm8, %ymm2
        vpxor %ymm15, %ymm2, %ymm2
        vpaddd %ymm12, %ymm4, %ymm4
        vpxor %ymm15, %ymm11, %ymm11
        vpsubd %ymm4, %ymm5, %ymm8
        vpmaddwd %ymm6, %ymm11, %ymm6
        vpmaddwd %ymm10, %ymm2, %ymm10
        vpaddd %ymm4, %ymm5, %ymm4
        vpxor %ymm15, %ymm10, %ymm10
        vpsubd %ymm1, %ymm3, %ymm5
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm7, %ymm2, %ymm2
        vpmaddwd %ymm9, %ymm11, %ymm9
        vpaddd %ymm1, %ymm3, %ymm1
        vpxor %ymm15, %ymm4, %ymm4
        vpmaddwd 320(%rsi), %ymm4, %ymm3
        vpmaddwd %ymm14, %ymm10, %ymm10
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpxor %ymm15, %ymm1, %ymm1
        vpxor %ymm15, %ymm5, %ymm5
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd 384(%rsi), %ymm8, %ymm12
        vpaddd %ymm10, %ymm2, %ymm2
        vpmaddwd 448(%rsi), %ymm1, %ymm10
        vpaddd %ymm6, %ymm9, %ymm6
        vpmaddwd 512(%rsi), %ymm5, %ymm9
        vpmaddwd 352(%rsi), %ymm4, %ymm4
        vpxor %ymm15, %ymm12, %ymm12
        vpxor %ymm15, %ymm3, %ymm3
        vpsubd %ymm0, %ymm13, %ymm11
        vpaddd %ymm0, %ymm13, %ymm0
        vpmaddwd 416(%rsi), %ymm8, %ymm7
        vpmaddwd 480(%rsi), %ymm1, %ymm1
        vpxor %ymm15, %ymm10, %ymm10
        vpmaddwd 544(%rsi), %ymm5, %ymm5
        vpxor %ymm15, %ymm9, %ymm9
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm3, %ymm3
        vpmaddwd %ymm14, %ymm9, %ymm9
        vpmaddwd %ymm14, %ymm10, %ymm10
        vpsubd %ymm2, %ymm0, %ymm8
        vpaddd %ymm2, %ymm0, %ymm0
        vpsubd %ymm6, %ymm11, %ymm2
        vpaddd %ymm3, %ymm4, %ymm3
        vpaddd %ymm6, %ymm11, %ymm6
        vpaddd %ymm10, %ymm1, %ymm1
        vpaddd %ymm12, %ymm7, %ymm7
        vpsubd %ymm3, %ymm0, %ymm4
        vpaddd %ymm3, %ymm0, %ymm0
        vpsubd %ymm7, %ymm8, %ymm3
        vpaddd %ymm7, %ymm8, %ymm7
        vpaddd %ymm9, %ymm5, %ymm5
        vpsubd %ymm1, %ymm6, %ymm8
        vpaddd %ymm1, %ymm6, %ymm1
        vpsubd %ymm5, %ymm2, %ymm6
        vpaddd %ymm5, %ymm2, %ymm2
        vpunpckldq %ymm4, %ymm0, %ymm5
        vpunpckhdq %ymm4, %ymm0, %ymm0
        vpunpckldq %ymm3, %ymm7, %ymm4
        vpunpckhdq %ymm3, %ymm7, %ymm3
        vpunpckldq %ymm8, %ymm1, %ymm7
        vpunpckhdq %ymm8, %ymm1, %ymm1
        vpunpckldq %ymm6, %ymm2, %ymm8
        vpunpckhdq %ymm6, %ymm2, %ymm2
        vpunpcklqdq %ymm4, %ymm5, %ymm6
        vpunpckhqdq %ymm4, %ymm5, %ymm4
        vpunpcklqdq %ymm3, %ymm0, %ymm5
        vpunpckhqdq %ymm3, %ymm0, %ymm0
        vpunpcklqdq %ymm8, %ymm7, %ymm3
        vpunpckhqdq %ymm8, %ymm7, %ymm7
        vpunpcklqdq %ymm2, %ymm1, %ymm8
        vpunpckhqdq %ymm2, %ymm1, %ymm1
        vperm2i128 $0x20, %ymm3, %ymm6, %ymm2
        vperm2i128 $0x31, %ymm3, %ymm6, %ymm3
        vperm2i128 $0x20, %ymm7, %ymm4, %ymm6
        vperm2i128 $0x31, %ymm7, %ymm4, %ymm4
        vperm2i128 $0x20, %ymm8, %ymm5, %ymm7
        vpaddd -128(%rdx), %ymm2, %ymm2
        vpaddd -96(%rdx), %ymm6, %ymm6
        vpaddd 32(%rdx), %ymm4, %ymm4
        vperm2i128 $0x31, %ymm8, %ymm5, %ymm5
        vperm2i128 $0x20, %ymm1, %ymm0, %ymm8
        vperm2i128 $0x31, %ymm1, %ymm0, %ymm0
        vpaddd 64(%rdx), %ymm5, %ymm5
        vpaddd -64(%rdx), %ymm7, %ymm7
        vpaddd 0(%rdx), %ymm3, %ymm3
        vpaddd -32(%rdx), %ymm8, %ymm8
        vpaddd 96(%rdx), %ymm0, %ymm0
        vmovdqa %ymm6, -96(%r10)
        vmovdqa %ymm2, -128(%r10)
        vmovdqa %ymm3, 0(%r10)
        vmovdqa %ymm7, -64(%r10)
        vmovdqa %ymm8, -32(%r10)
        vmovdqa %ymm4, 32(%r10)
        vmovdqa %ymm5, 64(%r10)
        vmovdqa %ymm0, 96(%r10)
        addq $736, %rsi
        addq $256, %rdx
        addq $256, %r10
        cmpq %r11, %r10
        jne Lpq_forward_tiles
        vzeroupper
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_forward)
#if defined(__ELF__)
.section .note.GNU-stack,"",%progbits
#endif
