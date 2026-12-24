import { parseItinerary } from "/itinerary.js";
import { WorldMap } from "/map.js";

const $ = (id) => document.getElementById(id);
const PARTS = [["days", "Days"], ["map", "Map"], ["stays", "Stays"], ["tickets", "Tickets"]];
const KIND_LABELS = { visit: "Visit", activity: "Activity", food: "Food", transport: "Transport", other: "Other" };
const KIND_ICONS = { visit: "🏛", activity: "🎟", food: "🍽", transport: "🚆", other: "•" };
const GROUPS = [["now", "Travelling now"], ["upcoming", "Coming up"], ["idea", "Ideas, no dates yet"], ["past", "Past trips"]];
const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

let me = null;
let people = [];
let trips = [];
let trip = null;
let part = "days";
let selected = null; // The ids of the activities ticked in Days, or null when not selecting.
let worldMap = null;

// ---- Helpers -------------------------------------------------------------------------------

async function request(path, { method = "GET", body, raw, headers = {} } = {}) {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "GET" ? {} : { "X-Travel-Action": "1" }),
      ...headers
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
  });
  const isJson = response.headers.get("content-type")?.includes("application/json");
  const data = isJson ? await response.json() : null;
  if (!response.ok) throw new Error(data?.error ?? `Request failed (${response.status}).`);
  return data;
}

function make(tag, className = "", text = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function button(label, onClick, className = "button", title = "") {
  const element = make("button", className, label);
  element.type = "button";
  if (title) {
    element.title = title;
    element.setAttribute("aria-label", title);
  }
  element.addEventListener("click", onClick);
  return element;
}

function link(href, label, className = "") {
  const element = make("a", className, label);
  element.href = href;
  element.target = "_blank";
  element.rel = "noopener noreferrer";
  return element;
}

function showMessage(element, text) {
  element.textContent = text;
  element.hidden = !text;
}

async function act(work) {
  try {
    await work();
  } catch (error) {
    showMessage($("page-error"), error.message);
  }
}

const canEdit = () => Boolean(me?.user.person);
const nameOf = (person) => people.find(({ id }) => id === person)?.name ?? person ?? "";
const utc = (date) => new Date(`${date}T12:00:00Z`);
const dayCount = (from, to) => Math.round((utc(to) - utc(from)) / 86400000);
const addDays = (date, count) => new Date(utc(date).getTime() + count * 86400000).toISOString().slice(0, 10);
const dateText = (date, options = { weekday: "short", day: "numeric", month: "short" }) =>
  new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(utc(date));
const longDate = (date) => dateText(date, { day: "numeric", month: "long", year: "numeric" });
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const sizeText = (bytes) => (bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(1)} GB`
  : bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`);
const osm = ({ lat, lon }) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`;
const directions = ({ lat, lon }) => `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;
const fileIcon = (file) => (file.type === "application/pdf" ? "📄" : "🖼");

