// Routing (OSRM via FOSSGIS), geocoding (Photon) and route-progress tracking.
(function () {
  "use strict";

  const ROUTERS = {
    car: "https://routing.openstreetmap.de/routed-car/route/v1/driving/",
    bike: "https://routing.openstreetmap.de/routed-bike/route/v1/driving/",
    foot: "https://routing.openstreetmap.de/routed-foot/route/v1/driving/",
  };
  const GEOCODER = "https://photon.komoot.io/api/";
  const REVERSE = "https://photon.komoot.io/reverse";

  const R = 6371008.8;
  const rad = (d) => (d * Math.PI) / 180;

  function haversine(a, b) {
    const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Project p onto segment a-b in a local equirectangular frame; returns {t, dist}
  function projectOnSegment(p, a, b) {
    const k = Math.cos(rad(p[1]));
    const ax = a[0] * k, ay = a[1], bx = b[0] * k, by = b[1], px = p[0] * k, py = p[1];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    return { t, dist: haversine(p, q), point: q };
  }

  // ---------- German instructions ----------
  const MOD = {
    left: "links", right: "rechts", "slight left": "leicht links", "slight right": "leicht rechts",
    "sharp left": "scharf links", "sharp right": "scharf rechts", straight: "geradeaus", uturn: "wenden",
  };

  function iconFor(step) {
    const t = step.type, m = step.modifier || "straight";
    if (t === "arrive") return "arrive";
    if (t === "roundabout" || t === "rotary" || t === "roundabout turn" || t === "exit roundabout" || t === "exit rotary") return "roundabout";
    if (m === "uturn") return "uturn";
    return { left: "left", right: "right", "slight left": "slight-left", "slight right": "slight-right",
      "sharp left": "sharp-left", "sharp right": "sharp-right" }[m] || "straight";
  }

  const MOD_EN = { left: "left", right: "right", "slight left": "slightly left", "slight right": "slightly right",
    "sharp left": "sharp left", "sharp right": "sharp right", straight: "straight", uturn: "U-turn" };
  function instructionEn(step) {
    const t = step.type, m = step.modifier, road = step.name || step.ref || "";
    const onto = road ? ` onto ${road}` : "", dir = MOD_EN[m] || "";
    if (step.ferry && t !== "arrive") return road ? `Take the ferry: ${road}` : "Take the ferry";
    const ord = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
    switch (t) {
      case "depart": return road ? `Head out on ${road}` : "Start";
      case "arrive": return step.last === false ? "Stop reached" : "You have arrived";
      case "roundabout": case "rotary": case "roundabout turn":
        return step.exit ? `At the roundabout, take the ${ord(step.exit)} exit${onto}` : `Enter the roundabout${onto}`;
      case "exit roundabout": case "exit rotary": return `Exit the roundabout${onto}`;
      case "merge": return `Merge${onto}`;
      case "on ramp": return `Take the ramp${dir ? " on the " + dir : ""}${onto}`;
      case "off ramp": return `Take the exit${dir ? " on the " + dir : ""}${onto}`;
      case "fork": return `Keep ${dir || "straight"} at the fork${onto}`;
      case "end of road": return `At the end of the road turn ${dir}${onto}`;
      case "continue": case "new name": return m && m !== "straight" ? `Keep ${dir}${onto}` : `Continue${onto}`;
      default:
        if (m === "uturn") return `Make a U-turn${onto}`;
        if (m === "straight") return `Go straight${onto}`;
        return `Turn ${dir}${onto}`;
    }
  }

  function instruction(step) {
    if (window.TOPO_LANG === "en") return instructionEn(step);
    const t = step.type, m = step.modifier, road = step.name || step.ref || "";
    const onto = road ? ` auf ${road}` : "";
    const dir = MOD[m] || "";
    if (step.ferry && t !== "arrive") return road ? `Fähre nehmen: ${road}` : "Fähre nehmen";
    switch (t) {
      case "depart": return road ? `Start auf ${road}` : "Start";
      case "arrive": return step.last === false ? "Zwischenstopp erreicht" : "Ziel erreicht";
      case "roundabout": case "rotary": case "roundabout turn":
        return step.exit ? `Im Kreisverkehr ${step.exit}. Ausfahrt nehmen${onto}` : `In den Kreisverkehr${onto}`;
      case "exit roundabout": case "exit rotary": return `Kreisverkehr verlassen${onto}`;
      case "merge": return `Einfädeln${onto}`;
      case "on ramp": return `Auffahrt ${dir ? dir + " " : ""}nehmen${onto}`.replace("  ", " ");
      case "off ramp": return `Ausfahrt ${dir ? dir + " " : ""}nehmen${onto}`.replace("  ", " ");
      case "fork": return `An der Gabelung ${dir || "weiter"} halten${onto}`;
      case "end of road": return `Am Straßenende ${dir} abbiegen${onto}`;
      case "continue": case "new name":
        return m && m !== "straight" ? `${cap(dir)} halten${onto}` : `Weiter${onto}`;
      default:
        if (m === "uturn") return `Wenden${onto}`;
        if (m === "straight") return `Geradeaus${onto}`;
        return `${cap(dir)} abbiegen${onto}`;
    }
  }
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

  function fmtDist(m) {
    if (m >= 10000) return `${Math.round(m / 1000)} km`;
    if (m >= 1000) return `${(m / 1000).toFixed(1).replace(".", window.TOPO_LANG === "en" ? "." : ",")} km`;
    if (m >= 100) return `${Math.round(m / 50) * 50} m`;
    return `${Math.max(0, Math.round(m / 10) * 10)} m`;
  }
  function fmtDur(s) {
    const min = Math.round(s / 60);
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
  }
  function fmtClock(date) {
    return date.toLocaleTimeString(window.TOPO_LANG === "en" ? "en-GB" : "de-DE", { hour: "2-digit", minute: "2-digit" });
  }

  // ---------- network ----------
  // fetch with a time limit, so a hanging server never blocks the search
  async function fetchT(url, ms) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), ms);
    try { return await fetch(url, { signal: ac.signal }); } finally { clearTimeout(t); }
  }

  const NOMINATIM = "https://nominatim.openstreetmap.org/";
  function placeFromNominatim(r) {
    const a = r.address || {};
    const a0 = r.address || {};
    const name = r.name || (a0.road ? a0.road + (a0.house_number ? " " + a0.house_number : "") : "") || (r.display_name || "").split(",")[0] || "Ort";
    const street = a.road ? a.road + (a.house_number ? " " + a.house_number : "") : "";
    const city = a.city || a.town || a.village || a.municipality || "";
    const kind = r.addresstype || r.type;
    const sub = [street, a.postcode, city, PLACE_RANK[kind] ? a.county : "", a.state, a.country]
      .filter((v, i, arr) => v && v !== name && arr.indexOf(v) === i).join(", ");
    return { name, sub, coord: [+r.lon, +r.lat], rank: PLACE_RANK[kind] || 0 };
  }
  // Settlements by size: a search for "Bremen" means the city, not the village near Soest
  const PLACE_RANK = { city: 5, state: 5, town: 4, municipality: 3, village: 2, suburb: 1, hamlet: 1, locality: 1 };
  function rerank(q, list) {
    const n = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
    const nq = n(q);
    const exact = list.filter((x) => n(x.name) === nq && x.rank);
    if (!exact.length) return list;
    const best = exact.reduce((a, b) => (b.rank > a.rank ? b : a));
    if (list[0] === best || (list[0].rank || 0) >= best.rank) return list;
    return [best, ...list.filter((x) => x !== best)];
  }

  // Photon first (fast, typo-tolerant); Nominatim as fallback when Photon is slow or failing
  // Both services are hedged: Photon starts at once, Nominatim joins if Photon has not answered
  // within 1.2 s; the first useful answer wins. Typing suggestions (live) use Photon only.
  const geoCache = new Map();
  async function geocode(q, near, opts) {
    opts = opts || {};
    const key = q.trim().toLowerCase() + "|" + (near ? near.map((v) => v.toFixed(1)).join(",") : "");
    if (geoCache.has(key)) return geoCache.get(key);
    let res;
    if (opts.live) res = await geocodePhoton(q, near, opts.signal);
    else {
      res = await new Promise((resolve, reject) => {
        let pending = 2, done = false, lastErr = null, nomStarted = false;
        const ok = (r) => { if (done) return; if (r.length || pending === 1) { done = true; resolve(r); } else { pending--; startNom(); } };
        const fail = (e) => { if (done) return; lastErr = e; if (--pending <= 0) reject(lastErr); else startNom(); };
        const startNom = () => { if (nomStarted) return; nomStarted = true; geocodeNominatim(q, near).then(ok, fail); };
        geocodePhoton(q, near).then(ok, fail);
        setTimeout(startNom, 2000);
      });
    }
    res = rerank(q, res);
    if (res.length) { geoCache.set(key, res); if (geoCache.size > 60) geoCache.delete(geoCache.keys().next().value); }
    return res;
  }

  async function geocodeNominatim(q, near) {
    {
      const u = new URL(NOMINATIM + "search");
      u.searchParams.set("q", q);
      u.searchParams.set("format", "jsonv2");
      u.searchParams.set("limit", "8");
      u.searchParams.set("addressdetails", "1");
      u.searchParams.set("accept-language", "de");
      if (near && /\d/.test(q)) u.searchParams.set("viewbox", [near[0] - 1, near[1] + 0.6, near[0] + 1, near[1] - 0.6].map((v) => v.toFixed(3)).join(","));
      const r = await fetchT(u, 8000);
      if (!r.ok) throw new Error("Suche nicht erreichbar (" + r.status + ")");
      return (await r.json()).map(placeFromNominatim);
    }
  }

  // Biased to where we are, plus one unbiased query so well-known places are always among the results
  async function geocodePhoton(q, near, signal) {
    if (!near) return geocodePhoton1(q, null, signal);
    const [a, b] = await Promise.all([geocodePhoton1(q, near, signal), geocodePhoton1(q, null, signal).catch(() => [])]);
    const seen = new Set(a.map((x) => x.coord.map((v) => v.toFixed(3)).join()));
    return a.concat(b.filter((x) => x.rank >= 3 && !seen.has(x.coord.map((v) => v.toFixed(3)).join())));
  }

  async function geocodePhoton1(q, near, signal) {
    const u = new URL(GEOCODER);
    u.searchParams.set("q", q);
    u.searchParams.set("limit", "8");
    u.searchParams.set("lang", "de");
    u.searchParams.set("location_bias_scale", "0.5"); // nearby helps, but big places still win
    u.searchParams.set("zoom", "10");
    if (near) { u.searchParams.set("lat", near[1].toFixed(5)); u.searchParams.set("lon", near[0].toFixed(5)); }
    const r = signal ? await fetch(u, { signal }) : await fetchT(u, 8000);
    if (!r.ok) throw new Error("Suche fehlgeschlagen (" + r.status + ")");
    const j = await r.json();
    return j.features.map(placeFromFeature);
  }

  function placeFromFeature(f) {
    {
      const p = f.properties;
      const rank = p.osm_key === "place" ? PLACE_RANK[p.osm_value] || 0 : p.type === "city" || p.type === "state" ? 5 : 0;
      const sub = [p.street && (p.street + (p.housenumber ? " " + p.housenumber : "")), p.postcode, p.city || p.town || p.village,
        rank ? p.county : "", p.state, p.country]
        .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i && v !== p.name).join(", ");
      return { name: p.name || (p.street ? p.street + (p.housenumber ? " " + p.housenumber : "") : "") || "Ort", sub, coord: f.geometry.coordinates, rank };
    }
  }

  async function reverse(coord) {
    try { return await reversePhoton(coord); }
    catch (e) {
      const u = new URL(NOMINATIM + "reverse");
      u.searchParams.set("lat", coord[1].toFixed(6));
      u.searchParams.set("lon", coord[0].toFixed(6));
      u.searchParams.set("format", "jsonv2");
      u.searchParams.set("addressdetails", "1");
      u.searchParams.set("accept-language", "de");
      const r = await fetchT(u, 8000);
      if (!r.ok) return null;
      const p = placeFromNominatim(await r.json());
      p.coord = coord;
      return p;
    }
  }

  async function reversePhoton(coord) {
    const u = new URL(REVERSE);
    u.searchParams.set("lat", coord[1].toFixed(6));
    u.searchParams.set("lon", coord[0].toFixed(6));
    u.searchParams.set("lang", "de");
    const r = await fetchT(u, 5000);
    if (!r.ok) throw new Error("reverse " + r.status);
    const j = await r.json();
    if (!j.features || !j.features.length) return null;
    const p = placeFromFeature(j.features[0]);
    p.coord = coord; // keep the exact pressed point
    return p;
  }

  // route(from, to, mode) or route([p0, p1, …, pn], mode) for stops in between
  // route(from, to, mode) or route([p0 … pn], mode, opts); opts.bearing = current heading (degrees)
  async function route(from, to, mode, opts) {
    let pts;
    if (Array.isArray(from) && Array.isArray(from[0])) { opts = mode; pts = from; mode = to; }
    else pts = [from, to];
    opts = opts || {};
    mode = ROUTERS[mode] ? mode : "car";
    const coordStr = pts.map((p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(";");
    const alts = opts.alternatives && pts.length === 2; // OSRM only offers alternatives between two points
    let base = `${ROUTERS[mode]}${coordStr}?overview=full&geometries=geojson&steps=true&alternatives=${alts ? 3 : "false"}&continue_straight=${opts.via ? "true" : "false"}`;
    if (opts.bearing != null && !isNaN(opts.bearing)) {
      // Start on the road we are actually driving on, in our direction (not the opposite carriageway)
      base += "&bearings=" + [`${Math.round((opts.bearing + 360) % 360)},45`, ...pts.slice(1).map(() => "")].join(";");
      base += "&radiuses=" + ["60", ...pts.slice(1).map(() => "unlimited")].join(";");
    }
    const tmo = opts.timeout || (opts.via ? 15000 : 45000); // a hanging request must never block the planner
    let r = mode === "car" ? await fetchT(base + "&annotations=maxspeed", tmo).catch((e) => { if (opts.via) throw e; return null; }) : null;
    if (!r || !r.ok) r = await fetchT(base, tmo); // server without maxspeed support
    if (!r.ok) throw new Error("Routing fehlgeschlagen (" + r.status + ")");
    const j = await r.json();
    if (j.code !== "Ok" || !j.routes.length) throw new Error("Keine Route gefunden");
    const out = prepare(j.routes[0]);
    out.mode = mode;
    out.waypoints = (j.waypoints || []).map((w) => w.location);
    out.alternatives = j.routes.slice(1, 3).map((rt) => {
      const a = prepare(rt); a.mode = mode; a.waypoints = out.waypoints; return a;
    });
    if (opts.via) out.steps = out.steps.filter((st, i) => !(st.type === "arrive" && st.last === false) && !(st.type === "depart" && i > 0));
    // Server sent none: detours are computed in the background (out.moreAlternatives)
    // more options in the background: detours if the server sent none, and (by car, longer trips) ferry crossings
    if (alts) {
      // detours only up to ~400 km: on long trips they are slow and rarely useful
      const det = out.alternatives.length || haversine(pts[0], pts[1]) > 400000 ? Promise.resolve([]) : detours(pts[0], pts[1], mode, out, opts).catch(() => []);
      const fer = mode === "car" ? ferries(pts[0], pts[1], out, opts).catch(() => []) : Promise.resolve([]);
      out.moreAlternatives = Promise.all([fer, det]).then(([f, d]) => {
        const res = [...f];
        for (const x of d) if (res.length < 3 - out.alternatives.length && ![out, ...res].some((o) => shared(x, o) > 0.8)) res.push(x);
        return res.sort((a, b) => a.duration - b.duration);
      });
    }
    return out;
  }

  // The routing server sends no alternatives: probe detours through points left/right of the main route
  // Ferry crossings: a list of the main European car ferries (ports, typical crossing time in hours).
  // Built in, so the search needs no slow map query – only the drives to and from the ports are routed.
  const FERRIES = [
    ["Hirtshals – Kristiansand", 57.594, 9.963, 58.143, 7.995, 3.25], ["Hirtshals – Larvik", 57.594, 9.963, 59.046, 10.031, 3.75],
    ["Hirtshals – Langesund", 57.594, 9.963, 59.000, 9.751, 4.5], ["Hirtshals – Stavanger", 57.594, 9.963, 58.972, 5.733, 10.5],
    ["Hirtshals – Bergen", 57.594, 9.963, 60.392, 5.316, 16.5], ["Frederikshavn – Oslo", 57.441, 10.546, 59.903, 10.743, 9],
    ["Frederikshavn – Göteborg", 57.441, 10.546, 57.704, 11.913, 3.5], ["Kiel – Oslo", 54.315, 10.143, 59.903, 10.743, 20],
    ["Kiel – Göteborg", 54.315, 10.143, 57.704, 11.913, 14.5], ["Grenaa – Halmstad", 56.414, 10.926, 56.661, 12.854, 4],
    ["Helsingør – Helsingborg", 56.036, 12.616, 56.042, 12.693, 0.33], ["Puttgarden – Rødby", 54.500, 11.226, 54.656, 11.354, 0.75],
    ["Rostock – Gedser", 54.155, 12.106, 54.574, 11.926, 2], ["Rostock – Trelleborg", 54.155, 12.106, 55.367, 13.155, 6],
    ["Travemünde – Trelleborg", 53.963, 10.871, 55.367, 13.155, 8], ["Travemünde – Malmö", 53.963, 10.871, 55.613, 12.988, 9],
    ["Travemünde – Helsinki", 53.963, 10.871, 60.157, 25.000, 29], ["Sassnitz – Rønne", 54.511, 13.643, 55.100, 14.690, 3.3],
    ["Ystad – Rønne", 55.430, 13.830, 55.100, 14.690, 1.3], ["Świnoujście – Ystad", 53.910, 14.250, 55.430, 13.830, 7],
    ["Gdynia – Karlskrona", 54.530, 18.550, 56.160, 15.590, 10.5], ["Strömstad – Sandefjord", 58.940, 11.170, 59.130, 10.220, 2.5],
    ["Moss – Horten", 59.430, 10.660, 59.410, 10.480, 0.5], ["Helsinki – Tallinn", 60.157, 25.000, 59.440, 24.770, 2],
    ["Stockholm – Helsinki", 59.320, 18.100, 60.157, 25.000, 16], ["Kapellskär – Naantali", 59.720, 19.070, 60.470, 22.020, 9],
    ["Calais – Dover", 50.968, 1.866, 51.126, 1.330, 1.5], ["Dunkerque – Dover", 51.030, 2.200, 51.126, 1.330, 2],
    ["Hoek van Holland – Harwich", 51.980, 4.120, 51.947, 1.288, 7], ["Rotterdam – Hull", 51.950, 4.120, 53.740, -0.280, 11],
    ["IJmuiden – Newcastle", 52.460, 4.600, 55.000, -1.440, 16], ["Cherbourg – Portsmouth", 49.650, -1.620, 50.810, -1.090, 3],
    ["Caen – Portsmouth", 49.280, -0.250, 50.810, -1.090, 6], ["Roscoff – Plymouth", 48.720, -3.970, 50.360, -4.150, 6],
    ["Holyhead – Dublin", 53.310, -4.630, 53.350, -6.200, 3.25], ["Cairnryan – Belfast", 54.970, -5.020, 54.620, -5.890, 2.25],
    ["Cherbourg – Rosslare", 49.650, -1.620, 52.250, -6.340, 18],
    ["Genova – Olbia", 44.410, 8.920, 40.920, 9.510, 10], ["Livorno – Olbia", 43.550, 10.300, 40.920, 9.510, 7],
    ["Civitavecchia – Olbia", 42.090, 11.790, 40.920, 9.510, 6], ["Piombino – Portoferraio", 42.930, 10.550, 42.810, 10.320, 1],
    ["Livorno – Bastia", 43.550, 10.300, 42.700, 9.450, 4], ["Nice – Bastia", 43.690, 7.290, 42.700, 9.450, 6],
    ["Marseille – Ajaccio", 43.310, 5.360, 41.920, 8.740, 12], ["Toulon – Ajaccio", 43.120, 5.930, 41.920, 8.740, 10],
    ["Genova – Palermo", 44.410, 8.920, 38.130, 13.370, 20], ["Napoli – Palermo", 40.840, 14.270, 38.130, 13.370, 10],
    ["Villa San Giovanni – Messina", 38.220, 15.630, 38.190, 15.560, 0.5], ["Ancona – Split", 43.620, 13.510, 43.500, 16.440, 10],
    ["Ancona – Igoumenitsa", 43.620, 13.510, 39.500, 20.260, 16], ["Bari – Igoumenitsa", 41.140, 16.860, 39.500, 20.260, 10],
    ["Brindisi – Igoumenitsa", 40.640, 17.950, 39.500, 20.260, 8], ["Barcelona – Palma", 41.370, 2.180, 39.560, 2.630, 7.5],
    ["Valencia – Palma", 39.450, -0.320, 39.560, 2.630, 7.5], ["Dénia – Ibiza", 38.840, 0.110, 38.910, 1.440, 2],
    ["Algeciras – Tanger Med", 36.130, -5.430, 35.890, -5.500, 1.5], ["Tarifa – Tanger", 36.010, -5.600, 35.790, -5.810, 1],
  ];
  async function ferries(from, to, best, opts) {
    const d = haversine(from, to);
    if (d < 60000) return [];
    const cands = [];
    for (const [name, la1, lo1, la2, lo2, h] of FERRIES) {
      if (h < 2.5) continue; // short hops (Puttgarden, Helsingør …) are already part of normal routing
      for (const [p, q2] of [[[lo1, la1], [lo2, la2]], [[lo2, la2], [lo1, la1]]]) {
        const dp = haversine(from, p), dq = haversine(q2, to);
        if (dp > d || dq > d || dp + dq > d * 1.6) continue;   // port behind us or far off the way
        // rough travel time: roads ~1.3× straight line at ~80 km/h, + crossing + 1 h boarding
        const score = ((dp + dq) * 1.3) / 22 + h * 3600 + 3600;
        cands.push({ p, q: q2, score, name, line: [p, q2], dur: h * 3600 });
      }
    }
    // only crossings that could compete with driving round
    for (let i = cands.length - 1; i >= 0; i--) if (cands[i].score > best.duration * 1.6) cands.splice(i, 1);
    cands.sort((x, y) => x.score - y.score);
    const pick = [];
    for (const c of cands) {
      if (pick.length >= 3) break;
      if (pick.some((o) => o.name === c.name || (haversine(o.p, c.p) < 15000 && haversine(o.q, c.q) < 15000))) continue;
      pick.push(c);
    }
    const out = [], got = [];
    ferries.debug = { cands: cands.length, tried: pick.map((c) => c.name), errors: [] };
    // Built from three parts – drive to the port, the crossing (OSM line), drive on from the other port –
    // so only short legs are routed (shared legs are reused)
    const legs = new Map();
    const leg = (a, b) => {
      const k = a.map((v) => v.toFixed(3)) + ">" + b.map((v) => v.toFixed(3));
      if (!legs.has(k)) legs.set(k, route([a, b], "car", { bearing: opts.bearing, timeout: 45000 }));
      return legs.get(k);
    };
    for (let i = 0; i < pick.length; i += 2) {
      if (opts.isCurrent && !opts.isCurrent()) return []; // a newer route request took over
      const part = await Promise.all(pick.slice(i, i + 2).map(async (c) => {
        try {
          const [A, B] = await Promise.all([leg(from, c.p), leg(c.q, to)]);
          return joinFerry(A, c, B);
        } catch (e) { ferries.debug.errors.push((c.name || "?") + ": " + e.message); return null; }
      }));
      got.push(...part);
    }
    ferries.debug.routed = got.filter(Boolean).map((r) => Math.round(r.duration / 60) + " " + r.ferryName);
    for (const r of got.filter(Boolean).sort((a, b) => a.duration - b.duration)) {
      if (out.length >= 2) break;
      if (r.duration > best.duration * 2.2) continue;
      if ([best, ...out].some((o) => shared(r, o) > 0.8)) continue;
      r.ferry = true;
      out.push(r);
    }
    return out;
  }

  // "HH:MM" / "H:MM:SS" / ISO "PT…" → seconds
  function parseDur(t) {
    if (!t) return null;
    let m = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(t.trim());
    if (m) return +m[1] * 3600 + +m[2] * 60 + (+m[3] || 0);
    m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(t.trim());
    if (m) return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60;
    return null;
  }

  // drive A to the port + ferry crossing + drive B from the other port → one route
  function joinFerry(A, c, B) {
    const line = c.line;
    let len = 0;
    for (let i = 1; i < line.length; i++) len += haversine(line[i - 1], line[i]);
    // crossing time from the OSM duration tag, else ~30 km/h, plus an hour for boarding
    const ferryDur = (typeof c.dur === "number" ? c.dur : parseDur(c.dur) || len / 8.3) + 3600;
    const coords = A.coords.concat(line, B.coords);
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
    const offF = cum[A.coords.length], offB = cum[A.coords.length + line.length];
    const name = c.name || "Fähre";
    const steps = A.steps.filter((st) => st.type !== "arrive").map((st) => Object.assign({}, st));
    const fst = { type: "notification", ferry: true, name, distance: len, duration: ferryDur, at: offF, lanes: [] };
    fst.text = instruction(fst); fst.icon = "straight";
    steps.push(fst);
    for (const st of B.steps) {
      const x = Object.assign({}, st, { at: st.at + offB });
      if (x.type === "depart") { x.type = "notification"; x.ferry = undefined; x.text = x.name ? `Fähre verlassen, weiter auf ${x.name}` : "Fähre verlassen"; }
      steps.push(x);
    }
    const ms = A.maxspeeds && B.maxspeeds ? A.maxspeeds.concat(new Array(line.length + 1).fill(null), B.maxspeeds) : null;
    return {
      coords, cum, steps, total: cum[cum.length - 1], distance: A.distance + len + B.distance, duration: A.duration + ferryDur + B.duration,
      maxspeeds: ms && ms.length === coords.length - 1 ? ms : null, refs: [...new Set([...(A.refs || []), ...(B.refs || [])])],
      mode: "car", ferry: true, ferryName: name, waypoints: A.waypoints,
    };
  }

  function brg(a, b) {
    const r = Math.PI / 180, y = Math.sin((b[0] - a[0]) * r) * Math.cos(b[1] * r);
    const x = Math.cos(a[1] * r) * Math.sin(b[1] * r) - Math.sin(a[1] * r) * Math.cos(b[1] * r) * Math.cos((b[0] - a[0]) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }

  async function detours(from, to, mode, best, opts) {
    const d = haversine(from, to);
    const c = Math.cos(((from[1] + to[1]) / 2) * Math.PI / 180);
    const dx = (to[0] - from[0]) * c, dy = to[1] - from[1];
    const len = Math.hypot(dx, dy);
    if (!len) return [];
    const px = -dy / len, py = dx / len;
    // points on the main route at 1/3, 1/2, 2/3, pushed sideways
    const at = (f) => best.coords[Math.floor((best.coords.length - 1) * f)];
    const vias = [[0.5, 0.22], [0.5, -0.22], [0.33, 0.18], [0.33, -0.18], [0.67, 0.18], [0.67, -0.18]].map(([f, k]) => {
      const m = at(f);
      let off = Math.max(-40000, Math.min(40000, d * k));
      if (Math.abs(off) < 2000) off = Math.sign(off) * 2000;
      const deg = off / 111320;
      return [m[0] + (px * deg) / Math.cos(m[1] * Math.PI / 180), m[1] + py * deg];
    });
    // two at a time (the public server throttles bursts), stop once two good ones are found
    const out = [];
    const take = (r) => {
      if (!r || out.length >= 2) return;
      if (r.duration > best.duration * 1.5 || r.distance > best.distance * 1.6) return;
      if ([best, ...out].some((o) => shared(r, o) > 0.8)) return;
      r.waypoints = best.waypoints;
      out.push(r);
    };
    for (let i = 0; i < vias.length && out.length < 2; i += 2) {
      const pair = await Promise.all(vias.slice(i, i + 2).map((v) => route([from, v, to], mode, { bearing: opts.bearing, via: true }).catch(() => null)));
      pair.filter(Boolean).sort((a, b) => a.duration - b.duration).forEach(take);
    }
    return out.sort((a, b) => a.duration - b.duration);
  }

  // Share of a's length that runs along b (coarse grid match, ~80 m)
  function shared(a, b) {
    const cells = new Set();
    const key = (x, y) => x * 4000000 + y;
    for (let i = 1; i < b.coords.length; i++) {
      const p = b.coords[i - 1], q = b.coords[i];
      const n = Math.floor(haversine(p, q) / 40) + 1;
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        cells.add(key(Math.floor((p[0] + (q[0] - p[0]) * t) / 0.001), Math.floor((p[1] + (q[1] - p[1]) * t) / 0.0007)));
      }
    }
    let on = 0, all = 0;
    for (let i = 1; i < a.coords.length; i++) {
      const p = a.coords[i - 1], q = a.coords[i];
      const seg = haversine(p, q); all += seg;
      const x = Math.floor((p[0] + q[0]) / 2 / 0.001), y = Math.floor((p[1] + q[1]) / 2 / 0.0007);
      let hit = false;
      for (let ix = -1; ix <= 1 && !hit; ix++) for (let iy = -1; iy <= 1; iy++) if (cells.has(key(x + ix, y + iy))) { hit = true; break; }
      if (hit) on += seg;
    }
    return all ? on / all : 1;
  }

  // Speed limit per segment: >0 km/h, -1 = no limit, 0 = unknown
  function parseMaxspeeds(rt) {
    const out = [];
    for (const leg of rt.legs) {
      const ms = leg.annotation && leg.annotation.maxspeed;
      if (!ms) return null;
      for (const m of ms) {
        if (m.none) out.push(-1);
        else if (m.speed) out.push(Math.round(m.unit === "mph" ? m.speed * 1.609 : m.speed));
        else out.push(0);
      }
    }
    return out;
  }

  // German motorway ids touched by the route ("A 7" -> "A7")
  function motorwayIds(steps) {
    const ids = new Set();
    for (const s of steps) {
      for (const t of [s.ref, s.name]) {
        if (!t) continue;
        for (const m of String(t).matchAll(/\bA\s?(\d{1,3})\b/g)) ids.add("A" + m[1]);
      }
    }
    return [...ids];
  }

  // Geometry-only route (used in car mode, where Kotlin owns the steps)
  function geomRoute(coords, maxspeeds, refs) {
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
    return { coords, cum, steps: [], total: cum[cum.length - 1], maxspeeds: maxspeeds || null, refs: refs || [] };
  }

  function prepare(rt) {
    const coords = rt.geometry.coordinates;
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
    const steps = [];
    let searchFrom = 0;
    for (let li = 0; li < rt.legs.length; li++) {
      const leg = rt.legs[li];
      for (const s of leg.steps) {
        const loc = s.maneuver.location;
        // nearest vertex at/after previous maneuver
        let best = searchFrom, bd = Infinity;
        for (let i = searchFrom; i < coords.length; i++) {
          const d = haversine(loc, coords[i]);
          if (d < bd) { bd = d; best = i; }
          if (bd < 1 && i > best + 3) break;
        }
        searchFrom = best;
        const st = {
          type: s.maneuver.type, modifier: s.maneuver.modifier, exit: s.maneuver.exit, ferry: s.mode === "ferry" || undefined,
          name: s.name, ref: s.ref, exits: s.exits, destinations: s.destinations, distance: s.distance, duration: s.duration, at: cum[best],
          last: s.maneuver.type === "arrive" ? li === rt.legs.length - 1 : undefined,
          bearingBefore: s.maneuver.bearing_before,
          lanes: ((s.intersections && s.intersections[0] && s.intersections[0].lanes) || []).map((l) => ({ ind: l.indications || [], valid: !!l.valid })),
        };
        // roundabout: direction of the exit relative to the way in (0 = straight on, 90 = right …)
        if (/roundabout|rotary/.test(st.type) && st.type.indexOf("exit") !== 0 && st.bearingBefore != null) {
          const target = cum[best] + (s.distance || 0);
          let j = best; while (j < coords.length - 1 && cum[j] < target) j++;
          let k = j; while (k < coords.length - 1 && cum[k] < cum[j] + 25) k++;
          if (k > j) st.exitAngle = (brg(coords[j], coords[k]) - st.bearingBefore + 720) % 360;
        }
        st.text = instruction(st);
        st.icon = iconFor(st);
        steps.push(st);
      }
    }
    const maxspeeds = parseMaxspeeds(rt);
    return {
      coords, cum, steps, distance: rt.distance, duration: rt.duration, total: cum[cum.length - 1],
      maxspeeds: maxspeeds && maxspeeds.length === coords.length - 1 ? maxspeeds : null,
      refs: motorwayIds(steps),
    };
  }

  // ---------- progress ----------
  class Tracker {
    constructor(r) { this.r = r; this.seg = 0; this.off = 0; }
    update(p) {
      const { coords, cum, steps } = this.r;
      let best = null, bi = this.seg;
      const lo = Math.max(0, this.seg - 5), hi = Math.min(coords.length - 1, this.seg + 400);
      for (let i = lo; i < hi; i++) {
        const pr = projectOnSegment(p, coords[i], coords[i + 1]);
        if (!best || pr.dist < best.dist) { best = pr; bi = i; }
      }
      if (!best) return null;
      this.seg = bi;
      const along = cum[bi] + (cum[bi + 1] - cum[bi]) * best.t;
      this.off = best.dist > 50 ? this.off + 1 : 0;
      const remainingM = Math.max(0, this.r.total - along);
      const ms = this.r.maxspeeds ? this.r.maxspeeds[bi] : 0;
      const base = { seg: bi, along, maxspeed: best.dist < 60 ? ms : 0, remaining: remainingM,
        offRoute: this.off >= 3, arrived: remainingM < 25, snapped: best.point };
      if (!steps.length) return base;
      let k = steps.findIndex((s) => s.at > along + 8);
      if (k < 0) k = steps.length - 1;
      const next = steps[k];
      const after = steps[k + 1] || null;
      const remaining = Math.max(0, this.r.total - along);
      // remaining time: proportional on current step + sum of following
      let tRem = 0;
      const prev = steps[k - 1];
      if (prev) {
        const segLen = Math.max(1, next.at - prev.at);
        tRem += prev.duration * Math.min(1, (next.at - along) / segLen);
      }
      for (let i = k; i < steps.length; i++) tRem += steps[i].duration;
      return Object.assign(base, {
        step: next, stepIndex: k, after, distToStep: Math.max(0, next.at - along),
        remaining, timeRemaining: tRem,
      });
    }
  }

  // Nearest vertex index and distance of a point to a route (for traffic events)
  function nearestOnRoute(r, p) {
    const c = r.coords;
    let bi = 0, bd = Infinity, bt = 0;
    for (let i = 0; i < c.length - 1; i++) {
      // cheap reject before the exact projection
      if (Math.abs(c[i][1] - p[1]) > 0.05 && Math.abs(c[i + 1][1] - p[1]) > 0.05) continue;
      const pr = projectOnSegment(p, c[i], c[i + 1]);
      if (pr.dist < bd) { bd = pr.dist; bi = i; bt = pr.t; }
    }
    if (bd === Infinity) return { index: 0, dist: Infinity, along: 0 };
    return { index: bi, dist: bd, along: r.cum[bi] + (r.cum[bi + 1] - r.cum[bi]) * bt };
  }

  window.TopoNav = { geocode, reverse, route, geomRoute, nearestOnRoute, Tracker, fmtDist, fmtDur, fmtClock, haversine, ferries };
})();
