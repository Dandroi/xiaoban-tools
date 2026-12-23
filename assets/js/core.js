/* core.js —— 桥、通用工具、分页框架、连接状态、远程配置。
 * 规矩：模块之间不直接互相调用，只通过 XB.* 暴露的接口和 hooks 通信。
 * 加新功能 = 新建一个 js，调 XB.tab({...}) 注册，再在 index.html 里加一行 script。
 */
var XB = window.XB = {
  tabs: [],              /* 兼容旧注册（测试还在用） */
  pages: {},             /* 页面注册表：id -> 页面定义 */
  hooks: { connect: [], config: [] },
  online: false,
  activeTab: ""          /* 当前在哪个页面（page id），给需要「只在前台才轮询」的模块用 */
};

function $(id){ return document.getElementById(id); }
XB.$ = $;

XB.esc = function(s){
  return String(s == null ? "" : s).replace(/[<>&"]/g, function(c){
    return {"<":"&lt;", ">":"&gt;", "&":"&amp;", '"':"&quot;"}[c];
  });
};

/* ---------- 桥：往手机服务发一条命令 ---------- */
var _pending = Object.create(null), _seq = 0, _session = Math.random().toString(36).slice(2);

function request(kind, send, cb, ms){
  var id = _session + "-" + (++_seq), timer;
  var failed = kind === "info" ? "" : {code:-1, out:"", err:"outcome_unknown"};
  function complete(value){
    if(!_pending[id]) return;
    delete _pending[id];
    clearTimeout(timer);
    cb(value);
  }
  _pending[id] = {kind:kind, finish:complete};
  timer = setTimeout(function(){ complete(failed); }, ms);
  try{ send(id); }catch(e){
    if(!_pending[id]) throw e;
    complete(failed);
  }
}
window.__sh = function(id, raw){
  var entry = _pending[id], r;
  if(!entry || entry.kind !== "sh") return;
  try{ r=JSON.parse(raw); }catch(e){}
  if(!r || !Number.isInteger(r.code) || typeof r.out !== "string")
    r={code:-1, out:"", err:"outcome_unknown"};
  entry.finish(r);
};
window.__info = function(id, value){
  var entry = _pending[id];
  if(entry && entry.kind === "info") entry.finish(typeof value === "string" ? value : "");
};
XB.sh = function(cmd, cb, write, kind){
  var summary=!write && kind==="summary";
  request("sh", function(id){
    if(write && Native.runWrite) Native.runWrite(cmd, id);
    else if(summary && Native.query) Native.query(cmd,id);
    else Native.run(cmd, id);
  }, cb || function(){}, !write && cmd==="echo xb" ? 10000 : summary ? 29000 : 160000);
};
// Short budget only for disposable page data. Scene writes and verification keep their own path.
XB.query = function(cmd, cb){ XB.sh(cmd, cb, false, "summary"); };
XB.info = function(kind, cb){
  if(typeof Native !== "undefined" && Native.requestInfo){
    request("info", function(id){ Native.requestInfo(kind,id); }, cb, 15000);
  }else{
    // Offline harness and the v1.1 bridge.
    var raw="";
    try{ raw=kind==="config" ? Native.fetchConfig() : Native[kind](); }catch(e){}
    cb(raw);
  }
};

