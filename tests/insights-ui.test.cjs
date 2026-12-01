const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../web/insights.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, '../web/insights.js'), 'utf8');
const settle = () => new Promise(setImmediate);

function element(tagName = 'div') {
  const handlers = new Map();
  return {
    tagName, children: [], value: '', textContent: '', dataset: {}, classList: { toggle() {} },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this[name] = value; },
    focus() { this.focused = true; },
    contains(child) { return this.children.includes(child); },
    showModal() { this.open = true; },
    close() { this.open = false; this.fire('close'); },
    get options() { return this.children; },
    get selectedOptions() { return this.children.slice(0, 1); },
    set innerHTML(value) { assert.fail('Untrusted API content must render as text'); },
    addEventListener(type, handler) { handlers.set(type, handler); },
    fire(type, event = {}) { return handlers.get(type)({ preventDefault() {}, target: this, ...event }); }
  };
}

const systemConfig = { configured: true, model: 'system', endpoint: 'https://system.example' };

async function startPage(config = systemConfig, device = {}) {
  const inputs = Object.fromEntries([...html.matchAll(/\sid="([^"]+)"/g)].map(match => [match[1], element()]));
  const get = id => inputs[id];
  const window = element();
  const page = element();
  window.ReplayI18n = device.i18n;
  const preferences = device.preferences || new Map();
  const credentials = device.credentials || new Map();
  window.localStorage = { getItem: key => preferences.get(key), setItem: (key, value) => preferences.set(key, value) };
  const copied = [];
  const chartScopes = [];
  window.InsightsCharts = { render(container, report, scope) {
    chartScopes.push(scope);
    container.replaceChildren(element('figure'));
  } };
  const payloads = [];
  let reply;
  const sample = { synthetic: true, players: [], teams: [], matches: [{ demoId: 'sample', map: 'de_mirage', roundCount: 3 }] };
  const ok = data => ({ ok: true, json: async () => data });
  const api = async (url, options) => {
    if (url === '/api/library/demos') return ok({ demos: [] });
    if (url === '/api/insights/config') return ok(await config);
    const data = JSON.parse(options.body);
    if (url === '/api/insights/credential') {
      if (device.credentialRequest) return ok(await device.credentialRequest(data));
      const scope = data.provider + '|' + data.baseUrl;
      if (data.action === 'save') credentials.set(scope, data.apiKey);
      if (data.action === 'delete') credentials.delete(scope);
      return ok({ saved: credentials.has(scope) });
    }
    payloads.push({ url, data, signal: options.signal });
    if (url === '/api/insights/evidence') return ok(sample);
    if (url === '/api/insights/ask') {
      // Deliberately resolve even after abort. A stale reply must not repaint the page.
      return new Promise(resolve => { reply = result => resolve(ok({ evidence: sample, ...result })); });
    }
    throw new Error('unexpected request ' + url);
  };
  vm.runInNewContext(script, { document: { ...page, getElementById: get, createElement: element, createDocumentFragment: element },
    window, URL, URLSearchParams, AbortController, location: { pathname:device.pathname, search: device.transfer ? '?tactics=1' : '?demo=sample' },
    sessionStorage: device.session || { getItem: () => JSON.stringify(device.transfer), removeItem() {} },
    FileReader: class {
      readAsDataURL(file) {
        Promise.resolve(file.data).then(value => { this.result = value; this.onload(); }, () => this.onerror());
      }
    },
    Image: class {
      set src(value) {
        if (value === 'invalid') return this.onerror();
        this.naturalWidth = value === 'too-wide' ? 8193 : 12;
        this.naturalHeight = 8;
        this.onload();
      }
    },
    navigator: { clipboard: { writeText: async value => copied.push(value) } }, fetch: api });
  await settle();
  if (!get('question').value) get('question').value = 'Which rounds should we review?';
  get('question').fire('input');
  const set = (id, value) => {
    get(id).value = value;
    get(id).fire(id === 'provider' ? 'change' : 'input');
  };
  return { get, set, payloads, window, page, chartScopes, copied, reply: answer => reply({ answer }), replyParts: result => reply(result) };
}

test('tactical handoff keeps evidence and links when the reviewer edits the question', async () => {
  const transfer = {ids:['sample'],title:'Mirage · CT 开局',evidence:'命中 3 / 3 个回合',
    links:[{id:'sample',name:'样本',round:2,start:41}]};
  const {get,set,payloads,reply} = await startPage(systemConfig,{transfer});
  assert.equal(get('tactical-evidence-panel').hidden,false);
  assert.equal(get('tactical-evidence-title').textContent,transfer.title);
  assert.match(get('tactical-evidence-links').children[0].children[0].href,/demo=sample&round=2&t=41/);
  set('provider','server');
  set('question','哪一局最值得看？');
  const sent=get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.question,'哪一局最值得看？');
  assert.equal(payloads.at(-1).data.tacticalContext,transfer.evidence);
  reply('R2');
  await sent;
  get('tactical-evidence-use').checked=false;
  const next=get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.tacticalContext,undefined);
  reply('done');
  await next;
});

