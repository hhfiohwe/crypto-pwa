/* 合約數據（3.2）：資金費率、未平倉量、多空比、主動買賣量、基差、選擇權、全市場爆倉。
 * 全部用三家交易所（幣安、OKX、Bybit）免費公開的資料，不需要帳號、不需要金鑰。
 * 另外兩個免費公開來源：Coinbase 的行情（算 Coinbase 溢價）、alternative.me 的恐懼貪婪指數。
 * 拿不到的就回傳錯誤，畫面上顯示「拿不到」，不會讓整頁壞掉。
 */
(function () {
  'use strict';

  var Ex = window.Exchanges;
  var DB = window.FlowDB;
  var BF = 'https://fapi.binance.com';
  var OKX = Ex.REST.okx;
  var BYBIT = Ex.REST.bybit;
  var COINBASE = 'https://api.exchange.coinbase.com';
  var FNG = 'https://api.alternative.me/fng/';
  var BINANCE_FWS = 'wss://fstream.binance.com/stream';
  var BYBIT_LINEAR_WS = 'wss://stream.bybit.com/v5/public/linear';

  // 各家的週期寫法
  var PER = {
    '5m':  { b: '5m',  o: '5m',  y: '5min',  yk: '5',   s: 300,   cb: 300 },
    '15m': { b: '15m', o: '15m', y: '15min', yk: '15',  s: 900,   cb: 900 },
    '30m': { b: '30m', o: '30m', y: '30min', yk: '30',  s: 1800,  cb: 0 },
    '1h':  { b: '1h',  o: '1H',  y: '1h',    yk: '60',  s: 3600,  cb: 3600 },
    '4h':  { b: '4h',  o: '4H',  y: '4h',    yk: '240', s: 14400, cb: 0 },
    '1d':  { b: '1d',  o: '1D',  y: '1d',    yk: 'D',   s: 86400, cb: 86400 }
  };

  function sym(ex, base) { return ex === 'okx' ? base + '-USDT-SWAP' : base + 'USDT'; }
  function err(msg) { var e = new Error(msg); e.kind = 'data'; return e; }
  function num(x) { var v = +x; return isFinite(v) ? v : NaN; }

  /* ---------- 快取：同一個網址在有效時間內只拿一次 ---------- */
  var cache = {};
  function cached(key, ttl, fn) {
    var c = cache[key], now = Date.now();
    if (c && now - c.t < ttl && c.p) return c.p;
    var p = fn().then(function (v) { return v; }, function (e) { if (cache[key] && cache[key].p === p) delete cache[key]; throw e; });
    cache[key] = { t: now, p: p };
    return p;
  }
  function get(url, ttl) { return cached(url, ttl || 30000, function () { return Ex.getJSON(url, 15000); }); }

  function okxData(j) {
    if (!j || j.code !== '0' || !Array.isArray(j.data)) throw err((j && j.msg) || 'OKX 沒有這筆資料');
    return j.data;
  }
  function bybitList(j) {
    if (!j || j.retCode !== 0 || !j.result || !Array.isArray(j.result.list)) throw err((j && j.retMsg) || 'Bybit 沒有這筆資料');
    return j.result.list;
  }
  function binArr(j) {
    if (!Array.isArray(j)) throw err((j && j.msg) || '幣安沒有這筆資料');
    return j;
  }

  // 同時最多 n 個請求，避免一次打太多被交易所限流
  function pool(items, n, fn) {
    var i = 0, out = new Array(items.length);
    function next() {
      if (i >= items.length) return Promise.resolve();
      var k = i++;
      return Promise.resolve(fn(items[k], k)).then(function (v) { out[k] = v; }, function () { out[k] = null; }).then(next);
    }
    var ws = [];
    for (var w = 0; w < Math.min(n, items.length); w++) ws.push(next());
    return Promise.all(ws).then(function () { return out; });
  }

  // OKX 翻頁：用 end（rubik）或 after（一般）往前拿
  function okxPaged(url, param, need, maxPages, rowTs) {
    var all = [], pages = 0;
    function more(cursor) {
      var u = url + (cursor ? '&' + param + '=' + cursor : '');
      return get(u, 60000).then(okxData).then(function (rows) {
        pages++;
        all = all.concat(rows);
        if (rows.length && all.length < need && pages < maxPages) {
          var oldest = rowTs(rows[rows.length - 1]);
          return more(oldest);
        }
        return all;
      });
    }
    return more(null);
  }

  // 幣安 futures/data 一次最多 500 筆、只保留最近 30 天：用 endTime 往前翻
  function binPaged(url, need) {
    var all = [], pages = 0, oldestOk = Date.now() - 30 * 86400000;
    function more(end) {
      return get(url + '&limit=' + Math.min(500, need - all.length) + (end ? '&endTime=' + end : ''), 60000).then(binArr).then(function (rows) {
        pages++;
        all = rows.concat(all);
        var first = rows.length ? +rows[0].timestamp : 0;
        if (rows.length >= 2 && all.length < need && pages < 6 && first - 1 > oldestOk) return more(first - 1);
        return all;
      });
    }
    return more(0);
  }

  /* ---------- 永續合約 K 線（清算模型、基差用） ---------- */
  function perpCandles(base, per, n, prefer) {
    var P = PER[per];
    var tries = {
      binance: function () {
        return get(BF + '/fapi/v1/klines?symbol=' + sym('binance', base) + '&interval=' + P.b + '&limit=' + Math.min(1500, n), 30000).then(binArr).then(function (rows) {
          return rows.map(function (k) { return { time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], tb: +k[9] }; });
        });
      },
      bybit: function () {
        // Bybit 一次最多 1000 根，超過就用 end 往前翻
        var all = [], pages = 0;
        function more(end) {
          return get(BYBIT + '/v5/market/kline?category=linear&symbol=' + sym('bybit', base) + '&interval=' + P.yk + '&limit=' + Math.min(1000, n - all.length) + (end ? '&end=' + end : ''), 30000).then(bybitList).then(function (rows) {
            pages++;
            all = all.concat(rows);
            if (rows.length && all.length < n && pages < 3) return more(+rows[rows.length - 1][0] - 1);
            return all;
          });
        }
        return more(0).then(function (rows) {
          return rows.map(function (k) { return { time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }; }).reverse();
        });
      },
      okx: function () {
        return okxPaged(OKX + '/api/v5/market/history-candles?instId=' + sym('okx', base) + '&bar=' + P.o + '&limit=100', 'after', n, Math.ceil(n / 100) + 1, function (r) { return r[0]; }).then(function (rows) {
          return rows.map(function (k) { return { time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] }; }).reverse();
        });
      }
    };
    var order = prefer ? [prefer].concat(['binance', 'bybit', 'okx'].filter(function (x) { return x !== prefer; })) : ['binance', 'bybit', 'okx'];
    var i = 0;
    function attempt() {
      var ex = order[i];
      return tries[ex]().then(function (rows) {
        rows = dedupeSort(rows).filter(function (r) { return r.close > 0; });
        if (rows.length < 10) throw err('資料太少');
        return { rows: rows.slice(-n), src: ex };
      }).catch(function (e) {
        if (++i < order.length) return attempt();
        // 最後退回現貨 K 線
        return Ex.fetchCandles('binance', base, 'USDT', per, n).then(function (rows) { return { rows: rows, src: 'spot' }; }).catch(function () { throw e; });
      });
    }
    return attempt();
  }
  function dedupeSort(rows) {
    var seen = {}, out = [];
    rows.forEach(function (r) { if (!seen[r.time]) { seen[r.time] = 1; out.push(r); } });
    return out.sort(function (a, b) { return a.time - b.time; });
  }
  function dedupeT(rows) {
    var seen = {}, out = [];
    rows.forEach(function (r) { if (r && isFinite(r.t) && !seen[r.t]) { seen[r.t] = 1; out.push(r); } });
    return out.sort(function (a, b) { return a.t - b.t; });
  }

  /* ---------- 未平倉量歷史（單位：幣） ---------- */
  function oiHist(ex, base, per, n) {
    var P = PER[per];
    if (ex === 'binance') {
      return binPaged(BF + '/futures/data/openInterestHist?symbol=' + sym(ex, base) + '&period=' + P.b, n).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(r.timestamp / 1000), v: +r.sumOpenInterest, usd: +r.sumOpenInterestValue }; }));
      });
    }
    if (ex === 'okx') {
      return okxPaged(OKX + '/api/v5/rubik/stat/contracts/open-interest-history?instId=' + sym(ex, base) + '&period=' + P.o + '&limit=100', 'end', n, Math.min(12, Math.ceil(n / 100)), function (r) { return r[0]; }).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(+r[0] / 1000), v: +r[2], usd: +r[3] }; }));
      });
    }
    // Bybit：用 cursor 翻頁
    var all = [], pages = 0;
    function more(cursor) {
      return get(BYBIT + '/v5/market/open-interest?category=linear&symbol=' + sym(ex, base) + '&intervalTime=' + P.y + '&limit=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 60000).then(function (j) {
        var rows = bybitList(j);
        pages++;
        all = all.concat(rows);
        var cur = j.result.nextPageCursor;
        if (cur && rows.length && all.length < n && pages < 8) return more(cur);
        return all;
      });
    }
    return more(null).then(function (rows) {
      return dedupeT(rows.map(function (r) { return { t: Math.floor(+r.timestamp / 1000), v: +r.openInterest }; }));
    });
  }

  /* ---------- 多空比 ----------
   * kind: 'global'（全體帳戶）、'topAcc'（大戶帳戶）、'topPos'（大戶持倉）
   * 回傳 [{t, ratio（多/空）, long（多單比例 0~1）}] */
  var RATIO_SUPPORT = { binance: ['global', 'topAcc', 'topPos'], okx: ['global', 'topAcc', 'topPos'], bybit: ['global'] };
  function ratioHist(kind, ex, base, per, n) {
    var P = PER[per];
    if (RATIO_SUPPORT[ex].indexOf(kind) < 0) return Promise.reject(err('這家沒有公開這項資料'));
    if (ex === 'binance') {
      var path = { global: 'globalLongShortAccountRatio', topAcc: 'topLongShortAccountRatio', topPos: 'topLongShortPositionRatio' }[kind];
      return binPaged(BF + '/futures/data/' + path + '?symbol=' + sym(ex, base) + '&period=' + P.b, n).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(r.timestamp / 1000), ratio: +r.longShortRatio, long: +r.longAccount }; }));
      });
    }
    if (ex === 'okx') {
      var op = { global: 'long-short-account-ratio-contract', topAcc: 'long-short-account-ratio-contract-top-trader', topPos: 'long-short-position-ratio-contract-top-trader' }[kind];
      return okxPaged(OKX + '/api/v5/rubik/stat/contracts/' + op + '?instId=' + sym(ex, base) + '&period=' + P.o + '&limit=100', 'end', n, Math.min(12, Math.ceil(n / 100)), function (r) { return r[0]; }).then(function (rows) {
        return dedupeT(rows.map(function (r) { var x = +r[1]; return { t: Math.floor(+r[0] / 1000), ratio: x, long: x / (1 + x) }; }));
      });
    }
    return get(BYBIT + '/v5/market/account-ratio?category=linear&symbol=' + sym(ex, base) + '&period=' + P.y + '&limit=' + Math.min(500, n), 60000).then(bybitList).then(function (rows) {
      return dedupeT(rows.map(function (r) { var b = +r.buyRatio, s = +r.sellRatio; return { t: Math.floor(+r.timestamp / 1000), ratio: s > 0 ? b / s : NaN, long: b }; }));
    });
  }

  /* ---------- 主動買賣量（單位：幣） ---------- */
  function takerHist(ex, base, per, n) {
    var P = PER[per];
    if (ex === 'binance') {
      return binPaged(BF + '/futures/data/takerlongshortRatio?symbol=' + sym(ex, base) + '&period=' + P.b, n).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(r.timestamp / 1000), buy: +r.buyVol, sell: +r.sellVol }; }));
      });
    }
    if (ex === 'okx') {
      return okxPaged(OKX + '/api/v5/rubik/stat/taker-volume-contract?instId=' + sym(ex, base) + '&period=' + P.o + '&unit=0&limit=100', 'end', n, Math.min(12, Math.ceil(n / 100)), function (r) { return r[0]; }).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(+r[0] / 1000), sell: +r[1], buy: +r[2] }; }));
      });
    }
    return Promise.reject(err('Bybit 沒有公開主動買賣量'));
  }

  /* ---------- 資金費率歷史 ---------- */
  function fundingHist(ex, base) {
    if (ex === 'binance') {
      return get(BF + '/fapi/v1/fundingRate?symbol=' + sym(ex, base) + '&limit=300', 120000).then(binArr).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(r.fundingTime / 1000), v: +r.fundingRate }; }));
      });
    }
    if (ex === 'okx') {
      return okxPaged(OKX + '/api/v5/public/funding-rate-history?instId=' + sym(ex, base) + '&limit=100', 'after', 300, 3, function (r) { return r.fundingTime; }).then(function (rows) {
        return dedupeT(rows.map(function (r) { return { t: Math.floor(+r.fundingTime / 1000), v: +(r.realizedRate || r.fundingRate) }; }));
      });
    }
    return get(BYBIT + '/v5/market/funding/history?category=linear&symbol=' + sym(ex, base) + '&limit=200', 120000).then(bybitList).then(function (rows) {
      return dedupeT(rows.map(function (r) { return { t: Math.floor(+r.fundingRateTimestamp / 1000), v: +r.fundingRate }; }));
    });
  }

  /* ---------- 單一幣種的即時合約資料（三家） ---------- */
  function coinNow(base) {
    var out = {};
    var jobs = [
      Promise.all([
        get(BF + '/fapi/v1/premiumIndex?symbol=' + sym('binance', base), 10000),
        get(BF + '/fapi/v1/openInterest?symbol=' + sym('binance', base), 10000),
        get(BF + '/fapi/v1/ticker/24hr?symbol=' + sym('binance', base), 20000),
        fundingIntervals().catch(function () { return {}; })
      ]).then(function (r) {
        var pi = r[0], oi = r[1], tk = r[2], iv = r[3];
        if (!pi || !pi.symbol) throw err('幣安沒有這個合約');
        var mark = +pi.markPrice;
        out.binance = { price: +tk.lastPrice || mark, mark: mark, index: +pi.indexPrice, rate: +pi.lastFundingRate, next: +pi.nextFundingTime, intH: (iv.binance && iv.binance[base]) || 8,
          oi: +oi.openInterest, oiUsd: +oi.openInterest * mark, vol: +tk.quoteVolume, chg: +tk.priceChangePercent };
      }),
      Promise.all([
        get(OKX + '/api/v5/public/funding-rate?instId=' + sym('okx', base), 10000).then(okxData),
        get(OKX + '/api/v5/public/open-interest?instType=SWAP&instId=' + sym('okx', base), 10000).then(okxData),
        get(OKX + '/api/v5/market/ticker?instId=' + sym('okx', base), 10000).then(okxData),
        get(OKX + '/api/v5/public/mark-price?instType=SWAP&instId=' + sym('okx', base), 10000).then(okxData).catch(function () { return []; }),
        get(OKX + '/api/v5/market/index-tickers?instId=' + base + '-USDT', 10000).then(okxData).catch(function () { return []; })
      ]).then(function (r) {
        var f = r[0][0], oi = r[1][0], tk = r[2][0], mk = r[3][0], ix = r[4][0];
        if (!f || !tk) throw err('OKX 沒有這個合約');
        var last = +tk.last, open = +tk.open24h;
        out.okx = { price: last, mark: mk ? +mk.markPx : last, index: ix ? +ix.idxPx : NaN, rate: +f.fundingRate, next: +f.fundingTime,
          intH: f.prevFundingTime && f.fundingTime ? Math.round((+f.fundingTime - +f.prevFundingTime) / 3600000) || 8 : 8,
          oi: oi ? +oi.oiCcy : NaN, oiUsd: oi ? +oi.oiUsd : NaN, vol: +tk.volCcy24h * last, chg: open > 0 ? (last / open - 1) * 100 : NaN };
      }),
      Promise.all([
        get(BYBIT + '/v5/market/tickers?category=linear&symbol=' + sym('bybit', base), 10000).then(bybitList),
        fundingIntervals().catch(function () { return {}; })
      ]).then(function (r) {
        var d = r[0][0], iv = r[1];
        if (!d) throw err('Bybit 沒有這個合約');
        out.bybit = { price: +d.lastPrice, mark: +d.markPrice, index: +d.indexPrice, rate: +d.fundingRate, next: +d.nextFundingTime, intH: (iv.bybit && iv.bybit[base]) || 8,
          oi: +d.openInterest, oiUsd: +d.openInterestValue, vol: +d.turnover24h, chg: +d.price24hPcnt * 100 };
      })
    ];
    var errs = {};
    return Promise.all(jobs.map(function (p, i) {
      return p.catch(function (e) { errs[['binance', 'okx', 'bybit'][i]] = e.message || '拿不到'; });
    })).then(function () { out.errors = errs; return out; });
  }

  /* 各家每個幣的資金費率結算間隔（小時）；大多數是 8 小時，有些是 4 或 1 小時 */
  function fundingIntervals() {
    return cached('fundIv', 3600000, function () {
      var res = { binance: {}, bybit: {} };
      var b = Ex.getJSON(BF + '/fapi/v1/fundingInfo', 15000).then(function (rows) {
        if (Array.isArray(rows)) rows.forEach(function (r) {
          if (/USDT$/.test(r.symbol) && r.fundingIntervalHours) res.binance[r.symbol.replace(/USDT$/, '')] = +r.fundingIntervalHours;
        });
      }).catch(function () {});
      var y = Ex.getJSON(BYBIT + '/v5/market/instruments-info?category=linear&limit=1000', 15000).then(function (j) {
        (j && j.result && j.result.list || []).forEach(function (r) {
          if (r.quoteCoin === 'USDT' && r.fundingInterval && /USDT$/.test(r.symbol)) res.bybit[r.symbol.replace(/USDT$/, '')] = +r.fundingInterval / 60;
        });
      }).catch(function () {});
      return Promise.all([b, y]).then(function () { return res; });
    });
  }

  /* OKX 每張合約是多少幣（全部 USDT 永續） */
  function okxCtVals() {
    return cached('okxCt', 3600000, function () {
      return Ex.getJSON(OKX + '/api/v5/public/instruments?instType=SWAP', 15000).then(okxData).then(function (rows) {
        var m = {};
        rows.forEach(function (r) { if (/-USDT-SWAP$/.test(r.instId) && +r.ctVal > 0) m[r.instId] = +r.ctVal; });
        return m;
      });
    });
  }

  /* ---------- 全市場總覽 ----------
   * 回傳 { rows: [{base, price, chg, vol, oi:{ex:美元}, oiTot, fund:{ex:{rate,intH,next}}, fundAvg}], errors, t } */
  function market(opts) {
    opts = opts || {};
    return cached('market' + (opts.okxFunding ? 'F' : ''), 60000, function () {
      var errors = {};
      var by = {};
      function row(base) { return by[base] || (by[base] = { base: base, px: {}, chgs: {}, vols: {}, oi: {}, fund: {} }); }
      var iv = fundingIntervals().catch(function () { return { binance: {}, bybit: {} }; });
      var jb = Promise.all([Ex.getJSON(BF + '/fapi/v1/ticker/24hr', 15000), Ex.getJSON(BF + '/fapi/v1/premiumIndex', 15000), iv]).then(function (r) {
        binArr(r[0]).forEach(function (t) {
          if (!/USDT$/.test(t.symbol) || /_/.test(t.symbol)) return;
          var x = row(t.symbol.replace(/USDT$/, ''));
          x.px.binance = +t.lastPrice; x.chgs.binance = +t.priceChangePercent; x.vols.binance = +t.quoteVolume;
        });
        binArr(r[1]).forEach(function (p) {
          if (!/USDT$/.test(p.symbol) || /_/.test(p.symbol)) return;
          var b = p.symbol.replace(/USDT$/, ''), x = by[b];
          if (!x) return;
          x.fund.binance = { rate: +p.lastFundingRate, next: +p.nextFundingTime, intH: (r[2].binance && r[2].binance[b]) || 8, mark: +p.markPrice };
        });
      }).catch(function (e) { errors.binance = e.message; });
      var jy = Promise.all([Ex.getJSON(BYBIT + '/v5/market/tickers?category=linear', 15000), iv]).then(function (r) {
        bybitList(r[0]).forEach(function (t) {
          if (!/USDT$/.test(t.symbol)) return;
          var b = t.symbol.replace(/USDT$/, ''), x = row(b);
          x.px.bybit = +t.lastPrice; x.chgs.bybit = +t.price24hPcnt * 100; x.vols.bybit = +t.turnover24h;
          x.oi.bybit = +t.openInterestValue;
          if (t.fundingRate !== '') x.fund.bybit = { rate: +t.fundingRate, next: +t.nextFundingTime, intH: (r[1].bybit && r[1].bybit[b]) || 8 };
        });
      }).catch(function (e) { errors.bybit = e.message; });
      var jo = Promise.all([
        Ex.getJSON(OKX + '/api/v5/market/tickers?instType=SWAP', 15000).then(okxData),
        Ex.getJSON(OKX + '/api/v5/public/open-interest?instType=SWAP', 15000).then(okxData),
        opts.okxFunding ? Ex.getJSON(OKX + '/api/v5/public/funding-rate?instId=ANY', 20000).then(okxData).catch(function () { return []; }) : Promise.resolve([])
      ]).then(function (r) {
        r[0].forEach(function (t) {
          if (!/-USDT-SWAP$/.test(t.instId)) return;
          var x = row(t.instId.split('-')[0]), last = +t.last, open = +t.open24h;
          x.px.okx = last; x.chgs.okx = open > 0 ? (last / open - 1) * 100 : NaN; x.vols.okx = +t.volCcy24h * last;
        });
        r[1].forEach(function (o) {
          if (!/-USDT-SWAP$/.test(o.instId)) return;
          var x = by[o.instId.split('-')[0]]; if (x) x.oi.okx = +o.oiUsd;
        });
        r[2].forEach(function (f) {
          if (!/-USDT-SWAP$/.test(f.instId)) return;
          var x = by[f.instId.split('-')[0]]; if (!x) return;
          x.fund.okx = { rate: +f.fundingRate, next: +f.fundingTime, intH: f.prevFundingTime ? Math.round((+f.fundingTime - +f.prevFundingTime) / 3600000) || 8 : 8 };
        });
      }).catch(function (e) { errors.okx = e.message; });
      return Promise.all([jb, jy, jo]).then(function () {
        var rows = Object.keys(by).map(function (b) {
          var x = by[b];
          var vol = 0; Object.keys(x.vols).forEach(function (k) { if (x.vols[k] > 0) vol += x.vols[k]; });
          x.vol = vol;
          x.price = x.px.binance || x.px.bybit || x.px.okx;
          x.chg = isFinite(x.chgs.binance) ? x.chgs.binance : isFinite(x.chgs.bybit) ? x.chgs.bybit : x.chgs.okx;
          return x;
        }).filter(function (x) { return x.vol > 0 && x.price > 0; });
        rows.sort(function (a, b) { return b.vol - a.vol; });
        rows = rows.slice(0, opts.top || 80);
        // 幣安沒有「全部幣」的未平倉量，前面幾十個一個一個拿
        var need = rows.filter(function (x) { return x.px.binance > 0; }).slice(0, opts.binanceOiTop || 40);
        return pool(need, 6, function (x) {
          return get(BF + '/fapi/v1/openInterest?symbol=' + x.base + 'USDT', 120000).then(function (j) {
            if (j && j.openInterest) x.oi.binance = +j.openInterest * ((x.fund.binance && x.fund.binance.mark) || x.px.binance);
          });
        }).then(function () {
          rows.forEach(function (x) {
            var s = 0; Object.keys(x.oi).forEach(function (k) { if (x.oi[k] > 0) s += x.oi[k]; });
            x.oiTot = s;
            x.fundAvg = window.LiqModel.weightedFunding(Object.keys(x.fund).map(function (k) { return { rate: x.fund[k].rate, oi: x.oi[k] }; }));
          });
          return { rows: rows, errors: errors, t: Date.now() };
        });
      });
    });
  }

  /* ---------- 基差、Coinbase 溢價 ---------- */
  function spotCandles(ex, base, per, n) {
    return Ex.fetchCandles(ex, base, 'USDT', per, n);
  }
  function coinbaseCandles(base, per) {
    var g = PER[per].cb;
    if (!g) return Promise.reject(err('Coinbase 沒有這個週期'));
    return get(COINBASE + '/products/' + base + '-USD/candles?granularity=' + g, 60000).then(function (rows) {
      if (!Array.isArray(rows)) throw err('Coinbase 沒有這個幣');
      return rows.map(function (k) { return { time: +k[0], close: +k[4] }; }).sort(function (a, b) { return a.time - b.time; });
    });
  }

  /* ---------- 恐懼貪婪指數 ---------- */
  function fearGreed() {
    return get(FNG + '?limit=60', 600000).then(function (j) {
      if (!j || !Array.isArray(j.data)) throw err('拿不到恐懼貪婪指數');
      return j.data.map(function (d) { return { t: +d.timestamp, v: +d.value, label: d.value_classification }; }).sort(function (a, b) { return a.t - b.t; });
    });
  }

  /* ---------- 選擇權（OKX 公開統計） ----------
   * 先用 OKX 的統計資料（rubik）；拿不到時，改用每一檔選擇權的公開未平倉量自己加總
   *（public/open-interest?instType=OPTION），這樣到期日、履約價分佈和最大痛點還是看得到。 */
  function optChain(ccy) {
    return get(OKX + '/api/v5/public/open-interest?instType=OPTION&instFamily=' + ccy + '-USD', 300000).then(okxData).then(function (rows) {
      var out = [];
      rows.forEach(function (r) {
        var p = String(r.instId || '').split('-'); // BTC-USD-261218-90000-C
        if (p.length < 5) return;
        var v = +r.oiCcy;
        if (!isFinite(v) || v <= 0) return;
        out.push({ exp: '20' + p[2], strike: +p[3], cp: p[4], oi: v });
      });
      if (!out.length) throw err('OKX 沒有 ' + ccy + ' 選擇權資料');
      return out;
    });
  }
  function optRatio(ccy) {
    return get(OKX + '/api/v5/rubik/stat/option/open-interest-volume-ratio?ccy=' + ccy + '&period=8H', 300000).then(okxData).then(function (rows) {
      return rows.map(function (r) { return { t: Math.floor(+r[0] / 1000), oi: +r[1], vol: +r[2] }; }).sort(function (a, b) { return a.t - b.t; });
    });
  }
  function optExpiry(ccy) {
    return get(OKX + '/api/v5/rubik/stat/option/open-interest-volume-expiry?ccy=' + ccy + '&period=8H', 300000).then(okxData).then(function (rows) {
      return rows.map(function (r) { return { exp: r[1], call: +r[2], put: +r[3], callVol: +r[4], putVol: +r[5] }; });
    }).catch(function (e1) {
      return optChain(ccy).then(function (list) {
        var m = {};
        list.forEach(function (x) {
          var o = m[x.exp] || (m[x.exp] = { exp: x.exp, call: 0, put: 0, callVol: NaN, putVol: NaN, fromChain: true });
          if (x.cp === 'C') o.call += x.oi; else o.put += x.oi;
        });
        return Object.keys(m).sort().map(function (k) { return m[k]; });
      }, function () { throw e1; });
    });
  }
  function optStrike(ccy, exp) {
    return get(OKX + '/api/v5/rubik/stat/option/open-interest-volume-strike?ccy=' + ccy + '&expTime=' + exp + '&period=8H', 300000).then(okxData).then(function (rows) {
      return rows.map(function (r) { return { strike: +r[1], call: +r[2], put: +r[3], callVol: +r[4], putVol: +r[5] }; }).sort(function (a, b) { return a.strike - b.strike; });
    }).catch(function (e1) {
      return optChain(ccy).then(function (list) {
        var m = {};
        list.forEach(function (x) {
          if (x.exp !== exp) return;
          var o = m[x.strike] || (m[x.strike] = { strike: x.strike, call: 0, put: 0, callVol: NaN, putVol: NaN, fromChain: true });
          if (x.cp === 'C') o.call += x.oi; else o.put += x.oi;
        });
        var out = Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return a.strike - b.strike; });
        if (!out.length) throw e1;
        return out;
      }, function () { throw e1; });
    });
  }
  /* 選擇權的參考現價：OKX 指數價格 */
  function optIndex(ccy) {
    return get(OKX + '/api/v5/market/index-tickers?instId=' + ccy + '-USD', 30000).then(okxData).then(function (rows) {
      var v = rows[0] ? +rows[0].idxPx : NaN;
      if (!isFinite(v)) throw err('沒有指數價格');
      return v;
    });
  }

  /* ---------- OKX 爆倉歷史（只有 OKX 公開歷史） ---------- */
  function okxLiqHist(base, pages) {
    return okxCtVals().catch(function () { return {}; }).then(function (ct) {
      var cv = ct[sym('okx', base)];
      if (!cv) throw err('OKX 沒有這個合約');
      return okxPaged(OKX + '/api/v5/public/liquidation-orders?instType=SWAP&instFamily=' + base + '-USDT&state=filled&limit=100', 'after', 100 * (pages || 4), pages || 4, function (r) {
        var d = r.details || []; return d.length ? d[d.length - 1].ts : '';
      }).then(function (rows) {
        var out = [];
        rows.forEach(function (row) {
          if (row.instId && row.instId !== sym('okx', base)) return;
          (row.details || []).forEach(function (x) {
            var side = x.posSide === 'long' ? 'long' : x.posSide === 'short' ? 'short' : (x.side === 'sell' ? 'long' : 'short');
            var p = +x.bkPx, q = +x.sz * cv;
            if (p > 0 && q > 0) out.push({ t: +x.ts, ex: 'okx', side: side, p: p, q: q, usd: p * q, base: base });
          });
        });
        return out;
      });
    });
  }

  /* ---------- 全市場爆倉監看（打開「數據」頁時才連線） ---------- */
  var mon = { on: false, socks: [], recs: [], ids: {}, listeners: [], pending: [], state: {}, loaded: false, startedAt: 0 };
  function monAdd(ex, base, t, side, p, q, persist) {
    if (!(p > 0) || !(q > 0) || !base) return;
    var pair = base + '/USDT';
    var id = pair + '|' + ex + '|' + t + '|' + p + '|' + q;
    if (mon.ids[id]) return;
    mon.ids[id] = 1;
    var rec = { id: id, pair: pair, base: base, ex: ex, t: t, side: side, p: p, q: q, usd: p * q };
    mon.recs.push(rec);
    if (mon.recs.length > 20000) {
      var drop = mon.recs.splice(0, mon.recs.length - 15000);
      drop.forEach(function (r) { delete mon.ids[r.id]; });
    }
    if (persist !== false) mon.pending.push(rec);
    mon.listeners.forEach(function (fn) { try { fn(rec); } catch (e) {} });
  }
  function monFlush() {
    if (!mon.pending.length || !DB) return;
    var recs = mon.pending; mon.pending = [];
    DB.putLiqs(recs);
  }
  setInterval(monFlush, 10000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') monFlush(); });

  /* 記錄三家爆倉推送「有連上」的時段（存在 localStorage 的 cpwa:liqcov，只留 48 小時）。
   * 清算模型用真實爆倉校正時，只拿有連上的時段比對，沒連上的時段不會被當成「沒有爆倉」。 */
  var COV_KEY = 'cpwa:liqcov';
  function covLoad() {
    try { var c = JSON.parse(localStorage.getItem(COV_KEY) || '{}'); return c && typeof c === 'object' ? c : {}; } catch (e) { return {}; }
  }
  function covTick() {
    if (!mon.on) return;
    var now = Date.now(), cov = covLoad(), keep = now - 48 * 3600000;
    ['binance', 'okx', 'bybit'].forEach(function (ex) {
      var arr = Array.isArray(cov[ex]) ? cov[ex].filter(function (x) { return Array.isArray(x) && x[1] > keep; }) : [];
      if (mon.state[ex] === 'open') {
        var last = arr[arr.length - 1];
        if (last && last[1] >= now - 75000) last[1] = now;
        else arr.push([now, now]);
      }
      cov[ex] = arr.slice(-200);
    });
    cov.bybitSyms = mon.ybSyms || cov.bybitSyms || [];
    try { localStorage.setItem(COV_KEY, JSON.stringify(cov)); } catch (e) {}
  }
  setInterval(covTick, 30000);

  function monStart() {
    if (mon.on) return;
    mon.on = true;
    mon.startedAt = mon.startedAt || Date.now();
    if (!mon.loaded && DB && DB.getAllLiqs) {
      mon.loaded = true;
      DB.getAllLiqs(Date.now() - 24 * 3600 * 1000).then(function (rows) {
        (rows || []).forEach(function (r) {
          var base = r.base || (r.pair || '').split('/')[0];
          if ((r.pair || '').split('/')[1] !== 'USDT') return;
          monAdd(r.ex, base, r.t, r.side, r.p, r.q, false);
        });
        mon.recs.sort(function (a, b) { return a.t - b.t; });
        mon.listeners.forEach(function (fn) { try { fn(null); } catch (e) {} });
      });
    }
    var sb = new Ex.ManagedSocket({
      url: BINANCE_FWS,
      buildUrl: function (u) { return u + '?streams=!forceOrder@arr'; },
      onState: function (x) { mon.state.binance = x; if (x === 'open') setTimeout(covTick, 1000); },
      onMessage: function (m) {
        var o = m && m.data && m.data.o;
        if (!o || !/USDT$/.test(o.s || '')) return;
        monAdd('binance', o.s.replace(/USDT$/, ''), +o.T, o.S === 'SELL' ? 'long' : 'short', +(o.ap || o.p), +(o.z || o.q));
      }
    });
    var ct = {};
    okxCtVals().then(function (m) { ct = m; }).catch(function () {});
    var so = new Ex.ManagedSocket({
      url: Ex.WS.okxPublic,
      onOpen: function (ws) { ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] })); },
      onState: function (x) { mon.state.okx = x; },
      pingMs: 25000, ping: function (ws) { ws.send('ping'); },
      onMessage: function (m) {
        if (!m || !m.arg || m.arg.channel !== 'liquidation-orders' || !Array.isArray(m.data)) return;
        m.data.forEach(function (d) {
          if (!/-USDT-SWAP$/.test(d.instId || '')) return;
          var cv = ct[d.instId];
          if (!cv) return;
          var base = d.instId.split('-')[0];
          (d.details || []).forEach(function (x) {
            var side = x.posSide === 'long' ? 'long' : x.posSide === 'short' ? 'short' : (x.side === 'sell' ? 'long' : 'short');
            monAdd('okx', base, +x.ts, side, +x.bkPx, +x.sz * cv);
          });
        });
      }
    });
    // Bybit 只能一個幣一個幣訂閱：訂閱成交額前 40 名
    var ybSyms = [];
    var sy = new Ex.ManagedSocket({
      url: BYBIT_LINEAR_WS,
      onOpen: function (ws) {
        for (var i = 0; i < ybSyms.length; i += 10) {
          ws.send(JSON.stringify({ op: 'subscribe', args: ybSyms.slice(i, i + 10).map(function (s) { return 'allLiquidation.' + s; }) }));
        }
      },
      onState: function (x) { mon.state.bybit = x; },
      pingMs: 20000, ping: function (ws) { ws.send(JSON.stringify({ op: 'ping' })); },
      onMessage: function (m) {
        if (!m || !m.topic || m.topic.indexOf('allLiquidation.') !== 0 || !Array.isArray(m.data)) return;
        m.data.forEach(function (d) { monAdd('bybit', String(d.s || '').replace(/USDT$/, ''), +d.T, d.S === 'Buy' ? 'long' : 'short', +d.p, +d.v); });
      }
    });
    mon.socks = [sb, so, sy];
    sb.start(); so.start();
    get(BYBIT + '/v5/market/tickers?category=linear', 300000).then(bybitList).then(function (list) {
      ybSyms = list.filter(function (t) { return /USDT$/.test(t.symbol); })
        .sort(function (a, b) { return +b.turnover24h - +a.turnover24h; }).slice(0, 40).map(function (t) { return t.symbol; });
    }).catch(function () { ybSyms = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT']; }).then(function () {
      mon.ybSyms = ybSyms.map(function (s) { return s.replace(/USDT$/, ''); });
      if (mon.on && mon.socks[2] === sy) sy.start();
    });
  }
  function monStop() {
    if (!mon.on) return;
    covTick();
    mon.on = false;
    monFlush();
    mon.socks.forEach(function (s) { s.stop(); });
    mon.socks = [];
  }

  window.Deriv = {
    PER: PER,
    RATIO_SUPPORT: RATIO_SUPPORT,
    perpCandles: perpCandles,
    oiHist: oiHist,
    ratioHist: ratioHist,
    takerHist: takerHist,
    fundingHist: fundingHist,
    coinNow: coinNow,
    market: market,
    spotCandles: spotCandles,
    coinbaseCandles: coinbaseCandles,
    fearGreed: fearGreed,
    optRatio: optRatio, optIndex: optIndex, optExpiry: optExpiry, optStrike: optStrike,
    okxLiqHist: okxLiqHist,
    liq: {
      start: monStart, stop: monStop,
      get on() { return mon.on; },
      get recs() { return mon.recs; },
      get state() { return mon.state; },
      get startedAt() { return mon.startedAt; },
      coverage: covLoad,
      onRec: function (fn) { mon.listeners.push(fn); },
      _add: monAdd
    },
    _cache: cache
  };
})();
