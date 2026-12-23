/*
 * LoopStudio: a USB Audio Class 2 driver in the app, on libusb (see src/usb_audio.rs).
 *
 * Android's audio stack (kernel snd-usb-audio, the vendor's USB HAL, AudioFlinger/AAudio) is
 * bypassed: the app opens the interface through Android's UsbManager, claims its audio
 * interfaces from the kernel driver and hands the file descriptor to libusb, which streams with
 * isochronous transfers. The latency is then only the transfers in flight and the input ring.
 *
 * What it does:
 * - reads the device's descriptors: the clock source, the streaming interfaces for capture and
 *   playback, their channels, sample size, endpoints and the explicit feedback endpoint;
 * - sets the sample rate on the clock source, selects the alternate settings;
 * - keeps capture, playback and feedback transfers in flight on a thread of its own; capture
 *   fills a ring, each playback transfer takes as many frames as the feedback asks for, has them
 *   processed (a callback, or a plain pass-through of one input) and sends them.
 *
 * The streaming loop runs, where Android allows it, on the callback thread of a silent AAudio
 * stream: Android gives that thread real-time priority (SCHED_FIFO), which an app cannot get for
 * a thread of its own; otherwise on a thread of its own at the highest normal priority. Without
 * real-time priority the thread was now and then held for more than the 3 ms queued, the
 * playback queue ran empty and it clicked.
 *
 * The thread runs on the fastest cores only (where the device has faster and slower ones) and
 * tells Android how long its work may take (performance hints, Android 13), so that it is not
 * moved to a slow core or clocked down in the middle of a song.
 *
 * Prototype: one device at a time, 32/24/16-bit PCM, high or full speed.
 */

#include <libusb.h>

#include <dlfcn.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

typedef void (*ua_process_fn)(void *user, const float *in, int in_channels, float *out,
                              int out_channels, int frames);

enum {
    UA_ERR_NO_STREAMING = -1001,
    UA_ERR_NO_PLAYBACK = -1002,
    UA_ERR_FORMAT = -1003,
    UA_ERR_RUNNING = -1004,
    UA_ERR_MEMORY = -1005,
};

#define MAX_TRANSFERS 16
#define MAX_PACKETS 64
#define RING_FRAMES 16384
/* frames over which a jump in the input (frames dropped) is cross-faded */
#define XFADE_FRAMES 32

enum Stat {
    S_RUNNING,
    S_RATE,
    S_IN_CHANNELS,
    S_OUT_CHANNELS,
    S_IN_BITS,
    S_OUT_BITS,
    S_SPEED,
    S_PACKETS_PER_TRANSFER,
    S_TRANSFERS,
    S_IN_PACKETS,
    S_OUT_PACKETS,
    S_UNDERRUN_FRAMES,
    S_DROPPED_FRAMES,
    S_FEEDBACK,
    S_RING_FILL,
    S_PACKET_ERRORS,
    S_LATENCY_US,
    S_FEEDBACK_PACKETS,
    S_CPU_MASK, /* the cores the thread is held to; 0: all (not pinned) */
    S_CPU,      /* the core the last playback transfer was filled on */
    S_HINT,     /* 1 while a performance hint session runs */
    S_IMPLICIT, /* frames per playback packet from the input (16.16) while it sets the rate */
    S_LATE,     /* playback completions handled so late that the queue had run empty */
    S_REALTIME, /* 1: the loop runs with real-time priority (on AAudio's callback thread) */
    S_RT_REASON, /* why not (or how): see `enum rt_reason` */
    S_RT_PERFORMANCE, /* the last AAudio stream's performance mode (12: low latency), -1 none */
    S_RT_SHARING,     /* its sharing mode (0 exclusive, 1 shared), -1 none */
    S_RT_POLICY,      /* the scheduling policy its callback thread came with, -1 none */
    S_STAT_COUNT
};

static _Atomic int64_t stats[S_STAT_COUNT];

static void stat_set(int i, int64_t v) { atomic_store_explicit(&stats[i], v, memory_order_relaxed); }
static void stat_add(int i, int64_t v) { atomic_fetch_add_explicit(&stats[i], v, memory_order_relaxed); }

struct stream {
    int interface;
    int alt;
    int endpoint;
    int max_packet;
    int interval;     /* microframes (HS) or frames (FS) between packets */
    int channels;
    int subslot;      /* bytes per sample */
    int bits;
    int terminal;
    int feedback_ep;  /* playback only, 0: none */
    int feedback_size;
};

struct engine {
    libusb_context *ctx;
    libusb_device_handle *handle;
    int speed;
    int rate;
    int ac_interface;
    int clock_id;
    struct stream cap, play;
    int have_capture;
    int packets;      /* per data transfer */
    int ntransfers;
    int target;       /* frames kept in the input ring */

    struct libusb_transfer *cap_tx[MAX_TRANSFERS];
    struct libusb_transfer *play_tx[MAX_TRANSFERS];
    struct libusb_transfer *fb_tx[2];
    atomic_int active;

    /* frames per packet, from the feedback (or nominal), as 16.16 fixed point */
    atomic_uint frames_per_packet_q16;
    /* Implicit feedback, for devices without a feedback endpoint (or that send none): the mean
       capture packet size, scaled to a playback packet, as 16.16 fixed point. Input and output
       run on the device's one clock, so the input tells the output's rate. */
    int64_t implicit_q16;
    int64_t implicit_sum;
    int64_t capture_packets;
    uint32_t phase_q16;

    /* input ring, interleaved floats, written by capture, read by playback (same thread) */
    float *ring;
    int ring_frames;
    int ring_read, ring_write, ring_fill;
    /* the least the ring held after a playback transfer's read, and the frames read since the
       window began: only what stayed over the target through a whole window is dropped */
    int min_spare;
    int window_frames;

    float *in_block, *out_block;
    float *xfade; /* XFADE_FRAMES input frames: where the input went on before a drop */
    int64_t last_play_ns; /* when the last playback completion was handled */

    ua_process_fn process;
    void *user;
    int monitor_input; /* pass-through: which input channel, -1 all summed */
    float gain;

