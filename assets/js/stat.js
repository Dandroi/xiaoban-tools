/* stat.js —— 设备状态页：内存温度电量进程 + 服务体检 + 今天开了几次 + 屏幕时间周报。
 * 全部只读，不联网。
 */
(function(){

  var APPNAME = {};

  function nameOf(pkg){
    if(pkg === "com.miui.home") return "桌面";
    if(pkg === "com.android.systemui") return "系统界面";
    if(!APPNAME[pkg] && !nameOf._all){
      nameOf._all = 1;
      try{ JSON.parse(Native.apps()).forEach(function(a){ APPNAME[a.pkg] = a.label; }); }
      catch(e){}
    }
    return APPNAME[pkg] || pkg.split(".").pop();
  }

  function fmtMin(ms){
    var m = Math.round((Number(ms) || 0) / 60000);
    if(m < 60) return m + "分";
    return Math.floor(m / 60) + "h" + (m % 60 ? (m % 60) + "m" : "");
  }

  var SVCS = [
    { p: 9999, n: "遥控命令" },
    { p: 7913, n: "小斑的手" },
    { p: 8420, n: "表情图" },
    { p: 8894, n: "游戏下载" },
    { p: 6800, n: "普通下载" },
    { p: 9090, n: "梯子接口" }
  ];

  var SVC_CMD = "for p in 9999 7913 8420 8894 6800 9090; do "
              + "printf '%s ' $p; "
              + "curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:$p/; echo; done";

  function parseSvc(out){
    var up = {};
    (out || "").split("\n").forEach(function(l){
      var m = l.trim().match(/^(\d+)\s+(\d{3})$/);
      if(m) up[m[1]] = (m[2] !== "000");
    });
    var okN = 0;
    SVCS.forEach(function(s){ if(up[String(s.p)]) okN++; });
    return { up: up, okN: okN, total: SVCS.length };
  }

  function publishHealth(h){
    if(XB.store) XB.store.set("health", {status:"ok", data:h, updatedAt: Date.now()});
  }

  var HTML =
      '<div id="netSlot"></div>'
    + '<div class="stats4" id="stats4">'
    +   '<div class="s4"><div class="n" id="sMem">—</div><div class="l">可用内存</div></div>'
    +   '<div class="s4"><div class="n" id="sTemp">—</div><div class="l">温度</div></div>'
    +   '<div class="s4"><div class="n" id="sBat">—</div><div class="l">电量</div></div>'
    +   '<div class="s4"><div class="n" id="sProc">—</div><div class="l">后台进程</div></div>'
    + '</div>'
    + '<div class="card">'
    +   '<div class="chead"><h3>服务体检</h3><span id="svcTip">检查中…</span></div>'
    +   '<div class="svcgrid" id="svcGrid"></div>'
    +   '<div class="svcact">'
    +     '<button onclick="Stat.svc()">⟳ 重新检查</button>'
    +     '<button onclick="Stat.openTermux()">打开 Termux</button>'
    +   '</div>'
    + '</div>'
    + '<div class="card">'
    +   '<div class="chead"><h3>今天点开几次</h3><span id="usageTip">点刷新</span></div>'
    +   '<div class="rows" id="usageRows"><div class="empty">点下面「刷新」读一次系统使用记录</div></div>'
    +   '<button class="add" onclick="Stat.usage()">⟳ 刷新</button>'
    + '</div>'
    + '<div class="card">'
    +   '<div class="chead"><h3>屏幕时间 · 最近 7 天</h3><span id="wkTip">—</span></div>'
    +   '<div id="wkBody"><div class="empty">读着呢…</div></div>'
    + '</div>'
    + '<div class="hint">内存/温度/电量/进程是系统实时读数；使用记录来自系统自己的统计，不联网、不外传。数据只留在本机。</div>';

  var Stat = window.Stat = {

    mount: function(root){
      root.innerHTML = HTML;
      if(XB.net && XB.net.mount) XB.net.mount(XB.$("netSlot"));
      Stat.load();
      Stat.svc();
      Stat.week();
    },
    show: function(){
      if(XB.net && XB.net.refresh) XB.net.refresh();
      Stat.load();
      Stat.svc();
      Stat.week();
    },

    load: function(){
      XB.sh("grep MemAvailable /proc/meminfo | tr -s ' ' | cut -d' ' -f2; "
          + "cat /sys/class/thermal/thermal_zone0/temp; "
          + "dumpsys battery | grep '  level'; "
          + "dumpsys activity processes | grep -o 'ProcessRecord{[^}]*}' | sort -u | wc -l", function(r){
        var L = (r.out || "").split("\n").map(function(x){ return x.trim(); }).filter(Boolean);
        if(L.length < 4) return;
        var kb = parseInt(L[0], 10) || 0;
        var mem = XB.$("sMem"), temp = XB.$("sTemp"), bat = XB.$("sBat"), proc = XB.$("sProc");
        if(mem) mem.innerHTML = (kb / 1048576).toFixed(1) + "<small>G</small>";
        var t = parseInt(L[1], 10) || 0;
        if(temp) temp.innerHTML = (t > 1000 ? (t / 1000).toFixed(0) : t) + "<small>°C</small>";
        var b = (L[2].match(/\d+/) || ["0"])[0];
        if(bat) bat.innerHTML = b + "<small>%</small>";
        if(proc) proc.innerHTML = L[3].replace(/[^0-9]/g, "") + "<small>个</small>";
      });
    },

    /* ---------- 服务体检：每条本地服务探一下端口 ---------- */
    svc: function(){
      var tip = XB.$("svcTip");
      if(tip) tip.textContent = "检查中…";
      XB.sh(SVC_CMD, function(r){
        var h = parseSvc(r.out);
        var up = h.up;
        var html = SVCS.map(function(s){
          var on = up[String(s.p)];
          if(on === undefined) on = false;
          return '<div class="svc' + (on ? " on" : "") + '">'
               + '<i class="dot ' + (on ? "ok" : "bad") + '"></i>'
               + '<div><b>' + XB.esc(s.n) + '</b><span>' + s.p + (on ? " 在线" : " 没起") + '</span></div>'
               + '</div>';
        }).join("");
        var grid = XB.$("svcGrid");
        if(grid) grid.innerHTML = html;
        if(tip) tip.textContent = h.okN + " / " + SVCS.length + " 在线";
        publishHealth(h);
      });
    },

    openTermux: function(){
      try{
        if(window.Native && Native.openApp){ Native.openApp("com.termux"); return; }
      }catch(e){}
      XB.sh("am start -n com.termux/.app.TermuxActivity", function(){});
    },

    /* ---------- 今天点开几次：只算今天的，隔 3 分钟以上算新的一次 ---------- */
    usage: function(){
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      var tip = XB.$("usageTip");
      if(tip) tip.textContent = "读取中…";
      var n = new Date(), d = n.getFullYear() + "-" + ("0" + (n.getMonth() + 1)).slice(-2) + "-" + ("0" + n.getDate()).slice(-2);
      var cmd = "dumpsys usagestats > /data/local/tmp/us.txt 2>/dev/null; "
          + "sed -n 's/.*time=\"'" + d + "' \\([0-9][0-9]*\\):\\([0-9][0-9]*\\):\\([0-9][0-9]*\\)\".*type=ACTIVITY_RESUMED.*package=\\([a-zA-Z0-9._]*\\).*/\\1 \\2 \\3 \\4/p' /data/local/tmp/us.txt "
          + "| awk '$4!=\"com.miui.home\" && $4!=\"com.android.systemui\" {t=$1*3600+$2*60+$3; p=$4; if(!(p in last)||t-last[p]>=180)c[p]++; last[p]=t} END{for(p in c)print c[p],p}' "
          + "| sort -rn | head -10";
      XB.sh(cmd, function(r){
        var lines = (r.out || "").split("\n").map(function(x){ return x.trim(); }).filter(Boolean);
        if(!lines.length){
          if(tip) tip.textContent = "今天还没记录";
          var box0 = XB.$("usageRows");
          if(box0) box0.innerHTML = '<div class="empty">今天还没点开过 App</div>';
          return;
        }
        XB.$("usageRows").innerHTML = lines.map(function(l){
          var m = l.match(/^(\d+)\s+(\S+)$/);
          if(!m) return "";
          var cnt = +m[1];
          return '<div class="r"><i>' + XB.esc(nameOf(m[2])) + '</i>'
               + '<b>' + cnt + '<small>次</small></b></div>';
        }).join("");
        if(tip) tip.textContent = "今天 " + d.slice(5) + " · 隔 3 分钟算新一次";
        XB.toast("读完了");
      });
    },

    /* ---------- 屏幕时间周报（Java 侧查 UsageStatsManager） ---------- */
    week: function(){
      var box = XB.$("wkBody"), tip = XB.$("wkTip");
      if(!box) return;
      var raw = "";
      try{ if(window.Native && Native.usageWeek) raw = Native.usageWeek(); }catch(e){}
      var j = null;
      try{ j = JSON.parse(raw); }catch(e){}
      if(!j || j.error){
        if(j && j.error === "no_permission"){
          box.innerHTML = '<div class="hint" style="margin-top:0">还没开「使用情况访问」权限，点下面按钮给小斑开。</div>'
                        + '<button class="add" onclick="Stat.askUsage()">给小斑开权限</button>';
          if(tip) tip.textContent = "要授权";
        }else{
          box.innerHTML = '<div class="hint" style="margin-top:0">读不到屏幕时间（系统没给数据）</div>';
          if(tip) tip.textContent = "空";
        }
        return;
      }
      var days = j.days || [];
      if(!days.length){
        box.innerHTML = '<div class="hint" style="margin-top:0">最近 7 天还没有使用记录</div>';
        if(tip) tip.textContent = "空";
        return;
      }
      var max = 1;
      days.forEach(function(x){ if((x.t || 0) > max) max = x.t; });
      var today = days[days.length - 1];
      if(tip) tip.textContent = "今天 " + fmtMin(today.t || 0);
      var html = '<div class="wkrows">' + days.map(function(x){
        var w = Math.max(2, Math.round((x.t || 0) / max * 100));
        return '<div class="wkrow">'
             +   '<span class="wkd">' + XB.esc(x.d) + '</span>'
             +   '<div class="wkbar"><i style="width:' + w + '%"></i></div>'
             +   '<span class="wkt">' + fmtMin(x.t || 0) + '</span>'
             + '</div>';
      }).join("") + '</div>';
      if(today.top && today.top.length){
        html += '<div class="hint" style="margin-top:10px">今天最多：' + today.top.slice(0, 3).map(function(a){
          return XB.esc(a.n) + ' ' + fmtMin(a.ms);
        }).join(" · ") + '</div>';
      }
      box.innerHTML = html;
    },

    askUsage: function(){
      XB.toast("正在开权限…", 3000);
      XB.sh("cmd appops set com.xiaoban.tools GET_USAGE_STATS allow; echo ok", function(r){
        var ok = (r.out || "").indexOf("ok") >= 0;
        XB.toast(ok ? "开好了，正在重新读" : "没开成，看看是不是服务没连上");
        Stat.week();
      });
    }
  };

  /* 首页等页面从这里要服务体检结果（缓存 1 分钟） */
  if(XB.provider) XB.provider.register("health", {
    ttl: 60 * 1000,
    fetch: function(done){
      XB.sh(SVC_CMD, function(r){
        if(r.code !== 0 && !r.out){ done("服务没响应"); return; }
        done(null, parseSvc(r.out));
      });
    }
  });

  XB.tab({
    id: "stat",
    label: "状态",
    icon: '<svg viewBox="0 0 24 24"><path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/></svg>',
    mount: Stat.mount,
    show: Stat.show
  });
})();
