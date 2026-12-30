/*
 * Copyright (c) The mlkem-native project authors
 * Copyright (c) The mldsa-native project authors
 * SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT
 */
/* Four interleaved SHAKE states, SysV ABI.
 * rdi is a 32-byte aligned array of 25 vectors. rsi and rdx
 * point to the round constants and the byte shuffle masks.
 * rcx points to eight matrix slots and a scratch block.
 * r8 points to sets of four public byte offsets from rcx.
 * Matrix streams emit 56 candidates from 21 rate words.
 * The seventh argument is the public permutation count (1..5).
 * r9 is NULL or points to that many SHAKE256 blocks for lane 0.
 * Optional argument 8 supplies the fifth state.
 * Twelve scalar rounds per tick, based on cardanobikes #164.
 * The two buffers of 25 words alternate. An even number of rounds
 * leaves the answer in the original buffer at every tick.
 * The four complete states are available in rdi on return. */
#include "backend.h"

#if defined(MLD_SYS_X86_64_AVX2) && \
    defined(MLD_FIPS202_X86_64_NEED_X4_AVX2) && \
    !defined(MLD_CONFIG_MULTILEVEL_NO_SHARED)

/* The vector banks carry eight live words across round
 * boundaries. Low-numbered r/m operands favor two-byte VEX
 * prefixes. Each round computes rows 0,1,3,2,4. */
.text
.balign 4
.global MLD_ASM_NAMESPACE(stream_avx2)
MLD_ASM_FN_SYMBOL(stream_avx2)

        .cfi_startproc
        pushq %rbx
        .cfi_adjust_cfa_offset 8
        pushq %rbp
        .cfi_adjust_cfa_offset 8
        pushq %r12
        .cfi_adjust_cfa_offset 8
        pushq %r13
        .cfi_adjust_cfa_offset 8
        pushq %r14
        .cfi_adjust_cfa_offset 8
        pushq %r15
        .cfi_adjust_cfa_offset 8
        movq %rsp, %r11
        .cfi_def_cfa_register %r11
        andq $-0x20, %rsp
        /* This leaf uses the 128-byte SysV red zone for four
         * vectors, keeping the first eight slots in disp8 range. */
        subq $576, %rsp
        /* RIP-relative shuffle masks free rdx for scalar theta.
         * The scalar and vector constants share rsi, freeing r11. */
        movq %rdx, 536(%rsp)
        movq 64(%r11), %r14
        /* Preserve the null marker used by the plain path. */
        testq %r14, %r14
        je Lcq_plain
        addq $96, %r14
Lcq_plain:
        leaq 200(%r14), %r15
        movl 56(%r11), %eax
        movl %eax, 480(%rsp)
        /* Six saved registers and the return address put the CFA
         * at *(rsp+504)+56. */
        movq %r11, 504(%rsp)
        .cfi_escape 0x0f, 6, 0x77, 0xf8, 0x03, 0x06, 0x23, 56
        vmovdqa 704(%rdi), %ymm7
        vmovdqa 736(%rdi), %ymm15
        vmovdqa 768(%rdi), %ymm6
        /* Columns 0 and 1 start with words 20 and 21. Columns
         * 2..4 start with words 17..19 XOR words 22..24. */
        vmovdqa 640(%rdi), %ymm8
        vmovdqa 672(%rdi), %ymm9
        vpxor 544(%rdi), %ymm7, %ymm1
        vpxor 576(%rdi), %ymm15, %ymm2
        vpxor 608(%rdi), %ymm6, %ymm3
        testq %r9, %r9
        je Lpq_continue_squeeze
Lpq_continue_absorb:
        movq %r8, 488(%rsp)
        movq %r9, 496(%rsp)
        vmovq 0(%r9), %xmm10
        vpxor 0(%rdi), %ymm10, %ymm10
        vmovdqa %ymm10, 0(%rdi)
        vpxor %ymm10, %ymm8, %ymm12
        vmovq 8(%r9), %xmm0
        vpxor 32(%rdi), %ymm0, %ymm0
        vmovdqa %ymm0, 32(%rdi)
        vpxor %ymm0, %ymm9, %ymm13
        vmovq 16(%r9), %xmm11
        vpxor 64(%rdi), %ymm11, %ymm11
        vmovdqa %ymm11, 64(%rdi)
        vpxor %ymm1, %ymm11, %ymm1
        vmovq 24(%r9), %xmm10
        vpxor 96(%rdi), %ymm10, %ymm10
        vmovdqa %ymm10, 96(%rdi)
        vpxor %ymm2, %ymm10, %ymm2
        vmovq 32(%r9), %xmm0
        vpxor 128(%rdi), %ymm0, %ymm0
        vmovdqa %ymm0, 128(%rdi)
        vpxor %ymm0, %ymm3, %ymm3
        vmovq 40(%r9), %xmm8
        vpxor 160(%rdi), %ymm8, %ymm8
        vmovdqa %ymm8, 160(%rdi)
        vpxor %ymm8, %ymm12, %ymm12
        vmovq 48(%r9), %xmm9
        vpxor 192(%rdi), %ymm9, %ymm9
        vmovdqa %ymm9, 192(%rdi)
        vpxor %ymm9, %ymm13, %ymm13
        vmovq 56(%r9), %xmm10
        vpxor 224(%rdi), %ymm10, %ymm10
        vmovdqa %ymm10, 224(%rdi)
        vpxor %ymm1, %ymm10, %ymm1
        vmovq 64(%r9), %xmm0
        vpxor 256(%rdi), %ymm0, %ymm0
        vmovdqa %ymm0, 256(%rdi)
        vpxor %ymm0, %ymm2, %ymm2
        vmovq 72(%r9), %xmm11
        vpxor 288(%rdi), %ymm11, %ymm11
        vmovdqa %ymm11, 288(%rdi)
        vpxor %ymm3, %ymm11, %ymm3
        /* Words 10..12 stay in registers until the first rho. */
        vmovq 80(%r9), %xmm8
        vpxor 320(%rdi), %ymm8, %ymm14
        vpxor %ymm14, %ymm12, %ymm12
        vmovq 88(%r9), %xmm9
        vpxor 352(%rdi), %ymm9, %ymm5
        vpxor %ymm5, %ymm13, %ymm13
        vmovq 96(%r9), %xmm10
        vpxor 384(%rdi), %ymm10, %ymm4
        vpxor %ymm4, %ymm1, %ymm1
        vmovq 104(%r9), %xmm0
        vpxor 416(%rdi), %ymm0, %ymm0
        vmovdqa %ymm0, 416(%rdi)
        vpxor %ymm0, %ymm2, %ymm2
        vmovq 112(%r9), %xmm11
        vpxor 448(%rdi), %ymm11, %ymm11
        vmovdqa %ymm11, 448(%rdi)
        vpxor %ymm3, %ymm11, %ymm3
        vmovq 120(%r9), %xmm8
        vpxor 480(%rdi), %ymm8, %ymm8
        vmovdqa %ymm8, 480(%rdi)
        vpxor %ymm8, %ymm12, %ymm12
        vmovq 128(%r9), %xmm9
        vpxor 512(%rdi), %ymm9, %ymm9
        vmovdqa %ymm9, 512(%rdi)
        vpxor %ymm9, %ymm13, %ymm13
        jmp Lpq_shared
Lpq_continue_squeeze:
        movq %r8, 488(%rsp)
        movq %r9, 496(%rsp)
        vpxor 0(%rdi), %ymm8, %ymm12
        vpxor 32(%rdi), %ymm9, %ymm13
        vpxor 64(%rdi), %ymm1, %ymm1
        vpxor 96(%rdi), %ymm2, %ymm2
        vpxor 128(%rdi), %ymm3, %ymm3
        vpxor 160(%rdi), %ymm12, %ymm12
        vpxor 192(%rdi), %ymm13, %ymm13
        vpxor 224(%rdi), %ymm1, %ymm1
        vpxor 256(%rdi), %ymm2, %ymm2
        vpxor 288(%rdi), %ymm3, %ymm3
        vmovdqa 320(%rdi), %ymm14
        vpxor %ymm14, %ymm12, %ymm12
        vmovdqa 352(%rdi), %ymm5
        vpxor %ymm5, %ymm13, %ymm13
        vmovdqa 384(%rdi), %ymm4
        vpxor %ymm4, %ymm1, %ymm1
        vpxor 416(%rdi), %ymm2, %ymm2
        vpxor 448(%rdi), %ymm3, %ymm3
        vpxor 480(%rdi), %ymm12, %ymm12
        vpxor 512(%rdi), %ymm13, %ymm13
Lpq_shared:
        leaq 1056(%rsi), %r10

/* A uniform bit rotation commutes with theta, pi and chi.
 * Add 36 then 44 to the rho offsets, rotate iota accordingly.
 * The cumulative rotation is zero mod 64 after 24 rounds. */
        /* Prime the first theta here. Both loop bodies now
         * finish the next theta before testing the loop bound.
         * The last one supplies D0..4 to the output round. */
        vpsrlq $63, %ymm13, %ymm11
        vpaddq %ymm13, %ymm13, %ymm8
        vpaddq %ymm2, %ymm2, %ymm10
        vpaddq %ymm1, %ymm1, %ymm9
        vpaddq %ymm3, %ymm3, %ymm0
        vpor %ymm11, %ymm8, %ymm8
        vpsrlq $63, %ymm1, %ymm11
        vpor %ymm11, %ymm9, %ymm9
        vpsrlq $63, %ymm2, %ymm11
        vpxor %ymm12, %ymm9, %ymm9
        vpxor %ymm3, %ymm8, %ymm8
        vpor %ymm11, %ymm10, %ymm10
        vpsrlq $63, %ymm3, %ymm11
        vpor %ymm0, %ymm11, %ymm0
        vpsrlq $63, %ymm12, %ymm11
        vpaddq %ymm12, %ymm12, %ymm12
        vpxor %ymm13, %ymm10, %ymm10
        vpor %ymm11, %ymm12, %ymm11
        vpxor %ymm2, %ymm11, %ymm11
        vpxor %ymm1, %ymm0, %ymm0
        /* Prime the additional register carries. */
        vmovdqa 576(%rdi), %ymm12
        vmovdqa 640(%rdi), %ymm13
        /* Bias the vector addresses. During the inner rounds the
         * scalar path can use offsets -64..-33 and 288..319 because
         * the corresponding vector words remain in registers. */
        movq %r10, 520(%rsp)
        addq $128, %rdi
        movq %rcx, 512(%rsp)
        testq %r14, %r14
        je Lpq_bases
        /* Carry the final chi row into theta. All 12 scalar rounds
         * are interleaved with the two alternating AVX2 rounds. */
        movq 64(%r14), %rbx
        movq 72(%r14), %rbp
        movq 80(%r14), %r12
        movq 88(%r14), %r13
        movq 96(%r14), %r8
        xorq -96(%r14), %rbx
        xorq -56(%r14), %rbx
        xorq 32(%r14), %rbp
        xorq 40(%r14), %r12
        xorq 48(%r14), %r13
        jmp Lcq_first
