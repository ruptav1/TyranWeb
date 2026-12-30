import { t, translateDom } from 'tyran://shared/i18n.js';
import { prepareGuide, lightKey } from './keys.js';

const $ = (id) => document.getElementById(id);
translateDom();
prepareGuide();
const screen = $('screen');
const ctx = screen.getContext('2d', { alpha: false });
const retry = $('retry');
const sounds = new Map();
let worker, audio, muted = false, running = false, ready = false, pending = false;
let timer, frame, next, generation = 0;

function enableAudio() {
  if (muted) return;
  audio ??= new AudioContext();
  if (audio.state === 'suspended') audio.resume().catch(console.warn);
}
function effect({ id, volume, pan, data, rate }) {
  if (data) sounds.set(id, { data, rate });
  if (muted || !running || !audio || !sounds.has(id)) return;
  const sample = sounds.get(id);
  if (!sample.buffer) {
    sample.buffer = audio.createBuffer(1, sample.data.length, sample.rate);
    const channel = sample.buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++) channel[i] = (sample.data[i] - 128) / 128;
    sample.data = null;
  }
  const source = audio.createBufferSource();
  source.buffer = sample.buffer;
  const gain = audio.createGain(), stereo = audio.createStereoPanner();
  gain.gain.value = Math.max(0, Math.min(0.6, volume / 220));
  stereo.pan.value = Math.max(-1, Math.min(1, (pan - 128) / 128));
  source.connect(gain).connect(stereo).connect(audio.destination);
  source.start();
}
const keys = {
  ArrowUp: 0xad, KeyW: 0xad, ArrowDown: 0xaf, KeyS: 0xaf, ArrowLeft: 0xac, ArrowRight: 0xae,
  KeyA: 0xa0, KeyD: 0xa1, KeyE: 0xa2, Space: 0xa3, ShiftLeft: 0xb6, ShiftRight: 0xb6,
  Escape: 27, Enter: 13, Tab: 9, Backspace: 127, F2: 0xbc, F3: 0xbd, Minus: 45, Equal: 61,
};
const held = new Map();
let dx = 0, firing = false, tapped = false, released = false, firstMove = false;
let wheel = 0, scroll = 0, lastScroll = 0, nextWeapon = 0;

function releaseMouse() {
  firing = false;
  if (!held.has('Space')) lightKey('mouse', false);
}
function clearMouse() {
  releaseMouse();
  tapped = false;
  dx = wheel = scroll = nextWeapon = 0;
}
// Sum relative motion between game ticks. A flick turns farther in that tick
// than a slow drag, independently of the mouse polling rate. Ignore vertical motion.
screen.addEventListener('mousemove', (event) => {
  if (!running || released || !event.movementX) return;
  // Some hosts report recentering as a single large move when capture starts.
  if (firstMove) {
    firstMove = false;
    if (Math.abs(event.movementX) > screen.clientWidth / 2) return;
  }
  dx += event.movementX;
});
screen.addEventListener('mousedown', (event) => {
  if (!ready || event.button !== 0) return;
  event.preventDefault();
  screen.focus();
  resume();
  enableAudio();
  released = false;
  firing = tapped = true; // retain a short click even if it ends between two ticks
  lightKey('mouse', true);
  if (!document.pointerLockElement) {
    // A webview may reject a lock immediately after Escape. Movement inside
    // the canvas and firing still work, and a later click can request it again.
    screen.requestPointerLock()?.catch(() => {});
  }
});
window.addEventListener('mouseup', (event) => { if (event.button === 0) releaseMouse(); });
document.addEventListener('pointerlockchange', () => {
  released = document.pointerLockElement !== screen;
  if (released) clearMouse();
  else firstMove = true;
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
screen.addEventListener('wheel', (event) => {
  if (event.ctrlKey || event.metaKey || !ready || !event.deltaY) return;
  event.preventDefault();
  if (released) return;
  resume();
  // Accumulate small trackpad deltas. A detent on a mouse is a single step.
  const now = performance.now();
  if (now - lastScroll > 180 || scroll * event.deltaY < 0) scroll = 0;
  lastScroll = now;
  scroll += event.deltaMode ? Math.sign(event.deltaY) * 40 : event.deltaY;
  if (Math.abs(scroll) < 32) return;
  const step = Math.sign(scroll);
  scroll = 0;
  if (wheel * step < 0) wheel = 0;
  wheel = Math.max(-4, Math.min(4, wheel + step));
}, { passive: false });

function release(code) {
  const key = held.get(code);
  held.delete(code);
  if (!key || [...held.values()].includes(key)) return;
  if (code !== 'Space' || !firing) lightKey(code, false);
  worker?.postMessage({ key, down: false });
}
function press(code, key) {
  if (!ready || held.has(code)) return;
  if (!running) resume();
  enableAudio();
  held.set(code, key);
  lightKey(code, true);
  worker.postMessage({ key, down: true });
}
window.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.code === 'Escape' && document.pointerLockElement === screen) {
    document.exitPointerLock();
    return;
  }
  if (!retry.hidden && event.code === 'Enter') return retry.click();
  if (event.code === 'F8') {
    event.preventDefault();
    if (!event.repeat) fullscreen();
    return;
  }
  if (event.code === 'F4') {
    event.preventDefault();
    if (!event.repeat) {
      muted = !muted;
      if (muted) audio?.suspend();
      else enableAudio();
    }
    return;
  }
  if (!ready) return;
  const key = keys[event.code] || (/^[0-9a-z]$/i.test(event.key) && event.key.toLowerCase().charCodeAt(0));
  if (!key) return;
  event.preventDefault();
  if (!event.repeat) press(event.code, key);
});
window.addEventListener('keyup', (event) => release(event.code));
window.addEventListener('blur', pause);
window.addEventListener('focus', resume);
document.addEventListener('visibilitychange', () => document.hidden ? pause() : resume());
window.addEventListener('pagehide', stop);
window.addEventListener('pageshow', (e) => { if (e.persisted) play(); });

