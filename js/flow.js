/* 訂單流引擎：收集目前這個幣在三家交易所的逐筆成交，
 * 依「每分鐘 × 每個價位」統計主動買量與主動賣量（足跡圖、Delta 的來源），
 * 同時保留大單與最近成交明細。
 *
 * 資料完整性：
 * - 每家交易所記錄「哪些時間段的成交已經完整收到」（cov）。
 * - 即時連線收到的成交一定算；補歷史時只補沒收過的時間段，所以不會重複計算。
 * - 一根 K 線所有時間都收齊，才算「完整」；沒收齊的會標示出來。
 */
(function () {
  'use strict';

  var Ex = window.Exchanges;
  var DB = window.FlowDB;
  var LIST = Ex.LIST;
  var KEEP_SEC = DB.KEEP_SEC;
  var BACK_WINDOW_MS = 6 * 3600 * 1000; // 最多往回補 6 小時（實際能補多少看交易所限制）
  var TOP_BIG = 20;                      // 每分鐘每家保留最大的 20 筆，用來畫大單泡泡

  /* ---------- 小工具 ---------- */
  function niceStep(x) {
    if (!(x > 0) || !isFinite(x)) return 1;
    var e = Math.pow(10, Math.floor(Math.log10(x)));
    var m = x / e;
    var n = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    return +(n * e).toPrecision(12);
  }
  // 比 base 大的「好看倍數」：1,2,5,10,20,25,50,100...
  function niceMultiple(base, want) {
    var mults = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 50000, 100000];
    for (var i = 0; i < mults.length; i++) if (base * mults[i] >= want) return mults[i];
    return mults[mults.length - 1];
  }
  function decimalsOf(step) {
    var s = String(step);
    if (s.indexOf('e-') > 0) return parseInt(s.split('e-')[1], 10);
    var d = s.split('.')[1];
    return d ? d.length : 0;
  }

  /* 已收齊的時間段（毫秒），自動合併 */
  function Cov(list) { this.s = []; var self = this; (list || []).forEach(function (r) { self.add(r[0], r[1]); }); }
  Cov.prototype.add = function (a, b) {
    if (!(b > a)) return;
    var s = this.s, out = [], placed = false;
    for (var i = 0; i < s.length; i++) {
      var r = s[i];
      if (r[1] < a) out.push(r);
      else if (r[0] > b) { if (!placed) { out.push([a, b]); placed = true; } out.push(r); }
      else { a = Math.min(a, r[0]); b = Math.max(b, r[1]); }
    }
    if (!placed) out.push([a, b]);
    this.s = out;
  };
  Cov.prototype.contains = function (t) {
    var s = this.s;
    for (var i = s.length - 1; i >= 0; i--) { if (s[i][0] <= t && t <= s[i][1]) return true; if (s[i][1] < t) return false; }
    return false;
  };
  Cov.prototype.covers = function (a, b) {
    var s = this.s;
    for (var i = 0; i < s.length; i++) if (s[i][0] <= a && s[i][1] >= b) return true;
    return false;
  };
  Cov.prototype.gaps = function (a, b) {
    var out = [], cur = a;
    this.s.forEach(function (r) {
      if (r[1] < cur || r[0] > b) return;
      if (r[0] > cur) out.push([cur, Math.min(r[0], b)]);
      cur = Math.max(cur, r[1]);
    });
    if (cur < b) out.push([cur, b]);
    return out;
  };
  Cov.prototype.prune = function (before) {
    this.s = this.s.filter(function (r) { return r[1] > before; }).map(function (r) { return [Math.max(r[0], before), r[1]]; });
  };
  Cov.prototype.first = function () { return this.s.length ? this.s[0][0] : null; };

  /* ---------- 狀態 ---------- */
  var st = null;         // 目前這個幣的資料
  var listeners = [];    // 每筆成交
  var ver = 0;           // 資料版本（有新成交就 +1）
  var flushTimer = null;

  function newExState() {
    return { mins: new Map(), cov: new Cov(), live: null, sock: null, backfilling: false, ws: 'idle', note: '', restOk: null };
  }

  function emptyRec(m) { return { m: m, lv: new Map(), buy: 0, sell: 0, n: 0, hi: -Infinity, lo: Infinity, big: [], dirty: true, ver: 0 }; }

  function liveCovers(es, t) { return es.live && es.live.first !== null && t >= es.live.first; }

  function addTrade(ex, t, p, q, side, isLive) {
    if (!st || !(p > 0) || !(q > 0) || !isFinite(t)) return;
    var es = st.ex[ex];
    if (!st.tick) setTick(niceStep(p / 20000));
    var m = Math.floor(t / 60000) * 60;
    var rec = es.mins.get(m);
    if (!rec) { rec = emptyRec(m); es.mins.set(m, rec); }
    var idx = Math.round(p / st.tick);
    var lv = rec.lv.get(idx);
    if (!lv) { lv = [0, 0]; rec.lv.set(idx, lv); }
    if (side > 0) { lv[0] += q; rec.buy += q; } else { lv[1] += q; rec.sell += q; }
    rec.n++;
    if (p > rec.hi) rec.hi = p;
    if (p < rec.lo) rec.lo = p;
    var nv = p * q;
    if (rec.big.length < TOP_BIG) rec.big.push([t, p, q, side]);
    else {
      var mi = 0;
      for (var i = 1; i < rec.big.length; i++) if (rec.big[i][1] * rec.big[i][2] < rec.big[mi][1] * rec.big[mi][2]) mi = i;
      if (nv > rec.big[mi][1] * rec.big[mi][2]) rec.big[mi] = [t, p, q, side];
    }
    rec.dirty = true;
    rec.ver = ++ver;
    if (isLive) {
      // 大單門檻用的樣本
      var smp = st.samples;
      if (smp.length < 4000) smp.push(nv); else smp[(st.sampleI++) % 4000] = nv;
      var tr = { t: t, ex: ex, p: p, q: q, s: side };
      st.tape.push(tr);
      if (st.tape.length > 400) st.tape.splice(0, st.tape.length - 300);
      for (var j = 0; j < listeners.length; j++) { try { listeners[j](tr); } catch (e) {} }
    }
  }

  function setTick(tick) {
    st.tick = tick;
    st.dec = decimalsOf(tick);
    DB.putMeta('tick|' + st.pair, tick);
  }

  /* ---------- 即時成交連線 ---------- */
  function startLive(ex) {
    var es = st.ex[ex], pair = st.pair, base = st.base, quote = st.quote;
    var s = Ex.sym(ex, base, quote);
    var mine = st;
    function onOpen() { es.live = { first: null, last: null, opened: Date.now() }; es.ws = 'open'; scheduleNoTradeBackfill(ex, mine); }
    function onState(state) {
      if (mine !== st) return;
      es.ws = state;
      if (state === 'closed' || state === 'idle') closeLive(ex);
    }
    function got(t, p, q, side) {
      if (mine !== st) return;
      if (!es.live) es.live = { first: null, last: null, opened: Date.now() };
      if (es.live.first === null) { es.live.first = t; es.live.last = t; addTrade(ex, t, p, q, side, true); runBackfill(ex); return; }
      if (t < es.live.first) es.live.first = t;
      if (t > es.live.last) es.live.last = t;
      addTrade(ex, t, p, q, side, true);
    }
    var sock;
    if (ex === 'binance') {
      sock = new Ex.ManagedSocket({
        url: Ex.WS.binance,
        buildUrl: function (u) { return u + '?streams=' + s.toLowerCase() + '@aggTrade'; },
        onOpen: onOpen, onState: onState,
        onMessage: function (m) {
          var d = m && m.data;
          if (!d || d.e !== 'aggTrade') return;
          got(+d.T, +d.p, +d.q, d.m ? -1 : 1);
        }
      });
    } else if (ex === 'okx') {
      sock = new Ex.ManagedSocket({
        url: Ex.WS.okxPublic,
        onOpen: function (ws) { onOpen(); ws.send(JSON.stringify({ op: 'subscribe', args: [{ channel: 'trades', instId: s }] })); },
        onState: onState,
        pingMs: 25000, ping: function (ws) { ws.send('ping'); },
        onMessage: function (m) {
          if (!m || !m.arg || m.arg.channel !== 'trades' || !Array.isArray(m.data)) return;
          m.data.forEach(function (d) { got(+d.ts, +d.px, +d.sz, d.side === 'buy' ? 1 : -1); });
        }
      });
    } else {
      sock = new Ex.ManagedSocket({
        url: Ex.WS.bybitSpot,
        onOpen: function (ws) { onOpen(); ws.send(JSON.stringify({ op: 'subscribe', args: ['publicTrade.' + s] })); },
        onState: onState,
        pingMs: 20000, ping: function (ws) { ws.send(JSON.stringify({ op: 'ping' })); },
        onMessage: function (m) {
          if (!m || !m.topic || m.topic.indexOf('publicTrade.') !== 0 || !Array.isArray(m.data)) return;
          m.data.forEach(function (d) { got(+d.T, +d.p, +d.v, d.S === 'Buy' ? 1 : -1); });
        }
      });
    }
    es.sock = sock;
    sock.start();
    void pair;
  }

  function closeLive(ex) {
    var es = st && st.ex[ex];
    if (!es || !es.live) return;
    if (es.live.first !== null && es.live.last !== null) es.cov.add(es.live.first, es.live.last);
    es.live = null;
    saveCov(ex);
  }

  // 冷門幣可能好幾秒都沒有成交；等 8 秒還沒收到就先補歷史
  function scheduleNoTradeBackfill(ex, mine) {
    setTimeout(function () {
      if (mine !== st) return;
      var es = st.ex[ex];
      if (es.live && es.live.first === null) runBackfill(ex, Date.now() - 5000);
    }, 8000);
  }

  /* ---------- 補歷史成交 ---------- */
  function acceptBack(es, t) { return !es.cov.contains(t) && !liveCovers(es, t); }

  function runBackfill(ex, endOverride) {
    var es = st.ex[ex];
    if (es.backfilling) return;
    var mine = st;
    var end = endOverride || (es.live && es.live.first) || Date.now();
    var start = Math.max(Date.now() - BACK_WINDOW_MS, Date.now() - KEEP_SEC * 1000);
    var gaps = es.cov.gaps(start, end).reverse(); // 先補最近的
    if (!gaps.length) return;
    es.backfilling = true;
    var budget = { binance: 60, okx: 40, bybit: 1 }[ex];
    var chain = Promise.resolve();
    gaps.forEach(function (g) {
      chain = chain.then(function () {
        if (mine !== st || budget <= 0) return;
        return fillGap(ex, g[0], g[1], function () { return --budget >= 0; }, mine);
      });
    });
    chain.catch(function () {}).then(function () {
      if (mine !== st) return;
      es.backfilling = false;
      saveCov(ex);
      ver++;
    });
  }

  function fillGap(ex, a, b, spend, mine) {
    var es = mine.ex[ex], s = Ex.sym(ex, mine.base, mine.quote);
    var oldest = b;
    function done(reachedStart) {
      var from = reachedStart ? a : oldest;
      if (b > from) es.cov.add(from, b);
    }
    function take(t, p, q, side) {
      if (t >= a && t < b && acceptBack(es, t)) addTrade(ex, t, p, q, side, false);
    }
    if (ex === 'binance') {
      // 先拿 b 之前最後一分鐘的成交找到編號，再用編號往前一頁一頁補
      if (!spend()) return Promise.resolve();
      return Ex.binanceGet('/api/v3/aggTrades?symbol=' + s + '&startTime=' + Math.max(a, b - 60000) + '&endTime=' + (b - 1) + '&limit=1000')
        .then(function (arr) {
          if (!Array.isArray(arr)) throw new Error('bad');
          es.restOk = true;
          var fwd = function (rows) {
            rows.forEach(function (d) { take(+d.T, +d.p, +d.q, d.m ? -1 : 1); });
            if (rows.length === 1000 && +rows[rows.length - 1].T < b && spend()) {
              return Ex.binanceGet('/api/v3/aggTrades?symbol=' + s + '&fromId=' + (rows[rows.length - 1].a + 1) + '&limit=1000').then(fwd);
            }
          };
          var firstId = arr.length ? arr[0].a : null;
          if (arr.length) oldest = Math.min(oldest, +arr[0].T);
          else oldest = Math.max(a, b - 60000);
          return Promise.resolve(fwd(arr)).then(function () {
            if (firstId === null) {
              // 這一分鐘沒有成交：改從 a 開始的時間窗找
              done(b - 60000 <= a);
              return;
            }
            var back = function (fromId) {
              if (oldest <= a || fromId <= 0 || !spend()) return done(oldest <= a);
              var from = Math.max(0, fromId - 1000);
              return Ex.binanceGet('/api/v3/aggTrades?symbol=' + s + '&fromId=' + from + '&limit=' + (fromId - from)).then(function (rows) {
                if (!Array.isArray(rows) || !rows.length) return done(false);
                rows.forEach(function (d) { take(+d.T, +d.p, +d.q, d.m ? -1 : 1); });
                oldest = Math.min(oldest, +rows[0].T);
                if (oldest <= a) return done(true);
                return back(rows[0].a);
              });
            };
            return back(firstId);
          });
        }).catch(function () { es.restOk = false; done(false); });
    }
    if (ex === 'okx') {
      var page = function (url) {
        if (!spend()) return Promise.resolve(done(false));
        return Ex.getJSON(url).then(function (j) {
          if (!j || j.code !== '0' || !Array.isArray(j.data)) throw new Error('bad');
          es.restOk = true;
          var rows = j.data;
          if (!rows.length) return done(true);
          var minId = null;
          rows.forEach(function (d) {
            take(+d.ts, +d.px, +d.sz, d.side === 'buy' ? 1 : -1);
            oldest = Math.min(oldest, +d.ts);
            if (minId === null || +d.tradeId < +minId) minId = d.tradeId;
          });
          if (oldest <= a) return done(true);
          if (rows.length < 100) return done(true);
          return page(Ex.REST.okx + '/api/v5/market/history-trades?instId=' + s + '&type=1&after=' + minId + '&limit=100');
        });
      };
      return page(Ex.REST.okx + '/api/v5/market/history-trades?instId=' + s + '&type=2&after=' + b + '&limit=100')
        .catch(function () { es.restOk = false; done(false); });
    }
    // Bybit 現貨只提供最近 60 筆
    if (!spend()) return Promise.resolve();
    return Ex.getJSON(Ex.REST.bybit + '/v5/market/recent-trade?category=spot&symbol=' + s + '&limit=60').then(function (j) {
      if (!j || j.retCode !== 0 || !j.result || !Array.isArray(j.result.list)) throw new Error('bad');
      es.restOk = true;
      var rows = j.result.list;
      rows.forEach(function (d) { take(+d.time, +d.price, +d.size, d.side === 'Buy' ? 1 : -1); oldest = Math.min(oldest, +d.time); });
      // 只有在拿到的最舊一筆早於缺口結尾時，才知道這段是完整的
      if (rows.length && oldest < b) done(oldest <= a);
    }).catch(function () { es.restOk = false; });
  }

  /* ---------- 存檔 ---------- */
  function saveCov(ex) {
    if (!st) return;
    var es = st.ex[ex];
    var cut = (Date.now() / 1000 - KEEP_SEC) * 1000;
    es.cov.prune(cut);
    DB.putMeta('cov|' + st.pair + '|' + ex, es.cov.s);
  }

  function flush() {
    if (!st) return Promise.resolve();
    var recs = [];
    var pair = st.pair, tick = st.tick;
    LIST.forEach(function (ex) {
      st.ex[ex].mins.forEach(function (r) {
        if (!r.dirty) return;
        r.dirty = false;
        var px = [], b = [], s = [];
        r.lv.forEach(function (v, k) { px.push(k); b.push(v[0]); s.push(v[1]); });
        recs.push({ id: pair + '|' + ex + '|' + r.m, pair: pair, ex: ex, m: r.m, tick: tick, px: px, b: b, s: s,
          buy: r.buy, sell: r.sell, n: r.n, hi: r.hi, lo: r.lo, big: r.big });
      });
      // 目前還開著的即時連線，也先把已收到的部分記下來（萬一 App 被關掉）
      var es = st.ex[ex];
      if (es.live && es.live.first !== null) {
        var c = new Cov(es.cov.s); c.add(es.live.first, es.live.last);
        DB.putMeta('cov|' + pair + '|' + ex, c.s);
      }
    });
    return DB.putMinutes(recs);
  }

  function pruneMem() {
    if (!st) return;
    var cut = Math.floor(Date.now() / 1000) - KEEP_SEC;
    LIST.forEach(function (ex) {
      var es = st.ex[ex];
      es.mins.forEach(function (r, m) { if (m < cut) es.mins.delete(m); });
      es.cov.prune(cut * 1000);
    });
  }

  /* ---------- 切換幣種 ---------- */
  function stop() {
    if (!st) return Promise.resolve();
    var old = st;
    LIST.forEach(function (ex) { if (old.ex[ex].sock) old.ex[ex].sock.stop(); closeLive(ex); });
    var p = flush();
    st = null;
    return p;
  }

  function setPair(base, quote) {
    var pair = base + '/' + quote;
    if (st && st.pair === pair) return st.ready;
    stop();
    var mine = {
      pair: pair, base: base, quote: quote, tick: 0, dec: 2,
      ex: {}, tape: [], samples: [], sampleI: 0, loaded: false
    };
    LIST.forEach(function (ex) { mine.ex[ex] = newExState(); });
    st = mine;
    var since = Math.floor(Date.now() / 1000) - KEEP_SEC;
    mine.ready = Promise.all([
      DB.getMeta('tick|' + pair),
      DB.getMinutes(pair, since),
      Promise.all(LIST.map(function (ex) { return DB.getMeta('cov|' + pair + '|' + ex); }))
    ]).then(function (r) {
      if (mine !== st) return;
      var tick = r[0];
      if (tick) { mine.tick = tick; mine.dec = decimalsOf(tick); }
      (r[1] || []).forEach(function (d) {
        if (!mine.ex[d.ex]) return;
        var rec = emptyRec(d.m);
        var scale = (d.tick && mine.tick && d.tick !== mine.tick) ? d.tick / mine.tick : 1;
        for (var i = 0; i < d.px.length; i++) {
          var k = scale === 1 ? d.px[i] : Math.round(d.px[i] * scale);
          var lv = rec.lv.get(k) || [0, 0];
          lv[0] += d.b[i]; lv[1] += d.s[i];
          rec.lv.set(k, lv);
        }
        rec.buy = d.buy; rec.sell = d.sell; rec.n = d.n; rec.hi = d.hi; rec.lo = d.lo; rec.big = d.big || [];
        rec.dirty = false; rec.ver = ++ver;
        mine.ex[d.ex].mins.set(d.m, rec);
      });
      LIST.forEach(function (ex, i) { if (Array.isArray(r[2][i])) mine.ex[ex].cov = new Cov(r[2][i]); });
      mine.loaded = true;
      ver++;
    }).catch(function () { mine.loaded = true; }).then(function () {
      if (mine !== st) return;
      LIST.forEach(function (ex) { startLive(ex); });
    });
    return mine.ready;
  }

  /* ---------- 給圖表用：依 K 線週期彙總 ---------- */
  // exs: 要合計的交易所；tfSec：K 線秒數。回傳物件會記住上次算過的結果，只重算有變動的 K 線。
  function Agg(exs, tfSec) {
    this.exs = exs; this.tf = tfSec; this.pair = st ? st.pair : null;
    this.c = new Map(); this.ver = -1; this.vers = new Map();
  }
  Agg.prototype.refresh = function () {
    if (!st || st.pair !== this.pair) { this.c = new Map(); return this; }
    this._effCov();
    if (this.ver === ver) { this._fullLast(); return this; }
    var self = this, tf = this.tf;
    var dirty = new Set();
    this.exs.forEach(function (ex) {
      st.ex[ex].mins.forEach(function (r, m) {
        var key = ex + m;
        if (self.vers.get(key) !== r.ver) { self.vers.set(key, r.ver); dirty.add(Math.floor(m / tf) * tf); }
      });
    });
    dirty.forEach(function (start) { self.c.set(start, self._build(start)); });
    this.ver = ver;
    this._fullLast();
    return this;
  };
  Agg.prototype._build = function (start) {
    var tf = this.tf, out = { start: start, lv: new Map(), buy: 0, sell: 0, n: 0, big: [], full: false, poc: null };
    this.exs.forEach(function (ex) {
      var mins = st.ex[ex].mins;
      for (var m = start; m < start + tf; m += 60) {
        var r = mins.get(m);
        if (!r) continue;
        out.buy += r.buy; out.sell += r.sell; out.n += r.n;
        r.lv.forEach(function (v, k) {
          var lv = out.lv.get(k);
          if (!lv) { lv = [0, 0]; out.lv.set(k, lv); }
          lv[0] += v[0]; lv[1] += v[1];
        });
        for (var i = 0; i < r.big.length; i++) out.big.push([r.big[i][0], r.big[i][1], r.big[i][2], r.big[i][3], ex]);
      }
    });
    var best = -1;
    out.lv.forEach(function (v, k) { if (v[0] + v[1] > best) { best = v[0] + v[1]; out.poc = k; } });
    out.full = this._isFull(start);
    return out;
  };
  Agg.prototype._effCov = function () {
    var now = Date.now(), out = {};
    this.act = activeExs(this.exs);
    this.act.forEach(function (ex) {
      var es = st.ex[ex], c = new Cov(es.cov.s);
      if (es.live && es.live.first !== null) c.add(es.live.first, Math.max(es.live.last, now - 2000));
      out[ex] = c;
    });
    this.eff = out;
    this.effAt = now;
  };
  Agg.prototype._isFull = function (start) {
    if (!this.eff || Date.now() - this.effAt > 1000) this._effCov();
    if (!this.act.length) return false;
    var a = start * 1000, end = Math.min((start + this.tf) * 1000, Date.now() - 2000);
    if (end <= a) return false;
    var eff = this.eff;
    return this.act.every(function (ex) { return eff[ex].covers(a, end); });
  };
  Agg.prototype._fullLast = function () {
    // 最新幾根的完整度會隨時間改變
    var self = this, now = Math.floor(Date.now() / 1000);
    var lastStart = Math.floor(now / this.tf) * this.tf;
    [lastStart, lastStart - this.tf].forEach(function (s) { var c = self.c.get(s); if (c) c.full = self._isFull(s); });
  };
  Agg.prototype.get = function (start) { return this.c.get(start) || null; };

  // 有收到資料的交易所（被擋下、完全連不上的不算，免得每根都顯示「不完整」）
  function activeExs(exs) {
    if (!st) return [];
    var since = Date.now() - KEEP_SEC * 1000;
    return exs.filter(function (ex) {
      var es = st.ex[ex];
      return (es.live && es.live.first !== null) || es.cov.s.some(function (r) { return r[1] > since; });
    });
  }

  /* 大單門檻（自動）：最近成交金額的 99.5 百分位 */
  function autoBigThreshold() {
    if (!st || st.samples.length < 50) return null;
    var arr = st.samples.slice().sort(function (a, b) { return a - b; });
    return arr[Math.floor(arr.length * 0.995)];
  }

  // 最近 sec 秒內每個價位的成交（盤口畫面的「成交」欄）
  function recentLevels(exs, sinceSec) {
    var out = new Map();
    if (!st) return out;
    exs.forEach(function (ex) {
      st.ex[ex].mins.forEach(function (r, m) {
        if (m + 60 <= sinceSec) return;
        r.lv.forEach(function (v, k) {
          var lv = out.get(k);
          if (!lv) { lv = [0, 0]; out.set(k, lv); }
          lv[0] += v[0]; lv[1] += v[1];
        });
      });
    });
    return out;
  }

  // 足跡資料最早從什麼時候開始（給畫面提示）
  function coverageStart(exs) {
    if (!st) return null;
    var firsts = exs.map(function (ex) {
      var es = st.ex[ex];
      var f = es.cov.first();
      if (es.live && es.live.first !== null) f = f === null ? es.live.first : Math.min(f, es.live.first);
      return f;
    }).filter(function (x) { return x !== null; });
    return firsts.length ? Math.min.apply(null, firsts) : null;
  }

  /* ---------- 定時存檔、清理 ---------- */
  function startTimers() {
    if (flushTimer) return;
    flushTimer = setInterval(function () { flush(); }, 15000);
    setInterval(function () { pruneMem(); DB.prune(); }, 3600 * 1000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') flush();
      else if (st) LIST.forEach(function (ex) { var es = st.ex[ex]; if (es.live && es.live.first !== null) runBackfill(ex); });
    });
    window.addEventListener('pagehide', function () { flush(); });
    DB.prune();
  }
  startTimers();

  window.Flow = {
    niceStep: niceStep, niceMultiple: niceMultiple, decimalsOf: decimalsOf, Cov: Cov,
    setPair: setPair, stop: stop, flush: flush,
    get state() { return st; },
    get version() { return ver; },
    tick: function () { return st ? st.tick : 0; },
    Agg: Agg,
    activeExs: activeExs,
    autoBigThreshold: autoBigThreshold,
    recentLevels: recentLevels,
    coverageStart: coverageStart,
    tape: function () { return st ? st.tape : []; },
    onTrade: function (fn) { listeners.push(fn); },
    exStatus: function (ex) { return st ? { ws: st.ex[ex].ws, restOk: st.ex[ex].restOk, live: !!(st.ex[ex].live && st.ex[ex].live.first !== null) } : null; },
    _addTrade: addTrade
  };
})();