    pthread_t thread;
    /* where the loop runs: 0 not decided yet, 1 on AAudio's callback thread, 2 on `thread` */
    atomic_int mode;
    void *aaudio; /* the silent AAudio stream whose callback thread is borrowed, or NULL */
    pthread_mutex_t lock;
    pthread_cond_t changed; /* `mode` decided, or the loop done */
    int loop_done;
    int callback_seen; /* a callback came without real-time priority */
    void *hint; /* APerformanceHintSession, created and used on the thread only */
    atomic_int stop;
    int cancelled;
};

static struct engine *running;
static pthread_mutex_t running_lock = PTHREAD_MUTEX_INITIALIZER;

/* ---------- descriptors ---------- */

static void parse_stream(const struct libusb_interface_descriptor *alt, struct stream *s) {
    memset(s, 0, sizeof *s);
    s->interface = alt->bInterfaceNumber;
    s->alt = alt->bAlternateSetting;
    const unsigned char *p = alt->extra;
    int left = alt->extra_length;
    while (left >= 2 && p[0] >= 2 && p[0] <= left) {
        if (p[1] == 0x24 && p[2] == 0x01 && p[0] >= 16) { /* AS_GENERAL (UAC2) */
            s->terminal = p[3];
            s->channels = p[10];
        } else if (p[1] == 0x24 && p[2] == 0x02 && p[0] >= 6 && p[3] == 1) { /* FORMAT_TYPE I */
            s->subslot = p[4];
            s->bits = p[5];
        }
        left -= p[0];
        p += p[0];
    }
    for (int e = 0; e < alt->bNumEndpoints; e++) {
        const struct libusb_endpoint_descriptor *ep = &alt->endpoint[e];
        if ((ep->bmAttributes & 0x03) != LIBUSB_TRANSFER_TYPE_ISOCHRONOUS) continue;
        int usage = (ep->bmAttributes >> 4) & 0x03;
        if (usage == 1) { /* explicit feedback */
            s->feedback_ep = ep->bEndpointAddress;
            s->feedback_size = ep->wMaxPacketSize & 0x7ff;
        } else if (!s->endpoint) {
            s->endpoint = ep->bEndpointAddress;
            int size = ep->wMaxPacketSize & 0x7ff;
            int extra = (ep->wMaxPacketSize >> 11) & 0x03;
            s->max_packet = size * (extra + 1);
            s->interval = ep->bInterval;
        }
    }
}

static int better(const struct stream *a, const struct stream *b) {
    /* prefer more resolution, then more bytes per sample */
    if (!b->endpoint) return 1;
    if (a->bits != b->bits) return a->bits > b->bits;
    return a->subslot > b->subslot;
}

static int find_streams(struct engine *e) {
    struct libusb_config_descriptor *config;
    int r = libusb_get_active_config_descriptor(libusb_get_device(e->handle), &config);
    if (r < 0) return r;
    e->ac_interface = -1;
    e->clock_id = -1;
    memset(&e->cap, 0, sizeof e->cap);
    memset(&e->play, 0, sizeof e->play);
    for (int i = 0; i < config->bNumInterfaces; i++) {
        const struct libusb_interface *intf = &config->interface[i];
        for (int a = 0; a < intf->num_altsetting; a++) {
            const struct libusb_interface_descriptor *alt = &intf->altsetting[a];
            if (alt->bInterfaceClass != 1) continue;
            if (alt->bInterfaceSubClass == 1 && e->ac_interface < 0) { /* AudioControl */
                e->ac_interface = alt->bInterfaceNumber;
                const unsigned char *p = alt->extra;
                int left = alt->extra_length;
                while (left >= 3 && p[0] >= 3 && p[0] <= left) {
                    if (p[1] == 0x24 && p[2] == 0x0A && e->clock_id < 0) e->clock_id = p[3];
                    left -= p[0];
                    p += p[0];
                }
            } else if (alt->bInterfaceSubClass == 2 && alt->bNumEndpoints > 0) {
                struct stream s;
                parse_stream(alt, &s);
                if (!s.endpoint || !s.channels || s.subslot < 2 || s.subslot > 4) continue;
                if (s.endpoint & 0x80) {
                    if (better(&s, &e->cap)) e->cap = s;
                } else {
                    if (better(&s, &e->play)) e->play = s;
                }
            }
        }
    }
    libusb_free_config_descriptor(config);
    if (!e->play.endpoint) return UA_ERR_NO_PLAYBACK;
    e->have_capture = e->cap.endpoint != 0;
    return 0;
}

static int set_rate(struct engine *e) {
    if (e->clock_id < 0 || e->ac_interface < 0) return 0;
    unsigned char data[4] = {e->rate & 0xff, (e->rate >> 8) & 0xff, (e->rate >> 16) & 0xff,
                             (e->rate >> 24) & 0xff};
    int r = libusb_control_transfer(e->handle, 0x21, 0x01, 0x0100,
                                    (uint16_t)((e->clock_id << 8) | e->ac_interface), data, 4, 1000);
    return r < 0 ? r : 0;
}

/* ---------- samples ---------- */

static float to_float(const unsigned char *p, int subslot) {
    switch (subslot) {
        case 4: return (float)(int32_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8) |
                                        ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24)) /
                       2147483648.0f;
        case 3: {
            int32_t v = (int32_t)(((uint32_t)p[0] << 8) | ((uint32_t)p[1] << 16) |
                                  ((uint32_t)p[2] << 24));
            return (float)v / 2147483648.0f;
        }
        default: return (float)(int16_t)(p[0] | (p[1] << 8)) / 32768.0f;
    }
}

static void from_float(unsigned char *p, int subslot, float v) {
    if (v > 1.0f) v = 1.0f;
    if (v < -1.0f) v = -1.0f;
    int32_t s = v >= 1.0f ? INT32_MAX : (int32_t)lrintf(v * 2147483647.0f);
    uint32_t u = (uint32_t)s;
    switch (subslot) {
        case 4: p[0] = u; p[1] = u >> 8; p[2] = u >> 16; p[3] = u >> 24; break;
        case 3: p[0] = u >> 8; p[1] = u >> 16; p[2] = u >> 24; break;
        default: p[0] = u >> 16; p[1] = u >> 24; break;
    }
}

