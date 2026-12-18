// GTFS folder -> orOS transit pack (format 1, see FORMAT.md).
// Trips with the same route and stop sequence share a pattern; trips of a
// pattern with the same running times share a time profile, so a pack
// stores one start time per trip.
import { join } from "node:path";
import { existsSync } from "node:fs";
import { eachRow, gtfsTime } from "./csv.mjs";
import { readServices, buildWindow, packBits, parseYmd, ymd, DAY } from "./calendar.mjs";

export const FORMAT = 1;
// Greece and a margin: stops outside are dropped as bad coordinates.
const BOX = { s: 34.0, n: 42.2, w: 19.0, e: 30.0 };
const REQUIRED = ["stops.txt", "routes.txt", "trips.txt", "stop_times.txt"];

export function missingFiles(dir) {
  const miss = REQUIRED.filter((f) => !existsSync(join(dir, f)));
  if (!existsSync(join(dir, "calendar.txt")) && !existsSync(join(dir, "calendar_dates.txt"))) miss.push("calendar.txt|calendar_dates.txt");
  return miss;
}

async function rows(dir, file) {
  const out = [];
  await eachRow(join(dir, file), (r) => out.push(r));
  return out;
}

const round5 = (x) => Math.round(x * 1e5) / 1e5;

// opts: { id, today (ms UTC midnight), days (default 70), back (default 2) }
export async function buildPack(dir, opts) {
  const miss = missingFiles(dir);
  if (miss.length) throw new Error("missing " + miss.join(", "));
  const warn = [];
  const days = opts.days || 70, back = opts.back ?? 2;
  const start = opts.today - back * DAY;

  // stops
  const stopRows = await rows(dir, "stops.txt");
  const stopById = new Map();
  let badStops = 0;
  for (const r of stopRows) {
    const lat = parseFloat(r.stop_lat), lon = parseFloat(r.stop_lon);
    const ok = isFinite(lat) && isFinite(lon) && lat > BOX.s && lat < BOX.n && lon > BOX.w && lon < BOX.e;
    if (!ok && (r.location_type || "0") !== "1") { badStops++; continue; }
    stopById.set(r.stop_id, { r, lat: ok ? round5(lat) : null, lon: ok ? round5(lon) : null, used: false });
  }
  if (badStops) warn.push(badStops + " stops without usable coordinates dropped");

  // routes, trips
  const routeById = new Map();
  for (const r of await rows(dir, "routes.txt")) routeById.set(r.route_id, { r, used: false });
  const tripById = new Map();
  for (const r of await rows(dir, "trips.txt")) {
    if (!routeById.has(r.route_id)) continue;
    tripById.set(r.trip_id, { r, st: [] });
  }

  // stop_times, streamed
  let badTimes = 0;
  await eachRow(join(dir, "stop_times.txt"), (r) => {
    const t = tripById.get(r.trip_id);
    if (!t) return;
    t.st.push([+r.stop_sequence, r.stop_id, gtfsTime(r.arrival_time), gtfsTime(r.departure_time)]);
  });

  // frequencies: expand into explicit trips
  const freq = new Map();
  await eachRow(join(dir, "frequencies.txt"), (r) => {
    const a = gtfsTime(r.start_time), b = gtfsTime(r.end_time), h = +r.headway_secs;
    if (a == null || b == null || !(h > 0)) return;
    if (!freq.has(r.trip_id)) freq.set(r.trip_id, []);
    freq.get(r.trip_id).push([a, b, h]);
  });

  // trips -> clean time rows, patterns, profiles
  const patterns = new Map();
  const tripsPerService = new Map();
  for (const [tid, t] of tripById) {
    t.st.sort((x, y) => x[0] - y[0]);
    const st = t.st.filter((x) => stopById.has(x[1]) && stopById.get(x[1]).lat != null);
    if (st.length < 2) { badTimes++; continue; }
    // arrival/departure fill-in, then linear interpolation of untimed stops
    for (const x of st) { if (x[2] == null) x[2] = x[3]; if (x[3] == null) x[3] = x[2]; }
    if (st[0][3] == null || st[st.length - 1][2] == null) { badTimes++; continue; }
    let last = 0, ok = true;
    for (let i = 1; i < st.length; i++) {
      if (st[i][2] != null) {
        for (let k = last + 1; k < i; k++) {
          const f = (k - last) / (i - last);
          st[k][2] = st[k][3] = Math.round(st[last][3] + f * (st[i][2] - st[last][3]));
        }
        last = i;
      }
    }
    for (let i = 0; i < st.length; i++) {
      if (st[i][3] < st[i][2] || (i && st[i][2] < st[i - 1][3])) { ok = false; break; }
    }
    if (!ok) { badTimes++; continue; }
    const t0 = st[0][3];
    const dep = st.map((x) => x[3] - t0), arr = st.map((x) => x[2] - t0);
    const stops = st.map((x) => x[1]);
    const pkey = t.r.route_id + "|" + (t.r.direction_id || "") + "|" + stops.join(",");
    let p = patterns.get(pkey);
    if (!p) {
      p = { route: t.r.route_id, dir: t.r.direction_id || "", stops, head: t.r.trip_headsign || "", prof: new Map(), trips: [] };
      patterns.set(pkey, p);
    }
    const same = arr.every((v, i) => v === dep[i]);
    const prk = dep.join(",") + (same ? "" : "/" + arr.join(","));
    let pi = p.prof.get(prk);
    if (pi == null) { pi = p.prof.size; p.prof.set(prk, pi); }
    const starts = freq.has(tid)
      ? freq.get(tid).flatMap(([a, b, h]) => { const o = []; for (let s = a; s < b; s += h) o.push(s); return o; })
      : [t0];
    for (const s of starts) p.trips.push([s, t.r.service_id, pi, tid]);
    tripsPerService.set(t.r.service_id, (tripsPerService.get(t.r.service_id) || 0) + starts.length);
    routeById.get(t.r.route_id).used = true;
    for (const sid of stops) stopById.get(sid).used = true;
  }
  if (badTimes) warn.push(badTimes + " trips with missing or backwards times dropped");

  // calendar window and fixes
  const services = readServices(await rows(dir, "calendar.txt"), await rows(dir, "calendar_dates.txt"));
  let endDate = null;
  for (const r of await rows(dir, "feed_info.txt")) if (r.feed_end_date) endDate = parseYmd(r.feed_end_date);
  const win = buildWindow(services, tripsPerService, { start, days, endDate });
  const svcIdx = new Map(win.ids.map((id, i) => [id, i]));

  // parents of used stops stay, so stations group their platforms
  for (const s of stopById.values()) {
    if (s.used && s.r.parent_station && stopById.has(s.r.parent_station)) stopById.get(s.r.parent_station).used = true;
  }
  const stopList = [...stopById.values()].filter((s) => s.used && s.lat != null);
  const stopIdx = new Map(stopList.map((s, i) => [s.r.stop_id, i]));
  const routeList = [...routeById.values()].filter((x) => x.used);
  const routeIdx = new Map(routeList.map((x, i) => [x.r.route_id, i]));

  const outPatterns = [];
  let tripCount = 0;
  for (const p of patterns.values()) {
    const trips = p.trips.filter((x) => svcIdx.has(x[1])).sort((a, b) => a[0] - b[0]);
    if (!trips.length) continue;
    const prof = [...p.prof.keys()].map((k) => {
      const [d, a] = k.split("/");
      const o = { d: d.split(",").map(Number) };
      if (a) o.a = a.split(",").map(Number);
      return o;
    });
    outPatterns.push({
      r: routeIdx.get(p.route),
      dir: p.dir === "" ? null : +p.dir,
      h: p.head,
      s: p.stops.map((id) => stopIdx.get(id)),
      prof,
      t: { s: trips.map((x) => x[0]), v: trips.map((x) => svcIdx.get(x[1])), p: trips.map((x) => x[2]), id: trips.map((x) => x[3]) },
    });
    tripCount += trips.length;
  }
  if (!stopList.length || !outPatterns.length) throw new Error("no usable trips");

  const agency = (await rows(dir, "agency.txt")).map((a) => a.agency_name).filter(Boolean);
  const pack = {
    format: FORMAT,
    id: opts.id,
    agency,
    d0: ymd(start),
    days,
    valid: { from: win.realFrom == null ? null : ymd(win.realFrom), to: win.realTo == null ? null : ymd(win.realTo) },
    est: packBits(win.est),
    stops: {
      id: stopList.map((s) => s.r.stop_id),
      code: stopList.map((s) => s.r.stop_code || ""),
      name: stopList.map((s) => s.r.stop_name || ""),
      lat: stopList.map((s) => s.lat),
      lon: stopList.map((s) => s.lon),
      parent: stopList.map((s) => (s.r.parent_station && stopIdx.has(s.r.parent_station) ? stopIdx.get(s.r.parent_station) : -1)),
      wheel: stopList.map((s) => +(s.r.wheelchair_boarding || 0)),
    },
    routes: {
      id: routeList.map((x) => x.r.route_id),
      short: routeList.map((x) => x.r.route_short_name || ""),
      long: routeList.map((x) => x.r.route_long_name || ""),
      type: routeList.map((x) => +(x.r.route_type || 3)),
      color: routeList.map((x) => (/^[0-9a-f]{6}$/i.test(x.r.route_color || "") ? x.r.route_color.toUpperCase() : "")),
      text: routeList.map((x) => (/^[0-9a-f]{6}$/i.test(x.r.route_text_color || "") ? x.r.route_text_color.toUpperCase() : "")),
    },
    services: { id: win.ids, days: win.bits.map(packBits) },
    patterns: outPatterns,
  };
  const estDays = win.est.reduce((a, b) => a + b, 0);
  const emptyDays = [];
  for (let i = back; i < days; i++) if (!win.count[i]) emptyDays.push(ymd(start + i * DAY));
  return {
    pack,
    info: {
      stops: stopList.length, routes: routeList.length, patterns: outPatterns.length, trips: tripCount,
      filled: win.filled, extended: win.extended, estDays, emptyDays: emptyDays.length,
      modes: [...new Set(pack.routes.type)].sort((a, b) => a - b),
      warn,
    },
  };
}
