// Reads a Markdown table of a trip, one row a day. Shared by the page (preview) and the server.
//
// Columns are known by their heading: the day, where, the time and the notes. Every other column
// holds things to do: one activity a cell.
const COLUMNS = {
  day: ["day", "days", "date"],
  place: ["base", "where", "place", "city", "town", "location"],
  time: ["time", "hour", "when"],
  notes: ["notes", "note", "comment", "comments"]
};

const cells = (line) => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
const isSeparator = (line) => line.includes("-") && line.includes("|") && cells(line).every((cell) => /^:?-+:?$/.test(cell));

// The text of a cell without its Markdown, and the web addresses it linked to. A lone dash is empty.
function read(cell = "") {
  const links = [];
  const text = cell
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\[([^[\]]*)\]\(([^()\s]+)\)/g, (_, label, href) => {
      if (/^https?:\/\//i.test(href)) links.push(href);
      return label;
    })
    .replace(/(?<!\\)(?:\*\*|~~|`)/g, "")
    .replace(/(?<![\\*])\*([^\s*][^*]*)\*/g, "$1")
    .replace(/(?<![\\\p{L}\p{N}_])(__?)([^_]+)\1(?![\p{L}\p{N}_])/gu, "$2")
    .replace(/\\([\\|*_~`[\]()#.!-])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return { text: /^[-–—]*$/.test(text) ? "" : text, links };
}

function readDay(text, row) {
  if (!text) return {};
  const number = text.match(/^(?:day\s*)?(\d{1,3})$/i);
  if (number && Number(number[1]) > 0) return { dayNumber: Number(number[1]) };
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return { day: text };
  throw new Error(`Row ${row}: the day is a number (3 or Day 3) or a date as YYYY-MM-DD, not “${text}”.`);
}

function readTime(text, row) {
  if (!text) return {};
  const match = text.match(/^(\d{1,2}:\d{2})(?:\s*[-–—]\s*(\d{1,2}:\d{2}))?$/);
  if (!match) throw new Error(`Row ${row}: the time is 09:30 or 09:30–11:00, not “${text}”.`);
  return { time: match[1].padStart(5, "0"), endTime: match[2]?.padStart(5, "0") ?? null };
}

// The activities of the first table in the text: [{ row, dayNumber or day (neither: an idea),
// title, place, links, time, endTime, notes }]. Throws an Error to show to the person.
export function parseItinerary(markdown) {
  const lines = String(markdown).split(/\r\n?|\n/);
  const separator = lines.findIndex((line, index) => index > 0 && lines[index - 1].includes("|") && isSeparator(line));
  if (separator < 0) throw new Error("No Markdown table found: a line of headings, a line of |---|---|, then a row a day.");

  const kinds = cells(lines[separator - 1]).map((cell) => {
    const heading = read(cell).text.toLowerCase();
    return Object.keys(COLUMNS).find((kind) => COLUMNS[kind].includes(heading)) ?? "activity";
  });
  const activities = [];
  for (let index = separator + 1; index < lines.length && lines[index].includes("|"); index += 1) {
    const row = index - separator;
    const values = cells(lines[index]).map(read);
    if (values.length > kinds.length) throw new Error(`Row ${row}: more cells than headings (write a | inside a cell as \\|).`);
    const of = (kind) => values[kinds.indexOf(kind)]?.text ?? "";
    const day = readDay(of("day"), row);
    // The time and the notes of a row go with its first activity.
    let first = { ...readTime(of("time"), row), notes: of("notes") };
    values.forEach(({ text, links }, column) => {
      if (kinds[column] !== "activity" || !text) return;
      activities.push({ row, ...day, title: text, place: of("place"), links, ...first });
      first = {};
    });
  }
  if (!activities.length) throw new Error("The table has no activities: add a column with what to do.");
  return activities;
}
