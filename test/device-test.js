/* device.js 的离线测试：解析、缺字段报错、写命令构建、回读验证。
 * 跑法：node /workspace/phone-tools/test/device-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

global.window = global;
let lastCmd = '', reply = '';
global.XB = {
  sh(cmd, cb){ lastCmd = cmd; cb({ code: 0, out: reply, err: '' }); }
};

let pass = 0, fail = 0;
function ok(name, cond){
  if(cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

eval(fs.readFileSync(path.join(P, 'device.js'), 'utf8'));

const SAMPLE = [
  'window_animation=1.0',
  'transition_animation=1.0',
  'animator_duration=1.0',
  'screen_brightness=120',
  'brightness_mode=1',
  'zen_mode=0',
  'current_user=0',
  'disabled_packages<<',
  'package:com.a',
  'package:com.b',
  '>>'
].join('\n');

/* ---- readState ---- */
reply = SAMPLE;
let got = null;
XB.device.readState((e, st) => { got = { e, st }; });
ok('readState 成功', !got.e);
ok('动画三项', got.st.animation.window === 1 && got.st.animation.transition === 1 && got.st.animation.animator === 1);
ok('亮度 + 模式', got.st.brightness.value === 120 && got.st.brightness.mode === 1);
ok('zen + user', got.st.zen.mode === 0 && got.st.userId === 0);
ok('冻结列表去掉 package: 前缀', got.st.frozen.join(',') === 'com.a,com.b');
ok('一次 XB.sh 读完 7 项', (lastCmd.match(/settings get/g) || []).length === 6 && /am get-current-user/.test(lastCmd) && /pm list packages -d/.test(lastCmd));

/* ---- 缺字段 / null 要报错，不猜默认值 ---- */
reply = SAMPLE.replace('zen_mode=0\n', '');
let err1 = null;
XB.device.readState((e) => { err1 = e; });
ok('缺 zen_mode → 报错', !!err1 && /zen_mode/.test(err1));

reply = SAMPLE.replace('screen_brightness=120', 'screen_brightness=null');
let err2 = null;
XB.device.readState((e) => { err2 = e; });
ok('亮度 null → 报错', !!err2 && /screen_brightness/.test(err2));

reply = SAMPLE.replace('brightness_mode=1', 'brightness_mode=');
let err3 = null;
XB.device.readState((e) => { err3 = e; });
ok('亮度模式空值 → 报错', !!err3 && /brightness_mode/.test(err3));

/* ---- applyPatch 命令 ---- */
reply = 'XB_OK';
let pe = null;
XB.device.applyPatch({
  animation: { window: 0, transition: 0, animator: 0 },
  brightness: { value: 60, mode: 0 },
  zen: { mode: 1 }
}, (e) => { pe = e; });
ok('applyPatch 成功', !pe);
ok('动画写三条', /settings put global window_animation_scale 0/.test(lastCmd)
  && /settings put global transition_animation_scale 0/.test(lastCmd)
  && /settings put global animator_duration_scale 0/.test(lastCmd));
ok('亮度写值+模式', /settings put system screen_brightness 60/.test(lastCmd)
  && /settings put system screen_brightness_mode 0/.test(lastCmd));
ok('zen 1 → priority', /cmd notification set_dnd priority/.test(lastCmd));
ok('写完 echo XB_OK', /; echo XB_OK/.test(lastCmd));

/* zen 映射 */
reply = 'XB_OK';
XB.device.applyPatch({ zen: { mode: 0 } }, () => {});
ok('zen 0 → off', /set_dnd off/.test(lastCmd));
XB.device.applyPatch({ zen: { mode: 2 } }, () => {});
ok('zen 2 → none', /set_dnd none/.test(lastCmd));
XB.device.applyPatch({ zen: { mode: 3 } }, () => {});
ok('zen 3 → alarms', /set_dnd alarms/.test(lastCmd));

let zenErr = null;
reply = 'XB_OK';
XB.device.applyPatch({ zen: { mode: 9 } }, (e) => { zenErr = e; });
ok('未知 zen 值报错', !!zenErr);

/* 写失败（没有 XB_OK）要报错 */
reply = '';
let werr = null;
XB.device.applyPatch({ zen: { mode: 1 } }, (e) => { werr = e; });
ok('写入没回 XB_OK → 报错', !!werr);

/* ---- verifyPatch ---- */
reply = SAMPLE;
let v1 = null;
XB.device.verifyPatch({ animation: { window: 1 }, brightness: { value: 120, mode: 1 }, zen: { mode: 0 } },
  (e, r) => { v1 = { e, r }; });
ok('状态一致 → ok', !v1.e && v1.r.ok === true && v1.r.mismatches.length === 0);

reply = SAMPLE;
let v2 = null;
XB.device.verifyPatch({ animation: { window: 0 }, brightness: { value: 60, mode: 0 }, zen: { mode: 1 } },
  (e, r) => { v2 = { e, r }; });
ok('状态不一致 → 列出偏差', !v2.e && v2.r.ok === false
  && v2.r.mismatches.includes('animation.window')
  && v2.r.mismatches.includes('brightness.value')
  && v2.r.mismatches.includes('brightness.mode')
  && v2.r.mismatches.includes('zen.mode'));

/* 浮点动画值允许 0.5 */
reply = SAMPLE.replace('window_animation=1.0', 'window_animation=0.5');
let v3 = null;
XB.device.verifyPatch({ animation: { window: 0.5 } }, (e, r) => { v3 = r; });
ok('动画 0.5 能对上', v3 && v3.ok === true);

/* ---- 写入失败不再假成功：每步有失败标记 ---- */
reply = 'XB_OK';
XB.device.applyPatch({ animation: { window: 0 }, zen: { mode: 1 } }, () => {});
ok('每步带 || 失败标记', /\|\| \{ echo 'XB_FAIL:animation\.window'; exit 1; \}/.test(lastCmd)
  && /\|\| \{ echo 'XB_FAIL:zen\.mode'; exit 1; \}/.test(lastCmd));

reply = 'XB_FAIL:zen.mode\n';
let ferr = null;
XB.device.applyPatch({ animation: { window: 0 }, zen: { mode: 1 } }, (e) => { ferr = e; });
ok('失败报出是哪一步', !!ferr && /zen\.mode/.test(ferr));

reply = '';
let ferr2 = null;
XB.device.applyPatch({ brightness: { value: 60 } }, (e) => { ferr2 = e; });
ok('无输出没 XB_OK 也报错', !!ferr2);

/* ---- readEnabled ---- */
reply = 'com.a=3\ncom.b=0\ncom.c=\n';
let en = null;
XB.device.readEnabled(['com.a', 'com.b', 'com.c'], (e, m) => { en = { e, m }; });
ok('readEnabled 解析', !en.e && en.m['com.a'] === 3 && en.m['com.b'] === 0 && en.m['com.c'] === null);
ok('readEnabled 走 dumpsys + enabled=', /dumpsys package com\.a/.test(lastCmd) && /enabled=/.test(lastCmd));

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
