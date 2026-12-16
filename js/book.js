/* 掛單簿：即時維護三家交易所目前這個幣的買賣掛單，
 * 提供盤口價格階梯（DOM）和掛單熱力圖的資料。
 * 熱力圖每 2 秒拍一次掛單分佈（最近 30 分鐘），另外每 30 秒存一張（最近 12 小時），只放在記憶體。
 * 關掉 App 就會清空，所以熱力圖是「從打開 App 開始累積」。
 */
(function () {
  'use strict';

  var Ex = window.Exchanges;
  var LIST = Ex.LIST;
  var FINE_EVERY = 2000, FINE_MAX = 900;
  var COARSE_EVERY = 30000, COARSE_MAX = 1440;
  var RANGE = 0.03; // 熱力圖記錄現價上下 3% 的掛單

  var st = null;
  var timer = null;

  function newBook() { return { bids: new Map(), asks: new Map(), ok: false, mode: '', note: '', sock: null, buf: [], lastU: 0, syncing: false, lastSync: 0, lastMsg: 0 }; }

  function applyLevels(map, rows) {
    for (var i = 0; i < rows.length; i++) {
      var p = +rows[i][0], q = +rows[i][1];
      if (!(p > 0)) continue;
      if (q > 0) map.set(p, q); else map.delete(p);
    }
  }
  function best(map, isBid) {
    var b = null;
    map.forEach(function (q, p) { if (b === null || (isBid ? p > b : p < b)) b = p; });
    return b;
  }
  function midOf(bk) {
    if (!bk.ok) return null;
    var bb = best(bk.bids, true), ba = best(bk.asks, false);
    if (bb === null || ba === null) return null;
    return { bid: bb, ask: ba, mid: (bb + ba) / 2 };
  }

  /* ---------- 幣安：增量深度 + 快照同步 ---------- */
  function startBinance(mine) {
    var bk = mine.books.binance, s = Ex.sym('binance', mine.base, mine.quote);
    var partial = false;
    function resync() {
      if (mine !== st || bk.syncing || partial) return;
      if (Date.now() - bk.lastSync < 4000) { setTimeout(resync, 4000); return; }
      bk.syncing = true; bk.lastSync = Date.now(); bk.ok = false;
      Ex.binanceGet('/api/v3/depth?symbol=' + s + '&limit=5000').then(function (j) {
        bk.syncing = false;
        if (mine !== st) return;
        if (!j || !Array.isArray(j.bids)) throw new Error('bad');
        bk.bids = new Map(); bk.asks = new Map();
        applyLevels(bk.bids, j.bids); applyLevels(bk.asks, j.asks);
        var L = j.lastUpdateId;
        var buf = bk.buf.filter(function (e) { return e.u > L; });
        bk.buf = [];
        if (buf.length && buf[0].U > L + 1) { setTimeout(resync, 500); return; }
        bk.lastU = L;
        buf.forEach(function (e) { applyLevels(bk.bids, e.b); applyLevels(bk.asks, e.a); bk.lastU = e.u; });
        bk.ok = true; bk.mode = 'full'; bk.note = '';
      }).catch(function () {
        bk.syncing = false;
        if (mine !== st) return;
        // 拿不到快照：改用前 20 檔的即時快照（範圍比較窄）
        partial = true; bk.mode = 'top20'; bk.note = '只拿得到前 20 檔掛單';
        bk.sock.stop();
        bk.sock = new Ex.ManagedSocket({
          url: Ex.WS.binance,
          buildUrl: function (u) { return u + '?streams=' + s.toLowerCase() + '@depth20@100ms'; },
          onMessage: function (m) {
            var d = m && m.data;
            if (!d || !Array.isArray(d.bids)) return;
            bk.bids = new Map(); bk.asks = new Map();
            applyLevels(bk.bids, d.bids); applyLevels(bk.asks, d.asks);
            bk.ok = true; bk.lastMsg = Date.now();
          }
        });
        bk.sock.start();
      });
    }
    bk.sock = new Ex.ManagedSocket({
      url: Ex.WS.binance,
      buildUrl: function (u) { return u + '?streams=' + s.toLowerCase() + '@depth@100ms'; },
      onOpen: function () { bk.ok = false; bk.buf = []; resync(); },
      onState: function (x) { if (x !== 'open') bk.ok = false; },
      onMessage: function (m) {
        var e = m && m.data;
        if (!e || e.e !== 'depthUpdate') return;
        bk.lastMsg = Date.now();
        if (!bk.ok) { bk.buf.push(e); if (bk.buf.length > 2000) bk.buf.shift(); return; }
        if (e.u <= bk.lastU) return;
        if (e.U !== bk.lastU + 1) { bk.ok = false; bk.buf = [e]; resync(); return; }
        applyLevels(bk.bids, e.b); applyLevels(bk.asks, e.a); bk.lastU = e.u;
      }
    });
    bk.sock.start();
  }

  /* ---------- OKX：400 檔 ---------- */
  function startOkx(mine) {
    var bk = mine.books.okx, s = Ex.sym('okx', mine.base, mine.quote);
    var arg = { channel: 'books', instId: s };
    var lastSeq = null, wsRef = null;
    function resub() {
      if (!wsRef) return;
      bk.ok = false; lastSeq = null;
      try { wsRef.send(JSON.stringify({ op: 'unsubscribe', args: [arg] })); wsRef.send(JSON.stringify({ op: 'subscribe', args: [arg] })); } catch (e) {}
    }
    bk.sock = new Ex.ManagedSocket({
      url: Ex.WS.okxPublic,
      onOpen: function (ws) { wsRef = ws; bk.ok = false; lastSeq = null; ws.send(JSON.stringify({ op: 'subscribe', args: [arg] })); },
      onState: function (x) { if (x !== 'open') bk.ok = false; },
      pingMs: 25000, ping: function (ws) { ws.send('ping'); },
      onMessage: function (m) {
        if (!m || !m.arg || m.arg.channel !== 'books' || !Array.isArray(m.data) || !m.data[0]) return;
        var d = m.data[0];
        bk.lastMsg = Date.now();
        if (m.action === 'snapshot') {
          bk.bids = new Map(); bk.asks = new Map();
          applyLevels(bk.bids, d.bids || []); applyLevels(bk.asks, d.asks || []);
          lastSeq = d.seqId; bk.ok = true; bk.mode = 'full';
          return;
        }
        if (!bk.ok) return;
        if (d.prevSeqId !== undefined && lastSeq !== null && +d.prevSeqId !== -1 && +d.prevSeqId !== +lastSeq) { resub(); return; }
        applyLevels(bk.bids, d.bids || []); applyLevels(bk.asks, d.asks || []);
        lastSeq = d.seqId;
      }
    });
    bk.sock.start();
  }

  /* ---------- Bybit：先試 1000 檔，不行改 200 檔 ---------- */
  function startBybit(mine) {
    var bk = mine.books.bybit, s = Ex.sym('bybit', mine.base, mine.quote);
    var depth = 1000;
    bk.sock = new Ex.ManagedSocket({
      url: Ex.WS.bybitSpot,
      onOpen: function (ws) { bk.ok = false; ws.send(JSON.stringify({ op: 'subscribe', req_id: 'ob' + depth, args: ['orderbook.' + depth + '.' + s] })); },
      onState: function (x) { if (x !== 'open') bk.ok = false; },
      pingMs: 20000, ping: function (ws) { ws.send(JSON.stringify({ op: 'ping' })); },
      onMessage: function (m, ws) {
        if (m && m.op === 'subscribe' && m.success === false && depth === 1000) {
          depth = 200;
          ws.send(JSON.stringify({ op: 'subscribe', req_id: 'ob200', args: ['orderbook.200.' + s] }));
          return;
        }
        if (!m || !m.topic || m.topic.indexOf('orderbook.') !== 0 || !m.data) return;
        var d = m.data;
        bk.lastMsg = Date.now();
        if (m.type === 'snapshot' || d.u === 1) {
          bk.bids = new Map(); bk.asks = new Map();
          applyLevels(bk.bids, d.b || []); applyLevels(bk.asks, d.a || []);
          bk.ok = true; bk.mode = 'full'; bk.depth = depth;
          return;
        }
        if (!bk.ok) return;
        applyLevels(bk.bids, d.b || []); applyLevels(bk.asks, d.a || []);
      }
    });
    bk.sock.start();
  }

  /* ---------- 熱力圖快照 ---------- */
  function snap() {
    if (!st) return;
    var now = Date.now();
    var mids = LIST.map(function (ex) { return midOf(st.books[ex]); }).filter(Boolean);
    if (!mids.length) return;
    var mid = mids[0].mid;
    if (!st.heatTick) st.heatTick = Flow.niceStep(mid * 0.00025);
    var ht = st.heatTick;
    var base = Math.floor(mid * (1 - RANGE) / ht), top = Math.ceil(mid * (1 + RANGE) / ht);
    var n = top - base + 1;
    var comb = new Float32Array(n), any = false;
    var per = {};
    LIST.forEach(function (ex) {
      var bk = st.books[ex];
      if (!bk.ok || now - bk.lastMsg > 15000) return;
      var arr = new Float32Array(n);
      var add = function (q, p) { var i = Math.round(p / ht) - base; if (i >= 0 && i < n) arr[i] += q; };
      bk.bids.forEach(add); bk.asks.forEach(add);
      per[ex] = arr;
      for (var i = 0; i < n; i++) comb[i] += arr[i];
      any = true;
    });
    if (!any) return;
    var t = now / 1000;
    per.combined = comb;
    Object.keys(per).forEach(function (k) {
      var rings = st.heat[k] || (st.heat[k] = { fine: [], coarse: [], lastCoarse: 0 });
      var s = { t: t, base: base, arr: per[k] };
      rings.fine.push(s);
      if (rings.fine.length > FINE_MAX) rings.fine.splice(0, rings.fine.length - FINE_MAX);
      if (now - rings.lastCoarse >= COARSE_EVERY) {
        rings.lastCoarse = now;
        rings.coarse.push(s);
        if (rings.coarse.length > COARSE_MAX) rings.coarse.splice(0, rings.coarse.length - COARSE_MAX);
      }
    });
  }

  /* 熱力圖欄位：取 from~to 秒之間的快照，近期用 2 秒那組，較早的用 30 秒那組 */
  function heatColumns(view, from, to) {
    if (!st || !st.heat[view]) return [];
    var r = st.heat[view];
    var fineStart = r.fine.length ? r.fine[0].t : Infinity;
    var out = [];
    r.coarse.forEach(function (s) { if (s.t >= from && s.t <= to && s.t < fineStart) out.push(s); });
    r.fine.forEach(function (s) { if (s.t >= from && s.t <= to) out.push(s); });
    return out;
  }

  /* 盤口價格階梯：以 step 為格距，列出現價上下各 rowsEach 格 */
  function ladder(view, step, rowsEach, center) {
    if (!st) return null;
    var exs = view === 'combined' ? LIST : [view];
    var mids = exs.map(function (ex) { return midOf(st.books[ex]); }).filter(Boolean);
    if (!mids.length) return null;
    var bb = Math.max.apply(null, mids.map(function (m) { return m.bid; }));
    var ba = Math.min.apply(null, mids.map(function (m) { return m.ask; }));
    var ref = center || (view === 'combined' ? mids[0].mid : mids[0].mid);
    var c = Math.round(ref / step);
    var lo = c - rowsEach, hi = c + rowsEach;
    var bids = {}, asks = {};
    exs.forEach(function (ex) {
      var bk = st.books[ex];
      if (!bk.ok) return;
      bk.bids.forEach(function (q, p) { var i = Math.floor(p / step + 1e-9); if (i >= lo && i <= hi) bids[i] = (bids[i] || 0) + q; });
      bk.asks.forEach(function (q, p) { var i = Math.ceil(p / step - 1e-9); if (i >= lo && i <= hi) asks[i] = (asks[i] || 0) + q; });
    });
    var rows = [];
    for (var i = hi; i >= lo; i--) rows.push({ i: i, price: i * step, bid: bids[i] || 0, ask: asks[i] || 0 });
    return { rows: rows, bestBid: bb, bestAsk: ba, mid: mids[0].mid, center: c };
  }

  function status(ex) {
    if (!st) return null;
    var bk = st.books[ex];
    return { ok: bk.ok && Date.now() - bk.lastMsg < 15000, mode: bk.mode, note: bk.note, levels: bk.bids.size + bk.asks.size };
  }

  function stop() {
    if (!st) return;
    LIST.forEach(function (ex) { if (st.books[ex].sock) st.books[ex].sock.stop(); });
    st = null;
  }

  function setPair(base, quote) {
    var pair = base + '/' + quote;
    if (st && st.pair === pair) return;
    stop();
    var mine = { pair: pair, base: base, quote: quote, books: {}, heat: {}, heatTick: 0 };
    LIST.forEach(function (ex) { mine.books[ex] = newBook(); });
    st = mine;
    startBinance(mine); startOkx(mine); startBybit(mine);
    if (!timer) timer = setInterval(snap, FINE_EVERY);
  }

  window.Book = {
    setPair: setPair, stop: stop,
    get state() { return st; },
    heatColumns: heatColumns,
    heatTick: function () { return st ? st.heatTick : 0; },
    ladder: ladder,
    status: status,
    midOf: function (ex) { return st ? midOf(st.books[ex]) : null; },
    _snap: snap
  };
})();