Lcq_second:
        vpxor %ymm0, %ymm12, %ymm3
        vpxor %ymm6, %ymm11, %ymm6
        vpxor %ymm4, %ymm10, %ymm2
        movq -88(%r14), %rbx
        vpxor -128(%rsp), %ymm8, %ymm4
        vpsrlq $63, %ymm3, %ymm12
        xorq %r10, %rbx
        vpaddq %ymm3, %ymm3, %ymm3
        vpxor -96(%rsp), %ymm9, %ymm1
        rolq $1, %rbx
        vpor %ymm3, %ymm12, %ymm3
        vpsrlq $6, %ymm6, %ymm12
        movq -40(%r14), %rbp
        vpsllq $58, %ymm6, %ymm6
        vpor %ymm6, %ymm12, %ymm6
        xorq %rcx, %rbp
        vpsrlq $20, %ymm4, %ymm12
        vpsllq $44, %ymm4, %ymm4
        rorq $58, %rbp
        vpor %ymm4, %ymm12, %ymm12
        vpandn %ymm12, %ymm6, %ymm4
        movq 8(%r14), %r12
        vpxor %ymm3, %ymm4, %ymm4
        vmovdqa %ymm4, -32(%rdi)
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+64(%rip), %ymm1, %ymm4
        xorq %rdx, %r12
        vpandn %ymm4, %ymm12, %ymm1
        vpxor %ymm1, %ymm6, %ymm1
        rorq $39, %r12
        vpandn %ymm6, %ymm3, %ymm6
        vmovdqa %ymm1, 0(%rdi)
        movq 56(%r14), %r13
        vpsrlq $41, %ymm2, %ymm1
        vpsllq $23, %ymm2, %ymm2
        xorq %r9, %r13
        vpor %ymm1, %ymm2, %ymm1
        vpandn %ymm1, %ymm4, %ymm2
        rorq $56, %r13
        vpxor %ymm1, %ymm6, %ymm6
        vpxor %ymm2, %ymm12, %ymm12
        movq 64(%r14), %r8
        vpandn %ymm3, %ymm1, %ymm2
        vpxor 32(%rsp), %ymm9, %ymm1
        xorq %r11, %r8
        vpxor %ymm7, %ymm10, %ymm3
        vpxor 0(%rsp), %ymm11, %ymm7
        vmovdqa %ymm6, -64(%rdi)
        rorq $46, %r8
        vpxor %ymm8, %ymm14, %ymm6
        vpxor -32(%rsp), %ymm0, %ymm14
        andnq %r12, %rbp, %rax
        vpxor %ymm4, %ymm2, %ymm2
        vpsrlq $17, %ymm6, %ymm4
        xorq %rbx, %rax
        vpsllq $47, %ymm6, %ymm6
        vpor %ymm4, %ymm6, %ymm6
        movq %rax, -16(%r15)
        vpsrlq $39, %ymm1, %ymm4
        vpsllq $25, %ymm1, %ymm1
        andnq %r13, %r12, %rax
        vpor %ymm1, %ymm4, %ymm4
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+0(%rip), %ymm14, %ymm14
        xorq %rbp, %rax
        vpandn %ymm4, %ymm6, %ymm1
        vpxor %ymm1, %ymm7, %ymm1
        movq %rax, -8(%r15)
        vpxor 32(%rsi), %ymm12, %ymm12
        vmovdqa %ymm2, -96(%rdi)
        vpxor %ymm1, %ymm2, %ymm2
        andnq %r8, %r13, %rax
        vmovdqa %ymm1, 64(%rdi)
        vpsrlq $23, %ymm3, %ymm1
        xorq %r12, %rax
        vpsllq $41, %ymm3, %ymm3
        vpor %ymm1, %ymm3, %ymm1
        movq %rax, 0(%r15)
        vpandn %ymm1, %ymm4, %ymm3
        vpxor %ymm6, %ymm3, %ymm3
        andnq %rbx, %r8, %rax
        vpandn %ymm6, %ymm7, %ymm6
        vpxor %ymm6, %ymm14, %ymm6
        xorq %r13, %rax
        vmovdqa %ymm3, 96(%rdi)
        vpandn %ymm14, %ymm1, %ymm3
        movq %rax, 8(%r15)
        vpxor %ymm4, %ymm3, %ymm4
        vpandn %ymm7, %ymm14, %ymm3
        andnq %rbp, %rbx, %rax
        vpxor %ymm5, %ymm9, %ymm14
        vpxor %ymm6, %ymm12, %ymm7
        vpxor %ymm1, %ymm3, %ymm3
        xorq %r8, %rax
        vpxor 96(%rsp), %ymm8, %ymm1
        vmovdqa %ymm6, 32(%rdi)
        movq %rax, 16(%r15)
        vpxor %ymm0, %ymm15, %ymm6
        vpxor 64(%rsp), %ymm11, %ymm15
        movq -64(%r14), %rbx
        vpsrlq $28, %ymm6, %ymm5
        vpsllq $36, %ymm6, %ymm6
        xorq %r9, %rbx
        vpor %ymm5, %ymm6, %ymm6
        vpsrlq $57, %ymm15, %ymm5
        rorq $37, %rbx
        vpsllq $7, %ymm15, %ymm15
        vpor %ymm5, %ymm15, %ymm15
        movq -56(%r14), %rbp
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+32(%rip), %ymm1, %ymm5
        vpsrlq $10, %ymm14, %ymm1
        xorq %r11, %rbp
        vpsllq $54, %ymm14, %ymm14
        vpor %ymm1, %ymm14, %ymm1
        vmovdqa %ymm12, -128(%rdi)
        rorq $28, %rbp
        vpxor 128(%rsp), %ymm10, %ymm12
        vpsrlq $5, %ymm12, %ymm14
        movq -8(%r14), %r12
        vpsllq $59, %ymm12, %ymm12
        vpor %ymm12, %ymm14, %ymm12
        xorq %r10, %r12
        vpandn %ymm5, %ymm15, %ymm14
        vpxor %ymm6, %ymm14, %ymm14
        rorq $54, %r12
        vmovdqa %ymm3, 160(%rdi)
        vmovdqa %ymm14, 480(%rdi)
        movq 40(%r14), %r13
        vpxor %ymm3, %ymm14, %ymm14
        vpandn %ymm1, %ymm5, %ymm3
        xorq %rcx, %r13
        vpxor %ymm3, %ymm15, %ymm3
        vpxor %ymm3, %ymm7, %ymm7
        rorq $49, %r13
        vmovdqa %ymm3, 352(%rdi)
        vpandn %ymm12, %ymm1, %ymm3
        vpxor %ymm5, %ymm3, %ymm5
        movq 88(%r14), %r8
        vpandn %ymm6, %ymm12, %ymm3
        vpxor %ymm1, %ymm3, %ymm1
        xorq %rdx, %r8
        vmovdqa %ymm1, 416(%rdi)
        vpandn %ymm15, %ymm6, %ymm1
        rorq $8, %r8
        vpxor 256(%rsp), %ymm11, %ymm6
        vpxor 160(%rsp), %ymm9, %ymm15
        andnq %rbp, %rbx, %rax
        vpxor %ymm1, %ymm12, %ymm12
        vpxor %ymm13, %ymm8, %ymm1
        xorq %r8, %rax
        vpsrlq $12, %ymm6, %ymm13
        vpsllq $52, %ymm6, %ymm6
        movq %rax, 56(%r15)
        vpor %ymm6, %ymm13, %ymm13
        vpsrlq $2, %ymm1, %ymm6
        andnq %r12, %rbp, %rax
        vpsllq $62, %ymm1, %ymm1
        vpor %ymm1, %ymm6, %ymm6
        xorq %rbx, %rax
        vpsrlq $19, %ymm15, %ymm1
        vpsllq $45, %ymm15, %ymm15
        vpor %ymm1, %ymm15, %ymm1
        movq %rax, 24(%r15)
        vpxor %ymm5, %ymm2, %ymm2
        vpxor %ymm4, %ymm12, %ymm3
        andnq %r13, %r12, %rax
        vpxor 448(%rsp), %ymm9, %ymm9
        vmovdqa %ymm5, 384(%rdi)
        xorq %rax, %rbp
        vpxor 192(%rsp), %ymm10, %ymm5
        vpsrlq $14, %ymm5, %ymm15
        movq %rbp, 32(%r15)
        vpsllq $50, %ymm5, %ymm5
        vpor %ymm5, %ymm15, %ymm5
        andnq %r8, %r13, %rax
        vpxor 320(%rsp), %ymm10, %ymm10
        vmovdqa %ymm4, 128(%rdi)
        xorq %rax, %r12
        vpxor 224(%rsp), %ymm0, %ymm4
        vpsrlq $59, %ymm4, %ymm15
        movq %r12, 40(%r15)
        vpsllq $5, %ymm4, %ymm4
        vpor %ymm4, %ymm15, %ymm4
        vpandn %ymm1, %ymm6, %ymm15
        andnq %rbx, %r8, %rax
        vpxor %ymm13, %ymm15, %ymm15
        vpxor 352(%rsp), %ymm0, %ymm0
        xorq %rax, %r13
        vmovdqa %ymm15, 288(%rdi)
        vpxor %ymm3, %ymm15, %ymm15
        movq %r13, 48(%r15)
        vpandn %ymm5, %ymm1, %ymm3
        vpxor %ymm6, %ymm3, %ymm3
        xorq -80(%r14), %rcx
        vmovdqa %ymm3, 320(%rdi)
        vpxor %ymm3, %ymm14, %ymm3
        rorq $2, %rcx
        vpandn %ymm4, %ymm5, %ymm14
        vpxor %ymm1, %ymm14, %ymm14
        xorq -32(%r14), %rdx
        vpandn %ymm13, %ymm4, %ymm1
        vpxor %ymm1, %ymm5, %ymm5
        rorq $9, %rdx
        vpxor %ymm5, %ymm2, %ymm1
        vpandn %ymm6, %ymm13, %ymm2
        vpxor %ymm4, %ymm2, %ymm4
        xorq 16(%r14), %r9
        vpxor -64(%rdi), %ymm4, %ymm13
        vpxor 416(%rsp), %ymm8, %ymm6
        rorq $25, %r9
        vpxor -32(%rdi), %ymm15, %ymm2
        vpxor 96(%rdi), %ymm13, %ymm15
        xorq 24(%r14), %r11
        vpxor 384(%rsp), %ymm11, %ymm13
        vpsrlq $22, %ymm10, %ymm11
        rorxq $23, %r11, %rax
        vpsllq $42, %ymm10, %ymm10
        vpsllq $35, %ymm0, %ymm8
        xorq 72(%r14), %r10
        vpor %ymm11, %ymm10, %ymm11
        vpsrlq $29, %ymm0, %ymm10
        rorq $62, %r10
        vpsrlq $45, %ymm13, %ymm0
        vpsllq $19, %ymm13, %ymm13
        andnq %r9, %rdx, %rbx
        vpor %ymm10, %ymm8, %ymm8
        vpsrlq $43, %ymm6, %ymm10
        vpsllq $21, %ymm6, %ymm6
        xorq %rcx, %rbx
        vpor %ymm0, %ymm13, %ymm0
        vpsrlq $18, %ymm9, %ymm13
        movq %rbx, 64(%r15)
        vpsllq $46, %ymm9, %ymm9
        vpor %ymm6, %ymm10, %ymm6
        andnq %rax, %r9, %r11
        vpor %ymm13, %ymm9, %ymm10
        vpandn %ymm0, %ymm8, %ymm13
        xorq %rdx, %r11
        vpxor 416(%rdi), %ymm15, %ymm15
        vpxor %ymm11, %ymm13, %ymm13
        movq %r11, 72(%r15)
        vpxor %ymm7, %ymm14, %ymm7
        vpxor %ymm7, %ymm13, %ymm9
        xorq %r11, %rbp
        vpandn %ymm6, %ymm0, %ymm7
        vpxor %ymm7, %ymm8, %ymm7
        andnq %r10, %rax, %r11
        vpxor 0(%rdi), %ymm3, %ymm3
        vpxor %ymm1, %ymm7, %ymm1
        vmovdqa %ymm7, 544(%rdi)
        xorq %r9, %r11
        vpandn %ymm10, %ymm6, %ymm7
        vpxor %ymm0, %ymm7, %ymm7
        movq %r11, 80(%r15)
        vpxor %ymm7, %ymm15, %ymm0
        vpandn %ymm11, %ymm10, %ymm15
        xorq %r11, %r12
        vpandn %ymm8, %ymm11, %ymm11
        vpxor %ymm6, %ymm15, %ymm15
        andnq %rcx, %r10, %r11
        vpxor %ymm10, %ymm11, %ymm6
        vpxor %ymm2, %ymm15, %ymm2
        xorq %rax, %r11
        vpxor %ymm6, %ymm3, %ymm8
        vpaddq %ymm2, %ymm2, %ymm10
        movq %r11, 88(%r15)
        vpsrlq $63, %ymm2, %ymm3
        vpsrlq $63, %ymm9, %ymm11
        xorq %r11, %r13
        vpor %ymm3, %ymm10, %ymm3
        vpxor %ymm1, %ymm3, %ymm10
        vpaddq %ymm9, %ymm9, %ymm3
        andnq %rdx, %rcx, %r8
        vpor %ymm3, %ymm11, %ymm3
        vpxor %ymm2, %ymm3, %ymm11
        xorq %r10, %r8
        vpsrlq $63, %ymm0, %ymm3
        vpaddq %ymm0, %ymm0, %ymm2
        movq %r8, 96(%r15)
        vpor %ymm3, %ymm2, %ymm3
        vpsrlq $63, %ymm8, %ymm2
        movq %r14, %rax
        vpxor %ymm3, %ymm9, %ymm9
        vpaddq %ymm8, %ymm8, %ymm3
        movq %r15, %r14
        vpor %ymm2, %ymm3, %ymm2
        vpxor %ymm0, %ymm2, %ymm0
        movq %rax, %r15
        vpsrlq $63, %ymm1, %ymm2
        vpaddq %ymm1, %ymm1, %ymm1
        xorq -96(%r14), %rbx
        vpor %ymm1, %ymm2, %ymm1
        vpxor %ymm1, %ymm8, %ymm8
        xorq -56(%r14), %rbx
        addq $96, %rsi
