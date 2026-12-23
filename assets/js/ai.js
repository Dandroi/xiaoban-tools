/* ai.js —— AI 站：看余额 + 一键跳充值。
 * 站点数据只在这里存；余额由本机命令服务查询。不要把站点配置、请求或响应写入日志。
 */
(function(){

  var SKEY = "xb_sites_v1";
  var SITES = loadSites();

  function defaultSites(){
    return [
      { sid: "deepseek", name: "DeepSeek", kind: "deepseek", key: "", c: "#4d6bfe",
        site: "https://platform.deepseek.com", pay: "https://platform.deepseek.com/top_up" },
      { sid: "minimax", name: "MiniMax", kind: "minimax", key: "", c: "#e0453c",
        site: "https://platform.minimaxi.com", pay: "https://platform.minimaxi.com" },
      { sid: "siliconflow", name: "硅基流动", kind: "none", key: "", c: "#6b5cff",
        site: "https://cloud.siliconflow.cn", pay: "https://cloud.siliconflow.cn" },
      { sid: "volcengine", name: "火山引擎", kind: "none", key: "", c: "#1664ff",
        site: "https://console.volcengine.com/ark", pay: "https://console.volcengine.com/ark" }
    ];
  }

  function loadSites(){
    try{
      var v = JSON.parse(localStorage.getItem(SKEY));
      if(Array.isArray(v)) return v.filter(function(x){return x && typeof x.name==="string";}).map(function(x){
        delete x._bal; delete x._err; delete x._st;
        return x;
      });
    }catch(e){}
    return defaultSites();
  }
  function saveSites(){
    try{
      localStorage.setItem(SKEY, JSON.stringify(SITES,function(k,v){return k[0]==="_"?undefined:v;}));
      return true;
    }catch(e){ XB.toast("站点未能保存，请检查存储空间"); return false; }
  }

  function guessKind(s){
    var n = (s.name || "").toLowerCase(), u = (s.site || "").toLowerCase();
    if(n.indexOf("deepseek") >= 0 || u.indexOf("deepseek") >= 0) return "deepseek";
    if(n.indexOf("minimax") >= 0 || u.indexOf("minimax") >= 0) return "minimax";
    return "none";
  }

  function safeKey(k){ return String(k || "").replace(/['"`$\\\s]/g, ""); }

  function cmdFor(s){
    var k = safeKey(s.key);
    if(!k) return "";
    if(s.kind === "deepseek")
      return "curl -s -m 12 -H 'Authorization: Bearer " + k + "' https://api.deepseek.com/user/balance";
    if(s.kind === "minimax")
      return /^sk-api-/.test(k)
        ? "curl -s -m 12 -H 'Authorization: Bearer " + k + "' https://api.minimaxi.com/account/query_balance"
        : "curl -s -m 12 -H 'Authorization: Bearer " + k + "' https://api.minimaxi.com/v1/token_plan/remains";
    if(s.kind === "custom" && XB.webUrl(s.url) && /^https:/i.test(s.url))
      return "curl -s -m 12 '" + s.url.replace(/\{key\}/g, k) + "'";
    return "";
  }

  function explainFail(j, raw){
    var msg = "";
    if(j && typeof j === "object"){
      if(j.error){
        var e = j.error;
        msg = (typeof e === "string") ? e : (e.message || e.msg || e.code || "");
      }
      if(!msg && j.base_resp) msg = j.base_resp.status_msg || j.base_resp.statusMsg || ("错误码 " + j.base_resp.status_code);
      if(!msg) msg = j.message || j.msg || "";
      var s = String(msg || "");
      if(/authenticat|invalid.*(key|token)|api[ _-]?key|unauthor|token.*(invalid|expired)|401/i.test(s))
        return "key 不对或失效";
      if(/quota|insufficient|balance/i.test(s)) return "额度/余额有问题";
      if(s) return "站点返回错误";
    }
    var t = String(raw || "");
    if(/401/.test(t)) return "key 不对或失效";
    return "返回没余额字段";
  }

  function parseBal(kind, j){
    if(!j || typeof j !== "object") return null;
    if(kind === "deepseek"){
      var b = (j.balance_infos || [])[0] || {};
      if(b.total_balance != null)
        return { val: b.total_balance, cur: (b.currency === "USD" ? "$" : "¥") };
    }
    if(kind === "minimax"){
      var mr = (j.model_remains || [])[0];
      if(mr){
        var p = mr.current_interval_remaining_percent;
        var w = mr.current_weekly_remaining_percent;
        return { val: (p != null ? p : "?") + "%", cur: "",
                 sub: "5 小时窗口剩 " + (p != null ? p : "?") + "% · 本周剩 " + (w != null ? w : "?") + "%" };
      }
      if(j.available_amount != null) return { val: j.available_amount, cur: "¥" };
    }
    var hit = null;
    (function walk(o){
      if(hit || !o || typeof o !== "object") return;
      for(var k in o){
        if(hit) return;
        var v = o[k];
        if(v && typeof v === "object"){ walk(v); continue; }
        if((typeof v === "string" || typeof v === "number") &&
           /^(available_amount|cash_balance|total_balance|balance|amount|remaining)$/i.test(k)){
          hit = { val: v, cur: /usd|\$/i.test(String(o.currency || "")) ? "$" : "¥" };
          return;
        }
      }
    })(j);
    return hit;
  }

  /* 把能查到的余额汇总成一句写进状态总线，首页和 Hub 直接读 */
  function publishAi(){
    if(!XB.store) return;
    var parts = SITES.filter(function(s){ return s._bal && s._bal.val != null; });
    var text = parts.length
      ? parts.map(function(s){ return (s._bal.cur || "") + s._bal.val; }).join(" · ")
      : "还没查到余额";
    var stale=SITES.some(function(s){return !!s._err;});
    XB.store.set("ai", {status:stale ? (parts.length?"stale":"error") : "ok",
      data:{text:text,n:parts.length},error:stale?"部分查询失败":"",updatedAt:Date.now()});
  }

  var pressT = null, pressMoved = false, pressFired = false;

  var HTML =
      '<div class="aihead">'
    +   '<h3>AI 站余额</h3>'
    +   '<button onclick="AI.refresh(true)">⟳ 刷新</button>'
    + '</div>'
    + '<div class="aitotal" id="aiTotal">还没查到余额</div>'
    + '<div class="sitelist" id="sites"></div>'
    + '<button class="add" onclick="AI.edit(-1)">＋ 添加站点</button>'
    + '<div class="card" style="margin-top:14px">'
    +   '<div class="chead"><h3>哪家能自动查</h3><span>其他只能跳</span></div>'
    +   '<div class="hint">已内置 DeepSeek 和 MiniMax 余额查询。其他站点可打开网页查看。点「充值」直接开浏览器进充值页。长按卡片可以改 key、换地址或者删掉。</div>'
    + '</div>';

  var AI = window.AI = {

    mount: function(root){
      root.innerHTML = HTML;
      AI.render();
    },

    show: function(){ AI.refresh(false); },

    render: function(){
      var box = XB.$("sites");
      if(!box) return;
      var sum = XB.$("aiTotal");
      if(sum){
        var parts = SITES.filter(function(s){ return s._bal && s._bal.val != null; }).map(function(s){
          var v = s._bal.val;
          return (s._bal.cur || "") + v;
        });
        sum.innerHTML = parts.length ? '<span>能查的：</span>' + XB.esc(parts.join(" · ")) : '<span>还没查到余额</span>';
      }
      if(!SITES.length){
        box.innerHTML = '<div class="hint">还没加站，点下面加一个。</div>';
        return;
      }
      box.innerHTML = SITES.map(function(s, i){
        var bal;
        if(s._st === "loading") bal = '<div class="bal na">查询中…</div>';
        else if(s._bal) bal = '<div class="bal">' + XB.esc(s._bal.cur || "") + XB.esc(s._bal.val) + '</div>';
        else if(s._err) bal = '<div class="bal na">' + XB.esc(s._err) + '</div>';
        else bal = '<div class="bal na">—</div>';

        var sub;
        if(s.kind === "none") sub = "点充值打开网页查看余额";
        else if(!s.key) sub = "还没填 key，填了才能自动查";
        else if(s._bal && s._err) sub="上次结果 · "+s._err;
        else if(s._bal && s._bal.sub) sub = s._bal.sub;
        else if(s._bal) sub = "刚查的";
        else sub = "点右上刷新";

        return '<div class="site' + (s._st === "loading" ? " busy" : "") + '"'
             + ' ontouchstart="AI.pressStart(' + i + ')" ontouchend="AI.pressEnd()" ontouchmove="AI.pressCancel()" ontouchcancel="AI.pressCancel()"'
             + ' onclick="AI.tap(' + i + ')">'
             + '<div class="hd"><div class="av" style="background:' + XB.esc(/^#[0-9a-f]{3,8}$/i.test(s.c) ? s.c : "#666") + '">'
             + XB.esc((s.name || "?").slice(0, 1).toUpperCase()) + '</div>'
             + '<div class="nm">' + XB.esc(s.name) + '</div>'
             + '<div class="tag">' + (s.kind === "none" ? "只能跳" : "自动查") + '</div></div>'
             + bal + '<div class="sub">' + XB.esc(sub) + '</div>'
             + '<div class="act">'
             +   '<button class="pri" onclick="event.stopPropagation();AI.openPay(' + i + ')">充值</button>'
             +   '<button onclick="event.stopPropagation();AI.openSite(' + i + ')">官网</button>'
             + '</div></div>';
      }).join("");
    },

    pressStart: function(i){
      pressMoved = false;
      pressFired = false;
      clearTimeout(pressT);
      pressT = setTimeout(function(){ pressT = null; pressFired = true; AI.edit(i); }, 620);
    },
    pressCancel: function(){ pressMoved = true; clearTimeout(pressT); pressT = null; },
    pressEnd: function(){ clearTimeout(pressT); pressT = null; },

    tap: function(i){
      if(pressFired){ pressFired = false; return; }
      if(pressMoved){ pressMoved = false; return; }
      AI.pressEnd();
      AI.openPay(i);
    },

    openUrl: function(u){
      if(!XB.webUrl(u)){ XB.toast("请使用完整的网页地址"); return; }
      try{ Native.openUrl(u); }catch(e){ XB.toast("无法打开外部浏览器"); }
    },
    openPay: function(i){ if(SITES[i]) AI.openUrl(SITES[i].pay || SITES[i].site); },
    openSite: function(i){ if(SITES[i]) AI.openUrl(SITES[i].site || SITES[i].pay); },

    refresh: function(userTap, cb){
      var jobs=SITES.filter(function(s){return !!cmdFor(s);}), left=jobs.length;
      var round=++balanceRound;
      function finish(){
        if(round===balanceRound){ AI.render(); publishAi(); }
        if(cb) cb(round!==balanceRound);
      }
      if(!left){
        if(userTap) XB.toast("还没有可查询的站点");
        finish();
        return;
      }
      jobs.forEach(function(s){s._st="loading";});
      AI.render();
      jobs.forEach(function(s){
        XB.sh(cmdFor(s),function(r){
          if(round===balanceRound){
            var txt=String(r.out||"").trim(),j=null,bal=null;
            if(r.code===0 && txt){
              try{j=JSON.parse(txt);bal=parseBal(s.kind,j);}catch(e){}
            }
            s._st="done";
            if(bal && bal.val!=null){ s._bal=bal; s._err=""; }
            else s._err=r.code===0 ? explainFail(j,txt) : "暂时查不到";
          }
          if(--left===0) finish();
        });
      });
    },

    mergeCfg: function(list){
      if(!Array.isArray(list) || !list.length) return false;
      var changed = false;
      list.forEach(function(c){
        var hit = null;
        for(var i = 0; i < SITES.length; i++){ if(c.sid ? SITES[i].sid===c.sid : SITES[i].name===c.name) hit=SITES[i]; }
        if(!hit){
          var entry={};
          ["sid","name","key","pay","site","kind","c","url"].forEach(function(f){if(c[f]) entry[f]=c[f];});
          SITES.push(entry); changed=true; return;
        }
        ["key", "pay", "site", "kind", "c"].forEach(function(f){
          if(!hit[f] && c[f]){ hit[f] = c[f]; changed = true; }
        });
      });
      if(changed){ saveSites(); AI.render(); }
      return changed;
    },

    /* ---------- 添加 / 编辑 ---------- */
    edit: function(i){
      var s = i >= 0 ? SITES[i] : { name: "", kind: "none", key: "", site: "", pay: "" };
      XB.openSheet(
          '<h2>' + (i >= 0 ? "编辑站点" : "添加站点") + '</h2>'
        + '<input class="search" id="fName" placeholder="站名，比如 某某中转" value="' + XB.esc(s.name) + '">'
        + '<input class="search" id="fSite" placeholder="官网地址 https://..." value="' + XB.esc(s.site) + '">'
        + '<input class="search" id="fPay" placeholder="充值页地址（可空，默认用官网）" value="' + XB.esc(s.pay) + '">'
        + '<input class="search" id="fKey" type="password" autocomplete="off" placeholder="API key（想自动查余额才填）" value="' + XB.esc(s.key) + '">'
        + '<div class="hint" style="margin:8px 2px 12px">DeepSeek、MiniMax 填了 key 会自动刷余额；别的站多半没开放查询接口，填了也只当一键跳转用。</div>'
        + '<button class="add" onclick="AI.save(' + i + ')">保存</button>'
        + (i >= 0 ? '<button class="add" style="margin-top:8px;color:var(--bad)" onclick="AI.del(' + i + ')">删掉这个站</button>' : '')
      );
    },

    save: function(i){
      var name = ((XB.$("fName") || {}).value || "").trim();
      if(!name){ XB.toast("给个名字吧"); return; }
      var o = {
        name: name,
        site: ((XB.$("fSite") || {}).value || "").trim(),
        pay: ((XB.$("fPay") || {}).value || "").trim(),
        key: ((XB.$("fKey") || {}).value || "").trim()
      };
      o.kind = guessKind(o);
      if(i >= 0){
        var old = SITES[i];
        o.sid = old.sid || ("u" + Date.now());
        o.c = old.c || "#5b6472";
        if(old.kind==="custom" && old.url){ o.kind="custom"; o.url=old.url; }
        SITES[i] = o;
      }else{
        o.sid = "u" + Date.now();
        o.c = "#5b6472";
        SITES.push(o);
      }
      if(!saveSites()){
        if(i>=0) SITES[i]=old; else SITES.pop();
        return;
      }
      XB.closeSheet();
      AI.render();
      AI.refresh(false);
    },

    del: function(i){
      if(i<0 || i>=SITES.length) return;
      var old=SITES.splice(i,1)[0];
      if(!saveSites()){ SITES.splice(i,0,old); return; }
      publishAi();
      XB.closeSheet();
      AI.render();
      XB.toast("删了");
    }
  };

  var balanceRound=0;
  XB.onConfig(function(cfg){
    if(AI.mergeCfg(cfg.sites)){
      XB.store.set("ai",{status:"idle",updatedAt:0});
      if(XB.online && !document.hidden && (XB.activeTab==="ai" || XB.activeTab==="home")) AI.refresh(false);
    }
  });
  /* 首页等页面可以从这里主动要余额（缓存 20 分钟） */
  if(XB.provider) XB.provider.register("ai", {
    ttl: 20 * 60 * 1000,
    fetch: function(done){
      AI.refresh(false, function(){
        var result=XB.store.get("ai");
        done(result.error || null,result.data);
      });
    }
  });

  XB.tab({
    id: "ai",
    label: "AI",
    icon: '<svg viewBox="0 0 24 24"><path d="M12 3.4l1.8 4.8 4.8 1.8-4.8 1.8-1.8 4.8-1.8-4.8L5.4 10l4.8-1.8z"/><path d="M18.6 15.6l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z"/></svg>',
    mount: AI.mount,
    show: AI.show
  });
})();
