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
await page.click("#set-close");
// outdoor layers via the quick layers panel
await page.click("#btn-layers");
for (const k of ["hiking", "mtb", "whitewater", "roadbike"]) await page.click(`.lp-tile[data-key="${k}"]`);
await page.click("#lp-close");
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

// ---- Phone search flow on the real map ----
{
  const b2 = await chromium.launch();
  const c2 = await b2.newContext({ viewport: { width: 412, height: 860 }, geolocation: { latitude: 51.31, longitude: 9.48 }, permissions: ["geolocation"] });
  const pg = await c2.newPage();
  const errs = [];
  pg.on("pageerror", (e) => errs.push("pageerror " + e.message));
  pg.on("console", (m) => { if (m.type() === "error") errs.push("console " + m.text().slice(0, 200)); });
  await pg.goto(base);
  await pg.waitForTimeout(6000);
  try {
    await pg.click("#q");
    await pg.fill("#q", "Kassel Bahnhof");
    await pg.press("#q", "Enter");
    await pg.waitForTimeout(4000);
    const items = await pg.$$eval("#results li", (l) => l.map((x) => x.textContent.trim().slice(0, 60)));
    console.log("SEARCH results:", JSON.stringify(items.slice(0, 4)), "hidden:", await pg.$eval("#results", (e) => e.hidden));
    await pg.click("#results li.r-item, #results li:not(.r-empty):not(.r-head)");
    await pg.waitForTimeout(5000);
    console.log("SEARCH sheet:", await pg.$eval("#sheet", (e) => e.hidden ? "hidden" : e.innerText.replace(/\s+/g, " ").slice(0, 120)));
  } catch (e) { console.log("SEARCH failed:", e.message.split("\n")[0]); }
  console.log("SEARCH errors:", JSON.stringify(errs.slice(0, 8)));
  await b2.close();
}

// ---- Phone: plan Kassel -> Göttingen, alternatives, start navigation (camera must land on us) ----
{
  const b6 = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
  const c6 = await b6.newContext({ viewport: { width: 412, height: 860 }, geolocation: { latitude: 51.3127, longitude: 9.4467 }, permissions: ["geolocation"] });
  const pg = await c6.newPage();
  pg.on("pageerror", (e) => console.log("NAV pageerror", e.message));
  await pg.goto(base);
  await pg.waitForTimeout(7000);
  try {
    await pg.click("#q"); await pg.fill("#q", "Göttingen"); await pg.press("#q", "Enter");
    await pg.waitForFunction(() => document.querySelector("#results li:not(.r-empty):not(.r-head)"), null, { timeout: 40000 });
    await pg.click("#results li.r-item, #results li:not(.r-empty):not(.r-head)");
    await pg.waitForTimeout(9000);
    console.log("ALT count:", await pg.evaluate(() => (window.__topo.state.alts || []).length),
      "buttons:", await pg.$$eval("#s-alts button", (l) => l.map((x) => x.innerText.replace(/\s+/g, " "))));
    await pg.screenshot({ path: "shot-5-alts.png" });
    // like a phone on mobile data: elevation tiles arrive late
    await pg.route(/elevation-tiles|terrarium/, async (rt) => { await new Promise((x) => setTimeout(x, 2500)); rt.continue().catch(() => {}); });
    await pg.click("#s-go");
    const t0 = Date.now();
    for (const ms of [300, 800, 1500, 3000, 6000, 9000]) {
      await pg.waitForTimeout(ms - (Date.now() - t0) > 0 ? ms - (Date.now() - t0) : 0);
      const st = await pg.evaluate(() => {
        const m = window.__topo.map, me = window.__topo.state.me;
        const c = m.getCenter();
        const p = me ? m.project(me.coord) : null;
        return { z: +m.getZoom().toFixed(2), pitch: Math.round(m.getPitch()), terr: !!m.getTerrain(), cen: [+c.lng.toFixed(4), +c.lat.toFixed(4)],
          me: me && me.coord.map((x) => +x.toFixed(4)), mePx: p && [Math.round(p.x), Math.round(p.y)], pad: m.getPadding(),
          elev: m.transform && m.transform.elevation, camAlt: m.getFreeCameraOptions ? Math.round(m.getFreeCameraOptions().position.toAltitude()) : null };
      });
      const png = (await pg.screenshot()).toString("base64");
      st.lum = await pg.evaluate(async (b64) => {
        const img = new Image(); img.src = "data:image/png;base64," + b64; await img.decode();
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const g = c.getContext("2d"); g.drawImage(img, 0, 0);
        const d = g.getImageData(0, Math.round(img.height * 0.3), img.width, Math.round(img.height * 0.35)).data;
        let sum = 0, sq = 0, n = 0;
        for (let i = 0; i < d.length; i += 16) { const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; sum += l; sq += l * l; n++; }
        const m = sum / n; return { mean: Math.round(m), sd: Math.round(Math.sqrt(sq / n - m * m)) };
      }, png);
      console.log("NAV t=" + ms, JSON.stringify(st));
    }
    await pg.screenshot({ path: "shot-6-navstart.png" });
  } catch (e) { console.log("NAV failed:", e.message.split("\n")[0]); }
  await b6.close();
}

