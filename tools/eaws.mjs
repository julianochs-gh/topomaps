// Build step: bundle the EAWS avalanche micro-regions (outlines only) into one small GeoJSON.
// Source: EAWS regions project (CC BY 4.0) – https://gitlab.com/eaws/eaws-regions
// Usage: node tools/eaws.mjs <out.json>
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";

const out = process.argv[2];
if (!out) { console.error("usage: eaws.mjs <out.json>"); process.exit(2); }
const dir = mkdtempSync(join(tmpdir(), "eaws-"));

function tryRun(cmd) {
  try { execSync(cmd, { cwd: dir, stdio: ["ignore", "ignore", "inherit"], timeout: 180000 }); return true; }
  catch (e) { console.log("failed:", cmd.slice(0, 120)); return false; }
}

// 1) GitLab archive, 2) npm package
let ok = tryRun("curl -fsSL -o eaws.tgz https://gitlab.com/eaws/eaws-regions/-/archive/master/eaws-regions-master.tar.gz && tar xzf eaws.tgz");
if (!ok) ok = tryRun("npm pack @eaws/micro-regions --silent && tar xzf eaws-micro-regions-*.tgz");
if (!ok) { console.error("no source reachable"); process.exit(1); }

// find every *micro-regions.geojson.json (not the elevation-split variants)
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/micro-regions\.geojson\.json$/.test(n) && !/elevation/.test(p)) files.push(p);
  }
})(dir);
console.log("region files:", files.length);
if (!files.length) process.exit(1);

// Douglas–Peucker + rounding
function simplify(pts, tol) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  const r = pts.filter((_, i) => keep[i]).map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]);
  return r.length >= 2 ? r : null;
}
// closed rings start and end on the same point: simplify the two halves separately
function simplifyRing(ring, tol) {
  if (ring.length < 8) return ring.length >= 4 ? ring.map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]) : null;
  const h = Math.floor(ring.length / 2);
  const a = simplify(ring.slice(0, h + 1), tol) || [ring[0], ring[h]].map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]);
  const b = simplify(ring.slice(h), tol) || [ring[h], ring[ring.length - 1]].map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)]);
  const r = a.concat(b.slice(1));
  return r.length >= 4 ? r : null;
}
const simpPoly = (poly) => {
  const rings = poly.map((ring) => simplifyRing(ring, 0.002));
  return rings[0] ? rings.filter(Boolean) : []; // outer ring gone → drop the polygon
};

const today = new Date().toISOString().slice(0, 10);
{ const j0 = JSON.parse(readFileSync(files[0], "utf8")); console.log("sample file", files[0].split("/").slice(-3).join("/"), "type", j0.type, "n", (j0.features || []).length,
  "props", JSON.stringify((j0.features || [])[0] && j0.features[0].properties), "geom", (j0.features || [])[0] && j0.features[0].geometry && j0.features[0].geometry.type); }
const why = {};
const seen = new Map();
for (const f of files) {
  let j;
  try { j = JSON.parse(readFileSync(f, "utf8")); } catch (e) { continue; }
  for (const ft of j.features || []) {
    const p = ft.properties || {};
    const id = p.id;
    if (!id || !ft.geometry) { why.noid = (why.noid || 0) + 1; continue; }
    if (p.end_date && p.end_date < today) { why.ended = (why.ended || 0) + 1; continue; }       // retired region outline
    if (p.start_date && p.start_date > today) { why.future = (why.future || 0) + 1; continue; }
    const g = ft.geometry;
    let coords;
    if (g.type === "Polygon") coords = [simpPoly(g.coordinates)].filter((x) => x.length);
    else if (g.type === "MultiPolygon") coords = g.coordinates.map(simpPoly).filter((x) => x.length);
    else { why.geom = (why.geom || 0) + 1; continue; }
    if (!coords.length) { why.empty = (why.empty || 0) + 1; continue; }
    seen.set(id, { type: "Feature", properties: { id }, geometry: { type: "MultiPolygon", coordinates: coords } });
  }
}
const fc = { type: "FeatureCollection", attribution: "EAWS regions, CC BY 4.0", features: [...seen.values()] };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(fc));
console.log("skipped:", JSON.stringify(why));
console.log("regions:", fc.features.length, "bytes:", statSync(out).size);
if (fc.features.length < 100) process.exit(1);
