"""Join the loader and the RAM image into the block that goes to flash offset 0x20000."""
import struct

loader = open("loader.bin", "rb").read()
code = open("fathom.bin", "rb").read()
code += bytes(-len(code) % 4)
check = 2166136261
for (word,) in struct.iter_unpack("<I", code):
    check = (check ^ word) * 16777619 & 0xFFFFFFFF
image = loader.ljust(0x200, b"\xff") + struct.pack("<4I", 0x4D485446, len(code), check, 0) + code
assert len(loader) <= 0x200 and len(image) <= 0x4000
open("fathom-flash.bin", "wb").write(image.ljust(-(-len(image) // 256) * 256, b"\xff"))
print(f"loader {len(loader)}, code {len(code)}, image {len(image)} bytes")