/* ---------- transfers ---------- */

static int nominal_q16(const struct engine *e, int interval) {
    /* frames per packet: rate / (8000 microframes or 1000 frames) times the packet interval */
    double per = e->speed >= LIBUSB_SPEED_HIGH ? 8000.0 : 1000.0;
    int every = e->speed >= LIBUSB_SPEED_HIGH ? (1 << (interval > 0 ? interval - 1 : 0)) : 1;
    return (int)lrint(e->rate / per * every * 65536.0);
}

static int packet_every(const struct engine *e, int interval) {
    return e->speed >= LIBUSB_SPEED_HIGH ? (1 << (interval > 0 ? interval - 1 : 0)) : 1;
}

/* Follows the capture packet sizes while no explicit feedback has come: a running mean (over
 * about 512 packets, 64 ms at high speed) of the frames per capture packet, scaled to the
 * playback packet interval, sets the playback packet sizes. */
static void update_implicit(struct engine *e, int frames) {
    int64_t q16 = (int64_t)frames * 65536 * packet_every(e, e->play.interval) / packet_every(e, e->cap.interval);
    e->capture_packets++;
    if (e->capture_packets < 64) return; /* the first packets of a stream can be short */
    /* the sum of the last ~512 sizes, so that no rounding builds up in the mean */
    if (e->implicit_sum == 0) e->implicit_sum = q16 * 512;
    e->implicit_sum += q16 - e->implicit_sum / 512;
    e->implicit_q16 = e->implicit_sum / 512;
    if (atomic_load_explicit(&stats[S_FEEDBACK_PACKETS], memory_order_relaxed) == 0) {
        int64_t nominal = nominal_q16(e, e->play.interval);
        /* ignore what is far off the nominal rate */
        if (e->implicit_q16 > nominal / 2 && e->implicit_q16 < nominal * 2) {
            atomic_store(&e->frames_per_packet_q16, (unsigned)e->implicit_q16);
            stat_set(S_IMPLICIT, e->implicit_q16);
        }
    }
}

static void LIBUSB_CALL capture_done(struct libusb_transfer *t) {
    struct engine *e = t->user_data;
    if (t->status == LIBUSB_TRANSFER_CANCELLED || t->status == LIBUSB_TRANSFER_NO_DEVICE ||
        atomic_load(&e->stop)) {
        atomic_fetch_sub(&e->active, 1);
        return;
    }
    int frame_bytes = e->cap.channels * e->cap.subslot;
    for (int i = 0; i < t->num_iso_packets; i++) {
        struct libusb_iso_packet_descriptor *d = &t->iso_packet_desc[i];
        if (d->status != LIBUSB_TRANSFER_COMPLETED) {
            stat_add(S_PACKET_ERRORS, 1);
            continue;
        }
        const unsigned char *p = libusb_get_iso_packet_buffer_simple(t, i);
        int frames = d->actual_length / frame_bytes;
        update_implicit(e, frames);
        for (int f = 0; f < frames; f++) {
            if (e->ring_fill >= e->ring_frames) { /* full: drop the oldest */
                e->ring_read = (e->ring_read + 1) % e->ring_frames;
                e->ring_fill--;
                stat_add(S_DROPPED_FRAMES, 1);
            }
            float *dst = e->ring + (size_t)e->ring_write * e->cap.channels;
            for (int c = 0; c < e->cap.channels; c++) dst[c] = to_float(p + c * e->cap.subslot, e->cap.subslot);
            p += frame_bytes;
            e->ring_write = (e->ring_write + 1) % e->ring_frames;
            e->ring_fill++;
        }
        stat_add(S_IN_PACKETS, 1);
    }
    if (libusb_submit_transfer(t) < 0) atomic_fetch_sub(&e->active, 1);
}

static void LIBUSB_CALL feedback_done(struct libusb_transfer *t) {
    struct engine *e = t->user_data;
    if (t->status == LIBUSB_TRANSFER_CANCELLED || t->status == LIBUSB_TRANSFER_NO_DEVICE ||
        atomic_load(&e->stop)) {
        atomic_fetch_sub(&e->active, 1);
        return;
    }
    struct libusb_iso_packet_descriptor *d = &t->iso_packet_desc[0];
    if (d->status == LIBUSB_TRANSFER_COMPLETED && d->actual_length >= 3) {
        const unsigned char *p = libusb_get_iso_packet_buffer_simple(t, 0);
        uint32_t v = p[0] | (p[1] << 8) | (p[2] << 16) | (d->actual_length >= 4 ? (uint32_t)p[3] << 24 : 0);
        uint32_t q16;
        if (d->actual_length >= 4) {
            q16 = v; /* 16.16 frames per microframe (high speed) */
        } else {
            q16 = v << 2; /* 10.14 frames per frame (full speed) */
        }
        /* per packet: the data endpoint may send every n-th microframe */
        if (e->speed >= LIBUSB_SPEED_HIGH && e->play.interval > 1) q16 <<= (e->play.interval - 1);
        uint32_t nominal = (uint32_t)nominal_q16(e, e->play.interval);
        /* ignore values far off the nominal rate (some devices send nonsense at start) */
        if (q16 > nominal / 2 && q16 < nominal * 2) {
            atomic_store(&e->frames_per_packet_q16, q16);
            stat_set(S_FEEDBACK, q16);
            stat_add(S_FEEDBACK_PACKETS, 1);
        }
    }
    if (libusb_submit_transfer(t) < 0) atomic_fetch_sub(&e->active, 1);
}

/* Android's performance hints (NDK, API 33), looked up at run time: older systems lack them. */
static void *(*hint_manager)(void);
static void *(*hint_create)(void *manager, const int32_t *tids, size_t count, int64_t target_ns);
static int (*hint_report)(void *session, int64_t actual_ns);
static void (*hint_close)(void *session);