Lcq_first:
        vpxor %ymm6, %ymm11, %ymm3
        vpxor %ymm0, %ymm12, %ymm1
        vpxor %ymm4, %ymm10, %ymm6
        xorq -16(%r14), %rbx
        vpxor -128(%rdi), %ymm8, %ymm2
        vpsrlq $7, %ymm1, %ymm4
        xorq 24(%r14), %rbx
        vpsllq $57, %ymm1, %ymm1
        vpxor 64(%rdi), %ymm9, %ymm12
        vpor %ymm1, %ymm4, %ymm1
        xorq -88(%r14), %rbp
        vpsrlq $14, %ymm3, %ymm4
        vpsllq $50, %ymm3, %ymm3
        xorq -48(%r14), %rbp
        vpor %ymm4, %ymm3, %ymm3
        vpsrlq $28, %ymm2, %ymm4
        xorq -8(%r14), %rbp
        vpsllq $36, %ymm2, %ymm2
        vpor %ymm4, %ymm2, %ymm2
        vpandn %ymm2, %ymm3, %ymm4
        xorq -80(%r14), %r12
        vpxor %ymm1, %ymm4, %ymm4
        vmovdqa %ymm4, -32(%rsp)
        xorq -40(%r14), %r12
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+32(%rip), %ymm12, %ymm4
        vpandn %ymm4, %ymm2, %ymm12
        xorq 0(%r14), %r12
        vpxor %ymm3, %ymm12, %ymm12
        vmovdqa %ymm12, 64(%rsp)
        vpsrlq $49, %ymm6, %ymm12
        xorq -72(%r14), %r13
        vpsllq $15, %ymm6, %ymm6
        vpor %ymm6, %ymm12, %ymm6
        xorq -32(%r14), %r13
        vpandn %ymm6, %ymm4, %ymm12
        vpxor %ymm2, %ymm12, %ymm2
        xorq 8(%r14), %r13
        vpxor 0(%rsi), %ymm2, %ymm12
        vpandn %ymm1, %ymm6, %ymm2
        vpandn %ymm3, %ymm1, %ymm1
        xorq -64(%r14), %r8
        vpxor %ymm1, %ymm6, %ymm3
        vpxor %ymm8, %ymm14, %ymm1
        xorq -24(%r14), %r8
        vpxor %ymm7, %ymm10, %ymm6
        vpxor 384(%rdi), %ymm9, %ymm7
        xorq 16(%r14), %r8
        vpxor %ymm4, %ymm2, %ymm2
        vpxor 160(%rdi), %ymm11, %ymm4
        vmovdqa %ymm3, 320(%rsp)
        xorq 56(%r14), %r8
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+96(%rip), %ymm4, %ymm3
        vpsrlq $25, %ymm1, %ymm4
        rorxq $63, %rbp, %r11
        vpsllq $39, %ymm1, %ymm1
        vpor %ymm1, %ymm4, %ymm1
        xorq %r8, %r11
        vpsrlq $47, %ymm7, %ymm4
        vpsllq $17, %ymm7, %ymm7
        vpor %ymm4, %ymm7, %ymm7
        rorxq $63, %r12, %r10
        vpandn %ymm7, %ymm1, %ymm4
        vpxor %ymm4, %ymm3, %ymm4
        xorq %rbx, %r10
        vmovdqa %ymm2, 160(%rsp)
        vmovdqa %ymm4, -96(%rsp)
        rorxq $63, %r13, %rcx
        vpxor %ymm4, %ymm2, %ymm4
        vpsrlq $31, %ymm6, %ymm2
        vpsllq $33, %ymm6, %ymm6
        xorq %rbp, %rcx
        vpor %ymm2, %ymm6, %ymm2
        vpxor -32(%rdi), %ymm0, %ymm6
        rorxq $63, %r8, %rdx
        vpandn %ymm2, %ymm7, %ymm14
        vpxor %ymm1, %ymm14, %ymm14
        xorq %r12, %rdx
        vmovdqa %ymm14, 192(%rsp)
        vpandn %ymm6, %ymm2, %ymm14
        vpxor %ymm7, %ymm14, %ymm14
        rorxq $63, %rbx, %r9
        vpandn %ymm3, %ymm6, %ymm7
        vpandn %ymm1, %ymm3, %ymm3
        xorq %r13, %r9
        vpxor %ymm6, %ymm3, %ymm1
        vpxor %ymm0, %ymm15, %ymm3
        movq -96(%r14), %rbx
        vpxor %ymm5, %ymm9, %ymm15
        vpxor 416(%rdi), %ymm10, %ymm5
        vpxor %ymm1, %ymm12, %ymm6
        xorq %r11, %rbx
        vpxor %ymm2, %ymm7, %ymm2
        vpxor 32(%rdi), %ymm8, %ymm7
        movq -48(%r14), %rbp
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+0(%rip), %ymm7, %ymm7
        vmovdqa %ymm12, -128(%rsp)
        xorq %r10, %rbp
        vpsrlq $36, %ymm3, %ymm12
        vpsllq $28, %ymm3, %ymm3
        vpor %ymm3, %ymm12, %ymm12
        rorq $20, %rbp
        vmovdqa %ymm1, 96(%rsp)
        vpxor 0(%rdi), %ymm11, %ymm1
        movq 0(%r14), %r12
        vpsrlq $1, %ymm1, %ymm3
        vpsllq $63, %ymm1, %ymm1
        xorq %rcx, %r12
        vpor %ymm1, %ymm3, %ymm3
        vpsrlq $18, %ymm15, %ymm1
        vpsllq $46, %ymm15, %ymm15
        rorq $21, %r12
        vpor %ymm1, %ymm15, %ymm1
        vpsrlq $13, %ymm5, %ymm15
        movq 48(%r14), %r13
        vpsllq $51, %ymm5, %ymm5
        vpor %ymm5, %ymm15, %ymm5
        xorq %rdx, %r13
        vpandn %ymm7, %ymm3, %ymm15
        vpxor %ymm12, %ymm15, %ymm15
        vmovdqa %ymm2, 0(%rsp)
        rorq $43, %r13
        vmovdqa %ymm15, 256(%rsp)
        vpxor %ymm2, %ymm15, %ymm15
        movq 96(%r14), %r8
        vpandn %ymm1, %ymm7, %ymm2
        vpxor %ymm2, %ymm3, %ymm2
        xorq %r9, %r8
        vmovdqa %ymm2, 416(%rsp)
        vpxor %ymm2, %ymm6, %ymm2
        vpandn %ymm5, %ymm1, %ymm6
        rorq $50, %r8
        vpxor %ymm7, %ymm6, %ymm6
        vpandn %ymm12, %ymm5, %ymm7
        andnq %r13, %r12, %rax
        vpxor %ymm1, %ymm7, %ymm7
        vpandn %ymm3, %ymm12, %ymm1
        xorq %rbp, %rax
        vpxor %ymm1, %ymm5, %ymm12
        vpxor -96(%rdi), %ymm9, %ymm5
        vpxor %ymm12, %ymm14, %ymm3
        movq %rax, -88(%r15)
        vmovdqa %ymm7, 128(%rsp)
        vpxor 96(%rdi), %ymm10, %ymm7
        andnq %r8, %r13, %rax
        vpxor -64(%rdi), %ymm10, %ymm10
        vmovdqa %ymm14, 352(%rsp)
        vpxor %ymm13, %ymm8, %ymm14
        xorq %r12, %rax
        vpxor 480(%rdi), %ymm11, %ymm13
        vpsrlq $20, %ymm13, %ymm1
        movq %rax, -80(%r15)
        vpsllq $44, %ymm13, %ymm13
        vpor %ymm1, %ymm13, %ymm13
        andnq %rbx, %r8, %rax
        vpsrlq $10, %ymm14, %ymm1
        vpsllq $54, %ymm14, %ymm14
        vpor %ymm1, %ymm14, %ymm1
        xorq %r13, %rax
        vpsrlq $27, %ymm5, %ymm14
        vpsllq $37, %ymm5, %ymm5
        movq %rax, -72(%r15)
        vpor %ymm5, %ymm14, %ymm5
        vpsrlq $22, %ymm7, %ymm14
        andnq %rbp, %rbx, %rax
        vpsllq $42, %ymm7, %ymm7
        vpor %ymm7, %ymm14, %ymm7
        vmovdqa %ymm6, 32(%rsp)
        xorq %r8, %rax
        vpxor %ymm6, %ymm4, %ymm6
        vpxor 288(%rdi), %ymm0, %ymm4
        movq %rax, -64(%r15)
        vpsrlq $3, %ymm4, %ymm14
        vpsllq $61, %ymm4, %ymm4
        andnq %r12, %rbp, %rax
        vpor %ymm4, %ymm14, %ymm4
        vpxor 128(%rdi), %ymm0, %ymm0
        vpandn %ymm5, %ymm1, %ymm14
        xorq %rbx, %rax
        vpxor %ymm13, %ymm14, %ymm14
        vpxor %ymm3, %ymm14, %ymm3
        xorq 64(%rsi), %rax
        vmovdqa %ymm14, 224(%rsp)
        vpandn %ymm7, %ymm5, %ymm14
        movq %rax, -96(%r15)
        vpxor %ymm1, %ymm14, %ymm14
        vpxor %ymm14, %ymm15, %ymm15
        vmovdqa %ymm14, 384(%rsp)
        movq -72(%r14), %rbx
        vpandn %ymm4, %ymm7, %ymm14
        vpxor %ymm5, %ymm14, %ymm14
        xorq %rdx, %rbx
        vpandn %ymm13, %ymm4, %ymm5
        vpandn %ymm1, %ymm13, %ymm13
        rorq $36, %rbx
        vpxor %ymm4, %ymm13, %ymm4
        vpxor 544(%rdi), %ymm9, %ymm13
        vpxor 64(%rsp), %ymm15, %ymm1
        movq -24(%r14), %rbp
        vpxor 320(%rdi), %ymm11, %ymm15
        vpxor 352(%rdi), %ymm8, %ymm11
        xorq %r9, %rbp
        vpsllq $34, %ymm10, %ymm8
        vpsrlq $30, %ymm10, %ymm9
        rorq $44, %rbp
        vpor %ymm9, %ymm8, %ymm10
        vpsrlq $37, %ymm0, %ymm8
        vpsllq $27, %ymm0, %ymm0
        movq -16(%r14), %r12
        vpor %ymm0, %ymm8, %ymm9
        vpsrlq $53, %ymm15, %ymm0
        xorq %r11, %r12
        vpsllq $11, %ymm15, %ymm8
        vpor %ymm0, %ymm8, %ymm15
        rorq $61, %r12
        vpsrlq $51, %ymm11, %ymm8
        vpsllq $13, %ymm11, %ymm0
        vpor %ymm0, %ymm8, %ymm0
        movq 32(%r14), %r13
        vpsrlq $26, %ymm13, %ymm8
        vpsllq $38, %ymm13, %ymm13
        xorq %r10, %r13
        vpxor %ymm7, %ymm5, %ymm5
        vpor %ymm8, %ymm13, %ymm11
        rorq $19, %r13
        vpandn %ymm0, %ymm15, %ymm8
        vpxor %ymm5, %ymm6, %ymm7
        vpandn %ymm15, %ymm9, %ymm13
        movq 80(%r14), %r8
        vpxor -32(%rsp), %ymm3, %ymm6
        vpxor 320(%rsp), %ymm4, %ymm3
        xorq %rcx, %r8
        vpxor %ymm9, %ymm8, %ymm8
        vpxor 192(%rsp), %ymm3, %ymm3
        rorq $3, %r8
        vpxor %ymm10, %ymm13, %ymm13
        vpxor %ymm2, %ymm14, %ymm2
        vpxor 128(%rsp), %ymm3, %ymm3
        andnq %r12, %rbp, %rax
        vmovdqa %ymm8, 448(%rsp)
        vpxor %ymm7, %ymm8, %ymm8
        xorq %rbx, %rax
        vpandn %ymm11, %ymm0, %ymm7
        vpxor %ymm7, %ymm15, %ymm7
        movq %rax, -56(%r15)
        vpandn %ymm10, %ymm11, %ymm15
        vpxor %ymm0, %ymm15, %ymm15
        vpxor %ymm6, %ymm15, %ymm0
        andnq %r13, %r12, %rax
        vpandn %ymm9, %ymm10, %ymm6
        vpxor %ymm6, %ymm11, %ymm6
        xorq %rbp, %rax
        vpxor %ymm2, %ymm13, %ymm2
        vpaddq %ymm0, %ymm0, %ymm10
        movq %rax, -48(%r15)
        vpsrlq $63, %ymm0, %ymm9
        vpxor %ymm7, %ymm3, %ymm3
        vpor %ymm9, %ymm10, %ymm11
        andnq %r8, %r13, %rax
        vpaddq %ymm2, %ymm2, %ymm9
        vpxor %ymm1, %ymm6, %ymm1
        xorq %r12, %rax
        vpxor %ymm8, %ymm11, %ymm10
        vpsrlq $63, %ymm2, %ymm11
        movq %rax, -40(%r15)
        vpor %ymm11, %ymm9, %ymm11
        vpsrlq $63, %ymm3, %ymm9
        vpxor %ymm0, %ymm11, %ymm11
        andnq %rbx, %r8, %rax
        vpaddq %ymm3, %ymm3, %ymm0
        vpor %ymm0, %ymm9, %ymm9
        xorq %r13, %rax
        vpaddq %ymm1, %ymm1, %ymm0
        vpxor %ymm2, %ymm9, %ymm9
        movq %rax, -32(%r15)
        vpsrlq $63, %ymm1, %ymm2
        vpor %ymm0, %ymm2, %ymm0
        vpsrlq $63, %ymm8, %ymm2
        andnq %rbp, %rbx, %rax
        vpxor %ymm0, %ymm3, %ymm0
        vpaddq %ymm8, %ymm8, %ymm3
        xorq %r8, %rax
        vpor %ymm2, %ymm3, %ymm2
        vpxor %ymm1, %ymm2, %ymm8
        movq %rax, -24(%r15)
        cmpq 520(%rsp), %rsi
        jne Lcq_second
        /* Complete the scalar permutation alongside the first output row. */
        subq $128, %rdi
        vmovdqa %ymm13, 288(%rsp)
        movq -88(%r14), %rbx
        xorq %r10, %rbx
        vmovdqa %ymm5, 544(%rsp)
        rolq $1, %rbx
        movq -40(%r14), %rbp
        vpxor %ymm4, %ymm10, %ymm4
        xorq %rcx, %rbp
        rorq $58, %rbp
        vpxor %ymm6, %ymm11, %ymm6
        movq 8(%r14), %r12
        xorq %rdx, %r12
        rorq $39, %r12
        vpxor %ymm0, %ymm12, %ymm1
        movq 56(%r14), %r13
        xorq %r9, %r13
        vpxor -128(%rsp), %ymm8, %ymm12
        rorq $56, %r13
        movq 64(%r14), %r8
        vpxor -96(%rsp), %ymm9, %ymm13
        xorq %r11, %r8
        rorq $46, %r8
        andnq %r12, %rbp, %rax
        vpsrlq $20, %ymm12, %ymm2
        xorq %rbx, %rax
        movq %rax, -16(%r15)
        vpsllq $44, %ymm12, %ymm12
        andnq %r13, %r12, %rax
        xorq %rbp, %rax
        vpor %ymm2, %ymm12, %ymm12
        movq %rax, -8(%r15)
        andnq %r8, %r13, %rax
        xorq %r12, %rax
        vpshufb MLD_ASM_NAMESPACE(pq_shift_masks)+64(%rip), %ymm13, %ymm13
        movq %rax, 0(%r15)
        andnq %rbx, %r8, %rax
        vpsrlq $41, %ymm4, %ymm2
        xorq %r13, %rax
        movq %rax, 8(%r15)
        vpsllq $23, %ymm4, %ymm4
        andnq %rbp, %rbx, %rax
        xorq %r8, %rax
        movq %rax, 16(%r15)
        vpor %ymm2, %ymm4, %ymm4
        movq -64(%r14), %rbx
        xorq %r9, %rbx
        vpsrlq $63, %ymm1, %ymm2
        rorq $37, %rbx
        movq -56(%r14), %rbp
        vpaddq %ymm1, %ymm1, %ymm1
        xorq %r11, %rbp
        rorq $28, %rbp
        movq -8(%r14), %r12
        vpor %ymm2, %ymm1, %ymm1
        xorq %r10, %r12
        rorq $54, %r12
        vpsrlq $6, %ymm6, %ymm2
        movq 40(%r14), %r13
        xorq %rcx, %r13
        vpsllq $58, %ymm6, %ymm6
        rorq $49, %r13
        movq 88(%r14), %r8
        xorq %rdx, %r8
        vpor %ymm2, %ymm6, %ymm6
        rorq $8, %r8
        andnq %r12, %rbp, %rax
        vpandn %ymm4, %ymm13, %ymm2
        xorq %rbx, %rax
        movq %rax, 24(%r15)
        vpxor %ymm2, %ymm12, %ymm2
        andnq %r13, %r12, %rax
        xorq %rbp, %rax
        vpxor 32(%rsi), %ymm2, %ymm2
        movq %rax, 32(%r15)
        andnq %r8, %r13, %rax
        xorq %r12, %rax
        vmovdqa %ymm2, 0(%rdi)
        movq %rax, 40(%r15)
        andnq %rbx, %r8, %rax
        vpandn %ymm1, %ymm4, %ymm3
        xorq %r13, %rax
        movq %rax, 48(%r15)
        vpxor %ymm3, %ymm13, %ymm3
        andnq %rbp, %rbx, %rax
        xorq %r8, %rax
        movq %rax, 56(%r15)
        vmovdqa %ymm3, 32(%rdi)
        xorq -80(%r14), %rcx
        rorq $2, %rcx
        vpandn %ymm6, %ymm1, %ymm5
        xorq -32(%r14), %rdx
        rorq $9, %rdx
        vpxor %ymm4, %ymm5, %ymm5
        xorq 16(%r14), %r9
        rorq $25, %r9
        xorq 24(%r14), %r11
        vmovdqa %ymm5, 64(%rdi)
        rorxq $23, %r11, %rax
        xorq 72(%r14), %r10
        vpandn %ymm12, %ymm6, %ymm4
        rorq $62, %r10
        andnq %r9, %rdx, %rbx
        vpxor %ymm1, %ymm4, %ymm4
        xorq %rcx, %rbx
        movq %rbx, 64(%r15)
        andnq %rax, %r9, %rbp
        vmovdqa %ymm4, 96(%rdi)
        xorq %rdx, %rbp
        movq %rbp, 72(%r15)
        vpandn %ymm13, %ymm12, %ymm1
        andnq %r10, %rax, %r12
        xorq %r9, %r12
        vpxor %ymm6, %ymm1, %ymm1
        movq %r12, 80(%r15)
        andnq %rcx, %r10, %r13
        xorq %rax, %r13
        vmovdqa %ymm1, 128(%rdi)
        movq %r13, 88(%r15)
        andnq %rdx, %rcx, %r8
        vmovdqa %ymm15, -128(%rsp)
        xorq %r10, %r8
        movq %r8, 96(%r15)
        vmovdqa %ymm0, -96(%rsp)
        movq %r14, %rax
        movq %r15, %r14
        movq %rax, %r15
        movq 536(%rsp), %rdx
        movq 488(%rsp), %r8
        jmp Lpq_destinations
Lpq_bases:
        /* With no fifth state the scalar registers are free.
         * Center each pointer on a bank of eight vector words. */
        leaq 256(%rdi), %rbx
        leaq 512(%rdi), %rcx
        movq %rsp, %rax
        leaq 256(%rsp), %rbp
        leaq 416(%rsp), %r9
        jmp Lpq_first
