// Countries for Kết quả tìm kiếm ở (main/searchregion.js), each named in the user's language.
import { LOCALE } from './i18n.js';

import { REGIONS } from './search.mjs';
export { REGIONS };

let names;
export function regionName(cc) {
  if (!cc) return '';
  try {
    names ||= new Intl.DisplayNames([LOCALE], { type: 'region' });
    return names.of(cc.toUpperCase()) || cc.toUpperCase();
  } catch {
    return cc.toUpperCase();
  }
}

// [code, name], by name
export const regionOptions = () => REGIONS.map((cc) => [cc, regionName(cc)]).sort((a, b) => a[1].localeCompare(b[1], LOCALE));
