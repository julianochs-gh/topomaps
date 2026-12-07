// Outdoor overlays from OpenStreetMap via the Overpass API (no key needed):
//  - hiking paths with their SAC difficulty (sac_scale T1–T6)
//  - mountain bike trails with their difficulty (mtb:scale S0–S5)
//  - whitewater sections with their grade (whitewater:section_grade I–VI)
// Data is loaded per map tile around the view and cached in memory.
(function () {
  "use strict";

  const ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
  ];

  const SAC = {
    hiking: 1, mountain_hiking: 2, demanding_mountain_hiking: 3,
    alpine_hiking: 4, demanding_alpine_hiking: 5, difficult_alpine_hiking: 6,
  };

  const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
  function parseGrade(v) {
    if (!v) return 0;
    const s = String(v).toLowerCase().trim();
    const m = /^(vi|v|iv|iii|ii|i)\b/.exec(s);
    if (m) return ROMAN[m[1]];
    const n = parseInt(s, 10);
    return n >= 1 && n <= 6 ? n : 0;
  }
  const ROMAN_OUT = ["", "I", "II", "III", "IV", "V", "VI"];

  const LAYERS = {
    hiking: {
      zoom: 11, minView: 12,
      query: (b) => `[out:json][timeout:25];way["highway"~"^(path|footway|track|steps|bridleway)$"]["sac_scale"](${b});out tags geom;`,
      feature(el) {
        const sac = SAC[el.tags.sac_scale];
        if (!sac) return null;
        return { sac, name: el.tags.name || "", label: "T" + sac };
      },
    },
    mtb: {
      zoom: 11, minView: 12,
      query: (b) => `[out:json][timeout:25];way["highway"]["mtb:scale"](${b});out tags geom;`,
      feature(el) {
        const m = /^(\d)/.exec(String(el.tags["mtb:scale"] || ""));
        if (!m) return null;
        const g = Math.min(5, +m[1]);
        return { mtb: g, name: el.tags.name || el.tags["mtb:name"] || "", label: "S" + g };
      },
    },
    cycleroutes: {
      zoom: 10, minView: 10,
      query: (b) => `[out:json][timeout:40];rel["route"="bicycle"]["network"~"^(icn|ncn|rcn)$"](${b});out tags geom;`,
      feature(el) {
        return { network: el.tags.network || "", name: el.tags.name || el.tags.ref || "", label: el.tags.ref || "" };
      },
    },
    whitewater: {
      zoom: 9, minView: 9,
      query: (b) => `[out:json][timeout:25];(way["whitewater:section_grade"](${b});way["waterway"]["whitewater"](${b}););out tags geom;`,
      feature(el) {
        const g = parseGrade(el.tags["whitewater:section_grade"] || el.tags["whitewater:grade"]);
        return { grade: g, name: el.tags["whitewater:section_name"] || el.tags.name || "",
          label: g ? "WW " + ROMAN_OUT[g] : "WW" };
      },
    },
  };

  // slippy tile helpers
  const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
  const lat2y = (lat, z) => {
    const r = (lat * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
  };
  const x2lon = (x, z) => (x / 2 ** z) * 360 - 180;
  const y2lat = (y, z) => {
    const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
    return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  };

  // Overpass allows only a couple of parallel requests per client: run them one at a time,
  // retry on 429/504 with backoff and switch mirrors.
  let chain = Promise.resolve();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function request(q) {
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      const url = ENDPOINTS[attempt % ENDPOINTS.length];
      try {
        const r = await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q),
          headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        if (r.ok) return await r.json();
        lastErr = new Error("Overpass " + r.status);
        if (r.status === 429 || r.status >= 500) { await sleep(2000 * (attempt + 1)); continue; }
        throw lastErr;
      } catch (e) {
        lastErr = e;
        await sleep(1500 * (attempt + 1));
      }
    }
    throw lastErr;
  }
  function overpass(q) {
    const run = chain.then(() => request(q));
    chain = run.catch(() => {}).then(() => sleep(300));
    return run;
  }

  class Overlay {
    constructor(map, kind) {
      this.map = map; this.kind = kind; this.def = LAYERS[kind];
      this.cache = new Map();   // tile key -> features[]
      this.pending = new Set();
      this.enabled = false;
      this.timer = 0;
      map.on("moveend", () => this.schedule());
    }
    setEnabled(on) {
      this.enabled = on;
      if (on) this.schedule(); else this.render();
    }
    schedule() {
      clearTimeout(this.timer);
      if (this.enabled) this.timer = setTimeout(() => this.load(), 500);
    }
    async load() {
      const m = this.map, z = this.def.zoom;
      if (!this.enabled || m.getZoom() < this.def.minView) { this.render(); return; }
      const b = m.getBounds();
      const x0 = lon2x(b.getWest(), z), x1 = lon2x(b.getEast(), z);
      const y0 = lat2y(b.getNorth(), z), y1 = lat2y(b.getSouth(), z);
      const tiles = [];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([x, y]);
      // nearest tiles first, at most 6 requests per move
      const c = m.getCenter(), cx = lon2x(c.lng, z), cy = lat2y(c.lat, z);
      tiles.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
      const todo = tiles.filter(([x, y]) => !this.cache.has(`${x}/${y}`) && !this.pending.has(`${x}/${y}`)).slice(0, 6);
      this.render();
      for (const [x, y] of todo) {
        const key = `${x}/${y}`;
        this.pending.add(key);
        const bbox = [y2lat(y + 1, z), x2lon(x, z), y2lat(y, z), x2lon(x + 1, z)].map((v) => v.toFixed(5)).join(",");
        try {
          const j = await overpass(this.def.query(bbox));
          const feats = [];
          for (const el of j.elements || []) {
            const props = el.tags ? this.def.feature(el) : null;
            if (!props) continue;
            // ways carry their geometry directly, relations per member way
            const parts = el.type === "way" ? [{ ref: el.id, geometry: el.geometry }]
              : el.type === "relation" ? (el.members || []).filter((m) => m.type === "way") : [];
            for (const part of parts) {
              if (!part.geometry || part.geometry.length < 2) continue;
              feats.push({ type: "Feature", properties: Object.assign({ id: el.type[0] + el.id + "-" + part.ref }, props),
                geometry: { type: "LineString", coordinates: part.geometry.filter(Boolean).map((p) => [p.lon, p.lat]) } });
            }
          }
          this.cache.set(key, feats);
          if (this.cache.size > 80) this.cache.delete(this.cache.keys().next().value);
        } catch (e) {
          console.warn(this.kind, e);
        } finally {
          this.pending.delete(key);
        }
        this.render();
      }
    }
    render() {
      const src = this.map.getSource(this.kind);
      if (!src) return;
      if (!this.enabled) { src.setData({ type: "FeatureCollection", features: [] }); return; }
      const seen = new Set(), features = [];
      for (const list of this.cache.values()) {
        for (const f of list) {
          if (seen.has(f.properties.id)) continue;
          seen.add(f.properties.id); features.push(f);
        }
      }
      src.setData({ type: "FeatureCollection", features });
    }
  }

  window.TopoTrails = { Overlay };
})();
