/* K 線圖畫面：使用 TradingView 開源的 Lightweight Charts（已放在 vendor 資料夾，離線也能載入）。
 * 2.0 起在 K 線上加畫：足跡圖、成交量分佈、掛單熱力圖、大單泡泡、爆倉、畫線、警報線，
 * 下方窗格可加 Delta、累積 Delta、未平倉量、爆倉量。另有行情回放。
 */
(function () {
  'use strict';

  var LWC = window.LightweightCharts;
  var Ex = window.Exchanges;
  var Ind = window.Indicators;

  // 圖表上的時間顯示成手機的當地時間
  var TZ_SHIFT = -new Date().getTimezoneOffset() * 60;

  var COLORS = {
    bw: { up: '#ffffff', down: '#000000', upBorder: '#ffffff', downBorder: '#9a9a9a', upWick: '#ffffff', downWick: '#9a9a9a', volUp: 'rgba(255,255,255,0.38)', volDown: 'rgba(255,255,255,0.16)',
          buyTxt: '#ffffff', sellTxt: '#9a9a9a', buyRGB: '255,255,255', sellRGB: '150,150,150', bodyDown: '#7a7a7a', heatRGB: '255,255,255' },
    gr: { up: '#26a69a', down: '#ef5350', upBorder: '#26a69a', downBorder: '#ef5350', upWick: '#26a69a', downWick: '#ef5350', volUp: 'rgba(38,166,154,0.45)', volDown: 'rgba(239,83,80,0.45)',
          buyTxt: '#4fd1c5', sellTxt: '#ff7b78', buyRGB: '38,166,154', sellRGB: '239,83,80', bodyDown: '#ef5350', heatRGB: '255,190,60' },
    rg: { up: '#ef5350', down: '#26a69a', upBorder: '#ef5350', downBorder: '#26a69a', upWick: '#ef5350', downWick: '#26a69a', volUp: 'rgba(239,83,80,0.45)', volDown: 'rgba(38,166,154,0.45)',
          buyTxt: '#ff7b78', sellTxt: '#4fd1c5', buyRGB: '239,83,80', sellRGB: '38,166,154', bodyDown: '#26a69a', heatRGB: '255,190,60' }
  };
  var MA_STYLE = [
    { color: '#ffffff', lineStyle: 0 },
    { color: '#b5b5b5', lineStyle: 2 },
    { color: '#7a7a7a', lineStyle: 1 }
  ];
  var FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];

  function precisionFor(p) {
    if (!p || !isFinite(p)) return 2;
    if (p >= 1000) return 2;
    if (p >= 10) return 3;
    if (p >= 1) return 4;
    if (p >= 0.01) return 6;
    return 8;
  }

  var state = {
    el: null, legendEl: null, noteEl: null,
    chart: null, series: {}, streams: [], layers: {}, alertLines: [],
    opts: null, byEx: {}, full: [], view: [], tArr: [], main: null, used: [],
    token: 0, pending: false, agg: null, timer: null,
    tool: { mode: null, a: null, hover: null },
    replay: { active: false, idx: 0, playing: false, speed: 1, timer: null },
    vp: null, vpKey: '', vpAt: 0,
    listeners: []
  };

  function mount(chartEl, legendEl, noteEl) {
    state.el = chartEl; state.legendEl = legendEl; state.noteEl = noteEl;
  }
  function emit() { state.listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); }

  function closeStreams() {
    state.streams.forEach(function (s) { s.close(); });
    state.streams = [];
  }

  function destroyChart() {
    if (state.chart) { state.chart.remove(); state.chart = null; }
    state.series = {}; state.layers = {}; state.alertLines = [];
  }

  function setNote(html) { if (state.noteEl) state.noteEl.innerHTML = html; }
  function tfSec() { return Ex.TF[state.opts.tf].sec; }
  function flowExs() { return state.opts.exchange === 'combined' ? Ex.LIST.slice() : [state.opts.exchange]; }
  function pairKey() { return state.opts.base + '/' + state.opts.quote; }
  function anyFlowInd(o) { var i = o.indicators; return i.footprint || i.delta || i.cvd || i.vprofile || i.bubbles; }

  /* 開圖。opts: {base, quote, exchange, tf, indicators, maPeriods, colorMode, flow} */
  function show(opts) {
    var token = ++state.token;
    closeStreams();
    stopReplay(true);
    state.opts = opts;
    state.byEx = {};
    state.histOk = {};
    state.errors = {};
    state.vp = null; state.vpKey = '';
    setNote('載入中…');
    // 訂單流、掛單簿、合約資料都跟著目前這個幣
    Flow.setPair(opts.base, opts.quote);
    Book.setPair(opts.base, opts.quote);
    Futures.setPair(opts.base, opts.quote);
    state.agg = new Flow.Agg(flowExs(), Ex.TF[opts.tf].sec);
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
    var parts = [];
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
    setNote(parts.join('<br>'));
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
      ctx.lineWidth = 1; ctx.strokeStyle = '#000'; ctx.stroke();
      if (r > 8) { ctx.fillStyle = '#fff'; ctx.fillText((l.side === 'long' ? '多爆 ' : '空爆 ') + fmtAmt(l.usd), x + r + 2, y); }
    });
  }

  /* 畫線 */
  function drawingsList() {
    var d = Store.data.drawings[pairKey()];
    return Array.isArray(d) ? d : [];
  }
  function geom(d, W) {
    var xa = timeToX(d.a.t), ya = priceToY(d.a.p);
    var g = { xa: xa, ya: ya };
    if (d.b) { g.xb = timeToX(d.b.t); g.yb = priceToY(d.b.p); }
    void W;
    return g;
  }
  function drawOne(ctx, d, W, H, temp) {
    var g = geom(d, W);
    ctx.strokeStyle = temp ? 'rgba(255,255,255,0.6)' : '#e8e8e8';
    ctx.fillStyle = '#e8e8e8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash(temp ? [4, 3] : []);
    ctx.font = '10px -apple-system, sans-serif'; ctx.textBaseline = 'alphabetic';
    if (d.type === 'hline') {
      if (g.ya === null) return;
      ctx.beginPath(); ctx.moveTo(0, g.ya); ctx.lineTo(W, g.ya); ctx.stroke();
      ctx.textAlign = 'left'; ctx.fillText(fmtPrice(d.a.p), 4, g.ya - 3);
    } else if (g.xa !== null && g.ya !== null && g.xb !== null && g.yb !== null) {
      if (d.type === 'trend') {
        ctx.beginPath(); ctx.moveTo(g.xa, g.ya); ctx.lineTo(g.xb, g.yb); ctx.stroke();
      } else if (d.type === 'ray') {
        var dx = g.xb - g.xa, dy = g.yb - g.ya;
        var k = dx === 0 ? 1 : Math.max(1, (W - g.xa) / dx);
        if (dx < 0) k = Math.max(1, (0 - g.xa) / dx);
        ctx.beginPath(); ctx.moveTo(g.xa, g.ya); ctx.lineTo(g.xa + dx * k * 1.02, g.ya + dy * k * 1.02); ctx.stroke();
      } else if (d.type === 'rect') {
        ctx.fillStyle = 'rgba(255,255,255,0.08)';
        ctx.fillRect(Math.min(g.xa, g.xb), Math.min(g.ya, g.yb), Math.abs(g.xb - g.xa), Math.abs(g.yb - g.ya));
        ctx.strokeRect(Math.min(g.xa, g.xb), Math.min(g.ya, g.yb), Math.abs(g.xb - g.xa), Math.abs(g.yb - g.ya));
      } else if (d.type === 'fib') {
        var x0 = Math.min(g.xa, g.xb);
        ctx.textAlign = 'left';
        FIB.forEach(function (r) {
          var p = d.b.p + (d.a.p - d.b.p) * r;
          var y = priceToY(p);
          if (y === null) return;
          ctx.globalAlpha = r === 0 || r === 1 ? 1 : 0.75;
          ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(W, y); ctx.stroke();
          ctx.fillText((r * 100).toFixed(1) + '%  ' + fmtPrice(p), x0 + 3, y - 3);
        });
        ctx.globalAlpha = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(g.xa, g.ya); ctx.lineTo(g.xb, g.yb); ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }
  function drawDrawings(ctx, size) {
    var W = size.width, H = size.height;
    drawingsList().forEach(function (d) { drawOne(ctx, d, W, H, false); });
    var t = state.tool;
    if (t.a && t.mode) {
      var x = timeToX(t.a.t), y = priceToY(t.a.p);
      if (x !== null && y !== null) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill(); }
      if (t.hover) drawOne(ctx, { type: t.mode, a: t.a, b: t.hover }, W, H, true);
    }
  }
  function distSeg(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    var u = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
    var cx = x1 + u * dx, cy = y1 + u * dy;
    return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
  }
  function hitDrawing(px, py) {
    var W = state.el ? state.el.clientWidth : 1000;
    var best = null, bd = 16;
    drawingsList().forEach(function (d) {
      var g = geom(d, W), dist = Infinity;
      if (d.type === 'hline') { if (g.ya !== null) dist = Math.abs(py - g.ya); }
      else if (g.xa === null || g.xb === null || g.ya === null || g.yb === null) return;
      else if (d.type === 'trend') dist = distSeg(px, py, g.xa, g.ya, g.xb, g.yb);
      else if (d.type === 'ray') dist = distSeg(px, py, g.xa, g.ya, g.xa + (g.xb - g.xa) * 50, g.ya + (g.yb - g.ya) * 50);
      else if (d.type === 'rect') {
        var l = Math.min(g.xa, g.xb), r = Math.max(g.xa, g.xb), t = Math.min(g.ya, g.yb), b = Math.max(g.ya, g.yb);
        dist = Math.min(distSeg(px, py, l, t, r, t), distSeg(px, py, l, b, r, b), distSeg(px, py, l, t, l, b), distSeg(px, py, r, t, r, b));
      } else if (d.type === 'fib') {
        FIB.forEach(function (rr) { var y = priceToY(d.b.p + (d.a.p - d.b.p) * rr); if (y !== null && px >= Math.min(g.xa, g.xb) - 10) dist = Math.min(dist, Math.abs(py - y)); });
      }
      if (dist < bd) { bd = dist; best = d; }
    });
    return best;
  }

  /* ---------- 點圖表：畫線、刪線、設警報、選回放起點 ---------- */
  function onClick(param) {
    var t = state.tool;
    if (!t.mode || !param || !param.point) return;
    if (param.paneIndex !== undefined && param.paneIndex !== 0) return;
    var px = param.point.x, py = param.point.y;
    var time = xToTime(px), price = yToPrice(py);
    if (time === null || price === null) return;
    var P = { t: Math.round(time), p: +price.toPrecision(10) };
    var pk = pairKey();
    if (t.mode === 'replay-pick') {
      var L = state.chart.timeScale().coordinateToLogical(px);
      var idx = Math.max(5, Math.min(state.full.length - 2, Math.round(L)));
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
        var arr = Store.data.drawings[pk] || [];
        var i = arr.indexOf(hit);
        if (i >= 0) { arr.splice(i, 1); if (!arr.length) delete Store.data.drawings[pk]; Store.save(); }
        requestLayers();
      } else if (window.App) App.toast('沒點到線，再點靠近一點');
      return;
    }
    if (t.mode === 'hline') { saveDrawing({ type: 'hline', a: P }); return; }
    if (!t.a) { t.a = P; t.hover = null; requestLayers(); emit(); return; }
    saveDrawing({ type: t.mode, a: t.a, b: P });
    t.a = null; t.hover = null;
    emit();
  }
  function saveDrawing(d) {
    var pk = pairKey();
    d.id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    if (!Store.data.drawings[pk]) Store.data.drawings[pk] = [];
    Store.data.drawings[pk].push(d);
    if (Store.data.drawings[pk].length > 300) Store.data.drawings[pk].shift();
    Store.save();
    requestLayers();
  }
  function setTool(mode) {
    state.tool.mode = mode; state.tool.a = null; state.tool.hover = null;
    requestLayers();
    emit();
  }
  function clearDrawings() {
    delete Store.data.drawings[pairKey()];
    Store.save();
    requestLayers();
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

  /* ---------- 建圖 ---------- */
  function build() {
    destroyChart();
    if (!state.el) return;
    var o = state.opts;
    var c = col();
    var chart = LWC.createChart(state.el, {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: '#000000' },
        textColor: '#d0d0d0',
        fontSize: 11,
        attributionLogo: true,
        panes: { separatorColor: '#333333', separatorHoverColor: '#555555', enableResize: true }
      },
      grid: { vertLines: { color: '#141414' }, horzLines: { color: '#141414' } },
      rightPriceScale: { borderColor: '#333333' },
      timeScale: { borderColor: '#333333', timeVisible: o.tf !== '1d', secondsVisible: false, rightOffset: 6 },
      crosshair: {
        mode: 0,
        vertLine: { color: '#777777', labelBackgroundColor: '#333333' },
        horzLine: { color: '#777777', labelBackgroundColor: '#333333' }
      },
      localization: { locale: 'zh-TW' }
    });
    state.chart = chart;

    var lastPrice = state.view.length ? state.view[state.view.length - 1].close : 0;
    var prec = precisionFor(lastPrice);
    var pf = { type: 'price', precision: prec, minMove: Math.pow(10, -prec) };
    var ind = o.indicators;

    state.series.candle = chart.addSeries(LWC.CandlestickSeries, {
      upColor: c.up, downColor: c.down,
      borderUpColor: c.upBorder, borderDownColor: c.downBorder,
      wickUpColor: c.upWick, wickDownColor: c.downWick,
      priceFormat: pf, priceLineColor: '#888888'
    }, 0);
    state.series.candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: ind.volume ? 0.24 : 0.06 } });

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
      if (state.tool.mode && state.tool.a && param && param.point && (param.paneIndex === undefined || param.paneIndex === 0)) {
        var tt = xToTime(param.point.x), pp = yToPrice(param.point.y);
        if (tt !== null && pp !== null) { state.tool.hover = { t: tt, p: pp }; state.layers.draw.request(); }
      }
    });
    chart.subscribeClick(onClick);
    chart.timeScale().subscribeVisibleLogicalRangeChange(function () { if (state.opts && state.opts.indicators.footprint) writeNoteSoon(); });
    refreshData(true);
    refreshAlertLines();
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
    state.series.candle.setData(v.map(function (x, i) { return { time: times[i], open: x.open, high: x.high, low: x.low, close: x.close }; }));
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
    var html = '<div>開 ' + fmt(c.open, prec) + '　高 ' + fmt(c.high, prec) + '　低 ' + fmt(c.low, prec) + '　收 ' + fmt(c.close, prec) +
      '　<b>' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</b></div>';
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
    state.legendEl.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
  }

  function hide() {
    state.token++;
    closeStreams();
    stopReplay(true);
    state.tool.mode = null; state.tool.a = null;
    clearInterval(state.timer);
    destroyChart();
  }

  // 只換指標、顏色或訂單流設定時，不重新下載 K 線
  function restyle(opts) {
    if (!state.opts || state.opts.base !== opts.base || state.opts.quote !== opts.quote ||
        state.opts.exchange !== opts.exchange || state.opts.tf !== opts.tf) return show(opts);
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

  window.ChartView = {
    mount: mount, show: show, restyle: restyle, hide: hide, _state: state, precisionFor: precisionFor,
    setTool: setTool, clearDrawings: clearDrawings, refreshAlertLines: refreshAlertLines,
    replay: { start: function () { setTool('replay-pick'); }, play: playReplay, pause: pauseReplay, step: stepReplay, speed: setReplaySpeed, stop: function () { stopReplay(false); } },
    onChange: function (fn) { state.listeners.push(fn); },
    requestLayers: requestLayers,
    _t: { timeToX: timeToX, xToTime: xToTime, timeToLogical: timeToLogical, logicalToTime: logicalToTime, spacing: spacing, computeVP: computeVP, deltas: deltas, onClick: onClick, hitDrawing: hitDrawing }
  };
})();
