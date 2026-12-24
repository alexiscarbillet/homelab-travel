# homelab-travel

Our trips, planned together: where we want to go on a map, what we do each day, where we sleep,
and the tickets. Plain Node 24, SQLite, no framework, no outside service.

## What it does

- **Trips:** a world map with every place of every trip, and the trips by status: travelling now,
  coming up (with a countdown), ideas (no dates yet: somewhere to go one day) and past trips.
- **Days:** one table a day, from the first to the last day of the trip: what we do, from when to
  when, where, links, cost, done or not, and the stay of that night (or a warning when there is
  none). Ideas not on a day yet sit below. When the trip moves by a week, its days move with it;
  when it gets shorter, the days outside go back to the ideas.
- **Paste a table:** in Days, a Markdown table with one row a day fills the activities. `Day` is a
  number (`3`, `Day 3`) or a date (`2027-05-03`); `Base` (or `Where`, `City`…), `Time` and `Notes` are
  optional; each cell of any other column becomes an activity. A row without a day is an idea. If a
  row is wrong, nothing is added; what is already on that day under the same title is not added twice.
- **Delete several at once:** in Days, *Select*, then tick activities or a whole day. Their tickets
  stay with the trip.
- **Map:** the places of the trip in order, joined by the route, with the distance between them,
  plus the stays and the activities that have a pin. A pin opens the item; links go to
  OpenStreetMap or to directions.
- **Stays:** hotel, flat or friends, with check-in and check-out, address, booking reference, link,
  cost and their tickets.
- **Tickets:** PDF files and photos (JPEG, PNG, WebP) of up to 10 MB each, attached to the trip, a
  stay or an activity, opened in the browser or downloaded.

The total of the costs shows on the trip, in its own currency.

## Two travellers

Trips are shared: both people plan and change every trip, and each change records who made it.
They are "User 1" and "User 2" until they change their name with the button in the header (each
their own). `PEOPLE` links them to certificates; anybody else with a certificate only looks.

## Maps and places, without an outside service

- The map is drawn in SVG from `public/world.json`: country outlines from
  [Natural Earth](https://www.naturalearthdata.com) (public domain), in Web Mercator. No map tiles:
  the page loads nothing from another site.
- Places come from `src/data/cities.tsv`: the 34,000 cities of 15,000 people or more of
  [GeoNames](https://www.geonames.org) (CC BY 4.0), with their names in other languages for the
  bigger ones ("Londres" finds London), and the countries. The search runs on the server.
- Anything else (a beach, a museum, a hotel): tap the map, or paste coordinates or a Google Maps or
  OpenStreetMap link: the app reads the coordinates in it and names the pin after the nearest city.

Both files are built by `scripts/build-data.mjs` from homelab-map's countries file and the GeoNames
dump; run it again to update them:

```sh
node scripts/build-data.mjs ../homelab-map/public/data/countries.topojson <folder with cities15000.txt, countryInfo.txt, admin1CodesASCII.txt>
```

## Tickets on disk

Files are kept in `ATTACHMENTS_DIR/<id>`, on the same volume as the database, so the nightly backup
has them both. The server checks the first bytes of each file (the name and the type the browser
sends are not trusted), stops reading after 10 MB, and refuses new files once they would take more
than `MAX_ATTACHMENT_BYTES` together. A file is served only to a certificate, with
`Content-Security-Policy: default-src 'none'` and `nosniff`. Deleting a trip deletes its files.

## Run it

```sh
npm ci
DEV_IDENTITY=admin:alice PEOPLE=alice,bob npm start   # http://localhost:8080
npm test
```

| Variable | Meaning |
| --- | --- |
| `PEOPLE` | Certificate names of user 1 and user 2, in that order: `alice,bob` |
| `DB_PATH` | SQLite file (`data/travel.sqlite`) |
| `ATTACHMENTS_DIR` | Ticket files (next to the database: `data/attachments`) |
| `MAX_ATTACHMENT_BYTES` | Space for all tickets together (1.5 GiB) |
| `TIME_ZONE` | Where "today" is, for the trips under way and the countdowns (`America/Toronto`) |
| `METRICS_PORT` | Serve `/metrics` on its own port |
| `IDENTITY_REQUIRED`, `DEV_IDENTITY` | Sign-in by certificate, see `src/identity.js` |

`src/identity.js` and `tracing.mjs` are the same files as in homelab-series and homelab-podcasts:
change them everywhere.

## Metrics

`homelab_travel_*` on `/metrics` (or `METRICS_PORT`): database size and health, trips by status,
places, stays, activities on a day or not, tickets and the space they use against the limit, and
`homelab_authz_denied_total`.