// A scene owns one lease throughout capture, mutation, verification and compensation.
var _writing = false;
XB.writer = {
  busy:function(){ return _writing; },
  begin:function(){
    if(_writing) return false;
    try{ if(Native.beginWrite && !Native.beginWrite()) return false; }
    catch(e){ return false; }
    _writing=true;
    return true;
  },
  end:function(){
    if(!_writing) return;
    _writing=false;
    try{ if(Native.endWrite) Native.endWrite(); }catch(e){}
  }
};
// 单项操作也要避开上次未完成的写入。peek 在持有写入权时同步读取文件。
XB.beginAction = function(){
  if(!XB.online){ XB.toast("命令服务没连上"); return false; }
  if(!XB.writer.begin()){ XB.toast("设备忙或当前并非主用户"); return false; }
  if(!XB.sceneEngine || !XB.sceneEngine.peek) return true;
  var allowed=false;
  try{
    XB.sceneEngine.peek(function(err,tx){
      allowed=!err && (!tx || (tx.userId===0 && tx.phase==="active"));
    });
  }catch(e){}
  if(!allowed){
    XB.writer.end();
    XB.toast("请先到场景页核对并处理上次的快照");
  }
  return allowed;
};
XB.writeAction = function(run){
  if(!XB.beginAction()) return;
  var finished=false;
  function finish(msg){
    if(finished) return;
    finished=true;
    XB.writer.end();
    if(msg) XB.toast(msg);
  }
  try{ run(finish); }catch(e){ finish("操作中断，请核对实际状态"); }
};

/* ---------- 提示条 ---------- */
XB.toast = function(msg, ms){
  var t = $("toast");
  if(!t) return;
  t.textContent = String(msg || "");
  t.classList.add("on");
  clearTimeout(t._t);
  t._t = setTimeout(function(){ t.classList.remove("on"); }, ms || 2600);
};

/* ---------- 底部面板 ---------- */
XB.openSheet = function(html){
  $("sheetBody").innerHTML = html || "";
  $("mask").classList.add("on");
  $("sheet").classList.add("on");
};
XB.closeSheet = function(){
  $("mask").classList.remove("on");
  $("sheet").classList.remove("on");
  $("sheetBody").innerHTML = "";
};

/* ---------- 页面注册 ----------
 * XB.page({ id, label, icon, mount(root), show(), hide() })
 * 只说明「这是个页面」，放在哪个导航位置由 nav.js 的导航配置决定。
 * XB.tab() 保留兼容：旧模块照原来的写法注册即可，同时记进 tabs 列表。
 */
XB.page = function(def){ if(def && def.id) XB.pages[def.id] = def; return def; };
XB.tab = function(def){ XB.page(def); XB.tabs.push(def); return def; };

XB.goto = function(id){ if(XB.nav) XB.nav.goto(id); };

/* ---------- 连接状态（谁是"在线"只有一个答案，放 core） ---------- */
XB.onConnect = function(fn){ XB.hooks.connect.push(fn); };
XB.onConfig = function(fn){
  XB.hooks.config.push(fn);
  if(XB._cfgFired) fn(XB.cfg());
};

XB.setOn = function(online,reason){
  var updated=XB.linkReason!==reason;
  XB.linkReason=reason;
  var changed=!XB.checked || XB.online !== online;
  XB.online=online;
  XB.checked=true;
  var d = $("dot"), s = $("stateTxt");
  if(d) d.className = "dot " + (online ? "ok" : "bad");
  if(s) s.textContent = online ? "已连接" : reason==="reconnecting" ? "正在重连" : "未连接 · 重试";
  if(!changed){
    if(updated && XB.activeTab==="home" && window.Home) Home.render();
    return;
  }
  XB.hooks.connect.forEach(function(fn){
    try{ fn(online); }catch(e){ if(window.console) console.warn("connect hook failed", e); }
  });
};

var checkId=0;
XB.cancelCheck=function(){
  checkId++;
  XB.checking=false;
};
XB.check = function(manual){
  if(XB.checking || document.hidden) return;
  var id=++checkId;
  XB.checking=true;
  XB.lastCheckAt=Date.now();
  var wasOnline=XB.online, s=$("stateTxt"), d=$("dot");
  if(manual || !XB.checked){
    if(s) s.textContent="检查中";
    if(d) d.className="dot";
  }
  XB.sh("echo xb", function(r){
    if(id!==checkId) return;
    XB.checking=false;
    if(document.hidden) return;
    var ok=r.code===0 && (r.out || "").trim()==="xb";
    XB.setOn(ok,ok?"ready":r.err||"unavailable");
    if(XB.link) XB.link.result();
    if(!manual) return;
    if(!XB.online){ XB.toast(XB.link ? XB.link.summary() : "本机命令未响应"); return; }
    // Reconnecting already starts Home.poll() via onConnect.
    if(wasOnline && XB.activeTab==="home" && window.Home) Home.poll(true);
    if(wasOnline && XB.activeTab==="stat" && window.Stat) Stat.show();
    XB.toast("命令服务已连接");
  });
};

