/* 合約資料：未平倉量（OI）與爆倉。只用公開資料，不需要帳號。
 * 用的是 USDT 永續合約（例如 BTCUSDT 永續），所以只有計價幣是 USDT 的幣才有。
 * - 未平倉量：三家都有歷史（幣安約 30 天、OKX 約 100 筆、Bybit 約 200 筆），之後每 30 秒更新一次。
 * - 爆倉：交易所只即時推送（每秒最多一筆），幣安和 Bybit 沒有公開歷史，
 *   所以爆倉紀錄從打開 App 開始累積，存在這台裝置 48 小時。OKX 會先補最近的紀錄。
 */
(function () {
  'use strict';

  var Ex = window.Exchanges;
  var DB = window.FlowDB;
  var LIST = Ex.LIST;

  var BINANCE_F = 'https://fapi.binance.com';
  var BINANCE_FWS = 'wss://fstream.binance.com/stream';
  var BYBIT_LINEAR_WS = 'wss://stream.bybit.com/v5/public/linear';
  var CTVAL_FALLBACK = { BTC: 0.01, ETH: 0.1, SOL: 1, XRP: 100, DOGE: 1000, ADA: 100, LTC: 1, BNB: 0.01 };

  var PERIOD = {
    '1m':  { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '5m':  { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '15m': { binance: '15m', okx: '15m', bybit: '15min', sec: 900 },
    '1h':  { binance: '1h',  okx: '1H',  bybit: '1h',    sec: 3600 },
    '4h':  { binance: '4h',  okx: '4H',  bybit: '4h',    sec: 14400 },
    '1d':  { binance: '1d',  okx: '1D',  bybit: '1d',    sec: 86400 },
    // 3.0 新週期：用最接近的未平倉量資料週期
    '1s':  { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '5s':  { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '15s': { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '30s': { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '3m':  { binance: '5m',  okx: '5m',  bybit: '5min',  sec: 300 },
    '30m': { binance: '30m', okx: '15m', bybit: '30min', sec: 1800 },
    '2h':  { binance: '2h',  okx: '1H',  bybit: '1h',    sec: 7200 },
    '12h': { binance: '12h', okx: '4H',  bybit: '4h',    sec: 43200 },
    '1w':  { binance: '1d',  okx: '1D',  bybit: '1d',    sec: 86400 }
  };

  var st = null;
  var liqListeners = [];

  function supported(quote) { return quote === 'USDT'; }
  function fsym(ex, base) { return ex === 'okx' ? base + '-USDT-SWAP' : base + 'USDT'; }

  function newSt(base, quote) {
    var s = { pair: base + '/' + quote, base: base, quote: quote, ok: supported(quote), liqs: [], liqSocks: [], ctVal: null,
      oi: {}, oiTf: null, oiErr: {}, oiTimer: null, liqState: {}, pending: [] };
    LIST.forEach(function (ex) { s.oi[ex] = []; s.liqState[ex] = 'idle'; });
    return s;
  }

  /* ---------- 爆倉 ---------- */
  // OKX：posSide 是被爆倉的倉位方向；單向持倉（net）時，被強制賣出代表多單爆倉
  function okxSide(x) {
    if (x.posSide === 'long') return 'long';
    if (x.posSide === 'short') return 'short';
    return x.side === 'sell' ? 'long' : 'short';
  }

  function addLiq(ex, t, side, p, q, persist) {
    if (!st || !(p > 0) || !(q > 0)) return;
    var id = st.pair + '|' + ex + '|' + t + '|' + p + '|' + q;
    if (st.liqIds[id]) return;
    st.liqIds[id] = true;
    var rec = { id: id, pair: st.pair, ex: ex, t: t, side: side, p: p, q: q, usd: p * q };
    st.liqs.push(rec);
    if (st.liqs.length > 5000) st.liqs.splice(0, st.liqs.length - 4000);
    if (persist !== false) st.pending.push(rec);
    liqListeners.forEach(function (fn) { try { fn(rec); } catch (e) {} });
  }

  function startLiqs(mine) {
    if (!mine.ok) return;
    var b = mine.base;
    // 幣安
    var sb = new Ex.ManagedSocket({
      url: BINANCE_FWS,
      buildUrl: function (u) { return u + '?streams=' + fsym('binance', b).toLowerCase() + '@forceOrder'; },
      onState: function (x) { mine.liqState.binance = x; },
      onMessage: function (m) {
        var o = m && m.data && m.data.o;
        if (!o || mine !== st) return;
        // S=SELL：多單被強制賣出（多單爆倉）
        addLiq('binance', +o.T, o.S === 'SELL' ? 'long' : 'short', +(o.ap || o.p), +(o.z || o.q));
      }
    });
    // OKX（要知道一張合約是多少幣）
    var so = new Ex.ManagedSocket({
      url: Ex.WS.okxPublic,
      onOpen: function (ws) { ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] })); },
      onState: function (x) { mine.liqState.okx = x; },
      pingMs: 25000, ping: function (ws) { ws.send('ping'); },
      onMessage: function (m) {
        if (!m || !m.arg || m.arg.channel !== 'liquidation-orders' || !Array.isArray(m.data) || mine !== st) return;
        var inst = fsym('okx', b);
        m.data.forEach(function (d) {
          if (d.instId !== inst || !mine.ctVal) return;
          (d.details || []).forEach(function (x) {
            addLiq('okx', +x.ts, okxSide(x), +x.bkPx, +x.sz * mine.ctVal);
          });
        });
      }
    });
    // Bybit
    var sy = new Ex.ManagedSocket({
      url: BYBIT_LINEAR_WS,
      onOpen: function (ws) { ws.send(JSON.stringify({ op: 'subscribe', args: ['allLiquidation.' + fsym('bybit', b)] })); },
      onState: function (x) { mine.liqState.bybit = x; },
      pingMs: 20000, ping: function (ws) { ws.send(JSON.stringify({ op: 'ping' })); },
      onMessage: function (m) {
        if (!m || !m.topic || m.topic.indexOf('allLiquidation.') !== 0 || !Array.isArray(m.data) || mine !== st) return;
        // S=Buy：多單被爆倉
        m.data.forEach(function (d) { addLiq('bybit', +d.T, d.S === 'Buy' ? 'long' : 'short', +d.p, +d.v); });
      }
    });
    mine.liqSocks = [sb, so, sy];
    mine.liqSocks.forEach(function (s) { s.start(); });

    // OKX 合約面額，以及最近的爆倉紀錄
    Ex.getJSON(Ex.REST.okx + '/api/v5/public/instruments?instType=SWAP&instId=' + fsym('okx', b)).then(function (j) {
      var d = j && j.data && j.data[0];
      if (d && +d.ctVal > 0) mine.ctVal = +d.ctVal;
    }).catch(function () {}).then(function () {
      if (!mine.ctVal && CTVAL_FALLBACK[b]) mine.ctVal = CTVAL_FALLBACK[b];
      if (!mine.ctVal || mine !== st) return;
      return Ex.getJSON(Ex.REST.okx + '/api/v5/public/liquidation-orders?instType=SWAP&instFamily=' + b + '-USDT&state=filled&limit=100').then(function (j) {
        if (!j || j.code !== '0' || !Array.isArray(j.data) || mine !== st) return;
        j.data.forEach(function (row) {
          if (row.instId && row.instId !== fsym('okx', b)) return;
          (row.details || []).forEach(function (x) {
            addLiq('okx', +x.ts, okxSide(x), +x.bkPx, +x.sz * mine.ctVal);
          });
        });
        mine.okxLiqHist = true;
      });
    }).catch(function () {});
  }

  function flushLiqs() {
    if (!st || !st.pending.length) return;
    var recs = st.pending; st.pending = [];
    DB.putLiqs(recs);
  }
  setInterval(flushLiqs, 10000);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushLiqs(); });

  function liqs(exs, fromMs, toMs) {
    if (!st) return [];
    return st.liqs.filter(function (l) { return exs.indexOf(l.ex) >= 0 && l.t >= fromMs && l.t <= toMs; });
  }

  /* ---------- 未平倉量 ---------- */
  function loadOI(tf) {
    if (!st || !st.ok) return Promise.resolve();
    var mine = st, per = PERIOD[tf] || PERIOD['15m'], b = st.base;
    mine.oiTf = tf;
    var jobs = [
      Ex.getJSON(BINANCE_F + '/futures/data/openInterestHist?symbol=' + fsym('binance', b) + '&period=' + per.binance + '&limit=500').then(function (j) {
        if (!Array.isArray(j)) throw new Error('幣安沒有這個合約');
        return j.map(function (r) { return { t: Math.floor(r.timestamp / 1000), v: +r.sumOpenInterest }; });
      }),
      Ex.getJSON(Ex.REST.okx + '/api/v5/rubik/stat/contracts/open-interest-history?instId=' + fsym('okx', b) + '&period=' + per.okx + '&limit=100').then(function (j) {
        if (!j || j.code !== '0' || !Array.isArray(j.data)) throw new Error('OKX 沒有這個合約');
        return j.data.map(function (r) { return { t: Math.floor(+r[0] / 1000), v: +r[2] }; }).reverse();
      }),
      Ex.getJSON(Ex.REST.bybit + '/v5/market/open-interest?category=linear&symbol=' + fsym('bybit', b) + '&intervalTime=' + per.bybit + '&limit=200').then(function (j) {
        if (!j || j.retCode !== 0 || !j.result || !Array.isArray(j.result.list)) throw new Error('Bybit 沒有這個合約');
        return j.result.list.map(function (r) { return { t: Math.floor(+r.timestamp / 1000), v: +r.openInterest }; }).reverse();
      })
    ];
    return Promise.all(jobs.map(function (p, i) {
      var ex = LIST[i];
      return p.then(function (rows) { if (mine === st) { mine.oi[ex] = rows; delete mine.oiErr[ex]; } },
        function (e) { if (mine === st) { mine.oi[ex] = mine.oi[ex] || []; mine.oiErr[ex] = e.kind ? e.message : (e.message || '拿不到資料'); } });
    })).then(function () {
      if (mine !== st) return;
      pollOI();
      clearInterval(mine.oiTimer);
      mine.oiTimer = setInterval(pollOI, 30000);
    });
  }

  function pushOI(ex, t, v) {
    if (!st || !(v > 0)) return;
    var arr = st.oi[ex];
    if (arr.length && arr[arr.length - 1].t >= t) return;
    arr.push({ t: t, v: v });
    if (arr.length > 3000) arr.splice(0, arr.length - 2500);
  }

  function pollOI() {
    if (!st || !st.ok || document.visibilityState === 'hidden') return;
    var mine = st, b = st.base;
    Ex.getJSON(BINANCE_F + '/fapi/v1/openInterest?symbol=' + fsym('binance', b)).then(function (j) {
      if (mine === st && j && j.openInterest) pushOI('binance', Math.floor((j.time || Date.now()) / 1000), +j.openInterest);
    }).catch(function () {});
    Ex.getJSON(Ex.REST.okx + '/api/v5/public/open-interest?instType=SWAP&instId=' + fsym('okx', b)).then(function (j) {
      var d = j && j.data && j.data[0];
      if (mine === st && d) pushOI('okx', Math.floor(+d.ts / 1000), +d.oiCcy);
    }).catch(function () {});
    Ex.getJSON(Ex.REST.bybit + '/v5/market/tickers?category=linear&symbol=' + fsym('bybit', b)).then(function (j) {
      var d = j && j.result && j.result.list && j.result.list[0];
      if (mine === st && d) pushOI('bybit', Math.floor((j.time || Date.now()) / 1000), +d.openInterest);
    }).catch(function () {});
  }

  /* 依 K 線時間對齊未平倉量（每根 K 線取收盤時最近的一筆），合併時加總。
   * 資料太短的那家不放進合併，避免曲線在中間突然跳一階。 */
  function oiForCandles(exs, times, tfSec) {
    if (!st || !st.ok) return { values: [], used: [] };
    var have = exs.filter(function (ex) { return st.oi[ex] && st.oi[ex].length; });
    if (!have.length) return { values: times.map(function () { return null; }), used: [] };
    var firsts = have.map(function (ex) { return st.oi[ex][0].t; });
    var earliest = Math.min.apply(null, firsts);
    var span = Math.max(1, (times.length ? times[times.length - 1] : earliest) - earliest);
    var used = have.filter(function (ex, i) { return exs.length === 1 || firsts[i] <= earliest + span * 0.25; });
    var ptr = {};
    used.forEach(function (ex) { ptr[ex] = 0; });
    var values = times.map(function (T) {
      var end = T + tfSec, sum = 0;
      for (var k = 0; k < used.length; k++) {
        var ex = used[k], arr = st.oi[ex];
        while (ptr[ex] + 1 < arr.length && arr[ptr[ex] + 1].t <= end) ptr[ex]++;
        if (arr[ptr[ex]].t > end) return null;
        sum += arr[ptr[ex]].v;
      }
      return sum;
    });
    return { values: values, used: used };
  }

  function stop() {
    if (!st) return;
    flushLiqs();
    st.liqSocks.forEach(function (s) { s.stop(); });
    clearInterval(st.oiTimer);
    st = null;
  }

  function setPair(base, quote) {
    var pair = base + '/' + quote;
    if (st && st.pair === pair) return;
    stop();
    var mine = newSt(base, quote);
    mine.liqIds = {};
    st = mine;
    if (!mine.ok) return;
    DB.getLiqs(pair, Date.now() - DB.KEEP_SEC * 1000).then(function (rows) {
      if (mine !== st) return;
      (rows || []).forEach(function (r) { addLiq(r.ex, r.t, r.side, r.p, r.q, false); });
      mine.liqs.sort(function (a, b) { return a.t - b.t; });
    });
    startLiqs(mine);
  }

  window.Futures = {
    supported: supported,
    setPair: setPair, stop: stop,
    get state() { return st; },
    loadOI: loadOI,
    oiForCandles: oiForCandles,
    liqs: liqs,
    onLiq: function (fn) { liqListeners.push(fn); },
    _addLiq: addLiq
  };
})();