test('English reviews preserve the original question, player names and model answer', async () => {
  const {get, set, payloads, replyParts, window} = await startPage();
  window.ReplayI18n = {language:'en', text: value => value.replaceAll('合成示例', 'Synthetic sample')};
  set('provider', 'server');
  set('question', 'Review 合成示例 in round 3');
  const pending = get('analysis-form').fire('submit');
  const payload = payloads.at(-1).data;
  assert.equal(payload.language, 'en');
  assert.equal(payload.question, 'Review 合成示例 in round 3');
  replyParts({answer:'合成示例 won the round.', imageWarning:'合成示例', evidence:{
    matches:[], teams:[], players:[{id:'1',name:'合成示例'}], notes:['合成示例'], spatial:{method:'合成示例'}
  }});
  await pending;
  assert.equal(get('answer').textContent, '合成示例 won the round.');
  assert.equal(get('image-warning').textContent, 'Synthetic sample');
  const details = JSON.parse(get('evidence-json').textContent);
  assert.equal(details.players[0].name, '合成示例');
  assert.deepEqual(details.notes, ['Synthetic sample']);
  assert.equal(details.spatial.method, 'Synthetic sample');
});

test('hosted AI receives the review language and unmodified player question', async () => {
  const hosted = require('../web/hosted-insights.js');
  for (const language of ['en', 'zh']) {
    const result = await hosted.ask({baseUrl:'https://example.test/v1', model:'mock', question:'分析 Player A', language},
      {}, undefined, async (_, options) => {
        const {messages} = JSON.parse(options.body);
        assert.match(messages[0].content, language === 'en' ? /in English unless/ : /in Chinese unless/);
        assert.match(messages[1].content, /分析 Player A/);
        return Response.json({choices:[{message:{content:'未翻译的回答'}}]});
      });
    assert.equal(result.answer, '未翻译的回答');
  }
});

test('language switch restores the match selection and question without storing credentials', async () => {
  const storage = new Map();
  const session = {getItem:key => storage.get(key) ?? null, setItem:(key,v) => storage.set(key,v), removeItem:key => storage.delete(key)};
  const before = await startPage(systemConfig,{i18n:{language:'zh', text:s=>s}, session, pathname:'/insights.html'});
  before.set('question','选手 A in round 3?');
  before.set('api-key','draft-key-must-stay-private');
  before.page.fire('viewer-language-change',{detail:{pathname:'/en/insights.html'}});
  assert.equal(storage.size, 1);
  assert.ok(![...storage.values()][0].includes('draft-key-must-stay-private'));
  const after = await startPage(systemConfig,{i18n:{language:'en', text:s=>s}, session, pathname:'/en/insights.html'});
  assert.equal(after.get('question').value,'选手 A in round 3?');
  assert.equal(after.get('use-sample')['aria-pressed'],'true');
  assert.equal(storage.size, 0);
});