Lpq_second:
        vpxor %ymm0, %ymm12, %ymm3
        vpxor %ymm6, %ymm11, %ymm6
        vpxor %ymm4, %ymm10, %ymm2
        vpxor -128(%rax), %ymm8, %ymm4
        vpsrlq $63, %ymm3, %ymm12
        vpaddq %ymm3, %ymm3, %ymm3
        vpxor -96(%rax), %ymm9, %ymm1
        vpor %ymm3, %ymm12, %ymm3
        vpsrlq $6, %ymm6, %ymm12
        vpsllq $58, %ymm6, %ymm6
        vpor %ymm6, %ymm12, %ymm6
        vpsrlq $20, %ymm4, %ymm12
        vpsllq $44, %ymm4, %ymm4
        vpor %ymm4, %ymm12, %ymm12
        vpandn %ymm12, %ymm6, %ymm4
        vpxor %ymm3, %ymm4, %ymm4
        vmovdqa %ymm4, -32(%rdi)
        vpshufb 64(%rdx), %ymm1, %ymm4
        vpandn %ymm4, %ymm12, %ymm1
        vpxor %ymm1, %ymm6, %ymm1
        vpandn %ymm6, %ymm3, %ymm6
        vmovdqa %ymm1, 0(%rdi)
        vpsrlq $41, %ymm2, %ymm1
        vpsllq $23, %ymm2, %ymm2
        vpor %ymm1, %ymm2, %ymm1
        vpandn %ymm1, %ymm4, %ymm2
        vpxor %ymm1, %ymm6, %ymm6
        vpxor %ymm2, %ymm12, %ymm12
        vpandn %ymm3, %ymm1, %ymm2
        vpxor 32(%rax), %ymm9, %ymm1
        vpxor %ymm7, %ymm10, %ymm3
        vpxor 0(%rax), %ymm11, %ymm7
        vmovdqa %ymm6, -64(%rdi)
        vpxor %ymm8, %ymm14, %ymm6
        vpxor -32(%rax), %ymm0, %ymm14
        vpxor %ymm4, %ymm2, %ymm2
        vpsrlq $17, %ymm6, %ymm4
        vpsllq $47, %ymm6, %ymm6
        vpor %ymm4, %ymm6, %ymm6
        vpsrlq $39, %ymm1, %ymm4
        vpsllq $25, %ymm1, %ymm1
        vpor %ymm1, %ymm4, %ymm4
        vpshufb 0(%rdx), %ymm14, %ymm14
        vpandn %ymm4, %ymm6, %ymm1
        vpxor %ymm1, %ymm7, %ymm1
        vpxor 32(%rsi), %ymm12, %ymm12
        vmovdqa %ymm2, -96(%rdi)
        vpxor %ymm1, %ymm2, %ymm2
        vmovdqa %ymm1, 64(%rdi)
        vpsrlq $23, %ymm3, %ymm1
        vpsllq $41, %ymm3, %ymm3
        vpor %ymm1, %ymm3, %ymm1
        vpandn %ymm1, %ymm4, %ymm3
        vpxor %ymm6, %ymm3, %ymm3
        vpandn %ymm6, %ymm7, %ymm6
        vpxor %ymm6, %ymm14, %ymm6
        vmovdqa %ymm3, 96(%rdi)
        vpandn %ymm14, %ymm1, %ymm3
        vpxor %ymm4, %ymm3, %ymm4
        vpandn %ymm7, %ymm14, %ymm3
        vpxor %ymm5, %ymm9, %ymm14
        vpxor %ymm6, %ymm12, %ymm7
        vpxor %ymm1, %ymm3, %ymm3
        vpxor 96(%rax), %ymm8, %ymm1
        vmovdqa %ymm6, 32(%rdi)
        vpxor %ymm0, %ymm15, %ymm6
        vpxor 64(%rax), %ymm11, %ymm15
        vpsrlq $28, %ymm6, %ymm5
        vpsllq $36, %ymm6, %ymm6
        vpor %ymm5, %ymm6, %ymm6
        vpsrlq $57, %ymm15, %ymm5
        vpsllq $7, %ymm15, %ymm15
        vpor %ymm5, %ymm15, %ymm15
        vpshufb 32(%rdx), %ymm1, %ymm5
        vpsrlq $10, %ymm14, %ymm1
        vpsllq $54, %ymm14, %ymm14
        vpor %ymm1, %ymm14, %ymm1
        vmovdqa %ymm12, -128(%rdi)
        vpxor -128(%rbp), %ymm10, %ymm12
        vpsrlq $5, %ymm12, %ymm14
        vpsllq $59, %ymm12, %ymm12
        vpor %ymm12, %ymm14, %ymm12
        vpandn %ymm5, %ymm15, %ymm14
        vpxor %ymm6, %ymm14, %ymm14
        vmovdqa %ymm3, -96(%rbx)
        vmovdqa %ymm14, -32(%rcx)
        vpxor %ymm3, %ymm14, %ymm14
        vpandn %ymm1, %ymm5, %ymm3
        vpxor %ymm3, %ymm15, %ymm3
        vpxor %ymm3, %ymm7, %ymm7
        vmovdqa %ymm3, 96(%rbx)
        vpandn %ymm12, %ymm1, %ymm3
        vpxor %ymm5, %ymm3, %ymm5
        vpandn %ymm6, %ymm12, %ymm3
        vpxor %ymm1, %ymm3, %ymm1
        vmovdqa %ymm1, -96(%rcx)
        vpandn %ymm15, %ymm6, %ymm1
        vpxor 0(%rbp), %ymm11, %ymm6
        vpxor -96(%rbp), %ymm9, %ymm15
        vpxor %ymm1, %ymm12, %ymm12
        vpxor %ymm13, %ymm8, %ymm1
        vpsrlq $12, %ymm6, %ymm13
        vpsllq $52, %ymm6, %ymm6
        vpor %ymm6, %ymm13, %ymm13
        vpsrlq $2, %ymm1, %ymm6
        vpsllq $62, %ymm1, %ymm1
        vpor %ymm1, %ymm6, %ymm6
        vpsrlq $19, %ymm15, %ymm1
        vpsllq $45, %ymm15, %ymm15
        vpor %ymm1, %ymm15, %ymm1
        vpxor %ymm5, %ymm2, %ymm2
        vpxor %ymm4, %ymm12, %ymm3
        vpxor 32(%r9), %ymm9, %ymm9
        vmovdqa %ymm5, -128(%rcx)
        vpxor -64(%rbp), %ymm10, %ymm5
        vpsrlq $14, %ymm5, %ymm15
        vpsllq $50, %ymm5, %ymm5
        vpor %ymm5, %ymm15, %ymm5
        vpxor 64(%rbp), %ymm10, %ymm10
        vmovdqa %ymm4, -128(%rbx)
        vpxor -32(%rbp), %ymm0, %ymm4
        vpsrlq $59, %ymm4, %ymm15
        vpsllq $5, %ymm4, %ymm4
        vpor %ymm4, %ymm15, %ymm4
        vpandn %ymm1, %ymm6, %ymm15
        vpxor %ymm13, %ymm15, %ymm15
        vpxor 96(%rbp), %ymm0, %ymm0
        vmovdqa %ymm15, 32(%rbx)
        vpxor %ymm3, %ymm15, %ymm15
        vpandn %ymm5, %ymm1, %ymm3
        vpxor %ymm6, %ymm3, %ymm3
        vmovdqa %ymm3, 64(%rbx)
        vpxor %ymm3, %ymm14, %ymm3
        vpandn %ymm4, %ymm5, %ymm14
        vpxor %ymm1, %ymm14, %ymm14
        vpandn %ymm13, %ymm4, %ymm1
        vpxor %ymm1, %ymm5, %ymm5
        vpxor %ymm5, %ymm2, %ymm1
        vpandn %ymm6, %ymm13, %ymm2
        vpxor %ymm4, %ymm2, %ymm4
        vpxor -64(%rdi), %ymm4, %ymm13
        vpxor 0(%r9), %ymm8, %ymm6
        vpxor -32(%rdi), %ymm15, %ymm2
        vpxor 96(%rdi), %ymm13, %ymm15
        vpxor -32(%r9), %ymm11, %ymm13
        vpsrlq $22, %ymm10, %ymm11
        vpsllq $42, %ymm10, %ymm10
        vpsllq $35, %ymm0, %ymm8
        vpor %ymm11, %ymm10, %ymm11
        vpsrlq $29, %ymm0, %ymm10
        vpsrlq $45, %ymm13, %ymm0
        vpsllq $19, %ymm13, %ymm13
        vpor %ymm10, %ymm8, %ymm8
        vpsrlq $43, %ymm6, %ymm10
        vpsllq $21, %ymm6, %ymm6
        vpor %ymm0, %ymm13, %ymm0
        vpsrlq $18, %ymm9, %ymm13
        vpsllq $46, %ymm9, %ymm9
        vpor %ymm6, %ymm10, %ymm6
        vpor %ymm13, %ymm9, %ymm10
        vpandn %ymm0, %ymm8, %ymm13
        vpxor -96(%rcx), %ymm15, %ymm15
        vpxor %ymm11, %ymm13, %ymm13
        vpxor %ymm7, %ymm14, %ymm7
        vpxor %ymm7, %ymm13, %ymm9
        vpandn %ymm6, %ymm0, %ymm7
        vpxor %ymm7, %ymm8, %ymm7
        vpxor 0(%rdi), %ymm3, %ymm3
        vpxor %ymm1, %ymm7, %ymm1
        vmovdqa %ymm7, 32(%rcx)
        vpandn %ymm10, %ymm6, %ymm7
        vpxor %ymm0, %ymm7, %ymm7
        vpxor %ymm7, %ymm15, %ymm0
        vpandn %ymm11, %ymm10, %ymm15
        vpandn %ymm8, %ymm11, %ymm11
        vpxor %ymm6, %ymm15, %ymm15
        vpxor %ymm10, %ymm11, %ymm6
        vpxor %ymm2, %ymm15, %ymm2
        vpxor %ymm6, %ymm3, %ymm8
        vpaddq %ymm2, %ymm2, %ymm10
        vpsrlq $63, %ymm2, %ymm3
        vpsrlq $63, %ymm9, %ymm11
        vpor %ymm3, %ymm10, %ymm3
        vpxor %ymm1, %ymm3, %ymm10
        vpaddq %ymm9, %ymm9, %ymm3
        vpor %ymm3, %ymm11, %ymm3
        vpxor %ymm2, %ymm3, %ymm11
        vpsrlq $63, %ymm0, %ymm3
        vpaddq %ymm0, %ymm0, %ymm2
        vpor %ymm3, %ymm2, %ymm3
        vpsrlq $63, %ymm8, %ymm2
        vpxor %ymm3, %ymm9, %ymm9
        vpaddq %ymm8, %ymm8, %ymm3
        vpor %ymm2, %ymm3, %ymm2
        vpxor %ymm0, %ymm2, %ymm0
        vpsrlq $63, %ymm1, %ymm2
        vpaddq %ymm1, %ymm1, %ymm1
        vpor %ymm1, %ymm2, %ymm1
        vpxor %ymm1, %ymm8, %ymm8
        addq $96, %rsi
