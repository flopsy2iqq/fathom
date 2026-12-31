"""The main-loop service with stand-ins for the stock functions, the boot ROM and the pins."""
import struct

from harness import CYCLES, SHARED, STORE, Dac, params
from layout import AT, EQ_ENTRY, EQ_ORIGINAL, MAGIC, POLL_ENTRY, POLL_ORIGINAL, PRESET_SIZE, jump, preset
from unicorn import UC_HOOK_CODE
from unicorn import riscv_const as rv

RET, KHZ = 0x00008067, 48000
RATE, LEFT, RIGHT, CHANGED, TOP, KEY = 0x11CB7C, 0x11C02C, 0x11C030, 0x11C028, 0x11CBA0, 0x11CB2C
REQUEST, REQUEST_ORIGINAL, REQUESTS, ANSWER = 0x11B8, 0x418070EF, 0x106540, 0x85D0  # jal 0x85d0
PAINT, PAINT_ORIGINAL, PAINTED = 0x430, 0x0011D7B7, 0x44C  # lui a5,0x11d starts the stock light code
RED, GREEN, BLUE = 0x20110084, 0x2011000C, 0x20110014
GLOBAL, SECTORS = STORE + 16, (0x48024000, 0x48025000)
PLAY, NEXT, PREV, PRESET_NEXT, BYPASS, BASS, MUTE = 1, 2, 3, 6, 8, 9, 10


class Player(Dac):
    def __init__(self, installed=False, flash=None):
        super().__init__()
        for base, size in ((0x80000, 0x10000), (0x20000000, 0x200000), (0x48000000, 0x40000)):
            self.m.mem_map(base, size)
        # The chip itself. What the core sees at 0x48000000 is cached, so it stays as it was at the start.
        self.chip = bytearray(flash or b"\xff" * 0x40000)
        self.m.mem_write(0x48000000, bytes(self.chip))
        self.write(0x20090008, 32)
        for at in (0x82356, 0x8213C, 0x82200, 0x8236E, 0x4720, 0x7C7C, 0x4CBC, 0x7994, 0x79E4, ANSWER):
            self.write(at, RET)
        self.m.mem_write(0x41D8, struct.pack("<3I", 0x02DC7537, 0xC0050513, RET))  # li a0,48000000; ret
        self.write(EQ_ENTRY, EQ_ORIGINAL)
        self.write(POLL_ENTRY, POLL_ORIGINAL)
        self.write(REQUEST, REQUEST_ORIGINAL)
        self.write(PAINT, PAINT_ORIGINAL)
        # Keys and answers leave through one USB buffer. The host empties it every `interval` ms.
        self.packet, self.interval, self.received, self.collisions = None, 1, [], 0
        self.write(REQUESTS, 1)
        self.write(REQUESTS + 4, 0x11B000)
        self.write(RATE, 48000)
        self.reports, self.erases, self.reads, self.fail_after = [], [], [], None
        for at in (0x8213C, 0x82200, 0x4720, 0x7C7C, 0x7994, 0x79E4, ANSWER):
            self.m.hook_add(UC_HOOK_CODE, self._stub, None, at, at)
        self.write(SHARED + 12, MAGIC if installed else 0)
        self.now = 0
        self.run()

    def _stub(self, m, at, size, _):
        a = [m.reg_read(rv.UC_RISCV_REG_A0 + i) for i in range(3)]
        if at == 0x7C7C:
            assert a[0] == 0x106494
            self.reports.append(a[1])
            self.send(a[1])
        elif at == 0x7994:
            self.write(0x200D000E, a[0], "<B")
        elif at == 0x79E4:
            endpoint = self.read(0x200D000E, "<B")
            m.reg_write(rv.UC_RISCV_REG_A0, 0x2000 | (endpoint == 6 and self.packet is not None))
        elif at == ANSWER:
            assert a[:2] == [0x121F00, REQUESTS]
            if self.read(REQUESTS) == 2:
                self.write(REQUESTS, 1)
                if self.read(0x11B001, "<B") == 0x80:
                    self.send("answer")
        elif at == 0x8213C:
            assert a[0] % 4096 == 0 and a[0] in (0x24000, 0x25000) and a[1] <= 4096
            self.erases.append(a[0])
            self.chip[a[0]:a[0] + 4096] = b"\xff" * 4096
        elif at == 0x4720:
            self.reads.append(a[:2])
            m.mem_write(a[2], bytes(self.chip[a[0]:a[0] + a[1]]))
        else:
            data = bytes(m.mem_read(a[1], a[2]))[:self.fail_after]
            self.chip[a[0]:a[0] + len(data)] = data

    def send(self, packet):
        self.collisions += self.packet is not None
        self.packet = packet

    def ask(self, kind=0x80):
        self.m.mem_write(0x11B000, bytes([0x4B, kind, 0]))
        self.write(REQUESTS, 2)

    def run(self, ms=1, step=1):
        """Passes of the stock main loop: answer a request, run Fathom, paint the light."""
        for _ in range(0, ms, step):
            self.now += step
            if self.interval and self.now % self.interval < step and self.packet is not None:
                self.received.append(self.packet)
                self.packet = None
            for register, value in ((rv.UC_RISCV_REG_A0, 0x121F00), (rv.UC_RISCV_REG_A1, REQUESTS), (rv.UC_RISCV_REG_SP, 0x13F000)):
                self.m.reg_write(register, value)
            self.m.emu_start(REQUEST, REQUEST + 4, count=1000)
            self.write(CYCLES, self.now * KHZ & 0xFFFFFFFF)
            self.call("poll_entry")
            if self.read(PAINT) == PAINT_ORIGINAL:
                for pin, value in ((RED, 0x210), (GREEN, 0x210), (BLUE, 0x10)):
                    self.write(pin, value)
            else:
                assert self.read(PAINT) == jump(PAINT, PAINTED)

    def flash(self):
        return bytes(self.chip)

    def actions(self, *four):
        self.m.mem_write(GLOBAL + 8, struct.pack("<4I", *four))

    def click(self, down=60, gap=80):
        self.call(self.read(KEY + 12), KEY)
        self.run(down, 5)
        self.call(self.read(KEY + 16), KEY)
        self.run(gap, 5)

    def command(self, number, argument=0):
        self.write(AT["argument"], argument)
        self.write(AT["command"], number)
        self.run()
        assert self.read(AT["command"]) == 0

    def get(self, name, fmt="<I"):
        return self.read(AT[name], fmt)

    def put_preset(self, i, name, body, led=0):
        self.m.mem_write(STORE + 80 + PRESET_SIZE * i, preset(name, body, led))

    def lights(self):
        return tuple(self.read(p) == 0x10 for p in (RED, GREEN, BLUE))


