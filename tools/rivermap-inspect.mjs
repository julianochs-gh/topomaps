// Prints the structure of the open Rivermap extracts (run in CI).
const urls = {
  odbl: "https://rivermap.org/public/ODBL/extract.json",
  ccbysa: "https://rivermap.org/public/CC-BY-SA-4.0/extract.json",
  paths: "https://api.rivermap.org/v3/sections/paths/export",
};
const UA = { "User-Agent": "TopoMaps/0.3 (+https://github.com/julianochs-gh/topomaps)" };
const short = (v, n = 1500) => JSON.stringify(v, null, 1).slice(0, n);
for (const [k, u] of Object.entries(urls)) {
  try {
    const r = await fetch(u, { headers: UA });
    const txt = await r.text();
    console.log(`\n==== ${k}: ${r.status} ${r.headers.get("content-type")} ${txt.length} bytes, cors=${r.headers.get("access-control-allow-origin")}`);
    let j; try { j = JSON.parse(txt); } catch { console.log("not JSON:", txt.slice(0, 600)); continue; }
    if (Array.isArray(j)) { console.log("array len", j.length); console.log(short(j[0])); console.log(short(j[1], 600)); continue; }
    console.log("keys:", Object.keys(j).map((x) => `${x}:${Array.isArray(j[x]) ? "array[" + j[x].length + "]" : typeof j[x]}`).join(", "));
    for (const key of Object.keys(j)) {
      const v = j[key];
      if (Array.isArray(v) && v.length) { console.log(`-- ${key}[0]:`, short(v[0])); }
      else if (v && typeof v === "object") { const ks = Object.keys(v); console.log(`-- ${key} object keys(${ks.length}):`, ks.slice(0, 5).join(","), short(v[ks[0]], 800)); }
      else console.log(`-- ${key}:`, String(v).slice(0, 300));
    }
  } catch (e) { console.log(k, "ERR", e.message); }
}
