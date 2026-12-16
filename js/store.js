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
  var SCHEMA_VERSION = 2;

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
        indicators: {
          ma: true, volume: true, rsi: false, macd: false,
          // 2.0 新增：訂單流與合約資料
          footprint: false, delta: false, cvd: false, vprofile: false,
          heatmap: false, bubbles: false, liq: false, oi: false
        },
        maPeriods: [7, 25, 99],
        lastSymbol: 'BTC/USDT',
        flow: {
          fpMode: 'bidask',   // 足跡格子顯示：bidask 主動賣×主動買 / delta / volume
          imbalance: 3,       // 失衡倍數
          bigMin: 0,          // 大單門檻（計價幣金額），0 = 自動
          vpMode: 'visible',  // 成交量分佈：visible 畫面範圍 / session 今天
          vaPct: 70,          // 價值區百分比
          heatGain: 1,        // 熱力圖亮度
          tapeMin: 0,         // 逐筆成交最小金額
          domStep: 0          // 盤口格距倍數，0 = 自動
        },
        alertSound: true
      },
      alerts: [],     // 價格、大單、爆倉警報
      drawings: {}    // 畫線，依交易對分開存：{ 'BTC/USDT': [...] }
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
    },
    // 1 -> 2：加入警報、畫線、訂單流設定（原本的清單和設定原封不動）
    1: function (d) {
      d.schemaVersion = 2;
      if (!Array.isArray(d.alerts)) d.alerts = [];
      if (!d.drawings || typeof d.drawings !== 'object') d.drawings = {};
      return d;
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
    d.settings.flow = Object.assign({}, def.settings.flow, d.settings.flow || {});
    if (typeof d.settings.alertSound !== 'boolean') d.settings.alertSound = true;
    d.alerts = sanitizeAlerts(d.alerts);
    d.drawings = sanitizeDrawings(d.drawings);
    if (typeof d.updatedAt !== 'number') d.updatedAt = 0;
    return d;
  }

  function sanitizeAlerts(list) {
    if (!Array.isArray(list)) return [];
    var seen = {};
    return list.filter(function (a) {
      if (!a || typeof a !== 'object' || !a.id || seen[a.id]) return false;
      if (['price', 'big', 'liq'].indexOf(a.kind) < 0) return false;
      if (!(+a.value > 0)) return false;
      seen[a.id] = true;
      return true;
    }).slice(0, 200);
  }
  var DRAW_TYPES = ['hline', 'trend', 'ray', 'rect', 'fib'];
  function sanitizeDrawings(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object') return out;
    Object.keys(obj).forEach(function (k) {
      if (!Array.isArray(obj[k])) return;
      var arr = obj[k].filter(function (d) {
        return d && d.id && DRAW_TYPES.indexOf(d.type) >= 0 && d.a && isFinite(d.a.t) && isFinite(d.a.p) &&
          (d.type === 'hline' || (d.b && isFinite(d.b.t) && isFinite(d.b.p)));
      }).slice(0, 300);
      if (arr.length) out[k] = arr;
    });
    return out;
  }
  function mergeById(a, b) {
    var seen = {}, out = [];
    a.concat(b).forEach(function (x) { if (x && x.id && !seen[x.id]) { seen[x.id] = true; out.push(x); } });
    return out;
  }
  function mergeDrawings(a, b) {
    var out = {};
    Object.keys(a).concat(Object.keys(b)).forEach(function (k) { out[k] = mergeById(a[k] || [], b[k] || []); });
    return out;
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
      settings: JSON.parse(JSON.stringify(data.settings)),
      alerts: JSON.parse(JSON.stringify(data.alerts)),
      drawings: JSON.parse(JSON.stringify(data.drawings))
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
      settings: obj.settings || {},
      alerts: obj.alerts || [],
      drawings: obj.drawings || {}
    });
    // 匯入前，先把現在的資料另存一份，萬一要找回
    safeSet(DATA_KEY + ':before-import', JSON.stringify(data));
    if (mode === 'replace') {
      data.watchlist = incoming.watchlist;
      data.settings = incoming.settings;
      data.alerts = incoming.alerts;
      data.drawings = incoming.drawings;
    } else {
      data.watchlist = sanitizeWatchlist(data.watchlist.concat(incoming.watchlist));
      data.alerts = sanitizeAlerts(mergeById(data.alerts, incoming.alerts));
      data.drawings = sanitizeDrawings(mergeDrawings(data.drawings, incoming.drawings));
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
    sanitizeAlerts: sanitizeAlerts,
    sanitizeDrawings: sanitizeDrawings,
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
      var snap = function () { return JSON.stringify({ w: data.watchlist, s: data.settings, a: data.alerts, d: data.drawings }); };
      var before = snap();
      var remoteNewer = (r.updatedAt || 0) > (data.updatedAt || 0);
      // 舊版 App 上傳的雲端資料沒有警報和畫線，這時保留本機的，不要清掉
      var remoteHasExtra = remote && (Array.isArray(remote.alerts) || (remote.drawings && typeof remote.drawings === 'object'));
      if (merge) {
        data.watchlist = sanitizeWatchlist(data.watchlist.concat(r.watchlist));
        data.alerts = sanitizeAlerts(mergeById(data.alerts, r.alerts));
        data.drawings = sanitizeDrawings(mergeDrawings(data.drawings, r.drawings));
        if (remoteNewer) data.settings = r.settings;
      } else if (remoteNewer) {
        safeSet(DATA_KEY + ':before-sync', JSON.stringify(data));
        data.watchlist = r.watchlist;
        data.settings = r.settings;
        if (remoteHasExtra) { data.alerts = r.alerts; data.drawings = r.drawings; }
      } else {
        return false;
      }
      data.updatedAt = Math.max(r.updatedAt || 0, data.updatedAt || 0);
      var changed = before !== snap();
      save({ keepTime: true, fromRemote: true });
      return changed;
    }
  };
})();
