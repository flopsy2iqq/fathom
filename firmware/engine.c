/* Audio engine. engine_block() replaces the stock ten-band cascade and runs inside the USB
   interrupt once per packet. engine_prepare() runs in the main loop and publishes a complete
   coefficient bank with a single pointer store. */
#include "fathom.h"

/* Stock code hands over samples shifted right by two bits and scaled by its fixed -5 dB.
   It clips and shifts back afterwards, so full scale here is 2^29. */
#define FULL 536870912.f
#define STOCK_PRE 0.5623413f
#define LOOKAHEAD 256u
#define BLOCK 256u
#define UNITY 4194304 /* limiter gain in Q22 */

typedef struct { float a1, a2, a3, m0, m1, m2; } Filter;
typedef struct { float s1, s2; } Memory;
typedef struct {
    u32 hz, count, look, active;  /* active: bit per section in use */
    u8 slot[SECTIONS];            /* the section that each filter came from */
    Filter filter[SECTIONS], low, band, clean;
    float pre, post, mix[4], ceiling, release;
    float bass_max, bass_limit, bass_k, attack, decay;
    float harm2, harm3, env_decay;
    float cross, cross_a, glide, flat;
} Bank;

static Bank banks[2];
static Bank *volatile bank;
static struct {
    Memory filter[SECTIONS][2], low[2], band, clean;
    float mix[4], cross[2], bass_env, bass_a, harm_env, fade, rise;
    /* limiter */
    float gain;
    int sum;
    u32 pos, head, tail;
    struct { u32 at; float g; } queue[LOOKAHEAD];
    int history[LOOKAHEAD];
    float delay[LOOKAHEAD][2];
    float work[BLOCK][2];
    u32 hz, last, flat, bad, active;
} z;

/* NaN from the host becomes lo. */
static inline float clampf(float x, float lo, float hi) { return x > lo ? x < hi ? x : hi : lo; }
static inline float absf(float x) { return x < 0 ? -x : x; }
static inline float rootf(float x) { return __builtin_sqrtf(x); }

/* tan(pi * hz / rate) for ratios up to 0.49, from the sine and cosine series. */
static float prewarp(float hz, float rate)
{
    float x = 3.14159265f * clampf(hz / rate, 1e-6f, .49f), t = x * x;
    float s = x * (1.f - t / 6 * (1.f - t / 20 * (1.f - t / 42 * (1.f - t / 72 * (1.f - t / 110)))));
    float c = 1.f - t / 2 * (1.f - t / 12 * (1.f - t / 30 * (1.f - t / 56 * (1.f - t / 90 * (1.f - t / 132)))));
    return s / c;
}
static float decibels(float db) /* 10^(db/20) for -60..60 dB */
{
    float x = db * .16609640f;
    int whole = (int)(x + 64.5f) - 64;
    x = (x - whole) * .69314718f;
    union { u32 u; float f; } scale = { (u32)(whole + 127) << 23 };
    return scale.f * (1.f + x * (1.f + x / 2 * (1.f + x / 3 * (1.f + x / 4 * (1.f + x / 5)))));
}
/* State variable filter in trapezoidal form (A. Simper). It stays accurate in single
   precision at 20 Hz and 384 kHz, where a direct-form biquad does not. */
static void solve(Filter *f, float g, float k)
{
    f->a1 = 1.f / (1.f + g * (g + k));
    f->a2 = g * f->a1;
    f->a3 = g * f->a2;
}
static void design(Filter *f, const volatile Section *s, float rate)
{
    float g = prewarp(s->hz, rate), k = clampf(s->k, .02f, 20.f), a = clampf(s->a, .17f, 5.7f);
    f->m0 = 1; f->m1 = f->m2 = 0;
    switch (s->type) {
    case SEC_PEAK: k /= a; f->m1 = k * (a * a - 1); break;
    case SEC_LOW_SHELF: g /= rootf(a); f->m1 = k * (a - 1); f->m2 = a * a - 1; break;
    case SEC_HIGH_SHELF: g *= rootf(a); f->m0 = a * a; f->m1 = k * (1 - a) * a; f->m2 = 1 - a * a; break;
    case SEC_LOW_PASS: f->m0 = 0; f->m2 = 1; break;
    case SEC_HIGH_PASS: f->m1 = -k; f->m2 = -1; break;
    case SEC_NOTCH: f->m1 = -k; break;
    }
    solve(f, g, k);
}
static inline float step_rate(float ms, float rate) /* one-pole step per sample */
{
    float n = ms * rate * .001f;
    return n > 1 ? 1 / n : 1;
}

