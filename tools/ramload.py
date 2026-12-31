"""Try Fathom from RAM: ramload.py load|unload|status. Unplugging the DAC always restores stock."""
import pathlib
import struct
import sys
import time

import layout
from link import (CODE, EQ_ENTRY, EQ_ORIGINAL, PID, POLL_ENTRY, POLL_ORIGINAL, VID, jump, poke,
                  read_meters, running, unload, word)
from hidwin import Device
from peek import peek

BLOB = pathlib.Path(__file__).resolve().parent.parent / "firmware/fathom.bin"


def load(dev):
    if running(dev):
        unload(dev)
    if word(dev, EQ_ENTRY) != EQ_ORIGINAL or word(dev, POLL_ENTRY) != POLL_ORIGINAL:
        sys.exit("This is not stock firmware 0.6. Nothing was written.")
    blob = BLOB.read_bytes()
    blob += bytes(-len(blob) % 4)
    magic, version, entry = struct.unpack_from("<3I", blob)
    if magic != layout.MAGIC or not CODE < entry < CODE + len(blob):
        sys.exit("fathom.bin is damaged. Nothing was written.")
    start = time.time()
    poke(dev, CODE, blob)
    poke(dev, layout.SHARED, bytes(0x80))
    poke(dev, POLL_ENTRY, struct.pack("<I", jump(POLL_ENTRY, entry)))
    time.sleep(0.05)
    if not running(dev):
        sys.exit("Fathom did not start. Unplug the DAC to restore stock.")
    print(f"Fathom {version >> 16}.{version >> 8 & 255}.{version & 255} runs from RAM, "
          f"{len(blob)} bytes in {time.time() - start:.1f} s")


if __name__ == "__main__":
    action = sys.argv[1] if len(sys.argv) > 1 else "status"
    with Device(VID, PID) as dev:
        if action == "load":
            load(dev)
        elif action == "unload":
            print("stock code restored" if running(dev) and unload(dev) else "Fathom is not running")
        if running(dev):
            print(read_meters(dev))
        else:
            print("stock firmware is running")
