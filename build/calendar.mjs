// Service calendars as explicit day bits over a window, plus the two fixes
// the Greek feeds need:
//  - fill: a day with no trips at all (OASA publishes Mondays and Tuesdays
//    empty) borrows the services of the same weekday in another week, or of
//    the nearest weekday that has trips;
//  - extend: days after the last day the feed covers repeat the same weekday
//    of its last real week.
// Every borrowed or repeated day is marked as an estimate, never as fact.

const DAY = 86400000;

export function parseYmd(s) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(s || ""));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}
export function ymd(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}
// Monday = 0 ... Sunday = 6
export function weekday(ms) { return (new Date(ms).getUTCDay() + 6) % 7; }

const COLS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

// calendar rows + calendar_dates rows -> Map(serviceId -> {mask, from, to, add:Set, rem:Set})
export function readServices(calRows, dateRows) {
  const svc = new Map();
  const get = (id) => {
    let s = svc.get(id);
    if (!s) { s = { mask: 0, from: null, to: null, add: new Set(), rem: new Set() }; svc.set(id, s); }
    return s;
  };
  for (const r of calRows) {
    const s = get(r.service_id);
    s.mask = COLS.reduce((m, c, i) => (r[c] === "1" ? m | (1 << i) : m), 0);
    s.from = parseYmd(r.start_date);
    s.to = parseYmd(r.end_date);
  }
  for (const r of dateRows) {
    const s = get(r.service_id), d = parseYmd(r.date);
    if (d == null) continue;
    if (r.exception_type === "1") { s.add.add(d); s.rem.delete(d); }
    else if (r.exception_type === "2") { s.rem.add(d); s.add.delete(d); }
  }
  return svc;
}

export function runsOn(s, d) {
  if (s.rem.has(d)) return false;
  if (s.add.has(d)) return true;
  return s.from != null && s.to != null && d >= s.from && d <= s.to && !!(s.mask & (1 << weekday(d)));
}

// services: Map from readServices; trips: Map(serviceId -> trip count).
// opts: { start (ms, UTC midnight), days, endDate (feed_end_date ms or null) }
// Returns { ids, bits: [Uint8Array days], est: Uint8Array days (1 = estimated),
//           realFrom, realTo, filled, extended }
export function buildWindow(services, trips, opts) {
  const ids = [...services.keys()].filter((id) => (trips.get(id) || 0) > 0).sort();
  const n = opts.days, start = opts.start;
  const bits = ids.map(() => new Uint8Array(n));
  const est = new Uint8Array(n);
  const count = new Float64Array(n);
  let realFrom = null, realTo = null;

  // The real span: every date any service names, then cut at feed_end_date.
  for (const id of ids) {
    const s = services.get(id);
    const ends = [s.from, s.to, ...s.add].filter((x) => x != null);
    for (const d of ends) {
      if (realFrom == null || d < realFrom) realFrom = d;
      if (realTo == null || d > realTo) realTo = d;
    }
  }
  if (opts.endDate != null && realTo != null && opts.endDate < realTo) realTo = opts.endDate;

  ids.forEach((id, k) => {
    const s = services.get(id), t = trips.get(id);
    for (let i = 0; i < n; i++) {
      const d = start + i * DAY;
      if (realTo != null && d > realTo) continue;
      if (runsOn(s, d)) { bits[k][i] = 1; count[i] += t; }
    }
  });

  const real = (i) => {
    const d = start + i * DAY;
    return realFrom != null && d >= realFrom && d <= realTo;
  };
  const copyDay = (from, to) => {
    for (let k = 0; k < ids.length; k++) {
      if (bits[k][from]) { bits[k][to] = 1; count[to] += trips.get(ids[k]); }
    }
    est[to] = 1;
  };
  // The days the feed knows, as trip counts per date (some fall outside the window).
  const known = (d) => {
    let c = 0;
    for (const id of ids) if (runsOn(services.get(id), d)) c += trips.get(id);
    return c;
  };

  // fill: an empty real day takes the same weekday of another week inside
  // the window, else the nearest weekday (Mon-Fri only) with trips.
  let filled = 0;
  for (let i = 0; i < n; i++) {
    if (!real(i) || count[i] > 0) continue;
    let donor = -1;
    for (const w of [7, -7, 14, -14, 21, -21]) {
      const j = i + w;
      if (j >= 0 && j < n && real(j) && count[j] > 0 && !est[j]) { donor = j; break; }
    }
    if (donor < 0 && weekday(start + i * DAY) < 5) {
      for (const w of [1, -1, 2, -2, 3, -3, 4, -4]) {
        const j = i + w;
        if (j >= 0 && j < n && real(j) && count[j] > 0 && !est[j] && weekday(start + j * DAY) < 5) { donor = j; break; }
      }
    }
    if (donor >= 0) { copyDay(donor, i); filled++; }
  }

  // extend: past the real end, repeat the same weekday of the last real
  // week; that week may sit before the window, so look it up in the feed.
  let extended = 0;
  if (realTo != null) {
    for (let i = 0; i < n; i++) {
      const d = start + i * DAY;
      if (d <= realTo) continue;
      let src = d;
      while (src > realTo) src -= 7 * DAY;
      if (realFrom != null && src < realFrom) continue;
      const j = (src - start) / DAY;
      if (j >= 0 && j < n) {
        if (count[j] === 0) continue;
        copyDay(j, i);
      } else {
        if (!known(src)) continue;
        ids.forEach((id, k) => {
          if (runsOn(services.get(id), src)) { bits[k][i] = 1; count[i] += trips.get(id); }
        });
        est[i] = 1;
      }
      extended++;
    }
  }
  return { ids, bits, est, count, realFrom, realTo, filled, extended };
}

// Day bits -> base64 (bit i of the string = day i of the window).
export function packBits(arr) {
  const out = new Uint8Array(Math.ceil(arr.length / 8));
  for (let i = 0; i < arr.length; i++) if (arr[i]) out[i >> 3] |= 1 << (i & 7);
  return Buffer.from(out).toString("base64");
}
export function unpackBits(b64, n) {
  const src = Buffer.from(b64, "base64"), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (src[i >> 3] >> (i & 7)) & 1;
  return out;
}

export { DAY };