Lpq_first:
        vpxor %ymm6, %ymm11, %ymm3
        vpxor %ymm0, %ymm12, %ymm1
        vpxor %ymm4, %ymm10, %ymm6
        vpxor -128(%rdi), %ymm8, %ymm2
        vpsrlq $7, %ymm1, %ymm4
        vpsllq $57, %ymm1, %ymm1
        vpxor 64(%rdi), %ymm9, %ymm12
        vpor %ymm1, %ymm4, %ymm1
        vpsrlq $14, %ymm3, %ymm4
        vpsllq $50, %ymm3, %ymm3
        vpor %ymm4, %ymm3, %ymm3
        vpsrlq $28, %ymm2, %ymm4
        vpsllq $36, %ymm2, %ymm2
        vpor %ymm4, %ymm2, %ymm2
        vpandn %ymm2, %ymm3, %ymm4
        vpxor %ymm1, %ymm4, %ymm4
        vmovdqa %ymm4, -32(%rax)
        vpshufb 32(%rdx), %ymm12, %ymm4
        vpandn %ymm4, %ymm2, %ymm12
        vpxor %ymm3, %ymm12, %ymm12
        vmovdqa %ymm12, 64(%rax)
        vpsrlq $49, %ymm6, %ymm12
        vpsllq $15, %ymm6, %ymm6
        vpor %ymm6, %ymm12, %ymm6
        vpandn %ymm6, %ymm4, %ymm12
        vpxor %ymm2, %ymm12, %ymm2
        vpxor 0(%rsi), %ymm2, %ymm12
        vpandn %ymm1, %ymm6, %ymm2
        vpandn %ymm3, %ymm1, %ymm1
        vpxor %ymm1, %ymm6, %ymm3
        vpxor %ymm8, %ymm14, %ymm1
        vpxor %ymm7, %ymm10, %ymm6
        vpxor -128(%rcx), %ymm9, %ymm7
        vpxor %ymm4, %ymm2, %ymm2
        vpxor -96(%rbx), %ymm11, %ymm4
        vmovdqa %ymm3, 64(%rbp)
        vpshufb 96(%rdx), %ymm4, %ymm3
        vpsrlq $25, %ymm1, %ymm4
        vpsllq $39, %ymm1, %ymm1
        vpor %ymm1, %ymm4, %ymm1
        vpsrlq $47, %ymm7, %ymm4
        vpsllq $17, %ymm7, %ymm7
        vpor %ymm4, %ymm7, %ymm7
        vpandn %ymm7, %ymm1, %ymm4
        vpxor %ymm4, %ymm3, %ymm4
        vmovdqa %ymm2, -96(%rbp)
        vmovdqa %ymm4, -96(%rax)
        vpxor %ymm4, %ymm2, %ymm4
        vpsrlq $31, %ymm6, %ymm2
        vpsllq $33, %ymm6, %ymm6
        vpor %ymm2, %ymm6, %ymm2
        vpxor -32(%rdi), %ymm0, %ymm6
        vpandn %ymm2, %ymm7, %ymm14
        vpxor %ymm1, %ymm14, %ymm14
        vmovdqa %ymm14, -64(%rbp)
        vpandn %ymm6, %ymm2, %ymm14
        vpxor %ymm7, %ymm14, %ymm14
        vpandn %ymm3, %ymm6, %ymm7
        vpandn %ymm1, %ymm3, %ymm3
        vpxor %ymm6, %ymm3, %ymm1
        vpxor %ymm0, %ymm15, %ymm3
        vpxor %ymm5, %ymm9, %ymm15
        vpxor -96(%rcx), %ymm10, %ymm5
        vpxor %ymm1, %ymm12, %ymm6
        vpxor %ymm2, %ymm7, %ymm2
        vpxor 32(%rdi), %ymm8, %ymm7
        vpshufb 0(%rdx), %ymm7, %ymm7
        vmovdqa %ymm12, -128(%rax)
        vpsrlq $36, %ymm3, %ymm12
        vpsllq $28, %ymm3, %ymm3
        vpor %ymm3, %ymm12, %ymm12
        vmovdqa %ymm1, 96(%rax)
        vpxor 0(%rdi), %ymm11, %ymm1
        vpsrlq $1, %ymm1, %ymm3
        vpsllq $63, %ymm1, %ymm1
        vpor %ymm1, %ymm3, %ymm3
        vpsrlq $18, %ymm15, %ymm1
        vpsllq $46, %ymm15, %ymm15
        vpor %ymm1, %ymm15, %ymm1
        vpsrlq $13, %ymm5, %ymm15
        vpsllq $51, %ymm5, %ymm5
        vpor %ymm5, %ymm15, %ymm5
        vpandn %ymm7, %ymm3, %ymm15
        vpxor %ymm12, %ymm15, %ymm15
        vmovdqa %ymm2, 0(%rax)
        vmovdqa %ymm15, 0(%rbp)
        vpxor %ymm2, %ymm15, %ymm15
        vpandn %ymm1, %ymm7, %ymm2
        vpxor %ymm2, %ymm3, %ymm2
        vmovdqa %ymm2, 0(%r9)
        vpxor %ymm2, %ymm6, %ymm2
        vpandn %ymm5, %ymm1, %ymm6
        vpxor %ymm7, %ymm6, %ymm6
        vpandn %ymm12, %ymm5, %ymm7
        vpxor %ymm1, %ymm7, %ymm7
        vpandn %ymm3, %ymm12, %ymm1
        vpxor %ymm1, %ymm5, %ymm12
        vpxor -96(%rdi), %ymm9, %ymm5
        vpxor %ymm12, %ymm14, %ymm3
        vmovdqa %ymm7, -128(%rbp)
        vpxor 96(%rdi), %ymm10, %ymm7
        vpxor -64(%rdi), %ymm10, %ymm10
        vmovdqa %ymm14, 96(%rbp)
        vpxor %ymm13, %ymm8, %ymm14
        vpxor -32(%rcx), %ymm11, %ymm13
        vpsrlq $20, %ymm13, %ymm1
        vpsllq $44, %ymm13, %ymm13
        vpor %ymm1, %ymm13, %ymm13
        vpsrlq $10, %ymm14, %ymm1
        vpsllq $54, %ymm14, %ymm14
        vpor %ymm1, %ymm14, %ymm1
        vpsrlq $27, %ymm5, %ymm14
        vpsllq $37, %ymm5, %ymm5
        vpor %ymm5, %ymm14, %ymm5
        vpsrlq $22, %ymm7, %ymm14
        vpsllq $42, %ymm7, %ymm7
        vpor %ymm7, %ymm14, %ymm7
        vmovdqa %ymm6, 32(%rax)
        vpxor %ymm6, %ymm4, %ymm6
        vpxor 32(%rbx), %ymm0, %ymm4
        vpsrlq $3, %ymm4, %ymm14
        vpsllq $61, %ymm4, %ymm4
        vpor %ymm4, %ymm14, %ymm4
        vpxor -128(%rbx), %ymm0, %ymm0
        vpandn %ymm5, %ymm1, %ymm14
        vpxor %ymm13, %ymm14, %ymm14
        vpxor %ymm3, %ymm14, %ymm3
        vmovdqa %ymm14, -32(%rbp)
        vpandn %ymm7, %ymm5, %ymm14
        vpxor %ymm1, %ymm14, %ymm14
        vpxor %ymm14, %ymm15, %ymm15
        vmovdqa %ymm14, -32(%r9)
        vpandn %ymm4, %ymm7, %ymm14
        vpxor %ymm5, %ymm14, %ymm14
        vpandn %ymm13, %ymm4, %ymm5
        vpandn %ymm1, %ymm13, %ymm13
        vpxor %ymm4, %ymm13, %ymm4
        vpxor 32(%rcx), %ymm9, %ymm13
        vpxor 64(%rax), %ymm15, %ymm1
        vpxor 64(%rbx), %ymm11, %ymm15
        vpxor 96(%rbx), %ymm8, %ymm11
        vpsllq $34, %ymm10, %ymm8
        vpsrlq $30, %ymm10, %ymm9
        vpor %ymm9, %ymm8, %ymm10
        vpsrlq $37, %ymm0, %ymm8
        vpsllq $27, %ymm0, %ymm0
        vpor %ymm0, %ymm8, %ymm9
        vpsrlq $53, %ymm15, %ymm0
        vpsllq $11, %ymm15, %ymm8
        vpor %ymm0, %ymm8, %ymm15
        vpsrlq $51, %ymm11, %ymm8
        vpsllq $13, %ymm11, %ymm0
        vpor %ymm0, %ymm8, %ymm0
        vpsrlq $26, %ymm13, %ymm8
        vpsllq $38, %ymm13, %ymm13
        vpxor %ymm7, %ymm5, %ymm5
        vpor %ymm8, %ymm13, %ymm11
        vpandn %ymm0, %ymm15, %ymm8
        vpxor %ymm5, %ymm6, %ymm7
        vpandn %ymm15, %ymm9, %ymm13
        vpxor -32(%rax), %ymm3, %ymm6
        vpxor 64(%rbp), %ymm4, %ymm3
        vpxor %ymm9, %ymm8, %ymm8
        vpxor -64(%rbp), %ymm3, %ymm3
        vpxor %ymm10, %ymm13, %ymm13
        vpxor %ymm2, %ymm14, %ymm2
        vpxor -128(%rbp), %ymm3, %ymm3
        vmovdqa %ymm8, 32(%r9)
        vpxor %ymm7, %ymm8, %ymm8
        vpandn %ymm11, %ymm0, %ymm7
        vpxor %ymm7, %ymm15, %ymm7
        vpandn %ymm10, %ymm11, %ymm15
        vpxor %ymm0, %ymm15, %ymm15
        vpxor %ymm6, %ymm15, %ymm0
        vpandn %ymm9, %ymm10, %ymm6
        vpxor %ymm6, %ymm11, %ymm6
        vpxor %ymm2, %ymm13, %ymm2
        vpaddq %ymm0, %ymm0, %ymm10
        vpsrlq $63, %ymm0, %ymm9
        vpxor %ymm7, %ymm3, %ymm3
        vpor %ymm9, %ymm10, %ymm11
        vpaddq %ymm2, %ymm2, %ymm9
        vpxor %ymm1, %ymm6, %ymm1
        vpxor %ymm8, %ymm11, %ymm10
        vpsrlq $63, %ymm2, %ymm11
        vpor %ymm11, %ymm9, %ymm11
        vpsrlq $63, %ymm3, %ymm9
        vpxor %ymm0, %ymm11, %ymm11
        vpaddq %ymm3, %ymm3, %ymm0
        vpor %ymm0, %ymm9, %ymm9
        vpaddq %ymm1, %ymm1, %ymm0
        vpxor %ymm2, %ymm9, %ymm9
        vpsrlq $63, %ymm1, %ymm2
        vpor %ymm0, %ymm2, %ymm0
        vpsrlq $63, %ymm8, %ymm2
        vpxor %ymm0, %ymm3, %ymm0
        vpaddq %ymm8, %ymm8, %ymm3
        vpor %ymm2, %ymm3, %ymm2
        vpxor %ymm1, %ymm2, %ymm8
        cmpq %r10, %rsi
        jne Lpq_second
Lpq_finish:
        subq $128, %rdi
        vmovdqa %ymm13, 288(%rsp)
        vmovdqa %ymm5, 544(%rsp)
        vpxor %ymm4, %ymm10, %ymm4
        vpxor %ymm6, %ymm11, %ymm6
        vpxor %ymm0, %ymm12, %ymm1
        vpxor -128(%rsp), %ymm8, %ymm12
        vpxor -96(%rsp), %ymm9, %ymm13
        vpsrlq $20, %ymm12, %ymm2
        vpsllq $44, %ymm12, %ymm12
        vpor %ymm2, %ymm12, %ymm12
        vpshufb 64(%rdx), %ymm13, %ymm13
        vpsrlq $41, %ymm4, %ymm2
        vpsllq $23, %ymm4, %ymm4
        vpor %ymm2, %ymm4, %ymm4
        vpsrlq $63, %ymm1, %ymm2
        vpaddq %ymm1, %ymm1, %ymm1
        vpor %ymm2, %ymm1, %ymm1
        vpsrlq $6, %ymm6, %ymm2
        vpsllq $58, %ymm6, %ymm6
        vpor %ymm2, %ymm6, %ymm6
        vpandn %ymm4, %ymm13, %ymm2
        vpxor %ymm2, %ymm12, %ymm2
        vpxor 32(%rsi), %ymm2, %ymm2
        vmovdqa %ymm2, 0(%rdi)
        vpandn %ymm1, %ymm4, %ymm3
        vpxor %ymm3, %ymm13, %ymm3
        vmovdqa %ymm3, 32(%rdi)
        vpandn %ymm6, %ymm1, %ymm5
        vpxor %ymm4, %ymm5, %ymm5
        vmovdqa %ymm5, 64(%rdi)
        vpandn %ymm12, %ymm6, %ymm4
        vpxor %ymm1, %ymm4, %ymm4
        vmovdqa %ymm4, 96(%rdi)
        vpandn %ymm13, %ymm12, %ymm1
        vpxor %ymm6, %ymm1, %ymm1
        vmovdqa %ymm1, 128(%rdi)
        /* Slots 0 and 1 are now free. Keep both masks in registers
         * across five groups, delaying D3 and one rotated input. */
        vmovdqa %ymm15, -128(%rsp)
        vmovdqa %ymm0, -96(%rsp)
