// Small RFC 4180 CSV reader for GTFS files: BOM, CRLF, quoted fields with
// commas, doubled quotes and line breaks. Streams line by line so a large
// stop_times.txt never has to sit in memory as one string.
import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";

export function splitRow(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

// True while a line ends inside an open quoted field.
function openQuote(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s[i] === '"') n++;
  return n % 2 === 1;
}

// Calls fn(row) for every data row as an object keyed by the header names
// (trimmed). Resolves to the number of rows. A missing file resolves to -1.
export async function eachRow(path, fn) {
  if (!existsSync(path)) return -1;
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  let head = null, buf = null, n = 0;
  for await (let line of rl) {
    if (buf !== null) { buf += "\n" + line; if (openQuote(buf)) continue; line = buf; buf = null; }
    else if (openQuote(line)) { buf = line; continue; }
    if (head === null) {
      head = splitRow(line.replace(/^\uFEFF/, "")).map((h) => h.trim());
      continue;
    }
    if (!line.trim()) continue;
    const cells = splitRow(line), row = {};
    for (let i = 0; i < head.length; i++) row[head[i]] = (cells[i] ?? "").trim();
    fn(row);
    n++;
  }
  return n;
}

// "25:10:05" -> seconds after midnight of the service day; "" or bad -> null.
export function gtfsTime(s) {
  const m = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(s || "");
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
}
