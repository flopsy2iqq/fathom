# How it works

Fathom is an overlay on stock firmware 0.6. The stock code keeps running USB, the converters, the volume and the buttons. Fathom replaces the equalizer and adds one step to the main loop.

## The device

- Andes RV32 core with an FPU at 360 MHz (measured against the USB packet interval)
- Two CS43131 converters, one per channel
- 256 KB of flash at `0x48000000`, 64 KB of instruction RAM at `0`, 256 KB of data RAM at `0x100000`
- Audio arrives in 125 µs packets, 6 frames each at 48 kHz

## Hooks

| Address | Stock instruction | With Fathom |
| --- | --- | --- |
| `0x157c` | start of the ten-band equalizer | jump to `engine_block` |
| `0x4cb8` | last function of the main loop | jump to `poll_entry`, which runs the service and returns to `0x4cbc` |
| `0x11b8` | main loop: `jal 0x85d0` answers a control request | `jal` to a gate that waits until the USB buffer is empty |
| `0x430` | main loop, right after that: paints the status light | jump to `0x44c`, only while Fathom's own light is chosen |

Only the jump at `0x4cb8` is written from outside. The service writes the others itself, the one at `0x157c` after it has prepared the first set of coefficients. Stopping Fathom puts every stock instruction back.

## Memory

| Range | Use |
| --- | --- |
| `0x9380`–`0xbfff` | code, above the stock code in instruction RAM |
| `0x122000` | shared page: identity, handshake, meters, parameters |
| `0x123000` | presets and global settings (2832 bytes) |
| `0x123c00`–`0x125fff` | engine state |
| `0x126000`–`0x12dfff` | capture buffer, 4096 frames of input and output |

[`firmware/fathom.h`](../firmware/fathom.h) defines every structure. The page packs the same layout in [`web/src/dsp.js`](../web/src/dsp.js).

## Signal path

`input gain and channel matrix → ten bands → elastic low shelf → crossfeed → limiter`

- Filters are trapezoidal state variable filters (A. Simper). They stay accurate in single precision at 20 Hz and 384 kHz.
- The strongest low shelf of a preset is elastic: its gain moves between 0 dB and the chosen value, so that the boosted bass stays below −1.5 dBFS. The page writes that band as switched off and passes it in the bass fields, with its number at offset 104 of the parameters. At full gain it has exactly the shape of an ordinary low shelf.
- The limiter looks 1.3 to 1.5 ms ahead at rates up to 192 kHz and 0.7 ms at 384 kHz. It averages the smallest gain needed inside that window, so it reaches the right gain before a peak leaves the delay.
- Above 200 kHz the first five active filters, the bass and the limiter run.
- A filter that goes out of use forgets its state. Otherwise it would release an old bass note as a thump when it returns.
- A broken filter state (NaN or runaway) is replaced with silence and restarts the engine.

## Protocol

There are no new commands. The stock firmware has a memory report on HID report ID `0x4b`:

```
read   4b 80 00 n+4  address(4)              reply carries n bytes at offset 8, n <= 56
write  4b 01 00 n+4  address(4)  data(n)     no reply
```

The stock firmware drops a report that arrives while it handles the previous one. Fathom's tools therefore read back every write and repeat what was lost. To change the sound, write the parameters at `0x122080`, then any new value to `commit` at `0x122010`. The DAC copies it to `applied` when the new coefficients are live.

Key reports and answers leave through one buffer of endpoint 6, and the stock code writes into it without checking that the computer has taken the previous packet. On a real DAC a release written on top of an answer broke the USB exchange for more than ten seconds. The computer kept the key pressed and skipped tracks all that time. So Fathom sends a key only into an empty buffer, sends the release only after the press has left, and holds back requests that need an answer until the buffer is empty. `mstatus` keeps interrupts off while the endpoint selector is in use.

## Flash

| Offset | Use |
| --- | --- |
| `0x14600` | 8 bytes: `lui t0,0x48020; jr t0` instead of the main loop hook |
| `0x20000` | loader, then the code with its length and checksum |
| `0x24000`, `0x25000` | two copies of the presets, written in turn |
| `0x37000` | data of the single DAC, never written |
| `0x38000`, `0x393b8` | settings of the stock firmware: equalizer and volume, then switches. It starts with its defaults when it finds them erased |

Stock 0.6 fills `0x1f170`–`0x36fff` with zeros. The loader first puts the stock instructions back into RAM. It then checks that Play is not held and that the checksum fits, copies the code and installs the main loop jump. In every other case plain stock firmware runs. During the start the presets are read from the mapped flash. The stock flash reader at `0x4720` sends commands to the chip, and until it returns no code can run from flash. The interrupt table and the USB handlers are there, so an interrupt during such a read can hang the DAC. Version 0.1.0 read its presets that way, and a DAC with saved presets vanished from USB at its next start. Later, before and after a save, the stock reader is used, because the data cache keeps old contents of the mapped flash after a write. The loader also adds Next and Previous Track to the HID descriptor in RAM, in place of an unused report.

Writing goes through the converter chip's own boot ROM, which appears as `USB20` (`0666:0888`) after the stock command `4b 01 ff`. Any exception in the stock firmware ends in the same mode.