test('custom connection keys are cleared when switching destination and on page exit', async () => {
  const { get, set, payloads, reply, window } = await startPage();
  set('provider', 'custom');
  assert.ok(!get('base-url').readOnly && !get('base-url').disabled);
  assert.equal(get('ask').disabled, true);
  set('base-url', 'http://remote.example/v1');
  set('model-name', 'match-analysis');
  assert.equal(get('ask').disabled, true);
  set('base-url', 'http://127.0.0.1:11434/v1');
  await settle();
  assert.equal(get('ask').disabled, false);
  set('base-url', 'https://first.example/v1');
  set('api-key', 'test-only');
  set('base-url', 'https://second.example/v1');
  await settle();
  assert.equal(get('api-key').value, '');
  assert.match(get('destination').textContent, /second\.example/);
  const done = get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.baseUrl, 'https://second.example/v1');
  assert.equal(payloads.at(-1).data.apiKey, '');
  const markup = '<img src="x" onerror="throw 1">';
  reply(markup);
  await done;
  assert.equal(get('answer').textContent, markup);
  set('api-key', 'second-test-only');
  window.fire('pagehide');
  assert.equal(get('api-key').value, '');
});

test('late model responses cannot reveal answers after leaving the selected match scope', async () => {
  const { get, payloads, reply } = await startPage();
  const done = get('analysis-form').fire('submit');
  assert.equal(get('provider').value, 'server');
  assert.equal(get('provider-fields').hidden, true);
  assert.deepEqual(payloads.at(-1).data.demoIds, ['sample']);
  assert.equal(payloads.at(-1).data.apiKey, undefined);
  assert.equal(payloads.at(-1).data.model, undefined);
  assert.equal(payloads.at(-1).data.baseUrl, undefined);
  get('use-sample').fire('click');
  reply('Answer for the previous match');
  await done;
  assert.equal(get('result').hidden, true);
  assert.equal(get('answer').textContent, '');
  assert.equal(get('ask').disabled, true);
});

