/* HSK 3.0 vocabulary map — canvas renderer --------------------------------
   The poster is a 75 × 147 grid of cards; each HSK level owns a rectangle of
   that grid, so reading order (level → pinyin → left-to-right, top-to-bottom)
   matches the original PDF exactly.

   Everything is painted on one canvas: only the cards inside the viewport are
   drawn, and detail is dropped as you zoom out (text only when close, plain
   colour blocks when far away). That keeps zooming smooth.
------------------------------------------------------------------------- */
(function () {
  "use strict";

  var D = window.HSK;
  var COLS = D.cols, ROWS = D.rows, CW = D.cellW, CH = D.cellH;
  var W = COLS * CW, H = ROWS * CH;
  var N = COLS * ROWS;

  var GREY = "#e3ded2";
  var BLUE = "#4b8fd0";
  var GOLD = "#c9962b";
  var GREEN = "#3d9860";
  var RED = "#cb4a46";
  var INK = "#2a2620";
  var CJK = '"Microsoft YaHei","PingFang SC","Noto Sans SC","Segoe UI",sans-serif';
  var LATIN = '"Segoe UI",system-ui,-apple-system,sans-serif';

  /* detail thresholds (world scale) */
  var ROUND_MIN = 0.28;   // rounded cards + borders
  var TINT_MAX = 0.50;    // unmarked cards pick up their level colour
  var TEXT_MIN = 0.50;    // hanzi
  var PY_MIN = 0.70;      // pinyin
  var HOVER_MIN = 0.42;

  var CARD_W = CW - 4, CARD_H = CH - 4, CARD_R = 9;

  /* --------------------------------------------------------------- dom */
  var stage = document.getElementById("stage");
  var canvas = document.getElementById("world");
  var ctx = canvas.getContext("2d", { alpha: true, desynchronized: true });
  var mmView = document.getElementById("mm-view");
  var mmWorld = document.getElementById("mm-world");
  var loader = document.getElementById("loader");
  var hint = document.getElementById("hint");
  var progressText = document.getElementById("progress-text");
  var barKnown = document.getElementById("bar-known");
  var barLearning = document.getElementById("bar-learning");
  var barMastered = document.getElementById("bar-mastered");
  var searchInput = document.getElementById("search");
  var searchCount = document.getElementById("search-count");
  var nowDot = document.querySelector("#now .dot");
  var nowText = document.getElementById("now-text");

  var MM_W = 108, MM_H = Math.round((MM_W * H) / W);

  /* ------------------------------------------------------------- model */
  var state = new Uint8Array(N);
  var hz = new Array(N);
  var py = new Array(N);
  var levelOf = new Uint8Array(N);
  var searchText = new Array(N);
  var hitFlag = new Uint8Array(N);
  var hzSize = new Float32Array(N);
  var pySize = new Float32Array(N);
  var hzB = new Uint8Array(N);
  var pyB = new Uint8Array(N);
  var hzFonts = [], pyFonts = [];
  var hzLists = [], pyLists = [];

  var counts = { learning: 0, known: 0, mastered: 0 };
  var levelCounts = {};

  var showPinyin = true;
  var quickMark = false;     /* click marks instead of opening the card */

  /* ------------------------------------------------------------- helpers */
  function strip(s) {
    return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  }
  function fmt(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  function hexToRgb(hex) {
    var v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function mix(hex, base, t) {
    var a = hexToRgb(hex), b = hexToRgb(base);
    return "rgb(" + Math.round(a[0] * t + b[0] * (1 - t)) + "," +
      Math.round(a[1] * t + b[1] * (1 - t)) + "," +
      Math.round(a[2] * t + b[2] * (1 - t)) + ")";
  }
  function rgba(hex, a) {
    var c = hexToRgb(hex);
    return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")";
  }

  /* ------------------------------------------------------------- build */
  function build() {
    var sizeMap = {}, sizeList = [];
    function bucketOf(size) {
      var key = Math.round(size * 4) / 4;
      if (!(key in sizeMap)) {
        sizeMap[key] = sizeList.length;
        sizeList.push(key);
      }
      return sizeMap[key];
    }

    D.levels.forEach(function (lv) {
      levelCounts[lv.n] = { learning: 0, known: 0, mastered: 0, total: 0 };
      lv.tint = mix(lv.color, GREY, 0.34);
      lv.bandFill = rgba(lv.color, 0.16);
      lv.bandEdge = rgba(lv.color, 0.92);
      lv.bandEdgeFar = rgba(lv.color, 0.55);
      for (var r = lv.r0; r <= lv.r1; r++) {
        for (var c = lv.c0; c <= lv.c1; c++) levelOf[r * COLS + c] = lv.n;
      }
    });

    for (var r = 0; r < ROWS; r++) {
      var row = D.grid[r];
      for (var c = 0; c < COLS; c++) {
        var cell = row[c];
        if (!cell) continue;
        var bar = cell.indexOf("|");
        var i = r * COLS + c;
        var h = cell.slice(0, bar);
        var p = cell.slice(bar + 1);

        hz[i] = h;
        py[i] = p;
        searchText[i] = h + " " + strip(p);

        var hs = Math.min(19.5, 58 / h.length);
        var ps = Math.min(10, 56 / (0.52 * Math.max(p.length, 4)));
        hzSize[i] = hs;
        pySize[i] = ps;
        hzB[i] = bucketOf(hs);
        pyB[i] = bucketOf(ps);

        levelCounts[levelOf[i]].total++;
      }
    }

    for (var b = 0; b < sizeList.length; b++) {
      hzFonts.push("500 " + sizeList[b] + "px " + CJK);
      pyFonts.push(sizeList[b] + "px " + LATIN);
    }
    for (b = 0; b < sizeList.length; b++) {
      hzLists.push([]);
      pyLists.push([]);
    }

    /* minimap blocks */
    mmWorld.style.height = MM_H + "px";
    mmWorld.innerHTML = D.levels.map(function (lv) {
      return '<div class="mm-band l' + lv.n + '" style="left:' + (lv.c0 * CW / W * 100) +
        "%;top:" + (lv.r0 * CH / H * 100) + "%;width:" + ((lv.c1 - lv.c0 + 1) * CW / W * 100) +
        "%;height:" + ((lv.r1 - lv.r0 + 1) * CH / H * 100) + '%"></div>';
    }).join("");
  }

  /* ------------------------------------------------------------- state */
  var KEY = "hsk3.map.v1";
  var VIEWKEY = "hsk3.view.v1";
  var saveTimer = 0;

  function applyState(i, s) {
    var prev = state[i];
    if (prev === s) return;
    state[i] = s;
    var lc = levelCounts[levelOf[i]];
    if (prev === 1) { counts.known--; lc.known--; }
    else if (prev === 3) { counts.learning--; lc.learning--; }
    else if (prev === 4) { counts.mastered--; lc.mastered--; }
    if (s === 1) { counts.known++; lc.known++; }
    else if (s === 3) { counts.learning++; lc.learning++; }
    else if (s === 4) { counts.mastered++; lc.mastered++; }
    updateStats();
    scheduleSave();
    requestDraw();
  }

  /* index = current state, value = next: unknown -> learning -> known -> mastered -> unknown */
  var NEXT_MARK = [3, 4, 0, 1, 0];
  function cycle(i) { applyState(i, NEXT_MARK[state[i] || 0]); }

  function updateStats() {
    progressText.textContent = fmt(counts.known + counts.mastered) + " / " + fmt(D.total);
    barLearning.style.width = (counts.learning / D.total) * 100 + "%";
    barKnown.style.width = (counts.known / D.total) * 100 + "%";
    barMastered.style.width = (counts.mastered / D.total) * 100 + "%";

    D.levels.forEach(function (lv) {
      var chip = document.querySelector('.chip[data-lv="' + lv.n + '"]');
      if (!chip) return;
      var lc = levelCounts[lv.n];
      chip.querySelector(".mini i").style.width =
        ((lc.learning + lc.known + lc.mastered) / lc.total) * 100 + "%";
      chip.querySelector(".num").textContent = fmt(lc.known) + "/" + fmt(lc.total);
      chip.title = "Level " + lv.label + " · " + fmt(lc.learning) + " learning · " +
        fmt(lc.known) + " known · " + fmt(lc.mastered) + " mastered · " +
        fmt(lc.total - lc.learning - lc.known - lc.mastered) + " unknown";
    });
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 400);
  }

  function save() {
    var out = {};
    for (var i = 0; i < N; i++) if (state[i]) out[i] = state[i];
    try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* ignore */ }
  }

  function load() {
    var raw;
    try { raw = localStorage.getItem(KEY); } catch (e) { return; }
    if (!raw) return;
    var data;
    try { data = JSON.parse(raw); } catch (e) { return; }
    var migrated = false;
    for (var k in data) {
      var i = +k, s = data[k];
      if (!(i >= 0 && i < N) || !hz[i]) continue;
      if (s === 2) { s = 3; migrated = true; }   /* old red "to review" marks become learning */
      if (!(s === 1 || s === 3 || s === 4)) continue;
      state[i] = s;
      var lc = levelCounts[levelOf[i]];
      if (s === 1) { counts.known++; lc.known++; }
      else if (s === 3) { counts.learning++; lc.learning++; }
      else { counts.mastered++; lc.mastered++; }
    }
    if (migrated) save();
  }

  /* ------------------------------------------------------------- camera */
  var scale = 1, tx = 0, ty = 0;
  var minScale = 0.06, maxScale = 3;
  var dpr = 1;
  var rafId = 0;
  var hover = -1;
  var flash = -1;
  var flashTimer = 0;
  var lastNow = -99;

  function viewport() {
    return { w: stage.clientWidth, h: stage.clientHeight };
  }

  function resize() {
    var v = viewport();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(v.w * dpr));
    canvas.height = Math.max(1, Math.round(v.h * dpr));
    canvas.style.width = v.w + "px";
    canvas.style.height = v.h + "px";
    requestDraw();
  }

  function requestDraw() {
    if (!rafId) rafId = requestAnimationFrame(draw);
  }

  function clampView() {
    var v = viewport();
    var w = W * scale, h = H * scale;
    var mx = 90, my = 90;
    if (w <= v.w) tx = (v.w - w) / 2;
    else tx = Math.min(mx, Math.max(v.w - w - mx, tx));
    if (h <= v.h) ty = (v.h - h) / 2;
    else ty = Math.min(my, Math.max(v.h - h - my, ty));
  }

  function roundRectPath(x, y, w, h, r) {
    if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
    ctx.rect(x, y, w, h);
  }

  function draw() {
    rafId = 0;
    var v = viewport();
    if (!v.w || !v.h) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, v.w, v.h);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * tx, dpr * ty);

    var x0 = -tx / scale, y0 = -ty / scale;
    var x1 = x0 + v.w / scale, y1 = y0 + v.h / scale;

    var c0 = Math.max(0, Math.floor(x0 / CW) - 1);
    var c1 = Math.min(COLS - 1, Math.floor(x1 / CW) + 1);
    var r0 = Math.max(0, Math.floor(y0 / CH) - 1);
    var r1 = Math.min(ROWS - 1, Math.floor(y1 / CH) + 1);
    if (c0 > c1 || r0 > r1) return;

    var far = scale < TINT_MAX;
    var round = scale >= ROUND_MIN;
    var text = scale >= TEXT_MIN;
    var pinyin = showPinyin && scale >= PY_MIN;

    /* ---- level bands (fill only; edges are stroked above the cards) ---- */
    for (var i = 0; i < D.levels.length; i++) {
      var lv = D.levels[i];
      var bx = lv.c0 * CW, by = lv.r0 * CH;
      var bw = (lv.c1 - lv.c0 + 1) * CW, bh = (lv.r1 - lv.r0 + 1) * CH;
      if (bx + bw < x0 || by + bh < y0 || bx > x1 || by > y1) continue;
      ctx.fillStyle = lv.bandFill;
      ctx.beginPath();
      roundRectPath(bx, by, bw, bh, 18);
      ctx.fill();
    }

    /* ---- cards ---- */
    for (i = 0; i < D.levels.length; i++) {
      lv = D.levels[i];
      var ca = Math.max(c0, lv.c0), cb = Math.min(c1, lv.c1);
      var ra = Math.max(r0, lv.r0), rb = Math.min(r1, lv.r1);
      if (ca > cb || ra > rb) continue;

      var lc = levelCounts[lv.n];

      drawPass(ca, cb, ra, rb, 0, far ? lv.tint : GREY, round,
               lc.learning + lc.known + lc.mastered === lc.total);
      if (lc.known) drawPass(ca, cb, ra, rb, 1, GREEN, round, false);
      if (lc.learning) drawPass(ca, cb, ra, rb, 3, BLUE, round, false);
      if (lc.mastered) drawPass(ca, cb, ra, rb, 4, GOLD, round, false, true);
    }

    /* ---- level borders, drawn over the cards so they stay crisp ---- */
    var near = scale >= 0.32;
    var lw = (near ? 2.4 : 1.6) / scale;      /* constant width on screen */
    ctx.lineWidth = lw;
    for (i = 0; i < D.levels.length; i++) {
      lv = D.levels[i];
      bx = lv.c0 * CW;
      by = lv.r0 * CH;
      bw = (lv.c1 - lv.c0 + 1) * CW;
      bh = (lv.r1 - lv.r0 + 1) * CH;
      if (bx + bw < x0 || by + bh < y0 || bx > x1 || by > y1) continue;
      ctx.strokeStyle = near ? lv.bandEdge : lv.bandEdgeFar;
      ctx.beginPath();
      roundRectPath(bx + lw / 2, by + lw / 2, bw - lw, bh - lw, 16);
      ctx.stroke();
    }

    /* ---- text ---- */
    if (text) {
      var b, k, list, idx, row, col, cx, cy;

      for (b = 0; b < hzLists.length; b++) hzLists[b].length = 0;
      if (pinyin) for (b = 0; b < pyLists.length; b++) pyLists[b].length = 0;

      for (row = r0; row <= r1; row++) {
        var off = row * COLS;
        for (col = c0; col <= c1; col++) {
          idx = off + col;
          if (!hz[idx]) continue;
          hzLists[hzB[idx]].push(idx);
          if (pinyin) pyLists[pyB[idx]].push(idx);
        }
      }

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (b = 0; b < hzLists.length; b++) {
        list = hzLists[b];
        if (!list.length) continue;
        ctx.font = hzFonts[b];
        var offset = pinyin ? -5.5 : 0;
        for (k = 0; k < list.length; k++) {
          idx = list[k];
          row = (idx / COLS) | 0;
          col = idx - row * COLS;
          ctx.fillStyle = state[idx] === 4 ? "#3b2c07" : (state[idx] ? "#fff" : INK);
          ctx.fillText(hz[idx], col * CW + CW / 2, row * CH + CH / 2 + offset);
        }
      }

      if (pinyin) {
        for (b = 0; b < pyLists.length; b++) {
          list = pyLists[b];
          if (!list.length) continue;
          ctx.font = pyFonts[b];
          for (k = 0; k < list.length; k++) {
            idx = list[k];
            row = (idx / COLS) | 0;
            col = idx - row * COLS;
            ctx.fillStyle = state[idx] === 4 ? "rgba(59,44,7,.78)" : (state[idx] ? "rgba(255,255,255,.88)" : "rgba(42,38,32,.66)");
            ctx.fillText(py[idx], col * CW + CW / 2, row * CH + CH / 2 + 11.5);
          }
        }
      }
    }

    /* ---- search hits ---- */
    if (hits.length && scale >= 0.22) {
      ctx.beginPath();
      for (row = r0; row <= r1; row++) {
        var o = row * COLS;
        for (col = c0; col <= c1; col++) {
          idx = o + col;
          if (hitFlag[idx]) roundRectPath(col * CW + 3.5, row * CH + 3.5, CARD_W - 3, CARD_H - 3, CARD_R);
        }
      }
      ctx.lineWidth = 2 / scale;
      ctx.strokeStyle = "rgba(28,24,18,.75)";
      ctx.stroke();
    }

    /* ---- flash ---- */
    if (flash >= 0) {
      row = (flash / COLS) | 0;
      col = flash - row * COLS;
      ctx.beginPath();
      roundRectPath(col * CW + 1, row * CH + 1, CARD_W + 2, CARD_H + 2, CARD_R + 1);
      ctx.lineWidth = 3 / scale;
      ctx.strokeStyle = "#1b1710";
      ctx.stroke();
      ctx.beginPath();
      roundRectPath(col * CW, row * CH, CW, CH, CARD_R + 2);
      ctx.lineWidth = 2 / scale;
      ctx.strokeStyle = "rgba(255,255,255,.95)";
      ctx.stroke();
    }

    /* ---- hover ---- */
    if (hover >= 0 && scale >= HOVER_MIN) {
      row = (hover / COLS) | 0;
      col = hover - row * COLS;
      ctx.beginPath();
      roundRectPath(col * CW + 2, row * CH + 2, CARD_W, CARD_H, CARD_R);
      ctx.lineWidth = 1.6 / scale;
      ctx.strokeStyle = "rgba(28,24,18,.55)";
      ctx.stroke();
    }

    updateBreadcrumb();
    updateMinimap(v);
  }

  function drawPass(ca, cb, ra, rb, wanted, color, round, skip, gradient) {
    if (skip) return;

    if (gradient && round) {
      for (var gr = ra; gr <= rb; gr++) {
        var goff = gr * COLS, gy = gr * CH + 2;
        for (var gc = ca; gc <= cb; gc++) {
          var gi = goff + gc;
          if (!hz[gi] || state[gi] !== wanted) continue;
          var g = ctx.createLinearGradient(0, gy, 0, gy + CARD_H);
          g.addColorStop(0, "#f7dd93");
          g.addColorStop(0.55, "#e3bb52");
          g.addColorStop(1, "#c1902a");
          ctx.fillStyle = g;
          ctx.beginPath();
          roundRectPath(gc * CW + 2, gy, CARD_W, CARD_H, CARD_R);
          ctx.fill();
        }
      }
      return;
    }

    ctx.fillStyle = color;
    ctx.beginPath();
    for (var r = ra; r <= rb; r++) {
      var off = r * COLS;
      var y = r * CH + 2;
      for (var c = ca; c <= cb; c++) {
        var i = off + c;
        if (!hz[i] || state[i] !== wanted) continue;
        if (round) roundRectPath(c * CW + 2, y, CARD_W, CARD_H, CARD_R);
        else ctx.rect(c * CW + 2, y, CARD_W, CARD_H);
      }
    }
    ctx.fill();
  }

  function updateBreadcrumb() {
    var v = viewport();
    var col = Math.floor((v.w / 2 - tx) / scale / CW);
    var row = Math.floor((v.h / 2 - ty) / scale / CH);
    var lvNum = (col >= 0 && col < COLS && row >= 0 && row < ROWS) ? levelOf[row * COLS + col] : 0;
    if (v.h / scale > H * 0.55) lvNum = 0;
    if (lvNum === lastNow) return;
    lastNow = lvNum;
    var lvObj = lvNum ? D.levels.filter(function (l) { return l.n === lvNum; })[0] : null;
    if (lvObj) {
      nowDot.style.background = lvObj.color;
      nowText.innerHTML = "Level " + lvObj.label + ' <span class="zh">' + lvObj.zh + "</span>";
    } else {
      nowDot.style.background = "#b9b3a6";
      nowText.textContent = "Whole map";
    }
  }

  function updateMinimap(v) {
    var x0 = -tx / scale, y0 = -ty / scale;
    var vw = v.w / scale, vh = v.h / scale;
    var sx = MM_W / W, sy = MM_H / H;
    var l = Math.max(0, x0 * sx), t = Math.max(0, y0 * sy);
    var r = Math.min(MM_W, (x0 + vw) * sx), b = Math.min(MM_H, (y0 + vh) * sy);
    mmView.style.left = (l + 5) + "px";
    mmView.style.top = (t + 5) + "px";
    mmView.style.width = Math.max(4, r - l) + "px";
    mmView.style.height = Math.max(4, b - t) + "px";
  }

  /* ------------------------------------------------------------- view ops */
  function setView(s, x, y) {
    scale = s;
    tx = x;
    ty = y;
    clampView();
    requestDraw();
    scheduleViewSave();
  }

  function zoomAt(clientX, clientY, factor) {
    var rect = stage.getBoundingClientRect();
    var sx = clientX - rect.left, sy = clientY - rect.top;
    var wx = (sx - tx) / scale, wy = (sy - ty) / scale;
    var next = Math.min(maxScale, Math.max(minScale, scale * factor));
    if (next === scale) return;
    scale = next;
    tx = sx - wx * scale;
    ty = sy - wy * scale;
    clampView();
    requestDraw();
    scheduleViewSave();
  }

  function centerOnWorld(wx, wy, s) {
    if (s) scale = Math.min(maxScale, Math.max(minScale, s));
    var v = viewport();
    tx = v.w / 2 - wx * scale;
    ty = v.h / 2 - wy * scale;
    clampView();
    requestDraw();
    scheduleViewSave();
  }

  function fit() {
    var v = viewport();
    var s = Math.min((v.w - 90) / W, (v.h - 110) / H);
    minScale = Math.min(s * 0.85, 0.09);
    centerOnWorld(W / 2, H / 2, s);
  }

  function cellCenter(i) {
    var r = (i / COLS) | 0, c = i - r * COLS;
    return { x: c * CW + CW / 2, y: r * CH + CH / 2 };
  }

  function zoomToLevel(lv) {
    var v = viewport();
    var bw = (lv.c1 - lv.c0 + 1) * CW, bh = (lv.r1 - lv.r0 + 1) * CH;
    var s = Math.min((v.w - 120) / bw, (v.h - 130) / bh);
    s = Math.min(1.2, Math.max(0.12, s));
    centerOnWorld(lv.c0 * CW + bw / 2, lv.r0 * CH + bh / 2, s);
  }

  var viewSaveTimer = 0;
  function scheduleViewSave() {
    clearTimeout(viewSaveTimer);
    viewSaveTimer = setTimeout(function () {
      try {
        localStorage.setItem(VIEWKEY, JSON.stringify({ s: scale, x: tx, y: ty }));
      } catch (e) { /* ignore */ }
    }, 600);
  }

  /* ------------------------------------------------------------- hit test */
  function cellAt(clientX, clientY) {
    var rect = stage.getBoundingClientRect();
    var wx = (clientX - rect.left - tx) / scale;
    var wy = (clientY - rect.top - ty) / scale;
    if (wx < 0 || wy < 0 || wx >= W || wy >= H) return -1;
    var c = (wx / CW) | 0, r = (wy / CH) | 0;
    var i = r * COLS + c;
    return hz[i] ? i : -1;
  }

  /* ------------------------------------------------------------- gestures */
  var pan = null;
  var pinch = null;
  var pointers = new Map();

  stage.addEventListener("pointerdown", function (e) {
    if (focusOpen) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;   /* right/middle: no pan */
    if (e.target.closest(".hud, .minimap")) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      pan = null;
      var pts = Array.from(pointers.values());
      pinch = {
        d: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        s: scale,
        cx: (pts[0].x + pts[1].x) / 2,
        cy: (pts[0].y + pts[1].y) / 2,
      };
      return;
    }
    if (pointers.size > 2) return;
    pan = { id: e.pointerId, sx: e.clientX, sy: e.clientY, tx: tx, ty: ty, moved: false, time: Date.now() };
    stage.classList.add("dragging");

    /* hold still for half a second: open the card, in either click mode */
    longStart = { x: e.clientX, y: e.clientY, id: e.pointerId };
    longFired = false;
    clearTimeout(longTimer);
    longTimer = setTimeout(function () {
      if (!longStart) return;
      var i = cellAt(longStart.x, longStart.y);
      if (i < 0) return;
      longFired = true;
      if (pan) pan.moved = true;
      stage.classList.remove("dragging");
      openFocus(i);
    }, 520);
  });

  window.addEventListener("pointermove", function (e) {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinch && pointers.size >= 2) {
      var pts = Array.from(pointers.values());
      var d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinch.d > 10) {
        var target = Math.min(maxScale, Math.max(minScale, pinch.s * (d / pinch.d)));
        zoomAt(pinch.cx, pinch.cy, target / scale);
      }
      return;
    }

    if (!pan || e.pointerId !== pan.id) {
      if (scale >= HOVER_MIN) updateHover(e.clientX, e.clientY);
      else if (hover !== -1) { hover = -1; requestDraw(); }
      return;
    }

    var dx = e.clientX - pan.sx, dy = e.clientY - pan.sy;
    if (!pan.moved && Math.hypot(dx, dy) > 4) {
      pan.moved = true;
      cancelLong();
      if (hover !== -1) { hover = -1; }
    }
    if (pan.moved) {
      tx = pan.tx + dx;
      ty = pan.ty + dy;
      clampView();
      requestDraw();
    }
  });

  function endPan(e) {
    cancelLong();
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pan && e.pointerId === pan.id) {
      var tap = !pan.moved && !longFired && Date.now() - pan.time < 500;
      longFired = false;
      stage.classList.remove("dragging");
      pan = null;
      if (tap) {
        var i = cellAt(e.clientX, e.clientY);
        if (i >= 0) {
          if (quickMark) cycle(i);      /* quick-mark mode: click ticks the card */
          else openFocus(i);            /* normal mode: click opens it */
        }
      }
    }
    scheduleViewSave();
  }

  window.addEventListener("pointerup", endPan);
  window.addEventListener("pointercancel", function (e) {
    pointers.delete(e.pointerId);
    if (pan && e.pointerId === pan.id) { pan = null; stage.classList.remove("dragging"); }
    if (pointers.size < 2) pinch = null;
  });

  stage.addEventListener("wheel", function (e) {
    if (focusOpen) return;
    e.preventDefault();
    if (e.shiftKey) {
      tx -= e.deltaY;
      clampView();
      requestDraw();
      scheduleViewSave();
      return;
    }
    var delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
    var factor = Math.exp(-delta * (e.ctrlKey ? 0.008 : 0.0022));
    factor = Math.min(1.6, Math.max(0.6, factor));
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  /* ------------------------------------------------------------- hover ring */
  function updateHover(cx, cy) {
    var i = cellAt(cx, cy);
    if (i === hover) return;
    hover = i;
    stage.classList.toggle("over-card", i >= 0);
    requestDraw();
  }

  stage.addEventListener("pointerleave", function () {
    stage.classList.remove("over-card");
    if (hover !== -1) { hover = -1; requestDraw(); }
  });

  /* ------------------------------------------------------------- focus card */
  var focus = document.getElementById("focus");
  var focusCard = focus.querySelector(".focus-card");
  var focusHz = document.getElementById("focus-hz");
  var focusPy = document.getElementById("focus-py");
  var focusDef = document.getElementById("focus-def");
  var focusLevel = document.getElementById("focus-level");
  var focusLevelText = document.getElementById("focus-level-text");
  var focusPos = document.getElementById("focus-pos");
  var focusIndex = -1;
  var focusOpen = false;

  function refreshFocus() {
    if (focusIndex < 0) return;
    var s = state[focusIndex];
    focusCard.dataset.s = s;
    openCollPanel(false);
    renderFocusColl();

    var btns = focus.querySelectorAll("[data-mark]");
    for (var k = 0; k < btns.length; k++) {
      btns[k].classList.toggle("on", +btns[k].dataset.mark === s);
    }
  }

  function openFocus(i) {
    if (i < 0) return;
    focusIndex = i;
    focusOpen = true;

    var row = (i / COLS) | 0, col = i - row * COLS;
    var lvNum = levelOf[i];
    var lvObj = D.levels.filter(function (l) { return l.n === lvNum; })[0];

    focusLevel.className = "focus-level l" + lvNum;
    focusLevelText.textContent = "Level " + lvObj.label + " · " + lvObj.zh;
    focusHz.textContent = hz[i];
    focusHz.classList.toggle("long", hz[i].length > 3);
    focusPy.textContent = py[i];

    var def = "";
    if (window.HSK_DEFS && window.HSK_DEFS[row]) def = window.HSK_DEFS[row][col] || "";
    focusDef.textContent = def || "No definition available in the source data.";
    focusDef.classList.toggle("empty", !def);

    var pos = 0, total = 0;
    for (var rr = lvObj.r0; rr <= lvObj.r1; rr++) {
      for (var cc = lvObj.c0; cc <= lvObj.c1; cc++) {
        var k = rr * COLS + cc;
        if (!hz[k]) continue;
        total++;
        if (k === i) pos = total;
      }
    }
    focusPos.textContent = "#" + fmt(pos) + " of " + fmt(total) + " in this level";

    refreshFocus();
    focus.hidden = false;
    requestAnimationFrame(function () { focusCard.focus(); });
  }

  function closeFocus() {
    if (!focusOpen) return;
    focusOpen = false;
    focus.hidden = true;
    focusIndex = -1;
  }

  /* press and hold a card (mouse or touch) opens it, whatever the click mode */
  var longTimer = 0, longFired = false, longStart = null;

  function cancelLong() {
    clearTimeout(longTimer);
    longTimer = 0;
    longStart = null;
  }

  focus.addEventListener("click", function (e) {
    if (e.target.closest("[data-close]")) { closeFocus(); return; }
    var btn = e.target.closest("[data-mark]");
    if (btn) {
      applyState(focusIndex, +btn.dataset.mark);
      closeFocus();                    /* mark it, then get out of the way */
    }
  });

  document.addEventListener("keydown", function (e) {
    if (!focusOpen) return;
    if (e.key === "Escape") { closeFocus(); e.preventDefault(); }
    else if (e.key === "1") { applyState(focusIndex, 0); closeFocus(); e.preventDefault(); }
    else if (e.key === "2") { applyState(focusIndex, 3); closeFocus(); e.preventDefault(); }
    else if (e.key === "3") { applyState(focusIndex, 1); closeFocus(); e.preventDefault(); }
    else if (e.key === "4") { applyState(focusIndex, 4); closeFocus(); e.preventDefault(); }
  });

  /* ------------------------------------------------------------- UI wiring */
  var swPinyin = document.getElementById("sw-pinyin");
  swPinyin.addEventListener("change", function () {
    showPinyin = swPinyin.checked;
    requestDraw();
    try { localStorage.setItem("hsk3.pinyin", showPinyin ? "1" : "0"); } catch (e) {}
  });

  var swQuick = document.getElementById("sw-quick");
  swQuick.addEventListener("change", function () {
    quickMark = swQuick.checked;
    stage.classList.toggle("quick-mark", quickMark);
    try { localStorage.setItem("hsk3.quick", quickMark ? "1" : "0"); } catch (e) {}
  });

  document.querySelector(".zoombox").addEventListener("click", function (e) {
    var btn = e.target.closest("[data-zoom]");
    if (!btn) return;
    var rect = stage.getBoundingClientRect();
    var action = btn.dataset.zoom;
    if (action === "fit") fit();
    else zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2,
                action === "in" ? 1.5 : 1 / 1.5);
  });

  var legend = document.getElementById("legend");
  legend.innerHTML = D.levels.map(function (lv) {
    return '<button class="chip l' + lv.n + '" data-lv="' + lv.n + '" title="Level ' + lv.label + '">' +
      '<span class="dot"></span>' + lv.label +
      '<span class="mini"><i></i></span>' +
      '<span class="num">0/' + fmt(lv.count) + "</span></button>";
  }).join("");

  legend.addEventListener("click", function (e) {
    var chip = e.target.closest(".chip");
    if (!chip) return;
    var lv = D.levels.filter(function (l) { return l.n === +chip.dataset.lv; })[0];
    if (lv) zoomToLevel(lv);
  });

  document.getElementById("minimap").addEventListener("click", function (e) {
    var r = mmWorld.getBoundingClientRect();
    var fx = (e.clientX - r.left) / r.width;
    var fy = (e.clientY - r.top) / r.height;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return;
    centerOnWorld(fx * W, fy * H, Math.max(scale, 0.3));
  });

  document.getElementById("reset").addEventListener("click", function () {
    if (!counts.learning && !counts.known && !counts.mastered) return;
    if (!window.confirm("Clear all colour marks? This cannot be undone.")) return;
    state.fill(0);
    counts.learning = 0;
    counts.known = 0;
    counts.mastered = 0;
    Object.keys(levelCounts).forEach(function (k) {
      levelCounts[k].learning = 0;
      levelCounts[k].known = 0;
      levelCounts[k].mastered = 0;
    });
    updateStats();
    requestDraw();
    save();
  });

  /* ------------------------------------------------------------- search */
  var hits = [];
  var hitAt = 0;

  function clearHits() {
    if (!hits.length) return;
    for (var k = 0; k < hits.length; k++) hitFlag[hits[k]] = 0;
    hits = [];
    requestDraw();
  }

  function runSearch(q) {
    clearHits();
    hitAt = 0;
    if (!q) { searchCount.textContent = ""; return; }
    var needle = strip(q);
    var found = [];
    for (var i = 0; i < N; i++) {
      if (!searchText[i]) continue;
      if (searchText[i].indexOf(needle) !== -1) {
        found.push(i);
        if (found.length > 3000) break;
      }
    }
    hits = found;
    for (var k = 0; k < found.length; k++) hitFlag[found[k]] = 1;
    searchCount.textContent = found.length ? fmt(found.length) : "—";
    requestDraw();
    if (found.length) focusMatch(0);
  }

  function focusMatch(k) {
    if (!hits.length) return;
    hitAt = k % hits.length;
    var i = hits[hitAt];
    var p = cellCenter(i);
    centerOnWorld(p.x, p.y, Math.max(scale, 0.85));
    flash = i;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { flash = -1; requestDraw(); }, 2000);
    requestDraw();
  }

  searchInput.addEventListener("input", function () {
    runSearch(searchInput.value.trim().toLowerCase());
  });

  searchInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (!hits.length) runSearch(searchInput.value.trim().toLowerCase());
      else focusMatch(hitAt + 1);
    } else if (e.key === "Escape") {
      searchInput.value = "";
      clearHits();
      searchCount.textContent = "";
      searchInput.blur();
    }
  });

  /* ------------------------------------------------------------- misc */
  window.addEventListener("resize", function () {
    var v = viewport();
    var fs = Math.min((v.w - 90) / W, (v.h - 110) / H);
    minScale = Math.min(fs * 0.85, 0.09);
    if (scale < minScale) scale = minScale;
    clampView();
    resize();
  });

  document.addEventListener("keydown", function (e) {
    if (document.body.dataset.page !== "map") return;
    if (e.target.tagName === "INPUT") return;
    var rect = stage.getBoundingClientRect();
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    if (e.key === "+" || e.key === "=") { zoomAt(cx, cy, 1.4); e.preventDefault(); }
    else if (e.key === "-") { zoomAt(cx, cy, 1 / 1.4); e.preventDefault(); }
    else if (e.key === "0") { fit(); e.preventDefault(); }
    else if (e.key === "ArrowLeft") { tx += 90; clampView(); requestDraw(); }
    else if (e.key === "ArrowRight") { tx -= 90; clampView(); requestDraw(); }
    else if (e.key === "ArrowUp") { ty += 90; clampView(); requestDraw(); }
    else if (e.key === "ArrowDown") { ty -= 90; clampView(); requestDraw(); }
  });

  setTimeout(function () { hint.classList.add("gone"); }, 7000);

  /* ------------------------------------------------------------- deep links */
  function applyHash() {
    var h = location.hash.replace(/^#/, "");
    var m;
    if ((m = /^l=(\d+)$/.exec(h))) {
      var lv = D.levels.filter(function (l) { return l.n === +m[1]; })[0];
      if (lv) { zoomToLevel(lv); return true; }
    }
    if ((m = /^w=(\d+),(\d+)$/.exec(h))) {
      var r = +m[1], c = +m[2];
      if (r < ROWS && c < COLS && hz[r * COLS + c]) {
        var p = cellCenter(r * COLS + c);
        centerOnWorld(p.x, p.y, 1);
        return true;
      }
    }
    return false;
  }
  window.addEventListener("hashchange", applyHash);

  /* ------------------------------------------------------------- pages */
  var rail = document.getElementById("rail");
  var currentPage = "map";

  function setPage(name) {
    if (name === currentPage) return;
    currentPage = name;
    document.body.dataset.page = name;

    var btns = rail.querySelectorAll(".rail-btn");
    for (var b = 0; b < btns.length; b++) {
      btns[b].classList.toggle("is-active", btns[b].dataset.page === name);
    }

    if (name === "radicals") buildRadicals();
    else if (name === "collections") renderCollections();
    else if (name === "quiz") startQuiz();
    else if (name === "map") {
      /* the canvas is 0×0 while hidden, so size it again on the way back */
      requestAnimationFrame(function () { resize(); });
    }
  }

  rail.addEventListener("click", function (e) {
    var btn = e.target.closest(".rail-btn");
    if (btn) setPage(btn.dataset.page);
  });

  /* ------------------------------------------------------------- radicals page */
  var radBuilt = false;
  var radStroke = 0;
  var radGrid = document.getElementById("rad-grid");
  var radFilter = document.getElementById("stroke-filter");
  var RADICALS = window.HSK_RADICALS || [];

  var RADKEY = "hsk3.rad.v1";
  var radState = {};

  function loadRadState() {
    try { radState = JSON.parse(localStorage.getItem(RADKEY) || "{}") || {}; } catch (e) { radState = {}; }
  }
  function saveRadState() {
    try { localStorage.setItem(RADKEY, JSON.stringify(radState)); } catch (e) {}
  }

  function radCard(r) {
    var meta = "<span>" + r.s + " stroke" + (r.s > 1 ? "s" : "") + "</span>";
    return '<article class="rad" data-r="' + r.r + '" data-s="' + (radState[r.r] || 0) + '">' +
      '<div class="rad-char">' + r.r + "</div>" +
      '<div class="rad-py">' + (r.p || "—") + "</div>" +
      '<div class="rad-def">' + (r.m || "") + "</div>" +
      '<div class="rad-meta">' + meta + "</div></article>";
  }

  function renderRadicals() {
    var out = [];
    for (var i = 0; i < RADICALS.length; i++) {
      if (radStroke && RADICALS[i].s !== radStroke) continue;
      out.push(radCard(RADICALS[i]));
    }
    radGrid.innerHTML = out.join("");
  }

  function buildRadicals() {
    if (radBuilt || !RADICALS.length) return;
    radBuilt = true;

    var counts = {};
    RADICALS.forEach(function (r) { counts[r.s] = (counts[r.s] || 0) + 1; });
    var chips = ['<button class="stroke-chip is-on" data-s="0">All <span class="n">' +
      RADICALS.length + "</span></button>"];
    Object.keys(counts).sort(function (a, b) { return a - b; }).forEach(function (s) {
      chips.push('<button class="stroke-chip" data-s="' + s + '">' + s +
        ' <span class="n">' + counts[s] + "</span></button>");
    });
    radFilter.innerHTML = chips.join("");
    renderRadicals();
  }

  radGrid.addEventListener("click", function (e) {
    var card = e.target.closest(".rad");
    if (!card) return;
    var ch = card.dataset.r;
    var s = ((radState[ch] || 0) + 1) % 3;
    if (s) radState[ch] = s; else delete radState[ch];
    card.dataset.s = s;
    saveRadState();
  });

  radFilter.addEventListener("click", function (e) {
    var chip = e.target.closest(".stroke-chip");
    if (!chip) return;
    radStroke = +chip.dataset.s;
    var chips = radFilter.querySelectorAll(".stroke-chip");
    for (var i = 0; i < chips.length; i++) chips[i].classList.toggle("is-on", chips[i] === chip);
    renderRadicals();
  });

  /* ------------------------------------------------------------- collections */
  var CKEY = "hsk3.coll.v1";
  var collections = [];
  var presets = [];

  var focusCollBtn = document.getElementById("focus-coll-btn");
  var focusCollPanel = document.getElementById("focus-coll-panel");
  var collListEl = document.getElementById("coll-list");
  var collNewName = document.getElementById("coll-new-name");
  var collNewAdd = document.getElementById("coll-new-add");
  var collGrid = document.getElementById("coll-grid");
  var collEmptyEl = document.getElementById("coll-empty");
  var collCreateName = document.getElementById("coll-create-name");
  var collCreateBtn = document.getElementById("coll-create-btn");

  function loadCollections() {
    try {
      var raw = localStorage.getItem(CKEY);
      if (!raw) return;
      var data = JSON.parse(raw);
      if (!Array.isArray(data)) return;
      collections = data.filter(function (c) {
        return c && typeof c.id === "string" && typeof c.name === "string" && Array.isArray(c.items);
      }).map(function (c) {
        c.items = c.items.filter(function (i) {
          return typeof i === "number" && i >= 0 && i < N && hz[i];
        });
        return c;
      });
    } catch (e) {}
  }

  function saveCollections() {
    try { localStorage.setItem(CKEY, JSON.stringify(collections)); } catch (e) {}
  }

  function allCollections() {
    return presets.concat(collections);
  }

  function collectionById(id) {
    var all = allCollections();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  /* built-in sets: the most frequent characters that have a single-character card */
  function buildPresets() {
    presets = [];
    if (!window.HSK_PRESETS) return;

    var firstSingle = {};
    for (var i = 0; i < N; i++) {
      if (hz[i] && hz[i].length === 1 && !(hz[i] in firstSingle)) firstSingle[hz[i]] = i;
    }

    window.HSK_PRESETS.forEach(function (p) {
      var items = [];
      for (var k = 0; k < p.chars.length; k++) {
        var idx = firstSingle[p.chars[k]];
        if (idx !== undefined) items.push(idx);
      }
      presets.push({ id: p.id, name: p.name, items: items, preset: true, rank: p.rank });
    });
  }

  function createCollection(name) {
    var clean = String(name || "").trim().slice(0, 40);
    if (!clean) return null;
    var c = {
      id: "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: clean,
      items: []
    };
    collections.push(c);
    saveCollections();
    return c;
  }

  function inCollection(c, idx) { return c.items.indexOf(idx) !== -1; }

  function toggleCollection(c, idx) {
    var at = c.items.indexOf(idx);
    if (at === -1) c.items.push(idx);
    else c.items.splice(at, 1);
    saveCollections();
  }

  function countInCollections(idx) {
    var n = 0;
    for (var i = 0; i < collections.length; i++) if (inCollection(collections[i], idx)) n++;
    return n;
  }

  /* ---------------------------------------------------- add-to-collection panel */
  function renderFocusColl() {
    if (!collListEl) return;

    collListEl.innerHTML = "";
    if (!collections.length) {
      var p = document.createElement("p");
      p.className = "coll-none";
      p.textContent = "No collections yet — name one below.";
      collListEl.appendChild(p);
    } else {
      collections.forEach(function (c) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "coll-row" + (inCollection(c, focusIndex) ? " is-in" : "");
        b.dataset.coll = c.id;
        b.innerHTML = '<span class="tick">\u2713</span><span class="nm"></span><span class="ct"></span>';
        b.querySelector(".nm").textContent = c.name;
        b.querySelector(".ct").textContent = c.items.length;
        collListEl.appendChild(b);
      });
    }

    var n = focusIndex >= 0 ? countInCollections(focusIndex) : 0;
    focusCollBtn.innerHTML = '<span class="plus">+</span>' +
      (n ? "In " + n + " collection" + (n > 1 ? "s" : "") : "Add to collection");
  }

  function openCollPanel(open) {
    focusCollPanel.hidden = !open;
    focusCollBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      renderFocusColl();
      collNewName.value = "";
    }
  }

  focusCollBtn.addEventListener("click", function () {
    openCollPanel(focusCollPanel.hidden);
  });

  collListEl.addEventListener("click", function (e) {
    var row = e.target.closest("[data-coll]");
    if (!row) return;
    var c = collectionById(row.dataset.coll);
    if (!c || focusIndex < 0) return;
    toggleCollection(c, focusIndex);
    renderFocusColl();
    renderCollections();
    buildCollectionFilter();
  });

  function addToNewCollection() {
    var c = createCollection(collNewName.value);
    if (!c) { collNewName.focus(); return; }
    if (focusIndex >= 0) c.items.push(focusIndex);
    saveCollections();
    collNewName.value = "";
    renderFocusColl();
    renderCollections();
    buildCollectionFilter();
  }

  collNewAdd.addEventListener("click", addToNewCollection);
  collNewName.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); addToNewCollection(); }
  });

  /* --------------------------------------------------------------- page */
  function renderCollections() {
    if (!collGrid) return;
    collGrid.innerHTML = "";
    collEmptyEl.hidden = allCollections().length > 0;

    allCollections().forEach(function (c) {
      var card = document.createElement("article");
      card.className = "coll-card";
      card.dataset.coll = c.id;

      if (c.preset) card.classList.add("is-preset");

      var h = document.createElement("h2");
      h.textContent = c.name;
      if (c.preset) {
        var badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = "Built-in";
        h.appendChild(badge);
      }
      card.appendChild(h);

      var meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = c.items.length + (c.items.length === 1 ? " word" : " words") +
        (c.preset ? " · most frequent characters" : "");
      card.appendChild(meta);

      var words = document.createElement("div");
      words.className = "coll-words";
      if (!c.items.length) {
        var e = document.createElement("span");
        e.className = "coll-words-empty";
        e.textContent = "Empty — add words from the map.";
        words.appendChild(e);
      } else {
        c.items.slice(0, 80).forEach(function (idx) {
          var b = document.createElement(c.preset ? "span" : "button");
          if (!c.preset) b.type = "button";
          b.className = "coll-word";
          b.dataset.idx = idx;
          b.dataset.s = state[idx];
          b.title = py[idx] || "";
          b.textContent = hz[idx];
          words.appendChild(b);
        });
        if (c.items.length > 80) {
          var more = document.createElement("span");
          more.className = "coll-words-empty";
          more.textContent = "+" + (c.items.length - 80) + " more";
          words.appendChild(more);
        }
      }
      card.appendChild(words);

      var acts = document.createElement("div");
      acts.className = "coll-actions";
      var actions = [["quiz", "Quiz"]];
      if (!c.preset) actions.push(["rename", "Rename"], ["delete", "Delete"]);
      actions.forEach(function (a) {
        var b = document.createElement("button");
        b.type = "button";
        b.dataset.act = a[0];
        b.textContent = a[1];
        acts.appendChild(b);
      });
      card.appendChild(acts);

      collGrid.appendChild(card);
    });
  }

  function deleteCollection(c) {
    if (c.preset) return;
    if (!confirm('Delete "' + c.name + '"? The words stay on the map.')) return;
    var at = collections.indexOf(c);
    if (at !== -1) collections.splice(at, 1);
    saveCollections();
    if (quizCollection === c.id) { quizCollection = ""; saveQuizPrefs(); }
    renderCollections();
    buildCollectionFilter();
    syncQuizUI();
  }

  function renameCollection(c) {
    if (c.preset) return;
    var name = prompt("Rename collection", c.name);
    if (name === null) return;
    var clean = String(name).trim().slice(0, 40);
    if (!clean) return;
    c.name = clean;
    saveCollections();
    renderCollections();
    buildCollectionFilter();
  }

  collGrid.addEventListener("click", function (e) {
    var card = e.target.closest(".coll-card");
    if (!card) return;
    var c = collectionById(card.dataset.coll);
    if (!c) return;

    var word = e.target.closest(".coll-word");
    if (word) {
      if (c.preset) return;
      var idx = +word.dataset.idx;
      var at = c.items.indexOf(idx);
      if (at !== -1) c.items.splice(at, 1);
      saveCollections();
      renderCollections();
      buildCollectionFilter();
      return;
    }

    var act = e.target.closest("[data-act]");
    if (!act) return;
    var kind = act.dataset.act;
    if (kind === "quiz") {
      quizCollection = c.id;
      saveQuizPrefs();
      syncQuizUI();
      setPage("quiz");
      startQuiz();
    } else if (kind === "rename") {
      renameCollection(c);
    } else if (kind === "delete") {
      deleteCollection(c);
    }
  });

  function createFromPage() {
    var c = createCollection(collCreateName.value);
    if (!c) { collCreateName.focus(); return; }
    collCreateName.value = "";
    renderCollections();
    buildCollectionFilter();
  }

  if (collCreateBtn) collCreateBtn.addEventListener("click", createFromPage);

  document.addEventListener("click", function (e) {
    var go = e.target.closest("[data-goto]");
    if (go) setPage(go.dataset.goto);
  });
  if (collCreateName) collCreateName.addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); createFromPage(); }
  });

  /* ------------------------------------------------------------- quiz page */
  var quizCard = document.getElementById("quiz-card");
  var quizEmpty = document.getElementById("quiz-empty");
  var quizPrompt = document.getElementById("quiz-prompt");
  var quizPromptSub = document.getElementById("quiz-prompt-sub");
  var quizAMain = document.getElementById("quiz-a-main");
  var quizASub = document.getElementById("quiz-a-sub");
  var quizAnswer = document.getElementById("quiz-answer");
  var quizLevel = document.getElementById("quiz-level");
  var quizLevelText = document.getElementById("quiz-level-text");
  var quizCount = document.getElementById("quiz-count");
  var quizTap = document.getElementById("quiz-tap");
  var quizStatusRow = document.getElementById("quiz-status");
  var quizStroke = document.getElementById("quiz-stroke");
  var quizStrokeLinks = document.getElementById("quiz-stroke-links");
  var quizEmptyTitle = document.getElementById("quiz-empty-title");
  var quizEmptyText = document.getElementById("quiz-empty-text");
  var quizEmptyBtn = document.getElementById("quiz-empty-btn");
  var quizModeEl = document.querySelector(".quiz-mode");
  var filterStatusEl = document.getElementById("filter-status");
  var filterLevelEl = document.getElementById("filter-level");
  var filterCollEl = document.getElementById("filter-coll");

  var quiz = { queue: [], pos: 0, revealed: false };
  var quizMode = "recognize";      /* recognize | writing | mixed */
  var quizStatusFilter = "all";    /* all | learning | known */
  var quizLevels = [];             /* empty = every level */
  var quizCollection = "";         /* "" = every word */

  function shuffle(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  function buildLevelFilter() {
    var html = '<span class="filter-label">Level</span>' +
      '<button data-lv="0" class="is-on">All</button>';
    D.levels.forEach(function (lv) {
      html += '<button data-lv="' + lv.n + '">' + lv.label + "</button>";
    });
    filterLevelEl.innerHTML = html;
  }

  function buildCollectionFilter() {
    if (!filterCollEl) return;
    var html = '<span class="filter-label">Collection</span>';
    if (!allCollections().length) {
      html += '<button data-coll="" class="is-on" disabled>None yet</button>';
    } else {
      html += '<button data-coll=""' + (quizCollection ? "" : ' class="is-on"') + '>All</button>';
      allCollections().forEach(function (c) {
        html += '<button data-coll="' + c.id + '"' +
          (quizCollection === c.id ? ' class="is-on"' : "") + '></button>';
      });
    }
    filterCollEl.innerHTML = html;

    /* names may contain anything, so fill them in as text */
    var btns = filterCollEl.querySelectorAll("[data-coll]");
    for (var i = 0; i < btns.length; i++) {
      var id = btns[i].dataset.coll;
      if (!id) continue;
      var c = collectionById(id);
      btns[i].textContent = c ? c.name : "?";
    }
  }

  function activeCollection() {
    return quizCollection ? collectionById(quizCollection) : null;
  }

  function levelLabel() {
    if (!quizLevels.length) return "all levels";
    var names = quizLevels.slice().sort(function (a, b) { return a - b; }).map(function (n) {
      var lv = D.levels.filter(function (l) { return l.n === n; })[0];
      return lv ? lv.label : n;
    });
    return "level" + (names.length > 1 ? "s " : " ") + names.join(", ");
  }

  function syncQuizUI() {
    var i, btns;
    btns = quizModeEl.querySelectorAll("[data-mode]");
    for (i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("is-on", btns[i].dataset.mode === quizMode);
    }
    btns = filterStatusEl.querySelectorAll("[data-status]");
    for (i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("is-on", btns[i].dataset.status === quizStatusFilter);
    }
    btns = filterCollEl.querySelectorAll("[data-coll]");
    for (i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("is-on", btns[i].dataset.coll === quizCollection);
    }
    btns = filterLevelEl.querySelectorAll("[data-lv]");
    for (i = 0; i < btns.length; i++) {
      var lv = +btns[i].dataset.lv;
      btns[i].classList.toggle("is-on", lv === 0 ? !quizLevels.length : quizLevels.indexOf(lv) !== -1);
    }
  }

  function applyQuizPrefs() {
    var m = "recognize", st = "all", levels = [];
    try {
      m = localStorage.getItem("hsk3.quizmode") || "recognize";
      st = localStorage.getItem("hsk3.quizstatus") || "all";
      levels = JSON.parse(localStorage.getItem("hsk3.quizlevels") || "[]");
      quizCollection = localStorage.getItem("hsk3.quizcoll") || "";
    } catch (e) {}
    if (["recognize", "writing", "mixed"].indexOf(m) === -1) m = "recognize";
    if (["all", "learning", "known"].indexOf(st) === -1) st = "all";
    if (!Array.isArray(levels)) levels = [];
    levels = levels.filter(function (n) { return n >= 1 && n <= 7; });
    if (levels.length >= 7) levels = [];
    quizMode = m;
    quizStatusFilter = st;
    quizLevels = levels;
    if (quizCollection && !collectionById(quizCollection)) quizCollection = "";
    buildCollectionFilter();
    syncQuizUI();
  }

  function saveQuizPrefs() {
    try {
      localStorage.setItem("hsk3.quizmode", quizMode);
      localStorage.setItem("hsk3.quizstatus", quizStatusFilter);
      localStorage.setItem("hsk3.quizlevels", JSON.stringify(quizLevels));
      localStorage.setItem("hsk3.quizcoll", quizCollection);
    } catch (e) {}
  }

  function matchesStatus(st) {
    if (quizStatusFilter === "learning") return st === 3;
    if (quizStatusFilter === "known") return st === 1;
    if (activeCollection()) return true;       /* a collection already chose the words */
    return st === 1 || st === 3 || st === 4;   /* every marked card, never unknown */
  }

  function directionFor() {
    if (quizMode === "writing") return "writing";
    if (quizMode === "mixed") return Math.random() < 0.5 ? "writing" : "chars";
    return "chars";
  }

  quizModeEl.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-mode]");
    if (!btn || btn.dataset.mode === quizMode) return;
    quizMode = btn.dataset.mode;
    syncQuizUI();
    saveQuizPrefs();
    startQuiz();
  });

  filterStatusEl.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-status]");
    if (!btn || btn.dataset.status === quizStatusFilter) return;
    quizStatusFilter = btn.dataset.status;
    syncQuizUI();
    saveQuizPrefs();
    startQuiz();
  });

  filterCollEl.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-coll]");
    if (!btn || btn.disabled) return;
    if ((btn.dataset.coll || "") === quizCollection) return;
    quizCollection = btn.dataset.coll || "";
    syncQuizUI();
    saveQuizPrefs();
    startQuiz();
  });

  filterLevelEl.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-lv]");
    if (!btn) return;
    var lv = +btn.dataset.lv;

    if (lv === 0) {
      if (!quizLevels.length) return;
      quizLevels = [];
    } else {
      var at = quizLevels.indexOf(lv);
      if (at === -1) quizLevels.push(lv);
      else quizLevels.splice(at, 1);
      if (quizLevels.length === D.levels.length) quizLevels = [];
    }
    syncQuizUI();
    saveQuizPrefs();
    startQuiz();
  });

  quizEmptyBtn.addEventListener("click", function () { setPage("map"); });

  function emptyState() {
    var label = quizStatusFilter === "learning" ? "learning" :
                quizStatusFilter === "known" ? "known" : "marked";
    var where = quizLevels.length ? " at " + levelLabel() : "";
    quizCard.hidden = true;
    quizEmpty.hidden = false;
    var coll = activeCollection();
    quizEmptyTitle.textContent = "Nothing to quiz on";
    quizEmptyText.innerHTML = coll
      ? "The collection <b></b> has no words that match these filters."
      : "There are no <b>" + label + "</b> words" + where +
        ". Mark some on the map, or widen the filters.";
    if (coll) quizEmptyText.querySelector("b").textContent = coll.name;
    quizEmptyBtn.textContent = "Go to the map";
  }

  function startQuiz() {
    var pool = [];
    var coll = activeCollection();

    if (coll) {
      for (var k = 0; k < coll.items.length; k++) {
        var ci = coll.items[k];
        if (!hz[ci]) continue;
        if (quizLevels.length && quizLevels.indexOf(levelOf[ci]) === -1) continue;
        if (!matchesStatus(state[ci])) continue;
        pool.push({ i: ci, t: directionFor() });
      }
    } else {
      for (var i = 0; i < N; i++) {
        if (!hz[i]) continue;
        if (quizLevels.length && quizLevels.indexOf(levelOf[i]) === -1) continue;
        if (!matchesStatus(state[i])) continue;
        pool.push({ i: i, t: directionFor() });
      }
    }
    shuffle(pool);

    quiz.queue = pool;
    quiz.pos = 0;
    quiz.revealed = false;

    if (!pool.length) { emptyState(); return; }
    quizEmpty.hidden = true;
    quizCard.hidden = false;
    showQuizCard();
  }

  function showQuizCard() {
    var item = quiz.queue[quiz.pos];
    var i = item.i;
    var row = (i / COLS) | 0, col = i - row * COLS;
    var lvNum = levelOf[i];
    var lvObj = D.levels.filter(function (l) { return l.n === lvNum; })[0];
    var def = (window.HSK_DEFS && window.HSK_DEFS[row] && window.HSK_DEFS[row][col]) || "";

    quiz.revealed = false;
    quizAnswer.hidden = true;
    quizPromptSub.hidden = true;
    quizPromptSub.textContent = "";
    quizTap.hidden = false;
    quizStatusRow.hidden = true;
    quizStroke.hidden = true;
    quizStrokeLinks.innerHTML = "";
    quizCount.textContent = (quiz.pos + 1) + " / " + quiz.queue.length;

    quizLevel.className = "quiz-level l" + lvNum;
    quizLevelText.textContent = "Level " + lvObj.label;

    if (item.t === "writing") {
      quizPrompt.className = "quiz-prompt is-pinyin" +
        (py[i].length > 10 ? " long" : "") + (py[i].length > 18 ? " xlong" : "");
      quizPrompt.textContent = py[i] || "—";

      quizPromptSub.hidden = false;
      quizPromptSub.textContent = def || "No definition available.";

      quizAMain.className = "quiz-a-main is-glyph";
      quizAMain.textContent = hz[i];
      quizASub.textContent = "";
      quizASub.hidden = true;
    } else {
      quizPrompt.className = "quiz-prompt" + (hz[i].length > 3 ? " long" : "");
      quizPrompt.textContent = hz[i];

      quizAMain.className = "quiz-a-main";
      quizAMain.textContent = py[i];
      quizASub.textContent = def || "No definition available.";
      quizASub.hidden = false;
      quizASub.classList.toggle("empty", !def);
    }

    /* which status button is the current one */
    var btns = quizStatusRow.querySelectorAll("[data-mark]");
    for (var k = 0; k < btns.length; k++) {
      btns[k].classList.toggle("is-on", +btns[k].dataset.mark === state[i]);
    }
  }

  function revealQuiz() {
    if (!quiz.queue.length || quiz.revealed) return;
    var item = quiz.queue[quiz.pos];
    quiz.revealed = true;
    quizAnswer.hidden = false;
    quizTap.hidden = true;
    quizStatusRow.hidden = false;
    if (item.t === "writing") showStrokeLinks(hz[item.i]);
  }

  function matchesFilters(item) {
    if (!matchesStatus(state[item.i])) return false;
    if (quizLevels.length && quizLevels.indexOf(levelOf[item.i]) === -1) return false;
    return true;
  }

  function nextQuiz() {
    if (!quiz.queue.length) return;
    var tries = 0;
    do {
      quiz.pos++;
      if (quiz.pos >= quiz.queue.length) {
        shuffle(quiz.queue);
        quiz.pos = 0;
      }
      tries++;
    } while (!matchesFilters(quiz.queue[quiz.pos]) && tries <= quiz.queue.length);

    if (tries > quiz.queue.length) { startQuiz(); return; }   /* everything moved on */
    showQuizCard();
  }

  function showStrokeLinks(word) {
    var html = "";
    for (var k = 0; k < word.length; k++) {
      var ch = word[k];
      if (!/[\u3400-\u9fff]/.test(ch)) continue;
      html += '<a class="stroke-link" target="strokeorder" ' +
        'title="Stroke order for ' + ch + '" ' +
        'href="https://www.strokeorder.com/chinese/' + ch + '">' +
        '<span class="q">\u201c</span>' + ch + '<span class="q">\u201d</span></a>';
    }
    quizStrokeLinks.innerHTML = html;
    quizStroke.hidden = !html;
  }

  /* tapping the card reveals, tapping again moves on */
  quizCard.addEventListener("click", function (e) {
    if (e.target.closest("a")) return;          /* stroke links keep their job */
    if (!quiz.queue.length) return;
    if (quiz.revealed) nextQuiz();
    else revealQuiz();
  });

  quizStatusRow.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-mark]");
    if (!btn) return;
    e.stopPropagation();          /* the card itself must not advance */

    var item = quiz.queue[quiz.pos];
    if (!item) return;
    var mark = +btn.dataset.mark;
    applyState(item.i, mark);

    /* stay on this card; just move the highlight */
    var btns = quizStatusRow.querySelectorAll("[data-mark]");
    for (var k = 0; k < btns.length; k++) {
      btns[k].classList.toggle("is-on", +btns[k].dataset.mark === mark);
    }
  });

  document.addEventListener("keydown", function (e) {
    if (currentPage !== "quiz" || e.target.tagName === "INPUT") return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (quizCard.hidden) return;
      if (quiz.revealed) nextQuiz();
      else revealQuiz();
    }
  });

  /* ------------------------------------------------------------- boot */
  function boot() {
    build();
    load();
    loadRadState();
    updateStats();
    resize();

    try {
      buildLevelFilter();
      buildPresets();
      loadCollections();
      renderCollections();
      buildCollectionFilter();
      applyQuizPrefs();
    } catch (e) {}

    try {
      if (localStorage.getItem("hsk3.pinyin") === "0") {
        swPinyin.checked = false;
        showPinyin = false;
      }
      if (localStorage.getItem("hsk3.quick") === "1") {
        swQuick.checked = true;
        quickMark = true;
        stage.classList.add("quick-mark");
      }
    } catch (e) {}

    var savedView = null;
    try { savedView = JSON.parse(localStorage.getItem(VIEWKEY) || "null"); } catch (e) {}

    var v = viewport();
    var fitScale = Math.min((v.w - 90) / W, (v.h - 110) / H);
    minScale = Math.min(fitScale * 0.85, 0.09);

    if (applyHash()) {
      /* view set by the URL */
    } else if (savedView && savedView.s > 0) {
      scale = Math.max(minScale, Math.min(maxScale, savedView.s));
      tx = savedView.x;
      ty = savedView.y;
      clampView();
    } else {
      var lv1 = D.levels[0];
      var bw = (lv1.c1 - lv1.c0 + 1) * CW, bh = (lv1.r1 - lv1.r0 + 1) * CH;
      var s = Math.min((v.w - 140) / bw, (v.h - 160) / bh, 0.95);
      scale = Math.max(minScale, s);
      tx = v.w / 2 - (lv1.c0 * CW + bw / 2) * scale;
      ty = v.h / 2 - (lv1.r0 * CH + bh / 2) * scale;
      clampView();
    }

    requestDraw();
    requestAnimationFrame(function () {
      loader.classList.add("gone");
      setTimeout(function () { loader.style.display = "none"; }, 400);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
