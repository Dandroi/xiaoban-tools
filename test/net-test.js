/* net.js 的离线测试：极简 DOM stub + 假 Clash 输出，验证解析和渲染不崩。
 * 跑法：node /workspace/phone-tools/test/net-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

/* ---------- DOM ---------- */
const els = {};
function mk(id){
  if(!els[id]) els[id] = {
    id, innerHTML:'', textContent:'', value:'', className:'',
    style:{}, classList:{ add(){}, remove(){}, toggle(){} },
    addEventListener(){}, appendChild(){}, removeChild(){}, select(){},
    setAttribute(){}, querySelector(){return null}, querySelectorAll(){return []}
  };
  return els[id];
}
global.window = global;
global.document = {
  getElementById: mk,
  createElement: t => mk('el:' + t + ':' + Math.random()),
  querySelectorAll: () => [],
  execCommand: () => true,
  body: { appendChild(){}, removeChild(){} }
};

/* ---------- XB 桩 ---------- */
const hooks = { connect: [], config: [] };
const shCalls = [];
let shellReply = '';
global.XB = {
  tabs: [], activeTab: '',
  $: mk,
  esc: s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c])),
  toast(){}, onConnect(fn){ hooks.connect.push(fn); }, onConfig(fn){ hooks.config.push(fn); },
  tab(d){ XB.tabs.push(d); },
  sh(cmd, cb){ shCalls.push(cmd); cb({ code:0, out: shellReply, err:'' }); },
  openSheet(html){ els.sheetHtml = html; },
  closeSheet(){}
};
global.Native = { openUrl(u){ els.opened = u; } };
const store = {};
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};

/* ---------- 载入模块 ---------- */
eval(fs.readFileSync(path.join(P, 'core.js'), 'utf8'));   /* core 会重建 XB，所以桩要放在它后面 */
let healthReply = null;
XB.sh = (cmd, cb) => {
  shCalls.push(cmd);
  const out = (/generate_204/.test(cmd) && healthReply) ? healthReply : shellReply;
  cb({ code:0, out, err:'' });
};
XB.toast = () => {};
XB.openSheet = html => { els.sheetHtml = html; };
XB.closeSheet = () => {};
eval(fs.readFileSync(path.join(P, 'net.js'), 'utf8'));

/* ---------- 假数据 ---------- */
const FAKE = [
  '"name":"GLOBAL","now":"DIRECT"',
  '"name":"故障转移-多刷新订阅","now":"剩余流量：50 GB"',
  '"name":"环球网络","now":"日本🇯🇵-原生IP-03-1倍"',
  '"name":"自动选择","now":"日本🇯🇵-三网精品优化-11-3倍"',
  '"name":"🌐 官网:sub.universalnetwork.online","now":"日本🇯🇵-三网精品优化-09-3倍"',
  '##',
  '"套餐到期：2027-01-08"',
  '"剩余流量：50 GB"',
  '"距离下次重置剩余：31 天"',
  '##',
  '   109 "proxy":"环球网络"',
  '   105 "proxy":"DIRECT"'
].join('\n');

let pass = 0, fail = 0;
function ok(cond, name){
  if(cond){ pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}

/* ---------- 1. 读 + 渲染 ---------- */
console.log('读 Clash 状态');
shellReply = FAKE;
els.netBody = mk('netBody');
els.netCard = mk('netCard');
XB.net.mount(mk('netSlot'));
const html = els.netBody.innerHTML;

ok(/环球网络/.test(html), '显示主用组名');
ok(/日本🇯🇵-原生IP-03-1倍/.test(html), '显示当前节点');
ok(/1 倍/.test(html) && !/3 倍/.test(html), '倍率取到 1 倍，不会误显示成自动选择组的 3 倍');
ok(/2027-01-08/.test(html), '显示到期日');
ok(/50 GB/.test(html), '显示剩余流量');
ok(/31 天后重置/.test(html), '显示重置倒计时');
ok(/universalnetwork\.online/.test(html), '从「官网:」组名里抠出域名');
ok(store.xb_proxy_last === 'sub.universalnetwork.online', '域名落进 localStorage 做兜底');

/* ---------- 2. 高倍率提示 ---------- */
console.log('主用组落到 3 倍节点时');
shellReply = FAKE.replace('"name":"环球网络","now":"日本🇯🇵-原生IP-03-1倍"',
                          '"name":"环球网络","now":"日本🇯🇵-三网精品优化-09-3倍"');
XB.net.refresh();
ok(/3 倍/.test(els.netBody.innerHTML), '倍率跟着变');
ok(/tag warn/.test(els.netBody.innerHTML), '高倍率会给黄标');

/* ---------- 3. Clash 没开 ---------- */
console.log('Clash 没开');
shellReply = '';
XB.net.refresh();
ok(/Clash/.test(els.netBody.innerHTML) && /再试一次/.test(els.netBody.innerHTML), 'Clash 没开时给提示 + 重试按钮');

/* ---------- 4. 体检 ---------- */
console.log('体检');
shellReply = FAKE;
XB.net.refresh();
healthReply = [
  'https://www.google.com/generate_204 204 0.812',
  'https://www.youtube.com 200 1.578',
  'https://chatgpt.com 200 6.358'
].join('\n');
XB.net.check();
const h2 = els.netBody.innerHTML;
ok(/Google 0\.8s/.test(h2), 'Google 耗时');
ok(/YouTube 1\.6s/.test(h2), 'YouTube 耗时');
ok(/ChatGPT 6\.4s/.test(h2), 'ChatGPT 耗时');
ok(/mid/.test(h2), '超过 3 秒标成中间档');

/* ---------- 5. 台账 ---------- */
console.log('台账');
XB.net.edit(-1);
mk('nfName').value = '小黑屋';
mk('nfRole').value = 'backup';
mk('nfSite').value = 'https://hei.example.com';
mk('nfExp').value = '2026-12-20';
mk('nfNote').value = '月付 12 块';
XB.net.save(-1);
let list = JSON.parse(store.xb_proxy_v1);
ok(list.length === 1 && list[0].name === '小黑屋', '存进 localStorage');

shellReply = FAKE;
XB.net.refresh();
ok(/小黑屋/.test(els.netBody.innerHTML), '台账显示在列表里');
ok(/2026-12-20 到期/.test(els.netBody.innerHTML), '显示到期日');

XB.net.openItem(0);
ok(els.opened === 'https://hei.example.com', '点打开会起浏览器');

XB.net.del(0);
ok(JSON.parse(store.xb_proxy_v1).length === 0, '删掉');

/* ---------- 6. 命令长什么样 ---------- */
console.log('发出去的 shell');
const readCmd = shCalls[0];
ok(/\/proxies \| grep -o/.test(readCmd), '读 proxies');
ok(/providers\/proxies/.test(readCmd), '读 providers');
ok(/\/rules/.test(readCmd), '读 rules');
const checkCmd = shCalls.find(c => /generate_204/.test(c));
ok(/mixed-port/.test(checkCmd), '体检时从 /configs 取端口，不写死 7890');

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
