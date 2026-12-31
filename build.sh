#!/bin/sh
# Build the firmware and copy the results to the page. CROSS is the toolchain prefix.
set -e
cd "$(dirname "$0")"
make -s -C firmware CROSS="${CROSS:-riscv-none-elf-}"
mkdir -p web/firmware
cp firmware/fathom.bin firmware/fathom-flash.bin web/firmware/
