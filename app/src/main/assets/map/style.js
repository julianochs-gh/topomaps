// TopoMaps dark style: contour lines + roads only.
// Roads: OpenFreeMap (OpenMapTiles schema). Elevation: AWS Terrain Tiles (Terrarium), contours generated client-side.
(function () {
  "use strict";

  const DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";

  const demSource = new mlcontour.DemSource({
    url: DEM_URL,
    encoding: "terrarium",
    maxzoom: 13,
    worker: true,
    cacheSize: 120,
    timeoutMs: 10000,
  });
  demSource.setupMaplibre(maplibregl);

  const C = {
    bg: "#0b0f12",
    contourMinor: "rgba(110, 168, 158, 0.22)",
    contourMajor: "rgba(130, 200, 186, 0.55)",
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

  const isClass = (...cls) => ["match", ["get", "class"], cls, true, false];
  const notTunnel = ["!=", ["get", "brunnel"], "tunnel"];
  const isTunnel = ["==", ["get", "brunnel"], "tunnel"];
  const w = (stops) => ["interpolate", ["exponential", 1.6], ["zoom"], ...stops];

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

  function roadLayers() {
    const layers = [];
    // tunnels, faint
    layers.push({
      id: "road-tunnel",
      type: "line",
      source: "omt",
      "source-layer": "transportation",
      minzoom: 11,
      filter: ["all", isTunnel, isClass("motorway", "trunk", "primary", "secondary", "tertiary", "minor")],
      paint: { "line-color": C.minor, "line-opacity": 0.35, "line-width": w([11, 0.6, 18, 10]), "line-dasharray": [2, 2] },
    });
    // casings for major roads (gives the "engraved" look)
    for (const [cls, , stops, minz] of ROADS.slice(4)) {
      layers.push({
        id: "case-" + cls[0],
        type: "line",
        source: "omt",
        "source-layer": "transportation",
        minzoom: Math.max(minz, 10),
        filter: ["all", notTunnel, isClass(...cls)],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": C.casing,
          "line-width": w(stops.map((v, i) => (i % 2 ? v + 2.5 : v))),
        },
      });
    }
    for (const [cls, color, stops, minz] of ROADS) {
      const dashed = cls[0] === "track" || cls[0] === "path";
      layers.push({
        id: "road-" + cls[0],
        type: "line",
        source: "omt",
        "source-layer": "transportation",
        minzoom: minz,
        filter: ["all", notTunnel, isClass(...cls)],
        layout: { "line-cap": dashed ? "butt" : "round", "line-join": "round" },
        paint: Object.assign(
          { "line-color": color, "line-width": w(stops) },
          dashed ? { "line-dasharray": [2, 1.5] } : {}
        ),
      });
    }
    return layers;
  }

  function buildStyle() {
    return {
      version: 8,
      name: "TopoMaps Dark",
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      sources: {
        omt: {
          type: "vector",
          url: "https://tiles.openfreemap.org/planet",
          attribution:
            '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
        },
        contours: {
          type: "vector",
          tiles: [
            demSource.contourProtocolUrl({
              multiplier: 1,
              thresholds: {
                7: [500, 1000],
                8: [200, 1000],
                9: [100, 500],
                10: [100, 500],
                11: [50, 250],
                12: [20, 100],
                13: [20, 100],
                14: [10, 50],
                15: [10, 50],
              },
              elevationKey: "ele",
              levelKey: "level",
              contourLayer: "contours",
              extent: 4096,
              buffer: 1,
            }),
          ],
          minzoom: 7,
          maxzoom: 15,
          attribution: 'Höhendaten: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank">Mapzen/AWS Terrain Tiles</a>',
        },
        route: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
        me: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      },
      layers: [
        { id: "bg", type: "background", paint: { "background-color": C.bg } },
        {
          id: "contour-minor",
          type: "line",
          source: "contours",
          "source-layer": "contours",
          filter: ["==", ["get", "level"], 0],
          paint: {
            "line-color": C.contourMinor,
            "line-width": ["interpolate", ["linear"], ["zoom"], 9, 0.4, 15, 0.9],
          },
        },
        {
          id: "contour-major",
          type: "line",
          source: "contours",
          "source-layer": "contours",
          filter: [">", ["get", "level"], 0],
          paint: {
            "line-color": C.contourMajor,
            "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 15, 1.4],
          },
        },
        ...roadLayers(),
        {
          id: "route-casing",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": C.routeCasing, "line-width": w([6, 5, 14, 12, 18, 30]), "line-blur": 2 },
        },
        {
          id: "route-line",
          type: "line",
          source: "route",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": C.route, "line-width": w([6, 2.5, 14, 6, 18, 18]) },
        },
        {
          id: "contour-label",
          type: "symbol",
          source: "contours",
          "source-layer": "contours",
          minzoom: 11,
          filter: [">", ["get", "level"], 0],
          layout: {
            "symbol-placement": "line",
            "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
            "text-font": ["Noto Sans Regular"],
            "text-size": 11,
            "symbol-spacing": 400,
            "text-padding": 10,
          },
          paint: { "text-color": C.contourLabel, "text-halo-color": C.bg, "text-halo-width": 1.6 },
        },
        {
          id: "road-label",
          type: "symbol",
          source: "omt",
          "source-layer": "transportation_name",
          minzoom: 12,
          filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary", "minor"], true, false],
          layout: {
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", "name:de"], ["get", "name"], ["get", "ref"]],
            "text-font": ["Noto Sans Regular"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 17, 15],
            "text-letter-spacing": 0.02,
            "symbol-spacing": 350,
          },
          paint: { "text-color": C.label, "text-halo-color": C.labelHalo, "text-halo-width": 2 },
        },
        {
          id: "road-ref",
          type: "symbol",
          source: "omt",
          "source-layer": "transportation_name",
          minzoom: 7,
          filter: ["all", ["has", "ref"], ["match", ["get", "class"], ["motorway", "trunk", "primary"], true, false]],
          layout: {
            "symbol-placement": "line",
            "text-field": ["get", "ref"],
            "text-font": ["Noto Sans Bold"],
            "text-size": 11,
            "symbol-spacing": 600,
            "text-rotation-alignment": "viewport",
          },
          paint: { "text-color": "#1a1208", "text-halo-color": C.motorway, "text-halo-width": 3 },
        },
        {
          id: "me-accuracy",
          type: "circle",
          source: "me",
          paint: { "circle-color": C.route, "circle-opacity": 0.08, "circle-radius": ["get", "accPx"] },
        },
        {
          id: "me",
          type: "symbol",
          source: "me",
          layout: {
            "icon-image": "puck",
            "icon-size": 0.5,
            "icon-rotate": ["get", "bearing"],
            "icon-rotation-alignment": "map",
            "icon-pitch-alignment": "map",
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        },
      ],
    };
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

  window.TopoStyle = { buildStyle, puckImage, colors: C };
})();
