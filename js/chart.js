/* K 線圖畫面：使用 TradingView 開源的 Lightweight Charts（已放在 vendor 資料夾，離線也能載入）。
 * 2.0 起在 K 線上加畫：足跡圖、成交量分佈、掛單熱力圖、大單泡泡、爆倉、畫線、警報線，
 * 下方窗格可加 Delta、累積 Delta、未平倉量、爆倉量。另有行情回放。
 */
(function () {
  'use strict';
  /* 3.0：改成可以開好幾張圖（多圖版面）。window.ChartView 是第一張（主圖，訂單流只在這張），
   * ChartView.create() 再開其他張。另加：K 線種類、對數／百分比座標、疊加比較、指標庫、更多畫線、匯出。 */

  var LWC = window.LightweightCharts;
  var Ex = window.Exchanges;
  var Ind = window.Indicators;

  // 圖表上的時間顯示成手機的當地時間
  var TZ_SHIFT = -new Date().getTimezoneOffset() * 60;

  var COLORS = {
    bw: { up: '#ffffff', down: '#070d16', upBorder: '#ffffff', downBorder: '#9a9a9a', upWick: '#ffffff', downWick: '#9a9a9a', volUp: 'rgba(255,255,255,0.38)', volDown: 'rgba(255,255,255,0.16)',
          buyTxt: '#ffffff', sellTxt: '#9a9a9a', buyRGB: '255,255,255', sellRGB: '150,150,150', bodyDown: '#7a7a7a', heatRGB: '255,255,255' },
    gr: { up: '#20b26c', down: '#ef454a', upBorder: '#20b26c', downBorder: '#ef454a', upWick: '#20b26c', downWick: '#ef454a', volUp: 'rgba(32,178,108,0.42)', volDown: 'rgba(239,69,74,0.42)',
          buyTxt: '#3fd68b', sellTxt: '#ff6f73', buyRGB: '32,178,108', sellRGB: '239,69,74', bodyDown: '#ef454a', heatRGB: '255,150,70' },
    rg: { up: '#ef454a', down: '#20b26c', upBorder: '#ef454a', downBorder: '#20b26c', upWick: '#ef454a', downWick: '#20b26c', volUp: 'rgba(239,69,74,0.42)', volDown: 'rgba(32,178,108,0.42)',
          buyTxt: '#ff6f73', sellTxt: '#3fd68b', buyRGB: '239,69,74', sellRGB: '32,178,108', bodyDown: '#20b26c', heatRGB: '255,150,70' }
  };
  var MA_STYLE = [
    { color: '#ffffff', lineStyle: 0 },
    { color: '#b5b5b5', lineStyle: 2 },
    { color: '#7a7a7a', lineStyle: 1 }
  ];
  var TIME_TYPES = ['candle', 'hollow', 'bar', 'line', 'area', 'baseline', 'heikin'];
  var SCALE_MODE = { normal: 0, log: 1, percent: 2, indexed: 3 };
  var STUDY_COLORS = ['#f2c94c', '#56ccf2', '#bb6bd9', '#6fcf97', '#f2994a', '#eb5757', '#e0e0e0', '#9b9b9b'];
  var CMP_COLORS = ['#f2c94c', '#56ccf2', '#bb6bd9'];
  var FLOW_KEYS = ['footprint', 'delta', 'cvd', 'vprofile', 'heatmap', 'bubbles', 'liq', 'oi'];
  var FLOW_NAMES = { footprint: '足跡', delta: 'Delta', cvd: '累積Δ', vprofile: '分佈', heatmap: '熱力', bubbles: '大單', liq: '爆倉', oi: 'OI' };

  /* ---------- K 線轉換：平均 K、磚形、範圍 K、新價線 ---------- */
  function niceNum(x) {
    if (!(x > 0)) return 0;
    var e = Math.pow(10, Math.floor(Math.log(x) / Math.LN10)), f = x / e;
    return (f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.5 ? 2.5 : f < 7.5 ? 5 : 10) * e;
  }
  function atrOf(v, n) {
    if (v.length < 2) return v.length ? v[0].high - v[0].low : 0;
    var s = 0, k = 0;
    for (var i = Math.max(1, v.length - n); i < v.length; i++) {
      var pc = v[i - 1].close;
      s += Math.max(v[i].high - v[i].low, Math.abs(v[i].high - pc), Math.abs(v[i].low - pc)); k++;
    }
    return k ? s / k : 0;
  }
  function heikin(v) {
    var out = [], po, pc;
    for (var i = 0; i < v.length; i++) {
      var c = v[i], hc = (c.open + c.high + c.low + c.close) / 4;
      var ho = i ? (po + pc) / 2 : (c.open + c.close) / 2;
      out.push(Object.assign({}, c, { open: ho, close: hc, high: Math.max(c.high, ho, hc), low: Math.min(c.low, ho, hc), rawClose: c.close }));
      po = ho; pc = hc;
    }
    return out;
  }
  // 合成 K 線的時間必須一直往後，同一根原始 K 線裡長出好幾塊時，每塊往後推 1 秒
  function pushBar(out, t, o, h, l, cl, vol, src) {
    var last = out[out.length - 1];
    var tt = last && t <= last.time ? last.time + 1 : t;
    out.push({ time: tt, open: o, high: h, low: l, close: cl, volume: vol, srcTime: src });
  }
  function renko(v, box) {
    var out = [];
    if (!v.length || !(box > 0)) return out;
    var top = Math.round(v[0].close / box) * box, bot = top, vol = 0;
    for (var i = 0; i < v.length && out.length < 4000; i++) {
      var c = v[i]; vol += c.volume || 0;
      while (c.close >= top + box && out.length < 4000) { pushBar(out, c.time, top, top + box, top, top + box, vol, c.time); vol = 0; bot = top; top += box; }
      while (c.close <= bot - box && out.length < 4000) { pushBar(out, c.time, bot, bot, bot - box, bot - box, vol, c.time); vol = 0; top = bot; bot -= box; }
    }
    return out;
  }
  function rangeBars(v, R) {
    var out = [];
    if (!v.length || !(R > 0)) return out;
    var cur = { o: v[0].open, h: v[0].open, l: v[0].open }, vol = 0;
    function walk(target, t) {
      var guard = 0;
      while (guard++ < 500 && out.length < 4000) {
        if (target > cur.h) {
          if (target - cur.l >= R) { var p = cur.l + R; pushBar(out, t, cur.o, p, cur.l, p, vol, t); vol = 0; cur = { o: p, h: p, l: p }; continue; }
          cur.h = target;
        } else if (target < cur.l) {
          if (cur.h - target >= R) { var q = cur.h - R; pushBar(out, t, cur.o, cur.h, q, q, vol, t); vol = 0; cur = { o: q, h: q, l: q }; continue; }
          cur.l = target;
        }
        break;
      }
    }
    for (var i = 0; i < v.length; i++) {
      var c = v[i]; vol += c.volume || 0;
      var path = c.close >= c.open ? [c.open, c.low, c.high, c.close] : [c.open, c.high, c.low, c.close];
      path.forEach(function (pp) { walk(pp, c.time); });
    }
    return out;
  }
  function lineBreak(v, n) {
    var out = [];
    if (!v.length) return out;
    var lines = [], vol = 0, start = v[0].open;
    for (var i = 0; i < v.length && out.length < 4000; i++) {
      var c = v[i]; vol += c.volume || 0;
      if (!lines.length) {
        if (c.close !== start) { lines.push({ o: start, c: c.close }); pushBar(out, c.time, start, Math.max(start, c.close), Math.min(start, c.close), c.close, vol, c.time); vol = 0; }
        continue;
      }
      var last = lines.slice(-n), hi = -Infinity, lo = Infinity;
      last.forEach(function (L) { hi = Math.max(hi, L.o, L.c); lo = Math.min(lo, L.o, L.c); });
      var prev = lines[lines.length - 1], o = null;
      if (c.close > hi) o = Math.max(prev.o, prev.c);
      else if (c.close < lo) o = Math.min(prev.o, prev.c);
      if (o === null) continue;
      lines.push({ o: o, c: c.close });
      pushBar(out, c.time, o, Math.max(o, c.close), Math.min(o, c.close), c.close, vol, c.time);
      vol = 0;
    }
    return out;
  }

  function precisionFor(p) {
    if (!p || !isFinite(p)) return 2;
    if (p >= 1000) return 2;
    if (p >= 10) return 3;
    if (p >= 1) return 4;
    if (p >= 0.01) return 6;
    return 8;
  }

  function makeChart(isMain) {
  var state = {
    isMain: isMain, crossFns: [], rangeFns: [], syncing: 0, cmp: {}, cmpStreams: [], stSeries: {}, studyRes: null, raw: [],
    el: null, legendEl: null, noteEl: null,
    chart: null, series: {}, streams: [], layers: {}, alertLines: [],
    opts: null, byEx: {}, full: [], view: [], tArr: [], main: null, used: [],
    token: 0, pending: false, agg: null, timer: null,
    tool: { mode: null, pts: [], hover: null, sel: null, drag: null, justDragged: 0, aim: null, loupe: null }, drawEdit: false,
    replay: { active: false, idx: 0, playing: false, speed: 1, timer: null },
    vp: null, vpKey: '', vpAt: 0,
    listeners: []
  };

  function mount(chartEl, legendEl, noteEl) {
    state.el = chartEl; state.legendEl = legendEl; state.noteEl = noteEl;
    bindDrag(chartEl);
  }
  function emit() { state.listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

  function closeStreams() {
    state.streams.forEach(function (s) { s.close(); });
    state.streams = [];
    state.cmpStreams.forEach(function (s) { s.close(); });
    state.cmpStreams = [];
  }

  function destroyChart() {
    if (state.chart) { state.chart.remove(); state.chart = null; }
    state.series = {}; state.layers = {}; state.alertLines = []; state.stSeries = {};
  }

  function setNote(html) { if (state.noteEl) state.noteEl.innerHTML = html; }
  function tfSec() { return Ex.TF[state.opts.tf].sec; }
  function flowExs() { return state.opts.exchange === 'combined' ? Ex.LIST.slice() : [state.opts.exchange]; }
  function pairKey() { return state.opts.base + '/' + state.opts.quote; }
  function anyFlowInd(o) { var i = o.indicators; return i.footprint || i.delta || i.cvd || i.vprofile || i.bubbles; }
  function timeBased() { return TIME_TYPES.indexOf(state.opts.chartType) >= 0; }

  /* 整理開圖選項：秒級只有幣安有；訂單流只在主圖、而且只配一般時間軸的 K 線 */
  function normalize(opts) {
    var o = Object.assign({}, opts);
    o.indicators = Object.assign({}, opts.indicators || {});
    if (!Ex.TF[o.tf]) o.tf = '1h';
    if (TIME_TYPES.indexOf(o.chartType) < 0 && ['renko', 'range', 'linebreak'].indexOf(o.chartType) < 0) o.chartType = 'candle';
    if (!SCALE_MODE.hasOwnProperty(o.scaleMode)) o.scaleMode = 'normal';
    o.compare = Array.isArray(o.compare) ? o.compare.slice(0, 3) : [];
    o.studies = Array.isArray(o.studies) ? o.studies : [];
    o.notes = [];
    var sec = !!Ex.TF[o.tf].seconds;
    if (sec && o.exchange !== 'binance') { o.notes.push('秒級 K 線只有幣安有，這張圖改用幣安的資料'); o.exchange = 'binance'; }
    var tb = TIME_TYPES.indexOf(o.chartType) >= 0;
    var off = [];
    FLOW_KEYS.forEach(function (k) {
      if (!o.indicators[k]) return;
      var ok = isMain && tb;
      if (k === 'vprofile') ok = tb;
      if ((k === 'footprint' || k === 'delta' || k === 'cvd' || k === 'bubbles') && (sec || o.tf === '1w')) ok = false;
      if (k === 'oi' && sec) ok = false;
      if (!ok) { o.indicators[k] = false; off.push(FLOW_NAMES[k]); }
    });
    if (off.length) o.notes.push(off.join('、') + '：' + (!tb ? '這種 K 線沒有固定時間，不能疊加' : !isMain ? '只在第一張圖顯示' : '這個週期不支援'));
    if (o.compare.length && !tb) { o.notes.push('疊加比較只能用在一般時間軸的 K 線'); o.compare = []; }
    return o;
  }

  /* 開圖。opts: {base, quote, exchange, tf, indicators, maPeriods, colorMode, flow, chartType, scaleMode, invertScale, compare, studies, renkoBox, rangePct} */
  function show(opts) {
    var token = ++state.token;
    closeStreams();
    stopReplay(true);
    opts = normalize(opts);
    state.opts = opts;
    state.cmp = {};
    state.byEx = {};
    state.histOk = {};
    state.errors = {};
    state.vp = null; state.vpKey = '';
    setNote('載入中…');
    // 訂單流、掛單簿、合約資料都跟著主圖這個幣
    if (isMain) {
      Flow.setPair(opts.base, opts.quote);
      Book.setPair(opts.base, opts.quote);
      Futures.setPair(opts.base, opts.quote);
    }
    var aggOk = isMain && !Ex.TF[opts.tf].seconds && opts.tf !== '1w' && TIME_TYPES.indexOf(opts.chartType) >= 0;
    state.agg = aggOk ? new Flow.Agg(flowExs(), Ex.TF[opts.tf].sec) : null;
    if (opts.indicators.oi) Futures.loadOI(opts.tf).then(function () { if (token === state.token) { refreshData(false); writeNote(); } });
    var exs = opts.exchange === 'combined' ? Ex.LIST.slice() : [opts.exchange];
    var errors = {};
    return Promise.all(exs.map(function (ex) {
      return Ex.fetchCandles(ex, opts.base, opts.quote, opts.tf, 500)
        .then(function (rows) { state.byEx[ex] = rows; if (rows.length) state.histOk[ex] = true; }, function (err) { errors[ex] = err; });
    })).then(function () {
      if (token !== state.token) return;
      state.errors = errors;
      recompute();
      build();
      writeNote();
      exs.forEach(function (ex) {
        state.streams.push(Ex.klineStream(ex, opts.base, opts.quote, opts.tf, function (c) { onLive(ex, c, token); }));
      });
      startTimer();
      loadCompare(token);
    });
  }

  /* 疊加比較：在同一張圖畫其他幣的收盤價（百分比座標） */
  function loadCompare(token) {
    var o = state.opts;
    o.compare.forEach(function (key) {
      var pq = key.split('/');
      if (pq[0] === o.base && pq[1] === o.quote) return;
      var exs = o.exchange === 'combined' ? Ex.LIST.slice() : [o.exchange];
      var tryEx = function (i) {
        if (i >= exs.length) { state.cmp[key] = { rows: [], err: true }; writeNote(); return; }
        Ex.fetchCandles(exs[i], pq[0], pq[1], o.tf, 500).then(function (rows) {
          if (token !== state.token) return;
          if (!rows.length) return tryEx(i + 1);
          state.cmp[key] = { rows: rows, ex: exs[i] };
          state.cmpStreams.push(Ex.klineStream(exs[i], pq[0], pq[1], o.tf, function (c) {
            if (token !== state.token || !state.cmp[key]) return;
            upsert(state.cmp[key].rows, c);
            if (!state.replay.active) refreshCompare();
          }));
          if (!state.series.cmp || !state.series.cmp[key]) { build(); writeNote(); }
          else refreshCompare();
        }, function () { if (token === state.token) tryEx(i + 1); });
      };
      tryEx(0);
    });
  }

  function fmtTime(ms) {
    var d = new Date(ms);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  }

  function writeNote() {
    var o = state.opts;
    if (!o) return;
    var errors = state.errors || {};
    var parts = (o.notes || []).map(function (n) { return '<span class="warn">' + escapeHtml(n) + '</span>'; });
    Object.keys(state.cmp).forEach(function (k) { if (state.cmp[k].err) parts.push('<span class="warn">比較 ' + escapeHtml(k) + '：拿不到資料</span>'); });
    if (state.studyErr) parts.push('<span class="warn">' + escapeHtml(state.studyErr) + '</span>');
    if (o.chartType === 'renko' && state.boxInfo) parts.push('磚形圖：每塊 ' + fmtPrice(state.boxInfo));
    if (o.chartType === 'range' && state.boxInfo) parts.push('範圍 K：每根 ' + fmtPrice(state.boxInfo));
    if (state.replay.active) {
      var rc = state.view[state.view.length - 1];
      parts.push('<b>回放中</b>　目前到 ' + (rc ? fmtTime(rc.time * 1000) : '—') + '（K 線一根一根重播，足跡、Delta、熱力圖也只顯示到這個時間）');
    }
    if (o.exchange === 'combined') {
      if (state.main) parts.push('價格：' + Ex.NAMES[state.main] + '　成交量：' + state.used.map(function (e) { return Ex.NAMES[e]; }).join('＋') + ' 加總');
    } else if (state.main) {
      parts.push(Ex.NAMES[state.main] + ' ' + o.base + '/' + o.quote);
    }
    Object.keys(errors).forEach(function (ex) {
      parts.push('<span class="warn">' + Ex.NAMES[ex] + '：拿不到歷史 K 線，' + escapeHtml(errors[ex].message) +
        (o.exchange === ex && state.main ? '。目前只畫開圖後收到的即時資料' : '') + '</span>');
    });
    if (!state.main) parts.push('<span class="warn">目前沒有可顯示的資料。等即時資料進來後會自動畫出。</span>');
    var ind = o.indicators;
    if (anyFlowInd(o)) {
      var cs = Flow.coverageStart(flowExs());
      var act = Flow.activeExs(flowExs());
      var msg = cs ? '逐筆成交資料從 ' + fmtTime(cs) + ' 開始（' + act.map(function (e) { return Ex.NAMES[e]; }).join('＋') + '）' : '正在收集逐筆成交…';
      if (cs && act.length < flowExs().length) {
        var miss = flowExs().filter(function (e) { return act.indexOf(e) < 0; });
        msg += '，' + miss.map(function (e) { return Ex.NAMES[e]; }).join('、') + ' 還沒收到';
      }
      parts.push(msg + '。更早的部分：' + (o.exchange === 'binance' ? 'Delta 用幣安 K 線的主動買量（精確）' : o.exchange === 'combined' ? 'Delta 依幣安主動買比例估算（顏色較淡）' : '沒有 Delta'));
      if (ind.footprint && state.chart && spacing() < 24) parts.push('足跡圖：用兩指把圖表放大（拉開 K 線）就會出現每個價位的買賣量');
    }
    if (ind.heatmap) {
      var bs = Ex.LIST.map(function (e) { var s = Book.status(e); return s && s.ok ? Ex.NAMES[e] + (s.note ? '（' + s.note + '）' : '') : null; }).filter(Boolean);
      parts.push('熱力圖從打開 App 開始累積，關掉 App 會清空。掛單來源：' + (bs.length ? bs.join('、') : '連線中…'));
    }
    if ((ind.oi || ind.liq) && !Futures.supported(o.quote)) parts.push('<span class="warn">未平倉量和爆倉只有 USDT 計價的幣才有（用 USDT 永續合約的資料）</span>');
    else {
      var fs = Futures.state;
      if (ind.oi && fs) {
        var errs = Object.keys(fs.oiErr || {});
        var oiInfo = state.oiUsed && state.oiUsed.length ? '未平倉量（' + state.oiUsed.map(function (e) { return Ex.NAMES[e]; }).join('＋') + '，單位：幣）' : '未平倉量載入中';
        if (errs.length) oiInfo += '；' + errs.map(function (e) { return Ex.NAMES[e] + '拿不到'; }).join('、');
        parts.push(oiInfo);
      }
      if (ind.liq) parts.push('爆倉：USDT 永續合約，從打開 App 開始累積（OKX 會先補最近一段）');
    }
    setNote(parts.join('<br> '));
  }

  function recompute() {
    var o = state.opts;
    if (o.exchange === 'combined') {
      var src = {};
      var okList = Ex.LIST.filter(function (ex) { return state.histOk[ex]; });
      (okList.length ? okList : Ex.LIST).forEach(function (ex) { if (state.byEx[ex]) src[ex] = state.byEx[ex]; });
      var r = Ex.combine(src);
      state.full = r.candles; state.main = r.main; state.used = r.used;
    } else {
      state.full = (state.byEx[o.exchange] || []).slice();
      state.main = state.full.length ? o.exchange : null;
      state.used = state.main ? [o.exchange] : [];
    }
    if (state.replay.active) {
      if (state.replay.idx > state.full.length - 1) state.replay.idx = state.full.length - 1;
      state.view = state.full.slice(0, state.replay.idx + 1);
    } else state.view = state.full;
    state.raw = state.view;
    var t = o.chartType;
    state.boxInfo = 0;
    if (t === 'heikin') state.view = heikin(state.raw);
    else if (t === 'renko' || t === 'range') {
      var last = state.raw.length ? state.raw[state.raw.length - 1].close : 0;
      var size = t === 'renko' ? (o.renkoBox > 0 ? o.renkoBox : niceNum(atrOf(state.raw, 14))) :
        (o.rangePct > 0 ? niceNum(last * o.rangePct / 100) : niceNum(atrOf(state.raw, 14) / 2));
      var bars = t === 'renko' ? renko(state.raw, size) : rangeBars(state.raw, size);
      // 塊太小、數量爆多時自動放大
      for (var g = 0; g < 6 && bars.length >= 4000; g++) { size *= 2; bars = t === 'renko' ? renko(state.raw, size) : rangeBars(state.raw, size); }
      state.boxInfo = size;
      state.view = bars;
    } else if (t === 'linebreak') state.view = lineBreak(state.raw, 3);
    state.tArr = state.view.map(function (c) { return c.time; });
  }

  function upsert(arr, c) {
    var last = arr[arr.length - 1];
    if (!last || c.time > last.time) arr.push(c);
    else if (c.time === last.time) arr[arr.length - 1] = c;
    else {
      for (var i = arr.length - 1; i >= 0 && arr[i].time >= c.time; i--) {
        if (arr[i].time === c.time) { arr[i] = c; return; }
      }
    }
    if (arr.length > 1500) arr.splice(0, arr.length - 1500);
  }

  function onLive(ex, c, token) {
    if (token !== state.token) return;
    if (!state.byEx[ex]) state.byEx[ex] = [];
    upsert(state.byEx[ex], c);
    if (state.pending) return;
    state.pending = true;
    setTimeout(function () {
      state.pending = false;
      if (token !== state.token) return;
      var hadMain = state.main;
      recompute();
      if (state.replay.active) return; // 回放時畫面不跟著即時資料動
      if (!state.chart || !hadMain) { build(); writeNote(); }
      else refreshData(false);
    }, 350);
  }

  /* ---------- 時間、座標換算 ---------- */
  // 把真實時間（秒）換成畫面 x。K 線 i 佔 [i-0.5, i+0.5]，時間在 K 線內部按比例分佈。
  function timeToLogical(t) {
    var arr = state.tArr, n = arr.length, tf = tfSec();
    if (!n) return null;
    if (t <= arr[0]) return (t - arr[0]) / tf - 0.5;
    if (t >= arr[n - 1]) return n - 1 + (t - arr[n - 1]) / tf - 0.5;
    var lo = 0, hi = n - 1;
    while (hi - lo > 1) { var mid = (lo + hi) >> 1; if (arr[mid] <= t) lo = mid; else hi = mid; }
    var span = Math.min(tf, arr[hi] - arr[lo]);
    return lo + Math.min(1, (t - arr[lo]) / span) - 0.5;
  }
  // 圖表元件只接受整數 K 線位置，小數位置自己內插（否則會變成 0，泡泡和線會擠到最左邊）
  function lx(L) {
    if (!state.chart || L === null || !isFinite(L)) return null;
    var ts = state.chart.timeScale(), i = Math.floor(L), f = L - i;
    var a = ts.logicalToCoordinate(i);
    if (a === null) return null;
    if (!f) return a;
    var b = ts.logicalToCoordinate(i + 1);
    return b === null ? null : a + (b - a) * f;
  }
  function xToL(x) {
    if (!state.chart) return null;
    var ts = state.chart.timeScale(), L = ts.coordinateToLogical(x);
    if (L === null) return null;
    var i = Math.floor(L), a = lx(i), b = lx(i + 1);
    if (a === null || b === null || b === a) return L;
    return i + (x - a) / (b - a);
  }
  function timeToX(t) {
    var L = timeToLogical(t);
    if (L === null || !state.chart) return null;
    return lx(L);
  }
  function logicalToTime(L) {
    var arr = state.tArr, n = arr.length, tf = tfSec();
    if (!n) return null;
    var Lp = L + 0.5, i = Math.floor(Lp), frac = Lp - i;
    if (i < 0) return arr[0] + Lp * tf;
    if (i >= n) return arr[n - 1] + (Lp - (n - 1)) * tf;
    return arr[i] + frac * tf;
  }
  function xToTime(x) {
    if (!state.chart) return null;
    var L = xToL(x);
    return L === null ? null : logicalToTime(L);
  }
  function priceToY(p) { return state.series.candle ? state.series.candle.priceToCoordinate(p) : null; }
  function yToPrice(y) { return state.series.candle ? state.series.candle.coordinateToPrice(y) : null; }
  function spacing() {
    if (!state.chart) return 0;
    var ts = state.chart.timeScale();
    var a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(1);
    return a === null || b === null ? 0 : b - a;
  }
  function visibleIdx() {
    var r = state.chart && state.chart.timeScale().getVisibleLogicalRange();
    var n = state.view.length;
    if (!r || !n) return null;
    return { from: Math.max(0, Math.floor(r.from)), to: Math.min(n - 1, Math.ceil(r.to)), rf: r.from, rt: r.to };
  }
  function replayEnd() {
    if (!state.replay.active || !state.view.length) return Infinity;
    return state.view[state.view.length - 1].time + tfSec();
  }

  /* ---------- 自訂繪圖層（Lightweight Charts 的 primitive） ---------- */
  function Layer(z, fn) {
    var self = this;
    this._req = null;
    this._view = {
      zOrder: function () { return z; },
      renderer: function () {
        return { draw: function (target) {
          target.useMediaCoordinateSpace(function (scope) {
            try { fn(scope.context, scope.mediaSize); } catch (e) { if (window.console) console.error(e); }
          });
        } };
      }
    };
    void self;
  }
  Layer.prototype.attached = function (p) { this._req = p.requestUpdate; };
  Layer.prototype.detached = function () { this._req = null; };
  Layer.prototype.updateAllViews = function () {};
  Layer.prototype.paneViews = function () { return [this._view]; };
  Layer.prototype.request = function () { if (this._req) this._req(); };

  function requestLayers() { Object.keys(state.layers).forEach(function (k) { state.layers[k].request(); }); }

  function col() { return COLORS[state.opts.colorMode] || COLORS.bw; }

  function fmtQty(q) {
    if (!q) return '';
    if (q >= 1e6) return (q / 1e6).toFixed(1) + 'M';
    if (q >= 1e4) return (q / 1e3).toFixed(0) + 'K';
    if (q >= 1e3) return (q / 1e3).toFixed(1) + 'K';
    if (q >= 100) return q.toFixed(0);
    if (q >= 10) return q.toFixed(1);
    if (q >= 1) return q.toFixed(2);
    if (q >= 0.01) return q.toFixed(3);
    return q.toPrecision(2);
  }
  function fmtAmt(n) {
    if (!isFinite(n)) return '—';
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K';
    return s + a.toFixed(a >= 10 ? 0 : 2);
  }

  /* 足跡圖 */
  function drawFootprint(ctx, size) {
    var o = state.opts;
    if (!o.indicators.footprint || !state.agg) return;
    var sp = spacing();
    if (sp < 24) return;
    var fine = Flow.tick();
    if (!fine) return;
    var vis = visibleIdx();
    if (!vis) return;
    var y0 = yToPrice(0), y1 = yToPrice(100);
    if (y0 === null || y1 === null) return;
    var ppp = Math.abs(y0 - y1) / 100;
    var w = Math.max(10, sp * 0.92);
    var textMode = w >= 44;
    var step = fine * Flow.niceMultiple(fine, ppp * (textMode ? 13 : 4));
    var c = col(), f = o.flow, ratio = f.imbalance || 3;
    var fontPx = Math.max(8, Math.min(12, Math.floor(w / 9)));
    ctx.font = fontPx + 'px -apple-system, "PingFang TC", sans-serif';
    ctx.textBaseline = 'middle';
    for (var i = vis.from; i <= vis.to; i++) {
      var cd = state.view[i];
      var s = state.agg.get(cd.time);
      if (!s || !s.n) continue;
      var rows = new Map(), maxV = 0, maxAbs = 0;
      s.lv.forEach(function (v, k) {
        var j = Math.round(k * fine / step);
        var r = rows.get(j);
        if (!r) { r = [0, 0]; rows.set(j, r); }
        r[0] += v[0]; r[1] += v[1];
      });
      var pocJ = null;
      rows.forEach(function (r, j) { var t = r[0] + r[1]; if (t > maxV) { maxV = t; pocJ = j; } maxAbs = Math.max(maxAbs, Math.abs(r[0] - r[1])); });
      var x = state.chart.timeScale().logicalToCoordinate(i);
      if (x === null) continue;
      var left = x - w / 2;
      var js = Array.from(rows.keys()).sort(function (a, b) { return b - a; });
      var top = priceToY(js[0] * step + step / 2), bot = priceToY(js[js.length - 1] * step - step / 2);
      if (top === null || bot === null) continue;
      ctx.fillStyle = 'rgba(0,0,0,0.9)';
      ctx.fillRect(left, top, w, bot - top);
      js.forEach(function (j) {
        var r = rows.get(j);
        var ya = priceToY(j * step + step / 2), yb = priceToY(j * step - step / 2);
        if (ya === null || yb === null) return;
        var h = Math.max(1, yb - ya), tot = r[0] + r[1];
        var mode = f.fpMode;
        if (mode === 'delta') {
          var d = r[0] - r[1];
          ctx.fillStyle = 'rgba(' + (d >= 0 ? c.buyRGB : c.sellRGB) + ',' + (0.08 + 0.55 * Math.abs(d) / (maxAbs || 1)).toFixed(3) + ')';
        } else {
          ctx.fillStyle = 'rgba(255,255,255,' + (0.05 + 0.32 * tot / (maxV || 1)).toFixed(3) + ')';
        }
        ctx.fillRect(left + 4, ya, w - 4, h - (h > 3 ? 1 : 0));
        if (textMode && h >= 9) {
          var up = rows.get(j + 1), dn = rows.get(j - 1);
          var buyImb = r[0] > 0 && dn && r[0] >= ratio * dn[1] && dn[1] > 0 || (r[0] > 0 && dn && dn[1] === 0 && r[0] > maxV * 0.05);
          var sellImb = r[1] > 0 && up && r[1] >= ratio * up[0] && up[0] > 0 || (r[1] > 0 && up && up[0] === 0 && r[1] > maxV * 0.05);
          var cy = ya + h / 2;
          if (mode === 'bidask') {
            var mid = left + 4 + (w - 4) / 2;
            ctx.textAlign = 'right';
            ctx.font = (sellImb ? 'bold ' : '') + fontPx + 'px -apple-system, "PingFang TC", sans-serif';
            ctx.fillStyle = sellImb ? c.sellTxt : 'rgba(220,220,220,0.75)';
            if (sellImb && o.colorMode === 'bw') ctx.fillStyle = '#c8c8c8';
            ctx.fillText(fmtQty(r[1]) || '0', mid - 3, cy);
            ctx.textAlign = 'left';
            ctx.font = (buyImb ? 'bold ' : '') + fontPx + 'px -apple-system, "PingFang TC", sans-serif';
            ctx.fillStyle = buyImb ? c.buyTxt : 'rgba(220,220,220,0.75)';
            ctx.fillText(fmtQty(r[0]) || '0', mid + 3, cy);
            ctx.fillStyle = 'rgba(255,255,255,0.25)';
            ctx.fillRect(mid, cy - h * 0.3, 1, h * 0.6);
            if (buyImb || sellImb) {
              ctx.fillStyle = buyImb ? c.buyTxt : c.sellTxt;
              ctx.fillRect(buyImb ? left + w - 2 : left + 4, ya + 1, 2, h - 2);
            }
          } else {
            ctx.textAlign = 'center';
            ctx.font = fontPx + 'px -apple-system, "PingFang TC", sans-serif';
            var val = mode === 'delta' ? r[0] - r[1] : tot;
            ctx.fillStyle = mode === 'delta' ? (val >= 0 ? c.buyTxt : c.sellTxt) : '#e6e6e6';
            ctx.fillText((mode === 'delta' && val > 0 ? '+' : '') + (mode === 'delta' && val < 0 ? '-' : '') + fmtQty(Math.abs(val)), left + 4 + (w - 4) / 2, cy);
          }
        }
        if (j === pocJ) {
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1;
          ctx.strokeRect(left + 4.5, ya + 0.5, w - 5, Math.max(1, h - 1));
        }
      });
      // 左邊細條：K 線本體與影線
      var yo = priceToY(cd.open), yc = priceToY(cd.close), yh = priceToY(cd.high), yl = priceToY(cd.low);
      var upC = cd.close >= cd.open;
      if (yh !== null && yl !== null) { ctx.fillStyle = upC ? c.upWick : c.downWick; ctx.fillRect(left + 1, yh, 1, yl - yh); }
      if (yo !== null && yc !== null) { ctx.fillStyle = upC ? c.up : c.bodyDown; ctx.fillRect(left, Math.min(yo, yc), 3, Math.max(1, Math.abs(yc - yo))); }
      if (!s.full) {
        ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.strokeRect(left + 0.5, top + 0.5, w - 1, bot - top - 1);
        ctx.setLineDash([]);
      }
      // 下方：這根的 Delta 和總量
      if (textMode) {
        var dlt = s.buy - s.sell;
        ctx.textAlign = 'center';
        ctx.font = fontPx + 'px -apple-system, "PingFang TC", sans-serif';
        ctx.fillStyle = dlt >= 0 ? c.buyTxt : c.sellTxt;
        ctx.fillText('Δ ' + (dlt >= 0 ? '+' : '-') + fmtQty(Math.abs(dlt)), x, bot + fontPx);
        ctx.fillStyle = '#bdbdbd';
        ctx.fillText(fmtQty(s.buy + s.sell) + (s.full ? '' : ' 部分'), x, bot + fontPx * 2.1);
      }
    }
    state.fpStep = step;
  }

  /* 成交量分佈（POC、價值區） */
  function computeVP() {
    var o = state.opts, vis = visibleIdx();
    if (!vis) return null;
    var from = vis.from, to = vis.to;
    if (o.flow.vpMode === 'session') {
      var d = new Date(); d.setHours(0, 0, 0, 0);
      var ms = d.getTime() / 1000;
      from = state.view.findIndex(function (c) { return c.time + tfSec() > ms; });
      if (from < 0) return null;
      to = state.view.length - 1;
    }
    var key = [from, to, Flow.version, state.view.length, o.flow.vpMode, o.flow.vaPct, state.view.length ? state.view[state.view.length - 1].close : 0].join('|');
    if (key === state.vpKey && state.vp) return state.vp;
    if (state.vp && Date.now() - state.vpAt < 400 && state.vpKeyRange === from + '|' + to) return state.vp;
    var hi = -Infinity, lo = Infinity;
    for (var i = from; i <= to; i++) { hi = Math.max(hi, state.view[i].high); lo = Math.min(lo, state.view[i].low); }
    if (!(hi > lo)) return null;
    var fine = Flow.tick();
    var step = Flow.niceStep((hi - lo) / 70);
    if (fine) step = fine * Flow.niceMultiple(fine, step);
    var rows = new Map(), est = 0, real = 0;
    var add = function (j, v) { rows.set(j, (rows.get(j) || 0) + v); };
    for (i = from; i <= to; i++) {
      var c = state.view[i];
      var s = state.agg && state.agg.get(c.time);
      if (s && s.full && s.n) {
        s.lv.forEach(function (v, k) { add(Math.round(k * fine / step), v[0] + v[1]); });
        real++;
      } else if (c.volume > 0) {
        var a = Math.round(c.low / step), b = Math.round(c.high / step), n = b - a + 1;
        for (var j = a; j <= b; j++) add(j, c.volume / n);
        est++;
      }
    }
    var total = 0, pocJ = null, maxV = 0;
    rows.forEach(function (v, j) { total += v; if (v > maxV) { maxV = v; pocJ = j; } });
    if (!total) return null;
    var vaLo = pocJ, vaHi = pocJ, acc = maxV, goal = total * (o.flow.vaPct || 70) / 100;
    while (acc < goal) {
      var up = rows.get(vaHi + 1) || 0, dn = rows.get(vaLo - 1) || 0;
      var upAny = vaHi + 1 <= Math.round(hi / step), dnAny = vaLo - 1 >= Math.round(lo / step);
      if (!upAny && !dnAny) break;
      if ((up >= dn && upAny) || !dnAny) { vaHi++; acc += up; } else { vaLo--; acc += dn; }
    }
    state.vp = { rows: rows, step: step, poc: pocJ, vah: vaHi, val: vaLo, max: maxV, est: est, real: real };
    state.vpKey = key; state.vpAt = Date.now(); state.vpKeyRange = from + '|' + to;
    return state.vp;
  }

  function drawVP(ctx, size) {
    if (!state.opts.indicators.vprofile) return;
    var vp = computeVP();
    if (!vp) return;
    var W = size.width, maxW = W * 0.28, step = vp.step;
    vp.rows.forEach(function (v, j) {
      var ya = priceToY(j * step + step / 2), yb = priceToY(j * step - step / 2);
      if (ya === null || yb === null || yb < 0 || ya > size.height) return;
      var inVA = j >= vp.val && j <= vp.vah;
      ctx.fillStyle = j === vp.poc ? 'rgba(255,255,255,0.75)' : inVA ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.14)';
      var bw = maxW * v / vp.max;
      ctx.fillRect(W - bw, ya, bw, Math.max(1, yb - ya - 1));
    });
    var line = function (j, label, dash) {
      var y = priceToY(j * step);
      if (y === null) return;
      ctx.setLineDash(dash ? [4, 4] : []);
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(W, Math.round(y) + 0.5); ctx.stroke();
      ctx.setLineDash([]);
      var txt = label + ' ' + fmtPrice(j * step);
      ctx.font = '10px -apple-system, sans-serif';
      var tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(W - tw - 8, y - 14, tw + 6, 13);
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(txt, W - tw - 5, y - 4);
    };
    line(vp.poc, 'POC', false);
    line(vp.vah + 0.5, 'VAH', true);
    line(vp.val - 0.5, 'VAL', true);
  }

  /* 掛單熱力圖 */
  function drawHeat(ctx, size) {
    var o = state.opts;
    if (!o.indicators.heatmap) return;
    var vis = visibleIdx();
    if (!vis) return;
    var t0 = logicalToTime(vis.rf - 1), t1 = Math.min(logicalToTime(vis.rt + 1), replayEnd());
    var view = o.exchange === 'combined' ? 'combined' : o.exchange;
    var cols = Book.heatColumns(view, t0, t1);
    var ht = Book.heatTick();
    if (!cols.length || !ht) return;
    var pTop = yToPrice(0), pBot = yToPrice(size.height);
    if (pTop === null || pBot === null) return;
    // 用這段時間的高值當最亮，避免一兩個超大單把其他都壓暗
    var vals = [];
    for (var k = 0; k < cols.length; k += Math.max(1, Math.floor(cols.length / 60))) {
      var a = cols[k].arr;
      for (var i = 0; i < a.length; i++) if (a[i] > 0) vals.push(a[i]);
    }
    if (!vals.length) return;
    vals.sort(function (x, y) { return x - y; });
    var norm = vals[Math.floor(vals.length * 0.985)] / (o.flow.heatGain || 1);
    var rgb = col().heatRGB;
    var LEVELS = 8, paths = [];
    for (var L = 0; L < LEVELS; L++) paths.push([]);
    var lastX = -1;
    for (k = 0; k < cols.length; k++) {
      var c = cols[k];
      var x0 = timeToX(c.t);
      var nt = k + 1 < cols.length ? cols[k + 1].t : c.t + 2;
      if (nt - c.t > 60) nt = c.t + (k > 0 && c.t - cols[k - 1].t < 60 ? c.t - cols[k - 1].t : 30);
      var x1 = timeToX(Math.min(nt, t1));
      if (x0 === null || x1 === null) continue;
      if (x1 < 0 || x0 > size.width) continue;
      if (x1 - lastX < 1 && k + 1 < cols.length) continue; // 太密的欄位略過
      var xa = Math.max(lastX, x0); lastX = x1;
      var bw = Math.max(1, x1 - xa);
      var arr = c.arr, base = c.base;
      var iLo = Math.max(0, Math.floor(pBot / ht) - base - 1), iHi = Math.min(arr.length - 1, Math.ceil(pTop / ht) - base + 1);
      for (i = iLo; i <= iHi; i++) {
        var v = arr[i];
        if (!(v > norm * 0.04)) continue;
        var lvl = Math.min(LEVELS - 1, Math.floor(Math.pow(Math.min(1, v / norm), 0.6) * LEVELS));
        var ya = priceToY((base + i) * ht + ht / 2), yb = priceToY((base + i) * ht - ht / 2);
        if (ya === null || yb === null) continue;
        paths[lvl].push(xa, ya, bw, Math.max(1, yb - ya));
      }
    }
    for (L = 0; L < LEVELS; L++) {
      var p = paths[L];
      if (!p.length) continue;
      ctx.fillStyle = 'rgba(' + rgb + ',' + (0.08 + 0.7 * (L + 1) / LEVELS).toFixed(3) + ')';
      ctx.beginPath();
      for (i = 0; i < p.length; i += 4) ctx.rect(p[i], p[i + 1], p[i + 2], p[i + 3]);
      ctx.fill();
    }
  }

  /* 大單泡泡 */
  function bigThreshold() {
    var m = state.opts.flow.bigMin;
    return m > 0 ? m : Flow.autoBigThreshold();
  }
  function drawBubbles(ctx, size) {
    var o = state.opts;
    if (!o.indicators.bubbles || !state.agg) return;
    var thr = bigThreshold();
    var vis = visibleIdx();
    if (!thr || !vis) return;
    var c = col(), end = replayEnd() * 1000;
    var list = [];
    for (var i = vis.from; i <= vis.to; i++) {
      var s = state.agg.get(state.view[i].time);
      if (!s) continue;
      for (var k = 0; k < s.big.length; k++) {
        var b = s.big[k];
        if (b[1] * b[2] >= thr && b[0] <= end) list.push(b);
      }
    }
    // 畫面上最多畫 150 顆，取金額最大的；泡泡大小也跟著 K 線寬度縮放
    if (list.length > 150) { list.sort(function (a, b2) { return b2[1] * b2[2] - a[1] * a[2]; }); list.length = 150; }
    var rMax = Math.max(6, Math.min(26, spacing() * 1.6));
    ctx.font = '10px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (var j = 0; j < list.length; j++) {
      {
        var bb = list[j], n = bb[1] * bb[2];
        b = bb;
        var x = timeToX(b[0] / 1000), y = priceToY(b[1]);
        if (x === null || y === null) continue;
        var r = Math.min(rMax, 3 + (rMax / 5) * Math.sqrt(n / thr));
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(' + (b[3] > 0 ? c.buyRGB : c.sellRGB) + ',0.35)';
        ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = b[3] > 0 ? c.buyTxt : c.sellTxt; ctx.stroke();
        if (r >= 13) { ctx.fillStyle = '#ffffff'; ctx.fillText(fmtAmt(n), x, y); }
      }
    }
  }

  /* 爆倉標記 */
  function drawLiqs(ctx, size) {
    var o = state.opts;
    if (!o.indicators.liq || !Futures.supported(o.quote)) return;
    var vis = visibleIdx();
    if (!vis) return;
    var t0 = logicalToTime(vis.rf - 1) * 1000, t1 = Math.min(logicalToTime(vis.rt + 1), replayEnd()) * 1000;
    var list = Futures.liqs(flowExs(), t0, t1);
    if (!list.length) return;
    var maxU = 0;
    list.forEach(function (l) { if (l.usd > maxU) maxU = l.usd; });
    var c = col();
    ctx.font = '10px -apple-system, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    list.forEach(function (l) {
      var x = timeToX(l.t / 1000), y = priceToY(l.p);
      if (x === null || y === null || x < -20 || x > size.width + 20) return;
      var r = 3 + 9 * Math.sqrt(l.usd / maxU);
      ctx.beginPath();
      ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
      // 多單爆倉（被迫賣出）用跌的顏色，空單爆倉用漲的顏色
      ctx.fillStyle = l.side === 'long' ? 'rgba(' + c.sellRGB + ',0.8)' : 'rgba(' + c.buyRGB + ',0.8)';
      ctx.fill();
      ctx.lineWidth = 1; ctx.strokeStyle = '#070d16'; ctx.stroke();
      if (r > 8) { ctx.fillStyle = '#fff'; ctx.fillText((l.side === 'long' ? '多爆 ' : '空爆 ') + fmtAmt(l.usd), x + r + 2, y); }
    });
  }

  /* 畫線：3.3 起交給 draw.js（約 80 種工具）。這裡負責換算座標、點圖表、拖曳編輯、復原。
   * 存法跟以前一樣：Store.data.drawings['BTC/USDT'] 是一個陣列，每條線的點用真實時間（秒）和價格記。 */
  var DR = window.Draw;
  function allDrawings() {
    if (!state.opts) return [];
    var d = Store.data.drawings[pairKey()];
    return Array.isArray(d) ? d : [];
  }
  function drawingsList() {
    if (Store.data.settings.hideDrawings) return [];
    return allDrawings().filter(function (d) { return !d.hidden; });
  }
  function pctStr(from, to) { var x = from ? (to - from) / from * 100 : 0; return (x >= 0 ? '+' : '') + x.toFixed(2) + '%'; }
  // 主圖窗格的大小（不含下方指標窗格和右邊價格軸）
  function paneSize() {
    var W = state.el ? state.el.clientWidth : 1000, H = state.el ? state.el.clientHeight : 600;
    try {
      if (state.chart) {
        W = state.chart.timeScale().width() || W;
        var ps = state.chart.panes();
        if (ps && ps[0] && ps[0].getHeight) H = ps[0].getHeight() || H;
      }
    } catch (e) {}
    return { W: W, H: H };
  }
  function leftW() {
    try { return state.chart ? state.chart.priceScale('left').width() || 0 : 0; } catch (e) { return 0; }
  }
  // 給 draw.js 的「畫布」：時間價格和畫面座標互換，以及取一段 K 線（含 Delta）
  function makeCv(W, H) {
    var dl = null, v = state.view;
    return {
      W: W, H: H, tf: tfSec(), lastT: v.length ? v[v.length - 1].time : 0,
      x: function (t) { var r = timeToX(t); return r === null || !isFinite(r) ? null : r; },
      y: function (p) { var r = priceToY(p); return r === null || !isFinite(r) ? null : r; },
      t: function (x) { return xToTime(x); },
      p: function (y) { return yToPrice(y); },
      fmt: fmtPrice,
      bars: function (a, b) {
        var ia = timeToLogical(a), ib = timeToLogical(b);
        return ia === null || ib === null ? 0 : Math.round(Math.abs(ib - ia));
      },
      range: function (a, b) {
        if (!dl) dl = deltas();
        var lo = Math.min(a, b), hi = Math.max(a, b), out = [];
        for (var i = 0; i < v.length; i++) {
          var c = v[i];
          if (c.time < lo) continue;
          if (c.time > hi) break;
          out.push({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, delta: dl[i] ? dl[i].v : null });
        }
        return out;
      }
    };
  }
  function drawCv() { var s = paneSize(); return makeCv(s.W, s.H); }
  function findDrawing(id) {
    var arr = allDrawings();
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  }
  function drawDrawings(ctx, size) {
    if (!DR) return;
    var cv = makeCv(size.width, size.height), cc = col(), defC = Store.data.settings.drawColor || '#e8e8e8', t = state.tool;
    drawingsList().forEach(function (d) {
      var dd = t.drag && t.drag.id === d.id && t.drag.cur ? t.drag.cur : d;
      try { DR.render(ctx, dd, DR.geom(dd, cv), { color: defC, sel: t.sel === d.id, cc: cc }); } catch (e) { if (window.console) console.error(e); }
    });
    // 畫筆正在畫
    if (t.drag && t.drag.id === '__free' && t.drag.cur) DR.render(ctx, t.drag.cur, DR.geom(t.drag.cur, cv), { color: defC, cc: cc });
    // 正在點的線：已點的點和跟著手指的預覽
    if (t.mode && DR.byId[t.mode] && t.pts.length) {
      var n = DR.need(t.mode), arr = t.pts.slice();
      if (t.hover && (n < 0 || arr.length < n)) arr.push(t.hover);
      var tmp = DR.setPts({ type: t.mode, text: DR.byId[t.mode].text ? (t.mode === 'emoji' ? '🙂' : '文字') : undefined, color: Store.data.settings.drawColor }, arr);
      try { if (arr.length >= 2 || n === 1) DR.render(ctx, tmp, DR.geom(tmp, cv), { color: defC, temp: true, cc: cc }); } catch (e) {}
      ctx.save(); ctx.fillStyle = '#fff'; ctx.strokeStyle = '#2962ff'; ctx.lineWidth = 2;
      t.pts.forEach(function (q) {
        var x = timeToX(q.t), y = priceToY(q.p);
        if (x !== null && y !== null) { ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
      });
      ctx.restore();
    }
    if (t.aim) drawAim(ctx, size);
  }
  // 手指拖動瞄準時：手指上方的十字、價格標籤，和角落的放大鏡
  var AIM_COLOR = '#8fd8ff';
  // 主圖區的所有畫布（K 線、網格、指標各在不同層），放大鏡要一層一層照順序複製
  function paneCanvases(skip) {
    if (!state.el) return [];
    var s = paneSize(), out = [];
    var list = state.el.querySelectorAll('canvas');
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c === skip || !c.width || !c.height) continue;
      if (Math.abs(c.clientWidth - s.W) <= 2 && Math.abs(c.clientHeight - s.H) <= 2) out.push(c);
    }
    return out;
  }
  // 手指按下那一刻先把主圖拍一張（K 線、網格、指標、已畫的線），放大鏡從這張照片放大。
  // 不能在畫圖途中直接從畫布複製：有些瀏覽器那時候複製出來是空白的。
  function snapPane() {
    try {
      var list = paneCanvases(null);
      if (!list.length) return null;
      var w = list[0].width, h = list[0].height;
      var c = document.createElement('canvas'); c.width = w; c.height = h;
      var x = c.getContext('2d');
      list.forEach(function (src) { if (src.width === w && src.height === h) x.drawImage(src, 0, 0); });
      return { c: c, dpr: w / Math.max(1, list[0].clientWidth), w: list[0].clientWidth, h: list[0].clientHeight };
    } catch (e) { return null; }
  }
  function drawAim(ctx, size) {
    var a = state.tool.aim, W = size.width, H = size.height;
    var x = a.x, y = a.y;
    ctx.save();
    // 十字線
    ctx.strokeStyle = AIM_COLOR; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = AIM_COLOR; ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill();
    // 價格標籤
    var pr = state.tool.hover ? state.tool.hover.p : yToPrice(y);
    if (pr !== null && pr !== undefined && isFinite(pr)) {
      var txt = (+pr).toFixed(precisionFor(+pr));
      ctx.font = '600 11px -apple-system, "PingFang TC", sans-serif';
      var tw = ctx.measureText(txt).width + 12;
      var lx = W - tw - 2, ly = Math.max(0, Math.min(H - 18, y - 9));
      ctx.fillStyle = 'rgba(10,22,38,0.92)'; ctx.strokeStyle = AIM_COLOR; ctx.lineWidth = 1;
      roundRect(ctx, lx, ly, tw, 18, 5); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#e8f6ff'; ctx.textBaseline = 'middle'; ctx.fillText(txt, lx + 6, ly + 9.5);
    }
    // 放大鏡（2 倍）：放在離十字遠的那一角
    var R = Math.min(52, Math.floor(Math.min(W, H) / 5)), Z = 2;
    var snap = state.tool.loupe;
    if (R > 20) {
      // 放大鏡放右上角；手指在右上就換到左上（避開左邊的畫線工具列），再不行放右下
      var near = function (a, b) { return Math.abs(b - y) < R + 20 && Math.abs(a - x) < R + 20; };
      var cx = W - R - 10, cy = R + 10;
      if (near(cx, cy)) { cx = Math.min(W - R - 10, R + 64); if (near(cx, cy)) { cx = W - R - 10; cy = H - R - 10; } }
      var half = R / Z;
      var sx0 = x - half, sy0 = y - half, sx1 = x + half, sy1 = y + half;
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.closePath();
      ctx.fillStyle = 'rgba(8,14,24,0.96)'; ctx.fill();
      ctx.clip();
      if (snap) {
        // Safari 對超出畫布範圍的來源區塊會整個不畫，所以先裁到畫布內
        var cx0 = Math.max(0, sx0), cy0 = Math.max(0, sy0), cx1 = Math.min(snap.w, sx1), cy1 = Math.min(snap.h, sy1);
        if (cx1 > cx0 && cy1 > cy0) {
          try {
            ctx.drawImage(snap.c, cx0 * snap.dpr, cy0 * snap.dpr, (cx1 - cx0) * snap.dpr, (cy1 - cy0) * snap.dpr,
              cx - R + (cx0 - sx0) * Z, cy - R + (cy0 - sy0) * Z, (cx1 - cx0) * Z, (cy1 - cy0) * Z);
          } catch (e) {}
        }
      }
      // 放大鏡裡也畫已點的點和十字
      ctx.strokeStyle = AIM_COLOR; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx - R, cy + 0.5); ctx.lineTo(cx + R, cy + 0.5); ctx.moveTo(cx + 0.5, cy - R); ctx.lineTo(cx + 0.5, cy + R); ctx.stroke();
      state.tool.pts.forEach(function (q) {
        var px = timeToX(q.t), py = priceToY(q.p);
        if (px === null || py === null) return;
        var mx = cx + (px - x) * Z, my = cy + (py - y) * Z;
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(mx, my, 4, 0, Math.PI * 2); ctx.fill();
        if (state.tool.pts.length) { ctx.strokeStyle = AIM_COLOR; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(cx, cy); ctx.stroke(); }
      });
      ctx.restore();
      ctx.strokeStyle = AIM_COLOR; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }
  function distSeg(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    var u = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
    var cx = x1 + u * dx, cy = y1 + u * dy;
    return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
  }
  // 點到哪條線：已選取的線優先，其次是最近的一條（16 像素內，手指比較好點）
  function hitDrawing(px, py) {
    if (!DR) return null;
    var cv = drawCv(), best = null, bd = 16, sel = state.tool.sel;
    drawingsList().forEach(function (d) {
      var g; try { g = DR.geom(d, cv); } catch (e) { return; }
      if (!g) return;
      var dist = DR.hit(g, px, py);
      if (d.id === sel && DR.hitHandle(g, px, py, 16) >= 0) dist = 0;
      if (d.id === sel) dist -= 3;
      if (dist < bd) { bd = dist; best = d; }
    });
    return best;
  }
  // 磁鐵：靠近 K 線的開高低收時吸過去
  function snapPt(px, py, time, price) {
    var P = { t: Math.round(time), p: +(+price).toPrecision(10) };
    if (!Store.data.settings.drawMagnet || !state.view.length) return P;
    var L = timeToLogical(time);
    if (L === null) return P;
    var i = Math.max(0, Math.min(state.view.length - 1, Math.round(L)));
    var c = state.view[i], best = null, bd = 30;
    [c.open, c.high, c.low, c.close].forEach(function (v) {
      var y = priceToY(v);
      if (y !== null && Math.abs(y - py) < bd) { bd = Math.abs(y - py); best = v; }
    });
    if (best === null) return P;
    return { t: c.srcTime || c.time, p: best };
  }

  /* 復原：每次改動前記下這個幣的畫線 */
  var undoStack = [];
  function pushUndo() {
    var pk = pairKey();
    undoStack.push({ pk: pk, s: JSON.stringify(Store.data.drawings[pk] || []) });
    if (undoStack.length > 30) undoStack.shift();
  }
  function hasUndo() { if (!state.opts) return false; var pk = pairKey(); return undoStack.some(function (u) { return u.pk === pk; }); }
  function undoDrawing() {
    if (!state.opts) return false;
    var pk = pairKey();
    for (var i = undoStack.length - 1; i >= 0; i--) {
      if (undoStack[i].pk !== pk) continue;
      var arr = JSON.parse(undoStack[i].s);
      undoStack.splice(i, 1);
      if (arr.length) Store.data.drawings[pk] = arr; else delete Store.data.drawings[pk];
      Store.save();
      if (state.tool.sel && !findDrawing(state.tool.sel)) state.tool.sel = null;
      requestLayers(); emit();
      return true;
    }
    return false;
  }

  /* ---------- 點圖表：畫線、選取、刪線、設警報、選回放起點 ---------- */
  function onClick(param) {
    var t = state.tool;
    if (!param || !param.point) return;
    if (t.justDragged && Date.now() - t.justDragged < 350) return;
    if (param.paneIndex !== undefined && param.paneIndex !== 0) {
      // 點到下面的副圖（成交量、指標）：只當成「點空白」，取消選取
      if (!t.mode && t.sel) { t.sel = null; requestLayers(); emit(); }
      return;
    }
    var px = param.point.x, py = param.point.y;
    if (!t.mode) {
      // 沒選工具：畫線面板開著時，點線就選取它，點空白就取消選取
      if (!state.drawEdit) { if (t.sel) { t.sel = null; requestLayers(); emit(); } return; }
      var h = hitDrawing(px, py), id = h ? h.id : null;
      if (id !== t.sel) { t.sel = id; requestLayers(); emit(); }
      return;
    }
    var time = xToTime(px), price = yToPrice(py);
    if (time === null || price === null) return;
    var pk = pairKey();
    if (t.mode === 'replay-pick') {
      var L = Math.round(state.chart.timeScale().coordinateToLogical(px));
      var idx = L;
      if (!timeBased()) {
        var bar = state.view[Math.max(0, Math.min(state.view.length - 1, L))];
        idx = bar ? state.full.findIndex(function (c) { return c.time >= (bar.srcTime || bar.time); }) : L;
      }
      idx = Math.max(5, Math.min(state.full.length - 2, idx));
      startReplayAt(idx);
      setTool(null);
      return;
    }
    if (t.mode === 'alert') {
      setTool(null);
      Alerts.openPanel(pk, price);
      return;
    }
    if (t.mode === 'erase') {
      var hit = hitDrawing(px, py);
      if (hit) {
        if (hit.locked) { if (window.App) App.toast('這條線鎖住了，先解鎖才能刪'); return; }
        deleteDrawing(hit.id);
      } else if (window.App) App.toast('沒點到線，再點靠近一點');
      return;
    }
    placePoint(px, py);
  }
  // 在畫面座標 (px, py) 放一個點（滑鼠點擊、手指點一下、手指拖動瞄準後放開，都走這裡）
  function placePoint(px, py) {
    var t = state.tool;
    if (!t.mode || !DR || !DR.byId[t.mode]) return;
    var time = xToTime(px), price = yToPrice(py);
    if (time === null || price === null) return;
    var P = snapPt(px, py, time, price);
    var n = DR.need(t.mode);
    if (n === 0) return; // 畫筆用拖的
    if (n < 0) {
      // 點數不固定：再點一下最後一點（或按「完成這條線」）就結束
      if (t.pts.length >= 2) {
        var last = t.pts[t.pts.length - 1], lx2 = timeToX(last.t), ly2 = priceToY(last.p);
        if (lx2 !== null && ly2 !== null && Math.sqrt((lx2 - px) * (lx2 - px) + (ly2 - py) * (ly2 - py)) < 14) { finishDrawing(); return; }
      }
      t.pts.push(P); t.hover = null;
      if (t.pts.length >= 60) finishDrawing(); else { requestLayers(); emit(); }
      return;
    }
    t.pts.push(P); t.hover = null;
    if (t.pts.length < n) { requestLayers(); emit(); return; }
    completeDrawing(t.mode, t.pts.slice());
  }
  function completeDrawing(mode, arr) {
    var t = state.tool;
    t.pts = []; t.hover = null;
    var d = DR.setPts({ type: mode }, arr);
    if (DR.byId[mode].text) {
      var q = mode === 'emoji' ? '要放什麼表情或符號？（例如 🚀 ⚠️ ✅ ❌）' : mode === 'callout' ? '標註框要寫什麼字？（可以留空）' : '要寫什麼字？';
      var long = /^(note|callout|comment)$/.test(mode) && window.App && App.askLong;
      var ask = long ? App.askLong(q, '') : window.App && App.ask ? App.ask(q, mode === 'emoji' ? '🚀' : '') : Promise.resolve(window.prompt(q, ''));
      requestLayers(); emit();
      return ask.then(function (txt) {
        txt = String(txt || '').trim().slice(0, 300);
        if (!txt && mode !== 'callout') return null;
        if (txt) d.text = txt;
        saveDrawing(d); afterSave(d);
        return d;
      });
    }
    saveDrawing(d); afterSave(d);
    return Promise.resolve(d);
  }
  // 畫完：預設跟 TradingView 一樣回到選取，並選取剛畫好的線；開了「連續畫」就繼續用同一個工具
  function afterSave(d) {
    var t = state.tool;
    if (!Store.data.settings.drawStay) { t.mode = null; t.sel = d.id; }
    requestLayers(); emit();
  }
  function finishDrawing() {
    var t = state.tool;
    if (!t.mode || !DR || !DR.byId[t.mode]) return false;
    if (DR.need(t.mode) < 0 && t.pts.length >= 2) { completeDrawing(t.mode, t.pts.slice()); return true; }
    t.pts = []; t.hover = null; requestLayers(); emit();
    return false;
  }
  function saveDrawing(d) {
    var pk = pairKey();
    pushUndo();
    d.id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var dc = Store.data.settings.drawColor;
    if (dc && dc !== '#e8e8e8') d.color = dc;
    if (!Store.data.drawings[pk]) Store.data.drawings[pk] = [];
    Store.data.drawings[pk].push(d);
    if (Store.data.drawings[pk].length > 300) Store.data.drawings[pk].shift();
    Store.save();
    requestLayers();
    return d;
  }
  function setTool(mode) {
    var t = state.tool;
    t.mode = mode; t.pts = []; t.hover = null; t.drag = null; t.justDragged = 0; t.aim = null; t.loupe = null;
    cap = null;
    if (mode) t.sel = null;
    requestLayers();
    emit();
  }
  function setDrawEdit(on) {
    state.drawEdit = !!on;
    if (!on) { state.tool.sel = null; state.tool.drag = null; }
    requestLayers();
  }
  function selectDrawing(id) { state.tool.sel = id && findDrawing(id) ? id : null; requestLayers(); emit(); }
  function selectedDrawing() { return state.tool.sel ? findDrawing(state.tool.sel) : null; }
  // 改一條線的設定（顏色、粗細、鎖定…）。值給 null 就是拿掉那個設定
  function updateDrawing(id, patch) {
    var d = findDrawing(id);
    if (!d) return null;
    pushUndo();
    Object.keys(patch).forEach(function (k) {
      if (k === 'id' || k === 'type') return;
      if (patch[k] === null || patch[k] === undefined || patch[k] === '') delete d[k]; else d[k] = patch[k];
    });
    Store.save(); requestLayers(); emit();
    return d;
  }
  function deleteDrawing(id) {
    var pk = pairKey(), arr = Store.data.drawings[pk] || [];
    var i = arr.findIndex(function (d) { return d.id === id; });
    if (i < 0) return false;
    pushUndo();
    arr.splice(i, 1);
    if (!arr.length) delete Store.data.drawings[pk];
    if (state.tool.sel === id) state.tool.sel = null;
    Store.save(); requestLayers(); emit();
    return true;
  }
  function duplicateDrawing(id) {
    var d = findDrawing(id);
    if (!d) return null;
    var c = DR.moved(d, tfSec() * 5, 0);
    delete c.id; delete c.locked;
    saveDrawing(c);
    state.tool.sel = c.id; requestLayers(); emit();
    return c;
  }
  function lockAll(on) {
    var arr = allDrawings();
    if (!arr.length) return;
    pushUndo();
    arr.forEach(function (d) { if (on) d.locked = true; else delete d.locked; });
    Store.save(); requestLayers(); emit();
  }
  function clearDrawings() {
    if (!allDrawings().length) return;
    pushUndo();
    delete Store.data.drawings[pairKey()];
    state.tool.sel = null;
    Store.save();
    requestLayers(); emit();
  }

  /* ---------- 拖曳：畫筆、移動整條線、拖控制點 ----------
   * 在圖表外層先攔截（capture），拖線時不讓圖表跟著平移。只在畫線面板開著時作用。 */
  var cap = null;
  function evPt(e) {
    var p = e.touches && e.touches.length ? e.touches[0] : e.changedTouches && e.changedTouches.length ? e.changedTouches[0] : e;
    if (!state.el || p.clientX === undefined) return null;
    var r = state.el.getBoundingClientRect(), s = paneSize();
    var x = p.clientX - r.left - leftW(), y = p.clientY - r.top;
    return { x: x, y: y, inside: x >= 0 && x <= s.W && y >= 0 && y <= s.H };
  }
  function block(e) {
    e.stopPropagation();
    if (e.cancelable && e.type !== 'pointerdown' && e.type !== 'mousedown') e.preventDefault();
  }
  function onDown(e) {
    if (cap) { block(e); return; }
    var t = state.tool;
    if (!state.chart || !DR || !state.drawEdit) return;
    if (e.button !== undefined && e.button > 0 && e.type !== 'touchstart') return;
    var q = evPt(e);
    if (!q || !q.inside) return;
    var time = xToTime(q.x), price = yToPrice(q.y);
    if (time === null || price === null) return;
    var P = { t: Math.round(time), p: +price.toPrecision(10) };
    if (t.mode && DR.byId[t.mode] && DR.need(t.mode) !== 0 && isTouch(e)) {
      // 手指畫線：點一下就在手指的位置放點；按住拖動時，十字會在手指上方，放開才放點（手指不會擋住要點的位置）
      cap = { kind: 'aim', sx: q.x, sy: q.y, last: q, moved: false };
      t.loupe = snapPane();
      block(e);
      return;
    }
    if (t.mode && DR.byId[t.mode] && DR.need(t.mode) === 0) {
      cap = { kind: 'free', pts: [P], last: q, mode: t.mode };
      t.drag = { id: '__free', cur: DR.setPts({ type: t.mode, color: Store.data.settings.drawColor }, [P, P]) };
    } else if (!t.mode) {
      var cv = drawCv(), target = null, hIdx = -1;
      var sel = t.sel ? findDrawing(t.sel) : null;
      if (sel && !sel.hidden && !Store.data.settings.hideDrawings) {
        var g = DR.geom(sel, cv);
        hIdx = DR.hitHandle(g, q.x, q.y, 18);
        if (hIdx >= 0 || DR.hit(g, q.x, q.y) < 14) target = sel;
      }
      // 手指：沒選取的線要先點一下選取，才能拖（不然在線旁邊平移圖表會一直誤抓到線）
      if (!target && isTouch(e)) return;
      if (!target) { target = hitDrawing(q.x, q.y); hIdx = -1; }
      if (!target) return;
      if (t.sel !== target.id) { t.sel = target.id; requestLayers(); emit(); }
      if (target.locked) return; // 鎖住的線可以選取，但不能拖
      cap = { kind: hIdx >= 0 && target.type !== 'brush' && target.type !== 'highlighter' ? 'handle' : 'move', id: target.id, idx: hIdx, orig: JSON.parse(JSON.stringify(target)), start: P, last: q, moved: false };
    } else return;
    block(e);
  }
  function onMove(e) {
    if (!cap) return;
    block(e);
    var q = evPt(e);
    if (!q) return;
    if (cap.kind === 'aim') {
      if (!cap.moved && Math.abs(q.x - cap.sx) + Math.abs(q.y - cap.sy) < 8) return;
      cap.moved = true;
      var sz = paneSize(), ax = Math.max(0, Math.min(sz.W - 1, q.x)), ay = Math.max(0, Math.min(sz.H - 1, q.y - AIM_OFF));
      var at = xToTime(ax), ap = yToPrice(ay);
      state.tool.aim = { x: ax, y: ay };
      if (at !== null && ap !== null) state.tool.hover = snapPt(ax, ay, at, ap);
      if (state.layers.draw) state.layers.draw.request();
      return;
    }
    var t = state.tool, time = xToTime(q.x), price = yToPrice(q.y);
    if (time === null || price === null) return;
    if (Math.abs(q.x - cap.last.x) + Math.abs(q.y - cap.last.y) < 3) return;
    cap.last = q; cap.moved = true;
    if (cap.kind === 'free') {
      cap.pts.push({ t: Math.round(time), p: +price.toPrecision(10) });
      if (cap.pts.length > 3000) cap.pts.shift();
      t.drag.cur = DR.setPts({ type: cap.mode, color: Store.data.settings.drawColor }, cap.pts);
    } else if (cap.kind === 'handle') {
      var P = snapPt(q.x, q.y, time, price), arr = DR.pts(cap.orig);
      arr[cap.idx] = P;
      t.drag = { id: cap.id, cur: DR.setPts(JSON.parse(JSON.stringify(cap.orig)), arr) };
    } else {
      t.drag = { id: cap.id, cur: DR.moved(cap.orig, time - cap.start.t, price - cap.start.p) };
    }
    if (state.layers.draw) state.layers.draw.request();
  }
  function onUp(e) {
    if (!cap) return;
    block(e);
    var c = cap, t = state.tool;
    cap = null;
    if (c.kind === 'aim') {
      var ax = c.moved && t.aim ? t.aim.x : c.sx, ay = c.moved && t.aim ? t.aim.y : c.sy;
      t.aim = null; t.loupe = null;
      t.justDragged = Date.now();
      placePoint(ax, ay);
      requestLayers(); emit();
      return;
    }
    var cur = t.drag && t.drag.cur;
    t.drag = null;
    t.justDragged = Date.now();
    if (c.kind === 'free') {
      var arr = DR.thin(c.pts, 2, drawCv());
      if (arr.length >= 2) { var d = DR.setPts({ type: c.mode }, arr); saveDrawing(d); afterSave(d); }
      else { requestLayers(); emit(); }
      return;
    }
    if (!c.moved || !cur) { t.justDragged = 0; requestLayers(); return; }
    var pk = pairKey(), list = Store.data.drawings[pk] || [];
    var i = list.findIndex(function (d) { return d.id === c.id; });
    if (i >= 0) {
      pushUndo();
      cur.id = c.id;
      list[i] = cur;
      Store.save();
    }
    requestLayers(); emit();
  }
  var AIM_OFF = 72; // 瞄準十字在手指上方多少像素
  function isTouch(e) { return e.pointerType ? e.pointerType !== 'mouse' : /^touch/.test(e.type || ''); }
  // 系統把觸控收回去（來電、手勢、捲動）：放掉正在拖的東西，不然之後的點擊都會被攔下
  function onCancel() {
    if (!cap) return;
    cap = null;
    var t = state.tool;
    t.drag = null; t.aim = null; t.loupe = null;
    requestLayers(); emit();
  }
  function bindDrag(el) {
    if (!el || el._drawBound) return;
    el._drawBound = true;
    var opt = { capture: true, passive: false };
    var hasPointer = !!window.PointerEvent;
    if (hasPointer) {
      el.addEventListener('pointerdown', onDown, opt);
      window.addEventListener('pointermove', onMove, opt);
      window.addEventListener('pointerup', onUp, opt);
    }
    // 觸控和滑鼠事件：拖曳時一律攔下，不讓圖表平移；沒有 pointer 事件的舊瀏覽器用它們來拖
    el.addEventListener('touchstart', function (e) { if (cap || !hasPointer) onDown(e); }, opt);
    el.addEventListener('mousedown', function (e) { if (cap || !hasPointer) onDown(e); }, opt);
    window.addEventListener('touchmove', function (e) { if (cap) onMove(e); }, opt);
    window.addEventListener('mousemove', function (e) { if (cap && !hasPointer) onMove(e); else if (cap) block(e); }, opt);
    window.addEventListener('touchend', function (e) { if (cap) onUp(e); }, opt);
    window.addEventListener('mouseup', function (e) { if (cap && !hasPointer) onUp(e); else if (cap) block(e); }, opt);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('touchcancel', onCancel, true);
    window.addEventListener('blur', onCancel);
  }

  /* ---------- 回放 ---------- */
  function startReplayAt(idx) {
    var r = state.replay;
    r.active = true; r.idx = idx; r.playing = false;
    recompute(); build(); writeNote(); emit();
    state.chart.timeScale().scrollToRealTime();
  }
  function stepReplay(n) {
    var r = state.replay;
    if (!r.active) return;
    var max = state.full.length - 1;
    r.idx = Math.max(1, Math.min(max, r.idx + n));
    recompute();
    refreshData(false);
    state.chart.timeScale().scrollToRealTime();
    writeNote();
    if (r.idx >= max) { pauseReplay(); if (window.App) App.toast('已回放到最新的 K 線'); }
    emit();
  }
  function playReplay() {
    var r = state.replay;
    if (!r.active) return;
    if (r.idx >= state.full.length - 1) r.idx = Math.max(5, state.full.length - 101);
    r.playing = true;
    clearInterval(r.timer);
    r.timer = setInterval(function () { stepReplay(1); }, Math.max(60, 1000 / r.speed));
    emit();
  }
  function pauseReplay() { var r = state.replay; r.playing = false; clearInterval(r.timer); emit(); }
  function setReplaySpeed(s) { state.replay.speed = s; if (state.replay.playing) playReplay(); emit(); }
  function stopReplay(silent) {
    var r = state.replay;
    clearInterval(r.timer);
    var was = r.active;
    r.active = false; r.playing = false;
    if (was && !silent) { recompute(); build(); writeNote(); }
    if (was) emit();
  }

  /* ---------- 主要的 K 線（或線圖）---------- */
  function addMainSeries(chart, type, c, pf) {
    var base = { priceFormat: pf, priceLineColor: '#888888' };
    if (type === 'bar') return chart.addSeries(LWC.BarSeries, Object.assign(base, { upColor: c.upBorder, downColor: c.downBorder, thinBars: false }), 0);
    if (type === 'line') return chart.addSeries(LWC.LineSeries, Object.assign(base, { color: '#e8e8e8', lineWidth: 2 }), 0);
    if (type === 'area') return chart.addSeries(LWC.AreaSeries, Object.assign(base, { lineColor: '#e8e8e8', topColor: 'rgba(232,232,232,0.28)', bottomColor: 'rgba(232,232,232,0.02)', lineWidth: 2 }), 0);
    if (type === 'baseline') {
      var v = state.view, avg = 0;
      v.forEach(function (x) { avg += x.close; });
      avg = v.length ? avg / v.length : 0;
      return chart.addSeries(LWC.BaselineSeries, Object.assign(base, {
        baseValue: { type: 'price', price: avg },
        topLineColor: 'rgba(' + c.buyRGB + ',1)', topFillColor1: 'rgba(' + c.buyRGB + ',0.28)', topFillColor2: 'rgba(' + c.buyRGB + ',0.05)',
        bottomLineColor: 'rgba(' + c.sellRGB + ',1)', bottomFillColor1: 'rgba(' + c.sellRGB + ',0.05)', bottomFillColor2: 'rgba(' + c.sellRGB + ',0.28)'
      }), 0);
    }
    var opts = {
      upColor: c.up, downColor: c.down,
      borderUpColor: c.upBorder, borderDownColor: c.downBorder,
      wickUpColor: c.upWick, wickDownColor: c.downWick
    };
    if (type === 'hollow') { opts.upColor = 'rgba(0,0,0,0)'; opts.downColor = c.bodyDown; opts.borderDownColor = c.bodyDown; }
    return chart.addSeries(LWC.CandlestickSeries, Object.assign(base, opts), 0);
  }
  function mainData(times) {
    var t = state.opts.chartType, v = state.view;
    if (t === 'line' || t === 'area' || t === 'baseline') return v.map(function (x, i) { return { time: times[i], value: x.close }; });
    return v.map(function (x, i) { return { time: times[i], open: x.open, high: x.high, low: x.low, close: x.close }; });
  }
  function applyScale() {
    if (!state.chart) return;
    var o = state.opts, mode = o.scaleMode;
    if (o.compare.length && Object.keys(state.cmp).some(function (k) { return state.cmp[k].rows && state.cmp[k].rows.length; }) && mode !== 'indexed') mode = 'percent';
    state.scaleUsed = mode;
    state.chart.priceScale('right').applyOptions({ mode: SCALE_MODE[mode], invertScale: !!o.invertScale });
  }
  function refreshCompare(times) {
    if (!state.series.cmp) return;
    times = times || state.view.map(function (x) { return x.time + TZ_SHIFT; });
    var tset = {};
    state.view.forEach(function (x, i) { tset[x.time] = times[i]; });
    Object.keys(state.series.cmp).forEach(function (key) {
      var rows = state.cmp[key] ? state.cmp[key].rows : [];
      var out = [];
      rows.forEach(function (r) { if (tset[r.time] !== undefined) out.push({ time: tset[r.time], value: r.close }); });
      state.series.cmp[key].setData(out);
    });
  }

  /* ---------- 指標庫的指標 ---------- */
  function studyList() {
    return (state.opts.studies || []).filter(function (st) { return !st.hidden && window.Studies && Studies.DEFS[st.type]; });
  }
  function runStudies() {
    if (!window.Studies) return null;
    var list = studyList();
    if (!list.length) { state.studyRes = null; return null; }
    try { state.studyRes = Studies.runAll(state.view, list, { tfSec: tfSec() }); }
    catch (e) { state.studyRes = null; state.studyErr = '指標計算失敗：' + (e.message || e); }
    return state.studyRes;
  }
  function buildStudies(chart, pane, pf) {
    state.stSeries = {};
    state.studyErr = '';
    var res = runStudies();
    if (!res) return pane;
    var paneOf = {}, ci = 0, errs = [];
    studyList().forEach(function (st) {
      var r = res[st.id];
      if (!r) return;
      if (r.error) { errs.push(Studies.label(st) + '：' + r.error); return; }
      if (r.note) errs.push(Studies.label(st) + '：' + r.note);
      var pi = 0;
      if (!r.overlay) {
        var key = r.pane || st.id;
        if (paneOf[key] === undefined) { if (pane > 9) { errs.push(Studies.label(st) + '：下方窗格太多了'); return; } paneOf[key] = pane++; }
        pi = paneOf[key];
      }
      var sp = r.overlay ? pf : null;
      if (!sp) {
        var mx = 0;
        r.outputs.forEach(function (a) { for (var i = a.length - 1; i >= 0 && i > a.length - 50; i--) if (isFinite(a[i])) mx = Math.max(mx, Math.abs(a[i])); });
        var pr = mx >= 1000 ? 0 : mx >= 10 ? 2 : mx >= 0.1 ? 3 : 6;
        sp = { type: 'price', precision: pr, minMove: (1 / Math.pow(10, pr)) };
      }
      var list = [];
      r.plots.forEach(function (pl, k) {
        var color = k === 0 && st.color ? st.color : STUDY_COLORS[(ci + k) % STUDY_COLORS.length];
        var common = { priceFormat: sp, priceLineVisible: false, lastValueVisible: !r.overlay && k === 0, crosshairMarkerVisible: false, title: '' };
        var se;
        if (pl.type === 'hist') se = chart.addSeries(LWC.HistogramSeries, Object.assign(common, { color: color }), pi);
        else if (pl.type === 'dots') se = chart.addSeries(LWC.LineSeries, Object.assign(common, { color: color, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: pl.sparse ? 3 : 1.5 }), pi);
        else se = chart.addSeries(LWC.LineSeries, Object.assign(common, { color: color, lineWidth: 1, lineType: pl.type === 'step' ? 1 : 0 }), pi);
        se._color = color;
        list.push(se);
      });
      if (list[0]) (r.levels || []).forEach(function (lv) {
        list[0].createPriceLine({ price: lv, color: '#555555', lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
      });
      state.stSeries[st.id] = list;
      ci += Math.max(1, r.plots.length);
    });
    if (errs.length) state.studyErr = errs.join('；');
    return pane;
  }
  function studyTime(times, j) {
    var n = times.length;
    if (j < n) return times[j];
    return times[n - 1] + (j - n + 1) * (timeBased() ? tfSec() : 1);
  }
  function refreshStudies(times) {
    if (!Object.keys(state.stSeries).length) return;
    var res = runStudies();
    if (!res) return;
    var c = col(), n = times.length;
    Object.keys(state.stSeries).forEach(function (id) {
      var r = res[id], list = state.stSeries[id];
      if (!r || r.error) return;
      list.forEach(function (se, k) {
        var a = r.outputs[k], pl = r.plots[k];
        if (!a || !pl) { se.setData([]); return; }
        var sh = pl.shift || 0, out = [], started = false;
        for (var i = 0; i < a.length; i++) {
          var j = i + sh;
          if (j < 0 || j >= n + Math.max(0, sh)) continue;
          var v = a[i], t = studyTime(times, j);
          if (v === null || v === undefined || !isFinite(v)) {
            if (!pl.sparse && started && j < n) out.push({ time: t });
            continue;
          }
          started = true;
          if (pl.type === 'hist') out.push({ time: t, value: v, color: 'rgba(' + (v >= 0 ? c.buyRGB : c.sellRGB) + ',0.65)' });
          else out.push({ time: t, value: v });
        }
        se.setData(out);
      });
    });
  }

  /* ---------- 建圖 ---------- */
  function build() {
    destroyChart();
    if (!state.el) return;
    var o = state.opts;
    var c = col();
    var chart = LWC.createChart(state.el, {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: '#070d16' },
        textColor: '#9fb2c9',
        fontSize: 11,
        attributionLogo: false,
        panes: { separatorColor: '#1a2a42', separatorHoverColor: '#2c4466', enableResize: true }
      },
      grid: { vertLines: { color: '#0f1a2a' }, horzLines: { color: '#0f1a2a' } },
      rightPriceScale: { borderColor: '#1a2a42' },
      timeScale: { borderColor: '#1a2a42', timeVisible: o.tf !== '1d' && o.tf !== '1w', secondsVisible: !!Ex.TF[o.tf].seconds, rightOffset: 6 },
      crosshair: {
        mode: 0,
        vertLine: { color: '#6b7280', labelBackgroundColor: '#1e3150' },
        horzLine: { color: '#6b7280', labelBackgroundColor: '#1e3150' }
      },
      localization: { locale: 'zh-TW' }
    });
    state.chart = chart;

    var lastPrice = state.view.length ? state.view[state.view.length - 1].close : 0;
    var prec = precisionFor(lastPrice);
    var pf = { type: 'price', precision: prec, minMove: (1 / Math.pow(10, prec)) };
    var ind = o.indicators;

    state.series.candle = addMainSeries(chart, o.chartType, c, pf);
    state.series.candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: ind.volume ? 0.24 : 0.06 } });
    applyScale();
    // 疊加比較
    state.series.cmp = {};
    o.compare.forEach(function (key, i) {
      if (!state.cmp[key] || !state.cmp[key].rows.length) return;
      state.series.cmp[key] = chart.addSeries(LWC.LineSeries, {
        color: CMP_COLORS[i % 3], lineWidth: 2, priceFormat: pf, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, title: key.split('/')[0]
      }, 0);
    });

    if (ind.volume) {
      state.series.volume = chart.addSeries(LWC.HistogramSeries, {
        priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false
      }, 0);
      state.series.volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    }
    if (ind.ma) {
      state.series.ma = o.maPeriods.map(function (p, i) {
        return chart.addSeries(LWC.LineSeries, {
          color: MA_STYLE[i].color, lineStyle: MA_STYLE[i].lineStyle, lineWidth: 1,
          priceFormat: pf, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, title: ''
        }, 0);
      });
    }
    var pane = 1;
    var small = { type: 'volume' };
    if (ind.rsi) {
      state.series.rsi = chart.addSeries(LWC.LineSeries, {
        color: '#ffffff', lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 }
      }, pane);
      state.series.rsi.createPriceLine({ price: 70, color: '#555555', lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
      state.series.rsi.createPriceLine({ price: 30, color: '#555555', lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
      pane++;
    }
    if (ind.macd) {
      state.series.macdHist = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane);
      state.series.macd = chart.addSeries(LWC.LineSeries, { color: '#ffffff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf }, pane);
      state.series.macdSignal = chart.addSeries(LWC.LineSeries, { color: '#888888', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf }, pane);
      pane++;
    }
    if (ind.delta) {
      state.series.delta = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: true, priceFormat: small, title: 'Delta' }, pane);
      pane++;
    }
    if (ind.cvd) {
      state.series.cvd = chart.addSeries(LWC.LineSeries, { color: '#ffffff', lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false, priceFormat: small, title: '累積Δ' }, pane);
      pane++;
    }
    if (ind.oi && Futures.supported(o.quote)) {
      state.series.oi = chart.addSeries(LWC.LineSeries, { color: '#d9d9d9', lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false, priceFormat: small, title: 'OI' }, pane);
      pane++;
    }
    if (ind.liq && Futures.supported(o.quote)) {
      state.series.liqLong = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: small, color: 'rgba(' + c.sellRGB + ',0.8)', title: '爆倉' }, pane);
      state.series.liqShort = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: small, color: 'rgba(' + c.buyRGB + ',0.8)' }, pane);
      pane++;
    }
    pane = buildStudies(chart, pane, pf);
    var panes = chart.panes();
    if (panes.length > 1) {
      // 主圖至少佔一半以上，下方窗格各佔一份
      panes[0].setStretchFactor(2 + (panes.length - 1));
      for (var i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
    }

    // 自訂繪圖層
    var cs = state.series.candle;
    state.layers.heat = new Layer('bottom', drawHeat);
    state.layers.vp = new Layer('normal', drawVP);
    state.layers.fp = new Layer('top', drawFootprint);
    state.layers.bub = new Layer('top', drawBubbles);
    state.layers.liq = new Layer('top', drawLiqs);
    state.layers.draw = new Layer('top', drawDrawings);
    Object.keys(state.layers).forEach(function (k) { cs.attachPrimitive(state.layers[k]); });

    chart.subscribeCrosshairMove(function (param) {
      legend(param);
      // 多圖同步十字線：只有使用者自己滑動時才傳出去
      if (param && param.sourceEvent && timeBased()) {
        var rt = param.time !== undefined ? param.time - TZ_SHIFT : null;
        state.crossFns.forEach(function (fn) { try { fn(rt); } catch (e) {} });
      }
      if (state.tool.mode && state.tool.pts.length && param && param.point && (param.paneIndex === undefined || param.paneIndex === 0)) {
        var tt = xToTime(param.point.x), pp = yToPrice(param.point.y);
        if (tt !== null && pp !== null) { state.tool.hover = snapPt(param.point.x, param.point.y, tt, pp); state.layers.draw.request(); }
      }
    });
    chart.subscribeClick(onClick);
    // 點兩下：回到最新、價格自動縮放（跟 TradingView 一樣）
    if (chart.subscribeDblClick) chart.subscribeDblClick(function (param) {
      if (state.tool.mode) return;
      if (param && param.point && hitDrawing(param.point.x, param.point.y)) return;
      resetView();
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(function () { if (state.opts && state.opts.indicators.footprint) writeNoteSoon(); });
    chart.timeScale().subscribeVisibleTimeRangeChange(function (r) {
      if (!r || state.syncing > Date.now() || !timeBased() || !state.rangeFns.length) return;
      var rr = { from: r.from - TZ_SHIFT, to: r.to - TZ_SHIFT };
      state.rangeFns.forEach(function (fn) { try { fn(rr); } catch (e) {} });
    });
    refreshData(true);
    refreshAlertLines();
  }

  function resetView() {
    if (!state.chart) return;
    try {
      state.chart.timeScale().resetTimeScale();
      state.chart.timeScale().scrollToRealTime();
      state.chart.priceScale('right').applyOptions({ autoScale: true });
    } catch (e) {}
  }

  var noteTimer = null;
  function writeNoteSoon() { clearTimeout(noteTimer); noteTimer = setTimeout(writeNote, 300); }

  function refreshAlertLines() {
    var cs = state.series.candle;
    if (!cs) return;
    state.alertLines.forEach(function (l) { try { cs.removePriceLine(l); } catch (e) {} });
    state.alertLines = [];
    Store.data.alerts.forEach(function (a) {
      if (a.kind !== 'price' || !a.active || a.pair !== pairKey()) return;
      state.alertLines.push(cs.createPriceLine({ price: a.value, color: '#bbbbbb', lineStyle: 1, lineWidth: 1, axisLabelVisible: true, title: '警報' }));
    });
  }

  function lineData(times, vals) {
    var out = [];
    for (var i = 0; i < vals.length; i++) if (vals[i] !== null && vals[i] !== undefined && isFinite(vals[i])) out.push({ time: times[i], value: vals[i] });
    return out;
  }

  /* 每根 K 線的 Delta：
   * 1) 幣安單一交易所：用 K 線裡的主動買量，精確。
   * 2) 有完整逐筆成交的 K 線：主動買 − 主動賣。
   * 3) 合併圖其他 K 線：用幣安主動買比例 × 合併成交量估算（est=true，顏色較淡）。 */
  function deltas() {
    var o = state.opts, v = state.view, out = [];
    for (var i = 0; i < v.length; i++) {
      var c = v[i], s = state.agg && state.agg.get(c.time);
      if (o.exchange === 'binance' && c.buyVol !== undefined) out.push({ v: 2 * c.buyVol - c.volume, est: false });
      else if (s && s.full && s.n) out.push({ v: s.buy - s.sell, est: false });
      else if (c.buyRatio !== undefined) out.push({ v: c.volume * (2 * c.buyRatio - 1), est: true });
      else out.push(null);
    }
    return out;
  }

  function refreshData(fit) {
    if (!state.chart) return;
    var o = state.opts;
    var c = col();
    var v = state.view;
    var times = v.map(function (x) { return x.time + TZ_SHIFT; });
    var closes = v.map(function (x) { return x.close; });
    state.series.candle.setData(mainData(times));
    if (state.series.volume) {
      state.series.volume.setData(v.map(function (x, i) { return { time: times[i], value: x.volume, color: x.close >= x.open ? c.volUp : c.volDown }; }));
    }
    state.calc = { times: times };
    if (state.series.ma) {
      state.calc.ma = o.maPeriods.map(function (p, i) {
        var arr = Ind.sma(closes, p);
        state.series.ma[i].setData(lineData(times, arr));
        return arr;
      });
    }
    if (state.series.rsi) {
      state.calc.rsi = Ind.rsi(closes, 14);
      state.series.rsi.setData(lineData(times, state.calc.rsi));
    }
    if (state.series.macd) {
      var m = Ind.macd(closes, 12, 26, 9);
      state.calc.macd = m;
      state.series.macd.setData(lineData(times, m.macd));
      state.series.macdSignal.setData(lineData(times, m.signal));
      var hist = [];
      for (var i = 0; i < m.hist.length; i++) {
        if (m.hist[i] === null) continue;
        var prev = i > 0 ? m.hist[i - 1] : null;
        var rising = prev === null || m.hist[i] >= prev;
        var colr = m.hist[i] >= 0 ? (rising ? c.volUp.replace(/[\d.]+\)$/, '0.75)') : c.volUp) : (rising ? c.volDown : c.volDown.replace(/[\d.]+\)$/, '0.6)'));
        hist.push({ time: times[i], value: m.hist[i], color: colr });
      }
      state.series.macdHist.setData(hist);
    }
    refreshFlowSeries(times);
    refreshCompare(times);
    refreshStudies(times);
    if (fit) {
      var n = v.length;
      if (n > 120) state.chart.timeScale().setVisibleLogicalRange({ from: n - 120, to: n + 5 });
      else state.chart.timeScale().fitContent();
    }
    legend(null);
    requestLayers();
  }

  function refreshFlowSeries(times) {
    var o = state.opts, c = col(), v = state.view;
    times = times || v.map(function (x) { return x.time + TZ_SHIFT; });
    if (state.agg && anyFlowInd(o)) state.agg.refresh();
    if (state.series.delta || state.series.cvd) {
      var ds = deltas();
      state.calc.delta = ds;
      if (state.series.delta) {
        var dd = [];
        ds.forEach(function (d, i) {
          if (!d) return;
          var a = d.est ? 0.35 : 0.85;
          dd.push({ time: times[i], value: d.v, color: 'rgba(' + (d.v >= 0 ? c.buyRGB : c.sellRGB) + ',' + a + ')' });
        });
        state.series.delta.setData(dd);
      }
      var cum = 0, started = false, cv = [];
      ds.forEach(function (d, i) { if (d) { cum += d.v; started = true; } cv.push(started ? cum : null); });
      state.calc.cvd = cv;
      if (state.series.cvd) state.series.cvd.setData(lineData(times, cv));
    }
    if (state.series.oi) {
      var oi = Futures.oiForCandles(flowExs(), v.map(function (x) { return x.time; }), tfSec());
      state.calc.oi = oi.values; state.oiUsed = oi.used;
      state.series.oi.setData(lineData(times, oi.values));
    }
    if (state.series.liqLong) {
      var tf = tfSec(), L = [], S = [], sums = v.map(function () { return [0, 0]; });
      if (v.length) {
        var list = Futures.liqs(flowExs(), v[0].time * 1000, replayEnd() * 1000);
        list.forEach(function (l) {
          var idx = Math.floor((l.t / 1000 - v[0].time) / tf);
          // K 線時間不一定連續，往回找對的那根
          while (idx >= v.length || (idx >= 0 && v[idx].time > l.t / 1000)) idx--;
          if (idx < 0) return;
          sums[idx][l.side === 'long' ? 0 : 1] += l.usd;
        });
      }
      sums.forEach(function (s2, i) { L.push({ time: times[i], value: -s2[0] }); S.push({ time: times[i], value: s2[1] }); });
      state.calc.liq = sums;
      state.series.liqLong.setData(L);
      state.series.liqShort.setData(S);
    }
  }

  /* 每秒更新訂單流相關畫面 */
  function startTimer() {
    clearInterval(state.timer);
    var n = 0;
    state.timer = setInterval(function () {
      if (!state.chart || document.visibilityState === 'hidden') return;
      n++;
      var o = state.opts;
      if (state.replay.active) { requestLayers(); return; }
      if (!state.lastParam) legend(null); // 收線倒數
      var tf = tfSec();
      var heavy = tf >= 14400 ? 3 : 1; // 4 小時、日線重算比較久，三秒一次
      if ((anyFlowInd(o) || o.indicators.oi || o.indicators.liq) && n % heavy === 0) {
        refreshFlowSeries();
        legend(state.lastParam || null);
      }
      if (o.indicators.heatmap || o.indicators.footprint || o.indicators.bubbles || o.indicators.liq || o.indicators.vprofile) requestLayers();
      if (n % 5 === 0) writeNote();
    }, 1000);
  }

  function fmt(n, prec) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: prec, maximumFractionDigits: prec });
  }
  function fmtPrice(n) { return fmt(n, precisionFor(n)); }
  function fmtVol(n) {
    if (!isFinite(n)) return '—';
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return s + (a / 1e3).toFixed(2) + 'K';
    return s + a.toFixed(2);
  }

  function legend(param) {
    if (!state.legendEl) return;
    state.lastParam = param;
    var v = state.view;
    if (!v.length) { state.legendEl.innerHTML = ''; return; }
    var idx = v.length - 1;
    if (param && param.time !== undefined && state.calc) {
      var j = state.calc.times.indexOf(param.time);
      if (j >= 0) idx = j;
    }
    var c = v[idx];
    var prec = precisionFor(c.close);
    var o = state.opts;
    var chg = c.open ? (c.close - c.open) / c.open * 100 : 0;
    var html = '';
    if (o.showTitle) html += '<div class="lg-title">' + escapeHtml(o.base + '/' + o.quote) + '　' + escapeHtml(Ex.TF[o.tf].label || o.tf) + '　' + escapeHtml(o.exchange === 'combined' ? '合併' : Ex.NAMES[o.exchange]) + '</div>';
    var cd = '';
    if (!state.replay.active && timeBased() && state.raw.length && (!param || idx === v.length - 1)) {
      var left = Math.floor(state.raw[state.raw.length - 1].time + tfSec() - Date.now() / 1000);
      if (left >= 0 && left <= tfSec()) cd = '　<span class="cd">' + countdown(left) + '</span>';
    }
    html += '<div>開 ' + fmt(c.open, prec) + '　高 ' + fmt(c.high, prec) + '　低 ' + fmt(c.low, prec) + '　收 ' + fmt(c.close, prec) +
      '　<b>' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</b>' + cd + '</div>';
    if (o.indicators.volume) {
      var vol = '量 ' + fmtVol(c.volume);
      if (c.parts) {
        var ps = Object.keys(c.parts).map(function (ex) { return Ex.NAMES[ex] + ' ' + fmtVol(c.parts[ex]); });
        if (ps.length > 1) vol += '（' + ps.join('，') + '）';
      }
      html += '<div>' + vol + '</div>';
    }
    if (o.indicators.ma && state.calc && state.calc.ma) {
      html += '<div>' + o.maPeriods.map(function (p, i) {
        return '<span class="ma ma' + i + '">MA' + p + ' ' + fmt(state.calc.ma[i][idx], prec) + '</span>';
      }).join('　') + '</div>';
    }
    if (o.indicators.rsi && state.calc && state.calc.rsi) html += '<div>RSI(14) ' + fmt(state.calc.rsi[idx], 2) + '</div>';
    if (o.indicators.macd && state.calc && state.calc.macd) {
      var m = state.calc.macd;
      html += '<div>MACD(12,26,9) ' + fmt(m.macd[idx], prec) + '　訊號 ' + fmt(m.signal[idx], prec) + '　柱 ' + fmt(m.hist[idx], prec) + '</div>';
    }
    var flowBits = [];
    if ((o.indicators.delta || o.indicators.cvd) && state.calc && state.calc.delta) {
      var d = state.calc.delta[idx];
      if (o.indicators.delta) flowBits.push('Delta ' + (d ? (d.v >= 0 ? '+' : '') + fmtVol(d.v) + (d.est ? '（估）' : '') : '—'));
      if (o.indicators.cvd && state.calc.cvd) flowBits.push('累積Δ ' + fmtVol(state.calc.cvd[idx]));
    }
    if (o.indicators.oi && state.calc && state.calc.oi) flowBits.push('OI ' + fmtVol(state.calc.oi[idx]));
    var flow2 = [];
    if (o.indicators.liq && state.calc && state.calc.liq && state.calc.liq[idx]) {
      var lq = state.calc.liq[idx];
      flow2.push('爆倉 多' + fmtAmt(lq[0]) + '／空' + fmtAmt(lq[1]));
    }
    if (o.indicators.vprofile && state.vp) flow2.push('POC ' + fmtPrice(state.vp.poc * state.vp.step) + (state.vp.est ? '(估)' : ''));
    if (o.indicators.bubbles) { var thr = bigThreshold(); flow2.push('大單≥' + (thr ? fmtAmt(thr) : '統計中')); }
    if (flowBits.length) html += '<div>' + flowBits.join('　') + '</div>';
    if (flow2.length) html += '<div>' + flow2.join('　') + '</div>';
    Object.keys(state.cmp).forEach(function (key, i) {
      var cm = state.cmp[key];
      if (!cm.rows || !cm.rows.length || !state.series.cmp || !state.series.cmp[key]) return;
      var r0 = null;
      for (var k = cm.rows.length - 1; k >= 0; k--) if (cm.rows[k].time <= c.time) { r0 = cm.rows[k]; break; }
      html += '<div><span style="color:' + CMP_COLORS[i % 3] + '">■</span> ' + escapeHtml(key) + ' ' + (r0 ? fmtPrice(r0.close) : '—') + '</div>';
    });
    if (state.studyRes) {
      studyList().forEach(function (st) {
        var r = state.studyRes[st.id], list = state.stSeries[st.id];
        if (!r || r.error || !list) return;
        var vals = r.plots.map(function (pl, k) {
          var a = r.outputs[k], vi = idx - (pl.shift || 0);
          var val = a && vi >= 0 && vi < a.length ? a[vi] : null;
          var pr = isFinite(val) ? Math.min(8, precisionFor(Math.abs(val) || 1)) : 2;
          return '<span style="color:' + (list[k] ? list[k]._color : '#ccc') + '">' + fmt(val, pr) + '</span>';
        });
        html += '<div class="lg-st">' + escapeHtml(Studies.label(st)) + ' ' + vals.join(' ') + '</div>';
      });
    }
    state.legendEl.innerHTML = html;
  }
  function countdown(sec) {
    var d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60), ss = sec % 60;
    var p2 = function (x) { return ('0' + x).slice(-2); };
    return (d ? d + '天 ' : '') + (d || h ? p2(h) + ':' : '') + p2(m) + ':' + p2(ss);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
  }

  function hide() {
    state.token++;
    closeStreams();
    stopReplay(true);
    state.tool.mode = null; state.tool.pts = []; state.tool.sel = null; state.tool.drag = null; state.tool.aim = null; state.tool.loupe = null;
    cap = null;
    clearInterval(state.timer);
    destroyChart();
  }

  // 只換指標、顏色或訂單流設定時，不重新下載 K 線
  function restyle(opts) {
    var n2 = normalize(opts);
    if (!state.opts || state.opts.base !== n2.base || state.opts.quote !== n2.quote ||
        state.opts.exchange !== n2.exchange || state.opts.tf !== n2.tf ||
        state.opts.compare.join() !== n2.compare.join() || (isMain && state.opts.chartType !== n2.chartType)) return show(opts);
    opts = n2;
    var needOI = opts.indicators.oi && !state.opts.indicators.oi;
    state.opts = opts;
    state.vp = null; state.vpKey = '';
    recompute();
    build();
    writeNote();
    startTimer();
    if (needOI) Futures.loadOI(opts.tf).then(function () { refreshData(false); writeNote(); });
    return Promise.resolve();
  }

  /* ---------- 多圖同步 ---------- */
  function setCrosshairTime(t) {
    if (!state.chart || !state.series.candle || !timeBased()) return;
    if (t === null || t === undefined) { state.chart.clearCrosshairPosition(); return; }
    var arr = state.tArr, n = arr.length;
    if (!n || t < arr[0]) { state.chart.clearCrosshairPosition(); return; }
    var lo = 0, hi = n - 1;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (arr[mid] <= t) lo = mid; else hi = mid - 1; }
    var bar = state.view[lo];
    try { state.chart.setCrosshairPosition(bar.close, bar.time + TZ_SHIFT, state.series.candle); } catch (e) {}
  }
  function setTimeRange(r) {
    if (!state.chart || !timeBased() || !state.view.length) return;
    state.syncing = Date.now() + 250;
    try { state.chart.timeScale().setVisibleRange({ from: r.from + TZ_SHIFT, to: r.to + TZ_SHIFT }); } catch (e) {}
  }

  /* ---------- 匯出 ---------- */
  function exportCSV() {
    var v = state.view;
    if (!v.length) return '';
    var o = state.opts, pad = function (x) { return ('0' + x).slice(-2); };
    var head = ['時間', '開', '高', '低', '收', '量'], cols = [];
    if (state.calc && state.calc.ma) o.maPeriods.forEach(function (p, i) { head.push('MA' + p); cols.push(state.calc.ma[i]); });
    if (state.calc && state.calc.rsi) { head.push('RSI14'); cols.push(state.calc.rsi); }
    if (state.calc && state.calc.macd) { head.push('MACD', 'MACD訊號', 'MACD柱'); cols.push(state.calc.macd.macd, state.calc.macd.signal, state.calc.macd.hist); }
    if (state.studyRes) studyList().forEach(function (st) {
      var r = state.studyRes[st.id];
      if (!r || r.error) return;
      r.plots.forEach(function (pl, k) {
        head.push(Studies.label(st) + (r.plots.length > 1 ? ' ' + pl.name : ''));
        var a = r.outputs[k], sh = pl.shift || 0;
        cols.push(v.map(function (_, j) { var vi = j - sh; return vi >= 0 && vi < a.length ? a[vi] : null; }));
      });
    });
    var q = function (x) { x = String(x); return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
    var lines = [head.map(q).join(',')];
    v.forEach(function (c, j) {
      var d = new Date(c.time * 1000);
      var ts = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
      var row = [ts, c.open, c.high, c.low, c.close, c.volume];
      cols.forEach(function (a) { var x = a ? a[j] : null; row.push(x === null || x === undefined || !isFinite(x) ? '' : +(+x).toPrecision(10)); });
      lines.push(row.map(q).join(','));
    });
    return '﻿' + lines.join('\n');
  }
  function screenshot() { return state.chart ? state.chart.takeScreenshot() : null; }

  return {
    mount: mount, show: show, restyle: restyle, hide: hide, _state: state, precisionFor: precisionFor,
    setTool: setTool, clearDrawings: clearDrawings, refreshAlertLines: refreshAlertLines,
    draw: { setEdit: setDrawEdit, finish: finishDrawing, select: selectDrawing, selected: selectedDrawing, update: updateDrawing, remove: deleteDrawing,
      duplicate: duplicateDrawing, lockAll: lockAll, undo: undoDrawing, hasUndo: hasUndo, list: allDrawings, cv: drawCv },
    replay: { start: function () { setTool('replay-pick'); }, play: playReplay, pause: pauseReplay, step: stepReplay, speed: setReplaySpeed, stop: function () { stopReplay(false); } },
    onChange: function (fn) { state.listeners.push(fn); },
    onCrosshair: function (fn) { state.crossFns = fn ? [fn] : []; },
    onRange: function (fn) { state.rangeFns = fn ? [fn] : []; },
    setCrosshairTime: setCrosshairTime, setTimeRange: setTimeRange,
    exportCSV: exportCSV, screenshot: screenshot, resetView: resetView,
    requestLayers: requestLayers,
    _t: { timeToX: timeToX, xToTime: xToTime, timeToLogical: timeToLogical, logicalToTime: logicalToTime, spacing: spacing, computeVP: computeVP, deltas: deltas, onClick: onClick, hitDrawing: hitDrawing, completeDrawing: completeDrawing, down: onDown, move: onMove, up: onUp }
  };
  } // makeChart

  window.ChartView = makeChart(true);
  window.ChartView.create = function () { return makeChart(false); };
  window.ChartView._fn = { heikin: heikin, renko: renko, rangeBars: rangeBars, lineBreak: lineBreak, niceNum: niceNum, atrOf: atrOf };
})();
