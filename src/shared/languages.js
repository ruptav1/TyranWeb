import { LANG, LOCALE, t } from './i18n.js';
import { CODES, targetLanguage } from './search.mjs';

// (the codes Intl names them by; and Google's old codes for some, as it names a page's language)
export const NAMED_AS = { 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant', 'mni-Mtei': 'mni', iw: 'he', jw: 'jv', tl: 'fil' };
const names = (lang) => {
  try {
    return new Intl.DisplayNames([lang], { type: 'language', fallback: 'none' });
  } catch {
    return null;
  }
};
const HERE = names(LANG);
export const EN = names('en');
// a language's name in the interface's language, as it goes in a sentence ("tiếng Việt")
export function langName(code) {
  if (!code) return '';
  const c = NAMED_AS[code] || code;
  let name = '';
  try {
    name = HERE?.of(c) || EN?.of(c) || '';
  } catch {
    /* not a language Intl knows */
  }
  return name || code;
}
// and on its own, in a list or on a button ("Tiếng Việt")
export const title = (code) => {
  const n = langName(code);
  return n.charAt(0).toLocaleUpperCase(LANG) + n.slice(1);
};

let options;
export function searchLanguages(cc) {
  options ||= CODES.map(code => [code, title(code)]).sort((a, b) => a[1].localeCompare(b[1], LOCALE));
  const auto = targetLanguage(cc);
  return [['', auto ? t('Mặc định') + ' · ' + title(auto) : t('Mặc định')], ...options];
}