function money(amount, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

function datesText(item) {
  if (!item.startDate) return "No dates yet";
  const days = dayCount(item.startDate, item.endDate) + 1;
  const range = item.startDate === item.endDate ? longDate(item.startDate)
    : `${dateText(item.startDate, { day: "numeric", month: "short" })} – ${longDate(item.endDate)}`;
  return `${range} · ${plural(days, "day")}`;
}

function countdown(item) {
  if (item.status === "upcoming") {
    const days = dayCount(me.today, item.startDate);
    return days === 1 ? "tomorrow" : `in ${days} days`;
  }
  if (item.status === "now") return `day ${dayCount(item.startDate, me.today) + 1}`;
  return "";
}

const travellersText = (value) => (value === "both" ? `${nameOf("user1")} and ${nameOf("user2")}` : nameOf(value));

function distance(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---- Editor dialog -------------------------------------------------------------------------
// fields: [{ name, label, type: text|url|textarea|date|time|select|number|links|place, ... }]

let editorSave = null;
let editorDelete = null;
let editorValues = null;

function field(spec) {
  if (spec.type === "place") return placeField(spec);
  const wrapper = make("label", `field field-${spec.type}${spec.wide ? " wide" : ""}`);
  wrapper.append(make("span", "", spec.label));
  let input;
  if (spec.type === "textarea" || spec.type === "links") {
    input = make("textarea");
    input.rows = spec.rows ?? (spec.type === "links" ? 2 : 3);
    input.value = spec.type === "links" ? (editorValues[spec.name] ?? []).join("\n") : editorValues[spec.name] ?? "";
    if (spec.type === "links") input.placeholder = "One web address a line";
  } else if (spec.type === "select") {
    input = make("select");
    for (const [value, label] of spec.options) {
      const option = make("option", "", label);
      option.value = value;
      input.append(option);
    }
    input.value = editorValues[spec.name] ?? spec.options[0][0];
  } else {
    input = make("input");
    input.type = spec.type === "number" ? "text" : spec.type;
    if (spec.type === "number") input.inputMode = "decimal";
    input.value = editorValues[spec.name] ?? "";
    if (spec.min) input.min = spec.min;
    if (spec.max) input.max = spec.max;
  }
  input.name = spec.name;
  if (spec.required) input.required = true;
  if (spec.maxlength) input.maxLength = spec.maxlength;
  if (spec.placeholder) input.placeholder = spec.placeholder;
  wrapper.append(input);
  if (spec.hint) wrapper.append(make("small", "muted", spec.hint));
  if (spec.preview) {
    const preview = make("output", "preview");
    preview.hidden = true;
    input.addEventListener("input", () => showMessage(preview, input.value.trim() ? spec.preview(input.value) : ""));
    wrapper.append(preview);
  }
  return wrapper;
}

// Search a city or country, paste a map link or coordinates, or tap the small map.
function placeField(spec) {
  const wrapper = make("div", "field field-place wide");
  wrapper.append(make("span", "label", spec.label));
  const input = make("input");
  input.type = "search";
  input.placeholder = "City or country, a map link, or 45.50, -73.57";
  input.setAttribute("aria-label", `${spec.label}: search`);
  input.autocomplete = "off";
  const results = make("ul", "place-results");
  const chosen = make("p", "place-chosen muted");
  const box = make("div", "map-box map-small");
  wrapper.append(input, results, chosen, box);

  async function pickNear(point) {
    let near = null;
    try {
      near = (await request(`/api/places/near?lat=${point.lat}&lon=${point.lon}`)).place;
    } catch {
      near = null;
    }
    choose({ ...point, name: near && near.km <= 25 ? near.name : "Pinned place", country: near && near.km <= 200 ? near.country : null });
  }

  const map = new WorldMap(box, { onPick: pickNear });
  map.setPicking(true, "Or tap the map.");

  function show({ refit = true } = {}) {
    const { lat, lon } = editorValues;
    const has = Number.isFinite(lat);
    chosen.replaceChildren();
    if (has) {
      chosen.append(`📍 ${lat.toFixed(4)}, ${lon.toFixed(4)} · `, link(osm({ lat, lon }), "OpenStreetMap"), " · ",
        button("remove the pin", () => {
          editorValues.lat = null;
          editorValues.lon = null;
          show();
        }, "link-button"));
    } else {
      chosen.textContent = spec.required ? "No place chosen yet." : "No pin yet (optional).";
    }
    // Without a pin yet, the map opens on the trip's own places, shown faintly.
    const context = (trip?.places ?? []).map((place) => ({ ...place, kind: "context", label: place.name }));
    map.setPins(has ? [{ lat, lon, kind: "place", label: "Chosen place" }] : context);
    if (refit) map.fit();
  }

  function choose(place) {
    editorValues.lat = place.lat;
    editorValues.lon = place.lon;
    editorValues.country = place.country ?? null;
    results.replaceChildren();
    spec.onChoose?.(place);
    show({ refit: place.kind !== undefined });
  }

  let timer = null;
  let asked = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const query = input.value.trim();
      const ticket = ++asked;
      if (query.length < 2) return results.replaceChildren();
      try {
        const { places } = await request(`/api/places/search?q=${encodeURIComponent(query)}`);
        if (ticket !== asked) return;
        results.replaceChildren(...(places.length ? places.map((place) => {
          const item = make("li");
          const text = [place.name, place.region, place.countryName].filter(Boolean).join(", ");
          item.append(button(place.kind === "country" ? `${text} (country)` : text, () => {
            input.value = "";
            choose(place);
          }, "result"));
          return item;
        }) : [make("li", "muted", "Nothing found: tap the map, or paste a map link.")]));
      } catch (error) {
        results.replaceChildren(make("li", "form-error", error.message));
      }
    }, 200);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      results.querySelector("button")?.click();
    }
  });
  map.ready.then(() => show());
  return wrapper;
}

function openEditor({ title, fields, values = {}, save, remove = null }) {
  editorValues = { ...values };
  editorSave = save;
  editorDelete = remove;
  $("editor-title").textContent = title;
  $("editor-fields").replaceChildren(...fields.map(field));
  $("editor-delete").hidden = !remove;
  showMessage($("editor-error"), "");
  $("editor").showModal();
  $("editor-fields").querySelector("input:not([type=search]), textarea, select")?.focus();
}

function readEditor() {
  const values = { ...editorValues };
  for (const element of $("editor-fields").querySelectorAll("[name]")) {
    values[element.name] = element.closest(".field-links")
      ? element.value.split(/\s+/).map((line) => line.trim()).filter(Boolean)
      : element.value.trim();
  }
  return values;
}

