/* scene-engine.js —— 场景快照 + 可靠恢复引擎（V1.1b：引擎层，先不接 UI）。
 *
 * 一个事务文件同时是「快照 + 事务日志」（App 私有目录 scene_txn.json，Java 侧 AtomicFile 写）：
 *   { version, transactionId, sceneId, phase, userId, startedAt, updatedAt,
 *     before, target, freeze:[{pkg, before}] }
 * phase: prepared → applying → active → restoring → recovery_required
 *
 * 规矩：
 * - before 只记「本次场景真正要改的字段」（按 target 取子集），一旦持久化不再改；
 * - target 和冻结名单在启用那一刻定死，后面不受名单/配置变化影响；
 * - 每次都回读验证成功，才算 active；失败尝试回滚，恢复不了就 recovery_required 并保留快照；
 * - 恢复时各项互相独立，尽量都做，最后统一验证；
 * - 同一时间只跑一个事务（busy 锁）；
 * - 不认识的阶段/损坏的快照都当异常处理，不覆盖、不猜。
 */
(function(){

  var SCENES = {
    game: {
      id: "game",
      target: { animation: { window: 0, transition: 0, animator: 0 }, zen: { mode: 1 } },
      freeze: true,
      killAll: true
    },
    save: {
      id: "save",
      target: { animation: { window: 0, transition: 0, animator: 0 }, brightness: { value: 60, mode: 0 } },
      freeze: true,
      killAll: true
    }
  };

  var busy = false;

  /* ---------- 快照文件（Java Native bridge） ---------- */
  function loadTxn(cb){
    if(typeof Native === "undefined" || !Native.loadSceneSnapshot) return cb("no_bridge");
    var raw;
    try{ raw = Native.loadSceneSnapshot(); }catch(e){ return cb("bridge_error"); }
    var o;
    try{ o = JSON.parse(raw); }catch(e){ return cb("corrupt"); }
    if(!o || o.state === "none") return cb(null, null);
    if(o.state === "corrupt") return cb("corrupt");
    if(o.state !== "ok" || typeof o.text !== "string") return cb("corrupt");
    var txn;
    try{ txn = JSON.parse(o.text); }catch(e){ return cb("corrupt"); }
    if(!txn || typeof txn !== "object" || txn.version !== 1) return cb("corrupt");
    return cb(null, txn);
  }

  function saveTxn(txn, cb){
    if(typeof Native === "undefined" || !Native.saveSceneSnapshot) return cb("no_bridge");
    var r;
    try{ r = Native.saveSceneSnapshot(JSON.stringify(txn)); }catch(e){ return cb("bridge_error"); }
    if(r !== "ok") return cb(String(r || "save_failed"));
    return cb(null);
  }

  function clearTxn(cb){
    if(typeof Native === "undefined" || !Native.clearSceneSnapshot) return cb("no_bridge");
    var r;
    try{ r = Native.clearSceneSnapshot(); }catch(e){ return cb("bridge_error"); }
    if(r !== "ok") return cb(String(r || "clear_failed"));
    return cb(null);
  }

  /* ---------- 小工具 ---------- */
  function clone(o){ return JSON.parse(JSON.stringify(o)); }

  function subsetBefore(st, target){
    var b = {};
    if(target.animation){
      b.animation = {};
      for(var k in target.animation) if(target.animation[k] !== undefined) b.animation[k] = st.animation[k];
    }
    if(target.brightness){
      b.brightness = {};
      for(var k2 in target.brightness) if(target.brightness[k2] !== undefined) b.brightness[k2] = st.brightness[k2];
    }
    if(target.zen) b.zen = { mode: st.zen.mode };
    return b;
  }

  /* 本次会动的包（原本就是 disabled-user 的不动它） */
  function freezeTargets(){
    var out = [];
    if(XB.apps && XB.apps.list) XB.apps.list().forEach(function(it){
      if(it.on !== false) out.push(it.pkg);
    });
    return out;
  }

  function wasEnabled(beforeVal){ return beforeVal === 0 || beforeVal === 1; }

  function freezeMisses(txn, st){
    var bad = [];
    var froz = {};
    (st.frozen || []).forEach(function(p){ froz[p] = 1; });
    (txn.freeze || []).forEach(function(it){
      if(wasEnabled(it.before) && !froz[it.pkg]) bad.push("freeze." + it.pkg);
    });
    return bad;
  }

  function verifyActive(txn, st){
    var bad = XB.device.compare(txn.target, st);
    /* 目标是自动亮度时，亮度读数会被系统自己改，不能要求它永远等于某个数 */
    if(txn.target.brightness && Number(txn.target.brightness.mode) === 1)
      bad = bad.filter(function(x){ return x !== "brightness.value"; });
    return bad.concat(freezeMisses(txn, st));
  }

  function verifyRestored(txn, st, enabledMap){
    var bad = XB.device.compare(txn.before, st);
    if(txn.before.brightness && Number(txn.before.brightness.mode) === 1)
      bad = bad.filter(function(x){ return x !== "brightness.value"; });
    (txn.freeze || []).forEach(function(it){
      if(!wasEnabled(it.before)) return;
      if((st.frozen || []).indexOf(it.pkg) >= 0) bad.push("freeze." + it.pkg);
      else if(enabledMap && enabledMap[it.pkg] != null && Number(enabledMap[it.pkg]) !== Number(it.before))
        bad.push("enabled." + it.pkg);
    });
    return bad;
  }

  function isTimeout(err){ return /timeout/i.test(String(err || "")); }

  /* 指令超时（cmdserver 说 timeout）：执行结果不确定，别急着补偿或开新事务，标 recovery_required 留着 */
  function markRecovery(txn, why, cb){
    txn.phase = "recovery_required";
    txn.updatedAt = Date.now();
    txn.lastError = why;
    saveTxn(txn, function(){ cb(fail("recovery_required", why)); });
  }

  /* ---------- 冻结 / 解冻 ---------- */
  function applyFreeze(txn, cb){
    var list = (txn.freeze || []).filter(function(it){ return wasEnabled(it.before); });
    if(!list.length){ cb(null); return; }
    var script = list.map(function(it){
      return "pm disable-user --user 0 " + it.pkg + " || { echo 'XB_FAIL:freeze:" + it.pkg + "'; exit 1; }";
    }).join("; ") + "; echo XB_OK";
    XB.sh(script, function(r){
      var out = r.out || "";
      if(out.indexOf("XB_OK") < 0){
        var m = out.match(/XB_FAIL:([^\s;]+)/);
        cb("冻结没成功" + (m ? "（" + m[1] + "）" : ""));
      }else cb(null);
    });
  }

  function unfreeze(txn, cb){
    var list = (txn.freeze || []).filter(function(it){ return wasEnabled(it.before); });
    if(!list.length){ cb(null, {ok:true, failed:[]}); return; }
    var script = list.map(function(it){
      /* 精确恢复：原来 DEFAULT(0) 用 pm default-state，原来 ENABLED(1) 用 pm enable */
      var c = (Number(it.before) === 0) ? ("pm default-state " + it.pkg) : ("pm enable " + it.pkg);
      return c + " || echo 'XB_FAIL:unfreeze:" + it.pkg + "'";
    }).join("; ") + "; echo XB_DONE";
    XB.sh(script, function(r){
      var out = r.out || "";
      var failed = [], re = /XB_FAIL:([^\s;]+)/g, m;
      while((m = re.exec(out))) failed.push(m[1]);
      if(out.indexOf("XB_DONE") < 0) return cb("解冻命令没跑完");
      cb(null, {ok: failed.length === 0, failed: failed});
    });
  }

  /* ---------- 核心流程 ---------- */
  function fail(reason, error){
    var o = { ok: false, reason: reason };
    if(error) o.error = String(error);
    return o;
  }

  /* 启用新场景：读状态 → 写 prepared 快照 → applying → 写入 → 冻结 → 回读验证 → active →（最后 kill-all） */
  function startNew(sceneId, cb){
    var spec = SCENES[sceneId];
    XB.device.readState(function(rerr, st){
      if(rerr) return cb(fail("read_failed", rerr));

      var pkgs = spec.freeze ? freezeTargets() : [];
      XB.device.readEnabled(pkgs, function(eerr, enabledMap){
        if(eerr) return cb(fail("read_failed", eerr));
        var freeze = [];
        var badPkg = null;
        pkgs.forEach(function(p){
          var v = enabledMap[p];
          if(v === null || v === undefined) badPkg = p;
          freeze.push({ pkg: p, before: v });
        });
        if(badPkg) return cb(fail("read_failed", "读不到应用状态：" + badPkg));

        var txn = {
          version: 1,
          transactionId: "tx-" + Date.now() + "-" + Math.floor(Math.random() * 1e6),
          sceneId: sceneId,
          phase: "prepared",
          userId: st.userId,
          startedAt: Date.now(),
          updatedAt: Date.now(),
          before: subsetBefore(st, spec.target),
          target: clone(spec.target),
          freeze: freeze
        };
        saveTxn(txn, function(serr){
          if(serr) return cb(fail("snapshot_save_failed", serr));
          applyTxn(txn, cb);
        });
      });
    });
  }

  /* 已经写好快照，开始动设备 */
  function applyTxn(txn, cb){
    txn.phase = "applying";
    txn.updatedAt = Date.now();
    saveTxn(txn, function(serr){
      if(serr) return cb(fail("snapshot_save_failed", serr));

      XB.device.applyPatch(txn.target, function(aerr){
        if(aerr){
          if(isTimeout(aerr)) return markRecovery(txn, "apply_timeout", cb);
          return compensate(txn, "apply_failed", aerr, cb);
        }

        applyFreeze(txn, function(ferr){
          if(ferr){
            if(isTimeout(ferr)) return markRecovery(txn, "apply_timeout", cb);
            return compensate(txn, "apply_failed", ferr, cb);
          }

          XB.device.readState(function(re, st){
            if(re) return compensate(txn, "verify_failed", re, cb);
            var bad = verifyActive(txn, st);
            if(bad.length) return compensate(txn, "verify_failed", bad.join(","), cb);

            txn.phase = "active";
            txn.updatedAt = Date.now();
            saveTxn(txn, function(serr2){
              if(serr2) return cb(fail("snapshot_save_failed", serr2));

              /* 不可逆的 am kill-all 放最后：失败只提示，不回滚场景 */
              var spec = SCENES[txn.sceneId];
              if(spec && spec.killAll){
                XB.sh("am kill-all; echo XB_OK", function(kr){
                  var kw = (kr.out || "").indexOf("XB_OK") < 0 ? "清后台没成功" : "";
                  cb({ ok: true, sceneId: txn.sceneId, warning: kw || undefined });
                });
              }else{
                cb({ ok: true, sceneId: txn.sceneId });
              }
            });
          });
        });
      });
    });
  }

  /* 执行失败：尽量回滚到 before；回滚成功就清掉快照，失败就 recovery_required 保快照 */
  function compensate(txn, reason, error, cb){
    restoreTxn(txn, function(rerr){
      if(rerr){
        cb(fail("recovery_required", reason + ": " + (error || "") + " / " + rerr));
      }else{
        cb(fail(reason, error));
      }
    });
  }

  /* 按快照恢复：各项独立做，最后统一回读验证；还有没恢复的就 recovery_required 保留快照 */
  function restoreTxn(txn, cb){
    txn.phase = "restoring";
    txn.updatedAt = Date.now();
    saveTxn(txn, function(serr){
      if(serr) return cb("snapshot_write_failed");

      unfreeze(txn, function(){
        XB.device.applyPatchAll(txn.before, function(aerr){
          function finish(bad){
            if(!bad.length){
              clearTxn(function(cerr){
                if(cerr) return cb("快照清除失败：" + cerr);
                cb(null, { ok: true, sceneId: txn.sceneId });
              });
            }else{
              txn.phase = "recovery_required";
              txn.updatedAt = Date.now();
              txn.lastError = bad.join(",");
              saveTxn(txn, function(){
                cb(bad.join(","), { ok: false, state: "recovery_required", mismatches: bad });
              });
            }
          }
          XB.device.readState(function(re, st){
            if(re) return finish(["read:" + re]);
            var pkgs = (txn.freeze || []).filter(function(it){ return wasEnabled(it.before); }).map(function(it){ return it.pkg; });
            XB.device.readEnabled(pkgs, function(e2, en){
              if(e2) return finish(["read:" + e2]);
              finish(verifyRestored(txn, st, en));
            });
          });
        });
      });
    });
  }

  /* ---------- 对外 ---------- */
  XB.sceneEngine = {

    SCENES: SCENES,

    isBusy: function(){ return busy; },

    /* 启用场景。cb(result) */
    activate: function(sceneId, cb){
      cb = cb || function(){};
      if(busy) return cb(fail("busy"));
      if(!SCENES[sceneId]) return cb(fail("unknown_scene"));

      busy = true;
      function done(r){ busy = false; cb(r); }

      loadTxn(function(lerr, txn){
        if(lerr) return done(fail("snapshot_corrupt", lerr));

        /* 没有快照：直接开新事务 */
        if(!txn) return startNew(sceneId, done);

        /* 重复点当前场景：只验证；状态偏离就按原快照 target 对齐，不覆盖 before */
        if(txn.sceneId === sceneId && txn.phase === "active"){
          XB.device.readState(function(e, st){
            if(e) return done(fail("unknown", e));
            var bad = verifyActive(txn, st);
            if(!bad.length) return done({ ok: true, alreadyActive: true, sceneId: sceneId });
            XB.device.applyPatch(txn.target, function(aerr){
              if(aerr) return done(fail("apply_failed", aerr));
              applyFreeze(txn, function(ferr){
                if(ferr) return done(fail("apply_failed", ferr));
                XB.device.readState(function(e2, st2){
                  if(e2) return done(fail("unknown", e2));
                  var bad2 = verifyActive(txn, st2);
                  if(bad2.length) return done(fail("verify_failed", bad2.join(",")));
                  done({ ok: true, sceneId: sceneId, realigned: true });
                });
              });
            });
          });
          return;
        }

        /* 有旧事务（换场景 / 没走完 / 要恢复）：先恢复旧场景，恢复失败就停，不切 */
        restoreTxn(txn, function(rerr){
          if(rerr) return done(fail("restore_failed", rerr));
          startNew(sceneId, done);
        });
      });
    },

    /* 退出场景：按快照恢复；没有快照 = 什么都不做 */
    restore: function(cb){
      cb = cb || function(){};
      if(busy) return cb(fail("busy"));
      busy = true;
      function done(r){ busy = false; cb(r); }

      loadTxn(function(lerr, txn){
        if(lerr) return done(fail("snapshot_corrupt", lerr));
        if(!txn) return done({ ok: true, noop: true });
        restoreTxn(txn, function(rerr){
          if(rerr) return done(fail("restore_failed", rerr));
          done({ ok: true, sceneId: txn.sceneId });
        });
      });
    },

    /* 启动/重连后的对账：快照 vs 真实设备。cb(err, {state, sceneId?, mismatches?}) */
    reconcile: function(cb){
      cb = cb || function(){};
      loadTxn(function(lerr, txn){
        if(lerr) return cb(null, { state: "corrupt", error: String(lerr) });
        if(!txn) return cb(null, { state: "idle" });

        XB.device.readState(function(e, st){
          if(e) return cb(null, { state: "unknown", sceneId: txn.sceneId, phase: txn.phase, error: String(e) });
          if(txn.userId !== st.userId)
            return cb(null, { state: "user_mismatch", sceneId: txn.sceneId, phase: txn.phase });

          if(txn.phase === "prepared"){
            var bad = XB.device.compare(txn.before, st);
            if(!bad.length){ clearTxn(function(){}); return cb(null, { state: "idle" }); }
            return cb(null, { state: "recovery_required", sceneId: txn.sceneId, phase: txn.phase, mismatches: bad });
          }

          if(txn.phase === "applying" || txn.phase === "restoring" || txn.phase === "recovery_required")
            return cb(null, { state: "recovery_required", sceneId: txn.sceneId, phase: txn.phase });

          if(txn.phase === "active"){
            var bad2 = verifyActive(txn, st);
            if(!bad2.length) return cb(null, { state: "active", sceneId: txn.sceneId });
            return cb(null, { state: "drifted", sceneId: txn.sceneId, mismatches: bad2 });
          }

          cb(null, { state: "unknown", sceneId: txn.sceneId, phase: txn.phase });
        });
      });
    },

    /* 调试/测试用：读当前快照 */
    peek: function(cb){ loadTxn(cb); }
  };
})();
