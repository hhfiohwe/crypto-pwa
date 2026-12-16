/* 3.0 指標庫：60 多種技術指標，加上「自訂公式」指標。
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
    var c = { t: [], o: [], h: [], l: [], c: [], v: [], hl2: [], hlc3: [], ohlc4: [], n: candles.length };
    candles.forEach(function (k) {
      c.t.push(k.time); c.o.push(k.open); c.h.push(k.high); c.l.push(k.low); c.c.push(k.close); c.v.push(k.volume || 0);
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
    vwap: { name: '成交量加權平均價 VWAP', cat: 'band', overlay: true, params: [P('mult', '通道倍數（0 = 不畫）', 0, 0, 5, 0.5)], outputs: [{ n: 'VWAP' }, { n: '上', sparse: true }, { n: '下', sparse: true }], calc: function (c, p) {
      // 每天（UTC 0 點，與 TradingView 加密貨幣相同）重新起算
      var out = arr(c.n), up = arr(c.n), dn = arr(c.n), day = null, pv = 0, vv = 0, pv2 = 0;
      for (var i = 0; i < c.n; i++) {
        var d = Math.floor(c.t[i] / 86400);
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

  var CATS = [
    ['ma', '均線'], ['band', '通道'], ['trend', '趨勢'], ['osc', '震盪'], ['vol', '成交量'], ['volat', '波動'], ['tw', '台灣常用'], ['custom', '自訂']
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
