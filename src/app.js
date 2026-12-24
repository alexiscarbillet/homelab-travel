import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createAttachmentStore, fileName, MAX_FILE_BYTES } from "./attachments.js";
import { createDatabase, defaultDatabasePath, KINDS, listPeople, PEOPLE, renamePerson } from "./database.js";
import { authzMetrics, identityFromRequest, recordDenied, userList } from "./identity.js";
import { nearest, searchPlaces } from "./places.js";
import { attachmentRow, createTrips, InputError, tripStatus } from "./trips.js";

const MAX_BODY_BYTES = 32768;
const MAX_NAME_LENGTH = 40;
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../public");
const STATIC_FILES = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/map.js", ["map.js", "text/javascript; charset=utf-8"]],
  ["/geo.js", ["geo.js", "text/javascript; charset=utf-8"]],
  ["/itinerary.js", ["itinerary.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/world.json", ["world.json", "application/json; charset=utf-8"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
  ["/icon-192.png", ["icon-192.png", "image/png"]],
  ["/icon-512.png", ["icon-512.png", "image/png"]],
  ["/icon-maskable.png", ["icon-maskable.png", "image/png"]],
  ["/apple-touch-icon.png", ["apple-touch-icon.png", "image/png"]],
  ["/manifest.webmanifest", ["manifest.webmanifest", "application/manifest+json; charset=utf-8"]]
]);

const NOT_LINKED = "Your certificate is not linked to one of the two travellers: you can only look.";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function logError(event, error, request) {
  console.error(JSON.stringify({
    level: "error",
    event,
    method: request.method,
    path: new URL(request.url, "http://localhost").pathname,
    message: error.message
  }));
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

// Static files are small and immutable per image: keep them in memory with a gzip copy and a
// content ETag, so browsers revalidate with a 304 instead of downloading them on every load.
// Outside production they are re-read on each request, so edits show up without a restart.
const staticCache = new Map();

function loadStatic(filename) {
  let entry = staticCache.get(filename);
  if (!entry || process.env.NODE_ENV !== "production") {
    const body = readFileSync(join(PUBLIC_DIR, filename));
    entry = {
      body,
      gzip: gzipSync(body),
      etag: `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`
    };
    staticCache.set(filename, entry);
  }
  return entry;
}

function sendStatic(response, pathname, request) {
  const file = STATIC_FILES.get(pathname);
  if (!file) {
    return false;
  }
  const [filename, contentType] = file;
  const { body, gzip, etag } = loadStatic(filename);
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "ETag": etag,
    "Vary": "Accept-Encoding"
  };
  if (request?.headers["if-none-match"] === etag) {
    response.writeHead(304, headers);
    response.end();
    return true;
  }
  const useGzip = /\bgzip\b/.test(request?.headers["accept-encoding"] ?? "");
  if (useGzip) {
    headers["Content-Encoding"] = "gzip";
  }
  headers["Content-Length"] = (useGzip ? gzip : body).length;
  response.writeHead(200, headers);
  response.end(useGzip ? gzip : body);
  return true;
}

function readJson(request) {
  return new Promise((resolveBody, rejectBody) => {
    const contentType = request.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      request.resume();
      rejectBody(new HttpError(415, "Content-Type must be application/json."));
      return;
    }

    const declaredLength = Number(request.headers["content-length"] ?? 0);
    if (declaredLength > MAX_BODY_BYTES) {
      request.resume();
      rejectBody(new HttpError(413, "Request body is too large."));
      return;
    }

    const chunks = [];
    let length = 0;
    let oversized = false;
    request.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_BODY_BYTES) {
        if (!oversized) {
          oversized = true;
          request.resume();
          rejectBody(new HttpError(413, "Request body is too large."));
        }
        return;
      }
      if (!oversized) {
        chunks.push(chunk);
      }
    });
    request.on("end", () => {
      if (oversized) {
        return;
      }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
        resolveBody(value);
      } catch {
        rejectBody(new HttpError(400, "Request body must contain a JSON object."));
      }
    });
    request.on("error", rejectBody);
  });
}

// The person is the name on their lab certificate (identity.js, homelab-docs app-identity.md).
// PEOPLE links certificates to the two travellers ("alice,bob": alice is user1, bob user2). Trips
// are shared: both of them change every trip, the admin included. Anybody else only looks.
function requireIdentity(request, env, action, pathname) {
  const identity = identityFromRequest(request, env);
  if (!identity) {
    recordDenied({ reason: "unauthenticated", action, path: pathname });
    throw new HttpError(401, "Open this page with your personal lab certificate.");
  }
  return identity;
}

function requireBrowserAction(request) {
  if (request.headers["x-travel-action"] !== "1") {
    throw new HttpError(403, "This action must be initiated from the Travel app.");
  }
}

