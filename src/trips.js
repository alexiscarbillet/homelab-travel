// Trips and what they hold, with the checks on every value a person sends.
import { parseItinerary } from "../public/itinerary.js";
import { KINDS, TRAVELLERS } from "./database.js";

export const MAX_TRIP_DAYS = 120;
const MAX_LINKS = 5;

export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---- Values --------------------------------------------------------------------------------

function text(value, label, max, { required = false } = {}) {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string") throw new InputError(`${label}: text expected.`);
  const clean = value.normalize("NFC").replace(/\r\n?/g, "\n").replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" || c === "\t" ? c : "")).trim();
  if (required && !clean) throw new InputError(`${label}: required.`);
  if (clean.length > max) throw new InputError(`${label}: at most ${max} characters.`);
  return clean;
}

const line = (value, label, max, options) => text(value, label, max, options).replace(/\s+/g, " ");

export function dateValue(value, label) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new InputError(`${label}: a date as YYYY-MM-DD.`);
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new InputError(`${label}: not a real date.`);
  if (value < "2000-01-01" || value > "2100-12-31") throw new InputError(`${label}: between 2000 and 2100.`);
  return value;
}

function timeValue(value, label) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new InputError(`${label}: a time as HH:MM.`);
  return value;
}

export function linkValue(value, label = "Link") {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 1000) throw new InputError(`${label}: at most 1000 characters.`);
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new InputError(`${label}: not a web address.`);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new InputError(`${label}: an http or https address.`);
  return url.href;
}

function linksValue(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_LINKS) throw new InputError(`Links: at most ${MAX_LINKS}.`);
  return [...new Set(value.map((link) => linkValue(link)).filter(Boolean))];
}

function costValue(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = typeof value === "string" ? Number(value.replace(",", ".")) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number < 0 || number > 1e7) throw new InputError("Cost: a positive amount.");
  return Math.round(number * 100) / 100;
}

function coordinates(body, { required = false } = {}) {
  const { lat, lon } = body;
  if ((lat === undefined || lat === null) && (lon === undefined || lon === null)) {
    if (required) throw new InputError("Place: choose it on the map or in the search.");
    return { lat: null, lon: null };
  }
  if (typeof lat !== "number" || typeof lon !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new InputError("Place: latitude -90 to 90, longitude -180 to 180.");
  }
  return { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 };
}

const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

export function addDays(date, count) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + count * 86400000).toISOString().slice(0, 10);
}

function tripInput(body) {
  const startDate = dateValue(body.startDate, "First day");
  const endDate = dateValue(body.endDate, "Last day");
  if ((startDate === null) !== (endDate === null)) throw new InputError("Dates: give the first and the last day, or neither.");
  if (startDate && endDate < startDate) throw new InputError("Dates: the last day comes after the first one.");
  if (startDate && days(startDate, endDate) >= MAX_TRIP_DAYS) throw new InputError(`Dates: at most ${MAX_TRIP_DAYS} days.`);
  const travellers = body.travellers ?? "both";
  if (!TRAVELLERS.includes(travellers)) throw new InputError("Who travels: both, user1 or user2.");
  const currency = (body.currency ?? "CAD").toString().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new InputError("Currency: a three-letter code such as CAD or EUR.");
  return {
    title: line(body.title, "Title", 120, { required: true }),
    start_date: startDate,
    end_date: endDate,
    travellers,
    currency,
    notes: text(body.notes, "Notes", 4000)
  };
}

function placeInput(body) {
  const country = body.country ? String(body.country).toUpperCase() : null;
  if (country !== null && !/^[A-Z]{2}$/.test(country)) throw new InputError("Country: a two-letter code.");
  return {
    name: line(body.name, "Name", 120, { required: true }),
    country,
    ...coordinates(body, { required: true }),
    notes: text(body.notes, "Notes", 2000)
  };
}