// ---- Alternatives in both directions + search timing ----
{
  const b7 = await chromium.launch();
  const pg = await (await b7.newContext()).newPage();
  await pg.goto(base);
  await pg.waitForTimeout(3000);
  const res = await pg.evaluate(async () => {
    const out = {};
    for (const [k, a, b] of [["KS-GOE", [9.4467, 51.3127], [9.9349, 51.5413]], ["GOE-KS", [9.9349, 51.5413], [9.4797, 51.3155]], ["Munich-Salzburg", [11.575, 48.137], [13.045, 47.809]], ["KS-Bergen", [9.4797, 51.3155], [5.3221, 60.3913]]]) {
      const t = performance.now();
      try { const r = await TopoNav.route(a, b, "car", { alternatives: true }); const t1 = performance.now(); const more = r.moreAlternatives ? await r.moreAlternatives : [];
        out[k] = [Math.round(r.duration / 60), ...r.alternatives.concat(more).map((x) => Math.round(x.duration / 60) + (x.ferry ? "F" : ""))].join("/") + ` min, main ${Math.round(t1 - t)} ms, alts +${Math.round(performance.now() - t1)} ms`; }
      catch (e) { out[k] = e.message; }
    }
    for (const q of ["Wiesenstraße 5 Kassel", "Göttingen Bahnhof", "Bremen", "Hamburg", "Kassel"]) {
      const t = performance.now();
      try { const r = await TopoNav.geocode(q, [9.48, 51.31]); out[q] = r.length + " results, first: " + (r[0] ? r[0].name + " (" + r[0].sub + ") " + r[0].coord.map((v) => v.toFixed(2)) : "-") + " in " + Math.round(performance.now() - t) + " ms"; } catch (e) { out[q] = e.message; }
    }
    return out;
  });
  console.log("ALTS+GEO:", JSON.stringify(res));
  try { console.log("GUIDE:", JSON.stringify(await pg.evaluate(async () => {
    const r = await TopoNav.route([9.4467, 51.3127], [9.9349, 51.5413], "car");
    return { ra: r.steps.filter((x) => x.exitAngle != null).map((x) => x.exit + "@" + Math.round(x.exitAngle)), lanes: r.steps.filter((x) => x.lanes && x.lanes.length > 1).length, sample: (r.steps.find((x) => x.lanes && x.lanes.some((l) => !l.valid)) || {}).lanes };
  }))); } catch (e) { console.log("GUIDE failed:", e.message); }
  console.log("GEO Bremen all:", JSON.stringify(await pg.evaluate(async () => (await TopoNav.geocode("Bremen ", [9.48, 51.31])).map((x) => `${x.name}|${x.sub}|${x.rank}`))));
  for (const u of ["https://photon.komoot.io/api/?q=Bremen&limit=8&lang=de", "https://photon.komoot.io/api/?q=Bremen&limit=8&lang=de&lat=51.31&lon=9.48&location_bias_scale=0.5&zoom=10"]) {
    try { const j = await (await fetch(u)).json(); console.log("PHOTON RAW", u.slice(30), JSON.stringify(j.features.map((f) => [f.properties.name, f.properties.osm_key, f.properties.osm_value, f.properties.type, f.properties.state]))); } catch (e) { console.log("PHOTON RAW fail", e.message); }
  }
  await b7.close();
}

