// Builds assets/map/data/whitewater.json from Rivermap's open data (ODbL):
//  - The Rivermap Collaborative Section Database ODbL Extract (sections, grades)
//  - Rivermap section paths export (river geometry from OpenStreetMap)
// Usage: node tools/rivermap.mjs <output.json>
import fs from "node:fs";
import path from "node:path";

const out = process.argv[2] || "app/src/main/assets/map/data/whitewater.json";
const UA = { "User-Agent": "TopoMaps/0.3 (+https://github.com/julianochs-gh/topomaps)" };
const get = async (u) => {
  for (let i = 0; ; i++) { // the server sometimes times out: three tries
    try { const r = await fetch(u, { headers: UA }); if (!r.ok) throw new Error(u + " " + r.status); return await r.json(); }
    catch (e) { if (i >= 2) throw e; console.log("retry", u, e.message); await new Promise((res) => setTimeout(res, 5000 * (i + 1))); }
  }
};

const extract = await get("https://rivermap.org/public/ODBL/extract.json");
const pathsExport = await get("https://api.rivermap.org/v3/sections/paths/export");
const paths = new Map(pathsExport.sections.map((s) => [s.sectionUuid, s.path]));

const ROMAN = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
function maxGrade(g) {
  if (!g) return 0;
  if (/^\s*X/i.test(g)) return 6;
  let m = 0;
  for (const t of String(g).toUpperCase().match(/VI|IV|V|III|II|I/g) || []) m = Math.max(m, ROMAN[t]);
  return m;
}

function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const k = Math.cos((pts[0][1] * Math.PI) / 180) * 111320, m = 110540;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = pts[a][0] * k, ay = pts[a][1] * m, dx = pts[b][0] * k - ax, dy = pts[b][1] * m - ay, len2 = dx * dx + dy * dy || 1;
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
const r5 = (c) => [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5];

const features = [];
let withPath = 0;
for (const s of extract.data.sections) {
  if (s.latstart == null || s.lngstart == null) continue;
  const p = paths.get(s.uuid);
  let coords;
  if (p && p.coordinates && p.coordinates.length > 1) { coords = simplify(p.coordinates, 6).map(r5); withPath++; }
  else coords = [r5([s.lngstart, s.latstart]), r5([s.lngend ?? s.lngstart, s.latend ?? s.latstart])];
  features.push({
    type: "Feature",
    properties: {
      id: s.uuid, river: s.river || "", section: s.section || "", grade: s.generalGrade || "",
      spot: s.spotGrades || "", g: maxGrade(s.generalGrade), url: s.url || "", country: s.country || "",
      exact: p ? 1 : 0, label: s.generalGrade ? "WW " + s.generalGrade : "WW",
    },
    geometry: { type: "LineString", coordinates: coords },
  });
}

const fc = {
  type: "FeatureCollection",
  generated: new Date().toISOString(),
  attribution: "Wildwasser: The Rivermap Collaborative Section Database ODbL Extract (rivermap.org, Riverzone) und Rivermap-Flussverläufe, © OpenStreetMap-Mitwirkende, ODbL",
  features,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(fc));
console.log(`rivermap: ${features.length} sections (${withPath} with river path) -> ${out}, ${(fs.statSync(out).size / 1e6).toFixed(2)} MB`);
