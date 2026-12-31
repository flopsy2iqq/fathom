/* Addresses in stock firmware 0.6 (build Jan 29 2026) and in the boot ROM. */
#pragma once
#include "fathom.h"
#define REG(a) (*(volatile u32 *)(a))
#define HALF(a) (*(volatile uint16_t *)(a))
#define BYTE(a) (*(volatile u8 *)(a))

#define EQ_ENTRY 0x157cu            /* first instruction of the ten-band cascade */
#define EQ_ORIGINAL 0x1cc05663u     /* blez a2, 0x1748 */
#define POLL_ENTRY 0x4cb8u          /* last call of the main loop */
#define POLL_ORIGINAL 0x8e1fe78bu   /* lbu.gp a5, [0x1064f9] */
#define POLL_ORIGINAL_NEXT 0x1141c3b1u /* beqz a5, 0x4d00; addi sp, sp, -16 */

#define EQ_ENABLED BYTE(0x1064e1)
#define PLAY_RATE REG(0x11cb7c)
#define VOLUME_LEFT REG(0x11c02c)   /* half-dB attenuation sent to each converter */
#define VOLUME_RIGHT REG(0x11c030)
#define VOLUME_MAX (*(volatile int16_t *)0x11cba0) /* 1/256 dB, upper clamp */
#define VOLUME_CHANGED BYTE(0x11c028)
#define PLAY_KEY 0x11cb2cu          /* key record: +12 press callback, +16 release */
#define HID_REPORT 0x106494u
#define core_frequency ((u32 (*)(void))0x41d8)
#define send_report ((void (*)(u32, u32))0x7c7c)
#define select_endpoint ((void (*)(u32))0x7994)
#define endpoint_status ((u32 (*)(void))0x79e4) /* bit 0: the packet still waits for the computer */
#define SELECTED_ENDPOINT BYTE(0x200d000e)
#define HID_ENDPOINT 6u

#define REQUEST_ENTRY 0x11b8u       /* main loop: jal 0x85d0 answers a control request */
#define REQUEST_ORIGINAL 0x418070efu
#define answer_request ((void (*)(u32, volatile u32 *, u32))0x85d0)
#define LIGHT_ENTRY 0x430u          /* main loop, after our service: paints the status light */
#define LIGHT_ORIGINAL 0x0011d7b7u  /* lui a5, 0x11d */
#define LIGHT_DONE 0x44cu
#define read_flash ((u32 (*)(u32 offset, u32 bytes, void *to))0x4720)
#define FLASH_MAP 0x48000000u       /* the same flash as plain memory, through the cache */
#define EQ_MEMORY 0x11c894u         /* ten bands of ten words */

#define LED_RED REG(0x20110084)
#define LED_GREEN REG(0x2011000c)
#define LED_BLUE REG(0x20110014)
#define LED_ON 0x10u
#define LED_OFF_LEVEL 0x210u
