# The chip has ordinary RAM at address 0, hence min-pagesize=0.
# make CROSS=/path/to/bin/riscv-none-elf-
CROSS ?= riscv-none-elf-
PYTHON ?= python
CC = "$(CROSS)gcc"
FLAGS = -march=rv32imafc_zicsr -mabi=ilp32f -ffreestanding -fno-builtin -fno-pic -fno-math-errno \
        -fno-stack-protector -fno-tree-loop-distribute-patterns -ffp-contract=fast -msmall-data-limit=0 \
        -mno-relax -Wall -Wextra -Werror -std=c11 -nostdlib --param=min-pagesize=0
SOURCES = hooks.S service.c engine.c

all: fathom-flash.bin
engine.o: engine.c fathom.h
	$(CC) $(FLAGS) -O2 -c $< -o $@
service.o: service.c fathom.h stock06.h
	$(CC) $(FLAGS) -Os -c $< -o $@
hooks.o: hooks.S version.h
	$(CC) $(FLAGS) -c $< -o $@
fathom.elf: hooks.o service.o engine.o link.ld
	$(CC) $(FLAGS) -T link.ld -Wl,--no-relax,-Map,fathom.map hooks.o service.o engine.o -lgcc -o $@
fathom.bin: fathom.elf
	"$(CROSS)objcopy" -O binary -j .text $< $@
	"$(CROSS)size" $<
loader.bin: loader.c loader.ld fathom.h stock06.h version.h
	$(CC) $(FLAGS) -Os -fno-toplevel-reorder -T loader.ld $< -o loader.elf
	"$(CROSS)objcopy" -O binary -j .text loader.elf $@
fathom-flash.bin: loader.bin fathom.bin image.py
	$(PYTHON) image.py
.PHONY: all
