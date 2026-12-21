// Builds the two data files the app ships with, so that it calls no map or place service:
//   public/world.json   country outlines in Web Mercator, as SVG paths (Natural Earth, public domain)
//   src/data/cities.tsv cities of 15,000 people or more, with coordinates (GeoNames, CC BY 4.0)
//
// node scripts/build-data.mjs <countries.topojson> <geonames directory>
//   countries.topojson: homelab-map public/data/countries.topojson (Natural Earth 10m, simplified)
//   geonames directory: cities15000.txt, countryInfo.txt, admin1CodesASCII.txt from
//   https://download.geonames.org/export/dump/
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { project } from "../public/geo.js";

const [countriesPath, geonamesDir] = process.argv.slice(2);
if (!countriesPath || !geonamesDir) {
  console.error("usage: node scripts/build-data.mjs <countries.topojson> <geonames directory>");
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const lines = (file) => readFileSync(join(geonamesDir, file), "utf8").split("\n").filter((line) => line && !line.startsWith("#"));
// Natural Earth names countries by ISO 3166 alpha-3, GeoNames by alpha-2: the map uses alpha-2.
const iso2 = new Map(lines("countryInfo.txt").map((line) => {
  const columns = line.split("\t");
  return [columns[1], columns[0]];
}));
// Natural Earth has no alpha-3 code for a few (France and Norway: -99): those go by name.
const iso2ByName = new Map(lines("countryInfo.txt").map((line) => {
  const columns = line.split("\t");
  return [columns[4], columns[0]];
}));

// ---- World outline -------------------------------------------------------------------------
const topology = JSON.parse(readFileSync(countriesPath, "utf8"));
const arcs = topology.arcs.map((arc) => {
  if (!topology.transform) return arc;
  const { scale, translate } = topology.transform;
  let x = 0;
  let y = 0;
  return arc.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]);
});
const ring = (indexes) => indexes.flatMap((index, n) => {
  const points = index < 0 ? [...arcs[~index]].reverse() : arcs[index];
  return n === 0 ? points : points.slice(1);
});
const round = (value) => Math.round(value * 10) / 10;

function path(rings) {
  let d = "";
  for (const indexes of rings) {
    let previous = null;
    let part = "";
    let count = 0;
    for (const [lon, lat] of ring(indexes)) {
      const [x, y] = project(lat, lon).map(round);
      if (previous && previous[0] === x && previous[1] === y) continue;
      part += `${count === 0 ? "M" : "L"}${x},${y}`;
      previous = [x, y];
      count += 1;
    }
    if (count >= 3) d += `${part}Z`;
  }
  return d;
}

const countries = [];
for (const geometry of Object.values(topology.objects)[0].geometries) {
  const { code, name } = geometry.properties;
  if (code === "ATA") continue; // Antarctica fills the bottom of a Mercator map.
  const polygons = geometry.type === "Polygon" ? [geometry.arcs] : geometry.type === "MultiPolygon" ? geometry.arcs : [];
  const d = polygons.map(path).join("");
  if (d) countries.push({ code: iso2.get(code) ?? iso2ByName.get(name) ?? null, name, d });
}
countries.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(join(root, "public/world.json"), `${JSON.stringify({
  source: "Natural Earth (public domain), through homelab-map",
  size: 1000,
  countries
})}\n`);

// ---- Cities --------------------------------------------------------------------------------
const countryNames = new Map(lines("countryInfo.txt").map((line) => {
  const columns = line.split("\t");
  return [columns[0], columns[4]];
}));
const admin1 = new Map(lines("admin1CodesASCII.txt").map((line) => {
  const [code, name] = line.split("\t");
  return [code, name];
}));
const clean = (value) => value.replace(/[\t\r\n]/g, " ").trim();
const LATIN = /^[\p{Script=Latin}\s'’.\-]+$/u;

const rows = [];
for (const line of lines("cities15000.txt")) {
  const c = line.split("\t");
  const [name, ascii, alternates, lat, lon, country, admin, population] = [c[1], c[2], c[3], c[4], c[5], c[8], c[10], Number(c[14])];
  if (!countryNames.has(country)) continue;
  // Other names in Latin script for the bigger cities, so "Londres" or "Venise" finds them too.
  const others = population >= 200000
    ? [...new Set(alternates.split(",").map(clean).filter((alt) => alt.length >= 3 && alt.length <= 30 && LATIN.test(alt) && alt !== name && alt !== ascii))]
    : [];
  rows.push([clean(name), clean(ascii), country, clean(admin1.get(`${country}.${admin}`) ?? ""),
    Number(lat).toFixed(4), Number(lon).toFixed(4), population, others.join("|")]);
}
rows.sort((a, b) => b[6] - a[6]);
const countryRows = [...countryNames].map(([code, name]) => `${code}\t${clean(name)}`).sort();
writeFileSync(join(root, "src/data/countries.tsv"),
  `# GeoNames countryInfo.txt (CC BY 4.0): code, name\n${countryRows.join("\n")}\n`);
writeFileSync(join(root, "src/data/cities.tsv"),
  "# GeoNames cities15000 (CC BY 4.0, https://www.geonames.org): name, ascii name, country, region, latitude, longitude, population, other names\n" +
  `${rows.map((row) => row.join("\t")).join("\n")}\n`);

console.log(`${countries.length} countries, ${rows.length} cities`);
