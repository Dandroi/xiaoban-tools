/* nav.js —— 导航层：导航配置 + 页面容器 + 返回栈。
 * 页面只管注册（XB.page / XB.tab），「放在哪」全由下面的 NAV 决定。
 * 四个顶级入口：首页 / 场景 / 工具 / 系统；工具和系统是 Hub，点进去是子页面。
 * 导航细节：进子页面仍高亮所属顶级；返回键 子页 → 所属 Hub → 首页 → 交给系统退出。
 */
(function(){

  var NAV = XB.NAV = [
    { id: "home",  label: "首页", page: "home",
      icon: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 4l8 7.5V20H4z"/></svg>' },
    { id: "scene", label: "场景", page: "scene" },
    { id: "tools", label: "工具",
      icon: '<svg viewBox="0 0 24 24"><path d="M4 5h7v7H4zM13 5h7v7h-7zM4 14h7v5H4zM13 14h7v5h-7z"/></svg>',
      children: [
        { page: "ai", desc: "余额与充值" },
        { page: "ch", desc: "订阅与续费" },
        { page: "dl", desc: "aria2 下载" }
      ] },
    { id: "system", label: "系统",
      icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>',
      children: [
        { page: "apps", desc: "冻结与守护" },
        { page: "stat", desc: "设备与服务" },
        { page: "time", desc: "使用记录" }
      ] }
  ];

  /* 节点查找表：顶级 id 和子页面 id 都能查到 */
  var info = {};
  NAV.forEach(function(top){
    info[top.id] = { top: top, id: top.id, isTop: true };
    (top.children || []).forEach(function(c){
      info[c.page] = { top: top, child: c, id: c.page, isTop: false };
    });
  });

  var sections = {}, mounted = {}, tabBtns = {};
  var curId = "";

  function findNode(id){ return info[id] || null; }

  function iconOf(node){
    if(node.icon) return node.icon;
    var def = node.page && XB.pages[node.page];
    return (def && def.icon) || "";
  }

  function ensureSection(nodeId){
    if(sections[nodeId]) return sections[nodeId];
    var sec = document.createElement("section");
    sec.className = "tab";
    sec.id = "pg-" + nodeId;
    XB.$("views").appendChild(sec);
    sections[nodeId] = sec;
    return sec;
  }

  /* ---------- Hub：一个组件渲染两个分组，入口用 NAV.children 动态生成 ---------- */
  function hubSummary(pageId, def){
    try{
      if(pageId === "dl" && XB.store){
        var d = XB.store.get("download");
        if(d.data){
          if(d.data.numActive) return "正在下载 " + d.data.numActive + " 个";
          if(d.data.numWaiting) return "排队 " + d.data.numWaiting + " 个";
        }
      }
      if(pageId === "apps" && XB.apps) return "名单 " + XB.apps.joinedCount() + " 个参与";
      if(pageId === "stat" && XB.store){
        var h = XB.store.get("health");
        if(h.status === "ok" && h.data) return h.data.okN + " / " + h.data.total + " 服务在线";
      }
      if(pageId === "ai" && XB.store){
        var a = XB.store.get("ai");
        if(a.status === "ok" && a.data && a.data.n) return a.data.text;
      }
    }catch(e){}
    return def || "";
  }

  function refreshHub(top){
    (top.children || []).forEach(function(c){
      var el = XB.$("hubd-" + c.page);
      if(el) el.textContent = hubSummary(c.page, c.desc);
    });
  }

  function renderHub(sec, top){
    var h = '<div class="hublist">';
    (top.children || []).forEach(function(c){
      var def = XB.pages[c.page] || {};
      var label = c.label || def.label || c.page;
      h += '<button class="hubitem" onclick="XB.nav.goto(\'' + c.page + '\')">'
         +   '<span class="hicon">' + (c.icon || def.icon || "") + '</span>'
         +   '<span class="htext"><b>' + XB.esc(label) + '</b>'
         +     '<i id="hubd-' + c.page + '">' + XB.esc(hubSummary(c.page, c.desc)) + '</i></span>'
         +   '<span class="hchev">›</span>'
         + '</button>';
    });
    h += '</div>';
    sec.innerHTML = h;
    refreshHub(top);
  }

  /* ---------- 页面生命周期 ---------- */
  function defOf(node){
    if(!node) return null;
    if(node.child) return XB.pages[node.child.page] || null;
    if(node.top.page) return XB.pages[node.top.page] || null;
    return null;
  }

  function callHide(id){
    var d = defOf(findNode(id));
    if(d && d.hide){
      try{ d.hide(); }catch(e){ if(window.console) console.warn("hide " + id + " failed", e); }
    }
  }

  function showNode(id){
    var node = findNode(id);
    if(!node) return;
    var sec = ensureSection(node.id);

    if(node.isTop && !node.top.page){
      renderHub(sec, node.top);                 /* Hub：每次进来重新算摘要 */
    }else{
      var pageId = node.child ? node.child.page : node.top.page;
      if(!mounted[node.id]){
        mounted[node.id] = true;                /* 每个页面只 mount 一次 */
        var md = XB.pages[pageId];
        if(md && md.mount){
          try{ md.mount(sec); }catch(e){ if(window.console) console.warn("mount " + pageId + " failed", e); }
        }
      }
      var d = XB.pages[pageId];
      if(d && d.show){
        try{ d.show(); }catch(e){ if(window.console) console.warn("show " + pageId + " failed", e); }
      }
    }

    curId = node.id;
    /* 兼容旧代码：XB.activeTab = 当前 page 的 id（dl 的轮询就看这个） */
    XB.activeTab = node.child ? node.child.page : (node.top.page || node.id);

    for(var k in sections){ sections[k].classList.toggle("on", k === node.id); }
    for(var t in tabBtns){ tabBtns[t].classList.toggle("on", t === node.top.id); }

    try{ window.scrollTo(0, 0); }catch(e){}
  }

  function goto(id){
    if(!findNode(id)) return;
    if(curId && curId !== id){ callHide(curId); }
    showNode(id);
  }

  /* 返回键：子页面 → 所属 Hub → 首页 → 交给系统退出 */
  function back(){
    var sheet=XB.$("sheet");
    if(sheet && sheet.classList.contains("on")){ XB.closeSheet(); return true; }
    if(!curId) return false;
    var n = findNode(curId);
    if(!n) return false;
    if(!n.isTop){ goto(n.top.id); return true; }
    if(n.top.id !== "home"){ goto("home"); return true; }
    return false;
  }

  function start(){
    var bar = XB.$("tabbar");
    if(bar) bar.innerHTML = "";
    NAV.forEach(function(top){
      var b = document.createElement("button");
      b.setAttribute("data-tab", top.id);
      b.innerHTML = iconOf(top) + "<span>" + XB.esc(top.label) + "</span>";
      b.onclick = function(){ goto(top.id); };
      if(bar) bar.appendChild(b);
      tabBtns[top.id] = b;
    });
    goto("home");
  }

  XB.nav = {
    start:start, goto:goto, back:back, current:function(){return curId;},
    suspend:function(){callHide(curId);},
    resume:function(){
      var d=defOf(findNode(curId));
      if(d && d.show) d.show();
      else if(curId) refreshHub(findNode(curId).top);
    }
  };
  /* Android 返回键（MainActivity.onBackPressed 会问这个函数） */
  window.__xbBack = function(){ return back(); };
})();
