/* device.js —— 设备状态读写（V1.1a）
 * 只做三件事：一次 shell 读完设备状态 / 写指定值 / 回读验证。
 * 场景引擎通过这里读写系统状态。
 *
 * 硬原则：任何即将被场景修改的字段读不到（空 / null / 不是数字），就报错，不猜默认值。
 * 一次 XB.sh 用带字段名的文本协议读，JS 负责解析。
 */
(function(){

  var READ_CMD =
      "printf 'window_animation=%s\\n' \"$(settings get global window_animation_scale)\"\n"
    + "printf 'transition_animation=%s\\n' \"$(settings get global transition_animation_scale)\"\n"
    + "printf 'animator_duration=%s\\n' \"$(settings get global animator_duration_scale)\"\n"
    + "printf 'screen_brightness=%s\\n' \"$(settings get system screen_brightness)\"\n"
    + "printf 'brightness_mode=%s\\n' \"$(settings get system screen_brightness_mode)\"\n"
    + "printf 'zen_mode=%s\\n' \"$(settings get global zen_mode)\"\n"
    + "printf 'current_user=%s\\n' \"$(am get-current-user)\"\n"
    + "echo 'disabled_packages<<'\n"
    + "pm list packages -d --user 0 || exit 1\n"
    + "echo '>>'";

  var NEED = ["window_animation", "transition_animation", "animator_duration",
              "screen_brightness", "brightness_mode", "zen_mode", "current_user"];

  function num(v){
    if(v === undefined || v === null) return NaN;
    var s = String(v).trim();
    if(s === "" || s === "null") return NaN;
    return Number(s);
  }

  function parseState(out){
    var kv = {}, disabled = [], inDis = false, ended = false;
    String(out || "").split("\n").forEach(function(raw){
      var l = raw.trim();
      if(l === "disabled_packages<<" && !inDis && !ended){ inDis = true; return; }
      if(l === ">>" && inDis){ inDis = false; ended = true; return; }
      if(inDis && l){
        if(!/^package:[a-zA-Z0-9_.]+$/.test(l)) throw new Error("应用状态行异常");
        disabled.push(l.slice(8));
        return;
      }
      var i = l.indexOf("=");
      if(i > 0) kv[l.slice(0, i)] = l.slice(i + 1).trim();
    });

    var miss = NEED.filter(function(k){
      return kv[k] === undefined || kv[k] === "" || kv[k] === "null";
    });
    if(miss.length) throw new Error("字段读取失败：" + miss.join(","));
    if(!ended || inDis) throw new Error("禁用应用列表不完整");

    var st = {
      schemaVersion: 1,
      capturedAt: Date.now(),
      userId: num(kv.current_user),
      animation: {
        window: num(kv.window_animation),
        transition: num(kv.transition_animation),
        animator: num(kv.animator_duration)
      },
      brightness: { value: num(kv.screen_brightness), mode: num(kv.brightness_mode) },
      zen: { mode: num(kv.zen_mode) },
      frozen: disabled
    };

    if(!Number.isSafeInteger(st.userId) || st.userId < 0) throw new Error("current_user 异常");
    if(![st.animation.window,st.animation.transition,st.animation.animator].every(function(n){ return Number.isFinite(n) && n >= 0; }))
      throw new Error("动画缩放不是数字");
    if(!Number.isSafeInteger(st.brightness.value) || st.brightness.value < 0 || [0,1].indexOf(st.brightness.mode)<0) throw new Error("亮度字段异常");
    if([0,1,2,3].indexOf(st.zen.mode)<0) throw new Error("zen_mode 异常");
    return st;
  }

  function zenArg(mode){
    var m = Math.round(Number(mode));
    if(m === 0) return "off";
    if(m === 1) return "priority";
    if(m === 2) return "none";
    if(m === 3) return "alarms";
    return null;
  }

  /* patch 只描述要改的字段：
   * { animation:{window,transition,animator}, brightness:{value,mode}, zen:{mode} }
   * 返回 [{name, cmd}]，写入时每步单独查失败（不靠尾巴 echo 判成功）
   */
  function buildPatchSteps(patch){
    var steps = [];
    if(patch.animation){
      var keys = { window: "window_animation_scale", transition: "transition_animation_scale", animator: "animator_duration_scale" };
      for(var k in keys){
        if(patch.animation[k] !== undefined)
          steps.push({ name: "animation." + k, cmd: "settings put global " + keys[k] + " " + Number(patch.animation[k]) });
      }
    }
    if(patch.brightness){
      if(patch.brightness.value !== undefined)
        steps.push({ name: "brightness.value", cmd: "settings put system screen_brightness " + Math.round(Number(patch.brightness.value)) });
      if(patch.brightness.mode !== undefined)
        steps.push({ name: "brightness.mode", cmd: "settings put system screen_brightness_mode " + Math.round(Number(patch.brightness.mode)) });
    }
    if(patch.zen && patch.zen.mode !== undefined){
      var a = zenArg(patch.zen.mode);
      if(!a) throw new Error("未知的 zen_mode：" + patch.zen.mode);
      steps.push({ name: "zen.mode", cmd: "cmd notification set_dnd " + a });
    }
    return steps;
  }

  function buildPatchScript(steps){
    if(!steps.length) return "";
    return steps.map(function(s){
      return s.cmd + " || { echo 'XB_FAIL:" + s.name + "'; exit 1; }";
    }).join("; ") + "; echo XB_OK";
  }

  /* 读若干包的 enabled setting（这是 Android 的包状态数字：
   * 0=DEFAULT 1=ENABLED 2=DISABLED 3=DISABLED_USER 4=DISABLED_UNTIL_USED） */
  function readEnabledCmd(pkgs){
    var line = "";
    pkgs.forEach(function(p){
      line += "printf '%s=%s\\n' " + p + " \"$(dumpsys package " + p + " 2>/dev/null | grep -m1 'User 0:.*enabled=' | sed -n 's/.*enabled=\\([0-9]*\\).*/\\1/p')\"; ";
    });
    return line;
  }

  function parseEnabled(out, pkgs){
    var kv = {};
    String(out || "").split("\n").forEach(function(raw){
      var l = raw.trim(); var i = l.indexOf("=");
      if(i > 0) kv[l.slice(0, i)] = l.slice(i + 1).trim();
    });
    var res = {};
    pkgs.forEach(function(p){
      var v = kv[p];
      res[p] = /^[0-4]$/.test(v) ? Number(v) : null;
    });
    return res;
  }

  function compare(patch, st){
    var bad = [];
    if(patch.animation){
      ["window", "transition", "animator"].forEach(function(k){
        if(patch.animation[k] !== undefined && Math.abs(Number(patch.animation[k]) - st.animation[k]) > 0.001)
          bad.push("animation." + k);
      });
    }
    if(patch.brightness){
      if(patch.brightness.value !== undefined && Math.round(Number(patch.brightness.value)) !== Math.round(st.brightness.value))
        bad.push("brightness.value");
      if(patch.brightness.mode !== undefined && Math.round(Number(patch.brightness.mode)) !== Math.round(st.brightness.mode))
        bad.push("brightness.mode");
    }
    if(patch.zen && patch.zen.mode !== undefined && Math.round(Number(patch.zen.mode)) !== Math.round(st.zen.mode))
      bad.push("zen.mode");
    return bad;
  }

  function mutate(cmd, cb){ XB.sh(cmd,cb,true); }

  XB.device = {

    READ_CMD: READ_CMD,
    parseState: parseState,
    compare: compare,

    /* cb(err, state) */
    readState: function(cb){
      XB.sh(READ_CMD, function(r){
        if(r.code !== 0){ cb("读取命令失败：" + (r.err || ("exit " + r.code))); return; }
        var st;
        try{ st = parseState(r.out); }
        catch(e){ cb(e.message || String(e)); return; }
        cb(null, st);
      });
    },

    /* 写入 patch 里给的字段；cb(err)。每一步失败都会报出是哪一项，不会拿尾巴的 XB_OK 糊弄 */
    applyPatch: function(patch, cb){
      var steps;
      try{ steps = buildPatchSteps(patch); }
      catch(e){ cb(e.message || String(e)); return; }
      if(!steps.length){ cb(null); return; }
      mutate(buildPatchScript(steps), function(r){
        var out = r.out || "";
        if(r.code !== 0 || !/^XB_OK\s*$/m.test(out)){
          var m = out.match(/XB_FAIL:([^\s;]+)/);
          if(!m) return cb("outcome_unknown");
          cb("写入没成功" + (m ? "（" + m[1] + "）" : "") + "：" + (r.err || out || ("exit " + r.code)));
          return;
        }
        cb(null);
      });
    },

    /* 读若干包的 enabled setting；cb(err, {pkg: number|null}) */
    readEnabled: function(pkgs, cb){
      if(!pkgs || !pkgs.length){ cb(null, {}); return; }
      XB.sh(readEnabledCmd(pkgs), function(r){
        if(r.code !== 0){ cb("读 enabled 失败：" + (r.err || ("exit " + r.code))); return; }
        cb(null, parseEnabled(r.out, pkgs));
      });
    },

    /* 回读并和 patch 比较；cb(err, {ok, mismatches, state}) */
    verifyPatch: function(patch, cb){
      XB.device.readState(function(err, st){
        if(err){ cb(err); return; }
        var bad = compare(patch, st);
        cb(null, { ok: bad.length === 0, mismatches: bad, state: st });
      });
    },

    /* 逐项执行、互不连坐（恢复时用，一项失败不影响其他项）；cb(err, {ok, failed:[...]}) */
    applyPatchAll: function(patch, cb){
      var steps;
      try{ steps = buildPatchSteps(patch); }
      catch(e){ cb(e.message || String(e)); return; }
      if(!steps.length){ cb(null, {ok:true, failed:[]}); return; }
      var script = steps.map(function(s){
        return s.cmd + " || echo 'XB_FAIL:" + s.name + "'";
      }).join("; ") + "; echo XB_DONE";
      mutate(script, function(r){
        var out = r.out || "";
        var failed = [];
        var re = /XB_FAIL:([^\s;]+)/g, m;
        while((m = re.exec(out))) failed.push(m[1]);
        if(r.code !== 0 || !/^XB_DONE\s*$/m.test(out)){
          cb("恢复命令没跑完：" + (r.err || out || ("exit " + r.code)));
          return;
        }
        cb(null, {ok: failed.length === 0, failed: failed});
      });
    }
  };
})();
