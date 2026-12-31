/* Main-loop service: parameters, presets, buttons, status light, volume cap and storage. */
#include "stock06.h"

#define STORE_A 0x24000u /* two copies in separate erase sectors */
#define STORE_B 0x25000u
#define HEAD 16u
#define PART 256u
_Static_assert((sizeof(Store) - HEAD) % PART == 0, "the store is checked in whole parts");

static struct {
    u32 applied, hz, volume, bass_level, last, rest, ms;
    u32 press, release, seen_press, seen_release, clicks, down_at, up_at, held;
    u32 key_next, key_down, key_up_at, clip_until, khz;
} s;

#define DIGEST_START 2166136261u
static u32 digest(u32 h, const u32 *p, u32 bytes)
{
    for (bytes /= 4; bytes; bytes--) h = (h ^ *p++) * 16777619u;
    return h;
}
static void copy(volatile u32 *to, const volatile u32 *from, u32 bytes)
{
    for (u32 i = 0; i < bytes / 4; i++) to[i] = from[i];
}

/* The same sequence of controller and ROM calls as the stock settings writer at 0x45f4. */
static void write_sector(u32 offset, const void *from, u32 bytes)
{
    REG(0x20090000) |= 1u << 24;
    while (!(REG(0x20090008) & 32)) {}
    REG(0x20002020) = 1;
    REG(0x20002000) |= 128;
    for (u32 n = 100; n; n--) __asm__ volatile("nop");
    ((void (*)(u32))0x82356)(0);
    ((void (*)(u32, u32))0x8213c)(offset, bytes);
    ((void (*)(u32, const void *, u32))0x82200)(offset, from, bytes);
    ((void (*)(u32))0x8236e)(0);
    REG(0x20090000) &= ~(1u << 24);
}
/* The stock reader sends commands to the chip, and until it returns nothing can run from flash.
   The interrupt table and handlers are there. During the start USB calls handlers that the cache
   does not hold yet, and that can hang the DAC. So the start reads the mapped flash. Later the stock
   reader is needed, because the data cache keeps old contents of the mapped flash after a write. */
static void read_store(u32 at, u32 bytes, u32 *to)
{
    if (shared->magic == FATHOM_MAGIC) read_flash(at, bytes, to);
    else copy(to, (const volatile u32 *)(FLASH_MAP + at), bytes);
}
/* Sequence number of an intact copy, or 0. */
static u32 intact(u32 at)
{
    u32 head[HEAD / 4], part[PART / 4], h = DIGEST_START; /* magic, sequence, size, check */
    read_store(at, HEAD, head);
    if (head[0] != FATHOM_MAGIC || head[2] != sizeof(Store)) return 0;
    for (u32 i = HEAD; i < sizeof(Store); i += PART) {
        read_store(at + i, PART, part);
        if (i == HEAD && part[0] >= PRESETS) return 0; /* global.active */
        h = digest(h, part, PART);
    }
    return head[3] == h + head[1] ? head[1] : 0;
}
static u32 newest(u32 *sequence)
{
    u32 a = intact(STORE_A), b = intact(STORE_B), second = b && (!a || (int)(b - a) > 0);
    *sequence = second ? b : a;
    return second ? STORE_B : a ? STORE_A : 0;
}
static u32 save(void)
{
    u32 sequence, to = newest(&sequence) == STORE_A ? STORE_B : STORE_A;
    if (!shared->installed) return SAVE_RAM_ONLY; /* a trial tests the reader and writes nothing */
    if (!++sequence) sequence = 1;
    store->magic = FATHOM_MAGIC;
    store->size = sizeof(Store);
    store->sequence = sequence;
    store->check = digest(DIGEST_START, (const u32 *)&store->global, sizeof(Store) - HEAD) + sequence;
    write_sector(to, store, sizeof(Store));
    return intact(to) == sequence ? SAVE_OK : SAVE_FAILED;
}
static void load_preset(u32 i)
{
    if (i >= PRESETS || !store->preset[i].used) return;
    store->global.active = shared->active = i;
    copy((volatile u32 *)&shared->params, (const u32 *)&store->preset[i].params, sizeof(Params));
    shared->commit++;
}
static void step_preset(int by)
{
    u32 i = store->global.active;
    for (u32 n = 0; n < PRESETS; n++) {
        i = (i + by) & (PRESETS - 1);
        if (store->preset[i].used) { load_preset(i); return; }
    }
}

static void on_press(u32 key) { (void)key; s.press++; }
static void on_release(u32 key) { (void)key; s.release++; }

/* Keys and answers to the page leave through one USB buffer, and the stock code writes into it
   without looking. A report written on top of a waiting one breaks both. When that was a key
   release, the computer kept the key pressed and skipped tracks without end. So keys wait until
   the buffer is empty, and so do requests that need an answer. */
