"""HID over stdin and stdout, so that web/test/real.js can drive a real DAC with the page's own code.
Lines are hex reports that start with the report ID. "app" or "rom" selects the device.
The boot ROM is opened alone: a second program that talks to it would mix up the replies."""
import sys
import threading

from bootrom import APP, ROM
from hidwin import Device

try:
    dev = Device(*{"app": APP, "rom": ROM}[sys.argv[1]], alone=sys.argv[1] == "rom")
except OSError:
    sys.exit(2)
print("open", flush=True)


def pump():
    while True:
        try:
            data = dev.read(0.5)
        except OSError:
            print("gone", flush=True)
            return
        if data:
            print(data.hex(), flush=True)


threading.Thread(target=pump, daemon=True).start()
for line in sys.stdin:
    try:
        dev.write(bytes.fromhex(line))
        print("sent", flush=True)
    except OSError as error:
        print("failed", error, flush=True)
