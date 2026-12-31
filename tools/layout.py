"""Python view of firmware/fathom.h: pack parameters and presets, unpack meters."""
import struct

MAGIC, SHARED, STORE, CAPTURE = 0x4D485446, 0x122000, 0x123000, 0x126000
PARAMS, CAPTURE_FRAMES, PRESET_SIZE = SHARED + 0x80, 4096, 344
EQ_ENTRY, EQ_ORIGINAL, POLL_ENTRY, POLL_ORIGINAL = 0x157C, 0x1CC05663, 0x4CB8, 0x8E1FE78B
CODE, CODE_END = 0x9380, 0xC000
TYPES = dict(off=0, peak=1, low=2, high=3, lowpass=4, highpass=5, notch=6)
NAMES = ("pre post ll rl lr rr ceiling release_ms bass_hz bass_k bass_gain bass_limit bass_attack_ms "
         "bass_release_ms harm_hz harm2 harm3 loud_slope loud_max cross_hz cross_gain flat_gain").split()
FLAT = dict(pre=1, post=1, ll=1, rl=0, lr=0, rr=1, ceiling=0.966, release_ms=120, bass_hz=100, bass_k=1.414,
            bass_gain=0, bass_limit=1, bass_attack_ms=15, bass_release_ms=250, harm_hz=70, harm2=0, harm3=0,
            loud_slope=0, loud_max=0, cross_hz=700, cross_gain=0, flat_gain=1)
HEAD = "magic abi version installed commit applied command argument save_status bypass mute sections_max".split()
METERS = ("in_peak out_peak limiter_gain bass_now rate frames cycles cycles_max period core_khz clips active "
          "volume_code resets").split()
AT = {name: SHARED + 4 * i for i, name in enumerate(HEAD + METERS + ["capture_arm", "capture_pos", "done"])}


def jump(at, to):
    """The jal instruction that replaces the word at `at`."""
    d = to - at
    return 0x6F | (d & 0x100000) << 11 | (d & 0x7FE) << 20 | (d & 0x800) << 9 | d & 0xFF000


def params(sections=(), **changes):
    """sections holds (type, hz, q, db)."""
    values = {**FLAT, **changes}
    body = struct.pack("<22f", *(values[n] for n in NAMES)) + struct.pack("<6I", len(sections), 0, 0, 0, 0, 0)
    for kind, hz, q, db in sections:
        body += struct.pack("<I3f", TYPES[kind], hz, 1 / q, 10 ** (db / 40))
    return body.ljust(304, b"\0")


def preset(name, body, led=0):
    return name.encode()[:23].ljust(24, b"\0") + body + struct.pack("<4I", led, 1, 0, 0)


def meters(raw):
    return dict(zip(METERS, struct.unpack("<4f10I", raw)))
