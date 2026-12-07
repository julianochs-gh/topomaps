// Backcountry ascent: walk the mapped trail network as far as it goes (foot routing),
// then find an off-trail line to the summit over the elevation model that avoids steep slopes.
// The off-trail part is a suggestion from coarse terrain data, not a verified route.
(function () {
  "use strict";

  const DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  const Z = 13, T = 256;
  const MAX_SLOPE = 32;      // cells steeper than this are avoided completely
  const MAX_TILES = 16;      // search window limit (~4x4 tiles, a few km)

  const lon2px = (lon) => ((lon + 180) / 360) * T * 2 ** Z;
  const lat2px = (lat) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * T * 2 ** Z;
  };
  const px2lon = (x) => (x / (T * 2 ** Z)) * 360 - 180;
  const px2lat = (y) => {
    const n = Math.PI - (2 * Math.PI * y) / (T * 2 ** Z);
    return (180 / Math.PI) * Math.atan(Math.sinh(n));
  };

  async function tile(x, y) {
    const url = DEM_URL.replace("{z}", Z).replace("{x}", x).replace("{y}", y);
    const r = await fetch(url);
    if (!r.ok) throw new Error("Höhendaten fehlen");
    const bmp = await createImageBitmap(await r.blob());
    const cv = new OffscreenCanvas(T, T);
    const g = cv.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    return g.getImageData(0, 0, T, T).data;
  }

  // Minimal binary heap keyed by f-score
  class Heap {
    constructor() { this.k = []; this.v = []; }
    push(key, val) {
      const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
      while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
      k[i] = key; v[i] = val;
    }
    pop() {
      const k = this.k, v = this.v, top = v[0], lk = k.pop(), lv = v.pop();
      if (k.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1; if (c >= k.length) break;
          if (c + 1 < k.length && k[c + 1] < k[c]) c++;
          if (k[c] >= lk) break;
          k[i] = k[c]; v[i] = v[c]; i = c;
        }
        k[i] = lk; v[i] = lv;
      }
      return top;
    }
    get size() { return this.k.length; }
  }

  /** Off-trail path from start to goal ([lon,lat]); returns {coords, slopes, ascent, maxSlope, length}. */
  async function offTrail(start, goal) {
    const sx = lon2px(start[0]), sy = lat2px(start[1]), gx = lon2px(goal[0]), gy = lat2px(goal[1]);
    const pad = Math.max(40, 0.35 * Math.hypot(gx - sx, gy - sy));
    const tx0 = Math.floor((Math.min(sx, gx) - pad) / T), tx1 = Math.floor((Math.max(sx, gx) + pad) / T);
    const ty0 = Math.floor((Math.min(sy, gy) - pad) / T), ty1 = Math.floor((Math.max(sy, gy) + pad) / T);
    const nx = tx1 - tx0 + 1, ny = ty1 - ty0 + 1;
    if (nx * ny > MAX_TILES) throw new Error("Gipfel zu weit vom nächsten Weg entfernt");
    const W = nx * T, H = ny * T;
    const ele = new Float32Array(W * H);
    const jobs = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      jobs.push(tile(tx0 + i, ty0 + j).then((d) => {
        for (let yy = 0; yy < T; yy++) for (let xx = 0; xx < T; xx++) {
          const q = (yy * T + xx) * 4;
          ele[(j * T + yy) * W + i * T + xx] = d[q] * 256 + d[q + 1] + d[q + 2] / 256 - 32768;
        }
      }));
    }
    await Promise.all(jobs);

    const lat = (start[1] + goal[1]) / 2;
    const mpp = (40075016.686 * Math.cos((lat * Math.PI) / 180)) / (T * 2 ** Z);
    const at = (x, y) => ele[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))];
    const slope = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const dzdx = ((at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1))) / (8 * mpp);
      const dzdy = ((at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1))) / (8 * mpp);
      slope[y * W + x] = (Math.atan(Math.hypot(dzdx, dzdy)) * 180) / Math.PI;
    }

    const ox = tx0 * T, oy = ty0 * T;
    const s0 = [Math.round(sx - ox), Math.round(sy - oy)], g0 = [Math.round(gx - ox), Math.round(gy - oy)];
    const idx = (x, y) => y * W + x;
    const start_i = idx(s0[0], s0[1]), goal_i = idx(g0[0], g0[1]);
    const gScore = new Float32Array(W * H).fill(Infinity);
    const came = new Int32Array(W * H).fill(-1);
    const closed = new Uint8Array(W * H);
    const heap = new Heap();
    gScore[start_i] = 0;
    heap.push(0, start_i);
    const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
    const hdist = (i) => Math.hypot((i % W) - g0[0], ((i / W) | 0) - g0[1]) * mpp;
    let found = false, it = 0;
    while (heap.size) {
      const cur = heap.pop();
      if (closed[cur]) continue;
      if (cur === goal_i) { found = true; break; }
      closed[cur] = 1;
      if (++it > 1.5e6) break;
      const cx = cur % W, cy = (cur / W) | 0;
      for (const [dx, dy, len] of DIRS) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const ni = idx(x, y);
        if (closed[ni]) continue;
        const sl = slope[ni];
        // near the summit allow a little more; elsewhere steep cells are blocked
        const nearGoal = Math.hypot(x - g0[0], y - g0[1]) < 3;
        if (sl > MAX_SLOPE && !nearGoal) continue;
        const k = sl / 18;
        const cost = len * mpp * (1 + k * k * k);
        const ng = gScore[cur] + cost;
        if (ng < gScore[ni]) {
          gScore[ni] = ng; came[ni] = cur;
          heap.push(ng + hdist(ni), ni);
        }
      }
    }
    if (!found) throw new Error(`Kein Aufstieg unter ${MAX_SLOPE}° gefunden`);

    const cells = [];
    for (let c = goal_i; c !== -1; c = came[c]) cells.push(c);
    cells.reverse();
    const coords = [], slopes = [];
    let ascent = 0, maxSlope = 0, length = 0, prevE = null, prev = null;
    cells.forEach((c, n) => {
      const x = c % W, y = (c / W) | 0;
      const e = ele[c];
      if (prevE != null && e > prevE) ascent += e - prevE;
      prevE = e;
      maxSlope = Math.max(maxSlope, slope[c]);
      if (n % 2 === 0 || n === cells.length - 1) {
        const p = [px2lon(ox + x + 0.5), px2lat(oy + y + 0.5)];
        if (prev) length += TopoNav.haversine(prev, p);
        coords.push(p); slopes.push(slope[c]); prev = p;
      }
    });
    coords[0] = start; coords[coords.length - 1] = goal;
    return { coords, slopes, ascent: Math.round(ascent), maxSlope: Math.round(maxSlope), length };
  }

  // Line segments coloured by slope class (same classes as the snowboard layer)
  function geojson(res) {
    const feats = [];
    for (let i = 0; i < res.coords.length - 1; i++) {
      const s = res.slopes[i];
      feats.push({ type: "Feature", properties: { cls: s < 10 ? 0 : s < 20 ? 1 : s < 30 ? 2 : 3 },
        geometry: { type: "LineString", coordinates: [res.coords[i], res.coords[i + 1]] } });
    }
    return { type: "FeatureCollection", features: feats };
  }

  /** Full ascent: foot route over trails, then off-trail to the summit. */
  async function plan(from, summit) {
    const trail = await TopoNav.route([from, summit], "foot");
    const reach = trail.waypoints && trail.waypoints[1] ? trail.waypoints[1] : trail.coords[trail.coords.length - 1];
    const gap = TopoNav.haversine(reach, summit);
    let off = null;
    if (gap > 40) off = await offTrail(reach, summit);
    return { trail, off, gap };
  }

  window.TopoBackcountry = { plan, offTrail, geojson };
})();
