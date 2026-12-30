// WebAssembly platform layer for DoomGeneric. GPL-2.0-or-later.
// No host filesystem, network, subprocesses or clocks. One instance per game.
#include <stdio.h>
#include <string.h>
#include "doomgeneric.h"
#include "doomstat.h"
#include "g_game.h"
#include "m_controls.h"

static unsigned char *wad;
static unsigned wad_size;
static unsigned now = 1;
static unsigned short events[128];
static unsigned head, tail;

void DG_Init(void) {}
void DG_DrawFrame(void) {}
void DG_SetWindowTitle(const char *title) {}
void DG_SleepMs(uint32_t n) { now += n; }
uint32_t DG_GetTicksMs(void) { return now; }

void key(int code, int down) {
    unsigned next = (head + 1) % 128;
    if (next == tail) return;
    events[head] = (code & 255) | (down ? 256 : 0);
    head = next;
}

int DG_GetKey(int *down, unsigned char *code) {
    if (head == tail) return 0;
    *code = events[tail] & 255;
    *down = events[tail] >> 8;
    tail = (tail + 1) % 128;
    return 1;
}

// Slots used by the engine's standard save/load menus. The worker persists
// only completed saves and keys them by the hash of the loaded IWAD.
#define LIMIT (1024 * 1024)
static unsigned char temp[LIMIT], slots[6][LIMIT];
static unsigned lengths[6], written;
static FILE *writer;
__attribute__((import_module("game"), import_name("save")))
extern void notify_save(int slot, const unsigned char *data, unsigned length);

unsigned char *slot_buffer(int i, unsigned n) {
    if ((unsigned)i >= 6 || n > LIMIT) return NULL;
    lengths[i] = n;
    return slots[i];
}

static int slot_of(const char *name) {
    size_t n = strlen(name);
    if (n < 5 || strcmp(name + n - 4, ".dsg")) return -1;
    char c = name[n - 5];
    return c >= '0' && c <= '5' ? c - '0' : -1;
}

FILE *game_open(const char *name, const char *mode) {
    if (!strcmp(name, "doom.wad") || !strcmp(name, "doom2.wad"))
        return *mode == 'r' ? fmemopen(wad, wad_size, "rb") : NULL;
    if (*mode == 'w' && strstr(name, "temp.dsg"))
        return writer = fmemopen(temp, sizeof temp, "wb");
    int i = slot_of(name);
    return *mode == 'r' && i >= 0 && lengths[i] ? fmemopen(slots[i], lengths[i], "rb") : NULL;
}

int game_close(FILE *file) {
    if (file == writer) {
        written = ftell(file);
        writer = NULL;
    }
    return fclose(file);
}

int game_rename(const char *from, const char *to) {
    int i = slot_of(to);
    if (i < 0 || !strstr(from, "temp.dsg") || !written || written >= LIMIT) return -1;
    memcpy(slot_buffer(i, written), temp, written);
    notify_save(i, slots[i], written);
    return 0;
}

unsigned char *allocate(unsigned size) {
    wad_size = size;
    return wad = malloc(size);
}

void start(int sequel) {
    static char *args[] = { "tyran", "-iwad", "doom.wad", "-warp", "1", "1", "-nomusic", "-nogui", NULL };
    if (sequel) args[2] = "doom2.wad";
    doomgeneric_Create(8, args);
    mousebprevweapon = 3;
    mousebnextweapon = 4;
}

// Sample the mouse once per tick. Doom uses relative X for angleturn and
// relative Y for walking, so keep Y at zero. Wheel buttons are pulses:
// release them immediately so consecutive notches each select an owned weapon.
static void mouse_input(int dx, int wheel, int fire) {
    static int held;
    if (menuactive || paused || gamestate != GS_LEVEL) dx = wheel = fire = 0;
    if (!dx && !wheel && !fire && !held) return;
    event_t motion = { ev_mouse, fire ? 1 : 0, dx, 0, 0 };
    if (wheel) {
        event_t scroll = motion;
        scroll.data1 |= 1 << (wheel < 0 ? mousebprevweapon : mousebnextweapon);
        G_Responder(&scroll);
    }
    G_Responder(&motion);
    held = fire;
}

pixel_t *frame(int dx, int wheel, int fire) {
    now += 28;
    mouse_input(dx, wheel, fire);
    doomgeneric_Tick();
    return DG_ScreenBuffer;
}
