"""Read RAM of a running Black Pearl through the stock memory report: peek.py ADDR [WORDS]."""
import struct
import sys

from hidwin import Device, query

SAFE = ((0x0, 0x10000), (0x100000, 0x140000), (0x48000000, 0x48040000))


def peek(dev, addr, size):
    if not any(a <= addr and addr + size <= b for a, b in SAFE):
        raise ValueError(f"{addr:#x} is outside RAM and flash")
    out = bytearray()
    while len(out) < size:
        n = min(56, size - len(out) + 3 & ~3)
        reply = query(dev, bytes([0, n + 4]) + struct.pack("<I", addr + len(out)))
        if reply is None or struct.unpack_from("<I", reply, 4)[0] != addr + len(out):
            raise IOError(f"no memory reply for {addr + len(out):#x}")
        out += reply[8:8 + n]
    return bytes(out[:size])


if __name__ == "__main__":
    base, words = int(sys.argv[1], 16), int(sys.argv[2]) if len(sys.argv) > 2 else 8
    with Device(0x3302, 0x43E8) as dev:
        for at in range(0, 4 * words, 16):
            data = peek(dev, base + at, min(16, 4 * words - at))
            print(f"{base + at:08x} ", " ".join(f"{x:08x}" for (x,) in struct.iter_unpack("<I", data)))
