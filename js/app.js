/* 主程式：分頁切換、自選清單、帳戶、設定。 */
(function () {
  'use strict';

  var APP_VERSION = '2.0.0';
  var Ex = window.Exchanges;
  var $ = function (id) { return document.getElementById(id); };

  var VIEWS = { watch: '自選', chart: '圖表', dom: '盤口', account: '帳戶', settings: '設定' };
  var current = 'watch';
  var editing = false;
  var tickers = {}; // tickers['BTC/USDT'].binance = {last, changePct, t}
  var feed = null;
  var accountCache = {};

  function data() { return Store.data; }
  function S() { return Store.data.settings; }

  /* ---------- 小工具 ---------- */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; });
  }
  function fmtPrice(n) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    var p = ChartView.precisionFor(n);
    return Number(n).toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
  }
  function fmtNum(n, max) {
    if (!isFinite(n)) return '—';
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: max === undefined ? 8 : max });
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    return (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  var toastTimer;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 2600);
  }
  // 對話框：buttons = [{label, value, primary}]；input=true 會顯示文字框
  function dialog(text, buttons, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      $('modal-text').textContent = text;
      var ta = $('modal-input');
      ta.value = opts.value || '';
      ta.classList.toggle('hidden', !opts.input);
      ta.readOnly = !!opts.readOnly;
      var box = $('modal-buttons');
      box.innerHTML = '';
      buttons.forEach(function (b) {
        var el = document.createElement('button');
        el.type = 'button';
        el.className = 'btn' + (b.primary ? ' primary' : '');
        el.textContent = b.label;
        el.onclick = function () { $('modal').classList.add('hidden'); resolve({ value: b.value, text: ta.value }); };
        box.appendChild(el);
      });
      $('modal').classList.remove('hidden');
      if (opts.input && !opts.readOnly) setTimeout(function () { ta.focus(); }, 50);
    });
  }
  function confirmBox(text, okLabel) {
    return dialog(text, [{ label: '取消', value: false }, { label: okLabel || '確定', value: true, primary: true }])
      .then(function (r) { return r.value; });
  }

  // 底部面板：給警報等用。bind(root) 在每次重畫後綁定按鈕
  function sheet(title, html, bind) {
    $('sheet-title').textContent = title;
    var body = $('sheet-body');
    body.innerHTML = html;
    $('sheet').classList.remove('hidden');
    if (bind) bind(body);
  }
  function closeSheet() { $('sheet').classList.add('hidden'); $('sheet-body').innerHTML = ''; }

  /* ---------- 分頁 ---------- */
  function go(view) {
    if (!VIEWS[view]) return;
    var prev = current;
    current = view;
    Object.keys(VIEWS).forEach(function (v) {
      $('view-' + v).classList.toggle('active', v === view);
    });
    document.querySelectorAll('#tabbar button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === view); });
    $('title').textContent = VIEWS[view];
    $('btn-edit').classList.toggle('hidden', view !== 'watch');
    if (prev === 'chart' && view !== 'chart') { ChartView.hide(); closeTools(); }
    if (prev === 'dom' && view !== 'dom') DomView.hide();
    if (view === 'watch') pairs().forEach(function (p) { updateRow(Ex.pairKey(p.base, p.quote)); });
    if (view === 'chart') openChart();
    if (view === 'dom') openDom();
    if (view === 'account') renderAccounts();
    if (view === 'settings') renderSettings();
    try { localStorage.setItem('cpwa:ui', JSON.stringify({ view: view })); } catch (e) {}
  }

  /* ---------- 自選清單 ---------- */
  function pairs() { return data().watchlist; }

  function renderWatchlist() {
    var ul = $('watchlist');
    var list = pairs();
    $('watch-empty').classList.toggle('hidden', list.length > 0);
    ul.classList.toggle('editing', editing);
    ul.innerHTML = list.map(function (p, i) {
      var k = Ex.pairKey(p.base, p.quote);
      return '<li class="wl-row" data-k="' + esc(k) + '" data-i="' + i + '">' +
        '<div class="wl-sym">' + esc(p.base) + ' <small>/ ' + esc(p.quote) + '</small></div>' +
        '<div class="wl-chg" data-f="chg">—</div>' +
        '<div class="wl-prices">' + Ex.LIST.map(function (ex) {
          return '<div class="p"><span>' + Ex.NAMES[ex] + '</span><span data-f="' + ex + '">—</span></div>';
        }).join('') + '</div>' +
        '<div class="wl-gap" data-f="gap"></div>' +
        '<div class="wl-edit">' +
          '<button type="button" class="btn" data-act="up"' + (i === 0 ? ' disabled' : '') + '>上移</button>' +
          '<button type="button" class="btn" data-act="down"' + (i === list.length - 1 ? ' disabled' : '') + '>下移</button>' +
          '<button type="button" class="btn danger" data-act="del">移除</button>' +
        '</div>' +
      '</li>';
    }).join('');
    list.forEach(function (p) { updateRow(Ex.pairKey(p.base, p.quote)); });
  }

  function updateRow(k, flashEx) {
    var row = document.querySelector('.wl-row[data-k="' + CSS.escape(k) + '"]');
    if (!row) return;
    var t = tickers[k] || {};
    var prices = [];
    Ex.LIST.forEach(function (ex) {
      var cell = row.querySelector('[data-f="' + ex + '"]');
      var v = t[ex];
      if (v && isFinite(v.last)) {
        cell.textContent = fmtPrice(v.last);
        prices.push({ ex: ex, p: v.last });
        if (flashEx === ex) {
          cell.classList.add('flash');
          setTimeout(function () { cell.classList.remove('flash'); }, 60);
        }
      } else {
        cell.textContent = '—';
      }
    });
    // 24 小時漲跌：以幣安為主，沒有就用 OKX、再來 Bybit
    var chgSrc = ['binance', 'okx', 'bybit'].find(function (ex) { return t[ex] && isFinite(t[ex].changePct); });
    var chgEl = row.querySelector('[data-f="chg"]');
    if (chgSrc) {
      var c = t[chgSrc].changePct;
      chgEl.textContent = fmtPct(c);
      chgEl.className = 'wl-chg ' + (c >= 0 ? 'up' : 'down');
    } else { chgEl.textContent = '—'; chgEl.className = 'wl-chg'; }
    // 最大價差
    var gapEl = row.querySelector('[data-f="gap"]');
    if (prices.length >= 2) {
      prices.sort(function (a, b) { return a.p - b.p; });
      var lo = prices[0], hi = prices[prices.length - 1];
      var gap = (hi.p - lo.p) / lo.p * 100;
      gapEl.innerHTML = '最大價差 <b>' + gap.toFixed(3) + '%</b>　' + Ex.NAMES[hi.ex] + ' 最高、' + Ex.NAMES[lo.ex] + ' 最低' +
        (chgSrc ? '　漲跌依' + Ex.NAMES[chgSrc] : '');
    } else if (prices.length === 1) {
      gapEl.textContent = '只有 ' + Ex.NAMES[prices[0].ex] + ' 有報價';
    } else {
      gapEl.textContent = '等待報價…';
    }
  }

  var rowQueue = {};
  var rowRaf = null;
  function onTicker(ex, k, v) {
    if (!tickers[k]) tickers[k] = {};
    var prev = tickers[k][ex];
    tickers[k][ex] = { last: v.last, changePct: v.changePct, t: Date.now() };
    if (isFinite(v.last)) Alerts.onPrice(k, ex, v.last);
    if (current !== 'watch') return;
    rowQueue[k] = prev && prev.last !== v.last ? ex : (rowQueue[k] || null);
    if (rowRaf) return;
    rowRaf = requestAnimationFrame(function () {
      rowRaf = null;
      var q = rowQueue; rowQueue = {};
      Object.keys(q).forEach(function (kk) { updateRow(kk, q[kk]); });
    });
  }

  function startFeed() {
    if (!feed) feed = new Ex.TickerFeed(onTicker);
    feed.setPairs(pairs().map(function (p) { return { base: p.base, quote: p.quote }; }));
    // 先用 REST 拿一次快照，畫面不用等 WebSocket
    Ex.LIST.forEach(function (ex) {
      Ex.fetchTickers(ex, pairs()).then(function (map) {
        Object.keys(map).forEach(function (k) {
          if (!tickers[k] || !tickers[k][ex]) onTicker(ex, k, map[k]);
        });
        if (current === 'watch') pairs().forEach(function (p) { updateRow(Ex.pairKey(p.base, p.quote)); });
      }, function () {});
    });
  }

  function renderExStatus() {
    var html = Ex.LIST.map(function (ex) {
      var s = Ex.status[ex];
      var label = { open: '即時', connecting: '連線中', closed: '重新連線中', idle: '—' }[s.ws] || '—';
      return '<span class="st">' + Ex.NAMES[ex] + ' <b>' + label + '</b></span>';
    }).join('');
    $('ex-status').innerHTML = html;
    var open = Ex.LIST.filter(function (ex) { return Ex.status[ex].ws === 'open'; }).length;
    var dot = $('net-dot');
    dot.className = 'net-dot' + (open === 3 ? ' ok' : open > 0 ? ' partial' : '');
    dot.title = open + '/3 家即時連線中';
  }

  function setupWatch() {
    $('btn-edit').onclick = function () {
      editing = !editing;
      $('btn-edit').textContent = editing ? '完成' : '編輯';
      $('add-form').classList.toggle('hidden', !editing);
      renderWatchlist();
      if (editing) setTimeout(function () { $('add-base').focus(); }, 50);
    };
    $('add-form').onsubmit = function (e) {
      e.preventDefault();
      var base = $('add-base').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      var quote = $('add-quote').value;
      if (!base) return;
      if (base === quote) { toast('幣種和計價幣不能一樣'); return; }
      var exists = pairs().some(function (p) { return p.base === base && p.quote === quote; });
      if (exists) { toast(base + '/' + quote + ' 已經在清單裡'); return; }
      data().watchlist.push({ base: base, quote: quote });
      Store.save();
      $('add-base').value = '';
      toast('已加入 ' + base + '/' + quote);
    };
    $('watchlist').addEventListener('click', function (e) {
      var row = e.target.closest('.wl-row');
      if (!row) return;
      var i = +row.dataset.i;
      var act = e.target.closest('[data-act]');
      if (editing) {
        if (!act) return;
        var list = data().watchlist;
        var a = act.dataset.act;
        if (a === 'up' && i > 0) { var t = list[i - 1]; list[i - 1] = list[i]; list[i] = t; Store.save(); }
        if (a === 'down' && i < list.length - 1) { var t2 = list[i + 1]; list[i + 1] = list[i]; list[i] = t2; Store.save(); }
        if (a === 'del') {
          var p = list[i];
          confirmBox('要把 ' + p.base + '/' + p.quote + ' 從自選清單移除嗎？', '移除').then(function (ok) {
            if (!ok) return;
            var idx = data().watchlist.findIndex(function (x) { return x.base === p.base && x.quote === p.quote; });
            if (idx >= 0) { data().watchlist.splice(idx, 1); Store.save(); }
          });
        }
        return;
      }
      var pr = pairs()[i];
      if (!pr) return;
      S().lastSymbol = pr.base + '/' + pr.quote;
      Store.save();
      go('chart');
    });
  }

  /* ---------- 圖表 ---------- */
  function chartOpts() {
    var sym = S().lastSymbol || '';
    var parts = sym.split('/');
    var inList = pairs().some(function (p) { return p.base === parts[0] && p.quote === parts[1]; });
    if (!inList && pairs().length) { parts = [pairs()[0].base, pairs()[0].quote]; }
    return {
      base: parts[0] || 'BTC', quote: parts[1] || 'USDT',
      exchange: S().chartExchange, tf: S().timeframe,
      indicators: Object.assign({}, S().indicators),
      maPeriods: S().maPeriods.slice(), colorMode: S().colorMode,
      flow: Object.assign({}, S().flow)
    };
  }

  function renderChartControls() {
    var o = chartOpts();
    var sel = $('chart-symbol');
    sel.innerHTML = pairs().map(function (p) {
      var k = p.base + '/' + p.quote;
      return '<option value="' + esc(k) + '"' + (k === o.base + '/' + o.quote ? ' selected' : '') + '>' + esc(k) + '</option>';
    }).join('') || '<option>（清單是空的）</option>';
    document.querySelectorAll('#seg-ex button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === o.exchange); });
    document.querySelectorAll('#seg-tf button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === o.tf); });
    document.querySelectorAll('#seg-ind button').forEach(function (b) { b.classList.toggle('on', !!o.indicators[b.dataset.v]); });
    renderToolState();
  }

  function openChart() {
    renderChartControls();
    if (!pairs().length) { ChartView.hide(); $('chart-note').textContent = '自選清單是空的，先到「自選」加入幣種。'; return; }
    ChartView.show(chartOpts());
  }

  function setupChart() {
    ChartView.mount($('chart'), $('chart-legend'), $('chart-note'));
    $('chart-symbol').onchange = function () { S().lastSymbol = this.value; Store.save(); openChart(); };
    $('seg-ex').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S().chartExchange = b.dataset.v; Store.save(); openChart();
    };
    $('seg-tf').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S().timeframe = b.dataset.v; Store.save(); openChart();
    };
    $('seg-ind').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S().indicators[b.dataset.v] = !S().indicators[b.dataset.v];
      Store.save();
      renderChartControls();
      ChartView.restyle(chartOpts());
    };
    setupTools();
  }

  /* ---------- 圖表工具：畫線、警報、回放 ---------- */
  var toolPanel = null; // 'draw' | 'replay' | null
  var DRAW_HINT = {
    hline: '點圖表上的位置，畫一條水平線。',
    trend: '點兩下：第一下是起點，第二下是終點。',
    ray: '點兩下：起點和方向，線會一直延伸到右邊。',
    rect: '點兩下：方框的兩個對角。',
    fib: '點兩下：先點高點（或低點），再點低點（或高點）。',
    alert: '點圖表上的價位，就用那個價格設警報。',
    erase: '點一下要刪除的線。',
    'replay-pick': '點圖表上的一根 K 線，從那裡開始回放。'
  };
  function closeTools() {
    if (toolPanel === 'replay') ChartView.replay.stop();
    toolPanel = null;
    ChartView.setTool(null);
    renderToolState();
  }
  function renderToolState() {
    var cs = ChartView._state;
    var mode = cs.tool.mode;
    document.querySelectorAll('#seg-tools button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === toolPanel); });
    $('draw-bar').classList.toggle('hidden', toolPanel !== 'draw');
    $('replay-bar').classList.toggle('hidden', toolPanel !== 'replay');
    document.querySelectorAll('#seg-draw button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === mode); });
    var hint = '';
    if (mode) {
      hint = DRAW_HINT[mode] || '';
      if (cs.tool.a) hint = '已點第一下，再點一下完成。';
    }
    $('draw-hint').textContent = hint;
    $('draw-hint').classList.toggle('hidden', !hint);
    var r = cs.replay;
    $('replay-label').textContent = r.active ? '回放中' : '先點圖表選起點';
    $('rp-play').textContent = r.playing ? '暫停' : '播放';
    ['rp-back', 'rp-play', 'rp-fwd'].forEach(function (id) { $(id).disabled = !r.active; });
    document.querySelectorAll('#seg-speed button').forEach(function (b) { b.classList.toggle('on', +b.dataset.v === r.speed); });
  }
  function setupTools() {
    ChartView.onChange(renderToolState);
    $('seg-tools').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var v = b.dataset.v;
      if (v === 'alert') { var o = chartOpts(); Alerts.openPanel(o.base + '/' + o.quote); return; }
      if (toolPanel === v) { closeTools(); return; }
      if (toolPanel === 'replay') ChartView.replay.stop();
      ChartView.setTool(null);
      toolPanel = v;
      if (v === 'draw') ChartView.setTool('trend');
      if (v === 'replay') ChartView.replay.start();
      renderToolState();
    };
    $('seg-draw').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      ChartView.setTool(ChartView._state.tool.mode === b.dataset.v ? null : b.dataset.v);
    };
    $('btn-draw-done').onclick = closeTools;
    $('btn-draw-clear').onclick = function () {
      var o = chartOpts();
      var n = (data().drawings[o.base + '/' + o.quote] || []).length;
      if (!n) { toast('這個幣還沒有畫線'); return; }
      confirmBox('要刪除 ' + o.base + '/' + o.quote + ' 的全部 ' + n + ' 條畫線嗎？刪了不能復原。', '全部刪除').then(function (ok) { if (ok) ChartView.clearDrawings(); });
    };
    $('rp-back').onclick = function () { ChartView.replay.pause(); ChartView.replay.step(-1); };
    $('rp-fwd').onclick = function () { ChartView.replay.pause(); ChartView.replay.step(1); };
    $('rp-play').onclick = function () { if (ChartView._state.replay.playing) ChartView.replay.pause(); else ChartView.replay.play(); };
    $('rp-exit').onclick = closeTools;
    $('seg-speed').onclick = function (e) { var b = e.target.closest('button'); if (b) ChartView.replay.speed(+b.dataset.v); };
  }

  /* ---------- 盤口 ---------- */
  function renderDomControls() {
    var o = chartOpts();
    $('dom-symbol').innerHTML = pairs().map(function (p) {
      var k = p.base + '/' + p.quote;
      return '<option value="' + esc(k) + '"' + (k === o.base + '/' + o.quote ? ' selected' : '') + '>' + esc(k) + '</option>';
    }).join('') || '<option>（清單是空的）</option>';
    document.querySelectorAll('#dom-ex button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === o.exchange); });
  }
  function openDom() {
    renderDomControls();
    if (!pairs().length) { DomView.hide(); $('dom-root').querySelector('#dom-stats').textContent = '自選清單是空的，先到「自選」加入幣種。'; return; }
    DomView.show(chartOpts());
  }
  function setupDom() {
    DomView.mount($('dom-root'));
    $('dom-symbol').onchange = function () { S().lastSymbol = this.value; Store.save(); openDom(); };
    $('dom-ex').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S().chartExchange = b.dataset.v; Store.save(); openDom();
    };
  }

  // 訂單流、掛單簿、合約資料都跟著「目前看的幣」跑（自選清單最上面那個或最後打開的那個）
  function startFlowForCurrent() {
    if (!pairs().length) return;
    var o = chartOpts();
    Flow.setPair(o.base, o.quote);
    Book.setPair(o.base, o.quote);
    Futures.setPair(o.base, o.quote);
  }

  /* ---------- 帳戶 ---------- */
  function usdValue(asset, amount) {
    if (asset === 'USDT' || asset === 'USDC' || asset === 'FDUSD') return amount;
    var t = tickers[asset + '/USDT'];
    if (!t) return null;
    var ex = ['binance', 'okx', 'bybit'].find(function (e) { return t[e]; });
    return ex ? amount * t[ex].last : null;
  }

  function renderAccounts() {
    var keys = Store.getKeys();
    $('account-list').innerHTML = Ex.LIST.map(function (ex) {
      var has = keys[ex] && keys[ex].key;
      var body;
      if (!has) {
        body = '<p class="hint">尚未設定唯讀金鑰。到「設定」→「交易所唯讀金鑰」貼上後就能看持倉。</p>';
      } else {
        body = '<div id="acc-' + ex + '"><p class="hint">按「重新整理」讀取。</p></div>' +
          '<div class="btn-row"><button class="btn" type="button" data-load="' + ex + '">重新整理</button></div>';
      }
      return '<div class="card"><h2>' + Ex.NAMES[ex] + '</h2>' + body + '</div>';
    }).join('');
    document.querySelectorAll('[data-load]').forEach(function (b) {
      b.onclick = function () { loadAccount(b.dataset.load); };
    });
    Ex.LIST.forEach(function (ex) {
      if (accountCache[ex]) drawAccount(ex, accountCache[ex]);
      else if (keys[ex] && keys[ex].key) loadAccount(ex);
    });
  }

  function loadAccount(ex) {
    var box = $('acc-' + ex);
    if (!box) return;
    box.innerHTML = '<p class="hint">讀取中…</p>';
    PrivateApi.load(ex, Store.getKeys()[ex], pairs()).then(function (res) {
      accountCache[ex] = { ok: true, res: res, at: Date.now() };
      drawAccount(ex, accountCache[ex]);
    }, function (err) {
      accountCache[ex] = { ok: false, err: err, at: Date.now() };
      drawAccount(ex, accountCache[ex]);
    });
  }

  function drawAccount(ex, c) {
    var box = $('acc-' + ex);
    if (!box) return;
    if (!c.ok) {
      var msg = c.err.kind === 'cors'
        ? '這個瀏覽器無法直接連到' + Ex.NAMES[ex] + '的帳戶資料。交易所沒有開放網頁直接連線，所以本版在這台裝置上暫時不支援' + Ex.NAMES[ex] + '帳戶。'
        : c.err.message;
      box.innerHTML = '<p class="warn-box">' + esc(msg) + '</p>';
      return;
    }
    var r = c.res;
    var html = '';
    if (r.warning) html += '<p class="warn-box">' + esc(r.warning) + '</p>';
    var bal = r.balances.map(function (b) { return Object.assign({ usd: b.usd !== undefined && b.usd !== null ? b.usd : usdValue(b.asset, b.total) }, b); })
      .sort(function (a, b) { return (b.usd || 0) - (a.usd || 0); });
    var sum = bal.reduce(function (s, b) { return s + (b.usd || 0); }, 0);
    html += '<h3>持倉　約 ' + fmtNum(sum, 2) + ' USDT（只計有報價的幣）</h3>';
    html += bal.length ? '<div class="tbl-wrap"><table class="tbl"><tr><th>幣</th><th>數量</th><th>凍結</th><th>約值 USDT</th></tr>' +
      bal.map(function (b) {
        return '<tr><td>' + esc(b.asset) + '</td><td>' + fmtNum(b.total) + '</td><td>' + (b.locked ? fmtNum(b.locked) : '') + '</td><td>' + (b.usd !== null ? fmtNum(b.usd, 2) : '—') + '</td></tr>';
      }).join('') + '</table></div>' : '<p class="hint">沒有持倉。</p>';
    var trades = (r.trades || []).sort(function (a, b) { return b.time - a.time; }).slice(0, 40);
    html += '<h3>最近成交</h3>';
    html += trades.length ? '<div class="tbl-wrap"><table class="tbl"><tr><th>時間</th><th>交易對</th><th>方向</th><th>價格</th><th>數量</th></tr>' +
      trades.map(function (t) {
        var d = new Date(t.time);
        var ts = (d.getMonth() + 1) + '/' + d.getDate() + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        return '<tr><td>' + ts + '</td><td>' + esc(t.symbol) + '</td><td>' + t.side + '</td><td>' + fmtPrice(t.price) + '</td><td>' + fmtNum(t.qty) + '</td></tr>';
      }).join('') + '</table></div>' : '<p class="hint">沒有成交紀錄' + (ex === 'binance' ? '（幣安只查自選清單裡的交易對）' : '') + '。</p>';
    html += '<p class="hint">更新於 ' + new Date(c.at).toLocaleTimeString('zh-TW') + '</p>';
    box.innerHTML = html;
  }

  /* ---------- 設定 ---------- */
  function renderSettings() {
    $('set-color').value = S().colorMode;
    S().maPeriods.forEach(function (p, i) { $('set-ma' + i).value = p; });
    var f = S().flow;
    $('set-fp').value = f.fpMode;
    $('set-imb').value = f.imbalance;
    $('set-big').value = f.bigMin || 0;
    $('set-vp').value = f.vpMode;
    $('set-va').value = f.vaPct;
    $('set-heat').value = String(f.heatGain);
    if (!$('set-heat').value) $('set-heat').value = '1';
    renderAlertSettings();
    renderKeyForms();
    renderAuth();
    var supa = Store.getSupa();
    $('supa-url').value = supa.url || '';
    $('supa-key').value = supa.anonKey || '';
    if (!Sync.configured()) $('supa-details').open = true;
    $('about').textContent = '版本 ' + APP_VERSION + '　資料格式 v' + Store.SCHEMA_VERSION + '　' +
      (navigator.standalone || matchMedia('(display-mode: standalone)').matches ? '已從主畫面開啟' : '目前在瀏覽器中開啟');
  }

  function renderAlertSettings() {
    var root = $('alerts-settings');
    root.innerHTML = Alerts.settingsHtml();
    Alerts.bindSettings(root, renderAlertSettings);
  }

  function renderKeyForms() {
    var keys = Store.getKeys();
    $('key-forms').innerHTML = Ex.LIST.map(function (ex) {
      var k = keys[ex] || {};
      var saved = !!k.key;
      return '<div class="key-form" data-ex="' + ex + '">' +
        '<h3>' + Ex.NAMES[ex] + '　<span class="key-state">' + (saved ? '已儲存（' + esc(k.key.slice(0, 4)) + '…' + esc(k.key.slice(-4)) + '）' : '未設定') + '</span></h3>' +
        '<input type="text" data-k="key" placeholder="API Key" autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '<input type="password" data-k="secret" placeholder="Secret Key" autocomplete="new-password" style="margin-top:8px">' +
        (ex === 'okx' ? '<input type="password" data-k="passphrase" placeholder="Passphrase（建立金鑰時自訂的密語）" autocomplete="new-password" style="margin-top:8px">' : '') +
        '<div class="btn-row"><button class="btn" type="button" data-save>儲存</button>' +
        (saved ? '<button class="btn danger" type="button" data-remove>移除</button>' : '') + '</div>' +
      '</div>';
    }).join('');
    document.querySelectorAll('.key-form').forEach(function (f) {
      var ex = f.dataset.ex;
      var save = f.querySelector('[data-save]');
      save.onclick = function () {
        var key = f.querySelector('[data-k="key"]').value.trim();
        var secret = f.querySelector('[data-k="secret"]').value.trim();
        var pass = f.querySelector('[data-k="passphrase"]');
        if (!key || !secret || (pass && !pass.value.trim())) { toast('請把欄位都填好'); return; }
        Store.setKeys(ex, { key: key, secret: secret, passphrase: pass ? pass.value.trim() : undefined });
        delete accountCache[ex];
        toast(Ex.NAMES[ex] + ' 金鑰已存在這台裝置');
        renderKeyForms();
      };
      var rm = f.querySelector('[data-remove]');
      if (rm) rm.onclick = function () {
        confirmBox('要從這台裝置移除' + Ex.NAMES[ex] + '的金鑰嗎？交易所那邊的金鑰不會受影響。', '移除').then(function (ok) {
          if (!ok) return;
          Store.setKeys(ex, null);
          delete accountCache[ex];
          renderKeyForms();
        });
      };
    });
  }

  function renderAuth() {
    var box = $('auth-box');
    if (!Sync.configured()) {
      box.innerHTML = '<p class="hint">先填好上面的雲端設定，才能登入。</p>';
      return;
    }
    var s = Sync.session();
    if (s) {
      box.innerHTML = '<p>已登入：' + esc(s.user.email || '') + '</p>' +
        '<div class="btn-row"><button class="btn" type="button" id="btn-sync">立即同步</button>' +
        '<button class="btn danger" type="button" id="btn-logout">登出</button></div>';
      $('btn-sync').onclick = function () { Sync.syncNow(); };
      $('btn-logout').onclick = function () {
        confirmBox('要登出嗎？這台裝置上的清單和設定會保留。', '登出').then(function (ok) { if (ok) Sync.signOut().then(renderAuth); });
      };
    } else {
      box.innerHTML =
        '<label class="field">Email<input id="auth-email" type="email" autocomplete="username" autocapitalize="off" spellcheck="false"></label>' +
        '<label class="field">密碼<input id="auth-pass" type="password" autocomplete="current-password"></label>' +
        '<div class="btn-row"><button class="btn primary" type="button" id="btn-login">登入</button>' +
        '<button class="btn" type="button" id="btn-signup">註冊新帳號</button></div>';
      var get = function () { return { e: $('auth-email').value.trim(), p: $('auth-pass').value }; };
      $('btn-login').onclick = function () {
        var v = get(); if (!v.e || !v.p) { toast('請輸入 Email 和密碼'); return; }
        $('sync-msg').textContent = '登入中…';
        Sync.signIn(v.e, v.p).then(function () { renderAuth(); }, function (err) { $('sync-msg').textContent = err.message; });
      };
      $('btn-signup').onclick = function () {
        var v = get(); if (!v.e || !v.p) { toast('請輸入 Email 和密碼'); return; }
        confirmBox('要用 ' + v.e + ' 在你的 Supabase 雲端建立一個 App 帳號嗎？', '建立帳號').then(function (ok) {
          if (!ok) return;
          $('sync-msg').textContent = '註冊中…';
          Sync.signUp(v.e, v.p).then(function (r) {
            if (r === 'check-email') $('sync-msg').textContent = '已寄出確認信。到信箱點確認連結後，回來這裡按「登入」。';
            renderAuth();
          }, function (err) { $('sync-msg').textContent = err.message; });
        });
      };
    }
  }

  function downloadText(filename, text) {
    var blob = new Blob([text], { type: 'application/json' });
    var file = typeof File !== 'undefined' ? new File([blob], filename, { type: 'application/json' }) : null;
    // iPhone：用分享選單存到「檔案」最順
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      return navigator.share({ files: [file], title: filename }).catch(function () {});
    }
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
    return Promise.resolve();
  }

  function doImport(text) {
    var obj;
    try { obj = JSON.parse(text); } catch (e) { toast('讀不懂這個檔案，請確認是本 App 匯出的備份'); return; }
    if (!obj || obj.app !== 'crypto-pwa') { toast('這不是本 App 的備份檔'); return; }
    dialog('備份裡有 ' + (obj.watchlist || []).length + ' 個幣。要怎麼匯入？\n\n合併：保留現在的清單，加入備份裡沒有的幣。\n取代：清單和設定改成備份裡的內容（現在的資料會先另存一份）。',
      [{ label: '取消', value: null }, { label: '取代', value: 'replace' }, { label: '合併', value: 'merge', primary: true }])
      .then(function (r) {
        if (!r.value) return;
        try {
          Store.importBackup(obj, r.value);
          toast('匯入完成');
          renderSettings();
        } catch (e) { toast(e.message); }
      });
  }

  function setupSettings() {
    $('set-color').onchange = function () { S().colorMode = this.value; Store.save(); applyColorMode(); };
    [0, 1, 2].forEach(function (i) {
      $('set-ma' + i).onchange = function () {
        var n = Math.max(1, Math.min(500, parseInt(this.value, 10) || S().maPeriods[i]));
        this.value = n; S().maPeriods[i] = n; Store.save();
      };
    });
    var flowNum = function (id, key, lo, hi, def) {
      $(id).onchange = function () {
        var v = parseFloat(this.value);
        if (!isFinite(v)) v = def;
        v = Math.max(lo, Math.min(hi, v));
        this.value = v; S().flow[key] = v; Store.save();
      };
    };
    flowNum('set-imb', 'imbalance', 1.5, 10, 3);
    flowNum('set-big', 'bigMin', 0, 1e12, 0);
    flowNum('set-va', 'vaPct', 50, 95, 70);
    $('set-fp').onchange = function () { S().flow.fpMode = this.value; Store.save(); };
    $('set-vp').onchange = function () { S().flow.vpMode = this.value; Store.save(); };
    $('set-heat').onchange = function () { S().flow.heatGain = +this.value; Store.save(); };
    $('btn-export').onclick = function () {
      var d = new Date();
      var name = 'crypto-pwa-backup-' + d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) + ('0' + d.getDate()).slice(-2) + '.json';
      downloadText(name, JSON.stringify(Store.exportBackup(), null, 2));
    };
    $('btn-copy').onclick = function () {
      var text = JSON.stringify(Store.exportBackup());
      var done = function () { toast('已複製備份文字，可以貼到備忘錄保存'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () {
        dialog('自動複製失敗，請手動全選複製：', [{ label: '關閉', value: true, primary: true }], { input: true, value: text, readOnly: true });
      });
      else dialog('請手動全選複製：', [{ label: '關閉', value: true, primary: true }], { input: true, value: text, readOnly: true });
    };
    $('file-import').onchange = function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var input = this;
      f.text().then(function (t) { input.value = ''; doImport(t); });
    };
    $('btn-paste').onclick = function () {
      dialog('把備份文字貼在下面：', [{ label: '取消', value: false }, { label: '下一步', value: true, primary: true }], { input: true })
        .then(function (r) { if (r.value && r.text.trim()) doImport(r.text.trim()); });
    };
    $('btn-supa-save').onclick = function () {
      var url = $('supa-url').value.trim(), key = $('supa-key').value.trim();
      if (url && !/^https:\/\/[^\s/]+/.test(url)) { toast('網址要以 https:// 開頭'); return; }
      Sync.setConfig(url, key);
      toast(url && key ? '雲端設定已儲存' : '已清除雲端設定');
      renderAuth();
    };
    Sync.onMessage(function (m) { var el = $('sync-msg'); if (el) el.textContent = m; if (current === 'settings') renderAuthIfChanged(); });
  }
  var lastAuthState = null;
  function renderAuthIfChanged() {
    var st = Sync.session() ? 'in' : 'out';
    if (st !== lastAuthState) { lastAuthState = st; renderAuth(); }
  }

  function applyColorMode() {
    document.body.classList.remove('c-bw', 'c-gr', 'c-rg');
    document.body.classList.add('c-' + S().colorMode);
  }

  /* ---------- 資料改變時（本機或雲端同步進來） ---------- */
  var lastListKey = '';
  Store.onChange(function () {
    var key = JSON.stringify(pairs());
    if (key !== lastListKey) {
      lastListKey = key;
      renderWatchlist();
      startFeed();
      if (current === 'chart') renderChartControls();
      if (current === 'dom') renderDomControls();
      startFlowForCurrent();
    }
    if (current === 'chart') ChartView.refreshAlertLines();
    applyColorMode();
  });

  /* ---------- Service Worker：離線與更新 ---------- */
  function setupSW() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      var showBanner = function (w) {
        var b = $('update-banner');
        b.classList.remove('hidden');
        b.onclick = function () { w.postMessage('skipWaiting'); };
      };
      if (reg.waiting && navigator.serviceWorker.controller) showBanner(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var nw = reg.installing;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) showBanner(nw);
        });
      });
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') reg.update().catch(function () {}); });
    }).catch(function (e) { console.warn('Service Worker 註冊失敗', e); });
    var reloaded = false;
    var hadController = !!navigator.serviceWorker.controller; // 第一次安裝時不用重新整理
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloaded || !hadController) return; reloaded = true; location.reload();
    });
  }

  /* ---------- 啟動 ---------- */
  function init() {
    applyColorMode();
    document.querySelectorAll('#tabbar button').forEach(function (b) { b.onclick = function () { go(b.dataset.view); }; });
    setupWatch();
    setupChart();
    setupDom();
    setupSettings();
    $('sheet-close').onclick = closeSheet;
    $('sheet').addEventListener('click', function (e) { if (e.target === $('sheet')) closeSheet(); });
    Flow.onTrade(function (tr) { var st = Flow.state; if (st) Alerts.onTrade(st.pair, tr); });
    Futures.onLiq(function (l) { Alerts.onLiq(l.pair, l); });
    Alerts.onFire(function () { if (current === 'chart') ChartView.refreshAlertLines(); });
    startFlowForCurrent();
    Ex.onStatus(renderExStatus);
    renderExStatus();
    lastListKey = JSON.stringify(pairs());
    renderWatchlist();
    startFeed();
    var ui = {};
    try { ui = JSON.parse(localStorage.getItem('cpwa:ui') || '{}'); } catch (e) {}
    go(VIEWS[ui.view] ? ui.view : 'watch');
    setupSW();
    if (Sync.configured() && Sync.session()) Sync.syncNow();
    window.addEventListener('offline', function () { toast('目前離線，顯示的是最後收到的報價'); });
  }

  window.App = { version: APP_VERSION, tickers: tickers, go: go, toast: toast, confirm: confirmBox, sheet: sheet, closeSheet: closeSheet };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