function setupEditor() {
  $("editor-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const save = $("editor-save");
    save.disabled = true;
    try {
      await editorSave(readEditor());
      $("editor").close();
    } catch (error) {
      showMessage($("editor-error"), error.message);
    } finally {
      save.disabled = false;
    }
  });
  $("editor-delete").addEventListener("click", async () => {
    if (!editorDelete || !confirm("Delete it? This cannot be undone.")) return;
    try {
      await editorDelete();
      $("editor").close();
    } catch (error) {
      showMessage($("editor-error"), error.message);
    }
  });
  for (const close of document.querySelectorAll("[data-close]")) close.addEventListener("click", () => $("editor").close());
}

// ---- Forms ---------------------------------------------------------------------------------

const travellerOptions = () => [["both", `Both (${nameOf("user1")} and ${nameOf("user2")})`], ["user1", nameOf("user1")], ["user2", nameOf("user2")]];

async function saved(result) {
  trip = result.trip;
  renderTrip();
}

function tripForm(existing = null) {
  openEditor({
    title: existing ? "Change the trip" : "New trip",
    values: existing ?? { travellers: "both", currency: "CAD" },
    fields: [
      { name: "title", label: "Name", type: "text", required: true, maxlength: 120, placeholder: "Italy in May", wide: true },
      { name: "startDate", label: "First day", type: "date", hint: "No dates: an idea, somewhere to go one day." },
      { name: "endDate", label: "Last day", type: "date" },
      { name: "travellers", label: "Who travels", type: "select", options: travellerOptions() },
      { name: "currency", label: "Currency", type: "text", maxlength: 3, placeholder: "CAD" },
      { name: "notes", label: "Notes", type: "textarea", maxlength: 4000, wide: true }
    ],
    save: async (values) => {
      const body = { ...values, startDate: values.startDate || null, endDate: values.endDate || null };
      if (body.startDate && !body.endDate) body.endDate = body.startDate;
      if (existing) return saved(await request(`/api/trips/${existing.id}`, { method: "PUT", body }));
      trip = (await request("/api/trips", { method: "POST", body })).trip;
      location.hash = `#trip/${trip.id}/map`;
    },
    remove: existing ? async () => {
      await request(`/api/trips/${existing.id}`, { method: "DELETE" });
      trip = null;
      location.hash = "#trips";
    } : null
  });
}

function placeForm(existing = null) {
  openEditor({
    title: existing ? "Change the place" : "Add a place to go",
    values: existing ?? {},
    fields: [
      { name: "where", label: "Where", type: "place", required: true, onChoose: (place) => {
        const name = $("editor-fields").querySelector("[name=name]");
        if (!name.value || name.dataset.auto === "1") {
          name.value = place.name;
          name.dataset.auto = "1";
        }
      } },
      { name: "name", label: "Name", type: "text", required: true, maxlength: 120, wide: true },
      { name: "notes", label: "Notes", type: "textarea", maxlength: 2000, wide: true }
    ],
    save: async (values) => {
      const body = { name: values.name, country: values.country ?? null, lat: values.lat, lon: values.lon, notes: values.notes };
      return saved(existing
        ? await request(`/api/places/${existing.id}`, { method: "PUT", body })
        : await request(`/api/trips/${trip.id}/places`, { method: "POST", body }));
    },
    remove: existing ? async () => saved(await request(`/api/places/${existing.id}`, { method: "DELETE" })) : null
  });
}

function stayForm(existing = null) {
  openEditor({
    title: existing ? "Change the stay" : "Add a stay",
    values: existing ?? { checkIn: trip.startDate ?? "", checkOut: trip.endDate ?? "" },
    fields: [
      { name: "name", label: "Name", type: "text", required: true, maxlength: 120, placeholder: "Hotel, flat, friends…", wide: true },
      { name: "checkIn", label: "Check-in", type: "date" },
      { name: "checkOut", label: "Check-out", type: "date" },
      { name: "address", label: "Address", type: "text", maxlength: 300, wide: true },
      { name: "where", label: "On the map", type: "place" },
      { name: "link", label: "Link (booking, website)", type: "url", maxlength: 1000, wide: true },
      { name: "booking", label: "Booking reference", type: "text", maxlength: 120 },
      { name: "cost", label: `Cost (${trip.currency})`, type: "number" },
      { name: "notes", label: "Notes", type: "textarea", maxlength: 2000, wide: true }
    ],
    save: async (values) => {
      const body = {
        name: values.name, address: values.address, checkIn: values.checkIn || null, checkOut: values.checkOut || null,
        lat: values.lat ?? null, lon: values.lon ?? null, link: values.link || null, booking: values.booking, cost: values.cost || null, notes: values.notes
      };
      return saved(existing
        ? await request(`/api/stays/${existing.id}`, { method: "PUT", body })
        : await request(`/api/trips/${trip.id}/stays`, { method: "POST", body }));
    },
    remove: existing ? async () => saved(await request(`/api/stays/${existing.id}`, { method: "DELETE" })) : null
  });
}