void engine_reset(void)
{
    for (u32 i = 0; i < sizeof z / 4; i++) ((volatile u32 *)&z)[i] = 0;
    z.gain = z.bass_a = 1;
    z.rise = 5;
    shared->limiter_gain = 1;
}

/* bass_db is the wanted shelf boost, with the bass level and loudness compensation included. */
void engine_prepare(u32 hz, float bass_db)
{
    const volatile Params *p = &shared->params;
    Bank *b = bank == &banks[0] ? &banks[1] : &banks[0];
    float rate = hz;
    /* Above 200 kHz five sections, the bass and the limiter run. The page shows this limit. */
    int fast = hz > 200000;
    u32 limit = fast ? 5 : SECTIONS, n = 0, active = 0;
    for (u32 i = 0; i < SECTIONS && i < p->count; i++)
        if (p->section[i].type - 1 < SEC_NOTCH && n < limit) {
            design(&b->filter[n], &p->section[i], rate);
            b->slot[n++] = i;
            active |= 1u << i;
        }
    b->count = n;
    b->active = active;
    b->look = hz < 8000 ? 8 : hz < 170000 ? hz / 667 : LOOKAHEAD - 1;
    b->pre = clampf(p->pre, 0, 4);
    b->post = clampf(p->post, 0, 4);
    b->flat = clampf(p->flat_gain, 0, 1);
    for (u32 i = 0; i < 4; i++) b->mix[i] = clampf(p->mix[i], -2, 2);
    b->ceiling = clampf(p->ceiling, .05f, .9885f);
    b->release = step_rate(clampf(p->release_ms, 5, 2000), rate);
    float k = clampf(p->bass_k, .3f, 3);
    solve(&b->low, prewarp(clampf(p->bass_hz, 20, 400), rate), k);
    b->bass_k = k;
    b->bass_max = decibels(clampf(bass_db, 0, 15));
    b->bass_limit = clampf(p->bass_limit, .01f, 4);
    b->attack = step_rate(clampf(p->bass_attack_ms, 1, 500), rate);
    b->decay = step_rate(clampf(p->bass_release_ms, 10, 5000), rate);
    float hz_h = clampf(p->harm_hz, 30, 200);
    b->harm2 = fast ? 0 : clampf(p->harm2, 0, 1);
    b->harm3 = fast ? 0 : clampf(p->harm3, 0, 1);
    solve(&b->band, prewarp(hz_h, rate), 1.414f);
    solve(&b->clean, prewarp(hz_h * 1.5f, rate), 1.414f);
    b->env_decay = step_rate(60, rate);
    b->cross = fast ? 0 : clampf(p->cross_gain, 0, .5f);
    b->cross_a = clampf(6.2831853f * p->cross_hz / rate, 0, .5f);
    b->glide = step_rate(15, rate);
    b->hz = hz;
    __asm__ volatile("" ::: "memory"); /* the interrupt must find a complete bank */
    bank = b;
}

