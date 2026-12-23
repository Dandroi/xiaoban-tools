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
  return String(s || "").replace(/[<>&"]/g, function(c){
    return {"<":"&lt;", ">":"&gt;", "&":"&amp;", '"':"&quot;"}[c];
  });
};

/* ---------- 桥：往手机服务发一条命令 ---------- */
var _pending = {}, _seq = 0;

window.__sh = function(id, raw){
  var cb = _pending[id];
  if(!cb) return;
  delete _pending[id];
  var r;
  try{ r = JSON.parse(raw); }catch(e){ r = {code:-1, out:"", err:"parse"}; }
  cb(r);
};

XB.sh = function(cmd, cb){
  var id = "c" + (++_seq);
  _pending[id] = cb || function(){};
  try{ Native.run(cmd, id); }
  catch(e){ delete _pending[id]; (cb || function(){})({code:-1, out:"", err:"bridge"}); }
};

/* ---------- 提示条 ---------- */
XB.toast = function(msg, ms){
  var t = $("toast");
  if(!t) return;
  t.innerHTML = msg;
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
};

/* ---------- 页面注册 ----------
 * XB.page({ id, label, icon, mount(root), show(), hide() })
 * 只说明「这是个页面」，放在哪个导航位置由 nav.js 的导航配置决定。
 * XB.tab() 保留兼容：旧模块照原来的写法注册即可，同时记进 tabs 列表。
 */
XB.page = function(def){ if(def && def.id) XB.pages[def.id] = def; return def; };
XB.tab = function(def){ XB.page(def); XB.tabs.push(def); return def; };

XB.mountTabs = function(){
  var views = $("views"), bar = $("tabbar");
  XB.tabs.forEach(function(t, i){
    var sec = document.createElement("section");
    sec.className = "tab" + (i === 0 ? " on" : "");
    sec.id = "tab-" + t.id;
    views.appendChild(sec);

    var b = document.createElement("button");
    if(i === 0) b.className = "on";
    b.setAttribute("data-tab", t.id);
    b.innerHTML = (t.icon || "") + "<span>" + XB.esc(t.label) + "</span>";
    b.onclick = function(){ XB.goto(t.id); };
    bar.appendChild(b);
  });
  XB.tabs.forEach(function(t){
    try{ t.mount && t.mount($("tab-" + t.id)); }
    catch(e){ if(window.console) console.warn("mount " + t.id + " failed", e); }
  });
  XB.activeTab = XB.tabs.length ? XB.tabs[0].id : "";
};

XB.goto = function(id){
  var target = null;
  XB.tabs.forEach(function(t){ if(t.id === id) target = t; });
  if(!target) return;
  XB.activeTab = id;
  var secs = document.querySelectorAll(".tab");
  for(var i = 0; i < secs.length; i++) secs[i].classList.toggle("on", secs[i].id === "tab-" + id);
  var btns = document.querySelectorAll(".tabbar button");
  for(var j = 0; j < btns.length; j++) btns[j].classList.toggle("on", btns[j].getAttribute("data-tab") === id);
  window.scrollTo(0, 0);
  try{ target.show && target.show(); }
  catch(e){ if(window.console) console.warn("show " + id + " failed", e); }
};

/* ---------- 连接状态（谁是"在线"只有一个答案，放 core） ---------- */
XB.onConnect = function(fn){ XB.hooks.connect.push(fn); };
XB.onConfig = function(fn){ XB.hooks.config.push(fn); };

XB.setOn = function(online){
  XB.online = online;
  var d = $("dot"), s = $("stateTxt");
  if(d) d.className = "dot " + (online ? "ok" : "bad");
  if(s) s.textContent = online ? "已连接" : "服务没连上";
  XB.hooks.connect.forEach(function(fn){
    try{ fn(online); }catch(e){ if(window.console) console.warn("connect hook failed", e); }
  });
};

XB.check = function(){
  var s = $("stateTxt"), d = $("dot");
  if(s) s.textContent = "检查中";
  if(d) d.className = "dot";
  XB.sh("echo xb", function(r){
    XB.setOn(r.code === 0 && (r.out || "").indexOf("xb") >= 0);
  });
};

/* ---------- 远程配置（小斑改手机上的 JSON，重开 app 即生效） ---------- */
var _cfg = null, _cfgRaw = "", _cfgAt = 0;
XB.cfg = function(){ return _cfg || {}; };

/* 解析失败或结构不对就保留上一份配置，不拿坏配置覆盖好配置 */
XB.loadConfig = function(){
  var raw = "";
  try{ raw = Native.fetchConfig(); }catch(e){}
  var changed = false;
  if(raw && raw.length > 2 && raw !== _cfgRaw){
    try{
      var j = JSON.parse(raw);
      if(j && typeof j === "object"){
        _cfg = j;
        _cfgRaw = raw;
        changed = true;
        localStorage.setItem("xb_tools_cfg", raw);
      }
    }catch(e){}
  }
  if(!_cfg){
    var cached = localStorage.getItem("xb_tools_cfg");
    if(cached){ try{ var c = JSON.parse(cached); if(c && typeof c === "object") _cfg = c; }catch(e){} }
  }
  _cfgAt = Date.now();
  if(changed || !XB._cfgFired){
    XB._cfgFired = true;
    XB.hooks.config.forEach(function(fn){
      try{ fn(_cfg || {}); }catch(e){ if(window.console) console.warn("config hook failed", e); }
    });
  }
};

/* 回前台 / 手动刷新时用：minGap 毫秒内不重复拉 */
XB.refreshConfig = function(minGap){
  if(minGap && Date.now() - _cfgAt < minGap) return false;
  XB.loadConfig();
  return true;
};
