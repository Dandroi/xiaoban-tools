/* scene-engine.js —— 场景快照 + 恢复引擎。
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
  var generation = 0;
  var phases = ["prepared","applying","active","restoring","recovery_required"];

  function validPkg(p){
    return typeof p === "string" && /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(p);
  }
  function validPatch(p, spec, exact){
    function sameKeys(a,b){
      return !!a && typeof a === "object" && !Array.isArray(a) &&
        Object.keys(a).sort().join("|") === Object.keys(b).sort().join("|");
    }
    return sameKeys(p,spec) && Object.keys(spec).every(function(g){
      return sameKeys(p[g],spec[g]) && Object.keys(spec[g]).every(function(k){
        var v=p[g][k];
        if(exact) return v === spec[g][k];
        if(g === "animation") return Number.isFinite(v) && v >= 0;
        if(k === "value") return Number.isSafeInteger(v) && v >= 0;
        return (g === "zen" ? [0,1,2,3] : [0,1]).indexOf(v) >= 0;
      });
    });
  }
  function validTxn(t){
    if(!t || t.version !== 1 || typeof t.transactionId !== "string" || !t.transactionId ||
       !Number.isSafeInteger(t.userId) || t.userId < 0 || phases.indexOf(t.phase) < 0 ||
       typeof t.sceneId !== "string" || !Object.prototype.hasOwnProperty.call(SCENES,t.sceneId)) return false;
    var spec=SCENES[t.sceneId].target, seen=Object.create(null);
    return validPatch(t.before,spec,false) && validPatch(t.target,spec,true) &&
      Array.isArray(t.freeze) && t.freeze.every(function(it){
        if(!it || !validPkg(it.pkg) || seen[it.pkg] || [0,1,2,3,4].indexOf(it.before)<0) return false;
        seen[it.pkg]=true;
        return true;
      });
  }

  /* ---------- 快照文件（Java Native bridge） ---------- */
  var expected = new WeakMap();
  function loadTxn(cb){
    if(typeof Native === "undefined" || !Native.loadSceneSnapshot) return cb("no_bridge");
    var raw;
    try{ raw = Native.loadSceneSnapshot(); }catch(e){ return cb("bridge_error"); }
    var o;
    try{ o = JSON.parse(raw); }catch(e){ return cb("corrupt"); }
    if(!o) return cb("corrupt");
    if(o.state === "none") return cb(null, null);
    if(o.state === "corrupt") return cb("corrupt");
    if(o.state !== "ok" || typeof o.text !== "string") return cb("corrupt");
    var txn;
    try{ txn = JSON.parse(o.text); }catch(e){ return cb("corrupt"); }
    if(!validTxn(txn)) return cb("corrupt");
    expected.set(txn,o.text);
    return cb(null, txn);
  }

  function saveTxn(txn, cb){
    var r, next=JSON.stringify(txn);
    try{
      r=Native.updateSceneSnapshot ? Native.updateSceneSnapshot(expected.get(txn)||"",next) :
        Native.saveSceneSnapshot(next);
    }catch(e){ return cb("bridge_error"); }
    if(r !== "ok") return cb(String(r || "save_failed"));
    expected.set(txn,next);
    cb(null);
  }

  function clearMatching(txn, cb){
    var temporary=!busy, old=expected.get(txn);
    if(!old) return cb("snapshot_changed");
    if(temporary && XB.writer && !XB.writer.begin()) return cb("snapshot_changed");
    var r="err:changed";
    try{
      if(Native.updateSceneSnapshot) r=Native.updateSceneSnapshot(old,"");
      else loadTxn(function(err,current){
        if(!err && current && expected.get(current) === old) r=Native.clearSceneSnapshot();
      });
    }catch(e){ r="bridge_error"; }
    finally{ if(temporary && XB.writer) XB.writer.end(); }
    cb(r==="ok" ? null : r==="err:changed" ? "snapshot_changed" : r);
  }

  function mutate(cmd, cb){ XB.sh(cmd,cb,true); }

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
      else if(!enabledMap || enabledMap[it.pkg] !== it.before)
        bad.push("enabled." + it.pkg);
    });
    return bad;
  }

  function uncertain(err){ return /timeout|timed out|outcome_unknown/i.test(String(err || "")); }

  /* 指令超时（cmdserver 说 timeout）：执行结果不确定，别急着补偿或开新事务，标 recovery_required 留着 */
  function markRecovery(txn, why, cb){
    txn.phase = "recovery_required";
    txn.updatedAt = Date.now();
    txn.lastError = why;
    saveTxn(txn, function(e){ cb(fail("recovery_required", e ? why + " / " + e : why)); });
  }

  /* ---------- 冻结 / 解冻 ---------- */
  function applyFreeze(txn, cb){
    if(XB.protectedPackage && txn.freeze.some(function(it){return XB.protectedPackage(it.pkg);}))
      return cb("protected_package");
    var list = (txn.freeze || []).filter(function(it){ return wasEnabled(it.before); });
    if(!list.length){ cb(null); return; }
    var script = list.map(function(it){
      return "pm disable-user --user 0 " + it.pkg + " || { echo 'XB_FAIL:freeze:" + it.pkg + "'; exit 1; }";
    }).join("; ") + "; echo XB_OK";
    mutate(script, function(r){
      var out = r.out || "";
      if(r.code !== 0 || !/^XB_OK\s*$/m.test(out)){
        var m = out.match(/XB_FAIL:([^\s;]+)/);
        if(!m) return cb("outcome_unknown");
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
    mutate(script, function(r){
      var out = r.out || "";
      var failed = [], re = /XB_FAIL:([^\s;]+)/g, m;
      while((m = re.exec(out))) failed.push(m[1]);
      if(r.code !== 0 || !/^XB_DONE\s*$/m.test(out)) return cb("解冻命令没跑完");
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
      if(st.userId !== 0) return cb(fail("user_mismatch"));

      var pkgs = spec.freeze ? freezeTargets() : [];
      if((XB.protectedPackage && pkgs.some(XB.protectedPackage)) || !pkgs.every(validPkg) || new Set(pkgs).size !== pkgs.length)
        return cb(fail("read_failed", "请核对冻结名单"));
      XB.device.readEnabled(pkgs, function(eerr, enabledMap){
        if(eerr) return cb(fail("read_failed", eerr));
        var freeze = [];
        var badPkg = null;
        pkgs.forEach(function(p){
          var v = enabledMap[p];
          if([0,1,2,3,4].indexOf(v)<0) badPkg = p;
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
        if(!validTxn(txn)) return cb(fail("read_failed","场景原值不完整"));
        saveTxn(txn, function(serr){
          if(serr) return cb(fail("snapshot_save_failed", serr));
          applyTxn(txn, cb);
        });
      });
    });
  }

  /* 已经写好快照，开始动设备 */
  function applyTxn(txn, cb, realign){
    txn.phase = "applying";
    txn.updatedAt = Date.now();
    saveTxn(txn, function(serr){
      if(serr) return cb(fail("snapshot_save_failed", serr));

      function stop(reason, detail){
        if(realign) return markRecovery(txn, "realign_" + reason, cb);
        compensate(txn, reason, detail, cb);
      }
      XB.device.applyPatch(txn.target, function(aerr){
        if(aerr){
          if(uncertain(aerr)) return markRecovery(txn, "apply_unknown", cb);
          return stop("apply_failed", aerr);
        }

        applyFreeze(txn, function(ferr){
          if(ferr){
            if(uncertain(ferr)) return markRecovery(txn, "freeze_unknown", cb);
            return stop("apply_failed", ferr);
          }

          XB.device.readState(function(re, st){
            if(re) return stop("verify_failed", re);
            if(st.userId !== txn.userId) return markRecovery(txn,"user_mismatch",cb);
            var bad = verifyActive(txn, st);
            if(bad.length) return stop("verify_failed", bad.join(","));

            txn.phase = "active";
            txn.updatedAt = Date.now();
            saveTxn(txn, function(serr2){
              if(serr2) return markRecovery(txn, "active_save_failed", cb);

              if(realign) return cb({ok:true,sceneId:txn.sceneId,realigned:true});
              /* 不可逆的 am kill-all 放最后：失败只提示，不回滚场景 */
              var spec = SCENES[txn.sceneId];
              if(spec && spec.killAll){
                mutate("am kill-all && echo XB_OK", function(kr){
                  var kw = kr.code !== 0 || (kr.out || "").indexOf("XB_OK") < 0 ? "清后台没成功" : "";
                  cb({ ok: true, sceneId: txn.sceneId, frozenCount: txn.freeze.filter(function(it){ return wasEnabled(it.before); }).length, warning: kw || undefined });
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
    if(txn.userId !== 0) return cb("user_mismatch");
    XB.device.readState(function(e, st){
      if(e) return cb("read_failed");
      if(st.userId !== txn.userId) return cb("user_mismatch");
      // prepared 落盘后还没有任何系统写入。手动退出只丢弃准备记录。
      if(txn.phase === "prepared") return clearMatching(txn, cb);
      restoreAfterCheck(txn,cb);
    });
  }
  function restoreAfterCheck(txn, cb){
    txn.phase = "restoring";
    txn.updatedAt = Date.now();
    saveTxn(txn, function(serr){
      if(serr) return cb("snapshot_write_failed");

      unfreeze(txn, function(uerr){
        XB.device.applyPatchAll(txn.before, function(aerr){
          function finish(bad){
            if(!bad.length){
              clearMatching(txn, function(cerr){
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
            var pending = [];
            if(uerr) pending.push("unfreeze_unknown");
            if(aerr) pending.push("restore_unknown");
            if(re) return finish(pending.concat(["read:" + re]));
            if(st.userId !== txn.userId) return finish(["user_mismatch"]);
            var pkgs = (txn.freeze || []).filter(function(it){ return wasEnabled(it.before); }).map(function(it){ return it.pkg; });
            XB.device.readEnabled(pkgs, function(e2, en){
              if(e2) return finish(["read:" + e2]);
              finish(pending.concat(verifyRestored(txn, st, en)));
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
      if(XB.configBusy) return cb(fail("config_loading"));
      if(typeof sceneId !== "string" || !Object.prototype.hasOwnProperty.call(SCENES,sceneId))
        return cb(fail("unknown_scene"));

      if(XB.writer && !XB.writer.begin()) return cb(fail("busy"));
      busy = true;
      generation++;
      function done(r){ busy = false; if(XB.writer) XB.writer.end(); cb(r); }

      loadTxn(function(lerr, txn){
        if(lerr) return done(fail("snapshot_corrupt", lerr));

        /* 没有快照：直接开新事务 */
        if(!txn) return startNew(sceneId, done);
        if(txn.userId !== 0) return done(fail("user_mismatch"));
        if(txn.phase !== "active") return done(fail("recovery_required"));

        /* 重复点当前场景：只验证；状态偏离就按原快照 target 对齐，不覆盖 before */
        if(txn.sceneId === sceneId && txn.phase === "active"){
          XB.device.readState(function(e, st){
            if(e) return done(fail("unknown", e));
            if(st.userId !== txn.userId) return done(fail("user_mismatch"));
            var bad = verifyActive(txn, st);
            if(!bad.length) return done({ ok: true, alreadyActive: true, sceneId: sceneId });
            // 重新对齐也要先写 applying，保留初始 before，不重复清后台。
            applyTxn(txn,done,true);
          });
          return;
        }

        /* 只有已生效的场景可以直接切换。中断的事务需单独确认恢复。 */
        restoreTxn(txn, function(rerr){
          if(rerr) return done(fail(rerr === "user_mismatch" ? rerr : "restore_failed", rerr));
          startNew(sceneId, done);
        });
      });
    },

    /* 退出场景：按快照恢复；没有快照 = 什么都不做 */
    restore: function(cb, confirmInterrupted){
      cb = cb || function(){};
      if(busy) return cb(fail("busy"));
      if(XB.writer && !XB.writer.begin()) return cb(fail("busy"));
      busy = true;
      generation++;
      function done(r){ busy = false; if(XB.writer) XB.writer.end(); cb(r); }

      loadTxn(function(lerr, txn){
        if(lerr) return done(fail("snapshot_corrupt", lerr));
        if(!txn) return done({ ok: true, noop: true });
        if(txn.userId !== 0) return done(fail("user_mismatch"));
        if(txn.phase !== "active" && txn.phase !== "prepared" &&
           confirmInterrupted && !confirmInterrupted()) return done(fail("cancelled"));
        restoreTxn(txn, function(rerr){
          if(rerr) return done(fail(rerr === "user_mismatch" ? rerr : "restore_failed", rerr));
          done({ ok: true, sceneId: txn.sceneId, preparedOnly: txn.phase === "prepared" });
        });
      });
    },

    /* 启动/重连后的对账：快照 vs 真实设备。cb(err, {state, sceneId?, mismatches?}) */
    reconcile: function(cb){
      cb = cb || function(){};
      if(busy) return cb("busy");
      var mine=++generation;
      loadTxn(function(lerr, txn){
        if(lerr) return cb(null, { state: "corrupt", error: String(lerr) });
        if(!txn) return cb(null, { state: "idle" });

        XB.device.readState(function(e, st){
          if(busy || mine !== generation) return cb("superseded");
          if(e) return cb(null, { state: "unknown", sceneId: txn.sceneId, phase: txn.phase, error: String(e) });
          if(txn.userId !== 0 || txn.userId !== st.userId)
            return cb(null, { state: "user_mismatch", sceneId: txn.sceneId, phase: txn.phase });

          if(txn.phase === "prepared"){
            var bad = XB.device.compare(txn.before, st);
            if(!bad.length){
              return clearMatching(txn, function(ce){
                if(ce === "snapshot_changed") return cb("superseded");
                if(ce) return cb(null,{state:"recovery_required",phase:txn.phase,sceneId:txn.sceneId,error:ce});
                cb(null,{state:"idle"});
              });
            }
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
