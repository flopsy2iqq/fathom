"""The sound engine against theory. Levels are relative to digital full scale."""
import struct

import numpy as np
from harness import CAPTURE, FULL, SHARED, Dac, params, rbj

RATES = (44100, 48000, 88200, 96000, 176400, 192000, 384000)


def db(x):
    return 20 * np.log10(np.abs(x) + 1e-12)


def tone(hz, level, fs, seconds):
    t = np.arange(int(fs * seconds)) / fs
    return np.stack([level * np.sin(2 * np.pi * hz * t)] * 2, 1)


def spectrum(y, hz, fs, orders=8):
    """Amplitudes of the harmonics of hz over a whole number of periods, and the residue."""
    n = int(round(len(y) * hz / fs)) * fs / hz
    y = y[-int(round(n)):]
    t = np.arange(len(y)) / fs
    parts = [2 * np.mean(y * np.exp(-2j * np.pi * hz * k * t)) for k in range(1, orders + 1)]
    return np.abs(parts)


def response(dac, fs, points, level=0.05):
    n = int(fs * 0.8)
    x = np.zeros((n, 2))
    x[0] = level
    y = dac.play(x, fs, 192)
    t = np.arange(n) / fs
    return np.array([[db(np.abs(np.sum(y[:, c] * np.exp(-2j * np.pi * f * t))) / level) for f in points] for c in (0, 1)])


def check_rate(fs):
    sections = [("peak", 70, 1.2, 2.5), ("low", 100, 0.7, 5.5), ("notch", 3000, 4, 0), ("high", 8000, 0.7, -6),
                ("highpass", 20, 0.707, 0)]
    dac = Dac()
    dac.start(params(sections), fs)
    dac.settle(fs)
    points = np.array([20, 30, 50, 70, 100, 230, 1000, 2500, 4700, 8200, 12000, 16000])
    want = sum(rbj(*s, fs, points) for s in sections)
    worst = np.abs(response(dac, fs, points) - want).max()
    assert worst < 0.03, (fs, worst)
    return f"worst error {worst:.4f} dB"


for _fs in RATES:
    globals()[f"test_response_{_fs}"] = lambda fs=_fs: check_rate(fs)


def test_every_filter_type():
    points, worst = np.array([25, 60, 120, 400, 900, 1100, 5000, 15000]), 0
    for section in [("peak", 60, 0.3, 12), ("peak", 9000, 8, -12), ("low", 105, 0.7, 12), ("low", 40, 1.1, -9),
                    ("high", 6000, 0.5, 9), ("lowpass", 1000, 0.707, 0), ("highpass", 60, 1.3, 0), ("notch", 500, 2, 0)]:
        dac = Dac()
        dac.start(params([section]), 48000)
        dac.settle(48000)
        got, want = response(dac, 48000, points)[0], rbj(*section, 48000, points)
        audible = want > -60
        worst = max(worst, np.abs(got - want)[audible].max())
    assert worst < 0.03, worst
    return f"worst error {worst:.4f} dB"


def test_quiet_tone_is_clean():
    dac = Dac()
    dac.start(params([("low", 100, 0.7, 6), ("peak", 1000, 1, 3)]), 48000)
    dac.settle(48000)
    y = dac.play(tone(1000, 0.2, 48000, 0.5), 48000)[4800:, 0]
    t = np.arange(len(y)) / 48000
    fit = 2 * np.mean(y * np.exp(-2j * np.pi * 1000 * t))
    noise = db(np.std(y - np.real(fit * np.exp(2j * np.pi * 1000 * t))))
    assert noise < -125, noise
    return f"noise and distortion {noise:.1f} dBFS"


def loud_bass(hz, boost, limit=0.8):
    dac = Dac()
    dac.start(params(bass_limit=limit), 48000, boost)
    dac.settle(48000)
    y = dac.play(tone(hz, 1.0, 48000, 1.5), 48000)
    h = spectrum(y[36000:, 0], hz, 48000)
    return y, db(h[0]), 100 * np.sqrt(np.sum(h[1:] ** 2)) / h[0]