test('official connections fill the address and model and only send the selected provider key', async () => {
  const { get, set, payloads, reply } = await startPage({ configured: false });
  const selector = html.match(/<select\b[^>]*\bid="provider"[^>]*>([\s\S]*?)<\/select>/)[1];
  const options = [...selector.matchAll(/<option\b[^>]*\bvalue="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(options.sort(), ['custom', 'deepseek', 'glm', 'server']);
  assert.equal(get('provider').value, 'glm');
  for (const [provider, address, next] of [
    ['glm', /^https:\/\/open\.bigmodel\.cn\/api\/paas\/v4\/?$/, 'deepseek'],
    ['deepseek', /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/, 'custom']
  ]) {
    assert.equal(get('provider').value, provider);
    assert.match(get('base-url').value, address);
    assert.ok(get('base-url').readOnly || get('base-url').disabled);
    assert.ok(get('model-name').value.trim());
    assert.ok(!get('model-name').readOnly && !get('model-name').disabled);
    assert.equal(get('api-key').value, '');
    assert.equal(get('ask').disabled, true);
    const previousRequests = payloads.length;
    await get('analysis-form').fire('submit');
    assert.equal(payloads.length, previousRequests);

    set('model-name', provider + '-account-model');
    set('api-key', provider + '-test-key');
    assert.equal(get('ask').disabled, false);
    const pending = get('analysis-form').fire('submit');
    const request = payloads.at(-1);
    assert.equal(request.url, '/api/insights/ask');
    assert.match(request.data.baseUrl, address);
    assert.equal(request.data.model, provider + '-account-model');
    assert.equal(request.data.apiKey, provider + '-test-key');
    set('provider', next);
    assert.equal(request.signal.aborted, true);
    assert.equal(get('api-key').value, '');
    reply('Previous provider response');
    await pending;
    assert.equal(get('answer').textContent, '');
    assert.equal(get('result').hidden, true);
  }
  assert.equal(get('base-url').value, '');
  assert.ok(!get('base-url').readOnly && !get('base-url').disabled);
});

test('a delayed system configuration reply preserves the manually selected provider and key', async () => {
  let resolveConfig;
  const config = new Promise(resolve => { resolveConfig = resolve; });
  const { get, set } = await startPage(config);
  set('provider', 'deepseek');
  set('api-key', 'deepseek-test-key');
  resolveConfig(systemConfig);
  await settle();
  assert.equal(get('provider').value, 'deepseek');
  assert.equal(get('api-key').value, 'deepseek-test-key');
  assert.match(get('destination').textContent, /api\.deepseek\.com/);
  set('provider', 'server');
  assert.equal(get('api-key').value, '');
  assert.match(get('destination').textContent, /system\.example/);
});

const thumbnail = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ioAAAAASUVORK5CYII=';

function child(parent, tag) { return parent.children.find(item => item.tagName === tag); }

test('image-only replies can be viewed and saved; changing scope clears the open image and local chart', async () => {
  const { get, payloads, chartScopes, replyParts } = await startPage();
  assert.deepEqual([...chartScopes[0].demoIds], ['sample']);
  assert.equal(get('charts-panel').hidden, false);
  assert.equal(get('image-output-option').hidden, false);
  get('image-output').checked = true;
  get('image-output').fire('change');
  const pending = get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.imageOutput, true);
  replyParts({ answer: '', images: [{ url: thumbnail, alt: '图 1' }] });
  await pending;
  assert.equal(get('result').hidden, false);
  assert.equal(get('answer').hidden, true);
  const figure = get('image-gallery').children[0];
  assert.equal(child(figure, 'figcaption').textContent, '图 1');
  const img = child(figure, 'img');
  assert.equal(img.src, thumbnail);
  img.fire('load');
  assert.equal(img.hidden, false);
  const actions = child(figure, 'div');
  assert.equal(actions.hidden, false);
  assert.equal(child(actions, 'a').href, thumbnail);
  assert.match(child(actions, 'a').download, /\.png$/);
  child(actions, 'button').fire('click');
  assert.equal(get('image-viewer').open, true);
  assert.equal(child(get('viewer-content'), 'img').src, thumbnail);
  get('use-sample').fire('click');
  assert.equal(get('image-viewer').open, false);
  assert.equal(get('image-gallery').children.length, 0);
  assert.equal(get('viewer-content').children.length, 0);
  assert.equal(get('local-charts').children.length, 0);
  assert.equal(get('charts-panel').hidden, true);
});

test('remote images wait for explicit loading, isolate credentials and keep accompanying text when a link fails', async () => {
  const { get, set, payloads, replyParts, copied } = await startPage({ configured: false });
  assert.equal(get('image-output-option').hidden, true);
  set('api-key', 'mock-glm-key');
  const remote = 'https://cdn.example/report.png?signature=temporary';
  const pending = get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.imageOutput, undefined);
  replyParts({ answer: '文字分析', imageWarning: '部分配图不可用。', images: [
    { url: thumbnail, alt: '一' }, { url: remote, alt: '<b>二</b>' },
    { url: 'javascript:alert(1)' }, { url: 'data:image/svg+xml;base64,AAAA' }, { url: 'https://key@cdn.example/path' }
  ] });
  await pending;
  assert.equal(get('answer').textContent, '文字分析');
  assert.equal(get('image-warning').textContent, '部分配图不可用。');
  assert.equal(get('image-gallery').children.length, 2);
  const external = get('image-gallery').children[1];
  const img = child(external, 'img'), load = child(external, 'button');
  assert.equal(img.src, undefined);
  assert.equal(img.alt, '<b>二</b>');
  assert.equal(img.referrerPolicy, 'no-referrer');
  assert.equal(img.crossOrigin, 'anonymous');
  assert.match(child(external, 'p').textContent, /cdn\.example/);
  assert.doesNotMatch(child(external, 'p').textContent, /signature|mock-glm-key/);
  load.fire('click');
  assert.equal(img.src, remote);
  img.fire('error');
  assert.equal(load.hidden, false);
  assert.match(child(external, 'p').textContent, /无法加载/);
  assert.equal(get('answer').textContent, '文字分析');
  const copy = external.children.find(item => item.textContent === '复制图片链接');
  assert.equal(copy.hidden, false);
  await copy.fire('click');
  assert.deepEqual(copied, [remote]);
});

