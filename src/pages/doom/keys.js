// Each number is a 5-pixel row. Keeping the guide in the page makes the
// Vietnamese accents and the key legends work offline without a system font.
const glyphs = {
  A: [14,17,17,31,17,17,17], B: [30,17,17,30,17,17,30], C: [15,16,16,16,16,16,15],
  D: [30,17,17,17,17,17,30], Đ: [30,9,9,29,9,9,30], E: [31,16,16,30,16,16,31],
  F: [31,16,16,30,16,16,16], G: [15,16,16,23,17,17,15], H: [17,17,17,31,17,17,17],
  I: [14,4,4,4,4,4,14], J: [7,2,2,2,2,18,12], K: [17,18,20,24,20,18,17],
  L: [16,16,16,16,16,16,31], M: [17,27,21,21,17,17,17], N: [17,25,25,21,19,19,17],
  O: [14,17,17,17,17,17,14], P: [30,17,17,30,16,16,16], Q: [14,17,17,17,21,18,13],
  R: [30,17,17,30,20,18,17], S: [15,16,16,14,1,1,30], T: [31,4,4,4,4,4,4],
  U: [17,17,17,17,17,17,14], V: [17,17,17,17,17,10,4], W: [17,17,17,21,21,27,17],
  X: [17,17,10,4,10,17,17], Y: [17,17,10,4,4,4,4], Z: [31,1,2,4,8,16,31],
  '1': [4,12,4,4,4,4,14], '7': [31,1,2,4,8,8,8], ' ': [],
  '←': [0,4,8,31,8,4,0], '→': [0,4,2,31,2,4,0],
};
const marks = {
  '\u0300': [8,4], '\u0301': [2,4], '\u0302': [4,10], '\u0303': [9,18],
  '\u0306': [10,4], '\u0309': [6,2,4], '\u0323': [4],
};

function pixels(el) {
  const isKey = el.tagName === 'KBD';
  const word = el.textContent.toUpperCase();
  const letters = [...word].map((c) => [...c.normalize('NFD')]);
  if (letters.some(([base, ...accents]) => !glyphs[base] || accents.some((m) => !marks[m]))) return;
  const canvas = document.createElement('canvas');
  canvas.width = 6 * letters.length - 1;
  canvas.height = isKey ? 7 : 15;
  canvas.style.setProperty('--w', canvas.width);
  canvas.style.setProperty('--h', canvas.height);
  canvas.textContent = el.textContent;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = isKey ? '#39393d' : '#ebdabd';
  function stamp(i, rows, top) {
    for (const [y, row] of rows.entries()) {
      for (let x = 0; x < 5; x++) if (row & (16 >> x)) ctx.fillRect(i * 6 + x, top + y, 1, 1);
    }
  }
  letters.forEach(([base, ...accents], i) => {
    const top = isKey ? 0 : 6;
    stamp(i, glyphs[base], top);
    let y = top - 1;
    for (const m of accents) {
      if (m === '\u0323') stamp(i, marks[m], top + 8);
      else stamp(i, marks[m], y -= marks[m].length);
    }
  });
  el.setAttribute('aria-label', el.textContent);
  el.replaceChildren(canvas);
}

// A small pixel mouse beside the equivalent key. Highlight only the part used.
function mouseIcon(action) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = 15;
  canvas.height = 15;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#c2bdb6';
  ctx.fillRect(3, 3, 9, 9);
  ctx.fillRect(4, 2, 7, 11);
  ctx.fillRect(5, 1, 5, 13);
  ctx.clearRect(3, 7, 9, 1);
  ctx.clearRect(7, 1, 1, 6);
  ctx.fillStyle = '#ff753f';
  if (action === 'fire') {
    ctx.fillRect(5, 1, 2, 6);
    ctx.fillRect(4, 2, 1, 5);
    ctx.fillRect(3, 3, 1, 4);
  } else if (action === 'wheel') {
    ctx.clearRect(6, 2, 3, 5);
    ctx.fillRect(7, 2, 1, 4);
    ctx.fillRect(6, 3, 3, 2);
  } else {
    for (let x = 0; x < 3; x++) {
      ctx.fillRect(x, 7 - x, 1, 1 + 2 * x);
      ctx.fillRect(14 - x, 7 - x, 1, 1 + 2 * x);
    }
  }
  return canvas;
}

const caps = new Map();
export function prepareGuide() {
  for (const el of document.querySelectorAll('aside kbd, aside span')) {
    if (el.tagName === 'KBD') caps.set(el.textContent, el);
    pixels(el);
    if (el.dataset.mouse) el.append(mouseIcon(el.dataset.mouse));
  }
}
export function lightKey(code, pressed) {
  const name = { ArrowUp: 'W', ArrowDown: 'S', ArrowLeft: '←', ArrowRight: '→',
    ShiftLeft: 'SHIFT', ShiftRight: 'SHIFT', Escape: 'ESC', mouse: 'SPACE' }[code]
    ?? code.replace(/^(Key|Digit)/, '').toUpperCase();
  caps.get(name)?.classList.toggle('down', pressed);
}
