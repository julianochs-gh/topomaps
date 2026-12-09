// Motorway exits along the route (OSM highway=motorway_junction): number + name, so you see
// the exits you pass, like the signs on the road. Fetched once per route in bbox chunks.
(function () {
  "use strict";
  const CHUNK = 40000;      // m of route per Overpass query
  const MAX_AHEAD = 300000; // m, enough for a long drive
  const NEAR = 45;          // m from the route line: our carriageway only

  async function forRoute(route, onPartial) {
    const { coords, cum } = route;
    const out = [], seen = new Set();
    let start = 0;
    while (start < coords.length - 1 && cum[start] < MAX_AHEAD) {
      let end = start;
      while (end < coords.length - 1 && cum[end] - cum[start] < CHUNK) end++;
      let s = 90, w = 180, n = -90, e = -180;
      for (let i = start; i <= end; i++) {
        const [x, y] = coords[i];
        if (y < s) s = y; if (y > n) n = y; if (x < w) w = x; if (x > e) e = x;
      }
      const pad = 0.002;
      const bbox = [s - pad, w - pad, n + pad, e + pad].map((v) => v.toFixed(4)).join(",");
      try {
        const j = await TopoTrails.overpass(`[out:json][timeout:25];node["highway"="motorway_junction"](${bbox});out;`);
        for (const el of j.elements || []) {
          if (seen.has(el.id)) continue;
          const p = [el.lon, el.lat];
          const hit = TopoNav.nearestOnRoute(route, p);
          if (hit.dist > NEAR) continue;
          seen.add(el.id);
          const t = el.tags || {};
          const name = t.name || t.exit_to || t.destination || "";
          const text = [t.ref, name].filter(Boolean).join(" ");
          // one label per exit: both slip roads of the same junction share number and name
          if (text && !out.some((x) => x.text === text && Math.abs(x.along - hit.along) < 1500)) out.push({ coord: p, along: hit.along, text });
        }
        out.sort((a, b) => a.along - b.along);
        if (onPartial) onPartial(out.slice());
      } catch (e) {
        console.warn("exits", e.message || e);
      }
      if (end === start) break;
      start = end;
    }
    return out;
  }

  function geojson(list, fromAlong) {
    return {
      type: "FeatureCollection",
      features: list.filter((x) => x.along > fromAlong - 20).map((x) => ({
        type: "Feature", properties: { text: x.text }, geometry: { type: "Point", coordinates: x.coord },
      })),
    };
  }

  window.TopoExits = { forRoute, geojson };
})();
