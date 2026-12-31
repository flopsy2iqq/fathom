"""Power-up from flash: the changed main-loop bytes, the loader, the overlay and every fallback."""
import struct

from harness import ROOT, SHARED, STOP, STORE, Dac, params
from layout import AT, EQ_ENTRY, EQ_ORIGINAL, MAGIC, POLL_ENTRY, POLL_ORIGINAL, PRESET_SIZE, jump
from test_service import RATE, RET, Player
from unicorn import riscv_const as rv

STOCK = struct.pack("<2I", POLL_ORIGINAL, 0x1141C3B1)
PATCH = struct.pack("<2I", 0x480202B7, 0x00028067)  # lui t0,0x48020; jr t0
DESCRIPTOR = bytes.fromhex("050c0901a1018503150025037501950209e909ea81027501950209cd09cf8102750195048101"
                           "0601ff854b7508953f09018103953f090291028554 7508953f09038103953f09049102c0")
IMAGE = (ROOT / "firmware/fathom-flash.bin").read_bytes()


class Cold(Player):
    """RAM as the stock start-up code leaves it, with the overlay present in flash only."""

    def __init__(self, image=IMAGE, pressed=False, flash=None):
        self.image, self.pressed = image, pressed
        super().__init__(flash=flash)

    def run(self, ms=1, step=1):
        if self.now:
            return super().run(ms, step)
        self.now = 1
        self.m.mem_write(0x9380, b"\xa5" * 0x2C80)
        self.m.mem_write(0x48020000, self.image)
        self.m.mem_write(POLL_ENTRY, PATCH)
        self.write(0x20110110, 0 if self.pressed else 1 << 15)
        self.write(0x4D00, RET)
        self.m.mem_write(0x1063C8, DESCRIPTOR)
        self.write(0x1064F9, 0, "<B")
        self.m.reg_write(rv.UC_RISCV_REG_SP, 0x13F000)
        self.m.reg_write(rv.UC_RISCV_REG_RA, STOP)
        self.m.emu_start(POLL_ENTRY, 0x48020000, count=10)
        self.m.emu_start(0x48020000, POLL_ENTRY, count=200_000)
        assert self.m.reg_read(rv.UC_RISCV_REG_PC) == POLL_ENTRY
        assert self.m.reg_read(rv.UC_RISCV_REG_RA) == STOP and self.m.reg_read(rv.UC_RISCV_REG_SP) == 0x13F000


def reports(descriptor):
    """Bits per report as {(id, direction): bits} and the consumer usages of report 3 in order."""
    size = count = number = i = 0
    bits, usages, keys = {}, [], []
    while i < len(descriptor):
        tag, n = descriptor[i] & 0xFC, (0, 1, 2, 4)[descriptor[i] & 3]
        value = int.from_bytes(descriptor[i + 1:i + 1 + n], "little")
        i += 1 + n
        if tag == 0x84: number = value
        elif tag == 0x74: size = value
        elif tag == 0x94: count = value
        elif tag == 0x08: usages.append(value)
        elif tag == 0xA0: usages = []
        elif tag in (0x80, 0x90):
            bits[number, tag] = bits.get((number, tag), 0) + size * count
            if number == 3 and not value & 1: keys += usages
            usages = []
    return bits, keys


def test_track_keys_join_the_descriptor():
    p = Cold()
    new = bytes(p.m.mem_read(0x1063C8, 74))
    bits, keys = reports(new)
    assert keys == [0xE9, 0xEA, 0xCD, 0xCF, 0xB5, 0xB6], keys
    assert bits == {(3, 0x80): 8, (0x4B, 0x80): 504, (0x4B, 0x90): 504}, bits
    old, _ = reports(DESCRIPTOR)
    assert old[3, 0x80] == 8 and len(new) == len(DESCRIPTOR) and new[-1] == 0xC0


def stock_left_alone(p):
    assert bytes(p.m.mem_read(0x1063C8, 74)) == DESCRIPTOR
    assert bytes(p.m.mem_read(POLL_ENTRY, 8)) == STOCK
    assert p.read(EQ_ENTRY) == EQ_ORIGINAL
    assert bytes(p.m.mem_read(0x9380, 0x2C80)) == b"\xa5" * 0x2C80


def test_cold_start_runs_the_overlay():
    p = Cold()
    entry = struct.unpack_from("<I", IMAGE, 0x210 + 8)[0]
    assert p.read(POLL_ENTRY) == jump(POLL_ENTRY, entry) and p.read(POLL_ENTRY + 4) == 0x1141C3B1
    code = bytes(p.m.mem_read(0x9380, 64))
    assert code == IMAGE[0x210:0x250]
    # The copied image still has real cycle counter reads. They run in the emulator too.
    p.write(RATE, 48000)
    p.call(POLL_ENTRY)
    assert p.get("magic") == MAGIC and p.get("installed") == 1
    assert p.read(EQ_ENTRY) == jump(EQ_ENTRY, p.sym["engine_block"])


def test_start_reads_presets_without_flash_commands():
    """While the chip answers commands, code in flash cannot run. The USB interrupt handlers are
    there, and a DAC that read its saved presets this way vanished from USB at its next start."""
    first = Cold()
    first.run()
    first.put_preset(2, "Kept", params([("low", 100, 0.7, 6)]))
    first.command(3, 2)
    for _ in range(3):  # both copies get used
        first.command(1)
        assert first.get("save_status") == 1
    p = Cold(flash=first.flash())
    p.run()
    assert p.reads == [], p.reads
    assert bytes(p.m.mem_read(STORE + 80 + 2 * PRESET_SIZE, 4)) == b"Kept" and p.read(STORE + 16) == 2
    # The next save goes to the older copy and survives another start.
    before = p.flash()
    p.put_preset(3, "More", params([]))
    p.command(1)
    after = p.flash()
    assert p.get("save_status") == 1 and sum(before[a:a + 4096] != after[a:a + 4096] for a in (0x24000, 0x25000)) == 1
    p = Cold(flash=after)
    p.run()
    assert bytes(p.m.mem_read(STORE + 80 + 3 * PRESET_SIZE, 4)) == b"More"


def test_held_button_starts_stock():
    stock_left_alone(Cold(pressed=True))


def test_damaged_image_starts_stock():
    size = struct.unpack_from("<I", IMAGE, 0x204)[0]
    for at in (0x200, 0x204, 0x208, 0x210, 0x210 + size // 2, 0x210 + size - 1):
        bad = bytearray(IMAGE)
        bad[at] ^= 0x10
        stock_left_alone(Cold(bytes(bad)))


def test_loader_is_position_checked():
    assert len(IMAGE) <= 0x4000 and IMAGE[0x200:0x204] == struct.pack("<I", MAGIC)
    assert Dac().sym["poll_entry"] == struct.unpack_from("<I", IMAGE, 0x218)[0]
    assert SHARED + 12 == AT["installed"]
