import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { localDate } from "../src/app.js";
import { parseItinerary } from "../public/itinerary.js";
import { coordinatesFrom, fold, searchPlaces } from "../src/places.js";
import { PDF, PNG, startApp } from "./helpers.js";

const ROME = { name: "Rome", country: "IT", lat: 41.8919, lon: 12.5113 };

async function newTrip(user, body = {}) {
  const response = await user("/api/trips", { method: "POST", body: { title: "Italy", startDate: "2027-05-01", endDate: "2027-05-07", ...body } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.trip;
}

test("who may look and who may change", async (t) => {
  const { alice, bob, eve, nobody } = await startApp(t);
  assert.equal((await nobody("/api/trips")).status, 401);
  const me = await bob("/api/me");
  assert.deepEqual(me.body.user, { username: "bob", role: "member", person: "user2" });
  assert.equal(me.body.today, "2026-12-21");

  const trip = await newTrip(alice);
  assert.equal(trip.updatedBy, "user1");
  // Shared: the other traveller changes it too.
  const changed = await bob(`/api/trips/${trip.id}`, { method: "PUT", body: { title: "Italy in May" } });
  assert.equal(changed.body.trip.title, "Italy in May");
  assert.equal(changed.body.trip.updatedBy, "user2");
  assert.equal(changed.body.trip.startDate, "2027-05-01", "fields not sent are kept");
  // Anybody else only looks.
  assert.equal((await eve(`/api/trips/${trip.id}`)).status, 200);
  assert.equal((await eve("/api/trips", { method: "POST", body: { title: "Mine" } })).status, 403);
  assert.equal((await eve(`/api/trips/${trip.id}`, { method: "DELETE" })).status, 403);
  // Writes come from the page.
  assert.equal((await alice("/api/trips", { method: "POST", body: { title: "X" }, action: false })).status, 403);
  // Names: each their own.
  assert.equal((await alice("/api/people/user2", { method: "PUT", body: { name: "Bobby" } })).status, 403);
  assert.deepEqual((await bob("/api/people/user2", { method: "PUT", body: { name: "Bobby" } })).body.people[1], { id: "user2", name: "Bobby" });
});

test("a trip: places, stays, days and ideas", async (t) => {
  const { alice, bob } = await startApp(t);
  const idea = await newTrip(alice, { title: "Japan one day", startDate: null, endDate: null });
  assert.equal(idea.status, "idea");
  const trip = await newTrip(alice);
  assert.equal(trip.status, "upcoming");

  let response = await alice(`/api/trips/${trip.id}/places`, { method: "POST", body: ROME });
  assert.equal(response.status, 201);
  response = await bob(`/api/trips/${trip.id}/places`, { method: "POST", body: { name: "Florence", country: "IT", lat: 43.7696, lon: 11.2558 } });
  const [rome, florence] = response.body.trip.places;
  assert.deepEqual(response.body.trip.places.map(({ name }) => name), ["Rome", "Florence"]);
  response = await alice(`/api/places/${florence.id}`, { method: "PUT", body: { move: "up" } });
  assert.deepEqual(response.body.trip.places.map(({ name }) => name), ["Florence", "Rome"]);
  assert.equal((await alice(`/api/trips/${trip.id}/places`, { method: "POST", body: { name: "Nowhere" } })).status, 400);

  response = await alice(`/api/trips/${trip.id}/stays`, { method: "POST", body: {
    name: "Hotel Roma", address: "Via Roma 1", checkIn: "2027-05-01", checkOut: "2027-05-04",
    lat: rome.lat, lon: rome.lon, link: "https://hotel.example/booking", booking: "AB12", cost: "450,50"
  } });
  assert.equal(response.status, 201);
  assert.equal(response.body.trip.stays[0].cost, 450.5);
  assert.equal((await alice(`/api/trips/${trip.id}/stays`, { method: "POST", body: { name: "Bad", checkIn: "2027-05-04", checkOut: "2027-05-01" } })).status, 400);
  assert.equal((await alice(`/api/trips/${trip.id}/stays`, { method: "POST", body: { name: "Bad", link: "javascript:alert(1)" } })).status, 400);

  response = await alice(`/api/trips/${trip.id}/activities`, { method: "POST", body: {
    day: "2027-05-02", time: "09:30", kind: "visit", title: "Colosseum", place: "Piazza del Colosseo",
    links: ["https://colosseo.example/tickets"], cost: 24
  } });
  assert.equal(response.status, 201);
  await alice(`/api/trips/${trip.id}/activities`, { method: "POST", body: { day: "2027-05-02", time: "08:00", kind: "food", title: "Breakfast" } });
  await alice(`/api/trips/${trip.id}/activities`, { method: "POST", body: { title: "Gelato somewhere" } });
  response = await alice(`/api/trips/${trip.id}`);
  assert.deepEqual(response.body.trip.activities.map(({ title }) => title), ["Breakfast", "Colosseum", "Gelato somewhere"]);
  assert.equal(response.body.trip.cost, 474.5);
  // Days stay within the trip; an idea trip has no days yet.
  assert.equal((await alice(`/api/trips/${trip.id}/activities`, { method: "POST", body: { day: "2027-06-01", title: "Late" } })).status, 400);
  assert.equal((await alice(`/api/trips/${idea.id}/activities`, { method: "POST", body: { day: "2027-05-02", title: "x" } })).status, 400);
  assert.equal((await alice(`/api/trips/${trip.id}/activities`, { method: "POST", body: { title: "x", time: "25:00" } })).status, 400);
  assert.equal((await alice(`/api/trips/${trip.id}/activities`, { method: "POST", body: { title: "x", links: ["ftp://a.b"] } })).status, 400);

  const colosseum = response.body.trip.activities[1];
  response = await bob(`/api/activities/${colosseum.id}`, { method: "PUT", body: { done: true } });
  assert.equal(response.body.trip.activities.find(({ id }) => id === colosseum.id).done, true);
  assert.equal(response.body.trip.activities.find(({ id }) => id === colosseum.id).time, "09:30", "fields not sent are kept");

  // The whole trip moves a week: the days move with it.
  response = await alice(`/api/trips/${trip.id}`, { method: "PUT", body: { startDate: "2027-05-08", endDate: "2027-05-14" } });
  assert.equal(response.body.trip.activities.find(({ id }) => id === colosseum.id).day, "2027-05-09");
  // Shorter: days outside go back to the ideas.
  response = await alice(`/api/trips/${trip.id}`, { method: "PUT", body: { startDate: "2027-05-10", endDate: "2027-05-12" } });
  assert.equal(response.body.trip.activities.find(({ id }) => id === colosseum.id).day, null);
  assert.equal((await alice(`/api/trips/${trip.id}`, { method: "PUT", body: { startDate: "2027-05-10", endDate: null } })).status, 400);
  assert.equal((await alice(`/api/trips/${trip.id}`, { method: "PUT", body: { startDate: "2027-01-01", endDate: "2027-12-31" } })).status, 400);

  const list = await bob("/api/trips");
  assert.deepEqual(list.body.trips.map(({ title, status }) => [title, status]), [["Italy", "upcoming"], ["Japan one day", "idea"]]);
  assert.equal(list.body.trips[0].places.length, 2);
  assert.equal(list.body.trips[0].activities, 3);

  assert.equal((await alice(`/api/activities/${colosseum.id}`, { method: "DELETE" })).body.trip.activities.length, 2);
  assert.equal((await alice(`/api/trips/${idea.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await alice(`/api/trips/${idea.id}`)).status, 404);
});

test("a pasted Markdown table fills the activities", async (t) => {
  const { alice, eve } = await startApp(t);
  const trip = await newTrip(alice);
  const paste = (markdown, { user = alice, id = trip.id } = {}) => user(`/api/trips/${id}/itinerary`, { method: "POST", body: { markdown } });
  const table = `Our plan:

| Day | Base | Main activity | Rest of the day |
|:---|---|---|---:|
| 1 | Rome | **Travel day:** train from Milan | – |
| Day 2 | Rome | [Colosseum](https://colosseo.example/tickets), 2–3 hours | *Gelato* \\| walk |
| 2027-05-07 | Florence | Uffizi | Fly home |
|  | Florence | Leather_market_tour | |

Not in the table.`;
  assert.equal((await paste(table, { user: eve })).status, 403);
  let response = await paste(table);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.deepEqual([response.body.added, response.body.skipped], [6, 0]);
  assert.deepEqual(response.body.trip.activities.map(({ day, place, title }) => [day, place, title]), [
    ["2027-05-01", "Rome", "Travel day: train from Milan"],
    ["2027-05-02", "Rome", "Colosseum, 2–3 hours"],
    ["2027-05-02", "Rome", "Gelato | walk"],
    ["2027-05-07", "Florence", "Uffizi"],
    ["2027-05-07", "Florence", "Fly home"],
    [null, "Florence", "Leather_market_tour"]
  ]);
  assert.deepEqual(response.body.trip.activities[1].links, ["https://colosseo.example/tickets"]);

  // Pasted again with a change: only what is new.
  response = await paste(table.replace("Uffizi", "Accademia"));
  assert.deepEqual([response.body.added, response.body.skipped], [1, 5]);

  // A wrong row: nothing is added.
  for (const [markdown, message] of [
    ["| Day | Do |\n|---|---|\n| 3 | Fine |\n| 8 | Too late |", /^Row 2: Day: within/],
    ["| Day | Do |\n|---|---|\n| Someday | x |", /^Row 1: the day is/],
    ["| Day | Time | Do |\n|---|---|---|\n| 3 | 25:00 | x |", /^Row 1: Time/],
    ["| Day | Do |\n|---|---|\n| 3 | a | b |", /^Row 1: more cells/],
    ["| Day | Base |\n|---|---|\n| 3 | Rome |", /no activities/],
    ["just text", /No Markdown table/]
  ]) {
    response = await paste(markdown);
    assert.equal(response.status, 400);
    assert.match(response.body.error, message);
  }
  assert.equal((await alice(`/api/trips/${trip.id}`)).body.trip.activities.length, 7);
  const idea = await newTrip(alice, { startDate: null, endDate: null });
  assert.match((await paste("| Day | Do |\n|---|---|\n| 1 | x |", { id: idea.id })).body.error, /dates first/);

  // Without outer pipes; the time and the notes go with the first activity of the row.
  assert.deepEqual(parseItinerary("Day | Time | Do | Then | Notes\n--- | --- | --- | --- | ---\n1 | 9:30–11:00 | A | B | Book"), [
    { row: 1, dayNumber: 1, title: "A", place: "", links: [], time: "09:30", endTime: "11:00", notes: "Book" },
    { row: 1, dayNumber: 1, title: "B", place: "", links: [] }
  ]);
});

test("deleting several activities at once", async (t) => {
  const { alice, bob, eve } = await startApp(t);
  const trip = await newTrip(alice);
  const other = await newTrip(alice, { title: "Spain" });
  const add = async (id, title) => (await alice(`/api/trips/${id}/activities`, { method: "POST", body: { title } })).body.trip.activities.at(-1).id;
  const [a, b, c] = [await add(trip.id, "A"), await add(trip.id, "B"), await add(trip.id, "C")];
  const elsewhere = await add(other.id, "Elsewhere");
  await alice(`/api/trips/${trip.id}/attachments?activity=${a}`, { method: "POST", raw: PDF, headers: { "Content-Type": "application/pdf" } });
  const remove = (ids, user = bob) => user(`/api/trips/${trip.id}/activities`, { method: "DELETE", body: { ids } });

  assert.equal((await remove([a], eve)).status, 403);
  for (const ids of [undefined, [], ["1"], [1.5], "all"]) assert.equal((await remove(ids)).status, 400);
  // Neither one already gone nor another trip's activity counts.
  const response = await remove([a, b, 9999, elsewhere]);
  assert.equal(response.status, 200);
  assert.equal(response.body.deleted, 2);
  assert.deepEqual(response.body.trip.activities.map(({ id }) => id), [c]);
  assert.equal(response.body.trip.updatedBy, "user2");
  assert.equal(response.body.trip.attachments[0].activityId, null, "the ticket stays with the trip");
  assert.equal((await alice(`/api/trips/${other.id}`)).body.trip.activities.length, 1);
});

test("tickets: PDF and images up to 10 MB, served to certificates only", async (t) => {
  const { alice, bob, eve, nobody, directory } = await startApp(t);
  const trip = await newTrip(alice);
  const stay = (await alice(`/api/trips/${trip.id}/stays`, { method: "POST", body: { name: "Hotel" } })).body.trip.stays[0];
  const upload = (user, query, raw, name = "Boarding pass.pdf") =>
    user(`/api/trips/${trip.id}/attachments${query}`, { method: "POST", raw, headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(name) } });

  let response = await upload(bob, "", PDF, "../../Boarding pass «AC 870».pdf");
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const [ticket] = response.body.trip.attachments;
  assert.equal(ticket.type, "application/pdf");
  assert.equal(ticket.name, "Boarding pass «AC 870».pdf");
  assert.equal(ticket.createdBy, "user2");

  response = await upload(alice, `?stay=${stay.id}`, PNG, "booking.jpg");
  assert.equal(response.body.trip.attachments[1].type, "image/png", "the type comes from the file, not its name");
  assert.equal(response.body.trip.attachments[1].name, "booking.png");
  assert.equal(response.body.trip.attachments[1].stayId, stay.id);

  assert.equal((await upload(alice, "", Buffer.from("<html><script>alert(1)</script>"), "x.pdf")).status, 415);
  assert.equal((await upload(alice, "", Buffer.alloc(0))).status, 400);
  assert.equal((await upload(alice, "", Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]))).status, 413);
  assert.equal((await upload(alice, "?stay=999", PDF)).status, 404);
  assert.equal((await upload(eve, "", PDF)).status, 403);

  const file = await eve(`/files/${ticket.id}`);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get("content-type"), "application/pdf");
  assert.match(file.headers.get("content-disposition"), /^inline; filename="ticket\.pdf"; filename\*=UTF-8''Boarding%20pass/);
  assert.match(file.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(file.headers.get("x-content-type-options"), "nosniff");
  assert.ok(file.body.equals(PDF));
  assert.match((await alice(`/files/${ticket.id}?download=1`)).headers.get("content-disposition"), /^attachment/);
  assert.equal((await nobody(`/files/${ticket.id}`)).status, 401);

  // Moved to the stay, then deleted: the file goes too.
  response = await alice(`/api/attachments/${ticket.id}`, { method: "PUT", body: { stayId: stay.id } });
  assert.equal(response.body.trip.attachments[0].stayId, stay.id);
  await alice(`/api/attachments/${ticket.id}`, { method: "DELETE" });
  assert.equal((await alice(`/files/${ticket.id}`)).status, 404);
  const files = async () => (await readdir(join(directory, "attachments"))).sort();
  assert.equal((await files()).length, 1);
  // Deleting the trip deletes its files.
  await alice(`/api/trips/${trip.id}`, { method: "DELETE" });
  assert.deepEqual(await files(), []);
});

test("the space for tickets has a limit", async (t) => {
  const { alice } = await startApp(t, { maxAttachmentBytes: PDF.length + 10 });
  const trip = await newTrip(alice);
  const upload = () => alice(`/api/trips/${trip.id}/attachments`, { method: "POST", raw: PDF, headers: { "Content-Type": "application/pdf" } });
  assert.equal((await upload()).status, 201);
  assert.equal((await upload()).status, 507);
});

test("finding places without any outside service", async (t) => {
  assert.equal(fold("Montréal, QC"), "montreal qc");
  assert.deepEqual(searchPlaces("paris")[0], { name: "Paris", region: "Île-de-France", country: "FR", countryName: "France", lat: 48.8534, lon: 2.3488, kind: "city" });
  assert.equal(searchPlaces("Londres")[0].name, "London");
  assert.equal(searchPlaces("Montreal")[0].country, "CA");
  assert.equal(searchPlaces("japan")[0].kind, "country");
  assert.deepEqual(coordinatesFrom("https://www.google.com/maps/place/Colosseum/@41.8902102,12.4922309,17z"), { lat: 41.8902102, lon: 12.4922309 });
  assert.deepEqual(coordinatesFrom("https://www.openstreetmap.org/#map=15/41.89/12.49"), { lat: 41.89, lon: 12.49 });
  assert.deepEqual(coordinatesFrom("41.89, 12.49"), { lat: 41.89, lon: 12.49 });
  assert.equal(coordinatesFrom("Rome"), null);
  const pinned = searchPlaces("41.8902, 12.4922")[0];
  assert.equal(pinned.kind, "coordinates");
  assert.equal(pinned.name, "Near Rome");
  assert.deepEqual(searchPlaces("x"), []);

  const { bob } = await startApp(t);
  assert.equal((await bob("/api/places/search?q=florence")).body.places[0].country, "IT");
  assert.equal((await bob("/api/places/near?lat=45.5&lon=-73.57")).body.place.name, "Montréal");
  assert.equal((await bob("/api/places/near?lat=200&lon=0")).status, 400);
});

test("pages, metrics and the local date", async (t) => {
  assert.equal(localDate(new Date("2026-12-22T03:00:00Z"), "America/Toronto"), "2026-12-21");
  const { base, alice, server } = await startApp(t);
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  const world = await (await fetch(`${base}/world.json`)).json();
  assert.ok(world.countries.length > 200);
  await newTrip(alice);
  await newTrip(alice, { title: "Someday", startDate: null, endDate: null });
  const metrics = server.metrics();
  assert.match(metrics, /homelab_travel_trips\{status="upcoming"\} 1/);
  assert.match(metrics, /homelab_travel_trips\{status="idea"\} 1/);
  assert.match(metrics, /homelab_travel_db_up 1/);
  assert.match(metrics, /homelab_authz_denied_total/);
});
