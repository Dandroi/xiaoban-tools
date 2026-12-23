/* ch.js —— 渠道聚合：GPT 续费 / 代充渠道一页收好，点一下直接跳官网。
 * 数据只存在这里（localStorage xb_ch_v1），不依赖别的模块，只用 XB 的通用接口。
 */
(function(){

  var SKEY = "xb_ch_v1";
  var LIST = loadList();

  function defaults(){
    return [
      { cid: "getplus", name: "GetPlus AI", url: "https://www.getplus.ai", price: "¥148/月", tag: "推荐", c: "#3b6df6",
        note: "香港公司 · 支付宝 · 只给邮箱+卡密，不用密码 · 30 天质保，失败全退" },
      { cid: "xiaoyang", name: "小羊Plus", url: "https://xiaoyangplus.com", price: "看结算页", tag: "推荐", c: "#0aa06e",
        note: "Account ID 免密直充 · 支付宝/微信 · 失败全额退 · 可开票" },
      { cid: "agpt", name: "AGPT Pro", url: "https://agpt.pro", price: "¥150/月", tag: "", c: "#8b5cf6",
        note: "支付宝/微信 · 无需密码 · 失败全额退 · 可开票" },
      { cid: "tangguo", name: "tangguo.app", url: "https://tangguo.app", price: "¥120/月", tag: "低价要问清", c: "#e08a2e",
        note: "V2EX 帖子里报的价，比市场低一截，先问清楚怎么充再下单" },
      { cid: "official", name: "ChatGPT 官网", url: "https://chatgpt.com", price: "$20/月", tag: "原价", c: "#10a37f",
        note: "有海外卡或海外亲友代付走这个最稳，国内卡过不了别硬试" },
      { cid: "wildai", name: "WildAI（原 WildCard）", url: "https://bewildcard.com", price: "已暂停", tag: "停", c: "#5b6472",
        note: "WildCard 改名后的站，官网写着订阅服务已暂停，先别指望它" }
    ];
  }

  function loadList(){
    try{
      var v = JSON.parse(localStorage.getItem(SKEY));
      if(Array.isArray(v)) return v.filter(function(x){return x && typeof x.name==="string";});
    }catch(e){}
    return defaults();
  }
  function saveList(){
    try{ localStorage.setItem(SKEY, JSON.stringify(LIST)); return true; }
    catch(e){ XB.toast("渠道保存失败，请检查存储空间"); return false; }
  }

  var pressT = null, pressMoved = false, pressFired = false;

  var HTML =
      '<div class="aihead">'
    +   '<h3>GPT 续费渠道</h3>'
    +   '<button onclick="CH.edit(-1)">＋ 添加</button>'
    + '</div>'
    + '<div class="hint" style="margin:0 2px 12px">点卡片开官网去下单，长按卡片能改备注或删掉。挑的时候记住：要密码、验证码或者一段登录信息的别用，只充自己账号的才买。</div>'
    + '<div class="sitelist" id="chList"></div>';

  var CH = window.CH = {

    mount: function(root){
      root.innerHTML = HTML;
      CH.render();
    },

    render: function(){
      var box = XB.$("chList");
      if(!box) return;
      if(!LIST.length){
        box.innerHTML = '<div class="hint">还没有渠道，点上面加一个。</div>';
        return;
      }
      box.innerHTML = LIST.map(function(s, i){
        return '<div class="site"'
             + ' ontouchstart="CH.pressStart(' + i + ')" ontouchend="CH.pressEnd()" ontouchmove="CH.pressCancel()" ontouchcancel="CH.pressCancel()"'
             + ' onclick="CH.tap(' + i + ')">'
             + '<div class="hd"><div class="av" style="background:' + XB.esc(/^#[0-9a-f]{3,8}$/i.test(s.c) ? s.c : "#5b6472") + '">'
             + XB.esc((s.name || "?").slice(0, 1).toUpperCase()) + '</div>'
             + '<div class="nm">' + XB.esc(s.name) + '</div>'
             + (s.tag ? '<div class="tag">' + XB.esc(s.tag) + '</div>' : '')
             + '</div>'
             + '<div class="bal">' + XB.esc(s.price || "") + '</div>'
             + '<div class="sub">' + XB.esc(s.note || " ") + '</div>'
             + '<div class="act">'
             +   '<button class="pri" onclick="event.stopPropagation();CH.open(' + i + ')">打开官网</button>'
             + '</div></div>';
      }).join("");
    },

    pressStart: function(i){
      pressMoved = false;
      pressFired = false;
      clearTimeout(pressT);
      pressT = setTimeout(function(){ pressT = null; pressFired = true; CH.edit(i); }, 620);
    },
    pressCancel: function(){ pressMoved = true; clearTimeout(pressT); pressT = null; },
    pressEnd: function(){ clearTimeout(pressT); pressT = null; },

    tap: function(i){
      if(pressFired){ pressFired = false; return; }
      if(pressMoved){ pressMoved = false; return; }
      CH.pressEnd();
      CH.open(i);
    },

    open: function(i){
      var s = LIST[i];
      if(!s) return;
      if(!s.url){ XB.toast("这个渠道没填地址"); return; }
      if(XB.webUrl && !XB.webUrl(s.url)){ XB.toast("请填写完整的网页地址"); return; }
      try{ Native.openUrl(s.url); }catch(e){ XB.toast("未能打开浏览器"); }
    },

    /* ---------- 添加 / 编辑 ---------- */
    edit: function(i){
      var s = i >= 0 ? LIST[i] : { name: "", url: "", price: "", tag: "", note: "" };
      XB.openSheet(
          '<h2>' + (i >= 0 ? "编辑渠道" : "添加渠道") + '</h2>'
        + '<input class="search" id="cName" placeholder="名字，比如 某某代充" value="' + XB.esc(s.name) + '">'
        + '<input class="search" id="cUrl" placeholder="官网地址 https://..." value="' + XB.esc(s.url) + '">'
        + '<input class="search" id="cPrice" placeholder="价格，比如 ¥148/月" value="' + XB.esc(s.price) + '">'
        + '<input class="search" id="cTag" placeholder="标签，比如 推荐 / 低价（可空）" value="' + XB.esc(s.tag) + '">'
        + '<input class="search" id="cNote" placeholder="备注：付款方式、要不要密码、有没有质保" value="' + XB.esc(s.note) + '">'
        + '<button class="add" onclick="CH.save(' + i + ')">保存</button>'
        + (i >= 0 ? '<button class="add" style="margin-top:8px;color:var(--bad)" onclick="CH.del(' + i + ')">删掉这个渠道</button>' : '')
      );
    },

    save: function(i){
      var name = ((XB.$("cName") || {}).value || "").trim();
      if(!name){ XB.toast("给个名字吧"); return; }
      var o = {
        name: name,
        url: ((XB.$("cUrl") || {}).value || "").trim(),
        price: ((XB.$("cPrice") || {}).value || "").trim(),
        tag: ((XB.$("cTag") || {}).value || "").trim(),
        note: ((XB.$("cNote") || {}).value || "").trim()
      };
      if(i >= 0){
        var old = LIST[i];
        o.cid = old.cid || ("u" + Date.now());
        o.c = old.c || "#5b6472";
        LIST[i] = o;
      }else{
        o.cid = "u" + Date.now();
        o.c = "#5b6472";
        LIST.push(o);
      }
      if(!saveList()){
        if(i>=0) LIST[i]=old; else LIST.pop();
        return;
      }
      XB.closeSheet();
      CH.render();
    },

    del: function(i){
      if(i<0 || i>=LIST.length) return;
      var old=LIST.splice(i,1)[0];
      if(!saveList()){ LIST.splice(i,0,old); return; }
      XB.closeSheet();
      CH.render();
      XB.toast("删了");
    }
  };

  XB.tab({
    id: "ch",
    label: "渠道",
    icon: '<svg viewBox="0 0 24 24"><path d="M4 7.5h16M4 12h16M4 16.5h10"/><circle cx="18" cy="16.5" r="2.2"/></svg>',
    mount: CH.mount
  });
})();
