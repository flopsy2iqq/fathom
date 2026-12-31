"""Measure Fathom inside the running DAC: response, distortion, ceiling and processor load.

Headphones must be unplugged. The overlay goes to RAM only. The test signal plays in exclusive
mode, and the engine's own capture buffer returns 4096 frames of its input and output."""
import math
import pathlib
import struct
import subprocess
import sys
import tempfile
import time

import numpy as np

import layout
from hidwin import Device
from link import PID, VID, read_meters, running, send_params, set_word, unload, word
from peek import peek
from ramload import load

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tests"))
N = layout.CAPTURE_FRAMES
USER = [("peak", 70, 1.2, 2.5), ("low", 100, 0.7, 5.5), ("peak", 230, 1, -1.5), ("peak", 4700, 1.2, 2), ("peak", 8200, 2, -2.5)]
FULL = USER + [("peak", 300 * i, 1, 1) for i in range(1, 6)] + [("highpass", 20, 0.707, 0)]


class Tone:
    """Loops tones that sit exactly on the bins of the capture window."""

    def __init__(self, rate, bins, level, seconds):
        t = np.arange(N) / N
        x = sum(np.sin(2 * np.pi * b * t + i * i) for i, b in enumerate(bins))
        x *= level / np.abs(x).max()
        self.file = pathlib.Path(tempfile.gettempdir()) / f"fathom-{rate}-{len(bins)}.raw"
        np.repeat((x * (2**31 - 256)).astype("<i4"), 2).tofile(self.file)
        self.run = subprocess.Popen(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(HERE / "play.ps1"),
                                     "-File", str(self.file), "-Rate", str(rate), "-Seconds", str(seconds)],
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, errors="replace")

    def __enter__(self):
        if "playing" not in self.run.stdout.readline():
            error = [x for x in self.run.stderr.read().splitlines() if "0x" in x or "no output" in x]
            raise IOError(error[0].strip() if error else "the player did not start")
        time.sleep(0.6)
        return self

    def __exit__(self, *_):
        self.run.wait()


def capture(dev):
    set_word(dev, "capture_pos", 0)
    set_word(dev, "capture_arm", 1)
    for _ in range(50):
        if not word(dev, layout.AT["capture_arm"]):
            break
        time.sleep(0.02)
    else:
        raise IOError("no audio reached the DAC")
    tape = np.frombuffer(peek(dev, layout.CAPTURE, N * 8), "<f4").reshape(-1, 2)
    return tape[:, 0], tape[:, 1]


def db(x):
    return 20 * np.log10(np.abs(x) + 1e-12)


def response(dev, rate, sections):
    from harness import rbj
    bins = sorted({round(2 ** (1.5 + i / 1.5)) for i in range(15)} - {0})
    bins = [b for b in bins if b * rate / N < 20000]
    with Tone(rate, bins, 0.3, 5):
        send_params(dev, layout.params(sections))
        time.sleep(0.3)
        x, y = capture(dev)
        m = read_meters(dev)
    hz = np.array(bins) * rate / N
    got = db(np.fft.rfft(y)[bins]) - db(np.fft.rfft(x)[bins])
    want = sum(rbj(*s, rate, hz) for s in sections)
    print(f"{rate:6} Hz response: largest error {np.abs(got - want).max():.4f} dB at {len(bins)} tones, "
          f"{hz[0]:.0f}..{hz[-1]:.0f} Hz, in {np.abs(x).max():.3f}")
    return m


def loud(dev, boost):
    rate, b = 48000, 4
    with Tone(rate, [b], 1.0, 5):
        send_params(dev, layout.params([("low", 100, 0.7, 5.5)], bass_gain=boost, bass_limit=0.84))
        time.sleep(1.2)
        x, y = capture(dev)
    f = np.abs(np.fft.rfft(y)) * 2 / N
    thd = 100 * math.sqrt(sum(f[b * k] ** 2 for k in range(2, 10))) / f[b]
    print(f"0 dBFS {b * rate / N:.1f} Hz with +{boost} dB and a 5.5 dB shelf: peak {db(np.abs(y).max()):+.2f} dBFS, "
          f"fundamental {db(f[b]):+.2f} dB, THD {thd:.2f}%")


def quiet(dev, boost):
    rate, b = 48000, 4
    with Tone(rate, [b], 0.05, 4):
        send_params(dev, layout.params(bass_gain=boost, bass_limit=0.84))
        time.sleep(0.8)
        x, y = capture(dev)
    print(f"-26 dBFS {b * rate / N:.1f} Hz with +{boost} dB: gain {db(np.fft.rfft(y)[b]) - db(np.fft.rfft(x)[b]):+.2f} dB")


def cost(dev, rate, name, body):
    with Tone(rate, [40], 0.5, 3.5):
        send_params(dev, body)
        time.sleep(0.2)
        for _ in range(2):  # the DAC keeps changing this word, so it cannot be verified
            dev.write(bytes([0x4B, 1, 0, 8]) + struct.pack("<II", layout.AT["cycles_max"], 0))
            time.sleep(0.05)
        time.sleep(0.8)
        m = read_meters(dev)
    budget = m["core_khz"] * 1000 * m["frames"] / max(m["rate"], 1)
    print(f"{rate:6} Hz {name:10} {m['frames']:4} frames per packet, load {100 * m['cycles'] / budget:3.0f}% "
          f"(peak {100 * m['cycles_max'] / budget:3.0f}%), {m['cycles'] / max(m['frames'], 1):4.0f} cycles per frame, "
          f"period {m['period'] / m['core_khz']:.3f} ms")


if __name__ == "__main__":
    jobs = sys.argv[1:] or ["response", "bass", "load"]
    with Device(VID, PID) as dev:
        if not running(dev):
            load(dev)
        if "response" in jobs:
            for rate in (48000, 192000):
                response(dev, rate, USER)
        if "bass" in jobs:
            quiet(dev, 12)
            loud(dev, 12)
        if "load" in jobs:
            heavy = layout.params(FULL, bass_gain=9, harm2=0.3, harm3=0.3, cross_gain=0.2)
            for rate in (48000, 96000, 192000, 384000):
                cost(dev, rate, "everything", heavy)
            cost(dev, 192000, "flat", layout.params())
        if "keep" not in jobs:
            print("stock code restored" if unload(dev) else "unplug the DAC to restore stock")
