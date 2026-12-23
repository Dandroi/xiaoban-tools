/* ch.js 的离线测试：极简 DOM stub，验证注册 tab / 渲染卡片 / 增删改 / 打开链接。
 * 跑法：node /workspace/phone-tools/test/ch-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

const els = {};
const store = {};
function mk(id){
  if(!els[id]) els[id] = {
    id, innerHTML:'', textContent:'', value:'', className:'',
    classList:{ add(){}, remove(){}, toggle(){} },
    addEventListener(){}, blur(){}, appendChild(){},
    setAttribute(){}, querySelector(){return null}, querySelectorAll(){return []}
  };
  return els[id];
}

global.window = global;
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
global.document = {
  hidden:false,
  getElementById: mk,
  createElement: t => mk('el:' + t),
  querySelectorAll: () => [],
  addEventListener(){},
};
let opened = [];
global.Native = { openUrl(u){ opened.push(u); } };

const opened2 = [];
global.XB = {
  tabs: [],
  $: mk,
  esc: s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c])),
  toast(){}, onConnect(){}, onConfig(){},
  openSheet(html){ els.__sheet = els.__sheet || mk('sheet'); els.__sheet.innerHTML = html; },
  closeSheet(){},
  sh(cmd, cb){ opened2.push(cmd); cb && cb({code:0, out:'', err:''}); },
  tab(d){ XB.tabs.push(d); }
};

require(path.join(P, 'ch.js'));

let fail = 0;
function ok(name, cond, extra){ console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond ? '' : '  ' + (extra||''))); if(!cond) fail++; }

const tab = XB.tabs.find(t => t.id === 'ch');
ok('注册了 ch tab', !!tab && tab.label === '渠道');
ok('tab 有 mount', !!(tab && tab.mount));

const root = mk('tab-ch');
tab.mount(root);
const box = mk('chList');
ok('渲染出渠道列表', box.innerHTML.includes('GetPlus') && box.innerHTML.includes('小羊Plus'));
ok('至少 4 个候选渠道', (box.innerHTML.match(/class="site"/g) || []).length >= 4);
ok('带「打开官网」按钮', box.innerHTML.includes('打开官网'));

CH.open(0);
ok('打开第一个渠道走 Native.openUrl', opened[0] === 'https://www.getplus.ai', opened[0]);

CH.edit(-1);
const sh = els.__sheet.innerHTML;
ok('添加面板有 5 个输入框', (sh.match(/<input/g) || []).length === 5);
mk('cName').value = '测试渠道'; mk('cUrl').value = 'https://example.com';
mk('cPrice').value = '¥100/月'; mk('cTag').value = '测试'; mk('cNote').value = '备注';
els.cName = mk('cName'); els.cUrl = mk('cUrl'); els.cPrice = mk('cPrice'); els.cTag = mk('cTag'); els.cNote = mk('cNote');
CH.save(-1);
ok('保存后列表多一项', (box.innerHTML.match(/class="site"/g) || []).length >= 7 && box.innerHTML.includes('测试渠道'));
ok('写进 localStorage', (store.xb_ch_v1 || '').includes('测试渠道'));

const before = (JSON.parse(store.xb_ch_v1)).length;
CH.del(before - 1);
ok('删掉后少一项', (JSON.parse(store.xb_ch_v1)).length === before - 1);

console.log(fail ? `\n${fail} 项失败` : '\n全过');
process.exit(fail ? 1 : 0);
