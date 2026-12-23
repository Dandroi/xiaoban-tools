/* home.js —— 首页：从功能入口变成行动中心。
 * 只读 XB.store 的状态，自己不执行业务命令（场景走 Scene.run，快捷按钮走 XB.actions.execute）。
 * 提醒是派生的（deriveAlerts）：正常的事沉下去，需要处理的浮上来。
 */
(function(){

  var timer = null, visible = false;

  function fmtSpeed(n){
    n = Number(n) || 0;
    if(n >= 1048576) return (n / 1048576).toFixed(1) + " MB/s";
    if(n >= 1024) return (n / 1024).toFixed(0) + " KB/s";
    return n + " B/s";
  }

  function sceneName(v){
    return v === "game" ? "游戏模式" : v === "save" ? "省电模式" : "日常模式";
  }

  /* 场景状态来自引擎对账（store.scene），不是「上次启用」的本地记录 */
  function sceneView(sc){
    if(XB.checked===false) return {main:"正在核对场景",sub:"连接中"};
    var d = sc.data || {};
    var st = d.state || "idle";
    if(st === "active") return { main: sceneName(d.sceneId), sub: "已生效" };
    if(st === "drifted") return { main: sceneName(d.sceneId), sub: "状态偏离" };
    if(st === "unknown") return { main: "场景状态未知", sub: XB.online ? "未能核对" : "服务没连上" };
    if(st === "recovery_required") return { main: "有未完成的场景操作", sub: "按「退出场景」重试" };
    if(st === "user_mismatch") return { main: "场景状态异常", sub: "用户不匹配" };
    if(st === "corrupt") return { main: "场景快照损坏", sub: "先别启用新场景" };
    return { main: "日常模式", sub: "没有活动场景" };
  }

  /* 根据各状态派生出需要注意的事（不改业务数据） */
  function deriveAlerts(){
    var a = [];
    if(XB.checked===false) return a;
    if(XB.apps && XB.apps.needsMilletChoice && XB.apps.needsMilletChoice()){
      a.push({lv:"info",text:"需要维护小米后台白名单吗？",sub:"升级后默认关闭，原有名单保留",
              act:"Apps.chooseMillet()",btn:"选择"});
    }
    if(!XB.online){
      var waking=XB.linkReason==="reconnecting";
      a.unshift({ lv:waking?"info":"high", text:waking?"正在重连":"命令服务没连上",
               sub:XB.link ? XB.link.summary() : "点右上角重试", act:"XB.link.show()", btn:"连接诊断" });
      return a;
    }
    var dl = XB.store.get("download");
    if(dl.data && dl.status==="ok"){
      var d = dl.data;
      if(d.errs) a.push({ lv:"warn", text:d.errs + " 个下载出错", act:"XB.nav.goto('dl')", btn:"去看看" });
      if(d.numActive || d.numWaiting){
        var t;
        if(d.numActive){
          t = "正在下载 · " + d.numActive + " 个任务";
          if(d.top) t += " " + Math.round(d.top.pct) + "%";
          if(d.speed) t += " · " + fmtSpeed(d.speed);
        }else{
          t = "排队下载 " + d.numWaiting + " 个";
        }
        a.push({ lv:"info", text:t, act:"XB.nav.goto('dl')", btn:"去看看" });
      }
    }
    if(dl.status==="stale" && dl.data && (dl.data.numActive || dl.data.numWaiting)) a.push({lv:"warn",text:"下载状态已过期",act:"XB.nav.goto('dl')",btn:"重试"});
    var h = XB.store.get("health");
    if(h.status === "ok" && h.data && h.data.okN < h.data.total && !h.data.optional){
      var down = [];
      for(var p in (h.data.up || {})) if(h.data.up[p] === false) down.push(p);
      a.push({ lv:"warn", text:(h.data.total - h.data.okN) + " 个服务没起" + (down.length ? "：" + down.join(" / ") : ""),
               act:"XB.nav.goto('stat')", btn:"看体检" });
    }
    var pr = XB.store.get("proxy");
    if(pr.status === "ok" && pr.data){
      var m = String(pr.data.expire || "").match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
      if(m){
        var days = Math.ceil((new Date(+m[1], +m[2] - 1, +m[3]).getTime() - Date.now()) / 86400000);
        if(days >= 0 && days <= 7){
          a.push({ lv:"warn", text:"梯子 " + (days === 0 ? "今天" : days + " 天后") + "到期",
                   act:"XB.nav.goto('stat')", btn:"看看" });
        }
      }
    }
    var sc = XB.store.get("scene");
    var sd = sc.data || {};
    if(sd.state === "recovery_required")
      a.push({ lv:"warn", text:"有未完成的场景操作", sub:"按「退出场景」重试恢复",
               act:"XB.nav.goto('scene')", btn:"去处理" });
    else if(sd.state === "drifted")
      a.push({ lv:"warn", text: sceneName(sd.sceneId) + " · 状态偏离", sub:"有设置被手动改动了",
               act:"XB.nav.goto('scene')", btn:"看场景" });
    return a;
  }

  var Home = window.Home = {

    mount: function(root){
      root.innerHTML = '<div id="homeBody"></div>';
      XB.store.sub(function(){ if(visible && !document.hidden) Home.render(); });
      XB.onConnect(function(on){ if(visible){ Home.render(); if(on) Home.poll(true); } });
      XB.onConfig(function(){ Home.render(); });
      Home.render();
    },

    show: function(){
      visible=true;
      Home.render();
      if(window.Scene && Scene.refreshState) Scene.refreshState();
      Home.poll();
    },

    hide: function(){
      visible=false;
      if(timer){ clearInterval(timer); timer = null; }
    },

    configReady: function(){
      if(!visible || document.hidden) return;
      Home.render();
      if(XB.online && XB.provider.has("ai")) XB.provider.ensure("ai");
    },

    poll: function(retry){
      function pull(forceProxy, forceAll){
        if(!visible || !XB.online || document.hidden) return;
        if(XB.provider.has("proxy")) XB.provider.refresh("proxy", forceProxy);
        if(XB.provider.has("download")) XB.provider.refresh("download",forceAll);
        if(!XB.configBusy && XB.provider.has("ai")) XB.provider.refresh("ai",forceAll);
      }
      // Full service checks belong to the status page, not every cold start.
      pull(true,!!retry);
      if(timer) clearInterval(timer);
      timer = setInterval(function(){ pull(false,false); }, 5000);
    },

    reloadCfg: function(){
      if(!XB.refreshConfig(0,function(ok){
        XB.toast(ok?"配置已同步":"未收到有效配置，保留当前设置");
      })) XB.toast("正在同步配置");
    },

    render: function(){
      var body = XB.$("homeBody");
      if(!body) return;

      var sc = XB.store.get("scene");
      var sv = sceneView(sc);
      var h = "";

      /* 1. 当前场景：状态来自引擎对账，不是本地记的「上次启用」 */
      h += '<div class="card">'
         +   '<div class="chead"><h3>当前场景</h3><span>' + XB.esc(sv.sub) + '</span></div>'
         +   '<div class="hscene">' + XB.esc(sv.main) + '</div>'
         +   '<div class="hsacts">'
         +     '<button onclick="Scene.run(\'game\')">游戏</button>'
         +     '<button onclick="Scene.run(\'save\')">省电</button>'
         +     '<button onclick="Scene.run(\'restore\')">恢复</button>'
         +   '</div>'
         + '</div>';

      /* 2. 使用时光机入口 */
      h += '<button class="tmentry" onclick="XB.nav.goto(\'time\')">'
         +   '<span class="tmeic"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg></span>'
         +   '<span class="tmetx"><b>使用时光机</b><i>看看今天用了多久手机</i></span>'
         +   '<span class="tmechev">›</span></button>';

      /* 2. 需要注意 */
      var al = deriveAlerts(), checking=XB.checked===false;
      h += '<div class="card">'
         +   '<div class="chead"><h3>需要注意</h3><span>' + (checking ? "检查中" : al.length ? al.length + " 条" : "都正常") + '</span></div>';
      if(!al.length){
        h += '<div class="hint" style="margin-top:2px">' + (checking ? "正在检查本机命令服务…" : "没有要处理的事。") + '</div>';
      }else{
        al.forEach(function(x){
          h += '<div class="hact ' + x.lv + '" onclick="' + x.act + '">'
             +   '<div><b>' + XB.esc(x.text) + '</b>'
             +   (x.sub ? '<i>' + XB.esc(x.sub) + '</i>' : '') + '</div>'
             +   '<span>' + XB.esc(x.btn) + '</span>'
             + '</div>';
        });
      }
      h += '</div>';

      /* 3. 快捷操作（远程配置下发的按钮） */
      var btns = XB.cfg().buttons || [];
      h += '<div class="card">'
         +   '<div class="chead"><h3>快捷操作</h3>'
         +   '<span onclick="Home.reloadCfg()">⟳ ' + XB.esc(XB.configSource || '刷新配置') + '</span></div>';
      if(btns.length){
        h += '<div class="quick">' + btns.map(function(b, i){
          return '<button class="qbtn" onclick="XB.actions.execute(' + i + ')">'
               +   '<b>' + XB.esc(b.icon || "•") + '</b>' + XB.esc(b.title || "") + '</button>';
        }).join("") + '</div>';
      }else{
        h += '<div class="hint" style="margin-top:2px">还没有小斑配的按钮。</div>';
      }
      h += '</div>';

      /* 4. 两个小汇总 */
      var pr = XB.store.get("proxy"), ai = XB.store.get("ai");
      var flow = (pr.data && pr.data.ok) ? String(pr.data.flow || "").replace(/^剩余流量[：:]\s*/, "") : "";
      var node = (pr.data && pr.data.ok) ? (pr.data.node || "") : "";
      var aiTxt = (ai.data && ai.data.text) ? ai.data.text+(ai.status==="stale"?" · 上次":"") : "—";

      h += '<div class="hstats">'
         +   '<button class="hstat" onclick="XB.nav.goto(\'stat\')">'
         +     '<span>代理流量</span><b>' + XB.esc(flow || (pr.status==="loading" ? "读取中…" : "—")) + '</b>'
         +     '<i>' + XB.esc((node || (pr.status==="loading" ? "正在连接" : "没读到"))+(pr.status==="stale"?" · 上次":"")) + '</i></button>'
         +   '<button class="hstat" onclick="XB.nav.goto(\'ai\')">'
         +     '<span>AI 余额</span><b>' + XB.esc(ai.status==="loading" && !ai.data ? "读取中…" : aiTxt) + '</b>'
         +     '<i>点开看明细</i></button>'
         + '</div>';

      if(body._last!==h){ body.innerHTML=h; body._last=h; }
    }
  };

  XB.page({
    id: "home",
    label: "首页",
    icon: '<svg viewBox="0 0 24 24"><path d="M4 11.5 12 4l8 7.5V20H4z"/></svg>',
    mount: Home.mount,
    show: Home.show,
    hide: Home.hide
  });
})();