def test_full_scale_bass_never_clips():
    notes = []
    for hz in (31.25, 50, 80):
        y, level, thd = loud_bass(hz, 15)
        assert np.abs(y).max() <= 0.9665, np.abs(y).max()
        assert thd < 1.0, (hz, thd)
        notes.append(f"{hz:g} Hz {level:+.2f} dB THD {thd:.2f}%")
    return ", ".join(notes)


def test_bass_works_at_384_khz():
    dac = Dac()
    dac.start(params(bass_limit=0.8, harm2=1, cross_gain=0.4), 384000, 12)
    dac.settle(384000)
    y = dac.play(tone(40, 0.01, 384000, 0.3), 384000, 192)
    gain = db(spectrum(y[-3 * 9600:, 0], 40, 384000)[0] / 0.01)
    assert 11 < gain < 12, gain
    return f"{gain:+.1f} dB"


def test_bass_boost_follows_level():
    """Quiet bass receives the whole boost; the boost shrinks as the bass gets louder."""
    gains = []
    for level in (-40, -20, -10, 0):
        dac = Dac()
        dac.start(params(bass_limit=0.8), 48000, 12)
        dac.settle(48000)
        a = 10 ** (level / 20)
        gains.append(db(spectrum(dac.play(tone(30, a, 48000, 1.6), 48000)[38400:, 0], 30, 48000)[0] / a))
    assert abs(gains[0] - 11.7) < 0.5 and gains[0] > gains[2] > gains[3], gains
    return " ".join(f"{g:+.1f}" for g in gains)


def test_limiter_holds_noise_bursts():
    rng = np.random.default_rng(1)
    dac = Dac()
    dac.start(params([("low", 100, 0.7, 12)], pre=4, post=1), 44100, 15)
    dac.settle(44100)
    x = rng.choice([-1.0, 1.0], (22050, 2)) * np.repeat(rng.random(441) > 0.5, 50)[:, None]
    y = dac.play(x, 44100, 45)
    peak = np.abs(y).max()
    assert 0.8 < peak <= 0.9665, peak
    return f"peak {db(peak):.3f} dBFS"


def test_silence_stays_silent():
    dac = Dac()
    dac.start(params([("low", 100, 0.7, 12)], harm2=0.5, harm3=0.5, cross_gain=0.3), 48000, 15)
    dac.settle(48000)
    dac.play(tone(50, 0.5, 48000, 0.2), 48000)
    tail = dac.play(np.zeros((96000, 2)), 48000, 256)[-4800:]
    assert np.abs(tail).max() < 1e-7, np.abs(tail).max()


def test_bypass_is_transparent_and_level_matched():
    dac = Dac()
    dac.start(params([("low", 100, 0.7, 12)], flat_gain=0.5, cross_gain=0.3, harm2=1), 48000, 10)
    dac.write(SHARED + 0x24, 1)
    dac.settle(48000)
    x = np.random.default_rng(2).uniform(-0.9, 0.9, (4800, 2))
    y = dac.play(x, 48000)
    lag = 48000 // 667
    worst = np.abs(y[lag:] - 0.5 * x[:-lag]).max()
    assert worst < 5e-7, worst
    return f"error {db(worst):.0f} dBFS"


def test_harmonics_have_requested_levels():
    dac = Dac()
    dac.start(params(harm_hz=70, harm2=0.5, harm3=0.25), 48000)
    dac.settle(48000)
    h = spectrum(dac.play(tone(40, 0.2, 48000, 1.5), 48000)[36000:, 0], 40, 48000)
    second, third = h[1] / h[0], h[2] / h[0]
    assert 0.2 < second < 0.6 and 0.1 < third < 0.35, (second, third)
    return f"second {second:.2f} third {third:.2f}"


def test_harmonics_ignore_treble():
    dac = Dac()
    dac.start(params(harm_hz=70, harm2=1, harm3=1), 48000)
    dac.settle(48000)
    h = spectrum(dac.play(tone(2000, 0.5, 48000, 0.5), 48000)[12000:, 0], 2000, 48000)
    assert h[1] / h[0] < 2e-3 and h[2] / h[0] < 2e-3, h


