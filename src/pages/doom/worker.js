// DoomGeneric host, GPL-2.0-or-later. Only the packaged module is executable.
// The IWAD is data, even when the user selects a different file.
'use strict';
let engine, database, gameId;
const samples = new Map();
const sent = new Set();
const decoder = new TextDecoder();
const view = () => new DataView(engine.memory.buffer);
const bytes = (p, n) => new Uint8Array(engine.memory.buffer, p, n);
const unavailable = () => 8; // WASI EBADF. No host files or directories.
const wasi = {
  fd_close: unavailable, fd_fdstat_get: unavailable, fd_seek: unavailable,
  fd_prestat_get: unavailable, fd_prestat_dir_name: unavailable,
  path_create_directory: unavailable, path_remove_directory: unavailable, path_unlink_file: unavailable,
  fd_write(fd, ptr, count, written) {
    if (fd !== 1 && fd !== 2) return unavailable();
    const mem = view();
    let size = 0;
    for (let i = 0; i < count; i++, ptr += 8) {
      const len = mem.getUint32(ptr + 4, true);
      if (fd === 2) console.warn(decoder.decode(bytes(mem.getUint32(ptr, true), Math.min(512, len))));
      size += len;
    }
    mem.setUint32(written, size, true);
    return 0;
  },
  proc_exit(code) {
    if (code) throw new Error('DoomGeneric exit ' + code);
    postMessage({ quit: true });
    close();
    throw new Error('Quit');
  },
  random_get(ptr, len) {
    crypto.getRandomValues(bytes(ptr, len));
    return 0;
  },
};

// Index PCM effects and the first map. Skip music and any other non-PCM lumps.
function inspect(wad) {
  const file = new DataView(wad);
  const name = (p, len) => decoder.decode(new Uint8Array(wad, p, len)).split('\0')[0].toUpperCase();
  const read = (p) => file.getUint32(p, true);
  if (wad.byteLength < 12 || name(0, 4) !== 'IWAD') throw new Error('IWAD');
  const count = read(4);
  let offset = read(8), first = false, sequel = false;
  if (count > 65535 || offset + 16 * count > wad.byteLength) throw new Error('Directory');
  for (let i = 0; i < count; i++, offset += 16) {
    const p = read(offset), len = read(offset + 4), id = name(offset + 8, 8);
    if (len && p + len > wad.byteLength) throw new Error('Lump');
    if (id === 'E1M1') first = true;
    if (id === 'MAP01') sequel = true;
    if (!id.startsWith('DS') || len < 9 || file.getUint16(p, true) !== 3) continue;
    const rate = file.getUint16(p + 2, true), n = read(p + 4);
    if (rate >= 8000 && rate <= 48000 && n > 0 && n <= Math.min(len - 8, 1024 * 1024)) {
      samples.set(id.slice(2), { p: p + 8, n, rate });
    }
  }
  if (!first && !sequel) throw new Error('Map');
  return sequel;
}

let base;
function effect(ptr, volume, pan) {
  const id = decoder.decode(bytes(ptr, 6)).split('\0')[0].toUpperCase();
  const sample = samples.get(id);
  if (!sample) return;
  const data = sent.has(id) ? null : bytes(base + sample.p, sample.n).slice();
  sent.add(id);
  postMessage({ id, volume, pan, data, rate: sample.rate }, data ? [data.buffer] : []);
}
function result(request) {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}
async function restore(wad) {
  gameId = new Uint8Array(await crypto.subtle.digest('SHA-256', wad));
  const request = indexedDB.open('doom', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('slots');
  database = await result(request);
  const slots = database.transaction('slots').objectStore('slots');
  await Promise.all(Array.from({ length: 6 }, async (_, i) => {
    const data = await result(slots.get([gameId, i]));
    if (!(data instanceof Uint8Array)) return;
    const p = engine.slot_buffer(i, data.length);
    if (p) bytes(p, data.length).set(data);
  }));
}
function save(i, p, len) {
  if (!database || i < 0 || i >= 6 || len < 1 || len > 1024 * 1024) return;
  try {
    const tx = database.transaction('slots', 'readwrite');
    tx.onabort = () => console.warn(tx.error);
    tx.objectStore('slots').put(bytes(p, len).slice(), [gameId, i]);
  } catch (err) {
    console.warn(err);
  }
}

async function start({ module, wad }) {
  const sequel = inspect(wad);
  const { instance } = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi, game: { save, effect } });
  engine = instance.exports;
  engine._initialize();
  base = engine.allocate(wad.byteLength);
  if (!base) throw new Error('IWAD allocation');
  bytes(base, wad.byteLength).set(new Uint8Array(wad));
  await restore(wad).catch(console.warn);
  engine.start(+sequel);
  // Finish the initial weapon raise before accepting the first click.
  for (let i = 0; i < 12; i++) engine.frame(0, 0, 0);
}
self.onmessage = async ({ data }) => {
  try {
    if (data.module) await start(data);
    if (data.key) return engine.key(data.key, +data.down);
    const ptr = engine.frame(data.dx || 0, data.wheel || 0, data.fire ? 1 : 0);
    const pixels = new Uint8ClampedArray(engine.memory.buffer, ptr, 320 * 200 * 4).slice();
    postMessage({ pixels }, [pixels.buffer]);
  } catch (err) {
    if (err.message !== 'Quit') postMessage({ error: err.message });
    close();
  }
};
