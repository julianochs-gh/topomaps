// Outdoor overlays from OpenStreetMap via the Overpass API (no key needed):
//  - hiking paths with their SAC difficulty (sac_scale T1–T6)
//  - mountain bike trails with their difficulty (mtb:scale S0–S5)
//  - whitewater sections with their grade (whitewater:section_grade I–VI)
// Data is loaded per map tile around the view and cached in memory.
(function () {
  "use strict";

  // In the Android app the query goes through a native proxy that sends a proper
  // User-Agent, tries several mirrors and caches results on the device.
  const IN_APP = location.host === "appassets.androidplatform.net";
  // overpass-api.de is the reliable one (slow under load); mirrors as fallback
  const ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
  ];
  const b64url = (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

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

  // Way-based overlays share one Overpass query per tile.
  const KINDS = {
    hiking: {
      clause: (b) => `way["highway"]["sac_scale"](${b});`,
      feature(t) {
        const sac = SAC[t.sac_scale];
        return sac ? { sac, name: t.name || "", label: "T" + sac } : null;
      },
    },
    mtb: {
      clause: (b) => `way["highway"]["mtb:scale"](${b});`,
      feature(t) {
        const m = /^(\d)/.exec(String(t["mtb:scale"] || ""));
        if (!m) return null;
        const g = Math.min(5, +m[1]);
        return { mtb: g, name: t.name || t["mtb:name"] || "", label: "S" + g };
      },
    },
    whitewater: {
      // graded sections on the river, plus paddling route relations (route=canoe / whitewater)
      clause: (b) => `way["whitewater:section_grade"](${b});rel["route"~"^(canoe|whitewater)$"](${b});`,
      feature(t) {
        const isRoute = t.type === "route" || t.route === "canoe" || t.route === "whitewater";
        if (!t["whitewater:section_grade"] && !isRoute) return null;
        const g = parseGrade(t["whitewater:section_grade"] || t["whitewater:grade"]);
        return { grade: g, name: t["whitewater:section_name"] || t.name || "", label: g ? "WW " + ROMAN_OUT[g] : "WW" };
      },
    },
  };
  const TILE_Z = 11, MIN_VIEW = 11;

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
        const r = IN_APP
          ? await fetch("/proxy/overpass/" + b64url(q))
          : await fetch(url, { method: "POST", body: "data=" + encodeURIComponent(q),
              headers: { "Content-Type": "application/x-www-form-urlencoded" } });
        if (r.ok) {
          const txt = await r.text();
          try { return JSON.parse(txt); } catch (e) { lastErr = new Error("Overpass: keine JSON-Antwort"); await sleep(2000 * (attempt + 1)); continue; }
        }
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

  class Manager {
    constructor(map, onStatus) {
      this.map = map;
      this.onStatus = onStatus || (() => {});
      this.enabled = { hiking: false, mtb: false, whitewater: false };
      this.cache = new Map();   // tile key -> { kind: features[] }
      this.pending = new Set();
      this.timer = 0;
      map.on("moveend", () => this.schedule());
    }
    setEnabled(kind, on) {
      if (this.enabled[kind] === on) return;
      this.enabled[kind] = on;
      this.render();
      this.schedule();
    }
    anyOn() { return Object.values(this.enabled).some(Boolean); }
    schedule() {
      clearTimeout(this.timer);
      if (this.anyOn()) this.timer = setTimeout(() => this.load(), 500);
    }
    async load() {
      const m = this.map, z = TILE_Z;
      if (!this.anyOn() || m.getZoom() < MIN_VIEW) return;
      const bnd = m.getBounds();
      const x0 = lon2x(bnd.getWest(), z), x1 = lon2x(bnd.getEast(), z);
      const y0 = lat2y(bnd.getNorth(), z), y1 = lat2y(bnd.getSouth(), z);
      const tiles = [];
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([x, y]);
      const c = m.getCenter(), cx = lon2x(c.lng, z), cy = lat2y(c.lat, z);
      tiles.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
      const todo = tiles.filter(([x, y]) => !this.cache.has(`${x}/${y}`) && !this.pending.has(`${x}/${y}`)).slice(0, 4);
      if (todo.length) this.onStatus("Wege werden geladen …");
      let failed = 0;
      for (const [x, y] of todo) {
        const key = `${x}/${y}`;
        this.pending.add(key);
        const bbox = [y2lat(y + 1, z), x2lon(x, z), y2lat(y, z), x2lon(x + 1, z)].map((v) => v.toFixed(4)).join(",");
        // always fetch all kinds: one request per tile, toggling later costs nothing
        const q = `[out:json][timeout:50];(${Object.values(KINDS).map((k) => k.clause(bbox)).join("")});out tags geom;`;
        try {
          const j = await overpass(q);
          const out = { hiking: [], mtb: [], whitewater: [] };
          for (const el of j.elements || []) {
            if (!el.tags) continue;
            const parts = el.type === "way" ? [{ ref: el.id, geometry: el.geometry }]
              : el.type === "relation" ? (el.members || []).filter((mb) => mb.type === "way" && mb.geometry) : [];
            for (const part of parts) {
              if (!part.geometry || part.geometry.length < 2) continue;
              const coords = part.geometry.filter(Boolean).map((p) => [p.lon, p.lat]);
              for (const kind in KINDS) {
                if (el.type === "relation" && kind !== "whitewater") continue;
                const props = KINDS[kind].feature(el.tags);
                if (!props) continue;
                props.id = el.type === "way" ? el.id : `r${el.id}-${part.ref}`;
                out[kind].push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: coords } });
              }
            }
          }
          this.cache.set(key, out);
          if (this.cache.size > 60) this.cache.delete(this.cache.keys().next().value);
        } catch (e) {
          failed++;
          console.warn("trails", e.message || e);
        } finally {
          this.pending.delete(key);
        }
        this.render();
      }
      if (todo.length && failed === todo.length) this.onStatus("Wege-Server ausgelastet, später erneut");
    }
    render() {
      for (const kind in KINDS) {
        const src = this.map.getSource(kind);
        if (!src) continue;
        const features = [];
        if (this.enabled[kind]) {
          const seen = new Set();
          for (const t of this.cache.values()) {
            for (const f of t[kind]) { if (!seen.has(f.properties.id)) { seen.add(f.properties.id); features.push(f); } }
          }
        }
        src.setData({ type: "FeatureCollection", features });
      }
    }
    find(kind, id) {
      for (const t of this.cache.values()) {
        const f = (t[kind] || []).find((x) => String(x.properties.id) === String(id));
        if (f) return f;
      }
      return null;
    }
    stats() {
      const out = { tiles: this.cache.size };
      for (const kind in KINDS) { let n = 0; for (const t of this.cache.values()) n += t[kind].length; out[kind] = n; }
      return out;
    }
  }

  window.TopoTrails = { Manager };
})();
