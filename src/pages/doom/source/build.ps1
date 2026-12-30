# Rebuild from the bundled unmodified C sources with Zig 0.13.0 on Windows.
param([string]$Zig = 'zig')
$ErrorActionPreference = 'Stop'
$Zig = (Get-Command $Zig -CommandType Application -ErrorAction Stop).Source
Add-Type -AssemblyName System.IO.Compression.FileSystem
$build = Join-Path ([IO.Path]::GetTempPath()) ("tyran-doom-" + [guid]::NewGuid())
[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $PSScriptRoot 'doomgeneric-e257a0952706.zip'), $build)
$sources = ((Select-String -LiteralPath "$build/Makefile" -Pattern '^SRC_DOOM = ').Line -replace '^SRC_DOOM = ','').Split(' ') |
    Where-Object { $_ -match '^[a-z0-9_]+\.o$' -and $_ -ne 'doomgeneric_xlib.o' } |
    ForEach-Object { $_ -replace '\.o$', '.c' }
Copy-Item -LiteralPath "$PSScriptRoot/tyran.c" -Destination $build
Push-Location -LiteralPath $build
try {
    # Keep the port independent of the host filesystem and window system.
    foreach ($name in $sources) {
        $s = [IO.File]::ReadAllText("$build/$name")
        $s = $s -replace '\bfopen\s*\(', 'game_open(' -replace '\bfclose\s*\(', 'game_close(' -replace '\brename\s*\(', 'game_rename('
        if ($name -eq 'i_system.c') {
            $s = $s -replace '\bsystem\(', 'no_shell(' -replace 'void I_Quit\s*\(void\)\s*\{', 'void I_Quit(void) { exit(0);'
        }
        if ($name -eq 's_sound.c') {
            $s = $s -replace '(void S_ChangeMusic\(int musicnum, int looping\)\s*\{)', '$1 return;'
            $s = $s.Replace('channels[cnum].handle = I_StartSound', 'effect((sfx->link ? sfx->link : sfx)->name, volume, sep); channels[cnum].handle = I_StartSound')
        }
        if ($name -eq 'i_video.c') {
            $s = $s.Replace('s_Fb.blue.offset = 0;', 's_Fb.blue.offset = 16;').Replace('s_Fb.red.offset = 16;', 's_Fb.red.offset = 0;')
            $s = $s.Replace('pix = (c.r <<', 'pix = 0xff000000u | (c.r <<')
        }
        [IO.File]::WriteAllText("$build/$name", "/* Adapted for TyranWeb WASM, December 2026. See build.ps1. */`n" + $s)
    }
    @'
#include <stdio.h>
FILE *game_open(const char *, const char *);
int game_close(FILE *);
int game_rename(const char *, const char *);
static int no_shell(const char *cmd) { return -1; }
__attribute__((import_module("game"), import_name("effect"))) void effect(const char *, int, int);
'@ | Set-Content -LiteralPath platform.h -Encoding ascii
    $exports = 'start','allocate','key','frame','slot_buffer' | ForEach-Object { "-Wl,--export=$_" }
    & $Zig cc -target wasm32-wasi -mexec-model=reactor -O2 -fwrapv -fno-strict-aliasing -Wno-deprecated-non-prototype -D_DEFAULT_SOURCE -DDOOMGENERIC_RESX=320 -DDOOMGENERIC_RESY=200 -include platform.h '-Wl,-z,stack-size=1048576' '-Wl,--strip-all' @exports @sources tyran.c -o "$PSScriptRoot/../engine.wasm"
    if ($LASTEXITCODE) { throw "Zig failed in $build" }
} finally {
    Pop-Location
}
