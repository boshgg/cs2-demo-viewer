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

test('offline language navigation stays under the mounted viewer and preserves replay links', () => {
  for (const page of ['', 'analysis.html', 'statistics.html', 'insights.html']) {
    for (const language of ['zh', 'en']) {
      const current = language === 'en' ? 'en/' : '';
      const next = current ? '' : 'en/';
      const query = '?demo=local-1&round=7#evidence';
      const href = scope + current + page + query;
      const storage = new Map(), events = {}, picker = {setAttribute(){},add(){},addEventListener:(t,f)=>events[t]=f};
      let destination;
      const context = {
        URL, Option:class {}, CustomEvent:class {}, window:{}, location:{href,assign:url => {destination=url.href;}},
        localStorage:{getItem:key=>storage.get(key),setItem:(k,v)=>storage.set(k,v)},
        document:{
          documentElement:{lang:language === 'en' ? 'en' : 'zh-CN'}, currentScript:{src:scope+current+'lang.js'},
          addEventListener:(t,f)=>events[t]=f, dispatchEvent(){}, querySelector:()=>({after(){}}),createElement:()=>picker
        }
      };
      vm.runInNewContext(langScript,context);
      events.DOMContentLoaded();
      picker.value = language === 'en' ? 'zh' : 'en';
      events.change();
      assert.equal(destination, scope + next + page + query);
    }
  }
});
