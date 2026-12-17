/* 「數據」分頁（3.2）：合約數據中心。
 * 總覽、資金費率、持倉、多空比、主動買賣、爆倉、清算地圖（三家聚合）、清算熱圖、基差、選擇權。
 * 資料都來自交易所免費公開的端點（見 deriv.js）。清算地圖和清算熱圖是用公開資料推算的「估算」。
 * 這一頁自己的選項存在 localStorage 的 cpwa:dataui，跟自選清單、設定（cpwa:data）分開，更新不會清掉。
 */
(function () {
  'use strict';

  var D = window.Deriv;
  var M = window.LiqModel;
  var LWC = window.LightweightCharts;
  var UIKEY = 'cpwa:dataui';
  var TZ = -new Date().getTimezoneOffset() * 60;

  var TABS = [
    ['overview', '總覽'], ['funding', '資金費率'], ['oi', '持倉'], ['ls', '多空比'], ['taker', '主動買賣'],
    ['liq', '爆倉'], ['map', '清算地圖'], ['heat', '清算熱圖'], ['basis', '基差'], ['options', '選擇權']
  ];
  var EXS = ['binance', 'okx', 'bybit'];
  var EXN = { binance: '幣安', okx: 'OKX', bybit: 'Bybit' };
  var EXC = { binance: '#e9b43c', okx: '#8c9bff', bybit: '#35c2b0' };
  var LEVC = { 5: '#5b8def', 10: '#3fb6d8', 20: '#4cc38a', 25: '#4cc38a', 50: '#e9b43c', 75: '#f08a4b', 100: '#ef5b6b' };
  var RED = '#ef454a', GREEN = '#20b26c', GRAY = '#858b97', ACC = '#ff8a3d';
  var DEFAULT_COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'ADA', 'SUI', 'LINK', 'AVAX', 'LTC', 'TRX', 'DOT', 'PEPE', 'NEAR'];

  // n：總共抓幾根（含前面的暖機段），warm：暖機根數（只用來累積倉位，不畫出來）
  var MAPR = {
    '1d':  { per: '5m',  n: 432,  warm: 144, label: '1天' },
    '3d':  { per: '5m',  n: 1152, warm: 288, label: '3天' },
    '7d':  { per: '15m', n: 864,  warm: 192, label: '7天' },
    '14d': { per: '30m', n: 864,  warm: 192, label: '14天' },
    '30d': { per: '1h',  n: 720,  warm: 0,   label: '30天' }
  };
  var OIR = { '1d': { per: '5m', n: 288, label: '1天' }, '7d': { per: '1h', n: 168, label: '7天' }, '30d': { per: '4h', n: 180, label: '30天' } };
  var PERS = [['5m', '5分'], ['15m', '15分'], ['1h', '1時'], ['4h', '4時'], ['1d', '日']];

  var DEF = { tab: 'overview', coin: 'BTC', exs: { binance: true, okx: true, bybit: true }, range: '7d', model: 'auto', mv: 0, mapColor: 'ex', zoom: 10,
    heatQ: 'mid', lsKind: 'topPos', per: '1h', oiRange: '7d', fundMode: 'rate', sort: 'vol', liqWin: 24, liqMin: 0, optCcy: 'BTC', optExp: '' };
  var ui = load();
  function load() {
    var o = {};
    try { o = JSON.parse(localStorage.getItem(UIKEY) || '{}') || {}; } catch (e) { o = {}; }
    var out = {};
    Object.keys(DEF).forEach(function (k) { out[k] = o[k] !== undefined ? o[k] : (typeof DEF[k] === 'object' ? JSON.parse(JSON.stringify(DEF[k])) : DEF[k]); });
    if (!EXS.some(function (e) { return out.exs[e]; })) out.exs = { binance: true, okx: true, bybit: true };
    if (!TABS.some(function (t) { return t[0] === out.tab; })) out.tab = 'overview';
    if (!MAPR[out.range]) out.range = '7d';
    if (!OIR[out.oiRange]) out.oiRange = '7d';
    // 3.3：清算模型預設改成「自動校正」。舊版存的是預設的「標準」就換掉，自己選過其他的就不動
    if (!(out.mv >= 1)) {
      if (out.model === 'std') out.model = 'auto';
      out.mv = 1;
      try { localStorage.setItem(UIKEY, JSON.stringify(out)); } catch (e) {}
    }
    if (!window.LiqModel || !window.LiqModel.MODELS[out.model]) out.model = 'auto';
    return out;
  }
  function save() { try { localStorage.setItem(UIKEY, JSON.stringify(ui)); } catch (e) {} }

  var st = { root: null, built: false, visible: false, gen: 0, charts: [], timers: [], cleanups: [], market: null, raw: {}, res: {} };
  var hooks = { openChart: null, toast: null, sheet: null, closeSheet: null };

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function exsOn() { return EXS.filter(function (e) { return ui.exs[e]; }); }

  /* ---------- 數字格式 ---------- */
  function fmtUsd(n) {
    if (!isFinite(n)) return '—';
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'K';
    return s + '$' + a.toFixed(0);
  }
  function fmtQ(n) {
    if (!isFinite(n)) return '—';
    var a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (n / 1e3).toFixed(1) + 'K';
    if (a >= 100) return n.toFixed(0);
    if (a >= 1) return n.toFixed(2);
    return n.toPrecision(3);
  }
  function precFor(p) { return window.ChartView && ChartView.precisionFor ? ChartView.precisionFor(p) : (p >= 1000 ? 1 : p >= 1 ? 3 : 6); }
  function fmtP(p) { if (!isFinite(p)) return '—'; var k = precFor(p); return Number(p).toLocaleString('en-US', { minimumFractionDigits: k, maximumFractionDigits: k }); }
  function fmtPct(n, d) { return isFinite(n) ? (n > 0 ? '+' : '') + n.toFixed(d === undefined ? 2 : d) + '%' : '—'; }
  function fmtRate(r) { return isFinite(r) ? (r > 0 ? '+' : '') + (r * 100).toFixed(4) + '%' : '—'; }
  function cls(n) { return n > 0 ? 'pos' : n < 0 ? 'neg' : ''; }
  function countdown(ms) {
    if (!(ms > 0)) return '—';
    var s = Math.max(0, Math.floor((ms - Date.now()) / 1000));
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }
  function hhmm(ms) { var d = new Date(ms); return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes() + ':' + (d.getSeconds() < 10 ? '0' : '') + d.getSeconds(); }
  function loading(t) { return '<div class="dv-loading"><span class="dv-spin"></span>' + esc(t || '讀取中…') + '</div>'; }
  function errBox(t) { return '<div class="dv-err">' + esc(t) + '</div>'; }
  function estBadge() { return '<span class="dv-est">估算</span>'; }
  function card(label, value, sub, extra) {
    return '<div class="dv-card' + (extra ? ' ' + extra : '') + '"><div class="dv-cl">' + label + '</div><div class="dv-cv">' + value + '</div>' + (sub ? '<div class="dv-cs">' + sub + '</div>' : '') + '</div>';
  }

  /* ---------- 圖表工具 ---------- */
  function lw(el, opt) {
    var ch = LWC.createChart(el, Object.assign({
      autoSize: true,
      layout: { background: { type: 'solid', color: '#14161b' }, textColor: '#a9aeb8', fontSize: 11, attributionLogo: false,
        panes: { separatorColor: '#23262d', separatorHoverColor: '#3a3f48', enableResize: false } },
      grid: { vertLines: { color: '#1a1d23' }, horzLines: { color: '#1a1d23' } },
      rightPriceScale: { borderColor: '#23262d' },
      leftPriceScale: { borderColor: '#23262d', visible: false },
      timeScale: { borderColor: '#23262d', timeVisible: true, secondsVisible: false, rightOffset: 2 },
      crosshair: { mode: 0, vertLine: { color: '#6b7280', labelBackgroundColor: '#2a2e36' }, horzLine: { color: '#6b7280', labelBackgroundColor: '#2a2e36' } },
      handleScroll: { vertTouchDrag: false },
      localization: { locale: 'zh-TW' }
    }, opt || {}));
    st.charts.push(ch);
    return ch;
  }
  function pf(prec) { return { type: 'price', precision: prec, minMove: 1 / Math.pow(10, prec) }; }
  function usdFmt() { return { type: 'custom', formatter: function (v) { return fmtUsd(v); }, minMove: 1 }; }
  function pctFmt(d) { return { type: 'custom', formatter: function (v) { return (v > 0 ? '+' : '') + v.toFixed(d) + '%'; }, minMove: Math.pow(10, -d) }; }
  // 圖例：在圖表上方一排小標籤
  function legend(items) {
    return '<div class="dv-legend">' + items.map(function (x) { return '<span><i style="background:' + x[1] + '"></i>' + esc(x[0]) + '</span>'; }).join('') + '</div>';
  }

  /* 簡單的 canvas 柱狀圖（清算地圖、選擇權用），可以點、可以拖動看數字 */
  function BarChart(wrap, cfg) {
    var cv = document.createElement('canvas');
    var tip = document.createElement('div');
    tip.className = 'dv-tip hidden';
    wrap.classList.add('dv-bars');
    wrap.appendChild(cv); wrap.appendChild(tip);
    var hover = -1;
    var L = 8, R = 50, T = 12, B = 24;
    function geo() {
      var w = wrap.clientWidth, h = cfg.height || 280;
      return { w: w, h: h, pw: w - L - R, ph: h - T - B };
    }
    function xpx(g, x) { return L + (x - cfg.xMin) / (cfg.xMax - cfg.xMin) * g.pw; }
    function draw() {
      var g = geo(), dpr = window.devicePixelRatio || 1;
      if (g.w < 50) return;
      cv.width = Math.round(g.w * dpr); cv.height = Math.round(g.h * dpr);
      cv.style.width = g.w + 'px'; cv.style.height = g.h + 'px';
      var c = cv.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, g.w, g.h);
      var maxUp = 0, maxDn = 0;
      cfg.bars.forEach(function (b) {
        var u = 0, d = 0;
        (b.up || []).forEach(function (s) { u += s.v; });
        (b.down || []).forEach(function (s) { d += s.v; });
        if (u > maxUp) maxUp = u; if (d > maxDn) maxDn = d;
      });
      if (!maxUp && !maxDn) maxUp = 1;
      var tot = maxUp + maxDn;
      var zeroY = T + g.ph * (maxUp / tot);
      var sc = g.ph / tot;
      // 格線與右側刻度
      c.font = '10px -apple-system, sans-serif';
      c.fillStyle = '#6b717c'; c.strokeStyle = '#1f2228'; c.lineWidth = 1;
      [0, 0.5, 1].forEach(function (f) {
        if (maxUp) { var y = zeroY - maxUp * f * sc; c.beginPath(); c.moveTo(L, Math.round(y) + 0.5); c.lineTo(L + g.pw, Math.round(y) + 0.5); c.stroke(); c.fillText((cfg.yFmt || fmtQ)(maxUp * f), L + g.pw + 4, y + 3); }
        if (maxDn && f) { var y2 = zeroY + maxDn * f * sc; c.beginPath(); c.moveTo(L, Math.round(y2) + 0.5); c.lineTo(L + g.pw, Math.round(y2) + 0.5); c.stroke(); c.fillText((cfg.yFmt || fmtQ)(maxDn * f), L + g.pw + 4, y2 + 3); }
      });
      // 柱子
      cfg.bars.forEach(function (b, i) {
        var x0 = xpx(g, b.x0), x1 = xpx(g, b.x1);
        var bw = Math.max(1, x1 - x0 - (x1 - x0 > 4 ? 1 : 0));
        var y = zeroY;
        (b.up || []).forEach(function (s) { var hh = s.v * sc; if (hh <= 0) return; c.fillStyle = s.c; c.fillRect(x0, y - hh, bw, hh); y -= hh; });
        y = zeroY;
        (b.down || []).forEach(function (s) { var hh = s.v * sc; if (hh <= 0) return; c.fillStyle = s.c; c.fillRect(x0, y, bw, hh); y += hh; });
        if (i === hover) { c.fillStyle = 'rgba(255,255,255,0.08)'; c.fillRect(x0, T, bw, g.ph); }
      });
      // 線（另一個刻度，畫在同一區）
      (cfg.lines || []).forEach(function (ln) {
        var mx = 0; ln.pts.forEach(function (p) { if (p[1] > mx) mx = p[1]; });
        if (!mx) return;
        c.strokeStyle = ln.c; c.lineWidth = 1.6; c.beginPath();
        var started = false;
        ln.pts.forEach(function (p) {
          if (!(p[1] > 0) && !ln.keepZero) { started = false; return; }
          var x = xpx(g, p[0]), y = T + g.ph - p[1] / mx * g.ph * 0.95;
          if (!started) { c.moveTo(x, y); started = true; } else c.lineTo(x, y);
        });
        c.stroke();
      });
      // 直線標記（現價、最大痛點）
      (cfg.vlines || []).forEach(function (v) {
        var x = Math.round(xpx(g, v.x)) + 0.5;
        if (x < L || x > L + g.pw) return;
        c.strokeStyle = v.c; c.lineWidth = 1; c.setLineDash(v.dash ? [4, 3] : []);
        c.beginPath(); c.moveTo(x, T); c.lineTo(x, T + g.ph); c.stroke(); c.setLineDash([]);
        if (v.label) {
          var tw = c.measureText(v.label).width + 8, lx = Math.min(Math.max(L, x - tw / 2), L + g.pw - tw);
          c.fillStyle = v.c; c.fillRect(lx, T - 11, tw, 13);
          c.fillStyle = '#0b0c0f'; c.fillText(v.label, lx + 4, T - 1);
        }
      });
      // 下方刻度
      c.fillStyle = '#6b717c';
      var ticks = cfg.xTicks || 5;
      if (cfg.categorical) {
        var every = Math.max(1, Math.ceil(cfg.bars.length / ticks));
        cfg.bars.forEach(function (b, i) {
          if (i % every) return;
          var x = xpx(g, (b.x0 + b.x1) / 2), t = b.label || '';
          c.fillText(t, Math.min(Math.max(L, x - c.measureText(t).width / 2), L + g.pw - c.measureText(t).width), g.h - 7);
        });
      } else {
        for (var k = 0; k <= ticks; k++) {
          var xv = cfg.xMin + (cfg.xMax - cfg.xMin) * k / ticks, t2 = (cfg.xFmt || fmtP)(xv), tw2 = c.measureText(t2).width;
          var xx = xpx(g, xv);
          c.fillText(t2, Math.min(Math.max(L, xx - tw2 / 2), L + g.pw - tw2), g.h - 7);
        }
      }
    }
    function pick(ev) {
      var g = geo(), r = cv.getBoundingClientRect();
      var x = ev.clientX - r.left;
      var xv = cfg.xMin + (x - L) / g.pw * (cfg.xMax - cfg.xMin);
      var best = -1, bd = Infinity;
      cfg.bars.forEach(function (b, i) {
        var d = xv < b.x0 ? b.x0 - xv : xv > b.x1 ? xv - b.x1 : 0;
        if (d < bd) { bd = d; best = i; }
      });
      if (best !== hover) { hover = best; draw(); }
      if (best >= 0 && cfg.tip) {
        tip.innerHTML = cfg.tip(best);
        tip.classList.remove('hidden');
        var tw = tip.offsetWidth;
        tip.style.left = Math.max(4, Math.min(g.w - tw - 4, x - tw / 2)) + 'px';
      }
    }
    cv.addEventListener('pointerdown', function (e) { pick(e); });
    cv.addEventListener('pointermove', function (e) { if (e.pointerType === 'mouse' || e.buttons) pick(e); });
    cv.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') { hover = -1; tip.classList.add('hidden'); draw(); } });
    var onR = function () { draw(); };
    window.addEventListener('resize', onR);
    st.cleanups.push(function () { window.removeEventListener('resize', onR); });
    draw();
    return { draw: draw, set: function (c2) { cfg = c2; hover = -1; tip.classList.add('hidden'); draw(); } };
  }

  /* 熱圖層（畫在 K 線後面） */
  var LUT = (function () {
    var stops = [[0, [20, 22, 27]], [0.12, [52, 18, 100]], [0.35, [40, 90, 160]], [0.55, [32, 160, 140]], [0.78, [120, 205, 80]], [1, [250, 230, 40]]];
    var out = new Uint8ClampedArray(256 * 4);
    for (var i = 0; i < 256; i++) {
      var t = i / 255, k = 0;
      while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      var a = stops[k], b = stops[k + 1], f = (t - a[0]) / (b[0] - a[0]);
      for (var ch = 0; ch < 3; ch++) out[i * 4 + ch] = a[1][ch] + (b[1][ch] - a[1][ch]) * f;
      out[i * 4 + 3] = i === 0 ? 0 : Math.min(255, 70 + i * 0.85);
    }
    return out;
  })();
  function heatImage(mat, n, bins, vmax) {
    var off = document.createElement('canvas');
    off.width = n; off.height = bins;
    var c = off.getContext('2d');
    var img = c.createImageData(n, bins);
    var d = img.data;
    for (var i = 0; i < n; i++) {
      for (var j = 0; j < bins; j++) {
        var v = mat[i * bins + j];
        if (!(v > 0)) continue;
        var t = Math.min(1, Math.pow(v / vmax, 0.7));
        var li = Math.max(1, Math.round(t * 255)) * 4;
        var o = ((bins - 1 - j) * n + i) * 4;
        d[o] = LUT[li]; d[o + 1] = LUT[li + 1]; d[o + 2] = LUT[li + 2]; d[o + 3] = LUT[li + 3];
      }
    }
    c.putImageData(img, 0, 0);
    return off;
  }
  function HeatLayer(getState) {
    var self = this;
    this._req = null;
    this._view = {
      zOrder: function () { return 'bottom'; },
      renderer: function () {
        return { draw: function (target) {
          target.useMediaCoordinateSpace(function (scope) {
            var s = getState(); if (!s || !s.img || !s.chart || !s.series) return;
            var ts = s.chart.timeScale();
            var a = ts.logicalToCoordinate(0), b = ts.logicalToCoordinate(s.n - 1);
            if (a === null || b === null) return;
            var half = s.n > 1 ? (b - a) / (s.n - 1) / 2 : 4;
            var y0 = s.series.priceToCoordinate(s.hi), y1 = s.series.priceToCoordinate(s.lo);
            if (y0 === null || y1 === null) return;
            var ctx = scope.context;
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(s.img, a - half, y0, b - a + half * 2, y1 - y0);
          });
        } };
      }
    };
    void self;
  }
  HeatLayer.prototype.attached = function (p) { this._req = p.requestUpdate; };
  HeatLayer.prototype.detached = function () { this._req = null; };
  HeatLayer.prototype.updateAllViews = function () {};
  HeatLayer.prototype.paneViews = function () { return [this._view]; };
  HeatLayer.prototype.request = function () { if (this._req) this._req(); };

  /* ---------- 版面 ---------- */
  function build() {
    var r = st.root;
    r.innerHTML =
      '<div class="dv-head">' +
        '<div class="dv-tabs" id="dv-tabs" role="tablist">' + TABS.map(function (t) { return '<button type="button" data-t="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '</div>' +
      '<div class="dv-ctrl" id="dv-ctrl">' +
          '<select id="dv-coin" class="dv-coin" aria-label="幣種"></select>' +
          '<div class="dv-exs" id="dv-exs" role="group" aria-label="交易所">' + EXS.map(function (e) { return '<button type="button" class="chip" data-ex="' + e + '"><i style="background:' + EXC[e] + '"></i>' + EXN[e] + '</button>'; }).join('') + '</div>' +
        '</div>' +
      '<div class="dv-sub" id="dv-sub"></div>' +
      '<div class="dv-body" id="dv-body"></div>';
    $('dv-tabs').onclick = function (e) {
      var b = e.target.closest('[data-t]'); if (!b) return;
      ui.tab = b.dataset.t; save(); render();
    };
    $('dv-exs').onclick = function (e) {
      var b = e.target.closest('[data-ex]'); if (!b) return;
      var ex = b.dataset.ex;
      ui.exs[ex] = !ui.exs[ex];
      if (!exsOn().length) { ui.exs[ex] = true; if (hooks.toast) hooks.toast('至少要選一家交易所'); return; }
      save(); render();
    };
    $('dv-coin').onchange = function () {
      var v = this.value;
      if (v === '__other') {
        var x = window.prompt('輸入幣種代號（例如 WIF）', '');
        x = (x || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (x) ui.coin = x;
      } else ui.coin = v;
      save(); render();
    };
    st.built = true;
  }
  function fillCoins() {
    var sel = $('dv-coin');
    var list = st.market ? st.market.rows.map(function (x) { return x.base; }) : DEFAULT_COINS.slice();
    if (list.indexOf(ui.coin) < 0) list.unshift(ui.coin);
    sel.innerHTML = list.map(function (b) { return '<option value="' + esc(b) + '"' + (b === ui.coin ? ' selected' : '') + '>' + esc(b) + ' 永續</option>'; }).join('') + '<option value="__other">其他幣…</option>';
  }
  function clearTab() {
    st.charts.forEach(function (c) { try { c.remove(); } catch (e) {} });
    st.charts = [];
    st.timers.forEach(function (t) { clearInterval(t); clearTimeout(t); });
    st.timers = [];
    st.cleanups.forEach(function (f) { try { f(); } catch (e) {} });
    st.cleanups = [];
  }
  var NEED_COIN = { funding: 1, oi: 1, ls: 1, taker: 1, liq: 1, map: 1, heat: 1, basis: 1 };
  var NEED_EX = { funding: 0, oi: 1, ls: 1, taker: 1, liq: 1, map: 1, heat: 1, basis: 1 };
  function render() {
    if (!st.root || !st.visible) return;
    clearTab();
    var g = ++st.gen;
    document.querySelectorAll('#dv-tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.t === ui.tab); });
    var on = $('dv-tabs').querySelector('.on');
    if (on && on.scrollIntoView) { var p = on.parentNode; var x = on.offsetLeft - p.clientWidth / 2 + on.offsetWidth / 2; p.scrollLeft = Math.max(0, x); }
    $('dv-coin').classList.toggle('hidden', !NEED_COIN[ui.tab]);
    $('dv-exs').classList.toggle('hidden', !NEED_EX[ui.tab]);
    $('dv-ctrl').classList.toggle('hidden', !NEED_COIN[ui.tab] && !NEED_EX[ui.tab]);
    document.querySelectorAll('#dv-exs [data-ex]').forEach(function (b) { b.classList.toggle('on', !!ui.exs[b.dataset.ex]); });
    fillCoins();
    var sub = $('dv-sub'), body = $('dv-body');
    sub.innerHTML = ''; body.innerHTML = '';
    st.root.scrollTop = 0;
    (R[ui.tab] || R.overview)(body, sub, g);
  }
  function alive(g) { return g === st.gen && st.visible; }

  // 小工具：分段按鈕
  function segHtml(id, items, val, label) {
    return '<div class="dv-seg" id="' + id + '" role="group"' + (label ? ' aria-label="' + esc(label) + '"' : '') + '>' +
      items.map(function (x) { return '<button type="button" data-v="' + x[0] + '"' + (String(x[0]) === String(val) ? ' class="on"' : '') + '>' + x[1] + '</button>'; }).join('') + '</div>';
  }
  function onSeg(id, fn) { var el = $(id); if (el) el.onclick = function (e) { var b = e.target.closest('[data-v]'); if (b) fn(b.dataset.v); }; }
  function selHtml(id, items, val, label) {
    return '<label class="dv-sel">' + (label ? '<span>' + esc(label) + '</span>' : '') + '<select id="' + id + '">' + items.map(function (x) { return '<option value="' + x[0] + '"' + (String(x[0]) === String(val) ? ' selected' : '') + '>' + x[1] + '</option>'; }).join('') + '</select></label>';
  }
  function onSel(id, fn) { var el = $(id); if (el) el.onchange = function () { fn(this.value); }; }

  function getMarket(okxFunding) {
    return D.market({ okxFunding: okxFunding, top: 80 }).then(function (m) {
      if (m && m.rows.length) { st.market = m; }
      return m;
    });
  }

  var R = {};

  /* ======================= 總覽 ======================= */
  R.overview = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + selHtml('dv-sort', [['vol', '依成交額'], ['oi', '依持倉'], ['chg', '依漲跌'], ['fund', '依資金費率']], ui.sort, '排序') + '</div>';
    onSel('dv-sort', function (v) { ui.sort = v; save(); render(); });
    body.innerHTML = '<div class="dv-cards" id="ov-cards">' + loading() + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>恐懼貪婪指數</b><small>alternative.me，每天更新</small></div><div id="ov-fng" class="dv-fng">' + loading() + '</div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>合約市場</b><small>三家 USDT 永續合計，點一下看更多</small></div><div id="ov-table">' + loading('讀取三家交易所的合約資料…') + '</div></div>';
    getMarket(true).then(function (m) {
      if (!alive(g)) return;
      fillCoins();
      var rows = m.rows.slice();
      var key = { vol: 'vol', oi: 'oiTot', chg: 'chg', fund: 'fundAvg' }[ui.sort] || 'vol';
      rows.sort(function (a, b) { return (isFinite(b[key]) ? b[key] : -Infinity) - (isFinite(a[key]) ? a[key] : -Infinity); });
      var totOi = 0, totVol = 0;
      m.rows.forEach(function (x) { totOi += x.oiTot || 0; totVol += x.vol || 0; });
      var btc = m.rows.filter(function (x) { return x.base === 'BTC'; })[0];
      var eth = m.rows.filter(function (x) { return x.base === 'ETH'; })[0];
      var liq = M.liqStats(D.liq.recs, Date.now() - 24 * 3600e3);
      $('ov-cards').innerHTML =
        card('合約持倉（前 ' + m.rows.length + ' 名）', fmtUsd(totOi)) +
        card('24h 合約成交額', fmtUsd(totVol)) +
        card('BTC 資金費率', btc ? '<span class="' + cls(btc.fundAvg) + '">' + fmtRate(btc.fundAvg) + '</span>' : '—', '三家依持倉加權') +
        card('ETH 資金費率', eth ? '<span class="' + cls(eth.fundAvg) + '">' + fmtRate(eth.fundAvg) + '</span>' : '—', '三家依持倉加權') +
        card('爆倉（本機收集）', fmtUsd(liq.long + liq.short), '多 ' + fmtUsd(liq.long) + '　空 ' + fmtUsd(liq.short)) +
        card('BTC 持倉', btc ? fmtUsd(btc.oiTot) : '—', btc ? fmtPct(btc.chg) + ' 24h' : '');
      var errs = Object.keys(m.errors || {}).map(function (e) { return EXN[e] + '：' + m.errors[e]; });
      $('ov-table').innerHTML = (errs.length ? '<p class="dv-note warn">有些交易所拿不到：' + esc(errs.join('；')) + '</p>' : '') +
        '<div class="dv-tbl-wrap"><table class="dv-tbl"><thead><tr><th>幣種</th><th>價格</th><th>24h</th><th>持倉</th><th>費率</th></tr></thead><tbody>' +
        rows.map(function (x) {
          return '<tr data-b="' + esc(x.base) + '"><td><b>' + esc(x.base) + '</b></td><td>' + fmtP(x.price) + '</td><td class="' + cls(x.chg) + '">' + fmtPct(x.chg) + '</td><td>' + fmtUsd(x.oiTot) + '</td><td class="' + cls(x.fundAvg) + '">' + fmtRate(x.fundAvg) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<p class="dv-note">持倉：Bybit、OKX 是全部幣，幣安只拿成交額前 40 名（幣安沒有一次拿全部的公開資料）。費率依各家持倉加權。</p>';
      $('ov-table').querySelector('tbody').onclick = function (e) {
        var tr = e.target.closest('[data-b]'); if (!tr) return;
        coinSheet(tr.dataset.b);
      };
    }).catch(function (e) { if (alive(g)) $('ov-table').innerHTML = errBox('拿不到合約資料：' + e.message); });
    D.fearGreed().then(function (rows) {
      if (!alive(g)) return;
      var last = rows[rows.length - 1];
      var zh = { 'Extreme Fear': '極度恐懼', 'Fear': '恐懼', 'Neutral': '中性', 'Greed': '貪婪', 'Extreme Greed': '極度貪婪' }[last.label] || last.label;
      var col = last.v < 25 ? RED : last.v < 45 ? '#f08a4b' : last.v < 55 ? GRAY : last.v < 75 ? '#8fd16a' : GREEN;
      var yest = rows[rows.length - 2], week = rows[rows.length - 8], month = rows[rows.length - 31];
      $('ov-fng').innerHTML = '<div class="dv-fng-main"><div class="dv-gauge"><svg viewBox="0 0 120 66"><path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#262a32" stroke-width="10" stroke-linecap="round"/>' +
        '<path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="' + col + '" stroke-width="10" stroke-linecap="round" stroke-dasharray="' + (last.v / 100 * 157).toFixed(1) + ' 200"/></svg>' +
        '<div class="dv-gv" style="color:' + col + '">' + last.v + '</div></div><div class="dv-fng-txt"><b style="color:' + col + '">' + esc(zh) + '</b>' +
        '<span>昨天 ' + (yest ? yest.v : '—') + '　上週 ' + (week ? week.v : '—') + '　上月 ' + (month ? month.v : '—') + '</span></div></div>';
    }).catch(function () { if (alive(g)) $('ov-fng').innerHTML = '<p class="dv-note">拿不到恐懼貪婪指數（alternative.me 可能暫時無法連線）。</p>'; });
  };

  function coinSheet(base) {
    if (!hooks.sheet) { ui.coin = base; ui.tab = 'oi'; save(); render(); return; }
    var items = [['oi', '持倉'], ['funding', '資金費率'], ['map', '清算地圖'], ['heat', '清算熱圖'], ['ls', '多空比'], ['liq', '爆倉']];
    hooks.sheet(base + ' 永續', '<div class="pick-list">' + items.map(function (x) { return '<button type="button" class="btn" data-t="' + x[0] + '">' + x[1] + '</button>'; }).join('') +
      '<button type="button" class="btn primary" data-t="chart">看 K 線圖</button></div>', function (r) {
      r.onclick = function (e) {
        var b = e.target.closest('[data-t]'); if (!b) return;
        if (hooks.closeSheet) hooks.closeSheet();
        if (b.dataset.t === 'chart') { if (hooks.openChart) hooks.openChart(base, 'USDT'); return; }
        ui.coin = base; ui.tab = b.dataset.t; save(); render();
      };
    });
  }

  /* ======================= 資金費率 ======================= */
  R.funding = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + segHtml('fd-mode', [['rate', '目前費率'], ['apr', '年化'], ['arb', '套利價差']], ui.fundMode) + '</div>';
    onSeg('fd-mode', function (v) { ui.fundMode = v; save(); render(); });
    body.innerHTML = '<div class="dv-panel"><div class="dv-ph"><b>' + esc(ui.coin) + ' 資金費率</b><small>正數＝多方付給空方</small></div><div class="dv-cards three" id="fd-now">' + loading() + '</div>' +
      '<div id="fd-acc"></div>' + legend(EXS.map(function (e) { return [EXN[e], EXC[e]]; })) + '<div class="dv-chart" id="fd-chart" style="height:220px"></div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>各幣資金費率</b><small>點一下切換上面的幣</small></div><div id="fd-table">' + loading('讀取三家的資金費率…') + '</div></div>';
    // 目前與倒數
    D.coinNow(ui.coin).then(function (now) {
      if (!alive(g)) return;
      function paint() {
        $('fd-now').innerHTML = EXS.map(function (e) {
          var x = now[e];
          if (!x) return card(EXN[e], '—', esc(now.errors[e] || '沒有這個合約'));
          return card(EXN[e], '<span class="' + cls(x.rate) + '">' + fmtRate(x.rate) + '</span>', '年化 ' + fmtPct(M.annualize(x.rate, x.intH) * 100, 1) + '<br>每 ' + x.intH + ' 小時　結算倒數 ' + countdown(x.next));
        }).join('');
      }
      paint();
      st.timers.push(setInterval(paint, 1000));
    });
    // 歷史
    var chart = lw($('fd-chart'), { rightPriceScale: { borderColor: '#23262d', scaleMargins: { top: 0.1, bottom: 0.1 } } });
    Promise.all(EXS.map(function (e) { return D.fundingHist(e, ui.coin).catch(function () { return null; }); })).then(function (hs) {
      if (!alive(g)) return;
      var acc = [];
      hs.forEach(function (rows, i) {
        var e = EXS[i];
        if (!rows || !rows.length) { acc.push([e, null]); return; }
        var s = chart.addSeries(LWC.LineSeries, { color: EXC[e], lineWidth: 2, priceFormat: { type: 'custom', formatter: function (v) { return (v * 100).toFixed(4) + '%'; }, minMove: 0.000001 }, lastValueVisible: false, priceLineVisible: false });
        s.setData(rows.map(function (r) { return { time: r.t + TZ, value: r.v }; }));
        var now = Date.now() / 1000;
        var sum = function (days) { var x = 0; rows.forEach(function (r) { if (r.t >= now - days * 86400) x += r.v; }); return x; };
        acc.push([e, { d1: sum(1), d7: sum(7), d30: sum(30) }]);
      });
      chart.timeScale().fitContent();
      $('fd-acc').innerHTML = '<table class="dv-tbl sm"><thead><tr><th>累積費率</th><th>1 天</th><th>7 天</th><th>30 天</th></tr></thead><tbody>' + acc.map(function (a) {
        var v = a[1];
        return '<tr><td><i class="dot" style="background:' + EXC[a[0]] + '"></i>' + EXN[a[0]] + '</td>' + (v ? ['d1', 'd7', 'd30'].map(function (k) { return '<td class="' + cls(v[k]) + '">' + fmtPct(v[k] * 100, 3) + '</td>'; }).join('') : '<td colspan="3">拿不到</td>') + '</tr>';
      }).join('') + '</tbody></table>';
    });
    // 表格
    getMarket(true).then(function (m) {
      if (!alive(g)) return;
      fillCoins();
      var rows = m.rows.filter(function (x) { return Object.keys(x.fund).length; });
      var mode = ui.fundMode;
      function val(x, e) { var f = x.fund[e]; if (!f) return NaN; return mode === 'rate' ? f.rate : M.annualize(f.rate, f.intH); }
      var html;
      if (mode === 'arb') {
        rows = rows.map(function (x) {
          var arr = EXS.filter(function (e) { return x.fund[e]; }).map(function (e) { return { e: e, a: M.annualize(x.fund[e].rate, x.fund[e].intH) }; });
          if (arr.length < 2) return null;
          arr.sort(function (a, b) { return b.a - a.a; });
          return { base: x.base, hi: arr[0], lo: arr[arr.length - 1], spread: arr[0].a - arr[arr.length - 1].a };
        }).filter(Boolean).sort(function (a, b) { return b.spread - a.spread; });
        html = '<div class="dv-tbl-wrap"><table class="dv-tbl"><thead><tr><th>幣種</th><th>費率最高</th><th>費率最低</th><th>年化價差</th></tr></thead><tbody>' + rows.map(function (r) {
          return '<tr data-b="' + esc(r.base) + '"><td><b>' + esc(r.base) + '</b></td><td>' + EXN[r.hi.e] + ' <span class="' + cls(r.hi.a) + '">' + fmtPct(r.hi.a * 100, 1) + '</span></td><td>' + EXN[r.lo.e] + ' <span class="' + cls(r.lo.a) + '">' + fmtPct(r.lo.a * 100, 1) + '</span></td><td class="pos">' + (r.spread * 100).toFixed(1) + '%</td></tr>';
        }).join('') + '</tbody></table></div><p class="dv-note">套利價差＝在費率最高的交易所做空、在最低的做多，一年大約可以收到的費率差（還沒扣手續費和價差風險，只是參考）。</p>';
      } else {
        rows.sort(function (a, b) { return Math.abs(b.fundAvg || 0) - Math.abs(a.fundAvg || 0) || b.vol - a.vol; });
        if (ui.sort === 'vol') rows.sort(function (a, b) { return b.vol - a.vol; });
        var f = mode === 'rate' ? function (v) { return fmtRate(v); } : function (v) { return fmtPct(v * 100, 1); };
        html = '<div class="dv-row inner">' + selHtml('fd-sort', [['vol', '依成交額'], ['abs', '依費率高低']], ui.sort === 'vol' ? 'vol' : 'abs', '排序') + '</div>' +
          '<div class="dv-tbl-wrap"><table class="dv-tbl"><thead><tr><th>幣種</th>' + EXS.map(function (e) { return '<th>' + EXN[e] + '</th>'; }).join('') + '<th>加權</th></tr></thead><tbody>' + rows.map(function (x) {
            var avg = mode === 'rate' ? x.fundAvg : M.weightedFunding(EXS.filter(function (e) { return x.fund[e]; }).map(function (e) { return { rate: val(x, e), oi: x.oi[e] }; }));
            return '<tr data-b="' + esc(x.base) + '"><td><b>' + esc(x.base) + '</b></td>' + EXS.map(function (e) { var v = val(x, e); return '<td class="' + cls(v) + '">' + (isFinite(v) ? f(v) : '—') + '</td>'; }).join('') + '<td class="' + cls(avg) + '">' + (isFinite(avg) ? f(avg) : '—') + '</td></tr>';
          }).join('') + '</tbody></table></div>' +
          '<p class="dv-note">' + (mode === 'apr' ? '年化＝目前費率 × 一年的結算次數（有些幣每 4 或 1 小時結算一次）。' : '每一格是下一次結算的費率（OKX、Bybit 是預估值，結算前會變）。') + '</p>';
      }
      $('fd-table').innerHTML = html;
      onSel('fd-sort', function (v) { ui.sort = v === 'vol' ? 'vol' : 'fund'; save(); render(); });
      var tb = $('fd-table').querySelector('tbody');
      if (tb) tb.onclick = function (e) { var tr = e.target.closest('[data-b]'); if (!tr) return; ui.coin = tr.dataset.b; save(); render(); };
    }).catch(function (e) { if (alive(g)) $('fd-table').innerHTML = errBox('拿不到資金費率：' + e.message); });
  };

  /* ======================= 持倉 ======================= */
  R.oi = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + segHtml('oi-r', Object.keys(OIR).map(function (k) { return [k, OIR[k].label]; }), ui.oiRange) + '</div>';
    onSeg('oi-r', function (v) { ui.oiRange = v; save(); render(); });
    var rg = OIR[ui.oiRange], exs = exsOn(), coin = ui.coin;
    body.innerHTML = '<div class="dv-cards" id="oi-cards">' + loading() + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>' + esc(coin) + ' 持倉分佈</b><small>依美元價值</small></div><div id="oi-share"></div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>持倉變化（堆疊）</b><small>' + rg.label + '</small></div>' + legend(exs.map(function (e) { return [EXN[e], EXC[e]]; }).concat([['價格', '#eef0f3']])) +
      '<div class="dv-chart" id="oi-chart" style="height:300px"></div><p class="dv-note" id="oi-note"></p></div>';
    Promise.all([
      D.perpCandles(coin, rg.per, rg.n).catch(function () { return null; }),
      Promise.all(EXS.map(function (e) { return D.oiHist(e, coin, rg.per, rg.n).catch(function (er) { return { err: er.message }; }); })),
      D.coinNow(coin)
    ]).then(function (r) {
      if (!alive(g)) return;
      var cd = r[0], hs = r[1], now = r[2];
      // 卡片
      var tot = 0;
      exs.forEach(function (e) { if (now[e] && now[e].oiUsd > 0) tot += now[e].oiUsd; });
      $('oi-cards').innerHTML = card('合計', fmtUsd(tot), exs.map(function (e) { return EXN[e]; }).join('＋')) + exs.map(function (e) {
        var x = now[e], h = hs[EXS.indexOf(e)];
        if (!x) return card(EXN[e], '—', esc(now.errors[e] || '拿不到'));
        var chg = Array.isArray(h) && h.length > 1 ? (h[h.length - 1].v / h[0].v - 1) * 100 : NaN;
        return card(EXN[e], fmtUsd(x.oiUsd), fmtQ(x.oi) + ' ' + esc(coin) + '<br>' + rg.label + ' <span class="' + cls(chg) + '">' + fmtPct(chg) + '</span>');
      }).join('');
      // 分佈條
      if (tot > 0) {
        $('oi-share').innerHTML = '<div class="dv-share">' + exs.map(function (e) {
          var v = now[e] && now[e].oiUsd > 0 ? now[e].oiUsd / tot * 100 : 0;
          return v ? '<span style="width:' + v.toFixed(2) + '%;background:' + EXC[e] + '"></span>' : '';
        }).join('') + '</div><div class="dv-share-l">' + exs.map(function (e) {
          var v = now[e] && now[e].oiUsd > 0 ? now[e].oiUsd / tot * 100 : 0;
          return '<span><i style="background:' + EXC[e] + '"></i>' + EXN[e] + ' ' + v.toFixed(1) + '%</span>';
        }).join('') + '</div>';
      } else $('oi-share').innerHTML = '<p class="dv-note">拿不到目前持倉。</p>';
      // 圖
      if (!cd) { $('oi-note').textContent = '拿不到價格 K 線，無法畫圖。'; return; }
      var c = cd.rows, times = c.map(function (k) { return k.time; }), tf = D.PER[rg.per].s;
      var used = [], series = {};
      exs.forEach(function (e) {
        var h = hs[EXS.indexOf(e)];
        if (!Array.isArray(h) || !h.length) return;
        var al = M.alignStep(h, times, tf);
        series[e] = al.map(function (v, i) { return v > 0 ? v * c[i].close : null; });
        used.push(e);
      });
      var chart = lw($('oi-chart'), { leftPriceScale: { visible: true, borderColor: '#23262d', scaleMargins: { top: 0.08, bottom: 0.08 } }, rightPriceScale: { borderColor: '#23262d', scaleMargins: { top: 0.08, bottom: 0.02 } } });
      // 由上往下疊：第一層＝全部加總，第二層＝少一家…
      for (var k = used.length; k >= 1; k--) {
        var part = used.slice(0, k), top = used[k - 1];
        var s = chart.addSeries(LWC.AreaSeries, { lineColor: EXC[top], topColor: EXC[top] + 'cc', bottomColor: EXC[top] + 'cc', lineWidth: 1, priceFormat: usdFmt(), lastValueVisible: k === used.length, priceLineVisible: false, crosshairMarkerVisible: false,
          autoscaleInfoProvider: function (orig) { var r = orig(); if (r && r.priceRange) r.priceRange.minValue = 0; return r; } });
        var data = [];
        for (var i = 0; i < c.length; i++) {
          var sum = 0, ok = true;
          for (var q = 0; q < part.length; q++) { var v = series[part[q]][i]; if (v === null) { ok = false; break; } sum += v; }
          if (ok) data.push({ time: c[i].time + TZ, value: sum });
        }
        s.setData(data);
      }
      var ps = chart.addSeries(LWC.LineSeries, { color: '#eef0f3', lineWidth: 1.5, priceScaleId: 'left', priceFormat: pf(precFor(c[c.length - 1].close)), lastValueVisible: true, priceLineVisible: false });
      ps.setData(c.map(function (k) { return { time: k.time + TZ, value: k.close }; }));
      chart.timeScale().fitContent();
      var miss = exs.filter(function (e) { return used.indexOf(e) < 0; });
      $('oi-note').textContent = '右邊刻度是持倉（美元），左邊是價格。' + (miss.length ? '拿不到歷史：' + miss.map(function (e) { var h = hs[EXS.indexOf(e)]; return EXN[e] + (h && h.err ? '（' + h.err + '）' : ''); }).join('、') + '。' : '') +
        (cd.src !== 'binance' ? '價格來自 ' + (EXN[cd.src] || '現貨') + '。' : '') + '某家歷史比較短時，那一段的堆疊會從它有資料的地方開始。';
    });
  };

  /* ======================= 多空比 ======================= */
  var LSK = [['global', '全體帳戶'], ['topAcc', '大戶帳戶'], ['topPos', '大戶持倉']];
  R.ls = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + segHtml('ls-k', LSK, ui.lsKind) + selHtml('ls-p', PERS, ui.per) + '</div>';
    onSeg('ls-k', function (v) { ui.lsKind = v; save(); render(); });
    onSel('ls-p', function (v) { ui.per = v; save(); render(); });
    var exs = exsOn().filter(function (e) { return D.RATIO_SUPPORT[e].indexOf(ui.lsKind) >= 0; });
    var miss = exsOn().filter(function (e) { return exs.indexOf(e) < 0; });
    body.innerHTML = '<div id="ls-cards">' + loading() + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>' + esc(ui.coin) + ' 多空比</b><small>多單 ÷ 空單</small></div>' + legend(exs.map(function (e) { return [EXN[e], EXC[e]]; }).concat([['價格', '#5b616c']])) +
      '<div class="dv-chart" id="ls-chart" style="height:280px"></div>' +
      '<p class="dv-note">' + { global: '全體帳戶：持有多單的帳戶數 ÷ 持有空單的帳戶數。', topAcc: '大戶帳戶：持倉前 20% 的帳戶裡，做多帳戶數 ÷ 做空帳戶數。', topPos: '大戶持倉：持倉前 20% 的帳戶，多單總量 ÷ 空單總量。' }[ui.lsKind] +
      (miss.length ? miss.map(function (e) { return EXN[e]; }).join('、') + ' 沒有公開這一項。' : '') + '</p></div>';
    var per = ui.per;
    Promise.all([
      Promise.all(exs.map(function (e) { return D.ratioHist(ui.lsKind, e, ui.coin, per, 300).catch(function (er) { return { err: er.message }; }); })),
      D.perpCandles(ui.coin, per, 300).catch(function () { return null; })
    ]).then(function (r) {
      if (!alive(g)) return;
      var hs = r[0], cd = r[1];
      $('ls-cards').innerHTML = '<div class="dv-cards' + (exs.length === 3 ? ' three' : '') + '">' + exs.map(function (e, i) {
        var h = hs[i];
        if (!Array.isArray(h) || !h.length) return card(EXN[e], '—', esc((h && h.err) || '拿不到'));
        var last = h[h.length - 1], lp = last.long * 100;
        return card(EXN[e], last.ratio.toFixed(2), '<div class="dv-lsbar"><span style="width:' + lp.toFixed(1) + '%"></span></div>多 ' + lp.toFixed(1) + '%　空 ' + (100 - lp).toFixed(1) + '%');
      }).join('') + '</div>';
      var chart = lw($('ls-chart'), { leftPriceScale: { visible: !!cd, borderColor: '#23262d' } });
      exs.forEach(function (e, i) {
        var h = hs[i]; if (!Array.isArray(h) || !h.length) return;
        var s = chart.addSeries(LWC.LineSeries, { color: EXC[e], lineWidth: 2, priceFormat: pf(3), priceLineVisible: false });
        s.setData(h.filter(function (x) { return isFinite(x.ratio); }).map(function (x) { return { time: x.t + TZ, value: x.ratio }; }));
      });
      if (cd) {
        var ps = chart.addSeries(LWC.LineSeries, { color: '#5b616c', lineWidth: 1, priceScaleId: 'left', priceFormat: pf(precFor(cd.rows[cd.rows.length - 1].close)), lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false });
        ps.setData(cd.rows.map(function (k) { return { time: k.time + TZ, value: k.close }; }));
      }
      chart.timeScale().fitContent();
    });
  };

  /* ======================= 主動買賣 ======================= */
  R.taker = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + selHtml('tk-p', PERS, ui.per, '週期') + '</div>';
    onSel('tk-p', function (v) { ui.per = v; save(); render(); });
    var exs = exsOn().filter(function (e) { return e !== 'bybit'; });
    body.innerHTML = '<div class="dv-cards three" id="tk-cards">' + loading() + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>' + esc(ui.coin) + ' 主動買入 / 賣出</b><small>' + (exs.length ? exs.map(function (e) { return EXN[e]; }).join('＋') : '沒有可用的交易所') + '</small></div>' +
      legend([['主動買入', GREEN], ['主動賣出', RED], ['累積差（CVD）', ACC]]) +
      '<div class="dv-chart" id="tk-chart" style="height:340px"></div>' +
      '<p class="dv-note">主動買入＝吃賣單的成交，主動賣出＝吃買單的成交，換算成美元。' + (ui.exs.bybit ? 'Bybit 沒有公開這項統計，所以沒算進去。' : '') + '</p></div>';
    if (!exs.length) { $('tk-cards').innerHTML = errBox('請至少選幣安或 OKX（Bybit 沒有這項資料）。'); return; }
    Promise.all([
      Promise.all(exs.map(function (e) { return D.takerHist(e, ui.coin, ui.per, 300).catch(function (er) { return { err: er.message }; }); })),
      D.perpCandles(ui.coin, ui.per, 300).catch(function () { return null; })
    ]).then(function (r) {
      if (!alive(g)) return;
      var hs = r[0], cd = r[1];
      var tf = D.PER[ui.per].s;
      var byT = {};
      var used = [];
      hs.forEach(function (h, i) {
        if (!Array.isArray(h)) return;
        used.push(exs[i]);
        h.forEach(function (x) { var b = byT[x.t] || (byT[x.t] = { t: x.t, buy: 0, sell: 0, n: 0 }); b.buy += x.buy; b.sell += x.sell; b.n++; });
      });
      var ts = Object.keys(byT).map(Number).sort(function (a, b) { return a - b; });
      // 只留每家都有的時間點，避免某家資料短造成跳動
      var rows = ts.map(function (t) { return byT[t]; }).filter(function (x) { return x.n === used.length; });
      if (!rows.length) { $('tk-cards').innerHTML = errBox('拿不到主動買賣量：' + hs.map(function (h, i) { return EXN[exs[i]] + ' ' + ((h && h.err) || ''); }).join('；')); return; }
      var px = cd ? M.alignStep(cd.rows.map(function (k) { return { t: k.time, v: k.close }; }), rows.map(function (x) { return x.t; }), tf) : null;
      var lastPx = cd ? cd.rows[cd.rows.length - 1].close : NaN;
      rows.forEach(function (x, i) { var p = px && px[i] > 0 ? px[i] : lastPx; x.bu = x.buy * p; x.su = x.sell * p; });
      var last = rows[rows.length - 1], sb = 0, ss = 0;
      rows.forEach(function (x) { sb += x.bu; ss += x.su; });
      $('tk-cards').innerHTML = card('最新一根 買／賣', (last.su > 0 ? (last.bu / last.su).toFixed(2) : '—'), '買 ' + fmtUsd(last.bu) + '<br>賣 ' + fmtUsd(last.su)) +
        card('區間合計 買', '<span class="pos">' + fmtUsd(sb) + '</span>', rows.length + ' 根') + card('區間合計 賣', '<span class="neg">' + fmtUsd(ss) + '</span>', '淨 ' + fmtUsd(sb - ss));
      var chart = lw($('tk-chart'));
      var hb = chart.addSeries(LWC.HistogramSeries, { color: GREEN, priceFormat: usdFmt(), priceLineVisible: false, lastValueVisible: false });
      var hs2 = chart.addSeries(LWC.HistogramSeries, { color: RED, priceFormat: usdFmt(), priceLineVisible: false, lastValueVisible: false });
      hb.setData(rows.map(function (x) { return { time: x.t + TZ, value: x.bu }; }));
      hs2.setData(rows.map(function (x) { return { time: x.t + TZ, value: -x.su }; }));
      var cvd = chart.addSeries(LWC.LineSeries, { color: ACC, lineWidth: 2, priceFormat: usdFmt(), priceLineVisible: false }, 1);
      var acc = 0;
      cvd.setData(rows.map(function (x) { acc += x.bu - x.su; return { time: x.t + TZ, value: acc }; }));
      try { chart.panes()[1].setHeight(110); } catch (e) {}
      chart.timeScale().fitContent();
    });
  };

  /* ======================= 爆倉 ======================= */
  R.liq = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + segHtml('lq-w', [[1, '1時'], [4, '4時'], [12, '12時'], [24, '24時']], ui.liqWin) +
      selHtml('lq-min', [[0, '全部'], [10000, '≥ $10K'], [100000, '≥ $100K'], [1000000, '≥ $1M']], ui.liqMin, '單筆') + '</div>';
    onSeg('lq-w', function (v) { ui.liqWin = +v; save(); render(); });
    onSel('lq-min', function (v) { ui.liqMin = +v; save(); render(); });
    body.innerHTML = '<div class="dv-cards" id="lq-cards"></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>各交易所</b><small id="lq-since"></small></div><div id="lq-ex"></div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>爆倉最多的幣</b></div><div id="lq-coins"></div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>' + esc(ui.coin) + ' 每小時爆倉</b><small>近 24 小時</small></div>' + legend([['多單爆倉', RED], ['空單爆倉', GREEN]]) +
      '<div class="dv-chart" id="lq-chart" style="height:200px"></div><p class="dv-note" id="lq-cnote"></p></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>即時爆倉</b><small id="lq-state"></small></div><ul class="dv-feed" id="lq-feed"></ul></div>' +
      '<p class="dv-note">爆倉資料是三家交易所即時推送的，只有在這一頁打開時才會收集，存在這台裝置 48 小時。幣安每個幣每秒最多推一筆，Bybit 只監看成交額前 40 名的幣，所以實際爆倉金額會比這裡多。OKX 另外補了這個幣最近的歷史。</p>';
    var exs = exsOn();
    var okxHist = [];
    function filt() {
      var since = Date.now() - ui.liqWin * 3600e3;
      return D.liq.recs.filter(function (r) { return r.t >= since && exs.indexOf(r.ex) >= 0 && r.usd >= ui.liqMin; });
    }
    var chart = lw($('lq-chart'));
    var sl = chart.addSeries(LWC.HistogramSeries, { color: RED, priceFormat: usdFmt(), priceLineVisible: false, lastValueVisible: false });
    var ss = chart.addSeries(LWC.HistogramSeries, { color: GREEN, priceFormat: usdFmt(), priceLineVisible: false, lastValueVisible: false });
    function paintCoin() {
      var since = Date.now() - 24 * 3600e3;
      var seen = {};
      var recs = D.liq.recs.filter(function (r) { return r.base === ui.coin && r.t >= since && exs.indexOf(r.ex) >= 0; });
      recs.forEach(function (r) { seen[r.id || (r.ex + r.t + r.p + r.q)] = 1; });
      okxHist.forEach(function (r) { var id = r.base + '/USDT|okx|' + r.t + '|' + r.p + '|' + r.q; if (!seen[id] && r.t >= since && exs.indexOf('okx') >= 0) recs.push(r); });
      var b = M.liqBuckets(recs, since, Date.now(), 3600);
      sl.setData(b.map(function (x) { return { time: x.t + TZ, value: x.long }; }));
      ss.setData(b.map(function (x) { return { time: x.t + TZ, value: -x.short }; }));
      chart.timeScale().fitContent();
      var tl = 0, ts2 = 0; b.forEach(function (x) { tl += x.long; ts2 += x.short; });
      $('lq-cnote').textContent = '24 小時合計：多單 ' + fmtUsd(tl) + '，空單 ' + fmtUsd(ts2) + '。';
    }
    function paint() {
      if (!alive(g)) return;
      var recs = filt();
      var s = M.liqStats(recs, 0);
      var tot = s.long + s.short;
      $('lq-cards').innerHTML = card('合計', fmtUsd(tot), s.n + ' 筆') +
        card('多單爆倉', '<span class="neg">' + fmtUsd(s.long) + '</span>', tot ? (s.long / tot * 100).toFixed(1) + '%' : '') +
        card('空單爆倉', '<span class="pos">' + fmtUsd(s.short) + '</span>', tot ? (s.short / tot * 100).toFixed(1) + '%' : '') +
        card('最大單筆', s.biggest ? fmtUsd(s.biggest.usd) : '—', s.biggest ? esc(s.biggest.base) + ' ' + EXN[s.biggest.ex] + ' ' + (s.biggest.side === 'long' ? '多' : '空') + ' ' + hhmm(s.biggest.t) : '');
      $('lq-ex').innerHTML = '<table class="dv-tbl sm"><thead><tr><th>交易所</th><th>多單</th><th>空單</th><th>合計</th></tr></thead><tbody>' + exs.map(function (e) {
        var x = s.byEx[e] || { long: 0, short: 0 };
        return '<tr><td><i class="dot" style="background:' + EXC[e] + '"></i>' + EXN[e] + '</td><td class="neg">' + fmtUsd(x.long) + '</td><td class="pos">' + fmtUsd(x.short) + '</td><td>' + fmtUsd(x.long + x.short) + '</td></tr>';
      }).join('') + '</tbody></table>';
      var coins = Object.keys(s.byCoin).map(function (b) { var x = s.byCoin[b]; return { b: b, l: x.long, s: x.short, t: x.long + x.short }; }).sort(function (a, b) { return b.t - a.t; }).slice(0, 10);
      var mx = coins.length ? coins[0].t : 1;
      $('lq-coins').innerHTML = coins.length ? '<ul class="dv-rank">' + coins.map(function (x) {
        return '<li data-b="' + esc(x.b) + '"><b>' + esc(x.b) + '</b><span class="dv-rbar"><i class="l" style="width:' + (x.l / mx * 100).toFixed(1) + '%"></i><i class="s" style="width:' + (x.s / mx * 100).toFixed(1) + '%"></i></span><em>' + fmtUsd(x.t) + '</em></li>';
      }).join('') + '</ul>' : '<p class="dv-note">還沒有收集到爆倉。這一頁開著時會持續累積。</p>';
      var since = D.liq.startedAt;
      $('lq-since').textContent = since ? '從 ' + hhmm(since) + ' 開始收集（另含先前存下的）' : '';
      $('lq-state').textContent = EXS.map(function (e) { var x = D.liq.state[e]; return EXN[e] + (x === 'open' ? ' 已連線' : x === 'connecting' ? ' 連線中' : ' 未連線'); }).join('　');
      var feed = recs.slice(-60).reverse();
      $('lq-feed').innerHTML = feed.length ? feed.map(function (r) {
        return '<li class="' + (r.side === 'long' ? 'l' : 's') + (r.usd >= 1e6 ? ' big' : r.usd >= 1e5 ? ' mid' : '') + '"><span class="t">' + hhmm(r.t) + '</span><b>' + esc(r.base) + '</b><span class="x">' + EXN[r.ex] + '</span><span class="sd">' + (r.side === 'long' ? '多單' : '空單') + '</span><span class="p">' + fmtP(r.p) + '</span><span class="u">' + fmtUsd(r.usd) + '</span></li>';
      }).join('') : '<li class="empty">等待爆倉資料…</li>';
    }
    paint();
    paintCoin();
    var dirty = false;
    var onRec = function () { dirty = true; };
    D.liq.onRec(onRec);
    st.timers.push(setInterval(function () { if (dirty && alive(g)) { dirty = false; paint(); } }, 1000));
    st.timers.push(setInterval(function () { if (alive(g)) paintCoin(); }, 15000));
    $('lq-coins').onclick = function (e) { var li = e.target.closest('[data-b]'); if (li) { ui.coin = li.dataset.b; save(); render(); } };
    D.okxLiqHist(ui.coin, 4).then(function (rows) { if (!alive(g)) return; okxHist = rows; paintCoin(); }).catch(function () {});
  };

  /* ======================= 清算模型資料 ======================= */
  // 每根 K 線的主動買入比例：幣安 K 線本身就有（第 10 欄），拿不到才用幣安／OKX 的主動買賣量歷史
  function takerFor(ex, coin, rg, cd, times, tf) {
    if (ex === 'binance' && cd.src === 'binance' && cd.rows.some(function (k) { return k.tb > 0; })) return Promise.resolve(M.takerFromCandles(cd.rows));
    if (ex === 'bybit') return Promise.resolve(null);
    return D.takerHist(ex, coin, rg.per, rg.n).then(function (rows) { return M.alignTaker(rows, times, tf); }).catch(function () { return null; });
  }
  function modelData(coin, rangeKey) {
    var key = coin + '|' + rangeKey;
    var c = st.raw[key];
    if (c && Date.now() - c.t < 120000) return c.p;
    var rg = MAPR[rangeKey];
    var p = D.perpCandles(coin, rg.per, rg.n).then(function (cd) {
      var times = cd.rows.map(function (k) { return k.time; }), tf = D.PER[rg.per].s;
      var errs = {}, taker = {};
      var jobs = EXS.map(function (e) {
        return Promise.all([
          D.oiHist(e, coin, rg.per, rg.n),
          D.ratioHist(e === 'bybit' ? 'global' : 'topPos', e, coin, rg.per, rg.n).catch(function () { return []; })
        ]).then(function (r) {
          return { oi: M.alignStep(r[0], times, tf), lf: M.alignStep(r[1].map(function (x) { return { t: x.t, v: x.long }; }), times, tf), n: r[0].length };
        }).catch(function (er) { errs[e] = er.message || '拿不到'; return null; });
      });
      var tjobs = EXS.map(function (e) { return takerFor(e, coin, rg, cd, times, tf).then(function (a) { if (a && a.some(function (v) { return v != null; })) taker[e] = a; }); });
      return Promise.all([Promise.all(jobs), Promise.all(tjobs)]).then(function (both) {
        var rs = both[0];
        var oi = {}, lf = {}, approx = {};
        rs.forEach(function (x, i) { if (x) { oi[EXS[i]] = x.oi; lf[EXS[i]] = x.lf; } });
        // 沒有自己主動買賣量的交易所（Bybit）用幣安的，幣安也沒有就用 OKX 的
        var takerAll = taker.binance || taker.okx || null;
        var done = function () { return { candles: cd.rows, src: cd.src, oi: oi, lf: lf, taker: taker, takerAll: takerAll, errs: errs, per: rg.per, warm: rg.warm, tf: tf, approx: approx }; };
        var have = Object.keys(oi);
        var miss = EXS.filter(function (e) { return !oi[e]; });
        if (!miss.length || !have.length) return done();
        // 拿不到持倉歷史的交易所：用它「目前」的持倉，照拿得到的交易所的持倉走勢等比例推回去（較粗略，會標示）
        return D.coinNow(coin).then(function (now) {
          var n = times.length, ref = new Array(n), last = NaN;
          for (var i = 0; i < n; i++) {
            var sum = 0, ok = true;
            have.forEach(function (e) { var v = oi[e][i]; if (v == null || !isFinite(v)) ok = false; else sum += v; });
            ref[i] = ok ? sum : null;
            if (ok && sum > 0) last = sum;
          }
          miss.forEach(function (e) {
            var cur = now && now[e] ? +now[e].oi : NaN;
            if (!isFinite(cur) || cur <= 0 || !isFinite(last)) return;
            var k = cur / last;
            oi[e] = ref.map(function (v) { return v == null ? null : v * k; });
            lf[e] = lf[have[0]];
            approx[e] = true;
          });
          return done();
        }, done);
      });
    });
    st.raw[key] = { t: Date.now(), p: p };
    p.catch(function () { if (st.raw[key] && st.raw[key].p === p) delete st.raw[key]; });
    return p;
  }
  /* 校正用的真實爆倉：本機收集的（記憶體＋IndexedDB 48 小時）＋ OKX 公開的爆倉歷史。
   * 只拿「有在收集」的時段比對（cpwa:liqcov），沒連上的時段不會被當成沒有爆倉。 */
  function actualLiqs(coin) {
    var DB = window.FlowDB;
    var since = Date.now() - 48 * 3600e3;
    var fromDb = DB && DB.getAllLiqs ? DB.getAllLiqs(since).catch(function () { return []; }) : Promise.resolve([]);
    var fromOkx = D.okxLiqHist(coin, 10).catch(function () { return []; });
    return Promise.all([fromDb, fromOkx]).then(function (r) {
      var seen = {}, recs = [];
      function add(x) {
        var base = x.base || (x.pair || '').split('/')[0];
        if (base !== coin || !(x.p > 0) || !(x.q > 0) || !x.ex) return;
        var id = x.ex + '|' + x.t + '|' + x.p + '|' + x.q;
        if (seen[id]) return;
        seen[id] = 1;
        recs.push({ t: +x.t, ex: x.ex, side: x.side, usd: x.p * x.q });
      }
      (r[0] || []).forEach(add);
      D.liq.recs.forEach(add);
      (r[1] || []).forEach(add);
      var cov = D.liq.coverage() || {}, cover = {};
      EXS.forEach(function (e) { cover[e] = Array.isArray(cov[e]) ? cov[e].slice() : []; });
      // Bybit 只有訂閱的幣種才有在收
      if ((cov.bybitSyms || []).indexOf(coin) < 0) cover.bybit = [];
      // OKX 公開歷史：最早一筆到最新一筆之間是完整的
      var okx = r[1] || [];
      if (okx.length > 1) {
        var t0 = Infinity, t1 = -Infinity;
        okx.forEach(function (x) { if (x.t < t0) t0 = x.t; if (x.t > t1) t1 = x.t; });
        cover.okx.push([t0, Math.max(t1, Date.now() - 60000)]);
      }
      return { recs: recs, cover: cover };
    });
  }
  function modelRun(coin, rangeKey, model) {
    var key = coin + '|' + rangeKey + '|' + model;
    return modelData(coin, rangeKey).then(function (dd) {
      var c = st.res[key];
      if (c && c.dd === dd) return c.res;
      var base = { candles: dd.candles, oi: dd.oi, taker: dd.taker, takerAll: dd.takerAll, longFrac: dd.lf, bins: 240 };
      var finish = function (tiers, cal) {
        var o = {}; for (var k in base) o[k] = base[k];
        o.warm = dd.warm || 0;
        if (tiers) o.tiers = tiers; else o.model = model;
        var res = M.run(o);
        if (res) { res.dd = dd; res.cal = cal || null; res.model = model; }
        st.res[key] = { dd: dd, res: res };
        return res;
      };
      if (model !== 'auto') return finish(null);
      return actualLiqs(coin).then(function (act) {
        var bucket = M.bucketActual(act.recs, dd.candles.map(function (k) { return k.time; }), dd.tf, act.cover);
        var cal = M.calibrate(base, bucket, M.MODELS.std.tiers);
        return finish(cal.tiers, cal);
      }, function () { return finish(M.MODELS.std.tiers, { ok: false, reason: 'few', n: 0 }); });
    });
  }
  function modelCtl(extra) {
    return '<div class="dv-row">' + segHtml('md-r', Object.keys(MAPR).map(function (k) { return [k, MAPR[k].label]; }), ui.range) + '</div>' +
      '<div class="dv-row">' + selHtml('md-m', Object.keys(M.MODELS).map(function (k) { return [k, M.MODELS[k].name]; }), ui.model, '槓桿分佈') + (extra || '') + '</div>';
  }
  function bindModelCtl() {
    onSeg('md-r', function (v) { ui.range = v; save(); render(); });
    onSel('md-m', function (v) { ui.model = v; save(); render(); });
  }
  function pctTxt(v) { return Math.round(v * 100) + '%'; }
  function modelNote(res) {
    var dd = res.dd;
    var used = exsOn().filter(function (e) { return res.used.indexOf(e) >= 0; });
    var bad = exsOn().filter(function (e) { return res.used.indexOf(e) < 0; });
    var tiersTxt = res.tiers.map(function (t) { return t.lev + 'x ' + pctTxt(t.w); }).join('、');
    var tk = used.map(function (e) {
      var u = res.takerUsed[e] || 0;
      var own = dd.taker && dd.taker[e];
      return EXN[e] + (u > 0 ? ' ' + pctTxt(u) + (own ? '' : '（借用' + (dd.taker.binance ? '幣安' : 'OKX') + '的）') : ' 沒有');
    }).join('、');
    var cal = '';
    if (res.model === 'auto' && res.cal) {
      var C = res.cal;
      if (C.ok) cal = '槓桿分佈已用本機收集到的 ' + C.n + ' 筆真實爆倉自動校正（和真實爆倉的吻合度從 ' + (isFinite(C.rPrior) ? C.rPrior.toFixed(2) : '—') + ' 提高到 ' + (isFinite(C.rMix) ? C.rMix.toFixed(2) : C.rFit.toFixed(2)) + '，1 代表完全吻合）。';
      else if (C.reason === 'weak') cal = '用 ' + C.n + ' 筆真實爆倉比對過，但和模型的吻合度太低（' + (isFinite(C.rFit) ? C.rFit.toFixed(2) : '—') + '），校正結果不可靠，先沿用標準分佈。';
      else if (C.reason === 'nogain') cal = '用 ' + C.n + ' 筆真實爆倉比對過，校正沒有比標準分佈更吻合，所以先沿用標準分佈。';
      else cal = '本機收集到的真實爆倉還不夠（這個幣、這段時間 ' + (C.n || 0) + ' 筆，至少要 15 筆），先用標準分佈。讓「爆倉」頁開著多收集一陣子，就會自動校正。';
    }
    return '<p class="dv-note">' + estBadge() + ' 這是用三家公開的未平倉量變化、主動買賣量、多空比和槓桿分佈推算出來的，不是交易所公布的真實強平單。顏色越亮代表那個價位「估計」堆積的強平金額越多，價格碰到後就當作已清算。' +
      '使用：' + (used.length ? used.map(function (e) { return EXN[e] + (dd.approx && dd.approx[e] ? '（持倉歷史拿不到，改用它目前的持倉、照其他家的走勢等比例推回去，比較粗略）' : ''); }).join('、') : '無') + '。' +
      (bad.length ? '沒算進去：' + bad.map(function (e) { return EXN[e] + (dd.errs[e] ? '（' + esc(dd.errs[e]) + '）' : ''); }).join('、') + '。' : '') +
      (dd.src !== 'binance' ? '價格來自 ' + (EXN[dd.src] || '幣安現貨') + '。' : '') + '</p>' +
      '<p class="dv-note">新開倉分多空：用每根 K 線的主動買入比例（' + tk + '的 K 線有資料），沒有的才用多空帳戶比。持倉減少時，先扣掉那根 K 線估計已清算的部分，剩下的依價格走向判斷是多單還是空單在平。' +
      '槓桿分佈：' + tiersTxt + '。' + cal +
      (dd.warm ? '畫面前面另外多抓了一段只用來累積倉位，' : '') + '越早開的倉位還是越可能漏掉。</p>';
  }

  /* ======================= 清算地圖（聚合） ======================= */
  R.map = function (body, sub, g) {
    sub.innerHTML = modelCtl(selHtml('mp-z', [[5, '±5%'], [10, '±10%'], [15, '±15%'], [25, '±25%']], ui.zoom, '範圍') + segHtml('mp-c', [['ex', '依交易所'], ['lev', '依槓桿']], ui.mapColor));
    bindModelCtl();
    onSel('mp-z', function (v) { ui.zoom = +v; save(); render(); });
    onSeg('mp-c', function (v) { ui.mapColor = v; save(); render(); });
    body.innerHTML = '<div class="dv-cards" id="mp-cards">' + loading('讀取三家的持倉歷史並推算…') + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>' + esc(ui.coin) + ' 清算地圖 ' + estBadge() + '</b><small id="mp-src">' + exsOn().map(function (e) { return EXN[e]; }).join('＋') + ' 聚合</small></div>' +
      '<div id="mp-legend"></div><div id="mp-chart"></div><div id="mp-zones"></div><div id="mp-note"></div></div>';
    modelRun(ui.coin, ui.range, ui.model).then(function (res) {
      if (!alive(g)) return;
      if (!res || !res.used.length) {
        var dd = res && res.dd;
        $('mp-cards').innerHTML = errBox('三家的持倉歷史都拿不到，沒辦法推算。' + (dd ? Object.keys(dd.errs).map(function (e) { return EXN[e] + '：' + dd.errs[e]; }).join('；') : ''));
        return;
      }
      var exs = exsOn().filter(function (e) { return res.used.indexOf(e) >= 0; });
      $('mp-src').textContent = exs.map(function (e) { return EXN[e]; }).join('＋') + (exs.length > 1 ? ' 聚合' : '');
      var map = M.liqMap(res, exs, ui.zoom, 80);
      var P = map.price;
      var zl = M.topZones(map, 'long', 3), zs = M.topZones(map, 'short', 3);
      $('mp-cards').innerHTML = card('現價', fmtP(P)) +
        card('上方空單清算', '<span class="pos">' + fmtUsd(map.totShort) + '</span>', '到 +' + ui.zoom + '%') +
        card('下方多單清算', '<span class="neg">' + fmtUsd(map.totLong) + '</span>', '到 −' + ui.zoom + '%') +
        card('多空清算比', map.totShort > 0 ? (map.totLong / map.totShort).toFixed(2) : '—', '多 ÷ 空');
      var levs = res.tiers.map(function (t) { return t.lev; });
      var keys = ui.mapColor === 'lev' ? levs : exs;
      var colorOf = function (k) { return ui.mapColor === 'lev' ? (LEVC[k] || ACC) : EXC[k]; };
      var nameOf = function (k) { return ui.mapColor === 'lev' ? k + 'x' : EXN[k]; };
      $('mp-legend').innerHTML = legend(keys.map(function (k) { return [nameOf(k), colorOf(k)]; }).concat([['累積多單清算', RED], ['累積空單清算', GREEN]]));
      var bars = map.bars.map(function (b) {
        var src = ui.mapColor === 'lev' ? b.byLev : b.byEx;
        return { x0: b.p0, x1: b.p1, up: keys.map(function (k) { return { v: src[k] || 0, c: colorOf(k) }; }) };
      });
      var wrap = $('mp-chart');
      BarChart(wrap, {
        height: 300, xMin: map.lo, xMax: map.hi, bars: bars, yFmt: fmtUsd,
        lines: [
          { c: RED, pts: map.bars.map(function (b, i) { return [(b.p0 + b.p1) / 2, (b.p1 <= P + map.w) ? map.cumLong[i] : 0]; }) },
          { c: GREEN, pts: map.bars.map(function (b, i) { return [(b.p0 + b.p1) / 2, (b.p0 >= P - map.w) ? map.cumShort[i] : 0]; }) }
        ],
        vlines: [{ x: P, c: '#eef0f3', dash: true, label: '現價 ' + fmtP(P) }],
        tip: function (i) {
          var b = map.bars[i], src = ui.mapColor === 'lev' ? b.byLev : b.byEx;
          var above = (b.p0 + b.p1) / 2 > P;
          return '<b>' + fmtP(b.p0) + ' – ' + fmtP(b.p1) + '</b><br>' + keys.filter(function (k) { return src[k] > 0; }).map(function (k) { return '<i class="dot" style="background:' + colorOf(k) + '"></i>' + nameOf(k) + ' ' + fmtUsd(src[k]); }).join('<br>') +
            '<br>' + (above ? '累積空單清算 <span class="pos">' + fmtUsd(map.cumShort[i]) + '</span>' : '累積多單清算 <span class="neg">' + fmtUsd(map.cumLong[i]) + '</span>') +
            '<br><small>距現價 ' + fmtPct(((b.p0 + b.p1) / 2 / P - 1) * 100) + '</small>';
        }
      });
      $('mp-zones').innerHTML = '<div class="dv-zones"><div><b class="neg">多單清算密集區（下方）</b>' + (zl.length ? zl.map(function (z) { return '<span>' + fmtP(z.p) + '　' + fmtUsd(z.v) + '</span>'; }).join('') : '<span>—</span>') + '</div>' +
        '<div><b class="pos">空單清算密集區（上方）</b>' + (zs.length ? zs.map(function (z) { return '<span>' + fmtP(z.p) + '　' + fmtUsd(z.v) + '</span>'; }).join('') : '<span>—</span>') + '</div></div>';
      $('mp-note').innerHTML = modelNote(res) + '<p class="dv-note">點或拖動柱子可以看那個價位的金額。紅線是從現價往下累積的多單清算，綠線是往上累積的空單清算（價格走到那裡，總共大約會清算多少）。</p>';
    }).catch(function (e) { if (alive(g)) $('mp-cards').innerHTML = errBox('拿不到資料：' + (e.message || e)); });
  };

  /* ======================= 清算熱圖 ======================= */
  R.heat = function (body, sub, g) {
    sub.innerHTML = modelCtl(segHtml('ht-q', [['low', '柔和'], ['mid', '標準'], ['high', '鮮明']], ui.heatQ));
    bindModelCtl();
    onSeg('ht-q', function (v) { ui.heatQ = v; save(); render(); });
    body.innerHTML = '<div class="dv-panel"><div class="dv-ph"><b>' + esc(ui.coin) + ' 清算熱圖 ' + estBadge() + '</b><small id="ht-src">' + exsOn().map(function (e) { return EXN[e]; }).join('＋') + ' 聚合</small></div>' +
      '<div class="dv-heat-scale"><span>少</span><i></i><span>多</span></div>' +
      '<div class="dv-chart" id="ht-chart" style="height:min(62vh, 520px)">' + loading('讀取三家的持倉歷史並推算…') + '</div><div id="ht-note"></div></div>';
    modelRun(ui.coin, ui.range, ui.model).then(function (res) {
      if (!alive(g)) return;
      var el = $('ht-chart');
      el.innerHTML = '';
      if (!res || !res.used.length) { el.innerHTML = errBox('三家的持倉歷史都拿不到，沒辦法推算。'); return; }
      var exs = exsOn().filter(function (e) { return res.used.indexOf(e) >= 0; });
      $('ht-src').textContent = exs.map(function (e) { return EXN[e]; }).join('＋') + (exs.length > 1 ? ' 聚合' : '');
      var mat = M.heatFor(res, exs);
      var q = { low: 0.995, mid: 0.98, high: 0.93 }[ui.heatQ] || 0.98;
      var vmax = M.quantile(mat, q) || 1;
      var img = heatImage(mat, res.n, res.bins, vmax);
      var c = res.dd.candles.slice(res.warm || 0);
      var prec = precFor(c[c.length - 1].close);
      var chart = lw(el, { layout: { background: { type: 'solid', color: '#0d0e12' }, textColor: '#a9aeb8', fontSize: 11, attributionLogo: false }, grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(255,255,255,0.04)' } } });
      var s = chart.addSeries(LWC.CandlestickSeries, { upColor: '#e8eaee', downColor: '#5b616c', borderUpColor: '#e8eaee', borderDownColor: '#5b616c', wickUpColor: '#c9ccd2', wickDownColor: '#5b616c', priceFormat: pf(prec) });
      s.setData(c.map(function (k) { return { time: k.time + TZ, open: k.open, high: k.high, low: k.low, close: k.close }; }));
      var hs = { img: img, chart: chart, series: s, n: res.n, lo: res.lo, hi: res.hi };
      var layer = new HeatLayer(function () { return hs; });
      s.attachPrimitive(layer);
      // 價格軸只看 K 線附近，熱圖超出的部分自然被裁掉
      chart.timeScale().fitContent();
      $('ht-note').innerHTML = modelNote(res) + '<p class="dv-note">可以左右拖動、兩指縮放。亮帶代表「估計」很多倉位的強平價在那裡，價格常會被吸過去；穿過之後那條帶就會消失。</p>';
    }).catch(function (e) { if (alive(g)) $('ht-chart').innerHTML = errBox('拿不到資料：' + (e.message || e)); });
  };

  /* ======================= 基差 ======================= */
  R.basis = function (body, sub, g) {
    var pers = [['5m', '5分'], ['15m', '15分'], ['1h', '1時'], ['1d', '日']];
    if (!pers.some(function (p) { return p[0] === ui.per; })) ui.per = '1h';
    sub.innerHTML = '<div class="dv-row">' + selHtml('bs-p', pers, ui.per, '週期') + '</div>';
    onSel('bs-p', function (v) { ui.per = v; save(); render(); });
    var exs = exsOn(), coin = ui.coin, per = ui.per;
    body.innerHTML = '<div class="dv-cards three" id="bs-cards">' + loading() + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>' + esc(coin) + ' 合約對現貨基差</b><small>(永續 − 現貨) ÷ 現貨</small></div>' + legend(exs.map(function (e) { return [EXN[e], EXC[e]]; })) +
      '<div class="dv-chart" id="bs-chart" style="height:220px"></div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>Coinbase 溢價</b><small>Coinbase 美元價 對 幣安 USDT 價</small></div><div class="dv-chart" id="cb-chart" style="height:180px"></div><p class="dv-note" id="cb-note"></p></div>' +
      '<p class="dv-note">基差為正：合約比現貨貴，通常代表做多的人比較積極。Coinbase 溢價為正：美國買盤比較強（也包含美元和 USDT 的小幅差價）。</p>';
    D.coinNow(coin).then(function (now) {
      if (!alive(g)) return;
      $('bs-cards').innerHTML = exs.map(function (e) {
        var x = now[e];
        if (!x) return card(EXN[e], '—', esc(now.errors[e] || '拿不到'));
        var prem = x.index > 0 ? (x.mark / x.index - 1) * 100 : NaN;
        return card(EXN[e], isFinite(prem) ? '<span class="' + cls(prem) + '">' + fmtPct(prem, 3) + '</span>' : '—', '標記價 ' + fmtP(x.mark) + (x.index > 0 ? '<br>指數價 ' + fmtP(x.index) : ''));
      }).join('');
    });
    var n = 300;
    Promise.all(exs.map(function (e) {
      return Promise.all([D.perpCandles(coin, per, n, e), D.spotCandles(e, coin, per, n)]).then(function (r) {
        if (r[0].src !== e) throw new Error('no perp');
        var spot = {}; r[1].forEach(function (k) { spot[k.time] = k.close; });
        return r[0].rows.filter(function (k) { return spot[k.time] > 0; }).map(function (k) { return { time: k.time, v: (k.close / spot[k.time] - 1) * 100 }; });
      }).catch(function () { return null; });
    })).then(function (rs) {
      if (!alive(g)) return;
      var chart = lw($('bs-chart'));
      var any = false;
      rs.forEach(function (rows, i) {
        if (!rows || !rows.length) return;
        any = true;
        var s = chart.addSeries(LWC.LineSeries, { color: EXC[exs[i]], lineWidth: 2, priceFormat: pctFmt(3), priceLineVisible: false });
        s.setData(rows.map(function (r) { return { time: r.time + TZ, value: r.v }; }));
      });
      if (any) chart.timeScale().fitContent();
      else $('bs-chart').insertAdjacentHTML('beforeend', '<div class="dv-overlay">拿不到合約或現貨 K 線</div>');
    });
    Promise.all([D.coinbaseCandles(coin, per), D.spotCandles('binance', coin, per, n)]).then(function (r) {
      if (!alive(g)) return;
      var bn = {}; r[1].forEach(function (k) { bn[k.time] = k.close; });
      var rows = r[0].filter(function (k) { return bn[k.time] > 0; }).map(function (k) { return { time: k.time + TZ, value: (k.close / bn[k.time] - 1) * 100 }; });
      if (!rows.length) throw new Error('沒有重疊的時間');
      var chart = lw($('cb-chart'));
      var s = chart.addSeries(LWC.BaselineSeries, { baseValue: { type: 'price', price: 0 }, topLineColor: GREEN, topFillColor1: 'rgba(32,178,108,0.25)', topFillColor2: 'rgba(32,178,108,0.02)', bottomLineColor: RED, bottomFillColor1: 'rgba(239,69,74,0.02)', bottomFillColor2: 'rgba(239,69,74,0.25)', priceFormat: pctFmt(3), lineWidth: 2 });
      s.setData(rows);
      chart.timeScale().fitContent();
      var last = rows[rows.length - 1].value;
      $('cb-note').innerHTML = '目前 <span class="' + cls(last) + '">' + fmtPct(last, 3) + '</span>';
    }).catch(function (e) { if (alive(g)) $('cb-note').textContent = '拿不到 Coinbase 的 ' + coin + ' 資料（' + (e.message || '可能沒有這個幣或被瀏覽器擋下') + '）。'; });
  };

  /* ======================= 選擇權（OKX） ======================= */
  R.options = function (body, sub, g) {
    sub.innerHTML = '<div class="dv-row">' + segHtml('op-c', [['BTC', 'BTC'], ['ETH', 'ETH']], ui.optCcy) + '</div>';
    onSeg('op-c', function (v) { ui.optCcy = v; ui.optExp = ''; save(); render(); });
    var ccy = ui.optCcy;
    body.innerHTML = '<div class="dv-cards" id="op-cards">' + loading() + '</div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>各到期日未平倉量</b><small>單位：' + ccy + '</small></div>' + legend([['買權 Call', GREEN], ['賣權 Put', RED]]) + '<div id="op-exp"></div></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>履約價分佈</b><span id="op-sel"></span></div>' + legend([['買權 Call', GREEN], ['賣權 Put（往下）', RED], ['最大痛點', ACC], ['現價', '#eef0f3']]) + '<div id="op-strike"></div><p class="dv-note" id="op-note"></p></div>' +
      '<div class="dv-panel"><div class="dv-ph"><b>Put / Call 比</b><small>每 8 小時</small></div><div class="dv-chart" id="op-ratio" style="height:180px"></div></div>' +
      '<p class="dv-note">選擇權資料來自 OKX 公開統計（只有 OKX，不含其他選擇權平台）。最大痛點＝到期時讓買方總收益最少的價格，有人認為價格到期前容易被拉向這裡，只是參考。</p>';
    var spot = NaN;
    Promise.all([D.optExpiry(ccy), D.optRatio(ccy).catch(function () { return []; }), D.optIndex(ccy).catch(function () { return NaN; })]).then(function (r) {
      if (!alive(g)) return;
      var ex = r[0], ratio = r[1];
      spot = +r[2];
      var chain = ex.some(function (x) { return x.fromChain; });
      var call = 0, put = 0;
      ex.forEach(function (x) { call += x.call; put += x.put; });
      var lastR = ratio[ratio.length - 1];
      $('op-cards').innerHTML = card('買權未平倉', fmtQ(call) + ' ' + ccy) + card('賣權未平倉', fmtQ(put) + ' ' + ccy) +
        card('Put/Call 持倉比', lastR ? lastR.oi.toFixed(2) : (call ? (put / call).toFixed(2) : '—'), '大於 1：避險或看跌多') + card('Put/Call 成交比', lastR ? lastR.vol.toFixed(2) : '—', lastR ? '' : '拿不到');
      if (chain) $('op-cards').insertAdjacentHTML('afterend', '<p class="dv-note" id="op-chain">OKX 的選擇權統計拿不到，改用每一檔選擇權的未平倉量自己加總（沒有成交量和歷史）。</p>');
      if (!ratio.length) $('op-ratio').innerHTML = '<p class="dv-note" style="padding:12px 0">拿不到 OKX 的 Put/Call 歷史，上面的持倉比是用目前未平倉量算的。</p>';
      var bars = ex.map(function (x, i) { var d = x.exp; return { x0: i, x1: i + 1, label: d.slice(4, 6) + '/' + d.slice(6, 8), up: [{ v: x.call, c: GREEN }], down: [{ v: x.put, c: RED }] }; });
      BarChart($('op-exp'), { height: 200, categorical: true, xMin: 0, xMax: bars.length, bars: bars, xTicks: 6,
        tip: function (i) { var x = ex[i]; return '<b>' + x.exp.slice(0, 4) + '/' + x.exp.slice(4, 6) + '/' + x.exp.slice(6) + '</b><br>買權 ' + fmtQ(x.call) + '<br>賣權 ' + fmtQ(x.put) + (isFinite(x.callVol) ? '<br>成交 買 ' + fmtQ(x.callVol) + '　賣 ' + fmtQ(x.putVol) : ''); } });
      if (ratio.length) {
        var ch = lw($('op-ratio'));
        var s1 = ch.addSeries(LWC.LineSeries, { color: ACC, lineWidth: 2, priceFormat: pf(2), title: '持倉比', priceLineVisible: false });
        s1.setData(ratio.map(function (x) { return { time: x.t + TZ, value: x.oi }; }));
        var s2 = ch.addSeries(LWC.LineSeries, { color: '#8c9bff', lineWidth: 1.5, priceFormat: pf(2), title: '成交比', priceLineVisible: false });
        s2.setData(ratio.map(function (x) { return { time: x.t + TZ, value: x.vol }; }));
        ch.timeScale().fitContent();
      }
      // 到期日選單
      if (!ui.optExp || !ex.some(function (x) { return x.exp === ui.optExp; })) {
        var big = ex.slice().sort(function (a, b) { return (b.call + b.put) - (a.call + a.put); })[0];
        ui.optExp = big ? big.exp : '';
      }
      $('op-sel').innerHTML = '<select id="op-e" class="dv-mini-sel">' + ex.map(function (x) { return '<option value="' + x.exp + '"' + (x.exp === ui.optExp ? ' selected' : '') + '>' + x.exp.slice(0, 4) + '/' + x.exp.slice(4, 6) + '/' + x.exp.slice(6) + '</option>'; }).join('') + '</select>';
      onSel('op-e', function (v) { ui.optExp = v; save(); drawStrike(); });
      drawStrike();
    }).catch(function (e) { if (alive(g)) $('op-cards').innerHTML = errBox('拿不到 OKX 選擇權資料：' + (e.message || e)); });
    var sc = null;
    function drawStrike() {
      var exp = ui.optExp;
      if (!exp) return;
      D.optStrike(ccy, exp).then(function (rows) {
        if (!alive(g)) return;
        rows = rows.filter(function (r) { return r.call > 0 || r.put > 0; });
        if (!rows.length) { $('op-strike').innerHTML = errBox('這個到期日沒有資料'); return; }
        var mp = M.maxPain(rows);
        // 只顯示現價 ±40% 或有量的範圍
        var ref = isFinite(spot) ? spot : mp;
        var vis = rows.filter(function (r) { return r.strike >= ref * 0.6 && r.strike <= ref * 1.4; });
        if (vis.length < 4) vis = rows;
        var w = vis.length > 1 ? Math.min.apply(null, vis.slice(1).map(function (r, i) { return r.strike - vis[i].strike; })) : vis[0].strike * 0.02;
        var bars = vis.map(function (r) { return { x0: r.strike - w * 0.4, x1: r.strike + w * 0.4, up: [{ v: r.call, c: GREEN }], down: [{ v: r.put, c: RED }] }; });
        var cfg = { height: 260, xMin: vis[0].strike - w, xMax: vis[vis.length - 1].strike + w, bars: bars,
          vlines: [{ x: mp, c: ACC, label: '痛點 ' + fmtP(mp) }].concat(isFinite(spot) ? [{ x: spot, c: '#eef0f3', dash: true }] : []),
          tip: function (i) { var r = vis[i]; return '<b>履約價 ' + fmtP(r.strike) + '</b><br>買權 ' + fmtQ(r.call) + '<br>賣權 ' + fmtQ(r.put); } };
        if (sc) sc.set(cfg); else { $('op-strike').innerHTML = ''; sc = BarChart($('op-strike'), cfg); }
        var tc = 0, tp = 0; rows.forEach(function (r) { tc += r.call; tp += r.put; });
        $('op-note').innerHTML = '最大痛點 <b style="color:' + ACC + '">' + fmtP(mp) + '</b>' + (isFinite(spot) ? '，現價 ' + fmtP(spot) + '（' + fmtPct((mp / spot - 1) * 100) + '）' : '') + '。這個到期日：買權 ' + fmtQ(tc) + '、賣權 ' + fmtQ(tp) + ' ' + ccy + '。';
      }).catch(function (e) { if (alive(g)) $('op-strike').innerHTML = errBox('拿不到履約價資料：' + (e.message || e)); });
    }
  };

  /* ---------- 對外 ---------- */
  window.DataView = {
    init: function (h) { Object.keys(h || {}).forEach(function (k) { hooks[k] = h[k]; }); },
    show: function (root) {
      st.root = root;
      st.visible = true;
      if (!st.built) build();
      D.liq.start();
      render();
    },
    hide: function () {
      st.visible = false;
      st.gen++;
      clearTab();
      D.liq.stop();
    },
    open: function (tab, coin) {
      if (tab && TABS.some(function (t) { return t[0] === tab; })) ui.tab = tab;
      if (coin) ui.coin = coin;
      save();
      if (st.visible) render();
    },
    get ui() { return ui; },
    render: render,
    _st: st
  };
})();
