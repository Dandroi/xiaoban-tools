/* net.js —— 梯子台账。
 * 三件事：① 主用机场的实时状态直接从 Clash API 读，不用手填；
 *         ② 备用机场 / 自建服务器手动记（官网、订阅、到期、备注），解决「忘了域名」；
 *         ③ 一键体检：走代理跑 Google / YouTube / ChatGPT，出三个耗时。
 * 不依赖别的模块，只往 XB 上挂 XB.net；外部只用 XB.sh / XB.toast / XB.openSheet。
 */
(function(){

  var CLASH = "http://127.0.0.1:9090";
  var KEY = "xb_proxy_v1";          /* 台账 */
  var KEY_LAST = "xb_proxy_last";   /* 上次读到的机场名和域名，防止改动后丢失 */

  var S = {
    ok: false,        /* Clash API 通不通 */
    main: "",         /* 规则里用得最多的组 = 实际生效的组 */
    node: "",         /* 该组当前节点 */
    ratio: "",        /* 从节点名里抠出来的倍率 */
    domain: "",       /* 机场域名 */
    expire: "",       /* 套餐到期 */
    flow: "",         /* 剩余流量 */
    reset: "",        /* 距离重置 */
    err: ""
  };

  /* ---------------- 台账：备用 / 自建 ---------------- */
  function loadList(){
    try{
      var a = JSON.parse(localStorage.getItem(KEY) || "[]");
      return Array.isArray(a) ? a.filter(function(it){return it && typeof it.name==="string";}) : [];
    }catch(e){ return []; }
  }
  function saveList(a){
    try{ localStorage.setItem(KEY, JSON.stringify(a)); return true; }
    catch(e){ XB.toast("台账保存失败，请检查存储空间"); return false; }
  }

  /* ---------------- 复制（WebView 里 execCommand 能用就快，不能就让用户长按） ---------------- */
  function copy(txt, tip){
    if(!txt){ XB.toast("没有可复制的内容"); return; }
    var ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    var done = false;
    try{ done = document.execCommand("copy"); }catch(e){}
    document.body.removeChild(ta);
    XB.toast(done ? (tip || "复制好了") : "未能复制，请在编辑框里长按复制");
  }

  function snapshot(){
    return {ok:S.ok, main:S.main, node:S.node, ratio:S.ratio,
            flow:S.flow, reset:S.reset, expire:S.expire, domain:S.domain};
  }

  function publishStore(){
    if(!XB.store) return;
    if(!S.ok && XB.store.get("proxy").data){
      XB.store.set("proxy", {status:"stale",error:S.err || "暂时读不到代理状态"});
      return;
    }
    XB.store.set("proxy", {
      status: S.ok ? "ok" : "error",
      data: snapshot(),
      error: S.ok ? "" : (S.err || ""),
      updatedAt: Date.now()
    });
  }

  /* ---------------- 读 Clash ---------------- */
  var waiting = null;
  function read(cb){
    if(waiting){ if(cb) waiting.push(cb); return; }
    waiting=cb ? [cb] : [];
    function finish(){
      var callbacks=waiting;
      waiting=null;
      callbacks.forEach(function(fn){fn();});
    }
    var C = "curl -s --max-time 5 " + CLASH;
    var cmd = C + "/proxies | grep -o '\"name\":\"[^\"]*\",\"now\":\"[^\"]*\"'; echo '##'; "
            + C + "/providers/proxies | grep -oE '\"(套餐到期|剩余流量|距离下次重置剩余)[^\"]*\"' | sort -u; echo '##'; "
            + C + "/rules | grep -o '\"proxy\":\"[^\"]*\"' | sort | uniq -c | sort -rn | head -2";

    XB.query(cmd, function(r){
      var out = r.out || "";
      if(!out || out.indexOf("##") < 0){
        S.ok = false; S.err = "没读到 Clash（梯子开着吗？接口 9090 没通）"; render();
        finish();
        return;
      }
      var parts = out.split("##");
      var groups = [], info = [], rules = [];

      (parts[0] || "").split("\n").forEach(function(l){
        var m = l.match(/^"name":"(.*)","now":"(.*)"\s*$/);
        if(m) groups.push({ name: m[1], now: m[2] });
      });
      (parts[1] || "").split("\n").forEach(function(l){
        var m = l.match(/"(套餐到期|剩余流量|距离下次重置剩余)[：:]\s*([^"]*)"/);
        if(m) info.push({ k: m[1], v: (m[2] || "").trim() });
      });
      (parts[2] || "").split("\n").forEach(function(l){
        var m = l.match(/^\s*(\d+)\s+"proxy":"(.*)"\s*$/);
        if(m) rules.push({ n: +m[1], name: m[2] });
      });

      if(r.code !== 0 || (!groups.length && !rules.length && !info.length)){
        S.ok=false; S.err="读不到代理状态，请检查服务和接口";
        render();
        finish();
        return;
      }
      S.ok = true; S.err = "";
      S.main = rules.length ? rules[0].name : "";
      var g = null;
      groups.forEach(function(x){ if(x.name === S.main) g = x; });
      S.node = g ? g.now : "";
      var rm = S.node.match(/(\d+(?:\.\d+)?)\s*倍/);
      S.ratio = rm ? rm[1] : "";

      S.expire = ""; S.flow = ""; S.reset = "";
      info.forEach(function(x){
        if(x.k === "套餐到期") S.expire = x.v;
        else if(x.k === "剩余流量") S.flow = x.v;
        else if(x.k === "距离下次重置剩余") S.reset = x.v;
      });

      /* 域名：机场爱把它写成「🌐 官网:xxx」，没有就从订阅组名里兜 */
      var dom = "";
      groups.forEach(function(x){
        var m = x.name.match(/官网[:：]\s*([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if(m) dom = m[1];
      });
      if(dom){
        S.domain = dom;
        try{ localStorage.setItem(KEY_LAST, dom); }catch(e){}
      }else{
        try{ S.domain = localStorage.getItem(KEY_LAST) || ""; }catch(e){ S.domain = ""; }
      }
      render();
      finish();
    });
  }

  /* ---------------- 体检 ---------------- */
  var health = { busy: false, rows: [] };

  function check(){
    if(health.busy) return;
    health.busy = true; health.rows = [];
    render();
    var cmd = "P=$(curl -s --max-time 3 " + CLASH + "/configs | grep -o '\"mixed-port\":[0-9]*' | cut -d: -f2); "
            + "[ -z \"$P\" ] && P=7890; "
            + "for u in https://www.google.com/generate_204 https://www.youtube.com https://chatgpt.com; do "
            + "printf '%s ' \"$u\"; "
            + "curl -x http://127.0.0.1:$P -s -o /dev/null -w '%{http_code} %{time_total}' --max-time 12 \"$u\"; echo; "
            + "done";
    XB.sh(cmd, function(r){
      health.busy = false;
      health.rows = (r.out || "").split("\n").map(function(l){
        var m = l.trim().match(/^(\S+)\s+(\d{3})\s+([\d.]+)$/);
        if(!m) return null;
        var name = /google/.test(m[1]) ? "Google" : /youtube/.test(m[1]) ? "YouTube" : "ChatGPT";
        return { name: name, code: m[2], sec: parseFloat(m[3]) };
      }).filter(Boolean);
      if(!health.rows.length) health.rows = [{ name: "没测出来", code: "000", sec: 0 }];
      render();
    });
  }

  /* ---------------- 渲染 ---------------- */
  var ICON_ON = '<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 3a9 9 0 100 18 9 9 0 000-18zm0 5v4l3 2"/></svg>';

  function mainHtml(){
    if(!S.ok){
      return '<div class="nempty">' + XB.esc(S.err || "没读到 Clash 状态") + '</div>'
           + '<div class="nact"><button onclick="XB.net.refresh()">再试一次</button></div>';
    }
    var bad = parseFloat(S.ratio || "1") > 1;
    var h = '<div class="nrow1">'
      +   '<div class="nm">' + XB.esc(S.main || "主用") 
      +     (S.ratio ? '<span class="tag' + (bad ? ' warn' : '') + '">' + S.ratio + " 倍</span>" : "")
      +   '</div>'
      +   '<div class="nd">' + XB.esc(S.node || "—") + '</div>'
      + '</div>';
    var bits = [];
    if(S.flow) bits.push("剩 " + S.flow.replace(/^剩余流量[：:]\s*/, ""));
    if(S.reset) bits.push(S.reset.replace(/^距离下次重置剩余[：:]\s*/, "").replace(/^\s*/, "") + "后重置");
    if(bits.length) h += '<div class="nmeta">' + XB.esc(bits.join(" · ")) + '</div>';
    if(S.expire) h += '<div class="nmeta">' + XB.esc(S.expire.replace(/^套餐到期[：:]\s*/, "")) + ' 到期</div>';
    if(S.domain) h += '<div class="ndom" onclick="XB.net.copyDomain()">' + XB.esc(S.domain) + '<i>点一下复制</i></div>';

    if(health.rows.length){
      h += '<div class="nhealth">' + health.rows.map(function(x){
        var cls = x.code === "200" || x.code === "204" ? (x.sec > 3 ? "mid" : "good") : "bad";
        return '<span class="' + cls + '">' + XB.esc(x.name) + " " + (x.code === "000" ? "不通" : x.sec.toFixed(1) + "s") + '</span>';
      }).join("") + '</div>';
    }
    h += '<div class="nact">'
      +   '<button class="pri" onclick="XB.net.check()">' + (health.busy ? "测速中…" : "一键体检") + '</button>'
      +   (S.domain ? '<button onclick="XB.net.openSite()">打开官网</button>' : '<button disabled>没记录官网</button>')
      + '</div>';
    return h;
  }

  function listHtml(){
    var arr = loadList();
    var h = "";
    if(arr.length){
      h += arr.map(function(it, i){
        return '<div class="nitem">'
          + '<div class="ni-main" onclick="XB.net.edit(' + i + ')">'
          +   '<div class="ni-nm">' + XB.esc(it.name || "没名字")
          +     '<span class="tag' + (it.role === "self" ? ' self' : '') + '">' + (it.role === "self" ? "自建" : "备用") + '</span></div>'
          +   '<div class="ni-sub">' + XB.esc(it.site || it.ip || "没填地址")
          +     (it.expire ? " · " + XB.esc(it.expire) + " 到期" : "") + '</div>'
          + '</div>'
          + '<button class="ni-go" onclick="event.stopPropagation();XB.net.open'
          +   (it.role === "self" ? 'Self' : 'Item') + '(' + i + ')">打开</button>'
          + '</div>';
      }).join("");
    }else{
      h += '<div class="nempty">还没有备用。趁主用还能上，先记一家以防万一</div>';
    }
    h += '<button class="add" onclick="XB.net.edit(-1)">＋ 记一家</button>';
    return h;
  }

  function render(){
    if(waiting) publishStore();
    var tip = document.getElementById("netTip");
    if(tip) tip.textContent = S.ok ? "已读取" : "状态未知";
    var root = document.getElementById("netBody");
    if(!root) return;
    root.innerHTML = mainHtml() + '<div class="nsep">备用 / 自建</div>' + listHtml();
  }

  /* ---------------- 表单 ---------------- */
  function form(it, idx){
    it = it || {};
    var isSelf = it.role === "self";
    var h = '<div class="nform">'
      + '<div class="fh">' + (idx >= 0 ? "改一下" : "记一家") + '</div>'
      + '<label>名字<input id="nfName" value="' + XB.esc(it.name || "") + '" placeholder="比如 小黑屋 / 自己的 VPS"></label>'
      + '<label>类型<select id="nfRole">'
      +   '<option value="backup"' + (isSelf ? "" : " selected") + '>备用机场</option>'
      +   '<option value="self"' + (isSelf ? " selected" : "") + '>自建服务器</option>'
      + '</select></label>'
      + '<label>官网 / IP<input id="nfSite" value="' + XB.esc(it.site || "") + '" placeholder="https://xxx.com 或 1.2.3.4"></label>'
      + '<label>备用域名<input id="nfAlt" value="' + XB.esc(it.alt || "") + '" placeholder="机场老换域名，多存一个"></label>'
      + '<label>订阅链接<input id="nfSub" value="' + XB.esc(it.sub || "") + '" placeholder="https://.../api/v1/client/subscribe?token=..."></label>'
      + '<label>到期日<input id="nfExp" value="' + XB.esc(it.expire || "") + '" placeholder="2027-01-08"></label>'
      + '<label>备注<input id="nfNote" value="' + XB.esc(it.note || "") + '" placeholder="多少钱、客服在哪、群号"></label>'
      + '<div class="nact">'
      +   '<button class="pri" onclick="XB.net.save(' + idx + ')">存起来</button>'
      +   (idx >= 0 ? '<button onclick="XB.net.del(' + idx + ')">删掉</button>' : '')
      + '</div>'
      + (it.sub ? '<div class="nact"><button onclick="XB.net.copySub(' + idx + ')">复制订阅链接</button></div>' : '')
      + '</div>';
    XB.openSheet(h);
  }

  function val(id){
    var e = document.getElementById(id);
    return e ? e.value.trim() : "";
  }

  /* ---------------- 对外 ---------------- */
  XB.net = {
    mount: function(root, defer){
      if(!root) return;
      root.innerHTML =
        '<div class="card" id="netCard">'
        + '<div class="chead"><h3>梯子</h3><span id="netTip">读 Clash…</span></div>'
        + '<div id="netBody"><div class="nempty">读着呢…</div></div>'
        + '</div>';
      if(!defer) read();
      else {
        XB.$("netTip").textContent="等待连接";
        XB.$("netBody").textContent="命令服务连接后会自动检查";
      }
    },
    refresh: function(){ read(); },
    check: check,
    read: read,

    openSite: function(){
      if(!S.domain){ XB.toast("没记录官网"); return; }
      var u = /^https?:/.test(S.domain) ? S.domain : "https://" + S.domain;
      if(!XB.webUrl(u)){ XB.toast("请核对地址"); return; }
      try{ Native.openUrl(u); }catch(e){ XB.toast("未能打开浏览器"); }
    },
    copyDomain: function(){ copy(S.domain, "域名复制好了"); },

    edit: function(idx){ form(idx >= 0 ? loadList()[idx] : {}, idx); },
    save: function(idx){
      var arr = loadList();
      var it = {
        name: val("nfName"), role: val("nfRole"), site: val("nfSite"),
        alt: val("nfAlt"), sub: val("nfSub"), expire: val("nfExp"), note: val("nfNote")
      };
      if(!it.name){ XB.toast("先给个名字"); return; }
      if(idx >= 0) arr[idx] = it; else arr.push(it);
      if(!saveList(arr)) return;
      XB.closeSheet();
      render();
      XB.toast(idx >= 0 ? "改好了" : "记下了");
    },
    del: function(idx){
      var arr = loadList();
      if(idx < 0 || idx >= arr.length) return;
      arr.splice(idx, 1);
      if(!saveList(arr)) return;
      XB.closeSheet();
      render();
      XB.toast("删了");
    },

    openItem: function(i){
      var it = loadList()[i];
      if(!it) return;
      var u = it.site || it.alt;
      if(!u){ XB.toast("这家没填地址"); return; }
      if(!/^https?:/.test(u)) u = "https://" + u;
      if(!XB.webUrl(u)){ XB.toast("请核对地址"); return; }
      try{ Native.openUrl(u); }catch(e){ XB.toast("未能打开浏览器"); }
    },
    openSelf: function(i){
      var it = loadList()[i];
      if(!it){ return; }
      if(it.site) return XB.net.openItem(i);
      XB.toast("自建只有 IP 的话，用 SSH/客户端连就行");
    },
    copySub: function(i){
      var it = loadList()[i];
      if(!it) return;
      copy(it.sub || "", "订阅链接复制好了");
    }
  };

  /* 首页等页面从这里要梯子状态（流量/到期缓存 5 分钟） */
  if(XB.provider) XB.provider.register("proxy", {
    ttl: 5 * 60 * 1000,
    fetch: function(done){
      read(function(){
        if(S.ok) done(null, snapshot());
        else done(S.err || "没读到 Clash");
      });
    }
  });

  /* 连上服务之后补读一次（第一次可能 Termux 还没起来） */
  XB.onConnect(function(on){ if(on && XB.activeTab==="stat" && !document.hidden) read(); });

})();
