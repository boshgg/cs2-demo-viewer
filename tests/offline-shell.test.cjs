const {test}=require('node:test');
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
function worker(online) {
  const scope='https://example.test/viewer/', handlers={}, cached=new Response('installed bundle');
  const sandbox={viewerRelease:'next', URL, Request, Response, self:{registration:{scope},addEventListener:(type,fn)=>handlers[type]=fn},
    caches:{match:async()=>cached}, fetch:async()=>{if(!online)throw Error('offline');return new Response('deployed version');}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/offline-shell.js'),'utf8'),sandbox);
  return path=>{let res;handlers.fetch({request:new Request(scope+path),respondWith:r=>{res=r}});return res;};
}
test('online pages and workers follow deployment, offline reload uses installed bundle, private API bypasses cache',async()=>{
  assert.equal(await (await worker(true)('statistics.html?demo=one')).text(),'deployed version');
  assert.equal(await (await worker(false)('hosted-config.js')).text(),'installed bundle');
  assert.equal(worker(false)('api/demos/private'),undefined);
});