static int hints_available(void) {
    static int looked;
    if (!looked) {
        looked = 1;
        void *lib = dlopen("libandroid.so", RTLD_NOW | RTLD_LOCAL);
        if (lib) {
            hint_manager = (void *(*)(void))dlsym(lib, "APerformanceHint_getManager");
            hint_create = (void *(*)(void *, const int32_t *, size_t, int64_t))dlsym(
                lib, "APerformanceHint_createSession");
            hint_report = (int (*)(void *, int64_t))dlsym(lib, "APerformanceHint_reportActualWorkDuration");
            hint_close = (void (*)(void *))dlsym(lib, "APerformanceHint_closeSession");
        }
    }
    return hint_manager && hint_create && hint_report && hint_close;
}

static int64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000000000 + ts.tv_nsec;
}

/* The cores of all but the slowest cluster, by their highest clock; 0 when all are alike. */
static uint64_t fast_cores(void) {
    long freq[64];
    long top = 0, low = 0;
    for (int c = 0; c < 64; c++) {
        char path[96];
        snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpufreq/cpuinfo_max_freq", c);
        freq[c] = 0;
        FILE *f = fopen(path, "r");
        if (!f) continue;
        if (fscanf(f, "%ld", &freq[c]) != 1) freq[c] = 0;
        fclose(f);
        if (freq[c] <= 0) continue;
        if (freq[c] > top) top = freq[c];
        if (low == 0 || freq[c] < low) low = freq[c];
    }
    if (top == 0 || top == low) return 0;
    uint64_t mask = 0;
    for (int c = 0; c < 64; c++) {
        if (freq[c] > low) mask |= (uint64_t)1 << c;
    }
    return mask;
}

/* Holds the calling thread to the fast cores; the mask, or 0 if it is not held. */
uint64_t ua_hold_to_fast_cores(void) {
    uint64_t mask = fast_cores();
    if (mask) {
        cpu_set_t set;
        CPU_ZERO(&set);
        for (int c = 0; c < 64; c++) {
            if (mask & ((uint64_t)1 << c)) CPU_SET(c, &set);
        }
        if (sched_setaffinity(0, sizeof set, &set) != 0) mask = 0;
    }
    return mask;
}

static void hold_to_fast_cores(void) {
    stat_set(S_CPU_MASK, (int64_t)ua_hold_to_fast_cores());
}

/* A hint session for this thread: one playback transfer's worth of audio per cycle. */
static void start_hint(struct engine *e) {
    stat_set(S_HINT, 0);
    if (!hints_available()) return;
    void *manager = hint_manager();
    if (!manager) return;
    int32_t tid = (int32_t)syscall(SYS_gettid);
    int64_t interval_ns = e->speed >= LIBUSB_SPEED_HIGH ? 125000 : 1000000;
    e->hint = hint_create(manager, &tid, 1, interval_ns * e->packets);
    stat_set(S_HINT, e->hint ? 1 : 0);
}

/* Fills a playback transfer: frames per packet from the feedback, input from the ring. */
static void fill_playback(struct engine *e, struct libusb_transfer *t) {
    int out_ch = e->play.channels;
    int in_ch = e->have_capture ? e->cap.channels : 0;
    int frame_bytes = out_ch * e->play.subslot;
    int counts[MAX_PACKETS];
    int total = 0;
    uint32_t q16 = atomic_load(&e->frames_per_packet_q16);
    int max_frames = e->play.max_packet / frame_bytes;
    for (int i = 0; i < t->num_iso_packets; i++) {
        e->phase_q16 += q16;
        int n = (int)(e->phase_q16 >> 16);
        e->phase_q16 &= 0xffff;
        if (n > max_frames) n = max_frames;
        counts[i] = n;
        total += n;
    }
    /* Keep the input ring near its target. Capture completions come in bursts (above all while
     * a playback transfer is being processed, e.g. through effects), so a full ring for a moment
     * is normal: only what stayed over the target through a whole window (a quarter second)
     * is dropped, the slow drift between the two clocks. Far too much (10 ms over) goes at
     * once. Dropping at every burst cut the signal again and again: heard as noise. */
    int xfade_frames = 0;
    if (in_ch) {
        int spare = e->ring_fill - total;
        int far = e->target + e->rate / 100;
        int drop = 0;
        if (spare > far) {
            drop = spare - e->target;
        } else {
            if (spare < e->min_spare) e->min_spare = spare;
            e->window_frames += total;
            if (e->window_frames >= e->rate / 4) {
                if (e->min_spare > e->target) drop = e->min_spare - e->target;
                e->min_spare = INT_MAX;
                e->window_frames = 0;
            }
        }
        if (drop > 0) {
            /* keep where the input would have gone on, to fade from it into the new place */
            xfade_frames = e->ring_fill < XFADE_FRAMES ? e->ring_fill : XFADE_FRAMES;
            for (int f = 0; f < xfade_frames; f++) {
                memcpy(e->xfade + (size_t)f * in_ch, e->ring + (size_t)((e->ring_read + f) % e->ring_frames) * in_ch,
                       sizeof(float) * in_ch);
            }
            e->ring_read = (e->ring_read + drop) % e->ring_frames;
            e->ring_fill -= drop;
            stat_add(S_DROPPED_FRAMES, drop);
            if (e->min_spare != INT_MAX) e->min_spare -= drop;
        }
    }
    float *in = e->in_block;
    if (in_ch) {
        int got = total < e->ring_fill ? total : e->ring_fill;
        for (int f = 0; f < got; f++) {
            memcpy(in + (size_t)f * in_ch, e->ring + (size_t)e->ring_read * in_ch, sizeof(float) * in_ch);
            e->ring_read = (e->ring_read + 1) % e->ring_frames;
        }
        e->ring_fill -= got;
        /* after a drop: from the old place to the new one, instead of a jump (a click) */
        int n = xfade_frames < got ? xfade_frames : got;
        for (int f = 0; f < n; f++) {
            float w = (float)(f + 1) / (float)(n + 1);
            for (int c = 0; c < in_ch; c++) {
                size_t i = (size_t)f * in_ch + c;
                in[i] = e->xfade[i] * (1.0f - w) + in[i] * w;
            }
        }
        if (got < total) {
            memset(in + (size_t)got * in_ch, 0, sizeof(float) * in_ch * (total - got));
            stat_add(S_UNDERRUN_FRAMES, total - got);
        }
    }
    float *out = e->out_block;
    if (e->process) {
        e->process(e->user, in, in_ch, out, out_ch, total);
    } else {
        for (int f = 0; f < total; f++) {
            float v = 0.0f;
            if (in_ch) {
                if (e->monitor_input >= 0 && e->monitor_input < in_ch) {
                    v = in[(size_t)f * in_ch + e->monitor_input];
                } else {
                    for (int c = 0; c < in_ch; c++) v += in[(size_t)f * in_ch + c];
                }
            }
            for (int c = 0; c < out_ch; c++) out[(size_t)f * out_ch + c] = v * e->gain;
        }
    }
    unsigned char *p = t->buffer;
    int frame = 0;
    for (int i = 0; i < t->num_iso_packets; i++) {
        t->iso_packet_desc[i].length = counts[i] * frame_bytes;
        for (int f = 0; f < counts[i]; f++, frame++) {
            for (int c = 0; c < out_ch; c++) {
                from_float(p, e->play.subslot, out[(size_t)frame * out_ch + c]);
                p += e->play.subslot;
            }
        }
    }
    t->length = (int)(p - t->buffer);
    /* rough latency: the playback transfers in flight and the input ring */
    stat_set(S_RING_FILL, e->ring_fill);
    stat_set(S_LATENCY_US, (int64_t)((e->ntransfers * (double)total + e->ring_fill) * 1e6 / e->rate));
}