static inline float low_pass(const Filter *f, Memory *m, float x, float *v1out)
{
    float v3 = x - m->s2, v1 = f->a1 * m->s1 + f->a2 * v3, v2 = m->s2 + f->a2 * m->s1 + f->a3 * v3;
    m->s1 = 2 * v1 - m->s1;
    m->s2 = 2 * v2 - m->s2;
    *v1out = v1;
    return v2;
}
static void equalize(float (*x)[2], u32 n, const Filter *f, Memory *m)
{
    float a1 = f->a1, a2 = f->a2, a3 = f->a3, m0 = f->m0, m1 = f->m1, m2 = f->m2;
    float p1 = m[0].s1, p2 = m[0].s2, q1 = m[1].s1, q2 = m[1].s2;
    for (; n; n--, x++) {
        float l = x[0][0], r = x[0][1];
        float l3 = l - p2, r3 = r - q2;
        float l1 = a1 * p1 + a2 * l3, r1 = a1 * q1 + a2 * r3;
        float l2 = p2 + a2 * p1 + a3 * l3, r2 = q2 + a2 * q1 + a3 * r3;
        p1 = 2 * l1 - p1; q1 = 2 * r1 - q1;
        p2 = 2 * l2 - p2; q2 = 2 * r2 - q2;
        x[0][0] = m0 * l + m1 * l1 + m2 * l2;
        x[0][1] = m0 * r + m1 * r1 + m2 * r2;
    }
    m[0].s1 = p1; m[0].s2 = p2; m[1].s1 = q1; m[1].s2 = q2;
}
/* The shelf gain at DC is A squared. A moves slowly towards the value that keeps the boosted
   bass below bass_limit, so quiet music gets the full boost and loud music does not distort. */
static void deepen(float (*x)[2], u32 n, const Bank *b)
{
    /* Whatever is out of use forgets its state. It would come back as a thump out of silence. */
    int harmonics = b->harm2 + b->harm3 > 0;
    if (!harmonics) {
        z.band = z.clean = (Memory){0, 0};
        z.harm_env = 0;
    }
    if (b->bass_max <= 1.001f && !harmonics && z.bass_a < 1.001f) {
        z.low[0] = z.low[1] = (Memory){0, 0};
        z.bass_env = 0;
        shared->bass_now = 1;
        return;
    }
    float want = b->bass_limit < z.bass_env * b->bass_max ? b->bass_limit / z.bass_env : b->bass_max;
    float a = z.bass_a, goal = rootf(want < 1 ? 1 : want);
    float move = clampf(b->glide * n, 0, 1), da = (goal - a) * move / n;
    float env = z.bass_env, h_env = z.harm_env, inverse = 1.f / (h_env + 1e-5f);
    for (u32 i = 0; i < n; i++) {
        float l = x[i][0], r = x[i][1], l1, r1, v1;
        float ll = low_pass(&b->low, &z.low[0], l, &l1), rr = low_pass(&b->low, &z.low[1], r, &r1);
        float e = absf(ll) > absf(rr) ? absf(ll) : absf(rr);
        env += (e > env ? b->attack : b->decay) * (e - env);
        a += da;
        float g1 = b->bass_k * (a - 1), g2 = a * a - 1;
        float yl = l + g1 * l1 + g2 * ll, yr = r + g1 * r1 + g2 * rr;
        if (harmonics) {
            float m = low_pass(&b->band, &z.band, .5f * (l + r), &v1), t = absf(m);
            h_env = t > h_env ? t : h_env - b->env_decay * h_env;
            /* Chebyshev shapes turn a normalised sine into its second and third harmonic. */
            float s = clampf(m * inverse, -1, 1), q = s * s;
            float h = h_env * (b->harm2 * (2 * q - 1) + b->harm3 * s * (4 * q - 3));
            float low = low_pass(&b->clean, &z.clean, h, &v1);
            h -= 1.414f * v1 + low;
            yl += h;
            yr += h;
        }
        x[i][0] = yl;
        x[i][1] = yr;
    }
    z.bass_env = env;
    z.harm_env = h_env;
    z.bass_a = a;
    shared->bass_now = a * a;
}
static void crossfeed(float (*x)[2], u32 n, const Bank *b)
{
    float l = z.cross[0], r = z.cross[1], a = b->cross_a, c = b->cross;
    if (c <= 0) { z.cross[0] = z.cross[1] = 0; return; }
    for (; n; n--, x++) {
        l += a * (x[0][0] - l);
        r += a * (x[0][1] - r);
        float d = c * (r - l); /* zero for mono material, so the centre stays flat */
        x[0][0] += d;
        x[0][1] -= d;
    }
    z.cross[0] = l;
    z.cross[1] = r;
}
/* Look-ahead limiter. The queue holds a sliding minimum of the required gain. Averaging that
   minimum over the same window reaches the required gain before the peak leaves the delay. */