function stayInput(body) {
  const checkIn = dateValue(body.checkIn, "Check-in");
  const checkOut = dateValue(body.checkOut, "Check-out");
  if (checkIn && checkOut && checkOut < checkIn) throw new InputError("Check-out comes after check-in.");
  return {
    name: line(body.name, "Name", 120, { required: true }),
    address: line(body.address, "Address", 300),
    check_in: checkIn,
    check_out: checkOut,
    ...coordinates(body),
    link: linkValue(body.link),
    booking: line(body.booking, "Booking reference", 120),
    cost: costValue(body.cost),
    notes: text(body.notes, "Notes", 2000)
  };
}

function activityInput(body) {
  const kind = body.kind ?? "activity";
  if (!KINDS.includes(kind)) throw new InputError(`Kind: one of ${KINDS.join(", ")}.`);
  const time = timeValue(body.time, "Time");
  const endTime = timeValue(body.endTime, "End");
  if (endTime && !time) throw new InputError("End: give the start time too.");
  if (typeof body.done !== "undefined" && typeof body.done !== "boolean") throw new InputError("Done: true or false.");
  return {
    day: dateValue(body.day, "Day"),
    time,
    end_time: endTime,
    kind,
    title: line(body.title, "Title", 160, { required: true }),
    place: line(body.place, "Where", 200),
    ...coordinates(body),
    links: JSON.stringify(linksValue(body.links)),
    cost: costValue(body.cost),
    done: body.done ? 1 : 0,
    notes: text(body.notes, "Notes", 2000)
  };
}

// ---- Rows as the page sees them -------------------------------------------------------------

const tripRow = (row) => ({
  id: row.id,
  title: row.title,
  startDate: row.start_date,
  endDate: row.end_date,
  travellers: row.travellers,
  currency: row.currency,
  notes: row.notes,
  updatedAt: row.updated_at,
  updatedBy: row.updated_by
});
const placeRow = (row) => ({ id: row.id, name: row.name, country: row.country, lat: row.lat, lon: row.lon, notes: row.notes, position: row.position });
const stayRow = (row) => ({
  id: row.id, name: row.name, address: row.address, checkIn: row.check_in, checkOut: row.check_out,
  lat: row.lat, lon: row.lon, link: row.link, booking: row.booking, cost: row.cost, notes: row.notes
});
const activityRow = (row) => ({
  id: row.id, day: row.day, time: row.time, endTime: row.end_time, kind: row.kind, title: row.title, place: row.place,
  lat: row.lat, lon: row.lon, links: JSON.parse(row.links), cost: row.cost, done: row.done === 1, notes: row.notes
});
export const attachmentRow = (row) => ({
  id: row.id, name: row.name, type: row.type, size: row.size, stayId: row.stay_id, activityId: row.activity_id,
  createdAt: row.created_at, createdBy: row.created_by
});

export function tripStatus(trip, today) {
  if (!trip.start_date) return "idea";
  if (trip.end_date < today) return "past";
  if (trip.start_date <= today) return "now";
  return "upcoming";
}

// ---- Store ---------------------------------------------------------------------------------

