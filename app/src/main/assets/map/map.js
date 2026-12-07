(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const CAR = params.get("mode") === "car";
  if (CAR) document.documentElement.classList.add("car");

  const N = window.TopoNav;
  const $ = (id) => document.getElementById(id);
  const bridge = window.TopoBridge || null; // Android JavascriptInterface (optional)

  // ---------------- Map ----------------
  const map = new maplibregl.Map({
    container: "map",
    style: TopoStyle.buildStyle(),
    center: [10.45, 51.16],
    zoom: 6,
    maxPitch: 60,
    attributionControl: { compact: true },
    pitchWithRotate: !CAR,
    fadeDuration: 150,
  });
  map.on("styleimagemissing", (e) => {
    if (e.id === "puck" && !map.hasImage("puck")) map.addImage("puck", TopoStyle.puckImage(), { pixelRatio: 2 });
  });

  const state = {
    me: null,          // {coord:[lon,lat], bearing, speed, acc}
    follow: true,
    navigating: false,
    route: null,
    tracker: null,
    dest: null,
    lastReroute: 0,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    firstFix: true,
  };

  const mPerPx = (lat, z) => (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * Math.pow(2, z));

  function drawMe() {
    const src = map.getSource("me");
    if (!src || !state.me) return;
    const [lon, lat] = state.me.coord;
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
      bearing: nav ? state.me.bearing || map.getBearing() : 0,
      pitch: nav ? 50 : 0,
      padding: pad,
      duration: immediate ? 0 : 900,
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
  map.on("load", () => { drawMe(); if (state.route) setRouteLine(state.route.coords); });
  map.on("zoomend", drawMe);

  function onLocation(coord, bearing, speed, acc) {
    const prev = state.me;
    let b = bearing;
    if ((b == null || isNaN(b) || (speed != null && speed < 1)) && prev) b = prev.bearing;
    state.me = { coord, bearing: b || 0, speed, acc };
    drawMe();
    if (state.firstFix) { state.firstFix = false; camera(true); }
    else camera(false);
    if (state.navigating) progress();
  }

  // ---------------- Navigation (phone UI) ----------------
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
      fitRoute();
      $("s-title").textContent = d.name;
      $("s-sub").textContent = `${N.fmtDist(r.distance)} · ${N.fmtDur(r.duration)}`;
      $("s-go").textContent = "Start"; $("s-go").className = "btn primary";
      $("s-cancel").hidden = false;
      $("sheet").hidden = false;
    } catch (e) { toast(e.message); }
  }

  function fitRoute() {
    if (!state.route) return;
    const b = new maplibregl.LngLatBounds();
    state.route.coords.forEach((c) => b.extend(c));
    setFollow(false);
    const p = state.padding;
    map.fitBounds(b, { padding: { top: p.top + 90, bottom: p.bottom + 120, left: p.left + 40, right: p.right + 40 }, bearing: 0, pitch: 0, duration: 800 });
  }

  function startNav() {
    state.navigating = true;
    state.tracker = new N.Tracker(state.route);
    $("searchbar").hidden = true; $("banner").hidden = false;
    $("s-go").textContent = "Beenden"; $("s-go").className = "btn danger";
    $("s-cancel").hidden = true;
    setFollow(true);
    progress();
  }

  function stopNav() {
    state.navigating = false; state.route = null; state.tracker = null; state.dest = null;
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

  if (!CAR) {
    $("searchbar").addEventListener("submit", (e) => { e.preventDefault(); const q = $("q").value.trim(); if (q) search(q); });
    $("q").addEventListener("input", () => { $("clear").hidden = !$("q").value; });
    $("clear").addEventListener("click", () => {
      $("q").value = ""; $("clear").hidden = true; hideResults();
      if (!state.navigating) { state.route = null; state.dest = null; setRouteLine(null); $("sheet").hidden = true; }
    });
    $("recenter").addEventListener("click", () => setFollow(true));
    $("s-cancel").addEventListener("click", () => stopNav());
    $("s-go").addEventListener("click", () => (state.navigating ? stopNav() : startNav()));
    map.on("click", hideResults);
    map.on("contextmenu", (e) => {
      if (state.navigating) return;
      selectDest({ name: "Markierter Punkt", sub: "", coord: [e.lngLat.lng, e.lngLat.lat] });
    });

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
    setNavigating(on) { state.navigating = !!on; setFollow(true); },
    fitRoute() { fitRoute(); },
    recenter() { setFollow(true); },
    panBy(dx, dy) { setFollow(false); map.panBy([dx, dy], { duration: 0 }); },
    fling(vx, vy) { setFollow(false); map.panBy([vx * 0.25, vy * 0.25], { duration: 600, easing: (t) => 1 - Math.pow(1 - t, 3) }); },
    zoomBy(delta, x, y) {
      const around = x != null && x >= 0 ? map.unproject([x, y]) : undefined;
      if (!state.follow) map.easeTo({ zoom: map.getZoom() + delta, around, duration: 250 });
      else map.easeTo({ zoom: map.getZoom() + delta, duration: 250 });
    },
    setPadding(top, right, bottom, left) {
      state.padding = { top, right, bottom, left };
      camera(true);
    },
  };

  if (bridge && bridge.onMapReady) map.once("load", () => bridge.onMapReady());
})();