static void LIBUSB_CALL playback_done(struct libusb_transfer *t) {
    struct engine *e = t->user_data;
    int64_t started = now_ns();
    if (t->status == LIBUSB_TRANSFER_CANCELLED || t->status == LIBUSB_TRANSFER_NO_DEVICE ||
        atomic_load(&e->stop)) {
        atomic_fetch_sub(&e->active, 1);
        return;
    }
    for (int i = 0; i < t->num_iso_packets; i++) {
        if (t->iso_packet_desc[i].status != LIBUSB_TRANSFER_COMPLETED) stat_add(S_PACKET_ERRORS, 1);
    }
    stat_add(S_OUT_PACKETS, t->num_iso_packets);
    /* Handled later than all queued transfers last: the queue ran empty and the bus sent no
       playback packets for a while (no error is reported for that; heard as a click). */
    int64_t now = now_ns();
    int64_t transfer_ns = (int64_t)e->packets * packet_every(e, e->play.interval) *
                          (e->speed >= LIBUSB_SPEED_HIGH ? 125000 : 1000000);
    if (e->last_play_ns && now - e->last_play_ns > transfer_ns * e->ntransfers) stat_add(S_LATE, 1);
    e->last_play_ns = now;
    fill_playback(e, t);
    if (libusb_submit_transfer(t) < 0) atomic_fetch_sub(&e->active, 1);
    stat_set(S_CPU, sched_getcpu());
    if (e->hint) hint_report(e->hint, now_ns() - started);
}

/* The scheduling policy without SCHED_RESET_ON_FORK, which Android sets on the real-time
 * threads it hands out (0x40000001: SCHED_FIFO with that flag). */
#ifndef SCHED_RESET_ON_FORK
#define SCHED_RESET_ON_FORK 0x40000000
#endif
static int realtime_policy(int policy) {
    policy &= ~SCHED_RESET_ON_FORK;
    return policy == SCHED_FIFO || policy == SCHED_RR;
}

static void event_loop(struct engine *e) {
    /* THREAD_PRIORITY_URGENT_AUDIO, as Android allows apps for audio threads */
    setpriority(PRIO_PROCESS, (id_t)syscall(SYS_gettid), -19);
    stat_set(S_REALTIME, realtime_policy(sched_getscheduler(0)));
    hold_to_fast_cores();
    start_hint(e);
    while (!atomic_load(&e->stop) || atomic_load(&e->active) > 0) {
        struct timeval tv = {0, 100000};
        int r = libusb_handle_events_timeout_completed(e->ctx, &tv, NULL);
        if (r < 0 && r != LIBUSB_ERROR_INTERRUPTED) break;
        if (atomic_load(&e->stop)) {
            /* cancel once; completions then count `active` down */
            if (!e->cancelled) {
                e->cancelled = 1;
                for (int i = 0; i < e->ntransfers; i++) {
                    if (e->cap_tx[i]) libusb_cancel_transfer(e->cap_tx[i]);
                    if (e->play_tx[i]) libusb_cancel_transfer(e->play_tx[i]);
                }
                for (int i = 0; i < 2; i++) if (e->fb_tx[i]) libusb_cancel_transfer(e->fb_tx[i]);
            }
        }
    }
    if (e->hint) {
        hint_close(e->hint);
        e->hint = NULL;
    }
    stat_set(S_HINT, 0);
    pthread_mutex_lock(&e->lock);
    e->loop_done = 1;
    pthread_cond_broadcast(&e->changed);
    pthread_mutex_unlock(&e->lock);
}

static void *event_thread(void *arg) {
    event_loop(arg);
    return NULL;
}

/* ---------- a real-time thread, borrowed from AAudio ---------- */

enum rt_reason {
    RT_NOT_TRIED,
    RT_NO_AAUDIO,     /* libaaudio.so or a function missing */
    RT_OPEN_FAILED,   /* no stream could be opened or started */
    RT_NO_CALLBACK,   /* opened, but no callback within half a second */
    RT_NOT_REALTIME,  /* callbacks came without real-time priority */
    RT_TAKEN,         /* the loop runs on the callback thread */
};

