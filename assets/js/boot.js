/* boot.js —— 启动顺序：起导航 → 拉配置 → 探连接 → 定时复查。
 * 页面只要在自己的 js 里调 XB.page()/XB.tab() 注册，放哪由 nav.js 的导航配置决定。
 */
XB.nav.start();
XB.loadConfig();
XB.check();

setInterval(XB.check, 20000);

document.addEventListener("visibilitychange", function(){
  if(document.hidden) return;
  XB.check();
  /* 回到前台顺手检查一次远程配置（最快 60 秒一次） */
  if(XB.refreshConfig) XB.refreshConfig(60000);
});