def test_starts_on_power_up_noise():
    p = Player()
    assert p.get("magic") == MAGIC and p.get("abi") == 1 and p.get("core_khz") == KHZ
    assert p.read(EQ_ENTRY) == jump(EQ_ENTRY, p.sym["engine_block"])
    assert p.get("applied") == p.get("commit")
    assert p.read(0x1064E1, "<B") == 1 and p.read(TOP, "<h") == 0
    assert bytes(p.m.mem_read(STORE + 80, 4)) == b"Flat"
    assert p.read(SHARED + 0x80, "<2f") == (1.0, 1.0)


def test_commit_and_rate_change_reach_the_engine():
    p = Player()
    p.m.mem_write(SHARED + 0x80, params([("low", 100, 0.7, 6)]))
    p.write(AT["commit"], 77)
    p.run()
    assert p.get("applied") == 77
    p.settle(48000)
    p.write(RATE, 96000)
    p.run()
    p.settle(96000)
    assert p.get("rate") == 96000


def test_single_click_answers_at_once():
    p = Player()
    p.actions(PLAY, 0, 0, 0)
    p.click(gap=5)
    assert p.reports == [4], p.reports
    p.run(40)
    assert p.reports == [4, 0]


def test_click_counts_and_hold():
    p = Player()
    p.actions(PLAY, NEXT, PREV, BYPASS)
    p.click(gap=400)
    p.click()
    p.click(gap=400)
    p.click()
    p.click()
    p.click(gap=400)
    assert p.reports == [4, 0, 16, 0, 32, 0], p.reports
    p.click(down=700, gap=400)
    assert p.get("bypass") == 1 and len(p.reports) == 6
    p.click(down=2000, gap=400)
    assert p.get("bypass") == 0