/* AAudio (NDK, API 26), looked up at run time. */
typedef int32_t (*aa_callback_fn)(void *stream, void *user, void *data, int32_t frames);
static int (*aa_create_builder)(void **builder);
static void (*aa_set_performance)(void *builder, int32_t mode);
static void (*aa_set_format)(void *builder, int32_t format);
static void (*aa_set_channels)(void *builder, int32_t count);
static void (*aa_set_callback)(void *builder, aa_callback_fn callback, void *user);
static int (*aa_open)(void *builder, void **stream);
static int (*aa_delete_builder)(void *builder);
static int (*aa_start)(void *stream);
static int (*aa_stop)(void *stream);
static int (*aa_close)(void *stream);
static void (*aa_set_sharing)(void *builder, int32_t mode);
static int32_t (*aa_get_performance)(void *stream);
static int32_t (*aa_get_sharing)(void *stream);

static int aaudio_available(void) {
    static int looked;
    if (!looked) {
        looked = 1;
        void *lib = dlopen("libaaudio.so", RTLD_NOW | RTLD_LOCAL);
        if (lib) {
            aa_create_builder = (int (*)(void **))dlsym(lib, "AAudio_createStreamBuilder");
            aa_set_performance = (void (*)(void *, int32_t))dlsym(lib, "AAudioStreamBuilder_setPerformanceMode");
            aa_set_format = (void (*)(void *, int32_t))dlsym(lib, "AAudioStreamBuilder_setFormat");
            aa_set_channels = (void (*)(void *, int32_t))dlsym(lib, "AAudioStreamBuilder_setChannelCount");
            aa_set_callback = (void (*)(void *, aa_callback_fn, void *))dlsym(lib, "AAudioStreamBuilder_setDataCallback");
            aa_open = (int (*)(void *, void **))dlsym(lib, "AAudioStreamBuilder_openStream");
            aa_delete_builder = (int (*)(void *))dlsym(lib, "AAudioStreamBuilder_delete");
            aa_start = (int (*)(void *))dlsym(lib, "AAudioStream_requestStart");
            aa_stop = (int (*)(void *))dlsym(lib, "AAudioStream_requestStop");
            aa_close = (int (*)(void *))dlsym(lib, "AAudioStream_close");
            aa_set_sharing = (void (*)(void *, int32_t))dlsym(lib, "AAudioStreamBuilder_setSharingMode");
            aa_get_performance = (int32_t (*)(void *))dlsym(lib, "AAudioStream_getPerformanceMode");
            aa_get_sharing = (int32_t (*)(void *))dlsym(lib, "AAudioStream_getSharingMode");
        }
    }
    return aa_create_builder && aa_set_performance && aa_set_format && aa_set_channels && aa_set_callback &&
           aa_open && aa_delete_builder && aa_start && aa_stop && aa_close;
}

static void decide(struct engine *e, int mode) {
    pthread_mutex_lock(&e->lock);
    int expected = 0;
    atomic_compare_exchange_strong(&e->mode, &expected, mode);
    pthread_cond_broadcast(&e->changed);
    pthread_mutex_unlock(&e->lock);
}

/* The first callback with real-time priority keeps the thread and runs the loop in it until the
 * driver stops; the stream only ever gets silence. Without real-time priority it gives up. */
static int32_t aaudio_callback(void *stream, void *user, void *data, int32_t frames) {
    (void)stream;
    struct engine *e = user;
    memset(data, 0, sizeof(float) * (size_t)(frames > 0 ? frames : 0));
    int policy = sched_getscheduler(0);
    int realtime = realtime_policy(policy);
    int expected = 0;
    stat_set(S_RT_POLICY, policy & ~SCHED_RESET_ON_FORK);
    if (!realtime) {
        /* give the stream up; start_loop tries the next or its own thread */
        pthread_mutex_lock(&e->lock);
        e->callback_seen = 1;
        pthread_cond_broadcast(&e->changed);
        pthread_mutex_unlock(&e->lock);
        return 1; /* AAUDIO_CALLBACK_RESULT_STOP */
    }
    pthread_mutex_lock(&e->lock);
    int taken = atomic_compare_exchange_strong(&e->mode, &expected, 1);
    pthread_cond_broadcast(&e->changed);
    pthread_mutex_unlock(&e->lock);
    if (taken) event_loop(e);
    return 1; /* AAUDIO_CALLBACK_RESULT_STOP */
}

static void close_aaudio(struct engine *e) {
    if (!e->aaudio) return;
    aa_stop(e->aaudio);
    aa_close(e->aaudio);
    e->aaudio = NULL;
}

/* Starts the loop: on AAudio's callback thread when it comes with real-time priority within
 * half a second, otherwise on a thread of its own. Returns 0 or UA_ERR_MEMORY. */
/* Opens and starts a silent low-latency AAudio stream (`sharing`: 0 exclusive, 1 shared) and
 * waits up to half a second for its callback. Returns the reason as `enum rt_reason`. */
static int try_aaudio(struct engine *e, int sharing) {
    void *builder = NULL;
    if (aa_create_builder(&builder) != 0 || !builder) return RT_OPEN_FAILED;
    aa_set_performance(builder, 12); /* AAUDIO_PERFORMANCE_MODE_LOW_LATENCY */
    if (aa_set_sharing) aa_set_sharing(builder, sharing);
    aa_set_format(builder, 2); /* AAUDIO_FORMAT_PCM_FLOAT */
    aa_set_channels(builder, 1);
    aa_set_callback(builder, aaudio_callback, e);
    if (aa_open(builder, &e->aaudio) != 0) e->aaudio = NULL;
    aa_delete_builder(builder);
    if (!e->aaudio) return RT_OPEN_FAILED;
    stat_set(S_RT_PERFORMANCE, aa_get_performance ? aa_get_performance(e->aaudio) : -1);
    stat_set(S_RT_SHARING, aa_get_sharing ? aa_get_sharing(e->aaudio) : -1);
    pthread_mutex_lock(&e->lock);
    e->callback_seen = 0;
    pthread_mutex_unlock(&e->lock);
    if (aa_start(e->aaudio) != 0) {
        close_aaudio(e);
        return RT_OPEN_FAILED;
    }
    struct timespec until;
    clock_gettime(CLOCK_REALTIME, &until);
    until.tv_nsec += 500000000;
    if (until.tv_nsec >= 1000000000) { until.tv_sec++; until.tv_nsec -= 1000000000; }
    pthread_mutex_lock(&e->lock);
    while (atomic_load(&e->mode) == 0 && !e->callback_seen) {
        if (pthread_cond_timedwait(&e->changed, &e->lock, &until) != 0) break;
    }
    int seen = e->callback_seen;
    pthread_mutex_unlock(&e->lock);
    if (atomic_load(&e->mode) == 1) return RT_TAKEN;
    return seen ? RT_NOT_REALTIME : RT_NO_CALLBACK;
}