test('switching away from a custom image model aborts the request and ignores its late images', async () => {
  const { get, set, payloads, replyParts } = await startPage();
  set('provider', 'custom');
  set('base-url', 'https://vendor.example/v1');
  set('model-name', 'image-capable');
  await settle();
  get('image-output').checked = true;
  const pending = get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.imageOutput, true);
  set('provider', 'deepseek');
  assert.equal(payloads.at(-1).signal.aborted, true);
  assert.equal(get('image-output').checked, false);
  assert.equal(get('image-output-option').hidden, true);
  replyParts({ images: [{ url: thumbnail }] });
  await pending;
  assert.equal(get('image-gallery').children.length, 0);
  assert.equal(get('result').hidden, true);
});

test('saved keys survive page reload, remain private to the endpoint, and can be removed', async () => {
  const device = { preferences: new Map(), credentials: new Map() };
  const setup = await startPage({ configured: false }, device);
  setup.set('provider', 'custom');
  setup.set('base-url', 'https://team.example/groups/a');
  setup.set('model-name', 'vision-match');
  setup.set('api-key', 'fixture-credential');
  await setup.get('save-key').fire('click');
  assert.equal(setup.get('api-key').value, '');
  assert.equal(setup.get('forget-key').hidden, false);
  assert.doesNotMatch([...device.preferences.values()].join(''), /fixture-credential/);
  const page = await startPage(systemConfig, device);
  assert.equal(page.get('provider').value, 'custom');
  assert.equal(page.get('model-name').value, 'vision-match');
  assert.equal(page.get('api-key').value, '');
  assert.equal(page.get('forget-key').hidden, false);
  const ask = page.get('analysis-form').fire('submit');
  const { data } = page.payloads.at(-1);
  assert.equal(data.useSavedKey, true);
  assert.equal(data.apiKey, undefined);
  assert.equal(data.provider, 'custom');
  page.reply('reviewed'); await ask;
  page.set('base-url', 'https://team.example/groups/b'); await settle();
  assert.equal(page.get('forget-key').hidden, true);
  page.set('base-url', data.baseUrl); await settle();
  await page.get('forget-key').fire('click');
  assert.equal(page.get('forget-key').hidden, true);
  assert.equal(device.credentials.size, 0);
});

test('a typed key is remembered after a successful review; stale lookups never re-enable another destination', async () => {
  const device = { credentials: new Map() };
  const page = await startPage({ configured: false }, device);
  page.set('provider', 'deepseek');
  page.set('api-key', 'fixture-success');
  const done = page.get('analysis-form').fire('submit');
  page.reply('ok'); await done;
  assert.equal(device.credentials.get('deepseek|https://api.deepseek.com'), 'fixture-success');
  assert.equal(page.get('api-key').value, '');
  let resolveFirst;
  const delayed = await startPage({ configured: false }, { credentialRequest: data =>
    data.baseUrl.includes('first.example') ? new Promise(resolve => { resolveFirst = resolve; }) : { saved: false } });
  delayed.set('provider', 'custom');
  delayed.set('base-url', 'https://first.example');
  delayed.set('base-url', 'https://second.example');
  await settle(); resolveFirst({ saved: true }); await settle();
  assert.equal(delayed.get('forget-key').hidden, true);
});

