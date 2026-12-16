'use strict';
// Settings → Quyền riêng tư, as steps of the sessions' webRequest chain (webrequest.js):
//  - Chặn cookie bên thứ ba (privacy.blockThirdPartyCookies): a request to another site than the
//    page's (by registrable domain) neither sends its cookies nor keeps the ones it is given. A few
//    sites that belong together (Google's, Microsoft's, Meta's) count as one site, so signing in
//    through them keeps working. Cookies a third-party frame's own script sets are not stopped so.
//  - Chỉ dùng HTTPS (privacy.httpsOnly): a page asked for over http:// is asked for over https://
//    instead (not local addresses); one that cannot be reached so is offered over http:// by the
//    tab's error page (httpUrl), and its site is then allowed until TyranWeb closes.
//  - and the steps of Brave's protections: trackers' pages skipped, tracking parameters taken off
//    (tracking.js), one language told (fingerprint.js).
// The address bar's shield turns the cookies', HTTPS-only's and the links' on or off for one site
// (siteshields.js): their steps then run while Settings or any site wants them, and ask per page.
const path = require('path');
const { step } = require('./webrequest');
const shields = require('./siteshields');
// (the public-suffix list Ghostery's ad blocker brings along)
const { getDomain } = require(require.resolve('tldts-experimental', { paths: [path.dirname(require.resolve('@ghostery/adblocker-electron'))] }));

const GROUPS = [
  ['google.com', 'google.com.vn', 'youtube.com', 'youtube-nocookie.com', 'gstatic.com', 'googleusercontent.com', 'googlevideo.com', 'googleapis.com', 'ggpht.com', 'gmail.com', 'blogger.com', 'withgoogle.com'],
  ['microsoft.com', 'microsoftonline.com', 'live.com', 'office.com', 'office.net', 'outlook.com', 'bing.com', 'msn.com', 'xbox.com', 'skype.com', 'sharepoint.com', 'onedrive.com'],
  ['facebook.com', 'facebook.net', 'fbcdn.net', 'instagram.com', 'cdninstagram.com', 'messenger.com', 'whatsapp.com', 'threads.net'],
];
const groupOf = new Map(GROUPS.flatMap((g, i) => g.map((d) => [d, 'group' + i])));
const siteOf = (url) => {
  const d = getDomain(url) || '';
  return groupOf.get(d) || d;
};

// a request made for a page of another site (not a page itself, nor one with no page: a worker)
function thirdParty(d) {
  if (d.resourceType === 'mainFrame' || !/^(https?|wss?):/i.test(d.url)) return false;
  let top = '';
  try {
    top = d.webContents?.getURL() || '';
  } catch {
    /* gone */
  }
  // (nor on a site the address bar's shield is off for, or that turned this one off; or, with it off
  // in Settings, that did not turn it on)
  if (!/^https?:/i.test(top) || !shields.want('cookies', top)) return false;
  const site = siteOf(top);
  return !!site && site !== siteOf(d.url);
}

const isCookie = (k, name) => k.toLowerCase() === name;
function noCookieSent(d, cb) {
  if (!thirdParty(d) || !Object.keys(d.requestHeaders).some((k) => isCookie(k, 'cookie'))) return cb({});
  cb({ requestHeaders: Object.fromEntries(Object.entries(d.requestHeaders).filter(([k]) => !isCookie(k, 'cookie'))) });
}
function noCookieKept(d, cb) {
  const h = d.responseHeaders || {};
  if (!Object.keys(h).some((k) => isCookie(k, 'set-cookie')) || !thirdParty(d)) return cb({});
  cb({ responseHeaders: Object.fromEntries(Object.entries(h).filter(([k]) => !isCookie(k, 'set-cookie'))) });
}

const allowed = new Set(); // sites allowed over http:// (this run)
const upgraded = new Set(); // hosts asked for over https:// in their place
const local = (host) => host === 'localhost' || /\.(localhost|local|test|internal|lan|home)$/i.test(host) || /^[\d.]+$/.test(host) || host.startsWith('[') || !host.includes('.');
function toHttps(d, cb) {
  if (d.resourceType !== 'mainFrame' && d.resourceType !== 'subFrame') return cb({});
  let u;
  try {
    u = new URL(d.url);
  } catch {
    return cb({});
  }
  if (u.protocol !== 'http:' || local(u.hostname) || allowed.has(siteOf(d.url))) return cb({});
  // (the page's site as the shield has it: a frame goes by the tab's page)
  let page = d.url;
  if (d.resourceType === 'subFrame') {
    try {
      page = d.webContents?.getURL() || d.url;
    } catch {
      /* gone */
    }
  }
  if (!shields.want('https', page)) return cb({});
  u.protocol = 'https:';
  if (u.port === '80') u.port = '';
  upgraded.add(u.hostname);
  cb({ redirectURL: u.href });
}

// the steps a session takes now (at its setup, and when the settings change)
function apply(ses, privacy) {
  const cookies = shields.needed('cookies', privacy);
  step(ses, 'onBeforeSendHeaders', 'cookies', cookies ? noCookieSent : null);
  step(ses, 'onHeadersReceived', 'cookies', cookies ? noCookieKept : null);
  step(ses, 'onBeforeRequest', 'https', shields.needed('https', privacy) ? toHttps : null);
  const tracking = require('./tracking');
  tracking.init();
  const links = shields.needed('params', privacy); // (a site's switch for the links: both of these)
  step(ses, 'onBeforeRequest', 'debounce', privacy.debounce || privacy.deAmp || links ? tracking.debounceStep : null);
  step(ses, 'onBeforeRequest', 'params', privacy.stripParams || links ? tracking.paramsStep : null);
  step(ses, 'onBeforeSendHeaders', 'lang', privacy.languages ? require('./fingerprint').langStep : null);
  require('./safebrowse').apply(ses, privacy); // (Chặn trang lừa đảo)
}

// For the tab's error page: the http:// address of a page HTTPS-only asked for over https:// ('' none).
function httpUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !upgraded.has(u.hostname)) return '';
    u.protocol = 'http:';
    return u.href;
  } catch {
    return '';
  }
}
// that page's site, allowed over http:// from now on (this run)
function allowHttp(url) {
  const site = siteOf(url);
  if (site) allowed.add(site);
  return !!site;
}

module.exports = { apply, httpUrl, allowHttp };
