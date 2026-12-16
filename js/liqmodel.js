/* 清算模型與數據計算（3.2）：只做計算，不連網，方便測試。
 *
 * 清算地圖／清算熱圖是「估算」，不是交易所公布的資料。做法：
 * 1. 每根 K 線看未平倉量（OI）的變化。增加的部分當作「新開的倉位」，開倉價用這根 K 線的 (高+低+收)/3。
 * 2. 新倉位依多空比例分成多單、空單，再依槓桿分佈（例如 10 倍、25 倍、50 倍、100 倍）算出各自的強平價：
 *    多單強平價 ≈ 開倉價 × (1 − 1/槓桿 + 維持保證金率)，空單強平價 ≈ 開倉價 × (1 + 1/槓桿 − 維持保證金率)。
 * 3. 之後只要價格碰到某個強平價，那一格就當作已經清算掉（歸零）。OI 減少時，所有還沒清算的倉位按比例縮小（當作有人平倉）。
 * 4. 三家交易所各自算，最後依你勾選的交易所加總，就是「聚合」。
 * 模型從資料的第一根 K 線開始累積，所以最前面一段會偏少。
 */
(function (root) {
  'use strict';

  var EX = ['binance', 'okx', 'bybit'];

  // 槓桿分佈（權重加總為 1）
  var MODELS = {
    low:  { name: '保守（低槓桿多）', tiers: [{ lev: 5, w: 0.2 }, { lev: 10, w: 0.35 }, { lev: 20, w: 0.25 }, { lev: 50, w: 0.15 }, { lev: 100, w: 0.05 }] },
    std:  { name: '標準', tiers: [{ lev: 10, w: 0.3 }, { lev: 25, w: 0.3 }, { lev: 50, w: 0.25 }, { lev: 100, w: 0.15 }] },
    high: { name: '高槓桿', tiers: [{ lev: 25, w: 0.25 }, { lev: 50, w: 0.35 }, { lev: 75, w: 0.2 }, { lev: 100, w: 0.2 }] }
  };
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

  /* 跑模型
   * opts.candles: [{time, open, high, low, close}]（由舊到新，時間間隔固定）
   * opts.oi: { binance: [每根 K 線的 OI（幣）或 null], okx: [...], bybit: [...] }
   * opts.longFrac: { binance: [每根 K 線的多單比例 0~1 或 null], ... }（沒有就當 0.5）
   * opts.model: 'low' | 'std' | 'high'
   * opts.bins: 價格格數（預設 240）
   * 回傳：{ lo, step, bins, n, tiers, heat: {ex: Float32Array(n*bins)}, long: {ex: [Float64Array(bins) 每個槓桿一條]}, short: {...}, opened: {ex: 累積新開名目}, price }
   */
  function run(opts) {
    var c = opts.candles || [];
    var n = c.length;
    var model = MODELS[opts.model] || MODELS.std;
    var tiers = model.tiers;
    var bins = opts.bins || 240;
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < n; i++) { if (c[i].low < lo) lo = c[i].low; if (c[i].high > hi) hi = c[i].high; }
    if (!n || !(lo > 0) || !(hi > 0)) return null;
    var price = c[n - 1].close;
    // 範圍：K 線最低到最高，再往外留一些（低槓桿的強平價離得比較遠）
    var pad = opts.pad === undefined ? 0.18 : opts.pad;
    lo = Math.min(lo, price) * (1 - pad);
    hi = Math.max(hi, price) * (1 + pad);
    var step = (hi - lo) / bins;
    var res = { lo: lo, hi: hi, step: step, bins: bins, n: n, tiers: tiers, heat: {}, long: {}, short: {}, opened: {}, price: price, times: c.map(function (k) { return k.time; }), used: [] };

    function bin(p) { return Math.floor((p - lo) / step); }

    EX.forEach(function (ex) {
      var oi = opts.oi && opts.oi[ex];
      if (!oi || !oi.some(function (v) { return v > 0; })) return;
      res.used.push(ex);
      var lf = opts.longFrac && opts.longFrac[ex];
      var L = tiers.map(function () { return new Float64Array(bins); });
      var Sh = tiers.map(function () { return new Float64Array(bins); });
      var heat = new Float32Array(n * bins);
      var prev = null, opened = 0;
      for (var i = 0; i < n; i++) {
        var k = c[i];
        // 1) 這根 K 線碰到的強平價 → 清算掉
        var bl = Math.max(0, bin(k.low)), bh = Math.min(bins - 1, bin(k.high));
        for (var t = 0; t < tiers.length; t++) {
          var la = L[t], sa = Sh[t], j;
          for (j = bl; j < bins; j++) la[j] = 0;          // 多單強平價 ≥ 最低價 → 已觸發
          for (j = 0; j <= bh && j < bins; j++) sa[j] = 0; // 空單強平價 ≤ 最高價 → 已觸發
        }
        // 2) OI 變化
        var v = oi[i];
        if (v > 0) {
          if (prev > 0) {
            var d = v - prev;
            if (d > 0) {
              var p = (k.high + k.low + k.close) / 3;
              var notional = d * p;
              opened += notional;
              var f = lf && lf[i] > 0 && lf[i] < 1 ? lf[i] : 0.5;
              for (var t2 = 0; t2 < tiers.length; t2++) {
                var lev = tiers[t2].lev, amt = notional * tiers[t2].w;
                var lp = p * (1 - 1 / lev + MM), sp = p * (1 + 1 / lev - MM);
                var b1 = bin(lp), b2 = bin(sp);
                // 只放「還沒被這根 K 線碰到」的價位
                if (b1 >= 0 && b1 < bins && lp < k.low) L[t2][b1] += amt * f;
                if (b2 >= 0 && b2 < bins && sp > k.high) Sh[t2][b2] += amt * (1 - f);
              }
            } else if (d < 0) {
              var fac = v / prev;
              for (var t3 = 0; t3 < tiers.length; t3++) {
                for (var j2 = 0; j2 < bins; j2++) { L[t3][j2] *= fac; Sh[t3][j2] *= fac; }
              }
            }
          }
          prev = v;
        }
        // 3) 記錄這個時間點的熱度
        var off = i * bins;
        for (var t4 = 0; t4 < tiers.length; t4++) {
          var la2 = L[t4], sa2 = Sh[t4];
          for (var j3 = 0; j3 < bins; j3++) heat[off + j3] += la2[j3] + sa2[j3];
        }
      }
      res.heat[ex] = heat;
      res.long[ex] = L;
      res.short[ex] = Sh;
      res.opened[ex] = opened;
    });
    return res;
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
    EX: EX, MODELS: MODELS, MM: MM,
    alignStep: alignStep, run: run, heatFor: heatFor, quantile: quantile,
    liqMap: liqMap, topZones: topZones, maxPain: maxPain,
    liqStats: liqStats, liqBuckets: liqBuckets, annualize: annualize, weightedFunding: weightedFunding
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LiqModel = api;
})(typeof window !== 'undefined' ? window : this);
