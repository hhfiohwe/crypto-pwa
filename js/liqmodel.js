/* 清算模型與數據計算（3.2，3.3 改進）：只做計算，不連網，方便測試。
 *
 * 清算地圖／清算熱圖是「估算」，不是交易所公布的資料。做法：
 * 1. 每根 K 線看未平倉量（OI）的變化。增加的部分當作「新開的倉位」，開倉價用這根 K 線的 (高+低+收)/3。
 * 2. 新倉位分成多單、空單：優先用「這根 K 線」的主動買入比例（主動買多＝追多的人多），
 *    拿不到才用多空帳戶比，再拿不到就各半。
 * 3. 再依槓桿分佈算出各自的強平價：
 *    多單強平價 ≈ 開倉價 × (1 − 1/槓桿 + 維持保證金率)，空單強平價 ≈ 開倉價 × (1 + 1/槓桿 − 維持保證金率)。
 * 4. 之後只要價格碰到某個強平價，那一格就當作已經清算掉（歸零）。
 * 5. OI 減少時，先扣掉這根 K 線已經被清算掉的部分，剩下的才是「主動平倉」；
 *    依這根 K 線的價格走向（跌＝多單在平，漲＝空單在平）和主動賣出比例，決定多單、空單各平掉多少。
 * 6. 槓桿分佈可以用固定的三種，或「自動校正」：拿本機收集的真實爆倉單，找出最吻合的槓桿比例。
 * 7. 三家交易所各自算，最後依你勾選的交易所加總，就是「聚合」。
 * 模型從資料的第一根 K 線開始累積；畫面前面多抓的一段（暖機）只用來累積，不畫出來。
 */
