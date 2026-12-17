/* 3.0 指標庫：60 多種技術指標，加上「自訂公式」指標。3.3 再補上 TradingView 內建和 ATAS 的指標（共 140 多種）。
 * 所有計算都在這支檔案，不連網路。缺值一律用 NaN（畫圖時會自動略過）。
 * 自訂公式用自己寫的解析器計算，不會把使用者輸入的文字當成程式碼執行（沒有 eval / new Function）。
 */
(function (root) {
  'use strict';

  /* ---------- 基本運算（NaN 表示沒有值） ---------- */
  function arr(n, v) { var a = new Array(n); for (var i = 0; i < n; i++) a[i] = v === undefined ? NaN : v; return a; }
  function ok(v) { return typeof v === 'number' && v === v && v !== Infinity && v !== -Infinity; }
  function len(p, def) { var n = Math.round(+p); return n >= 1 ? Math.min(n, 2000) : (def || 1); }

  function sma(x, n) {
    n = len(n); var out = arr(x.length), sum = 0, cnt = 0;
    for (var i = 0; i < x.length; i++) {
      var v = x[i];
      if (ok(v)) { sum += v; cnt++; } else { sum = 0; cnt = 0; out[i] = NaN; continue; }
      if (cnt > n) { sum -= x[i - n]; cnt = n; }
      if (cnt >= n) out[i] = sum / n;
    }
    return out;
  }
  // 遞迴型平均：前 n 根用簡單平均當起點（與 TradingView 相同）；中間遇到缺值就重新起算
  function recur(x, n, alpha) {
    var out = arr(x.length), prev = NaN, run = 0, sum = 0;
    for (var i = 0; i < x.length; i++) {
      var v = x[i];
      if (!ok(v)) { prev = NaN; run = 0; sum = 0; continue; }
      if (ok(prev)) { prev = alpha * v + (1 - alpha) * prev; out[i] = prev; continue; }
      run++; sum += v;
      if (run === n) { prev = sum / n; out[i] = prev; }
    }
    return out;
  }
  function ema(x, n) { n = len(n); return recur(x, n, 2 / (n + 1)); }
  function rma(x, n) { n = len(n); return recur(x, n, 1 / n); }
  function wma(x, n) {
    n = len(n); var out = arr(x.length), den = n * (n + 1) / 2;
    for (var i = n - 1; i < x.length; i++) {
      var s = 0, good = true;
      for (var j = 0; j < n; j++) { var v = x[i - j]; if (!ok(v)) { good = false; break; } s += v * (n - j); }
      if (good) out[i] = s / den;
    }
    return out;
  }
  function hma(x, n) {
    n = len(n);
    var a = wma(x, Math.max(1, Math.floor(n / 2))), b = wma(x, n);
    return wma(a.map(function (v, i) { return 2 * v - b[i]; }), Math.max(1, Math.floor(Math.sqrt(n))));
  }
  function vwma(x, v, n) {
    var xv = x.map(function (a, i) { return a * v[i]; });
    var s1 = sum(xv, n), s2 = sum(v, n);
    return s1.map(function (a, i) { return s2[i] ? a / s2[i] : NaN; });
  }
  function sum(x, n) {
    n = len(n); var out = arr(x.length), s = 0, cnt = 0;
    for (var i = 0; i < x.length; i++) {
      var v = x[i];
      if (!ok(v)) { s = 0; cnt = 0; continue; }
      s += v; cnt++;
      if (cnt > n) { s -= x[i - n]; cnt = n; }
      if (cnt >= n) out[i] = s;
    }
    return out;
  }
  function stdev(x, n) {
    n = len(n); var m = sma(x, n), out = arr(x.length);
    for (var i = n - 1; i < x.length; i++) {
      if (!ok(m[i])) continue;
      var s = 0;
      for (var j = 0; j < n; j++) { var d = x[i - j] - m[i]; s += d * d; }
      out[i] = Math.sqrt(s / n);
    }
    return out;
  }
  function highest(x, n) {
    n = len(n); var out = arr(x.length);
    for (var i = n - 1; i < x.length; i++) {
      var m = -Infinity, good = true;
      for (var j = 0; j < n; j++) { var v = x[i - j]; if (!ok(v)) { good = false; break; } if (v > m) m = v; }
      if (good) out[i] = m;
    }
    return out;
  }
  function lowest(x, n) {
    n = len(n); var out = arr(x.length);
    for (var i = n - 1; i < x.length; i++) {
      var m = Infinity, good = true;
      for (var j = 0; j < n; j++) { var v = x[i - j]; if (!ok(v)) { good = false; break; } if (v < m) m = v; }
      if (good) out[i] = m;
    }
    return out;
  }
  // 往回幾根內最高（低）點距今幾根
  function barsSinceExtreme(x, n, hi) {
    n = len(n); var out = arr(x.length);
    for (var i = n; i < x.length; i++) {
      var best = x[i], k = 0;
      for (var j = 1; j <= n; j++) { var v = x[i - j]; if (hi ? v > best : v < best) { best = v; k = j; } }
      out[i] = k;
    }
    return out;
  }
  function change(x, n) { n = n === undefined ? 1 : len(n); return x.map(function (v, i) { return i >= n ? v - x[i - n] : NaN; }); }
  function shift(x, n) { n = Math.round(n) || 0; return x.map(function (v, i) { var j = i - n; return j >= 0 && j < x.length ? x[j] : NaN; }); }
  function linreg(x, n, off) {
    n = len(n); off = off || 0; var out = arr(x.length);
    var sx = n * (n - 1) / 2, sxx = (n - 1) * n * (2 * n - 1) / 6, den = n * sxx - sx * sx;
    for (var i = n - 1; i < x.length; i++) {
      var sy = 0, sxy = 0, good = true;
      for (var j = 0; j < n; j++) { var v = x[i - n + 1 + j]; if (!ok(v)) { good = false; break; } sy += v; sxy += j * v; }
      if (!good) continue;
      var slope = den ? (n * sxy - sx * sy) / den : 0, icpt = (sy - slope * sx) / n;
      out[i] = icpt + slope * (n - 1 - off);
    }
    return out;
  }
  function trueRange(c) {
    return c.h.map(function (h, i) {
      if (i === 0) return h - c.l[i];
      var pc = c.c[i - 1];
      return Math.max(h - c.l[i], Math.abs(h - pc), Math.abs(c.l[i] - pc));
    });
  }
  function atr(c, n) { return rma(trueRange(c), n); }
  function rsi(x, n) {
    n = len(n);
    var up = change(x).map(function (v) { return ok(v) ? Math.max(v, 0) : NaN; });
    var dn = change(x).map(function (v) { return ok(v) ? Math.max(-v, 0) : NaN; });
    var a = rma(up, n), b = rma(dn, n);
    return a.map(function (u, i) { var d = b[i]; if (!ok(u) || !ok(d)) return NaN; return d === 0 ? (u === 0 ? 50 : 100) : 100 - 100 / (1 + u / d); });
  }
  function swma(x) { return x.map(function (v, i) { return i >= 3 ? (x[i - 3] + 2 * x[i - 2] + 2 * x[i - 1] + v) / 6 : NaN; }); }
  function add(a, b) { return a.map(function (v, i) { return v + (typeof b === 'number' ? b : b[i]); }); }
  function sub(a, b) { return a.map(function (v, i) { return v - (typeof b === 'number' ? b : b[i]); }); }
  function mul(a, b) { return a.map(function (v, i) { return v * (typeof b === 'number' ? b : b[i]); }); }
  function div(a, b) { return a.map(function (v, i) { var d = typeof b === 'number' ? b : b[i]; return d ? v / d : NaN; }); }
  function stoch(c, x, n) {
    var hh = highest(c.h, n), ll = lowest(c.l, n);
    return x.map(function (v, i) { var r = hh[i] - ll[i]; return ok(r) ? (r ? 100 * (v - ll[i]) / r : 50) : NaN; });
  }
  function stochOf(x, n) {
    var hh = highest(x, n), ll = lowest(x, n);
    return x.map(function (v, i) { var r = hh[i] - ll[i]; return ok(r) ? (r ? 100 * (v - ll[i]) / r : 50) : NaN; });
  }
  function cum(x) { var s = 0; return x.map(function (v) { if (ok(v)) s += v; return s; }); }
  function alma(x, n, offset, sigma) {
    n = len(n); var m = offset * (n - 1), s = n / sigma, out = arr(x.length), w = [], norm = 0;
    for (var j = 0; j < n; j++) { var ww = Math.exp(-((j - m) * (j - m)) / (2 * s * s)); w.push(ww); norm += ww; }
    for (var i = n - 1; i < x.length; i++) {
      var t = 0, good = true;
      for (j = 0; j < n; j++) { var v = x[i - n + 1 + j]; if (!ok(v)) { good = false; break; } t += v * w[j]; }
      if (good) out[i] = t / norm;
    }
    return out;
  }
  function kama(x, n, fast, slow) {
    n = len(n); var out = arr(x.length), fsc = 2 / (fast + 1), ssc = 2 / (slow + 1), prev = NaN;
    for (var i = 0; i < x.length; i++) {
      if (!ok(x[i])) { prev = NaN; continue; }
      if (i < n) continue;
      if (!ok(prev)) prev = x[i - 1];
      var chg = Math.abs(x[i] - x[i - n]), vol = 0;
      for (var j = 0; j < n; j++) vol += Math.abs(x[i - j] - x[i - j - 1]);
      var er = vol ? chg / vol : 0, sc = Math.pow(er * (fsc - ssc) + ssc, 2);
      prev = prev + sc * (x[i] - prev);
      out[i] = prev;
    }
    return out;
  }

  /* ---------- 輸入資料 ---------- */
  // candles: [{time, open, high, low, close, volume}]
  function prep(candles) {
    var c = { t: [], o: [], h: [], l: [], c: [], v: [], bv: [], hl2: [], hlc3: [], ohlc4: [], n: candles.length };
    candles.forEach(function (k) {
      c.t.push(k.time); c.o.push(k.open); c.h.push(k.high); c.l.push(k.low); c.c.push(k.close); c.v.push(k.volume || 0);
      c.bv.push(typeof k.buyVol === 'number' && isFinite(k.buyVol) ? k.buyVol : NaN);
      c.hl2.push((k.high + k.low) / 2); c.hlc3.push((k.high + k.low + k.close) / 3); c.ohlc4.push((k.open + k.high + k.low + k.close) / 4);
    });
    return c;
  }
  var SOURCES = { close: '收盤', open: '開盤', high: '最高', low: '最低', hl2: '(高+低)/2', hlc3: '(高+低+收)/3', ohlc4: '(開+高+低+收)/4', volume: '成交量' };
  function baseSource(c, name) {
    return ({ close: c.c, open: c.o, high: c.h, low: c.l, hl2: c.hl2, hlc3: c.hlc3, ohlc4: c.ohlc4, volume: c.v })[name] || c.c;
  }

  /* ---------- 指標清單 ---------- */
  // cat：ma 均線、band 通道、trend 趨勢、osc 震盪、vol 成交量、volat 波動、tw 台灣常用
  // overlay=true 畫在 K 線上，否則開一個下方窗格。src=true 表示可以選來源（收盤價或別的指標）。
  // outputs：{n 名稱, t 樣式 line/hist/dots/step, shift 往右移幾根（負數往左）}
  function P(k, label, def, min, max, step) { return { k: k, label: label, def: def, min: min === undefined ? 1 : min, max: max === undefined ? 500 : max, step: step || 1 }; }
  var LEN = function (d) { return P('len', '週期', d); };
  var MULT = function (d, label) { return P('mult', label || '倍數', d, 0.1, 20, 0.1); };

  var DEFS = {
    sma: { name: '簡單均線 SMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'SMA' }], calc: function (c, p, s) { return [sma(s, p.len)]; } },
    ema: { name: '指數均線 EMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'EMA' }], calc: function (c, p, s) { return [ema(s, p.len)]; } },
    wma: { name: '加權均線 WMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'WMA' }], calc: function (c, p, s) { return [wma(s, p.len)]; } },
    hma: { name: '赫爾均線 HMA', cat: 'ma', overlay: true, src: true, params: [LEN(21)], outputs: [{ n: 'HMA' }], calc: function (c, p, s) { return [hma(s, p.len)]; } },
    vwma: { name: '量加權均線 VWMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'VWMA' }], calc: function (c, p, s) { return [vwma(s, c.v, p.len)]; } },
    dema: { name: '雙重指數均線 DEMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'DEMA' }], calc: function (c, p, s) { var e = ema(s, p.len), e2 = ema(e, p.len); return [e.map(function (v, i) { return 2 * v - e2[i]; })]; } },
    tema: { name: '三重指數均線 TEMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'TEMA' }], calc: function (c, p, s) { var e = ema(s, p.len), e2 = ema(e, p.len), e3 = ema(e2, p.len); return [e.map(function (v, i) { return 3 * v - 3 * e2[i] + e3[i]; })]; } },
    rma: { name: '平滑均線 SMMA(RMA)', cat: 'ma', overlay: true, src: true, params: [LEN(14)], outputs: [{ n: 'SMMA' }], calc: function (c, p, s) { return [rma(s, p.len)]; } },
    alma: { name: '阿諾勒均線 ALMA', cat: 'ma', overlay: true, src: true, params: [LEN(9), P('offset', '偏移', 0.85, 0, 1, 0.05), P('sigma', 'Sigma', 6, 1, 20, 0.5)], outputs: [{ n: 'ALMA' }], calc: function (c, p, s) { return [alma(s, p.len, p.offset, p.sigma)]; } },
    kama: { name: '考夫曼自適應均線 KAMA', cat: 'ma', overlay: true, src: true, params: [LEN(10), P('fast', '快', 2, 1, 50), P('slow', '慢', 30, 2, 200)], outputs: [{ n: 'KAMA' }], calc: function (c, p, s) { return [kama(s, p.len, p.fast, p.slow)]; } },
    lsma: { name: '線性迴歸線 LSMA', cat: 'ma', overlay: true, src: true, params: [LEN(25), P('off', '偏移', 0, 0, 100)], outputs: [{ n: 'LSMA' }], calc: function (c, p, s) { return [linreg(s, p.len, p.off)]; } },
    mcginley: { name: '麥金利動態均線', cat: 'ma', overlay: true, src: true, params: [LEN(14)], outputs: [{ n: 'McGinley' }], calc: function (c, p, s) {
      var out = arr(s.length), md = NaN, n = len(p.len);
      for (var i = 0; i < s.length; i++) {
        if (!ok(s[i])) continue;
        if (!ok(md)) { var e = ema(s.slice(0, i + 1), n)[i]; if (ok(e)) md = e; else continue; }
        else md = md + (s[i] - md) / (n * Math.pow(s[i] / md, 4));
        out[i] = md;
      }
      return [out];
    } },
    alligator: { name: '鱷魚線 Alligator', cat: 'ma', overlay: true, params: [], outputs: [{ n: '顎', shift: 8 }, { n: '齒', shift: 5 }, { n: '唇', shift: 3 }], calc: function (c) { return [rma(c.hl2, 13), rma(c.hl2, 8), rma(c.hl2, 5)]; } },

    bb: { name: '布林通道 Bollinger', cat: 'band', overlay: true, src: true, params: [LEN(20), MULT(2, '標準差倍數')], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p, s) {
      var m = sma(s, p.len), d = stdev(s, p.len); return [m, m.map(function (v, i) { return v + p.mult * d[i]; }), m.map(function (v, i) { return v - p.mult * d[i]; })];
    } },
    keltner: { name: '肯特納通道 Keltner', cat: 'band', overlay: true, src: true, params: [LEN(20), MULT(2), P('atr', 'ATR 週期', 10)], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p, s) {
      var m = ema(s, p.len), a = atr(c, p.atr); return [m, m.map(function (v, i) { return v + p.mult * a[i]; }), m.map(function (v, i) { return v - p.mult * a[i]; })];
    } },
    donchian: { name: '唐奇安通道 Donchian', cat: 'band', overlay: true, params: [LEN(20)], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p) {
      var h = highest(c.h, p.len), l = lowest(c.l, p.len); return [h.map(function (v, i) { return (v + l[i]) / 2; }), h, l];
    } },
    envelope: { name: '均線包絡 Envelope', cat: 'band', overlay: true, src: true, params: [LEN(20), P('pct', '寬度 %', 10, 0.1, 100, 0.1)], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p, s) {
      var m = sma(s, p.len); return [m, m.map(function (v) { return v * (1 + p.pct / 100); }), m.map(function (v) { return v * (1 - p.pct / 100); })];
    } },
    vwap: { name: '成交量加權平均價 VWAP', cat: 'band', overlay: true, params: [P('mult', '通道倍數（0 = 不畫）', 0, 0, 5, 0.5), P('per', '重置（1 日、2 週、3 月）', 1, 1, 3)], outputs: [{ n: 'VWAP' }, { n: '上', sparse: true }, { n: '下', sparse: true }], calc: function (c, p) {
      // 每天（UTC 0 點，與 TradingView 加密貨幣相同）重新起算
      var out = arr(c.n), up = arr(c.n), dn = arr(c.n), day = null, pv = 0, vv = 0, pv2 = 0;
      for (var i = 0; i < c.n; i++) {
        var d = periodKey(c.t[i], p.per || 1);
        if (d !== day) { day = d; pv = 0; vv = 0; pv2 = 0; }
        var tp = c.hlc3[i], v = c.v[i];
        pv += tp * v; vv += v; pv2 += tp * tp * v;
        if (vv > 0) {
          out[i] = pv / vv;
          if (p.mult > 0) { var sd = Math.sqrt(Math.max(0, pv2 / vv - out[i] * out[i])); up[i] = out[i] + p.mult * sd; dn[i] = out[i] - p.mult * sd; }
        }
      }
      return [out, up, dn];
    } },
    ichimoku: { name: '一目均衡表 Ichimoku', cat: 'trend', overlay: true, params: [P('conv', '轉換線', 9), P('base', '基準線', 26), P('span', '先行帶 B', 52), P('lag', '位移', 26)], outputs: [{ n: '轉換' }, { n: '基準' }, { n: '先行A', shiftP: 'lag', shiftSign: 1, minus1: true }, { n: '先行B', shiftP: 'lag', shiftSign: 1, minus1: true }, { n: '遲行', shiftP: 'lag', shiftSign: -1, minus1: true }], calc: function (c, p) {
      var mid = function (n) { var h = highest(c.h, n), l = lowest(c.l, n); return h.map(function (v, i) { return (v + l[i]) / 2; }); };
      var conv = mid(p.conv), base = mid(p.base);
      return [conv, base, conv.map(function (v, i) { return (v + base[i]) / 2; }), mid(p.span), c.c.slice()];
    } },
    supertrend: { name: '超級趨勢 SuperTrend', cat: 'trend', overlay: true, params: [P('atr', 'ATR 週期', 10), MULT(3)], outputs: [{ n: '多', t: 'step' }, { n: '空', t: 'step' }], calc: function (c, p) {
      var a = atr(c, p.atr), up = arr(c.n), dn = arr(c.n), U = NaN, D = NaN, dir = 1;
      for (var i = 0; i < c.n; i++) {
        if (!ok(a[i])) continue;
        var bu = c.hl2[i] - p.mult * a[i], bd = c.hl2[i] + p.mult * a[i];
        var pc = i > 0 ? c.c[i - 1] : c.c[i];
        U = ok(U) && pc > U ? Math.max(bu, U) : bu;
        D = ok(D) && pc < D ? Math.min(bd, D) : bd;
        var prevD = dn[i - 1], prevU = up[i - 1];
        if (dir === 1 && ok(prevU) && c.c[i] < prevU) dir = -1;
        else if (dir === -1 && ok(prevD) && c.c[i] > prevD) dir = 1;
        if (dir === 1) up[i] = U; else dn[i] = D;
      }
      return [up, dn];
    } },
    psar: { name: '拋物線轉向 SAR', cat: 'trend', overlay: true, params: [P('start', '起始', 0.02, 0.001, 1, 0.001), P('inc', '遞增', 0.02, 0.001, 1, 0.001), P('max', '上限', 0.2, 0.01, 1, 0.01)], outputs: [{ n: 'SAR', t: 'dots' }], calc: function (c, p) {
      var out = arr(c.n); if (c.n < 2) return [out];
      var up = c.c[1] >= c.c[0], af = p.start, ep = up ? c.h[0] : c.l[0], sar = up ? c.l[0] : c.h[0];
      for (var i = 1; i < c.n; i++) {
        sar = sar + af * (ep - sar);
        if (up) {
          sar = Math.min(sar, c.l[i - 1], i > 1 ? c.l[i - 2] : c.l[i - 1]);
          if (c.l[i] < sar) { up = false; sar = ep; ep = c.l[i]; af = p.start; }
          else if (c.h[i] > ep) { ep = c.h[i]; af = Math.min(p.max, af + p.inc); }
        } else {
          sar = Math.max(sar, c.h[i - 1], i > 1 ? c.h[i - 2] : c.h[i - 1]);
          if (c.h[i] > sar) { up = true; sar = ep; ep = c.h[i]; af = p.start; }
          else if (c.l[i] < ep) { ep = c.l[i]; af = Math.min(p.max, af + p.inc); }
        }
        out[i] = sar;
      }
      return [out];
    } },
    pivots: { name: '樞紐點 Pivot（前一日）', cat: 'trend', overlay: true, params: [], outputs: [{ n: 'P', t: 'step' }, { n: 'R1', t: 'step' }, { n: 'S1', t: 'step' }, { n: 'R2', t: 'step' }, { n: 'S2', t: 'step' }], calc: function (c, p, s, ctx) {
      // 日線以下用前一天（UTC），日線以上用前一週
      var per = ctx.tfSec >= 86400 ? 604800 : 86400, offs = per === 604800 ? 4 * 86400 : 0;
      var o = [arr(c.n), arr(c.n), arr(c.n), arr(c.n), arr(c.n)];
      var cur = null, H = -Infinity, L = Infinity, C = NaN, prev = null;
      for (var i = 0; i < c.n; i++) {
        var k = Math.floor((c.t[i] - offs) / per);
        if (k !== cur) { if (cur !== null) prev = { h: H, l: L, c: C }; cur = k; H = -Infinity; L = Infinity; }
        H = Math.max(H, c.h[i]); L = Math.min(L, c.l[i]); C = c.c[i];
        if (prev) {
          var pp = (prev.h + prev.l + prev.c) / 3;
          o[0][i] = pp; o[1][i] = 2 * pp - prev.l; o[2][i] = 2 * pp - prev.h; o[3][i] = pp + (prev.h - prev.l); o[4][i] = pp - (prev.h - prev.l);
        }
      }
      return o;
    } },
    zigzag: { name: '之字轉向 ZigZag', cat: 'trend', overlay: true, params: [P('dev', '轉向幅度 %', 5, 0.1, 50, 0.1)], outputs: [{ n: 'ZigZag', sparse: true }], calc: function (c, p) {
      var out = arr(c.n); if (!c.n) return [out];
      var dir = 0, ei = 0, ev = c.c[0], piv = [0];
      for (var i = 1; i < c.n; i++) {
        if (dir >= 0 && c.h[i] >= ev) { ev = c.h[i]; ei = i; if (!dir) dir = 1; }
        if (dir <= 0 && c.l[i] <= ev) { ev = c.l[i]; ei = i; if (!dir) dir = -1; }
        if (dir === 1 && c.l[i] < ev * (1 - p.dev / 100)) { piv.push(ei); out[ei] = ev; dir = -1; ev = c.l[i]; ei = i; }
        else if (dir === -1 && c.h[i] > ev * (1 + p.dev / 100)) { piv.push(ei); out[ei] = ev; dir = 1; ev = c.h[i]; ei = i; }
      }
      out[0] = c.c[0]; out[ei] = ev;
      return [out];
    } },
    chandelier: { name: '吊燈停損 Chandelier', cat: 'trend', overlay: true, params: [LEN(22), MULT(3)], outputs: [{ n: '多單停損', t: 'step' }, { n: '空單停損', t: 'step' }], calc: function (c, p) {
      var a = atr(c, p.len), h = highest(c.h, p.len), l = lowest(c.l, p.len);
      return [h.map(function (v, i) { return v - p.mult * a[i]; }), l.map(function (v, i) { return v + p.mult * a[i]; })];
    } },

    rsi: { name: '相對強弱 RSI', cat: 'osc', src: true, params: [LEN(14)], outputs: [{ n: 'RSI' }], levels: [70, 30], calc: function (c, p, s) { return [rsi(s, p.len)]; } },
    macd: { name: 'MACD', cat: 'osc', src: true, params: [P('fast', '快線', 12), P('slow', '慢線', 26), P('sig', '訊號', 9)], outputs: [{ n: 'MACD' }, { n: '訊號' }, { n: '柱', t: 'hist' }], calc: function (c, p, s) {
      var m = sub(ema(s, p.fast), ema(s, p.slow)), g = ema(m, p.sig); return [m, g, sub(m, g)];
    } },
    stoch: { name: '隨機指標 KD (Stochastic)', cat: 'osc', params: [P('k', '%K 週期', 14), P('smooth', '%K 平滑', 3), P('d', '%D', 3)], outputs: [{ n: '%K' }, { n: '%D' }], levels: [80, 20], calc: function (c, p) {
      var k = sma(stoch(c, c.c, p.k), p.smooth); return [k, sma(k, p.d)];
    } },
    kdj: { name: 'KDJ（台灣常用 9,3,3）', cat: 'tw', params: [P('n', 'RSV 週期', 9), P('m1', 'K 平滑', 3), P('m2', 'D 平滑', 3)], outputs: [{ n: 'K' }, { n: 'D' }, { n: 'J' }], levels: [80, 20], calc: function (c, p) {
      var rsv = stoch(c, c.c, p.n), K = arr(c.n), D = arr(c.n), J = arr(c.n), k = 50, d = 50;
      for (var i = 0; i < c.n; i++) {
        if (!ok(rsv[i])) continue;
        k = ((p.m1 - 1) * k + rsv[i]) / p.m1; d = ((p.m2 - 1) * d + k) / p.m2;
        K[i] = k; D[i] = d; J[i] = 3 * k - 2 * d;
      }
      return [K, D, J];
    } },
    stochrsi: { name: '隨機 RSI (Stoch RSI)', cat: 'osc', src: true, params: [P('rsi', 'RSI 週期', 14), P('st', '隨機週期', 14), P('k', '%K', 3), P('d', '%D', 3)], outputs: [{ n: '%K' }, { n: '%D' }], levels: [80, 20], calc: function (c, p, s) {
      var k = sma(stochOf(rsi(s, p.rsi), p.st), p.k); return [k, sma(k, p.d)];
    } },
    cci: { name: '順勢指標 CCI', cat: 'osc', src: true, srcDef: 'hlc3', params: [LEN(20)], outputs: [{ n: 'CCI' }], levels: [100, -100], calc: function (c, p, s) {
      var n = len(p.len), m = sma(s, n), out = arr(s.length);
      for (var i = n - 1; i < s.length; i++) {
        if (!ok(m[i])) continue;
        var md = 0; for (var j = 0; j < n; j++) md += Math.abs(s[i - j] - m[i]); md /= n;
        out[i] = md ? (s[i] - m[i]) / (0.015 * md) : 0;
      }
      return [out];
    } },
    willr: { name: '威廉指標 %R', cat: 'osc', params: [LEN(14)], outputs: [{ n: '%R' }], levels: [-20, -80], calc: function (c, p) { return [stoch(c, c.c, p.len).map(function (v) { return v - 100; })]; } },
    atr: { name: '真實波幅 ATR', cat: 'volat', params: [LEN(14)], outputs: [{ n: 'ATR' }], calc: function (c, p) { return [atr(c, p.len)]; } },
    adx: { name: '趨向指標 DMI / ADX', cat: 'trend', params: [P('di', 'DI 週期', 14), P('adx', 'ADX 平滑', 14)], outputs: [{ n: '+DI' }, { n: '-DI' }, { n: 'ADX' }], calc: function (c, p) {
      var pdm = arr(c.n, 0), mdm = arr(c.n, 0);
      for (var i = 1; i < c.n; i++) {
        var u = c.h[i] - c.h[i - 1], d = c.l[i - 1] - c.l[i];
        pdm[i] = u > d && u > 0 ? u : 0; mdm[i] = d > u && d > 0 ? d : 0;
      }
      var tr = rma(trueRange(c), p.di), pp = rma(pdm, p.di), mm = rma(mdm, p.di);
      var pdi = pp.map(function (v, i) { return tr[i] ? 100 * v / tr[i] : NaN; }), mdi = mm.map(function (v, i) { return tr[i] ? 100 * v / tr[i] : NaN; });
      var dx = pdi.map(function (v, i) { var s2 = v + mdi[i]; return ok(s2) ? (s2 ? 100 * Math.abs(v - mdi[i]) / s2 : 0) : NaN; });
      return [pdi, mdi, rma(dx, p.adx)];
    } },
    mom: { name: '動量 Momentum', cat: 'osc', src: true, params: [LEN(10)], outputs: [{ n: 'MOM' }], calc: function (c, p, s) { return [change(s, p.len)]; } },
    roc: { name: '變動率 ROC', cat: 'osc', src: true, params: [LEN(9)], outputs: [{ n: 'ROC' }], levels: [0], calc: function (c, p, s) { var n = len(p.len); return [s.map(function (v, i) { return i >= n && s[i - n] ? 100 * (v - s[i - n]) / s[i - n] : NaN; })]; } },
    obv: { name: '能量潮 OBV', cat: 'vol', params: [], outputs: [{ n: 'OBV' }], calc: function (c) {
      var o = arr(c.n), s = 0; for (var i = 0; i < c.n; i++) { if (i > 0) s += c.c[i] > c.c[i - 1] ? c.v[i] : c.c[i] < c.c[i - 1] ? -c.v[i] : 0; o[i] = s; } return [o];
    } },
    mfi: { name: '資金流量 MFI', cat: 'vol', params: [LEN(14)], outputs: [{ n: 'MFI' }], levels: [80, 20], calc: function (c, p) {
      var pos = arr(c.n, 0), neg = arr(c.n, 0);
      for (var i = 1; i < c.n; i++) { var mf = c.hlc3[i] * c.v[i]; if (c.hlc3[i] > c.hlc3[i - 1]) pos[i] = mf; else if (c.hlc3[i] < c.hlc3[i - 1]) neg[i] = mf; }
      pos[0] = NaN; neg[0] = NaN;
      var a = sum(pos, p.len), b = sum(neg, p.len);
      return [a.map(function (v, i) { var d = b[i]; return ok(v) ? (d === 0 ? 100 : 100 - 100 / (1 + v / d)) : NaN; })];
    } },
    cmf: { name: '蔡金資金流 CMF', cat: 'vol', params: [LEN(20)], outputs: [{ n: 'CMF' }], levels: [0], calc: function (c, p) {
      var mfv = c.c.map(function (cl, i) { var r = c.h[i] - c.l[i]; return r ? ((cl - c.l[i]) - (c.h[i] - cl)) / r * c.v[i] : 0; });
      return [div(sum(mfv, p.len), sum(c.v, p.len))];
    } },
    adl: { name: '累積/派發線 A/D', cat: 'vol', params: [], outputs: [{ n: 'A/D' }], calc: function (c) { return [adLine(c)]; } },
    chaikinosc: { name: '蔡金震盪 Chaikin Osc', cat: 'vol', params: [P('fast', '快', 3), P('slow', '慢', 10)], outputs: [{ n: 'Chaikin' }], levels: [0], calc: function (c, p) { var a = adLine(c); return [sub(ema(a, p.fast), ema(a, p.slow))]; } },
    ao: { name: '動量震盪 AO', cat: 'osc', params: [], outputs: [{ n: 'AO', t: 'hist' }], calc: function (c) { return [sub(sma(c.hl2, 5), sma(c.hl2, 34))]; } },
    aroon: { name: '阿隆指標 Aroon', cat: 'trend', params: [LEN(14)], outputs: [{ n: '上' }, { n: '下' }], calc: function (c, p) {
      var n = len(p.len), a = barsSinceExtreme(c.h, n, true), b = barsSinceExtreme(c.l, n, false);
      return [a.map(function (v) { return 100 * (n - v) / n; }), b.map(function (v) { return 100 * (n - v) / n; })];
    } },
    trix: { name: '三重指數平滑 TRIX', cat: 'osc', src: true, params: [LEN(18)], outputs: [{ n: 'TRIX' }], levels: [0], calc: function (c, p, s) {
      var e = ema(ema(ema(s.map(function (v) { return v > 0 ? Math.log(v) : NaN; }), p.len), p.len), p.len);
      return [change(e).map(function (v) { return v * 10000; })];
    } },
    uo: { name: '終極震盪 UO', cat: 'osc', params: [P('a', '短', 7), P('b', '中', 14), P('cc', '長', 28)], outputs: [{ n: 'UO' }], levels: [70, 30], calc: function (c, p) {
      var bp = arr(c.n), tr = arr(c.n);
      for (var i = 1; i < c.n; i++) { var lo = Math.min(c.l[i], c.c[i - 1]), hi = Math.max(c.h[i], c.c[i - 1]); bp[i] = c.c[i] - lo; tr[i] = hi - lo; }
      var r = function (n) { return div(sum(bp, n), sum(tr, n)); };
      var a = r(p.a), b = r(p.b), d = r(p.cc);
      return [a.map(function (v, i) { return 100 * (4 * v + 2 * b[i] + d[i]) / 7; })];
    } },
    tsi: { name: '真實強弱 TSI', cat: 'osc', src: true, params: [P('long', '長', 25), P('short', '短', 13), P('sig', '訊號', 13)], outputs: [{ n: 'TSI' }, { n: '訊號' }], levels: [0], calc: function (c, p, s) {
      var m = change(s), a = ema(ema(m, p.long), p.short), b = ema(ema(m.map(Math.abs), p.long), p.short);
      var t = a.map(function (v, i) { return b[i] ? 100 * v / b[i] : NaN; });
      return [t, ema(t, p.sig)];
    } },
    dpo: { name: '去趨勢價格 DPO', cat: 'osc', src: true, params: [LEN(21)], outputs: [{ n: 'DPO' }], levels: [0], calc: function (c, p, s) {
      var n = len(p.len), m = sma(s, n), back = Math.floor(n / 2) + 1; return [s.map(function (v, i) { return i >= back ? v - m[i - back] : NaN; })];
    } },
    efi: { name: '強力指數 EFI', cat: 'vol', params: [LEN(13)], outputs: [{ n: 'EFI' }], levels: [0], calc: function (c, p) { return [ema(change(c.c).map(function (v, i) { return v * c.v[i]; }), p.len)]; } },
    eom: { name: '簡易波動 EOM', cat: 'vol', params: [LEN(14)], outputs: [{ n: 'EOM' }], levels: [0], calc: function (c, p) {
      var ch = change(c.hl2); return [sma(ch.map(function (v, i) { return c.v[i] ? 10000 * v * (c.h[i] - c.l[i]) / c.v[i] : NaN; }), p.len)];
    } },
    hv: { name: '歷史波動率 HV（年化 %）', cat: 'volat', params: [LEN(10)], outputs: [{ n: 'HV' }], calc: function (c, p, s, ctx) {
      var r = c.c.map(function (v, i) { return i && c.c[i - 1] > 0 && v > 0 ? Math.log(v / c.c[i - 1]) : NaN; });
      var k = 100 * Math.sqrt(365 * 86400 / (ctx.tfSec || 86400));
      return [stdev(r, p.len).map(function (v) { return v * k; })];
    } },
    bbp: { name: '布林 %B', cat: 'volat', src: true, params: [LEN(20), MULT(2)], outputs: [{ n: '%B' }], levels: [1, 0], calc: function (c, p, s) {
      var m = sma(s, p.len), d = stdev(s, p.len);
      return [s.map(function (v, i) { var u = m[i] + p.mult * d[i], l = m[i] - p.mult * d[i]; return u - l ? (v - l) / (u - l) : NaN; })];
    } },
    bbw: { name: '布林帶寬 BBW', cat: 'volat', src: true, params: [LEN(20), MULT(2)], outputs: [{ n: 'BBW' }], calc: function (c, p, s) {
      var m = sma(s, p.len), d = stdev(s, p.len); return [m.map(function (v, i) { return v ? 2 * p.mult * d[i] / v : NaN; })];
    } },
    chop: { name: '盤整指數 Choppiness', cat: 'volat', params: [LEN(14)], outputs: [{ n: 'CHOP' }], levels: [61.8, 38.2], calc: function (c, p) {
      var n = len(p.len), s = sum(trueRange(c), n), h = highest(c.h, n), l = lowest(c.l, n);
      return [s.map(function (v, i) { var r = h[i] - l[i]; return r > 0 ? 100 * Math.log10(v / r) / Math.log10(n) : NaN; })];
    } },
    vortex: { name: '渦流指標 Vortex', cat: 'trend', params: [LEN(14)], outputs: [{ n: 'VI+' }, { n: 'VI-' }], calc: function (c, p) {
      var vp = arr(c.n), vm = arr(c.n);
      for (var i = 1; i < c.n; i++) { vp[i] = Math.abs(c.h[i] - c.l[i - 1]); vm[i] = Math.abs(c.l[i] - c.h[i - 1]); }
      var tr = sum(trueRange(c).map(function (v, i) { return i ? v : NaN; }), p.len);
      return [div(sum(vp, p.len), tr), div(sum(vm, p.len), tr)];
    } },
    coppock: { name: '估波曲線 Coppock', cat: 'osc', src: true, params: [P('w', 'WMA', 10), P('l', '長 ROC', 14), P('s', '短 ROC', 11)], outputs: [{ n: 'Coppock' }], levels: [0], calc: function (c, p, s) {
      var r = function (n) { return s.map(function (v, i) { return i >= n && s[i - n] ? 100 * (v - s[i - n]) / s[i - n] : NaN; }); };
      return [wma(add(r(p.l), r(p.s)), p.w)];
    } },
    bop: { name: '多空力道 BOP', cat: 'osc', params: [LEN(14)], outputs: [{ n: 'BOP' }], levels: [0], calc: function (c, p) {
      return [sma(c.c.map(function (v, i) { var r = c.h[i] - c.l[i]; return r ? (v - c.o[i]) / r : 0; }), p.len)];
    } },
    cmo: { name: '錢德動量 CMO', cat: 'osc', src: true, params: [LEN(9)], outputs: [{ n: 'CMO' }], levels: [50, -50], calc: function (c, p, s) {
      var ch = change(s), u = sum(ch.map(function (v) { return ok(v) ? Math.max(v, 0) : NaN; }), p.len), d = sum(ch.map(function (v) { return ok(v) ? Math.max(-v, 0) : NaN; }), p.len);
      return [u.map(function (v, i) { var t = v + d[i]; return t ? 100 * (v - d[i]) / t : 0; })];
    } },
    pvt: { name: '價量趨勢 PVT', cat: 'vol', params: [], outputs: [{ n: 'PVT' }], calc: function (c) {
      var o = arr(c.n), s = 0; for (var i = 0; i < c.n; i++) { if (i && c.c[i - 1]) s += (c.c[i] - c.c[i - 1]) / c.c[i - 1] * c.v[i]; o[i] = s; } return [o];
    } },
    volosc: { name: '成交量震盪', cat: 'vol', params: [P('fast', '快', 5), P('slow', '慢', 10)], outputs: [{ n: '量震盪 %' }], levels: [0], calc: function (c, p) {
      var a = ema(c.v, p.fast), b = ema(c.v, p.slow); return [a.map(function (v, i) { return b[i] ? 100 * (v - b[i]) / b[i] : NaN; })];
    } },
    vol: { name: '成交量＋均量', cat: 'vol', params: [LEN(20)], outputs: [{ n: '量', t: 'hist' }, { n: '均量' }], calc: function (c, p) { return [c.v.slice(), sma(c.v, p.len)]; } },
    stdev: { name: '標準差', cat: 'volat', src: true, params: [LEN(20)], outputs: [{ n: 'StdDev' }], calc: function (c, p, s) { return [stdev(s, p.len)]; } },
    fisher: { name: '費雪轉換 Fisher', cat: 'osc', params: [LEN(9)], outputs: [{ n: 'Fisher' }, { n: '前一根' }], calc: function (c, p) {
      var h = highest(c.hl2, p.len), l = lowest(c.hl2, p.len), f = arr(c.n), v = 0, fv = 0;
      for (var i = 0; i < c.n; i++) {
        if (!ok(h[i])) continue;
        var r = h[i] - l[i];
        v = 0.66 * ((r ? (c.hl2[i] - l[i]) / r : 0.5) - 0.5) + 0.67 * v;
        v = Math.max(-0.999, Math.min(0.999, v));
        fv = 0.5 * Math.log((1 + v) / (1 - v)) + 0.5 * fv;
        f[i] = fv;
      }
      return [f, shift(f, 1)];
    } },
    mass: { name: '梅斯線 Mass Index', cat: 'volat', params: [LEN(10)], outputs: [{ n: 'Mass' }], calc: function (c, p) {
      var r = sub(c.h, c.l), e1 = ema(r, 9), e2 = ema(e1, 9); return [sum(div(e1, e2), p.len)];
    } },
    rvi: { name: '相對活力 RVI', cat: 'osc', params: [LEN(10)], outputs: [{ n: 'RVI' }, { n: '訊號' }], calc: function (c, p) {
      var a = sum(swma(sub(c.c, c.o)), p.len), b = sum(swma(sub(c.h, c.l)), p.len), r = div(a, b);
      return [r, swma(r)];
    } },
    ppo: { name: '價格震盪百分比 PPO', cat: 'osc', src: true, params: [P('fast', '快', 12), P('slow', '慢', 26), P('sig', '訊號', 9)], outputs: [{ n: 'PPO' }, { n: '訊號' }, { n: '柱', t: 'hist' }], calc: function (c, p, s) {
      var f = ema(s, p.fast), sl = ema(s, p.slow), v = f.map(function (x, i) { return sl[i] ? 100 * (x - sl[i]) / sl[i] : NaN; }), g = ema(v, p.sig);
      return [v, g, sub(v, g)];
    } },
    kst: { name: '確然指標 KST', cat: 'osc', src: true, params: [P('sig', '訊號', 9)], outputs: [{ n: 'KST' }, { n: '訊號' }], levels: [0], calc: function (c, p, s) {
      var r = function (n) { return s.map(function (v, i) { return i >= n && s[i - n] ? 100 * (v - s[i - n]) / s[i - n] : NaN; }); };
      var k = sma(r(10), 10).map(function (v, i, a) { return v; });
      var a1 = sma(r(10), 10), a2 = sma(r(15), 10), a3 = sma(r(20), 10), a4 = sma(r(30), 15);
      k = a1.map(function (v, i) { return v + 2 * a2[i] + 3 * a3[i] + 4 * a4[i]; });
      return [k, sma(k, p.sig)];
    } },
    ulcer: { name: '潰瘍指數 Ulcer', cat: 'volat', src: true, params: [LEN(14)], outputs: [{ n: 'Ulcer' }], calc: function (c, p, s) {
      var h = highest(s, p.len), d = s.map(function (v, i) { return h[i] ? Math.pow(100 * (v - h[i]) / h[i], 2) : NaN; });
      return [sma(d, p.len).map(Math.sqrt)];
    } },
    bias: { name: '乖離率 BIAS（6,12,24）', cat: 'tw', src: true, params: [P('a', '短', 6), P('b', '中', 12), P('cc', '長', 24)], outputs: [{ n: 'BIAS1' }, { n: 'BIAS2' }, { n: 'BIAS3' }], levels: [0], calc: function (c, p, s) {
      var f = function (n) { var m = sma(s, n); return s.map(function (v, i) { return m[i] ? 100 * (v - m[i]) / m[i] : NaN; }); };
      return [f(p.a), f(p.b), f(p.cc)];
    } },
    psy: { name: '心理線 PSY', cat: 'tw', src: true, params: [LEN(12), P('ma', '均線', 6)], outputs: [{ n: 'PSY' }, { n: 'MA' }], levels: [75, 25], calc: function (c, p, s) {
      var up = s.map(function (v, i) { return i ? (v > s[i - 1] ? 1 : 0) : NaN; }), ps = sum(up, p.len).map(function (v) { return 100 * v / len(p.len); });
      return [ps, sma(ps, p.ma)];
    } },
    formula: { name: '自訂公式', cat: 'custom', params: [], outputs: [], calc: null }
  };
  function adLine(c) {
    var o = arr(c.n), s = 0;
    for (var i = 0; i < c.n; i++) { var r = c.h[i] - c.l[i]; if (r) s += ((c.c[i] - c.l[i]) - (c.h[i] - c.c[i])) / r * c.v[i]; o[i] = s; }
    return o;
  }

  /* ======================================================================
   * 3.3 新增：TradingView 內建指標和 ATAS 指標（補齊原本沒有的）
   * 只用圖上已下載的 K 線計算。需要逐筆成交、掛單簿或別的商品資料的指標沒有做（見 README）。
   * ====================================================================== */
  function rollMedian(x, n) {
    n = len(n); var out = arr(x.length);
    for (var i = n - 1; i < x.length; i++) {
      var w = []; for (var j = i - n + 1; j <= i; j++) { if (!ok(x[j])) { w = null; break; } w.push(x[j]); }
      if (!w) continue;
      w.sort(function (a, b) { return a - b; });
      out[i] = n % 2 ? w[(n - 1) / 2] : (w[n / 2 - 1] + w[n / 2]) / 2;
    }
    return out;
  }
  // 主動買量：幣安有真的主動買量；沒有時用 K 線收盤位置估算（收在越高，買量算越多）
  function buyVol(c) {
    var out = arr(c.n), est = 0;
    for (var i = 0; i < c.n; i++) {
      var b = c.bv ? c.bv[i] : NaN;
      if (ok(b)) { out[i] = b; continue; }
      var r = c.h[i] - c.l[i];
      out[i] = c.v[i] * (r > 0 ? (c.c[i] - c.l[i]) / r : 0.5); est++;
    }
    out.est = est;
    return out;
  }
  function dmi(c, n) {
    var pdm = arr(c.n, 0), mdm = arr(c.n, 0);
    for (var i = 1; i < c.n; i++) {
      var u = c.h[i] - c.h[i - 1], d = c.l[i - 1] - c.l[i];
      pdm[i] = u > d && u > 0 ? u : 0; mdm[i] = d > u && d > 0 ? d : 0;
    }
    var tr = rma(trueRange(c), n), pp = rma(pdm, n), mm = rma(mdm, n);
    var pdi = pp.map(function (v, i) { return tr[i] ? 100 * v / tr[i] : NaN; }), mdi = mm.map(function (v, i) { return tr[i] ? 100 * v / tr[i] : NaN; });
    var dx = pdi.map(function (v, i) { var s2 = v + mdi[i]; return ok(s2) ? (s2 ? 100 * Math.abs(v - mdi[i]) / s2 : 0) : NaN; });
    return { pdi: pdi, mdi: mdi, adx: rma(dx, n) };
  }
  function cciOf(s, n) {
    n = len(n); var m = sma(s, n), out = arr(s.length);
    for (var i = n - 1; i < s.length; i++) {
      if (!ok(m[i])) continue;
      var md = 0; for (var j = 0; j < n; j++) md += Math.abs(s[i - j] - m[i]); md /= n;
      out[i] = md ? (s[i] - m[i]) / (0.015 * md) : 0;
    }
    return out;
  }
  // 滾動的相關係數（跟 K 線序號），也就是趨勢強度
  function corrIdx(x, n) {
    n = len(n); var out = arr(x.length);
    for (var i = n - 1; i < x.length; i++) {
      var sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, bad = false;
      for (var j = 0; j < n; j++) {
        var y = x[i - n + 1 + j]; if (!ok(y)) { bad = true; break; }
        sx += j; sy += y; sxx += j * j; syy += y * y; sxy += j * y;
      }
      if (bad) continue;
      var cv = n * sxy - sx * sy, d = Math.sqrt((n * sxx - sx * sx) * (n * syy - sy * sy));
      out[i] = d ? cv / d : 0;
    }
    return out;
  }
  function slopeOf(x, n) {
    n = len(n); var out = arr(x.length);
    for (var i = n - 1; i < x.length; i++) {
      var sx = 0, sy = 0, sxx = 0, sxy = 0, bad = false;
      for (var j = 0; j < n; j++) { var y = x[i - n + 1 + j]; if (!ok(y)) { bad = true; break; } sx += j; sy += y; sxx += j * j; sxy += j * y; }
      if (bad) continue;
      var d = n * sxx - sx * sx; out[i] = d ? (n * sxy - sx * sy) / d : 0;
    }
    return out;
  }
  // 依時間分段（日、週、月，UTC）：回傳每根 K 線所在的段落編號
  function periodKey(t, kind) {
    if (kind === 2) return Math.floor((t - 4 * 86400) / 604800); // 週一開始
    if (kind === 3) { var d = new Date(t * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
    return Math.floor(t / 86400);
  }
  function autoPeriod(ctx) { var tf = ctx.tfSec || 3600; return tf >= 86400 * 7 ? 3 : tf >= 86400 ? 2 : 1; }
  // 找轉折點（左右各 n 根都比它低/高）
  function pivotsOf(x, left, right, hi) {
    var out = arr(x.length);
    for (var i = left; i < x.length - right; i++) {
      var v = x[i], okp = ok(v);
      for (var j = i - left; okp && j <= i + right; j++) { if (j === i) continue; if (hi ? x[j] >= v && (j > i || x[j] > v) : x[j] <= v && (j > i || x[j] < v)) okp = false; }
      if (okp) out[i] = v;
    }
    return out;
  }
  function zzPivots(c, dev) {
    var piv = []; if (!c.n) return piv;
    var dir = 0, ei = 0, ev = c.c[0];
    for (var i = 1; i < c.n; i++) {
      if (dir >= 0 && c.h[i] >= ev) { ev = c.h[i]; ei = i; if (!dir) dir = 1; }
      if (dir <= 0 && c.l[i] <= ev) { ev = c.l[i]; ei = i; if (!dir) dir = -1; }
      if (dir === 1 && c.l[i] < ev * (1 - dev / 100)) { piv.push({ i: ei, v: ev }); dir = -1; ev = c.l[i]; ei = i; }
      else if (dir === -1 && c.h[i] > ev * (1 + dev / 100)) { piv.push({ i: ei, v: ev }); dir = 1; ev = c.h[i]; ei = i; }
    }
    piv.push({ i: ei, v: ev, open: true });
    return piv;
  }
  function stcOf(s, cyc, fast, slow) {
    var m = sub(ema(s, fast), ema(s, slow)), f = 0.5;
    var st1 = stochOf(m, cyc), pf = arr(s.length), prev = NaN;
    for (var i = 0; i < s.length; i++) { if (!ok(st1[i])) continue; prev = ok(prev) ? prev + f * (st1[i] - prev) : st1[i]; pf[i] = prev; }
    var st2 = stochOf(pf, cyc), out = arr(s.length); prev = NaN;
    for (i = 0; i < s.length; i++) { if (!ok(st2[i])) continue; prev = ok(prev) ? prev + f * (st2[i] - prev) : st2[i]; out[i] = prev; }
    return out;
  }
  // 艾勒斯超級平滑（二階濾波）
  function superSmooth(x, n) {
    n = len(n); var a1 = Math.exp(-1.414 * Math.PI / n), b1 = 2 * a1 * Math.cos(1.414 * Math.PI / n);
    var c2 = b1, c3 = -a1 * a1, c1 = 1 - c2 - c3, out = arr(x.length);
    for (var i = 0; i < x.length; i++) {
      if (!ok(x[i])) continue;
      if (i < 2 || !ok(out[i - 1]) || !ok(out[i - 2]) || !ok(x[i - 1])) { out[i] = x[i]; continue; }
      out[i] = c1 * (x[i] + x[i - 1]) / 2 + c2 * out[i - 1] + c3 * out[i - 2];
    }
    return out;
  }
  function rsiOf(x, n) { return rsi(x, n); }

  var MA_KIND = P('kind', '均線種類（1 SMA、2 EMA、3 WMA、4 RMA）', 1, 1, 4);
  function maOf(kind, s, n, v) { return kind === 2 ? ema(s, n) : kind === 3 ? wma(s, n) : kind === 4 ? rma(s, n) : sma(s, n); }

  var MORE = {
    /* ----- 均線 ----- */
    zlema: { name: '零延遲均線 ZLEMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'ZLEMA' }], calc: function (c, p, s) {
      var lag = Math.floor((len(p.len) - 1) / 2); return [ema(s.map(function (v, i) { return i >= lag ? 2 * v - s[i - lag] : NaN; }), p.len)];
    } },
    t3: { name: 'T3 均線（Tillson）', cat: 'ma', overlay: true, src: true, params: [LEN(5), P('vf', '量因子', 0.7, 0, 1, 0.05)], outputs: [{ n: 'T3' }], calc: function (c, p, s) {
      var a = p.vf, e1 = ema(s, p.len), e2 = ema(e1, p.len), e3 = ema(e2, p.len), e4 = ema(e3, p.len), e5 = ema(e4, p.len), e6 = ema(e5, p.len);
      var c1 = -a * a * a, c2 = 3 * a * a + 3 * a * a * a, c3 = -6 * a * a - 3 * a - 3 * a * a * a, c4 = 1 + 3 * a + a * a * a + 3 * a * a;
      return [e6.map(function (v, i) { return c1 * v + c2 * e5[i] + c3 * e4[i] + c4 * e3[i]; })];
    } },
    vidya: { name: '可變動態均線 VIDYA', cat: 'ma', overlay: true, src: true, params: [LEN(14)], outputs: [{ n: 'VIDYA' }], calc: function (c, p, s) {
      var n = len(p.len), al = 2 / (n + 1), ch = change(s), up = sum(ch.map(function (v) { return v > 0 ? v : 0; }), n), dn = sum(ch.map(function (v) { return v < 0 ? -v : 0; }), n);
      var out = arr(s.length), prev = NaN;
      for (var i = 0; i < s.length; i++) {
        var t = up[i] + dn[i]; if (!ok(t) || !ok(s[i])) continue;
        var k = t ? Math.abs((up[i] - dn[i]) / t) : 0;
        prev = ok(prev) ? al * k * s[i] + (1 - al * k) * prev : s[i]; out[i] = prev;
      }
      return [out];
    } },
    frama: { name: '分形自適應均線 FRAMA', cat: 'ma', overlay: true, params: [LEN(16)], outputs: [{ n: 'FRAMA' }], calc: function (c, p) {
      var n = Math.max(2, Math.round(len(p.len) / 2) * 2), h = n / 2, out = arr(c.n), prev = NaN;
      for (var i = 0; i < c.n; i++) {
        if (i < n - 1) continue;
        var hh = function (a, b) { var m = -Infinity; for (var j = a; j <= b; j++) m = Math.max(m, c.h[j]); return m; };
        var ll = function (a, b) { var m = Infinity; for (var j = a; j <= b; j++) m = Math.min(m, c.l[j]); return m; };
        var n1 = (hh(i - h + 1, i) - ll(i - h + 1, i)) / h, n2 = (hh(i - n + 1, i - h) - ll(i - n + 1, i - h)) / h, n3 = (hh(i - n + 1, i) - ll(i - n + 1, i)) / n;
        var dim = n1 > 0 && n2 > 0 && n3 > 0 ? (Math.log(n1 + n2) - Math.log(n3)) / Math.log(2) : 1;
        var a = Math.max(0.01, Math.min(1, Math.exp(-4.6 * (dim - 1))));
        prev = ok(prev) ? a * c.hl2[i] + (1 - a) * prev : c.hl2[i]; out[i] = prev;
      }
      return [out];
    } },
    trima: { name: '三角均線 TRIMA', cat: 'ma', overlay: true, src: true, params: [LEN(20)], outputs: [{ n: 'TRIMA' }], calc: function (c, p, s) {
      var n = len(p.len); return [sma(sma(s, Math.ceil(n / 2)), Math.floor(n / 2) + 1)];
    } },
    macross: { name: '均線交叉 MA Cross', cat: 'ma', overlay: true, src: true, params: [P('fast', '短均線', 9), P('slow', '長均線', 21), MA_KIND], outputs: [{ n: '短' }, { n: '長' }, { n: '交叉', t: 'dots' }], calc: function (c, p, s) {
      var a = maOf(p.kind, s, p.fast), b = maOf(p.kind, s, p.slow);
      return [a, b, a.map(function (v, i) { return i && ok(v) && ok(b[i]) && ok(a[i - 1]) && ok(b[i - 1]) && (v - b[i]) * (a[i - 1] - b[i - 1]) < 0 ? v : NaN; })];
    } },
    maribbon: { name: '均線帶 MA Ribbon', cat: 'ma', overlay: true, src: true, params: [P('a', '均線 1', 20), P('b', '均線 2', 50), P('cc', '均線 3', 100), P('d', '均線 4', 200), MA_KIND], outputs: [{ n: 'MA1' }, { n: 'MA2' }, { n: 'MA3' }, { n: 'MA4' }], calc: function (c, p, s) {
      return [maOf(p.kind, s, p.a), maOf(p.kind, s, p.b), maOf(p.kind, s, p.cc), maOf(p.kind, s, p.d)];
    } },
    gmma: { name: '顧比複合均線 GMMA', cat: 'ma', overlay: true, src: true, params: [], outputs: [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60].map(function (n) { return { n: (n < 30 ? '短' : '長') + n }; }), calc: function (c, p, s) {
      return [3, 5, 8, 10, 12, 15, 30, 35, 40, 45, 50, 60].map(function (n) { return ema(s, n); });
    } },
    median: { name: '中位數 Median', cat: 'ma', overlay: true, src: true, srcDef: 'hl2', params: [LEN(3), P('atr', 'ATR 週期', 14), MULT(2)], outputs: [{ n: '中位數' }, { n: '上' }, { n: '下' }], calc: function (c, p, s) {
      var m = rollMedian(s, p.len), a = atr(c, p.atr);
      return [m, m.map(function (v, i) { return v + p.mult * a[i]; }), m.map(function (v, i) { return v - p.mult * a[i]; })];
    } },
    rvwap: { name: '滾動 VWAP（Rolling）', cat: 'ma', overlay: true, params: [P('len', '幾根 K 線', 50)], outputs: [{ n: '滾動 VWAP' }], calc: function (c, p) {
      var pv = sum(c.hlc3.map(function (v, i) { return v * c.v[i]; }), p.len), vv = sum(c.v, p.len); return [div(pv, vv)];
    } },
    twap: { name: '時間加權平均價 TWAP', cat: 'ma', overlay: true, params: [P('per', '重置（1 日、2 週、3 月）', 1, 1, 3)], outputs: [{ n: 'TWAP' }], calc: function (c, p) {
      var out = arr(c.n), k = null, s = 0, n = 0;
      for (var i = 0; i < c.n; i++) { var kk = periodKey(c.t[i], p.per); if (kk !== k) { k = kk; s = 0; n = 0; } s += c.ohlc4[i]; n++; out[i] = s / n; }
      return [out];
    } },

    /* ----- 通道 ----- */
    mach: { name: '均線通道 MA Channel', cat: 'band', overlay: true, params: [LEN(20), MA_KIND], outputs: [{ n: '上' }, { n: '下' }], calc: function (c, p) { return [maOf(p.kind, c.h, p.len), maOf(p.kind, c.l, p.len)]; } },
    lrc: { name: '線性迴歸通道', cat: 'band', overlay: true, src: true, params: [LEN(100), MULT(2, '標準差倍數')], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p, s) {
      // 跟 TradingView 一樣只畫最近 N 根
      var n = Math.min(len(p.len), s.length), m = arr(s.length), u = arr(s.length), d = arr(s.length);
      if (n < 2) return [m, u, d];
      var st = s.length - n, sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (var j = 0; j < n; j++) { var y = s[st + j]; if (!ok(y)) return [m, u, d]; sx += j; sy += y; sxx += j * j; sxy += j * y; }
      var b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n, e = 0;
      for (j = 0; j < n; j++) e += Math.pow(s[st + j] - (a + b * j), 2);
      var sd = Math.sqrt(e / n);
      for (j = 0; j < n; j++) { var v = a + b * j; m[st + j] = v; u[st + j] = v + p.mult * sd; d[st + j] = v - p.mult * sd; }
      return [m, u, d];
    } },
    stderrb: { name: '標準誤差通道', cat: 'band', overlay: true, src: true, params: [LEN(21), MULT(2)], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p, s) {
      var n = len(p.len), m = linreg(s, n, 0), se = MORE.stderr.calc(c, { len: n }, s)[0];
      return [m, m.map(function (v, i) { return v + p.mult * se[i]; }), m.map(function (v, i) { return v - p.mult * se[i]; })];
    } },
    pricech: { name: '價格通道 Price Channel', cat: 'band', overlay: true, params: [LEN(20)], outputs: [{ n: '上' }, { n: '下' }, { n: '中' }], calc: function (c, p) {
      // 用前 N 根（不含這一根），突破時看得出來
      var h = shift(highest(c.h, p.len), 1), l = shift(lowest(c.l, p.len), 1);
      return [h, l, h.map(function (v, i) { return (v + l[i]) / 2; })];
    } },
    starc: { name: 'STARC 通道', cat: 'band', overlay: true, params: [LEN(6), P('atr', 'ATR 週期', 15), MULT(2)], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p) {
      var m = sma(c.c, p.len), a = atr(c, p.atr); return [m, m.map(function (v, i) { return v + p.mult * a[i]; }), m.map(function (v, i) { return v - p.mult * a[i]; })];
    } },
    accband: { name: '加速通道 Acceleration Bands', cat: 'band', overlay: true, params: [LEN(20), P('f', '寬度係數', 4, 0.5, 20, 0.5)], outputs: [{ n: '中' }, { n: '上' }, { n: '下' }], calc: function (c, p) {
      var k = p.f / 1000, up = arr(c.n), dn = arr(c.n);
      for (var i = 0; i < c.n; i++) { var r = c.h[i] + c.l[i] ? (c.h[i] - c.l[i]) / (c.h[i] + c.l[i]) * 1000 : 0; up[i] = c.h[i] * (1 + 2 * r * k); dn[i] = c.l[i] * (1 - 2 * r * k); }
      return [sma(c.c, p.len), sma(up, p.len), sma(dn, p.len)];
    } },
    bbtrend: { name: '布林趨勢 BBTrend', cat: 'band', params: [P('a', '短週期', 20), P('b', '長週期', 50), MULT(2)], outputs: [{ n: 'BBTrend', t: 'hist' }], levels: [0], calc: function (c, p) {
      var m1 = sma(c.c, p.a), d1 = stdev(c.c, p.a), m2 = sma(c.c, p.b), d2 = stdev(c.c, p.b);
      return [m1.map(function (v, i) {
        var l1 = v - p.mult * d1[i], u1 = v + p.mult * d1[i], l2 = m2[i] - p.mult * d2[i], u2 = m2[i] + p.mult * d2[i];
        return v ? (Math.abs(l1 - l2) - Math.abs(u1 - u2)) / v * 100 : NaN;
      })];
    } },
    vstop: { name: '波動停損 Volatility Stop', cat: 'band', overlay: true, params: [LEN(20), MULT(2)], outputs: [{ n: '多', t: 'step' }, { n: '空', t: 'step' }], calc: function (c, p) {
      var a = atr(c, p.len), up = arr(c.n), dn = arr(c.n), uptrend = true, mx = NaN, mn = NaN, stop = NaN;
      for (var i = 0; i < c.n; i++) {
        if (!ok(a[i])) continue;
        var x = c.c[i];
        if (!ok(mx)) { mx = x; mn = x; stop = x - p.mult * a[i]; }
        mx = Math.max(mx, x); mn = Math.min(mn, x);
        stop = uptrend ? Math.max(stop, mx - p.mult * a[i]) : Math.min(stop, mn + p.mult * a[i]);
        var nu = x - stop >= 0;
        if (nu !== uptrend) { uptrend = nu; mx = x; mn = x; stop = uptrend ? mx - p.mult * a[i] : mn + p.mult * a[i]; }
        if (uptrend) up[i] = stop; else dn[i] = stop;
      }
      return [up, dn];
    } },
    ckstop: { name: '錢德克羅停損 Chande Kroll', cat: 'band', overlay: true, params: [P('p', 'ATR 週期', 10), P('x', 'ATR 倍數', 1, 0.1, 10, 0.1), P('q', '停損週期', 9)], outputs: [{ n: '空單停損' }, { n: '多單停損' }], calc: function (c, p) {
      var a = atr(c, p.p), fh = highest(c.h, p.p), fl = lowest(c.l, p.p);
      var hs = fh.map(function (v, i) { return v - p.x * a[i]; }), ls = fl.map(function (v, i) { return v + p.x * a[i]; });
      return [highest(hs, p.q), lowest(ls, p.q)];
    } },

    /* ----- 趨勢 ----- */
    adxr: { name: '平均趨向評估 ADXR', cat: 'trend', params: [LEN(14)], outputs: [{ n: 'ADXR' }, { n: 'ADX' }], calc: function (c, p) {
      var a = dmi(c, p.len).adx, n = len(p.len); return [a.map(function (v, i) { return i >= n ? (v + a[i - n]) / 2 : NaN; }), a];
    } },
    trendstr: { name: '趨勢強度 Trend Strength Index', cat: 'trend', src: true, params: [LEN(14)], outputs: [{ n: 'TSI' }], levels: [0.5, -0.5], calc: function (c, p, s) { return [corrIdx(s, p.len)]; } },
    chopzone: { name: '盤整區 Chop Zone', cat: 'trend', params: [LEN(30), P('ema', 'EMA 週期', 34)], outputs: [{ n: '角度', t: 'hist' }], levels: [0], calc: function (c, p) {
      var e = ema(c.c, p.ema), h = highest(c.h, p.len), l = lowest(c.l, p.len);
      return [e.map(function (v, i) {
        var r = h[i] - l[i]; if (!(r > 0) || !i || !ok(e[i - 1])) return NaN;
        var sc = 25 / r * l[i], y = (e[i - 1] - v) / c.hlc3[i] * sc, hyp = Math.sqrt(1 + y * y);
        var ang = Math.round(180 * Math.acos(1 / hyp) / Math.PI); return v > e[i - 1] ? ang : -ang;
      })];
    } },
    bbpower: { name: '多空力量 Bull Bear Power', cat: 'trend', params: [LEN(13)], outputs: [{ n: '力量', t: 'hist' }], levels: [0], calc: function (c, p) {
      var e = ema(c.c, p.len); return [e.map(function (v, i) { return c.h[i] - v + (c.l[i] - v); })];
    } },
    elderray: { name: '艾爾德射線 Elder Ray', cat: 'trend', params: [LEN(13)], outputs: [{ n: '多頭力', t: 'hist' }, { n: '空頭力', t: 'hist' }], levels: [0], calc: function (c, p) {
      var e = ema(c.c, p.len); return [sub(c.h, e), sub(c.l, e)];
    } },
    impulse: { name: '艾爾德脈衝 Impulse', cat: 'trend', params: [LEN(13)], outputs: [{ n: '脈衝', t: 'hist' }], levels: [0], calc: function (c, p) {
      var e = ema(c.c, p.len), m = sub(ema(c.c, 12), ema(c.c, 26)), h = sub(m, ema(m, 9));
      return [e.map(function (v, i) {
        if (!i || !ok(v) || !ok(h[i]) || !ok(e[i - 1]) || !ok(h[i - 1])) return NaN;
        return v > e[i - 1] && h[i] > h[i - 1] ? 1 : v < e[i - 1] && h[i] < h[i - 1] ? -1 : 0;
      })];
    } },
    fractals: { name: '威廉分形 Williams Fractals', cat: 'trend', overlay: true, params: [P('n', '左右各幾根', 2, 1, 20)], outputs: [{ n: '上分形', t: 'dots' }, { n: '下分形', t: 'dots' }], calc: function (c, p) {
      return [pivotsOf(c.h, p.n, p.n, true), pivotsOf(c.l, p.n, p.n, false)];
    } },
    pivothl: { name: '轉折高低點 Pivot High/Low', cat: 'trend', overlay: true, params: [P('left', '左邊幾根', 10), P('right', '右邊幾根', 10)], outputs: [{ n: '高點', t: 'dots' }, { n: '低點', t: 'dots' }], calc: function (c, p) {
      return [pivotsOf(c.h, p.left, p.right, true), pivotsOf(c.l, p.left, p.right, false)];
    } },
    supersmooth: { name: '艾勒斯超級平滑', cat: 'cycle', overlay: true, src: true, srcDef: 'hl2', params: [LEN(10)], outputs: [{ n: '平滑' }], calc: function (c, p, s) { return [superSmooth(s, p.len)]; } },
    itrend: { name: '艾勒斯瞬時趨勢線', cat: 'cycle', overlay: true, src: true, srcDef: 'hl2', params: [P('a', 'Alpha', 0.07, 0.01, 0.5, 0.01)], outputs: [{ n: 'iTrend' }, { n: '觸發' }], calc: function (c, p, s) {
      var a = p.a, it = arr(s.length), tr = arr(s.length);
      for (var i = 0; i < s.length; i++) {
        if (!ok(s[i])) continue;
        if (i < 7) { it[i] = i >= 2 ? (s[i] + 2 * s[i - 1] + s[i - 2]) / 4 : s[i]; }
        else it[i] = (a - a * a / 4) * s[i] + 0.5 * a * a * s[i - 1] - (a - 0.75 * a * a) * s[i - 2] + 2 * (1 - a) * it[i - 1] - (1 - a) * (1 - a) * it[i - 2];
        if (i >= 2) tr[i] = 2 * it[i] - it[i - 2];
      }
      return [it, tr];
    } },
    mama: { name: '艾勒斯自適應均線 MAMA', cat: 'cycle', overlay: true, src: true, srcDef: 'hl2', params: [P('fast', '快限', 0.5, 0.05, 1, 0.05), P('slow', '慢限', 0.05, 0.01, 0.5, 0.01)], outputs: [{ n: 'MAMA' }, { n: 'FAMA' }], calc: function (c, p, s) {
      var n = s.length, sm = arr(n, 0), dt = arr(n, 0), i1 = arr(n, 0), q1 = arr(n, 0), ji = arr(n, 0), jq = arr(n, 0), i2 = arr(n, 0), q2 = arr(n, 0), re = arr(n, 0), im = arr(n, 0), per = arr(n, 0), sp = arr(n, 0), ph = arr(n, 0);
      var ma = arr(n), fa = arr(n), pm = NaN, pf = NaN;
      var H = function (x, i) { return (0.0962 * x[i] + 0.5769 * x[i - 2] - 0.5769 * x[i - 4] - 0.0962 * x[i - 6]) * (0.075 * per[i - 1] + 0.54); };
      for (var i = 0; i < n; i++) {
        if (!ok(s[i])) { pm = NaN; pf = NaN; continue; }
        if (i < 6) { pm = s[i]; pf = s[i]; continue; }
        sm[i] = (4 * s[i] + 3 * s[i - 1] + 2 * s[i - 2] + s[i - 3]) / 10;
        dt[i] = H(sm, i); q1[i] = H(dt, i); i1[i] = dt[i - 3];
        ji[i] = H(i1, i); jq[i] = H(q1, i);
        i2[i] = 0.2 * (i1[i] - jq[i]) + 0.8 * i2[i - 1]; q2[i] = 0.2 * (q1[i] + ji[i]) + 0.8 * q2[i - 1];
        re[i] = 0.2 * (i2[i] * i2[i - 1] + q2[i] * q2[i - 1]) + 0.8 * re[i - 1]; im[i] = 0.2 * (i2[i] * q2[i - 1] - q2[i] * i2[i - 1]) + 0.8 * im[i - 1];
        var pr = im[i] && re[i] ? 2 * Math.PI / Math.atan(im[i] / re[i]) : per[i - 1];
        pr = Math.min(Math.max(pr, 0.67 * per[i - 1] || 6, 6), 1.5 * per[i - 1] || 50, 50);
        per[i] = 0.2 * pr + 0.8 * per[i - 1]; sp[i] = 0.33 * per[i] + 0.67 * sp[i - 1];
        ph[i] = i1[i] ? Math.atan(q1[i] / i1[i]) * 180 / Math.PI : ph[i - 1];
        var dp = Math.max(1, ph[i - 1] - ph[i]), al = Math.max(p.slow, Math.min(p.fast, p.fast / dp));
        pm = ok(pm) ? al * s[i] + (1 - al) * pm : s[i]; pf = ok(pf) ? 0.5 * al * pm + (1 - 0.5 * al) * pf : pm;
        if (i >= 30) { ma[i] = pm; fa[i] = pf; }
      }
      return [ma, fa];
    } },
    autofib: { name: '自動費波那契回撤', cat: 'level', overlay: true, params: [P('dev', '轉折幅度 %', 3, 0.1, 50, 0.1)], outputs: ['0', '0.236', '0.382', '0.5', '0.618', '0.786', '1'].map(function (n) { return { n: n }; }), calc: function (c, p) {
      // 用最後一段已成形的轉折（之字轉向）畫回撤線，從那段的起點畫到最新一根
      var lv = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1], out = lv.map(function () { return arr(c.n); }), pv = zzPivots(c, p.dev);
      if (pv.length < 2) return out;
      var a = pv[pv.length - 2], b = pv[pv.length - 1];
      lv.forEach(function (k, j) { var v = b.v + (a.v - b.v) * k; for (var i = a.i; i < c.n; i++) out[j][i] = v; });
      return out;
    } },
    autofibext: { name: '自動費波那契延伸', cat: 'level', overlay: true, params: [P('dev', '轉折幅度 %', 3, 0.1, 50, 0.1)], outputs: ['0', '0.618', '1', '1.618', '2.618'].map(function (n) { return { n: n }; }), calc: function (c, p) {
      var lv = [0, 0.618, 1, 1.618, 2.618], out = lv.map(function () { return arr(c.n); }), pv = zzPivots(c, p.dev);
      if (pv.length < 3) return out;
      var a = pv[pv.length - 3], b = pv[pv.length - 2], d = pv[pv.length - 1];
      lv.forEach(function (k, j) { var v = d.v + (b.v - a.v) * k; for (var i = b.i; i < c.n; i++) out[j][i] = v; });
      return out;
    } },
    pivotstd: { name: '樞紐點（多種算法）Pivot Points Standard', cat: 'level', overlay: true, params: [P('kind', '算法（1 傳統、2 費波那契、3 伍迪、4 經典、5 DM、6 卡馬利拉）', 1, 1, 6), P('per', '週期（0 自動、1 日、2 週、3 月）', 0, 0, 3)], outputs: ['P', 'R1', 'S1', 'R2', 'S2', 'R3', 'S3'].map(function (n) { return { n: n, t: 'step' }; }), calc: function (c, p, s, ctx) {
      var per = p.per || autoPeriod(ctx), o = [0, 1, 2, 3, 4, 5, 6].map(function () { return arr(c.n); });
      var cur = null, O = NaN, H = -Infinity, L = Infinity, C = NaN, prev = null, curOpen = NaN;
      for (var i = 0; i < c.n; i++) {
        var k = periodKey(c.t[i], per);
        if (k !== cur) { if (cur !== null) prev = { o: O, h: H, l: L, c: C }; cur = k; O = c.o[i]; H = -Infinity; L = Infinity; curOpen = c.o[i]; }
        H = Math.max(H, c.h[i]); L = Math.min(L, c.l[i]); C = c.c[i];
        if (!prev) continue;
        var h = prev.h, l = prev.l, cl = prev.c, r = h - l, pp, v;
        switch (p.kind) {
          case 2: pp = (h + l + cl) / 3; v = [pp, pp + 0.382 * r, pp - 0.382 * r, pp + 0.618 * r, pp - 0.618 * r, pp + r, pp - r]; break;
          case 3: pp = (h + l + 2 * curOpen) / 4; v = [pp, 2 * pp - l, 2 * pp - h, pp + r, pp - r, h + 2 * (pp - l), l - 2 * (h - pp)]; break;
          case 4: pp = (h + l + cl) / 3; v = [pp, 2 * pp - l, 2 * pp - h, pp + r, pp - r, pp + 2 * r, pp - 2 * r]; break;
          case 5: var x = cl < prev.o ? h + 2 * l + cl : cl > prev.o ? 2 * h + l + cl : h + l + 2 * cl; pp = x / 4; v = [pp, x / 2 - l, x / 2 - h, NaN, NaN, NaN, NaN]; break;
          case 6: pp = (h + l + cl) / 3; v = [pp, cl + r * 1.1 / 12, cl - r * 1.1 / 12, cl + r * 1.1 / 6, cl - r * 1.1 / 6, cl + r * 1.1 / 4, cl - r * 1.1 / 4]; break;
          default: pp = (h + l + cl) / 3; v = [pp, 2 * pp - l, 2 * pp - h, pp + r, pp - r, h + 2 * (pp - l), l - 2 * (h - pp)];
        }
        for (var j = 0; j < 7; j++) o[j][i] = v[j];
      }
      return o;
    } },
    prevday: { name: '前一日高低收＋今日開盤', cat: 'level', overlay: true, params: [P('per', '週期（1 日、2 週、3 月）', 1, 1, 3)], outputs: [{ n: '前高', t: 'step' }, { n: '前低', t: 'step' }, { n: '前收', t: 'step' }, { n: '本期開', t: 'step' }, { n: '本期高', t: 'step' }, { n: '本期低', t: 'step' }], calc: function (c, p) {
      var o = [0, 1, 2, 3, 4, 5].map(function () { return arr(c.n); }), cur = null, H, L, C, O, prev = null;
      for (var i = 0; i < c.n; i++) {
        var k = periodKey(c.t[i], p.per);
        if (k !== cur) { if (cur !== null) prev = { h: H, l: L, c: C }; cur = k; H = -Infinity; L = Infinity; O = c.o[i]; }
        H = Math.max(H, c.h[i]); L = Math.min(L, c.l[i]); C = c.c[i];
        if (prev) { o[0][i] = prev.h; o[1][i] = prev.l; o[2][i] = prev.c; }
        o[3][i] = O; o[4][i] = H; o[5][i] = L;
      }
      return o;
    } },
    ib: { name: '初始平衡 Initial Balance', cat: 'level', overlay: true, params: [P('min', '開盤後幾分鐘', 60, 5, 720, 5), P('start', '開始時間（UTC 小時）', 0, 0, 23)], outputs: [{ n: 'IB 高', t: 'step' }, { n: 'IB 低', t: 'step' }, { n: 'IB 中', t: 'step' }, { n: '上 1 倍', t: 'step' }, { n: '下 1 倍', t: 'step' }], calc: function (c, p, s, ctx) {
      var o = [0, 1, 2, 3, 4].map(function () { return arr(c.n); });
      if ((ctx.tfSec || 3600) > p.min * 60) return o; // K 線比初始平衡時間還長，算不出來
      var day = null, H, L, done;
      for (var i = 0; i < c.n; i++) {
        var t = c.t[i] - p.start * 3600, d = Math.floor(t / 86400), into = t - d * 86400;
        if (d !== day) { day = d; H = -Infinity; L = Infinity; done = false; }
        if (into < p.min * 60) { H = Math.max(H, c.h[i]); L = Math.min(L, c.l[i]); }
        else done = true;
        if (H > -Infinity) { var r = H - L; o[0][i] = H; o[1][i] = L; o[2][i] = (H + L) / 2; if (done) { o[3][i] = H + r; o[4][i] = L - r; } }
      }
      return o;
    } },

    /* ----- 震盪 ----- */
    lrslope: { name: '線性迴歸斜率', cat: 'osc', src: true, params: [LEN(14)], outputs: [{ n: '斜率' }], levels: [0], calc: function (c, p, s) { return [slopeOf(s, p.len)]; } },
    rsquared: { name: 'R平方 R-Squared', cat: 'osc', src: true, params: [LEN(14)], outputs: [{ n: 'R²' }], levels: [0.7], calc: function (c, p, s) { return [corrIdx(s, p.len).map(function (v) { return v * v; })]; } },
    majority: { name: '多數決 Majority Rule', cat: 'osc', params: [LEN(14)], outputs: [{ n: '上漲比例 %' }], levels: [50], calc: function (c, p) {
      var up = c.c.map(function (v, i) { return i && v > c.c[i - 1] ? 1 : 0; }); up[0] = NaN; return [sum(up, p.len).map(function (v) { return 100 * v / len(p.len); })];
    } },
    adrb: { name: '漲跌比（K 線）A/D Ratio Bars', cat: 'osc', params: [LEN(9)], outputs: [{ n: '漲跌比' }], levels: [1], calc: function (c, p) {
      var u = c.c.map(function (v, i) { return v > c.o[i] ? 1 : 0; }), d = c.c.map(function (v, i) { return v < c.o[i] ? 1 : 0; });
      var su = sum(u, p.len), sd = sum(d, p.len); return [su.map(function (v, i) { return sd[i] ? v / sd[i] : v; })];
    } },
    qstick: { name: 'QStick', cat: 'osc', params: [LEN(8)], outputs: [{ n: 'QStick', t: 'hist' }], levels: [0], calc: function (c, p) { return [sma(sub(c.c, c.o), p.len)]; } },
    stc: { name: '沙夫趨勢週期 STC', cat: 'osc', src: true, params: [P('cyc', '週期', 10), P('fast', '快', 23), P('slow', '慢', 50)], outputs: [{ n: 'STC' }], levels: [75, 25], calc: function (c, p, s) { return [stcOf(s, p.cyc, p.fast, p.slow)]; } },
    demarker: { name: '狄馬克 DeMarker', cat: 'osc', params: [LEN(14)], outputs: [{ n: 'DeM' }], levels: [0.7, 0.3], calc: function (c, p) {
      var mx = c.h.map(function (v, i) { return i ? Math.max(v - c.h[i - 1], 0) : NaN; }), mn = c.l.map(function (v, i) { return i ? Math.max(c.l[i - 1] - v, 0) : NaN; });
      var a = sma(mx, p.len), b = sma(mn, p.len); return [a.map(function (v, i) { return v + b[i] ? v / (v + b[i]) : 0.5; })];
    } },
    crsi: { name: '康納斯 CRSI（Connors RSI）', cat: 'osc', params: [P('r', 'RSI 週期', 3), P('st', '連漲跌週期', 2), P('rk', '漲跌幅排名', 100)], outputs: [{ n: 'CRSI' }], levels: [70, 30], calc: function (c, p) {
      var streak = arr(c.n, 0);
      for (var i = 1; i < c.n; i++) streak[i] = c.c[i] > c.c[i - 1] ? (streak[i - 1] > 0 ? streak[i - 1] + 1 : 1) : c.c[i] < c.c[i - 1] ? (streak[i - 1] < 0 ? streak[i - 1] - 1 : -1) : 0;
      var a = rsi(c.c, p.r), b = rsi(streak, p.st), rc = c.c.map(function (v, i) { return i && c.c[i - 1] ? (v - c.c[i - 1]) / c.c[i - 1] : NaN; });
      var n = len(p.rk), pr = rc.map(function (v, i) {
        if (i < n || !ok(v)) return NaN; var k = 0; for (var j = i - n; j < i; j++) if (rc[j] < v) k++; return 100 * k / n;
      });
      return [a.map(function (v, i) { return (v + b[i] + pr[i]) / 3; })];
    } },
    rci: { name: '等級相關 RCI', cat: 'osc', src: true, params: [LEN(9)], outputs: [{ n: 'RCI' }], levels: [80, -80], calc: function (c, p, s) {
      var n = len(p.len), out = arr(s.length);
      for (var i = n - 1; i < s.length; i++) {
        var w = [], bad = false;
        for (var j = 0; j < n; j++) { var v = s[i - j]; if (!ok(v)) { bad = true; break; } w.push({ v: v, t: j }); }
        if (bad) continue;
        var sorted = w.slice().sort(function (a, b) { return b.v - a.v; }), d = 0;
        sorted.forEach(function (x, rank) { d += Math.pow(x.t - rank, 2); });
        out[i] = (1 - 6 * d / (n * (n * n - 1))) * 100;
      }
      return [out];
    } },
    smi: { name: '隨機動量 SMI', cat: 'osc', params: [P('k', '%K 週期', 10), P('d', '%D 平滑', 3), P('e', '訊號 EMA', 10)], outputs: [{ n: 'SMI' }, { n: '訊號' }], levels: [40, -40], calc: function (c, p) {
      var h = highest(c.h, p.k), l = lowest(c.l, p.k), rr = h.map(function (v, i) { return v - l[i]; }), rel = c.c.map(function (v, i) { return v - (h[i] + l[i]) / 2; });
      var a = ema(ema(rel, p.d), p.d), b = ema(ema(rr, p.d), p.d), s2 = a.map(function (v, i) { return b[i] ? 200 * v / b[i] : 0; });
      return [s2, ema(s2, p.e)];
    } },
    smio: { name: 'SMIO 遍歷指標＋震盪（SMI Ergodic）', cat: 'osc', src: true, params: [P('long', '長', 20), P('short', '短', 5), P('sig', '訊號', 5)], outputs: [{ n: 'SMI' }, { n: '訊號' }, { n: '震盪', t: 'hist' }], levels: [0], calc: function (c, p, s) {
      var m = change(s), a = ema(ema(m, p.long), p.short), b = ema(ema(m.map(Math.abs), p.long), p.short);
      var t = a.map(function (v, i) { return b[i] ? v / b[i] : NaN; }), g = ema(t, p.sig); return [t, g, sub(t, g)];
    } },
    woodies: { name: '伍迪 CCI（Woodies）', cat: 'osc', params: [P('cci', 'CCI 週期', 14), P('turbo', 'Turbo 週期', 6)], outputs: [{ n: 'CCI', t: 'hist' }, { n: 'Turbo' }], levels: [100, -100], calc: function (c, p) { return [cciOf(c.hlc3, p.cci), cciOf(c.hlc3, p.turbo)]; } },
    rvolidx: { name: '相對波動指數 RVI（Dorsey）', cat: 'osc', src: true, params: [P('sd', '標準差週期', 10), LEN(14)], outputs: [{ n: 'RVI' }], levels: [80, 20], calc: function (c, p, s) {
      var sd = stdev(s, p.sd), ch = change(s), u = sd.map(function (v, i) { return ch[i] > 0 ? v : ok(v) ? 0 : NaN; }), d = sd.map(function (v, i) { return ch[i] <= 0 ? v : ok(v) ? 0 : NaN; });
      var a = ema(u, p.len), b = ema(d, p.len); return [a.map(function (v, i) { return v + b[i] ? 100 * v / (v + b[i]) : 50; })];
    } },
    inertia: { name: '慣性指標 Inertia', cat: 'osc', params: [P('rvi', 'RVI 週期', 14), LEN(20)], outputs: [{ n: 'Inertia' }], levels: [50], calc: function (c, p) {
      return [linreg(MORE.rvolidx.calc(c, { sd: 10, len: p.rvi }, c.c)[0], p.len, 0)];
    } },
    ac: { name: '加速震盪 AC', cat: 'osc', params: [], outputs: [{ n: 'AC', t: 'hist' }], levels: [0], calc: function (c) { var ao = sub(sma(c.hl2, 5), sma(c.hl2, 34)); return [sub(ao, sma(ao, 5))]; } },
    gator: { name: '鱷魚震盪 Gator', cat: 'osc', params: [], outputs: [{ n: '上', t: 'hist' }, { n: '下', t: 'hist' }], levels: [0], calc: function (c) {
      var j = shift(rma(c.hl2, 13), 8), t = shift(rma(c.hl2, 8), 5), l = shift(rma(c.hl2, 5), 3);
      return [j.map(function (v, i) { return Math.abs(v - t[i]); }), t.map(function (v, i) { return -Math.abs(v - l[i]); })];
    } },
    pfe: { name: '極化分形效率 PFE', cat: 'osc', params: [LEN(10), P('sm', '平滑', 5)], outputs: [{ n: 'PFE' }], levels: [0], calc: function (c, p) {
      var n = len(p.len), out = arr(c.n);
      for (var i = n; i < c.n; i++) {
        var d = c.c[i] - c.c[i - n], st = Math.sqrt(d * d + n * n), path = 0;
        for (var j = i - n + 1; j <= i; j++) path += Math.sqrt(Math.pow(c.c[j] - c.c[j - 1], 2) + 1);
        out[i] = path ? (d > 0 ? 1 : -1) * 100 * st / path : 0;
      }
      return [ema(out, p.sm)];
    } },
    cog: { name: '艾勒斯重心 COG', cat: 'cycle', src: true, srcDef: 'hl2', params: [LEN(10)], outputs: [{ n: 'COG' }, { n: '觸發' }], calc: function (c, p, s) {
      var n = len(p.len), out = arr(s.length);
      for (var i = n - 1; i < s.length; i++) { var a = 0, b = 0; for (var j = 0; j < n; j++) { a += (1 + j) * s[i - j]; b += s[i - j]; } out[i] = b ? -a / b + (n + 1) / 2 : NaN; }
      return [out, shift(out, 1)];
    } },
    cyber: { name: '艾勒斯網路週期 Cyber Cycle', cat: 'cycle', src: true, srcDef: 'hl2', params: [P('a', 'Alpha', 0.07, 0.01, 0.5, 0.01)], outputs: [{ n: '週期' }, { n: '觸發' }], levels: [0], calc: function (c, p, s) {
      var a = p.a, sm = arr(s.length), cy = arr(s.length, 0);
      for (var i = 3; i < s.length; i++) sm[i] = (s[i] + 2 * s[i - 1] + 2 * s[i - 2] + s[i - 3]) / 6;
      for (i = 0; i < s.length; i++) {
        if (i < 7) { cy[i] = i >= 2 ? (s[i] - 2 * s[i - 1] + s[i - 2]) / 4 : 0; continue; }
        cy[i] = (1 - 0.5 * a) * (1 - 0.5 * a) * (sm[i] - 2 * sm[i - 1] + sm[i - 2]) + 2 * (1 - a) * cy[i - 1] - (1 - a) * (1 - a) * cy[i - 2];
      }
      for (i = 0; i < 7 && i < s.length; i++) cy[i] = NaN;
      return [cy, shift(cy, 1)];
    } },
    laguerre: { name: '艾勒斯拉蓋爾 LRSI（Laguerre RSI）', cat: 'cycle', src: true, params: [P('g', 'Gamma', 0.5, 0.05, 0.95, 0.05)], outputs: [{ n: 'LRSI' }], levels: [0.8, 0.2], calc: function (c, p, s) {
      var g = p.g, L0 = NaN, L1, L2, L3, out = arr(s.length);
      for (var i = 0; i < s.length; i++) {
        if (!ok(s[i])) continue;
        if (!ok(L0)) { L0 = L1 = L2 = L3 = s[i]; continue; }
        var p0 = L0, p1 = L1, p2 = L2;
        L0 = (1 - g) * s[i] + g * L0; L1 = -g * L0 + p0 + g * L1; L2 = -g * L1 + p1 + g * L2; L3 = -g * L2 + p2 + g * L3;
        var cu = 0, cd = 0;
        [[L0, L1], [L1, L2], [L2, L3]].forEach(function (q) { if (q[0] >= q[1]) cu += q[0] - q[1]; else cd += q[1] - q[0]; });
        out[i] = cu + cd ? cu / (cu + cd) : 0;
      }
      return [out];
    } },
    roofing: { name: '艾勒斯屋頂濾波 Roofing', cat: 'cycle', src: true, params: [P('hp', '高通週期', 48), P('ss', '平滑週期', 10)], outputs: [{ n: 'Roofing' }], levels: [0], calc: function (c, p, s) {
      var w = 0.707 * 2 * Math.PI / len(p.hp), a1 = (Math.cos(w) + Math.sin(w) - 1) / Math.cos(w), hp = arr(s.length, 0);
      for (var i = 2; i < s.length; i++) hp[i] = (1 - a1 / 2) * (1 - a1 / 2) * (s[i] - 2 * s[i - 1] + s[i - 2]) + 2 * (1 - a1) * hp[i - 1] - (1 - a1) * (1 - a1) * hp[i - 2];
      var out = superSmooth(hp, p.ss); for (i = 0; i < Math.min(s.length, len(p.hp)); i++) out[i] = NaN; return [out];
    } },
    rating: { name: '技術評等（簡化版）', cat: 'osc', params: [], outputs: [{ n: '均線評分' }, { n: '震盪評分' }, { n: '總評', t: 'hist' }], levels: [0.5, -0.5], calc: function (c) {
      // 參考 TradingView 技術評等：均線投票（價格在均線上 +1、下 -1）和震盪指標投票，各自平均，範圍 -1～1
      var mas = [10, 20, 30, 50, 100, 200].reduce(function (a, n) { return a.concat([sma(c.c, n), ema(c.c, n)]); }, []);
      mas.push(vwma(c.c, c.v, 20)); mas.push(hma(c.c, 9));
      var r = rsi(c.c, 14), k = sma(stoch(c, c.c, 14), 3), d = sma(k, 3), cc = cciOf(c.hlc3, 20), dm = dmi(c, 14), ao = sub(sma(c.hl2, 5), sma(c.hl2, 34)), mo = change(c.c, 10);
      var mc = sub(ema(c.c, 12), ema(c.c, 26)), sg = ema(mc, 9), wr = stoch(c, c.c, 14);
      var maR = arr(c.n), osR = arr(c.n), all = arr(c.n);
      for (var i = 1; i < c.n; i++) {
        var sMa = 0, nMa = 0; mas.forEach(function (m) { if (ok(m[i])) { sMa += c.c[i] > m[i] ? 1 : c.c[i] < m[i] ? -1 : 0; nMa++; } });
        var v = [], add2 = function (x) { if (x !== null) v.push(x); };
        add2(ok(r[i]) && ok(r[i - 1]) ? (r[i] < 30 && r[i] > r[i - 1] ? 1 : r[i] > 70 && r[i] < r[i - 1] ? -1 : 0) : null);
        add2(ok(k[i]) && ok(d[i]) ? (k[i] < 20 && d[i] < 20 && k[i] > d[i] ? 1 : k[i] > 80 && d[i] > 80 && k[i] < d[i] ? -1 : 0) : null);
        add2(ok(cc[i]) && ok(cc[i - 1]) ? (cc[i] < -100 && cc[i] > cc[i - 1] ? 1 : cc[i] > 100 && cc[i] < cc[i - 1] ? -1 : 0) : null);
        add2(ok(dm.adx[i]) && ok(dm.adx[i - 1]) ? (dm.adx[i] > 20 && dm.adx[i - 1] < dm.adx[i] ? (dm.pdi[i] > dm.mdi[i] ? 1 : -1) : 0) : null);
        add2(ok(ao[i]) && ok(ao[i - 1]) ? (ao[i] > 0 && ao[i] > ao[i - 1] ? 1 : ao[i] < 0 && ao[i] < ao[i - 1] ? -1 : 0) : null);
        add2(ok(mo[i]) && ok(mo[i - 1]) ? (mo[i] > mo[i - 1] ? 1 : mo[i] < mo[i - 1] ? -1 : 0) : null);
        add2(ok(mc[i]) && ok(sg[i]) ? (mc[i] > sg[i] ? 1 : mc[i] < sg[i] ? -1 : 0) : null);
        add2(ok(wr[i]) && ok(wr[i - 1]) ? (wr[i] < 20 && wr[i] > wr[i - 1] ? 1 : wr[i] > 80 && wr[i] < wr[i - 1] ? -1 : 0) : null);
        if (nMa) maR[i] = sMa / nMa;
        if (v.length) osR[i] = v.reduce(function (a, b) { return a + b; }, 0) / v.length;
        if (ok(maR[i]) && ok(osR[i])) all[i] = (maR[i] + osR[i]) / 2;
      }
      return [maR, osR, all];
    } },
    candles: { name: 'K線型態標記', cat: 'pattern', overlay: true, params: [], outputs: [{ n: '多方型態', t: 'dots' }, { n: '空方型態', t: 'dots' }, { n: '十字線', t: 'dots' }], calc: function (c) {
      // 吞噬、錘子/流星、晨星/暮星、十字線；只標位置，不寫名稱
      var bull = arr(c.n), bear = arr(c.n), doji = arr(c.n), ar = atr(c, 14);
      for (var i = 2; i < c.n; i++) {
        var o = c.o[i], cl = c.c[i], h = c.h[i], l = c.l[i], b = Math.abs(cl - o), r = h - l, po = c.o[i - 1], pc = c.c[i - 1], pb = Math.abs(pc - po);
        if (!(r > 0)) continue;
        var up = Math.min(o, cl) - l, top = h - Math.max(o, cl), big = ok(ar[i]) ? b > 0.6 * ar[i] : b > 0.5 * r;
        var dn = c.c[i - 2] > c.c[i - 1], upT = c.c[i - 2] < c.c[i - 1];
        if (b <= 0.1 * r) doji[i] = cl;
        if ((pc < po && cl > o && cl >= po && o <= pc && b > pb) || (up >= 2 * b && top <= 0.3 * b + 0.05 * r && dn && b > 0) ||
          (c.c[i - 2] < c.o[i - 2] && Math.abs(c.c[i - 1] - c.o[i - 1]) < 0.3 * Math.abs(c.c[i - 2] - c.o[i - 2]) && cl > o && cl > (c.o[i - 2] + c.c[i - 2]) / 2 && big)) bull[i] = l;
        else if ((pc > po && cl < o && cl <= po && o >= pc && b > pb) || (top >= 2 * b && up <= 0.3 * b + 0.05 * r && upT && b > 0) ||
          (c.c[i - 2] > c.o[i - 2] && Math.abs(c.c[i - 1] - c.o[i - 1]) < 0.3 * Math.abs(c.c[i - 2] - c.o[i - 2]) && cl < o && cl < (c.o[i - 2] + c.c[i - 2]) / 2 && big)) bear[i] = h;
      }
      return [bull, bear, doji];
    } },
    insidebar: { name: '內包／外包 K 線', cat: 'pattern', overlay: true, params: [], outputs: [{ n: '內包', t: 'dots' }, { n: '外包', t: 'dots' }], calc: function (c) {
      var a = arr(c.n), b = arr(c.n);
      for (var i = 1; i < c.n; i++) {
        if (c.h[i] < c.h[i - 1] && c.l[i] > c.l[i - 1]) a[i] = c.h[i];
        else if (c.h[i] > c.h[i - 1] && c.l[i] < c.l[i - 1]) b[i] = c.l[i];
      }
      return [a, b];
    } },

    /* ----- 波動 ----- */
    stderr: { name: '標準誤差 Standard Error', cat: 'volat', src: true, params: [LEN(21)], outputs: [{ n: '標準誤差' }], calc: function (c, p, s) {
      var n = len(p.len), out = arr(s.length);
      if (n < 3) return [out];
      for (var i = n - 1; i < s.length; i++) {
        var sx = 0, sy = 0, sxx = 0, sxy = 0, bad = false;
        for (var j = 0; j < n; j++) { var y = s[i - n + 1 + j]; if (!ok(y)) { bad = true; break; } sx += j; sy += y; sxx += j * j; sxy += j * y; }
        if (bad) continue;
        var b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n, e = 0;
        for (j = 0; j < n; j++) e += Math.pow(s[i - n + 1 + j] - (a + b * j), 2);
        out[i] = Math.sqrt(e / (n - 2));
      }
      return [out];
    } },
    chaikinvol: { name: '蔡金波動 Chaikin Volatility', cat: 'volat', params: [LEN(10), P('roc', '變動率週期', 10)], outputs: [{ n: 'CV' }], levels: [0], calc: function (c, p) {
      var e = ema(sub(c.h, c.l), p.len), n = len(p.roc); return [e.map(function (v, i) { return i >= n && e[i - n] ? 100 * (v - e[i - n]) / e[i - n] : NaN; })];
    } },
    adr: { name: '平均每日波幅 ADR', cat: 'volat', params: [LEN(14)], outputs: [{ n: 'ADR' }], calc: function (c, p) { return [sma(sub(c.h, c.l), p.len)]; } },

    /* ----- 成交量 ----- */
    netvol: { name: '淨成交量 Net Volume', cat: 'vol', params: [], outputs: [{ n: '淨量', t: 'hist' }], levels: [0], calc: function (c) {
      return [c.v.map(function (v, i) { return i ? (c.c[i] > c.c[i - 1] ? v : c.c[i] < c.c[i - 1] ? -v : 0) : NaN; })];
    } },
    nvi: { name: '負量指標 NVI', cat: 'vol', params: [P('ma', '均線', 255)], outputs: [{ n: 'NVI' }, { n: '均線' }], calc: function (c, p) {
      var o = arr(c.n), x = 1000; for (var i = 0; i < c.n; i++) { if (i && c.v[i] < c.v[i - 1] && c.c[i - 1]) x *= c.c[i] / c.c[i - 1]; o[i] = x; } return [o, ema(o, p.ma)];
    } },
    pvi: { name: '正量指標 PVI', cat: 'vol', params: [P('ma', '均線', 255)], outputs: [{ n: 'PVI' }, { n: '均線' }], calc: function (c, p) {
      var o = arr(c.n), x = 1000; for (var i = 0; i < c.n; i++) { if (i && c.v[i] > c.v[i - 1] && c.c[i - 1]) x *= c.c[i] / c.c[i - 1]; o[i] = x; } return [o, ema(o, p.ma)];
    } },
    vroc: { name: '成交量變動率 VROC', cat: 'vol', params: [LEN(14)], outputs: [{ n: 'VROC' }], levels: [0], calc: function (c, p) {
      var n = len(p.len); return [c.v.map(function (v, i) { return i >= n && c.v[i - n] ? 100 * (v - c.v[i - n]) / c.v[i - n] : NaN; })];
    } },
    wad: { name: '威廉累積派發 Williams A/D', cat: 'vol', params: [], outputs: [{ n: 'WAD' }], calc: function (c) {
      var o = arr(c.n), s = 0;
      for (var i = 1; i < c.n; i++) { var pc = c.c[i - 1], th = Math.max(c.h[i], pc), tl = Math.min(c.l[i], pc); s += c.c[i] > pc ? c.c[i] - tl : c.c[i] < pc ? c.c[i] - th : 0; o[i] = s; }
      return [o];
    } },
    bwmfi: { name: '市場促進指數 BW MFI', cat: 'vol', params: [], outputs: [{ n: 'MFI', t: 'hist' }], calc: function (c) {
      return [c.v.map(function (v, i) { return v ? (c.h[i] - c.l[i]) / v * 1e6 : NaN; })];
    } },
    klinger: { name: '克林格量能 Klinger', cat: 'vol', params: [P('fast', '快', 34), P('slow', '慢', 55), P('sig', '訊號', 13)], outputs: [{ n: 'KVO' }, { n: '訊號' }], levels: [0], calc: function (c, p) {
      var sv = c.v.map(function (v, i) { return i ? (c.hlc3[i] >= c.hlc3[i - 1] ? v : -v) : NaN; });
      var k = sub(ema(sv, p.fast), ema(sv, p.slow)); return [k, ema(k, p.sig)];
    } },
    vol24: { name: '24小時成交量', cat: 'vol', params: [], outputs: [{ n: '24h 量' }], calc: function (c, p, s, ctx) {
      var n = Math.max(1, Math.round(86400 / (ctx.tfSec || 3600))); return [sum(c.v, n)];
    } },
    relvol: { name: '同時段相對成交量', cat: 'vol', params: [P('days', '比較幾天', 10, 1, 60)], outputs: [{ n: '倍數', t: 'hist' }], levels: [1], calc: function (c, p, s, ctx) {
      // 跟過去幾天「同一個時段」的平均量比較（UTC），1 = 一樣多
      var tf = ctx.tfSec || 3600, out = arr(c.n), hist = {};
      if (tf >= 86400) { var m = sma(c.v, p.days); return [c.v.map(function (v, i) { return i && m[i - 1] ? v / m[i - 1] : NaN; })]; }
      for (var i = 0; i < c.n; i++) {
        var slot = Math.floor((c.t[i] % 86400) / tf), h = hist[slot] || (hist[slot] = []);
        if (h.length) { var a = 0; h.forEach(function (x) { a += x; }); a /= h.length; out[i] = a ? c.v[i] / a : NaN; }
        h.push(c.v[i]); if (h.length > p.days) h.shift();
      }
      return [out];
    } },
    updown: { name: '上漲／下跌量 Up/Down Volume', cat: 'vol', params: [], outputs: [{ n: '上漲量', t: 'hist' }, { n: '下跌量', t: 'hist' }], levels: [0], calc: function (c) {
      return [c.v.map(function (v, i) { return c.c[i] >= c.o[i] ? v : 0; }), c.v.map(function (v, i) { return c.c[i] < c.o[i] ? -v : 0; })];
    } },

    /* ----- 買賣量（ATAS 類）：幣安有真的主動買賣量，其他交易所用 K 線估算 ----- */
    delta: { name: 'Delta（主動買－主動賣）', cat: 'flow', params: [], outputs: [{ n: 'Delta', t: 'hist' }], levels: [0], calc: function (c) {
      var b = buyVol(c); return [c.v.map(function (v, i) { return 2 * b[i] - v; })];
    } },
    cumdelta: { name: '累積 Delta CVD', cat: 'flow', params: [P('per', '重置（0 不重置、1 日、2 週、3 月）', 0, 0, 3)], outputs: [{ n: 'CVD' }], calc: function (c, p) {
      var b = buyVol(c), o = arr(c.n), s = 0, k = null;
      for (var i = 0; i < c.n; i++) { if (p.per) { var kk = periodKey(c.t[i], p.per); if (kk !== k) { k = kk; s = 0; } } s += 2 * b[i] - c.v[i]; o[i] = s; }
      return [o];
    } },
    bsvol: { name: '主動買量／主動賣量', cat: 'flow', params: [], outputs: [{ n: '買量', t: 'hist' }, { n: '賣量', t: 'hist' }], calc: function (c) {
      var b = buyVol(c); return [b.slice(), c.v.map(function (v, i) { return -(v - b[i]); })];
    } },
    bsratio: { name: '買賣量比', cat: 'flow', params: [LEN(1)], outputs: [{ n: '買/賣' }], levels: [1], calc: function (c, p) {
      var b = buyVol(c), sb = sum(b, p.len), sv = sum(c.v, p.len); return [sb.map(function (v, i) { var sl = sv[i] - v; return sl > 0 ? v / sl : NaN; })];
    } },
    deltapct: { name: 'Delta百分比', cat: 'flow', params: [], outputs: [{ n: 'Delta %', t: 'hist' }], levels: [0], calc: function (c) {
      var b = buyVol(c); return [c.v.map(function (v, i) { return v ? 100 * (2 * b[i] - v) / v : NaN; })];
    } }
  };
  // 只在少數 K 線上有值的標記點：畫大一點
  ['fractals', 'pivothl', 'candles', 'insidebar', 'macross'].forEach(function (k) { MORE[k].outputs.forEach(function (o) { if (o.t === 'dots') o.sparse = true; }); });
  Object.keys(MORE).forEach(function (k) { DEFS[k] = MORE[k]; });

  var CATS = [
    ['ma', '均線'], ['band', '通道'], ['trend', '趨勢'], ['level', '價位（樞紐、費波那契）'], ['osc', '震盪'], ['cycle', '週期（艾勒斯）'], ['vol', '成交量'], ['flow', '買賣量／Delta'], ['volat', '波動'], ['pattern', 'K 線型態'], ['tw', '台灣常用'], ['custom', '自訂']
  ];

  /* ---------- 一組指標一起算（指標可以疊在前面的指標上） ---------- */
  // list: [{id, type, params, src, overlay?}]；回傳 { id: {outputs:[arrays], plots:[{name,type,shift}], levels, overlay, pane:rootId, error} }
  function runAll(candles, list, ctx) {
    var c = prep(candles), res = {};
    list.forEach(function (st) {
      var def = DEFS[st.type];
      if (!def) return;
      var r = { outputs: [], plots: [], levels: def.levels || [], overlay: !!def.overlay, error: null, srcOf: null };
      try {
        var p = paramsOf(st);
        var s = null;
        if (st.src && /^st:/.test(st.src)) {
          var parts = st.src.split(':'), ref = res[parts[1]], k = +parts[2] || 0;
          if (ref && ref.outputs[k]) {
            s = shiftArr(ref.outputs[k], ref.plots[k] ? ref.plots[k].shift : 0);
            r.srcOf = parts[1];
            // 疊在別的指標上：跟著那個指標畫在同一個地方
            if (def.overlay || def.src) r.overlay = ref.overlay;
            r.pane = ref.overlay ? null : (ref.pane || parts[1]);
          } else s = baseSource(c, def.srcDef || 'close');
        } else s = baseSource(c, st.src || def.srcDef || 'close');
        if (st.type === 'formula') {
          var fr = Formula.run(String(st.expr || ''), c, ctx);
          r.outputs = fr.plots.map(function (pl) { return pl.values; });
          r.plots = fr.plots.map(function (pl) { return { name: pl.name, type: 'line', shift: 0 }; });
          r.levels = fr.hlines;
          r.overlay = !!st.overlay;
          // 勾了「畫在 K 線上」但數值跟價格差太多（例如動能、震盪類），會把 K 線壓扁，改畫在下方窗格
          if (r.overlay && r.outputs.length && c.c.length) {
            var lc = c.c[c.c.length - 1], far = true;
            r.outputs.forEach(function (a) {
              for (var i = a.length - 1; i >= 0 && i >= a.length - 50; i--) {
                if (isFinite(a[i])) { var ratio = a[i] / lc; if (ratio > 0.5 && ratio < 2) far = false; break; }
              }
            });
            if (far) { r.overlay = false; r.note = '數值跟價格差很多，改畫在下方窗格'; }
          }
        } else {
          r.outputs = def.calc(c, p, s, ctx || {});
          r.plots = def.outputs.map(function (o) {
            var sh = o.shift || 0;
            if (o.shiftP) sh = o.shiftSign * Math.max(0, (p[o.shiftP] || 0) - (o.minus1 ? 1 : 0));
            return { name: o.n, type: o.t || 'line', shift: sh, sparse: !!o.sparse };
          });
        }
        if (!def.overlay && st.type !== 'formula' && !r.srcOf) r.overlay = false;
      } catch (e) {
        r.error = e && e.message ? e.message : String(e);
        r.outputs = []; r.plots = [];
      }
      if (!r.overlay && !r.pane) r.pane = st.id;
      res[st.id] = r;
    });
    return res;
  }
  function shiftArr(a, sh) { return sh ? shift(a, sh) : a; }
  function paramsOf(st) {
    var def = DEFS[st.type], p = {};
    (def.params || []).forEach(function (d) {
      var v = st.params && st.params[d.k] !== undefined ? +st.params[d.k] : d.def;
      if (!isFinite(v)) v = d.def;
      p[d.k] = Math.max(d.min, Math.min(d.max, v));
    });
    return p;
  }
  function label(st) {
    var def = DEFS[st.type];
    if (!def) return '?';
    if (st.type === 'formula') return st.name || '自訂公式';
    var short = def.name.replace(/^[^A-Za-z%]*\s?/, '') || def.name;
    if (/[一-鿿]/.test(short) || !/[A-Za-z]/.test(def.name)) short = def.name.split(/[ （(]/)[0];
    var p = paramsOf(st), vals = (def.params || []).map(function (d) { return p[d.k]; });
    var src = st.src && st.src !== (def.srcDef || 'close') ? (/^st:/.test(st.src) ? '' : '·' + (SOURCES[st.src] || st.src)) : '';
    return short + (vals.length ? '(' + vals.join(',') + ')' : '') + src;
  }

  /* ======================================================================
   * 自訂公式：自己寫的小型解析器，只認得下面列出的東西，不會執行任何其他程式碼。
   * ====================================================================== */
  var SERIES_NAMES = { open: 'o', high: 'h', low: 'l', close: 'c', volume: 'v', hl2: 'hl2', hlc3: 'hlc3', ohlc4: 'ohlc4' };
  var CONSTS = { pi: Math.PI, e: Math.E, na: NaN, true: 1, false: 0 };
  var LIMITS = { chars: 3000, tokens: 1500, stmts: 40, plots: 6, depth: 60, calls: 300 };

  function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function FErr(msg, line) { var e = new Error((line ? '第 ' + line + ' 行：' : '') + msg); e.formula = true; return e; }

  function tokenize(src) {
    if (src.length > LIMITS.chars) throw FErr('公式太長（最多 ' + LIMITS.chars + ' 個字）');
    var out = [], i = 0, line = 1;
    while (i < src.length) {
      var ch = src[i];
      if (ch === '\n' || ch === ';' || ch === '；') { out.push({ t: 'sep', line: line }); if (ch === '\n') line++; i++; continue; }
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '　') { i++; continue; }
      if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (/[0-9.]/.test(ch)) {
        var m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
        if (!m) throw FErr('看不懂數字', line);
        out.push({ t: 'num', v: parseFloat(m[0]), line: line }); i += m[0].length; continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        var id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))[0];
        var low = id.toLowerCase();
        if (low === 'and') out.push({ t: 'op', v: '&&', line: line });
        else if (low === 'or') out.push({ t: 'op', v: '||', line: line });
        else if (low === 'not') out.push({ t: 'op', v: '!', line: line });
        else out.push({ t: 'id', v: low, line: line });
        i += id.length; continue;
      }
      if (ch === '"' || ch === "'" || ch === '「' || ch === '“') {
        var close = ch === '「' ? '」' : ch === '“' ? '”' : ch, j = src.indexOf(close, i + 1);
        if (j < 0) throw FErr('引號沒有結束', line);
        out.push({ t: 'str', v: src.slice(i + 1, j).slice(0, 30), line: line }); i = j + 1; continue;
      }
      var two = src.substr(i, 2);
      if (['==', '!=', '<=', '>=', '&&', '||', ':='].indexOf(two) >= 0) { out.push({ t: 'op', v: two === ':=' ? '=' : two, line: line }); i += 2; continue; }
      var map = { '（': '(', '）': ')', '，': ',', '＋': '+', '－': '-', '＊': '*', '／': '/', '＝': '=', '＞': '>', '＜': '<' };
      if (map[ch]) ch = map[ch];
      if ('+-*/%^()[],?:<>=!'.indexOf(ch) >= 0) { out.push({ t: 'op', v: ch, line: line }); i++; continue; }
      throw FErr('看不懂「' + ch + '」', line);
    }
    if (out.length > LIMITS.tokens) throw FErr('公式太長');
    out.push({ t: 'end', line: line });
    return out;
  }

  function parse(src) {
    var tk = tokenize(src), pos = 0, depth = 0, calls = 0;
    function peek() { return tk[pos]; }
    function next() { return tk[pos++]; }
    function isOp(v) { var t = tk[pos]; return t.t === 'op' && t.v === v; }
    function expect(v) { var t = next(); if (t.t !== 'op' || t.v !== v) throw FErr('這裡應該是「' + v + '」', t.line); }
    function enter() { if (++depth > LIMITS.depth) throw FErr('括號或運算太多層', peek().line); }
    function leave() { depth--; }
    function expr() { enter(); var r = ternary(); leave(); return r; }
    function ternary() {
      var c = orE();
      if (isOp('?')) { next(); var a = expr(); expect(':'); var b = expr(); return { k: 'tern', c: c, a: a, b: b }; }
      return c;
    }
    function bin(nextFn, ops) {
      return function () {
        var l = nextFn();
        while (tk[pos].t === 'op' && ops.indexOf(tk[pos].v) >= 0) { var op = next().v; l = { k: 'bin', op: op, l: l, r: nextFn() }; }
        return l;
      };
    }
    function notE() { if (isOp('!')) { next(); enter(); var r = { k: 'not', x: notE() }; leave(); return r; } return cmp(); }
    var addE, mulE;
    function cmp() {
      var l = addE();
      if (tk[pos].t === 'op' && ['==', '!=', '<', '>', '<=', '>='].indexOf(tk[pos].v) >= 0) { var op = next().v; return { k: 'bin', op: op, l: l, r: addE() }; }
      return l;
    }
    function unary() {
      if (isOp('-')) { next(); enter(); var r = { k: 'neg', x: unary() }; leave(); return r; }
      if (isOp('+')) { next(); return unary(); }
      return pow();
    }
    function pow() {
      var b = postfix();
      if (isOp('^')) { next(); enter(); var r = { k: 'bin', op: '^', l: b, r: unary() }; leave(); return r; }
      return b;
    }
    function postfix() {
      var e = primary();
      while (isOp('[')) { next(); var n = expr(); expect(']'); e = { k: 'hist', x: e, n: n }; }
      return e;
    }
    function primary() {
      var t = next();
      if (t.t === 'num') return { k: 'num', v: t.v };
      if (t.t === 'str') return { k: 'str', v: t.v };
      if (t.t === 'op' && t.v === '(') { var e = expr(); expect(')'); return e; }
      if (t.t === 'id') {
        if (isOp('(')) {
          if (++calls > LIMITS.calls) throw FErr('函式用太多次', t.line);
          next();
          var args = [];
          if (!isOp(')')) { do { args.push(expr()); } while (isOp(',') && next()); }
          expect(')');
          if (!own(FUNCS, t.v) && t.v !== 'plot' && t.v !== 'hline') throw FErr('沒有「' + t.v + '」這個函式', t.line);
          return { k: 'call', f: t.v, args: args, line: t.line };
        }
        return { k: 'id', v: t.v, line: t.line };
      }
      if (t.t === 'end' || t.t === 'sep') throw FErr('式子還沒寫完', t.line);
      throw FErr('這裡不應該出現「' + t.v + '」', t.line);
    }
    var orE = bin(function () { return andE(); }, ['||']);
    var andE = bin(notE, ['&&']);
    mulE = bin(unary, ['*', '/', '%']);
    addE = bin(mulE, ['+', '-']);

    var stmts = [];
    while (peek().t !== 'end') {
      if (peek().t === 'sep') { next(); continue; }
      if (stmts.length >= LIMITS.stmts) throw FErr('最多 ' + LIMITS.stmts + ' 行');
      var line = peek().line, st;
      if (peek().t === 'id' && tk[pos + 1].t === 'op' && tk[pos + 1].v === '=') {
        var name = next().v; next();
        if (own(SERIES_NAMES, name) || own(CONSTS, name) || own(FUNCS, name) || /^__|^(constructor|prototype)$/.test(name) || name === 'bar_index' || name === 'time' || name === 'plot' || name === 'hline')
          throw FErr('「' + name + '」是內建名稱，請換一個變數名稱', line);
        st = { k: 'set', name: name, x: expr(), line: line };
      } else st = { k: 'expr', x: expr(), line: line };
      var t = peek();
      if (t.t !== 'sep' && t.t !== 'end') throw FErr('這裡不應該出現「' + (t.v === undefined ? '' : t.v) + '」', t.line);
      stmts.push(st);
    }
    if (!stmts.length) throw FErr('公式是空的');
    return stmts;
  }

  /* 向量運算：每個值不是數字就是陣列（每根 K 線一個值） */
  function isArr(x) { return Array.isArray(x); }
  function toArr(x, n) { return isArr(x) ? x : arr(n, x); }
  function map2(a, b, n, fn) {
    if (!isArr(a) && !isArr(b)) return fn(a, b);
    var A = toArr(a, n), B = toArr(b, n), out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = fn(A[i], B[i]);
    return out;
  }
  function map1(a, fn) { return isArr(a) ? a.map(fn) : fn(a); }
  function bool(v) { return v === v && v !== 0; }
  function num(x, what) {
    if (isArr(x)) { var last = NaN; for (var i = x.length - 1; i >= 0; i--) if (ok(x[i])) { last = x[i]; break; } x = last; }
    if (typeof x !== 'number' || !ok(x)) throw FErr((what || '參數') + '要是數字');
    return x;
  }
  function needLen(x, fname) {
    if (isArr(x)) throw FErr(fname + ' 的週期要寫固定數字，例如 ' + fname + '(close, 20)');
    var n = Math.round(x);
    if (!(n >= 1 && n <= 1000)) throw FErr(fname + ' 的週期要在 1 到 1000 之間');
    return n;
  }
  function S(x, n) { return toArr(x, n); }

  var FUNCS = {
    sma: function (a, n, c) { return sma(S(a[0], c.n), needLen(a[1], 'sma')); },
    ema: function (a, n, c) { return ema(S(a[0], c.n), needLen(a[1], 'ema')); },
    wma: function (a, n, c) { return wma(S(a[0], c.n), needLen(a[1], 'wma')); },
    rma: function (a, n, c) { return rma(S(a[0], c.n), needLen(a[1], 'rma')); },
    hma: function (a, n, c) { return hma(S(a[0], c.n), needLen(a[1], 'hma')); },
    vwma: function (a, n, c) { return vwma(S(a[0], c.n), c.v, needLen(a[1], 'vwma')); },
    linreg: function (a, n, c) { return linreg(S(a[0], c.n), needLen(a[1], 'linreg'), a[2] === undefined ? 0 : num(a[2])); },
    stdev: function (a, n, c) { return stdev(S(a[0], c.n), needLen(a[1], 'stdev')); },
    highest: function (a, n, c) { return a.length === 1 ? highest(c.h, needLen(a[0], 'highest')) : highest(S(a[0], c.n), needLen(a[1], 'highest')); },
    lowest: function (a, n, c) { return a.length === 1 ? lowest(c.l, needLen(a[0], 'lowest')) : lowest(S(a[0], c.n), needLen(a[1], 'lowest')); },
    sum: function (a, n, c) { return sum(S(a[0], c.n), needLen(a[1], 'sum')); },
    change: function (a, n, c) { return change(S(a[0], c.n), a[1] === undefined ? 1 : needLen(a[1], 'change')); },
    mom: function (a, n, c) { return change(S(a[0], c.n), needLen(a[1], 'mom')); },
    roc: function (a, n, c) { var x = S(a[0], c.n), k = needLen(a[1], 'roc'); return x.map(function (v, i) { return i >= k && x[i - k] ? 100 * (v - x[i - k]) / x[i - k] : NaN; }); },
    rsi: function (a, n, c) { return rsi(S(a[0], c.n), needLen(a[1], 'rsi')); },
    atr: function (a, n, c) { return atr(c, needLen(a[0], 'atr')); },
    tr: function (a, n, c) { return trueRange(c); },
    cum: function (a, n, c) { return cum(S(a[0], c.n)); },
    abs: function (a) { return map1(a[0], Math.abs); },
    sqrt: function (a) { return map1(a[0], Math.sqrt); },
    log: function (a) { return map1(a[0], Math.log); },
    log10: function (a) { return map1(a[0], Math.log10); },
    exp: function (a) { return map1(a[0], Math.exp); },
    round: function (a) { return map1(a[0], Math.round); },
    floor: function (a) { return map1(a[0], Math.floor); },
    ceil: function (a) { return map1(a[0], Math.ceil); },
    sign: function (a) { return map1(a[0], Math.sign); },
    pow: function (a, n) { return map2(a[0], a[1], n, Math.pow); },
    max: function (a, n) { var r = a[0]; for (var i = 1; i < a.length; i++) r = map2(r, a[i], n, function (x, y) { return x !== x || y !== y ? NaN : Math.max(x, y); }); return r; },
    min: function (a, n) { var r = a[0]; for (var i = 1; i < a.length; i++) r = map2(r, a[i], n, function (x, y) { return x !== x || y !== y ? NaN : Math.min(x, y); }); return r; },
    avg: function (a, n) { var r = a[0]; for (var i = 1; i < a.length; i++) r = map2(r, a[i], n, function (x, y) { return x + y; }); return map1(r, function (v) { return v / a.length; }); },
    nz: function (a, n) { var d = a[1] === undefined ? 0 : a[1]; return map2(a[0], d, n, function (x, y) { return x === x ? x : y; }); },
    na: function (a) { return map1(a[0], function (x) { return x === x ? 0 : 1; }); },
    iff: function (a, n) { return tern(a[0], a[1], a[2], n); },
    cross: function (a, n) { return crossF(a[0], a[1], n, 0); },
    crossover: function (a, n) { return crossF(a[0], a[1], n, 1); },
    crossunder: function (a, n) { return crossF(a[0], a[1], n, -1); },
    barssince: function (a, n) { var x = toArr(a[0], n), out = arr(n), last = -1; for (var i = 0; i < n; i++) { if (bool(x[i])) last = i; out[i] = last < 0 ? NaN : i - last; } return out; }
  };
  var FUNC_ARGS = { sma: 2, ema: 2, wma: 2, rma: 2, hma: 2, vwma: 2, linreg: [2, 3], stdev: 2, highest: [1, 2], lowest: [1, 2], sum: 2, change: [1, 2], mom: 2, roc: 2, rsi: 2, atr: 1, tr: 0, cum: 1,
    abs: 1, sqrt: 1, log: 1, log10: 1, exp: 1, round: 1, floor: 1, ceil: 1, sign: 1, pow: 2, max: [2, 10], min: [2, 10], avg: [2, 10], nz: [1, 2], na: 1, iff: 3, cross: 2, crossover: 2, crossunder: 2, barssince: 1, plot: [1, 2], hline: [1, 2] };
  function crossF(a, b, n, dir) {
    var A = toArr(a, n), B = toArr(b, n), out = arr(n, 0);
    for (var i = 1; i < n; i++) {
      var p = A[i - 1] - B[i - 1], q = A[i] - B[i];
      if (!ok(p) || !ok(q)) { out[i] = NaN; continue; }
      var up = p <= 0 && q > 0, dn = p >= 0 && q < 0;
      out[i] = (dir === 1 ? up : dir === -1 ? dn : up || dn) ? 1 : 0;
    }
    return out;
  }
  function tern(c, a, b, n) {
    if (!isArr(c) && !isArr(a) && !isArr(b)) return c !== c ? NaN : bool(c) ? a : b;
    var C = toArr(c, n), A = toArr(a, n), B = toArr(b, n), out = new Array(n);
    for (var i = 0; i < n; i++) out[i] = C[i] !== C[i] ? NaN : bool(C[i]) ? A[i] : B[i];
    return out;
  }
  var BIN = {
    '+': function (x, y) { return x + y; }, '-': function (x, y) { return x - y; }, '*': function (x, y) { return x * y; },
    '/': function (x, y) { return y ? x / y : NaN; }, '%': function (x, y) { return y ? x % y : NaN; }, '^': Math.pow,
    '==': function (x, y) { return x !== x || y !== y ? NaN : x === y ? 1 : 0; }, '!=': function (x, y) { return x !== x || y !== y ? NaN : x !== y ? 1 : 0; },
    '<': function (x, y) { return x !== x || y !== y ? NaN : x < y ? 1 : 0; }, '>': function (x, y) { return x !== x || y !== y ? NaN : x > y ? 1 : 0; },
    '<=': function (x, y) { return x !== x || y !== y ? NaN : x <= y ? 1 : 0; }, '>=': function (x, y) { return x !== x || y !== y ? NaN : x >= y ? 1 : 0; },
    '&&': function (x, y) { return bool(x) && bool(y) ? 1 : 0; }, '||': function (x, y) { return bool(x) || bool(y) ? 1 : 0; }
  };

  function run(src, c, ctx) {
    var stmts = parse(src), vars = Object.create(null), plots = [], hlines = [], n = c.n;
    var colorIdx = 0;
    function ev(node, line) {
      switch (node.k) {
        case 'num': return node.v;
        case 'str': throw FErr('文字只能用在 plot 的名稱', line);
        case 'id':
          if (own(SERIES_NAMES, node.v)) return c[SERIES_NAMES[node.v]];
          if (node.v === 'bar_index') { var bi = new Array(n); for (var i = 0; i < n; i++) bi[i] = i; return bi; }
          if (node.v === 'time') return c.t.slice();
          if (own(CONSTS, node.v)) return CONSTS[node.v];
          if (node.v in vars) return vars[node.v];
          throw FErr('不認得「' + node.v + '」', line);
        case 'neg': return map1(ev(node.x, line), function (v) { return -v; });
        case 'not': return map1(ev(node.x, line), function (v) { return v !== v ? NaN : bool(v) ? 0 : 1; });
        case 'bin': return map2(ev(node.l, line), ev(node.r, line), n, BIN[node.op]);
        case 'tern': return tern(ev(node.c, line), ev(node.a, line), ev(node.b, line), n);
        case 'hist':
          var k = ev(node.n, line);
          if (isArr(k)) throw FErr('[ ] 裡面要寫固定數字，例如 close[1]', line);
          k = Math.round(k);
          if (!(k >= 0 && k <= 1000)) throw FErr('[ ] 裡的數字要在 0 到 1000 之間', line);
          var x = ev(node.x, line);
          return isArr(x) ? shift(x, k) : x;
        case 'call':
          var spec = FUNC_ARGS[node.f], na = node.args.length;
          var lo = isArr(spec) ? spec[0] : spec, hi = isArr(spec) ? spec[1] : spec;
          if (na < lo || na > hi) throw FErr(node.f + ' 需要 ' + (lo === hi ? lo : lo + '～' + hi) + ' 個參數', line);
          if (node.f === 'plot' || node.f === 'hline') throw FErr(node.f + ' 要單獨寫一行', line);
          var args = node.args.map(function (a) { return ev(a, line); });
          return FUNCS[node.f](args, n, c, ctx);
      }
      throw FErr('看不懂這個式子', line);
    }
    stmts.forEach(function (st) {
      try {
        if (st.k === 'set') { vars[st.name] = ev(st.x, st.line); return; }
        var x = st.x;
        if (x.k === 'call' && x.f === 'hline') {
          if (x.args.length < 1 || x.args.length > 2) throw FErr('hline 需要 1～2 個參數', st.line);
          var hv = ev(x.args[0], st.line);
          hlines.push(num(hv, 'hline 的值'));
          return;
        }
        var name = null, val;
        if (x.k === 'call' && x.f === 'plot') {
          if (x.args.length < 1 || x.args.length > 2) throw FErr('plot 需要 1～2 個參數', st.line);
          val = ev(x.args[0], st.line);
          if (x.args[1]) { if (x.args[1].k !== 'str') throw FErr('plot 的第二個參數是名稱，要加引號，例如 plot(close, "收盤")', st.line); name = x.args[1].v; }
        } else val = ev(x, st.line);
        if (plots.length >= LIMITS.plots) throw FErr('最多畫 ' + LIMITS.plots + ' 條線', st.line);
        plots.push({ name: name || ('線' + (++colorIdx)), values: toArr(val, n).map(function (v) { return ok(v) ? v : NaN; }) });
      } catch (e) {
        if (e.formula && !/^第 /.test(e.message)) throw FErr(e.message, st.line);
        throw e;
      }
    });
    if (!plots.length) throw FErr('沒有要畫的線。最後一行寫一個式子（沒有等號），或用 plot(式子)');
    return { plots: plots, hlines: hlines };
  }
  function check(src) {
    try {
      var fake = prep([{ time: 0, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }, { time: 60, open: 1.5, high: 2.5, low: 1, close: 2, volume: 12 }]);
      run(src, fake, { tfSec: 60 });
      return null;
    } catch (e) { return e.message; }
  }
  var Formula = { parse: parse, run: run, check: check, FUNCS: Object.keys(FUNCS) };

  var api = {
    DEFS: DEFS, CATS: CATS, SOURCES: SOURCES, runAll: runAll, label: label, paramsOf: paramsOf, prep: prep,
    count: Object.keys(DEFS).filter(function (k) { return k !== 'formula'; }).length,
    fn: { sma: sma, ema: ema, rma: rma, wma: wma, hma: hma, stdev: stdev, highest: highest, lowest: lowest, rsi: rsi, atr: atr, linreg: linreg, change: change, sum: sum, trueRange: trueRange },
    Formula: Formula
  };
  root.Studies = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
