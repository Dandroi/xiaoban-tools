/* home.js 的离线测试：未知状态不误报、提醒派生、快捷操作走统一入口。
 * 跑法：node /workspace/phone-tools/test/home-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

function El(tag){
  const el = {
    tag: tag, id: '', className: '', innerHTML: '', children: [], _cls: {},
    classList: { toggle(){}, contains(){ return false; }, add(){}, remove(){} },
    appendChild(c){ return c; }, addEventListener(){}, removeChild(){}
  };
  return el;
}
const roots = {};
global.window = global;
global.localStorage = { getItem: () => null, setItem(){}, removeItem(){} };
global.document = {
  createElement: El, addEventListener(){}, querySelectorAll: () => [],
  getElementById(id){ return roots[id] || null; }
};

let pass = 0, fail = 0;
function ok(name, cond){
  if(cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

eval(fs.readFileSync(path.join(P, 'core.js'), 'utf8'));
eval(fs.readFileSync(path.join(P, 'store.js'), 'utf8'));
eval(fs.readFileSync(path.join(P, 'home.js'), 'utf8'));

XB.cfg = () => ({ buttons: [
  { icon: '✂', title: '截屏', cmd: 'true' },
  { icon: '⏭', title: '下一首', cmd: 'true' }
] });

roots.homeBody = El('div');
const Home = window.Home;
Home.mount(El('div'));
const html = () => roots.homeBody.innerHTML;

/* 1) 服务没连上：最高优先级，只报这条，不列一堆子项 */
XB.online = false;
Home.render();
ok('没连上 → 高优先级故障卡', /服务没连上/.test(html()));
ok('没连上时不误报「都正常」', !/没有要处理的事/.test(html()));

/* 2) 连上了 + 所有数据都是 idle：不误报任何故障；场景显示日常 */
XB.online = true;
XB.store.set('scene', { status: 'ok', data: { state: 'idle' } });
Home.render();
ok('idle 状态不误报提醒', /没有要处理的事/.test(html()));
ok('没启用过场景 → 日常模式', /日常模式/.test(html()));
ok('空闲时也不把 idle 当成服务挂了', !/服务没起/.test(html()));

/* 3) 场景 active + 下载活动 + 下载出错 */
XB.store.set('scene', { status: 'ok', data: { state: 'active', sceneId: 'game' } });
XB.store.set('download', { status: 'ok', data: {
  numActive: 2, numWaiting: 0, numStopped: 3, speed: 8.2 * 1048576, errs: 1,
  top: { name: 'a.zip', pct: 65 }
} });
Home.render();
ok('场景显示当前激活的游戏模式', /游戏模式/.test(html()) && /已生效/.test(html()));
ok('下载活动 → 进度提醒', /正在下载 · 2 个任务 65%/.test(html()));
ok('下载出错 → 错误提醒', /1 个下载出错/.test(html()));

/* 4) 服务体检有没起的 */
XB.store.set('health', { status: 'ok', data: { okN: 5, total: 6, up: { '9999': true, '7913': true, '8420': true, '8894': true, '6800': true, '9090': false } } });
Home.render();
ok('服务有没起的 → 提醒', /1 个服务没起/.test(html()));

/* 5) 梯子 3 天后到期 */
const d = new Date(Date.now() + 3 * 86400000);
const ds = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
XB.store.set('proxy', { status: 'ok', data: { ok: true, expire: ds, flow: '剩余流量：82.6 GB', node: '日本 01' } });
Home.render();
ok('梯子快到期 → 提醒', /梯子 3 天后到期/.test(html()));
ok('流量汇总显示出来', /82\.6 GB/.test(html()));

/* 6) AI 余额汇总 */
XB.store.set('ai', { status: 'ok', data: { text: '¥36.80 · 100%', n: 2 } });
Home.render();
ok('AI 余额显示', /¥36\.80/.test(html()));

/* 7) 快捷操作：走统一入口 XB.actions.execute(i)，不自己拼命令 */
ok('快捷按钮在首页渲染出来', /截屏/.test(html()) && /下一首/.test(html()));
ok('快捷按钮调统一入口', /XB\.actions\.execute\(0\)/.test(html()) && /XB\.actions\.execute\(1\)/.test(html()));
ok('首页没有直接调 XB.sh', !/XB\.sh\(/.test(html()));

/* 8) proxy 失败（error/无数据）不误报到期 */
XB.store.set('proxy', { status: 'error', data: null, error: '没读到 Clash' });
Home.render();
ok('代理没数据时不误报到期', !/到期/.test(html()));

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