test('selecting and pasting images previews them locally and sends only remaining images with the question', async () => {
  const { get, payloads, reply } = await startPage();
  const file = (name, suffix) => ({ name, type: 'image/png', size: 12, data: thumbnail + suffix });
  get('question').value = '';
  get('question').fire('input');
  assert.equal(get('ask').disabled, true);
  const calls = payloads.length;
  await get('input-image-files').fire('change', { target: { files: [file('位置.png', 'one'), file('道具.png', 'two')] } });
  let intercepted = false;
  await get('question').fire('paste', { clipboardData: { files: [] }, preventDefault() { intercepted = true; } });
  assert.equal(intercepted, false);
  await get('question').fire('paste', { clipboardData: { files: [file('截图.png', 'three')] }, preventDefault() { intercepted = true; } });
  assert.equal(intercepted, true);
  assert.equal(get('input-image-list').children.length, 3);
  const second = get('input-image-list').children[1];
  assert.equal(second.children[0].children[0].src, thumbnail + 'two');
  second.children[0].fire('click');
  assert.equal(get('image-viewer').open, true);
  get('image-viewer').close();
  second.children[2].fire('click');
  assert.equal(get('input-image-list').children.length, 2);
  assert.equal(get('ask').disabled, false);
  assert.equal(get('question').required, false);
  assert.match(get('destination').textContent, /2 张图片/);
  assert.equal(payloads.length, calls);
  const pending = get('analysis-form').fire('submit');
  assert.deepEqual(payloads.at(-1).data.inputImages, [thumbnail + 'one', thumbnail + 'three']);
  assert.match(payloads.at(-1).data.question, /图片/);
  assert.equal(payloads.at(-1).data.imageOutput, undefined);
  assert.equal(get('input-image-list').children[0].children[2].disabled, true);
  reply('看图完成');
  await pending;
  assert.match(get('result-context').textContent, /附图 2 张/);
});

test('image validation enforces file, batch and dimension limits without dropping accepted attachments', async () => {
  const { get } = await startPage();
  const mib = 1024 * 1024;
  const file = (name, size, data = thumbnail, type = 'image/png') => ({ name, type, size, data });
  const add = (...files) => get('input-image-files').fire('change', { target: { files } });
  await add(file('bad.svg', 1, 'x', 'image/svg+xml'), file('large.png', 6*mib+1), file('zero.png', 0), file('corrupt.png', 1, 'invalid'), file('wide.png', 1, 'too-wide'));
  const status = get('input-image-status').textContent;
  for (const name of ['bad.svg', 'large.png', 'zero.png', 'corrupt.png', 'wide.png']) assert.ok(status.includes(name));
  assert.equal(get('input-image-list').children.length, 0);
  await add(file('a.png',6*mib), file('b.png',6*mib), file('c.png', 1));
  assert.match(get('input-image-status').textContent, /合计/);
  get('input-image-list').children[0].children[2].fire('click');
  await add(file('c.png',1), file('d.png',1), file('e.png',1), file('f.png',1));
  assert.equal(get('input-image-list').children.length, 4);
  assert.match(get('input-image-status').textContent, /4 张/);
});

test('an unfinished file read blocks sending and cannot resurrect an attachment removed from the draft', async () => {
  const { get, payloads, reply } = await startPage();
  let finish;
  const file = { type: 'image/png', size: 1, name: 'pending.png', data: new Promise(resolve => { finish = resolve; }) };
  const reading = get('input-image-files').fire('change', { target: { files: [file] } });
  assert.equal(get('ask').disabled, true);
  const calls = payloads.length;
  await get('analysis-form').fire('submit');
  assert.equal(payloads.length, calls);
  get('input-image-list').children[0].children[2].fire('click');
  finish(thumbnail);
  await reading;
  assert.equal(get('ask').disabled, false);
  assert.equal(get('input-image-list').children.length, 0);
  const done = get('analysis-form').fire('submit');
  assert.equal(payloads.at(-1).data.inputImages, undefined);
  reply('文字回复');
  await done;
});
