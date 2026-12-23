/**
 * 小斑工具 v1.3.2 离线回归。Node 18+，无第三方依赖。
 * node test/integration.cjs .
 * 不传路径时使用本仓库。仅在可信源码上运行。
 * 读取 assets 里的原始 JS。用内存代替 DOM、设备、计时器与 Native。
 * 不执行设备命令，不发网络请求，不读取真实配置，不写仓库。
 * 返回 0 表示全部通过，1 表示未达预期，2 表示路径或脚本错误。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(process.argv[2] || path.join(__dirname,'..'), 'assets');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('请指定带 assets/index.html 的仓库根目录');
  process.exit(2);
}
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const page = read('index.html');
const modules = [...page.matchAll(/<script\s+src=["'](js\/[\w.-]+\.js)["']/g)].map(m=>m[1]);
const scripts = new Map(modules.map(m=>[m,new vm.Script(read(m),{filename:m})]));
let good=0, bad=0, errors=0;
function check(name, condition, observation) {
  if (condition) good++; else bad++;
  console.log((condition?'通过':'未通过')+'  '+name+(observation ? '   '+observation : ''));
}
function group(name, run) {
  console.log('\n'+name);
  try { run(); }
  catch (e) {errors++; console.log('执行异常，请核对版本和测试桩',e.name,String(e.stack).split('\n').find(l=>l.includes(' at '))||'');}
}
function sandbox(native={}, initial={}) {
  const elements=new Map(), timers=new Map(), events={}, data={...initial};
  let tid=0;
  function scan(s) {
    for (const m of s.matchAll(/<[^>]*?\bid=["']([\w-]+)["'][^>]*>/g)) {
      const el=element(); el.id=m[1];
      el.value=(m[0].match(/\bvalue="([^"]*)"/)||[])[1]||'';
      if(m[0].includes('display:none')) el.style.display='none';
      elements.set(el.id,el);
    }
  }
  function element() {
    const classes=new Set();
    return {id:'',textContent:'',value:'',style:{},disabled:false,
      get innerHTML(){return this.html||'';}, set innerHTML(value){this.html=String(value);scan(this.html);},
      classList:{add:k=>classes.add(k),remove:k=>classes.delete(k),contains:k=>classes.has(k),
        toggle:(k,on)=>on?classes.add(k):classes.delete(k)},
      setAttribute(){},appendChild(c){if(c.id)elements.set(c.id,c);},blur(){},addEventListener(){}};
  }
  scan(page);
  const get=id=>elements.get(id)||null;
  const timer=(fn,ms)=>{timers.set(++tid,{fn,ms});return tid;};
  const ctx=vm.createContext({
    console:{log(){},warn(){},error(){}},URL,Native:native,scrollTo(){},confirm:()=>true,
    localStorage:{getItem:k=>data[k]??null,setItem:(k,v)=>{data[k]=String(v);},removeItem:k=>delete data[k]},
    document:{getElementById:get,createElement:element,querySelectorAll:()=>[],hidden:false,
      addEventListener:(k,fn)=>{(events[k]??=[]).push(fn);}},
    setInterval:timer,setTimeout:timer,clearTimeout:k=>timers.delete(k),clearInterval:k=>timers.delete(k),
    btoa:s=>Buffer.from(s,'binary').toString('base64')
  });
  ctx.window=ctx;
  return {ctx,get,data,timers,events,load(files=modules){for(const f of files)scripts.get(f).runInContext(ctx);}};
}
const fields='window_animation=1\ntransition_animation=1\nanimator_duration=1\nscreen_brightness=88\nbrightness_mode=0\nzen_mode=0\ncurrent_user=0\n';
const deviceOut=fields+'disabled_packages<<\n>>\n';
const success=out=>({code:0,out,err:''});
const failure=err=>({code:1,out:'',err});
const sample=()=>({version:3,buttons:[{title:'本地演示',icon:'〇',cmd:'mock-only'}],
  frozen:[{pkg:'org.demo.one',label:'指定的唯一应用',on:true}],
  sites:[{sid:'review',name:'测试站点',kind:'none',site:'https://example.org/'}]});
function app(cfg=sample(),options={}){
  const calls={},queue=[],state={cfg,opened:0,reads:[],stored:0,downloadError:false,
    held:[],milletWrites:[],...options};
  function count(k){calls[k]=(calls[k]||0)+1;}
  const s=sandbox({
    fetchConfig(){return JSON.stringify(state.cfg);},
    suggestMillet(){return !!state.newMilletChoice;},
    setMillet(v){state.milletWrites.push(v);state.newMilletChoice=false;},
    query(cmd,id){
      count('query');
      if(state.holdQueries){state.held.push(id);return;}
      s.ctx.Native.run(cmd,id);
    },
    loadSceneSnapshot(){return JSON.stringify({state:'none'});},
    saveSceneSnapshot(){state.stored++;return 'err:offline';},
    openUrl(){state.opened++;},openApp(){},apps(){return '[]';},guardianOn(){return true;},
    usageWeek(){count('weekly');return JSON.stringify({days:[{d:'12-23',t:3000000,top:[['演示甲',2400000],['演示乙',600000]]}]});},
    run(cmd,id){
      let r;
      if(cmd==='echo xb'){count('ping');r=state.offline?failure(state.reason||'unavailable'):success('xb');}
      else if(cmd.includes('base64 -d')){
        count('download');
        const rows=[{numActive:'0',numWaiting:'0',numStopped:'0',downloadSpeed:'0'},[],[],[]];
        const body=JSON.parse(Buffer.from(cmd.split(' ')[1],'base64').toString());
        if(body[0].method==='aria2.addUri'){count('add');rows[0]='testgid';}
        const mapped=body.map((req,i)=>state.downloadError?{id:req.id,error:{code:1,message:'offline'}}:{id:req.id,result:rows[i]});
        if(body.length===1 && body[0].method==='aria2.getGlobalStat'){
          count('ariaProbe');
          if(state.invalidAria) mapped[0].result={};
          if(state.wrongId) mapped[0].id='unknown';
        }
        if(state.malformedTasks && mapped.length>1) mapped[1].result=state.malformedTasks;
        if(state.downloadReorder){mapped[0].result.numActive='2';mapped.reverse();}
        r=success(JSON.stringify(mapped));
      }else if(cmd.startsWith('for p in')){
        count('service');state.svcCmd=cmd;
        r=success(state.svc||[7912,7913,8420,8894,9090].map(p=>p+' 200').join('\n'));
      }
      else if(cmd.includes('/providers/proxies')){count('proxy');r=success('##\n##\n');}
      else if(cmd.startsWith('grep MemAvailable')){count('metrics');r=success('4194304\n41000\nlevel: 80\n99');}
      else if(cmd.includes('window_animation=')){count('readDevice');r=success(deviceOut);}
      else if(cmd.includes('dumpsys package')){
        state.reads=[...cmd.matchAll(/dumpsys package ([\w.]+)/g)].map(m=>m[1]);
        r=failure('测试在读取包名后停止');
      }else if(cmd.startsWith('pm list')){count('list');r=success('');}
      else {count('other');r=failure('mock');}
      queue.push(()=>s.ctx.__sh(id,JSON.stringify(r)));
    }
  });
  function flush(){let n=0;while(queue.length){if(++n>200)throw Error('回调过多');queue.shift()();}}
  s.load();flush();
  const goto=k=>{s.ctx.XB.nav.goto(k);flush();};
  return {...s,state,calls,goto,flush};
}
group('A  冷启动与第一次打开子页',()=>{
  const {ctx:c,state:t,get,goto,flush}=app();
  check('A0 首页读到模拟按钮，且桥已连接',c.XB.online && get('homeBody').innerHTML.includes('本地演示'));
  c.Scene.run('game');flush();
  check('A1 从首页进入游戏，只查配置指定的一个包',t.reads.length===1&&t.reads[0]==='org.demo.one',
    '查询 '+t.reads.length+' 个，命中指定包 '+Number(t.reads.includes('org.demo.one')));
  check('A2 读包状态失败时没有进入写快照阶段',t.reads.length>0&&t.stored===0);
  goto('scene');
  const visible=()=>get('btnCard').style.display!=='none'&&get('btns').innerHTML.includes('本地演示');
  check('A3 场景页首次打开能看到该按钮',visible());
  goto('apps');
  check('A4 首次打开应用页，名单与配置一致',c.Apps.list().length===1&&c.Apps.list()[0].pkg==='org.demo.one');
  goto('ai');
  check('A5 站点页首次打开能看到新增站点',get('sites').innerHTML.includes('测试站点'));
  c.Home.reloadCfg();flush();
  check('A6 相同配置刷新后，已挂载的页面均有配置',visible()&&c.Apps.list().length===1&&get('sites').innerHTML.includes('测试站点'));
  t.cfg.version++;c.Home.reloadCfg();flush();
  check('A7 内容变化后，已挂载的页面均有配置',visible()&&c.Apps.list().length===1&&get('sites').innerHTML.includes('测试站点'));
  t.cfg.buttons='错误类型';c.Home.reloadCfg();flush();
  check('A8 结构错误时保留上次有效按钮',Array.isArray(c.XB.cfg().buttons)&&c.XB.cfg().buttons[0]?.title==='本地演示');
});
group('B  状态、下载、面板和触摸顺序',()=>{
  const {ctx:c,state:t,get,goto,calls,flush}=app();
  const before={...calls};goto('stat');
  const diffs=['metrics','service','proxy','weekly'].map(k=>(calls[k]||0)-(before[k]||0));
  check('B1 第一次打开状态，设备、体检、代理、周报各读取至多一次',diffs.every(n=>n===1),'依次 '+diffs.join('/'));
  check('B2 按 Java 返回格式显示今日最常用应用和时长',get('wkBody').innerHTML.includes('演示甲 40分')&&get('wkBody').innerHTML.includes('演示乙 10分'));
  const pr=c.XB.store.get('proxy');
  check('B3 只有两个分隔符的返回不能算代理正常',!(pr.status==='ok'&&pr.data?.ok));
  t.downloadError=true;c.XB.provider.refresh('download',true);flush();
  const dl=c.XB.store.get('download');
  check('B4 下载批量请求全报错时标为过期或出错',['error','stale'].includes(dl.status),'实际 '+dl.status);
  goto('ch');c.CH.pressStart(0);c.CH.pressEnd();c.CH.tap(0);
  check('B5 依次触发触摸开始、结束、点击，渠道卡片只打开一次',t.opened===1);
  c.CH.edit(-1);const consumed=c.__xbBack();
  check('B6 面板弹出时先关闭面板，仍停留在该页',consumed&&!get('sheet').classList.contains('on')&&c.XB.nav.current()==='ch');
});
// C、D 用真实 device.js 组装、解析数据。仅按文本识别模拟命令，绝不交给系统。
function phone(){
  const t={user:0,pkg:0,window:1,zen:0,light:88,mode:0,file:null,writes:0,restoreWrites:0,
    late:false,failReadPkg:false,failRestore:false,failActive:false,failClear:false,failQuick:false,
    saves:[],deferRead:false,delayed:[],failFreeze:false};
  const s=sandbox({
    loadSceneSnapshot(){return JSON.stringify(t.file?{state:'ok',text:t.file}:{state:'none'});},
    saveSceneSnapshot(raw){
      const tx=JSON.parse(raw);
      if(t.failActive&&tx.phase==='active')return 'err:storage';
      t.saves.push(tx.phase);t.file=raw;return 'ok';
    },
    clearSceneSnapshot(){if(t.failClear)return 'err:busy';t.file=null;return 'ok';}
  });
  s.load(['js/core.js','js/store.js','js/device.js','js/scene-engine.js','js/scene.js','js/actions.js']);
  const c=s.ctx,X=c.XB,E=X.sceneEngine;
  X.online=true;
  X.apps={list:()=>[{pkg:'org.demo.one'}],joinedCount:()=>1,refresh(){}};
  function state(){
    return ['window_animation='+t.window,'transition_animation='+t.window,'animator_duration='+t.window,
      'screen_brightness='+t.light,'brightness_mode='+t.mode,'zen_mode='+t.zen,'current_user='+t.user,
      'disabled_packages<<',t.pkg===3?'package:org.demo.one':'','>>'].join('\n');
  }
  X.sh=(cmd,cb)=>{
    if(cmd.includes('window_animation=')){
      if(t.failQuick)return cb(failure('unavailable'));
      const out=state();
      if(t.deferRead){t.deferRead=false;t.delayed.push(()=>cb(success(out)));return;}
      return cb(success(out));
    }
    if(cmd.includes('dumpsys package'))return cb(success('org.demo.one='+(t.failReadPkg?'':t.pkg)+'\n'));
    if(cmd.startsWith('settings get'))return cb(failure('unavailable'));
    t.writes++;
    if(t.failQuick)return cb(failure('unavailable'));
    if(cmd.includes('pm disable-user')){
      if(t.failFreeze){t.late=true;return cb(failure('timeout'));}
      t.pkg=3;
    }
    if(/pm (enable|default-state)/.test(cmd)){
      t.restoreWrites++;
      if(t.failRestore)return cb(failure('unavailable'));
      t.pkg=cmd.includes('default-state')?0:1;
    }
    for(const [rx,name] of [[/window_animation_scale (\d+)/,'window'],[/screen_brightness (\d+)/,'light'],[/screen_brightness_mode (\d+)/,'mode']]){
      const m=cmd.match(rx);if(m)t[name]=Number(m[1]);
    }
    const d=cmd.match(/set_dnd (\w+)/);if(d)t.zen={off:0,priority:1,none:2,alarms:3}[d[1]];
    cb(success(cmd.includes('XB_DONE')?'XB_DONE\n':'XB_OK\n'));
  };
  const snapshot=()=>t.file&&JSON.parse(t.file);
  function call(action,k){
    let result;const done=r=>{result=r;};
    if(action==='activate')E.activate(k,done);
    else if(action==='restore')E.restore(done);
    else E.reconcile((err,r)=>{result=r;});
    return result;
  }
  return {t,c,X,E,snapshot,activate:(k='game')=>call('activate',k),restore:()=>call('restore'),reconcile:()=>call('reconcile')};
}
group('C  设备写入、恢复与失败处理',()=>{
  let p=phone();const ok=p.activate()?.ok&&p.t.pkg===3&&p.t.zen===1&&p.snapshot()?.phase==='active';
  check('C0 正常场景可启用、回读并精确还原',ok&&p.restore()?.ok&&p.t.window===1&&p.t.pkg===0&&p.t.file===null);
  p=phone();p.t.failFreeze=true;
  const r=p.activate();
  check('C1 冻结超时，保留恢复依据且不立即执行反向写入',p.t.late&&p.t.restoreWrites===0&&p.snapshot()?.phase==='recovery_required',
    '结果 '+r?.reason+'，反向写入 '+p.t.restoreWrites+' 次，快照 '+(p.snapshot()?.phase||'已清除'));
  p=phone();p.activate();p.t.failReadPkg=true;
  const readback=p.restore();
  check('C2 读不到包的精确状态时拒绝宣称恢复成功，保留快照',readback?.ok===false&&!!p.t.file,
    '成功标志 '+readback?.ok+'，快照 '+(p.snapshot()?.phase||'已清除'));
  p=phone();p.activate();p.t.failRestore=true;
  check('C3 确实未解冻时保留快照',p.restore()?.ok===false&&p.snapshot()?.phase==='recovery_required');
  p=phone();p.t.failActive=true;let last='';
  p.X.toast=m=>{last=m;};p.c.Scene.run('game');
  check('C4 生效后最后一次保存失败，界面明确警示设备已变化',p.t.zen===1&&!!p.t.file&&!!last&&!last.includes('没动设备')&&/恢复|退出|已变|已改/.test(last),
    '设备已改变 '+(p.t.zen===1)+'，提示声称没动 '+last.includes('没动设备'));
  p=phone();p.t.failQuick=true;p.c.Scene.quick('bright');
  check('C5 快捷亮度读取失败直接停止',p.t.writes===0,'读失败后发起 '+p.t.writes+' 次写入');
  p=phone();let readErr;
  p.X.sh=(cmd,cb)=>cb({code:1,out:fields,err:'truncated'});
  p.X.device.readState(err=>{readErr=err;});
  check('C6 包清单区段缺失且命令异常退出，不能按空名单处理',!!readErr);
});
group('D  事务边界与启动对账',()=>{
  let p=phone();p.activate();p.t.user=10;
  check('D0 对账能发现用户已变化',p.reconcile()?.state==='user_mismatch');
  const old=p.t.file,n=p.t.writes;
  const result=p.restore();
  check('D1 用户不匹配时恢复入口本身阻止写入，原快照不变',result?.ok===false&&p.t.writes===n&&p.t.file===old,
    '额外写入批次 '+(p.t.writes-n)+'，快照保留 '+!!p.t.file);
  p=phone();p.t.user=10;const activation=p.activate();
  check('D2 主用户专用实现遇到用户 10 拒绝启用',activation?.ok===false&&p.t.writes===0);
  p=phone();p.activate();const tx=p.snapshot();tx.phase='future_unknown';p.t.file=JSON.stringify(tx);
  const before=p.t.file,w=p.t.writes;
  check('D3 未知阶段不允许自动还原或切换',p.activate('save')?.ok===false&&p.t.file===before&&p.t.writes===w);
  p=phone();p.activate();const prepared=p.snapshot();p.restore();prepared.phase='prepared';p.t.file=JSON.stringify(prepared);
  p.t.failClear=true;
  check('D4 清理 prepared 失败时不报告空闲',p.reconcile()?.state!=='idle'&&!!p.t.file);
  p=phone();p.activate();const oldTx=p.snapshot();p.restore();oldTx.phase='prepared';p.t.file=JSON.stringify(oldTx);
  p.t.deferRead=true;p.reconcile();
  const a=p.activate('save');const next=p.t.file;
  const stale=p.t.delayed.shift();if(stale)stale();
  check('D5 对账旧回调不能清掉新快照，或新操作被串行阻挡',
    a?.ok===true?(!!next&&p.t.file===next):!!a&&a.ok===false,
    '新场景已生效 '+!!a?.ok+'，剩余快照 '+(p.snapshot()?.phase||'无'));
});
group('E  变更与乱序',()=>{
  const a=app();a.goto('apps');a.state.cfg.version++;a.ctx.Home.reloadCfg();a.flush();
  a.ctx.Apps.toggleJoin(0);a.state.cfg.updated='12-23 23:30';a.ctx.Home.reloadCfg();a.flush();
  check('E1 只更新配置时间，不覆盖本地取消参与的选择',a.ctx.Apps.list()[0]?.on===false);
  a.ctx.confirm=()=>false;a.state.cfg.frozen=[{pkg:'org.demo.two',label:'乙'}];a.ctx.Home.reloadCfg();a.flush();
  check('E2 本地名单改过，收到不同名单时允许拒绝覆盖',a.ctx.Apps.list()[0]?.pkg==='org.demo.one'&&a.ctx.Apps.list()[0].on===false);
  const b=app();b.goto('apps');b.state.cfg.version++;b.ctx.Home.reloadCfg();b.flush();
  b.state.cfg.frozen=[];b.ctx.Home.reloadCfg();b.flush();
  check('E3 明确的空名单可取消全部参与',b.ctx.Apps.list().length===0);
  const m=app();m.state.downloadReorder=true;let callbackError='';
  try{m.ctx.XB.provider.refresh('download',true);m.flush();}catch(e){callbackError=e.name;}
  const current=m.ctx.XB.store.get('download');
  check('E4 下载批次乱序时，仍按 ID 取正确的统计',!callbackError&&current.status==='ok'&&current.data?.numActive===2,callbackError?'回调抛出 '+callbackError:'');
  const p=phone();p.activate();const old=p.snapshot();p.restore();old.phase='prepared';p.t.file=JSON.stringify(old);
  p.t.deferRead=true;p.reconcile();
  const newer=JSON.stringify({...old,phase:'active',transactionId:'tx-new'});p.t.file=newer;
  const delayed=p.t.delayed.shift();if(delayed)delayed();
  check('E5 旧回调返回前文件已换为另一事务，不能清理新文件',p.t.file===newer);
  const q=phone();q.activate();const raw=q.snapshot();delete raw.before.zen;q.t.file=JSON.stringify(raw);
  const pre=q.t.file,n=q.t.writes;
  check('E6 缺少原值的合法 JSON 也要保留并阻止写入',q.restore()?.ok===false&&q.t.file===pre&&q.t.writes===n);
  const x=phone();x.t.failFreeze=true;x.activate();const last=x.t.file, jobs=x.t.writes;
  x.t.failFreeze=false;
  check('E7 冻结超时后，点另一场景不能自动开始第二笔写入',x.activate('save')?.ok===false&&!!last&&x.t.file===last&&x.t.writes===jobs);
  const y=phone();y.activate();y.t.window=1;y.t.failFreeze=true;const v=y.activate();
  check('E8 同场景重新对齐遇到超时也留下待恢复状态',v?.ok===false&&y.snapshot()?.phase==='recovery_required');
  const z=phone();z.activate();z.t.deferRead=true;let result;
  z.E.reconcile((e,r)=>{result=r;});z.restore();
  const reply=z.t.delayed.shift();if(reply)reply();
  check('E9 退出以后迟到的查询不能再把界面报成已生效',result?.state!=='active'&&z.t.file===null);
});
group('F  异步桥、过期回调和互斥',()=>{
  const p=phone(), N=p.c.Native;
  let claims=0, persisting=[], held=false, forbid=false;
  N.beginWrite=()=>{if(held||forbid)return false;held=true;claims++;return true;};
  N.endWrite=()=>{held=false;};
  N.updateSceneSnapshot=(before,next)=>{
    if(!held || (p.t.file||'')!==before) return 'err:changed';
    persisting.push(next?JSON.parse(next).phase:'deleted');
    p.t.file=next||null;
    return 'ok';
  };
  delete N.saveSceneSnapshot;delete N.clearSceneSnapshot;
  check('F1 新桥写入三个阶段',p.activate()?.ok&&claims===1&&!held&&persisting.join('/')==='prepared/applying/active');
  const pre=p.t.file;
  forbid=true;
  check('F2 其他页面写入时不能恢复',p.restore()?.reason==='busy'&&p.t.file===pre);
  forbid=false;
  check('F3 恢复、删除都需持有写入权',p.restore()?.ok&&p.t.file===null&&persisting.slice(-2).join('/')==='restoring/deleted'&&!held);
  p.activate();p.t.deferRead=true;let rr;
  p.E.restore(r=>rr=r);
  p.t.file=JSON.stringify({...p.snapshot(),transactionId:'external'});
  const n=p.t.writes;p.t.delayed.shift()();
  check('F4 再次读取前快照变更，拒绝覆盖并释放锁',rr?.ok===false&&p.t.writes===n&&p.snapshot().transactionId==='external'&&!held);
  const ctx=app(),c=ctx.ctx,X=c.XB,old=X.cfg();
  let pending=[],responses=0;
  c.Native.requestInfo=(kind,id)=>pending.push(id);
  X.loadConfig(()=>responses++);
  check('F5 配置读取中，不会启动新场景',X.configBusy&&X.cfg()===old&&X.refreshConfig(0)===false);
  let result;X.sceneEngine.activate('game',v=>result=v);
  check('F6 入口硬拦截同步中的新事务',result?.reason==='config_loading'&&!X.writer.busy());
  c.__info(pending[0],'{"buttons":"bad"}');c.__info(pending[0],'{"buttons":[]}');
  check('F7 错误配置与重复回调不覆盖旧值',!X.configBusy&&X.cfg()===old&&responses===1);
  let received=[],id='';
  c.Native.runWrite=(cmd,key)=>{id=key;};
  X.sh("test",v=>received.push(v),true);
  c.__sh(id,'null');c.__sh(id,JSON.stringify(success('ignored')));
  check('F8 无效命令响应只报告一次未知',received.length===1&&received[0].err==='outcome_unknown');
  X.loadConfig();
  const exp=[...ctx.timers.values()].find(x=>x.ms===15000);
  exp.fn();c.__info(pending[1],'{"buttons":[]}');
  check('F9 过期配置回调无效且解除等待',!X.configBusy&&X.cfg()===old);
  let count=0;
  X.writeAction(done=>{X.writeAction(()=>count++);done();});
  check('F10 快捷动作不能相互插入',count===0&&!X.writer.busy());
});
group('G  页面可见性与设备结果',()=>{
  const a=app(), c=a.ctx, X=c.XB;
  function visibility(hidden){c.document.hidden=hidden;a.events.visibilitychange.forEach(fn=>fn());a.flush();}
  function timers(ms){return [...a.timers.values()].filter(t=>t.ms===ms).length;}
  check('G1 首页只有一个心跳和一个轮询',timers(20000)===1&&timers(5000)===1&&timers(2000)===0);
  visibility(true);
  check('G2 隐藏时暂停首页和心跳',!timers(20000)&&!timers(5000));
  visibility(false); visibility(false);
  check('G3 重复恢复不累积定时器',timers(20000)===1&&timers(5000)===1);
  a.goto('dl');
  check('G4 只在下载页面开启下载明细轮询',timers(2000)===1&&!timers(5000));
  visibility(true); check('G5 后台下载界面无轮询',!timers(2000));
  visibility(false);a.goto('home');check('G6 离开下载页停止其轮询',!timers(2000));
  check('G7 核心包禁用保护',X.protectedPackage('com.termux')&&X.protectedPackage('com.xiaoban.tools')&&!X.protectedPackage('org.demo.one'));
  check('G8 限制外部地址',X.webUrl('https://example.com')&&!X.webUrl('file:///android_asset/')&&!X.webUrl('https://test@example.org'));
  a.state.cfg={buttons:[{action:'volume80',title:'音量'}]};
  X.loadConfig();
  let writes=[],level=3;
  X.sh=(cmd,cb,write)=>{
    if(write){writes.push(cmd);level=12;cb(success(''));return;}
    cb(success('volume is '+level+' in range [0..15]'));
  };
  X.actions.execute(0);
  check('G9 媒体最大值 15 时写入 12，并再次读取',writes.length===1&&writes[0].endsWith(' 12')&&a.get('toast').textContent.includes('80%'));
  X.sh=(cmd,cb,write)=>{if(write)writes.push(cmd);cb(failure('offline'));};
  X.actions.execute(0);
  check('G10 读音量失败时不猜档位，也不占用写入口',writes.length===1&&!X.writer.busy());
  a.state.cfg=sample(); X.loadConfig();a.goto('apps');
  const size=c.Apps.list().length;
  c.Apps.act(0,'unfreeze',true);
  check('G11 解冻无法确认时不移除名单记录',size===1&&c.Apps.list().length===size&&!X.writer.busy());
  let before=writes.length;c.confirm=()=>false;X.actions.execute(0);
  check('G12 未确认的旧版自定义动作不会执行',writes.length===before);
  const z=app({buttons:[]});check('G13 未提供冻结名单时不擅自参与 13 个应用',z.ctx.Apps.joinedCount()===0);
});
group('H  中断恢复、配置晚到与本机保存失败',()=>{
  let p=phone();p.activate();const original=p.snapshot();p.t.window=1;
  const result=p.activate();
  check('H1 重对齐先记录 applying，验证后回到 active 且保留原值',
    result?.realigned&&p.t.saves.slice(-2).join('/')==='applying/active'&&
    p.snapshot().transactionId===original.transactionId&&p.snapshot().before.animation.window===1);
  p=phone();p.t.failFreeze=true;p.activate();
  const before=p.t.file,writes=p.t.writes;
  let confirms=0;p.c.confirm=()=>{confirms++;return false;};
  p.c.Scene.restore();
  check('H2 恢复前可取消，保留快照且没有反向写入',confirms===1&&p.t.file===before&&p.t.writes===writes&&!p.X.writer.busy());
  p.c.Scene.quick('kill');let ran=false;p.X.writeAction(()=>{ran=true;});
  check('H3 待恢复时禁止插入设备写入，写入锁能释放',!ran&&p.t.writes===writes&&!p.X.writer.busy());
  p.c.confirm=()=>true;p.c.Scene.restore();
  check('H4 人工确认后能完成恢复',p.t.file===null&&p.t.zen===0&&p.t.pkg===0);
  const late=app();late.goto('scene');
  late.state.cfg.frozen.push({pkg:'org.demo.two'});late.ctx.XB.loadConfig();late.flush();
  check('H5 未打开应用页时，名单更新能同步到场景说明',!late.get('list')&&late.get('dGame').textContent.includes('冻结 2 个'));
  let bad=app();bad.state.malformedTasks=[null];
  bad.ctx.XB.provider.refresh('download',true);bad.flush();
  check('H6 下载任务格式异常能退出请求，并提示过期',['stale','error'].includes(bad.ctx.XB.store.get('download').status));
  bad.state.malformedTasks=[{gid:"bad'id",status:'active'}];bad.goto('dl');
  check('H7 非法任务标识不能写进按钮',!bad.get('dlList').innerHTML.includes("bad'id")&&bad.get('dlStat').textContent.includes('格式异常'));
  const a=app(),c=a.ctx,open=()=>a.get('sheet').classList.contains('on');
  c.localStorage.setItem=()=>{throw new Error('storage full');};
  a.goto('apps');c.Apps.toggleJoin(0);
  check('H8 保存失败时保留原来的冻结选择',c.Apps.joinedCount()===1&&a.get('toast').textContent.includes('保存失败'));
  c.Apps.add('org.demo.more');
  check('H9 保存失败时不保留未落盘的新应用',c.Apps.list().length===1);
  a.goto('ai');c.AI.edit(-1);a.get('fName').value='测试保留输入';c.AI.save(-1);c.AI.render();
  check('H10 站点保存失败保留输入，未提交的卡片不出现',open()&&a.get('fName').value==='测试保留输入'&&!a.get('sites').innerHTML.includes('测试保留输入'));
  c.XB.closeSheet();a.goto('ch');c.CH.edit(-1);a.get('cName').value='测试保留输入';c.CH.save(-1);
  check('H11 渠道保存失败保留输入',open()&&a.get('cName').value==='测试保留输入'&&a.get('toast').textContent.includes('保存失败'));
  c.XB.closeSheet();a.goto('stat');c.XB.net.edit(-1);a.get('nfName').value='测试保留输入';c.XB.net.save(-1);
  check('H12 台账保存失败保留输入',open()&&a.get('nfName').value==='测试保留输入'&&a.get('toast').textContent.includes('保存失败'));
});
group('I  首页冷启动、超时与体检',()=>{
  const a=app(sample(),{holdQueries:true}),c=a.ctx,X=c.XB;
  check('I1 首页只发代理和下载摘要，不轮询服务列表',a.calls.query===2&&!a.calls.service&&X.online);
  X.check();X.check();a.flush();
  check('I2 摘要无响应，新的心跳仍可送达，重复点检查只探一次',a.calls.ping===2&&X.online&&!X.checking);
  const late=a.state.held.slice();
  const slow=[...a.timers.values()].filter(t=>t.ms===29000);
  slow.forEach(t=>t.fn());
  check('I3 摘要超时能结束加载，连接状态独立',slow.length===2&&X.store.get('download').status==='error'&&X.online);
  a.state.holdQueries=false; X.check(true);a.flush();
  const current=X.store.get('download');
  check('I4 点顶部重试能跳过失败退避并刷新数据',current.status==='ok'&&a.calls.download===1&&a.calls.ping===3);
  late.forEach(id=>c.__sh(id,JSON.stringify(failure('late'))));
  check('I5 旧查询迟到不覆盖重试结果',X.store.get('download').status==='ok'&&X.store.get('download').updatedAt===current.updatedAt);
  a.state.svc='7912 200\n7913 000\n8420 200\n8894 200\n9090 200';a.goto('stat');
  let h=X.store.get('health').data;
  check('I6 6800 通过真正的统计 RPC 确认，未对其发 GET',a.calls.ariaProbe===1&&!a.state.svcCmd.includes('6800')&&!a.state.svcCmd.includes('/jsonrpc')&&h.up[6800]&&h.okN===6);
  check('I7 7913 关闭时只在状态页显示未连接',!h.up[7913]&&a.get('svcGrid').innerHTML.includes('7913 未连接'));
  a.goto('home');
  check('I8 可选服务关闭不占首页提醒',!a.get('homeBody').innerHTML.includes('未确认')&&a.get('homeBody').innerHTML.includes('没有要处理的事'));
  a.state.downloadError=true;a.goto('stat');
  check('I9 RPC 错误不算正常，其他服务仍可显示',X.store.get('health').data.okN===5&&a.get('svcGrid').innerHTML.includes('6800 RPC 未确认'));
  a.state.downloadError=false;a.state.invalidAria=true;c.Stat.svc();a.flush();
  check('I10 空统计对象不可当下载正常',!X.store.get('health').data.up[6800]);
  a.state.invalidAria=false;a.state.wrongId=true;a.state.svc='7912 200\n7913 404\n8420 200\n8894 200\n9090 401';
  c.Stat.svc();a.flush();h=X.store.get('health').data;
  check('I11 RPC 标识不匹配及其他端口 4xx 均不报正常',!h.up[6800]&&!h.up[7913]&&!h.up[9090]&&a.get('svcGrid').innerHTML.includes('可达 401'));
  const b=app(sample(),{offline:true});
  check('I12 首次探测失败不启动摘要洪峰，可点击重试',!b.ctx.XB.online&&!b.calls.query&&b.get('stateTxt').textContent.includes('重试'));
  b.state.offline=false;b.ctx.XB.check(true);b.flush();
  check('I13 重连只触发一次数据刷新',b.ctx.XB.online&&b.calls.proxy===1&&b.calls.download===1);
  const d=app();let ids=[];d.ctx.Native.runWrite=(cmd,id)=>ids.push(id);
  d.ctx.XB.sh('echo xb',()=>{},true);
  check('I14 手动动作即便内容与心跳相同也保留写入超时',ids.length===1&&[...d.timers.values()].some(t=>t.ms===160000));
  const q=d.calls.query;d.goto('dl');const beforeAdd=d.calls.query;
  d.get('dlUrl').value='https://example.org/test';d.ctx.Dl.add();d.flush();
  check('I15 添加操作走普通通道，添加后只刷新一次',beforeAdd===q+1&&d.calls.add===1&&d.calls.query===beforeAdd+1&&d.get('dlUrl').value==='');
  const slowBoot=app(sample(),{offline:true});
  const retry=[...slowBoot.timers.entries()].find(([,t])=>t.ms===3000);
  slowBoot.state.offline=false;
  if(retry){slowBoot.timers.delete(retry[0]);retry[1].fn();slowBoot.flush();}
  check('I16 首次探测未响应，3 秒后只重试连接，成功后自动加载摘要',slowBoot.calls.ping===2&&slowBoot.ctx.XB.online&&slowBoot.calls.proxy===1&&!slowBoot.calls.other);
  check('I17 手动恢复后取消预定重试',![...b.timers.values()].some(t=>t.ms===3000));
  const away=app(sample(),{offline:true});
  away.ctx.document.hidden=true;away.events.visibilitychange.forEach(fn=>fn());
  check('I18 退到后台取消重试，不请求其他服务',![...away.timers.values()].some(t=>t.ms===3000)&&!away.calls.query);
});
group('J  白名单选择和命令确认',()=>{
  const a=app(sample(),{newMilletChoice:true});
  const shown=()=>a.get('homeBody').innerHTML.includes('需要维护小米后台白名单吗');
  check('J1 符合升级条件只显示提示，不自动启用',shown()&&!a.state.milletWrites.length);
  a.ctx.confirm=()=>false;a.ctx.Apps.chooseMillet();
  check('J2 取消不写系统开关且提示消失',!shown()&&!a.state.milletWrites.length&&a.data.xb_millet_hint_seen==='1');
  a.goto('apps');a.goto('home');
  check('J3 途经应用页后不再重复提醒',!shown());
  const b=app(sample(),{newMilletChoice:true});b.ctx.Apps.chooseMillet();
  check('J4 只有确认后才开启',b.state.milletWrites.length===1&&b.state.milletWrites[0]===true);
  const c=app();let asks=0,writes=0;
  c.ctx.confirm=msg=>{if(msg.includes('mock-only')) asks++;return true;};
  c.ctx.Native.runWrite=(cmd,id)=>{if(cmd==='mock-only')writes++;c.ctx.__sh(id,JSON.stringify(success('')));};
  c.ctx.XB.actions.execute(0);c.ctx.XB.actions.execute(0);
  check('J5 旧版自定义命令每次都先展示并要求确认',asks===2&&writes===2&&!c.ctx.XB.writer.busy());
  c.ctx.confirm=()=>false;c.ctx.XB.actions.execute(0);
  check('J6 取消后不执行命令',writes===2&&!c.ctx.XB.writer.busy());
});
group('K  时光机在命令服务离线时可独立打开',()=>{
  const a=app(sample(),{offline:true}),c=a.ctx;
  const ops=[];
  c.Native.timeRequest=(op,arg,id)=>{
    ops.push(op);
    const payload=op==='state'?{enabled:false,permission:true,excluded:[]}:
      {date:arg,dayStart:1000000,dayEnd:87400000,overview:{effectiveMs:5400000,unlockCount:2,switchCount:4,appCount:1},
       timeline:[],ranking:[],hours:Array(24).fill(0),completeness:{level:'full',ratio:1}};
    c.__tr(id,JSON.stringify(payload));
  };
  check('K1 首页保留时光机入口',a.get('homeBody').innerHTML.includes('使用时光机'));
  a.goto('time');
  check('K2 离线仍可通过本地桥读取，记录开关保持关闭',ops.join('/')==='state/day'&&a.get('tmRoot').innerHTML.includes('1小时30分')&&a.get('tmRoot').innerHTML.includes('已关闭'));
  a.state.offline=false;c.XB.check(true);a.flush();
  check('K3 连接恢复不刷新或改写本地历史',ops.join('/')==='state/day'&&c.XB.online);
  c.__xbBack();
  check('K4 返回系统页仍有入口',c.XB.nav.current()==='system'&&a.get('pg-system').innerHTML.includes('使用时光机'));
});
group('L  前后台断联与连接诊断',()=>{
  const visible=(a,on)=>{
    a.ctx.document.hidden=!on;
    a.events.visibilitychange.forEach(fn=>fn());
  };
  const timers=(a,ms)=>[...a.timers.entries()].filter(([,t])=>t.ms===ms);
  function fire(a,ms){
    const match=timers(a,ms)[0];
    if(!match) return false;
    a.timers.delete(match[0]);match[1].fn();a.flush();return true;
  }
  const a=app(), X=a.ctx.XB;
  let writes=0, opens=0;
  a.ctx.Native.runWrite=()=>writes++;
  a.ctx.Native.openApp=()=>opens++;
  visible(a,false);
  a.state.offline=true;a.state.reason='timeout';
  visible(a,true);
  check('L1 回前台先核实，不沿用旧的在线状态或请求摘要',!X.online&&X.checking&&a.calls.query===2);
  a.flush();
  check('L2 热启动失败也有一次快速补查',timers(a,3000).length===1&&a.get('homeBody').innerHTML.includes('HTTP 检查都超时'));
  check('L3 持续失败时不循环补查',fire(a,3000)&&!X.online&&!timers(a,3000).length);
  const before=a.calls.ping;
  visible(a,false);visible(a,true);a.flush();X.link.returned();
  check('L4 每轮切回重新获得补查，原生回调不重复发送',a.calls.ping===before+1&&timers(a,3000).length===1);
  a.state.reason='reconnecting';fire(a,3000);
  check('L5 已请求唤醒仍保持离线，仅等待复核',!X.online&&a.get('stateTxt').textContent==='正在重连'&&timers(a,1500).length===1);
  a.state.offline=false;
  check('L6 复核通过只刷新一次，未发送任何写入或打开终端',fire(a,1500)&&X.online&&a.calls.proxy===2&&a.calls.download===2&&!writes&&!opens);
  X.link.show();
  check('L7 自动恢复后能查看上一次异常，默认关闭唤醒',a.get('linkBox').innerHTML.includes('上次断联')&&a.get('linkBox').innerHTML.includes('命令恢复')&&a.get('linkBox').innerHTML.includes('已关闭'));
  for(let i=0;i<10;i++){
    visible(a,false);a.state.offline=true;visible(a,true);a.flush();
    a.state.offline=false;
    if(!fire(a,1500)||!X.online) throw Error('未恢复');
  }
  check('L8 连续十次切换和复核均无重复操作、计时器累积或前台跳转',
    !writes&&!opens&&timers(a,20000).length===1&&!timers(a,1500).length&&a.calls.proxy===12);
  const b=app(sample(),{offline:true,reason:'reconnecting'});
  visible(b,false);
  check('L9 已发唤醒后退到后台也取消复核',!timers(b,1500).length);
  const c=app(), ids=[], orig=c.ctx.Native.run;
  c.ctx.Native.run=(cmd,id)=>cmd==='echo xb'?ids.push(id):orig(cmd,id);
  c.ctx.XB.check();visible(c,false);visible(c,true);
  c.ctx.__sh(ids[1],JSON.stringify(failure('auth')));
  c.ctx.__sh(ids[0],JSON.stringify(success('xb')));
  check('L10 之前的成功晚到不能覆盖新会话的认证失败或触发唤醒',ids.length===2&&!c.ctx.XB.online&&
    c.get('homeBody').innerHTML.includes('拒绝授权')&&!timers(c,3000).length&&!timers(c,1500).length);
  const d=app(sample(),{offline:true,reason:'refused'}),D=d.ctx.XB;
  let detail=null,info=0,enabled=0;
  d.ctx.Native.openAppDetails=self=>detail=self;
  d.ctx.Native.configureReconnect=()=>enabled++;
  d.ctx.Native.reconnectState=()=>'revoked';
  d.ctx.Native.requestInfo=(kind,id)=>{
    if(kind==='peers'){info++;d.ctx.__info(id,JSON.stringify({agent:'200',images:'timeout'}));}
    else d.ctx.__info(id,'');
  };
  D.link.show();D.link.compare();D.link.details(false);
  const content=()=>d.get('linkBox').innerHTML;
  check('L11 未监听时能看对照、打开后台设置，权限状态可见且不会申请权限',content().includes('是否启动')&&
      content().includes('7912 HTTP 200')&&content().includes('8420 超时')&&content().includes('缺少权限')&&
      info===1&&!d.calls.query&&d.calls.ping===1&&!D.online&&detail===false&&!enabled);
  D.link.configure();D.link.details(true);
  check('L12 只有点击设置才请求原生对话，权限页可独立打开',enabled===1&&detail===true);
  D.closeSheet();d.goto('stat');
  check('L13 离线打开体检页不会通过失联的命令服务查询其他端口',!d.calls.query&&d.get('svcGrid').textContent.includes('连接诊断'));
  d.state.offline=false;D.check(true);d.flush();
  check('L14 恢复后状态页补读一次，体检和代理都能恢复',D.online&&d.calls.service===1&&d.calls.proxy===1);
  const e=app(sample(),{offline:true,reason:'command'}),E=e.ctx.XB;
  E.link.show();e.state.reason='unconfirmed';fire(e,3000);
  check('L15 持续离线时更新失败原因，不重复唤醒',e.get('linkBox').innerHTML.includes('仍超时')&&
      e.get('homeBody').innerHTML.includes('仍超时')&&!timers(e,1500).length&&!timers(e,3000).length);
  const f=app(null,{offline:true,reason:'timeout'});
  f.state.cfg=sample();f.state.offline=false;fire(f,3000);
  check('L16 首次配置未取到时，重连会补取',f.ctx.XB.cfg().buttons?.length===1);
  const g=app(sample(),{offline:true,reason:'timeout'});
  g.state.offline=false;g.ctx.XB.lastCheckAt=0;g.ctx.XB.link.returned();g.flush();
  check('L17 未触发 visibilitychange 时仍能由原生回前台通知恢复',g.ctx.XB.online&&!timers(g,3000).length);
});
console.log('\n合计 '+(good+bad)+' 项，通过 '+good+'，未通过 '+bad+'，执行异常 '+errors);
process.exitCode=errors?2:bad?1:0;
