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

  var FROZEN = {};   // 系统里真被冻着的包
  var changes = [];  // 名单变化订阅者
  var ALL = null;    // 已装应用缓存

  function load(){
    try{
      var v = JSON.parse(localStorage.getItem(KEY));
      if(v && v.list) return v;
    }catch(e){}
    return { list: DEFAULTS.map(function(a){ return {pkg: a[0], label: a[1]}; }) };
  }
  var D = load();
  function save(){ localStorage.setItem(KEY, JSON.stringify(D)); }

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
    +   '<div class="hint">开着的话，服务断了通知栏那行字会变成「服务断了」，你打开一下 Termux 就回来了。不会再自己把 Termux 弹出来。</div>'
    + '</div>';

  var Apps = window.Apps = window.XB.apps = {

    mount: function(root){
      root.innerHTML = HTML;
      Apps.renderList();
      XB.onConnect(function(online){ if(online) Apps.refresh(); });
      XB.onConfig(function(cfg){
        if(Array.isArray(cfg.frozen) && cfg.frozen.length){
          D.list = cfg.frozen.map(function(x){
            var o = (typeof x === "string") ? {pkg: x, label: x} : {pkg: x.pkg, label: x.label || x.pkg};
            if(x && x.on === false) o.on = false;
            return o;
          });
          save();
          Apps.renderList();
          fire();
        }
      });
      Apps.initGuard();
    },

    /* ---------- 数据接口（给 scene 用） ---------- */
    list: function(){ return D.list; },
    joinedCount: function(){ return D.list.filter(function(x){ return x.on !== false; }).length; },
    freezeCmd: function(undo){
      /* 恢复时不管「这次不冻」与否，名单里的一律解冻；冻结时只冻参与的 */
      return D.list.filter(function(x){ return undo || x.on !== false; }).map(function(x){
        return undo ? "pm enable " + x.pkg + " >/dev/null 2>&1"
                    : "pm disable-user --user 0 " + x.pkg + " >/dev/null 2>&1";
      }).join("; ");
    },
    onChange: function(fn){ changes.push(fn); },

    /* ---------- 渲染 ---------- */
    renderList: function(){
      var joinN = Apps.joinedCount();
      var cnt = XB.$("cnt");
      if(cnt) cnt.textContent = joinN + " / " + D.list.length + " 个参与";
      var box = XB.$("list");
      if(!box) return;
      if(!D.list.length){
        box.innerHTML = '<div class="hint">名单空的，点下面加。</div>';
      }else{
        box.innerHTML = D.list.map(function(it, i){
          var frozen = !!FROZEN[it.pkg];
          var join = (it.on !== false);
          return '<div class="row"><div class="info">'
               + '<div class="nm">' + XB.esc(it.label || it.pkg) + '</div>'
               + '<div class="pk">' + XB.esc(it.pkg) + (frozen ? ' · 冻结中' : '') + (join ? '' : ' · 这次不冻') + '</div></div>'
               + '<button class="sw ' + (join ? 'on' : '') + '" onclick="Apps.toggleJoin(' + i + ')"></button>'
               + '<button class="dots" onclick="Apps.openItem(' + i + ')">⋯</button>'
               + '</div>';
        }).join("");
      }
      fire();
    },

    refresh: function(){
      if(!XB.online){ FROZEN = {}; Apps.renderList(); return; }
      XB.sh("pm list packages -d | sed 's/package://'", function(r){
        FROZEN = {};
        (r.out || "").split(/\s+/).forEach(function(p){ if(p) FROZEN[p] = 1; });
        Apps.renderList();
      });
    },

    toggleJoin: function(i){
      var it = D.list[i];
      if(!it) return;
      it.on = (it.on === false);
      save();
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
        + (frozen
            ? '<button class="btn primary" onclick="Apps.act(' + i + ',&quot;unfreeze&quot;)">立即解冻</button>'
            : '<button class="btn primary" onclick="Apps.act(' + i + ',&quot;freeze&quot;)">立即冻结</button>')
        + '<button class="btn ghost" onclick="Apps.toggleJoin(' + i + ');XB.closeSheet()">'
          + (join ? '这次不冻' : '改回参与场景') + '</button>'
        + '<button class="btn danger" onclick="Apps.removeItem(' + i + ')">从名单移除</button>'
        + '<button class="btn ghost" onclick="XB.closeSheet()">取消</button>'
      );
    },

    act: function(i, kind){
      var it = D.list[i];
      if(!it) return;
      XB.closeSheet();
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      if(XB.sceneEngine && XB.sceneEngine.isBusy()){ XB.toast("场景操作执行中，稍等"); return; }
      XB.sh(kind === "freeze" ? ("pm disable-user --user 0 " + it.pkg) : ("pm enable " + it.pkg), function(r){
        XB.toast((kind === "freeze" ? "已冻结 " : "已解冻 ") + (it.label || it.pkg)
               + (r.code === 0 ? "" : "（失败：" + (r.err || r.out || "") + "）"));
        Apps.refresh();
      });
    },

    removeItem: function(i){
      var it = D.list[i];
      if(!it) return;
      if(XB.sceneEngine && XB.sceneEngine.isBusy()){ XB.toast("场景操作执行中，稍等"); return; }
      var wasFrozen = !!FROZEN[it.pkg];
      D.list.splice(i, 1);
      save();
      XB.closeSheet();
      Apps.renderList();
      if(wasFrozen && XB.online){
        /* 移除时还冻着就顺手解冻，别让它孤零零冻在后台 */
        XB.sh("pm enable " + it.pkg, function(){ Apps.refresh(); });
        XB.toast("已从名单移除并解冻：" + (it.label || it.pkg));
      }else{
        XB.toast("已从名单移除：" + (it.label || it.pkg));
      }
    },

    /* ---------- 添加应用 ---------- */
    pick: function(){
      XB.openSheet('<h2>添加应用</h2>'
        + '<input class="search" id="q" placeholder="搜名字或包名" oninput="Apps.filter()">'
        + '<div class="applist" id="applist"></div>');
      if(ALL){ Apps.filter(); return; }
      try{ ALL = JSON.parse(Native.apps()); }
      catch(e){ ALL = []; }
      ALL.sort(function(a, b){ return (a.label || "").localeCompare(b.label || "", "zh"); });
      Apps.filter();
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
      var a = (ALL || []).filter(function(x){ return x.pkg === pkg; })[0] || {pkg: pkg, label: pkg};
      D.list.push({pkg: a.pkg, label: a.label});
      save();
      Apps.renderList();
      Apps.filter();
      XB.toast("已加入名单：" + a.label);
    },

    /* ---------- 常驻守护 ---------- */
    initGuard: function(){
      var on = false;
      try{ on = Native.guardianOn(); }catch(e){}
      var sw = XB.$("gSw"), st = XB.$("gStat");
      if(sw) sw.classList.toggle("on", !!on);
      if(st) st.textContent = on ? "守护中" : "已关";
    },

    toggleGuard: function(){
      var sw = XB.$("gSw"), st = XB.$("gStat");
      var on = !sw.classList.contains("on");
      try{ Native.setGuardian(on); }
      catch(e){ XB.toast("桥没通：" + e); return; }
      sw.classList.toggle("on", on);
      if(st) st.textContent = on ? "守护中" : "已关";
      XB.toast(on ? "守护开了：服务断了会提醒你" : "守护关了");
    }
  };

  XB.tab({
    id: "apps",
    label: "应用",
    icon: '<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M4 12h16"/></svg>',
    mount: Apps.mount
  });
})();
