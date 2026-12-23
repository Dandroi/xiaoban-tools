/* core.js 配置热更新的离线测试：坏 JSON 不覆盖旧配置、没变不重复触发 hook、节流。
 * 跑法：node /workspace/phone-tools/test/config-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

global.window = global;
const mem = {};
global.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
global.document = { getElementById: () => null, createElement: () => ({}), addEventListener(){}, querySelectorAll: () => [] };

let raw = '';
global.Native = { fetchConfig(){ return raw; } };

eval(fs.readFileSync(path.join(P, 'core.js'), 'utf8'));

let pass = 0, fail = 0;
function ok(name, cond){
  if(cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

let hooks = 0;
XB.onConfig(function(){ hooks++; });

raw = '{"buttons":[{"title":"A"}],"version":1}';
XB.loadConfig();
ok('第一次加载成功', XB.cfg().buttons[0].title === 'A' && hooks === 1);

XB.loadConfig();
ok('配置没变不重复触发 hook', hooks === 1);

raw = '这不是 JSON';
XB.loadConfig();
ok('坏 JSON 不覆盖旧配置', XB.cfg().buttons[0].title === 'A' && hooks === 1);

raw = '{"buttons":[{"title":"B"}],"version":2}';
XB.loadConfig();
ok('新配置生效并触发 hook', XB.cfg().buttons[0].title === 'B' && hooks === 2);

raw = '';
XB.loadConfig();
ok('拉不到配置时保留上一份', XB.cfg().buttons[0].title === 'B');

XB._cfgAt = 0;                       /* 模拟刚加载过 */
const a = XB.refreshConfig(60000);
XB._cfgAt = Date.now();
const b = XB.refreshConfig(60000);
ok('refreshConfig 节流生效', b === false);

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
