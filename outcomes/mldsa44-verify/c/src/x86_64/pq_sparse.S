/* SPDX-License-Identifier: Apache-2.0 OR ISC OR MIT */
/* SysV. rdi is the inverse output, rsi the first 64-byte line of the
 * doubled window built by pq_t1, rdx the 39 biased byte offsets from
 * pq_ball, rcx the 39 dword sign masks and r8 the scaled word corrections.
 * Add the negated product as explained in pq_ball.
 * Signs are data. Only offsets select memory.
 * Line j of the window holds the logical 32-byte chunks j and j+1, so
 * the sixteen chunks of one term are 64 bytes apart and each load
 * stays inside one cache line.
 * Process two 128-coefficient halves. Seed eight sums with the first
 * term and accumulate 38 more, keeping all accumulators in registers. */
#include "backend.h"

.text
.balign 4
.global MLD_ASM_NAMESPACE(pq_sparse)
MLD_ASM_FN_SYMBOL(pq_sparse)
        .cfi_startproc
        movq %rdi, %r10
        movl $2, %r11d
        addq $78, %rdx
        addq $156, %rcx
Lpq_half:
        movzwl -78(%rdx), %eax
        leaq (%rsi,%rax), %rax
        vpbroadcastd -156(%rcx), %ymm8
        movzwl -76(%rdx), %edi
        leaq (%rsi,%rdi), %rdi
        vpxor -256(%rax), %ymm8, %ymm0
        vpbroadcastd -152(%rcx), %ymm9
        vpxor -192(%rax), %ymm8, %ymm1
        vpxor -128(%rax), %ymm8, %ymm2
        vpxor -64(%rax), %ymm8, %ymm3
        vpxor 0(%rax), %ymm8, %ymm4
        vpxor 64(%rax), %ymm8, %ymm5
        vpxor 128(%rax), %ymm8, %ymm6
        vpxor 192(%rax), %ymm8, %ymm7
        vpxor -128(%rdi), %ymm9, %ymm12
        vpaddw %ymm2, %ymm12, %ymm2
        vpxor -64(%rdi), %ymm9, %ymm13
        vpaddw %ymm3, %ymm13, %ymm3
        vpxor 0(%rdi), %ymm9, %ymm14
        vpaddw %ymm4, %ymm14, %ymm4
        vpxor 64(%rdi), %ymm9, %ymm15
        vpaddw %ymm5, %ymm15, %ymm5
        movzwl -74(%rdx), %eax
        leaq (%rsi,%rax), %rax
        vpxor 128(%rdi), %ymm9, %ymm10
        vpbroadcastd -148(%rcx), %ymm8
        vpaddw %ymm6, %ymm10, %ymm6
        vpxor 192(%rdi), %ymm9, %ymm11
        vpaddw %ymm7, %ymm11, %ymm7
        vpxor -256(%rdi), %ymm9, %ymm12
        vpaddw %ymm0, %ymm12, %ymm0
        vpxor -192(%rdi), %ymm9, %ymm13
        vpaddw %ymm1, %ymm13, %ymm1
        vpxor 0(%rax), %ymm8, %ymm14
        vpaddw %ymm4, %ymm14, %ymm4
        vpxor 64(%rax), %ymm8, %ymm15
        vpaddw %ymm5, %ymm15, %ymm5
        vpxor 128(%rax), %ymm8, %ymm10
        vpaddw %ymm6, %ymm10, %ymm6
        vpxor 192(%rax), %ymm8, %ymm11
        vpaddw %ymm7, %ymm11, %ymm7
        vpxor -256(%rax), %ymm8, %ymm12
        vpaddw %ymm0, %ymm12, %ymm0
        vpxor -192(%rax), %ymm8, %ymm13
        vpaddw %ymm1, %ymm13, %ymm1
        vpxor -128(%rax), %ymm8, %ymm14
        vpaddw %ymm2, %ymm14, %ymm2
        vpxor -64(%rax), %ymm8, %ymm15
        vpaddw %ymm3, %ymm15, %ymm3
        movq $-72, %r9
        /* r9 counts bytes from the end of the position and sign
         * arrays. Alternate eax/edi for the next pair of inputs.
         * Compute each window base once for eight short vector loads. */
