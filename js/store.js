/* 本機資料儲存：自選清單與設定。
 * 規則：
 * 1. 資料有版本號（schemaVersion），新版程式只會「升級」舊資料，不會清掉。
 * 2. 讀不懂的資料會先另存一份備份，再用預設值，不會直接丟掉。
 * 3. 交易所金鑰另外存在 KEYS_KEY，不會被匯出、也不會同步上雲端。
 */
(function () {
  'use strict';

  var DATA_KEY = 'cpwa:data';
  var KEYS_KEY = 'cpwa:exkeys';
  var SUPA_KEY = 'cpwa:supabase';
  var SCHEMA_VERSION = 1;

  function defaultData() {
    return {
      schemaVersion: SCHEMA_VERSION,
      updatedAt: 0,
      watchlist: [
        { base: 'BTC', quote: 'USDT' },
        { base: 'ETH', quote: 'USDT' },
        { base: 'SOL', quote: 'USDT' }
      ],
      settings: {
        colorMode: 'bw',          // bw 黑白 / gr 綠漲紅跌 / rg 紅漲綠跌
        chartExchange: 'combined',// combined / binance / okx / bybit
        timeframe: '15m',
        indicators: { ma: true, volume: true, rsi: false, macd: false },
        maPeriods: [7, 25, 99],
        lastSymbol: 'BTC/USDT'
      }
    };
  }

  // 依版本一步一步升級。未來新增欄位時，在這裡加一個步驟。
  var MIGRATIONS = {
    // 0 -> 1：最早沒有版本號的資料
    0: function (d) {
      var def = defaultData();
      var out = {
        schemaVersion: 1,
        updatedAt: d.updatedAt || 0,
        watchlist: Array.isArray(d.watchlist) ? d.watchlist : def.watchlist,
        settings: Object.assign({}, def.settings, d.settings || {})
      };
      return out;
    }
  };

  function migrate(d) {
    if (!d || typeof d !== 'object') return defaultData();
    var v = typeof d.schemaVersion === 'number' ? d.schemaVersion : 0;
    if (v > SCHEMA_VERSION) {
      // 比程式還新的資料（例如在別台裝置用了新版）：保留原樣，只補缺的欄位。
      return fillDefaults(d);
    }
    while (v < SCHEMA_VERSION) {
      if (!MIGRATIONS[v]) break;
      d = MIGRATIONS[v](d);
      v = d.schemaVersion;
    }
    return fillDefaults(d);
  }

  function fillDefaults(d) {
    var def = defaultData();
    d.watchlist = sanitizeWatchlist(Array.isArray(d.watchlist) ? d.watchlist : def.watchlist);
    d.settings = Object.assign({}, def.settings, d.settings || {});
    d.settings.indicators = Object.assign({}, def.settings.indicators, d.settings.indicators || {});
    if (!Array.isArray(d.settings.maPeriods) || !d.settings.maPeriods.length) d.settings.maPeriods = def.settings.maPeriods.slice();
    d.settings.maPeriods = d.settings.maPeriods.map(function (n) { return Math.max(1, Math.min(500, parseInt(n, 10) || 1)); }).slice(0, 3);
    if (typeof d.updatedAt !== 'number') d.updatedAt = 0;
    return d;
  }

  function sanitizeWatchlist(list) {
    var seen = {};
    var out = [];
    list.forEach(function (it) {
      if (!it) return;
      var base = String(it.base || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      var quote = String(it.quote || 'USDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!base || !quote) return;
      var k = base + '/' + quote;
      if (seen[k]) return;
      seen[k] = true;
      out.push({ base: base, quote: quote });
    });
    return out;
  }

  function safeGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSet(key, val) {
    try { localStorage.setItem(key, val); return true; } catch (e) { console.warn('儲存失敗', e); return false; }
  }

  function load() {
    var raw = safeGet(DATA_KEY);
    if (!raw) return defaultData();
    try {
      return migrate(JSON.parse(raw));
    } catch (e) {
      // 讀不懂：另存原始內容，不丟掉
      safeSet(DATA_KEY + ':unreadable:' + Date.now(), raw);
      return defaultData();
    }
  }

  var data = load();
  var listeners = [];

  function save(opts) {
    if (!opts || !opts.keepTime) data.updatedAt = Date.now();
    safeSet(DATA_KEY, JSON.stringify(data));
    listeners.forEach(function (fn) { try { fn(data, opts || {}); } catch (e) { console.error(e); } });
  }

  // 第一次開啟時寫入一次，之後就有版本號了
  if (!safeGet(DATA_KEY)) save({ keepTime: true });
  else safeSet(DATA_KEY, JSON.stringify(data));

  // 請瀏覽器盡量不要清掉資料（iOS 加入主畫面後本來就不會自動清）
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}

  /* ---------- 備份 ---------- */
  function exportBackup() {
    return {
      app: 'crypto-pwa',
      kind: 'backup',
      exportedAt: new Date().toISOString(),
      schemaVersion: data.schemaVersion,
      watchlist: JSON.parse(JSON.stringify(data.watchlist)),
      settings: JSON.parse(JSON.stringify(data.settings))
      // 注意：交易所金鑰與 Supabase 設定刻意不放進備份
    };
  }

  // mode: 'merge'（合併：保留現有清單，加入備份裡沒有的幣）或 'replace'（以備份取代清單與設定）
  function importBackup(obj, mode) {
    if (!obj || typeof obj !== 'object' || obj.app !== 'crypto-pwa' || !Array.isArray(obj.watchlist)) {
      throw new Error('這不是本 App 的備份檔');
    }
    var incoming = migrate({
      schemaVersion: typeof obj.schemaVersion === 'number' ? obj.schemaVersion : 0,
      watchlist: obj.watchlist,
      settings: obj.settings || {}
    });
    // 匯入前，先把現在的資料另存一份，萬一要找回
    safeSet(DATA_KEY + ':before-import', JSON.stringify(data));
    if (mode === 'replace') {
      data.watchlist = incoming.watchlist;
      data.settings = incoming.settings;
    } else {
      data.watchlist = sanitizeWatchlist(data.watchlist.concat(incoming.watchlist));
    }
    save();
    return { count: incoming.watchlist.length };
  }

  /* ---------- 交易所金鑰（只存在這台裝置） ---------- */
  function getKeys() {
    try { return JSON.parse(safeGet(KEYS_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function setKeys(exchange, keys) {
    var all = getKeys();
    if (keys) all[exchange] = keys; else delete all[exchange];
    safeSet(KEYS_KEY, JSON.stringify(all));
  }

  /* ---------- Supabase 設定與登入狀態（只存在這台裝置） ---------- */
  function getSupa() {
    try { return JSON.parse(safeGet(SUPA_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function setSupa(patch) {
    var cur = getSupa();
    Object.keys(patch).forEach(function (k) {
      if (patch[k] === null) delete cur[k]; else cur[k] = patch[k];
    });
    safeSet(SUPA_KEY, JSON.stringify(cur));
    return cur;
  }

  window.Store = {
    SCHEMA_VERSION: SCHEMA_VERSION,
    get data() { return data; },
    save: save,
    onChange: function (fn) { listeners.push(fn); },
    migrate: migrate,
    sanitizeWatchlist: sanitizeWatchlist,
    exportBackup: exportBackup,
    importBackup: importBackup,
    getKeys: getKeys,
    setKeys: setKeys,
    getSupa: getSupa,
    setSupa: setSupa,
    // 雲端資料進來。
    // merge=true（這台裝置第一次登入）：清單取兩邊聯集，不刪任何一邊的幣；設定採用較新的一邊。
    // merge=false（之後的同步）：雲端比較新才採用雲端，採用前先把本機資料另存一份。
    applyRemote: function (remote, merge) {
      var r = migrate(JSON.parse(JSON.stringify(remote)));
      var before = JSON.stringify({ w: data.watchlist, s: data.settings });
      var remoteNewer = (r.updatedAt || 0) > (data.updatedAt || 0);
      if (merge) {
        data.watchlist = sanitizeWatchlist(data.watchlist.concat(r.watchlist));
        if (remoteNewer) data.settings = r.settings;
      } else if (remoteNewer) {
        safeSet(DATA_KEY + ':before-sync', JSON.stringify(data));
        data.watchlist = r.watchlist;
        data.settings = r.settings;
      } else {
        return false;
      }
      data.updatedAt = Math.max(r.updatedAt || 0, data.updatedAt || 0);
      var changed = before !== JSON.stringify({ w: data.watchlist, s: data.settings });
      save({ keepTime: true, fromRemote: true });
      return changed;
    }
  };
})();
