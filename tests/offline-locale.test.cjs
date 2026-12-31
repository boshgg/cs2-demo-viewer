const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const scope = 'https://viewer.example/viewer/';
const shell = fs.readFileSync(require.resolve('../web/offline-shell.js'), 'utf8');
const langScript = fs.readFileSync(require.resolve('../web/lang.js'), 'utf8');

test('installed shell serves both page languages and one copy of CSS, radar and WASM without a network', async () => {
  const events = {}, saved = new Map();
  const pages = ['', 'analysis.html', 'statistics.html', 'insights.html'];
  const scripts = ['lang.js', 'hosted-config.js', 'offline-worker.js'];
  const shared = ['navigation.css', 'offline-parser.wasm', 'offline-go.js', 'maps/de_mirage.png', 'maps/manifest.json'];
  const entries = [...pages, ...scripts, ...[...pages, ...scripts].map(p => 'en/' + p), ...shared];
  const href = path => new URL(path,scope).href;
  const cache = {
    keys:async () => [...saved.keys()].map(url => new Request(url)),
    addAll:async requests => {
      for (const req of requests) saved.set(req.url, new Response(req.url));
    },
    match:async url => saved.get(String(url))?.clone()
  };
  let connected = true;
  vm.runInNewContext(shell, {
    viewerRelease:'next', URL, Request, Response,
    self:{registration:{scope}, addEventListener:(type, fn) => events[type] = fn, skipWaiting:() => {}},
    caches:{open:async () => cache, match:url => cache.match(url)},
    fetch:async url => {
      if (!connected) throw new Error('offline');
      assert.equal(String(url), href('offline-assets.json'));
      return Response.json(entries);
    }
  });
  let installing;
  events.install({waitUntil:promise => { installing = promise; }});
  await installing;
  connected = false;
  function load(path) {
    let response;
    events.fetch({request:new Request(href(path)), respondWith:r => response = r});
    return response;
  }
  for (const base of ['', 'en/']) {
    for (const path of [...pages, ...scripts]) {
      assert.equal(await (await load(base + path + '?demo=local-1')).text(), href(base + path));
    }
    for (const path of shared) {
      assert.equal(await (await load(base + path)).text(), href(path));
    }
  }
  assert.equal(load('api/demos/private'), undefined);
});

function loadLanguagePage(href, language, remembered) {
  const location = new URL(href), preferences = new Map(), ready = [], changes = [];
  const preferenceKey = 'cs2-viewer-language-v1';
  if (remembered) preferences.set(preferenceKey, remembered);
  let assigned, redirected;
  location.assign = value => { assigned = new URL(value, href); };
  location.replace = value => { redirected = new URL(value, href); };
  const links = ['zh', 'en'].map(code => {
    const page = location.pathname.slice((language === 'en' ? '/viewer/en/' : '/viewer/').length);
    const fallback = scope + (code === 'en' ? 'en/' + page : page + '?lang=zh');
    const listeners = new Map();
    return {
      dataset:{viewerLang:code}, href:fallback,
      addEventListener:(type, fn) => listeners.set(type, fn),
      click(options = {}) {
        const event = {button:0, currentTarget:this, target:this, defaultPrevented:false, ...options};
        event.preventDefault = () => { event.defaultPrevented = true; };
        listeners.get('click')?.(event);
        return event;
      }
    };
  });
  const context = {
    URL, URLSearchParams, location,
    localStorage:{getItem:k => preferences.get(k) ?? null, setItem:(k,v) => preferences.set(k,v)},
    CustomEvent:class { constructor(type, {detail}) { this.type = type; this.detail = detail; } },
    document:{
      documentElement:{lang:language === 'en' ? 'en' : 'zh-CN'}, readyState:'loading',
      currentScript:{src:new URL('lang.js', href).href},
      addEventListener:(type,fn) => { if (type === 'DOMContentLoaded') ready.push(fn); },
      querySelectorAll:() => links,
      dispatchEvent(event) {
        if (event.type === 'viewer-language-change') {
          changes.push(event);
          // The replay workspace adds its current playback time before navigating.
          event.detail.searchParams.set('t','35.5');
        }
        return true;
      }
    }
  };
  context.window = context;
  vm.runInNewContext(langScript, context);
  for (const fn of ready) fn();
  return {
    links, changes, get assigned(){return assigned;}, get redirected(){return redirected;},
    get remembered(){return preferences.get(preferenceKey);}
  };
}

test('language links preserve page, demo, round and hash in either direction', () => {
  for (const page of ['', 'analysis.html', 'statistics.html', 'insights.html']) {
    for (const source of ['zh', 'en']) {
      const next = source === 'zh' ? 'en' : 'zh';
      const base = scope + (source === 'en' ? 'en/' : '');
      const state = loadLanguagePage(base + page + '?demo=local-1&round=7#evidence', source);
      const link = state.links.find(item => item.dataset.viewerLang === next);
      const event = link.click();
      const destination = state.assigned || (!event.defaultPrevented && new URL(link.href));
      assert.ok(destination, 'The click must navigate');
      assert.equal(destination.pathname, '/viewer/' + (next === 'en' ? 'en/' : '') + page);
      assert.equal(destination.searchParams.get('demo'), 'local-1');
      assert.equal(destination.searchParams.get('round'), '7');
      assert.equal(destination.searchParams.get('t'), '35.5');
      assert.equal(destination.hash, '#evidence');
      assert.equal(state.remembered, next);
      assert.equal(state.changes.length, 1);
    }
  }
});

test('explicit Chinese wins over stored English, while a plain entry restores English', () => {
  const direct = loadLanguagePage(scope + 'analysis.html?demo=a&lang=zh#evidence', 'zh', 'en');
  assert.equal(direct.redirected, undefined);
  assert.equal(direct.remembered, 'zh');
  const restored = loadLanguagePage(scope + 'analysis.html?demo=a#evidence', 'zh', 'en');
  assert.equal(restored.redirected?.href, scope + 'en/analysis.html?demo=a#evidence');
});

test('modified clicks follow native links with context and leave the current tab alone', () => {
  for (const modifier of [{ctrlKey:true}, {metaKey:true}, {shiftKey:true}, {altKey:true}, {button:1}]) {
    const state = loadLanguagePage(scope + 'en/analysis.html?demo=a&round=7#evidence', 'en', 'en');
    const link = state.links.find(item => item.dataset.viewerLang === 'zh');
    assert.equal(link.click(modifier).defaultPrevented, false);
    assert.equal(state.assigned, undefined);
    assert.equal(state.changes.length, 0);
    assert.equal(state.remembered, 'en');
    const target = new URL(link.href);
    assert.equal(target.pathname, '/viewer/analysis.html');
    assert.equal(target.searchParams.get('lang'), 'zh');
    assert.equal(target.searchParams.get('demo'), 'a');
    assert.equal(target.searchParams.get('round'), '7');
    assert.equal(target.hash, '#evidence');
  }
});
