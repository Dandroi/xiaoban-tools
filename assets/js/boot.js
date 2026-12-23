/* 只有可见页面启动轮询。守护的后台检查独立运行。 */
(function(){
  var timer=null, retry=null, first=true;
  function cancelRetry(){
    if(retry!==null) clearTimeout(retry);
    retry=null;
  }
  // Only the first failed readiness check gets a quick retry. Never replay device actions.
  XB.onConnect(function(online){
    if(online) cancelRetry();
    if(!first) return;
    first=false;
    if(!online && !document.hidden){
      retry=setTimeout(function(){
        retry=null;
        if(!document.hidden && !XB.online) XB.check();
      },3000);
    }
  });
  function start(){
    if(document.hidden || timer!==null) return;
    XB.refreshConfig(60000);
    XB.check();
    timer=setInterval(XB.check,20000);
  }
  XB.checked=false;
  XB.nav.start();
  start();
  document.addEventListener("visibilitychange",function(){
    if(document.hidden){
      if(timer!==null) clearInterval(timer);
      timer=null;
      cancelRetry();
      XB.nav.suspend();
    }else{
      start();
      XB.nav.resume();
    }
  });
})();
