'use strict';
// One policy for the address bar, new tab, selected text and searches made on
// the provider itself. Only top-level GET searches can send text to Translate.
const { webContents } = require('electron');
const data = require('./data');
const { t } = require('./i18n');
const { provider, REGIONS, targetLanguage } = require('../shared/search.mjs');
const { keywords } = require('./translate');

// DuckDuckGo's regions (its Settings → Region), by country
const DDG = Object.fromEntries(
  'ar-es au-en at-de be-fr br-pt bg-bg ca-en cl-es cn-zh co-es hr-hr cz-cs dk-da ee-et fi-fi fr-fr de-de gr-el hk-tzh hu-hu is-is in-en id-en ie-en il-en it-it jp-jp kr-kr lv-lv lt-lt my-en mx-es nl-nl nz-en no-no pk-en pe-es ph-en pl-pl pt-pt ro-ro ru-ru xa-ar sg-en sk-sk sl-sl za-en es-es se-sv ch-de tw-tzh th-en tr-tr us-en ua-uk uk-en vn-en'
    .split(' ')
    .map((code) => {
      const cc = code.split('-')[0];
      return [{ uk: 'gb', xa: 'sa', sl: 'si' }[cc] || cc, code];
    })
);

// The national suffix plus well-known local sites outside it. A global .com,
// .net or .org suffix alone is never evidence of a specific country.
const LOCAL = {
  cn: '中国 中國 baidu.com bilibili.com douyin.com qq.com youku.com iqiyi.com xiaohongshu.com zhihu.com weibo.com sina.com sohu.com 163.com 126.com toutiao.com cctv.com xinhuanet.com kuaishou.com 360.com taobao.com jd.com tmall.com csdn.net cnblogs.com 51cto.com sspai.com alipay.com meituan.com ixigua.com douban.com huya.com douyu.com mgtv.com',
  hk: '香港 hk01.com mingpao.com scmp.com tvb.com',
  tw: '台灣 台湾 udn.com ettoday.net pixnet.net mobile01.com',
  vn: 'vnexpress.net thegioididong.com',
  jp: 'pixiv.net asahi.com nikkei.com kakaku.com livedoor.com hatenablog.com',
  kr: 'naver.com daum.net kakao.com nate.com chosun.com',
  us: 'gov edu mil nytimes.com cnn.com nbcnews.com cbsnews.com abcnews.go.com washingtonpost.com wsj.com usatoday.com npr.org foxnews.com latimes.com espn.com',
  gb: 'gb bbc.com theguardian.com',
  ca: 'theglobeandmail.com thestar.com nationalpost.com',
  es: 'elpais.com marca.com',
  ru: 'рф vk.com',
  in: 'indiatimes.com hindustantimes.com thehindu.com indianexpress.com ndtv.com',
  th: 'ไทย pantip.com sanook.com',
  id: 'detik.com kompas.com tribunnews.com',
  sg: 'straitstimes.com channelnewsasia.com',
  my: 'malaysiakini.com',
};
const suffix = cc => cc === 'gb' ? 'uk' : cc;
const GOOGLE_LANGS = new Set('ar bg ca cs da de el en es et fi fr hr hu id is it iw ja ko lt lv nl no pl pt ro ru sk sl sr sv tr vi zh-CN zh-TW'.split(' '));
const REGION_PARAM = { google: 'gl', bing: 'cc', duckduckgo: 'kl', brave: 'country' };
const queryKey = engine => engine === 'coccoc' ? 'query' : 'q';
const results = new WeakMap(); // Last search per live tab only. Never put the original in a URL alongside its translation.

const pending = new WeakMap();

function preferences() {
  const g = data.settings.data.general;
  const cc = String(g.searchRegion || '').toLowerCase();
  if (!REGIONS.includes(cc)) return null;
  return { cc, tl: targetLanguage(cc, g.searchLanguages), translate: g.searchTranslate !== false, strict: g.searchStrict !== false };
}

