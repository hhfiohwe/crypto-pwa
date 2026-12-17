/* 畫線工具（3.3）：工具清單、每種工具的幾何、畫圖、點選判斷。
 * 只做計算和畫圖，不碰資料儲存，方便測試。
 *
 * 一條畫線的資料：
 *   { id, type, a, b, c, m: [第 4 點以後], text, color, w: 線寬, dash: 's'|'d'|'o', fill: 0~0.5,
 *     ext: 'n'|'r'|'l'|'b'（直線往哪邊延伸）, lv: '自訂斐波比例', locked, hidden }
 *   點的格式 { t: 秒, p: 價格 }。前三點放在 a、b、c（跟 3.0 版相容），第四點以後放在 m。
 *
 * cv（座標轉換，由圖表提供）：
 *   x(t) y(p) → 螢幕座標（可能是 null），t(x) p(y) → 反過來，W H 畫面寬高，
 *   fmt(p) 價格文字，bars(t0, t1) 兩個時間之間幾根 K 線，
 *   range(t0, t1) → 這段時間的 K 線 [{time, open, high, low, close, volume, delta}]，
 *   tf K 線秒數，lastT 最後一根的時間
 */
(function (root) {
  'use strict';

  var CATS = [
    ['line', '線條'], ['channel', '通道'], ['pitch', '叉子線・江恩'], ['fib', '斐波那契'],
    ['pattern', '型態'], ['wave', '艾略特波浪・週期'], ['measure', '預測・測量'], ['volume', '成交量・訂單流（ATAS）'],
    ['shape', '形狀・畫筆'], ['note', '文字・標註']
  ];

  // n：要點幾下（-1 = 不固定，點「完成」結束；0 = 按住拖動的畫筆）
  var TOOLS = [
    // 線條
    { id: 'trend', name: '趨勢線', cat: 'line', n: 2, ext: true, hint: '點兩下：起點、終點。' },
    { id: 'ray', name: '射線', cat: 'line', n: 2, hint: '點兩下：起點和方向，往右一直延伸。' },
    { id: 'infoline', name: '資訊線', cat: 'line', n: 2, ext: true, hint: '點兩下：線上會顯示漲跌、幾根 K 線和角度。' },
    { id: 'xline', name: '延長線', cat: 'line', n: 2, hint: '點兩下：往左右兩邊一直延伸。' },
    { id: 'angle', name: '趨勢角度', cat: 'line', n: 2, ext: true, hint: '點兩下：顯示線的角度。' },
    { id: 'hline', name: '水平線', cat: 'line', n: 1, hint: '點一下價位。' },
    { id: 'hray', name: '水平射線', cat: 'line', n: 1, hint: '點一下，從那裡往右畫。' },
    { id: 'vline', name: '垂直線', cat: 'line', n: 1, hint: '點一下時間。' },
    { id: 'cross', name: '十字線', cat: 'line', n: 1, hint: '點一下，畫一條水平加一條垂直線。' },
    { id: 'arrow', name: '箭頭線', cat: 'line', n: 2, ext: true, hint: '點兩下：從第一下指向第二下。' },
    { id: 'path', name: '路徑（帶箭頭）', cat: 'line', n: -1, hint: '一直點，點完按「完成」（或在最後一點再點一下）。' },
    // 通道
    { id: 'channel', name: '平行通道', cat: 'channel', n: 3, ext: true, fill: 0.07, hint: '點三下：先畫一條線，第三下決定寬度。' },
    { id: 'regression', name: '回歸趨勢通道', cat: 'channel', n: 2, fill: 0.06, hint: '點兩下選時間範圍，用收盤價算回歸線和 ±2 標準差。' },
    { id: 'flattop', name: '頂底平通道', cat: 'channel', n: 3, fill: 0.07, hint: '點三下：先畫斜線，第三下是水平邊的價位。' },
    { id: 'disjoint', name: '不相交通道', cat: 'channel', n: 3, fill: 0.07, hint: '點三下：先畫一條線，第三下是另一邊（斜率相反）。' },
    // 叉子線・江恩
    { id: 'pitchfork', name: '安德魯叉子線', cat: 'pitch', n: 3, fill: 0.05, hint: '點三下：起點、第一個轉折、第二個轉折。' },
    { id: 'schiff', name: '希夫叉子線', cat: 'pitch', n: 3, fill: 0.05, hint: '點三下：起點、第一個轉折、第二個轉折（起點移到一半價位）。' },
    { id: 'mschiff', name: '改良希夫叉子線', cat: 'pitch', n: 3, fill: 0.05, hint: '點三下：起點、第一個轉折、第二個轉折（起點移到兩點中間）。' },
    { id: 'gannbox', name: '江恩箱', cat: 'pitch', n: 2, hint: '點兩下：方框的兩個對角。' },
    { id: 'gannsq', name: '江恩正方', cat: 'pitch', n: 2, hint: '點兩下：方框的兩個對角，會畫出四等分格線和對角線。' },
    { id: 'gannfan', name: '江恩扇形', cat: 'pitch', n: 2, hint: '點兩下：起點和 1×1 線經過的點。' },
    { id: 'pitchfan', name: '叉形扇', cat: 'pitch', n: 3, hint: '點三下：起點、兩個轉折，從起點畫出斐波比例的扇形線。' },
    // 斐波那契
    { id: 'fib', name: '斐波回撤', cat: 'fib', n: 2, ext: true, fib: 'ret', fill: 0.04, hint: '點兩下：先點高點（或低點），再點低點（或高點）。' },
    { id: 'fibext', name: '趨勢斐波延伸', cat: 'fib', n: 3, fib: 'ext', hint: '點三下：起漲點、高點、回檔低點（做空反過來）。' },
    { id: 'fibchannel', name: '斐波通道', cat: 'fib', n: 3, fib: 'chan', hint: '點三下：先畫一條線，第三下決定 100% 的寬度。' },
    { id: 'fibtime', name: '斐波時間週期', cat: 'fib', n: 2, hint: '點兩下：兩點的時間差當 1，往右畫 1、2、3、5、8…' },
    { id: 'fibfan', name: '斐波速度阻力扇', cat: 'fib', n: 2, hint: '點兩下：起點和終點。' },
    { id: 'fibtimeext', name: '趨勢斐波時間', cat: 'fib', n: 3, hint: '點三下：前兩點的時間差當 1，從第三點往右畫比例。' },
    { id: 'fibcircle', name: '斐波圓', cat: 'fib', n: 2, hint: '點兩下：圓心和 100% 的位置。' },
    { id: 'fibspiral', name: '斐波螺旋', cat: 'fib', n: 2, hint: '點兩下：中心和起始半徑。' },
    { id: 'fibarc', name: '斐波速度阻力弧', cat: 'fib', n: 2, hint: '點兩下：起點和終點，弧線畫在終點。' },
    { id: 'fibwedge', name: '斐波楔形', cat: 'fib', n: 3, hint: '點三下：頂點、楔形的兩邊。' },
    // 型態
    { id: 'xabcd', name: 'XABCD 諧波型態', cat: 'pattern', n: 5, fill: 0.12, labels: ['X', 'A', 'B', 'C', 'D'], hint: '依序點 X、A、B、C、D 五個轉折。' },
    { id: 'cypher', name: '賽福型態', cat: 'pattern', n: 5, fill: 0.12, labels: ['X', 'A', 'B', 'C', 'D'], hint: '依序點 X、A、B、C、D 五個轉折。' },
    { id: 'abcd', name: 'ABCD 型態', cat: 'pattern', n: 4, labels: ['A', 'B', 'C', 'D'], hint: '依序點 A、B、C、D。' },
    { id: 'hs', name: '頭肩型態', cat: 'pattern', n: 7, fill: 0.1, labels: ['', '左肩', '', '頭', '', '右肩', ''], hint: '依序點七下：起點、左肩、頸線、頭、頸線、右肩、終點。' },
    { id: 'trianglepat', name: '三角收斂型態', cat: 'pattern', n: 4, fill: 0.08, labels: ['A', 'B', 'C', 'D'], hint: '依序點四個轉折。' },
    { id: 'threedrives', name: '三推型態', cat: 'pattern', n: 7, labels: ['', '1', '', '2', '', '3', ''], hint: '依序點七個轉折。' },
    // 艾略特・週期
    { id: 'ew12345', name: '艾略特推動浪（12345）', cat: 'wave', n: 6, labels: ['(0)', '(1)', '(2)', '(3)', '(4)', '(5)'], hint: '依序點 0 到 5 六個轉折。' },
    { id: 'ewabc', name: '艾略特修正浪（ABC）', cat: 'wave', n: 4, labels: ['(0)', '(A)', '(B)', '(C)'], hint: '依序點 0、A、B、C。' },
    { id: 'ewabcde', name: '艾略特三角浪（ABCDE）', cat: 'wave', n: 6, labels: ['(0)', '(A)', '(B)', '(C)', '(D)', '(E)'], hint: '依序點 0、A、B、C、D、E。' },
    { id: 'ewwxy', name: '艾略特雙重組合（WXY）', cat: 'wave', n: 4, labels: ['(0)', '(W)', '(X)', '(Y)'], hint: '依序點 0、W、X、Y。' },
    { id: 'ewwxyxz', name: '艾略特三重組合（WXYXZ）', cat: 'wave', n: 6, labels: ['(0)', '(W)', '(X)', '(Y)', '(X)', '(Z)'], hint: '依序點 0、W、X、Y、X、Z。' },
    { id: 'cyclic', name: '循環線', cat: 'wave', n: 2, hint: '點兩下：兩點的時間差當一個週期，往右重複。' },
    { id: 'timecycles', name: '時間週期弧', cat: 'wave', n: 2, hint: '點兩下：一個週期的起點和終點。' },
    { id: 'sine', name: '正弦線', cat: 'wave', n: 2, hint: '點兩下：波峰和下一個波谷。' },
    // 預測・測量
    { id: 'long', name: '做多部位', cat: 'measure', n: 3, hint: '點三下：進場價、目標價、停損價。' },
    { id: 'short', name: '做空部位', cat: 'measure', n: 3, hint: '點三下：進場價、目標價、停損價。' },
    { id: 'forecast', name: '預測', cat: 'measure', n: 2, hint: '點兩下：從現在的位置指向你預測的位置。' },
    { id: 'measure', name: '日期與價格範圍（尺規）', cat: 'measure', n: 2, fill: 0.08, hint: '點兩下：量出漲跌多少、幾根 K 線、成交量。' },
    { id: 'daterange', name: '日期範圍', cat: 'measure', n: 2, fill: 0.08, hint: '點兩下：量出幾根 K 線、多久、成交量。' },
    { id: 'pricerange', name: '價格範圍', cat: 'measure', n: 2, fill: 0.08, hint: '點兩下：量出價差和百分比。' },
    { id: 'projection', name: '投影', cat: 'measure', n: 3, fill: 0.08, hint: '點三下：起點、高點、回檔點，顯示回檔幅度。' },
    { id: 'barspat', name: 'K 線型態複製', cat: 'measure', n: 3, hint: '點三下：前兩下選要複製的 K 線，第三下是貼上的位置。' },
    { id: 'ghost', name: '幽靈 K 線', cat: 'measure', n: -1, hint: '一直點走勢的轉折，點完按「完成」，會畫成假想的 K 線。' },
    // 成交量・訂單流
    { id: 'frvp', name: '固定範圍成交量分佈', cat: 'volume', n: 2, hint: '點兩下選時間範圍，畫出各價位成交量、控制點（POC）、價值區。' },
    { id: 'anchoredvp', name: '錨定成交量分佈', cat: 'volume', n: 1, hint: '點一下起點，算到最新一根。' },
    { id: 'avwap', name: '錨定 VWAP', cat: 'volume', n: 1, hint: '點一下起點，從那裡開始算成交量加權均價。' },
    { id: 'statbox', name: '區間統計方框', cat: 'volume', n: 2, fill: 0.06, hint: '點兩下：方框內顯示成交量、主動買賣、差額、K 線數。' },
    { id: 'zone', name: '價格區（延伸到被碰到）', cat: 'volume', n: 2, fill: 0.16, hint: '點兩下：方框會往右延伸，直到價格碰到為止。' },
    { id: 'fvg', name: '失衡區（缺口）掃描', cat: 'volume', n: 2, hint: '點兩下選時間範圍，自動找出三根 K 線的失衡缺口，延伸到被回補為止。' },
    // 形狀・畫筆
    { id: 'brush', name: '畫筆', cat: 'shape', n: 0, hint: '按住在圖上拖動。' },
    { id: 'highlighter', name: '螢光筆', cat: 'shape', n: 0, hint: '按住在圖上拖動。' },
    { id: 'rect', name: '方框', cat: 'shape', n: 2, fill: 0.08, hint: '點兩下：方框的兩個對角。' },
    { id: 'rotrect', name: '旋轉方框', cat: 'shape', n: 3, fill: 0.08, hint: '點三下：一條邊的兩端，第三下決定寬度。' },
    { id: 'circle', name: '圓形', cat: 'shape', n: 2, fill: 0.08, hint: '點兩下：圓心和邊。' },
    { id: 'ellipse', name: '橢圓', cat: 'shape', n: 2, fill: 0.08, hint: '點兩下：外框的兩個對角。' },
    { id: 'triangle', name: '三角形', cat: 'shape', n: 3, fill: 0.08, hint: '點三下：三個角。' },
    { id: 'arc', name: '弧線', cat: 'shape', n: 3, hint: '點三下：起點、終點、弧線經過的點。' },
    { id: 'curve', name: '曲線', cat: 'shape', n: 3, hint: '點三下：起點、終點、彎曲的方向。' },
    { id: 'dcurve', name: '雙彎曲線', cat: 'shape', n: 4, hint: '點四下：起點、兩個彎曲點、終點。' },
    { id: 'polyline', name: '折線', cat: 'shape', n: -1, hint: '一直點，點完按「完成」。' },
    { id: 'arrowmarker', name: '粗箭頭', cat: 'shape', n: 2, hint: '點兩下：箭尾、箭頭。' },
    { id: 'arrowup', name: '向上箭頭標記', cat: 'shape', n: 1, hint: '點一下。' },
    { id: 'arrowdown', name: '向下箭頭標記', cat: 'shape', n: 1, hint: '點一下。' },
    // 文字・標註
    { id: 'text', name: '文字', cat: 'note', n: 1, text: true, hint: '點一下位置，再輸入文字。' },
    { id: 'note', name: '便利貼', cat: 'note', n: 1, text: true, hint: '點一下位置，再輸入內容（可以多行）。' },
    { id: 'callout', name: '標註框', cat: 'note', n: 2, text: true, hint: '點兩下：要指的位置、文字框位置。' },
    { id: 'pricelabel', name: '價格標籤', cat: 'note', n: 1, hint: '點一下，顯示那個價格。' },
    { id: 'pricenote', name: '價格註記', cat: 'note', n: 2, hint: '點兩下：價位、標籤位置。' },
    { id: 'signpost', name: '路標', cat: 'note', n: 1, text: true, hint: '點一下 K 線，再輸入文字。' },
    { id: 'flag', name: '旗標', cat: 'note', n: 1, hint: '點一下。' },
    { id: 'comment', name: '對話框', cat: 'note', n: 1, text: true, hint: '點一下位置，再輸入文字。' },
    { id: 'emoji', name: '表情・圖示', cat: 'note', n: 1, text: true, hint: '點一下位置，再輸入表情符號（例如 🚀、⚠️）。' }
  ];
  // 同一個工具也放在別的分類（方便找）
  var ALSO = { measure: ['volume'], hline: ['volume'], rect: ['volume'], long: ['volume'], short: ['volume'] };

  var byId = {};
  TOOLS.forEach(function (t) { byId[t.id] = t; });
  var TYPES = TOOLS.map(function (t) { return t.id; });

  var FIB_RET = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  var FIB_EXT = [0, 0.382, 0.618, 1, 1.272, 1.618, 2, 2.618];
  var FIB_CHAN = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
  var FIB_SEQ = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];
  var FIB_TIME = [0, 0.382, 0.5, 0.618, 1, 1.382, 1.618, 2, 2.618, 3];
  var FIB_FAN = [0.25, 0.382, 0.5, 0.618, 0.75, 1];
  var FIB_CIRC = [0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
  var GANN = [[1, 8], [1, 4], [1, 3], [1, 2], [1, 1], [2, 1], [3, 1], [4, 1], [8, 1]];
  var GANN_BOX = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];

  /* ---------- 點 ---------- */
  function pts(d) {
    var out = [];
    if (d.a) out.push(d.a);
    if (d.b) out.push(d.b);
    if (d.c) out.push(d.c);
    if (Array.isArray(d.m)) d.m.forEach(function (q) { if (q) out.push(q); });
    return out;
  }
  function setPts(d, arr) {
    delete d.a; delete d.b; delete d.c; delete d.m;
    if (arr[0]) d.a = arr[0];
    if (arr[1]) d.b = arr[1];
    if (arr[2]) d.c = arr[2];
    if (arr.length > 3) d.m = arr.slice(3);
    return d;
  }
  function need(type) { var t = byId[type]; return t ? t.n : 2; }
  function okPt(q) { return q && isFinite(q.t) && isFinite(q.p); }
  // 資料檢查（給 Store 用）：點的數量要夠
  function valid(d) {
    if (!d || !d.id || !byId[d.type]) return false;
    var P = pts(d);
    if (!P.every(okPt)) return false;
    var n = need(d.type);
    if (n > 0 && P.length < n) return false;
    if (n <= 0 && P.length < 2) return false;
    if (P.length > 2000) return false;
    if (byId[d.type].text && d.type !== 'callout' && (typeof d.text !== 'string' || !d.text.trim())) return false;
    return true;
  }
  function levels(d, def) {
    if (typeof d.lv !== 'string' || !d.lv.trim()) return def;
    var a = d.lv.split(/[,，\s]+/).map(parseFloat).filter(function (x) { return isFinite(x) && Math.abs(x) <= 20; });
    return a.length ? a.slice(0, 24) : def;
  }

  /* ---------- 幾何小工具 ---------- */
  function S(cv, q) { if (!q) return null; var x = cv.x(q.t), y = cv.y(q.p); return x === null || y === null || !isFinite(x) || !isFinite(y) ? null : { x: x, y: y }; }
  function dist(a, b) { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
  // 線段延伸到畫面邊緣（ext：'r' 往 b 的方向、'l' 往 a 的方向、'b' 兩邊）
  function extLine(a, b, ext, W, H) {
    if (!ext || ext === 'n') return [a, b];
    var dx = b.x - a.x, dy = b.y - a.y, BIG = 1e4;
    var far = function (p, sx, sy) {
      if (Math.abs(sx) < 1e-9) return { x: p.x, y: sy > 0 ? H + BIG : -BIG };
      var tx = sx > 0 ? (W - p.x) / sx : (0 - p.x) / sx;
      return { x: p.x + sx * tx, y: p.y + sy * tx };
    };
    var p0 = a, p1 = b;
    if (ext === 'r' || ext === 'b') p1 = far(b, dx, dy);
    if (ext === 'l' || ext === 'b') p0 = far(a, -dx, -dy);
    return [p0, p1];
  }
  function lerp(a, b, t) { return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; }
  function pctTxt(from, to) { var x = from ? (to - from) / from * 100 : 0; return (x >= 0 ? '+' : '') + x.toFixed(2) + '%'; }
  function durTxt(sec) {
    sec = Math.abs(sec);
    if (sec >= 86400) return (sec / 86400).toFixed(sec % 86400 ? 1 : 0) + ' 天';
    if (sec >= 3600) return (sec / 3600).toFixed(sec % 3600 ? 1 : 0) + ' 小時';
    return Math.round(sec / 60) + ' 分';
  }
  function amt(v) {
    var a = Math.abs(v), s = v < 0 ? '-' : '';
    if (a >= 1e9) return s + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return s + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return s + (a / 1e3).toFixed(1) + 'K';
    return s + (a >= 10 ? a.toFixed(0) : a.toFixed(2));
  }
  function circle3(a, b, c) {
    var d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < 1e-6) return null;
    var a2 = a.x * a.x + a.y * a.y, b2 = b.x * b.x + b.y * b.y, c2 = c.x * c.x + c.y * c.y;
    var ux = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
    var uy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
    return { x: ux, y: uy, r: Math.sqrt((a.x - ux) * (a.x - ux) + (a.y - uy) * (a.y - uy)) };
  }
  function bez(p, n) {
    var out = [];
    for (var i = 0; i <= n; i++) {
      var t = i / n, u = 1 - t, x, y;
      if (p.length === 3) { x = u * u * p[0].x + 2 * u * t * p[1].x + t * t * p[2].x; y = u * u * p[0].y + 2 * u * t * p[1].y + t * t * p[2].y; }
      else { x = u * u * u * p[0].x + 3 * u * u * t * p[1].x + 3 * u * t * t * p[2].x + t * t * t * p[3].x; y = u * u * u * p[0].y + 3 * u * u * t * p[1].y + 3 * u * t * t * p[2].y + t * t * t * p[3].y; }
      out.push(x, y);
    }
    return out;
  }
  function ellipsePts(cx, cy, rx, ry, a0, a1, n) {
    var out = [];
    for (var i = 0; i <= n; i++) { var t = a0 + (a1 - a0) * i / n; out.push(cx + rx * Math.cos(t), cy + ry * Math.sin(t)); }
    return out;
  }
  // 一段時間內的成交量分佈
  function profile(cands, rowsN, vaPct) {
    if (!cands || !cands.length) return null;
    var hi = -Infinity, lo = Infinity;
    cands.forEach(function (c) { if (c.high > hi) hi = c.high; if (c.low < lo) lo = c.low; });
    if (!(hi > lo)) return null;
    var n = rowsN || 40, step = (hi - lo) / n, buy = new Float64Array(n), sell = new Float64Array(n);
    cands.forEach(function (c) {
      var v = c.volume || 0;
      if (!(v > 0)) return;
      var bf = c.delta != null && isFinite(c.delta) ? Math.max(0, Math.min(1, (v + c.delta) / (2 * v))) : (c.close >= c.open ? 0.55 : 0.45);
      var i0 = Math.max(0, Math.min(n - 1, Math.floor((c.low - lo) / step))), i1 = Math.max(0, Math.min(n - 1, Math.floor((c.high - lo) / step)));
      var k = i1 - i0 + 1, each = v / k;
      for (var i = i0; i <= i1; i++) { buy[i] += each * bf; sell[i] += each * (1 - bf); }
    });
    var tot = 0, poc = 0, max = 0;
    for (var j = 0; j < n; j++) { var t = buy[j] + sell[j]; tot += t; if (t > max) { max = t; poc = j; } }
    // 價值區：從 POC 往兩邊加，加到總量的 70%
    var lo2 = poc, hi2 = poc, acc = max, goal = tot * (vaPct || 0.7);
    while (acc < goal && (lo2 > 0 || hi2 < n - 1)) {
      var up = hi2 < n - 1 ? buy[hi2 + 1] + sell[hi2 + 1] : -1, dn = lo2 > 0 ? buy[lo2 - 1] + sell[lo2 - 1] : -1;
      if (up >= dn) { hi2++; acc += up; } else { lo2--; acc += dn; }
    }
    return { lo: lo, hi: hi, step: step, n: n, buy: buy, sell: sell, max: max, tot: tot, poc: lo + (poc + 0.5) * step, vah: lo + (hi2 + 1) * step, val: lo + lo2 * step };
  }
  function regression(cands) {
    var n = cands.length;
    if (n < 3) return null;
    var sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (var i = 0; i < n; i++) { var y = cands[i].close; sx += i; sy += y; sxx += i * i; sxy += i * y; }
    var den = n * sxx - sx * sx; if (!den) return null;
    var k = (n * sxy - sx * sy) / den, b = (sy - k * sx) / n, ss = 0;
    for (var j = 0; j < n; j++) { var r = cands[j].close - (b + k * j); ss += r * r; }
    return { k: k, b: b, sd: Math.sqrt(ss / n), n: n };
  }
  function vwapSeries(cands) {
    var pv = 0, v = 0, pv2 = 0, out = [];
    cands.forEach(function (c) {
      var p = (c.high + c.low + c.close) / 3, vol = c.volume || 0;
      pv += p * vol; v += vol; pv2 += p * p * vol;
      var m = v > 0 ? pv / v : p, sd = v > 0 ? Math.sqrt(Math.max(0, pv2 / v - m * m)) : 0;
      out.push({ t: c.time, v: m, sd: sd });
    });
    return out;
  }
  // 三根 K 線的失衡缺口
  function fvgScan(cands, after) {
    var out = [];
    for (var i = 1; i < cands.length - 1 && out.length < 30; i++) {
      var p = cands[i - 1], n = cands[i + 1], z = null;
      if (n.low > p.high) z = { up: true, top: n.low, bot: p.high, t: cands[i].time };
      else if (n.high < p.low) z = { up: false, top: p.low, bot: n.high, t: cands[i].time };
      if (!z) continue;
      z.end = null;
      for (var j = 0; j < after.length; j++) {
        var c = after[j];
        if (c.time <= n.time) continue;
        if ((z.up && c.low <= z.bot) || (!z.up && c.high >= z.top)) { z.end = c.time; break; }
      }
      out.push(z);
    }
    return out;
  }

  /* ---------- 幾何：回傳要畫的東西 ----------
   * 每一項：
   *  l: [x1,y1,x2,y2] 線段（dash：虛線，w：線寬倍數，c：顏色代號 'up'|'dn'|'mut'|'poc'）
   *  pl: [x,y,...] 折線（close：封閉，f：填色透明度）
   *  r: [x,y,x2,y2] 方框（f：填色，s：要不要描邊）
   *  t: 文字 { x, y, s, al, bl, bg, c, size }
   *  bar: K 線 { x, o, h, l, cl, w }
   */
  function geom(d, cv) {
    var tool = byId[d.type];
    if (!tool) return null;
    var P = pts(d), Q = P.map(function (q) { return S(cv, q); });
    var W = cv.W, H = cv.H, out = [], fill = d.fill != null ? d.fill : (tool.fill || 0);
    var L = function (a, b, o) { if (a && b) out.push(Object.assign({ k: 'l', v: [a.x, a.y, b.x, b.y] }, o || {})); };
    var PL = function (arr, o) { if (arr && arr.length >= 4) out.push(Object.assign({ k: 'pl', v: arr }, o || {})); };
    var R = function (x1, y1, x2, y2, o) { out.push(Object.assign({ k: 'r', v: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)] }, o || {})); };
    var T = function (x, y, s, o) { out.push(Object.assign({ k: 't', x: x, y: y, s: s }, o || {})); };
    var a = Q[0], b = Q[1], c = Q[2];
    var A = P[0], B = P[1], C = P[2];
    var ext = tool.ext ? (d.ext || 'n') : null;
    var fmt = cv.fmt;
    var need2 = function () { return a && b; };
    switch (d.type) {
      case 'trend': case 'arrow': case 'infoline': case 'angle': {
        if (!need2()) return null;
        var e = extLine(a, b, ext, W, H); L(e[0], e[1]);
        if (d.type === 'arrow') out.push({ k: 'head', a: a, b: b });
        if (d.type === 'infoline') {
          var bars = cv.bars(A.t, B.t), ang = Math.atan2(-(b.y - a.y), b.x - a.x) * 180 / Math.PI;
          T((a.x + b.x) / 2, Math.min(a.y, b.y) - 8, fmt(B.p - A.p) + '（' + pctTxt(A.p, B.p) + '）' + bars + ' 根　' + ang.toFixed(1) + '°', { al: 'center', bg: 0.75 });
        }
        if (d.type === 'angle') {
          var ang2 = Math.atan2(-(b.y - a.y), b.x - a.x);
          L(a, { x: a.x + 60, y: a.y }, { dash: 1 });
          out.push({ k: 'pl', v: ellipsePts(a.x, a.y, 30, 30, 0, -ang2, 16) });
          T(a.x + 36, a.y + (ang2 > 0 ? -6 : 14), (ang2 * 180 / Math.PI).toFixed(1) + '°', { bg: 0.6 });
        }
        break;
      }
      case 'ray': { if (!need2()) return null; var e2 = extLine(a, b, 'r', W, H); L(e2[0], e2[1]); break; }
      case 'xline': { if (!need2()) return null; var e3 = extLine(a, b, 'b', W, H); L(e3[0], e3[1]); break; }
      case 'hline': { if (!a) { var yy = cv.y(A.p); if (yy === null) return null; a = { x: 0, y: yy }; } L({ x: 0, y: a.y }, { x: W, y: a.y }); T(4, a.y - 3, fmt(A.p), { bl: 1 }); break; }
      case 'hray': { if (!a) return null; L(a, { x: W, y: a.y }); T(a.x + 3, a.y - 3, fmt(A.p), { bl: 1 }); break; }
      case 'vline': { var vx = cv.x(A.t); if (vx === null) return null; L({ x: vx, y: 0 }, { x: vx, y: H }); break; }
      case 'cross': { if (!a) return null; L({ x: 0, y: a.y }, { x: W, y: a.y }); L({ x: a.x, y: 0 }, { x: a.x, y: H }); T(4, a.y - 3, fmt(A.p), { bl: 1 }); break; }
      case 'path': case 'polyline': {
        var arr = []; Q.forEach(function (q) { if (q) arr.push(q.x, q.y); });
        PL(arr, d.type === 'polyline' && fill > 0 ? { close: 1, f: fill } : {});
        if (d.type === 'path' && Q.length >= 2 && Q[Q.length - 2] && Q[Q.length - 1]) out.push({ k: 'head', a: Q[Q.length - 2], b: Q[Q.length - 1] });
        break;
      }
      case 'channel': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        var k = b.x === a.x ? 0 : (b.y - a.y) / (b.x - a.x), off = c.y - (a.y + (c.x - a.x) * k);
        var a2 = { x: a.x, y: a.y + off }, b2 = { x: b.x, y: b.y + off };
        var e4 = extLine(a, b, ext, W, H), e5 = extLine(a2, b2, ext, W, H), mid = extLine(lerp(a, a2, 0.5), lerp(b, b2, 0.5), ext, W, H);
        L(e4[0], e4[1]); L(e5[0], e5[1]); L(mid[0], mid[1], { dash: 1 });
        if (fill > 0) PL([e4[0].x, e4[0].y, e4[1].x, e4[1].y, e5[1].x, e5[1].y, e5[0].x, e5[0].y], { close: 1, f: fill, ns: 1 });
        break;
      }
      case 'regression': {
        if (!need2()) return null;
        var t0 = Math.min(A.t, B.t), t1 = Math.max(A.t, B.t), cs = cv.range(t0, t1), rg = regression(cs);
        if (!rg) { L(a, b, { dash: 1 }); T(a.x, a.y - 6, '這段 K 線太少', { bg: 0.6 }); break; }
        var xs = cv.x(cs[0].time), xe = cv.x(cs[cs.length - 1].time);
        if (xs === null || xe === null) return null;
        var yAt = function (i, off2) { return cv.y(rg.b + rg.k * i + off2); };
        var m0 = { x: xs, y: yAt(0, 0) }, m1 = { x: xe, y: yAt(rg.n - 1, 0) };
        var u0 = { x: xs, y: yAt(0, 2 * rg.sd) }, u1 = { x: xe, y: yAt(rg.n - 1, 2 * rg.sd) };
        var d0 = { x: xs, y: yAt(0, -2 * rg.sd) }, d1 = { x: xe, y: yAt(rg.n - 1, -2 * rg.sd) };
        if ([m0, m1, u0, u1, d0, d1].some(function (q) { return q.y === null; })) return null;
        L(m0, m1, { dash: 1 }); L(u0, u1); L(d0, d1);
        if (fill > 0) PL([u0.x, u0.y, u1.x, u1.y, d1.x, d1.y, d0.x, d0.y], { close: 1, f: fill, ns: 1 });
        T(xe + 4, m1.y, '回歸 ±2σ', { bl: 0, size: 10 });
        break;
      }
      case 'flattop': {
        if (!need2()) return null; L(a, b);
        if (!c) break;
        var yh = c.y; L({ x: a.x, y: yh }, { x: b.x, y: yh });
        if (fill > 0) PL([a.x, a.y, b.x, b.y, b.x, yh, a.x, yh], { close: 1, f: fill, ns: 1 });
        break;
      }
      case 'disjoint': {
        if (!need2()) return null; L(a, b);
        if (!c) break;
        var dd = { x: c.x + (b.x - a.x), y: c.y - (b.y - a.y) };
        L(c, dd);
        if (fill > 0) PL([a.x, a.y, b.x, b.y, dd.x, dd.y, c.x, c.y], { close: 1, f: fill, ns: 1 });
        break;
      }
      case 'pitchfork': case 'schiff': case 'mschiff': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        var m = lerp(b, c, 0.5), piv = a;
        if (d.type === 'schiff') piv = { x: a.x, y: (a.y + b.y) / 2 };
        if (d.type === 'mschiff') piv = lerp(a, b, 0.5);
        var dx = m.x - piv.x, dy = m.y - piv.y;
        if (Math.abs(dx) < 1) { L(a, b); L(b, c); break; }
        var to = function (p) { var tt = dx > 0 ? (W - p.x) / dx : (0 - p.x) / dx; return { x: p.x + dx * tt, y: p.y + dy * tt }; };
        if (piv !== a) L(a, piv, { dash: 1 });
        L(piv, to(m)); L(b, to(b)); L(c, to(c)); L(b, c);
        // 警戒線（一半的位置）
        L(lerp(b, m, 0.5), to(lerp(b, m, 0.5)), { dash: 1, c: 'mut' }); L(lerp(c, m, 0.5), to(lerp(c, m, 0.5)), { dash: 1, c: 'mut' });
        if (fill > 0) { var tb = to(b), tc = to(c); PL([b.x, b.y, tb.x, tb.y, tc.x, tc.y, c.x, c.y], { close: 1, f: fill, ns: 1 }); }
        break;
      }
      case 'gannbox': case 'gannsq': {
        if (!need2()) return null;
        R(a.x, a.y, b.x, b.y, { s: 1, f: fill });
        var lv = d.type === 'gannsq' ? [0.25, 0.5, 0.75] : GANN_BOX.slice(1, -1);
        lv.forEach(function (r) {
          var x = a.x + (b.x - a.x) * r, y = a.y + (b.y - a.y) * r;
          L({ x: x, y: a.y }, { x: x, y: b.y }, { dash: 1, c: 'mut' }); L({ x: a.x, y: y }, { x: b.x, y: y }, { dash: 1, c: 'mut' });
          if (d.type === 'gannbox') { T(x, Math.max(a.y, b.y) + 12, String(r), { al: 'center', size: 9, c: 'mut' }); T(Math.min(a.x, b.x) - 3, y + 3, String(r), { al: 'right', size: 9, c: 'mut' }); }
        });
        L(a, b); L({ x: a.x, y: b.y }, { x: b.x, y: a.y });
        if (d.type === 'gannsq') { L(lerp(a, b, 0.5), { x: b.x, y: a.y }, { c: 'mut' }); L({ x: a.x, y: b.y }, lerp(a, b, 0.5), { c: 'mut' }); }
        break;
      }
      case 'gannfan': {
        if (!need2()) return null;
        var gx = b.x - a.x, gy = b.y - a.y;
        GANN.forEach(function (g) {
          var p = { x: a.x + gx * g[0], y: a.y + gy * g[1] };
          var e6 = extLine(a, p, 'r', W, H); L(e6[0], e6[1], g[0] === 1 && g[1] === 1 ? {} : { c: 'mut' });
          var lp = lerp(a, p, Math.min(1, 1 / Math.max(g[0], g[1])) * 0.9 + 0.1);
          T(lp.x + 3, lp.y, g[0] + '×' + g[1], { size: 9, c: 'mut' });
        });
        break;
      }
      case 'pitchfan': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        L(b, c, { dash: 1 });
        levels(d, [0, 0.382, 0.5, 0.618, 1]).forEach(function (r) {
          var p = lerp(b, c, r), e7 = extLine(a, p, 'r', W, H);
          L(e7[0], e7[1], r === 0.5 ? {} : { c: 'mut' });
          T(p.x + 3, p.y - 3, String(r), { size: 9 });
        });
        break;
      }
      case 'fib': {
        if (!need2()) return null;
        var x0 = Math.min(a.x, b.x), fx = ext === 'r' || ext === 'b' ? W : Math.max(a.x, b.x), prevY = null;
        levels(d, FIB_RET).forEach(function (r, i) {
          var p = B.p + (A.p - B.p) * r, y = cv.y(p);
          if (y === null) return;
          L({ x: x0, y: y }, { x: fx, y: y });
          T(x0 + 3, y - 3, (r * 100).toFixed(1) + '%  ' + fmt(p), { bl: 1 });
          if (fill > 0 && prevY !== null) R(x0, prevY, fx, y, { f: fill * (i % 2 ? 1 : 0.6) });
          prevY = y;
        });
        L(a, b, { dash: 1, c: 'mut' });
        break;
      }
      case 'fibext': {
        if (!need2()) return null;
        L(a, b, { dash: 1 });
        if (!c) break;
        L(b, c, { dash: 1 });
        var mv = B.p - A.p, xs2 = Math.min(c.x, b.x);
        levels(d, FIB_EXT).forEach(function (r) {
          var pp = C.p + mv * r, yy2 = cv.y(pp);
          if (yy2 === null) return;
          L({ x: xs2, y: yy2 }, { x: W, y: yy2 });
          T(xs2 + 3, yy2 - 3, (r * 100).toFixed(1) + '%  ' + fmt(pp), { bl: 1 });
        });
        break;
      }
      case 'fibchannel': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        var k2 = b.x === a.x ? 0 : (b.y - a.y) / (b.x - a.x), off2 = c.y - (a.y + (c.x - a.x) * k2);
        levels(d, FIB_CHAN).forEach(function (r) {
          var p0 = { x: a.x, y: a.y + off2 * r }, p1 = { x: b.x, y: b.y + off2 * r }, e8 = extLine(p0, p1, 'r', W, H);
          L(e8[0], e8[1], r === 0 || r === 1 ? {} : { c: 'mut' });
          T(p0.x - 3, p0.y + 3, String(r), { al: 'right', size: 9 });
        });
        break;
      }
      case 'fibtime': case 'cyclic': {
        var tx0 = A.t, dt = B ? B.t - A.t : 0;
        if (!B || !dt) { var vx2 = cv.x(A.t); if (vx2 !== null) L({ x: vx2, y: 0 }, { x: vx2, y: H }); break; }
        var seq = d.type === 'fibtime' ? FIB_SEQ : null;
        for (var ii = 0; ii < (seq ? seq.length : 80); ii++) {
          var mult = seq ? seq[ii] : ii, xx = cv.x(tx0 + dt * mult);
          if (xx === null) continue;
          if ((dt > 0 && xx > W + 2) || (dt < 0 && xx < -2)) break;
          L({ x: xx, y: 0 }, { x: xx, y: H }, mult === 0 || mult === 1 ? {} : { c: 'mut' });
          if (seq) T(xx + 3, 12, String(mult), { size: 9 });
        }
        break;
      }
      case 'fibtimeext': {
        if (!a || !b) return null;
        if (!c) { L(a, b, { dash: 1 }); break; }
        L(a, b, { dash: 1 }); L(b, c, { dash: 1 });
        var dt2 = B.t - A.t;
        levels(d, FIB_TIME).forEach(function (r) {
          var xx2 = cv.x(C.t + dt2 * r);
          if (xx2 === null) return;
          L({ x: xx2, y: 0 }, { x: xx2, y: H }, r === 0 || r === 1 ? {} : { c: 'mut' });
          T(xx2 + 3, 12, String(r), { size: 9 });
        });
        break;
      }
      case 'fibfan': {
        if (!need2()) return null;
        R(a.x, a.y, b.x, b.y, { s: 1, c: 'mut' });
        levels(d, FIB_FAN).forEach(function (r) {
          var p1 = { x: b.x, y: a.y + (b.y - a.y) * r }, p2 = { x: a.x + (b.x - a.x) * r, y: b.y };
          var e9 = extLine(a, p1, 'r', W, H); L(e9[0], e9[1], r === 1 ? {} : { c: 'mut' });
          if (r !== 1) { var e10 = extLine(a, p2, 'r', W, H); L(e10[0], e10[1], { c: 'mut', dash: 1 }); }
          T(b.x + 3, p1.y, String(r), { size: 9 });
        });
        break;
      }
      case 'fibcircle': {
        if (!need2()) return null;
        var rad = dist(a, b);
        L(a, b, { dash: 1 });
        levels(d, FIB_CIRC).forEach(function (r) { PL(ellipsePts(a.x, a.y, rad * r, rad * r, 0, Math.PI * 2, 64), { c: r === 1 ? null : 'mut' }); T(a.x + rad * r + 2, a.y - 2, String(r), { size: 9 }); });
        break;
      }
      case 'fibspiral': {
        if (!need2()) return null;
        var r0 = dist(a, b), th0 = Math.atan2(b.y - a.y, b.x - a.x), phi = 1.6180339887, sp = [];
        for (var th = -6 * Math.PI; th <= 2.5 * Math.PI; th += 0.08) { var rr = r0 * Math.pow(phi, th / (Math.PI / 2)); if (rr > 4 * Math.max(W, H)) break; sp.push(a.x + rr * Math.cos(th0 + th), a.y + rr * Math.sin(th0 + th)); }
        PL(sp); L(a, b, { dash: 1 });
        break;
      }
      case 'fibarc': {
        if (!need2()) return null;
        var rad2 = dist(a, b), base = Math.atan2(a.y - b.y, a.x - b.x);
        L(a, b, { dash: 1 });
        levels(d, [0.382, 0.5, 0.618, 1]).forEach(function (r) { PL(ellipsePts(b.x, b.y, rad2 * r, rad2 * r, base - Math.PI / 2, base + Math.PI / 2, 40)); });
        break;
      }
      case 'fibwedge': {
        if (!need2()) return null;
        L(a, b);
        if (!c) break;
        L(a, c);
        var r1 = dist(a, b), t1a = Math.atan2(b.y - a.y, b.x - a.x), t1b = Math.atan2(c.y - a.y, c.x - a.x);
        var dA = t1b - t1a; while (dA > Math.PI) dA -= 2 * Math.PI; while (dA < -Math.PI) dA += 2 * Math.PI;
        levels(d, [0.236, 0.382, 0.5, 0.618, 0.786, 1]).forEach(function (r) { PL(ellipsePts(a.x, a.y, r1 * r, r1 * r, t1a, t1a + dA, 30), { c: r === 1 ? null : 'mut' }); });
        break;
      }
      case 'xabcd': case 'cypher': case 'abcd': case 'hs': case 'trianglepat': case 'threedrives':
      case 'ew12345': case 'ewabc': case 'ewabcde': case 'ewwxy': case 'ewwxyxz': {
        var ok = Q.filter(Boolean);
        if (ok.length < 2) return null;
        var parr = []; Q.forEach(function (q) { if (q) parr.push(q.x, q.y); });
        if ((d.type === 'xabcd' || d.type === 'cypher') && fill > 0) {
          if (Q[0] && Q[1] && Q[2]) PL([Q[0].x, Q[0].y, Q[1].x, Q[1].y, Q[2].x, Q[2].y], { close: 1, f: fill, ns: 1 });
          if (Q[2] && Q[3] && Q[4]) PL([Q[2].x, Q[2].y, Q[3].x, Q[3].y, Q[4].x, Q[4].y], { close: 1, f: fill, ns: 1 });
        }
        if (d.type === 'hs' && fill > 0 && Q[2] && Q[3] && Q[4]) PL([Q[2].x, Q[2].y, Q[3].x, Q[3].y, Q[4].x, Q[4].y], { close: 1, f: fill, ns: 1 });
        PL(parr);
        var lbl = tool.labels || [];
        Q.forEach(function (q, i) {
          if (!q || !lbl[i]) return;
          var upper = (Q[i - 1] && Q[i - 1].y > q.y) || (Q[i + 1] && Q[i + 1].y > q.y);
          T(q.x, upper ? q.y - 8 : q.y + 16, lbl[i], { al: 'center', bg: 0.5 });
        });
        var ratio = function (i, j, k, l, at1, at2) {
          if (!P[i] || !P[j] || !P[k] || !P[l] || !Q[at1] || !Q[at2]) return;
          var den = Math.abs(P[j].p - P[i].p); if (!den) return;
          var v = Math.abs(P[l].p - P[k].p) / den;
          L(Q[at1], Q[at2], { dash: 1, c: 'mut' });
          var mp = lerp(Q[at1], Q[at2], 0.5); T(mp.x, mp.y, v.toFixed(3), { al: 'center', size: 10, bg: 0.6 });
        };
        if (d.type === 'xabcd') { ratio(0, 1, 1, 2, 0, 2); ratio(1, 2, 2, 3, 1, 3); ratio(2, 3, 3, 4, 2, 4); ratio(0, 1, 1, 4, 0, 4); }
        if (d.type === 'cypher') { ratio(0, 1, 1, 2, 0, 2); ratio(0, 1, 0, 3, 1, 3); ratio(0, 3, 3, 4, 0, 4); }
        if (d.type === 'abcd') { ratio(0, 1, 1, 2, 0, 2); ratio(1, 2, 2, 3, 1, 3); }
        if (d.type === 'hs' && Q[2] && Q[4]) { var nl = extLine(Q[2], Q[4], 'b', W, H); L(nl[0], nl[1], { dash: 1 }); }
        if (d.type === 'trianglepat') {
          if (Q[0] && Q[2]) { var t1 = extLine(Q[0], Q[2], 'r', W, H); L(t1[0], t1[1], { c: 'mut' }); }
          if (Q[1] && Q[3]) { var t2 = extLine(Q[1], Q[3], 'r', W, H); L(t2[0], t2[1], { c: 'mut' }); }
        }
        if (d.type === 'threedrives') { ratio(1, 2, 2, 3, 1, 3); ratio(3, 4, 4, 5, 3, 5); }
        break;
      }
      case 'timecycles': {
        if (!need2()) return null;
        var dtc = B.t - A.t; if (!dtc) break;
        for (var q2 = 0; q2 < 60; q2++) {
          var xa = cv.x(A.t + dtc * q2), xb = cv.x(A.t + dtc * (q2 + 1));
          if (xa === null || xb === null) continue;
          if ((dtc > 0 && xa > W) || (dtc < 0 && xa < 0)) break;
          var cx = (xa + xb) / 2, rx = Math.abs(xb - xa) / 2;
          PL(ellipsePts(cx, a.y, rx, rx, Math.PI, 2 * Math.PI, 24));
        }
        break;
      }
      case 'sine': {
        if (!need2()) return null;
        var half = b.x - a.x, amp = (a.y - b.y) / 2, cy = (a.y + b.y) / 2, sw = [];
        if (Math.abs(half) < 2) break;
        for (var x2 = 0; x2 <= W; x2 += 3) sw.push(x2, cy + amp * Math.cos(Math.PI * (x2 - a.x) / half));
        PL(sw);
        break;
      }
      case 'long': case 'short': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        var x1 = Math.max(b.x, c.x, a.x + 40), en = a.y;
        R(a.x, en, x1, b.y, { f: 0.22, fc: 'up' }); R(a.x, en, x1, c.y, { f: 0.22, fc: 'dn' });
        L({ x: a.x, y: en }, { x: x1, y: en });
        var risk = Math.abs(A.p - C.p), rew = Math.abs(B.p - A.p);
        T(a.x + 4, b.y + (b.y < en ? 12 : -4), '目標 ' + fmt(B.p) + '（' + pctTxt(A.p, B.p) + '）', { bl: 1 });
        T(a.x + 4, c.y + (c.y < en ? 12 : -4), '停損 ' + fmt(C.p) + '（' + pctTxt(A.p, C.p) + '）', { bl: 1 });
        T(a.x + 4, en - 4, (d.type === 'long' ? '做多 ' : '做空 ') + fmt(A.p) + (risk ? '　報酬風險比 ' + (rew / risk).toFixed(2) : ''), { bl: 1 });
        // 依 K 線判斷先到目標還是先到停損
        var after = cv.range(A.t, Infinity), res = null;
        for (var z = 0; z < after.length; z++) {
          var kz = after[z];
          if (kz.time <= A.t) continue;
          var hitT = d.type === 'long' ? kz.high >= B.p : kz.low <= B.p, hitS = d.type === 'long' ? kz.low <= C.p : kz.high >= C.p;
          if (hitS) { res = '已觸及停損'; break; }
          if (hitT) { res = '已到目標'; break; }
        }
        if (res) T(x1 - 4, en + (b.y < en ? 14 : -6), res, { al: 'right', bg: 0.7, c: res === '已到目標' ? 'up' : 'dn' });
        break;
      }
      case 'forecast': {
        if (!need2()) return null;
        L(a, b, { dash: 1 }); out.push({ k: 'head', a: a, b: b });
        T(b.x + 6, b.y, fmt(B.p) + '　' + pctTxt(A.p, B.p) + '　' + cv.bars(A.t, B.t) + ' 根（' + durTxt(B.t - A.t) + '）', { bg: 0.75, c: B.p >= A.p ? 'up' : 'dn' });
        break;
      }
      case 'measure': case 'daterange': case 'pricerange': {
        if (!need2()) return null;
        var up = B.p >= A.p;
        if (d.type === 'daterange') { R(a.x, 0, b.x, H, { f: fill }); L({ x: a.x, y: (a.y + b.y) / 2 }, { x: b.x, y: (a.y + b.y) / 2 }); out.push({ k: 'head', a: a, b: { x: b.x, y: (a.y + b.y) / 2 } }); }
        else if (d.type === 'pricerange') { R(0, a.y, W, b.y, { f: fill }); L({ x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y }); out.push({ k: 'head', a: { x: (a.x + b.x) / 2, y: a.y }, b: { x: (a.x + b.x) / 2, y: b.y } }); }
        else { R(a.x, a.y, b.x, b.y, { f: fill, s: 1, fc: up ? 'up' : 'dn' }); }
        var vsum = 0; cv.range(Math.min(A.t, B.t), Math.max(A.t, B.t)).forEach(function (cc) { vsum += cc.volume || 0; });
        var txt = d.type === 'daterange' ? cv.bars(A.t, B.t) + ' 根　' + durTxt(B.t - A.t) + '　量 ' + amt(vsum)
          : d.type === 'pricerange' ? fmt(B.p - A.p) + '　' + pctTxt(A.p, B.p)
          : pctTxt(A.p, B.p) + '　' + fmt(B.p - A.p) + '　' + cv.bars(A.t, B.t) + ' 根　量 ' + amt(vsum);
        T((a.x + b.x) / 2, Math.min(a.y, b.y) - 8, txt, { al: 'center', bg: 0.8, c: d.type === 'daterange' ? null : (up ? 'up' : 'dn'), size: 12 });
        break;
      }
      case 'projection': {
        if (!need2()) return null;
        L(a, b); if (!c) break; L(b, c);
        var pr = dist(b, a), pa0 = Math.atan2(a.y - b.y, a.x - b.x), pa1 = Math.atan2(c.y - b.y, c.x - b.x);
        PL(ellipsePts(b.x, b.y, pr, pr, pa0, pa1, 24), { c: 'mut' });
        if (fill > 0) PL([a.x, a.y, b.x, b.y, c.x, c.y], { close: 1, f: fill, ns: 1 });
        var mvp = Math.abs(B.p - A.p); T(c.x + 4, c.y, mvp ? (Math.abs(C.p - B.p) / mvp * 100).toFixed(1) + '%' : '', { bg: 0.6 });
        break;
      }
      case 'barspat': {
        if (!need2()) return null;
        var src = cv.range(Math.min(A.t, B.t), Math.max(A.t, B.t));
        R(a.x, Math.min(a.y, b.y), b.x, Math.max(a.y, b.y), { f: 0.04, s: 1, dash: 1, c: 'mut' });
        if (!c || !src.length) break;
        var dtp = C.t - src[0].time, dp = C.p - src[0].open, bw = Math.max(1, Math.abs((cv.x(src[0].time + cv.tf) || 0) - (cv.x(src[0].time) || 0)) * 0.6);
        src.forEach(function (k3) {
          var xk = cv.x(k3.time + dtp), yo = cv.y(k3.open + dp), yh2 = cv.y(k3.high + dp), yl = cv.y(k3.low + dp), yc = cv.y(k3.close + dp);
          if ([xk, yo, yh2, yl, yc].some(function (v) { return v === null; })) return;
          out.push({ k: 'bar', x: xk, o: yo, h: yh2, l: yl, cl: yc, w: bw, up: k3.close >= k3.open });
        });
        break;
      }
      case 'ghost': {
        var ok2 = Q.filter(Boolean); if (ok2.length < 2) return null;
        var gl = []; ok2.forEach(function (q) { gl.push(q.x, q.y); });
        PL(gl, { dash: 1, c: 'mut', alpha: 0.5 });
        var tfx = Math.max(2, Math.abs((cv.x((cv.lastT || 0) + cv.tf) || 0) - (cv.x(cv.lastT || 0) || 0)));
        for (var g = 0; g < P.length - 1; g++) {
          var pa = Q[g], pb = Q[g + 1]; if (!pa || !pb) continue;
          var nb = Math.max(1, Math.round(Math.abs(pb.x - pa.x) / tfx)), prevC = pa.y;
          for (var s2 = 1; s2 <= nb; s2++) {
            var xg = pa.x + (pb.x - pa.x) * s2 / nb, yc2 = pa.y + (pb.y - pa.y) * s2 / nb, wig = Math.abs(pb.y - pa.y) / nb * 0.4 + 2;
            out.push({ k: 'bar', x: xg, o: prevC, cl: yc2, h: Math.min(prevC, yc2) - wig, l: Math.max(prevC, yc2) + wig, w: tfx * 0.6, up: yc2 <= prevC, ghost: 1 });
            prevC = yc2;
          }
        }
        break;
      }
      case 'frvp': case 'anchoredvp': {
        var ta = A.t, tb2 = d.type === 'anchoredvp' ? Infinity : (B ? B.t : A.t);
        var cs2 = cv.range(Math.min(ta, tb2), Math.max(ta, tb2)), pf = profile(cs2, 48);
        var xl = cv.x(Math.min(ta, tb2)), xr2 = d.type === 'anchoredvp' ? cv.x(cv.lastT) : cv.x(Math.max(ta, tb2));
        if (xl === null || xr2 === null) return null;
        if (!pf) { L({ x: xl, y: 0 }, { x: xl, y: H }, { dash: 1, c: 'mut' }); break; }
        var maxW = Math.max(30, (xr2 - xl) * 0.45);
        for (var ri = 0; ri < pf.n; ri++) {
          var y0 = cv.y(pf.lo + ri * pf.step), y1 = cv.y(pf.lo + (ri + 1) * pf.step);
          if (y0 === null || y1 === null) continue;
          var tot = pf.buy[ri] + pf.sell[ri]; if (!tot) continue;
          var w = maxW * tot / pf.max, wb = w * pf.buy[ri] / tot, inVA = pf.lo + (ri + 0.5) * pf.step >= pf.val && pf.lo + (ri + 0.5) * pf.step <= pf.vah;
          R(xl, y1 + 0.5, xl + wb, y0 - 0.5, { f: inVA ? 0.55 : 0.28, fc: 'up', ns: 1 });
          R(xl + wb, y1 + 0.5, xl + w, y0 - 0.5, { f: inVA ? 0.55 : 0.28, fc: 'dn', ns: 1 });
        }
        var yp = cv.y(pf.poc), yvh = cv.y(pf.vah), yvl = cv.y(pf.val);
        if (yp !== null) { L({ x: xl, y: yp }, { x: xr2, y: yp }, { c: 'poc', w: 1.4 }); T(xr2 + 3, yp + 3, 'POC ' + fmt(pf.poc), { size: 10, c: 'poc' }); }
        if (yvh !== null) { L({ x: xl, y: yvh }, { x: xr2, y: yvh }, { dash: 1, c: 'mut' }); T(xr2 + 3, yvh + 3, 'VAH', { size: 9, c: 'mut' }); }
        if (yvl !== null) { L({ x: xl, y: yvl }, { x: xr2, y: yvl }, { dash: 1, c: 'mut' }); T(xr2 + 3, yvl + 3, 'VAL', { size: 9, c: 'mut' }); }
        var yt = cv.y(pf.hi), yb = cv.y(pf.lo);
        if (yt !== null && yb !== null) R(xl, yt, xr2, yb, { s: 1, dash: 1, c: 'mut' });
        T(xl + 3, (yt === null ? 12 : yt - 4), '量 ' + amt(pf.tot) + '　' + cs2.length + ' 根', { size: 10, bl: 1 });
        break;
      }
      case 'avwap': {
        var vs = vwapSeries(cv.range(A.t, Infinity));
        if (vs.length < 1) return null;
        var mainL = [], up1 = [], dn1 = [];
        vs.forEach(function (q) { var x3 = cv.x(q.t); if (x3 === null) return; var y3 = cv.y(q.v), yu = cv.y(q.v + q.sd), yd = cv.y(q.v - q.sd); if (y3 !== null) mainL.push(x3, y3); if (yu !== null) up1.push(x3, yu); if (yd !== null) dn1.push(x3, yd); });
        PL(mainL, { w: 1.4 }); PL(up1, { dash: 1, c: 'mut' }); PL(dn1, { dash: 1, c: 'mut' });
        if (mainL.length >= 2) T(mainL[mainL.length - 2] + 4, mainL[mainL.length - 1] + 3, 'VWAP ' + fmt(vs[vs.length - 1].v), { size: 10 });
        if (a) out.push({ k: 'dot', x: a.x, y: a.y });
        break;
      }
      case 'statbox': {
        if (!need2()) return null;
        R(a.x, a.y, b.x, b.y, { f: fill, s: 1 });
        var cs3 = cv.range(Math.min(A.t, B.t), Math.max(A.t, B.t)), vv = 0, dl = 0, hasD = false, hh = -Infinity, ll = Infinity;
        cs3.forEach(function (k4) { vv += k4.volume || 0; if (k4.delta != null && isFinite(k4.delta)) { dl += k4.delta; hasD = true; } if (k4.high > hh) hh = k4.high; if (k4.low < ll) ll = k4.low; });
        var bx = Math.min(a.x, b.x) + 4, by = Math.min(a.y, b.y) + 13;
        var lines = [cs3.length + ' 根　量 ' + amt(vv)];
        if (hasD) lines.push('買 ' + amt((vv + dl) / 2) + '　賣 ' + amt((vv - dl) / 2) + '　差 ' + amt(dl));
        if (cs3.length) lines.push('高低 ' + fmt(hh - ll) + '（' + pctTxt(ll, hh).replace('+', '') + '）');
        lines.forEach(function (s3, i3) { T(bx, by + i3 * 14, s3, { size: 11, bg: 0.55, c: i3 === 1 ? (dl >= 0 ? 'up' : 'dn') : null }); });
        break;
      }
      case 'zone': {
        if (!need2()) return null;
        var zt = Math.max(A.p, B.p), zb = Math.min(A.p, B.p), endT = null;
        cv.range(Math.max(A.t, B.t), Infinity).forEach(function (k5) { if (endT === null && k5.time > Math.max(A.t, B.t) && k5.low <= zt && k5.high >= zb) endT = k5.time; });
        var ex2 = endT === null ? W : cv.x(endT);
        if (ex2 === null) ex2 = W;
        R(Math.min(a.x, b.x), a.y, ex2, b.y, { f: fill, s: 1 });
        T(Math.min(a.x, b.x) + 3, Math.min(a.y, b.y) - 3, fmt(zb) + ' – ' + fmt(zt) + (endT === null ? '　還沒被碰到' : '　已被碰到'), { size: 10, bl: 1 });
        break;
      }
      case 'fvg': {
        if (!need2()) return null;
        var t0f = Math.min(A.t, B.t), t1f = Math.max(A.t, B.t), cs4 = cv.range(t0f - cv.tf, t1f + cv.tf), af = cv.range(t0f, Infinity);
        var xa2 = cv.x(t0f), xb2 = cv.x(t1f);
        if (xa2 !== null) L({ x: xa2, y: 0 }, { x: xa2, y: H }, { dash: 1, c: 'mut' });
        if (xb2 !== null) L({ x: xb2, y: 0 }, { x: xb2, y: H }, { dash: 1, c: 'mut' });
        var zs = fvgScan(cs4, af), open = 0;
        zs.forEach(function (z2) {
          var zx = cv.x(z2.t), zex = z2.end === null ? W : cv.x(z2.end), zy1 = cv.y(z2.top), zy2 = cv.y(z2.bot);
          if (zx === null || zy1 === null || zy2 === null) return;
          if (z2.end === null) open++;
          R(zx, zy1, zex === null ? W : zex, zy2, { f: z2.end === null ? 0.22 : 0.1, fc: z2.up ? 'up' : 'dn', ns: 1 });
        });
        if (xa2 !== null) T(xa2 + 3, 14, '失衡缺口 ' + zs.length + ' 個，還沒回補 ' + open + ' 個', { size: 10, bg: 0.6 });
        break;
      }
      case 'brush': case 'highlighter': {
        var bp = []; Q.forEach(function (q) { if (q) bp.push(q.x, q.y); });
        if (bp.length < 4) return null;
        PL(bp, d.type === 'highlighter' ? { w: 6, alpha: 0.35, round: 1 } : { round: 1 });
        break;
      }
      case 'rect': {
        if (!need2()) return null;
        R(a.x, a.y, b.x, b.y, { f: fill, s: 1 });
        if (d.text) T(Math.min(a.x, b.x) + 4, Math.min(a.y, b.y) + 14, d.text, { size: 12 });
        break;
      }
      case 'rotrect': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        var ux = b.x - a.x, uy = b.y - a.y, ul = Math.sqrt(ux * ux + uy * uy) || 1, nx = -uy / ul, ny = ux / ul;
        var hw = (c.x - a.x) * nx + (c.y - a.y) * ny;
        PL([a.x, a.y, b.x, b.y, b.x + nx * hw, b.y + ny * hw, a.x + nx * hw, a.y + ny * hw], { close: 1, f: fill });
        break;
      }
      case 'circle': {
        if (!need2()) return null;
        var cr = dist(a, b); PL(ellipsePts(a.x, a.y, cr, cr, 0, Math.PI * 2, 64), { close: 1, f: fill });
        break;
      }
      case 'ellipse': {
        if (!need2()) return null;
        PL(ellipsePts((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, Math.PI * 2, 64), { close: 1, f: fill });
        break;
      }
      case 'triangle': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        PL([a.x, a.y, b.x, b.y, c.x, c.y], { close: 1, f: fill });
        break;
      }
      case 'arc': {
        if (!need2()) return null;
        if (!c) { L(a, b); break; }
        var ci = circle3(a, c, b);
        if (!ci) { L(a, b); break; }
        var s0 = Math.atan2(a.y - ci.y, a.x - ci.x), s1 = Math.atan2(b.y - ci.y, b.x - ci.x), sm = Math.atan2(c.y - ci.y, c.x - ci.x);
        var norm = function (x) { while (x < 0) x += 2 * Math.PI; while (x >= 2 * Math.PI) x -= 2 * Math.PI; return x; };
        var e1 = norm(s1 - s0), em = norm(sm - s0);
        PL(ellipsePts(ci.x, ci.y, ci.r, ci.r, s0, em <= e1 ? s0 + e1 : s0 - (2 * Math.PI - e1), 48), fill > 0 ? { f: fill, close: 1 } : {});
        break;
      }
      case 'curve': { if (!need2()) return null; if (!c) { L(a, b); break; } PL(bez([a, c, b], 40)); break; }
      case 'dcurve': {
        var ok3 = Q.filter(Boolean); if (ok3.length < 2) return null;
        if (Q.length < 4 || !Q[3]) { var tmp = []; ok3.forEach(function (q) { tmp.push(q.x, q.y); }); PL(tmp, { dash: 1 }); break; }
        PL(bez([Q[0], Q[1], Q[2], Q[3]], 60));
        break;
      }
      case 'arrowmarker': {
        if (!need2()) return null;
        var ax = b.x - a.x, ay = b.y - a.y, al = Math.sqrt(ax * ax + ay * ay) || 1, ex = ax / al, ey = ay / al, px = -ey, py = ex;
        var hl = Math.min(22, al * 0.45), sw2 = 4, hw2 = 11, hb = { x: b.x - ex * hl, y: b.y - ey * hl };
        PL([a.x + px * sw2, a.y + py * sw2, hb.x + px * sw2, hb.y + py * sw2, hb.x + px * hw2, hb.y + py * hw2, b.x, b.y, hb.x - px * hw2, hb.y - py * hw2, hb.x - px * sw2, hb.y - py * sw2, a.x - px * sw2, a.y - py * sw2], { close: 1, f: 0.85 });
        break;
      }
      case 'arrowup': case 'arrowdown': {
        if (!a) return null;
        var sg = d.type === 'arrowup' ? 1 : -1, tip = { x: a.x, y: a.y + sg * 4 };
        PL([tip.x, tip.y, tip.x + 9, tip.y + sg * 12, tip.x + 4, tip.y + sg * 12, tip.x + 4, tip.y + sg * 26, tip.x - 4, tip.y + sg * 26, tip.x - 4, tip.y + sg * 12, tip.x - 9, tip.y + sg * 12], { close: 1, f: 0.9, fc: sg > 0 ? 'up' : 'dn', c: sg > 0 ? 'up' : 'dn' });
        if (d.text) T(a.x, tip.y + sg * 38, d.text, { al: 'center', size: 11 });
        break;
      }
      case 'text': {
        if (!a) return null;
        T(a.x + 1, a.y, String(d.text || ''), { bg: 0.65, size: d.size || 13, box: 1 });
        break;
      }
      case 'note': case 'comment': {
        if (!a) return null;
        var ln = String(d.text || '').split('\n').slice(0, 8);
        out.push({ k: d.type === 'note' ? 'note' : 'bubble', x: a.x, y: a.y, lines: ln, size: d.size || 12 });
        break;
      }
      case 'callout': {
        if (!need2()) return null;
        L(a, b);
        out.push({ k: 'note', x: b.x, y: b.y, lines: String(d.text || '標註').split('\n').slice(0, 6), size: d.size || 12, plain: 1 });
        out.push({ k: 'dot', x: a.x, y: a.y });
        break;
      }
      case 'pricelabel': { if (!a) return null; out.push({ k: 'plabel', x: a.x, y: a.y, s: fmt(A.p) }); break; }
      case 'pricenote': {
        if (!need2()) return null;
        L(a, b); out.push({ k: 'dot', x: a.x, y: a.y });
        T(b.x + 4, b.y + 4, fmt(A.p), { bg: 0.75, box: 1 });
        break;
      }
      case 'signpost': {
        if (!a) return null;
        L(a, { x: a.x, y: a.y - 36 });
        T(a.x, a.y - 40, String(d.text || ''), { al: 'center', bg: 0.8, box: 1, size: 12 });
        out.push({ k: 'dot', x: a.x, y: a.y });
        break;
      }
      case 'flag': {
        if (!a) return null;
        L(a, { x: a.x, y: a.y - 26 }, { w: 1.3 });
        PL([a.x, a.y - 26, a.x + 16, a.y - 21, a.x, a.y - 15], { close: 1, f: 0.9 });
        break;
      }
      case 'emoji': { if (!a) return null; T(a.x, a.y, String(d.text || '⭐'), { al: 'center', size: d.size || 24, emoji: 1 }); break; }
      default: return null;
    }
    return { prims: out, handles: Q };
  }

  /* ---------- 點選判斷 ---------- */
  function distSeg(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    var u = l2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2)) : 0;
    var cx = x1 + u * dx, cy = y1 + u * dy;
    return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
  }
  function inPoly(px, py, v) {
    var ins = false;
    for (var i = 0, j = v.length - 2; i < v.length; j = i, i += 2) {
      var xi = v[i], yi = v[i + 1], xj = v[j], yj = v[j + 1];
      if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi || 1e-9) + xi)) ins = !ins;
    }
    return ins;
  }
  function textW(s, size) {
    var w = 0; s = String(s || '');
    for (var i = 0; i < s.length; i++) w += s.charCodeAt(i) > 255 ? size : size * 0.6;
    return w;
  }
  function hit(g, px, py) {
    if (!g) return Infinity;
    var best = Infinity;
    var near = function (v) { if (v < best) best = v; };
    g.prims.forEach(function (p) {
      if (p.k === 'l') near(distSeg(px, py, p.v[0], p.v[1], p.v[2], p.v[3]));
      else if (p.k === 'pl') {
        for (var i = 0; i + 3 < p.v.length; i += 2) near(distSeg(px, py, p.v[i], p.v[i + 1], p.v[i + 2], p.v[i + 3]));
        if (p.close) { near(distSeg(px, py, p.v[p.v.length - 2], p.v[p.v.length - 1], p.v[0], p.v[1])); if (p.v.length >= 6 && inPoly(px, py, p.v)) near(p.f > 0 ? 4 : 8); }
      } else if (p.k === 'r') {
        var r = p.v;
        if (px >= r[0] && px <= r[2] && py >= r[1] && py <= r[3]) near(p.f > 0 || p.s ? 4 : 10);
        else { near(distSeg(px, py, r[0], r[1], r[2], r[1])); near(distSeg(px, py, r[0], r[3], r[2], r[3])); near(distSeg(px, py, r[0], r[1], r[0], r[3])); near(distSeg(px, py, r[2], r[1], r[2], r[3])); }
      } else if (p.k === 't' && (p.box || p.emoji)) {
        var sz = p.size || 13, w = textW(p.s, sz), x0 = p.al === 'center' ? p.x - w / 2 : p.al === 'right' ? p.x - w : p.x;
        if (px >= x0 - 4 && px <= x0 + w + 4 && py >= p.y - sz - 3 && py <= p.y + 5) near(3);
      } else if (p.k === 'note' || p.k === 'bubble') {
        var s2 = p.size || 12, w2 = 0;
        p.lines.forEach(function (l) { w2 = Math.max(w2, textW(l, s2)); });
        if (px >= p.x - 2 && px <= p.x + w2 + 14 && py >= p.y - 4 && py <= p.y + p.lines.length * (s2 + 4) + 12) near(3);
      } else if (p.k === 'plabel') {
        if (px >= p.x && px <= p.x + textW(p.s, 11) + 16 && py >= p.y - 10 && py <= p.y + 10) near(3);
      } else if (p.k === 'bar') {
        if (Math.abs(px - p.x) <= p.w / 2 + 3 && py >= Math.min(p.h, p.l) && py <= Math.max(p.h, p.l)) near(4);
      } else if (p.k === 'dot') near(Math.max(0, Math.sqrt((px - p.x) * (px - p.x) + (py - p.y) * (py - p.y)) - 4));
    });
    return best;
  }
  // 點到哪個控制點（回傳索引，沒有就 -1）
  function hitHandle(g, px, py, r) {
    if (!g) return -1;
    var bi = -1, bd = r || 14;
    g.handles.forEach(function (q, i) {
      if (!q) return;
      var dd = Math.sqrt((q.x - px) * (q.x - px) + (q.y - py) * (q.y - py));
      if (dd < bd) { bd = dd; bi = i; }
    });
    return bi;
  }

  /* ---------- 畫出來 ---------- */
  function rgba(hex, a) {
    var h = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!h) return 'rgba(232,232,232,' + a + ')';
    var n = parseInt(h[1], 16);
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  // o: { color, temp, sel, cc: { buyRGB, sellRGB, buyTxt, sellTxt } }
  function render(ctx, d, g, o) {
    if (!g) return;
    var color = d.color || o.color || '#e8e8e8', cc = o.cc || { buyRGB: '32,178,108', sellRGB: '239,69,74', buyTxt: '#20b26c', sellTxt: '#ef454a' };
    var lw = Math.max(0.5, Math.min(6, +d.w || 1.5));
    var baseDash = d.dash === 'd' ? [6, 4] : d.dash === 'o' ? [1.5, 3] : [];
    var colOf = function (c) {
      if (c === 'up') return 'rgb(' + cc.buyRGB + ')';
      if (c === 'dn') return 'rgb(' + cc.sellRGB + ')';
      if (c === 'mut') return rgba(color, 0.55);
      if (c === 'poc') return '#ff5a5f';
      return o.temp ? rgba(color, 0.7) : color;
    };
    var fillOf = function (fc, a) {
      if (fc === 'up') return 'rgba(' + cc.buyRGB + ',' + a + ')';
      if (fc === 'dn') return 'rgba(' + cc.sellRGB + ',' + a + ')';
      return rgba(color, a);
    };
    ctx.save();
    ctx.lineJoin = 'round';
    g.prims.forEach(function (p) {
      ctx.setLineDash(p.dash ? [4, 4] : (o.temp ? [5, 3] : baseDash));
      ctx.lineWidth = lw * (p.w || 1);
      ctx.strokeStyle = colOf(p.c);
      ctx.globalAlpha = p.alpha || 1;
      ctx.lineCap = p.round ? 'round' : 'butt';
      if (p.k === 'l') {
        ctx.beginPath(); ctx.moveTo(p.v[0], p.v[1]); ctx.lineTo(p.v[2], p.v[3]); ctx.stroke();
      } else if (p.k === 'pl') {
        ctx.beginPath(); ctx.moveTo(p.v[0], p.v[1]);
        for (var i = 2; i + 1 < p.v.length; i += 2) ctx.lineTo(p.v[i], p.v[i + 1]);
        if (p.close) ctx.closePath();
        if (p.f > 0) { ctx.fillStyle = fillOf(p.fc, p.f); ctx.fill(); }
        if (!p.ns) ctx.stroke();
      } else if (p.k === 'r') {
        var r = p.v;
        if (p.f > 0) { ctx.fillStyle = fillOf(p.fc, p.f); ctx.fillRect(r[0], r[1], r[2] - r[0], r[3] - r[1]); }
        if (p.s) ctx.strokeRect(r[0], r[1], r[2] - r[0], r[3] - r[1]);
      } else if (p.k === 'head') {
        var ang = Math.atan2(p.b.y - p.a.y, p.b.x - p.a.x), L = 8 + lw * 2;
        ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(p.b.x, p.b.y);
        ctx.lineTo(p.b.x - L * Math.cos(ang - 0.45), p.b.y - L * Math.sin(ang - 0.45));
        ctx.lineTo(p.b.x - L * Math.cos(ang + 0.45), p.b.y - L * Math.sin(ang + 0.45));
        ctx.closePath(); ctx.fillStyle = colOf(null); ctx.fill();
      } else if (p.k === 'dot') {
        ctx.setLineDash([]); ctx.fillStyle = colOf(null); ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, Math.PI * 2); ctx.fill();
      } else if (p.k === 'bar') {
        ctx.setLineDash([]);
        var bc = p.up ? 'rgba(' + cc.buyRGB + ',' + (p.ghost ? 0.55 : 0.6) + ')' : 'rgba(' + cc.sellRGB + ',' + (p.ghost ? 0.55 : 0.6) + ')';
        ctx.strokeStyle = bc; ctx.fillStyle = bc; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(p.x, p.h); ctx.lineTo(p.x, p.l); ctx.stroke();
        var top = Math.min(p.o, p.cl), hgt = Math.max(1, Math.abs(p.cl - p.o));
        ctx.fillRect(p.x - p.w / 2, top, p.w, hgt);
      } else if (p.k === 't') {
        var size = p.size || 10;
        ctx.font = (p.emoji ? '' : '') + size + 'px -apple-system, "PingFang TC", sans-serif';
        ctx.textAlign = p.al || 'left'; ctx.textBaseline = 'alphabetic';
        var s = String(p.s);
        if (p.bg) {
          var tw = ctx.measureText(s).width, x0 = p.al === 'center' ? p.x - tw / 2 : p.al === 'right' ? p.x - tw : p.x;
          ctx.fillStyle = 'rgba(0,0,0,' + p.bg + ')'; ctx.fillRect(x0 - 4, p.y - size - 2, tw + 8, size + 6);
          if (p.box) { ctx.setLineDash([]); ctx.lineWidth = 1; ctx.strokeStyle = rgba(color, 0.6); ctx.strokeRect(x0 - 4, p.y - size - 2, tw + 8, size + 6); }
        }
        ctx.fillStyle = p.c === 'up' ? cc.buyTxt : p.c === 'dn' ? cc.sellTxt : p.c === 'mut' ? rgba(color, 0.75) : p.c === 'poc' ? '#ff5a5f' : color;
        ctx.fillText(s, p.x, p.y);
      } else if (p.k === 'note' || p.k === 'bubble') {
        var sz = p.size || 12, lh = sz + 4;
        ctx.font = sz + 'px -apple-system, "PingFang TC", sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        var w = 0; p.lines.forEach(function (l) { w = Math.max(w, ctx.measureText(l).width); });
        var bw = w + 14, bh = p.lines.length * lh + 10;
        ctx.setLineDash([]); ctx.lineWidth = 1;
        if (p.k === 'note') {
          ctx.fillStyle = 'rgba(20,22,28,0.92)'; ctx.fillRect(p.x, p.y, bw, bh);
          if (!p.plain) { ctx.fillStyle = rgba(color, 0.2); ctx.fillRect(p.x, p.y, bw, bh); }
          ctx.strokeStyle = color; ctx.strokeRect(p.x, p.y, bw, bh);
        } else {
          ctx.fillStyle = 'rgba(20,22,28,0.92)'; ctx.strokeStyle = color;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 10, p.y - 8); ctx.lineTo(p.x + 10 + bw, p.y - 8); ctx.lineTo(p.x + 10 + bw, p.y - 8 - bh); ctx.lineTo(p.x + 10, p.y - 8 - bh); ctx.lineTo(p.x + 10, p.y - 14); ctx.closePath(); ctx.fill(); ctx.stroke();
        }
        ctx.fillStyle = color === '#e8e8e8' || p.k === 'bubble' || p.plain ? '#f2f3f5' : color;
        var ox = p.k === 'note' ? p.x + 7 : p.x + 17, oy = p.k === 'note' ? p.y + 6 : p.y - 3 - bh;
        p.lines.forEach(function (l, i2) { ctx.fillText(l, ox, oy + i2 * lh); });
      } else if (p.k === 'plabel') {
        ctx.font = '11px -apple-system, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        var w3 = ctx.measureText(p.s).width + 10;
        ctx.fillStyle = color; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x + 6, p.y - 9); ctx.lineTo(p.x + 6 + w3, p.y - 9); ctx.lineTo(p.x + 6 + w3, p.y + 9); ctx.lineTo(p.x + 6, p.y + 9); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#111'; ctx.fillText(p.s, p.x + 11, p.y);
      }
    });
    ctx.globalAlpha = 1;
    // 選取時顯示控制點
    if (o.sel) {
      ctx.setLineDash([]);
      g.handles.forEach(function (q) {
        if (!q) return;
        ctx.fillStyle = d.locked ? '#888' : '#fff'; ctx.strokeStyle = '#2962ff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(q.x, q.y, d.type === 'brush' || d.type === 'highlighter' ? 0 : 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      });
      if (d.type === 'brush' || d.type === 'highlighter') {
        var hb = g.handles.filter(Boolean);
        if (hb.length) { var x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity; hb.forEach(function (q) { x1 = Math.min(x1, q.x); y1 = Math.min(y1, q.y); x2 = Math.max(x2, q.x); y2 = Math.max(y2, q.y); }); ctx.strokeStyle = '#2962ff'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.strokeRect(x1 - 4, y1 - 4, x2 - x1 + 8, y2 - y1 + 8); }
      }
    }
    ctx.restore();
  }

  // 整條平移：每個點加上時間差、價格差
  function moved(d, dt, dp) {
    var P = pts(d).map(function (q) { return { t: Math.round(q.t + dt), p: +(q.p + dp).toPrecision(10) }; });
    return setPts(JSON.parse(JSON.stringify(d)), P);
  }
  // 畫筆的點太多時，把太近的點去掉
  function thin(arr, minPx, cv) {
    if (arr.length < 3) return arr;
    var out = [arr[0]], last = S(cv, arr[0]);
    for (var i = 1; i < arr.length - 1; i++) { var s = S(cv, arr[i]); if (s && last && dist(s, last) >= minPx) { out.push(arr[i]); last = s; } }
    out.push(arr[arr.length - 1]);
    return out.slice(0, 1500);
  }
  function catsOf(id) { return [byId[id].cat].concat(ALSO[id] || []); }

  var api = {
    CATS: CATS, TOOLS: TOOLS, byId: byId, TYPES: TYPES, catsOf: catsOf,
    pts: pts, setPts: setPts, need: need, valid: valid, levels: levels,
    geom: geom, hit: hit, hitHandle: hitHandle, render: render, moved: moved, thin: thin,
    profile: profile, regression: regression, vwapSeries: vwapSeries, fvgScan: fvgScan, extLine: extLine, circle3: circle3
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Draw = api;
})(typeof window !== 'undefined' ? window : this);
