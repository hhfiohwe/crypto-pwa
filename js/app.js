/* 主程式：分頁切換、自選清單、帳戶、設定。 */
(function () {
  'use strict';

  var APP_VERSION = '3.3.0';
  var Ex = window.Exchanges;
  var $ = function (id) { return document.getElementById(id); };

  var VIEWS = { home: 'Clementia', watch: '市場', chart: '圖表', dom: '盤口', data: '數據', account: '帳戶', settings: '設定' };
  var current = 'home';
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
      ta.rows = opts.single ? 1 : 6;
      ta.classList.toggle('hidden', !opts.input);
      ta.readOnly = !!opts.readOnly;
      var box = $('modal-buttons');
      box.innerHTML = '';
      buttons.forEach(function (b) {
        var el = document.createElement('button');
        el.type = 'button';
        el.className = 'btn' + (b.primary ? ' primary' : '');
        el.textContent = b.label;
        el.onclick = function () { $('modal').classList.add('hidden'); ta.onkeydown = null; resolve({ value: b.value, text: ta.value }); };
        box.appendChild(el);
      });
      $('modal').classList.remove('hidden');
      if (opts.input && !opts.readOnly) setTimeout(function () { ta.focus(); }, 50);
      // 單行輸入時按 Enter 等於按確定
      ta.onkeydown = opts.single ? function (e) { if (e.key === 'Enter') { e.preventDefault(); var pb = box.querySelector('.primary'); if (pb) pb.click(); } } : null;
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
  // 3.3：換分頁時每一步分開保護。某一步在某台手機上出錯，也不會讓分頁列卡住
  function safe(fn, what) {
    try { fn(); } catch (e) { if (window.console) console.error('[go] ' + what, e); }
  }
  function go(view) {
    if (!VIEWS[view]) return;
    var prev = current;
    current = view;
    // iPhone：焦點留在被藏起來的輸入框或選單時，之後的點擊可能失效，先放掉焦點
    safe(function () { var ae = document.activeElement; if (ae && ae !== document.body && ae.blur && !$('tabbar').contains(ae)) ae.blur(); }, 'blur');
    Object.keys(VIEWS).forEach(function (v) {
      var el = $('view-' + v); if (el) el.classList.toggle('active', v === view);
    });
    document.querySelectorAll('#tabbar button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === view); });
    $('title').textContent = VIEWS[view];
    $('btn-edit').classList.toggle('hidden', view !== 'watch' || watchMode !== 'list');
    document.body.dataset.view = view;
    $('btn-settings').classList.toggle('on', view === 'settings');
    resetDocScroll();
    if (prev === 'chart' && view !== 'chart') { safe(closeTools, 'closeTools'); safe(hideCharts, 'hideCharts'); safe(closeChartMenu, 'closeChartMenu'); }
    if (prev === 'dom' && view !== 'dom') safe(function () { DomView.hide(); }, 'dom.hide');
    if (prev === 'data' && view !== 'data' && window.DataView) safe(function () { DataView.hide(); }, 'data.hide');
    if (view === 'watch') safe(function () { if (watchMode === 'screen') renderScreener(); else pairs().forEach(function (p) { updateRow(Ex.pairKey(p.base, p.quote)); }); }, 'watch');
    if (view === 'chart') safe(openChart, 'openChart');
    if (view === 'dom') safe(openDom, 'openDom');
    if (view === 'data' && window.DataView) safe(function () { DataView.show($('view-data')); }, 'data.show');
    if (view === 'account') safe(renderAccounts, 'account');
    if (view === 'settings') safe(renderSettings, 'settings');
    if (view === 'home') safe(renderHome, 'home');
    if (window.Snow) safe(function () { Snow.setView(view); }, 'snow');
    try { localStorage.setItem('cpwa:ui', JSON.stringify({ view: view })); } catch (e) {}
  }
  // iPhone：整頁被捲動過（例如鍵盤、選單收起後），固定在底部的分頁列點擊位置會跑掉。把整頁捲回最上面。
  function resetDocScroll() {
    try {
      if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
      var se = document.scrollingElement || document.documentElement;
      if (se && se.scrollTop) se.scrollTop = 0;
      if (document.body.scrollTop) document.body.scrollTop = 0;
    } catch (e) {}
  }
  // 分頁列：手指放開就切換，不等「點擊」事件（iPhone 上點擊事件有時會被圖表元件吃掉）
  function setupTabbar() {
    var bar = $('tabbar'), downAt = null, lastGo = 0;
    var btnAt = function (e) { var b = e.target && e.target.closest ? e.target.closest('button[data-view]') : null; return b && bar.contains(b) ? b : null; };
    bar.addEventListener('pointerdown', function (e) { var b = btnAt(e); downAt = b ? { b: b, x: e.clientX, y: e.clientY, id: e.pointerId } : null; }, true);
    bar.addEventListener('pointercancel', function () { downAt = null; }, true);
    bar.addEventListener('pointerup', function (e) {
      var d = downAt; downAt = null;
      if (!d || e.pointerType === 'mouse') return;
      var b = btnAt(e);
      if (b !== d.b || Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 24) return;
      lastGo = Date.now();
      go(b.dataset.view);
    }, true);
    document.querySelectorAll('#tabbar button').forEach(function (b) {
      b.onclick = function () { if (Date.now() - lastGo < 700) return; go(b.dataset.view); };
    });
    window.addEventListener('focusout', function () { setTimeout(resetDocScroll, 120); });
    window.addEventListener('orientationchange', function () { setTimeout(resetDocScroll, 300); });
  }

  /* ---------- 自選清單（3.0：可以有好幾份清單） ---------- */
  function allLists() {
    return [{ id: 'main', name: S().mainListName || '自選', items: data().watchlist }].concat(data().lists);
  }
  function listById(id) { return allLists().find(function (l) { return l.id === id; }) || allLists()[0]; }
  function activeList() { return listById(S().activeList); }
  function pairs() { return activeList().items; }
  // 所有清單的幣（去掉重複），給報價連線和圖表選單用
  function allPairs() {
    var seen = {}, out = [];
    allLists().forEach(function (l) {
      l.items.forEach(function (p) { var k = p.base + '/' + p.quote; if (!seen[k]) { seen[k] = 1; out.push(p); } });
    });
    return out;
  }
  function feedPairs() {
    var seen = {}, out = [];
    var add = function (base, quote) { var k = base + '/' + quote; if (!base || !quote || seen[k]) return; seen[k] = 1; out.push({ base: base, quote: quote }); };
    allPairs().forEach(function (p) { add(p.base, p.quote); });
    data().alerts.forEach(function (a) { if (a.active && a.pair) { var q = a.pair.split('/'); add(q[0], q[1]); } });
    for (var i = 0; i < 4; i++) { var o = chartOpts(i); add(o.base, o.quote); }
    return out.slice(0, 80);
  }
  function sortedPairs() {
    var list = pairs().slice(), mode = editing ? 'manual' : S().watchSort;
    var chg = function (p) {
      var t = tickers[p.base + '/' + p.quote] || {};
      var ex = ['binance', 'okx', 'bybit'].find(function (e) { return t[e] && isFinite(t[e].changePct); });
      return ex ? t[ex].changePct : -Infinity;
    };
    if (mode === 'chgDesc') list.sort(function (a, b) { return chg(b) - chg(a); });
    else if (mode === 'chgAsc') list.sort(function (a, b) { var x = chg(a), y = chg(b); if (x === -Infinity) x = Infinity; if (y === -Infinity) y = Infinity; return x - y; });
    else if (mode === 'name') list.sort(function (a, b) { return (a.base + a.quote).localeCompare(b.base + b.quote); });
    return list;
  }

  function renderListTabs() {
    var act = activeList().id;
    $('list-tabs').innerHTML = allLists().map(function (l) {
      return '<button type="button" data-id="' + esc(l.id) + '" class="' + (l.id === act ? 'on' : '') + '">' + esc(l.name) + ' <small>' + l.items.length + '</small></button>';
    }).join('') + '<button type="button" data-id="__new" class="add">＋ 新清單</button>';
    $('list-tools').classList.toggle('hidden', !editing);
    $('btn-list-del').classList.toggle('hidden', act === 'main');
    $('watch-sort').value = S().watchSort;
    $('watch-sort').disabled = editing;
  }

  function renderWatchlist() {
    var ul = $('watchlist');
    var list = sortedPairs();
    renderListTabs();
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
          '<button type="button" class="btn" data-act="copy">加到…</button>' +
          '<button type="button" class="btn danger" data-act="del">移除</button>' +
        '</div>' +
      '</li>';
    }).join('');
    list.forEach(function (p) { updateRow(Ex.pairKey(p.base, p.quote)); });
  }

  function newListId() { return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function askLong(text, value) {
    return dialog(text, [{ label: '取消', value: false }, { label: '確定', value: true, primary: true }], { input: true, value: value || '' })
      .then(function (r) { return r.value ? String(r.text || '').trim() : null; });
  }
  function ask(text, value) {
    return dialog(text, [{ label: '取消', value: false }, { label: '確定', value: true, primary: true }], { input: true, value: value || '', single: true })
      .then(function (r) { return r.value ? String(r.text || '').trim() : null; });
  }
  function createList(then) {
    if (data().lists.length >= 19) { toast('最多 20 份清單'); return; }
    ask('新清單的名稱：', '清單 ' + (data().lists.length + 2)).then(function (name) {
      if (!name) return;
      var l = { id: newListId(), name: name.slice(0, 20), items: [] };
      data().lists.push(l);
      if (then) then(l); else S().activeList = l.id;
      Store.save();
    });
  }
  // 把幣加到某份清單（選幣器、圖表、其他清單都用這個）
  function addToListSheet(base, quote) {
    var k = base + '/' + quote;
    var html = '<p class="hint">把 <b>' + esc(k) + '</b> 加到：</p><div class="pick-list">' +
      allLists().map(function (l) {
        var has = l.items.some(function (p) { return p.base === base && p.quote === quote; });
        return '<button type="button" class="btn" data-id="' + esc(l.id) + '"' + (has ? ' disabled' : '') + '>' + esc(l.name) + (has ? '（已在裡面）' : '') + '</button>';
      }).join('') + '<button type="button" class="btn" data-id="__new">＋ 新清單</button></div>';
    sheet('加入清單', html, function (root) {
      root.querySelectorAll('[data-id]').forEach(function (b) {
        b.onclick = function () {
          var put = function (l) { l.items.push({ base: base, quote: quote }); toast('已把 ' + k + ' 加到「' + l.name + '」'); };
          if (b.dataset.id === '__new') { closeSheet(); createList(function (l) { put(l); }); return; }
          var l = listById(b.dataset.id);
          if (l.items.length >= 200) { toast('一份清單最多 200 個'); return; }
          put(l); Store.save(); closeSheet();
        };
      });
    });
  }

  function startFeed() {
    if (!feed) feed = new Ex.TickerFeed(onTicker);
    var fp = feedPairs();
    feed.setPairs(fp);
    // 先用 REST 拿一次快照，畫面不用等 WebSocket
    Ex.LIST.forEach(function (ex) {
      Ex.fetchTickers(ex, fp).then(function (map) {
        Object.keys(map).forEach(function (k) {
          if (!tickers[k] || !tickers[k][ex]) onTicker(ex, k, map[k]);
        });
        if (current === 'watch') pairs().forEach(function (p) { updateRow(Ex.pairKey(p.base, p.quote)); });
      }, function () {});
    });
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
    if (current === 'home') { homeTick(); return; }
    if (current !== 'watch') return;
    rowQueue[k] = prev && prev.last !== v.last ? ex : (rowQueue[k] || null);
    if (rowRaf) return;
    rowRaf = requestAnimationFrame(function () {
      rowRaf = null;
      var q = rowQueue; rowQueue = {};
      Object.keys(q).forEach(function (kk) { updateRow(kk, q[kk]); });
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
    homeNet(open === 3 ? '三家即時連線中' : open > 0 ? open + ' 家即時連線中' : '連線中…');
  }

  function setupWatch() {
    $('btn-edit').onclick = function () {
      editing = !editing;
      $('btn-edit').textContent = editing ? '完成' : '編輯';
      $('add-form').classList.toggle('hidden', !editing);
      renderWatchlist();
    };
    $('watch-mode').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      setWatchMode(b.dataset.v);
    };
    $('list-tabs').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (b.dataset.id === '__new') { createList(); return; }
      S().activeList = b.dataset.id; Store.save();
    };
    $('btn-list-rename').onclick = function () {
      var l = activeList();
      ask('清單「' + l.name + '」改名為：', l.name).then(function (name) {
        if (!name) return;
        if (l.id === 'main') S().mainListName = name.slice(0, 20);
        else listById(l.id).name = name.slice(0, 20);
        Store.save();
      });
    };
    $('btn-list-del').onclick = function () {
      var l = activeList();
      if (l.id === 'main') return;
      confirmBox('要刪除清單「' + l.name + '」嗎？裡面的 ' + l.items.length + ' 個幣只會從這份清單拿掉，其他清單、警報和畫線不受影響。', '刪除清單').then(function (ok) {
        if (!ok) return;
        data().lists = data().lists.filter(function (x) { return x.id !== l.id; });
        S().activeList = 'main';
        Store.save();
      });
    };
    $('watch-sort').onchange = function () { S().watchSort = this.value; Store.save(); renderWatchlist(); };
    $('add-form').onsubmit = function (e) {
      e.preventDefault();
      var base = $('add-base').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      var quote = $('add-quote').value;
      if (!base) return;
      if (base === quote) { toast('幣種和計價幣不能一樣'); return; }
      var exists = pairs().some(function (p) { return p.base === base && p.quote === quote; });
      if (exists) { toast(base + '/' + quote + ' 已經在清單裡'); return; }
      if (pairs().length >= 200) { toast('一份清單最多 200 個'); return; }
      pairs().push({ base: base, quote: quote });
      Store.save();
      $('add-base').value = '';
      toast('已加入 ' + base + '/' + quote);
    };
    $('watchlist').addEventListener('click', function (e) {
      var row = e.target.closest('.wl-row');
      if (!row) return;
      var shown = sortedPairs();
      var p0 = shown[+row.dataset.i];
      if (!p0) return;
      var act = e.target.closest('[data-act]');
      if (editing) {
        if (!act) return;
        var list = pairs();
        var i = list.findIndex(function (x) { return x.base === p0.base && x.quote === p0.quote; });
        var a = act.dataset.act;
        if (a === 'up' && i > 0) { var t = list[i - 1]; list[i - 1] = list[i]; list[i] = t; Store.save(); }
        if (a === 'down' && i >= 0 && i < list.length - 1) { var t2 = list[i + 1]; list[i + 1] = list[i]; list[i] = t2; Store.save(); }
        if (a === 'copy') addToListSheet(p0.base, p0.quote);
        if (a === 'del') {
          var lname = activeList().name;
          confirmBox('要把 ' + p0.base + '/' + p0.quote + ' 從「' + lname + '」移除嗎？', '移除').then(function (ok) {
            if (!ok) return;
            var l2 = pairs();
            var idx = l2.findIndex(function (x) { return x.base === p0.base && x.quote === p0.quote; });
            if (idx >= 0) { l2.splice(idx, 1); Store.save(); }
          });
        }
        return;
      }
      openSymbol(p0.base, p0.quote);
    });
    // 依漲跌排序時，每 15 秒重新排一次
    setInterval(function () { if (current === 'watch' && watchMode === 'list' && !editing && S().watchSort !== 'manual') renderWatchlist(); }, 15000);
  }
  var watchMode = 'list';
  function setWatchMode(m) {
    watchMode = m === 'screen' ? 'screen' : 'list';
    document.querySelectorAll('#watch-mode button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === watchMode); });
    $('watch-list-pane').classList.toggle('hidden', watchMode !== 'list');
    $('watch-screen-pane').classList.toggle('hidden', watchMode !== 'screen');
    $('btn-edit').classList.toggle('hidden', current !== 'watch' || watchMode !== 'list');
    if (watchMode === 'screen') renderScreener();
  }
  // 從清單或選幣器打開某個幣的圖表（放到目前選中的那張圖）
  function openSymbol(base, quote) {
    setSlotSymbol(activeSlot(), base + '/' + quote);
    Store.save();
    go('chart');
  }

  /* ---------- 選幣器 ---------- */
  var STABLE = /^(USDT|USDC|FDUSD|TUSD|DAI|BUSD|USDP|USDD|PYUSD|EUR|EURI|AEUR|USDE|USDS|RLUSD|XUSD|USD1|UST|USTC|GUSD|FRAX|LUSD|SUSD|EURC|EURT|BFUSD|USDQ|USDR|ZUSD)$/;
  var LEVER = /^(.+)(UP|DOWN|BULL|BEAR|[2-5]L|[2-5]S)$/;
  var scr = { rows: [], ex: null, at: 0, loading: false, tech: {}, techMsg: '', err: '' };
  function scrNum(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }
  function screenerHtml() {
    var f = S().screener;
    var opt = function (list, val) { return list.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join(''); };
    return '<div class="card scr-form">' +
      '<div class="scr-grid">' +
        '<label class="field">交易所<select data-f="ex">' + opt([['binance', '幣安'], ['okx', 'OKX'], ['bybit', 'Bybit']], f.ex) + '</select></label>' +
        '<label class="field">計價幣<select data-f="quote">' + opt([['USDT', 'USDT'], ['USDC', 'USDC'], ['BTC', 'BTC'], ['ETH', 'ETH']], f.quote) + '</select></label>' +
        '<label class="field">24 小時成交額至少<select data-f="minVol">' + opt([[0, '不限'], [100000, '10 萬'], [1000000, '100 萬'], [10000000, '1000 萬'], [100000000, '1 億']], f.minVol) + '</select></label>' +
        '<label class="field">振幅至少（%）<input data-f="minRange" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.minRange) + '"></label>' +
        '<label class="field">漲跌幅（%）從<input data-f="chgMin" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.chgMin) + '"></label>' +
        '<label class="field">到<input data-f="chgMax" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.chgMax) + '"></label>' +
        '<label class="field">價格從<input data-f="priceMin" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.priceMin) + '"></label>' +
        '<label class="field">到<input data-f="priceMax" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.priceMax) + '"></label>' +
      '</div>' +
      '<label class="check"><input type="checkbox" data-f="excludeLev"' + (f.excludeLev ? ' checked' : '') + '> 排除槓桿代幣和穩定幣</label>' +
      '<details class="scr-tech"' + (f.rsiMin !== '' || f.rsiMax !== '' || f.maPos ? ' open' : '') + '><summary>技術條件（選填）</summary>' +
        '<div class="scr-grid">' +
          '<label class="field">週期<select data-f="tf">' + opt([['15m', '15 分'], ['1h', '1 小時'], ['4h', '4 小時'], ['1d', '日線']], f.tf) + '</select></label>' +
          '<label class="field">價格和均線<select data-f="maPos">' + opt([['', '不限'], ['above', '在均線之上'], ['below', '在均線之下']], f.maPos) + '</select></label>' +
          '<label class="field">均線長度<input data-f="maLen" type="number" inputmode="numeric" value="' + esc(f.maLen) + '"></label>' +
          '<label class="field">RSI(14) 從<input data-f="rsiMin" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.rsiMin) + '"></label>' +
          '<label class="field">RSI 到<input data-f="rsiMax" type="number" inputmode="decimal" placeholder="不限" value="' + esc(f.rsiMax) + '"></label>' +
        '</div><p class="hint">技術條件要另外下載 K 線，只檢查排序後的前 30 個。</p></details>' +
      '<div class="btn-row"><button type="button" class="btn primary" id="scr-run">篩選</button><button type="button" class="btn" id="scr-reset">清除條件</button></div>' +
    '</div>' +
    '<div class="scr-head" id="scr-head"></div><ul class="scr-list" id="scr-list"></ul>';
  }
  function renderScreener() {
    var pane = $('watch-screen-pane');
    if (!pane.dataset.built) {
      pane.innerHTML = screenerHtml();
      pane.dataset.built = '1';
      pane.querySelectorAll('[data-f]').forEach(function (el) {
        el.onchange = function () {
          var f = S().screener, k = el.dataset.f;
          f[k] = el.type === 'checkbox' ? el.checked : el.value;
          if (k === 'minVol') f[k] = +el.value;
          if (k === 'maLen') f[k] = Math.max(2, Math.min(400, parseInt(el.value, 10) || 50));
          Store.save();
        };
      });
      $('scr-run').onclick = function () { runScreener(true); };
      $('scr-reset').onclick = function () {
        var f = S().screener;
        ['chgMin', 'chgMax', 'minRange', 'priceMin', 'priceMax', 'rsiMin', 'rsiMax', 'maPos'].forEach(function (k) { f[k] = ''; });
        f.minVol = 1000000; f.excludeLev = true;
        Store.save();
        pane.dataset.built = '';
        renderScreener();
      };
      $('scr-list').onclick = function (e) {
        var li = e.target.closest('[data-k]'); if (!li) return;
        var q = li.dataset.k.split('/');
        sheet(li.dataset.k, '<div class="pick-list"><button type="button" class="btn primary" data-a="chart">看圖表</button><button type="button" class="btn" data-a="list">加入清單…</button></div>', function (root) {
          root.querySelector('[data-a="chart"]').onclick = function () { closeSheet(); openSymbol(q[0], q[1]); };
          root.querySelector('[data-a="list"]').onclick = function () { addToListSheet(q[0], q[1]); };
        });
      };
      $('scr-head').onclick = function (e) {
        var b = e.target.closest('[data-sort]'); if (!b) return;
        var f = S().screener;
        if (f.sort === b.dataset.sort) f.dir = -f.dir; else { f.sort = b.dataset.sort; f.dir = b.dataset.sort === 'base' ? 1 : -1; }
        Store.save();
        drawScreener();
      };
    }
    if (!scr.rows.length && !scr.loading) runScreener(false); else drawScreener();
  }
  function runScreener(force) {
    var f = S().screener;
    if (!force && scr.ex === f.ex && Date.now() - scr.at < 30000) { drawScreener(); return; }
    scr.loading = true; scr.err = ''; scr.tech = {}; scr.techMsg = '';
    drawScreener();
    Ex.fetchAllTickers(f.ex).then(function (rows) {
      scr.rows = rows; scr.ex = f.ex; scr.at = Date.now(); scr.loading = false;
      drawScreener();
      if (f.rsiMin !== '' || f.rsiMax !== '' || f.maPos) runTech();
    }, function (err) {
      scr.loading = false; scr.err = '拿不到' + Ex.NAMES[f.ex] + '的行情：' + (err && err.message ? err.message : err);
      drawScreener();
    });
  }
  function baseFiltered() {
    var f = S().screener;
    var cmin = scrNum(f.chgMin), cmax = scrNum(f.chgMax), rmin = scrNum(f.minRange), pmin = scrNum(f.priceMin), pmax = scrNum(f.priceMax);
    var out = scr.rows.filter(function (r) {
      if (r.quote !== f.quote || !(r.last > 0)) return false;
      if (f.excludeLev && (STABLE.test(r.base) || (LEVER.test(r.base) && r.base.length > 4))) return false;
      if (f.minVol && !(r.quoteVol >= f.minVol)) return false;
      if (cmin !== null && !(r.changePct >= cmin)) return false;
      if (cmax !== null && !(r.changePct <= cmax)) return false;
      var rng = r.low > 0 ? (r.high - r.low) / r.low * 100 : null;
      r.range = rng;
      if (rmin !== null && !(rng >= rmin)) return false;
      if (pmin !== null && r.last < pmin) return false;
      if (pmax !== null && r.last > pmax) return false;
      return true;
    });
    var key = f.sort, dir = f.dir || -1;
    out.sort(function (a, b) {
      if (key === 'base') return dir * a.base.localeCompare(b.base);
      var x = a[key === 'chg' ? 'changePct' : key === 'range' ? 'range' : key === 'price' ? 'last' : 'quoteVol'], y = b[key === 'chg' ? 'changePct' : key === 'range' ? 'range' : key === 'price' ? 'last' : 'quoteVol'];
      return dir * ((isFinite(x) ? x : -Infinity) - (isFinite(y) ? y : -Infinity));
    });
    return out;
  }
  function runTech() {
    var f = S().screener, list = baseFiltered().slice(0, 30), done = 0, token = scr.at;
    scr.techMsg = '檢查技術條件 0/' + list.length;
    drawScreener();
    var queue = list.slice(), worker = function () {
      var r = queue.shift();
      if (!r || token !== scr.at) return Promise.resolve();
      return Ex.fetchCandles(f.ex, r.base, r.quote, f.tf, 150).then(function (cs) {
        var closes = cs.map(function (c) { return c.close; });
        var rsi = Indicators.rsi(closes, 14), ma = Indicators.sma(closes, f.maLen || 50);
        scr.tech[r.base + '/' + r.quote] = { rsi: rsi[rsi.length - 1], ma: ma[ma.length - 1], close: closes[closes.length - 1] };
      }, function () { scr.tech[r.base + '/' + r.quote] = { err: true }; }).then(function () {
        done++; scr.techMsg = '檢查技術條件 ' + done + '/' + list.length;
        if (done % 5 === 0) drawScreener();
        return worker();
      });
    };
    Promise.all([worker(), worker(), worker(), worker()]).then(function () {
      if (token !== scr.at) return;
      scr.techMsg = '已檢查排序後前 ' + list.length + ' 個的技術條件';
      drawScreener();
    });
  }
  function drawScreener() {
    var head = $('scr-head'), ul = $('scr-list');
    if (!head) return;
    var f = S().screener;
    if (scr.loading) { head.innerHTML = '<p class="hint">載入行情中…</p>'; ul.innerHTML = ''; return; }
    if (scr.err) { head.innerHTML = '<p class="hint warn">' + esc(scr.err) + '</p>'; ul.innerHTML = ''; return; }
    var rows = baseFiltered();
    var tech = f.rsiMin !== '' || f.rsiMax !== '' || f.maPos;
    if (tech && Object.keys(scr.tech).length) {
      var rmin = scrNum(f.rsiMin), rmax = scrNum(f.rsiMax);
      rows = rows.slice(0, 30).filter(function (r) {
        var t = scr.tech[r.base + '/' + r.quote];
        if (!t || t.err) return false;
        if (rmin !== null && !(t.rsi >= rmin)) return false;
        if (rmax !== null && !(t.rsi <= rmax)) return false;
        if (f.maPos === 'above' && !(t.close > t.ma)) return false;
        if (f.maPos === 'below' && !(t.close < t.ma)) return false;
        return true;
      });
    }
    var arrow = function (k) { return f.sort === k ? (f.dir > 0 ? ' ▲' : ' ▼') : ''; };
    head.innerHTML = '<p class="hint">' + Ex.NAMES[f.ex] + '　符合 ' + rows.length + ' 個' + (scr.techMsg ? '　' + esc(scr.techMsg) : '') + '　點一列可以看圖或加入清單</p>' +
      '<div class="scr-cols"><button type="button" data-sort="base">幣種' + arrow('base') + '</button><button type="button" data-sort="price">價格' + arrow('price') + '</button>' +
      '<button type="button" data-sort="chg">漲跌' + arrow('chg') + '</button><button type="button" data-sort="range">振幅' + arrow('range') + '</button><button type="button" data-sort="vol">成交額' + arrow('vol') + '</button></div>';
    ul.innerHTML = rows.slice(0, 200).map(function (r) {
      var k = r.base + '/' + r.quote, t = scr.tech[k];
      return '<li data-k="' + esc(k) + '"><span class="s">' + esc(r.base) + (t && isFinite(t.rsi) ? '<small> RSI ' + t.rsi.toFixed(0) + '</small>' : '') + '</span>' +
        '<span>' + fmtPrice(r.last) + '</span><span class="' + (r.changePct >= 0 ? 'up' : 'down') + '">' + fmtPct(r.changePct) + '</span>' +
        '<span>' + (isFinite(r.range) ? r.range.toFixed(1) + '%' : '—') + '</span><span>' + fmtBig(r.quoteVol) + '</span></li>';
    }).join('') + (rows.length > 200 ? '<li class="more">只顯示前 200 個</li>' : '');
  }
  function fmtBig(n) {
    if (!isFinite(n)) return '—';
    if (n >= 1e8) return (n / 1e8).toFixed(2) + '億';
    if (n >= 1e4) return (n / 1e4).toFixed(0) + '萬';
    return n.toFixed(0);
  }

  /* ---------- 圖表（3.0：最多 4 張圖） ---------- */
  var SYM_RE = /^[A-Z0-9]{1,15}\/[A-Z0-9]{2,8}$/;
  var TYPE_NAMES = { candle: '蠟燭圖', hollow: '空心蠟燭', bar: '美國線', line: '折線', area: '面積', baseline: '基準線', heikin: '平均 K（Heikin Ashi）', renko: '磚形圖（Renko）', range: '範圍 K（Range）', linebreak: '新價線（Line Break）' };
  var SCALE_NAMES = { normal: '一般', log: '對數', percent: '百分比', indexed: '以 100 為基準' };
  var cells = []; // [{view, cell, legend, note}]，第 0 張是主圖
  function narrow() { return window.innerWidth < 700; }
  function layoutCount() { var n = S().layout.count || 1; return narrow() ? Math.min(2, n) : n; }
  function activeSlot() { var a = S().layout.active || 0; return a < layoutCount() ? a : 0; }
  function slotCfg(i) { return S().layout.charts[i - 1]; }
  function slotSymbol(i) {
    var sym = i === 0 ? S().lastSymbol : slotCfg(i).symbol;
    if (!SYM_RE.test(sym || '')) {
      var p = allPairs()[0];
      sym = p ? p.base + '/' + p.quote : 'BTC/USDT';
    }
    return sym;
  }
  function setSlotSymbol(i, sym) {
    if (!SYM_RE.test(sym)) return;
    var all = S().layout.sync.symbol && layoutCount() > 1;
    for (var k = 0; k < 4; k++) {
      if (!all && k !== i) continue;
      if (k === 0) S().lastSymbol = sym; else slotCfg(k).symbol = sym;
    }
  }
  function chartOpts(i) {
    i = i || 0;
    var sym = slotSymbol(i).split('/');
    var cfg = i ? slotCfg(i) : null;
    return {
      base: sym[0], quote: sym[1],
      exchange: i ? cfg.exchange : S().chartExchange, tf: i ? cfg.tf : S().timeframe,
      chartType: i ? cfg.type : S().chartType,
      indicators: Object.assign({}, S().indicators),
      maPeriods: S().maPeriods.slice(), colorMode: S().colorMode,
      flow: Object.assign({}, S().flow),
      scaleMode: S().scaleMode, invertScale: !!S().invertScale,
      renkoBox: +S().renkoBox || 0, rangePct: +S().rangePct || 0,
      compare: i === 0 ? S().compare.slice() : [],
      studies: S().studies.slice(),
      showTitle: layoutCount() > 1
    };
  }
  function AC() { var c = cells[activeSlot()]; return c ? c.view : ChartView; }

  function symbolOptions(cur) {
    var seen = {}, html = '';
    var opt = function (k) { seen[k] = 1; return '<option value="' + esc(k) + '"' + (k === cur ? ' selected' : '') + '>' + esc(k) + '</option>'; };
    allLists().forEach(function (l) {
      var items = l.items.filter(function (p) { return !seen[p.base + '/' + p.quote]; });
      if (!items.length) return;
      html += '<optgroup label="' + esc(l.name) + '">' + items.map(function (p) { return opt(p.base + '/' + p.quote); }).join('') + '</optgroup>';
    });
    if (!seen[cur]) html = opt(cur) + html;
    return html + '<option value="__other">其他幣…</option>';
  }

  function renderChartControls() {
    var slot = activeSlot(), o = chartOpts(slot);
    $('chart-symbol').innerHTML = symbolOptions(o.base + '/' + o.quote);
    var ex = Ex.TF[o.tf] && Ex.TF[o.tf].seconds ? 'binance' : o.exchange;
    document.querySelectorAll('#seg-ex button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === ex); });
    document.querySelectorAll('#seg-tf button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === o.tf); });
    document.querySelectorAll('#seg-ind button').forEach(function (b) { b.classList.toggle('on', !!o.indicators[b.dataset.v]); });
    var more = { studies: S().studies.length, type: o.chartType !== 'candle', scale: S().scaleMode !== 'normal' || S().invertScale, layout: layoutCount() > 1, compare: S().compare.length };
    document.querySelectorAll('#seg-more button').forEach(function (b) {
      var v = more[b.dataset.v];
      b.classList.toggle('on', !!v);
      if (b.dataset.v === 'studies') b.textContent = '指標庫' + (v ? ' ' + v : '');
    });
    renderQuickTf(o.tf);
    $('cb-studies-n').textContent = S().studies.length ? String(S().studies.length) : '';
    $('cb-studies').classList.toggle('on', S().studies.length > 0);
    renderToolState();
  }
  // 上方工具列的常用週期（長按「更多」裡的週期可以釘上來）
  var TF_FAV_DEF = ['15m', '1h', '4h', '1d'];
  function tfName(tf) { var b = document.querySelector('#seg-tf button[data-v="' + tf + '"]'); return b ? b.textContent : tf; }
  function renderQuickTf(cur) {
    var favs = favList('tfFav', TF_FAV_DEF).filter(function (tf) { return Ex.TF[tf]; }).slice(0, 6);
    var ids = favs.slice();
    if (cur && ids.indexOf(cur) < 0) ids.push(cur);
    $('cbar-tf').innerHTML = ids.map(function (tf) {
      return '<button type="button" data-v="' + tf + '" class="' + (tf === cur ? 'on' : '') + (favs.indexOf(tf) < 0 ? ' tmp' : '') + '">' + esc(tfName(tf)) + '</button>';
    }).join('');
  }
  function openChartMenu() { $('chart-menu').classList.remove('hidden'); $('cb-more').classList.add('on'); $('cb-more').setAttribute('aria-expanded', 'true'); }
  function closeChartMenu() { $('chart-menu').classList.add('hidden'); $('cb-more').classList.remove('on'); $('cb-more').setAttribute('aria-expanded', 'false'); }
  function setupChartBar() {
    $('cbar-tf').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var t = document.querySelector('#seg-tf button[data-v="' + b.dataset.v + '"]');
      if (t) t.click();
    };
    $('cb-tfall').onclick = function () { openChartMenu(); var r = $('seg-tf'); if (r && r.scrollIntoView) { try { r.scrollIntoView({ block: 'nearest' }); } catch (e) {} } };
    $('cb-studies').onclick = function () { closeChartMenu(); openStudies(); };
    $('cb-more').onclick = function () { if ($('chart-menu').classList.contains('hidden')) openChartMenu(); else closeChartMenu(); };
    $('cm-close').onclick = closeChartMenu;
    // 點選單外面（圖表上）就收起
    $('chart-stage').addEventListener('pointerdown', function (e) {
      if ($('chart-menu').classList.contains('hidden')) return;
      if ($('chart-menu').contains(e.target)) return;
      closeChartMenu();
    }, true);
    // 選單裡的按鈕按了之後收起（指標開關除外，方便一次開好幾個）
    $('chart-menu').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      if (wasLongPress()) { e.stopPropagation(); e.preventDefault(); return; }
      if (b.closest('#seg-ind')) return;
      if (b.closest('#seg-ex, #seg-tf, #seg-more, #seg-tools')) setTimeout(closeChartMenu, 0);
    }, true);
    document.querySelectorAll('#seg-tf button').forEach(function (b) {
      onLongPress(b, function () {
        var a = favList('tfFav', TF_FAV_DEF), i = a.indexOf(b.dataset.v);
        if (i >= 0) a.splice(i, 1); else { if (a.length >= 6) { toast('上方最多放 6 個週期，先長按拿掉一個'); return; } a.push(b.dataset.v); }
        S().tfFav = a; Store.save({ keepTime: true });
        toast(i >= 0 ? '已從上方拿掉：' + b.textContent : '已釘到上方：' + b.textContent);
        renderChartControls();
      });
    });
    $('chart-note').onclick = function () { this.classList.toggle('open'); };
    $('rail-toggle').onclick = function () { if (toolPanel === 'draw') closeTools(); else openDrawPanel(); };
    $('rail-cursor').onclick = function () { AC().setTool(null); renderToolState(); };
    $('de-more').onclick = function () { var x = $('de-extra'); x.classList.toggle('hidden'); this.classList.toggle('on', !x.classList.contains('hidden')); this.setAttribute('aria-expanded', x.classList.contains('hidden') ? 'false' : 'true'); };
  }
  function openDrawPanel() {
    if (toolPanel === 'replay') AC().replay.stop();
    toolPanel = 'draw';
    cells.forEach(function (c) { if (c && c.view.draw) c.view.draw.setEdit(true); });
    S().railOpen = true; Store.save({ keepTime: true });
    renderToolState();
  }

  function layoutCells() {
    var n = layoutCount(), grid = $('chart-grid');
    grid.className = 'chart-wrap grid lay-' + n + (narrow() ? ' narrow' : '');
    for (var i = 1; i < 4; i++) {
      if (i < n && !cells[i]) {
        var cell = document.createElement('div');
        cell.className = 'chart-cell'; cell.dataset.slot = i;
        cell.innerHTML = '<div class="chart"></div><div class="chart-legend"></div><div class="cell-note"></div>';
        grid.appendChild(cell);
        var v = ChartView.create();
        v.mount(cell.children[0], cell.children[1], cell.children[2]);
        v.onChange(renderToolState);
        if (v.draw) v.draw.setEdit(true);
        cells[i] = { view: v, cell: cell };
        bindCell(cell, i);
      }
      if (cells[i]) {
        cells[i].cell.classList.toggle('hidden', i >= n);
        if (i >= n) cells[i].view.hide();
      }
    }
    cells.forEach(function (c, i) { if (c) c.cell.classList.toggle('active', n > 1 && i === activeSlot()); });
    wireSync();
  }
  function bindCell(cell, i) {
    cell.addEventListener('pointerdown', function () {
      if (layoutCount() < 2 || activeSlot() === i) return;
      closeTools();
      S().layout.active = i; Store.save({ keepTime: true });
      cells.forEach(function (c, k) { if (c) c.cell.classList.toggle('active', k === i); });
      renderChartControls();
    }, true);
  }
  function wireSync() {
    var n = layoutCount();
    cells.forEach(function (c, i) {
      if (!c) return;
      c.view.onCrosshair(n > 1 ? function (t) {
        if (!S().layout.sync.crosshair) return;
        for (var k = 0; k < n; k++) if (k !== i && cells[k]) cells[k].view.setCrosshairTime(t);
      } : null);
      c.view.onRange(n > 1 ? function (r) {
        if (!S().layout.sync.time) return;
        for (var k = 0; k < n; k++) if (k !== i && cells[k]) cells[k].view.setTimeRange(r);
      } : null);
    });
  }
  function showSlot(i) { if (cells[i] && i < layoutCount()) cells[i].view.show(chartOpts(i)); }
  function openChart() {
    layoutCells();
    renderChartControls();
    for (var i = 0; i < layoutCount(); i++) showSlot(i);
  }
  function restyleAll() { for (var i = 0; i < layoutCount(); i++) if (cells[i]) cells[i].view.restyle(chartOpts(i)); renderChartControls(); }
  function hideCharts() { cells.forEach(function (c) { if (c) c.view.hide(); }); }

  function setupChart() {
    cells[0] = { view: ChartView, cell: document.querySelector('.chart-cell[data-slot="0"]') };
    ChartView.mount($('chart'), $('chart-legend'), $('chart-note'));
    bindCell(cells[0].cell, 0);
    $('chart-symbol').onchange = function () {
      var v = this.value, slot = activeSlot();
      if (v === '__other') {
        renderChartControls();
        ask('輸入幣種，例如 PEPE/USDT 或 PEPE（預設用 USDT 計價）：', '').then(function (t) {
          if (!t) return;
          t = t.toUpperCase().replace(/\s+/g, '').replace(/[-_]/g, '/');
          if (t.indexOf('/') < 0) t += '/USDT';
          if (!SYM_RE.test(t)) { toast('看不懂這個幣種：' + t); return; }
          setSlotSymbol(slot, t); Store.save(); openChart();
        });
        return;
      }
      setSlotSymbol(slot, v); Store.save(); openChart();
    };
    $('seg-ex').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var slot = activeSlot();
      if (slot === 0) S().chartExchange = b.dataset.v; else slotCfg(slot).exchange = b.dataset.v;
      Store.save(); renderChartControls(); showSlot(slot);
    };
    $('seg-tf').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var slot = activeSlot(), all = S().layout.sync.tf && layoutCount() > 1;
      for (var k = 0; k < 4; k++) {
        if (!all && k !== slot) continue;
        if (k === 0) S().timeframe = b.dataset.v; else slotCfg(k).tf = b.dataset.v;
      }
      Store.save(); renderChartControls();
      if (all) openChart(); else showSlot(slot);
      if (Ex.TF[b.dataset.v].seconds) toast('秒級 K 線只有幣安有，會用幣安的資料');
    };
    $('seg-ind').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S().indicators[b.dataset.v] = !S().indicators[b.dataset.v];
      Store.save();
      restyleAll();
    };
    $('seg-more').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      ({ studies: openStudies, type: openTypeSheet, scale: openScaleSheet, layout: openLayoutSheet, compare: openCompareSheet, export: openExportSheet })[b.dataset.v]();
    };
    var lastNarrow = narrow();
    window.addEventListener('resize', function () {
      if (narrow() === lastNarrow) return;
      lastNarrow = narrow();
      if (current === 'chart') { closeTools(); openChart(); }
    });
    setupTools();
    setupChartBar();
    cells.forEach(function (c) { if (c && c.view.draw) c.view.draw.setEdit(true); });
  }

  /* K 線種類 */
  function openTypeSheet() {
    var slot = activeSlot(), cur = chartOpts(slot).chartType;
    var html = '<div class="pick-list">' + Object.keys(TYPE_NAMES).map(function (k) {
      return '<button type="button" class="btn' + (k === cur ? ' primary' : '') + '" data-t="' + k + '">' + TYPE_NAMES[k] + '</button>';
    }).join('') + '</div>' +
      '<label class="field">磚形圖每塊大小（0 = 自動）<input id="set-renko" type="number" inputmode="decimal" min="0" value="' + esc(S().renkoBox || 0) + '"></label>' +
      '<label class="field">範圍 K 每根範圍，佔價格的 %（0 = 自動）<input id="set-range" type="number" inputmode="decimal" min="0" step="0.1" value="' + esc(S().rangePct || 0) + '"></label>' +
      '<p class="hint">磚形、範圍 K、新價線不是依時間畫的，這三種不能疊加訂單流和比較其他幣。</p>';
    sheet('K 線種類' + (layoutCount() > 1 ? '（第 ' + (slot + 1) + ' 張圖）' : ''), html, function (root) {
      root.querySelectorAll('[data-t]').forEach(function (b) {
        b.onclick = function () {
          if (slot === 0) S().chartType = b.dataset.t; else slotCfg(slot).type = b.dataset.t;
          Store.save(); closeSheet(); showSlot(slot); renderChartControls();
        };
      });
      root.querySelector('#set-renko').onchange = function () { S().renkoBox = Math.max(0, parseFloat(this.value) || 0); Store.save(); restyleAll(); };
      root.querySelector('#set-range').onchange = function () { S().rangePct = Math.max(0, Math.min(20, parseFloat(this.value) || 0)); Store.save(); restyleAll(); };
    });
  }
  /* 座標 */
  function openScaleSheet() {
    var html = '<div class="pick-list">' + Object.keys(SCALE_NAMES).map(function (k) {
      return '<button type="button" class="btn' + (k === S().scaleMode ? ' primary' : '') + '" data-s="' + k + '">' + SCALE_NAMES[k] + '</button>';
    }).join('') + '</div>' +
      '<label class="check"><input type="checkbox" id="set-invert"' + (S().invertScale ? ' checked' : '') + '> 座標上下顛倒</label>' +
      '<p class="hint">對數：看長期大漲大跌比較準。百分比：以畫面最左邊那根為 0%。疊加比較其他幣時會自動改用百分比。</p>';
    sheet('價格座標', html, function (root) {
      root.querySelectorAll('[data-s]').forEach(function (b) {
        b.onclick = function () { S().scaleMode = b.dataset.s; Store.save(); closeSheet(); restyleAll(); };
      });
      root.querySelector('#set-invert').onchange = function () { S().invertScale = this.checked; Store.save(); restyleAll(); };
    });
  }
  /* 多圖版面 */
  function openLayoutSheet() {
    var L = S().layout;
    var html = '<div class="pick-list row4">' + [1, 2, 3, 4].map(function (n) {
      return '<button type="button" class="btn' + (n === L.count ? ' primary' : '') + '" data-n="' + n + '">' + n + ' 張</button>';
    }).join('') + '</div>' +
      (narrow() ? '<p class="hint">手機直立時最多顯示 2 張圖；橫放或用 iPad、電腦可以顯示 4 張。</p>' : '') +
      '<p class="hint">點一下某張圖就能選中它，上面的幣種、週期、交易所、K 線種類會改那張圖。訂單流只畫在第 1 張圖。</p>' +
      [['symbol', '同步幣種（改一張，全部跟著改）'], ['tf', '同步週期'], ['crosshair', '同步十字線'], ['time', '同步時間範圍（拖動一張，其他跟著動）']].map(function (x) {
        return '<label class="check"><input type="checkbox" data-sync="' + x[0] + '"' + (L.sync[x[0]] ? ' checked' : '') + '> ' + x[1] + '</label>';
      }).join('');
    sheet('多圖版面', html, function (root) {
      root.querySelectorAll('[data-n]').forEach(function (b) {
        b.onclick = function () { L.count = +b.dataset.n; if (L.active >= L.count) L.active = 0; Store.save(); closeSheet(); closeTools(); openChart(); };
      });
      root.querySelectorAll('[data-sync]').forEach(function (c) {
        c.onchange = function () {
          L.sync[c.dataset.sync] = c.checked;
          var slot = activeSlot();
          if (c.checked && c.dataset.sync === 'symbol') { setSlotSymbol(slot, slotSymbol(slot)); Store.save(); openChart(); return; }
          if (c.checked && c.dataset.sync === 'tf') { var tf = chartOpts(slot).tf; S().timeframe = tf; L.charts.forEach(function (ch) { ch.tf = tf; }); Store.save(); openChart(); return; }
          Store.save();
        };
      });
    });
  }
  /* 疊加比較 */
  function openCompareSheet() {
    var render = function () {
      var list = S().compare;
      var html = '<p class="hint">把其他幣的走勢疊在第 1 張圖上（最多 3 個），座標會改成百分比，方便比較漲跌。</p>' +
        '<ul class="plain-list">' + (list.length ? list.map(function (k, i) {
          return '<li><span>' + esc(k) + '</span><button type="button" class="btn sm danger" data-rm="' + i + '">移除</button></li>';
        }).join('') : '<li class="hint">還沒有比較的幣</li>') + '</ul>' +
        (list.length < 3 ? '<div class="add-form"><input id="cmp-base" type="text" inputmode="latin" autocapitalize="characters" spellcheck="false" placeholder="幣種，例如 ETH" maxlength="12">' +
          '<select id="cmp-quote"><option>USDT</option><option>USDC</option><option>BTC</option><option>ETH</option></select>' +
          '<button type="button" class="btn primary" id="cmp-add">加入</button></div>' : '') +
        '<div class="pick-list">' + ['BTC', 'ETH', 'SOL'].map(function (b) { return '<button type="button" class="btn sm" data-q="' + b + '/USDT">' + b + '</button>'; }).join('') + '</div>';
      sheet('疊加比較', html, function (root) {
        root.querySelectorAll('[data-rm]').forEach(function (b) { b.onclick = function () { S().compare.splice(+b.dataset.rm, 1); Store.save(); render(); showSlot(0); renderChartControls(); }; });
        var add = function (k) {
          if (!SYM_RE.test(k)) { toast('看不懂這個幣種'); return; }
          if (S().compare.indexOf(k) >= 0 || S().compare.length >= 3) return;
          if (k === slotSymbol(0)) { toast('這就是圖上的幣'); return; }
          S().compare.push(k); Store.save(); render(); showSlot(0); renderChartControls();
        };
        var ab = root.querySelector('#cmp-add');
        if (ab) ab.onclick = function () { var b = root.querySelector('#cmp-base').value.toUpperCase().replace(/[^A-Z0-9]/g, ''); if (b) add(b + '/' + root.querySelector('#cmp-quote').value); };
        root.querySelectorAll('[data-q]').forEach(function (b) { b.onclick = function () { add(b.dataset.q); }; });
      });
    };
    render();
  }
  /* 匯出 */
  function openExportSheet() {
    var slot = activeSlot(), o = chartOpts(slot), name = o.base + o.quote + '-' + o.tf;
    var html = '<p class="hint">匯出目前選中的圖（' + esc(o.base + '/' + o.quote) + '　' + esc(Ex.TF[o.tf].label) + '）。</p><div class="pick-list">' +
      '<button type="button" class="btn primary" id="ex-csv">K 線和指標數值（CSV，可用 Excel、Numbers 打開）</button>' +
      '<button type="button" class="btn" id="ex-png">圖表圖片（PNG）</button></div>';
    sheet('匯出圖表資料', html, function (root) {
      root.querySelector('#ex-csv').onclick = function () {
        var csv = AC().exportCSV();
        if (!csv) { toast('圖表還沒有資料'); return; }
        downloadBlob(name + '.csv', new Blob([csv], { type: 'text/csv' }));
      };
      root.querySelector('#ex-png').onclick = function () {
        var cv = AC().screenshot();
        if (!cv) { toast('圖表還沒有畫好'); return; }
        cv.toBlob(function (blob) { if (blob) downloadBlob(name + '.png', blob); else toast('產生圖片失敗'); }, 'image/png');
      };
    });
  }

  /* ---------- 指標庫 ---------- */
  var stPick = { q: '', open: {} };
  var STUDY_FAV_DEF = ['ema', 'sma', 'bb', 'vwap', 'vol', 'rsi', 'macd', 'stoch'];
  function studyId() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function openStudies() {
    var D = Studies.DEFS;
    var items = Object.keys(D).filter(function (k) { return k !== 'formula'; }).map(function (k) {
      return { id: k, name: D[k].name, cats: [D[k].cat], sub: D[k].overlay ? '主圖' : '下方窗格', kw: k };
    });
    var mineHtml = function () {
      var list = S().studies;
      var mine = list.length ? '<ul class="plain-list st-mine">' + list.map(function (st, i) {
        var bad = !D[st.type];
        return '<li><span' + (st.hidden ? ' class="muted"' : '') + '>' + esc(bad ? '（不認得的指標）' : Studies.label(st)) +
          (st.src && /^st:/.test(st.src) ? ' <small>疊在 ' + esc(srcLabel(st.src)) + '</small>' : '') + '</span>' +
          '<span class="btns"><button type="button" class="btn sm" data-edit="' + i + '">設定</button>' +
          '<button type="button" class="btn sm" data-hide="' + i + '">' + (st.hidden ? '顯示' : '隱藏') + '</button>' +
          '<button type="button" class="btn sm danger" data-del="' + i + '">刪除</button></span></li>';
      }).join('') + '</ul>' : '<p class="hint">還沒加指標。從下面選一個，加在全部的圖上。</p>';
      return '<h3 class="sub">已加入（' + list.length + '/12）</h3>' + mine +
        '<div class="btn-row"><button type="button" class="btn" id="st-formula">＋ 自訂公式指標</button></div>' +
        '<h3 class="sub">指標庫（' + Studies.count + ' 種）</h3>';
    };
    pickerSheet({
      title: '指標庫', items: items, cats: Studies.CATS.filter(function (c) { return c[0] !== 'custom'; }),
      favKey: 'studyFav', favDef: STUDY_FAV_DEF, recentKey: 'studyRecent', state: stPick,
      top: mineHtml,
      bindTop: function (root, render) {
        root.querySelectorAll('[data-del]').forEach(function (b) {
          b.onclick = function () {
            var st = S().studies[+b.dataset.del];
            // 有別的指標疊在它上面時，那些改回用收盤價
            S().studies.forEach(function (x) { if (x.src && x.src.split(':')[1] === st.id) x.src = 'close'; });
            S().studies.splice(+b.dataset.del, 1); Store.save(); restyleAll(); render();
          };
        });
        root.querySelectorAll('[data-hide]').forEach(function (b) {
          b.onclick = function () { var st = S().studies[+b.dataset.hide]; if (st.hidden) delete st.hidden; else st.hidden = true; Store.save(); restyleAll(); render(); };
        });
        root.querySelectorAll('[data-edit]').forEach(function (b) { b.onclick = function () { editStudy(+b.dataset.edit); }; });
        root.querySelector('#st-formula').onclick = function () { editFormula(-1); };
      },
      onPick: function (id, render) {
        if (S().studies.length >= 12) { toast('最多加 12 個指標'); return; }
        S().studies.push({ id: studyId(), type: id, params: {} });
        Store.save(); restyleAll(); render();
        toast('已加入 ' + D[id].name);
      },
      note: '標「買賣量／Delta」的指標：幣安的 K 線有真的主動買量；其他交易所和合併資料沒有，改用 K 線收盤位置估算。'
    });
  }
  function srcLabel(src) {
    if (!/^st:/.test(src)) return Studies.SOURCES[src] || src;
    var p = src.split(':'), st = S().studies.find(function (x) { return x.id === p[1]; });
    if (!st || !Studies.DEFS[st.type]) return '?';
    var outs = st.type === 'formula' ? [] : Studies.DEFS[st.type].outputs;
    return Studies.label(st) + (outs.length > 1 && outs[+p[2]] ? ' ' + outs[+p[2]].n : '');
  }
  function editStudy(i) {
    var st = S().studies[i], def = Studies.DEFS[st.type];
    if (!def) return;
    if (st.type === 'formula') { editFormula(i); return; }
    var p = Studies.paramsOf(st);
    var srcOpts = '';
    if (def.src) {
      var cur = st.src || def.srcDef || 'close';
      srcOpts = Object.keys(Studies.SOURCES).map(function (k) { return '<option value="' + k + '"' + (k === cur ? ' selected' : '') + '>' + esc(Studies.SOURCES[k]) + '</option>'; }).join('');
      // 指標疊指標：只能選排在它前面的指標
      S().studies.slice(0, i).forEach(function (x) {
        var d2 = Studies.DEFS[x.type];
        if (!d2) return;
        var n = Math.min(10, x.type === 'formula' ? 6 : d2.outputs.length); // 儲存格式只認得第 0～9 條線
        for (var k = 0; k < n; k++) {
          var v = 'st:' + x.id + ':' + k;
          if (x.type !== 'formula' && !d2.outputs[k]) continue;
          srcOpts += '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>指標：' + esc(srcLabel(v)) + '</option>';
        }
      });
    }
    var html = (def.params || []).map(function (d) {
      return '<label class="field">' + esc(d.label) + '<input type="number" inputmode="decimal" data-p="' + d.k + '" value="' + p[d.k] + '" min="' + d.min + '" max="' + d.max + '" step="' + (d.step || 1) + '"></label>';
    }).join('') +
      (def.src ? '<label class="field">計算來源（可以選前面的指標，做「指標疊指標」）<select id="st-src">' + srcOpts + '</select></label>' : '') +
      '<label class="field">顏色<input type="color" id="st-color" value="' + esc(st.color || '#f2c94c') + '"></label>' +
      '<div class="btn-row"><button type="button" class="btn" id="st-back">返回</button><button type="button" class="btn primary" id="st-save">儲存</button></div>';
    sheet(def.name, html, function (root) {
      root.querySelector('#st-back').onclick = openStudies;
      root.querySelector('#st-save').onclick = function () {
        var np = {};
        root.querySelectorAll('[data-p]').forEach(function (el) { var v = parseFloat(el.value); if (isFinite(v)) np[el.dataset.p] = v; });
        st.params = np;
        var s2 = root.querySelector('#st-src');
        if (s2) st.src = s2.value;
        var c = root.querySelector('#st-color').value;
        if (c && c !== '#f2c94c') st.color = c; else delete st.color;
        Store.save(); restyleAll(); openStudies();
      };
    });
  }
  var FORMULA_HELP = '每行一個式子。直接寫一個式子就會畫成一條線，也可以先命名再用：\n' +
    'fast = ema(close, 12)\nslow = ema(close, 26)\nplot(fast - slow, "差")\nhline(0)\n\n' +
    '可用：open high low close volume hl2 hlc3 ohlc4，close[1] 是前一根。\n' +
    '函數：sma ema wma rma hma vwma linreg stdev highest lowest sum change mom roc rsi atr tr cum abs sqrt log exp round max min avg nz iff crossover crossunder barssince。\n' +
    '運算：+ - * / % ^ > < >= <= == != and or not，還有 條件 ? 甲 : 乙。';
  function editFormula(i) {
    var st = i >= 0 ? S().studies[i] : { name: '', expr: 'ma = sma(close, 20)\nplot(ma, "均線")', overlay: true };
    var html = '<label class="field">名稱<input id="fx-name" type="text" maxlength="30" value="' + esc(st.name || '') + '" placeholder="自訂公式"></label>' +
      '<label class="field">公式<textarea id="fx-expr" rows="7" spellcheck="false" autocapitalize="off" autocorrect="off">' + esc(st.expr || '') + '</textarea></label>' +
      '<label class="check"><input type="checkbox" id="fx-overlay"' + (st.overlay ? ' checked' : '') + '> 畫在 K 線上（不勾就畫在下方窗格）</label>' +
      '<p class="hint" id="fx-msg"></p>' +
      '<details><summary>怎麼寫</summary><pre class="help">' + esc(FORMULA_HELP) + '</pre><p class="hint">TradingView 的 Pine Script 不能直接貼上執行，要改寫成上面這種寫法。</p></details>' +
      '<div class="btn-row"><button type="button" class="btn" id="fx-back">返回</button><button type="button" class="btn" id="fx-check">檢查</button><button type="button" class="btn primary" id="fx-save">儲存</button></div>';
    sheet('自訂公式指標', html, function (root) {
      var msg = root.querySelector('#fx-msg');
      var check = function () {
        var err = Studies.Formula.check(root.querySelector('#fx-expr').value);
        msg.textContent = err ? '有錯誤：' + err : '公式沒問題';
        msg.classList.toggle('warn', !!err);
        return !err;
      };
      root.querySelector('#fx-back').onclick = openStudies;
      root.querySelector('#fx-check').onclick = check;
      root.querySelector('#fx-save').onclick = function () {
        if (!check()) return;
        var o = { type: 'formula', name: root.querySelector('#fx-name').value.trim().slice(0, 30) || '自訂公式', expr: root.querySelector('#fx-expr').value.slice(0, 3000), overlay: root.querySelector('#fx-overlay').checked };
        if (i >= 0) Object.assign(S().studies[i], o);
        else {
          if (S().studies.length >= 12) { toast('最多加 12 個指標'); return; }
          o.id = studyId(); o.params = {}; S().studies.push(o);
        }
        Store.save(); restyleAll(); openStudies();
      };
    });
  }

  /* ---------- 分類選單：搜尋、常用（星號）、最近使用、依分類收合 ----------
   * 畫線工具和指標庫共用。常用、最近用過存在設定裡，所以會跟著備份匯出、匯入。 */
  function favList(key, def) {
    var a = S()[key];
    return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'string' && x.length <= 30; }) : (def || []).slice();
  }
  function toggleFav(key, id, def) {
    var a = favList(key, def), i = a.indexOf(id);
    if (i >= 0) a.splice(i, 1); else a.push(id);
    S()[key] = a.slice(0, 40);
    Store.save();
    return i < 0;
  }
  function pushRecent(key, id) {
    var a = favList(key, []).filter(function (x) { return x !== id; });
    a.unshift(id);
    S()[key] = a.slice(0, 8);
    Store.save({ keepTime: true });
  }
  // 長按 500 毫秒（手機、滑鼠都可以）：觸發 fn，並讓接下來的點擊不算數
  function onLongPress(el, fn) {
    var timer = null, sx = 0, sy = 0;
    var stop = function () { clearTimeout(timer); timer = null; };
    el.addEventListener('pointerdown', function (e) {
      sx = e.clientX; sy = e.clientY; stop(); lpSwallow = false;
      timer = setTimeout(function () { timer = null; lpSwallow = true; try { if (navigator.vibrate) navigator.vibrate(15); } catch (er) {} fn(); }, 500);
    });
    el.addEventListener('pointermove', function (e) { if (timer && Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy) > 10) stop(); });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (n) { el.addEventListener(n, stop); });
    el.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }
  // 長按觸發後，放開手指時的那一下點擊不算（畫面已重畫，點擊可能落在新的那一列上，所以用全域旗標）
  var lpSwallow = false;
  function wasLongPress() { if (lpSwallow) { lpSwallow = false; return true; } return false; }
  // o: { title, items:[{id,name,cats:[],sub}], cats:[[id,name]], favKey, favDef, recentKey, state:{q,open:{}}, onPick(id), top(html), bindTop(root), note }
  function pickerSheet(o) {
    var st = o.state;
    if (!st.open) st.open = {};
    var byId = {};
    o.items.forEach(function (it) { byId[it.id] = it; });
    var render = function () {
      var favs = favList(o.favKey, o.favDef).filter(function (id) { return byId[id]; });
      var recent = favList(o.recentKey, []).filter(function (id) { return byId[id]; });
      var row = function (it) {
        var on = favs.indexOf(it.id) >= 0;
        return '<li class="pk-row" data-id="' + esc(it.id) + '"><span class="pk-name">' + esc(it.name) + (it.sub ? '<small>' + esc(it.sub) + '</small>' : '') + '</span>' +
          '<button type="button" class="pk-star' + (on ? ' on' : '') + '" data-star="' + esc(it.id) + '" aria-label="' + (on ? '從常用移除' : '加到常用') + '">' + (on ? '★' : '☆') + '</button></li>';
      };
      var list = function (arr) { return '<ul class="plain-list pk-list">' + arr.map(row).join('') + '</ul>'; };
      var q = (st.q || '').trim().toLowerCase(), html = (o.top ? o.top() : '');
      html += '<input id="pk-q" type="search" placeholder="搜尋名稱" value="' + esc(st.q || '') + '">';
      html += '<p class="hint">點名稱就使用。點右邊的 ☆，或長按名稱，加到常用；常用的會排在最前面。</p>';
      if (q) {
        var hits = o.items.filter(function (it) { return (it.id + ' ' + it.name + ' ' + (it.sub || '') + ' ' + (it.kw || '')).toLowerCase().indexOf(q) >= 0; });
        html += '<h3 class="sub">搜尋結果（' + hits.length + '）</h3>' + (hits.length ? list(hits) : '<p class="hint">找不到，換個字試試。</p>');
      } else {
        html += '<h3 class="sub">★ 常用（' + favs.length + '）</h3>' + (favs.length ? list(favs.map(function (id) { return byId[id]; })) : '<p class="hint">還沒有常用的。點 ☆ 加進來。</p>');
        if (recent.length) html += '<h3 class="sub">最近用過</h3>' + list(recent.map(function (id) { return byId[id]; }));
        o.cats.forEach(function (c) {
          var its = o.items.filter(function (it) { return it.cats.indexOf(c[0]) >= 0; });
          if (!its.length) return;
          html += '<details class="pk-cat" data-cat="' + esc(c[0]) + '"' + (st.open[c[0]] ? ' open' : '') + '><summary>' + esc(c[1]) + '<small>' + its.length + '</small></summary>' + list(its) + '</details>';
        });
      }
      if (o.note) html += '<p class="hint">' + o.note + '</p>';
      var body = $('sheet-body'), sc = body.scrollTop;
      sheet(o.title, html, function (root) {
        body.scrollTop = sc;
        if (o.bindTop) o.bindTop(root, render);
        var qi = root.querySelector('#pk-q');
        qi.oninput = function () { st.q = this.value; var pos = this.selectionStart; render(); var el = $('pk-q'); el.focus(); try { el.setSelectionRange(pos, pos); } catch (e) {} };
        root.querySelectorAll('details.pk-cat').forEach(function (d) { d.addEventListener('toggle', function () { st.open[d.dataset.cat] = d.open; }); });
        root.querySelectorAll('.pk-row').forEach(function (li) {
          var id = li.dataset.id;
          onLongPress(li, function () { var on = toggleFav(o.favKey, id, o.favDef); toast(on ? '已加到常用：' + byId[id].name : '已從常用移除：' + byId[id].name); render(); });
          li.onclick = function (e) {
            if (e.target.closest('[data-star]') || wasLongPress()) return;
            pushRecent(o.recentKey, id);
            st.q = ''; // 選好之後清掉搜尋字，下次打開看到完整選單
            o.onPick(id, render);
          };
        });
        root.querySelectorAll('[data-star]').forEach(function (b) {
          b.onclick = function (e) { e.stopPropagation(); toggleFav(o.favKey, b.dataset.star, o.favDef); render(); if (o.onFav) o.onFav(); };
        });
      });
    };
    render();
    return render;
  }

  /* ---------- 圖表工具：畫線、警報、回放 ---------- */
  var toolPanel = null; // 'draw' | 'replay' | null
  var DRAW_FAV_DEF = ['trend', 'hline', 'hray', 'ray', 'channel', 'rect', 'fib', 'fibext', 'long', 'short', 'measure', 'text', 'brush'];
  var DRAW_LV = ['fib', 'fibext', 'fibchannel', 'fibtime', 'fibfan', 'fibtimeext', 'fibcircle', 'fibarc', 'fibwedge', 'pitchfan'];
  var DRAW_SPECIAL = { alert: '點圖設警報', erase: '點線刪除' };
  var DRAW_HINT = {
    alert: '點圖表上的價位，就用那個價格設警報。',
    erase: '點一下要刪除的線（刪錯可以按「復原」）。',
    'replay-pick': '點圖表上的一根 K 線，從那裡開始回放。'
  };
  var drawPick = { q: '', open: {} };
  // 左邊工具列寬度有限：常用工具用兩三個字的短名稱
  var RAIL_SHORT = { trend: '趨勢', hline: '水平', hray: '水平射', ray: '射線', vline: '垂直', channel: '通道', rect: '矩形', fib: '費波', fibext: '延伸', long: '做多', short: '做空', measure: '測量', text: '文字', brush: '畫筆', alert: '警報', erase: '刪線', arrow: '箭頭', note: '便條', ellipse: '橢圓', pitchfork: '叉子', parallel: '平行' };
  function railLabel(id) { if (RAIL_SHORT[id]) return RAIL_SHORT[id]; var n = drawName(id).replace(/[（(].*$/, '').replace(/\s+/g, ''); return n.slice(0, 3); }
  function drawName(id) { return DRAW_SPECIAL[id] || (Draw.byId[id] ? Draw.byId[id].name : id); }
  function closeTools() {
    if (toolPanel === 'replay') AC().replay.stop();
    toolPanel = null;
    cells.forEach(function (c) { if (c) { c.view.setTool(null); if (c.view.draw) { c.view.draw.select(null); c.view.draw.setEdit(true); } } });
    if (S().railOpen) { S().railOpen = false; Store.save({ keepTime: true }); }
    renderToolState();
  }
  function useDrawTool(id) {
    if (Draw.byId[id]) pushRecent('drawRecent', id);
    AC().setTool(id);
  }
  function renderDrawBar(mode) {
    var favs = favList('drawFav', DRAW_FAV_DEF).filter(function (id) { return Draw.byId[id]; });
    var rec = favList('drawRecent', []).filter(function (id) { return Draw.byId[id] && favs.indexOf(id) < 0; }).slice(0, 4);
    var ids = favs.concat(rec, ['alert', 'erase']);
    if (mode && ids.indexOf(mode) < 0 && (Draw.byId[mode] || DRAW_SPECIAL[mode])) ids.unshift(mode);
    var key = ids.join(',') + '|' + mode + '|' + favs.length;
    var seg = $('seg-draw');
    if (seg.dataset.key === key) return;
    seg.dataset.key = key;
    seg.innerHTML = ids.map(function (id) {
      var cls = 'rail-btn rail-tool' + (id === mode ? ' on' : '') + (favs.indexOf(id) < 0 && !DRAW_SPECIAL[id] ? ' rec' : '');
      return '<button type="button" data-v="' + id + '" class="' + cls + '" title="' + esc(drawName(id)) + '" aria-label="' + esc(drawName(id)) + '">' + esc(railLabel(id)) + '</button>';
    }).join('');
  }
  function renderToolState() {
    var cs = AC()._state, dr = AC().draw;
    var mode = cs.tool.mode, sel = !mode && dr ? dr.selected() : null;
    document.querySelectorAll('#seg-tools button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === toolPanel); });
    $('draw-bar').classList.toggle('hidden', toolPanel !== 'draw');
    $('draw-rail').classList.toggle('open', toolPanel === 'draw');
    $('rail-toggle').classList.toggle('on', toolPanel === 'draw' && !!mode);
    $('rail-toggle').setAttribute('aria-expanded', toolPanel === 'draw' ? 'true' : 'false');
    $('rail-cursor').classList.toggle('on', !mode);
    $('replay-bar').classList.toggle('hidden', toolPanel !== 'replay');
    if (toolPanel === 'draw') renderDrawBar(mode);
    $('draw-color').value = S().drawColor || '#e8e8e8';
    $('btn-draw-hide').classList.toggle('on', !!S().hideDrawings);
    $('btn-draw-hide').setAttribute('aria-label', S().hideDrawings ? '顯示畫線' : '隱藏畫線');
    $('btn-draw-magnet').classList.toggle('on', !!S().drawMagnet);
    $('btn-draw-stay').classList.toggle('on', !!S().drawStay);
    $('btn-draw-undo').disabled = !(dr && dr.hasUndo());
    var tool = mode && window.Draw && Draw.byId[mode], n = tool ? tool.n : 0, k = cs.tool.pts ? cs.tool.pts.length : 0;
    $('btn-draw-finish').classList.toggle('hidden', !(tool && n < 0 && k >= 2));
    var hint = '';
    if (mode) {
      hint = tool ? tool.hint : DRAW_HINT[mode] || '';
      if (tool && n > 0 && k > 0) hint = '已點 ' + k + ' 下，還要點 ' + (n - k) + ' 下。' + (S().drawMagnet ? '（磁鐵開著，會吸到開高低收）' : '');
      else if (tool && n < 0 && k > 0) hint = '已點 ' + k + ' 點。' + (k >= 2 ? '再點一次最後一點，或按「完成這條線」。' : '');
      else if (tool && n !== 0) hint = (tool.name ? tool.name + '：' : '') + (tool.hint || '點一下放點。') + '手指按住拖動可以精準對點（十字在手指上方，放開才放點）。';
    } else if (toolPanel === 'draw' && !sel) {
      hint = '選左邊的工具開始畫。點已畫好的線可以選取、移動、改顏色。';
    }
    $('draw-hint').textContent = hint;
    $('draw-hint').classList.toggle('hidden', !hint);
    renderDrawEdit(sel);
    var r = cs.replay;
    $('replay-label').textContent = r.active ? '回放中' : '先點圖表選起點';
    $('rp-play').textContent = r.playing ? '暫停' : '播放';
    ['rp-back', 'rp-play', 'rp-fwd'].forEach(function (id) { $(id).disabled = !r.active; });
    document.querySelectorAll('#seg-speed button').forEach(function (b) { b.classList.toggle('on', +b.dataset.v === r.speed); });
  }
  // 選取一條線時的編輯列
  function renderDrawEdit(d) {
    var bar = $('draw-edit');
    bar.classList.toggle('hidden', !d);
    if (!d) { bar.dataset.id = ''; return; }
    var tool = Draw.byId[d.type] || {};
    bar.dataset.id = d.id;
    $('de-name').textContent = tool.name || d.type;
    $('de-color').value = d.color || S().drawColor || '#e8e8e8';
    var w = String(d.w || 1.5);
    $('de-w').value = ['1', '1.5', '2.5', '4'].indexOf(w) >= 0 ? w : '1.5';
    $('de-dash').value = d.dash || 's';
    $('de-fill').value = d.fill === undefined ? '' : String(d.fill);
    if ($('de-fill').value !== (d.fill === undefined ? '' : String(d.fill))) $('de-fill').value = '';
    $('de-ext').classList.toggle('hidden', !tool.ext);
    $('de-ext').value = d.ext || 'n';
    $('de-size').classList.toggle('hidden', !tool.text);
    $('de-size').value = String(d.size || (d.type === 'emoji' ? 24 : 13));
    if (!$('de-size').value) $('de-size').value = '13';
    $('de-text').classList.toggle('hidden', !tool.text);
    $('de-lv').classList.toggle('hidden', DRAW_LV.indexOf(d.type) < 0);
    $('de-lock').classList.toggle('on', !!d.locked);
    $('de-lock').setAttribute('aria-label', d.locked ? '解鎖' : '鎖定');
    if (bar.dataset.last !== d.id) { $('de-extra').classList.add('hidden'); $('de-more').classList.remove('on'); bar.dataset.last = d.id; }
  }
  function drawSel() { var id = $('draw-edit').dataset.id; return id ? AC().draw.selected() : null; }
  function drawPatch(p) { var d = drawSel(); if (d) AC().draw.update(d.id, p); }
  function openDrawPicker() {
    var items = Draw.TOOLS.map(function (t) {
      return { id: t.id, name: t.name, cats: Draw.catsOf(t.id), sub: t.n > 0 ? '點 ' + t.n + ' 下' : t.n === 0 ? '按住拖' : '點多下', kw: t.hint };
    });
    pickerSheet({
      title: '畫線工具（' + items.length + ' 種）', items: items, cats: Draw.CATS, favKey: 'drawFav', favDef: DRAW_FAV_DEF, recentKey: 'drawRecent', state: drawPick,
      onPick: function (id) { closeSheet(); AC().setTool(id); renderToolState(); },
      onFav: function () { $('seg-draw').dataset.key = ''; renderToolState(); },
      note: '成交量分佈、VWAP、失衡區這類工具用圖上已下載的 K 線計算；合併多家交易所時，Delta 有一部分是估算。'
    });
  }
  function openDrawObjects() {
    var render = function () {
      var arr = AC().draw.list().slice().reverse();
      var html = arr.length ? '<ul class="plain-list">' + arr.map(function (d) {
        var tm = d.a ? new Date(d.a.t * 1000) : null;
        var when = tm ? (tm.getMonth() + 1) + '/' + tm.getDate() + ' ' + ('0' + tm.getHours()).slice(-2) + ':' + ('0' + tm.getMinutes()).slice(-2) : '';
        return '<li><span' + (d.hidden ? ' class="muted"' : '') + '>' + esc(drawName(d.type)) + (d.text ? '「' + esc(String(d.text).slice(0, 12)) + '」' : '') + ' <small>' + when + (d.locked ? '　已鎖定' : '') + '</small></span>' +
          '<span class="btns"><button type="button" class="btn sm" data-sel="' + d.id + '">選取</button>' +
          '<button type="button" class="btn sm" data-hid="' + d.id + '">' + (d.hidden ? '顯示' : '隱藏') + '</button>' +
          '<button type="button" class="btn sm" data-lock="' + d.id + '">' + (d.locked ? '解鎖' : '鎖定') + '</button>' +
          '<button type="button" class="btn sm danger" data-del="' + d.id + '">刪除</button></span></li>';
      }).join('') + '</ul>' : '<p class="hint">這個幣還沒有畫線。</p>';
      if (arr.length) html += '<div class="btn-row"><button type="button" class="btn" id="do-lockall">全部鎖定</button><button type="button" class="btn" id="do-unlockall">全部解鎖</button></div>';
      sheet('物件清單（' + slotSymbol(activeSlot()) + '，' + arr.length + ' 條）', html, function (root) {
        var D = AC().draw;
        root.querySelectorAll('[data-sel]').forEach(function (b) { b.onclick = function () { var d = D.list().find(function (x) { return x.id === b.dataset.sel; }); if (d && d.hidden) D.update(d.id, { hidden: null }); if (S().hideDrawings) { S().hideDrawings = false; Store.save(); } AC().setTool(null); D.select(b.dataset.sel); closeSheet(); renderToolState(); }; });
        root.querySelectorAll('[data-hid]').forEach(function (b) { b.onclick = function () { var d = D.list().find(function (x) { return x.id === b.dataset.hid; }); if (d) { D.update(d.id, { hidden: d.hidden ? null : true }); if (!d.hidden) {} } render(); }; });
        root.querySelectorAll('[data-lock]').forEach(function (b) { b.onclick = function () { var d = D.list().find(function (x) { return x.id === b.dataset.lock; }); if (d) D.update(d.id, { locked: d.locked ? null : true }); render(); }; });
        root.querySelectorAll('[data-del]').forEach(function (b) { b.onclick = function () { D.remove(b.dataset.del); render(); toast('已刪除，可以按「復原」救回來'); }; });
        var la = root.querySelector('#do-lockall'); if (la) la.onclick = function () { D.lockAll(true); render(); };
        var ua = root.querySelector('#do-unlockall'); if (ua) ua.onclick = function () { D.lockAll(false); render(); };
      });
    };
    render();
  }
  function setupTools() {
    ChartView.onChange(renderToolState);
    $('seg-tools').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var v = b.dataset.v;
      if (v === 'alert') { Alerts.openPanel(slotSymbol(activeSlot())); return; }
      if (v === 'addlist') { var q = slotSymbol(activeSlot()).split('/'); addToListSheet(q[0], q[1]); return; }
      if (toolPanel === v) { closeTools(); return; }
      if (v === 'draw') { AC().setTool(null); openDrawPanel(); return; }
      if (toolPanel === 'replay') AC().replay.stop();
      AC().setTool(null);
      toolPanel = v;
      if (v === 'replay') AC().replay.start();
      renderToolState();
    };
    $('seg-draw').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return;
      var v = b.dataset.v;
      if (AC()._state.tool.mode === v) { AC().setTool(null); return; }
      if (Draw.byId[v]) useDrawTool(v); else AC().setTool(v);
    };
    $('btn-draw-all').onclick = openDrawPicker;
    $('btn-draw-finish').onclick = function () { AC().draw.finish(); };
    $('btn-draw-magnet').onclick = function () { S().drawMagnet = !S().drawMagnet; Store.save({ keepTime: true }); toast(S().drawMagnet ? '磁鐵開：點的位置會吸到 K 線的開高低收' : '磁鐵關'); renderToolState(); };
    $('btn-draw-stay').onclick = function () { S().drawStay = !S().drawStay; Store.save({ keepTime: true }); toast(S().drawStay ? '連續畫開：畫完一條還是同一個工具' : '連續畫關：畫完一條就回到選取'); renderToolState(); };
    $('btn-draw-undo').onclick = function () { if (!AC().draw.undo()) toast('沒有可以復原的'); };
    $('btn-draw-objs').onclick = openDrawObjects;
    $('draw-color').onchange = function () { S().drawColor = this.value; Store.save({ keepTime: true }); };
    $('btn-draw-hide').onclick = function () { S().hideDrawings = !S().hideDrawings; Store.save(); cells.forEach(function (c) { if (c) c.view.requestLayers(); }); renderToolState(); };
    $('btn-draw-done').onclick = closeTools;
    $('btn-draw-clear').onclick = function () {
      var k = slotSymbol(activeSlot());
      var n = (data().drawings[k] || []).length;
      if (!n) { toast('這個幣還沒有畫線'); return; }
      confirmBox('要刪除 ' + k + ' 的全部 ' + n + ' 條畫線嗎？刪了之後，在關掉 App 前還可以按「復原」救回來。', '全部刪除').then(function (ok) { if (ok) AC().clearDrawings(); });
    };
    // 選取的線：編輯列
    $('de-color').onchange = function () { drawPatch({ color: this.value }); };
    $('de-w').onchange = function () { drawPatch({ w: this.value === '1.5' ? null : +this.value }); };
    $('de-dash').onchange = function () { drawPatch({ dash: this.value === 's' ? null : this.value }); };
    $('de-fill').onchange = function () { drawPatch({ fill: this.value === '' ? null : +this.value }); };
    $('de-ext').onchange = function () { drawPatch({ ext: this.value === 'n' ? null : this.value }); };
    $('de-size').onchange = function () { drawPatch({ size: +this.value }); };
    $('de-text').onclick = function () {
      var d = drawSel(); if (!d) return;
      var long = /^(note|callout|comment)$/.test(d.type);
      (long ? askLong : ask)('改成什麼字？', d.text || '').then(function (t) {
        if (t === null) return;
        t = String(t).trim().slice(0, 300);
        if (!t && d.type !== 'callout') { toast('文字不能空白'); return; }
        drawPatch({ text: t || null });
      });
    };
    $('de-lv').onclick = function () {
      var d = drawSel(); if (!d) return;
      ask('要畫哪些比例？用逗號分開，例如 0, 0.382, 0.5, 0.618, 1, 1.618（留空 = 預設）', d.lv || '').then(function (t) {
        if (t === null) return;
        t = String(t).trim().slice(0, 160);
        if (t && !t.split(/[,，\s]+/).some(function (x) { return isFinite(parseFloat(x)); })) { toast('看不懂這些比例'); return; }
        drawPatch({ lv: t || null });
      });
    };
    $('de-lock').onclick = function () { var d = drawSel(); if (d) drawPatch({ locked: d.locked ? null : true }); };
    $('de-hide').onclick = function () { var d = drawSel(); if (!d) return; drawPatch({ hidden: true }); AC().draw.select(null); toast('已隱藏。要再顯示，到「物件清單」。'); };
    $('de-dup').onclick = function () { var d = drawSel(); if (d) AC().draw.duplicate(d.id); };
    $('de-del').onclick = function () { var d = drawSel(); if (!d) return; if (d.locked) { toast('這條線鎖住了，先解鎖才能刪'); return; } AC().draw.remove(d.id); toast('已刪除，可以按「復原」救回來'); };
    $('de-close').onclick = function () { AC().draw.select(null); };
    // 電腦鍵盤：Esc 取消、Delete 刪除選取的線、Ctrl/⌘+Z 復原
    document.addEventListener('keydown', function (e) {
      if (current !== 'chart') return;
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (!$('modal').classList.contains('hidden') || !$('sheet').classList.contains('hidden')) return;
      var D = AC().draw, d = D.selected();
      if (e.key === 'Escape') { if (AC()._state.tool.mode) AC().setTool(null); else D.select(null); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && d && !d.locked) { e.preventDefault(); D.remove(d.id); }
      else if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); D.undo(); }
      else if (e.key === 'Enter' && AC()._state.tool.mode) D.finish();
    });
    $('rp-back').onclick = function () { AC().replay.pause(); AC().replay.step(-1); };
    $('rp-fwd').onclick = function () { AC().replay.pause(); AC().replay.step(1); };
    $('rp-play').onclick = function () { if (AC()._state.replay.playing) AC().replay.pause(); else AC().replay.play(); };
    $('rp-exit').onclick = closeTools;
    $('seg-speed').onclick = function (e) { var b = e.target.closest('button'); if (b) AC().replay.speed(+b.dataset.v); };
  }

  /* ---------- 盤口 ---------- */
  function renderDomControls() {
    var o = chartOpts(0);
    $('dom-symbol').innerHTML = symbolOptions(o.base + '/' + o.quote).replace('<option value="__other">其他幣…</option>', '');
    document.querySelectorAll('#dom-ex button').forEach(function (b) { b.classList.toggle('on', b.dataset.v === o.exchange); });
  }
  function openDom() {
    renderDomControls();
    DomView.show(chartOpts(0));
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
    var o = chartOpts(0);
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
    $('set-snow').checked = window.Snow ? (typeof S().snow === 'boolean' ? S().snow : !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) : false;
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

  function downloadText(filename, text) { return downloadBlob(filename, new Blob([text], { type: 'application/json' })); }
  function downloadBlob(filename, blob) {
    var file = typeof File !== 'undefined' ? new File([blob], filename, { type: blob.type }) : null;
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
    $('set-snow').onchange = function () { S().snow = this.checked; Store.save({ keepTime: true }); if (window.Snow) Snow.refresh(); };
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
      var name = 'clementia-backup-' + d.getFullYear() + ('0' + (d.getMonth() + 1)).slice(-2) + ('0' + d.getDate()).slice(-2) + '.json';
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
  function listKey() { return JSON.stringify([allLists().map(function (l) { return [l.id, l.name, l.items]; }), S().activeList, S().watchSort, feedPairs()]); }
  Store.onChange(function (d, opts) {
    var key = listKey();
    if (key !== lastListKey) {
      lastListKey = key;
      renderWatchlist();
      startFeed();
      if (current === 'chart') renderChartControls();
      if (current === 'dom') renderDomControls();
      if (!opts || !opts.fromRemote) startFlowForCurrent();
    }
    if (current === 'chart') cells.forEach(function (c) { if (c) c.view.refreshAlertLines(); });
    // 雲端同步進來時，圖表跟著新的設定重畫
    if (opts && opts.fromRemote && current === 'chart') openChart();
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

  /* ---------- 首頁（3.1） ---------- */
  var home = { built: false, movers: [], moversAt: 0, moversErr: '', moversLoading: false, tab: 'gain', sparks: {}, sparkAt: {}, raf: 0, timer: 0 };
  var WEEK = ['日', '一', '二', '三', '四', '五', '六'];
  function homePairs() {
    var out = [], seen = {};
    allPairs().concat([{ base: 'BTC', quote: 'USDT' }, { base: 'ETH', quote: 'USDT' }, { base: 'SOL', quote: 'USDT' }]).forEach(function (p) {
      var k = p.base + '/' + p.quote;
      if (!seen[k] && out.length < 3) { seen[k] = 1; out.push(p); }
    });
    return out;
  }
  function tickOf(k) {
    var t = tickers[k] || {};
    var ex = ['binance', 'okx', 'bybit'].find(function (e) { return t[e] && isFinite(t[e].last); });
    if (!ex) return null;
    var chgEx = ['binance', 'okx', 'bybit'].find(function (e) { return t[e] && isFinite(t[e].changePct); });
    return { last: t[ex].last, chg: chgEx ? t[chgEx].changePct : NaN };
  }
  function chgPill(c) {
    if (!isFinite(c)) return '<span class="pill">—</span>';
    return '<span class="pill ' + (c >= 0 ? 'up-bg' : 'down-bg') + '">' + fmtPct(c) + '</span>';
  }
  function sparkSvg(rows, up) {
    if (!rows || rows.length < 2) return '<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none"></svg>';
    var lo = Infinity, hi = -Infinity;
    rows.forEach(function (v) { lo = Math.min(lo, v); hi = Math.max(hi, v); });
    var span = hi - lo || 1;
    var pts = rows.map(function (v, i) { return (i / (rows.length - 1) * 100).toFixed(1) + ',' + (30 - (v - lo) / span * 28).toFixed(1); });
    var cls = up ? 'up' : 'down';
    return '<svg class="spark ' + cls + '" viewBox="0 0 100 32" preserveAspectRatio="none"><polygon class="fill" points="0,32 ' + pts.join(' ') + ' 100,32"/><polyline points="' + pts.join(' ') + '"/></svg>';
  }
  function homeHtml() {
    var d = new Date();
    var QUICK = [
      ['list', '自選清單', '<path d="M4 6.5h16M4 12h16M4 17.5h10"/>'],
      ['screen', '選幣器', '<circle cx="10.5" cy="10.5" r="6"/><path d="m15 15 5 5"/>'],
      ['layout', '多圖', '<rect x="3.5" y="4" width="7.5" height="7" rx="1.5"/><rect x="13" y="4" width="7.5" height="7" rx="1.5"/><rect x="3.5" y="13" width="7.5" height="7" rx="1.5"/><rect x="13" y="13" width="7.5" height="7" rx="1.5"/>'],
      ['studies', '指標庫', '<path d="M3.5 17 9 11l4 4 7.5-8.5"/><path d="M16 6.5h4.5V11"/>'],
      ['dom', '盤口', '<path d="M4 5h9M4 9.5h13M4 14.5h7M4 19h15"/>'],
      ['data', '合約數據', '<path d="M4 20V10M9.3 20V5M14.6 20v-7M20 20V8"/>'],
      ['liqmap', '清算地圖', '<path d="M3.5 20h17"/><path d="M5 20v-4M8 20v-9M11 20v-6M14 20v-12M17 20v-7M20 20v-3"/>'],
      ['alerts', '警報', '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'],
      ['backup', '備份', '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 16.5V19a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-2.5"/>'],
      ['settings', '設定', '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>']
    ];
    return '<div class="home">' +
      '<div class="hero">' +
        '<div class="hero-text"><div class="hero-name">今日行情</div>' +
        '<div class="hero-sub">' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日　星期' + WEEK[d.getDay()] + '　<span id="home-net"></span></div></div>' +
      '</div>' +
      '<div class="home-cards" id="home-cards"></div>' +
      '<div class="quick">' + QUICK.map(function (q) {
        return '<button type="button" data-q="' + q[0] + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + q[2] + '</svg><span>' + q[1] + '</span></button>';
      }).join('') + '</div>' +
      '<div class="panel">' +
        '<div class="panel-head"><div class="tabs-line" id="home-mtabs">' +
          '<button type="button" data-t="gain">漲幅榜</button><button type="button" data-t="lose">跌幅榜</button><button type="button" data-t="vol">成交額</button>' +
        '</div></div>' +
        '<div class="mk-head"><span>幣種</span><span>最新價</span><span>24h 漲跌</span></div>' +
        '<ul class="mk-list" id="home-movers"></ul>' +
        '<p class="panel-foot" id="home-movers-foot">幣安現貨，USDT 計價，成交額 100 萬以上</p>' +
      '</div>' +
      '<div class="panel">' +
        '<div class="panel-head"><div class="panel-title" id="home-wl-title">自選</div><button type="button" class="link-btn" id="home-wl-all">全部 ›</button></div>' +
        '<div class="mk-head"><span>幣種</span><span>最新價</span><span>24h 漲跌</span></div>' +
        '<ul class="mk-list" id="home-wl"></ul>' +
      '</div>' +
      '<p class="home-foot">Clementia ' + APP_VERSION + '　·　製作者：十六</p>' +
    '</div>';
  }
  function renderHome() {
    var root = $('view-home');
    if (!home.built) {
      root.innerHTML = homeHtml();
      home.built = true;
      root.querySelector('.quick').onclick = function (e) {
        var b = e.target.closest('[data-q]'); if (!b) return;
        var q = b.dataset.q;
        if (q === 'list' || q === 'screen') { go('watch'); setWatchMode(q); }
        else if (q === 'layout') { go('chart'); openLayoutSheet(); }
        else if (q === 'studies') { go('chart'); openStudies(); }
        else if (q === 'dom') go('dom');
        else if (q === 'data' || q === 'liqmap') { if (window.DataView) DataView.open(q === 'liqmap' ? 'map' : null); go('data'); }
        else if (q === 'alerts' || q === 'backup' || q === 'settings') {
          go('settings');
          var id = q === 'alerts' ? 'alerts-settings' : q === 'backup' ? 'card-backup' : null;
          var el = id && $(id);
          if (el) setTimeout(function () { (el.closest('.card') || el).scrollIntoView({ block: 'start' }); }, 30);
        }
      };
      $('home-mtabs').onclick = function (e) {
        var b = e.target.closest('[data-t]'); if (!b) return;
        home.tab = b.dataset.t; drawMovers();
      };
      var openPair = function (e) {
        var li = e.target.closest('[data-k]'); if (!li) return;
        var q = li.dataset.k.split('/');
        openSymbol(q[0], q[1]);
      };
      $('home-movers').onclick = function (e) {
        var li = e.target.closest('[data-k]'); if (!li) return;
        var q = li.dataset.k.split('/');
        sheet(li.dataset.k, '<div class="pick-list"><button type="button" class="btn primary" data-a="chart">看圖表</button><button type="button" class="btn" data-a="list">加入清單…</button></div>', function (r) {
          r.querySelector('[data-a="chart"]').onclick = function () { closeSheet(); openSymbol(q[0], q[1]); };
          r.querySelector('[data-a="list"]').onclick = function () { addToListSheet(q[0], q[1]); };
        });
      };
      $('home-wl').onclick = openPair;
      $('home-cards').onclick = openPair;
      $('home-wl-all').onclick = function () { go('watch'); setWatchMode('list'); };
    }
    renderExStatus();
    drawHomeCards();
    drawHomeWatch();
    drawMovers();
    loadMovers(false);
    loadSparks();
    clearInterval(home.timer);
    home.timer = setInterval(function () {
      if (current !== 'home') { clearInterval(home.timer); return; }
      loadMovers(false); loadSparks();
    }, 60000);
  }
  function drawHomeCards() {
    var box = $('home-cards'); if (!box) return;
    var ps = homePairs();
    var html = ps.map(function (p) {
      var k = p.base + '/' + p.quote, t = tickOf(k), sp = home.sparks[k];
      var up = t ? t.chg >= 0 : sp ? sp[sp.length - 1] >= sp[0] : true;
      return '<button type="button" class="hcard" data-k="' + esc(k) + '">' +
        '<span class="hc-sym">' + esc(p.base) + '<small>/' + esc(p.quote) + '</small></span>' +
        '<span class="hc-price">' + (t ? fmtPrice(t.last) : '—') + '</span>' +
        '<span class="hc-chg ' + (t && isFinite(t.chg) ? (t.chg >= 0 ? 'up' : 'down') : '') + '">' + (t && isFinite(t.chg) ? fmtPct(t.chg) : '—') + '</span>' +
        sparkSvg(sp, up) + '</button>';
    }).join('');
    if (box.innerHTML !== html) box.innerHTML = html;
  }
  function rowHtml(k, base, quote, last, chg, sub) {
    return '<li data-k="' + esc(k) + '"><span class="mk-sym"><b>' + esc(base) + '</b><small>/' + esc(quote) + '</small>' + (sub ? '<em>' + sub + '</em>' : '') + '</span>' +
      '<span class="mk-price">' + (isFinite(last) ? fmtPrice(last) : '—') + '</span>' + chgPill(chg) + '</li>';
  }
  function drawHomeWatch() {
    var ul = $('home-wl'); if (!ul) return;
    var l = activeList();
    $('home-wl-title').textContent = l.name;
    var items = l.items.slice(0, 8);
    if (!items.length) { ul.innerHTML = '<li class="mk-empty">清單是空的，到「市場」加入幣種。</li>'; return; }
    ul.innerHTML = items.map(function (p) {
      var k = p.base + '/' + p.quote, t = tickOf(k);
      return rowHtml(k, p.base, p.quote, t ? t.last : NaN, t ? t.chg : NaN, '');
    }).join('');
  }
  function loadMovers(force) {
    if (home.moversLoading) return;
    if (!force && Date.now() - home.moversAt < 60000 && home.movers.length) return;
    home.moversLoading = true;
    Ex.fetchAllTickers('binance').then(function (rows) {
      home.movers = rows.filter(function (r) {
        return r.quote === 'USDT' && !STABLE.test(r.base) && !LEVER.test(r.base) && r.quoteVol >= 1e6 && isFinite(r.changePct);
      });
      home.moversAt = Date.now(); home.moversErr = '';
    }, function (e) {
      home.moversErr = '排行榜暫時拿不到資料（' + ((e && e.message) || '連線失敗') + '）';
    }).then(function () { home.moversLoading = false; drawMovers(); });
  }
  function drawMovers() {
    var ul = $('home-movers'); if (!ul) return;
    document.querySelectorAll('#home-mtabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.t === home.tab); });
    if (home.moversErr && !home.movers.length) { ul.innerHTML = '<li class="mk-empty">' + esc(home.moversErr) + '</li>'; return; }
    if (!home.movers.length) { ul.innerHTML = '<li class="mk-empty">載入中…</li>'; return; }
    var rows = home.movers.slice();
    if (home.tab === 'gain') rows.sort(function (a, b) { return b.changePct - a.changePct; });
    else if (home.tab === 'lose') rows.sort(function (a, b) { return a.changePct - b.changePct; });
    else rows.sort(function (a, b) { return b.quoteVol - a.quoteVol; });
    ul.innerHTML = rows.slice(0, 8).map(function (r) {
      return rowHtml(r.base + '/' + r.quote, r.base, r.quote, r.last, r.changePct, '成交額 ' + fmtBig(r.quoteVol));
    }).join('');
  }
  function loadSparks() {
    homePairs().forEach(function (p) {
      var k = p.base + '/' + p.quote;
      if (home.sparkAt[k] && Date.now() - home.sparkAt[k] < 5 * 60000) return;
      home.sparkAt[k] = Date.now();
      var tryEx = function (list) {
        if (!list.length) return;
        Ex.fetchCandles(list[0], p.base, p.quote, '1h', 24).then(function (rows) {
          home.sparks[k] = rows.map(function (r) { return r.close; });
          if (current === 'home') drawHomeCards();
        }, function () { tryEx(list.slice(1)); });
      };
      tryEx(['binance', 'okx', 'bybit']);
    });
  }
  function homeTick() {
    if (home.raf) return;
    home.raf = requestAnimationFrame(function () {
      home.raf = 0;
      if (current !== 'home') return;
      drawHomeCards(); drawHomeWatch();
    });
  }
  function homeNet(text) { var el = $('home-net'); if (el) el.textContent = text; }

  /* ---------- 啟動 ---------- */
  function init() {
    // 3.1 新版面第一次打開：原本是黑白配色的改成綠漲紅跌（設定裡可以改回黑白或紅漲綠跌），只做一次
    try {
      if (!localStorage.getItem('cpwa:v31')) {
        if (S().colorMode === 'bw') { S().colorMode = 'gr'; Store.save(); }
        localStorage.setItem('cpwa:v31', '1');
      }
    } catch (e) {}
    applyColorMode();
    $('btn-settings').onclick = function () { go(current === 'settings' ? 'home' : 'settings'); };
    setupTabbar();
    setupWatch();
    setupChart();
    setupDom();
    setupSettings();
    $('sheet-close').onclick = closeSheet;
    $('sheet').addEventListener('click', function (e) { if (e.target === $('sheet')) closeSheet(); });
    Flow.onTrade(function (tr) { var st = Flow.state; if (st) Alerts.onTrade(st.pair, tr); });
    Futures.onLiq(function (l) { Alerts.onLiq(l.pair, l); });
    Alerts.onFire(function () { if (current === 'chart') cells.forEach(function (c) { if (c) c.view.refreshAlertLines(); }); });
    startFlowForCurrent();
    Ex.onStatus(renderExStatus);
    renderExStatus();
    lastListKey = listKey();
    setWatchMode('list');
    renderWatchlist();
    startFeed();
    if (window.DataView) DataView.init({ toast: toast, sheet: sheet, closeSheet: closeSheet, openChart: function (b, q) { openSymbol(b, q); } });
    var ui = {};
    try { ui = JSON.parse(localStorage.getItem('cpwa:ui') || '{}'); } catch (e) {}
    if (window.Snow) Snow.init();
    go(VIEWS[ui.view] && ui.view !== 'settings' ? ui.view : 'home');
    setupSW();
    if (Sync.configured() && Sync.session()) Sync.syncNow();
    window.addEventListener('offline', function () { toast('目前離線，顯示的是最後收到的報價'); });
  }

  window.App = { version: APP_VERSION, tickers: tickers, go: go, toast: toast, confirm: confirmBox, sheet: sheet, closeSheet: closeSheet, ask: ask, askLong: askLong, addToList: addToListSheet };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
