// Pure functions shared by the main process and both search controls.
export const REGIONS = (
  'ad ae af ag ai al am ao ar as at au aw az ba bb bd be bf bg bh bi bj bm bn bo br bs bt bw by bz ' +
  'ca cd cf cg ch ci ck cl cm cn co cr cu cv cw cy cz de dj dk dm do dz ec ee eg er es et fi fj fk fm fo fr ' +
  'ga gb gd ge gf gh gi gl gm gn gp gq gr gt gu gw gy hk hn hr ht hu id ie il in iq ir is it jm jo jp ' +
  'ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mg mh mk ml mm mn mo mp mq mr mt mu mv mw mx my mz ' +
  'na nc ne ng ni nl no np nr nz om pa pe pf pg ph pk pl pr ps pt pw py qa re ro rs ru rw ' +
  'sa sb sc sd se sg sh si sk sl sm sn so sr ss st sv sx sy sz tc td tg th tj tl tm tn to tr tt tv tw tz ' +
  'ua ug us uy uz va vc ve vg vi vn vu ws ye za zm zw'
).split(' ');

export const CODES = ['af', 'sq', 'am', 'ar', 'hy', 'as', 'ay', 'az', 'bm', 'eu', 'be', 'bn', 'bho', 'bs', 'bg', 'ca', 'ceb', 'ny', 'zh-CN', 'zh-TW', 'co', 'hr', 'cs', 'da', 'dv', 'doi', 'nl', 'en', 'eo', 'et', 'ee', 'fil', 'fi', 'fr', 'fy', 'gl', 'ka', 'de', 'el', 'gn', 'gu', 'ht', 'ha', 'haw', 'he', 'hi', 'hmn', 'hu', 'is', 'ig', 'ilo', 'id', 'ga', 'it', 'ja', 'jv', 'kn', 'kk', 'km', 'rw', 'gom', 'ko', 'kri', 'ku', 'ckb', 'ky', 'lo', 'la', 'lv', 'ln', 'lt', 'lg', 'lb', 'mk', 'mai', 'mg', 'ms', 'ml', 'mt', 'mi', 'mr', 'mni-Mtei', 'lus', 'mn', 'my', 'ne', 'no', 'or', 'om', 'ps', 'fa', 'pl', 'pt', 'pa', 'qu', 'ro', 'ru', 'sm', 'sa', 'gd', 'nso', 'sr', 'st', 'sn', 'sd', 'si', 'sk', 'sl', 'so', 'es', 'su', 'sw', 'sv', 'tg', 'ta', 'tt', 'te', 'th', 'ti', 'ts', 'tr', 'tk', 'ak', 'uk', 'ur', 'ug', 'uz', 'vi', 'cy', 'xh', 'yi', 'yo', 'zu'];

// CLDR gives a likely language, not necessarily the one the user wants.
// An explicit choice is kept per country, independently of page translation.
const DEFAULT_LANG = {
  cn: 'zh-CN', hk: 'zh-TW', mo: 'zh-TW', tw: 'zh-TW', no: 'no', kz: 'kk',
  bi: 'fr', cf: 'fr', cw: 'nl', gl: 'da', fo: 'da', sn: 'fr', vu: 'fr',
};

export function targetLanguage(cc, choices) {
  if (!REGIONS.includes(cc)) return '';
  const selected = choices?.[cc];
  if (CODES.includes(selected)) return selected;
  const likely = DEFAULT_LANG[cc] || new Intl.Locale('und-' + cc.toUpperCase()).maximize().language;
  return CODES.includes(likely) ? likely : 'en';
}

// Keep translation restricted to actual providers, including Google's national hosts.
// https://www.google.com/supported_domains
const GOOGLE_SUFFIXES = new Set((
  'com ad ae com.af com.ag al am co.ao com.ar as at com.au az ba com.bd be bf bg com.bh bi bj com.bn com.bo com.br bs bt co.bw by com.bz ' +
  'ca cd cf cg ch ci co.ck cl cm cn com.co co.cr com.cu cv com.cy cz de dj dk dm com.do dz com.ec ee com.eg es com.et fi com.fj fm fr ' +
  'ga ge gg com.gh com.gi gl gm gr com.gt gy com.hk hn hr ht hu co.id ie co.il im co.in iq is it je com.jm jo co.jp co.ke com.kh ki kg co.kr com.kw kz ' +
  'la com.lb li lk co.ls lt lu lv com.ly co.ma md me mg mk ml com.mm mn com.mt mu mv mw com.mx com.my co.mz com.na com.ng com.ni ne nl no com.np nr nu co.nz ' +
  'com.om com.pa com.pe com.pg com.ph com.pk pl pn com.pr ps pt com.py com.qa ro ru rw com.sa com.sb sc se com.sg sh si sk com.sl sn so sm sr st com.sv ' +
  'td tg co.th com.tj tl tm tn to com.tr tt com.tw co.tz com.ua co.ug co.uk com.uy co.uz com.vc co.ve co.vi com.vn vu ws rs co.za co.zm co.zw cat'
).split(' '));

export function provider(u) {
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return '';
  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname;
  if (host.startsWith('google.') && GOOGLE_SUFFIXES.has(host.slice(7)) && path === '/search') return 'google';
  if ((host === 'bing.com' || host === 'cn.bing.com') && /^\/(images\/|videos\/|news\/|shop\/)?search$/.test(path)) return 'bing';
  if (/^(html\.|lite\.)?duckduckgo\.com$/.test(host) && /^\/(html\/?|lite\/?)?$/.test(path) && u.searchParams.has('q')) return 'duckduckgo';
  if (host === 'search.brave.com' && /^\/(search|images|videos|news)$/.test(path)) return 'brave';
  if (host === 'coccoc.com' && /^\/search\/?$/.test(path)) return 'coccoc';
  return '';
}