/* Starts the loop: on AAudio's callback thread when one comes with real-time priority (an
 * exclusive stream first, then a shared one), otherwise on a thread of its own. Returns 0 or
 * UA_ERR_MEMORY. */
static int start_loop(struct engine *e) {
    stat_set(S_RT_PERFORMANCE, -1);
    stat_set(S_RT_SHARING, -1);
    stat_set(S_RT_POLICY, -1);
    int reason = RT_NO_AAUDIO;
    if (aaudio_available()) {
        for (int sharing = 0; sharing <= 1; sharing++) {
            int r = try_aaudio(e, sharing);
            /* keep the most telling reason: a callback without real time beats none at all */
            if (r > reason || reason == RT_NO_AAUDIO) reason = r;
            if (r == RT_TAKEN) break;
            /* a callback may still take the loop while closing: decide first */
            decide(e, 2);
            if (atomic_load(&e->mode) == 1) {
                reason = RT_TAKEN;
                break;
            }
            close_aaudio(e);
            atomic_store(&e->mode, 0);
        }
    }
    stat_set(S_RT_REASON, reason);
    decide(e, 2); /* no effect if a callback took the loop */
    if (atomic_load(&e->mode) == 1) return 0;
    close_aaudio(e);
    if (pthread_create(&e->thread, NULL, event_thread, e) != 0) return UA_ERR_MEMORY;
    return 0;
}

static void free_engine(struct engine *e) {
    for (int i = 0; i < MAX_TRANSFERS; i++) {
        if (e->cap_tx[i]) { free(e->cap_tx[i]->buffer); libusb_free_transfer(e->cap_tx[i]); }
        if (e->play_tx[i]) { free(e->play_tx[i]->buffer); libusb_free_transfer(e->play_tx[i]); }
    }
    for (int i = 0; i < 2; i++) {
        if (e->fb_tx[i]) { free(e->fb_tx[i]->buffer); libusb_free_transfer(e->fb_tx[i]); }
    }
    if (e->handle) {
        if (e->have_capture && e->cap.interface) libusb_set_interface_alt_setting(e->handle, e->cap.interface, 0);
        if (e->play.interface) libusb_set_interface_alt_setting(e->handle, e->play.interface, 0);
        libusb_close(e->handle);
    }
    if (e->ctx) libusb_exit(e->ctx);
    free(e->ring);
    free(e->in_block);
    free(e->xfade);
    free(e->out_block);
    pthread_cond_destroy(&e->changed);
    pthread_mutex_destroy(&e->lock);
    free(e);
}

static struct libusb_transfer *make_iso(struct engine *e, int endpoint, int packets, int packet_size,
                                        libusb_transfer_cb_fn cb) {
    struct libusb_transfer *t = libusb_alloc_transfer(packets);
    if (!t) return NULL;
    unsigned char *buffer = calloc((size_t)packets, (size_t)packet_size);
    if (!buffer) { libusb_free_transfer(t); return NULL; }
    libusb_fill_iso_transfer(t, e->handle, (unsigned char)endpoint, buffer, packets * packet_size,
                             packets, cb, e, 0);
    libusb_set_iso_packet_lengths(t, (unsigned int)packet_size);
    return t;
}

/*
 * Starts streaming on the USB device behind `fd` (opened by Android's UsbManager, its audio
 * interfaces claimed). `packets`: isochronous packets per transfer (8 = 1 ms at high speed),
 * `transfers`: transfers in flight per direction, `target`: frames kept in the input ring.
 * `process` may be null: then input `monitor_input` (-1: all summed) goes to every output at
 * `gain`. Writes a short description into `info`. Returns 0 or a negative error.
 */
