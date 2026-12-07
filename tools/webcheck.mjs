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
await page.evaluate(() => {
  localStorage.setItem("topo.settings.v1", JSON.stringify(Object.assign(JSON.parse(localStorage.getItem("topo.settings.v1") || "{}"), { hiking: true, mtb: true, whitewater: true, roadbike: true })));
});
await page.click("#btn-settings");
await page.click('#st-theme button[data-v="light"]');
await page.click("#set-close");
await page.waitForTimeout(1500);
await page.screenshot({ path: "shot-2-light.png" });
await page.reload();
await page.waitForTimeout(6000);
console.log("after reload styleReady:", await page.evaluate(() => window.__topo.state.styleReady), "zoom:", await page.evaluate(() => window.__topo.map.getZoom()));
await page.evaluate(() => { window.__topo.state.follow = false; window.__topo.map.jumpTo({ center: [9.17, 46.92], zoom: 13 }); });
await page.waitForTimeout(40000);
const counts = await page.evaluate(() => {
  const m = window.__topo.map, out = {};
  for (const k of ["hiking", "mtb", "whitewater", "cycleroutes"]) {
    const s = m.getSource(k); out[k] = s && s._data && s._data.features ? s._data.features.length : (s && s._data && s._data.geojson ? s._data.geojson.features.length : "?");
  }
  return out;
});
console.log("overlay features:", JSON.stringify(counts));
await page.screenshot({ path: "shot-3-trails.png" });
const important = logs.filter((l) => /pageerror|\[error\]|\[warn|overpass/.test(l) && !/GL Driver|swiftshader/i.test(l));
console.log("---- errors/warnings ----\n" + important.slice(0, 80).join("\n"));
console.log("---- failed requests (non-aborted) ----\n" + logs.filter((l) => l.startsWith("[requestfailed]") && !l.includes("ERR_ABORTED")).slice(0, 30).join("\n"));
await browser.close();
