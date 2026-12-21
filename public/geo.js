// Web Mercator on a square of SIZE units: the map's own projection, shared by the page, the
// server and scripts/build-data.mjs. Latitudes are kept within ±85°, where the square ends.
export const SIZE = 1000;
const LIMIT = 85.0511;

export function project(lat, lon) {
  const φ = (Math.max(-LIMIT, Math.min(LIMIT, lat)) * Math.PI) / 180;
  return [((lon + 180) / 360) * SIZE, ((1 - Math.log(Math.tan(Math.PI / 4 + φ / 2)) / Math.PI) / 2) * SIZE];
}

export function unproject(x, y) {
  const lon = (x / SIZE) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / SIZE))) * 180) / Math.PI;
  return [lat, lon];
}

// Distance in kilometres along the Earth's surface.
export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