function offerRetry(message, action) {
  retry.textContent = t(message);
  retry.onclick = action;
  retry.hidden = false;
}
function pause() {
  clearMouse();
  if (document.pointerLockElement === screen) document.exitPointerLock();
  if (!running) return;
  running = false;
  for (const code of held.keys()) release(code);
  cancelAnimationFrame(frame);
  audio?.suspend();
}
function resume() {
  if (running || !ready) return;
  if (audio && !muted) audio.resume().catch(console.warn);
  running = true;
  next = performance.now();
  frame = requestAnimationFrame(tick);
}
function stop() {
  pause();
  clearTimeout(timer);
  worker?.terminate();
  worker = null;
  ready = false;
  sounds.clear();
}
function tick(now) {
  // The engine simulates 35 ticks/s. Keep at most one outstanding frame.
  if (!pending && now >= next) {
    next = Math.max(next + 1000 / 35, now);
    pending = true;
    const step = now >= nextWeapon ? Math.sign(wheel) : 0;
    if (step) {
      nextWeapon = now + 85;
      wheel -= step;
    }
    // Doom turns 8/65536 revolutions per unit at its default sensitivity.
    // Five units per pixel give a quarter turn in about 410 pixels.
    worker.postMessage({ dx: Math.max(-3500, Math.min(3500, Math.round(dx * 5))), wheel: step, fire: firing || tapped });
    dx = 0;
    tapped = false;
  }
  frame = requestAnimationFrame(tick);
}
async function bundled(name) {
  const response = await fetch(name);
  if (!response.ok) throw new Error(name);
  return name.endsWith('.gz')
    ? new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : response.arrayBuffer();
}
async function play(file) {
  stop();
  const serial = ++generation;
  ctx.clearRect(0, 0, 320, 200);
  retry.hidden = true;
  retry.onclick = null;
  function fail(err) {
    if (serial !== generation) return;
    console.warn('DoomGeneric', err);
    stop();
    offerRetry(file ? 'Tệp WAD không hợp lệ.' : 'Không khởi động được trò chơi.', () => play());
  }
  try {
    if (file && (file.size < 12 || file.size > 64 * 1024 * 1024)) throw new Error('IWAD size');
    const [module, wad] = await Promise.all([bundled('engine.wasm'), file ? file.arrayBuffer() : bundled('freedoom1.wad.gz')]);
    if (serial !== generation) return;
    worker = new Worker('./worker.js');
    worker.onerror = (event) => fail(event.message);
    worker.onmessage = ({ data }) => {
      if (serial !== generation) return;
      if (data.error) return fail(data.error);
      if (data.quit) {
        stop();
        return offerRetry('Chơi lại', () => play(file));
      }
      if (data.id) return effect(data);
      ctx.putImageData(new ImageData(data.pixels, 320, 200), 0, 0);
      pending = false;
      if (ready) return;
      clearTimeout(timer);
      ready = true;
      document.title = file ? file.name + ' · DoomGeneric' : 'Freedoom · Phase 1';
      if (!document.hidden) {
        screen.focus();
        resume();
      }
    };
    timer = setTimeout(() => fail('IWAD timeout'), 15000);
    worker.postMessage({ module, wad }, [module, wad]);
  } catch (err) {
    fail(err);
  }
}
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file && /\.wad$/i.test(file.name)) play(file);
});
async function fullscreen() {
  if (!document.fullscreenElement) await document.querySelector('main').requestFullscreen().catch(console.warn);
  else await document.exitFullscreen();
  screen.focus();
}
play();
