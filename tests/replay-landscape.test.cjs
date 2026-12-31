const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../web/replay-landscape.js'),'utf8');
const html = fs.readFileSync(require.resolve('../web/index.html'),'utf8');

// Small DOM fixture. Preserve object identity so replacing or cloning a live
// slider, picker or control when rotating is observable in these tests.
function mount(horizontal = false) {
  const elements = new Map(), pending = new Set(), watches = [], sizes = [];
  class Node {
    constructor(key, parent) {
      this.key = key;
      this.events = {};
      this.children = [];
      this.textContent = '';
      this.attrs = new Map();
      const classes = new Set();
      this.classList = {
        contains: k => classes.has(k),
        add: k => { classes.add(k); changed(this); },
        toggle: (k, value = !classes.has(k)) => {
          if (value !== classes.has(k)) {
            if (value) classes.add(k); else classes.delete(k);
            changed(this);
          }
          return value;
        },
        remove: (...keys) => { for (const k of keys) classes.delete(k); changed(this); }
      };
      if (key) elements.set(key, this);
      parent?.append(this);
    }
    addEventListener(k, fn) { this.events[k] = fn; }
    setAttribute(k,v) { this.attrs.set(k,v); }
    getAttribute(k) { return this.attrs.get(k); }
    focus() { this.focused=true; }
    click() { this.events.click?.({detail:1}); flush(); }
    querySelector(k) { return elements.get(k) || null; }
    get firstElementChild() { return this.children[0]; }
    remove() {
      const p = this.parentElement;
      if (p) p.children.splice(p.children.indexOf(this),1);
      this.parentElement = null;
    }
    insertBefore(node, before) {
      node.remove();
      const i=before ? this.children.indexOf(before) : this.children.length;
      assert.notEqual(i,-1);
      this.children.splice(i,0,node);
      node.parentElement = this;
    }
    append(...items) { for (const n of items) this.insertBefore(n,null); }
    prepend(...items) { for (const n of items.reverse()) this.insertBefore(n,this.firstElementChild); }
    before(n) { this.parentElement.insertBefore(n,this); }
    after(n) { const p=this.parentElement; p.insertBefore(n,p.children[p.children.indexOf(this)+1]); }
    replaceWith(n) { this.before(n); this.remove(); }
    tree() { return [this.key,...this.children.map(n=>n.tree())]; }
  }
  function changed(n) { for (const w of watches) if (w.nodes.has(n)) pending.add(w); }
  function flush() {
    for (let i=0;pending.size;++i) {
      assert.ok(i<10,'observer must settle even when the replay is empty');
      const jobs=[...pending]; pending.clear();
      for (const job of jobs) job.fn();
    }
  }
  const get = k=>elements.get(k);
  const add = (p,items)=>items.split(' ').forEach(k=>new Node(k,p));
  const body=new Node('body');
  add(body,'.app-topbar .replay-toolbar .viewer-layout .rounds-bar #native-play-note .native-play-feedback .playback-main #wide-stash #wide-tray .replay-library-inner #settings-panel #review-drawer');
  add(get('.replay-toolbar'),'#view-switch .match-clock #demo-label');
  add(body,'#warning-box');
  add(get('.viewer-layout'),'#map-stage #match-search #empty-state #loading-state #score-ct #score-t');
  add(get('.rounds-bar'),'#round-strip');
  add(get('.playback-main'),'.transport .round-timeline-wrap .playback-tools');
  add(get('.transport'),'#previous-round #backward #play-button #forward #next-round #speed-select');
  add(get('.round-timeline-wrap'),'#round-timeline');
  add(get('.playback-tools'),'#focus-mode #round-select');
  add(get('#wide-stash'),'#wide-round #wide-score #wide-nav');
  add(get('#wide-nav'),'#wide-toggle');
  add(get('#wide-score'),'#wide-ct #wide-t');
  add(get('#wide-tray'),'#wide-content');
  add(get('.replay-library-inner'),'#replay-library-directory .directory-picker .replay-library-view .replay-library-toolbar #replay-library-folder-note #replay-library-message .replay-library-list-heading #replay-library-expansion-controls #replay-library-list');
  for(const id of ['#wide-tray','#loading-state','#settings-panel','#review-drawer']) get(id).hidden=true;
  get('.playback-main').clientWidth=568;
  get('#focus-mode').events.click=()=>body.classList.toggle('focus-mode');
  get('#round-timeline').value='29.55';
  const initial=body.tree(), media=new Node(), doc=new Node();
  media.matches=horizontal;
  Object.assign(doc,{body,getElementById:k=>get('#'+k),createElement:()=>new Node(),createComment:()=>new Node()});
  class MutationObserver {
    constructor(fn) { this.fn=fn; this.nodes=new Set(); watches.push(this); }
    observe(n) { this.nodes.add(n); }
    disconnect() { this.nodes.clear(); }
  }
  class ResizeObserver {
    constructor(fn) { this.fn=fn; }
    observe() { sizes.push(this.fn); }
    disconnect() { sizes.length=0; }
  }
  function rotate(v) { media.matches=v; media.events.change(); flush(); }
  function resize(w) { get('.playback-main').clientWidth=w; sizes.forEach(fn=>fn()); flush(); }
  vm.runInNewContext(source,{window:{dispatchEvent(){}},document:doc,matchMedia:()=>media,MutationObserver,ResizeObserver,Event});
  flush();
  return {get,body,initial,rotate,resize,changed,flush,doc};
}

