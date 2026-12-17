/* 3.3 雪花主題：背景緩慢飄落的雪（很輕，可以在設定裡關掉）。
 * 只在首頁、市場、帳戶、設定這些頁面下雪；圖表、盤口、數據頁不下，免得干擾看盤和耗電。
 * App 在背景、或系統設定「減少動態效果」時不動。 */
(function () {
  'use strict';
  var VIEWS_ON = { home: 1, watch: 1, account: 1, settings: 1 };
  var cv = null, ctx = null, flakes = [], raf = null, last = 0, on = false, view = 'home', W = 0, H = 0, dpr = 1;
  var reduce = false;
  try { reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function enabled() {
    var s = window.Store && Store.data && Store.data.settings;
    if (s && typeof s.snow === 'boolean') return s.snow;
    return !reduce; // 沒設定過：系統要求減少動態效果時預設關
  }
  function size() {
    if (!cv) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
  }
  function make(y) {
    var big = Math.random() < 0.14;
    return {
      x: Math.random() * W, y: y === undefined ? Math.random() * H : y,
      r: big ? 3.2 + Math.random() * 2.6 : 0.8 + Math.random() * 1.6,
      vy: 9 + Math.random() * 16, sway: 6 + Math.random() * 12, ph: Math.random() * 6.28,
      a: big ? 0.34 + Math.random() * 0.2 : 0.22 + Math.random() * 0.4, star: big, rot: Math.random() * 6.28
    };
  }
  function count() { return Math.max(18, Math.min(46, Math.round(W * H / 15000))); }
  function star(f) {
    ctx.save(); ctx.translate(f.x, f.y); ctx.rotate(f.rot);
    ctx.strokeStyle = 'rgba(200,234,255,' + f.a + ')'; ctx.lineWidth = 1; ctx.lineCap = 'round';
    for (var k = 0; k < 6; k++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -f.r * 1.9);
      ctx.moveTo(0, -f.r * 1.1); ctx.lineTo(f.r * 0.55, -f.r * 1.55);
      ctx.moveTo(0, -f.r * 1.1); ctx.lineTo(-f.r * 0.55, -f.r * 1.55);
      ctx.stroke();
    }
    ctx.restore();
  }
  function frame(ts) {
    raf = null;
    if (!on) return;
    raf = requestAnimationFrame(frame);
    if (ts - last < 33) return; // 約每秒 30 張就夠
    var dt = last ? Math.min(0.1, (ts - last) / 1000) : 0.033;
    last = ts;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    for (var i = 0; i < flakes.length; i++) {
      var f = flakes[i];
      f.y += f.vy * dt; f.ph += dt * 0.8; f.rot += dt * 0.25;
      var x = f.x + Math.sin(f.ph) * f.sway;
      if (f.y > H + 10) { flakes[i] = make(-10); continue; }
      if (f.star) { var ox = f.x; f.x = x; star(f); f.x = ox; }
      else { ctx.fillStyle = 'rgba(220,240,255,' + f.a + ')'; ctx.beginPath(); ctx.arc(x, f.y, f.r, 0, 6.2832); ctx.fill(); }
    }
  }
  function update() {
    var want = !!cv && enabled() && VIEWS_ON[view] && document.visibilityState !== 'hidden';
    if (want === on) return;
    on = want;
    if (on) {
      size();
      var n = count();
      while (flakes.length < n) flakes.push(make());
      flakes.length = n;
      cv.classList.remove('hidden');
      last = 0;
      if (!raf) raf = requestAnimationFrame(frame);
    } else {
      if (raf) cancelAnimationFrame(raf);
      raf = null;
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
      if (cv) cv.classList.add('hidden');
    }
  }
  function init() {
    cv = document.getElementById('snow');
    if (!cv || !cv.getContext) return;
    ctx = cv.getContext('2d');
    window.addEventListener('resize', function () { if (on) { size(); flakes.forEach(function (f) { if (f.x > W) f.x = Math.random() * W; }); } });
    document.addEventListener('visibilitychange', update);
    update();
  }
  window.Snow = {
    init: init,
    setView: function (v) { view = v; update(); },
    refresh: update,
    get running() { return on; }
  };
})();
