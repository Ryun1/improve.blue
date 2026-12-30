/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* Based on the lisicky-trident transform and cardanobikes register
 * allocation. Reordered within each loop, preserving all dependencies. */
/* Fused dot and inverse adapted from ramosn (#161).
 * SysV. rdi points to four 1120-byte slots. Read only the first 1024
 * bytes of each slot. rdx points to four contiguous z polynomials. rsi is the
 * table described in roots.inc. ymm15 selects bit 15, ymm14
 * holds the pair (128,8191).
 * Single-use root loads are folded into the multiply-add.
 * Reused roots stay in registers across independent butterflies. */
#include "backend.h"
.text
.balign 4
.global MLD_ASM_NAMESPACE(pq_inverse)
MLD_ASM_FN_SYMBOL(pq_inverse)
        .cfi_startproc
        /* Bias both input pointers to reach the first polynomial
         * of each tile with signed byte displacements. */
        leaq 128(%rdi), %r8
        leaq 128(%rdx), %r9
        leaq 3456(%rsi), %rdx
        addq $672, %rsi
        leaq 1152(%rdi), %r10
Lpq_inverse_tiles:
        /* Keep the eight dot vectors in registers. For each column sum
         * P, m = low32(P * q^-1). The low halves of P and m*q
         * match, so subtract the high halves directly. For odd terms
         * offset one input by four bytes and shuffle the other.
         * Prefer the matrix offset when it avoids a split load.
         * No shifted matrix read reaches past its polynomial.
         * Shuffle both final vectors to stay within z.
         * VSHUFPS 0xdd selects the high dwords from two sums as
         * [a1,a3,b1,b3] in each half. The next 0x88/0xdd pair
         * selects [a1,b1,c1,d1] and [a3,b3,c3,d3], completing
         * both the interleave and the next transpose step. */
        vmovdqa 1248(%rdx), %ymm15
        vmovshdup -128(%r8), %ymm11
        vmovdqa 1216(%rdx), %ymm14
        vmovdqa -128(%r8), %ymm10
        vpmuldq -128(%r9), %ymm10, %ymm0
        vmovdqa -96(%r8), %ymm10
        vpmuldq -96(%r9), %ymm10, %ymm2
        vmovdqa 992(%r8), %ymm10
        vpmuldq 896(%r9), %ymm10, %ymm12
        vmovdqa 1024(%r8), %ymm10
        vpmuldq -124(%r9), %ymm11, %ymm1
        vmovshdup -96(%r9), %ymm11
        vpmuldq -92(%r8), %ymm11, %ymm3
        vmovdqu 996(%r8), %ymm11
        vpmuldq 900(%r9), %ymm11, %ymm13
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm12, %ymm0, %ymm0
        vpmuldq 928(%r9), %ymm10, %ymm12
        vmovshdup 928(%r9), %ymm10
        vpaddq %ymm13, %ymm1, %ymm1
        vpmuldq %ymm10, %ymm11, %ymm13
        vmovshdup 2112(%r8), %ymm11
        vmovdqa 2112(%r8), %ymm10
        vpaddq %ymm12, %ymm2, %ymm2
        vpmuldq 1920(%r9), %ymm10, %ymm12
        vmovdqa 2144(%r8), %ymm10
        vpaddq %ymm13, %ymm3, %ymm3
        vpmuldq 1924(%r9), %ymm11, %ymm13
        vmovshdup 1952(%r9), %ymm11
        vpaddq %ymm13, %ymm1, %ymm1
        vpmuldq 2148(%r8), %ymm11, %ymm13
        vmovdqu 3236(%r8), %ymm11
        vpaddq %ymm12, %ymm0, %ymm0
        vpmuldq 1952(%r9), %ymm10, %ymm12
        vmovdqa 3232(%r8), %ymm10
        vpaddq %ymm12, %ymm2, %ymm2
        vpmuldq 2944(%r9), %ymm10, %ymm12
        vmovdqa 3264(%r8), %ymm10
        vpaddq %ymm12, %ymm0, %ymm0
        vpmuldq 2976(%r9), %ymm10, %ymm12
        vpaddq %ymm12, %ymm2, %ymm2
        vpmuldq %ymm2, %ymm14, %ymm12
        vpmuldq %ymm12, %ymm15, %ymm12
        vpsubd %ymm12, %ymm2, %ymm2
        vpaddq %ymm13, %ymm3, %ymm3
        vpmuldq 2948(%r9), %ymm11, %ymm13
        vmovshdup %ymm10, %ymm11
        vmovshdup 2976(%r9), %ymm10
        vpaddq %ymm13, %ymm1, %ymm1
        vpmuldq %ymm10, %ymm11, %ymm13
        vpmuldq %ymm1, %ymm14, %ymm11
        vpmuldq %ymm0, %ymm14, %ymm10
        vpmuldq %ymm10, %ymm15, %ymm10
        vpmuldq %ymm11, %ymm15, %ymm11
        vpaddq %ymm13, %ymm3, %ymm3
        vpmuldq %ymm3, %ymm14, %ymm13
        vpsubd %ymm11, %ymm1, %ymm1
        vmovshdup -64(%r8), %ymm11
        vpmuldq %ymm13, %ymm15, %ymm13
        vpsubd %ymm13, %ymm3, %ymm3
        vshufps $0xdd, %ymm3, %ymm1, %ymm1
        vpmuldq -60(%r9), %ymm11, %ymm3
        vmovshdup -32(%r9), %ymm11
        vpmuldq -28(%r8), %ymm11, %ymm5
        vmovdqu 1060(%r8), %ymm11
        vpmuldq 964(%r9), %ymm11, %ymm13
        vpsubd %ymm10, %ymm0, %ymm0
        vmovdqa -64(%r8), %ymm10
        vshufps $0xdd, %ymm2, %ymm0, %ymm0
        vpmuldq -64(%r9), %ymm10, %ymm2
        vmovdqa -32(%r8), %ymm10
        vpmuldq -32(%r9), %ymm10, %ymm4
        vmovdqa 1056(%r8), %ymm10
        vpmuldq 960(%r9), %ymm10, %ymm12
        vmovdqa 1088(%r8), %ymm10
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm13, %ymm3, %ymm3
        vpaddq %ymm12, %ymm2, %ymm2
        vpmuldq 992(%r9), %ymm10, %ymm12
        vmovshdup 992(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vmovshdup 2176(%r8), %ymm11
        vmovdqa 2176(%r8), %ymm10
        vpaddq %ymm13, %ymm5, %ymm5
        vpmuldq 1988(%r9), %ymm11, %ymm13
        vmovshdup 2016(%r9), %ymm11
        vpaddq %ymm12, %ymm4, %ymm4
        vpmuldq 1984(%r9), %ymm10, %ymm12
        vmovdqa 2208(%r8), %ymm10
        vpaddq %ymm13, %ymm3, %ymm3
        vpmuldq 2212(%r8), %ymm11, %ymm13
        vmovdqu 3300(%r8), %ymm11
        vpaddq %ymm13, %ymm5, %ymm5
        vpmuldq 3012(%r9), %ymm11, %ymm13
        vpaddq %ymm13, %ymm3, %ymm3
        vpaddq %ymm12, %ymm2, %ymm2
        vpmuldq 2016(%r9), %ymm10, %ymm12
        vmovdqa 3296(%r8), %ymm10
        vpaddq %ymm12, %ymm4, %ymm4
        vpmuldq 3008(%r9), %ymm10, %ymm12
        vmovdqa 3328(%r8), %ymm10
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm12, %ymm2, %ymm2
        vpmuldq 3040(%r9), %ymm10, %ymm12
        vmovshdup 3040(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vpmuldq %ymm3, %ymm14, %ymm11
        vpmuldq %ymm2, %ymm14, %ymm10
        vpmuldq %ymm10, %ymm15, %ymm10
        vpmuldq %ymm11, %ymm15, %ymm11
        vpsubd %ymm10, %ymm2, %ymm2
        vmovdqa 0(%r8), %ymm10
        vpsubd %ymm11, %ymm3, %ymm3
        vmovshdup 0(%r8), %ymm11
        vpaddq %ymm13, %ymm5, %ymm5
        vpmuldq %ymm5, %ymm14, %ymm13
        vpmuldq %ymm13, %ymm15, %ymm13
        vpsubd %ymm13, %ymm5, %ymm5
        vshufps $0xdd, %ymm5, %ymm3, %ymm3
        vpmuldq 4(%r9), %ymm11, %ymm5
        vmovshdup 32(%r9), %ymm11
        vpmuldq 36(%r8), %ymm11, %ymm7
        vmovdqu 1124(%r8), %ymm11
        vpmuldq 1028(%r9), %ymm11, %ymm13
        vpaddq %ymm12, %ymm4, %ymm4
        vpmuldq %ymm4, %ymm14, %ymm12
        vpmuldq %ymm12, %ymm15, %ymm12
        vpsubd %ymm12, %ymm4, %ymm4
        vshufps $0xdd, %ymm4, %ymm2, %ymm2
        vpmuldq 0(%r9), %ymm10, %ymm4
        vmovdqa 32(%r8), %ymm10
        vpmuldq 32(%r9), %ymm10, %ymm6
        vmovdqa 1120(%r8), %ymm10
        vpmuldq 1024(%r9), %ymm10, %ymm12
        vmovdqa 1152(%r8), %ymm10
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm13, %ymm5, %ymm5
        vpaddq %ymm12, %ymm4, %ymm4
        vpmuldq 1056(%r9), %ymm10, %ymm12
        vmovshdup 1056(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vmovshdup 2240(%r8), %ymm11
        vmovdqa 2240(%r8), %ymm10
        vpaddq %ymm13, %ymm7, %ymm7
        vpmuldq 2052(%r9), %ymm11, %ymm13
        vmovshdup 2080(%r9), %ymm11
        vpaddq %ymm13, %ymm5, %ymm5
        vpmuldq 2276(%r8), %ymm11, %ymm13
        vmovdqu 3364(%r8), %ymm11
        vpaddq %ymm12, %ymm6, %ymm6
        vpmuldq 2048(%r9), %ymm10, %ymm12
        vmovdqa 2272(%r8), %ymm10
        vpaddq %ymm13, %ymm7, %ymm7
        vpmuldq 3076(%r9), %ymm11, %ymm13
        vpaddq %ymm13, %ymm5, %ymm5
        vpaddq %ymm12, %ymm4, %ymm4
        vpmuldq 2080(%r9), %ymm10, %ymm12
        vmovdqa 3360(%r8), %ymm10
        vpaddq %ymm12, %ymm6, %ymm6
        vpmuldq 3072(%r9), %ymm10, %ymm12
        vmovdqa 3392(%r8), %ymm10
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm12, %ymm4, %ymm4
        vpmuldq 3104(%r9), %ymm10, %ymm12
        vmovshdup 3104(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vpmuldq %ymm5, %ymm14, %ymm11
        vpmuldq %ymm4, %ymm14, %ymm10
        vpmuldq %ymm11, %ymm15, %ymm11
        vpsubd %ymm11, %ymm5, %ymm5
        vmovshdup 64(%r8), %ymm11
        vpaddq %ymm13, %ymm7, %ymm7
        vpmuldq %ymm7, %ymm14, %ymm13
        vpmuldq %ymm13, %ymm15, %ymm13
        vpsubd %ymm13, %ymm7, %ymm7
        vshufps $0xdd, %ymm7, %ymm5, %ymm5
        vpmuldq 68(%r9), %ymm11, %ymm7
        vpmuldq %ymm10, %ymm15, %ymm10
        vpsubd %ymm10, %ymm4, %ymm4
        vmovdqa 64(%r8), %ymm10
        vpaddq %ymm12, %ymm6, %ymm6
        vpmuldq %ymm6, %ymm14, %ymm12
        vpmuldq %ymm12, %ymm15, %ymm12
        vpsubd %ymm12, %ymm6, %ymm6
        vshufps $0xdd, %ymm6, %ymm4, %ymm4
        vpmuldq 64(%r9), %ymm10, %ymm6
        vmovdqa 96(%r8), %ymm10
        vpmuldq 96(%r9), %ymm10, %ymm8
        vmovshdup %ymm10, %ymm11
        vmovshdup 96(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm9
        vmovdqu 1188(%r8), %ymm11
        vmovdqa 1184(%r8), %ymm10
        vpmuldq 1092(%r9), %ymm11, %ymm13
        vpmuldq 1088(%r9), %ymm10, %ymm12
        vmovdqa 1216(%r8), %ymm10
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm13, %ymm7, %ymm7
        vpaddq %ymm12, %ymm6, %ymm6
        vpmuldq 1120(%r9), %ymm10, %ymm12
        vmovshdup 1120(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vmovshdup 2304(%r8), %ymm11
        vmovdqa 2304(%r8), %ymm10
        vpaddq %ymm13, %ymm9, %ymm9
        vpmuldq 2116(%r9), %ymm11, %ymm13
        vpaddq %ymm13, %ymm7, %ymm7
        vpaddq %ymm12, %ymm8, %ymm8
        vpmuldq 2112(%r9), %ymm10, %ymm12
        vmovdqa 2336(%r8), %ymm10
        vmovshdup %ymm10, %ymm11
        vpaddq %ymm12, %ymm6, %ymm6
        vpmuldq 2144(%r9), %ymm10, %ymm12
        vmovshdup 2144(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vmovdqa 3424(%r8), %ymm10
        vmovdqu 3428(%r8), %ymm11
        vpaddq %ymm13, %ymm9, %ymm9
        vpmuldq 3140(%r9), %ymm11, %ymm13
        vmovshdup 3456(%r8), %ymm11
        vpaddq %ymm13, %ymm7, %ymm7
        vpaddq %ymm12, %ymm8, %ymm8
        vpmuldq 3136(%r9), %ymm10, %ymm12
        vmovdqa 3456(%r8), %ymm10
        vpaddq %ymm12, %ymm6, %ymm6
        vpmuldq 3168(%r9), %ymm10, %ymm12
        vmovshdup 3168(%r9), %ymm10
        vpmuldq %ymm10, %ymm11, %ymm13
        vpmuldq %ymm6, %ymm14, %ymm10
        vpmuldq %ymm7, %ymm14, %ymm11
        vpmuldq %ymm10, %ymm15, %ymm10
        vpsubd %ymm10, %ymm6, %ymm6
        vshufps $0x88, %ymm3, %ymm1, %ymm10
        vpmuldq %ymm11, %ymm15, %ymm11
        vpsubd %ymm11, %ymm7, %ymm7
        vpaddq %ymm13, %ymm9, %ymm9
        vpmuldq %ymm9, %ymm14, %ymm13
        vpmuldq %ymm13, %ymm15, %ymm13
        vpsubd %ymm13, %ymm9, %ymm9
        vshufps $0xdd, %ymm9, %ymm7, %ymm7
        vshufps $0x88, %ymm2, %ymm0, %ymm9
        vpaddq %ymm12, %ymm8, %ymm8
        vpmuldq %ymm8, %ymm14, %ymm12
        vmovdqa 1312(%rdx), %ymm14
        vpmuldq %ymm12, %ymm15, %ymm12
        vmovdqa 1280(%rdx), %ymm15
        vpsubd %ymm12, %ymm8, %ymm8
        vshufps $0xdd, %ymm8, %ymm6, %ymm6
        vshufps $0xdd, %ymm2, %ymm0, %ymm8
        vshufps $0xdd, %ymm6, %ymm4, %ymm11
        vshufps $0x88, %ymm6, %ymm4, %ymm2
        vperm2i128 $0x20, %ymm2, %ymm9, %ymm6
        vperm2i128 $0x31, %ymm2, %ymm9, %ymm2
        vshufps $0xdd, %ymm3, %ymm1, %ymm0
        vshufps $0xdd, %ymm7, %ymm5, %ymm4
        vshufps $0x88, %ymm7, %ymm5, %ymm3
        vperm2i128 $0x20, %ymm3, %ymm10, %ymm7
        vperm2i128 $0x31, %ymm3, %ymm10, %ymm1
        vperm2i128 $0x20, %ymm11, %ymm8, %ymm3
        vperm2i128 $0x31, %ymm11, %ymm8, %ymm5
        vperm2i128 $0x20, %ymm4, %ymm0, %ymm8
        vperm2i128 $0x31, %ymm4, %ymm0, %ymm0
        vpsubd %ymm1, %ymm2, %ymm10
        vpsubd %ymm8, %ymm3, %ymm9
        vpxor %ymm15, %ymm9, %ymm9
        vpsubd %ymm7, %ymm6, %ymm4
        vpxor %ymm15, %ymm4, %ymm4
        vpmaddwd 320(%rsi), %ymm4, %ymm12
        vpmaddwd 352(%rsi), %ymm4, %ymm4
        vpaddd %ymm7, %ymm6, %ymm6
        vpmaddwd 384(%rsi), %ymm9, %ymm7
        vpsubd %ymm0, %ymm5, %ymm11
        vpxor %ymm15, %ymm11, %ymm11
        vpxor %ymm15, %ymm10, %ymm10
        vpaddd %ymm1, %ymm2, %ymm1
        vpmaddwd 512(%rsi), %ymm11, %ymm2
        vpaddd %ymm8, %ymm3, %ymm3
        vpmaddwd 448(%rsi), %ymm10, %ymm8
        vpaddd %ymm0, %ymm5, %ymm0
        vpmaddwd 416(%rsi), %ymm9, %ymm5
        vpmaddwd 480(%rsi), %ymm10, %ymm9
        vpmaddwd 544(%rsi), %ymm11, %ymm10
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpaddd %ymm12, %ymm4, %ymm4
        vmovdqa 192(%rsi), %ymm12
        vpxor %ymm15, %ymm2, %ymm2
        vpmaddwd %ymm14, %ymm2, %ymm2
        vpaddd %ymm7, %ymm5, %ymm5
        vpsubd %ymm3, %ymm6, %ymm7
        vpaddd %ymm3, %ymm6, %ymm3
        vmovdqa 256(%rsi), %ymm6
        vpxor %ymm15, %ymm7, %ymm7
        vpaddd %ymm2, %ymm10, %ymm2
        vpsubd %ymm0, %ymm1, %ymm10
        vpxor %ymm15, %ymm10, %ymm10
        vpaddd %ymm0, %ymm1, %ymm0
        vpmaddwd %ymm6, %ymm10, %ymm1
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd %ymm14, %ymm8, %ymm8
        vpaddd %ymm8, %ymm9, %ymm8
        vpsubd %ymm5, %ymm4, %ymm9
        vpaddd %ymm5, %ymm4, %ymm4
        vpxor %ymm15, %ymm9, %ymm9
        vpsubd %ymm2, %ymm8, %ymm11
        vpaddd %ymm2, %ymm8, %ymm2
        vmovdqa 224(%rsi), %ymm8
        vpmaddwd %ymm12, %ymm7, %ymm5
        vpmaddwd %ymm12, %ymm9, %ymm12
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd %ymm6, %ymm11, %ymm6
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd %ymm14, %ymm1, %ymm1
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm14, %ymm5, %ymm5
        vpmaddwd %ymm8, %ymm7, %ymm7
        vpmaddwd %ymm8, %ymm9, %ymm8
        vmovdqa 288(%rsi), %ymm9
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpaddd %ymm12, %ymm8, %ymm8
        vmovdqa 128(%rsi), %ymm12
        vpmaddwd %ymm9, %ymm10, %ymm10
        vpmaddwd %ymm9, %ymm11, %ymm9
        vpaddd %ymm1, %ymm10, %ymm1
        vpaddd %ymm5, %ymm7, %ymm5
        vpsubd %ymm0, %ymm3, %ymm7
        vpxor %ymm15, %ymm7, %ymm7
        vpaddd %ymm0, %ymm3, %ymm0
        vpsubd %ymm1, %ymm5, %ymm10
        vpaddd %ymm1, %ymm5, %ymm1
        vpxor %ymm15, %ymm10, %ymm10
        vpmaddwd %ymm12, %ymm10, %ymm5
        vpmaddwd %ymm12, %ymm7, %ymm3
        vpxor %ymm15, %ymm3, %ymm3
        vpmaddwd %ymm14, %ymm3, %ymm3
        vpaddd %ymm6, %ymm9, %ymm6
        vpsubd %ymm2, %ymm4, %ymm9
        vpxor %ymm15, %ymm9, %ymm9
        vpsubd %ymm6, %ymm8, %ymm11
        vpxor %ymm15, %ymm11, %ymm11
        vpaddd %ymm2, %ymm4, %ymm2
        vpmaddwd %ymm12, %ymm9, %ymm4
        vpaddd %ymm6, %ymm8, %ymm6
        vmovdqa 160(%rsi), %ymm8
        vpmaddwd %ymm12, %ymm11, %ymm12
        vpmaddwd %ymm8, %ymm7, %ymm7
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm14, %ymm5, %ymm5
        vpmaddwd %ymm8, %ymm9, %ymm9
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpaddd %ymm3, %ymm7, %ymm3
        vpunpckldq %ymm2, %ymm0, %ymm7
        vpunpckhdq %ymm2, %ymm0, %ymm0
        vpunpckldq %ymm6, %ymm1, %ymm2
        vpunpckhdq %ymm6, %ymm1, %ymm1
        vpmaddwd %ymm8, %ymm10, %ymm10
        vpxor %ymm15, %ymm4, %ymm4
        vpmaddwd %ymm14, %ymm4, %ymm4
        vpmaddwd %ymm8, %ymm11, %ymm8
        vpaddd %ymm12, %ymm8, %ymm8
        vpaddd %ymm5, %ymm10, %ymm5
        vpaddd %ymm4, %ymm9, %ymm4
        vpunpckldq %ymm4, %ymm3, %ymm6
        vpunpckhdq %ymm4, %ymm3, %ymm3
        vpunpckldq %ymm8, %ymm5, %ymm4
        vpunpckhdq %ymm8, %ymm5, %ymm5
        vpunpcklqdq %ymm2, %ymm7, %ymm8
        vpunpckhqdq %ymm2, %ymm7, %ymm2
        vpunpcklqdq %ymm1, %ymm0, %ymm7
        vpunpckhqdq %ymm1, %ymm0, %ymm0
        vpunpcklqdq %ymm4, %ymm6, %ymm1
        vpunpckhqdq %ymm4, %ymm6, %ymm4
        vpunpcklqdq %ymm5, %ymm3, %ymm6
        vpunpckhqdq %ymm5, %ymm3, %ymm3
        vperm2i128 $0x20, %ymm1, %ymm8, %ymm5
        vperm2i128 $0x31, %ymm1, %ymm8, %ymm1
        vperm2i128 $0x20, %ymm4, %ymm2, %ymm8
        vperm2i128 $0x31, %ymm4, %ymm2, %ymm2
        vperm2i128 $0x20, %ymm6, %ymm7, %ymm4
        vperm2i128 $0x31, %ymm6, %ymm7, %ymm6
        vperm2i128 $0x20, %ymm3, %ymm0, %ymm7
        vperm2i128 $0x31, %ymm3, %ymm0, %ymm0
        vpsubd %ymm7, %ymm4, %ymm9
        vpxor %ymm15, %ymm9, %ymm9
        vpsubd %ymm0, %ymm6, %ymm11
        vpaddd %ymm0, %ymm6, %ymm0
        vpmaddwd -32(%rsi), %ymm9, %ymm6
        vpsubd %ymm2, %ymm1, %ymm10
        vpxor %ymm15, %ymm10, %ymm10
        vpsubd %ymm8, %ymm5, %ymm3
        vpxor %ymm15, %ymm3, %ymm3
        vpmaddwd -128(%rsi), %ymm3, %ymm12
        vpmaddwd -96(%rsi), %ymm3, %ymm3
        vpaddd %ymm8, %ymm5, %ymm5
        vpmaddwd -64(%rsi), %ymm9, %ymm8
        vpmaddwd 32(%rsi), %ymm10, %ymm9
        vpaddd %ymm7, %ymm4, %ymm4
        vpmaddwd 0(%rsi), %ymm10, %ymm7
        vpaddd %ymm2, %ymm1, %ymm1
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd 96(%rsi), %ymm11, %ymm10
        vpmaddwd 64(%rsi), %ymm11, %ymm2
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpaddd %ymm12, %ymm3, %ymm3
        vpbroadcastd -160(%rsi), %ymm12
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpaddd %ymm7, %ymm9, %ymm7
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd %ymm14, %ymm8, %ymm8
        vpaddd %ymm8, %ymm6, %ymm6
        vpsubd %ymm6, %ymm3, %ymm9
        vpxor %ymm15, %ymm9, %ymm9
        vpsubd %ymm4, %ymm5, %ymm8
        vpaddd %ymm6, %ymm3, %ymm3
        vpxor %ymm15, %ymm8, %ymm8
        vpaddd %ymm4, %ymm5, %ymm4
        vpbroadcastd -152(%rsi), %ymm5
        vpmaddwd %ymm12, %ymm8, %ymm6
        vpmaddwd %ymm12, %ymm9, %ymm12
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd %ymm14, %ymm12, %ymm12
        vpxor %ymm15, %ymm2, %ymm2
        vpmaddwd %ymm14, %ymm2, %ymm2
        vpaddd %ymm2, %ymm10, %ymm2
        vpsubd %ymm0, %ymm1, %ymm10
        vpxor %ymm15, %ymm10, %ymm10
        vpaddd %ymm0, %ymm1, %ymm0
        vpmaddwd %ymm5, %ymm10, %ymm1
        vpsubd %ymm2, %ymm7, %ymm11
        vpaddd %ymm2, %ymm7, %ymm2
        vpbroadcastd -156(%rsi), %ymm7
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd %ymm5, %ymm11, %ymm5
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm14, %ymm5, %ymm5
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd %ymm14, %ymm1, %ymm1
        vpmaddwd %ymm7, %ymm8, %ymm8
        vpmaddwd %ymm7, %ymm9, %ymm7
        vpbroadcastd -148(%rsi), %ymm9
        vmovdqa %ymm3, -96(%r8)
        vpmaddwd %ymm9, %ymm10, %ymm10
        vmovdqa %ymm4, -128(%r8)
        vpaddd %ymm6, %ymm8, %ymm6
        vmovdqa %ymm6, -64(%r8)
        vmovdqa %ymm0, 0(%r8)
        vpmaddwd %ymm9, %ymm11, %ymm9
        vpaddd %ymm5, %ymm9, %ymm5
        vmovdqa %ymm2, 32(%r8)
        vmovdqa %ymm5, 96(%r8)
        vpaddd %ymm12, %ymm7, %ymm7
        vmovdqa %ymm7, -32(%r8)
        vpaddd %ymm1, %ymm10, %ymm1
        vmovdqa %ymm1, 64(%r8)
        addq $256, %r8
        addq $256, %r9
        addq $736, %rsi
        cmpq %r10, %r8
        jne Lpq_inverse_tiles
        vzeroupper
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_inverse)

/* The last two layers. SysV: rdi is the first slot and rsi the table.
 * The caller decodes t1 between the two passes, once the dot product
 * has released the other three slots. */
.balign 4
.global MLD_ASM_NAMESPACE(pq_wide)
MLD_ASM_FN_SYMBOL(pq_wide)
        .cfi_startproc
        leaq 3456(%rsi), %rdx
        vmovdqa 1312(%rdx), %ymm14
        vmovdqa 1280(%rdx), %ymm15
        xorl %eax, %eax
Lpq_inverse_wide:
        /* The low pair in each group at stride 64 needs the scaled
         * root. The high pair already received the scale at stride 32. */
        vmovdqa 0(%rdi,%rax), %ymm0
        vmovdqa 128(%rdi,%rax), %ymm1
        vmovdqa 256(%rdi,%rax), %ymm2
        vmovdqa 384(%rdi,%rax), %ymm3
        vmovdqa 512(%rdi,%rax), %ymm4
        vmovdqa 640(%rdi,%rax), %ymm5
        vmovdqa 768(%rdi,%rax), %ymm6
        vmovdqa 896(%rdi,%rax), %ymm7
        vpsubd %ymm1, %ymm0, %ymm8
        vpxor %ymm15, %ymm8, %ymm8
        vpaddd %ymm1, %ymm0, %ymm0
        vpmaddwd 192(%rsi), %ymm8, %ymm1
        vpsubd %ymm3, %ymm2, %ymm9
        vpxor %ymm15, %ymm9, %ymm9
        vpsubd %ymm5, %ymm4, %ymm10
        vpxor %ymm15, %ymm10, %ymm10
        vpsubd %ymm7, %ymm6, %ymm11
        vpmaddwd 224(%rsi), %ymm8, %ymm8
        vpaddd %ymm3, %ymm2, %ymm2
        vpmaddwd 256(%rsi), %ymm9, %ymm3
        vpaddd %ymm5, %ymm4, %ymm4
        vpmaddwd 320(%rsi), %ymm10, %ymm5
        vpaddd %ymm7, %ymm6, %ymm6
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd 384(%rsi), %ymm11, %ymm7
        vpxor %ymm15, %ymm1, %ymm1
        vpmaddwd %ymm14, %ymm1, %ymm1
        vpxor %ymm15, %ymm3, %ymm3
        vpmaddwd %ymm14, %ymm3, %ymm3
        vpaddd %ymm1, %ymm8, %ymm1
        vpmaddwd 288(%rsi), %ymm9, %ymm8
        vpmaddwd 352(%rsi), %ymm10, %ymm9
        vpmaddwd 416(%rsi), %ymm11, %ymm10
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm14, %ymm5, %ymm5
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpaddd %ymm3, %ymm8, %ymm3
        vpsubd %ymm2, %ymm0, %ymm8
        vpaddd %ymm2, %ymm0, %ymm0
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd 4480(%rsi), %ymm8, %ymm2
        vpaddd %ymm5, %ymm9, %ymm5
        vpsubd %ymm3, %ymm1, %ymm9
        vpaddd %ymm3, %ymm1, %ymm1
        vpxor %ymm15, %ymm9, %ymm9
        vpmaddwd 64(%rsi), %ymm9, %ymm3
        vpaddd %ymm7, %ymm10, %ymm7
        vpsubd %ymm6, %ymm4, %ymm10
        vpmaddwd 4512(%rsi), %ymm8, %ymm8
        vpaddd %ymm6, %ymm4, %ymm4
        vpsubd %ymm7, %ymm5, %ymm11
        vpaddd %ymm7, %ymm5, %ymm5
        vpmaddwd 96(%rsi), %ymm9, %ymm9
        vpxor %ymm15, %ymm10, %ymm10
        vpmaddwd 4544(%rsi), %ymm10, %ymm6
        vpmaddwd 4576(%rsi), %ymm10, %ymm10
        vpxor %ymm15, %ymm11, %ymm11
        vpmaddwd 128(%rsi), %ymm11, %ymm7
        vpmaddwd 160(%rsi), %ymm11, %ymm11
        vpsubd %ymm4, %ymm0, %ymm12
        vpaddd %ymm4, %ymm0, %ymm0
        vpsubd %ymm5, %ymm1, %ymm13
        vpxor %ymm15, %ymm2, %ymm2
        vpmaddwd %ymm14, %ymm2, %ymm2
        vpaddd %ymm5, %ymm1, %ymm1
        vpxor %ymm15, %ymm3, %ymm3
        vpmaddwd %ymm14, %ymm3, %ymm3
        vpxor %ymm15, %ymm0, %ymm0
        vpmaddwd 448(%rsi), %ymm0, %ymm4
        vpxor %ymm15, %ymm12, %ymm12
        vpmaddwd 0(%rsi), %ymm12, %ymm5
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpmaddwd 480(%rsi), %ymm0, %ymm0
        vpaddd %ymm2, %ymm8, %ymm2
        vpaddd %ymm3, %ymm9, %ymm3
        vpmaddwd 32(%rsi), %ymm12, %ymm12
        vpxor %ymm15, %ymm13, %ymm13
        vpaddd %ymm6, %ymm10, %ymm6
        vpmaddwd 4608(%rsi), %ymm13, %ymm10
        vpsubd %ymm6, %ymm2, %ymm8
        vpaddd %ymm6, %ymm2, %ymm2
        vpaddd %ymm7, %ymm11, %ymm7
        vpmaddwd 4640(%rsi), %ymm13, %ymm13
        vpsubd %ymm7, %ymm3, %ymm9
        vpaddd %ymm7, %ymm3, %ymm3
        vpxor %ymm15, %ymm8, %ymm8
        vpmaddwd 4608(%rsi), %ymm8, %ymm6
        vpmaddwd 4640(%rsi), %ymm8, %ymm8
        vpxor %ymm15, %ymm9, %ymm9
        vpmaddwd 4608(%rsi), %ymm9, %ymm7
        vpmaddwd 4640(%rsi), %ymm9, %ymm9
        vpxor %ymm15, %ymm4, %ymm4
        vpmaddwd %ymm14, %ymm4, %ymm4
        vpxor %ymm15, %ymm5, %ymm5
        vpmaddwd %ymm14, %ymm5, %ymm5
        vpxor %ymm15, %ymm10, %ymm10
        vpmaddwd %ymm14, %ymm10, %ymm10
        vpaddd 128(%rdx,%rax), %ymm1, %ymm1
        vpaddd 256(%rdx,%rax), %ymm2, %ymm2
        vpaddd 384(%rdx,%rax), %ymm3, %ymm3
        vpxor %ymm15, %ymm6, %ymm6
        vpmaddwd %ymm14, %ymm6, %ymm6
        vpaddd %ymm4, %ymm0, %ymm0
        vpaddd 0(%rdx,%rax), %ymm0, %ymm0
        vpaddd %ymm5, %ymm12, %ymm12
        vpaddd 512(%rdx,%rax), %ymm12, %ymm12
        vpxor %ymm15, %ymm7, %ymm7
        vpmaddwd %ymm14, %ymm7, %ymm7
        vpaddd %ymm10, %ymm13, %ymm13
        vpaddd 640(%rdx,%rax), %ymm13, %ymm13
        vpaddd %ymm6, %ymm8, %ymm8
        vpaddd 768(%rdx,%rax), %ymm8, %ymm8
        vpaddd %ymm7, %ymm9, %ymm9
        vpaddd 896(%rdx,%rax), %ymm9, %ymm9
        vmovdqa %ymm0, 0(%rdi,%rax)
        vmovdqa %ymm1, 128(%rdi,%rax)
        vmovdqa %ymm2, 256(%rdi,%rax)
        vmovdqa %ymm3, 384(%rdi,%rax)
        vmovdqa %ymm12, 512(%rdi,%rax)
        vmovdqa %ymm13, 640(%rdi,%rax)
        vmovdqa %ymm8, 768(%rdi,%rax)
        vmovdqa %ymm9, 896(%rdi,%rax)
        addq $32, %rax
        cmpq $128, %rax
        jne Lpq_inverse_wide
        vzeroupper
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_wide)
#if defined(__ELF__)
.section .note.GNU-stack,"",%progbits
#endif
