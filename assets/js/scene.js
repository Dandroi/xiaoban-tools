/* scene.js —— 场景页：游戏 / 省电 / 退出场景 + 快捷动作 + 小斑下发的按钮。
 * V1.1c 起，场景走 XB.sceneEngine（快照 + 回读验证 + 可重试恢复），不再直接拼固定命令。
 * 「重置为预设」保留旧的全部恢复（把设备调成固定预设），单独放，要确认。
 */
(function(){

  var BUSY = false, quickBusy = false, refreshId=0;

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
    +   '<div class="hint">单跑一条命令，不叠场景。通过 Termux 执行。断联时可在「系统 → 状态」打开连接诊断。</div>'
    + '</div>'

    + '<div class="card" id="btnCard" style="display:none">'
    +   '<div class="chead"><h3>小斑配的按钮</h3><span id="cfgTip">—</span></div>'
    +   '<div class="btns" id="btns"></div>'
    +   '<div class="hint">这些不写在 app 里，是小斑从手机上的配置文件下发的。想加一个，跟小斑说一句就行，重开 app 就有。</div>'
    + '</div>'

    + '<button class="add" onclick="Scene.resetPreset()">重置为预设设置（老的全部恢复）</button>';

  var REASON = {
    busy: "设备忙或不在主用户，请稍后重试",
    config_loading: "正在同步名单，请稍后再点",
    user_mismatch: "当前只支持主用户，请切回原用户后再操作",
    unknown_scene: "不认识这个场景",
    read_failed: "读设备状态失败，没敢动",
    snapshot_save_failed: "快照写不进去，没动设备",
    snapshot_corrupt: "场景快照文件坏了，先别启用新场景",
    apply_failed: "写入失败，已经尽量回滚",
    verify_failed: "改完回读没对上，已经尽量回滚",
    cancelled: "已保留快照，可稍后再恢复",
    recovery_required: "设备可能已改变。等操作结束并核对状态后再点「退出场景」恢复",
    restore_failed: "恢复没全成，快照留着可以重试",
    unknown: "设备状态未知"
  };

  function confirmInterrupted(){
    return confirm("上次操作中断，原命令可能仍在执行。请先确认手机上的操作已结束。现在按快照恢复吗？");
  }

  function reasonText(r){
    return REASON[r && r.reason] || (r && (r.reason || r.error)) || "出错了";
  }

  var Scene = window.Scene = {

    mount: function(root){
      root.innerHTML = HTML;
      XB.onConfig(Scene.applyConfig);
      if(XB.apps) XB.apps.onChange(Scene.updateDesc);
      Scene.setEnabled(XB.online);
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
      var check=++refreshId;
      if(!XB.online || !XB.sceneEngine){
        XB.store.set("scene", { status: "ok", data: { state: "unknown" } });
        Scene.paintState({ state: "unknown" });
        return;
      }
      XB.sceneEngine.reconcile(function(err, r){
        if(check !== refreshId || err === "busy" || err === "superseded") return;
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
      if(!XB.online){ if(XB.link) XB.link.show(); else XB.toast("服务没连上"); return; }
      if(BUSY || quickBusy) return;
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
                 ? "搞定 ✓ 动画关了、免打扰开了、" + r.frozenCount + " 个 app 已执行冻结"
                 : "搞定 ✓ 亮度降到 60、" + r.frozenCount + " 个 app 已执行冻结");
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
      if(!XB.online){ if(XB.link) XB.link.show(); else XB.toast("服务没连上"); return; }
      if(BUSY || quickBusy) return;
      if(!XB.sceneEngine){ XB.toast("场景引擎没加载"); return; }

      BUSY = true;
      Scene.setEnabled(true);
      XB.toast("退出场景：按快照恢复…", 8000);

      XB.sceneEngine.restore(function(r){
        BUSY = false;
        Scene.setEnabled(XB.online);
        if(r && r.ok){
          XB.toast(r.noop ? "当前没有活动场景" : r.preparedOnly ? "已取消准备记录，未改设备" : "已退出场景，设置和冻结状态已核对");
        }else{
          XB.toast((r && r.reason==="cancelled" ? "" : "恢复没全成：") + reasonText(r), 4200);
        }
        if(XB.apps) XB.apps.refresh();
        Scene.refreshState();
      },confirmInterrupted);
    },

    /* 把设备重置成固定预设（老版「全部恢复」的行为），和退出场景两回事，要确认 */
    resetPreset: function(){
      if(!XB.online){ if(XB.link) XB.link.show(); else XB.toast("服务没连上"); return; }
      if(BUSY || quickBusy) return;
      if(XB.sceneEngine && XB.sceneEngine.isBusy()){ XB.toast("场景操作执行中，稍等"); return; }
      if(XB.configBusy){ XB.toast(REASON.config_loading); return; }
      if(!confirm("重置为预设：动画开、免打扰关、亮度自动、解冻名单里所有 app？\n（和「退出场景」不一样，这是把设备调成固定预设）")) return;

      /* 有活动快照时不能绕开引擎直接重置：先退出场景，退不出去就停 */
      XB.sceneEngine.restore(function(rr){
        if(!(rr && rr.ok)){ XB.toast("场景没退出成功，先不重置：" + reasonText(rr), 4200); return; }
        var pkgs=XB.apps.list().map(function(it){return it.pkg;});
        if(pkgs.some(function(p){return !XB.validPackage(p) || XB.protectedPackage(p);})){
          XB.toast("名单含受保护应用，请先核对"); return;
        }
        XB.writeAction(function(end){
          var patch={animation:{window:1,transition:1,animator:1},zen:{mode:0},brightness:{mode:1}};
          function finish(ok){
            end(ok ? "已核对预设和解冻状态" : "部分设置未确认，请核对后重试");
            XB.apps.refresh();
            Scene.refreshState();
          }
          function verify(){
            XB.device.verifyPatch(patch,function(err,r){
              if(err || !r.ok || r.state.userId!==0) return finish(false);
              XB.device.readEnabled(pkgs,function(e,states){
                finish(!e && pkgs.every(function(p){return states[p]===1;}));
              });
            });
          }
          XB.device.readState(function(e,st){
            if(e || st.userId!==0) return end("读不到主用户状态，已停止");
            XB.device.applyPatchAll(patch,function(err,result){
              if(err || !result.ok) return finish(false);
              if(!pkgs.length) return verify();
              XB.sh(pkgs.map(function(p){return "pm enable --user 0 "+p;}).join(" && "),function(r){
                if(r.code!==0) return finish(false);
                verify();
              },true);
            });
          });
        });
      },confirmInterrupted);
    },

    /* ---------- 快捷动作 ---------- */
    quick: function(kind){
      if(!XB.online){ if(XB.link) XB.link.show(); else XB.toast("服务没连上"); return; }
      if(XB.sceneEngine && XB.sceneEngine.isBusy()){ XB.toast("场景操作执行中，稍等"); return; }
      if(BUSY || quickBusy) return;
      if(!XB.beginAction()) return;
      quickBusy=true;
      function done(msg){
        quickBusy=false;
        XB.writer.end();
        XB.toast(msg);
        Scene.refreshState();
      }
      if(kind === "kill"){
        XB.sh("am kill-all",function(r){done(r.code===0 ? "已请求清后台" : "清后台失败");},true);
        return;
      }
      XB.device.readState(function(err,st){
        if(err || !st || st.userId !== 0) return done("读不到主用户的设置，已停止");
        var patch, msg;
        if(kind === "dnd"){
          var on=st.zen.mode === 0;
          patch={zen:{mode:on ? 1 : 0}};
          msg=on ? "免打扰已开" : "免打扰已关";
        }else if(kind === "anim"){
          var v=st.animation.animator === 1 ? 0 : 1;
          patch={animation:{window:v,transition:v,animator:v}};
          msg=v ? "系统动画已开" : "系统动画已关";
        }else if(kind === "bright"){
          var value=st.brightness.value > 100 ? 60 : 160;
          patch={brightness:{mode:0,value:value}};
          msg="亮度 → "+value;
        }else return done("未知快捷动作");
        XB.device.applyPatch(patch,function(e){
          if(e) return done("写入未确认，请检查当前设置");
          XB.device.verifyPatch(patch,function(re,v){
            done(!re && v && v.ok && v.state.userId === 0 ? msg : "未能确认设置，请核对");
          });
        });
      });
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
             + '<span>' + XB.esc(b.icon || "•") + '</span>' + XB.esc(b.title) + '</button>';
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
    mount: Scene.mount,
    show: Scene.refreshState
  });
})();