Lpq_sparse_loop:
        movzwl 0(%rdx,%r9), %eax
        leaq (%rsi,%rax), %rax
        vpbroadcastd 0(%rcx,%r9,2), %ymm8
        vpxor -256(%rax), %ymm8, %ymm10
        vpaddw %ymm0, %ymm10, %ymm0
        vpxor -192(%rax), %ymm8, %ymm11
        vpaddw %ymm1, %ymm11, %ymm1
        vpxor -128(%rax), %ymm8, %ymm12
        vpaddw %ymm2, %ymm12, %ymm2
        vpxor -64(%rax), %ymm8, %ymm13
        vpaddw %ymm3, %ymm13, %ymm3
        movzwl 2(%rdx,%r9), %edi
        leaq (%rsi,%rdi), %rdi
        vpxor 0(%rax), %ymm8, %ymm14
        vpbroadcastd 4(%rcx,%r9,2), %ymm9
        vpaddw %ymm4, %ymm14, %ymm4
        vpxor 64(%rax), %ymm8, %ymm15
        vpaddw %ymm5, %ymm15, %ymm5
        vpxor 128(%rax), %ymm8, %ymm10
        vpaddw %ymm6, %ymm10, %ymm6
        vpxor 192(%rax), %ymm8, %ymm11
        vpaddw %ymm7, %ymm11, %ymm7
        vpxor -128(%rdi), %ymm9, %ymm12
        vpaddw %ymm2, %ymm12, %ymm2
        vpxor -64(%rdi), %ymm9, %ymm13
        vpaddw %ymm3, %ymm13, %ymm3
        vpxor 0(%rdi), %ymm9, %ymm14
        vpaddw %ymm4, %ymm14, %ymm4
        vpxor 64(%rdi), %ymm9, %ymm15
        vpaddw %ymm5, %ymm15, %ymm5
        movzwl 4(%rdx,%r9), %eax
        leaq (%rsi,%rax), %rax
        vpxor 128(%rdi), %ymm9, %ymm10
        vpbroadcastd 8(%rcx,%r9,2), %ymm8
        vpaddw %ymm6, %ymm10, %ymm6
        vpxor 192(%rdi), %ymm9, %ymm11
        vpaddw %ymm7, %ymm11, %ymm7
        vpxor -256(%rdi), %ymm9, %ymm12
        vpaddw %ymm0, %ymm12, %ymm0
        vpxor -192(%rdi), %ymm9, %ymm13
        vpaddw %ymm1, %ymm13, %ymm1
        vpxor 0(%rax), %ymm8, %ymm14
        vpaddw %ymm4, %ymm14, %ymm4
        vpxor 64(%rax), %ymm8, %ymm15
        vpaddw %ymm5, %ymm15, %ymm5
        vpxor 128(%rax), %ymm8, %ymm10
        vpaddw %ymm6, %ymm10, %ymm6
        vpxor 192(%rax), %ymm8, %ymm11
        vpaddw %ymm7, %ymm11, %ymm7
        movzwl 6(%rdx,%r9), %edi
        leaq (%rsi,%rdi), %rdi
        vpxor -256(%rax), %ymm8, %ymm12
        vpbroadcastd 12(%rcx,%r9,2), %ymm9
        vpaddw %ymm0, %ymm12, %ymm0
        vpxor -192(%rax), %ymm8, %ymm13
        vpaddw %ymm1, %ymm13, %ymm1
        vpxor -128(%rax), %ymm8, %ymm14
        vpaddw %ymm2, %ymm14, %ymm2
        vpxor -64(%rax), %ymm8, %ymm15
        vpaddw %ymm3, %ymm15, %ymm3
        vpxor 128(%rdi), %ymm9, %ymm10
        vpaddw %ymm6, %ymm10, %ymm6
        vpxor 192(%rdi), %ymm9, %ymm11
        vpaddw %ymm7, %ymm11, %ymm7
        vpxor -256(%rdi), %ymm9, %ymm12
        vpaddw %ymm0, %ymm12, %ymm0
        vpxor -192(%rdi), %ymm9, %ymm13
        vpaddw %ymm1, %ymm13, %ymm1
        movzwl 8(%rdx,%r9), %eax
        leaq (%rsi,%rax), %rax
        vpxor -128(%rdi), %ymm9, %ymm14
        vpbroadcastd 16(%rcx,%r9,2), %ymm8
        vpaddw %ymm2, %ymm14, %ymm2
        vpxor -64(%rdi), %ymm9, %ymm15
        vpaddw %ymm3, %ymm15, %ymm3
        vpxor 0(%rdi), %ymm9, %ymm10
        vpaddw %ymm4, %ymm10, %ymm4
        vpxor 64(%rdi), %ymm9, %ymm11
        vpaddw %ymm5, %ymm11, %ymm5
        vpxor -256(%rax), %ymm8, %ymm12
        vpaddw %ymm0, %ymm12, %ymm0
        vpxor -192(%rax), %ymm8, %ymm13
        vpaddw %ymm1, %ymm13, %ymm1
        vpxor -128(%rax), %ymm8, %ymm14
        vpaddw %ymm2, %ymm14, %ymm2
        vpxor -64(%rax), %ymm8, %ymm15
        vpaddw %ymm3, %ymm15, %ymm3
        movzwl 10(%rdx,%r9), %edi
        leaq (%rsi,%rdi), %rdi
        vpxor 0(%rax), %ymm8, %ymm10
        vpbroadcastd 20(%rcx,%r9,2), %ymm9
        vpaddw %ymm4, %ymm10, %ymm4
        vpxor 64(%rax), %ymm8, %ymm11
        vpaddw %ymm5, %ymm11, %ymm5
        vpxor 128(%rax), %ymm8, %ymm12
        vpaddw %ymm6, %ymm12, %ymm6
        vpxor 192(%rax), %ymm8, %ymm13
        vpaddw %ymm7, %ymm13, %ymm7
        vpxor -128(%rdi), %ymm9, %ymm14
        vpaddw %ymm2, %ymm14, %ymm2
        vpxor -64(%rdi), %ymm9, %ymm15
        vpaddw %ymm3, %ymm15, %ymm3
        vpxor 0(%rdi), %ymm9, %ymm10
        vpaddw %ymm4, %ymm10, %ymm4
        vpxor 64(%rdi), %ymm9, %ymm11
        vpaddw %ymm5, %ymm11, %ymm5
        vpxor 128(%rdi), %ymm9, %ymm12
        vpaddw %ymm6, %ymm12, %ymm6
        vpxor 192(%rdi), %ymm9, %ymm13
        vpaddw %ymm7, %ymm13, %ymm7
        vpxor -256(%rdi), %ymm9, %ymm14
        vpaddw %ymm0, %ymm14, %ymm0
        vpxor -192(%rdi), %ymm9, %ymm15
        vpaddw %ymm1, %ymm15, %ymm1
        addq $12, %r9
        jne Lpq_sparse_loop
        /* Each 16-bit sum S is at most 39*1023. Interleave
         * 8*b and S as one unsigned dword. The logical shift
         * (65536*S + 8*b) >> 3 gives 8192*S + b exactly. */
        vmovdqa 0(%r8), %ymm8
        vmovdqa 32(%r8), %ymm12
        vpermq $0xd8, %ymm0, %ymm9
        vpermq $0xd8, %ymm1, %ymm13
        vpunpcklwd %ymm9, %ymm8, %ymm10
        vpunpcklwd %ymm13, %ymm12, %ymm14
        vpunpckhwd %ymm9, %ymm8, %ymm11
        vpunpckhwd %ymm13, %ymm12, %ymm15
        vpsrld $3, %ymm10, %ymm10
        vpsrld $3, %ymm14, %ymm14
        vpsrld $3, %ymm11, %ymm11
        vpsrld $3, %ymm15, %ymm15
        vpaddd 0(%r10), %ymm10, %ymm10
        vpaddd 64(%r10), %ymm14, %ymm14
        vpaddd 32(%r10), %ymm11, %ymm11
        vpaddd 96(%r10), %ymm15, %ymm15
        vmovdqa %ymm10, 0(%r10)
        vmovdqa %ymm14, 64(%r10)
        vmovdqa %ymm11, 32(%r10)
        vmovdqa %ymm15, 96(%r10)
        vmovdqa 64(%r8), %ymm8
        vmovdqa 96(%r8), %ymm12
        vpermq $0xd8, %ymm2, %ymm9
        vpermq $0xd8, %ymm3, %ymm13
        vpunpcklwd %ymm9, %ymm8, %ymm10
        vpunpcklwd %ymm13, %ymm12, %ymm14
        vpunpckhwd %ymm9, %ymm8, %ymm11
        vpunpckhwd %ymm13, %ymm12, %ymm15
        vpsrld $3, %ymm10, %ymm10
        vpsrld $3, %ymm14, %ymm14
        vpsrld $3, %ymm11, %ymm11
        vpsrld $3, %ymm15, %ymm15
        vpaddd 128(%r10), %ymm10, %ymm10
        vpaddd 192(%r10), %ymm14, %ymm14
        vpaddd 160(%r10), %ymm11, %ymm11
        vpaddd 224(%r10), %ymm15, %ymm15
        vmovdqa %ymm10, 128(%r10)
        vmovdqa %ymm14, 192(%r10)
        vmovdqa %ymm11, 160(%r10)
        vmovdqa %ymm15, 224(%r10)
        vmovdqa 128(%r8), %ymm8
        vmovdqa 160(%r8), %ymm12
        vpermq $0xd8, %ymm4, %ymm9
        vpermq $0xd8, %ymm5, %ymm13
        vpunpcklwd %ymm9, %ymm8, %ymm10
        vpunpcklwd %ymm13, %ymm12, %ymm14
        vpunpckhwd %ymm9, %ymm8, %ymm11
        vpunpckhwd %ymm13, %ymm12, %ymm15
        vpsrld $3, %ymm10, %ymm10
        vpsrld $3, %ymm14, %ymm14
        vpsrld $3, %ymm11, %ymm11
        vpsrld $3, %ymm15, %ymm15
        vpaddd 256(%r10), %ymm10, %ymm10
        vpaddd 320(%r10), %ymm14, %ymm14
        vpaddd 288(%r10), %ymm11, %ymm11
        vpaddd 352(%r10), %ymm15, %ymm15
        vmovdqa %ymm10, 256(%r10)
        vmovdqa %ymm14, 320(%r10)
        vmovdqa %ymm11, 288(%r10)
        vmovdqa %ymm15, 352(%r10)
        vmovdqa 192(%r8), %ymm8
        vmovdqa 224(%r8), %ymm12
        vpermq $0xd8, %ymm6, %ymm9
        vpermq $0xd8, %ymm7, %ymm13
        vpunpcklwd %ymm9, %ymm8, %ymm10
        vpunpcklwd %ymm13, %ymm12, %ymm14
        vpunpckhwd %ymm9, %ymm8, %ymm11
        vpunpckhwd %ymm13, %ymm12, %ymm15
        vpsrld $3, %ymm10, %ymm10
        vpsrld $3, %ymm14, %ymm14
        vpsrld $3, %ymm11, %ymm11
        vpsrld $3, %ymm15, %ymm15
        vpaddd 384(%r10), %ymm10, %ymm10
        vpaddd 448(%r10), %ymm14, %ymm14
        vpaddd 416(%r10), %ymm11, %ymm11
        vpaddd 480(%r10), %ymm15, %ymm15
        vmovdqa %ymm10, 384(%r10)
        vmovdqa %ymm14, 448(%r10)
        vmovdqa %ymm11, 416(%r10)
        vmovdqa %ymm15, 480(%r10)
        addq $512, %rsi
        addq $512, %r10
        addq $256, %r8
        subl $1, %r11d
        jne Lpq_half
        vzeroupper
        retq
        .cfi_endproc
MLD_ASM_FN_SIZE(pq_sparse)
#if defined(__ELF__)
.section .note.GNU-stack,"",%progbits
#endif
