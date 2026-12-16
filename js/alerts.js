/* 警報：價格到價、大單、爆倉。
 * 只在 App 開著（畫面在前景）時檢查。iPhone 鎖定或切到別的 App 時網頁會暫停，
 * 這時不會響；要在背景收到通知需要另外架推播伺服器，本版沒有做。
 * 觸發時：畫面上方跳出提示（不會自己消失）、播放提示音、若已允許系統通知就再送一則通知。
 */
(function () {
  'use strict';

  var Ex = window.Exchanges;
  var fired = [];          // 最近觸發的紀錄（只在記憶體）
  var cooldown = {};       // 大單、爆倉警報 15 秒內不重複響
  var lastPrice = {};      // lastPrice[pair][ex]
  var audioCtx = null;
  var listeners = [];

  function D() { return Store.data; }
  function uid() { return 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]; }); }
  function fmtP(n) { var p = ChartView.precisionFor(n); return Number(n).toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p }); }
  function fmtAmt(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(0);
  }
  function srcName(s) { return s && s !== 'any' ? Ex.NAMES[s] : '任一家'; }

  function describe(a) {
    var q = a.pair.split('/')[1] || '';
    if (a.kind === 'price') return a.pair + ' ' + (a.op === 'above' ? '漲到' : '跌到') + ' ' + fmtP(a.value) + '（' + srcName(a.src) + '）';
    if (a.kind === 'big') return a.pair + ' 出現 ' + fmtAmt(a.value) + ' ' + q + ' 以上的大單（' + srcName(a.src) + '）';
    return a.pair + ' 出現 ' + fmtAmt(a.value) + ' USDT 以上的爆倉';
  }

  /* ---------- 新增、刪除 ---------- */
  function add(alert) {
    var a = Object.assign({ id: uid(), active: true, src: 'any', createdAt: Date.now() }, alert);
    D().alerts.push(a);
    Store.save();
    return a;
  }
  function remove(id) {
    var i = D().alerts.findIndex(function (a) { return a.id === id; });
    if (i >= 0) { D().alerts.splice(i, 1); Store.save(); }
  }
  function setActive(id, on, curPrice) {
    var a = D().alerts.find(function (x) { return x.id === id; });
    if (!a) return;
    a.active = on;
    if (on) {
      delete a.firedAt;
      // 重新啟用時依現價決定方向，免得一啟用就響
      if (a.kind === 'price' && curPrice) a.op = a.value >= curPrice ? 'above' : 'below';
    }
    Store.save();
  }
  function forPair(pair) { return D().alerts.filter(function (a) { return a.pair === pair; }); }

  /* ---------- 檢查 ---------- */
  function onPrice(pair, ex, price) {
    if (!(price > 0)) return;
    (lastPrice[pair] || (lastPrice[pair] = {}))[ex] = price;
    var list = D().alerts;
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      if (!a.active || a.kind !== 'price' || a.pair !== pair) continue;
      if (a.src && a.src !== 'any' && a.src !== ex) continue;
      if ((a.op === 'above' && price >= a.value) || (a.op === 'below' && price <= a.value)) {
        a.active = false; a.firedAt = Date.now();
        Store.save();
        fire(a, Ex.NAMES[ex] + ' 現價 ' + fmtP(price));
      }
    }
  }

  function onTrade(pair, tr) {
    var n = tr.p * tr.q;
    D().alerts.forEach(function (a) {
      if (!a.active || a.kind !== 'big' || a.pair !== pair || n < a.value) return;
      if (a.src && a.src !== 'any' && a.src !== tr.ex) return;
      if (cooldown[a.id] && Date.now() - cooldown[a.id] < 15000) return;
      cooldown[a.id] = Date.now();
      fire(a, Ex.NAMES[tr.ex] + ' 主動' + (tr.s > 0 ? '買' : '賣') + ' ' + fmtAmt(n) + '，價格 ' + fmtP(tr.p));
    });
  }

  function onLiq(pair, l) {
    D().alerts.forEach(function (a) {
      if (!a.active || a.kind !== 'liq' || a.pair !== pair || l.usd < a.value) return;
      if (cooldown[a.id] && Date.now() - cooldown[a.id] < 15000) return;
      cooldown[a.id] = Date.now();
      fire(a, Ex.NAMES[l.ex] + (l.side === 'long' ? ' 多單' : ' 空單') + '爆倉 ' + fmtAmt(l.usd) + ' USDT，價格 ' + fmtP(l.p));
    });
  }

  /* ---------- 通知 ---------- */
  function fire(a, detail) {
    var rec = { id: a.id, text: describe(a), detail: detail, at: Date.now() };
    fired.unshift(rec);
    if (fired.length > 30) fired.pop();
    showBanner(rec);
    if (D().settings.alertSound) beep();
    try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch (e) {}
    systemNotify(rec);
    listeners.forEach(function (fn) { try { fn(rec); } catch (e) {} });
  }

  function showBanner(rec) {
    var box = document.getElementById('alert-banners');
    if (!box) return;
    var el = document.createElement('div');
    el.className = 'alert-banner';
    var t = new Date(rec.at);
    el.innerHTML = '<div><b>警報</b>　' + esc(rec.text) + '<br><small>' + esc(rec.detail) + '　' +
      ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ':' + ('0' + t.getSeconds()).slice(-2) + '</small></div>' +
      '<button type="button" class="txt-btn">關閉</button>';
    el.querySelector('button').onclick = function () { el.remove(); };
    box.prepend(el);
    while (box.children.length > 3) box.lastChild.remove();
  }

  function unlockAudio() {
    try {
      if (!audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {}
  }
  // iPhone 規定要先碰過畫面才能出聲，所以第一次點畫面時先準備好
  document.addEventListener('pointerdown', unlockAudio, { passive: true });
  document.addEventListener('touchend', unlockAudio, { passive: true });

  function beep() {
    if (!audioCtx) return;
    try {
      var t0 = audioCtx.currentTime;
      [0, 0.22, 0.44].forEach(function (d, i) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = i === 2 ? 1320 : 880;
        g.gain.setValueAtTime(0.0001, t0 + d);
        g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.18);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t0 + d); o.stop(t0 + d + 0.2);
      });
    } catch (e) {}
  }

  function notifySupported() { return typeof Notification !== 'undefined'; }
  function notifyState() {
    if (!notifySupported()) return 'unsupported';
    return Notification.permission; // granted / denied / default
  }
  function requestNotify() {
    if (!notifySupported()) return Promise.resolve('unsupported');
    try {
      var r = Notification.requestPermission();
      return (r && r.then ? r : Promise.resolve(Notification.permission));
    } catch (e) { return Promise.resolve(Notification.permission); }
  }
  function systemNotify(rec) {
    if (notifyState() !== 'granted') return;
    var title = 'Clementia 警報';
    var opts = { body: rec.text + '\n' + rec.detail, tag: rec.id + rec.at, icon: 'icons/icon-192.png' };
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then(function (reg) { return reg.showNotification(title, opts); })
        .catch(function () { try { new Notification(title, opts); } catch (e) {} });
    } else {
      try { new Notification(title, opts); } catch (e) {}
    }
  }

  /* ---------- 畫面：某個幣的警報面板 ---------- */
  function currentPrice(pair) {
    var t = (window.App && App.tickers[pair]) || {};
    var ex = ['binance', 'okx', 'bybit'].find(function (e) { return t[e] && t[e].last; });
    return ex ? t[ex].last : null;
  }

  function panelHtml(pair, presetPrice) {
    var cur = currentPrice(pair);
    var list = forPair(pair);
    var quote = pair.split('/')[1];
    var html = '<p class="hint">現價 ' + (cur ? fmtP(cur) : '—') + '。只在 App 開著時檢查，鎖定螢幕或切到別的 App 不會響。</p>' +
      '<div class="alert-form">' +
      '<label class="field">類型<select id="al-kind"><option value="price">價格到價</option><option value="big">大單成交</option>' +
      (quote === 'USDT' ? '<option value="liq">爆倉</option>' : '') + '</select></label>' +
      '<label class="field" id="al-val-label">價格<input id="al-val" type="number" inputmode="decimal" step="any" value="' + (presetPrice ? +presetPrice.toPrecision(8) : (cur ? +cur.toPrecision(8) : '')) + '"></label>' +
      '<label class="field" id="al-src-wrap">交易所<select id="al-src"><option value="any">任一家</option><option value="binance">幣安</option><option value="okx">OKX</option><option value="bybit">Bybit</option></select></label>' +
      '<button class="btn primary" type="button" id="al-add">加入警報</button>' +
      '</div>';
    html += '<h3>這個幣的警報</h3>';
    html += list.length ? '<ul class="alert-list">' + list.map(function (a) {
      return '<li data-id="' + esc(a.id) + '"><div>' + esc(describe(a)) + '<br><small>' +
        (a.active ? '等待中' : '已觸發' + (a.firedAt ? ' ' + new Date(a.firedAt).toLocaleString('zh-TW') : '') + '，已停用') +
        '</small></div><div class="btn-row">' +
        (a.active ? '' : '<button class="btn" type="button" data-on>重新啟用</button>') +
        '<button class="btn danger" type="button" data-del>刪除</button></div></li>';
    }).join('') + '</ul>' : '<p class="hint">還沒有警報。</p>';
    if (fired.length) {
      html += '<h3>最近觸發</h3><ul class="alert-list">' + fired.slice(0, 10).map(function (r) {
        return '<li><div>' + esc(r.text) + '<br><small>' + esc(r.detail) + '　' + new Date(r.at).toLocaleTimeString('zh-TW') + '</small></div></li>';
      }).join('') + '</ul>';
    }
    return html;
  }

  function bindPanel(root, pair, rerender) {
    var kind = root.querySelector('#al-kind');
    var sync = function () {
      var k = kind.value;
      root.querySelector('#al-val-label').firstChild.textContent = k === 'price' ? '價格' : k === 'big' ? '單筆成交金額至少（' + pair.split('/')[1] + '）' : '爆倉金額至少（USDT）';
      root.querySelector('#al-src-wrap').classList.toggle('hidden', k === 'liq');
      if (k !== 'price') root.querySelector('#al-val').value = k === 'big' ? 100000 : 50000;
    };
    kind.onchange = sync;
    root.querySelector('#al-add').onclick = function () {
      var v = parseFloat(root.querySelector('#al-val').value);
      if (!(v > 0)) { App.toast('請輸入大於 0 的數字'); return; }
      var k = kind.value;
      var a = { kind: k, pair: pair, value: v, src: k === 'liq' ? 'any' : root.querySelector('#al-src').value };
      if (k === 'price') {
        var cur = currentPrice(pair);
        if (!cur) { App.toast('還沒有現價，等報價出來再設'); return; }
        a.op = v >= cur ? 'above' : 'below';
      }
      add(a);
      App.toast('已加入：' + describe(a));
      rerender();
    };
    root.querySelectorAll('.alert-list li[data-id]').forEach(function (li) {
      var id = li.dataset.id;
      var on = li.querySelector('[data-on]');
      if (on) on.onclick = function () { setActive(id, true, currentPrice(pair)); rerender(); };
      li.querySelector('[data-del]').onclick = function () {
        App.confirm('要刪除這個警報嗎？', '刪除').then(function (ok) { if (ok) { remove(id); rerender(); } });
      };
    });
  }

  function openPanel(pair, presetPrice) {
    var render = function () {
      App.sheet('警報　' + pair, panelHtml(pair, presetPrice), function (root) { bindPanel(root, pair, render); });
      presetPrice = null;
    };
    render();
  }

  /* ---------- 設定頁：全部警報 ---------- */
  function settingsHtml() {
    var list = D().alerts;
    var ns = notifyState();
    var standalone = navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
    var nsText = {
      granted: '系統通知：已允許',
      denied: '系統通知：已拒絕（要到 iPhone 的「設定」→「通知」→「Clementia」打開）',
      'default': '系統通知：還沒允許',
      unsupported: standalone ? '系統通知：這台裝置不支援' : '系統通知：iPhone 要先「加入主畫面」，從主畫面打開才能允許（需 iOS 16.4 以上）'
    }[ns];
    return '<p class="hint">警報只在 App 開著、畫面在前景時檢查。鎖定螢幕或切到別的 App 時不會響，回到 App 後也不會補響。大單和爆倉警報只對目前圖表正在看的幣有效。</p>' +
      '<label class="check"><input type="checkbox" id="al-sound"' + (D().settings.alertSound ? ' checked' : '') + '> 觸發時播放提示音</label>' +
      '<p class="hint">' + nsText + '</p>' +
      (ns === 'default' ? '<div class="btn-row"><button class="btn" type="button" id="al-notify">允許系統通知</button></div>' : '') +
      '<div class="btn-row"><button class="btn" type="button" id="al-test">測試提示</button></div>' +
      (list.length ? '<ul class="alert-list">' + list.map(function (a) {
        return '<li data-id="' + esc(a.id) + '"><div>' + esc(describe(a)) + '<br><small>' + (a.active ? '等待中' : '已觸發，已停用') + '</small></div>' +
          '<div class="btn-row"><button class="btn danger" type="button" data-del>刪除</button></div></li>';
      }).join('') + '</ul>' : '<p class="hint">目前沒有警報。到「圖表」按「警報」新增。</p>');
  }
  function bindSettings(root, rerender) {
    root.querySelector('#al-sound').onchange = function () { D().settings.alertSound = this.checked; Store.save(); };
    var n = root.querySelector('#al-notify');
    if (n) n.onclick = function () { requestNotify().then(rerender); };
    root.querySelector('#al-test').onclick = function () {
      unlockAudio();
      fire({ id: 'test', kind: 'price', pair: '測試', op: 'above', value: 1, src: 'any' }, '這是測試，提示音和通知都正常就會看到／聽到');
    };
    root.querySelectorAll('.alert-list li[data-id]').forEach(function (li) {
      li.querySelector('[data-del]').onclick = function () {
        App.confirm('要刪除這個警報嗎？', '刪除').then(function (ok) { if (ok) { remove(li.dataset.id); rerender(); } });
      };
    });
  }

  window.Alerts = {
    add: add, remove: remove, setActive: setActive, forPair: forPair, describe: describe,
    onPrice: onPrice, onTrade: onTrade, onLiq: onLiq,
    openPanel: openPanel, settingsHtml: settingsHtml, bindSettings: bindSettings,
    onFire: function (fn) { listeners.push(fn); },
    fired: fired,
    _fire: fire
  };
})();