/* ---------- 远程配置（小斑改手机上的 JSON，重开 app 即生效） ---------- */
var _cfg = null, _cfgRaw = "", _cfgAt = 0;
XB.cfg = function(){ return _cfg || {}; };

XB.validPackage=function(p){
  return typeof p==="string" && /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(p);
};
XB.protectedPackage=function(p){
  return ["com.xiaoban.tools","com.termux","com.termux.api","com.android.systemui","com.android.settings",
    "com.android.phone","com.miui.home","com.android.launcher3","com.miui.securitycenter"].indexOf(p)>=0;
};

XB.webUrl=function(u){
  if(typeof u!=="string" || !/^https?:\/\/[^\s"'<>\\]+$/i.test(u)) return false;
  try{ var url=new URL(u);return !!url.hostname && !url.username && !url.password; }
  catch(e){ return false; }
};
function validConfig(j){
  function record(x){ return !!x && typeof x==="object" && !Array.isArray(x); }
  if(!record(j) || !["buttons","frozen","sites"].some(function(k){return k in j;})) return false;
  if("buttons" in j && (!Array.isArray(j.buttons) || !j.buttons.every(function(b){
    return record(b) && typeof b.title==="string" && (!("cmd" in b) || typeof b.cmd==="string") &&
      (!("action" in b) || typeof b.action==="string") && (!("confirm" in b) || typeof b.confirm==="boolean");
  }))) return false;
  if("sites" in j && (!Array.isArray(j.sites) || !j.sites.every(function(s){
    return record(s) && typeof s.name==="string" && ["sid","key","url","site","pay","kind","c"].every(function(k){
      return !(k in s) || typeof s[k]==="string";
    });
  }))) return false;
  var seen = Object.create(null);
  return !("frozen" in j) || (Array.isArray(j.frozen) && j.frozen.every(function(it){
    var p=record(it) ? it.pkg : it;
    if(record(it) && "on" in it && typeof it.on!=="boolean") return false;
    if(!XB.validPackage(p) || XB.protectedPackage(p) || seen[p]) return false;
    seen[p]=true;
    return true;
  }));
}

function receiveConfig(raw){
  var j;
  try{ j=JSON.parse(raw); }catch(e){ return false; }
  if(!validConfig(j)) return false;
  if(raw === _cfgRaw) return true;
  _cfg=j;
  _cfgRaw=raw;
  XB._cfgFired=true;
  XB.hooks.config.forEach(function(fn){
    try{ fn(j); }catch(e){ if(window.console) console.warn("config hook failed",e); }
  });
  return true;
}
XB.loadConfig = function(cb){
  if(XB.configBusy) return false;
  XB.configBusy=true;
  _cfgAt=Date.now();
  if(!_cfg){
    try{ receiveConfig(localStorage.getItem("xb_tools_cfg") || ""); }catch(e){}
  }
  XB.info("config", function(raw){
    var ok=receiveConfig(raw);
    if(ok){
      try{ localStorage.setItem("xb_tools_cfg",raw); }catch(e){ XB.toast("本次配置已加载，未能缓存"); }
    }
    XB.configBusy=false;
    XB.configFailed=!ok;
    XB.configSource=ok ? "已同步" : (_cfg ? "用上次配置" : "本机设置");
    if(window.Home) Home.configReady();
    if(cb) cb(ok);
    if(XB.configRetry){
      XB.configRetry=false;
      if(!ok && XB.online && !document.hidden) XB.refreshConfig(0);
    }
  });
  return true;
};
XB.refreshConfig = function(minGap, cb){
  if(minGap && Date.now() - _cfgAt < minGap) return false;
  return XB.loadConfig(cb);
};
