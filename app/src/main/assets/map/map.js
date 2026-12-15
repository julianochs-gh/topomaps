(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const CAR = params.get("mode") === "car";
  const root = document.documentElement;
  if (CAR) root.classList.add("car");

  const N = window.TopoNav;
  const S = window.TopoStyle;
  const $ = (id) => document.getElementById(id);
  const bridge = window.TopoBridge || null; // Android JavascriptInterface (optional)

  let settings = S.loadSettings();
  // one-time switch to the new default: day/night by the sun
  if (!settings.sunThemeV1) { settings.theme = "auto"; settings.sunThemeV1 = 1; S.saveSettings(settings); }
  let carDark = null; // set by Android Auto (day/night), null = follow the system
  const mqDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  // Sun altitude in degrees (NOAA approximation, good to ~1°)
  function sunAltitude(date, lat, lon) {
    const r = Math.PI / 180, n = date.getTime() / 864e5 + 2440587.5 - 2451545.0;
    const L = (280.46 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * r;
    const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, eps = (23.439 - 4e-7 * n) * r;
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
    const gmst = ((18.697374558 + 24.06570982441908 * n) % 24) * 15;
    const H = (gmst + lon) * r - ra;
    return Math.asin(Math.sin(lat * r) * Math.sin(dec) + Math.cos(lat * r) * Math.cos(dec) * Math.cos(H)) / r;
  }
  function sunTheme() {
    let c = [10, 51];
    try { c = (state.me && state.me.coord) || map.getCenter().toArray(); } catch (e) { /* before the map exists */ }
    return sunAltitude(new Date(), c[1], c[0]) > -3 ? "light" : "dark"; // dark from a little after sunset
  }
  function themeName() {
    // Android Auto: by default day/night follows sunrise and sunset at the car's position
    if (CAR && (settings.carTheme || "sun") === "sun") return sunTheme();
    if (settings.theme === "light" || settings.theme === "dark") return settings.theme;
    // "Auto": light while the sun is up at your position, dark after sunset
    return sunTheme();
  }
  function applyUiTheme() {
    const P = S.palette(settings, themeName());
    root.dataset.theme = P.theme;
    root.style.setProperty("--accent", P.accent);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", P.bg);
    if (bridge && bridge.onTheme) bridge.onTheme(P.accent, P.theme === "dark");
  }
  applyUiTheme();

  // ---------------- Map ----------------
  const map = new maplibregl.Map({
    container: "map",
    style: S.buildStyle(settings, themeName()),
    center: [10.45, 51.16],
    zoom: 6,
    maxPitch: 80,
    // Fewer pixels to render = less GPU work and battery; car screens are low-DPI anyway
    pixelRatio: Math.min(window.devicePixelRatio || 1, CAR ? 1.25 : 2),
    attributionControl: false,
    fadeDuration: 150,
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 110 }), CAR ? "bottom-right" : "top-left");
  if (!CAR) map.addControl(new maplibregl.NavigationControl({ showZoom: false, visualizePitch: true }), "top-right");
  map.on("styleimagemissing", (e) => {
    if (e.id === "puck" && !map.hasImage("puck")) map.addImage("puck", S.puckImage(S.palette(settings, themeName())), { pixelRatio: 2 });
    if ((e.id.startsWith("shield-") || e.id === "sign-exit")) S.addSigns(map);
    if (e.id === "pin" && !map.hasImage("pin")) map.addImage("pin", S.pinImage(S.palette(settings, themeName())), { pixelRatio: 2 });
    if (e.id === "peak" && !map.hasImage("peak")) map.addImage("peak", S.peakImage(), { pixelRatio: 2, sdf: true });
  });

  const state = {
    me: null,          // {coord:[lon,lat], bearing, speed, acc}
    follow: true,
    navigating: false,
    view3d: false,     // 3D while browsing (toggle button)
    styleReady: false,
    route: null,
    tracker: null,
    dest: null,
    lastReroute: 0,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    firstFix: true,
    loc: null,         // last tracker result (seg, along, maxspeed …)
    traffic: [],
    trafficTimer: 0,
    trafficText: "",
    userZoomUntil: 0,  // manual zoom during navigation is kept for a while
    stops: [],         // waypoints between start and destination
    start: null,       // null = my location, otherwise a place
    pick: null,        // route planner: which entry the search fills ({index} or {add:true})
  };

  // ---------------- History & favourites ----------------
  const PKEY = "topo.places.v1";
  function loadPlaces() {
    try {
      const p = JSON.parse(localStorage.getItem(PKEY) || "{}");
      return { fav: Array.isArray(p.fav) ? p.fav : [], hist: Array.isArray(p.hist) ? p.hist : [] };
    } catch (e) { return { fav: [], hist: [] }; }
  }
  let places = loadPlaces();
  const cleanPlace = (p) => ({ name: String(p.name || "Ort"), sub: String(p.sub || ""), coord: [+p.coord[0], +p.coord[1]] });
  const samePlace = (a, b) => Math.abs(a.coord[0] - b.coord[0]) < 1e-4 && Math.abs(a.coord[1] - b.coord[1]) < 1e-4;
  function pushPlaces() {
    if (bridge && bridge.onPlaces) bridge.onPlaces(JSON.stringify(Object.assign({ routes: loadRoutes() }, places)));
  }
  function savePlaces() {
    try { localStorage.setItem(PKEY, JSON.stringify(places)); } catch (e) { /* ignore */ }
    pushPlaces();
  }
  // Saved routes: the whole plan (start, stops, destination, travel mode) under a name
  const RKEY = "topo.routes.v1";
  function loadRoutes() {
    try { const a = JSON.parse(localStorage.getItem(RKEY) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function saveRoutes(list) {
    try { localStorage.setItem(RKEY, JSON.stringify(list)); } catch (e) { toast("Speicher voll"); }
    pushPlaces();
  }
  const slim = (p) => (p.me ? { me: true, name: "Mein Standort" } : { name: p.name, sub: p.sub || "", coord: [+p.coord[0], +p.coord[1]] });

  function addHistory(p) {
    places.hist = [cleanPlace(p), ...places.hist.filter((x) => !samePlace(x, p))].slice(0, 15);
    savePlaces();
  }
  const isFav = (p) => places.fav.some((x) => samePlace(x, p));
  function toggleFav(p) {
    if (isFav(p)) places.fav = places.fav.filter((x) => !samePlace(x, p));
    else places.fav = [cleanPlace(p), ...places.fav].slice(0, 30);
    savePlaces();
  }

  const mPerPx = (lat, z) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * Math.pow(2, z));

  // ---------------- 3D ----------------
  // Terrain mesh is expensive: in Android Auto only when explicitly enabled (the tilt stays either way)
  // Terrain mesh: off in the car (unless asked for) and in the light navigation mode – the view is
  // still tilted, but flat: no camera inside a hill, and much less work per frame
  // Light navigation: coarse terrain, switched on only once the camera has arrived (so it never ends up inside a hill)
  const want3d = () => (CAR && !settings.carTerrain ? false
    : state.navigating ? settings.nav3d && (!settings.navLite || state.navTerrainOk) : state.view3d);

  function applyTerrain() {
    const on = want3d();
    const b = $("btn-3d");
    if (b && state.navigating) { b.setAttribute("aria-pressed", settings.nav3d ? "true" : "false"); }
    if (b && !state.navigating) b.setAttribute("aria-pressed", on ? "true" : "false");
    if (!state.styleReady) return;
    try {
      const lite = state.navigating && settings.navLite && map.getSource("dem-lite");
      map.setTerrain(on ? { source: lite ? "dem-lite" : "dem", exaggeration: settings.exaggeration } : null);
    } catch (e) { console.warn("terrain", e); }
    applySky(on || (state.navigating && settings.nav3d));
    if (state.navigating && settings.navLite && settings.nav3d && !state.navTerrainOk && !CAR) settleNavCamera();
  }

  // Fog towards the horizon: the 3D effect stays close by, the distance fades into the background
  function applySky(on) {
    if (!map.setSky) return;
    try {
      const bg = S.palette(settings, themeName()).bg;
      map.setSky(on ? {
        "sky-color": bg, "horizon-color": bg, "fog-color": bg,
        "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.9, "fog-ground-blend": settings.navLite && state.navigating ? 0.35 : 0.7,
        "atmosphere-blend": 0,
      } : {});
    } catch (e) { /* older engine */ }
  }

  function targetPitch() {
    // 3D off = top-down view; light mode keeps the horizon closer (far fewer tiles at the edge of view)
    if (state.navigating) return settings.nav3d ? (settings.navLite ? Math.min(settings.navPitch, 55) : settings.navPitch) : 0;
    return state.view3d ? settings.browsePitch : 0;
  }

  // ---------------- drawing ----------------
  // Position arrow: a DOM marker, moved every frame without re-processing map data
  const puckEl = document.createElement("div");
  puckEl.className = "puck";
  puckEl.innerHTML = '<svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" class="halo"/><path d="M32 6 L52 54 L32 43 L12 54 Z" class="arrow"/></svg>';
  const puck = new maplibregl.Marker({ element: puckEl, rotationAlignment: "map", pitchAlignment: "map" });
  let puckAdded = false;

  function drawMe() {
    if (!state.me) return;
    const src = map.getSource("me");
    if (src) {
      const lat = state.me.coord[1];
      src.setData({
        type: "Feature",
        geometry: { type: "Point", coordinates: state.me.coord },
        properties: { bearing: 0, accPx: Math.min(200, (state.me.acc || 0) / mPerPx(lat, map.getZoom())) },
      });
    }
    if (!puckAdded) { puck.setLngLat(state.me.coord).setRotation(state.me.bearing || 0).addTo(map); puckAdded = true; }
  }

  // Name of the road at the next maneuver, placed at that point on the map
  function setManeuverLabel(coord, text) {
    const src = map.getSource("navlabel");
    if (!src) return;
    src.setData(coord && text ? { type: "Feature", geometry: { type: "Point", coordinates: coord }, properties: { text } }
                              : { type: "FeatureCollection", features: [] });
  }
  let lastLabelStep = null;
  function labelForStep(step) {
    if (!step || step.type === "arrive" || step === lastLabelStep) return;
    lastLabelStep = step;
    const r = state.route;
    if (!r || !r.cum) return;
    let i = 0;
    while (i < r.cum.length - 1 && r.cum[i] < step.at) i++;
    const name = step.type === "off ramp" && step.exits ? `Ausfahrt ${step.exits}${step.name ? " · " + step.name : ""}` : (step.name || step.ref || "");
    setManeuverLabel(r.coords[i], name);
  }

  // Motorway exits along the current route (only those still ahead are shown)
  let exitList = [], exitRoute = null, exitShownFrom = -1;
  function setExits(list) {
    exitList = list;
    exitShownFrom = -1;
    renderExits(true);
  }
  function renderExits(force) {
    const src = map.getSource("exits");
    if (!src) return;
    const a = state.loc ? state.loc.along : 0;
    const passed = exitList.filter((x) => x.along <= a - 20).length;
    if (!force && passed === exitShownFrom) return;
    exitShownFrom = passed;
    src.setData(TopoExits.geojson(exitList, a));
  }
  function loadExits() {
    const r = state.route;
    exitRoute = r;
    setExits([]);
    if (!r || !r.cum || (!CAR && r.mode !== "car")) return;
    TopoExits.forRoute(r, (partial) => { if (state.route === r) setExits(partial); });
  }

  // ---- route alternatives (preview only) ----
  function renderAlts() {
    const alts = state.navigating ? [] : state.alts || [];
    const src = map.getSource("routealt");
    const best = alts.length ? Math.min(...alts.map((a) => a.duration)) : 0;
    const diff = (a) => (a.duration - best < 60 ? "schnellste" : "+" + N.fmtDur(a.duration - best));
    if (src) src.setData({ type: "FeatureCollection", features: alts.map((a, i) => ({ a, i })).filter((x) => x.i !== state.altIdx)
      .map(({ a, i }) => ({ type: "Feature", properties: { idx: i, label: diff(a) }, geometry: { type: "LineString", coordinates: a.coords } })) });
    if (CAR) return;
    const box = $("s-alts");
    box.innerHTML = "";
    if (alts.length > 1) {
      alts.forEach((a, i) => {
        const b = document.createElement("button"); b.type = "button";
        b.className = i === state.altIdx ? "on" : "";
        const t = document.createElement("b"); t.textContent = N.fmtDur(a.duration);
        const d = document.createElement("span");
        const viaFerry = a.ferry || (a.steps && a.steps.some((st) => st.ferry));
        const fname = a.ferryName || (viaFerry && (a.steps.find((st) => st.ferry) || {}).name) || "";
        d.textContent = `${viaFerry ? "⛴ " + (fname || "Fähre") + " · " : ""}${N.fmtDist(a.distance)} · ${diff(a)}`;
        b.append(t, d);
        b.addEventListener("click", () => selectAlt(i));
        box.appendChild(b);
      });
    }
    if (state.altsPending && !state.navigating) {
      const w = document.createElement("div"); w.className = "alts-wait";
      w.textContent = alts.length > 1 ? "weitere Routen / Fähren werden gesucht …" : "Alternativen und Fähren werden gesucht …";
      box.appendChild(w);
    }
    box.hidden = (alts.length < 2 && !state.altsPending) || state.navigating;
  }
  function selectAlt(i) {
    if (!state.alts || !state.alts[i]) return;
    state.altIdx = i;
    const r = state.alts[i];
    state.route = r;
    setRouteLine(r.coords);
    renderAlts();
    loadExits();
    clearTraffic(); refreshTraffic();
    $("s-sub").textContent = `${N.fmtDist(r.distance)} · ${N.fmtDur(r.duration)}` + (state.dest && state.dest.sub ? ` · ${state.dest.sub}` : "");
  }

  function setDestPin(coord) {
    const src = map.getSource("dest");
    if (!src) return;
    src.setData(coord ? { type: "Feature", geometry: { type: "Point", coordinates: coord }, properties: {} }
                      : { type: "FeatureCollection", features: [] });
  }

  function setRouteLine(coords) {
    const src = map.getSource("route");
    if (!src) return;
    src.setData(coords ? { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} }
                       : { type: "FeatureCollection", features: [] });
  }

  // Padding that keeps the arrow in the lower third while navigating
  function followPadding() {
    const pad = Object.assign({}, state.padding);
    if (!CAR && state.navigating) {
      const sh = $("sheet");
      if (sh && !sh.hidden) pad.bottom += sh.offsetHeight + 12;
      const bn = $("banner");
      if (bn && !bn.hidden) pad.top += bn.offsetHeight + 12;
    }
    const H = map.getContainer().clientHeight, W = map.getContainer().clientWidth;
    // never pad more than the screen allows (otherwise the camera ends up looking into the sky)
    const over = pad.top + pad.bottom - (H - 120);
    if (over > 0) { const k = (H - 120) / (pad.top + pad.bottom); pad.top = Math.round(pad.top * k); pad.bottom = Math.round(pad.bottom * k); }
    if (pad.left + pad.right > W - 120) { pad.left = 0; pad.right = 0; }
    if (state.navigating) {
      const avail = Math.max(0, H - pad.top - pad.bottom);
      pad.top += Math.round(avail * 0.5); // centre of the rest sits at ~75 % of the free height
    }
    return pad;
  }

  function camera(immediate) {
    if (!state.follow || !state.me) return;
    if (!immediate) return; // continuous following is handled by the animator (smooth, frame-capped)
    const nav = state.navigating;
    const pad = followPadding();
    anim.holdUntil = performance.now() + 650;
    const c = anim.pos && isFinite(anim.pos[0]) && isFinite(anim.pos[1]) ? anim.pos : state.me.coord;
    if (!isFinite(anim.bearing)) anim.bearing = state.me.bearing || 0;
    const opts = {
      center: c,
      bearing: nav ? (state.northUp ? 0 : anim.bearing) : (state.view3d ? map.getBearing() : 0),
      pitch: targetPitch(),
      padding: pad,
      duration: 600,
      easing: (t) => t,
      essential: true,
    };
    const userZoom = Date.now() < state.userZoomUntil;
    if (nav && !userZoom && (immediate || settings.navAutoZoom)) opts.zoom = navZoom();
    else if (immediate && !nav) opts.zoom = Math.max(map.getZoom(), 14);
    map.easeTo(opts);
  }

  // Zoom while navigating: fixed level, or zooming out with speed (city ~ level, motorway ~ 2 levels out)
  function navZoom() {
    const base = settings.navZoom;
    if (!settings.navAutoZoom || !state.me || state.me.speed == null || isNaN(state.me.speed)) return base;
    const kmh = state.me.speed * 3.6;
    const t = Math.max(0, Math.min(1, (kmh - 30) / 100)); // 30 km/h -> 0, 130 km/h -> 1
    return base + 0.5 - t * 2.5;
  }

  // After navigation starts, the 3D camera is placed before the terrain under us has loaded
  // (elevation 0 → camera inside the mountain → black screen). Once the real elevation is known,
  // re-apply terrain and camera – the same thing switching 2D→3D by hand used to fix.
  let settleT = null;
  function settleNavCamera() {
    clearTimeout(settleT);
    const until = performance.now() + 15000;
    let done = false;
    const check = () => {
      if (!state.navigating || !state.follow || done || performance.now() > until) return;
      // light mode: first let the flat, tilted view arrive and load, then raise the terrain
      if (settings.navLite && settings.nav3d && !state.navTerrainOk && !CAR) {
        if (state.me && map.areTilesLoaded() && !map.isMoving()) { state.navTerrainOk = true; applyTerrain(); }
        settleT = setTimeout(check, 400); return;
      }
      if (!map.getTerrain() || !state.me) { settleT = setTimeout(check, 600); return; }
      let e = null;
      try { e = map.queryTerrainElevation(state.me.coord); } catch (err) { /* not ready */ }
      if (e != null && map.areTilesLoaded()) {
        done = true;
        applyTerrain();
        camera(true);
        return;
      }
      settleT = setTimeout(check, 400);
    };
    settleT = setTimeout(check, 400);
  }

  function setFollow(f) {
    state.follow = f;
    $("recenter").hidden = f || CAR;
    if (bridge && bridge.onFollowChanged) bridge.onFollowChanged(f);
    if (f) camera(true);
  }

  map.on("dragstart", () => setFollow(false));
  map.on("zoomstart", (e) => { if (e.originalEvent && state.navigating) state.userZoomUntil = Date.now() + 15000; });
  const overlays = {};
  // Whitewater sections: bundled Rivermap extract (built in CI), loaded once when switched on
  let whitewater = null, wwLoading = false;
  async function applyWhitewater() {
    const src = map.getSource("whitewater");
    if (!src) return;
    if (!settings.whitewater) { src.setData({ type: "FeatureCollection", features: [] }); return; }
    if (!whitewater && !wwLoading) {
      wwLoading = true;
      try {
        const r = await fetch("data/whitewater.json");
        if (!r.ok) throw new Error(r.status);
        whitewater = await r.json();
      } catch (e) {
        if (!CAR) toast("Wildwasser-Daten nicht verfügbar");
      } finally { wwLoading = false; }
    }
    if (whitewater && settings.whitewater) src.setData(whitewater);
  }
  // Snowfall time control: slider 0–23 = that hour (clouds + snow rate), 24 = total of the next 24 h; ▶ animates
  let wxTimer = null;
  const WX_SUM = '<i style="background:#aad2ff"></i>1 cm <i style="background:#5aa0ff"></i>5 <i style="background:#785ae6"></i>15 <i style="background:#c846c8"></i>30+';
  const WX_HOUR = '<i style="background:#e4eaf2"></i>Wolken <i style="background:#aad2ff"></i>0,1 <i style="background:#5aa0ff"></i>0,5 <i style="background:#785ae6"></i>1,5+ cm/h';
  function updateWxPanel() {
    const p = $("wx-panel");
    if (!p) return;
    const show = !!settings.snowfall && !CAR && !state.navigating && $("sheet").hidden && $("results").hidden && (!$("layers-panel") || $("layers-panel").hidden);
    p.hidden = !show;
    if (!show) { stopWx(); return; }
    const sn = overlays.snowfall, h = +$("wx-hour").value;
    if (h >= 24 || !sn || !sn.times) { $("wx-time").textContent = "Summe nächste 24 h"; $("wx-legend").innerHTML = WX_SUM; return; }
    const t = sn.times[h];
    $("wx-time").textContent = t ? (window.TOPO_LANG === "en" ? t.toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : t.toLocaleString("de-DE", { weekday: "short", hour: "2-digit", minute: "2-digit" }) + " Uhr") : "+" + h + " h";
    $("wx-legend").innerHTML = WX_HOUR;
  }
  function setWxHour(h) {
    $("wx-hour").value = h;
    if (overlays.snowfall) overlays.snowfall.setHour(h >= 24 ? null : h);
    updateWxPanel();
  }
  function stopWx() { clearInterval(wxTimer); wxTimer = null; const b = $("wx-play"); if (b) b.textContent = "▶"; }
  function initWxPanel() {
    if (!$("wx-panel")) return;
    // hide while a place/route sheet or search results take the bottom of the screen
    const mo = new MutationObserver(() => updateWxPanel());
    for (const id of ["sheet", "results", "layers-panel"]) if ($(id)) mo.observe($(id), { attributes: true, attributeFilter: ["hidden"] });
    $("wx-hour").addEventListener("input", () => { stopWx(); setWxHour(+$("wx-hour").value); });
    $("wx-play").addEventListener("click", () => {
      if (wxTimer) { stopWx(); return; }
      $("wx-play").textContent = "❚❚";
      let h = +$("wx-hour").value >= 23 ? 0 : +$("wx-hour").value + 1;
      setWxHour(h);
      wxTimer = setInterval(() => { h = (h + 1) % 24; setWxHour(h); }, 700);
    });
  }

  // ---- Quick layer toggles (layers panel + snowflake button); detailed sliders stay in the settings ----
  const QUICK = [
    ["hiking", "Wandern", '<path d="M13 4a1.6 1.6 0 1 0 0-.1M9 21l2.5-7 2.5 2v5M10 9l3-1.5 2 3 3 1M11.5 14 10 9l-3 3"/>'],
    ["mtb", "MTB", '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l4-7h5l3 7M10 9 9 6H7M15 9l-1-3h2"/>'],
    ["gravel", "Gravel", '<path d="M3 19c3-3 5-3 8 0s5 3 10 0"/><circle cx="7" cy="12" r="1"/><circle cx="12" cy="9" r="1"/><circle cx="17" cy="12" r="1"/><circle cx="10" cy="14" r=".8"/>'],
    ["roadbike", "Rennrad", '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16l5-7h6M11 9l7 7M15 6h3"/>'],
    ["forest", "Wald", '<path d="M8 21v-4M8 17 4 17l4-6-3 0 3-6 3 6h-3l4 6z"/><path d="M17 21v-3M17 18h-4l4-7 4 7z"/>'],
    ["water", "Gewässer", '<path d="M2 15c3-2 4-2 7 0s4 2 7 0 4-2 6 0"/><path d="M2 19c3-2 4-2 7 0s4 2 7 0 4-2 6 0"/><path d="M12 3c2.5 3 3.5 5 3.5 6.5a3.5 3.5 0 0 1-7 0C8.5 8 9.5 6 12 3z"/>'],
    ["whitewater", "Wildwasser", '<path d="M3 17c2-1 3 1 5 0s3-3 5-2 3 3 5 2 2-1 3-1"/><path d="M5 12l4-5 3 3 2-2 5 5"/>'],
    ["snow", "Schnee", '<path d="M2 20 9 8l4 6 3-4 6 10z"/><path d="M7.3 11 9 8l2 3-1.5 1-1-1z" fill="currentColor"/>'],
    ["slope", "Hangneigung", '<path d="M3 20 21 6v14z"/><path d="M15 20a6 6 0 0 0-2-4.5"/>'],
    ["avalanche", "Lawinen", '<path d="M12 3 2 20h20z"/><path d="M12 10v4.5M12 17.2v.3"/>'],
    ["snowfall", "Neuschnee", '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/>'],
  ];
  function initLayersPanel() {
    if (CAR || !$("layers-panel")) return;
    const grid = $("lp-grid"), legends = $("lp-legends");
    for (const [key, label, icon] of QUICK) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "lp-tile"; b.dataset.key = key;
      b.innerHTML = `<svg viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</g></svg><span>${label}</span>`;
      b.addEventListener("click", () => setSetting(key, !settings[key]));
      grid.appendChild(b);
      // the switch leaves the settings; its legend/notes move here
      const input = $("st-" + key), row = input && input.closest(".set-row");
      if (!row) continue;
      row.classList.add("moved");
      const box = document.createElement("div");
      box.className = "lp-legend"; box.dataset.key = key;
      box.innerHTML = `<div class="lp-ltitle">${label}</div>`;
      let n = row.nextElementSibling;
      while (n && (n.classList.contains("legend") || n.classList.contains("note") || n.classList.contains("set-hint"))) {
        const next = n.nextElementSibling; box.appendChild(n); n = next;
      }
      if (box.children.length > 1) legends.appendChild(box);
    }
    // group headings left without any visible row disappear
    for (const g of document.querySelectorAll(".set-group")) {
      let n = g.nextElementSibling, any = false;
      while (n && !n.classList.contains("set-group")) { if (!n.classList.contains("moved") && !n.hidden) any = true; n = n.nextElementSibling; }
      g.classList.toggle("moved", !any);
    }
    $("btn-layers").addEventListener("click", () => { $("layers-panel").hidden = !$("layers-panel").hidden; syncQuick(); });
    $("lp-close").addEventListener("click", () => { $("layers-panel").hidden = true; });
    $("btn-snowfall").addEventListener("click", () => setSetting("snowfall", !settings.snowfall));
    // close when the user moves the map (not when the camera follows the GPS position)
    map.on("movestart", (e) => { if (e.originalEvent && !$("layers-panel").hidden) $("layers-panel").hidden = true; });
    syncQuick();
  }
  function syncQuick() {
    if (CAR || !$("lp-grid")) return;
    for (const b of $("lp-grid").children) b.setAttribute("aria-pressed", settings[b.dataset.key] ? "true" : "false");
    for (const l of $("lp-legends").children) l.hidden = !settings[l.dataset.key];
    $("btn-snowfall").setAttribute("aria-pressed", settings.snowfall ? "true" : "false");
  }

  function applyOverlays() {
    syncQuick();
    updateWxPanel();
    applyWhitewater();
    if (overlays.avalanche && overlays.avalanche.on !== !!settings.avalanche) overlays.avalanche.setEnabled(!!settings.avalanche);
    else if (overlays.avalanche && settings.avalanche && !map.getLayer("avalanche-fill")) overlays.avalanche.setEnabled(true);
    if (overlays.snowfall && overlays.snowfall.on !== !!settings.snowfall) overlays.snowfall.setEnabled(!!settings.snowfall);
    if (!overlays.trails) return;
    for (const k of ["hiking", "mtb"]) overlays.trails.setEnabled(k, !!settings[k]);
  }
  map.on("load", () => {
    state.styleReady = true;
    try {
      overlays.trails = new TopoTrails.Manager(map, (msg) => { if (!CAR) toast(msg); });
      overlays.avalanche = new TopoConditions.Avalanche(map, (msg) => { if (!CAR) toast(msg); });
      overlays.snowfall = new TopoConditions.Snowfall(map, (msg) => { if (!CAR) toast(msg); });
      overlays.snowfall.onUpdate = () => updateWxPanel();
      initWxPanel();
      initLayersPanel();
      applyOverlays();
    } catch (e) { console.error("overlays", e); }
    S.applySettings(map, settings, null, themeName());
    drawMe();
    if (state.route) setRouteLine(state.route.coords);
    applyTerrain();
  });
  map.on("zoomend", drawMe);
  window.__topo = { map, state, overlays }; // debugging / automated checks

  // ---- Smooth movement: interpolate between GPS fixes, frame-capped to save battery ----
  const anim = { pos: null, bearing: 0, from: null, to: null, fromB: 0, toB: 0, fromZ: null, toZ: null,
    t0: 0, dur: 1000, lastFix: 0, raf: 0, lastFrame: 0, holdUntil: 0 };
  const angDiff = (a, b) => ((b - a + 540) % 360) - 180;
  function bearingTo(a, b) {
    const r = Math.PI / 180, y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
    const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  // Direction of the route ~30 m ahead of the snapped position: steady on straight roads
  function routeBearing(p) {
    const r = state.route;
    if (!r || !r.cum || !p || p.snapped == null) return null;
    const target = p.along + 30;
    let j = p.seg + 1;
    while (j < r.coords.length - 1 && r.cum[j] < target) j++;
    if (N.haversine(p.snapped, r.coords[j]) < 3) return null;
    return bearingTo(p.snapped, r.coords[j]);
  }

  function startAnim(coord, bearing) {
    const now = performance.now();
    anim.from = anim.pos || coord;
    anim.to = coord;
    anim.fromB = anim.bearing; anim.toB = bearing;
    anim.fromZ = map.getZoom();
    anim.toZ = state.navigating && settings.navAutoZoom && Date.now() >= state.userZoomUntil ? navZoom() : null;
    anim.dur = Math.max(300, Math.min(1600, anim.lastFix ? now - anim.lastFix : 1000));
    anim.lastFix = now; anim.t0 = now;
    if (!anim.raf) anim.raf = requestAnimationFrame(stepAnim);
  }

  function stepAnim(ts) {
    anim.raf = 0;
    if (!state.me || !anim.to) return;
    const fps = CAR ? (state.navigating ? 15 : 8) : (state.navigating ? 24 : 12);
    if (ts - anim.lastFrame < 1000 / fps) { anim.raf = requestAnimationFrame(stepAnim); return; }
    anim.lastFrame = ts;
    const t = Math.min(1, (ts - anim.t0) / anim.dur);
    const pos = [anim.from[0] + (anim.to[0] - anim.from[0]) * t, anim.from[1] + (anim.to[1] - anim.from[1]) * t];
    const moved = !anim.pos || N.haversine(anim.pos, pos) > 0.3 || Math.abs(angDiff(anim.bearing, anim.fromB + angDiff(anim.fromB, anim.toB) * t)) > 0.5;
    anim.pos = pos;
    anim.bearing = (anim.fromB + angDiff(anim.fromB, anim.toB) * t + 360) % 360;
    if (moved) {
      puck.setLngLat(pos).setRotation(anim.bearing);
      if (state.follow && ts > anim.holdUntil && !map.isMoving()) {
        const opts = { center: pos, padding: followPadding() };
        if (state.navigating) opts.bearing = state.northUp ? 0 : anim.bearing;
        if (anim.toZ != null) opts.zoom = anim.fromZ + (anim.toZ - anim.fromZ) * t;
        map.jumpTo(opts);
      }
    }
    if (t < 1) anim.raf = requestAnimationFrame(stepAnim);
  }

  function onLocation(coord, bearing, speed, acc) {
    const prev = state.me;
    let p = null;
    if (state.tracker) {
      p = state.tracker.update(coord);
      if (p) state.loc = p;
    }
    // Heading: route direction while on the route, otherwise a smoothed GPS heading
    let b = prev ? prev.bearing : 0;
    const moving = speed == null || isNaN(speed) || speed > 2;
    const onRoute = state.navigating && p && p.snapped && N.haversine(coord, p.snapped) < 25;
    const rb = onRoute ? routeBearing(p) : null;
    if (rb != null) b = rb;
    else if (bearing != null && !isNaN(bearing) && moving) b = prev ? (prev.bearing + angDiff(prev.bearing, bearing) * 0.35 + 360) % 360 : bearing;
    if (prev && Math.abs(angDiff(prev.bearing, b)) < 2) b = prev.bearing; // ignore jitter
    // Show the arrow on the route line instead of jumping around it
    const shown = onRoute ? p.snapped : coord;
    state.me = { coord: shown, raw: coord, bearing: b, speed, acc };
    drawMe();
    if (state.firstFix) { state.firstFix = false; anim.pos = shown; anim.bearing = b; camera(true); }
    else startAnim(shown, b);
    if (!CAR && state.navigating && state.stops.length) {
      const next = state.stops[0];
      const arr = state.route && state.route.steps ? state.route.steps.find((st) => st.type === "arrive" && st.last === false) : null;
      const passed = arr && p && p.along >= arr.at - 30;
      if (next.me || passed || N.haversine(coord, next.coord) < 40) {
        state.stops.shift();
        renderStops();
        if (!next.me) toast(`Zwischenstopp erreicht: ${next.name}`);
      }
    }
    if (p) {
      if (!CAR && state.navigating) progress(p);
      updateTrafficAhead();
      if (exitList.length) renderExits(false);
    }
    updateSpeed();
  }

  // ---------------- Speed ----------------
  function updateSpeed() {
    const el = $("speed");
    const isCarRoute = state.route && (CAR || state.route.mode === "car");
    if (!state.navigating || !isCarRoute || !state.me) { el.hidden = true; return; }
    const kmh = state.me.speed != null && !isNaN(state.me.speed) ? state.me.speed * 3.6 : null;
    const lim = state.loc ? state.loc.maxspeed : 0;
    if (!lim) { el.hidden = true; return; } // only useful when the limit is known
    const L = $("sp-limit");
    L.classList.toggle("none", lim === -1);
    if (lim > 0) L.firstElementChild.textContent = lim;
    el.classList.toggle("over", lim > 0 && kmh != null && kmh > lim + 3);
    if (CAR) {
      el.style.left = "auto";
      el.style.right = state.padding.right + 18 + "px";
      el.style.bottom = state.padding.bottom + 18 + "px";
    } else {
      const sh = $("sheet").getBoundingClientRect();
      el.style.left = "12px";
      el.style.bottom = Math.max(100, innerHeight - sh.top + 12) + "px";
    }
    el.hidden = false;
  }

  // ---------------- Traffic ----------------
  function clearTraffic() {
    clearTimeout(state.trafficTimer);
    state.traffic = [];
    state.trafficText = "";
    const src = map.getSource("traffic");
    if (src) src.setData({ type: "FeatureCollection", features: [] });
    const js = map.getSource("routejam");
    if (js) js.setData({ type: "FeatureCollection", features: [] });
    $("traffic-chip").hidden = true;
    $("s-traffic").hidden = true;
    if (CAR && bridge && bridge.onTrafficAhead) bridge.onTrafficAhead("");
  }

  async function refreshTraffic() {
    clearTimeout(state.trafficTimer);
    const r = state.route;
    if (!r || !r.refs || !r.refs.length || (!CAR && r.mode !== "car")) return;
    const events = await TopoTraffic.forRoute(r);
    if (state.route !== r) return; // route changed meanwhile
    state.traffic = events;
    const src = map.getSource("traffic");
    if (src) src.setData(TopoTraffic.geojson(events));
    const js = map.getSource("routejam");
    if (js) try { js.setData(TopoTraffic.stretches(r, events)); } catch (e) { console.warn("jam", e); }
    const sum = TopoTraffic.summary(events);
    $("s-traffic").textContent = sum ? "⚠ " + sum : "";
    $("s-traffic").hidden = !sum;
    updateTrafficAhead();
    state.trafficTimer = setTimeout(refreshTraffic, 180000);
  }

  function updateTrafficAhead() {
    let text = "";
    if (state.navigating && state.loc && state.traffic.length) {
      const a = state.loc.along;
      const ev = state.traffic.find((e) => e.along > a - 50 && e.along - a < 40000);
      if (ev) {
        text = `${ev.label} in ${N.fmtDist(Math.max(0, ev.along - a))}` + (ev.delayMin ? ` · +${ev.delayMin} min` : "");
      }
    }
    // Phone: chip under the banner. Car: small note at the right edge (no pop-up toast)
    const chip = $("traffic-chip");
    if (CAR && chip.parentNode !== document.body) document.body.appendChild(chip); // #ui is hidden in the car
    chip.textContent = CAR && text ? "⚠ " + text : text;
    chip.hidden = !text;
    if (text && !CAR) chip.style.top = $("banner").getBoundingClientRect().bottom + 8 + "px";
    state.trafficText = text;
  }

  // ---------------- Navigation (phone UI) ----------------
  const MINOR_ROADS = ["road-path", "road-track", "road-service", "road-minor", "road-tertiary", "road-tunnel"];
  function setNavMode(on) {
    state.navTerrainOk = false;
    state.navigating = on;
    root.classList.toggle("nav", on);
    if (state.styleReady) {
      for (const id of MINOR_ROADS) if (map.getLayer(id)) map.setPaintProperty(id, "line-opacity", on ? 0.3 : (id === "road-tunnel" ? 0.35 : 1));
      // While navigating, names appear only at the next turn or exit (nav-label), not along every road
      if (map.getLayer("road-label")) map.setLayoutProperty("road-label", "visibility", on ? "none" : "visible");
      if (map.getLayer("road-ref")) map.setLayoutProperty("road-ref", "symbol-spacing", on ? 1600 : 700);
      if (!on) setManeuverLabel(null);
    }
    if (bridge && bridge.setKeepScreenOn) bridge.setKeepScreenOn(!!on);
    applyNavLite();
    applyTerrain();
  }

  // Sign-like guidance: exit number, road shields, destinations (from OSRM "exits", "ref", "destinations")
  const shieldClass = (r) => (/^A\s?\d/.test(r) ? "a" : /^B\s?\d/.test(r) ? "b" : "o");
  function renderSigns(step) {
    const box = $("b-signs");
    box.innerHTML = "";
    const add = (text, cls) => { const e = document.createElement("span"); e.className = "sg " + cls; e.textContent = text; box.appendChild(e); };
    if (step.exits) add(String(step.exits).split(";")[0], "exit");
    let refs = [], dest = "";
    if (step.destinations) {
      const parts = String(step.destinations).split(":");
      if (parts.length > 1) { refs = parts[0].split(",").map((x) => x.trim()).filter(Boolean); dest = parts.slice(1).join(":"); }
      else dest = parts[0];
    }
    if (!refs.length && step.ref) refs = String(step.ref).split(";").map((x) => x.trim());
    refs.slice(0, 3).forEach((r) => add(r, shieldClass(r)));
    step.destinationText = dest ? dest.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 3).join(" / ") : "";
    if (step.destinationText && step.type !== "off ramp" && step.type !== "fork") step.destinationText = step.text + " · " + step.destinationText;
  }

  // Roundabout drawn with the real exit: way in from below, counter-clockwise round, out at the exit angle, number inside
  function roundaboutSvg(a, n) {
    const cx = 24, cy = 21, r = 9, rad = (d) => d * Math.PI / 180;
    const ex = cx + r * Math.sin(rad(a)), ey = cy - r * Math.cos(rad(a));
    const ox = cx + 20 * Math.sin(rad(a)), oy = cy - 20 * Math.cos(rad(a));
    const sweep = (180 - a + 360) % 360;
    const head = (d) => `M${ox.toFixed(1)} ${oy.toFixed(1)}l${(7 * Math.sin(rad(a + d))).toFixed(1)} ${(-7 * Math.cos(rad(a + d))).toFixed(1)}`;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="currentColor" stroke-width="3" opacity=".3"/>` +
      `<path fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" d="M24 45V${cy + r}` +
      `A${r} ${r} 0 ${sweep > 180 ? 1 : 0} 0 ${ex.toFixed(1)} ${ey.toFixed(1)}L${ox.toFixed(1)} ${oy.toFixed(1)}${head(150)}${head(-150)}"/>` +
      (n ? `<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="11" font-weight="800" fill="currentColor">${n}</text>` : "");
  }

  // Lane guidance: one arrow per lane, the lanes to use lit up (only shortly before the maneuver)
  const LANE_ANGLE = { straight: 0, none: 0, "slight right": 45, right: 90, "sharp right": 135, uturn: -180, "slight left": -45, left: -90, "sharp left": -135, "merge to left": -30, "merge to right": 30 };
  function laneSvg(ind) {
    const list = ind.length ? ind : ["straight"];
    return `<svg viewBox="0 0 24 30">` + list.map((d) => {
      const a = (LANE_ANGLE[d] ?? 0) * Math.PI / 180;
      if (d === "uturn") return `<path d="M15 28V12a4 4 0 00-8 0v8M4 17l3 4 3-4" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
      const bx = 12, by = 16, tx = bx + 10 * Math.sin(a), ty = by - 10 * Math.cos(a);
      const h = (s) => `L${(tx + 5 * Math.sin(a + s)).toFixed(1)} ${(ty - 5 * Math.cos(a + s)).toFixed(1)}M${tx.toFixed(1)} ${ty.toFixed(1)}`;
      return `<path d="M12 29V${by}L${tx.toFixed(1)} ${ty.toFixed(1)}${h(2.5)}${h(-2.5)}" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
    }).join("") + `</svg>`;
  }
  // Lanes appear 5 km ahead on the motorway, 1.5 km on country roads, 500 m in town
  function laneRange(step) {
    if (step.exits || /ramp|fork/.test(step.type || "") || /^A\s?\d/.test(step.ref || "")) return 5000;
    const v = state.me && state.me.speed;
    return v != null && v > 16 ? 1500 : 500;
  }
  let lanesKey = "";
  function renderLanes(step, dist) {
    const box = $("b-lanes");
    if (!box) return;
    const lanes = step.lanes || [];
    const show = lanes.length > 1 && lanes.some((l) => !l.valid) && dist < laneRange(step);
    box.hidden = !show;
    const key = show ? lanes.map((l) => l.ind.join("+") + (l.valid ? "1" : "0")).join("|") : "";
    if (key === lanesKey) return;
    lanesKey = key;
    box.innerHTML = show ? lanes.map((l) => `<span class="ln${l.valid ? " on" : ""}">${laneSvg(l.ind)}</span>`).join("") : "";
  }

  function progress(p) {
    if (!p || !p.step) return;
    labelForStep(p.step);
    if (p.arrived) { toast("Ziel erreicht"); stopNav(); return; }
    if (p.offRoute && Date.now() - state.lastReroute > 15000) { state.lastReroute = Date.now(); reroute(); }
    $("b-dist").textContent = N.fmtDist(p.distToStep);
    renderSigns(p.step);
    $("b-instr").textContent = p.step.destinationText || p.step.text;
    $("b-icon").innerHTML = p.step.icon === "roundabout" && p.step.exitAngle != null ? roundaboutSvg(p.step.exitAngle, p.step.exit) : `<use href="#m-${p.step.icon}"/>`;
    renderLanes(p.step, p.distToStep);
    const eta = new Date(Date.now() + p.timeRemaining * 1000);
    $("s-title").textContent = `${N.fmtClock(eta)} Ankunft`;
    $("s-sub").textContent = `${N.fmtDist(p.remaining)} · ${N.fmtDur(p.timeRemaining)}`;
  }

  async function reroute() {
    if (!state.me || !state.dest) return;
    const mode = state.route ? state.route.mode : settings.travelMode;
    const before = state.loc && state.loc.timeRemaining ? state.loc.timeRemaining : null;
    const opts = { bearing: state.me.speed > 2 ? state.me.bearing : null };
    const here = state.me.raw || state.me.coord;
    const stops = state.stops.filter((x) => !x.me);
    try {
      const r = await N.route([here, ...stops.map((x) => x.coord), state.dest.coord], mode, opts);
      useRoute(r);
      toast("Route neu berechnet");
      // Big detour because of the next stop? Offer to leave it out.
      if (stops.length && before != null && r.duration > before * 1.6 + 600) {
        const alt = await N.route([here, ...stops.slice(1).map((x) => x.coord), state.dest.coord], mode, opts);
        const saved = r.duration - alt.duration;
        if (saved > 300 && state.navigating) {
          showCard({ title: `Zwischenstopp „${stops[0].name}“ auslassen?`, sub: `Spart etwa ${N.fmtDur(saved)}`, actions: [
            { label: "Auslassen", primary: true, fn: () => { hideCard(); skipStop(alt); } },
            { label: "Behalten", fn: () => hideCard() },
          ] });
        }
      }
    } catch (e) { toast(e.message); }
  }
  function useRoute(r) {
    state.route = r; state.tracker = new N.Tracker(r);
    setRouteLine(r.coords);
    refreshTraffic();
    loadExits();
  }
  function skipStop(alt) {
    const s = state.stops.shift();
    renderStops();
    if (alt) useRoute(alt); else reroute();
    if (s) toast(`Zwischenstopp „${s.name}“ ausgelassen`);
  }

  const ME = { me: true, name: "Mein Standort", sub: "" };
  const planList = () => [state.start || ME, ...state.stops, state.dest].filter(Boolean);
  function setPlan(list) {
    state.start = list[0] && !list[0].me ? list[0] : null;
    state.dest = list.length > 1 ? list[list.length - 1] : null;
    state.stops = list.slice(1, -1);
  }
  const pointOf = (p) => (p.me ? (state.me ? state.me.raw || state.me.coord : null) : p.coord);

  async function selectDest(d, keepHistory) {
    hideResults();
    setBackcountry(null);
    state.dest = d;
    setDestPin(d.coord);
    if (!keepHistory) addHistory(d);
    $("q").value = "";
    $("clear").hidden = true;
    clearTraffic();
    const pts = planList().map(pointOf);
    if (pts.some((x) => !x)) { toast("Noch kein Standort – bitte GPS aktivieren oder einen Start wählen"); return; }
    const seq = (state.routeSeq = (state.routeSeq || 0) + 1);
    // show the sheet right away, so a slow server never looks like "nothing happened"
    $("s-title").textContent = d.name;
    $("s-sub").textContent = "Route wird berechnet …";
    state.alts = []; state.altsPending = false; renderAlts();
    $("sheet").hidden = false; $("searchbar").hidden = true;
    try {
      const r = await N.route(pts, settings.travelMode || "car", { alternatives: true, isCurrent: () => seq === state.routeSeq });
      if (seq !== state.routeSeq) return; // a newer request (e.g. another stop) is under way
      state.alts = [r, ...(r.alternatives || [])];
      state.altIdx = 0;
      if (r.moreAlternatives) { state.altsPending = true; renderAlts(); }
      if (r.moreAlternatives) r.moreAlternatives.finally(() => { if (state.alts && state.alts[0] === r) { state.altsPending = false; renderAlts(); } });
      if (r.moreAlternatives) r.moreAlternatives.then((more) => {
        const fd = N.ferries && N.ferries.debug;
        if (!more.length && fd && fd.tried && fd.tried.length && fd.errors.length === fd.tried.length && seq === state.routeSeq)
          toast("Fähren: Routenserver zu langsam – " + fd.tried.join(", ") + " nicht berechnet");
        if (!more.length || state.navigating || !state.alts || state.alts[0] !== r) return;
        state.alts = [r, ...more];
        renderAlts();
      });
      state.route = r;
      state.tracker = null;
      setRouteLine(r.coords);
      renderAlts();
      renderStops();
      hideCard();
      loadExits();
      $("s-title").textContent = d.name;
      $("s-sub").textContent = `${N.fmtDist(r.distance)} · ${N.fmtDur(r.duration)}` + (d.sub ? ` · ${d.sub}` : "");
      $("s-fav").setAttribute("aria-pressed", isFav(d) ? "true" : "false");
      $("s-fav").hidden = false;
      $("s-save").hidden = false;
      $("s-mode").hidden = false;
      syncMode();
      refreshTraffic();
      $("s-go").textContent = state.start ? "Navigieren" : "Start"; $("s-go").className = "btn primary";
      $("s-cancel").hidden = false;
      $("sheet").hidden = false;
      $("searchbar").hidden = true;
      fitRoute();
    } catch (e) {
      if (seq !== state.routeSeq) return;
      const slow = /abort/i.test(e.message || "");
      toast(slow ? "Der Routenserver antwortet gerade zu langsam – bitte nochmal versuchen" : e.message);
      $("s-sub").textContent = "Route konnte nicht berechnet werden – bitte nochmal versuchen";
    }
  }

  // ---- route planner list (start, stops, destination) ----
  const ICON_PIN = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a7 7 0 017 7c0 5-7 13-7 13S5 14 5 9a7 7 0 017-7zm0 4.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z"/></svg>';
  const ICON_ME = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5" fill="currentColor"/><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  const ICON_GRIP = '<svg viewBox="0 0 24 24"><path d="M5 9h14M5 15h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  function renderStops() {
    const src = map.getSource("stops");
    if (src) src.setData({ type: "FeatureCollection", features: state.stops.filter((p) => !p.me).map((p, i) => ({
      type: "Feature", properties: { n: i + 1 }, geometry: { type: "Point", coordinates: p.coord } })) });
    if (CAR) return;
    const box = $("s-plan");
    box.innerHTML = "";
    const list = planList();
    list.forEach((p, i) => {
      const row = document.createElement("div"); row.className = "pl-row"; row.dataset.i = i;
      const ico = document.createElement("span"); ico.className = "pl-ico" + (i === list.length - 1 ? " dest" : "");
      ico.innerHTML = p.me ? ICON_ME : i === list.length - 1 ? ICON_PIN : `<b>${i === 0 ? "A" : i}</b>`;
      const txt = document.createElement("button"); txt.type = "button"; txt.className = "pl-txt";
      txt.textContent = p.name;
      txt.addEventListener("click", () => startPick({ index: i }));
      const del = document.createElement("button"); del.type = "button"; del.className = "pl-del"; del.textContent = "×";
      del.setAttribute("aria-label", "Entfernen");
      del.hidden = list.length <= 2 && !(i === 0 && !p.me);
      del.addEventListener("click", () => {
        const l = planList();
        if (i === 0) l[0] = ME; else l.splice(i, 1);
        setPlan(l); recompute();
      });
      const grip = document.createElement("span"); grip.className = "pl-grip"; grip.innerHTML = ICON_GRIP;
      grip.setAttribute("aria-label", "Ziehen zum Sortieren");
      grip.addEventListener("pointerdown", (e) => dragRow(e, row, i));
      row.append(ico, txt, del, grip);
      box.appendChild(row);
    });
    const add = document.createElement("button"); add.type = "button"; add.className = "pl-add";
    add.textContent = "+ Zwischenstopp hinzufügen";
    add.addEventListener("click", () => startPick({ add: true }));
    box.appendChild(add);
    box.hidden = state.navigating || !state.dest;
  }

  // Drag a row by its grip to reorder the plan
  function dragRow(e, row, from) {
    e.preventDefault();
    const rows = [...$("s-plan").querySelectorAll(".pl-row")];
    const h = row.offsetHeight, y0 = e.clientY;
    let to = from;
    row.classList.add("drag");
    row.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dy = ev.clientY - y0;
      row.style.transform = `translateY(${dy}px)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / h)));
      rows.forEach((r, k) => {
        if (k === from) return;
        const shift = from < to && k > from && k <= to ? -h : from > to && k < from && k >= to ? h : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    const up = () => {
      row.removeEventListener("pointermove", move);
      row.removeEventListener("pointerup", up);
      row.removeEventListener("pointercancel", up);
      rows.forEach((r) => { r.style.transform = ""; r.classList.remove("drag"); });
      if (to !== from) {
        const l = planList();
        const [m] = l.splice(from, 1);
        l.splice(to, 0, m);
        setPlan(l); recompute();
      }
    };
    row.addEventListener("pointermove", move);
    row.addEventListener("pointerup", up);
    row.addEventListener("pointercancel", up);
  }

  function recompute() {
    renderStops();
    if (state.dest) selectDest(state.dest, true);
  }

  // Search fills one entry of the plan
  function startPick(pick) {
    state.pick = pick;
    $("sheet").hidden = true;
    $("searchbar").hidden = false;
    $("q").value = "";
    $("q").placeholder = pick.add ? "Zwischenstopp suchen" : pick.freshDest ? "Ziel suchen" : pick.index === 0 ? "Start suchen" : "Ort suchen";
    $("clear").hidden = false;
    $("q").focus();
    renderPlaces();
  }
  function endPick() {
    state.pick = null;
    $("q").placeholder = "Ziel suchen";
    if (state.dest) { $("sheet").hidden = false; $("searchbar").hidden = true; }
  }
  // Called for every chosen place: either fills the planner entry or starts a new route
  function choosePlace(p) {
    const pick = state.pick;
    if (!pick) { selectDest(p); return; }
    // free route: first the start (any place or my location), then the destination
    if (pick.fresh) {
      if (state.dest || state.route) stopNav();
      state.start = p.me ? null : p; state.stops = [];
      if (!p.me) addHistory(p);
      startPick({ freshDest: true, index: 1 });
      return;
    }
    if (pick.freshDest) { endPick(); selectDest(p); return; }
    const l = planList();
    if (pick.add) l.splice(Math.max(1, l.length - 1), 0, p);
    else l[pick.index] = p;
    if (!p.me) addHistory(p);
    endPick();
    setPlan(l); recompute();
  }

  function openSavedRoute(r) {
    hideResults();
    if (r.mode) { settings.travelMode = r.mode; S.saveSettings(settings); }
    setPlan(r.points.map((x) => (x.me ? ME : Object.assign({}, x))));
    selectDest(state.dest, true);
  }

  function saveCurrentRoute() {
    const pts = planList();
    if (!state.dest) return;
    const def = pts[0].me ? `Nach ${state.dest.name}` : `${pts[0].name} → ${state.dest.name}`;
    showCard({ title: "Route speichern", sub: pts.map((x) => x.name).join(" → "), actions: [] });
    const input = document.createElement("input");
    input.type = "text"; input.className = "c-input"; input.value = def; input.maxLength = 60;
    input.setAttribute("aria-label", "Name der Route");
    $("c-info").appendChild(input);
    const acts = $("c-actions");
    const ok = document.createElement("button"); ok.type = "button"; ok.className = "btn primary"; ok.textContent = "Speichern";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "btn ghost"; cancel.textContent = "Abbrechen";
    const done = () => { $("card").hidden = true; $("sheet").hidden = false; };
    ok.addEventListener("click", () => {
      const list = loadRoutes();
      list.unshift({ id: Date.now().toString(36), name: input.value.trim() || def, mode: settings.travelMode || "car", points: pts.map(slim) });
      saveRoutes(list.slice(0, 50));
      toast("Route gespeichert");
      done();
    });
    cancel.addEventListener("click", done);
    acts.append(ok, cancel);
    input.focus(); input.select();
  }

  function addStop(p) {
    const l = planList();
    l.splice(Math.max(1, l.length - 1), 0, { name: p.name, sub: p.sub || "", coord: p.coord });
    setPlan(l);
    toast(`Zwischenstopp hinzugefügt`);
    recompute();
  }

  function setStart(p) {
    const l = planList();
    l[0] = { name: p.name, sub: p.sub || "", coord: p.coord };
    setPlan(l);
    if (state.dest) recompute(); else toast("Start gesetzt – jetzt ein Ziel wählen");
  }

  function setBackcountry(gj) {
    const src = map.getSource("backcountry");
    if (src) src.setData(gj || { type: "FeatureCollection", features: [] });
  }

  // ---- info card (long press, tapped trail, peak, track …) ----
  function hideCard() { if (!CAR) $("card").hidden = true; if (!state.route && !CAR) $("searchbar").hidden = false; }
  function showCard(o) {
    if (CAR) return;
    hideResults();
    $("c-title").textContent = o.title || "Ort";
    $("c-sub").textContent = o.sub || "";
    const info = $("c-info"); info.innerHTML = "";
    if (o.tag) {
      const t = document.createElement("span"); t.className = "tag"; t.textContent = o.tag.text;
      t.style.background = o.tag.color; info.appendChild(t);
    }
    if (o.info) info.appendChild(document.createTextNode(o.info));
    const acts = $("c-actions"); acts.innerHTML = "";
    for (const a of o.actions || []) {
      const b = document.createElement("button"); b.type = "button";
      b.className = "btn " + (a.primary ? "primary" : "ghost"); b.textContent = a.label;
      b.addEventListener("click", a.fn); acts.appendChild(b);
    }
    $("card").hidden = false;
    $("searchbar").hidden = true;
    if (!state.navigating) $("sheet").hidden = true;
  }
  function placeActions(p, extra) {
    const acts = [{ label: "Route", primary: true, fn: () => { hideCard(); selectDest(p); } }];
    if (state.dest && !state.navigating) acts.push({ label: "Als Zwischenstopp", fn: () => { hideCard(); addStop(p); } });
    if (!state.navigating) acts.push({ label: "Als Start", fn: () => { hideCard(); setStart(p); } });
    acts.push({ label: isFav(p) ? "★ Favorit" : "☆ Favorit", fn: () => { toggleFav(p); showCard(Object.assign({}, lastCard, { actions: placeActions(p, extra) })); } });
    return (extra || []).concat(acts);
  }
  let lastCard = null;
  function openPlace(p, opts) {
    lastCard = Object.assign({ title: p.name, sub: p.sub }, opts || {});
    lastCard.actions = placeActions(p, opts && opts.extra);
    showCard(lastCard);
  }

  async function planAscent(peak) {
    if (!state.me) { toast("Noch kein Standort"); return; }
    hideCard();
    toast("Aufstieg wird geplant …");
    try {
      const res = await TopoBackcountry.plan(state.me.coord, peak.coord);
      state.dest = peak; state.stops = [];
      state.route = res.trail; state.tracker = null;
      setDestPin(peak.coord);
      setRouteLine(res.trail.coords);
      setBackcountry(res.off ? TopoBackcountry.geojson(res.off) : null);
      let sub = `${N.fmtDist(res.trail.distance)} auf Wegen · ${N.fmtDur(res.trail.duration)}`;
      if (res.off) sub += ` + ${N.fmtDist(res.off.length)} weglos, ${res.off.ascent} Hm, max. ${res.off.maxSlope}°`;
      $("s-title").textContent = "Aufstieg " + peak.name;
      $("s-sub").textContent = sub;
      $("s-traffic").hidden = true;
      $("s-fav").hidden = true; $("s-mode").hidden = true;
      $("s-go").textContent = "Start"; $("s-go").className = "btn primary";
      $("s-cancel").hidden = false;
      $("sheet").hidden = false; $("searchbar").hidden = true;
      renderStops();
      fitRoute();
      if (res.off) toast("Gestrichelt: weglos, Farbe = Hangneigung. Gelände selbst prüfen!");
    } catch (e) { toast(e.message || "Aufstieg nicht gefunden"); }
  }

  function fitRoute() {
    if (!state.route) return;
    const b = new maplibregl.LngLatBounds();
    state.route.coords.forEach((c) => b.extend(c));
    setFollow(false);
    const p = state.padding;
    const bottomUi = CAR ? 0 : $("bottom").offsetHeight;
    map.fitBounds(b, {
      padding: { top: p.top + 60, bottom: p.bottom + bottomUi + 20, left: p.left + 40, right: p.right + 40 },
      bearing: 0, pitch: state.view3d ? 40 : 0, duration: 800,
    });
  }

  async function startNav() {
    if (state.start) {
      // Planned from elsewhere: first drive to the start, then along the plan
      const l = planList();
      l.unshift(ME);
      setPlan(l);
      toast("Navigation führt zuerst zum Startpunkt");
      const pts = planList().map(pointOf);
      if (pts.some((x) => !x)) { toast("Noch kein Standort"); return; }
      try { state.route = await N.route(pts, settings.travelMode || "car"); setRouteLine(state.route.coords); loadExits(); }
      catch (e) { toast(e.message); return; }
    }
    setNavMode(true);
    state.alts = null;
    renderAlts();
    renderStops();
    state.tracker = new N.Tracker(state.route);
    $("searchbar").hidden = true; $("banner").hidden = false;
    $("s-go").textContent = "Beenden"; $("s-go").className = "btn danger";
    $("s-cancel").hidden = true;
    $("s-mode").hidden = true;
    $("s-fav").hidden = true;
    $("s-save").hidden = true;
    // Terrain was just switched on: let the map settle one frame, then fly in (doing both at once
    // left the camera pointing into the sky with a black screen)
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    if (state.me) onLocation(state.me.raw || state.me.coord, state.me.bearing, state.me.speed, state.me.acc);
    setFollow(true);
    settleNavCamera();
  }

  function stopNav() {
    setNavMode(false);
    state.route = null; state.tracker = null; state.dest = null; state.loc = null;
    state.stops = [];
    state.start = null;
    state.pick = null;
    state.alts = null;
    renderAlts();
    renderStops();
    setRouteLine(null);
    setDestPin(null);
    setBackcountry(null);
    exitRoute = null; setExits([]);
    clearTraffic();
    $("speed").hidden = true;
    $("banner").hidden = true; $("sheet").hidden = true; $("searchbar").hidden = false;
    $("q").value = ""; $("clear").hidden = true;
    setFollow(true);
  }

  // ---------------- Search UI ----------------
  let searchSeq = 0, liveAbort = null;
  async function search(q, live) {
    const seq = ++searchSeq;
    if (liveAbort) { liveAbort.abort(); liveAbort = null; }
    const ul = $("results");
    ul.hidden = false;
    if (!live || !ul.querySelector(".r-name")) ul.innerHTML = '<li class="r-empty">Suche …</li>';
    let signal;
    if (live) { liveAbort = new AbortController(); signal = liveAbort.signal; }
    try {
      const res = await N.geocode(q, state.me ? state.me.coord : map.getCenter().toArray(), { live, signal });
      if (seq !== searchSeq) return;
      ul.innerHTML = "";
      if (!res.length) { ul.innerHTML = '<li class="r-empty">Nichts gefunden</li>'; return; }
      const seen = new Set();
      for (const r of res) {
        const key = (r.name + "|" + r.sub).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const li = document.createElement("li");
        const a = document.createElement("div"); a.className = "r-name"; a.textContent = r.name;
        const b = document.createElement("div"); b.className = "r-sub"; b.textContent = r.sub;
        li.append(a, b);
        li.addEventListener("click", () => choosePlace(r));
        ul.appendChild(li);
      }
    } catch (e) {
      if (live || seq !== searchSeq) return; // suggestions failing quietly; Enter does the full search
      ul.innerHTML = ""; const li = document.createElement("li"); li.className = "r-empty"; li.textContent = e.message; ul.appendChild(li);
    }
  }
  function hideResults() { $("results").hidden = true; $("q").blur(); }

  const ICON_STAR = '<svg class="r-ico fav" viewBox="0 0 24 24"><path fill="currentColor" d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>';
  const ICON_CLOCK = '<svg class="r-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  function renderPlaces() {
    const ul = $("results");
    ul.innerHTML = "";
    const section = (title, list, icon, kind) => {
      if (!list.length) return;
      const h = document.createElement("li"); h.className = "r-head"; h.textContent = title; ul.appendChild(h);
      for (const p of list) {
        const li = document.createElement("li"); li.className = "r-item";
        li.insertAdjacentHTML("afterbegin", icon);
        const t = document.createElement("div"); t.className = "r-txt";
        const a = document.createElement("div"); a.className = "r-name"; a.textContent = p.name;
        t.appendChild(a);
        if (p.sub) { const b = document.createElement("div"); b.className = "r-sub"; b.textContent = p.sub; t.appendChild(b); }
        const del = document.createElement("button");
        del.className = "r-del"; del.type = "button"; del.textContent = "×";
        del.setAttribute("aria-label", kind === "fav" ? "Favorit entfernen" : "Aus Verlauf entfernen");
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          if (kind === "fav") places.fav = places.fav.filter((x) => !samePlace(x, p));
          else places.hist = places.hist.filter((x) => !samePlace(x, p));
          savePlaces(); renderPlaces();
        });
        li.append(t, del);
        li.addEventListener("click", () => choosePlace(p));
        ul.appendChild(li);
      }
    };
    if (!state.pick) {
      const li = document.createElement("li"); li.className = "r-item r-plan";
      li.insertAdjacentHTML("afterbegin", '<svg class="r-ico fav" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 20v-6a4 4 0 0 1 4-4h8M15 6l4 4-4 4"/><circle cx="6" cy="20" r="1.5" fill="currentColor"/></svg>');
      const t = document.createElement("div"); t.className = "r-txt";
      const a = document.createElement("div"); a.className = "r-name"; a.textContent = "Route planen";
      const b = document.createElement("div"); b.className = "r-sub"; b.textContent = "Start, Ziel und Zwischenstopps frei wählen";
      t.append(a, b); li.appendChild(t);
      li.addEventListener("click", () => startPick({ fresh: true, index: 0 }));
      ul.appendChild(li);
    }
    if (state.pick && !state.pick.add && state.pick.index === 0 && state.me) {
      const li = document.createElement("li"); li.className = "r-item";
      li.insertAdjacentHTML("afterbegin", ICON_CLOCK.replace("r-ico", "r-ico fav"));
      const t = document.createElement("div"); t.className = "r-txt";
      const a = document.createElement("div"); a.className = "r-name"; a.textContent = "Mein Standort";
      t.appendChild(a); li.appendChild(t);
      li.addEventListener("click", () => choosePlace(ME));
      ul.appendChild(li);
    }
    const routes = state.pick ? [] : loadRoutes();
    if (routes.length) {
      const h = document.createElement("li"); h.className = "r-head"; h.textContent = "Gespeicherte Routen"; ul.appendChild(h);
      for (const r of routes) {
        const li = document.createElement("li"); li.className = "r-item";
        li.insertAdjacentHTML("afterbegin", '<svg class="r-ico fav" viewBox="0 0 24 24"><path fill="currentColor" d="M6 3.5h12v17l-6-4-6 4z"/></svg>');
        const t = document.createElement("div"); t.className = "r-txt";
        const a = document.createElement("div"); a.className = "r-name"; a.textContent = r.name;
        const b = document.createElement("div"); b.className = "r-sub";
        b.textContent = r.points.map((x) => x.name).join(" → ");
        t.append(a, b);
        const del = document.createElement("button"); del.className = "r-del"; del.type = "button"; del.textContent = "×";
        del.setAttribute("aria-label", "Route löschen");
        del.addEventListener("click", (e) => { e.stopPropagation(); saveRoutes(loadRoutes().filter((x) => x.id !== r.id)); renderPlaces(); });
        li.append(t, del);
        li.addEventListener("click", () => openSavedRoute(r));
        ul.appendChild(li);
      }
    }
    section("Favoriten", places.fav, ICON_STAR, "fav");
    section("Zuletzt gesucht", places.hist.filter((h) => !isFav(h)), ICON_CLOCK, "hist");
    if (!ul.children.length) ul.innerHTML = '<li class="r-empty">Noch keine Favoriten oder letzten Ziele</li>';
    ul.hidden = false;
  }

  function syncMode() {
    for (const b of $("s-mode").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === (settings.travelMode || "car"));
  }

  let toastT;
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3000);
  }

  // ---------------- Settings ----------------
  // Lighter map while navigating: fewer pixels, no fine contour lines / labels / outdoor overlays
  const LITE_HIDE = ["contour-minor", "contour-label", "wmt-hiking", "wmt-mtb", "wmt-cycling", "slope", "peak-label", "outdoor-label"];
  const liteSaved = {};
  let liteOn = false;
  function applyNavLite() {
    if (!state.styleReady) return;
    const lite = state.navigating && settings.navLite;
    try { map.setPixelRatio(Math.min(window.devicePixelRatio || 1, lite ? (CAR ? 1 : 1.25) : (CAR ? 1.25 : 2))); } catch (e) { /* older engine */ }
    for (const id of LITE_HIDE) {
      if (!map.getLayer(id)) continue;
      if (lite) {
        if (!liteOn) liteSaved[id] = map.getLayoutProperty(id, "visibility") || "visible";
        map.setLayoutProperty(id, "visibility", "none");
      } else if (liteOn && liteSaved[id]) map.setLayoutProperty(id, "visibility", liteSaved[id]);
    }
    // trail overlays keep querying Overpass while driving: off during light navigation
    if (overlays.trails) for (const k of ["hiking", "mtb"]) overlays.trails.setEnabled(k, !lite && !!settings[k]);
    liteOn = lite;
  }

  function applySettings(prev) {
    if (liteOn) { liteOn = false; for (const id in liteSaved) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", liteSaved[id]); }
    if (state.styleReady) S.applySettings(map, settings, prev, themeName());
    applyUiTheme();
    applyTerrain();
    applyOverlays();
    applyNavLite();
    if (state.follow) camera(true);
    else if (want3d()) map.easeTo({ pitch: targetPitch(), duration: 300 });
  }

  function setSetting(key, value) {
    const prev = Object.assign({}, settings);
    settings[key] = value;
    S.saveSettings(settings);
    applySettings(prev);
    if (!CAR) syncSettingsUi();
  }

  const fmt = (v) => (Math.round(v * 10) / 10).toFixed(1).replace(".", ",") + "×";
  const RANGES = ["contourWidth", "carContourWidth", "contourOpacity", "roadWidth", "exaggeration", "navPitch", "browsePitch", "snowline", "navZoom"];
  const fmtOf = (k, v) => (k.endsWith("Pitch") ? Math.round(v) + "°" : k === "snowline" ? Math.round(v) + " m"
    : k === "navZoom" ? String(v).replace(".", ",") : fmt(v));
  const SEGS = ["contourSpacing", "theme", "placeLevel", "carTheme", "lang"];
  // Auto / Sonnenstand: re-check every minute and switch at sunrise / sunset
  {
    let lastSun = null;
    setInterval(() => {
      const sun = settings.theme === "auto" || (CAR && (settings.carTheme || "sun") === "sun");
      if (!sun || !state.styleReady) return;
      const t = themeName();
      if (t !== document.documentElement.dataset.theme) applySettings(settings);
      lastSun = t;
    }, 60000);
  }
  const SWITCHES = ["contourLabels", "nav3d", "placeLabels", "snow", "slope", "slopeSnowOnly", "peakLabels", "water", "hiking", "mtb", "gravel", "roadbike", "whitewater", "navAutoZoom", "carTerrain", "navLite", "forest", "avalanche", "snowfall"];

  function syncSettingsUi() {
    for (const k of RANGES) {
      const el = $("st-" + k);
      el.value = settings[k];
      el.nextElementSibling.textContent = fmtOf(k, settings[k]);
    }
    for (const k of SWITCHES) $("st-" + k).checked = !!settings[k];
    for (const k of SEGS) {
      for (const b of $("st-" + k).querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === String(settings[k]));
    }
    for (const b of $("st-accent").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === settings.accent);
  }

  function initSettingsUi() {
    for (const k of RANGES) {
      $("st-" + k).addEventListener("input", (e) => setSetting(k, +e.target.value));
    }
    for (const k of SWITCHES) $("st-" + k).addEventListener("change", (e) => setSetting(k, e.target.checked));
    for (const k of SEGS) {
      $("st-" + k).addEventListener("click", (e) => {
        const btn = e.target.closest("button");
        if (!btn) return;
        const v = btn.dataset.v;
        setSetting(k, isNaN(+v) ? v : +v);
        if (k === "lang") setTimeout(() => location.reload(), 150); // whole UI in the other language
      });
    }
    const acc = $("st-accent");
    for (const key in S.ACCENTS) {
      const b = document.createElement("button");
      b.type = "button"; b.dataset.v = key; b.title = S.ACCENTS[key].name;
      b.setAttribute("aria-label", S.ACCENTS[key].name);
      b.style.setProperty("--sw-d", S.ACCENTS[key].dark);
      b.style.setProperty("--sw-l", S.ACCENTS[key].light);
      acc.appendChild(b);
    }
    acc.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (btn) setSetting("accent", btn.dataset.v);
    });
    $("set-reset").addEventListener("click", () => {
      const prev = settings;
      settings = Object.assign({}, S.DEFAULTS);
      S.saveSettings(settings);
      applySettings(prev);
      syncSettingsUi();
    });
    const showCarLog = () => {
      const txt = bridge && bridge.getCarLog ? bridge.getCarLog() : "";
      $("carlog-text").textContent = txt || (bridge && bridge.getCarLog ? "Noch keine Einträge – TopoMaps einmal in Android Auto öffnen." : "Nur in der Android-App verfügbar.");
      $("carlog").hidden = false;
    };
    $("set-carlog").addEventListener("click", showCarLog);
    $("carlog-copy").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText($("carlog-text").textContent); toast("Protokoll kopiert"); } catch (e) { toast("Kopieren nicht möglich"); }
    });
    $("carlog-clear").addEventListener("click", () => { if (bridge && bridge.clearCarLog) bridge.clearCarLog(); showCarLog(); });
    $("btn-settings").addEventListener("click", () => {
      hideResults();
      syncSettingsUi();
      $("settings").hidden = false;
      $("bottom").hidden = true;
    });
    $("set-close").addEventListener("click", () => {
      $("settings").hidden = true;
      $("bottom").hidden = false;
    });
    syncSettingsUi();
  }

  if (mqDark && mqDark.addEventListener) {
    mqDark.addEventListener("change", () => { if (settings.theme === "auto") applySettings(settings); });
  }

  // Settings changed in another WebView (phone ↔ car)
  window.addEventListener("storage", (e) => {
    if (e.key === PKEY || e.key === RKEY) { places = loadPlaces(); pushPlaces(); return; }
    const prev = settings;
    settings = S.loadSettings();
    applySettings(prev);
    if (!CAR) syncSettingsUi();
  });

  // ---------------- Phone wiring ----------------
  if (!CAR) {
    $("searchbar").addEventListener("submit", (e) => { e.preventDefault(); const q = $("q").value.trim(); if (q) search(q); });
    let typeT = null;
    $("q").addEventListener("input", () => {
      $("clear").hidden = !$("q").value;
      clearTimeout(typeT);
      const q = $("q").value.trim();
      if (!q) { searchSeq++; renderPlaces(); return; }
      // results while typing (Photon is made for this)
      if (q.length >= 3) typeT = setTimeout(() => search(q, true), 300);
      else $("results").hidden = true;
    });
    $("q").addEventListener("focus", () => { if (!$("q").value) renderPlaces(); });
    $("s-save").addEventListener("click", saveCurrentRoute);
    $("s-fav").addEventListener("click", () => {
      if (!state.dest) return;
      toggleFav(state.dest);
      const on = isFav(state.dest);
      $("s-fav").setAttribute("aria-pressed", on ? "true" : "false");
      toast(on ? "Als Favorit gespeichert" : "Favorit entfernt");
    });
    $("s-mode").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn || btn.dataset.v === settings.travelMode) return;
      setSetting("travelMode", btn.dataset.v);
      syncMode();
      if (state.dest && !state.navigating) selectDest(state.dest, true);
    });
    $("clear").addEventListener("click", () => {
      if (state.pick && !$("q").value) { hideResults(); endPick(); return; } // leave the planner search
      $("q").value = ""; $("clear").hidden = true; renderPlaces();
    });
    $("recenter").addEventListener("click", () => setFollow(true));
    $("s-cancel").addEventListener("click", () => stopNav());
    $("s-go").addEventListener("click", () => (state.navigating ? stopNav() : startNav()));
    $("btn-3d").addEventListener("click", () => window.topo.toggle3d());
    const CLICKABLE = ["peak-label", "traffic-dot", "tracks-line", "whitewater-line", "mtb-line", "hiking-line", "gravel-line", "roadbike-line"];
    const SAC_COL = ["", "#f2c94c", "#f2994a", "#eb5757", "#bb6bd9", "#8e44ad", "#555"];
    const MTB_COL = ["#3ecf8e", "#4da3ff", "#eb5757", "#a66bff", "#555", "#555"];
    const WW_COL = (g) => (g >= 5 ? "#a66bff" : g >= 4 ? "#eb5757" : g >= 3 ? "#f2994a" : "#4da3ff");
    const lineLen = (cs) => { let l = 0; for (let i = 1; i < cs.length; i++) l += N.haversine(cs[i - 1], cs[i]); return l; };
    map.on("click", (e) => {
      hideResults();
      if (Date.now() - lastPick < 800) return;
      const layers = CLICKABLE.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, "visibility") !== "none");
      const box = [[e.point.x - 12, e.point.y - 12], [e.point.x + 12, e.point.y + 12]];
      const hits = layers.length ? map.queryRenderedFeatures(box, { layers }) : [];
      const altHit = map.getLayer("routealt-line") ? map.queryRenderedFeatures(box, { layers: ["routealt-line", "routealt-label"] }) : [];
      if (altHit.length && !state.navigating) { selectAlt(altHit[0].properties.idx); return; }
      if (!hits.length) {
        // conditions overlays: a tap tells the value under the finger
        const bits = [];
        if (settings.avalanche && map.getLayer("avalanche-fill")) {
          const av = map.queryRenderedFeatures(e.point, { layers: ["avalanche-fill"] });
          if (av.length && overlays.avalanche) bits.push(overlays.avalanche.describe(av[0]));
        }
        if (settings.snowfall && overlays.snowfall) {
          const cm = overlays.snowfall.valueAt(e.lngLat), hr = overlays.snowfall.hour;
          if (cm != null && hr == null) bits.push(cm >= 0.5 ? `Neuschnee 24 h: ~${cm < 10 ? cm.toFixed(1) : Math.round(cm)} cm` : "Kein Neuschnee in 24 h");
          else if (cm != null) bits.push(`${$("wx-time").textContent}: ${cm >= 0.05 ? cm.toFixed(1) + " cm Schnee/h" : "kein Schneefall"}`);
        }
        if (bits.length) { toast(bits.join(" · ")); return; }
        if (!$("card").hidden) hideCard();
        return;
      }
      hits.sort((a, b) => CLICKABLE.indexOf(a.layer.id) - CLICKABLE.indexOf(b.layer.id));
      const f = hits[0], pr = f.properties || {}, id = f.layer.id;
      const at = [e.lngLat.lng, e.lngLat.lat];
      if (id === "peak-label") {
        const coord = f.geometry.coordinates;
        const peak = { name: pr["name:de"] || pr.name || "Gipfel", sub: pr.ele ? `${pr.ele} m` : "", coord };
        openPlace(peak, { info: "Gipfel", extra: [{ label: "Aufstieg planen", primary: true, fn: () => planAscent(peak) }] });
      } else if (id === "traffic-dot") {
        const ev = state.traffic.find((x) => N.haversine(x.coord, f.geometry.coordinates) < 30);
        showCard({ title: ev ? ev.label : "Verkehrsmeldung", sub: ev ? ev.sub || ev.title : "",
          info: ev ? [ev.delayMin ? `+${ev.delayMin} min` : "", ev.desc].filter(Boolean).join(" · ") : "", actions: [] });
      } else if (id === "tracks-line") {
        const t = TopoGpx.load().find((x) => x.id === pr.id);
        if (!t) return;
        openTrack(t);
      } else {
        const kind = id.replace("-line", "");
        if (kind === "whitewater") {
          const full = whitewater && whitewater.features.find((x) => x.properties.id === pr.id);
          const cs = full ? full.geometry.coordinates : f.geometry.coordinates;
          const p = full ? full.properties : pr;
          const extra = [
            { label: "Zum Einstieg", primary: true, fn: () => { hideCard(); selectDest({ name: `${p.river} (Einstieg)`, sub: p.section, coord: cs[0] }); } },
            { label: "Zum Ausstieg", fn: () => { hideCard(); selectDest({ name: `${p.river} (Ausstieg)`, sub: p.section, coord: cs[cs.length - 1] }); } },
          ];
          if (p.url) extra.push({ label: "rivermap", fn: () => { location.href = p.url; } });
          openPlace({ name: p.river || "Wildwasser", sub: p.section, coord: at }, {
            title: p.river || "Wildwasser", sub: p.section,
            tag: { text: p.label || "WW", color: WW_COL(+p.g || 0) },
            info: [p.spot ? `Stellen ${p.spot}` : "", p.exact ? N.fmtDist(lineLen(cs)) : "Verlauf vereinfacht"].filter(Boolean).join(" · "),
            extra,
          });
          return;
        }
        const full = overlays.trails && overlays.trails.find(kind, pr.id);
        const cs = full ? full.geometry.coordinates : f.geometry.coordinates;
        const name = pr.name || { hiking: "Wanderweg", mtb: "MTB-Trail", whitewater: "Wildwasser-Abschnitt", gravel: "Unbefestigter Weg", roadbike: "Radweg" }[kind];
        let tag = null;
        if (kind === "hiking") tag = { text: "T" + pr.sac, color: SAC_COL[pr.sac] || "#555" };
        if (kind === "mtb") tag = { text: "S" + pr.mtb, color: MTB_COL[pr.mtb] || "#555" };
        if (kind === "whitewater") tag = { text: pr.label || "WW", color: WW_COL(+pr.grade || 0) };
        const point = { name, sub: "", coord: at };
        const extra = [];
        if (kind === "whitewater" && cs.length > 1) {
          extra.push({ label: "Zum Einstieg", primary: true, fn: () => { hideCard(); selectDest({ name: name + " (Einstieg)", sub: "", coord: cs[0] }); } });
          extra.push({ label: "Zum Ausstieg", fn: () => { hideCard(); selectDest({ name: name + " (Ausstieg)", sub: "", coord: cs[cs.length - 1] }); } });
        }
        openPlace(point, { title: name, sub: full ? N.fmtDist(lineLen(cs)) + " Abschnitt" : "", tag, extra });
      }
    });

    // ---- GPX tracks ----
    function renderTracks() {
      const src = map.getSource("tracks");
      if (src) src.setData(TopoGpx.geojson(TopoGpx.load()));
    }
    function openTrack(t) {
      const start = t.coords[0], end = t.coords[t.coords.length - 1];
      showCard({ title: t.name, sub: `${N.fmtDist(t.length)}${t.ascent ? ` · ${t.ascent} Hm` : ""}`, actions: [
        { label: "Zum Start", primary: true, fn: () => { hideCard(); selectDest({ name: t.name + " (Start)", sub: "", coord: [start[0], start[1]] }); } },
        { label: "Zum Ende", fn: () => { hideCard(); selectDest({ name: t.name + " (Ende)", sub: "", coord: [end[0], end[1]] }); } },
        { label: "Ganzer Track", fn: () => fitCoords(t.coords) },
      ] });
    }
    function fitCoords(cs) {
      const b = new maplibregl.LngLatBounds(); cs.forEach((c) => b.extend([c[0], c[1]]));
      setFollow(false);
      map.fitBounds(b, { padding: { top: 60, bottom: $("bottom").offsetHeight + 30, left: 40, right: 40 }, duration: 700 });
    }
    function renderTrackList() {
      const ul = $("tr-list"); ul.innerHTML = "";
      const list = TopoGpx.load();
      if (!list.length) { const li = document.createElement("li"); li.className = "t-sub"; li.textContent = "Noch keine Tracks importiert."; ul.appendChild(li); }
      list.forEach((t) => {
        const li = document.createElement("li");
        const dot = document.createElement("span"); dot.className = "sw-dot"; dot.style.background = t.color;
        const txt = document.createElement("div"); txt.className = "t-txt";
        const n = document.createElement("div"); n.className = "t-name"; n.textContent = t.name;
        const sub = document.createElement("div"); sub.className = "t-sub"; sub.textContent = `${N.fmtDist(t.length)}${t.ascent ? ` · ${t.ascent} Hm` : ""}`;
        txt.append(n, sub);
        txt.addEventListener("click", () => { $("tracks").hidden = true; $("bottom").hidden = false; if (!t.visible) toggle(); fitCoords(t.coords); openTrack(t); });
        const vis = document.createElement("button"); vis.type = "button"; vis.textContent = t.visible ? "Ausblenden" : "Zeigen";
        const toggle = () => { const all = TopoGpx.load(); const x = all.find((y) => y.id === t.id); x.visible = !x.visible; TopoGpx.save(all); renderTracks(); renderTrackList(); };
        vis.addEventListener("click", toggle);
        const del = document.createElement("button"); del.type = "button"; del.textContent = "Löschen";
        del.addEventListener("click", () => { TopoGpx.save(TopoGpx.load().filter((y) => y.id !== t.id)); renderTracks(); renderTrackList(); });
        li.append(dot, txt, vis, del); ul.appendChild(li);
      });
    }
    function importGpx(text, name) {
      try {
        const t = TopoGpx.add(text, name);
        renderTracks(); renderTrackList();
        $("tracks").hidden = true; $("bottom").hidden = false;
        fitCoords(t.coords);
        openTrack(t);
        toast(`„${t.name}“ importiert`);
      } catch (e) { toast(e.message); }
    }
    let watchId = null;
    function startGps() {
      if (watchId != null || !("geolocation" in navigator)) return;
      watchId = navigator.geolocation.watchPosition(
        (p) => onLocation([p.coords.longitude, p.coords.latitude], p.coords.heading, p.coords.speed, p.coords.accuracy),
        (err) => toast("Standort nicht verfügbar: " + err.message),
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
      );
    }
    function stopGps() { if (watchId != null) { navigator.geolocation.clearWatch(watchId); watchId = null; } }
    // Android calls this when the phone app goes to the background / comes back
    function setActive(on) { if (on) startGps(); else if (!state.navigating) stopGps(); }
    window.topoApp = { importGpx, setActive }; // called by Android
    $("btn-tracks").addEventListener("click", () => { hideResults(); renderTrackList(); $("tracks").hidden = false; $("bottom").hidden = true; });
    $("tr-close").addEventListener("click", () => { $("tracks").hidden = true; $("bottom").hidden = false; });
    $("tr-file").addEventListener("change", async (e) => {
      for (const f of e.target.files) importGpx(await f.text(), f.name);
      e.target.value = "";
    });
    $("c-close").addEventListener("click", () => { hideCard(); if (!state.dest) setDestPin(null); });
    map.on("load", renderTracks);
    if (bridge && bridge.onWebReady) bridge.onWebReady();
    // Long press anywhere on the map -> destination pin + route preview
    let lastPick = 0;
    function pickPoint(lngLat) {
      if (state.navigating || Date.now() - lastPick < 1200) return;
      lastPick = Date.now();
      hideResults();
      const coord = [lngLat.lng, lngLat.lat];
      try { navigator.vibrate && navigator.vibrate(25); } catch (e) { /* ignore */ }
      if (!state.dest) setDestPin(coord);
      const fallback = { name: "Markierter Punkt", sub: `${coord[1].toFixed(5)}, ${coord[0].toFixed(5)}`, coord };
      openPlace(fallback);
      N.reverse(coord).then((p) => {
        if (!p || $("card").hidden || lastCard.title !== fallback.name) return;
        openPlace(Object.assign(p, { coord }));
      }).catch(() => {});
    }
    let lp = null;
    const cancelLp = () => { if (lp) { clearTimeout(lp.t); lp = null; } };
    map.on("touchstart", (e) => {
      cancelLp();
      if (!e.originalEvent || e.originalEvent.touches.length !== 1) return;
      const pt = e.point, ll = e.lngLat;
      lp = { pt, t: setTimeout(() => { lp = null; pickPoint(ll); }, 550) };
    });
    map.on("touchmove", (e) => {
      if (lp && (Math.abs(e.point.x - lp.pt.x) > 12 || Math.abs(e.point.y - lp.pt.y) > 12)) cancelLp();
    });
    map.on("touchend", cancelLp);
    map.on("touchcancel", cancelLp);
    map.on("movestart", (e) => { if (e.originalEvent) cancelLp(); });
    map.on("contextmenu", (e) => pickPoint(e.lngLat)); // right click on desktop; touch is guarded by lastPick
    document.getElementById("map").addEventListener("contextmenu", (e) => e.preventDefault());
    initSettingsUi();

    if ("geolocation" in navigator) startGps(); else toast("Kein GPS verfügbar");
  }

  // ---------------- Car API (called from Kotlin) ----------------
  // ---- Android Auto: own controls (always visible), placed inside the visible area ----
  state.northUp = false;
  function placeCarControls() {
    if (!CAR) return;
    const c = $("car-ctl");
    c.hidden = false;
    // bottom-right corner: zoom +/- and compass in a column, scale to their left
    c.style.left = "auto";
    c.style.right = state.padding.right + 14 + "px";
    c.style.bottom = state.padding.bottom + 14 + "px";
    const sc = document.querySelector(".maplibregl-ctrl-bottom-right");
    if (sc) { sc.style.right = state.padding.right + 92 + "px"; sc.style.bottom = state.padding.bottom + 10 + "px"; }
  }
  if (CAR) {
    map.on("rotate", () => { const n = $("cc-needle"); if (n) n.style.transform = `rotate(${-map.getBearing()}deg)`; });
    map.on("load", placeCarControls);
  }
  function carAction(act) {
    if (act === "zoomin" || act === "zoomout") {
      if (state.navigating) state.userZoomUntil = Date.now() + 15000;
      map.easeTo({ zoom: map.getZoom() + (act === "zoomin" ? 1 : -1), duration: 250 });
    } else if (act === "north") {
      state.northUp = !state.northUp;
      if (state.navigating) { if (!state.northUp) anim.toB = anim.bearing; }
      map.easeTo({ bearing: state.northUp || !state.navigating ? 0 : anim.bearing, duration: 400 });
    }
  }

  window.topo = {
    // A tap on the car screen (CSS px): hit-test our own controls
    tap(x, y) {
      const el = document.elementFromPoint(x, y);
      const b = el && el.closest("[data-act]");
      if (!b) return false;
      b.classList.add("flash"); setTimeout(() => b.classList.remove("flash"), 180);
      carAction(b.dataset.act);
      return true;
    },
    setLocation(lon, lat, bearing, speed, acc) { onLocation([lon, lat], bearing, speed, acc); },
    setRoute(coords, maxspeeds, refs) {
      state.route = N.geomRoute(coords, maxspeeds, refs);
      state.route.mode = "car";
      state.tracker = new N.Tracker(state.route);
      state.loc = null;
      setRouteLine(coords);
      refreshTraffic();
      loadExits();
    },
    clearRoute() {
      state.route = null; state.tracker = null; state.loc = null;
      setRouteLine(null);
      clearTraffic();
      setExits([]);
      $("speed").hidden = true;
    },
    addHistory(name, sub, lon, lat) { addHistory({ name, sub, coord: [lon, lat] }); },
    setAlternatives(list, sel) {
      state.alts = (list || []).map((x) => ({ coords: x.c, duration: x.d, distance: x.m }));
      state.altIdx = sel || 0;
      renderAlts();
    },
    setStops(list) { state.stops = (list || []).map((c, i) => ({ name: `Stopp ${i + 1}`, coord: c })); renderStops(); },
    setNavigating(on) {
      setNavMode(!!on);
      requestAnimationFrame(() => requestAnimationFrame(() => { setFollow(true); updateSpeed(); updateTrafficAhead(); if (on) settleNavCamera(); }));
    },
    fitRoute() { fitRoute(); },
    recenter() { setFollow(true); },
    setSystemDark(dark) {
      if (CAR && (settings.carTheme || "sun") === "sun") return; // sun decides
      carDark = !!dark;
      if (settings.theme === "auto") applySettings(settings);
    },
    setManeuverLabel(lon, lat, text) { if (lon == null) setManeuverLabel(null); else setManeuverLabel([lon, lat], text); },
    toggle3d() {
      if (state.navigating) { setSetting("nav3d", !settings.nav3d); return; }
      state.view3d = !state.view3d;
      applyTerrain();
      map.easeTo({ pitch: targetPitch(), bearing: state.view3d ? map.getBearing() : 0, duration: 700 });
    },
    panBy(dx, dy) { setFollow(false); map.panBy([dx, dy], { duration: 0 }); },
    fling(vx, vy) { setFollow(false); map.panBy([vx * 0.25, vy * 0.25], { duration: 600, easing: (t) => 1 - Math.pow(1 - t, 3) }); },
    zoomBy(delta, x, y) {
      if (state.navigating) state.userZoomUntil = Date.now() + 15000;
      const around = x != null && x >= 0 && !state.follow ? map.unproject([x, y]) : undefined;
      map.easeTo({ zoom: map.getZoom() + delta, around, duration: 250 });
    },
    setPadding(top, right, bottom, left) {
      state.padding = { top, right, bottom, left };
      placeCarControls();
      camera(true);
    },
  };

  if (CAR) map.on("load", () => { const src = map.getSource("tracks"); if (src) src.setData(TopoGpx.geojson(TopoGpx.load())); });
  if (bridge && bridge.onMapReady) map.once("load", () => { pushPlaces(); bridge.onMapReady(); });
})();
