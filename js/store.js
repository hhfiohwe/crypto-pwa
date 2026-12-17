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
  var SCHEMA_VERSION = 3;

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
        colorMode: 'gr',          // bw 黑白 / gr 綠漲紅跌 / rg 紅漲綠跌（3.1 起預設綠漲紅跌）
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
        alertSound: true,
        // 3.0 新增
        activeList: 'main',       // 目前看的清單：main = 原本的「自選」，其他是 lists 裡的 id
        mainListName: '自選',
        watchSort: 'manual',      // manual 自訂 / chgDesc 漲幅 / chgAsc 跌幅 / name 名稱
        chartType: 'candle',      // candle hollow bar line area baseline heikin renko range linebreak
        scaleMode: 'normal',      // normal 一般 / log 對數 / percent 百分比 / indexed 以 100 為基準
        invertScale: false,
        renkoBox: 0,              // 磚形圖每塊大小，0 = 自動（ATR）
        rangePct: 0,              // 範圍 K 每根的價格範圍（%），0 = 自動
        compare: [],              // 疊加比較的幣，例如 ['ETH/USDT']
        studies: [],              // 指標庫裡加入的指標
        layout: {                 // 多圖版面
          count: 1, active: 0,
          sync: { symbol: false, tf: false, crosshair: true, time: false },
          charts: [
            { symbol: 'ETH/USDT', tf: '1h', exchange: 'combined', type: 'candle' },
            { symbol: 'BTC/USDT', tf: '4h', exchange: 'combined', type: 'candle' },
            { symbol: 'SOL/USDT', tf: '1h', exchange: 'combined', type: 'candle' }
          ]
        },
        drawColor: '#e8e8e8',
        hideDrawings: false,
        screener: { ex: 'binance', quote: 'USDT', minVol: 1000000, chgMin: '', chgMax: '', minRange: '', priceMin: '', priceMax: '', excludeLev: true, sort: 'quoteVol', dir: -1, tf: '1h', rsiMin: '', rsiMax: '', maPos: '', maLen: 50 }
      },
      alerts: [],     // 價格、大單、爆倉警報
      drawings: {},   // 畫線，依交易對分開存：{ 'BTC/USDT': [...] }
      lists: []       // 3.0：其他自選清單 [{id, name, items:[{base, quote}]}]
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
    },
    // 2 -> 3：加入多份清單、多圖版面、指標庫（原本的清單、設定、警報、畫線原封不動）
    2: function (d) {
      d.schemaVersion = 3;
      if (!Array.isArray(d.lists)) d.lists = [];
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
    d.lists = sanitizeLists(d.lists);
    var st = d.settings;
    st.layout = fillLayout(st.layout, def.settings.layout);
    st.screener = Object.assign({}, def.settings.screener, st.screener && typeof st.screener === 'object' ? st.screener : {});
    st.studies = sanitizeStudies(st.studies);
    st.compare = Array.isArray(st.compare) ? st.compare.filter(function (k) { return typeof k === 'string' && /^[A-Z0-9]{1,15}\/[A-Z0-9]{2,8}$/.test(k); }).slice(0, 3) : [];
    if (CHART_TYPES.indexOf(st.chartType) < 0) st.chartType = 'candle';
    if (SCALES.indexOf(st.scaleMode) < 0) st.scaleMode = 'normal';
    if (st.activeList !== 'main' && !d.lists.some(function (l) { return l.id === st.activeList; })) st.activeList = 'main';
    if (typeof st.mainListName !== 'string' || !st.mainListName.trim()) st.mainListName = '自選';
    st.mainListName = st.mainListName.slice(0, 20);
    if (!/^#[0-9a-f]{6}$/i.test(st.drawColor)) st.drawColor = '#e8e8e8';
    if (typeof d.updatedAt !== 'number') d.updatedAt = 0;
    return d;
  }
  var CHART_TYPES = ['candle', 'hollow', 'bar', 'line', 'area', 'baseline', 'heikin', 'renko', 'range', 'linebreak'];
  var SCALES = ['normal', 'log', 'percent', 'indexed'];
  var TFS = ['1s', '5s', '15s', '30s', '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '12h', '1d', '1w'];
  function fillLayout(l, def) {
    l = l && typeof l === 'object' ? l : {};
    var out = { count: [1, 2, 3, 4].indexOf(l.count) >= 0 ? l.count : 1, active: Math.max(0, Math.min(3, parseInt(l.active, 10) || 0)),
      sync: Object.assign({}, def.sync, l.sync && typeof l.sync === 'object' ? l.sync : {}), charts: [] };
    for (var i = 0; i < 3; i++) {
      var c = Array.isArray(l.charts) && l.charts[i] && typeof l.charts[i] === 'object' ? l.charts[i] : {};
      var dc = def.charts[i];
      out.charts.push({
        symbol: typeof c.symbol === 'string' && /^[A-Z0-9]{1,15}\/[A-Z0-9]{2,8}$/.test(c.symbol) ? c.symbol : dc.symbol,
        tf: TFS.indexOf(c.tf) >= 0 ? c.tf : dc.tf,
        exchange: ['combined', 'binance', 'okx', 'bybit'].indexOf(c.exchange) >= 0 ? c.exchange : dc.exchange,
        type: CHART_TYPES.indexOf(c.type) >= 0 ? c.type : dc.type
      });
    }
    if (out.active >= out.count) out.active = 0;
    return out;
  }
  function sanitizeStudies(list) {
    if (!Array.isArray(list)) return [];
    var seen = {}, out = [];
    list.forEach(function (st) {
      if (!st || typeof st !== 'object' || typeof st.id !== 'string' || seen[st.id] || typeof st.type !== 'string') return;
      if (!/^[a-z0-9]{1,20}$/.test(st.type) || !/^[A-Za-z0-9_-]{1,24}$/.test(st.id)) return;
      var o = { id: st.id, type: st.type, params: {} };
      if (st.params && typeof st.params === 'object') Object.keys(st.params).slice(0, 12).forEach(function (k) { if (/^[a-z0-9]{1,12}$/i.test(k) && isFinite(+st.params[k])) o.params[k] = +st.params[k]; });
      if (typeof st.src === 'string' && /^(close|open|high|low|hl2|hlc3|ohlc4|volume|st:[A-Za-z0-9_-]{1,24}:\d)$/.test(st.src)) o.src = st.src;
      if (typeof st.expr === 'string') o.expr = st.expr.slice(0, 3000);
      if (typeof st.name === 'string') o.name = st.name.slice(0, 30);
      if (typeof st.overlay === 'boolean') o.overlay = st.overlay;
      if (typeof st.color === 'string' && /^#[0-9a-f]{6}$/i.test(st.color)) o.color = st.color;
      if (st.hidden === true) o.hidden = true;
      seen[st.id] = true;
      out.push(o);
    });
    // 來源指向不存在（或後面）的指標時改回收盤價
    var ids = {};
    out.forEach(function (o) { if (o.src && /^st:/.test(o.src) && !ids[o.src.split(':')[1]]) o.src = 'close'; ids[o.id] = true; });
    return out.slice(0, 20);
  }
  function sanitizeLists(lists) {
    if (!Array.isArray(lists)) return [];
    var seen = { main: true }, out = [];
    lists.forEach(function (l) {
      if (!l || typeof l !== 'object' || typeof l.id !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(l.id) || seen[l.id]) return;
      seen[l.id] = true;
      out.push({ id: l.id, name: String(l.name || '清單').slice(0, 20) || '清單', items: sanitizeWatchlist(Array.isArray(l.items) ? l.items : []).slice(0, 200) });
    });
    return out.slice(0, 20);
  }
  function mergeLists(a, b) {
    var out = a.map(function (l) { return { id: l.id, name: l.name, items: l.items.slice() }; });
    b.forEach(function (l) {
      var mine = out.find(function (x) { return x.id === l.id; });
      if (mine) mine.items = sanitizeWatchlist(mine.items.concat(l.items));
      else out.push({ id: l.id, name: l.name, items: l.items.slice() });
    });
    return sanitizeLists(out);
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
  var DRAW_TYPES = ['hline', 'trend', 'ray', 'rect', 'fib',
    // 3.0 新增
    'vline', 'hray', 'xline', 'arrow', 'channel', 'fibext', 'pitchfork', 'measure', 'long', 'short', 'text'];
  var ONE_PT = ['hline', 'vline', 'hray', 'text'], THREE_PT = ['channel', 'fibext', 'pitchfork', 'long', 'short'];
  // 3.3 起畫線工具改由 draw.js 定義（約 80 種）。舊版的 16 種照舊認得；
  // 萬一 draw.js 沒載入，也不會把新種類的線刪掉，只檢查基本格式。
  function sanitizeDrawings(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object') return out;
    var D = typeof window !== 'undefined' && window.Draw && window.Draw.valid ? window.Draw : null;
    var pt = function (q) { return q && isFinite(q.t) && isFinite(q.p); };
    Object.keys(obj).forEach(function (k) {
      if (!Array.isArray(obj[k])) return;
      var arr = obj[k].filter(function (d) {
        if (!d || typeof d !== 'object' || !d.id || typeof d.type !== 'string') return false;
        if (D) { if (!D.valid(d)) return false; }
        else {
          if (DRAW_TYPES.indexOf(d.type) >= 0) {
            if (!pt(d.a)) return false;
            if (ONE_PT.indexOf(d.type) < 0 && !pt(d.b)) return false;
            if (THREE_PT.indexOf(d.type) >= 0 && !pt(d.c)) return false;
            if (d.type === 'text' && (typeof d.text !== 'string' || !d.text.trim())) return false;
          } else if (!/^[a-z0-9]{1,20}$/.test(d.type) || !pt(d.a)) return false;
          if (d.m !== undefined && (!Array.isArray(d.m) || !d.m.every(pt))) return false;
        }
        if (d.text !== undefined) d.text = String(d.text).slice(0, 300);
        if (d.color !== undefined && !/^#[0-9a-f]{6}$/i.test(d.color)) delete d.color;
        if (d.w !== undefined && !(d.w >= 0.5 && d.w <= 6)) delete d.w;
        if (d.dash !== undefined && ['s', 'd', 'o'].indexOf(d.dash) < 0) delete d.dash;
        if (d.fill !== undefined && !(d.fill >= 0 && d.fill <= 1)) delete d.fill;
        if (d.ext !== undefined && ['n', 'r', 'l', 'b'].indexOf(d.ext) < 0) delete d.ext;
        if (d.lv !== undefined && (typeof d.lv !== 'string' || d.lv.length > 160)) delete d.lv;
        if (d.size !== undefined && !(d.size >= 8 && d.size <= 60)) delete d.size;
        if (d.locked !== undefined && d.locked !== true) delete d.locked;
        if (d.hidden !== undefined && d.hidden !== true) delete d.hidden;
        if (Array.isArray(d.m) && d.m.length > 2000) d.m = d.m.slice(0, 2000);
        return true;
      }).slice(-300);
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
      drawings: JSON.parse(JSON.stringify(data.drawings)),
      lists: JSON.parse(JSON.stringify(data.lists))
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
      drawings: obj.drawings || {},
      lists: obj.lists || []
    });
    // 匯入前，先把現在的資料另存一份，萬一要找回
    safeSet(DATA_KEY + ':before-import', JSON.stringify(data));
    if (mode === 'replace') {
      data.watchlist = incoming.watchlist;
      data.settings = incoming.settings;
      data.alerts = incoming.alerts;
      data.drawings = incoming.drawings;
      if (Array.isArray(obj.lists)) data.lists = incoming.lists;
    } else {
      data.lists = mergeLists(data.lists, incoming.lists);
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

  // 舊版 App 上傳的設定沒有 3.0 的欄位（版面、指標庫…）：保留本機的，不要被預設值蓋掉
  var NEW_SETTING_KEYS = ['activeList', 'mainListName', 'watchSort', 'chartType', 'scaleMode', 'invertScale', 'renkoBox', 'rangePct', 'compare', 'studies', 'layout', 'drawColor', 'hideDrawings', 'screener', 'drawFav', 'drawRecent', 'drawMagnet', 'drawStay', 'studyFav', 'studyRecent', 'tfFav', 'snow', 'railOpen'];
  function keepNewSettings(rs, remoteRaw) {
    var raw = remoteRaw && remoteRaw.settings && typeof remoteRaw.settings === 'object' ? remoteRaw.settings : {};
    NEW_SETTING_KEYS.forEach(function (k) { if (raw[k] === undefined && data.settings[k] !== undefined) rs[k] = data.settings[k]; });
    if (rs.activeList !== 'main' && !data.lists.concat(Array.isArray(remoteRaw && remoteRaw.lists) ? remoteRaw.lists : []).some(function (l) { return l && l.id === rs.activeList; })) rs.activeList = 'main';
    return rs;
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
    sanitizeStudies: sanitizeStudies,
    sanitizeLists: sanitizeLists,
    CHART_TYPES: CHART_TYPES, SCALES: SCALES,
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
      var snap = function () { return JSON.stringify({ w: data.watchlist, s: data.settings, a: data.alerts, d: data.drawings, l: data.lists }); };
      var remoteHasLists = remote && Array.isArray(remote.lists);
      var before = snap();
      var remoteNewer = (r.updatedAt || 0) > (data.updatedAt || 0);
      // 舊版 App 上傳的雲端資料沒有警報和畫線，這時保留本機的，不要清掉
      var remoteHasExtra = remote && (Array.isArray(remote.alerts) || (remote.drawings && typeof remote.drawings === 'object'));
      if (merge) {
        data.watchlist = sanitizeWatchlist(data.watchlist.concat(r.watchlist));
        data.alerts = sanitizeAlerts(mergeById(data.alerts, r.alerts));
        data.drawings = sanitizeDrawings(mergeDrawings(data.drawings, r.drawings));
        data.lists = mergeLists(data.lists, r.lists);
        if (remoteNewer) data.settings = keepNewSettings(r.settings, remote);
      } else if (remoteNewer) {
        safeSet(DATA_KEY + ':before-sync', JSON.stringify(data));
        data.watchlist = r.watchlist;
        data.settings = keepNewSettings(r.settings, remote);
        if (remoteHasExtra) { data.alerts = r.alerts; data.drawings = r.drawings; }
        // 舊版 App 上傳的資料沒有其他清單：保留本機的
        if (remoteHasLists) data.lists = r.lists;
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
