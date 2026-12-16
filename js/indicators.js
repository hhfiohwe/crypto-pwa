/* 技術指標計算。輸入都是收盤價陣列，輸出與輸入等長，算不出來的位置是 null。 */
(function (root) {
  'use strict';

  function sma(values, period) {
    var out = new Array(values.length).fill(null);
    if (period < 1) return out;
    var sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  // EMA：前 period 根用簡單平均當起點（與 TradingView 的 ta.ema 起點方式相同）
  function ema(values, period) {
    var out = new Array(values.length).fill(null);
    if (period < 1 || values.length < period) return out;
    var k = 2 / (period + 1);
    var sum = 0;
    for (var i = 0; i < period; i++) sum += values[i];
    var prev = sum / period;
    out[period - 1] = prev;
    for (var j = period; j < values.length; j++) {
      prev = values[j] * k + prev * (1 - k);
      out[j] = prev;
    }
    return out;
  }

  // 只對非 null 的部分算 EMA（給 MACD 的訊號線用）
  function emaSparse(values, period) {
    var start = values.findIndex(function (v) { return v !== null && v !== undefined; });
    var out = new Array(values.length).fill(null);
    if (start < 0) return out;
    var part = ema(values.slice(start), period);
    for (var i = 0; i < part.length; i++) out[start + i] = part[i];
    return out;
  }

  // RSI（Wilder 平滑法，與 TradingView 的 ta.rsi 相同）
  function rsi(values, period) {
    period = period || 14;
    var out = new Array(values.length).fill(null);
    if (values.length <= period) return out;
    var gain = 0, loss = 0;
    for (var i = 1; i <= period; i++) {
      var ch = values[i] - values[i - 1];
      if (ch >= 0) gain += ch; else loss -= ch;
    }
    var avgG = gain / period, avgL = loss / period;
    out[period] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL);
    for (var j = period + 1; j < values.length; j++) {
      var c = values[j] - values[j - 1];
      var g = c > 0 ? c : 0, l = c < 0 ? -c : 0;
      avgG = (avgG * (period - 1) + g) / period;
      avgL = (avgL * (period - 1) + l) / period;
      out[j] = avgL === 0 ? (avgG === 0 ? 50 : 100) : 100 - 100 / (1 + avgG / avgL);
    }
    return out;
  }

  function macd(values, fast, slow, signal) {
    fast = fast || 12; slow = slow || 26; signal = signal || 9;
    var ef = ema(values, fast), es = ema(values, slow);
    var line = values.map(function (_, i) { return ef[i] !== null && es[i] !== null ? ef[i] - es[i] : null; });
    var sig = emaSparse(line, signal);
    var hist = line.map(function (v, i) { return v !== null && sig[i] !== null ? v - sig[i] : null; });
    return { macd: line, signal: sig, hist: hist };
  }

  var api = { sma: sma, ema: ema, rsi: rsi, macd: macd };
  root.Indicators = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