Lpq_destinations:
        movq 512(%rsp), %rcx
        /* Only the public destination table selects a decoder. */
        cmpw $8960, 0(%r8)
        movzwq 2(%r8), %r9
        leaq (%rcx,%r9), %r9
        movzwq 0(%r8), %rax
        leaq (%rcx,%rax), %rax
        movzwq 4(%r8), %r10
        leaq (%rcx,%r10), %r10
        movzwq 6(%r8), %r8
        leaq (%rcx,%r8), %r8
        vmovdqa 128(%rdx), %ymm15
        vmovdqa 160(%rdx), %ymm0
        jne Lpq_matrix_four
        /* Decode candidates 0..7. */
        vpunpcklqdq %ymm3, %ymm2, %ymm12
        vpunpckhqdq %ymm3, %ymm2, %ymm2
        vpunpcklqdq %ymm5, %ymm3, %ymm13
        vpunpckhqdq %ymm5, %ymm3, %ymm3
        vperm2i128 $0x20, %ymm3, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%r9)
        vperm2i128 $0x31, %ymm13, %ymm12, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%r10)
        vperm2i128 $0x31, %ymm3, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%r8)
        /* Output row 1. */
        vpxor %ymm14, %ymm8, %ymm14
        vpxor %ymm7, %ymm10, %ymm7
        vmovdqa -96(%rsp), %ymm12
        vpxor -32(%rsp), %ymm12, %ymm12
        vpxor 0(%rsp), %ymm11, %ymm13
        vpxor 32(%rsp), %ymm9, %ymm2
        vpshufb 0(%rdx), %ymm12, %ymm12
        vpsrlq $17, %ymm14, %ymm3
        vpsllq $47, %ymm14, %ymm14
        vpor %ymm3, %ymm14, %ymm14
        vpsrlq $39, %ymm2, %ymm3
        vpsllq $25, %ymm2, %ymm2
        vpor %ymm3, %ymm2, %ymm2
        vpsrlq $23, %ymm7, %ymm3
        vpsllq $41, %ymm7, %ymm7
        vpor %ymm3, %ymm7, %ymm7
        vpandn %ymm14, %ymm13, %ymm3
        vpxor %ymm3, %ymm12, %ymm3
        vmovdqa %ymm3, 160(%rdi)
        /* Decode candidates 8..15. */
        vpunpcklqdq %ymm1, %ymm4, %ymm5
        vpunpckhqdq %ymm1, %ymm4, %ymm4
        vpunpcklqdq %ymm3, %ymm1, %ymm6
        vpunpckhqdq %ymm3, %ymm1, %ymm1
        vperm2i128 $0x20, %ymm1, %ymm4, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%r9)
        vperm2i128 $0x31, %ymm6, %ymm5, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%r10)
        vperm2i128 $0x31, %ymm1, %ymm4, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%r8)
        vpandn %ymm2, %ymm14, %ymm4
        vpxor %ymm4, %ymm13, %ymm4
        vmovdqa %ymm4, 192(%rdi)
        vpandn %ymm7, %ymm2, %ymm5
        vpxor %ymm5, %ymm14, %ymm5
        vmovdqa %ymm5, 224(%rdi)
        vpandn %ymm12, %ymm7, %ymm1
        vpxor %ymm2, %ymm1, %ymm1
        vmovdqa %ymm1, 256(%rdi)
        vpandn %ymm13, %ymm12, %ymm2
        vpxor %ymm7, %ymm2, %ymm2
        vmovdqa %ymm2, 288(%rdi)
        /* Decode candidates 16..23. */
        vpunpcklqdq %ymm5, %ymm4, %ymm12
        vpunpckhqdq %ymm5, %ymm4, %ymm4
        vpunpcklqdq %ymm1, %ymm5, %ymm13
        vpunpckhqdq %ymm1, %ymm5, %ymm5
        vperm2i128 $0x20, %ymm5, %ymm4, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%r9)
        vperm2i128 $0x31, %ymm13, %ymm12, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%r10)
        vperm2i128 $0x31, %ymm5, %ymm4, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%r8)
        /* Output row 2. */
        vpxor 160(%rsp), %ymm9, %ymm12
        vpxor 192(%rsp), %ymm10, %ymm13
        vmovdqa -96(%rsp), %ymm3
        vpxor 224(%rsp), %ymm3, %ymm3
        vpxor 256(%rsp), %ymm11, %ymm4
        vpxor 288(%rsp), %ymm8, %ymm14
        vpsrlq $19, %ymm12, %ymm5
        vpsllq $45, %ymm12, %ymm12
        vpor %ymm5, %ymm12, %ymm12
        vpsrlq $14, %ymm13, %ymm5
        vpsllq $50, %ymm13, %ymm13
        vpor %ymm5, %ymm13, %ymm13
        vpsrlq $59, %ymm3, %ymm5
        vpsllq $5, %ymm3, %ymm3
        vpor %ymm5, %ymm3, %ymm3
        vpsrlq $12, %ymm4, %ymm5
        vpsllq $52, %ymm4, %ymm4
        vpor %ymm5, %ymm4, %ymm4
        vpsrlq $2, %ymm14, %ymm5
        vpsllq $62, %ymm14, %ymm14
        vpor %ymm5, %ymm14, %ymm14
        vpandn %ymm3, %ymm13, %ymm5
        vpxor %ymm5, %ymm12, %ymm5
        vmovdqa %ymm5, 320(%rdi)
        vpandn %ymm4, %ymm3, %ymm6
        vpxor %ymm6, %ymm13, %ymm6
        vmovdqa %ymm6, 352(%rdi)
        /* Decode candidates 24..31. */
        vpunpcklqdq %ymm5, %ymm2, %ymm1
        vpunpckhqdq %ymm5, %ymm2, %ymm2
        vpunpcklqdq %ymm6, %ymm5, %ymm7
        vpunpckhqdq %ymm6, %ymm5, %ymm5
        vperm2i128 $0x20, %ymm5, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%r9)
        vperm2i128 $0x31, %ymm7, %ymm1, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%r10)
        vperm2i128 $0x31, %ymm5, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%r8)
        vpandn %ymm14, %ymm4, %ymm1
        vpxor %ymm3, %ymm1, %ymm1
        vmovdqa %ymm1, 384(%rdi)
        vpandn %ymm12, %ymm14, %ymm2
        vpxor %ymm4, %ymm2, %ymm2
        vmovdqa %ymm2, 416(%rdi)
        vpandn %ymm13, %ymm12, %ymm3
        vpxor %ymm3, %ymm14, %ymm3
        vmovdqa %ymm3, 448(%rdi)
        /* Decode candidates 32..39. */
        vpunpcklqdq %ymm2, %ymm1, %ymm12
        vpunpckhqdq %ymm2, %ymm1, %ymm1
        vpunpcklqdq %ymm3, %ymm2, %ymm13
        vpunpckhqdq %ymm3, %ymm2, %ymm2
        vperm2i128 $0x20, %ymm2, %ymm1, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%r9)
        vperm2i128 $0x31, %ymm13, %ymm12, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%r10)
        vperm2i128 $0x31, %ymm2, %ymm1, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%r8)
        vmovdqa -128(%rsp), %ymm15
        vmovdqa -96(%rsp), %ymm0
        /* Output row 3. */
        vpxor %ymm0, %ymm15, %ymm15
        vpxor 64(%rsp), %ymm11, %ymm12
        vpxor 96(%rsp), %ymm8, %ymm13
        vpxor 544(%rsp), %ymm9, %ymm4
        vpxor 128(%rsp), %ymm10, %ymm14
        vpsrlq $57, %ymm12, %ymm5
        vpsllq $7, %ymm12, %ymm12
        vpor %ymm5, %ymm12, %ymm12
        vpshufb 32(%rdx), %ymm13, %ymm13
        vpsrlq $10, %ymm4, %ymm5
        vpsllq $54, %ymm4, %ymm4
        vpor %ymm5, %ymm4, %ymm4
        vpsrlq $5, %ymm14, %ymm5
        vpsllq $59, %ymm14, %ymm14
        vpor %ymm5, %ymm14, %ymm14
        vpsrlq $28, %ymm15, %ymm5
        vpsllq $36, %ymm15, %ymm15
        vpor %ymm5, %ymm15, %ymm15
        vpandn %ymm4, %ymm13, %ymm5
        vpxor %ymm5, %ymm12, %ymm5
        vmovdqa %ymm5, 480(%rdi)
        vpandn %ymm14, %ymm4, %ymm1
        vpxor %ymm1, %ymm13, %ymm1
        vmovdqa %ymm1, 512(%rdi)
        /* Preserve words 17..19 for the next block. */
        vpandn %ymm15, %ymm14, %ymm2
        vpxor %ymm4, %ymm2, %ymm2
        /* Decode candidates 40..47. */
        vpunpcklqdq %ymm1, %ymm5, %ymm3
        vpunpckhqdq %ymm1, %ymm5, %ymm5
        vpunpcklqdq %ymm2, %ymm1, %ymm6
        vpunpckhqdq %ymm2, %ymm1, %ymm1
        vperm2i128 $0x20, %ymm1, %ymm5, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%r9)
        vperm2i128 $0x31, %ymm6, %ymm3, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%r10)
        vperm2i128 $0x31, %ymm1, %ymm5, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%r8)
        vpandn %ymm12, %ymm15, %ymm5
        vpxor %ymm5, %ymm14, %ymm5
        vpandn %ymm13, %ymm12, %ymm4
        vpxor %ymm4, %ymm15, %ymm4
        vmovdqa %ymm2, 544(%rdi)
        vmovdqa %ymm5, 576(%rdi)
        vmovdqa %ymm4, 608(%rdi)
        /* Output row 4. */
        vpxor 320(%rsp), %ymm10, %ymm12
        vpxor 352(%rsp), %ymm0, %ymm13
        vpxor 384(%rsp), %ymm11, %ymm1
        vpxor 416(%rsp), %ymm8, %ymm14
        vpxor 448(%rsp), %ymm9, %ymm3
        vpsrlq $22, %ymm12, %ymm8
        vpsllq $42, %ymm12, %ymm12
        vpor %ymm8, %ymm12, %ymm12
        vpsrlq $29, %ymm13, %ymm8
        vpsllq $35, %ymm13, %ymm13
        vpor %ymm8, %ymm13, %ymm13
        vpsrlq $45, %ymm1, %ymm8
        vpsllq $19, %ymm1, %ymm1
        vpor %ymm1, %ymm8, %ymm1
        vpsrlq $43, %ymm14, %ymm8
        vpsllq $21, %ymm14, %ymm14
        vpor %ymm8, %ymm14, %ymm14
        vpsrlq $18, %ymm3, %ymm8
        vpsllq $46, %ymm3, %ymm3
        vpor %ymm3, %ymm8, %ymm3
        vpandn %ymm1, %ymm13, %ymm8
        vpxor %ymm12, %ymm8, %ymm8
        vpandn %ymm14, %ymm1, %ymm9
        vpxor %ymm13, %ymm9, %ymm9
        vpandn %ymm3, %ymm14, %ymm10
        vpxor %ymm1, %ymm10, %ymm7
        vpandn %ymm12, %ymm3, %ymm0
        vpxor %ymm0, %ymm14, %ymm15
        vpandn %ymm13, %ymm12, %ymm6
        vpxor %ymm3, %ymm6, %ymm6
        vmovdqa %ymm8, 640(%rdi)
        vmovdqa %ymm9, 672(%rdi)
        vpxor %ymm2, %ymm7, %ymm1
        vpxor %ymm5, %ymm15, %ymm2
        vpxor %ymm4, %ymm6, %ymm3
        vmovdqa 128(%rdx), %ymm10
        vmovdqa 160(%rdx), %ymm0
        /* Decode candidates 48..55. */
        vpunpcklqdq %ymm4, %ymm5, %ymm11
        vpunpckhqdq %ymm4, %ymm5, %ymm5
        vpunpcklqdq %ymm8, %ymm4, %ymm12
        vpunpckhqdq %ymm8, %ymm4, %ymm4
        vperm2i128 $0x20, %ymm4, %ymm5, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%r9)
        vperm2i128 $0x31, %ymm12, %ymm11, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%r10)
        vperm2i128 $0x31, %ymm4, %ymm5, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%r8)
        jmp Lpq_post
Lpq_matrix_four:
        /* Decode candidates 0..7. */
        vpunpcklqdq %ymm3, %ymm2, %ymm12
        vpunpckhqdq %ymm3, %ymm2, %ymm2
        vpunpcklqdq %ymm5, %ymm3, %ymm13
        vpunpckhqdq %ymm5, %ymm3, %ymm3
        vperm2i128 $0x20, %ymm13, %ymm12, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%rax)
        vperm2i128 $0x20, %ymm3, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%r9)
        vperm2i128 $0x31, %ymm13, %ymm12, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%r10)
        vperm2i128 $0x31, %ymm3, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 0(%r8)
        /* Output row 1. */
        vpxor %ymm14, %ymm8, %ymm14
        vpxor %ymm7, %ymm10, %ymm7
        vmovdqa -96(%rsp), %ymm12
        vpxor -32(%rsp), %ymm12, %ymm12
        vpxor 0(%rsp), %ymm11, %ymm13
        vpxor 32(%rsp), %ymm9, %ymm2
        vpshufb 0(%rdx), %ymm12, %ymm12
        vpsrlq $17, %ymm14, %ymm3
        vpsllq $47, %ymm14, %ymm14
        vpor %ymm3, %ymm14, %ymm14
        vpsrlq $39, %ymm2, %ymm3
        vpsllq $25, %ymm2, %ymm2
        vpor %ymm3, %ymm2, %ymm2
        vpsrlq $23, %ymm7, %ymm3
        vpsllq $41, %ymm7, %ymm7
        vpor %ymm3, %ymm7, %ymm7
        vpandn %ymm14, %ymm13, %ymm3
        vpxor %ymm3, %ymm12, %ymm3
        vmovdqa %ymm3, 160(%rdi)
        /* Decode candidates 8..15. */
        vpunpcklqdq %ymm1, %ymm4, %ymm5
        vpunpckhqdq %ymm1, %ymm4, %ymm4
        vpunpcklqdq %ymm3, %ymm1, %ymm6
        vpunpckhqdq %ymm3, %ymm1, %ymm1
        vperm2i128 $0x20, %ymm6, %ymm5, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%rax)
        vperm2i128 $0x20, %ymm1, %ymm4, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%r9)
        vperm2i128 $0x31, %ymm6, %ymm5, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%r10)
        vperm2i128 $0x31, %ymm1, %ymm4, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 32(%r8)
        vpandn %ymm2, %ymm14, %ymm4
        vpxor %ymm4, %ymm13, %ymm4
        vmovdqa %ymm4, 192(%rdi)
        vpandn %ymm7, %ymm2, %ymm5
        vpxor %ymm5, %ymm14, %ymm5
        vmovdqa %ymm5, 224(%rdi)
        vpandn %ymm12, %ymm7, %ymm1
        vpxor %ymm2, %ymm1, %ymm1
        vmovdqa %ymm1, 256(%rdi)
        vpandn %ymm13, %ymm12, %ymm2
        vpxor %ymm7, %ymm2, %ymm2
        vmovdqa %ymm2, 288(%rdi)
        /* Decode candidates 16..23. */
        vpunpcklqdq %ymm5, %ymm4, %ymm12
        vpunpckhqdq %ymm5, %ymm4, %ymm4
        vpunpcklqdq %ymm1, %ymm5, %ymm13
        vpunpckhqdq %ymm1, %ymm5, %ymm5
        vperm2i128 $0x20, %ymm13, %ymm12, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%rax)
        vperm2i128 $0x20, %ymm5, %ymm4, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%r9)
        vperm2i128 $0x31, %ymm13, %ymm12, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%r10)
        vperm2i128 $0x31, %ymm5, %ymm4, %ymm1
        vpshufb %ymm15, %ymm1, %ymm1
        vpand %ymm0, %ymm1, %ymm1
        vmovdqa %ymm1, 64(%r8)
        /* Output row 2. */
        vpxor 160(%rsp), %ymm9, %ymm12
        vpxor 192(%rsp), %ymm10, %ymm13
        vmovdqa -96(%rsp), %ymm3
        vpxor 224(%rsp), %ymm3, %ymm3
        vpxor 256(%rsp), %ymm11, %ymm4
        vpxor 288(%rsp), %ymm8, %ymm14
        vpsrlq $19, %ymm12, %ymm5
        vpsllq $45, %ymm12, %ymm12
        vpor %ymm5, %ymm12, %ymm12
        vpsrlq $14, %ymm13, %ymm5
        vpsllq $50, %ymm13, %ymm13
        vpor %ymm5, %ymm13, %ymm13
        vpsrlq $59, %ymm3, %ymm5
        vpsllq $5, %ymm3, %ymm3
        vpor %ymm5, %ymm3, %ymm3
        vpsrlq $12, %ymm4, %ymm5
        vpsllq $52, %ymm4, %ymm4
        vpor %ymm5, %ymm4, %ymm4
        vpsrlq $2, %ymm14, %ymm5
        vpsllq $62, %ymm14, %ymm14
        vpor %ymm5, %ymm14, %ymm14
        vpandn %ymm3, %ymm13, %ymm5
        vpxor %ymm5, %ymm12, %ymm5
        vmovdqa %ymm5, 320(%rdi)
        vpandn %ymm4, %ymm3, %ymm6
        vpxor %ymm6, %ymm13, %ymm6
        vmovdqa %ymm6, 352(%rdi)
        /* Decode candidates 24..31. */
        vpunpcklqdq %ymm5, %ymm2, %ymm1
        vpunpckhqdq %ymm5, %ymm2, %ymm2
        vpunpcklqdq %ymm6, %ymm5, %ymm7
        vpunpckhqdq %ymm6, %ymm5, %ymm5
        vperm2i128 $0x20, %ymm7, %ymm1, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%rax)
        vperm2i128 $0x20, %ymm5, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%r9)
        vperm2i128 $0x31, %ymm7, %ymm1, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%r10)
        vperm2i128 $0x31, %ymm5, %ymm2, %ymm6
        vpshufb %ymm15, %ymm6, %ymm6
        vpand %ymm0, %ymm6, %ymm6
        vmovdqa %ymm6, 96(%r8)
        vpandn %ymm14, %ymm4, %ymm1
        vpxor %ymm3, %ymm1, %ymm1
        vmovdqa %ymm1, 384(%rdi)
        vpandn %ymm12, %ymm14, %ymm2
        vpxor %ymm4, %ymm2, %ymm2
        vmovdqa %ymm2, 416(%rdi)
        vpandn %ymm13, %ymm12, %ymm3
        vpxor %ymm3, %ymm14, %ymm3
        vmovdqa %ymm3, 448(%rdi)
        /* Decode candidates 32..39. */
        vpunpcklqdq %ymm2, %ymm1, %ymm12
        vpunpckhqdq %ymm2, %ymm1, %ymm1
        vpunpcklqdq %ymm3, %ymm2, %ymm13
        vpunpckhqdq %ymm3, %ymm2, %ymm2
        vperm2i128 $0x20, %ymm13, %ymm12, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%rax)
        vperm2i128 $0x20, %ymm2, %ymm1, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%r9)
        vperm2i128 $0x31, %ymm13, %ymm12, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%r10)
        vperm2i128 $0x31, %ymm2, %ymm1, %ymm3
        vpshufb %ymm15, %ymm3, %ymm3
        vpand %ymm0, %ymm3, %ymm3
        vmovdqa %ymm3, 128(%r8)
        vmovdqa -128(%rsp), %ymm15
        vmovdqa -96(%rsp), %ymm0
        /* Output row 3. */
        vpxor %ymm0, %ymm15, %ymm15
        vpxor 64(%rsp), %ymm11, %ymm12
        vpxor 96(%rsp), %ymm8, %ymm13
        vpxor 544(%rsp), %ymm9, %ymm4
        vpxor 128(%rsp), %ymm10, %ymm14
        vpsrlq $57, %ymm12, %ymm5
        vpsllq $7, %ymm12, %ymm12
        vpor %ymm5, %ymm12, %ymm12
        vpshufb 32(%rdx), %ymm13, %ymm13
        vpsrlq $10, %ymm4, %ymm5
        vpsllq $54, %ymm4, %ymm4
        vpor %ymm5, %ymm4, %ymm4
        vpsrlq $5, %ymm14, %ymm5
        vpsllq $59, %ymm14, %ymm14
        vpor %ymm5, %ymm14, %ymm14
        vpsrlq $28, %ymm15, %ymm5
        vpsllq $36, %ymm15, %ymm15
        vpor %ymm5, %ymm15, %ymm15
        vpandn %ymm4, %ymm13, %ymm5
        vpxor %ymm5, %ymm12, %ymm5
        vmovdqa %ymm5, 480(%rdi)
        vpandn %ymm14, %ymm4, %ymm1
        vpxor %ymm1, %ymm13, %ymm1
        vmovdqa %ymm1, 512(%rdi)
        /* Preserve words 17..19 for the next block. */
        vpandn %ymm15, %ymm14, %ymm2
        vpxor %ymm4, %ymm2, %ymm2
        /* Decode candidates 40..47. */
        vpunpcklqdq %ymm1, %ymm5, %ymm3
        vpunpckhqdq %ymm1, %ymm5, %ymm5
        vpunpcklqdq %ymm2, %ymm1, %ymm6
        vpunpckhqdq %ymm2, %ymm1, %ymm1
        vperm2i128 $0x20, %ymm6, %ymm3, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%rax)
        vperm2i128 $0x20, %ymm1, %ymm5, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%r9)
        vperm2i128 $0x31, %ymm6, %ymm3, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%r10)
        vperm2i128 $0x31, %ymm1, %ymm5, %ymm7
        vpshufb 128(%rdx), %ymm7, %ymm7
        vpand 160(%rdx), %ymm7, %ymm7
        vmovdqa %ymm7, 160(%r8)
        vpandn %ymm12, %ymm15, %ymm5
        vpxor %ymm5, %ymm14, %ymm5
        vpandn %ymm13, %ymm12, %ymm4
        vpxor %ymm4, %ymm15, %ymm4
        vmovdqa %ymm2, 544(%rdi)
        vmovdqa %ymm5, 576(%rdi)
        vmovdqa %ymm4, 608(%rdi)
        /* Output row 4. */
        vpxor 320(%rsp), %ymm10, %ymm12
        vpxor 352(%rsp), %ymm0, %ymm13
        vpxor 384(%rsp), %ymm11, %ymm1
        vpxor 416(%rsp), %ymm8, %ymm14
        vpxor 448(%rsp), %ymm9, %ymm3
        vpsrlq $22, %ymm12, %ymm8
        vpsllq $42, %ymm12, %ymm12
        vpor %ymm8, %ymm12, %ymm12
        vpsrlq $29, %ymm13, %ymm8
        vpsllq $35, %ymm13, %ymm13
        vpor %ymm8, %ymm13, %ymm13
        vpsrlq $45, %ymm1, %ymm8
        vpsllq $19, %ymm1, %ymm1
        vpor %ymm1, %ymm8, %ymm1
        vpsrlq $43, %ymm14, %ymm8
        vpsllq $21, %ymm14, %ymm14
        vpor %ymm8, %ymm14, %ymm14
        vpsrlq $18, %ymm3, %ymm8
        vpsllq $46, %ymm3, %ymm3
        vpor %ymm3, %ymm8, %ymm3
        vpandn %ymm1, %ymm13, %ymm8
        vpxor %ymm12, %ymm8, %ymm8
        vpandn %ymm14, %ymm1, %ymm9
        vpxor %ymm13, %ymm9, %ymm9
        vpandn %ymm3, %ymm14, %ymm10
        vpxor %ymm1, %ymm10, %ymm7
        vpandn %ymm12, %ymm3, %ymm0
        vpxor %ymm0, %ymm14, %ymm15
        vpandn %ymm13, %ymm12, %ymm6
        vpxor %ymm3, %ymm6, %ymm6
        vmovdqa %ymm8, 640(%rdi)
        vmovdqa %ymm9, 672(%rdi)
        vpxor %ymm2, %ymm7, %ymm1
        vpxor %ymm5, %ymm15, %ymm2
        vpxor %ymm4, %ymm6, %ymm3
        vmovdqa 128(%rdx), %ymm10
        vmovdqa 160(%rdx), %ymm0
        /* Decode candidates 48..55. */
        vpunpcklqdq %ymm4, %ymm5, %ymm11
        vpunpckhqdq %ymm4, %ymm5, %ymm5
        vpunpcklqdq %ymm8, %ymm4, %ymm12
        vpunpckhqdq %ymm8, %ymm4, %ymm4
        vperm2i128 $0x20, %ymm12, %ymm11, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%rax)
        vperm2i128 $0x20, %ymm4, %ymm5, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%r9)
        vperm2i128 $0x31, %ymm12, %ymm11, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%r10)
        vperm2i128 $0x31, %ymm4, %ymm5, %ymm13
        vpshufb %ymm10, %ymm13, %ymm13
        vpand %ymm0, %ymm13, %ymm13
        vmovdqa %ymm13, 192(%r8)
