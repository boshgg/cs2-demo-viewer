(() => {
  'use strict';
  const language = document.documentElement.lang === 'en' ? 'en' : 'zh';
  const scriptDirectory = new URL('.', document.currentScript.src).pathname;
  const base = language === 'en' ? scriptDirectory.slice(0, -3) : scriptDirectory;
  const preference = 'cs2-viewer-language-v1';
  const target = lang => {
    const url = new URL(location.href);
    url.pathname = base + (lang === 'en' ? 'en/' : '') + url.pathname.slice(scriptDirectory.length);
    if (lang === 'zh') url.searchParams.set('lang', 'zh');
    else url.searchParams.delete('lang');
    return url;
  };
  try {
    if (language === 'en' || new URL(location.href).searchParams.get('lang') === 'zh') {
      localStorage.setItem(preference, language);
    }
    else if (localStorage.getItem(preference) === 'en') {
      location.replace(target('en'));
      return;
    }
  } catch { /* The language-specific links also work without browser storage. */ }

  const catalog = window.ReplayEnglish || {};
  const exact = value => typeof value === 'string' && Object.hasOwn(catalog, value) ? catalog[value] : value;
  let phrases;
  function text(value) {
    if (language !== 'en' || typeof value !== 'string') return value;
    if (Object.hasOwn(catalog, value)) return catalog[value];
    if (!/[\u3400-\u9fff]/.test(value)) return value;
    if (!phrases) {
      const escape = key => key.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
      phrases = new RegExp(Object.keys(catalog).sort((a, b) => b.length - a.length).map(escape).join('|'), 'g');
    }
    return value.replace(phrases, match => catalog[match] ?? match);
  }
  window.ReplayI18n = Object.freeze({language, text, exact, sampleQuery: language === 'en' ? '?lang=en' : ''});
  document.addEventListener('DOMContentLoaded', () => {
    for (const link of document.querySelectorAll('.viewer-language a[data-viewer-lang]')) {
      const next = link.dataset.viewerLang;
      link.href = target(next).href;
      link.addEventListener('click', event => {
        const url = target(next);
        link.href = url.href;
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (next === language) return;
        document.dispatchEvent(new CustomEvent('viewer-language-change', {detail: url}));
        try { localStorage.setItem(preference, next); } catch {}
        location.assign(url);
      });
    }
  });
})();
