"""Print the settings of a connected Black Pearl. Sends GET reports only."""
import struct

from hidwin import Device, query


def show(name, reply, decode):
    print(f"{name:16}", "no reply" if reply is None else decode(reply))


with Device(0x3302, 0x43E8) as dev:
    print("report lengths  ", dev.caps.inlen, dev.caps.outlen)
    i16 = lambda r: struct.unpack_from("<h", r, 4)[0]
    probe = bytearray(62)
    probe[0] = 12
    for at, tag in ((12, b"DRE?"), (20, b"PEQ?"), (28, b"PRV?"), (40, b"DSP?"), (48, b"VOL?"), (56, b"BP8?")):
        probe[at - 2:at + 2] = tag
    version = query(dev, probe)
    show("version", version, lambda r: r[4:14].split(b"\0")[0].decode("latin1"))
    show("raw version", version, lambda r: r.hex(" "))
    show("playback offset", query(dev, [3]), lambda r: f"{i16(r) / 256:+.2f} dB (raw {i16(r)})")
    show("capture offset", query(dev, [2]), lambda r: f"{i16(r) / 256:+.2f} dB")
    show("gain", query(dev, [25]), lambda r: f"{r[4]} ({['LOW', 'HIGH'][r[4]] if r[4] < 2 else '?'})")
    show("amplifier", query(dev, [29]), lambda r: f"{r[4]}")
    show("filter", query(dev, [17]), lambda r: f"{r[4]}")
    show("led", query(dev, [24]), lambda r: f"{r[4]}")
    for ch in (0, 1):
        show(f"trim {ch}", query(dev, [22, 0, ch]), lambda r: r[4:8].hex(" "))
    for band in range(10):
        def eq(r):
            hz, q, gain = struct.unpack_from("<HHh", r, 28)
            coef = [x / 2**30 for x in struct.unpack_from("<5i", r, 8)]
            return (f"{hz:5} Hz  Q {q / 256:.3f}  {gain / 256:+.2f} dB  type {r[34]}  bank {r[35]}  tail {r[36:40].hex()}  "
                    + " ".join(f"{c:+.5f}" for c in coef))
        show(f"band {band}", query(dev, [9, 0, 0, band]), eq)
