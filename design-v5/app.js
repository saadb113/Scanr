/* ============================================================================
   SCANR — DESIGN V4 · shared behaviour
   Icons, charts, theme, command palette, tabs, clock, toasts, order book.
   No dependencies. Everything is local and works from file:// too.
   ========================================================================== */
(function () {
  "use strict";

  /* ---------------------------------------------------------------- icons */
  const ICONS = {
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.6"/>',
    radar: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6-4"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
    branch: '<circle cx="6" cy="5" r="2.2"/><circle cx="18" cy="7" r="2.2"/><circle cx="18" cy="18" r="2.2"/><path d="M6 7.2v6.3A3.5 3.5 0 009.5 17H15"/><path d="M18 9.2v6.3"/>',
    play: '<path d="M8 5.2v13.6L19 12 8 5.2z"/>',
    candles: '<path d="M6 3.5v17"/><rect x="6" y="7.5" width="0" height="0"/><path d="M6 7h0"/><rect x="4.2" y="8" width="3.6" height="7" rx=".8"/><path d="M16 4.5v15"/><rect x="14.2" y="9" width="3.6" height="6" rx=".8"/>',
    wallet: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 9.5h18"/><path d="M16.5 14.5h2"/>',
    calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.8h17"/><path d="M8 3v4M16 3v4"/>',
    trophy: '<path d="M8 4h8v5.5a4 4 0 01-8 0V4z"/><path d="M8 6H5v1.8A3.2 3.2 0 008.2 11"/><path d="M16 6h3v1.8A3.2 3.2 0 0115.8 11"/><path d="M12 13.5V17"/><path d="M8.8 21h6.4"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M21.5 12h-3M5.5 12h-3M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1M18.7 18.7l-2.1-2.1M7.4 7.4L5.3 5.3"/>',
    shield: '<path d="M12 3l7.5 3v6c0 4.6-3.1 8-7.5 9.5C7.6 20 4.5 16.6 4.5 12V6L12 3z"/><path d="M9 12l2 2 4-4.5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4.2-4.2"/>',
    "zoom-in": '<circle cx="11" cy="11" r="6.5"/><path d="M20.5 20.5l-4.1-4.1"/><path d="M8.5 11h5M11 8.5v5"/>',
    "zoom-out": '<circle cx="11" cy="11" r="6.5"/><path d="M20.5 20.5l-4.1-4.1"/><path d="M8.5 11h5"/>',
    bell: '<path d="M18 8.5a6 6 0 10-12 0c0 6.5-2.5 8-2.5 8h17s-2.5-1.5-2.5-8"/><path d="M10 20.5a2.2 2.2 0 004 0"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    "arrow-up-right": '<path d="M7 17L17 7"/><path d="M8.5 7H17v8.5"/>',
    "arrow-down-right": '<path d="M7 7l10 10"/><path d="M17 8.5V17H8.5"/>',
    "arrow-right": '<path d="M4 12h15"/><path d="M13 6l6 6-6 6"/>',
    "chevron-down": '<path d="M6 9.5l6 6 6-6"/>',
    "chevron-right": '<path d="M9.5 6l6 6-6 6"/>',
    "chevron-left": '<path d="M14.5 6l-6 6 6 6"/>',
    more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
    pause: '<path d="M8.5 5v14M15.5 5v14"/>',
    "skip-back": '<path d="M18.5 5.5v13L8 12l10.5-6.5z"/><path d="M5.5 5.5v13"/>',
    "skip-forward": '<path d="M5.5 5.5v13L16 12 5.5 5.5z"/><path d="M18.5 5.5v13"/>',
    zap: '<path d="M13.5 2.5L4.5 14H10l-1 7.5L18.5 10H13l.5-7.5z"/>',
    sliders: '<path d="M4 8h9M18 8h2M4 16h3M12 16h8"/><circle cx="15.5" cy="8" r="2.2"/><circle cx="9.5" cy="16" r="2.2"/>',
    book: '<path d="M4 5.5A2.5 2.5 0 016.5 3H19v18H6.5A2.5 2.5 0 014 18.5v-13z"/><path d="M4 18.5A2.5 2.5 0 016.5 16H19"/>',
    activity: '<path d="M3 12h4L10 4l4 16 3-8h4"/>',
    check: '<path d="M4.5 12.5l5 5L20 6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M2.5 12h2M19.5 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/>',
    moon: '<path d="M20.5 14.5A8.6 8.6 0 019.5 3.5a8.5 8.5 0 1011 11z"/>',
    command: '<path d="M9 6a3 3 0 10-3 3h12a3 3 0 10-3-3v12a3 3 0 103-3H6a3 3 0 103 3V6z"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14.5V19a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h4.5"/>',
    download: '<path d="M12 4v11"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    cpu: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M9.5 3v3.5M14.5 3v3.5M9.5 17.5V21M14.5 17.5V21M3 9.5h3.5M3 14.5h3.5M17.5 9.5H21M17.5 14.5H21"/>',
    star: '<path d="M12 3.6l2.6 5.4 6 .85-4.35 4.2 1.05 5.95L12 17.2 6.7 20l1.05-5.95L3.4 9.85l6-.85L12 3.6z"/>',
    filter: '<path d="M3.5 5.5h17M6.5 12h11M10 18.5h4"/>',
    columns: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15M15 4.5v15"/>',
    refresh: '<path d="M20 11a8 8 0 10-2.4 6.3"/><path d="M20 4.5V11h-6.5"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 018 0v2.5"/>',
    users: '<circle cx="9" cy="8" r="3.6"/><path d="M2.5 20.5v-1.6A5.4 5.4 0 017.9 13.5h2.2a5.4 5.4 0 015.4 5.4v1.6"/><path d="M16.5 4.6a3.6 3.6 0 010 6.9"/>',
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
    alert: '<path d="M12 3.5L21 20H3l9-16.5z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>',
    coins: '<circle cx="9" cy="9" r="5.5"/><path d="M14.5 8.2A5.5 5.5 0 1115.8 15"/><path d="M9 6.5v5M7.8 8h2.4"/>',
    minimize: '<path d="M5 12h14"/>',
    maximize: '<rect x="4.5" y="4.5" width="15" height="15" rx="2"/>',
    "trending-up": '<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>',
    "trending-down": '<path d="M3 7l6 6 4-4 8 8"/><path d="M14 17h7v-7"/>',
    gauge: '<path d="M4 18a8 8 0 1116 0"/><path d="M12 18l4-5"/><circle cx="12" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
    "panel-left": '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M9.5 4v16"/>',
    cloud: '<path d="M7 18.5a4.2 4.2 0 01-.6-8.4A5.5 5.5 0 0117.2 11a3.8 3.8 0 01-.7 7.5H7z"/>'
  };

  function icon(name, cls) {
    const body = ICONS[name] || ICONS.info;
    return '<svg class="ic ' + (cls || "") + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  }
  window.scanrIcon = icon;

  function mountIcons(root) {
    (root || document).querySelectorAll("[data-icon]").forEach(function (el) {
      el.outerHTML = icon(el.dataset.icon, el.className || "");
    });
  }

  /* --------------------------------------------------------------- helpers */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
  function money(n, digits) {
    const d = digits == null ? 2 : digits;
    return "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function compact(n) {
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return (n / 1e3).toFixed(1) + "K";
    return n.toFixed(0);
  }

  function series(seed, n, drift, vol, start) {
    const rnd = mulberry32(seed);
    let v = start == null ? 100 : start;
    const out = [v];
    for (let i = 1; i < n; i++) {
      const shock = (rnd() + rnd() + rnd() - 1.5) * (vol == null ? 1.6 : vol);
      v = Math.max(1, v * (1 + (drift || 0) / n + shock / 100));
      out.push(v);
    }
    return out;
  }

  function smoothPath(pts) {
    if (!pts.length) return "";
    let d = "M" + pts[0][0].toFixed(2) + " " + pts[0][1].toFixed(2);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const c1x = p1[0] + (p2[0] - p0[0]) / 6 * 0.9;
      const c1y = p1[1] + (p2[1] - p0[1]) / 6 * 0.9;
      const c2x = p2[0] - (p3[0] - p1[0]) / 6 * 0.9;
      const c2y = p2[1] - (p3[1] - p1[1]) / 6 * 0.9;
      d += "C" + c1x.toFixed(2) + " " + c1y.toFixed(2) + "," + c2x.toFixed(2) + " " + c2y.toFixed(2) +
        "," + p2[0].toFixed(2) + " " + p2[1].toFixed(2);
    }
    return d;
  }

  const toneColor = {
    accent: "var(--iris)",
    up: "var(--up)",
    down: "var(--down)",
    info: "var(--info)",
    muted: "var(--muted)",
    warn: "var(--warn)"
  };

  /* ---------------------------------------------------------------- charts */
  let gid = 0;

  function areaChart(el) {
    const seed = +(el.dataset.seed || 7);
    const n = +(el.dataset.n || 72);
    const drift = +(el.dataset.drift != null ? el.dataset.drift : 0.34);
    const vol = +(el.dataset.vol != null ? el.dataset.vol : 1.15);
    const start = +(el.dataset.start || 100);
    const tone = el.dataset.tone || "accent";
    const color = toneColor[tone] || toneColor.accent;
    const grad = el.dataset.grad === "1";
    let data = series(seed, n, drift, vol, start);
    if (el.dataset.end) {
      const f = (+el.dataset.end) / data[data.length - 1];
      data = data.map(function (v) { return v * f; });
    }
    const axis = el.parentElement.querySelector("[data-axis]");

    function draw() {
      const w = el.clientWidth || 600;
      const h = el.clientHeight || 240;
      if (w < 10 || h < 10) return;
      const padT = 8, padB = 10;
      let min = Math.min.apply(null, data), max = Math.max.apply(null, data);
      const span = (max - min) || 1;
      min -= span * 0.08; max += span * 0.06;
      const X = function (i) { return (i / (n - 1)) * w; };
      const Y = function (v) { return padT + (1 - (v - min) / (max - min)) * (h - padT - padB); };
      const pts = data.map(function (v, i) { return [X(i), Y(v)]; });
      const line = smoothPath(pts);
      const area = line + "L" + w + " " + h + "L0 " + h + "Z";
      const id = "ag" + (++gid);
      const grid = [0.25, 0.5, 0.75].map(function (f) {
        const y = padT + f * (h - padT - padB);
        return '<line class="grid-line" x1="0" y1="' + y + '" x2="' + w + '" y2="' + y + '"/>';
      }).join("");
      const last = pts[pts.length - 1];

      const fillTop = grad ? "var(--iris)" : color;
      const stroke = grad ? "url(#" + id + '-s)' : color;
      el.innerHTML =
        '<svg viewBox="0 0 ' + w + " " + h + '" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">' +
        "<defs>" +
        '<linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="' + fillTop + '" stop-opacity="' + (grad ? ".34" : ".22") + '"/>' +
        '<stop offset="62%" stop-color="' + fillTop + '" stop-opacity=".06"/>' +
        '<stop offset="100%" stop-color="' + fillTop + '" stop-opacity="0"/>' +
        "</linearGradient>" +
        '<linearGradient id="' + id + '-s" x1="0" y1="0" x2="1" y2="0">' +
        '<stop offset="0%" stop-color="var(--iris)"/>' +
        '<stop offset="55%" stop-color="var(--info)"/>' +
        '<stop offset="100%" stop-color="var(--cyan)"/>' +
        "</linearGradient>" +
        "</defs>" +
        grid +
        '<path d="' + area + '" fill="url(#' + id + ')"/>' +
        (grad ? '<path d="' + line + '" fill="none" stroke="' + stroke + '" stroke-width="7" opacity=".16" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>' : "") +
        '<path d="' + line + '" fill="none" stroke="' + stroke + '" stroke-width="2.1" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>' +
        '<line id="' + id + '-cross" x1="0" y1="0" x2="0" y2="' + h + '" stroke="' + (grad ? "var(--cyan)" : color) + '" stroke-opacity=".3" vector-effect="non-scaling-stroke" style="display:none"/>' +
        '<circle id="' + id + '-dot" cx="' + last[0] + '" cy="' + last[1] + '" r="3.2" fill="' + (grad ? "var(--cyan)" : color) + '" stroke="var(--bg)" stroke-width="2"/>' +
        "</svg>" +
        '<div class="chart-tip" id="' + id + '-tip">' + money(last[1] * 0 + data[data.length - 1], 0) + "</div>";
      el._chart = { data: data, X: X, Y: Y, w: w, h: h, id: id, color: color, min: min, max: max, axis: axis };

      if (axis) {
        const labels = axis.querySelectorAll("span");
        if (labels.length === 3) {
          labels[0].textContent = axis.dataset.format === "compact" ? compact(max) : money(max, 0);
          labels[1].textContent = axis.dataset.format === "compact" ? compact((max + min) / 2) : money((max + min) / 2, 0);
          labels[2].textContent = axis.dataset.format === "compact" ? compact(min) : money(min, 0);
        }
      }
    }
    draw();
    if (window.ResizeObserver) new ResizeObserver(draw).observe(el);

    el.addEventListener("mousemove", function (e) {
      const c = el._chart;
      if (!c) return;
      const rect = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(c.w, e.clientX - rect.left));
      const i = Math.round((x / c.w) * (c.data.length - 1));
      const cross = el.querySelector("#" + c.id + "-cross");
      const dot = el.querySelector("#" + c.id + "-dot");
      const tip = el.querySelector("#" + c.id + "-tip");
      if (!cross || !dot || !tip) return;
      cross.style.display = "";
      cross.setAttribute("x1", c.X(i)); cross.setAttribute("x2", c.X(i));
      dot.setAttribute("cx", c.X(i)); dot.setAttribute("cy", c.Y(c.data[i]));
      tip.textContent = money(c.data[i], 0);
      tip.style.left = c.X(i) + "px";
      tip.style.top = c.Y(c.data[i]) + "px";
    });
    el.addEventListener("mouseleave", function () {
      const c = el._chart;
      if (!c) return;
      const cross = el.querySelector("#" + c.id + "-cross");
      const dot = el.querySelector("#" + c.id + "-dot");
      if (cross) cross.style.display = "none";
      if (dot) {
        dot.setAttribute("cx", c.X(c.data.length - 1));
        dot.setAttribute("cy", c.Y(c.data[c.data.length - 1]));
      }
    });
  }

  function sparkline(el) {
    const raw = (el.dataset.spark || "").split(",").map(Number);
    const data = raw.length > 1 ? raw : series(+(el.dataset.seed || 3), +(el.dataset.n || 24), +(el.dataset.drift || 0.2), 2.2, 100);
    const tone = el.dataset.tone || "accent";
    const color = toneColor[tone] || toneColor.accent;
    const w = 100, h = 30;
    const min = Math.min.apply(null, data), max = Math.max.apply(null, data);
    const span = (max - min) || 1;
    const pts = data.map(function (v, i) {
      return [(i / (data.length - 1)) * w, 3 + (1 - (v - min) / span) * (h - 6)];
    });
    el.innerHTML = '<svg viewBox="0 0 ' + w + " " + h + '" preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true">' +
      '<path d="' + smoothPath(pts) + '" fill="none" stroke="' + color + '" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linecap="round"/>' +
      "</svg>";
  }

  function donut(el) {
    const values = (el.dataset.donut || "42,25,20,8,5").split(",").map(Number);
    const colors = (el.dataset.colors || "var(--iris),var(--cyan),var(--mint),var(--warn),#4B4F66").split(",");
    const total = values.reduce(function (a, b) { return a + b; }, 0);
    const r = 62, c = 2 * Math.PI * r;
    let offset = 0;
    const rings = values.map(function (v, i) {
      const len = (v / total) * c - 3;
      const seg = '<circle cx="84" cy="84" r="' + r + '" fill="none" stroke="' + colors[i % colors.length] +
        '" stroke-width="13" stroke-linecap="round" stroke-dasharray="' + Math.max(0, len) + " " + c +
        '" stroke-dashoffset="' + (-offset) + '"/>';
      offset += (v / total) * c;
      return seg;
    }).join("");
    el.innerHTML = '<svg viewBox="0 0 168 168" width="168" height="168" aria-hidden="true">' + rings + "</svg>";
  }

  function candles(el) {
    const seed = +(el.dataset.seed || 9);
    const n = +(el.dataset.n || 80);
    const start = +(el.dataset.start || 94000);
    const vol = +(el.dataset.vol || 0.55);
    const levels = (el.dataset.levels || "").split(",").filter(Boolean).map(function (s) {
      const p = s.split(":"); return { k: p[0], v: +p[1] };
    });
    const rnd = mulberry32(seed);
    let price = start;
    const bars = [];
    for (let i = 0; i < n; i++) {
      const o = price;
      const move = (rnd() + rnd() + rnd() - 1.5) * vol;
      const c = Math.max(1, o * (1 + move / 100));
      const hi = Math.max(o, c) * (1 + rnd() * vol / 260);
      const lo = Math.min(o, c) * (1 - rnd() * vol / 260);
      const v = 0.25 + rnd();
      bars.push({ o: o, c: c, h: hi, l: lo, v: v });
      price = c;
    }
    const ema = [];
    let e = bars[0].c;
    bars.forEach(function (b, i) {
      e = i === 0 ? b.c : e + (b.c - e) * 0.12;
      ema.push(e);
    });

    function draw() {
      const w = el.clientWidth || 700;
      const h = el.clientHeight || 380;
      if (w < 20 || h < 20) return;
      const chartH = h * 0.78, volH = h * 0.16, gap = 4;
      let min = Infinity, max = -Infinity;
      bars.forEach(function (b) { min = Math.min(min, b.l); max = Math.max(max, b.h); });
      levels.forEach(function (l) { min = Math.min(min, l.v); max = Math.max(max, l.v); });
      const pad = (max - min) * 0.06 || 1;
      min -= pad; max += pad;
      const bw = w / n;
      const Y = function (v) { return 6 + (1 - (v - min) / (max - min)) * (chartH - 12); };
      const bodyW = Math.max(1.5, Math.min(8, bw * 0.58));

      const grid = [0.2, 0.4, 0.6, 0.8].map(function (f) {
        const y = 6 + f * (chartH - 12);
        return '<line class="grid-line" x1="0" y1="' + y + '" x2="' + w + '" y2="' + y + '"/>';
      }).join("");

      const bodies = bars.map(function (b, i) {
        const x = i * bw + bw / 2;
        const up = b.c >= b.o;
        const col = up ? "var(--up)" : "var(--down)";
        const yO = Y(b.o), yC = Y(b.c);
        const top = Math.min(yO, yC), bh = Math.max(1, Math.abs(yC - yO));
        const vh = b.v * volH;
        return '<line x1="' + x + '" y1="' + Y(b.h) + '" x2="' + x + '" y2="' + Y(b.l) + '" stroke="' + col + '" stroke-width="1" opacity=".75"/>' +
          '<rect x="' + (x - bodyW / 2) + '" y="' + top + '" width="' + bodyW + '" height="' + bh + '" rx="0.8" fill="' + col + '" opacity="' + (up ? ".9" : ".85") + '"/>' +
          '<rect x="' + (x - bodyW / 2) + '" y="' + (h - 3 - vh) + '" width="' + bodyW + '" height="' + vh + '" rx="0.6" fill="' + col + '" opacity=".18"/>';
      }).join("");

      const emaPts = ema.map(function (v, i) { return [i * bw + bw / 2, Y(v)]; });
      const levelEls = levels.map(function (l) {
        const y = Y(l.v);
        return '<line x1="0" y1="' + y + '" x2="' + w + '" y2="' + y + '" stroke="' + (l.k === "sl" ? "var(--down)" : l.k === "tp" ? "var(--up)" : "var(--accent-text)") +
          '" stroke-width="1" stroke-dasharray="4 4" opacity=".8" vector-effect="non-scaling-stroke"/>' +
          '<text x="' + (w - 6) + '" y="' + (y - 5) + '" text-anchor="end" fill="' + (l.k === "sl" ? "var(--down)" : l.k === "tp" ? "var(--up)" : "var(--accent-text)") +
          '" font-family="JetBrains Mono, monospace" font-size="9">' + l.k.toUpperCase() + " " + l.v.toLocaleString() + "</text>";
      }).join("");

      el.innerHTML = '<svg viewBox="0 0 ' + w + " " + h + '" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">' +
        grid + bodies +
        '<path d="' + smoothPath(emaPts) + '" fill="none" stroke="var(--info)" stroke-width="1.2" opacity=".85" vector-effect="non-scaling-stroke"/>' +
        levelEls +
        "</svg>";
    }
    draw();
    if (window.ResizeObserver) new ResizeObserver(draw).observe(el);
  }

  function orderBook() {
    document.querySelectorAll("[data-book]").forEach(function (host) {
      const mid = +(host.dataset.mid || 94820);
      const tick = +(host.dataset.tick || 4.5);
      const rows = +(host.dataset.rows || 11);
      const rnd = mulberry32(+(host.dataset.seed || 5));
      function fmtP(n) { return n.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }
      function fmtS(n) { return n.toFixed(3); }
      let asks = "", bids = "";
      for (let i = rows; i >= 1; i--) {
        const p = mid + tick * i * (1 + rnd() * .25);
        const sz = (0.4 + rnd() * 2.4);
        asks += '<div class="book-row ask"><i class="depth" style="width:' + (12 + rnd() * 78) + '%"></i><span class="px">' + fmtP(p) + '</span><span class="sz">' + fmtS(sz) + '</span><span class="tot">' + fmtS(sz * (1 + rnd())) + "</span></div>";
      }
      for (let i = 1; i <= rows; i++) {
        const p = mid - tick * i * (1 + rnd() * .25);
        const sz = (0.4 + rnd() * 2.4);
        bids += '<div class="book-row bid"><i class="depth" style="width:' + (12 + rnd() * 78) + '%"></i><span class="px">' + fmtP(p) + '</span><span class="sz">' + fmtS(sz) + '</span><span class="tot">' + fmtS(sz * (1 + rnd())) + "</span></div>";
      }
      host.innerHTML =
        '<div class="book-head"><span>Price</span><span>Size</span><span>Total</span></div>' +
        '<div class="book-rows">' + asks + "</div>" +
        '<div class="book-mid"><span>' + fmtP(mid) + '</span><span class="spread">spread ' + (tick * 2).toFixed(1) + "</span></div>" +
        '<div class="book-rows">' + bids + "</div>";
    });
  }

  /* ----------------------------------------------------------------- theme */
  function initTheme() {
    let saved = null;
    try { saved = localStorage.getItem("scanr-theme"); } catch (e) {}
    if (saved === "light") document.documentElement.setAttribute("data-theme", "light");
    document.querySelectorAll("[data-theme-toggle]").forEach(function (btn) {
      paintTheme(btn);
      btn.addEventListener("click", function () {
        const light = document.documentElement.getAttribute("data-theme") === "light";
        if (light) document.documentElement.removeAttribute("data-theme");
        else document.documentElement.setAttribute("data-theme", "light");
        try { localStorage.setItem("scanr-theme", light ? "dark" : "light"); } catch (e) {}
        document.querySelectorAll("[data-theme-toggle]").forEach(paintTheme);
        setTimeout(redrawCharts, 30);
      });
    });
  }
  function paintTheme(btn) {
    const light = document.documentElement.getAttribute("data-theme") === "light";
    btn.innerHTML = icon(light ? "moon" : "sun");
    btn.setAttribute("aria-label", light ? "Switch to dark theme" : "Switch to light theme");
    btn.title = light ? "Dark theme" : "Light theme";
  }
  function redrawCharts() {
    document.querySelectorAll("[data-chart]").forEach(function (el) { mountChart(el); });
    document.querySelectorAll("[data-donut]").forEach(donut);
  }

  /* --------------------------------------------------------------- palette */
  const PALETTE = [
    { label: "Dashboard", hint: "G D", href: "dashboard.html", icon: "grid" },
    { label: "Market scanner", hint: "G S", href: "scanner.html", icon: "radar" },
    { label: "Strategies", hint: "G T", href: "strategies.html", icon: "layers" },
    { label: "Strategy builder", hint: "", href: "strategy-builder.html", icon: "branch" },
    { label: "Backtesting", hint: "", href: "backtesting.html", icon: "play" },
    { label: "Trading terminal", hint: "G X", href: "trading-terminal.html", icon: "candles" },
    { label: "Toggle theme", hint: "", icon: "moon", action: "theme" },
    { label: "Design guide", hint: "", href: "index.html", icon: "book" }
  ];

  function initPalette() {
    const backdrop = document.createElement("div");
    backdrop.className = "palette-backdrop";
    backdrop.innerHTML =
      '<div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">' +
      '<div class="palette-input">' + icon("search") +
      '<input id="palette-input" type="text" placeholder="Search pages and actions…" autocomplete="off"/>' +
      '<span class="kbd">ESC</span></div>' +
      '<div class="palette-list" id="palette-list"></div></div>';
    document.body.appendChild(backdrop);
    const input = backdrop.querySelector("#palette-input");
    const list = backdrop.querySelector("#palette-list");
    let active = 0;

    function render(q) {
      q = (q || "").toLowerCase();
      const items = PALETTE.filter(function (p) { return !q || p.label.toLowerCase().indexOf(q) > -1; });
      active = Math.min(active, Math.max(0, items.length - 1));
      list.innerHTML = items.length ? items.map(function (p, i) {
        return '<a class="palette-item" data-active="' + (i === active) + '" href="' + (p.href || "#") + '" data-action="' + (p.action || "") + '">' +
          icon(p.icon) + "<span>" + p.label + "</span><span class=\"hint\">" + (p.hint || "") + "</span></a>";
      }).join("") : '<div class="palette-item" style="color:var(--dim)">No results</div>';
      list._items = items;
    }
    function open() {
      backdrop.classList.add("open");
      input.value = ""; active = 0; render("");
      setTimeout(function () { input.focus(); }, 10);
    }
    function close() { backdrop.classList.remove("open"); }
    function choose(i) {
      const items = list._items || [];
      const p = items[i];
      if (!p) return;
      close();
      if (p.action === "theme") {
        document.querySelector("[data-theme-toggle]").click();
        return;
      }
      if (p.href) location.href = p.href;
    }

    document.querySelectorAll("[data-palette-open]").forEach(function (b) { b.addEventListener("click", open); });
    backdrop.addEventListener("click", function (e) { if (e.target === backdrop) close(); });
    input.addEventListener("input", function () { active = 0; render(input.value); });
    list.addEventListener("click", function (e) {
      const a = e.target.closest(".palette-item");
      if (a && a.dataset.action === "theme") { e.preventDefault(); close(); document.querySelector("[data-theme-toggle]").click(); }
    });
    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); open(); return; }
      if (!backdrop.classList.contains("open")) return;
      if (e.key === "Escape") close();
      if (e.key === "ArrowDown") { e.preventDefault(); active = Math.min(active + 1, (list._items || []).length - 1); render(input.value); }
      if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(active - 1, 0); render(input.value); }
      if (e.key === "Enter") { e.preventDefault(); choose(active); }
    });
    render("");
  }

  /* ------------------------------------------------------- tabs / segments */
  function initToggleGroups() {
    document.querySelectorAll("[data-seg], [data-tabs]").forEach(function (group) {
      group.addEventListener("click", function (e) {
        const btn = e.target.closest("button");
        if (!btn || !group.contains(btn)) return;
        group.querySelectorAll("button").forEach(function (b) { b.classList.remove("active"); b.setAttribute("aria-selected", "false"); });
        btn.classList.add("active");
        btn.setAttribute("aria-selected", "true");
      });
      group.querySelectorAll("button").forEach(function (b) {
        if (!b.hasAttribute("aria-selected")) b.setAttribute("aria-selected", b.classList.contains("active") ? "true" : "false");
      });
    });
    document.querySelectorAll(".switch").forEach(function (s) {
      s.setAttribute("role", "switch");
      s.setAttribute("tabindex", "0");
      s.setAttribute("aria-checked", s.classList.contains("on") ? "true" : "false");
      function toggle() {
        s.classList.toggle("on");
        s.setAttribute("aria-checked", s.classList.contains("on") ? "true" : "false");
      }
      s.addEventListener("click", toggle);
      s.addEventListener("keydown", function (e) { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); } });
    });
  }

  /* ---------------------------------------------------------------- toast */
  function initToast() {
    let host = document.querySelector(".toast-host");
    document.querySelectorAll("[data-toast]").forEach(function (el) {
      el.addEventListener("click", function (e) {
        if (el.tagName === "A" && (el.getAttribute("href") || "#") === "#") e.preventDefault();
        if (!host) { host = document.createElement("div"); host.className = "toast-host"; document.body.appendChild(host); }
        const t = document.createElement("div");
        t.className = "toast";
        t.innerHTML = icon("check") + "<span>" + el.dataset.toast + "</span>";
        host.appendChild(t);
        setTimeout(function () { t.remove(); }, 2600);
      });
    });
  }

  /* ----------------------------------------------------------------- clock */
  function initClock() {
    const els = document.querySelectorAll("[data-clock]");
    if (!els.length) return;
    function tick() {
      const d = new Date();
      const t = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Asia/Karachi" });
      els.forEach(function (el) { el.textContent = t + " PKT"; });
    }
    tick(); setInterval(tick, 1000);
  }

  /* --------------------------------------------------- table row selection */
  function initSelectable() {
    document.querySelectorAll("[data-selectable] tbody tr").forEach(function (tr) {
      tr.style.cursor = "pointer";
      tr.addEventListener("click", function () {
        const body = tr.parentElement;
        body.querySelectorAll("tr").forEach(function (r) { r.classList.remove("selected"); });
        tr.classList.add("selected");
      });
    });
    document.querySelectorAll(".scan-table .star").forEach(function (star) {
      star.style.cursor = "pointer";
      star.addEventListener("click", function (e) {
        e.stopPropagation();
        star.classList.toggle("on");
      });
    });
  }

  /* -------------------------------------------------------------- nav state */
  function initNav() {
    const page = location.pathname.split("/").pop() || "index.html";
    document.querySelectorAll(".nav-item[href]").forEach(function (a) {
      const href = a.getAttribute("href");
      if (href === page) a.classList.add("active");
    });
    document.querySelectorAll("[data-sidebar-toggle]").forEach(function (b) {
      b.addEventListener("click", function () { document.body.classList.toggle("sidebar-open"); });
    });
  }

  /* ------------------------------------------------------------------ boot */
  /* ---------------------------------------------------------- scan cards */
  let scanGid = 0;

  function scanBars(seed, start, tone, n, pct) {
    const rnd = mulberry32(seed);
    let p = 100;
    const drift = (tone === "down" ? -1 : 1) * (0.5 + (seed % 9) * 0.11);
    const bars = [];
    for (let i = 0; i < n; i++) {
      const o = p;
      const shock = (rnd() + rnd() + rnd() - 1.5) * 1.05 + (drift / n) * 1.4;
      const c = Math.max(1, o * (1 + shock / 100));
      const wick = 0.2 + rnd() * 0.5;
      bars.push({
        o: o, c: c,
        h: Math.max(o, c) * (1 + wick / 240),
        l: Math.min(o, c) * (1 - wick / 240),
        v: 0.3 + rnd() * (i > n * 0.7 ? 0.95 : 0.55)
      });
      p = c;
    }
    const f = start / bars[bars.length - 1].c;
    bars.forEach(function (b) { b.o *= f; b.c *= f; b.h *= f; b.l *= f; });

    // Pin the walk's endpoints to the quoted move: the last close sits on the
    // card price, the first moves by the 24h change, while the shape between
    // them keeps its own wiggle.
    const first = start * (1 - (pct || 0) / 100);
    const c0 = bars[0].c, cN = bars[bars.length - 1].c;
    bars.forEach(function (b, i) {
      const t = i / (bars.length - 1);
      const base = c0 + (cN - c0) * t;
      const target = first + (start - first) * t + (b.c - base);
      const shift = target - b.c;
      b.o += shift; b.c += shift; b.h += shift; b.l += shift;
    });
    return bars;
  }

  function drawScanChart(el, opts) {
    if (!el) return;
    const W = el.clientWidth || 320;
    const H = el.clientHeight || 112;
    if (W < 24 || H < 24) return;

    const bars = scanBars(opts.seed || 7, opts.start || 100, opts.tone, opts.n || 46, opts.pct || 0);
    const n = bars.length;
    const mode = opts.mode || "line";
    const color = opts.tone === "down" ? "var(--down)" : "var(--up)";
    const volH = Math.max(14, H * 0.18);
    const gap = 7;
    const priceH = H - volH - gap;

    let min = Infinity, max = -Infinity;
    bars.forEach(function (b) { min = Math.min(min, b.l); max = Math.max(max, b.h); });
    const pad = (max - min) * 0.09 || 1;
    min -= pad; max += pad;
    const bw = W / n;
    const Y = function (v) { return 5 + (1 - (v - min) / (max - min)) * (priceH - 10); };
    const X = function (i) { return i * bw + bw / 2; };

    const grid = [0.25, 0.5, 0.75].map(function (f) {
      const y = 5 + f * (priceH - 10);
      return '<line class="gl" x1="0" y1="' + y + '" x2="' + W + '" y2="' + y + '"/>';
    }).join("");

    let priceEls = "";
    if (mode === "candle") {
      const bodyW = Math.max(1.4, Math.min(7, bw * 0.58));
      priceEls = bars.map(function (b, i) {
        const x = X(i);
        const up = b.c >= b.o;
        const col = up ? "var(--up)" : "var(--down)";
        const yO = Y(b.o), yC = Y(b.c);
        const top = Math.min(yO, yC), bh = Math.max(1, Math.abs(yC - yO));
        return '<line x1="' + x + '" y1="' + Y(b.h) + '" x2="' + x + '" y2="' + Y(b.l) + '" stroke="' + col + '" stroke-width="1" opacity=".7"/>' +
          '<rect x="' + (x - bodyW / 2) + '" y="' + top + '" width="' + bodyW + '" height="' + bh + '" rx=".8" fill="' + col + '" opacity="' + (up ? ".92" : ".85") + '"/>';
      }).join("");
    } else {
      const lx = function (i) { return 3 + (i / (n - 1)) * (W - 6); };
      const pts = bars.map(function (b, i) { return [lx(i), Y(b.c)]; });
      const line = smoothPath(pts);
      const id = "sg" + (++scanGid);
      const last = pts[pts.length - 1];
      priceEls =
        "<defs>" +
        '<linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="' + color + '" stop-opacity=".28"/>' +
        '<stop offset="70%" stop-color="' + color + '" stop-opacity=".04"/>' +
        '<stop offset="100%" stop-color="' + color + '" stop-opacity="0"/>' +
        "</linearGradient>" +
        "</defs>" +
        '<path d="' + line + "L" + W + " " + priceH + "L0 " + priceH + 'Z" fill="url(#' + id + ')"/>' +
        '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>' +
        '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="6" fill="' + color + '" opacity=".16"/>' +
        '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="2.4" fill="' + color + '"/>';
    }

    const maxVol = Math.max.apply(null, bars.map(function (b) { return b.v; })) || 1;
    const volBars = bars.map(function (b, i) {
      const h = Math.max(1, (b.v / maxVol) * (volH - 2));
      const col = b.c >= b.o ? "var(--up)" : "var(--down)";
      return '<rect x="' + (X(i) - Math.max(0.6, bw * 0.3)) + '" y="' + (H - h) + '" width="' + Math.max(1.1, bw * 0.6) +
        '" height="' + h + '" rx=".6" fill="' + col + '" opacity=".2"/>';
    }).join("");

    el.innerHTML =
      '<svg viewBox="0 0 ' + W + " " + H + '" width="100%" height="100%" aria-hidden="true">' +
      grid + priceEls + volBars +
      '<line class="gl" x1="0" y1="' + (priceH + gap / 2) + '" x2="' + W + '" y2="' + (priceH + gap / 2) + '"/>' +
      "</svg>";
    el._scanW = W;
  }

  function cardChartOpts(card) {
    const gridEl = card.closest("[data-cell-grid]") || document.querySelector("[data-cell-grid]");
    return {
      seed: +(card.dataset.seed || 7),
      start: +(card.dataset.start || 100),
      tone: card.dataset.tone === "down" ? "down" : "up",
      pct: +(card.dataset.change || 0),
      n: +(card.dataset.candles || 46),
      mode: (gridEl && gridEl.dataset.mode) || "line"
    };
  }

  function paintScanCharts(root) {
    (root || document).querySelectorAll("[data-cell-chart]").forEach(function (el) {
      const card = el.closest("[data-scan-card]");
      if (card) drawScanChart(el, cardChartOpts(card));
    });
  }

  function scanNotify(message) {
    let host = document.querySelector(".toast-host");
    if (!host) { host = document.createElement("div"); host.className = "toast-host"; document.body.appendChild(host); }
    const t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = icon("check") + "<span></span>";
    t.querySelector("span").textContent = message;
    host.appendChild(t);
    setTimeout(function () { t.remove(); }, 2400);
  }

  function parseMoney(str) {
    if (!str) return 0;
    const m = String(str).replace(/[$,]/g, "").match(/([\d.]+)\s*([BMK]?)/);
    if (!m) return 0;
    const mult = m[2] === "B" ? 1e9 : m[2] === "M" ? 1e6 : m[2] === "K" ? 1e3 : 1;
    return parseFloat(m[1]) * mult;
  }

  function initTerminal() {
    const dock = document.querySelector("[data-term-dock]");
    const toggle = document.querySelector("[data-dock-toggle]");
    if (!dock || !toggle) return;
    toggle.addEventListener("click", function () {
      const collapsed = dock.classList.toggle("collapsed");
      toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
      const label = collapsed ? "Show positions" : "Hide positions";
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    });
  }

  function initScanner() {
    const grid = document.querySelector("[data-cell-grid]");
    if (!grid) return;
    const addTile = grid.querySelector("[data-scan-add]");
    const search = document.querySelector("[data-scan-search]");
    const sortSel = document.querySelector("[data-scan-sort]");
    const empty = document.querySelector("[data-scan-empty]");
    const countEl = document.querySelector("[data-scan-count]");
    const allCount = document.querySelector("[data-count-all]");
    const watchCount = document.querySelector("[data-count-watch]");
    const modal = document.querySelector("[data-scan-modal]");
    const modalChart = document.querySelector("[data-modal-chart]");
    let filter = "all";
    let activeCard = null;
    let justDragged = false;

    function cards() { return Array.prototype.slice.call(grid.querySelectorAll("[data-scan-card]")); }

    const CANDLE_STEPS = [16, 24, 36, 46, 72, 104, 150, 200];
    function syncZoomButtons(card) {
      const current = +(card.dataset.candles || 46);
      card.querySelectorAll(".cell-action.zoom").forEach(function (btn) {
        const dir = +(btn.dataset.zoom || 0);
        const atEnd = dir < 0 ? current <= CANDLE_STEPS[0] : current >= CANDLE_STEPS[CANDLE_STEPS.length - 1];
        btn.disabled = atEnd;
      });
    }
    function zoomCard(card, direction) {
      const current = +(card.dataset.candles || 46);
      let index = CANDLE_STEPS.findIndex(function (step) { return step >= current; });
      if (index < 0) index = CANDLE_STEPS.length - 1;
      const next = CANDLE_STEPS[Math.min(Math.max(index + direction, 0), CANDLE_STEPS.length - 1)];
      card.dataset.candles = next;
      drawScanChart(card.querySelector("[data-cell-chart]"), cardChartOpts(card));
      syncZoomButtons(card);
      scanNotify(card.dataset.sym + " · " + next + " candles");
    }

    function updateCounts() {
      const list = cards();
      const watches = list.filter(function (c) { return c.dataset.watch === "1"; }).length;
      if (allCount) allCount.textContent = list.length;
      if (watchCount) watchCount.textContent = watches;
      if (countEl) countEl.textContent = list.filter(function (c) { return !c.hidden; }).length;
    }

    function applyFilters() {
      const q = (search ? search.value : "").trim().toLowerCase();
      cards().forEach(function (card) {
        const matchesText = !q || (card.dataset.search || "").indexOf(q) > -1 || card.dataset.sym.toLowerCase().indexOf(q) > -1;
        const matchesFilter = filter === "all" || card.dataset.watch === "1";
        card.hidden = !(matchesText && matchesFilter);
      });
      const visible = cards().filter(function (c) { return !c.hidden; }).length;
      if (empty) empty.hidden = visible > 0;
      if (addTile) addTile.hidden = visible === 0;
      updateCounts();
    }

    paintScanCharts(grid);
    updateCounts();

    cards().forEach(function (card) {
      card.tabIndex = 0;
      card.setAttribute("role", "button");
      card.setAttribute("draggable", "true");
      card.setAttribute("aria-label", card.dataset.sym + " chart");
      syncZoomButtons(card);
    });
    grid.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (e.target !== e.currentTarget && !e.target.matches("[data-scan-card]")) return;
      const card = e.target.closest("[data-scan-card]");
      if (!card) return;
      e.preventDefault();
      openModal(card);
    });
    if (search) {
      document.addEventListener("keydown", function (e) {
        if (e.key !== "/" || e.metaKey || e.ctrlKey) return;
        if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
        e.preventDefault();
        search.focus();
      });
    }

    if (window.ResizeObserver) {
      const ro = new ResizeObserver(function () {
        grid.querySelectorAll("[data-cell-chart]").forEach(function (el) {
          if (Math.abs((el.clientWidth || 0) - (el._scanW || 0)) > 2) {
            const card = el.closest("[data-scan-card]");
            if (card) drawScanChart(el, cardChartOpts(card));
          }
        });
      });
      ro.observe(grid);
    }

    document.querySelectorAll("[data-chart-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll("[data-chart-mode]").forEach(function (b) {
          b.classList.toggle("active", b === btn);
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
        grid.dataset.mode = btn.dataset.chartMode;
        paintScanCharts(grid);
        if (activeCard && activeCard.dataset.open === "1") drawScanChart(modalChart, cardChartOpts(activeCard));
        scanNotify(btn.dataset.chartMode === "candle" ? "Candlestick view" : "Line view");
      });
    });

    if (search) search.addEventListener("input", applyFilters);
    if (sortSel) {
      sortSel.addEventListener("change", function () {
        const mode = sortSel.value;
        if (mode === "manual") return;
        const list = cards();
        list.sort(function (a, b) {
          if (mode === "az") return a.dataset.sym.localeCompare(b.dataset.sym);
          if (mode === "za") return b.dataset.sym.localeCompare(a.dataset.sym);
          if (mode === "price-hi") return (+b.dataset.price) - (+a.dataset.price);
          return (+a.dataset.price) - (+b.dataset.price);
        });
        list.forEach(function (c) { grid.insertBefore(c, addTile); });
      });
    }

    document.querySelectorAll("[data-scan-filter]").forEach(function (chip) {
      chip.addEventListener("click", function () {
        filter = chip.dataset.scanFilter;
        document.querySelectorAll("[data-scan-filter]").forEach(function (c) { c.classList.toggle("active", c === chip); });
        applyFilters();
      });
    });

    const refresh = document.querySelector("[data-scan-refresh]");
    if (refresh) {
      refresh.addEventListener("click", function () {
        cards().forEach(function (card) {
          card.dataset.seed = (+card.dataset.baseSeed || 7) + Math.floor(Math.random() * 90);
        });
        paintScanCharts(grid);
        scanNotify("Board refreshed");
      });
    }

    document.querySelectorAll("[data-scan-add]").forEach(function (tile) {
      tile.addEventListener("click", function () {
        if (search) { search.focus(); }
      });
    });

    grid.addEventListener("change", function (e) {
      const sel = e.target.closest(".cell-tf");
      if (!sel) return;
      const card = sel.closest("[data-scan-card]");
      const tf = sel.value;
      const base = +card.dataset.baseSeed || 7;
      card.dataset.seed = base + tf.charCodeAt(0) * 3;
      drawScanChart(card.querySelector("[data-cell-chart]"), cardChartOpts(card));
      if (activeCard === card) {
        document.querySelector("[data-modal-tf]").textContent = tf;
        drawScanChart(modalChart, cardChartOpts(card));
      }
      scanNotify(card.dataset.sym + " · " + tf);
    });

    grid.addEventListener("click", function (e) {
      const card = e.target.closest("[data-scan-card]");
      if (!card) return;
      if (e.target.closest(".cell-action") || e.target.closest(".cell-tf") || e.target.closest("select")) {
        if (e.target.closest(".cell-action.zoom")) {
          const btn = e.target.closest(".cell-action.zoom");
          zoomCard(card, +(btn.dataset.zoom || 0));
        } else if (e.target.closest(".cell-action.watchlist")) {
          const star = e.target.closest(".cell-action.watchlist");
          const on = card.dataset.watch !== "1";
          card.dataset.watch = on ? "1" : "0";
          star.classList.toggle("active", on);
          star.setAttribute("aria-pressed", on ? "true" : "false");
          star.setAttribute("aria-label", on ? "Remove from watchlist" : "Add to watchlist");
          updateCounts();
          if (filter === "watchlist") applyFilters();
          scanNotify(card.dataset.sym + (on ? " added to watchlist" : " removed from watchlist"));
        } else if (e.target.closest(".cell-action.remove")) {
          const sym = card.dataset.sym;
          const next = card.nextElementSibling || card;
          card.remove();
          applyFilters();
          scanNotify(sym + " chart removed");
          if (!cards().length && empty) { empty.hidden = false; }
          void next;
        } else if (e.target.closest(".cell-action.info")) {
          openModal(card);
        }
        return;
      }
      if (justDragged) { justDragged = false; return; }
      openModal(card);
    });

    function openModal(card) {
      activeCard = card;
      card.dataset.open = "1";
      document.querySelector("[data-modal-sym]").textContent = card.dataset.sym;
      document.querySelector("[data-modal-ticker]").textContent = card.dataset.symbol + " · Binance perp";
      document.querySelector("[data-modal-tf]").textContent = (card.querySelector(".cell-tf") || {}).value || "15m";
      document.querySelector("[data-modal-price]").textContent = card.querySelector(".cell-price").textContent;
      const change = document.querySelector("[data-modal-change]");
      const up = (card.dataset.change || "0").indexOf("-") !== 0;
      change.className = "delta " + (up ? "up" : "down");
      change.innerHTML = icon(up ? "arrow-up-right" : "arrow-down-right") + (card.dataset.change || "0") + "%";
      document.querySelector("[data-modal-high]").textContent = card.dataset.high || "—";
      document.querySelector("[data-modal-low]").textContent = card.dataset.low || "—";
      document.querySelector("[data-modal-vol]").textContent = card.dataset.vol || "—";
      const oi = parseMoney(card.dataset.vol) * 4.3;
      document.querySelector("[data-modal-oi]").textContent = oi ? "$" + compact(oi) : "—";
      document.querySelector("[data-modal-rsi]").textContent = (28 + (+card.dataset.baseSeed % 52)).toString() + ".4";
      const trade = document.querySelector("[data-modal-trade]");
      if (trade) trade.setAttribute("href", "trading-terminal.html?symbol=" + encodeURIComponent(card.dataset.symbol));
      modal.classList.add("open");
      modal.setAttribute("aria-hidden", "false");
      document.body.style.overflow = "hidden";
      requestAnimationFrame(function () { drawScanChart(modalChart, cardChartOpts(card)); });
      const closeBtn = modal.querySelector("[data-modal-close]");
      if (closeBtn) closeBtn.focus();
    }

    function closeModal() {
      if (activeCard) delete activeCard.dataset.open;
      activeCard = null;
      modal.classList.remove("open");
      modal.setAttribute("aria-hidden", "true");
      document.body.style.overflow = "";
    }

    if (modal) {
      modal.addEventListener("click", function (e) {
        if (e.target === modal || e.target.closest("[data-modal-close]")) closeModal();
      });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && modal.classList.contains("open")) closeModal();
      });
    }

    /* drag to reorder — the live app's board behaviour */
    let dragCard = null;
    grid.addEventListener("dragstart", function (e) {
      const card = e.target.closest("[data-scan-card]");
      if (!card) return;
      dragCard = card;
      justDragged = true;
      card.classList.add("is-dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", card.dataset.symbol || "");
        const head = card.querySelector(".cell-head");
        if (head && typeof e.dataTransfer.setDragImage === "function") e.dataTransfer.setDragImage(head, 12, 10);
      }
    });
    grid.addEventListener("dragover", function (e) {
      if (!dragCard) return;
      e.preventDefault();
      const over = e.target.closest("[data-scan-card]");
      if (!over || over === dragCard) return;
      const box = over.getBoundingClientRect();
      const after = e.clientX > box.left + box.width / 2;
      grid.insertBefore(dragCard, after ? over.nextElementSibling : over);
    });
    grid.addEventListener("drop", function (e) { if (dragCard) e.preventDefault(); });
    grid.addEventListener("dragend", function () {
      if (dragCard) dragCard.classList.remove("is-dragging");
      dragCard = null;
      setTimeout(function () { justDragged = false; }, 60);
    });

    applyFilters();
  }

  function mountChart(el) {
    const kind = el.dataset.chart;
    if (kind === "area") areaChart(el);
    else if (kind === "candles") candles(el);
  }

  function boot() {
    mountIcons();
    initNav();
    initTheme();
    initToggleGroups();
    initSelectable();
    initToast();
    initPalette();
    initClock();
    initScanner();
    initTerminal();
    document.querySelectorAll("[data-chart]").forEach(mountChart);
    document.querySelectorAll("[data-spark]").forEach(sparkline);
    document.querySelectorAll("[data-donut]").forEach(donut);
    orderBook();
    document.querySelectorAll("[data-year]").forEach(function (el) { el.textContent = new Date().getFullYear(); });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