// ---- Conditions overlays: avalanche danger + snowfall (Innsbruck) ----
{
  const b8 = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
  const pg = await (await b8.newContext({ viewport: { width: 500, height: 700 } })).newPage();
  pg.on("pageerror", (e) => console.log("COND pageerror", e.message));
  await pg.goto(base);
  await pg.waitForTimeout(5000);
  try {
    const r = await pg.evaluate(async () => {
      const T = window.__topo, m = T.map;
      m.jumpTo({ center: [10.0, 46.5], zoom: 5.6 });
      const av = new TopoConditions.Avalanche(m), sn = new TopoConditions.Snowfall(m);
      let regions = 0, rated = 0, date = null, err = null;
      try { await av.setEnabled(true); regions = (av.regions && av.regions.features.length) || 0; date = av.date;
        rated = Object.keys(av.ratings || {}).filter((k) => !k.includes(":") && av.ratings[k] > 0).length; } catch (e) { err = e.message; }
      await sn.setEnabled(true);
      await new Promise((res) => setTimeout(res, 6000));
      const g = sn.grid;
      let hourOk = null;
      try { sn.setHour(5); hourOk = sn.times && sn.times.length + " h, cc0=" + (g && g.cc[0] && g.cc[0][5]); sn.setHour(null); } catch (e) { hourOk = "ERR " + e.message; }
      return { hourOk, regions, rated, date, err, snowGrid: g ? g.vals.length : 0, snowMax: g ? Math.max(...g.vals).toFixed(1) : null, layer: !!m.getLayer("snowfall") };
    });
    console.log("COND:", JSON.stringify(r));
  } catch (e) { console.log("COND failed:", e.message); }
  await b8.close();
}

// ---- Road shields abroad: what refs do the tiles carry? ----
{
  const b9 = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"] });
  const pg = await (await b9.newContext({ viewport: { width: 500, height: 700 } })).newPage();
  await pg.goto(base);
  await pg.waitForTimeout(4000);
  for (const [name, c] of [["NO", [13.2, 65.84]], ["DE", [9.6, 51.4]], ["FR", [6.6, 45.9]], ["IT", [11.3, 46.5]]]) {
    try {
      const r = await pg.evaluate(async (c) => {
        const m = window.__topo.map;
        m.jumpTo({ center: c, zoom: 10 });
        await new Promise((res) => { const t = setTimeout(res, 8000); m.once("idle", () => { clearTimeout(t); res(); }); });
        const f = m.querySourceFeatures("omt", { sourceLayer: "transportation_name" })
          .filter((x) => ["motorway", "trunk", "primary", "secondary"].includes(x.properties.class));
        const seen = new Set(), out = [];
        for (const x of f) { const p = x.properties; const k = JSON.stringify([p.ref, p.network, p.route_1_ref, p.route_1_network]);
          if (!seen.has(k)) { seen.add(k); out.push(k); } }
        const shown = m.queryRenderedFeatures({ layers: ["road-ref"] }).slice(0, 5).map((x) => JSON.stringify(x.properties.ref));
        return { n: f.length, uniq: out.slice(0, 12), shown };
      }, c);
      console.log("SHIELD", name, JSON.stringify(r));
    } catch (e) { console.log("SHIELD", name, "failed", e.message); }
  }
  await b9.close();
}

// ---- Ferries Kassel -> Bergen: diagnostics ----
{
  const b10 = await chromium.launch();
  const pg = await (await b10.newContext()).newPage();
  await pg.goto(base);
  await pg.waitForTimeout(3000);
  try {
    const r = await pg.evaluate(async () => {
      const from = [9.4797, 51.3155], to = [5.3221, 60.3913];
      const t0 = performance.now();
      let best = null, err = null;
      try { best = await TopoNav.route(from, to, "car", { timeout: 90000 }); } catch (e) { err = "main: " + e.message; }
      const t1 = performance.now();
      if (!best) best = { duration: 22 * 3600, coords: [from, to], steps: [] };
      let fer = [];
      try { fer = await TopoNav.ferries(from, to, best, {}); } catch (e) { err = (err || "") + " ferries: " + e.message; }
      return { mainMin: Math.round(best.duration / 60), mainMs: Math.round(t1 - t0), ferryMs: Math.round(performance.now() - t1), err,
        result: fer.map((x) => Math.round(x.duration / 60) + " " + x.ferryName), debug: TopoNav.ferries.debug };
    });
    console.log("FERRY:", JSON.stringify(r));
  } catch (e) { console.log("FERRY failed:", e.message); }
  await b10.close();
}

