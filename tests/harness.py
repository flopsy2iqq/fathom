"""Run the compiled overlay in Unicorn with the DAC's memory layout."""
import pathlib
import re
import struct
import sys

import numpy as np
from unicorn import UC_ARCH_RISCV, UC_MODE_RISCV32, Uc
from unicorn import riscv_const as rv

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from layout import CAPTURE, SHARED, STORE, params  # noqa: E402,F401

FULL, STOCK_PRE = 2.0**29, 0x8FF59400 / 2**32
BUFFER, STOP = 0x13A000, 0x9300
CYCLES = 0x7F0  # the emulated cycle counter is this word, see Dac.__init__


def symbols():
    text = (ROOT / "firmware/fathom.map").read_text()
    found = {}
    for address, name in re.findall(r"^\s+0x0*([0-9a-f]+)\s+(\w+)(?: = .*)?$", text, re.M):
        found[name] = int(address, 16)
    return found


class Dac:
    def __init__(self):
        self.m = Uc(UC_ARCH_RISCV, UC_MODE_RISCV32)
        self.sym = symbols()
        self.m.mem_map(0, 0x10000)
        self.m.mem_map(0x100000, 0x40000)
        rng = np.random.default_rng(7)  # RAM holds noise after power-up
        self.m.mem_write(0x122000, rng.bytes(0x1C000))
        blob = bytearray((ROOT / "firmware/fathom.bin").read_bytes())
        for i in range(0, len(blob) - 2, 2):  # csrr rd,mcycle becomes lw rd,CYCLES(zero)
            word = struct.unpack_from("<I", blob, i)[0]
            if word & 0xFFFFF07F == 0xB0002073:
                struct.pack_into("<I", blob, i, CYCLES << 20 | 0x2003 | word & 0xF80)
        self.m.mem_write(0x9380, bytes(blob))
        self.m.reg_write(rv.UC_RISCV_REG_MSTATUS, 0x6000)

    def read(self, at, fmt="<I"):
        value = struct.unpack(fmt, self.m.mem_read(at, struct.calcsize(fmt)))
        return value[0] if len(value) == 1 else value

    def write(self, at, value, fmt="<I"):
        self.m.mem_write(at, struct.pack(fmt, value))

    def call(self, name, *args, floats=(), limit=50_000_000):
        at = self.sym[name] if isinstance(name, str) else name
        self.m.reg_write(rv.UC_RISCV_REG_SP, 0x13F000)
        self.m.reg_write(rv.UC_RISCV_REG_RA, STOP)
        for i, a in enumerate(args):
            self.m.reg_write(rv.UC_RISCV_REG_A0 + i, a)
        for i, f in enumerate(floats):
            self.m.reg_write(rv.UC_RISCV_REG_F10 + i, 0xFFFFFFFF00000000 | struct.unpack("<I", struct.pack("<f", f))[0])
        self.m.emu_start(at, STOP, count=limit)
        assert self.m.reg_read(rv.UC_RISCV_REG_PC) == STOP, f"{name} did not return"
        return self.m.reg_read(rv.UC_RISCV_REG_A0)

    # engine level helpers
    def start(self, body, hz, bass_db=0.0):
        self.m.mem_write(SHARED, bytes(0x80) + body)
        self.m.mem_write(self.sym["__data_start"], bytes(self.sym["__data_end"] - self.sym["__data_start"]))
        self.call("engine_reset")
        self.update(body, hz, bass_db)

    def update(self, body, hz, bass_db=0.0):
        self.m.mem_write(SHARED + 0x80, body)
        self.call("engine_prepare", hz, floats=[bass_db])

    def play(self, x, hz, block=48):
        """x is an array of stereo frames in -1..1. Return what the DAC would receive."""
        out = np.empty_like(x)
        raw = np.trunc(np.clip(x, -1, 1 - 2**-31) * 2**31).astype(np.int64) >> 2
        raw = (raw * 0x8FF59400 >> 32).astype("<i4")
        for i in range(0, len(x), block):
            part = raw[i:i + block]
            self.m.mem_write(BUFFER, part.tobytes())
            self.call("engine_block", BUFFER, len(part), 10, hz)
            got = np.frombuffer(bytes(self.m.mem_read(BUFFER, part.nbytes)), "<i4").reshape(-1, 2)
            out[i:i + block] = np.clip(got / FULL, -1, 1)
        return out

    def settle(self, hz):
        """Silence until the start-up fade and the gain glides have finished."""
        self.play(np.zeros((int(hz * 0.3), 2)), hz, 192)


def rbj(kind, hz, q, db, fs, f):
    """Magnitude in dB of the RBJ cookbook filter that the settings describe."""
    a, w = 10 ** (db / 40), 2 * np.pi * hz / fs
    al, c = np.sin(w) / (2 * q), np.cos(w)
    r = 2 * np.sqrt(a) * al
    b, d = {
        "peak": ([1 + al * a, -2 * c, 1 - al * a], [1 + al / a, -2 * c, 1 - al / a]),
        "low": ([a * ((a + 1) - (a - 1) * c + r), 2 * a * ((a - 1) - (a + 1) * c), a * ((a + 1) - (a - 1) * c - r)],
                [(a + 1) + (a - 1) * c + r, -2 * ((a - 1) + (a + 1) * c), (a + 1) + (a - 1) * c - r]),
        "high": ([a * ((a + 1) + (a - 1) * c + r), -2 * a * ((a - 1) + (a + 1) * c), a * ((a + 1) + (a - 1) * c - r)],
                 [(a + 1) - (a - 1) * c + r, 2 * ((a - 1) - (a + 1) * c), (a + 1) - (a - 1) * c - r]),
        "lowpass": ([(1 - c) / 2, 1 - c, (1 - c) / 2], [1 + al, -2 * c, 1 - al]),
        "highpass": ([(1 + c) / 2, -(1 + c), (1 + c) / 2], [1 + al, -2 * c, 1 - al]),
        "notch": ([1, -2 * c, 1], [1 + al, -2 * c, 1 - al]),
    }[kind]
    z = np.exp(-2j * np.pi * np.asarray(f) / fs)
    return 20 * np.log10(np.abs(np.polyval(b[::-1], z) / np.polyval(d[::-1], z)) + 1e-12)
