// Headless smoke test of the web map with real data (run in CI).
import { chromium } from "playwright";
const base = process.env.BASE || "http://localhost:8080/index.html";
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 412, height: 860 }, geolocation: { latitude: 46.92, longitude: 9.17 }, permissions: ["geolocation"] });
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}\n${e.stack}`));
page.on("requestfailed", (r) => logs.push(`[requestfailed] ${r.url().slice(0, 120)} ${r.failure()?.errorText}`));
page.on("response", (r) => { if (r.url().includes("overpass")) logs.push(`[overpass] ${r.status()} ${r.url()}`); });
await page.goto(base);
await page.waitForTimeout(8000);
console.log("styleReady:", await page.evaluate(() => window.__topo && window.__topo.state.styleReady),
  "loaded:", await page.evaluate(() => window.__topo && window.__topo.map.loaded()),
  "styleLoaded:", await page.evaluate(() => window.__topo && window.__topo.map.isStyleLoaded()));
await page.screenshot({ path: "shot-1-dark.png" });
// switch to light + enable outdoor layers
await page.click("#btn-settings");
await page.click('#st-theme button[data-v="light"]');
for (const k of ["hiking", "mtb", "whitewater", "roadbike"]) await page.click("#st-" + k, { force: true });
await page.click("#set-close");
console.log("terrain after 3D toggle:", await page.evaluate(() => { document.getElementById("btn-3d").click(); return !!window.__topo.map.getTerrain(); }));
await page.waitForTimeout(1500);
await page.screenshot({ path: "shot-2-light.png" });
await page.reload();
await page.waitForTimeout(6000);
console.log("after reload styleReady:", await page.evaluate(() => window.__topo.state.styleReady), "zoom:", await page.evaluate(() => window.__topo.map.getZoom()));
await page.evaluate(() => { window.__topo.state.follow = false; window.__topo.map.jumpTo({ center: [9.17, 46.92], zoom: 13 }); });
await page.waitForTimeout(40000);
const counts = await page.evaluate(() => window.__topo.overlays.trails ? window.__topo.overlays.trails.stats() : null);
console.log("overlay features:", JSON.stringify(counts));
await page.screenshot({ path: "shot-3-trails.png" });
const important = logs.filter((l) => /pageerror|\[error\]|\[warn|overpass/.test(l) && !/GL Driver|swiftshader/i.test(l));
console.log("---- errors/warnings ----\n" + important.slice(0, 80).join("\n"));
console.log("---- failed requests (non-aborted) ----\n" + logs.filter((l) => l.startsWith("[requestfailed]") && !l.includes("ERR_ABORTED")).slice(0, 30).join("\n"));
await browser.close();

// Overpass mirror check (same query as the app, Elm/Glarus area)
const q = '[out:json][timeout:25];way["highway"~"^(path|footway|track|steps|bridleway)$"]["sac_scale"](46.88,9.10,46.97,9.25);out tags geom;';
for (const url of [
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
]) {
  const t = Date.now();
  try {
    const r = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "TopoMaps-CI/0.2 (+https://github.com/julianochs-gh/topomaps)" } });
    const txt = await r.text();
    let n = "-";
    try { n = JSON.parse(txt).elements.length; } catch (e) { n = "not json: " + txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 400); }
    console.log(`MIRROR ${url} -> ${r.status} in ${Date.now() - t} ms, elements: ${n}, cors: ${r.headers.get("access-control-allow-origin")}`);
  } catch (e) { console.log(`MIRROR ${url} -> ${e.message}`); }
}

for (const u of ["https://tile.waymarkedtrails.org/hiking/12/2152/1442.png", "https://tile.waymarkedtrails.org/mtb/12/2152/1442.png"]) {
  try {
    const r = await fetch(u, { headers: { Origin: "https://appassets.androidplatform.net", "User-Agent": "Mozilla/5.0 TopoMaps-CI" } });
    console.log(`WMT ${u} -> ${r.status} ${r.headers.get("content-type")} cors=${r.headers.get("access-control-allow-origin")} bytes=${(await r.arrayBuffer()).byteLength}`);
  } catch (e) { console.log(`WMT ${u} -> ${e.message}`); }
}

// Geocoder check (phone + car search)
for (const [label, headers] of [
  ["plain", {}],
  ["app-origin", { Origin: "https://appassets.androidplatform.net", "User-Agent": "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36" }],
  ["kotlin-ua", { "User-Agent": "TopoMaps-Android/0.1 (github.com/julianochs-gh/topomaps)" }],
]) {
  try {
    const r = await fetch("https://photon.komoot.io/api/?q=Kassel&limit=2&lang=de", { headers });
    const t = await r.text();
    console.log(`PHOTON ${label} -> ${r.status} cors=${r.headers.get("access-control-allow-origin")} ${t.replace(/\s+/g, " ").slice(0, 200)}`);
  } catch (e) { console.log(`PHOTON ${label} -> ${e.message}`); }
}
for (const u of ["https://nominatim.openstreetmap.org/search?q=Kassel&format=jsonv2&limit=1"]) {
  try { const r = await fetch(u, { headers: { "User-Agent": "TopoMaps/0.3 (+https://github.com/julianochs-gh/topomaps)" } }); console.log(`NOMINATIM -> ${r.status} cors=${r.headers.get("access-control-allow-origin")} ${(await r.text()).slice(0, 120)}`); } catch (e) { console.log("NOMINATIM", e.message); }
}