function dayOptions() {
  const options = [["", "Not on a day yet (idea)"]];
  if (trip.startDate) {
    for (let i = 0; i <= dayCount(trip.startDate, trip.endDate); i += 1) {
      const date = addDays(trip.startDate, i);
      options.push([date, `Day ${i + 1} · ${dateText(date)}`]);
    }
  }
  return options;
}

function activityForm(existing = null, day = null) {
  openEditor({
    title: existing ? "Change the activity" : "Add an activity",
    values: existing ?? { day: day ?? "", kind: "visit" },
    fields: [
      { name: "title", label: "What", type: "text", required: true, maxlength: 160, wide: true },
      { name: "day", label: "Day", type: "select", options: dayOptions() },
      { name: "kind", label: "Kind", type: "select", options: Object.entries(KIND_LABELS).map(([value, label]) => [value, `${KIND_ICONS[value]} ${label}`]) },
      { name: "time", label: "From", type: "time" },
      { name: "endTime", label: "Until", type: "time" },
      { name: "place", label: "Where (name or address)", type: "text", maxlength: 200, wide: true },
      { name: "where", label: "On the map", type: "place" },
      { name: "links", label: "Links", type: "links", wide: true },
      { name: "cost", label: `Cost (${trip.currency})`, type: "number" },
      { name: "notes", label: "Notes", type: "textarea", maxlength: 2000, wide: true }
    ],
    save: async (values) => {
      const body = {
        title: values.title, day: values.day || null, kind: values.kind, time: values.time || null, endTime: values.endTime || null,
        place: values.place, lat: values.lat ?? null, lon: values.lon ?? null, links: values.links, cost: values.cost || null, notes: values.notes
      };
      return saved(existing
        ? await request(`/api/activities/${existing.id}`, { method: "PUT", body })
        : await request(`/api/trips/${trip.id}/activities`, { method: "POST", body }));
    },
    remove: existing ? async () => saved(await request(`/api/activities/${existing.id}`, { method: "DELETE" })) : null
  });
}

// A Markdown table, one row a day: each cell of what to do becomes an activity.
function itineraryPreview(markdown) {
  try {
    const list = parseItinerary(markdown);
    const lines = list.map(({ dayNumber, day, time, title }) =>
      [dayNumber ? `Day ${dayNumber}` : day ?? "Idea", time, title].filter(Boolean).join(" · "));
    return [plural(list.length, "activity", "activities"), ...lines].join("\n");
  } catch (error) {
    return error.message;
  }
}

function itineraryForm() {
  openEditor({
    title: "Paste a table",
    fields: [{
      name: "markdown", label: "Markdown table, one row a day", type: "textarea", rows: 8, required: true, wide: true,
      placeholder: "| Day | Base | Morning | Evening |\n|---|---|---|---|\n| 1 | Rome | Colosseum | Trastevere |",
      hint: "Day, Base, Time and Notes are read as such; each cell of the other columns becomes an activity. What is already on that day is not added twice.",
      preview: itineraryPreview
    }],
    save: async ({ markdown }) => {
      const result = await request(`/api/trips/${trip.id}/itinerary`, { method: "POST", body: { markdown } });
      await saved(result);
      showMessage($("notice"), `${plural(result.added, "activity", "activities")} added${result.skipped ? `, ${result.skipped} already there` : ""}.`);
    }
  });
}