def test_crossfeed_leaves_mono_flat():
    dac = Dac()
    dac.start(params(cross_gain=0.4), 48000)
    dac.settle(48000)
    points = [30, 300, 3000]
    assert np.abs(response(dac, 48000, points)).max() < 0.01
    x = np.zeros((38400, 2))
    x[:, 0] = tone(100, 0.2, 48000, 0.8)[:, 0]
    y = dac.play(x, 48000)[19200:]
    ratio = db(np.std(y[:, 1]) / np.std(y[:, 0]))
    assert -6 < ratio < -2, ratio
    return f"opposite ear {ratio:.1f} dB at 100 Hz"


def test_mix_matrix_routes_channels():
    dac = Dac()
    dac.start(params(ll=0, rl=1, lr=-0.5, rr=0), 48000)
    dac.settle(48000)
    x = np.random.default_rng(3).uniform(-0.5, 0.5, (4800, 2))
    y, lag = dac.play(x, 48000), 48000 // 667
    assert np.abs(y[lag:, 0] - x[:-lag, 1]).max() < 1e-6
    assert np.abs(y[lag:, 1] + 0.5 * x[:-lag, 0]).max() < 1e-6


def test_changes_do_not_click():
    """Energy above 2 kHz while a 60 Hz tone plays and the bass, gain and bypass change."""
    dac = Dac()
    dac.start(params(), 48000)
    dac.settle(48000)
    x = tone(60, 0.2, 48000, 0.2)
    dac.play(x, 48000)
    out = []
    for body, boost, bypass in ((params(), 12, 0), (params(pre=0.5), 12, 0), (params(pre=0.5), 12, 1), (params(), 0, 0)):
        dac.update(body, 48000, boost)
        dac.write(SHARED + 0x24, bypass)
        out.append(dac.play(x, 48000)[:, 0])
    y = np.concatenate(out)
    edge = np.abs(np.convolve(y, [1, -4, 6, -4, 1], "valid")).max()
    assert edge < 2e-3, edge
    return f"largest fourth difference {edge:.1e}"


def test_silence_after_a_preset_switch():
    """Filters that were out of use must not release what they held when they last ran."""
    notes = []
    for name, body, boost in (("peak", params([("peak", 30, 2, 12)]), 0), ("low shelf", params([("low", 60, 0.7, 12)]), 0),
                              ("bass", params(harm2=0.5, cross_gain=0.4), 12)):
        dac, loud = Dac(), tone(30, 0.5, 48000, 0.258)  # stops on a crest
        loud[:, 1] *= 0.3
        dac.start(body, 48000, boost)
        dac.settle(48000)
        dac.play(loud, 48000)
        dac.update(params(), 48000)
        dac.play(loud, 48000)
        dac.play(np.zeros((144000, 2)), 48000, 240)
        dac.update(body, 48000, boost)
        peak = np.abs(dac.play(np.zeros((14400, 2)), 48000)).max()
        assert peak < 10 ** (-90 / 20), (name, round(float(db(peak)), 1))
        notes.append(f"{name} {db(peak):.0f}")
    return " ".join(notes) + " dBFS"


def test_switching_one_band_leaves_the_others_alone():
    sections = [("peak", 1000, 1, 0), ("low", 40, 0.7, 12), ("peak", 6000, 2, -6)]
    x = tone(40, 0.1, 48000, 0.3) + tone(6000, 0.05, 48000, 0.3)
    results = []
    for switch in (False, True):
        dac, body = Dac(), bytearray(params(sections))
        dac.start(bytes(body), 48000)
        dac.settle(48000)
        out = [dac.play(x, 48000)]
        for kind in (17, 1):  # the 0 dB band goes off and on again
            if switch:
                struct.pack_into("<I", body, 112, kind)
            dac.update(bytes(body), 48000)
            out.append(dac.play(x, 48000))
        results.append(np.concatenate(out))
    worst = np.abs(results[0] - results[1]).max()
    assert worst < 1e-6, worst


def test_rate_change_mutes_until_prepared():
    dac = Dac()
    dac.start(params([("low", 100, 0.7, 12)]), 48000, 12)
    dac.settle(48000)
    dac.play(tone(50, 0.9, 48000, 0.1), 48000)
    assert not dac.play(tone(50, 0.9, 96000, 0.01), 96000, 96).any()
    dac.call("engine_prepare", 96000, floats=[12])
    y = dac.play(tone(50, 0.9, 96000, 0.5), 96000, 96)
    assert np.abs(y[:960]).max() < 0.1 and 0.5 < np.abs(y[-9600:]).max() <= 0.9665


