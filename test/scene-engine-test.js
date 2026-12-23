/* scene-engine.js 的离线测试：快照范围、启用→验证→active、重复启用、切换、
 * 恢复、失败补偿、recovery_required、reconcile 各状态。
 * 跑法：node /workspace/phone-tools/test/scene-engine-test.js
 */
const fs = require('fs');
const path = require('path');
const P = path.join(__dirname, '..', 'assets', 'js');

let pass = 0, fail = 0;
function ok(name, cond){
  if(cond){ pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

/* ---------------- 假设备 ---------------- */
let S, enabled, files, failFlags, shLog;

function fresh(){
  S = {
    schemaVersion: 1, capturedAt: 0, userId: 0,
    animation: { window: 1, transition: 1, animator: 1 },
    brightness: { value: 120, mode: 1 },
    zen: { mode: 0 },
    frozen: ['com.b']                 /* com.b 原本就是 disabled-user */
  };
  enabled = { 'com.a': 0, 'com.b': 3 };
  files = { txn: null };
  failFlags = { read: false, patch: false, patchAll: false, save: false, clear: false, patchTimeout: false, autoBright: false };
  shLog = [];
}

function applyPatchToState(p){
  if(p.animation) for(const k in p.animation) S.animation[k] = p.animation[k];
  if(p.brightness){
    if(p.brightness.value !== undefined) S.brightness.value = p.brightness.value;
    if(p.brightness.mode !== undefined) S.brightness.mode = p.brightness.mode;
  }
  if(p.zen) S.zen.mode = p.zen.mode;
  /* 模拟自动亮度：系统自己把读数改了 */
  if(failFlags.autoBright && p.brightness && p.brightness.mode === 1) S.brightness.value = 99;
}

function compare(patch, st){
  const bad = [];
  if(patch.animation) ['window','transition','animator'].forEach(k => {
    if(patch.animation[k] !== undefined && Math.abs(patch.animation[k] - st.animation[k]) > 0.001) bad.push('animation.' + k);
  });
  if(patch.brightness){
    if(patch.brightness.value !== undefined && patch.brightness.value !== st.brightness.value) bad.push('brightness.value');
    if(patch.brightness.mode !== undefined && patch.brightness.mode !== st.brightness.mode) bad.push('brightness.mode');
  }
  if(patch.zen && patch.zen.mode !== undefined && patch.zen.mode !== st.zen.mode) bad.push('zen.mode');
  return bad;
}

global.window = global;
global.XB = {
  sh(cmd, cb){
    shLog.push(cmd);
    let out = '';
    const reDis = /pm disable-user --user 0 ([\w.]+)/g, reEn = /pm enable ([\w.]+)/g,
          reDef = /pm default-state ([\w.]+)/g;
    let m;
    while((m = reDis.exec(cmd))){
      enabled[m[1]] = 3;
      if(S.frozen.indexOf(m[1]) < 0) S.frozen.push(m[1]);
    }
    while((m = reEn.exec(cmd))){
      enabled[m[1]] = 1;
      S.frozen = S.frozen.filter(p => p !== m[1]);
    }
    while((m = reDef.exec(cmd))){
      enabled[m[1]] = 0;
      S.frozen = S.frozen.filter(p => p !== m[1]);
    }
    if(/am kill-all/.test(cmd)) out = 'XB_OK\n';
    else if(cmd.indexOf('XB_DONE') >= 0) out = 'XB_DONE\n';
    else if(cmd.indexOf('XB_OK') >= 0) out = 'XB_OK\n';
    cb({ code: 0, out, err: '' });
  },
  apps: {
    list(){ return [{ pkg: 'com.a' }, { pkg: 'com.b' }, { pkg: 'com.c', on: false }]; }
  },
  device: {
    readState(cb){
      if(failFlags.read) return cb('read fail');
      cb(null, JSON.parse(JSON.stringify(S)));
    },
    compare,
    applyPatch(patch, cb){
      if(failFlags.patchTimeout) return cb('timeout');
      if(failFlags.patch) return cb('apply fail');
      applyPatchToState(patch);
      cb(null);
    },
    applyPatchAll(patch, cb){
      if(failFlags.patchAll) return cb(null, { ok: false, failed: ['animation.window'] });
      applyPatchToState(patch);
      cb(null, { ok: true, failed: [] });
    },
    readEnabled(pkgs, cb){
      const m = {};
      pkgs.forEach(p => { m[p] = (p in enabled) ? enabled[p] : 0; });
      cb(null, m);
    }
  }
};

global.Native = {
  loadSceneSnapshot(){
    return JSON.stringify(files.txn ? { state: 'ok', text: files.txn } : { state: 'none' });
  },
  saveSceneSnapshot(str){
    if(failFlags.save) return 'err:save';
    files.txn = str;
    return 'ok';
  },
  clearSceneSnapshot(){ if(failFlags.clear) return 'err:clear'; files.txn = null; return 'ok'; }
};

eval(fs.readFileSync(path.join(P, 'scene-engine.js'), 'utf8'));
const E = XB.sceneEngine;
const txn = () => files.txn ? JSON.parse(files.txn) : null;

/* ============ 1. 启用 game：读 → prepared → applying → active ============ */
fresh();

let r = null;
E.activate('game', x => { r = x; });
ok('game 启用成功', r && r.ok === true && r.sceneId === 'game');
ok('设备改成目标值：动画 0 / 免打扰 1', S.animation.window === 0 && S.animation.transition === 0 && S.zen.mode === 1);
ok('game 不动亮度', S.brightness.value === 120 && S.brightness.mode === 1);
ok('原本就禁用的 com.b 没被重复冻', enabled['com.b'] === 3 && enabled['com.a'] === 3);
ok('冻结列表含 com.a', S.frozen.indexOf('com.a') >= 0);
ok('快照 phase=active', txn() && txn().phase === 'active');
ok('before 只记本次场景改的字段（没有 brightness）',
   txn().before.animation.window === 1 && txn().before.zen.mode === 0 && !('brightness' in txn().before));
ok('before 是原值不是目标值', txn().before.animation.window === 1 && txn().before.zen.mode === 0);
ok('target 已存', txn().target.animation.window === 0 && txn().target.zen.mode === 1);
ok('冻结名单启用时定死：只含参与的 a/b（c 不参与）',
   txn().freeze.length === 2 && txn().freeze[1].pkg === 'com.b' && txn().freeze[1].before === 3);
ok('key 存在 transactionId / userId', !!txn().transactionId && txn().userId === 0);

/* ============ 2. 重复启用同一场景：不覆盖 before ============ */
const beforeBefore = JSON.stringify(txn().before);
const txid = txn().transactionId;
r = null;
E.activate('game', x => { r = x; });
ok('重复启用 → alreadyActive', r && r.ok === true && r.alreadyActive === true);
ok('before 没被覆盖、事务 id 没变', JSON.stringify(txn().before) === beforeBefore && txn().transactionId === txid);

/* ============ 3. 切场景：先恢复旧场景，再启用新场景 ============ */
r = null;
E.activate('save', x => { r = x; });
ok('游戏 → 省电成功', r && r.ok === true && r.sceneId === 'save');
ok('省电后：动画 0、亮度 60 手动', S.animation.window === 0 && S.brightness.value === 60 && S.brightness.mode === 0);
ok('省电不碰免打扰（已恢复成 0）', S.zen.mode === 0);
ok('新快照是 save 且 before 是切前的状态（动画 1、亮度 120）',
   txn().sceneId === 'save' && txn().before.animation.window === 1 && txn().before.brightness.value === 120);
ok('save 快照不含 zen', !('zen' in txn().before));
ok('切完后又冻上了 com.a', enabled['com.a'] === 3 && S.frozen.indexOf('com.a') >= 0);

/* ============ 4. 恢复：回到 before ============ */
r = null;
E.restore(x => { r = x; });
ok('退出场景成功', r && r.ok === true);
ok('设备回到原始日常：动画 1 / 亮度 120 自动 / 免打扰 0',
   S.animation.window === 1 && S.brightness.value === 120 && S.brightness.mode === 1 && S.zen.mode === 0);
ok('解冻了 com.a（com.b 仍禁用）', S.frozen.indexOf('com.a') < 0 && S.frozen.indexOf('com.b') >= 0);
ok('恢复后快照已清掉', files.txn === null);

/* 没快照时退出 = 无操作 */
r = null;
E.restore(x => { r = x; });
ok('无快照 restore → noop', r && r.ok === true && r.noop === true);

/* ============ 5. 读取失败 → 拒绝启用 ============ */
fresh();
failFlags.read = true;
r = null;
E.activate('game', x => { r = x; });
ok('读状态失败 → 拒绝、不写快照', r && r.ok === false && r.reason === 'read_failed' && files.txn === null);
ok('读失败时设备没被改', S.animation.window === 1 && S.zen.mode === 0);
failFlags.read = false;

/* ============ 6. 快照写失败 → 不执行任何修改 ============ */
fresh();
failFlags.save = true;
r = null;
E.activate('game', x => { r = x; });
ok('快照写失败 → 直接失败', r && r.ok === false && r.reason === 'snapshot_save_failed');
ok('快照写失败时设备一个字段都没改', S.animation.window === 1 && S.zen.mode === 0 && enabled['com.a'] === 0);
failFlags.save = false;

/* ============ 7. 执行中途失败 → 补偿回滚 ============ */
fresh();
failFlags.patch = true;
r = null;
E.activate('game', x => { r = x; });
ok('写入失败 → apply_failed', r && r.ok === false && r.reason === 'apply_failed');
ok('补偿后设备回到原状态', S.animation.window === 1 && S.zen.mode === 0
  && (enabled['com.a'] === 0 || enabled['com.a'] === 1) && S.frozen.indexOf('com.a') < 0);
ok('补偿成功后快照清掉', files.txn === null);
failFlags.patch = false;

/* 恢复失败 → recovery_required 保留快照 */
fresh();
E.activate('game', () => {});
failFlags.patchAll = true;
r = null;
E.restore(x => { r = x; });
ok('恢复失败 → recovery_required', r && r.ok === false && r.reason === 'restore_failed');
ok('快照保留且 phase=recovery_required', txn() && txn().phase === 'recovery_required');
failFlags.patchAll = false;

r = null;
E.restore(x => { r = x; });
ok('重试恢复成功 → 快照清掉', r && r.ok === true && files.txn === null);

/* ============ 8. reconcile 各状态 ============ */
fresh();
let rec = null;
E.reconcile((e, s) => { rec = s; });
ok('无快照 → idle', rec && rec.state === 'idle');

E.activate('game', () => {});
E.reconcile((e, s) => { rec = s; });
ok('激活后 → active', rec && rec.state === 'active' && rec.sceneId === 'game');

S.animation.window = 1;                  /* 手动改了一下 */
E.reconcile((e, s) => { rec = s; });
ok('设备被手动改 → drifted 并指出字段', rec && rec.state === 'drifted' && rec.mismatches.indexOf('animation.window') >= 0);

S.animation.window = 0;
failFlags.read = true;
E.reconcile((e, s) => { rec = s; });
ok('后端断连 → unknown，快照不动', rec && rec.state === 'unknown' && txn().phase === 'active');
failFlags.read = false;

let tt = txn(); tt.userId = 9; files.txn = JSON.stringify(tt);
E.reconcile((e, s) => { rec = s; });
ok('Android 用户不一致 → user_mismatch', rec && rec.state === 'user_mismatch');
tt.userId = 0; files.txn = JSON.stringify(tt);

/* recovery_required 的旧事务 */
tt.phase = 'applying'; files.txn = JSON.stringify(tt);
E.reconcile((e, s) => { rec = s; });
ok('applying 残留 → recovery_required', rec && rec.state === 'recovery_required' && rec.phase === 'applying');

/* prepared 且设备没动 → 清理 → idle */
fresh();
files.txn = JSON.stringify({
  version: 1, transactionId: 'tx-old', sceneId: 'game', phase: 'prepared', userId: 0,
  before: { animation: { window: 1, transition: 1, animator: 1 }, zen: { mode: 0 } },
  target: { animation: { window: 0, transition: 0, animator: 0 }, zen: { mode: 1 } },
  freeze: []
});
E.reconcile((e, s) => { rec = s; });
ok('prepared + 设备没动 → 清掉回到 idle', rec && rec.state === 'idle' && files.txn === null);

/* 损坏快照不能被当没有 */
files.txn = '{bad json';
E.reconcile((e, s) => { rec = s; });
ok('快照损坏 → corrupt，不是 idle', rec && rec.state === 'corrupt');

E.activate('game', x => { r = x; });
ok('快照损坏时拒绝启用（不覆盖）', r && r.ok === false && r.reason === 'snapshot_corrupt');

/* ============ 9. 精确恢复 enabled：DEFAULT(0) 用 pm default-state 回到 0 ============ */
fresh();
E.activate('game', () => {});
ok('原 DEFAULT(0) 被冻成 3', enabled['com.a'] === 3);
E.restore(() => {});
ok('恢复后 enabled 精确回到 0（不是 1）', enabled['com.a'] === 0);
ok('解冻命令用了 pm default-state', shLog.some(c => /pm default-state com\.a/.test(c)));

/* ============ 10. 自动亮度：读数被系统改了不算假失败 ============ */
fresh();
failFlags.autoBright = true;
S.brightness = { value: 120, mode: 1 };       /* 自动亮度 */
E.activate('game', () => {});
r = null;
E.restore(x => { r = x; });
ok('自动亮度恢复：亮度读数变了也不判失败', r && r.ok === true && S.brightness.mode === 1);
failFlags.autoBright = false;

/* ============ 11. 指令超时：不补偿不猜，标 recovery_required 留快照 ============ */
fresh();
failFlags.patchTimeout = true;
r = null;
E.activate('game', x => { r = x; });
ok('超时 → recovery_required', r && r.ok === false && r.reason === 'recovery_required');
ok('超时后快照还在且 phase=recovery_required', txn() && txn().phase === 'recovery_required');
failFlags.patchTimeout = false;
r = null;
E.restore(x => { r = x; });
ok('超时后再退出场景能恢复', r && r.ok === true && files.txn === null);

/* ============ 12. 删除快照失败：不假装成功，快照留着可重试 ============ */
fresh();
E.activate('game', () => {});
failFlags.clear = true;
r = null;
E.restore(x => { r = x; });
ok('删快照失败 → 报恢复没全成', r && r.ok === false);
ok('快照还在（下次还能验证重试）', files.txn !== null);
failFlags.clear = false;
r = null;
E.restore(x => { r = x; });
ok('重试后清掉', r && r.ok === true && files.txn === null);

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
process.exit(fail ? 1 : 0);