def test_keys_and_answers_never_share_a_packet():
    """The open page asks all the time, and its answers wait up to 16 ms in the same USB buffer. A key
    release written on top of one got lost, so the computer skipped tracks without end."""
    p = Player()
    p.actions(PLAY, NEXT, PREV, 0)
    p.interval, asked = 16, 0

    def busy(ms):
        nonlocal asked
        for _ in range(ms):
            if p.read(REQUESTS) == 1 and p.packet != "answer" and p.now % 21 == 0:
                p.ask()
                asked += 1
            p.run()

    for wait in range(20):
        for _ in range(2):
            p.call(p.read(KEY + 12), KEY)
            busy(30 + wait)
            p.call(p.read(KEY + 16), KEY)
            busy(40)
        busy(400)
    p.run(40)
    keys = [x for x in p.received if x != "answer"]
    assert p.collisions == 0, f"{p.collisions} collisions"
    assert keys == [16, 0] * 20, keys
    assert p.received.count("answer") == asked > 100, asked


def test_keys_wait_for_a_sleeping_computer():
    p = Player()
    p.actions(PLAY, 0, 0, 0)
    p.interval = 0
    p.click(gap=300)
    p.ask()
    p.run(50)
    assert p.packet == 4 and p.reports == [4] and p.read(REQUESTS) == 2 and not p.collisions
    p.ask(1)  # a command without an answer does not have to wait
    p.run()
    assert p.read(REQUESTS) == 1
    p.interval = 8
    p.run(60)
    assert p.received == [4, 0] and not p.collisions


def test_hold_without_an_action_is_a_click():
    p = Player()
    p.actions(PLAY, 0, 0, 0)
    p.click(down=900, gap=400)
    assert p.reports == [4, 0]


def test_other_actions():
    p = Player()
    p.actions(BASS, 0, 0, 0)
    levels = []
    for _ in range(4):
        levels.append(p.read(GLOBAL + 28))
        p.click()
    assert levels == [2, 1, 0, 2]
    p.actions(MUTE, 0, 0, 0)
    p.click()
    assert p.get("mute") == 1


def test_presets_cycle_over_used_slots():
    p = Player()
    for i, gain in ((2, 0.5), (5, 0.25)):
        p.put_preset(i, f"P{i}", params(post=gain))
    p.actions(PRESET_NEXT, 0, 0, 0)
    seen = []
    for _ in range(4):
        p.click()
        seen.append((p.get("active"), p.read(SHARED + 0x84, "<f")))
    assert seen == [(2, 0.5), (5, 0.25), (0, 1.0), (2, 0.5)], seen
    p.command(3, 5)
    assert p.get("active") == 5
    p.command(3, 6)  # empty
    p.command(3, 99)
    assert p.get("active") == 5


def test_volume_cap():
    p = Player()
    p.write(LEFT, 0)
    p.write(RIGHT, 30)
    p.write(CHANGED, 0, "<B")
    p.write(GLOBAL + 24, 20)
    p.run()
    assert (p.read(LEFT), p.read(RIGHT), p.read(TOP, "<h"), p.read(CHANGED, "<B")) == (20, 30, -2560, 1)
    p.write(GLOBAL + 24, 0xFFFFFFFF)
    p.run()
    assert p.read(LEFT) == 100


