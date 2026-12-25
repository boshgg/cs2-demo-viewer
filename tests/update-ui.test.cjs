const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const script = fs.readFileSync(path.join(__dirname, '../web/update.js'), 'utf8');

// Drive the actual deferred script, replacing only the DOM, local API and clock.
function fixture({lang = 'zh-CN', hosted = false, hostname = '127.0.0.1'} = {}) {
  class Element {
    dataset = {};
    style = {setProperty: (key, value) => { this.style[key] = value; }};
    nodes = {};
    querySelector(name) { return this.nodes[name] ||= new Element(); }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(name, fn) { this[name] = fn; }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const calls = [], replies = [], timers = new Map();
  let timer = 0;
  const app = {calls, replies, timers, reloads: 0};
  const document = {
    documentElement: {lang},
    createElement: () => new Element(),
    querySelector: () => ({after(t) { app.trigger = t; }}),
    body: {append(d) { app.dialog = d; }}
  };
  app.get = name => app.dialog.querySelector('.u004-' + name);
  app.tick = async () => {
    const entry = timers.entries().next().value;
    assert.ok(entry, 'expected a pending callback');
    timers.delete(entry[0]);
    await entry[1].fn();
    return entry[1].ms;
  };
  vm.runInNewContext(script, {
    document, window: {ReplayHosted: hosted, matchMedia: () => ({matches: true})},
    location: {protocol: 'http:', hostname, reload() { app.reloads++; }},
    setTimeout(fn, ms) { timers.set(++timer, {fn, ms}); return timer; },
    clearTimeout(id) { timers.delete(id); },
    AbortSignal,
    async fetch(url, opts) {
      calls.push({url, ...opts});
      await Promise.resolve();
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      if (!reply) throw new Error('unexpected request: ' + url);
      return {ok: !reply.code, status: reply.code || 200, json: async () => reply};
    }
  });
  return app;
}
const settle = () => new Promise(setImmediate);
const info = (status, changes = {}) => ({status, supported:true, platform:'windows/amd64',
  current:'4.19.0', token:'process-A', ...changes});
const release = (status, changes) => info(status, {latest:'4.20.0', total:10485760, ...changes});

test('hosted, remote and unsupported builds never offer or check for updates', async () => {
  for (const opts of [{hosted:true}, {hostname:'other.example'}]) {
    const page = fixture(opts);
    assert.equal(page.calls.length, 0);
    assert.equal(page.trigger, undefined);
  }
  const local = fixture();
  local.replies.push({supported:false});
  await settle();
  assert.equal(local.calls.length, 1);
  assert.equal(local.trigger, undefined);
  assert.equal(local.timers.size, 0);
});

test('a background check only advertises a release and never silently installs it', async () => {
  const p = fixture();
  const notes = '<img src=x onerror=alert(1)>';
  p.replies.push(info('idle'), info('checking'), release('available', {notes}));
  await settle();
  await p.tick();
  assert.equal(p.get('check').disabled, true);
  await p.tick();
  assert.equal(p.calls[1].url, '/api/update/check');
  assert.equal(p.calls[1].headers['X-Viewer-Update'], 'process-A');
  assert.deepEqual(JSON.parse(p.calls[1].body), {auto:true});
  assert.equal(p.calls.some(c => c.url.endsWith('install')), false);
  assert.equal(p.trigger.dataset.ready, 'true');
  assert.equal(p.get('notes').textContent, notes);
  assert.equal(p.get('file').textContent.includes('Windows x64'), true);
  assert.ok(!p.dialog.open);
  p.trigger.click();
  assert.equal(p.dialog.open, true);
  assert.equal(p.get('btn').disabled, false);
  assert.match(p.get('hint').textContent, /重启/);
  p.get('close').click();
  assert.equal(p.dialog.open, false);
  p.replies.push(release('available'));
  assert.equal(await p.tick(), 21600000);
});

test('a single click installs exactly the advertised release and waits for the restarted Viewer', async () => {
  const p = fixture({lang:'en', hostname:'localhost'});
  const mac = {platform:'darwin/arm64'};
  p.replies.push(release('available', mac), release('downloading', {...mac, received:5242880}),
    release('installing', mac), new Error('connection reset'), new Error('restart'),
    {app:'cs2-local-viewer', version:'4.20.0'});
  await settle();
  assert.match(p.get('file').textContent, /Apple Silicon/);
  p.trigger.click();
  p.get('btn').click();
  p.get('btn').click();
  await settle();
  assert.equal(p.calls.length, 2);
  assert.equal(p.calls[1].url, '/api/update/install');
  assert.equal(p.calls[1].redirect, 'error');
  assert.equal(p.calls[1].mode, 'same-origin');
  assert.equal(p.calls[1].referrerPolicy, 'origin');
  assert.equal(p.calls[1].headers['X-Viewer-Update'], 'process-A');
  assert.deepEqual(JSON.parse(p.calls[1].body), {version:'4.20.0'});
  assert.equal(p.get('btn').disabled, true);
  assert.equal(p.get('pct').textContent, '50%');
  assert.equal(p.dialog.dataset.state, 'run');
  await p.tick();
  assert.match(p.get('live').textContent, /Installing/);
  await p.tick();
  await p.tick();
  assert.equal(p.calls.at(-1).url, '/api/health');
  assert.equal(p.reloads, 0);
  await p.tick();
  assert.equal(p.dialog.dataset.state, 'fold');
  await p.tick();
  assert.equal(p.dialog.dataset.state, 'done');
  await p.tick();
  assert.equal(p.reloads, 1);
});

test('restarting the previous version shows rollback and uses the new process token on retry', async () => {
  const p = fixture();
  p.replies.push(release('restarting'), {app:'cs2-local-viewer', version:'4.19.0'},
    info('idle', {token:'process-B'}), info('current', {token:'process-B'}));
  await settle();
  await p.tick();
  assert.match(p.get('live').textContent, /恢复旧版/);
  assert.equal(p.reloads, 0);
  p.get('check').click();
  await settle();
  assert.deepEqual(JSON.parse(p.calls.at(-1).body), {});
  assert.equal(p.calls.at(-1).headers['X-Viewer-Update'], 'process-B');
  assert.equal(p.get('live').textContent, '已是最新版本。');
});

test('HTTP conflicts surface the busy state and allow a fresh manual check', async () => {
  const p = fixture({lang:'en'});
  p.replies.push(release('available'), info('error', {code:409, error:'busy'}),
    release('available', {platform:'darwin/amd64'}));
  await settle();
  p.get('btn').click();
  await settle();
  assert.match(p.get('live').textContent, /library is busy/);
  assert.equal(p.get('btn').hidden, true);
  p.get('check').click();
  await settle();
  assert.match(p.get('file').textContent, /Intel/);
  assert.equal(p.get('btn').disabled, false);
});

test('offline startup retries after the check interval without opening the dialog', async () => {
  const p = fixture();
  p.replies.push(info('error', {error:'network'}), info('error', {error:'network'}), release('available'));
  await settle();
  await p.tick();
  assert.equal(p.get('btn').hidden, true);
  assert.equal(await p.tick(), 21600000);
  assert.equal(p.trigger.dataset.ready, 'true');
  assert.ok(!p.dialog.open);
  assert.deepEqual(JSON.parse(p.calls.at(-1).body), {auto:true});
});