(function (root) {
  'use strict';

  var EX = ['binance', 'okx', 'bybit'];

  // 槓桿分佈（權重加總為 1）
  var MODELS = {
    auto: { name: '自動校正（用真實爆倉）', tiers: [{ lev: 10, w: 0.3 }, { lev: 25, w: 0.3 }, { lev: 50, w: 0.25 }, { lev: 100, w: 0.15 }] },
    low:  { name: '保守（低槓桿多）', tiers: [{ lev: 5, w: 0.2 }, { lev: 10, w: 0.35 }, { lev: 20, w: 0.25 }, { lev: 50, w: 0.15 }, { lev: 100, w: 0.05 }] },
    std:  { name: '標準', tiers: [{ lev: 10, w: 0.3 }, { lev: 25, w: 0.3 }, { lev: 50, w: 0.25 }, { lev: 100, w: 0.15 }] },
    high: { name: '高槓桿', tiers: [{ lev: 25, w: 0.25 }, { lev: 50, w: 0.35 }, { lev: 75, w: 0.2 }, { lev: 100, w: 0.2 }] }
  };
  // 自動校正時可以選的槓桿
  var GRID = [5, 10, 20, 25, 50, 75, 100];
  var MM = 0.005; // 維持保證金率（大約值）

  /* 把一串 {t, v} 依時間對齊到 K 線（取這根 K 線收盤前最後一筆），沒有就給 null */
  function alignStep(rows, times, tfSec) {
    var out = new Array(times.length);
    if (!rows || !rows.length) { for (var z = 0; z < times.length; z++) out[z] = null; return out; }
    var arr = rows.slice().sort(function (a, b) { return a.t - b.t; });
    var p = -1;
    for (var i = 0; i < times.length; i++) {
      var end = times[i] + tfSec;
      while (p + 1 < arr.length && arr[p + 1].t <= end) p++;
      // 太舊的資料（超過 3 根 K 線）不拿來用
      out[i] = p >= 0 && arr[p].t > times[i] - tfSec * 3 ? arr[p].v : null;
    }
    return out;
  }

  /* 把 {t, buy, sell} 對齊到 K 線，回傳每根 K 線的主動買入比例（0~1）或 null。
   * 資料的時間是那一段的開始（幣安、OKX 都是），所以用同一根 K 線的開始時間比對。 */
  function alignTaker(rows, times, tfSec) {
    var out = new Array(times.length), m = {};
    for (var i = 0; i < times.length; i++) out[i] = null;
    if (!rows || !rows.length) return out;
    rows.forEach(function (r) {
      var tot = r.buy + r.sell;
      if (!(tot > 0)) return;
      var k = Math.floor(r.t / tfSec) * tfSec;
      var o = m[k] || (m[k] = { b: 0, s: 0 });
      o.b += r.buy; o.s += r.sell;
    });
    for (var j = 0; j < times.length; j++) {
      var x = m[Math.floor(times[j] / tfSec) * tfSec];
      if (x && x.b + x.s > 0) out[j] = x.b / (x.b + x.s);
    }
    return out;
  }

  /* K 線自己帶的主動買入量（幣安合約 K 線有） */
  function takerFromCandles(candles) {
    return candles.map(function (k) { return k.tb >= 0 && k.volume > 0 ? Math.min(1, Math.max(0, k.tb / k.volume)) : null; });
  }

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }

  /* 新開倉位裡多單的比例：主動買入比例為主，多空帳戶比為輔 */
  function openLongFrac(tk, ls) {
    var t = tk != null && tk > 0 && tk < 1 ? tk : null;
    var l = ls != null && ls > 0 && ls < 1 ? ls : null;
    if (t != null && l != null) return clamp(0.75 * t + 0.25 * l, 0.05, 0.95);
    if (t != null) return clamp(t, 0.05, 0.95);
    if (l != null) return clamp(l, 0.05, 0.95);
    return 0.5;
  }

  /* 平倉裡多單的比例：價格跌＝多單在平（停損、止盈都是賣），漲＝空單在平；有主動賣出比例就一起參考 */
  function closeLongFrac(k, tk) {
    var r = k.open > 0 ? (k.close - k.open) / k.open : 0;
    var byDir = 0.5 - 0.35 * Math.tanh(r / 0.004);
    if (tk != null && tk > 0 && tk < 1) return clamp(0.5 * byDir + 0.5 * (1 - tk), 0.1, 0.9);
    return clamp(byDir, 0.1, 0.9);
  }

  /* 跑模型
   * opts.candles: [{time, open, high, low, close, volume, tb?}]（由舊到新，時間間隔固定）
   * opts.oi: { binance: [每根 K 線的 OI（幣）或 null], okx: [...], bybit: [...] }
   * opts.taker: { binance: [每根 K 線的主動買入比例 0~1 或 null], ... }（某家沒有就用 opts.takerAll）
   * opts.takerAll: [每根 K 線的主動買入比例]（全市場參考，例如幣安的）
   * opts.longFrac: { binance: [每根 K 線的多單帳戶比例 0~1 或 null], ... }
   * opts.model: 'auto' | 'low' | 'std' | 'high'，或直接給 opts.tiers
   * opts.bins: 價格格數（預設 240）
   * opts.warm: 前面幾根只用來累積，不記錄熱圖（預設 0）
   * opts.noHeat: 不記錄熱圖（校正時用，比較快）
   * opts.record: true 時記錄每根 K 線被清算掉的金額 wipedL / wipedS（每家一條）
   * 回傳：{ lo, step, bins, n, tiers, heat: {ex: Float32Array(n*bins)}, long: {ex: [Float64Array(bins) 每個槓桿一條]}, short: {...}, opened: {ex}, price, times, used }
   */
  function run(opts) {
    var c = opts.candles || [];
    var n = c.length;
    var tiers = opts.tiers || (MODELS[opts.model] || MODELS.std).tiers;
    var bins = opts.bins || 240;
    var warm = clamp(opts.warm || 0, 0, Math.max(0, n - 2));
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < n; i++) { if (c[i].low < lo) lo = c[i].low; if (c[i].high > hi) hi = c[i].high; }
    if (!n || !(lo > 0) || !(hi > 0)) return null;
    var price = c[n - 1].close;
    // 範圍：K 線最低到最高，再往外留一些（低槓桿的強平價離得比較遠）
    var pad = opts.pad === undefined ? 0.18 : opts.pad;
    lo = Math.min(lo, price) * (1 - pad);
    hi = Math.max(hi, price) * (1 + pad);
    var step = (hi - lo) / bins;
    var nOut = n - warm;
    var res = { lo: lo, hi: hi, step: step, bins: bins, n: nOut, warm: warm, tiers: tiers, heat: {}, long: {}, short: {}, opened: {}, price: price,
      times: c.slice(warm).map(function (k) { return k.time; }), used: [], wipedL: {}, wipedS: {}, takerUsed: {} };

    function bin(p) { return Math.floor((p - lo) / step); }

    EX.forEach(function (ex) {
      var oi = opts.oi && opts.oi[ex];
      if (!oi || !oi.some(function (v) { return v > 0; })) return;
      res.used.push(ex);
      var lf = opts.longFrac && opts.longFrac[ex];
      var tkOwn = opts.taker && opts.taker[ex];
      var tkAll = opts.takerAll;
      var nT = tiers.length;
      var L = tiers.map(function () { return new Float64Array(bins); });
      var Sh = tiers.map(function () { return new Float64Array(bins); });
      var heat = opts.noHeat ? null : new Float32Array(nOut * bins);
      var wL = opts.record ? new Float64Array(n) : null, wS = opts.record ? new Float64Array(n) : null;
      var prev = null, opened = 0, nTk = 0, nOpen = 0;
      for (var i = 0; i < n; i++) {
        var k = c[i];
        // 1) 這根 K 線碰到的強平價 → 清算掉（記下清算了多少）
        var bl = Math.max(0, bin(k.low)), bh = Math.min(bins - 1, bin(k.high));
        var gone = 0, goneL = 0, goneS = 0;
        for (var t = 0; t < nT; t++) {
          var la = L[t], sa = Sh[t], j;
          for (j = bl; j < bins; j++) { if (la[j]) { goneL += la[j]; la[j] = 0; } }          // 多單強平價 ≥ 最低價 → 已觸發
          for (j = 0; j <= bh && j < bins; j++) { if (sa[j]) { goneS += sa[j]; sa[j] = 0; } } // 空單強平價 ≤ 最高價 → 已觸發
        }
        gone = goneL + goneS;
        if (wL) { wL[i] = goneL; wS[i] = goneS; }
        var tk = tkOwn && tkOwn[i] != null ? tkOwn[i] : (tkAll && tkAll[i] != null ? tkAll[i] : null);
        // 2) OI 變化
        var v = oi[i];
        if (v > 0) {
          if (prev > 0) {
            var d = v - prev;
            var p = (k.high + k.low + k.close) / 3;
            if (d > 0) {
              var notional = d * p;
              opened += notional;
              nOpen++;
              if (tk != null) nTk++;
              var f = openLongFrac(tk, lf ? lf[i] : null);
              for (var t2 = 0; t2 < nT; t2++) {
                var lev = tiers[t2].lev, amt = notional * tiers[t2].w;
                var lp = p * (1 - 1 / lev + MM), sp = p * (1 + 1 / lev - MM);
                var b1 = bin(lp), b2 = bin(sp);
                // 只放「還沒被這根 K 線碰到」的價位
                if (b1 >= 0 && b1 < bins && lp < k.low) L[t2][b1] += amt * f;
                if (b2 >= 0 && b2 < bins && sp > k.high) Sh[t2][b2] += amt * (1 - f);
              }
            } else if (d < 0) {
              // 減少的部分先扣掉這根 K 線已經清算掉的，剩下才是主動平倉
              var closing = Math.max(0, -d * p - gone);
              if (closing > 0) {
                var totL = 0, totS = 0, t3, j2;
                for (t3 = 0; t3 < nT; t3++) for (j2 = 0; j2 < bins; j2++) { totL += L[t3][j2]; totS += Sh[t3][j2]; }
                var sL = closeLongFrac(k, tk);
                var aL = Math.min(totL, closing * sL), aS = closing - aL;
                if (aS > totS) { aL = Math.min(totL, aL + (aS - totS)); aS = totS; }
                var fL = totL > 0 ? 1 - aL / totL : 1, fS = totS > 0 ? 1 - aS / totS : 1;
                for (t3 = 0; t3 < nT; t3++) {
                  if (fL < 1) for (j2 = 0; j2 < bins; j2++) L[t3][j2] *= fL;
                  if (fS < 1) for (j2 = 0; j2 < bins; j2++) Sh[t3][j2] *= fS;
                }
              }
            }
          }
          prev = v;
        }
        // 3) 記錄這個時間點的熱度（暖機段不記）
        if (heat && i >= warm) {
          var off = (i - warm) * bins;
          for (var t4 = 0; t4 < nT; t4++) {
            var la2 = L[t4], sa2 = Sh[t4];
            for (var j3 = 0; j3 < bins; j3++) heat[off + j3] += la2[j3] + sa2[j3];
          }
        }
      }
      if (heat) res.heat[ex] = heat;
      if (wL) { res.wipedL[ex] = wL; res.wipedS[ex] = wS; }
      res.long[ex] = L;
      res.short[ex] = Sh;
      res.opened[ex] = opened;
      res.takerUsed[ex] = nOpen ? nTk / nOpen : 0;
    });
    return res;
  }

  /* 非負最小平方法（座標下降），變數很少（≤ 10）時夠用
   * X: 每一列是一筆資料（陣列，長度 m），y: 目標值 */
  function nnls(X, y, m, iters) {
    var beta = new Float64Array(m), r = y.slice(), nrm = new Float64Array(m);
    for (var j = 0; j < m; j++) { var s2 = 0; for (var i = 0; i < X.length; i++) s2 += X[i][j] * X[i][j]; nrm[j] = s2; }
    for (var it = 0; it < (iters || 300); it++) {
      var moved = 0;
      for (var jj = 0; jj < m; jj++) {
        if (!(nrm[jj] > 0)) continue;
        var g = 0;
        for (var i2 = 0; i2 < X.length; i2++) g += X[i2][jj] * r[i2];
        var nb = Math.max(0, beta[jj] + g / nrm[jj]), db = nb - beta[jj];
        if (db) {
          for (var i3 = 0; i3 < X.length; i3++) r[i3] -= X[i3][jj] * db;
          beta[jj] = nb;
          moved += Math.abs(db);
        }
      }
      if (moved < 1e-12) break;
    }
    return Array.prototype.slice.call(beta);
  }

  function corr(a, b) {
    var n = a.length; if (n < 3) return NaN;
    var ma = 0, mb = 0, i;
    for (i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    var sab = 0, sa = 0, sb = 0;
    for (i = 0; i < n; i++) { var x = a[i] - ma, y = b[i] - mb; sab += x * y; sa += x * x; sb += y * y; }
    return sa > 0 && sb > 0 ? sab / Math.sqrt(sa * sb) : NaN;
  }

  /* 把真實爆倉紀錄放到每根 K 線（依交易所、多空分開），並標出「這段時間有在收集」的 K 線
   * recs: [{t(毫秒), ex, side, usd}]，cover: {ex: [[開始毫秒, 結束毫秒], ...]} */
  function bucketActual(recs, times, tfSec, cover) {
    var n = times.length, out = {};
    EX.forEach(function (ex) {
      var A = { long: new Float64Array(n), short: new Float64Array(n), mask: new Uint8Array(n), count: 0 };
      var iv = (cover && cover[ex]) || [];
      for (var i = 0; i < n; i++) {
        var s0 = times[i] * 1000, s1 = (times[i] + tfSec) * 1000;
        // 這根 K 線的時間至少 90% 有在收集才拿來比對
        var cov = 0;
        iv.forEach(function (x) { var a = Math.max(s0, x[0]), b = Math.min(s1, x[1]); if (b > a) cov += b - a; });
        if (cov >= 0.9 * (s1 - s0)) A.mask[i] = 1;
      }
      out[ex] = A;
    });
    var t0 = times[0];
    (recs || []).forEach(function (r) {
      var A = out[r.ex];
      if (!A || !(r.usd > 0)) return;
      var i = Math.floor((r.t / 1000 - t0) / tfSec);
      if (i < 0 || i >= n || !A.mask[i]) return;
      A[r.side === 'long' ? 'long' : 'short'][i] += r.usd;
      A.count++;
    });
    return out;
  }

  /* 自動校正槓桿分佈
   * base: run 需要的資料（candles、oi、taker、takerAll、longFrac、bins）
   * actual: bucketActual 的結果（K 線要跟 base.candles 一樣）
   * prior: 預設的槓桿分佈 [{lev, w}]
   * 回傳 { tiers, ok, n, cand, rFit, rPrior, lambda, reason } */
  function calibrate(base, actual, prior, opt) {
    opt = opt || {};
    var minRecs = opt.minRecs || 15, minBars = opt.minBars || 6;
    var grid = opt.grid || GRID;
    var priorW = grid.map(function (lev) { var x = prior.filter(function (t) { return t.lev === lev; })[0]; return x ? x.w : 0; });
    var total = 0, usable = [];
    EX.forEach(function (ex) {
      var A = actual[ex];
      if (!A || !base.oi[ex]) return;
      var bars = 0;
      for (var i = 0; i < A.mask.length; i++) if (A.mask[i]) bars++;
      if (A.count >= 3 && bars >= minBars) { usable.push(ex); total += A.count; }
    });
    var out = { tiers: prior, ok: false, n: total, grid: grid };
    if (total < minRecs || !usable.length) { out.reason = 'few'; return out; }
    // 每個槓桿單獨跑一次（假設全部倉位都是這個槓桿），記錄每根 K 線會被清算多少
    var U = grid.map(function (lev) {
      var o = {}; for (var k in base) o[k] = base[k];
      o.tiers = [{ lev: lev, w: 1 }]; o.noHeat = true; o.record = true; o.warm = 0;
      return run(o);
    });
    var X = [], y = [];
    usable.forEach(function (ex) {
      var A = actual[ex], n = A.mask.length;
      // 依交易所各自正規化：真實總額、模型（用預設分佈）總額都縮成 1，只比形狀不比大小
      var sumA = 0, sumP = 0, i, g;
      for (i = 0; i < n; i++) if (A.mask[i]) {
        sumA += A.long[i] + A.short[i];
        for (g = 0; g < grid.length; g++) sumP += priorW[g] * (U[g].wipedL[ex][i] + U[g].wipedS[ex][i]);
      }
      if (!(sumA > 0)) return;
      if (!(sumP > 0)) { sumP = 0; for (i = 0; i < n; i++) if (A.mask[i]) for (g = 0; g < grid.length; g++) sumP += (U[g].wipedL[ex][i] + U[g].wipedS[ex][i]) / grid.length; }
      if (!(sumP > 0)) return;
      for (i = 0; i < n; i++) {
        if (!A.mask[i]) continue;
        X.push(grid.map(function (_, gg) { return U[gg].wipedL[ex][i] / sumP; })); y.push(A.long[i] / sumA);
        X.push(grid.map(function (_, gg) { return U[gg].wipedS[ex][i] / sumP; })); y.push(A.short[i] / sumA);
      }
    });
    out.rows = y.length;
    if (y.length < minBars * 2) { out.reason = 'few'; return out; }
    var beta = nnls(X, y, grid.length, 400);
    var sb = beta.reduce(function (a, b) { return a + b; }, 0);
    if (!(sb > 0)) { out.reason = 'nofit'; return out; }
    var wFit = beta.map(function (b) { return b / sb; });
    function pred(w) { return X.map(function (row) { var s = 0; for (var g = 0; g < row.length; g++) s += row[g] * w[g]; return s; }); }
    var rFit = corr(pred(wFit), y), rPrior = corr(pred(priorW), y);
    out.rFit = rFit; out.rPrior = rPrior;
    // 吻合度太低（< 0.2）代表這段資料看不出槓桿分佈，校正不可靠；沒比預設好也不用
    if (!(rFit >= (opt.minR || 0.2))) { out.reason = 'weak'; out.lambda = 0; return out; }
    if (!(rFit > (isFinite(rPrior) ? rPrior : -1) + 0.02)) { out.reason = 'nogain'; out.lambda = 0; return out; }
    // 資料越多、吻合度越高，越相信校正結果（最多 85%）
    var lambda = Math.min(0.85, total / (total + 40)) * Math.min(1, rFit);
    var w = grid.map(function (_, g) { return lambda * wFit[g] + (1 - lambda) * priorW[g]; });
    var tiers = [];
    grid.forEach(function (lev, g) { if (w[g] >= 0.02) tiers.push({ lev: lev, w: w[g] }); });
    var sw = tiers.reduce(function (a, t) { return a + t.w; }, 0);
    tiers.forEach(function (t) { t.w = t.w / sw; });
    out.tiers = tiers; out.ok = true; out.lambda = lambda; out.wFit = wFit;
    out.rMix = corr(pred(grid.map(function (lev) { var x = tiers.filter(function (t) { return t.lev === lev; })[0]; return x ? x.w : 0; })), y);
    return out;
  }

  /* 把選到的交易所加總成一張熱圖（n × bins） */
  function heatFor(res, exs) {
    var out = new Float32Array(res.n * res.bins);
    exs.forEach(function (ex) {
      var h = res.heat[ex]; if (!h) return;
      for (var i = 0; i < out.length; i++) out[i] += h[i];
    });
    return out;
  }

  /* 取一個「高點」當顏色上限：非零值的第 q 百分位，避免一兩格特別大讓整張圖都很暗 */
  function quantile(arr, q) {
    var nz = [];
    var stride = Math.max(1, Math.floor(arr.length / 20000)); // 抽樣，手機上比較快
    for (var i = 0; i < arr.length; i += stride) if (arr[i] > 0) nz.push(arr[i]);
    if (!nz.length) return 0;
    nz.sort(function (a, b) { return a - b; });
    return nz[Math.min(nz.length - 1, Math.floor(q * (nz.length - 1)))];
  }

  /* 清算地圖：目前價格上下 ±zoom 範圍，切成 nb 根柱子
   * 每根柱子有：各交易所（或各槓桿）的多單、空單清算額；另外算累積曲線 */
  function liqMap(res, exs, zoomPct, nb) {
    var P = res.price, lo = P * (1 - zoomPct / 100), hi = P * (1 + zoomPct / 100);
    nb = nb || 80;
    var w = (hi - lo) / nb;
    var bars = [];
    for (var b = 0; b < nb; b++) bars.push({ p0: lo + b * w, p1: lo + (b + 1) * w, byEx: {}, byLev: {}, long: 0, short: 0 });
    exs.forEach(function (ex) {
      if (!res.long[ex]) return;
      res.tiers.forEach(function (tier, t) {
        var L = res.long[ex][t], S = res.short[ex][t];
        for (var j = 0; j < res.bins; j++) {
          var mid = res.lo + (j + 0.5) * res.step;
          if (mid < lo || mid >= hi) continue;
          var bb = bars[Math.min(nb - 1, Math.floor((mid - lo) / w))];
          var a = L[j] + S[j];
          if (!a) continue;
          bb.long += L[j]; bb.short += S[j];
          bb.byEx[ex] = (bb.byEx[ex] || 0) + a;
          bb.byLev[tier.lev] = (bb.byLev[tier.lev] || 0) + a;
        }
      });
    });
    // 累積：多單從現價往下加，空單從現價往上加
    var cumLong = new Array(nb), cumShort = new Array(nb), s = 0, k;
    var pb = Math.floor((P - lo) / w);
    for (k = 0; k < nb; k++) { cumLong[k] = 0; cumShort[k] = 0; }
    for (k = Math.min(nb - 1, pb); k >= 0; k--) { s += bars[k].long; cumLong[k] = s; }
    s = 0;
    for (k = Math.max(0, pb); k < nb; k++) { s += bars[k].short; cumShort[k] = s; }
    var totLong = 0, totShort = 0;
    bars.forEach(function (x) { totLong += x.long; totShort += x.short; });
    return { lo: lo, hi: hi, w: w, price: P, bars: bars, cumLong: cumLong, cumShort: cumShort, totLong: totLong, totShort: totShort };
  }

  /* 最大的幾個清算區 */
  function topZones(map, side, k) {
    var arr = map.bars.map(function (b) { return { p: (b.p0 + b.p1) / 2, v: side === 'long' ? b.long : b.short }; })
      .filter(function (x) { return x.v > 0 && (side === 'long' ? x.p < map.price : x.p > map.price); });
    arr.sort(function (a, b) { return b.v - a.v; });
    return arr.slice(0, k || 3);
  }

  /* 選擇權最大痛點：讓買方總收益最小的到期價
   * rows: [{strike, call, put}]（未平倉量） */
  function maxPain(rows) {
    if (!rows || !rows.length) return null;
    var best = null, bestV = Infinity;
    rows.forEach(function (cand) {
      var S = cand.strike, v = 0;
      rows.forEach(function (r) {
        if (S > r.strike) v += r.call * (S - r.strike);
        if (S < r.strike) v += r.put * (r.strike - S);
      });
      if (v < bestV) { bestV = v; best = S; }
    });
    return best;
  }

  /* 爆倉統計：recs = [{t(毫秒), ex, side('long'|'short'), usd, base}] */
  function liqStats(recs, sinceMs) {
    var out = { long: 0, short: 0, n: 0, byEx: {}, byCoin: {}, biggest: null };
    recs.forEach(function (r) {
      if (r.t < sinceMs) return;
      out.n++;
      out[r.side] += r.usd;
      var e = out.byEx[r.ex] || (out.byEx[r.ex] = { long: 0, short: 0 });
      e[r.side] += r.usd;
      if (r.base) {
        var c = out.byCoin[r.base] || (out.byCoin[r.base] = { long: 0, short: 0 });
        c[r.side] += r.usd;
      }
      if (!out.biggest || r.usd > out.biggest.usd) out.biggest = r;
    });
    return out;
  }

  /* 依時間分桶（例如每小時）：回傳 [{t(秒), long, short}] */
  function liqBuckets(recs, fromMs, toMs, bucketSec) {
    var start = Math.floor(fromMs / 1000 / bucketSec) * bucketSec;
    var end = Math.floor(toMs / 1000 / bucketSec) * bucketSec;
    var map = {}, out = [];
    for (var t = start; t <= end; t += bucketSec) { map[t] = { t: t, long: 0, short: 0 }; out.push(map[t]); }
    recs.forEach(function (r) {
      var b = Math.floor(r.t / 1000 / bucketSec) * bucketSec;
      if (map[b]) map[b][r.side] += r.usd;
    });
    return out;
  }

  /* 年化資金費率：rate × 每年結算次數 */
  function annualize(rate, intervalHours) {
    if (!isFinite(rate)) return NaN;
    return rate * (365 * 24 / (intervalHours || 8));
  }

  /* 依 OI 加權的平均費率；沒有 OI 就簡單平均 */
  function weightedFunding(items) {
    var sw = 0, s = 0, n = 0, ss = 0;
    items.forEach(function (x) {
      if (!isFinite(x.rate)) return;
      n++; ss += x.rate;
      if (x.oi > 0) { sw += x.oi; s += x.rate * x.oi; }
    });
    if (!n) return NaN;
    return sw > 0 ? s / sw : ss / n;
  }

  var api = {
    EX: EX, MODELS: MODELS, MM: MM, GRID: GRID,
    alignStep: alignStep, alignTaker: alignTaker, takerFromCandles: takerFromCandles,
    openLongFrac: openLongFrac, closeLongFrac: closeLongFrac,
    nnls: nnls, corr: corr, bucketActual: bucketActual, calibrate: calibrate,
    run: run, heatFor: heatFor, quantile: quantile,
    liqMap: liqMap, topZones: topZones, maxPain: maxPain,
    liqStats: liqStats, liqBuckets: liqBuckets, annualize: annualize, weightedFunding: weightedFunding
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LiqModel = api;
})(typeof window !== 'undefined' ? window : this);
