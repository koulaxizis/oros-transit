# orOS transit pack, format 1

`manifest.json` lists the packs; each pack is one JSON file named
`packs/<id>.<first 12 hex of its sha256>.json`, so a new build is a new URL
and an old copy can never be mistaken for a new one. orOS checks `sha256`
after download.

## manifest.json

| field | meaning |
|---|---|
| `format` | 1 |
| `built` | ISO time of the build |
| `areas` | area id → name in `en`, `el`, `de` |
| `packs[]` | one entry per pack (below) |

Pack entry: `id`, `area`, `name{en,el,de}`, `url`, `bytes`, `sha256`, `format`,
`built`, `stale` (true: tonight's update failed and this is the previous
pack; `error` says why), `d0`, `days`, `valid{from,to}` (the days the
official data really covers, `YYYYMMDD`), `estimate{filled,extended,days}`,
`counts{stops,routes,patterns,trips}`, `modes` (GTFS route types),
`source{url,page,modified,sha256}`, `licence{id,url,by}`.

## Pack

| field | meaning |
|---|---|
| `format`, `id`, `agency[]` | |
| `d0`, `days` | the window: day 0 is `d0` (`YYYYMMDD`, two days before the build), `days` days long |
| `valid{from,to}` | as in the manifest |
| `est` | base64 day bits: bit *i* set = day *i* is an **estimate** (borrowed or repeated, see below) |
| `stops` | columns `id`, `code`, `name`, `lat`, `lon` (5 decimals), `parent` (index or -1), `wheel` (GTFS wheelchair_boarding) |
| `routes` | columns `id`, `short`, `long`, `type` (GTFS route_type), `color`, `text` (hex without `#`, or empty) |
| `services` | `id[]`, `days[]`: base64 day bits per service over the window |
| `patterns[]` | trips with the same route, direction and stops |

Day bits: byte `i >> 3`, bit `i & 7` (least significant first).

Pattern: `r` route index, `dir` (0, 1 or null), `h` headsign, `s` stop
indexes in order, `prof[]` time profiles (`d` departure offsets in seconds
from the trip's first departure; `a` arrival offsets, only when they differ
from `d`), `t` trip columns sorted by start: `s` first departure (seconds
after midnight of the service day, may exceed 86400), `v` service index,
`p` profile index, `id` GTFS trip id (frequency trips repeat their id).

A trip runs on window day *i* when bit *i* of `services.days[v]` is set.

## Estimates

The Greek feeds need two repairs, and both are marked in `est`, never shown
as fact:

- **fill**: a day inside the official span with no trips at all (OASA's feed
  leaves Mondays and Tuesdays empty) takes the services of the same weekday
  in another week of the window, else (Monday to Friday only) of the nearest
  weekday with trips;
- **extend**: days after the official end (`feed_end_date` or the last day any
  service names) repeat the same weekday of the last real week.

orOS shows times on an estimated day with an "estimate" label.

## Cleaning

Stops outside Greece (bad coordinates) and trips with missing or backwards
times are dropped; untimed stops are interpolated between timed ones;
`frequencies.txt` trips are expanded; unused routes and stops are left out.
