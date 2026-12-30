Freedoom Phase 1 for TyranWeb

This offline game runs inside a dedicated web worker. The packaged data is
Freedoom, a free game created by the Freedoom contributors. It contains no
commercial DOOM IWAD. The engine runs without music. Sound effects come from
the selected IWAD. Drop a compatible local IWAD up to 64 MiB on the game to
play it for this session. Reloading returns to Freedoom.

Move with WASD, turn with the arrow keys, use E, fire with Space, run with
Shift. Press Esc for the menu or Tab for the map. F2 saves and F3 loads.
F4 toggles sound effects and F8 toggles fullscreen.
Click in the game to capture the mouse and fire. Horizontal mouse motion turns
the player and the scroll wheel cycles owned weapons. Escape releases capture.
Saves use this page's IndexedDB, separated by IWAD. Clearing site storage
clears saved games. A private session cannot retain saves after it ends.

Engine and corresponding source

DoomGeneric by ozkl and contributors
https://github.com/ozkl/doomgeneric/tree/e257a09527062bfb986b6e5e0780839b6cbd5b71
GNU GPL version 2 or later. See ../GPL-2.0.txt and individual source headers.
No warranty is provided. The engine and its web port are separate from the
TyranWeb browser. The source for this port is included in this directory and
in the parent directory (game.js, worker.js, game.css, index.html).

doomgeneric-e257a0952706.zip contains unmodified upstream C files, headers
and Makefile. SHA-256 of that source archive
3c13d899ad4bdf6d9f99787d2dac96e8f9e7db34f5b7e8dcf4f5f5eaecf5a4b1

Changes by TyranWeb, December 2026. The included build.ps1 adapts a temporary
copy for RGBA output, memory-only I/O, no shell, no music and a PCM effect
callback. tyran.c supplies the clock, keyboard, relative mouse input, scroll
wheel, framebuffer and six save slots.
The worker provides no host filesystem, network or process access to WASM.

To rebuild engine.wasm on Windows extract src/pages/doom from resources/app.asar
or use the source tree. Use PowerShell 7 with Zig 0.13.0, available at
https://ziglang.org/download/0.13.0/zig-windows-x86_64-0.13.0.zip
SHA-256 of the compiler archive
d859994725ef9402381e557c60bb57497215682e355204d754ee3df75ee3c158
From the source directory run the following with zig.exe on PATH

    ./build.ps1

The script also accepts -Zig with an absolute path to zig.exe. It uses Zig's
WASI libc and compiler runtime, with sources and notices in that distribution.
The browser runs the included binary without installing a compiler.

Game data

Freedoom Phase 1, v0.13.0. See ../FREEDOOM-LICENSE.txt (BSD 3-Clause) and
../FREEDOOM-CREDITS.txt. Project https://github.com/freedoom/freedoom
Data mirror https://github.com/danborden1/doom-web/tree/e0ba81004e27e7d66141925dfebb091a558e2fe8
The bundled freedoom1.wad.gz omits D_* music, GENMIDI and DMXGUS. The remaining
lumps were repacked with updated offsets and gzip compression.
SHA-256 of the uncompressed game data
8b53333bba682f466cd3d991231714c619dbbd1e7c96f11a8edddf6c8b2e94ac
