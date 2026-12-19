import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { splitRow, eachRow, gtfsTime } from "../build/csv.mjs";
import { readServices, buildWindow, parseYmd, ymd, weekday, packBits, unpackBits, DAY } from "../build/calendar.mjs";
import { buildPack, missingFiles } from "../build/pack.mjs";
import { pickResource, findGtfs } from "../build/fetch.mjs";
import { run } from "../build/main.mjs";
import { wantHash, haveHash, PAGE } from "../build/csp.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "oros-transit-"));

// A small feed shaped like OASA's: weekday service that leaves Monday and
// Tuesday empty, a feed_end_date a week after "today", an untimed stop, a
// stop with bad coordinates, a name with a comma, and a frequency-based trip.
const TODAY = parseYmd("20261218"); // a Friday
function writeFeed(dir, extra = {}) {
  mkdirSync(dir, { recursive: true });
  const files = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nOSY,ΟΣΥ,https://www.oasa.gr,Europe/Athens\n",
    "stops.txt": "\uFEFFstop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station,wheelchair_boarding\r\n" +
      "S1,100,\"Σύνταγμα, πλατεία\",37.97550,23.73500,0,,1\r\n" +
      "S2,101,Ομόνοια,37.98410,23.72800,0,,0\r\n" +
      "S3,102,Μοναστηράκι,37.97610,23.72570,0,,0\r\n" +
      "S4,103,Κεραμεικός,37.97850,23.71150,0,P1,2\r\n" +
      "P1,,Κεραμεικός σταθμός,37.97850,23.71150,1,,\r\n" +
      "BAD,104,Nowhere,0,0,0,,\r\n",
    "routes.txt": "route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color\n" +
      "R1,OSY,040,Πειραιάς - Σύνταγμα,3,1e88e5,ffffff\nR2,OSY,Χ95,Σύνταγμα - Αεροδρόμιο,3,zzzzzz,\nR3,OSY,999,Unused,3,,\n",
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id\n" +
      "R1,WK,T1,Σύνταγμα,0\nR1,WK,T2,Σύνταγμα,0\nR1,SA,T3,Σύνταγμα,0\nR2,WK,F1,Αεροδρόμιο,1\nR1,WK,TBAD,Σύνταγμα,0\nR1,WK,TBACK,Σύνταγμα,0\n",
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
      "T1,08:00:00,08:00:00,S1,1\nT1,,,S2,2\nT1,08:10:00,08:11:00,S3,3\nT1,08:20:00,08:20:00,S4,4\n" +
      "T2,09:00:00,09:00:00,S1,1\nT2,09:05:00,09:05:00,S2,2\nT2,09:10:00,09:11:00,S3,3\nT2,09:20:00,09:20:00,S4,4\n" +
      "T3,10:00:00,10:00:00,S1,1\nT3,10:05:00,10:05:00,S2,2\nT3,10:10:00,10:11:00,S3,3\nT3,10:20:00,10:20:00,S4,4\n" +
      "F1,00:00:00,00:00:00,S1,1\nF1,00:30:00,00:30:00,S3,2\n" +
      "TBAD,08:00:00,08:00:00,BAD,1\nTBAD,08:10:00,08:10:00,S1,2\n" +
      "TBACK,08:00:00,08:00:00,S1,1\nTBACK,07:50:00,07:50:00,S2,2\n",
    "frequencies.txt": "trip_id,start_time,end_time,headway_secs\nF1,06:00:00,07:00:00,1200\n",
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
      "WK,0,0,1,1,1,0,0,20261201,20261231\nSA,0,0,0,0,0,1,0,20261201,20261231\n",
    "calendar_dates.txt": "service_id,date,exception_type\nWK,20261224,2\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_end_date\nOASA,https://www.oasa.gr,el,20261225\n",
    ...extra,
  };
  for (const [n, v] of Object.entries(files)) if (v != null) writeFileSync(join(dir, n), v);
  return dir;
}

test("csv: quotes, doubled quotes, commas", () => {
  assert.deepEqual(splitRow('a,"b, c","d ""e""",'), ["a", "b, c", 'd "e"', ""]);
});

test("csv: BOM, CRLF, a line break inside quotes", async () => {
  const d = tmp(), f = join(d, "x.txt");
  writeFileSync(f, '\uFEFFid,name\r\n1,"two\r\nlines"\r\n2,plain\r\n\r\n');
  const out = [];
  assert.equal(await eachRow(f, (r) => out.push(r)), 2);
  assert.equal(out[0].id, "1");
  assert.match(out[0].name, /^two\r?\nlines$/);
  assert.equal(out[1].name, "plain");
  assert.equal(await eachRow(join(d, "missing.txt"), () => {}), -1);
});

test("gtfsTime: past midnight and bad values", () => {
  assert.equal(gtfsTime("25:10:05"), 25 * 3600 + 605);
  assert.equal(gtfsTime("7:00:00"), 25200);
  assert.equal(gtfsTime(""), null);
  assert.equal(gtfsTime("x"), null);
});

