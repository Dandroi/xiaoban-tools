/* 只有可见页面启动轮询。守护的后台检查独立运行。 */
(function(){
  var timer=null;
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
      XB.nav.suspend();
    }else{
      start();
      XB.nav.resume();
    }
  });
})();
