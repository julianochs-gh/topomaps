// GPX import (file picker, or shared from Komoot / other apps via Android "Open with").
// Tracks are simplified and kept in this device's storage.
(function () {
  "use strict";

  const KEY = "topo.tracks.v1";
  const COLORS = ["#ff7ab6", "#ffd166", "#7ad7ff", "#b892ff", "#9be38a", "#ff9f5a"];

  function load() {
    try { const a = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(KEY, JSON.stringify(list)); return true; }
    catch (e) { return false; } // storage full
  }

  // Douglas–Peucker in a local metric frame
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const k = Math.cos((pts[0][1] * Math.PI) / 180) * 111320, m = 110540;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const ax = pts[a][0] * k, ay = pts[a][1] * m, bx = pts[b][0] * k, by = pts[b][1] * m;
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
      let best = -1, bd = 0;
      for (let i = a + 1; i < b; i++) {
        const px = pts[i][0] * k, py = pts[i][1] * m;
        let t = ((px - ax) * dx + (py - ay) * dy) / len2; t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        if (d > bd) { bd = d; best = i; }
      }
      if (bd > tol) { keep[best] = 1; stack.push([a, best], [best, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  function parse(text, fallbackName) {
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error("Keine gültige GPX-Datei");
    const name = (doc.querySelector("metadata > name, trk > name, rte > name") || {}).textContent || fallbackName || "Track";
    let pts = [...doc.getElementsByTagName("trkpt")];
    if (!pts.length) pts = [...doc.getElementsByTagName("rtept")];
    if (!pts.length) throw new Error("Die Datei enthält keinen Track");
    const coords = pts.map((p) => {
      const e = p.getElementsByTagName("ele")[0];
      return [+(+p.getAttribute("lon")).toFixed(5), +(+p.getAttribute("lat")).toFixed(5), e ? Math.round(+e.textContent) : null];
    }).filter((c) => !isNaN(c[0]) && !isNaN(c[1]));
    let length = 0, ascent = 0;
    for (let i = 1; i < coords.length; i++) {
      length += TopoNav.haversine(coords[i - 1], coords[i]);
      const a = coords[i - 1][2], b = coords[i][2];
      if (a != null && b != null && b > a) ascent += b - a;
    }
    const simple = simplify(coords, 4);
    return { name: name.trim().slice(0, 80), coords: simple.length > 6000 ? simplify(coords, 12) : simple,
      length: Math.round(length), ascent: Math.round(ascent) };
  }

  function add(text, fileName) {
    const t = parse(text, (fileName || "").replace(/\.gpx$/i, ""));
    const list = load();
    t.id = Date.now().toString(36);
    t.color = COLORS[list.length % COLORS.length];
    t.visible = true;
    list.unshift(t);
    if (!save(list)) throw new Error("Speicher voll – bitte alte Tracks löschen");
    return t;
  }

  function geojson(list) {
    return {
      type: "FeatureCollection",
      features: list.filter((t) => t.visible).map((t) => ({
        type: "Feature", properties: { id: t.id, color: t.color, name: t.name },
        geometry: { type: "LineString", coordinates: t.coords.map((c) => [c[0], c[1]]) },
      })),
    };
  }

  window.TopoGpx = { load, save, add, geojson };
})();