test('rotating a match reuses the original controls and restores their exact order',()=>{
  const {get,body,initial,rotate,resize}=mount();
  const slider=get('#round-timeline'), select=get('#round-select');
  assert.deepEqual(body.tree(),initial);
  for (let i=0;i<3;i++) {
    rotate(true);
    assert.equal(select.parentElement,get('#wide-round'));
    assert.equal(get('#warning-box').parentElement,get('#wide-content'));
    assert.equal(get('#demo-label').parentElement,get('#map-stage'));
    assert.equal(get('#backward').parentElement,get('.playback-tools'));
    resize(844);
    assert.equal(get('#backward').parentElement,get('.transport'));
    resize(610);
    assert.equal(get('#forward').parentElement,get('.playback-tools'));
    get('#wide-toggle').click();
    assert.equal(get('#wide-tray').hidden,false);
    rotate(false);
    assert.equal(get('#wide-tray').hidden,true);
    assert.equal(get('.viewer-layout').inert,false);
    assert.equal(slider.value,'29.55');
    assert.deepEqual(body.tree(),initial);
  }
});
test('a direct landscape load settles, allows opening the empty menu, then closes it on import',()=>{
  const {get,body,changed,flush}=mount(true);
  assert.ok(body.classList.contains('wide-idle'));
  get('#wide-toggle').click();
  assert.equal(get('#wide-toggle').getAttribute('aria-expanded'),'true');
  get('#loading-state').hidden=false;
  changed(get('#loading-state')); flush();
  assert.equal(get('#wide-tray').hidden,true);
  get('#loading-state').hidden=get('#empty-state').hidden=true;
  changed(get('#empty-state')); flush();
  assert.ok(!body.classList.contains('wide-idle'));
});
test('score updates and temporary 3D lineups do not overwrite the 2D focus preference',()=>{
  const {get,body,flush,changed}=mount(true);
  get('#empty-state').hidden=true;
  get('#score-ct').textContent='12'; changed(get('#score-ct'));
  get('#wide-score').click();
  assert.equal(get('#wide-ct').textContent,'12');
  assert.ok(body.classList.contains('focus-mode'));
  body.classList.toggle('scene-mode',true); flush();
  get('#wide-score').click();
  assert.ok(body.classList.contains('wide-lineups'));
  assert.equal(get('#wide-score').getAttribute('aria-pressed'),'true');
  body.classList.toggle('scene-mode',false); flush();
  assert.ok(!body.classList.contains('wide-lineups'));
  assert.ok(body.classList.contains('focus-mode'));
});
test('landscape markup preserves a single live control set and both language catalogs',()=>{
  const en=require('../web/locales/replay.en.json');
  for(const id of ['round-select','round-timeline','play-button','view-switch','wide-score','wide-toggle','wide-tray']) {
    assert.equal(html.split('id="'+id+'"').length,2);
  }
  for(const phrase of ['打开回放菜单','关闭回放菜单','回放菜单','显示或收起双方名单']) assert.ok(en[phrase]);
  assert.ok(html.includes('viewport-fit=cover'));
});
