// TopoMaps dark style: contour lines + roads only, optional 3D terrain (no hillshade).
// Roads: OpenFreeMap (OpenMapTiles schema). Elevation: AWS Terrain Tiles (Terrarium), contours generated client-side.
(function () {
  "use strict";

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

  const C = {
    bg: "#0b0f12",
    contour: [110, 168, 158],
    contourMajor: [130, 200, 186],
    contourLabel: "#7fa8a0",
    motorway: "#f2a25c",
    trunk: "#f0c88a",
    primary: "#efe6d4",
    secondary: "#c9c2b4",
    tertiary: "#a39e94",
    minor: "#7c7a75",
    service: "#55575a",
    track: "#6b5f4d",
    casing: "#0b0f12",
    label: "#d9dfdb",
    labelHalo: "#0b0f12",
    route: "#46d6c4",
    routeCasing: "#0d4b44",
  };

  // ---------- user settings ----------
  const DEFAULTS = {
    contourWidth: 1,      // multiplier
    contourOpacity: 1,    // multiplier
    contourSpacing: 1,    // 0.5 fine, 1 normal, 2 coarse
    contourLabels: true,
    roadWidth: 1,         // multiplier
    nav3d: true,          // 3D while navigating
    exaggeration: 1.5,    // terrain exaggeration
  };
  const KEY = "topo.settings.v1";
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
    [["path"], C.track, [13, 0.6, 18, 2], 13],
    [["track"], C.track, [12, 0.6, 18, 2.5], 12],
    [["service"], C.service, [13, 0.6, 18, 5], 13],
    [["minor"], C.minor, [12, 0.5, 14, 1.4, 18, 10], 11],
    [["tertiary"], C.tertiary, [10, 0.6, 14, 2.4, 18, 14], 9],
    [["secondary"], C.secondary, [8, 0.6, 14, 3, 18, 18], 8],
    [["primary"], C.primary, [7, 0.7, 14, 3.6, 18, 22], 6],
    [["trunk"], C.trunk, [5, 0.6, 14, 4.2, 18, 24], 5],
    [["motorway"], C.motorway, [4, 0.6, 14, 4.8, 18, 28], 4],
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

  // Paint values that depend on settings
  function dynamicPaint(s) {
    const p = {
      "contour-minor": {
        "line-color": rgba(C.contour, 0.22 * s.contourOpacity),
        "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.4 * s.contourWidth, 15, 0.9 * s.contourWidth],
      },
      "contour-major": {
        "line-color": rgba(C.contourMajor, 0.55 * s.contourOpacity),
        "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5 * s.contourWidth, 15, 1.4 * s.contourWidth],
      },
      "road-tunnel": { "line-width": w([11, 0.6, 18, 10], s.roadWidth) },
    };
    for (const [cls, , stops] of ROADS) p["road-" + cls[0]] = { "line-width": w(stops, s.roadWidth) };
    for (const [cls, , stops] of ROADS.slice(4)) p["case-" + cls[0]] = { "line-width": w(casingStops(stops), s.roadWidth) };
    return p;
  }

  function roadLayers() {
    const layers = [{
      id: "road-tunnel", type: "line", source: "omt", "source-layer": "transportation", minzoom: 11,
      filter: ["all", isTunnel, isClass("motorway", "trunk", "primary", "secondary", "tertiary", "minor")],
      paint: { "line-color": C.minor, "line-opacity": 0.35, "line-dasharray": [2, 2] },
    }];
    for (const [cls, , , minz] of ROADS.slice(4)) {
      layers.push({
        id: "case-" + cls[0], type: "line", source: "omt", "source-layer": "transportation",
        minzoom: Math.max(minz, 10), filter: ["all", notTunnel, isClass(...cls)],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": C.casing },
      });
    }
    for (const [cls, color, , minz] of ROADS) {
      const dashed = cls[0] === "track" || cls[0] === "path";
      layers.push({
        id: "road-" + cls[0], type: "line", source: "omt", "source-layer": "transportation",
        minzoom: minz, filter: ["all", notTunnel, isClass(...cls)],
        layout: { "line-cap": dashed ? "butt" : "round", "line-join": "round" },
        paint: Object.assign({ "line-color": color }, dashed ? { "line-dasharray": [2, 1.5] } : {}),
      });
    }
    return layers;
  }

  function buildStyle(s) {
    const style = {
      version: 8,
      name: "TopoMaps Dark",
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      // Subtle horizon haze for depth in 3D. No hillshade anywhere.
      sky: {
        "sky-color": "#0b0f12",
        "horizon-color": "#132322",
        "fog-color": "#0b0f12",
        "sky-horizon-blend": 0.6,
        "horizon-fog-blend": 0.7,
        "fog-ground-blend": 0.75,
        "atmosphere-blend": 0,
      },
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
        route: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        me: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": C.bg } },
        { id: "contour-minor", type: "line", source: "contours", "source-layer": "contours",
          filter: ["==", ["get", "level"], 0], paint: {} },
        { id: "contour-major", type: "line", source: "contours", "source-layer": "contours",
          filter: [">", ["get", "level"], 0], paint: {} },
        ...roadLayers(),
        {
          id: "route-casing", type: "line", source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": C.routeCasing, "line-width": w([6, 5, 14, 12, 18, 30]), "line-blur": 2 },
        },
        {
          id: "route-line", type: "line", source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": C.route, "line-width": w([6, 2.5, 14, 6, 18, 18]) },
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
          paint: { "text-color": C.contourLabel, "text-halo-color": C.bg, "text-halo-width": 1.6 },
        },
        {
          id: "road-label", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 12,
          filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary", "minor"], true, false],
          layout: {
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", "name:de"], ["get", "name"], ["get", "ref"]],
            "text-font": ["Noto Sans Regular"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 17, 15],
            "text-letter-spacing": 0.02, "symbol-spacing": 350,
          },
          paint: { "text-color": C.label, "text-halo-color": C.labelHalo, "text-halo-width": 2 },
        },
        {
          id: "road-ref", type: "symbol", source: "omt", "source-layer": "transportation_name", minzoom: 7,
          filter: ["all", ["has", "ref"], ["match", ["get", "class"], ["motorway", "trunk", "primary"], true, false]],
          layout: {
            "symbol-placement": "line", "text-field": ["get", "ref"], "text-font": ["Noto Sans Bold"],
            "text-size": 11, "symbol-spacing": 600, "text-rotation-alignment": "viewport",
          },
          paint: { "text-color": "#1a1208", "text-halo-color": C.motorway, "text-halo-width": 3 },
        },
        { id: "me-accuracy", type: "circle", source: "me",
          paint: { "circle-color": C.route, "circle-opacity": 0.08, "circle-radius": ["get", "accPx"],
                   "circle-pitch-alignment": "map" } },
        {
          id: "me", type: "symbol", source: "me",
          layout: {
            "icon-image": "puck", "icon-size": 0.5, "icon-rotate": ["get", "bearing"],
            "icon-rotation-alignment": "map", "icon-pitch-alignment": "map",
            "icon-allow-overlap": true, "icon-ignore-placement": true,
          },
        },
      ],
    };
    const dyn = dynamicPaint(s);
    for (const l of style.layers) if (dyn[l.id]) Object.assign(l.paint, dyn[l.id]);
    return style;
  }

  // Apply changed settings to a live map without reloading the style.
  function applySettings(map, s, prev) {
    const dyn = dynamicPaint(s);
    for (const id in dyn) {
      if (!map.getLayer(id)) continue;
      for (const k in dyn[id]) map.setPaintProperty(id, k, dyn[id][k]);
    }
    if (map.getLayer("contour-label")) map.setLayoutProperty("contour-label", "visibility", s.contourLabels ? "visible" : "none");
    if (!prev || prev.contourSpacing !== s.contourSpacing) {
      const src = map.getSource("contours");
      if (src && src.setTiles) src.setTiles([contourUrl(s.contourSpacing)]);
    }
  }

  // Location puck drawn on a canvas (no external images needed)
  function puckImage() {
    const s = 96, c = document.createElement("canvas");
    c.width = c.height = s;
    const g = c.getContext("2d");
    g.translate(s / 2, s / 2);
    g.beginPath(); g.arc(0, 0, 30, 0, Math.PI * 2); g.fillStyle = "rgba(70,214,196,0.18)"; g.fill();
    g.beginPath(); g.moveTo(0, -30); g.lineTo(20, 22); g.lineTo(0, 12); g.lineTo(-20, 22); g.closePath();
    g.fillStyle = C.route; g.fill();
    g.lineWidth = 4; g.strokeStyle = "#062420"; g.stroke();
    return g.getImageData(0, 0, s, s);
  }

  window.TopoStyle = { buildStyle, applySettings, puckImage, loadSettings, saveSettings, DEFAULTS, colors: C };
})();