Lpq_post:
        subl $1, 480(%rsp)
        je Lpq_chain_done
        movq 488(%rsp), %r8
        movq 496(%rsp), %r9
        /* Only the five-tick A6 chain has four or two ticks
         * remaining. Store the completed scalar rate after the five
         * padded blocks, then restart iota at round zero. */
        cmpl $4, 480(%rsp)
        je Lpq_rate_one
        cmpl $2, 480(%rsp)
        jne Lpq_next_tick
        leaq 576(%r9), %rax
        jmp Lpq_save_rate
Lpq_rate_one:
        leaq 680(%r9), %rax
Lpq_save_rate:
        vmovdqu -96(%r14), %ymm0
        vmovdqu -64(%r14), %ymm4
        vmovdqu -32(%r14), %ymm5
        vmovdqu 0(%r14), %ymm10
        vmovdqu 32(%r14), %ymm11
        vmovdqu %ymm0, 0(%rax)
        vmovdqu %ymm4, 32(%rax)
        vmovdqu %ymm5, 64(%rax)
        vmovdqu %ymm10, 96(%rax)
        vmovdqu %ymm11, 128(%rax)
        movq 64(%r14), %r10
        movq %r10, 160(%rax)
        subq $2304, %rsi
Lpq_next_tick:
        addq $8, %r8
        addq $96, %rsi
        leaq -1152(%rsi), %rax
        testq %r14, %r14
        cmovzq %rax, %rsi
        testq %r9, %r9
        je Lpq_continue_squeeze
        addq $136, %r9
        jmp Lpq_continue_absorb
Lpq_chain_done:
        vmovdqa %ymm7, 704(%rdi)
        vmovdqa %ymm15, 736(%rdi)
        vmovdqa %ymm6, 768(%rdi)
        vzeroupper
        movq 504(%rsp), %rsp
        .cfi_def_cfa_register %rsp
        popq %r15
        .cfi_adjust_cfa_offset -8
        popq %r14
        .cfi_adjust_cfa_offset -8
        popq %r13
        .cfi_adjust_cfa_offset -8
        popq %r12
        .cfi_adjust_cfa_offset -8
        popq %rbp
        .cfi_adjust_cfa_offset -8
        popq %rbx
        .cfi_adjust_cfa_offset -8
        retq
        .cfi_endproc

MLD_ASM_FN_SIZE(stream_avx2)

/* SysV. Preserve lane zero of the interleaved state in rdi.
 * rsi supplies rho and rdx the three nonces with SHAKE suffix.
 * VEX vmovq clears the top 192 bits for the zero padding. */
.balign 4
.global MLD_ASM_NAMESPACE(pq_group)
MLD_ASM_FN_SYMBOL(pq_group)
        .cfi_startproc
        vmovq 0(%rdi), %xmm0
        vpbroadcastq 0(%rsi), %ymm4
        vpblendd $0xfc, %ymm4, %ymm0, %ymm0
        vmovdqa %ymm0, 0(%rdi)
        vmovq 32(%rdi), %xmm1
        vpbroadcastq 8(%rsi), %ymm4
        vpblendd $0xfc, %ymm4, %ymm1, %ymm1
        vmovdqa %ymm1, 32(%rdi)
        vmovq 64(%rdi), %xmm2
        vpbroadcastq 16(%rsi), %ymm4
        vpblendd $0xfc, %ymm4, %ymm2, %ymm2
        vmovdqa %ymm2, 64(%rdi)
        vmovq 96(%rdi), %xmm3
        vpbroadcastq 24(%rsi), %ymm4
        vpblendd $0xfc, %ymm4, %ymm3, %ymm3
        vmovdqa %ymm3, 96(%rdi)
        vmovq 128(%rdi), %xmm0
        vpblendd $0xfc, (%rdx), %ymm0, %ymm0
        vmovdqa %ymm0, 128(%rdi)
        vmovq 160(%rdi), %xmm1
        vmovdqa %ymm1, 160(%rdi)
        vmovq 192(%rdi), %xmm2
        vmovdqa %ymm2, 192(%rdi)
        vmovq 224(%rdi), %xmm3
        vmovdqa %ymm3, 224(%rdi)
        vmovq 256(%rdi), %xmm0
        vmovdqa %ymm0, 256(%rdi)
        vmovq 288(%rdi), %xmm1
        vmovdqa %ymm1, 288(%rdi)
        vmovq 320(%rdi), %xmm2
        vmovdqa %ymm2, 320(%rdi)
        vmovq 352(%rdi), %xmm3
        vmovdqa %ymm3, 352(%rdi)
        vmovq 384(%rdi), %xmm0
        vmovdqa %ymm0, 384(%rdi)
        vmovq 416(%rdi), %xmm1
        vmovdqa %ymm1, 416(%rdi)
        vmovq 448(%rdi), %xmm2
        vmovdqa %ymm2, 448(%rdi)
        vmovq 480(%rdi), %xmm3
        vmovdqa %ymm3, 480(%rdi)
        vmovq 512(%rdi), %xmm0
        vmovdqa %ymm0, 512(%rdi)
        vmovq 544(%rdi), %xmm1
        vmovdqa %ymm1, 544(%rdi)
        vmovq 576(%rdi), %xmm2
        vmovdqa %ymm2, 576(%rdi)
        vmovq 608(%rdi), %xmm3
        vmovdqa %ymm3, 608(%rdi)
        vpcmpeqd %ymm5, %ymm5, %ymm5
        vpsllq $63, %ymm5, %ymm5
        vmovq 640(%rdi), %xmm0
        vpblendd $0xfc, %ymm5, %ymm0, %ymm0
        vmovdqa %ymm0, 640(%rdi)
        vmovq 672(%rdi), %xmm1
        vmovdqa %ymm1, 672(%rdi)
        vmovq 704(%rdi), %xmm2
        vmovdqa %ymm2, 704(%rdi)
        vmovq 736(%rdi), %xmm3
        vmovdqa %ymm3, 736(%rdi)
        vmovq 768(%rdi), %xmm0
        vmovdqa %ymm0, 768(%rdi)
        vzeroupper
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_group)

/* Scalar SHAKE256 suffix adapted from ramosn (#161).
 * SysV rdi points to 25 words, rsi to the iota constants and rdx
 * to the last 288 bytes. Alternate between two local banks for
 * two rounds at a time. Return only the four digest words.
 * Carry three words in registers through the round boundary. */
.text
.balign 16
.global MLD_ASM_NAMESPACE(pq_keccak)
MLD_ASM_FN_SYMBOL(pq_keccak)
        .cfi_startproc
        pushq %rbx
        .cfi_adjust_cfa_offset 8
        .cfi_offset %rbx, -16
        pushq %rbp
        .cfi_adjust_cfa_offset 8
        .cfi_offset %rbp, -24
        pushq %r12
        .cfi_adjust_cfa_offset 8
        .cfi_offset %r12, -32
        pushq %r13
        .cfi_adjust_cfa_offset 8
        .cfi_offset %r13, -40
        pushq %r14
        .cfi_adjust_cfa_offset 8
        .cfi_offset %r14, -48
        pushq %r15
        .cfi_adjust_cfa_offset 8
        .cfi_offset %r15, -56
        subq $456, %rsp
        .cfi_adjust_cfa_offset 456
        leaq 192(%rsi), %rax
        movq %rax, 208(%rsp)
        movq %rsi, 216(%rsp)
        leaq 272(%rdx), %rax
        movq %rax, 224(%rsp)
        /* Keep the two alternating banks in this frame, at 0 and
         * 248. Only the first 32 bytes are needed after padding. */
        movq %rdi, 240(%rsp)
        vmovdqu 0(%rdi), %ymm0
        vmovdqu 32(%rdi), %ymm1
        vmovdqu 64(%rdi), %ymm2
        vmovdqu 96(%rdi), %ymm3
        vmovdqu 128(%rdi), %ymm4
        vmovdqu 160(%rdi), %ymm5
        vmovdqu %ymm0, 248(%rsp)
        vmovdqu %ymm1, 280(%rsp)
        vmovdqu %ymm2, 312(%rsp)
        vmovdqu %ymm3, 344(%rsp)
        vmovdqu %ymm4, 376(%rsp)
        vmovdqu %ymm5, 408(%rsp)
        movq 192(%rdi), %rax
        movq %rax, 440(%rsp)
Lpq_absorb288:
        movq 216(%rsp), %rdi
        movq %rdx, 232(%rsp)
        cmpq 224(%rsp), %rdx
        je Lpq_pad288
        vmovdqu 0(%rdx), %ymm0
        vpxor 248(%rsp), %ymm0, %ymm0
        vmovdqu %ymm0, 248(%rsp)
        vmovdqu 32(%rdx), %ymm1
        vpxor 280(%rsp), %ymm1, %ymm1
        vmovdqu %ymm1, 280(%rsp)
        vmovdqu 64(%rdx), %ymm2
        vpxor 312(%rsp), %ymm2, %ymm2
        vmovdqu %ymm2, 312(%rsp)
        vmovdqu 96(%rdx), %ymm3
        vpxor 344(%rsp), %ymm3, %ymm3
        vmovdqu %ymm3, 344(%rsp)
        movq 128(%rdx), %rax
        xorq %rax, 376(%rsp)
        jmp Lpq_init288
Lpq_pad288:
        movq 0(%rdx), %rax
        movq 8(%rdx), %rbx
        xorq %rax, 248(%rsp)
        xorq %rbx, 256(%rsp)
        xorq $31, 264(%rsp)
        movabsq $0x8000000000000000, %rax
        xorq %rax, 376(%rsp)
Lpq_init288:
        movq 248(%rsp), %r14
        movq 256(%rsp), %r15
        movq 264(%rsp), %rsi
        movq 272(%rsp), %rbp
        movq 280(%rsp), %r8
        xorq 288(%rsp), %r14
        xorq 296(%rsp), %r15
        xorq 304(%rsp), %rsi
        xorq 312(%rsp), %rbp
        xorq 320(%rsp), %r8
        xorq 328(%rsp), %r14
        xorq 336(%rsp), %r15
        xorq 344(%rsp), %rsi
        xorq 352(%rsp), %rbp
        xorq 360(%rsp), %r8
        xorq 368(%rsp), %r14
        xorq 376(%rsp), %r15
        xorq 384(%rsp), %rsi
        xorq 392(%rsp), %rbp
        xorq 400(%rsp), %r8
        xorq 408(%rsp), %r14
        xorq 416(%rsp), %r15
        xorq 424(%rsp), %rsi
        xorq 432(%rsp), %rbp
        xorq 440(%rsp), %r8
        /* Carry 18, 22 and 24. Word 18 feeds row zero and
         * the late parity for column three. */
        movq 392(%rsp), %rbx
        movq 424(%rsp), %rcx
        movq 440(%rsp), %rdx
        /* rdi walks the round constants across both rounds. */