function pageOf(url) {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  const engine = provider(u);
  return engine ? { u, engine } : null;
}

function filterFor(url) {
  const opts = preferences();
  const page = opts?.strict && pageOf(url);
  if (!page || !page.u.searchParams.has(queryKey(page.engine))) return null;
  const { cc } = opts;
  return {
    cc, engine: page.engine, domains: [suffix(cc), ...(LOCAL[cc]?.split(' ') || [])],
    message: t('Không tìm thấy trang phù hợp với vùng đã chọn. Thử trang tiếp theo hoặc tắt bộ lọc vùng trên thanh địa chỉ.'),
  };
}

// Protect quoted literals, operators (including their operands), URLs and
// e-mail addresses. Translate the remaining phrases together in one request.
async function translateQuery(ses, text, target) {
  if (!text || text.length > 1000 || /(^|\s)!\S+/.test(text)) return text;
  const pieces = text.split(/((?:[-+]?(?:[a-zA-Z]+:)?(?:"[^"]*"|“[^”]*”)|(?:^|\s)(?:[-+!#@][^"“\s]+|[a-zA-Z]+:[^"“\s]+|\S+@\S+|\S+\.[a-zA-Z]{2,}(?:\/\S*)?|AND|OR|NOT)(?=\s|$)))/u);
  const parts = [];
  const indices = [];
  for (let i = 0; i < pieces.length; i += 2) {
    const phrase = pieces[i].trim();
    if (!/\p{L}/u.test(phrase)) continue;
    indices.push(i);
    parts.push(phrase);
  }
  if (!parts.length || parts.length > 16) return text;
  const translated = await keywords(ses, target, parts);
  indices.forEach((index, n) => {
    pieces[index] = pieces[index].replace(parts[n], () => translated[n]);
  });
  return pieces.join('');
}

function addRegion(page, opts, top) {
  const { engine, u } = page;
  const params = u.searchParams;
  const { cc, tl, strict } = opts;
  const set = (key, value) => {
    if (value && (!params.has(key) || (strict && top && params.get(key) !== value))) params.set(key, value);
  };
  if (REGION_PARAM[engine]) set(REGION_PARAM[engine], engine === 'duckduckgo' ? DDG[cc] : cc);
  if (engine === 'google' && strict && top && params.has('q')) {
    set('cr', 'country' + cc.toUpperCase());
    const lang = tl === 'he' ? 'iw' : tl;
    if (GOOGLE_LANGS.has(lang)) set('lr', 'lang_' + lang);
  }
}

// Search keywords specific to each engine. The web result filter additionally
// checks actual destinations even if the provider silently relaxes a constraint.
function restriction(engine, opts) {
  if (!opts.strict) return '';
  const lang = opts.tl.split('-')[0];
  if (engine === 'bing') return ' loc:' + opts.cc.toUpperCase() + ' language:' + lang;
  if (engine === 'brave') return ' loc:' + opts.cc + ' lang:' + lang;
  if (engine === 'coccoc' || (engine === 'duckduckgo' && !DDG[opts.cc])) return ' site:.' + suffix(opts.cc);
  return '';
}

function sameSettings(last, opts) {
  return opts && last.cc === opts.cc && last.tl === opts.tl && last.translate === opts.translate && last.strict === opts.strict;
}

async function prepare(ses, d, page, wc, opts) {
  const { u, engine } = page;
  const key = queryKey(engine);
  const last = wc && results.get(wc);
  const repeated = last?.engine === engine && last.final === u.searchParams.get(key);
  // A different tab or Settings may have changed the country since this page loaded.
  if (repeated && !sameSettings(last, opts)) restore(page, last);
  if (!opts) {
    if (wc) results.delete(wc);
    return;
  }
  // A failed request is reused for its immediate redirect only. Retyping
  // the original words after connectivity returns must retry translation.
  const retry = repeated && last.failed && d.id !== last.id && !u.searchParams.has(REGION_PARAM[engine]);
  addRegion(page, opts, d.resourceType === 'mainFrame');
  const q = u.searchParams.get(key);
  if (!wc || !q?.trim() || (repeated && sameSettings(last, opts) && !retry)) return;
  const extra = restriction(engine, opts);
  if (extra && q.endsWith(extra)) return;

  // Google "All" mixes in cards with no identifiable destination. Request its
  // web links view on a fresh strict search, preserving explicit media tabs.
  const referred = d.referrer && URL.canParse(d.referrer) ? new URL(d.referrer) : null;
  const direct = !referred || referred.protocol === 'tyran:';
  const web = direct && opts.strict && engine === 'google' && !u.searchParams.has('udm') && !u.searchParams.has('tbm');
  if (web) u.searchParams.set('udm', '14');

  const token = {};
  pending.set(wc, token);
  let final = q;
  let failed = false;
  const local = direct || referred.host === u.host;
  if (opts.translate && local && !u.searchParams.has('start') && !u.searchParams.has('first')) {
    try {
      final = await translateQuery(ses, q, opts.tl);
    } catch {
      if (pending.get(wc) !== token || wc.isDestroyed()) return;
      failed = true;
      const host = wc.hostWebContents;
      if (host && !host.isDestroyed()) host.send('search:untranslated', wc.id);
    }
  }
  if (pending.get(wc) !== token || wc.isDestroyed()) return;
  pending.delete(wc);
  if (extra && !/(^|\s)!\S+/.test(q) && !(extra.startsWith(' site:') && /\bsite:/i.test(q))) final += extra;
  if (final !== q) {
    u.searchParams.set(key, final);
    u.searchParams.delete('oq');
  }
  results.set(wc, { ...opts, engine, original: q, final, web, failed: failed || !local, id: d.id });
}

function forSession(ses) {
  return (d, cb) => {
    if (d.method !== 'GET' || !['mainFrame', 'subFrame', 'xhr'].includes(d.resourceType)) return cb({});
    const top = d.resourceType === 'mainFrame';
    const wc = top && (d.webContents || (d.webContentsId && webContents.fromId(d.webContentsId)));
    if (wc) pending.delete(wc);
    if (!data.settings.data.general.searchRegion && !results.has(wc)) return cb({});
    const page = pageOf(d.url);
    if (!page) return cb({});
    const tab = wc && !wc.isDestroyed() && wc.session === ses ? wc : null;
    const before = page.u.href;
    // webrequest.js expects exactly one callback, including on a failed fetch.
    prepare(ses, d, page, tab, preferences()).then(() => {
      cb(page.u.href === before ? {} : { redirectURL: page.u.href });
    }, () => cb({}));
  };
}

// When changing region use the typed words, never a translation of a translation.
function restore({ engine, u }, last) {
  const params = u.searchParams;
  const key = queryKey(engine);
  if (last?.engine === engine && last.final === params.get(key)) {
    params.set(key, last.original);
    if (last.web && params.get('udm') === '14') params.delete('udm');
  }
  if (REGION_PARAM[engine]) params.delete(REGION_PARAM[engine]);
  if (engine === 'google') {
    params.delete('cr');
    params.delete('lr');
  }
  for (const k of ['start', 'first', 'offset']) params.delete(k);
}

function regionUrl(url, wc) {
  const page = pageOf(url);
  if (!page) return url;
  restore(page, results.get(wc));
  return page.u.href;
}

function suggestUrl(url) {
  const opts = preferences();
  if (!opts || !URL.canParse(url)) return url;
  const u = new URL(url);
  if (u.hostname === 'suggestqueries.google.com') u.searchParams.set('gl', opts.cc);
  if (u.hostname === 'duckduckgo.com' && DDG[opts.cc]) u.searchParams.set('kl', DDG[opts.cc]);
  return u.href;
}

module.exports = { forSession, regionUrl, filterFor, suggestUrl, isResultsPage: url => !!pageOf(url) };
