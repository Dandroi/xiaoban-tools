/* time.js 的离线测试：格式化、日期切换、概览/小时/排行/时间线渲染、筛选。
 * 跑法：node /workspace/phone-tools/test/time-test.js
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
eval(fs.readFileSync(path.join(P, 'time.js'), 'utf8'));
const T = window.Time;

ok('页面注册进了 XB.pages', XB.pages.time && XB.pages.time.id === 'time');

/* 1) 时长格式化 */
ok('不足 1 分钟显示秒', T._fmtDur(30000) === '30秒');
ok('分钟', T._fmtDur(45 * 60000) === '45分');
ok('小时+分钟', T._fmtDur(125 * 60000) === '2小时5分');

/* 2) 日期切换（跨月） */
ok('前一天跨月', T._shiftDate('2026-03-01', -1) === '2026-02-28');
ok('后一天跨年', T._shiftDate('2026-12-31', 1) === '2027-01-01');

/* 3) 概览 */
const day = {
  date: '2026-12-24', dayStart: 1000000, dayEnd: 1000000 + 86400000, future: false,
  overview: { effectiveMs: 3 * 3600000 + 42 * 60000, unknownMs: 5 * 60000, unlockCount: 46, switchCount: 88, appCount: 12 },
  hours: Array.from({length: 24}, (_, i) => i === 13 ? 1800000 : 0),
  ranking: [
    { pkg: 'com.tencent.mm', label: '微信', ms: 3600000, pct: 44.4 },
    { pkg: '@excluded', label: '已排除应用', ms: 600000, pct: 7 }
  ],
  timeline: [
    { k: 's', kind: 'app', pkg: 'com.tencent.mm', label: '微信', s: 1000000 + 13 * 3600000, e: 1000000 + 13 * 3600000 + 1800000, d: 1800000, inc: false, conf: 'high' },
    { k: 's', kind: 'unknown', pkg: null, label: '未知区间', s: 1000000 + 14 * 3600000, e: 1000000 + 14 * 3600000 + 600000, d: 600000, inc: false, conf: 'high' },
    { k: 'm', ty: 'unlock', t: 1000000 + 13 * 3600000 + 5000 },
    { k: 'm', ty: 'lock', t: 1000000 + 13 * 3600000 + 1810000 }
  ],
  completeness: { ratio: 1, level: 'full' },
  more: false
};
const ov = T._ovHtml(day);
ok('有效使用时间渲染出来', /3小时42分/.test(ov));
ok('解锁次数显示', />46</.test(ov));
ok('应用切换显示', />88</.test(ov));
ok('完整度显示 完整', /完整 · 100%/.test(ov));
ok('未知区间显示', /未知区间 5分/.test(ov));

/* 4) 24 小时分布 */
const hours = T._hoursHtml(day);
ok('24 根柱子', (hours.match(/onclick="Time\.hour\(/g) || []).length === 24);
ok('有值的柱子不是 empty', /class="tmh empty" onclick="Time\.hour\(0\)/.test(hours) && /class="tmh" onclick="Time\.hour\(13\)"/.test(hours));

/* 5) 应用排行 */
const icons = { 'com.tencent.mm': 'data:image/png;base64,AAAA' };
const rk = T._rankHtml(day, icons);
ok('排行显示应用名与时长', /微信/.test(rk) && /1小时/.test(rk));
ok('排行有图标 img', /<img class="tmico" src="data:image\/png;base64,AAAA"/.test(rk));
ok('排行显示占比', /44\.4%/.test(rk));
ok('点排行筛选时间线', /Time\.app\('com\.tencent\.mm'\)/.test(rk));
ok('已排除应用聚合行', /已排除应用/.test(rk));

/* 6) 时间线 */
const tl = T._timelineHtml(day);
ok('时间线有应用会话', /微信/.test(tl));
ok('时间线显示起止和时长', /13:00 – 13:30|– .* · /.test(tl) && /分/.test(tl));
ok('时间线有解锁标记', /解锁/.test(tl));
ok('时间线有锁屏标记', /锁屏/.test(tl));
ok('未知区间显示', /未知区间/.test(tl));

/* 7) 筛选：点小时 / 点应用 / 清筛选 */
T._S.filter = { hour: 13 };
let t2 = T._timelineHtml(day);
ok('按小时筛选：只剩 13 点的会话', /微信/.test(t2) && !/未知区间<\/b>/.test(t2));
ok('筛选时出现筛选条', /只看 13:00–14:00/.test(t2));
T._S.filter = { pkg: 'com.tencent.mm' };
t2 = T._timelineHtml(day);
ok('按应用筛选', /微信/.test(t2) && !/未知区间<\/b>/.test(t2));
T._S.filter = null;
T._S.filterLabel = '';

/* 8) 设置区 */
const st = { enabled: true, running: true, excluded: ['a.b'], permission: true, lastSuccessAt: Date.now() - 60000,
  lastError: '', storageBytes: 1258291, dates: ['2026-12-24','2026-12-23'], lastCostMs: 42 };
const sh = T._settingsHtml(st);
ok('开关是开的', /class="sw on"/.test(sh));
ok('排除名单数量', /已排除 1 个应用/.test(sh));
ok('存储占用显示', /1\.2 MB/.test(sh));
const sh2 = T._settingsHtml({ enabled: false, running: false, excluded: [], permission: false });
ok('关掉后状态显示已关闭', /已关闭/.test(sh2) && /class="sw"/.test(sh2));
ok('没权限时提示去开权限', /使用情况访问/.test(sh2) && /Time\.askPerm\(\)/.test(sh2));

/* 9) 空数据 / 未来日期 */
const empty = T._timelineHtml({ dayStart: 0, timeline: [] });
ok('空时间线提示', /还没有行为记录/.test(empty));
const fut = T._timelineHtml({ dayStart: 0, timeline: [], future: true });
ok('未来日期提示', /还没到/.test(fut));

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