int ua_start(int fd, int rate, int packets, int transfers, int target, ua_process_fn process,
             void *user, int monitor_input, float gain, char *info, int info_len) {
    pthread_mutex_lock(&running_lock);
    if (running) { pthread_mutex_unlock(&running_lock); return UA_ERR_RUNNING; }
    struct engine *e = calloc(1, sizeof *e);
    if (!e) { pthread_mutex_unlock(&running_lock); return UA_ERR_MEMORY; }
    pthread_mutex_init(&e->lock, NULL);
    pthread_cond_init(&e->changed, NULL);
    int r;
    e->rate = rate > 0 ? rate : 48000;
    e->packets = packets < 1 ? 8 : packets > MAX_PACKETS ? MAX_PACKETS : packets;
    e->ntransfers = transfers < 2 ? 2 : transfers > MAX_TRANSFERS ? MAX_TRANSFERS : transfers;
    e->target = target < 0 ? 0 : target;
    e->min_spare = INT_MAX;
    e->window_frames = 0;
    e->process = process;
    e->user = user;
    e->monitor_input = monitor_input;
    e->gain = gain;

    libusb_set_option(NULL, LIBUSB_OPTION_NO_DEVICE_DISCOVERY);
    if ((r = libusb_init_context(&e->ctx, NULL, 0)) < 0) goto fail;
    if ((r = libusb_wrap_sys_device(e->ctx, (intptr_t)fd, &e->handle)) < 0) goto fail;
    e->speed = libusb_get_device_speed(libusb_get_device(e->handle));
    if ((r = find_streams(e)) < 0) goto fail;

    /* claim (Android claimed them already on this fd: then this is a no-op) */
    if (e->ac_interface >= 0) libusb_claim_interface(e->handle, e->ac_interface);
    if ((r = libusb_claim_interface(e->handle, e->play.interface)) < 0) goto fail;
    if (e->have_capture && (r = libusb_claim_interface(e->handle, e->cap.interface)) < 0) goto fail;
    libusb_set_interface_alt_setting(e->handle, e->play.interface, 0);
    if (e->have_capture) libusb_set_interface_alt_setting(e->handle, e->cap.interface, 0);
    set_rate(e);
    if ((r = libusb_set_interface_alt_setting(e->handle, e->play.interface, e->play.alt)) < 0) goto fail;
    if (e->have_capture &&
        (r = libusb_set_interface_alt_setting(e->handle, e->cap.interface, e->cap.alt)) < 0) goto fail;
    set_rate(e); /* some devices only take the rate once the interface streams */

    e->ring_frames = RING_FRAMES;
    int in_ch = e->have_capture ? e->cap.channels : 1;
    e->ring = calloc((size_t)RING_FRAMES * in_ch, sizeof(float));
    e->in_block = calloc((size_t)MAX_PACKETS * 64 * in_ch, sizeof(float));
    e->xfade = calloc((size_t)XFADE_FRAMES * (in_ch > 0 ? in_ch : 1), sizeof(float));
    e->out_block = calloc((size_t)MAX_PACKETS * 64 * e->play.channels, sizeof(float));
    if (!e->ring || !e->in_block || !e->out_block || !e->xfade) { r = UA_ERR_MEMORY; goto fail; }
    atomic_store(&e->frames_per_packet_q16, (unsigned)nominal_q16(e, e->play.interval));

    for (int i = 0; i < e->ntransfers; i++) {
        e->play_tx[i] = make_iso(e, e->play.endpoint, e->packets, e->play.max_packet, playback_done);
        if (!e->play_tx[i]) { r = UA_ERR_MEMORY; goto fail; }
        if (e->have_capture) {
            e->cap_tx[i] = make_iso(e, e->cap.endpoint, e->packets, e->cap.max_packet, capture_done);
            if (!e->cap_tx[i]) { r = UA_ERR_MEMORY; goto fail; }
        }
    }
    if (e->play.feedback_ep) {
        for (int i = 0; i < 2; i++) {
            e->fb_tx[i] = make_iso(e, e->play.feedback_ep, 1, e->play.feedback_size > 0 ? e->play.feedback_size : 4,
                                   feedback_done);
            if (!e->fb_tx[i]) { r = UA_ERR_MEMORY; goto fail; }
        }
    }

    for (int i = 0; i < S_STAT_COUNT; i++) stat_set(i, 0);
    stat_set(S_RATE, e->rate);
    stat_set(S_IN_CHANNELS, e->have_capture ? e->cap.channels : 0);
    stat_set(S_OUT_CHANNELS, e->play.channels);
    stat_set(S_IN_BITS, e->have_capture ? e->cap.bits : 0);
    stat_set(S_OUT_BITS, e->play.bits);
    stat_set(S_SPEED, e->speed);
    stat_set(S_PACKETS_PER_TRANSFER, e->packets);
    stat_set(S_TRANSFERS, e->ntransfers);

    /* start: feedback, capture, then playback filled with silence/what is there */
    for (int i = 0; i < 2; i++) {
        if (e->fb_tx[i] && libusb_submit_transfer(e->fb_tx[i]) == 0) atomic_fetch_add(&e->active, 1);
    }
    for (int i = 0; i < e->ntransfers; i++) {
        if (e->cap_tx[i] && libusb_submit_transfer(e->cap_tx[i]) == 0) atomic_fetch_add(&e->active, 1);
    }
    for (int i = 0; i < e->ntransfers; i++) {
        fill_playback(e, e->play_tx[i]);
        if ((r = libusb_submit_transfer(e->play_tx[i])) < 0) goto fail_running;
        atomic_fetch_add(&e->active, 1);
    }
    if ((r = start_loop(e)) != 0) goto fail_running;
    stat_set(S_RUNNING, 1);
    if (info && info_len > 0) {
        snprintf(info, (size_t)info_len,
                 "%s speed, %d Hz, out %d ch %d bit (if %d alt %d ep 0x%02x%s), in %d ch %d bit, clock %d",
                 e->speed >= LIBUSB_SPEED_HIGH ? "high" : "full", e->rate, e->play.channels, e->play.bits,
                 e->play.interface, e->play.alt, e->play.endpoint, e->play.feedback_ep ? ", feedback" : "",
                 e->have_capture ? e->cap.channels : 0, e->have_capture ? e->cap.bits : 0, e->clock_id);
    }
    running = e;
    pthread_mutex_unlock(&running_lock);
    return 0;

fail_running:
    /* transfers were submitted: cancel and drain them on this thread */
    atomic_store(&e->stop, 1);
    event_thread(e);
fail:
    free_engine(e);
    pthread_mutex_unlock(&running_lock);
    return r;
}

/* Stops streaming and gives the interfaces back to their alternate setting 0. */
void ua_stop(void) {
    pthread_mutex_lock(&running_lock);
    struct engine *e = running;
    running = NULL;
    pthread_mutex_unlock(&running_lock);
    if (!e) return;
    atomic_store(&e->stop, 1);
    if (atomic_load(&e->mode) == 1) {
        /* the loop runs on AAudio's callback thread: wait for it, then close the stream */
        pthread_mutex_lock(&e->lock);
        while (!e->loop_done) pthread_cond_wait(&e->changed, &e->lock);
        pthread_mutex_unlock(&e->lock);
        close_aaudio(e);
    } else {
        pthread_join(e->thread, NULL);
    }
    free_engine(e);
    stat_set(S_RUNNING, 0);
}

void ua_status(int64_t *values, int count) {
    for (int i = 0; i < count && i < S_STAT_COUNT; i++) values[i] = atomic_load(&stats[i]);
}

const char *ua_error_text(int code) {
    switch (code) {
        case UA_ERR_NO_STREAMING: return "no audio streaming interface";
        case UA_ERR_NO_PLAYBACK: return "no usable playback interface (PCM 16/24/32 bit)";
        case UA_ERR_FORMAT: return "unsupported format";
        case UA_ERR_RUNNING: return "already running";
        case UA_ERR_MEMORY: return "out of memory";
        default: return libusb_strerror(code);
    }
}
