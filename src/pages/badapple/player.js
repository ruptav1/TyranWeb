import { t } from 'tyran://shared/i18n.js';

const video = document.querySelector('video');
const pick = document.querySelector('input');
const fallback = document.querySelector('button');
const sample = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
const output = document.getElementById('screen').getContext('2d', { alpha: false });
const chars = '  .:;-~=+*oxX%#@';
let columns, rows, url, density = 1;

function resize() {
  if (!video.videoWidth) return;
  const ratio = video.videoWidth / video.videoHeight;
  const width = Math.min(innerWidth, innerHeight * ratio);
  columns = sample.canvas.width = Math.max(1, Math.round(Math.min(300, Math.max(96, width / 5.5) * density) * Math.min(1, ratio)));
  rows = sample.canvas.height = Math.max(1, Math.min(280, Math.round(columns * 10 / (18 * ratio))));
  output.canvas.width = columns * 10;
  output.canvas.height = rows * 18;
  output.font = 'bold 17px Consolas, monospace';
  output.textBaseline = 'middle';
  output.setTransform(10 / output.measureText('M').width, 0, 0, 1, 0, 0);
  draw();
}

function draw() {
  if (!columns || video.readyState < 2) return;
  sample.drawImage(video, 0, 0, columns, rows);
  const pixels = sample.getImageData(0, 0, columns, rows).data;
  output.fillStyle = '#000';
  output.fillRect(0, 0, columns * 12, rows * 18);
  output.fillStyle = '#fff';
  let i = 0;
  for (let y = 0; y < rows; y++) {
    let line = '';
    for (let x = 0; x < columns; x++, i += 4) {
      const luma = (pixels[i] * 54 + pixels[i + 1] * 183 + pixels[i + 2] * 19) >> 8;
      line += chars[luma >> 4];
    }
    output.fillText(line, 0, 9 + 18 * y);
  }
}

// The video clock drives both the sound and the ASCII frames, including after a seek.
function frame() {
  draw();
  video.requestVideoFrameCallback(frame);
}
function ask(message, action) {
  fallback.textContent = t(message);
  fallback.onclick = action;
  fallback.hidden = false;
}
function start() {
  video.play().catch((err) => {
    if (err.name === 'NotAllowedError') ask('Chơi', start);
  });
}
function load(file) {
  fallback.hidden = true;
  if (url) URL.revokeObjectURL(url);
  url = file ? URL.createObjectURL(file) : '';
  video.src = url || 'badapple.mp4';
  start();
}
video.onerror = () => ask('Mở video', () => pick.click());
video.onplaying = () => { fallback.hidden = true; };
video.onloadeddata = resize;
video.onseeked = draw;
window.addEventListener('resize', resize);
document.addEventListener('visibilitychange', draw);
pick.onchange = () => {
  if (pick.files[0]) load(pick.files[0]);
  pick.value = '';
};
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
});

function toggle() {
  if (video.paused) start();
  else video.pause();
}
function full() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(console.warn);
}
output.canvas.onclick = toggle;
output.canvas.ondblclick = full;
document.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target === fallback) return;
  if (e.code === 'Space') toggle();
  else if (e.code === 'KeyF') full();
  else if (e.code === 'KeyM') video.muted = !video.muted;
  else if (e.code === 'KeyI') document.body.classList.toggle('inverse');
  else if (e.code === 'ArrowLeft') video.currentTime = Math.max(0, video.currentTime - 5);
  else if (e.code === 'ArrowRight') video.currentTime += 5;
  else if (e.code === 'Equal' || e.code === 'Minus') {
    density = Math.max(.5, Math.min(2, density + (e.code === 'Equal' ? .1 : -.1)));
    resize();
  } else return;
  e.preventDefault();
});
load();
video.requestVideoFrameCallback(frame);
