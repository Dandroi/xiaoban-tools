/* 本机连接诊断。离线也能用，只有 /run 的回读能把状态改为已连接。 */
(function(){
  var messages={
    ready:"9999 已执行检查命令",
    auth:"9999 拒绝授权，请核对命令服务的访问配置",
    refused:"连不上 9999，请确认命令服务是否启动",
    command:"9999 有回应，但检查命令没通过，请检查执行代理",
    timeout:"9999 命令和 HTTP 检查都超时，可能受后台限制",
    busy:"检查排队超时，稍后重试",
    writing:"9999 超时，设备操作结束前暂停唤醒",
    reconnecting:"已请求唤醒 Termux，等待命令验证",
    unconfirmed:"唤醒后 9999 仍超时，请核对 Termux 设置和命令服务",
    cooldown:"9999 超时，暂缓重复唤醒",
    blocked:"未能唤醒，请检查 Termux 版本和后台限制",
    stopped:"Termux 已停止，请手动打开后再试",
    permission:"唤醒权限已撤销，仍可手动重试"
  };
  var retry=null, retried=false, outage=false, previous="", peers="", comparing=false;
  var sentAt="", restored="";

  function summary(){
    if(!XB.checked) return "正在检查命令服务";
    var reason=XB.linkReason;
    return Object.prototype.hasOwnProperty.call(messages,reason) ? messages[reason] : "无法确认命令服务状态";
  }
  function clearRetry(){
    if(retry!==null) clearTimeout(retry);
    retry=null;
  }
  function result(){
    clearRetry();
    if(XB.online){
      if(outage){
        if(sentAt) restored="已请求唤醒 "+sentAt+" · 命令恢复 "+stamp();
        sentAt="";
        if(XB.configBusy) XB.configRetry=true;
        else if(XB.configFailed) XB.refreshConfig(0);
      }
      retried=outage=false;
    }else{
      if(!outage) restored="";
      outage=true;
      var wake=XB.linkReason==="reconnecting";
      if(wake) sentAt=stamp();
      previous=stamp()+" · "+(wake?messages.timeout:summary());
      if((wake || !retried) && XB.linkReason!=="auth" && XB.linkReason!=="stopped"){
        retried=true;
        retry=setTimeout(function(){
          retry=null;
          if(!document.hidden && !XB.online) XB.check();
        },wake?1500:3000);
      }
    }
    render();
  }
  function stamp(){ return new Date().toTimeString().slice(0,8); }
  function peer(code){
    if(code==="timeout") return "超时";
    if(code==="refused") return "连接失败";
    return /^[1-5]\d\d$/.test(code) ? "HTTP "+code : "未知";
  }
  function compare(){
    if(comparing || document.hidden) return;
    comparing=true;
    render();
    XB.info("peers",function(raw){
      var data={};
      try{ data=JSON.parse(raw)||{}; }catch(e){}
      peers=stamp()+" · 7912 "+peer(data.agent)+" · 8420 "+peer(data.images);
      comparing=false;
      render();
    });
  }
  function render(){
    var box=XB.$("linkBox");
    if(!box) return;
    var mode="off";
    try{ mode=Native.reconnectState(); }catch(e){}
    var enabled=mode==="on" || mode==="revoked";
    var state=mode==="on"?"已开启":mode==="revoked"?"缺少权限":mode==="off_granted"?"已关 · 仍有授权":"已关闭";
    box.innerHTML='<div class="chead"><h2>连接诊断</h2><button onclick="XB.closeSheet()">完成</button></div>'
      +'<section><b>' + XB.esc(XB.checking?"正在检查 9999":summary()) + '</b>'
      +(XB.online && previous ? '<p>上次断联 '+XB.esc(previous)+'</p>':'')
      +(restored ? '<p>'+XB.esc(restored)+'</p>':'')
      +'<div class="svcact"><button onclick="XB.link.retry()">重新连接</button>'
      +'<button onclick="XB.link.compare()">'+(comparing?"检查中…":"对照检查")+'</button></div>'
      +'<p>'+XB.esc(peers||"对照检查会绕过 9999，直接查看执行代理 7912 和表情图 8420 能否响应。")+'</p></section>'
      +'<section><b>切到别的应用就掉线？</b>'
      +'<p>先检查 Termux 的后台省电策略，若有「无限制」可选，优先试这一项。再检查系统的后台自启动设置。</p>'
      +'<div class="svcact"><button onclick="XB.link.details(false)">Termux 设置</button>'
      +'<button onclick="Stat.openTermux()">手动打开 Termux</button></div></section>'
      +'<section><b>自动唤醒 · '+state+'</b>'
      +'<p>仅在小斑工具位于前台、两项检查都超时时尝试一次。只发送空操作，不打开终端窗口。需要 Termux 允许外部命令及系统授权。</p>'
      +'<div class="svcact"><button onclick="XB.link.configure()">'+(enabled?"关闭自动唤醒":"设置自动唤醒")+'</button>'
      +'<button onclick="XB.link.details(true)">小斑工具权限</button></div></section>';
  }
  XB.link={
    summary:summary, result:result, compare:compare,
    show:function(){ XB.openSheet('<div id="linkBox"></div>'); render(); },
    retry:function(){ XB.check(true); render(); },
    details:function(self){
      try{ Native.openAppDetails(self); }catch(e){ XB.toast("请在系统设置中查找应用详情"); }
    },
    configure:function(){
      try{ Native.configureReconnect(); }catch(e){ XB.toast("当前版本不支持此功能"); }
    },
    settingsChanged:function(){
      render();
      if(!document.hidden && !XB.online) XB.check();
    },
    // Some quick switches only produce an Activity resume, with no visibilitychange.
    returned:function(){
      render();
      if(!document.hidden && !XB.checking && Date.now()-(XB.lastCheckAt||0)>1000){
        retried=false;
        XB.check();
      }
    },
    suspend:function(){
      clearRetry();
      retried=false;
      XB.cancelCheck();
    },
    tick:function(){ if(retry===null) XB.check(); }
  };
})();
