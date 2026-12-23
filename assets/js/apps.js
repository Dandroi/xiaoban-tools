/* apps.js —— 冻结名单 + 常驻守护。
 * 名单数据只在这里存，场景页通过 XB.apps 拿命令和数量。
 */
(function(){

  var KEY = "xiaoban_tools_v1";
  var DEFAULTS = [
    ["com.taobao.taobao", "淘宝"],
    ["com.taobao.idlefish", "闲鱼"],
    ["com.jingdong.app.mall", "京东"],
    ["com.xunmeng.pinduoduo", "拼多多"],
    ["com.sankuai.meituan", "美团"],
    ["com.xingin.xhs", "小红书"],
    ["com.ss.android.ugc.aweme", "抖音"],
    ["com.autonavi.minimap", "高德地图"],
    ["com.baidu.netdisk", "百度网盘"],
    ["com.zhihu.android", "知乎"],
    ["com.baidu.tieba", "贴吧"],
    ["com.didi.es.psngr", "滴滴出行"],
    ["ctrip.android.view", "携程"]
  ];

  var FROZEN = {}, known = false, refreshId = 0;
  function protectedPkg(p){
    return !XB.validPackage(p) || XB.protectedPackage(p);
  }
  var changes = [];  // 名单变化订阅者
  var ALL = null;    // 已装应用缓存

  var hadLocal = false;
  function load(){
    try{
      var v = JSON.parse(localStorage.getItem(KEY));
      if(v && Array.isArray(v.list)){
        hadLocal = true;
        v.list = v.list.filter(function(it){ return it && XB.validPackage(it.pkg); });
        v.list.forEach(function(it){ if(protectedPkg(it.pkg)) it.on=false; });
        return v;
      }
    }catch(e){}
    return { list: DEFAULTS.map(function(a){ return {pkg:a[0],label:a[1],on:false}; }) };
  }
  var D = load();
  function save(){
    try{ localStorage.setItem(KEY, JSON.stringify(D)); hadLocal=true; return true; }
    catch(e){ XB.toast("冻结名单保存失败，请检查存储空间"); return false; }
  }

  // 首页可以直接启动场景，名单不能依赖「应用」页是否已经打开。
  // 记录最近收到的名单内容。只改时间戳、按钮或站点时保留本地选择。
  XB.onConfig(function(cfg){
    if(!Array.isArray(cfg.frozen)) return;
    var next = cfg.frozen.map(function(x){
      if(typeof x === "string") return {pkg:x,label:x};
      var it = {pkg:x.pkg,label:x.label || x.pkg};
      if(x.on === false) it.on=false;
      return it;
    });
    var incoming=JSON.stringify(next), current=JSON.stringify(D.list);
    if(incoming === D.remoteList) return;
    var conflict = hadLocal && current !== incoming && current !== D.remoteList;
    if(!conflict || confirm("本机冻结名单与下发配置不同。用新名单（"+next.length+" 个）替换本机名单（"+D.list.length+" 个）？取消会保留本机选择。")){
      if(XB.activeTab === "apps") XB.closeSheet();
      D.list=next;
    }
    D.remoteList=incoming;
    if(!save()) XB.toast("本次配置仅临时生效，未能保存名单");
    Apps.renderList();
  });

  function fire(){
    var n = Apps.joinedCount();
    changes.forEach(function(fn){ try{ fn(n); }catch(e){} });
  }

  var HTML =
      '<div class="card">'
    +   '<div class="chead"><h3>冻结名单</h3><span id="cnt">—</span></div>'
    +   '<div id="list"></div>'
    +   '<button class="add" onclick="Apps.pick()">＋ 添加应用</button>'
    + '</div>'
    + '<div class="card">'
    +   '<div class="chead"><h3>常驻守护</h3><span id="gStat">—</span></div>'
    +   '<div class="row" style="border-bottom:none">'
    +     '<div class="info">'
    +       '<div class="nm">服务断了提醒我</div>'
    +       '<div class="pk">每 40 秒探一次 · 只报不打扰</div>'
    +     '</div>'
    +     '<button class="sw" id="gSw" onclick="Apps.toggleGuard()"></button>'
    +   '</div>'
    +   '<div class="hint">连续两次命令检查失败才会提醒。下载等可选服务单独在状态页查看。</div>'
    +   '<div class="row"><div class="info"><div class="nm">维护小米后台白名单</div>'
    +   '<div class="pk" id="milletStat">可选 · 每 5 分钟核对</div></div>'
    +   '<button class="sw" aria-label="维护小米后台白名单" id="milletSw" onclick="Apps.toggleMillet()"></button></div>'
    +   '<div class="hint">守护运行时检查 Termux 和 Termux:API，如有缺失则尝试补回。关闭后停止维护，保留现有系统设置。</div>'
    + '</div>';

  var hintKey="xb_millet_hint_seen", hint=false;
  function updateHint(){
    try{ hint=!!(Native.suggestMillet && Native.suggestMillet() && !localStorage.getItem(hintKey)); }
    catch(e){ hint=false; }
  }
  updateHint();

  var Apps = window.Apps = window.XB.apps = {
    needsMilletChoice:function(){ return hint; },
    chooseMillet:function(){
      if(!hint) return;
      updateHint();
      try{
        if(hint && confirm("升级后，守护只会检查命令服务。要同时维护小米的后台白名单吗？开启后约每 5 分钟核对 Termux 和 Termux:API。取消后可在「系统 → 应用」手动开启。")){
          Native.setMillet(true);
          XB.toast("已开启白名单维护，等待守护核对");
        }
        hint=false;
        try{localStorage.setItem(hintKey,"1");}catch(e){}
        if(window.Home) Home.render();
      }catch(e){ XB.toast("请前往系统 → 应用检查守护设置"); }
    },


    mount: function(root){
      root.innerHTML = HTML;
      Apps.renderList();
      XB.onConnect(function(online){ if(!online || XB.activeTab==="apps") Apps.refresh(); });
      Apps.initGuard();
    },

    /* ---------- 数据接口（给 scene 用） ---------- */
    list: function(){ return D.list; },
    joinedCount: function(){ return D.list.filter(function(x){ return x.on !== false; }).length; },
    onChange: function(fn){ changes.push(fn); fn(Apps.joinedCount()); },

    /* ---------- 渲染 ---------- */
    renderList: function(){
      var joinN = Apps.joinedCount();
      var cnt = XB.$("cnt");
      if(cnt) cnt.textContent = joinN + " / " + D.list.length + " 个参与";
      var box = XB.$("list");
      if(!box){ fire(); return; }
      if(!D.list.length){
        box.innerHTML = '<div class="hint">名单空的，点下面加。</div>';
      }else{
        box.innerHTML = D.list.map(function(it, i){
          var frozen = !!FROZEN[it.pkg];
          var join = (it.on !== false);
          return '<div class="row"><div class="info">'
               + '<div class="nm">' + XB.esc(it.label || it.pkg) + '</div>'
               + '<div class="pk">' + XB.esc(it.pkg) + (!known ? ' · 状态待核对' : frozen ? ' · 冻结中' : '') + (join ? '' : ' · 这次不冻') + '</div></div>'
               + '<button class="sw ' + (join ? 'on' : '') + '" onclick="Apps.toggleJoin(' + i + ')"></button>'
               + '<button class="dots" onclick="Apps.openItem(' + i + ')">⋯</button>'
               + '</div>';
        }).join("");
      }
      fire();
    },

    refresh: function(){
      var id=++refreshId;
      known=false;
      if(!XB.online){ Apps.renderList(); return; }
      XB.sh("pm list packages -d --user 0",function(r){
        if(id !== refreshId) return;
        FROZEN={};
        known=r.code===0;
        (r.out || "").split(/\s+/).forEach(function(line){
          if(!line) return;
          if(!/^package:[\w.]+$/.test(line)){ known=false; return; }
          FROZEN[line.slice(8)]=1;
        });
        Apps.renderList();
      });
    },

    toggleJoin: function(i){
      var it = D.list[i];
      if(!it) return;
      if(protectedPkg(it.pkg)){ XB.toast("这个应用需要保持运行"); return; }
      var before=it.on;
      it.on = (it.on === false);
      if(!save()){ it.on=before; return; }
      Apps.renderList();
      var nm = it.label || it.pkg;
      if(it.on) XB.toast("已加回场景：" + nm);
      else XB.toast("这次不冻：" + nm + (FROZEN[it.pkg] ? "（它现在还冻着，解冻要点 ⋯）" : ""), 3500);
    },

    openItem: function(i){
      var it = D.list[i];
      if(!it) return;
      var frozen = !!FROZEN[it.pkg];
      var join = (it.on !== false);
      XB.openSheet(
          '<h2>' + XB.esc(it.label || it.pkg) + '</h2>'
        + '<div class="hint" style="margin:-6px 0 14px">' + XB.esc(it.pkg) + '</div>'
        + (!known ? '<button class="btn ghost" onclick="XB.closeSheet();Apps.refresh()">重新读状态</button>' : frozen
            ? '<button class="btn primary" onclick="Apps.act(' + i + ',&quot;unfreeze&quot;)">立即解冻</button>'
            : '<button class="btn primary" onclick="Apps.act(' + i + ',&quot;freeze&quot;)">立即冻结</button>')
        + '<button class="btn ghost" onclick="Apps.toggleJoin(' + i + ');XB.closeSheet()">'
          + (join ? '这次不冻' : '改回参与场景') + '</button>'
        + '<button class="btn danger" onclick="Apps.removeItem(' + i + ')">从名单移除</button>'
        + '<button class="btn ghost" onclick="XB.closeSheet()">取消</button>'
      );
    },

    act: function(i, kind, remove){
      var it = D.list[i];
      if(!it || !XB.validPackage(it.pkg) || (kind !== "freeze" && kind !== "unfreeze")) return;
      var freeze=kind==="freeze", pkg=it.pkg;
      if(freeze && protectedPkg(pkg)){ XB.toast("这个应用需要保持运行"); return; }
      XB.closeSheet();
      XB.writeAction(function(end){
        var cmd=freeze ? "pm disable-user --user 0 " : "pm enable --user 0 ";
        XB.sh(cmd+pkg,function(r){
          XB.device.readEnabled([pkg],function(err,values){
            var ok=r.code===0 && !err && values[pkg]===(freeze?3:1);
            if(ok && remove && D.list.indexOf(it)>=0){
              var idx=D.list.indexOf(it);
              D.list.splice(idx,1);
              if(!save()){
                D.list.splice(idx,0,it);
                end("已解冻，名单保存失败，保留该项");
              }else end("已解冻并移除 "+it.label);
            }else end(ok ? (freeze?"已冻结 ":"已解冻 ")+it.label : "状态未确认，保留名单并重新读取");
            Apps.refresh();
            if(window.Scene) Scene.refreshState();
          });
        },true);
      });
    },

    removeItem: function(i){
      var it=D.list[i];
      if(!it || XB.writer.busy()) return;
      if(!known && !confirm("暂时无法核对冻结状态。只从名单移除，不改变系统设置？")) return;
      if(known && FROZEN[it.pkg]){
        if(!confirm("该应用已被禁用。解冻成功后再移出名单？")) return;
        return Apps.act(i,"unfreeze",true);
      }
      D.list.splice(i,1);
      if(!save()){ D.list.splice(i,0,it); return; }
      XB.closeSheet();
      Apps.renderList();
      XB.toast("已从名单移除："+(it.label||it.pkg));
    },

    /* ---------- 添加应用 ---------- */
    pick: function(){
      XB.openSheet('<h2>添加应用</h2>'
        + '<input class="search" id="q" placeholder="搜名字或包名" oninput="Apps.filter()">'
        + '<div class="applist" id="applist"></div>');
      var panel=XB.$("applist");
      if(panel) panel.textContent="正在读取应用…";
      XB.info("apps",function(raw){
        if(!panel || XB.$("applist")!==panel) return;
        try{ ALL=JSON.parse(raw); }catch(e){ ALL=null; }
        if(!Array.isArray(ALL)){ panel.textContent="获取失败，请重新打开"; return; }
        ALL=ALL.filter(function(it){return it && !protectedPkg(it.pkg);});
        ALL.sort(function(a,b){return (a.label || "").localeCompare(b.label || "", "zh");});
        Apps.filter();
      });
    },

    filter: function(){
      var qEl = XB.$("q"), listEl = XB.$("applist");
      if(!qEl || !listEl) return;
      var q = (qEl.value || "").trim().toLowerCase();
      var have = {};
      D.list.forEach(function(it){ have[it.pkg] = 1; });
      var out = (ALL || []).filter(function(a){
        if(have[a.pkg]) return false;
        if(!q) return true;
        return (a.label || "").toLowerCase().indexOf(q) >= 0 || a.pkg.toLowerCase().indexOf(q) >= 0;
      }).slice(0, 200);
      listEl.innerHTML = out.map(function(a){
        return '<div class="arow" onclick="Apps.add(\'' + a.pkg + '\')">'
             + '<div><div class="nm">' + XB.esc(a.label) + '</div><div class="pk">' + XB.esc(a.pkg) + '</div></div>'
             + '<div class="chk">＋</div></div>';
      }).join("") || '<div class="hint">没有匹配的了</div>';
    },

    add: function(pkg){
      if(protectedPkg(pkg) || D.list.some(function(i){return i.pkg===pkg;})) return;
      var a = (ALL || []).filter(function(x){ return x.pkg === pkg; })[0] || {pkg: pkg, label: pkg};
      D.list.push({pkg: a.pkg, label: a.label});
      if(!save()){ D.list.pop(); return; }
      Apps.renderList();
      Apps.filter();
      XB.toast("已加入名单：" + a.label);
    },

    /* ---------- 常驻守护 ---------- */
    initGuard: function(){
      updateHint();
      var on = false;
      try{ on = Native.guardianOn(); }catch(e){}
      var sw = XB.$("gSw"), st = XB.$("gStat");
      if(sw) sw.classList.toggle("on", !!on);
      if(st) st.textContent = on ? "已启用" : "已关";
      try{
        var enabled=Native.milletOn();
        XB.$("milletSw").classList.toggle("on",enabled);
        XB.$("milletStat").textContent=!enabled ? "默认关闭 · 每 5 分钟核对" : on ? Native.milletStatus() : "守护已关，维护暂停";
      }catch(e){}
    },

    toggleMillet:function(){
      try{
        var next=!Native.milletOn();
        if(next && !confirm("允许守护服务维护小米后台白名单中的 Termux 与 Termux:API？")) return;
        Native.setMillet(next);
        Apps.initGuard();
      }catch(e){ XB.toast("此版本不支持"); }
    },

    toggleGuard: function(){
      var sw = XB.$("gSw"), st = XB.$("gStat");
      var on = !sw.classList.contains("on");
      try{ Native.setGuardian(on); }
      catch(e){ XB.toast("桥没通：" + e); return; }
      Apps.initGuard();
      if(Native.guardianOn()!==on) return;
      XB.toast(on ? "守护开了：服务断了会提醒你" : "守护关了");
    }
  };

  XB.tab({
    id: "apps",
    label: "应用",
    icon: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M4 12h16"/></svg>',
    mount: Apps.mount,
    show:function(){ Apps.initGuard(); Apps.refresh(); }
  });
})();