static u32 interrupts_off(void)
{
    u32 before;
    __asm__ volatile("csrrci %0, mstatus, 8" : "=r"(before) :: "memory");
    return before & 8;
}
static void interrupts_back(u32 before) { __asm__ volatile("csrs mstatus, %0" :: "r"(before) : "memory"); }
static u32 buffer_empty(void)
{
    u32 on = interrupts_off(), endpoint = SELECTED_ENDPOINT; /* the USB interrupt selects endpoints too */
    select_endpoint(HID_ENDPOINT);
    u32 waiting = endpoint_status() & 1;
    select_endpoint(endpoint);
    interrupts_back(on);
    return !waiting;
}
static void request_gate(u32 endpoint, volatile u32 *request, u32 rate)
{
    if (request[0] == 2 && BYTE(request[1] + 1) == 0x80 && !buffer_empty()) return; /* the next pass tries again */
    answer_request(endpoint, request, rate);
}
static void tap(u32 bits) { s.key_next = bits; }
static void keys(void)
{
    if (s.key_down ? (int)(s.ms - s.key_up_at) < 0 : !s.key_next) return;
    if (!buffer_empty()) return;
    u32 bits = s.key_down ? 0 : s.key_next, on = interrupts_off();
    send_report(HID_REPORT, bits);
    interrupts_back(on);
    if (bits) {
        s.key_next = 0;
        s.key_up_at = s.ms + 30;
    }
    s.key_down = bits;
}
static void act(u32 action)
{
    switch (action) {
    case ACT_PLAY: tap(4); break;
    case ACT_NEXT: tap(16); break;
    case ACT_PREVIOUS: tap(32); break;
    case ACT_VOLUME_UP: tap(1); break;
    case ACT_VOLUME_DOWN: tap(2); break;
    case ACT_VOICE: tap(8); break;
    case ACT_PRESET_NEXT: step_preset(1); break;
    case ACT_PRESET_PREVIOUS: step_preset(-1); break;
    case ACT_BYPASS: shared->bypass = !shared->bypass; break;
    case ACT_MUTE: shared->mute = !shared->mute; break;
    case ACT_BASS_LEVEL:
        store->global.bass_level = store->global.bass_level ? store->global.bass_level - 1 : 2;
        break;
    }
}
/* One, two or three clicks, or a hold of 0.6 s. A single click fires at once when no action
   is assigned to more clicks. */
static void buttons(void)
{
    const u32 *action = store->global.action;
    if (s.seen_press != s.press) {
        s.seen_press = s.press;
        s.down_at = s.ms;
        s.held = 1;
    }
    if (s.held == 1 && s.ms - s.down_at >= 600 && action[3]) {
        s.held = 2;
        s.clicks = 0;
        act(action[3]);
    }
    if (s.seen_release != s.release) {
        s.seen_release = s.release;
        if (s.held == 1) {
            s.clicks++;
            s.up_at = s.ms;
        }
        s.held = 0;
    }
    if (s.clicks && !s.held) {
        u32 most = action[2] ? 3 : action[1] ? 2 : 1;
        if (s.clicks >= most || s.ms - s.up_at >= 300) {
            act(action[s.clicks > 3 ? 2 : s.clicks - 1]);
            s.clicks = 0;
        }
    }
}
static void set_jump(u32 at, u32 target, u32 link)
{
    u32 d = target - at;
    REG(at) = 0x6f | link | (d & 0x100000) << 11 | (d & 0x7fe) << 20 | (d & 0x800) << 9 | (d & 0xff000);
}
static void light(void)
{
    u32 mode = store->global.led_mode, colour = 0;
    if (mode == LED_STOCK || mode > LED_CLIP) {
        REG(LIGHT_ENTRY) = LIGHT_ORIGINAL;
        return;
    }
    set_jump(LIGHT_ENTRY, LIGHT_DONE, 0); /* the stock code would paint over our colour in every pass */
    if (mode != LED_OFF) colour = store->preset[store->global.active & (PRESETS - 1)].led & 7;
    if (shared->bypass) colour = 0;
    if (mode == LED_CLIP) {
        if (shared->limiter_gain < .7f) s.clip_until = s.ms + 150;
        if ((int)(s.clip_until - s.ms) > 0) colour = 1;
    }
    LED_RED = colour & 1 ? LED_ON : LED_OFF_LEVEL;
    LED_GREEN = colour & 2 ? LED_ON : LED_OFF_LEVEL;
    LED_BLUE = colour & 4 ? LED_ON : LED_OFF_LEVEL;
}
static void volume(void)
{
    u32 cap = store->global.volume_cap;
    if (cap > 100) cap = 100;
    int top = -(int)cap * 128;
    if (VOLUME_MAX != top) VOLUME_MAX = top;
    if (VOLUME_LEFT < cap || VOLUME_RIGHT < cap) {
        if (VOLUME_LEFT < cap) VOLUME_LEFT = cap;
        if (VOLUME_RIGHT < cap) VOLUME_RIGHT = cap;
        VOLUME_CHANGED = 1;
    }
    shared->volume_code = VOLUME_LEFT;
}
static void clock(void)
{
    u32 now = cycles();
    s.rest += now - s.last;
    s.last = now;
    while (s.rest >= s.khz) {
        s.rest -= s.khz;
        s.ms++;
    }
}
static float bass_target(void)
{
    const volatile Params *p = &shared->params;
    float db = p->bass_gain * (float)store->global.bass_level * .5f;
    float extra = p->loud_slope * .5f * VOLUME_LEFT;
    if (extra > p->loud_max) extra = p->loud_max;
    return extra > 0 ? db + extra : db;
}

