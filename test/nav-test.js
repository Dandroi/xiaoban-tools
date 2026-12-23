/* nav.js 的离线测试：四入口、Hub、子页面、返回栈、高亮、mount/show/hide 生命周期。
 * 跑法：node /workspace/phone-tools/test/nav-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

/* ---------- 极简 DOM ---------- */
function El(tag){
  const el = {
    tag: tag, id: '', className: '', innerHTML: '', children: [], _cls: {},
    classList: {
      toggle(c, on){ if(on === undefined) on = !el._cls[c]; el._cls[c] = !!on; },
      contains(c){ return !!el._cls[c]; },
      add(c){ el._cls[c] = true; },
      remove(c){ el._cls[c] = false; }
    },
    setAttribute(k, v){ el['attr:' + k] = v; },
    getAttribute(k){ return el['attr:' + k]; },
    appendChild(c){ el.children.push(c); return c; },
    addEventListener(){}, removeChild(){}
  };
  return el;
}
const roots = { views: El('div'), tabbar: El('nav'), toast: El('div'), mask: El('div'), sheet: El('div'), sheetBody: El('div') };
function walk(e, fn){ fn(e); (e.children || []).forEach(c => walk(c, fn)); }
global.window = global;
global.window.scrollTo = () => {};
global.document = {
  hidden: false,
  createElement: El,
  addEventListener(){},
  querySelectorAll(){ return []; },
  body: { appendChild(){}, removeChild(){} },
  getElementById(id){
    if(roots[id]) return roots[id];
    let found = null;
    Object.values(roots).forEach(r => walk(r, e => { if(e.id === id) found = e; }));
    return found;
  }
};
const mem = {};
global.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };

let pass = 0, fail = 0;
function ok(name, cond){
  if(cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

eval(fs.readFileSync(path.join(P, 'core.js'), 'utf8'));
eval(fs.readFileSync(path.join(P, 'store.js'), 'utf8'));
XB.toast = () => {};

/* ---------- 假页面（模拟旧模块的 XB.tab 注册） ---------- */
const calls = { mount: {}, show: {}, hide: {} };
function page(id){
  calls.mount[id] = calls.show[id] = calls.hide[id] = 0;
  XB.tab({
    id: id, label: id.toUpperCase(), icon: '<svg/>',
    mount(root){ calls.mount[id]++; root.innerHTML = '<p>' + id + '</p>'; },
    show(){ calls.show[id]++; },
    hide(){ calls.hide[id]++; }
  });
}
['scene', 'ai', 'ch', 'dl', 'apps', 'stat'].forEach(page);

/* 首页页面也用 XB.page 注册（不走 XB.tab） */
calls.mount.home = calls.show.home = calls.hide.home = 0;
XB.page({
  id: 'home', label: '首页', icon: '<svg/>',
  mount(){ calls.mount.home++; },
  show(){ calls.show.home++; },
  hide(){ calls.hide.home++; }
});

eval(fs.readFileSync(path.join(P, 'nav.js'), 'utf8'));

/* ---------- 开始测 ---------- */
XB.nav.start();

ok('底部四个入口', roots.tabbar.children.length === 4);
ok('入口顺序 首页/场景/工具/系统',
  roots.tabbar.children.map(b => b.getAttribute('data-tab')).join(',') === 'home,scene,tools,system');
ok('启动停在首页', XB.nav.current() === 'home');
ok('首页 mount 一次并 show', calls.mount.home === 1 && calls.show.home === 1);
ok('首页 tab 高亮', roots.tabbar.children[0].classList.contains('on'));

/* 进工具 Hub */
XB.nav.goto('tools');
ok('进工具 Hub', XB.nav.current() === 'tools');
ok('Hub 里画出了三个入口', roots.views.children.some(s => s.id === 'pg-tools' && /hubitem/.test(s.innerHTML)
    && /ai/.test(s.innerHTML) && /ch/.test(s.innerHTML) && /dl/.test(s.innerHTML)));
ok('进 Hub 会 hide 首页', calls.hide.home === 1);

/* 进子页面（下载） */
XB.nav.goto('dl');
ok('进子页面 dl', XB.nav.current() === 'dl');
ok('dl mount + show 各一次', calls.mount.dl === 1 && calls.show.dl === 1);
ok('XB.activeTab 是 dl（旧的轮询判断仍有效）', XB.activeTab === 'dl');
ok('子页面时高亮的还是「工具」', roots.tabbar.children[2].classList.contains('on') && !roots.tabbar.children[0].classList.contains('on'));

/* 返回键：dl → 工具 Hub → 首页 → false */
ok('返回 → 工具 Hub', XB.nav.back() === true && XB.nav.current() === 'tools');
ok('返回 → 首页', XB.nav.back() === true && XB.nav.current() === 'home');
ok('首页再返回 = 交给系统', XB.nav.back() === false);
ok('回首页会 show 且 dl 被 hide', calls.show.home === 2 && calls.hide.dl === 1);

/* mount 只一次 */
XB.nav.goto('ai');
ok('第一次进 ai show 一次', calls.show.ai === 1);
XB.nav.goto('dl');
XB.nav.goto('ai');
ok('再次进 ai 不重新 mount、但会 show', calls.mount.ai === 1 && calls.show.ai === 2);

/* 场景是顶级页面，返回直接回首页 */
XB.nav.goto('scene');
ok('场景页是顶级入口', XB.nav.current() === 'scene');
ok('场景返回 → 首页', XB.nav.back() === true && XB.nav.current() === 'home');

/* 系统 Hub 里的页面 */
XB.nav.goto('apps');
ok('apps 在系统 Hub 下', XB.nav.current() === 'apps' && roots.tabbar.children[3].classList.contains('on'));
XB.nav.goto('stat');
ok('stat 也高亮系统', roots.tabbar.children[3].classList.contains('on'));

/* 旧注册兼容 */
ok('XB.tabs 里仍有旧模块（测试兼容）', XB.tabs.length >= 6 && !!XB.tabs.find(t => t.id === 'stat'));
ok('XB.pages 里有全部页面', ['home', 'scene', 'ai', 'ch', 'dl', 'apps', 'stat'].every(id => !!XB.pages[id]));
ok('__xbBack 和 nav.back 一致', typeof window.__xbBack === 'function');

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
