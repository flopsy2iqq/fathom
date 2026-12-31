/* Shared memory layout. The control page and the tools write these structures over HID,
   so every field is 32 bits wide and offsets must not move within one ABI version. */
#pragma once
#include <stdint.h>
typedef uint32_t u32;
typedef uint8_t u8;

#define FATHOM_MAGIC 0x4d485446u /* "FTHM" */
#define FATHOM_ABI 1
#define SECTIONS 12
#define PRESETS 8
#define SHARED_AT 0x122000u
#define STORE_AT 0x123000u
#define CAPTURE_AT 0x126000u
#define CAPTURE_FRAMES 4096

enum { SEC_OFF, SEC_PEAK, SEC_LOW_SHELF, SEC_HIGH_SHELF, SEC_LOW_PASS, SEC_HIGH_PASS, SEC_NOTCH };
/* hz, k = 1/Q (RBJ definition), a = 10^(dB/40). The page stores a switched-off band as type + 16,
   which the engine skips. */
typedef struct { u32 type; float hz, k, a; } Section;

typedef struct {
    float pre, post;            /* linear gains around the processing */
    float mix[4];               /* LL, RL, LR, RR: output = first * L + second * R */
    float ceiling, release_ms;  /* limiter */
    float bass_hz, bass_k;      /* dynamic low shelf */
    float bass_gain;            /* full boost in dB, 0..15 */
    float bass_limit;           /* boosted bass level where the gain starts to fall back */
    float bass_attack_ms, bass_release_ms;
    float harm_hz, harm2, harm3;
    float loud_slope, loud_max; /* extra bass in dB per dB of attenuation, and its cap in dB */
    float cross_hz, cross_gain;
    float flat_gain;            /* level-matched gain used while bypassed */
    u32 count;
    u32 page[5];                /* not used by the engine: width, balance, flags, 0, 1 */
    Section section[SECTIONS];
} Params; /* 304 bytes */

typedef struct {
    char name[24];
    Params params;
    u32 led;       /* bit 0 red, bit 1 green, bit 2 blue */
    u32 used;
    u32 spare[2];
} Preset; /* 344 bytes */

enum { LED_STOCK, LED_OFF, LED_PRESET, LED_CLIP };
enum { ACT_NONE, ACT_PLAY, ACT_NEXT, ACT_PREVIOUS, ACT_VOLUME_UP, ACT_VOLUME_DOWN, ACT_PRESET_NEXT,
       ACT_PRESET_PREVIOUS, ACT_BYPASS, ACT_BASS_LEVEL, ACT_MUTE, ACT_VOICE };
typedef struct {
    u32 active;         /* preset loaded at start */
    u32 led_mode;
    u32 action[4];      /* one, two, three clicks, hold */
    u32 volume_cap;     /* half-dB steps of attenuation that cannot be passed */
    u32 bass_level;     /* 0 off, 1 half, 2 full */
    u32 spare[8];
} Global; /* 64 bytes */

typedef struct {
    u32 magic, sequence, size, check;
    Global global;
    Preset preset[PRESETS];
} Store; /* 2832 bytes */

enum { CMD_IDLE, CMD_SAVE, CMD_UNLOAD, CMD_LOAD_PRESET };
enum { SAVE_NONE, SAVE_OK, SAVE_FAILED, SAVE_RAM_ONLY };
typedef struct {
    /* 0x00: identity, written by the device */
    u32 magic, abi, version, installed;
    /* 0x10: handshake */
    u32 commit, applied;        /* host increments commit after writing params */
    u32 command, argument;      /* host sets argument first; device clears command */
    u32 save_status, bypass, mute, sections_max;
    /* 0x30: meters, one 56-byte read */
    float in_peak, out_peak, limiter_gain, bass_now;
    u32 rate, frames, cycles, cycles_max, period, core_khz, clips, active, volume_code, resets;
    /* 0x68: capture of the left channel, input and output */
    u32 capture_arm, capture_pos;
    u32 done;                   /* commands finished; the host cannot tell a lost write otherwise */
    u32 spare[3];
    /* 0x80 */
    Params params;
} Shared;

#define shared ((volatile Shared *)SHARED_AT)
#define store ((Store *)STORE_AT)

_Static_assert(sizeof(Params) == 304, "Params layout");
_Static_assert(sizeof(Preset) == 344, "Preset layout");
_Static_assert(sizeof(Store) == 2832, "Store layout");
_Static_assert(__builtin_offsetof(Shared, in_peak) == 0x30, "meter offset");
_Static_assert(__builtin_offsetof(Shared, capture_arm) == 0x68, "capture offset");
_Static_assert(__builtin_offsetof(Shared, params) == 0x80, "params offset");

/* engine.c */
void engine_reset(void);
void engine_prepare(u32 hz, float bass_db);
void engine_block(int32_t *data, u32 frames, u32 bands, u32 hz);
static inline u32 cycles(void)
{
    u32 v;
    __asm__ volatile("csrr %0,mcycle" : "=r"(v));
    return v;
}