static void defaults(void)
{
    Params *p = &store->preset[0].params;
    for (u32 i = 0; i < sizeof(Store) / 4; i++) ((volatile u32 *)store)[i] = 0;
    p->pre = p->post = p->mix[0] = p->mix[3] = p->flat_gain = 1;
    p->ceiling = .966f;
    p->release_ms = 120;
    p->bass_hz = 100;
    p->bass_k = 1.414f;
    p->bass_limit = 1;
    p->bass_attack_ms = 15;
    p->bass_release_ms = 250;
    p->harm_hz = 70;
    p->cross_hz = 700;
    store->preset[0].used = 1;
    store->preset[0].led = 4;
    store->preset[0].name[0] = 'F'; store->preset[0].name[1] = 'l';
    store->preset[0].name[2] = 'a'; store->preset[0].name[3] = 't';
    store->global.action[0] = ACT_PLAY;
    store->global.bass_level = 2;
}
static void begin(void)
{
    extern u32 header[];
    u32 installed = shared->installed == FATHOM_MAGIC;
    for (u32 i = 0; i < sizeof(Shared) / 4; i++) ((volatile u32 *)shared)[i] = 0;
    for (u32 i = 0; i < sizeof s / 4; i++) ((volatile u32 *)&s)[i] = 0;
    shared->abi = FATHOM_ABI;
    shared->version = header[1];
    shared->installed = installed;
    shared->sections_max = SECTIONS;
    s.khz = core_frequency() / 1000;
    if (!s.khz) s.khz = 1;
    shared->core_khz = s.khz;
    s.last = cycles();
    engine_reset();
    u32 sequence, from = installed ? newest(&sequence) : 0;
    if (from) read_store(from, sizeof(Store), (u32 *)store);
    else defaults();
    load_preset(store->global.active);
    s.bass_level = 99;
    REG(PLAY_KEY + 12) = (u32)on_press;
    REG(PLAY_KEY + 16) = (u32)on_release;
    set_jump(REQUEST_ENTRY, (u32)request_gate, 1u << 7); /* jal ra */
    shared->magic = FATHOM_MAGIC;
}
static void unload(void)
{
    for (u32 i = 0; i < 100; i++) REG(EQ_MEMORY + 4 * i) = 0; /* the stock filters start from silence */
    REG(EQ_ENTRY) = EQ_ORIGINAL;
    REG(REQUEST_ENTRY) = REQUEST_ORIGINAL;
    REG(LIGHT_ENTRY) = LIGHT_ORIGINAL;
    REG(PLAY_KEY + 12) = 0x4800314c;
    REG(PLAY_KEY + 16) = 0x480031ec;
    VOLUME_MAX = 0;
    REG(POLL_ENTRY) = POLL_ORIGINAL;
    shared->magic = 0;
}

void service(void)
{
    if (shared->magic != FATHOM_MAGIC) begin();
    clock();
    if (shared->command) {
        u32 command = shared->command;
        if (command == CMD_SAVE) shared->save_status = save();
        else if (command == CMD_LOAD_PRESET) load_preset(shared->argument);
        shared->done++;
        shared->command = 0;
        if (command == CMD_UNLOAD) { unload(); return; }
    }
    volume();
    u32 hz = PLAY_RATE, commit = shared->commit;
    if (commit != s.applied || hz != s.hz || s.volume != VOLUME_LEFT || s.bass_level != store->global.bass_level) {
        s.volume = VOLUME_LEFT;
        s.bass_level = store->global.bass_level;
        engine_prepare(hz, bass_target());
        s.hz = hz;
        s.applied = shared->applied = commit;
        if (REG(EQ_ENTRY) == EQ_ORIGINAL) set_jump(EQ_ENTRY, (u32)engine_block, 0);
    }
    if (!EQ_ENABLED) EQ_ENABLED = 1;
    buttons();
    keys();
    light();
}
