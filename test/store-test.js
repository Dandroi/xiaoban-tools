/* store.js 的离线测试：状态总线 + Provider（TTL / 并发去重 / 失败保留旧数据）。
 * 跑法：node /workspace/phone-tools/test/store-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

global.window = global;
global.document = { getElementById: () => null, createElement: () => ({}), addEventListener(){}, querySelectorAll: () => [] };
const mem = {};
global.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };

eval(fs.readFileSync(path.join(P, 'core.js'), 'utf8'));
eval(fs.readFileSync(path.join(P, 'store.js'), 'utf8'));

let pass = 0, fail = 0;
function ok(name, cond){
  if(cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const call = (id, force) => new Promise(res => XB.provider.refresh(id, force, (e, d) => res({ e, d })));

(async function(){
  /* ---- store ---- */
  ok('没设置过的状态是 idle', XB.store.get('k').status === 'idle');
  XB.store.set('k', { status: 'ok', data: { n: 1 }, updatedAt: 1 });
  ok('set 之后能读出来', XB.store.get('k').data.n === 1);

  let got = 0, lastId = '';
  const unsub = XB.store.sub((id, st) => { got++; lastId = id; });
  XB.store.set('k', { data: { n: 2 } });
  ok('订阅者收到更新', got === 1 && lastId === 'k');
  unsub();
  XB.store.set('k', { data: { n: 3 } });
  ok('取消订阅后不再收到', got === 1 && XB.store.get('k').data.n === 3);

  /* ---- provider: TTL ---- */
  let fetches = 0;
  XB.provider.register('one', { ttl: 1000, fetch(done){ fetches++; done(null, { v: fetches }); } });
  const r1 = await call('one', false);
  ok('第一次拉到数据', !r1.e && r1.d.v === 1 && fetches === 1);
  const r2 = await call('one', false);
  ok('TTL 内不重复拉', fetches === 1 && r2.d.v === 1);
  const r3 = await call('one', true);
  ok('force 会重拉', fetches === 2 && r3.d.v === 2);

  /* ---- provider: 并发去重 ---- */
  let n2 = 0;
  XB.provider.register('slow', { ttl: 0, fetch(done){ n2++; setTimeout(() => done(null, { v: n2 }), 20); } });
  const [a, b, c] = await Promise.all([call('slow', true), call('slow', true), call('slow', true)]);
  ok('并发三个请求只发一次', n2 === 1);
  ok('三个回调都拿到同一份结果', a.d.v === 1 && b.d.v === 1 && c.d.v === 1);

  /* ---- provider: 失败保留旧数据 ---- */
  let mode = 'ok';
  XB.provider.register('flaky', {
    ttl: 0,
    fetch(done){
      if(mode === 'ok') done(null, { v: 10 });
      else if(mode === 'warn') done('boom');
      else done('boom2');
    }
  });
  let r = await call('flaky', true);
  ok('先成功一次', r.e == null && XB.store.get('flaky').status === 'ok');

  mode = 'warn';
  r = await call('flaky', true);
  const st1 = XB.store.get('flaky');
  ok('失败但有旧数据 → stale，不是 error', st1.status === 'stale' && st1.data.v === 10);
  ok('error 字段带原因', /boom/.test(st1.error));

  /* 从没成功过的 provider 失败 → error（不是 stale） */
  XB.provider.register('dead', { ttl: 0, fetch(done){ done('nope'); } });
  await call('dead', true);
  ok('没旧数据失败 → error', XB.store.get('dead').status === 'error' && XB.store.get('dead').data == null);

  /* fetch 里抛异常也要能收尾 */
  XB.provider.register('thrower', { ttl: 0, fetch(){ throw new Error('kaboom'); } });
  await call('thrower', true);
  ok('fetch 抛错被接住', XB.store.get('thrower').status === 'error' && /kaboom/.test(XB.store.get('thrower').error));

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  process.exit(fail ? 1 : 0);
})();
