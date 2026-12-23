/* actions.js —— 远程配置下发的快捷按钮，统一执行入口。
 * 场景页和首页都调 XB.actions.execute(i)，命令只在这里拼一次。
 */
(function(){
  XB.actions = {
    execute: function(i){
      var b = (XB.cfg().buttons || [])[i];
      if(!b) return;
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      if(b.confirm && !confirm("确定执行：" + b.title + "？")) return;
      XB.toast("执行：" + b.title + "…", 4000);
      XB.sh(b.cmd, function(r){
        var msg = b.ok || "完成了";
        if(r.code !== 0) msg = "出错了：" + (r.err || r.out || "exit " + r.code);
        XB.toast(msg);
      });
    }
  };
})();