function forbid(identity, action, pathname, message) {
  recordDenied({ reason: "forbidden", action, identity, path: pathname });
  throw new HttpError(403, message);
}

function nameInput(value) {
  const name = typeof value === "string" ? value.normalize("NFC").replace(/\s+/g, " ").trim() : "";
  if (name.length < 1 || name.length > MAX_NAME_LENGTH || /[\p{Cc}\p{Cf}<>]/u.test(name)) {
    throw new HttpError(400, `Choose a name of 1 to ${MAX_NAME_LENGTH} characters, without < or >.`);
  }
  return name;
}

function idParam(value, label) {
  if (value === null || value === "") return null;
  if (!/^\d{1,12}$/.test(value)) throw new HttpError(400, `Choose a valid ${label}.`);
  return Number(value);
}

function fileSizeOrZero(path) {
  try {
    return statSync(path).size;
  } catch (error) {
    if (error.code === "ENOENT") {
      return 0;
    }
    throw error;
  }
}

// "Today" where the household lives, so that a trip starts at midnight there, not in UTC.
export function localDate(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type).value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function prometheusMetrics({ database, dbPath, store, today }) {
  const queryStart = performance.now();
  database.prepare("SELECT 1").get();
  const queryDuration = (performance.now() - queryStart) / 1000;
  const count = (sql, ...values) => database.prepare(sql).get(...values).count;
  const size = (path) => dbPath === ":memory:" ? 0 : fileSizeOrZero(resolve(path));
  const statuses = { idea: 0, upcoming: 0, now: 0, past: 0 };
  for (const trip of database.prepare("SELECT start_date, end_date FROM trips").all()) statuses[tripStatus(trip, today)] += 1;
  const lines = [];
  const metric = (name, type, help, samples) => {
    lines.push(`# HELP homelab_travel_${name} ${help}`, `# TYPE homelab_travel_${name} ${type}`);
    for (const [labels, value] of Array.isArray(samples) ? samples : [["", samples]]) {
      lines.push(`homelab_travel_${name}${labels} ${value}`);
    }
  };
  metric("db_up", "gauge", "Whether the SQLite database can answer a query.", 1);
  metric("db_size_bytes", "gauge", "Size of the SQLite database file.", size(dbPath));
  metric("db_wal_size_bytes", "gauge", "Size of the SQLite write-ahead log.", size(`${dbPath}-wal`));
  metric("db_query_duration_seconds", "gauge", "Duration of a simple SQLite health query.", queryDuration);
  metric("trips", "gauge", "Trips by status: idea (no dates yet), upcoming, now or past.",
    Object.entries(statuses).map(([status, value]) => [`{status="${status}"}`, value]));
  metric("places", "gauge", "Places on the trips' routes.", count("SELECT COUNT(*) AS count FROM places"));
  metric("stays", "gauge", "Stays (accommodation) of all trips.", count("SELECT COUNT(*) AS count FROM stays"));
  metric("activities", "gauge", "Activities by whether they are on a day yet.", [
    ['{planned="yes"}', count("SELECT COUNT(*) AS count FROM activities WHERE day IS NOT NULL")],
    ['{planned="no"}', count("SELECT COUNT(*) AS count FROM activities WHERE day IS NULL")]
  ]);
  metric("attachments", "gauge", "Tickets and bookings attached.", count("SELECT COUNT(*) AS count FROM attachments"));
  metric("attachment_bytes", "gauge", "Disk space the attached files use.", store.totalBytes());
  metric("attachment_limit_bytes", "gauge", "The most the attached files may use together.", store.maxTotalBytes);
  return `${lines.join("\n")}\n${authzMetrics()}`;
}