static float limit(float (*x)[2], u32 n, const Bank *b, float gain, float gain_step)
{
    const u32 mask = LOOKAHEAD - 1, look = b->look;
    float ceiling = b->ceiling, lowest = 1, inverse = 1.f / ((float)UNITY * look), g = z.gain;
    int sum = z.sum;
    u32 pos = z.pos, head = z.head, tail = z.tail;
    for (u32 i = 0; i < n; i++, pos++) {
        float l = x[i][0] * gain, r = x[i][1] * gain;
        float peak = absf(l) > absf(r) ? absf(l) : absf(r);
        gain += gain_step;
        /* NaN or runaway state never leaves, not even from one channel. */
        if (!(absf(l) < 1e6f) || !(absf(r) < 1e6f)) { l = r = peak = 0; z.bad = 1; }
        float *slot = z.delay[pos & mask], *old = z.delay[(pos - look) & mask];
        slot[0] = l;
        slot[1] = r;
        while (head != tail && pos - z.queue[head & mask].at > look) head++;
        if (peak > ceiling) {
            float need = ceiling / peak;
            while (head != tail && z.queue[(tail - 1) & mask].g >= need) tail--;
            z.queue[tail & mask].at = pos;
            z.queue[tail++ & mask].g = need;
        }
        g += b->release * (1.0001f - g);
        if (!(g < 1)) g = 1;
        if (head != tail && z.queue[head & mask].g < g) g = z.queue[head & mask].g;
        int q = (int)(g * UNITY);
        sum += q - z.history[(pos - look) & mask];
        z.history[pos & mask] = q;
        float now = sum * inverse;
        x[i][0] = old[0] * now;
        x[i][1] = old[1] * now;
        if (now < lowest) lowest = now;
    }
    z.sum = sum;
    z.pos = pos;
    z.head = head;
    z.tail = tail;
    z.gain = g;
    return lowest;
}
static void rewind_limiter(u32 look)
{
    for (u32 i = 0; i < LOOKAHEAD; i++) { z.history[i] = UNITY; z.delay[i][0] = z.delay[i][1] = 0; }
    z.sum = look * UNITY;
    z.head = z.tail = 0;
    z.gain = 1;
}

