/* dl.js 的离线测试：极简 DOM stub + 真的解析 XB.sh 发出去的 base64 命令。
 * 跑法：node /workspace/phone-tools/test/dl-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

const els = {};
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
const listeners = [];
global.document = {
  hidden:false,
  getElementById: mk,
  createElement: t => mk('el:' + t),
  querySelectorAll: () => [],
  addEventListener(){},
};
global.btoa = s => Buffer.from(s, 'binary').toString('base64');
global.unescape = global.unescape || (s => s);
global.confirm = () => true;

/* ---------- 装 XB 桩 ---------- */
const sent = [];
let reply = null;          /* (method) => result */
global.XB = {
  tabs: [], activeTab: '',
  $: mk,
  esc: s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c])),
  toast(){}, onConnect(){}, onConfig(){},
  tab(d){ XB.tabs.push(d); },
  sh(cmd, cb){
    sent.push(cmd);
    const m = cmd.match(/echo ([A-Za-z0-9+/=]+) \| base64 -d/);
    const body = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
    const arr = body.map(r => {
      const res = reply ? reply(r.method, r.params) : null;
      if(res instanceof Error) return { id:r.id, jsonrpc:'2.0', error:{ message:res.message } };
      return { id:r.id, jsonrpc:'2.0', result:res };
    });
    cb({ code:0, out: JSON.stringify(arr), err:'' });
  }
};

require(path.join(P, 'dl.js'));

let fail = 0;
function ok(name, cond, extra){ console.log((cond ? '  ✓ ' : '  ✗ ') + name + (cond ? '' : '  ' + (extra||''))); if(!cond) fail++; }

const tab = XB.tabs.find(t => t.id === 'dl');
ok('注册了 dl tab', !!tab && tab.label === '下载');
ok('排在 5 个 tab 的位置可查', XB.tabs.length >= 1);

