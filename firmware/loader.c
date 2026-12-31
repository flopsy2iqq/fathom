/* Starts Fathom from flash. Eight changed bytes in the stock main loop jump here once per
   power-up. The loader first puts the stock instructions back into RAM, so every early return
   leaves plain stock firmware running. It runs in place from flash and keeps no state. */
#include "stock06.h"
#include "version.h"

typedef struct { u32 magic, bytes, check, spare; } Payload;
#define PAYLOAD ((const Payload *)0x48020200u)
#define CODE_AT 0x9380u
#define PLAY_PIN (REG(0x20110110) >> 15 & 1) /* low while pressed */

/* The stock HID descriptor with Next and Previous Track in two padding bits of report 3. The room
   comes from report 0x54, which nothing uses, and the length stays 74 bytes. The main loop
   runs before the computer has configured the device, so the change is in time. */
static const u8 keys[74] __attribute__((aligned(4))) = {
    0x05, 0x0c, 0x09, 0x01, 0xa1, 0x01, 0x85, 0x03, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x06,
    0x09, 0xe9, 0x09, 0xea, 0x09, 0xcd, 0x09, 0xcf, 0x09, 0xb5, 0x09, 0xb6, 0x81, 0x02, /* six keys */
    0x95, 0x02, 0x81, 0x01, 0x06, 0x01, 0xff, 0x85, 0x4b, 0x75, 0x08,                   /* padding, control report */
    0x95, 0x3f, 0x09, 0x01, 0x81, 0x03, 0x95, 0x3f, 0x09, 0x02, 0x91, 0x02,
    0x95, 0x3f, 0x95, 0x3f, 0x95, 0x3f, 0x95, 0x3f, 0x95, 0x3f, 0x95, 0x3f, 0x95, 0x3f, 0x95, 0x3f,
    0x95, 0x3f, 0x95, 0x3f, 0xc0};
#define DESCRIPTOR 0x1063c8u

__attribute__((section(".entry"), used)) void loader(void)
{
    REG(POLL_ENTRY) = POLL_ORIGINAL;
    REG(POLL_ENTRY + 4) = POLL_ORIGINAL_NEXT;
    const Payload *p = PAYLOAD;
    if (!PLAY_PIN || p->magic != FATHOM_MAGIC || p->bytes > 0x2c80 || p->bytes & 3) goto done;
    const u32 *from = (const u32 *)(p + 1);
    volatile u32 *to = (volatile u32 *)CODE_AT;
    u32 h = 2166136261u, words = p->bytes / 4;
    for (u32 i = 0; i < words; i++) h = (h ^ from[i]) * 16777619u;
    if (h != p->check) goto done;
    for (u32 i = 0; i < words; i++) to[i] = from[i];
    if (BYTE(DESCRIPTOR + 58) == 0x54 && BYTE(DESCRIPTOR + 73) == 0xc0)
        for (u32 i = 0; i < sizeof keys; i++) BYTE(DESCRIPTOR + i) = keys[i];
    shared->magic = 0;
    shared->installed = FATHOM_MAGIC;
    u32 d = to[2] - POLL_ENTRY; /* header word 2 is poll_entry */
    REG(POLL_ENTRY) = 0x6f | (d & 0x100000) << 11 | (d & 0x7fe) << 20 | (d & 0x800) << 9 | (d & 0xff000);
done:
    __asm__ volatile(".word 0x0000100f\n lui t0,%%hi(0x4cb8)\n jr %%lo(0x4cb8)(t0)" ::: "t0"); /* fence.i */
    __builtin_unreachable();
}