test("dates: ymd, weekday", () => {
  assert.equal(ymd(parseYmd("20261218")), 20261218);
  assert.equal(weekday(parseYmd("20261218")), 4); // Friday
  assert.equal(weekday(parseYmd("20261221")), 0); // Monday
  assert.equal(parseYmd("2026-12-18"), null);
});

test("bits round trip", () => {
  const a = Uint8Array.from([1, 0, 1, 1, 0, 0, 0, 0, 1, 1]);
  assert.deepEqual(unpackBits(packBits(a), a.length), a);
});

test("calendar: empty Mondays and Tuesdays borrow another weekday, marked as estimates", () => {
  const svc = readServices(
    [{ service_id: "WK", monday: "0", tuesday: "0", wednesday: "1", thursday: "1", friday: "1", saturday: "0", sunday: "0", start_date: "20261201", end_date: "20261231" }],
    [],
  );
  const start = parseYmd("20261214"); // Monday
  const w = buildWindow(svc, new Map([["WK", 10]]), { start, days: 14, endDate: null });
  const mon = 0, tue = 1, wed = 2, sat = 5;
  assert.equal(w.bits[0][mon], 1);
  assert.equal(w.bits[0][tue], 1);
  assert.equal(w.est[mon], 1);
  assert.equal(w.est[wed], 0, "real days stay real");
  assert.equal(w.bits[0][sat], 0, "weekends are not invented");
  assert.equal(w.filled, 4);
});

test("calendar: days after the feed's end repeat its last real week", () => {
  const svc = readServices(
    [{ service_id: "A", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "0", sunday: "1", start_date: "20261201", end_date: "20261231" }],
    [],
  );
  const start = parseYmd("20261228");
  const w = buildWindow(svc, new Map([["A", 5]]), { start, days: 21, endDate: parseYmd("20261231") });
  assert.equal(w.realTo, parseYmd("20261231"));
  const jan4 = (parseYmd("20270104") - start) / DAY; // Monday
  const jan9 = (parseYmd("20270109") - start) / DAY; // Saturday
  const jan10 = (parseYmd("20270110") - start) / DAY; // Sunday, from Dec 27, before the window
  assert.equal(w.bits[0][jan4], 1);
  assert.equal(w.est[jan4], 1);
  assert.equal(w.bits[0][jan9], 0);
  assert.equal(w.bits[0][jan10], 1);
  assert.ok(w.extended > 10);
});

test("calendar: services with no trips are left out; exceptions win", () => {
  const svc = readServices(
    [{ service_id: "A", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "1", sunday: "1", start_date: "20261201", end_date: "20261231" }],
    [{ service_id: "A", date: "20261215", exception_type: "2" }, { service_id: "B", date: "20261215", exception_type: "1" }],
  );
  const w = buildWindow(svc, new Map([["A", 1], ["B", 1]]), { start: parseYmd("20261214"), days: 3, endDate: null });
  assert.deepEqual(w.ids, ["A", "B"]);
  assert.deepEqual([...w.bits[0]], [1, 0, 1]);
  assert.deepEqual([...w.bits[1]], [0, 1, 0]);
  const w2 = buildWindow(svc, new Map([["A", 1]]), { start: parseYmd("20261214"), days: 3, endDate: null });
  assert.deepEqual(w2.ids, ["A"]);
});

test("pack: OASA-like feed", async () => {
  const dir = writeFeed(join(tmp(), "g"));
  const { pack, info } = await buildPack(dir, { id: "t", today: TODAY, days: 21, back: 2 });
  assert.equal(pack.format, 1);
  assert.equal(pack.d0, 20261216);
  assert.deepEqual(pack.agency, ["ΟΣΥ"]);
  assert.equal(pack.valid.to, 20261225, "feed_end_date cuts the real span");
  // stops: BAD dropped, P1 kept as the parent of S4
  assert.ok(!pack.stops.id.includes("BAD"));
  const k = pack.stops.id.indexOf("S4");
  assert.equal(pack.stops.id[pack.stops.parent[k]], "P1");
  assert.equal(pack.stops.name[pack.stops.id.indexOf("S1")], "Σύνταγμα, πλατεία");
  assert.equal(pack.stops.wheel[k], 2);
  // routes: unused R3 left out, bad colour dropped
  assert.deepEqual(pack.routes.id.slice().sort(), ["R1", "R2"]);
  assert.equal(pack.routes.color[pack.routes.id.indexOf("R1")], "1E88E5");
  assert.equal(pack.routes.color[pack.routes.id.indexOf("R2")], "");
  // T1 T2 T3 share a pattern and a profile; T1's untimed stop is interpolated
  const p = pack.patterns.find((x) => pack.routes.id[x.r] === "R1");
  assert.equal(p.t.s.length, 3);
  assert.deepEqual(p.t.s, [28800, 32400, 36000]);
  assert.equal(p.prof.length, 1, "T1's interpolated 08:05 matches T2's real :05");
  const pT1 = p.prof[p.t.p[0]];
  assert.deepEqual(pT1.d, [0, 300, 660, 1200]);
  assert.deepEqual(pT1.a, [0, 300, 600, 1200]);
  assert.equal(p.h, "Σύνταγμα");
  assert.equal(p.dir, 0);
  // frequency trip expands to 06:00, 06:20, 06:40
  const f = pack.patterns.find((x) => pack.routes.id[x.r] === "R2");
  assert.deepEqual(f.t.s, [21600, 22800, 24000]);
  assert.equal(info.trips, 6);
  assert.match(info.warn.join(" "), /2 trips with missing or backwards times dropped/);
  assert.match(info.warn.join(" "), /1 stops without usable coordinates dropped/);
  // calendar: Mon 21 and Tue 22 filled, 24 is a real exception (not filled:
  // Thursday 17 is its donor only if empty; it has an explicit removal)
  const svc = pack.services.id.indexOf("WK");
  const bits = unpackBits(pack.services.days[svc], pack.days);
  const est = unpackBits(pack.est, pack.days);
  const at = (d) => (parseYmd(String(d)) - parseYmd("20261216")) / DAY;
  assert.equal(bits[at(20261221)], 1);
  assert.equal(est[at(20261221)], 1);
  assert.equal(bits[at(20261218)], 1);
  assert.equal(est[at(20261218)], 0);
  // after Dec 25 the last real week repeats, as an estimate
  assert.equal(bits[at(20261230)], 1);
  assert.equal(est[at(20261230)], 1);
  assert.ok(info.estDays >= 8);
});

