'use strict';
// Shields site by site (the address bar's shield: a switch for each protection on the page's site).
// privacy.siteShields = { [site]: { ads, https, fingerprint, cookies, params, notices, popups, linkskip } }:
// each one true or false for that site's pages (and its subdomains'), over the setting in Settings →
// Quyền riêng tư; one not there follows that setting. A site the shield is off for altogether
// (Bảo vệ trên …: privacy.adblockOff) gets none of them but linkskip. A switch put back to what Settings says
// takes the site's own choice away (ipc.js: shields:set).
const data = require('./data');

const KEYS = ['ads', 'https', 'fingerprint', 'cookies', 'params', 'notices', 'popups', 'linkskip'];
// the setting each one follows
const SETTING = {
  ads: (p) => !!p.adblock,
  https: (p) => !!p.httpsOnly,
  fingerprint: (p) => !!p.fingerprint,
  cookies: (p) => !!p.blockThirdPartyCookies,
  params: (p) => !!(p.stripParams || p.debounce),
  notices: (p) => !!p.cookieNotices,
  popups: (p) => p.popupGuard !== false,
  linkskip: (p) => !!p.linkSkip, // (Vượt link rút gọn: main/linkskip.js)
};

const privacy = () => data.settings.data.privacy;
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};
const under = (host, d) => host === d || host.endsWith('.' + d);
const isOff = (url) => !!url && require('./adblock').isOff(url);

// the site's own choice for `key` (true / false), or undefined (a subdomain's own over its domain's)
function own(key, url, p = privacy()) {
  const all = p.siteShields;
  if (!all || !url) return undefined;
  const host = hostOf(url);
  if (!host) return undefined;
  let best = '';
  let v;
  for (const [d, o] of Object.entries(all)) {
    if (typeof o?.[key] === 'boolean' && d.length > best.length && under(host, d)) {
      best = d;
      v = o[key];
    }
  }
  return v;
}

const setting = (key, p = privacy()) => SETTING[key](p);
// (not a protection: the shield turned off for a site, often for a shortener that asks for its ads,
// leaves Vượt link rút gọn as it is there)
const KEEPS = new Set(['linkskip']);
const shieldOff = (key, url) => !KEEPS.has(key) && isOff(url);
// `key` on the page at `url` (`base`: what it is where the site made no choice, the setting by default)
function want(key, url, base = setting(key)) {
  if (shieldOff(key, url)) return false;
  const v = own(key, url);
  return typeof v === 'boolean' ? v : base;
}
// turned off for that page's site, by the shield or by its own switch
const offFor = (key, url) => shieldOff(key, url) || own(key, url) === false;
// some site made a choice for it (the requests then have to be looked at one by one)
const mixed = (key, p = privacy()) => Object.values(p.siteShields || {}).some((o) => typeof o?.[key] === 'boolean');
// on anywhere at all: in Settings, or for a site (its steps must then run)
const needed = (key, p = privacy()) => setting(key, p) || Object.values(p.siteShields || {}).some((o) => o?.[key] === true);
// a link followed from `from` to `to`: on unless either site turned it off, and then if the setting
// is on or either site turned it on
const link = (key, from, to, base = setting(key)) => !offFor(key, from) && !offFor(key, to) && (base || own(key, from) === true || own(key, to) === true);

// what the shield's list shows for a page: each one on or off there, and whether by the site's choice
function state(url) {
  const out = {};
  for (const k of KEYS) out[k] = { on: want(k, url), own: typeof own(k, url) === 'boolean' };
  return out;
}

module.exports = { KEYS, own, want, offFor, mixed, needed, link, setting, state };