// Tickets: the file picker, then one upload per file.
function upload(target = {}) {
  const input = make("input");
  input.type = "file";
  input.accept = FILE_TYPES.join(",");
  input.multiple = true;
  input.addEventListener("change", async () => {
    const files = [...input.files];
    const query = target.stayId ? `?stay=${target.stayId}` : target.activityId ? `?activity=${target.activityId}` : "";
    const errors = [];
    for (const [index, file] of files.entries()) {
      if (file.size > me.limits.fileBytes) {
        errors.push(`${file.name} is larger than 10 MB.`);
        continue;
      }
      showMessage($("notice"), `Sending ${file.name} (${index + 1} of ${files.length})…`);
      try {
        trip = (await request(`/api/trips/${trip.id}/attachments${query}`, {
          method: "POST",
          raw: file,
          headers: { "Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) }
        })).trip;
        me.limits.usedBytes += file.size;
      } catch (error) {
        errors.push(`${file.name}: ${error.message}`);
      }
    }
    showMessage($("notice"), "");
    renderTrip();
    showMessage($("page-error"), errors.join(" "));
  });
  input.click();
}

function attachmentChips(list) {
  const box = make("div", "files");
  for (const file of list) {
    const chip = make("span", "file");
    chip.append(link(`/files/${file.id}`, `${fileIcon(file)} ${file.name}`));
    box.append(chip);
  }
  return box;
}

// ---- Trips overview ------------------------------------------------------------------------

function renderTrips() {
  worldMap ??= new WorldMap($("world"));
  worldMap.setPins(trips.flatMap((item) => item.places.map((place) => ({
    ...place, kind: item.status, label: `${place.name}: ${item.title}`, onClick: () => { location.hash = `#trip/${item.id}`; }
  }))));
  worldMap.setCountries(trips.flatMap((item) => item.places.map((place) => place.country)));
  worldMap.ready.then(() => worldMap.fit());

  const groups = $("trip-groups");
  groups.replaceChildren();
  if (trips.length === 0) {
    groups.append(make("p", "empty", canEdit()
      ? "No trip yet. Start with “New trip”: with dates, or without for a place to go one day."
      : "No trip yet."));
  }
  for (const [status, heading] of GROUPS) {
    const list = trips.filter((item) => item.status === status);
    if (!list.length) continue;
    if (status === "past") list.reverse();
    const section = make("section", "trip-group");
    section.append(make("h2", "", heading));
    const grid = make("ul", "trip-cards");
    for (const item of list) {
      const card = make("li", `trip-card status-${item.status}`);
      const anchor = make("a", "trip-link");
      anchor.href = `#trip/${item.id}`;
      anchor.append(make("strong", "", item.title));
      const when = make("span", "when", datesText(item));
      const soon = countdown(item);
      if (soon) when.append(make("span", "soon", ` · ${soon}`));
      anchor.append(when);
      anchor.append(make("span", "route", item.places.length ? item.places.map(({ name }) => name).join(" → ") : "No place yet"));
      const counts = [plural(item.activities, "activity", "activities"), plural(item.stays, "stay")];
      if (item.attachments) counts.push(plural(item.attachments, "ticket"));
      anchor.append(make("span", "counts muted", counts.join(" · ")));
      card.append(anchor);
      grid.append(card);
    }
    section.append(grid);
    groups.append(section);
  }
}

// ---- One trip ------------------------------------------------------------------------------

const staysOn = (date) => trip.stays.filter((stay) => stay.checkIn && stay.checkIn <= date && (!stay.checkOut || stay.checkOut > date));

function activityRow(activity) {
  const row = make("tr", `activity kind-${activity.kind}${activity.done ? " done" : ""}`);
  const time = make("td", "time", activity.time ? `${activity.time}${activity.endTime ? `–${activity.endTime}` : ""}` : "");
  const what = make("td", "what");
  const title = make("div", "title");
  const icon = make("span", "kind", KIND_ICONS[activity.kind]);
  icon.title = KIND_LABELS[activity.kind];
  title.append(icon, make("span", "", activity.title));
  what.append(title);
  const details = make("div", "details");
  if (activity.place) details.append(make("span", "", activity.place));
  if (Number.isFinite(activity.lat)) details.append(link(directions(activity), "directions"));
  for (const href of activity.links) {
    let host = href;
    try {
      host = new URL(href).hostname.replace(/^www\./, "");
    } catch {
      host = href;
    }
    details.append(link(href, host));
  }
  if (details.childNodes.length) what.append(details);
  if (activity.notes) what.append(make("p", "notes", activity.notes));
  const files = trip.attachments.filter((file) => file.activityId === activity.id);
  if (files.length) what.append(attachmentChips(files));
  const cost = make("td", "cost", activity.cost === null ? "" : activity.cost === 0 ? "free" : money(activity.cost, trip.currency));
  const actions = make("td", "actions");
  if (selected) {
    const tick = make("input");
    tick.type = "checkbox";
    tick.checked = selected.has(activity.id);
    tick.dataset.select = activity.id;
    tick.setAttribute("aria-label", `Select ${activity.title}`);
    tick.addEventListener("change", () => select([activity.id], tick.checked));
    actions.append(tick);
    row.append(time, what, cost, actions);
    return row;
  }
  const done = make("input");
  done.type = "checkbox";
  done.checked = activity.done;
  done.disabled = !canEdit();
  done.title = "Done";
  done.setAttribute("aria-label", `${activity.title}: done`);
  done.addEventListener("change", () => act(async () => saved(await request(`/api/activities/${activity.id}`, { method: "PUT", body: { done: done.checked } }))));
  actions.append(done);
  if (canEdit()) {
    actions.append(button("✎", () => activityForm(activity), "icon-button", "Change"),
      button("📎", () => upload({ activityId: activity.id }), "icon-button", "Attach a ticket"));
  }
  row.append(time, what, cost, actions);
  return row;
}

function activityTable(list) {
  const table = make("table", "activities");
  const body = make("tbody");
  body.append(...list.map(activityRow));
  table.append(body);
  return table;
}

// Ticks or unticks activities, without drawing the page again (the focus stays where it is).
function select(ids, on) {
  for (const id of ids) {
    if (on) selected.add(id);
    else selected.delete(id);
  }
  showSelection();
}

function showSelection() {
  for (const tick of document.querySelectorAll("[data-select]")) tick.checked = selected.has(Number(tick.dataset.select));
  for (const all of document.querySelectorAll("[data-select-all]")) {
    const ticks = [...all.closest(".day").querySelectorAll("[data-select]")];
    const count = ticks.filter(({ checked }) => checked).length;
    all.checked = count === ticks.length;
    all.indeterminate = count > 0 && count < ticks.length;
  }
  $("selection-count").textContent = `${selected.size} selected`;
  $("selection-delete").disabled = selected.size === 0;
}

function setSelecting(on) {
  selected = on ? new Set() : null;
  renderTrip();
}

async function deleteSelected() {
  const ids = [...selected];
  const files = trip.attachments.some(({ activityId }) => selected.has(activityId));
  const what = plural(ids.length, "activity", "activities");
  if (!confirm(`Delete ${what}? This cannot be undone.${files ? " Their tickets stay with the trip." : ""}`)) return;
  await act(async () => {
    const result = await request(`/api/trips/${trip.id}/activities`, { method: "DELETE", body: { ids } });
    selected = null;
    await saved(result);
    showMessage($("notice"), `${plural(result.deleted, "activity", "activities")} deleted.`);
  });
}

function daysTools() {
  const tools = make("div", `days-tools${selected ? " selecting" : ""}`);
  if (selected) {
    const count = make("strong");
    count.id = "selection-count";
    count.setAttribute("role", "status");
    const remove = button("Delete", deleteSelected, "button danger");
    remove.id = "selection-delete";
    tools.append(count, button("Cancel", () => setSelecting(false)), remove);
  } else {
    if (trip.activities.length) tools.append(button("Select", () => setSelecting(true), "chip", "Select activities to delete"));
    tools.append(button("Paste a table", itineraryForm, "chip"));
  }
  return tools;
}

// At the right of a day's heading: add an activity, or tick them all when selecting.
function dayAction(date, list, name) {
  if (!selected) return [button("+ Add", () => activityForm(null, date), "chip")];
  if (!list.length) return [];
  const label = make("label", "select-all");
  const tick = make("input");
  tick.type = "checkbox";
  tick.dataset.selectAll = "";
  tick.setAttribute("aria-label", `Select all of ${name}`);
  tick.addEventListener("change", () => select(list.map(({ id }) => id), tick.checked));
  label.append("All", tick);
  return [label];
}

function renderDays(body) {
  if (selected) selected = new Set(trip.activities.map(({ id }) => id).filter((id) => selected.has(id)));
  if (canEdit()) body.append(daysTools());
  if (!trip.startDate) {
    body.append(make("p", "empty", "No dates yet: give the trip its dates (Change the trip) to plan it day by day. Ideas can go below already."));
  } else {
    const total = dayCount(trip.startDate, trip.endDate);
    for (let i = 0; i <= total; i += 1) {
      const date = addDays(trip.startDate, i);
      const section = make("section", `day${date === me.today ? " today" : ""}`);
      const head = make("header", "day-head");
      head.append(make("h3", "", `Day ${i + 1}`), make("span", "date", dateText(date, { weekday: "long", day: "numeric", month: "long" })));
      const night = staysOn(date);
      const leaving = trip.stays.filter((stay) => stay.checkOut === date);
      const sleep = make("span", "sleep");
      if (leaving.length) sleep.append(make("span", "muted", `Check-out: ${leaving.map(({ name }) => name).join(", ")}. `));
      if (night.length) sleep.append(`🛏 ${night.map(({ name }) => name).join(", ")}`);
      else if (i < total) sleep.append(make("span", "warning", "🛏 No stay for this night"));
      head.append(sleep);
      const list = trip.activities.filter((activity) => activity.day === date);
      if (canEdit()) head.append(...dayAction(date, list, `Day ${i + 1}`));
      section.append(head);
      section.append(list.length ? activityTable(list) : make("p", "muted nothing", "Nothing planned."));
      body.append(section);
    }
  }
  const ideas = trip.activities.filter((activity) => !activity.day);
  const section = make("section", "day ideas");
  const head = make("header", "day-head");
  head.append(make("h3", "", "Ideas"), make("span", "date muted", "not on a day yet"));
  if (canEdit()) head.append(...dayAction(null, ideas, "the ideas"));
  section.append(head, ideas.length ? activityTable(ideas) : make("p", "muted nothing", "Things to do, to put on a day later."));
  body.append(section);
  if (selected) showSelection();
}

function renderMap(body) {
  const layout = make("div", "map-layout");
  const box = make("div", "map-box map-large");
  const side = make("div", "map-side");
  layout.append(box, side);
  body.append(layout);
  const map = new WorldMap(box);
  map.setPins([
    ...trip.places.map((place, index) => ({ ...place, kind: "place", number: index + 1, label: place.name, onClick: canEdit() ? () => placeForm(place) : null })),
    ...trip.stays.map((stay) => ({ ...stay, kind: "stay", label: `🛏 ${stay.name}`, onClick: canEdit() ? () => stayForm(stay) : null })),
    ...trip.activities.map((activity) => ({ ...activity, kind: "activity", label: activity.title, onClick: canEdit() ? () => activityForm(activity) : null }))
  ], { route: trip.places });
  map.setCountries(trip.places.map(({ country }) => country));
  map.ready.then(() => map.fit());

  const head = make("div", "side-head");
  head.append(make("h3", "", "Route"));
  if (canEdit()) head.append(button("+ Add a place", () => placeForm(), "button button-primary"));
  side.append(head);
  const list = make("ol", "places");
  trip.places.forEach((place, index) => {
    const item = make("li");
    const name = make("div", "place-name");
    name.append(make("strong", "", place.name));
    if (index > 0) {
      const km = distance(trip.places[index - 1], place);
      name.append(make("small", "muted", ` ${km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString()} km from ${trip.places[index - 1].name}`));
    }
    item.append(name);
    if (place.notes) item.append(make("p", "notes", place.notes));
    const actions = make("div", "row-actions");
    actions.append(link(osm(place), "OpenStreetMap"));
    if (canEdit()) {
      if (index > 0) actions.append(button("↑", () => act(async () => saved(await request(`/api/places/${place.id}`, { method: "PUT", body: { move: "up" } }))), "icon-button", "Earlier"));
      if (index < trip.places.length - 1) actions.append(button("↓", () => act(async () => saved(await request(`/api/places/${place.id}`, { method: "PUT", body: { move: "down" } }))), "icon-button", "Later"));
      actions.append(button("✎", () => placeForm(place), "icon-button", "Change"));
    }
    item.append(actions);
    list.append(item);
  });
  side.append(trip.places.length ? list : make("p", "muted", "Add the cities and places you want to go to: they show on the map, in this order."));
  const legend = make("p", "legend");
  legend.append(make("span", "dot dot-place"), " route ", make("span", "dot dot-stay"), " stays ", make("span", "dot dot-activity"), " activities");
  side.append(legend);
}

function renderStays(body) {
  if (canEdit()) body.append(button("+ Add a stay", () => stayForm(), "button button-primary"));
  if (!trip.stays.length) body.append(make("p", "empty", "Where you sleep: hotels, flats, friends. Each night in Days shows its stay."));
  const grid = make("ul", "stay-cards");
  for (const stay of trip.stays) {
    const card = make("li", "stay-card");
    card.append(make("h3", "", stay.name));
    if (stay.checkIn) {
      const nights = stay.checkOut ? dayCount(stay.checkIn, stay.checkOut) : null;
      card.append(make("p", "when", `${dateText(stay.checkIn)} → ${stay.checkOut ? dateText(stay.checkOut) : "?"}${nights !== null ? ` · ${plural(nights, "night")}` : ""}`));
    }
    if (stay.address) card.append(make("p", "", stay.address));
    const facts = make("p", "facts");
    if (stay.booking) facts.append(make("span", "", `Booking ${stay.booking}`));
    if (stay.cost !== null) facts.append(make("span", "", money(stay.cost, trip.currency)));
    if (facts.childNodes.length) card.append(facts);
    const links = make("p", "row-actions");
    if (stay.link) links.append(link(stay.link, "Booking or website"));
    if (Number.isFinite(stay.lat)) links.append(link(directions(stay), "Directions"));
    if (links.childNodes.length) card.append(links);
    if (stay.notes) card.append(make("p", "notes", stay.notes));
    const files = trip.attachments.filter((file) => file.stayId === stay.id);
    if (files.length) card.append(attachmentChips(files));
    if (canEdit()) {
      const actions = make("p", "row-actions");
      actions.append(button("Change", () => stayForm(stay), "chip"), button("📎 Attach", () => upload({ stayId: stay.id }), "chip"));
      card.append(actions);
    }
    grid.append(card);
  }
  body.append(grid);
}

function renderTickets(body) {
  if (canEdit()) {
    const head = make("div", "tickets-head");
    head.append(button("+ Add tickets", () => upload(), "button button-primary"),
      make("span", "muted", `PDF or photos (JPEG, PNG, WebP), up to 10 MB each · ${sizeText(me.limits.usedBytes)} used of ${sizeText(me.limits.totalBytes)}`));
    body.append(head);
  }
  if (!trip.attachments.length) {
    body.append(make("p", "empty", "Plane and train tickets, bookings, museum passes: all in one place."));
    return;
  }
  const table = make("table", "tickets");
  const tbody = make("tbody");
  for (const file of trip.attachments) {
    const row = make("tr");
    const name = make("td", "name");
    name.append(link(`/files/${file.id}`, `${fileIcon(file)} ${file.name}`));
    const target = file.stayId ? `🛏 ${trip.stays.find(({ id }) => id === file.stayId)?.name}`
      : file.activityId ? trip.activities.find(({ id }) => id === file.activityId)?.title : "The trip";
    const about = make("td", "muted", target);
    if (canEdit()) {
      const select = make("select");
      select.setAttribute("aria-label", `${file.name}: attached to`);
      const options = [["", "The trip"], ...trip.stays.map((stay) => [`s${stay.id}`, `🛏 ${stay.name}`]),
        ...trip.activities.map((activity) => [`a${activity.id}`, `${KIND_ICONS[activity.kind]} ${activity.title}`])];
      for (const [value, label] of options) {
        const option = make("option", "", label);
        option.value = value;
        select.append(option);
      }
      select.value = file.stayId ? `s${file.stayId}` : file.activityId ? `a${file.activityId}` : "";
      select.addEventListener("change", () => act(async () => saved(await request(`/api/attachments/${file.id}`, {
        method: "PUT",
        body: {
          stayId: select.value.startsWith("s") ? Number(select.value.slice(1)) : null,
          activityId: select.value.startsWith("a") ? Number(select.value.slice(1)) : null
        }
      }))));
      about.replaceChildren(select);
    }
    const size = make("td", "muted", `${sizeText(file.size)} · ${nameOf(file.createdBy)}`);
    const actions = make("td", "actions");
    actions.append(link(`/files/${file.id}?download=1`, "⬇", "icon-link"));
    actions.lastChild.title = "Download";
    if (canEdit()) {
      actions.append(button("×", () => {
        if (confirm(`Delete ${file.name}?`)) {
          act(async () => {
            await saved(await request(`/api/attachments/${file.id}`, { method: "DELETE" }));
            me.limits.usedBytes = Math.max(0, me.limits.usedBytes - file.size);
            renderTrip();
          });
        }
      }, "icon-button", "Delete"));
    }
    row.append(name, about, size, actions);
    tbody.append(row);
  }
  table.append(tbody);
  body.append(table);
}

function renderTrip() {
  if (!trip) return;
  document.title = `${trip.title} | Travel`;
  $("trip-title").textContent = trip.title;
  const meta = $("trip-meta");
  meta.replaceChildren(datesText(trip));
  const soon = countdown(trip);
  if (soon) meta.append(make("span", "soon", ` · ${soon}`));
  meta.append(` · ${travellersText(trip.travellers)}`);
  if (trip.cost) meta.append(` · ${money(trip.cost, trip.currency)} planned`);
  showMessage($("trip-notes"), trip.notes);
  $("trip-actions").replaceChildren(...(canEdit() ? [button("Change the trip", () => tripForm(trip), "chip")] : []));
  $("subtabs").replaceChildren(...PARTS.map(([id, label]) => {
    const anchor = make("a", "", label);
    anchor.href = `#trip/${trip.id}/${id}`;
    if (id === part) anchor.setAttribute("aria-current", "page");
    const count = { stays: trip.stays.length, tickets: trip.attachments.length, map: trip.places.length }[id];
    if (count) anchor.append(make("span", "count", String(count)));
    return anchor;
  }));
  const body = $("trip-body");
  body.replaceChildren();
  body.className = `part part-${part}`;
  ({ days: renderDays, map: renderMap, stays: renderStays, tickets: renderTickets })[part](body);
}

// ---- Navigation ----------------------------------------------------------------------------

async function route() {
  showMessage($("page-error"), "");
  if (canEdit()) showMessage($("notice"), "");
  const match = location.hash.match(/^#trip\/(\d+)(?:\/(\w+))?$/);
  const view = match ? "trip" : "trips";
  $("view-trips").hidden = view !== "trips";
  $("view-trip").hidden = view !== "trip";
  for (const tab of document.querySelectorAll(".tabs a")) {
    if (view === "trips") tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  await act(async () => {
    if (view === "trips") {
      document.title = "Travel | Homelab";
      trips = (await request("/api/trips")).trips;
      renderTrips();
    } else {
      part = PARTS.some(([id]) => id === match[2]) ? match[2] : "days";
      trip = (await request(`/api/trips/${match[1]}`)).trip;
      renderTrip();
    }
  });
}

function setupNames() {
  const edit = $("edit-name");
  if (!canEdit()) return;
  edit.hidden = false;
  edit.textContent = nameOf(me.user.person);
  edit.addEventListener("click", () => {
    const name = prompt("Your name in the app:", nameOf(me.user.person));
    if (!name) return;
    act(async () => {
      people = (await request(`/api/people/${me.user.person}`, { method: "PUT", body: { name } })).people;
      edit.textContent = nameOf(me.user.person);
      await route();
    });
  });
}

async function start() {
  setupEditor();
  try {
    me = await request("/api/me");
  } catch (error) {
    showMessage($("page-error"), error.message);
    return;
  }
  people = me.people;
  setupNames();
  if (canEdit()) {
    $("new-trip").hidden = false;
    $("new-trip").addEventListener("click", () => tripForm());
  } else {
    showMessage($("notice"), "Your certificate is not one of the two travellers: you can look, not change.");
  }
  window.addEventListener("hashchange", () => {
    selected = null;
    route();
  });
  // The other traveller may have changed something meanwhile.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !$("editor").open) route();
  });
  if (!location.hash) location.hash = "#trips";
  else route();
}

start();
