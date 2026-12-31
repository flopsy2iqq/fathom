OUTPUT_ARCH(riscv)
ENTRY(loader)
SECTIONS
{
    .text 0x48020000 : { *(.entry) *(.text .text.*) *(.rodata .rodata.* .srodata .srodata.*) }
    ASSERT(SIZEOF(.text) <= 0x200, "the loader must end before the payload")
    .data : { *(.data .data.* .sdata .sdata.* .bss .bss.* .sbss .sbss.* COMMON) }
    ASSERT(SIZEOF(.data) == 0, "the loader has no writable data")
    /DISCARD/ : { *(.comment .riscv.attributes .eh_frame .note*) }
}
