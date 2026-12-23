/* dl.js —— 下载页：直接读 aria2 的 RPC(6800)，显示进度、添加直链、暂停/继续/删除。
 * 不走 iframe（WebView 里嵌 http 页面容易被拦成白屏），全部走 XB.sh 桥执行 curl。
 * 和别的模块一样只依赖 XB.*，自己的状态自己存。
 */
(function(){

  var RPC   = 'http://127.0.0.1:6800/jsonrpc';
  var TOKEN = 'token:xbdown';

  /* files 只用来拿文件名，所以只需要 path */
  var KEYS    = ['gid','status','totalLength','completedLength','downloadSpeed','files','errorMessage'];
  var KEYS_NF = ['gid','status','totalLength','completedLength','downloadSpeed','errorMessage'];

  var _id = 0, _busy = false, _timer = null;
  var _stopCache = [], _stopAt = 0;

  var ST = {active:'下载中', waiting:'排队中', paused:'已暂停',
            complete:'已完成', error:'出错', removed:'已删除'};

  /* ---------- 小工具 ---------- */
  function b64(s){ return btoa(unescape(encodeURIComponent(s))); }

  function fmt(n){
    n = Number(n) || 0;
    if(n >= 1073741824) return (n/1073741824).toFixed(2) + ' GB';
    if(n >= 1048576)    return (n/1048576).toFixed(1) + ' MB';
    if(n >= 1024)       return (n/1024).toFixed(0) + ' KB';
    return n + ' B';
  }
  function dur(s){
    s = Math.round(s);
    if(!isFinite(s) || s <= 0) return '--';
    if(s >= 3600) return Math.floor(s/3600) + '时' + Math.floor(s%3600/60) + '分';
    if(s >= 60)   return Math.floor(s/60) + '分' + (s%60) + '秒';
    return s + '秒';
  }
  function name(t){
    var f = t.files && t.files[0];
    if(f && f.path) return String(f.path).split('/').pop() || t.gid;
    return t.gid;
  }

  /* 给首页/Hub 用的摘要，只带必要字段 */
  function buildSummary(active, waiting, stopped, stat){
    var errs = 0;
    (stopped || []).forEach(function(t){ if(t.status === 'error') errs++; });
    var top = (active || [])[0] || null;
    var total = top ? Number(top.totalLength) || 0 : 0;
    var done  = top ? Number(top.completedLength) || 0 : 0;
    return {
      numActive: Number(stat && stat.numActive) || 0,
      numWaiting: Number(stat && stat.numWaiting) || 0,
      numStopped: Number(stat && stat.numStopped) || 0,
      speed: Number(stat && stat.downloadSpeed) || 0,
      errs: errs,
      top: top ? { name: name(top), pct: total ? Math.min(100, done / total * 100) : 0 } : null
    };
  }

  function publishDl(active, waiting, stopped, stat){
    if(!XB.store) return;
    XB.store.set('download', {status:'ok', data: buildSummary(active, waiting, stopped, stat), updatedAt: Date.now()});
  }

  /* ---------- RPC：一条 shell 里发一批，省往返 ---------- */
  function rpc(reqs, cb){
    var body = reqs.map(function(r){
      return {jsonrpc:'2.0', id:String(++_id), method:r.m, params:[TOKEN].concat(r.p || [])};
    });
    var cmd = 'echo ' + b64(JSON.stringify(body))
            + ' | base64 -d | curl -s -m 8 -X POST -H "Content-Type: application/json"'
            + ' --data-binary @- ' + RPC;
    XB.sh(cmd, function(r){
      var out = (r.out || '').trim();
      if(!out) { cb(null, '下载服务没起'); return; }
      var arr;
      try{ arr = JSON.parse(out); }catch(e){ cb(null, '返回看不懂'); return; }
      if(!Array.isArray(arr)) arr = [arr];
      cb(arr, null);
    });
  }

  function one(method, params, cb){
    rpc([{m:method, p:params}], function(arr, err){
      if(err){ cb && cb(err); return; }
      var r = arr[0] || {};
      cb && cb(r.error ? (r.error.message || '出错了') : null);
    });
  }

  /* ---------- 渲染 ---------- */
  function cardHtml(t){
    var total = Number(t.totalLength) || 0;
    var done  = Number(t.completedLength) || 0;
    var pct   = total ? Math.min(100, done / total * 100) : 0;
    var spd   = Number(t.downloadSpeed) || 0;
    var eta   = (spd > 0 && total > done) ? (total - done) / spd : 0;
    var st    = t.status;
    var cls   = st === 'complete' ? ' done' : (st === 'error' || st === 'removed') ? ' err' : '';
    var label = ST[st] || st;

    var acts = '';
    if(st === 'active' || st === 'waiting')
                                   acts += '<button onclick="Dl.act(\'' + t.gid + '\',\'pause\')">暂停</button>';
    if(st === 'paused')
                                   acts += '<button onclick="Dl.act(\'' + t.gid + '\',\'unpause\')">继续</button>';
    if(st !== 'complete' && st !== 'error' && st !== 'removed')
                                   acts += '<button onclick="Dl.act(\'' + t.gid + '\',\'remove\')">删掉</button>';
    if(st === 'complete' || st === 'error' || st === 'removed')
                                   acts += '<button onclick="Dl.act(\'' + t.gid + '\',\'forget\')">删记录</button>';

    return '<div class="dltask' + cls + '">'
         +   '<div class="r"><div class="nm">' + XB.esc(name(t)) + '</div>'
         +     '<div class="pct">' + (total ? pct.toFixed(0) + '%' : '--') + '</div></div>'
         +   '<div class="dlprog"><i style="width:' + (total ? pct : 6) + '%"></i></div>'
         +   '<div class="meta"><span>' + XB.esc(label) + ' · ' + fmt(done) + ' / ' + fmt(total) + '</span>'
         +     '<span>' + (spd ? fmt(spd) + '/s' : '') + (eta ? ' · 剩 ' + dur(eta) : '') + '</span></div>'
         +   (t.errorMessage ? '<div class="meta" style="color:#ff9a9a;margin-top:6px">' + XB.esc(t.errorMessage) + '</div>' : '')
         +   (acts ? '<div class="acts">' + acts + '</div>' : '')
         + '</div>';
  }

  function paint(active, waiting, stopped, stat){
    var head = XB.$('dlStat');
    if(head){
      head.textContent = stat ? ('在跑 ' + stat.numActive + ' · 排队 ' + stat.numWaiting
                              + ' · 已结束 ' + stat.numStopped + ' · ' + fmt(stat.downloadSpeed) + '/s')
                             : '连不上下载服务';
    }
    var btn = XB.$('dlClear');
    if(btn){
      var n = stat ? Number(stat.numStopped) || 0 : 0;
      btn.classList.toggle('on', n > 0);
    }
    var box = XB.$('dlList');
    if(!box) return;
    var all = [].concat(active).concat(waiting).concat(stopped);
    if(!all.length){
      box.innerHTML = '<div class="dlempty">还没有任务<br><span>上面粘个直链就开下</span></div>';
      return;
    }
    box.innerHTML = all.map(cardHtml).join('');
  }

  /* ---------- 轮询 ---------- */
  function tick(){
    if(_busy) return;
    _busy = true;
    var now = Date.now();
    var wantStop = (now - _stopAt) > 12000;   /* 停掉的那批 12 秒才重拉一次，别把返回撑大 */
    var reqs = [
      {m:'aria2.getGlobalStat', p:[]},
      {m:'aria2.tellActive', p:[KEYS]},
      {m:'aria2.tellWaiting', p:[0, 20, KEYS]}
    ];
    if(wantStop) reqs.push({m:'aria2.tellStopped', p:[0, 10, KEYS]});

    rpc(reqs, function(arr, err){
      _busy = false;
      if(err){
        paint([], [], _stopCache, null);
        return;
      }
      var stat    = (arr[0] || {}).result || {numActive:0, numWaiting:0, numStopped:0, downloadSpeed:0};
      var active  = (arr[1] || {}).result || [];
      var waiting = (arr[2] || {}).result || [];
      if(wantStop && arr[3]){
        _stopCache = arr[3].result || [];
        _stopAt = now;
      }
      paint(active, waiting, _stopCache, stat);
      publishDl(active, waiting, _stopCache, stat);
    });
  }

  function loop(){
    if(_timer) clearTimeout(_timer);
    _timer = setTimeout(function(){
      if(XB.activeTab === 'dl' && !document.hidden) tick();
      loop();
    }, 2000);
  }

  /* ---------- 操作 ---------- */
  var ACT = {
    pause:   function(gid, cb){ one('aria2.forcePause', [gid], cb); },
    unpause: function(gid, cb){ one('aria2.unpause',    [gid], cb); },
    remove:  function(gid, cb){ one('aria2.forceRemove',[gid], cb); },
    forget:  function(gid, cb){ one('aria2.removeDownloadResult', [gid], cb); }
  };

  var Dl = window.Dl = {

    act: function(gid, kind){
      if(kind === 'remove' && !confirm('删掉这个任务？已下的进度也没了')) return;
      if(kind === 'forget' && !confirm('从列表里清掉这条记录？（文件不动）')) return;
      var fn = ACT[kind];
      if(!fn) return;
      fn(gid, function(err){
        if(err) XB.toast('没成功：' + err);
        else if(kind === 'forget') XB.toast('记录清掉了');
        tick();
      });
    },

    /* 一键清掉所有已结束（完成 / 出错 / 已删）的历史记录；只清列表，文件一个不碰 */
    clearDone: function(){
      rpc([{m:'aria2.tellStopped', p:[0, 1000, ['gid','status']]}], function(arr, err){
        if(err){ XB.toast('连不上下载服务'); return; }
        var list = ((arr[0] || {}).result) || [];
        if(!list.length){ XB.toast('没有可清的记录'); return; }
        if(!confirm('清掉 ' + list.length + ' 条已结束记录（完成/出错/已删）？（文件不动）')) return;
        var left = list.slice(), ok = 0;
        (function batch(){
          if(!left.length){
            XB.toast('清了 ' + ok + ' 条');
            _stopAt = 0;
            tick();
            return;
          }
          var chunk = left.splice(0, 40);
          rpc(chunk.map(function(t){ return {m:'aria2.removeDownloadResult', p:[t.gid]}; }),
              function(a2, e2){
            if(e2){ XB.toast('清到一半停住了：' + e2); _stopAt = 0; tick(); return; }
            (a2 || []).forEach(function(x){ if(x && x.result === 'OK') ok++; });
            batch();
          });
        })();
      });
    },

    add: function(){
      var inp = XB.$('dlUrl');
      if(!inp) return;
      var u = (inp.value || '').trim();
      if(!u){ XB.toast('先粘个链接'); return; }
      if(!/^(https?|ftp|magnet):/i.test(u)){ XB.toast('这不像下载链接呀'); return; }

      var opt = {};
      try{
        var m = u.match(/[?&]fname=([^&]+)/);
        if(m && !/^magnet:/i.test(u)) opt.out = decodeURIComponent(m[1]);
      }catch(e){}

      one('aria2.addUri', [[u], opt], function(err){
        if(err){ XB.toast('加不上：' + err); return; }
        inp.value = '';
        inp.blur();
        XB.toast('加进去了，开始下');
        _stopAt = 0;
        tick();
      });
    }
  };

  /* ---------- 挂到 tab 上 ---------- */
  /* 首页等页面从这里要下载摘要（TTL 5 秒，和下载页的 2 秒轮询互不影响） */
  if(XB.provider) XB.provider.register('download', {
    ttl: 5000,
    fetch: function(done){
      rpc([
        {m:'aria2.getGlobalStat', p:[]},
        {m:'aria2.tellActive', p:[KEYS]},
        {m:'aria2.tellStopped', p:[0, 20, ['gid','status']]}
      ], function(arr, err){
        if(err){ done(err); return; }
        var stat = (arr[0] || {}).result || {};
        var active = (arr[1] || {}).result || [];
        var stopped = (arr[2] || {}).result || [];
        done(null, buildSummary(active, [], stopped, stat));
      });
    }
  });

  XB.tab({
    id: 'dl',
    label: '下载',
    icon: '<svg viewBox="0 0 24 24"><path d="M12 3.5v11m0 0 4.2-4.2M12 14.5 7.8 10.3M4.5 19.5h15"/></svg>',
    mount: function(root){
      root.innerHTML =
          '<div class="dlhead"><h3>小斑下载</h3>'
        +   '<div class="dlright"><span id="dlStat">连接中…</span>'
        +     '<button id="dlClear" class="dlclear" onclick="Dl.clearDone()">清空记录</button></div></div>'
        + '<div class="dladder">'
        +   '<input id="dlUrl" placeholder="粘直链 / 磁力，回车就下" inputmode="url" autocomplete="off">'
        +   '<button id="dlAdd" onclick="Dl.add()">＋</button>'
        + '</div>'
        + '<div id="dlList"><div class="dlempty">读取中…</div></div>'
        + '<div class="hint">文件先下到 Termux，下完跟小斑说一声，我搬到 Download。'
        +   '服务没反应的话，打开一下 Termux 就回来了。</div>';

      var inp = XB.$('dlUrl');
      inp.addEventListener('keydown', function(e){
        if(e.key === 'Enter' || e.keyCode === 13) Dl.add();
      });
      XB.onConnect(function(online){
        if(!online) paint([], [], [], null);
      });
    },
    show: function(){ _stopAt = 0; tick(); }   /* 进页面就拉一次全量，之后轮询省流量 */
  });

  loop();
})();
