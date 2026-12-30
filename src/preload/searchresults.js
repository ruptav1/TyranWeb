'use strict';
// The engine's region controls are preferences on some services. Check the
// destination of each ordinary web result locally, without fetching the page.
(() => {
  if (window !== window.top || location.protocol !== 'https:') return;
  const { hostname: host, pathname: path } = location;
  const google = /^(www\.)?google\.(com|cat|(com?\.)?[a-z]{2})$/;
  const bing = /^(www\.|cn\.)?bing\.com$/;
  const duck = /^(www\.|html\.|lite\.)?duckduckgo\.com$/;
  const coccoc = /^(www\.)?coccoc\.com$/;
  if (!((google.test(host) && path === '/search') ||
        (bing.test(host) && /^\/(images\/|videos\/|news\/|shop\/)?search$/.test(path)) ||
        (host === 'search.brave.com' && /^\/(search|images|videos|news)$/.test(path)) ||
        (duck.test(host) && (/^\/(html|lite)\/?$/.test(path) || (path === '/' && new URLSearchParams(location.search).has('q')))) ||
        (coccoc.test(host) && /^\/search\/?$/.test(path)))) return;

  // Start from the title link. A single Google wrapper may contain several
  // independent results, so never hide such a wrapper as a unit.
  const selectors = {
    google: ['#search h3, #rso h3, #main h3, .MjjYud h3, .g h3, .tF2Cxc h3', '.tF2Cxc, .Ww4FFb, .g, .MjjYud, .ezO2md, .Gx5Zad, [data-sokoban-container]'],
    bing: ['.b_algo h2 a[href], .b_algo h3 a[href]', '.b_algo'],
    duckduckgo: ['a[data-testid="result-title-a"], article[data-testid="result"] h2 a[href], a.result__a, a.result-link', 'article[data-testid="result"], .result, .web-result, tr'],
    brave: ['.snippet a.result-header, .snippet a.heading-serpresult, .snippet .snippet-title a, .snippet a:has(.snippet-title, .title, h3), .snippet h3 a, .snippet .result-header a', '.snippet'],
    coccoc: ['h2 a[href], h3 a[href], a[href]:has(h2, h3), .result-title a, a.result-title, .result__title a', 'article, .result, .web-result, .search-result, [data-testid="result"], [class*="organic-result"]'],
  };

  function destination(link) {
    try {
      let url = new URL(link.href);
      const p = url.searchParams;
      if (google.test(url.hostname) && url.pathname === '/goto') {
        // Google also serves opaque redirects. Use the visible citation,
        // without following the redirect or sending the token elsewhere.
        const citation = link.querySelector('cite')?.textContent.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
        const name = citation?.split(/[\s›»·]/)[0];
        if (!name) return url;
        url = new URL(/^https?:\/\//i.test(name) ? name : 'https://' + name);
      } else if (google.test(url.hostname) && url.pathname === '/url') url = new URL(p.get('url') || p.get('q'));
      else if (google.test(url.hostname) && url.pathname === '/imgres') url = new URL(p.get('imgrefurl'));
      else if (duck.test(url.hostname) && /^\/l\/?$/.test(url.pathname)) url = new URL(p.get('uddg'));
      else if (bing.test(url.hostname) && url.pathname === '/ck/a') {
        const u = p.get('u') || '';
        url = new URL(u.startsWith('a1') ? atob(u.slice(2).replace(/-/g, '+').replace(/_/g, '/')) : u);
      } else if (coccoc.test(url.hostname) && p.has('url')) url = new URL(p.get('url'));
      if (/^https?:$/.test(url.protocol) && url.hostname !== host) return url;
    } catch {
      // Placeholder or malformed link. Revisit when its href changes.
    }
    return null;
  }

  function install({ engine, domains, cc, message }) {
    if (!selectors[engine] || !domains?.length) return;
    const [titles, cards] = selectors[engine];
    const allowed = new Set(domains.map(d => new URL('https://' + d).hostname));
    function matches(url, card, title) {
      const domain = url.hostname.replace(/\.$/, '');
      if (cc === 'cn') {
        // Inspect the result, not the search UI's language or translated controls.
        const vi = /^vi([-_]|$)/i;
        if (vi.test(title.lang) || vi.test(card.lang) || /^\/vi(?:[-_]vn)?(?:\/|$)/i.test(url.pathname)) return false;
        const text = title.textContent.normalize('NFC');
        if (!/\p{Script=Han}/u.test(text) && /[ăđơưàáâèéêìíòóôùúý\u1ea0-\u1ef9]/iu.test(text)) return false;
      }
      for (let suffix = domain; suffix; suffix = suffix.slice(suffix.indexOf('.') + 1)) {
        if (allowed.has(suffix)) return true;
        if (!suffix.includes('.')) break;
      }
      return false;
    }

    const hidden = new Map();
    const notice = document.createElement('p');
    notice.setAttribute('data-tyran-search-empty', '');
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'margin:16px 0;padding:12px 16px;border:1px solid;border-radius:10px;font:14px/1.5 system-ui;color:inherit';
    notice.textContent = message;
    let scheduled;
    function refresh() {
      clearTimeout(scheduled);
      scheduled = null;
      const rejected = new Map();
      const kept = new Set();
      const remove = new Set();
      for (const title of document.querySelectorAll(titles)) {
        const link = title.closest('a[href]') || title.querySelector('a[href]');
        if (!link || link.closest('nav, [role=navigation], body > header, body > footer')) continue;
        const url = destination(link);
        if (!url) continue;
        const card = link.closest(cards) || link;
        if (matches(url, card, title)) {
          kept.add(card);
          continue;
        }
        if (!rejected.has(card)) rejected.set(card, []);
        rejected.get(card).push(link);
      }
      for (const [card, links] of rejected) {
        if (kept.has(card) || card.querySelector('form, nav, [role=navigation]')) {
          for (const link of links) remove.add(link);
          continue;
        }
        remove.add(card);
        // DuckDuckGo Lite puts the snippet and citation in the following rows.
        if (engine === 'duckduckgo' && card.tagName === 'TR') {
          for (let row = card.nextElementSibling; row?.querySelector('.result-snippet, .link-text'); row = row.nextElementSibling) remove.add(row);
        }
      }
      // SPA updates sometimes reuse an existing result for a different URL.
      for (const [el, previous] of hidden) {
        if (remove.has(el)) continue;
        el.style.setProperty('display', ...previous);
        hidden.delete(el);
      }
      for (const el of remove) {
        if (hidden.has(el)) continue;
        hidden.set(el, [el.style.display, el.style.getPropertyPriority('display')]);
        el.style.setProperty('display', 'none', 'important');
      }
      if (kept.size || !remove.size) notice.remove();
      else if (!notice.isConnected) {
        const first = remove.values().next().value;
        (first.closest('table, ol, ul') || first).before(notice);
      }
    }
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      // Background tabs and occluded windows may never get an animation frame.
      scheduled = setTimeout(refresh, 60);
    });
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributeFilter: ['href', 'lang'] });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh, { once: true });
    refresh();
  }

  require('electron').ipcRenderer.invoke('search:filter').then(config => {
    if (config) install(config);
  }).catch(() => {}); // The frame may be gone by the time main replies.
})();
