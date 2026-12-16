/* 盤口分頁：DOM 價格階梯（買賣掛單＋最近成交）和逐筆成交（Time & Sales）。
 * 只看不下單。每秒更新 4 次，切到別的分頁或 App 進背景時停止。
 */
(function () {
  'use strict';

  var Ex = window.Exchanges;
  var STEPS = [0, 1, 2, 5, 10, 25, 50, 100]; // 0 = 自動
  var ROWS_EACH = 30;
  var st = { el: null, opts: null, timer: null, center: null, lastTapeKey: '', rowH: 22 };

  function S() { return Store.data.settings; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
  function fmtQ(q) {
    if (!q) return '';
    if (q >= 1e6) return (q / 1e6).toFixed(2) + 'M';
    if (q >= 1e4) return (q / 1e3).toFixed(1) + 'K';
    if (q >= 100) return q.toFixed(0);
    if (q >= 1) return q.toFixed(2);
    return q.toPrecision(3);
  }
  function fmtAmt(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(0);
  }
  function view() { var o = st.opts; return o.exchange === 'combined' ? 'combined' : o.exchange; }
  function exs() { var o = st.opts; return o.exchange === 'combined' ? Ex.LIST.slice() : [o.exchange]; }

  // 格距：自動 = 讓價格階梯大約涵蓋現價 ±0.3%
  function stepFor(mid) {
    var fine = Flow.tick() || Flow.niceStep(mid / 20000);
    var mult = S().flow.domStep;
    if (mult > 0) return fine * mult;
    var target = mid * 0.0002;
    return fine * Flow.niceMultiple(fine, target);
  }

  function mount(el) {
    st.el = el;
    el.innerHTML =
      '<div class="dom-head">' +
        '<div class="dom-stats" id="dom-stats">連線中…</div>' +
        '<div class="row">' +
          '<label class="mini">格距 <select id="dom-step">' + STEPS.map(function (s) { return '<option value="' + s + '">' + (s ? '×' + s : '自動') + '</option>'; }).join('') + '</select></label>' +
          '<label class="mini">成交 ≥ <input id="dom-min" type="number" inputmode="decimal" min="0" step="any" placeholder="0"> <span id="dom-quote"></span></label>' +
          '<button type="button" class="btn sm" id="dom-center">置中</button>' +
        '</div>' +
      '</div>' +
      '<div class="dom-body">' +
        '<div class="dom-ladder-wrap"><canvas id="dom-canvas"></canvas></div>' +
        '<div class="dom-tape"><div class="tape-head"><span>時間</span><span>價格</span><span>數量</span></div><ul id="dom-tape"></ul></div>' +
      '</div>' +
      '<p class="hint dom-note" id="dom-note">左邊：綠／白是買單掛單，紅／灰是賣單掛單，中間是價格，右邊細條是最近 5 分鐘在這個價位成交的量。右邊清單是逐筆成交（安＝幣安、O＝OKX、B＝Bybit），大單加粗並顯示金額。這裡只能看，不能下單。</p>';
    var sel = el.querySelector('#dom-step');
    sel.onchange = function () { S().flow.domStep = +this.value; Store.save(); st.center = null; draw(); };
    var inp = el.querySelector('#dom-min');
    inp.onchange = function () { var v = Math.max(0, parseFloat(this.value) || 0); this.value = v || ''; S().flow.tapeMin = v; Store.save(); st.lastTapeKey = ''; drawTape(); };
    el.querySelector('#dom-center').onclick = function () { st.center = null; st.manual = false; draw(); };
    var cv = el.querySelector('#dom-canvas');
    // 上下滑動可以看更遠的價位
    var startY = null, startC = null;
    cv.addEventListener('touchstart', function (e) { if (e.touches.length === 1) { startY = e.touches[0].clientY; startC = st.center; } }, { passive: true });
    cv.addEventListener('touchmove', function (e) {
      if (startY === null || startC === null) return;
      e.preventDefault();
      st.center = startC + Math.round((e.touches[0].clientY - startY) / st.rowH);
      st.manual = true;
      draw();
    }, { passive: false });
    cv.addEventListener('touchend', function () { startY = null; });
    cv.addEventListener('wheel', function (e) { if (st.center === null) return; e.preventDefault(); st.center += e.deltaY > 0 ? -2 : 2; st.manual = true; draw(); }, { passive: false });
  }

  function show(opts) {
    st.opts = opts;
    st.center = null; st.manual = false;
    st.lastTapeKey = '';
    Flow.setPair(opts.base, opts.quote);
    Book.setPair(opts.base, opts.quote);
    var el = st.el;
    el.querySelector('#dom-step').value = String(S().flow.domStep || 0);
    el.querySelector('#dom-min').value = S().flow.tapeMin || '';
    el.querySelector('#dom-quote').textContent = opts.quote;
    clearInterval(st.timer);
    st.timer = setInterval(function () { if (document.visibilityState !== 'hidden') { draw(); drawTape(); } }, 250);
    draw(); drawTape();
  }
  function hide() { clearInterval(st.timer); st.timer = null; }

  function col() {
    var m = S().colorMode;
    if (m === 'gr') return { bid: '38,166,154', ask: '239,83,80', bidT: '#4fd1c5', askT: '#ff7b78' };
    if (m === 'rg') return { bid: '239,83,80', ask: '38,166,154', bidT: '#ff7b78', askT: '#4fd1c5' };
    return { bid: '255,255,255', ask: '150,150,150', bidT: '#ffffff', askT: '#a8a8a8' };
  }

  function draw() {
    if (!st.opts || !st.el) return;
    var cv = st.el.querySelector('#dom-canvas');
    var wrap = cv.parentNode;
    var W = wrap.clientWidth, H = wrap.clientHeight;
    if (!W || !H) return;
    var dpr = Math.min(3, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      cv.style.width = W + 'px'; cv.style.height = H + 'px';
    }
    var ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var mid = null;
    var mids = exs().map(function (e) { return Book.midOf(e); }).filter(Boolean);
    if (mids.length) mid = mids[0].mid;
    var stats = st.el.querySelector('#dom-stats');
    if (!mid) {
      var why = exs().map(function (e) { var s = Book.status(e); return Ex.NAMES[e] + (s && s.note ? '：' + s.note : '：連線中'); });
      stats.textContent = '等待掛單資料… ' + why.join('　');
      return;
    }
    var step = stepFor(mid);
    var rowH = st.rowH;
    var rowsEach = Math.max(ROWS_EACH, Math.ceil(H / rowH / 2) + 2);
    var midIdx = Math.round(mid / step);
    if (st.center === null || (!st.manual && Math.abs(st.center - midIdx) > rowsEach * 0.3)) { st.center = midIdx; st.manual = false; }
    var L = Book.ladder(view(), step, rowsEach, st.center * step);
    if (!L) return;
    var prec = ChartView.precisionFor(mid);
    var dec = Math.max(prec, Flow.decimalsOf(step));
    // 最近 5 分鐘各價位成交
    var fine = Flow.tick();
    var traded = {};
    if (fine) {
      Flow.recentLevels(exs(), Date.now() / 1000 - 300).forEach(function (v, k) {
        var i = Math.round(k * fine / step);
        var t = traded[i] || (traded[i] = [0, 0]);
        t[0] += v[0]; t[1] += v[1];
      });
    }
    var maxQ = 0, maxT = 0;
    L.rows.forEach(function (r) { maxQ = Math.max(maxQ, r.bid, r.ask); var t = traded[r.i]; if (t) maxT = Math.max(maxT, t[0] + t[1]); });
    var c = col();
    var colBid = W * 0.30, colPrice = W * 0.28, colAsk = W * 0.30, colT = W - colBid - colPrice - colAsk;
    var xP = colBid, xA = colBid + colPrice, xT = xA + colAsk;
    var y0 = H / 2 - (L.center - st.center) * rowH - rowH / 2; // 中心列的上緣
    ctx.font = '12px -apple-system, "SF Mono", monospace';
    ctx.textBaseline = 'middle';
    L.rows.forEach(function (r) {
      var y = y0 + (L.center - r.i) * rowH;
      if (y < -rowH || y > H) return;
      var isAskSide = r.price > L.mid, isBidSide = r.price < L.mid;
      if (r.bid) {
        var bw = (colBid - 4) * Math.sqrt(r.bid / maxQ);
        ctx.fillStyle = 'rgba(' + c.bid + ',0.30)';
        ctx.fillRect(colBid - bw, y + 1, bw, rowH - 2);
        ctx.fillStyle = c.bidT; ctx.textAlign = 'right';
        ctx.fillText(fmtQ(r.bid), colBid - 4, y + rowH / 2);
      }
      if (r.ask) {
        var aw = (colAsk - 4) * Math.sqrt(r.ask / maxQ);
        ctx.fillStyle = 'rgba(' + c.ask + ',0.30)';
        ctx.fillRect(xA, y + 1, aw, rowH - 2);
        ctx.fillStyle = c.askT; ctx.textAlign = 'left';
        ctx.fillText(fmtQ(r.ask), xA + 4, y + rowH / 2);
      }
      var inSpread = r.price >= L.bestBid && r.price <= L.bestAsk;
      ctx.fillStyle = inSpread ? '#2a2a2a' : '#0d0d0d';
      ctx.fillRect(xP + 1, y + 1, colPrice - 2, rowH - 2);
      ctx.fillStyle = isAskSide ? c.askT : isBidSide ? c.bidT : '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(r.price.toFixed(dec), xP + colPrice / 2, y + rowH / 2);
      var t = traded[r.i];
      if (t && maxT) {
        var tw = (colT - 4) * (t[0] + t[1]) / maxT;
        var bwT = tw * t[0] / (t[0] + t[1]);
        ctx.fillStyle = 'rgba(' + c.bid + ',0.7)'; ctx.fillRect(xT + 2, y + 3, bwT, rowH - 6);
        ctx.fillStyle = 'rgba(' + c.ask + ',0.7)'; ctx.fillRect(xT + 2 + bwT, y + 3, tw - bwT, rowH - 6);
      }
    });
    // 中間價格線
    var ym = y0 + (L.center - L.mid / step) * rowH + rowH / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, ym); ctx.lineTo(W, ym); ctx.stroke(); ctx.setLineDash([]);
    // 統計
    var now = Date.now(), buy = 0, sell = 0;
    var tape = Flow.tape(), ex = exs();
    for (var i = tape.length - 1; i >= 0 && tape[i].t > now - 60000; i--) {
      if (ex.indexOf(tape[i].ex) < 0) continue;
      if (tape[i].s > 0) buy += tape[i].q; else sell += tape[i].q;
    }
    var spread = L.bestAsk - L.bestBid;
    var bidSum = 0, askSum = 0;
    L.rows.forEach(function (r) { bidSum += r.bid; askSum += r.ask; });
    stats.innerHTML = '買一 <b>' + L.bestBid.toFixed(dec) + '</b>　賣一 <b>' + L.bestAsk.toFixed(dec) + '</b>　' +
      (spread >= 0 ? '價差 ' + spread.toFixed(dec) : '三家報價有落差（某家買一高於另一家賣一）') +
      '<br>畫面內掛單 買 ' + fmtQ(bidSum) + '／賣 ' + fmtQ(askSum) +
      '　近 1 分鐘成交 買 ' + fmtQ(buy) + '／賣 ' + fmtQ(sell) + '（Δ ' + (buy - sell >= 0 ? '+' : '-') + fmtQ(Math.abs(buy - sell)) + '）' +
      '<br><small>格距 ' + step.toFixed(Flow.decimalsOf(step)) + '　' + (view() === 'combined' ? '三家合併' : Ex.NAMES[view()]) + '</small>';
  }

  function drawTape() {
    if (!st.opts || !st.el) return;
    var ul = st.el.querySelector('#dom-tape');
    var tape = Flow.tape(), ex = exs();
    var min = S().flow.tapeMin || 0;
    var last = tape[tape.length - 1];
    var key = tape.length + '|' + (last ? last.t + last.p + last.q : '') + '|' + min + '|' + ex.join();
    if (key === st.lastTapeKey) return;
    st.lastTapeKey = key;
    var big = Flow.autoBigThreshold();
    var c = col();
    var rows = [];
    for (var i = tape.length - 1; i >= 0 && rows.length < 120; i--) {
      var t = tape[i];
      if (ex.indexOf(t.ex) < 0) continue;
      var n = t.p * t.q;
      if (n < min) continue;
      var d = new Date(t.t);
      // 只顯示分:秒，手機上比較放得下；合併時用一個字標示交易所
      var ts = ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
      rows.push('<li class="' + (big && n >= big ? 'big' : '') + '" style="color:' + (t.s > 0 ? c.bidT : c.askT) + '">' +
        '<span>' + ts + (ex.length > 1 ? '<small> ' + ({ binance: '安', okx: 'O', bybit: 'B' }[t.ex] || '') + '</small>' : '') + '</span>' +
        '<span>' + t.p.toFixed(ChartView.precisionFor(t.p)) + '</span>' +
        '<span>' + (big && n >= big ? fmtAmt(n) : fmtQ(t.q)) + '</span></li>');
    }
    ul.innerHTML = rows.length ? rows.join('') : '<li class="empty">' + (min ? '還沒有大於 ' + min + ' ' + esc(st.opts.quote) + ' 的成交' : '等待成交…') + '</li>';
  }

  window.DomView = { mount: mount, show: show, hide: hide, _st: st, _draw: draw };
})();