function sendMetrics(response, body) {
  response.writeHead(200, {
    "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(body);
}

const TRIP = /^\/api\/trips\/(\d{1,12})$/;
const TRIP_PART = /^\/api\/trips\/(\d{1,12})\/(places|stays|activities|attachments|itinerary)$/;
const CHILD = /^\/api\/(places|stays|activities|attachments)\/(\d{1,12})$/;

export function createApp({
  dbPath = defaultDatabasePath(),
  env = process.env,
  clock = () => new Date(),
  attachmentsDirectory = env.ATTACHMENTS_DIR || join(dirname(resolve(dbPath)), "attachments"),
  maxAttachmentBytes = Number(env.MAX_ATTACHMENT_BYTES) || 1536 * 1024 * 1024
} = {}) {
  const usernames = [...userList(env.PEOPLE)];
  const timeZone = env.TIME_ZONE || "America/Toronto";
  const database = createDatabase(dbPath);
  const trips = createTrips(database);
  const store = createAttachmentStore({ directory: attachmentsDirectory, maxTotalBytes: maxAttachmentBytes });
  store.maxTotalBytes = maxAttachmentBytes;
  const separateMetrics = Boolean(env.METRICS_PORT);

  const personOf = (identity) => PEOPLE[usernames.indexOf(identity.user)] ?? null;
  const today = () => localDate(clock(), timeZone);
  const sendTrip = (response, id, status = 200) => sendJson(response, status, { trip: trips.full(id, today()) });

  function writer(request, identity, action, pathname) {
    requireBrowserAction(request);
    const me = personOf(identity);
    if (!me) forbid(identity, action, pathname, NOT_LINKED);
    return me;
  }

  async function upload(request, response, tripId, searchParams, me) {
    const target = trips.attachmentTarget(tripId, {
      stayId: idParam(searchParams.get("stay"), "stay"),
      activityId: idParam(searchParams.get("activity"), "activity")
    });
    if (database.prepare("SELECT COUNT(*) AS count FROM attachments WHERE trip_id = ?").get(tripId).count >= 200) {
      request.resume();
      throw new InputError("At most 200 files a trip.");
    }
    const received = await store.receive(request);
    const at = clock().toISOString();
    let id;
    try {
      id = trips.addAttachment(tripId, target, {
        name: fileName(request.headers["x-file-name"], received.type),
        type: received.type,
        size: received.size,
        sha256: received.sha256
      }, at, me);
      await store.keep(received.temp, id);
    } catch (error) {
      await store.discard(received.temp);
      if (id) database.prepare("DELETE FROM attachments WHERE id = ?").run(id);
      throw error;
    }
    console.log(JSON.stringify({ level: "info", event: "attachment_added", trip: tripId, attachment: id, bytes: received.size }));
    return sendTrip(response, tripId, 201);
  }

  async function sendFile(response, id, download) {
    const row = database.prepare("SELECT * FROM attachments WHERE id = ?").get(id);
    if (!row) throw new HttpError(404, "Not found.");
    let body;
    try {
      body = await store.read(id);
    } catch (error) {
      if (error.code === "ENOENT") throw new HttpError(404, "The file is missing.");
      throw error;
    }
    const encoded = encodeURIComponent(row.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    response.writeHead(200, {
      "Content-Type": row.type,
      "Content-Length": body.length,
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename="ticket${fileName("", row.type).slice(6)}"; filename*=UTF-8''${encoded}`,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      // A PDF or an image, nothing that runs: no script, no form, no frame of another site.
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
    });
    response.end(body);
  }

  async function handleApi(request, response, url, identity) {
    const { pathname, searchParams } = url;
    const route = `${request.method} ${pathname}`;
    const at = () => clock().toISOString();

    if (route === "GET /api/me") {
      return sendJson(response, 200, {
        user: { username: identity.user, role: identity.role, person: personOf(identity) },
        people: listPeople(database),
        kinds: KINDS,
        today: today(),
        limits: { fileBytes: MAX_FILE_BYTES, totalBytes: maxAttachmentBytes, usedBytes: store.totalBytes() }
      });
    }
    if (route === "GET /api/trips") {
      return sendJson(response, 200, { trips: trips.list(today()) });
    }
    if (route === "POST /api/trips") {
      const me = writer(request, identity, "trip.create", pathname);
      const id = trips.createTrip(await readJson(request), at(), me);
      return sendTrip(response, id, 201);
    }
    if (route === "GET /api/places/search") {
      const query = searchParams.get("q") ?? "";
      if (query.length > 300) throw new HttpError(400, "The search text is too long.");
      return sendJson(response, 200, { places: searchPlaces(query) });
    }
    if (route === "GET /api/places/near") {
      const lat = Number(searchParams.get("lat"));
      const lon = Number(searchParams.get("lon"));
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        throw new HttpError(400, "Choose a valid latitude and longitude.");
      }
      return sendJson(response, 200, { place: nearest(lat, lon) });
    }

    const person = pathname.match(/^\/api\/people\/(user[12])$/);
    if (person && request.method === "PUT") {
      requireBrowserAction(request);
      if (person[1] !== personOf(identity)) forbid(identity, "person.rename", pathname, "You can only change your own name.");
      renamePerson(database, person[1], nameInput((await readJson(request))?.name));
      return sendJson(response, 200, { people: listPeople(database) });
    }

    const trip = pathname.match(TRIP);
    if (trip) {
      const id = Number(trip[1]);
      if (request.method === "GET") return sendTrip(response, id);
      if (request.method === "PUT") {
        const me = writer(request, identity, "trip.write", pathname);
        trips.updateTrip(id, await readJson(request), at(), me);
        return sendTrip(response, id);
      }
      if (request.method === "DELETE") {
        writer(request, identity, "trip.delete", pathname);
        const files = trips.deleteTrip(id);
        await store.remove(files);
        console.log(JSON.stringify({ level: "info", event: "trip_deleted", trip: id, attachments: files.length }));
        return sendJson(response, 200, { deleted: id });
      }
    }

    const part = pathname.match(TRIP_PART);
    if (part && request.method === "POST") {
      const id = Number(part[1]);
      const me = writer(request, identity, `${part[2]}.write`, pathname);
      if (part[2] === "attachments") return upload(request, response, id, searchParams, me);
      const body = await readJson(request);
      if (part[2] === "itinerary") {
        const result = trips.importItinerary(id, body, at(), me);
        return sendJson(response, 201, { ...result, trip: trips.full(id, today()) });
      }
      if (part[2] === "places") trips.addPlace(id, body, at(), me);
      if (part[2] === "stays") trips.addStay(id, body, at(), me);
      if (part[2] === "activities") trips.addActivity(id, body, at(), me);
      return sendTrip(response, id, 201);
    }

    if (part?.[2] === "activities" && request.method === "DELETE") {
      const id = Number(part[1]);
      const me = writer(request, identity, "activities.write", pathname);
      const deleted = trips.removeActivities(id, (await readJson(request)).ids, at(), me);
      return sendJson(response, 200, { deleted, trip: trips.full(id, today()) });
    }

    const child = pathname.match(CHILD);
    if (child && ["PUT", "DELETE"].includes(request.method)) {
      const [, table, raw] = child;
      const id = Number(raw);
      const me = writer(request, identity, `${table}.write`, pathname);
      if (request.method === "DELETE") {
        const tripId = trips.remove(table, id, at(), me);
        if (table === "attachments") await store.remove([id]);
        return sendTrip(response, tripId);
      }
      const body = await readJson(request);
      let tripId;
      if (table === "places") tripId = trips.updatePlace(id, body, at(), me);
      if (table === "stays") tripId = trips.updateStay(id, body, at(), me);
      if (table === "activities") tripId = trips.updateActivity(id, body, at(), me);
      if (table === "attachments") {
        // Move a file to the trip, a stay or an activity.
        const row = trips.requireChild("attachments", id);
        const target = trips.attachmentTarget(row.trip_id, {
          stayId: body.stayId ?? null,
          activityId: body.activityId ?? null
        });
        database.prepare("UPDATE attachments SET stay_id = ?, activity_id = ? WHERE id = ?").run(target.stayId, target.activityId, id);
        tripId = row.trip_id;
      }
      return sendTrip(response, tripId);
    }
    return sendJson(response, 404, { error: "Not found." });
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const { pathname } = url;
      if (request.method === "GET" && pathname === "/healthz") {
        database.prepare("SELECT 1").get();
        return sendJson(response, 200, { status: "ok" });
      }
      if (request.method === "GET" && pathname === "/metrics") {
        if (separateMetrics) return sendJson(response, 404, { error: "Not found." });
        return sendMetrics(response, server.metrics());
      }
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        const action = pathname === "/api/me" ? "me.read" : "travel.api";
        const identity = requireIdentity(request, env, action, pathname);
        return await handleApi(request, response, url, identity);
      }
      const file = pathname.match(/^\/files\/(\d{1,12})$/);
      if (request.method === "GET" && file) {
        // Opened by the browser directly: it needs a certificate all the same.
        requireIdentity(request, env, "attachment.read", pathname);
        return await sendFile(response, Number(file[1]), url.searchParams.get("download") === "1");
      }
      if (request.method === "GET" && sendStatic(response, pathname, request)) return;
      return sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      if (!request.complete) request.resume();
      const status = Number.isInteger(error.status) ? error.status : 500;
      if (status >= 500 && status !== 507) logError("request_failed", error, request);
      if (response.headersSent) return response.destroy();
      sendJson(response, status, { error: status === 500 ? "Internal server error." : error.message });
    }
  });

  server.on("close", () => database.close());
  server.metrics = () => prometheusMetrics({ database, dbPath, store, today: today() });
  server.database = database;
  return server;
}

// /metrics alone, on METRICS_PORT: only vmagent and the host may reach it (homelab-app chart).
export function createMetricsServer(app) {
  return createServer((request, response) => {
    try {
      const { pathname } = new URL(request.url, "http://localhost");
      if (request.method === "GET" && pathname === "/metrics") return sendMetrics(response, app.metrics());
      return sendJson(response, 404, { error: "Not found." });
    } catch (error) {
      logError("metrics_failed", error, request);
      if (!response.headersSent) sendJson(response, 500, { error: "Internal server error." });
    }
  });
}