def hostile(seed):
    """Anything the host writes must leave the output finite and under the ceiling."""
    rng = np.random.default_rng(seed)
    odd = [0.0, -1.0, 1e-30, 1e30, float("inf"), float("-inf"), float("nan"), 0.5, 20.0, 5e4]
    x = rng.uniform(-1, 1, (960, 2))
    for _ in range(20):
        body = bytearray(rng.choice(np.array(odd, "<f4"), 76).astype("<f4").tobytes())
        struct.pack_into("<I", body, 88, int(rng.choice([0, 1, 12, 13, 2**31, 2**32 - 1])))
        for i in range(12):
            struct.pack_into("<I", body, 112 + 16 * i, int(rng.integers(0, 9)))
        dac = Dac()
        dac.start(params(), 48000)
        dac.settle(48000)
        dac.update(bytes(body), 48000, float(rng.choice(odd)))
        peak = np.abs(dac.play(x, 48000)).max()
        assert peak <= 0.9886, peak
        dac.update(params(), 48000)
        dac.play(np.zeros((60000, 2)), 48000, 240)
        y = dac.play(tone(1000, 0.5, 48000, 0.05), 48000)
        assert abs(np.abs(y[-480:]).max() - 0.5) < 0.01, ("the engine did not recover", np.abs(y[-480:]).max())


for _seed in range(8):
    globals()[f"test_hostile_parameters_{_seed}"] = lambda seed=_seed: hostile(seed)


def test_broken_state_restarts_from_silence():
    """NaN in the filter memory must never reach the output."""
    dac = Dac()
    dac.start(params([("low", 100, 0.7, 6)]), 48000)
    dac.settle(48000)
    start, end = dac.sym["__data_start"], dac.sym["__data_end"]
    state = np.frombuffer(bytes(dac.m.mem_read(start, end - start)), "<u4")
    dac.play(tone(100, 0.5, 48000, 0.02), 48000)
    live = np.frombuffer(bytes(dac.m.mem_read(start, end - start)), "<u4")
    hits, changed = 0, np.flatnonzero(state != live)
    # The first 272 bytes hold filters and gains. The delay line behind them only receives checked samples.
    for i in changed[changed < changed[0] + 68]:
        dac.write(start + 4 * int(i), float("nan"), "<f")
        before = dac.read(SHARED + 0x64)
        y = dac.play(tone(1000, 0.5, 48000, 0.3), 48000)
        assert np.abs(y).max() <= 0.51, (hex(start + 4 * int(i)), np.abs(y).max())
        hits += dac.read(SHARED + 0x64) - before
    assert hits > 0
    return f"{hits} restarts"


def test_odd_packet_sizes_match():
    x = np.random.default_rng(5).uniform(-0.3, 0.3, (4096, 2))
    results = []
    for block in (44, 45, 256, 1, 700):
        dac = Dac()
        dac.start(params([("low", 100, 0.7, 6)]), 44100)
        dac.play(np.zeros((22050, 2)), 44100, 49)
        results.append(dac.play(x, 44100, block))
    assert max(np.abs(r - results[0]).max() for r in results) < 1e-6


def test_capture_and_meters():
    dac = Dac()
    dac.start(params(post=0.5), 48000)
    dac.settle(48000)
    dac.write(SHARED + 0x6C, 0)
    dac.write(SHARED + 0x68, 1)
    x = tone(1000, 0.5, 48000, 0.1)
    dac.play(x, 48000)
    assert dac.read(SHARED + 0x68) == 0
    tape = np.frombuffer(bytes(dac.m.mem_read(CAPTURE, 4096 * 8)), "<f4").reshape(-1, 2)
    assert np.abs(tape[:, 0] - x[:4096, 0]).max() < 1e-6
    assert np.abs(tape[71:, 1] - 0.5 * x[:4025, 0]).max() < 1e-6
    into, out, gain = dac.read(SHARED + 0x30, "<3f")
    assert abs(into - 0.5) < 0.01 and abs(out - 0.25) < 0.01 and gain == 1.0, (into, out, gain)
