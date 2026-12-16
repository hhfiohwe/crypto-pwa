/* App 帳號與雲端同步（Supabase 免費方案）。
 * - 沒填 Supabase 網址和 anon key 時，整個 App 照樣只用本機資料，這個檔案什麼都不做。
 * - 只同步「自選清單」和「設定」。交易所金鑰永遠不會上傳。
 * - 不使用任何套件，直接呼叫 Supabase 的 REST API。
 */
(function () {
  'use strict';

  var listeners = [];
  var pushTimer = null;
  var busy = false;
  var lastMsg = '';

  function cfg() { return Store.getSupa(); }
  function configured() { var c = cfg(); return !!(c.url && c.anonKey); }
  function session() { return cfg().session || null; }
  function emit(msg) {
    if (msg !== undefined) lastMsg = msg;
    listeners.forEach(function (fn) { try { fn(lastMsg); } catch (e) {} });
  }

  function cleanUrl(u) { return String(u || '').trim().replace(/\/+$/, ''); }

  function api(path, opts) {
    var c = cfg();
    opts = opts || {};
    var headers = Object.assign({ apikey: c.anonKey, 'Content-Type': 'application/json' }, opts.headers || {});
    return fetch(cleanUrl(c.url) + path, {
      method: opts.method || 'GET', headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined, cache: 'no-store'
    }).then(function (res) {
      return res.text().then(function (t) {
        var j = null;
        try { j = t ? JSON.parse(t) : null; } catch (e) {}
        if (!res.ok) {
          var m = (j && (j.error_description || j.msg || j.message || j.error)) || ('HTTP ' + res.status);
          var err = new Error(translate(m)); err.status = res.status; throw err;
        }
        return j;
      });
    }, function () { throw new Error(navigator.onLine === false ? '目前沒有網路' : '連不到 Supabase，請檢查網址是否正確'); });
  }

  function translate(m) {
    var s = String(m);
    if (/Invalid login credentials/i.test(s)) return 'Email 或密碼不正確';
    if (/Email not confirmed/i.test(s)) return '這個 Email 還沒完成確認，請先到信箱點確認連結';
    if (/already registered/i.test(s)) return '這個 Email 已經註冊過，請直接登入';
    if (/Password should be/i.test(s)) return '密碼太短（至少 6 個字元）';
    if (/relation .* does not exist|Could not find the table/i.test(s)) return '雲端還沒建好資料表，請先在 Supabase 執行 setup.sql';
    if (/Invalid API key|No API key/i.test(s)) return 'anon key 不正確';
    return s;
  }

  function saveSession(j) {
    if (!j || !j.access_token) return null;
    var s = {
      access_token: j.access_token,
      refresh_token: j.refresh_token,
      expires_at: j.expires_at ? j.expires_at * 1000 : Date.now() + (j.expires_in || 3600) * 1000,
      user: { id: j.user && j.user.id, email: j.user && j.user.email }
    };
    Store.setSupa({ session: s });
    return s;
  }

  function validToken() {
    var s = session();
    if (!s) return Promise.reject(new Error('尚未登入'));
    if (s.expires_at - Date.now() > 60000) return Promise.resolve(s);
    return api('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } })
      .then(saveSession, function (e) {
        if (e.status === 400 || e.status === 401) { Store.setSupa({ session: null }); emit('登入已過期，請重新登入'); }
        throw e;
      });
  }

  function signUp(email, password) {
    return api('/auth/v1/signup', { method: 'POST', body: { email: email, password: password } }).then(function (j) {
      if (j && j.access_token) { saveSession(j); return afterLogin().then(function () { return 'signed-in'; }); }
      return 'check-email';
    });
  }

  function signIn(email, password) {
    return api('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email, password: password } })
      .then(function (j) { saveSession(j); return afterLogin(); });
  }

  function signOut() {
    var s = session();
    var p = s ? api('/auth/v1/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token } }).catch(function () {}) : Promise.resolve();
    return p.then(function () { Store.setSupa({ session: null, firstSyncDone: null }); emit('已登出，資料仍保留在這台裝置'); });
  }

  function afterLogin() {
    Store.setSupa({ firstSyncDone: null });
    return syncNow();
  }

  function pull(s) {
    return api('/rest/v1/user_data?select=data,updated_at&user_id=eq.' + encodeURIComponent(s.user.id), {
      headers: { Authorization: 'Bearer ' + s.access_token }
    }).then(function (rows) { return rows && rows[0] ? rows[0].data : null; });
  }

  function push(s) {
    var d = Store.data;
    var payload = { schemaVersion: d.schemaVersion, updatedAt: d.updatedAt, watchlist: d.watchlist, settings: d.settings, alerts: d.alerts, drawings: d.drawings, lists: d.lists };
    return api('/rest/v1/user_data?on_conflict=user_id', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + s.access_token, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: { user_id: s.user.id, data: payload, updated_at: new Date().toISOString() }
    });
  }

  /* 同步：先拿雲端，較新就採用；第一次登入時兩邊合併；再把結果傳上去 */
  function syncNow() {
    if (!configured() || !session() || busy) return Promise.resolve();
    busy = true;
    emit('同步中…');
    return validToken().then(function (s) {
      return pull(s).then(function (remote) {
        var first = !cfg().firstSyncDone;
        if (remote) Store.applyRemote(remote, first);
        Store.setSupa({ firstSyncDone: true });
        if (!remote || first || (Store.data.updatedAt || 0) > (remote.updatedAt || 0)) return push(s);
      });
    }).then(function () {
      busy = false;
      emit('已同步 ' + new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }));
    }, function (e) {
      busy = false;
      emit('同步失敗：' + e.message);
    });
  }

  // 本機有改動就排程上傳（2 秒內的多次修改合成一次）
  Store.onChange(function (d, opts) {
    if (opts.fromRemote || !configured() || !session()) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(syncNow, 2000);
  });

  // 回到 App 時拉一次雲端
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') syncNow();
  });

  window.Sync = {
    configured: configured,
    session: session,
    setConfig: function (url, anonKey) {
      Store.setSupa({ url: cleanUrl(url) || null, anonKey: String(anonKey || '').trim() || null });
    },
    signUp: signUp, signIn: signIn, signOut: signOut, syncNow: syncNow,
    onMessage: function (fn) { listeners.push(fn); },
    get lastMessage() { return lastMsg; }
  };
})();
