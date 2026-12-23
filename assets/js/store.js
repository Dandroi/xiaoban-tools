/* store.js —— 轻量状态总线 + Provider。
 * store 的数据契约统一为：
 *   { status: 'idle' | 'loading' | 'ok' | 'stale' | 'error', data, updatedAt, error }
 * 有旧数据又过期时是 stale（别把「查询失败」读成「余额为零」），
 * idle / loading 也要区分开（别把「还没查」读成「服务挂了」）。
 *
 * provider：注册一个可获取的数据源。
 *   XB.provider.register(id, { ttl, fetch(done) })
 *   XB.provider.refresh(id, force, cb) / ensure(id, cb)
 * 内部做 TTL 缓存、并发去重、失败保留旧数据。
 * 这个文件不认识任何业务，业务模块自己 register、自己 store.set。
 */
(function(){

  var D = {};
  var subs = [];

  function norm(v){
    return v || { status: "idle", data: null, updatedAt: 0, error: "" };
  }

  XB.store = {
    get: function(id){ return norm(D[id]); },

    set: function(id, patch){
      var cur = norm(D[id]);
      var nx = {};
      for(var k in cur) nx[k] = cur[k];
      for(var k2 in patch) nx[k2] = patch[k2];
      D[id] = nx;
      for(var i = 0; i < subs.length; i++){
        try{ subs[i](id, nx); }catch(e){}
      }
      return nx;
    },

    /* 订阅变化，返回取消订阅的函数 */
    sub: function(fn){
      if(typeof fn !== "function") return function(){};
      subs.push(fn);
      return function(){
        var i = subs.indexOf(fn);
        if(i >= 0) subs.splice(i, 1);
      };
    }
  };

  var P = {};

  XB.provider = {
    register: function(id, def){
      def = def || {};
      def._busy = false;
      def._q = [];
      P[id] = def;
    },
    has: function(id){ return !!P[id]; },

    /* force=false 时按 ttl 判断要不要拉；并发请求只发一次，回调排队等同一份结果 */
    refresh: function(id, force, cb){
      var def = P[id];
      if(!def || !def.fetch){
        if(cb) cb(null, XB.store.get(id).data);
        return;
      }
      var st = XB.store.get(id);
      if(!force && st.status === "ok" && (Date.now() - st.updatedAt) < (def.ttl || 0)){
        if(cb) cb(null, st.data);
        return;
      }
      if(!force && def._retryAt && Date.now()<def._retryAt){
        if(cb) cb(st.error || "retry_later",st.data);
        return;
      }
      if(def._busy){
        if(cb) def._q.push(cb);
        return;
      }
      def._busy = true;
      XB.store.set(id, { status: "loading", error: "" });

      var finished=false;
      var done = function(err, data){
        if(finished) return;
        finished=true;
        var q=def._q;
        def._q=[];
        def._failures=err ? Math.min((def._failures || 0)+1,5) : 0;
        def._retryAt=err ? Date.now()+Math.min(60000,5000*Math.pow(2,def._failures-1)) : 0;
        def._busy = false;
        if(err){
          var prev = XB.store.get(id);
          XB.store.set(id, {
            status: prev.data != null ? "stale" : "error",
            error: String((err && err.message) || err || "error")
          });
        }else{
          XB.store.set(id, { status: "ok", data: data == null ? null : data, updatedAt: Date.now(), error: "" });
        }
        for(var i = 0; i < q.length; i++){ try{ q[i](err, data); }catch(e){} }
        if(cb) cb(err, data);
      };

      try{ def.fetch(done); }catch(e){ done(e); }
    },

    ensure: function(id, cb){ XB.provider.refresh(id, false, cb); }
  };
})();
