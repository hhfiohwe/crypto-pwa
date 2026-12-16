/* K 線圖畫面：使用 TradingView 開源的 Lightweight Charts（已放在 vendor 資料夾，離線也能載入）。 */
(function () {
  'use strict';

  var LWC = window.LightweightCharts;
  var Ex = window.Exchanges;
  var Ind = window.Indicators;

  // 圖表上的時間顯示成手機的當地時間
  var TZ_SHIFT = -new Date().getTimezoneOffset() * 60;

  var COLORS = {
    bw: { up: '#ffffff', down: '#000000', upBorder: '#ffffff', downBorder: '#9a9a9a', upWick: '#ffffff', downWick: '#9a9a9a', volUp: 'rgba(255,255,255,0.38)', volDown: 'rgba(255,255,255,0.16)' },
    gr: { up: '#26a69a', down: '#ef5350', upBorder: '#26a69a', downBorder: '#ef5350', upWick: '#26a69a', downWick: '#ef5350', volUp: 'rgba(38,166,154,0.45)', volDown: 'rgba(239,83,80,0.45)' },
    rg: { up: '#ef5350', down: '#26a69a', upBorder: '#ef5350', downBorder: '#26a69a', upWick: '#ef5350', downWick: '#26a69a', volUp: 'rgba(239,83,80,0.45)', volDown: 'rgba(38,166,154,0.45)' }
  };
  var MA_STYLE = [
    { color: '#ffffff', lineStyle: 0 },
    { color: '#b5b5b5', lineStyle: 2 },
    { color: '#7a7a7a', lineStyle: 1 }
  ];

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
    chart: null, series: {}, streams: [],
    opts: null, byEx: {}, view: [], main: null, used: [],
    token: 0, pending: false
  };

  function mount(chartEl, legendEl, noteEl) {
    state.el = chartEl; state.legendEl = legendEl; state.noteEl = noteEl;
  }

  function closeStreams() {
    state.streams.forEach(function (s) { s.close(); });
    state.streams = [];
  }

  function destroyChart() {
    if (state.chart) { state.chart.remove(); state.chart = null; }
    state.series = {};
  }

  function setNote(html) { if (state.noteEl) state.noteEl.innerHTML = html; }

  /* 開圖。opts: {base, quote, exchange, tf, indicators, maPeriods, colorMode} */
  function show(opts) {
    var token = ++state.token;
    closeStreams();
    state.opts = opts;
    state.byEx = {};
    state.histOk = {};
    state.errors = {};
    setNote('載入中…');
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
      // 即時更新：每家一條 K 線連線（被 REST 擋住的交易所也試，因為 WebSocket 不受跨網域限制）
      exs.forEach(function (ex) {
        state.streams.push(Ex.klineStream(ex, opts.base, opts.quote, opts.tf, function (c) { onLive(ex, c, token); }));
      });
    });
  }

  function writeNote() {
    var o = state.opts;
    var errors = state.errors || {};
    var parts = [];
    if (o.exchange === 'combined') {
      if (state.main) {
        parts.push('價格：' + Ex.NAMES[state.main] + '　成交量：' + state.used.map(function (e) { return Ex.NAMES[e]; }).join('＋') + ' 加總');
      }
    } else if (state.main) {
      parts.push(Ex.NAMES[state.main] + ' ' + o.base + '/' + o.quote);
    }
    Object.keys(errors).forEach(function (ex) {
      parts.push('<span class="warn">' + Ex.NAMES[ex] + '：拿不到歷史 K 線，' + escapeHtml(errors[ex].message) +
        (o.exchange === ex && state.main ? '。目前只畫開圖後收到的即時資料' : '') + '</span>');
    });
    if (!state.main) parts.push('<span class="warn">目前沒有可顯示的資料。等即時資料進來後會自動畫出。</span>');
    setNote(parts.join('<br>'));
  }

  function recompute() {
    var o = state.opts;
    if (o.exchange === 'combined') {
      // 只合併有拿到歷史 K 線的交易所，免得只有即時資料的那家把圖切得很短
      var src = {};
      var okList = Ex.LIST.filter(function (ex) { return state.histOk[ex]; });
      (okList.length ? okList : Ex.LIST).forEach(function (ex) { if (state.byEx[ex]) src[ex] = state.byEx[ex]; });
      var r = Ex.combine(src);
      state.view = r.candles; state.main = r.main; state.used = r.used;
    } else {
      state.view = (state.byEx[o.exchange] || []).slice();
      state.main = state.view.length ? o.exchange : null;
      state.used = state.main ? [o.exchange] : [];
    }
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
      if (!state.chart || !hadMain) { build(); writeNote(); }
      else refreshData(false);
    }, 350);
  }

  function build() {
    destroyChart();
    if (!state.el) return;
    var o = state.opts;
    var col = COLORS[o.colorMode] || COLORS.bw;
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

    state.series.candle = chart.addSeries(LWC.CandlestickSeries, {
      upColor: col.up, downColor: col.down,
      borderUpColor: col.upBorder, borderDownColor: col.downBorder,
      wickUpColor: col.upWick, wickDownColor: col.downWick,
      priceFormat: pf, priceLineColor: '#888888'
    }, 0);
    state.series.candle.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: o.indicators.volume ? 0.24 : 0.06 } });

    if (o.indicators.volume) {
      state.series.volume = chart.addSeries(LWC.HistogramSeries, {
        priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false
      }, 0);
      state.series.volume.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    }
    if (o.indicators.ma) {
      state.series.ma = o.maPeriods.map(function (p, i) {
        return chart.addSeries(LWC.LineSeries, {
          color: MA_STYLE[i].color, lineStyle: MA_STYLE[i].lineStyle, lineWidth: 1,
          priceFormat: pf, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
          title: ''
        }, 0);
      });
    }
    var pane = 1;
    if (o.indicators.rsi) {
      state.series.rsi = chart.addSeries(LWC.LineSeries, {
        color: '#ffffff', lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 }
      }, pane);
      state.series.rsi.createPriceLine({ price: 70, color: '#555555', lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
      state.series.rsi.createPriceLine({ price: 30, color: '#555555', lineStyle: 2, lineWidth: 1, axisLabelVisible: false });
      state.rsiPane = pane++;
    }
    if (o.indicators.macd) {
      state.series.macdHist = chart.addSeries(LWC.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: pf }, pane);
      state.series.macd = chart.addSeries(LWC.LineSeries, { color: '#ffffff', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf }, pane);
      state.series.macdSignal = chart.addSeries(LWC.LineSeries, { color: '#888888', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf }, pane);
      state.macdPane = pane++;
    }
    // 主圖佔大部分高度
    var panes = chart.panes();
    if (panes.length > 1) {
      panes[0].setStretchFactor(3);
      for (var i = 1; i < panes.length; i++) panes[i].setStretchFactor(1);
    }

    chart.subscribeCrosshairMove(function (param) { legend(param); });
    refreshData(true);
  }

  function lineData(times, vals) {
    var out = [];
    for (var i = 0; i < vals.length; i++) if (vals[i] !== null && isFinite(vals[i])) out.push({ time: times[i], value: vals[i] });
    return out;
  }

  function refreshData(fit) {
    if (!state.chart) return;
    var o = state.opts;
    var col = COLORS[o.colorMode] || COLORS.bw;
    var v = state.view;
    var times = v.map(function (c) { return c.time + TZ_SHIFT; });
    var closes = v.map(function (c) { return c.close; });
    state.series.candle.setData(v.map(function (c, i) { return { time: times[i], open: c.open, high: c.high, low: c.low, close: c.close }; }));
    if (state.series.volume) {
      state.series.volume.setData(v.map(function (c, i) { return { time: times[i], value: c.volume, color: c.close >= c.open ? col.volUp : col.volDown }; }));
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
        var colr = m.hist[i] >= 0 ? (rising ? col.volUp.replace(/[\d.]+\)$/, '0.75)') : col.volUp) : (rising ? col.volDown : col.volDown.replace(/[\d.]+\)$/, '0.6)'));
        hist.push({ time: times[i], value: m.hist[i], color: colr });
      }
      state.series.macdHist.setData(hist);
    }
    if (fit) {
      var n = v.length;
      if (n > 120) state.chart.timeScale().setVisibleLogicalRange({ from: n - 120, to: n + 5 });
      else state.chart.timeScale().fitContent();
    }
    legend(null);
  }

  function fmt(n, prec) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: prec, maximumFractionDigits: prec });
  }
  function fmtVol(n) {
    if (!isFinite(n)) return '—';
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
    return n.toFixed(2);
  }

  function legend(param) {
    if (!state.legendEl) return;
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
    state.legendEl.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
  }

  function hide() {
    state.token++;
    closeStreams();
    destroyChart();
  }

  // 只換指標或顏色時，不重新下載資料
  function restyle(opts) {
    if (!state.opts || state.opts.base !== opts.base || state.opts.quote !== opts.quote ||
        state.opts.exchange !== opts.exchange || state.opts.tf !== opts.tf) return show(opts);
    state.opts = opts;
    recompute();
    build();
    return Promise.resolve();
  }

  window.ChartView = { mount: mount, show: show, restyle: restyle, hide: hide, _state: state, precisionFor: precisionFor };
})();
