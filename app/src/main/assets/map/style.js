// TopoMaps dark style: contour lines + roads only, optional 3D terrain (no hillshade).
// Roads: OpenFreeMap (OpenMapTiles schema). Elevation: AWS Terrain Tiles (Terrarium), contours generated client-side.
(function () {
  "use strict";
  const NAME_KEY = window.TOPO_LANG === "en" ? "name:en" : "name:de"; // map labels in the UI language

  const DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";

  const demSource = new mlcontour.DemSource({
    url: DEM_URL,
    encoding: "terrarium",
    maxzoom: 13,
    worker: true,
    cacheSize: 160,
    timeoutMs: 10000,
  });
  demSource.setupMaplibre(maplibregl);

  // ---------- slope ("snowboardable") raster, computed on the device ----------
  // Classes in degrees: 10–20 blue, 20–30 red, 30–40 purple, >40 faint grey. Flat colours, no shading.
  // The DEM ends at z13; deeper tiles sample the z13 slope field bilinearly and blend the class
  // colours across ±1.5°, so edges stay smooth instead of turning into big pixels.
  const SLOPE_STOPS = [ // [deg, r, g, b, a]
    [10, 61, 139, 255, 150],
    [20, 229, 72, 77, 150],
    [30, 155, 92, 255, 150],
    [40, 140, 140, 140, 70],
  ];
  const BLEND = 1.5;
  function slopeRGBA(deg, out) {
    if (deg < SLOPE_STOPS[0][0] - BLEND) { out[3] = 0; return; }
    let i = 0;
    while (i < SLOPE_STOPS.length - 1 && deg >= SLOPE_STOPS[i + 1][0]) i++;
    const cur = SLOPE_STOPS[i];
    const prev = i > 0 ? SLOPE_STOPS[i - 1] : [0, cur[1], cur[2], cur[3], 0];
    const next = SLOPE_STOPS[i + 1];
    let t = 1, a = cur, b = cur;
    if (deg < cur[0] + BLEND) { a = prev; b = cur; t = (deg - (cur[0] - BLEND)) / (2 * BLEND); }
    else if (next && deg > next[0] - BLEND) { a = cur; b = next; t = (deg - (next[0] - BLEND)) / (2 * BLEND); }
    t = Math.max(0, Math.min(1, t));
    for (let k = 0; k < 4; k++) out[k] = a[k + 1] + (b[k + 1] - a[k + 1]) * t;
  }

  const DEM_MAX = 13;
  const gridCache = new Map(); // "z/x/y" -> Promise<{slope, ele, W}>
  async function demGrid(z, x, y, signal) {
    const key = `${z}/${x}/${y}`;
    if (gridCache.has(key)) return gridCache.get(key);
    const p = (async () => {
      const url = DEM_URL.replace("{z}", z).replace("{x}", x).replace("{y}", y);
      const res = await fetch(url, { signal });
      if (!res.ok) throw new Error("dem " + res.status);
      const bmp = await createImageBitmap(await res.blob());
      const W = bmp.width, H = bmp.height;
      const cv = new OffscreenCanvas(W, H);
      const g = cv.getContext("2d", { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      const src = g.getImageData(0, 0, W, H).data;
      const ele = new Float32Array(W * H);
      for (let i = 0, j = 0; i < ele.length; i++, j += 4) ele[i] = src[j] * 256 + src[j + 1] + src[j + 2] / 256 - 32768;
      const n = Math.PI - (2 * Math.PI * (y + 0.5)) / Math.pow(2, z);
      const mpp = (40075016.686 * Math.cos(Math.atan(Math.sinh(n)))) / (W * Math.pow(2, z));
      const at = (xx, yy) => ele[Math.min(H - 1, Math.max(0, yy)) * W + Math.min(W - 1, Math.max(0, xx))];
      const slope = new Float32Array(W * H);
      for (let yy = 0; yy < H; yy++) {
        for (let xx = 0; xx < W; xx++) {
          const a = at(xx - 1, yy - 1), b = at(xx, yy - 1), c = at(xx + 1, yy - 1);
          const d = at(xx - 1, yy), f = at(xx + 1, yy);
          const gg = at(xx - 1, yy + 1), h = at(xx, yy + 1), k = at(xx + 1, yy + 1);
          const dzdx = ((c + 2 * f + k) - (a + 2 * d + gg)) / (8 * mpp);
          const dzdy = ((gg + 2 * h + k) - (a + 2 * b + c)) / (8 * mpp);
          slope[yy * W + xx] = (Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy)) * 180) / Math.PI;
        }
      }
      return { slope, ele, W };
    })();
    gridCache.set(key, p);
    p.catch(() => gridCache.delete(key));
    if (gridCache.size > 48) gridCache.delete(gridCache.keys().next().value);
    return p;
  }

  function bilinear(arr, W, fx, fy) {
    fx = Math.max(0, Math.min(W - 1.001, fx)); fy = Math.max(0, Math.min(W - 1.001, fy));
    const x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0, i = y0 * W + x0;
    const top = arr[i] + (arr[i + 1] - arr[i]) * tx;
    const bot = arr[i + W] + (arr[i + W + 1] - arr[i + W]) * tx;
    return top + (bot - top) * ty;
  }

  const OUT = 512; // rendered at 2× for crisp, smooth edges
  async function slopeTile(z, x, y, minEle, signal) {
    const dz = Math.max(0, z - DEM_MAX);
    const pz = z - dz, scale = 1 << dz;
    const px = Math.floor(x / scale), py = Math.floor(y / scale);
    const { slope, ele, W } = await demGrid(pz, px, py, signal);
    const ox = (x - px * scale) * (W / scale), oy = (y - py * scale) * (W / scale);
    const step = W / scale / OUT;
    const cv = new OffscreenCanvas(OUT, OUT);
    const g = cv.getContext("2d");
    const img = g.createImageData(OUT, OUT);
    const o = img.data, c = [0, 0, 0, 0];
    const snowOnly = minEle > -1000;
    for (let yy = 0; yy < OUT; yy++) {
      const fy = oy + (yy + 0.5) * step - 0.5;
      for (let xx = 0; xx < OUT; xx++) {
        const fx = ox + (xx + 0.5) * step - 0.5;
        let fade = 1;
        if (snowOnly) {
          const e = bilinear(ele, W, fx, fy);
          fade = Math.max(0, Math.min(1, (e - minEle + 20) / 40));
          if (fade === 0) continue;
        }
        slopeRGBA(bilinear(slope, W, fx, fy), c);
        if (c[3] <= 0) continue;
        const q = (yy * OUT + xx) * 4;
        o[q] = c[0]; o[q + 1] = c[1]; o[q + 2] = c[2]; o[q + 3] = c[3] * fade;
      }
    }
    g.putImageData(img, 0, 0);
    const blob = await cv.convertToBlob({ type: "image/png" });
    return await blob.arrayBuffer();
  }
  maplibregl.addProtocol("slope", async (params, abort) => {
    const m = /^slope:\/\/(\d+)\/(\d+)\/(\d+)\?min=(-?\d+)/.exec(params.url);
    if (!m) throw new Error("bad slope url");
    const data = await slopeTile(+m[1], +m[2], +m[3], +m[4], abort && abort.signal);
    return { data };
  });
  const slopeUrl = (s) => `slope://{z}/{x}/{y}?min=${s.slopeSnowOnly ? Math.round(s.snowline) : -1000}`;

  // ---------- themes & accents ----------
  const THEMES = {
    dark: {
      bg: "#0b0f12", contourBase: [150, 165, 160], contourMix: 0.5, minorA: 0.22, majorA: 0.55,
      contourLabel: "#8fa6a0", tunnel: "#7c7a75",
      motorway: "#f2a25c", trunk: "#f0c88a", primary: "#efe6d4", secondary: "#c9c2b4", tertiary: "#a39e94",
      minor: "#7c7a75", service: "#55575a", track: "#6b5f4d", casing: "#0b0f12",
      label: "#d9dfdb", labelHalo: "#0b0f12", refText: "#1a1208", refHalo: "#f2a25c",
      sky: "#0b0f12", horizon: "#132322", puckStroke: "#062420",
      place: "#f1f4f2", placeMinor: "#b9c4c0",
      hard: "#e8e8e8",
      water: "#4a8fd0", waterFill: "rgba(74,143,208,0.22)", waterLabel: "#7fb2e3",
      snow: [255, 255, 255], snowA: 0.16, snowLine: "rgba(255,255,255,0.75)",
    },
    light: {
      bg: "#ffffff", contourBase: [20, 20, 20], contourMix: 0, minorA: 0.16, majorA: 0.42,
      contourLabel: "#4a4a4a", tunnel: "#9a9a9a",
      motorway: "#000000", trunk: "#111111", primary: "#1f1f1f", secondary: "#3a3a3a", tertiary: "#5a5a5a",
      minor: "#808080", service: "#a8a8a8", track: "#9a8f80", casing: "#ffffff",
      label: "#111111", labelHalo: "#ffffff", refText: "#ffffff", refHalo: "#111111",
      sky: "#ffffff", horizon: "#e9eceb", puckStroke: "#ffffff",
      place: "#000000", placeMinor: "#333333",
      hard: "#1a1a1a",
      water: "#1f6fb8", waterFill: "rgba(31,111,184,0.16)", waterLabel: "#1f5e9c",
      snow: [150, 190, 225], snowA: 0.22, snowLine: "rgba(40,95,150,0.65)",
    },
  };
  // Each accent has a value tuned for dark and for light backgrounds.
  const ACCENTS = {
    teal:   { name: "Türkis", dark: "#46d6c4", light: "#0b9484" },
    blue:   { name: "Blau",   dark: "#5aa9ff", light: "#1c64d8" },
    orange: { name: "Orange", dark: "#ff9a4d", light: "#dd5f10" },
    pink:   { name: "Pink",   dark: "#ff6b9a", light: "#d42a63" },
    yellow: { name: "Gelb",   dark: "#f5cd4a", light: "#b88a00" },
    green:  { name: "Grün",   dark: "#7fdc8f", light: "#22893c" },
  };
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
  const toHex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");

  function palette(s, themeName) {
    const T = THEMES[themeName] || THEMES.dark;
    const acc = (ACCENTS[s.accent] || ACCENTS.teal)[themeName === "light" ? "light" : "dark"];
    const accRgb = hexRgb(acc);
    return Object.assign({}, T, {
      theme: themeName,
      accent: acc,
      contour: mix(T.contourBase, accRgb, T.contourMix),
      route: acc,
      routeCasing: toHex(mix(accRgb, hexRgb(T.bg), themeName === "light" ? 0.65 : 0.7)),
    });
  }

  // ---------- user settings ----------
  const DEFAULTS = {
    contourWidth: 1,      // multiplier
    carContourWidth: 3,   // contour line width in Android Auto (screen is further away)
    contourOpacity: 1,    // multiplier
    contourSpacing: 1,    // 0.5 fine, 1 normal, 2 coarse
    contourLabels: true,
    roadWidth: 1,         // multiplier
    nav3d: true,          // 3D while navigating
    carTerrain: false,    // real 3D terrain in Android Auto (heavy; tilt works without it)
    exaggeration: 1.5,    // terrain exaggeration
    navPitch: 62,         // camera tilt while navigating in 3D (degrees)
    navLite: true,        // lighter map while navigating: closer horizon, coarser terrain, fewer details
    browsePitch: 55,      // camera tilt in 3D while exploring
    slope: false,         // snowboard slope classes
    slopeSnowOnly: true,  // only above the snow line
    snow: true,           // snow tint above the snow line
    snowline: 1500,       // m
    peakLabels: true,     // mountain peak names + height
    water: true,          // rivers, streams and lakes
    hiking: false,        // hiking paths with SAC difficulty (Overpass)
    mtb: false,           // mountain bike trails with S0–S5 (Overpass)
    gravel: false,        // unpaved tracks and paths (vector tiles)
    forest: false,        // woodland shaded, clearings show as open gaps
    avalanche: false,     // EAWS avalanche danger (today)
    snowfall: false,      // fresh snow next 24 h (Open-Meteo)
    roadbike: false,      // paved cycleways + signed cycle routes
    whitewater: false,    // whitewater sections with grade (Overpass)
    navZoom: 16.5,        // zoom while navigating
    navAutoZoom: true,    // zoom out with speed
    placeLabels: true,    // city / town names
    placeLevel: 2,        // 1 big cities, 2 + towns, 3 + villages, 4 everything
    travelMode: "car",    // car | bike | foot
    theme: "auto",        // dark | light | auto (= by sunrise/sunset)
    lang: "de",           // de | en
    carTheme: "sun",      // Android Auto: "sun" = light by day, dark after sunset; "phone" = as on the phone
    accent: "teal",
  };
  const KEY = "topo.settings.v1";
  const IS_CAR = /[?&]mode=car/.test(location.search);
  const cw = (s) => (IS_CAR ? s.carContourWidth ?? 3 : s.contourWidth);

  function loadSettings() {
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(KEY) || "{}")); }
    catch (e) { return Object.assign({}, DEFAULTS); }
  }
  function saveSettings(s) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* ignore */ }
  }

  // ---------- helpers ----------
  const isClass = (...cls) => ["match", ["get", "class"], cls, true, false];
  const notTunnel = ["!=", ["get", "brunnel"], "tunnel"];
  const isTunnel = ["==", ["get", "brunnel"], "tunnel"];
  const w = (stops, k = 1) => ["interpolate", ["exponential", 1.6], ["zoom"],
    ...stops.map((v, i) => (i % 2 ? +(v * k).toFixed(3) : v))];
  const rgba = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

  // [classes, color, width stops, minzoom]
  const ROADS = [
    [["path"], "track", [13, 0.6, 18, 2], 13],
    [["track"], "track", [12, 0.6, 18, 2.5], 12],
    [["service"], "service", [13, 0.6, 18, 5], 13],
    [["minor"], "minor", [12, 0.5, 14, 1.4, 18, 10], 11],
    [["tertiary"], "tertiary", [10, 0.6, 14, 2.4, 18, 14], 9],
    [["secondary"], "secondary", [8, 0.6, 14, 3, 18, 18], 8],
    [["primary"], "primary", [7, 0.7, 14, 3.6, 18, 22], 6],
    [["trunk"], "trunk", [5, 0.6, 14, 4.2, 18, 24], 5],
    [["motorway"], "motorway", [4, 0.6, 14, 4.8, 18, 28], 4],
  ];
  const casingStops = (stops) => stops.map((v, i) => (i % 2 ? v + 2.5 : v));

  const BASE_THRESHOLDS = {
    7: [500, 1000], 8: [200, 1000], 9: [100, 500], 10: [100, 500], 11: [50, 250],
    12: [20, 100], 13: [20, 100], 14: [10, 50], 15: [10, 50],
  };
  function contourUrl(spacing) {
    const t = {};
    for (const z in BASE_THRESHOLDS) t[z] = BASE_THRESHOLDS[z].map((v) => v * spacing);
    return demSource.contourProtocolUrl({
      multiplier: 1, thresholds: t, elevationKey: "ele", levelKey: "level",
      contourLayer: "contours", extent: 4096, buffer: 1,
    });
  }

  // Paint values that depend on settings and theme
  function dynamicPaint(s, P) {
    const p = {
      bg: { "background-color": P.bg },
      "contour-minor": {
        "line-color": snowy(s, P, rgba(P.contour, P.minorA * s.contourOpacity)),
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.4 * cw(s), 15, 0.9 * cw(s)],
      },
      "contour-major": {
        "line-color": snowy(s, P, rgba(P.contour, P.majorA * s.contourOpacity)),
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5 * cw(s), 15, 1.4 * cw(s)],
      },
      "road-tunnel": { "line-color": P.tunnel, "line-width": w([11, 0.6, 18, 10], s.roadWidth) },
      "route-casing": { "line-color": P.routeCasing },
      "route-line": { "line-color": P.route },
      "routealt-line": { "line-color": P.theme === "light" ? "#9aa3a8" : "#5d6a70" },
      "routealt-label": { "text-color": P.label, "text-halo-color": P.bg },
      "contour-label": { "text-color": P.contourLabel, "text-halo-color": P.bg },
      "road-label": { "text-color": P.label, "text-halo-color": P.labelHalo },
      // shield text: white on blue motorway shields, dark on yellow/white ones – in both themes
      "road-ref": { "text-color": ["case", ["==", ["slice", ["get", "ref"], 0, 1], "A"], "#ffffff", "#111111"], "text-halo-width": 0 },
      "me-accuracy": { "circle-color": P.route },
      "place-label": { "text-color": ["match", ["get", "class"], ["city", "town"], P.place, P.placeMinor], "text-halo-color": P.bg },
      "traffic-dot": { "circle-stroke-color": P.bg },
      "water-fill": { "fill-color": P.waterFill },
      "waterway": { "line-color": P.water },
      "waterway-label": { "text-color": P.waterLabel, "text-halo-color": P.bg },
      "hiking-line": { "line-color": ["match", ["get", "sac"],
        1, "#f2c94c", 2, "#f2994a", 3, "#eb5757", 4, "#bb6bd9", 5, "#8e44ad", P.hard] },
      "mtb-line": { "line-color": ["match", ["get", "mtb"],
        0, "#3ecf8e", 1, "#4da3ff", 2, "#eb5757", 3, "#a66bff", P.hard] },
      "whitewater-line": { "line-color": ["step", ["get", "g"],
        "#4da3ff", 3, "#f2994a", 4, "#eb5757", 5, "#a66bff"] },
      "outdoor-label": { "text-color": P.label, "text-halo-color": P.bg },
      "nav-label": { "text-color": P.label, "text-halo-color": P.bg },
      "exit-label": { "text-color": P.label, "text-halo-color": P.bg },
      "exit-dot": { "circle-color": P.motorway, "circle-stroke-color": P.bg },
      "stop-dot": { "circle-color": P.route, "circle-stroke-color": P.puckStroke },
      "stop-num": { "text-color": P.puckStroke },
      "peak-label": { "text-color": P.placeMinor, "text-halo-color": P.bg, "icon-color": P.placeMinor },
    };
    for (const [cls, key, stops] of ROADS) p["road-" + cls[0]] = { "line-color": P[key], "line-width": w(stops, s.roadWidth) };
    for (const [cls, , stops] of ROADS.slice(4)) p["case-" + cls[0]] = { "line-color": P.casing, "line-width": w(casingStops(stops), s.roadWidth) };
    return p;
  }

  const PLACE_CLASSES = [
    ["city"],
    ["city", "town"],
    ["city", "town", "village"],
    ["city", "town", "village", "suburb", "hamlet", "quarter"],
  ];
  function placeFilter(level) {
    const cls = PLACE_CLASSES[Math.max(1, Math.min(4, level | 0)) - 1];
    return ["match", ["get", "class"], cls, true, false];
  }

  // Contour lines above the snow line turn white (dark) or ice blue (light)
  function snowy(s, P, color) {
    return s.snow ? ["case", [">=", ["get", "ele"], s.snowline], P.snowLine, color] : color;
  }

  // Flat snow tint from the DEM (color-relief layer, no shading). Added at runtime so an
  // older renderer without color-relief support just skips it.
  function snowColor(s, P) {
    const c = rgba(P.snow, P.snowA);
    return ["interpolate", ["linear"], ["elevation"],
      s.snowline - 1, "rgba(0,0,0,0)", s.snowline + 40, c, 9000, c];
  }
  function applySnow(map, s, P) {
    try {
      if (!map.getLayer("snow")) {
        map.addLayer({ id: "snow", type: "color-relief", source: "dem",
          paint: { "color-relief-color": snowColor(s, P), "color-relief-opacity": 1 } }, "contour-minor");
      } else {
        map.setPaintProperty("snow", "color-relief-color", snowColor(s, P));
      }
      map.setLayoutProperty("snow", "visibility", s.snow ? "visible" : "none");
    } catch (e) {
      console.warn("snow layer unavailable", e);
    }
  }

  function applySlope(map, s, prev) {
    try {
      if (!map.getSource("slope")) {
        map.addSource("slope", { type: "raster", tiles: [slopeUrl(s)], tileSize: 256, minzoom: 9, maxzoom: 16 });
        map.addLayer({ id: "slope", type: "raster", source: "slope", minzoom: 9,
          paint: { "raster-opacity": 0.6, "raster-fade-duration": 150, "raster-resampling": "linear" } }, "contour-minor");
      } else if (prev && (prev.slopeSnowOnly !== s.slopeSnowOnly || (s.slopeSnowOnly && prev.snowline !== s.snowline))) {
        map.getSource("slope").setTiles([slopeUrl(s)]);
      }
      map.setLayoutProperty("slope", "visibility", s.slope ? "visible" : "none");
    } catch (e) {
      console.warn("slope layer unavailable", e);
    }
  }

  const skySpec = (P) => ({
    "sky-color": P.sky, "horizon-color": P.horizon, "fog-color": P.sky,
    "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.75, "atmosphere-blend": 0,
  });

  function roadLayers() {
    const layers = [{
      id: "road-tunnel", type: "line", source: "omt", "source-layer": "transportation", minzoom: 11,
      filter: ["all", isTunnel, isClass("motorway", "trunk", "primary", "secondary", "tertiary", "minor")],
      paint: { "line-opacity": 0.35, "line-dasharray": [2, 2] },
    }];
    for (const [cls, , , minz] of ROADS.slice(4)) {
      layers.push({
        id: "case-" + cls[0], type: "line", source: "omt", "source-layer": "transportation",
        minzoom: Math.max(minz, 10), filter: ["all", notTunnel, isClass(...cls)],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {},
      });
    }
    for (const [cls, , , minz] of ROADS) {
      const dashed = cls[0] === "track" || cls[0] === "path";
      layers.push({
        id: "road-" + cls[0], type: "line", source: "omt", "source-layer": "transportation",
        minzoom: minz, filter: ["all", notTunnel, isClass(...cls)],
        layout: { "line-cap": dashed ? "butt" : "round", "line-join": "round" },
        paint: dashed ? { "line-dasharray": [2, 1.5] } : {},
      });
    }
    return layers;
  }

  function buildStyle(s, themeName) {
    const P = palette(s, themeName);
    const style = {
      version: 8,
      name: "TopoMaps Dark",
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      // Subtle horizon haze for depth in 3D. No hillshade anywhere.
      sky: skySpec(P),
      sources: {
        omt: {
          type: "vector",
          url: "https://tiles.openfreemap.org/planet",
          attribution:
            '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
        },
        contours: {
          type: "vector",
          tiles: [contourUrl(s.contourSpacing)],
          minzoom: 7,
          maxzoom: 15,
          attribution: 'Höhendaten: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank">AWS Terrain Tiles</a>',
        },
        dem: {
          type: "raster-dem",
          encoding: "terrarium",
          tiles: [demSource.sharedDemProtocolUrl],
          tileSize: 256,
          maxzoom: 13,
        },
        // coarse elevation for 3D while navigating (far fewer tiles to load and mesh)
        "dem-lite": {
          type: "raster-dem",
          encoding: "terrarium",
          tiles: [demSource.sharedDemProtocolUrl],
          tileSize: 256,
          maxzoom: 11,
        },
        route: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        routealt: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        routejam: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        me: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        traffic: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        hiking: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        mtb: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        wmt_hiking: { type: "raster", tileSize: 256, maxzoom: 17,
          tiles: ["https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png"],
          attribution: 'Routen: <a href="https://waymarkedtrails.org" target="_blank">Waymarked Trails</a> (CC BY-SA)' },
        wmt_mtb: { type: "raster", tileSize: 256, maxzoom: 17,
          tiles: ["https://tile.waymarkedtrails.org/mtb/{z}/{x}/{y}.png"] },
        wmt_cycling: { type: "raster", tileSize: 256, maxzoom: 17,
          tiles: ["https://tile.waymarkedtrails.org/cycling/{z}/{x}/{y}.png"] },
        whitewater: { type: "geojson", data: { type: "FeatureCollection", features: [] },
          attribution: 'Wildwasser: <a href="https://rivermap.org" target="_blank">Rivermap</a> (ODbL)' },
        dest: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        stops: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        navlabel: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        exits: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        tracks: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        backcountry: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      },
      layers: [
        { id: "bg", type: "background", paint: {} },
        { id: "contour-minor", type: "line", source: "contours", "source-layer": "contours",
          filter: ["==", ["get", "level"], 0], paint: {} },
        { id: "contour-major", type: "line", source: "contours", "source-layer": "contours",
          filter: [">", ["get", "level"], 0], paint: {} },
        // woodland: faint fill + crisp edge, so clearings stand out as open gaps
        {
          id: "forest-fill", type: "fill", source: "omt", "source-layer": "landcover", minzoom: 9,
          filter: ["==", ["get", "class"], "wood"],
          layout: { visibility: s.forest ? "visible" : "none" },
          paint: { "fill-color": P.theme === "light" ? "#2f7d4a" : "#3d8b5a", "fill-opacity": ["interpolate", ["linear"], ["zoom"], 9, 0.10, 14, 0.18] },
        },
        {
          id: "forest-edge", type: "line", source: "omt", "source-layer": "landcover", minzoom: 12,
          filter: ["==", ["get", "class"], "wood"],
          layout: { visibility: s.forest ? "visible" : "none" },
          paint: { "line-color": P.theme === "light" ? "#2f7d4a" : "#5fb07c", "line-opacity": 0.45, "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.5, 16, 1.2] },
        },
        // open land inside/next to forest (meadows, grass, scrub) – the actual clearings
        {
          id: "clearing-fill", type: "fill", source: "omt", "source-layer": "landcover", minzoom: 11,
          filter: ["match", ["get", "class"], ["grass"], true, false],
          layout: { visibility: s.forest ? "visible" : "none" },
          paint: { "fill-color": P.theme === "light" ? "#d8c25a" : "#e6d27a", "fill-opacity": 0.14 },
        },
        {
          id: "water-fill", type: "fill", source: "omt", "source-layer": "water",
          filter: ["!=", ["get", "brunnel"], "tunnel"],
          layout: { visibility: s.water ? "visible" : "none" }, paint: {},
        },
        {
          id: "waterway", type: "line", source: "omt", "source-layer": "waterway",
          filter: ["all", ["!=", ["get", "brunnel"], "tunnel"],
            ["match", ["get", "class"], ["river", "canal", "stream"], true, false]],
          layout: { visibility: s.water ? "visible" : "none", "line-cap": "round", "line-join": "round" },
          paint: {
            "line-width": ["interpolate", ["exponential", 1.4], ["zoom"],
              8, ["match", ["get", "class"], "stream", 0, 0.8],
              11, ["match", ["get", "class"], "stream", 0, 1.4],
              12, ["match", ["get", "class"], "stream", 0.6, 1.6],
              16, ["match", ["get", "class"], "stream", 1.6, 5]],
          },
        },
        ...roadLayers(),
        { id: "wmt-hiking", type: "raster", source: "wmt_hiking", minzoom: 8,
          layout: { visibility: s.hiking ? "visible" : "none" }, paint: { "raster-opacity": 0.7 } },
        { id: "wmt-mtb", type: "raster", source: "wmt_mtb", minzoom: 8,
          layout: { visibility: s.mtb ? "visible" : "none" }, paint: { "raster-opacity": 0.7 } },
        { id: "wmt-cycling", type: "raster", source: "wmt_cycling", minzoom: 7,
          layout: { visibility: s.roadbike ? "visible" : "none" }, paint: { "raster-opacity": 0.7 } },
        {
          id: "roadbike-line", type: "line", source: "omt", "source-layer": "transportation", minzoom: 11,
          filter: ["all", ["==", ["get", "class"], "path"], ["==", ["get", "subclass"], "cycleway"],
            ["!=", ["get", "surface"], "unpaved"]],
          layout: { visibility: s.roadbike ? "visible" : "none", "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#3ecf8e", "line-width": ["interpolate", ["linear"], ["zoom"], 11, 1.4, 16, 4] },
        },
        {
          id: "gravel-line", type: "line", source: "omt", "source-layer": "transportation", minzoom: 10,
          filter: ["all", ["==", ["get", "surface"], "unpaved"],
            ["match", ["get", "class"], ["track", "path", "service", "minor", "tertiary", "secondary"], true, false],
            ["!", ["match", ["get", "subclass"], ["footway", "steps", "pedestrian"], true, false]]],
          layout: { visibility: s.gravel ? "visible" : "none", "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#d9a95b", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1, 16, 4] },
        },
        {
          id: "whitewater-line", type: "line", source: "whitewater",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2.5, 15, 6], "line-opacity": 0.9 },
        },
        {
          id: "hiking-line", type: "line", source: "hiking",
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.6, 16, 3.5],
            "line-dasharray": ["case", [">=", ["get", "sac"], 4], ["literal", [1.5, 1.2]], ["literal", [1, 0]]],
          },
        },
        {
          id: "mtb-line", type: "line", source: "mtb",
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.6, 16, 3.5],
            "line-offset": ["interpolate", ["linear"], ["zoom"], 12, 1.5, 16, 3.5],
            "line-dasharray": ["case", [">=", ["get", "mtb"], 4], ["literal", [3, 1.5]], ["literal", [1, 0]]],
          },
        },
        {
          id: "tracks-line", type: "line", source: "tracks",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": ["get", "color"], "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 16, 6], "line-opacity": 0.9 },
        },
        {
          id: "routealt-line", type: "line", source: "routealt",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-width": w([6, 3, 14, 7, 18, 16]), "line-opacity": 0.85 },
        },
        {
          id: "routealt-label", type: "symbol", source: "routealt", minzoom: 6,
          layout: { "symbol-placement": "line-center", "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"],
            "text-size": 13, "text-allow-overlap": true },
          paint: { "text-halo-width": 2.5 },
        },
        {
          id: "route-casing", type: "line", source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-width": w([6, 5, 14, 12, 18, 30]), "line-blur": 2 },
        },
        {
          id: "route-line", type: "line", source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-width": w([6, 2.5, 14, 6, 18, 18]) },
        },
        // traffic on the route: the affected stretch recoloured (jam orange→red by delay, closure dark red)
        {
          id: "routejam-line", type: "line", source: "routejam",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-width": w([6, 2.5, 14, 6, 18, 18]),
            "line-color": ["match", ["get", "kind"], "closure", "#9b1c1c",
              ["interpolate", ["linear"], ["get", "delay"], 0, "#f08c00", 10, "#e8590c", 20, "#e03131"]],
          },
        },
        {
          id: "backcountry-line", type: "line", source: "backcountry",
          layout: { "line-cap": "butt", "line-join": "round" },
          paint: {
            "line-color": ["match", ["get", "cls"], 0, "#9be38a", 1, "#4da3ff", 2, "#eb5757", "#a66bff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 7],
            "line-dasharray": [1.2, 0.9],
          },
        },
        {
          id: "contour-label", type: "symbol", source: "contours", "source-layer": "contours", minzoom: 11,
          filter: [">", ["get", "level"], 0],
          layout: {
            visibility: s.contourLabels ? "visible" : "none",
            "symbol-placement": "line",
            "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11, "symbol-spacing": 400, "text-padding": 10,
          },
          paint: { "text-halo-width": 1.6 },
        },
        {
          id: "road-label", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 12,
          filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary", "minor"], true, false],
          layout: {
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", NAME_KEY], ["get", "name"], ["get", "ref"]],
            "text-font": ["Noto Sans Regular"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 17, 15],
            "text-letter-spacing": 0.02, "symbol-spacing": 350,
          },
          paint: { "text-halo-width": 2 },
        },
        {
          // Road number shields: motorways blue, federal roads yellow, others white (as on German signs)
          id: "road-ref", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 7,
          filter: ["all", ["has", "ref"], ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary"], true, false]],
          layout: {
            "symbol-placement": "line", "symbol-spacing": 700,
            // "B 7;B 83" → "B 7" (one shield, the first road number)
            "text-field": ["let", "r", ["to-string", ["get", "ref"]], ["let", "i", ["index-of", ";", ["var", "r"]],
              ["case", [">", ["var", "i"], 0], ["slice", ["var", "r"], 0, ["var", "i"]], ["var", "r"]]]],
            "text-font": ["Noto Sans Bold"], "text-size": 11,
            "text-rotation-alignment": "viewport", "icon-rotation-alignment": "viewport",
            "icon-image": ["case",
              ["==", ["slice", ["get", "ref"], 0, 1], "A"], "shield-a",
              ["==", ["slice", ["get", "ref"], 0, 1], "B"], "shield-b",
              "shield-o"],
            "icon-text-fit": "both", "icon-text-fit-padding": [2, 5, 2, 5],
          },
          paint: {
            "text-color": ["case",
              ["==", ["slice", ["get", "ref"], 0, 1], "A"], "#ffffff",
              "#111111"],
          },
        },
        {
          id: "place-label", type: "symbol", source: "omt", "source-layer": "place", minzoom: 5,
          filter: placeFilter(s.placeLevel),
          layout: {
            visibility: s.placeLabels ? "visible" : "none",
            "text-field": ["coalesce", ["get", NAME_KEY], ["get", "name"]],
            "text-font": ["match", ["get", "class"], ["city"], ["literal", ["Noto Sans Bold"]], ["literal", ["Noto Sans Regular"]]],
            "text-size": ["interpolate", ["linear"], ["zoom"],
              5, ["match", ["get", "class"], "city", 12, "town", 10, 9],
              12, ["match", ["get", "class"], "city", 20, "town", 16, "village", 13, 12]],
            "text-letter-spacing": ["match", ["get", "class"], "city", 0.04, 0.02],
            "symbol-sort-key": ["get", "rank"],
            "text-padding": 6,
            "text-max-width": 8,
          },
          paint: { "text-halo-width": 2 },
        },
        {
          id: "waterway-label", type: "symbol", source: "omt", "source-layer": "waterway", minzoom: 11,
          filter: ["match", ["get", "class"], ["river", "canal"], true, false],
          layout: {
            visibility: s.water ? "visible" : "none",
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", NAME_KEY], ["get", "name"]],
            "text-font": ["Noto Sans Italic"], "text-size": 12, "symbol-spacing": 500, "text-letter-spacing": 0.05,
          },
          paint: { "text-halo-width": 1.6 },
        },
        {
          id: "outdoor-label", type: "symbol", source: "whitewater", minzoom: 10,
          layout: {
            "symbol-placement": "line", "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"],
            "text-size": 11, "symbol-spacing": 300,
          },
          paint: { "text-halo-width": 2 },
        },
        {
          id: "peak-label", type: "symbol", source: "omt", "source-layer": "mountain_peak", minzoom: 9,
          filter: ["match", ["get", "class"], ["peak", "volcano"], true, false],
          layout: {
            visibility: s.peakLabels ? "visible" : "none",
            "icon-image": "peak", "icon-size": 0.5, "icon-anchor": "bottom",
            "text-field": ["format",
              ["coalesce", ["get", NAME_KEY], ["get", "name"], ""], {},
              "\n", {},
              ["case", ["has", "ele"], ["concat", ["to-string", ["get", "ele"]], " m"], ""], { "font-scale": 0.85 }],
            "text-font": ["Noto Sans Italic"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 9, 11, 14, 13],
            "text-anchor": "top", "text-offset": [0, 0.2],
            "text-max-width": 9,
            "symbol-sort-key": ["coalesce", ["get", "rank"], 99],
            "text-optional": true,
          },
          paint: { "text-halo-width": 1.8 },
        },
        {
          id: "traffic-dot", type: "circle", source: "traffic",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 6, 14, 11],
            "circle-color": ["match", ["get", "kind"], "closure", "#c42b2b", "jam", "#e5484d", "#f29d38"],
            "circle-stroke-width": 2.5,
            "circle-pitch-alignment": "viewport",
          },
        },
        {
          id: "traffic-mark", type: "symbol", source: "traffic",
          layout: {
            "text-field": ["match", ["get", "kind"], "closure", "–", "!"],
            "text-font": ["Noto Sans Bold"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 6, 10, 14, 16],
            "text-allow-overlap": true, "text-ignore-placement": true,
          },
          paint: { "text-color": "#ffffff" },
        },
        {
          id: "exit-dot", type: "circle", source: "exits", minzoom: 9,
          paint: { "circle-radius": 4, "circle-stroke-width": 2 },
        },
        {
          // Exits as small blue signs, like the ones at the motorway
          id: "exit-label", type: "symbol", source: "exits", minzoom: 10,
          layout: {
            "text-field": ["get", "text"], "text-font": ["Noto Sans Bold"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 10, 11, 16, 14],
            "text-anchor": "left", "text-offset": [1.1, 0], "text-max-width": 14,
            "text-pitch-alignment": "viewport", "text-rotation-alignment": "viewport",
            "icon-image": "sign-exit", "icon-text-fit": "both", "icon-text-fit-padding": [3, 6, 3, 6],
            "icon-anchor": "left", "icon-offset": [14, 0], "icon-pitch-alignment": "viewport",
            "symbol-sort-key": 1, "text-padding": 4,
          },
          paint: { "text-color": "#ffffff" },
        },
        {
          id: "nav-label", type: "symbol", source: "navlabel",
          layout: {
            "text-field": ["get", "text"], "text-font": ["Noto Sans Bold"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 12, 14, 17, 17],
            "text-anchor": "bottom", "text-offset": [0, -0.8], "text-max-width": 12,
            "text-allow-overlap": true, "text-ignore-placement": true,
            "text-pitch-alignment": "viewport", "text-rotation-alignment": "viewport",
          },
          paint: { "text-halo-width": 3 },
        },
        {
          id: "stop-dot", type: "circle", source: "stops",
          paint: { "circle-radius": 11, "circle-stroke-width": 2.5 },
        },
        {
          id: "stop-num", type: "symbol", source: "stops",
          layout: { "text-field": ["to-string", ["get", "n"]], "text-font": ["Noto Sans Bold"], "text-size": 12,
            "text-allow-overlap": true, "text-ignore-placement": true },
          paint: {},
        },
        {
          id: "dest-pin", type: "symbol", source: "dest",
          layout: {
            "icon-image": "pin", "icon-size": 0.5, "icon-anchor": "bottom",
            "icon-allow-overlap": true, "icon-ignore-placement": true,
          },
        },
        { id: "me-accuracy", type: "circle", source: "me",
          paint: { "circle-opacity": 0.08, "circle-radius": ["get", "accPx"],
                   "circle-pitch-alignment": "map" } },
      ],
    };
    const dyn = dynamicPaint(s, P);
    for (const l of style.layers) if (dyn[l.id]) Object.assign(l.paint, dyn[l.id]);
    return style;
  }

  // Apply changed settings to a live map without reloading the style.
  function applySettings(map, s, prev, themeName) {
    const P = palette(s, themeName);
    const dyn = dynamicPaint(s, P);
    for (const id in dyn) {
      if (!map.getLayer(id)) continue;
      for (const k in dyn[id]) map.setPaintProperty(id, k, dyn[id][k]);
    }
    if (map.setSky) map.setSky(skySpec(P));
    if (map.getLayer("contour-label")) map.setLayoutProperty("contour-label", "visibility", s.contourLabels ? "visible" : "none");
    for (const [id, key] of [["gravel-line", "gravel"], ["roadbike-line", "roadbike"],
      ["wmt-hiking", "hiking"], ["wmt-mtb", "mtb"], ["wmt-cycling", "roadbike"]]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", s[key] ? "visible" : "none");
    }
    for (const id of ["forest-fill", "forest-edge", "clearing-fill"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", s.forest ? "visible" : "none");
    }
    for (const id of ["water-fill", "waterway", "waterway-label"]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", s.water ? "visible" : "none");
    }
    if (map.getLayer("peak-label")) map.setLayoutProperty("peak-label", "visibility", s.peakLabels ? "visible" : "none");
    if (!map.hasImage("peak")) map.addImage("peak", peakImage(), { pixelRatio: 2, sdf: true });
    if (map.getLayer("place-label")) {
      map.setLayoutProperty("place-label", "visibility", s.placeLabels ? "visible" : "none");
      map.setFilter("place-label", placeFilter(s.placeLevel));
    }
    if (!prev || prev.contourSpacing !== s.contourSpacing) {
      const src = map.getSource("contours");
      if (src && src.setTiles) src.setTiles([contourUrl(s.contourSpacing)]);
    }
    addSigns(map);
    applySnow(map, s, P);
    applySlope(map, s, prev);
    const pin = pinImage(P);
    if (map.hasImage("pin")) map.updateImage("pin", pin); else map.addImage("pin", pin, { pixelRatio: 2 });
    const img = puckImage(P);
    if (map.hasImage("puck")) map.updateImage("puck", img); else map.addImage("puck", img, { pixelRatio: 2 });
    return P;
  }

  // Small summit triangle (SDF so it takes the theme colour)
  function peakImage() {
    const w = 28, h = 24, c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.beginPath(); g.moveTo(w / 2, 3); g.lineTo(w - 4, h - 3); g.lineTo(4, h - 3); g.closePath();
    g.fillStyle = "#000"; g.fill();
    return g.getImageData(0, 0, w, h);
  }

  // Stretchable sign backgrounds for icon-text-fit
  function signImage(fill, stroke) {
    const w = 40, h = 28, r = 6, c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.beginPath();
    g.moveTo(r, 1); g.lineTo(w - r, 1); g.quadraticCurveTo(w - 1, 1, w - 1, r);
    g.lineTo(w - 1, h - r); g.quadraticCurveTo(w - 1, h - 1, w - r, h - 1);
    g.lineTo(r, h - 1); g.quadraticCurveTo(1, h - 1, 1, h - r);
    g.lineTo(1, r); g.quadraticCurveTo(1, 1, r, 1); g.closePath();
    g.fillStyle = fill; g.fill();
    g.lineWidth = 2; g.strokeStyle = stroke; g.stroke();
    return { data: g.getImageData(0, 0, w, h),
      opts: { pixelRatio: 2, stretchX: [[r + 2, w - r - 2]], stretchY: [[r + 2, h - r - 2]], content: [r, r - 2, w - r, h - r + 2] } };
  }
  const SIGNS = {
    "shield-a": ["#1f5fbf", "#ffffff"],
    "shield-b": ["#f6c400", "#111111"],
    "shield-o": ["#ffffff", "#333333"],
    "sign-exit": ["#1f5fbf", "#ffffff"],
  };
  function addSigns(map) {
    for (const id in SIGNS) {
      if (map.hasImage(id)) continue;
      const im = signImage(...SIGNS[id]);
      map.addImage(id, im.data, im.opts);
    }
  }

  // Destination pin in the accent colour
  function pinImage(P) {
    const w = 64, h = 84, c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.beginPath();
    g.moveTo(w / 2, h - 3);
    g.bezierCurveTo(w / 2 - 6, h - 24, 4, 46, 4, 30);
    g.arc(w / 2, 30, w / 2 - 4, Math.PI, 0);
    g.bezierCurveTo(w - 4, 46, w / 2 + 6, h - 24, w / 2, h - 3);
    g.closePath();
    g.fillStyle = P.route; g.fill();
    g.lineWidth = 4; g.strokeStyle = P.puckStroke; g.stroke();
    g.beginPath(); g.arc(w / 2, 30, 9, 0, Math.PI * 2); g.fillStyle = P.puckStroke; g.fill();
    return g.getImageData(0, 0, w, h);
  }

  // Location puck drawn on a canvas (no external images needed)
  function puckImage(P) {
    const s = 96, c = document.createElement("canvas");
    c.width = c.height = s;
    const g = c.getContext("2d");
    g.translate(s / 2, s / 2);
    g.beginPath(); g.arc(0, 0, 30, 0, Math.PI * 2); g.fillStyle = rgba(hexRgb(P.route), 0.2); g.fill();
    // softly rounded arrow: curved tip, round back corners, gentle notch
    g.beginPath();
    g.moveTo(-4, -26);
    g.quadraticCurveTo(0, -33, 4, -26);
    g.lineTo(19, 15);
    g.quadraticCurveTo(22, 24, 13, 20);
    g.quadraticCurveTo(0, 12, -13, 20);
    g.quadraticCurveTo(-22, 24, -19, 15);
    g.closePath();
    g.lineJoin = "round";
    g.fillStyle = P.route; g.fill();
    g.lineWidth = 4; g.strokeStyle = P.puckStroke; g.stroke();
    return g.getImageData(0, 0, s, s);
  }

  window.TopoStyle = { buildStyle, applySettings, puckImage, peakImage, pinImage, addSigns, palette, loadSettings, saveSettings, DEFAULTS, ACCENTS };
})();
