/* 交易所帳戶（唯讀）：用你在設定貼上的唯讀 API 金鑰，查持倉和成交紀錄。
 * - 金鑰只存在這台裝置（localStorage），不放進程式、不匯出、不同步。
 * - 簽章在瀏覽器裡用 WebCrypto 計算，金鑰不會送到交易所以外的地方。
 * - 交易所若不允許網頁直接連線（CORS），會顯示「這個瀏覽器無法直接連線」，本版不另外架中繼伺服器。
 */
(function () {
  'use strict';

  var enc = new TextEncoder();

  function hmac(secret, message) {
    return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      .then(function (key) { return crypto.subtle.sign('HMAC', key, enc.encode(message)); });
  }
  function toHex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function toBase64(buf) {
    var s = '';
    new Uint8Array(buf).forEach(function (b) { s += String.fromCharCode(b); });
    return btoa(s);
  }

  function PrivError(kind, message) { var e = new Error(message); e.kind = kind; return e; }

  function request(url, headers) {
    return fetch(url, { method: 'GET', headers: headers, cache: 'no-store' }).then(function (res) {
      return res.text().then(function (t) {
        var j = null;
        try { j = JSON.parse(t); } catch (e) {}
        if (!j) throw PrivError('http', '回應格式錯誤（HTTP ' + res.status + '）');
        j.__status = res.status;
        return j;
      });
    }, function () {
      if (navigator.onLine === false) throw PrivError('offline', '目前沒有網路');
      throw PrivError('cors', '這個瀏覽器無法直接連到這家交易所的帳戶 API（交易所不允許網頁直接連線，或網路問題）');
    });
  }

  /* ---------- 幣安 ---------- */
  var binanceOffset = null;
  function binanceTime() {
    if (binanceOffset !== null) return Promise.resolve(Date.now() + binanceOffset);
    return fetch('https://api.binance.com/api/v3/time', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (j) { binanceOffset = j.serverTime - Date.now(); return j.serverTime; }, function () { return Date.now(); });
  }
  function binanceSigned(k, path, params) {
    return binanceTime().then(function (ts) {
      var q = Object.keys(params || {}).map(function (p) { return p + '=' + encodeURIComponent(params[p]); });
      q.push('recvWindow=10000', 'timestamp=' + ts);
      var qs = q.join('&');
      return hmac(k.secret, qs).then(function (sig) {
        return request('https://api.binance.com' + path + '?' + qs + '&signature=' + toHex(sig), { 'X-MBX-APIKEY': k.key });
      });
    }).then(function (j) {
      if (j.code && j.code < 0) throw PrivError('api', '幣安：' + (j.msg || j.code));
      return j;
    });
  }
  function binance(k, pairs) {
    // 先查這把金鑰本身的權限
    var perm = binanceSigned(k, '/sapi/v1/account/apiRestrictions', {}).then(function (r) {
      return { withdraw: !!r.enableWithdrawals, trade: !!(r.enableSpotAndMarginTrading || r.enableFutures || r.enableMargin || r.enableInternalTransfer || r.permitsUniversalTransfer) };
    }, function () { return null; });
    return Promise.all([binanceSigned(k, '/api/v3/account', { omitZeroBalances: 'true' }), perm]).then(function (res) {
      var acc = res[0];
      var balances = (acc.balances || []).map(function (b) {
        return { asset: b.asset, free: +b.free, locked: +b.locked, total: +b.free + +b.locked };
      }).filter(function (b) { return b.total > 0; });
      // 成交紀錄要一個幣一個幣查，這裡查自選清單裡的幣（最多 10 個，避免太頻繁）
      var list = pairs.slice(0, 10);
      return Promise.all(list.map(function (p) {
        return binanceSigned(k, '/api/v3/myTrades', { symbol: p.base + p.quote, limit: 20 }).then(function (rows) {
          return (Array.isArray(rows) ? rows : []).map(function (t) {
            return { time: t.time, symbol: p.base + '/' + p.quote, side: t.isBuyer ? '買' : '賣', price: +t.price, qty: +t.qty, fee: +t.commission, feeAsset: t.commissionAsset };
          });
        }, function () { return []; });
      })).then(function (lists) {
        return { balances: balances, trades: [].concat.apply([], lists), warning: permNote(res[1]) };
      });
    });
  }

  /* ---------- OKX ---------- */
  function okxSigned(k, pathWithQuery) {
    var ts = new Date().toISOString();
    return hmac(k.secret, ts + 'GET' + pathWithQuery).then(function (sig) {
      return request('https://www.okx.com' + pathWithQuery, {
        'OK-ACCESS-KEY': k.key,
        'OK-ACCESS-SIGN': toBase64(sig),
        'OK-ACCESS-TIMESTAMP': ts,
        'OK-ACCESS-PASSPHRASE': k.passphrase || ''
      });
    }).then(function (j) {
      if (j.code !== '0') throw PrivError('api', 'OKX：' + (j.msg || j.code));
      return j.data || [];
    });
  }
  function okx(k) {
    return Promise.all([
      okxSigned(k, '/api/v5/account/balance'),
      okxSigned(k, '/api/v5/asset/balances').catch(function () { return []; }),
      okxSigned(k, '/api/v5/trade/fills-history?instType=SPOT&limit=50').catch(function () { return []; }),
      okxSigned(k, '/api/v5/account/config').then(function (d) {
        var p = String((d[0] && d[0].perm) || '');
        return p ? { withdraw: p.indexOf('withdraw') >= 0, trade: p.indexOf('trade') >= 0 } : null;
      }, function () { return null; })
    ]).then(function (r) {
      var map = {};
      var add = function (asset, free, locked, where) {
        if (!map[asset]) map[asset] = { asset: asset, free: 0, locked: 0, total: 0, where: [] };
        map[asset].free += free; map[asset].locked += locked; map[asset].total += free + locked;
        if (map[asset].where.indexOf(where) < 0) map[asset].where.push(where);
      };
      (r[0][0] && r[0][0].details || []).forEach(function (d) { add(d.ccy, +d.availBal || 0, +d.frozenBal || 0, '交易帳戶'); });
      (r[1] || []).forEach(function (d) { add(d.ccy, +d.availBal || 0, +d.frozenBal || 0, '資金帳戶'); });
      var balances = Object.keys(map).map(function (a) { return map[a]; }).filter(function (b) { return b.total > 0; });
      var trades = (r[2] || []).map(function (t) {
        return { time: +t.ts, symbol: t.instId.replace('-', '/'), side: t.side === 'buy' ? '買' : '賣', price: +t.fillPx, qty: +t.fillSz, fee: -(+t.fee), feeAsset: t.feeCcy };
      });
      return { balances: balances, trades: trades, warning: permNote(r[3]) };
    });
  }

  /* ---------- Bybit ---------- */
  function bybitSigned(k, path, query) {
    var ts = String(Date.now()), recv = '10000';
    return hmac(k.secret, ts + k.key + recv + query).then(function (sig) {
      return request('https://api.bybit.com' + path + '?' + query, {
        'X-BAPI-API-KEY': k.key,
        'X-BAPI-TIMESTAMP': ts,
        'X-BAPI-RECV-WINDOW': recv,
        'X-BAPI-SIGN': toHex(sig)
      });
    }).then(function (j) {
      if (j.retCode !== 0) throw PrivError('api', 'Bybit：' + (j.retMsg || j.retCode));
      return j.result || {};
    });
  }
  function bybit(k) {
    return Promise.all([
      bybitSigned(k, '/v5/account/wallet-balance', 'accountType=UNIFIED'),
      bybitSigned(k, '/v5/execution/list', 'category=spot&limit=50').catch(function () { return {}; }),
      bybitSigned(k, '/v5/user/query-api', '').then(function (r) {
        if (typeof r.readOnly === 'undefined') return null;
        var perms = r.permissions || {};
        var w = (perms.Wallet || []).some(function (x) { return /Withdraw/i.test(x); });
        return { withdraw: w, trade: r.readOnly !== 1 };
      }, function () { return null; })
    ]).then(function (r) {
      var balances = [];
      ((r[0].list || [])[0] || { coin: [] }).coin.forEach(function (c) {
        var total = +c.walletBalance || 0, locked = +c.locked || 0;
        if (total > 0) balances.push({ asset: c.coin, free: total - locked, locked: locked, total: total, usd: +c.usdValue || null });
      });
      var trades = (r[1].list || []).map(function (t) {
        return { time: +t.execTime, symbol: t.symbol, side: t.side === 'Buy' ? '買' : '賣', price: +t.execPrice, qty: +t.execQty, fee: +t.execFee, feeAsset: t.feeCurrency || '' };
      });
      return { balances: balances, trades: trades, warning: permNote(r[2]) };
    });
  }

  // 金鑰權限檢查：不是唯讀就提醒
  function permNote(p) {
    if (!p) return '';
    if (p.withdraw) return '這把金鑰有「提領」權限！請到交易所刪掉它，改建一把只有「讀取」權限的金鑰。';
    if (p.trade) return '這把金鑰有「交易」權限。建議改用只有「讀取」權限的金鑰。';
    return '';
  }

  function load(ex, keys, pairs) {
    if (!keys || !keys.key || !keys.secret) return Promise.reject(PrivError('nokey', '尚未設定金鑰'));
    if (!window.crypto || !crypto.subtle) return Promise.reject(PrivError('nocrypto', '這個瀏覽器不支援簽章（需要 HTTPS 網址）'));
    if (ex === 'binance') return binance(keys, pairs);
    if (ex === 'okx') return okx(keys);
    return bybit(keys);
  }

  window.PrivateApi = { load: load, _hmac: hmac, _toHex: toHex, _toBase64: toBase64 };
})();
