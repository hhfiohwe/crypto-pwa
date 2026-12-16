/* 訂單流資料庫（IndexedDB）：把每分鐘的逐筆成交統計、爆倉紀錄存在這台裝置，
 * 下次打開 App 還在，足跡圖的歷史會越用越長。
 * 只保留最近 48 小時，舊的自動清掉，避免佔滿手機空間。
 * 這個資料庫和自選清單、設定（localStorage）是分開的，清掉它不會影響自選清單和設定。
 */
(function () {
  'use strict';

  var DB_NAME = 'cpwa-flow';
  var DB_VER = 1;
  var KEEP_SEC = 48 * 3600;

  var dbp = null;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve) {
      if (typeof indexedDB === 'undefined') return resolve(null);
      var req;
      try { req = indexedDB.open(DB_NAME, DB_VER); } catch (e) { return resolve(null); }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('min')) {
          var s = db.createObjectStore('min', { keyPath: 'id' });
          s.createIndex('pm', ['pair', 'm']);
          s.createIndex('m', 'm');
        }
        if (!db.objectStoreNames.contains('liq')) {
          var l = db.createObjectStore('liq', { keyPath: 'id' });
          l.createIndex('pt', ['pair', 't']);
          l.createIndex('t', 't');
        }
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { resolve(null); };
      req.onblocked = function () { resolve(null); };
      setTimeout(function () { resolve(null); }, 5000);
    });
    return dbp;
  }

  function tx(store, mode, fn) {
    return open().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        var t;
        try { t = db.transaction(store, mode); } catch (e) { return resolve(null); }
        var out = fn(t.objectStore(store));
        t.oncomplete = function () { resolve(out && out.value !== undefined ? out.value : out); };
        t.onerror = function () { resolve(null); };
        t.onabort = function () { resolve(null); };
      });
    });
  }

  function putMany(store, recs) {
    if (!recs.length) return Promise.resolve();
    return tx(store, 'readwrite', function (s) { recs.forEach(function (r) { s.put(r); }); });
  }

  function rangeByPair(store, index, pair, since) {
    return tx(store, 'readonly', function (s) {
      var out = { value: [] };
      var range = IDBKeyRange.bound([pair, since], [pair, Infinity]);
      var req = s.index(index).openCursor(range);
      req.onsuccess = function () {
        var c = req.result;
        if (c) { out.value.push(c.value); c.continue(); }
      };
      return out;
    }).then(function (v) { return v || []; });
  }

  // 3.2：所有幣的爆倉紀錄（全市場爆倉統計用）
  function liqsSince(sinceMs) {
    return tx('liq', 'readonly', function (s) {
      var out = { value: [] };
      var req = s.index('t').openCursor(IDBKeyRange.lowerBound(sinceMs));
      req.onsuccess = function () {
        var c = req.result;
        if (c) { out.value.push(c.value); c.continue(); }
      };
      return out;
    }).then(function (v) { return v || []; });
  }

  function getMeta(id) {
    return tx('meta', 'readonly', function (s) {
      var out = { value: null };
      var r = s.get(id);
      r.onsuccess = function () { out.value = r.result ? r.result.v : null; };
      return out;
    });
  }
  function putMeta(id, v) { return putMany('meta', [{ id: id, v: v }]); }

  function prune() {
    var cut = Math.floor(Date.now() / 1000) - KEEP_SEC;
    var del = function (store, index, cutVal) {
      return tx(store, 'readwrite', function (s) {
        var req = s.index(index).openCursor(IDBKeyRange.upperBound(cutVal, true));
        req.onsuccess = function () { var c = req.result; if (c) { c.delete(); c.continue(); } };
      });
    };
    return Promise.all([del('min', 'm', cut), del('liq', 't', cut * 1000)]);
  }

  window.FlowDB = {
    KEEP_SEC: KEEP_SEC,
    open: open,
    putMinutes: function (recs) { return putMany('min', recs); },
    getMinutes: function (pair, sinceSec) { return rangeByPair('min', 'pm', pair, sinceSec); },
    putLiqs: function (recs) { return putMany('liq', recs); },
    getLiqs: function (pair, sinceMs) { return rangeByPair('liq', 'pt', pair, sinceMs); },
    getAllLiqs: liqsSince,
    getMeta: getMeta,
    putMeta: putMeta,
    prune: prune
  };
})();
