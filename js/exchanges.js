/* 三家交易所的公開行情：REST（歷史 K 線、行情快照）與 WebSocket（即時更新）。
 * 不需要帳號。WebSocket 不受瀏覽器跨網域（CORS）限制；REST 若被擋，會標示原因。
 */
(function () {
  'use strict';

  var LIST = ['binance', 'okx', 'bybit'];
  var NAMES = { binance: '幣安', okx: 'OKX', bybit: 'Bybit' };

  var BINANCE_REST = ['https://api.binance.com', 'https://data-api.binance.vision'];
  var OKX_REST = 'https://www.okx.com';
  var BYBIT_REST = 'https://api.bybit.com';

  var BINANCE_WS = ['wss://stream.binance.com:9443/stream', 'wss://data-stream.binance.vision/stream'];
  var OKX_WS_PUBLIC = 'wss://ws.okx.com:8443/ws/v5/public';
  var OKX_WS_BUSINESS = 'wss://ws.okx.com:8443/ws/v5/business';
  var BYBIT_WS = 'wss://stream.bybit.com/v5/public/spot';

  // 時間週期對照
  var TF = {
    '1m':  { sec: 60,    binance: '1m',  okx: '1m',  bybit: '1'   },
    '5m':  { sec: 300,   binance: '5m',  okx: '5m',  bybit: '5'   },
    '15m': { sec: 900,   binance: '15m', okx: '15m', bybit: '15'  },
    '1h':  { sec: 3600,  binance: '1h',  okx: '1H',  bybit: '60'  },
    '4h':  { sec: 14400, binance: '4h',  okx: '4H',  bybit: '240' },
    '1d':  { sec: 86400, binance: '1d',  okx: '1Dutc', bybit: 'D' }
  };

  function sym(ex, base, quote) {
    if (ex === 'okx') return base + '-' + quote;
    return base + quote;
  }
  function pairKey(base, quote) { return base + '/' + quote; }

  // 每家連線狀態，畫面會顯示
  var status = {};
  LIST.forEach(function (ex) { status[ex] = { rest: 'unknown', ws: 'idle', note: '' }; });
  var statusListeners = [];
  function setStatus(ex, patch) {
    Object.assign(status[ex], patch);
    statusListeners.forEach(function (fn) { try { fn(ex, status[ex]); } catch (e) {} });
  }

  /* ---------- REST ---------- */
  function ExError(kind, message) {
    var e = new Error(message);
    e.kind = kind; // blocked / offline / region / unlisted / http / timeout
    return e;
  }

  function getJSON(url, timeoutMs) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeoutMs || 12000);
    return fetch(url, { signal: ctrl ? ctrl.signal : undefined, cache: 'no-store' })
      .then(function (res) {
        clearTimeout(timer);
        if (res.status === 451 || res.status === 403) throw ExError('region', '交易所拒絕這個地區或網路（HTTP ' + res.status + '）');
        return res.text().then(function (t) {
          var j;
          try { j = JSON.parse(t); } catch (e) { throw ExError('http', '回應格式錯誤（HTTP ' + res.status + '）'); }
          j.__status = res.status;
          return j;
        });
      }, function (err) {
        clearTimeout(timer);
        if (err && err.name === 'AbortError') throw ExError('timeout', '連線逾時');
        if (typeof navigator !== 'undefined' && navigator.onLine === false) throw ExError('offline', '目前沒有網路');
        throw ExError('blocked', '無法連線（可能被瀏覽器的跨網域限制擋下，或網路問題）');
      });
  }

  function markRest(ex, ok, err) {
    if (ok) setStatus(ex, { rest: 'ok', note: '' });
    else if (err && (err.kind === 'blocked' || err.kind === 'region' || err.kind === 'offline' || err.kind === 'timeout'))
      setStatus(ex, { rest: err.kind, note: err.message });
  }

  function binanceGet(path) {
    var i = 0;
    function attempt() {
      return getJSON(BINANCE_REST[i] + path).catch(function (err) {
        if (err.kind !== 'unlisted' && err.kind !== 'http' && i < BINANCE_REST.length - 1) { i++; return attempt(); }
        throw err;
      });
    }
    return attempt();
  }

  /* 歷史 K 線。回傳由舊到新：[{time(秒), open, high, low, close, volume}] */
  function fetchCandles(ex, base, quote, tf, limit) {
    limit = limit || 500;
    var t = TF[tf];
    var p;
    if (ex === 'binance') {
      p = binanceGet('/api/v3/klines?symbol=' + sym(ex, base, quote) + '&interval=' + t.binance + '&limit=' + Math.min(limit, 1000))
        .then(function (j) {
          if (!Array.isArray(j)) throw ExError('unlisted', '幣安沒有這個交易對');
          return j.map(function (k) {
            // k[9]：主動買入量（taker buy），用來算 Delta
            return { time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5], buyVol: k[9] !== undefined ? +k[9] : undefined };
          });
        });
    } else if (ex === 'okx') {
      var inst = sym(ex, base, quote);
      var url = OKX_REST + '/api/v5/market/candles?instId=' + inst + '&bar=' + t.okx + '&limit=300';
      var parse = function (j) {
        if (!j || j.code !== '0' || !Array.isArray(j.data)) throw ExError('unlisted', 'OKX 沒有這個交易對');
        return j.data.map(function (k) {
          return { time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] };
        });
      };
      p = getJSON(url).then(parse).then(function (first) {
        // OKX 一次最多 300 根，不夠就再往前拿一次
        if (first.length < 300 || limit <= 300) return first;
        var oldest = first[first.length - 1].time * 1000;
        return getJSON(OKX_REST + '/api/v5/market/history-candles?instId=' + inst + '&bar=' + t.okx + '&limit=' + Math.min(100, limit - 300) + '&after=' + oldest)
          .then(parse).then(function (more) { return first.concat(more); }, function () { return first; });
      }).then(function (rows) { return rows.reverse(); });
    } else {
      p = getJSON(BYBIT_REST + '/v5/market/kline?category=spot&symbol=' + sym(ex, base, quote) + '&interval=' + t.bybit + '&limit=' + Math.min(limit, 1000))
        .then(function (j) {
          if (!j || j.retCode !== 0 || !j.result || !Array.isArray(j.result.list) || !j.result.list.length)
            throw ExError('unlisted', 'Bybit 沒有這個交易對');
          return j.result.list.map(function (k) {
            return { time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] };
          }).reverse();
        });
    }
    return p.then(function (rows) {
      markRest(ex, true);
      // 去重並排序
      var map = {};
      rows.forEach(function (r) { map[r.time] = r; });
      return Object.keys(map).map(Number).sort(function (a, b) { return a - b; }).map(function (k) { return map[k]; });
    }, function (err) { markRest(ex, false, err); throw err; });
  }

  /* 行情快照（開 App 時先填一次，之後靠 WebSocket 更新） */
  function fetchTickers(ex, pairs) {
    if (!pairs.length) return Promise.resolve({});
    var p;
    if (ex === 'binance') {
      // 一次查多個；若其中有幣安沒有的幣，整批會失敗，所以失敗時改成一個一個查
      var syms = pairs.map(function (pr) { return sym(ex, pr.base, pr.quote); });
      var one = function (pr) {
        return binanceGet('/api/v3/ticker/24hr?symbol=' + sym(ex, pr.base, pr.quote)).then(function (j) {
          return j && j.lastPrice ? [j] : [];
        }, function (err) { if (err.kind === 'blocked' || err.kind === 'region') throw err; return []; });
      };
      p = binanceGet('/api/v3/ticker/24hr?symbols=' + encodeURIComponent(JSON.stringify(syms)))
        .then(function (j) {
          if (Array.isArray(j)) return j;
          return Promise.all(pairs.map(one)).then(function (arr) { return [].concat.apply([], arr); });
        })
        .then(function (arr) {
          var out = {};
          arr.forEach(function (t) {
            var pr = pairs.find(function (x) { return sym(ex, x.base, x.quote) === t.symbol; });
            if (pr) out[pairKey(pr.base, pr.quote)] = { last: +t.lastPrice, changePct: +t.priceChangePercent };
          });
          return out;
        });
    } else if (ex === 'okx') {
      p = getJSON(OKX_REST + '/api/v5/market/tickers?instType=SPOT').then(function (j) {
        if (!j || j.code !== '0') throw ExError('http', 'OKX 回應錯誤');
        var out = {};
        j.data.forEach(function (t) {
          var pr = pairs.find(function (x) { return sym(ex, x.base, x.quote) === t.instId; });
          if (pr) out[pairKey(pr.base, pr.quote)] = okxTicker(t);
        });
        return out;
      });
    } else {
      p = getJSON(BYBIT_REST + '/v5/market/tickers?category=spot').then(function (j) {
        if (!j || j.retCode !== 0) throw ExError('http', 'Bybit 回應錯誤');
        var out = {};
        j.result.list.forEach(function (t) {
          var pr = pairs.find(function (x) { return sym(ex, x.base, x.quote) === t.symbol; });
          if (pr) out[pairKey(pr.base, pr.quote)] = { last: +t.lastPrice, changePct: +t.price24hPcnt * 100 };
        });
        return out;
      });
    }
    return p.then(function (r) { markRest(ex, true); return r; }, function (err) { markRest(ex, false, err); throw err; });
  }

  function okxTicker(t) {
    var last = +t.last, open = +t.open24h;
    return { last: last, changePct: open ? (last - open) / open * 100 : 0 };
  }

  /* ---------- WebSocket：自動重連 ---------- */
  function ManagedSocket(opts) {
    this.opts = opts;
    this.ws = null;
    this.stopped = true;
    this.retry = 0;
    this.urlIndex = 0;
    this._onVis = this._onVis.bind(this);
  }
  ManagedSocket.prototype.start = function () {
    this.stopped = false;
    document.addEventListener('visibilitychange', this._onVis);
    window.addEventListener('online', this._onVis);
    this._connect();
  };
  ManagedSocket.prototype.stop = function () {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this._onVis);
    window.removeEventListener('online', this._onVis);
    clearTimeout(this.reTimer); clearInterval(this.pingTimer);
    if (this.ws) { try { this.ws.onclose = null; this.ws.close(); } catch (e) {} }
    this.ws = null;
    if (this.opts.onState) this.opts.onState('idle');
  };
  ManagedSocket.prototype._onVis = function () {
    // iPhone 切到背景會斷線，回到前景時立刻重連
    if (document.visibilityState === 'visible' && !this.stopped && (!this.ws || this.ws.readyState > 1)) {
      clearTimeout(this.reTimer);
      this.retry = 0;
      this._connect();
    }
  };
  ManagedSocket.prototype._connect = function () {
    var self = this, o = this.opts;
    var urls = Array.isArray(o.url) ? o.url : [o.url];
    var url = typeof o.buildUrl === 'function' ? o.buildUrl(urls[this.urlIndex % urls.length]) : urls[this.urlIndex % urls.length];
    clearInterval(this.pingTimer);
    if (o.onState) o.onState('connecting');
    var ws;
    try { ws = new WebSocket(url); } catch (e) { return this._schedule(); }
    this.ws = ws;
    var opened = false;
    ws.onopen = function () {
      opened = true;
      self.retry = 0;
      if (o.onState) o.onState('open');
      if (o.onOpen) o.onOpen(ws);
      if (o.pingMs && o.ping) self.pingTimer = setInterval(function () { try { o.ping(ws); } catch (e) {} }, o.pingMs);
    };
    ws.onmessage = function (ev) {
      if (ev.data === 'pong') return;
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      o.onMessage(msg, ws);
    };
    ws.onerror = function () {};
    ws.onclose = function () {
      clearInterval(self.pingTimer);
      if (self.stopped) return;
      if (!opened) self.urlIndex++; // 換備用網址
      if (o.onState) o.onState('closed');
      self._schedule();
    };
  };
  ManagedSocket.prototype._schedule = function () {
    var self = this;
    if (this.stopped) return;
    var wait = Math.min(30000, 1000 * Math.pow(2, this.retry++));
    clearTimeout(this.reTimer);
    this.reTimer = setTimeout(function () {
      if (document.visibilityState === 'hidden') return; // 背景時不重連，等回前景
      self._connect();
    }, wait);
  };

  /* 即時行情：三家各一條連線，訂閱清單裡所有幣 */
  function TickerFeed(onTicker) {
    this.onTicker = onTicker;
    this.sockets = {};
    this.pairs = [];
  }
  TickerFeed.prototype.setPairs = function (pairs) {
    var key = JSON.stringify(pairs);
    if (key === this._key) return;
    this._key = key;
    this.pairs = pairs.slice();
    this.stop();
    if (!pairs.length) return;
    var self = this;
    var find = function (ex, s) { return self.pairs.find(function (p) { return sym(ex, p.base, p.quote) === s; }); };

    // 幣安
    this.sockets.binance = new ManagedSocket({
      url: BINANCE_WS,
      buildUrl: function (u) { return u + '?streams=' + pairs.map(function (p) { return sym('binance', p.base, p.quote).toLowerCase() + '@ticker'; }).join('/'); },
      onState: function (s) { setStatus('binance', { ws: s }); },
      onMessage: function (m) {
        var d = m && m.data;
        if (!d || d.e !== '24hrTicker') return;
        var p = find('binance', d.s);
        if (p) self.onTicker('binance', pairKey(p.base, p.quote), { last: +d.c, changePct: +d.P });
      }
    });
    // OKX
    this.sockets.okx = new ManagedSocket({
      url: OKX_WS_PUBLIC,
      onState: function (s) { setStatus('okx', { ws: s }); },
      onOpen: function (ws) {
        ws.send(JSON.stringify({ op: 'subscribe', args: pairs.map(function (p) { return { channel: 'tickers', instId: sym('okx', p.base, p.quote) }; }) }));
      },
      pingMs: 25000, ping: function (ws) { ws.send('ping'); },
      onMessage: function (m) {
        if (!m || !m.arg || m.arg.channel !== 'tickers' || !Array.isArray(m.data)) return;
        m.data.forEach(function (t) {
          var p = find('okx', t.instId);
          if (p) self.onTicker('okx', pairKey(p.base, p.quote), okxTicker(t));
        });
      }
    });
    // Bybit（一次訂閱最多 10 個，分批送）
    this.sockets.bybit = new ManagedSocket({
      url: BYBIT_WS,
      onState: function (s) { setStatus('bybit', { ws: s }); },
      onOpen: function (ws) {
        var args = pairs.map(function (p) { return 'tickers.' + sym('bybit', p.base, p.quote); });
        for (var i = 0; i < args.length; i += 10) ws.send(JSON.stringify({ op: 'subscribe', args: args.slice(i, i + 10) }));
      },
      pingMs: 20000, ping: function (ws) { ws.send(JSON.stringify({ op: 'ping' })); },
      onMessage: function (m) {
        if (!m || !m.topic || m.topic.indexOf('tickers.') !== 0 || !m.data) return;
        var t = m.data;
        var p = find('bybit', t.symbol);
        if (p) self.onTicker('bybit', pairKey(p.base, p.quote), { last: +t.lastPrice, changePct: +t.price24hPcnt * 100 });
      }
    });
    Object.keys(this.sockets).forEach(function (k) { self.sockets[k].start(); });
  };
  TickerFeed.prototype.stop = function () {
    var s = this.sockets;
    Object.keys(s).forEach(function (k) { s[k].stop(); });
    this.sockets = {};
  };
  TickerFeed.prototype.restart = function () { var p = this.pairs; this._key = null; this.setPairs(p); };

  /* 即時 K 線：一家一條連線，只看目前圖上那個幣 */
  function klineStream(ex, base, quote, tf, onCandle) {
    var t = TF[tf], s = sym(ex, base, quote);
    var sock;
    if (ex === 'binance') {
      sock = new ManagedSocket({
        url: BINANCE_WS,
        buildUrl: function (u) { return u + '?streams=' + s.toLowerCase() + '@kline_' + t.binance; },
        onMessage: function (m) {
          var k = m && m.data && m.data.k;
          if (!k) return;
          onCandle({ time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v, buyVol: k.V !== undefined ? +k.V : undefined });
        }
      });
    } else if (ex === 'okx') {
      sock = new ManagedSocket({
        url: OKX_WS_BUSINESS,
        onOpen: function (ws) { ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'candle' + t.okx, instId: s }] })); },
        pingMs: 25000, ping: function (ws) { ws.send('ping'); },
        onMessage: function (m) {
          if (!m || !m.arg || !Array.isArray(m.data)) return;
          m.data.forEach(function (k) {
            onCandle({ time: Math.floor(+k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] });
          });
        }
      });
    } else {
      sock = new ManagedSocket({
        url: BYBIT_WS,
        onOpen: function (ws) { ws.send(JSON.stringify({ op: 'subscribe', args: ['kline.' + t.bybit + '.' + s] })); },
        pingMs: 20000, ping: function (ws) { ws.send(JSON.stringify({ op: 'ping' })); },
        onMessage: function (m) {
          if (!m || !m.topic || m.topic.indexOf('kline.') !== 0 || !Array.isArray(m.data)) return;
          m.data.forEach(function (k) {
            onCandle({ time: Math.floor(+k.start / 1000), open: +k.open, high: +k.high, low: +k.low, close: +k.close, volume: +k.volume });
          });
        }
      });
    }
    sock.start();
    return { close: function () { sock.stop(); } };
  }

  /* 合併三家：價格用主要交易所（幣安優先），成交量三家加總。
   * 只取三家都有資料的時間範圍，避免前段成交量少算。 */
  function combine(byEx, order) {
    order = order || LIST;
    var avail = order.filter(function (ex) { return byEx[ex] && byEx[ex].length; });
    if (!avail.length) return { candles: [], main: null, used: [] };
    var main = avail[0];
    var start = Math.max.apply(null, avail.map(function (ex) { return byEx[ex][0].time; }));
    var volMaps = {};
    avail.forEach(function (ex) {
      var m = {};
      byEx[ex].forEach(function (c) { m[c.time] = c.volume; });
      volMaps[ex] = m;
    });
    var candles = byEx[main].filter(function (c) { return c.time >= start; }).map(function (c) {
      var v = 0, parts = {};
      avail.forEach(function (ex) {
        var x = volMaps[ex][c.time];
        if (typeof x === 'number') { v += x; parts[ex] = x; }
      });
      var out = { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: v, parts: parts };
      // 幣安的主動買入比例（合併圖沒有逐筆資料時，用來估算 Delta）
      if (main === 'binance' && c.buyVol !== undefined && c.volume > 0) out.buyRatio = c.buyVol / c.volume;
      return out;
    });
    return { candles: candles, main: main, used: avail };
  }

  window.Exchanges = {
    LIST: LIST, NAMES: NAMES, TF: TF,
    sym: sym, pairKey: pairKey,
    status: status,
    onStatus: function (fn) { statusListeners.push(fn); },
    fetchCandles: fetchCandles,
    fetchTickers: fetchTickers,
    TickerFeed: TickerFeed,
    klineStream: klineStream,
    combine: combine,
    ManagedSocket: ManagedSocket,
    getJSON: getJSON,
    binanceGet: binanceGet,
    WS: { binance: BINANCE_WS, okxPublic: OKX_WS_PUBLIC, okxBusiness: OKX_WS_BUSINESS, bybitSpot: BYBIT_WS },
    REST: { okx: OKX_REST, bybit: BYBIT_REST }
  };
})();
