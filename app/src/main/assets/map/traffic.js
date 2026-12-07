// Live traffic for German motorways from the open Autobahn GmbH API (no key needed).
// In the Android app the requests go through a small same-origin proxy (/proxy/autobahn/),
// because the API does not send CORS headers for app origins.
(function () {
  "use strict";

  const IN_APP = location.host === "appassets.androidplatform.net";
  const BASE = IN_APP ? "/proxy/autobahn/" : "https://verkehr.autobahn.de/o/autobahn/";
  const SERVICES = ["warning", "closure"];
  const MAX_DIST = 250; // m from the route to count as "on the route"

  const num = (v) => (v == null || v === "" ? NaN : parseFloat(v));

  function parse(item, svc, road) {
    const c = item.coordinate || {};
    const lat = num(c.lat), lon = num(c.long != null ? c.long : c.lon);
    if (isNaN(lat) || isNaN(lon)) return null;
    const title = String(item.title || "").trim();
    const sub = String(item.subtitle || "").trim();
    const text = (title + " " + sub + " " + (item.abnormalTrafficType || "")).toLowerCase();
    const delay = parseInt(item.delayTimeValue, 10);
    let kind = "warn";
    if (svc === "closure" || String(item.isBlocked) === "true") kind = "closure";
    else if (/stau|stockend|queue|stationary|slow/.test(text) || delay > 0) kind = "jam";
    const desc = Array.isArray(item.description) ? item.description.filter(Boolean).join(" ") : "";
    return {
      id: item.identifier || `${road}-${lat}-${lon}`,
      road, kind, title, sub,
      desc: desc.slice(0, 280),
      delayMin: isNaN(delay) ? 0 : delay,
      speed: num(item.averageSpeed),
      coord: [lon, lat],
      label: kind === "closure" ? "Sperrung" : kind === "jam" ? "Stau" : "Verkehrsmeldung",
    };
  }

  async function fetchRoad(road, svc) {
    try {
      const r = await fetch(`${BASE}${encodeURIComponent(road)}/services/${svc}`);
      if (!r.ok) return [];
      const j = await r.json();
      const list = j[svc] || [];
      return list.map((it) => parse(it, svc, road)).filter(Boolean);
    } catch (e) {
      return [];
    }
  }

  /** Events on the given route, sorted by position along it. */
  async function forRoute(route) {
    const roads = (route.refs || []).slice(0, 8);
    if (!roads.length) return [];
    const lists = await Promise.all(roads.flatMap((rd) => SERVICES.map((s) => fetchRoad(rd, s))));
    const seen = new Set();
    const out = [];
    for (const ev of lists.flat()) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      const n = TopoNav.nearestOnRoute(route, ev.coord);
      if (n.dist > MAX_DIST) continue;
      ev.along = n.along;
      out.push(ev);
    }
    return out.sort((a, b) => a.along - b.along);
  }

  function summary(events) {
    const jams = events.filter((e) => e.kind === "jam").length;
    const closures = events.filter((e) => e.kind === "closure").length;
    const delay = events.reduce((s, e) => s + (e.delayMin || 0), 0);
    const parts = [];
    if (jams) parts.push(jams === 1 ? "1 Stau" : `${jams} Staus`);
    if (closures) parts.push(closures === 1 ? "1 Sperrung" : `${closures} Sperrungen`);
    if (!parts.length && events.length) parts.push(events.length === 1 ? "1 Meldung" : `${events.length} Meldungen`);
    if (delay) parts.push(`+${delay} min`);
    return parts.join(" · ");
  }

  function geojson(events) {
    return {
      type: "FeatureCollection",
      features: events.map((e) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: e.coord },
        properties: { kind: e.kind, delay: e.delayMin || 0 },
      })),
    };
  }

  window.TopoTraffic = { forRoute, summary, geojson };
})();
