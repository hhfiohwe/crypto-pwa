/* Service Worker：把 App 本身的檔案存在手機裡，沒網路也能打開。
 * 行情資料一律走網路，不會被快取。
 * 更新時只換這裡的快取，不會動到你的自選清單、設定、警報、畫線或金鑰（那些存在 localStorage），
 * 也不會動到逐筆成交紀錄（存在 IndexedDB）。
 */
var VERSION = '3.3.0';
var CACHE = 'cpwa-shell-' + VERSION;
var SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/draw.js',
  './js/store.js',
  './js/indicators.js',
  './js/exchanges.js',
  './js/private.js',
  './js/sync.js',
  './js/flowdb.js',
  './js/flow.js',
  './js/book.js',
  './js/futures.js',
  './js/alerts.js',
  './js/studies.js',
  './js/chart.js',
  './js/domview.js',
  './js/liqmodel.js',
  './js/deriv.js',
  './js/dataview.js',
  './js/app.js',
  './vendor/lightweight-charts.standalone.production.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/favicon-32.png',
  './icons/logo.svg',
  './js/snow.js'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('cpwa-shell-') === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('message', function (e) {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 交易所與雲端的請求不經過快取
  // 開頁面：先試網路（拿到最新版），沒網路就用快取
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).catch(function () {
      return caches.match('./index.html', { ignoreSearch: true });
    }));
    return;
  }
  // 其他 App 檔案：先用快取，沒有才上網
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    return hit || fetch(req);
  }));
});
