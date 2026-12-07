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
  let carDark = null; // set by Android Auto (day/night), null = follow the system
  const mqDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function themeName() {
    if (settings.theme === "light" || settings.theme === "dark") return settings.theme;
    if (carDark !== null) return carDark ? "dark" : "light";
    return mqDark && !mqDark.matches ? "light" : "dark";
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
    attributionControl: false,
    fadeDuration: 150,
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-right");
  map.on("styleimagemissing", (e) => {
    if (e.id === "puck" && !map.hasImage("puck")) map.addImage("puck", S.puckImage(S.palette(settings, themeName())), { pixelRatio: 2 });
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
  function pushPlaces() { if (bridge && bridge.onPlaces) bridge.onPlaces(JSON.stringify(places)); }
  function savePlaces() {
    try { localStorage.setItem(PKEY, JSON.stringify(places)); } catch (e) { /* ignore */ }
    pushPlaces();
  }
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
  const want3d = () => (state.navigating ? settings.nav3d : state.view3d);

  function applyTerrain() {
    const on = want3d();
    const b = $("btn-3d");
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    if (!state.styleReady) return;
    try {
      map.setTerrain(on ? { source: "dem", exaggeration: settings.exaggeration } : null);
    } catch (e) { console.warn("terrain", e); }
  }

  function targetPitch() {
    if (state.navigating) return settings.nav3d ? settings.navPitch : 40;
    return state.view3d ? settings.browsePitch : 0;
  }

  // ---------------- drawing ----------------
  function drawMe() {
    const src = map.getSource("me");
    if (!src || !state.me) return;
    const lat = state.me.coord[1];
    src.setData({
      type: "Feature",
      geometry: { type: "Point", coordinates: state.me.coord },
      properties: { bearing: state.me.bearing || 0, accPx: Math.min(200, (state.me.acc || 0) / mPerPx(lat, map.getZoom())) },
    });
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

  function camera(immediate) {
    if (!state.follow || !state.me) return;
    const nav = state.navigating;
    const pad = Object.assign({}, state.padding);
    if (nav) pad.top += Math.round((map.getContainer().clientHeight - pad.top - pad.bottom) * 0.35);
    const opts = {
      center: state.me.coord,
      bearing: nav ? state.me.bearing || map.getBearing() : (state.view3d ? map.getBearing() : 0),
      pitch: targetPitch(),
      padding: pad,
      duration: immediate ? 600 : 900,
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

  function setFollow(f) {
    state.follow = f;
    $("recenter").hidden = f || CAR;
    if (bridge && bridge.onFollowChanged) bridge.onFollowChanged(f);
    if (f) camera(true);
  }

  map.on("dragstart", () => setFollow(false));
  map.on("zoomstart", (e) => { if (e.originalEvent && state.navigating) state.userZoomUntil = Date.now() + 15000; });
  const overlays = {};
  function applyOverlays() {
    for (const k of ["hiking", "mtb", "whitewater"]) if (overlays[k]) overlays[k].setEnabled(!!settings[k]);
    if (overlays.cycleroutes) overlays.cycleroutes.setEnabled(!!settings.roadbike);
  }
  map.on("load", () => {
    state.styleReady = true;
    try {
      for (const k of ["hiking", "mtb", "whitewater", "cycleroutes"]) overlays[k] = new TopoTrails.Overlay(map, k);
      applyOverlays();
    } catch (e) { console.error("overlays", e); }
    S.applySettings(map, settings, null, themeName());
    drawMe();
    if (state.route) setRouteLine(state.route.coords);
    applyTerrain();
  });
  map.on("zoomend", drawMe);
  window.__topo = { map, state, overlays }; // debugging / automated checks

  function onLocation(coord, bearing, speed, acc) {
    const prev = state.me;
    let b = bearing;
    if ((b == null || isNaN(b) || (speed != null && speed < 1)) && prev) b = prev.bearing;
    state.me = { coord, bearing: b || 0, speed, acc };
    drawMe();
    if (state.firstFix) { state.firstFix = false; camera(true); }
    else camera(false);
    if (state.tracker) {
      const p = state.tracker.update(coord);
      if (p) {
        state.loc = p;
        if (!CAR && state.navigating) progress(p);
        updateTrafficAhead();
      }
    }
    updateSpeed();
  }

  // ---------------- Speed ----------------
  function updateSpeed() {
    const el = $("speed");
    const isCarRoute = state.route && (CAR || state.route.mode === "car");
    if (!state.navigating || !isCarRoute || !state.me) { el.hidden = true; return; }
    const kmh = state.me.speed != null && !isNaN(state.me.speed) ? Math.max(0, Math.round(state.me.speed * 3.6)) : null;
    const lim = state.loc ? state.loc.maxspeed : 0;
    const L = $("sp-limit");
    L.hidden = !lim;
    L.classList.toggle("none", lim === -1);
    if (lim > 0) L.firstElementChild.textContent = lim;
    $("sp-cur").firstElementChild.textContent = kmh == null ? "–" : kmh;
    el.classList.toggle("over", lim > 0 && kmh != null && kmh > lim + 3);
    if (CAR) {
      el.style.left = state.padding.left + 14 + "px";
      el.style.bottom = state.padding.bottom + 14 + "px";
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
    if (!CAR) {
      const chip = $("traffic-chip");
      chip.textContent = text;
      chip.hidden = !text;
      if (text) chip.style.top = $("banner").getBoundingClientRect().bottom + 8 + "px";
    } else if (text !== state.trafficText && bridge && bridge.onTrafficAhead) {
      bridge.onTrafficAhead(text);
    }
    state.trafficText = text;
  }

  // ---------------- Navigation (phone UI) ----------------
  function setNavMode(on) {
    state.navigating = on;
    root.classList.toggle("nav", on);
    applyTerrain();
  }

  function progress(p) {
    if (!p || !p.step) return;
    if (p.arrived) { toast("Ziel erreicht"); stopNav(); return; }
    if (p.offRoute && Date.now() - state.lastReroute > 15000) { state.lastReroute = Date.now(); reroute(); }
    $("b-dist").textContent = N.fmtDist(p.distToStep);
    $("b-instr").textContent = p.step.text;
    $("b-icon").innerHTML = `<use href="#m-${p.step.icon}"/>`;
    const eta = new Date(Date.now() + p.timeRemaining * 1000);
    $("s-title").textContent = `${N.fmtClock(eta)} Ankunft`;
    $("s-sub").textContent = `${N.fmtDist(p.remaining)} · ${N.fmtDur(p.timeRemaining)}`;
  }

  async function reroute() {
    if (!state.me || !state.dest) return;
    try {
      const r = await N.route(state.me.coord, state.dest.coord, state.route ? state.route.mode : settings.travelMode);
      state.route = r; state.tracker = new N.Tracker(r);
      setRouteLine(r.coords);
      refreshTraffic();
      toast("Route neu berechnet");
    } catch (e) { toast(e.message); }
  }

  async function selectDest(d, keepHistory) {
    hideResults();
    if (!state.me) { toast("Noch kein Standort – bitte GPS aktivieren"); return; }
    state.dest = d;
    setDestPin(d.coord);
    if (!keepHistory) addHistory(d);
    $("q").value = d.name;
    $("clear").hidden = false;
    clearTraffic();
    try {
      const r = await N.route(state.me.coord, d.coord, settings.travelMode || "car");
      state.route = r;
      state.tracker = null;
      setRouteLine(r.coords);
      $("s-title").textContent = d.name;
      $("s-sub").textContent = `${N.fmtDist(r.distance)} · ${N.fmtDur(r.duration)}` + (d.sub ? ` · ${d.sub}` : "");
      $("s-fav").setAttribute("aria-pressed", isFav(d) ? "true" : "false");
      $("s-fav").hidden = false;
      $("s-mode").hidden = false;
      syncMode();
      refreshTraffic();
      $("s-go").textContent = "Start"; $("s-go").className = "btn primary";
      $("s-cancel").hidden = false;
      $("sheet").hidden = false;
      $("searchbar").hidden = true;
      fitRoute();
    } catch (e) { toast(e.message); }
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

  function startNav() {
    setNavMode(true);
    state.tracker = new N.Tracker(state.route);
    $("searchbar").hidden = true; $("banner").hidden = false;
    $("s-go").textContent = "Beenden"; $("s-go").className = "btn danger";
    $("s-cancel").hidden = true;
    $("s-mode").hidden = true;
    $("s-fav").hidden = true;
    setFollow(true);
    if (state.me) onLocation(state.me.coord, state.me.bearing, state.me.speed, state.me.acc);
  }

  function stopNav() {
    setNavMode(false);
    state.route = null; state.tracker = null; state.dest = null; state.loc = null;
    setRouteLine(null);
    setDestPin(null);
    clearTraffic();
    $("speed").hidden = true;
    $("banner").hidden = true; $("sheet").hidden = true; $("searchbar").hidden = false;
    $("q").value = ""; $("clear").hidden = true;
    setFollow(true);
  }

  // ---------------- Search UI ----------------
  let searchSeq = 0;
  async function search(q) {
    const seq = ++searchSeq;
    const ul = $("results");
    ul.hidden = false;
    ul.innerHTML = '<li class="r-empty">Suche …</li>';
    try {
      const res = await N.geocode(q, state.me ? state.me.coord : map.getCenter().toArray());
      if (seq !== searchSeq) return;
      ul.innerHTML = "";
      if (!res.length) { ul.innerHTML = '<li class="r-empty">Nichts gefunden</li>'; return; }
      for (const r of res) {
        const li = document.createElement("li");
        const a = document.createElement("div"); a.className = "r-name"; a.textContent = r.name;
        const b = document.createElement("div"); b.className = "r-sub"; b.textContent = r.sub;
        li.append(a, b);
        li.addEventListener("click", () => selectDest(r));
        ul.appendChild(li);
      }
    } catch (e) {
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
        li.addEventListener("click", () => selectDest(p));
        ul.appendChild(li);
      }
    };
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
  function applySettings(prev) {
    if (state.styleReady) S.applySettings(map, settings, prev, themeName());
    applyUiTheme();
    applyTerrain();
    applyOverlays();
    if (state.follow) camera(false);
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
  const RANGES = ["contourWidth", "contourOpacity", "roadWidth", "exaggeration", "navPitch", "browsePitch", "snowline", "navZoom"];
  const fmtOf = (k, v) => (k.endsWith("Pitch") ? Math.round(v) + "°" : k === "snowline" ? Math.round(v) + " m"
    : k === "navZoom" ? String(v).replace(".", ",") : fmt(v));
  const SEGS = ["contourSpacing", "theme", "placeLevel"];
  const SWITCHES = ["contourLabels", "nav3d", "placeLabels", "snow", "slope", "slopeSnowOnly", "peakLabels", "water", "hiking", "mtb", "gravel", "roadbike", "whitewater", "navAutoZoom"];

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
    if (e.key === PKEY) { places = loadPlaces(); pushPlaces(); return; }
    const prev = settings;
    settings = S.loadSettings();
    applySettings(prev);
    if (!CAR) syncSettingsUi();
  });

  // ---------------- Phone wiring ----------------
  if (!CAR) {
    $("searchbar").addEventListener("submit", (e) => { e.preventDefault(); const q = $("q").value.trim(); if (q) search(q); });
    $("q").addEventListener("input", () => {
      $("clear").hidden = !$("q").value;
      if (!$("q").value) renderPlaces(); else $("results").hidden = true;
    });
    $("q").addEventListener("focus", () => { if (!$("q").value) renderPlaces(); });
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
    $("clear").addEventListener("click", () => { $("q").value = ""; $("clear").hidden = true; renderPlaces(); });
    $("recenter").addEventListener("click", () => setFollow(true));
    $("s-cancel").addEventListener("click", () => stopNav());
    $("s-go").addEventListener("click", () => (state.navigating ? stopNav() : startNav()));
    $("btn-3d").addEventListener("click", () => window.topo.toggle3d());
    map.on("click", hideResults);
    // Long press anywhere on the map -> destination pin + route preview
    let lastPick = 0;
    function pickPoint(lngLat) {
      if (state.navigating || Date.now() - lastPick < 1200) return;
      lastPick = Date.now();
      hideResults();
      const coord = [lngLat.lng, lngLat.lat];
      try { navigator.vibrate && navigator.vibrate(25); } catch (e) { /* ignore */ }
      setDestPin(coord);
      const fallback = { name: "Markierter Punkt", sub: `${coord[1].toFixed(5)}, ${coord[0].toFixed(5)}`, coord };
      $("s-title").textContent = fallback.name;
      $("s-sub").textContent = "Route wird berechnet …";
      $("s-traffic").hidden = true;
      $("sheet").hidden = false;
      $("searchbar").hidden = true;
      N.reverse(coord)
        .then((p) => selectDest(p ? Object.assign(p, { coord }) : fallback))
        .catch(() => selectDest(fallback));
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

    if ("geolocation" in navigator) {
      navigator.geolocation.watchPosition(
        (p) => onLocation([p.coords.longitude, p.coords.latitude], p.coords.heading, p.coords.speed, p.coords.accuracy),
        (err) => toast("Standort nicht verfügbar: " + err.message),
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
      );
    } else toast("Kein GPS verfügbar");
  }

  // ---------------- Car API (called from Kotlin) ----------------
  window.topo = {
    setLocation(lon, lat, bearing, speed, acc) { onLocation([lon, lat], bearing, speed, acc); },
    setRoute(coords, maxspeeds, refs) {
      state.route = N.geomRoute(coords, maxspeeds, refs);
      state.route.mode = "car";
      state.tracker = new N.Tracker(state.route);
      state.loc = null;
      setRouteLine(coords);
      refreshTraffic();
    },
    clearRoute() {
      state.route = null; state.tracker = null; state.loc = null;
      setRouteLine(null);
      clearTraffic();
      $("speed").hidden = true;
    },
    addHistory(name, sub, lon, lat) { addHistory({ name, sub, coord: [lon, lat] }); },
    setNavigating(on) { setNavMode(!!on); setFollow(true); updateSpeed(); updateTrafficAhead(); },
    fitRoute() { fitRoute(); },
    recenter() { setFollow(true); },
    setSystemDark(dark) {
      carDark = !!dark;
      if (settings.theme === "auto") applySettings(settings);
    },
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
      camera(true);
    },
  };

  if (bridge && bridge.onMapReady) map.once("load", () => { pushPlaces(); bridge.onMapReady(); });
})();
