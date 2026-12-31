"""Client for the USB20 boot ROM (0666:0888). This module can read and reboot only."""
import struct
import time
import zlib

from hidwin import Device

APP, ROM = (0x3302, 0x43E8), (0x0666, 0x0888)
BASE, SIZE, BLOCK, MAGIC = 0x48000000, 0x40000, 256, 0x58585542
HELLO, READ_AREA, READ_NEXT, REBOOT = 0x110, 0x122, 0x123, 0x124
READ_ONLY = {HELLO, READ_AREA, READ_NEXT, REBOOT}


def packet(cmd, body=b""):
    head = struct.pack("<IHBBH", MAGIC, cmd, 0, int(cmd == HELLO), len(body))
    data = head + struct.pack("<I", zlib.crc32(head)) + body
    return data + (struct.pack("<I", zlib.crc32(body)) if body else b"")


def parse(cmd, raw):
    magic, code, status, _, size, crc = struct.unpack_from("<IHBBHI", raw)
    if magic != MAGIC or crc != zlib.crc32(raw[:10]):
        raise IOError(f"bad reply header: {raw[:16].hex(' ')}")
    if code != cmd + 0x100 or status:
        raise IOError(f"unexpected reply {code:#x} status {status} to {cmd:#x}")
    body = raw[14:14 + size]
    if size and struct.unpack_from("<I", raw, 14 + size)[0] != zlib.crc32(body):
        raise IOError("reply data CRC mismatch")
    return body


class BootRom:
    allowed = READ_ONLY

    def __init__(self):
        self.dev = Device(*ROM)
        if (self.dev.caps.inlen, self.dev.caps.outlen) != (513, 513):
            raise IOError("this is not the expected boot ROM interface")

    def send(self, cmd, body=b"", timeout=12):
        if cmd not in self.allowed:
            raise PermissionError(f"command {cmd:#x} is not allowed here")
        self.dev.write(b"\0" + packet(cmd, body))
        raw = self.dev.read(timeout)
        if raw is None:
            raise TimeoutError(f"no reply to {cmd:#x}")
        return parse(cmd, raw[1:])

    def read(self, offset, length):
        self.send(READ_AREA, struct.pack("<IIII", BASE + offset, length, BLOCK, 0))
        out = bytearray()
        while len(out) < length:
            block = self.send(READ_NEXT)
            if len(block) != min(BLOCK, length - len(out)):
                raise IOError(f"short block at {offset + len(out):#x}")
            out += block
        return bytes(out)


def wait_for(ids, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            Device(*ids).close()
            return True
        except OSError:
            time.sleep(0.25)
    return False


def enter():
    """Ask the running firmware to restart into the boot ROM. Nothing is erased."""
    with Device(*APP) as dev:
        dev.write(bytes([0x4B, 0x01, 0xFF]))
    if not wait_for(ROM):
        raise IOError("USB20 did not appear")
    time.sleep(0.5)
