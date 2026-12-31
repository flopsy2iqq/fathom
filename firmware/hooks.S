/* Blob header and the main-loop entry. The stock call site jumps to poll_entry, which runs
   the service and then the instruction that the jump replaced. */
#include "version.h"
    .section .header,"a"
    .globl header
header:
    .word 0x4d485446, FATHOM_VERSION, poll_entry, engine_block
    .word __code_start, __code_end, __data_start, __data_end

    .section .text.entry,"ax"
    .globl poll_entry
poll_entry:
    addi sp,sp,-16
    sw ra,12(sp)
    call service
    lw ra,12(sp)
    addi sp,sp,16
    lui a5,0x106
    lbu a5,0x4f9(a5)
    lui t0,%hi(0x4cbc)
    jr %lo(0x4cbc)(t0)
