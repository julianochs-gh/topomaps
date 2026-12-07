const UA = { "User-Agent": "TopoMaps/0.3 (+https://github.com/julianochs-gh/topomaps)" };
const j = await (await fetch("https://rivermap.org/public/ODBL/extract.json", { headers: UA })).json();
const secs = j.data.sections;
const arr = Array.isArray(secs) ? secs : Object.values(secs);
console.log("ODBL sections:", arr.length, Array.isArray(secs) ? "array" : "object");
console.log("description keys:", Object.keys(j.data.description).join(","));
console.log("attribution:", j.data.description.attribution);
console.log("license:", JSON.stringify(j.data.description.license || j.data.description.licenses || "").slice(0, 300));
console.log(JSON.stringify(arr[0], null, 1).slice(0, 2500));
console.log("---- second ----");
console.log(JSON.stringify(arr[5]).slice(0, 1200));
const p = await (await fetch("https://api.rivermap.org/v3/sections/paths/export", { headers: UA })).json();
const ids = new Set(p.sections.map((s) => s.sectionUuid));
const idKey = ["id", "uuid", "sectionUuid", "sectionId"].find((k) => arr[0][k]);
console.log("id key:", idKey, "matched paths:", arr.filter((s) => ids.has(s[idKey])).length);
const grades = {}; for (const s of arr) { const g = String(s.grade ?? s.difficulty ?? "?"); grades[g] = (grades[g] || 0) + 1; }
console.log("grades:", JSON.stringify(grades).slice(0, 600));
const cc = {}; for (const s of arr) { const c = s.countryCode || s.country || "?"; cc[c] = (cc[c] || 0) + 1; }
console.log("countries:", JSON.stringify(cc).slice(0, 600));