def test_lights():
    p = Player()
    p.put_preset(0, "Flat", params(), led=5)
    p.write(GLOBAL + 4, 0)
    p.run()
    assert p.lights() == (False, False, True)  # the stock firmware paints its own colour
    p.write(GLOBAL + 4, 2)
    p.run()
    assert p.lights() == (True, False, True)
    p.write(AT["bypass"], 1)
    p.run()
    assert p.lights() == (False, False, False)
    p.write(AT["bypass"], 0)
    p.write(GLOBAL + 4, 3)
    p.write(AT["limiter_gain"], 0.5, "<f")
    p.run()
    assert p.lights() == (True, False, False)
    p.write(AT["limiter_gain"], 1.0, "<f")
    p.run(200)
    assert p.lights() == (True, False, True)
    p.write(GLOBAL + 4, 0)
    p.run()
    assert p.lights() == (False, False, True) and p.read(PAINT) == PAINT_ORIGINAL
    p.write(GLOBAL, 0x7FFFFFFF)  # a broken index from the host must not crash the lights
    p.run()


def test_trial_run_never_writes_flash():
    p = Player()
    p.command(1)
    assert p.get("save_status") == 3 and not p.erases and p.flash() == b"\xff" * 0x40000


def test_save_survives_restart_and_alternates_sectors():
    p = Player(installed=True)
    p.put_preset(3, "Deep", params(bass_gain=9), led=2)
    p.command(3, 3)
    p.command(1)
    p.command(1)
    p.command(1)
    assert p.get("save_status") == 1 and p.erases == [0x24000, 0x25000, 0x24000]
    q = Player(installed=True, flash=p.flash())
    assert q.get("active") == 3 and bytes(q.m.mem_read(STORE + 80 + 3 * PRESET_SIZE, 4)) == b"Deep"
    assert abs(q.read(SHARED + 0x80 + 40, "<f") - 9) < 1e-6


def test_power_loss_while_saving_keeps_the_older_copy():
    for cut in (0, 16, 1000, 2831):
        p = Player(installed=True)
        p.put_preset(1, "Old", params(post=0.5))
        p.command(3, 1)
        p.command(1)
        p.put_preset(1, "New", params(post=0.25))
        p.fail_after = cut
        p.command(1)
        assert p.get("save_status") == 2, cut
        q = Player(installed=True, flash=p.flash())
        assert bytes(q.m.mem_read(STORE + 80 + PRESET_SIZE, 4)) == b"Old\0" and q.get("active") == 1


def test_a_damaged_copy_is_not_loaded():
    p = Player(installed=True)
    p.put_preset(1, "Old", params(post=0.5))
    p.command(3, 1)
    p.command(1)
    p.put_preset(1, "New", params(post=0.25))
    p.command(1)
    for at, name in ((0x25000 + 2831, b"Old\0"), (0x25000 + 16, b"Old\0"), (0x24000 + 700, b"New\0")):
        p.chip[at] ^= 1
        q = Player(installed=True, flash=p.flash())
        assert bytes(q.m.mem_read(STORE + 80 + PRESET_SIZE, 4)) == name, hex(at)
        p.chip[at] ^= 1


def test_unload_restores_stock():
    p = Player()
    p.m.mem_write(0x11C890, b"\x55" * 408)
    p.command(2)
    # The stock filters start from silence, and nothing around their memory changes.
    assert bytes(p.m.mem_read(0x11C890, 408)) == b"\x55" * 4 + bytes(400) + b"\x55" * 4
    assert p.read(EQ_ENTRY) == EQ_ORIGINAL and p.read(POLL_ENTRY) == POLL_ORIGINAL
    assert p.read(REQUEST) == REQUEST_ORIGINAL and p.read(PAINT) == PAINT_ORIGINAL
    assert (p.read(KEY + 12), p.read(KEY + 16)) == (0x4800314C, 0x480031EC)
    assert p.get("magic") == 0


def test_loudness_and_bass_level_scale_the_boost():
    p = Player()
    p.m.mem_write(SHARED + 0x80, params(bass_gain=8, bass_limit=4, loud_slope=0.5, loud_max=3))
    got = []
    for level, volume in ((2, 0), (1, 0), (0, 0), (0, 8), (0, 60)):
        p.write(GLOBAL + 28, level)
        p.write(LEFT, volume)
        p.write(AT["commit"], p.get("commit") + 1)
        p.run()
        p.settle(48000)
        import math
        got.append(round(20 * math.log10(p.get("bass_now", "<f")), 1))
    assert got == [8.0, 4.0, 0.0, 2.0, 3.0], got