/* ---------- 挂载 ---------- */
tab.mount(mk('tab-dl'));
ok('添加框画出来了', /id=\"dlUrl\"/.test(mk('tab-dl').innerHTML) && /id=\"dlAdd\"/.test(mk('tab-dl').innerHTML));

/* ---------- 空列表 ---------- */
reply = (m) => {
  if(m === 'aria2.getGlobalStat') return { numActive:'0', numWaiting:'0', numStopped:'0', downloadSpeed:'0' };
  if(m === 'aria2.tellActive' || m === 'aria2.tellWaiting' || m === 'aria2.tellStopped') return [];
  return null;
};
tab.show();
ok('空列表提示', /还没有任务/.test(mk('dlList').innerHTML));
ok('表头显示统计', /已结束 0/.test(mk('dlStat').textContent));

/* ---------- 一个下载中 + 一个完成 ---------- */
reply = (m) => {
  if(m === 'aria2.getGlobalStat') return { numActive:'1', numWaiting:'0', numStopped:'1', downloadSpeed:'3670016' };
  if(m === 'aria2.tellActive') return [{
    gid:'aaaa', status:'active', totalLength:'3657433088', completedLength:'2252341248',
    downloadSpeed:'3670016', errorMessage:'',
    files:[{ path:'/data/data/com.termux/files/home/dl/incoming/gow.7z', uris:[{uri:'x'}] }]
  }];
  if(m === 'aria2.tellWaiting') return [
    { gid:'pppp', status:'paused', totalLength:'104857600', completedLength:'10485760',
      downloadSpeed:'0', errorMessage:'',
      files:[{ path:'/data/data/com.termux/files/home/dl/paused.7z' }] },
    { gid:'wwww', status:'waiting', totalLength:'52428800', completedLength:'0',
      downloadSpeed:'0', errorMessage:'',
      files:[{ path:'/data/data/com.termux/files/home/dl/waiting.7z' }] }
  ];
  if(m === 'aria2.tellStopped') return [{
    gid:'bbbb', status:'complete', totalLength:'541898', completedLength:'541898',
    downloadSpeed:'0', errorMessage:'',
    files:[{ path:'/data/data/com.termux/files/home/dl/test-cover.png' }]
  }];
  return null;
};
tab.show();
const html = mk('dlList').innerHTML;
ok('任务名取到最后一段', /gow\.7z/.test(html) && !/\/data\/data/.test(html));
ok('完成项也显示', /test-cover\.png/.test(html));
ok('百分比算对 (62%)', /62%/.test(html), html.match(/\d+%/));
ok('速度显示 MB/s', /3\.5 MB\/s/.test(html) || /3\.4 MB\/s/.test(html));
ok('有剩余时间', /剩 /.test(html));
ok('下载中给暂停/删掉', /暂停/.test(html) && /删掉/.test(html));
ok('完成项给删记录', /删记录/.test(html));
ok('完成态有 done 样式', /dltask done/.test(html));
ok('表头带总速度', /3\.5 MB\/s/.test(mk('dlStat').textContent));

/* 排队中 / 已暂停 的按钮要对：waiting 给暂停，paused 给继续 */
const blocks = html.split('<div class="dltask').slice(1);
const blk = k => blocks.find(b => b.includes(k)) || '';
ok('排队中给「暂停」不给「继续」', /'wwww','pause'/.test(blk('waiting.7z')) && !/unpause/.test(blk('waiting.7z')), blk('waiting.7z'));
ok('已暂停给「继续」不给「暂停」', /unpause/.test(blk('paused.7z')) && !/'pppp','pause'/.test(blk('paused.7z')), blk('paused.7z'));
ok('暂停态进度 10%', /10%/.test(blk('paused.7z')));

/* ---------- 添加任务 ---------- */
sent.length = 0;
reply = (m) => {
  if(m === 'aria2.addUri') { ok('addUri 参数带链接和 out', true); return 'cccc'; }
  return { numActive:'0', numWaiting:'1', numStopped:'0', downloadSpeed:'0' };
};
mk('dlUrl').value = 'https://example.com/a/b.7z?fname=%E6%88%98%E7%A5%9E.7z';
global.Dl.add();
let addCmd = sent.find(c => {
  const m = c.match(/echo ([A-Za-z0-9+/=]+) \| base64 -d/);
  if(!m) return false;
  const b = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
  return b[0] && b[0].method === 'aria2.addUri';
});
ok('发出了 addUri', !!addCmd);
if(addCmd){
  const m = addCmd.match(/echo ([A-Za-z0-9+/=]+) \| base64 -d/);
  const b = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
  ok('token 在前面', b[0].params[0] === 'token:xbdown');
  ok('链接是数组包一层', Array.isArray(b[0].params[1]) && b[0].params[1][0].includes('example.com'));
  ok('中文文件名解出来了', b[0].params[2] && b[0].params[2].out === '战神.7z', JSON.stringify(b[0].params[2]));
}
ok('加完清空输入框', mk('dlUrl').value === '');

/* ---------- 非法链接 ---------- */
sent.length = 0;
mk('dlUrl').value = 'hello';
global.Dl.add();
ok('乱写的不发命令', sent.length === 0);

/* ---------- 暂停 ---------- */
sent.length = 0;
reply = (m) => m === 'aria2.forcePause' ? 'OK' : { numActive:'0', numWaiting:'0', numStopped:'0', downloadSpeed:'0' };
global.Dl.act('aaaa', 'pause');
const pcmd = sent.find(c => c.includes('echo '));
ok('暂停有发出 forcePause', !!pcmd && Buffer.from(pcmd.match(/echo ([A-Za-z0-9+/=]+)/)[1], 'base64').toString().includes('aria2.forcePause'));

/* ---------- 服务挂了 ---------- */
reply = () => null;
XB.sh = (cmd, cb) => { sent.push(cmd); cb({ code:0, out:'', err:'' }); };
tab.show();
ok('服务没起时有提示', /连不上下载服务/.test(mk('dlStat').textContent));

console.log(fail ? '\n' + fail + ' 项失败' : '\n全部通过');
process.exit(fail ? 1 : 0);
