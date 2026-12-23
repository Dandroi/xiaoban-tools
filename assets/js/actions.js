/* 内置动作只接收名字。旧版自定义按钮仍可用，需要先看到实际内容。 */
(function(){
  var builtins = {
    "playPause": "cmd media_session dispatch play-pause",
    "next": "cmd media_session dispatch next",
    "screen10m": "settings put system screen_off_timeout 600000",
    "screen30s": "settings put system screen_off_timeout 30000",
    "screenshot": "screencap -p /sdcard/DCIM/Screenshots/xb_$(date +%H%M%S).png",
    "volume80": "cmd media_session volume --stream 3 --set 120"
  };
  function volume80(end){
    function read(cb){
      XB.sh("cmd media_session volume --stream 3 --get",function(r){
        var m=r.code===0 && r.out.match(/volume is\s+(\d+)\s+in range\s*\[(\d+)\s*\.\.\s*(\d+)\]/i);
        if(!m || +m[3]<=+m[2]) return cb(null);
        cb({value:+m[1],target:Math.round(+m[2]+(+m[3]-m[2])*0.8)});
      });
    }
    read(function(v){
      if(!v) return end("无法确认设备音量范围，未调整");
      XB.sh("cmd media_session volume --stream 3 --set "+v.target,function(r){
        if(r.code!==0) return end("音量调整未确认");
        read(function(actual){end(actual && actual.value===v.target ? "媒体音量约 80%" : "设备限制或音量未确认");});
      },true);
    });
  }
  XB.actions = {
    execute: function(i){
      var b=(XB.cfg().buttons||[])[i];
      if(!b) return;
      if(XB.configBusy){ XB.toast("请等配置同步完成"); return; }
      var key=b.action;
      if(!key) key=Object.keys(builtins).filter(function(k){return builtins[k]===b.cmd;})[0];
      if(key && !Object.prototype.hasOwnProperty.call(builtins,key)){ XB.toast("不支持这个动作"); return; }
      var cmd=key ? builtins[key] : b.cmd;
      if(typeof cmd!=="string" || !cmd.trim()){ XB.toast("按钮缺少动作"); return; }
      if(!key && !confirm("这是自定义命令。确认由自己配置且内容正确后再运行。\n\n"+cmd)) return;
      if(key && b.confirm && !confirm("确定执行“"+b.title+"”？")) return;
      XB.writeAction(function(end){
        XB.toast("执行中…",4000);
        if(key==="volume80") return volume80(end);
        if(key==="screenshot") cmd=cmd.replace("%H%M%S","%Y%m%d_%H%M%S");
        XB.sh(cmd,function(r){
          if(r.code!==0) return end("执行未确认，请检查当前状态");
          if(key==="screen10m" || key==="screen30s"){
            XB.sh("settings get system screen_off_timeout",function(v){
              var ok=v.code===0 && v.out.trim()===(key==="screen10m"?"600000":"30000");
              end(ok ? (b.ok || "已核对熄屏时间") : "熄屏时间未确认");
            });
          }else end(key ? b.ok || "已执行" : "命令已返回，请核对效果");
          if(!key && window.Scene) Scene.refreshState();
        },true);
      });
    }
  };
})();