// ---- Car mode: simulate driving, count console noise and main-thread lag ----
{
  const b3 = await chromium.launch();
  const pg = await (await b3.newContext({ viewport: { width: 800, height: 480 } })).newPage();
  let warn = 0; const samples = new Map();
  pg.on("console", (m) => { if (m.type() === "warning" || m.type() === "error") { warn++; const k = m.text().slice(0, 120); samples.set(k, (samples.get(k) || 0) + 1); } });
  pg.on("pageerror", (e) => { warn++; samples.set("pageerror " + e.message.slice(0, 100), 1); });
  await pg.goto(base + "?mode=car");
  await pg.waitForTimeout(6000);
  await pg.evaluate(() => {
    const coords = []; for (let i = 0; i < 200; i++) coords.push([9.40 + i * 0.0008, 51.30 + i * 0.0003]);
    topo.setRoute(coords, null, ["A7"]); topo.setNavigating(true);
    let i = 0; window.__drive = setInterval(() => { const c = coords[Math.min(i++, 199)]; topo.setLocation(c[0], c[1], 68 + (Math.random() - 0.5) * 8, 14, 6); }, 1000);
    window.__lag = 0; let last = performance.now();
    window.__lagT = setInterval(() => { const now = performance.now(); window.__lag = Math.max(window.__lag, now - last - 100); last = now; }, 100);
  });
  warn = 0; samples.clear();
  await pg.waitForTimeout(15000);
  console.log("CAR warnings in 15s:", warn, "max main-thread lag ms:", Math.round(await pg.evaluate(() => window.__lag)), "bearing:", Math.round(await pg.evaluate(() => window.__topo.map.getBearing())));
  console.log("CAR top messages:", JSON.stringify([...samples.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)));
  await pg.screenshot({ path: "shot-4-car.png" });
  await pg.evaluate(() => { const st = JSON.parse(localStorage.getItem("topo.settings.v1") || "{}"); st.nav3d = false; localStorage.setItem("topo.settings.v1", JSON.stringify(st)); });
  await pg.reload(); await pg.waitForTimeout(6000);
  await pg.evaluate(() => {
    const coords = []; for (let i = 0; i < 200; i++) coords.push([9.40 + i * 0.0008, 51.30 + i * 0.0003]);
    topo.setRoute(coords, null, ["A7"]); topo.setNavigating(true);
    let i = 0; setInterval(() => { const c = coords[Math.min(i++, 199)]; topo.setLocation(c[0], c[1], 68 + (Math.random() - 0.5) * 8, 14, 6); }, 1000);
    window.__lag = 0; let last = performance.now();
    setInterval(() => { const now = performance.now(); window.__lag = Math.max(window.__lag, now - last - 100); last = now; }, 100);
  });
  await pg.waitForTimeout(15000);
  console.log("CAR pitch nav3d=off:", Math.round(await pg.evaluate(() => window.__topo.map.getPitch())));
  await pg.evaluate(() => topo.toggle3d()); await pg.waitForTimeout(1500);
  console.log("CAR pitch after toggle (3D on):", Math.round(await pg.evaluate(() => window.__topo.map.getPitch())));
  await pg.evaluate(() => topo.toggle3d()); await pg.waitForTimeout(1500);
  console.log("CAR pitch after toggle (3D off):", Math.round(await pg.evaluate(() => window.__topo.map.getPitch())));
  console.log("CAR (2D) max main-thread lag ms:", Math.round(await pg.evaluate(() => window.__lag)), "bearing:", Math.round(await pg.evaluate(() => window.__topo.map.getBearing())));
  await b3.close();
}

// ---- Motorway exits along a real route (Kassel -> Göttingen) ----
{
  const b4 = await chromium.launch();
  const pg = await (await b4.newContext()).newPage();
  await pg.goto(base);
  await pg.waitForTimeout(4000);
  const res = await pg.evaluate(async () => {
    try {
      const r = await TopoNav.route([9.49, 51.31], [9.93, 51.53], "car");
      const ex = await TopoExits.forRoute(r);
      return { km: Math.round(r.distance / 1000), n: ex.length, first: ex.slice(0, 6).map((x) => `${Math.round(x.along / 1000)}km ${x.text}`) };
    } catch (e) { return { error: e.message }; }
  });
  console.log("EXITS:", JSON.stringify(res));
  await b4.close();
}

// ---- Reroute parameters (heading + U-turns at stops) accepted by the server ----
{
  const b5 = await chromium.launch();
  const pg = await (await b5.newContext()).newPage();
  await pg.goto(base);
  await pg.waitForTimeout(3000);
  const res = await pg.evaluate(async () => {
    const out = {};
    try {
      // on the A7 near Kassel heading north vs. south, with a stop
      const pts = [[9.5262, 51.3530], [9.66, 51.42], [9.93, 51.53]];
      const north = await TopoNav.route(pts, "car", { bearing: 20 });
      const south = await TopoNav.route(pts, "car", { bearing: 200 });
      const none = await TopoNav.route(pts, "car");
      out.north = Math.round(north.duration / 60); out.south = Math.round(south.duration / 60); out.none = Math.round(none.duration / 60);
    } catch (e) { out.error = e.message; }
    return out;
  });
  console.log("REROUTE minutes:", JSON.stringify(res));
  await b5.close();
}
