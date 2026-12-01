(() => {
  'use strict';
  const language = document.documentElement.lang === 'en' ? 'en' : 'zh';
  const scriptDirectory = new URL('.', document.currentScript.src).pathname;
  const base = language === 'en' ? scriptDirectory.slice(0, -3) : scriptDirectory;
  const preference = 'cs2-viewer-language-v1';
  const target = lang => {
    const url = new URL(location.href);
    url.pathname = base + (lang === 'en' ? 'en/' : '') + url.pathname.slice(scriptDirectory.length);
    return url;
  };
  try {
    if (language === 'en') localStorage.setItem(preference, 'en');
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
    const nav = document.querySelector('.app-topbar .app-nav');
    if (!nav) return;
    const picker = document.createElement('select');
    picker.className = 'viewer-language';
    picker.setAttribute('aria-label', language === 'en' ? 'Interface language' : '界面语言');
    for (const [id, label, lang] of [['zh', '简体中文', 'zh-CN'], ['en', 'English', 'en']]) {
      const option = new Option(label, id);
      option.lang = lang;
      picker.add(option);
    }
    picker.value = language;
    picker.addEventListener('change', () => {
      const url = target(picker.value);
      document.dispatchEvent(new CustomEvent('viewer-language-change', {detail: url}));
      try { localStorage.setItem(preference, picker.value); } catch {}
      location.assign(url);
    });
    nav.after(picker);
  });
})();
