/* Code runs from instruction RAM above the stock image. State lives in data RAM above the
   stock zero-initialised area. Both ranges held power-up noise on a running device. */
OUTPUT_ARCH(riscv)
ENTRY(poll_entry)
MEMORY
{
    CODE (rx) : ORIGIN = 0x9380, LENGTH = 0x2c80
    DATA (rw) : ORIGIN = 0x123c00, LENGTH = 0x2400
}
SECTIONS
{
    .text 0x9380 : {
        __code_start = .;
        KEEP(*(.header))
        *(.text.entry) *(.text .text.*) *(.rodata .rodata.* .srodata .srodata.*)
        . = ALIGN(4);
        __code_end = .;
    } > CODE
    .bss 0x123c00 (NOLOAD) : {
        __data_start = .;
        *(.bss .bss.* .sbss .sbss.* COMMON)
        . = ALIGN(4);
        __data_end = .;
    } > DATA
    .data : { *(.data .data.* .sdata .sdata.*) } > DATA
    ASSERT(SIZEOF(.data) == 0, "initialised data has no load image")
    /DISCARD/ : { *(.comment .riscv.attributes .eh_frame .note*) }
}