Lpq_pair:
        /* Compute all five column differences from the live parities.
         * Load state words independently where their destinations are
         * free. The first round writes to the low bank. The next one
         * writes to the high bank, starting with the digest row. */
        rorxq $63, %r14, %r13
        rorxq $63, %r8, %r12
        movq 248(%rsp), %rax
        rorxq $63, %rsi, %r10
        rorxq $63, %rbp, %r11
        xorq %rbp, %r13
        xorq %rsi, %r12
        movq 344(%rsp), %rsi
        xorq %r12, %rbx
        rorxq $43, %rbx, %rbp
        movq 296(%rsp), %rbx
        rorxq $63, %r15, %r9
        xorq %r15, %r11
        xorq %r13, %rdx
        xorq %r8, %r9
        rorxq $50, %rdx, %r8
        andnq %r8, %rbp, %rdx
        xorq %r11, %rsi
        rorxq $21, %rsi, %rsi
        xorq %r14, %r10
        xorq %r9, %rax
        xorq %r10, %rbx
        rorxq $20, %rbx, %rbx
        andnq %rbp, %rsi, %r15
        andnq %rsi, %rbx, %r14
        xorq %rdx, %rsi
        andnq %rax, %r8, %rdx
        xorq %r11, %rcx
        xorq %rbp, %rdx
        movq 376(%rsp), %rbp
        movq %rdx, 24(%rsp)
        andnq %rbx, %rax, %rdx
        xorq %r8, %rdx
        rorxq $3, %rcx, %r8
        movq 328(%rsp), %rcx
        xorq %rbx, %r15
        movq 320(%rsp), %rbx
        xorq %rax, %r14
        movq 272(%rsp), %rax
        xorq 0(%rdi), %r14
        movq %rdx, 32(%rsp)
        movq %r15, 8(%rsp)
        movq %rsi, 16(%rsp)
        xorq %r10, %rbp
        rorxq $19, %rbp, %rbp
        movq %r14, 0(%rsp)
        xorq %r12, %rax
        rorxq $36, %rax, %rax
        xorq %r13, %rbx
        rorxq $44, %rbx, %rbx
        xorq %r9, %rcx
        rorxq $61, %rcx, %rcx
        andnq %rcx, %rbx, %rdx
        xorq %rax, %rdx
        movq %rdx, 40(%rsp)
        xorq %rdx, %r14
        andnq %rbp, %rcx, %rdx
        xorq %rbx, %rdx
        movq %rdx, 48(%rsp)
        xorq %rdx, %r15
        andnq %r8, %rbp, %rdx
        xorq %rcx, %rdx
        movq 352(%rsp), %rcx
        movq %rdx, 56(%rsp)
        xorq %rdx, %rsi
        andnq %rax, %r8, %rdx
        xorq %rbp, %rdx
        movq 400(%rsp), %rbp
        movq %rdx, 64(%rsp)
        andnq %rbx, %rax, %rdx
        movq 304(%rsp), %rbx
        movq 256(%rsp), %rax
        xorq %r8, %rdx
        movq 408(%rsp), %r8
        movq %rdx, 72(%rsp)
        xorq %r12, %rcx
        rorxq $39, %rcx, %rcx
        xorq %r11, %rbx
        rorxq $58, %rbx, %rbx
        xorq %r10, %rax
        rorxq $63, %rax, %rax
        xorq %r13, %rbp
        rorxq $56, %rbp, %rbp
        andnq %rcx, %rbx, %rdx
        xorq %rax, %rdx
        movq %rdx, 80(%rsp)
        xorq %rdx, %r14
        xorq %r9, %r8
        rorxq $46, %r8, %r8
        andnq %rbp, %rcx, %rdx
        xorq %rbx, %rdx
        movq %rdx, 88(%rsp)
        xorq %rdx, %r15
        andnq %r8, %rbp, %rdx
        xorq %rcx, %rdx
        movq 288(%rsp), %rcx
        movq %rdx, 96(%rsp)
        xorq %rdx, %rsi
        andnq %rax, %r8, %rdx
        xorq %rbp, %rdx
        movq 384(%rsp), %rbp
        movq %rdx, 104(%rsp)
        andnq %rbx, %rax, %rdx
        movq 336(%rsp), %rbx
        movq 280(%rsp), %rax
        xorq %r8, %rdx
        movq 432(%rsp), %r8
        movq %rdx, 112(%rsp)
        xorq %r9, %rcx
        rorxq $28, %rcx, %rcx
        xorq 368(%rsp), %r9
        xorq %r13, %rax
        rorxq $37, %rax, %rax
        xorq %r10, %rbx
        rorxq $54, %rbx, %rbx
        xorq %r11, %rbp
        rorxq $49, %rbp, %rbp
        xorq 264(%rsp), %r11
        xorq %r12, %r8
        xorq 312(%rsp), %r12
        rorxq $8, %r8, %r8
        xorq 360(%rsp), %r13
        andnq %rbx, %rcx, %rdx
        xorq %rax, %rdx
        movq %rdx, 120(%rsp)
        xorq 416(%rsp), %r10
        xorq %rdx, %r14
        andnq %rbp, %rbx, %rdx
        xorq %rcx, %rdx
        movq %rdx, 128(%rsp)
        xorq %rdx, %r15
        andnq %r8, %rbp, %rdx
        rorxq $23, %r9, %r9
        xorq %rbx, %rdx
        movq %rdx, 136(%rsp)
        andnq %rax, %r8, %rbx
        xorq %rbp, %rbx
        movq 24(%rsp), %rbp
        xorq 64(%rsp), %rbp
        xorq %rdx, %rsi
        andnq %rcx, %rax, %rdx
        rorxq $2, %r11, %rax
        rorxq $25, %r13, %rcx
        rorxq $9, %r12, %r11
        rorxq $62, %r10, %r10
        xorq %rdx, %r8
        movq %r8, 152(%rsp)
        xorq 32(%rsp), %r8
        xorq 72(%rsp), %r8
        andnq %rcx, %r11, %rdx
        xorq 104(%rsp), %rbp
        xorq %rax, %rdx
        movq %rdx, 160(%rsp)
        xorq %rdx, %r14
        andnq %r9, %rcx, %rdx
        xorq %r11, %rdx
        xorq %rdx, %r15
        movq %rdx, 168(%rsp)
        xorq 112(%rsp), %r8
        andnq %r10, %r9, %rdx
        rorxq $63, %r14, %r13
        xorq %rdx, %rcx
        andnq %rax, %r10, %rdx
        xorq %r9, %rdx
        movq %rdx, 184(%rsp)
        xorq %rcx, %rsi
        rorxq $63, %r15, %r9
        xorq %rbx, %rbp
        xorq %rdx, %rbp
        andnq %r11, %rax, %rdx
        movq 0(%rsp), %rax
        rorxq $63, %rbp, %r11
        xorq %r10, %rdx
        rorxq $63, %rsi, %r10
        xorq %rdx, %r8
        rorxq $63, %r8, %r12
        xorq %rsi, %r12
        movq 96(%rsp), %rsi
        xorq %r12, %rbx
        xorq %rbp, %r13
        rorxq $43, %rbx, %rbp
        movq 48(%rsp), %rbx
        xorq %r15, %r11
        xorq %r14, %r10
        xorq %r8, %r9
        xorq %r13, %rdx
        rorxq $50, %rdx, %r8
        xorq %r11, %rsi
        rorxq $21, %rsi, %rsi
        xorq %r9, %rax
        xorq %r10, %rbx
        rorxq $20, %rbx, %rbx
        andnq %r8, %rbp, %rdx
        andnq %rsi, %rbx, %r14
        xorq %rax, %r14
        xorq 8(%rdi), %r14
        andnq %rbp, %rsi, %r15
        xorq %rdx, %rsi
        movq %rsi, 264(%rsp)
        andnq %rax, %r8, %rdx
        xorq %rbp, %rdx
        movq %rdx, 272(%rsp)
        xorq %rbx, %r15
        movq %r15, 256(%rsp)
        addq $16, %rdi
        movq %r14, 248(%rsp)
        cmpq 208(%rsp), %rdi
        jne Lpq_continue288
        movq 232(%rsp), %rdx
        cmpq 224(%rsp), %rdx
        je Lpq_done288
Lpq_continue288:
        movq 128(%rsp), %rbp
        andnq %rbx, %rax, %rdx
        movq 72(%rsp), %rbx
        movq 24(%rsp), %rax
        xorq %r11, %rcx
        xorq %r8, %rdx
        rorxq $3, %rcx, %r8
        movq 80(%rsp), %rcx
        movq %rdx, 280(%rsp)
        xorq %r10, %rbp
        rorxq $19, %rbp, %rbp
        xorq %r13, %rbx
        rorxq $44, %rbx, %rbx
        xorq %r9, %rcx
        rorxq $61, %rcx, %rcx
        xorq %r12, %rax
        rorxq $36, %rax, %rax
        andnq %rcx, %rbx, %rdx
        xorq %rax, %rdx
        movq %rdx, 288(%rsp)
        xorq %rdx, %r14
        andnq %rbp, %rcx, %rdx
        xorq %rbx, %rdx
        movq %rdx, 296(%rsp)
        xorq %rdx, %r15
        andnq %r8, %rbp, %rdx
        xorq %rcx, %rdx
        movq 104(%rsp), %rcx
        movq %rdx, 304(%rsp)
        xorq %rdx, %rsi
        andnq %rax, %r8, %rdx
        xorq %rbp, %rdx
        movq 152(%rsp), %rbp
        movq %rdx, 312(%rsp)
        andnq %rbx, %rax, %rdx
        movq 56(%rsp), %rbx
        movq 8(%rsp), %rax
        xorq %r8, %rdx
        movq 160(%rsp), %r8
        movq %rdx, 320(%rsp)
        xorq %r12, %rcx
        rorxq $39, %rcx, %rcx
        xorq %r10, %rax
        rorxq $63, %rax, %rax
        xorq %r11, %rbx
        rorxq $58, %rbx, %rbx
        xorq %r13, %rbp
        rorxq $56, %rbp, %rbp
        xorq %r9, %r8
        rorxq $46, %r8, %r8
        andnq %rcx, %rbx, %rdx
        xorq %rax, %rdx
        movq %rdx, 328(%rsp)
        xorq %rdx, %r14
        andnq %rbp, %rcx, %rdx
        xorq %rbx, %rdx
        movq %rdx, 336(%rsp)
        xorq %rdx, %r15
        andnq %r8, %rbp, %rdx
        xorq %rcx, %rdx
        movq 40(%rsp), %rcx
        xorq %rdx, %rsi
        movq %rdx, 344(%rsp)
        andnq %rax, %r8, %rdx
        xorq %rbp, %rdx
        movq 136(%rsp), %rbp
        movq %rdx, 352(%rsp)
        andnq %rbx, %rax, %rdx
        movq 32(%rsp), %rax
        movq 88(%rsp), %rbx
        xorq %r8, %rdx
        movq 184(%rsp), %r8
        movq %rdx, 360(%rsp)
        xorq %r9, %rcx
        rorxq $28, %rcx, %rcx
        xorq %r13, %rax
        rorxq $37, %rax, %rax
        xorq %r10, %rbx
        rorxq $54, %rbx, %rbx
        xorq %r11, %rbp
        rorxq $49, %rbp, %rbp
        xorq 16(%rsp), %r11
        xorq 112(%rsp), %r13
        xorq 120(%rsp), %r9
        andnq %rbx, %rcx, %rdx
        xorq %rax, %rdx
        movq %rdx, 368(%rsp)
        xorq %r12, %r8
        rorxq $8, %r8, %r8
        xorq 64(%rsp), %r12
        xorq 168(%rsp), %r10
        xorq %rdx, %r14
        andnq %rbp, %rbx, %rdx
        xorq %rcx, %rdx
        xorq %rdx, %r15
        movq %rdx, 376(%rsp)
        andnq %r8, %rbp, %rdx
        xorq %rbx, %rdx
        rorxq $23, %r9, %r9
        movq %rdx, 384(%rsp)
        xorq %rdx, %rsi
        andnq %rax, %r8, %rbx
        rorxq $62, %r10, %r10
        andnq %rcx, %rax, %rdx
        rorxq $25, %r13, %rcx
        rorxq $2, %r11, %rax
        rorxq $9, %r12, %r11
        xorq %rbp, %rbx
        movq 272(%rsp), %rbp
        xorq 312(%rsp), %rbp
        xorq %rdx, %r8
        movq %r8, 400(%rsp)
        xorq 280(%rsp), %r8
        xorq 320(%rsp), %r8
        andnq %rcx, %r11, %rdx
        xorq 352(%rsp), %rbp
        xorq %rax, %rdx
        movq %rdx, 408(%rsp)
        xorq %rdx, %r14
        andnq %r9, %rcx, %rdx
        xorq %r11, %rdx
        movq %rdx, 416(%rsp)
        xorq %rdx, %r15
        andnq %r10, %r9, %rdx
        xorq 360(%rsp), %r8
        xorq %rdx, %rcx
        andnq %rax, %r10, %rdx
        xorq %r9, %rdx
        movq %rdx, 432(%rsp)
        xorq %rcx, %rsi
        xorq %rbx, %rbp
        xorq %rdx, %rbp
        andnq %r11, %rax, %rdx
        xorq %r10, %rdx
        xorq %rdx, %r8
        cmpq 208(%rsp), %rdi
        jne Lpq_pair
        movq %rbx, 392(%rsp)
        movq %rcx, 424(%rsp)
        movq %rdx, 440(%rsp)
        movq 232(%rsp), %rdx
        addq $136, %rdx
        jmp Lpq_absorb288
Lpq_done288:
        movq 240(%rsp), %rdi
        vmovdqu 248(%rsp), %ymm0
        vmovdqu %ymm0, 0(%rdi)
        vzeroupper
        addq $456, %rsp
        .cfi_adjust_cfa_offset -456
        popq %r15
        .cfi_adjust_cfa_offset -8
        .cfi_restore %r15
        popq %r14
        .cfi_adjust_cfa_offset -8
        .cfi_restore %r14
        popq %r13
        .cfi_adjust_cfa_offset -8
        .cfi_restore %r13
        popq %r12
        .cfi_adjust_cfa_offset -8
        .cfi_restore %r12
        popq %rbp
        .cfi_adjust_cfa_offset -8
        .cfi_restore %rbp
        popq %rbx
        .cfi_adjust_cfa_offset -8
        .cfi_restore %rbx
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_keccak)

#endif /* MLD_SYS_X86_64_AVX2 && MLD_FIPS202_X86_64_NEED_X4_AVX2 && \
          !MLD_CONFIG_MULTILEVEL_NO_SHARED */

#if defined(__ELF__)
.section .note.GNU-stack,"",%progbits
#endif