test("pack: missing files are named", async () => {
  const dir = writeFeed(join(tmp(), "g"), { "calendar.txt": null, "calendar_dates.txt": null });
  // writeFeed skips null files
  assert.deepEqual(missingFiles(dir), ["calendar.txt|calendar_dates.txt"]);
  await assert.rejects(buildPack(dir, { id: "t", today: TODAY }), /missing calendar/);
});

test("pickResource: newest matching ZIP or RAR", () => {
  const pkg = { resources: [
    { url: "https://x/a/20261120_gtfs.zip", last_modified: "2026-11-20T00:00:00" },
    { url: "https://x/a/20261210_gtfs.zip", last_modified: "2026-12-10T00:00:00" },
    { url: "https://x/a/everything-20261211.zip", last_modified: "2026-12-11T00:00:00" },
    { url: "https://x/a/notes.pdf", last_modified: "2026-12-12T00:00:00" },
  ] };
  assert.equal(pickResource(pkg, "/\\d{8}_gtfs\\.zip$").url, "https://x/a/20261210_gtfs.zip");
  assert.equal(pickResource(pkg).url, "https://x/a/everything-20261211.zip");
  assert.equal(pickResource({ resources: [] }), null);
});

test("findGtfs: a ZIP inside a ZIP", () => {
  const d = tmp();
  writeFeed(join(d, "feed", "inner"));
  execFileSync("zip", ["-q", "-r", join(d, "inner.zip"), "inner"], { cwd: join(d, "feed") });
  execFileSync("zip", ["-q", join(d, "outer.zip"), "inner.zip"], { cwd: d });
  const found = findGtfs(join(d, "outer.zip"), join(d, "work"));
  assert.ok(readdirSync(found).includes("stop_times.txt"));
});

test("run: local folder -> manifest and hashed pack", async () => {
  const d = tmp(), out = join(d, "site");
  writeFeed(join(d, "g"));
  const { manifest, log, failed } = await run({ out, only: "athens-bus", dirs: { "athens-bus": join(d, "g") }, today: TODAY });
  assert.equal(failed, 0, log.join("\n"));
  assert.equal(manifest.packs.length, 1);
  const e = manifest.packs[0];
  assert.equal(e.id, "athens-bus");
  assert.equal(e.area, "athens");
  assert.match(e.url, /^packs\/athens-bus\.[0-9a-f]{12}\.json$/);
  assert.equal(e.licence.id, "CC-BY-4.0");
  assert.equal(e.stale, false);
  const body = readFileSync(join(out, e.url));
  assert.equal(body.length, e.bytes);
  assert.equal(JSON.parse(body).id, "athens-bus");
  assert.deepEqual(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8")).packs[0].sha256, e.sha256);
  assert.ok(readdirSync(out).includes("index.html"));
});

test("feeds.json: every feed is well formed; feeds without a stated licence are off", () => {
  const feeds = JSON.parse(readFileSync(new URL("../feeds.json", import.meta.url), "utf8")).feeds;
  const ids = new Set();
  for (const f of feeds) {
    assert.match(f.id, /^[a-z0-9-]+$/);
    assert.ok(!ids.has(f.id)); ids.add(f.id);
    for (const l of ["en", "el", "de"]) assert.ok(f.name[l], f.id + " " + l);
    assert.ok(f.source.datagov || /^https:\/\//.test(f.source.url));
    if (f.licence.id === "unknown") assert.equal(f.enabled, false, f.id);
  }
});

test("page: CSP hash matches the inline script; data goes in as text", () => {
  const html = readFileSync(PAGE, "utf8");
  assert.equal(haveHash(html), wantHash(html));
  assert.doesNotMatch(html, /innerHTML|insertAdjacentHTML|document\.write/);
});
