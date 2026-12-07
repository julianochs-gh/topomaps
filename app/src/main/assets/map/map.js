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
  };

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
    if (immediate) opts.zoom = nav ? 16.5 : Math.max(map.getZoom(), 14);
    map.easeTo(opts);
  }

  function setFollow(f) {
    state.follow = f;
    $("recenter").hidden = f || CAR;
    if (bridge && bridge.onFollowChanged) bridge.onFollowChanged(f);
    if (f) camera(true);
  }

  map.on("dragstart", () => setFollow(false));
  map.on("load", () => {
    state.styleReady = true;
    drawMe();
    if (state.route) setRouteLine(state.route.coords);
    applyTerrain();
  });
  map.on("zoomend", drawMe);

  function onLocation(coord, bearing, speed, acc) {
    const prev = state.me;
    let b = bearing;
    if ((b == null || isNaN(b) || (speed != null && speed < 1)) && prev) b = prev.bearing;
    state.me = { coord, bearing: b || 0, speed, acc };
    drawMe();
    if (state.firstFix) { state.firstFix = false; camera(true); }
    else camera(false);
    if (state.navigating && state.tracker) progress();
  }

  // ---------------- Navigation (phone UI) ----------------
  function setNavMode(on) {
    state.navigating = on;
    root.classList.toggle("nav", on);
    applyTerrain();
  }

  function progress() {
    const p = state.tracker.update(state.me.coord);
    if (!p) return;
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
      const r = await N.route(state.me.coord, state.dest.coord);
      state.route = r; state.tracker = new N.Tracker(r);
      setRouteLine(r.coords);
      toast("Route neu berechnet");
    } catch (e) { toast(e.message); }
  }

  async function selectDest(d) {
    hideResults();
    if (!state.me) { toast("Noch kein Standort – bitte GPS aktivieren"); return; }
    state.dest = d;
    $("q").value = d.name;
    $("clear").hidden = false;
    try {
      const r = await N.route(state.me.coord, d.coord);
      state.route = r;
      setRouteLine(r.coords);
      $("s-title").textContent = d.name;
      $("s-sub").textContent = `${N.fmtDist(r.distance)} · ${N.fmtDur(r.duration)}`;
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
    setFollow(true);
    if (state.me) progress();
  }

  function stopNav() {
    setNavMode(false);
    state.route = null; state.tracker = null; state.dest = null;
    setRouteLine(null);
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
  const RANGES = ["contourWidth", "contourOpacity", "roadWidth", "exaggeration", "navPitch", "browsePitch"];
  const fmtOf = (k, v) => (k.endsWith("Pitch") ? Math.round(v) + "°" : fmt(v));
  const SEGS = ["contourSpacing", "theme"];

  function syncSettingsUi() {
    for (const k of RANGES) {
      const el = $("st-" + k);
      el.value = settings[k];
      el.nextElementSibling.textContent = fmtOf(k, settings[k]);
    }
    $("st-contourLabels").checked = !!settings.contourLabels;
    $("st-nav3d").checked = !!settings.nav3d;
    for (const k of SEGS) {
      for (const b of $("st-" + k).querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === String(settings[k]));
    }
    for (const b of $("st-accent").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === settings.accent);
  }

  function initSettingsUi() {
    for (const k of RANGES) {
      $("st-" + k).addEventListener("input", (e) => setSetting(k, +e.target.value));
    }
    $("st-contourLabels").addEventListener("change", (e) => setSetting("contourLabels", e.target.checked));
    $("st-nav3d").addEventListener("change", (e) => setSetting("nav3d", e.target.checked));
    $("st-contourSpacing").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (btn) setSetting("contourSpacing", +btn.dataset.v);
    });
    $("st-theme").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (btn) setSetting("theme", btn.dataset.v);
    });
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
  window.addEventListener("storage", () => {
    const prev = settings;
    settings = S.loadSettings();
    applySettings(prev);
    if (!CAR) syncSettingsUi();
  });

  // ---------------- Phone wiring ----------------
  if (!CAR) {
    $("searchbar").addEventListener("submit", (e) => { e.preventDefault(); const q = $("q").value.trim(); if (q) search(q); });
    $("q").addEventListener("input", () => { $("clear").hidden = !$("q").value; });
    $("clear").addEventListener("click", () => { $("q").value = ""; $("clear").hidden = true; hideResults(); });
    $("recenter").addEventListener("click", () => setFollow(true));
    $("s-cancel").addEventListener("click", () => stopNav());
    $("s-go").addEventListener("click", () => (state.navigating ? stopNav() : startNav()));
    $("btn-3d").addEventListener("click", () => window.topo.toggle3d());
    map.on("click", hideResults);
    map.on("contextmenu", (e) => {
      if (state.navigating) return;
      selectDest({ name: "Markierter Punkt", sub: "", coord: [e.lngLat.lng, e.lngLat.lat] });
    });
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
    setRoute(coords) { state.route = { coords }; setRouteLine(coords); },
    clearRoute() { state.route = null; setRouteLine(null); },
    setNavigating(on) { setNavMode(!!on); setFollow(true); },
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
      const around = x != null && x >= 0 && !state.follow ? map.unproject([x, y]) : undefined;
      map.easeTo({ zoom: map.getZoom() + delta, around, duration: 250 });
    },
    setPadding(top, right, bottom, left) {
      state.padding = { top, right, bottom, left };
      camera(true);
    },
  };

  if (bridge && bridge.onMapReady) map.once("load", () => bridge.onMapReady());
})();
