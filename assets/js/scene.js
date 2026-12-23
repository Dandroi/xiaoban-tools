/* scene.js —— 场景页：游戏 / 省电 / 退出场景 + 快捷动作 + 小斑下发的按钮。
 * V1.1c 起，场景走 XB.sceneEngine（快照 + 回读验证 + 可重试恢复），不再直接拼固定命令。
 * 「重置为预设」保留旧的全部恢复（把设备调成固定预设），单独放，要确认。
 */
(function(){

  var BUSY = false;

  var HTML =
      '<div class="scenes">'
    +   '<button class="scene game" id="sGame" onclick="Scene.run(\'game\')">'
    +     '<span class="ic">🎮</span>'
    +     '<div class="t">游戏模式</div>'
    +     '<div class="d" id="dGame">动画关 · 免打扰（不静音） · 冻结 · 清后台</div>'
    +   '</button>'
    +   '<button class="scene" id="sSave" onclick="Scene.run(\'save\')">'
    +     '<span class="ic">🔋</span>'
    +     '<div class="t">省电模式</div>'
    +     '<div class="d" id="dSave">动画关 · 亮度 60 · 冻结 · 清后台</div>'
    +   '</button>'
    +   '<button class="scene restore wide" id="sRestore" onclick="Scene.restore()">'
    +     '<span class="ic" style="display:inline;margin-right:8px">↩︎</span>'
    +     '<span class="t">退出场景</span>'
    +     '<span class="d" style="display:inline;margin-left:8px">按进场景前的快照还原</span>'
    +   '</button>'
    + '</div>'
    + '<div class="hint" id="sceneState" style="margin:-2px 4px 12px">—</div>'

    + '<div class="card">'
    +   '<div class="chead"><h3>快捷动作</h3><span>不带场景</span></div>'
    +   '<div class="quick">'
    +     '<button class="qbtn" onclick="Scene.quick(\'kill\')"><b>⟳</b>清后台</button>'
    +     '<button class="qbtn" onclick="Scene.quick(\'dnd\')"><b>🌙</b>免打扰</button>'
    +     '<button class="qbtn" onclick="Scene.quick(\'anim\')"><b>⚡</b>动画开关</button>'
    +     '<button class="qbtn" onclick="Scene.quick(\'bright\')"><b>☀</b>亮度</button>'
    +   '</div>'
    +   '<div class="hint">单跑一条命令，不叠场景。都靠 Termux 里的服务执行，服务断了打开一下 Termux 就回来了。</div>'
    + '</div>'

    + '<div class="card" id="btnCard" style="display:none">'
    +   '<div class="chead"><h3>小斑配的按钮</h3><span id="cfgTip">—</span></div>'
    +   '<div class="btns" id="btns"></div>'
    +   '<div class="hint">这些不写在 app 里，是小斑从手机上的配置文件下发的。想加一个，跟小斑说一句就行，重开 app 就有。</div>'
    + '</div>'

    + '<button class="add" onclick="Scene.resetPreset()">重置为预设设置（老的全部恢复）</button>';

  var REASON = {
    busy: "正在执行别的场景操作，等一下",
    unknown_scene: "不认识这个场景",
    read_failed: "读设备状态失败，没敢动",
    snapshot_save_failed: "快照写不进去，没动设备",
    snapshot_corrupt: "场景快照文件坏了，先别启用新场景",
    apply_failed: "写入失败，已经尽量回滚",
    verify_failed: "改完回读没对上，已经尽量回滚",
    recovery_required: "没恢复完，快照留着呢，再按「退出场景」试一次",
    restore_failed: "恢复没全成，快照留着可以重试",
    unknown: "设备状态未知"
  };

  function reasonText(r){
    return REASON[r && r.reason] || (r && (r.reason || r.error)) || "出错了";
  }

  var Scene = window.Scene = {

    mount: function(root){
      root.innerHTML = HTML;
      XB.onConfig(Scene.applyConfig);
      if(XB.apps) XB.apps.onChange(Scene.updateDesc);
      Scene.setEnabled(XB.online);
      Scene.refreshState();
    },

    setEnabled: function(online){
      ["sGame", "sSave", "sRestore"].forEach(function(id){
        var el = XB.$(id);
        if(!el || !el.classList) return;
        el.disabled = !online || BUSY;
        el.classList.toggle("busy", BUSY);
      });
    },

    updateDesc: function(joinN){
      var g = XB.$("dGame"), s = XB.$("dSave");
      if(g) g.textContent = "动画关 · 免打扰（不静音） · 冻结 " + joinN + " 个 · 清后台";
      if(s) s.textContent = "动画关 · 亮度 60 · 冻结 " + joinN + " 个 · 清后台";
    },

    /* 场景状态从引擎对账来，写进 store，首页/场景页都读它 */
    refreshState: function(){
      if(!XB.store) return;
      if(!XB.online || !XB.sceneEngine){
        XB.store.set("scene", { status: "ok", data: { state: "unknown" } });
        Scene.paintState({ state: "unknown" });
        return;
      }
      XB.sceneEngine.reconcile(function(err, r){
        r = r || { state: "unknown" };
        XB.store.set("scene", { status: "ok", data: r });
        Scene.paintState(r);
      });
    },

    paintState: function(r){
      var el = XB.$("sceneState");
      if(!el) return;
      var t;
      if(r.state === "active") t = "当前： " + Scene.name(r.sceneId) + "（已生效）";
      else if(r.state === "drifted") t = Scene.name(r.sceneId) + " · 状态偏离（有设置被改动了）";
      else if(r.state === "unknown") t = "场景状态未知（服务没连上？）";
      else if(r.state === "recovery_required") t = "有未完成的场景操作，按「退出场景」重试恢复";
      else if(r.state === "user_mismatch") t = "Android 用户对不上，不让恢复";
      else if(r.state === "corrupt") t = "快照文件损坏，先别启用新场景";
      else t = "现在没有活动场景";
      el.textContent = t;
    },

    name: function(id){
      return id === "game" ? "游戏模式" : id === "save" ? "省电模式" : (id || "场景");
    },

    /* ---------- 场景 ---------- */
    run: function(kind){
      if(kind === "restore") return Scene.restore();
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      if(BUSY) return;
      if(!XB.sceneEngine){ XB.toast("场景引擎没加载"); return; }

      BUSY = true;
      Scene.setEnabled(true);
      XB.toast(kind === "game" ? "游戏模式：读状态 → 拍快照 → 改设置 → 回读验证…"
             : "省电模式：读状态 → 拍快照 → 改设置 → 回读验证…", 8000);

      XB.sceneEngine.activate(kind, function(r){
        BUSY = false;
        Scene.setEnabled(XB.online);
        if(r && r.ok){
          if(r.alreadyActive) XB.toast("已经是" + Scene.name(kind) + "了，验证过，没重拍快照");
          else if(r.realigned) XB.toast("状态偏离，已按原快照对齐");
          else XB.toast(kind === "game"
                 ? "搞定 ✓ 动画关了、免打扰开了、" + XB.apps.joinedCount() + " 个 app 冻住了"
                 : "搞定 ✓ 亮度降到 60、" + XB.apps.joinedCount() + " 个 app 冻住了");
          if(r.warning) XB.toast(r.warning);
        }else{
          XB.toast("没成：" + reasonText(r), 4200);
        }
        if(XB.apps) XB.apps.refresh();
        Scene.refreshState();
      });
    },

    /* 退出场景：按快照还原到进场景前的状态 */
    restore: function(){
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      if(BUSY) return;
      if(!XB.sceneEngine){ XB.toast("场景引擎没加载"); return; }

      BUSY = true;
      Scene.setEnabled(true);
      XB.toast("退出场景：按快照恢复…", 8000);

      XB.sceneEngine.restore(function(r){
        BUSY = false;
        Scene.setEnabled(XB.online);
        if(r && r.ok){
          XB.toast(r.noop ? "现在没有活动场景，不用恢复" : "已退出场景 ✓ 设备回到进场景前的样子");
        }else{
          XB.toast("恢复没全成：" + reasonText(r), 4200);
        }
        if(XB.apps) XB.apps.refresh();
        Scene.refreshState();
      });
    },

    /* 把设备重置成固定预设（老版「全部恢复」的行为），和退出场景两回事，要确认 */
    resetPreset: function(){
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      if(BUSY) return;
      if(XB.sceneEngine && XB.sceneEngine.isBusy()){ XB.toast("场景操作执行中，稍等"); return; }
      if(!confirm("重置为预设：动画开、免打扰关、亮度自动、解冻名单里所有 app？\n（和「退出场景」不一样，这是把设备调成固定预设）")) return;

      /* 有活动快照时不能绕开引擎直接重置：先退出场景，退不出去就停 */
      XB.sceneEngine.restore(function(rr){
        if(!(rr && rr.ok)){ XB.toast("场景没退出成功，先不重置：" + reasonText(rr), 4200); return; }
        var list = XB.apps.list();
        var cmd = "settings put global window_animation_scale 1; "
                + "settings put global transition_animation_scale 1; "
                + "settings put global animator_duration_scale 1; "
                + "cmd notification set_dnd off; settings put system screen_brightness_mode 1; "
                + (list.length ? XB.apps.freezeCmd(true) + "; " : "") + "echo DONE";
        XB.toast("重置为预设…", 6000);
        XB.sh(cmd, function(r){
          if(r.code === 0) XB.toast("已重置为预设 ✓ 动画开、免打扰关、亮度自动、app 全解冻");
          else XB.toast("出错了：" + (r.err || "未知"));
          if(XB.apps) XB.apps.refresh();
          Scene.refreshState();
        });
      });
    },

    /* ---------- 快捷动作 ---------- */
    quick: function(kind){
      if(!XB.online){ XB.toast("服务没连上，先打开 Termux"); return; }
      if(XB.sceneEngine && XB.sceneEngine.isBusy()){ XB.toast("场景操作执行中，稍等"); return; }
      if(kind === "kill"){
        XB.toast("清后台…", 3000);
        XB.sh("am kill-all; echo DONE", function(){ XB.toast("后台清完了"); });
      }else if(kind === "dnd"){
        XB.sh("settings get global zen_mode", function(r){
          var on = ((r.out || "").trim() === "0");
          XB.sh("cmd notification set_dnd " + (on ? "priority" : "off"), function(){
            XB.toast(on ? "免打扰：开（只挡提醒，不静音媒体）" : "免打扰：关");
          });
        });
      }else if(kind === "anim"){
        XB.sh("settings get global animator_duration_scale", function(r){
          var v = (r.out || "").trim();
          var to = (v === "1.0" || v === "1") ? "0" : "1";
          XB.sh("settings put global window_animation_scale " + to
              + "; settings put global transition_animation_scale " + to
              + "; settings put global animator_duration_scale " + to, function(){
            XB.toast(to === "0" ? "系统动画：关" : "系统动画：开");
          });
        });
      }else if(kind === "bright"){
        XB.sh("settings get system screen_brightness", function(r){
          var v = parseInt((r.out || "120").trim(), 10) || 120;
          var to = v > 100 ? 60 : 160;
          XB.sh("settings put system screen_brightness_mode 0; settings put system screen_brightness " + to, function(){
            XB.toast("亮度 → " + to);
          });
        });
      }
    },

    /* ---------- 配置下发的按钮 ---------- */
    applyConfig: function(cfg){
      var btns = cfg.buttons || [];
      var card = XB.$("btnCard");
      if(!card) return;
      if(!btns.length){ card.style.display = "none"; return; }
      card.style.display = "";
      XB.$("cfgTip").textContent = cfg.updated ? ("更新于 " + cfg.updated) : "小斑配的";
      XB.$("btns").innerHTML = btns.map(function(b, i){
        return '<button class="bbtn ' + (b.confirm ? "danger" : "") + '" onclick="Scene.runBtn(' + i + ')">'
             + '<span>' + (b.icon || "•") + '</span>' + XB.esc(b.title) + '</button>';
      }).join("");
    },

    runBtn: function(i){ return XB.actions.execute(i); }
  };

  /* 连接状态变化 → 刷新场景状态（页面没挂载也没关系，是幂等的） */
  XB.onConnect(function(on){
    Scene.setEnabled(on);
    Scene.refreshState();
  });

  XB.tab({
    id: "scene",
    label: "场景",
    icon: '<svg viewBox="0 0 24 24"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
    mount: Scene.mount
  });
})();
