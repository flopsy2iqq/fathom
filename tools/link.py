"""Talk to a running DAC through the stock memory report. Writes reach RAM only."""
import struct
import time

import layout
from hidwin import Device, query
from peek import peek

VID, PID = 0x3302, 0x43E8
EQ_ENTRY, EQ_ORIGINAL, POLL_ENTRY, POLL_ORIGINAL = 0x157C, 0x1CC05663, 0x4CB8, 0x8E1FE78B
CODE, CODE_END = 0x9380, 0xC000


def jump(at, to):
    d = to - at
    return 0x6F | (d & 0x100000) << 11 | (d & 0x7FE) << 20 | (d & 0x800) << 9 | d & 0xFF000


def word(dev, at):
    return struct.unpack("<I", peek(dev, at, 4))[0]


def poke(dev, at, data, tries=6):
    """Write whole words to RAM. The stock firmware drops a report that arrives while it still
    handles the previous one, so read everything back and repeat what was lost."""
    end = at + len(data)
    owned = CODE <= at < end <= CODE_END or layout.SHARED <= at < end <= 0x138000
    if len(data) % 4 or not (owned or (at in (EQ_ENTRY, POLL_ENTRY) and len(data) == 4)):
        raise ValueError(f"refusing to write {at:#x}..{end:#x}")
    missing = range(0, len(data), 56)
    for _ in range(tries):
        for i in missing:
            part = data[i:i + 56]
            dev.write(bytes([0x4B, 1, 0, len(part) + 4]) + struct.pack("<I", at + i) + part)
        missing = [i for i in missing if peek(dev, at + i, len(data[i:i + 56])) != data[i:i + 56]]
        if not missing:
            return
    raise IOError(f"{at:#x} did not keep the written data")


def command(dev, number, argument=0):
    before = word(dev, layout.AT["done"])
    set_word(dev, "argument", argument)
    for _ in range(6):
        dev.write(bytes([0x4B, 1, 0, 8]) + struct.pack("<II", layout.AT["command"], number))
        for _ in range(20):
            if word(dev, layout.AT["done"]) != before:
                return
            time.sleep(0.01)
    raise IOError(f"the DAC did not run command {number}")


def running(dev):
    return word(dev, layout.SHARED) == layout.MAGIC and word(dev, POLL_ENTRY) != POLL_ORIGINAL


def set_word(dev, name, value):
    poke(dev, layout.AT[name], struct.pack("<I", value))


def send_params(dev, body):
    poke(dev, layout.PARAMS, body)
    commit = word(dev, layout.AT["commit"]) + 1 & 0xFFFFFFFF
    set_word(dev, "commit", commit)
    for _ in range(100):
        if word(dev, layout.AT["applied"]) == commit:
            return
        time.sleep(0.01)
    raise IOError("the DAC did not apply the parameters")


def read_meters(dev):
    return layout.meters(peek(dev, layout.AT["in_peak"], 56))


def unload(dev):
    """Return the running device to stock behaviour without unplugging it."""
    command(dev, 2)
    return word(dev, POLL_ENTRY) == POLL_ORIGINAL and word(dev, EQ_ENTRY) == EQ_ORIGINAL
