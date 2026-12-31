"""Read the complete 256 KiB flash of a connected Black Pearl twice and save it."""
import hashlib
import pathlib
import sys
import time

import bootrom

out = pathlib.Path(sys.argv[1])
if out.exists():
    sys.exit(f"{out} already exists")
out.parent.mkdir(parents=True, exist_ok=True)
start = time.monotonic()
if not bootrom.wait_for(bootrom.ROM, 0.1):
    bootrom.enter()
rom = bootrom.BootRom()
try:
    print("handshake", rom.send(bootrom.HELLO).hex(" "))
    first = rom.read(0, bootrom.SIZE)
    out.write_bytes(first)
    second = rom.read(0, bootrom.SIZE)
    print("two reads match" if first == second else "READS DIFFER")
    print("sha256", hashlib.sha256(first).hexdigest())
finally:
    try:
        rom.send(bootrom.REBOOT)
        print("reboot acknowledged")
    finally:
        rom.dev.close()
print("playback mode is back" if bootrom.wait_for(bootrom.APP) else "DAC HAS NOT RETURNED: replug the cable")
print(f"{time.monotonic() - start:.1f} s")
