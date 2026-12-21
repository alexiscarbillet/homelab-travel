// Place search without any outside service: the cities of GeoNames (src/data/cities.tsv, built by
// scripts/build-data.mjs), the countries, and coordinates typed or pasted from a map link.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { distanceKm } from "../public/geo.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "data");

// Lower case, without accents or punctuation: "Montréal" and "montreal" are the same.
export function fold(text) {
  return String(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const rows = (file) => readFileSync(join(DATA, file), "utf8").split("\n").filter((line) => line && !line.startsWith("#"));

export function loadPlaces() {
  const countries = new Map(rows("countries.tsv").map((line) => line.split("\t")));
  const cities = rows("cities.tsv").map((line) => {
    const [name, ascii, country, region, lat, lon, population, others] = line.split("\t");
    const keys = [...new Set([name, ascii, ...(others ? others.split("|") : [])].map(fold))];
    return { name, country, region, lat: Number(lat), lon: Number(lon), population: Number(population), keys };
  });
  // A country is found at its biggest city: the capital, most of the time.
  const biggest = new Map();
  for (const city of cities) if (!biggest.has(city.country)) biggest.set(city.country, city);
  const countryPlaces = [...countries].filter(([code]) => biggest.has(code)).map(([code, name]) => ({
    name, country: code, region: "", lat: biggest.get(code).lat, lon: biggest.get(code).lon,
    population: Infinity, keys: [fold(name)], isCountry: true
  }));
  return { countries, cities, countryPlaces };
}

let loaded = null;
const places = () => (loaded ??= loadPlaces());

function shown(place) {
  const { countries } = places();
  return {
    name: place.name,
    region: place.region || null,
    country: place.country,
    countryName: countries.get(place.country) ?? place.country,
    lat: place.lat,
    lon: place.lon,
    kind: place.isCountry ? "country" : "city"
  };
}

// Coordinates: "48.8584, 2.2945", or a map link with them (Google Maps @lat,lon or !3d..!4d..,
// OpenStreetMap mlat=..&mlon=.. or #map=zoom/lat/lon).
export function coordinatesFrom(text) {
  const value = String(text).trim();
  const patterns = [
    /^(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)$/,
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /[?&]mlat=(-?\d{1,2}\.\d+)&mlon=(-?\d{1,3}\.\d+)/,
    /#map=\d{1,2}\/(-?\d{1,2}\.\d+)\/(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll)=(-?\d{1,2}\.\d+)(?:,|%2C)(-?\d{1,3}\.\d+)/i
  ];
  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (!match) continue;
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  }
  return null;
}

// The city a point is in or near: of the cities within 15 km of the closest one, the biggest,
// so that a pin downtown says "Montréal", not the name of its borough.
export function nearest(lat, lon) {
  const close = [];
  let closestKm = Infinity;
  for (const city of places().cities) {
    if (Math.abs(city.lat - lat) > 3) continue;
    const km = distanceKm({ lat, lon }, city);
    if (km > closestKm + 15) continue;
    closestKm = Math.min(closestKm, km);
    close.push([km, city]);
  }
  const candidates = close.filter(([km]) => km <= closestKm + 15);
  if (candidates.length === 0) return null;
  const [km, best] = candidates.reduce((a, b) => (b[1].population > a[1].population ? b : a));
  return { ...shown(best), km: Math.round(km) };
}

// Best first: the whole name, then the start of a name, then the start of a word; bigger
// places first within each. Countries come before their cities of the same name.
export function searchPlaces(query, limit = 10) {
  const coordinates = coordinatesFrom(query);
  if (coordinates) {
    const near = nearest(coordinates.lat, coordinates.lon);
    return [{
      name: near && near.km <= 25 ? `Near ${near.name}` : "Pinned place",
      region: near?.region ?? null,
      country: near && near.km <= 200 ? near.country : null,
      countryName: near && near.km <= 200 ? near.countryName : null,
      ...coordinates,
      kind: "coordinates"
    }];
  }
  const wanted = fold(query);
  if (wanted.length < 2) return [];
  const scored = [];
  for (const place of [...places().countryPlaces, ...places().cities]) {
    let score = 0;
    for (const key of place.keys) {
      if (key === wanted) score = Math.max(score, 3);
      else if (key.startsWith(wanted)) score = Math.max(score, 2);
      else if (key.includes(` ${wanted}`)) score = Math.max(score, 1);
    }
    if (score) scored.push([score, place]);
  }
  scored.sort((a, b) => b[0] - a[0] || b[1].population - a[1].population);
  return scored.slice(0, limit).map(([, place]) => shown(place));
}

export function countryName(code) {
  return places().countries.get(code) ?? null;
}
