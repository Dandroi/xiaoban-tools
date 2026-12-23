/* stat.js —— 设备状态页：内存温度电量进程 + 服务体检 + 今天开了几次 + 屏幕时间周报。
 * 全部只读，不联网。
 */
(function(){

  var APPNAME = {};

  function nameOf(pkg){
    if(pkg === "com.miui.home") return "桌面";
    if(pkg === "com.android.systemui") return "系统界面";
    return APPNAME[pkg] || pkg.split(".").pop();
  }

  function fmtMin(ms){
    var m = Math.round((Number(ms) || 0) / 60000);
    if(m < 60) return m + "分";
    return Math.floor(m / 60) + "h" + (m % 60 ? (m % 60) + "m" : "");
  }

  var SVCS = [
    {p:9999,n:"命令执行"}, {p:7912,n:"执行代理"}, {p:7913,n:"小斑的手 · 可选"},
    {p:8420,n:"表情图"}, {p:8894,n:"游戏下载"}, {p:6800,n:"普通下载"}, {p:9090,n:"代理接口"}
  ];
  var SVC_CMD = "for p in 7912 7913 8420 8894 9090; do "
      + "case $p in 7912) path=/ping;; 8420) path=/s/kaixin.png;; 8894) path=/health;; "
      + "9090) path=/version;; *) path=/;; esac; "
      + "printf '%s ' $p; curl -s -m 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:$p$path; echo; done";

  function parseSvc(out,ariaReady){
    var codes={}, up={}, okN=0;
    (out||"").split("\n").forEach(function(l){
      var m=l.trim().match(/^(\d+)\s+(\d{3})$/);
      if(m) codes[m[1]]=+m[2];
    });
    SVCS.forEach(function(s){
      // Receiving this reply proves the command path worked. A 4xx proves reachability only.
      var code=codes[s.p];
      up[s.p]=s.p===6800 ? ariaReady : s.p===9999 || (code>=200 && code<300);
      if(up[s.p]) okN++;
    });
    return {up:up,codes:codes,okN:okN,total:SVCS.length,optional:true};
  }
  var weekId=0, statsId=0, svcId=0;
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
    +     '<button onclick="XB.link.show()">连接诊断</button>'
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
      if(XB.net && XB.net.mount) XB.net.mount(XB.$("netSlot"), !XB.online);
      XB.onConnect(function(){
        if(XB.activeTab==="stat" && !document.hidden) Stat.live();
      });
    },
    show: function(){
      if(XB.online && Stat.shown && XB.net && XB.net.refresh) XB.net.refresh();
      Stat.shown = true;
      Stat.live();
      Stat.week();
    },

    live: function(){
      if(!XB.online){
        statsId++;
        svcId++;
        ["sMem","sTemp","sBat","sProc"].forEach(function(id){ XB.$(id).textContent="—"; });
        XB.$("svcTip").textContent=XB.checked ? "未连接" : "检查中…";
        XB.$("svcGrid").textContent="可在连接诊断中直接检查本机服务";
        return;
      }
      Stat.load();
      Stat.svc();
    },

    load: function(){
      var req=++statsId;
      XB.query("grep MemAvailable /proc/meminfo | tr -s ' ' | cut -d' ' -f2; "
          + "cat /sys/class/thermal/thermal_zone0/temp; "
          + "dumpsys battery | grep '  level'; "
          + "dumpsys activity processes | grep -o 'ProcessRecord{[^}]*}' | sort -u | wc -l", function(r){
        if(req!==statsId) return;
        var L = (r.out || "").split("\n").map(function(x){ return x.trim(); }).filter(Boolean);
        if(r.code!==0 || L.length!==4){
          ["sMem","sTemp","sBat","sProc"].forEach(function(id){if(XB.$(id)) XB.$(id).textContent="—";});
          return;
        }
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
      if(!XB.online){ XB.check(true); return; }
      var tip = XB.$("svcTip");
      if(tip) tip.textContent = "检查中…";
      var request=++svcId;
      XB.provider.refresh("health",true,function(err,h){
        if(request!==svcId) return;
        var grid=XB.$("svcGrid");
        if(err || !h){
          if(tip) tip.textContent="未能核对";
          if(grid) grid.textContent="命令服务无响应，无法检查其他服务";
          return;
        }
        var html=SVCS.map(function(s){
          var on=h.up[s.p], code=h.codes[s.p];
          var label=on ? "正常" : s.p===6800 ? "RPC 未确认" : code>=400 && code<500 ? "可达 "+code :
            code===0 ? "未连接" : code ? "异常 "+code : "未知";
          return '<div class="svc'+(on?' on':'')+'"><i class="dot '+(on?'ok':code>=500?'bad':'')+'"></i>'
            +'<div><b>'+XB.esc(s.n)+'</b><span>'+s.p+' '+label+'</span></div></div>';
        }).join("");
        if(grid) grid.innerHTML=html;
        if(tip) tip.textContent=h.okN+" / "+h.total+" 已确认";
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
      if(!XB.online){ XB.toast("服务没连上，请查看连接诊断"); return; }
      var tip = XB.$("usageTip");
      if(tip) tip.textContent = "读取中…";
      var n = new Date(), d = n.getFullYear() + "-" + ("0" + (n.getMonth() + 1)).slice(-2) + "-" + ("0" + n.getDate()).slice(-2);
      var cmd = "dumpsys usagestats 2>/dev/null | "
          + "sed -n 's/.*time=\"'" + d + "' \\([0-9][0-9]*\\):\\([0-9][0-9]*\\):\\([0-9][0-9]*\\)\".*type=ACTIVITY_RESUMED.*package=\\([a-zA-Z0-9._]*\\).*/\\1 \\2 \\3 \\4/p' "
          + "| awk '$4!=\"com.miui.home\" && $4!=\"com.android.systemui\" {t=$1*3600+$2*60+$3; p=$4; if(!(p in last)||t-last[p]>=180)c[p]++; last[p]=t} END{for(p in c)print c[p],p}' "
          + "| sort -rn | head -10";
      XB.sh(cmd, function(r){
        if(r.code!==0){ if(tip) tip.textContent="读取失败"; return; }
        var lines = (r.out || "").split("\n").map(function(x){ return x.trim(); }).filter(Boolean);
        if(!lines.length){
          if(tip) tip.textContent = "未读到记录";
          var box0 = XB.$("usageRows");
          if(box0) box0.innerHTML = '<div class="empty">未匹配到系统记录，可能是系统格式不同</div>';
          return;
        }
        XB.info("apps",function(raw){
          try{ JSON.parse(raw).forEach(function(a){APPNAME[a.pkg]=a.label;}); }catch(e){}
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
      });
    },

    /* ---------- 屏幕时间周报（Java 侧查 UsageStatsManager） ---------- */
    week: function(){
      var box = XB.$("wkBody"), tip = XB.$("wkTip");
      if(!box) return;
      var req=++weekId;
      XB.info("usageWeek",function(raw){
        if(req===weekId) Stat.renderWeek(raw,box,tip);
      });
    },
    renderWeek:function(raw,box,tip){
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
          return XB.esc(Array.isArray(a) ? a[0] : a.n) + ' ' + fmtMin(Array.isArray(a) ? a[1] : a.ms);
        }).join(" · ") + '</div>';
      }
      box.innerHTML = html;
    },

    askUsage: function(){
      try{ Native.openUsageSettings(); }
      catch(e){ XB.toast("在系统设置中为小斑工具开启使用情况访问"); }
    }
  };

  /* 状态页使用。下载的可用性由实际 RPC 结果决定。 */
  if(XB.provider) XB.provider.register("health", {
    ttl: 60 * 1000,
    fetch: function(done){
      var report=null, aria=null;
      function finish(){
        if(!report || aria===null) return;
        if(report.code!==0 || !report.out){ done("服务没响应"); return; }
        done(null,parseSvc(report.out,aria));
      }
      XB.query(SVC_CMD,function(r){ report=r; finish(); });
      if(window.Dl && Dl.probe) Dl.probe(function(up){ aria=up; finish(); });
      else { aria=false; finish(); }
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
