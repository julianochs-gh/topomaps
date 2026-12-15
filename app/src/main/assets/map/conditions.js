/* Mountain conditions overlays:
 *  - Avalanche danger: today's EAWS danger levels (avalanches.org / avalanche.report) per micro-region,
 *    region outlines bundled at build time (data/eaws-regions.json, from the EAWS regions project).
 *  - Snowfall: fresh snow expected in the next 24 h from Open-Meteo, sampled on a grid over the
 *    current view and drawn as a smooth colour layer.
 */
(function () {
  "use strict";

  const LEVEL_COLORS = ["rgba(0,0,0,0)", "#ccff66", "#ffff00", "#ff9900", "#ff0000", "#a00000"];
  const LEVEL_NAMES = ["keine Angabe", "1 – gering", "2 – mäßig", "3 – erheblich", "4 – groß", "5 – sehr groß"];

  function berlinDate(offsetDays) {
    const d = new Date(Date.now() + (offsetDays || 0) * 864e5);
    return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(d); // YYYY-MM-DD
  }

  async function fetchJson(url, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 12000);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  // ---------------------------------------------------------------- avalanche
  class Avalanche {
    constructor(map, notify) {
      this.map = map; this.notify = notify || (() => {});
      this.on = false; this.loaded = false; this.ratings = null; this.date = null;
    }
    async ensureLayers() {
      const m = this.map;
      if (!m.getSource("avalanche")) {
        if (!this.regions) {
          try { this.regions = await fetchJson("data/eaws-regions.json", 20000); }
          catch (e) { throw new Error("Lawinen-Regionen nicht verfügbar"); }
        }
        if (!m.getSource("avalanche")) m.addSource("avalanche", { type: "geojson", data: this.regions, promoteId: "id" });
      }
      const before = m.getLayer("waterway") ? "waterway" : undefined;
      if (!m.getLayer("avalanche-fill")) {
        m.addLayer({
          id: "avalanche-fill", type: "fill", source: "avalanche",
          paint: {
            "fill-color": ["match", ["coalesce", ["feature-state", "level"], 0],
              1, LEVEL_COLORS[1], 2, LEVEL_COLORS[2], 3, LEVEL_COLORS[3], 4, LEVEL_COLORS[4], 5, LEVEL_COLORS[5], LEVEL_COLORS[0]],
            "fill-opacity": ["interpolate", ["linear"], ["zoom"], 6, 0.45, 12, 0.28],
          },
        }, before);
        m.addLayer({
          id: "avalanche-line", type: "line", source: "avalanche",
          paint: {
            "line-color": ["match", ["coalesce", ["feature-state", "level"], 0], 0, "rgba(0,0,0,0)", "rgba(0,0,0,0.45)"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.3, 12, 1],
          },
        }, before);
      }
    }
    async load() {
      // today's bulletin; before it is published (early morning) yesterday's evening forecast
      for (const off of [0, -1]) {
        const day = berlinDate(off);
        try {
          const j = await fetchJson(`https://static.avalanche.report/eaws_bulletins/${day}/${day}.ratings.json`);
          if (j && j.maxDangerRatings) { this.ratings = j.maxDangerRatings; this.date = day; return; }
        } catch (e) { /* try the day before */ }
      }
      throw new Error("Lawinenlagebericht nicht erreichbar");
    }
    apply() {
      const m = this.map, r = this.ratings;
      if (!r || !m.getSource("avalanche") || !this.regions) return;
      const feats = this.regions.features || [];
      for (const f of feats) {
        const id = f.properties && f.properties.id;
        if (!id) continue;
        const v = r[id];
        m.setFeatureState({ source: "avalanche", id }, { level: typeof v === "number" ? v : 0 });
      }
    }
    async setEnabled(on) {
      this.on = on;
      const m = this.map;
      if (!on) {
        for (const id of ["avalanche-fill", "avalanche-line"]) if (m.getLayer(id)) m.setLayoutProperty(id, "visibility", "none");
        return;
      }
      try {
        await this.ensureLayers();
        for (const id of ["avalanche-fill", "avalanche-line"]) m.setLayoutProperty(id, "visibility", "visible");
        if (!this.ratings || this.date !== berlinDate(0)) await this.load();
        this.apply();
      } catch (e) { this.notify(e.message || "Lawinendaten nicht verfügbar"); }
    }
    describe(feature) {
      const id = feature.properties.id;
      const r = this.ratings || {};
      const lv = r[id] || 0;
      const hi = r[id + ":high"], lo = r[id + ":low"];
      let txt = "Lawinengefahr " + LEVEL_NAMES[lv];
      if (hi != null && lo != null && hi !== lo) txt += ` (oben ${hi}, unten ${lo})`;
      return txt + " · " + (this.date === berlinDate(0) ? "heute" : this.date);
    }
  }

  // ---------------------------------------------------------------- snowfall
  // cm of fresh snow in the next 24 h → colour (transparent below 0.5 cm)
  const SNOW_STOPS = [[0.5, [180, 220, 255, 0]], [1, [170, 210, 255, 110]], [5, [90, 160, 255, 150]],
    [15, [120, 90, 230, 170]], [30, [200, 70, 200, 185]], [60, [255, 255, 255, 200]]];
  function snowColor(cm) {
    // transparent pixels keep a light colour: blending towards them never gives dark fringes
    if (!(cm >= SNOW_STOPS[0][0])) return [228, 234, 242, 0];
    for (let i = 1; i < SNOW_STOPS.length; i++) {
      const [b, cb] = SNOW_STOPS[i], [a, ca] = SNOW_STOPS[i - 1];
      if (cm <= b) { const t = (cm - a) / (b - a); return ca.map((v, k) => v + (cb[k] - v) * t); }
    }
    return SNOW_STOPS[SNOW_STOPS.length - 1][1];
  }

  class Snowfall {
    constructor(map, notify) {
      this.map = map; this.notify = notify || (() => {});
      this.on = false; this.grid = null; this.key = ""; this.busy = false;
      this.onMove = () => { clearTimeout(this.t); this.t = setTimeout(() => this.refresh(), 700); };
    }
    async setEnabled(on) {
      this.on = on;
      const m = this.map;
      if (!on) {
        m.off("moveend", this.onMove);
        if (m.getLayer("snowfall")) m.setLayoutProperty("snowfall", "visibility", "none");
        return;
      }
      m.on("moveend", this.onMove);
      if (m.getLayer("snowfall")) m.setLayoutProperty("snowfall", "visibility", "visible");
      this.refresh(true);
    }
    // Fixed global grid (spacing by zoom) with a 1-hour cache per grid point: panning reuses data,
    // so the free API's rate limit (each location counts as one call) is not exhausted
    async refresh(force) {
      if (!this.on || this.busy) return;
      const m = this.map, b = m.getBounds();
      let w = b.getWest(), e = b.getEast(), s = Math.max(-80, b.getSouth()), n = Math.min(80, b.getNorth());
      const raw = (e - w) / 8;
      const sp = [0.1, 0.25, 0.5, 1, 2, 4].find((x) => x >= raw) || 4;
      const i0 = Math.floor(w / sp) - 1, i1 = Math.ceil(e / sp) + 1, j0 = Math.floor(s / sp) - 1, j1 = Math.ceil(n / sp) + 1;
      const NX = i1 - i0 + 1, NY = j1 - j0 + 1;
      if (NX * NY > 400) return;
      const now = Date.now();
      this.cache = this.cache || new Map();
      const need = [];
      for (let j = j1; j >= j0; j--) for (let i = i0; i <= i1; i++) {
        const k = sp + ":" + i + ":" + j, c = this.cache.get(k);
        if (!c || now - c.t > 3600e3) need.push({ k, lat: (j * sp).toFixed(3), lon: (i * sp).toFixed(3) });
      }
      this.busy = true;
      try {
        for (let q = 0; q < need.length; q += 100) {
          const part = need.slice(q, q + 100);
          const url = "https://api.open-meteo.com/v1/forecast?latitude=" + part.map((x) => x.lat).join(",") +
            "&longitude=" + part.map((x) => x.lon).join(",") + "&hourly=snowfall,cloud_cover&forecast_hours=24&timezone=GMT";
          let j;
          for (let attempt = 0; ; attempt++) {
            try { j = await fetchJson(url, 20000); break; }
            catch (err) { if (attempt >= 1) throw err; await new Promise((r) => setTimeout(r, 4000)); }
          }
          const arr = Array.isArray(j) ? j : [j];
          arr.forEach((x, idx) => {
            const h = x.hourly || {};
            const sf = (h.snowfall || []).map((y) => y || 0), cc = (h.cloud_cover || []).map((y) => y || 0);
            const v = sf.reduce((a, y) => a + y, 0);
            if (part[idx]) this.cache.set(part[idx].k, { v, sf, cc, t: now });
            if (idx === 0 && h.time) this.times = h.time.map((t) => new Date(t + "Z"));
          });
        }
        const vals = [], sf = [], cc = [];
        for (let j = j1; j >= j0; j--) for (let i = i0; i <= i1; i++) {
          const c = this.cache.get(sp + ":" + i + ":" + j);
          vals.push(c ? c.v : 0); sf.push(c ? c.sf : []); cc.push(c ? c.cc : []);
        }
        if (!this.times) { // cached data only: hours from now
          const t0 = new Date(); t0.setUTCMinutes(0, 0, 0);
          this.times = Array.from({ length: 24 }, (_, k) => new Date(t0.getTime() + k * 3600e3));
        }
        this.grid = { w: i0 * sp, e: i1 * sp, s: j0 * sp, n: j1 * sp, NX, NY, vals, sf, cc };
        this.draw();
        if (this.onUpdate) this.onUpdate();
      } catch (err) {
        console.warn("snowfall", err);
        this.notify("Wetterdaten gerade nicht abrufbar (" + (err.message || "Netz") + ")");
      } finally { this.busy = false; }
    }
    draw() {
      const g = this.grid, m = this.map;
      if (!g) return;
      // bilinear interpolation of the 9×9 grid onto a small canvas, stretched over the area
      const W = Math.min(640, g.NX * 24), H = Math.min(640, g.NY * 24);
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const ctx = c.getContext("2d"), img = ctx.createImageData(W, H);
      // hour === null: total of the next 24 h; otherwise that hour's clouds + snowfall rate (animation)
      const h = this.hour;
      const v = h == null ? (i, j) => g.vals[j * g.NX + i] || 0 : (i, j) => (g.sf[j * g.NX + i][h] || 0) * 10;
      const cl = (i, j) => g.cc[j * g.NX + i][h] || 0;
      for (let y = 0; y < H; y++) {
        const fy = y / (H - 1) * (g.NY - 1), j0 = Math.min(g.NY - 2, Math.floor(fy)), ty = fy - j0;
        for (let x = 0; x < W; x++) {
          const fx = x / (W - 1) * (g.NX - 1), i0 = Math.min(g.NX - 2, Math.floor(fx)), tx = fx - i0;
          const cm = (v(i0, j0) * (1 - tx) + v(i0 + 1, j0) * tx) * (1 - ty) + (v(i0, j0 + 1) * (1 - tx) + v(i0 + 1, j0 + 1) * tx) * ty;
          let col = snowColor(cm);
          if (h != null) {
            // clouds: soft veil that fades in smoothly from 20 % to full cover, snow blended on top
            const cc = (cl(i0, j0) * (1 - tx) + cl(i0 + 1, j0) * tx) * (1 - ty) + (cl(i0, j0 + 1) * (1 - tx) + cl(i0 + 1, j0 + 1) * tx) * ty;
            let t = Math.max(0, Math.min(1, (cc - 20) / 80)); t = t * t * (3 - 2 * t);
            const ca = 115 * t, sa = col[3], a = sa + ca * (1 - sa / 255);
            if (a > 0) {
              const mix = (k, cloudV) => (col[k] * sa + cloudV * ca * (1 - sa / 255)) / a;
              col = [mix(0, 228), mix(1, 234), mix(2, 242), a];
            } else col = [228, 234, 242, 0];
          }
          const k = (y * W + x) * 4;
          img.data[k] = col[0]; img.data[k + 1] = col[1]; img.data[k + 2] = col[2]; img.data[k + 3] = col[3];
        }
      }
      ctx.putImageData(img, 0, 0);
      const coords = [[g.w, g.n], [g.e, g.n], [g.e, g.s], [g.w, g.s]];
      const url = c.toDataURL();
      const src = m.getSource("snowfall");
      if (src) src.updateImage({ url, coordinates: coords });
      else {
        m.addSource("snowfall", { type: "image", url, coordinates: coords });
        m.addLayer({ id: "snowfall", type: "raster", source: "snowfall",
          paint: { "raster-opacity": 0.75, "raster-fade-duration": 0, "raster-resampling": "linear" } },
        m.getLayer("waterway") ? "waterway" : undefined);
      }
    }
    setHour(h) { this.hour = h; this.draw(); }

    valueAt(lngLat) {
      const g = this.grid;
      if (!g || lngLat.lng < g.w || lngLat.lng > g.e || lngLat.lat < g.s || lngLat.lat > g.n) return null;
      const i = Math.round((lngLat.lng - g.w) / (g.e - g.w) * (g.NX - 1));
      const j = Math.round((g.n - lngLat.lat) / (g.n - g.s) * (g.NY - 1));
      return this.hour == null ? g.vals[j * g.NX + i] : (g.sf[j * g.NX + i][this.hour] || 0);
    }
  }

  window.TopoConditions = { Avalanche, Snowfall, LEVEL_COLORS, LEVEL_NAMES };
})();