export function createTrips(database) {
  const get = (sql, ...values) => database.prepare(sql).get(...values);
  const all = (sql, ...values) => database.prepare(sql).all(...values);
  const run = (sql, ...values) => database.prepare(sql).run(...values);

  function transaction(work) {
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  const touch = (tripId, at, by) => run("UPDATE trips SET updated_at = ?, updated_by = ? WHERE id = ?", at, by, tripId);

  function requireTrip(id) {
    const trip = get("SELECT * FROM trips WHERE id = ?", id);
    if (!trip) throw new InputError("Trip not found.", 404);
    return trip;
  }

  // A child row (place, stay, activity, attachment) with its trip, or 404.
  function requireChild(table, id) {
    const row = get(`SELECT * FROM ${table} WHERE id = ?`, id);
    if (!row) throw new InputError("Not found.", 404);
    return row;
  }

  // An activity's day must fall within its trip; without trip dates it has none.
  function checkDay(trip, day) {
    if (day === null) return;
    if (!trip.start_date) throw new InputError("Day: give the trip its dates first.");
    if (day < trip.start_date || day > trip.end_date) throw new InputError("Day: within the trip's dates.");
  }

  function list(today) {
    const trips = all("SELECT * FROM trips ORDER BY start_date IS NULL, start_date, title");
    const placesOf = Map.groupBy(all("SELECT * FROM places ORDER BY trip_id, position, id"), (row) => row.trip_id);
    const counts = new Map(all(`
      SELECT t.id,
        (SELECT COUNT(*) FROM activities WHERE trip_id = t.id) AS activities,
        (SELECT COUNT(*) FROM stays WHERE trip_id = t.id) AS stays,
        (SELECT COUNT(*) FROM attachments WHERE trip_id = t.id) AS attachments
      FROM trips t`).map((row) => [row.id, row]));
    return trips.map((trip) => ({
      ...tripRow(trip),
      status: tripStatus(trip, today),
      places: (placesOf.get(trip.id) ?? []).map(placeRow),
      activities: counts.get(trip.id).activities,
      stays: counts.get(trip.id).stays,
      attachments: counts.get(trip.id).attachments
    }));
  }

  function full(id, today) {
    const trip = requireTrip(id);
    const activities = all("SELECT * FROM activities WHERE trip_id = ? ORDER BY day IS NULL, day, time IS NULL, time, position, id", id).map(activityRow);
    const stays = all("SELECT * FROM stays WHERE trip_id = ? ORDER BY check_in IS NULL, check_in, id", id).map(stayRow);
    const cost = [...activities, ...stays].reduce((sum, row) => sum + (row.cost ?? 0), 0);
    return {
      ...tripRow(trip),
      status: tripStatus(trip, today),
      cost: Math.round(cost * 100) / 100,
      places: all("SELECT * FROM places WHERE trip_id = ? ORDER BY position, id", id).map(placeRow),
      stays,
      activities,
      attachments: all("SELECT * FROM attachments WHERE trip_id = ? ORDER BY created_at, id", id).map(attachmentRow)
    };
  }

  function createTrip(body, at, by) {
    const values = tripInput(body);
    const { lastInsertRowid } = run(`
      INSERT INTO trips (title, start_date, end_date, travellers, currency, notes, created_at, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    values.title, values.start_date, values.end_date, values.travellers, values.currency, values.notes, at, at, by);
    return Number(lastInsertRowid);
  }

  // New dates move the planned days with the trip when only the start moved by the same amount
  // as the end; otherwise days outside the new dates go back to the ideas.
  function updateTrip(id, body, at, by) {
    const trip = requireTrip(id);
    const values = tripInput({
      title: trip.title, startDate: trip.start_date, endDate: trip.end_date, travellers: trip.travellers,
      currency: trip.currency, notes: trip.notes, ...body
    });
    transaction(() => {
      if (trip.start_date && values.start_date && trip.start_date !== values.start_date &&
          days(trip.start_date, trip.end_date) === days(values.start_date, values.end_date)) {
        const shift = days(trip.start_date, values.start_date);
        for (const { id: activityId, day } of all("SELECT id, day FROM activities WHERE trip_id = ? AND day IS NOT NULL", id)) {
          run("UPDATE activities SET day = ? WHERE id = ?", addDays(day, shift), activityId);
        }
      } else {
        run(`UPDATE activities SET day = NULL WHERE trip_id = ? AND day IS NOT NULL
             AND (? IS NULL OR day < ? OR day > ?)`, id, values.start_date, values.start_date, values.end_date);
      }
      run(`UPDATE trips SET title = ?, start_date = ?, end_date = ?, travellers = ?, currency = ?, notes = ?,
           updated_at = ?, updated_by = ? WHERE id = ?`,
      values.title, values.start_date, values.end_date, values.travellers, values.currency, values.notes, at, by, id);
    });
  }

  // The files of the trip's attachments, for the caller to delete once the rows are gone.
  function deleteTrip(id) {
    requireTrip(id);
    const files = all("SELECT id FROM attachments WHERE trip_id = ?", id).map((row) => row.id);
    run("DELETE FROM trips WHERE id = ?", id);
    return files;
  }

  function addPlace(tripId, body, at, by) {
    requireTrip(tripId);
    const values = placeInput(body);
    if (get("SELECT COUNT(*) AS count FROM places WHERE trip_id = ?", tripId).count >= 100) throw new InputError("At most 100 places a trip.");
    const position = get("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM places WHERE trip_id = ?", tripId).next;
    const { lastInsertRowid } = run(`INSERT INTO places (trip_id, position, name, country, lat, lon, notes, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, tripId, position, values.name, values.country, values.lat, values.lon, values.notes, at, by);
    touch(tripId, at, by);
    return Number(lastInsertRowid);
  }

  function updatePlace(id, body, at, by) {
    const place = requireChild("places", id);
    const values = placeInput({ name: place.name, country: place.country, lat: place.lat, lon: place.lon, notes: place.notes, ...body });
    transaction(() => {
      run("UPDATE places SET name = ?, country = ?, lat = ?, lon = ?, notes = ?, updated_at = ?, updated_by = ? WHERE id = ?",
        values.name, values.country, values.lat, values.lon, values.notes, at, by, id);
      // Move in the route: one step earlier or later.
      if (body.move === "up" || body.move === "down") {
        const other = get(`SELECT id, position FROM places WHERE trip_id = ? AND position ${body.move === "up" ? "<" : ">"} ?
          ORDER BY position ${body.move === "up" ? "DESC" : "ASC"} LIMIT 1`, place.trip_id, place.position);
        if (other) {
          run("UPDATE places SET position = ? WHERE id = ?", other.position, id);
          run("UPDATE places SET position = ? WHERE id = ?", place.position, other.id);
        }
      }
      touch(place.trip_id, at, by);
    });
    return place.trip_id;
  }

  function addStay(tripId, body, at, by) {
    requireTrip(tripId);
    const v = stayInput(body);
    const { lastInsertRowid } = run(`INSERT INTO stays (trip_id, name, address, check_in, check_out, lat, lon, link, booking, cost, notes, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    tripId, v.name, v.address, v.check_in, v.check_out, v.lat, v.lon, v.link, v.booking, v.cost, v.notes, at, by);
    touch(tripId, at, by);
    return Number(lastInsertRowid);
  }

  function updateStay(id, body, at, by) {
    const s = requireChild("stays", id);
    const v = stayInput({
      name: s.name, address: s.address, checkIn: s.check_in, checkOut: s.check_out, lat: s.lat, lon: s.lon,
      link: s.link, booking: s.booking, cost: s.cost, notes: s.notes, ...body
    });
    run(`UPDATE stays SET name = ?, address = ?, check_in = ?, check_out = ?, lat = ?, lon = ?, link = ?, booking = ?, cost = ?, notes = ?,
      updated_at = ?, updated_by = ? WHERE id = ?`,
    v.name, v.address, v.check_in, v.check_out, v.lat, v.lon, v.link, v.booking, v.cost, v.notes, at, by, id);
    touch(s.trip_id, at, by);
    return s.trip_id;
  }

  function addActivity(tripId, body, at, by) {
    const trip = requireTrip(tripId);
    const v = activityInput(body);
    checkDay(trip, v.day);
    if (get("SELECT COUNT(*) AS count FROM activities WHERE trip_id = ?", tripId).count >= 1000) throw new InputError("At most 1000 activities a trip.");
    const { lastInsertRowid } = run(`INSERT INTO activities (trip_id, day, time, end_time, kind, title, place, lat, lon, links, cost, done, notes, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    tripId, v.day, v.time, v.end_time, v.kind, v.title, v.place, v.lat, v.lon, v.links, v.cost, v.done, v.notes, at, by);
    touch(tripId, at, by);
    return Number(lastInsertRowid);
  }

  // Every activity of a pasted Markdown table, or none when a row is wrong. What is already on
  // that day under the same title is left alone, so a table can be pasted again after a change.
  function importItinerary(tripId, body, at, by) {
    const trip = requireTrip(tripId);
    if (typeof body.markdown !== "string") throw new InputError("Table: text expected.");
    let rows;
    try {
      rows = parseItinerary(body.markdown);
    } catch (error) {
      throw new InputError(error.message);
    }
    const key = (day, title) => JSON.stringify([day, title]);
    const existing = new Set(all("SELECT day, title FROM activities WHERE trip_id = ?", tripId).map(({ day, title }) => key(day, title)));
    let added = 0;
    transaction(() => {
      for (const { row, dayNumber, ...activity } of rows) {
        try {
          if (dayNumber && !trip.start_date) throw new InputError("Day: give the trip its dates first.");
          const day = dayNumber ? addDays(trip.start_date, dayNumber - 1) : activity.day ?? null;
          const values = { ...activity, day };
          if (existing.has(key(day, activityInput(values).title))) continue;
          addActivity(tripId, values, at, by);
          added += 1;
        } catch (error) {
          if (error instanceof InputError) throw new InputError(`Row ${row}: ${error.message}`, error.status);
          throw error;
        }
      }
    });
    return { added, skipped: rows.length - added };
  }

  function updateActivity(id, body, at, by) {
    const a = requireChild("activities", id);
    const v = activityInput({
      day: a.day, time: a.time, endTime: a.end_time, kind: a.kind, title: a.title, place: a.place, lat: a.lat, lon: a.lon,
      links: JSON.parse(a.links), cost: a.cost, done: a.done === 1, notes: a.notes, ...body
    });
    checkDay(requireTrip(a.trip_id), v.day);
    run(`UPDATE activities SET day = ?, time = ?, end_time = ?, kind = ?, title = ?, place = ?, lat = ?, lon = ?, links = ?, cost = ?, done = ?, notes = ?,
      updated_at = ?, updated_by = ? WHERE id = ?`,
    v.day, v.time, v.end_time, v.kind, v.title, v.place, v.lat, v.lon, v.links, v.cost, v.done, v.notes, at, by, id);
    touch(a.trip_id, at, by);
    return a.trip_id;
  }

  // Places, stays, activities: the row goes; an attachment of a stay or activity stays with the trip.
  function remove(table, id, at, by) {
    const row = requireChild(table, id);
    run(`DELETE FROM ${table} WHERE id = ?`, id);
    touch(row.trip_id, at, by);
    return row.trip_id;
  }

  // Several activities of a trip at once. One already gone (the other traveller) is no error.
  function removeActivities(tripId, ids, at, by) {
    requireTrip(tripId);
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 1000 || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw new InputError("Choose the activities to delete.");
    }
    return transaction(() => {
      let deleted = 0;
      for (const id of ids) deleted += Number(run("DELETE FROM activities WHERE id = ? AND trip_id = ?", id, tripId).changes);
      if (deleted) touch(tripId, at, by);
      return deleted;
    });
  }

  // Where an attachment goes: the trip, or one of its stays or activities.
  function attachmentTarget(tripId, { stayId = null, activityId = null }) {
    requireTrip(tripId);
    if (stayId !== null && activityId !== null) throw new InputError("Attach the file to a stay or to an activity, not both.");
    if (stayId !== null && get("SELECT trip_id FROM stays WHERE id = ?", stayId)?.trip_id !== tripId) throw new InputError("Stay not found in this trip.", 404);
    if (activityId !== null && get("SELECT trip_id FROM activities WHERE id = ?", activityId)?.trip_id !== tripId) throw new InputError("Activity not found in this trip.", 404);
    return { stayId, activityId };
  }

  function addAttachment(tripId, target, file, at, by) {
    const { lastInsertRowid } = run(`INSERT INTO attachments (trip_id, stay_id, activity_id, name, type, size, sha256, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    tripId, target.stayId, target.activityId, file.name, file.type, file.size, file.sha256, at, by);
    touch(tripId, at, by);
    return Number(lastInsertRowid);
  }

  return {
    list, full, createTrip, updateTrip, deleteTrip, requireTrip, requireChild,
    addPlace, updatePlace, addStay, updateStay, addActivity, importItinerary, updateActivity, remove, removeActivities,
    attachmentTarget, addAttachment, transaction
  };
}
