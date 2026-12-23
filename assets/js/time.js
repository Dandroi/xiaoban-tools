/* time.js —— 使用时光机：本地行为记录（原始事件 → 会话 → 每日统计）。
 * 数据都在 App 私有目录里，页面只通过 Native.timeRequest 读/改，不联网。
 * 页面：日期导航 → 每日概览 → 24 小时分布 → 应用排行 → 行为时间线 → 采集与隐私。
 */
(function(){

  var _req = {}, _seq = 0;

  /* Java 侧回调：window.__tr(id, jsonString) */
  window.__tr = function(id, raw){
    var e = _req[id]; if(!e) return;
    delete _req[id];
    var j = null; try{ j = JSON.parse(raw); }catch(err){}
    e(j, raw);
  };

  function call(op, arg, cb, timeoutMs){
    var id = "t" + (++_seq) + "_" + Math.random().toString(36).slice(2, 7);
    var done = false, timer = setTimeout(function(){
      if(done) return; done = true; delete _req[id];
      if(cb) cb(null, "timeout");
    }, timeoutMs || 25000);
    _req[id] = function(j, raw){ if(done) return; done = true; clearTimeout(timer); if(cb) cb(j, raw); };
    try{
      if(window.Native && Native.timeRequest) Native.timeRequest(op, arg == null ? "" : String(arg), id);
      else { clearTimeout(timer); delete _req[id]; done = true; if(cb) cb(null, "no_bridge"); }
    }catch(err){ clearTimeout(timer); delete _req[id]; done = true; if(cb) cb(null, String(err)); }
  }
  XB.time = call;

  function pad(n){ return ("0" + n).slice(-2); }
  function todayStr(){ var d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function parseDate(s){ var p = String(s).split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function shiftDate(s, delta){
    var d = parseDate(s); d.setDate(d.getDate() + delta);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }
  function weekdayOf(s){ return "周" + "日一二三四五六"[parseDate(s).getDay()]; }
  function fmtDur(ms){
    ms = Math.max(0, Number(ms) || 0);
    var m = Math.round(ms / 60000);
    if(ms < 60000) return Math.max(0, Math.round(ms / 1000)) + "秒";
    if(m < 60) return m + "分";
    var h = Math.floor(m / 60), r = m % 60;
    return h + "小时" + (r ? r + "分" : "");
  }
  function fmtClock(ts){ var d = new Date(ts); return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function fmtBytes(n){
    n = Number(n) || 0;
    if(n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
    if(n >= 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " B";
  }

  var S = { date: "", data: null, state: null, icons: {}, filter: null, online: false };

  function getDate(){ return S.date || todayStr(); }

  /* ---------- 各段 HTML（纯函数，方便离线测试） ---------- */

  function navHtml(){
    var d = getDate(), today = todayStr(), next = shiftDate(d, 1);
    var isToday = d === today;
    return '<div class="tmnav">'
      + '<button class="tmarrow" onclick="Time.shift(-1)">‹</button>'
      + '<label class="tmdwrap"><input type="date" id="tmDate" class="tmd" value="' + d + '" max="' + today + '" onchange="Time.setDate(this.value)">'
      + '<span class="tmdsub">' + (isToday ? "今天 · " : "") + weekdayOf(d) + '</span></label>'
      + '<button class="tmarrow" onclick="Time.shift(1)"' + (next > today ? ' disabled' : '') + '>›</button>'
      + (isToday ? '' : '<button class="tmtoday" onclick="Time.setDate(\'\')">今天</button>')
      + '</div>';
  }

  function compText(c){
    if(!c || c.level === "none") return '无数据';
    var pct = Math.round((c.ratio || 0) * 100);
    if(c.level === "full") return '完整 · ' + pct + '%';
    return '部分 · ' + pct + '%';
  }

  function ovHtml(d){
    var o = (d && d.overview) || {};
    return '<div class="tmgrid">'
      + '<div class="tmg main"><b>' + fmtDur(o.effectiveMs || 0) + '</b><span>有效使用</span></div>'
      + '<div class="tmg"><b>' + (o.unlockCount || 0) + '</b><span>解锁次数</span></div>'
      + '<div class="tmg"><b>' + (o.switchCount || 0) + '</b><span>应用切换</span></div>'
      + '<div class="tmg"><b>' + (o.appCount || 0) + '</b><span>用过的应用</span></div>'
      + '</div>'
      + '<div class="tmcomp"><i class="tmcdot ' + ((d && d.completeness && d.completeness.level) || "none") + '"></i>'
      + '数据完整性：' + compText(d && d.completeness)
      + (o.unknownMs ? ' · 未知区间 ' + fmtDur(o.unknownMs) : '')
      + '</div>';
  }

  function hoursHtml(d){
    var hours = (d && d.hours) || [];
    var max = 1;
    for(var i = 0; i < 24; i++) if((hours[i] || 0) > max) max = hours[i];
    var on = S.filter && S.filter.hour != null ? S.filter.hour : -1;
    var h = '<div class="tmhours">';
    for(var k = 0; k < 24; k++){
      var v = hours[k] || 0;
      var pct = v > 0 ? Math.max(4, Math.round(v / max * 100)) : 0;
      h += '<button class="tmh' + (k === on ? ' on' : '') + (v > 0 ? '' : ' empty') + '" onclick="Time.hour(' + k + ')" title="' + k + '时 ' + fmtDur(v) + '">'
         +   '<i style="height:' + pct + '%"></i>'
         +   (k % 6 === 0 ? '<span>' + k + '</span>' : '')
         + '</button>';
    }
    h += '</div>';
    return h;
  }

  function rankHtml(d, icons){
    var rk = (d && d.ranking) || [];
    if(!rk.length) return '<div class="tmnone">这一天还没有可确认的应用使用记录</div>';
    icons = icons || S.icons || {};
    var h = '';
    rk.forEach(function(a, i){
      var ic = icons[a.pkg];
      var icon = ic ? '<img class="tmico" src="' + ic + '" alt="">'
                    : '<i class="tmico ph">' + XB.esc(String(a.label || "?").slice(0, 1)) + '</i>';
      var on = S.filter && S.filter.pkg === a.pkg ? ' on' : '';
      h += '<button class="tmrk' + on + '" onclick="Time.app(\'' + XB.esc(jsEsc(a.pkg)) + '\')">'
         +   icon
         +   '<span class="tmrim"><b>' + XB.esc(a.label) + '</b>'
         +     '<span class="tmrbar"><i style="width:' + Math.max(2, Math.min(100, a.pct || 0)) + '%"></i></span></span>'
         +   '<span class="tmrval"><b>' + fmtDur(a.ms) + '</b><i>' + (a.pct || 0) + '%</i></span>'
         + '</button>';
    });
    return h;
  }

  function jsEsc(s){ return String(s == null ? "" : s).replace(/\\/g, "\\\\").replace(/'/g, "\\'"); }

  function inFilter(ent, d){
    var f = S.filter;
    if(!f) return true;
    var dayStart = d.dayStart || 0;
    if(f.hour != null){
      var lo = dayStart + f.hour * 3600000, hi = lo + 3600000;
      if(ent.k === "m") return ent.t >= lo && ent.t < hi;
      return ent.e > lo && ent.s < hi;
    }
    if(f.pkg){
      if(f.pkg === "@excluded") return ent.k === "s" && ent.kind === "excluded";
      return ent.k === "s" && ent.kind === "app" && ent.pkg === f.pkg;
    }
    return true;
  }

  function filterChip(){
    var f = S.filter;
    if(!f) return '';
    var txt = f.hour != null ? ("只看 " + pad(f.hour) + ":00–" + pad((f.hour + 1) % 24) + ":00")
            : f.pkg === "@excluded" ? "只看 已排除应用" : "只看 " + XB.esc(S.filterLabel || f.pkg);
    return '<div class="tmchip"><span>' + txt + '</span><button onclick="Time.clearFilter()">×</button></div>';
  }

  function timelineHtml(d){
    var list = (d && d.timeline) || [];
    var shown = [];
    for(var i = 0; i < list.length; i++) if(inFilter(list[i], d)) shown.push(list[i]);
    var h = filterChip();
    if(!shown.length){
      h += '<div class="tmnone">' + ((d && d.future) ? '这一天还没到' : (list.length ? '这个筛选下没有记录' : '这一天还没有行为记录')) + '</div>';
      return h;
    }
    h += '<div class="tmlist">';
    shown.forEach(function(e){
      if(e.k === "m"){
        var un = e.ty === "unlock";
        h += '<div class="tmi mark' + (un ? ' unlock' : '') + '">'
           +   '<span class="tmt">' + fmtClock(e.t) + '</span>'
           +   '<div class="tmb"><b>' + (un ? '解锁' : '锁屏') + '</b></div></div>';
        return;
      }
      var cls = e.kind === "unknown" ? " unk" : (e.kind === "home" ? " home" : (e.kind === "excluded" ? " ex" : ""));
      var sub = fmtClock(e.s) + ' – ' + fmtClock(e.e) + ' · ' + fmtDur(e.d);
      var tags = '';
      if(e.inc) tags += '<em>未闭合</em>';
      if(e.conf === "low") tags += '<em>低置信</em>';
      else if(e.conf === "medium") tags += '<em>中置信</em>';
      h += '<div class="tmi' + cls + '">'
         +   '<span class="tmt">' + fmtClock(e.s) + '</span>'
         +   '<div class="tmb"><b>' + XB.esc(e.label || e.pkg || "未知") + '</b>'
         +     '<i>' + sub + '</i>' + tags + '</div></div>';
    });
    h += '</div>';
    if(d.more) h += '<div class="tmmore">只显示最近 600 条</div>';
    return h;
  }

  function settingsHtml(st){
    st = st || S.state || {};
    var on = st.enabled !== false;
    var ex = (st.excluded || []).length;
    var last = st.lastSuccessAt ? new Date(st.lastSuccessAt) : null;
    var lastTxt = last ? (pad(last.getMonth() + 1) + "-" + pad(last.getDate()) + " " + pad(last.getHours()) + ":" + pad(last.getMinutes())) : "还没成功采集过";
    var err = st.lastError === "no_permission" ? "没有「使用情况访问」权限"
            : st.lastError ? "最近一次出错：" + st.lastError : "";
    return '<div class="card">'
      + '<div class="chead"><h3>采集与隐私</h3><span>' + (on ? (st.running ? '记录中' : '已开启') : '已关闭') + '</span></div>'
      + '<div class="tmset"><div class="tmsinfo"><b>记录使用情况</b>'
      +   '<i>' + (on ? '每 45 秒从系统使用记录补一次，纯本地保存' : '关掉后不再采集，已有数据保留') + '</i></div>'
      +   '<button class="sw' + (on ? ' on' : '') + '" onclick="Time.toggle()"></button></div>'
      + (st.permission === false ? '<div class="tmwarn">还没给「使用情况访问」权限。<button onclick="Time.askPerm()">去开权限</button></div>'
                                 : (err ? '<div class="tmwarn">' + XB.esc(err) + '</div>' : ''))
      + '<div class="tmset"><div class="tmsinfo"><b>排除名单</b>'
      +   '<i>' + (ex ? ('已排除 ' + ex + ' 个应用，不记包名') : '没有排除的应用') + '</i></div>'
      +   '<button class="tmbtn" onclick="Time.exclOpen()">管理</button></div>'
      + '<div class="tmmeta">最近成功采集：' + lastTxt
      +   (st.lastCostMs ? ' · 用时 ' + st.lastCostMs + ' ms' : '')
      +   '<br>本地占用：' + fmtBytes(st.storageBytes || 0)
      +   (st.dates && st.dates.length ? ' · 共 ' + st.dates.length + ' 天数据' : ' · 还没有数据') + '</div>'
      + '<div class="tmsact">'
      +   '<button onclick="Time.collectNow()">立即采集</button>'
      +   '<button onclick="Time.exportData()">导出数据</button>'
      +   '<button class="danger" onclick="Time.clearData()">清空历史</button>'
      + '</div>'
      + '<div class="hint">只记录：应用进入/离开前台、亮屏熄屏、锁屏解锁、重启。不记录屏幕内容、输入内容、聊天内容和通知正文；不上传。</div>'
      + '</div>';
  }

  function bodyHtml(){
    var d = S.data, st = S.state;
    if(!d){
      return '<div class="tmnone">读着呢…</div>' + settingsHtml(st);
    }
    if(d.e){
      return '<div class="tmnone">读不到这一天的数据（' + XB.esc(d.e) + '）</div>' + settingsHtml(st);
    }
    var h = '';
    h += '<div class="card">' + ovHtml(d) + '</div>';
    h += '<div class="card"><div class="chead"><h3>24 小时活动</h3><span>点柱子看那个小时</span></div>' + hoursHtml(d) + '</div>';
    h += '<div class="card"><div class="chead"><h3>应用使用排行</h3><span>点应用筛选时间线</span></div>' + rankHtml(d, S.icons) + '</div>';
    h += '<div class="card"><div class="chead"><h3>行为时间线</h3><span>' + ((d.timeline || []).length ? '倒序' : '') + '</span></div>' + timelineHtml(d) + '</div>';
    h += settingsHtml(st);
    return h;
  }

  /* ---------- 渲染 ---------- */

  var Time = window.Time = {

    _html: function(){ return navHtml() + '<div id="tmBody">' + bodyHtml() + '</div>'; },
    _S: S,
    _fmtDur: fmtDur,
    _shiftDate: shiftDate,
    _ovHtml: ovHtml,
    _hoursHtml: hoursHtml,
    _rankHtml: rankHtml,
    _timelineHtml: timelineHtml,
    _settingsHtml: settingsHtml,

    mount: function(root){
      root.innerHTML = '<div id="tmRoot"></div>';
      S._root = root;
      if(XB.onConnect) XB.onConnect(function(on){ if(S.visible && !S.online && on) Time.reload(); });
    },

    show: function(){
      S.visible = true;
      S.date = S.date || todayStr();
      Time.reload();
    },
    hide: function(){ S.visible = false; },

    reload: function(){
      S.loading = true;
      render();
      call("state", "", function(st){
        S.state = st || null;
        call("day", getDate(), function(d){
          S.loading = false;
          S.data = d || null;
          S.icons = {};
          render();
          Time.icons();
          if(S.state && S.state.permission === false){ /* 顶部的提示在设置卡里 */ }
        });
      });
    },

    icons: function(){
      var d = S.data; if(!d || !d.ranking) return;
      var pk = [];
      d.ranking.forEach(function(a){ if(a.pkg && a.pkg.charAt(0) !== "@") pk.push(a.pkg); });
      // 时间线里的应用也尽量给图标
      (d.timeline || []).forEach(function(e){
        if(e.k === "s" && e.kind === "app" && e.pkg && pk.indexOf(e.pkg) < 0 && pk.length < 60) pk.push(e.pkg);
      });
      if(!pk.length) return;
      call("icons", pk.join(","), function(j){
        if(!j) return;
        S.icons = j;
        var body = XB.$("tmBody");
        if(body && S.data && !S.loading){ /* 局部重绘排行 */ }
        render();
      });
    },

    shift: function(delta){
      var next = shiftDate(getDate(), delta);
      if(next > todayStr()) return;
      S.date = next; S.filter = null; Time.reload();
    },
    setDate: function(v){
      if(!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) v = todayStr();
      if(v > todayStr()) v = todayStr();
      S.date = v; S.filter = null; Time.reload();
    },

    hour: function(h){
      if(S.filter && S.filter.hour === h) S.filter = null;
      else S.filter = { hour: h };
      render();
    },
    app: function(pkg){
      if(S.filter && S.filter.pkg === pkg) { S.filter = null; }
      else {
        var lab = pkg;
        ((S.data && S.data.ranking) || []).forEach(function(a){ if(a.pkg === pkg) lab = a.label; });
        S.filterLabel = lab;
        S.filter = { pkg: pkg };
      }
      render();
    },
    clearFilter: function(){ S.filter = null; render(); },

    /* ---------- 管理动作 ---------- */
    busy: function(msg){ XB.toast(msg || "处理中…"); },

    toggle: function(){
      var on = S.state && S.state.enabled !== false;
      call("setEnabled", on ? "0" : "1", function(st){
        if(!st || st.e){ XB.toast("没改成功"); return; }
        S.state = st;
        XB.toast(on ? "已关闭记录" : "已开启记录");
        Time.reload();
      }, 30000);
    },

    askPerm: function(){
      try{ Native.openUsageSettings(); }catch(e){ XB.toast("去系统设置里给小斑工具开「使用情况访问」"); }
    },

    collectNow: function(){
      if(!XB.online){ XB.toast("连一下 Termux 再试"); }
      call("collect", "", function(r){
        if(r && r.ok) XB.toast("这轮扫了 " + r.scanned + " 条，新增 " + r.added + " 条");
        else if(r && r.error === "no_permission") XB.toast("还没开使用情况访问权限");
        else XB.toast("没采到，稍后再试");
        Time.reload();
      }, 30000);
    },

    exportData: function(){
      XB.toast("正在打包…");
      call("export", "", function(r){
        if(r && r.ok) XB.toast("已导出到 " + (r.where || r.name) + "（" + fmtBytes(r.size) + "）", 4200);
        else XB.toast("导出失败");
      }, 60000);
    },

    clearData: function(){
      XB.openSheet('<h2>清空历史数据</h2>'
        + '<div class="hint">会删掉所有已记录的原始事件、会话和统计，设置保留。删了不能恢复。</div>'
        + '<button class="btn danger" onclick="Time.clearConfirm()">确认清空</button>'
        + '<button class="btn ghost" onclick="XB.closeSheet()">算了</button>');
    },
    clearConfirm: function(){
      XB.openSheet('<h2>真的要清空吗？</h2>'
        + '<div class="hint">这是第二次确认。清空后从当前时刻重新开始记录，不会回补系统里的历史。</div>'
        + '<button class="btn danger" onclick="Time.clearDo()">清空</button>'
        + '<button class="btn ghost" onclick="XB.closeSheet()">取消</button>');
    },
    clearDo: function(){
      call("clear", "confirm", function(st){
        XB.closeSheet();
        if(st && st.ok){ S.state = st; XB.toast("已清空"); Time.reload(); }
        else XB.toast("没清掉");
      }, 30000);
    },

    exclOpen: function(){
      var ex = (S.state && S.state.excluded) || [];
      function renderList(apps){
        var h = '<h2>排除的应用</h2><div class="hint">排除后不记录它的包名，只留匿名使用时长；已存过的历史也会抹掉包名。</div>'
              + '<input class="search" id="tmExSearch" placeholder="搜应用" oninput="Time.exclFilter(this.value)">'
              + '<div class="applist" id="tmExList">';
        apps.forEach(function(a){
          var on = ex.indexOf(a.pkg) >= 0;
          h += '<button class="arow tmex" data-pkg="' + XB.esc(a.pkg) + '" data-label="' + XB.esc(a.label) + '" onclick="Time.exclToggle(this)">'
             + '<span class="nm">' + XB.esc(a.label) + '</span><span class="pk">' + XB.esc(a.pkg) + '</span>'
             + '<span class="chk">' + (on ? '已排除' : '') + '</span></button>';
        });
        h += '</div><button class="btn primary" onclick="Time.exclSave()">保存</button>';
        XB.openSheet(h);
      }
      XB.info("apps", function(raw){
        var apps = [];
        try{ apps = JSON.parse(raw) || []; }catch(e){}
        renderList(apps);
      });
    },
    exclFilter: function(q){
      q = String(q || "").toLowerCase();
      var rows = document.querySelectorAll ? document.querySelectorAll("#tmExList .tmex") : [];
      for(var i = 0; i < rows.length; i++){
        var r = rows[i];
        var t = ((r.getAttribute("data-pkg") || "") + " " + (r.getAttribute("data-label") || "")).toLowerCase();
        r.style.display = (!q || t.indexOf(q) >= 0) ? "" : "none";
      }
    },
    exclToggle: function(el){
      var chk = el.querySelector ? el.querySelector(".chk") : null;
      var on = chk && chk.textContent === "已排除";
      if(on){ if(chk) chk.textContent = ""; }
      else { if(chk) chk.textContent = "已排除"; }
    },
    exclSave: function(){
      var rows = document.querySelectorAll ? document.querySelectorAll("#tmExList .tmex") : [];
      var out = [];
      for(var i = 0; i < rows.length; i++){
        var chk = rows[i].querySelector ? rows[i].querySelector(".chk") : null;
        if(chk && chk.textContent === "已排除") out.push(rows[i].getAttribute("data-pkg"));
      }
      call("setExcluded", JSON.stringify(out), function(st){
        XB.closeSheet();
        if(st && st.ok){ S.state = st; XB.toast("排除了 " + out.length + " 个应用"); Time.reload(); }
        else XB.toast("没保存成功");
      }, 30000);
    }
  };

  function render(){
    var host = XB.$("tmRoot");
    if(!host && S._root) host = XB.$("tmRoot");
    if(!host) return;
    host.innerHTML = Time._html();
  }

  XB.page({
    id: "time",
    label: "使用时光机",
    icon: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg>',
    mount: Time.mount,
    show: Time.show,
    hide: Time.hide
  });
})();