static void process(int32_t *data, u32 frames, u32 hz)
{
    const Bank *b = bank;
    if (!b || b->hz != hz) { /* the main loop has not caught up with a new sample rate yet */
        for (u32 i = 0; i < 2 * frames; i++) data[i] = 0;
        z.fade = 0;
        return;
    }
    if (z.hz != hz) {
        engine_reset();
        z.hz = hz;
        z.flat = shared->bypass != 0;
    }
    /* Bypass changes behind a 10 ms fade in each direction. The start fades in over 200 ms. */
    u32 flat = z.flat;
    float fade = z.fade, seconds = (float)frames / hz;
    if ((shared->bypass != 0) != flat) {
        z.fade = clampf(fade - 100 * seconds, 0, 1);
        if (fade <= 0) {
            flat = z.flat = !flat;
            for (u32 i = 0; i < sizeof z.filter / 4; i++) ((volatile u32 *)z.filter)[i] = 0;
            z.low[0] = z.low[1] = z.band = z.clean = (Memory){0, 0};
            z.cross[0] = z.cross[1] = 0;
            for (u32 i = 0; i < 4; i++) z.mix[i] = -100; /* take the new gains at once */
            z.rise = 100;
        }
    } else z.fade = clampf(fade + z.rise * seconds, 0, 1);
    float (*x)[2] = z.work;
    float peak = 0, scale = 1.f / (FULL * STOCK_PRE), move = clampf(b->glide * frames, 0, 1), step[4], mix[4];
    float target = flat ? b->flat : b->pre * b->post;
    if (shared->mute) target = 0;
    for (u32 i = 0; i < 4; i++) {
        float goal = (flat ? (i == 0 || i == 3 ? 1.f : 0.f) : b->mix[i]) * target;
        if (z.mix[i] < -50) z.mix[i] = goal;
        mix[i] = z.mix[i];
        int near = absf(goal - mix[i]) < 3e-5f; /* smaller steps would round to nothing */
        z.mix[i] = near ? goal : mix[i] + (goal - mix[i]) * move;
        step[i] = (z.mix[i] - mix[i]) / frames;
    }
    for (u32 i = 0; i < frames; i++) {
        float l = data[2 * i] * scale, r = data[2 * i + 1] * scale;
        float t = absf(l) > absf(r) ? absf(l) : absf(r);
        if (t > peak) peak = t;
        for (u32 j = 0; j < 4; j++) mix[j] += step[j];
        x[i][0] = l * mix[0] + r * mix[1];
        x[i][1] = l * mix[2] + r * mix[3];
    }
    if (!flat) {
        u32 fresh = b->active & ~z.active;
        z.active = b->active;
        for (u32 i = 0; i < b->count; i++) {
            u32 at = b->slot[i];
            if (fresh >> at & 1) z.filter[at][0] = z.filter[at][1] = (Memory){0, 0};
            equalize(x, frames, &b->filter[i], z.filter[at]);
        }
        deepen(x, frames, b);
        crossfeed(x, frames, b);
    }
    if (z.last != b->look) { rewind_limiter(b->look); z.last = b->look; }

    u32 arm = shared->capture_arm, at = shared->capture_pos;
    float *tape = (float *)CAPTURE_AT;
    if (arm) for (u32 i = 0; i < frames && at + i < CAPTURE_FRAMES; i++) tape[2 * (at + i)] = data[2 * i] * scale;
    float lowest = limit(x, frames, b, fade, (z.fade - fade) / frames), out = 0;
    for (u32 i = 0; i < frames; i++) {
        float l = x[i][0], r = x[i][1], t = absf(l) > absf(r) ? absf(l) : absf(r);
        if (t > out) out = t;
        data[2 * i] = (int32_t)(clampf(l, -.9999f, .9999f) * FULL);
        data[2 * i + 1] = (int32_t)(clampf(r, -.9999f, .9999f) * FULL);
    }
    if (arm) {
        for (u32 i = 0; i < frames && at + i < CAPTURE_FRAMES; i++) tape[2 * (at + i) + 1] = data[2 * i] * (1 / FULL);
        at += frames;
        shared->capture_pos = at;
        if (at >= CAPTURE_FRAMES) shared->capture_arm = 0;
    }
    if (z.bad) { /* start again from silence */
        engine_reset();
        z.hz = hz;
        shared->resets++;
        for (u32 i = 0; i < 2 * frames; i++) data[i] = 0;
        return;
    }
    /* Meters fall by about 12 dB per second and the page reads them in one report. */
    float fall = 1.f - 1.4f * frames / hz;
    float in_hold = shared->in_peak * fall, out_hold = shared->out_peak * fall;
    shared->in_peak = peak > in_hold ? peak : in_hold;
    shared->out_peak = out > out_hold ? out : out_hold;
    float rise = shared->limiter_gain + (1 - shared->limiter_gain) * (1 - fall) * 2;
    shared->limiter_gain = lowest < rise ? lowest : rise;
    if (peak >= .9999f) shared->clips++;
}
void engine_block(int32_t *data, u32 frames, u32 bands, u32 hz)
{
    (void)bands;
    u32 start = cycles();
    shared->rate = hz;
    shared->frames = frames;
    for (u32 n; frames; frames -= n, data += 2 * n) {
        n = frames < BLOCK ? frames : BLOCK;
        process(data, n, hz);
    }
    u32 spent = cycles() - start;
    static u32 previous;
    shared->period = start - previous;
    previous = start;
    shared->cycles = spent;
    if (spent > shared->cycles_max) shared->cycles_max = spent;
}
