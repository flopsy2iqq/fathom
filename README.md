# Fathom

Open firmware and a tuning page for the TRN Black Pearl USB DAC. It gives the DAC deep bass that does not distort, and it runs from memory first, so you can try it without changing the device.

**[Open the page](https://flopsy2iqq.github.io/fathom/)** in Chrome, Edge or Opera on a computer. The demo works in any browser.

[Русская версия](README.ru.md)

![The page: a black pearl on dark water, one number and one slider for the bass, a row of presets](docs/sound.jpg)

## Why

The stock equalizer adds bass on top of a signal that is often already at full scale, and then cuts off what does not fit. In a model of the stock signal path, a 10 dB bass shelf raised a full-scale 50 Hz tone by only 1.7 dB and added 22% distortion. The usual remedy is to turn everything down, which makes the DAC quiet.

Fathom replaces that part of the firmware. Its bass boost watches the level: quiet and medium music gets all of it, and loud bass gets as much as fits. A look-ahead limiter keeps every sample below the ceiling.

| Measured inside the DAC, digitally | Result |
| --- | --- |
| Response of a five-band equalizer against theory, 48 and 192 kHz | within 0.001 dB |
| 47 Hz at 0 dBFS with a 5.5 dB shelf and +12 dB bass | peak −0.30 dBFS, 1.5% distortion |
| Processor load with everything on, 48 / 96 / 192 / 384 kHz | 13 / 23 / 45 / 53% |

Firmware cannot change the earphones. A driver that rolls off at 30 Hz still rolls off there, and Fathom does not claim to copy the sound of another DAC. The page has a blind test at equal loudness, so you can find out whether you prefer the result.

## What it does

- Bass boost up to 15 dB with adjustable reach, plus overtones that make deep notes audible on small drivers
- Ten-band equalizer with import from Squiglink, AutoEQ, Peace and Equalizer APO
- Crossfeed, stereo width, balance, mono, channel swap
- Loudness compensation that follows the volume
- Eight presets in the DAC, switchable with its Play button
- Actions for one, two and three clicks and for a long press, including next and previous track
- A volume limit that neither the buttons nor the computer can exceed
- Light colour for each preset, and red while the limiter works
- The stock settings too: digital filter, output voltage, amplifier class, microphone level
- English and Russian, works offline

![The equalizer: one curve with points to drag](docs/equalizer.jpg)

## Supported device

TRN Black Pearl (`3302:43E8`) with **stock firmware 0.6**. The page checks the version and refuses anything else before it writes a byte.

The DAC only switches on when a headphone plug is in its socket. Keep it plugged in during every step below.

## Try it

1. Turn the volume down. Fathom plays about 5 dB louder than the stock equalizer.
2. Open the page, choose **Connect** and pick `TE-C`.
3. Choose **Start Fathom**.

Fathom now runs from the DAC's memory. Unplug the DAC and the stock firmware is back.

## Install it

An installed Fathom starts by itself on any computer or phone. Open **Settings**, then **Firmware**, and follow the steps: restart for updating, save a backup, install, restart.

> [!WARNING]
> Installing changes permanent memory. If the cable comes out during the few seconds of writing, the DAC stops working until you restore it. In the worst case it may not start again. This is not a TRN product.

What the installer does to keep that risk small:

- It reads the whole flash twice and gives you the file before it offers to write.
- It adds 9 KB to an area that stock 0.6 leaves empty and changes 8 bytes of stock code. That change comes last.
- It reads back every sector and then the whole flash.

## Go back to stock

| Situation | What to do |
| --- | --- |
| You only tried it | Unplug the DAC |
| Installed, and you want stock once | Hold **Play** while you plug in the DAC |
| Installed, and you want stock for good | **Settings**, **Firmware**, restart for updating, save a backup, then **Remove Fathom**. The stock code returns byte for byte |
| You also want your old stock settings | **Restore from a backup** with the file you saved |
| The DAC shows up as `USB20` by itself | Its code is damaged and it has entered recovery mode. Connect it on the page, read the flash in step 2 and restore your backup |

The last case was tested by placing an erased instruction in the running main loop: the DAC restarted into `USB20` on its own, and a restart brought the stock firmware back.

The repository contains no TRN firmware. Your own backup is the only source for it, so keep the file. The browser that made the backup also remembers it and offers it when the flash is damaged.

## Build

You need `make`, Python 3 and the [xPack RISC-V GCC 14.2.0-3](https://github.com/xpack-dev-tools/riscv-none-elf-gcc-xpack/releases/tag/v14.2.0-3).

```sh
CROSS=/path/to/bin/riscv-none-elf- sh build.sh
python -m http.server --directory web
```

Run the tests with `pip install numpy unicorn`, then `python tests/run.py` for the firmware in an emulator and `node --test "web/test/*.test.js"` for the page. The same compiler gives the same bytes on Windows and Linux. [How it works](docs/how-it-works.md) describes the memory layout and the protocol.

## Licence

[MIT](LICENSE). The Sofia Sans font comes under the [SIL Open Font License](web/fonts/OFL.txt). TRN and Black Pearl are names of their owners, who have no part in this project.
