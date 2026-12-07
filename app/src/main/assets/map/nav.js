// Routing (OSRM via FOSSGIS), geocoding (Photon) and route-progress tracking.
(function () {
  "use strict";

  const ROUTER = "https://routing.openstreetmap.de/routed-car/route/v1/driving/";
  const GEOCODER = "https://photon.komoot.io/api/";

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

  function instruction(step) {
    const t = step.type, m = step.modifier, road = step.name || step.ref || "";
    const onto = road ? ` auf ${road}` : "";
    const dir = MOD[m] || "";
    switch (t) {
      case "depart": return road ? `Losfahren auf ${road}` : "Losfahren";
      case "arrive": return "Ziel erreicht";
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
    if (m >= 1000) return `${(m / 1000).toFixed(1).replace(".", ",")} km`;
    if (m >= 100) return `${Math.round(m / 50) * 50} m`;
    return `${Math.max(0, Math.round(m / 10) * 10)} m`;
  }
  function fmtDur(s) {
    const min = Math.round(s / 60);
    if (min < 60) return `${min} min`;
    return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
  }
  function fmtClock(date) {
    return date.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }

  // ---------- network ----------
  async function geocode(q, near) {
    const u = new URL(GEOCODER);
    u.searchParams.set("q", q);
    u.searchParams.set("limit", "8");
    u.searchParams.set("lang", "de");
    if (near) { u.searchParams.set("lat", near[1].toFixed(5)); u.searchParams.set("lon", near[0].toFixed(5)); }
    const r = await fetch(u);
    if (!r.ok) throw new Error("Suche fehlgeschlagen (" + r.status + ")");
    const j = await r.json();
    return j.features.map((f) => {
      const p = f.properties;
      const sub = [p.street && (p.street + (p.housenumber ? " " + p.housenumber : "")), p.postcode, p.city || p.town || p.village, p.country]
        .filter(Boolean).filter((v, i, a) => a.indexOf(v) === i && v !== p.name).join(", ");
      return { name: p.name || p.street || "Ort", sub, coord: f.geometry.coordinates };
    });
  }

  async function route(from, to) {
    const url = `${ROUTER}${from[0]},${from[1]};${to[0]},${to[1]}?overview=full&geometries=geojson&steps=true&alternatives=false`;
    const r = await fetch(url);
    if (!r.ok) throw new Error("Routing fehlgeschlagen (" + r.status + ")");
    const j = await r.json();
    if (j.code !== "Ok" || !j.routes.length) throw new Error("Keine Route gefunden");
    return prepare(j.routes[0]);
  }

  function prepare(rt) {
    const coords = rt.geometry.coordinates;
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
    const steps = [];
    let searchFrom = 0;
    for (const leg of rt.legs) {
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
          type: s.maneuver.type, modifier: s.maneuver.modifier, exit: s.maneuver.exit,
          name: s.name, ref: s.ref, distance: s.distance, duration: s.duration, at: cum[best],
        };
        st.text = instruction(st);
        st.icon = iconFor(st);
        steps.push(st);
      }
    }
    return { coords, cum, steps, distance: rt.distance, duration: rt.duration, total: cum[cum.length - 1] };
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
      return {
        step: next, stepIndex: k, after, distToStep: Math.max(0, next.at - along),
        remaining, timeRemaining: tRem, offRoute: this.off >= 3, snapped: best.point,
        arrived: remaining < 25,
      };
    }
  }

  window.TopoNav = { geocode, route, Tracker, fmtDist, fmtDur, fmtClock, haversine };
})();
