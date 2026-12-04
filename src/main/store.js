'use strict';
// Tiny JSON persistence with debounced, atomic writes and a .bak fallback.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Fill missing keys from `defaults` without touching values the user already has.
function fillDefaults(target, defaults) {
  if (!isPlainObject(target)) return structuredClone(defaults);
  for (const [k, v] of Object.entries(defaults)) {
    if (!(k in target)) target[k] = structuredClone(v);
    else if (isPlainObject(v) && isPlainObject(target[k])) fillDefaults(target[k], v);
  }
  return target;
}

// Deep-merge a partial patch into `target`. Arrays and primitives are replaced.
function deepMerge(target, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (isPlainObject(v) && isPlainObject(target[k])) deepMerge(target[k], v);
    else target[k] = structuredClone(v);
  }
  return target;
}

// Sealed stores (a profile's history, bookmarks, tabs: main/data.js) are written encrypted:
// AES-256-GCM with the profile's own random 256-bit key (`seal`: a function giving it, null while it
// cannot be had yet), a new nonce each time, the file's name bound in (a file cannot be passed off as
// another). On disk: SEAL, a line, then nonce | tag | ciphertext in base64. A sealed file found
// before the key can be had is read once it can (open()), and nothing is written over it meanwhile;
// one that cannot be opened (another computer or Windows account) is kept aside as .unreadable
// before anything new is written. A plain store is read as it is and written sealed from then on
// (its plain .bak too).
const SEAL = 'TYRANWEB-SEALED-1';
const isSealed = (text) => text.startsWith(SEAL + '\n');
const aadOf = (file) => Buffer.from('tyranweb:' + path.basename(file));
function encrypt(key, text, file) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aadOf(file));
  const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
function decrypt(key, b64, file) {
  const b = Buffer.from(b64.trim(), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAAD(aadOf(file));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

class JsonStore {
  constructor(file, defaults, { delay = 400, seal = null } = {}) {
    this.file = file;
    this.defaults = defaults;
    this.delay = delay;
    this.timer = null;
    this.seal = seal; // () => Buffer(32) | null
    this.waiting = false; // (sealed on disk, the key not there yet)
    this.unreadable = false; // (sealed on disk with a key not ours)
    this.data = fillDefaults(this.read(), defaults);
  }

  read() {
    for (const f of [this.file, this.file + '.bak']) {
      let text;
      try {
        text = fs.readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      if (!isSealed(text)) {
        try {
          return JSON.parse(text);
        } catch {
          continue;
        }
      }
      const key = this.seal?.();
      if (!key) {
        this.waiting = true;
        return structuredClone(this.defaults);
      }
      try {
        return JSON.parse(decrypt(key, text.slice(SEAL.length + 1), this.file));
      } catch {
        this.unreadable = true; // (try the next)
      }
    }
    return structuredClone(this.defaults);
  }

  // (the key can be had now: a sealed file read, a plain one written sealed)
  open() {
    if (!this.seal) return;
    if (this.waiting) {
      this.waiting = false;
      this.data = fillDefaults(this.read(), this.defaults);
      if (this.waiting) return;
    }
    let plain = false;
    try {
      plain = !isSealed(fs.readFileSync(this.file, 'utf8'));
    } catch {
      plain = false;
    }
    if (plain) this.flush();
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delay);
  }

  serialize() {
    const json = JSON.stringify(this.data);
    const key = this.seal?.();
    return key ? SEAL + '\n' + encrypt(key, json, this.file) : json;
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.waiting) return; // (what is on disk has not been read yet: not written over)
    try {
      if (this.unreadable) {
        // (kept aside, once, before a new key's text takes its place)
        this.unreadable = false;
        for (const f of [this.file, this.file + '.bak']) if (fs.existsSync(f)) fs.renameSync(f, f + '.unreadable');
      }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      const text = this.serialize();
      fs.writeFileSync(tmp, text);
      if (fs.existsSync(this.file)) {
        // (a sealed store keeps no plain copy: its .bak is the new sealed text when the old one was plain)
        const old = this.seal && isSealed(text) ? fs.readFileSync(this.file, 'utf8') : null;
        if (old !== null && !isSealed(old)) fs.writeFileSync(this.file + '.bak', text);
        else fs.copyFileSync(this.file, this.file + '.bak');
      }
      fs.renameSync(tmp, this.file);
      this.failures = 0;
    } catch (err) {
      // On Windows the rename fails while another program holds the file for a moment (antivirus,
      // indexing, sync): try again shortly, so the last change is not lost on the next start.
      console.error('[store] write failed', this.file, err.code || err);
      this.failures = (this.failures || 0) + 1;
      if (this.failures <= 5 && !this.timer) this.timer = setTimeout(() => this.flush(), 250 * this.failures);
    }
  }
}

module.exports = { JsonStore, deepMerge, fillDefaults, isPlainObject };
